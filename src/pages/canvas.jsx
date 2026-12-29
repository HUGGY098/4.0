import React, { useEffect, useState } from "react";
import { CheckCircle2, Clock3, GraduationCap, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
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

export default function CanvasSchool() {
  const [requests, setRequests] = useState([]);
  const [pairing, setPairing] = useState(null);
  const [schoolName, setSchoolName] = useState("");
  const [canvasDomain, setCanvasDomain] = useState("");
  const [message, setMessage] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [pairingConsent, setPairingConsent] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [schoolAlreadyPaired, setSchoolAlreadyPaired] = useState(null);

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const result = await callApi({ action: "my_status" });
      setRequests(result.requests || []);
      setPairing(result.pairing || null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { refresh(); }, []);

  async function submitRequest(event) {
    event.preventDefault();
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await callApi({ action: "request_connection", schoolName, canvasDomain, message });
      setSchoolAlreadyPaired(result.alreadyPaired || null);
      setNotice(result.alreadyPaired ? "This school is already connected to 4.0. You do not need another request." : result.alreadyRequested ? "You already have a request for this school." : "Your school connection request was sent.");
      setSchoolName(""); setCanvasDomain(""); setMessage("");
      await refresh();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function submitCode(event) {
    event.preventDefault();
    const approved = requests.find(item => item.status === "approved");
    if (!approved) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await callApi({ action: "submit_pairing_code", schoolId: approved.schools.id, pairingCode });
      setNotice(result.message);
      setPairingCode("");
      setPairingConsent(false);
      await refresh();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  const approvedRequest = requests.find(item => item.status === "approved");
  const paired = pairing?.pairing_status === "paired";

  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-10 md:px-8">
      <div className="mb-8 flex items-center gap-3">
        <div className="rounded-2xl bg-primary/10 p-3 text-primary"><GraduationCap className="size-6" /></div>
        <div><p className="text-sm text-muted-foreground">4.0 integrations</p><h1 className="text-3xl font-semibold">Connect your school</h1></div>
      </div>

      {notice && <div className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm">{notice}</div>}
      {schoolAlreadyPaired && <div className="mb-4 rounded-xl border border-primary/30 bg-primary/5 p-4 text-sm"><strong>{schoolAlreadyPaired.name}</strong> is already connected to 4.0. Status: <strong>{schoolAlreadyPaired.connection_status}</strong>.</div>}
      {error && <div role="alert" className="mb-4 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm">{error}</div>}

      <section className="mb-6 rounded-2xl border border-border bg-card p-5">
        <div className="mb-3 flex items-center gap-2"><ShieldCheck className="size-5 text-primary" /><h2 className="font-semibold">School connection status</h2></div>
        {loading ? <p className="text-sm text-muted-foreground">Loading your connection...</p> : requests.length === 0 ? (
          <p className="text-sm text-muted-foreground">Your school hasn't connected to 4.0 yet. Request a connection below.</p>
        ) : (
          <div className="space-y-3">
            {requests.map(request => (
              <div key={request.id} className="rounded-xl bg-muted/40 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{request.schools?.name || "Your school"}</span>
                  <Status status={request.status} />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {request.status === "pending" ? "Your request is waiting for review. Setup usually takes around 2 business days." :
                   request.status === "approved" ? "Your school request was approved. You can submit your Canvas Observer pairing code below." :
                   request.status === "rejected" ? "This request was not approved. Contact 4.0 support if you think this is a mistake." : "Request status updated."}
                </p>
              </div>
            ))}
          </div>
        )}
        {paired && <div className="mt-4 flex items-center gap-2 text-sm text-emerald-600"><CheckCircle2 className="size-4" /> Your Canvas Account has been linked. Assignments will be added daily to your calendar.</div>}
      </section>

      {!paired && pairing?.pairing_status !== "code_submitted" && (
        <form onSubmit={submitCode} className="mb-6 rounded-2xl border border-border bg-card p-5">
          <h2 className="font-semibold">Submit your Canvas pairing code</h2>
          <p className="mt-1 text-sm text-muted-foreground">Generate an Observer pairing code in Canvas, then enter it here. Only submit it after your school's request has been approved.</p>
          <label className="mt-4 block text-sm font-medium" htmlFor="pairing-code">Canvas pairing code</label>
          <input id="pairing-code" autoComplete="off" value={pairingCode} onChange={event => setPairingCode(event.target.value)} className="mt-2 w-full rounded-xl border border-input bg-background px-3 py-2.5" placeholder="Enter Canvas Observer pairing code" required maxLength={100} disabled={!approvedRequest} />
          <p className="mt-2 text-xs text-muted-foreground">The code is encrypted while stored and is only revealed to the authorized 4.0 administrator for pairing. It is cleared after pairing is confirmed. Only submit a code when you have permission from your school and are authorized to connect this Canvas account.</p>
          <label className="mt-4 flex items-start gap-2 text-sm">
            <input type="checkbox" checked={pairingConsent} onChange={event => setPairingConsent(event.target.checked)} className="mt-1" required disabled={!approvedRequest} />
            <span>I authorize 4.0's administrator to use this pairing code to connect my Canvas Observer access for assignment syncing.</span>
          </label>
          {!approvedRequest && <p className="mt-3 text-xs text-muted-foreground">Your school request must be approved before you can submit the code.</p>}
          <button disabled={busy || !approvedRequest || !pairingCode.trim() || !pairingConsent} className="mt-4 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground disabled:opacity-50">
            {busy && <Loader2 className="size-4 animate-spin" />} Submit pairing code
          </button>
        </form>
      )}

      {pairing?.pairing_status === "code_submitted" && (
        <div className="mb-6 rounded-2xl border border-border bg-card p-5">
          <div className="flex items-center gap-2 font-semibold"><Clock3 className="size-5 text-primary" /> Pairing code submitted</div>
          <p className="mt-2 text-sm text-muted-foreground">Your code is waiting for the 4.0 administrator to complete the Canvas pairing. You don't need to submit it again.</p>
        </div>
      )}

      <form onSubmit={submitRequest} className="rounded-2xl border border-border bg-card p-5">
        <h2 className="font-semibold">Request a school connection</h2>
        <p className="mt-1 text-sm text-muted-foreground">Tell us which school you attend. We'll review the request and coordinate the Canvas setup.</p>
        <label className="mt-4 block text-sm font-medium" htmlFor="school-name">School name</label>
        <input id="school-name" value={schoolName} onChange={event => setSchoolName(event.target.value)} className="mt-2 w-full rounded-xl border border-input bg-background px-3 py-2.5" placeholder="Example: Lincoln High School" required maxLength={120} />
        <label className="mt-4 block text-sm font-medium" htmlFor="canvas-domain">Canvas website URL</label>
        <input id="canvas-domain" value={canvasDomain} onChange={event => setCanvasDomain(event.target.value)} className="mt-2 w-full rounded-xl border border-input bg-background px-3 py-2.5" type="url" placeholder="https://school.instructure.com" required maxLength={180} />
        <label className="mt-4 block text-sm font-medium" htmlFor="school-message">Anything we should know? <span className="font-normal text-muted-foreground">(optional)</span></label>
        <textarea id="school-message" value={message} onChange={event => setMessage(event.target.value)} className="mt-2 min-h-20 w-full rounded-xl border border-input bg-background px-3 py-2.5" maxLength={500} placeholder="Optional note" />
        <button disabled={busy || !schoolName.trim() || !canvasDomain.trim()} className="mt-4 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground disabled:opacity-50">
          {busy && <Loader2 className="size-4 animate-spin" />} Request school connection
        </button>
      </form>

      <button onClick={refresh} className="mt-5 inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><RefreshCw className="size-4" /> Refresh status</button>
    </main>
  );
}

function Status({ status }) {
  const labels = { pending: "Pending review", approved: "Approved", rejected: "Not approved", withdrawn: "Withdrawn" };
  const colors = { pending: "bg-amber-500/10 text-amber-600", approved: "bg-emerald-500/10 text-emerald-600", rejected: "bg-destructive/10 text-destructive", withdrawn: "bg-muted text-muted-foreground" };
  return <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${colors[status] || colors.pending}`}>{labels[status] || status}</span>;
}
