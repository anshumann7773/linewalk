"""Actions wait for a person. Only an approved service request leaves this system, and it is sent once."""

import logging
import os
import time
from datetime import timedelta

import httpx

from .trace import failed

log = logging.getLogger("linewalk")


def send(action, tries=6, pause=0.2):
    """Send a service request to the maintenance system.

    That system sometimes saves a ticket and then answers with an error. The same
    Idempotency-Key on every try makes sure that no ticket is created twice.
    """
    if action["kind"] not in ("service", "repair") or not os.environ.get("MAINTENANCE_URL"):
        return None
    for turn in range(tries):
        try:
            kind = "SERVICE" if action["kind"] == "service" else "URGENT REPAIR"
            reply = httpx.post(
                os.environ["MAINTENANCE_URL"] + "/tickets",
                timeout=3,
                headers={"Idempotency-Key": f"linewalk-{action['factory']}-{action['id']}"},
                json={
                    "asset": action["target"],
                    "type": kind,
                    "description": action["reason"],
                    "approved_by": action["decided_by"],
                },
            )
            reply.raise_for_status()
            return reply.json()["ticket"]
        except (httpx.HTTPError, ValueError):
            time.sleep(pause * 2**turn)
    log.warning("action %s could not be sent; it stays approved and can be sent again", action["id"])
    return None


def before_and_after(f, action, window=timedelta(days=14)):
    """Compare the failed share before and after the action, from the factory's own records."""
    if not action["works_from"] or action["kind"] in ("review", "repair"):
        return None
    field = "machine" if action["kind"] == "service" else "lot"

    def count(begin, end):
        made = [
            b
            for b in f.batches.values()
            if b[field] == action["target"] and b["start"] and begin <= b["start"] < end and f.reports.get(b["id"])
        ]
        return dict(checked=len(made), failed=sum(1 for b in made if failed(f, b["id"])))

    middle = action["works_from"]
    return dict(before=count(middle - window, middle), after=count(middle, middle + window))
