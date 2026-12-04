// คลังไฟล์ในเครื่อง (IndexedDB) — ใช้ร่วมกันระหว่างหน้าหลักกับหน้าตารางจูน
// แต่ละไฟล์: {id, name, kind:'bin'|'xdf', size, data:ArrayBuffer, src:'upload'|'rom'|'tune', time}

const DB_NAME = 'watshop-kline';
let dbp = null;

function db() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id', autoIncrement: true });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}

function tx(mode, fn) {
  return db().then((d) => new Promise((res, rej) => {
    const t = d.transaction('files', mode);
    const out = fn(t.objectStore('files'));
    t.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
    t.onerror = () => rej(t.error);
  }));
}

export function kindOf(name, buf) {
  if (/\.(xdf|xml)$/i.test(name)) return 'xdf';
  if (buf) {
    const head = new TextDecoder('latin1').decode(new Uint8Array(buf.slice(0, 512))).replace(/\x00/g, '');
    if (/<\s*(\?xml|XDFFORMAT)/i.test(head)) return 'xdf';
  }
  return 'bin';
}

export async function addFile(name, data, src = 'upload') {
  const rec = { name, kind: kindOf(name, data), size: data.byteLength, data, src, time: Date.now() };
  const id = await tx('readwrite', (s) => s.add(rec));
  return { ...rec, id };
}

export async function listFiles() {
  const all = await tx('readonly', (s) => s.getAll());
  return (all || []).map(({ data, ...meta }) => meta).sort((a, b) => b.time - a.time);
}

export function getFile(id) {
  return tx('readonly', (s) => s.get(Number(id)));
}

export function deleteFile(id) {
  return tx('readwrite', (s) => s.delete(Number(id)));
}

export function kb(n) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? (n / 1024).toFixed(1) + ' KB' : n + ' B';
}

// ประวัติการใช้งาน (ใช้คีย์เดียวกับหน้าจูนของเกจ)
export function hist(m) {
  try {
    const h = JSON.parse(localStorage.getItem('hist') || '[]');
    h.unshift({ t: Date.now(), m });
    localStorage.setItem('hist', JSON.stringify(h.slice(0, 200)));
  } catch (_) {}
}
export function histList() {
  try { return JSON.parse(localStorage.getItem('hist') || '[]'); } catch (_) { return []; }
}
export function histClear() { try { localStorage.removeItem('hist'); } catch (_) {} }

export function download(blob, name) {
  if (window.Android && window.Android.saveFile) {   // ในแอป APK: บันทึกลง Download/WATshop
    const r = new FileReader();
    r.onload = () => window.Android.saveFile(name, blob.type || 'application/octet-stream', String(r.result).split(',')[1] || '');
    r.readAsDataURL(blob);
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}
