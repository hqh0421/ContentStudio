import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createPublicCliTimeline} from '../lib/cli-public-timeline-candidate.js';

const mark='PRIVATE_FIXTURE_MUST_NOT_APPEAR';
const bytes=x=>Buffer.from(JSON.stringify(x)+'\r\n','utf8');
const feed=(t,...events)=>{for(const e of events)t.feed(bytes(e));};
const success=(t)=>assert.equal(t.finish({exitCode:0}),'done');
const absent=t=>assert(!JSON.stringify(t.snapshot()).includes(mark));
const agy=createPublicCliTimeline('agy',{maxEvents:12});
feed(agy,{event:'init',init:{cwd:mark,tools:[mark]}},
  {event:'step_update',step_update:{step_type:'thinking',state:'ACTIVE',text_delta:mark}},
  {event:'step_update',step_update:{step_type:'tool',state:'ACTIVE',step_index:4,tool_info:{parameters:mark}}},
  {event:'step_update',step_update:{step_type:'tool',state:'ACTIVE',step_index:4,tool_name:mark}},
  {event:'step_update',step_update:{step_type:'tool',state:'DONE',step_index:4,tool_info:{output:mark,error:{message:mark}}}});
const a=bytes({event:'step_update',step_update:{step_type:'agent_response',state:'ACTIVE',text_delta:'你好🌱'}});
for(const n of a)agy.feed(Buffer.from([n]));
assert.equal(agy.snapshot().answer,'你好🌱');
const before=agy.snapshot().sequence;
feed(agy,{event:'step_update',step_update:{step_type:'agent_response',state:'DONE',text_delta:'！'}},
  {event:'result',result:{status:'SUCCESS',response:'你好🌱！',usage:{input_tokens:7,output_tokens:3,thinking_tokens:2,total_tokens:10,raw:mark}}});
assert.equal(agy.snapshot().status,'running');
assert.equal(agy.snapshot(before).events.filter(e=>e.kind==='text_delta').length,1);
success(agy);assert.equal(agy.snapshot().answer,'你好🌱！');
assert.deepEqual(agy.snapshot().usage,{input:7,output:3,reasoning:2,total:10});
assert.equal(agy.snapshot().events.filter(e=>e.kind==='tool').length,2);
const terminalSequence=agy.snapshot().sequence;
agy.finish({exitCode:0});agy.feed(bytes({event:'result',result:{status:'SUCCESS',response:mark}}));
assert.equal(agy.snapshot().sequence,terminalSequence);absent(agy);

const codex=createPublicCliTimeline('codex');
feed(codex,{type:'thread.started',thread_id:mark},{type:'turn.started'},
 {type:'item.started',item:{id:'x',type:'command_execution',command:mark}},
 {type:'item.updated',item:{id:'x',type:'command_execution',aggregated_output:mark}},
 {type:'item.completed',item:{id:'x',type:'command_execution',aggregated_output:mark}},
 {type:'item.completed',item:{id:'thinking',type:'reasoning',text:mark}},
 {type:'item.updated',item:{id:'comment',type:'agent_message',phase:'commentary',text:mark}},
 {type:'item.updated',item:{id:'reply',type:'agent_message',text:'答'}},
 {type:'item.updated',item:{id:'reply',type:'agent_message',text:'答案'}},
 {type:'item.completed',item:{id:'reply',type:'agent_message',text:'答案'}},
 {type:'turn.completed',usage:{input_tokens:5,cached_input_tokens:2,output_tokens:3,reasoning_output_tokens:1,extra:mark}});
success(codex);
assert.equal(codex.snapshot().answer,'答案');assert.deepEqual(codex.snapshot().usage,{input:5,output:3,cache_read:2,reasoning:1});
assert.equal(codex.snapshot().events.filter(e=>e.kind==='text_snapshot').length,2);absent(codex);

const work=createPublicCliTimeline('codebuddy');
feed(work,{type:'system',subtype:'init',session_id:mark},
 {type:'stream_event',event:{type:'content_block_start',index:0,content_block:{type:'text',text:''}}},
 {type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'好'}}},
 {type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:mark}}},
 {type:'stream_event',event:{type:'content_block_delta',index:8,delta:{type:'text_delta',text:mark}}},
 {type:'stream_event',event:{type:'content_block_stop',index:0}},
 {type:'assistant',message:{content:[{type:'thinking',thinking:mark},{type:'text',text:'好的'},
    {type:'tool_use',id:'call',name:mark,input:{secret:mark}}]}},
 {type:'user',message:{content:[{type:'tool_result',tool_use_id:'call',content:mark}]}},
 {type:'result',subtype:'success',is_error:false,result:'好的',usage:{input_tokens:17,output_tokens:4,cache_read_input_tokens:6,unknown:mark},total_cost_usd:999});
success(work);assert.equal(work.snapshot().answer,'好的');assert.deepEqual(work.snapshot().usage,{input:17,output:4,cache_read:6});absent(work);

for(const [p,ev] of [['agy',{event:'result',result:{status:'ERROR',response:mark}}],
 ['codex',{type:'turn.failed',error:{message:mark}}],
 ['codebuddy',{type:'result',subtype:'error',is_error:true,result:mark}]]){
  const t=createPublicCliTimeline(p);feed(t,ev);assert.equal(t.finish({exitCode:0}),'failed');absent(t);
}
const missing=createPublicCliTimeline('codex');
feed(missing,{type:'item.completed',item:{id:'a',type:'agent_message',text:'answer'}});
assert.equal(missing.finish({exitCode:0}),'unknown');
const duplicate=createPublicCliTimeline('agy');
const final={event:'result',result:{status:'SUCCESS',response:'ok'}};
feed(duplicate,final,final);assert.equal(duplicate.finish({exitCode:0}),'unknown');
const corrupted=createPublicCliTimeline('agy');
corrupted.feed(Buffer.from([0xff]));feed(corrupted,final);assert.equal(corrupted.finish({exitCode:0}),'unknown');
const broken=createPublicCliTimeline('agy');broken.feed(Buffer.from('{broken}\n'));feed(broken,final);
assert.equal(broken.finish({exitCode:0}),'unknown');
const oversize=createPublicCliTimeline('agy');oversize.feed(Buffer.from('{'+'x'.repeat(270000)+'\n'));feed(oversize,final);
assert.equal(oversize.finish({exitCode:0}),'unknown');
const stopped=createPublicCliTimeline('agy');feed(stopped,final);assert.equal(stopped.finish({exitCode:0,cancelRequested:true}),'cancelled_local');
const nonzero=createPublicCliTimeline('agy');feed(nonzero,final);assert.equal(nonzero.finish({exitCode:1}),'failed');
const bounded=createPublicCliTimeline('agy',{maxAnswerChars:4,maxEvents:4});
for(let i=0;i<12;i++)feed(bounded,{event:'step_update',step_update:{step_type:'tool',state:'DONE',step_index:i}});
feed(bounded,{event:'result',result:{status:'SUCCESS',response:'abcdefgh'}});
success(bounded);assert.equal(bounded.snapshot().answer,'abcd');assert(bounded.snapshot().truncated);assert(bounded.snapshot(0).reset);
assert.equal(bounded.snapshot().events.length,4);

// Real isolated child pipe, not a vendor/model invocation; writes UTF-8 one byte
// at a time and omits the final newline, as a real child stream may do.
const childTimeline=createPublicCliTimeline('agy');
const wire=Buffer.from(JSON.stringify({event:'step_update',step_update:{step_type:'agent_response',state:'ACTIVE',text_delta:'云端'}})+'\n'+JSON.stringify({event:'result',result:{status:'SUCCESS',response:'云端'}}));
const child=spawn(process.execPath,['-e','const b=Buffer.from(process.argv[1],"base64");for(const v of b)process.stdout.write(Buffer.from([v]));',wire.toString('base64')],{stdio:['ignore','pipe','ignore']});
child.stdout.on('data',chunk=>childTimeline.feed(chunk));
const exitCode=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
assert.equal(childTimeline.finish({exitCode}),'done');assert.equal(childTimeline.snapshot().answer,'云端');
console.log('PASS three public projections, byte-split UTF8, final reconciliation, private field exclusion, terminal fencing, usage snapshots, reconnect and output bounds, isolated child pipe.');
