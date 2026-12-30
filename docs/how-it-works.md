# How it works

1. **Read.** Every row is stored untouched. A settings file in `factories/` says what the columns mean.
2. **Match.** Spelling is tidied automatically. A number that does not exist is corrected if only one batch fits. If a number belongs to a real batch that does not fit, a person decides, and that decision survives every new import.
3. **Trace.** Ordinary code follows the order to its batches, material, machine stops and the queue before them. For each problem it works out how much earlier the order would have been ready without it.
4. **Replay.** It plays the recorded weeks again with one problem taken out. The difference in late days is what that problem cost. The same replay, run into the coming days, gives the warnings.
5. **Ask.** A question is turned into one of eight fixed look-ups. Simple rules pick it, and the model helps where they have no answer. The model also shortens the result. A sentence is dropped if a number or name in it is not in the facts it cites.
6. **Act.** Nothing happens without a manager's yes. An approved service request is sent to the maintenance system once, even if that system fails halfway.

## Hard parts

| Problem | What happens |
|---|---|
| The maintenance system fails 3 times in 10 | It is asked again with longer waits. If it stays down, the last good rows are used and the screen says so. |
| It saves a ticket and then answers with an error | Every try carries the same key, so no ticket is created twice. |
| People may only see their own factory | PostgreSQL row-level security enforces it, not only the code. |
| Customers and prices are private | They are hidden in lists, answers and original records. |
| A second factory uses German columns, decimal commas and other units | 26 lines of settings, no change to the program. |

## Where to look in the code

| File | What it does |
|---|---|
| `linewalk/importer.py`, `match.py` | Read the files, keep every row, tidy up the numbers |
| `linewalk/trace.py` | Follow a late order back to its causes |
| `linewalk/replay.py` | Play the weeks again without one problem, warn about the next late orders |
| `linewalk/ask.py` | Turn a question into a look-up, check every sentence of the answer |
| `linewalk/actions.py` | Suggest, approve and send, once |
| `web/src/floor/` | The 3D hall: the building, the crates, the camera |
| `demo_factory/` | The simulator that makes both factories, and knows the real causes |
| `measure/` | Compares the answers with the real causes |

## Add a factory

A new factory is one settings file in `factories/`. It says where the files are and what the columns mean. This part of `aalbach.yaml` reads sensor data with German column names and converts inches per second to millimetres per second:

```yaml
  - {name: sensors, label: Messwerte, gives: reading, read: csv, delimiter: ";", encoding: cp1252, path: messwerte.csv, only: {Signal: VIB_IPS},
     fields: {at: Zeit, machine: Anlage, vibration: {from: Wert, scale: 25.4}}}
```

The whole file for Werk Aalbach has 26 lines.
