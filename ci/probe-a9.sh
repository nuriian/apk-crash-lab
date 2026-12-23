#!/system/bin/sh
set -u
APK="${1:-mt-killer23.apk}"
PKG=bin.mt.plus
LOG=last_run_a9.log
exec > "$LOG" 2>&1

echo "=== probe a9 start $(date) ==="
adb wait-for-device
echo "release=$(adb shell getprop ro.build.version.release)"
echo "sdk=$(adb shell getprop ro.build.version.sdk)"
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0
adb shell input keyevent 82

echo "--- install"
adb uninstall "$PKG" >/dev/null 2>&1 || true
adb install -r -d -t "$APK" || exit 1
adb shell pm grant "$PKG" android.permission.READ_EXTERNAL_STORAGE || true
adb shell pm grant "$PKG" android.permission.WRITE_EXTERNAL_STORAGE || true
adb shell appops set "$PKG" MANAGE_EXTERNAL_STORAGE allow >/dev/null 2>&1 || true
adb shell mkdir -p /sdcard/CI_TEST
adb shell 'echo hello-a9 > /sdcard/CI_TEST/ci_test_file.txt'
adb shell ls -la /sdcard/CI_TEST
adb shell dumpsys package "$PKG" | grep -E "READ_EXTERNAL|WRITE_EXTERNAL|granted=" | head -20

dump_ui() {
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
  adb shell cat /sdcard/ui.xml | tr '>' '>\n' | grep -o 'text="[^"]*"' | grep -v 'text=""' | head -60
}

echo "--- launch"
adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1
sleep 15
adb shell screencap -p /sdcard/a9_1.png
echo "--- UI after launch"
dump_ui

echo "--- tap agree"
adb shell input tap 796 1677
sleep 8
echo "--- close drawer with BACK"
adb shell input keyevent 4
sleep 6
adb shell screencap -p /sdcard/a9_2.png
echo "--- UI after agree+back"
dump_ui

sleep 8
adb shell screencap -p /sdcard/a9_3.png
echo "--- UI 8s later"
dump_ui

echo "--- pid and logcat errors"
PID=$(adb shell pidof "$PKG" | tr -d '\r')
echo "pid=$PID"
adb logcat -d --pid="$PID" -v time | tail -150
echo "--- crash buffer"
adb logcat -d -b crash -v time | tail -40

echo "--- files"
adb shell ls -la /sdcard/a9_*.png /sdcard/ui.xml
adb pull /sdcard/a9_1.png a9_1.png || true
adb pull /sdcard/a9_2.png a9_2.png || true
adb pull /sdcard/a9_3.png a9_3.png || true
adb shell cat /sdcard/ui.xml > ui_last.xml || true
echo "--- main log filtered"
adb logcat -d -v time | grep -E "MTKSIG|AndroidRuntime|UnsatisfiedLink|libmtprotect|libMTKSig|KFAC|exceptional|ExceptionInInitializer|Unable to|LoadedApk|NoClassDef|VerifyError" | tail -120
adb root >/dev/null 2>&1 || true; sleep 2; adb shell ls -l /data/user/0/bin.mt.plus/killer_origin.apk 2>&1 | tail -1; adb shell sha256sum /data/user/0/bin.mt.plus/killer_origin.apk 2>&1 | tail -1

echo "=== probe a9 done ==="
