import { sessionFor } from "./auth.js";
const enc = new TextEncoder();
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const encode = obj => b64url(enc.encode(JSON.stringify(obj)));
export async function googleToken(env) {
  const email = env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const pem = String(env.GOOGLE_PRIVATE_KEY || "").replace(/\\n/g,"\n");
  if (!email || !pem || !env.GOOGLE_SPREADSHEET_ID) throw new Error("Missing Google configuration");
  const raw = Uint8Array.from(atob(pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,"")),c=>c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8",raw,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
  const now = Math.floor(Date.now()/1000);
  const jwt = encode({alg:"RS256",typ:"JWT"})+"."+encode({iss:email,scope:"https://www.googleapis.com/auth/spreadsheets",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+3600});
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,enc.encode(jwt));
  const res = await fetch("https://oauth2.googleapis.com/token",{method:"POST",body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:jwt+"."+b64url(sig)})});
  if (!res.ok) throw new Error("Google token exchange failed: "+res.status);
  const data=await res.json();
  if(!data.access_token) throw new Error("Google token missing");
  return data.access_token;
}
export async function onRequestPost({request,env}) {
  const reply=(body,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
  try {
    const session=await sessionFor(request,env);
    if(session?.profile?.role!=="ADMIN") return reply({success:false,message:"Admin required"},403);
    const token=await googleToken(env);
    const url="https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(env.GOOGLE_SPREADSHEET_ID)+"?fields=spreadsheetId,properties(title),sheets(properties(title,sheetId)";
    const res=await fetch(url+")",{headers:{Authorization:"Bearer "+token}});
    if(!res.ok)return reply({success:false,message:"Sheets metadata request failed",googleStatus:res.status},502);
    const data=await res.json();
    return reply({success:true,readOnly:true,spreadsheetTitle:data.properties?.title,tabs:(data.sheets||[]).map(s=>s.properties?.title)});
  } catch {return reply({success:false,message:"Google Sheets connection check failed; verify configuration and credentials"},503);}
}
