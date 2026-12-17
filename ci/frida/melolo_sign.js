// Melolo sign-capture probe v3: hook the REAL sign path instead of guessing URL builders.
// Chain (static, from smali):
//   SsCronetHttpClient / CronetClient -> NetworkParams.tryAddSecurityFactor(url, headers)
//     -> AddSecurityFactorProcessCallback.onCallToAddSecurityFactor (ms.bd.c.s4)
//       -> native z2.a(opcode 0x3000001|0x6000001, type, handle(t4.oO), url, headersFlat[])
//          returns String[] pairs [headerName, headerValue, ...]  (x-argus/x-gorgon/x-ladon/x-khronos/...)
// Also hook the two generic entry points so we see inputs AND outputs for every request:
//   - com.bytedance.frameworks.baselib.network.http.NetworkParams.tryAddSecurityFactor(String, Map)
//   - ms.bd.c.s4.onCallToAddSecurityFactor(String, Map)
//   - ms.bd.c.z2.a(I,I,J,String,Object) native return pairs (only opcode 0x3000001/0x6000001 logged)
// Plus: PlayerApiService observe (existing proven pattern) to keep the app playing targets,
// and dump t4 handle + device_id/iid from the app's own params (for later replay tests).
// Pure logging — passthrough, never modifies arguments or return values.
Java.perform(function () {
  function log(s) { console.log("[SIGN] " + s); }
  function str(o) { try { return "" + o; } catch (e) { return "<?>" + e; } }
  function dumpMap(tag, m) {
    try {
      if (m === null) { log(tag + " = null"); return; }
      var it = m.entrySet().iterator();
      var n = 0;
      while (it.hasNext()) {
        var e = it.next();
        var k = str(e.getKey()), v = str(e.getValue());
        if (v.length > 400) v = v.slice(0, 400) + "...(" + v.length + ")";
        log(tag + "[" + (n++) + "] " + k + " = " + v);
        if (n > 40) { log(tag + " ...truncated"); break; }
      }
      log(tag + " size=" + n);
    } catch (e) { log(tag + " dump err: " + e); }
  }
  function dumpArr(tag, a) {
    try {
      if (a === null) { log(tag + " = null"); return; }
      var len = a.length;
      log(tag + " len=" + len);
      for (var i = 0; i < len; i++) {
        var v = str(a[i]);
        if (v.length > 400) v = v.slice(0, 400) + "...(" + v.length + ")";
        log(tag + "[" + i + "] " + v);
        if (i > 40) { log(tag + " ...truncated"); break; }
      }
    } catch (e) { log(tag + " dumpArr err: " + e); }
  }

  // 1) NetworkParams.tryAddSecurityFactor — generic entry (all TTNet requests)
  try {
    var NP = Java.use("com.bytedance.frameworks.baselib.network.http.NetworkParams");
    var ms = NP.tryAddSecurityFactor.overloads;
    log("NetworkParams.tryAddSecurityFactor overloads=" + ms.length);
    ms.forEach(function (ov) {
      ov.implementation = function () {
        var url = arguments[0], hdrs = arguments[1];
        log("tryAddSecurityFactor url=" + str(url));
        dumpMap("  IN headers", hdrs);
        var r = this.tryAddSecurityFactor(url, hdrs);
        dumpMap("  OUT headers", r);
        return r;
      };
    });
    log("hooked NetworkParams.tryAddSecurityFactor");
  } catch (e) { log("hook NetworkParams fail: " + e); }

  // 2) s4.onCallToAddSecurityFactor — the metasec callback itself
  try {
    var S4 = Java.use("ms.bd.c.s4");
    S4.onCallToAddSecurityFactor.implementation = function (url, hdrs) {
      log("s4.onCallToAddSecurityFactor url=" + str(url));
      dumpMap("  IN", hdrs);
      var r = this.onCallToAddSecurityFactor(url, hdrs);
      dumpMap("  OUT", r);
      try {
        var t4 = this.oO.value;
        log("  t4.handle(oO)=" + t4.oO.value + " t4=" + t4);
      } catch (e) { log("  t4 read err: " + e); }
      return r;
    };
    log("hooked ms.bd.c.s4.onCallToAddSecurityFactor");
  } catch (e) { log("hook s4 fail: " + e); }

  // 3) native z2.a — log ONLY the sign opcodes (0x3000001, 0x6000001, 0x200000a frameSign)
  try {
    var Z2 = Java.use("ms.bd.c.z2");
    var SIGN_OPS = { 0x3000001: "sign3000001", 0x6000001: "sign6000001", 0x200000a: "frameSign200000a" };
    Z2.a.implementation = function (op, type, handle, s, obj) {
      var tag = SIGN_OPS[op];
      var r = this.a(op, type, handle, s, obj);
      if (tag) {
        log("z2.a opcode=0x" + op.toString(16) + " (" + tag + ") type=" + type +
            " handle=" + handle + " arg3=" + str(s));
        dumpArr("  arg4(flatHeaders)", obj);
        dumpArr("  RET(pairs)", r);
      }
      return r;
    };
    log("hooked ms.bd.c.z2.a (sign opcodes only)");
  } catch (e) { log("hook z2 fail: " + e); }

  // 4) device ids the app itself uses (common params) — try the usual holders, best-effort
  try {
    var NP2 = Java.use("com.bytedance.frameworks.baselib.network.http.NetworkParams");
    var fields = NP2.class.getDeclaredFields();
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      log("NetworkParams.field " + f.getName() + " " + f.getType().getName());
    }
  } catch (e) { log("NetworkParams fields err: " + e); }

  // 5) keep app playing (proven observe pattern) so sign calls for video_model happen
  try {
    var Svc = Java.use("seriessdk.com.dragon.read.saas.rpc.rpc.PlayerApiService");
    function tapObsBlocking(obs, tag) {
      try {
        var TimeUnit = Java.use("java.util.concurrent.TimeUnit");
        var timed = null;
        try { timed = obs.timeout(15, TimeUnit.SECONDS.value); } catch (e2) { timed = obs; }
        var v = timed.blockingFirst();
        log(tag + " blockingFirst got value code=" + (function () {
          try { var f = v.getClass().getDeclaredField("code"); f.setAccessible(true); return f.get(v); } catch (e3) { return "?"; }
        })());
      } catch (e2) { log(tag + " tap err: " + e2); }
    }
    Svc.OO8oo.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      log("PlayerApiService.mGetVideoModel called");
      var r = this.OO8oo(req);
      tapObsBlocking(r, "[SIGN-RESP mGetVideoModel]");
      return r;
    };
    Svc.o00o8.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      log("PlayerApiService.getVideoModel called");
      var r = this.o00o8(req);
      tapObsBlocking(r, "[SIGN-RESP getVideoModel]");
      return r;
    };
    log("hooked PlayerApiService (observe)");
  } catch (e) { log("hook PlayerApiService fail: " + e); }

  log("sign probe v3 installed");
});
