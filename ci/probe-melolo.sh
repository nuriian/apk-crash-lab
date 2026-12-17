#!/bin/bash
# Melolo streaming capture probe (adapted from android-emulator-ci/scripts/probe.sh).
# Goal: install Melolo (arm64 splits via ARM translation on x86_64 google_apis emulator),
# launch it, drive to a drama episode, and capture the app's own video_model request/response
# (drm_auth + main_url) from logcat. All adb calls are timeout-bounded.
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
say "boot_completed=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') api=$(adb shell getprop ro.build.version.sdk 2>/dev/null | tr -d '\r') abi=$(adb shell getprop ro.product.cpu.abilist 2>/dev/null | tr -d '\r')"

# ---- install (splits; x86_64 google_apis runs arm64 via libndk translation) ----
say "installing splits..."
ls -lh apk/*.apk
timeout 300 adb install-multiple -r apk/*.apk > install.out 2>&1 || true
cat install.out
if ! grep -q Success install.out; then
  say "install-multiple gagal, coba satu-satu (base dulu, abaikan NO_MATCHING_ABIS sebagai sinyal)"
  for a in apk/*.apk; do timeout 180 adb install -r -d -t "$a" 2>&1 | tail -2; done
fi
timeout 20 adb shell dumpsys package "$PKG" 2>/dev/null | grep -iE "versionName|primaryCpuAbi|codePath" | head -10 || true
timeout 20 adb shell pm path "$PKG" 2>/dev/null || true

# ---- launch ----
resolved=$(timeout 15 adb shell cmd package resolve-activity --brief "$PKG" 2>/dev/null | tail -n1 | tr -d '\r')
say "resolve: $resolved"
timeout 10 adb logcat -b all -c 2>/dev/null || true
timeout 30 adb shell am start -n "$resolved" 2>&1 | sed 's/^/    /' || echo "(am start timeout/err)"
sleep 12
alive=0; for i in $(seq 1 10); do adb shell pidof "$PKG" >/dev/null 2>&1 && { alive=1; break; }; sleep 3; done
say "alive=$alive pid=$(adb shell pidof "$PKG" 2>/dev/null | tr -d '\r')"
if [ "$alive" != "1" ]; then
  timeout 60 adb logcat -d -b all > early.log 2>/dev/null || true
  grep -iE "FATAL|UnsatisfiedLink|NO_MATCHING|dlopen.*ttmplayer|tombstone" early.log | head -30 || true
  echo "STATUS: app tidak hidup (lihat early.log)"
  exit 0
fi

# ---- grant + deep-link attempts ----
timeout 15 adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
for uri in \
  "worldance645713://drama/detail?series_id=$SERIES" \
  "worldance645713://video/detail?series_id=$SERIES&vid=$VID" \
  "worldance645713://series?series_id=$SERIES" \
  "melolo://drama/detail?series_id=$SERIES" ; do
  say "deeplink: $uri"
  timeout 20 adb shell am start -a android.intent.action.VIEW -d "$uri" "$PKG" 2>&1 | head -5 || true
  sleep 6
done

# ---- UI dumps + screenshots + tapped waits ----
for n in 1 2 3; do
  timeout 20 adb shell uiautomator dump "/sdcard/win$n.xml" >/dev/null 2>&1 || true
  timeout 20 adb exec-out cat "/sdcard/win$n.xml" > "window$n.xml" 2>/dev/null || true
  timeout 20 adb shell screencap -p "/sdcard/screen$n.png" >/dev/null 2>&1 || true
  timeout 20 adb exec-out cat "/sdcard/screen$n.png" > "screen$n.png" 2>/dev/null || true
  say "dump$n size=$(stat -c%s "window$n.xml" 2>/dev/null || echo 0) screen=$(stat -c%s "screen$n.png" 2>/dev/null || echo 0)"
  head -c 1200 "window$n.xml" 2>/dev/null; echo
  # tap center-ish (best effort to advance onboarding/player)
  timeout 15 adb shell input tap 540 1200 >/dev/null 2>&1 || true
  sleep 8
done

# ---- capture ----
timeout 90 adb logcat -d -b all > logcat.txt 2>/dev/null || true
timeout 60 adb logcat -d -b crash > crash.log 2>/dev/null || true
say "logcat lines=$(wc -l < logcat.txt 2>/dev/null || echo 0)"
echo "================ video_model / drm matches ================"
grep -iE "video_model|drm_auth|kekPublicKey|play_auth|main_url|Shark|300001" logcat.txt | head -60 || echo "(tidak ada match — app belum sampai player / log RPC tidak verbose)"
grep -q "FATAL EXCEPTION" crash.log && { echo "FATAL:"; grep -A40 "FATAL EXCEPTION" crash.log | head -60; } || echo "tanpa FATAL EXCEPTION"
echo "DONE"
exit 0
