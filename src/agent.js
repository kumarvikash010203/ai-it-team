// Attachments and terminal commands for the agent loop (main process only).
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');

// ---------------- attachments ----------------
const INLINE_MIME = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.heic': 'image/heic', '.mp3': 'audio/mp3', '.wav': 'audio/wav', '.m4a': 'audio/aac',
  '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
};
const MAX_INLINE = 15 * 1024 * 1024; // Gemini inline request limit is ~20 MB in total
const MAX_TEXT = 200 * 1024;
const MAX_ZIP_TEXT_TOTAL = 600 * 1024;

function looksText(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  return true;
}

function extractZip(zipPath, destRoot) {
  const zip = new AdmZip(zipPath);
  const base = path.basename(zipPath).replace(/\.zip$/i, '');
  let dest = path.join(destRoot, base);
  for (let i = 2; fs.existsSync(dest); i++) dest = path.join(destRoot, `${base}-${i}`);
  const written = [];
  for (const e of zip.getEntries()) {
    if (e.isDirectory || /(^|\/)(__MACOSX|\.DS_Store)/.test(e.entryName)) continue;
    const target = path.resolve(dest, e.entryName);
    if (!target.startsWith(dest + path.sep)) continue; // block zip-slip
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, e.getData());
    written.push(target);
  }
  return { dest, written };
}

// Copies each attachment into <project>/attachments, and builds Gemini parts for it.
function buildAttachmentParts(paths, projectDir) {
  const parts = [];
  const notes = [];
  const attDir = path.join(projectDir, 'attachments');
  fs.mkdirSync(attDir, { recursive: true });
  let inlineTotal = 0;
  for (const src of paths) {
    const name = path.basename(src);
    const ext = path.extname(src).toLowerCase();
    const stat = fs.statSync(src);
    if (stat.isDirectory()) { notes.push(`${name}: folders are not supported, zip it first`); continue; }
    let copy = path.join(attDir, name);
    for (let i = 2; fs.existsSync(copy); i++) copy = path.join(attDir, `${path.parse(name).name}-${i}${ext}`);
    fs.copyFileSync(src, copy);
    const rel = path.relative(projectDir, copy).split(path.sep).join('/');

    if (ext === '.zip') {
      const { dest, written } = extractZip(copy, attDir);
      const relDest = path.relative(projectDir, dest).split(path.sep).join('/');
      let budget = MAX_ZIP_TEXT_TOTAL;
      const listing = written.map((f) => path.relative(projectDir, f).split(path.sep).join('/'));
      let text = `[Attached ZIP "${name}" extracted to ${relDest}/ (${written.length} files)]\nFiles:\n${listing.slice(0, 300).join('\n')}${listing.length > 300 ? '\n…' : ''}\n`;
      for (const f of written) {
        const buf = fs.readFileSync(f);
        if (buf.length > 60 * 1024 || !looksText(buf) || budget <= 0) continue;
        budget -= buf.length;
        text += `\n--- ${path.relative(projectDir, f).split(path.sep).join('/')} ---\n${buf.toString('utf8')}\n`;
      }
      if (budget <= 0) text += '\n[More files exist; ask to read them with read_files.]\n';
      parts.push({ text });
      notes.push(`${name}: extracted ${written.length} files to ${relDest}/`);
      continue;
    }
    if (INLINE_MIME[ext]) {
      if (stat.size > MAX_INLINE || inlineTotal + stat.size > MAX_INLINE) {
        notes.push(`${name}: too large to send to Gemini (${(stat.size / 1048576).toFixed(1)} MB, limit 15 MB); saved to ${rel}`);
        parts.push({ text: `[Attached file "${name}" saved at ${rel} but too large to view]` });
        continue;
      }
      inlineTotal += stat.size;
      parts.push({ text: `[Attached file "${name}", saved in project at ${rel}]` });
      parts.push({ inlineData: { mimeType: INLINE_MIME[ext], data: fs.readFileSync(src).toString('base64') } });
      notes.push(`${name}: sent to Gemini`);
      continue;
    }
    const buf = fs.readFileSync(src);
    if (looksText(buf)) {
      const body = buf.length > MAX_TEXT ? buf.subarray(0, MAX_TEXT).toString('utf8') + '\n[…truncated]' : buf.toString('utf8');
      parts.push({ text: `[Attached file "${name}", saved in project at ${rel}]\n${body}` });
      notes.push(`${name}: sent as text`);
    } else {
      parts.push({ text: `[Attached file "${name}" saved at ${rel}. Binary format (${ext || 'unknown'}) Gemini cannot read directly; use commands to inspect or convert it if needed.]` });
      notes.push(`${name}: saved to ${rel} (binary, not readable by Gemini)`);
    }
  }
  return { parts, notes };
}

// ---------------- commands ----------------
// Auto-run only clearly harmless or routine build commands inside the project folder.
const SAFE_FIRST = new Set([
  'ls', 'dir', 'pwd', 'cat', 'type', 'head', 'tail', 'wc', 'echo', 'grep', 'rg', 'tree', 'file', 'stat', 'du',
  'mkdir', 'touch', 'unzip', 'which', 'where', 'sort', 'uniq', 'diff', 'date',
  'Get-ChildItem', 'Get-Content', 'Get-Location', 'Select-String',
]);
const SAFE_WITH_SUB = {
  npm: /^(install|i|ci|run|test|t|init|ls|list|outdated|audit|start|build|version|-v|--version)$/,
  pnpm: /^(install|i|run|test|build|ls|--version)$/,
  yarn: /^(install|run|test|build|--version)?$/,
  node: /^(--version|-v|--check|[\w./-]+\.(c|m)?js)$/,
  python: /^(--version|-V|-m|[\w./-]+\.py)$/, python3: /^(--version|-V|-m|[\w./-]+\.py)$/,
  pip: /^(list|show|--version|freeze)$/, pip3: /^(list|show|--version|freeze)$/,
  flutter: /^(pub|build|analyze|test|doctor|--version|create)$/, dart: /^(pub|analyze|format|test|run|--version)$/,
  git: /^(status|log|diff|init|add|commit|branch|show|--version)$/,
  php: /^(-v|--version|-l|[\w./-]+\.php)$/, composer: /^(install|update|dump-autoload|--version)$/,
  tsc: /.*/, eslint: /.*/, prettier: /.*/,
};
const ALWAYS_ASK = /\b(rm|rmdir|del|erase|rd|sudo|su|chmod|chown|curl|wget|ssh|scp|rsync|ftp|kill|killall|pkill|shutdown|reboot|format|mkfs|dd|launchctl|systemctl|crontab|Remove-Item|Invoke-WebRequest|iwr|Start-Process|Set-ExecutionPolicy|reg|netsh|docker|mysql|psql|mongo)\b/i;

function classifyCommand(cmd) {
  const c = String(cmd || '').trim();
  if (!c) return { safe: false, why: 'empty command' };
  if (/[`]|\$\(|>\s*\/|>>?\s*~|\.\.[\\/]|(^|\s)~\//.test(c)) return { safe: false, why: 'uses substitution or paths outside the project' };
  if (/(^|\s)(\/|[A-Za-z]:\\)/.test(c)) return { safe: false, why: 'uses an absolute path' };
  if (ALWAYS_ASK.test(c)) return { safe: false, why: 'can delete, change the system, or use the network' };
  if (/\bgit\s+(push|pull|clone|fetch|reset|clean|checkout|rebase|remote)\b/.test(c)) return { safe: false, why: 'git command that changes or syncs history' };
  if (/\bnpx\b|\bnpm\s+(publish|exec|x)\b|\bfind\b.*-(delete|exec)/.test(c)) return { safe: false, why: 'runs downloaded code or deletes files' };
  for (const seg of c.split(/&&|\|\||;|\|/)) {
    const words = seg.trim().split(/\s+/);
    if (!words[0]) continue;
    const first = words[0];
    if (SAFE_FIRST.has(first)) continue;
    const re = SAFE_WITH_SUB[first];
    if (re && re.test(words[1] || '')) continue;
    return { safe: false, why: `"${first}${words[1] ? ' ' + words[1] : ''}" is not on the auto-run list` };
  }
  return { safe: true, why: 'routine command inside the project folder' };
}

function shellFor(cmd) {
  if (process.platform === 'win32') return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', cmd] };
  return { file: '/bin/zsh', args: ['-lc', cmd] };
}

function runCommand(cmd, cwd, timeoutMs = 180000) {
  return new Promise((resolve) => {
    const { file, args } = shellFor(cmd);
    const env = { ...process.env, CI: '1', PATH: [process.env.PATH, '/usr/local/bin', '/opt/homebrew/bin'].filter(Boolean).join(path.delimiter) };
    const t0 = Date.now();
    let out = '';
    const child = spawn(file, args, { cwd, env, windowsHide: true });
    const add = (d) => { out += d.toString(); if (out.length > 60000) out = out.slice(-60000); };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const timer = setTimeout(() => { child.kill('SIGTERM'); out += `\n[stopped after ${timeoutMs / 1000}s]`; }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, output: String(e.message), ms: Date.now() - t0 }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, output: out.length > 8000 ? '…' + out.slice(-8000) : out, ms: Date.now() - t0 }); });
  });
}

module.exports = { buildAttachmentParts, classifyCommand, runCommand };
