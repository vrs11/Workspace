"""Deterministic mouse-reporting TUI for the native selection tests."""
import os
import sys
import termios
import tty

fd = sys.stdin.fileno()
original = termios.tcgetattr(fd)
try:
    tty.setraw(fd)
    with open(sys.argv[1], "wb", buffering=0) as events:
        sys.stdout.write("\x1b[?1049h\x1b[2J\x1b[H\x1b[?1002h\x1b[?1006h")
        sys.stdout.write("probe/日本語-file.ts\r\nMOUSE PROBE READY")
        sys.stdout.flush()
        while True:
            data = os.read(fd, 4096)
            if b"\x03" in data:
                break
            events.write(data)
finally:
    sys.stdout.write("\x1b[?1002l\x1b[?1006l\x1b[?1049l")
    sys.stdout.flush()
    termios.tcsetattr(fd, termios.TCSADRAIN, original)
