import { createClient } from "@supabase/supabase-js";
import crypto from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const admin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

function encryptionKey() {
  const value = process.env.OBSERVER_PAIRING_ENCRYPTION_KEY || "";
  if (!/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error("Secure pairing-code storage is not configured.");
  }
  return Buffer.from(value, "hex");
}

function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("hex"), cipher.getAuthTag().toString("hex"), encrypted.toString("hex")].join(":");
}

function decrypt(value) {
  const [iv, tag, encrypted] = String(value || "").split(":");
  if (!iv || !tag || !encrypted) throw new Error("The stored pairing code is invalid.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "hex"));
  decipher.setAuthTag(Buffer.from(tag, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "hex")), decipher.final()]).toString("utf8");
}

function credentialEncryptionKey() {
  const value = process.env.OBSERVER_CREDENTIALS_ENCRYPTION_KEY || "";
  if (!/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error("Per-school Observer credential encryption is not configured.");
  }
  return Buffer.from(value, "hex");
}

function encryptCredential(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", credentialEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("hex"), cipher.getAuthTag().toString("hex"), encrypted.toString("hex")].join(":");
}

async function getUser(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  return error ? null : data.user || null;
}

function isAdmin(user) {
  if (!user) return false;
  const allowedIds = (process.env.ADMIN_USER_IDS || "").split(",").map(value => value.trim()).filter(Boolean);
  const allowedEmails = (process.env.ADMIN_EMAILS || "").split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
  const email = String(user.email || "").trim().toLowerCase();
  return allowedIds.includes(user.id) || (!!email && allowedEmails.includes(email));
}

function cleanText(value, max = 180) {
  return String(value || "").trim().replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max);
}

async function adminOverview() {
  const [requestsResult, schoolsResult, logsResult, connectionsResult] = await Promise.all([
    admin.from("school_requests")
      .select("id,status,created_at,updated_at,student_message,schools(id,name,canvas_domain,connection_status),user_id")
      .order("created_at", { ascending: false }).limit(200),
    admin.from("schools").select("id,name,canvas_domain,canvas_login_path,connection_status,created_at,updated_at").order("name"),
    admin.from("canvas_sync_logs").select("id,school_id,status,started_at,finished_at,students_checked,assignments_added,assignments_updated,message").order("created_at", { ascending: false }).limit(100),
    admin.from("observer_connections").select("school_id,credential_status,last_verified_at")
  ]);
  if (requestsResult.error) throw requestsResult.error;
  if (schoolsResult.error) throw schoolsResult.error;
  if (logsResult.error) throw logsResult.error;
  if (connectionsResult.error) throw connectionsResult.error;

  const { data: students, error: studentsError } = await admin
    .from("observer_students")
    .select("id,school_id,user_id,pairing_status,paired_at,canvas_user_id,canvas_display_name,identity_verified_at,created_at,updated_at");
  if (studentsError) throw studentsError;

  return {
    requests: requestsResult.data || [],
    schools: (schoolsResult.data || []).map(school => ({
      ...school,
      students: (students || []).filter(student => student.school_id === school.id),
      observerConnection: (connectionsResult.data || []).find(connection => connection.school_id === school.id) || null
    })),
    syncLogs: logsResult.data || []
  };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed." });

  try {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(500).json({ error: "Server database configuration is missing." });
    }
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: "Please sign in again." });

    const body = req.body || {};
    const action = body.action;

    if (action === "admin_status") {
      return res.status(200).json({ isAdmin: isAdmin(user) });
    }

    if (action === "request_connection") {
      const schoolName = cleanText(body.schoolName, 120);
      const canvasDomainInput = cleanText(body.canvasDomain, 180).toLowerCase();
      const studentMessage = cleanText(body.message, 500);
      if (schoolName.length < 2) return res.status(400).json({ error: "Enter your school's name." });
      if (!canvasDomainInput) return res.status(400).json({ error: "Enter your school's Canvas website URL." });
      let parsedCanvasUrl;
      try {
        parsedCanvasUrl = new URL(canvasDomainInput.startsWith("http") ? canvasDomainInput : "https://" + canvasDomainInput);
      } catch {
        return res.status(400).json({ error: "Enter a valid Canvas website URL." });
      }
      if (parsedCanvasUrl.protocol !== "https:" || parsedCanvasUrl.username || parsedCanvasUrl.password || parsedCanvasUrl.port || parsedCanvasUrl.pathname !== "/" || parsedCanvasUrl.search || parsedCanvasUrl.hash) {
        return res.status(400).json({ error: "Use your school's HTTPS Canvas homepage URL, without a page path." });
      }
      const normalizedCanvasDomain = parsedCanvasUrl.hostname;

      const normalizedName = schoolName.toLowerCase().replace(/\s+/g, " ");
      const { data: existingSchool, error: existingSchoolError } = await admin
        .from("schools")
        .select("id,name,connection_status")
        .eq("normalized_name", normalizedName)
        .maybeSingle();
      if (existingSchoolError) throw existingSchoolError;

      if (existingSchool) {
        const { count, error: pairedCheckError } = await admin.from("observer_students")
          .select("id", { count: "exact", head: true })
          .eq("school_id", existingSchool.id)
          .eq("pairing_status", "paired");
        if (pairedCheckError) throw pairedCheckError;
        if (existingSchool.connection_status === "active" || (count || 0) > 0) {
          return res.status(200).json({
            alreadyPaired: {
              id: existingSchool.id,
              name: existingSchool.name,
              connection_status: existingSchool.connection_status,
              pairedStudents: count || 0
            },
            school: existingSchool
          });
        }
      }

      let school = existingSchool;
      if (!school) {
        const schoolPayload = { name: schoolName, normalized_name: normalizedName, canvas_domain: normalizedCanvasDomain };
        const { data: createdSchool, error: createSchoolError } = await admin
          .from("schools")
          .insert(schoolPayload)
          .select("id,name,connection_status")
          .single();
        if (createSchoolError && createSchoolError.code !== "23505") throw createSchoolError;
        if (createdSchool) {
          school = createdSchool;
        } else {
          const { data: racedSchool, error: racedSchoolError } = await admin
            .from("schools")
            .select("id,name,connection_status")
            .eq("normalized_name", normalizedName)
            .single();
          if (racedSchoolError) throw racedSchoolError;
          school = racedSchool;
        }
      }

      const { data: existing, error: existingError } = await admin.from("school_requests")
        .select("id,status").eq("school_id", school.id).eq("user_id", user.id).maybeSingle();
      if (existingError) throw existingError;
      if (existing && existing.status !== "withdrawn") {
        return res.status(200).json({ request: existing, school, alreadyRequested: true });
      }

      const requestPayload = {
        school_id: school.id, user_id: user.id, status: "pending",
        student_message: studentMessage || null, updated_at: new Date().toISOString()
      };
      const result = existing
        ? await admin.from("school_requests").update(requestPayload).eq("id", existing.id).select("id,status,created_at").single()
        : await admin.from("school_requests").insert(requestPayload).select("id,status,created_at").single();
      if (result.error) throw result.error;
      return res.status(200).json({ request: result.data, school });
    }

    if (action === "my_status") {
      const { data, error } = await admin.from("school_requests")
        .select("id,status,created_at,updated_at,schools(id,name,canvas_domain,connection_status)")
        .eq("user_id", user.id).order("created_at", { ascending: false }).limit(10);
      if (error) throw error;
      const { data: pairing, error: pairingError } = await admin.from("observer_students")
        .select("pairing_status,paired_at,schools(name,connection_status)")
        .eq("user_id", user.id).order("created_at", { ascending: false });
      if (pairingError) throw pairingError;
      return res.status(200).json({ requests: data || [], pairings: pairing || [], pairing: (pairing || [])[0] || null });
    }

    if (action === "submit_pairing_code") {
      const pairingCode = cleanText(body.pairingCode, 100);
      const schoolId = cleanText(body.schoolId, 50);
      if (!/^[A-Za-z0-9-]{5,100}$/.test(pairingCode)) {
        return res.status(400).json({ error: "Enter the pairing code shown by Canvas." });
      }
      const { data: approved, error: approvedError } = await admin.from("school_requests")
        .select("id,school_id,schools(connection_status)")
        .eq("school_id", schoolId).eq("user_id", user.id).eq("status", "approved").maybeSingle();
      if (approvedError) throw approvedError;
      if (!approved || !["pending_setup", "active"].includes(approved.schools?.connection_status)) {
        return res.status(403).json({ error: "Your school's connection must be approved before you can submit a pairing code." });
      }
      const { error } = await admin.from("observer_students").upsert({
        school_id: schoolId, user_id: user.id, encrypted_pairing_code: encrypt(pairingCode),
        pairing_status: "code_submitted", updated_at: new Date().toISOString()
      }, { onConflict: "school_id,user_id" });
      if (error) throw error;
      return res.status(200).json({ submitted: true, message: "Your pairing code was securely submitted for school setup." });
    }

    if (!isAdmin(user)) return res.status(403).json({ error: "Admin access is required." });

    if (action === "save_canvas_login_path") {
      const schoolId = cleanText(body.schoolId, 36);
      const loginPath = cleanText(body.loginPath || "/login/canvas", 300);
      if (!UUID.test(schoolId)) return res.status(400).json({ error: "A valid school is required." });
      if (!loginPath.startsWith("/") || loginPath.startsWith("//") || loginPath.includes("\\\\") ||
          /[?#\\u0000-\\u001f]/.test(loginPath)) {
        return res.status(400).json({ error: "Enter a relative Canvas login path, such as /login/canvas." });
      }
      let parsedPath;
      try { parsedPath = new URL(loginPath, "https://canvas.invalid"); }
      catch { return res.status(400).json({ error: "Enter a valid relative Canvas login path." }); }
      if (parsedPath.origin !== "https://canvas.invalid" || parsedPath.pathname !== loginPath) {
        return res.status(400).json({ error: "Only a same-school relative login path is allowed." });
      }
      const { error } = await admin.from("schools")
        .update({ canvas_login_path: loginPath, updated_at: new Date().toISOString() })
        .eq("id", schoolId);
      if (error) throw error;
      return res.status(200).json({ saved: true, loginPath });
    }

    if (action === "save_observer_credentials") {
      const schoolId = cleanText(body.schoolId, 36);
      const username = cleanText(body.username, 254);
      const password = String(body.password || "");
      if (!UUID.test(schoolId)) return res.status(400).json({ error: "A valid school is required." });
      if (!username || username.length > 254 || !password || password.length > 1024) {
        return res.status(400).json({ error: "Enter the Observer username and password." });
      }
      const { data: school, error: schoolError } = await admin.from("schools")
        .select("id,connection_status").eq("id", schoolId).maybeSingle();
      if (schoolError) throw schoolError;
      if (!school || school.connection_status === "rejected") return res.status(404).json({ error: "School not found or not eligible for setup." });
      const payload = {
        school_id: schoolId,
        encrypted_username: encryptCredential(username),
        encrypted_password: encryptCredential(password),
        credential_status: "stored",
        last_error_code: null,
        updated_at: new Date().toISOString()
      };
      const { error } = await admin.from("observer_connections").upsert(payload, { onConflict: "school_id" });
      if (error) throw error;
      return res.status(200).json({ saved: true, credentialStatus: "stored" });
    }

    if (action === "verify_student_identity") {
      const studentId = cleanText(body.studentId, 36);
      const canvasUserId = Number(body.canvasUserId);
      const displayName = cleanText(body.canvasDisplayName, 180);
      if (!UUID.test(studentId) || !Number.isSafeInteger(canvasUserId) || canvasUserId <= 0 || !displayName) {
        return res.status(400).json({ error: "Enter the numeric Canvas user ID and the student's displayed name." });
      }
      const { data: student, error: studentError } = await admin.from("observer_students")
        .select("id,school_id,pairing_status").eq("id", studentId).maybeSingle();
      if (studentError) throw studentError;
      if (!student || student.pairing_status !== "paired") return res.status(404).json({ error: "Only paired students can have their Canvas identity verified." });
      const { error } = await admin.from("observer_students").update({
        canvas_user_id: canvasUserId,
        canvas_display_name: displayName,
        identity_verified_at: new Date().toISOString(),
        identity_verified_by: user.id,
        updated_at: new Date().toISOString()
      }).eq("id", studentId);
      if (error) throw error;
      return res.status(200).json({ verified: true });
    }

    if (action === "admin_overview") {
      return res.status(200).json(await adminOverview());
    }

    if (action === "approve_request" || action === "reject_request") {
      const requestId = cleanText(body.requestId, 50);
      const { data: request, error: requestError } = await admin.from("school_requests")
        .select("id,school_id").eq("id", requestId).maybeSingle();
      if (requestError) throw requestError;
      if (!request) return res.status(404).json({ error: "Request not found." });
      const status = action === "approve_request" ? "approved" : "rejected";
      const { error } = await admin.from("school_requests")
        .update({ status, updated_at: new Date().toISOString() }).eq("id", requestId);
      if (error) throw error;
      if (action === "approve_request") {
        const { error: schoolError } = await admin.from("schools")
          .update({ connection_status: "pending_setup", updated_at: new Date().toISOString() })
          .eq("id", request.school_id);
        if (schoolError) throw schoolError;
      }
      return res.status(200).json({ updated: true, status });
    }

    if (action === "reveal_pairing_code") {
      const studentId = cleanText(body.studentId, 50);
      const { data, error } = await admin.from("observer_students")
        .select("id,encrypted_pairing_code,pairing_status").eq("id", studentId).maybeSingle();
      if (error) throw error;
      if (!data || data.pairing_status !== "code_submitted" || !data.encrypted_pairing_code) {
        return res.status(404).json({ error: "No active pairing code is available." });
      }
      return res.status(200).json({ pairingCode: decrypt(data.encrypted_pairing_code) });
    }

    if (action === "mark_student_paired") {
      const studentId = cleanText(body.studentId, 50);
      const { error } = await admin.from("observer_students").update({
        pairing_status: "paired", encrypted_pairing_code: null,
        paired_at: new Date().toISOString(), updated_at: new Date().toISOString()
      }).eq("id", studentId);
      if (error) throw error;
      return res.status(200).json({ updated: true });
    }

    if (action === "set_school_status") {
      const schoolId = cleanText(body.schoolId, 50);
      const status = body.status;
      if (!["active", "paused", "pending_setup"].includes(status)) {
        return res.status(400).json({ error: "Invalid school status." });
      }
      const { error } = await admin.from("schools").update({
        connection_status: status, updated_at: new Date().toISOString()
      }).eq("id", schoolId);
      if (error) throw error;
      return res.status(200).json({ updated: true, status });
    }

    return res.status(400).json({ error: "Unknown school Canvas action." });
  } catch (error) {
    console.error("School Canvas API error:", error?.message || "Unknown error");
    return res.status(500).json({ error: error?.message || "The request could not be completed." });
  }
}
