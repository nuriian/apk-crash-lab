// MT probe hook2 — spawn-safe: tunggu Java VM siap, retry class load.
function log(m) { console.log("[MTHOOK2] " + m); }
var done = false;
function install() {
  if (done) return;
  try {
    if (typeof Java === "undefined" || !Java.available) { log("Java VM belum siap"); return false; }
    Java.perform(function () {
      try {
        var En = Java.use("l.ܳᩴܰ");
        ["۫", "ܺ", "᩶"].forEach(function (m) {
          try {
            En[m].implementation = function () {
              var r = this[m]();
              log("enum." + m + "() -> " + r + " this=" + this.toString());
              return r;
            };
            log("hooked enum." + m);
          } catch (e) { log("enum." + m + " hook fail: " + e); }
        });
        var App = Java.use("l.ۛܺ۟");
        App["۫᩸ۛ"].implementation = function (op) {
          log("dispatcher op=0x" + op.toString(16));
          return this["۫᩸ۛ"](op);
        };
        log("hooked dispatcher");
        // force paksa nilai ini tidak; hanya log. force-load enum agar sink terlihat:
        try { log("enum NOT_LOGIN=" + En["۬"].value.toString()); } catch (e) {}
        done = true;
      } catch (e) { log("install exc: " + e); }
    });
    return done;
  } catch (e) { log("install outer: " + e); return false; }
}
var tries = 0;
var iv = setInterval(function () {
  tries++;
  if (install() || tries > 30) { clearInterval(iv); log("install done=" + done + " tries=" + tries); }
}, 2000);
