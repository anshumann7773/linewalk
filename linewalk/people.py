"""Who may do what. The demo signs people in by name; a real factory would plug in its own sign-in here."""

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from dataclasses import dataclass

from fastapi import Header, HTTPException

SECRET = os.environ.get("SECRET", "").encode() or secrets.token_bytes(32)


@dataclass(frozen=True)
class Person:
    id: str
    name: str
    job: str
    factories: tuple
    sees_customers: bool = False
    may_correct: bool = False
    may_approve: bool = False


PEOPLE = {
    p.id: p
    for p in [
        Person("meera", "Meera", "Operations manager", ("pune", "aalbach"), True, True, True),
        Person("jonas", "Jonas", "Plant manager, Aalbach", ("aalbach",), True, True, True),
        Person("ravi", "Ravi", "Quality inspector, Pune", ("pune",), False, True, False),
        Person("lena", "Lena", "Visitor, Pune", ("pune",)),
    ]
}


def sign(person_id, valid=12 * 3600):
    body = base64.urlsafe_b64encode(json.dumps([person_id, int(time.time()) + valid]).encode()).decode()
    return body + "." + hmac.new(SECRET, body.encode(), hashlib.sha256).hexdigest()


def current(authorization: str = Header("")) -> Person:
    body, _, mark = authorization.removeprefix("Bearer ").partition(".")
    if not hmac.compare_digest(mark, hmac.new(SECRET, body.encode(), hashlib.sha256).hexdigest()):
        raise HTTPException(401, "Please sign in")
    person, until = json.loads(base64.urlsafe_b64decode(body))
    if time.time() > until or person not in PEOPLE:
        raise HTTPException(401, "Please sign in again")
    return PEOPLE[person]
