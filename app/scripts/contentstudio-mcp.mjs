/** ContentStudio local MCP stdio adapter. It cannot open a database or browser.
 * The host must issue an explicit short-lived scope to a client first.
 */
import http from 'node:http';
import {McpServer} from '@modelcontextprotocol/server';
import {serveStdio} from '@modelcontextprotocol/server/stdio';
import {z} from 'zod';

const port=Number(process.env.CONTENTSTUDIO_MCP_PORT);
const token=process.env.CONTENTSTUDIO_MCP_GRANT||'';
delete process.env.CONTENTSTUDIO_MCP_GRANT;
const configured=Number.isInteger(port)&&port>0&&port<=65535&&/^[a-f0-9]{64}$/.test(token);
function readSummary(){
  return new Promise((resolve,reject)=>{
    if(!configured)return reject(Error('ContentStudio authorization required'));
    // Direct loopback socket, no proxy resolution, URL input, redirects or cookie handling.
    const req=http.request({hostname:'127.0.0.1',port,path:'/ops/read-summary',method:'POST',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Content-Length':'2'}},res=>{
      let bytes=0;const chunks=[];
      res.on('data',chunk=>{bytes+=chunk.length;if(bytes>64*1024){req.destroy();reject(Error('Invalid host response'));}else chunks.push(chunk);});
      res.on('end',()=>{try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(res.statusCode!==200||value.ok!==true||!value.data)throw Error();resolve(value.data);}catch{reject(Error('ContentStudio authorization expired or service unavailable'));}});
      res.on('error',()=>reject(Error('ContentStudio service unavailable')));
    });
    req.setTimeout(5000,()=>req.destroy(Error('ContentStudio service unavailable')));
    req.on('error',()=>reject(Error('ContentStudio service unavailable')));
    req.end('{}');
  });
}
serveStdio(()=>{
  const server=new McpServer({name:'contentstudio',version:'0.1.0-candidate'});
  server.registerTool('ops_read_summary',{
    description:'Read aggregate cached operations metrics for explicitly authorized platforms. Does not refresh, publish, log in or access credentials.',
    inputSchema:z.strictObject({}),annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}
  },async()=>{
    try{const data=await readSummary();return{content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data};}
    catch{return{isError:true,content:[{type:'text',text:'ContentStudio authorization expired, missing, or service unavailable.'}]};}
  });
  return server;
});
