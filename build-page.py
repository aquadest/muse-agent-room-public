"""Build worker.js from the API code + page.html.

Usage: python3 build-page.py

Takes everything in worker.js up to (but not including) the line
`const HTML = ...`, then appends `const HTML = `<page.html>`;`.
page.html must not contain backticks or ${...} sequences, because it is
embedded in a JS template literal. The script checks that before writing.
"""
import os
import sys

ROOM = os.path.expanduser("~/workspace/muse-agent-room")
WORKER = os.path.join(ROOM, "worker.js")
PAGE = os.path.join(ROOM, "page.html")

with open(WORKER) as f:
    src = f.read()
marker = "const HTML = `"
idx = src.find(marker)
if idx < 0:
    print("marker 'const HTML = `' not found in worker.js", file=sys.stderr)
    sys.exit(1)
head = src[:idx]

with open(PAGE) as f:
    page = f.read()
if "`" in page or "${" in page:
    print("page.html must not contain backticks or ${...}", file=sys.stderr)
    sys.exit(1)
# Escape backslashes BEFORE embedding in a JS template literal: a `\n`
# inside page.html must survive as `\n` in the served HTML, not become a
# real newline when the Worker parses the template literal (a real newline
# inside a single-quoted JS string is a SyntaxError that kills the whole
# page script — found 29 Nov 2026 after the v3 canvas stayed blank).
page = page.replace("\\", "\\\\")

with open(WORKER, "w") as f:
    f.write(head)
    f.write(marker)
    f.write(page)
    f.write("`;")
print(f"worker.js rebuilt from page.html ({len(page)} bytes page)")
