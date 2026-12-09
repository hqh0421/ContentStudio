/**
 * 转写稿后处理与脚本拆解卡（C1-② 0.4.29）。
 *
 * 确定性的事用代码做，判断性的事交给模型（module-plan §1.3）：
 * - parseWhisperJson：whisper-cli -oj 的 JSON 解析（纯代码）；
 * - cleanTranscript：GLM 修同音字错字 + 繁转简，不改写不增删（口播抽检结论：
 *   small 档同音字错集中，平台内一步便宜纠错即可，不必上 medium 模型）；
 * - generateTeardownCard：按转写稿写脚本拆解卡（钩子/骨架/金句/标题公式/借鉴与换壳），
 *   分类沿用 docs/research/motion-teardown 的钩子与骨架口径，不另造一套。
 */
import { chat } from './llm.js';
import { log } from './logger.js';

/** whisper-cli `-oj` 输出 → [{start,end,text}]（offsets 为毫秒）；解析失败返回 null。 */
export function parseWhisperJson(jsonText) {
  let j;
  try { j = JSON.parse(jsonText); } catch { return null; }
  const rows = j.transcription;
  if (!Array.isArray(rows) || !rows.length) return null;
  const segs = [];
  for (const r of rows) {
    const from = Number(r?.offsets?.from);
    const to = Number(r?.offsets?.to);
    const text = String(r?.text || '').trim();
    if (!Number.isFinite(from) || !text) continue;
    segs.push({
      start: +(from / 1000).toFixed(2),
      end: +(Number.isFinite(to) ? to / 1000 : from / 1000 + 2).toFixed(2),
      text
    });
  }
  return segs.length ? segs : null;
}

const CLEAN_SYSTEM = `你是中文口播转写稿的校对员。whisper 转写输出存在两类固定问题：同音字错字（如「庶民→数名」「诗骨→尸骨」「罪行法定→罪刑法定」）和句尾繁体字。你的任务：
1. 繁体字统一转为简体；
2. 依据上下文修正明显的同音字错别字；
3. 删掉与内容无关的转写幻觉（重复整行、突兀插入的无关英文句）；
4. 不改写句式、不增删内容、不调整语序、不合并分段，逐段保持原样。
只输出校对后的全文纯文本，不要任何解释、标题或标记。`;

/** GLM 纠错 + 繁转简。输入原始全文，返回干净文本；模型未配置或调用失败时抛错，由路由如实回 5xx。 */
export async function cleanTranscript(rawText) {
  const r = await chat({
    messages: [
      { role: 'system', content: CLEAN_SYSTEM },
      { role: 'user', content: rawText }
    ],
    temperature: 0.1
  });
  const out = String(r.message?.content || '').trim();
  if (!out) throw new Error('纠错返回为空');
  log.info('transcript cleaned', { raw_chars: rawText.length, clean_chars: out.length });
  return out;
}

const CARD_SYSTEM = `你是短视频脚本拆解专家。给你一条口播视频的元数据与带时间戳的转写稿，输出一张「脚本拆解卡」，供创作者模仿结构与手法后换壳复用。
严格输出 JSON（不要 markdown 代码块、不要解释），结构如下：
{
  "summary": "一句话概括这条视频讲了什么",
  "hook": { "type": "钩子类型，从这些口径里选：反常识/悬念/数字/提问/冲突/身份代入/热点借势/结果前置/故事开场/直接指令/其他", "seconds": 开头钩子持续的秒数(数字), "quote": "开头钩子的原句摘录" },
  "structure": [ { "role": "段落角色（开场/铺垫/论证/转折/案例/收尾等）", "seconds": "0-45 这一段的时间区间", "task": "这一段在做什么、承担什么功能" } ],
  "signature_phrases": ["金句或可复用的句式，2-4 条，摘原文"],
  "title_formula": "这条视频的标题公式（用 <主题> <数字> 等占位符描述套路）",
  "ending": "结尾引导方式（关注引导/总结升华/留问题/号召动作等，摘原文要点）",
  "borrow": ["可借鉴的 3 点，具体到手法"],
  "re_shell": ["换壳时必须替换的 3 点（题材、案例、数据等），具体说明"]
}
要求：structure 覆盖全片不要遗漏；borrow/re_shell 各恰好 3 条；全部依据转写稿原文，不要编造转写稿里没有的内容。`;

function extractJson(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('模型没有返回 JSON');
  return JSON.parse(t.slice(start, end + 1));
}

/** 由转写稿生成拆解卡（draft，等确认）。失败抛错，路由如实回报。 */
export async function generateTeardownCard({ title, uploader, durationSec, transcript }) {
  const meta = `标题：${title || '未知'}\n作者：${uploader || '未知'}\n时长：${Math.round(durationSec || 0)} 秒`;
  const r = await chat({
    messages: [
      { role: 'system', content: CARD_SYSTEM },
      { role: 'user', content: `${meta}\n\n转写稿（分段带时间戳）：\n${transcript}` }
    ],
    temperature: 0.3,
    maxTokens: 2400
  });
  const card = extractJson(r.message?.content);
  // 最小结构校验：五类字段齐才算产出，缺了如实报错而不是落半张卡
  for (const k of ['summary', 'hook', 'structure', 'borrow', 're_shell']) {
    if (!card[k]) throw new Error(`拆解卡缺少 ${k} 字段，模型输出不完整`);
  }
  log.info('teardown card generated', {
    structure_rows: Array.isArray(card.structure) ? card.structure.length : 0,
    tokens: r.usage || {}
  });
  return { card, model: undefined, usage: r.usage || {} };
}
