"""Read any factory's files. What a file means is written in factories/*.yaml, not here."""

import csv
import json
import os
import re
import time
from datetime import UTC, datetime
from pathlib import Path

import httpx
import yaml
from openpyxl import load_workbook
from pypdf import PdfReader

FACTORIES = Path(__file__).parent.parent / "factories"
DATES = {"due", "shipped", "plan_start", "plan_end", "start", "finish", "received", "at", "opened", "closed"}
NUMBERS = {"qty", "value", "vibration"}


def mapping(factory):
    return yaml.safe_load((FACTORIES / f"{factory}.yaml").read_text(encoding="utf-8"))


def fetch(source, folder, pause=0.3):
    """Return ([(key, place, row)], number of tries)."""
    path, tries = Path(folder) / source["path"], 1
    if source["read"] == "csv":
        with open(path, newline="", encoding=source.get("encoding", "utf-8")) as f:
            rows = [
                (f"row {n}", dict(row))
                for n, row in enumerate(csv.DictReader(f, delimiter=source.get("delimiter", ",")), 2)
            ]
    elif source["read"] == "json":
        rows = [(f"entry {n}", row) for n, row in enumerate(json.loads(path.read_text(encoding="utf-8")), 1)]
    elif source["read"] == "xlsx":
        rows = []
        for sheet in load_workbook(path, read_only=True, data_only=True):
            lines = sheet.iter_rows(values_only=True)
            head = next(lines)
            for n, line in enumerate(lines, 2):
                row = {k: v.isoformat() if isinstance(v, datetime) else v for k, v in zip(head, line)}
                if "sheet_is" in source:
                    row[source["sheet_is"]] = sheet.title
                rows.append((f"sheet {sheet.title}, row {n}", row))
    elif source["read"] == "api":
        rows, tries = fetch_api(source, pause)
    else:
        raise ValueError(f"unknown way to read: {source['read']}")

    out, seen = [], {}
    for place, row in rows:
        if any(row.get(k) != v for k, v in source.get("only", {}).items()):
            continue
        key = str(row.get(source["key"]) if "key" in source else place)
        seen[key] = seen.get(key, 0) + 1
        if seen[key] > 1:
            key += f" (copy {seen[key]})"
        out.append((key, f"{source['path']}, {place}", row))
    return out, tries


def fetch_api(source, pause, limit=8):
    """The maintenance system fails often. Try again with growing waits; drop rows that a page repeats."""
    base, tries = os.environ[source["url"]], 0
    found, page = {}, 1
    with httpx.Client(timeout=3) as web:
        while page:
            for turn in range(limit):
                tries += 1
                try:
                    reply = web.get(f"{base}/tickets", params={"page": page})
                    reply.raise_for_status()
                    body = reply.json()
                    break
                except (httpx.HTTPError, ValueError):
                    if turn == limit - 1:
                        raise
                    time.sleep(pause * 2 ** min(turn, 4))
            for row in body[source["rows"]]:
                found[row[source["key"]]] = row
            page = body.get("next")
    return [(f"ticket {key}", row) for key, row in found.items()], tries


def understand(row, source, rules):
    """Turn one raw row into the shared names, units and types. Unreadable values become None and are reported."""
    out, bad = {}, []
    for name, how in source["fields"].items():
        how = how if isinstance(how, dict) else {"from": how}
        value = row.get(how["from"])
        value = value.strip() if isinstance(value, str) else value
        if value in (None, ""):
            out[name] = None
            continue
        try:
            if name in DATES:
                value = to_date(value, rules["dates"])
            elif name in NUMBERS:
                if isinstance(value, str) and rules.get("decimal") == ",":
                    value = value.replace(".", "").replace(",", ".")
                value = float(value) * how.get("scale", 1)
            elif "words" in how:
                value = how["words"][value.lower()]
        except (ValueError, KeyError):
            bad.append(f"{how['from']}: {value}")
            value = None
        out[name] = value
    return out, bad


def to_date(text, formats):
    for pattern in formats:
        try:
            return datetime.strptime(text, pattern).replace(tzinfo=UTC)
        except ValueError:
            pass
    return datetime.fromisoformat(text).replace(tzinfo=UTC)


def read_manuals(rules, folder):
    """One row per PDF page, with the machines it is about and the vibration limit, if the page has one."""
    about = rules["manuals"]
    for path in sorted((Path(folder) / about["folder"]).glob("*.pdf")):
        kinds = [k for k, name in about["machines"].items() if name == path.stem]
        for number, page in enumerate(PdfReader(path).pages, 1):
            text = page.extract_text()
            found = re.search(about["limit"], text)
            limit = float(found.group(1).replace(",", ".")) if found else None
            yield dict(
                manual=path.stem,
                page=number,
                text=text,
                kinds=kinds,
                limit=limit,
                place=f"{about['folder']}/{path.name}, page {number}",
            )
