/**
 * Internal one-run orchestration candidate. No routes, real CLI factory, or
 * grant issuance. Dependencies are trusted host components, not web input.
 */
const unavailable=()=>Error('CLI chat run unavailable');
const pending=s=>s==='reserved'||s==='claimed';
const attempt=(fn)=>{try{return fn();}catch{return undefined;}};

export function createCliChatHostControllerCandidate({store,registry,authorize,spawnChild,requestStop}={}){
  if(!store||!registry||typeof authorize!=='function'||typeof spawnChild!=='function'||
    typeof requestStop!=='function')throw Error('Trusted host dependencies required');
  function allowed(authority,scope,operation){return attempt(()=>authorize({authority,scope,operation}))===true;}
  return Object.freeze({
    start({authority,scope,request}){
      // Copy exact trusted scope so a caller cannot mutate it during a callback.
      const ownerScope=Object.freeze({accountId:scope?.accountId,conversationId:scope?.conversationId,generation:scope?.generation});
      if(!allowed(authority,ownerScope,'start'))throw unavailable();
      const runRequest=Object.freeze({jobId:request?.jobId,provider:request?.provider,prompt:request?.prompt,
        title:request?.title??'',workspace:request?.workspace??''});
      const binding=Object.freeze({...ownerScope,...store.reserve(ownerScope,runRequest)});
      const publicScope=Object.freeze({conversationId:String(binding.conversationId),generation:binding.generation});
      let owner,registration,query,child,childEnded=false,closeHandled=false,revoked=false,stopRequested=false;
      const snapshot=after=>registry.snapshot(owner,registration.reader,{...query,after});
      const permitted=operation=>!revoked&&allowed(authority,binding,operation);
      function stopExact(){
        if(child&&!childEnded&&!stopRequested){
          stopRequested=true;
          attempt(()=>requestStop(child));
        }
      }
      function interrupt(){
        // Even if the database is unavailable, its prior durable claim is
        // never cleared/retried. Do not report terminal success from memory.
        attempt(()=>store.markInterrupted(binding));
        if(owner)attempt(()=>registry.revoke(owner));
        stopExact();
      }
      function invalidate(){
        revoked=true;
        interrupt();
      }
      function ensureAllowed(operation){
        if(!permitted(operation)){invalidate();throw unavailable();}
      }
      function observeTerminal(confirmedClosed=true){
        if(confirmedClosed)childEnded=true;
        if(closeHandled)return;
        closeHandled=true;
        if(!confirmedClosed){interrupt();return;}
        if(!permitted('finish')){invalidate();return;}
        try{
          const current=store.status(binding);
          if(!pending(current.status))return;
          const observed=snapshot(0),terminal=observed.events.at(-1);
          if(terminal?.kind!=='terminal'||terminal.status!==observed.status){interrupt();return;}
          store.finish(binding,{status:observed.status,answer:observed.answer,providerConfirmation:terminal.providerConfirmation});
        }catch{
          // Never retry a success write after an error/uncertain commit.
          // A later reconciliation may record unknown only.
          interrupt();
        }
      }
      try{
        owner=registry.openOwner(publicScope);
        registration=registry.register(owner,{...publicScope,jobId:binding.jobId,messageId:String(binding.messageId),provider:runRequest.provider});
        query=Object.freeze({...publicScope,jobId:binding.jobId,messageId:String(binding.messageId),epoch:registration.epoch});
        ensureAllowed('claim');
        const claim=store.claim(binding);
        if(claim.dispatch!==true)throw unavailable();
        ensureAllowed('spawn');
        // No external work happens here until claim succeeds. The injected
        // fixture factory may throw after dispatch, so uncertainty is fenced.
        child=spawnChild(runRequest,binding);
        if(!child||typeof child.once!=='function'||typeof child.on!=='function')throw unavailable();
        // Prevent unhandled error if attachment fails; never publish raw error.
        child.on('error',()=>{});
        registry.attachChild(registration.writer,child);
        child.stderr?.resume();
        child.once('error',()=>observeTerminal(!Number.isInteger(child.pid)||child.pid<=0));
        child.once('close',()=>observeTerminal(true));
      }catch{
        invalidate();
        throw unavailable();
      }
      function read(after=0){
        if(!Number.isSafeInteger(after)||after<0)throw unavailable();
        ensureAllowed('read');
        let durable,observed;
        try{durable=store.status(binding);observed=snapshot(after);}
        catch{invalidate();throw unavailable();}
        if(pending(durable.status)&&observed.status==='running')return {...observed,durableStatus:durable.status};
        if(!pending(durable.status)&&durable.status===observed.status)return {...observed,durableStatus:durable.status};
        // If there is no matching durable acknowledgment, never send a
        // success terminal/answer or a replayable operation to the UI.
        return {epoch:observed.epoch,sequence:observed.sequence,reset:true,answer:'',truncated:false,
          status:pending(durable.status)?'unknown':durable.status,durableStatus:durable.status,usage:null,events:[]};
      }
      return Object.freeze({
        // This handle stays in the host; only read() projection may be mapped
        // into a later authenticated endpoint after a separate data-policy review.
        binding,
        read,
        cancel(){
          ensureAllowed('cancel');
          let result;
          try{result=store.cancelLocal(binding);}
          catch{invalidate();throw unavailable();}
          if(result.status==='cancelled_local'){
            attempt(()=>registry.cancelLocal(registration.writer));
            stopExact();
          }
          return {status:result.status,providerConfirmation:result.status==='done'?'success':'unconfirmed'};
        },
        revoke(){invalidate();},
        // Called on a host timer or authorized lifecycle change; no auto-spawn.
        check(){try{read();return true;}catch{return false;}},
      });
    }
  });
}
