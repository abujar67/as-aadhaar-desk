import { googleToken } from "./sheets-check.js";
import { decryptPayload } from "./auth.js";

const TAB="Sheet1";
const HEAD="Submission ID|Respondent ID|Form ID|Submission Date|Entry Type|Customer Name|Work / Task|Customer Mobile|Amount|Remarks|Agent Name|Status|Legacy Bank Entry Count|Legacy Bank Amount|BGL Deposit|BGL Slip|Other Amount|BGL Amount|Date|Agent List|Payment Status|Paid Amount|Due Amount|Source Sheet|Source Row|Original Entry Type|Bank Record Mode|Bank Name|Branch Name".split("|");
async function deliverUnlocked(env){
  const q=await env.DB.prepare("SELECT rowid AS slot,record_id,payload_json FROM app_sheet_sync_outbox WHERE collection='entries' AND status IN ('PENDING','RETRY') AND next_attempt_at<=datetime('now') ORDER BY attempts ASC,rowid LIMIT 20").all();
  const rows=q.results||[];
  if(!rows.length)return {sent:0,pending:0};
  let sent=0;
  try{
    const token=await googleToken(env);
    const base="https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(env.GOOGLE_SPREADSHEET_ID);
    async function api(path,method="GET",body){
      const res=await fetch(base+path,{method,headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{})});
      if(!res.ok)throw new Error("Sheets HTTP "+res.status);
      return res.json();
    }
    // A single delivery lease serializes lookup and append across app requests.
    const sheet=await api("/values/"+encodeURIComponent("Sheet1!A:AC"));
    const values=sheet.values||[];
    if(HEAD.some((h,i)=>String(values[0]?.[i]||"").trim().toLowerCase()!==h.toLowerCase()))throw new Error("Master header mismatch");
    const data=[], delivered=[];
    for(const row of rows){
      const e=await decryptPayload(env,row.payload_json);
      if(e.isLegacy===true){
        // Imported history is already present in the master; do not append a second copy.
        await env.DB.prepare("UPDATE app_sheet_sync_outbox SET status='RETRY',attempts=attempts+1,next_attempt_at=datetime('now','+1 day'),last_error='Legacy update requires source-row reconciliation' WHERE collection='entries' AND record_id=? AND payload_json=?").bind(row.record_id,row.payload_json).run();
        continue;
      }
      const matches=values.map((v,i)=>String(v[0])===row.record_id&&v[2]==="AS_AADHAAR_DESK"?i+1:0).filter(Boolean);
      if(matches.length>1)throw new Error("Duplicate master record identity");
      if(e.deleted===true){if(matches.length)await api("/values/"+encodeURIComponent("Sheet1!A"+matches[0]+":AC"+matches[0])+":clear","POST",{});delivered.push(row);continue;}
      const type=e.type==="agent"?"Agent":e.type==="bank"?"Bank":e.type==="bgl"?"BGL":"Expenses";
      const v=[row.record_id,"","AS_AADHAAR_DESK",e.timestamp||"",type,e.customerName||"",Array.isArray(e.workDetails)?e.workDetails.join(", "):"",e.customerMobile||"",e.type==="bank"?Number(e.amount)||0:"",e.remarks||"",e.agentName||"",e.status||"","","",e.type==="bgl"?Number(e.bglDeposit)||0:"",e.bglSlipUrl||"",e.type==="expense"?Number(e.total)||0:"",e.type==="bgl"?Number(e.bglAmount)||0:"",e.dateKey||"","","","","","AS Aadhaar Desk","",type,e.type==="bank"?"customer":"",e.bankName||"",e.branchName||""];
      if(matches.length)data.push({range:"Sheet1!A"+matches[0]+":AC"+matches[0],values:[v]});
      else await api("/values/"+encodeURIComponent("Sheet1!A:AC")+":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS","POST",{values:[v]});
      delivered.push(row);
    }
    if(data.length)await api("/values:batchUpdate","POST",{valueInputOption:"RAW",data});
    for(const row of delivered){
      const result=await env.DB.prepare("UPDATE app_sheet_sync_outbox SET status='SENT',sent_at=datetime('now'),updated_at=datetime('now'),last_error=NULL WHERE collection='entries' AND record_id=? AND payload_json=?").bind(row.record_id,row.payload_json).run();
      sent+=Number(result.meta?.changes||0);
    }
  }catch(e){
    for(const row of rows)await env.DB.prepare("UPDATE app_sheet_sync_outbox SET status='RETRY',attempts=attempts+1,next_attempt_at=datetime('now','+1 minute'),last_error=?,updated_at=datetime('now') WHERE collection='entries' AND record_id=? AND payload_json=? AND status!='SENT'").bind(String(e.message||"Delivery failed").slice(0,120),row.record_id,row.payload_json).run();
  }
  const pending=await env.DB.prepare("SELECT COUNT(*) AS n FROM app_sheet_sync_outbox WHERE collection='entries' AND status!='SENT'").first();
  return {sent,pending:Number(pending?.n||0)};
}

export async function deliverEntries(env){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS app_sheet_delivery_lock (id INTEGER PRIMARY KEY, token TEXT NOT NULL, expires INTEGER NOT NULL)").run();
  const token=crypto.randomUUID();
  const lock=await env.DB.prepare("INSERT INTO app_sheet_delivery_lock(id,token,expires) VALUES(1,?,unixepoch()+600) ON CONFLICT(id) DO UPDATE SET token=excluded.token,expires=excluded.expires WHERE app_sheet_delivery_lock.expires<unixepoch()").bind(token).run();
  if(!lock.meta?.changes)return {busy:true};
  try{return await deliverUnlocked(env);}finally{await env.DB.prepare("DELETE FROM app_sheet_delivery_lock WHERE id=1 AND token=?").bind(token).run();}
}
