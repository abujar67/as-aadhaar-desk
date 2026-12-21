import { sessionFor } from "./auth.js";

function json(data,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});}
export async function onRequestPost({request,env}){
  const session=await sessionFor(request,env);
  if(!session)return json({success:false,message:"Login required"},401);
  if(!env.TELEGRAM_BOT_TOKEN||!env.TELEGRAM_ADMIN_CHAT_ID)return json({success:false,message:"Telegram not configured"},503);
  if(Number(request.headers.get("content-length")||0)>7500000)return json({success:false,message:"Slip too large"},413);
  let body;try{body=await request.json();}catch(_){return json({success:false,message:"Invalid slip request"},400);}
  const data=String(body?.slipData||"");
  const match=/^data:(image\/(?:jpeg|png|webp|gif)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(data);
  if(!match)return json({success:false,message:"Unsupported slip format"},400);
  const mime=match[1],base64=match[2];
  if(base64.length>7000000)return json({success:false,message:"Slip exceeds 5 MB"},413);
  const binary=atob(base64);
  if(binary.length>5*1024*1024)return json({success:false,message:"Slip exceeds 5 MB"},413);
  const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
  const caption=[
    "AS AADHAAR DESK — BGL SLIP",
    "BGL Amount: ₹"+Number(body.bglAmount||0),
    "Deposit: ₹"+Number(body.bglDeposit||0),
    "Due: ₹"+(Number(body.bglAmount||0)-Number(body.bglDeposit||0)),
    "Bank: "+String(session.profile?.bankName||"").slice(0,100),
    "Branch: "+String(session.profile?.branchName||"").slice(0,100),
    "Staff: "+String(session.profile?.name||"").slice(0,100)
  ].join("\n");
  const form=new FormData();
  form.append("chat_id",String(env.TELEGRAM_ADMIN_CHAT_ID));
  form.append("caption",caption);
  const isPdf=mime==="application/pdf";
  form.append(isPdf?"document":"photo",new Blob([bytes],{type:mime}),String(body.slipName|| (isPdf?"slip.pdf":"slip.jpg")).replace(/[^a-zA-Z0-9._-]/g,"_").slice(0,100));
  try{
    const response=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/"+(isPdf?"sendDocument":"sendPhoto"),{method:"POST",body:form,signal:AbortSignal.timeout(15000)});
    return json({success:response.ok,message:response.ok?"Slip sent to Telegram":"Telegram rejected slip"},response.ok?200:502);
  }catch(_){return json({success:false,message:"Telegram slip upload failed"},502);}
}
