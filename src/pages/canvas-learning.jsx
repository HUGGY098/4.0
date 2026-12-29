import React, { useCallback, useEffect, useMemo, useState } from "react";
import { BookOpen, CalendarClock, ClipboardList, FileCheck2, GraduationCap, RefreshCw, Search } from "lucide-react";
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
