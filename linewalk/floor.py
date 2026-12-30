"""Everything the 3D factory needs, as days since the first planned batch. No customers and no prices."""

from datetime import timedelta

from .match import machine_key
from .trace import DAY, failed, late_days, passed

SHOWN = 8  # problems that can be replayed on the screen


def floor(f, replay, rules, tips):
    first = min(b["plan_start"] for b in f.batches.values()).replace(hour=0, minute=0, second=0, microsecond=0)

    def at(moment):
        return round((moment - first) / DAY, 3) if moment else None

    kinds = list(rules["manuals"]["machines"])
    names = sorted(f.queue)
    base = replay.base
    machines = [
        dict(
            id=m,
            kind=next((i for i, k in enumerate(kinds) if machine_key(m).startswith(k)), 0),
            limit=f.limits[m]["limit"] if m in f.limits else None,
            stops=[[at(t["opened"]), at(t["closed"]), t["text"]] for t in replay.stops.get(m, [])],
            services=[at(t["opened"]) for t in f.tickets.get(m, []) if t["kind"] == "service"],
            shaking=[],
        )
        for m in names
    ]
    batches = []
    for b in f.batches.values():
        bad, ok, i = failed(f, b["id"]), passed(f, b["id"]), b["id"]
        batches.append(
            dict(
                id=i,
                machine=names.index(b["machine"]),
                lot=b["lot"],
                plan=[at(b["plan_start"]), at(b["plan_end"])],
                start=at(b["start"] or base.start[i]),
                finish=at(b["finish"] or base.finish[i]),
                failed=at(bad and bad["at"]),
                ready=at(ok["at"] if ok else base.ready[i]),
                done=bool(ok),
            )
        )
    soonest = f.now + timedelta(hours=4)  # an open order has not left yet, whatever the replay thinks
    orders = [
        dict(
            id=o["id"],
            due=at(o["due"]),
            ship=at(o["shipped"] or max(base.ship[o["id"]], soonest)),
            left=bool(o["shipped"]),
            late=late_days(f, o),
            batches=[p["batch"] for p in f.parts_of[o["id"]]],
        )
        for o in f.orders.values()
        if o["id"] in f.parts_of
    ]
    lots = [
        dict(id=x["id"], supplier=x["supplier"], due=at(x["due"]), came=at(replay.came[x["id"]]))
        for x in f.lots.values()
    ]

    problems = []
    for p in replay.problems[:SHOWN]:
        other = replay.without(p.key)
        moved = {
            i: [at(other.start[i]), at(other.finish[i]), at(other.ready[i])]
            for i in other.ready
            if abs(other.ready[i] - base.ready[i]) > timedelta(hours=2)
        }
        sooner = {
            o: at((f.orders[o]["shipped"] or max(base.ship[o], f.now)) - (base.ship[o] - other.ship[o]))
            for o in other.ship
            if base.ship[o] > other.ship[o]
        }
        tip = next((t for t in tips if t["target"] == p.about), None) or next(
            (t for t in tips if t["target"] in p.batches), None
        )
        problems.append(
            dict(
                key=p.key,
                kind=p.kind,
                about=p.about,
                text=p.text,
                sources=p.sources,
                began=at(p.began),
                cost=p.cost,
                orders=p.orders,
                batches=sorted(
                    p.batches or [b["id"] for b in f.batches.values() if p.kind == "late_lot" and b["lot"] == p.about]
                ),
                other=dict(batches=moved, orders=sooner),
                action=tip and dict(kind=tip["kind"], target=tip["target"], title=tip["title"]),
            )
        )
    return dict(
        begin=first,
        now=at(f.now),
        machines=machines,
        batches=batches,
        orders=orders,
        lots=lots,
        problems=problems,
        total=sum(late_days(f, o) for o in f.orders.values() if o["due"] and o["due"] >= f.now - 21 * DAY),
        warnings=replay.warnings(),
    )


def shaking(db, factory, floor_data):
    """The real vibration readings, four hours apart."""
    rows = db.execute(
        "select machine, at, vibration from readings where factory = %s order by at", [factory]
    ).fetchall()
    by = {m["id"]: m["shaking"] for m in floor_data["machines"]}
    for r in rows:
        by[r["machine"]].append([round((r["at"] - floor_data["begin"]) / DAY, 2), round(r["vibration"], 2)])
    return floor_data
