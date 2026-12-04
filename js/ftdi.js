// FTDI (FT232R / FT232RL / FT231X) driver over WebUSB
// ใช้ได้กับ Chrome บน Android (ผ่านสาย OTG) และ Chrome บนคอม
// FTDI bulk IN ทุกๆ packet (64 ไบต์) จะมี 2 ไบต์สถานะ (modem/line status) นำหน้า ต้องตัดทิ้ง

const FTDI_VID = 0x0403;

const SIO_RESET = 0x00;
const SIO_SET_FLOW_CTRL = 0x02;
const SIO_SET_BAUD_RATE = 0x03;
const SIO_SET_DATA = 0x04;
const SIO_SET_LATENCY_TIMER = 0x09;

const SIO_RESET_SIO = 0;
const SIO_RESET_PURGE_RX = 1;
const SIO_RESET_PURGE_TX = 2;

// 8 data bits, no parity, 1 stop bit
const DATA_8N1 = 0x0008;
const BREAK_ON = 0x4000;

// คำนวณ divisor ของ FTDI (base clock 3 MHz, เศษ 1/8)
function ftdiDivisor(baud) {
  const fracCode = [0, 3, 2, 4, 1, 5, 6, 7]; // index = eighths (0/8..7/8)
  let div8 = Math.round((3000000 * 8) / baud);
  let intPart = div8 >> 3;
  let frac = div8 & 7;
  let enc = intPart | (fracCode[frac] << 14);
  if (intPart === 1 && frac === 0) enc = 0; // 3 Mbaud special case
  return { value: enc & 0xffff, index: (enc >> 16) & 0xffff };
}

export class FtdiPort {
  constructor() {
    this.device = null;
    this.iface = 0;
    this.epIn = 1;
    this.epOut = 2;
    this.packetSize = 64;
    this.rxBuf = [];
    this.reading = false;
    this.onDisconnect = null;
  }

  static supported() {
    return typeof navigator !== 'undefined' && 'usb' in navigator;
  }

  async requestAndOpen() {
    const device = await navigator.usb.requestDevice({
      filters: [{ vendorId: FTDI_VID }],
    });
    await this.open(device);
    return device;
  }

  async tryReopenKnown() {
    const list = await navigator.usb.getDevices();
    const d = list.find((x) => x.vendorId === FTDI_VID);
    if (!d) return null;
    await this.open(d);
    return d;
  }

  async open(device) {
    this.device = device;
    await device.open();
    if (device.configuration === null) await device.selectConfiguration(1);
    const iface = device.configuration.interfaces[0];
    this.iface = iface.interfaceNumber;
    await device.claimInterface(this.iface);
    const alt = iface.alternate;
    for (const ep of alt.endpoints) {
      if (ep.direction === 'in') { this.epIn = ep.endpointNumber; this.packetSize = ep.packetSize; }
      if (ep.direction === 'out') this.epOut = ep.endpointNumber;
    }
    await this.ctrl(SIO_RESET, SIO_RESET_SIO);
    await this.ctrl(SIO_SET_FLOW_CTRL, 0);
    await this.ctrl(SIO_SET_LATENCY_TIMER, 1); // 1 ms -> ตอบสนองเร็ว
    await this.setBaud(10400);                  // Honda K-Line = 10400 bps
    await this.ctrl(SIO_SET_DATA, DATA_8N1);
    await this.purge();
    this.startReader();
  }

  ctrl(request, value, index = 0) {
    return this.device.controlTransferOut({
      requestType: 'vendor', recipient: 'device', request, value,
      index: index | (this.iface === 0 ? 0 : this.iface + 1),
    });
  }

  async setBaud(baud) {
    const d = ftdiDivisor(baud);
    await this.ctrl(SIO_SET_BAUD_RATE, d.value, d.index);
  }

  async setBreak(on) {
    await this.ctrl(SIO_SET_DATA, DATA_8N1 | (on ? BREAK_ON : 0));
  }

  async purge() {
    await this.ctrl(SIO_RESET, SIO_RESET_PURGE_RX);
    await this.ctrl(SIO_RESET, SIO_RESET_PURGE_TX);
    this.rxBuf = [];
  }

  startReader() {
    this.reading = true;
    const loop = async () => {
      while (this.reading && this.device) {
        try {
          const r = await this.device.transferIn(this.epIn, this.packetSize * 4);
          if (r.status !== 'ok' || !r.data) continue;
          const u8 = new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
          // ตัด 2 ไบต์สถานะออกจากทุก packet
          for (let p = 0; p < u8.length; p += this.packetSize) {
            const end = Math.min(p + this.packetSize, u8.length);
            for (let i = p + 2; i < end; i++) this.rxBuf.push(u8[i]);
          }
        } catch (e) {
          this.reading = false;
          if (this.onDisconnect) this.onDisconnect(e);
          break;
        }
      }
    };
    loop();
  }

  async write(bytes) {
    await this.device.transferOut(this.epOut, new Uint8Array(bytes));
  }

  // อ่านให้ได้ n ไบต์ภายในเวลาที่กำหนด
  async read(n, timeoutMs = 300) {
    const t0 = performance.now();
    while (this.rxBuf.length < n) {
      if (performance.now() - t0 > timeoutMs) break;
      await new Promise((r) => setTimeout(r, 2));
    }
    return this.rxBuf.splice(0, Math.min(n, this.rxBuf.length));
  }

  clearRx() { this.rxBuf = []; }

  async close() {
    this.reading = false;
    try { await this.device.releaseInterface(this.iface); } catch (_) {}
    try { await this.device.close(); } catch (_) {}
    this.device = null;
  }
}

// ---------- ในแอป APK: ใช้ไดรเวอร์ FTDI ของแอป (Android WebView ไม่มี WebUSB) ----------
const b64e = (arr) => btoa(String.fromCharCode(...arr));
const b64d = (s) => { const t = atob(s); const o = new Array(t.length); for (let i = 0; i < t.length; i++) o[i] = t.charCodeAt(i); return o; };

export class AndroidFtdiPort {
  constructor() { this.U = window.AndroidUsb; this.rxBuf = []; this.onDisconnect = null; this.timer = null; }
  static supported() { return typeof window !== 'undefined' && !!window.AndroidUsb; }

  async requestAndOpen() {
    let st = this.U.open();
    const t0 = Date.now();
    while (st === 'perm' && Date.now() - t0 < 60000) {   // รอผู้ใช้กดอนุญาต USB
      await new Promise((r) => setTimeout(r, 250));
      st = this.U.state();
    }
    if (st === 'none') throw new Error('ไม่พบสาย FTDI — เสียบสายผ่าน OTG แล้วลองใหม่');
    if (st === 'denied') throw new Error('ไม่ได้อนุญาตให้ใช้สาย USB');
    if (st !== 'open') throw new Error(st.startsWith('error:') ? st.slice(6) : 'เปิดสายไม่ได้ (' + st + ')');
    this.U.setBaud(10400);
    this.rxBuf = [];
    this.timer = setInterval(() => {
      if (!this.U.isOpen()) { clearInterval(this.timer); this.timer = null; if (this.onDisconnect) this.onDisconnect(new Error('สายหลุด')); }
    }, 1000);
    return { productName: this.U.name() };
  }
  pull() { const s = this.U.read(); if (s) this.rxBuf.push(...b64d(s)); }
  async setBaud(b) { this.U.setBaud(b); }
  async setBreak(on) { this.U.setBreak(!!on); }
  async purge() { this.U.purge(); this.rxBuf = []; }
  clearRx() { this.pull(); this.rxBuf = []; }
  async write(bytes) { if (!this.U.write(b64e(bytes))) throw new Error('ส่งข้อมูลไม่ได้ (สายหลุด?)'); }
  async read(n, timeoutMs = 300) {
    const t0 = performance.now();
    this.pull();
    while (this.rxBuf.length < n && performance.now() - t0 <= timeoutMs) {
      await new Promise((r) => setTimeout(r, 2));
      this.pull();
    }
    return this.rxBuf.splice(0, Math.min(n, this.rxBuf.length));
  }
  async close() { if (this.timer) clearInterval(this.timer); this.timer = null; this.U.close(); }
}
