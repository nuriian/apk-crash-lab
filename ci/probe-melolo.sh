#!/bin/bash
# Melolo streaming capture probe v4 (from android-emulator-ci/scripts/probe.sh).
# v3 finding: after age gate, opening SeriesDetailActivity lands on gender onboarding
# ("What's your gender?" Male/Female/Submit/Skip). v4: generic onboarding loop —
# repeatedly tap known dismiss controls (Skip / Continue / Submit-with-selection)
# until no onboarding text remains, THEN open detail + play.
set -u
PKG="com.worldance.drama"
SERIES="${SERIES_ID:-7714309676715756549}"
VID="${VID:-7716974519092530181}"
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

say "waiting for boot..."
adb wait-for-device
for i in $(seq 1 60); do
  b=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
  [ "$b" = "1" ] && break
  sleep 5
done
say "boot=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') abi=$(adb shell getprop ro.product.cpu.abilist 2>/dev/null | tr -d '\r') screen=$(adb shell wm size 2>/dev/null | tr -d '\r')"

say "installing splits..."
timeout 300 adb install-multiple -r apk/*.apk > install.out 2>&1 || true
cat install.out

resolved=$(timeout 15 adb shell cmd package resolve-activity --brief "$PKG" 2>/dev/null | tail -n1 | tr -d '\r')
say "resolve: $resolved"
timeout 10 adb logcat -b all -c 2>/dev/null || true
timeout 30 adb shell am start -n "$resolved" 2>&1 | sed 's/^/    /' || echo "(am start err)"
sleep 12
timeout 15 adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS 2>/dev/null || true

# ---- generic onboarding loop (age -> gender -> ... until stable main UI) ----
for step in 1 2 3 4 5 6; do
  dumpwin "win_step$step.xml"
  say "step$step texts: $(texts_of "win_step$step.xml")"
  moved=0
  for want in "18 - 24" "Male" "Female" "Continue" "Submit" "Skip" "Get started" "Start" "OK" "Got it"; do
    if grep -q "text=\"$want\"" "win_step$step.xml" 2>/dev/null; then
      # gender needs a selection before Submit enables; tap selection first, Submit in next pass
      tap_text_in "win_step$step.xml" "$want" && moved=1
      sleep 2
      # age flow: Continue right after age pick in same pass
      if [ "$want" = "18 - 24" ]; then tap_text_in "win_step$step.xml" "Continue" && moved=1; sleep 2; fi
      break
    fi
  done
  sleep 6
  dumpwin "win_step${step}b.xml"
  say "step$step after texts: $(texts_of "win_step${step}b.xml")"
  if grep -q "Select Your Age" "win_step${step}b.xml" 2>/dev/null; then continue; fi
  if grep -q "gender" "win_step${step}b.xml" 2>/dev/null; then continue; fi
  # stable when Discover/Search/Shorts tabs visible and no onboarding headers
  if grep -q "Discover" "win_step${step}b.xml" 2>/dev/null && [ "$moved" = "0" ]; then break; fi
  if [ "$moved" = "0" ]; then break; fi
done

say "onboarding done; top=$(adb shell dumpsys activity activities 2>/dev/null | grep -m1 topResumedActivity | tr -d '\r')"

# ---- open drama detail activity directly ----
say "opening SeriesDetailActivity series_id=$SERIES"
timeout 30 adb shell am start -n "$PKG/com.worldance.novel.feature.series.detail.SeriesDetailActivity" --es series_id "$SERIES" 2>&1 | sed 's/^/    /' || true
sleep 15
dumpwin window_detail.xml
say "detail texts: $(texts_of window_detail.xml)"
say "top=$(adb shell dumpsys activity activities 2>/dev/null | grep -m1 topResumedActivity | tr -d '\r')"
timeout 20 adb shell screencap -p /sdcard/screen_detail.png >/dev/null 2>&1 || true
timeout 20 adb exec-out cat /sdcard/screen_detail.png > screen_detail.png 2>/dev/null || true

# if another onboarding sheet appears over detail, dismiss generically once more
for step in 1 2 3; do
  dumpwin "win_detail_step$step.xml"
  if grep -qiE "gender|Select Your Age|Skip|Continue" "win_detail_step$step.xml" 2>/dev/null; then
    for want in "Skip" "Continue" "Female" "Male" "Submit"; do
      tap_text_in "win_detail_step$step.xml" "$want" && break
    done
    sleep 6
  else
    break
  fi
done
dumpwin window_detail2.xml
say "detail2 texts: $(texts_of window_detail2.xml)"

# tap play/episode area
for n in 1 2; do
  timeout 15 adb shell input tap 540 1100 >/dev/null 2>&1 || true
  sleep 12
  dumpwin "window_play$n.xml"
  say "play$n texts: $(texts_of "window_play$n.xml")"
  timeout 20 adb shell screencap -p "/sdcard/screen_play$n.png" >/dev/null 2>&1 || true
  timeout 20 adb exec-out cat "/sdcard/screen_play$n.png" > "screen_play$n.png" 2>/dev/null || true
done

say "fallback: ShortSeriesActivity"
timeout 30 adb shell am start -n "$PKG/com.dragon.read.component.shortvideo.impl.ShortSeriesActivity" --es series_id "$SERIES" --es vid "$VID" 2>&1 | head -5 || true
sleep 14
dumpwin window_fallback.xml
say "fallback texts: $(texts_of window_fallback.xml)"

# ---- capture ----
timeout 90 adb logcat -d -b all > logcat.txt 2>/dev/null || true
timeout 60 adb logcat -d -b crash > crash.log 2>/dev/null || true
say "logcat lines=$(wc -l < logcat.txt 2>/dev/null || echo 0)"
echo "================ video_model / drm matches ================"
grep -iE "video_model|drm_auth|kekPublicKey|play_auth|main_url|300001|GetVideoModel|tmtreader" logcat.txt | head -120 || echo "(tidak ada match)"
grep -q "FATAL EXCEPTION" crash.log && { echo "FATAL:"; grep -A40 "FATAL EXCEPTION" crash.log | head -60; } || echo "tanpa FATAL EXCEPTION"
echo "DONE"
exit 0
