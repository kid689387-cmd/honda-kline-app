import { FtdiPort } from './ftdi.js';
import { HondaKLine, SimPort, hex, dtcDescribe } from './kline.js';

const $ = (id) => document.getElementById(id);
let port = null;
let ecu = null;
let live = false;
let rec = false;
const rows = [];
let scanResult = [];

// ---------- UI helpers ----------
function toast(msg, err = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = 'toast'), 2500);
}
function setStatus(msg, cls = '') { const s = $('status'); s.textContent = msg; s.className = cls; }

const con = $('console');
function logLine(kind, bytes) {
  const line = document.createElement('div');
  line.className = kind === 'TX' ? 'tx' : kind === 'RX' ? 'rx' : 'er';
  line.textContent = `${kind} ${Array.isArray(bytes) ? hex(bytes) : bytes}`;
  con.appendChild(line);
  while (con.childNodes.length > 300) con.removeChild(con.firstChild);
  con.scrollTop = con.scrollHeight;
}
let consoleOn = false; // ไม่ log ตอนอ่านค่าสดต่อเนื่อง จะได้ไม่รก

// ป้องกันส่งคำสั่งซ้อนกันบนสายเดียว
let chain = Promise.resolve();
function exclusive(fn) {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
}

// ---------- แท็บ ----------
document.querySelectorAll('.bottom button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.bottom button').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
  consoleOn = b.dataset.tab === 'tools';
}));

// ---------- เชื่อมต่อ ----------
async function connect() {
  if (ecu) return disconnect();
  try {
    if ($('simMode').checked) {
      port = new SimPort();
    } else {
      if (!FtdiPort.supported()) {
        toast('เบราว์เซอร์นี้ไม่รองรับ WebUSB ใช้ Chrome บน Android', true);
        return;
      }
      port = new FtdiPort();
      port.onDisconnect = () => { toast('สายหลุด', true); cleanup(); };
      setStatus('เลือกสาย FTDI…');
      await port.requestAndOpen();
    }
    ecu = new HondaKLine(port, (k, b) => consoleOn && logLine(k, b));
    setStatus('กำลังปลุก ECU…');
    await exclusive(() => ecu.connect());
    setStatus($('simMode').checked ? 'เชื่อมต่อแล้ว (จำลอง)' : 'เชื่อมต่อ ECU แล้ว', 'ok');
    $('btnConnect').textContent = 'ตัดสาย';
    try { $('ecmId').textContent = await exclusive(() => ecu.readEcmId()); } catch (_) {}
  } catch (e) {
    setStatus(e.message || String(e), 'err');
    if (e.name !== 'NotFoundError') toast(e.message || String(e), true);
    await cleanup();
  }
}
async function cleanup() {
  live = false;
  $('btnLive').textContent = 'เริ่มอ่านค่าสด';
  if (port) { try { await port.close(); } catch (_) {} }
  port = null; ecu = null;
  $('btnConnect').textContent = 'เชื่อมต่อ';
  releaseWake();
}
async function disconnect() { await cleanup(); setStatus('ยังไม่เชื่อมต่อ'); }
$('btnConnect').addEventListener('click', connect);

function need() {
  if (!ecu) { toast('กด เชื่อมต่อ ก่อน', true); return false; }
  return true;
}

// ---------- ค่าสด ----------
function showLive(d) {
  $('vRpm').textContent = d.rpm;
  const pct = Math.min(100, (d.rpm / 10000) * 100);
  const arc = $('rpmArc');
  arc.style.strokeDasharray = `${pct} 100`;
  arc.classList.toggle('hot', pct >= 80);
  $('vTps').textContent = d.tps.toFixed(0);
  $('vSpeed').textContent = d.speed;
  $('vEct').textContent = d.ect;
  $('vIat').textContent = d.iat;
  $('vMap').textContent = d.map;
  $('vBatt').textContent = d.batt.toFixed(1);
  $('liveRaw').textContent = hex(d.raw);
  $('volts').innerHTML =
    `<span>TPS ${d.tpsV.toFixed(2)} V</span><span>ECT ${d.ectV.toFixed(2)} V</span>` +
    `<span>IAT ${d.iatV.toFixed(2)} V</span><span>MAP ${d.mapV.toFixed(2)} V</span>`;
}

let wakeLock = null;
async function keepAwake() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch (_) {} }
function releaseWake() { try { wakeLock?.release(); } catch (_) {} wakeLock = null; }

async function liveLoop() {
  let n = 0, t0 = performance.now(), fails = 0;
  while (live && ecu) {
    const table = parseInt($('liveTable').value, 10);
    try {
      const d = await exclusive(() => ecu.readLive(table));
      fails = 0;
      showLive(d);
      if (rec) addRow(d);
      n++;
    } catch (e) {
      if (++fails >= 5) { toast('อ่านค่าไม่ได้: ' + e.message, true); live = false; break; }
    }
    const el = performance.now() - t0;
    if (el > 1000) { $('rate').textContent = `${(n * 1000 / el).toFixed(1)} ครั้ง/วิ`; n = 0; t0 = performance.now(); }
    await new Promise((r) => setTimeout(r, parseInt($('pollMs').value, 10)));
  }
  $('btnLive').textContent = 'เริ่มอ่านค่าสด';
  releaseWake();
}
$('btnLive').addEventListener('click', () => {
  if (!need()) return;
  live = !live;
  $('btnLive').textContent = live ? 'หยุด' : 'เริ่มอ่านค่าสด';
  if (live) { keepAwake(); liveLoop(); }
});

// ---------- รหัสเสีย ----------
$('btnDtc').addEventListener('click', async () => {
  if (!need()) return;
  const box = $('dtcList');
  box.innerHTML = '<p class="muted">กำลังอ่าน…</p>';
  try {
    const codes = await exclusive(() => ecu.readDtc($('dtcPast').checked));
    if (!codes.length) { box.innerHTML = '<p class="none">✓ ไม่มีรหัสเสีย</p>'; return; }
    box.innerHTML = '';
    for (const c of codes) {
      const [m, s] = c.split('-').map(Number);
      const div = document.createElement('div');
      div.className = 'dtc';
      div.innerHTML = `<b>${m}-${s}</b><span></span>`;
      div.querySelector('span').textContent = dtcDescribe(c);
      box.appendChild(div);
    }
  } catch (e) {
    box.innerHTML = '';
    const p = document.createElement('p'); p.className = 'muted'; p.textContent = 'อ่านไม่สำเร็จ: ' + e.message;
    box.appendChild(p);
  }
});
$('btnClear').addEventListener('click', async () => {
  if (!need()) return;
  if (!confirm('ลบรหัสเสียทั้งหมดใน ECU?')) return;
  try {
    const ok = await exclusive(() => ecu.clearDtc());
    toast(ok ? 'ลบรหัสเสียแล้ว' : 'ECU ไม่ยืนยันการลบ', !ok);
    if (ok) $('btnDtc').click();
  } catch (e) { toast(e.message, true); }
});

// ---------- บันทึก ----------
function addRow(d) {
  rows.push([new Date().toISOString(), d.rpm, d.tps.toFixed(1), d.speed, d.ect, d.iat, d.map, d.batt.toFixed(1), hex(d.raw)]);
  $('recInfo').textContent = `${rows.length} แถว`;
  if (rows.length % 5 === 0) drawChart();
}
$('btnRec').addEventListener('click', () => {
  rec = !rec;
  $('btnRec').textContent = rec ? 'หยุดบันทึก' : 'เริ่มบันทึก';
  if (rec && !live) toast('กด เริ่มอ่านค่าสด ที่หน้าปัดด้วย');
});
$('btnRecClear').addEventListener('click', () => { rows.length = 0; $('recInfo').textContent = '0 แถว'; drawChart(); });
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
$('btnCsv').addEventListener('click', () => {
  if (!rows.length) return toast('ยังไม่มีข้อมูล', true);
  const head = 'time,rpm,tps_pct,speed_kmh,ect_c,iat_c,map_kpa,batt_v,raw\n';
  download(`log-${stamp()}.csv`, head + rows.map((r) => r.join(',')).join('\n'));
});
function drawChart() {
  const c = $('chart'), g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  const data = rows.slice(-300);
  if (data.length < 2) return;
  const plot = (idx, max, color) => {
    g.strokeStyle = color; g.lineWidth = 2; g.beginPath();
    data.forEach((r, i) => {
      const x = (i / (data.length - 1)) * c.width;
      const y = c.height - (Number(r[idx]) / max) * (c.height - 10) - 5;
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    });
    g.stroke();
  };
  plot(1, 10000, '#22c4ff');
  plot(2, 100, '#ffcf5a');
  g.fillStyle = '#22c4ff'; g.fillText('RPM', 6, 14);
  g.fillStyle = '#ffcf5a'; g.fillText('TPS %', 46, 14);
}

// ---------- เครื่องมือ ----------
$('btnId').addEventListener('click', async () => {
  if (!need()) return;
  try { $('ecmId').textContent = await exclusive(() => ecu.readEcmId()); } catch (e) { toast(e.message, true); }
});
$('btnRaw').addEventListener('click', async () => {
  if (!need()) return;
  const bytes = $('rawIn').value.trim().split(/[\s,]+/).filter(Boolean).map((x) => parseInt(x, 16));
  if (bytes.length < 2 || bytes.some((b) => isNaN(b) || b < 0 || b > 255)) return toast('ใส่ hex อย่างน้อย 2 ไบต์', true);
  // กันคำสั่งเขียน/แฟลช — เปิดใช้เมื่อยืนยันโปรโตคอลแล้วเท่านั้น
  if (bytes[0] !== 0x72 && bytes[0] !== 0xfe) return toast('คอนโซลอนุญาตเฉพาะคำสั่งอ่าน (72 / FE)', true);
  try { await exclusive(() => ecu.raw(bytes)); } catch (e) { logLine('ER', e.message); }
});
$('btnScan').addEventListener('click', async () => {
  if (!need()) return;
  if (live) { live = false; }
  scanResult = [];
  const btn = $('btnScan');
  btn.disabled = true;
  for (let t = 0; t <= 0xff; t++) {
    btn.textContent = `สแกน 0x${t.toString(16).padStart(2, '0')}…`;
    try {
      const d = await exclusive(() => ecu.readTable(t));
      scanResult.push(`0x${t.toString(16).padStart(2, '0')},${d.length},${hex(d)}`);
    } catch (_) { /* ตารางที่ไม่ตอบ ข้ามไป */ }
  }
  btn.disabled = false;
  btn.textContent = 'สแกนตาราง 0x00–0xFF';
  toast(`พบ ${scanResult.length} ตาราง`);
});
$('btnScanSave').addEventListener('click', () => {
  if (!scanResult.length) return toast('ยังไม่ได้สแกน', true);
  download(`tables-${stamp()}.csv`, 'table,len,data\n' + scanResult.join('\n'));
});

// จำค่าตั้ง
for (const id of ['liveTable', 'pollMs']) {
  const el = $(id);
  try { const v = localStorage.getItem(id); if (v) el.value = v; } catch (_) {}
  el.addEventListener('change', () => { try { localStorage.setItem(id, el.value); } catch (_) {} });
}

// Service worker สำหรับติดตั้งเป็นแอป / ใช้ออฟไลน์
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
