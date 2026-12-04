// ตัวเชื่อมหน้าตารางจูน (โค้ดเดียวกับในเกจ) กับแอป K-Line
// - คำขอ /api/... ที่เดิมส่งไปเกจ จะถูกตอบจากคลังไฟล์ในแอป (IndexedDB) และสาย K-Line ของหน้าหลัก
// - หน้านี้เปิดอยู่ใน iframe ของหน้าหลัก (parent.KAPP)
var $ = function (i) { return document.getElementById(i); };
var A = null;
try { A = window.parent && window.parent.Android ? window.parent.Android : null; } catch (e) {}
var tab = 'tune';
var last = null;
function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
function ls(k, v) { try { if (v === undefined) { var s = localStorage.getItem(k); return s ? JSON.parse(s) : null; } localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } }
function fmt(v, dec) { return v == null || isNaN(v) ? '--' : Number(v).toFixed(dec); }
function kb(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? (n / 1024).toFixed(1) + ' KB' : n + ' B'; }
function heat(t) { t = Math.max(0, Math.min(1, t)); var h = (1 - t) * 210; return 'hsl(' + h + ',85%,' + (52 + 8 * Math.sin(t * 3.14)) + '%)'; }
function near(ax, v) { var b = 0, bd = 1e18; for (var i = 0; i < ax.length; i++) { var d = Math.abs(ax[i] - v); if (d < bd) { bd = d; b = i; } } return b; }
function hist(m) { var h = ls('hist') || []; h.unshift({ t: Date.now(), m: m }); ls('hist', h.slice(0, 200)); }
function stamp() { var d = new Date(), z = function (n) { return ('0' + n).slice(-2); }; return d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + '_' + z(d.getHours()) + z(d.getMinutes()); }
function save(blob, name) { if (A && A.saveFile) { var r = new FileReader(); r.onload = function () { A.saveFile(name, blob.type || 'application/octet-stream', String(r.result).split(',')[1] || ''); }; r.readAsDataURL(blob); return; } var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000); }
function post(u) { return fetch(u, { method: 'POST' }).then(function (r) { return r.text(); }).catch(function () { return 'ส่งคำสั่งไม่สำเร็จ'; }); }
function listFiles(d) { return fetch('/api/files?d=' + d).then(function (r) { return r.json(); }); }
function P() { try { return window.parent && window.parent !== window ? window.parent.KAPP : null; } catch (e) { return null; } }

// ---------- คลังไฟล์ (IndexedDB เดียวกับหน้าหลัก) ----------
var _db = null;
function libDb() {
  if (_db) return _db;
  _db = new Promise(function (res, rej) {
    var r = indexedDB.open('watshop-kline', 1);
    r.onupgradeneeded = function () { r.result.createObjectStore('files', { keyPath: 'id', autoIncrement: true }); };
    r.onsuccess = function () { res(r.result); };
    r.onerror = function () { rej(r.error); };
  });
  return _db;
}
function libReq(mode, fn) {
  return libDb().then(function (d) {
    return new Promise(function (res, rej) {
      var t = d.transaction('files', mode), q = fn(t.objectStore('files'));
      t.oncomplete = function () { res(q.result); };
      t.onerror = function () { rej(t.error); };
    });
  });
}
function libAdd(name, buf, src) {
  var kind = /\.(xdf|xml)$/i.test(name) ? 'xdf' : 'bin';
  return libReq('readwrite', function (s) { return s.add({ name: name, kind: kind, size: buf.byteLength, data: buf, src: src, time: Date.now() }); });
}

// ---------- แทนที่ fetch สำหรับ /api/... ----------
var _fetch = window.fetch.bind(window);
function jres(o, st) { return new Response(JSON.stringify(o), { status: st || 200, headers: { 'Content-Type': 'application/json' } }); }
function tres(t, st) { return new Response(t, { status: st || 200 }); }
window.fetch = function (url, opt) {
  var u = typeof url === 'string' ? url : url.url;
  if (u.indexOf('/api/') !== 0) return _fetch(url, opt);
  var q = new URL(u, location.href), p = q.pathname, app = P();
  if (p === '/api/files') {
    var d = q.searchParams.get('d');
    return libReq('readonly', function (s) { return s.getAll(); }).then(function (all) {
      var files = (all || []).filter(function (f) { return d === 'rom' ? f.src === 'rom' : f.src !== 'rom'; })
        .sort(function (a, b) { return b.time - a.time; })
        .map(function (f) { return { name: f.name, path: 'lib:' + f.id, size: f.size }; });
      return jres({ files: files });
    });
  }
  if (p === '/api/dl') {
    var id = (q.searchParams.get('p') || '').replace(/^lib:/, '');
    return libReq('readonly', function (s) { return s.get(Number(id)); }).then(function (f) {
      return f ? new Response(f.data) : tres('ไม่พบไฟล์', 404);
    });
  }
  if (p === '/api/upload') {
    var blob = opt && opt.body && opt.body.get ? opt.body.get('f') : null;
    if (!blob) return Promise.resolve(tres('ไม่มีไฟล์', 400));
    return blob.arrayBuffer().then(function (b) { return libAdd(blob.name || 'tune.bin', b, 'tune'); })
      .then(function () { if (app) app.refreshFiles(); return tres('เก็บลงคลังไฟล์แล้ว'); });
  }
  if (p === '/api/dtc') {
    if (!app) return Promise.resolve(tres('เปิดจากแอปหลักเท่านั้น', 500));
    return app.readDtc(q.searchParams.get('past') === '1').then(function (codes) {
      return jres({ n: codes.length, codes: codes });
    }).catch(function (e) { return jres({ n: -1, codes: [], msg: e.message || String(e) }); });
  }
  if (p === '/api/dtc/clear') {
    if (!app) return Promise.resolve(tres('เปิดจากแอปหลักเท่านั้น'));
    return app.clearDtc().then(function (ok) { return tres(ok ? 'ล้างรหัสแล้ว' : 'ECU ไม่ยืนยัน'); })
      .catch(function (e) { return tres(e.message || String(e)); });
  }
  if (p === '/api/rom') {
    if (!app) return Promise.resolve(tres('เปิดจากแอปหลักเท่านั้น'));
    return Promise.resolve(tres(app.romStart(Number(q.searchParams.get('size')) || 262144)));
  }
  if (p === '/api/rom/stop') {
    if (app) app.romStop();
    return Promise.resolve(tres('หยุดแล้ว'));
  }
  return Promise.resolve(tres('ไม่รองรับในแอปนี้', 404));
};

// สถานะดูดรอมจากหน้าหลัก ให้ romSheet() อ่านจาก last.rom
setInterval(function () { var app = P(); last = app ? { rom: app.romState() } : null; }, 300);

function tuneBoot() {
  // ค่าสดสำหรับไฮไลต์ช่อง LIVE ในตาราง
  window.addEventListener('message', function (e) {
    if (e.data && e.data.type === 'live' && window.tuneLive) tuneLive(e.data.j);
  });
  if (window.tuneShow) tuneShow();
}
