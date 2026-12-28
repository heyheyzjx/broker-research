"""策略技巧库·路由：方法论中心策略卡（strategy_cards 表，seed_strategies 播种）。
列表只返回 enabled=1 按 sort_order 排序的摘要；详情返回完整卡；PUT 编辑自动标记 manual_edited=1。
"""
from fastapi import APIRouter, Body, HTTPException

from app.deps import SessionLocal
from app.models import StrategyCard

router = APIRouter()

# PUT 可选更新字段（key 不可改，作为稳定标识）
EDITABLE_FIELDS = ("name", "summary", "logic", "usage", "indicator_keys",
                   "rules", "category", "source", "sort_order", "enabled")
LIST_FIELDS = ("indicator_keys", "rules")          # 必须是 list
INT_FIELDS = ("sort_order", "enabled")             # 必须是 int


@router.get("/strategies")
def strategies_list():
    """策略卡列表（enabled=1，按 sort_order 升序）+ 分类清单"""
    db = SessionLocal()
    try:
        rows = db.query(StrategyCard).filter(StrategyCard.enabled == 1)\
            .order_by(StrategyCard.sort_order, StrategyCard.id).all()
        categories = []
        for r in rows:
            if r.category and r.category not in categories:
                categories.append(r.category)
        return {
            "items": [r.to_dict(full=False) for r in rows],
            "categories": categories,
        }
    finally:
        db.close()


@router.get("/strategies/trigger-seed")
def strategies_trigger_seed():
    """手动触发策略卡种子（幂等：新增缺失卡、刷新未人工编辑的卡、跳过 manual_edited=1）"""
    from app.deps import engine
    from app.models import Base
    from app.seed_strategies import seed
    Base.metadata.create_all(bind=engine)   # 兜底：api 进程先于 celery 触发时确保表已建
    db = SessionLocal()
    try:
        result = seed(db)
        return {"status": "已触发", **result}
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"种子执行失败: {str(e)[:200]}")
    finally:
        db.close()


@router.get("/strategies/{card_id}")
def strategies_detail(card_id: int):
    """完整策略卡（含 logic/usage/rules，enabled=0 的也可取，供编辑页使用）"""
    db = SessionLocal()
    try:
        row = db.get(StrategyCard, card_id)
        if not row:
            raise HTTPException(status_code=404, detail=f"策略卡 {card_id} 不存在")
        return row.to_dict()
    finally:
        db.close()


@router.put("/strategies/{card_id}")
def strategies_update(card_id: int, payload: dict = Body(...)):
    """编辑策略卡：name/summary/logic/usage/indicator_keys/rules/category/source/
    sort_order/enabled 可选更新；保存即标记 manual_edited=1（种子不再覆盖）。"""
    db = SessionLocal()
    try:
        row = db.get(StrategyCard, card_id)
        if not row:
            raise HTTPException(status_code=404, detail=f"策略卡 {card_id} 不存在")
        for f in EDITABLE_FIELDS:
            if f not in payload:
                continue
            v = payload[f]
            if f in LIST_FIELDS and not (v is None or isinstance(v, list)):
                raise HTTPException(status_code=400, detail=f"{f} 必须是数组")
            if f in INT_FIELDS and not isinstance(v, int):
                raise HTTPException(status_code=400, detail=f"{f} 必须是整数")
            setattr(row, f, v)
        row.manual_edited = 1
        db.commit()
        db.refresh(row)
        return row.to_dict()
    finally:
        db.close()
