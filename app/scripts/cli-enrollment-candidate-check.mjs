import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {previewNativeEnrollment,recheckNativeEnrollment} from '../lib/cli-enrollment-candidate.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'contentstudio-cli-enroll-'));
try{
  const trusted=path.join(root,'user-install'),work=path.join(root,'work'),outside=path.join(root,'outside');
  for(const dir of [trusted,work,outside])fs.mkdirSync(dir);
  const filename=process.platform==='win32'?'agy.exe':'agy';
  const file=path.join(trusted,filename);
  const tripwire=path.join(root,'did-run');
  const fixture=Buffer.from('#!/bin/sh\ntouch "'+tripwire+'"\n');
  fs.writeFileSync(file,fixture,{mode:0o755});
  fs.writeFileSync(path.join(work,filename),fixture,{mode:0o755});
  fs.writeFileSync(path.join(outside,filename),fixture,{mode:0o755});
  const opts={cwd:work,workspace:work,env:{PATH:[work,trusted].join(path.delimiter)}};
  const record=previewNativeEnrollment({provider:'agy',file},opts);
  assert.equal(record.provider,'agy');assert.equal(record.source,'path');
  assert.equal(record.size,fixture.length);assert.match(record.sha256,/^[a-f0-9]{64}$/);
  assert(recheckNativeEnrollment(record,opts));
  assert(!fs.existsSync(tripwire));
  assert.throws(()=>previewNativeEnrollment({provider:'agy',file:path.join(work,filename)},opts));
  assert.throws(()=>previewNativeEnrollment({provider:'agy',file:path.join(outside,filename)},opts));
  assert.throws(()=>previewNativeEnrollment({provider:'codex',file},opts));
  assert.throws(()=>previewNativeEnrollment({provider:'agy',file:filename},opts));
  assert.equal(recheckNativeEnrollment({...record,sha256:'0'.repeat(64)},opts),false);
  assert.equal(recheckNativeEnrollment({...record,source:'app-managed'},opts),false);
  const modified=Buffer.from(fixture);modified[0]=88;
  fs.writeFileSync(file,modified);assert.equal(recheckNativeEnrollment(record,opts),false);
  fs.writeFileSync(file,fixture);assert(recheckNativeEnrollment(record,opts));
  fs.unlinkSync(file);
  if(process.platform!=='win32'){
    fs.symlinkSync(path.join(outside,filename),file);
    assert.equal(recheckNativeEnrollment(record,opts),false);
    assert.throws(()=>previewNativeEnrollment({provider:'agy',file},opts));
    assert.throws(()=>previewNativeEnrollment({provider:'agy',file:path.join(outside,filename)},opts));
  }
  assert(!fs.existsSync(tripwire));
  console.log('PASS native candidate fingerprint, explicit discovery scope, identity drift rejection, no process execution.');
}finally{fs.rmSync(root,{recursive:true,force:true});}
