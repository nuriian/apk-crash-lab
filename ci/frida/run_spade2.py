#!/usr/bin/env python3
"""Spade probe driver v2 (multi-process): spawn main pid (proven pattern), then
ATTACH the same spade script to every other process whose name contains the
package (the player/TTVideoEngine runs in a sibling pid; in capture21 the libs
loaded in pid 5253 while spawn was 6176 -- both ": " same-package processes).
Keep attaching new pids as they appear for the window, then detach all.
Attach (not spawn-gated) for siblings: they are already past early init when
discovered, and the script's 2s polling handles late libttcrypto loading."""
import sys, time
try:
    import frida
except Exception as e:
    print(f"[driver] import frida FAILED: {e}", flush=True)
    sys.exit(1)
print(f"[driver] frida client {frida.__version__}", flush=True)
PKG = sys.argv[1] if len(sys.argv) > 1 else "com.worldance.drama"
SCRIPT = "ci/frida/melolo_spade.js"
WINDOW = int(sys.argv[2]) if len(sys.argv) > 2 else 420
SRC = open(SCRIPT).read()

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
print(f"[driver] attached main pid={pid}", flush=True)
script = session.create_script(SRC)
script.on("message", on_message)
script.load()
print("[driver] spade script loaded (main), resuming", flush=True)
device.resume(pid)

attached = {pid: session}
deadline = time.time() + WINDOW
while time.time() < deadline:
    time.sleep(3)
    try:
        procs = device.enumerate_processes()
    except Exception as e:
        print(f"[driver] enumerate err: {e}", flush=True)
        continue
    for p in procs:
        name = p.name or ""
        if PKG in name and p.pid not in attached:
            try:
                s = device.attach(p.pid)
                sc = s.create_script(SRC)
                sc.on("message", on_message)
                sc.load()
                attached[p.pid] = s
                print(f"[driver] attached sibling pid={p.pid} name={name}", flush=True)
            except Exception as e:
                print(f"[driver] attach sibling pid={p.pid} FAILED: {e}", flush=True)
print(f"[driver] window done; attached pids={sorted(attached.keys())}", flush=True)
for p_, s_ in list(attached.items()):
    try:
        s_.detach()
    except Exception:
        pass
