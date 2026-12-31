"""Private, content-addressed inbox for administrator-supplied public materials."""
from datetime import datetime
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
import unicodedata
import zipfile
import zlib

from sqlalchemy.exc import IntegrityError

from app import margin_contracts
from app.deps import SessionLocal
from app.models import ContractIntake

LIMIT = 24 * 1024**2
FORMATS = {"pdf", "doc", "docx", "xls", "xlsx"}
TYPES = ("contract", "comparison", "supplement", "notice", "other")
READER = Path(__file__).with_name("contract_reader.py")


def issuers():
    doc = json.loads(margin_contracts.INDEX.read_bytes())
    approved, _ = margin_contracts.qualifications(doc["registry"], datetime.now(margin_contracts.CN).date().isoformat())
    return sorted(approved), {r["digest"] for r in doc["records"]}


def identify(name, sample, firms):
    raw = unicodedata.normalize("NFKC", name + "\n" + sample[:600])
    text = re.sub(r"\s+", "", raw)
    # Conflicting names require review, including parent and subsidiary names.
    matches = set()
    for legal in firms:
        full = unicodedata.normalize("NFKC", legal)
        short = re.sub(r"(?:股份)?有限(?:责任)?公司$", "", full)
        if full in text or (len(short) >= 4 and re.search(
                re.escape(short) + r"(?!交易所|交易中心|交易规则|业协会|报)", text)):
            matches.add(legal)
    legal = matches.pop() if len(matches) == 1 else ""
    title = re.split("甲方[:：]|乙方[:：]|合同签署页", text[:145], maxsplit=1)[0]
    if re.search("对照|修订说明|变更说明|条款变更通知书|修订前.{0,24}修订后|修订.{0,13}修订融资融券合同", text):
        kind = "comparison"
    elif re.search("公告|通知(?!地址|方式|送达)|公示", title):
        kind = "notice"
    elif "补充协议" in title:
        kind = "supplement"
    elif re.search("(?:两融|融资融券).{0,12}合同", title):
        kind = "contract"
    else:
        kind = "other"
    # A comparison can cite two editions even when only the older one is named.
    versions = set()
    if kind in ("contract", "supplement"):
        for line in raw.splitlines():
            versions.update(re.findall(
                r"(?<![0-9A-Za-z.-])(?:[Vv]?\d{1,6}(?:[.\-]\d{1,3}){0,2}[A-Z]?|"
                r"20\d{2}年\d{1,2}月(?:修订)?|[A-Z]{1,3})版", re.sub(r"\s+", "", line)))
        versions.update(re.findall(r"合同版本[:：]([A-Z0-9.-]{2,20})", text))
    return legal, kind, versions.pop() if len(versions) == 1 else ""


def analyze(ext, data):
    header = data[:8]
    if ext == "pdf":
        valid = header.startswith(b"%PDF-")
    else:
        valid = header.startswith(b"PK\x03\x04") or (ext in {"doc", "xls"} and
                header == bytes.fromhex("d0cf11e0a1b11ae1"))
    if not valid:
        raise ValueError()
    result = subprocess.run([sys.executable, "-I", "-B", str(READER), ext],
                            input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            timeout=9, cwd="/", env={"LANG": "C.UTF-8"})
    if result.returncode:
        raise ValueError()
    return json.loads(result.stdout)


def store(name, data, uid, firms, published):
    ext = name.rpartition(".")[2].lower()
    if ext not in FORMATS or not 0 < len(data) <= LIMIT or len(name) > 200:
        return "格式、长度或文件大小不符合要求"
    digest = sha256(data).hexdigest()
    if digest in published:
        return "正式目录已收录"
    with SessionLocal() as db:
        if db.query(ContractIntake.digest).filter_by(digest=digest).first():
            return "已导入，跳过"
    analysis = analyze(ext, data)
    legal, kind, version = identify(name, analysis["sample"], firms)
    with SessionLocal() as db:
        db.add(ContractIntake(digest=digest, original=data, uploader=uid, media=analysis["media"],
                              analysis=analysis, count=len(analysis["clauses"]), name=name,
                              legal=legal, kind=kind, version=version))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            if db.query(ContractIntake.digest).filter_by(digest=digest).first():
                return "已导入，跳过"
            raise
    return "待复核" if analysis["characters"] else "仅存原件，待人工复核"


def validate_name(name):
    return (bool(name) and not re.search(r"(^/|\\|:|[\x00-\x1f\x7f]|[\u202a-\u202e\u2066-\u2069])", name)
            and not set(name.split("/")).intersection({"", ".", ".."}))


def import_files(name, data, uid):
    firms, published = issuers()
    results = []
    deadline = time.monotonic() + 40

    def handle(path, read):
        label = path.rsplit("/", 1)[-1]
        try:
            if not validate_name(path):
                status = "路径无效"
            elif time.monotonic() > deadline:
                status = "本批超时，请单独重试"
            else:
                status = store(label, read(), uid, firms, published)
        except (ValueError, subprocess.TimeoutExpired, zipfile.BadZipFile, EOFError, zlib.error, NotImplementedError):
            status = "无法读取，请检查文件格式、加密或损坏情况"
        results.append({"name": label[:200], "status": status})

    if name.lower().endswith(".zip"):
        with zipfile.ZipFile(BytesIO(data), metadata_encoding="gb18030") as archive:
            files = [f for f in archive.infolist() if not f.is_dir()]
            if (not 1 <= len(files) <= 24 or sum(f.file_size for f in files) > 48 * 1024**2
                    or any(f.file_size > LIMIT or f.flag_bits & 1 or stat.S_ISLNK(f.external_attr >> 16)
                           or f.filename.lower().endswith(".zip") or not validate_name(f.orig_filename)
                           or f.compress_type not in (zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED)
                           for f in files)):
                raise ValueError()
            for entry in files:
                handle(entry.filename, lambda: archive.read(entry))
    else:
        handle(name, lambda: data)
    return results
