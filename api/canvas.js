import { createClient } from "@supabase/supabase-js";
import { lookup } from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import crypto from "node:crypto";

const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const MAX_BODY = 5 * 1024 * 1024;
const BLOCKED = new net.BlockList();
[
  ["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],
  ["169.254.0.0",16],["172.16.0.0",12],["192.0.0.0",24],["192.168.0.0",16],
  ["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],["224.0.0.0",4],["240.0.0.0",4],
].forEach(([ip,prefix])=>BLOCKED.addSubnet(ip,prefix,"ipv4"));
[["::",128],["::1",128],["100::",64],["2001:db8::",32],["fc00::",7],["fe80::",10],["ff00::",8]].forEach(([ip,prefix])=>BLOCKED.addSubnet(ip,prefix,"ipv6"));

function encryptionKey() {
  const key = process.env.CANVAS_ENCRYPTION_KEY || "";
  if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error("Canvas encryption is not configured.");
  return Buffer.from(key,"hex");
}
function encrypt(value) {
  const iv=crypto.randomBytes(12), cipher=crypto.createCipheriv("aes-256-gcm",encryptionKey(),iv);
  const data=Buffer.concat([cipher.update(value,"utf8"),cipher.final()]);
  return [iv.toString("hex"),cipher.getAuthTag().toString("hex"),data.toString("hex")].join(":");
}
function decrypt(value) {
  const [iv,tag,data]=String(value).split(":");
  const decipher=crypto.createDecipheriv("aes-256-gcm",encryptionKey(),Buffer.from(iv,"hex"));
  decipher.setAuthTag(Buffer.from(tag,"hex"));
  return Buffer.concat([decipher.update(Buffer.from(data,"hex")),decipher.final()]).toString("utf8");
}
function normalizeCanvasUrl(input) {
  let url;
  const raw=String(input||"").trim();
  const withProtocol=/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)?raw:`https://${raw}`;
  try { url=new URL(withProtocol); } catch { throw new Error("Enter a valid Canvas website URL, such as fisd.instructure.com."); }
  if (url.protocol!=="https:" || url.username || url.password || url.port || url.search || url.hash ||
      url.pathname!=="/" || url.hostname==="localhost" || net.isIP(url.hostname) || !url.hostname.includes(".")) {
    throw new Error("Use your institution's HTTPS Canvas website address, without a page path.");
  }
  url.hostname=url.hostname.toLowerCase();
  return url.origin;
}
function isBlocked(address) {
  const family=net.isIP(address);
  if (!family || address.toLowerCase().startsWith("::ffff:")) return true;
  return BLOCKED.check(address,family===4?"ipv4":"ipv6");
}
async function secureCanvasRequest(baseUrl, token, apiPath) {
  const target=new URL(apiPath,baseUrl);
  if (target.origin!==baseUrl || !target.pathname.startsWith("/api/v1/") || target.protocol!=="https:") {
    throw new Error("Canvas returned an unsafe pagination link.");
  }
  const records=await lookup(target.hostname,{all:true,verbatim:true});
  if (!records.length || records.some(r=>isBlocked(r.address))) throw new Error("This Canvas address cannot be reached safely.");
  const address=records[0].address;
  return new Promise((resolve,reject)=>{
    const req=https.request(target,{
      method:"GET",
      servername:target.hostname,
      headers:{Authorization:`Bearer ${token}`,Accept:"application/json"},
      lookup:(_hostname,options,callback)=>{
        const family=net.isIP(address);
        if (options && typeof options==="object" && options.all) {
          callback(null,[{address,family}]);
        } else {
          callback(null,address,family);
        }
      },
      timeout:12000,
    },res=>{
      if (res.statusCode>=300 && res.statusCode<400) { res.resume(); reject(new Error("Canvas redirects are not supported. Enter the final Canvas URL.")); return; }
      let size=0,body="";
      res.setEncoding("utf8");
      res.on("data",chunk=>{size+=Buffer.byteLength(chunk);if(size>MAX_BODY){req.destroy(new Error("Canvas response was too large."));}else body+=chunk;});
      res.on("end",()=>{
        if(res.statusCode<200||res.statusCode>=300){
          const status=res.statusCode;
          let detail="";
          try {
            const parsed=JSON.parse(body);
            const raw=Array.isArray(parsed.errors)
              ? parsed.errors.map(item=>typeof item==="string"?item:item?.message||item?.message_with_link||"").filter(Boolean).join("; ")
              : (typeof parsed.message==="string"?parsed.message:"");
            detail=String(raw).replaceAll(token,"[redacted]").replace(/[\\r\\n\\t]+/g," ").slice(0,400).trim();
          } catch {}
          const suffix=detail?` Canvas says: ${detail}`:" Canvas did not provide a readable explanation.";
          if(status===401) reject(new Error(`Canvas returned 401 Unauthorized. It did not accept the token.${suffix}`));
          else if(status===403) reject(new Error(`Canvas returned 403 Forbidden. Canvas denied this API request.${suffix}`));
          else reject(new Error(`Canvas returned HTTP ${status}.${suffix}`));
          return;
        }
        try{resolve({data:JSON.parse(body),link:res.headers.link||""});}catch{reject(new Error("Canvas returned an unreadable response."));}
      });
    });
    req.on("timeout",()=>req.destroy(new Error("Canvas request timed out.")));
    req.on("error",reject);
    req.end();
  });
}
function nextLink(header) {
  const match=header.match(/<([^>]+)>;\s*rel="next"/);
  return match?.[1]||null;
}
async function canvasGetAll(baseUrl,token,path) {
  let next=path,all=[],pages=0;
  while(next && pages<20) {
    const result=await secureCanvasRequest(baseUrl,token,next);
    if(!Array.isArray(result.data)) throw new Error("Canvas returned an unexpected data format.");
    all.push(...result.data);
    next=nextLink(result.link);
    if(next) {
      const u=new URL(next,baseUrl);
      if(u.origin!==baseUrl || !u.pathname.startsWith("/api/v1/")) throw new Error("Canvas pagination link was invalid.");
      next=u.href;
    }
    pages++;
  }
  if(next) throw new Error("Canvas has too many pages to sync at once. Try again later.");
  return all;
}
async function authenticate(req) {
  const header=req.headers.authorization||"";
  const token=header.startsWith("Bearer ")?header.slice(7):"";
  if(!token) return null;
  const {data,error}=await admin.auth.getUser(token);
  if(error||!data.user) return null;
  return data.user;
}
async function connectionFor(userId) {
  const {data,error}=await admin.from("canvas_connections").select("canvas_url,encrypted_token").eq("user_id",userId).maybeSingle();
  if(error) throw error;
  return data?{url:data.canvas_url,token:decrypt(data.encrypted_token)}:null;
}
export default async function handler(req,res) {
  res.setHeader("Cache-Control","no-store");
  if(req.method!=="POST") return res.status(405).json({error:"Method not allowed."});
  try {
    if(!process.env.SUPABASE_URL||!process.env.SUPABASE_SERVICE_ROLE_KEY) return res.status(500).json({error:"Server database configuration is missing."});
    const user=await authenticate(req);
    if(!user) return res.status(401).json({error:"Please sign in again."});
    const {action}=req.body||{};
    if(action==="connect") {
      const url=normalizeCanvasUrl(req.body.canvasUrl);
      const token=String(req.body.token||"").trim();
      if(token.length<10||token.length>500) return res.status(400).json({error:"Enter a valid Canvas API token."});
      try {
        await secureCanvasRequest(url,token,"/api/v1/users/self");
      } catch (profileError) {
        if (!String(profileError?.message||"").includes("403")) throw profileError;
        try {
          // Some Canvas installations restrict the profile endpoint while allowing course access.
          await secureCanvasRequest(url,token,"/api/v1/courses?enrollment_state=active&per_page=1");
        } catch (coursesError) {
          throw new Error(`Canvas denied both the profile check and the course-access check. Profile check: ${profileError.message} Course check: ${coursesError.message}`);
        }
      }
      const {error}=await admin.from("canvas_connections").upsert({
        user_id:user.id,canvas_url:url,encrypted_token:encrypt(token),updated_at:new Date().toISOString()
      },{onConflict:"user_id"});
      if(error) throw error;
      return res.status(200).json({connected:true});
    }
    if(action==="status") {
      const {data,error}=await admin.from("canvas_connections").select("canvas_url").eq("user_id",user.id).maybeSingle();
      if(error) throw error;
      return res.status(200).json({connected:!!data,canvasUrl:data?.canvas_url||""});
    }
    if(action==="disconnect") {
      const {error}=await admin.from("canvas_connections").delete().eq("user_id",user.id);
      if(error) throw error;
      return res.status(200).json({connected:false});
    }
    if(action==="sync") {
      const connection=await connectionFor(user.id);
      if(!connection) return res.status(409).json({error:"Connect Canvas before syncing."});
      const courses=await canvasGetAll(connection.url,connection.token,"/api/v1/courses?enrollment_state=active&per_page=100");
      let imported=0,updated=0,skipped=0;
      for(const course of courses) {
        if(!course?.id) continue;
        const assignments=await canvasGetAll(connection.url,connection.token,`/api/v1/courses/${encodeURIComponent(course.id)}/assignments?per_page=100`);
        for(const assignment of assignments) {
          if(!assignment?.id||!assignment.due_at||assignment.workflow_state==="deleted") {skipped++;continue;}
          const due=new Date(assignment.due_at);
          if(Number.isNaN(due.getTime())) {skipped++;continue;}
          const {data:existing,error:lookupError}=await admin.from("canvas_imports").select("event_id").eq("user_id",user.id).eq("canvas_assignment_id",assignment.id).maybeSingle();
          if(lookupError) throw lookupError;
          const event={
            user_id:user.id,title:String(assignment.name||"Canvas assignment").slice(0,500),
            type:"assignment",course:String(course.name||"").slice(0,250),
            start_time:null,due_time:due.toISOString(),end_time:null,
            importance_score:5,source:"canvas"
          };
          let eventId=existing?.event_id;
          if(eventId) {
            // Preserve the student's completion status when refreshing Canvas metadata.
            const {error}=await admin.from("events").update(event).eq("id",eventId).eq("user_id",user.id);
            if(error) throw error;
            updated++;
          } else {
            const {data,error}=await admin.from("events").insert({...event,status:"pending"}).select("id").single();
            if(error) throw error;
            eventId=data.id; imported++;
          }
          const {error:mapError}=await admin.from("canvas_imports").upsert({
            user_id:user.id,canvas_assignment_id:assignment.id,canvas_course_id:course.id,event_id:eventId
          },{onConflict:"user_id,canvas_assignment_id"});
          if(mapError) throw mapError;
        }
      }
      return res.status(200).json({imported,updated,skipped,courses:courses.length});
    }
    return res.status(400).json({error:"Unknown Canvas action."});
  } catch(error) {
    console.error("Canvas integration error:",error?.message||"Unknown error");
    return res.status(400).json({error:error?.message||"Canvas request failed."});
  }
}
