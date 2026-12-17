// Melolo wire-header probe v2: dump every request the app builds at the TTNet/Cronet
// layer (UrlRequest$Builder) + list the loaded TTNet classes so we see which entry
// points exist. Pure logging — passthrough, no modification.
//
// v1 lessons: second frida session timed out (server busy with session 1) -> run this
// as the ONLY session; addHeader may not exist under that name on some builds, so we
// also enumerate ALL declared methods of the Builder and hook candidates by name scan.
Java.perform(function () {
  function log(s) { console.log("[WIRE] " + s); }

  function tryUse(name) {
    try { var c = Java.use(name); log("FOUND " + name); return c; }
    catch (e) { log("miss " + name); return null; }
  }

  var B = tryUse("com.ttnet.org.chromium.net.UrlRequest$Builder")
       || tryUse("org.chromium.net.UrlRequest$Builder");
  if (B) {
    var methods = B.class.getDeclaredMethods();
    var names = {};
    for (var i = 0; i < methods.length; i++) {
      var n = methods[i].getName();
      if (!names[n]) names[n] = methods[i].toGenericString();
    }
    log("Builder methods: " + Object.keys(names).sort().join(","));
    log("addHeader generic: " + (names["addHeader"] || "(none)"));
    // hook every method whose name contains Header (case-insensitive)
    var hooked = 0;
    for (var k in names) {
      if (/header/i.test(k)) {
        try {
          B[k].implementation = function () {
            var args = [];
            for (var a = 0; a < arguments.length; a++) args.push("" + arguments[a]);
            log(this.getClass().getName() + "." + k + "(" + args.join(", ") + ")");
            return this[k].apply(this, arguments);
          };
          hooked++;
          log("hooked " + k);
        } catch (e) { log("hook " + k + " fail: " + e); }
      }
    }
    log("hooked header methods: " + hooked);
    try {
      if (B.build) {
        B.build.implementation = function () {
          try { log("build() this=" + this); } catch (e) {}
          return this.build();
        };
        log("hooked build");
      }
    } catch (e) { log("hook build fail: " + e); }
  }

  // Discover TTNet classes actually loaded in this process.
  try {
    var hits = [];
    Java.enumerateLoadedClasses({
      onMatch: function (name) {
        if (name.indexOf("ttnet") >= 0 || name.indexOf("chromium.net") >= 0 || name.indexOf("Cronet") >= 0) hits.push(name);
      },
      onComplete: function () {
        hits.sort();
        log("loaded ttnet/cronet classes (" + hits.length + "):");
        hits.slice(0, 120).forEach(function (h) { log("  " + h); });
      }
    });
  } catch (e) { log("enumerateLoadedClasses fail: " + e); }

  log("wire probe v2 installed");
});
