import logging
import os
from contextlib import asynccontextmanager
from dataclasses import asdict
from pathlib import Path

import psycopg
from fastapi import Depends, FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from . import actions, ask, db, floor, importer, read, telemetry, trace
from .people import PEOPLE, Person, current, sign
from .replay import Replay

DEMO = os.environ.get("DEMO") == "1"
WEB = Path(__file__).parent.parent / "web/dist"


@asynccontextmanager
async def life(app):
    logging.basicConfig(level="INFO")
    db.make_tables()
    if DEMO:
        from . import demo

        with db.as_importer() as c:
            there = {r["id"] for r in c.execute("select id from factory where clock is not null")}
        for factory in demo.PLANTS:
            if factory not in there or not demo.state_file(factory).exists():
                demo.create(factory)
                importer.bring_in(factory, importer.data_folder() / factory)
    yield
    db.pool().close()
    db._pool = None


app = FastAPI(title="Linewalk", lifespan=life)
telemetry.start(app)
_loaded = {}


def allowed(factory: str, person: Person = Depends(current)) -> Person:
    if factory not in person.factories:
        raise HTTPException(404, "No such factory")  # do not reveal that it exists
    return person


def model(c, factory):
    """The factory's shared model, read again only after an import."""
    version = c.execute("select data_version from factory where id = %s", [factory]).fetchone()["data_version"]
    if _loaded.get(factory, (None,))[0] != version:
        f = trace.load(c, factory)
        with telemetry.step("replay", factory=factory):
            _loaded[factory] = (version, f, Replay(f))
    return _loaded[factory][1]


def need(may):
    if not may:
        raise HTTPException(403, "Your role does not allow this")


class Login(BaseModel):
    person: str


class Question(BaseModel):
    question: str = Field(min_length=2, max_length=400)


class Feedback(BaseModel):
    helpful: bool
    comment: str = Field("", max_length=1000)


class Decision(BaseModel):
    problem: str
    value: str | None


class Suggest(BaseModel):
    kind: str
    target: str


class Verdict(BaseModel):
    yes: bool
    note: str = Field("", max_length=1000)


@app.get("/api/health")
def health():
    with db.as_importer() as c:
        c.execute("select 1")
    return {"ok": True}


@app.get("/api/people")
def people():
    return [dict(id=p.id, name=p.name, job=p.job) for p in PEOPLE.values()] if DEMO else []


@app.post("/api/login")
def login(body: Login):
    if not DEMO or body.person not in PEOPLE:
        raise HTTPException(401, "Unknown person")
    return {"token": sign(body.person)}


@app.get("/api/me")
def me(person: Person = Depends(current)):
    with db.as_person(person.factories) as c:
        factories = c.execute("select id, name, currency from factory order by id desc").fetchall()
    return asdict(person) | {"factories": factories}


@app.get("/api/{factory}/today")
def today(factory: str, person: Person = Depends(allowed)):
    with db.as_person([factory]) as c:
        f = model(c, factory)
        sources = c.execute(
            """select distinct on (source) source, ok, rows, tries, error, at from source_run where factory = %s
                               order by source, id desc""",
            [factory],
        ).fetchall()
        problems = c.execute("select count(*) as n from problems where factory = %s", [factory]).fetchone()["n"]
        busy = {
            (a["kind"], a["target"])
            for a in c.execute("select kind, target from actions where factory = %s", [factory])
        }
    labels = {s["name"]: s["label"] for s in read.mapping(factory)["sources"]}
    late = []
    for o in f.orders.values():
        n = trace.late_days(f, o)
        if n and (not o["shipped"] or o["shipped"] > f.now - 7 * trace.DAY):
            cause = trace.explain(f, o["id"])["cause"]
            late.append(
                dict(
                    id=o["id"],
                    product=o["product"],
                    qty=o["qty"],
                    due=o["due"],
                    shipped=o["shipped"],
                    late=n,
                    customer=o["customer"] if person.sees_customers else None,
                    value=o["value"] if person.sees_customers else None,
                    cause=cause and dict(kind=cause["kind"], about=cause["about"], short=ask.name_cause(cause)),
                )
            )
    late.sort(key=lambda o: (o["shipped"] is not None, -o["late"]))
    return dict(
        now=f.now,
        late=late,
        open=sum(1 for o in f.orders.values() if not o["shipped"]),
        problems=problems,
        sources=[s | {"label": labels.get(s["source"], s["source"])} for s in sources],
        advice=[a for a in trace.advice(f) if (a["kind"], a["target"]) not in busy],
    )


@app.get("/api/{factory}/floor")
def whole_floor(factory: str, person: Person = Depends(allowed)):
    """Ten weeks of the factory, its costliest problems, and how the weeks would have gone without each of them."""
    with db.as_person([factory]) as c:
        f = model(c, factory)
        busy = {
            (a["kind"], a["target"])
            for a in c.execute("select kind, target from actions where factory = %s", [factory])
        }
        tips = [a for a in trace.advice(f) if (a["kind"], a["target"]) not in busy]
        return floor.shaking(c, factory, floor.floor(f, _loaded[factory][2], read.mapping(factory), tips))


@app.get("/api/{factory}/orders/{order}")
def one_order(factory: str, order: str, person: Person = Depends(allowed)):
    with db.as_person([factory]) as c:
        f = model(c, factory)
    if order not in f.orders:
        raise HTTPException(404, "No such order")
    o = f.orders[order]
    return trace.explain(f, order) | dict(customer=o["customer"] if person.sees_customers else None)


@app.get("/api/{factory}/batch")
def one_batch(factory: str, id: str, person: Person = Depends(allowed)):
    with db.as_person([factory]) as c:
        f = model(c, factory)
    if id not in f.batches:
        raise HTTPException(404, "No such batch")
    return trace.affected(f, id)


@app.get("/api/{factory}/records")
def records(factory: str, ids: str, person: Person = Depends(allowed)):
    """The original rows behind a statement, with private columns hidden for people who may not see them."""
    try:
        wanted = [int(i) for i in ids.split(",")][:60]
    except ValueError:
        raise HTTPException(422, "ids must be numbers") from None
    private = set() if person.sees_customers else set(read.mapping(factory)["private"])
    with db.as_person([factory]) as c:
        rows = c.execute(
            "select id, source, place, raw, version from record where factory = %s and id = any(%s)", [factory, wanted]
        ).fetchall()
    for r in rows:
        r["raw"] = {k: "hidden for your role" if k in private else v for k, v in r["raw"].items()}
    return sorted(rows, key=lambda r: wanted.index(r["id"]))


@app.post("/api/{factory}/ask")
def question(factory: str, body: Question, person: Person = Depends(allowed)):
    with db.as_person([factory]) as c:
        f = model(c, factory)
        out = ask.answer(f, body.question, person, read.mapping(factory)["ids"], c)
        row = c.execute(
            "insert into answers (factory, person, question, answer) values (%s, %s, %s, %s) returning id",
            [factory, person.id, body.question, Jsonb(out)],
        ).fetchone()
    return out | {"id": row["id"]}


@app.post("/api/{factory}/answers/{number}")
def feedback(factory: str, number: int, body: Feedback, person: Person = Depends(allowed)):
    with db.as_person([factory]) as c:
        done = c.execute(
            "update answers set helpful = %s, comment = %s where id = %s and factory = %s and person = %s",
            [body.helpful, body.comment, number, factory, person.id],
        ).rowcount
    if not done:
        raise HTTPException(404, "No such answer")
    return {"ok": True}


@app.get("/api/{factory}/problems")
def problems(factory: str, person: Person = Depends(allowed)):
    with db.as_person([factory]) as c:
        return c.execute(
            "select * from problems where factory = %s order by (kind = 'which batch') desc, kind, id", [factory]
        ).fetchall()


@app.post("/api/{factory}/problems")
def decide_problem(factory: str, body: Decision, person: Person = Depends(allowed)):
    """A person says which batch a report belongs to. The answer is kept and used in every later import."""
    need(person.may_correct)
    with db.as_person([factory]) as c:
        p = c.execute(
            "select * from problems where factory = %s and id = %s and kind = 'which batch'", [factory, body.problem]
        ).fetchone()
        if not p:
            raise HTTPException(404, "No such problem")
        if body.value and body.value not in p["choices"]:
            raise HTTPException(422, "That is not one of the choices")
        c.execute(
            """insert into decisions (factory, source, key, value, person) values (%s, 'inspections', %s, %s, %s)
                     on conflict (factory, source, key)
                     do update set value = excluded.value, person = excluded.person, at = now()""",
            [factory, body.problem.removeprefix("inspections/"), body.value, person.id],
        )
    with db.as_importer() as c:
        c.execute("select pg_advisory_xact_lock(hashtext(%s))", [factory])
        importer.build(c, factory, read.mapping(factory), importer.data_folder() / factory)
    return {"ok": True}


@app.get("/api/{factory}/actions")
def list_actions(factory: str, person: Person = Depends(allowed)):
    with db.as_person([factory]) as c:
        f = model(c, factory)
        rows = c.execute("select * from actions where factory = %s order by id desc", [factory]).fetchall()
    can = False
    if DEMO:
        from . import demo

        can = demo.can_move(factory)
    for a in rows:
        a["measured"] = actions.before_and_after(f, a)
        a["decided_by"] = PEOPLE[a["decided_by"]].name if a["decided_by"] in PEOPLE else None
    return dict(actions=rows, can_move_on=can and person.may_approve)


@app.post("/api/{factory}/actions")
def suggest_action(factory: str, body: Suggest, person: Person = Depends(allowed)):
    """Only advice that the data supports right now can become an action. Its text and proof come from the server."""
    need(person.may_correct)
    with db.as_person([factory]) as c:
        f = model(c, factory)
        found = next((a for a in trace.advice(f) if (a["kind"], a["target"]) == (body.kind, body.target)), None)
        if not found:
            raise HTTPException(404, "The data does not support this action any more")
        try:
            return c.execute(
                """insert into actions (factory, kind, target, title, reason, evidence, asked_by)
                   values (%s, %s, %s, %s, %s, %s, %s) returning *""",
                [
                    factory,
                    found["kind"],
                    found["target"],
                    found["title"],
                    found["reason"],
                    Jsonb(found["sources"]),
                    person.id,
                ],
            ).fetchone()
        except psycopg.errors.UniqueViolation:
            raise HTTPException(409, "This action is already open") from None


@app.post("/api/{factory}/actions/{number}")
def decide_action(factory: str, number: int, body: Verdict, person: Person = Depends(allowed)):
    need(person.may_approve)
    with db.as_person([factory]) as c:
        a = c.execute(
            """update actions set status = %s, decided_by = %s, decided_at = now(), note = %s,
                           works_from = case when %s then (select clock from factory where id = %s) end
                         where id = %s and factory = %s and status = 'waiting' returning *""",
            ["approved" if body.yes else "rejected", person.id, body.note, body.yes, factory, number, factory],
        ).fetchone()
    if not a:
        raise HTTPException(409, "Someone has already decided this")
    if body.yes:
        a["sent_as"] = deliver(factory, a)
    return a


@app.post("/api/{factory}/actions/{number}/send")
def send_again(factory: str, number: int, person: Person = Depends(allowed)):
    need(person.may_approve)
    with db.as_person([factory]) as c:
        a = c.execute(
            "select * from actions where factory = %s and id = %s and status = 'approved'", [factory, number]
        ).fetchone()
    if not a:
        raise HTTPException(404, "No such approved action")
    return {"sent_as": a["sent_as"] or deliver(factory, a)}


def deliver(factory, action):
    if not any(s["read"] == "api" for s in read.mapping(factory)["sources"]):
        return None  # this factory has no system that takes tickets
    name = actions.send(action)
    if name:
        with db.as_person([factory]) as c:
            c.execute("update actions set sent_as = %s where id = %s", [name, action["id"]])
    return name


@app.post("/api/{factory}/move-on")
def move_on(factory: str, person: Person = Depends(allowed)):
    """Demo only: let two weeks pass in the pretend factory."""
    need(DEMO and person.may_approve)
    from . import demo

    if not demo.can_move(factory):
        raise HTTPException(409, "The pretend factory has no more days")
    with db.as_person([factory]) as c:
        approved = c.execute("select * from actions where factory = %s and status = 'approved'", [factory]).fetchall()
    outcome = demo.move_on(factory, approved)
    with db.as_person([factory]) as c:
        for a in approved:
            if a["kind"] != "review":
                c.execute("update actions set outcome = %s where id = %s", [Jsonb(outcome), a["id"]])
    return outcome


if WEB.exists():
    app.mount("/assets", StaticFiles(directory=WEB / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def page(path: str):
        if path.startswith("api/"):
            raise HTTPException(404, "Not found")
        return FileResponse(WEB / "index.html")
