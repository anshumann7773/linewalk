from datetime import datetime, timedelta

import pytest

from linewalk.ask import checked
from linewalk.match import batches_in_note, machine_key, match_reports, one_slip, tidy

NOON = datetime(2026, 11, 1, 12)


@pytest.mark.parametrize("typed", ["B-2031", "b2031", " B 2031 ", "2031", "B-2O31"])
def test_spellings_of_one_batch(typed):
    assert tidy(typed, "B-{:04d}") == "B-2031"


def test_no_number_is_not_guessed():
    assert tidy("", "B-{:04d}") is None and tidy("see note", "B-{:04d}") is None


def test_german_numbers_use_the_last_part():
    assert tidy("CH/26/0412", "CH/26/{:04d}") == "CH/26/0412"


def test_machine_names():
    assert machine_key("CNC-04") == machine_key("cnc 4") == machine_key("Cnc04") != machine_key("CNC-14")


def test_one_slip():
    assert one_slip("B-2031", "B-2013") and one_slip("B-2031", "B-2037")
    assert not one_slip("B-2031", "B-2031") and not one_slip("B-2031", "B-3012")


def batch(name, machine="CNC-01", product="Impeller", finish=NOON):
    return {"id": name, "machine": machine, "product": product, "finish": finish}


def report(typed, key="r1", at=NOON + timedelta(hours=5), result="pass"):
    return {
        "key": key,
        "id": key,
        "typed": typed,
        "at": at,
        "result": result,
        "machine": "cnc 1",
        "product": "Impeller",
    }


def run(reports, *batches, decisions=None):
    ask = match_reports(reports, {b["id"]: b for b in batches}, "B-{:04d}", decisions or {})
    return ask


def test_a_number_that_does_not_exist_is_corrected():
    r = report("B-2013")
    assert run([r], batch("B-2031")) == [] and (r["batch"], r["how"]) == ("B-2031", "corrected")


def test_a_real_number_that_does_not_fit_goes_to_a_person():
    r = report("B-2013")
    ((_, suggestion, choices),) = run([r], batch("B-2031"), batch("B-2013", machine="MILL-05"))
    assert r["batch"] is None and suggestion == "B-2031" and choices == ["B-2013", "B-2031"]


def test_a_missing_number_goes_to_a_person_and_the_decision_is_used():
    r = report("")
    assert run([r], batch("B-2031"))[0][1] == "B-2031" and r["batch"] is None
    assert run([r], batch("B-2031"), decisions={"r1": "B-2031"}) == [] and r["how"] == "confirmed"


def test_batches_in_a_remark():
    known = {"B-2031": batch("B-2031"), "B-2040": batch("B-2040", product="Shaft")}
    assert batches_in_note("filled from b2O31 + 2040, call 98220", "Impeller", known, "B-{:04d}") == ["B-2031"]


FACTS = [{"text": "SO-41194 is 5 days late."}, {"text": "B-2613 failed on 07 Dec."}]


def test_a_summary_keeps_only_what_its_facts_say():
    kept, dropped = checked("SO-41194 is 5 days late [1]. B-2613 failed on 07 Dec [2]. It will ship tomorrow.", FACTS)
    assert len(kept) == 2 and dropped == ["It will ship tomorrow."]


@pytest.mark.parametrize(
    "text",
    [
        "[1] SO-41194 is 5 days late. [2] B-2613 failed on 07 Dec.",
        "[1]SO-41194 is 5 days late.\n[2]B-2613 failed on 07 Dec.",
        "SO-41194 is 5 days late. [1] B-2613 failed on 07 Dec. [2]",
    ],
)
def test_numbers_before_or_after_the_sentence(text):
    kept, dropped = checked(text, FACTS)
    assert [k["facts"] for k in kept] == [[1], [2]] and not dropped


def test_two_facts_in_one_mark():
    assert checked("SO-41194 is 5 days late and B-2613 failed [1, 2].", FACTS)[0][0]["facts"] == [1, 2]


@pytest.mark.parametrize(
    "text",
    [
        "SO-41194 is 6 days late [1].",
        "SO-41195 is 5 days late [1].",
        "SO-41194 is 5 days late [2].",
        "SO-41194 is 5 days late [7].",
    ],
)
def test_a_changed_number_or_a_wrong_source_is_dropped(text):
    assert checked(text, FACTS)[0] == []
