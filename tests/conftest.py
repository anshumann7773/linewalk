import json
import os

os.environ.setdefault("DATABASE_URL", "postgresql://linewalk:linewalk@localhost/linewalk_test")
os.environ["DEMO"] = "1"
os.environ.pop("LLM_URL", None)

import httpx  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from demo_factory import maintenance_api  # noqa: E402
from linewalk import actions, db, read  # noqa: E402


class Bridge:
    """Send calls for the maintenance system straight to the pretend one, without a network."""

    def __init__(self, **_):
        self.web = TestClient(maintenance_api.app)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def get(self, url, **kw):
        return self.web.get(url.removeprefix("http://maintenance"), **kw)


def post(url, timeout=None, **kw):
    return TestClient(maintenance_api.app).post(url.removeprefix("http://maintenance"), **kw)


@pytest.fixture(scope="session")
def web(tmp_path_factory):
    folder = tmp_path_factory.mktemp("data")
    os.environ |= {"DATA": str(folder), "MAINTENANCE_URL": "http://maintenance"}
    keep = httpx.Client, httpx.post
    read.httpx.Client, actions.httpx.post = Bridge, post
    with db.pool().connection() as c:
        c.execute("drop schema public cascade; create schema public; grant usage on schema public to public")
    from linewalk.main import app

    with TestClient(app) as client:
        yield client
    httpx.Client, httpx.post = keep


@pytest.fixture
def as_(web):
    def call(person, method, path, **kw):
        token = web.post("/api/login", json={"person": person}).json()["token"]
        return web.request(method, "/api" + path, headers={"Authorization": f"Bearer {token}"}, **kw)

    return call


@pytest.fixture
def tickets_on_disk():
    return lambda: json.loads((read.Path(os.environ["DATA"]) / "pune/maintenance/tickets.json").read_text())["tickets"]
