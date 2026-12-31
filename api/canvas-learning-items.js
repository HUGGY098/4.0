import { createClient } from "@supabase/supabase-js";
import crypto from "node:crypto";

const admin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KINDS = new Set(["assignment", "assessment", "task", "study_topic", "class_activity"]);
const MAX_ITEMS = 300;

function clean(value, max = 1000) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function positiveId(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function dateValue(value) {
  if (typeof value !== "string" || !/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(value)) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function sourceKey(item) {
  // Canvas course/resource IDs are only unique within a Canvas instance.
  // Include the school scope so two schools cannot collide for one 4.0 user.
  const stable = item.canvasResourceId
    ? [item.schoolId || "manual", item.kind, item.canvasCourseId || "", item.canvasResourceId].join(":")
    : [item.schoolId || "manual", item.kind, item.canvasCourseId || "", item.dayLabel || "", item.section || "", item.title.toLowerCase()].join(":");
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


async function authenticatedUser(req) {
  const header = String(req.headers.authorization || "");
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  return error ? null : data.user || null;
}

async function verifySchoolScope(userId, schoolId, canvasCourseId) {
  if (!schoolId) return null;
  if (!UUID.test(schoolId)) throw new Error("Invalid school selection.");
  const { data, error } = await admin.from("observer_students")
    .select("school_id,pairing_status,canvas_user_id,identity_verified_at,schools(connection_status,canvas_domain)")
    .eq("school_id", schoolId).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!data || data.pairing_status !== "paired" || !data.identity_verified_at || !data.canvas_user_id) {
    throw new Error("Your Canvas identity has not been verified for this school.");
  }
  if (data.schools?.connection_status !== "active") throw new Error("This school's Canvas connection is not active.");
  return data;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!["GET", "POST"].includes(req.method)) return res.status(405).json({ error: "Method not allowed." });

  try {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(500).json({ error: "Server database configuration is missing." });
    }
    const user = await authenticatedUser(req);
    if (!user) return res.status(401).json({ error: "Please sign in again." });

    if (req.method === "GET") {
      const kind = clean(req.query?.kind, 40);
      let query = admin.from("canvas_learning_items").select("*")
        .eq("user_id", user.id).order("due_at", { ascending: true, nullsFirst: false })
        .order("created_at", { ascending: false }).limit(500);
      if (KINDS.has(kind)) query = query.eq("kind", kind);
      const { data, error } = await query;
      if (error) throw error;
      return res.status(200).json({ items: data || [] });
    }

    const body = req.body || {};
    if (!Array.isArray(body.items) || body.items.length > MAX_ITEMS) {
      return res.status(400).json({ error: `Send no more than ${MAX_ITEMS} learning items.` });
    }
    const schoolId = clean(body.schoolId, 36);
    const school = schoolId ? await verifySchoolScope(user.id, schoolId) : null;
    const rows = [];

    for (const raw of body.items) {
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
          if (parsed.protocol === "https:" && school?.schools?.canvas_domain && parsed.hostname === school.schools.canvas_domain) {
            parsed.search = "";
            parsed.hash = "";
            sourceUrl = parsed.toString().slice(0, 1500);
          }
        } catch { /* discard malformed or untrusted source URL */ }
      }

      const item = {
        kind,
        title,
        courseName: clean(raw.courseName, 250) || null,
        canvasCourseId,
        canvasResourceId,
        startAt,
        dueAt,
        dueText: clean(raw.dueText, 250) || null,
        dayLabel: clean(raw.day, 60) || null,
        section: clean(raw.section, 160) || null,
        sourceText: clean(raw.sourceText || title, 1000),
        sourceUrl,
        published: typeof raw.published === "boolean" ? raw.published : null,
        needsReview: Boolean(raw.needsReview || (raw.dueText && !dueAt)),
        schoolId: schoolId || null
      };
      rows.push({
        user_id: user.id,
        school_id: item.schoolId,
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
        source_key: sourceKey(item),
        updated_at: new Date().toISOString()
      });
    }

    if (!rows.length) return res.status(400).json({ error: "No valid learning items were provided." });
    const uniqueRows = [...new Map(rows.map(row => [row.source_key, row])).values()];
    const { data, error } = await admin.from("canvas_learning_items")
      .upsert(uniqueRows, { onConflict: "user_id,source_key" })
      .select("id,event_id,kind,title,course_name,start_at,due_at,due_text,published,needs_review");
    if (error) throw error;

    let calendarEventsCreated = 0;
    let calendarEventsUpdated = 0;
    for (const item of data || []) {
      if (!["assignment", "assessment", "task"].includes(item.kind) || item.published === false) continue;
      const eventPayload = {
        user_id: user.id,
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
          .eq("user_id", user.id).eq("source", "canvas")
          .eq("title", item.title).eq("course", item.course_name || "");
        lookup = item.due_at ? lookup.eq("end_time", item.due_at) : lookup.is("end_time", null);
        const { data: existing, error: lookupError } = await lookup.limit(1).maybeSingle();
        if (lookupError) throw lookupError;
        eventId = existing?.id || null;
      }

      if (eventId) {
        const { error } = await admin.from("events").update(eventPayload)
          .eq("id", eventId).eq("user_id", user.id);
        if (error) throw error;
        calendarEventsUpdated++;
      } else {
        const { data: createdEvent, error } = await admin.from("events")
          .insert({ ...eventPayload, status: "pending" }).select("id").single();
        if (error) throw error;
        eventId = createdEvent.id;
        calendarEventsCreated++;
      }

      if (eventId !== item.event_id) {
        const { error: linkError } = await admin.from("canvas_learning_items")
          .update({ event_id: eventId }).eq("id", item.id).eq("user_id", user.id);
        if (linkError) throw linkError;
      }
    }

    return res.status(200).json({
      success: true,
      received: body.items.length,
      saved: data?.length || 0,
      calendarEventsCreated,
      calendarEventsUpdated,
      items: data || []
    });
  } catch (error) {
    const message = error?.message || "Canvas learning items could not be saved.";
    const status = /invalid school|identity has not|connection is not active/i.test(message) ? 403 : 500;
    console.error("Canvas learning item API error:", message);
    return res.status(status).json({ error: status === 403 ? message : "Canvas learning items could not be saved." });
  }
}
