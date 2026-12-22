// MT probe hook5 — startup instrumentation on stock APK: signature APIs, lib loads, backtraces.
function log(m) { console.log("[MTHOOK5] " + m); }
var installed = false;

function install() {
  if (installed) return true;
  if (typeof Java === "undefined" || !Java.available) return false;
  try {
    Java.perform(function () {
      // 1) System.loadLibrary
      try {
        var S = Java.use("java.lang.System");
        S.loadLibrary.implementation = function (name) {
          log("System.loadLibrary(" + name + ")");
          var r = this.loadLibrary(name);
          log("loadLibrary ok: " + name);
          return r;
        };
      } catch (e) { log("loadLibrary hook fail: " + e); }

      // 2) PackageManager / signature APIs
      try {
        var APM = Java.use("android.app.ApplicationPackageManager");
        ["getPackageInfo", "getPackageInfoAsUser", "getPackageSignatures", "getPackageInfoVersioned"].forEach(function (mn) {
          try {
            if (!APM[mn]) { log("APM." + mn + " tidak ada"); return; }
            APM[mn].overloads.forEach(function (ov) {
              try {
                ov.implementation = function () {
                  var a = Array.prototype.slice.call(arguments);
                  var desc = a.map(function (x) { try { return String(x); } catch (e) { return "?"; } }).join(",");
                  var r = ov.apply(this, arguments);
                  var sig = "";
                  try {
                    if (r) {
                      var sg = r.signatures;
                      if (sg) { sig = " signatures=" + sg.length; for (var i = 0; i < sg.length && i < 2; i++) { sig += " sig[" + i + "]=" + sg[i]; } }
                      var pv = r.packageName;
                      if (pv) { sig += " pkg=" + pv; }
                    }
                  } catch (e2) {}
                  var bt = "";
                  try {
                    var tb = Thread.backtrace(this.context, Backtracer.ACCURATE);
                    bt = "\nBT: " + tb.map(function (addr) { return DebugSymbol.fromAddress(addr).toString(); }).join("\n    <- ");
                  } catch (e3) { bt = " (no bt: " + e3 + ")"; }
                  log("APM." + mn + "(" + desc + ") -> " + r + sig + bt);
                  return r;
                };
              } catch (e) { log("hook fail " + mn + ": " + e); }
            });
            log("hooked APM." + mn + " (" + APM[mn].overloads.length + " ov)");
          } catch (e) { log("APM." + mn + " hook fail: " + e); }
        });
      } catch (e) { log("APM class fail: " + e); }

      // 3) Signature constructor
      try {
        var Sig = Java.use("android.content.pm.Signature");
        var ctors = Sig.$init.overloads;
        ctors.forEach(function (ov) {
          try {
            var argT = ov.argumentTypes.map(function (t) { return t.className; }).join(",");
            if (argT === "byte[]") {
              ov.implementation = function (b) {
                log("new Signature(byte[]) len=" + (b ? b.length : -1));
                return ov.apply(this, arguments);
              };
            }
          } catch (e) {}
        });
        log("hooked Signature");
      } catch (e) { log("Signature hook fail: " + e); }

      // 4) enum helpers
      try {
        var En = Java.use("l.\u0733\u1a74\u0730");
        ["\u06eb", "\u073a", "\u1a76"].forEach(function (m) {
          try {
            En[m].implementation = function () {
              var r = this[m]();
              log("enum." + m + "() -> " + r);
              return r;
            };
            log("hooked enum." + m);
          } catch (e) { log("enum." + m + " hook fail: " + e); }
        });
      } catch (e) { log("enum hook fail: " + e); }

      installed = true;
      log("install done");
    });
  } catch (e) { log("install exc: " + e); }
  return installed;
}

var tries = 0;
var iv = setInterval(function () {
  tries++;
  if (install() || tries > 30) { clearInterval(iv); log("init end done=" + installed + " tries=" + tries); }
}, 2000);
