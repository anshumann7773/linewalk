"""Decide which real thing a hand-typed name means.

The rule: a machine may tidy up spelling, but it may not overrule a person.
If a typed number belongs to a real batch that does not fit, a person decides.
"""

import re
from datetime import timedelta


def tidy(typed, pattern):
    """'b 2O31' -> 'B-2031'. Returns None when there is no usable number."""
    if not typed:
        return None
    text = str(typed).upper()
    text = re.sub(r"(?<=\d)O|O(?=\d)", "0", text)
    text = re.sub(r"(?<=\d)O|O(?=\d)", "0", text)
    numbers = re.findall(r"\d+", text)
    return pattern.format(int(numbers[-1])) if numbers else None


def machine_key(name):
    """'CNC-04', 'cnc 4' and 'Cnc04' are one machine."""
    letters = re.sub(r"[^A-Z]", "", str(name or "").upper())
    numbers = re.findall(r"\d+", str(name or ""))
    return letters + (str(int(numbers[-1])) if numbers else "")


def one_slip(a, b):
    """True when one changed digit, or two swapped neighbours, turn a into b."""
    if len(a) != len(b) or a == b:
        return False
    wrong = [i for i in range(len(a)) if a[i] != b[i]]
    swapped = len(wrong) == 2 and wrong[1] == wrong[0] + 1 and a[wrong[0]] == b[wrong[1]] and a[wrong[1]] == b[wrong[0]]
    return len(wrong) == 1 or swapped


def fits(report, batch):
    """Could this report be about this batch? Same machine, same product, and written soon after it was made."""
    return (
        batch["finish"] is not None
        and report["at"] is not None
        and report["product"] == batch["product"]
        and machine_key(report["machine"]) == machine_key(batch["machine"])
        and batch["finish"] <= report["at"] <= batch["finish"] + timedelta(days=10)
    )


def match_reports(reports, batches, pattern, decisions):
    """Fill in report['batch'] and report['how']. Returns the cases a person has to decide."""
    ask, open_reports = [], []
    for r in reports:
        typed, r["batch"] = r["typed"], None
        guess = tidy(typed, pattern)
        known = batches.get(guess)
        if r["key"] in decisions:
            r["batch"], r["how"] = decisions[r["key"]], "confirmed" if decisions[r["key"]] else "unknown"
        elif known and fits(r, known):
            r["batch"], r["how"] = guess, "exact" if typed == guess else "cleaned"
        else:
            open_reports.append((r, guess, known))

    seen = {}
    for r in reports:
        if r["batch"]:
            seen.setdefault(r["batch"], []).append(r)
    for r, guess, known in open_reports:
        near = [b["id"] for b in batches.values() if fits(r, b) and guess and one_slip(guess, b["id"])]
        if not known and len(near) == 1:
            r["batch"], r["how"] = near[0], "corrected"
            continue

        # A batch still needs a report if it has none, or if the last one before this said "fail".
        def needs(b):
            before = [x for x in seen.get(b["id"], []) if x["at"] and x["at"] < r["at"]]
            after = [x for x in seen.get(b["id"], []) if x["at"] and x["at"] > r["at"]]
            if before:
                return max(before, key=lambda x: x["at"])["result"] == "fail"
            return not after or r["result"] == "fail"

        wide = [b["id"] for b in batches.values() if fits(r, b) and needs(b)]
        choices = near or wide
        r["how"] = "unknown"
        ask.append((r, choices[0] if len(choices) == 1 else None, sorted(set(choices + ([guess] if known else [])))))
    return ask


def batches_in_note(note, product, batches, pattern):
    """Find batch numbers a person wrote into a free-text remark."""
    width = len(re.search(r"\d+$", pattern.format(1)).group())
    text = re.sub(r"(?<=\d)O|O(?=\d)", "0", re.sub(r"(?<=\d)O|O(?=\d)", "0", (note or "").upper()))
    found = [pattern.format(int(n)) for n in re.findall(rf"\d{{{width}}}(?!\d)", text)]
    return [b for b in dict.fromkeys(found) if b in batches and batches[b]["product"] == product]
