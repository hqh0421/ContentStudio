import { esc } from './format.js';
export function modelOptions(profile={}) {
  return '<option value="">Auto / CLI 默认</option>'+ (profile.catalog||[]).map(m=>'<option value="'+esc(m.id)+'" '+(profile.model===m.id?'selected':'')+'>'+esc(m.id)+'</option>').join('');
}
export function effortOptions(profile={}) {
  const row=(profile.catalog||[]).find(m=>m.id===profile.model);
  return '<option value="">Auto / 默认强度</option>'+ (row?.efforts||[]).map(e=>'<option value="'+esc(e)+'" '+(profile.effort===e?'selected':'')+'>'+esc(e)+'</option>').join('');
}
export function parseCatalog(text, allowed) {
  const seen=new Set();
  return text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean).map(line=>{
    const parts=line.split('|').map(s=>s.trim());
    const id=parts[0],efforts=parts[1]?parts[1].split(',').map(x=>x.trim()):[];
    if(parts.length>2||! /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(id)||seen.has(id)||efforts.some(e=>!allowed.includes(e))) throw Error('模型目录格式有误：'+line);
    seen.add(id);return {id,efforts:[...new Set(efforts)]};
  });
}
