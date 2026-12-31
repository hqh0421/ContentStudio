// Explicit, per-provider model selections. No authentication, model discovery or inference.
export const CLI_EFFORTS = Object.freeze({
  agy: ['none','low','medium','high','xhigh','max'],
  codex: ['minimal','low','medium','high','xhigh'],
  codebuddy: ['minimal','low','medium','high','xhigh','max']
});
export const CLI_MODELS_KEY = 'runner.cli_model_profiles';
// Bundled help from the pinned official CodeBuddy 2.192.0 CLI, reviewed without
// account credentials. These IDs are vendor-declared, NOT account entitlement.
export function vendorDeclaredModels(provider,version) {
  if(provider!=='codebuddy'||version!=='2.192.0') return [];
  return ['default-model','fast-model','balanced-model','primary-model','deep-model','hy4','hy3','deepseek-v4.1-flash','gpt-6-astra','gpt-5.6-sol','gpt-5.6-terra','gpt-5.6-luna','gpt-5.5','gpt-5.4','gemini-3.5-flash','glm-5.3-flash','glm-5.3','glm-5.2','kimi-k3','kimi-k2.6','kimi-k2.8-preview'];
}
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
export function validateCliArgs(provider, model='', effort='') {
  if (!Object.hasOwn(CLI_EFFORTS,provider)) throw Error('Unsupported CLI provider');
  if (typeof model !== 'string' || (model && !MODEL_ID.test(model))) throw Error('Invalid CLI model ID');
  if (typeof effort !== 'string' || (effort && (!model || !CLI_EFFORTS[provider].includes(effort)))) throw Error('Invalid CLI reasoning effort for model');
  return {model,effort};
}
export function normalizeCliProfiles(input) {
  const x=typeof input==='string'?JSON.parse(input):input;
  if (!x || typeof x!=='object' || Array.isArray(x)) throw Error('Invalid CLI model profiles');
  if (Object.keys(x).some(k=>!Object.hasOwn(CLI_EFFORTS,k))) throw Error('Invalid CLI provider');
  const result={};
  for(const provider of Object.keys(CLI_EFFORTS)) {
    const v=x[provider]??{};
    if(!v || typeof v!=='object' || Array.isArray(v)) throw Error('Invalid CLI profile');
    const rows=v.catalog??[];
    if(!Array.isArray(rows)||rows.length>100) throw Error('Invalid CLI catalog');
    const seen=new Set();
    const catalog=rows.map(row=>{
      if(!row||typeof row!=='object'||!row.id||seen.has(row.id)||!Array.isArray(row.efforts)||row.efforts.length>6) throw Error('Invalid or duplicate model ID');
      validateCliArgs(provider,row.id);
      for(const effort of row.efforts){if(!effort)throw Error('Invalid effort');validateCliArgs(provider,row.id,effort);}
      seen.add(row.id);
      return {id:row.id,efforts:[...new Set(row.efforts)]};
    });
    const {model,effort}=validateCliArgs(provider,v.model??'',v.effort??'');
    const selected=catalog.find(row=>row.id===model);
    if(model&&!selected||effort&&!selected?.efforts.includes(effort)) throw Error('CLI selection is not registered for this provider and model');
    result[provider]={catalog,model,effort};
  }
  return result;
}
export function readCliProfiles(raw) {
  if (!raw) return normalizeCliProfiles({});
  try{return normalizeCliProfiles(raw);}catch{return normalizeCliProfiles({});}
}
export function cliModelArgs(provider, model='', effort='') {
  validateCliArgs(provider,model,effort);
  const args=model?['--model',model]:[];
  if(effort) args.push(...(provider==='codex'?['-c','model_reasoning_effort='+JSON.stringify(effort)]:['--effort',effort]));
  return args;
}
