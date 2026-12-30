import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Advice, api, count, type Me } from "../api";
import { Hall } from "./hall";
import type { FloorData, Machine, Trouble } from "./types";

type Props = {
  factory: string;
  me: Me;
  advice: Advice[];
  show: (ids: number[], title: string) => void;
  suggest: (a: Advice) => void;
  visit: { order: string; about: string } | null; // come here from an order: rewind it to this cause
  open: (order: string) => void;
};
type Shot = {
  t: number;
  view: string;
  title: string;
  text: string;
  lot?: string;
  batches?: string[];
  orders?: string[];
  machine?: number;
  paths?: string[][];
};
type Mode =
  | { name: "look" }
  | { name: "intro" }
  | { name: "rewind"; problem: Trouble; shots: Shot[]; at: number }
  | { name: "without"; problem: Trouble }
  | { name: "machine"; index: number };

const DAY = 864e5;
const words: Record<string, string> = {
  late_lot: "Material lot % came late",
  bad_lot: "Material lot % is faulty",
  wear: "Machine % is worn",
  stop: "Machine % stood still",
  scrap: "Batch % failed, reason unknown",
};
const headline = (p: Trouble) => (words[p.kind] ?? "%").replace("%", p.about);
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Late days of these orders up to time t, counted in calendar days as everywhere else in the app. */
function lateDays(data: FloorData, p: Trouble, t: number, without: boolean) {
  let sum = 0;
  for (const id of Object.keys(p.orders)) {
    const o = data.orders.find((x) => x.id === id);
    if (!o) continue;
    const ship = without ? (p.other.orders[id] ?? o.ship) : o.ship;
    sum += Math.max(0, Math.floor(Math.min(t, ship)) - Math.floor(o.due));
  }
  return sum;
}

/** The camera's way back from a late order to the reason. */
function shotsFor(data: FloorData, p: Trouble, date: (t: number) => string, from?: string): Shot[] {
  const ids = Object.keys(p.orders).sort((a, b) => p.orders[b] - p.orders[a]);
  const order = data.orders.find((o) => o.id === (from ?? ids[0]))!;
  const mine = data.batches.filter((b) => order.batches.includes(b.id));
  const batch = mine.find((b) => p.batches.includes(b.id)) ?? mine.find((b) => p.other.batches[b.id]) ?? mine[0];
  const machine = data.machines.findIndex((m) => m.id === p.about);
  const lot = data.lots.find((l) => l.id === p.about);
  const seen = Math.min(data.now, order.left ? order.ship - 0.05 : data.now);
  const shots: Shot[] = [
    {
      t: seen,
      view: `order:${order.id}`,
      title: `${order.id} is ${count(order.late, "day")} late`,
      orders: [order.id],
      batches: [batch.id],
      text: `It was promised for ${date(order.due)}${order.left ? ` and left on ${date(order.ship)}` : " and is still here"}. Follow batch ${batch.id} back in time.`,
    },
  ];
  if (batch.failed !== null && p.batches.includes(batch.id) && p.kind !== "late_lot") {
    shots.push({
      t: Math.min(batch.failed + 0.5, batch.ready),
      view: "hold",
      title: `${batch.id} failed the quality check`,
      batches: [batch.id],
      text: `On ${date(batch.failed)} it went to the hold area${batch.done ? ` and stayed there until ${date(batch.ready)}` : ""}.`,
    });
  }
  if (p.kind === "wear") {
    shots.push({
      t: (batch.start + batch.finish) / 2,
      view: `machine:${p.about}`,
      machine,
      title: `${p.about} was shaking`,
      batches: p.batches,
      text: `This is the machine on ${date(batch.start)}, while it made ${batch.id}. ${p.text}`,
    });
  } else if (p.kind === "stop") {
    const stop = data.machines[machine]?.stops.find((s) => Math.abs(s[0] - p.began) < 0.01);
    shots.push({
      t: p.began + Math.min(0.5, ((stop?.[1] ?? data.now) - p.began) / 2),
      view: `machine:${p.about}`,
      machine,
      title: `${p.about} stood still`,
      batches: [batch.id],
      text: p.text,
    });
  } else if (lot) {
    const late = p.kind === "late_lot";
    shots.push({
      t: late ? (Math.max(batch.plan[0], lot.due) + Math.min(lot.came, data.now)) / 2 : lot.came + 0.05,
      view: `lot:${lot.id}`,
      batches: p.batches,
      title: late ? "The material was not there" : `It began with lot ${lot.id}`,
      lot: lot.id,
      text: late
        ? p.text
        : `${lot.supplier} delivered it on ${date(lot.came)}. ${count(p.batches.length, "batch", "batches")} made from it failed the quality check.`,
    });
  } else {
    shots.push({
      t: (batch.start + batch.finish) / 2,
      view: `machine:${data.machines[batch.machine].id}`,
      machine: batch.machine,
      title: "Here the trail ends",
      batches: [batch.id],
      text: p.text,
    });
  }
  const source = lot
    ? `lot:${lot.id}`
    : machine >= 0
      ? `machine:${p.about}`
      : `machine:${data.machines[batch.machine].id}`;
  shots.push({
    t: data.now,
    view: "wide",
    title: `One problem, ${count(ids.length, "order")}, ${count(p.cost, "late day")}`,
    orders: ids,
    batches: p.batches,
    paths: ids.map((id) => [source, "check", `order:${id}`]),
    text: "These are all the orders it made later. Now see the same weeks without it.",
  });
  return shots;
}

export default function Floor({ factory, me, advice, show, suggest, visit, open }: Props) {
  const holder = useRef<HTMLDivElement>(null);
  const hall = useRef<Hall | null>(null);
  const [data, setData] = useState<FloorData | null>(null);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<Mode>({ name: "look" });
  const [picked, setPicked] = useState("");
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const time = useRef(0);
  const glide = useRef<{ from: number; to: number; begin: number; length: number; done?: () => void } | null>(null);

  const begin = data ? Date.parse(data.begin) : 0;
  const date = useCallback(
    (x: number) =>
      new Date(begin + x * DAY).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }),
    [begin],
  );
  const last = data ? data.now + 8 : 1;
  const first = data ? Math.max(0, data.now - 42) : 0;

  const jump = useCallback((x: number) => {
    time.current = x;
    hall.current?.setTime(x);
    setT(x);
  }, []);
  const go = useCallback(
    (to: number, seconds: number, done?: () => void) => {
      setPlaying(false);
      if (calm()) {
        jump(to);
        done?.();
        return;
      }
      glide.current = { from: time.current, to, begin: performance.now(), length: seconds * 1000, done };
    },
    [jump],
  );

  useEffect(() => {
    let here = true;
    api<FloorData>(`/${factory}/floor`)
      .then((d) => here && setData(d))
      .catch((e) => here && setError((e as Error).message));
    return () => {
      here = false;
    };
  }, [factory, advice]);

  useEffect(() => {
    if (!data || !holder.current) return;
    const fresh = !hall.current;
    try {
      hall.current ??= new Hall(holder.current);
    } catch {
      return setError("This browser cannot draw the 3D factory. The Late orders page shows the same facts.");
    }
    hall.current.onMachine = (index) => setMode({ name: "machine", index });
    if (!fresh) return;
    let gone = false;
    document.fonts
      .load("800 58px 'Sofia Sans Semi Condensed Variable'")
      .catch(() => null)
      .then(() => {
        if (gone || !hall.current) return;
        hall.current.load(data);
        const problem = data.problems.find((p) => p.about === visit?.about && visit.order in p.orders);
        if (problem) {
          jump(data.now);
          setPicked(problem.key);
          setMode({ name: "rewind", problem, shots: shotsFor(data, problem, date, visit?.order), at: 0 });
          return;
        }
        jump(calm() ? data.now : data.now - 21);
        if (calm()) return;
        setMode({ name: "intro" });
        go(data.now, 11, () => setMode((m) => (m.name === "intro" ? { name: "look" } : m)));
      });
    return () => {
      gone = true;
    };
  }, [data, go, jump, date, visit]);
  useEffect(
    () => () => {
      hall.current?.dispose();
      hall.current = null;
    },
    [],
  );

  // One clock for everything: a glide to a moment, or steady play.
  useEffect(() => {
    if (!data) return;
    let [frame, before, shown] = [0, performance.now(), 0];
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - before) / 1000);
      before = now;
      const g = glide.current;
      if (g) {
        const k = Math.min(1, (now - g.begin) / g.length);
        time.current = g.from + (g.to - g.from) * (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
        if (k >= 1) {
          glide.current = null;
          setT(time.current);
          g.done?.();
        }
      } else if (playing) {
        time.current = Math.min(last, time.current + dt * 1.6);
        if (time.current >= last) setPlaying(false);
      } else return;
      hall.current?.setTime(time.current);
      if (now - shown > 60) {
        shown = now;
        setT(time.current);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [data, playing, last]);

  // What the hall shows follows from the mode.
  const shot = mode.name === "rewind" ? mode.shots[mode.at] : null;
  useEffect(() => {
    const h = hall.current;
    if (!h || !data) return;
    h.connect([]);
    h.compare(null);
    if (mode.name === "rewind" && shot) {
      h.highlight(shot.batches, shot.orders, shot.machine ?? -1, shot.lot);
      const far = Math.abs(time.current - shot.t);
      go(shot.t, mode.at === 0 ? 0.6 : Math.min(3.6, 1.6 + far * 0.12), () => shot.paths && h.connect(shot.paths));
      h.fly(h.view(shot.view), mode.at === 0 ? 1.8 : 2.8);
    } else if (mode.name === "without") {
      const p = mode.problem;
      h.highlight(p.batches, Object.keys(p.orders));
      h.compare(p);
      h.fly(h.wide(), 1.8);
      jump(Math.max(0, p.began - 1.5));
      go(data.now, Math.min(16, 6 + (data.now - p.began) * 0.5));
    } else if (mode.name === "machine") {
      h.highlight([], [], mode.index);
      h.fly(h.view(`machine:${data.machines[mode.index].id}`), 1.8);
    } else {
      h.highlight();
      h.fly(h.wide(), mode.name === "intro" ? 0 : 1.8);
    }
  }, [mode, shot, data, go, jump]);

  const back = useCallback(() => {
    setMode({ name: "look" });
    if (data) go(data.now, 1.2);
  }, [data, go]);
  const next = useCallback(
    () =>
      setMode((m) => {
        if (m.name !== "rewind") return m;
        return m.at + 1 < m.shots.length ? { ...m, at: m.at + 1 } : { name: "without", problem: m.problem };
      }),
    [],
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, select, textarea, dialog")) return;
      if (e.key === "Escape") back();
      if (e.key === "ArrowRight" && mode.name === "rewind") next();
      if (e.key === "ArrowLeft") setMode((m) => (m.name === "rewind" && m.at ? { ...m, at: m.at - 1 } : m));
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [back, next, mode.name]);

  const top = data?.problems[0]?.cost ?? 1;
  const chosen = data?.problems.find((p) => p.key === picked) ?? data?.problems[0];
  const rewind = (p: Trouble) => {
    if (data) {
      setPicked(p.key);
      setMode({ name: "rewind", problem: p, shots: shotsFor(data, p, date), at: 0 });
    }
  };
  const tip = (p: Trouble) => advice.find((a) => a.kind === p.action?.kind && a.target === p.action.target);
  const act = (p: Trouble) => {
    const a = tip(p);
    if (!a) return null;
    return me.may_correct ? (
      <button onClick={() => suggest(a)}>{a.title}</button>
    ) : (
      <span>Suggested: {a.title}. Your role cannot ask for it.</span>
    );
  };

  if (error) return <p className="empty">{error}</p>;
  return (
    <div className={`floor ${mode.name}`}>
      <div
        className="hall"
        ref={holder}
        aria-label="3D view of the factory. The list beside it holds the same facts."
        role="group"
      />
      {!data && <p className="empty dark">Replaying ten weeks of records…</p>}
      {data && (mode.name === "look" || mode.name === "intro") && (
        <section className="costs">
          <h1>{count(data.total, "late day")} in three weeks. This is what caused them.</h1>
          <ol>
            {data.problems.slice(0, 6).map((p) => (
              <li key={p.key}>
                <button aria-expanded={chosen?.key === p.key} onClick={() => setPicked(p.key)}>
                  <span>{headline(p)}</span>
                  <b>{p.cost}</b>
                  <i style={{ width: `${(p.cost / top) * 100}%` }} />
                </button>
                {chosen?.key === p.key && (
                  <div>
                    <p>
                      {p.text} {count(Object.keys(p.orders).length, "order")} lost time.
                    </p>
                    <button className="go" onClick={() => rewind(p)}>
                      Rewind to the cause
                    </button>
                    <button className="link" onClick={() => setMode({ name: "without", problem: p })}>
                      See it without this
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ol>
          <p className="fine">Late days each problem cost. Some overlap, so they do not add up to the total.</p>
        </section>
      )}
      {data && mode.name === "look" && data.warnings.length > 0 && <Warnings data={data} date={date} show={show} />}
      {data && mode.name === "rewind" && shot && (
        <section className="caption" aria-live="polite" key={mode.at}>
          <h1>{shot.title}</h1>
          <p>{shot.text}</p>
          <div className="row">
            <button className="go" onClick={next} autoFocus>
              {mode.at + 2 < mode.shots.length
                ? "Further back"
                : mode.at + 1 < mode.shots.length
                  ? "What else did it delay?"
                  : "What if it had not happened?"}
            </button>
            <button className="link" onClick={() => show(mode.problem.sources, headline(mode.problem))}>
              See {count(mode.problem.sources.length, "record")}
            </button>
            {mode.at === 0 && (
              <button className="link" onClick={() => open(shot.orders![0])}>
                Open the order
              </button>
            )}
            <button className="link" onClick={back}>
              Leave
            </button>
          </div>
        </section>
      )}
      {data && mode.name === "without" && (
        <section className="caption without">
          <h1>The same weeks without it</h1>
          <p>
            {headline(mode.problem)}. Solid crates are what happened. Glowing crates are the replay without this
            problem.
          </p>
          <dl>
            <div>
              <dt>What happened</dt>
              <dd>{lateDays(data, mode.problem, t, false)}</dd>
            </div>
            <div className="ghost">
              <dt>Without it</dt>
              <dd>{lateDays(data, mode.problem, t, true)}</dd>
            </div>
          </dl>
          <p className="fine">
            Late days of the {count(Object.keys(mode.problem.orders).length, "order")} it touched. The replay is an
            estimate from the plan, run times and quality holds.
          </p>
          <div className="row">
            {act(mode.problem)}
            <button className="link" onClick={() => setMode({ ...mode })}>
              Play again
            </button>
            <button className="link" onClick={back}>
              Back to the factory
            </button>
          </div>
        </section>
      )}
      {data && mode.name === "machine" && (
        <MachinePanel m={data.machines[mode.index]} data={data} t={t} first={first} date={date} close={back} />
      )}
      {data && (
        <div className="scrub">
          <button
            className="play"
            onClick={() => {
              glide.current = null;
              if (time.current >= last - 0.1) {
                jump(first);
              }
              setPlaying(!playing);
            }}
          >
            {playing ? "Pause" : "Play"}
          </button>
          <div className="rail">
            <div className="ahead" style={{ left: `${((data.now - first) / (last - first)) * 100}%` }}>
              <span>forecast</span>
            </div>
            {data.problems
              .slice(0, 6)
              .filter((p) => p.began >= first)
              .map((p) => (
                <i
                  key={p.key}
                  className={p.key === chosen?.key ? "on" : ""}
                  title={`${headline(p)}, ${date(p.began)}`}
                  style={{ left: `${((p.began - first) / (last - first)) * 100}%` }}
                />
              ))}
            <input
              type="range"
              min={first}
              max={last}
              step={0.02}
              value={t}
              aria-label="Day"
              aria-valuetext={date(t)}
              onChange={(e) => {
                glide.current = null;
                setPlaying(false);
                if (mode.name === "intro") {
                  setMode({ name: "look" });
                }
                jump(Number(e.target.value));
              }}
            />
          </div>
          <output>
            {date(t)}
            <small>
              {t > data.now + 0.05 ? "forecast" : t > data.now - 0.3 ? "today" : `${Math.round(data.now - t)} days ago`}
            </small>
          </output>
        </div>
      )}
    </div>
  );
}

function Warnings({ data, date, show }: { data: FloorData; date: (t: number) => string; show: Props["show"] }) {
  const due = (id: string) => data.orders.find((o) => o.id === id)?.due ?? 0;
  return (
    <section className="next">
      <h2>Will be late next</h2>
      <ul>
        {data.warnings.slice(0, 4).map((w) => (
          <li key={w.order}>
            <button onClick={() => show(w.sources, w.text)}>
              <b>{w.order}</b>
              <span>
                due {date(due(w.order))}, about {count(w.late, "day")} late
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function MachinePanel({
  m,
  data,
  t,
  first,
  date,
  close,
}: {
  m: Machine;
  data: FloorData;
  t: number;
  first: number;
  date: (t: number) => string;
  close: () => void;
}) {
  const stops = m.stops.filter(([, end]) => (end ?? data.now) > first);
  const seen = useMemo(() => m.shaking.filter(([x]) => x >= first), [m, first]);
  const top = Math.max(1, (m.limit ?? 0) * 1.35, ...seen.map((s) => s[1]));
  const X = (x: number) => ((x - first) / (data.now - first)) * 300;
  const Y = (v: number) => 90 - (v / top) * 84;
  const now = seen.reduce<[number, number] | null>((a, b) => (b[0] <= t ? b : a), null);
  const making = data.batches.find((b) => data.machines[b.machine].id === m.id && t >= b.start && t < b.finish);
  const stopped = m.stops.find(([a, b]) => t >= a && t < (b ?? data.now));
  return (
    <section className="caption machine-panel">
      <h1>{m.id}</h1>
      <p>
        {stopped
          ? `Stands still: ${stopped[2]}.`
          : making
            ? `Making ${making.id} from lot ${making.lot}.`
            : "Waiting for work."}
      </p>
      {seen.length > 0 && (
        <figure>
          <svg viewBox="0 0 300 92" role="img" aria-label={`Vibration of ${m.id} over six weeks`}>
            {stops.map(([a, b]) => (
              <rect
                key={a}
                x={Math.max(0, X(a))}
                width={Math.max(1.5, X(b ?? data.now) - Math.max(0, X(a)))}
                y="0"
                height="92"
              />
            ))}
            {m.services
              .filter((s) => s >= first)
              .map((s) => (
                <path key={s} className="service" d={`M${X(s)} 0V92`} />
              ))}
            <path d={"M" + seen.map(([x, v]) => `${X(x).toFixed(1)} ${Y(v).toFixed(1)}`).join("L")} />
            {m.limit && <path className="limit" d={`M0 ${Y(m.limit)}H300`} />}
            <path className="now" d={`M${X(Math.min(t, data.now))} 0V92`} />
          </svg>
          <figcaption>
            {now && t <= data.now + 0.1 ? (
              <b className={m.limit && now[1] > m.limit ? "over" : ""}>{now[1].toFixed(1)} mm/s</b>
            ) : null}{" "}
            {m.limit ? `The manual allows ${m.limit} mm/s (dashed line).` : "The manual gives no limit."} Vibration
            since {date(first)}
            {stops.length ? ", stops in red" : ""}
            {m.services.some((s) => s >= first) ? ", services in green" : ""}.
          </figcaption>
        </figure>
      )}
      <div className="row">
        <button className="link" onClick={close}>
          Close the machine
        </button>
      </div>
    </section>
  );
}
