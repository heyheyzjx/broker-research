"""Read a research report; independently validate the settlement ledger using Decimal.
No browser, JavaScript engine, network calls or writes. Prices and balances are in yuan.
Signal selection is an input. Use lab.mjs verify as well to validate signal logic.
"""

import argparse
import json
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP, ROUND_FLOOR
from pathlib import Path

CENT = Decimal("0.01")
ZERO = Decimal(0)


def money(value):
    return Decimal(value).quantize(CENT, rounding=ROUND_HALF_UP)


def same(where, actual, expected):
    # Always enforce these checks, even with python -O.
    if actual != expected:
        raise ValueError(f"{where} differs from independent reconstruction")


def fields(where, record, **kwargs):
    for name, expected in kwargs.items():
        if name not in record:
            raise ValueError(f"{where} lacks {name}")
        same(f"{where} {name}", record[name], expected)


def timeline(data, result, instrument, clock):
    """Generate one day's first executable opening print and latest visible closing mark."""
    dates = [d for d in data["calendar"] if instrument["start"] <= d <= instrument["end"]]
    bars = sorted(
        (b for b in data["bars"] if b["code"] == result["code"]),
        key=lambda b: (b["available_at"], b["date"], b["revision"]),
        reverse=True,
    )
    known = {}
    latest = None
    for date in dates:
        if date > result["to"]:
            return
        cutoff = date + "T" + clock + ":00.000+08:00"
        opening = None
        while bars and bars[-1]["available_at"] <= cutoff:
            x = bars.pop()
            if not x["date"] <= date or not x["published_at"] <= x["available_at"]:
                raise ValueError(f"{date} invalid quote chronology")
            if x["date"] == date and opening is None:
                opening = x
            known[x["date"]] = x
            if latest is None or latest < x["date"]:
                latest = x["date"]
        if date >= result["from"]:
            yield date, opening, known.get(date), None if latest is None else known[latest]["close"]


def fee(value, settings):
    return max(Decimal(settings["minimum"]), money(value * Decimal(settings["feeBps"]) / 10000))


def fill(order, bar, tick, cfg, cash):
    if bar is None:
        return "unavailable", {}
    if bar["status"] == "suspended":
        return "suspended", {}
    buy = order["side"] == "buy"
    up, down = bar["upper"], bar["lower"]
    origin = Decimal(bar["open"])
    if buy and (bar["status"] == "up_locked" or (up is not None and origin >= up)):
        return "up_locked", {}
    if not buy and (bar["status"] == "down_locked" or (down is not None and origin <= down)):
        return "down_locked", {}
    price = origin + (1 if buy else -1) * cfg["slipTicks"] * tick
    if price <= 0 or (up is not None and price > up) or (down is not None and price < down):
        return "price_band", {}
    if buy and price > order["limit"]:
        return "limit", {}
    gross = money(price * order["qty"])
    cost = fee(gross, cfg)
    if buy and gross + cost > cash:
        return "cash", {}
    if not buy and gross <= cost:
        return "small", {}
    return "filled", dict(
        price=price, gross=gross, fee=cost, slip=abs(money(origin * order["qty"]) - gross)
    )


def account(data, result, benchmark):
    book = result["benchmark"] if benchmark else result
    cfg = result["request"]["settings"]
    item = next(s for s in data["instruments"] if s["code"] == result["code"])
    tick, lot = Decimal(item["tick"]), item["lot"]
    candles = list(timeline(data, result, item, cfg["clock"]))
    same("calendar", [d["date"] for d in book["days"]], [d[0] for d in candles])
    register = {d["record_date"]: d for d in data["dividends"] if d["code"] == item["code"]}
    payments = defaultdict(list)
    ex = {}
    events = []
    capital = cash = Decimal(cfg["capital"])
    realized = dividends = slips = fees = turnover = receivable = position_cost = income_held = ZERO
    shares = closed = sent = fills = 0
    entry = waiting = None
    for i, (date, opening, bar, mark) in enumerate(candles):
        day = book["days"][i]
        for field, source in [
            ("close", bar["close"] if bar else None),
            ("status", bar["status"] if bar else "unavailable"),
            ("mark", mark),
        ]:
            same(date + " " + field, day[field], source)
        # A payment falling between sessions is available at the following open.
        paid = income = ZERO
        for when in sorted(d for d in payments if d < date):
            for event in payments.pop(when):
                paid += event["amount"]
                events.append(dict(event, type="pay", date=date))
        cash += paid
        receivable -= paid
        if date in ex:
            event = ex[date]
            same(date + " register position", shares, event["qty"])
            events.append(dict(event, type="ex", date=date))
            income = event["amount"]
            income_held += income
            dividends += income
            receivable += income
            payments[event["pay_date"]].append(event)
        same(date + " execution", day["execution"], waiting["id"] if waiting else None)
        if waiting:
            buy = waiting["side"] == "buy"
            status, charges = fill(waiting, opening, tick, cfg, cash)
            fields(
                date,
                waiting,
                execution=date,
                open=opening["open"] if opening else None,
                status=status,
                **charges,
            )
            if status == "filled":
                fees += charges["fee"]
                slips += charges["slip"]
                turnover += charges["gross"]
                fills += 1
                if buy:
                    same(date + " empty", shares, 0)
                    shares = waiting["qty"]
                    position_cost = charges["gross"] + charges["fee"]
                    cash -= position_cost
                    entry = (i, date, waiting)
                else:
                    if not entry or i <= entry[0] or benchmark:
                        raise ValueError(date + " invalid T+1 sell")
                    proceeds = charges["gross"] - charges["fee"]
                    cash += proceeds
                    pnl = proceeds + income_held - position_cost
                    realized += pnl
                    prev = entry[2]
                    fields(
                        date,
                        book["trades"][closed],
                        id=closed + 1,
                        signal=prev["signal"],
                        entry=entry[1],
                        exitSignal=waiting["initial"],
                        exit=date,
                        buyOrder=prev["id"],
                        sellOrder=waiting["id"],
                        qty=shares,
                        days=i - entry[0],
                        paid=position_cost,
                        received=proceeds,
                        dividends=income_held,
                        pnl=pnl,
                        buy=prev["price"],
                        sell=charges["price"],
                        commission=prev["fee"] + charges["fee"],
                        slippage=prev["slip"] + charges["slip"],
                    )
                    entry = None
                    shares = 0
                    position_cost = income_held = ZERO
                    closed += 1
            waiting = None
        for event in payments.pop(date, []):
            cash += event["amount"]
            paid += event["amount"]
            receivable -= event["amount"]
            events.append(dict(event, type="pay", date=date))
        if date in register and shares:
            d = register[date]
            entitlement = {k: d[k] for k in ("id", "record_date", "ex_date", "pay_date")}
            entitlement.update(qty=shares, perShare=d["cash"], amount=money(Decimal(d["cash"]) * shares))
            ex[d["ex_date"]] = entitlement
            events.append(dict(entitlement, type="record", date=date))
        market = money(Decimal(mark) * shares) if shares else ZERO
        equity = market + receivable + cash
        floating = market + income_held - position_cost
        same(date + " equity identity", equity, capital + floating + realized)
        if cash < 0 or receivable < 0:
            raise ValueError(date + " negative balance")
        fields(
            date,
            day,
            cash=cash,
            qty=shares,
            market=market,
            dividends=dividends,
            income=income,
            paid=paid,
            receivable=receivable,
            realized=realized,
            floating=floating,
            fees=fees,
            slippage=slips,
            equity=equity,
            closed=closed,
            turnover=turnover,
            entry=entry[1] if entry else None,
            age=i - entry[0] + 1 if entry else 0,
            entryCost=position_cost,
        )
        if benchmark:
            same(date + " benchmark", result["days"][i]["benchmark"], equity)
        if day["order"] is not None:
            order = book["orders"][sent]
            sent += 1
            same(date + " order", day["order"], sent)
            fields(date, order, id=sent, signal=date, side="sell" if shares else "buy")
            if shares:
                fields(date, order, qty=shares, limit=None)
            else:
                if bar is None or bar["status"] == "suspended":
                    raise ValueError(date + " ineligible order")
                budget = min(
                    cash,
                    (equity * Decimal(100 if benchmark else cfg["allocation"]) / 100).quantize(
                        CENT, rounding=ROUND_FLOOR
                    ),
                )
                limit = ((Decimal(bar["close"]) * (100 + Decimal(cfg["limitPct"])) / 100) // tick) * tick
                fields(date, order, budget=budget, limit=limit)
                qty = order["qty"]

                def cost(n):
                    gross = money(limit * n)
                    return gross + fee(gross, cfg) if n else ZERO

                if qty < 0 or qty % lot or cost(qty) > budget or cost(qty + lot) <= budget:
                    raise ValueError(date + " all-in budget or lot size invalid")
            if order["qty"]:
                waiting = order
            else:
                fields(date, order, execution=None, status="small")
    if waiting:
        fields("pending", waiting, status="pending", execution=None)
    same("order count", len(book["orders"]), sent)
    same("events", book["events"], events)
    if not benchmark:
        same("round trips", len(book["trades"]), closed)
        fields(
            "statistics",
            book["stats"],
            equity=equity,
            realized=realized,
            floating=floating,
            dividends=dividends,
            receivable=receivable,
            commission=fees,
            slippage=slips,
            filled=fills,
            n=closed,
        )
    return {"days": len(candles), "fills": fills, "orders": sent, "events": len(events), "closed": closed}


def audit(path):
    if not path.is_file() or path.stat().st_size > 120 * 1024 * 1024:
        raise ValueError("expected a report up to 120 MiB")
    with path.open(encoding="utf-8-sig") as f:
        packet = json.load(f, parse_float=Decimal)
    fields("report", packet, format="lab-report/1", engine="research-1.0")
    result, data = packet["result"], packet["data"]
    return {key: account(data, result, base) for key, base in [("strategy", False), ("baseline", True)]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    try:
        print(json.dumps(audit(parser.parse_args().report), separators=(",", ":")))
    except (ValueError, OSError, LookupError, ArithmeticError, TypeError, StopIteration) as exc:
        parser.exit(1, f"Ledger verification failed. {exc}\n")
