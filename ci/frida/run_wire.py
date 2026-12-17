#!/usr/bin/env python3
"""Wire probe driver: spawn-gated attach to Melolo (proven pattern), load
melolo_wire.js for a bounded window, then exit. The app keeps playing; the
probe script re-taps ep1/ep2 externally via adb by the caller shell if needed."""
import sys, time
try:
    import frida
except Exception as e:
    print(f"[driver] import frida FAILED: {e}", flush=True)
    sys.exit(1)
print(f"[driver] frida client {frida.__version__}", flush=True)
PKG = sys.argv[1] if len(sys.argv) > 1 else "com.worldance.drama"
SCRIPT = "ci/frida/melolo_wire.js"
WINDOW = int(sys.argv[2]) if len(sys.argv) > 2 else 70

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

pid = None
for p in device.enumerate_processes():
    if PKG in (p.name or ""):
        pid = p.pid
        break
if pid is None:
    pid = device.spawn([PKG])
    session = device.attach(pid)
    script = session.create_script(open(SCRIPT).read())
    script.on("message", on_message)
    script.load()
    device.resume(pid)
    print(f"[driver] spawn+loaded pid={pid}", flush=True)
else:
    session = device.attach(pid)
    script = session.create_script(open(SCRIPT).read())
    script.on("message", on_message)
    script.load()
    print(f"[driver] attach+loaded pid={pid}", flush=True)

time.sleep(WINDOW)
print("[driver] window done", flush=True)
