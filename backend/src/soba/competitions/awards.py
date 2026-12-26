"""Which competitive achievements finalized records support.

The Academy owns achievements and XP; it asks here for the facts. Every fact is a list of
competitions (or seasons) in the order they became final, so an achievement can also say where it
was earned. Private competitions never count, and nothing here rewards leverage, position size,
the number of trades or playing on after a loss.
"""

from __future__ import annotations

import json
from decimal import Decimal
from typing import Any

from soba.broker.store import Store
from soba.competitions import rating
from soba.competitions.rating import Rating

VERIFIED = 5  # ranked results in a row that must all have controlled risk


def facts(store: Store, user: str) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {
        k: []
        for k in (
            "completed", "ranked_completed", "ranked_match", "victory", "top_ten",
            "capital_defense", "gold_podium", "risk_verified", "season_participant",
            "season_champion", "diamond", "grandmaster",
        )
    }  # fmt: skip
    rows = store.rows(
        "SELECT p.*, c.def_id, c.mode, c.ranked, json_extract(c.definition, '$.format') AS format, "
        "(SELECT COUNT(*) FROM competition_participants o WHERE o.competition_id = c.id AND "
        "o.eligible = 1) AS field FROM competition_participants p JOIN competitions c "
        "ON c.id = p.competition_id WHERE p.user_id = ? AND p.status = 'finalized' AND "
        "p.outcome = 'completed' AND p.eligible = 1 AND c.owner_id IS NULL "
        "ORDER BY p.finalized_at, p.id",
        (user,),
    )
    streak = 0
    for r in rows:
        cid = r["competition_id"]
        out["completed"].append(cid)
        if not r["ranked"]:
            continue
        x = json.loads(r["result"])
        part = {c["id"]: Decimal(c["score"]) for c in x["components"] if c["score"] is not None}
        safe = part.get("drawdown", Decimal(0)) >= 80 and part.get("compliance", Decimal(0)) >= 95
        streak = streak + 1 if safe else 0
        if streak >= VERIFIED:
            out["risk_verified"].append(cid)
        if r["mode"] == "duel":
            continue
        out["ranked_completed"].append(cid)
        if r["def_id"] in ("capital-defense", "assess-defense") and (
            part.get("drawdown", Decimal(0)) >= 90
        ):
            out["capital_defense"].append(cid)
        if r["mode"] == "live" and r["place"] is not None:
            if r["place"] == 1 and r["field"] >= 2:
                out["victory"].append(cid)
            if r["place"] <= 10 and r["field"] >= 20:
                out["top_ten"].append(cid)
            if r["def_id"] == "gold-masters" and r["place"] <= 3 and r["field"] >= 6:
                out["gold_podium"].append(cid)
    for h in store.rows(
        "SELECT * FROM competition_rating_history WHERE user_id = ? ORDER BY number", (user,)
    ):
        out["ranked_match"].append(h["competition_id"])
        now = Rating.from_json(json.loads(h["after"]))
        name = rating.division(now, h["number"])["name"]
        if name in ("Diamond", "Master", "Grandmaster"):
            out["diamond"].append(h["competition_id"])
        if name == "Grandmaster":
            out["grandmaster"].append(h["competition_id"])
    for s in store.rows(
        "SELECT id, archive FROM competition_seasons WHERE status = 'archived' ORDER BY number"
    ):
        table: list[dict[str, Any]] = json.loads(s["archive"])
        mine = next((x for x in table if x["user"] == user), None)
        if mine is not None:
            if mine["counted"] >= 3:
                out["season_participant"].append(s["id"])
            if mine["rank"] == 1 and len(table) >= 2:
                out["season_champion"].append(s["id"])
    return out
