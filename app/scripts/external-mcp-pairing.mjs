/** User-chosen external MCP stdio client adapter. No DB, browser, CLI or credentials. */
import http from 'node:http';
import {McpServer} from '@modelcontextprotocol/server';
import {serveStdio} from '@modelcontextprotocol/server/stdio';
import {z} from 'zod';
const port=Number(process.env.CS_EXTERNAL_MCP_PORT);
let ticket=process.env.CS_EXTERNAL_MCP_TICKET||'';
delete process.env.CS_EXTERNAL_MCP_TICKET;
const hex=t=>typeof t==='string'&&/^[a-f0-9]{64}$/.test(t);
let grant=null,pairing=null;
function request(route,secret,timeout){
 return new Promise((resolve,reject)=>{
  if(!Number.isSafeInteger(port)||port<1||port>65535||!hex(secret))return reject(Error('Unauthorized'));
  const req=http.request({hostname:'127.0.0.1',port,path:route,method:'POST',
    headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json','Content-Length':'2'}},res=>{
    let size=0;const parts=[];
    res.on('data',c=>{size+=c.length;if(size>65536)req.destroy(Error('Invalid response'));else parts.push(c);});
    res.on('error',reject);
    res.on('end',()=>{try{const x=JSON.parse(Buffer.concat(parts).toString('utf8'));if(res.statusCode!==200||x.ok!==true)throw Error();resolve(x);}catch{reject(Error('Unauthorized or unavailable'));}});
  });
  req.on('error',reject);req.setTimeout(timeout,()=>req.destroy(Error('Timeout')));req.end('{}');
 });
}
function authorize(){
 if(grant)return Promise.resolve(grant);
 if(pairing)return pairing;
 if(!hex(ticket))return Promise.reject(Error('Pairing unavailable'));
 const once=ticket;ticket='';
 pairing=request('/ops/external-pair',once,60000).then(x=>{
    if(!hex(x.grant))throw Error('Invalid grant');grant=x.grant;return grant;
 });
 return pairing;
}
serveStdio(()=>{
 const server=new McpServer({name:'contentstudio-external-read-preview',version:'0.1.0'});
 server.registerTool('ops_read_summary',{
   description:'Read cached aggregate metrics for the platforms explicitly approved in ContentStudio. First call requests local native consent. No refresh, post content, publishing or credentials.',
   inputSchema:z.strictObject({}),annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}
 },async()=>{
   try{const x=await request('/ops/read-summary',await authorize(),5000);
     if(!x.data||typeof x.data!=='object')throw Error();
     return {content:[{type:'text',text:JSON.stringify(x.data)}],structuredContent:x.data};
   }catch{return {isError:true,content:[{type:'text',text:'ContentStudio pairing denied, expired, revoked or unavailable.'}]};}
 });
 return server;
});
