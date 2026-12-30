"""The ranking of problems, the weeks without one of them, and the feed for the 3D factory."""

import math

import pytest


@pytest.fixture(params=["pune", "aalbach"])
def floor(request, as_):
    person = "meera" if request.param == "pune" else "jonas"
    return as_(person, "GET", f"/{request.param}/floor").json()


def late(floor, order, ship):
    return max(0, math.floor(min(floor["now"], ship)) - math.floor(order["due"]))


def test_the_cost_of_a_problem_is_what_the_two_replays_show(floor):
    orders = {o["id"]: o for o in floor["orders"]}
    assert floor["problems"]
    for p in floor["problems"]:
        happened = sum(late(floor, orders[i], orders[i]["ship"]) for i in p["orders"])
        without = sum(late(floor, orders[i], p["other"]["orders"].get(i, orders[i]["ship"])) for i in p["orders"])
        assert happened - without == p["cost"] > 0, p["key"]


def test_problems_come_most_expensive_first_with_their_records(floor):
    costs = [p["cost"] for p in floor["problems"]]
    assert costs == sorted(costs, reverse=True)
    assert all(p["sources"] and p["text"] for p in floor["problems"])


def test_taking_a_problem_out_never_makes_an_order_later(floor):
    ship = {o["id"]: o["ship"] for o in floor["orders"]}
    assert all(sooner <= ship[i] for p in floor["problems"] for i, sooner in p["other"]["orders"].items())


def test_crates_move_forward_in_time(floor):
    for b in floor["batches"]:
        assert b["start"] < b["finish"] <= b["ready"], b["id"]
        assert b["failed"] is None or b["finish"] <= b["failed"] <= b["ready"], b["id"]


def test_warnings_are_only_about_orders_that_are_not_late_yet(floor):
    orders = {o["id"]: o for o in floor["orders"]}
    for w in floor["warnings"]:
        assert not orders[w["order"]]["left"] and orders[w["order"]]["late"] == 0 and w["late"] > 0


def test_the_feed_holds_no_customers_and_no_prices(as_):
    text = as_("ravi", "GET", "/pune/floor").text.lower()
    assert "customer" not in text and "price" not in text and "value" not in text
