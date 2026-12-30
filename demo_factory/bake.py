"""Put the whole demo into one HTML file that needs no server.

    cd web && npm run build -- --mode onepage && cd .. && python -m demo_factory.bake

The file holds the real answers of the running app for one signed-in manager. Nothing in it
is calculated differently; it only cannot import, send or save anything.
"""

import json
import re
import sys
from pathlib import Path

from fastapi.testclient import TestClient

ROOT = Path(__file__).parent.parent
PERSON = "meera"


def sources_in(value):
    if isinstance(value, dict):
        for k, v in value.items():
            if k in ("sources", "evidence") and isinstance(v, list):
                yield from (i for i in v if isinstance(i, int))
            elif k in ("source", "record") and isinstance(v, int):
                yield v
            else:
                yield from sources_in(v)
    elif isinstance(value, list):
        for v in value:
            yield from sources_in(v)


def answers():
    from linewalk import importer
    from linewalk.main import app

    with TestClient(app) as web:
        token = web.post("/api/login", json={"person": PERSON}).json()["token"]
        web.headers["Authorization"] = f"Bearer {token}"

        def get(path):
            reply = web.get("/api" + path)
            reply.raise_for_status()
            return reply.json()

        me = get("/me")
        out = {"/people": [p for p in get("/people") if p["id"] == PERSON], "/me": me}
        examples = re.findall(
            r'"([^"]+\?)"', next(x for x in (ROOT / "web/src/Ask.tsx").read_text().splitlines() if "EXAMPLES =" in x)
        )
        for name in (f["id"] for f in me["factories"]):
            for _ in range(5):  # the pretend maintenance system fails now and then; the page should show it working
                if all(s["ok"] for s in get(f"/{name}/today")["sources"]):
                    break
                importer.bring_in(name, importer.data_folder() / name)
            else:
                raise SystemExit(f"A source of {name} did not answer, so the page would be incomplete.")
            today = out[f"/{name}/today"] = get(f"/{name}/today")
            floor = out[f"/{name}/floor"] = get(f"/{name}/floor")
            out[f"/{name}/problems"] = get(f"/{name}/problems")
            for id in {o["id"] for o in today["late"]} | {i for p in floor["problems"] for i in p["orders"]}:
                order = out[f"/{name}/orders/{id}"] = get(f"/{name}/orders/{id}")
                batch = (order["cause"] or {}).get("failed_batch") or order.get("slowest")
                if batch:
                    touched = out[f"/{name}/batch?id={batch}"] = web.get(
                        f"/api/{name}/batch", params={"id": batch}
                    ).json()
                    for other in touched["sure"]:
                        out[f"/{name}/orders/{other['order']}"] = get(f"/{name}/orders/{other['order']}")
            for q in examples:
                out[f"/{name}/ask {q}"] = web.post(f"/api/{name}/ask", json={"question": q}).json()
            ids = sorted(set(sources_in([v for k, v in out.items() if k.startswith(f"/{name}/")])))
            rows = [
                r
                for i in range(0, len(ids), 60)
                for r in get(f"/{name}/records?ids=" + ",".join(map(str, ids[i : i + 60])))
            ]
            out[f"/{name}/records"] = {r["id"]: r for r in rows}
        # Pages opened from an order need its slowest batch too.
        for key in [k for k in out if "/orders/" in k]:
            name, order = key.split("/")[1], out[key]
            batch = (order["cause"] or {}).get("failed_batch") or order.get("slowest")
            if batch and f"/{name}/batch?id={batch}" not in out:
                out[f"/{name}/batch?id={batch}"] = web.get(f"/api/{name}/batch", params={"id": batch}).json()
        return out


def page(data):
    dist = ROOT / "web/dist-onepage"
    html = (dist / "index.html").read_text()
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    script = "".join(p.read_text() for p in sorted((dist / "assets").glob("*.js"))).replace("</script", "<\\/script")
    style = "".join(p.read_text() for p in (dist / "assets").glob("*.css"))
    html = re.sub(r'\s*<script type="module".*?</script>|\s*<link rel="stylesheet".*?>', "", html)
    html = html.replace("</head>", f"<style>{style}</style></head>", 1)
    return html.replace(
        "</body>",
        f'<script type="application/json" id="baked">{text}</script><script type="module">{script}</script></body>',
        1,
    )


if __name__ == "__main__":
    target = Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "data/linewalk.html")
    target.parent.mkdir(exist_ok=True)
    target.write_text(page(answers()))
    print(f"{target}: {target.stat().st_size / 1e6:.1f} MB")
