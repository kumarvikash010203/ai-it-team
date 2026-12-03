// AI IT Team — Electron main process.
// The Gemini API key lives only here: encrypted with the OS keystore (safeStorage:
// macOS Keychain / Windows DPAPI) and sent only to Google's Gemini API host.
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const gemini = require('./gemini');
const agent = require('./agent');
const { createBrain } = require('./brain');
const versions = require('./versions');
const exporter = require('./exporter');
let brain; // created when the app is ready (needs userData path)

const SETTINGS_FILE = () => process.env.AIIT_SETTINGS_FILE || path.join(app.getPath('userData'), 'settings.json');
const USER_ROLES_DIR = () => path.join(app.getPath('userData'), 'roles');
const BUNDLED_ROLES_DIR = path.join(__dirname, '..', 'roles');
const AI_STUDIO_URL = 'https://aistudio.google.com/apikey';

const DEFAULTS = { textModel: 'gemini-3-flash-preview', imageModel: 'gemini-3.1-flash-image', imagesEnabled: false, projectDir: '' };
// Tried in order when the chosen model is busy or out of quota (these were working on the free tier in Dec 2026).
const FALLBACK_MODELS = ['gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.5-flash-lite'];
const MAX_AGENT_STEPS = 8;
// Older defaults that Google has retired for new users; moved to the current defaults on load.
const RETIRED = { 'gemini-2.5-flash': 'textModel', 'gemini-2.5-flash-image': 'imageModel' };

let win;
const allowedAttachments = new Set(); // only files the user picked or dropped can be attached

// ---------- settings ----------
function readSettings() {
  let s;
  try { s = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE(), 'utf8')) }; }
  catch { return { ...DEFAULTS }; }
  if (process.env.AIIT_PROJECT_OVERRIDE) s.projectDir = process.env.AIIT_PROJECT_OVERRIDE;
  if (process.env.AIIT_ORG_JSON) s.org = JSON.parse(process.env.AIIT_ORG_JSON); // developer live tests only
  for (const field of ['textModel', 'imageModel']) {
    if (RETIRED[s[field]] === field) s[field] = DEFAULTS[field];
  }
  return s;
}
function writeSettings(s) {
  fs.mkdirSync(path.dirname(SETTINGS_FILE()), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(s, null, 2), { mode: 0o600 });
}
async function getApiKey() {
  const s = readSettings();
  if (!s.encryptedKey) return null;
  try {
    const r = await safeStorage.decryptStringAsync(Buffer.from(s.encryptedKey, 'base64'));
    return typeof r === 'string' ? r : r.result;
  } catch { return null; }
}
// Does not touch the OS keystore, so the window never waits on a Keychain prompt at startup.
function publicSettings() {
  const s = readSettings();
  return {
    hasKey: !!s.encryptedKey,
    textModel: s.textModel, imageModel: s.imageModel, imagesEnabled: !!s.imagesEnabled, projectDir: s.projectDir,
    org: s.org || {},
    letterhead: { enabled: !!s.letterhead?.enabled, footer: s.letterhead?.footer || '', imageName: s.letterhead?.imagePath && fs.existsSync(s.letterhead.imagePath) ? path.basename(s.letterhead.imagePath) : '' },
  };
}

// ---------- roles ----------
function loadRoles() {
  const roles = new Map();
  for (const dir of [BUNDLED_ROLES_DIR, USER_ROLES_DIR()]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      try {
        const r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (r.id && r.name && r.systemPrompt) roles.set(r.id, r); // user roles override bundled ones
      } catch (e) { console.warn('Bad role file', f, e.message); }
    }
  }
  return [...roles.values()].sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.name.localeCompare(b.name));
}

// ---------- file safety ----------
// Resolve a model-supplied relative path inside the project folder; refuse anything that escapes it.
function safeJoin(root, rel) {
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!clean || clean.split('/').some((p) => p === '..')) throw new Error(`Unsafe path: ${rel}`);
  const full = path.resolve(root, clean);
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`Unsafe path: ${rel}`);
  return full;
}
function insideProject(p) {
  const root = readSettings().projectDir;
  if (!root) return false;
  const full = path.resolve(p);
  return full === root || full.startsWith(root + path.sep);
}
function uniquePath(p) {
  if (!fs.existsSync(p)) return p;
  const { dir, name, ext } = path.parse(p);
  for (let i = 2; ; i++) {
    const c = path.join(dir, `${name}-${i}${ext}`);
    if (!fs.existsSync(c)) return c;
  }
}

// SVG -> PDF using a hidden, sandboxed window (CorelDRAW imports both).
async function svgToPdf(svgPath) {
  const svg = fs.readFileSync(svgPath, 'utf8');
  const mm = (v) => {
    const m = /^([\d.]+)\s*(mm|cm|in|px)?$/.exec(String(v || '').trim());
    if (!m) return null;
    const n = parseFloat(m[1]);
    return { mm: n, cm: n * 10, in: n * 25.4, px: n * 25.4 / 96 }[m[2] || 'px'];
  };
  const attr = (name) => (new RegExp(`<svg[^>]*\\s${name}="([^"]+)"`, 'i').exec(svg) || [])[1];
  let wmm = mm(attr('width')), hmm = mm(attr('height'));
  if (!wmm || !hmm) {
    const vb = (attr('viewBox') || '').split(/[\s,]+/).map(Number);
    wmm = vb[2] ? vb[2] * 25.4 / 96 : 210; hmm = vb[3] ? vb[3] * 25.4 / 96 : 297;
  }
  const html = `<!doctype html><html><head><style>@page{size:${wmm}mm ${hmm}mm;margin:0}html,body{margin:0;padding:0}
svg{display:block;width:${wmm}mm;height:${hmm}mm}</style></head><body>${svg.replace(/<\?xml[^>]*>/, '')}</body></html>`;
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await loadHtmlForPrint(w, html);
    const pdf = await w.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { marginType: 'none' } });
    const out = svgPath.replace(/\.svg$/i, '.pdf');
    fs.writeFileSync(out, pdf);
    return out;
  } finally { w.destroy(); }
}

// Organisation profile -> text for the model. Empty profile -> roles use placeholders.
function orgContext(org) {
  const o = org || {};
  const lines = [['Name', o.name], ['Type', o.type], ['Country', o.country], ['Address', o.address], ['Website', o.website], ['Phone', o.phone], ['Email', o.email], ['Other details', o.about]]
    .filter(([, v]) => v && String(v).trim()).map(([k, v]) => `${k}: ${v}`);
  return lines.length
    ? `\n\nORGANISATION (the user's own organisation; use these exact details, do not change them):\n${lines.join('\n')}`
    : '\n\nORGANISATION: not set. Use placeholders such as [Organisation Name], [Address], [Website] for the organisation\'s own details.';
}

// ---------- Word / PDF export ----------
// Large pages (e.g. with a letterhead image) are too big for a data: URL, so render from a temp file.
async function loadHtmlForPrint(w, html) {
  const tmp = path.join(app.getPath('temp'), `aiit-print-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.html`);
  fs.writeFileSync(tmp, html);
  try { await w.loadFile(tmp); } finally { fs.unlink(tmp, () => {}); }
}
async function printPdf(html, footerHtml) {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await loadHtmlForPrint(w, html);
    return await w.webContents.printToPDF({
      printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="font-size:8px;width:100%;text-align:center;color:#666;font-family:Arial">${footerHtml || ''}Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`,
    });
  } finally { w.destroy(); }
}
function letterheadFor() {
  const lh = readSettings().letterhead;
  if (!lh?.enabled) return null;
  const out = { footer: lh.footer || '' };
  if (lh.imagePath && fs.existsSync(lh.imagePath)) {
    out.imagePath = lh.imagePath;
    out.imageSize = nativeImage.createFromPath(lh.imagePath).getSize();
  }
  return out;
}
function exportDoc(mdPath, kind) { return exporter.exportMarkdown(mdPath, kind, { letterhead: letterheadFor(), printPdf }); }

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle('settings:get', () => publicSettings());

  ipcMain.handle('settings:setKey', async (_e, key) => {
    key = String(key || '').trim();
    if (key.length < 20 || /\s/.test(key)) throw new Error('This does not look like a valid API key. Copy the full key from AI Studio.');
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('OS secure storage is not available; the key was not saved.');
    await gemini.listModels(key); // verify with Google before saving
    const s = readSettings();
    s.encryptedKey = (await safeStorage.encryptStringAsync(key)).toString('base64');
    writeSettings(s);
    return publicSettings();
  });

  ipcMain.handle('settings:clearKey', () => {
    const s = readSettings(); delete s.encryptedKey; writeSettings(s); return publicSettings();
  });

  ipcMain.handle('settings:setModels', (_e, { textModel, imageModel, imagesEnabled }) => {
    const s = readSettings();
    if (textModel) s.textModel = String(textModel);
    if (imageModel) s.imageModel = String(imageModel);
    if (typeof imagesEnabled === 'boolean') s.imagesEnabled = imagesEnabled;
    writeSettings(s); return publicSettings();
  });

  const ORG_FIELDS = ['name', 'type', 'country', 'website', 'phone', 'email', 'address', 'about'];
  ipcMain.handle('settings:setOrg', (_e, org) => {
    const s = readSettings();
    s.org = Object.fromEntries(ORG_FIELDS.map((k) => [k, String(org?.[k] || '').trim().slice(0, k === 'about' ? 1000 : 200)]));
    writeSettings(s); return publicSettings();
  });

  ipcMain.handle('settings:listModels', async () => {
    const key = await getApiKey();
    if (!key) throw new Error('Save your API key in Settings first.');
    return gemini.listModels(key);
  });

  ipcMain.handle('models:ping', async (_e, model) => {
    const key = await getApiKey();
    if (!key) throw new Error('Save your API key in Settings first.');
    return gemini.ping(key, String(model));
  });

  ipcMain.handle('project:choose', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Choose a project folder (files from the roles are saved here)',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (r.canceled || !r.filePaths[0]) return publicSettings();
    const s = readSettings(); s.projectDir = path.resolve(r.filePaths[0]); writeSettings(s);
    brain.addRecentProject(s.projectDir);
    return publicSettings();
  });

  ipcMain.handle('roles:list', () => loadRoles().map(({ systemPrompt, ...r }) => r));
  ipcMain.handle('roles:openFolder', () => {
    fs.mkdirSync(USER_ROLES_DIR(), { recursive: true });
    return shell.openPath(USER_ROLES_DIR());
  });

  ipcMain.handle('file:open', (_e, p) => {
    if (!insideProject(p)) throw new Error('Only files inside the project folder can be opened.');
    return shell.openPath(p);
  });
  ipcMain.handle('file:reveal', (_e, p) => {
    if (!insideProject(p)) throw new Error('Only files inside the project folder.');
    shell.showItemInFolder(p);
  });
  ipcMain.handle('file:preview', (_e, p) => {
    if (!insideProject(p) || !/\.html?$/i.test(p)) throw new Error('Preview works only for HTML files in the project folder.');
    const w = new BrowserWindow({ width: 1200, height: 800, title: 'Preview — ' + path.basename(p),
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    w.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
    w.loadFile(p);
  });
  ipcMain.handle('link:aiStudio', () => shell.openExternal(AI_STUDIO_URL));

  // ---- attachments: only files the user picked or dropped can be read ----
  const describe = (p) => { const st = fs.statSync(p); return { path: p, name: path.basename(p), size: st.size }; };
  ipcMain.handle('attach:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Attach files', properties: ['openFile', 'multiSelections'] });
    if (r.canceled) return [];
    return r.filePaths.map((p) => { allowedAttachments.add(path.resolve(p)); return describe(p); });
  });
  ipcMain.handle('attach:register', (_e, paths) => (paths || []).filter((p) => {
    try { return fs.statSync(p).isFile(); } catch { return false; }
  }).map((p) => { allowedAttachments.add(path.resolve(p)); return describe(p); }));

  // ---- command approvals (answered from the chat UI) ----
  const approvals = new Map();
  let approvalSeq = 0;
  ipcMain.handle('agent:approval', (_e, { id, allow }) => { approvals.get(id)?.(!!allow); approvals.delete(id); });
  const askApproval = (sender, info) => new Promise((resolve) => {
    const id = ++approvalSeq;
    approvals.set(id, resolve);
    sender.send('agent:approve', { id, ...info });
  });

  // ---- brain: memory, rules, skills, saved chats ----
  const proj = () => readSettings().projectDir || '';
  ipcMain.handle('brain:get', () => ({ memory: brain.listMemory(proj()), rules: brain.getRules(proj()), skills: brain.listSkills().map(({ file, ...x }) => x), project: proj() }));
  ipcMain.handle('brain:addMemory', (_e, { text, scope }) => brain.addMemory(text, scope, proj(), 'user'));
  ipcMain.handle('brain:deleteMemory', (_e, id) => brain.deleteMemory(id, proj()));
  ipcMain.handle('brain:setRules', (_e, { scope, text }) => brain.setRules(scope, text, proj()));
  ipcMain.handle('brain:saveSkill', (_e, skill) => { const { file, ...x } = brain.saveSkill(skill); return x; });
  ipcMain.handle('brain:deleteSkill', (_e, id) => brain.deleteSkill(id));
  ipcMain.handle('brain:importSkill', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Import skill (.md)', properties: ['openFile'], filters: [{ name: 'Markdown', extensions: ['md', 'txt'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const { file, ...x } = brain.importSkill(r.filePaths[0]); return x;
  });
  ipcMain.handle('brain:openSkillsFolder', () => { fs.mkdirSync(brain.userSkillsDir, { recursive: true }); return shell.openPath(brain.userSkillsDir); });
  // ---- chat history (Claude-style sidebar) ----
  const checkProject = (p) => { if (!p || !brain.isRecentProject(p)) throw new Error('Unknown project folder.'); return p; };
  ipcMain.handle('chats:sidebar', () => {
    const current = proj();
    if (current) brain.addRecentProject(current);
    const list = brain.recentProjects();
    const ordered = [...list.filter((p) => p.path === current), ...list.filter((p) => p.path !== current)].slice(0, 12);
    return ordered.map((p) => ({ path: p.path, name: path.basename(p.path), current: p.path === current, chats: brain.listChats(p.path).slice(0, 50) }));
  });
  ipcMain.handle('chats:get', (_e, { project, id }) => brain.getChat(checkProject(project), id));
  ipcMain.handle('chats:save', (_e, conv) => brain.saveChat(checkProject(conv.project), conv));
  ipcMain.handle('chats:rename', (_e, { project, id, title }) => brain.renameChat(checkProject(project), id, title));
  ipcMain.handle('chats:delete', (_e, { project, id }) => brain.deleteChat(checkProject(project), id));
  ipcMain.handle('project:switch', (_e, project) => {
    checkProject(project);
    const s = readSettings(); s.projectDir = project; writeSettings(s); brain.addRecentProject(project);
    return publicSettings();
  });
  ipcMain.handle('project:forget', (_e, project) => { brain.removeRecentProject(project); });

  // ---- undo ----
  ipcMain.handle('changes:undo', (_e, { project, changeId }) => versions.undoChange(checkProject(project), changeId, (p) => shell.trashItem(p)));

  // ---- Word / PDF export ----
  ipcMain.handle('export:file', async (_e, { file, kind }) => {
    if (!insideProject(file) || !/\.(md|markdown|txt)$/i.test(file)) throw new Error('Only Markdown/text files in the project folder can be exported.');
    if (!['docx', 'pdf'].includes(kind)) throw new Error('Unknown format.');
    const s = readSettings();
    const cs = versions.createChangeSet(s.projectDir, `Export ${path.basename(file)} to ${kind}`);
    cs.before(file.replace(/\.(md|markdown|txt)$/i, '.' + kind));
    const out = await exportDoc(file, kind);
    cs.save();
    return { path: out, rel: path.relative(s.projectDir, out), kind };
  });
  ipcMain.handle('letterhead:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose letterhead header image', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }] });
    if (r.canceled || !r.filePaths[0]) return publicSettings();
    const ext = path.extname(r.filePaths[0]).toLowerCase();
    const dest = path.join(app.getPath('userData'), 'letterhead' + ext);
    for (const e2 of ['.png', '.jpg', '.jpeg']) { try { fs.unlinkSync(path.join(app.getPath('userData'), 'letterhead' + e2)); } catch {} }
    fs.copyFileSync(r.filePaths[0], dest);
    const s = readSettings(); s.letterhead = { ...(s.letterhead || {}), imagePath: dest, enabled: true }; writeSettings(s);
    return publicSettings();
  });
  ipcMain.handle('letterhead:set', (_e, { enabled, footer }) => {
    const s = readSettings(); s.letterhead = { ...(s.letterhead || {}) };
    if (typeof enabled === 'boolean') s.letterhead.enabled = enabled;
    if (typeof footer === 'string') s.letterhead.footer = footer.slice(0, 200);
    writeSettings(s); return publicSettings();
  });
  ipcMain.handle('letterhead:clear', () => {
    const s = readSettings();
    if (s.letterhead?.imagePath) { try { fs.unlinkSync(s.letterhead.imagePath); } catch {} }
    s.letterhead = { enabled: false, footer: s.letterhead?.footer || '' }; writeSettings(s); return publicSettings();
  });

  ipcMain.handle('chat:send', async (e, { roleId, history, message, attachments, requestId }) => {
    const key = await getApiKey();
    if (!key) throw new Error('No API key found. Add your Google AI Studio key in Settings.');
    const s = readSettings();
    if (!s.projectDir) throw new Error('Choose a project folder first — files are saved there.');
    const role = loadRoles().find((r) => r.id === roleId);
    if (!role) throw new Error('Role not found: ' + roleId);
    const progress = (text) => e.sender.send('agent:progress', { requestId, text });

    const saved = [];
    const errors = [];
    const steps = [];
    let attachmentNotes = [];
    let extraParts = [];
    const att = (attachments || []).map((p) => path.resolve(p)).filter((p) => allowedAttachments.has(p));
    if (att.length) {
      progress(`Reading ${att.length} attachment(s)…`);
      try { ({ parts: extraParts, notes: attachmentNotes } = agent.buildAttachmentParts(att, s.projectDir)); }
      catch (err) { errors.push('Attachment error: ' + err.message); }
    }

    const contents = gemini.toContents(history || [], message, extraParts);
    const context = orgContext(s.org) + brain.promptContext(s.projectDir);
    const cs = versions.createChangeSet(s.projectDir, String(message).slice(0, 120));
    const remembered = [];
    const skillsUsed = [];
    const imagesAllowed = !!(role.allowImages && s.imagesEnabled);
    let model = s.textModel;
    let result;

    // Ask the model; on busy/quota errors fall back to other models that usually work.
    const turn = async () => {
      const tried = [];
      for (const m of [model, ...FALLBACK_MODELS.filter((x) => x !== model)]) {
        tried.push(m);
        try {
          if (tried.length > 1) progress(`${tried[tried.length - 2]} is busy — trying ${m}…`);
          const r = await gemini.runTurn({ key, model: m, role, contents, imagesAllowed, context });
          model = m;
          return r;
        } catch (err) {
          if (!gemini.isTransient(err) || tried.length >= 4) throw err;
        }
      }
    };

    for (let step = 1; step <= MAX_AGENT_STEPS; step++) {
      progress(step === 1 ? `Thinking with ${model}…` : `Continuing (step ${step})…`);
      result = await turn();

      for (const f of result.files || []) {
        try {
          const full = safeJoin(s.projectDir, f.path);
          fs.mkdirSync(path.dirname(full), { recursive: true });
          cs.before(full);
          fs.writeFileSync(full, f.content ?? '', 'utf8');
          const rel = path.relative(s.projectDir, full);
          const i = saved.findIndex((x) => x.path === full);
          if (i >= 0) saved.splice(i, 1);
          saved.push({ path: full, rel, kind: 'file' });
          if (/\.svg$/i.test(full)) {
            try {
              cs.before(full.replace(/\.svg$/i, '.pdf'));
              const pdf = await svgToPdf(full);
              if (!saved.some((x) => x.path === pdf)) saved.push({ path: pdf, rel: path.relative(s.projectDir, pdf), kind: 'pdf' });
            } catch (err) { errors.push(`Could not create PDF (${f.path}): ${err.message}`); }
          }
          if (role.autoExport && /\.md$/i.test(full)) {
            for (const kind of ['docx', 'pdf']) {
              try {
                const outPath = full.replace(/\.md$/i, '.' + kind);
                cs.before(outPath);
                await exportDoc(full, kind);
                if (!saved.some((x) => x.path === outPath)) saved.push({ path: outPath, rel: path.relative(s.projectDir, outPath), kind });
              } catch (err) { errors.push(`Could not create ${kind.toUpperCase()} (${f.path}): ${err.message}`); }
            }
          }
        } catch (err) { errors.push(err.message); }
      }

      if (imagesAllowed) {
        for (const img of (result.images || []).slice(0, 4)) {
          try {
            progress(`Generating image ${img.filename}…`);
            const { data, mimeType } = await gemini.generateImage({ key, model: s.imageModel, prompt: img.prompt });
            const ext = /jpe?g/.test(mimeType) ? '.jpg' : '.png';
            const name = String(img.filename || 'image').replace(/\.(png|jpe?g|webp)$/i, '') + ext;
            const full = uniquePath(safeJoin(s.projectDir, name));
            fs.mkdirSync(path.dirname(full), { recursive: true });
            cs.before(full);
            fs.writeFileSync(full, Buffer.from(data, 'base64'));
            saved.push({ path: full, rel: path.relative(s.projectDir, full), kind: 'image' });
          } catch (err) { errors.push(`Image "${img.filename}": ${err.message}`); }
        }
      }

      for (const fact of (result.remember || []).slice(0, 5)) {
        const isProject = /^project:\s*/i.test(fact);
        try {
          const item = brain.addMemory(fact.replace(/^project:\s*/i, ''), isProject ? 'project' : 'global', s.projectDir, 'ai');
          if (item) remembered.push(item.text);
        } catch { /* secrets or empty items are skipped */ }
      }

      const cmds = (result.commands || []).slice(0, 6);
      const reads = (result.read_files || []).slice(0, 10);
      const wantSkills = (result.load_skills || []).filter((x) => !skillsUsed.includes(x)).slice(0, 3);
      if (!cmds.length && !reads.length && !wantSkills.length) break;
      if (step === MAX_AGENT_STEPS) { errors.push(`Stopped after ${MAX_AGENT_STEPS} steps. Send "continue" to let it go on.`); break; }

      let feedback = `Results of step ${step}:\n`;
      if (wantSkills.length) {
        progress(`Using skill: ${wantSkills.join(', ')}`);
        skillsUsed.push(...wantSkills);
        feedback += '\n' + brain.skillText(wantSkills) + '\n';
      }
      for (const c of cmds) {
        const verdict = agent.classifyCommand(c.command);
        let allowed = verdict.safe;
        if (!allowed) {
          progress(`Waiting for your approval: ${c.command}`);
          allowed = await askApproval(e.sender, { requestId, command: c.command, reason: c.reason || '', why: verdict.why });
        }
        if (!allowed) {
          steps.push({ command: c.command, reason: c.reason, auto: false, allowed: false });
          feedback += `\n$ ${c.command}\n[DENIED by the user — do not retry it; find another way or explain what the user should do]\n`;
          continue;
        }
        progress(`Running: ${c.command}`);
        const r = await agent.runCommand(c.command, s.projectDir);
        steps.push({ command: c.command, reason: c.reason, auto: verdict.safe, allowed: true, code: r.code, ms: r.ms, output: r.output.slice(-3000) });
        feedback += `\n$ ${c.command}\n(exit code ${r.code}, ${(r.ms / 1000).toFixed(1)}s)\n${r.output || '(no output)'}\n`;
      }
      for (const rel of reads) {
        try {
          const full = safeJoin(s.projectDir, rel);
          const buf = fs.readFileSync(full);
          feedback += `\n--- ${rel} ---\n${buf.length > 50000 ? buf.subarray(0, 50000).toString('utf8') + '\n[…truncated]' : buf.toString('utf8')}\n`;
        } catch (err) { feedback += `\n--- ${rel} ---\n[cannot read: ${err.message}]\n`; }
      }
      contents.push({ role: 'model', parts: [{ text: result.raw }] });
      contents.push({ role: 'user', parts: [{ text: feedback.slice(0, 120000) }] });
    }

    // Keep a simple log in the project so the team can see who asked what.
    try {
      const logDir = path.join(s.projectDir, '.ai-it-team');
      fs.mkdirSync(logDir, { recursive: true });
      fs.appendFileSync(path.join(logDir, 'log.jsonl'), JSON.stringify({
        at: new Date().toISOString(), role: role.id, model, message, attachments: att.map((p) => path.basename(p)),
        reply: result?.reply, files: saved.map((x) => x.rel), commands: steps.map((x) => ({ command: x.command, allowed: x.allowed, code: x.code })),
      }) + '\n');
    } catch { /* logging is best effort */ }

    let changeId = null;
    try { changeId = cs.save(); } catch (err) { errors.push('Could not save versions for Undo: ' + err.message); }
    return { reply: result?.reply || '', files: saved, errors, model, steps, attachmentNotes, remembered, skillsUsed, changeId, changedByCommands: steps.some((x) => x.allowed) };
  });
}

app.whenReady().then(() => {
  brain = createBrain({ userDir: app.getPath('userData'), bundledSkillsDir: path.join(__dirname, '..', 'skills') });
  registerIpc();
  const showcase = !!process.env.AIIT_SHOWCASE_OUT; // renders off-screen at 2x for crisp README images
  win = new BrowserWindow({
    width: showcase ? 2560 : 1280, height: showcase ? 1600 : 820, minWidth: 900, minHeight: 600,
    title: 'AI IT Team', backgroundColor: '#f6f7fb', show: !showcase,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: showcase },
  });
  if (showcase) win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(2));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (process.env.AIIT_SMOKE_OUT) runSmoke(process.env.AIIT_SMOKE_OUT);
  if (process.env.AIIT_SHOWCASE_OUT) require('./showcase').runShowcase(win, brain, process.env.AIIT_SHOWCASE_OUT);
});

// README screenshots / demo frames (developer only): `AIIT_SHOWCASE_OUT=<empty dir> npm start`. Fictional sample data, no API calls.
if (process.env.AIIT_SHOWCASE_OUT) {
  const ud = path.join(process.env.AIIT_SHOWCASE_OUT, 'userData');
  app.setPath('userData', ud);
  fs.mkdirSync(ud, { recursive: true });
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ projectDir: path.join(process.env.AIIT_SHOWCASE_OUT, 'projects', 'Admissions 2026') }));
}

// Live end-to-end check (developer only): AIIT_LIVE_OUT=<dir> with AIIT_SETTINGS_FILE and AIIT_PROJECT_OVERRIDE.
if (process.env.AIIT_LIVE_OUT) {
  app.setPath('userData', path.join(process.env.AIIT_LIVE_OUT, 'userData'));
  app.whenReady().then(async () => {
    const out = process.env.AIIT_LIVE_OUT;
    const report = { console: [] };
    try {
      await new Promise((r) => win.webContents.once('did-finish-load', r));
      win.webContents.on('console-message', (e) => report.console.push(e.message));
      await new Promise((r) => setTimeout(r, 800));
      const AdmZip = require('adm-zip');
      const z = new AdmZip();
      z.addFile('demo/hello.js', Buffer.from("console.log('Hello from AI IT Team, 2+2 =', 2 + 2);\n"));
      z.addFile('demo/tmp.txt', Buffer.from('temporary file\n'));
      const zipPath = path.join(out, 'demo.zip'); z.writeZip(zipPath);
      allowedAttachments.add(path.resolve(zipPath));
      const msg = process.env.AIIT_LIVE_MSG || 'Run hello.js from the attached zip with node and tell me its output. Then delete tmp.txt from the extracted folder.';
      const roleId = process.env.AIIT_LIVE_ROLE || 'appdev';
      const msgs = process.env.AIIT_LIVE_MSGS ? JSON.parse(process.env.AIIT_LIVE_MSGS) : [msg];
      await new Promise((r) => setTimeout(r, 800));
      report.sidebarBefore = await win.webContents.executeJavaScript(`state.sidebar.map(g => ({ name: g.name, chats: g.chats.map(c => c.title + ' [' + c.roleId + ', ' + c.count + ' msgs]') }))`);
      if (process.env.AIIT_LIVE_RESUME) {
        await win.webContents.executeJavaScript(`(async () => { const g = state.sidebar.find(g => g.current); await openChat(g.path, g.chats[0].id); })()`);
        await new Promise((r) => setTimeout(r, 800));
        report.resumed = await win.webContents.executeJavaScript(`({ title: state.chat.title, role: state.chat.roleId, messages: state.chat.messages.length })`);
      } else {
        await win.webContents.executeJavaScript(`selectRole(${JSON.stringify(roleId)}); 0`);
      }
      report.results = [];
      let shot = 1;
      for (const [i, text] of msgs.entries()) {
        const attach = i === 0 && !process.env.AIIT_LIVE_NOZIP ? `state.attachments=[{path:${JSON.stringify(zipPath)},name:'demo.zip',size:${fs.statSync(zipPath).size}}]; renderAttachments();` : '';
        await win.webContents.executeJavaScript(`${attach} document.getElementById('input').value=${JSON.stringify(text)}; send(); 0`);
        const t0 = Date.now();
        while (Date.now() - t0 < 240000) {
          await new Promise((r) => setTimeout(r, 1500));
          const st = await win.webContents.executeJavaScript(`(() => { const m = state.chat.messages.at(-1); return { pending: !!m?.pending, approvals: (m?.approvals||[]).filter(a => !a.state).length }; })()`);
          if (st.approvals) {
            fs.writeFileSync(path.join(out, `live-${shot++}-approval.png`), (await win.webContents.capturePage()).toPNG());
            await win.webContents.executeJavaScript(`document.querySelector('.approval:not(.answered) .ap-actions button').click()`);
          }
          if (!st.pending) break;
        }
        await win.webContents.executeJavaScript(`document.querySelectorAll('details.steps').forEach(d => d.open = true)`);
        await new Promise((r) => setTimeout(r, 600));
        fs.writeFileSync(path.join(out, `live-${shot++}-done.png`), (await win.webContents.capturePage()).toPNG());
        const r = await win.webContents.executeJavaScript(`(() => { const m = state.chat.messages.at(-1); return { text: m.text, model: m.model, errors: m.errors, files: (m.files||[]).map(f => f.rel), steps: m.steps, notes: m.attachmentNotes, remembered: m.remembered, skillsUsed: m.skillsUsed, changeId: m.changeId }; })()`);
        r.seconds = (Date.now() - t0) / 1000;
        report.results.push(r);
      }
      if (process.env.AIIT_LIVE_UNDO_LAST) {
        report.undo = await win.webContents.executeJavaScript(`(async () => { const m = state.chat.messages.filter(x => x.changeId).at(-1); m.undone = await window.api.undoChange(state.chat.project, m.changeId); renderChat(); return m.undone; })()`);
      }
      report.memory = brain.listMemory(readSettings().projectDir);
      await new Promise((r) => setTimeout(r, 800));
      report.sidebarAfter = await win.webContents.executeJavaScript(`state.sidebar.map(g => ({ name: g.name, chats: g.chats.map(c => c.title + ' [' + c.roleId + ', ' + c.count + ' msgs]') }))`);
      fs.writeFileSync(path.join(out, 'live-sidebar.png'), (await win.webContents.capturePage()).toPNG());
    } catch (e) { report.error = e.stack; }
    fs.writeFileSync(path.join(out, 'live-report.json'), JSON.stringify(report, null, 2));
    app.quit();
  });
}

// Developer self-check: `AIIT_SMOKE_OUT=/some/dir npm start` screenshots the UI,
// checks path safety and SVG->PDF, then quits. Uses a throwaway settings folder.
if (process.env.AIIT_SMOKE_OUT) app.setPath('userData', path.join(process.env.AIIT_SMOKE_OUT, 'userData'));
async function runSmoke(out) {
  const report = { console: [] };
  win.webContents.on('console-message', (e) => report.console.push(`${e.level}: ${e.message}`));
  try {
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    await new Promise((r) => setTimeout(r, 800));
    fs.writeFileSync(path.join(out, 'ui.png'), (await win.webContents.capturePage()).toPNG());
    report.mainRoles = loadRoles().length;
    report.rendererRoles = await win.webContents.executeJavaScript('window.api ? window.api.listRoles().then(r => r.length).catch(e => String(e)) : "no window.api"');
    await win.webContents.executeJavaScript(`state.chat.messages=[{role:'user',text:'Make an A4 admission poster'},{role:'model',text:'Here is your **A4 poster**. Import the SVG or PDF in CorelDRAW 2024.',files:[{rel:'poster/admission.svg',path:'/x/a.svg'},{rel:'poster/admission.pdf',path:'/x/a.pdf',kind:'pdf'},{rel:'poster/bg.png',path:'/x/bg.png',kind:'image'}],errors:['Sample warning']},{role:'model',pending:true,text:''}];state.chat.title='Make an A4 admission poster';applyRole('designer');renderChat();`);
    await new Promise((r) => setTimeout(r, 300));
    fs.writeFileSync(path.join(out, 'ui-chat.png'), (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`state.models=["gemini-2.5-flash-preview-tts", "gemma-4-31b-it", "gemini-flash-latest", "gemini-flash-lite-latest", "gemini-pro-latest", "gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.5-flash-image", "gemini-3-flash-preview", "gemini-3.1-pro-preview", "gemini-3.1-pro-preview-customtools", "gemini-3.1-flash-lite-preview", "gemini-3.1-flash-lite", "gemini-3-pro-image", "gemini-3.1-flash-image", "gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-omni-1.2-flash", "gemini-3.6-flash", "gemini-3.7-flash", "gemini-3.8-flash", "gemini-4-argon", "gemini-4-neon", "lyria-3.5", "deep-research-preview-04-2026"].map(id=>({id,name:'models/'+id}));state.settings.textModel='gemini-3-flash-preview';const now=Date.now();['gemini-flash-lite-latest','gemini-3-flash-preview','gemini-3.1-flash-lite','gemini-3.5-flash-lite'].forEach(id=>modelStatus[id]={ok:true,ms:1400,at:now});modelStatus['gemini-flash-latest']={ok:false,reason:'Google busy (503)',at:now};modelStatus['gemini-pro-latest']={ok:false,reason:'Quota / rate limit (429)',at:now};['gemini-4-argon','gemini-4-neon','gemini-3.8-flash','gemini-3.7-flash','gemini-2.5-pro','gemini-2.5-flash','gemini-2.5-flash-lite','gemini-3.1-pro-preview','gemini-3.6-flash','gemini-3.5-flash','gemini-3.1-flash-lite-preview'].forEach(id=>modelStatus[id]={ok:false,reason:'Timed out (25 s)',at:now});renderSettings();openModelMenu();`);
    await new Promise((r) => setTimeout(r, 1200));
    fs.writeFileSync(path.join(out, 'ui-models.png'), (await win.webContents.capturePage()).toPNG());
    brain.addMemory('Our brand colour is navy blue #0A2A5E', 'global', '', 'user');
    brain.addMemory('Posters always include the NAAC A++ badge placeholder', 'global', '', 'ai');
    brain.setRules('global', 'Reply in Hinglish.\nUse Poppins font in all designs.');
    await win.webContents.executeJavaScript(`closeModelMenu(); document.getElementById('memoryBtn').click(); 0`);
    await new Promise((r) => setTimeout(r, 1200));
    fs.writeFileSync(path.join(out, 'ui-memory.png'), (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`document.querySelector('.tab[data-tab=skills]').click(); 0`);
    await new Promise((r) => setTimeout(r, 600));
    fs.writeFileSync(path.join(out, 'ui-skills.png'), (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`document.getElementById('brain').close(); 0`);
    await win.webContents.executeJavaScript(`document.getElementById('settings').showModal(); 0`);
    await new Promise((r) => setTimeout(r, 700));
    fs.writeFileSync(path.join(out, 'ui-settings.png'), (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`document.getElementById('settings').close(); 0`);
    report.menu = await win.webContents.executeJavaScript(`({cls: document.getElementById('modelMenu').className, len: document.getElementById('modelMenu').innerHTML.length, rect: JSON.stringify(document.getElementById('modelMenu').getBoundingClientRect())})`);
    report.roles = loadRoles().map((r) => r.id);
    const root = path.resolve(out);
    report.safeOk = safeJoin(root, 'a/b.svg') === path.join(root, 'a', 'b.svg');
    report.blocksDotDot = (() => { try { safeJoin(root, '../x'); return false; } catch { return true; } })();
    report.blocksAbs = safeJoin(root, '/etc/passwd').startsWith(root);
    const svg = path.join(out, 'sample.svg');
    fs.writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 1000 500"><g id="Background"><rect width="1000" height="500" fill="#0a3d62"/></g><g id="Headline"><text x="500" y="270" font-family="Arial" font-size="80" fill="#fff" text-anchor="middle">Sample</text></g></svg>');
    report.pdf = await svgToPdf(svg);
    report.pdfBytes = fs.statSync(report.pdf).size;
  } catch (e) { report.error = e.stack; }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  app.quit();
}

app.on('window-all-closed', () => app.quit());
