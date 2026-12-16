import contextlib
import importlib.util
import json
import sqlite3
import sys
from pathlib import Path

# The host writes UTF-8 JSON bytes; Windows' default console code page may
# decode Chinese characters as backslashes and corrupt JSON escape sequences.
sys.stdin.reconfigure(encoding="utf-8", errors="strict")
protocol = sys.stdout
def send(kind, **fields):
    line = json.dumps(dict(type=kind, **fields), ensure_ascii=True, allow_nan=False)
    if len(line) > 1_000_000:
        raise ValueError("结果过大，请改用产物文件")
    protocol.write(line + "\n")
    protocol.flush()

class Context:
    def __init__(self, data):
        self.work_dir = Path(data["workDir"])
        self.db = sqlite3.connect(data["dbPath"], timeout=5) if data.get("dbPath") else None
    def log(self, message): send("log", message=str(message)[:3000])
    def progress(self, value): send("progress", value=value)

send("ready")
ctx = None
try:
    raw = sys.stdin.readline(1_048_577)
    if not raw or len(raw) > 1_048_576: raise ValueError("运行参数无效")
    data = json.loads(raw)
    entry = Path(data["entry"])
    sys.path.insert(0, str(entry.parent))
    sys.dont_write_bytecode = True
    ctx = Context(data)
    with contextlib.redirect_stdout(sys.stderr):
        spec = importlib.util.spec_from_file_location("cap_plugin", entry)
        plugin = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(plugin)
        result = plugin.run(data["input"], ctx)
    if not isinstance(result, dict): raise ValueError("业务脚本必须返回对象")
    if ctx.db is not None: ctx.db.commit()
    send("result", data=result)
except Exception as exc:
    if ctx and ctx.db is not None: ctx.db.rollback()
    send("error", message=str(exc)[:3000])
finally:
    if ctx and ctx.db is not None: ctx.db.close()
