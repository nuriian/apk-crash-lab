#!/usr/bin/env python3
"""Frida driver: attach to Melolo, load hook script, stream messages until killed.
Same frida version as server (pinned in probe). Usage: run_hook.py [package]"""
import sys, time
try:
    import frida
except Exception as e:
    print(f"[driver] import frida FAILED: {e}", flush=True)
    sys.exit(1)
print(f"[driver] frida client {frida.__version__}", flush=True)
PKG = sys.argv[1] if len(sys.argv) > 1 else "com.worldance.drama"
SCRIPT = "ci/frida/melolo_hook.js"

def on_message(message, data):
    t = message.get("type")
    if t == "send":
        print("[FRIDA] " + str(message.get("payload")), flush=True)
    elif t == "log":
        print("[FRIDA] " + str(message.get("payload")), flush=True)
    elif t == "error":
        print("[FRIDA-ERR] " + str(message.get("stack") or message), flush=True)
    else:
        print("[FRIDA-MSG] " + str(message)[:500], flush=True)

device = frida.get_usb_device(timeout=30)
print(f"[driver] device: {device}", flush=True)
# enumerate to verify server comms
try:
    procs = device.enumerate_processes()
    print(f"[driver] processes: {len(procs)}", flush=True)
    for p in procs:
        if PKG in (p.name or ""):
            print(f"[driver] found: pid={p.pid} name={p.name}", flush=True)
except Exception as e:
    print(f"[driver] enumerate FAILED: {e}", flush=True)

pid = None
for p in device.enumerate_processes():
    if PKG in (p.name or ""):
        pid = p.pid
        break
if pid is None:
    print("[driver] app not running yet; spawning", flush=True)
    pid = device.spawn([PKG])
    session = device.attach(pid)
    src = open(SCRIPT).read()
    script = session.create_script(src)
    script.on("message", on_message)
    script.load()
    print("[driver] script loaded (spawn), resuming", flush=True)
    device.resume(pid)
else:
    print(f"[driver] attaching to running pid={pid}", flush=True)
    session = device.attach(pid)
    src = open(SCRIPT).read()
    script = session.create_script(src)
    script.on("message", on_message)
    script.load()
    print("[driver] script loaded (attach)", flush=True)

# stay alive until killed by probe (SIGTERM)
try:
    while True:
        time.sleep(5)
except KeyboardInterrupt:
    pass
