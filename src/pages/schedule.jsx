
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "../lib/supabase";

import {
  Plus,
  RefreshCw,
  CalendarRange,
  Layers,
  ListChecks,
  Calendar,
  Apple,
  Trash2,
  Circle,
  CircleCheck,
  Loader2,
  UploadCloud,
  BookOpen,
} from "lucide-react";
import { readCanvasLearningContent } from "../../scripts/canvas-observer/learning-content-reader.js";

import AddEventDialog from "../components/Schedule/AddEventDialog";
import { Button } from "../components/ui/button";

const typeColors = {
  assignment: "bg-amber-500/10 text-amber-600 border-amber-500/20",
  exam: "bg-rose-500/10 text-rose-600 border-rose-500/20",
  class: "bg-blue-500/10 text-blue-600 border-blue-500/20",
  personal: "bg-violet-500/10 text-violet-600 border-violet-500/20",
  study_session: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20",
};

function isCompleted(event) {
  return String(event.status || "").toLowerCase() === "completed";
}

function getEventDate(event) {
  const value = event.due_time || event.start_time || event.end_time;

  if (!value) return null;

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function getDisplayDate(event) {
  const date = getEventDate(event);

  if (!date) return "No date";

  return date.toLocaleDateString(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatDateTime(value) {
  if (!value) return null;

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return null;

  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function Schedule() {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [grouping, setGrouping] = useState("time");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [pageError, setPageError] = useState("");
  const [updatingIds, setUpdatingIds] = useState([]);
  const [learningItems, setLearningItems] = useState([]);
  const [canvasUrl, setCanvasUrl] = useState("");
  const [canvasFile, setCanvasFile] = useState(null);
  const [canvasPreview, setCanvasPreview] = useState([]);
  const [canvasNotice, setCanvasNotice] = useState("");
  const [canvasBusy, setCanvasBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setPageError("");

    try {
      const { data, error } = await supabase
        .from("events")
        .select("*")
        .order("start_time", { ascending: true })
        .limit(200);

      if (error) throw error;

      setEvents(data || []);
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.access_token) {
        const learningResponse = await fetch("/api/canvas-learning-items", {
          headers: { Authorization: "Bearer " + session.access_token }
        });
        const learningResult = await learningResponse.json();
        if (!learningResponse.ok) throw new Error(learningResult.error || "Couldn't load Canvas study topics.");
        setLearningItems(learningResult.items || []);
      } else {
        setLearningItems([]);
      }
    } catch (error) {
      console.error("Failed loading events:", error);
      setPageError(error?.message || "Couldn't load your schedule.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);


  const prepareCanvasImport = async () => {
    setPageError("");
    setCanvasNotice("");
    setCanvasPreview([]);
    if (!canvasFile) return setPageError("Choose a saved Canvas HTML page.");
    if (canvasFile.size > 5 * 1024 * 1024) return setPageError("The HTML file must be 5 MB or smaller.");
    let pageUrl;
    try { pageUrl = new URL(canvasUrl); }
    catch { return setPageError("Enter the HTTPS Canvas course or weekly-page URL."); }
    if (pageUrl.protocol !== "https:" || !/\/courses\/\d+/.test(pageUrl.pathname) || pageUrl.username || pageUrl.password || pageUrl.search || pageUrl.hash) {
      return setPageError("Use a clean HTTPS Canvas course/page URL without query parameters.");
    }
    try {
      const html = await canvasFile.text();
      const document = new DOMParser().parseFromString(html, "text/html");
      const result = readCanvasLearningContent(document, pageUrl.toString());
      const extracted = [...result.assignments, ...result.assessments, ...result.tasks, ...result.studyTopics, ...result.classActivities];
      setCanvasPreview(extracted);
      setCanvasNotice(extracted.length ? "Found " + extracted.length + " items. Review them, then add them to your Schedule." : "No supported items found on this page. Try a weekly agenda or Canvas assignments page.");
    } catch {
      setPageError("Couldn't read that HTML file.");
    }
  };

  const importCanvasItems = async () => {
    if (!canvasPreview.length) return;
    setCanvasBusy(true);
    setPageError("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Please sign in again.");
      const response = await fetch("/api/canvas-learning-items", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token },
        body: JSON.stringify({ items: canvasPreview })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Canvas import failed.");
      setCanvasNotice("Imported " + result.saved + " Canvas items. Added " + (result.calendarEventsCreated || 0) + " items to your Schedule.");
      setCanvasPreview([]);
      await load();
    } catch (error) {
      setPageError(error.message || "Canvas import failed.");
    } finally {
      setCanvasBusy(false);
    }
  };

  const toggleCompletion = async (event) => {
    if (updatingIds.includes(event.id)) return;

    const wasCompleted = isCompleted(event);
    const newStatus = wasCompleted ? "pending" : "completed";

    setUpdatingIds((current) => [...current, event.id]);
    setPageError("");

    try {
      const { data, error } = await supabase
        .from("events")
        .update({ status: newStatus })
        .eq("id", event.id)
        .select("id, status")
        .single();

      if (error) throw error;

      setEvents((current) =>
        current.map((item) =>
          item.id === event.id
            ? { ...item, status: data.status }
            : item
        )
      );
    } catch (error) {
      console.error("Failed updating completion:", error);
      setPageError(
        error?.message || "Couldn't update the assignment's completion status."
      );
    } finally {
      setUpdatingIds((current) =>
        current.filter((id) => id !== event.id)
      );
    }
  };

  const studyTopicsByCourse = useMemo(() => {
    const groups = new Map();
    for (const item of learningItems.filter((entry) => entry.kind === "study_topic")) {
      const course = item.course_name || "Course not specified";
      if (!groups.has(course)) groups.set(course, []);
      groups.get(course).push(item);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [learningItems]);

  const grouped = useMemo(() => {
    const now = new Date();

    const sorted = [...events].sort((a, b) => {
      const dateA = getEventDate(a);
      const dateB = getEventDate(b);

      if (!dateA && !dateB) return 0;
      if (!dateA) return 1;
      if (!dateB) return -1;

      return dateA - dateB;
    });

    const completed = sorted.filter(isCompleted);
    const active = sorted.filter((event) => !isCompleted(event));

    if (grouping === "priority") {
      const result = { High: [], Medium: [], Low: [] };

      active.forEach((event) => {
        const score = Number(event.importance_score) || 0;

        if (score >= 8) result.High.push(event);
        else if (score >= 5) result.Medium.push(event);
        else result.Low.push(event);
      });

      Object.values(result).forEach((items) => {
        items.sort((a, b) => {
          const dateA = getEventDate(a);
          const dateB = getEventDate(b);

          const pastA = dateA && dateA < now;
          const pastB = dateB && dateB < now;

          if (pastA && pastB) return dateB - dateA;
          if (pastA) return -1;
          if (pastB) return 1;

          if (!dateA && !dateB) return 0;
          if (!dateA) return 1;
          if (!dateB) return -1;

          return dateA - dateB;
        });
      });

      if (completed.length) {
        result.Completed = completed.sort(
          (a, b) => (getEventDate(b) || 0) - (getEventDate(a) || 0)
        );
      }

      return Object.fromEntries(
        Object.entries(result).filter(([, items]) => items.length)
      );
    }

    const past = [];
    const upcoming = [];
    const undated = [];

    active.forEach((event) => {
      const date = getEventDate(event);

      if (!date) {
        undated.push(event);
      } else if (date < now) {
        past.push(event);
      } else {
        upcoming.push(event);
      }
    });

    const result = {};

    if (past.length) {
      result["Past events"] = past.sort(
        (a, b) => getEventDate(b) - getEventDate(a)
      );
    }

    upcoming.forEach((event) => {
      const title = getDisplayDate(event);
      if (!result[title]) result[title] = [];
      result[title].push(event);
    });

    if (undated.length) result["No date set"] = undated;

    if (completed.length) {
      result["Completed"] = completed.sort(
        (a, b) => (getEventDate(b) || 0) - (getEventDate(a) || 0)
      );
    }

    return result;
  }, [events, grouping]);

  const deleteEvent = async (id) => {
    if (!window.confirm("Delete this event?")) return;

    try {
      const { error } = await supabase
        .from("events")
        .delete()
        .eq("id", id);

      if (error) throw error;

      await load();
    } catch (error) {
      console.error("Failed deleting event:", error);
      setPageError(error?.message || "Couldn't delete this event.");
    }
  };

  const handleCreated = async () => {
    await load();
  };

  return (
    <div className="mx-auto max-w-6xl px-5 py-8 md:px-10">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold">
            Smart Schedule
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Manage assignments, classes, and study sessions.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setGrouping((current) =>
                current === "time" ? "priority" : "time"
              )
            }
          >
            {grouping === "time" ? (
              <CalendarRange className="mr-2 size-4" />
            ) : (
              <Layers className="mr-2 size-4" />
            )}
            {grouping === "time" ? "By priority" : "By time"}
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => (window.location.href = "/google-sync")}
          >
            <Calendar className="mr-2 size-4" />
            Google
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => alert("Apple Calendar sync coming soon")}
          >
            <Apple className="mr-2 size-4" />
            Apple
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={load}
            disabled={loading}
          >
            <RefreshCw className="mr-2 size-4" />
            Refresh
          </Button>

          <Button size="sm" onClick={() => setDialogOpen(true)}>
            <Plus className="mr-2 size-4" />
            Add
          </Button>
        </div>
      </div>


      <section className="mb-6 rounded-2xl border border-border bg-card p-5">
        <div className="mb-2 flex items-center gap-2"><UploadCloud className="size-5 text-primary" /><h2 className="font-semibold">Import from Canvas</h2></div>
        <p className="mb-4 text-sm text-muted-foreground">Add Canvas assignments, quizzes, homework, and study topics directly to this Schedule. Choose a saved Canvas page and preview the results before importing.</p>
        <label className="mb-1 block text-xs font-medium" htmlFor="schedule-canvas-url">Canvas page URL</label>
        <input id="schedule-canvas-url" value={canvasUrl} onChange={event => setCanvasUrl(event.target.value)} placeholder="https://school.instructure.com/courses/123/pages/weekly-agenda" className="mb-3 w-full rounded-xl border border-input bg-background px-3 py-2.5 text-sm" />
        <label className="mb-1 block text-xs font-medium" htmlFor="schedule-canvas-file">Saved Canvas HTML file</label>
        <input id="schedule-canvas-file" type="file" accept=".html,.htm,text/html" onChange={event => { setCanvasFile(event.target.files?.[0] || null); setCanvasPreview([]); setCanvasNotice(""); }} className="block w-full text-sm" />
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={prepareCanvasImport} disabled={!canvasFile || !canvasUrl.trim()}>Preview Canvas page</Button>
          {canvasPreview.length > 0 && <Button size="sm" onClick={importCanvasItems} disabled={canvasBusy}>{canvasBusy ? "Importing..." : "Add " + canvasPreview.length + " items to Schedule"}</Button>}
        </div>
        {canvasNotice && <p className="mt-3 text-sm text-muted-foreground">{canvasNotice}</p>}
        {canvasPreview.length > 0 && <div className="mt-3 max-h-64 space-y-2 overflow-y-auto rounded-xl border border-border p-3">
          {canvasPreview.map((item, index) => <div key={item.kind + "-" + index} className="flex flex-wrap justify-between gap-2 text-sm">
            <span>{item.title}{item.dueText ? " · " + item.dueText : ""}</span><span className="rounded-full bg-muted px-2 py-1 text-xs">{item.kind.replace("_", " ")}</span>
          </div>)}
        </div>}
      </section>
      {pageError && (
        <p
          role="alert"
          className="mb-4 rounded-md border border-red-500/30 p-3 text-sm text-red-600"
        >
          {pageError}
        </p>
      )}

      {loading ? (
        <p>Loading schedule...</p>
      ) : events.length === 0 ? (
        <div className="rounded-xl border border-dashed p-10 text-center">
          <ListChecks className="mx-auto mb-3" />
          No events yet.
        </div>
      ) : Object.keys(grouped).length === 0 ? (
        <div className="rounded-xl border border-dashed p-10 text-center">
          <CircleCheck className="mx-auto mb-3 text-emerald-500" />
          All caught up! Everything is completed.
        </div>
      ) : (
        Object.entries(grouped).map(([title, items]) => (
          <div key={title} className="mb-6">
            <h2 className="mb-3 text-sm font-semibold">
              {title}
              {title === "Completed" && (
                <span className="ml-2 font-normal text-muted-foreground">
                  ({items.length})
                </span>
              )}
            </h2>

            <div className="space-y-2">
              {items.map((event) => {
                const start = formatDateTime(event.start_time);
                const due = formatDateTime(event.end_time || event.due_time);
                const end = formatDateTime(event.end_time);
                const completed = isCompleted(event);
                const updating = updatingIds.includes(event.id);

                return (
                  <div
                    key={event.id}
                    className={`flex flex-wrap justify-between gap-4 rounded-xl border border-border bg-card p-4 ${
                      completed ? "opacity-75" : ""
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <button
                        type="button"
                        onClick={() => toggleCompletion(event)}
                        disabled={updating}
                        aria-label={
                          completed
                            ? `Mark ${event.title} as incomplete`
                            : `Mark ${event.title} as completed`
                        }
                        title={
                          completed
                            ? "Mark as incomplete"
                            : "Mark as completed"
                        }
                        className="mt-0.5 shrink-0 rounded-full text-muted-foreground transition-colors hover:text-emerald-600 disabled:cursor-wait"
                      >
                        {updating ? (
                          <Loader2 className="size-5 animate-spin" />
                        ) : completed ? (
                          <CircleCheck className="size-5 text-emerald-500" />
                        ) : (
                          <Circle className="size-5" />
                        )}
                      </button>

                      <div className="min-w-0">
                        <div
                          className={`font-medium ${
                            completed
                              ? "text-muted-foreground line-through"
                              : ""
                          }`}
                        >
                          {event.title}
                        </div>

                        <div className="mt-1 text-xs capitalize text-muted-foreground">
                          {(event.type || "personal").replace("_", " ")}
                          {completed && (
                            <span className="ml-2 font-medium text-emerald-600">
                              Completed
                            </span>
                          )}
                        </div>

                        {(start || due || end) && (
                          <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                            {start && <div>Starts: {start}</div>}
                            {due && <div>Due: {due}</div>}
                            {end && <div>Ends: {end}</div>}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded border px-2 py-1 text-xs ${
                          typeColors[event.type] || typeColors.personal
                        }`}
                        title="Priority score"
                      >
                        Priority: {Number(event.importance_score) || 0}/10
                      </span>

                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Delete ${event.title}`}
                        onClick={() => deleteEvent(event.id)}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))
      )}


      {studyTopicsByCourse.length > 0 && (
        <section className="mb-6 rounded-2xl border border-border bg-card p-5">
          <div className="mb-3 flex items-center gap-2">
            <BookOpen className="size-5 text-emerald-600" />
            <h2 className="font-semibold">Study topics from Canvas</h2>
          </div>
          <div className="space-y-4">
            {studyTopicsByCourse.map(([courseName, topics]) => (
              <div key={courseName}>
                <h3 className="mb-2 text-sm font-semibold">{courseName}</h3>
                <div className="space-y-2">
                  {topics.map(item => (
                    <div key={item.id} className="rounded-lg bg-muted/50 px-3 py-2">
                      <p className="text-sm font-medium">{item.title}</p>
                      {item.section && <p className="mt-1 text-xs text-muted-foreground">{item.section}</p>}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <AddEventDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onCreated={handleCreated}
      />

    </div>
  );
}
