#!/bin/bash
# Melolo streaming capture probe v2 (adapted from android-emulator-ci/scripts/probe.sh).
# Run 1 finding: app blocks on "Select Your Age" dialog (bounds in 320x640 space).
# Screen is 1080x2400-ish; taps must use real coordinates. We tap by parsing uiautomator bounds.
set -u
PKG="com.worldance.drama"
SERIES="${SERIES_ID:-7714309676715756549}"
VID="${VID:-7716974519092530181}"
say() { echo "[melolo] $(date +%H:%M:%S) $*"; }

tap_text() {
  # tap_text "18 - 24" — finds node with exact text, taps its center (scaled by wm size ratio handled by caller via dumpsys)
  local want="$1"
  timeout 20 adb shell uiautomator dump /sdcard/win.xml >/dev/null 2>&1 || true
  timeout 20 adb exec-out cat /sdcard/win.xml > /tmp/win.xml 2>/dev/null || true
  python3 - "$want" <<'PY' || return 1
import re, subprocess, sys, time
want = sys.argv[1]
text = open("/tmp/win.xml", errors="replace").read()
# find node with text="want" and get bounds
m = re.search(r'text="' + re.escape(want) + r'"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', text)
if not m:
    # dump maybe scaled 320x640 logical; tap via percentage fallback handled by caller
    print(f"[tap_text] NOT FOUND: {want}")
    sys.exit(1)
x1, y1, x2, y2 = map(int, m.groups())
cx, cy = (x1 + x2) // 2, (y1 + y2) // 2
print(f"[tap_text] {want!r} bounds={x1},{y1}-{x2},{y2} center={cx},{cy}")
subprocess.run(["adb", "shell", "input", "tap", str(cx), str(cy)], timeout=20)
PY
}

say "waiting for boot..."
adb wait-for-device
for i in $(seq 1 60); do
  b=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
  [ "$b" = "1" ] && break
  sleep 5
done
say "boot=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') api=$(adb shell getprop ro.build.version.sdk 2>/dev/null | tr -d '\r') abi=$(adb shell getprop ro.product.cpu.abilist 2>/dev/null | tr -d '\r')"
say "screen: $(adb shell wm size 2>/dev/null | tr -d '\r')"

# ---- install ----
say "installing splits..."
timeout 300 adb install-multiple -r apk/*.apk > install.out 2>&1 || true
cat install.out
grep -q Success install.out || echo "WARN install belum Success (cek di atas)"

# ---- launch ----
resolved=$(timeout 15 adb shell cmd package resolve-activity --brief "$PKG" 2>/dev/null | tail -n1 | tr -d '\r')
say "resolve: $resolved"
timeout 10 adb logcat -b all -c 2>/dev/null || true
timeout 30 adb shell am start -n "$resolved" 2>&1 | sed 's/^/    /' || echo "(am start err)"
sleep 12
say "pid=$(adb shell pidof "$PKG" 2>/dev/null | tr -d '\r') top=$(adb shell dumpsys activity activities 2>/dev/null | grep -m1 topResumedActivity | tr -d '\r')"

# ---- pass age gate: pick "18 - 24" then Continue ----
timeout 15 adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
for attempt in 1 2 3; do
  say "age-gate attempt $attempt"
  timeout 20 adb shell uiautomator dump /sdcard/win.xml >/dev/null 2>&1 || true
  timeout 20 adb exec-out cat /sdcard/win.xml > window_age$attempt.xml 2>/dev/null || true
  python3 - <<'PY' || echo "(parse gagal)"
import re
t = open("window_age1.xml", errors="ignore").read() if False else ""
PY
  # direct taps from run-1 bounds, scaled: dump coordinates are already device pixels in CI dumps (320x640 was wm size?)
  # Safer: use python tap_text with real dump file we just pulled.
  cp window_age$attempt.xml /tmp/win.xml 2>/dev/null || true
  if tap_text_fn() { :; }; then :; fi
  # inline tap using parsed bounds from the pulled dump:
  python3 - "$attempt" <<'PY' || true
import re, subprocess, sys
attempt = sys.argv[1]
t = open(f"window_age{attempt}.xml", errors="replace").read()
def tap(want):
    m = re.search(r'text="' + re.escape(want) + r'"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', t)
    if not m:
        print(f"not found: {want!r}"); return False
    x1,y1,x2,y2 = map(int, m.groups())
    cx, cy = (x1+x2)//2, (y1+y2)//2
    print(f"tap {want!r} -> {cx},{cy} bounds={x1},{y1}-{x2},{y2}")
    subprocess.run(["adb","shell","input","tap",str(cx),str(cy)], timeout=20)
    return True
tap("18 - 24")
import time; time.sleep(2)
tap("Continue")
PY
  sleep 8
  say "after attempt $attempt pid=$(adb shell pidof "$PKG" 2>/dev/null | tr -d '\r')"
  timeout 20 adb shell uiautomator dump /sdcard/win.xml >/dev/null 2>&1 || true
  timeout 20 adb exec-out cat /sdcard/win.xml > "window_after_age$attempt.xml" 2>/dev/null || true
  head -c 1500 "window_after_age$attempt.xml"; echo
  # stop looping once age text gone
  grep -q "Select Your Age" "window_after_age$attempt.xml" 2>/dev/null || break
done

# ---- deep links to drama (after gate) ----
for uri in \
  "worldance645713://drama/detail?series_id=$SERIES" \
  "worldance645713://video/detail?series_id=$SERIES&vid=$VID" \
  "worldance645713://series?series_id=$SERIES" ; do
  say "deeplink: $uri"
  timeout 20 adb shell am start -a android.intent.action.VIEW -d "$uri" "$PKG" 2>&1 | head -5 || true
  sleep 8
  timeout 20 adb shell uiautomator dump /sdcard/win.xml >/dev/null 2>&1 || true
  timeout 20 adb exec-out cat /sdcard/win.xml > "window_dl_$(echo $uri | md5sum | cut -c1-6).xml" 2>/dev/null || true
done

# ---- wait for prefetch/player, dumps + screens ----
for n in 1 2 3; do
  timeout 20 adb shell uiautomator dump /sdcard/win.xml >/dev/null 2>&1 || true
  timeout 20 adb exec-out cat /sdcard/win.xml > "window$n.xml" 2>/dev/null || true
  timeout 20 adb shell screencap -p "/sdcard/screen$n.png" >/dev/null 2>&1 || true
  timeout 20 adb exec-out cat "/sdcard/screen$n.png" > "screen$n.png" 2>/dev/null || true
  say "dump$n size=$(stat -c%s "window$n.xml" 2>/dev/null || echo 0)"
  python3 -c "
import re
t=open('window$n.xml',errors='replace').read()
print(' texts:', [m.group(1) for m in re.finditer(r'text=\"([^\"]+)\"', t) if m.group(1).strip()][:15])
" 2>/dev/null || true
  sleep 10
done

# ---- capture ----
timeout 90 adb logcat -d -b all > logcat.txt 2>/dev/null || true
timeout 60 adb logcat -d -b crash > crash.log 2>/dev/null || true
say "logcat lines=$(wc -l < logcat.txt 2>/dev/null || echo 0)"
echo "================ video_model / drm matches ================"
grep -iE "video_model|drm_auth|kekPublicKey|play_auth|main_url|300001" logcat.txt | head -80 || echo "(tidak ada match)"
grep -q "FATAL EXCEPTION" crash.log && { echo "FATAL:"; grep -A40 "FATAL EXCEPTION" crash.log | head -60; } || echo "tanpa FATAL EXCEPTION"
echo "DONE"
exit 0
