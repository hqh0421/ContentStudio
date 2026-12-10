import fs from 'node:fs';
import path from 'node:path';

const SKILL_DIR = path.join(process.cwd(), 'config', 'skills');
// 用户导入的技能目录（共享卷，重建镜像不丢）：丢 .md 进 app/data/skills/ 即被识别，可覆盖同名内置技能
const USER_SKILL_DIR = path.join(process.env.DATA_DIR || path.join(process.cwd(), 'data'), 'skills');
const cache = new Map();

function parseFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: raw };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return { meta, body: raw.slice(m[0].length) };
}

/** 按 `## ` 切分为小节，保留原顺序 */
function splitSections(body) {
  const sections = [];
  let current = { title: '', content: [] };
  for (const line of body.split(/\r?\n/)) {
    if (/^##\s+/.test(line)) {
      if (current.title || current.content.length) sections.push(current);
      current = { title: line.replace(/^##\s+/, '').trim(), content: [] };
    } else {
      current.content.push(line);
    }
  }
  if (current.title || current.content.length) sections.push(current);
  return sections.map(s => ({ title: s.title, content: s.content.join('\n').trim() }));
}

export function loadSkill(skillId) {
  if (cache.has(skillId)) return cache.get(skillId);
  const candidates = [path.join(USER_SKILL_DIR, `${skillId}.md`), path.join(SKILL_DIR, `${skillId}.md`)];
  const file = candidates.find((f) => fs.existsSync(f));
  if (!file) return null;
  const raw = fs.readFileSync(file, 'utf8');
  const { meta, body } = parseFrontmatter(raw);
  const skill = {
    id: skillId,
    name: meta.name || skillId,
    description: meta.description || '',
    body,
    sections: splitSections(body),
    path: file,
    source: file.startsWith(USER_SKILL_DIR) ? 'user' : 'built-in'
  };
  cache.set(skillId, skill);
  return skill;
}

/** 重新扫描技能目录（导入新 .md 后调用；不改白名单——接线仍走 agents.json） */
export function rescanSkills() { cache.clear(); return listSkills(); }

/**
 * 按小节标题前缀取内容；filters 为空则返回全文。
 * 这样同一份 SKILL.md 既能整篇注入，也能只取某个阶段，控制 token 成本。
 */
export function buildSkillText(skillId, filters = []) {
  const skill = loadSkill(skillId);
  if (!skill) return '';
  if (!filters.length) return skill.body;
  const picked = skill.sections.filter(s => filters.some(f => s.title.startsWith(f)));
  if (!picked.length) return skill.body;
  return picked.map(s => `## ${s.title}\n\n${s.content}`).join('\n\n');
}

export function listSkills() {
  const out = [];
  const seen = new Set();
  for (const [dir, source] of [[USER_SKILL_DIR, 'user'], [SKILL_DIR, 'built-in']]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.md'))) {
      const id = f.replace(/\.md$/, '');
      if (seen.has(id)) continue;
      seen.add(id);
      const s = loadSkill(id);
      if (s) out.push({ id: s.id, name: s.name, description: s.description, chars: s.body.length, source });
    }
  }
  return out;
}
