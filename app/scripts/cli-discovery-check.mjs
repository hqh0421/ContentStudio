import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {discoverCliCandidates} from '../lib/cli-discovery.js';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'contentstudio-discovery-'));
const root=path.join(dir,'install'),data=path.join(dir,'user','data'),workspace=path.join(dir,'workspace'),other=path.join(dir,'existing');
const fakeBin=(parent,id)=>{
  fs.mkdirSync(parent,{recursive:true});
  const p=path.join(parent,process.platform==='win32'?id+'.exe':id);
  fs.writeFileSync(p,'not an executable; must never run');
  return p;
};
function npm(parent,id,name,bin,version){
  const pkg=path.join(parent,'node_modules',...name.split('/'));
  fs.mkdirSync(path.dirname(path.join(pkg,bin)),{recursive:true});
  fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name,version,bin:{[id]:'./'+bin}}));
  fs.writeFileSync(path.join(pkg,bin),'throw new Error("never execute in discovery");');
  return path.join(pkg,bin);
}
try{
  const managed=npm(path.join(root,'runtime','cli','codex'),'codex','@openai/codex','bin/codex.js','1.2.3');
  const external=fakeBin(other,'agy');
  const workspaceExe=fakeBin(workspace,'agy');
  fakeBin(path.join(workspace,'nested'),'codex');
  const workbuddy=npm(path.join(path.dirname(data),'cli','codebuddy'),'codebuddy','@tencent-ai/codebuddy-code','bin/codebuddy','2.192.0');
  fs.mkdirSync(path.join(other,'shell'),{recursive:true});
  fs.writeFileSync(path.join(other,'shell','codex.cmd'),'exit 5');
  const env={PATH:[workspace,path.join(workspace,'nested'),other,other,path.join(other,'shell'),'.',''].join(path.delimiter)};
  let result=discoverCliCandidates({appRoot:root,dataDir:data,workspace,cwd:workspace,env});
  assert.equal(result.agy.length,1);
  assert.equal(result.agy[0].path,fs.realpathSync(external));
  assert.equal(result.agy[0].source,'path');
  assert(!result.agy.some(x=>x.path===workspaceExe));
  assert.equal(result.codex.length,1);
  assert.deepEqual([result.codex[0].path,result.codex[0].version,result.codex[0].source],[fs.realpathSync(managed),'1.2.3','app-managed']);
  assert.equal(result.codebuddy.length,1);
  assert.deepEqual([result.codebuddy[0].path,result.codebuddy[0].version,result.codebuddy[0].source],[fs.realpathSync(workbuddy),'2.192.0','app-managed-user']);
  for(const entries of Object.values(result))for(const item of entries){assert.equal(item.verified,false);assert.equal(item.status,'detected');}
  // A lookalike package must not masquerade as official npm metadata.
  const invalid=path.join(other,'node_modules','@openai','codex');
  fs.mkdirSync(path.join(invalid,'bin'),{recursive:true});
  fs.writeFileSync(path.join(invalid,'package.json'),JSON.stringify({name:'@openai/codex',version:'x',bin:{codex:'./bin/codex.js'}}));
  fs.writeFileSync(path.join(invalid,'bin','codex.js'),'never execute');
  result=discoverCliCandidates({appRoot:root,dataDir:data,workspace,cwd:workspace,env});
  assert.equal(result.codex.length,1);
  console.log('PASS: managed priority, PATH reuse, no cwd/shim execution, duplicate suppression, invalid metadata, source labeling, unverified state');
}finally{
  // Exact test-created temp directory only.
  fs.rmSync(dir,{recursive:true,force:true});
}
