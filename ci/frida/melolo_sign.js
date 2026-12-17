// Melolo sign-capture probe v4: dump pairs correctly (Frida 17: Java arrays expose
// .length via the wrapper, Map entrySet needs .size()? use Java.cast + explicit calls).
// v3 bug: a.length undefined for Java arrays passed through hooks, Map.entrySet()
// returned an object whose iterator() grip failed ("not a function") because Frida
// wraps overload resolution — fixed by calling with explicit overloads / using
// Java.use("java.util.Map") casts and array access via [i] on the wrapped array
// (Frida 17 arrays: a.length works ONLY on fresh wrappers; for hook args, wrap:
//   var arr = Java.cast(obj, Java.use("[Ljava.lang.String;")); arr.length)
// Pure logging passthrough. Logs ONLY tmtreader video_model-ish calls in full detail
// (URL + IN headers + z2 arg4 + z2 RET pairs + OUT headers) to keep log readable;
// other signed URLs logged as URL-only lines.
Java.perform(function () {
  function log(s) { console.log("[SIGN] " + s); }
  function str(o) { try { return "" + o; } catch (e) { return "<?>" + e; } }
  function isVM(url) {
    return url && (url.indexOf("video_model") >= 0 || url.indexOf("video_detail") >= 0);
  }
  function dumpMap(tag, m) {
    try {
      if (m === null || m === undefined) { log(tag + " = null"); return; }
      var mm = Java.cast(m, Java.use("java.util.Map"));
      var it = mm.entrySet().iterator();
      var n = 0;
      while (it.hasNext()) {
        var e = Java.cast(it.next(), Java.use("java.util.Map$Entry"));
        var k = str(e.getKey()), v = str(e.getValue());
        if (v.length > 600) v = v.slice(0, 600) + "...(" + v.length + ")";
        log(tag + "[" + (n++) + "] " + k + " = " + v);
        if (n > 40) { log(tag + " ...truncated"); break; }
      }
      log(tag + " size=" + n);
    } catch (e) { log(tag + " dump err: " + e + " val=" + str(m)); }
  }
  function dumpStrArr(tag, a) {
    try {
      if (a === null || a === undefined) { log(tag + " = null"); return; }
      var arr = Java.cast(a, Java.use("[Ljava.lang.String;"));
      var len = arr.length;
      log(tag + " len=" + len);
      for (var i = 0; i < len; i++) {
        var v = str(arr[i]);
        if (v.length > 600) v = v.slice(0, 600) + "...(" + v.length + ")";
        log(tag + "[" + i + "] " + v);
        if (i > 48) { log(tag + " ...truncated"); break; }
      }
    } catch (e) { log(tag + " dumpStrArr err: " + e + " val=" + str(a)); }
  }

  // 1) NetworkParams.tryAddSecurityFactor
  try {
    var NP = Java.use("com.bytedance.frameworks.baselib.network.http.NetworkParams");
    NP.tryAddSecurityFactor.overloads.forEach(function (ov) {
      ov.implementation = function () {
        var url = arguments[0], hdrs = arguments[1];
        var vm = isVM(str(url));
        if (vm) {
          log("tryAddSecurityFactor url=" + str(url));
          dumpMap("  IN headers", hdrs);
        }
        var r = this.tryAddSecurityFactor(url, hdrs);
        if (vm) dumpMap("  OUT headers", r);
        else log("signed url=" + str(url));
        return r;
      };
    });
    log("hooked NetworkParams.tryAddSecurityFactor");
  } catch (e) { log("hook NetworkParams fail: " + e); }

  // 2) s4 callback
  try {
    var S4 = Java.use("ms.bd.c.s4");
    S4.onCallToAddSecurityFactor.implementation = function (url, hdrs) {
      var vm = isVM(str(url));
      if (vm) {
        log("s4.onCallToAddSecurityFactor url=" + str(url));
        dumpMap("  IN", hdrs);
      }
      var r = this.onCallToAddSecurityFactor(url, hdrs);
      if (vm) {
        dumpMap("  OUT", r);
        try { log("  t4.handle(oO)=" + this.oO.value.oO.value); } catch (e) { log("  t4 err: " + e); }
      }
      return r;
    };
    log("hooked ms.bd.c.s4.onCallToAddSecurityFactor");
  } catch (e) { log("hook s4 fail: " + e); }

  // 3) native z2.a — sign opcodes only, dump arg4 + RET as String arrays
  try {
    var Z2 = Java.use("ms.bd.c.z2");
    var SIGN_OPS = { 0x3000001: 1, 0x6000001: 1, 0x200000a: 1 };
    Z2.a.implementation = function (op, type, handle, s, obj) {
      var interesting = !!SIGN_OPS[op] && isVM(str(s));
      var r = this.a(op, type, handle, s, obj);
      if (interesting) {
        log("z2.a opcode=0x" + op.toString(16) + " type=" + type + " handle=" + handle);
        log("  arg3=" + str(s));
        dumpStrArr("  arg4(flatHeaders)", obj);
        dumpStrArr("  RET(pairs)", r);
      }
      return r;
    };
    log("hooked ms.bd.c.z2.a");
  } catch (e) { log("hook z2 fail: " + e); }

  // 4) observe PlayerApiService (keep targets playing)
  try {
    var Svc = Java.use("seriessdk.com.dragon.read.saas.rpc.rpc.PlayerApiService");
    function tap(obs, tag) {
      try {
        var TU = Java.use("java.util.concurrent.TimeUnit");
        var v = obs.timeout(15, TU.SECONDS.value).blockingFirst();
        var code = "?";
        try { var f = v.getClass().getDeclaredField("code"); f.setAccessible(true); code = f.get(v); } catch (e) {}
        log(tag + " code=" + code);
      } catch (e) { log(tag + " err: " + e); }
    }
    Svc.OO8oo.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      log("PlayerApiService.mGetVideoModel called");
      var r = this.OO8oo(req); tap(r, "[SIGN-RESP mGetVideoModel]"); return r;
    };
    Svc.o00o8.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      log("PlayerApiService.getVideoModel called");
      var r = this.o00o8(req); tap(r, "[SIGN-RESP getVideoModel]"); return r;
    };
    log("hooked PlayerApiService (observe)");
  } catch (e) { log("hook PlayerApiService fail: " + e); }

  log("sign probe v4 installed");
});
