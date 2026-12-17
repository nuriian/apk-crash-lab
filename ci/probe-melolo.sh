#!/bin/bash
# Melolo streaming capture probe v9 — Frida (from android-emulator-ci/scripts/probe.sh).
# v8 finding: MITM decrypted CDN images but TTNet bypasses http_proxy (no api.tmtreader flows).
# v9: frida-server (x86_64 build for emulator) + hook TTPlayer.createDrmAuth and
# PlayerApiService get/mGetVideoModel to dump drm_auth + main_url in-process.
# Same UI drive as v8 (age -> gender Skip -> card -> ep1 -> swipe ep2).
set -u
PKG="com.worldance.drama"
SERIES="${SERIES_ID:-7714309676715756549}"
VID="${VID:-7716974519092530181}"
TITLE="${TITLE:-Love Too Loud to Hide}"
FRIDA_VER="16.5.9"
say() { echo "[melolo] $(date +%H:%M:%S) $*"; }

dumpwin() { timeout 20 adb shell uiautomator dump /sdcard/win.xml >/dev/null 2>&1 || true; timeout 20 adb exec-out cat /sdcard/win.xml > "$1" 2>/dev/null || true; }
texts_of() { python3 -c "
import re,sys
t=open(sys.argv[1],errors='replace').read()
print(' | '.join([m.group(1) for m in re.finditer(r'text=\"([^\"]+)\"', t) if m.group(1).strip()][:25]))
" "$1" 2>/dev/null || true; }
tap_text_in() {
  python3 - "$1" "$2" <<'PY' || return 1
import re, subprocess, sys
fname, want = sys.argv[1], sys.argv[2]
t = open(fname, errors="replace").read()
m = re.search(r'text="' + re.escape(want) + r'"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', t)
if not m:
    print(f"  not found: {want!r}"); sys.exit(1)
x1,y1,x2,y2 = map(int, m.groups())
cx, cy = (x1+x2)//2, (y1+y2)//2
print(f"  tap {want!r} -> {cx},{cy}")
subprocess.run(["adb","shell","input","tap",str(cx),str(cy)], timeout=20)
PY
}
tap_first_card() {
  python3 - "$1" <<'PY' || return 1
import re, subprocess, sys
t = open(sys.argv[1], errors="replace").read()
best = None
for m in re.finditer(r'text="([^"]{12,})"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', t):
    txt = m.group(1)
    if any(k in txt for k in ["eps.", "Search", "Discover", "Shorts", "My List"]):
        continue
    x1,y1,x2,y2 = map(int, m.groups()[1:])
    best = (txt, (x1+x2)//2, (y1+y2)//2)
    break
if not best:
    print("  no card candidate"); sys.exit(1)
print(f"  card {best[0]!r} -> {best[1]},{best[2]}")
subprocess.run(["adb","shell","input","tap",str(best[1]),str(best[2])], timeout=20)
PY
}

say "waiting for boot..."
adb wait-for-device
for i in $(seq 1 60); do
  b=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
  [ "$b" = "1" ] && break
  sleep 5
done
say "boot=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') screen=$(adb shell wm size 2>/dev/null | tr -d '\r') abi=$(adb shell getprop ro.product.cpu.abilist 2>/dev/null | tr -d '\r')"

say "installing splits..."
timeout 300 adb install-multiple -r apk/*.apk > install.out 2>&1 || true
cat install.out

# ---- frida-server (x86_64 for emulator) ----
say "frida-server setup v$FRIDA_VER ..."
timeout 30 adb root >/dev/null 2>&1 || true
sleep 3; adb wait-for-device >/dev/null 2>&1 || true
if [ ! -f /tmp/frida-server.bin ]; then
  curl -sL --max-time 180 -o /tmp/frida-server.xz "https://github.com/frida/frida/releases/download/$FRIDA_VER/frida-server-$FRIDA_VER-android-x86_64.xz" -w "dl HTTP %{http_code} size %{size_download}\n"
  xz -dkf /tmp/frida-server.xz && mv /tmp/frida-server /tmp/frida-server.bin || true
fi
ls -lh /tmp/frida-server* 2>/dev/null | head -3
timeout 60 adb push /tmp/frida-server.bin /data/local/tmp/frida-server >/dev/null 2>&1 || true
timeout 30 adb shell "chmod 755 /data/local/tmp/frida-server; ls -l /data/local/tmp/frida-server" | sed 's/^/  /'
timeout 20 adb shell "pkill frida-server; sleep 1; nohup /data/local/tmp/frida-server >/dev/null 2>&1 & echo started" | sed 's/^/  /'
sleep 5
timeout 20 adb shell "ps -A | grep frida" | sed 's/^/  /' || true
pip install -q "frida==$FRIDA_VER" 2>&1 | tail -1 || pip install -q frida 2>&1 | tail -1
python3 -c "import frida; print('frida client', frida.__version__)" 2>&1 | head -2

resolved=$(timeout 15 adb shell cmd package resolve-activity --brief "$PKG" 2>/dev/null | tail -n1 | tr -d '\r')
say "resolve: $resolved"
timeout 10 adb logcat -b all -c 2>/dev/null || true
timeout 30 adb shell am start -n "$resolved" 2>&1 | sed 's/^/    /' || echo "(am start err)"
sleep 12
timeout 15 adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
say "pid before frida=$(adb shell pidof "$PKG" 2>/dev/null | tr -d '\r')"

# ---- attach frida via python driver (same version as server; CLI flags differ per release) ----
say "attaching frida..."
rm -f frida.log
WIRE_MODE="${WIRE_MODE:-0}"
if [ "$WIRE_MODE" = "1" ]; then
  python3 -u ci/frida/run_wire.py > frida.log 2>&1 &
elif [ "$WIRE_MODE" = "2" ]; then
  python3 -u ci/frida/run_oracle.py > frida.log 2>&1 &
elif [ "$WIRE_MODE" = "3" ]; then
  python3 -u ci/frida/run_sign.py > frida.log 2>&1 &
elif [ "$WIRE_MODE" = "4" ]; then
  python3 -u ci/frida/run_spade.py > frida.log 2>&1 &
elif [ "$WIRE_MODE" = "5" ]; then
  python3 -u ci/frida/run_spade2.py > frida.log 2>&1 &
elif [ "$WIRE_MODE" = "6" ]; then
  python3 -u ci/frida/run_spade5.py > frida.log 2>&1 &
else
  python3 -u ci/frida/run_hook.py > frida.log 2>&1 &
fi
FRIDA_PID=$!
sleep 15
say "frida log head:"
head -30 frida.log 2>/dev/null || true

for step in 1 2 3 4; do
  dumpwin "win_step$step.xml"
  say "step$step: $(texts_of "win_step$step.xml")"
  if grep -q "18 - 24" "win_step$step.xml" 2>/dev/null; then
    tap_text_in "win_step$step.xml" "18 - 24"; sleep 2; tap_text_in "win_step$step.xml" "Continue"; sleep 6; continue
  fi
  if grep -q "gender" "win_step$step.xml" 2>/dev/null; then
    if tap_text_in "win_step$step.xml" "Skip"; then sleep 6; dumpwin "win_step${step}b.xml"
      if grep -q "gender" "win_step${step}b.xml" 2>/dev/null; then
        tap_text_in "win_step${step}b.xml" "Male"; sleep 2; tap_text_in "win_step${step}b.xml" "Submit"; sleep 6
      fi
    fi
    continue
  fi
  break
done
dumpwin window_home.xml
say "home: $(texts_of window_home.xml)"

say "card -> detail -> ep1"
tap_first_card window_home.xml || true
sleep 15
dumpwin window_after_card.xml
say "after_card: $(texts_of window_after_card.xml)"
tap_text_in window_after_card.xml "1" || tap_text_in window_after_card.xml "Ep.1" || true
sleep 18
dumpwin window_after_ep1.xml
say "after_ep1: $(texts_of window_after_ep1.xml)"
timeout 20 adb shell screencap -p /sdcard/screen_player.png >/dev/null 2>&1 || true
timeout 20 adb exec-out cat /sdcard/screen_player.png > screen_player.png 2>/dev/null || true
timeout 15 adb shell input swipe 540 1400 540 500 300 >/dev/null 2>&1 || true
sleep 12
dumpwin window_ep2.xml
say "ep2: $(texts_of window_ep2.xml)"

sleep 5
kill $FRIDA_PID 2>/dev/null || true
sleep 3

say "=== FRIDA CAPTURE ==="
grep -aE "FRIDA|DRM |VM-REQ|VM-RESP|kek|mainUrl|hooked" frida.log 2>/dev/null | head -200 || head -100 frida.log

timeout 90 adb logcat -d -b all > logcat.txt 2>/dev/null || true
timeout 60 adb logcat -d -b crash > crash.log 2>/dev/null || true
grep -q "FATAL EXCEPTION" crash.log && echo "FATAL present" || echo "tanpa FATAL EXCEPTION"
echo "DONE"
exit 0
