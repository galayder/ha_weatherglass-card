#!/usr/bin/env python3
"""Open weather.riv in the Rive previewer on its dev-only "Playground" artboard.

The Playground shows the real Weather card with tappable chips (condition,
time of day, moon, wind, text colour) that change it live. It's a local,
unsigned build, so it costs no publish.

The previewer only reads its terminal commands (such as `a Playground`) from a
real terminal, so it runs on a pseudo-terminal here. Its output is relayed to
this terminal, and anything you type is passed on (type ? for its commands).

Run with: npm run rive:playground
"""
import os
import pty
import select
import subprocess
import sys
import time

PROJECT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "rives", "source", "weather")

# scene.rml is generated; refresh it so the window shows the current generator.
scene = subprocess.run(["node", "tools/generate.mjs"], cwd=PROJECT, check=True, capture_output=True).stdout
with open(os.path.join(PROJECT, "scene.rml"), "wb") as f:
    f.write(scene)

master, slave = pty.openpty()
rive = subprocess.Popen(["rive", "."], cwd=PROJECT, stdin=slave, stdout=slave, stderr=slave, close_fds=True)
os.close(slave)

switched = False
started = time.time()
inputs = [master]
if sys.stdin.isatty() or not sys.stdin.closed:
    inputs.append(sys.stdin.fileno())
try:
    while rive.poll() is None:
        ready, _, _ = select.select(inputs, [], [], 0.2)
        if master in ready:
            try:
                data = os.read(master, 4096)
            except OSError:
                break
            sys.stdout.buffer.write(data)
            sys.stdout.flush()
            # Once the scene is showing, switch to the Playground.
            if not switched and b"showing" in data:
                os.write(master, b"a Playground\n")
                switched = True
        if sys.stdin.fileno() in ready:
            line = os.read(sys.stdin.fileno(), 1024)
            if not line:
                inputs.remove(sys.stdin.fileno())
            else:
                os.write(master, line)
        if not switched and time.time() - started > 20:
            os.write(master, b"a Playground\n")
            switched = True
except KeyboardInterrupt:
    rive.terminate()
sys.exit(rive.wait())
