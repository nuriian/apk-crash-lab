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
adb shell appops set "$PKG" MANAGE_EXTERNAL_STORAGE allow >/dev/null 2>&1 || true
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
say "cold UI dump"
timeout 25 adb shell uiautomator dump /sdcard/ui_cold.xml >/dev/null 2>&1 || true
adb pull /sdcard/ui_cold.xml ui_cold.xml >/dev/null 2>&1 || true
tr '>' '\n' < ui_cold.xml 2>/dev/null | sed -n 's/.*text="\([^"]*\)".*/\1/p' | grep -v '^$' | head -60
timeout 20 adb exec-out screencap -p > screen_cold.png 2>/dev/null || true
ls -l screen_cold.png 2>/dev/null || true
say "tap agree"
adb shell input tap 223 596 || true
sleep 5
timeout 25 adb shell uiautomator dump /sdcard/ui_agree.xml >/dev/null 2>&1 || true
adb pull /sdcard/ui_agree.xml ui_agree.xml >/dev/null 2>&1 || true
tr '>' '\n' < ui_agree.xml 2>/dev/null | sed -n 's/.*text="\([^"]*\)".*/\1/p' | grep -v '^$' | head -40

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
say "killer extraction check:"
timeout 10 adb shell "ls -la /data/user/0/$PKG/killer_origin.apk 2>&1 | head -2" || true

# spawn mode: Frida install hook sebelum app resume (untuk stock diagnostic)
say "frida spawn mode timeout180"
( for n in 1 2 3 4 5 6 7 8 9 10 11 12; do sleep 12; adb shell input tap 540 1200; adb shell input swipe 540 1800 540 900 300; done ) &
TAP=$!
{ sleep 160; } | timeout 180 frida -U -f "$PKG" -l "$HOOK" --runtime=v8 2>&1 | tee frida-spawn.log | grep -E "MTHOOK|error|Error" || true
kill $TAP 2>/dev/null || true
say "dispatcher calls: $(grep -c 'dispatcher op=' frida-spawn.log || echo 0) enumVip: $(grep -c 'enum.۫()' frida-spawn.log || echo 0) enumLife: $(grep -c 'enum.ܺ()' frida-spawn.log || echo 0) enumLogin: $(grep -c 'enum.᩶()' frida-spawn.log || echo 0)"
adb shell pidof "$PKG" || echo "APP MATI setelah spawn"
say "drawer attempt"
adb shell input tap 28 52 || true
sleep 3
timeout 25 adb shell uiautomator dump /sdcard/ui_left.xml >/dev/null 2>&1 || true
adb pull /sdcard/ui_left.xml ui_left.xml >/dev/null 2>&1 || true
tr '>' '\n' < ui_left.xml 2>/dev/null | sed -n 's/.*text="\([^"]*\)".*/\1/p' | grep -v '^$' | head -40
adb shell input swipe 5 300 260 300 400 || true
sleep 3
timeout 25 adb shell uiautomator dump /sdcard/ui_menu.xml >/dev/null 2>&1 || true
adb pull /sdcard/ui_menu.xml ui_menu.xml >/dev/null 2>&1 || true
tr '>' '\n' < ui_menu.xml 2>/dev/null | sed -n 's/.*text="\([^"]*\)".*/\1/p' | grep -v '^$' | head -40
adb shell input keyevent KEYCODE_BACK || true
sleep 2
say "final UI dump"
timeout 25 adb shell uiautomator dump /sdcard/ui_final.xml >/dev/null 2>&1 || true
adb pull /sdcard/ui_final.xml ui_final.xml >/dev/null 2>&1 || true
tr '>' '\n' < ui_final.xml 2>/dev/null | sed -n 's/.*text="\([^"]*\)".*/\1/p' | grep -v '^$' | head -60
timeout 20 adb exec-out screencap -p > screen_final.png 2>/dev/null || true
ls -l screen_final.png 2>/dev/null || true
say "frida CLI selesai"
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
