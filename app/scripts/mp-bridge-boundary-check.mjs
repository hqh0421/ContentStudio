import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { bridgeConfig, bridgeRequestStatus } from '../lib/mp-bridge-boundary.js';

const token = randomBytes(32).toString('hex');
assert.throws(() => bridgeConfig({}));
assert.throws(() => bridgeConfig({MP_BRIDGE_TOKEN: 'short'}));
assert.throws(() => bridgeConfig({MP_BRIDGE_TOKEN: token, MP_BRIDGE_BIND_HOST:'0.0.0.0'}));
const docker = bridgeConfig({MP_BRIDGE_TOKEN:token, MP_BRIDGE_BIND_HOST:'0.0.0.0', MP_BRIDGE_ALLOWED_HOST:'host.docker.internal'});
const simulated = {method:'GET',url:'/health',socket:{remoteAddress:'172.17.0.2'}, headers:{host:'host.docker.internal:19826','x-bridge-token':token},rawHeaders:['Host','host.docker.internal:19826','X-Bridge-Token',token]};
assert.equal(bridgeRequestStatus(simulated,docker),200);
const desktop = bridgeConfig({MP_BRIDGE_TOKEN:token,CS_DESKTOP_LOCAL_ONLY:'1',MP_BRIDGE_BIND_HOST:'0.0.0.0',MP_BRIDGE_ALLOWED_HOST:'host.docker.internal'});
assert.equal(desktop.bindHost,'127.0.0.1');
assert.equal(bridgeRequestStatus(simulated,desktop),403);
const root=await fs.mkdtemp(path.join(os.tmpdir(),'cs-mp-boundary-'));
const reserve=http.createServer(); await new Promise(r=>reserve.listen(0,'127.0.0.1',r));
const port=reserve.address().port; await new Promise(r=>reserve.close(r));
const script=fileURLToPath(new URL('./mp-bridge.mjs',import.meta.url));
const env={...process.env,MP_BRIDGE_TOKEN:token,MP_BRIDGE_PORT:String(port),CS_DESKTOP_LOCAL_ONLY:'1',MP_BRIDGE_BIND_HOST:'0.0.0.0',MP_BRIDGE_ALLOWED_HOST:'evil.test',MP_QR_DIR:root,MP_IMPORT_DIR:root,MP_CSV_DIR:root,WECHAT_CSV_DIR:root};
const child=spawn(process.execPath,[script],{env,stdio:['ignore','pipe','pipe'],windowsHide:true});
let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
const request=(headers={},method='GET',url='/health',body)=>new Promise((resolve,reject)=>{
 const req=http.request({host:'127.0.0.1',port,path:url,method,headers},res=>{res.resume();res.on('end',()=>resolve(res.statusCode))});
 req.on('error',reject);req.end(body);
});
try{
 let ready=false;for(let i=0;i<60;i++){try{if(await request({'X-Bridge-Token':token})===200){ready=true;break}}catch{};await new Promise(r=>setTimeout(r,100))}
 assert(ready,'actual bridge did not start');
 assert.equal((await fetch('http://127.0.0.1:'+port+'/health',{headers:{'X-Bridge-Token':token}})).status,200);
 assert.match(output,/Bridge listening on 127\.0\.0\.1:/);
 assert.equal(await request(),401);
 assert.equal(await request({'X-Bridge-Token':'x'.repeat(64)}),401);
 for(const bad of [{Host:'evil.test:'+port},{Origin:'https://evil.test'},{'Sec-Fetch-Site':'cross-site'},{'X-Forwarded-For':'127.0.0.1'}]){
   assert.equal(await request({'X-Bridge-Token':token,...bad}),403);
 }
 assert.equal(await request({'X-Bridge-Token':token},'POST','/refresh','{}'),415);
 assert.equal(await request({'X-Bridge-Token':token,'Content-Type':'application/json'},'POST','/does-not-exist','{}'),404);
 assert.equal(await request({'X-Bridge-Token':token,'Content-Type':'application/json'},'POST','/refresh','x'.repeat(1024*1024+1)),413);
 assert.equal(output.includes(token),false);
 console.log('PASS actual bridge: forced loopback, strict host/origin/token, bounded body, no token logging; explicit Docker host contract');
}finally{
 if(child.exitCode===null){child.kill();await once(child,'exit');}
 await fs.rm(root,{recursive:true,force:true});
}
// Client module must consume the token without exposing it to subsequent children.
process.env.MP_BRIDGE_TOKEN=token;
const client=await import('../lib/mp-bridge.js');
assert.equal(client.bridgeInfo().tokenConfigured,true);
assert.equal(process.env.MP_BRIDGE_TOKEN,undefined);
console.log('PASS bridge token not inherited after client initializes; fixture removed');
