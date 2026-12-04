// Honda K-Line protocol (เหมือนในเฟิร์มแวร์ honda-gauge: src/kline.cpp)
// เฟรม: [cmd][len][data...][checksum]  len นับทุกไบต์ในเฟรม, checksum ทำให้ผลรวมทั้งเฟรม = 0 (mod 256)

export function checksum(bytes) {
  let s = 0;
  for (const b of bytes) s = (s + b) & 0xff;
  return (0x100 - s) & 0xff;
}

export function buildFrame(req) {
  const f = req.slice();
  f[1] = f.length + 1;
  f.push(checksum(f));
  return f;
}

export const hex = (arr) => Array.from(arr, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class HondaKLine {
  constructor(port, log = () => {}) {
    this.port = port;   // FtdiPort หรือ SimPort
    this.log = log;
    this.connected = false;
    this.lastFrame = [];
  }

  async sendFrame(frame) {
    this.port.clearRx();
    await this.port.write(frame);
    this.log('TX', frame);
    // K-Line สายเดียว: ทุกไบต์ที่ส่งจะสะท้อนกลับมา ต้องอ่านทิ้ง
    const echo = await this.port.read(frame.length, 40 + frame.length * 3);
    if (echo.length < frame.length) throw new Error('ไม่มีเสียงสะท้อน (echo) เช็กสาย/ไฟ 12V ที่ขั้ว K-Line');
  }

  async readFrame(timeoutMs = 300) {
    const head = await this.port.read(2, timeoutMs);
    if (head.length < 2) throw new Error('ECU ไม่ตอบ');
    const want = head[1];
    if (want < 3 || want > 64) { this.log('RX', head); throw new Error('ข้อมูลยาวผิดปกติ'); }
    const rest = await this.port.read(want - 2, timeoutMs);
    const frame = head.concat(rest);
    this.lastFrame = frame;
    this.log('RX', frame);
    if (frame.length < want) throw new Error('ข้อมูลมาไม่ครบ');
    if (checksum(frame.slice(0, -1)) !== frame[frame.length - 1]) throw new Error('checksum ผิด');
    return frame;
  }

  async command(req, timeoutMs = 300) {
    await this.sendFrame(buildFrame(req));
    return this.readFrame(timeoutMs);
  }

  // ปลุก ECU: ดึงสายลง 70ms ปล่อย 130ms แล้วส่ง FE 04 FF FF และ init 72 05 00 F0
  async connect() {
    this.connected = false;
    await this.port.setBreak(false);
    await sleep(300);
    await this.port.setBreak(true);
    await sleep(70);
    await this.port.setBreak(false);
    await sleep(130);
    await this.port.purge();

    try { await this.sendFrame([0xfe, 0x04, 0xff, 0xff]); } catch (_) { /* ไม่ต้องรอตอบ */ }
    await sleep(200);

    let lastErr;
    for (let i = 0; i < 3; i++) {
      try {
        const r = await this.command([0x72, 0x00, 0x00, 0xf0]);
        if (r[0] === 0x02) { this.connected = true; return true; }
      } catch (e) { lastErr = e; }
      await sleep(100);
    }
    throw lastErr || new Error('เชื่อมต่อ ECU ไม่สำเร็จ');
  }

  async readTable(table) {
    const r = await this.command([0x72, 0x00, 0x71, table]);
    if (r.length < 5 || r[2] !== 0x71) throw new Error('ECU ตอบผิดรูปแบบ');
    return r.slice(4, -1);
  }

  async readEcmId() {
    const b = await this.readTable(0x00);
    if (b.length < 5) throw new Error('อ่าน ECM ID ไม่ได้');
    return hex(b.slice(0, 5));
  }

  // ตาราง 0x11 (รุ่น PGM-FI ส่วนใหญ่ เช่น Wave 110i) — ตำแหน่งเหมือนในเกจ
  async readLive(table = 0x11) {
    const b = await this.readTable(table);
    if (b.length < 14) throw new Error('ตารางสั้นเกินไป');
    return {
      raw: b,
      rpm: (b[0] << 8) | b[1],
      tpsV: (b[2] * 5) / 256,
      tps: Math.min(100, b[3] / 1.6),
      ectV: (b[4] * 5) / 256,
      ect: b[5] - 40,
      iatV: (b[6] * 5) / 256,
      iat: b[7] - 40,
      mapV: (b[8] * 5) / 256,
      map: b[9],
      batt: b[12] / 10,
      speed: b[13],
      // ทดลอง: ตำแหน่ง/สเกลตามตาราง 0x11 ที่ใช้กันทั่วไป ต้องเทียบกับรถจริง
      inj: b.length >= 16 ? (((b[14] << 8) | b[15]) * 0.004) : null,
      ign: b.length >= 17 ? b[16] / 2 - 64 : null,
    };
  }

  // รหัสเสียเป็นคู่ หลัก-ย่อย เช่น "07-01" (ทดลอง: เช็กกับข้อมูลดิบด้วย)
  async readDtc(past = false) {
    const tbl = past ? 0x73 : 0x74;
    const codes = [];
    for (let page = 1; page <= 0x0c; page++) {
      const r = await this.command([0x72, 0x00, tbl, page]);
      const p = r.slice(2, -1);
      for (let j = 3; j + 1 < p.length && j <= 7; j += 2) {
        if (p[j] !== 0) codes.push(`${String(p[j]).padStart(2, '0')}-${String(p[j + 1]).padStart(2, '0')}`);
      }
      if (p.length > 2 && p[2] === 0) break;
    }
    return codes;
  }

  async clearDtc() {
    const r = await this.command([0x72, 0x00, 0x60, 0x03]);
    return r[0] === 0x02;
  }

  // ส่งเฟรมดิบจากคอนโซล (ใส่ไบต์โดยไม่ต้องมี len/checksum)
  async raw(bytes) {
    return this.command(bytes);
  }

  // เฟรมแบบหัวหลายไบต์ (เหมือน xfer ในเกจ): [mtype...][len][data...][cs]
  async xfer(mtype, data, timeoutMs = 350) {
    const ml = mtype.length;
    const f = [...mtype, ml + data.length + 2, ...data];
    f.push(checksum(f));
    await this.sendFrame(f);
    const head = await this.port.read(ml + 1, timeoutMs);
    if (head.length < ml + 1) throw new Error('ECU ไม่ตอบ');
    const want = head[ml];
    if (want < ml + 2 || want > 90) { this.log('RX', head); throw new Error('ยาวผิดปกติ'); }
    const rest = await this.port.read(want - head.length, timeoutMs);
    const r = head.concat(rest);
    this.lastFrame = r;
    this.log('RX', r);
    if (r.length < want) throw new Error('ข้อมูลมาไม่ครบ');
    if (checksum(r.slice(0, -1)) !== r[r.length - 1]) throw new Error('checksum ผิด');
    const ok = ml === 3 ? (r[0] === (mtype[0] | 0x10) && r[1] === (mtype[1] | 0x10))
      : ml === 1 ? ((r[0] & 0x0f) === (mtype[0] & 0x0f))
      : (r[0] === mtype[0] && r[1] === mtype[1]);
    if (!ok) throw new Error('ตอบคนละคำสั่ง');
    return { frame: r, data: r.slice(ml + 1, -1) };
  }

  // อ่านหน่วยความจำโปรแกรมของกล่อง (อ่านอย่างเดียว ไม่เขียน)
  // ที่อยู่ส่งเป็น 3 ไบต์: สูง(23..16), ต่ำ(7..0), กลาง(15..8)
  async readRom(addr, count) {
    const { data } = await this.xfer([0x82, 0x82, 0x00],
      [(addr >> 16) & 0xff, addr & 0xff, (addr >> 8) & 0xff, count]);
    if (data.length < count) throw new Error('ข้อมูลสั้น');
    return data.slice(0, count);
  }

  // ปลุกใหม่ + ping FE โดยไม่ init ตาราง (ใช้ตอนดูดรอมแล้ว ECU เงียบ)
  async wakePing() {
    await this.port.setBreak(false); await sleep(300);
    await this.port.setBreak(true); await sleep(70);
    await this.port.setBreak(false); await sleep(130);
    await this.port.purge();
    await this.xfer([0xfe], [0x72], 300);
    return true;
  }
}

export const DTC_TEXT = {
  '1-1': 'MAP เซนเซอร์ แรงดันต่ำ', '1-2': 'MAP เซนเซอร์ แรงดันสูง', '2-1': 'MAP เซนเซอร์ ผิดปกติ',
  '7-1': 'อุณหภูมิเครื่อง แรงดันต่ำ', '7-2': 'อุณหภูมิเครื่อง แรงดันสูง',
  '8-1': 'ลิ้นเร่ง TPS แรงดันต่ำ', '8-2': 'ลิ้นเร่ง TPS แรงดันสูง',
  '9-1': 'อุณหภูมิอากาศ แรงดันต่ำ', '9-2': 'อุณหภูมิอากาศ แรงดันสูง',
  '11-1': 'ไม่มีสัญญาณความเร็ว (VSS)', '12-1': 'วงจรหัวฉีดผิดปกติ',
  '21-1': 'เซนเซอร์ O2 ผิดปกติ', '23-1': 'ฮีตเตอร์เซนเซอร์ O2 ผิดปกติ',
  '29-1': 'วาล์วควบคุมรอบเดินเบา (IACV)', '33-2': 'หน่วยความจำ ECU ผิดปกติ',
  '52-1': 'เซนเซอร์ข้อเหวี่ยง (CKP)', '54-1': 'เซนเซอร์ล้ม แรงดันต่ำ', '54-2': 'เซนเซอร์ล้ม แรงดันสูง',
  '86-1': 'การสื่อสารภายในผิดปกติ',
};

export function dtcDescribe(code) {
  const [m, s] = code.split('-').map((x) => parseInt(x, 10));
  return DTC_TEXT[`${m}-${s}`] || 'ไม่มีคำอธิบายในเครื่อง';
}

// โหมดจำลอง: ทดสอบหน้าแอปได้โดยไม่ต้องต่อสาย
export class SimPort {
  constructor() { this.rx = []; this.t = 0; this.dtc = [[7, 1], [11, 1]]; }
  clearRx() { this.rx = []; }
  async purge() { this.rx = []; }
  async setBreak() {}
  async read(n, timeoutMs = 300) {
    const t0 = performance.now();
    while (this.rx.length < n && performance.now() - t0 < timeoutMs) await sleep(2);
    return this.rx.splice(0, Math.min(n, this.rx.length));
  }
  reply(data) { const f = buildFrame([0x02, 0x00, ...data]); setTimeout(() => this.rx.push(...f), 15); }
  async write(f) {
    this.rx.push(...f); // echo
    if (f[0] === 0x82) { // อ่านรอม: ข้อมูลจำลองตามที่อยู่
      const addr = (f[4] << 16) | (f[6] << 8) | f[5], n = f[7];
      const d = Array.from({ length: n }, (_, i) => ((addr + i) * 31 + ((addr + i) >> 8)) & 0xff);
      const r = [0x92, 0x92, 0x00, n + 5, ...d]; r.push(checksum(r));
      setTimeout(() => this.rx.push(...r), 1);
      return;
    }
    if (f[0] === 0xfe && f.length === 4 && f[2] === 0x72) { // ping
      const r = [0x0e, 0x03]; r.push(checksum(r));
      setTimeout(() => this.rx.push(...r), 5);
      return;
    }
    if (f[0] === 0xfe) return;
    const cmd = f[2], arg = f[3];
    if (cmd === 0x00) return this.reply([0x00]);
    if (cmd === 0x71 && arg === 0x00) return this.reply([0x71, 0x00, 0x38, 0x77, 0x0a, 0x4b, 0x31, 0x4d]);
    if (cmd === 0x71) {
      this.t += 0.15;
      const rpm = Math.round(1500 + 4500 * (0.5 + 0.5 * Math.sin(this.t)));
      const tps = Math.round(160 * (0.5 + 0.5 * Math.sin(this.t)));
      const d = [rpm >> 8, rpm & 0xff, 40 + tps / 2, tps, 90, 125, 140, 72, 120, 38, 0, 0,
        128 + Math.round(Math.random() * 4), Math.round(rpm / 90)];
      const inj = Math.round((2.2 + 5 * tps / 160) / 0.004), ign = Math.round((12 + rpm / 400 + 64) * 2);
      d.push(inj >> 8, inj & 0xff, ign);
      return this.reply([0x71, arg, ...d.map((x) => x & 0xff)]);
    }
    if (cmd === 0x74 || cmd === 0x73) {
      const codes = cmd === 0x74 ? this.dtc : [];
      const flat = codes.flat();
      return this.reply([cmd, arg, 0, ...flat.slice(0, 4), ...Array(Math.max(0, 4 - flat.length)).fill(0)]);
    }
    if (cmd === 0x60) { this.dtc = []; return this.reply([0x60]); }
  }
  async close() {}
}
