/** Model-facing tool registry; the ephemeral host ticket travels only over a
 * dedicated child pipe, never in a tool response or client config. */
import http from 'node:http';
import {McpServer} from '@modelcontextprotocol/server';
import {z} from 'zod';
const hex=t=>typeof t==='string'&&/^[a-f0-9]{64}$/.test(t);
function request(port,route,secret,timeout){
 return new Promise((resolve,reject)=>{
  if(!Number.isInteger(port)||port<1||port>65535||!hex(secret))return reject(Error('Unauthorized'));
  const req=http.request({hostname:'127.0.0.1',port,path:route,method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json','Content-Length':'2'}},res=>{
    let bytes=0;const parts=[];res.on('data',chunk=>{bytes+=chunk.length;if(bytes>65536)req.destroy(Error('Invalid response'));else parts.push(chunk);});
    res.on('error',reject);res.on('end',()=>{try{const x=JSON.parse(Buffer.concat(parts).toString('utf8'));if(res.statusCode!==200||x.ok!==true)throw Error();resolve(x);}catch{reject(Error('Unauthorized'));}});
  });req.on('error',reject);req.setTimeout(timeout,()=>req.destroy(Error('Timeout')));req.end('{}');
 });
}
export function createPrivateMcpAdapter(startHost){
 if(typeof startHost!=='function')throw Error('Missing host launcher');
 let host=null,once=null,closed=false;
 const stop=()=>{closed=true;host?.stop();};
 function authorize(){
   if(closed)return Promise.reject(Error('Closed'));
   if(once)return once;
   once=(async()=>{
     host=startHost();const handoff=await host.ready;
     if(closed||!host.isLive())throw Error();
     const pair=await request(handoff.port,'/ops/external-pair',handoff.ticket,60000);
     if(!hex(pair.grant)||closed||!host.isLive())throw Error();
     return Object.freeze({port:handoff.port,grant:pair.grant});
   })();return once;
 }
 const server=new McpServer({name:'contentstudio-private-read-preview',version:'0.1.0'});
 server.registerTool('ops_read_summary',{description:'Read synthetic cached metrics for the platforms selected in this external MCP preview. First call requires independent ContentStudio native approval. No real account, titles, refresh or writes.',inputSchema:z.strictObject({}),annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},async()=>{
   try{
     const {port,grant}=await authorize();if(closed||!host.isLive())throw Error();
     const x=await request(port,'/ops/read-summary',grant,5000);
     if(closed||!host.isLive()||!x.data||typeof x.data!=='object')throw Error();
     return {content:[{type:'text',text:JSON.stringify(x.data)}],structuredContent:x.data};
   }catch{return {isError:true,content:[{type:'text',text:'ContentStudio authorization denied, expired or unavailable. Reconnect only after a new explicit preview.'}]};}
 });
 return {server,stop};
}
