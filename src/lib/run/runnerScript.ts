/**
 * The Python session program Lerna runs for a lesson's code blocks. RUNNER_SCRIPT is `lerna_runner.py`
 * (next to this file) verbatim: the standalone build doesn't ship src/, so the script lives here as a
 * string, and a test checks the two match. Edit both, and bump RUNNER_VERSION in both (and the
 * `# lerna-runner-end v<N>` last line, which proves a complete copy).
 */
export const RUNNER_VERSION = 2;

export const RUNNER_SCRIPT = String.raw`# lerna_runner: one long-lived Python session for a lesson. Requests are JSON lines on stdin; every reply
# is a JSON line {"ev": ...} on a private copy of the original stdout. Standard library only, Python 3.9+.
# Kept in sync with src/lib/run/runnerScript.ts (bump RUNNER_VERSION there and the last line here together).
import ast
import base64
import codecs
import importlib
import importlib.util
import io
import json
import linecache
import os
import queue
import signal
import sys
import threading
import traceback

MAX_TEXT = 200000
MAX_IMAGES = 10
MAX_VALUE = 10000
SENTINEL = "\x00LERNA-" + os.urandom(8).hex() + "\x00"
PRELUDE = [
    "import torch",
    "import torch.nn as nn",
    "import torch.nn.functional as F",
    "import numpy as np",
]

# The protocol stream: a private copy of the original stdout. Nothing but JSON lines is ever written to it.
_proto = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
_proto_lock = threading.Lock()


def emit(ev, **fields):
    fields["ev"] = ev
    line = json.dumps(fields) + "\n"
    with _proto_lock:
        try:
            _proto.write(line)
            _proto.flush()
        except (OSError, ValueError):
            pass


class State(object):
    def __init__(self):
        self.id = None
        self.used = 0
        self.images = 0
        self.truncated = False
        self.in_user = False
        self.lock = threading.Lock()

    def reset(self, op_id):
        with self.lock:
            self.id = op_id
            self.used = 0
            self.images = 0
            self.truncated = False

    def mark_truncated(self):
        # caller holds self.lock
        if not self.truncated:
            self.truncated = True
            emit("truncated", id=self.id)


state = State()


def emit_text(stream, text):
    if not text:
        return
    with state.lock:
        if state.id is None:
            return
        room = MAX_TEXT - state.used
        piece = text[:room] if room > 0 else ""
        if piece:
            state.used += len(piece)
            emit(stream, id=state.id, text=piece)
        if len(piece) < len(text):
            state.mark_truncated()


class Pump(object):
    # Turns one pipe into events for the current exec id, and notices the sentinel that ends an exec.
    def __init__(self, stream, fd):
        self.stream = stream
        self.fd = fd
        self.seen = threading.Event()
        self.thread = threading.Thread(target=self.run, daemon=True)

    def run(self):
        dec = codecs.getincrementaldecoder("utf-8")(errors="replace")
        buf = ""
        while True:
            try:
                data = os.read(self.fd, 65536)
            except OSError:
                return
            if not data:
                return
            buf += dec.decode(data)
            while True:
                i = buf.find(SENTINEL)
                if i < 0:
                    break
                emit_text(self.stream, buf[:i])
                buf = buf[i + len(SENTINEL):]
                self.seen.set()
            keep = 0
            for k in range(min(len(SENTINEL) - 1, len(buf)), 0, -1):
                if buf.endswith(SENTINEL[:k]):
                    keep = k
                    break
            emit_text(self.stream, buf[:len(buf) - keep])
            buf = buf[len(buf) - keep:]


def start_capture():
    pumps = []
    for stream, fd in (("stdout", 1), ("stderr", 2)):
        r, w = os.pipe()
        os.dup2(w, fd)
        os.close(w)
        pumps.append(Pump(stream, r))
    for p in pumps:
        p.thread.start()
    sys.stdout = open(1, "w", buffering=1, encoding="utf-8", errors="replace", closefd=False)
    sys.stderr = open(2, "w", buffering=1, encoding="utf-8", errors="replace", closefd=False)
    return pumps


def sync_output(pumps):
    # Flush, then wait (up to 2 s) until both pipes have delivered everything written before this point.
    for s in (sys.stdout, sys.stderr):
        try:
            s.flush()
        except Exception:
            pass
    for p in pumps:
        p.seen.clear()
    for fd in (1, 2):
        try:
            os.write(fd, SENTINEL.encode("ascii"))
        except OSError:
            pass
    for p in pumps:
        p.seen.wait(2.0)


def on_sigint(signum, frame):
    if state.in_user:
        state.in_user = False  # one-shot: a second signal must not land in post-exec work
        raise KeyboardInterrupt()


NS = {"__name__": "__main__", "__doc__": None, "__builtins__": __builtins__}
if not isinstance(NS["__builtins__"], dict):
    NS["__builtins__"] = NS["__builtins__"].__dict__


def block_traceback(exc):
    # Only the frames of the user's block, then the final "Name: message" line.
    frames = [f for f in traceback.extract_tb(exc.__traceback__) if f.filename == "<block>"]
    out = []
    if frames:
        out.append("Traceback (most recent call last):\n")
        out.extend(traceback.StackSummary.from_list(frames).format())
    out.extend(traceback.format_exception_only(type(exc), exc))
    return "".join(out)


def emit_images():
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return
    try:
        nums = list(plt.get_fignums())
    except Exception:
        nums = []
    for num in nums:
        try:
            fig = plt.figure(num)
            with state.lock:
                if state.images >= MAX_IMAGES:
                    state.mark_truncated()
                    continue
                state.images += 1
            buf = io.BytesIO()
            fig.savefig(buf, format="png", bbox_inches="tight")
            emit("image", id=state.id, png=base64.b64encode(buf.getvalue()).decode("ascii"))
        except Exception as exc:
            emit_text("stderr", "figure %s could not be rendered: %s: %s\n" % (num, type(exc).__name__, str(exc)[:500]))
    try:
        plt.close("all")
    except Exception:
        pass


def cap_tail(text):
    if len(text) <= MAX_VALUE:
        return text
    half = MAX_VALUE // 2 - 5
    return text[:half] + "\n...\n" + text[-half:]


def do_exec(pumps, req_id, code):
    state.reset(req_id)
    status = "ok"
    error = None
    value = None
    try:
        os.environ.setdefault("MPLBACKEND", "Agg")
        lines = code.splitlines(True)
        linecache.cache["<block>"] = (len(code), None, lines, "<block>")
        tree = ast.parse(code, "<block>")
        body = list(tree.body)
        last = None
        if body and isinstance(body[-1], ast.Expr):
            last = ast.Expression(body.pop().value)
        head = compile(ast.Module(body=body, type_ignores=[]), "<block>", "exec")
        tail = compile(last, "<block>", "eval") if last is not None else None
        try:
            state.in_user = True
            exec(head, NS)
            if tail is not None:
                value = eval(tail, NS)
        finally:
            state.in_user = False
        if value is not None:
            text = repr(value)
            value = text[:MAX_VALUE]
    except KeyboardInterrupt:
        status = "interrupted"
        value = None
    except BaseException as exc:
        status = "error"
        value = None
        error = (type(exc).__name__, str(exc), block_traceback(exc))
    state.in_user = False
    try:
        sync_output(pumps)
        if error is not None:
            emit("error", id=req_id, ename=error[0][:200], evalue=error[1][:MAX_VALUE], traceback=cap_tail(error[2]))
        if value is not None:
            emit("value", id=req_id, text=value)
        emit_images()
    except KeyboardInterrupt:
        status = "interrupted"
    finally:
        emit("done", id=req_id, status=status)
        with state.lock:
            state.id = None


def top_level_imports(tree):
    names = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                names.add(a.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom):
            if node.level == 0 and node.module:
                names.add(node.module.split(".")[0])
    return names


def has_module(name):
    try:
        return importlib.util.find_spec(name) is not None
    except Exception:
        return True


def do_missing(req_id, code):
    try:
        tree = ast.parse(code, "<block>")
    except SyntaxError as exc:
        emit("syntax", id=req_id, evalue=str(exc))
        return
    mods = sorted(n for n in top_level_imports(tree) if n not in sys.builtin_module_names and not has_module(n))
    emit("missing", id=req_id, modules=mods)


def do_prelude(pumps, req_id):
    state.reset(req_id)
    names = []
    for line in PRELUDE:
        node = ast.parse(line).body[0]
        root = node.names[0].name.split(".")[0] if isinstance(node, ast.Import) else None
        if root is None or not has_module(root):
            continue
        try:
            exec(compile(line, "<prelude>", "exec"), NS)
        except Exception:
            continue
        for a in node.names:
            bound = a.asname or a.name.split(".")[0]
            if bound not in names:
                names.append(bound)
    sync_output(pumps)
    emit("prelude", id=req_id, names=names)
    with state.lock:
        state.id = None


def reader(src, requests):
    # Requests come from the original stdin on their own thread; "interrupt" is handled right here.
    for line in src:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            continue
        if not isinstance(req, dict):
            continue
        if req.get("op") == "interrupt":
            if state.in_user:
                os.kill(os.getpid(), signal.SIGINT)
            continue
        requests.put(req)
    requests.put(None)


def main():
    src = os.fdopen(os.dup(0), "r", encoding="utf-8", errors="replace")
    devnull = os.open(os.devnull, os.O_RDONLY)
    os.dup2(devnull, 0)
    os.close(devnull)
    sys.stdin = io.StringIO("")
    sys.path[0] = os.getcwd()
    os.environ.setdefault("MPLBACKEND", "Agg")
    signal.signal(signal.SIGINT, on_sigint)
    pumps = start_capture()
    requests = queue.Queue()
    threading.Thread(target=reader, args=(src, requests), daemon=True).start()
    emit("ready", python=sys.version.split()[0])
    while True:
        try:
            req = requests.get()
        except KeyboardInterrupt:
            continue
        if req is None:
            break
        op = req.get("op")
        req_id = req.get("id")
        try:
            if op == "exec":
                do_exec(pumps, req_id, str(req.get("code", "")))
            elif op == "missing":
                do_missing(req_id, str(req.get("code", "")))
            elif op == "invalidate":
                importlib.invalidate_caches()
                emit("ok", id=req_id)
            elif op == "prelude":
                do_prelude(pumps, req_id)
            elif op == "ping":
                emit("pong", id=req_id, python=sys.version.split()[0])
        except KeyboardInterrupt:
            continue
        except Exception as exc:
            # Anything unexpected answers that op instead of ending the session.
            reply_failed(op, req_id, exc)


def reply_failed(op, req_id, exc):
    with state.lock:
        state.id = None
    message = "%s: %s" % (type(exc).__name__, str(exc)[:500])
    if op == "exec":
        emit("error", id=req_id, ename=type(exc).__name__[:200], evalue=str(exc)[:MAX_VALUE], traceback="")
        emit("done", id=req_id, status="error")
    elif op == "missing":
        emit("missing", id=req_id, modules=[], error=message)
    elif op == "invalidate":
        emit("ok", id=req_id, error=message)
    elif op == "prelude":
        emit("prelude", id=req_id, names=[], error=message)
    elif op == "ping":
        emit("pong", id=req_id, python=sys.version.split()[0], error=message)


if __name__ == "__main__":
    main()
# lerna-runner-end v2
`;
