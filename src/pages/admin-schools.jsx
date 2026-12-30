import React, { useEffect, useState } from "react";
import { Check, Clock3, Copy, ExternalLink, RefreshCw, ShieldAlert, Users, X } from "lucide-react";
import { supabase } from "../lib/supabase";

async function callApi(payload) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error("Please sign in again.");
  const response = await fetch("/api/canvas-schools", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Request failed.");
  return result;
}

export default function AdminSchools() {
  const [data, setData] = useState({ requests: [], schools: [], syncLogs: [] });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revealed, setRevealed] = useState({});
  const [credentials, setCredentials] = useState({});
  const [loginPaths, setLoginPaths] = useState({});
  const [identities, setIdentities] = useState({});

  async function refresh() {
    setLoading(true); setError("");
    try { setData(await callApi({ action: "admin_overview" })); }
    catch (err) { setError(err.message); }
    finally { setLoading(false); }
  }

  useEffect(() => { refresh(); }, []);

  async function act(id, action, extra = {}) {
    setBusyId(id); setError(""); setNotice("");
    try {
      await callApi({ action, requestId: id, studentId: id, ...extra });
      if (action === "mark_student_paired") {
        setRevealed(current => {
          const next = { ...current };
          delete next[id];
          return next;
        });
      }
      setNotice("Updated successfully.");
      await refresh();
    } catch (err) { setError(err.message); }
    finally { setBusyId(""); }
  }

  async function reveal(studentId) {
    setBusyId(studentId); setError("");
    try {
      const result = await callApi({ action: "reveal_pairing_code", studentId });
      setRevealed(current => ({ ...current, [studentId]: result.pairingCode }));
    } catch (err) { setError(err.message); }
    finally { setBusyId(""); }
  }

  async function copy(value) {
    try { await navigator.clipboard.writeText(value); setNotice("Pairing code copied. Use it only to complete the approved Canvas pairing."); }
    catch { setError("Clipboard access was blocked. You can select and copy the code manually."); }
  }

  async function setSchoolStatus(schoolId, status) {
    setBusyId(schoolId); setError(""); setNotice("");
    try { await callApi({ action: "set_school_status", schoolId, status }); setNotice("School status updated."); await refresh(); }
    catch (err) { setError(err.message); }
    finally { setBusyId(""); }
  }


  async function saveLoginPath(schoolId) {
    const loginPath = loginPaths[schoolId] ?? "/login/canvas";
    setBusyId(schoolId); setError(""); setNotice("");
    try {
      await callApi({ action: "save_canvas_login_path", schoolId, loginPath });
      setNotice("Canvas Parent login path saved for this school.");
      await refresh();
    } catch (err) { setError(err.message); }
    finally { setBusyId(""); }
  }

  async function saveCredentials(schoolId) {
    const form = credentials[schoolId] || {};
    setBusyId(schoolId); setError(""); setNotice("");
    try {
      await callApi({ action: "save_observer_credentials", schoolId, username: form.username || "", password: form.password || "" });
      setCredentials(current => ({ ...current, [schoolId]: { username: "", password: "" } }));
      setNotice("Observer credentials encrypted and saved for this school. They are not displayed again.");
      await refresh();
    } catch (err) { setError(err.message); }
    finally { setBusyId(""); }
  }

  async function verifyIdentity(studentId) {
    const form = identities[studentId] || {};
    setBusyId(studentId); setError(""); setNotice("");
    try {
      await callApi({ action: "verify_student_identity", studentId, canvasUserId: form.canvasUserId, canvasDisplayName: form.canvasDisplayName });
      setNotice("Canvas identity verified for this student and school.");
      await refresh();
    } catch (err) { setError(err.message); }
    finally { setBusyId(""); }
  }

  function updateForm(setter, id, field, value) {
    setter(current => ({ ...current, [id]: { ...(current[id] || {}), [field]: value } }));
  }

  const pending = data.requests.filter(item => item.status === "pending");
  return (
    <main className="mx-auto w-full max-w-6xl px-5 py-10 md:px-8">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-sm text-muted-foreground">Private 4.0 tools</p><h1 className="text-3xl font-semibold">School connections</h1><p className="mt-1 text-sm text-muted-foreground">Review requests and manage approved Observer pairing.</p></div>
        <button onClick={refresh} className="inline-flex items-center gap-2 rounded-xl border border-border px-3 py-2 text-sm"><RefreshCw className="size-4" /> Refresh</button>
      </div>
      {notice && <div className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm">{notice}</div>}
      {error && <div role="alert" className="mb-4 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm">{error}</div>}

      <section className="mb-8 grid gap-3 sm:grid-cols-3">
        <Metric label="Pending requests" value={pending.length} icon={Clock3} />
        <Metric label="Schools" value={data.schools.length} icon={ExternalLink} />
        <Metric label="Paired students" value={data.schools.reduce((sum, school) => sum + school.students.filter(student => student.pairing_status === "paired").length, 0)} icon={Users} />
      </section>

      <section className="mb-8 rounded-2xl border border-border bg-card p-5">
        <h2 className="mb-4 text-lg font-semibold">School requests</h2>
        {loading ? <p className="text-sm text-muted-foreground">Loading...</p> : pending.length === 0 ? <p className="text-sm text-muted-foreground">No pending requests.</p> : (
          <div className="space-y-3">
            {pending.map(request => (
              <div key={request.id} className="rounded-xl border border-border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div><h3 className="font-medium">{request.schools?.name || "Unknown school"}</h3><p className="mt-1 text-xs text-muted-foreground">{request.schools?.canvas_domain || "Canvas domain not provided"} · User ID: {request.user_id}</p><p className="mt-1 text-xs text-muted-foreground">Requested {new Date(request.created_at).toLocaleDateString()}</p></div>
                  <div className="flex gap-2">
                    <button disabled={!!busyId} onClick={() => act(request.id, "approve_request")} className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground disabled:opacity-50"><Check className="size-3.5" /> Approve</button>
                    <button disabled={!!busyId} onClick={() => act(request.id, "reject_request")} className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-2 text-xs disabled:opacity-50"><X className="size-3.5" /> Reject</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="mb-8 rounded-2xl border border-border bg-card p-5">
        <h2 className="mb-4 text-lg font-semibold">Schools and Observer pairing</h2>
        {data.schools.length === 0 ? <p className="text-sm text-muted-foreground">No schools yet.</p> : <div className="space-y-4">
          {data.schools.map(school => (
            <div key={school.id} className="rounded-xl border border-border p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div><h3 className="font-semibold">{school.name}</h3><p className="text-xs text-muted-foreground">{school.canvas_domain || "Canvas domain not provided"} · {school.students.length} student records</p><p className="mt-1 text-xs">Status: <strong>{school.connection_status.replaceAll("_", " ")}</strong></p><p className="mt-1 text-xs text-muted-foreground">Observer credentials: {school.observerConnection?.credential_status || "not configured"}</p></div>
                <div className="flex flex-wrap gap-2">
                  <button disabled={!!busyId} onClick={() => setSchoolStatus(school.id, "active")} className="rounded-lg border border-border px-3 py-2 text-xs disabled:opacity-50">Set active</button>
                  <button disabled={!!busyId} onClick={() => setSchoolStatus(school.id, "paused")} className="rounded-lg border border-border px-3 py-2 text-xs disabled:opacity-50">Pause</button>
                </div>
              </div>
              <div className="mt-4 rounded-xl border border-border bg-muted/20 p-4">
                <h4 className="text-sm font-semibold">Canvas Parent login route</h4>
                <p className="mt-1 text-xs text-muted-foreground">Set the relative login path used by this school's Observer account. The default is /login/canvas. FISD uses this route; other schools can use their own verified path. Only paths on the school's Canvas domain are allowed.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <input aria-label={`${school.name} Canvas login path`} value={loginPaths[school.id] ?? school.canvas_login_path ?? "/login/canvas"} onChange={event => setLoginPaths(current => ({ ...current, [school.id]: event.target.value }))} placeholder="/login/canvas" className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm" />
                  <button disabled={!!busyId} onClick={() => saveLoginPath(school.id)} className="rounded-lg border border-border px-3 py-2 text-xs disabled:opacity-50">{busyId === school.id ? "Saving..." : "Save login path"}</button>
                </div>
                <h4 className="mt-4 text-sm font-semibold">Observer account setup</h4>
                <p className="mt-1 text-xs text-muted-foreground">For an authorized school administrator only. Enter the school's dedicated Observer account username and password. Never enter a personal student, teacher, or staff account. Credentials are encrypted on the server and cannot be viewed again.</p>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  <input aria-label="Observer username" autoComplete="off" value={credentials[school.id]?.username || ""} onChange={event => updateForm(setCredentials, school.id, "username", event.target.value)} placeholder="Observer username / email" className="min-w-0 rounded-lg border border-border bg-background px-3 py-2 text-sm" />
                  <input aria-label="Observer password" type="password" autoComplete="new-password" value={credentials[school.id]?.password || ""} onChange={event => updateForm(setCredentials, school.id, "password", event.target.value)} placeholder="Observer password" className="min-w-0 rounded-lg border border-border bg-background px-3 py-2 text-sm" />
                </div>
                <button disabled={!!busyId || !credentials[school.id]?.username || !credentials[school.id]?.password} onClick={() => saveCredentials(school.id)} className="mt-3 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground disabled:opacity-50">{busyId === school.id ? "Saving..." : "Encrypt and save credentials"}</button>
              </div>
              {school.students.length > 0 && <div className="mt-4 space-y-2">
                {school.students.map(student => (
                  <div key={student.id} className="rounded-lg bg-muted/40 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div><p className="text-sm font-medium">Student {student.user_id}</p><p className="text-xs text-muted-foreground">Pairing: {student.pairing_status.replaceAll("_", " ")}</p></div>
                      <div className="flex flex-wrap gap-2">
                        {student.pairing_status === "code_submitted" && <button disabled={!!busyId} onClick={() => reveal(student.id)} className="rounded-lg border border-border px-3 py-2 text-xs disabled:opacity-50">Reveal code</button>}
                        {student.pairing_status === "code_submitted" && <button disabled={!!busyId} onClick={() => act(student.id, "mark_student_paired")} className="rounded-lg bg-primary px-3 py-2 text-xs text-primary-foreground disabled:opacity-50">Mark paired</button>}
                      </div>
                    </div>
                    {revealed[student.id] && <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background p-2"><code className="break-all text-sm">{revealed[student.id]}</code><button onClick={() => copy(revealed[student.id])} className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs"><Copy className="size-3" /> Copy</button></div>}
                    <div className="mt-3 rounded-lg border border-border bg-background p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-medium">Canvas identity: {student.identity_verified_at ? "Verified" : "Not verified"}</p>
                        {student.canvas_user_id && <p className="text-xs text-muted-foreground">Canvas ID: {student.canvas_user_id} · {student.canvas_display_name}</p>}
                      </div>
                      {student.pairing_status === "paired" && <><p className="mt-1 text-xs text-muted-foreground">An authorized school administrator must compare the student's Canvas profile with the correct 4.0 account before saving this mapping.</p>
                        <div className="mt-2 grid gap-2 sm:grid-cols-2">
                          <input inputMode="numeric" value={identities[student.id]?.canvasUserId ?? (student.canvas_user_id || "")} onChange={event => updateForm(setIdentities, student.id, "canvasUserId", event.target.value)} placeholder="Numeric Canvas user ID" className="min-w-0 rounded-lg border border-border bg-background px-3 py-2 text-sm" />
                          <input value={identities[student.id]?.canvasDisplayName ?? (student.canvas_display_name || "")} onChange={event => updateForm(setIdentities, student.id, "canvasDisplayName", event.target.value)} placeholder="Name shown in Canvas" className="min-w-0 rounded-lg border border-border bg-background px-3 py-2 text-sm" />
                        </div>
                        <button disabled={!!busyId || !identities[student.id]?.canvasUserId || !identities[student.id]?.canvasDisplayName} onClick={() => verifyIdentity(student.id)} className="mt-2 rounded-lg border border-border px-3 py-2 text-xs disabled:opacity-50">Verify Canvas identity</button>
                      </>}
                    </div>
                  </div>
                ))}
              </div>}
            </div>
          ))}
        </div>}
      </section>

      <section className="rounded-2xl border border-border bg-card p-5">
        <h2 className="mb-3 text-lg font-semibold">Daily sync history</h2>
        <div className="mb-3 flex items-start gap-2 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300"><ShieldAlert className="mt-0.5 size-4 shrink-0" /><p>The daily scheduler is scaffolded, but actual assignment syncing is not active until the approved Observer browser worker is connected. A blocked log means no Canvas data was accessed.</p></div>
        {data.syncLogs.length === 0 ? <p className="text-sm text-muted-foreground">No sync runs recorded yet.</p> : <div className="space-y-2">{data.syncLogs.map(log => <div key={log.id} className="flex flex-wrap justify-between gap-2 rounded-lg bg-muted/40 p-3 text-sm"><span>{data.schools.find(school => school.id === log.school_id)?.name || "School"} · {log.status}</span><span className="text-xs text-muted-foreground">{new Date(log.started_at).toLocaleString()}</span></div>)}</div>}
      </section>
    </main>
  );
}

function Metric({ label, value, icon: Icon }) {
  return <div className="rounded-xl border border-border bg-card p-4"><Icon className="size-4 text-muted-foreground" /><p className="mt-2 text-2xl font-semibold">{value}</p><p className="text-xs text-muted-foreground">{label}</p></div>;
}
