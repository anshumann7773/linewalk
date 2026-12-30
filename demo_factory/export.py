"""Write what the simulated factory would have on its computers: six systems that do not agree.

`write` returns the hidden truth. It is kept out of the data folder and only the
measurements read it.
"""

import csv
import json
import random
from datetime import datetime, timedelta
from pathlib import Path

from openpyxl import Workbook
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

from .world import TODAY, calendar, make_world, stops_after, true_causes, true_costs

DAY0 = datetime(2026, 10, 5, 6, 0)

PUNE = dict(
    id="pune",
    machines=["CNC-01", "CNC-02", "CNC-03", "MILL-04", "MILL-05", "DRILL-06"],
    kinds=[0, 0, 0, 1, 1, 2],
    manuals=[("CNC lathe TL-200", 4.5), ("Milling centre VM-80", 5.0), ("Deep drill DD-12", 4.0)],
    suppliers=[
        "Deccan Castings Pvt Ltd",
        "Bhima Forge Works",
        "Konkan Steel Bars",
        "Satara Metal Cast",
        "Godavari Forgings",
    ],
    products=[
        "Pump housing PH-40",
        "Impeller IM-22",
        "Drive shaft DS-15",
        "Pump housing PH-65",
        "Impeller IM-30",
        "Drive shaft DS-25",
    ],
    materials=["Grey iron casting", "Bronze forging", "Steel bar"],
    customers=[
        "Nira Irrigation",
        "Jal Seva Pumps",
        "Panchganga Agro",
        "Malwa Water Works",
        "Tapi Fluid Systems",
        "Hindola Engineering",
        "Vaigai Motors",
        "Chambal Pumps",
        "Mandovi Marine",
        "Sutlej Farm Supply",
        "Kaveri Process",
        "Netravati Tools",
        "Rushikulya Mining",
        "Indravati Power",
    ],
)
AALBACH = dict(
    id="aalbach",
    machines=["DM 11", "DM 12", "FZ 21", "FZ 22", "SB 31"],
    kinds=[0, 0, 1, 1, 2],
    manuals=[("Drehmaschine D-300", 4.2), ("Fräszentrum F-55", 4.8), ("Bohrwerk B-90", 3.9)],
    suppliers=[
        "Kocherguss GmbH",
        "Schmiede Remstal KG",
        "Ostalb Stahl AG",
        "Jagst Gießerei GmbH",
        "Härtsfeld Schmiedetechnik",
    ],
    products=["Ventilgehäuse VG 50", "Laufrad LR 18", "Welle W 32", "Ventilgehäuse VG 80", "Laufrad LR 24"],
    materials=["Grauguss", "Schmiedeteil", "Rundstahl"],
    customers=[
        "Brenz Hydraulik",
        "Lauter Pumpen",
        "Rems Armaturen",
        "Filstal Technik",
        "Murr Anlagenbau",
        "Eger Wasserbau",
        "Wörnitz Agrar",
        "Zusam Maschinen",
        "Mindel Energie",
        "Iller Papier",
        "Günz Chemie",
        "Paar Umwelttechnik",
        "Schmutter Bau",
        "Altmühl Wasser",
    ],
)
DEFECTS = {
    "pune": {
        "bad_lot": ["porosity in casting wall", "hard spots, tool broke", "blow holes near flange"],
        "wear": ["chatter marks on bore", "bore out of round", "surface too rough"],
        "scrap": ["wrong offset entered", "dropped during handling", "thread damaged"],
    },
    "aalbach": {
        "bad_lot": ["Porosität in der Wandung", "harte Stellen im Material", "Lunker am Flansch"],
        "wear": ["Rattermarken in der Bohrung", "Bohrung unrund", "Oberfläche zu rau"],
        "scrap": ["falscher Werkzeugversatz", "beim Transport beschädigt", "Gewinde beschädigt"],
    },
}


def when(day):
    return DAY0 + timedelta(days=day)


def mistype(rng, number, taken):
    """Swap two neighbouring digits or change one. Real numbers may collide: that is the hard case."""
    digits = list(f"{number:04d}")
    for _ in range(20):
        new = digits[:]
        i = rng.randrange(1, 4)
        if rng.random() < 0.6:
            new[i - 1], new[i] = new[i], new[i - 1]
        else:
            new[i] = str(rng.randrange(10))
        if new != digits and new[0] != "0":
            return int("".join(new))
    return number


def loose(rng, prefix, number):
    """The same batch number as different people write it."""
    text = f"{number:04d}"
    return rng.choice(
        [
            f"{prefix}{text}",
            f"{prefix.lower()}{text}",
            f"{prefix} {text}",
            text,
            f"{prefix}-{text.replace('0', 'O')}",
            f" {prefix}-{text} ",
        ]
    )


def rows_csv(path, rows, **kw):
    encoding = kw.pop("encoding", "utf-8")
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", newline="", encoding=encoding) as f:
        out = csv.DictWriter(f, rows[0].keys(), **kw)
        out.writeheader()
        out.writerows(rows)


def manual_pdf(path, title, limit, german):
    path.parent.mkdir(parents=True, exist_ok=True)
    comma = f"{limit:.1f}".replace(".", ",")
    pages = [
        [title, "Betriebsanleitung" if german else "Operating manual", "Fictional document for a demo factory."],
        ["1 Tägliche Prüfung", "Ölstand und Kühlmittel prüfen.", "Späne aus dem Arbeitsraum entfernen."]
        if german
        else ["1 Daily checks", "Check the oil level and the coolant.", "Clear chips from the work area."],
        [
            "2 Schwingung",
            f"Grenzwert Schwingung: {comma} mm/s",
            "Liegt der Wert länger als einen Tag darüber, Spindellager prüfen und tauschen.",
            "Verschlissene Lager verursachen Rattermarken und unrunde Bohrungen.",
        ]
        if german
        else [
            "2 Vibration",
            f"Vibration limit: {limit:.1f} mm/s",
            "If the value stays above the limit for more than one day, inspect and replace the spindle bearing.",
            "A worn bearing causes chatter marks and bores that are out of round.",
        ],
        [
            "3 Material",
            "Porosität und harte Stellen kommen vom Rohteil, nicht von der Maschine.",
            "Betroffene Charge sperren und Lieferanten informieren.",
        ]
        if german
        else [
            "3 Material faults",
            "Porosity and hard spots come from the raw part, not from the machine.",
            "Block the lot and inform the supplier.",
        ],
    ]
    pdf = canvas.Canvas(str(path), pagesize=A4, invariant=1)
    for page in pages:
        y = 780
        for i, line in enumerate(page):
            pdf.setFont("Helvetica-Bold" if i == 0 else "Helvetica", 16 if i == 0 else 10)
            pdf.drawString(60, y, line)
            y -= 26
        pdf.showPage()
    pdf.save()


def write(folder, plant=PUNE, seed=1, today=TODAY, serviced=None, blocked=None, repaired=None):
    folder, german = Path(folder), plant["id"] == "aalbach"
    folder.mkdir(parents=True, exist_ok=True)
    world = make_world(seed, machines=len(plant["machines"]), products=len(plant["products"]))
    actions = dict(serviced=serviced, blocked=blocked, repaired=repaired)
    ran, causes = true_causes(world, today, **actions)
    stops = stops_after(world, repaired)
    prefix = "CH" if german else "B"

    def stamp(day, hour=True):
        fmt = ("%d.%m.%Y" if german else "%d/%m/%Y") + (" %H:%M" if hour else "")
        return when(day).strftime(fmt)

    def past(day, hour=True):
        return stamp(day, hour) if day <= today else ""

    def rng(*key):  # one source of luck per record, so later exports repeat earlier rows exactly
        return random.Random(f"{seed}/{plant['id']}/{key}")

    batch_id = (lambda n: f"CH/26/{n:04d}") if german else (lambda n: f"B-{n:04d}")
    order_id = (lambda n: f"A{n}") if german else (lambda n: f"SO-{n}")
    lot_id = (lambda n: f"LS{n:04d}") if german else (lambda n: f"L-{n:04d}")
    seen_batches = [b for b in world.batches.values() if b.plan_start < today + 10]
    listed = {b.n for b in seen_batches}
    seen_orders = [o for o in world.orders.values() if all(n in listed for n, _ in o.parts)]
    truth = {"links": {}, "affected": {}, "causes": {}, "failed": {}, "parts": {}}

    # Order system
    orders, parts = [], []
    for o in seen_orders:
        r = rng("order", o.n)
        lost = r.random() < 0.06
        hint = lost and r.random() < 0.5
        known = [n for n, _ in o.parts if ran.start[n] <= today]
        note = (
            ("aus Charge " if german else "filled from ") + " + ".join(loose(r, prefix, n).strip() for n, _ in o.parts)
            if hint
            else ""
        )
        orders.append(
            dict(
                id=order_id(o.n),
                customer=plant["customers"][o.customer],
                product=plant["products"][o.product],
                qty=o.qty,
                value=o.value,
                due=stamp(o.due, False),
                shipped=past(ran.ship[o.n], False),
                note=note,
            )
        )
        truth["parts"][order_id(o.n)] = [batch_id(n) for n, _ in o.parts]
        for n, qty in o.parts:
            if not lost:
                parts.append(dict(order=order_id(o.n), batch=batch_id(n), qty=qty))
        for n in known:
            truth["affected"].setdefault(batch_id(n), []).append(order_id(o.n))
    r = rng("repeats")
    orders += [dict(o) for o in orders[: len(orders) // 2] if r.random() < 0.03]
    batches = [
        dict(
            id=batch_id(b.n),
            product=plant["products"][b.product],
            machine=plant["machines"][b.machine],
            lot=lot_id(b.lot),
            qty=b.qty,
            plan_start=stamp(b.plan_start),
            plan_end=stamp(b.plan_end),
            start=past(ran.start[b.n]),
            finish=past(ran.finish[b.n]),
        )
        for b in seen_batches
    ]

    # Quality reports: typed by hand
    reports = []
    for b in sorted(seen_batches, key=lambda b: ran.checked[b.n]):
        visits = [(ran.checked[b.n], b.n not in ran.failed)]
        if b.n in ran.failed:
            visits.append((ran.release[b.n], True))
        for nth, (day, passed) in enumerate(visits):
            r = rng("report", b.n, nth)
            kind, typed = r.random(), batch_id(b.n)
            if kind < 0.05:
                typed = ""
            elif kind < 0.10:
                wrong = mistype(r, b.n, world.batches)
                typed = batch_id(wrong)
            elif kind < 0.35:
                typed = loose(r, prefix, b.n)
            machine = plant["machines"][b.machine]
            machine = r.choice(
                [
                    machine,
                    machine,
                    machine.replace("-", " ").replace("0", ""),
                    machine.replace(" ", "").replace("-", "").lower(),
                ]
            )
            defect = "" if passed or r.random() < 0.12 else r.choice(DEFECTS[plant["id"]][ran.failed[b.n]])
            # The report number comes from the batch, so it does not change when time moves on.
            reports.append(
                dict(
                    day=day,
                    id=f"{'PB' if german else 'QR'}-{b.n * 2 + nth}",
                    batch=typed,
                    machine=machine,
                    product=plant["products"][b.product],
                    passed=passed,
                    defect=defect,
                    person=r.choice("ABCDE"),
                    true=batch_id(b.n),
                )
            )
        if b.n in ran.failed and ran.checked[b.n] <= today:
            why = ran.failed[b.n]
            truth["failed"][batch_id(b.n)] = {
                "bad_lot": f"lot:{lot_id(b.lot)}",
                "wear": f"machine:{plant['machines'][b.machine]}",
            }.get(why, "unknown")
    reports = [x for x in reports if x["day"] <= today]
    truth["links"] = {x["id"]: x["true"] for x in reports}

    # Supplier spreadsheets
    deliveries = {}
    for lot in world.lots.values():
        if lot.due > today + 10:
            continue
        r = rng("lot", lot.n)
        come = lot.due + lot.late
        deliveries.setdefault(lot.supplier, []).append(
            dict(
                lot=r.choice([lot_id(lot.n), f"LOT {lot.n}", f"{lot.n}", lot_id(lot.n).lower()]),
                material=plant["materials"][lot.material],
                due=when(lot.due),
                came=None if come > today or r.random() < 0.03 else when(come),
            )
        )

    # Machine sensors, every four hours
    sensors = []
    for m, name in enumerate(plant["machines"]):
        limit = plant["manuals"][plant["kinds"][m]][1]
        r, step = rng("sensor", m), 0
        silent = [r.uniform(0, 100) for _ in range(3)]
        while step / 6 <= today:
            day, noise = step / 6, r.gauss(0, 1)
            step += 1
            stopped = any(s[0] == m and s[1] <= day < s[1] + s[2] for s in stops)
            if stopped or any(q <= day < q + 1.2 for q in silent):
                continue
            speed = limit * 0.55 + noise * 0.18
            for w in world.wear:
                if w[0] == m and w[1] <= day < min(w[2], (serviced or {}).get(m, 1e9)):
                    speed += min((day - w[1]) / 2, 1.3) * limit * 0.5
            sensors.append((day, name, round(speed, 2), round(52 + speed * 2 + noise, 1)))

    # Maintenance tickets
    def ticket_id(day, machine):
        return f"{'IH' if german else 'MT'}-{700 + int(day * 10)}{machine}"

    tickets = []
    texts = (
        (["Störung, Spindel steht", "Not-Halt, Antrieb defekt", "Hydraulikleck"], "Spindellager getauscht")
        if german
        else (
            ["Spindle stopped, no movement", "Emergency stop, drive fault", "Hydraulic leak"],
            "Spindle bearing replaced",
        )
    )
    for i, (m, begin, length) in enumerate(stops):
        if begin <= today:
            tickets.append((begin, begin + length, m, "stop", rng("ticket", i).choice(texts[0])))
    for m, _, end in world.wear:
        end = min(end, (serviced or {}).get(m, 1e9))
        if end <= today:
            tickets.append((end, end + 0.1, m, "service", texts[1]))
    tickets = [
        dict(day=a, end=b, machine=plant["machines"][m], kind=k, text=t, id=ticket_id(a, m))
        for a, b, m, k, t in sorted(tickets)
    ]

    (_aalbach if german else _pune)(
        folder, plant, orders, batches, parts, reports, deliveries, sensors, tickets, rng, stamp, past
    )
    for title, limit in plant["manuals"]:
        manual_pdf(
            folder / ("anleitungen" if german else "manuals") / f"{title.replace(' ', '_')}.pdf", title, limit, german
        )

    names = {
        "late_lot": lambda n: f"late_lot:{lot_id(n)}",
        "bad_lot": lambda n: f"bad_lot:{lot_id(n)}",
        "scrap": lambda n: f"scrap:{batch_id(n)}",
        "stop": lambda n: f"stop:{plant['machines'][world.stops[n][0]]}",
        "wear": lambda n: f"wear:{plant['machines'][world.wear[n][0]]}",
        "carrier": lambda n: "unknown",
    }
    listed_orders = {o.n for o in seen_orders}
    exact = names | {"stop": lambda n: f"stop:{plant['machines'][stops[n][0]]}:{ticket_id(stops[n][1], stops[n][0])}"}
    truth["costs"] = {}
    for problem, cost in true_costs(world, listed_orders, today, **actions).items():
        kind, which = problem.split(":")
        if kind != "carrier":
            truth["costs"][exact[kind](int(which))] = cost
    # Orders that are still open, not late yet, and will be.
    truth["will be late"] = [
        order_id(o.n)
        for o in seen_orders
        if ran.ship[o.n] > today and calendar(today) <= calendar(o.due) < calendar(ran.ship[o.n])
    ]
    for n, found in causes.items():
        if n in listed_orders:
            named = {}
            for problem, days in found.items():
                kind, which = problem.split(":")
                name = names[kind](int(which))
                named[name] = max(days, named.get(name, 0))
            truth["causes"][order_id(n)] = named
    return truth


def _pune(folder, plant, orders, batches, parts, reports, deliveries, sensors, tickets, rng, stamp, past):
    rows_csv(
        folder / "erp/orders.csv",
        [
            dict(
                order_no=o["id"],
                customer=o["customer"],
                item=o["product"],
                qty=o["qty"],
                value_inr=o["value"],
                due_date=o["due"],
                shipped_date=o["shipped"],
                remarks=o["note"],
            )
            for o in orders
        ],
    )
    rows_csv(
        folder / "erp/batches.csv",
        [
            dict(
                batch_no=b["id"],
                item=b["product"],
                machine=b["machine"],
                material_lot=b["lot"],
                qty=b["qty"],
                planned_start=b["plan_start"],
                planned_end=b["plan_end"],
                actual_start=b["start"],
                actual_end=b["finish"],
            )
            for b in batches
        ],
    )
    rows_csv(
        folder / "erp/order_batches.csv", [dict(order_no=p["order"], batch_no=p["batch"], qty=p["qty"]) for p in parts]
    )
    rows_csv(
        folder / "quality/inspections.csv",
        [
            dict(
                report=x["id"],
                date=stamp(x["day"]),
                batch=x["batch"],
                machine=x["machine"],
                item=x["product"],
                result=rng("word", x["id"]).choice(
                    ["PASS", "pass", "OK"] if x["passed"] else ["FAIL", "fail", "Rejected"]
                ),
                remarks=x["defect"],
                inspector=x["person"],
            )
            for x in reports
        ],
    )
    book = Workbook()
    book.remove(book.active)
    short = ["Deccan Casting", "BHIMA FORGE", "Konkan Steel Bars", "Satara Metalcast", "Godavari Forging Ltd"]
    for s, rows in sorted(deliveries.items()):
        sheet = book.create_sheet(short[s])
        sheet.append(["Lot", "Material", "Promised", "Received"])
        for d in rows:
            sheet.append([d["lot"], d["material"], d["due"], d["came"]])
    (folder / "suppliers").mkdir(parents=True, exist_ok=True)
    book.save(folder / "suppliers/deliveries.xlsx")
    rows_csv(
        folder / "machines/sensors.csv",
        [
            dict(time=when(d).isoformat(timespec="minutes"), machine=m, vibration_mm_s=v, temperature_c=t)
            for d, m, v, t in sensors
        ],
    )
    out = []
    for t in tickets:
        r = rng("name", t["id"])
        name = r.choice([t["machine"], t["machine"].replace("-0", " "), t["machine"].lower().replace("-", "")])
        done = t["end"] if past(t["end"]) else None
        out.append(
            dict(
                ticket=t["id"],
                asset=name,
                type="BREAKDOWN" if t["kind"] == "stop" else "SERVICE",
                opened=when(t["day"]).isoformat(timespec="minutes"),
                closed=when(done).isoformat(timespec="minutes") if done else None,
                description=t["text"],
            )
        )
    (folder / "maintenance").mkdir(exist_ok=True)
    (folder / "maintenance/tickets.json").write_text(json.dumps({"tickets": out}, indent=1))


def _aalbach(folder, plant, orders, batches, parts, reports, deliveries, sensors, tickets, rng, stamp, past):
    book = Workbook()
    sheet = book.active
    sheet.title = "Aufträge"
    sheet.append(["Auftrag", "Kunde", "Artikel", "Menge", "Wert EUR", "Liefertermin", "Versandt am", "Bemerkung"])
    for o in orders:
        sheet.append(
            [
                o["id"],
                o["customer"],
                o["product"],
                o["qty"],
                f"{o['value'] / 90:.2f}".replace(".", ","),
                o["due"],
                o["shipped"],
                o["note"],
            ]
        )
    folder.mkdir(parents=True, exist_ok=True)
    book.save(folder / "auftraege.xlsx")
    semi = dict(delimiter=";", encoding="cp1252")
    rows_csv(
        folder / "chargen.csv",
        [
            {
                "Charge": b["id"],
                "Artikel": b["product"],
                "Maschine": b["machine"],
                "Materiallos": b["lot"],
                "Stück": b["qty"],
                "Start Soll": b["plan_start"],
                "Ende Soll": b["plan_end"],
                "Start Ist": b["start"],
                "Ende Ist": b["finish"],
            }
            for b in batches
        ],
        **semi,
    )
    rows_csv(
        folder / "zuordnung.csv",
        [{"Auftrag": p["order"], "Charge": p["batch"], "Stück": p["qty"]} for p in parts],
        **semi,
    )
    (folder / "pruefberichte.json").write_text(
        json.dumps(
            [
                {
                    "Bericht": x["id"],
                    "Datum": stamp(x["day"]),
                    "Charge": x["batch"],
                    "Maschine": x["machine"],
                    "Artikel": x["product"],
                    "Ergebnis": "i.O." if x["passed"] else "n.i.O.",
                    "Befund": x["defect"],
                    "Prüfer": x["person"],
                }
                for x in reports
            ],
            ensure_ascii=False,
            indent=1,
        )
    )
    rows = []
    for s, items in sorted(deliveries.items()):
        rows += [
            {
                "Lieferant": plant["suppliers"][s],
                "Los": d["lot"],
                "Material": d["material"],
                "Zugesagt": d["due"].strftime("%d.%m.%Y %H:%M"),
                "Eingang": d["came"].strftime("%d.%m.%Y %H:%M") if d["came"] else "",
            }
            for d in items
        ]
    rows_csv(folder / "lieferungen.csv", rows, **semi)
    long = []  # one row per signal, decimal commas, inches per second instead of mm/s
    for d, m, v, t in sensors:
        at = when(d).strftime("%d.%m.%Y %H:%M")
        long.append({"Zeit": at, "Anlage": m, "Signal": "VIB_IPS", "Wert": f"{v / 25.4:.4f}".replace(".", ",")})
        long.append({"Zeit": at, "Anlage": m, "Signal": "TEMP_C", "Wert": f"{t}".replace(".", ",")})
    rows_csv(folder / "messwerte.csv", long, **semi)
    rows_csv(
        folder / "stoerungen.csv",
        [
            {
                "Nr": t["id"],
                "Anlage": rng("name", t["id"]).choice(
                    [t["machine"], t["machine"].replace(" ", "-"), t["machine"].lower()]
                ),
                "Art": "Störung" if t["kind"] == "stop" else "Wartung",
                "Beginn": stamp(t["day"]),
                "Ende": past(t["end"]),
                "Text": t["text"],
            }
            for t in tickets
        ],
        **semi,
    )
