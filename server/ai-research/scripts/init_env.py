"""Generate independent credentials for local Compose without printing them."""
from pathlib import Path
import os
import secrets
import sys


def initialize(directory: Path):
    keys = ("POSTGRES_PASSWORD", "JWT_SECRET", "ADMIN_PASSWORD")
    example = (directory / ".env.example").read_text(encoding="utf-8")
    fields = [line for line in example.splitlines() if line and not line.startswith("#")]
    if fields != [key + "=" for key in keys]:
        raise ValueError("Invalid demo configuration template")
    content = "".join(f"{key}={secrets.token_hex(32)}\n" for key in keys)
    fd = os.open(directory / ".env", os.O_CREAT | os.O_WRONLY | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="ascii") as stream:
        stream.write(content)


if __name__ == "__main__":
    if len(sys.argv) != 1:
        sys.exit("Usage: python3 scripts/init_env.py")
    try:
        initialize(Path.cwd())
    except FileExistsError:
        sys.exit("已有 .env，原文件保持不变。")
    print("已生成本机演示配置。首次登录请在 .env 中查看 ADMIN_PASSWORD 并妥善保管。")
