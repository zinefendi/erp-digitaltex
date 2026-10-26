// Project storage: IndexedDB (standalone / guests) or WordPress REST (logged-in users)
const DB = 'patron-studio', OS = 'projects';
function idb() {
  return new Promise((res, rej) => { const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore(OS, { keyPath: 'id' }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function tx(mode, fn) { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction(OS, mode); const s = t.objectStore(OS); const out = fn(s); t.oncomplete = () => res(out && out.result !== undefined ? out.result : out); t.onerror = () => rej(t.error); }); }

export class LocalStore {
  async list() { const all = await tx('readonly', (s) => s.getAll()); return (all || []).map(({ data, ...m }) => m).sort((a, b) => b.updated - a.updated); }
  async get(id) { return tx('readonly', (s) => s.get(id)); }
  async save(p) { p.updated = Date.now(); await tx('readwrite', (s) => s.put(p)); return p; }
  async remove(id) { await tx('readwrite', (s) => s.delete(id)); }
}

export class WPStore {
  constructor(cfg) { this.cfg = cfg; }
  async req(path, opts = {}) {
    const r = this.api ? await this.api(this.cfg.restUrl + path, opts) : await fetch(this.cfg.restUrl + path, { ...opts, headers: { 'Content-Type': 'application/json', 'X-WP-Nonce': this.cfg.nonce, ...(opts.headers || {}) }, credentials: 'same-origin' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || 'Erreur serveur ' + r.status);
    return j;
  }
  list() { return this.req('/designs'); }
  get(id) { return this.req('/designs/' + id); }
  async save(p) { const j = await this.req('/designs' + (p.remoteId ? '/' + p.remoteId : ''), { method: 'POST', body: JSON.stringify(p) }); p.remoteId = j.id; p.id = String(j.id); return p; }
  remove(id) { return this.req('/designs/' + id, { method: 'DELETE' }); }
}
