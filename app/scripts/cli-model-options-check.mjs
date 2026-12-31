import assert from 'node:assert/strict';
import {normalizeCliProfiles,readCliProfiles,cliModelArgs,vendorDeclaredModels} from '../lib/cli-model-options.js';
import {codebuddyCommand} from '../lib/codebuddy-cli.js';
import {modelOptions,effortOptions,parseCatalog} from '../public/cli-model-ui.js';
const p=normalizeCliProfiles({
 agy:{catalog:[{id:'qa-agi',efforts:['low','max']}],model:'qa-agi',effort:'max'},
 codex:{catalog:[{id:'qa-code',efforts:['high','xhigh']}],model:'qa-code',effort:'high'},
 codebuddy:{catalog:[{id:'qa-buddy',efforts:['minimal','high']}],model:'qa-buddy',effort:'minimal'}
});
assert.deepEqual(normalizeCliProfiles(JSON.stringify(p)),p);
assert.deepEqual(cliModelArgs('agy',p.agy.model,p.agy.effort),['--model','qa-agi','--effort','max']);
assert.deepEqual(cliModelArgs('codex',p.codex.model,p.codex.effort),['--model','qa-code','-c','model_reasoning_effort="high"']);
assert.deepEqual(codebuddyCommand('codebuddy.exe','qa',{...p.codebuddy}).args.slice(-4),['--model','qa-buddy','--effort','minimal']);
assert.deepEqual(cliModelArgs('agy'),[]);
assert.deepEqual(readCliProfiles('broken'),normalizeCliProfiles({}));
assert.throws(()=>normalizeCliProfiles({...p,agy:{...p.agy,model:p.codex.model}}));
assert.throws(()=>normalizeCliProfiles({...p,agy:{...p.agy,effort:'high'}}));
assert.throws(()=>normalizeCliProfiles({...p,agy:{...p.agy,model:'',effort:'max'}}));
assert.throws(()=>normalizeCliProfiles({...p,unknown:{}}));
for(const bad of ['--config','foo bar','foo;whoami','foo&whoami','foo%PATH%','foo"','foo\\x']){
 assert.throws(()=>cliModelArgs('codex',bad));
}
assert.throws(()=>cliModelArgs('agy','qa','high;whoami'));
assert.throws(()=>cliModelArgs('codex','qa','max'));
assert.deepEqual(parseCatalog('qa-code | high,xhigh','high xhigh'.split(' ')),p.codex.catalog);
assert.match(modelOptions(p.codex),/qa-code" selected/);
assert.match(effortOptions(p.codex),/high" selected/);
assert.doesNotMatch(effortOptions({catalog:p.codex.catalog,model:''}),/xhigh/);
assert.throws(()=>parseCatalog('qa-code | max',['high']));
assert(vendorDeclaredModels('codebuddy','2.192.0').includes('default-model'));
assert.deepEqual(vendorDeclaredModels('codebuddy','unknown'),[]);
assert.deepEqual(vendorDeclaredModels('agy','1.6.7'),[]);
console.log('CLI model profiles: synthetic assertions PASS');
