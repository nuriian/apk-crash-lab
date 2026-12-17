#!/usr/bin/env python3
"""Frida driver v2: watch for Melolo processes and (re)attach the hook whenever a
NEW pid for the package appears. Run-10 autopsy: player ran in a different pid (4959)
than the one attached at start (5472) -> hooks never fired. This driver polls and
attaches to every fresh pid for the package."""
import sys, time
try:
    import frida
except Exception as e:
    print(f"[driver] import frida FAILED: {e}", flush=True)
    sys.exit(1)
print(f"[driver] frida client {frida.__version__}", flush=True)
PKG = sys.argv[1] if len(sys.argv) > 1 else "com.worldance.drama"
SCRIPT = "ci/frida/melolo_hook.js"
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

sessions = {}  # pid -> session

def attach_pid(pid):
    if pid in sessions:
        return
    try:
        s = device.attach(pid)
        sc = s.create_script(SRC)
        sc.on("message", on_message)
        sc.load()
        sessions[pid] = s
        print(f"[driver] attached+loaded pid={pid}", flush=True)
    except Exception as e:
        print(f"[driver] attach pid={pid} FAILED: {e}", flush=True)

deadline = time.time() + 900  # 15 min watch window (probe kills us earlier anyway)
while time.time() < deadline:
    try:
        procs = device.enumerate_processes()
    except Exception as e:
        print(f"[driver] enumerate err: {e}", flush=True)
        time.sleep(3)
        continue
    seen = set()
    for p in procs:
        name = p.name or ""
        if PKG in name:
            seen.add(p.pid)
            if p.pid not in sessions:
                print(f"[driver] new proc pid={p.pid} name={name}", flush=True)
                attach_pid(p.pid)
    # prune dead sessions
    for pid in list(sessions.keys()):
        if pid not in seen:
            try:
                sessions[pid].detach()
            except Exception:
                pass
            del sessions[pid]
            print(f"[driver] detached dead pid={pid}", flush=True)
    time.sleep(3)
print("[driver] watch window ended", flush=True)
