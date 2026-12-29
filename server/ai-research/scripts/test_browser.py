"""Run the UI suite in a temporary copy with synthetic data and no external services."""
from pathlib import Path
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from urllib.request import build_opener, ProxyHandler

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from run_tests import test_profile as product_samples  # noqa: E402


def annotate(test, output):
    """Surface the failing test line even when the full build log is unavailable."""
    if os.getenv("GITHUB_ACTIONS") != "true" or not re.fullmatch(r"[a-z0-9_]+_smoke\.py", test.name):
        return
    frames = re.findall(rb'File "' + re.escape(os.fsencode(test)) + rb'", line ([0-9]+)', output)
    line = int(frames[-1]) if frames else 1
    print(f"::error file=server/ai-research/frontend/tests/{test.name},line={line}::"
          f"Browser regression in {test.name} on line {line}", flush=True)


def run():
    with tempfile.TemporaryDirectory(prefix="research-ui-") as tmp:
        stage = Path(tmp)
        for name in ("frontend", "backend/app", "scripts"):
            shutil.copytree(ROOT / name, stage / name, ignore=shutil.ignore_patterns("__pycache__", ".env*"))
        for name, obj in product_samples().items():
            path = stage / "backend/app/data" / (name + ".json")
            if path.parent != stage / "backend/app/data" or not path.is_file():
                raise ValueError("unexpected fixture")
            path.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")

        with socket.socket() as pick:
            pick.bind(("127.0.0.1", 0))
            port = str(pick.getsockname()[1])
        env = dict(os.environ, DEMO_PORT=port, JWT_SECRET=secrets.token_hex(32),
                   DATABASE_URL="sqlite:///:memory:", REDIS_URL="redis://127.0.0.1:1/0",
                   AIHOT_BROKER_ENABLED="false", PYTHONDONTWRITEBYTECODE="1")
        env.pop("PYTHONPATH", None)
        with tempfile.TemporaryFile() as server_log:
            server = subprocess.Popen([sys.executable, "scripts/preview.py"], env=env, cwd=stage,
                                      stdout=server_log, stderr=server_log)
            try:
                opener = build_opener(ProxyHandler({}))
                for _ in range(200):
                    if server.poll() is not None:
                        server_log.seek(0)
                        raise RuntimeError(server_log.read().decode(errors="replace")[-1600:])
                    try:
                        with opener.open(f"http://127.0.0.1:{port}/broker-research.html", timeout=1) as res:
                            if b"data-preview" in res.read():
                                break
                    except OSError:
                        pass
                    time.sleep(0.1)
                else:
                    raise RuntimeError("Preview failed to start")
                errors = []
                for test in sorted((stage / "frontend/tests").glob("*_smoke.py")):
                    print("Running", test.name, flush=True)
                    result = subprocess.run([sys.executable, str(test)], env=env, cwd=stage,
                                            stderr=subprocess.PIPE, timeout=180)
                    if result.stderr:
                        sys.stderr.buffer.write(result.stderr)
                    if result.returncode:
                        annotate(test, result.stderr)
                        errors.append(test.name)
                if errors:
                    sys.exit("Failed UI tests " + ", ".join(errors))
            finally:
                if server.poll() is None:
                    server.terminate()
                    try:
                        server.wait(timeout=6)
                    except subprocess.TimeoutExpired:
                        server.kill()
                        server.wait()


if __name__ == "__main__":
    run()
