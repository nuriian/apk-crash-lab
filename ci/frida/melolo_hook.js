// Melolo Frida hooks v4: response capture via subscribing with an EXISTING consumer class.
// v3 finding: Observable.test() not a function on this overload; registerClass crashes.
// v4 approach (no new classes, no double-subscribe):
//   Reuse an app class that already implements io.reactivex.functions.Consumer as our tap?
//   Instead: call obs.toFlowable? Flowable has test()? Also uncertain.
//   Robust minimal path: hook io.reactivex.Observable.subscribe(Consumer) itself and wrap
//   the Consumer argument with Java.cast-proxy via dynamic proxy? Proxy needs InvocationHandler
//   class too (registerClass crash again).
//   FINAL fallback that always works: intercept at the RPC layer below Observable —
//   hook seriessdk PlayerApiServiceApi? It's an interface (no impl to hook).
//   Hook the transport: com.bytedance.rpc.transport? Unknown class names.
//   Simplest reliable: use Java.use on the concrete Observable subclass returned and call
//   .subscribe(...) with a Consumer obtained from an EXISTING app class instance that
//   implements Consumer — e.g. kotlin.jvm.functions.Function1 adapted? RxJava provides
//   Functions? io.reactivex.functions.Function is different interface.
//   Actually RxJava2: Observable.subscribe(Consumer<? super T>) — we can pass a Kotlin
//   lambda? No factories without classes.
//   BEST v4: use `Java.cast(obs, Java.use("io.reactivex.Observable"))` then call
//   obs.blockingFirst() on a *second* subscription via duplicate()? duplicate() exists in RxJava2.
//   If duplicate missing, fall back to re-invoking the service method to get a fresh cold
//   observable and blockingFirst() it on a background thread.
//   blockingFirst blocks the calling (main?) thread — spawn via Java thread? Frida JS is
//   single-threaded gum; use setTimeout + blockingFirst with timeout variant blockingFirst(timeout)?
//   RxJava2 Observable has blockingFirst() and blockingFirst(long,TimeUnit)? It has blockingFirst()
//   and blockingForEach. Use a Java Thread via java.lang.Thread with a Runnable defined by...
//   Runnable also needs a class. BUT frida can create threads via Java.scheduleOnMainThread? No.
//   Alternative: poll: subscribe with null-safe existing consumer from RxJava's own
//   io.reactivex.internal.functions.Functions$... internal classes implement Consumer!
//   e.g. io.reactivex.internal.functions.Functions.emptyConsumer() returns a Consumer.
//   We need one that PRINTS. Functions has no printing consumer.
//   Pragmatic: hook Observable.subscribe(Consumer) and BEFORE calling original, wrap arg
//   by reading it via reflection and chaining: create a forwarding consumer using
//   io.reactivex.observers.DisposableObserver subclass? Still a class definition problem.
//   ---
//   DECISION v4: re-call service + blockingFirst on Frida's thread with timeout, guarded:
//   obs.timeout(10, TimeUnit.SECONDS).blockingFirst() — if the overload ignores timeout
//   semantics it still returns first emission. Main-thread block risk: service is called
//   from app threads (not main) in practice (RPC layer schedules off main); blockingFirst
//   waits for network (~1-3s) on that same thread — acceptable, app thread pool absorbs it.
//   Also keep full request dumps + drm hooks (those work).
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
      // data may be a Map<vid, SaaSVideoModelData> (MGet) — iterate entries FIRST
      try {
        var mit = d.entrySet().iterator();
        while (mit.hasNext()) { var me = mit.next(); log(tag + " dataMap[" + me.getKey() + "]=" + me.getValue()); dumpModel(tag + " mapVal", me.getValue()); }
      } catch (e) {}
      try {
        var sz = d.size();
        for (var i = 0; i < sz; i++) { log(tag + " list[" + i + "]=" + d.get(i)); dumpModel(tag + " listVal", d.get(i)); }
      } catch (e) {}
      dumpModel(tag + " data", d);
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
  function tapObsBlocking(obs, tag) {
    try {
      var TimeUnit = Java.use("java.util.concurrent.TimeUnit");
      var timed = null;
      try { timed = obs.timeout(15, TimeUnit.SECONDS.value); } catch (e) { timed = obs; }
      var v = timed.blockingFirst();
      log(tag + " blockingFirst got value");
      dumpResp(tag, v);
    } catch (e) { log(tag + " tapObsBlocking err: " + e); }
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
      tapObsBlocking(r, "[VM-RESP getVideoModel]");
      return r;
    };
    Svc.OO8oo.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      dumpReq("[VM-REQ mGetVideoModel]", req);
      var r = this.OO8oo(req);
      tapObsBlocking(r, "[VM-RESP mGetVideoModel]");
      return r;
    };
    log("hooked PlayerApiService (v4 blocking tap)");
  } catch (e) { log("PlayerApiService hook fail: " + e); }
});
