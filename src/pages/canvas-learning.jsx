import React, { useCallback, useEffect, useMemo, useState } from "react";
import { BookOpen, CalendarClock, ClipboardList, FileCheck2, GraduationCap, RefreshCw, Search, UploadCloud } from "lucide-react";
import { readCanvasLearningContent } from "../../scripts/canvas-observer/learning-content-reader.js";
import { supabase } from "../lib/supabase";

const FILTERS = [
  { id: "all", label: "Everything" },
  { id: "assignment", label: "Assignments" },
  { id: "assessment", label: "Tests & quizzes" },
  { id: "task", label: "Homework" },
  { id: "study_topic", label: "Study topics" },
  { id: "class_activity", label: "Class activities" }
];

const KIND_LABELS = {
  assignment: "Assignment",
  assessment: "Assessment",
  task: "Homework",
  study_topic: "Study topic",
  class_activity: "Class activity"
};

const KIND_STYLES = {
  assignment: "bg-amber-500/10 text-amber-700",
  assessment: "bg-rose-500/10 text-rose-700",
  task: "bg-sky-500/10 text-sky-700",
  study_topic: "bg-emerald-500/10 text-emerald-700",
  class_activity: "bg-muted text-muted-foreground"
};

async function fetchItems() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error("Please sign in again.");
  const response = await fetch("/api/canvas-learning-items", {
    headers: { Authorization: `Bearer ${session.access_token}` }
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Couldn't load Canvas learning content.");
  return result.items || [];
}

function formatDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString(undefined, {
    weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit"
  });
}

export default function CanvasLearning() {
  const [items, setItems] = useState([]);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [showUnpublished, setShowUnpublished] = useState(false);
  const [courseUrl, setCourseUrl] = useState("");
  const [selectedFile, setSelectedFile] = useState(null);
  const [preview, setPreview] = useState([]);
  const [diagnostics, setDiagnostics] = useState([]);
  const [importing, setImporting] = useState(false);
  const [importNotice, setImportNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try { setItems(await fetchItems()); }
    catch (err) { setError(err.message || "Couldn't load Canvas learning content."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return items.filter(item => {
      if (filter !== "all" && item.kind !== filter) return false;
      if (!showUnpublished && item.published === false) return false;
      if (query && ![item.title, item.course_name, item.section, item.source_text].some(value => String(value || "").toLowerCase().includes(query))) return false;
      return true;
    });
  }, [items, filter, search, showUnpublished]);

  const counts = useMemo(() => Object.fromEntries(
    FILTERS.map(option => [option.id, option.id === "all" ? items.length : items.filter(item => item.kind === option.id).length])
  ), [items]);

  async function prepareImport() {
    setError("");
    setImportNotice("");
    setPreview([]);
    setDiagnostics([]);
    if (!selectedFile) return setError("Choose a saved Canvas HTML page first.");
    if (selectedFile.size > 5 * 1024 * 1024) return setError("The HTML file must be 5 MB or smaller.");
    let parsedUrl;
    try { parsedUrl = new URL(courseUrl); }
    catch { return setError("Enter the Canvas page URL, starting with https://."); }
    if (parsedUrl.protocol !== "https:" || !/\\/courses\\/\\d+/.test(parsedUrl.pathname) || parsedUrl.username || parsedUrl.password) {
      return setError("Use the HTTPS Canvas course or weekly-page URL, without sign-in details or query parameters.");
    }
    try {
      const html = await selectedFile.text();
      const document = new DOMParser().parseFromString(html, "text/html");
      const result = readCanvasLearningContent(document, parsedUrl.toString());
      const extracted = [
        ...result.assignments,
        ...result.assessments,
        ...result.tasks,
        ...result.studyTopics,
        ...result.classActivities
      ];
      setPreview(extracted);
      setDiagnostics(result.diagnostics || []);
      if (!extracted.length) setImportNotice("No supported items were found. This page may use a layout that needs another parser rule.");
      else setImportNotice(`Found ${extracted.length} learning items. Review the categories before importing.`);
    } catch {
      setError("Couldn't read that HTML file. Try saving the Canvas page again.");
    }
  }

  async function saveImport() {
    if (!preview.length) return;
    setImporting(true);
    setError("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Please sign in again.");
      const response = await fetch("/api/canvas-learning-items", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ items: preview })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Import failed.");
      setImportNotice(`Saved ${result.saved} items. Added ${result.calendarEventsCreated || 0} dated items to your schedule.`);
      setPreview([]);
      await load();
    } catch (err) {
      setError(err.message || "Couldn't save Canvas learning content.");
    } finally {
      setImporting(false);
    }
  }

  return (
    <main className="mx-auto w-full max-w-5xl px-5 py-8 md:px-8">
      <header className="mb-7 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm text-muted-foreground">Canvas learning hub</p>
          <h1 className="mt-1 text-3xl font-semibold">Assignments & study material</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
            Keep teacher-posted assignments, quizzes, homework, and study topics separate so your schedule doesn't turn every class activity into homework.
          </p>
        </div>
        <button onClick={load} disabled={loading} className="inline-flex items-center gap-2 rounded-xl border border-border px-3 py-2 text-sm disabled:opacity-50">
          <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </header>

      {error && <div role="alert" className="mb-5 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm">{error}</div>}

      <section className="mb-5 rounded-2xl border border-border bg-card p-5">
        <div className="mb-3 flex items-center gap-2"><UploadCloud className="size-5 text-primary" /><h2 className="font-semibold">Import a saved Canvas page</h2></div>
        <p className="mb-4 text-sm text-muted-foreground">Choose a saved course or weekly-agenda HTML file. The file is parsed locally in your browser; only the extracted learning items are sent to 4.0.</p>
        <label className="mb-2 block text-xs font-medium" htmlFor="canvas-page-url">Canvas page URL (HTTPS, without query parameters)</label>
        <input id="canvas-page-url" value={courseUrl} onChange={event => setCourseUrl(event.target.value)} placeholder="https://your-school.instructure.com/courses/123/pages/weekly-agenda" className="mb-3 w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm" />
        <label className="mb-2 block text-xs font-medium" htmlFor="canvas-html-file">Saved Canvas HTML file</label>
        <input id="canvas-html-file" type="file" accept=".html,.htm,text/html" onChange={event => { setSelectedFile(event.target.files?.[0] || null); setPreview([]); setImportNotice(""); }} className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-muted file:px-3 file:py-2" />
        <div className="mt-3 flex flex-wrap gap-2">
          <button onClick={prepareImport} disabled={!selectedFile || !courseUrl.trim()} className="rounded-xl border border-border px-4 py-2 text-sm font-medium disabled:opacity-50">Read page and preview</button>
          {preview.length > 0 && <button onClick={saveImport} disabled={importing} className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">{importing ? "Importing..." : `Import ${preview.length} items`}</button>}
        </div>
        {importNotice && <p className="mt-3 text-sm text-emerald-700">{importNotice}</p>}
        {diagnostics.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Parser notes: {diagnostics.join(", ").replaceAll("_", " ")}</p>}
        {preview.length > 0 && <div className="mt-4 max-h-72 space-y-2 overflow-y-auto rounded-xl border border-border p-3">
          <p className="mb-2 text-xs font-semibold text-muted-foreground">Preview — check the categories before importing</p>
          {preview.map((item, index) => <div key={`${item.kind}-${index}`} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>{item.title}</span><span className="rounded-full bg-muted px-2 py-1 text-xs">{KIND_LABELS[item.kind] || item.kind}</span>
          </div>)}
        </div>}
      </section>

      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <Metric icon={ClipboardList} label="Assignments & homework" value={items.filter(item => ["assignment", "task"].includes(item.kind)).length} />
        <Metric icon={FileCheck2} label="Tests & quizzes" value={items.filter(item => item.kind === "assessment").length} />
        <Metric icon={BookOpen} label="Study topics" value={items.filter(item => item.kind === "study_topic").length} />
      </div>

      <section className="mb-5 rounded-2xl border border-border bg-card p-4">
        <div className="relative mb-4">
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search courses and learning content..." className="w-full rounded-xl border border-input bg-background py-2.5 pl-9 pr-3 text-sm" />
        </div>
        <div className="flex flex-wrap gap-2">
          {FILTERS.map(option => (
            <button key={option.id} onClick={() => setFilter(option.id)} className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${filter === option.id ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}>
              {option.label} <span className="ml-1 opacity-70">{counts[option.id] || 0}</span>
            </button>
          ))}
        </div>
        <label className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" checked={showUnpublished} onChange={event => setShowUnpublished(event.target.checked)} />
          Show unpublished items
        </label>
      </section>

      {loading ? <div className="rounded-2xl border border-dashed p-10 text-center text-sm text-muted-foreground">Loading learning content...</div> :
        visible.length === 0 ? (
          <div className="rounded-2xl border border-dashed p-10 text-center">
            <GraduationCap className="mx-auto mb-3 size-7 text-muted-foreground" />
            <h2 className="font-medium">No matching learning content yet</h2>
            <p className="mt-1 text-sm text-muted-foreground">Once an authorized Canvas import is connected, your assignments and study topics will appear here.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {visible.map(item => (
              <article key={item.id} className="rounded-2xl border border-border bg-card p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${KIND_STYLES[item.kind] || KIND_STYLES.class_activity}`}>{KIND_LABELS[item.kind] || "Learning item"}</span>
                      {item.published === false && <span className="rounded-full bg-amber-500/10 px-2.5 py-1 text-xs text-amber-700">Unpublished</span>}
                      {item.needs_review && <span className="rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">Date needs review</span>}
                    </div>
                    <h2 className="font-semibold">{item.title}</h2>
                    <p className="mt-1 text-xs text-muted-foreground">{item.course_name || "Course not specified"}{item.section ? ` · ${item.section}` : ""}</p>
                    {item.source_text && item.source_text !== item.title && <p className="mt-2 text-sm text-muted-foreground">{item.source_text}</p>}
                  </div>
                  <div className="shrink-0 text-right text-xs text-muted-foreground">
                    {item.due_at ? <div className="flex items-center gap-1"><CalendarClock className="size-3.5" /> {formatDate(item.due_at)}</div> :
                      item.due_text ? <div>Due: {item.due_text}</div> : null}
                    {item.day_label && <div className="mt-1">{item.day_label}</div>}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )
      }
    </main>
  );
}

function Metric({ icon: Icon, label, value }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <div className="mb-2 flex items-center gap-2 text-muted-foreground"><Icon className="size-4" /><span className="text-xs">{label}</span></div>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
    </div>
  );
}
