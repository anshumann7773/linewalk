import csv
from datetime import UTC, datetime
from pathlib import Path

from demo_factory.export import PUNE, write
from demo_factory.world import make_world, run, true_causes
from linewalk import read
from linewalk.trace import DAY, Factory, batch_steps


def test_same_seed_same_factory():
    assert true_causes(make_world(5))[1] == true_causes(make_world(5))[1]


def test_without_any_problem_no_order_is_late():
    w = make_world(5)
    ran = run(w, set(w.problems))
    slow = [o.n for o in w.orders.values() if ran.ship[o.n] > o.due + 1]
    assert not ran.failed and len(slow) < len(w.orders) * 0.02


def test_later_exports_keep_earlier_reports(tmp_path):
    def reports(today):
        write(tmp_path, PUNE, 3, today)
        return {r["report"]: r for r in csv.DictReader(open(tmp_path / "quality/inspections.csv"))}

    early, later = reports(70), reports(84)
    assert len(later) > len(early) and all(later[k] == v for k, v in early.items())


def test_truth_is_not_in_the_data_folder(tmp_path):
    truth = write(tmp_path, PUNE, 3)
    assert truth["causes"] and not [p for p in tmp_path.rglob("*") if "truth" in p.name]


def test_german_numbers_and_units():
    rules = read.mapping("aalbach")
    sensors = next(s for s in rules["sources"] if s["name"] == "sensors")
    row, bad = read.understand({"Zeit": "05.10.2026 06:00", "Anlage": "DM 11", "Wert": "0,1000"}, sensors, rules)
    assert round(row["vibration"], 2) == 2.54 and row["at"].month == 10 and not bad


def test_unreadable_values_are_reported():
    rules = read.mapping("pune")
    row, bad = read.understand({"order_no": "SO-1", "qty": "many"}, rules["sources"][0], rules)
    assert row["qty"] is None and bad == ["qty: many"]


def test_no_program_code_knows_a_factory():
    """A new factory is a settings file. Only the demo data and the demo sign-in may name one."""
    code = Path(read.__file__).parent
    named = {p.name for p in code.glob("*.py") if "aalbach" in p.read_text().lower() or "pune" in p.read_text().lower()}
    assert named == {"demo.py", "people.py"}


def test_a_stop_is_counted_once_when_several_batches_waited_for_it():
    noon = datetime(2026, 11, 1, 12, tzinfo=UTC)

    def batch(name, plan, start):
        return dict(
            id=name,
            machine="M1",
            lot="L1",
            plan_start=noon + plan * DAY,
            start=noon + start * DAY,
            finish=noon + (start + 0.9) * DAY,
        )

    line = [batch("B1", 0, 3), batch("B2", 1, 3.9), batch("B3", 2, 4.8)]
    stop = dict(kind="stop", opened=noon, closed=noon + 3 * DAY, text="drive fault", record=1)
    f = Factory(
        "x",
        noon + 9 * DAY,
        {},
        {b["id"]: b | {"record": 9} for b in line},
        {},
        {},
        {},
        {},
        {"M1": [stop]},
        {},
        {},
        {},
        {},
        1.0,
    )
    f.queue["M1"] = list(f.batches.values())
    steps = batch_steps(f, dict(id="B3", failed=None, finish=None), noon + 6 * DAY)
    assert len(steps) == 1 and steps[0]["days"] <= 3
