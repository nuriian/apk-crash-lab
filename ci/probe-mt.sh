#!/bin/bash
# MT Manager probe: boot check + Frida hook enum helpers & dispatcher opcodes, logcat capture.
# Args: $1=apk_path $2=pkg $3=frida_script(opsional, default ci/hook.js)
set -u
APK="$1"; PKG="$2"; HOOK="${3:-ci/hook.js}"
say() { echo "[mtprobe] $(date +%H:%M:%S) $*"; }

say "waiting for boot..."
adb wait-for-device
for i in $(seq 1 60); do
  b=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
  [ "$b" = "1" ] && break
  sleep 5
done
say "boot_completed api=$(adb shell getprop ro.build.version.sdk | tr -d '\r') abilist=$(adb shell getprop ro.product.cpu.abilist | tr -d '\r') abi=$(adb shell getprop ro.product.cpu.abi | tr -d '\r')"
timeout 15 adb shell getprop ro.build.version.sdk

adb uninstall "$PKG" >/dev/null 2>&1 || true
sleep 2
say "install $APK"
adb install -r -d -t "$APK" > install.out 2>&1 || true
cat install.out
grep -q Success install.out || { say "INSTALL GAGAL"; exit 2; }

resolved=$(timeout 15 adb shell cmd package resolve-activity --brief "$PKG" 2>/dev/null | tail -n1 | tr -d '\r')
say "resolve: $resolved"
timeout 10 adb logcat -b all -c 2>/dev/null || true

say "am start $resolved"
timeout 30 adb shell am start -n "$resolved" 2>&1 | sed 's/^/    /' || echo "    (am start timeout/err)"
alive=0
for i in $(seq 1 10); do adb shell pidof "$PKG" >/dev/null 2>&1 && { alive=1; break; }; sleep 3; done
[ "$alive" = "1" ] && say "PROSES HIDUP pid=$(adb shell pidof "$PKG" | tr -d '\r')" || say "PROSES TIDAK PERNAH HIDUP"
sleep 20

# --- Frida: push server sesuai ABI device ---
say "frida setup"
ABI=$(adb shell getprop ro.product.cpu.abi | tr -d '\r')
case "$ABI" in
  *x86_64*) FS="frida-server-17.9.6-android-x86_64" ;;
  *arm64*)  FS="frida-server-17.9.6-android-arm64" ;;
  *) FS="frida-server-17.9.6-android-arm" ;;
esac
if [ -f "ci/$FS.xz" ]; then
  say "unxz ci/$FS.xz"
  xz -dk -f "ci/$FS.xz" || say "xz GAGAL"
  ls -lh "ci/$FS" 2>&1 | head -1
  adb push "ci/$FS" /data/local/tmp/frida-server
  adb root >/dev/null 2>&1 || true
  sleep 2
  adb shell chmod 755 /data/local/tmp/frida-server
  adb shell "killall frida-server 2>/dev/null; setsid /data/local/tmp/frida-server >/data/local/tmp/frida.log 2>&1 < /dev/null &"
  sleep 4
  adb shell "cat /data/local/tmp/frida.log 2>/dev/null | head -5; pidof frida-server || echo NOFRIDA"
  timeout 10 adb forward tcp:27042 tcp:27042 || true
else
  say "frida-server file ci/$FS TIDAK ADA — skip frida"
fi
pip install -q frida-tools 2>&1 | tail -1 || true
python3 - << PYEOF
import frida, time, sys
PKG="$PKG"
try:
    dev = frida.get_usb_device(timeout=15)
    procs = dev.enumerate_processes()
    target = None
    for p in procs:
        if p.name.startswith("MT") or PKG in (p.parameters.get("identifier","") if hasattr(p,"parameters") else ""):
            target = p; break
    if target is None:
        # attach by pid via adb pidof
        import subprocess
        pid = subprocess.run(["adb","shell","pidof",PKG],capture_output=True,text=True).stdout.strip().split()
        if pid: target = int(pid[0])
    print("[frida] target pid:", target, flush=True)
    if target is None: sys.exit(0)
    pid = target.pid if hasattr(target,"pid") else int(target)
    import subprocess as _sp
    cur=_sp.run(["adb","shell","pidof",PKG],capture_output=True,text=True).stdout.strip()
    print("[frida] current pidof:",cur,"target:",pid,flush=True)
    if str(pid) not in cur.split():
        print("[frida] pid changed - relaunching app",flush=True)
        _sp.run(["adb","shell","am","start","-n",cur or PKG+"/.MainLightIcon"],capture_output=True)
        time.sleep(5)
        cur=_sp.run(["adb","shell","pidof",PKG],capture_output=True,text=True).stdout.strip()
        print("[frida] relaunched pidof:",cur,flush=True)
        if cur.split(): pid=int(cur.split()[0])
    sess = dev.attach(pid)
    src = open("ci/hook.js").read()
    scr = sess.create_script(src)
    scr.on("message", lambda m,d: print("[msg]", m, flush=True))
    scr.load()
    print("[frida] hook loaded", flush=True)
    time.sleep(90)
    try: sess.detach()
    except: pass
except Exception as e:
    print("[frida] error:", e, flush=True)
PYEOF
say "frida selesai"

pkill -f frida || true
timeout 60 adb logcat -d -b crash > crash.log 2>/dev/null || true
timeout 90 adb logcat -d -b main >> crash.log 2>/dev/null || true
timeout 15 adb shell "ls -la /sdcard/mt_hook.log 2>/dev/null; cat /sdcard/mt_hook.log 2>/dev/null" | head -n 200
echo "================ KESIMPULAN ================"
if grep -q "FATAL EXCEPTION" crash.log; then
  grep -A 40 "FATAL EXCEPTION" crash.log | head -n 60
  echo "STATUS: ADA FATAL EXCEPTION"
else
  echo "STATUS: tanpa FATAL EXCEPTION"
fi
grep -E "mtprotect|UnsatisfiedLink|VerifyError" crash.log | head -n 30 || true
