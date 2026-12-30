"""Answer questions in plain language.

The language model never sees the database and never states a fact of its own.
It does two small jobs: pick one of the tools below, and put the tool's facts into
a short summary. Both are checked by ordinary code. Without a model, simple rules
pick the tool and the facts are shown as they are.
"""

import json
import os
import re

import httpx

from .match import machine_key, tidy
from .telemetry import step
from .trace import DAY, affected, days, explain, failed, late_days, length, show, why_failed

HOWS = {
    "late_orders": (
        "List the orders that are late now, worst first. Also for questions about which orders need attention."
    ),
    "why_late": "Explain why one order is late. Needs the order number.",
    "affected_orders": "List the orders that one batch touches. Needs the batch number.",
    "lot_report": "What happened with one material lot. Needs the lot number.",
    "supplier_report": "Compare suppliers: late deliveries and failed material.",
    "machine_report": "Condition of one machine: vibration, stops, failed batches. Needs the machine name.",
    "manual": "Look up instructions or limits in the machine manuals. Needs search words.",
    "data_problems": "Records that are missing, repeated or do not match.",
    "cannot_answer": (
        "The question is about something else, for example prices, people, forecasts or general knowledge."
    ),
}


def fact(text, sources):
    return dict(text=text, sources=[s for s in dict.fromkeys(sources) if s])


def late_orders(f, about, person, db):
    late = sorted(
        (o for o in f.orders.values() if late_days(f, o) and not o["shipped"]), key=lambda o: -late_days(f, o)
    )
    out = [fact(f"{len(late)} orders are past their date and have not left yet.", [])] if len(late) != 1 else []
    for o in late[:8]:
        story = explain(f, o["id"])
        who = f" for {o['customer']}" if person.sees_customers and o["customer"] else ""
        why = f" Main cause: {name_cause(story['cause'])}." if story["cause"] else " The cause is not in the data."
        out.append(
            fact(
                f"{o['id']}{who} is {length(late_days(f, o))} late.{why}",
                [o["record"], *(story["cause"] or {"sources": []})["sources"]],
            )
        )
    return out


def name_cause(c):
    return {
        "late_lot": f"lot {c['about']} came late",
        "bad_lot": f"faulty material in lot {c['about']}",
        "wear": f"wear on machine {c['about']}",
        "stop": f"machine {c['about']} stood still",
        "scrap": f"batch {c['about']} failed for an unknown reason",
        "unknown": "a wait that no record explains",
    }[c["kind"]]


def why_late(f, about, person, db):
    story = explain(f, about)
    o = f.orders[about]
    left = f"left on {show(o['shipped'])}" if o["shipped"] else "has not left yet"
    if not story["late"]:
        return [fact(f"{about} is not late. It was promised for {show(o['due'])} and {left}.", [o["record"]])]
    out = [
        fact(
            f"{about} was promised for {show(o['due'])} and {left}. It is {length(story['late'])} late.", [o["record"]]
        )
    ]
    out += [fact(s["text"], s["sources"]) for s in story["steps"][:3]]
    return out + [fact(g, [o["record"]]) for g in story["gaps"]]


def affected_orders(f, about, person, db):
    a, bad = affected(f, about), failed(f, about)
    names = ", ".join(s["order"] for s in a["sure"]) or "no orders"
    out = [fact(f"{about} went into {names}.", a["sources"][:1] + [s for x in a["sure"] for s in x["sources"][:1]])]
    if bad:
        reason = why_failed(f, about)
        out.append(fact(f"{about} failed its check on {show(bad['at'])}. {reason['text']}", reason["sources"]))
    late = [s for s in a["sure"] if s["late"]]
    if late:
        out.append(
            fact(
                "Late among them: " + ", ".join(f"{s['order']} ({length(s['late'])})" for s in late) + ".",
                [x for s in late for x in s["sources"]],
            )
        )
    out += [fact("Possibly also " + m["order"] + ". " + m["why"], m["sources"]) for m in a["maybe"]]
    return out


def lot_report(f, about, person, db):
    lot = f.lots[about]
    made = [b for b in f.batches.values() if b["lot"] == about]
    checked = [b for b in made if f.reports.get(b["id"])]
    bad = [b for b in checked if failed(f, b["id"])]
    came = f"arrived on {show(lot['received'])}" if lot["received"] else "has no arrival date"
    return [
        fact(f"Lot {about} from {lot['supplier']} was promised for {show(lot['due'])} and {came}.", [lot["record"]]),
        fact(
            f"{len(made)} batches use it. {len(checked)} were checked and {len(bad)} failed"
            + (": " + ", ".join(b["id"] for b in bad) if bad else "")
            + ".",
            [b["record"] for b in made] + [failed(f, b["id"])["record"] for b in bad],
        ),
    ]


def supplier_report(f, about, person, db):
    out, by = [], {}
    for lot in f.lots.values():
        if lot["due"] <= f.now:
            by.setdefault(lot["supplier"], []).append(lot)
    rows = []
    for supplier, lots in by.items():
        late = [x for x in lots if (x["received"] or x["due"]) > x["due"] + DAY]
        bad = [
            x
            for x in lots
            if sum(
                1
                for b in f.batches.values()
                if b["lot"] == x["id"] and failed(f, b["id"]) and why_failed(f, b["id"])["kind"] == "bad_lot"
            )
            >= 2
        ]
        rows.append((len(late) + len(bad), supplier, lots, late, bad))
    for _, supplier, lots, late, bad in sorted(rows, key=lambda r: -r[0]):
        text = f"{supplier}: {len(late)} of {len(lots)} lots came more than a day late"
        text += f" (worst {length(max(days(x['received'] - x['due']) for x in late))})" if late else ""
        out.append(
            fact(
                f"{text}, and {len(bad)} {'looks' if len(bad) == 1 else 'look'} faulty.",
                [x["record"] for x in late + bad] or [x["record"] for x in lots],
            )
        )
    return out


def machine_report(f, about, person, db):
    line = [b for b in f.queue[about] if b["start"]]
    last, limit = line[-5:], f.limits.get(about)
    out = []
    shaken = [f.wobble[b["id"]] for b in last if b["id"] in f.wobble]
    if shaken and limit:
        average = sum(w["average"] for w in shaken) / len(shaken)
        word = "over" if average > limit["limit"] else "under"
        out.append(
            fact(
                f"{about} averaged {average:.1f} mm/s in its last {len(shaken)} batches, which is {word} the "
                f"manual's limit of {limit['limit']:.1f} mm/s.",
                [limit["record"]] + [w["record"] for w in shaken],
            )
        )
    bad = [b for b in line[-15:] if failed(f, b["id"])]
    out.append(
        fact(
            f"{len(bad)} of its last {len(line[-15:])} batches failed the quality check.",
            [failed(f, b["id"])["record"] for b in bad] or [b["record"] for b in line[-15:]],
        )
    )
    for t in f.tickets.get(about, [])[-3:]:
        until = f" to {show(t['closed'])}" if t["closed"] else ", still open"
        out.append(
            fact(
                f"{'Stop' if t['kind'] == 'stop' else 'Service'} from {show(t['opened'])}{until}: {t['text']}.",
                [t["record"]],
            )
        )
    return out


def manual(f, about, person, db):
    words = {w for w in re.findall(r"\w{4,}", about.lower())}
    pages = db.execute("select * from manual_pages where factory = %s", [f.id]).fetchall()
    squeezed = re.sub(r"[^A-Z0-9]", "", re.sub(r"\b0+", "", about.upper().replace("-", " ")))
    machine = next((m for m in f.queue if machine_key(m) in squeezed), None)

    def score(p):
        text, title = p["text"].lower(), p["manual"].lower()
        return (
            sum(w[:6] in text for w in words) + 2 * any(w[:4] in title for w in words) + 2 * (machine in p["machines"])
        )

    best = sorted((p for p in pages if sum(w[:6] in p["text"].lower() for w in words)), key=lambda p: -score(p))[
        : 2 if not machine else 1
    ]
    return [
        fact(
            f"{p['manual'].replace('_', ' ')}, page {p['page']}: " + " ".join(p["text"].split("\n")[1:]), [p["record"]]
        )
        for p in best
    ]


def data_problems(f, about, person, db):
    rows = db.execute(
        "select kind, count(*) as n, array_agg(record) as records, min(text) as example from problems where "
        "factory = %s group by kind order by n desc",
        [f.id],
    ).fetchall()
    return [fact(f"{r['n']} × {r['kind']}. Example: {r['example']}.", r["records"]) for r in rows]


TOOLS = dict(
    late_orders=late_orders,
    why_late=why_late,
    affected_orders=affected_orders,
    lot_report=lot_report,
    supplier_report=supplier_report,
    machine_report=machine_report,
    manual=manual,
    data_problems=data_problems,
)


# ---- choosing the tool


def find_names(question, f, ids):
    """Real order, batch, lot and machine names in the question, however they are typed."""
    out = {}
    for typed in re.findall(r"[A-Za-z]*[-/ ]?(?:\d\d/)?\d{3,5}", question):
        letters = re.sub(r"[^A-Z]", "", typed.upper())
        for kind, known in (("order", f.orders), ("batch", f.batches), ("lot", f.lots)):
            real = tidy(typed, ids[kind])
            prefix = re.sub(r"[^A-Z]", "", re.sub(r"\{.*", "", ids[kind]))
            if real in known and (
                letters == prefix or kind not in out and letters not in ("SO", "A", "B", "CH", "L", "LS")
            ):
                out.setdefault(kind, real)
    squeezed = {machine_key(m): m for m in f.queue}
    for typed in re.findall(r"[A-Za-z]{2,5}[- ]?\d{1,2}\b", question):
        if machine_key(typed) in squeezed:
            out["machine"] = squeezed[machine_key(typed)]
    return out


NEEDS = dict(why_late="order", affected_orders="batch", lot_report="lot", machine_report="machine")


def not_in_data(question, ids):
    """A number with an order, batch or lot prefix that find_names did not recognise."""
    for pattern in ids.values():
        prefix = re.escape(re.sub(r"[-/{].*", "", pattern))
        if found := re.search(rf"\b{prefix}[-/ ]?(?:\d\d/)?\d{{3,5}}\b", question, re.I):
            return found.group()
    return None


def by_rules(question, names):
    q = question.lower()

    def has(*words):
        return any(w in q for w in words)

    if has("manual", "limit", "how do i", "how should", "instruction", "what does the book"):
        return "manual"
    if has("supplier", "vendor", "deliver"):
        return "supplier_report"
    for tool, kind in NEEDS.items():
        if kind in names:
            return tool
    if has(
        "mismatch", "missing", "duplicate", "data problem", "data quality", "do not match", "don't match", "unmatched"
    ):
        return "data_problems"
    if has("late", "delay", "overdue", "attention", "behind"):
        return "late_orders"
    return "cannot_answer"


def talk(messages, schema=None, words=220):
    """One call to any server that speaks the OpenAI format, such as Ollama or llama.cpp."""
    body = dict(
        model=os.environ.get("LLM_MODEL", "qwen3:4b"),
        messages=messages,
        temperature=0,
        max_tokens=words,
        chat_template_kwargs={"enable_thinking": False},
        reasoning_effort="none",
    )
    if schema:
        body["response_format"] = {"type": "json_schema", "json_schema": {"name": "choice", "schema": schema}}
    key = os.environ.get("LLM_KEY")
    reply = httpx.post(
        os.environ["LLM_URL"] + "/chat/completions",
        json=body,
        timeout=60,
        headers={"Authorization": f"Bearer {key}"} if key else {},
    )
    reply.raise_for_status()
    return re.sub(r"<think>.*?</think>", "", reply.json()["choices"][0]["message"]["content"], flags=re.S).strip()


def by_model(question, names):
    tools = "\n".join(f"- {name}: {how}" for name, how in HOWS.items())
    found = ", ".join(f"{k} {v}" for k, v in names.items()) or "none"
    schema = {"type": "object", "properties": {"tool": {"enum": list(HOWS)}}, "required": ["tool"]}
    text = talk(
        [
            {
                "role": "system",
                "content": f"Choose the one tool that answers a factory manager's question.\n{tools}\nAnswer as JSON.",
            },
            {"role": "user", "content": f"Question: {question}\nNames found in the question: {found}"},
        ],
        schema,
        40,
    )
    return json.loads(text)["tool"]


def choose(question, names):
    """The rules go first. A small model chose worse than they did, so it only helps where they have no answer."""
    tool = by_rules(question, names)
    if tool == "cannot_answer" and os.environ.get("LLM_URL"):
        try:
            with step("model chooses tool"):
                return by_model(question, names), "model"
        except (httpx.HTTPError, ValueError, KeyError):
            pass  # the model is down: the rules' choice stands
    return tool, "rules"


# ---- the summary and its check


def summarise(question, facts):
    listed = "\n".join(f"[{i}] {x['text']}" for i, x in enumerate(facts, 1))
    return talk(
        [
            {
                "role": "system",
                "content": "Answer the question in at most three short sentences. Use only the numbered facts. "
                "End every sentence with the number of its fact, like this [2]. Copy names and numbers exactly.",
            },
            {"role": "user", "content": f"Facts:\n{listed}\n\nQuestion: {question}"},
        ]
    )


def checked(text, facts):
    """Keep a sentence only if it cites a fact and every number and name in it appears in the facts it cites."""
    kept, dropped = [], []
    mark = r"\[\d+(?:, ?\d+)*\]"
    if re.match(mark, text.strip()):  # some models put the number before the sentence
        sentences = re.split(rf"\s+(?={mark})|(?<=[.!?])\s+|\n+", re.sub(rf"({mark})\s+", r"\1", text))
    else:
        sentences = re.split(rf"(?<=\])\.?\s+|(?<=[.!?])\s+(?!{mark})|\n+", text)
    for sentence in map(str.strip, sentences):
        cited = [int(n) for group in re.findall(mark, sentence) for n in re.findall(r"\d+", group)]
        plain = re.sub(mark, "", sentence).strip(" .")
        if not plain:
            continue
        proof = " ".join(facts[n - 1]["text"] for n in cited if 0 < n <= len(facts)).lower()
        proof_tokens = set(re.findall(r"[a-z]*[-/]?\d[\d.,/]*\d|\d", proof))
        tokens = re.findall(r"[a-z]*[-/]?\d[\d.,/]*\d|\d", plain.lower())
        if cited and all(0 < n <= len(facts) for n in cited) and all(t in proof_tokens for t in tokens):
            kept.append(dict(text=plain, facts=cited))
        else:
            dropped.append(sentence)
    return kept, dropped


def answer(f, question, person, ids, db):
    names = find_names(question, f, ids)
    if not names and (typed := not_in_data(question, ids)):
        return dict(
            tool="cannot_answer",
            about=typed,
            chosen_by="rules",
            facts=[],
            summary=[],
            dropped=0,
            message=f"{typed} is not in this factory's data.",
        )
    tool, chosen_by = choose(question, names)
    need = NEEDS.get(tool)
    out = dict(tool=tool, about=names.get(need), chosen_by=chosen_by, facts=[], summary=[], dropped=0)
    if tool == "cannot_answer":
        return out | dict(
            message="I can only answer questions about this factory's orders, batches, material, machines, "
            "manuals and data problems."
        )
    if need and need not in names:
        return out | dict(message=f"I need a {need} that exists in the data. Please add its number or name.")
    with step("collect facts", tool=tool):
        out["facts"] = TOOLS[tool](f, names.get(need, question), person, db)
    if not out["facts"]:
        return out | dict(message="I found nothing about this in the data.")
    if os.environ.get("LLM_URL"):
        try:
            with step("model writes summary"):
                kept, dropped = checked(summarise(question, out["facts"]), out["facts"])
                out["summary"], out["dropped"] = kept[:3], len(dropped)  # small models like to go on
        except (httpx.HTTPError, ValueError, KeyError):
            pass
    return out
