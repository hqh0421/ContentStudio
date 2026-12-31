import { api } from './api.js';
import { toast } from './ui.js';
const local=()=>['localhost','127.0.0.1','[::1]'].includes(location.hostname);
export async function openExternalUrl(value){
  let u;
  try{u=new URL(value);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw Error();}
  catch{toast('网页链接无效','err');return;}
  if(!local()){window.open(u.href,'_blank','noopener');return;}
  try{const r=await api.post('/browser/open',{url:u.href});toast('已通过 '+r.browser+' 打开网页');}
  catch(err){toast(err.message,'err');}
}
export function bindExternalBrowserLinks(){
  // Direct user clicks on external links only. Local media/downloads and app navigation are unchanged.
  document.addEventListener('click',e=>{
    if(e.defaultPrevented||e.button!==0||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    const a=e.target?.closest?.('a[href][target="_blank"]');
    if(!a||a.hasAttribute('download'))return;
    let u;try{u=new URL(a.href);}catch{return;}
    if(!['http:','https:'].includes(u.protocol)||u.origin===location.origin)return;
    e.preventDefault();e.stopPropagation();void openExternalUrl(u.href);
  },true);
}
