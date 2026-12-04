package com.watshop.kline;

// WATshop K-Line: หน้าแอป (index.html, js/, tune/) อยู่ใน assets/www ของ APK
// เปิดที่ https://app.watshop.local/ (ดักไว้ตอบจาก assets ไม่ต้องใช้เน็ต)
// Android WebView ไม่มี WebUSB จึงมีไดรเวอร์ FTDI ในตัว เรียกจากหน้าเว็บผ่าน window.AndroidUsb

import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Color;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends Activity {
    static final String HOST = "app.watshop.local";
    static final String URL_APP = "https://" + HOST + "/index.html";
    static final String ACTION_PERM = "com.watshop.kline.USB_PERMISSION";
    static final int REQ_FILE = 7;

    WebView web;
    ValueCallback<Uri[]> fileCb;
    final Handler ui = new Handler(Looper.getMainLooper());
    final Ftdi ftdi = new Ftdi();

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setStatusBarColor(Color.WHITE);
        getWindow().setNavigationBarColor(Color.WHITE);
        if (Build.VERSION.SDK_INT >= 23) getWindow().getDecorView().setSystemUiVisibility(android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        web = new WebView(this);
        setContentView(web);
        setupWeb();
        IntentFilter f = new IntentFilter(ACTION_PERM);
        f.addAction(UsbManager.ACTION_USB_DEVICE_DETACHED);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(usbRx, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(usbRx, f);
        web.loadUrl(URL_APP);
    }

    // ------------------------------------------------------------ web view
    void setupWeb() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.addJavascriptInterface(new UsbBridge(), "AndroidUsb");
        web.addJavascriptInterface(new AppBridge(), "Android");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (HOST.equals(u.getHost())) return asset(u.getPath());
                return null;
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (HOST.equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) {}
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCb != null) fileCb.onReceiveValue(null);
                fileCb = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try { startActivityForResult(Intent.createChooser(i, "เลือกไฟล์"), REQ_FILE); }
                catch (Exception e) { fileCb = null; return false; }
                return true;
            }
        });
    }

    static final Map<String, String> MIME = new HashMap<>();
    static {
        MIME.put("html", "text/html"); MIME.put("js", "text/javascript"); MIME.put("css", "text/css");
        MIME.put("png", "image/png"); MIME.put("json", "application/json"); MIME.put("webmanifest", "application/manifest+json");
        MIME.put("svg", "image/svg+xml");
    }

    WebResourceResponse asset(String path) {
        if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
        if (path.endsWith("/")) path += "index.html";
        String name = path.substring(1);
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        h.put("Access-Control-Allow-Origin", "https://" + HOST);
        if (name.contains("..")) return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", h, null);
        String ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase();
        String mime = MIME.containsKey(ext) ? MIME.get(ext) : "application/octet-stream";
        try {
            return new WebResourceResponse(mime, "utf-8", 200, "OK", h, getAssets().open("www/" + name));
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", h, null);
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == REQ_FILE && fileCb != null) {
            Uri[] r = null;
            if (res == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int n = data.getClipData().getItemCount();
                    r = new Uri[n];
                    for (int k = 0; k < n; k++) r[k] = data.getClipData().getItemAt(k).getUri();
                } else if (data.getData() != null) r = new Uri[]{data.getData()};
            }
            fileCb.onReceiveValue(r);
            fileCb = null;
            return;
        }
        super.onActivityResult(req, res, data);
    }

    // ------------------------------------------------------------ save files to Download/WATshop
    String save(String name, String mime, byte[] data) throws Exception {
        if (mime == null || mime.isEmpty()) mime = "application/octet-stream";
        OutputStream out;
        String where;
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.Downloads.DISPLAY_NAME, name);
            v.put(MediaStore.Downloads.MIME_TYPE, mime);
            v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/WATshop");
            Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (u == null) throw new Exception("สร้างไฟล์ไม่ได้");
            out = getContentResolver().openOutputStream(u);
            where = "Download/WATshop/" + name;
        } else {
            File f = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), name);
            out = new FileOutputStream(f);
            where = f.getAbsolutePath();
        }
        try (OutputStream o = out) { o.write(data); }
        return where;
    }

    class AppBridge {
        @JavascriptInterface
        public void saveFile(String name, String mime, String b64) {
            try {
                String where = save(name, mime, Base64.decode(b64, Base64.DEFAULT));
                toast("บันทึกแล้ว: " + where);
            } catch (Exception e) {
                toast("บันทึกไม่สำเร็จ: " + e.getMessage());
            }
        }
        @JavascriptInterface
        public boolean isApp() { return true; }
        @JavascriptInterface
        public String version() {
            try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; }
            catch (Exception e) { return ""; }
        }
    }

    // ------------------------------------------------------------ USB (FTDI)
    // state: none / perm (รออนุญาต) / denied / open / error:...
    volatile String usbState = "none";

    UsbDevice findFtdi() {
        UsbManager um = (UsbManager) getSystemService(USB_SERVICE);
        for (UsbDevice d : um.getDeviceList().values()) if (d.getVendorId() == 0x0403) return d;
        return null;
    }

    final BroadcastReceiver usbRx = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) {
            if (ACTION_PERM.equals(i.getAction())) {
                UsbDevice d = findFtdi();
                UsbManager um = (UsbManager) getSystemService(USB_SERVICE);
                if (d != null && um.hasPermission(d)) openNow(d); else usbState = "denied";
            } else if (UsbManager.ACTION_USB_DEVICE_DETACHED.equals(i.getAction())) {
                UsbDevice d = i.getParcelableExtra(UsbManager.EXTRA_DEVICE);
                if (d != null && d.getVendorId() == 0x0403) { ftdi.close(); usbState = "none"; }
            }
        }
    };

    void openNow(UsbDevice d) {
        try {
            ftdi.open((UsbManager) getSystemService(USB_SERVICE), d);
            usbState = "open";
        } catch (Exception e) {
            usbState = "error:" + e.getMessage();
        }
    }

    class UsbBridge {
        @JavascriptInterface
        public String open() {
            if (ftdi.isOpen()) return usbState = "open";
            UsbDevice d = findFtdi();
            if (d == null) return usbState = "none";
            UsbManager um = (UsbManager) getSystemService(USB_SERVICE);
            if (um.hasPermission(d)) { openNow(d); return usbState; }
            usbState = "perm";
            int fl = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0;
            Intent i = new Intent(ACTION_PERM).setPackage(getPackageName());
            um.requestPermission(d, PendingIntent.getBroadcast(MainActivity.this, 0, i, fl));
            return usbState;
        }
        @JavascriptInterface public String state() { return usbState; }
        @JavascriptInterface public String name() { UsbDevice d = findFtdi(); return d == null ? "" : String.valueOf(d.getProductName()); }
        @JavascriptInterface public void close() { ftdi.close(); usbState = "none"; }
        @JavascriptInterface public boolean setBaud(int baud) { return ftdi.setBaud(baud); }
        @JavascriptInterface public boolean setBreak(boolean on) { return ftdi.setBreak(on); }
        @JavascriptInterface public void purge() { ftdi.purge(); }
        @JavascriptInterface public boolean write(String b64) { return ftdi.write(Base64.decode(b64, Base64.NO_WRAP)); }
        @JavascriptInterface public String read() { byte[] b = ftdi.take(); return b.length == 0 ? "" : Base64.encodeToString(b, Base64.NO_WRAP); }
        @JavascriptInterface public boolean isOpen() { return ftdi.isOpen(); }
    }

    // ไดรเวอร์ FTDI แบบย่อ (FT232R/FT231X) — ใช้คำสั่งเดียวกับ js/ftdi.js
    static class Ftdi {
        UsbDeviceConnection conn;
        UsbInterface iface;
        UsbEndpoint in, out;
        Thread reader;
        volatile boolean running;
        final ByteArrayOutputStream rx = new ByteArrayOutputStream();

        boolean isOpen() { return conn != null; }

        void open(UsbManager um, UsbDevice d) throws Exception {
            close();
            UsbDeviceConnection c = um.openDevice(d);
            if (c == null) throw new Exception("เปิดสาย USB ไม่ได้");
            UsbInterface f = d.getInterface(0);
            if (!c.claimInterface(f, true)) { c.close(); throw new Exception("จองสาย USB ไม่ได้"); }
            UsbEndpoint ei = null, eo = null;
            for (int k = 0; k < f.getEndpointCount(); k++) {
                UsbEndpoint e = f.getEndpoint(k);
                if (e.getType() != UsbConstants.USB_ENDPOINT_XFER_BULK) continue;
                if (e.getDirection() == UsbConstants.USB_DIR_IN) ei = e; else eo = e;
            }
            if (ei == null || eo == null) { c.close(); throw new Exception("ไม่พบช่องรับส่งข้อมูล"); }
            conn = c; iface = f; in = ei; out = eo;
            ctrl(0x00, 0, 0);        // reset
            ctrl(0x02, 0, 0);        // no flow control
            ctrl(0x09, 1, 0);        // latency 1 ms
            setBaud(10400);          // Honda K-Line
            ctrl(0x04, 0x0008, 0);   // 8N1
            purge();
            running = true;
            reader = new Thread(this::readLoop, "ftdi-rx");
            reader.start();
        }

        int ctrl(int req, int value, int index) {
            UsbDeviceConnection c = conn;
            if (c == null) return -1;
            return c.controlTransfer(0x40, req, value, index, null, 0, 1000);
        }

        boolean setBaud(int baud) {
            int[] frac = {0, 3, 2, 4, 1, 5, 6, 7};
            int div8 = Math.round(3000000f * 8 / baud);
            int ip = div8 >> 3, fr = div8 & 7;
            int enc = ip | (frac[fr] << 14);
            if (ip == 1 && fr == 0) enc = 0;
            return ctrl(0x03, enc & 0xFFFF, (enc >> 16) & 0xFFFF) >= 0;
        }

        boolean setBreak(boolean on) { return ctrl(0x04, 0x0008 | (on ? 0x4000 : 0), 0) >= 0; }

        void purge() {
            ctrl(0x00, 1, 0);
            ctrl(0x00, 2, 0);
            synchronized (rx) { rx.reset(); }
        }

        boolean write(byte[] b) {
            UsbDeviceConnection c = conn;
            if (c == null) return false;
            int off = 0;
            while (off < b.length) {
                int n = Math.min(b.length - off, out.getMaxPacketSize());
                byte[] chunk = new byte[n];
                System.arraycopy(b, off, chunk, 0, n);
                int w = c.bulkTransfer(out, chunk, n, 1000);
                if (w <= 0) return false;
                off += w;
            }
            return true;
        }

        void readLoop() {
            int mps = in.getMaxPacketSize();
            byte[] buf = new byte[mps * 4];
            while (running) {
                UsbDeviceConnection c = conn;
                if (c == null) break;
                int n = c.bulkTransfer(in, buf, buf.length, 50);
                if (n <= 2) continue;
                synchronized (rx) {
                    for (int p = 0; p < n; p += mps) {           // ตัด 2 ไบต์สถานะทุก packet
                        int end = Math.min(p + mps, n);
                        if (end - p > 2) rx.write(buf, p + 2, end - p - 2);
                    }
                }
            }
        }

        byte[] take() {
            synchronized (rx) { byte[] b = rx.toByteArray(); rx.reset(); return b; }
        }

        void close() {
            running = false;
            if (reader != null) { try { reader.join(200); } catch (Exception ignored) {} reader = null; }
            if (conn != null) {
                try { conn.releaseInterface(iface); } catch (Exception ignored) {}
                conn.close();
                conn = null;
            }
        }
    }

    void toast(String m) { ui.post(() -> Toast.makeText(this, m, Toast.LENGTH_LONG).show()); }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.appBack?appBack():false", v -> { if (!"true".equals(v)) finish(); });
    }

    @Override
    protected void onDestroy() {
        try { unregisterReceiver(usbRx); } catch (Exception ignored) {}
        ftdi.close();
        super.onDestroy();
    }
}
