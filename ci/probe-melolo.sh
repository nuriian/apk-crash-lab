#!/bin/bash
# Melolo streaming capture probe v3 (from android-emulator-ci/scripts/probe.sh).
# v2 finding: age-gate passed, app on Discover; deep-links rejected by SmartRouter.
# v3: open SeriesDetailActivity directly with extra series_id (verified in smali:
# SeriesDetailFragment reads Bundle "series_id"), wait for player, capture logcat.
set -u
PKG="com.worldance.drama"
SERIES="${SERIES_ID:-7714309676715756549}"
VID="${VID:-7716974519092530181}"
say() { echo "[melolo] $(date +%H:%M:%S) $*"; }

say "waiting for boot..."
adb wait-for-device
for i in $(seq 1 60); do
  b=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
  [ "$b" = "1" ] && break
  sleep 5
done
say "boot=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') api=$(adb shell getprop ro.build.version.sdk 2>/dev/null | tr -d '\r') abi=$(adb shell getprop ro.product.cpu.abilist 2>/dev/null | tr -d '\r') screen=$(adb shell wm size 2>/dev/null | tr -d '\r')"

say "installing splits..."
timeout 300 adb install-multiple -r apk/*.apk > install.out 2>&1 || true
cat install.out

resolved=$(timeout 15 adb shell cmd package resolve-activity --brief "$PKG" 2>/dev/null | tail -n1 | tr -d '\r')
say "resolve: $resolved"
timeout 10 adb logcat -b all -c 2>/dev/null || true
timeout 30 adb shell am start -n "$resolved" 2>&1 | sed 's/^/    /' || echo "(am start err)"
sleep 12
say "pid=$(adb shell pidof "$PKG" 2>/dev/null | tr -d '\r')"

timeout 15 adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
# age gate (one pass is enough; loop guard)
for attempt in 1 2; do
  timeout 20 adb shell uiautomator dump /sdcard/win.xml >/dev/null 2>&1 || true
  timeout 20 adb exec-out cat /sdcard/win.xml > "window_age$attempt.xml" 2>/dev/null || true
  python3 - "$attempt" <<'PY' || true
import re, subprocess, sys, time
attempt = sys.argv[1]
try:
    t = open(f"window_age{attempt}.xml", errors="replace").read()
except Exception:
    t = ""
def tap(want):
    m = re.search(r'text="' + re.escape(want) + r'"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', t)
    if not m:
        print(f"not found: {want!r}"); return False
    x1,y1,x2,y2 = map(int, m.groups())
    cx, cy = (x1+x2)//2, (y1+y2)//2
    print(f"tap {want!r} -> {cx},{cy}")
    subprocess.run(["adb","shell","input","tap",str(cx),str(cy)], timeout=20)
    return True
tap("18 - 24"); time.sleep(2); tap("Continue")
PY
  sleep 8
  timeout 20 adb shell uiautomator dump /sdcard/win.xml >/dev/null 2>&1 || true
  timeout 20 adb exec-out cat /sdcard/win.xml > "window_after_age$attempt.xml" 2>/dev/null || true
  grep -q "Select Your Age" "window_after_age$attempt.xml" 2>/dev/null || break
  say "age gate masih ada, coba lagi"
done
say "gate done; top=$(adb shell dumpsys activity activities 2>/dev/null | grep -m1 topResumedActivity | tr -d '\r')"

# ---- open drama detail activity directly ----
say "opening SeriesDetailActivity series_id=$SERIES"
timeout 30 adb shell am start -n "$PKG/com.worldance.novel.feature.series.detail.SeriesDetailActivity" --es series_id "$SERIES" 2>&1 | sed 's/^/    /' || true
sleep 15
say "after detail pid=$(adb shell pidof "$PKG" 2>/dev/null | tr -d '\r') top=$(adb shell dumpsys activity activities 2>/dev/null | grep -m1 topResumedActivity | tr -d '\r')"
timeout 20 adb shell uiautomator dump /sdcard/win.xml >/dev/null 2>&1 || true
timeout 20 adb exec-out cat /sdcard/win.xml > window_detail.xml 2>/dev/null || true
python3 -c "
import re
t=open('window_detail.xml',errors='replace').read()
print('detail texts:', [m.group(1) for m in re.finditer(r'text=\"([^\"]+)\"', t) if m.group(1).strip()][:20])
" 2>/dev/null || true
timeout 20 adb shell screencap -p /sdcard/screen_detail.png >/dev/null 2>&1 || true
timeout 20 adb exec-out cat /sdcard/screen_detail.png > screen_detail.png 2>/dev/null || true

# tap episode 1 / play area (center) a few times with waits, dumping each time
for n in 1 2; do
  timeout 15 adb shell input tap 540 1100 >/dev/null 2>&1 || true
  sleep 10
  timeout 20 adb shell uiautomator dump /sdcard/win.xml >/dev/null 2>&1 || true
  timeout 20 adb exec-out cat /sdcard/win.xml > "window_play$n.xml" 2>/dev/null || true
  timeout 20 adb shell screencap -p "/sdcard/screen_play$n.png" >/dev/null 2>&1 || true
  timeout 20 adb exec-out cat "/sdcard/screen_play$n.png" > "screen_play$n.png" 2>/dev/null || true
  python3 -c "
import re
t=open('window_play$n.xml',errors='replace').read()
print('play$n texts:', [m.group(1) for m in re.finditer(r'text=\"([^\"]+)\"', t) if m.group(1).strip()][:20])
" 2>/dev/null || true
done

# also try ShortSeriesActivity (player host) as fallback if detail didn't start playback
say "fallback: ShortSeriesActivity"
timeout 30 adb shell am start -n "$PKG/com.dragon.read.component.shortvideo.impl.ShortSeriesActivity" --es series_id "$SERIES" --es vid "$VID" 2>&1 | head -5 || true
sleep 12
timeout 20 adb shell uiautomator dump /sdcard/win.xml >/dev/null 2>&1 || true
timeout 20 adb exec-out cat /sdcard/win.xml > window_fallback.xml 2>/dev/null || true

# ---- capture ----
timeout 90 adb logcat -d -b all > logcat.txt 2>/dev/null || true
timeout 60 adb logcat -d -b crash > crash.log 2>/dev/null || true
# app-private DB may hold cached video models (t_serial_video_model); pull if readable (debug build? usually not)
say "logcat lines=$(wc -l < logcat.txt 2>/dev/null || echo 0)"
echo "================ video_model / drm matches ================"
grep -iE "video_model|drm_auth|kekPublicKey|play_auth|main_url|300001|GetVideoModel|tmtreader" logcat.txt | head -120 || echo "(tidak ada match)"
grep -q "FATAL EXCEPTION" crash.log && { echo "FATAL:"; grep -A40 "FATAL EXCEPTION" crash.log | head -60; } || echo "tanpa FATAL EXCEPTION"
echo "DONE"
exit 0
