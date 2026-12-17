// Melolo Frida hooks v2: capture drm_auth (native) + video_model request/response.
// v1 finding: prefetch uses mGetVideoModel with drmAuth=null and SUCCEEDS (video plays),
//             but response consumer crashed via registerClass ("replace" TypeError).
// v2: response capture via Observable.subscribe(Consumer) with a Proxy-based consumer
//     registered ONCE with a fixed tag via a global; also dump via reflection-safe toString.
//     Also hook TTVideoEngine.createDrmAuth + TTPlayer.createDrmAuth, and log every
//     GetVideoModelRequest including the post-onboarding single getVideoModel call.
Java.perform(function () {
  function log(s) { console.log("[FRIDA] " + s); }

  // ---- shared response dumper (reflection-safe: works for both single + multi shapes) ----
  function dumpResp(tag, resp) {
    try {
      var clsName = resp.getClass().getName();
      log(tag + " respClass=" + clsName);
      // try common fields without assuming types
      function fv(obj, name) {
        try { var f = obj.getClass().getDeclaredField(name); f.setAccessible(true); return f.get(obj); }
        catch (e) { return "<?>"; }
      }
      log(tag + " code=" + fv(resp, "code") + " message=" + fv(resp, "message") + " debugInfo=" + fv(resp, "debugInfo"));
      var d = fv(resp, "data");
      log(tag + " data=" + d);
      if (d && d !== "<?>" && d !== null) {
        log(tag + " data.mainUrl=" + fv(d, "mainUrl"));
        log(tag + " data.backupUrl=" + fv(d, "backupUrl"));
        log(tag + " data.playAuthToken=" + fv(d, "playAuthToken"));
        log(tag + " data.videoModel=" + fv(d, "videoModel"));
        log(tag + " data.expireTime=" + fv(d, "expireTime") + " isTrial=" + fv(d, "isTrialVideo"));
        log(tag + " data.size=" + fv(d, "videoWidth") + "x" + fv(d, "videoHeight"));
        // if data is a Map (multi), iterate entries
        try {
          var it = d.entrySet().iterator();
          while (it.hasNext()) {
            var e = it.next();
            var v = e.getValue();
            log(tag + " dataMap[" + e.getKey() + "]=" + v);
            if (v) {
              log(tag + "  .mainUrl=" + fv(v, "mainUrl"));
              log(tag + "  .backupUrl=" + fv(v, "backupUrl"));
              log(tag + "  .playAuthToken=" + fv(v, "playAuthToken"));
              log(tag + "  .videoModel=" + fv(v, "videoModel"));
            }
          }
        } catch (e) {}
        // if data is a List, iterate items
        try {
          var sz = d.size();
          for (var i = 0; i < sz; i++) {
            var v2 = d.get(i);
            log(tag + " dataList[" + i + "]=" + v2);
            if (v2) {
              log(tag + "  .mainUrl=" + fv(v2, "mainUrl"));
              log(tag + "  .videoModel=" + fv(v2, "videoModel"));
            }
          }
        } catch (e) {}
      }
      // dump all declared fields generically (covers MGet shapes)
      var fields = resp.getClass().getDeclaredFields();
      for (var j = 0; j < fields.length; j++) {
        try {
          fields[j].setAccessible(true);
          var val = fields[j].get(resp);
          log(tag + " field." + fields[j].getName() + "=" + (val === null ? "null" : "" + val).slice(0, 600));
        } catch (e) {}
      }
    } catch (e) { log(tag + " dumpResp err: " + e); }
  }

  // ---- response tap: subscribe with a registered Consumer (registered once, tag via global) ----
  var _curTag = "";
  try {
    if (!Java.getClassFactory) throw new Error("no class factory");
  } catch (e) {}
  var DumpConsumer = null;
  try {
    DumpConsumer = Java.registerClass({
      name: "com.frida.DumpConsumer2",
      implements: ["io.reactivex.functions.Consumer"],
      methods: {
        accept: function (o) { dumpResp(_curTag, o); }
      }
    });
    log("registered DumpConsumer2");
  } catch (e) { log("registerClass fail: " + e); }

  function tapObs(obs, tag) {
    if (!DumpConsumer) { log(tag + " no consumer class"); return; }
    try {
      _curTag = tag;
      var cons = DumpConsumer.$new();
      // subscribe(Consumer) without disposing: fire-and-forget tap; return value ignored by caller path
      obs.subscribe(cons);
      log(tag + " subscribe tap attached");
    } catch (e) { log(tag + " tapObs err: " + e); }
  }

  // 1) TTPlayer.createDrmAuth(Context) -> Map
  try {
    var TTPlayer = Java.use("com.ss.ttm.player.TTPlayer");
    TTPlayer.createDrmAuth.overload("android.content.Context").implementation = function (ctx) {
      var r = this.createDrmAuth(ctx);
      try {
        log("TTPlayer.createDrmAuth -> " + r);
        if (r) {
          var it = r.entrySet().iterator();
          while (it.hasNext()) { var e = it.next(); log("  DRM " + e.getKey() + " = " + e.getValue()); }
        }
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
        if (r) {
          log("  kek=" + r.getDrmKekPublicKey());
          log("  nonce=" + r.getNonce());
          log("  sign=" + r.getSign());
          log("  ts=" + r.getTimestampMs());
        }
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
        try { log(tag + " bizParam.source=" + bp.source.value); } catch (e) {}
      }
      var mv = req.mixedVideoIdMap.value;
      if (mv) {
        try {
          var it2 = mv.entrySet().iterator();
          while (it2.hasNext()) { var e2 = it2.next(); log(tag + " mixed[" + e2.getKey() + "]=" + e2.getValue()); }
        } catch (e) { try { log(tag + " mixedVideoIdMap=" + mv.toString()); } catch (e2) {} }
      }
      var nc = req.novelCommonParam.value;
      if (nc) { try { log(tag + " novelCommonParam.userAgent=" + nc.userAgent.value); } catch (e) {} }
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
    log("hooked PlayerApiService (v2)");
  } catch (e) { log("PlayerApiService hook fail: " + e); }
});
