"""Objective evaluators: pure functions of the phase state and the recorded evidence."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from soba.broker import money
from soba.challenges import schema as s
from soba.challenges.rules import OBJECTIVE_TITLES, usd
from soba.challenges.state import Evidence, PhaseState

# Objectives finished with words or calculations, not trades. When only these are left, trading
# stops and the clock pauses, so nothing the learner already achieved can be lost meanwhile.
PAPERWORK = (s.SizingDrills, s.SessionReviews, s.FinalReflection)


@dataclass(frozen=True, slots=True)
class Progress:
    met: bool
    pct: int  # 0..100
    value: str
    target: str
    detail: str = ""


def _pct(value: Decimal | int, target: Decimal | int) -> int:
    if target <= 0:
        return 100
    return max(0, min(100, int(Decimal(value) * 100 / Decimal(target))))


def session_rows(st: PhaseState) -> list[dict[str, Any]]:
    """Ended sessions plus the running one."""
    net = st.balance - st.session_balance
    return [
        *st.sessions,
        {
            "n": st.session,
            "entries": st.session_entries,
            "net": money.money_text(net),
            "running": True,
        },
    ]


def no_trade_sessions(st: PhaseState, ev: Evidence) -> int:
    """Ended sessions without any entry that the learner documented."""
    return sum(1 for r in st.sessions if r["entries"] == 0 and str(r["n"]) in ev.reviews)


def _profit(o: s.ProfitTarget, st: PhaseState, ev: Evidence, flat: bool) -> Progress:
    target = o.target.money(st.initial)
    now = (st.balance if o.basis == "realized_net" else st.equity) - st.initial
    met = now >= target
    detail = ""
    if o.basis == "realized_net":
        floating = st.equity - st.balance
        if not met and floating > 0 and now + floating >= target:
            detail = "Unrealized profit doesn't count: it must be realized by closing positions."
        elif met and not flat:
            detail = "Reached. Close open positions and cancel working orders to complete."
    return Progress(met, _pct(max(now, money.ZERO), target), usd(now), usd(target), detail)


def _days(o: s.TradingDays, st: PhaseState, ev: Evidence, flat: bool) -> Progress:
    n = 0
    for r in session_rows(st):
        traded = r["entries"] > 0
        reviewed = str(r["n"]) in ev.reviews
        if o.qualify == "trade":
            n += traded
        elif o.qualify == "review":
            n += reviewed
        else:
            n += traded or reviewed
    how = {
        "trade": "A session counts when an entry order filled in it.",
        "review": "A session counts when you document it.",
        "trade_or_review": "A session counts with a filled entry, or when you document it, for "
        "example why not trading was right.",
    }[o.qualify]
    return Progress(n >= o.min, _pct(n, o.min), str(n), str(o.min), how)


def _sessions(o: s.SessionsCompleted, st: PhaseState, ev: Evidence, flat: bool) -> Progress:
    n = len(st.sessions)
    return Progress(n >= o.min, _pct(n, o.min), str(n), str(o.min))


def _consistency(o: s.Consistency, st: PhaseState, ev: Evidence, flat: bool) -> Progress:
    rows = [Decimal(r["net"]) for r in session_rows(st) if r["entries"] > 0 or Decimal(r["net"])]
    total = st.balance - st.initial
    lim = f"at most {money.text(o.max_share_pct)}%"
    if total <= 0:
        return Progress(False, 0, "n/a", lim, "Needs a positive total net profit to measure.")
    best = max(rows, default=money.ZERO)
    share = (best / total * 100).quantize(Decimal("0.1"))
    detail = (
        f"Best session {usd(best)} of {usd(total)} total net profit. Losing sessions lower the "
        "total, so they raise the share."
    )
    if len(rows) < o.min_sessions:
        return Progress(
            False,
            _pct(len(rows), o.min_sessions),
            f"{share}%",
            lim,
            f"{len(rows)} of {o.min_sessions} sessions with trades. {detail}",
        )
    met = best * 100 <= total * o.max_share_pct
    return Progress(met, 100 if met else _pct(o.max_share_pct, share), f"{share}%", lim, detail)


def _trades(o: s.MinTrades, st: PhaseState, ev: Evidence, flat: bool) -> Progress:
    n = sum(1 for c in ev.closed if c["protected"] or not o.protected)
    quiet = no_trade_sessions(st, ev)
    alt = o.or_no_trade_sessions
    met = n >= o.min or bool(alt and quiet >= alt)
    detail = "Counts closed positions that had a stop loss from the start." if o.protected else ""
    if alt:
        detail += f" {quiet} of {alt} documented no-trade sessions would also satisfy it."
    pct = max(_pct(n, o.min), _pct(quiet, alt) if alt else 0)
    return Progress(met, 100 if met else pct, str(n), str(o.min), detail.strip())


def _risk(o: s.RiskCompliance, st: PhaseState, ev: Evidence, flat: bool) -> Progress:
    lim = o.limit.money(st.initial)
    rows = [ev.orders[i] for i in ev.entries]
    good = sum(1 for r in rows if r["risk"] is not None and Decimal(r["risk"]) <= lim)
    n = len(rows)
    target = f"{money.text(o.min_pct)}% of at least {o.min_entries} entries"
    if n == 0:
        return Progress(False, 0, "no entries yet", target, f"Limit {usd(lim)} per entry.")
    share = Decimal(good * 100) / n
    met = n >= o.min_entries and share >= o.min_pct
    return Progress(
        met,
        100 if met else min(99, _pct(good, max(n, o.min_entries))),
        f"{good} of {n}",
        target,
        f"Entries with a planned risk of {usd(lim)} or less, costs included.",
    )


def _plan(o: s.PlanAdherence, st: PhaseState, ev: Evidence, flat: bool) -> Progress:
    judged = [ev.orders[i] for i in ev.entries if ev.orders[i]["aligned"] is not None]
    good = sum(1 for r in judged if r["aligned"])
    n = len(judged)
    quiet = no_trade_sessions(st, ev)
    alt = o.or_no_trade_sessions
    target = f"{money.text(o.min_pct)}% of at least {o.min_entries} entries"
    if n == 0:
        met = bool(alt and quiet >= alt)
        d = f"{quiet} of {alt} documented no-trade sessions." if alt else ""
        return Progress(
            met, 100 if met else _pct(quiet, alt) if alt else 0, "no entries", target, d
        )
    share = Decimal(good * 100) / n
    # Few entries plus enough documented patience is adherence too, if the entries were valid.
    enough = n >= o.min_entries or bool(alt and quiet >= alt)
    met = enough and share >= o.min_pct
    return Progress(
        met,
        100 if met else min(99, _pct(good, max(n, o.min_entries))),
        f"{good} of {n}",
        target,
        "Entries ordered while the plan's condition was valid."
        + (f" {quiet} documented no-trade sessions." if alt else ""),
    )


def _tasks(o: s.OrderTasks, st: PhaseState, ev: Evidence, flat: bool) -> Progress:
    done = [t for t in o.tasks if t in ev.tasks]
    left = [s.ORDER_TASKS[t] for t in o.tasks if t not in ev.tasks]
    return Progress(
        not left,
        _pct(len(done), len(o.tasks)),
        str(len(done)),
        str(len(o.tasks)),
        "Left: " + "; ".join(left) + "." if left else "All tasks shown.",
    )


def _drills(o: s.SizingDrills, st: PhaseState, ev: Evidence, flat: bool) -> Progress:
    good = sum(1 for d in ev.drills if d.get("correct"))
    n = sum(1 for d in ev.drills if "correct" in d)
    return Progress(
        good >= o.min_correct,
        _pct(good, o.min_correct),
        f"{good} correct",
        str(o.min_correct),
        f"{n} of {o.count} calculations answered.",
    )


def _reviews(o: s.SessionReviews, st: PhaseState, ev: Evidence, flat: bool) -> Progress:
    n = len(ev.reviews)
    return Progress(n >= o.min, _pct(n, o.min), str(n), str(o.min))


def _reflection(o: s.FinalReflection, st: PhaseState, ev: Evidence, flat: bool) -> Progress:
    done = sum(1 for x in ev.reflection if len(x.strip()) >= o.min_chars)
    n = len(o.prompts)
    return Progress(done >= n, _pct(done, n), str(done), str(n), "Only completeness is checked.")


EVALUATORS: dict[type, Callable[[Any, PhaseState, Evidence, bool], Progress]] = {
    s.ProfitTarget: _profit,
    s.TradingDays: _days,
    s.SessionsCompleted: _sessions,
    s.Consistency: _consistency,
    s.MinTrades: _trades,
    s.RiskCompliance: _risk,
    s.PlanAdherence: _plan,
    s.OrderTasks: _tasks,
    s.SizingDrills: _drills,
    s.SessionReviews: _reviews,
    s.FinalReflection: _reflection,
}


def evaluate(o: Any, st: PhaseState, ev: Evidence, flat: bool) -> Progress:
    return EVALUATORS[type(o)](o, st, ev, flat)


def title(o: Any) -> str:
    return str(o.title or OBJECTIVE_TITLES[o.type])


def describe(o: Any, initial: Decimal) -> str:
    """One sentence saying what has to happen, with money resolved."""
    if isinstance(o, s.ProfitTarget):
        pct = f" ({money.text(o.target.value)}%)" if o.target.unit == "pct" else ""
        basis = (
            "of net realized profit: closed trades after all commissions, with no open positions "
            "or working orders. Unrealized profit doesn't count"
            if o.basis == "realized_net"
            else "of profit in account equity, open positions included. Positions must still be "
            "closed before the phase completes"
        )
        return f"Reach {usd(o.target.money(initial))}{pct} {basis}."
    if isinstance(o, s.TradingDays):
        q = {
            "trade": "with at least one filled entry order",
            "review": "that you documented with a session review",
            "trade_or_review": "with a filled entry, or documented with a session review "
            "(a no-trade session counts)",
        }[o.qualify]
        return f"At least {o.min} simulated session{'s' if o.min > 1 else ''} {q}."
    if isinstance(o, s.SessionsCompleted):
        return f"Reach the end of {o.min} simulated session{'s' if o.min > 1 else ''}."
    if isinstance(o, s.Consistency):
        return (
            f"Your best session may be at most {money.text(o.max_share_pct)}% of total net profit, "
            f"over at least {o.min_sessions} sessions with trades. It isn't a breach while it is "
            "above that: the phase just isn't complete yet."
        )
    if isinstance(o, s.MinTrades):
        prot = " that had a stop loss from the start" if o.protected else ""
        alt = (
            f", or document {o.or_no_trade_sessions} sessions in which you decided not to trade"
            if o.or_no_trade_sessions
            else ""
        )
        return f"Complete {o.min} trade{'s' if o.min > 1 else ''} (closed positions){prot}{alt}."
    if isinstance(o, s.RiskCompliance):
        return (
            f"At least {o.min_entries} entries, {money.text(o.min_pct)}% of them with a planned "
            f"risk of {usd(o.limit.money(initial))} or less."
        )
    if isinstance(o, s.PlanAdherence):
        alt = (
            f" With no valid entry, {o.or_no_trade_sessions} documented no-trade sessions satisfy "
            "it too."
            if o.or_no_trade_sessions
            else ""
        )
        return (
            f"At least {o.min_entries} entries, {money.text(o.min_pct)}% of them ordered while the "
            f"plan's condition was valid.{alt}"
        )
    if isinstance(o, s.OrderTasks):
        return "Show each of these once: " + "; ".join(s.ORDER_TASKS[t] for t in o.tasks) + "."
    if isinstance(o, s.SizingDrills):
        return (
            f"Answer {o.min_correct} of {o.count} position size calculations correctly. Each uses "
            "real SOBA contract details."
        )
    if isinstance(o, s.SessionReviews):
        return f"Write a short review of {o.min} finished session{'s' if o.min > 1 else ''}."
    return f"Answer {len(o.prompts)} reflection question{'s' if len(o.prompts) > 1 else ''}."
