#!/bin/bash
# Melolo streaming capture probe v7 (from android-emulator-ci/scripts/probe.sh).
# v6 finding: video DOES play on emulator (HEVC/MediaCodec active) but stream URLs are
# not persisted in any SQLite DB (t_series_video_model etc. all 0 rows) — in-memory only.
# v7: MITM the app's own traffic. Install mitmproxy CA as system cert (adb root),
# point emulator proxy at it, drive to Ep.1 player, dump captured flows.
# App uses TTNet (Cronet-based) which may pin certs; if pinning blocks, flows will show
# TLS failures — still informative (then fallback = frida hook on _createDrmAuth).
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

say "waiting for boot..."
adb wait-for-device
for i in $(seq 1 60); do
  b=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
  [ "$b" = "1" ] && break
  sleep 5
done
say "boot=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') screen=$(adb shell wm size 2>/dev/null | tr -d '\r')"

# ---- MITM setup (host side; runs on runner before app traffic) ----
say "setting up mitmproxy..."
pip install -q mitmproxy 2>&1 | tail -1 || pip3 install -q mitmproxy 2>&1 | tail -1
python3 -c "import mitmproxy; print('mitmproxy', mitmproxy.__version__)" || { say "mitmproxy install FAILED"; }
# generate CA by starting dump once
timeout 25 mitmdump --listen-port 18080 --set block_global=false --save-stream-file /tmp/preview.flow >/dev/null 2>&1 &
MITM_PID=$!
sleep 12
kill $MITM_PID 2>/dev/null || true
ls -lh ~/.mitmproxy/ 2>/dev/null || ls -lh ~/.mitmproxy/mitmproxy-ca-cert.pem 2>&1 | head -3
CACERT=""
for c in ~/.mitmproxy/mitmproxy-ca-cert.pem ~/.mitmproxy/mitmproxy-ca.pem; do [ -f "$c" ] && CACERT="$c" && break; done
say "CA: $CACERT"

say "installing splits..."
timeout 300 adb install-multiple -r apk/*.apk > install.out 2>&1 || true
cat install.out

# ---- emulator network: prefer emu DNS + proxy via settings (10.0.2.2 = host) ----
timeout 30 adb root >/dev/null 2>&1 || true
sleep 3; adb wait-for-device >/dev/null 2>&1 || true
if [ -n "$CACERT" ]; then
say "installing CA as system cert..."
HASH=$(python3 -c "
import hashlib,sys
data=open(sys.argv[1],'rb').read()
import subprocess
# openssl x509 subject hash (old style) used by Android system store
h=subprocess.run(['openssl','x509','-inform','PEM','-subject_hash_old','-noout'], input=data, capture_output=True)
print(h.stdout.decode().strip())
" "$CACERT")
say "CA hash=$HASH"
timeout 20 adb push "$CACERT" "/sdcard/$HASH.0" >/dev/null 2>&1 || cp "$CACERT" "/tmp/$HASH.0"
timeout 20 adb shell "mount -o remount,rw /system 2>/dev/null; cp /sdcard/$HASH.0 /system/etc/security/cacerts/$HASH.0 2>/dev/null; chmod 644 /system/etc/security/cacerts/$HASH.0 2>/dev/null; ls -l /system/etc/security/cacerts/$HASH.0 2>/dev/null" | sed 's/^/  /'
fi
timeout 20 adb shell settings put global http_proxy 10.0.2.2:18080 2>/dev/null || true
say "proxy=$(adb shell settings get global http_proxy 2>/dev/null | tr -d '\r')"

# ---- start mitm capture in background (whole session) ----
rm -f flows.mitm flows.txt
timeout 900 mitmdump --listen-port 18080 --set block_global=false --save-stream-file flows.mitm > mitm_stdout.log 2>&1 &
MITM_PID=$!
say "mitmdump pid=$MITM_PID"
sleep 5
timeout 15 adb forward tcp:18080 tcp:18080 >/dev/null 2>&1 || true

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

say "card -> detail -> ep1 (traffic now captured)"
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

# second episode swipe/tap to force another video_model fetch
timeout 15 adb shell input swipe 540 1400 540 500 300 >/dev/null 2>&1 || true
sleep 12
dumpwin window_ep2.xml
say "ep2: $(texts_of window_ep2.xml)"

# ---- stop capture + summarize ----
kill $MITM_PID 2>/dev/null || true
sleep 3
say "flows.mitm size=$(stat -c%s flows.mitm 2>/dev/null || echo 0)"
python3 - <<'PY' > flows_summary.txt 2>&1 || true
try:
    from mitmproxy import io as mio
    n = 0
    with open("flows.mitm", "rb") as f:
        r = mio.FlowReader(f)
        for fl in r.stream():
            n += 1
            try:
                req = fl.request
                host = req.pretty_host; path = req.path
                if any(k in path for k in ["video_model", "video_detail", "player", "tmtreader"]) or "tmtreader" in host:
                    print(f"{req.method} {host}{path}")
                    print(f"  headers: {dict(list(req.headers.items())[:12])}")
                    body = req.get_content() or b""
                    print(f"  body({len(body)}): {body[:1200]!r}")
                    resp = getattr(fl, "response", None)
                    if resp:
                        rb = resp.get_content() or b""
                        print(f"  resp {resp.status_code} len={len(rb)}: {rb[:1500]!r}")
                    print()
            except Exception:
                pass
    print(f"TOTAL FLOWS: {n}")
except Exception as e:
    print("flow parse err:", e)
PY
cat flows_summary.txt | head -120

timeout 90 adb logcat -d -b all > logcat.txt 2>/dev/null || true
timeout 60 adb logcat -d -b crash > crash.log 2>/dev/null || true
grep -q "FATAL EXCEPTION" crash.log && echo "FATAL present" || echo "tanpa FATAL EXCEPTION"
echo "DONE"
exit 0
