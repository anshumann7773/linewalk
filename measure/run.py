"""Compare Linewalk with the hidden truth, on factories it was never adjusted on.

    python -m measure.run            matching, affected orders, causes, sources (about a minute)
    python -m measure.run questions  choosing the right tool; add LLM_URL to test a model

Seeds 1 and 2 were used while building. The numbers here come from seeds 100 to 119.
"""

import json
import os
import re
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path

import yaml

from demo_factory.export import AALBACH, PUNE, write
from linewalk import ask, db, importer, read, trace
from linewalk.match import machine_key, tidy
from linewalk.people import PEOPLE
from linewalk.replay import Replay

HERE = Path(__file__).parent
SEEDS = range(100, 120)


def file_instead_of_api(source, pause):
    rows = json.loads((FOLDER / source["path"]).read_text())[source["rows"]]
    return [(f"ticket {r[source['key']]}", r) for r in rows], 1


def clean_start(factory):
    with db.as_importer() as c:
        c.execute(
            "truncate factory, record, source_run, orders, batches, lots, parts, inspections, tickets, "
            "readings, manual_pages, "
            "problems, decisions, actions, answers restart identity"
        )


def load(factory):
    with db.as_person([factory]) as c:
        return trace.load(c, factory)


def only_exact(f):
    """What a plain join of the tables would know: no tidying, no corrections, no remarks."""
    f.reports = {b: kept for b, r in f.reports.items() if (kept := [x for x in r if x["how"] == "exact"])}
    f.parts_of = {o: kept for o, r in f.parts_of.items() if (kept := [x for x in r if x["how"] == "exact"])}
    f.orders_of = {b: kept for b, r in f.orders_of.items() if (kept := [x for x in r if x["how"] == "exact"])}
    f.waiting = {}
    return f


def score_causes(f, truth):
    out = Counter()
    for order, real in truth["causes"].items():
        cause = trace.explain(f, order)["cause"]
        if not cause:
            out["no cause named"] += 1
            continue
        said = "unknown" if cause["kind"] == "unknown" else f"{cause['kind']}:{cause['about']}"
        out[
            "biggest cause"
            if real.get(said, -1) >= max(real.values()) - 0.05
            else "a real cause, not the biggest"
            if said in real
            else "wrong"
        ] += 1
    return out


def score_affected(f, truth):
    out = Counter()
    for batch in truth["failed"]:
        real = set(truth["affected"].get(batch, []))
        a = trace.affected(f, batch)
        sure, maybe = {x["order"] for x in a["sure"]}, {x["order"] for x in a["maybe"]}
        out += Counter(
            real=len(real), said=len(sure), right=len(sure & real), maybe=len(maybe), maybe_right=len(maybe & real)
        )
    return out


def score_sources(f, truth, ids, c):
    """Does every name in a statement appear in the rows it cites, and are cited reports really about that batch?"""
    out = Counter()
    for order in truth["causes"]:
        for s in trace.explain(f, order)["steps"]:
            rows = c.execute("select source, key, raw from record where id = any(%s)", [s["sources"]]).fetchall()
            values = [str(v) for r in rows for v in r["raw"].values()]
            words = {w for v in values for w in [v, *re.split(r"[\s,;+]+", v)]}
            known = {tidy(w, p) for w in words for p in ids.values()} | {machine_key(w) for w in words}
            names = re.findall(r"\b(?:SO-\d{5}|B-\d{4}|L-\d{4}|A\d{5}|CH/26/\d{4}|LS\d{4})\b", s["text"])
            if s["kind"] in ("wear", "stop"):
                names.append(machine_key(s["about"]))
            out["statements"] += 1
            out["all names found in the cited rows"] += all(n in known for n in names)
            if s.get("failed_batch"):
                same_lot = {b["id"] for b in f.batches.values() if b["lot"] == f.batches[s["failed_batch"]]["lot"]}
                for r in rows:
                    if r["source"] == "inspections":
                        out["reports cited"] += 1
                        out["reports that are really about these batches"] += truth["links"][r["key"]] in same_lot | {
                            s["failed_batch"]
                        }
    return out


OPEN = (
    "select p.suggestion, p.choices, r.key from problems p join record r on r.id = p.record where "
    "p.factory = %s and kind = 'which batch'"
)


def score_replay(f, truth):
    """Does the ranking agree with the simulator, and do the warnings come true?"""
    r, out = Replay(f), Counter()
    real = truth["costs"]
    if real and r.problems:
        ranked = sorted(real, key=lambda k: -real[k])
        said = [p.key for p in r.problems]
        out += Counter(
            {
                "factories": 1,
                "costliest problem right": real.get(said[0], 0) == real[ranked[0]],
                "costliest problem among the first three": any(real.get(k, 0) == real[ranked[0]] for k in said[:3]),
            }
        )
    warned, will = {w["order"] for w in r.warnings()}, set(truth["will be late"])

    def behind(p):  # what a careful person sees without a replay
        b = f.batches[p["batch"]]
        return b["plan_start"] < f.now and not b["start"] or trace.failed(f, b["id"]) and not trace.passed(f, b["id"])

    simple = {
        o["id"]
        for o in f.orders.values()
        if not o["shipped"] and not trace.late_days(f, o) and any(behind(p) for p in f.parts_of.get(o["id"], []))
    }
    return out + Counter(
        {
            "will be late": len(will),
            "warned": len(warned),
            "warned and late": len(warned & will),
            "a batch is behind or failed": len(simple),
            "behind or failed, and late": len(simple & will),
        }
    )


def score_matching(factory, truth):
    out = Counter()
    with db.as_importer() as c:
        for r in c.execute(
            "select i.id, i.batch, i.how, r.key from inspections i join record r on r.id = i.record where "
            "i.factory = %s",
            [factory],
        ):
            out["reports"] += 1
            out["exact"] += r["how"] == "exact"
            out["matched"] += r["batch"] is not None
            out["matched wrongly"] += r["batch"] is not None and r["batch"] != truth["links"][r["key"]]
        for p in c.execute(OPEN, [factory]):
            out["asked"] += 1
            out["one suggestion"] += p["suggestion"] is not None
            out["suggestion right"] += p["suggestion"] == truth["links"][p["key"]]
            out["answer among the choices"] += truth["links"][p["key"]] in p["choices"]
    return out


def person_answers(factory, truth):
    """A careful person who picks the right batch whenever it is offered, and nothing otherwise."""
    with db.as_importer() as c:
        for p in c.execute(OPEN, [factory]).fetchall():
            real = truth["links"][p["key"]]
            c.execute(
                "insert into decisions (factory, source, key, value, person) values (%s, 'inspections', %s, "
                "%s, 'test')",
                [factory, p["key"], real if real in p["choices"] else None],
            )
        importer.build(c, factory, read.mapping(factory), FOLDER)


def factories():
    result = {}
    for plant in (PUNE, AALBACH):
        name, ids = plant["id"], read.mapping(plant["id"])["ids"]
        sums = {
            k: Counter()
            for k in (
                "matching",
                "affected",
                "affected, plain join",
                "causes",
                "causes, plain join",
                "causes, after a person answered",
                "sources",
                "replay",
            )
        }
        seconds = []
        for seed in SEEDS:
            truth = write(FOLDER, plant, seed)
            clean_start(name)
            begin = time.perf_counter()
            importer.bring_in(name, FOLDER)
            seconds.append(time.perf_counter() - begin)
            f = load(name)
            sums["matching"] += score_matching(name, truth)
            sums["affected"] += score_affected(f, truth)
            sums["causes"] += score_causes(f, truth)
            sums["replay"] += score_replay(f, truth)
            with db.as_importer() as c:
                sums["sources"] += score_sources(f, truth, ids, c)
            f = only_exact(f)
            sums["affected, plain join"] += score_affected(f, truth)
            sums["causes, plain join"] += score_causes(f, truth)
            person_answers(name, truth)
            sums["causes, after a person answered"] += score_causes(load(name), truth)
        result[name] = {k: dict(sorted(v.items())) for k, v in sums.items()} | {
            "slowest import in seconds": round(max(seconds), 2)
        }
    lines = [
        x
        for x in (read.FACTORIES / "aalbach.yaml").read_text().splitlines()
        if x.strip() and not x.strip().startswith("#")
    ]
    result["second factory"] = {"lines of settings": len(lines)}
    return result


def questions():
    write(FOLDER, PUNE, 100)
    clean_start("pune")
    importer.bring_in("pune", FOLDER)
    f, ids = load("pune"), read.mapping("pune")["ids"]
    late = [o for o in f.orders.values() if trace.late_days(f, o) and o["id"] in f.parts_of]
    bad = [b for b in f.batches if trace.failed(f, b)]
    model, summaries = bool(os.environ.get("LLM_URL")), 8
    result = {}
    for group, tools in yaml.safe_load((HERE / "questions.yaml").read_text()).items():
        out = result[group] = (
            {"questions": 0, "rules alone": 0} | ({"rules, then model": 0} if model else {}) | {"wrong": []}
        )
        for i, (text, want) in enumerate((q, tool) for tool, qs in tools.items() for q in qs):
            o, b = late[i % len(late)]["id"], bad[i % len(bad)]
            q = text.format(
                order=o,
                order_plain=o[-5:],
                batch=b,
                batch_plain=b[-4:],
                lot=f.batches[b]["lot"],
                machine=f.batches[b]["machine"],
            )
            names = ask.find_names(q, f, ids)
            out["questions"] += 1
            out["rules alone"] += ask.by_rules(q, names) == want
            said, by = ask.choose(q, names)
            if model:
                out["rules, then model"] += said == want
            if said != want:
                out["wrong"].append(f"{q} -> {said} ({by}), expected {want}")
            if model and group == "fresh" and want != "cannot_answer" and i % 3 == 0 and summaries:
                summaries -= 1
                with db.as_person(["pune"]) as c:
                    facts = ask.TOOLS[want](f, names.get(ask.NEEDS.get(want), q), PEOPLE["meera"], c)
                kept, dropped = ask.checked(ask.summarise(q, facts), facts)
                result.setdefault("summaries", []).append(
                    dict(question=q, kept=[k["text"] for k in kept], dropped=dropped)
                )
    return result


if __name__ == "__main__":
    what = "questions" if "questions" in sys.argv else "factories"
    with tempfile.TemporaryDirectory() as folder:
        FOLDER = Path(folder)
        read.fetch_api = file_instead_of_api
        db.make_tables()
        result = questions() if what == "questions" else factories()
        db.pool().close()
    name = (
        what
        if what == "factories" or not os.environ.get("LLM_URL")
        else f"questions-{os.environ.get('LLM_NAME', 'model')}"
    )
    (HERE / "results").mkdir(exist_ok=True)
    (HERE / "results" / f"{name}.json").write_text(json.dumps(result, indent=1, ensure_ascii=False) + "\n")
    print(json.dumps(result, indent=1, ensure_ascii=False))
