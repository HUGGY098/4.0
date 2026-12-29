import { createClient } from "@supabase/supabase-js";
import crypto from "node:crypto";

const admin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_ASSIGNMENTS = 500;

function authorized(req) {
  const expected = process.env.OBSERVER_WORKER_SECRET || "";
  const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function clean(value, max) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
}

function validPositiveId(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function validDate(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || !/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(value)) return null;
  return date.toISOString();
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed." });
  }

  if (!authorized(req)) {
    return res.status(401).json({ error: "Unauthorized Observer worker." });
  }

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(500).json({ error: "Server database configuration is missing." });
  }

  try {
    const body = req.body || {};
    const schoolId = clean(body.schoolId, 36);
    const studentUserId = clean(body.studentUserId, 36);
    const canvasUserId = validPositiveId(body.canvasUserId);
    const assignments = body.assignments;

    if (!UUID.test(schoolId) || !UUID.test(studentUserId) || !canvasUserId) {
      return res.status(400).json({ error: "A valid schoolId, studentUserId, and verified numeric canvasUserId are required." });
    }
    if (!Array.isArray(assignments) || assignments.length > MAX_ASSIGNMENTS) {
      return res.status(400).json({ error: `Send an assignments array with no more than ${MAX_ASSIGNMENTS} records.` });
    }

    const { data: school, error: schoolError } = await admin
      .from("schools")
      .select("id,connection_status")
      .eq("id", schoolId)
      .maybeSingle();
    if (schoolError) throw schoolError;
    if (!school || school.connection_status !== "active") {
      return res.status(403).json({ error: "This school's Observer sync is not active." });
    }

    const { data: pairing, error: pairingError } = await admin
      .from("observer_students")
      .select("id,pairing_status,canvas_user_id,identity_verified_at")
      .eq("school_id", schoolId)
      .eq("user_id", studentUserId)
      .maybeSingle();
    if (pairingError) throw pairingError;
    if (!pairing || pairing.pairing_status !== "paired" || !pairing.identity_verified_at || Number(pairing.canvas_user_id) !== canvasUserId) {
      return res.status(403).json({ error: "The Canvas identity does not match this student’s verified pairing for this school." });
    }

    let imported = 0;
    let updated = 0;
    let skipped = 0;

    for (const item of assignments) {
      const assignmentId = validPositiveId(item?.canvasAssignmentId);
      const courseId = validPositiveId(item?.canvasCourseId);
      const dueAt = validDate(item?.dueAt);
      const title = clean(item?.title, 500);
      const courseName = clean(item?.courseName, 250);

      if (!assignmentId || !courseId || !dueAt || !title) {
        skipped++;
        continue;
      }

      const { data: existing, error: lookupError } = await admin
        .from("canvas_imports")
        .select("event_id")
        .eq("user_id", studentUserId)
        .eq("canvas_assignment_id", assignmentId)
        .maybeSingle();
      if (lookupError) throw lookupError;

      const event = {
        user_id: studentUserId,
        title,
        type: "assignment",
        course: courseName,
        start_time: null,
        due_time: dueAt,
        end_time: null,
        importance_score: 5,
        source: "canvas"
      };

      let eventId = existing?.event_id;
      if (eventId) {
        const { error: updateError } = await admin
          .from("events")
          .update(event)
          .eq("id", eventId)
          .eq("user_id", studentUserId);
        if (updateError) throw updateError;
        updated++;
      } else {
        const { data: created, error: insertError } = await admin
          .from("events")
          .insert({ ...event, status: "pending" })
          .select("id")
          .single();
        if (insertError) throw insertError;
        eventId = created.id;
        imported++;
      }

      const { error: mapError } = await admin
        .from("canvas_imports")
        .upsert({
          user_id: studentUserId,
          canvas_assignment_id: assignmentId,
          canvas_course_id: courseId,
          event_id: eventId
        }, { onConflict: "user_id,canvas_assignment_id" });
      if (mapError) throw mapError;
    }

    return res.status(200).json({
      success: true,
      schoolId,
      studentUserId,
      canvasUserId,
      received: assignments.length,
      imported,
      updated,
      skipped
    });
  } catch (error) {
    console.error("Observer assignment import failed:", error?.message || "Unknown error");
    return res.status(500).json({ error: "Observer assignment import failed." });
  }
}
