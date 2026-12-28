"""管理后台的历史重评统计。只接收固定口径的计数，拒绝旧采集端的普通信源响应。"""
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator


Count = Annotated[int, Field(strict=True, ge=0, le=9007199254740991)]


class SourceGap(BaseModel):
    model_config = ConfigDict(extra="forbid")
    slot: Count
    name: str = Field(min_length=1, max_length=80, pattern=r"^[\p{L}\p{N} ·（）()【】_.、-]+$")
    kind: Literal["wechat", "rss", "web", "other"]
    route: Literal["listed", "busy", "paused", "analysis", "html", "feed", "document", "page", "review"]
    count: Count
    focus: Count
    title: Count
    excerpt: Count
    material: Count

    @model_validator(mode="after")
    def validate_slice(self):
        if (not self.slot or not self.count or self.focus > self.count or
                self.title + self.excerpt + self.material != self.count):
            raise ValueError("信源统计不一致")
        return self


class HistoryCoverage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    report: Literal["history-d-v1"]
    cutoff: Literal["2026-12-23T00:00:00.000Z"]
    observed: AwareDatetime
    total: Count
    protected: Count
    done: Count
    pending: Count
    pool: Count
    picked: Count
    grouping: Count
    recent: Count
    lastWrite: AwareDatetime | None
    lastCall: AwareDatetime | None
    reason: Literal["none", "received", "pending", "unknown", "limit", "gateway", "auth", "network",
                    "length", "timeout", "released", "other"]
    calls: Count
    tokens: Count
    metered: Count
    gaps: list[SourceGap]

    @model_validator(mode="after")
    def validate_totals(self):
        if (self.done + self.pending + self.protected != self.total or
                self.pool > self.done or self.grouping > self.pool or self.picked > self.done or
                self.metered > self.calls or (self.calls == 0) != (self.lastCall is None) or
                (self.calls == 0) != (self.reason == "none") or
                sum(r.count for r in self.gaps) != self.pending or
                len({(r.slot, r.kind, r.route) for r in self.gaps}) != len(self.gaps)):
            raise ValueError("重评统计不一致")
        return self
