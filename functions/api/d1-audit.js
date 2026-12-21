import {sessionFor,decryptPayload} from "./auth.js";
export async function onRequestPost({request,env}){
 const reply=(body,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
 try{
 const s=await sessionFor(request,env);
 if(s?.profile?.role!=="ADMIN")return reply({success:false,message:"Admin required"},403);
 const groups=await env.DB.prepare("SELECT collection,COUNT(*) AS total FROM app_records GROUP BY collection").all();
 const collections=[];
 for(const g of groups.results||[]){
 const rows=await env.DB.prepare("SELECT payload_json FROM app_records WHERE collection=? ORDER BY record_id LIMIT 10").bind(g.collection).all();
 const stats={collection:g.collection,total:g.total,sampled:0,decrypted:0,invalidEnvelope:0,decryptionFailed:0};
 for(const r of rows.results||[]){
 stats.sampled++;
 try{const p=JSON.parse(r.payload_json);if(p?._encryption!=="A256GCM"||!p.iv||!p.ciphertext){stats.invalidEnvelope++;continue;}}catch{stats.invalidEnvelope++;continue;}
 try{await decryptPayload(env,r.payload_json);stats.decrypted++;}catch{stats.decryptionFailed++;}
 }
 collections.push(stats);
 }
 return reply({success:true,readOnly:true,sampleOnly:true,collections,recordsChanged:false});
 }catch{return reply({success:false,message:"Audit failed"},503);}
}
