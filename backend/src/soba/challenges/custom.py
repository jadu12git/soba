"""The Custom Challenge Builder's backend: settings -> a normal, validated definition.

The builder edits a :class:`BuilderConfig`. ``compile_config`` turns it into the same
:class:`Definition` official challenges use, so every setting offered here is enforced by the same
rule engine, and a setting the engine doesn't support can't be expressed at all.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from soba.broker.money import money_text as mt
from soba.challenges import rules
from soba.challenges import schema as s
from soba.challenges.state import PhaseState

Days = Annotated[int, Field(ge=1, le=s.MAX_DAYS)]


class _B(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class DailyCfg(_B):
    limit: s.Amount
    reference: Literal["session_balance", "session_equity", "session_higher", "initial"] = (
        "session_higher"
    )
    pct_base: Literal["initial", "reference"] = "initial"
    measure: s.Measure = "equity"
    gains_extend: bool = True
    consequence: Literal["warn", "restrict", "lock_session", "fail"] = "fail"


class StaticCfg(_B):
    limit: s.Amount
    measure: s.Measure = "equity"
    consequence: Literal["warn", "fail"] = "fail"


class TrailingCfg(_B):
    limit: s.Amount
    peak: s.Measure = "equity"
    cap: s.Cap = s.Cap()
    consequence: Literal["warn", "fail"] = "fail"


class EodCfg(_B):
    limit: s.Amount
    reference: Literal["balance", "equity", "higher"] = "balance"
    cap: s.Cap = s.Cap()
    consequence: Literal["warn", "fail"] = "fail"


class RiskCfg(_B):
    daily_loss: DailyCfg | None = None
    static_drawdown: StaticCfg | None = None
    trailing_drawdown: TrailingCfg | None = None
    eod_trailing_drawdown: EodCfg | None = None
    risk_per_trade: s.Amount | None = None
    risk_base: Literal["initial", "balance", "equity"] = "equity"
    max_open_risk: s.Amount | None = None
    require_stop: bool = False
    allow_widen_stop: bool = False
    max_positions: Annotated[int, Field(ge=1, le=20)] | None = None
    max_exposure: s.Amount | None = None
    max_leverage: s.Positive | None = None
    max_margin_pct: Annotated[Decimal, Field(gt=0, le=100)] | None = None
    max_quantity: dict[str, s.Positive] = Field(default_factory=dict)


class ObjectivesCfg(_B):
    profit_target: s.Amount | None = None
    profit_basis: Literal["realized_net", "equity"] = "realized_net"
    trading_days: Days | None = None
    days_qualify: Literal["trade", "review", "trade_or_review"] = "trade"
    sessions: Days | None = None
    consistency_pct: Annotated[Decimal, Field(ge=10, le=100)] | None = None
    min_trades: Annotated[int, Field(ge=1, le=200)] | None = None
    risk_compliance_pct: Annotated[Decimal, Field(gt=0, le=100)] | None = None
    plan_adherence_pct: Annotated[Decimal, Field(gt=0, le=100)] | None = None
    session_reviews: Days | None = None
    reflection: bool = False


class TradingCfg(_B):
    order_types: list[Literal["market", "limit", "stop", "stop_limit"]] | None = Field(
        default=None, min_length=1
    )
    max_trades_per_session: Annotated[int, Field(ge=1, le=200)] | None = None
    window_start: str | None = None
    window_end: str | None = None
    max_holding_minutes: Annotated[int, Field(ge=1, le=43_200)] | None = None
    no_overnight: bool = False
    max_consecutive_losses: Annotated[int, Field(ge=1, le=50)] | None = None
    min_reward_risk: Annotated[Decimal, Field(gt=0, le=20)] | None = None


class ExtraPhase(_B):
    """A later phase: a new account and market with the same rules, and its own targets."""

    name: s.Short
    profit_target: s.Amount | None = None
    trading_days: Days | None = None
    max_days: Days


class BuilderConfig(_B):
    name: Annotated[str, Field(min_length=3, max_length=60)]
    description: Annotated[str, Field(max_length=1000)] = ""
    difficulty: Literal["beginner", "intermediate", "advanced"] = "beginner"
    based_on: str | None = None
    account: s.AccountConfig
    market: s.MarketSetup
    risk: RiskCfg = RiskCfg()
    objectives: ObjectivesCfg
    trading: TradingCfg = TradingCfg()
    plan: s.Plan | None = None
    max_days: Days = 10
    session_start_hour: Annotated[int, Field(ge=0, le=23)] = 0
    speeds: list[Annotated[int, Field(ge=1, le=600)]] = Field(
        default_factory=lambda: [60, 120, 300], min_length=1, max_length=8
    )
    suspend: Literal["anytime", "flat_only", "never"] = "anytime"
    offline: Literal["continue", "pause_when_flat"] = "pause_when_flat"
    extra_phases: list[ExtraPhase] = Field(default_factory=list, max_length=2)


DEFAULT: dict[str, Any] = {
    "name": "My challenge",
    "description": "",
    "difficulty": "beginner",
    "account": {"balance": "25000", "leverage": 20, "costs": "standard"},
    "market": {"instruments": ["EURUSD"], "environment": "mixed"},
    "risk": {
        "daily_loss": {"limit": {"unit": "pct", "value": "2"}},
        "static_drawdown": {"limit": {"unit": "pct", "value": "5"}},
        "risk_per_trade": {"unit": "pct", "value": "1"},
        "require_stop": True,
    },
    "objectives": {"profit_target": {"unit": "pct", "value": "4"}, "trading_days": 2},
    "max_days": 10,
}


def _rules(c: BuilderConfig) -> list[Any]:
    r, t = c.risk, c.trading
    out: list[dict[str, Any]] = []

    def add(kind: str, cfg: BaseModel | None = None, **kw: Any) -> None:
        data = cfg.model_dump() if cfg is not None else {}
        out.append({"id": kind, "type": kind} | data | kw)

    if r.daily_loss:
        add("daily_loss", r.daily_loss)
    if r.static_drawdown:
        add("static_drawdown", r.static_drawdown)
    if r.trailing_drawdown:
        add("trailing_drawdown", r.trailing_drawdown)
    if r.eod_trailing_drawdown:
        add("eod_trailing_drawdown", r.eod_trailing_drawdown)
    if r.require_stop:
        add("require_stop", allow_widen=r.allow_widen_stop)
    if r.risk_per_trade:
        add("risk_per_trade", limit=r.risk_per_trade.model_dump(), base=r.risk_base)
    if r.max_open_risk:
        add("max_open_risk", limit=r.max_open_risk.model_dump(), base=r.risk_base)
    if r.max_quantity:
        add("max_position_quantity", limits=r.max_quantity)
    if r.max_positions:
        add("max_positions", max=r.max_positions)
    if r.max_exposure:
        add("max_exposure", limit=r.max_exposure.model_dump())
    if r.max_leverage:
        add("max_leverage", max=r.max_leverage)
    if r.max_margin_pct:
        add("max_margin_usage", max_pct=r.max_margin_pct)
    if t.order_types:
        add("allowed_order_types", types=t.order_types)
    if t.max_trades_per_session:
        add("max_trades_per_session", max=t.max_trades_per_session)
    if t.window_start or t.window_end:
        add("trading_window", start=t.window_start or "", end=t.window_end or "")
    if t.max_holding_minutes:
        add("max_holding", minutes=t.max_holding_minutes)
    if t.no_overnight:
        add("no_overnight")
    if t.max_consecutive_losses:
        add("consecutive_losses", max=t.max_consecutive_losses)
    if t.min_reward_risk:
        add("min_reward_risk", ratio=t.min_reward_risk)
    return out


def _objectives(
    c: BuilderConfig, target: s.Amount | None, days: int | None
) -> list[dict[str, Any]]:
    o = c.objectives
    out: list[dict[str, Any]] = []

    def add(kind: str, **kw: Any) -> None:
        out.append({"id": f"obj_{kind}", "type": kind} | kw)

    if target:
        add("profit_target", target=target.model_dump(), basis=o.profit_basis)
    if days:
        add("trading_days", min=days, qualify=o.days_qualify)
    if o.sessions:
        add("sessions_completed", min=o.sessions)
    if o.consistency_pct:
        # enough sessions that the shares can add up to 100%
        least = int(-(-Decimal(100) // o.consistency_pct))
        add("consistency", max_share_pct=o.consistency_pct, min_sessions=max(2, least))
    if o.min_trades:
        add("min_trades", min=o.min_trades, protected=c.risk.require_stop)
    if o.risk_compliance_pct:
        if c.risk.risk_per_trade is None:
            raise ConfigError(
                "objectives.risk_compliance_pct",
                "needs_risk_limit",
                "risk compliance needs a planned risk per trade limit to compare with",
            )
        add(
            "risk_compliance",
            limit=c.risk.risk_per_trade.model_dump(),
            min_pct=o.risk_compliance_pct,
        )
    if o.plan_adherence_pct:
        add("plan_adherence", min_pct=o.plan_adherence_pct)
    if o.session_reviews:
        add("session_reviews", min=o.session_reviews)
    if o.reflection:
        add(
            "final_reflection",
            prompts=[
                "What did you do well in following your rules?",
                "What will you change in your next attempt?",
            ],
        )
    return out


class ConfigError(Exception):
    def __init__(self, path: str, code: str, message: str) -> None:
        super().__init__(message)
        self.item = {"path": path, "code": code, "message": message}


def _scoring(c: BuilderConfig) -> list[dict[str, Any]]:
    o = c.objectives
    parts = [("risk_management", 35), ("rule_adherence", 35), ("objectives", 10)]
    if o.plan_adherence_pct and c.plan and c.plan.condition:
        parts.append(("plan_adherence", 20))
    if o.session_reviews or o.reflection:
        parts.append(("review", 20))
    total = sum(w for _, w in parts)
    rows = [(k, w * 100 // total) for k, w in parts]
    rows[0] = (rows[0][0], rows[0][1] + 100 - sum(w for _, w in rows))
    return [{"id": k, "weight": w} for k, w in rows]


def compile_config(c: BuilderConfig, template_id: str, version: int) -> s.Definition:
    rule_list = _rules(c)
    o = c.objectives
    phases = [
        {
            "id": "p1",
            "name": "Phase 1" if c.extra_phases else "Challenge",
            "rules": rule_list,
            "objectives": _objectives(c, o.profit_target, o.trading_days),
            "max_days": c.max_days,
        }
    ]
    for i, x in enumerate(c.extra_phases):
        phases.append(
            {
                "id": f"p{i + 2}",
                "name": x.name,
                "rules": rule_list,
                "objectives": _objectives(c, x.profit_target, x.trading_days),
                "max_days": x.max_days,
            }
        )
    speeds = sorted(set(c.speeds))
    default = 60 if 60 in speeds else speeds[0]
    days = c.max_days + sum(x.max_days for x in c.extra_phases)
    return s.Definition.model_validate(
        {
            "id": template_id,
            "version": version,
            "name": c.name,
            "summary": "Your own training setup.",
            "description": c.description or "A custom challenge you configured for training.",
            "category": "custom",
            "difficulty": c.difficulty,
            "official": False,
            "learning_objectives": ["Train under the rules you chose"],
            "skills": ["risk", "decisions"],
            "est_minutes": max(1, min(6000, days * 1440 // max(speeds))),
            "account": c.account.model_dump(),
            "market": c.market.model_dump(),
            "clock": {
                "speeds": speeds,
                "default_speed": default,
                "suspend": c.suspend,
                "offline": c.offline,
            },
            "session_start_hour": c.session_start_hour,
            "phases": phases,
            "plan": c.plan.model_dump() if c.plan else None,
            "scoring": {"criteria": _scoring(c)},
        }
    )


def _errors(e: ValidationError) -> list[dict[str, str]]:
    out = []
    for x in e.errors():
        path = ".".join(str(p) for p in x["loc"])
        msg = str(x["msg"]).removeprefix("Value error, ")
        if x["type"] == "value_error" and not path and ": " in msg:
            for part in msg.split("; "):  # our own cross-field checks
                at, _, text = part.partition(": ")
                out.append({"path": at, "code": "contradiction", "message": text or part})
            continue
        code = "unsupported" if x["type"] == "extra_forbidden" else "invalid"
        if code == "unsupported":
            msg = "SOBA doesn't support this setting"
        out.append({"path": path, "code": code, "message": msg})
    return out


def parse(
    raw: dict[str, Any], template_id: str = "custom_preview", version: int = 1
) -> tuple[BuilderConfig | None, s.Definition | None, list[dict[str, str]]]:
    """Validate builder settings. Errors name the field, a code and what to do about it."""
    try:
        cfg = BuilderConfig.model_validate(raw)
    except ValidationError as e:
        return None, None, _errors(e)
    try:
        return cfg, compile_config(cfg, template_id, version), []
    except ConfigError as e:
        return cfg, None, [e.item]
    except ValidationError as e:
        return cfg, None, _errors(e)


def warnings(d: s.Definition) -> list[dict[str, str]]:
    """Allowed, but worth pointing out."""
    out = []
    p, acc = d.phases[0], d.phase_account(0)
    if not any(isinstance(r, s.FLOOR_RULES) for r in p.rules):
        out.append("No loss limit is set, so nothing can end this challenge early.")
    if not any(isinstance(r, s.RequireStop) for r in p.rules):
        out.append("Stop losses are optional here, so planned risk can't always be measured.")
    for o in p.objectives:
        if isinstance(o, s.ProfitTarget) and o.target.money(acc.balance) > acc.balance / 4:
            out.append(
                "The profit target is more than 25% of the balance. A target that high tends to "
                "reward large risks rather than good process."
            )
    return [{"message": m} for m in out]


# Settings in order, each with how to read it back from a definition.
def from_definition(d: s.Definition) -> tuple[dict[str, Any], list[str]]:
    """Builder settings from an existing challenge, plus what could not be carried over."""
    p = d.phases[0]
    m = d.phase_market(0)
    by: dict[str, Any] = {r.type: r for r in p.rules}
    obj: dict[str, Any] = {o.type: o for o in p.objectives}
    dropped: list[str] = []

    def dump(x: Any, *keys: str) -> dict[str, Any]:
        full: dict[str, Any] = x.model_dump(mode="json")
        return {k: full[k] for k in keys}

    risk: dict[str, Any] = {}
    allowed = {
        "daily_loss": ("limit", "reference", "pct_base", "measure", "gains_extend"),
        "static_drawdown": ("limit", "measure"),
        "trailing_drawdown": ("limit", "peak", "cap"),
        "eod_trailing_drawdown": ("limit", "reference", "cap"),
    }
    for kind, keys in allowed.items():
        if kind in by:
            row = dump(by[kind], *keys)
            cons = by[kind].consequence
            ok = (
                ("warn", "restrict", "lock_session", "fail")
                if kind == "daily_loss"
                else (
                    "warn",
                    "fail",
                )
            )
            row["consequence"] = cons if cons in ok else "fail"
            risk[kind] = row
    if "risk_per_trade" in by:
        risk["risk_per_trade"] = dump(by["risk_per_trade"], "limit")["limit"]
        risk["risk_base"] = by["risk_per_trade"].base
    if "max_open_risk" in by:
        risk["max_open_risk"] = dump(by["max_open_risk"], "limit")["limit"]
    if "require_stop" in by:
        risk["require_stop"] = True
        risk["allow_widen_stop"] = by["require_stop"].allow_widen
    if "max_positions" in by:
        risk["max_positions"] = by["max_positions"].max
    if "max_exposure" in by:
        risk["max_exposure"] = dump(by["max_exposure"], "limit")["limit"]
    if "max_leverage" in by:
        risk["max_leverage"] = str(by["max_leverage"].max)
    if "max_margin_usage" in by:
        risk["max_margin_pct"] = str(by["max_margin_usage"].max_pct)
    if "max_position_quantity" in by:
        risk["max_quantity"] = dump(by["max_position_quantity"], "limits")["limits"]
    trading: dict[str, Any] = {}
    if "allowed_order_types" in by:
        trading["order_types"] = by["allowed_order_types"].types
    if "max_trades_per_session" in by:
        trading["max_trades_per_session"] = by["max_trades_per_session"].max
    if "trading_window" in by:
        trading["window_start"] = by["trading_window"].start
        trading["window_end"] = by["trading_window"].end
    if "max_holding" in by:
        trading["max_holding_minutes"] = by["max_holding"].minutes
    if "no_overnight" in by:
        trading["no_overnight"] = True
    if "consecutive_losses" in by:
        trading["max_consecutive_losses"] = by["consecutive_losses"].max
    if "min_reward_risk" in by:
        trading["min_reward_risk"] = str(by["min_reward_risk"].ratio)
    if "allowed_instruments" in by:
        m = m.model_copy(update={"instruments": by["allowed_instruments"].symbols})
    o: dict[str, Any] = {}
    if "profit_target" in obj:
        o["profit_target"] = dump(obj["profit_target"], "target")["target"]
        o["profit_basis"] = obj["profit_target"].basis
    if "trading_days" in obj:
        o["trading_days"] = obj["trading_days"].min
        o["days_qualify"] = obj["trading_days"].qualify
    if "sessions_completed" in obj:
        o["sessions"] = obj["sessions_completed"].min
    if "consistency" in obj:
        o["consistency_pct"] = str(obj["consistency"].max_share_pct)
    if "min_trades" in obj:
        o["min_trades"] = obj["min_trades"].min
    if "risk_compliance" in obj and "risk_per_trade" in by:
        o["risk_compliance_pct"] = str(obj["risk_compliance"].min_pct)
    if "plan_adherence" in obj:
        o["plan_adherence_pct"] = str(obj["plan_adherence"].min_pct)
    if "session_reviews" in obj:
        o["session_reviews"] = obj["session_reviews"].min
    if "final_reflection" in obj:
        o["reflection"] = True
    for kind in ("order_tasks", "sizing_drills"):
        if kind in obj:
            dropped.append(rules.OBJECTIVE_TITLES[kind])
    if not o:  # the builder has no form of its objectives, and a challenge needs one
        o["sessions"] = 1
    if len(d.phases) > 1:
        dropped.append("Phases after the first one")
    acc = d.phase_account(0)
    cfg = {
        "name": f"{d.name} (my copy)"[:60],
        "description": d.description[:1000],
        "difficulty": d.difficulty,
        "based_on": d.id,
        "account": acc.model_dump(mode="json"),
        "market": m.model_dump(mode="json") | {"hidden": False},
        "risk": risk,
        "objectives": o,
        "trading": trading,
        "plan": d.plan.model_dump(mode="json") if d.plan else None,
        "max_days": p.max_days,
        "session_start_hour": d.session_start_hour,
        "speeds": d.clock.speeds,
        "suspend": d.clock.suspend,
        "offline": d.clock.offline,
    }
    return cfg, dropped


def simulate(d: s.Definition, path: list[Decimal]) -> list[dict[str, Any]]:
    """What every threshold would be along a made-up equity path, computed by the very functions
    that enforce the rules. A negative entry closes a session. Used by the builder's preview."""
    initial = d.phase_account(0).balance
    st = PhaseState.begin(initial, 0, 0)
    out = []
    for x in path:
        if x < 0:  # a session boundary marker
            st.eod_balance = max(st.eod_balance, st.balance)
            st.eod_equity = max(st.eod_equity, st.equity)
            st.session_balance = st.session_equity = st.equity
            st.session_peak_equity = st.session_peak_balance = st.equity
        else:
            st.equity = st.balance = x
            st.peak_equity = max(st.peak_equity, x)
            st.peak_balance = max(st.peak_balance, x)
            st.session_peak_equity = max(st.session_peak_equity, x)
            st.session_peak_balance = max(st.session_peak_balance, x)
        m = {"equity": st.equity, "balance": st.balance}
        fs = rules.floors(d.phases[0].rules, st)
        out.append(
            {
                "equity": mt(st.equity),
                "boundary": x < 0,
                "floors": {f.rule.id: mt(f.threshold) for f in fs},
                "breached": [f.rule.id for f in fs if f.breached(m)],
            }
        )
    return out
