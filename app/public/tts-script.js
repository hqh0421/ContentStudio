/** Pure script handling shared by the browser and local TTS bridge. */
const TIMED = /^\s*(?:>\s*)?(?:\d+[.、]\s*)?`?\[(?:\d{1,2}:)?\d+(?:\.\d+)?\s*[-–]\s*(?:\d{1,2}:)?\d+(?:\.\d+)?\]`?\s*/;
const NUMBERED = /^\s*(?:>\s*)?\d+[.、]\s*/;
const BLOCKQUOTE = /^\s*>\s*/;
const SPOKEN_HEADING = /^\s*#{1,6}\s*(?:对轨)?(?:口播正文|口播台词|口播稿|口播脚本|配音正文|配音台词|旁白正文|旁白台词|voiceover|narration)/i;
const META_QUOTE = /^\s*>\s*(?:账号|日期|选题类型|钩子公式|闭环验证|个人号隔离|结构骨架|语感校准|更新日期|统一视频母版|配套|暂不分发)[：:]/;

export function speechSpans(source) {
  const text=String(source || '');
  const rows=[]; let cursor=0, section=-1, sectionLevel=0, fenced=false, hasNamedSection=false;
  for(const piece of text.match(/[^\n\r]*(?:\r\n|\n|\r|$)/g)||[]) {
    if(!piece) continue;
    const line=piece.replace(/(?:\r\n|\r|\n)$/,''); const lineStart=cursor; cursor+=piece.length;
    if(/^\s*```|^\s*~~~/.test(line)){fenced=!fenced;continue;}
    if(fenced)continue;
    const hm=/^\s*(#{1,6})\s/.exec(line);
    if(hm){
      const lvl=hm[1].length;
      if(SPOKEN_HEADING.test(line)){section=1;sectionLevel=lvl;hasNamedSection=true;}
      else if(section===1 && lvl>sectionLevel){/* keep subheadings like ### 【第 1 幕】 inside spoken section */}
      else {section=0;sectionLevel=lvl;}
      continue;
    }
    const trimmed=line.trim();
    if(!trimmed || /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed) || /^\|.*\|$/.test(trimmed) || /^\s*(?:[-*+]\s|<!--)/.test(line))continue;
    const isQuote=BLOCKQUOTE.test(line);
    if(isQuote && (section!==1 || META_QUOTE.test(line)))continue;
    const timed=TIMED.exec(line);
    const prefix=timed?.[0] || NUMBERED.exec(line)?.[0] || (isQuote ? BLOCKQUOTE.exec(line)[0] : /^\s*/.exec(line)[0]);
    const spoken=line.slice(prefix.length);
    if(!spoken.trim())continue;
    rows.push({lineStart,lineEnd:lineStart+line.length,start:lineStart+prefix.length,end:lineStart+line.length,line,text:spoken,timed:Boolean(timed),section});
  }
  // Explicit timed lines are authoritative: never read an untimed title,
  // telemetry, or production note as speech. If no times, prefer a named section.
  const named=rows.filter(r=>r.section===1);
  const candidates=hasNamedSection?named:rows;
  const timed=candidates.filter(r=>r.timed);
  if(timed.length)return timed;
  if(hasNamedSection)return named;
  const numbered=rows.filter(r=>NUMBERED.test(r.line));
  if(numbered.length)return numbered;
  // If the document has section headings but no known speech section, only
  // unsectioned material is safe. Plain pasted text remains intact.
  return rows.filter(r=>r.section===-1);
}
export const spokenLines = source => speechSpans(source).map(r=>r.line).join('\n');

export function applyEdits(text, edits) {
  let result=String(text);
  const sorted=[...edits].sort((a,b)=>b.start-a.start);let boundary=result.length;
  for(const e of sorted){
    if(!Number.isInteger(e.start)||!Number.isInteger(e.end)||e.start<0||e.end<=e.start||e.end>boundary||result.slice(e.start,e.end)!==e.before||typeof e.replacement!=='string'||!e.replacement.trim()||/[\r\n]/.test(e.replacement))throw new Error('稿件已变化或替换范围无效，请重新预检');
    result=result.slice(0,e.start)+e.replacement+result.slice(e.end);boundary=e.start;
  }
  return result;
}
export function mergeSpokenLines(original,edited) {
  const spans=speechSpans(original);
  const lines=String(edited).split(/\r?\n/).filter(l=>l.trim());
  if(spans.length!==lines.length)throw new Error('口播段落数量已变化，请在视频工程详情编辑完整稿件，避免覆盖非口播信息');
  let result=String(original);
  for(let i=spans.length-1;i>=0;i--){const span=spans[i];result=result.slice(0,span.lineStart)+lines[i]+result.slice(span.lineEnd);}
  return result;
}

const digits='零一二三四五六七八九';
function numberReading(s) {
  if(!/^\d{1,4}(?:\.\d+)?$/.test(s)||(/^0\d/.test(s)))return null;
  const [whole,frac]=s.split('.'); const v=Number(whole);let out='';
  if(v===0)out='零';
  else {
    const units=['','十','百','千']; let zero=false;
    for(let i=whole.length-1;i>=0;i--){
      const n=Number(whole[whole.length-1-i]);
      if(!n){if(out)zero=true;continue;}
      if(zero){out+='零';zero=false;}
      out+=n===1&&i===1&&!out?'十':digits[n]+units[i];
    }
  }
  if(frac!==undefined)out+='点'+[...frac].map(c=>digits[Number(c)]).join('');
  return out;
}
export function reviewSuggestion(finding, source) {
  const f={...finding, replacement:finding.replacement??'', safe:Boolean(finding.safe)};
  if(f.replacement)return f;
  const number=/^(\d+(?:\.\d+)?)\s*(%|倍|页|秒|分钟|小时|万|千|块|单|套|个|条|次)$/.exec(f.before);
  if(number){const spoken=numberReading(number[1]); if(spoken){f.replacement=number[2]==='%'?'百分之'+spoken:spoken+number[2];f.safe=true;}return f;}
  const fullWord=(word,replacement)=>{if(source.slice(f.start,f.start+word.length)===word){f.before=word;f.end=f.start+word.length;f.replacement=replacement;return true;}return false;};
  if(f.before==='得')f.replacement='要';
  if(f.before==='落')fullWord('落出来','做出来')||fullWord('落进','放进');
  if(f.before==='重')for(const [a,b]of [['重买','重新买'],['重做','从头做'],['重写','重新写'],['重跑','再跑一次'],['重建','重新建立'],['重搭','从头搭'],['重来','再来一次'],['重装','重新安装']])if(fullWord(a,b))break;
  if(f.before==='调')fullWord('调用','触发')||fullWord('调取','提取');
  return f;
}
