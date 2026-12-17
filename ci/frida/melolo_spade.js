// Melolo SPADE plaintext probe v1: capture the DECRYPTED main_url inside the app.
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
        if (opt === 0x756a || opt === 0x90 || opt === 0x40 || looksInteresting(vs)) {
          log("setStringOption opt=0x" + opt.toString(16) + " (" + opt + ") val=" +
              (vs.length > 700 ? vs.slice(0, 700) + "...(" + vs.length + ")" : vs));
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
            if (a.indexOf("http") >= 0) log("setDataSource arg" + i + "=" + (a.length > 700 ? a.slice(0, 700) + "...(" + a.length + ")" : a));
          }
          return this.setDataSource.apply(this, arguments);
        };
      });
      log("hooked MediaPlayer.setDataSource (" + MP2.setDataSource.overloads.length + " overloads)");
    } else { log("MediaPlayer.setDataSource not found"); }
  } catch (e) { log("hook setDataSource fail: " + e); }

  // ---- 2) Native EVP_AEAD_CTX_open plaintext capture ----
  try {
    var mod = Process.findModuleByName("libttmplayer.so");
    if (!mod) { log("libttmplayer not loaded yet (will retry via enumerateModules poll)"); }
    else { log("libttmplayer base=" + mod.base + " size=" + mod.size); }
    var addr = null;
    try { addr = mod ? mod.getExportByName("EVP_AEAD_CTX_open") : null; } catch (e) { addr = null; }
    if (!addr) {
      // EVP functions may live in libcrypto loaded by ttmplayer; search all modules
      var mods = Process.enumerateModules();
      for (var i = 0; i < mods.length; i++) {
        try { var a2 = mods[i].getExportByName("EVP_AEAD_CTX_open"); if (a2) { addr = a2; log("EVP_AEAD_CTX_open in " + mods[i].name + " @ " + a2); break; } } catch (e) {}
      }
    }
    if (addr) {
      Interceptor.attach(addr, {
        onEnter: function (args) {
          // EVP_AEAD_CTX_open(ctx, out, out_len, out_maxlen, nonce, nonce_len, in, in_len, ad, ad_len)
          this.outPtr = args[1]; this.inPtr = args[6]; this.inLen = args[7].toInt32();
          this.outLenPtr = args[2];
        },
        onLeave: function (retval) {
          try {
            if (retval.toInt32() !== 1) return;
            var outLen = 0;
            try { outLen = this.outLenPtr.readU64().toNumber(); } catch (e) {}
            if (!outLen || outLen <= 0 || outLen > 8192) return;
            var s = "";
            try { s = this.outPtr.readUtf8String(outLen); } catch (e) { try { s = this.outPtr.readCString(); } catch (e2) {} }
            if (s && (s.indexOf("http") >= 0 || s.indexOf("melolostatic") >= 0 || s.indexOf("video/tos") >= 0 || s.indexOf("byteintlapi") >= 0)) {
              log("EVP_AEAD_CTX_open PLAINTEXT len=" + outLen + ": " + s);
            }
          } catch (e) { log("aead onLeave err: " + e); }
        }
      });
      log("hooked EVP_AEAD_CTX_open @ " + addr);
    } else { log("EVP_AEAD_CTX_open export not found (Java hooks still active)"); }
  } catch (e) { log("native hook fail: " + e); }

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

  log("spade probe v1 installed");
});
