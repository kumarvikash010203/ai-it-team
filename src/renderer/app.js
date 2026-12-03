const $ = (id) => document.getElementById(id);
const icon = (name) => `<i data-lucide="${name}"></i>`;
const drawIcons = () => window.lucide?.createIcons();
const state = { roles: [], roleId: null, settings: null, chat: null, sidebar: [], pendingById: {}, busy: false, models: null, attachments: [] };
let requestSeq = 0;

// --- tiny safe markdown: escape first, then a few inline rules ---
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function md(s) {
  let h = esc(s);
  h = h.replace(/```[\w-]*\n([\s\S]*?)```/g, (_, c) => `<pre><code>${c}</code></pre>`);
  h = h.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  h = h.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  h = h.replace(/^#{1,4} (.+)$/gm, '<b>$1</b>');
  h = h.replace(/^[-*] (.+)$/gm, '• $1');
  return h.replace(/\n/g, '<br>');
}

function currentRole() { return state.roles.find((r) => r.id === state.roleId); }

function renderRoles() {
  const ul = $('roles'); ul.innerHTML = '';
  for (const r of state.roles) {
    const li = document.createElement('li');
    li.className = r.id === state.roleId ? 'active' : '';
    li.innerHTML = `<span class="ri">${icon(esc(r.icon || 'circle'))}</span><span>${esc(r.name)}</span>`;
    li.onclick = () => selectRole(r.id);
    ul.appendChild(li);
  }
  drawIcons();
}

// --- chats (Claude-style history: one conversation per file, grouped by project folder) ---
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
function toSaved(m) {
  const { pending, approvals, progress, startedAt, requestId, ...rest } = m;
  if (rest.steps) rest.steps = rest.steps.map((x) => ({ ...x, output: (x.output || '').slice(-1500) }));
  return rest;
}
async function persistConv(conv) {
  if (!conv?.project || !conv.messages.length) return;
  try {
    await window.api.saveChat({ id: conv.id, project: conv.project, roleId: conv.roleId, title: conv.title, createdAt: conv.createdAt,
      messages: conv.messages.filter((m) => !m.pending).map(toSaved) });
    refreshSidebar();
  } catch (e) { showError(e); }
}
function newChat(roleId) {
  state.chat = { id: uid(), project: state.settings?.projectDir || '', roleId: roleId || state.roleId || state.roles[0]?.id, title: '', messages: [], createdAt: new Date().toISOString() };
  applyRole(state.chat.roleId);
  renderSidebar(); renderChat(); $('input').focus();
}
async function openChat(project, id) {
  if (state.chat?.id === id && state.chat.project === project) return;
  try {
    if (project !== state.settings.projectDir) { state.settings = await window.api.switchProject(project); renderSettings(); }
    const conv = await window.api.getChat(project, id);
    if (!conv) { showError('That chat no longer exists.'); refreshSidebar(); return; }
    // keep the live object if a reply is still running in it
    const live = Object.values(state.pendingById).find((x) => x.conv.id === id)?.conv;
    state.chat = live || { ...conv, project };
    applyRole(state.chat.roleId);
    renderSidebar(); renderChat();
  } catch (e) { showError(e); }
}
// Clicking a role: change the role of an empty chat, otherwise start a new chat with it.
function selectRole(id) {
  if (!state.chat || state.chat.messages.length) newChat(id);
  else { state.chat.roleId = id; applyRole(id); renderSidebar(); renderChat(); $('input').focus(); }
}
function applyRole(id) {
  state.roleId = state.roles.some((r) => r.id === id) ? id : state.roles[0]?.id;
  const r = currentRole();
  $('roleIcon').innerHTML = icon(esc(r.icon || 'circle'));
  $('roleName').textContent = r.name;
  $('chatTitle').textContent = state.chat?.title ? ' · ' + state.chat.title : '';
  $('roleDesc').textContent = r.description || '';
  $('roleChip').innerHTML = `${icon(esc(r.icon || 'circle'))} ${esc(r.name)}`;
  renderRoles(); drawIcons();
}
function openRoleMenu() {
  const menu = $('roleMenu');
  menu.innerHTML = `<div class="mm-head"><span>Role</span><span class="mm-count">${state.chat?.messages.length ? 'starts a new chat' : ''}</span></div>` + state.roles.map((r) => `<button type="button" class="mm-item${r.id === state.roleId ? ' active' : ''}" data-id="${esc(r.id)}"><span class="cg-ico">${icon(esc(r.icon || 'circle'))}</span><span class="mm-text"><span class="mm-name">${esc(r.name)}</span><span class="mm-hint">${esc(r.description || '')}</span></span>${r.id === state.roleId ? icon('check') : ''}</button>`).join('');
  menu.querySelectorAll('.mm-item').forEach((b) => b.onclick = () => { closeMenus(); if (b.dataset.id !== state.roleId) selectRole(b.dataset.id); });
  menu.classList.remove('hidden'); drawIcons();
}
function closeMenus() { $('roleMenu').classList.add('hidden'); closeModelMenu(); }
async function refreshSidebar() {
  try { state.sidebar = await window.api.chatSidebar(); } catch { state.sidebar = []; }
  renderSidebar();
}
function relTime(iso) {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 60) return 'now'; if (d < 3600) return Math.floor(d / 60) + 'm'; if (d < 86400) return Math.floor(d / 3600) + 'h';
  if (d < 86400 * 30) return Math.floor(d / 86400) + 'd'; return new Date(iso).toLocaleDateString();
}
const collapsed = (() => { try { return JSON.parse(localStorage.getItem('collapsedGroups') || '{}'); } catch { return {}; } })();
function renderSidebar() {
  const box = $('chatGroups');
  const roleIcon = (id) => state.roles.find((r) => r.id === id)?.icon || 'message-square';
  const groups = state.sidebar.slice();
  // show the unsaved new chat at the top of its project group
  const draft = state.chat && !state.chat.messages.length ? state.chat : null;
  if (!groups.length && !draft) { box.innerHTML = '<div class="muted small pad">No chats yet. Choose a project folder and start one.</div>'; return; }
  box.innerHTML = groups.map((g) => {
    const isOpen = !collapsed[g.path];
    const busyIds = new Set(Object.values(state.pendingById).map((x) => x.conv.id));
    const items = (draft && draft.project === g.path ? [{ id: draft.id, title: 'New chat', roleId: draft.roleId, updatedAt: new Date().toISOString(), draft: true }] : []).concat(g.chats);
    return `<div class="chat-group${g.current ? ' current' : ''}">
      <div class="cg-head" data-path="${esc(g.path)}" title="${esc(g.path)}">
        <span class="cg-name">${icon(isOpen ? 'chevron-down' : 'chevron-right')} ${esc(g.name)}</span>
        <button type="button" class="cg-new" data-new="${esc(g.path)}" title="New chat in ${esc(g.name)}">${icon('plus')}</button>
      </div>
      ${isOpen ? `<ul class="cg-list">${items.length ? items.map((c) => `<li class="cg-item${state.chat?.id === c.id ? ' active' : ''}" data-id="${esc(c.id)}" data-path="${esc(g.path)}">
          <span class="cg-ico">${icon(esc(roleIcon(c.roleId)))}</span>
          <span class="cg-title">${esc(c.title || 'New chat')}</span>
          ${busyIds.has(c.id) ? '<span class="dot checking"></span>' : `<span class="cg-time">${c.draft ? '' : relTime(c.updatedAt)}</span>`}
          ${c.draft ? '' : `<span class="cg-actions"><button type="button" class="cg-act" data-rename="${esc(c.id)}" title="Rename">${icon('pencil')}</button><button type="button" class="cg-act" data-del="${esc(c.id)}" title="Delete">${icon('trash-2')}</button></span>`}
        </li>`).join('') : '<li class="muted small pad">No chats yet</li>'}</ul>` : ''}
    </div>`;
  }).join('');
  box.querySelectorAll('.cg-head').forEach((h) => h.onclick = (e) => {
    if (e.target.closest('.cg-new')) return;
    collapsed[h.dataset.path] = !collapsed[h.dataset.path];
    localStorage.setItem('collapsedGroups', JSON.stringify(collapsed)); renderSidebar();
  });
  box.querySelectorAll('.cg-new').forEach((b) => b.onclick = async () => {
    const p = b.dataset.new;
    if (p !== state.settings.projectDir) { state.settings = await window.api.switchProject(p); renderSettings(); }
    newChat(state.roleId); refreshSidebar();
  });
  box.querySelectorAll('.cg-item').forEach((li) => li.onclick = (e) => {
    if (e.target.closest('.cg-act') || e.target.closest('input')) return;
    openChat(li.dataset.path, li.dataset.id);
  });
  box.querySelectorAll('[data-rename]').forEach((b) => b.onclick = () => {
    const li = b.closest('.cg-item'); const t = li.querySelector('.cg-title');
    const input = document.createElement('input'); input.className = 'cg-rename'; input.value = t.textContent;
    t.replaceWith(input); input.focus(); input.select();
    const done = async (save) => {
      if (save && input.value.trim()) {
        await window.api.renameChat(li.dataset.path, li.dataset.id, input.value.trim());
        if (state.chat?.id === li.dataset.id) { state.chat.title = input.value.trim(); applyRole(state.roleId); }
      }
      refreshSidebar();
    };
    input.onkeydown = (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
    input.onblur = () => done(true);
  });
  box.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
    const li = b.closest('.cg-item');
    if (!confirm('Delete this chat? Files it created stay in the project folder.')) return;
    await window.api.deleteChat(li.dataset.path, li.dataset.id);
    if (state.chat?.id === li.dataset.id) newChat(state.roleId);
    refreshSidebar();
  });
  drawIcons();
}

function renderChat() {
  const chat = $('chat'); chat.innerHTML = '';
  const hist = state.chat?.messages || [];
  if (!hist.length) {
    const r = currentRole();
    chat.innerHTML = `<div class="empty"><div class="big">${icon(esc(r.icon || 'circle'))}</div><div><b>${esc(r.name)}</b> is ready.</div><div class="muted">${esc(r.description || '')}</div></div>`;
  }
  for (const m of hist) chat.appendChild(bubble(m));
  drawIcons();
  chat.scrollTop = chat.scrollHeight;
}

function bubble(m) {
  const d = document.createElement('div');
  d.className = 'msg ' + m.role + (m.error ? ' error' : '');
  d.innerHTML = `<div class="text">${m.pending ? `<span class="dots">${icon('loader-circle')} Working on it <span class="elapsed" data-start="${m.startedAt || Date.now()}"></span></span>` : md(m.text)}</div>`
    + (m.attachments?.length ? `<div class="att-list">${m.attachments.map((a) => `<span class="att-chip">${icon('paperclip')} ${esc(a.name)}</span>`).join('')}</div>` : '')
    + (m.pending && m.progress?.length ? `<div class="progress">${m.progress.map((p) => `<div>${esc(p)}</div>`).join('')}</div>` : '')
    + (m.attachmentNotes?.length ? `<div class="via">${m.attachmentNotes.map(esc).join('<br>')}</div>` : '')
    + (m.steps?.length ? `<details class="steps"><summary>${icon('terminal')} Ran ${m.steps.filter((x) => x.allowed).length} command(s)${m.steps.some((x) => !x.allowed) ? `, ${m.steps.filter((x) => !x.allowed).length} denied` : ''}</summary>${m.steps.map((x) => `<div class="step"><div class="step-cmd"><code>${esc(x.command)}</code><span class="badge ${x.allowed ? (x.code === 0 ? 'ok' : 'warnb') : 'no'}">${!x.allowed ? 'denied' : (x.auto ? 'auto' : 'approved') + ' · exit ' + x.code}</span></div>${x.output ? `<pre>${esc(x.output)}</pre>` : ''}</div>`).join('')}</details>` : '')
    + (m.remembered?.length ? `<div class="mem-note">${icon('brain')} Saved to memory: ${m.remembered.map(esc).join(' · ')}</div>` : '')
    + (m.skillsUsed?.length ? `<div class="via">${icon('sparkles')} Used skill: ${m.skillsUsed.map(esc).join(', ')}</div>` : '')
    + (m.model && !m.pending ? `<div class="via">${esc(modelLabel(m.model))}</div>` : '');
  if (m.files?.length) {
    const box = document.createElement('div'); box.className = 'files';
    for (const f of m.files) {
      const row = document.createElement('div'); row.className = 'file';
      const ic = f.kind === 'image' ? 'image' : f.kind === 'pdf' || /\.pdf$/i.test(f.rel) ? 'file-text' : f.kind === 'docx' || /\.docx$/i.test(f.rel) ? 'file-type' : /\.svg$/i.test(f.rel) ? 'pen-tool' : /\.html?$/i.test(f.rel) ? 'globe' : 'file';
      row.innerHTML = `<span class="fname">${icon(ic)} ${esc(f.rel)}</span>`;
      const open = document.createElement('button'); open.textContent = 'Open'; open.className = 'mini';
      open.onclick = () => window.api.openFile(f.path).catch(showError);
      const show = document.createElement('button'); show.textContent = 'Folder'; show.className = 'mini ghost';
      show.onclick = () => window.api.revealFile(f.path).catch(showError);
      row.append(open, show);
      if (/\.(md|markdown|txt)$/i.test(f.rel)) {
        for (const kind of ['docx', 'pdf']) {
          const exists = m.files.some((x) => x.rel === f.rel.replace(/\.(md|markdown|txt)$/i, '.' + kind));
          const b = document.createElement('button'); b.className = 'mini ghost'; b.textContent = kind === 'docx' ? 'Word' : 'PDF';
          b.title = exists ? `Re-create the ${b.textContent} file` : `Save as ${b.textContent}`;
          b.onclick = async () => {
            b.disabled = true;
            try {
              const out = await window.api.exportFile(f.path, kind);
              if (!m.files.some((x) => x.path === out.path)) m.files.push(out);
              banner(`Saved ${out.rel}`); renderChat(); persistConv(state.chat);
            } catch (e) { showError(e); b.disabled = false; }
          };
          row.append(b);
        }
      }
      if (/\.html?$/i.test(f.rel)) {
        const pv = document.createElement('button'); pv.textContent = 'Preview'; pv.className = 'mini ghost';
        pv.onclick = () => window.api.previewFile(f.path).catch(showError);
        row.append(pv);
      }
      box.appendChild(row);
    }
    d.appendChild(box);
  }
  if (m.changeId) {
    const u = document.createElement('div'); u.className = 'undo-row';
    if (m.undone) {
      u.innerHTML = `${icon('undo-2')} Changes undone: ${m.undone.restored.length} file(s) restored, ${m.undone.removed.length} new file(s) moved to the Trash.`;
    } else {
      const b = document.createElement('button'); b.className = 'mini ghost'; b.innerHTML = `${icon('undo-2')} Undo file changes`;
      b.title = 'Put changed files back to how they were before this reply; new files go to the Trash';
      b.onclick = async () => {
        if (!confirm('Undo the file changes from this reply?\n\nChanged files go back to their previous version. New files are moved to the Trash (you can still recover them there).')) return;
        try { m.undone = await window.api.undoChange(state.chat.project, m.changeId); renderChat(); persistConv(state.chat); }
        catch (e) { showError(e); }
      };
      u.appendChild(b);
      if (m.changedByCommands) { const n = document.createElement('span'); n.className = 'muted'; n.textContent = 'Changes made by terminal commands are not covered.'; u.appendChild(n); }
    }
    d.appendChild(u);
  }
  for (const ap of m.approvals || []) {
    const card = document.createElement('div'); card.className = 'approval' + (ap.state ? ' answered' : '');
    card.innerHTML = `<div class="ap-title">${icon('shield-alert')} Allow this command?</div><code>${esc(ap.command)}</code>`
      + (ap.reason ? `<div class="ap-reason">${esc(ap.reason)}</div>` : '') + `<div class="ap-why">Needs approval: ${esc(ap.why)}</div>`;
    if (ap.state) card.innerHTML += `<div class="ap-state">${ap.state === 'allowed' ? 'Allowed' : 'Denied'}</div>`;
    else {
      const row = document.createElement('div'); row.className = 'ap-actions';
      const yes = document.createElement('button'); yes.textContent = 'Allow'; yes.className = 'mini';
      const no = document.createElement('button'); no.textContent = 'Deny'; no.className = 'mini ghost';
      yes.onclick = () => { ap.state = 'allowed'; window.api.answerApproval(ap.id, true); renderChat(); };
      no.onclick = () => { ap.state = 'denied'; window.api.answerApproval(ap.id, false); renderChat(); };
      row.append(yes, no); card.appendChild(row);
    }
    d.appendChild(card);
  }
  if (m.errors?.length) {
    const e = document.createElement('div'); e.className = 'warn';
    e.innerHTML = m.errors.map((x) => icon('triangle-alert') + ' ' + esc(x)).join('<br>');
    d.appendChild(e);
  }
  return d;
}

function showError(e) { banner(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true); }
function banner(text, isErr) {
  const b = $('banner'); b.textContent = text; b.className = 'banner' + (isErr ? ' err' : '');
  clearTimeout(banner.t); banner.t = setTimeout(() => b.classList.add('hidden'), 8000);
}
function cleanErr(e) { return String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }

async function send(ev) {
  if (!state.chat) newChat(state.roleId);
  ev?.preventDefault();
  let text = $('input').value.trim();
  const attachments = state.attachments.slice();
  if ((!text && !attachments.length) || state.busy) return;
  if (!text) text = 'Please look at the attached file(s) and tell me what you can do with them.';
  const conv = state.chat;
  if (!conv.project) conv.project = state.settings?.projectDir || '';
  const roleId = conv.roleId;
  const hist = conv.messages;
  const historyForModel = hist.filter((m) => !m.error && !m.pending).map((m) => ({
    role: m.role,
    text: (m.role === 'model' && m.files?.length ? `${m.text}\n\n[Files saved: ${m.files.map((f) => f.rel).join(', ')}]` : m.text)
      + (m.attachments?.length ? `\n[Attached earlier: ${m.attachments.map((a) => a.name).join(', ')} — saved under attachments/]` : ''),
  }));
  hist.push({ role: 'user', text, attachments });
  const requestId = ++requestSeq;
  const pending = { role: 'model', text: '', pending: true, startedAt: Date.now(), requestId, progress: [], approvals: [] };
  state.attachments = []; renderAttachments();
  hist.push(pending);
  state.pendingById[requestId] = { conv, msg: pending };
  if (!conv.title) { conv.title = text.replace(/\s+/g, ' ').slice(0, 60); applyRole(conv.roleId); }
  $('input').value = ''; state.busy = true; $('sendBtn').disabled = true; renderChat();
  persistConv(conv);
  try {
    const res = await window.api.send({ roleId, history: historyForModel, message: text, attachments: attachments.map((a) => a.path), requestId });
    Object.assign(pending, { pending: false, text: res.reply || '(no reply)', files: res.files, errors: res.errors, model: res.model, steps: res.steps, attachmentNotes: res.attachmentNotes, remembered: res.remembered, skillsUsed: res.skillsUsed, changeId: res.changeId, changedByCommands: res.changedByCommands });
  } catch (e) {
    Object.assign(pending, { pending: false, error: true, text: cleanErr(e) });
  } finally {
    state.busy = false; $('sendBtn').disabled = false;
    delete state.pendingById[requestId];
    await persistConv(conv);
    if (state.chat === conv) renderChat();
  }
}

// --- model picker (like a chat app's model menu) ---
const NOT_CHAT = /(tts|image|embedding|robotics|computer-use|transcribe|live|audio|aqa|banana|lyria|customtools|deep-research|antigravity|omni|veo|imagen)/i;
function modelLabel(id) {
  const m = state.models?.find((x) => x.id === id);
  if (m?.name && m.name !== 'models/' + id) return m.name;
  return String(id || 'Model').replace(/^gemini-/, 'Gemini ').replace(/-/g, ' ').replace(/\b(flash|pro|lite|preview|latest)\b/g, (w) => w[0].toUpperCase() + w.slice(1));
}
function modelVersion(id) { const v = /gemini-(\d+(?:\.\d+)?)/.exec(id); return v ? parseFloat(v[1]) : (/latest/.test(id) ? 999 : 0); }
function modelTier(id) { return /pro/.test(id) ? 0 : /lite/.test(id) ? 2 : 1; }
function modelHint(id) {
  const parts = [];
  if (/latest/.test(id)) parts.push('Always the newest');
  parts.push(/pro/.test(id) ? 'Most capable, slower' : /lite/.test(id) ? 'Fastest, lightest' : /flash/.test(id) ? 'Fast, good all-round' : 'Experimental');
  if (/preview|exp/.test(id)) parts.push('preview');
  return parts.join(' · ');
}
function chatModels(list) {
  return list.filter((m) => /^gemini-/.test(m.id) && !NOT_CHAT.test(m.id))
    .sort((a, b) => modelVersion(b.id) - modelVersion(a.id) || modelTier(a.id) - modelTier(b.id) || /preview/.test(a.id) - /preview/.test(b.id) || a.id.localeCompare(b.id));
}
// --- model health (green = working, red = down) ---
const STATUS_TTL = 15 * 60 * 1000;
const modelStatus = (() => { try { return JSON.parse(localStorage.getItem('modelStatus') || '{}'); } catch { return {}; } })();
let checking = false;
function statusOf(id) {
  const st = modelStatus[id];
  if (!st) return { cls: 'unknown', text: 'Not checked yet' };
  if (st.checking) return { cls: 'checking', text: 'Checking…' };
  return st.ok ? { cls: 'ok', text: `Working · ${(st.ms / 1000).toFixed(1)}s` } : { cls: 'down', text: `Down · ${st.reason}` };
}
function dot(id) { const s = statusOf(id); return `<span class="dot ${s.cls}" title="${esc(s.text)}"></span>`; }
async function checkModels(ids, force) {
  if (checking) return;
  checking = true;
  const todo = ids.filter((id) => force || !modelStatus[id] || Date.now() - (modelStatus[id].at || 0) > STATUS_TTL);
  todo.forEach((id) => { modelStatus[id] = { ...(modelStatus[id] || {}), checking: true }; });
  refreshMenuIfOpen();
  const queue = [...todo];
  const worker = async () => {
    while (queue.length) {
      const id = queue.shift();
      try { modelStatus[id] = { ...(await window.api.pingModel(id)), at: Date.now() }; }
      catch (e) { modelStatus[id] = { ok: false, reason: cleanErr(e), at: Date.now() }; }
      localStorage.setItem('modelStatus', JSON.stringify(modelStatus));
      refreshMenuIfOpen(); renderModelButton();
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  checking = false; refreshMenuIfOpen();
}
function refreshMenuIfOpen() { if (!$('modelMenu').classList.contains('hidden') && state.models) renderModelMenu(state.models); }
function renderModelButton() {
  if (!state.settings) return;
  $('modelName').innerHTML = `${dot(state.settings.textModel)}${esc(modelLabel(state.settings.textModel))}`;
}

async function loadModels(force) {
  if (state.models && !force) return state.models;
  state.models = await window.api.listModels();
  return state.models;
}
function renderModelMenu(list, note) {
  const menu = $('modelMenu');
  const current = state.settings?.textModel;
  const rank = (id) => { const st = modelStatus[id]; return !st || st.checking ? 1 : st.ok ? 0 : 2; };
  const items = chatModels(list || []).sort((a, b) => rank(a.id) - rank(b.id));
  const nOk = items.filter((m) => modelStatus[m.id]?.ok).length, nDown = items.filter((m) => modelStatus[m.id] && !modelStatus[m.id].ok && !modelStatus[m.id].checking).length;
  menu.innerHTML = `<div class="mm-head"><span>Model</span><span class="mm-count">${checking ? 'Checking…' : `${nOk} working · ${nDown} down`}</span></div>`
    + (note ? `<div class="mm-note">${esc(note)}</div>` : '')
    + items.map((m) => `<button type="button" class="mm-item${m.id === current ? ' active' : ''}" data-id="${esc(m.id)}">
        ${dot(m.id)}<span class="mm-text"><span class="mm-name">${esc(modelLabel(m.id))}</span><span class="mm-hint">${esc(modelHint(m.id))} · ${esc(statusOf(m.id).text)}</span></span>
        ${m.id === current ? icon('check') : ''}</button>`).join('')
    + `<div class="mm-foot"><button type="button" class="mm-refresh" id="mmCheck"${checking ? ' disabled' : ''}>${icon('activity')} Check status now</button><button type="button" class="mm-refresh" id="mmRefresh">${icon('refresh-cw')} Refresh list</button></div>`;
  menu.querySelectorAll('.mm-item').forEach((b) => b.onclick = async () => {
    state.settings = await window.api.setModels({ textModel: b.dataset.id });
    renderSettings(); closeModelMenu();
  });
  $('mmRefresh').onclick = () => openModelMenu(true);
  $('mmCheck').onclick = () => checkModels(chatModels(state.models).map((m) => m.id), true);
  drawIcons();
}
async function openModelMenu(force) {
  const menu = $('modelMenu');
  menu.classList.remove('hidden');
  if (!state.models || force) {
    menu.innerHTML = `<div class="mm-head">Model</div><div class="mm-note">${icon('loader-circle')} Loading models…</div>`; drawIcons();
    try { await loadModels(true); }
    catch (e) { menu.innerHTML = `<div class="mm-head">Model</div><div class="mm-note">${esc(cleanErr(e))}</div>`; return; }
  }
  renderModelMenu(state.models);
  renderModelButton();
  checkModels(chatModels(state.models).map((m) => m.id), false);
}
function closeModelMenu() { $('modelMenu').classList.add('hidden'); }

// --- attachments ---
function fmtSize(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
function addAttachments(list) {
  for (const a of list || []) if (!state.attachments.some((x) => x.path === a.path)) state.attachments.push(a);
  renderAttachments();
}
function renderAttachments() {
  const el = $('attachChips');
  el.classList.toggle('hidden', !state.attachments.length);
  el.innerHTML = state.attachments.map((a, i) => `<span class="att-chip">${icon('paperclip')} ${esc(a.name)} <span class="muted">${fmtSize(a.size)}</span><button type="button" class="att-x" data-i="${i}" title="Remove">${icon('x')}</button></span>`).join('');
  el.querySelectorAll('.att-x').forEach((b) => b.onclick = () => { state.attachments.splice(Number(b.dataset.i), 1); renderAttachments(); });
  drawIcons();
}

// --- memory, rules & skills screen ---
function setupBrain() {
  const dlg = $('brain');
  const showTab = (name) => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    document.querySelectorAll('.tabpane').forEach((p) => p.classList.toggle('hidden', p.id !== 'tab-' + name));
  };
  document.querySelectorAll('.tab').forEach((t) => t.onclick = () => showTab(t.dataset.tab));
  $('memoryBtn').onclick = () => { showTab('memory'); refreshBrain(); dlg.showModal(); };
  $('skillsBtn').onclick = () => { showTab('skills'); refreshBrain(); dlg.showModal(); };
  $('brainClose').onclick = () => dlg.close();
  $('memAdd').onclick = async () => {
    try { await window.api.addMemory($('memInput').value, $('memScope').value); $('memInput').value = ''; $('memMsg').textContent = 'Saved.'; refreshBrain(); }
    catch (e) { $('memMsg').textContent = cleanErr(e); }
  };
  $('memInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('memAdd').click(); } });
  $('rulesSave').onclick = async () => {
    try {
      await window.api.setRules('global', $('rulesGlobal').value);
      if (state.settings?.projectDir) await window.api.setRules('project', $('rulesProject').value);
      $('rulesMsg').textContent = 'Saved.';
    } catch (e) { $('rulesMsg').textContent = cleanErr(e); }
  };
  $('skillSave').onclick = async () => {
    try {
      await window.api.saveSkill({ name: $('skillName').value, description: $('skillDesc').value, body: $('skillBody').value });
      $('skillName').value = $('skillDesc').value = $('skillBody').value = ''; $('skillMsg').textContent = 'Saved.'; refreshBrain();
    } catch (e) { $('skillMsg').textContent = cleanErr(e); }
  };
  $('skillImport').onclick = async () => { try { await window.api.importSkill(); refreshBrain(); } catch (e) { $('skillMsg').textContent = cleanErr(e); } };
  $('skillFolder').onclick = () => window.api.openSkillsFolder();
}
async function refreshBrain() {
  const b = await window.api.brainGet();
  const hasProject = !!b.project;
  $('memScope').querySelector('[value=project]').disabled = !hasProject;
  $('memList').innerHTML = b.memory.length ? b.memory.slice().reverse().map((m) => `<li><span class="bl-text">${esc(m.text)}</span>
    <span class="badge">${m.scope === 'project' ? 'This project' : 'All projects'}${m.source === 'ai' ? ' · added by AI' : ''}</span>
    <button type="button" class="att-x" data-id="${esc(m.id)}" title="Delete">${icon('trash-2')}</button></li>`).join('')
    : '<li class="muted">Nothing saved yet.</li>';
  $('memList').querySelectorAll('[data-id]').forEach((x) => x.onclick = async () => { await window.api.deleteMemory(x.dataset.id); refreshBrain(); });
  $('rulesGlobal').value = b.rules.global;
  $('rulesProject').value = b.rules.project; $('rulesProject').disabled = !hasProject;
  $('rulesProjectName').textContent = hasProject ? '(' + b.project.split(/[\\/]/).pop() + ')' : '(choose a project folder first)';
  $('skillList').innerHTML = b.skills.map((sk) => `<li><span class="bl-text"><b>${esc(sk.name)}</b><br><span class="muted">${esc(sk.description)}</span></span>
    <span class="badge">${esc(sk.origin)}</span>${sk.origin === 'yours' ? `<button type="button" class="att-x" data-skill="${esc(sk.id)}" title="Delete">${icon('trash-2')}</button>` : ''}</li>`).join('');
  $('skillList').querySelectorAll('[data-skill]').forEach((x) => x.onclick = async () => { await window.api.deleteSkill(x.dataset.skill); refreshBrain(); });
  drawIcons();
}

// --- settings ---
function renderSettings() {
  const s = state.settings;
  $('projectLabel').textContent = s.projectDir ? s.projectDir.split(/[\\/]/).slice(-2).join('/') : 'Choose project folder';
  $('projectBtn').title = s.projectDir || 'Project folder';
  $('keyStatus').textContent = s.hasKey ? 'Key saved (encrypted). To change it, paste a new key and click Save.' : 'No key saved yet.';
  $('textModel').value = s.textModel; $('imageModel').value = s.imageModel; $('imagesEnabled').checked = !!s.imagesEnabled;
  for (const k of ['name', 'type', 'country', 'website', 'phone', 'email', 'address', 'about']) $('org' + k[0].toUpperCase() + k.slice(1)).value = s.org?.[k] || '';
  $('lhEnabled').checked = !!s.letterhead?.enabled; $('lhFooter').value = s.letterhead?.footer || '';
  $('lhImage').textContent = s.letterhead?.imageName ? 'Header image: ' + s.letterhead.imageName : 'No header image yet';
  renderModelButton();
  if (!s.hasKey) banner('To get started, add your Gemini API key in Settings, then choose a project folder.');
  else if (!s.projectDir) banner('Choose a project folder — files created by the roles are saved there.');
  else if (!s.org?.name) banner('Tip: add your organisation name and details in Settings → Organisation profile, so roles use them instead of placeholders.');
}

async function init() {
  state.roles = await window.api.listRoles();
  state.settings = await window.api.getSettings();
  newChat(state.roles[0]?.id);
  renderSettings();
  refreshSidebar();
  $('newChatSide').onclick = () => newChat(state.roleId);
  const rolesHidden = localStorage.getItem('rolesHidden') !== '0'; // collapsed by default; role is also picked in the chat box
  $('roles').classList.toggle('hidden', rolesHidden); $('rolesToggle').classList.toggle('closed', rolesHidden);
  $('rolesToggle').onclick = () => { const h = !$('roles').classList.contains('hidden'); $('roles').classList.toggle('hidden', h); $('rolesToggle').classList.toggle('closed', h); localStorage.setItem('rolesHidden', h ? '1' : '0'); };

  $('composer').onsubmit = send;
  $('orgSave').onclick = async () => {
    const org = Object.fromEntries(['name', 'type', 'country', 'website', 'phone', 'email', 'address', 'about'].map((k) => [k, $('org' + k[0].toUpperCase() + k.slice(1)).value]));
    try { state.settings = await window.api.setOrg(org); $('orgMsg').textContent = 'Saved.'; renderSettings(); } catch (e) { $('orgMsg').textContent = cleanErr(e); }
  };
  $('lhPick').onclick = async () => { state.settings = await window.api.pickLetterhead(); renderSettings(); };
  $('lhClear').onclick = async () => { state.settings = await window.api.clearLetterhead(); renderSettings(); };
  $('lhEnabled').onchange = async () => { state.settings = await window.api.setLetterhead({ enabled: $('lhEnabled').checked }); renderSettings(); };
  $('lhFooter').onchange = async () => { state.settings = await window.api.setLetterhead({ footer: $('lhFooter').value }); };
  $('imagesEnabled').onchange = async () => { state.settings = await window.api.setModels({ imagesEnabled: $('imagesEnabled').checked }); };
  $('attachBtn').onclick = async () => addAttachments(await window.api.pickAttachments());
  const box = $('composerBox');
  ['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); box.classList.add('drop'); }));
  ['dragleave', 'drop'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); if (t === 'drop' || !e.relatedTarget) box.classList.remove('drop'); }));
  document.addEventListener('drop', async (e) => { if (e.dataTransfer?.files?.length) addAttachments(await window.api.registerDropped(e.dataTransfer.files)); });
  window.api.onProgress(({ requestId, text }) => {
    const m = state.pendingById[requestId]?.msg;
    if (!m) return;
    m.progress = [...(m.progress || []), text].slice(-6);
    if (state.chat === state.pendingById[requestId].conv) renderChat();
  });
  window.api.onApprovalRequest((req) => {
    const p = state.pendingById[req.requestId];
    if (!p) { window.api.answerApproval(req.id, false); return; }
    p.msg.approvals.push(req);
    if (state.chat !== p.conv) openChat(p.conv.project, p.conv.id);
    renderChat();
  });
  $('modelBtn').onclick = (e) => { e.stopPropagation(); $('roleMenu').classList.add('hidden'); $('modelMenu').classList.contains('hidden') ? openModelMenu() : closeModelMenu(); };
  $('modelMenu').addEventListener('click', (e) => e.stopPropagation());
  $('roleMenu').addEventListener('click', (e) => e.stopPropagation());
  $('roleBtn').onclick = (e) => { e.stopPropagation(); const open = !$('roleMenu').classList.contains('hidden'); closeMenus(); if (!open) openRoleMenu(); };
  document.addEventListener('click', closeMenus);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenus(); });
  setInterval(() => document.querySelectorAll('.elapsed').forEach((el) => {
    const s = Math.round((Date.now() - Number(el.dataset.start)) / 1000);
    el.textContent = s >= 1 ? `· ${s}s` : '';
  }), 1000);
  if (state.settings.hasKey) loadModels().then(() => renderSettings()).catch(() => {});
  $('input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) send(e); });
  $('settingsBtn').onclick = () => { $('settings').showModal(); };
  $('projectBtn').onclick = async () => {
    const before = state.settings.projectDir;
    state.settings = await window.api.chooseProject(); renderSettings();
    if (state.settings.projectDir !== before) newChat(state.roleId);
    refreshSidebar();
  };
  setupBrain();
  $('openRoles').onclick = () => window.api.openRolesFolder();
  $('aiStudio').onclick = () => window.api.openAiStudio();
  $('saveKey').onclick = async () => {
    const k = $('keyInput').value; $('keyStatus').textContent = 'Verifying with Google…';
    try { state.settings = await window.api.setKey(k); $('keyInput').value = ''; state.models = null; renderSettings(); loadModels().then(renderSettings).catch(() => {}); }
    catch (e) { $('keyStatus').textContent = cleanErr(e); }
  };
  $('clearKey').onclick = async () => { state.settings = await window.api.clearKey(); renderSettings(); };
  $('fetchModels').onclick = async () => {
    $('modelMsg').textContent = 'Loading…';
    try {
      const list = await window.api.listModels();
      $('modelList').innerHTML = list.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
      $('modelMsg').textContent = `Found ${list.length} models — click a field to pick one.`;
    } catch (e) { $('modelMsg').textContent = cleanErr(e); }
  };
  $('saveModels').onclick = async () => {
    state.settings = await window.api.setModels({ textModel: $('textModel').value.trim(), imageModel: $('imageModel').value.trim() });
    $('modelMsg').textContent = 'Saved'; renderSettings();
  };
}
init().then(drawIcons);
