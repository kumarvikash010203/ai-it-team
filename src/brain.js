// Local "brain": memory, rules, skills and saved chats. Everything is plain files on this computer.
//   Global (all projects):  <userData>/memory.json, <userData>/rules.md, <userData>/skills/*.md
//   Project (shareable):    <project>/.ai-it-team/memory.json, rules.md, chats/<role>.json
// Bundled starter skills live in <app>/skills/*.md; a user skill with the same file name overrides it.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SECRET = /(api[\s_-]?key|password|passwd|pass\s*word|secret|token|otp|pin\s*code|AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|-----BEGIN)/i;
const MAX_MEMORY = 200;

function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, data) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data, null, 2)); }
function readText(file) { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } }

function createBrain({ userDir, bundledSkillsDir }) {
  const projDir = (project) => path.join(project, '.ai-it-team');
  const memFile = (scope, project) => scope === 'project' ? path.join(projDir(project), 'memory.json') : path.join(userDir, 'memory.json');
  const rulesFile = (scope, project) => scope === 'project' ? path.join(projDir(project), 'rules.md') : path.join(userDir, 'rules.md');
  const userSkillsDir = path.join(userDir, 'skills');

  // ---- memory ----
  function listMemory(project) {
    const g = readJson(memFile('global'), []).map((m) => ({ ...m, scope: 'global' }));
    const p = project ? readJson(memFile('project', project), []).map((m) => ({ ...m, scope: 'project' })) : [];
    return [...g, ...p];
  }
  function addMemory(text, scope, project, source = 'user') {
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400);
    if (!text) throw new Error('Memory is empty.');
    if (SECRET.test(text)) throw new Error('Not saved: memory must not contain passwords, keys or other secrets.');
    if (scope === 'project' && !project) scope = 'global';
    const file = memFile(scope, project);
    const list = readJson(file, []);
    if (list.some((m) => m.text.toLowerCase() === text.toLowerCase())) return null;
    const item = { id: crypto.randomUUID(), text, source, at: new Date().toISOString() };
    list.push(item);
    writeJson(file, list.slice(-MAX_MEMORY));
    return { ...item, scope };
  }
  function deleteMemory(id, project) {
    for (const scope of ['global', 'project']) {
      if (scope === 'project' && !project) continue;
      const file = memFile(scope, project);
      const list = readJson(file, []);
      const next = list.filter((m) => m.id !== id);
      if (next.length !== list.length) { writeJson(file, next); return true; }
    }
    return false;
  }

  // ---- rules ----
  function getRules(project) {
    return { global: readText(rulesFile('global')), project: project ? readText(rulesFile('project', project)) : '' };
  }
  function setRules(scope, text, project) {
    if (scope === 'project' && !project) throw new Error('Choose a project folder first.');
    const file = rulesFile(scope, project);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(text || '').slice(0, 20000));
  }

  // ---- skills (Markdown with a small header) ----
  function parseSkill(file, origin) {
    const raw = readText(file);
    const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
    const meta = {};
    if (m) for (const line of m[1].split('\n')) { const i = line.indexOf(':'); if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
    const id = path.basename(file, '.md');
    return { id, name: meta.name || id, description: meta.description || '', body: (m ? m[2] : raw).trim(), origin, file };
  }
  function listSkills() {
    const map = new Map();
    for (const [dir, origin] of [[bundledSkillsDir, 'built-in'], [userSkillsDir, 'yours']]) {
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) map.set(f, parseSkill(path.join(dir, f), origin));
    }
    return [...map.values()];
  }
  function saveSkill({ name, description, body }) {
    name = String(name || '').trim(); body = String(body || '').trim();
    if (!name || !body) throw new Error('A skill needs a name and instructions.');
    if (SECRET.test(body)) throw new Error('Not saved: skills must not contain passwords or keys.');
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'skill';
    fs.mkdirSync(userSkillsDir, { recursive: true });
    const file = path.join(userSkillsDir, id + '.md');
    fs.writeFileSync(file, `---\nname: ${name.replace(/\n/g, ' ')}\ndescription: ${String(description || '').replace(/\n/g, ' ').slice(0, 300)}\n---\n${body}\n`);
    return parseSkill(file, 'yours');
  }
  function importSkill(srcFile) {
    const s = parseSkill(srcFile, 'yours');
    return saveSkill({ name: s.name, description: s.description, body: s.body });
  }
  function deleteSkill(id) {
    const file = path.join(userSkillsDir, path.basename(String(id)) + '.md');
    if (!fs.existsSync(file)) throw new Error('Only your own skills can be deleted (built-in skills stay).');
    fs.unlinkSync(file);
  }

  // ---- context sent to the model ----
  function promptContext(project) {
    const rules = getRules(project);
    const mem = listMemory(project);
    const skills = listSkills();
    let out = '';
    if (rules.global.trim() || rules.project.trim()) {
      out += '\n\nUSER RULES (always follow these):\n';
      if (rules.global.trim()) out += rules.global.trim().slice(0, 6000) + '\n';
      if (rules.project.trim()) out += '[This project]\n' + rules.project.trim().slice(0, 6000) + '\n';
    }
    if (mem.length) {
      out += '\n\nMEMORY (facts and preferences the user saved earlier; use when relevant):\n'
        + mem.slice(-120).map((m) => `- ${m.text}${m.scope === 'project' ? ' (this project)' : ''}`).join('\n');
    }
    if (skills.length) {
      out += '\n\nSKILLS available (to use one, put its id in "load_skills"; the app sends its full instructions next step):\n'
        + skills.map((s) => `- ${s.id}: ${s.name} — ${s.description}`).join('\n');
    }
    return out;
  }
  function skillText(ids) {
    const all = listSkills();
    return (ids || []).map((id) => {
      const s = all.find((x) => x.id === id || x.name === id);
      return s ? `--- SKILL ${s.id}: ${s.name} ---\n${s.body}` : `--- SKILL ${id} ---\n[not found]`;
    }).join('\n\n');
  }

  // ---- conversations: one file per chat in <project>/.ai-it-team/chats/<id>.json ----
  const chatsDir = (project) => path.join(projDir(project), 'chats');
  const safeId = (id) => String(id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  const titleFrom = (messages) => {
    const first = (messages || []).find((m) => m.role === 'user' && m.text);
    return first ? first.text.replace(/\s+/g, ' ').trim().slice(0, 60) : 'New chat';
  };
  function readChat(project, id) {
    const file = path.join(chatsDir(project), safeId(id) + '.json');
    const data = readJson(file, null);
    if (!data) return null;
    if (Array.isArray(data)) { // older format: one array per role -> convert in place
      const st = fs.statSync(file);
      const conv = { id: safeId(id), roleId: safeId(id), title: titleFrom(data), createdAt: st.birthtime.toISOString(), updatedAt: st.mtime.toISOString(), messages: data };
      if (!data.length) { fs.unlinkSync(file); return null; }
      writeJson(file, conv);
      return conv;
    }
    return data;
  }
  function listChats(project) {
    if (!project || !fs.existsSync(chatsDir(project))) return [];
    return fs.readdirSync(chatsDir(project)).filter((f) => f.endsWith('.json'))
      .map((f) => readChat(project, f.slice(0, -5))).filter(Boolean)
      .map(({ messages, ...meta }) => ({ ...meta, count: (messages || []).length }))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }
  function getChat(project, id) { return project ? readChat(project, id) : null; }
  function saveChat(project, conv) {
    if (!project || !conv?.id) return null;
    const id = safeId(conv.id);
    const old = readChat(project, id);
    const out = {
      id, roleId: String(conv.roleId || ''), title: conv.title || old?.title || titleFrom(conv.messages),
      createdAt: old?.createdAt || conv.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString(),
      messages: (conv.messages || []).slice(-300),
    };
    writeJson(path.join(chatsDir(project), id + '.json'), out);
    return { ...out, messages: undefined };
  }
  function renameChat(project, id, title) {
    const c = readChat(project, id); if (!c) throw new Error('Chat not found.');
    c.title = String(title || '').trim().slice(0, 80) || c.title;
    writeJson(path.join(chatsDir(project), safeId(id) + '.json'), c);
  }
  function deleteChat(project, id) {
    const file = path.join(chatsDir(project), safeId(id) + '.json');
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }

  // ---- recent project folders (for the sidebar) ----
  const recentFile = path.join(userDir, 'projects.json');
  function addRecentProject(project) {
    if (!project) return;
    const list = readJson(recentFile, []).filter((p) => p.path !== project);
    list.unshift({ path: project, at: new Date().toISOString() });
    writeJson(recentFile, list.slice(0, 30));
  }
  function recentProjects() { return readJson(recentFile, []).filter((p) => fs.existsSync(p.path)); }
  function isRecentProject(project) { return recentProjects().some((p) => p.path === project); }
  function removeRecentProject(project) { writeJson(recentFile, readJson(recentFile, []).filter((p) => p.path !== project)); }

  return { listMemory, addMemory, deleteMemory, getRules, setRules, listSkills, saveSkill, importSkill, deleteSkill,
    promptContext, skillText, listChats, getChat, saveChat, renameChat, deleteChat,
    addRecentProject, recentProjects, isRecentProject, removeRecentProject, userSkillsDir };
}

module.exports = { createBrain, SECRET };
