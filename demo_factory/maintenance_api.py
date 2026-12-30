"""A pretend maintenance system that behaves like a bad real one.

It fails, answers slowly and repeats rows between pages. Worst of all, it sometimes
saves a new ticket and then answers with an error, so a careless retry would create it twice.
"""

import json
import os
import random
import time
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request

app = FastAPI()
app.state.failure = float(os.environ.get("FAILURE_RATE", "0.3"))
app.state.created = {}
luck = random.Random(4)


def maybe_fail():
    if luck.random() < app.state.failure:
        if luck.random() < 0.2:
            time.sleep(1)
        raise HTTPException(503, "maintenance system is busy")


@app.get("/tickets")
def tickets(page: int = 1, size: int = 5):
    maybe_fail()
    rows = json.loads((Path(os.environ.get("DATA", "data")) / "pune/maintenance/tickets.json").read_text())["tickets"]
    begin = max((page - 1) * size - 1, 0)  # the last row of the previous page comes again
    end = page * size
    return {"tickets": rows[begin:end], "next": page + 1 if end < len(rows) else None}


@app.post("/tickets")
async def create(request: Request):
    maybe_fail()
    body, key = await request.json(), request.headers.get("Idempotency-Key")
    if key not in app.state.created:
        app.state.created[key] = {"ticket": f"MT-{9000 + len(app.state.created)}", **body}
    maybe_fail()
    return app.state.created[key]


@app.get("/created")
def created():
    return list(app.state.created.values())
