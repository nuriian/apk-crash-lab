// MT probe hook7 — stock spawn: log PackageManager signatures (reflection),
// libc open/openat/__openat_2/fopen/access paths touching apk/proc, dispatcher op + stack, enum returns.
function log(m) { console.log("[MTHOOK7] " + m); }
function jstr(x) { try { return String(x); } catch (e) { return "?"; } }
function sigInfo(r) {
  try {
    var f = r.getClass().getField("signatures");
    f.setAccessible(true);
    var arr = f.get(r);
    if (!arr) return " signatures=null";
    var Arr = Java.use("java.lang.reflect.Array");
    var n = Arr.getLength(arr);
    var out = " signatures=" + n;
    for (var i = 0; i < n && i < 2; i++) {
      var s = Arr.get(arr, i);
      var cs = "";
      try { cs = s.toCharsString(); } catch (e) {}
      out += " [" + i + "] len=" + cs.length + " hc=" + s.hashCode() + " head=" + cs.substring(0, 30);
    }
    return out;
  } catch (e) { return " sigErr=" + e; }
}
function hookJava() {
  try {
    var APM = Java.use("android.app.ApplicationPackageManager");
    ["getPackageInfo", "getPackageInfoAsUser"].forEach(function (mn) {
      try {
        var ovs = APM[mn].overloads;
        log("hooking APM." + mn + " (" + ovs.length + " ov)");
        ovs.forEach(function (ov) {
          ov.implementation = function () {
            var r = ov.apply(this, arguments);
            var desc = [];
            for (var i = 0; i < arguments.length; i++) { try { desc.push(jstr(arguments[i])); } catch (e) {} }
            log("APM." + mn + "(" + desc.join(",") + ") -> " + r + sigInfo(r));
            return r;
          };
        });
      } catch (e) { log(mn + " hook fail: " + e); }
    });
  } catch (e) { log("APM fail: " + e); }
  try {
    var D = Java.use("l.\u06db\u073a\u06df");
    D["\u06eb\u1a78\u06db"].implementation = function (op) {
      var st = "";
      try { st = Java.use("android.util.Log").getStackTraceString(Java.use("java.lang.Throwable").$new()).split("\n").slice(1, 6).join(" << "); } catch (e) {}
      log("dispatcher op=0x" + (op >>> 0).toString(16) + " stack=" + st);
      return this["\u06eb\u1a78\u06db"](op);
    };
    log("hooked dispatcher");
  } catch (e) { log("dispatcher hook fail: " + e); }
  try {
    var ACF = Java.use("l.\u06e2\u0736");
    ACF["instantiateApplication"].overload("java.lang.ClassLoader", "java.lang.String").implementation = function (cl, cn) {
      log("ACF.instantiateApplication enter cn=" + cn);
      try {
        var r = this["instantiateApplication"](cl, cn);
        log("ACF.instantiateApplication ok -> " + r);
        return r;
      } catch (e) {
        log("ACF.instantiateApplication EXC " + e + "\n" + e.stack);
        throw e;
      }
    };
    log("hooked instantiateApplication");
  } catch (e) { log("ACF hook fail: " + e); }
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
  } catch (e) { log("enum fail: " + e); }
}
function modOff(a) {
  try {
    var m = Process.findModuleByAddress ? Process.findModuleByAddress(a) : Process.getModuleByAddress(a);
    if (m) return m.name + "+" + a.sub(m.base).toString(16);
  } catch (e) {}
  return "" + a;
}
function btFrames(ctx, max) {
  try {
    return Thread.backtrace(ctx, Backtracer.ACCURATE).slice(0, max || 8).map(modOff).join(" < ");
  } catch (e) { return "btErr " + e; }
}
function findLibcExport(name) {
  var p = null;
  try {
    var libc = Process.findModuleByName ? Process.findModuleByName("libc.so") : Process.getModuleByName("libc.so");
    if (libc) p = libc.findExportByName ? libc.findExportByName(name) : libc.getExportByName(name);
  } catch (e) {}
  if (!p) {
    try { p = Module.findExportByName ? Module.findExportByName("libc.so", name) : Module.getExportByName("libc.so", name); } catch (e) {}
  }
  return p;
}
function isProtectCaller(ra) {
  try {
    var m = Process.findModuleByAddress ? Process.findModuleByAddress(ra) : Process.getModuleByAddress(ra);
    if (m && m.name && m.name.indexOf("libmtprotect") >= 0) return true;
  } catch (e) {}
  return false;
}
var fdMap = {};
function hookNative() {
  ["open", "openat", "__openat_2", "fopen", "access", "lstat", "stat", "readlink"].forEach(function (name) {
    var p = findLibcExport(name);
    if (!p) { log("no libc export " + name); return; }
    try {
      Interceptor.attach(p, {
        onEnter: function (args) {
          try {
            var s = null;
            if (name === "fopen" || name === "access" || name === "lstat" || name === "stat" || name === "readlink" || name === "open") s = args[0].readCString();
            else s = args[1].readCString();
            if (!s) return;
            if (s.indexOf("bin.mt.plus") < 0 && s.indexOf(".apk") < 0 && s.indexOf("/data/app") < 0 && s.indexOf("/proc/self") < 0) return;
            this.s = s;
            this.isOpen = (name === "open" || name === "openat" || name === "__openat_2");
            if (name === "readlink") { this.rbuf = args[1]; this.rsz = args[2].toInt32(); }
            var bt = btFrames(this.context, 8);
            if (bt.indexOf("libmtprotect") >= 0 || name === "__openat_2" || name === "access" || name === "readlink")
              log("NATIVE " + name + "(" + s + ") ra=" + modOff(this.returnAddress) + " bt=" + bt);
          } catch (e) {}
        },
        onLeave: function (rv) {
          try {
            if (this.isOpen) {
              var fd = rv.toInt32();
              if (fd >= 0) fdMap[fd] = this.s;
              if (this.s && this.s.indexOf("/proc/self/maps") < 0 && this.s.indexOf("/proc/self/fd") < 0) log("NAT-FD " + name + "(" + this.s + ") -> fd=" + fd);
            } else if (name === "readlink" && this.rbuf && this.rsz > 0) {
              var n = rv.toInt32();
              if (n > 0) {
                var out = "";
                try { out = this.rbuf.readCString(n); } catch (e) { out = this.rbuf.readCString(); }
                log("NAT-LINK " + this.s + " -> " + out);
              }
            }
          } catch (e) {}
        }
      });
      log("hooked libc " + name);
    } catch (e) { log("hook " + name + " fail: " + e); }
  });
  // read/close: log only when caller is libmtprotect.so
  ["read", "close", "lseek", "pread64"].forEach(function (name) {
    var p = findLibcExport(name);
    if (!p) { log("no libc export " + name); return; }
    try {
      Interceptor.attach(p, {
        onEnter: function (args) {
          try {
            this.prot = isProtectCaller(this.returnAddress);
            if (name === "read" || name === "pread64") {
              this.fd = args[0].toInt32(); this.buf = args[1]; this.cnt = args[2].toInt32();
              this.off2 = (name === "pread64") ? args[3].toString() : "";
            } else if (name === "close") { this.fd = args[0].toInt32(); if (this.fd in fdMap) log("NAT-CLOSE fd=" + this.fd + " was=" + fdMap[this.fd]); delete fdMap[this.fd]; } else { this.fd = args[0].toInt32(); this.pos = args[1].toString(); this.whence = args[2].toInt32(); }
            if (this.prot && name !== "close" && !(name === "read" && this.cnt <= 1)) log("NATIVE " + name + " fd=" + this.fd + " path=" + (fdMap[this.fd] || "?") + (name === "pread64" ? " cnt=" + this.cnt + " off=" + this.off2 : "") + (name === "lseek" ? " pos=" + this.pos + " whence=" + this.whence : "") + " ra=" + modOff(this.returnAddress));
          } catch (e) {}
        },
        onLeave: function (rv) {
          try {
            if (this.prot && (name === "read" || name === "pread64")) {
              var head = "";
              var n = rv.toInt32();
              if (n > 0) head = hexdump(this.buf, { length: Math.min(n, 48), ansi: false }).replace(/\n/g, " / ");
              log("NATIVE-RET " + name + " fd=" + this.fd + " path=" + (fdMap[this.fd] || "?") + " ret=" + rv + " head=" + head);
            }
          } catch (e) {}
        }
      });
      log("hooked libc " + name);
    } catch (e) { log("hook " + name + " fail: " + e); }
  });
}
setImmediate(function () {
  hookNative();
  function tryJava() {
    if (typeof Java !== "undefined" && Java.available) {
      Java.perform(function () { hookJava(); });
      return true;
    }
    return false;
  }
  if (!tryJava()) {
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      if (tryJava() || tries > 400) { clearInterval(iv); log("java init tries=" + tries); }
    }, 25);
  } else {
    log("java init immediate");
  }
});

(function(){
  var done=false, tries=0;
  var iv=setInterval(function(){
    tries++;
    if(done||tries>240) { clearInterval(iv); return; }
    if(typeof Java==="undefined"||!Java.available) return;
    try {
      Java.perform(function(){
        if(done) return;
        var out=""; var ok=false;
        try {
          var AT=Java.use("android.app.ActivityThread");
          var app=AT.currentApplication();
          if(app===null) { if(tries%20===0) console.log("[MTHOOKF] wait app tries="+tries); return; }
          function rd(cn,fn){ var C=Java.use(cn); var F=C.class.getDeclaredField(fn); F.setAccessible(true); return F.getInt(null); }
          var a=rd("l.\u05a1\u06e1","\u0659\u1a75\u06eb");
          var b=rd("l.\u0733","\u06e2\u1a76\u06ec");
          out="A="+a+" B="+b; ok=true; done=true;
        } catch(e) { out="ERR "+e; }
        if(ok){
          try { Java.use("android.util.Log").e("MTHOOKF", "FIELDS "+out); } catch(e) {}
          console.log("[MTHOOKF] FIELDS "+out);
        } else if(tries%20===0) console.log("[MTHOOKF] err "+out);
      });
    } catch(e) { if(tries%20===0) console.log("[MTHOOKF] outer "+e); }
  }, 500);
})();
