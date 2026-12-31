/**
 * One-shot CLI public event projection. No subprocess, database, routes, or
 * hidden reasoning. Feed only the bound job's stdout bytes. Do not use as an
 * authorization or credential filter; rendered answer text is untrusted.
 */
const PROVIDERS=new Set(['agy','codex','codebuddy']);
const CODEX_TOOLS=new Set(['command_execution','file_change','mcp_tool_call','web_search','tool_call']);
const MAX_LINE=256*1024;
const count=n=>Number.isSafeInteger(n)&&n>=0?n:undefined;
const ident=x=>typeof x==='string'&&x.length>0&&x.length<=128?x:null;
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);

function usageOf(provider,u){
  if(!plain(u))return null;
  const map=provider==='agy'?{input_tokens:'input',output_tokens:'output',cache_read_tokens:'cache_read',thinking_tokens:'reasoning',total_tokens:'total'}:
    provider==='codex'?{input_tokens:'input',output_tokens:'output',cached_input_tokens:'cache_read',cache_write_input_tokens:'cache_write',reasoning_output_tokens:'reasoning'}:
    {input_tokens:'input',output_tokens:'output',cache_read_input_tokens:'cache_read',cache_creation_input_tokens:'cache_write'};
  const usage={};
  for(const [k,v] of Object.entries(map)){const n=count(u[k]);if(n!==undefined)usage[v]=n;}
  return Object.keys(usage).length?usage:null;
}

export function createPublicCliTimeline(provider,{maxAnswerChars=32000,maxEvents=128}={}){
  if(!PROVIDERS.has(provider)||!Number.isSafeInteger(maxAnswerChars)||maxAnswerChars<1||maxAnswerChars>64000||
    !Number.isSafeInteger(maxEvents)||maxEvents<4||maxEvents>256)throw Error('Invalid timeline bounds');
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let buffer='',fault=false,discardLine=false,closed=false,sequence=0,answer='',truncated=false;
  let terminal=null,finalUsage=null,finalItem=false,status='running',codexAnswerId=null;
  const events=[],tools=new Map(),partialTextBlocks=new Set();
  function emit(kind,data={}){
    const entry={seq:++sequence,kind,...data};
    events.push(entry);if(events.length>maxEvents)events.shift();
  }
  function progress(code){emit('progress',{code});}
  function setAnswer(text,append=false){
    if(typeof text!=='string'||!text)return;
    // Never insert reasoning, tool inputs/outputs or arbitrary log text.
    if(append&&answer.length>=maxAnswerChars){truncated=true;return;}
    const next=append?answer+text:text;
    const capped=next.slice(0,maxAnswerChars);
    const nextTruncated=next.length>maxAnswerChars||(append&&truncated);
    if(capped!==answer||nextTruncated!==truncated){
      const prior=answer;answer=capped;truncated=nextTruncated;
      if(append&&capped.startsWith(prior))emit('text_delta',{text:capped.slice(prior.length),truncated});
      else emit('text_snapshot',{text:answer,truncated});
    }
  }
  function tool(key,state){
    if(key===null)return;
    // IDs are held only for local deduplication; never exposed to clients.
    const prev=tools.get(key);
    if(prev===state||prev==='end')return;
    if(!prev&&tools.size>=1024){fault=true;return;}
    tools.set(key,state);emit('tool',{state});
  }
  function setTerminal(outcome,usage){
    if(terminal!==null){fault=true;return;}
    terminal=outcome;finalUsage=usageOf(provider,usage);
    if(finalUsage)emit('usage',{usage:{...finalUsage},scope:'vendor_terminal_snapshot'});
    progress(outcome==='success'?'provider_terminal_seen':'provider_failure_seen');
  }
  function onObject(ev){
    if(!plain(ev)){fault=true;return;}
    if(terminal!==null){
      // A second known one-shot turn or answer is a protocol violation.
      if((provider==='agy'&&['init','step_update','result'].includes(ev.event))||
        (provider==='codex'&&/^(?:turn\.|item\.)/.test(String(ev.type||'')))||
        (provider==='codebuddy'&&['assistant','stream_event','result'].includes(ev.type)))fault=true;
      return;
    }
    if(provider==='agy'){
      if(ev.event==='init')progress('provider_started');
      else if(ev.event==='step_update'&&plain(ev.step_update)){
        const s=ev.step_update;
        if(s.step_type==='agent_response'&&['ACTIVE','DONE'].includes(s.state)&&typeof s.text_delta==='string')setAnswer(s.text_delta,true);
        else if(s.step_type==='tool'&&Number.isSafeInteger(s.step_index)&&s.step_index>=0&&['ACTIVE','DONE'].includes(s.state))tool('a:'+s.step_index,s.state==='ACTIVE'?'start':'end');
      }else if(ev.event==='result'&&plain(ev.result)){
        const r=ev.result;
        if(r.status==='SUCCESS'&&typeof r.response==='string'&&r.response.trim()){
          setAnswer(r.response);finalItem=true;setTerminal('success',r.usage);
        }else setTerminal(r.status==='SUCCESS'?'unknown':'failure',r.usage);
      }
      return;
    }
    if(provider==='codex'){
      if(ev.type==='turn.started')progress('provider_started');
      else if(['item.started','item.updated','item.completed'].includes(ev.type)&&plain(ev.item)){
        const item=ev.item,id=ident(item.id);
        if(item.type==='agent_message'&&typeof item.text==='string'&&id!==null){
          if(item.phase==='commentary'){progress('public_update');return;}
          if(ev.type==='item.updated'||ev.type==='item.completed'){
            if(codexAnswerId!==id){codexAnswerId=id;finalItem=false;}
            setAnswer(item.text);
            if(ev.type==='item.completed'&&item.text.trim())finalItem=true;
          }
        }else if(CODEX_TOOLS.has(item.type)&&id!==null){
          if(ev.type==='item.started')tool('c:'+id,'start');
          if(ev.type==='item.completed')tool('c:'+id,'end');
        }
      }else if(ev.type==='turn.completed')setTerminal('success',ev.usage);
      else if(ev.type==='turn.failed')setTerminal('failure',null);
      else if(ev.type==='error')progress('provider_error_event');
      return;
    }
    if(ev.type==='system'&&ev.subtype==='init')progress('provider_started');
    if(ev.type==='stream_event'&&plain(ev.event)){
      // Candidate shape: only an explicitly typed public text block. Live
      // WorkBuddy version negotiation remains outside this module.
      const e=ev.event,i=e.index;
      if(Number.isSafeInteger(i)&&i>=0&&i<1024){
        if(e.type==='content_block_start'&&e.content_block?.type==='text'){
          partialTextBlocks.add(i);setAnswer(e.content_block.text,true);
        }else if(e.type==='content_block_delta'&&partialTextBlocks.has(i)&&e.delta?.type==='text_delta'){
          setAnswer(e.delta.text,true);
        }else if(e.type==='content_block_stop')partialTextBlocks.delete(i);
        else if(e.type==='content_block_start'&&e.content_block?.type==='tool_use'){
          const id=ident(e.content_block.id);if(id!==null)tool('w:'+id,'start');
        }
      }
    }else if(ev.type==='assistant'&&Array.isArray(ev.message?.content)){
      const blocks=ev.message.content;
      const texts=blocks.filter(b=>b?.type==='text'&&typeof b.text==='string').map(b=>b.text);
      if(texts.length)setAnswer(texts.join(''));
      for(const b of blocks)if(b?.type==='tool_use'&&ident(b.id)!==null)tool('w:'+b.id,'start');
      partialTextBlocks.clear();
    }else if(ev.type==='user'&&Array.isArray(ev.message?.content)){
      for(const b of ev.message.content)if(b?.type==='tool_result'&&ident(b.tool_use_id)!==null)tool('w:'+b.tool_use_id,'end');
    }else if(ev.type==='result'){
      if(ev.subtype==='success'&&ev.is_error===false&&typeof ev.result==='string'&&ev.result.trim()){
        setAnswer(ev.result);finalItem=true;setTerminal('success',ev.usage);
      }else setTerminal(ev.is_error===true||typeof ev.subtype==='string'&&ev.subtype!=='success'?'failure':'unknown',ev.usage);
    }
  }
  function line(text){
    if(!text.trim()||!text.trimStart().startsWith('{'))return;
    try{onObject(JSON.parse(text));}catch{fault=true;}
  }
  function ingest(s){
    // Keep the unfinished line bounded even if a producer never emits LF.
    let start=0;
    for(let i=0;i<s.length;i++)if(s.charCodeAt(i)===10){
      if(!discardLine){
        const part=s.slice(start,i);
        if(buffer.length+part.length>MAX_LINE)fault=true;
        else line(buffer+part);
      }
      buffer='';discardLine=false;start=i+1;
    }
    const tail=s.slice(start);
    if(!discardLine){
      if(buffer.length+tail.length>MAX_LINE){fault=true;discardLine=true;buffer='';}
      else buffer+=tail;
    }
  }
  return Object.freeze({
    feed(bytes){
      if(closed)return;
      if(!(bytes instanceof Uint8Array)||bytes.length>1024*1024){fault=true;return;}
      try{ingest(decoder.decode(bytes,{stream:true}));}catch{fault=true;buffer='';discardLine=true;}
    },
    finish({exitCode=null,spawnFailed=false,cancelRequested=false}={}){
      if(closed)return status;
      try{ingest(decoder.decode());}catch{fault=true;}
      if(!discardLine&&buffer.trim())line(buffer);
      buffer='';closed=true;
      // Cancellation here is a host observation, not a provider cancellation
      // receipt. Never claim success on process exit alone.
      status=cancelRequested?'cancelled_local':spawnFailed||exitCode!==0||terminal==='failure'?'failed':
        fault||terminal!=='success'||!finalItem?'unknown':'done';
      emit('terminal',{status,providerConfirmation:status==='done'?'success':'unconfirmed',truncated});
      return status;
    },
    snapshot(after=0){
      if(!Number.isSafeInteger(after)||after<0)throw Error('Invalid sequence');
      const reset=after>sequence||after<(events[0]?.seq??sequence+1)-1;
      return {provider,sequence,reset,answer,truncated,status,usage:finalUsage?{...finalUsage}:null,
        events:events.filter(e=>reset||e.seq>after).map(e=>structuredClone(e))};
    }
  });
}
