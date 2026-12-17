#!/usr/bin/env python3
"""Spade probe driver: SAME spawn pattern as run_hook.py (proven), single session,
loads melolo_spade.js. Native AEAD hook needs libttmplayer loaded, which happens
after the player starts — the JS resolves the module lazily at script load; the
probe shell drives playback afterwards, so reload is not needed if the module is
already mapped by then (it is usually mapped at process start via TTVideoEngine).
Bounded window via argv[2], default 240s."""
import sys, time
try:
    import frida
except Exception as e:
    print(f"[driver] import frida FAILED: {e}", flush=True)
    sys.exit(1)
print(f"[driver] frida client {frida.__version__}", flush=True)
PKG = sys.argv[1] if len(sys.argv) > 1 else "com.worldance.drama"
SCRIPT = "ci/frida/melolo_spade.js"
WINDOW = int(sys.argv[2]) if len(sys.argv) > 2 else 240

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
print("[driver] spade script loaded, resuming", flush=True)
device.resume(pid)
time.sleep(WINDOW)
print("[driver] window done", flush=True)
