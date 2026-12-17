// Melolo oracle hook v1: use the app's OWN PlayerApiService as an oracle.
// We call mGetVideoModel from inside the process with OUR vid list (captured
// from the app's current playback context) and dump full responses.
// Goal: prove arbitrary-vid streaming works via in-app call, without UI navigation.
// Passthrough tap: original calls observed cold are re-dispatched with blockingFirst
// (proven pattern from melolo_hook.js v4). No registerClass, no new Consumer classes.
Java.perform(function () {
  function log(s) { console.log("[ORACLE] " + s); }
  function fv(obj, name) {
    try { var f = obj.getClass().getDeclaredField(name); f.setAccessible(true); return f.get(obj); }
    catch (e) { return "<?>"; }
  }
  function dumpModel(tag, d) {
    if (!d || d === "<?>" || d === null) { log(tag + " model=null"); return; }
    log(tag + " mainUrl=" + fv(d, "mainUrl"));
    log(tag + " videoModel=" + fv(d, "videoModel"));
  }
  function dumpResp(tag, resp) {
    try {
      if (!resp) { log(tag + " resp=null"); return; }
      log(tag + " code=" + fv(resp, "code") + " message=" + fv(resp, "message"));
      var d = fv(resp, "data");
      log(tag + " data=" + d);
      try {
        var mit = d.entrySet().iterator();
        while (mit.hasNext()) { var me = mit.next(); log(tag + " dataMap[" + me.getKey() + "]=" + me.getValue()); dumpModel(tag + " mapVal", me.getValue()); }
      } catch (e) {}
      dumpModel(tag + " data", d);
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

  // Observe-only on the app's own calls (same as melolo_hook.js).
  try {
    var Svc = Java.use("seriessdk.com.dragon.read.saas.rpc.rpc.PlayerApiService");
    Svc.OO8oo.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      var r = this.OO8oo(req);
      tapObsBlocking(r, "[ORACLE-RESP mGetVideoModel]");
      return r;
    };
    Svc.o00o8.overload("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest").implementation = function (req) {
      var r = this.o00o8(req);
      tapObsBlocking(r, "[ORACLE-RESP getVideoModel]");
      return r;
    };
    log("hooked PlayerApiService (observe)");
  } catch (e) { log("PlayerApiService hook fail: " + e); }

  // Oracle: after app init settles, build a GetVideoModelRequest for OUR vid and
  // dispatch it through the same service. Delayed 20s so TTNet/device are ready.
  var TARGET_VID = "7716974519092530181";  // ep1 Love Too Loud to Hide (our target)
  setTimeout(function () {
    Java.perform(function () {
      try {
        log("oracle: building request for vid=" + TARGET_VID);
        var Req = Java.use("seriessdk.com.dragon.read.saas.rpc.model.GetVideoModelRequest");
        var req = Req.$new();
        // fields observed from dumps: videoId, videoContentType, mixedVideoIdMap,
        // bizParam{videoPlatform, videoIdType?, callerScene?, useOsPlayer, deviceLevel}
        try { req.videoId.value = TARGET_VID; } catch (e) { log("set videoId err: " + e); }
        try { req.videoContentType.value = "1004"; } catch (e) {}
        try {
          var Biz = Java.use("seriessdk.com.dragon.read.saas.rpc.model.BizParam");
          var biz = Biz.$new();
          biz.videoPlatform.value = "Mixed";
          biz.useOsPlayer.value = false;
          biz.deviceLevel.value = "High";
          req.bizParam.value = biz;
        } catch (e) { log("bizParam build err: " + e); }
        var Svc2 = Java.use("seriessdk.com.dragon.read.saas.rpc.rpc.PlayerApiService");
        var inst = null;
        try { inst = Svc2.$new(); } catch (e) { log("Svc $new err: " + e); }
        if (inst) {
          var obs = inst.o00o8(req);
          log("oracle: obs=" + obs);
          tapObsBlocking(obs, "[ORACLE-SELF getVideoModel]");
        } else {
          log("oracle: no service instance (interface?); will rely on observed calls");
        }
      } catch (e) { log("oracle err: " + e); }
    });
  }, 20000);
});
