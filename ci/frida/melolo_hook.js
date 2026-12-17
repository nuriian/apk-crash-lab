// Melolo Frida hooks v3: capture drm_auth + video_model request/response WITHOUT registerClass.
// v2 finding: Java.registerClass crashes inside this app ("replace" TypeError - likely an
//             obfuscated runtime). v3 taps responses by hooking Observable.subscribe(Consumer)
//             indirectly: instead wrap the returned Observable's subscribe methods via a
//             Java.choose-free approach — hook io.reactivex.Observable.subscribe overloads
//             is too broad. Better: use Java.cast + dynamic proxy via java.lang.reflect.Proxy
//             with an InvocationHandler defined through Java.registerClass? That also needs
//             a class. Alternative that avoids new classes entirely:
//             hook the *subscriber* side: Observable.subscribeWith? Simplest robust path:
//             hook java.util.Observable? No.
//             Pragmatic v3: do NOT subscribe at all. Instead, after calling the original,
//             synchronously block-subscribe on a COPY via .test()? RxJava2 Observable.test()
//             returns TestObserver — calling test() on the same cold Observable re-executes
//             the request (second network call, wasteful but harmless) and gives us values
//             via TestSubscriber.values().values() list. Cold RPC observables re-run cleanly.
//             Even simpler + zero extra network: hook SaaSVideoModelData construction? No.
//             Go with .test() tap (documented behavior: observables here are cold RPC calls).
Java.perform(function () {
  function log(s) { console.log("[FRIDA] " + s); }

  function fv(obj, name) {
    try { var f = obj.getClass().getDeclaredField(name); f.setAccessible(true); return f.get(obj); }
    catch (e) { return "<?>"; }
  }
  function dumpModel(tag, d) {
    if (!d || d === "<?>" || d === null) { log(tag + " model=null"); return; }
    log(tag + " mainUrl=" + fv(d, "mainUrl"));
    log(tag + " backupUrl=" + fv(d, "backupUrl"));
    log(tag + " playAuthToken=" + fv(d, "playAuthToken"));
    log(tag + " videoModel=" + fv(d, "videoModel"));
    log(tag + " expireTime=" + fv(d, "expireTime") + " isTrial=" + fv(d, "isTrialVideo"));
    log(tag + " size=" + fv(d, "videoWidth") + "x" + fv(d, "videoHeight"));
  }
  function dumpResp(tag, resp) {
    try {
      if (!resp) { log(tag + " resp=null"); return; }
      log(tag + " respClass=" + resp.getClass().getName());
      log(tag + " code=" + fv(resp, "code") + " message=" + fv(resp, "message") + " debugInfo=" + fv(resp, "debugInfo"));
      var d = fv(resp, "data");
      log(tag + " data=" + d);
      dumpModel(tag + " data", d);
      // multi shapes: dataMap / modelMap / videoModelMap fields, or data is Map/List
      ["dataMap", "modelMap", "videoModelMap", "videoModels", "models", "map"].forEach(function (nm) {
        var v = fv(resp, nm);
        if (v && v !== "<?>" && v !== null) log(tag + " " + nm + "=" + v);
      });
      try {
        var it = d.entrySet().iterator();
        while (it.hasNext()) { var e = it.next(); log(tag + " dataMap[" + e.getKey() + "]=" + e.getValue()); dumpModel(tag + " mapVal", e.getValue()); }
      } catch (e) {}
      try {
        var sz = d.size();
        for (var i = 0; i < sz; i++) { log(tag + " list[" + i + "]=" + d.get(i)); dumpModel(tag + " listVal", d.get(i)); }
      } catch (e) {}
      var fields = resp.getClass().getDeclaredFields();
      for (var j = 0; j < fields.length; j++) {
        try {
          fields[j].setAccessible(true);
          var val = fields[j].get(resp);
          var s = (val === null ? "null" : "" + val);
          log(tag + " field." + fields[j].getName() + "=" + s.slice(0, 800));
        } catch (e) {}
      }
    } catch (e) { log(tag + " dumpResp err: " + e); }
  }
  function tapObs(obs, tag) {
    // Cold-observable tap: re-subscribe via test() to observe a copy of the emission.
    // Safe here: RPC observables are cold; app's own subscription still proceeds normally.
    try {
      var to = obs.test();
      // test() subscribes immediately; values arrive async — poll briefly then dump.
      var vals = to.values();
      // vals() returns List of emitted items (may still be filling); check count now and again after delay via timeout in JS
      function check(n) {
        try {
          var list = to.values();
          log(tag + " test() values=" + list.size());
          for (var i = 0; i < list.size(); i++) dumpResp(tag + " item" + i, list.get(i));
          var errs = to.errors();
          if (errs.size() > 0) log(tag + " errors=" + errs.get(0));
        } catch (e) { log(tag + " check err: " + e); }
      }
      check(0);
      setTimeout(function () { check(1); }, 3000);
      setTimeout(function () { check(2); }, 8000);
    } catch (e) { log(tag + " tapObs(test) err: " + e); }
  }

  // 1) TTPlayer.createDrmAuth(Context) -> Map
  try {
    var TTPlayer = Java.use("com.ss.ttm.player.TTPlayer");
    TTPlayer.createDrmAuth.overload("android.content.Context").implementation = function (ctx) {
      var r = this.createDrmAuth(ctx);
      try {
        log("TTPlayer.createDrmAuth -> " + r);
        if (r) { var it = r.entrySet().iterator(); while (it.hasNext()) { var e = it.next(); log("  DRM " + e.getKey() + " = " + e.getValue()); } }
      } catch (e) { log("drm dump err: " + e); }
      return r;
    };
    log("hooked TTPlayer.createDrmAuth");
  } catch (e) { log("TTPlayer hook fail: " + e); }

  // 2) TTVideoEngine.createDrmAuth() -> DrmAuth
  try {
    var TTV = Java.use("com.ss.ttvideoengine.TTVideoEngine");
    TTV.createDrmAuth.overload().implementation = function () {
      var r = this.createDrmAuth();
      try {
        log("TTVideoEngine.createDrmAuth -> " + r);
        if (r) { log("  kek=" + r.getDrmKekPublicKey()); log("  nonce=" + r.getNonce()); log("  sign=" + r.getSign()); log("  ts=" + r.getTimestampMs()); }
      } catch (e) { log("ttv drm dump err: " + e); }
      return r;
    };
    log("hooked TTVideoEngine.createDrmAuth");
  } catch (e) { log("TTVideoEngine hook fail: " + e); }

  // 3) PlayerApiService both entry points
  function dumpReq(tag, req) {
    try {
      log(tag + " videoId=" + req.videoId.value);
      log(tag + " videoContentType=" + req.videoContentType.value);
      var da = req.drmAuth.value;
      if (da) {
        log(tag + " drmAuth.kekPublicKey=" + da.kekPublicKey.value);
        log(tag + " drmAuth.sign=" + da.sign.value);
        log(tag + " drmAuth.nonce=" + da.nonce.value);
        log(tag + " drmAuth.timestampMs=" + da.timestampMs.value);
      } else { log(tag + " drmAuth=null"); }
      var bp = req.bizParam.value;
      if (bp) {
        try { log(tag + " bizParam.videoPlatform=" + bp.videoPlatform.value); } catch (e) {}
        try { log(tag + " bizParam.videoIdType=" + bp.videoIdType.value); } catch (e) {}
        try { log(tag + " bizParam.callerScene=" + bp.callerScene.value); } catch (e) {}
        try { log(tag + " bizParam.useOsPlayer=" + bp.useOsPlayer.value); } catch (e) {}
        try { log(tag + " bizParam.deviceLevel=" + bp.deviceLevel.value); } catch (e) {}
      }
      var mv = req.mixedVideoIdMap.value;
      if (mv) {
        try { var it2 = mv.entrySet().iterator(); while (it2.hasNext()) { var e2 = it2.next(); log(tag + " mixed[" + e2.getKey() + "]=" + e2.getValue()); } }
        catch (e) { try { log(tag + " mixedVideoIdMap=" + mv.toString()); } catch (e2) {} }
      }
    } catch (e) { log(tag + " dumpReq err: " + e); }
  }
  try {
    var Svc = Java.use("seriessdk.com.dragon.read.saas.rpc.rpc.PlayerApiService");
    Svc.o00o8.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      dumpReq("[VM-REQ getVideoModel]", req);
      var r = this.o00o8(req);
      tapObs(r, "[VM-RESP getVideoModel]");
      return r;
    };
    Svc.OO8oo.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      dumpReq("[VM-REQ mGetVideoModel]", req);
      var r = this.OO8oo(req);
      tapObs(r, "[VM-RESP mGetVideoModel]");
      return r;
    };
    log("hooked PlayerApiService (v3 test-tap)");
  } catch (e) { log("PlayerApiService hook fail: " + e); }
});
