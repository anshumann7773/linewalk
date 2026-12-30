"""The whole app, on real Postgres, with a maintenance system that fails 3 times in 10."""

from demo_factory import maintenance_api
from linewalk import db, importer, read


def late(as_, factory="pune", person="meera"):
    return as_(person, "GET", f"/{factory}/today").json()["late"]


def test_the_story_from_late_order_to_review_ticket(as_):
    first = late(as_)[0]
    order = as_("meera", "GET", f"/pune/orders/{first['id']}").json()
    assert order["cause"]["kind"] == "bad_lot"
    batch = order["cause"]["failed_batch"]
    touched = as_("meera", "GET", "/pune/batch", params={"id": batch}).json()
    assert first["id"] in [s["order"] for s in touched["sure"]]
    rows = as_("meera", "GET", "/pune/records", params={"ids": ",".join(map(str, order["cause"]["sources"]))}).json()
    assert {"inspections", "batches", "deliveries"} <= {r["source"] for r in rows}
    made = as_("ravi", "POST", "/pune/actions", json={"kind": "review", "target": batch})
    assert made.status_code == 200 and made.json()["status"] == "waiting"
    assert as_("ravi", "POST", "/pune/actions", json={"kind": "review", "target": batch}).status_code == 409
    done = as_("meera", "POST", f"/pune/actions/{made.json()['id']}", json={"yes": True}).json()
    assert done["status"] == "approved" and done["decided_by"] == "meera"
    assert as_("meera", "POST", f"/pune/actions/{made.json()['id']}", json={"yes": False}).status_code == 409


def test_every_ticket_arrives_although_the_api_fails_and_repeats(web, tickets_on_disk):
    with db.as_importer() as c:
        got = c.execute("select count(*) as n from tickets where factory = 'pune'").fetchone()["n"]
        tries = c.execute(
            "select tries from source_run where factory = 'pune' and source = 'maintenance' order by id desc"
        ).fetchone()["tries"]
    assert got == len(tickets_on_disk()) and tries >= 2


def test_a_source_that_is_down_keeps_its_last_rows(as_, monkeypatch):
    def broken(*_):
        raise ConnectionError("down")

    before = as_("meera", "GET", "/pune/today").json()
    monkeypatch.setattr(read, "fetch_api", broken)
    importer.bring_in("pune", importer.data_folder() / "pune")
    after = as_("meera", "GET", "/pune/today").json()
    assert [s["source"] for s in after["sources"] if not s["ok"]] == ["maintenance"] and after["late"] == before["late"]
    monkeypatch.undo()
    importer.bring_in("pune", importer.data_folder() / "pune", pause=0)


def test_importing_twice_changes_nothing(web):
    again = importer.bring_in("aalbach", importer.data_folder() / "aalbach")
    assert all(s["ok"] and s["changed"] == 0 for s in again)


def test_an_approved_service_is_sent_exactly_once(as_):
    maintenance_api.app.state.created.clear()
    maintenance_api.app.state.failure = 0.5
    a = as_("meera", "POST", "/pune/actions", json={"kind": "service", "target": "MILL-05"}).json()
    sent = as_("meera", "POST", f"/pune/actions/{a['id']}", json={"yes": True}).json()["sent_as"]
    for _ in range(5):
        sent = as_("meera", "POST", f"/pune/actions/{a['id']}/send").json()["sent_as"] or sent
    maintenance_api.app.state.failure = 0.3
    assert sent and len(maintenance_api.app.state.created) == 1


def test_people_see_only_their_factories(as_, web):
    assert as_("ravi", "GET", "/aalbach/today").status_code == 404
    assert [f["id"] for f in as_("jonas", "GET", "/me").json()["factories"]] == ["aalbach"]
    assert web.get("/api/pune/today").status_code == 401
    assert web.get("/api/pune/today", headers={"Authorization": "Bearer x.y"}).status_code == 401


def test_the_database_itself_refuses_other_factories(web):
    with db.as_person(["pune"]) as c:
        assert {r["factory"] for r in c.execute("select factory from orders")} == {"pune"}
        assert c.execute("select count(*) as n from record where factory = 'aalbach'").fetchone()["n"] == 0


def test_customers_and_prices_are_hidden_everywhere(as_):
    customer = late(as_)[0]["customer"]
    order = late(as_)[0]["id"]
    assert customer
    texts = [
        as_("ravi", "GET", path).text
        for path in ("/pune/today", f"/pune/orders/{order}", "/pune/records?ids=" + ",".join(map(str, range(1, 60))))
    ]
    texts.append(as_("ravi", "POST", "/pune/ask", json={"question": "Which orders are late?"}).text)
    names = {o["customer"] for o in late(as_)}
    assert not [n for n in names for t in texts if n in t]
    assert customer in as_("meera", "POST", "/pune/ask", json={"question": "Which orders are late?"}).text


def test_roles(as_):
    assert as_("lena", "POST", "/pune/actions", json={"kind": "review", "target": "B-2651"}).status_code == 403
    a = as_("ravi", "POST", "/pune/actions", json={"kind": "review", "target": "B-2651"}).json()
    assert as_("ravi", "POST", f"/pune/actions/{a['id']}", json={"yes": True}).status_code == 403
    assert as_("ravi", "POST", "/pune/move-on").status_code == 403
    assert (
        as_("meera", "POST", "/pune/actions", json={"kind": "service", "target": "CNC-01"}).status_code == 404
    )  # the data does not support it


def test_a_correction_changes_the_story_and_survives_the_next_import(as_):
    problems = as_("ravi", "GET", "/pune/problems").json()
    p = next(p for p in problems if p["suggestion"] == "B-2613")
    assert as_("ravi", "POST", "/pune/problems", json={"problem": p["id"], "value": "B-9999"}).status_code == 422
    assert as_("ravi", "POST", "/pune/problems", json={"problem": p["id"], "value": "B-2613"}).status_code == 200
    importer.bring_in("pune", importer.data_folder() / "pune", pause=0)
    batches = as_("meera", "GET", "/pune/orders/SO-41194").json()["batches"]
    assert next(b for b in batches if b["id"] == "B-2613")["passed"]
    assert p["id"] not in [x["id"] for x in as_("ravi", "GET", "/pune/problems").json()]


def test_questions(as_):
    def ask(text):
        return as_("meera", "POST", "/pune/ask", json={"question": text}).json()

    a = ask("why is so 41194 late?")
    assert a["tool"] == "why_late" and all(f["sources"] for f in a["facts"])
    assert "5.0 mm/s" in ask("What is the vibration limit for MILL-05?")["facts"][0]["text"]
    for kind, limit in (("drill", "4.0"), ("lathe", "4.5"), ("mill", "5.0")):
        assert f"limit: {limit} mm/s" in ask(f"What is the vibration limit of the {kind}?")["facts"][0]["text"]
    assert ask("Why is SO-99999 late?")["facts"] == []
    assert "only answer" in ask("What is the capital of France?")["message"]
    assert (
        as_("meera", "POST", f"/pune/answers/{a['id']}", json={"helpful": False, "comment": "too long"}).status_code
        == 200
    )
    assert as_("ravi", "POST", f"/pune/answers/{a['id']}", json={"helpful": True}).status_code == 404


def test_a_machine_that_stands_still_can_be_repaired(as_):
    floor = as_("meera", "GET", "/pune/floor").json()
    still = {m["id"] for m in floor["machines"] if any(end is None for _, end, _ in m["stops"])}
    offered = {a["target"] for a in as_("meera", "GET", "/pune/today").json()["advice"] if a["kind"] == "repair"}
    assert still and still == offered


def test_time_moves_on_and_the_service_is_measured(as_):
    """Runs last: it changes the pretend factory."""
    out = as_("meera", "POST", "/pune/move-on").json()
    assert out["late_with"] <= out["late_without"]
    service = next(a for a in as_("meera", "GET", "/pune/actions").json()["actions"] if a["kind"] == "service")
    before, after = service["measured"]["before"], service["measured"]["after"]
    assert after["checked"] and after["failed"] / after["checked"] < before["failed"] / before["checked"]
