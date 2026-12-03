// File versions for Undo. Before the AI writes a file, the old copy is kept in
// <project>/.ai-it-team/versions/<changeId>/files/<relative path>, and manifest.json lists
// every file the change touched (existing files are restored on undo, new files go to the Trash).
const fs = require('fs');
const path = require('path');

const versionsDir = (project) => path.join(project, '.ai-it-team', 'versions');
const safeId = (id) => String(id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);

function createChangeSet(project, label) {
  const id = new Date().toISOString().replace(/[:.]/g, '-') + '-' + Math.random().toString(36).slice(2, 7);
  const dir = path.join(versionsDir(project), id);
  const entries = new Map();
  return {
    id,
    // Call before writing `full`; backs up the current file once per change.
    before(full) {
      const rel = path.relative(project, full);
      if (entries.has(rel) || rel.startsWith('..')) return;
      const existed = fs.existsSync(full) && fs.statSync(full).isFile();
      if (existed) {
        const backup = path.join(dir, 'files', rel);
        fs.mkdirSync(path.dirname(backup), { recursive: true });
        fs.copyFileSync(full, backup);
      }
      entries.set(rel, { rel, existed });
    },
    save() {
      if (!entries.size) return null;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id, label, at: new Date().toISOString(), undone: false, files: [...entries.values()] }, null, 2));
      return id;
    },
  };
}

// trash(fullPath) moves a file to the OS Trash / Recycle Bin (passed in from Electron's shell).
async function undoChange(project, changeId, trash) {
  const dir = path.join(versionsDir(project), safeId(changeId));
  const mf = path.join(dir, 'manifest.json');
  if (!fs.existsSync(mf)) throw new Error('This change has no saved versions.');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  if (m.undone) throw new Error('This change was already undone.');
  const restored = []; const removed = [];
  // Keep a copy of the current state first, so an undo can itself be recovered by hand.
  const redoDir = path.join(dir, 'before-undo');
  for (const f of m.files) {
    const full = path.join(project, f.rel);
    if (fs.existsSync(full)) { fs.mkdirSync(path.dirname(path.join(redoDir, f.rel)), { recursive: true }); fs.copyFileSync(full, path.join(redoDir, f.rel)); }
    if (f.existed) {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.copyFileSync(path.join(dir, 'files', f.rel), full);
      restored.push(f.rel);
    } else if (fs.existsSync(full)) {
      await trash(full);
      removed.push(f.rel);
    }
  }
  m.undone = true; m.undoneAt = new Date().toISOString();
  fs.writeFileSync(mf, JSON.stringify(m, null, 2));
  return { restored, removed };
}

module.exports = { createChangeSet, undoChange };
