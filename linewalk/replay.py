"""Play the recorded weeks again, with one problem taken out.

Tracing explains one order. Replaying answers the bigger questions: which single problem
costs the factory the most, and which open orders are going to be late next?

The replay uses only records: the plan, the lots' arrivals, machine stops, run times and
quality holds. Whatever it cannot explain stays in as an unexplained wait.
"""

from dataclasses import dataclass, field
from datetime import timedelta
from statistics import median

from .trace import DAY, days, failed, late_days, length, passed, show, why_failed

NONE = timedelta(0)
WINDOW = 21  # the ranking looks at orders promised in the last three weeks, and at those still open


@dataclass
class Problem:
    kind: str
    about: str
    text: str
    sources: list
    began: object
    stops: list = field(default_factory=list)
    batches: set = field(default_factory=set)
    cost: float = 0
    orders: dict = field(default_factory=dict)  # order -> days it lost

    @property
    def key(self):
        return f"{self.kind}:{self.about}" + (f":{self.stops[0]['id']}" if self.stops else "")


@dataclass
class Played:
    start: dict
    finish: dict
    ready: dict
    ship: dict


class Replay:
    def __init__(self, f):
        self.f = f
        holds = [days(passed(f, b)["at"] - failed(f, b)["at"]) for b in f.batches if failed(f, b) and passed(f, b)]
        checks = [
            days(r[0]["at"] - f.batches[b]["finish"])
            for b, r in f.reports.items()
            if f.batches[b]["finish"] and r[0]["at"] >= f.batches[b]["finish"]
        ]
        self.usual_hold = median(holds) * DAY if holds else 5 * DAY
        self.usual_check = median(checks) * DAY if checks else DAY / 4
        self.stops = {m: [t for t in ts if t["kind"] == "stop"] for m, ts in f.tickets.items()}
        self.came = {lot["id"]: self._arrival(lot) for lot in f.lots.values()}
        self.extra = {}
        self.base = self._play(learn=True)
        self.problems = self._problems()

    def _arrival(self, lot):
        if lot["received"]:
            return lot["received"]
        first = min((b["start"] for b in self.f.batches.values() if b["lot"] == lot["id"] and b["start"]), default=None)
        if first:  # it was used, so it had arrived; nobody wrote down when
            return max(lot["due"], first - DAY / 4)
        return max(lot["due"], self.f.now) if lot["due"] < self.f.now else lot["due"]

    def _through(self, begin, work, stops):
        """When is `work` done if the machine stands still during `stops`?"""
        for t in stops:
            end = t["closed"] or max(self.f.now, t["opened"]) + DAY / 2  # an open stop: assume half a day more
            if t["opened"] <= begin < end:
                begin = end
        finish = begin + work
        for t in stops:
            if begin < t["opened"] < finish:
                finish += (t["closed"] or self.f.now + DAY / 2) - t["opened"]
        return begin, finish

    def _play(self, without=None, learn=False):
        f, out = self.f, Played({}, {}, {}, {})
        gone = {t["id"] for t in without.stops} if without else set()
        for machine, line in f.queue.items():
            free = None
            stops = [t for t in self.stops.get(machine, []) if t["id"] not in gone]
            for b in line:
                work = b["plan_end"] - b["plan_start"]
                lot = f.lots.get(b["lot"])
                came = self.came.get(b["lot"])
                if without and without.kind == "late_lot" and without.about == b["lot"]:
                    came = lot["due"]
                begin = max(x for x in (b["plan_start"], free, came) if x)
                if not b["start"]:
                    begin = max(begin, f.now)
                begin, finish = self._through(begin, work, stops)
                if learn:
                    late_start = (b["start"] - begin) if b["start"] else NONE
                    longer = (b["finish"] - b["start"] - (finish - begin)) if b["finish"] and b["start"] else NONE
                    self.extra[b["id"]] = late_start, longer
                wait, longer = self.extra[b["id"]]
                moved = max(wait, min(NONE, b["plan_start"] - begin))
                begin, finish = begin + moved, finish + moved + longer
                out.start[b["id"]], out.finish[b["id"]], free = begin, finish, finish
                out.ready[b["id"]] = finish + self._hold(b, without)
        for o in f.orders.values():
            ready = [out.ready[p["batch"]] for p in f.parts_of.get(o["id"], [])]
            if ready:
                out.ship[o["id"]] = max(ready) + f.normal_wait * DAY
        return out

    def _hold(self, b, without):
        bad, ok = failed(self.f, b["id"]), passed(self.f, b["id"])
        if bad and b["finish"] and not (without and b["id"] in without.batches):
            return (
                max(ok["at"], bad["at"]) - b["finish"]
                if ok
                else max(bad["at"] + self.usual_hold, self.f.now) - b["finish"]
            )
        if ok and not bad and b["finish"] and ok["at"] > b["finish"]:
            return ok["at"] - b["finish"]
        return self.usual_check

    def _problems(self):
        f, found = self.f, {}
        for lot in f.lots.values():
            used = [b for b in f.batches.values() if b["lot"] == lot["id"]]
            came = self.came[lot["id"]]
            if came > lot["due"] + DAY and any(b["plan_start"] < came for b in used):
                p = Problem(
                    "late_lot",
                    lot["id"],
                    f"Lot {lot['id']} from {lot['supplier']} was promised for {show(lot['due'])} and "
                    + (
                        f"arrived {show(lot['received'])}."
                        if lot["received"]
                        else f"was first used {show(came)}."
                        if came < f.now
                        else "has not arrived."
                    ),
                    [lot["record"]],
                    lot["due"],
                )
                found[p.key] = p
        for machine, stops in self.stops.items():
            for t in stops:
                p = Problem(
                    "stop",
                    machine,
                    f"{machine} stood still from {show(t['opened'])} to "
                    f"{show(t['closed']) if t['closed'] else 'today'}: {t['text']}.",
                    [t["record"]],
                    t["opened"],
                    stops=[t],
                )
                found[p.key] = p
        for b in f.batches:
            bad = failed(f, b)
            if not bad or not f.batches[b]["finish"]:
                continue
            why = why_failed(f, b)
            p = found.setdefault(f"{why['kind']}:{why['about']}", Problem(why["kind"], why["about"], "", [], bad["at"]))
            p.batches.add(b)
            p.began = min(p.began, bad["at"])
            p.sources += [s for s in why["sources"] if s not in p.sources]
        for p in found.values():
            if p.batches:
                n = len(p.batches)
                many = f"{n} batches" if n > 1 else "1 batch"
                who = f" ({f.lots[p.about]['supplier']})" if p.about in f.lots else ""
                p.text = {
                    "bad_lot": f"{many} made from lot {p.about}{who} failed the quality check.",
                    "wear": f"{many} failed while {p.about} shook more than its manual allows.",
                    "scrap": f"{p.about} failed its check and no record says why.",
                }[p.kind]
        for p in found.values():
            self._price(p)
        return sorted((p for p in found.values() if p.cost > 0), key=lambda p: -p.cost)

    def without(self, key):
        p = next((p for p in self.problems if p.key == key), None)
        return p and self._play(p)

    def _price(self, p):
        other = self._play(p)
        for o in self.f.orders.values():
            if o["id"] not in other.ship or not o["due"] or o["due"] < self.f.now - WINDOW * DAY:
                continue
            late = late_days(self.f, o)
            if not late:
                continue
            # An open order has not left, whatever the replay thinks, so its shift counts from today at the earliest.
            left = (o["shipped"] or max(self.base.ship[o["id"]], self.f.now)) - (
                self.base.ship[o["id"]] - other.ship[o["id"]]
            )
            # Late days are counted up to today, for the real past and for the replayed one.
            saved = late - max(0, (min(left, self.f.now).date() - o["due"].date()).days)
            if saved > 0:
                p.orders[o["id"]] = saved
        p.cost = sum(p.orders.values())

    def warnings(self):
        """Open orders that are not late yet but will be, unless something changes."""
        out = []
        for o in self.f.orders.values():
            if o["shipped"] or not o["due"] or late_days(self.f, o) or o["id"] not in self.base.ship:
                continue
            will = (self.base.ship[o["id"]].date() - o["due"].date()).days
            if will > 0:
                slowest = max((p["batch"] for p in self.f.parts_of[o["id"]]), key=lambda b: self.base.ready[b])
                text = (
                    f"{o['id']} is promised for {show(o['due'])} but will probably leave on "
                    f"{show(self.base.ship[o['id']])}, {length(will)} late. "
                    f"It waits for {slowest}."
                )
                out.append(
                    dict(
                        order=o["id"],
                        due=o["due"],
                        expected=self.base.ship[o["id"]],
                        late=will,
                        batch=slowest,
                        text=text,
                        sources=[o["record"], self.f.batches[slowest]["record"]],
                    )
                )
        return sorted(out, key=lambda w: (w["due"], -w["late"]))
