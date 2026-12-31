"""Only administrators can upload, inspect or confirm private working copies."""
from datetime import date
import threading
from urllib.parse import unquote
import zipfile
import zlib

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from app import contract_intake as intake
from app.deps import SessionLocal, require_admin
from app.models import ContractIntake as Item


def guard(request: Request, response: Response):
    require_admin(request)
    if request.method != "GET" and request.headers.get("x-contract-action") != "admin":
        raise HTTPException(403, "请从管理后台操作")
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(prefix="/admin/contract-imports", dependencies=[Depends(guard)])
busy = threading.Lock()
fields = (Item.digest, Item.name, Item.legal, Item.kind, Item.version, Item.effective, Item.note,
          Item.count, Item.created, Item.media, Item.reviewer, Item.revision)


@router.get("")
def inventory(page: int = Query(1, ge=1), pending: bool = False, legal: str = ""):
    with SessionLocal() as db:
        rows = db.query(*fields)
        if pending:
            rows = rows.filter(Item.reviewer.is_(None))
        if legal:
            rows = rows.filter_by(legal=legal)
        count = rows.count()
        items = rows.order_by(Item.created.desc(), Item.digest).limit(20).offset((page-1)*20)
        return dict(firms=intake.issuers()[0], total=count, items=[dict(x._mapping) for x in items])


@router.post("")
async def upload(request: Request):
    uid = require_admin(request)["id"]
    name = unquote(request.headers.get("x-file-name", ""))
    if not intake.validate_name(name) or "/" in name or len(name) > 200:
        raise HTTPException(400, "文件名无效")
    if not busy.acquire(blocking=False):
        raise HTTPException(409, "另一批正在导入，请稍后重试")
    try:
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > intake.LIMIT:
                raise HTTPException(413, "单次上传上限为 24 MiB")
            data.extend(chunk)
        return await run_in_threadpool(intake.import_files, name, data, uid)
    except (ValueError, zipfile.BadZipFile, zlib.error, EOFError):
        raise HTTPException(400, "请检查压缩包路径、格式、加密、数量和解压大小") from None
    finally:
        busy.release()


@router.get("/{digest}")
def inspect(digest: str):
    with SessionLocal() as db:
        row = db.query(*fields, Item.analysis).filter_by(digest=digest).first()
        if not row:
            raise HTTPException(404, "找不到材料")
        return dict(row._mapping)


@router.get("/{digest}/file")
def download(digest: str):
    with SessionLocal() as db:
        row = db.query(Item.original, Item.media).filter_by(digest=digest).first()
        if not row:
            raise HTTPException(404, "找不到材料")
        return Response(row.original, media_type="application/octet-stream", headers={
            "Content-Disposition": f'attachment; filename="{digest}.{row.media}"',
            "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
            "Content-Security-Policy": "sandbox"})


class Review(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    legal: str = Field(max_length=80)
    kind: str
    version: str = Field(max_length=80)
    effective: date | None
    note: str = Field(max_length=300)
    revision: int = Field(ge=1)


@router.put("/{digest}")
def confirm(digest: str, review: Review, request: Request):
    uid = require_admin(request)["id"]
    firms, published = intake.issuers()
    if "\x00" in review.note or "\x00" in review.version:
        raise HTTPException(400, "请移除版本或备注中的空字符")
    if review.legal not in firms or review.kind not in intake.TYPES or digest in published:
        raise HTTPException(400, "请核对资格名录、材料类别及正式目录")
    values = review.model_dump()
    values.update(reviewer=uid, revision=review.revision + 1)
    with SessionLocal() as db:
        changed = db.query(Item).filter_by(digest=digest, revision=review.revision).update(values)
        if not changed:
            raise HTTPException(409, "材料已变更，请刷新后复核")
        db.commit()
    return {"ok": True}
