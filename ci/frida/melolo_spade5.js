// Melolo SPADE plaintext probe v5: Java-layer capture of the FINAL playable URL.
//
// Why v5: native hooks (v1-v4) never fired because frida-server x86_64 on the
// x86_64 emulator cannot see the arm64-translated libttcrypto.so in
// Process.enumerateModules() (capture21 proved: main load ttcrypto done in the
// SAME pid, yet module list showed only system libcrypto). The decrypted URL
// must cross Java though: TTVideoEngineImpl._mdlUrl(...) returns the final URL
// string (or an mdl:// proxy URL wrapping it) right before handing it to the
// native player. Hooking its return value + allVideoURLs + getVideoInfo gives
// the plaintext without any native instrumentation.
//
// Chain (static, smali):
//   IVideoModel.allVideoURLs(Resolution, Map)  [VideoModel -> VideoRef]
//     -> VideoRef.getVideoInfo(...).getValueStrArr(0x10) = [mainUrlVer2, backupVer2...]
//       (i.e. the SPADE-decrypted? NO -- these are the raw MainPlayUrl strings;
//        decryption to CDN URL happens inside _mdlUrl / native prepare)
//   TTVideoEngineImpl._mdlUrl(...) -> final String (https CDN url OR mdl://...)
//   MediaPlayer.setStringOption(0x756a/0x90/0x40) + setDataSource keep as backup.
//
// Pure logging passthrough. Logs full return strings (URLs can be ~700 chars).
Java.perform(function () {
  function log(s) { console.log("[SPADE5] " + s); }
  function str(o) { try { return "" + o; } catch (e) { return "<?>" + e; } }
  function dumpArr(tag, a) {
    try {
      if (a === null) { log(tag + " = null"); return; }
      var arr = Java.cast(a, Java.use("[Ljava.lang.String;"));
      log(tag + " len=" + arr.length);
      for (var i = 0; i < arr.length; i++) log(tag + "[" + i + "] " + str(arr[i]));
    } catch (e) { log(tag + " dump err: " + e + " val=" + str(a)); }
  }

  // ---- 1) TTVideoEngineImpl._mdlUrl return (final playable URL) ----
  try {
    var Impl = Java.use("com.ss.ttvideoengine.TTVideoEngineImpl");
    var mdls = Impl._mdlUrl.overloads;
    log("TTVideoEngineImpl._mdlUrl overloads=" + mdls.length);
    mdls.forEach(function (ov) {
      ov.implementation = function () {
        var r = this._mdlUrl.apply(this, arguments);
        log("_mdlUrl RET=" + str(r));
        // also dump the VideoInfo arg (index 6 in the 12-arg sig) url fields
        try {
          var vi = arguments[6];
          if (vi) {
            log("  VideoInfo mainUrl(getValueStr?) skip-fields");
            ["mMainUrl", "mMainUrlVer2", "mBackupUrl1", "mBackupUrl1Ver2", "mSpadea", "mSpadeAV2", "mSpadeaVer2"].forEach(function (f) {
              try {
                var fld = vi.getClass().getDeclaredField(f);
                fld.setAccessible(true);
                log("  VideoInfo." + f + "=" + str(fld.get(vi)));
              } catch (e) {}
            });
            try { dumpArr("  VideoInfo.getValueStrArr(0x10)", vi.getValueStrArr(0x10)); } catch (e) {}
          }
        } catch (e) { log("  VideoInfo dump err: " + e); }
        return r;
      };
    });
    log("hooked TTVideoEngineImpl._mdlUrl");
  } catch (e) { log("hook _mdlUrl fail: " + e); }

  // ---- 2) IVideoModel.allVideoURLs (raw URL array before _mdlUrl) ----
  ["com.ss.ttvideoengine.model.VideoModel", "com.ss.ttvideoengine.model.VideoRef"].forEach(function (cn) {
    try {
      var C = Java.use(cn);
      if (!C.allVideoURLs) { log(cn + " no allVideoURLs"); return; }
      C.allVideoURLs.overloads.forEach(function (ov) {
        ov.implementation = function () {
          var r = this.allVideoURLs.apply(this, arguments);
          log(cn + ".allVideoURLs RET:");
          dumpArr("  ", r);
          return r;
        };
      });
      log("hooked " + cn + ".allVideoURLs");
    } catch (e) { log("hook " + cn + " fail: " + e); }
  });

  // ---- 3) VideoInfo.setValue(int, String[]) -- the write side of the URL array ----
  try {
    var VI = Java.use("com.ss.ttvideoengine.model.VideoInfo");
    VI.setValue.overload("int", "[Ljava.lang.String;").implementation = function (idx, arr) {
      if (idx === 0x10) { log("VideoInfo.setValue(0x10, urls):"); dumpArr("  ", arr); }
      return this.setValue(idx, arr);
    };
    log("hooked VideoInfo.setValue");
  } catch (e) { log("hook VideoInfo.setValue fail: " + e); }

  // ---- 4) MediaPlayer.setStringOption + setDataSource (backup, from v1) ----
  try {
    var MP = Java.use("com.ss.ttm.player.MediaPlayer");
    MP.setStringOption.overloads.forEach(function (ov) {
      ov.implementation = function (opt, val) {
        var vs = str(val);
        if (opt === 0x756a || opt === 0x90 || opt === 0x40 || vs.indexOf("http") >= 0 || vs.length > 120) {
          log("setStringOption opt=0x" + opt.toString(16) + " len=" + vs.length + " val=" + vs);
        }
        return this.setStringOption(opt, val);
      };
    });
    log("hooked MediaPlayer.setStringOption");
  } catch (e) { log("hook MediaPlayer.setStringOption fail: " + e); }
  try {
    var MP2 = Java.use("com.ss.ttm.player.MediaPlayer");
    MP2.setDataSource.overloads.forEach(function (ov) {
      ov.implementation = function () {
        for (var i = 0; i < arguments.length; i++) {
          var a = str(arguments[i]);
          if (a.indexOf("http") >= 0 || a.indexOf("mdl://") >= 0) log("setDataSource arg" + i + " FULL=" + a);
        }
        return this.setDataSource.apply(this, arguments);
      };
    });
    log("hooked MediaPlayer.setDataSource");
  } catch (e) { log("hook setDataSource fail: " + e); }

  // ---- 5) Observe PlayerApiService (proven pattern, keeps playback flowing) ----
  try {
    var Svc = Java.use("seriessdk.com.dragon.read.saas.rpc.rpc.PlayerApiService");
    function fv(o, n) { try { var f = o.getClass().getDeclaredField(n); f.setAccessible(true); return f.get(o); } catch (e) { return "<?>"; } }
    function tap(obs, tag) {
      try {
        var TU = Java.use("java.util.concurrent.TimeUnit");
        var v = obs.timeout(15, TU.SECONDS.value).blockingFirst();
        log(tag + " code=" + fv(v, "code") + " msg=" + fv(v, "message"));
      } catch (e) { log(tag + " tap err: " + e); }
    }
    Svc.OO8oo.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      log("PlayerApiService.mGetVideoModel called");
      var r = this.OO8oo(req); tap(r, "[SPADE5-RESP mGetVideoModel]"); return r;
    };
    Svc.o00o8.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      log("PlayerApiService.getVideoModel called");
      var r = this.o00o8(req); tap(r, "[SPADE5-RESP getVideoModel]"); return r;
    };
    log("hooked PlayerApiService (observe)");
  } catch (e) { log("hook PlayerApiService fail: " + e); }

  log("spade probe v5 installed");
});
