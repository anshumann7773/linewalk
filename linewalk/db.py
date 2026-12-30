"""Database access. People's requests run as a role that can only see their own factories."""

import os
from contextlib import contextmanager
from pathlib import Path

from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

_pool = None


def pool():
    global _pool
    if _pool is None:
        url = os.environ.get("DATABASE_URL", "postgresql://linewalk:linewalk@localhost/linewalk")
        _pool = ConnectionPool(url, min_size=1, max_size=10, kwargs={"row_factory": dict_row}, open=True)
    return _pool


def make_tables():
    with pool().connection() as db:
        db.execute("select pg_advisory_xact_lock(7001)")
        db.execute(Path(__file__).with_name("schema.sql").read_text())


@contextmanager
def as_importer():
    with pool().connection() as db:
        yield db


@contextmanager
def as_person(factories):
    with pool().connection() as db:
        db.execute("set local role linewalk_reader")
        db.execute("select set_config('app.factories', %s, true)", [",".join(factories)])
        yield db
