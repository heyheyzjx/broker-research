"""Validate a precomputed summary, without any credential, host or live query."""

import json
import re

CONTAINERS = ("frontend", "backend", "db", "cache", "collector")

TABLES = ("users", "roles", "user_roles", "menus", "role_menus", "app_versions",
          "app_features", "app_feature_states", "info_items", "app_observations")

STATES = ("running", "exited", "restarting", "created", "paused", "dead", "removing", "unknown")

HEALTH = ("healthy", "unhealthy", "starting", "none", "unknown")

STORES = ("app_store", "appgallery")

FEATURE_REASONS = ("鉴权", "限流或额度", "超时", "连接", "上游异常", "输出格式或不完整",
                   "内部错误", "其他 HTTP", "未记录", "未识别")

GATEWAYS = {"online":"探测通过", "offline":"连不上", "unlisted":"模型未列出", "config":"缺配置",
            "auth":"认证失败", "http":"响应异常", "stale":"无近期探测"}

RELEASE_PROBLEMS = {
    "load": "资源不足或已有任务", "config": "运行配置差异", "backup": "备份核验",
    "archive": "数据库或归档核验", "collector": "采集服务", "site": "主站服务或功能验收",
    "image": "镜像构建或校验", "revision": "版本或源码不一致", "report": "巡检自检",
    "interrupted": "任务被中断", "other": "需核对发布日志",
}

RELEASE_MARK = r"v(?:229|230|231)0-[a-zA-Z0-9]{8}|none"

RELEASE_STATES = ("migration","collector","failed_migration","starting","baseline","prepare","backup","constraints","switch","acceptance",
                  "accepted","rollback","restored","rollback_failed","unavailable",
                  "failed_baseline","failed_prepare","failed_backup","failed_constraints","failed_switch")


def feature_summary(diag, number, match):
    lines = ["", "### 交易终端 · Apple 抽取"]
    state, directory, *problems = diag["release"]
    if state not in RELEASE_STATES:
        raise ValueError()
    token = match(directory, RELEASE_MARK)
    label = {"v2310": "V2.31", "v2300": "V2.30", "v2290": "V2.29"}.get(token.split("-")[0], "主站")
    lines.append("%s 最近发布步骤 %s · 备份目录标记 %s" % (label, state, token))
    if problems:
        if len(problems) != 1 or problems[0] not in RELEASE_PROBLEMS:
            raise ValueError()
        lines.append("上次发布异常类别 · " + RELEASE_PROBLEMS[problems[0]])
    if "archive" in diag:
        if diag["archive"] == [""]:
            lines.append("版本归档统计未读到")
        else:
            current, legacy, updated, removed, triggers = map(number, diag["archive"])
            lines.append("版本归档 · 当前 %s · 历史说明 %s · 变更前 %s · 移除前 %s · 已启用触发器 %s/2" %
                         (current, legacy, updated, removed, triggers))
    if diag["features"] == [""]:
        lines.append("抽取错误统计未读到")
    else:
        # V2.29 的旧报告不带明细。新报告只接收三位状态码和汇总数量。
        fields = diag["features"]
        detailed = len(fields) == len(FEATURE_REASONS) + 6
        failed, notes, overlap, *causes, pending, processing = map(number, fields[:-1] if detailed else fields)
        if len(causes) != len(FEATURE_REASONS) or sum(map(int,causes)) != int(failed):
            raise ValueError()
        lines += ["失败 %s · 有说明 %s · 同 ID 同版同说明另有已完成标识 %s · 待处理 %s · 处理中 %s" %
                  (failed,notes,overlap,pending,processing)]
        if int(failed):
            lines.append(" · ".join("%s %s" % (label,count) for label,count in zip(FEATURE_REASONS,causes) if int(count)))
        if detailed:
            counts = {}
            if fields[-1] != "none":
                for pair in fields[-1].split(","):
                    code, count = match(pair, r"[345][0-9]{2}=[1-9][0-9]{0,14}").split("=")
                    if code in counts:
                        raise ValueError()
                    counts[code] = int(count)
            if sum(counts.values()) != int(causes[FEATURE_REASONS.index("其他 HTTP")]):
                raise ValueError()
            if counts:
                lines.append("HTTP 明细 " + " · ".join("%s × %d" % pair for pair in sorted(counts.items())))
    if diag["recovery"] == [""]:
        lines.append("抽取调度状态未读到")
    else:
        mode, gw, used, pause, busy, attempts, completed, errors = diag["recovery"]
        if mode not in ("legacy","unified","app") or gw not in GATEWAYS:
            raise ValueError()
        mode = "APP 独立" if mode == "app" else mode
        lines += ["主站配置 %s · 网关%s · 今日已记账 %s · 退避剩余 %s 秒 · 任务锁 %s" %
                  (mode,GATEWAYS[gw],number(used),number(pause),match(busy,"0|1")),
                  "上批尝试 %s · 完成 %s · 失败 %s" % (number(attempts),number(completed),number(errors))]
    return lines

ATTEMPTS = {"received":"收到返回", "pending":"等待中", "unknown":"结果未知", "rate_limit":"限流",
            "auth":"鉴权", "gateway":"上游异常", "timeout":"超时", "network":"网络",
            "length":"截断", "released":"已释放", "other":"其他", "none":"无记录"}

STOPS = {"off":"模型关闭", "budget":"预算", "busy":"请求占用", "outage":"服务不可用",
         "unknown":"结果未知", "refused":"拒绝", "unusable":"输出不可用", "other":"其他"}

EVENTS = {"INCOMPLETE":"扫描结束，仍有待处理项", "OK":"扫描完成", "PROGRESS":"扫描中",
          "PLAN":"已生成计划", "RESUME":"恢复执行", "WAIT":"等待重试", "DEFER":"回执暂缓",
          "BASELINE_STOP":"运行版本未通过核验","ENTRY_MISMATCH":"工具与提交不符","RELEASE_BUSY":"发布或历史任务占用锁",
          "unavailable":"未读到明确事件"}

EVENTS.update({"WAIT rate_limit":"限流后等待", "WAIT connect":"连接失败后等待",
               "WAIT gateway":"上游暂时异常，等待重试", "WAIT unknown":"连续请求结果未知，等待重试"})

EVENTS.update({"STOP " + key:"停止 · " + value for key,value in STOPS.items()})


def parse_event(tail):
    for line in reversed(tail.decode("utf-8", "replace").splitlines()):
        if not line.startswith("HISTORY_"):
            continue
        parts = line[8:].split()
        if not parts:
            continue
        key = " ".join(parts[:2]) if parts[0] == "STOP" else parts[0]
        if key == "WAIT":
            try:
                detail = json.loads(line.split(None, 1)[1])
                reason = detail.get("reason") or ("rate_limit" if detail.get("http") == 429 else "")
                if isinstance(reason,str) and "WAIT " + reason in EVENTS:
                    return "WAIT " + reason
            except (AttributeError, IndexError, RecursionError, ValueError):
                pass
        if key in EVENTS:
            return key
    return "unavailable"


def summary(data):
    # Only return known fields with validated values.
    def match(value, regex):
        if not isinstance(value, str) or not re.fullmatch(regex, value):
            raise ValueError()
        return value

    def number(value):
        return match(str(value), r"[0-9]{1,15}")

    timestamp = r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}"
    healthy = data["health"] is True
    lines = ["### 主站只读巡检 · " + match(data["utc"], timestamp) + " UTC",
             "健康接口 " + ("正常" if healthy else "异常"),
             "磁盘检出提交（不代表容器运行版本） " + match(data["checkout"], r"unknown|[a-f0-9]{40}"),
             "可用内存 %s MiB · 已用交换区 %s MiB · 根分区剩余 %s MiB" %
             tuple(number(data[k]) for k in ("available_mib","swap_used_mib","disk_free_mib")),
             "", "|容器|状态|健康检查|累计重启|","|---|---|---|---|"]
    for name in CONTAINERS:
        state, check, restarts = data["containers"][name]
        if state not in STATES or check not in HEALTH:
            raise ValueError()
        healthy &= state == "running" and check in ("healthy","none")
        lines.append("|%s|%s|%s|%s|" % (name,state,check,number(restarts)))
    tables = data["tables"]
    if not isinstance(tables, list):
        tables = []
    missing = [name for name in TABLES[:-1] if name not in tables]
    admins = data["active_admins"]
    lines += ["", "缺少或无法核实的基线表 " + (", ".join(missing) or "无"),
              "个人记录表 " + ("存在" if TABLES[-1] in tables else "未确认存在"),
              "可用管理员数 " + ("未知" if admins is None else number(admins)), "",
              "|商店|版本|APP|抽取失败|缺说明|最近观察 UTC|", "|---|---|---|---|---|---|"]
    healthy &= not missing and bool(admins) and "app_store" in data["stores"]
    for name in STORES:
        if name not in data["stores"]:
            lines.append("|%s|无记录或未读到|—|—|—|—|" % name)
            continue
        count, apps, failed, blank, at = data["stores"][name]
        lines.append("|%s|%s|%s|%s|%s|%s|" % (name,number(count),number(apps),number(failed),
                                             number(blank),match(at,timestamp) if at else "未知"))
    if "diagnostics" not in data:
        lines += ["", "服务器仍使用基础巡检，暂无历史重评与重复版本统计。"]
        return "\n".join(lines), healthy
    diag = data["diagnostics"]
    worker = diag["worker"]
    if worker not in STATES + ("absent",) or diag["event"] not in EVENTS:
        raise ValueError()
    lines += ["", "### 历史重评 · 北京时间", "独立容器 %s · 最近日志事件 %s" % (worker, EVENTS[diag["event"]])]
    time_cn = timestamp + r":[0-9]{2}"
    if diag["history"] == [""]:
        lines.append("历史文章统计未读到")
    else:
        history = diag["history"]
        total, protected, done, pending, grouping, empty, excerpt, body, wx, waiting, recent, last = history[:12]
        denominator = int(number(done)) + int(number(pending))
        percent = "%.2f%%" % (100 * int(done) / denominator) if denominator else "—"
        lines += ["范围 %s 篇 · 保护 %s · 已完成 %s · 待处理 %s · 待归组 %s" %
                  tuple(map(number, [total, protected, done, pending, grouping])) + " · 完成率 " + percent,
                  "待处理材料 · 无正文、摘要及帖子 %s · 仅摘要 %s · 有正文 %s · 公众号缺正文 %s（其中待正文状态 %s）" %
                  tuple(map(number, [empty, excerpt, body, wx, waiting])),
                  "近 15 分钟重评写入 %s 篇 · 最后写入 %s" % (number(recent), match(last, time_cn) if last else "无")]
        if len(history) > 12:
            # Counts from the same statement. Missing material includes excerpt-only items.
            (sources, web, sites, unconfirmed, html, past, feeds, candidates, active,
             focus, listed, rss, other) = (int(number(x)) for x in history[12:])
            missing = int(pending) - int(body)
            if (web + int(wx) + rss + other != missing or sources > missing or sites > web
                    or max(unconfirmed, html, past) > web or feeds > int(wx) or candidates > int(waiting)
                    or active > min(feeds,candidates) or focus > candidates or candidates + listed > int(wx)):
                raise ValueError()
            lines += ["缺正文 %d 篇 · %d 个来源 · 网页列表 %d · 公众号 %s · 其他 RSS %d · 其他 %d" %
                      (missing,sources,web,wx,rss,other),
                      "网页列表 %d 个来源 · 状态未确认 %d · 有 HTML %d · 旧修订有文字 %d" %
                      (sites,unconfirmed,html,past),
                      "公众号 %d 个来源 · 已入池或已选 %d · 订阅核对候选 %d 篇（%d 个来源，含两融或 APP 标题 %d 篇）" %
                      (feeds,listed,candidates,active,focus)]
    if diag["attempt"] == [""]:
        lines.append("重评请求统计未读到")
    else:
        when, code = diag["attempt"]
        if code not in ATTEMPTS:
            raise ValueError()
        lines.append("最近一次重评请求 %s · %s" % (match(when, time_cn) if when else "—", ATTEMPTS[code]))
    if diag["apple"] == [""]:
        lines.append("Apple 版本重复统计未读到")
    else:
        apps, versions, extra, unclear = diag["apple"]
        lines += ["", "### Apple 原始台账 · 同商店 ID 同版本跨标识",
                  "涉及 %s 款 · 重复版本组 %s · 组内多余记录 %s · 标识或版本无法核实 %s" %
                  tuple(map(number, [apps, versions, extra, unclear]))]
    if "features" in diag:
        lines.extend(feature_summary(diag,number,match))
        if diag["release"][0] in ("acceptance", "accepted") and diag["release"][1].startswith(("v2300-", "v2310-")):
            healthy &= len(diag.get("archive", [])) == 5 and diag["archive"][-1] == "2"
    return "\n".join(lines), healthy
