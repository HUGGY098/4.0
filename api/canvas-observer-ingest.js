import { createClient } from "@supabase/supabase-js";
import crypto from "node:crypto";

const admin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

const MAX_ITEMS = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KINDS = new Set(["assignment", "assessment", "task", "study_topic", "class_activity"]);

function clean(value, max = 1000) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function positiveId(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function dateValue(value) {
  if (typeof value !== "string" || !value.trim() || !/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(value)) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function verifyLease(token) {
  const [payload, signature, extra] = String(token || "").split(".");
  const secret = process.env.OBSERVER_WORKER_SECRET || "";
  if (!payload || !signature || extra || !secret) return null;
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!UUID.test(claims.schoolId || "") || !UUID.test(claims.studentUserId || "") ||
        !Number.isSafeInteger(claims.canvasUserId) || claims.canvasUserId <= 0 ||
        !Number.isSafeInteger(claims.exp) || claims.exp < Math.floor(Date.now() / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}

function sourceKey(item, schoolId) {
  const stable = item.canvasResourceId
    ? [schoolId, item.kind, item.canvasCourseId || "", item.canvasResourceId].join(":")
    : [schoolId, item.kind, item.canvasCourseId || "", item.dayLabel || "", item.section || "", item.title.toLowerCase()].join(":");
  return crypto.createHash("sha256").update(stable).digest("hex");
}
function priorityScore(kind, title, dueAt) {
  const text = String(title || "").toLowerCase();
  let score = kind === "assessment" || /\b(test|quiz|exam|assessment)\b/.test(text) ? 9
    : /\b(project|presentation|essay|research paper)\b/.test(text) ? 7
    : 6;
  if (dueAt) {
    const hours = (new Date(dueAt).getTime() - Date.now()) / 3600000;
    if (hours < 0) score += 2;
    else if (hours <= 24) score += 2;
    else if (hours <= 72) score += 1;
  }
  return Math.max(1, Math.min(10, score));
}


export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed." });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(500).json({ error: "Server database configuration is missing." });
  }

  try {
    const claims = verifyLease(req.headers.authorization?.replace(/^Bearer\s+/i, ""));
    if (!claims) return res.status(401).json({ error: "A valid, unexpired student sync lease is required." });

    const body = req.body || {};
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length > MAX_ITEMS) return res.status(400).json({ error: "Too many Canvas items in one sync." });

    const { data: school, error: schoolError } = await admin.from("schools")
      .select("id,connection_status,canvas_domain").eq("id", claims.schoolId).maybeSingle();
    if (schoolError) throw schoolError;
    if (!school || school.connection_status !== "active") {
      return res.status(403).json({ error: "This school's Observer sync is not active." });
    }

    const { data: pairing, error: pairingError } = await admin.from("observer_students")
      .select("pairing_status,canvas_user_id,identity_verified_at")
      .eq("school_id", claims.schoolId).eq("user_id", claims.studentUserId).maybeSingle();
    if (pairingError) throw pairingError;
    if (!pairing || pairing.pairing_status !== "paired" || !pairing.identity_verified_at ||
        Number(pairing.canvas_user_id) !== claims.canvasUserId) {
      return res.status(403).json({ error: "The verified student pairing changed. Sync was stopped." });
    }

    const rows = [];
    for (const raw of items) {
      const kind = clean(raw?.kind, 40);
      const title = clean(raw?.title, 500);
      if (!KINDS.has(kind) || !title) continue;
      const canvasCourseId = positiveId(raw.canvasCourseId);
      const canvasResourceId = positiveId(raw.canvasResourceId);
      const startAt = dateValue(raw.startAt);
      const dueAt = dateValue(raw.dueAt);
      let sourceUrl = null;
      if (raw.url) {
        try {
          const parsed = new URL(String(raw.url));
          if (parsed.protocol === "https:" && parsed.hostname === school.canvas_domain) {
            parsed.search = "";
            parsed.hash = "";
            sourceUrl = parsed.toString().slice(0, 1500);
          }
        } catch { /* discard untrusted source URLs */ }
      }
      const item = {
        kind, title, canvasCourseId, canvasResourceId, startAt, dueAt, sourceUrl,
        courseName: clean(raw.courseName, 250) || null,
        dueText: clean(raw.dueText, 250) || null,
        dayLabel: clean(raw.day, 60) || null,
        section: clean(raw.section, 160) || null,
        sourceText: clean(raw.sourceText || title, 1000),
        published: typeof raw.published === "boolean" ? raw.published : null,
        needsReview: Boolean(raw.needsReview || (raw.dueText && !dueAt))
      };
      rows.push({
        user_id: claims.studentUserId,
        school_id: claims.schoolId,
        canvas_course_id: item.canvasCourseId,
        canvas_resource_id: item.canvasResourceId,
        kind: item.kind,
        title: item.title,
        course_name: item.courseName,
        start_at: item.startAt,
        due_at: item.dueAt,
        due_text: item.dueText,
        day_label: item.dayLabel,
        section: item.section,
        source_text: item.sourceText,
        source_url: item.sourceUrl,
        published: item.published,
        needs_review: item.needsReview,
        source_key: sourceKey(item, claims.schoolId),
        updated_at: new Date().toISOString()
      });
    }

    if (!rows.length) return res.status(200).json({ success: true, received: items.length, saved: 0, eventsCreated: 0, eventsUpdated: 0 });
    const uniqueRows = [...new Map(rows.map(row => [row.source_key, row])).values()];
    const { data: saved, error: saveError } = await admin.from("canvas_learning_items")
      .upsert(uniqueRows, { onConflict: "user_id,source_key" })
      .select("id,event_id,kind,title,course_name,start_at,due_at,published");
    if (saveError) throw saveError;

    let eventsCreated = 0;
    let eventsUpdated = 0;
    for (const item of saved || []) {
      if (!["assignment", "assessment", "task"].includes(item.kind) || item.published === false) continue;
      const eventPayload = {
        user_id: claims.studentUserId,
        title: item.title,
        type: item.kind === "assessment" ? "exam" : "assignment",
        course: item.course_name || "",
        start_time: item.start_at || item.due_at,
        end_time: item.due_at,
        source: "canvas",
        importance_score: priorityScore(item.kind, item.title, item.due_at)
      };

      let eventId = item.event_id;
      if (!eventId) {
        let lookup = admin.from("events").select("id")
          .eq("user_id", claims.studentUserId).eq("source", "canvas")
          .eq("title", item.title).eq("course", item.course_name || "");
        lookup = item.due_at ? lookup.eq("end_time", item.due_at) : lookup.is("end_time", null);
        const { data: existing, error: lookupError } = await lookup.limit(1).maybeSingle();
        if (lookupError) throw lookupError;
        eventId = existing?.id || null;
      }

      if (eventId) {
        const { error } = await admin.from("events").update(eventPayload)
          .eq("id", eventId).eq("user_id", claims.studentUserId);
        if (error) throw error;
        eventsUpdated++;
      } else {
        const { data: createdEvent, error } = await admin.from("events")
          .insert({ ...eventPayload, status: "pending" }).select("id").single();
        if (error) throw error;
        eventId = createdEvent.id;
        eventsCreated++;
      }

      if (eventId !== item.event_id) {
        const { error: linkError } = await admin.from("canvas_learning_items")
          .update({ event_id: eventId }).eq("id", item.id).eq("user_id", claims.studentUserId);
        if (linkError) throw linkError;
      }
    }

    return res.status(200).json({
      success: true,
      received: items.length,
      saved: saved?.length || 0,
      eventsCreated,
      eventsUpdated
    });
  } catch (error) {
    console.error("Observer sync ingest failed:", error?.message || "Unknown error");
    return res.status(500).json({ error: "Observer sync data could not be saved." });
  }
}
