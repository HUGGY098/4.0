import { createClient } from "@supabase/supabase-js";
import crypto from "node:crypto";

const admin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function workerSecret(req) {
  const expected = process.env.OBSERVER_WORKER_SECRET || "";
  const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  return safeEqual(expected, supplied);
}

function encryptionKey() {
  const value = process.env.OBSERVER_CREDENTIALS_ENCRYPTION_KEY || "";
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error("Observer credential encryption is not configured.");
  return Buffer.from(value, "hex");
}

function decryptCredential(value) {
  const [iv, tag, encrypted] = String(value || "").split(":");
  if (!iv || !tag || !encrypted) throw new Error("Stored Observer credentials are invalid.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "hex"));
  decipher.setAuthTag(Buffer.from(tag, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "hex")), decipher.final()]).toString("utf8");
}

function createLease(schoolId, studentUserId, canvasUserId) {
  const secret = process.env.OBSERVER_WORKER_SECRET || "";
  const payload = Buffer.from(JSON.stringify({
    schoolId,
    studentUserId,
    canvasUserId: Number(canvasUserId),
    exp: Math.floor(Date.now() / 1000) + 2 * 60 * 60
  })).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return payload + "." + signature;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed." });
  if (!workerSecret(req)) return res.status(401).json({ error: "Unauthorized Observer worker." });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(500).json({ error: "Server database configuration is missing." });
  }

  try {
    const action = String(req.query?.action || "");
    if (action === "schools") {
      const { data, error } = await admin.from("schools")
        .select("id,name,canvas_domain,canvas_login_path")
        .eq("connection_status", "active")
        .order("name");
      if (error) throw error;
      const { data: connections, error: connectionError } = await admin.from("observer_connections")
        .select("school_id,credential_status")
        .in("school_id", (data || []).map(school => school.id).length ? (data || []).map(school => school.id) : ["00000000-0000-0000-0000-000000000000"]);
      if (connectionError) throw connectionError;
      const configured = new Set((connections || []).filter(row => ["stored", "verified"].includes(row.credential_status)).map(row => row.school_id));
      return res.status(200).json({
        schools: (data || []).filter(school => configured.has(school.id) && school.canvas_domain)
          .map(({ id, name, canvas_domain, canvas_login_path }) => ({ id, name, canvas_domain, canvas_login_path: canvas_login_path || "/login/canvas" }))
      });
    }

    if (action === "school") {
      const schoolId = String(req.query?.schoolId || "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(schoolId)) {
        return res.status(400).json({ error: "Invalid school selection." });
      }
      const { data: school, error: schoolError } = await admin.from("schools")
        .select("id,name,canvas_domain,canvas_login_path,connection_status")
        .eq("id", schoolId).maybeSingle();
      if (schoolError) throw schoolError;
      if (!school || school.connection_status !== "active" || !school.canvas_domain) {
        return res.status(404).json({ error: "Active school not found." });
      }
      const { data: connection, error: connectionError } = await admin.from("observer_connections")
        .select("encrypted_username,encrypted_password,credential_status")
        .eq("school_id", schoolId).maybeSingle();
      if (connectionError) throw connectionError;
      if (!connection || !["stored", "verified"].includes(connection.credential_status)) {
        return res.status(409).json({ error: "Observer credentials are not ready." });
      }
      const { data: students, error: studentsError } = await admin.from("observer_students")
        .select("user_id,canvas_user_id,canvas_display_name")
        .eq("school_id", schoolId)
        .eq("pairing_status", "paired")
        .not("identity_verified_at", "is", null)
        .not("canvas_user_id", "is", null);
      if (studentsError) throw studentsError;
      return res.status(200).json({
        school: { id: school.id, name: school.name, canvasDomain: school.canvas_domain, canvasLoginPath: school.canvas_login_path || "/login/canvas" },
        credentials: {
          username: decryptCredential(connection.encrypted_username),
          password: decryptCredential(connection.encrypted_password)
        },
        students: (students || []).map(student => ({
          userId: student.user_id,
          canvasUserId: Number(student.canvas_user_id),
          displayName: student.canvas_display_name,
          leaseToken: createLease(schoolId, student.user_id, student.canvas_user_id)
        }))
      });
    }

    return res.status(400).json({ error: "Unknown worker action." });
  } catch (error) {
    console.error("Observer worker configuration failed:", error?.message || "Unknown error");
    return res.status(500).json({ error: "Observer worker configuration could not be loaded." });
  }
}
