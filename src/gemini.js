// Minimal Gemini REST client. Only ever talks to Google's Generative Language API.
const BASE = 'https://generativelanguage.googleapis.com/v1beta';

function teamPreamble() {
  const today = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
  const os = process.platform === 'win32' ? 'Windows (commands run in PowerShell)' : process.platform === 'darwin' ? 'macOS (commands run in zsh)' : 'Linux (bash)';
  return `You are one specialist in "AI IT Team", a desktop app where a team of AI specialists does work for the user's organisation (see ORGANISATION below when given).
Today's date is ${today}. Use it for years, deadlines and "current" dates; never use past years unless asked.
The user hands you a job; you do the work and return files that the app saves into the user's project folder. The user's computer: ${os}.
Rules:
- Reply in the same language the user writes in (English, Hindi or Hinglish). For Hinglish, write Hindi words in Latin script consistently.
- "reply": a short, friendly summary of what you actually made and how to use it (Markdown allowed). Only describe features that really exist in your files. Do not repeat file contents.
- "files": every deliverable as a file with a relative path (forward slashes, no leading slash, no ".."), and its full text content. Never use "..." or "rest of code" placeholders. Group related files in one short folder. Only text files here.
- "images": only if images are allowed below; otherwise an empty array.
- Facts: never invent names, phone numbers, emails, fees, dates of events, reference numbers, founding years, addresses or statistics the user did not give. Use the ORGANISATION profile for the organisation's own name and contact details; for anything else not given use clear placeholders like [Organisation Name], [Phone Number], [Last Date], [Fee Amount].
- If the request is unclear, ask 1-3 short questions in "reply" and return no files.
- Never include real passwords, API keys or personal data; use placeholders.
Tools (agent mode): you can work like a developer with a terminal, inside the project folder only.
- "commands": shell commands to run in the project folder, each with a short "reason". Use them to inspect attachments, install dependencies, build, test or run scripts. Routine commands run automatically; risky ones (delete, sudo, network, paths outside the project) need the user's approval, so prefer safe alternatives.
- "read_files": relative paths of project files whose contents you need to see.
- After commands run, the app sends you their output and you continue. When the job is finished, return empty "commands" and "read_files" and the final "reply".
- Never try to leave the project folder, read secrets, or change system settings.
Memory and skills:
- "remember": when the user tells you a lasting preference or fact about their work (brand colours, preferred stack, house style, names of offices), add one short self-contained sentence per fact. Prefix with "project: " if it only applies to this project. Never remember passwords, keys, tokens, personal phone numbers or anything secret. Do not repeat facts already in MEMORY.
- "load_skills": ids of listed skills whose instructions you need for this job (only when relevant). The app replies with the instructions and you continue.`;
}

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    reply: { type: 'STRING' },
    files: {
      type: 'ARRAY',
      items: { type: 'OBJECT', properties: { path: { type: 'STRING' }, content: { type: 'STRING' } }, required: ['path', 'content'] },
    },
    images: {
      type: 'ARRAY',
      items: { type: 'OBJECT', properties: { filename: { type: 'STRING' }, prompt: { type: 'STRING' } }, required: ['filename', 'prompt'] },
    },
    commands: {
      type: 'ARRAY',
      items: { type: 'OBJECT', properties: { command: { type: 'STRING' }, reason: { type: 'STRING' } }, required: ['command'] },
    },
    read_files: { type: 'ARRAY', items: { type: 'STRING' } },
    remember: { type: 'ARRAY', items: { type: 'STRING' } },
    load_skills: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['reply'],
};

// Reads Google's QuotaFailure / RetryInfo details from a 429 so the user knows which limit was hit and when to retry.
function quotaInfo(body) {
  const err = body?.error || {};
  const details = Array.isArray(err.details) ? err.details : [];
  const ids = [];
  let limit = null;
  for (const d of details) {
    for (const v of d.violations || []) {
      if (v.quotaId) ids.push(v.quotaId);
      if (v.quotaValue && !limit) limit = v.quotaValue;
    }
  }
  const idText = ids.join(' ') + ' ' + (err.message || '');
  const kind = /PerDay/i.test(idText) ? 'day' : /PerMinute/i.test(idText) ? (/token/i.test(idText) ? 'tokens' : 'minute') : (/limit:\s*0\b|free_tier.*limit: 0/i.test(idText) ? 'none' : 'unknown');
  let retrySec = null;
  const ri = details.find((d) => String(d['@type'] || '').includes('RetryInfo'));
  if (ri?.retryDelay) retrySec = Math.ceil(parseFloat(ri.retryDelay));
  if (retrySec == null) { const m = /retry in ([\d.]+)\s*s/i.exec(err.message || ''); if (m) retrySec = Math.ceil(parseFloat(m[1])); }
  if (limit === '0' || /limit:\s*0\b/.test(err.message || '')) return { kind: 'none', limit: 0, retrySec };
  return { kind, limit, retrySec };
}
function quotaText(q) {
  const wait = q.retrySec != null ? (q.retrySec >= 90 ? `about ${Math.ceil(q.retrySec / 60)} min` : `about ${q.retrySec}s`) : null;
  switch (q.kind) {
    case 'none': return 'This model has no free-tier quota for your key (needs billing on the AI Studio project). Pick a model with a green dot.';
    case 'day': return `Daily limit reached for this model${q.limit ? ` (${q.limit} requests/day on the free tier)` : ''}. It resets at midnight Pacific time (about 1:30 PM IST). Pick another model with a green dot meanwhile.`;
    case 'minute': return `Per-minute limit reached${q.limit ? ` (${q.limit} requests/min)` : ''}.${wait ? ` Try again in ${wait}.` : ' Wait a minute and try again.'}`;
    case 'tokens': return `Per-minute token limit reached (the request or files were large).${wait ? ` Try again in ${wait},` : ' Wait a minute,'} or send smaller attachments.`;
    default: return `Rate limit or quota reached.${wait ? ` Try again in ${wait}.` : ''} The AI Studio free tier has per-minute and per-day limits.`;
  }
}
function quotaShort(q) {
  return { none: 'No free quota (needs billing)', day: 'Daily limit used up', minute: 'Per-minute limit', tokens: 'Token limit/min' }[q.kind] || 'Quota / rate limit';
}

function friendlyError(status, body) {
  const msg = body?.error?.message || '';
  const reason = JSON.stringify(body?.error?.details || '');
  if (status === 400 && /API_KEY_INVALID|API key not valid/i.test(msg + reason)) return 'Invalid API key. Create a new key in AI Studio and add it in Settings.';
  if (status === 403) return 'This key does not have permission (403). Check the key/project in AI Studio. ' + msg;
  if (status === 429) return 'Gemini quota (429): ' + quotaText(quotaInfo(body));
  if (status === 404) return 'Model not available (404). Use "Fetch models" in Settings to pick another model. ' + msg;
  if (status >= 500) return 'Google servers are busy (' + status + '). The app retried; please try again in a minute or pick another model in Settings.';
  return `Gemini error ${status}: ${msg || 'unknown'}`;
}

// Retries briefly when Google is overloaded (503/500/504); other errors are reported at once.
async function call(key, url, init = {}, { image = false } = {}) {
  const waits = [2000, 6000];
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      ...init,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key, ...(init.headers || {}) },
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return body;
    if ([500, 503, 504].includes(res.status) && attempt < waits.length) {
      await new Promise((r) => setTimeout(r, waits[attempt]));
      continue;
    }
    if (image && res.status === 429) {
      const q = quotaInfo(body);
      throw new Error(q.kind === 'minute' || q.kind === 'tokens'
        ? 'Image model (429): ' + quotaText(q)
        : 'Image quota not available (429). On the AI Studio free tier, image models usually need billing enabled on the key\'s project. SVG/PDF designs still work without it.');
    }
    throw new Error(friendlyError(res.status, body));
  }
}

async function listModels(key) {
  const out = [];
  let pageToken = '';
  do {
    const body = await call(key, `${BASE}/models?pageSize=200${pageToken ? '&pageToken=' + pageToken : ''}`);
    for (const m of body.models || []) {
      if ((m.supportedGenerationMethods || []).includes('generateContent')) {
        out.push({ id: m.name.replace(/^models\//, ''), name: m.displayName || m.name });
      }
    }
    pageToken = body.nextPageToken || '';
  } while (pageToken);
  return out;
}

function toContents(history, message, extraParts = []) {
  const contents = [];
  for (const h of history.slice(-20)) {
    if (!h?.text) continue;
    contents.push({ role: h.role === 'model' ? 'model' : 'user', parts: [{ text: h.text }] });
  }
  contents.push({ role: 'user', parts: [{ text: message }, ...extraParts] });
  return contents;
}

// One model turn over a full contents array. Returns parsed fields plus the raw JSON text.
async function runTurn({ key, model, role, contents, imagesAllowed, context = '' }) {
  const body = await call(key, `${BASE}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: `${teamPreamble()}\n\nYOUR ROLE: ${role.name}\n${role.systemPrompt}\n\nImages allowed: ${imagesAllowed ? 'yes' : 'no — do not request raster images; build everything as vector/text.'}${context}` }] },
      contents,
      generationConfig: {
        responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA, temperature: 0.7,
        ...(/^gemini-[3-9]/.test(model) && process.env.AIIT_THINKING !== 'default' ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
      },
    }),
  });
  const cand = body.candidates?.[0];
  const text = (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  if (!text) {
    const why = cand?.finishReason || body.promptFeedback?.blockReason || 'empty response';
    throw new Error('Gemini returned no answer (' + why + ').');
  }
  try {
    const p = JSON.parse(text);
    return { raw: text, reply: p.reply || '', files: p.files || [], images: p.images || [], commands: p.commands || [], read_files: p.read_files || [], remember: p.remember || [], load_skills: p.load_skills || [] };
  } catch {
    const hint = cand?.finishReason === 'MAX_TOKENS' ? ' The output was too long — ask for the work in smaller parts.' : '';
    return { raw: text, reply: text.slice(0, 4000) + (hint ? '\n\nNote:' + hint : ''), files: [], images: [], commands: [], read_files: [], remember: [], load_skills: [] };
  }
}

// Single-shot helper kept for scripts and tests.
async function runRole({ key, model, role, history, message, imagesAllowed = role.allowImages }) {
  return runTurn({ key, model, role, contents: toContents(history, message), imagesAllowed });
}

function isTransient(err) { return /\((429|500|503|504)\)|busy|quota|rate limit|fetch failed|timed out/i.test(String(err?.message || err)); }

async function generateImage({ key, model, prompt }) {
  const body = await call(key, `${BASE}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
    }),
  }, { image: true });
  for (const p of body.candidates?.[0]?.content?.parts || []) {
    const d = p.inlineData || p.inline_data;
    if (d?.data) return { data: d.data, mimeType: d.mimeType || d.mime_type || 'image/png' };
  }
  throw new Error('The image model returned no image (check the model or change the prompt).');
}

// Quick health check: one tiny request, no retries, 25 s timeout.
async function ping(key, model) {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(`${BASE}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Reply with the single word OK.' }] }] }),
    });
    const body = await res.json().catch(() => ({}));
    const ms = Date.now() - t0;
    if (res.ok) return { ok: true, ms };
    if (res.status === 429) {
      const q = quotaInfo(body);
      const wait = (q.kind === 'minute' || q.kind === 'tokens') && q.retrySec != null ? ` · retry in ${q.retrySec}s` : '';
      return { ok: false, ms, status: 429, reason: `${quotaShort(q)} (429)${wait}`, detail: quotaText(q) };
    }
    const reason = { 404: 'Not available for this key', 403: 'No permission', 400: 'Not supported' }[res.status]
      || (res.status >= 500 ? 'Google busy' : 'Error');
    return { ok: false, ms, status: res.status, reason: `${reason} (${res.status})`, detail: String(body?.error?.message || '').slice(0, 200) };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, reason: e.name === 'AbortError' ? 'Timed out (25 s)' : 'Network error' };
  } finally { clearTimeout(timer); }
}

module.exports = { quotaInfo, quotaText, listModels, runRole, runTurn, toContents, generateImage, ping, isTransient };
