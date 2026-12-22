// MT probe hook6 — attach mode, minimal: dispatcher + enum helpers only (no System.loadLibrary hook!).
function log(m) { console.log("[MTHOOK] " + m); }
var installed = false;
function install() {
  if (installed) return true;
  if (typeof Java === "undefined" || !Java.available) return false;
  try {
    Java.perform(function () {
      try {
        var D = Java.use("l.\u06db\u073a\u06df");
        D["\u06eb\u1a78\u06db"].implementation = function (op) {
          log("dispatcher op=" + op);
          return this["\u06eb\u1a78\u06db"](op);
        };
        log("hooked dispatcher");
      } catch (e) { log("dispatcher hook fail: " + e); }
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
}, 1000);
