// Melolo SPADE plaintext probe v4: capture the DECRYPTED main_url inside the app.
//
// Why: fplay (fallback_api) answers plain HTTP 200 but its main_url is an HPKE
// (X25519 + ChaCha20-Poly1305) sealed blob (SPADE V2, option 0x756a in
// libttmplayer.so, prepareSpadeV2Options). The decrypted plaintext is a signed
// CDN URL (melolostatic). We cannot derive the HPKE private key offline, so we
// read the plaintext at the point the player already decrypted it.
//
// Strategy (defense in depth, all passthrough logging):
//  1) Hook MediaPlayer.setStringOption(int, String) — the app sets option
//     0x756a/0x90/0x40 with the spade_a string there (TTVideoEngineImpl).
//     Log every option value that looks like an spade/blob/URL.
//  2) Hook the native AEAD open path: libttmplayer imports EVP_AEAD_CTX_open,
//     X25519, HKDF. Attach to EVP_AEAD_CTX_open in libttmplayer — onLeave,
//     the plaintext buffer (arg4/out) holds the decrypted URL. Filter by
//     content (contains "http" or "melolostatic" or "video/tos") to avoid noise.
//  3) Generic Java fallback: hook URL opening in the player stack —
//     com.ss.ttm.player.MediaPlayer.setDataSource(...) overloads dump any
//     https URL argument (the final playable URL the player plays).
//  4) Keep the proven observe tap on PlayerApiService so ep playback triggers
//     the URL fetch; log response mainUrl/videoModel like melolo_hook.js.
//
// All hooks are logging-only passthrough. Native hook resolves the export by
// name inside libttmplayer.so; if the symbol is inlined/plt-redirected we fall
// back to Java-layer captures (1)+(3), which alone suffice to get plaintext.
Java.perform(function () {
  function log(s) { console.log("[SPADE] " + s); }
  function str(o) { try { return "" + o; } catch (e) { return "<?>" + e; } }
  function looksInteresting(s) {
    return s && (s.indexOf("melolostatic") >= 0 || s.indexOf("video/tos") >= 0 ||
                 s.indexOf("https://v") >= 0 || s.indexOf("fplay") >= 0 ||
                 s.indexOf("spade") >= 0);
  }

  // ---- 1) MediaPlayer.setStringOption ----
  try {
    var MP = Java.use("com.ss.ttm.player.MediaPlayer");
    var ms = MP.setStringOption.overloads;
    log("MediaPlayer.setStringOption overloads=" + ms.length);
    ms.forEach(function (ov) {
      ov.implementation = function () {
        var opt = arguments[0], val = arguments[1];
        var vs = str(val);
        // SPADE options: 0x756a (30058) V2, 0x90 (144) V1; also log encryption keys set on option 0x40 (64)
        if (opt === 0x756a || opt === 0x90 || opt === 0x40 || opt === 0x1d7 || opt === 0x1d8 || opt === 0x1ce || looksInteresting(vs) || vs.length > 120) {
          log("setStringOption opt=0x" + opt.toString(16) + " (" + opt + ") len=" + vs.length + " val=" + vs);
        }
        return this.setStringOption(opt, val);
      };
    });
    log("hooked MediaPlayer.setStringOption");
  } catch (e) { log("hook MediaPlayer fail: " + e); }

  // ---- 3) MediaPlayer.setDataSource (final playable URL) ----
  try {
    var MP2 = Java.use("com.ss.ttm.player.MediaPlayer");
    if (MP2.setDataSource) {
      MP2.setDataSource.overloads.forEach(function (ov) {
        ov.implementation = function () {
          for (var i = 0; i < arguments.length; i++) {
            var a = str(arguments[i]);
            if (a.indexOf("http") >= 0) log("setDataSource arg" + i + " len=" + a.length + " FULL=" + a);
          }
          return this.setDataSource.apply(this, arguments);
        };
      });
      log("hooked MediaPlayer.setDataSource (" + MP2.setDataSource.overloads.length + " overloads)");
    } else { log("MediaPlayer.setDataSource not found"); }
  } catch (e) { log("hook setDataSource fail: " + e); }

  // ---- 2) Native SPADE crypto: wait for libttcrypto, then hook helpers ----
  // v2 fix: v1 attached EVP_AEAD_CTX_open from app_process64 (system process),
  // because the app process had not loaded libttmplayer at spawn yet.  Now we
  // poll for the module *in this process* and only resolve exports from it.
  // If libttmplayer does not export the symbol directly, its PLT import still
  // lands in the app's crypto implementation; Interceptor on the PLT stub via
  // Module.getExportByName on the owning module is the correct target.
  var spadeNativeHooked = false;
  function hex(ptr, len) {
    try {
      if (!ptr || ptr.isNull() || !len || len <= 0 || len > 8192) return "";
      return hexdump(ptr, { length: len, ansi: false })
        .split("\n").map(function (l) { return l.replace(/^[^|]*\|/, "").replace(/\|.*$/, "").replace(/[^0-9a-fA-F]/g, ""); }).join("").toLowerCase();
    } catch (e) { return "err:" + e; }
  }
  function bytesToText(ptr, len) {
    try {
      if (!ptr || ptr.isNull() || !len || len <= 0 || len > 8192) return "";
      var u8 = new Uint8Array(Memory.readByteArray(ptr, len));
      var out = "";
      for (var i = 0; i < u8.length; i++) out += String.fromCharCode(u8[i]);
      return out;
    } catch (e) { return ""; }
  }
  function hookNativeOnce() {
    if (spadeNativeHooked) return true;
    // Enumerate ALL modules this process knows; log crypto-ish names once so the
    // next run shows the exact registered name (findModuleByName("libttcrypto.so")
    // missed in v3 because the loader registers it under a different name).
    var all = Process.enumerateModules();
    var names = [];
    for (var mi = 0; mi < all.length; mi++) names.push(all[mi].name);
    if (!hookNativeOnce._loggedNames) {
      hookNativeOnce._loggedNames = true;
      var cryptoish = names.filter(function (n) { return /ttcrypto|ttboring|ttmplayer|crypto|boringssl/i.test(n); });
      log("modules total=" + all.length + " cryptoish=" + (cryptoish.join(",") || "(none)"));
    }
    // Preferred owner: the app's own crypto lib (exports verified in ELF).
    var mod = null;
    var PREF = ["libttcrypto.so", "libttboringssl.so"];
    for (var pi = 0; pi < PREF.length && !mod; pi++) {
      try { mod = Process.findModuleByName(PREF[pi]); } catch (e) {}
    }
    if (!mod) {
      for (var mj = 0; mj < all.length; mj++) {
        var mn = all[mj].name;
        if (/ttcrypto|ttboringssl/i.test(mn)) { mod = all[mj]; break; }
      }
    }
    if (!mod) {
      // Last resort: first module exporting EVP_AEAD_CTX_open whose path is the
      // app's own lib dir (NOT /system).  System copies (libandroid_runtime)
      // are explicitly excluded -- v3 hooked those by mistake.
      for (var mk = 0; mk < all.length; mk++) {
        var mp = all[mk].path || "";
        if (mp.indexOf("/system/") === 0 || mp.indexOf("/apex/") === 0) continue;
        try {
          var cand = all[mk].getExportByName("EVP_AEAD_CTX_open");
          if (cand) { mod = all[mk]; log("crypto owner fallback (app path) module=" + all[mk].name + " path=" + mp); break; }
        } catch (e) {}
      }
    }
    if (!mod) return false;
    if (mod.path && (mod.path.indexOf("/system/") === 0 || mod.path.indexOf("/apex/") === 0)) {
      // Never hook a system crypto copy: the player calls its own bundled one.
      log("refusing system crypto module " + mod.name + " path=" + mod.path + " (waiting for app lib)");
      return false;
    }
    log("crypto module loaded name=" + mod.name + " base=" + mod.base + " size=" + mod.size + " path=" + mod.path);
    var done = 0;
    function attachExport(name, handlers) {
      var addr = null;
      try { addr = mod.getExportByName(name); } catch (e) {}
      if (!addr) {
        try { addr = Module.getExportByName(mod.name, name); } catch (e) {}
      }
      if (!addr) { log("export miss " + name + " in " + mod.name); return; }
      try {
        Interceptor.attach(addr, handlers);
        log("hooked native " + name + " @ " + addr);
        done++;
      } catch (e) { log("attach fail " + name + ": " + e); }
    }
    // EVP_AEAD_CTX_open(ctx, out, out_len*, out_maxlen, nonce, nonce_len, in, in_len, ad, ad_len)
    attachExport("EVP_AEAD_CTX_open", {
      onEnter: function (args) {
        this.outPtr = args[1];
        this.outLenPtr = args[2];
        this.inPtr = args[6];
        this.inLen = 0;
        try { this.inLen = args[7].toInt32(); } catch (e) {}
        this.noncePtr = args[4];
        this.nonceLen = 0;
        try { this.nonceLen = args[5].toInt32(); } catch (e) {}
      },
      onLeave: function (retval) {
        try {
          if (retval.toInt32() !== 1) return;
          var outLen = 0;
          try { outLen = this.outLenPtr.readU64().toNumber(); } catch (e) {}
          if (!outLen || outLen <= 0 || outLen > 8192) return;
          var txt = bytesToText(this.outPtr, outLen);
          var h = hex(this.outPtr, outLen);
          if (txt.indexOf("http") >= 0 || txt.indexOf("melolostatic") >= 0 || txt.indexOf("video/tos") >= 0 || txt.indexOf("byteintlapi") >= 0 || txt.indexOf("fplay") >= 0) {
            log("EVP_AEAD_CTX_open PLAINTEXT len=" + outLen + ": " + txt);
            log("EVP_AEAD_CTX_open PLAINTEXT_HEX len=" + outLen + ": " + h);
          }
        } catch (e) { log("aead onLeave err: " + e); }
      }
    });
    attachExport("X25519", {
      onEnter: function (args) {
        this.outPtr = args[0];
        try { log("X25519 priv=" + hex(args[1], 32) + " pub_enc=" + hex(args[2], 32)); } catch (e) {}
      },
      onLeave: function (retval) {
        try { if (retval.toInt32() === 1) log("X25519 shared=" + hex(this.outPtr, 32)); } catch (e) {}
      }
    });
    attachExport("X25519_public_from_private", {
      onEnter: function (args) {
        try { log("X25519_public_from_private priv=" + hex(args[1], 32)); } catch (e) {}
        this.outPtr = args[0];
      },
      onLeave: function (retval) {
        try { log("X25519_public_from_private out=" + hex(this.outPtr, 32)); } catch (e) {}
      }
    });
    attachExport("HKDF", {
      onEnter: function (args) {
        try {
          log("HKDF args0=" + args[0] + " args1=" + args[1] + " args2=" + args[2] + " args3=" + args[3] + " args4=" + args[4] +
              " key32=" + hex(args[1], 32) + " salt=" + hex(args[2], 16));
        } catch (e) { log("HKDF log err " + e); }
      }
    });
    spadeNativeHooked = done > 0;
    log("native spade hooks installed=" + done);
    return spadeNativeHooked;
  }
  if (!hookNativeOnce()) {
    log("crypto module (libttcrypto) not loaded at spawn; polling every 2s");
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      if (hookNativeOnce() || tries > 60) {
        clearInterval(iv);
        if (!spadeNativeHooked) log("crypto module never loaded after 120s (Java hooks still active)");
      }
    }, 2000);
  }

  // ---- 4) Observe PlayerApiService (proven pattern, keeps playback flowing) ----
  try {
    var Svc = Java.use("seriessdk.com.dragon.read.saas.rpc.rpc.PlayerApiService");
    function fv(o, n) { try { var f = o.getClass().getDeclaredField(n); f.setAccessible(true); return f.get(o); } catch (e) { return "<?>"; } }
    function dumpModel(tag, d) {
      if (!d || d === "<?>" || d === null) return;
      var mu = fv(d, "mainUrl"), vm = fv(d, "videoModel");
      log(tag + " mainUrl=" + (mu === null ? "null" : str(mu).slice(0, 700)));
      if (vm && vm !== "<?>" && vm !== null) log(tag + " videoModel(head)=" + str(vm).slice(0, 700));
    }
    function tap(obs, tag) {
      try {
        var TU = Java.use("java.util.concurrent.TimeUnit");
        var v = obs.timeout(15, TU.SECONDS.value).blockingFirst();
        log(tag + " code=" + fv(v, "code") + " msg=" + fv(v, "message"));
        var d = fv(v, "data");
        try {
          var it = d.entrySet().iterator();
          while (it.hasNext()) { var e = it.next(); log(tag + " dataMap[" + e.getKey() + "]"); dumpModel(tag + " mapVal", e.getValue()); }
        } catch (e) {}
        dumpModel(tag + " data", d);
      } catch (e) { log(tag + " tap err: " + e); }
    }
    Svc.OO8oo.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      log("PlayerApiService.mGetVideoModel called");
      var r = this.OO8oo(req); tap(r, "[SPADE-RESP mGetVideoModel]"); return r;
    };
    Svc.o00o8.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      log("PlayerApiService.getVideoModel called");
      var r = this.o00o8(req); tap(r, "[SPADE-RESP getVideoModel]"); return r;
    };
    log("hooked PlayerApiService (observe)");
  } catch (e) { log("hook PlayerApiService fail: " + e); }

  log("spade probe v4 installed");
});
