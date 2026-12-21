import { sessionFor } from "./auth.js";
import { googleToken } from "./sheets-check.js";
export async function onRequestPost({request,env}) {
 const reply=(body,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
 let stage="auth", created=false, cleaned=false, verified=false, id, title, api;
 try {
  const s=await sessionFor(request,env);
  if(s?.profile?.role!=="ADMIN") return reply({success:false,message:"Admin required"},403);
  stage="token"; const token=await googleToken(env);
  const root="https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(env.GOOGLE_SPREADSHEET_ID);
  api=async(path,method="GET",body)=>{const r=await fetch(root+path,{method,headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok)throw new Error("Google HTTP "+r.status);return r.json();};
  title="_AS_TEST_"+crypto.randomUUID().replace(/-/g,"");
  stage="create"; const result=await api(":batchUpdate","POST",{requests:[{addSheet:{properties:{title,gridProperties:{rowCount:2,columnCount:2}}}}]});
  id=result.replies[0].addSheet.properties.sheetId; created=true;
  const range="/values/"+encodeURIComponent(title+"!A1");
  const marker=crypto.randomUUID();
  stage="write"; await api(range+"?valueInputOption=RAW","PUT",{values:[[marker]]});
  stage="read"; const data=await api(range); verified=data.values?.[0]?.[0]===marker;
 } catch {} finally {
  if(created){try{await api(":batchUpdate","POST",{requests:[{deleteSheet:{sheetId:id}}]});cleaned=true;}catch{}}
 }
 return reply({success:verified&&cleaned,writeReadVerified:verified,testTabRemoved:cleaned,stage, ...(!cleaned&&title?{testTab:title}:{}),existingTabsModified:false},verified&&cleaned?200:502);
}
