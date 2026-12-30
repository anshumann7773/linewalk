# Linewalk

[![tests](https://github.com/anshumann7773/linewalk/actions/workflows/tests.yml/badge.svg)](https://github.com/anshumann7773/linewalk/actions/workflows/tests.yml)
[![demo](https://github.com/anshumann7773/linewalk/actions/workflows/demo.yml/badge.svg)](https://github.com/anshumann7773/linewalk/actions/workflows/demo.yml)

**Why is this order late?** Linewalk rebuilds a factory in 3D from its records, travels back in time to the cause, and shows the same weeks without it.

### [Open the live demo](https://anshumann7773.github.io/linewalk/)

It runs in your browser. Nothing to install.

![Rewinding from a late order to a faulty material lot, then replaying the weeks without it](docs/rewind.webp)

The answer is usually spread over order lists, supplier spreadsheets, sensors, quality reports, maintenance tickets and PDF manuals, and the same batch is written five different ways. Linewalk joins them, names the cause, shows the original rows as proof and suggests what to do. A manager decides.

| | |
|---|---|
| ![An open machine with its vibration chart](docs/machine.jpg) **Open a machine.** It shakes as its sensor recorded. | ![Two counters: 19 late days happened, 0 without the problem](docs/without.jpg) **Take a problem away.** 19 late days become 0. |
| ![A late order with the rows behind its cause](docs/order.jpg) **Check the proof.** Every statement leads to the original rows. | ![The German factory](docs/aalbach.jpg) **Add a factory.** 26 lines of settings, no new code. |

## Results

The factories are simulated on purpose: the simulator knows every real cause, so the answers can be checked. These are 40 factories that were not used while building, with 3,529 late orders.

| | Linewalk | Plain join of the tables |
|---|---|---|
| Names the biggest cause of the delay | **82.5%** | 68.3% |
| Names a real cause, but not the biggest | 8.9% | 14.3% |
| Says it does not know | 4.9% | 12.2% |
| Names a wrong cause | 3.7% | 5.2% |
| Orders found that use a failed batch | **97.0%** | 94.1% |
| Quality reports matched to a batch | **93.2%** (4 of 10,567 wrong) | 68.8% |

It also warned of 220 orders that would be late next, and 217 really were. That is only a quarter of all 865 that ended up late. A simple rule (a batch is behind plan or has failed) finds 279, with 55 false alarms instead of 3. [All results and limits](docs/results.md)

## How it works

```mermaid
flowchart LR
  F[Orders, suppliers, sensors,<br/>quality, tickets, manuals] --> R[Read<br/>keep every row]
  R --> M[Match<br/>tidy up batch numbers]
  M -->|unclear| P([A person decides])
  P --> M
  M --> T[Trace<br/>order back to cause]
  T --> W[Replay<br/>without the problem]
  T --> Q[Ask<br/>answers with sources]
  W --> A[Suggest an action]
  A --> Y([A manager approves])
  Y --> S[Send it once]
```

Ordinary code finds the causes. A language model is optional: it only helps to understand questions and to shorten answers, and every number and name it writes is checked against the facts. [More about each step](docs/how-it-works.md)

Built with Python, FastAPI, PostgreSQL, TypeScript, React, three.js, Docker and OpenTelemetry.

## Run it

```
docker compose up --build
```

Open http://localhost:8000. You are Meera, the operations manager.

1. **Factory floor:** click **Rewind to the cause**, then **What if it had not happened?** Drag the time bar into the forecast to see which orders will be late next.
2. **Late orders:** open one, read its records and ask for a review.
3. **Actions:** approve it, let two weeks pass and see what changed.
4. Switch to Ravi, the inspector: customers and prices are hidden, and he can suggest but not approve.

The live demo is a single HTML file. It answers only the example questions and saves nothing.

To add a language model, use any server that speaks the OpenAI format. For example, with [Ollama](https://ollama.com): `LLM_URL=http://host.docker.internal:11434/v1 LLM_MODEL=qwen3:1.7b docker compose up`. It was tested with llama.cpp.

## Develop

Python 3.13, Node 22 and PostgreSQL 16.

```
pip install -r requirements-dev.txt
createdb linewalk_test                 # user and password: linewalk
pytest
python -m measure.run                  # the results table, about a minute
cd web && npm ci && npm run build
```

OpenTelemetry traces: `OTEL_EXPORTER_OTLP_ENDPOINT=http://jaeger:4318 docker compose --profile tracing up`, then http://localhost:16686.

Built with help from AI tools. MIT licence.
