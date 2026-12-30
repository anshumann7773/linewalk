import { type Batch, day, type Order } from "./api";

const DAY = 86400000;
const at = (iso: string) => new Date(iso).getTime();

/** What was planned, what happened, and where the order lost its time. */
export function Timeline({ order, show }: { order: Order; show: (ids: number[], title: string) => void }) {
  const end = Math.max(at(order.shipped ?? order.now), at(order.due)) + 1.2 * DAY;
  const begin =
    Math.min(
      ...order.batches
        .flatMap((b) => [
          b.plan_start,
          b.lot_due && at(b.lot_due) > at(b.plan_start) - 4 * DAY ? b.lot_due : b.plan_start,
        ])
        .map(at),
    ) -
    0.6 * DAY;
  const x = (t: number) => `${(Math.min(Math.max((t - begin) / (end - begin), 0), 1) * 100).toFixed(2)}%`;
  const span = (from: number, to: number) => ({ left: x(from), width: `calc(${x(Math.max(to, from))} - ${x(from)})` });
  const total = (end - begin) / DAY;
  const every = Math.ceil(total / 9);
  const first = Math.ceil(begin / DAY) * DAY;
  const ticks = Array.from({ length: Math.ceil(total / every) }, (_, i) => first + i * every * DAY).filter(
    (t) => t < end - 0.4 * DAY,
  );

  const row = (b: Batch) => {
    const now = at(order.now);
    const until = b.passed ? at(b.passed) : at(order.shipped ?? order.now);
    const begun = b.start ? at(b.start) : now;
    return (
      <div className="line" key={b.id}>
        <button className="line-name" onClick={() => show(b.sources, `${b.id} on ${b.machine}`)}>
          <b>{b.id}</b>
          <span>
            {b.machine}, {b.state}
          </span>
        </button>
        <div className="track">
          <i className="bar plan" style={span(at(b.plan_start), at(b.plan_end))} />
          {begun - at(b.plan_start) > DAY / 3 && <i className="bar wait" style={span(at(b.plan_start), begun)} />}
          {b.start && <i className="bar made" style={span(at(b.start), b.finish ? at(b.finish) : now)} />}
          {b.failed && b.finish && <i className="bar hold" style={span(at(b.finish), until)} />}
          {b.failed && (
            <i className="mark bad" style={{ left: x(at(b.failed)) }} title={`Failed ${day(b.failed)}`}>
              ✕
            </i>
          )}
          {b.passed && (
            <i className="mark good" style={{ left: x(at(b.passed)) }} title={`Passed ${day(b.passed)}`}>
              ✓
            </i>
          )}
        </div>
      </div>
    );
  };

  const flag = (t: number, text: string, kind: string) => (
    <div className={`flag ${kind}`} style={{ left: x(t) }}>
      <span>{text}</span>
    </div>
  );
  return (
    <figure className="timeline">
      <div className="scroll">
        <div className="lines">
          <div className="marks" aria-hidden="true">
            {ticks.map((t) => (
              <div className="tick" key={t} style={{ left: x(t) }}>
                <span>{day(new Date(t).toISOString())}</span>
              </div>
            ))}
            {flag(at(order.due), "Promised", "due")}
            {order.shipped ? flag(at(order.shipped), "Left", "left") : flag(at(order.now), "Today", "left")}
          </div>
          {order.batches.map(row)}
        </div>
      </div>
      <figcaption>
        <span>
          <i className="key plan" />
          Planned
        </span>
        <span>
          <i className="key made" />
          On the machine
        </span>
        <span>
          <i className="key hold" />
          Held after a failed check
        </span>
        <span>
          <i className="key wait" />
          Waiting to start
        </span>
      </figcaption>
    </figure>
  );
}
