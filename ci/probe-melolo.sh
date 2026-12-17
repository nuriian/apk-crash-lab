#!/bin/bash
# Melolo streaming capture probe v6 (from android-emulator-ci/scripts/probe.sh).
# v5 finding: tap card -> SeriesDetailActivity opened; search path reached Ep.1 player.
# BUT app RPC bodies are never logged (logcat has no video_model/drm lines).
# v6: after playback starts, pull the app's on-device DB (t_serial_video_model caches
# vid/main_url/backup_url/video_model for every played episode) via adb root.
set -u
PKG="com.worldance.drama"
SERIES="${SERIES_ID:-7714309676715756549}"
VID="${VID:-7716974519092530181}"
TITLE="${TITLE:-Love Too Loud to Hide}"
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
pull_dbs() {
  local tag="$1"
  say "pull_dbs $tag (adb root)"
  timeout 30 adb root >/dev/null 2>&1 || true
  sleep 3; adb wait-for-device >/dev/null 2>&1 || true
  timeout 20 adb shell "id" 2>/dev/null | tr -d '\r' | sed 's/^/  id: /'
  timeout 30 adb shell "find /data/data/$PKG -maxdepth 3 \( -name '*.db' -o -name '*.db-*' -o -name '*.sqlite*' \) -exec ls -l {} +" 2>/dev/null | sed 's/^/  /' || true
  mkdir -p "dbs_$tag"
  timeout 30 adb shell "cp -r /data/data/$PKG/databases /sdcard/melolo_dbs_$tag 2>/dev/null; ls -la /sdcard/melolo_dbs_$tag 2>/dev/null" | sed 's/^/  /' || true
  timeout 60 adb pull "/sdcard/melolo_dbs_$tag" "dbs_$tag" >/dev/null 2>&1 || true
  find "dbs_$tag" -type f -exec ls -lh {} + 2>/dev/null | sed 's/^/  /' || echo "  (no db files pulled)"
}

say "waiting for boot..."
adb wait-for-device
for i in $(seq 1 60); do
  b=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
  [ "$b" = "1" ] && break
  sleep 5
done
say "boot=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') screen=$(adb shell wm size 2>/dev/null | tr -d '\r')"

say "installing splits..."
timeout 300 adb install-multiple -r apk/*.apk > install.out 2>&1 || true
cat install.out

resolved=$(timeout 15 adb shell cmd package resolve-activity --brief "$PKG" 2>/dev/null | tail -n1 | tr -d '\r')
say "resolve: $resolved"
timeout 10 adb logcat -b all -c 2>/dev/null || true
timeout 30 adb shell am start -n "$resolved" 2>&1 | sed 's/^/    /' || echo "(am start err)"
sleep 12
timeout 15 adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS 2>/dev/null || true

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

# Path A: tap first drama card -> detail -> tap episode "1" precisely -> player
say "Path A: card -> detail -> episode 1"
tap_first_card window_home.xml || true
sleep 15
dumpwin window_after_card.xml
say "after_card: $(texts_of window_after_card.xml)"
tap_text_in window_after_card.xml "1" || tap_text_in window_after_card.xml "Ep.1" || true
sleep 15
dumpwin window_after_ep1.xml
say "after_ep1: $(texts_of window_after_ep1.xml)"
timeout 20 adb shell screencap -p /sdcard/screen_player.png >/dev/null 2>&1 || true
timeout 20 adb exec-out cat /sdcard/screen_player.png > screen_player.png 2>/dev/null || true
pull_dbs pathA

# Path B: search -> first result -> episode (backup; v5 reached Ep.1 player here)
say "Path B: search"
timeout 15 adb shell input keyevent 4 >/dev/null 2>&1 || true
sleep 3
dumpwin window_pre_search.xml
tap_text_in window_pre_search.xml "Search" || true
sleep 6
dumpwin window_search.xml
say "search: $(texts_of window_search.xml)"
timeout 15 adb shell input tap 160 120 >/dev/null 2>&1 || true
sleep 2
timeout 20 adb shell input text "$TITLE" >/dev/null 2>&1 || true
sleep 2
timeout 15 adb shell input keyevent 66 >/dev/null 2>&1 || true
sleep 10
dumpwin window_search_results.xml
say "results: $(texts_of window_search_results.xml)"
tap_first_card window_search_results.xml || true
sleep 15
dumpwin window_search_detail.xml
say "search_detail: $(texts_of window_search_detail.xml)"
tap_text_in window_search_detail.xml "1" || timeout 15 adb shell input tap 160 400 >/dev/null 2>&1 || true
sleep 15
dumpwin window_search_play.xml
say "search_play: $(texts_of window_search_play.xml)"
pull_dbs pathB

# ---- capture ----
timeout 90 adb logcat -d -b all > logcat.txt 2>/dev/null || true
timeout 60 adb logcat -d -b crash > crash.log 2>/dev/null || true
say "logcat lines=$(wc -l < logcat.txt 2>/dev/null || echo 0)"
echo "================ matches ================"
grep -iE "video_model|drm_auth|kekPublicKey|play_auth|main_url|300001|GetVideoModel" logcat.txt | head -40 || echo "(logcat tidak memuat body RPC — sesuai dugaan v5)"
grep -q "FATAL EXCEPTION" crash.log && { echo "FATAL:"; grep -A40 "FATAL EXCEPTION" crash.log | head -60; } || echo "tanpa FATAL EXCEPTION"
find dbs_pathA dbs_pathB -type f -exec ls -lh {} + 2>/dev/null || echo "NO DB FILES"
echo "DONE"
exit 0
