"""A small simulated factory where every cause of a late order is known.

All luck is drawn once, up front. `run` then plays the plan forward without any
randomness, so the same factory can be played again with one problem removed.
If an order arrives earlier without that problem, the problem was a real cause.
"""

import random
from dataclasses import dataclass, field

HORIZON = 100  # days that are planned
TODAY = 70  # the day on which the manager opens the app


@dataclass
class Lot:
    n: int
    supplier: int
    material: int
    due: float
    late: float
    bad: bool


@dataclass
class Batch:
    n: int
    machine: int
    product: int
    lot: int
    qty: int
    plan_start: float
    hours: float
    luck: tuple
    rework: float

    @property
    def plan_end(self):
        return self.plan_start + self.hours / 24


@dataclass
class Order:
    n: int
    customer: int
    product: int
    qty: int
    value: int
    due: float
    parts: list  # (batch number, quantity)
    carrier: float


@dataclass
class World:
    seed: int
    lots: dict
    batches: dict
    orders: dict
    stops: list  # (machine, start day, length in days)
    wear: list  # (machine, start day, day of the planned service)
    machines: int
    problems: dict = field(default_factory=dict)  # name -> day it began


@dataclass
class Ran:
    start: dict
    finish: dict
    checked: dict
    failed: dict  # batch -> what made it fail
    release: dict
    ship: dict


def calendar(day):
    """Whole days, changing at midnight (day 0 begins at 06:00)."""
    return int(day + 0.25)


def make_world(seed, machines=6, products=6, materials=3, suppliers=5, customers=14):
    rng = random.Random(seed)
    lots, number = {}, 100
    for material in range(materials):
        makers = [s for s in range(suppliers) if s % materials == material]
        day = -8.0
        while day < HORIZON:
            number += rng.randint(1, 3)
            late = rng.uniform(3, 8) if rng.random() < 0.13 else rng.uniform(-1, 0.3)
            lots[number] = Lot(number, rng.choice(makers), material, day, late, rng.random() < 0.13)
            day += rng.uniform(4, 7)

    batches, number = {}, 2000
    plans = []
    for machine in range(machines):
        day = rng.uniform(0, 1)
        while day < HORIZON:
            hours = rng.uniform(14, 34)
            plans.append((day, machine, hours))
            day += hours / 24 + rng.choice([0.1, 0.3, 0.6, 1.0])
    for day, machine, hours in sorted(plans):
        number += rng.randint(1, 4)
        product = rng.choice([machine % products, (machine + 1) % products])
        ready = [x for x in lots.values() if x.material == product % materials and x.due < day - 0.5]
        lot = max(ready, key=lambda x: x.due)
        luck = (rng.random(), rng.random(), rng.random())
        batches[number] = Batch(
            number, machine, product, lot.n, rng.randrange(80, 260, 10), day, hours, luck, rng.uniform(3.5, 7)
        )

    orders, number = {}, 41000
    left = {n: b.qty for n, b in batches.items()}
    for product in range(products):
        queue = [n for n, b in sorted(batches.items()) if b.product == product]
        while queue:
            want, parts = rng.randrange(60, 380, 20), []
            while want and queue:
                take = min(want, left[queue[0]])
                parts.append((queue[0], take))
                left[queue[0]] -= take
                want -= take
                if not left[queue[0]]:
                    queue.pop(0)
            number += 1
            due = max(batches[n].plan_end for n, _ in parts) + rng.uniform(2.2, 4)
            carrier = rng.uniform(3, 6) if rng.random() < 0.04 else 0
            qty = sum(q for _, q in parts)
            orders[number] = Order(
                number, rng.randrange(customers), product, qty, qty * rng.randrange(900, 2400, 50), due, parts, carrier
            )
    # Order numbers follow the due date, as they roughly do in a real system.
    for new, old in zip(sorted(orders), sorted(orders.values(), key=lambda o: o.due)):
        old.n = new
    orders = {o.n: o for o in sorted(orders.values(), key=lambda o: o.n)}

    stops = [
        (m, rng.uniform(4, HORIZON), rng.uniform(1.2, 4)) for m in range(machines) for _ in range(rng.choice([1, 2]))
    ]
    # One machine is always wearing out today, so there is something to act on.
    worn = rng.sample(range(machines), 3)
    wear = [(worn[0], TODAY - rng.uniform(9, 14), HORIZON + 1)]
    for m in worn[1:]:
        begin = rng.uniform(5, 45)
        wear.append((m, begin, begin + rng.uniform(8, 14)))

    world = World(seed, lots, batches, orders, stops, wear, machines)
    for lot in lots.values():
        if lot.late > 1:
            world.problems[f"late_lot:{lot.n}"] = lot.due
        if lot.bad:
            world.problems[f"bad_lot:{lot.n}"] = lot.due + lot.late
    for i, stop in enumerate(stops):
        world.problems[f"stop:{i}"] = stop[1]
    for i, episode in enumerate(wear):
        world.problems[f"wear:{i}"] = episode[1]
    for batch in batches.values():
        if batch.luck[2] < 0.03:
            world.problems[f"scrap:{batch.n}"] = batch.plan_start
    for order in orders.values():
        if order.carrier:
            world.problems[f"carrier:{order.n}"] = order.due
    return world


def run(world, without=frozenset(), serviced=None, blocked=None, repaired=None):
    """Play the plan. The manager's actions are `serviced` and `repaired` {machine: day} and `blocked` {lot: day}."""
    serviced, blocked = serviced or {}, blocked or {}
    free = dict.fromkeys(range(world.machines), -1.0)
    out = Ran({}, {}, {}, {}, {}, {})
    stops = [s for i, s in enumerate(stops_after(world, repaired)) if f"stop:{i}" not in without]
    wear = [w for i, w in enumerate(world.wear) if f"wear:{i}" not in without]
    for b in sorted(world.batches.values(), key=lambda b: b.plan_start):
        lot = world.lots[b.lot]
        late = 0 if f"late_lot:{lot.n}" in without else lot.late
        start = max(b.plan_start, free[b.machine], lot.due + late + 0.2)
        mine = sorted(s for s in stops if s[0] == b.machine)
        for _, begin, length in mine:
            if begin <= start < begin + length:
                start = begin + length
        finish = start + b.hours / 24
        for _, begin, length in mine:
            if start < begin < finish:
                finish += length
        out.start[b.n], out.finish[b.n], free[b.machine] = start, finish, finish

        bad_lot = lot.bad and f"bad_lot:{lot.n}" not in without and start < blocked.get(lot.n, 1e9)
        # Wear needs two days before it spoils parts.
        worn = [w for w in wear if w[0] == b.machine and w[1] + 2 < start < min(w[2], serviced.get(b.machine, 1e9))]
        if bad_lot and b.luck[0] < 0.75:
            out.failed[b.n] = "bad_lot"
        elif worn and b.luck[1] < 0.6:
            out.failed[b.n] = "wear"
        elif b.luck[2] < 0.03 and f"scrap:{b.n}" not in without:
            out.failed[b.n] = "scrap"
        out.checked[b.n] = finish + 0.2
        out.release[b.n] = finish + 0.2 + (b.rework if b.n in out.failed else 0)
    for o in world.orders.values():
        extra = 0 if f"carrier:{o.n}" in without else o.carrier
        out.ship[o.n] = max(out.release[n] for n, _ in o.parts) + 1 + extra
    return out


def stops_after(world, repaired):
    """An urgent repair ends a running stop within a day."""
    out = []
    for machine, begin, length in world.stops:
        day = (repaired or {}).get(machine)
        out.append(
            (
                machine,
                begin,
                min(length, day + 1 - begin) if day is not None and begin <= day < begin + length else length,
            )
        )
    return out


def true_costs(world, orders, today=TODAY, since=21, **actions):
    """How many late days each problem really cost, over the recent orders. This checks the ranking."""
    base = run(world, **actions)

    def late(ran, o):
        return max(0, calendar(min(ran.ship[o.n], today)) - calendar(o.due))

    recent = [o for o in world.orders.values() if o.n in orders and o.due >= today - since]
    out = {}
    for problem, day in world.problems.items():
        if day < today:
            other = run(world, {problem}, **actions)
            out[problem] = sum(max(0, late(base, o) - late(other, o)) for o in recent)
    return {k: v for k, v in out.items() if v}


def true_causes(world, today=TODAY, **actions):
    """For each late order: how many days each problem really cost.

    A problem counts as a cause in two cases: the order would have left earlier without it,
    or it would have delayed the order even if nothing else had gone wrong. The second case
    matters when two problems hit at once, because removing only one of them changes nothing.
    """
    base = run(world, **actions)
    late = [o for o in world.orders.values() if calendar(min(base.ship[o.n], today)) > calendar(o.due)]
    known = [p for p, day in world.problems.items() if day < today]
    everything = set(world.problems)
    clean = run(world, everything, **actions)
    causes = {o.n: {} for o in late}
    for problem in known:
        without = run(world, {problem}, **actions)
        alone = run(world, everything - {problem}, **actions)
        for o in late:
            cost = max(base.ship[o.n] - without.ship[o.n], alone.ship[o.n] - clean.ship[o.n])
            if cost > 0.5:
                causes[o.n][problem] = round(cost, 2)
    return base, causes
