/**
 * A.S Aadhaar Desk — D1-native application data API.
 *
 * This endpoint is the replacement target for the old Apps Script proxy.
 * It uses D1 encrypted app_records and D1 sessions only.
 *
 * D1 actions: PIN login/logout, Staff PIN reset, load/adminLoad, sync/adminSync,
 * readiness, Admin reports, weekly fund events, and daily closing. Legacy Drive
 * backup and Suri import actions are not implemented in this runtime.
 */
import { sessionFor, decryptPayload, onRequestPost as authPost } from "./auth.js";

import { deliverEntries } from "./sheets-delivery.js";
import { notifyTelegram } from "./telegram-notify.js";

const COLLECTIONS = ["staff","entries","agents","payments","salaryPayments","attendance","investments","weeklyFundEvents","weeklyClosings","dailyClosings"];
const ADMIN_ONLY = new Set(["salaryPayments","attendance","investments","weeklyFundEvents","weeklyClosings","dailyClosings"]);
const MAX_BATCH = 2500;
const MAX_RECORD_BYTES = 180000;

function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store, no-cache, must-revalidate","Pragma":"no-cache","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"}});}
function normalize(value){return String(value||"").trim().replace(/\s+/g," ").toLowerCase();}
function branchNorm(value){return normalize(value).replace(/[._-]+/g," ").replace(/\s+branch$/i,"").replace(/\s+/g," ").trim();}
function mobile(value){return String(value||"").replace(/\D/g,"").slice(-10);}
function recordBelongs(record,user){const id=String(record.staffId||"");const phone=mobile(user.mobileNumber);return (!!id&&(id===String(user.id||"")||id===String(user.mobileNumber||"")))||(!!phone&&mobile(record.staffMobileNumber)===phone);}
function recordBranchScope(record,user,staffRows){
  let bank=record.bankName||record.bank||"", branch=record.branchName||record.branch||"";
  if(!bank||!branch){
    const owner=staffRows.find(member=>{
      const rid=String(record.staffId||"").trim().toLowerCase();
      return String(member.id||"").trim().toLowerCase()===rid ||
        String(member.customId||"").trim().toLowerCase()===rid ||
        (!!mobile(record.staffMobileNumber||record.staffId)&&mobile(member.mobileNumber||member.id)===mobile(record.staffMobileNumber||record.staffId)) ||
        (!!record.staffName && normalize(member.name)===normalize(record.staffName));
    });
    if(owner){bank=bank||owner.bankName||owner.bank||"";branch=branch||owner.branchName||owner.branch||"";}
  }
  return !!normalize(user.bankName)&&!!normalize(user.branchName)&&normalize(bank)===normalize(user.bankName)&&branchNorm(branch)===branchNorm(user.branchName);
}
function cleanStaff(member){const safe={...member};["pin","password","passcode","passwordHash","pinHash"].forEach(k=>delete safe[k]);return safe;}
function normalizePayload(payload){
  if(!payload||typeof payload!=="object"||Array.isArray(payload))throw new Error("Invalid data payload.");
  const result={version:Number(payload.version)||3,syncedAt:String(payload.syncedAt||new Date().toISOString())};
  for(const name of COLLECTIONS){
    if(name==="agents")result.agents=payload.agents&&typeof payload.agents==="object"&&!Array.isArray(payload.agents)?payload.agents:{};
    else result[name]=Array.isArray(payload[name])?payload[name]:[];
  }
  return result;
}
function rowsFor(data,name){
  if(name==="agents")return Object.keys(data.agents||{}).map(key=>{const v=data.agents[key];return Object.assign({id:key},v&&typeof v==="object"?v:{value:v});});
  return Array.isArray(data[name])?data[name]:[];
}
function idOf(row){return String(row&&row.id||"").trim();}
// Staff may edit only the latest work-date across all staff. A new date's
// first saved entry advances this lock globally, including across holidays.
function workDate(row){
  const raw=String(row?.dateKey||row?.timestamp||row?.createdAt||"");
  const key=raw.slice(0,10);
  return /^\d{4}-\d{2}-\d{2}$/.test(key)?key:"";
}

function b64(bytes){let s="";for(const b of new Uint8Array(bytes))s+=String.fromCharCode(b);return btoa(s);}
async function encryptPayload(env,payload){
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(String(env.DATA_ENCRYPTION_KEY)));
  const key=await crypto.subtle.importKey("raw",digest,{name:"AES-GCM"},false,["encrypt"]);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(JSON.stringify(payload)));
  return JSON.stringify({_encryption:"A256GCM",iv:b64(iv),ciphertext:b64(new Uint8Array(cipher))});
}
async function readAll(env){
  const result={version:3,syncedAt:new Date().toISOString(),staff:[],entries:[],agents:{},payments:[],salaryPayments:[],attendance:[],investments:[],weeklyFundEvents:[],weeklyClosings:[],dailyClosings:[]};
  for(const name of COLLECTIONS){
    const query=await env.DB.prepare("SELECT record_id,payload_json FROM app_records WHERE collection=? ORDER BY record_id").bind(name).all();
    const rows=query.results||[];
    if(rows.length>MAX_BATCH*2)throw new Error("Collection exceeds safe response limit; pagination is required.");
    for(const row of rows){
      let payload;
      try { payload=await decryptPayload(env,row.payload_json); }
      catch(error) { throw new Error("D1_DECRYPT_FAILURE:"+name); }
      if(name==="agents"){const key=String(payload.id||row.record_id);delete payload.id;result.agents[key]=payload;}
      else result[name].push(payload);
    }
  }
  result.staff=result.staff.map(cleanStaff);
  return result;
}
function forRole(data,user){
  if(user.role==="ADMIN")return data;
  const staff=data.staff;
  data.entries=data.entries.filter(item=>recordBranchScope(item,user,staff));
  data.payments=data.payments.filter(item=>recordBranchScope(item,user,staff));
  for(const name of ADMIN_ONLY)data[name]=[];
  return data;
}
async function writeCollection(env,name,rows,user,isAdmin){
  if(!Array.isArray(rows)||rows.length>MAX_BATCH)throw new Error("Invalid or oversized collection: "+name);
  if(isAdmin===false && !["entries","payments"].includes(name))return {upserted:0,skipped:rows.length};
  let statements=[],count=0;
  const notificationRows=[];
  const existingRows=await env.DB.prepare("SELECT record_id,payload_json FROM app_records WHERE collection=?").bind(name).all();
  const existingMap=new Map((existingRows.results||[]).map(row=>[row.record_id,row]));

// Determine the latest work date from persisted entries, not the user's device.
// Include incoming new entries so edits to the previous date in the same sync
// cannot bypass the global lock.
  let latestWorkDate="";
  if(name==="entries"&&!isAdmin){
    for(const item of existingMap.values()){
      const value=await decryptPayload(env,item.payload_json);
      const day=workDate(value);
      if(day>latestWorkDate)latestWorkDate=day;
    }
    for(const item of rows){
      if(item&&!existingMap.has(idOf(item))){
        const day=workDate(item);
        if(day>latestWorkDate)latestWorkDate=day;
      }
    }
  }
  const deletedIds=new Set();
  if(name==="entries"){const q=await env.DB.prepare("SELECT record_id,payload_json FROM app_sheet_sync_outbox WHERE collection='entries' AND record_id NOT IN (SELECT record_id FROM app_records WHERE collection='entries')").all();for(const row of q.results||[]){if((await decryptPayload(env,row.payload_json)).deleted===true)deletedIds.add(row.record_id);}}
  for(const row of rows){
    if(!row||typeof row!=="object"||Array.isArray(row))continue;
    let original=row;
    const id=idOf(original);if(!id||id.length>200||deletedIds.has(id))continue;
    const existing=existingMap.get(id);
    let prior=null;
    if(existing)prior=await decryptPayload(env,existing.payload_json);
    // Existing BGL entries are immutable for staff; admin may change amounts only.
    if(name==="entries" && prior?.type==="bgl"){
      if(!isAdmin)continue;
      original={...prior,bglAmount:original.bglAmount??prior.bglAmount,bglDeposit:original.bglDeposit??prior.bglDeposit};
    }
    original={...original};
    if(name==="entries" && !prior?.slipData)delete original.slipData;
    if(name==="entries"&&!isAdmin&&prior){
      const originalDate=workDate(prior);
      if(!originalDate||originalDate!==latestWorkDate||workDate(original)!==originalDate)continue;
    }

    if(!isAdmin){
      if(!normalize(user.bankName)||!normalize(user.branchName))throw new Error("Staff Bank and Branch are not assigned in D1. Contact Admin and log in again.");
      if(prior&&(!recordBelongs(prior,user)||!recordBranchScope(prior,user,[])))continue;
      if(name==="entries"||name==="payments"){
        original={...original,staffId:user.id,staffMobileNumber:user.mobileNumber,bankName:user.bankName||"",branchName:user.branchName||"",bank:user.bankName||"",branch:user.branchName||""};
      }
    }
    if(name==="staff")original=cleanStaff(original);
    const raw=JSON.stringify(original);
    // Unchanged records from full-client snapshots must not be queued again.
    if(prior && JSON.stringify(prior)===raw)continue;
    if(new TextEncoder().encode(raw).length>MAX_RECORD_BYTES)throw new Error("A record is too large to save.");
    if((name==="entries"||name==="payments")&&notificationRows.length<12){
      notificationRows.push({record:original,isNew:!prior});
    }
    const envelope=await encryptPayload(env,original);
    statements.push(env.DB.prepare(`INSERT INTO app_records(collection,record_id,staff_id,bank_name,branch_name,record_type,created_at,updated_at,payload_json)
      VALUES(?,?,?,?,?,?,?,datetime('now'),?)
      ON CONFLICT(collection,record_id) DO UPDATE SET staff_id=excluded.staff_id,bank_name=excluded.bank_name,branch_name=excluded.branch_name,record_type=excluded.record_type,updated_at=datetime('now'),payload_json=excluded.payload_json`)
      .bind(name,id,String(original.staffId||original.staffMobileNumber||"").slice(0,200)||null,String(original.bankName||original.bank||"").slice(0,200)||null,String(original.branchName||original.branch||"").slice(0,200)||null,String(original.type||original.kind||name).slice(0,100),String(original.createdAt||original.date||original.timestamp||"").slice(0,50)||null,envelope));
    if(name==="entries"){
      statements.push(env.DB.prepare(`INSERT INTO app_sheet_sync_outbox(outbox_id,collection,record_id,payload_json,status)
        VALUES(?,?,?,?,'PENDING')
        ON CONFLICT(collection,record_id) DO UPDATE SET payload_json=excluded.payload_json,status='PENDING',attempts=0,next_attempt_at=datetime('now'),last_error=NULL,updated_at=datetime('now'),sent_at=NULL`)
        .bind(crypto.randomUUID(),name,id,envelope));
    }
    count++;
    if(statements.length>=48){await env.DB.batch(statements);statements=[];}
  }
  if(statements.length)await env.DB.batch(statements);
  return {upserted:count,skipped:rows.length-count,notificationRows};
}
async function upsertOne(env,collection,id,payload){
  const envelope=await encryptPayload(env,payload);
  await env.DB.prepare(`INSERT INTO app_records(collection,record_id,staff_id,bank_name,branch_name,record_type,created_at,updated_at,payload_json)
    VALUES(?,?,?,?,?,?,?,datetime('now'),?)
    ON CONFLICT(collection,record_id) DO UPDATE SET staff_id=excluded.staff_id,bank_name=excluded.bank_name,branch_name=excluded.branch_name,record_type=excluded.record_type,updated_at=datetime('now'),payload_json=excluded.payload_json`)
    .bind(collection,id,String(payload.staffId||"").slice(0,200)||null,String(payload.bankName||"").slice(0,200)||null,String(payload.branchName||"").slice(0,200)||null,String(payload.type||payload.kind||collection).slice(0,100),String(payload.createdAt||payload.dateKey||"").slice(0,50)||null,envelope).run();
  await env.DB.prepare("INSERT INTO app_audit_log(actor_staff_id,actor_role,action,collection,record_id) VALUES(?,?,?,?,?)")
    .bind("SYSTEM","ADMIN","DIRECT_UPSERT",collection,id).run();
}
async function readCollection(env,collection){
  const rows=await env.DB.prepare("SELECT record_id,payload_json FROM app_records WHERE collection=? ORDER BY record_id").bind(collection).all();
  const out=[];for(const row of rows.results||[])out.push(await decryptPayload(env,row.payload_json));return out;
}
async function adminReports(env){
  const audit=await env.DB.prepare("SELECT actor_staff_id,actor_role,action,collection,record_id,details_json,created_at FROM app_audit_log ORDER BY id DESC LIMIT 500").all();
  const loginActivity=[],auditHistory=[];
  for(const row of audit.results||[]){
    let details={};try{details=JSON.parse(row.details_json||"{}");}catch(_){}
    if(String(row.action||"").startsWith("LOGIN_")){
      loginActivity.push({timestamp:row.created_at,status:row.action==="LOGIN_SUCCESS"?"SUCCESS":"FAILED",staffId:details.staffId||row.actor_staff_id||"",staffName:details.staffName||"",mobileNumber:details.mobileNumber||"",role:row.actor_role||"",device:details.userAgent||"",reason:details.reason||""});
    }else{
      auditHistory.push({timestamp:row.created_at,action:row.action,recordType:row.collection||"",recordId:row.record_id||"",staffName:row.actor_staff_id||"",role:row.actor_role||"",summary:details.summary||""});
    }
  }
  return {loginActivity,auditHistory,dailyClosings:await readCollection(env,"dailyClosings"),weeklyFundEvents:await readCollection(env,"weeklyFundEvents")};
}
async function syncStaffCredentialStates(env,staffRows){
  const activeIds=new Set(staffRows.filter(x=>String(x.status||"Active").toLowerCase()==="active").map(x=>String(x.id||"")).filter(Boolean));
  const all=await env.DB.prepare("SELECT account_id FROM app_auth_credentials WHERE role='STAFF'").all();
  for(const row of all.results||[]){
    const id=String(row.account_id||"");
    const active=activeIds.has(id);
    await env.DB.prepare("UPDATE app_auth_credentials SET is_active=?,updated_at=datetime('now') WHERE role='STAFF' AND account_id=?").bind(active?1:0,id).run();
    if(!active)await env.DB.prepare("DELETE FROM app_sessions WHERE role='STAFF' AND staff_id=?").bind(id).run();
  }
}
async function writeData(env,payload,user,isAdmin){
  const incoming=normalizePayload(payload);
  const totals={};
  const names=isAdmin?COLLECTIONS:["entries","payments"];
  for(const name of names)totals[name]=await writeCollection(env,name,rowsFor(incoming,name),user,isAdmin);
  if(isAdmin&&Array.isArray(payload.staff))await syncStaffCredentialStates(env,incoming.staff);
  if(Object.values(totals).some(result=>result.upserted>0)){
    await env.DB.prepare("INSERT INTO app_audit_log(actor_staff_id,actor_role,action,details_json) VALUES(?,?,?,?)")
      .bind(user.id,user.role,isAdmin?"ADMIN_DATA_SYNC":"STAFF_DATA_SYNC",JSON.stringify(totals)).run();
  }
  return totals;
}

export async function onRequestPost({request,env,waitUntil}){
  // Cloudflare Pages exposes waitUntil directly on the function argument, not as context.waitUntil.
  const queueNotification = (event, lines) => { if (typeof waitUntil === "function") waitUntil(notifyTelegram(env,event,lines)); };
  if(!env?.DB||!env.DATA_ENCRYPTION_KEY)return json({success:false,message:"D1 application database is not configured."},503);
  let body;try{body=await request.json();}catch(_){return json({success:false,message:"Invalid JSON request."},400);}
  if(!body||typeof body!=="object"||Array.isArray(body))return json({success:false,message:"Invalid request body."},400);
  const action=String(body.action||"");
  if(action==="login"){
    const authRequest=new Request(request.url,{method:"POST",headers:{"Content-Type":"application/json","User-Agent":request.headers.get("User-Agent")||"","CF-Connecting-IP":request.headers.get("CF-Connecting-IP")||"unknown"},body:JSON.stringify({action:"login",pin:body.pin})});
    const authResponse=await authPost({request:authRequest,env});
    const authResult=await authResponse.json();
    if(!authResponse.ok||authResult.success!==true)return json(authResult,authResponse.status);
    // Login Telegram notification is sent once by auth.js with staff details.
    // Keep credential verification independent of the size of application history.
    return json(authResult);
  }
  if(action==="setStaffPin"){
    const token=request.headers.get("Authorization")?.replace(/^Bearer\s+/i,"")||String(body.sessionToken||"");
    const authRequest=new Request(request.url,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({action:"setStaffPin",staffId:body.data?.staffId,pin:body.data?.pin})});
    return await authPost({request:authRequest,env});
  }
  if(action==="logout"){
    const token=request.headers.get("Authorization")?.replace(/^Bearer\s+/i,"")||String(body.sessionToken||"");
    const authRequest=new Request(request.url,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({action:"logout"})});
    return await authPost({request:authRequest,env});
  }
  if(!["deleteEntry","createStaff","loadPage","loadPagePlan","dataRevision","load","adminLoad","sync","adminSync","adminD1PrimaryReadiness","adminReportsLoad","weeklyFundAddEvent","saveDailyClosing","telegramTest"].includes(action))return json({success:false,message:"This legacy action has not yet been migrated to D1."},501);
  const token=request.headers.get("Authorization")?.replace(/^Bearer\s+/i,"")||String(body.sessionToken||"");
  const authRequest=new Request(request.url,{headers:{Authorization:"Bearer "+token,"User-Agent":request.headers.get("User-Agent")||""}});
  const session=await sessionFor(authRequest,env);
  if(!session)return json({success:false,message:"Session expired. Please log in again."},401);
  const user=session.profile;
  if((action==="adminLoad"||action==="adminSync"||action==="adminD1PrimaryReadiness"||action==="adminReportsLoad"||action==="weeklyFundAddEvent"||action==="saveDailyClosing"||action==="telegramTest")&&user.role!=="ADMIN")return json({success:false,message:"Admin access required."},403);
  try{
    if(action==="telegramTest"){
      const result=await notifyTelegram(env,"TEST NOTIFICATION",["Admin verified","Time: "+new Date().toISOString()]);
      return json({success:result.sent,configured:result.configured,delivered:result.sent,message:!result.configured?"Telegram secrets are missing in this deployment environment.":result.sent?"Telegram accepted the test message.":"Telegram delivery failed. Verify bot token, chat ID, bot access and Preview secrets."},result.sent?200:503);
    }
    if(action==="dataRevision"){
      // One indexed lookup instead of fingerprinting every encrypted record.
      // Every successful data mutation records an audit event below.
      const row=await env.DB.prepare("SELECT id FROM app_audit_log ORDER BY id DESC LIMIT 1").first();
      return json({success:true,revision:String(row?.id||0)});
    }
    if(action==="loadPagePlan"){
      const countRow=await env.DB.prepare("SELECT COUNT(*) AS n FROM app_records WHERE collection=?").bind("entries").first();
      const count=Number(countRow?.n||0);
      const stride=Math.max(1,Math.ceil(count/12));
      const ranked=count>100?await env.DB.prepare(`
        WITH ranked AS (
          SELECT record_id,ROW_NUMBER() OVER (ORDER BY record_id) AS rn
          FROM app_records WHERE collection=?
        )
        SELECT record_id FROM ranked WHERE rn % ? = 0 AND rn < ? ORDER BY rn
      `).bind("entries",stride,count).all():{results:[]};
      const bounds=(ranked.results||[]).map(row=>row.record_id);
      const ranges=await Promise.all(Array.from({length:bounds.length+1},(_,i)=>
        encryptPayload(env,{start:i?bounds[i-1]:"",end:bounds[i]||null})
      ));
      return json({success:true,ranges});
    }
    if(action==="loadPage"){
      const name=String(body.data?.collection||"");
      const after=String(body.data?.after||"");
      if(!COLLECTIONS.includes(name)||after.length>300)return json({success:false,message:"Invalid data page."},400);
      if(user.role!=="ADMIN"&&ADMIN_ONLY.has(name))return json({success:true,rows:[],next:null});
      let range=null;
      if(body.data?.range){
        if(name!=="entries"||typeof body.data.range!=="string"||body.data.range.length>1500)return json({success:false,message:"Invalid page range."},400);
        range=await decryptPayload(env,body.data.range);
      }
      const limit=range?100:50;
      const page=range
        ? await env.DB.prepare("SELECT record_id,payload_json FROM app_records WHERE collection=? AND record_id>? AND record_id>? AND (? IS NULL OR record_id<=?) ORDER BY record_id LIMIT ?").bind(name,String(range.start||""),after,range.end||null,range.end||null,limit).all()
        : await env.DB.prepare("SELECT record_id,payload_json FROM app_records WHERE collection=? AND record_id>? ORDER BY record_id LIMIT ?").bind(name,after,limit).all();
      const raw=page.results||[],rows=[];
      const staff=user.role!=="ADMIN"&&["entries","payments"].includes(name)?await readCollection(env,"staff"):[];
      const values=await Promise.all(raw.map(row=>decryptPayload(env,row.payload_json)));
      for(let i=0;i<raw.length;i++){
        const row=raw[i],value=values[i];
        if(user.role!=="ADMIN"&&["entries","payments"].includes(name)&&!recordBranchScope(value,user,staff))continue;
        rows.push({id:row.record_id,value:name==="staff"?cleanStaff(value):value});
      }
      return json({success:true,rows,next:raw.length===limit&&raw[raw.length-1].record_id!==range?.end?raw[raw.length-1].record_id:null});
    }
    if(action==="deleteEntry"){
      if(user.role!=="ADMIN")return json({success:false,message:"Admin required"},403);
      const id=String(body.data?.id||"");
      const row=await env.DB.prepare("SELECT payload_json FROM app_records WHERE collection='entries' AND record_id=?").bind(id).first();
      if(!row)return json({success:false,message:"Entry not found"},404);
      const entry=await decryptPayload(env,row.payload_json);
      if(entry.isLegacy)return json({success:false,message:"Imported history requires source-row reconciliation before deletion."},409);
      const envelope=await encryptPayload(env,{id,deleted:true});
      await env.DB.batch([env.DB.prepare("INSERT INTO app_sheet_sync_outbox(outbox_id,collection,record_id,payload_json,status) VALUES(?,?,?, ?,'PENDING') ON CONFLICT(collection,record_id) DO UPDATE SET payload_json=excluded.payload_json,status='PENDING',attempts=0,next_attempt_at=datetime('now'),last_error=NULL,sent_at=NULL").bind(crypto.randomUUID(),"entries",id,envelope),env.DB.prepare("DELETE FROM app_records WHERE collection='entries' AND record_id=?").bind(id)]);
      let sheetSync;try{sheetSync=await deliverEntries(env);}catch(_){sheetSync={pending:true};}
      await env.DB.prepare("INSERT INTO app_audit_log(actor_staff_id,actor_role,action,collection,record_id) VALUES(?,?,?,?,?)").bind(user.id,user.role,"ENTRY_DELETED","entries",id).run();
      queueNotification("Entry deleted",["By: "+String(user.name||"Admin")]);
      return json({success:true,sheetSync});
    }
    if(action==="createStaff"){
      if(user.role!=="ADMIN")return json({success:false,message:"Admin required"},403);
      const d=body.data||{},name=String(d.name||"").trim(),phone=mobile(d.mobileNumber),salary=Number(d.salaryDailyRate);
      if(!name||name.length>120)return json({success:false,message:"Enter Staff Name (max 120 characters)."},400);
      if(!/^(?:\+91)?[0-9]{10}$/.test(String(d.mobileNumber||"").replace(/[\s-]/g,"")))return json({success:false,message:"Enter a valid 10-digit mobile number."},400);
      if(!/^[0-9]{4}$/.test(String(d.pin||"")))return json({success:false,message:"App PIN must contain exactly 4 digits."},400);
      if(d.salaryDailyRate==null||d.salaryDailyRate===""||!Number.isFinite(salary)||salary<0)return json({success:false,message:"Enter a valid Salary / Day."},400);
      if((await readCollection(env,"staff")).some(s=>mobile(s.mobileNumber)===phone))return json({success:false,message:"Mobile already assigned"},409);
      const bankName=String(d.bankName||"").trim(),branchName=String(d.branchName||"").trim();
      if(!bankName||!branchName||bankName.length>150||branchName.length>150)return json({success:false,message:"Bank and Branch Name are required."},400);
      const id=crypto.randomUUID(),staff={id,customId:id,name,mobileNumber:phone,salaryDailyRate:salary,role:"STAFF",status:"Active",bankName,branchName,createdAt:new Date().toISOString()};
      await upsertOne(env,"staff",id,staff);
      const req=new Request(request.url,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({action:"setStaffPin",staffId:id,pin:d.pin})});
      const res=await authPost({request:req,env}),result=await res.json();
      if(!result.success){await env.DB.prepare("DELETE FROM app_records WHERE collection='staff' AND record_id=?").bind(id).run();return json(result,res.status);}
      return json({success:true,staff});
    }
    if(action==="adminReportsLoad")return json({success:true,data:await adminReports(env)});
    if(action==="weeklyFundAddEvent"){
      const payload=body.data||{},kind=String(payload.kind||"").toUpperCase(),amount=Number(payload.amount),dateKey=String(payload.dateKey||"");
      if(!["OPENING","WITHDRAWAL"].includes(kind)||!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)||!Number.isFinite(amount)||amount<=0)return json({success:false,message:"Enter a valid fund transaction type, date and amount."},400);
      if(kind==="OPENING"&&(await readCollection(env,"weeklyFundEvents")).some(x=>String(x.kind||"").toUpperCase()==="OPENING"))return json({success:false,message:"Opening Balance has already been set."},409);
      const item={id:crypto.randomUUID(),dateKey,kind,amount,createdBy:user.name||"Admin",role:user.role,timestamp:new Date().toISOString()};
      await upsertOne(env,"weeklyFundEvents",item.id,item);
      return json({success:true,data:{saved:true,kind,amount}});
    }
    if(action==="saveDailyClosing"){
      const payload=body.data||{},dateKey=String(payload.dateKey||"");
      if(!/^\d{4}-\d{2}-\d{2}$/.test(dateKey))return json({success:false,message:"Invalid closing date."},400);
      const item={...payload,id:dateKey,dateKey,closedBy:user.name||"Admin",timestamp:new Date().toISOString(),notes:String(payload.notes||"").slice(0,1000)};
      await upsertOne(env,"dailyClosings",dateKey,item);
      queueNotification("Daily closing report saved",["Date: "+dateKey,"By: "+String(user.name||"Admin")]);
      return json({success:true,data:{saved:true,dateKey}});
    }
    if(action==="adminD1PrimaryReadiness"){
      const rows=await env.DB.prepare("SELECT collection,COUNT(*) AS total FROM app_records GROUP BY collection ORDER BY collection").all();
      const counts={};for(const row of rows.results||[])counts[row.collection]=Number(row.total)||0;
      return json({success:true,data:{database:"D1",collections:counts,totalRecords:Object.values(counts).reduce((a,b)=>a+b,0),appsScriptRuntime:false,slipDataStoredInD1:false,destructiveDeletesEnabled:false}});
    }
    if(action==="load"||action==="adminLoad"){
      const data=await readAll(env);
      return json({success:true,data:action==="adminLoad"?data:forRole(data,user)});
    }
    if(user.role!=="ADMIN"&&(!normalize(user.bankName)||!normalize(user.branchName)))return json({success:false,message:"Staff Bank and Branch are not assigned in D1. Contact Admin and log in again."},409);
    const totals=await writeData(env,body.data,user,user.role==="ADMIN");
    let sheetSync;try{sheetSync=await deliverEntries(env);}catch(_){sheetSync={pending:true,error:"Sheets delivery pending"};}
    const entryCount=Number(totals.entries?.upserted||0);
    const paymentCount=Number(totals.payments?.upserted||0);
    const field=(obj,...keys)=>{for(const key of keys){const value=obj?.[key];if(value!==undefined&&value!==null&&value!=="")return Array.isArray(value)?value.join(", "):String(value);}return "—";};
    for(const item of totals.entries?.notificationRows||[]){
      const entry=item.record;
      const type=String(entry.type||"").toLowerCase();
      const lines=["Type: "+field(entry,"type"),"Date: "+field(entry,"dateKey","date")];
      if(type==="agent"||type==="associate"){
        lines.push("Customer: "+field(entry,"customerName","name"),
          "Associate: "+field(entry,"agentName","associateName"),
          "Work: "+field(entry,"workDetails","workDetail","work"),
          "Status: "+field(entry,"status"));
      }else if(type==="bank"){
        lines.push("Customer: "+field(entry,"customerName","name"),
          "Mobile: "+field(entry,"customerMobile","customerMobileNumber"),
          "Work: "+field(entry,"workDetails","workDetail","work"),
          "Amount: ₹"+field(entry,"amount","bankAmount"));
      }else if(type==="bgl"){
        const amount=Number(entry.bglAmount||0),deposit=Number(entry.bglDeposit||0);
        lines.push("BGL Amount: ₹"+amount,
          "Deposit: ₹"+deposit,
          "Due: ₹"+(amount-deposit),
          "Slip: "+field(entry,"slipName"));
        // slipData is a base64 image, not a public URL; never send it as text.
      }else if(type==="expense"||type==="expenses"){
        lines.push("Welfare: ₹"+Number(entry.welfare||0),
          "Fuel: ₹"+Number(entry.fuel||0),
          "Stationery: ₹"+Number(entry.stationery||0),
          "Total Expenses: ₹"+Number(entry.total??(Number(entry.welfare||0)+Number(entry.fuel||0)+Number(entry.stationery||0))));
      }else{
        lines.push("Customer: "+field(entry,"customerName"),
          "Work: "+field(entry,"workDetails"),
          "Amount: ₹"+field(entry,"amount"));
      }
      lines.push("Bank: "+field(entry,"bankName","bank"),
        "Branch: "+field(entry,"branchName","branch"),
        "Staff: "+field(entry,"staffName") );
      // BGL slips are sent as one Telegram photo/document with caption by /api/bgl-slip.
      // Do not send a second text-only BGL notification.
      if(type!=="bgl")queueNotification(item.isNew?"New entry":"Entry updated",lines);
    }
    for(const item of totals.payments?.notificationRows||[]){
      const payment=item.record;
      queueNotification(item.isNew?"New associate payment":"Associate payment updated",[
        "Associate: "+field(payment,"agentName","associateName"),
        "Amount: "+field(payment,"amount","paidAmount"),
        "Date: "+field(payment,"dateKey","date"),
        "Staff: "+String(user.name||user.role)
      ]);
    }
    if(entryCount>12)queueNotification("Additional entry changes",["More records: "+(entryCount-12)]);
    if(paymentCount>12)queueNotification("Additional payment changes",["More records: "+(paymentCount-12)]);
    // Never notify for unchanged snapshots or routine background sync.
    const publicTotals=Object.fromEntries(Object.entries(totals).map(([name,result])=>[name,{upserted:result.upserted,skipped:result.skipped}]));
    return json({success:true,role:user.role,syncedAt:new Date().toISOString(),d1Write:publicTotals,sheetSync});
  }catch(error){
    return json({success:false,message:String(error?.message||"D1 data operation failed.")},500);
  }
}
export async function onRequestGet(){return json({success:true,service:"A.S Aadhaar Desk D1 Data API",actions:["login","logout","setStaffPin","load","adminLoad","sync","adminSync","adminD1PrimaryReadiness","adminReportsLoad","weeklyFundAddEvent","saveDailyClosing"]});}
