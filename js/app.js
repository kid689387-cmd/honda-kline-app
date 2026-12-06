import { FtdiPort, AndroidFtdiPort } from './ftdi.js';
import { HondaKLine, SimPort, hex, dtcDescribe } from './kline.js';
import { addFile, listFiles, getFile, deleteFile, kb, hist, histList, histClear, download } from './lib.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ls = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify(v)); } catch (_) { return null; } };

let port = null, ecu = null, ecmId = '';
let live = false, rec = false;
const rows = [];
let scanResult = [];
let flashFileId = ls('flashFile');
const rom = { on: false, stop: false, pct: 0, addr: 0, size: 0, msg: '', file: '' };

// ---------- ทั่วไป ----------
function toast(msg, err = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = 'toast'), 2600);
}
function timeStr(t) {
  const d = new Date(t), z = (n) => String(n).padStart(2, '0');
  return `${z(d.getDate())}/${z(d.getMonth() + 1)} ${z(d.getHours())}:${z(d.getMinutes())}`;
}
function log(m) { hist(m); drawHistory(); }

// ป้องกันส่งคำสั่งซ้อนกันบนสายเดียว
let chain = Promise.resolve();
function exclusive(fn) { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; }

// ---------- หน้า ----------
let page = 'home';
function go(p) {
  if (p === 'more') { $('more').classList.add('on'); return; }
  $('more').classList.remove('on');
  if (p === 'rom') { go('flash'); setTimeout(() => $('romCard').scrollIntoView({ behavior: 'smooth' }), 50); return; }
  page = p;
  document.body.classList.toggle('pg-tune', p === 'tune');
  document.querySelectorAll('.page').forEach((s) => s.classList.toggle('on', s.id === 'p-' + p));
  const mainTabs = ['home', 'files', 'flash', 'analyze'];
  const navP = p === 'dash' ? 'analyze' : p;
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.p === navP || (b.dataset.p === 'more' && !mainTabs.includes(navP))));
  $('pageName').textContent = $('p-' + p).dataset.name;
  window.scrollTo(0, 0);
  if (p !== 'tune') tuneFeed = false;
  if (p === 'tune' && !$('tuneFrame').getAttribute('src')) $('tuneFrame').src = 'tune/index.html';
  if (p === 'files') drawFiles();
  if (p === 'history') drawHistory();
  if (p === 'flash') drawFlash();
  history.replaceState(null, '', '#' + p);
}
document.querySelectorAll('[data-p]').forEach((b) => b.addEventListener('click', () => go(b.dataset.p)));
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
$('more').addEventListener('click', (e) => { if (e.target === $('more')) $('more').classList.remove('on'); });

// ---------- ตั้งค่า ----------
const S = Object.assign({ accent: 'blue', dark: false, liveTable: '17', pollMs: '100', rpmMax: '12000', sim: false }, ls('settings') || {});
function applySettings() {
  document.documentElement.dataset.accent = S.accent;
  document.documentElement.dataset.dark = S.dark ? '1' : '';
  document.querySelectorAll('#accent button').forEach((b) => b.classList.toggle('on', b.dataset.c === S.accent));
  $('dark').checked = S.dark; $('simMode').checked = S.sim;
  $('liveTable').value = S.liveTable; $('pollMs').value = S.pollMs; $('rpmMax').value = S.rpmMax;
  document.querySelector('meta[name=theme-color]').content = S.dark ? '#141a25' : '#ffffff';
}
function saveSettings() { ls('settings', S); applySettings(); }
document.querySelectorAll('#accent button').forEach((b) => b.addEventListener('click', () => { S.accent = b.dataset.c; saveSettings(); }));
$('dark').addEventListener('change', () => { S.dark = $('dark').checked; saveSettings(); });
$('simMode').addEventListener('change', () => { S.sim = $('simMode').checked; saveSettings(); });
for (const k of ['liveTable', 'pollMs', 'rpmMax']) $(k).addEventListener('change', () => { S[k] = $(k).value; saveSettings(); buildGauges(); });
applySettings();

// ---------- คอนโซล ----------
const con = $('console');
function conLine(kind, bytes) {
  if (page !== 'tools') return;
  const line = document.createElement('div');
  line.className = kind === 'TX' ? 'tx' : kind === 'RX' ? 'rx' : 'er';
  line.textContent = `${kind} ${Array.isArray(bytes) ? hex(bytes) : bytes}`;
  con.appendChild(line);
  while (con.childNodes.length > 300) con.removeChild(con.firstChild);
  con.scrollTop = con.scrollHeight;
}

// ---------- เชื่อมต่อ ----------
function setConn(state, sub) {
  const ring = $('ring'), pill = $('pill'), btn = $('btnConnect');
  ring.className = 'ring' + (state === 'ok' ? ' ok' : state === 'busy' ? ' busy' : '');
  const sim = S.sim && state === 'ok';
  $('connTitle').textContent = state === 'ok' ? 'เชื่อมต่อแล้ว' : state === 'busy' ? 'กำลังเชื่อมต่อ…' : 'พร้อมเชื่อมต่อ';
  $('connSub').textContent = sub || (state === 'ok' ? (sim ? 'โหมดจำลอง' : 'สาย FTDI · 10400 bps') : 'เสียบสาย FTDI เข้ามือถือ (OTG) แล้วกดเชื่อมต่อ');
  pill.textContent = state === 'ok' ? (sim ? 'จำลอง' : 'เชื่อมต่อแล้ว') : state === 'busy' ? 'กำลังต่อ…' : 'ยังไม่เชื่อมต่อ';
  pill.className = 'pill' + (state === 'ok' ? (sim ? ' sim' : ' ok') : '');
  btn.textContent = state === 'ok' ? 'ตัดการเชื่อมต่อ' : 'เชื่อมต่อ ECU';
  btn.disabled = state === 'busy';
  drawFlash();
}

async function connect() {
  if (ecu) return disconnect();
  try {
    if (S.sim) port = new SimPort();
    else {
      const Port = AndroidFtdiPort.supported() ? AndroidFtdiPort : FtdiPort;
      if (!Port.supported()) { toast('เบราว์เซอร์นี้ไม่รองรับ WebUSB ใช้ Chrome บน Android หรือแอป APK', true); return; }
      port = new Port();
      port.onDisconnect = () => { toast('สายหลุด', true); cleanup('สายหลุด'); };
      setConn('busy', 'เลือกสาย FTDI จากรายการ');
      await port.requestAndOpen();
    }
    ecu = new HondaKLine(port, conLine);
    setConn('busy', 'กำลังปลุก ECU…');
    await exclusive(() => ecu.connect());
    setConn('ok');
    try { ecmId = await exclusive(() => ecu.readEcmId()); } catch (_) { ecmId = ''; }
    showEcm();
    log('เชื่อมต่อ ECU' + (S.sim ? ' (จำลอง)' : '') + (ecmId ? ' · ' + ecmId : ''));
  } catch (e) {
    const msg = e.name === 'NotFoundError' ? 'ยังไม่ได้เลือกสาย' : (e.message || String(e));
    await cleanup(msg);
    if (e.name !== 'NotFoundError') toast(msg, true);
  }
}
async function cleanup(sub) {
  live = false; rom.stop = true; tuneFeed = false;
  liveBtns();
  if (port) { try { await port.close(); } catch (_) {} }
  port = null; ecu = null; ecmId = '';
  showEcm();
  setConn('idle', sub);
  releaseWake();
}
async function disconnect() { await cleanup(); }
$('btnConnect').addEventListener('click', connect);
$('pill').addEventListener('click', () => go('home'));

function need() {
  if (!ecu) { toast('กด เชื่อมต่อ ECU ที่หน้าหลักก่อน', true); return false; }
  if (rom.on) { toast('กำลังดูดรอมอยู่ รอให้เสร็จหรือกดหยุดก่อน', true); return false; }
  return true;
}
function showEcm() {
  $('ecmId').textContent = ecmId || '—';
  $('ecmId2').textContent = ecmId || '—';
  $('fEcm').textContent = ecmId || '—';
}

// ---------- งานล่าสุด / ประวัติ ----------
function histHtml(list) {
  return list.length ? list.map((h) => `<div class="h"><time>${timeStr(h.t)}</time><span>${esc(h.m)}</span></div>`).join('')
    : '<p class="empty">ยังไม่มีประวัติ</p>';
}
function drawHistory() {
  const h = histList();
  $('recent').innerHTML = histHtml(h.slice(0, 5));
  $('histList').innerHTML = histHtml(h);
}
$('btnHistClear').addEventListener('click', () => { if (confirm('ล้างประวัติทั้งหมด?')) { histClear(); drawHistory(); } });

// ---------- ไฟล์ ----------
let libFilter = 'all';
$('fileIn').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  for (const f of files) {
    const rec = await addFile(f.name, await f.arrayBuffer(), 'upload');
    log(`เพิ่มไฟล์ ${f.name} (${kb(rec.size)})`);
  }
  e.target.value = '';
  if (files.length) toast(`เพิ่ม ${files.length} ไฟล์แล้ว`);
  drawFiles();
});
document.querySelectorAll('#libSeg button').forEach((b) => b.addEventListener('click', () => {
  libFilter = b.dataset.k;
  document.querySelectorAll('#libSeg button').forEach((x) => x.classList.toggle('on', x === b));
  drawFiles();
}));
async function drawFiles() {
  let all = [];
  try { all = await listFiles(); } catch (_) {}
  const list = all.filter((f) => libFilter === 'all' || (libFilter === 'rom' ? f.src === 'rom' : f.kind === libFilter));
  $('libCount').textContent = `${all.length} ไฟล์`;
  $('libList').innerHTML = list.length ? list.map((f) => {
    const cls = f.src === 'rom' ? 'rom' : f.kind;
    const label = f.src === 'rom' ? 'ROM' : f.kind.toUpperCase();
    const src = { upload: 'จากเครื่อง', rom: 'ดูดจากกล่อง', tune: 'จากตารางจูน' }[f.src] || '';
    return `<div class="f${f.id === flashFileId ? ' sel' : ''}" data-id="${f.id}">
      <span class="ic ${cls}">${label}</span>
      <span class="t"><b>${esc(f.name)}</b><small>${kb(f.size)} · ${src} · ${timeStr(f.time)}</small></span>
      <span class="act">${f.kind === 'bin' ? '<button data-a="flash" title="ใช้ไฟล์นี้แฟลช">⚡</button>' : ''}<button data-a="tune" title="เปิดในตารางจูน">📊</button><button data-a="dl" title="ดาวน์โหลด">⤓</button><button data-a="del" title="ลบ">🗑</button></span>
    </div>`;
  }).join('') : '<p class="empty">ยังไม่มีไฟล์</p>';
}
$('libList').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-a]');
  if (!b) return;
  const id = Number(b.closest('.f').dataset.id);
  const f = await getFile(id);
  if (!f) return;
  if (b.dataset.a === 'del') {
    if (!confirm(`ลบ ${f.name}?`)) return;
    await deleteFile(id);
    if (flashFileId === id) { flashFileId = null; ls('flashFile', null); }
    drawFiles();
  } else if (b.dataset.a === 'dl') {
    download(new Blob([f.data]), f.name);
  } else if (b.dataset.a === 'flash') {
    flashFileId = id; ls('flashFile', id);
    toast(`เลือก ${f.name} สำหรับแฟลช`);
    go('flash');
  } else if (b.dataset.a === 'tune') {
    go('tune');
    openInTune(f);
  }
});
function openInTune(f) {
  const fr = $('tuneFrame');
  let tries = 0;
  const send = () => {
    const w = fr.contentWindow;
    if (!w || !w.setBin || !w.openXdf) { if (++tries < 50) setTimeout(send, 200); return; }
    if (f.kind === 'xdf') w.openXdf(f.data, f.name); else w.setBin(f.data, f.name);
  };
  send();
}

// ---------- แฟลช ----------
async function drawFlash() {
  let f = null;
  if (flashFileId != null) { try { f = await getFile(flashFileId); } catch (_) {} if (!f) flashFileId = null; }
  $('fState').textContent = ecu ? (S.sim ? 'เชื่อมต่อแล้ว (จำลอง)' : 'เชื่อมต่อแล้ว') : 'ยังไม่เชื่อมต่อ';
  $('fFile').textContent = f ? `${f.name} (${kb(f.size)})` : '—';
  const st = document.querySelectorAll('#steps .st');
  const done = [!!ecu, !!f, false];
  const cur = done.indexOf(false);
  st.forEach((s, i) => { s.className = 'st' + (done[i] ? ' done' : i === cur ? ' cur' : ''); });
  $('fMsg').textContent = !ecu ? 'ยังไม่เชื่อมต่อ — ไปหน้าหลักเพื่อเชื่อมต่อก่อน'
    : !f ? 'เลือกไฟล์ .bin ที่หน้า ไฟล์ (กดปุ่ม ⚡ ที่ไฟล์)'
    : 'พร้อมแล้ว แต่การเขียนลงกล่องยังปิดไว้เพื่อความปลอดภัย';
}

// ---------- ดูดรอม ----------
function romUi() {
  $('romProg').style.width = rom.pct + '%';
  $('romMsg').textContent = rom.msg || 'ไฟล์ที่ได้จะเก็บไว้ในคลังไฟล์ (หน้า ไฟล์)';
  $('btnRom').disabled = rom.on;
  $('btnRomStop').disabled = !rom.on;
}
async function romRun(size) {
  if (!need()) return 'ยังไม่ได้เชื่อมต่อ';
  live = false;
  const STEP = 12;
  Object.assign(rom, { on: true, stop: false, pct: 0, addr: 0, size, file: '', msg: 'กำลังทดสอบคำสั่งอ่านรอม…' });
  romUi();
  try { await exclusive(() => ecu.readRom(0, STEP)); } catch (e) {
    Object.assign(rom, { on: false, msg: `กล่องนี้ไม่ตอบคำสั่งอ่านรอม (${e.message}) — รุ่นนี้อาจต้องปลดล็อกก่อน` });
    romUi(); return rom.msg;
  }
  const buf = new Uint8Array(size);
  let miss = 0, failed = false;
  const t0 = performance.now();
  log(`เริ่มดูดรอม ${size / 1024} KB`);
  while (rom.addr < size && !rom.stop && ecu) {
    const want = Math.min(STEP, size - rom.addr);
    try {
      const d = await exclusive(() => ecu.readRom(rom.addr, want));
      buf.set(d, rom.addr); rom.addr += want; miss = 0;
    } catch (_) {
      if (++miss >= 6) {
        miss = 0;
        try { await exclusive(() => ecu.wakePing()); } catch (e) { failed = true; break; }
      }
    }
    rom.pct = Math.floor((rom.addr * 100) / size);
    const sec = (performance.now() - t0) / 1000, left = rom.addr ? sec * (size - rom.addr) / rom.addr : 0;
    rom.msg = `กำลังอ่าน… ${rom.pct}% (${Math.round(rom.addr / 1024)} / ${size / 1024} KB) · เหลือ ~${Math.ceil(left / 60)} นาที`;
    if ((rom.addr & 0x3ff) < want) romUi();
  }
  rom.on = false;
  if (rom.addr > 0) {
    const name = `rom_${(ecmId || 'ecu').replace(/\s+/g, '')}_${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}${rom.addr < size ? '_partial' : ''}.bin`;
    const r = await addFile(name, buf.slice(0, rom.addr).buffer, 'rom');
    rom.file = 'lib:' + r.id;
    if (rom.addr >= size) rom.pct = 100;
    rom.msg = (rom.addr >= size ? `สำเร็จ ได้ไฟล์ ${size / 1024} KB`
      : failed ? `ECU หยุดตอบที่ ${Math.round(rom.addr / 1024)} KB (ไฟล์ไม่สมบูรณ์)`
      : `หยุดที่ ${Math.round(rom.addr / 1024)} KB (ไฟล์ไม่สมบูรณ์)`) + ` · เก็บเป็น ${name}`;
  } else rom.msg = failed ? 'ECU หยุดตอบ' : 'ยกเลิก';
  log('ดูดรอม: ' + rom.msg);
  romUi(); drawFiles();
  return rom.msg;
}
$('btnRom').addEventListener('click', () => romRun(Number($('romSize').value)));
$('btnRomStop').addEventListener('click', () => { rom.stop = true; });

// ---------- เกจเรียลไทม์ ----------
const G = [
  { k: 'rpm', n: 'รอบเครื่อง', u: 'rpm', d: 0, max: () => +S.rpmMax, hot: (v) => v >= +S.rpmMax * 0.85 },
  { k: 'ect', n: 'อุณหภูมิน้ำ', u: '°C', d: 0, max: () => 130, hot: (v) => v >= 105 },
  { k: 'tps', n: 'ลิ้นเร่ง', u: '%', d: 0, max: () => 100 },
  { k: 'tpsV', n: 'TPS', u: 'V', d: 2, max: () => 5 },
  { k: 'batt', n: 'แรงดันไฟ', u: 'V', d: 1, max: () => 16, hot: (v) => v < 11.8 || v > 15.2 },
  { k: 'map', n: 'MAP', u: 'kPa', d: 0, max: () => 110 },
  { k: 'iat', n: 'อุณหภูมิอากาศ', u: '°C', d: 0, max: () => 80, hot: (v) => v >= 60 },
  { k: 'speed', n: 'ความเร็ว', u: 'km/h', d: 0, max: () => 160 },
  { k: 'inj', n: 'หัวฉีด', u: 'ms', d: 2, max: () => 12 },
  { k: 'ign', n: 'องศาไฟ', u: '°', d: 1, max: () => 50 },
];
function buildGauges() {
  $('gDigital').innerHTML = G.map((g) => `<div class="g na" id="g-${g.k}"><div class="h"><span class="n">${g.n}</span><span class="v">--<small>${g.u}</small></span></div><div class="bar"><i></i></div></div>`).join('');
  const dial = (g, big) => `<div class="dial${big ? ' big' : ''}" id="a-${g.k}"><svg viewBox="0 0 200 120">
    <path d="M20 110 A80 80 0 0 1 180 110" fill="none" stroke="var(--line)" stroke-width="14" stroke-linecap="round"/>
    <path class="av" d="M20 110 A80 80 0 0 1 180 110" pathLength="100" fill="none" stroke="var(--ac)" stroke-width="14" stroke-linecap="round" stroke-dasharray="0 100" stroke-opacity="0"/>
    <text x="100" y="${big ? 98 : 88}" text-anchor="middle" font-size="${big ? 40 : 36}" font-weight="800" fill="currentColor">--</text></svg>
    <div class="dn">${g.n} (${g.u})</div></div>`;
  // หน้าเกจอนาล็อก: รอบใหญ่ + อุณหภูมิน้ำ / องศาไฟ / หัวฉีด แล้วตามด้วยที่เหลือ
  const order = ['ect', 'ign', 'inj', 'tps', 'tpsV', 'batt', 'map', 'iat', 'speed'];
  $('gAnalog').innerHTML = dial(G[0], true) + order.map((k) => dial(G.find((g) => g.k === k))).join('');
}
// ปุ่ม ดิจิทัล/อนาล็อก = สลับหน้า
document.querySelectorAll('#gMode button, #gMode2 button').forEach((b) => b.addEventListener('click', () => go(b.dataset.m === 'a' ? 'dash' : 'analyze')));
buildGauges();

function showLive(d) {
  for (const g of G) {
    const v = d[g.k];
    const has = v != null && !isNaN(v);
    const pct = has ? Math.max(0, Math.min(100, (v / g.max()) * 100)) : 0;
    const hot = has && g.hot && g.hot(v);
    const el = $('g-' + g.k);
    el.className = 'g' + (has ? '' : ' na') + (hot ? ' hot' : '');
    el.querySelector('.v').innerHTML = `${has ? Number(v).toFixed(g.d) : '--'}<small>${g.u}</small>`;
    el.querySelector('.bar i').style.width = pct + '%';
    const a = $('a-' + g.k);
    if (a) {
      a.querySelector('.av').setAttribute('stroke-dasharray', `${pct} 100`);
      a.querySelector('.av').setAttribute('stroke-opacity', pct > 0.5 ? '1' : '0');
      a.querySelector('.av').setAttribute('stroke', hot ? 'var(--red)' : 'var(--ac)');
      a.querySelector('text').textContent = has ? Number(v).toFixed(g.d) : '--';
    }
  }
  // ส่งค่าสดให้ตารางจูน (ไฮไลต์ช่อง LIVE)
  const fr = $('tuneFrame');
  if (fr.getAttribute('src') && fr.contentWindow) {
    fr.contentWindow.postMessage({ type: 'live', j: { valid: true, d: { rpm: d.rpm, tps: d.tps, map: d.map, ect: d.ect, iat: d.iat, bat: d.batt } } }, location.origin);
  }
}

let wakeLock = null;
async function keepAwake() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch (_) {} }
function releaseWake() { try { wakeLock?.release(); } catch (_) {} wakeLock = null; }

async function liveLoop() {
  let n = 0, t0 = performance.now(), fails = 0;
  while (live && ecu) {
    try {
      const d = await exclusive(() => ecu.readLive(parseInt(S.liveTable, 10)));
      fails = 0; showLive(d); n++;
      if (rec) rows.push([new Date().toISOString(), d.rpm, d.tps.toFixed(1), d.tpsV.toFixed(2), d.speed, d.ect, d.iat, d.map, d.batt.toFixed(1), hex(d.raw)]);
    } catch (e) {
      if (++fails >= 5) { toast('อ่านค่าไม่ได้: ' + e.message, true); live = false; break; }
    }
    const el = performance.now() - t0;
    if (el > 1000) { $('rate').textContent = $('rate2').textContent = `${(n * 1000 / el).toFixed(1)} ครั้ง/วิ${rec ? ` · บันทึก ${rows.length} แถว` : ''}`; n = 0; t0 = performance.now(); }
    await new Promise((r) => setTimeout(r, parseInt(S.pollMs, 10)));
  }
  liveBtns();
  releaseWake();
}
function liveBtns() { $('btnLive').textContent = $('btnLive2').textContent = live ? 'หยุด' : 'เริ่มอ่านค่าสด'; }
function toggleLive() {
  if (!live && !need()) return;
  live = !live;
  liveBtns();
  if (live) { keepAwake(); liveLoop(); }
}
$('btnLive').addEventListener('click', toggleLive);
$('btnLive2').addEventListener('click', toggleLive);
$('btnRec').addEventListener('click', () => {
  rec = !rec;
  $('btnRec').className = 'btn ' + (rec ? 'rec' : 'ghost');
  $('btnRec').textContent = rec ? '■ หยุดบันทึก' : '● บันทึก';
  if (rec) { rows.length = 0; if (!live) toast('กด เริ่มอ่านค่าสด ด้วย'); }
  else if (rows.length) log(`บันทึกค่าสด ${rows.length} แถว`);
});
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
$('btnCsv').addEventListener('click', () => {
  if (!rows.length) return toast('ยังไม่มีข้อมูลบันทึก', true);
  const head = 'time,rpm,tps_pct,tps_v,speed_kmh,ect_c,iat_c,map_kpa,batt_v,raw\n';
  download(new Blob(['﻿' + head + rows.map((r) => r.join(',')).join('\n')], { type: 'text/csv' }), `log-${stamp()}.csv`);
});

// ---------- DTC ----------
function readDtc(past) { return exclusive(() => ecu.readDtc(past)); }
function clearDtc() { return exclusive(() => ecu.clearDtc()); }
$('btnDtc').addEventListener('click', async () => {
  if (!need()) return;
  const box = $('dtcList');
  box.innerHTML = '<p class="empty">กำลังอ่าน…</p>';
  try {
    const codes = await readDtc($('dtcPast').checked);
    log(codes.length ? `อ่านรหัสปัญหา: ${codes.join(', ')}` : 'อ่านรหัสปัญหา: ไม่มี');
    if (!codes.length) { box.innerHTML = '<p class="none">✓ ไม่มีรหัสปัญหา</p>'; return; }
    box.innerHTML = codes.map((c) => {
      const [m, s] = c.split('-').map(Number);
      return `<div class="d"><b>${m}-${s}</b><span>${esc(dtcDescribe(c))}</span></div>`;
    }).join('');
  } catch (e) {
    box.innerHTML = `<p class="empty">อ่านไม่สำเร็จ: ${esc(e.message)}</p>`;
  }
});
$('btnClear').addEventListener('click', async () => {
  if (!need()) return;
  if (!confirm('ล้างรหัสปัญหาทั้งหมดใน ECU?')) return;
  try {
    const ok = await clearDtc();
    toast(ok ? 'ล้างรหัสแล้ว' : 'ECU ไม่ยืนยันการล้าง', !ok);
    log(ok ? 'ล้างรหัสปัญหา' : 'ล้างรหัสปัญหา: ECU ไม่ยืนยัน');
    if (ok) $('btnDtc').click();
  } catch (e) { toast(e.message, true); }
});

// ---------- เครื่องมือ ----------
$('btnId').addEventListener('click', async () => {
  if (!need()) return;
  try { ecmId = await exclusive(() => ecu.readEcmId()); showEcm(); } catch (e) { toast(e.message, true); }
});
$('btnRaw').addEventListener('click', async () => {
  if (!need()) return;
  const bytes = $('rawIn').value.trim().split(/[\s,]+/).filter(Boolean).map((x) => parseInt(x, 16));
  if (bytes.length < 2 || bytes.some((b) => isNaN(b) || b < 0 || b > 255)) return toast('ใส่ hex อย่างน้อย 2 ไบต์', true);
  if (bytes[0] !== 0x72 && bytes[0] !== 0xfe) return toast('คอนโซลส่งได้เฉพาะคำสั่งอ่าน (72 / FE)', true);
  try { await exclusive(() => ecu.raw(bytes)); } catch (e) { conLine('ER', e.message); }
});
$('btnScan').addEventListener('click', async () => {
  if (!need()) return;
  live = false; scanResult = [];
  const btn = $('btnScan'); btn.disabled = true;
  for (let t = 0; t <= 0xff && ecu; t++) {
    btn.textContent = `สแกน 0x${t.toString(16).padStart(2, '0')}…`;
    try {
      const d = await exclusive(() => ecu.readTable(t));
      scanResult.push(`0x${t.toString(16).padStart(2, '0')},${d.length},${hex(d)}`);
    } catch (_) {}
  }
  btn.disabled = false; btn.textContent = 'สแกนตาราง 0x00–0xFF';
  toast(`พบ ${scanResult.length} ตาราง`);
  log(`สแกนตาราง พบ ${scanResult.length} ตาราง`);
});
$('btnScanSave').addEventListener('click', () => {
  if (!scanResult.length) return toast('ยังไม่ได้สแกน', true);
  download(new Blob(['table,len,data\n' + scanResult.join('\n')], { type: 'text/csv' }), `tables-${stamp()}.csv`);
});

// ---------- ให้หน้าตารางจูน (iframe) เรียกใช้ ----------
let tuneFeed = false;
async function tuneFeedLoop() {
  while (tuneFeed && ecu) {
    try {
      const d = await exclusive(() => ecu.readLive(parseInt(S.liveTable, 10)));
      const fr = $('tuneFrame');
      if (fr.contentWindow) fr.contentWindow.postMessage({ type: 'live', j: { valid: true, d: { rpm: d.rpm, tps: d.tps, load: d.tps, map: d.map, afr: null, ect: d.ect, iat: d.iat, inj: d.inj, ign: d.ign, batt: d.batt } } }, location.origin);
    } catch (_) {}
    await new Promise((r) => setTimeout(r, parseInt(S.pollMs, 10)));
  }
}

window.KAPP = {
  liveFeed: (on) => {
    if (on) { if (!ecu) { toast('เปิดเรียลไทม์ไม่ได้: ยังไม่ได้เชื่อมต่อ ECU', true); return; } if (!tuneFeed) { tuneFeed = true; keepAwake(); tuneFeedLoop(); } }
    else { tuneFeed = false; }
  },
  readDtc: (past) => (ecu ? readDtc(past) : Promise.reject(new Error('ยังไม่ได้เชื่อมต่อ ECU'))),
  clearDtc: () => (ecu ? clearDtc() : Promise.reject(new Error('ยังไม่ได้เชื่อมต่อ ECU'))),
  romStart: (size) => { if (!ecu) return 'ยังไม่ได้เชื่อมต่อ ECU (หน้าหลัก)'; if (rom.on) return 'กำลังดูดรอมอยู่'; romRun(size); return 'เริ่มดูดรอม…'; },
  romStop: () => { rom.stop = true; },
  romState: () => ({ ...rom }),
  refreshFiles: () => drawFiles(),
};

// ---------- เริ่ม ----------
drawHistory();
setConn('idle');
romUi();
const startPage = location.hash.slice(1);
if (startPage && $('p-' + startPage)) go(startPage);
if (!window.Android && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// ปุ่มย้อนกลับของมือถือ (ในแอป APK)
window.appBack = () => {
  if ($('more').classList.contains('on')) { $('more').classList.remove('on'); return true; }
  if (page !== 'home') { go('home'); return true; }
  return false;
};
