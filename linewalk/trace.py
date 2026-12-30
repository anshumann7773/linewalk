"""Find out why an order is late, and what else the same problem touches.

No language model here. Every step names the source rows that prove it, and
"no record explains this" is an allowed answer.
"""

from dataclasses import dataclass
from datetime import timedelta
from statistics import median

DAY = timedelta(days=1)


def days(span):
    return span / DAY


def show(moment):
    return moment.strftime("%d %b") if moment else "unknown"


def length(number):
    number = round(number, 1)
    return f"{number:g} day" + ("" if number == 1 else "s")


@dataclass
class Factory:
    """The shared model of one factory, read once per import."""

    id: str
    now: object
    orders: dict
    batches: dict
    lots: dict
    parts_of: dict  # order -> its rows in the order-to-batch list
    orders_of: dict  # batch -> the same rows
    reports: dict  # batch -> inspections, oldest first
    tickets: dict  # machine -> tickets, oldest first
    queue: dict  # machine -> its batches in the order they ran
    wobble: dict  # batch -> average vibration while it ran, and one of the rows
    limits: dict  # machine -> its limit page in the manual
    waiting: dict  # batch -> reports that may belong to it and wait for a person
    normal_wait: float  # usual days between "passed" and "shipped"


def load(db, factory):
    def rows(sql):
        return db.execute(sql, [factory]).fetchall()

    def group(items, key):
        out = {}
        for item in items:
            out.setdefault(item[key], []).append(item)
        return out

    now = db.execute("select clock from factory where id = %s", [factory]).fetchone()["clock"]
    orders = {o["id"]: o for o in rows("select * from orders where factory = %s order by due")}
    batches = {b["id"]: b for b in rows("select * from batches where factory = %s order by plan_start")}
    parts = rows("select * from parts where factory = %s")
    wobble = {
        w["id"]: w
        for w in rows("""
        select b.id, avg(r.vibration)::float as average, count(*) as readings,
          (array_agg(r.record order by r.vibration desc))[1] as record
        from batches b join readings r
          on r.factory = b.factory and r.machine = b.machine and r.at between b.start and coalesce(b.finish, now())
        where b.factory = %s group by b.id""")
    }
    limits = {}
    for page in rows('select * from manual_pages where factory = %s and "limit" is not null'):
        for machine in page["machines"]:
            limits[machine] = page
    f = Factory(
        factory,
        now,
        orders,
        batches,
        {x["id"]: x for x in rows("select * from lots where factory = %s")},
        group(parts, "order"),
        group(parts, "batch"),
        group(rows("select * from inspections where factory = %s and batch is not null order by at"), "batch"),
        group(rows("select * from tickets where factory = %s and machine is not null order by opened"), "machine"),
        {
            m: sorted(b, key=lambda x: (x["start"] is None, x["start"] or x["plan_start"]))
            for m, b in group(batches.values(), "machine").items()
        },
        wobble,
        limits,
        group(
            rows("select suggestion, record, text from problems where factory = %s and suggestion is not null"),
            "suggestion",
        ),
        1.0,
    )
    waits = [days(o["shipped"] - ready) for o in orders.values() if o["shipped"] and (ready := order_ready(f, o["id"]))]
    f.normal_wait = max(median(waits), 0) if waits else 1.0
    return f


def passed(f, batch):
    """The report that released a batch, or None."""
    return next((r for r in f.reports.get(batch, []) if r["result"] == "pass"), None)


def failed(f, batch):
    return next((r for r in f.reports.get(batch, []) if r["result"] == "fail"), None)


def order_ready(f, order):
    done = [passed(f, p["batch"]) for p in f.parts_of.get(order, [])]
    return max(r["at"] for r in done) if done and all(done) else None


def late_days(f, order):
    """Whole calendar days past the promised date; 0 when on time."""
    if not order["due"]:
        return 0
    return max(0, ((order["shipped"] or f.now).date() - order["due"].date()).days)


def step(kind, about, cost, text, sources, **more):
    return dict(
        kind=kind, about=about, days=round(cost, 1), text=text, sources=[s for s in dict.fromkeys(sources) if s], **more
    )


def why_failed(f, batch_id):
    """Material or machine? Compare the evidence for both and say when there is none."""
    batch, report = f.batches[batch_id], failed(f, batch_id)
    same_lot = [b for b in f.batches if f.batches[b]["lot"] == batch["lot"] and f.reports.get(b)]
    bad = [b for b in same_lot if failed(f, b)]
    lot = f.lots.get(batch["lot"])
    wobble, limit = f.wobble.get(batch_id), f.limits.get(batch["machine"])
    over = bool(wobble and limit and wobble["average"] > limit["limit"])
    machines = {f.batches[b]["machine"] for b in bad}
    shared = len(bad) >= 2 and len(bad) / len(same_lot) >= 0.5
    sources = [report["record"]]
    if over and not (shared and len(machines) > 1):
        return step(
            "wear",
            batch["machine"],
            0,
            f"{batch['machine']} shook at {wobble['average']:.1f} mm/s on average while it made {batch_id}. "
            f"Its manual allows {limit['limit']:.1f} mm/s.",
            sources + [wobble["record"], limit["record"]],
        )
    if shared:
        text = f"{len(bad)} of the {len(same_lot)} checked batches made from lot {batch['lot']} failed"
        text += f", on {len(machines)} different machines." if len(machines) > 1 else "."
        return step(
            "bad_lot",
            batch["lot"],
            0,
            text + (f" The lot came from {lot['supplier']}." if lot else ""),
            sources + [failed(f, b)["record"] for b in bad] + [batch["record"], lot and lot["record"]],
        )
    return step(
        "scrap",
        batch_id,
        0,
        f"No other batch from lot {batch['lot']} points to the material, and {batch['machine']} was not over "
        "its limit. "
        "The reason for the failure is not in the data.",
        sources,
    )


def why_late_start(f, batch_id, seen=()):
    """Follow a late batch back through material, machine stops and the queue before it."""
    batch = f.batches[batch_id]
    begin = batch["start"] or f.now
    out = []
    lot = f.lots.get(batch["lot"])
    waited = days(begin - batch["plan_start"])
    if lot and waited > 0.3 and lot["received"] is None and batch["start"]:
        # Nobody wrote down the arrival. If several batches should have used the lot earlier and none did, it came late.
        users = [b for b in f.batches.values() if b["lot"] == lot["id"]]
        first = min(b["start"] for b in users if b["start"])
        held = [b for b in users if b["plan_start"] < first - DAY]
        if first > lot["due"] + DAY and held:
            out.append(
                step(
                    "late_lot",
                    lot["id"],
                    days(min(first, begin) - batch["plan_start"]),
                    f"Lot {lot['id']} from {lot['supplier']} was promised for {show(lot['due'])}. Its arrival "
                    "was never written down, but no batch "
                    f"used it before {show(first)}, although {len(held)} should have. It probably came late.",
                    [lot["record"]] + [b["record"] for b in held],
                    batch=batch_id,
                    likely=True,
                )
            )
    elif lot and waited > 0.3:
        came = lot["received"] or f.now
        if came > batch["plan_start"] and came > lot["due"] + DAY:
            what = f"arrived {show(lot['received'])}" if lot["received"] else "has not arrived"
            out.append(
                step(
                    "late_lot",
                    lot["id"],
                    days(min(came, begin) - batch["plan_start"]),
                    f"{batch_id} could not start: lot {lot['id']} from {lot['supplier']} was promised for "
                    f"{show(lot['due'])} and {what}.",
                    [lot["record"], batch["record"]],
                    batch=batch_id,
                )
            )
    for t in f.tickets.get(batch["machine"], []):
        if t["kind"] != "stop":
            continue
        end = t["closed"] or f.now
        cost = days(min(end, batch["finish"] or f.now) - max(t["opened"], batch["plan_start"]))
        if cost > 0.2:
            out.append(
                step(
                    "stop",
                    batch["machine"],
                    cost,
                    f"{batch['machine']} stood still from {show(t['opened'])} to "
                    f"{show(t['closed']) if t['closed'] else 'today'}: {t['text']}.",
                    [t["record"], batch["record"]],
                    batch=batch_id,
                )
            )
    line = f.queue[batch["machine"]]
    place = line.index(batch)
    if place and waited > 0.3:
        before = line[place - 1]
        free = before["finish"] or f.now
        cost = days(min(free, begin) - batch["plan_start"])
        if cost > 0.3 and before["id"] not in seen:
            deeper = why_late_start(f, before["id"], (*seen, batch_id))
            for s in deeper:
                # An earlier problem can cost this batch no more than the wait it caused here.
                s["days"] = round(min(s["days"], cost), 1)
                s["via"] = [batch_id] + s.get("via", [])
                s["sources"] = [*s["sources"], batch["record"]]
            out += deeper
    return out


def explain(f, order_id):
    """The whole story of one order."""
    order = f.orders[order_id]
    late = late_days(f, order)
    parts = f.parts_of.get(order_id, [])
    batches = []
    for p in parts:
        b, ok, bad = f.batches[p["batch"]], passed(f, p["batch"]), failed(f, p["batch"])
        state = (
            "passed"
            if ok
            else "failed"
            if bad
            else "waiting for a check"
            if b["finish"]
            else "running"
            if b["start"]
            else "not started"
        )
        lot = f.lots.get(b["lot"], {})
        batches.append(
            dict(
                id=b["id"],
                machine=b["machine"],
                lot=b["lot"],
                lot_due=lot.get("due"),
                lot_received=lot.get("received"),
                how=p["how"],
                state=state,
                plan_start=b["plan_start"],
                plan_end=b["plan_end"],
                start=b["start"],
                finish=b["finish"],
                failed=bad and bad["at"],
                passed=ok and ok["at"],
                sources=[p["record"], b["record"], *filter(None, [lot.get("record")])]
                + [r["record"] for r in f.reports.get(b["id"], [])],
            )
        )
    result = dict(
        order=order_id,
        product=order["product"],
        qty=order["qty"],
        due=order["due"],
        shipped=order["shipped"],
        late=late,
        now=f.now,
        batches=batches,
        steps=[],
        cause=None,
        gaps=[],
        source=order["record"],
    )
    if not batches:
        result["gaps"].append("Nothing says which batches filled this order, so it cannot be followed further.")
        return result
    if not late:
        return result

    # When was each batch ready? If a report is missing but the order left, the batch was ready before it left.
    def ready(b):
        if b["passed"]:
            return b["passed"]
        if order["shipped"]:
            return order["shipped"] - f.normal_wait * DAY if b["failed"] else b["finish"] or order["shipped"]
        return f.now

    steps_of = {b["id"]: batch_steps(f, b, ready(b)) for b in batches}
    end = max(ready(b) for b in batches)
    steps = {}
    for b in batches:
        for s in steps_of[b["id"]]:
            key = (s["kind"], s["about"])
            if key not in steps or s["days"] > steps[key]["days"]:
                steps[key] = s
    # An order leaves when its last batch is ready. So ask of each problem:
    # how much earlier would the last one have been ready without it?
    for key, s in steps.items():

        def earlier(b):
            return ready(b) - sum(x["days"] for x in steps_of[b["id"]] if (x["kind"], x["about"]) == key) * DAY

        s["saved"] = round(days(end - max(earlier(b) for b in batches)), 1)
    result["slowest"] = max(batches, key=ready)["id"]

    last = max((b["passed"] for b in batches if b["passed"]), default=None)
    if order["shipped"] and all(b["passed"] for b in batches):
        extra = days(order["shipped"] - last) - f.normal_wait
        if extra > 1.5:
            steps["wait"] = step(
                "unknown",
                "after the last check",
                extra,
                f"Everything had passed by {show(last)}, but the order left on "
                f"{show(order['shipped'])}. No record explains the wait.",
                [order["record"]] + [s for b in batches for s in b["sources"]],
                saved=round(extra, 1),
            )
    for b in batches:
        if b["finish"] and not f.reports.get(b["id"]):
            result["gaps"].append(f"{b['id']} is finished but no quality report is linked to it.")
        for w in f.waiting.get(b["id"], []):
            result["gaps"].append(
                f"A quality report may belong to {b['id']}, but a person has to confirm it. {w['text']}."
            )
    result["steps"] = sorted((s for s in steps.values() if s["days"] >= 0.3), key=lambda s: (-s["saved"], -s["days"]))
    if result["steps"]:
        result["cause"] = result["steps"][0]
    else:
        result["gaps"].append("No record explains this delay.")
    return result


def batch_steps(f, b, ready):
    """Everything that made one batch late."""
    # The queue can lead back to the same event along several batches. It happened once, so it counts once.
    once = {}
    for s in why_late_start(f, b["id"]):
        event = (s["kind"], s["about"], s["sources"][0])
        if event not in once or s["days"] > once[event]["days"]:
            once[event] = s
    # Two stops of one machine are one cause with two events.
    steps = {}
    for s in once.values():
        key = (s["kind"], s["about"])
        if key in steps:
            s = steps[key] | dict(
                days=round(steps[key]["days"] + s["days"], 1),
                text=f"{steps[key]['text']} {s['text']}",
                sources=list(dict.fromkeys(steps[key]["sources"] + s["sources"])),
            )
        steps[key] = s
    steps = list(steps.values())
    if b["failed"] and b["finish"]:
        reason, report = why_failed(f, b["id"]), failed(f, b["id"])
        until = f"passed on {show(b['passed'])}" if b["passed"] else "has no later report that says it passed"
        found = f" ({report['defect']})" if report["defect"] else ""
        steps.append(
            reason
            | dict(
                days=round(days(ready - b["finish"]), 1),
                batch=b["id"],
                failed_batch=b["id"],
                text=f"{b['id']} failed its check on {show(report['at'])}{found} and {until}. {reason['text']}",
                sources=list(dict.fromkeys([*reason["sources"], *b["sources"]])),
            )
        )
    return steps


def affected(f, batch_id):
    """Which orders does this batch touch? Known links and possible ones are kept apart."""
    batch = f.batches[batch_id]
    sure = [
        dict(
            order=p["order"],
            how=p["how"],
            qty=p["qty"],
            late=late_days(f, f.orders[p["order"]]),
            shipped=f.orders[p["order"]]["shipped"],
            sources=[p["record"], f.orders[p["order"]]["record"]],
        )
        for p in f.orders_of.get(batch_id, [])
    ]
    given = sum(p["qty"] or 0 for p in f.orders_of.get(batch_id, []))
    left = (batch["qty"] or 0) - given
    maybe = []
    if left > 0 and not any(p["how"] == "note" for p in f.orders_of.get(batch_id, [])):
        for o in f.orders.values():
            near = batch["plan_end"] and o["due"] and timedelta(0) <= o["due"] - batch["plan_end"] <= timedelta(days=9)
            if o["id"] not in f.parts_of and o["product"] == batch["product"] and near:
                maybe.append(
                    dict(
                        order=o["id"],
                        late=late_days(f, o),
                        sources=[o["record"], batch["record"]],
                        why=f"{left} pieces of {batch_id} are in no list, and {o['id']} needs the same "
                        "product at that time.",
                    )
                )
    siblings = [b["id"] for b in f.batches.values() if b["lot"] == batch["lot"] and b["id"] != batch_id]
    same_lot = sorted({p["order"] for b in siblings for p in f.orders_of.get(b, [])} - {s["order"] for s in sure})
    return dict(
        batch=batch_id,
        product=batch["product"],
        lot=batch["lot"],
        machine=batch["machine"],
        sure=sure,
        maybe=maybe,
        siblings=siblings,
        same_lot=same_lot,
        sources=[batch["record"]] + [r["record"] for r in f.reports.get(batch_id, [])],
    )


def advice(f):
    """Problems that are still open today and that a person can act on. Nothing happens without a yes."""
    out = []
    for machine, line in f.queue.items():
        stop = next((t for t in f.tickets.get(machine, []) if t["kind"] == "stop" and not t["closed"]), None)
        if stop:
            ahead = [b for b in line if not b["finish"]]
            out.append(
                dict(
                    kind="repair",
                    target=machine,
                    title=f"Repair {machine} now",
                    reason=f"{machine} has stood still since {show(stop['opened'])}: {stop['text']}. "
                    f"{len(ahead)} batches wait for it.",
                    sources=[stop["record"]] + [b["record"] for b in ahead],
                )
            )
        ran = [b for b in line if b["start"] and b["start"] > f.now - 8 * DAY]
        service = [t for t in f.tickets.get(machine, []) if t["kind"] == "service"]
        since = max((t["opened"] for t in service), default=None)
        hot = [
            b
            for b in ran
            if (w := f.wobble.get(b["id"]))
            and machine in f.limits
            and w["average"] > f.limits[machine]["limit"]
            and (not since or b["start"] > since)
        ]
        if len(hot) >= 2 and hot[-1] is ran[-1]:
            bad = [b for b in hot if failed(f, b["id"])]
            ahead = [b for b in line if not b["start"]]
            out.append(
                dict(
                    kind="service",
                    target=machine,
                    title=f"Service {machine}",
                    reason=f"{machine} was over its vibration limit in its last {len(hot)} batches, and "
                    f"{len(bad)} of them failed. "
                    f"{len(ahead)} more batches are planned on it.",
                    sources=[f.limits[machine]["record"]]
                    + [f.wobble[b["id"]]["record"] for b in hot]
                    + [failed(f, b["id"])["record"] for b in bad],
                )
            )
    for lot in f.lots.values():
        made = [b for b in f.batches.values() if b["lot"] == lot["id"]]
        checked = [b for b in made if f.reports.get(b["id"])]
        bad = [b for b in checked if failed(f, b["id"]) and why_failed(f, b["id"])["kind"] == "bad_lot"]
        ahead = [b for b in made if not b["start"]]
        if len(bad) >= 2 and ahead:
            out.append(
                dict(
                    kind="block_lot",
                    target=lot["id"],
                    title=f"Stop using lot {lot['id']}",
                    reason=f"{len(bad)} of {len(checked)} checked batches from this lot failed, and "
                    f"{len(ahead)} planned batches still use it.",
                    sources=[lot["record"]]
                    + [failed(f, b["id"])["record"] for b in bad]
                    + [b["record"] for b in ahead],
                )
            )
    for b in f.batches.values():
        if failed(f, b["id"]) and not passed(f, b["id"]):
            hit = [p["order"] for p in f.orders_of.get(b["id"], []) if not f.orders[p["order"]]["shipped"]]
            if hit:
                word = "order waits" if len(hit) == 1 else "orders wait"
                out.append(
                    dict(
                        kind="review",
                        target=b["id"],
                        title=f"Review batch {b['id']}",
                        reason=f"It failed its check on {show(failed(f, b['id'])['at'])} and has not passed "
                        f"since. {len(hit)} {word} for it: {', '.join(hit)}.",
                        sources=[failed(f, b["id"])["record"], b["record"]] + [f.orders[o]["record"] for o in hit],
                    )
                )
    return out
