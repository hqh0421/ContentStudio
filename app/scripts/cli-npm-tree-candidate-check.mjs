import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fingerprintStagedNpmTree,verifyPinnedNpmTree} from '../lib/cli-npm-tree-candidate.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'cs-npm-tree-fixture-'));
try{
  const packageName='@tencent-ai/codebuddy-code',provider='codebuddy',version='2.192.0';
  const pkg=path.join(root,'node_modules','@tencent-ai','codebuddy-code');
  const dep=path.join(root,'node_modules','synthetic-dep');
  fs.mkdirSync(path.join(pkg,'bin'),{recursive:true});fs.mkdirSync(dep);
  const write=(file,obj)=>fs.writeFileSync(file,JSON.stringify(obj));
  write(path.join(root,'package.json'),{dependencies:{[packageName]:version}});
  const lock={lockfileVersion:3,packages:{'':{dependencies:{[packageName]:version}},
    ['node_modules/'+packageName]:{version,resolved:'https://registry.npmjs.org/@tencent-ai/codebuddy-code/-/codebuddy-code-2.192.0.tgz',
      integrity:'sha512-'+Buffer.alloc(64,1).toString('base64')}}};
  const lockfile=path.join(root,'package-lock.json');write(lockfile,lock);
  write(path.join(pkg,'package.json'),{name:packageName,version,bin:{codebuddy:'./bin/codebuddy'}});
  const entry=path.join(pkg,'bin','codebuddy'),dependency=path.join(dep,'index.js');
  fs.writeFileSync(entry,'throw Error("never execute fixture")');
  fs.writeFileSync(dependency,'module.exports=1');
  const spec={root,provider,version};
  // Fixture pin generated from an independently supplied synthetic baseline.
  const pin=fingerprintStagedNpmTree(spec);
  assert.equal(pin.files,5);assert.equal(verifyPinnedNpmTree({...spec,pin}).entry,entry);
  assert.throws(()=>verifyPinnedNpmTree(spec),/pin required/);
  assert.throws(()=>verifyPinnedNpmTree({...spec,pin:{...pin,digest:'0'.repeat(64)}}),/differs/);
  fs.writeFileSync(dependency,'module.exports=2');
  assert.throws(()=>verifyPinnedNpmTree({...spec,pin}),/differs/);
  fs.writeFileSync(dependency,'module.exports=1');
  const extra=path.join(root,'node_modules','extra.js');fs.writeFileSync(extra,'extra');
  assert.throws(()=>verifyPinnedNpmTree({...spec,pin}),/differs/);fs.unlinkSync(extra);
  fs.renameSync(dependency,path.join(dep,'other.js'));
  assert.throws(()=>verifyPinnedNpmTree({...spec,pin}),/differs/);
  fs.renameSync(path.join(dep,'other.js'),dependency);
  fs.linkSync(dependency,extra);
  assert.throws(()=>verifyPinnedNpmTree({...spec,pin}),/Untrusted/);fs.unlinkSync(extra);
  const outside=fs.mkdtempSync(path.join(os.tmpdir(),'cs-npm-tree-outside-'));
  try{
    fs.symlinkSync(outside,path.join(root,'junction'),process.platform==='win32'?'junction':'dir');
    assert.throws(()=>verifyPinnedNpmTree({...spec,pin}),/Redirected|Untrusted/);
    fs.unlinkSync(path.join(root,'junction'));
  }finally{
    assert.equal(path.dirname(outside),os.tmpdir());
    fs.rmSync(outside,{recursive:true,force:true});
  }
  lock.packages['node_modules/'+packageName].resolved='https://example.invalid/package';
  write(lockfile,lock);
  assert.throws(()=>verifyPinnedNpmTree({...spec,pin}),/declaration mismatch/);
  lock.packages['node_modules/'+packageName].resolved='https://registry.npmjs.org/@tencent-ai/codebuddy-code/-/codebuddy-code-2.192.0.tgz';
  write(lockfile,lock);assert.equal(verifyPinnedNpmTree({...spec,pin}).digest,pin.digest);
  console.log('PASS exact pinned full npm tree, dependency drift, added/renamed file, hardlink, redirected directory, registry declaration, missing pin; zero CLI execution');
}finally{
  assert.equal(path.dirname(root),os.tmpdir());assert(path.basename(root).startsWith('cs-npm-tree-fixture-'));
  fs.rmSync(root,{recursive:true,force:true});
}
