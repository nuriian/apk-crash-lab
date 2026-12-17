#!/usr/bin/env python3
"""Spade v5 driver: SAME proven spawn pattern, loads melolo_spade5.js.
Java-layer only (no native hooks: frida x86_64 cannot see arm64-translated
libttcrypto in enumerateModules). Bounded window via argv[2], default 420s."""
import sys, time
try:
    import frida
except Exception as e:
    print(f"[driver] import frida FAILED: {e}", flush=True)
    sys.exit(1)
print(f"[driver] frida client {frida.__version__}", flush=True)
PKG = sys.argv[1] if len(sys.argv) > 1 else "com.worldance.drama"
SCRIPT = "ci/frida/melolo_spade5.js"

def on_message(message, data):
    t = message.get("type")
    if t in ("send", "log"):
        print("[FRIDA] " + str(message.get("payload")), flush=True)
    elif t == "error":
        print("[FRIDA-ERR] " + str(message.get("stack") or message), flush=True)
    else:
        print("[FRIDA-MSG] " + str(message)[:500], flush=True)

device = frida.get_usb_device(timeout=30)
print(f"[driver] device: {device}", flush=True)
pid = device.spawn([PKG])
print(f"[driver] spawned pid={pid}", flush=True)
session = device.attach(pid)
print(f"[driver] attached", flush=True)
script = session.create_script(open(SCRIPT).read())
script.on("message", on_message)
script.load()
print("[driver] spade5 script loaded, resuming", flush=True)
device.resume(pid)
try:
    while True:
        time.sleep(5)
except KeyboardInterrupt:
    pass
