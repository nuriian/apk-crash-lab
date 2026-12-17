// Melolo wire-header probe: dump every request the app builds at the TTNet/Cronet
// layer (UrlRequest$Builder) + the TTNet Java header builder, filtered to tmtreader.
// Goal: see the exact headers/body the app sends for multi_video_model, so we can
// diff them against plain-HTTP attempts. Pure logging — passthrough, no modification.
Java.perform(function () {
  function log(s) { console.log("[WIRE] " + s); }

  // Cronet builder is in the TTNet fork: com.ttnet.org.chromium.net.UrlRequest$Builder
  var BuilderInfo = null;
  try {
    var B = Java.use("com.ttnet.org.chromium.net.UrlRequest$Builder");
    BuilderInfo = B;
    log("found com.ttnet.org.chromium.net.UrlRequest$Builder");
  } catch (e) {
    log("no ttnet Builder: " + e);
    try {
      var B2 = Java.use("org.chromium.net.UrlRequest$Builder");
      BuilderInfo = B2;
      log("found org.chromium.net.UrlRequest$Builder");
    } catch (e2) { log("no chromium Builder either: " + e2); }
  }

  if (BuilderInfo) {
    var methods = BuilderInfo.class.getDeclaredMethods();
    var names = {};
    for (var i = 0; i < methods.length; i++) {
      var n = methods[i].getName();
      if (!names[n]) names[n] = methods[i].toGenericString();
    }
    var keys = Object.keys(names).sort();
    log("Builder methods: " + keys.join(","));
    var addHeader = names["addHeader"] ? BuilderInfo.addHeader : null;
    var addHeaderCap = null;
    try { addHeaderCap = BuilderInfo.addHeader; } catch (e) {}
    if (addHeaderCap) {
      try {
        addHeaderCap.implementation = function (name, value) {
          try {
            var url = "?";
            try { url = this.url.value || this.a.value || "?"; } catch (e3) {}
            log("addHeader url=" + url + " :: " + name + ": " + value);
          } catch (e) { log("addHeader log err: " + e); }
          return this.addHeader(name, value);
        };
        log("hooked Builder.addHeader");
      } catch (e) { log("hook addHeader fail: " + e); }
    }
    // also hook build() to dump final URL
    try {
      if (BuilderInfo.build) {
        BuilderInfo.build.implementation = function () {
          try { log("build() url=" + (this.url.value || "?")); } catch (e) {}
          return this.build();
        };
        log("hooked Builder.build");
      }
    } catch (e) { log("hook build fail: " + e); }
  }

  // TTNet Java layer: UrlRequestInfo / request builder used by the RPC stack.
  // com.ttnet.org.chromium.net.UrlRequest is the interface; also try the app RPC
  // transport headers via ForestNetAPI (used by Lynx/Spark pages).
  try {
    var Forest = Java.use("com.bytedance.forest.model.ForestNetAPI$HttpRequest");
    log("found ForestNetAPI$HttpRequest; methods:");
    var ms = Forest.class.getDeclaredMethods();
    var seen = {};
    for (var j = 0; j < ms.length; j++) { seen[ms[j].getName()] = 1; }
    log(Object.keys(seen).sort().join(","));
  } catch (e) { log("ForestNetAPI$HttpRequest not found: " + e); }

  log("wire probe installed");
});
