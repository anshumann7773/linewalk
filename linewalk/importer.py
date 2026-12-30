"""Import one factory: keep every raw row, then rebuild the shared model from those rows.

Rebuilding everything each time is simple and safe to repeat. People's decisions are kept apart and used again.
"""

import logging
from pathlib import Path

from psycopg.types.json import Json

from . import read
from .db import as_importer
from .match import batches_in_note, machine_key, match_reports, tidy
from .telemetry import step

log = logging.getLogger("linewalk")
MODEL = ["orders", "batches", "lots", "parts", "inspections", "tickets", "readings", "manual_pages", "problems"]


def bring_in(factory, folder, pause=0.3):
    rules = read.mapping(factory)
    with step("import", factory=factory):
        with as_importer() as db:
            db.execute(
                "insert into factory (id, name, currency) values (%s, %s, %s) on conflict (id) do update set "
                "name = excluded.name",
                [factory, rules["name"], rules["currency"]],
            )
        report = []
        for source in rules["sources"]:
            with step("read source", source=source["name"]):
                report.append(keep_raw(factory, source, folder, pause))
        with as_importer() as db, step("build model"):
            db.execute("select pg_advisory_xact_lock(hashtext(%s))", [factory])
            build(db, factory, rules, folder)
    return report


def keep_raw(factory, source, folder, pause):
    """A source that is down must not stop the others. Its last good rows stay in use."""
    try:
        rows, tries = read.fetch(source, folder, pause)
        ok, error = True, None
    except Exception as e:  # any failure of one outside system is recorded, never hidden
        log.warning("source %s failed: %s", source["name"], e)
        rows, tries, ok, error = [], 8 if source["read"] == "api" else 1, False, f"{type(e).__name__}: {e}"
    changed = 0
    with as_importer() as db:
        if ok:
            db.execute("create temp table fresh (n bigserial, key text, place text, raw json) on commit drop")
            with db.cursor().copy("copy fresh (key, place, raw) from stdin") as copy:
                for key, place, row in rows:
                    copy.write_row((key, place, Json(row)))
            changed = db.execute(
                """
                insert into record (factory, source, key, place, raw)
                select %s, %s, key, place, raw from fresh order by n
                on conflict (factory, source, key) do update set
                  raw = excluded.raw, place = excluded.place, gone = false, read_at = now(),
                  version = record.version + (record.raw::jsonb <> excluded.raw::jsonb)::int
                where record.raw::jsonb <> excluded.raw::jsonb or record.place <> excluded.place or record.gone""",
                [factory, source["name"]],
            ).rowcount
            db.execute(
                """update record set gone = true where factory = %s and source = %s and not gone
                          and key not in (select key from fresh)""",
                [factory, source["name"]],
            )
        db.execute(
            "insert into source_run (factory, source, ok, rows, changed, tries, error) values (%s, %s, %s, "
            "%s, %s, %s, %s)",
            [factory, source["name"], ok, len(rows), changed, tries, error],
        )
    return dict(source=source["name"], ok=ok, rows=len(rows), changed=changed, tries=tries, error=error)


def build(db, factory, rules, folder):
    problems, things = [], {}

    def problem(key, kind, text, record, field=None, typed=None, suggestion=None, choices=()):
        problems.append(
            dict(
                id=key,
                kind=kind,
                text=text,
                field=field,
                typed=typed,
                suggestion=suggestion,
                choices=list(choices),
                record=record,
            )
        )

    for source in rules["sources"]:
        found = things.setdefault(source["gives"], [])
        for rec in db.execute(
            "select id, key, raw from record where factory = %s and source = %s and not gone order by id",
            [factory, source["name"]],
        ):
            item, bad = read.understand(rec["raw"], source, rules)
            item |= dict(record=rec["id"], key=rec["key"])
            found.append(item)
            for text in bad:
                problem(f"{source['name']}/{rec['key']}/{text}", "unreadable", f"Could not read {text}", rec["id"])

    ids = rules["ids"]
    orders, batches, lots = {}, {}, {}
    for kind, into in (("order", orders), ("batch", batches), ("lot", lots)):
        for item in things[kind]:
            item["id"] = tidy(item["id"], ids[kind])
            if item["id"] in into:
                same = all(item[k] == into[item["id"]][k] for k in item if k not in ("record", "key"))
                problem(
                    f"{kind}/{item['key']}",
                    "repeated" if same else "conflict",
                    f"{item['id']} is listed twice" + ("" if same else " with different values; the first is used"),
                    item["record"],
                )
            elif item["id"]:
                into[item["id"]] = item
    machines = {machine_key(b["machine"]): b["machine"] for b in batches.values()}
    for b in batches.values():
        b["lot"] = tidy(b["lot"], ids["lot"])
        if b["lot"] not in lots:
            problem(
                f"batch/{b['id']}/lot",
                "missing",
                f"{b['id']} uses lot {b['lot']}, which no supplier list has",
                b["record"],
            )
    for lot in lots.values():
        used = [b for b in batches.values() if b["lot"] == lot["id"] and b["start"]]
        if used and not lot["received"]:
            problem(
                f"lot/{lot['id']}/received", "missing", f"{lot['id']} was used but has no arrival date", lot["record"]
            )

    parts = []
    for p in things["part"]:
        order, batch = tidy(p["order"], ids["order"]), tidy(p["batch"], ids["batch"])
        if order in orders and batch in batches:
            parts.append(dict(order=order, batch=batch, qty=p["qty"], how="exact", record=p["record"]))
        else:
            problem(
                f"part/{p['key']}",
                "missing",
                f"The list joins {p['order']} and {p['batch']}, but one of them does not exist",
                p["record"],
            )
    linked = {p["order"] for p in parts}
    for o in orders.values():
        if o["id"] in linked:
            continue
        named = batches_in_note(o["note"], o["product"], batches, ids["batch"])
        parts += [dict(order=o["id"], batch=b, qty=None, how="note", record=o["record"]) for b in named]
        if not named:
            problem(f"order/{o['id']}/batches", "no batch", f"Nothing says which batches filled {o['id']}", o["record"])

    decided = {
        d["key"]: d["value"]
        for d in db.execute("select key, value from decisions where factory = %s and source = 'inspections'", [factory])
    }
    reports = things["inspection"]
    for r in reports:
        r["typed"] = r["batch"]
    for r, suggestion, choices in match_reports(reports, batches, ids["batch"], decided):
        said = (
            f"says batch {r['typed']}, which does not fit its machine, product or date"
            if r["typed"]
            else "has no batch number"
        )
        problem(
            f"inspections/{r['key']}",
            "which batch",
            f"Report {r['id']} {said}",
            r["record"],
            "batch",
            r["typed"],
            suggestion,
            choices,
        )

    for kind in ("ticket", "reading"):
        for t in things[kind]:
            real = machines.get(machine_key(t["machine"]))
            if not real and kind == "ticket":
                problem(
                    f"ticket/{t['key']}",
                    "unknown machine",
                    f"Ticket {t['id']} names machine {t['machine']}, which does not exist",
                    t["record"],
                )
            t["machine"] = real

    pages = []
    for page in read.read_manuals(rules, folder):
        row = db.execute(
            """insert into record (factory, source, key, place, raw) values (%s, 'manuals', %s, %s, %s)
                            on conflict (factory, source, key) do update set raw = excluded.raw returning id""",
            [factory, page["place"], page["place"], Json({"text": page["text"]})],
        ).fetchone()
        about = [m for key, m in machines.items() if key.rstrip("0123456789") in page["kinds"]]
        pages.append(page | dict(machines=about, record=row["id"]))

    for table in MODEL:
        db.execute(f"delete from {table} where factory = %s", [factory])
    save(db, factory, "orders", orders.values(), "id customer product qty value due shipped note record")
    save(db, factory, "batches", batches.values(), "id product machine lot qty plan_start plan_end start finish record")
    save(db, factory, "lots", lots.values(), "id supplier material due received record")
    save(db, factory, "parts", parts, "order batch qty how record")
    save(db, factory, "inspections", reports, "id at batch typed how result defect machine product record")
    save(db, factory, "tickets", things["ticket"], "id machine kind opened closed text record")
    save(
        db,
        factory,
        "readings",
        [r for r in things["reading"] if r["machine"] and r["at"]],
        "machine at vibration record",
    )
    save(db, factory, "manual_pages", pages, "manual page text machines limit record")
    save(db, factory, "problems", problems, "id kind text field typed suggestion choices record")
    # The demo's clock stops where its data ends. A real factory would use the real time.
    db.execute(
        """update factory set data_version = data_version + 1,
                  clock = (select max(at) from readings where factory = %s) where id = %s""",
        [factory, factory],
    )


def save(db, factory, table, rows, columns):
    names = columns.split()
    whole = {"qty"}
    quoted = ", ".join(f'"{n}"' for n in names)
    with db.cursor().copy(f"copy {table} (factory, {quoted}) from stdin") as copy:
        for row in rows:
            copy.write_row([factory] + [int(row[n]) if n in whole and row[n] is not None else row[n] for n in names])


def data_folder():
    return Path(read.os.environ.get("DATA", "data"))
