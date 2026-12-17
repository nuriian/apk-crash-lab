// Melolo Frida hooks: capture drm_auth (native) + video_model request/response.
// Hooks aur:
Java.perform(function () {
  function log(s) { console.log("[FRIDA] " + s); }

  // 1) TTPlayer.createDrmAuth(Context) -> Map {drmKekPublicKey,timestampMs,nonce,sign}
  try {
    var TTPlayer = Java.use("com.ss.ttm.player.TTPlayer");
    TTPlayer.createDrmAuth.overload("android.content.Context").implementation = function (ctx) {
      var r = this.createDrmAuth(ctx);
      try {
        log("TTPlayer.createDrmAuth -> " + r);
        if (r) {
          var it = r.entrySet().iterator();
          while (it.hasNext()) {
            var e = it.next();
            log("  DRM " + e.getKey() + " = " + e.getValue());
          }
        }
      } catch (e) { log("drm dump err: " + e); }
      return r;
    };
    log("hooked TTPlayer.createDrmAuth");
  } catch (e) { log("TTPlayer hook fail: " + e); }

  // 2) TTVideoEngine.createDrmAuth() -> DrmAuth object (getters)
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

  // 3) PlayerApiService: getVideoModelRxJava (o00o8) + mGetVideoModelRxJava (OO8oo)
  //    Request fields are public; dump via reflection-free field access.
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
      if (mv) { try { log(tag + " mixedVideoIdMap=" + mv.toString()); } catch (e) {} }
    } catch (e) { log(tag + " dumpReq err: " + e); }
  }
  try {
    var Svc = Java.use("seriessdk.com.dragon.read.saas.rpc.rpc.PlayerApiService");
    Svc.o00o8.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      dumpReq("[VM-REQ getVideoModel]", req);
      var r = this.o00o8(req);
      hookObs(r, "[VM-RESP getVideoModel]");
      return r;
    };
    Svc.OO8oo.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      dumpReq("[VM-REQ mGetVideoModel]", req);
      var r = this.OO8oo(req);
      hookObs(r, "[VM-RESP mGetVideoModel]");
      return r;
    };
    log("hooked PlayerApiService");
  } catch (e) { log("PlayerApiService hook fail: " + e); }

  function hookObs(obs, tag) {
    // Generic subscribe tap via doOnNext if available (io.reactivex.Observable has doOnNext(Function))
    try {
      var Consumer = Java.use("io.reactivex.functions.Consumer");
      var c = Consumer.$new();
      // Can't easily impl interface in Frida without class; use Java.registerClass instead below.
    } catch (e) {}
    // Register a consumer class once
    try {
      if (!hookObs._cls) {
        var cls = Java.registerClass({
          name: "com.frida.DumpConsumer",
          implements: ["io.reactivex.functions.Consumer"],
          methods: {
            accept: function (o) { dumpResp(tag, o); }
          }
        });
        hookObs._cls = cls;
      }
      var cons = hookObs._cls.$new();
      obs.doOnNext(cons);
      log(tag + " doOnNext attached");
    } catch (e) { log(tag + " hookObs err: " + e); }
  }
  function dumpResp(tag, resp) {
    try {
      log(tag + " code=" + resp.code.value + " msg=" + resp.message.value + " debugInfo=" + resp.debugInfo.value);
      var d = resp.data.value;
      if (d) {
        log(tag + " mainUrl=" + d.mainUrl.value);
        log(tag + " backupUrl=" + d.backupUrl.value);
        log(tag + " playAuthToken=" + d.playAuthToken.value);
        log(tag + " videoModel=" + d.videoModel.value);
        log(tag + " expireTime=" + d.expireTime.value + " isTrial=" + d.isTrialVideo.value);
        log(tag + " size=" + d.videoWidth.value + "x" + d.videoHeight.value);
      } else { log(tag + " data=null"); }
      // MGet response may hold a map/list instead of single data
      try {
        var f = resp.getClass().getDeclaredFields();
        for (var i = 0; i < f.length; i++) {
          log(tag + " field " + f[i].getName() + " = " + f[i].get(resp));
        }
      } catch (e) {}
    } catch (e) { log(tag + " dumpResp err: " + e); }
  }
});
