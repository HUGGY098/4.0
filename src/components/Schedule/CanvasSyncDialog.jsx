import React,{useCallback,useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
export default function CanvasSyncDialog({open,onOpenChange,onSynced}) {
 const [url,setUrl]=useState(""),[token,setToken]=useState(""),[connected,setConnected]=useState(false),[savedUrl,setSavedUrl]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState("");
 const request=useCallback(async(action,extra={})=>{const {data:{session}}=await supabase.auth.getSession();if(!session?.access_token)throw Error("Please sign in again.");const r=await fetch("/api/canvas",{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${session.access_token}`},body:JSON.stringify({action,...extra})});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||"Canvas request failed.");return d;},[]);
 const status=useCallback(async()=>{try{const d=await request("status");setConnected(d.connected);setSavedUrl(d.canvasUrl||"");if(d.canvasUrl)setUrl(d.canvasUrl);}catch(e){setError(e.message);}},[request]);
 useEffect(()=>{if(open){setError("");setMessage("");status();}},[open,status]);
 const run=async(action,extra={})=>{setBusy(true);setError("");setMessage("");try{return await request(action,extra);}catch(e){setError(e.message);return null;}finally{setBusy(false);}};
 const connect=async()=>{if(!url.trim()||!token.trim()){setError("Enter your Canvas URL and personal API token.");return;}const d=await run("connect",{canvasUrl:url,token});if(d){setToken("");setConnected(true);setSavedUrl(url);setMessage("Canvas connected.");}};
 const sync=async()=>{const d=await run("sync");if(d){setMessage(`Sync complete: ${d.imported} new, ${d.updated} updated, ${d.skipped} skipped.`);await onSynced?.();}};
 const disconnect=async()=>{if(!window.confirm("Disconnect Canvas? Imported assignments will remain in your schedule."))return;const d=await run("disconnect");if(d){setConnected(false);setSavedUrl("");setMessage("Disconnected. Existing assignments were kept.");}};
 if(!open)return null;
 return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true"><div className="w-full max-w-lg rounded-xl border border-border bg-card p-6 shadow-xl">
 <div className="mb-4 flex justify-between"><h2 className="text-xl font-semibold">Canvas Sync</h2><button onClick={()=>onOpenChange(false)} aria-label="Close">✕</button></div>
 <p className="mb-4 text-sm text-muted-foreground">Connect your institution's Canvas account. Your token is encrypted on the server and is not stored in your browser.</p>
 {connected&&<div className="mb-3 rounded border border-emerald-500/30 p-3 text-sm">Connected: {savedUrl}</div>}
 <label className="mb-1 block text-sm" htmlFor="canvas-url">Canvas website URL</label><input id="canvas-url" value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://school.instructure.com" className="mb-3 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"/>
 <label className="mb-1 block text-sm" htmlFor="canvas-token">Personal Canvas API token</label><input id="canvas-token" type="password" autoComplete="off" value={token} onChange={e=>setToken(e.target.value)} placeholder="Paste your token" className="mb-2 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"/>
 <p className="mb-4 text-xs text-muted-foreground">Only use a token issued by your school when third-party integrations are permitted.</p>
 {error&&<p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}{message&&<p role="status" className="mb-3 text-sm">{message}</p>}
 <div className="flex flex-wrap justify-end gap-2"><button onClick={()=>onOpenChange(false)} className="rounded-lg border px-4 py-2 text-sm">Close</button>{connected&&<button disabled={busy} onClick={disconnect} className="rounded-lg border border-red-500/40 px-4 py-2 text-sm text-red-600">Disconnect</button>}{connected&&<button disabled={busy} onClick={sync} className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground">{busy?"Working…":"Sync assignments"}</button>}<button disabled={busy||!url.trim()||!token.trim()} onClick={connect} className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground">{busy?"Connecting…":connected?"Update connection":"Connect Canvas"}</button></div>
 </div></div>;
}