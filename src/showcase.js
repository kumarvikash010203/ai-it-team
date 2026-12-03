// Developer tool: `AIIT_SHOWCASE_OUT=<dir> npm start` fills the app with sample (fictional) content,
// saves README screenshots and numbered frames for a demo GIF/video, then quits. No Gemini calls.
const fs = require('fs');
const path = require('path');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const DAY = 86400000;
const iso = (ago) => new Date(Date.now() - ago).toISOString();

function seed(brain, out) {
  const site = path.join(out, 'projects', 'College Website');
  const adm = path.join(out, 'projects', 'Admissions 2026');
  const hr = path.join(out, 'projects', 'HR Letters');
  for (const p of [hr, site, adm]) { fs.mkdirSync(p, { recursive: true }); brain.addRecentProject(p); }
  const chat = (project, id, roleId, title, ago, messages = [{ role: 'user', text: title }]) => {
    brain.saveChat(project, { id, roleId, title, createdAt: iso(ago), messages });
    const f = path.join(project, '.ai-it-team', 'chats', id + '.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), updatedAt: iso(ago) }));
  };
  chat(adm, 'poster', 'designer', 'A4 admission poster, navy and gold', 2 * 60000);
  chat(adm, 'reel', 'marketing', 'Instagram plan for admissions week', 3 * 3600000);
  chat(adm, 'brochure', 'writer', 'Course brochure text — B.Tech', DAY);
  chat(site, 'landing', 'webdev', 'Landing page with admission form', 2 * DAY);
  chat(site, 'bug', 'qa', 'Test the contact form on mobile', 3 * DAY);
  chat(hr, 'offer', 'hr', 'Offer letter — Assistant Professor', 4 * DAY);
  chat(hr, 'policy', 'hr', 'Leave policy for teaching staff', 6 * DAY);
  brain.addMemory('Brand colours: navy #0A2A5E and gold #D4A017', 'global', '', 'user');
  brain.addMemory('Posters always include the accreditation badge placeholder', 'global', '', 'ai');
  brain.addMemory('Website uses plain HTML + Tailwind, no frameworks', 'project', site, 'user');
  brain.setRules('global', 'Keep text short and formal.\nUse Poppins in every design.\nNever invent phone numbers or fees — leave placeholders.');
  return { adm, site, hr };
}

async function runShowcase(win, brain, out) {
  const shots = path.join(out, 'screens'); const frames = path.join(out, 'frames');
  fs.mkdirSync(shots, { recursive: true }); fs.mkdirSync(frames, { recursive: true });
  let n = 0;
  const log = [];
  win.webContents.on('console-message', (e) => log.push(`${e.level}: ${e.message}`));
  const js = (code) => win.webContents.executeJavaScript(code + '; 0').catch((e) => { throw new Error(e.message + '\n' + code.slice(0, 300) + '\n' + log.join('\n')); });
  const png = async () => (await win.webContents.capturePage()).toPNG();
  const shot = async (name) => fs.writeFileSync(path.join(shots, name + '.png'), await png());
  const frame = async (repeat = 1) => { const b = await png(); for (let i = 0; i < repeat; i++) fs.writeFileSync(path.join(frames, String(n++).padStart(4, '0') + '.png'), b); };
  const show = (project, id, roleId, title, messages) => js(`window.api.switchProject(${JSON.stringify(project)}).then(st => {
      state.settings = { ...st, hasKey: true }; try { renderSettings(); } catch (e) { console.warn(e.stack); } hideBanner();
      state.chat = { id: ${JSON.stringify(id)}, project: ${JSON.stringify(project)}, roleId: ${JSON.stringify(roleId)}, title: ${JSON.stringify(title)}, messages: ${JSON.stringify(messages)} };
      applyRole(${JSON.stringify(roleId)}); refreshSidebar(); renderChat(); })`);
  try {
    const p = seed(brain, out);
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    await wait(1200);
    await js(`window.hideBanner = () => document.getElementById('banner')?.classList.add('hidden')`);
    await js(`state.settings.hasKey = true; state.settings.org = {name:'Northwind College'}; hideBanner(); renderSettings(); hideBanner();
      state.models = ['gemini-3-flash-preview','gemini-3.1-flash-lite','gemini-flash-lite-latest','gemini-3.5-flash-lite','gemini-3.5-flash','gemini-pro-latest'].map(id => ({id, name:'models/'+id}));
      { const now = Date.now(); ['gemini-3-flash-preview','gemini-3.1-flash-lite','gemini-flash-lite-latest','gemini-3.5-flash-lite'].forEach(id => modelStatus[id] = {ok:true, ms:1300, at:now}); }
      renderModelButton(); refreshSidebar();`);
    await show(p.adm, 'poster', 'designer', '', []);
    await wait(800);
    await frame(12);

    // 1) typing a request
    const ask = 'Make an A4 admission poster for B.Tech 2026 in our brand colours. CorelDRAW-ready please.';
    for (let i = 4; i <= ask.length; i += 4) { await js(`document.getElementById('input').value = ${JSON.stringify(ask.slice(0, i))}`); await frame(1); }
    await frame(8);

    // 2) working…
    const user = { role: 'user', text: ask };
    await js(`state.chat.title = ${JSON.stringify('A4 admission poster, navy and gold')}; document.getElementById('input').value='';
      state.chat.messages = [${JSON.stringify(user)}, {role:'model', pending:true, text:'', startedAt: Date.now() - 4000, progress:['Thinking with Gemini 3 Flash…']}]; applyRole('designer'); renderChat();`);
    await frame(6);
    await js(`state.chat.messages[1].progress.push('Loaded skill: CorelDRAW print-ready', 'Saved poster/btech-2026-a4.svg', 'Converted to PDF'); renderChat();`);
    await frame(8);

    // 3) result
    const reply = {
      role: 'model', model: 'gemini-3-flash-preview', changeId: 'demo',
      text: 'Your **A4 poster** (210 × 297 mm) is ready.\n\n- Named layers: Background, Headline, Course list, Badge, Contact\n- Fonts: Poppins (headline 72 pt, body 14 pt)\n- Colours: navy `#0A2A5E`, gold `#D4A017`\n\nIn CorelDRAW use **File › Import** on the SVG, then **Save As › CDR**. Phone and fees are left as placeholders.',
      skillsUsed: ['coreldraw-print-ready'],
      files: [
        { rel: 'poster/btech-2026-a4.svg', path: '/x/a.svg' },
        { rel: 'poster/btech-2026-a4.pdf', path: '/x/a.pdf', kind: 'pdf' },
      ],
    };
    await js(`state.chat.messages[1] = ${JSON.stringify(reply)}; renderChat(); refreshSidebar();`);
    await wait(400);
    await frame(30);
    await shot('chat-designer');

    // 4) web developer with terminal + approval

    const webAsk = { role: 'user', text: 'Build the landing page with an admission enquiry form, then run the tests.', attachments: [{ name: 'old-site.zip' }] };
    const working = { role: 'model', pending: true, text: '', startedAt: Date.now() - 21000, progress: ['Extracted old-site.zip (38 files)', 'Saved site/index.html, site/form.js', 'Ran: npm install  (auto)', 'Ran: npm test  (auto) — 6 passed'],
      approvals: [{ id: 'a1', command: 'rm -rf site/old-build', reason: 'Remove the old build folder before the new one is generated.', why: 'it can delete files' }] };
    await show(p.site, 'landing', 'webdev', 'Landing page with admission form', [webAsk, working]);
    await wait(300);
    await frame(26);
    await shot('approval');
    const webDone = { role: 'model', model: 'gemini-3-flash-preview', changeId: 'demo2', changedByCommands: true,
      text: 'Done. The new landing page is in `site/` with a responsive enquiry form (name, phone, course, city) and client-side validation. All **6 tests pass**.',
      steps: [
        { command: 'npm install', allowed: true, auto: true, code: 0, output: 'added 112 packages in 4s' },
        { command: 'npm test', allowed: true, auto: true, code: 0, output: 'PASS  tests/form.test.js\n  ✓ requires name and phone (4 ms)\n  ✓ rejects invalid phone (1 ms)\nTests: 6 passed, 6 total' },
        { command: 'rm -rf site/old-build', allowed: true, auto: false, code: 0, output: '' },
      ],
      files: [ { rel: 'site/index.html', path: '/x/i.html' }, { rel: 'site/form.js', path: '/x/f.js' }, { rel: 'site/styles.css', path: '/x/s.css' } ] };
    await js(`state.chat.messages[1].approvals[0].state = 'allowed'; renderChat();`);
    await frame(6);
    await js(`state.chat.messages[1] = ${JSON.stringify(webDone)}; renderChat(); document.querySelector('details.steps') && (document.querySelector('details.steps').open = true); document.getElementById('chat').scrollTop = 99999;`);
    await wait(300);
    await frame(28);
    await shot('chat-webdev');

    // 5) HR letter with Word + PDF

    const hrAsk = { role: 'user', text: 'Offer letter for Dr. A. Sharma, Assistant Professor (CSE), joining 1 July. Use our letterhead.' };
    const hrDone = { role: 'model', model: 'gemini-3.1-flash-lite', changeId: 'demo3',
      text: 'The offer letter is ready on your letterhead, with **Word** and **PDF** copies.\n\nSalary, reporting time and the signatory name are left as `[placeholders]` so nothing is invented.',
      remembered: ['HR letters are signed by the Registrar'],
      files: [ { rel: 'letters/offer-a-sharma.md', path: '/x/o.md' }, { rel: 'letters/offer-a-sharma.docx', path: '/x/o.docx', kind: 'docx' }, { rel: 'letters/offer-a-sharma.pdf', path: '/x/o.pdf', kind: 'pdf' } ] };
    await show(p.hr, 'offer', 'hr', 'Offer letter — Assistant Professor', [hrAsk, hrDone]);
    await wait(300);
    await frame(26);
    await shot('chat-hr');

    // 6) model picker
    await js(`{ const now = Date.now(); ['gemini-3-flash-preview','gemini-3.1-flash-lite','gemini-flash-lite-latest','gemini-3.5-flash-lite'].forEach(id => modelStatus[id] = {ok:true, ms:1300, at:now});
      modelStatus['gemini-3.5-flash'] = {ok:false, reason:'Daily limit reached — try again in 6 h', at:now}; modelStatus['gemini-pro-latest'] = {ok:false, reason:'No free quota (needs billing)', at:now};
      state.settings.textModel = 'gemini-3-flash-preview'; renderModelMenu(state.models); document.getElementById('modelMenu').classList.remove('hidden'); }`);
    await wait(900);
    await frame(24);
    await shot('models');
    await js(`closeModelMenu()`);

    // 7) memory & skills
    await js(`document.getElementById('memoryBtn').click()`);
    await wait(1200);
    await frame(22);
    await shot('memory');
    await js(`document.querySelector('.tab[data-tab=skills]').click()`);
    await wait(700);
    await shot('skills');
    await js(`document.getElementById('brain').close()`);

    // 8) settings
    await js(`Object.entries({orgName:'Northwind College', orgType:'College', orgCountry:'India', orgWebsite:'www.northwind.example', orgPhone:'+91 00000 00000', orgEmail:'office@northwind.example', orgAddress:'Northwind Campus, Sample City', orgAbout:'Accredited, est. 1998; brand colours navy and gold'}).forEach(([k, v]) => { const el = document.getElementById(k); if (el) el.value = v; }); document.getElementById('settings').showModal()`);
    await wait(800);
    await frame(22);
    await shot('settings');
    await js(`document.getElementById('settings').close(); 0`);
  } catch (e) { fs.writeFileSync(path.join(out, 'error.txt'), e.stack); }
  setTimeout(() => require('electron').app.quit(), 300);
}

module.exports = { runShowcase };
