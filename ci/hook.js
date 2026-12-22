// MT Manager probe hook — log pemanggilan helper enum + dispatcher opcode.
Java.perform(function () {
  function log(s) { console.log("[MTHOOK] " + s); }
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
      log("dispatcher op=0x" + op.toString(16) + " (" + op + ")");
      return this["۫᩸ۛ"](op);
    };
    log("hooked dispatcher");
  } catch (e) { log("setup fail: " + e); }
  log("ready");
});
