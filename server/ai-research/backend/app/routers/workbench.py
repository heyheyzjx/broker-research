"""投资信号工作台路由（2026-11 券商研究改建重写）。

旧 index 页的 /day/brief、/day/summary、/us/overnight、/impact/today 等端点已全部下线
（/day/summary、/us/overnight 原在已归档的 routers/entity.py；旧 /day/brief 聚合随之删除）。
现只保留一个端点：GET /invest/brief（规则化聚合，零 LLM，空库容错始终 200）。
"""
from fastapi import APIRouter

from app.deps import SessionLocal

router = APIRouter()


@router.get("/invest/brief")
def invest_brief_route():
    """投资信号工作台每日摘要：市场状态条 / 最近信号变动 / 行业轮动快照。
    任何一块无数据时对应块为空数组或占位值，接口始终 200。"""
    from app.workbench import invest_brief
    db = SessionLocal()
    try:
        return invest_brief(db)
    finally:
        db.close()
