#!/usr/bin/env python3
"""Runs the Rive previewer on a pseudo-terminal and relays this process's
standard input to it.

The previewer's window only reads its commands (such as `d <file>`, which
writes the bound data as JSON) from a real terminal. rive-preview.mjs uses
this to ask the open window what was typed into its Location field.

    python3 scripts/rive-pty.py <working dir> <rive arguments...>
"""
import os
import pty
import select
import signal
import subprocess
import sys

cwd, args = sys.argv[1], sys.argv[2:]
master, slave = pty.openpty()
rive = subprocess.Popen(["rive", *args], cwd=cwd, stdin=slave, stdout=slave, stderr=slave, close_fds=True)
os.close(slave)


def stop(*_):
    rive.terminate()


signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
inputs = [master, sys.stdin.fileno()]
try:
    while rive.poll() is None:
        ready, _, _ = select.select(inputs, [], [], 0.2)
        if master in ready:
            try:
                data = os.read(master, 4096)
            except OSError:
                break
            if data:
                sys.stdout.buffer.write(data)
                sys.stdout.buffer.flush()
        if sys.stdin.fileno() in ready:
            data = os.read(sys.stdin.fileno(), 4096)
            if data:
                os.write(master, data)
            else:
                inputs.remove(sys.stdin.fileno())   # our input closed; keep the window open
finally:
    if rive.poll() is None:
        rive.terminate()
sys.exit(rive.wait())
