# Results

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
- **A simple rule finds more of them.** Warning whenever a batch is behind plan or has failed its check finds 279 of the 865, but with more false alarms: 279 of 334 warnings were right (84%, Linewalk 99%).
- The other 6.8% of the reports go to a person. If that person answers correctly, the biggest cause is named for 86.3% of the late orders.
- All 7,289 statements cite rows that contain the batch, lot or machine they name.
- Importing one factory takes under half a second.
- Picking the right look-up for 27 new questions: 18 right with simple rules, 23 right when a small free model (Qwen3 1.7B, run locally) helps where the rules have no answer. The questions were written for this test, not by people in a factory.

## Limits

- The simulator is simpler than a real factory, and this project makes both the mistakes and the code that finds them. Real data would be harder.
- In the simulated data an order-to-batch link can be missing, but never wrong. That is why no wrong order was named.
- The replay is an estimate. It keeps the recorded run times and the order of the queue, while a real planner would move work around.
- The hall is a picture of the data, not of a real building. Shaking is enlarged so that you can see it.
- "Did it help?" compares two simulated futures. It does not prove a benefit in a real factory.
- How much time it saves a person has not been measured yet.
- Signing in is only a demo. A real site needs its own login.
