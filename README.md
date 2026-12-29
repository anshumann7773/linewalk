# Linewalk

Linewalk shows a factory as a living 3D hall, built only from its records. Pick a problem, and the camera travels back in time from the late order to its cause. Then watch the same weeks again without that problem.

**[Open the live demo](https://anshumann7773.github.io/linewalk/)** in your browser. Nothing to install.

![Rewinding from a late order to a faulty material lot, then replaying the weeks without it](docs/rewind.gif)

A factory keeps its information in many places: orders, supplier spreadsheets, machine sensors, quality reports, maintenance tickets and PDF manuals. The same batch is written five different ways, and some records are missing. Linewalk joins them, follows a late order back to its cause, shows the original rows as proof and suggests what to do.

**The factories are simulated.** That is on purpose: the simulator knows every real cause, so the answers can be checked.

## Try it

```
docker compose up --build
```

Open http://localhost:8000. You are Meera, the operations manager.

1. **Factory floor:** the list shows which problems cost the most late days. Click **Rewind to the cause**, then **What if it had not happened?**
2. Click a machine. It opens, shakes as its sensor recorded, and shows its vibration against the limit in the manual.
3. Drag the time bar into the forecast to see which orders will be late next.
4. **Late orders:** open one, read the original rows behind each statement and create a review ticket.
5. **Actions:** approve it. Let two weeks pass and see what changed.
6. Switch to Ravi, the inspector: customers and prices are hidden, and he can suggest but not approve.
7. Switch to Werk Aalbach, the German factory.

The live demo is one HTML file, made by `demo_factory/bake.py`. It answers only the example questions and cannot import, send or save anything. The full version above can.

A language model is optional. Any server that speaks the OpenAI format should work; it was tested with llama.cpp. For example, with [Ollama](https://ollama.com): `LLM_URL=http://host.docker.internal:11434/v1 LLM_MODEL=qwen3:1.7b docker compose up`.

## Results

Measured on 40 simulated factories that were not used while building (20 per site, 3,529 late orders). `python -m measure.run` repeats it in about a minute.

| | Linewalk | Plain join of the tables |
|---|---|---|
| Names the biggest cause of the delay | **82.5%** | 68.3% |
| Names a real cause, but not the biggest | 8.9% | 14.3% |
| Says it does not know | 4.9% | 12.2% |
| Names a wrong cause | 3.7% | 5.2% |
| Orders found that use a failed batch | **97.0%** | 94.1% |
| Quality reports matched to a batch | **93.2%** (4 of 10,567 wrong) | 68.8% |

- **What costs the most:** the problem that Linewalk ranks first really was the most expensive one in 36 of 40 factories. In 38 of 40 it was among the first three.
- **What will be late next:** 217 of 220 warnings were right. But they cover only a quarter of the 865 open orders that ended up late, because most of those problems had not happened yet.
- The other 6.8% of the reports go to a person. If that person answers correctly, the biggest cause is named for 86.3% of the late orders.
- All 7,289 statements cite rows that contain the batch, lot or machine they name.
- Importing one factory takes under half a second.
- Picking the right look-up for 27 new questions: 18 right with simple rules, 23 right when a small free model (Qwen3 1.7B, run locally) helps where the rules have no answer. I wrote the questions myself.

## How it works

1. **Read.** Every row is stored untouched. A settings file in `factories/` says what the columns mean.
2. **Match.** Spelling is tidied automatically. A number that does not exist is corrected if only one batch fits. If a number belongs to a real batch that does not fit, a person decides, and that decision survives every new import.
3. **Trace.** Ordinary code follows the order to its batches, material, machine stops and the queue before them. For each problem it works out how much earlier the order would have been ready without it.
4. **Replay.** It plays the recorded weeks again with one problem taken out. The difference in late days is what that problem cost. The same replay, run into the coming days, gives the warnings.
5. **Ask.** A question is turned into one of eight fixed look-ups. Simple rules pick it, and the model helps where they have no answer. The model also shortens the result. A sentence is dropped if a number or name in it is not in the facts it cites.
6. **Act.** Nothing happens without a manager's yes. An approved service request is sent to the maintenance system once, even if that system fails halfway.

### Hard parts

| Problem | What happens |
|---|---|
| The maintenance system fails 3 times in 10 | It is asked again with longer waits. If it stays down, the last good rows are used and the screen says so. |
| It saves a ticket and then answers with an error | Every try carries the same key, so no ticket is created twice. |
| People may only see their own factory | PostgreSQL row-level security enforces it, not only the code. |
| Customers and prices are private | They are hidden in lists, answers and original records. |
| A second factory uses German columns, decimal commas and other units | 26 lines of settings, no change to the program. |

## Limits

- The simulator is simpler than a real factory, and I wrote both the mistakes and the code that finds them. Real data would be harder.
- In the simulated data an order-to-batch link can be missing, but never wrong. That is why no wrong order was named.
- The replay is an estimate. It keeps the recorded run times and the order of the queue, while a real planner would move work around.
- The hall is a picture of the data, not of a real building. Shaking is enlarged so that you can see it.
- "Did it help?" compares two simulated futures. It does not prove a benefit in a real factory.
- How much time it saves a person has not been measured yet.
- Signing in is only a demo. A real site needs its own login.

## Develop

Python 3.13, Node 22 and PostgreSQL 16.

```
pip install -r requirements-dev.txt
createdb linewalk_test                 # user and password: linewalk
pytest
cd web && npm ci && npm run build
```

`linewalk/` is the program, `demo_factory/` the simulator, `measure/` the checks, `web/` the screen. OpenTelemetry traces: `OTEL_EXPORTER_OTLP_ENDPOINT=http://jaeger:4318 docker compose --profile tracing up`, then http://localhost:16686.

Built with help from AI tools. MIT licence.
