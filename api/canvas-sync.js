import { createClient } from "@supabase/supabase-js";

const admin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed." });
  }

  const expected = process.env.CRON_SECRET || "";
  const supplied = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!expected || supplied !== expected) {
    return res.status(401).json({ error: "Unauthorized scheduled request." });
  }

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(500).json({ error: "Server database configuration is missing." });
  }

  try {
    const { data: schools, error } = await admin.from("schools")
      .select("id,name").eq("connection_status", "active");
    if (error) throw error;

    const results = [];
    for (const school of schools || []) {
      const now = new Date().toISOString();
      const { error: logError } = await admin.from("canvas_sync_logs").insert({
        school_id: school.id,
        status: "blocked",
        started_at: now,
        finished_at: now,
        message: "Daily sync is scheduled, but the authorized Observer browser worker has not been connected yet. No Canvas data was accessed."
      });
      if (logError) throw logError;
      results.push({ schoolId: school.id, status: "blocked", reason: "observer_worker_not_configured" });
    }

    return res.status(200).json({
      scheduled: true,
      schoolsFound: results.length,
      results,
      message: "The daily scheduler ran. Actual Canvas syncing remains disabled until an approved Observer automation worker is configured."
    });
  } catch (error) {
    console.error("Canvas scheduled sync error:", error?.message || "Unknown error");
    return res.status(500).json({ error: "The scheduled Canvas job failed." });
  }
}
