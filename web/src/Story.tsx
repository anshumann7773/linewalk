import { useEffect, useState } from "react";
import { type Advice, type Affected, api, count, day, type Me, type Order } from "./api";
import { Timeline } from "./Timeline";

type Props = {
  factory: string;
  id: string;
  me: Me;
  advice: Advice[];
  pick: (id: string) => void;
  show: (ids: number[], title: string) => void;
  ask: (a: Advice) => void;
  rewind: (about: string) => void;
};
const because: Record<string, string> = {
  late_lot: "lot % came late",
  bad_lot: "the material in lot % is faulty",
  wear: "machine % is worn",
  stop: "machine % stood still",
  scrap: "batch % failed its check",
  unknown: "it waited and nobody wrote down why",
};

export function Story({ factory, id, me, advice, pick, show, ask, rewind }: Props) {
  const [order, setOrder] = useState<Order | null>(null);
  const [touched, setTouched] = useState<Affected | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let here = true;
    setError("");
    (async () => {
      try {
        const o = await api<Order>(`/${factory}/orders/${encodeURIComponent(id)}`);
        const batch = o.cause?.failed_batch ?? o.slowest;
        const a = batch ? await api<Affected>(`/${factory}/batch?id=${encodeURIComponent(batch)}`) : null;
        if (here) {
          setOrder(o);
          setTouched(a);
        }
      } catch (e) {
        if (here) setError((e as Error).message);
      }
    })();
    return () => {
      here = false;
    };
  }, [factory, id, advice]);

  if (error) return <p className="empty">{error}</p>;
  if (!order) return <p className="empty">Reading the records…</p>;
  const { cause } = order;
  const others = order.steps.slice(1);
  const fitting = advice.filter((a) => a.target === cause?.about || order.batches.some((b) => b.id === a.target));
  const also = touched?.sure.filter((s) => s.order !== order.order) ?? [];

  return (
    <article className="story">
      <header>
        <h1>
          {order.order} is {count(order.late, "day")} late
          {cause ? <>, because {because[cause.kind].replace("%", cause.about)}.</> : ". The records do not say why."}
        </h1>
        <p>
          {order.qty} × {order.product}
          {order.customer && ` for ${order.customer}`}. Promised for {day(order.due)},{" "}
          {order.shipped ? `left on ${day(order.shipped)}` : "still here"}.
        </p>
      </header>

      {order.batches.length > 0 && <Timeline order={order} show={show} />}

      <div className="why">
        {cause && (
          <section className="tag">
            <h2>{cause.likely ? "Probable cause" : "Main cause"}</h2>
            <p>{cause.text}</p>
            <p className="cost">
              {cause.saved > 0
                ? `Without it, the order would have been ready ${count(cause.saved, "day")} earlier.`
                : `It cost ${count(cause.days, "day")}, but another problem held the order just as long.`}
            </p>
            <button onClick={() => show(cause.sources, "Records behind the main cause")}>
              See {count(cause.sources.length, "record")}
            </button>{" "}
            {cause.kind !== "unknown" && (
              <button onClick={() => rewind(cause.about)}>Rewind on the factory floor</button>
            )}
          </section>
        )}
        <div className="more">
          {others.length > 0 && (
            <section>
              <h2>Also lost time</h2>
              <ul>
                {others.map((s) => (
                  <li key={s.kind + s.about}>
                    <p>{s.text}</p>
                    <button className="link" onClick={() => show(s.sources, "Records behind this")}>
                      {count(s.days, "day")}, {count(s.sources.length, "record")}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {order.gaps.length > 0 && (
            <section>
              <h2>What we do not know</h2>
              <ul>
                {order.gaps.map((g) => (
                  <li key={g}>
                    <p>{g}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {touched && (
            <section>
              <h2>Other orders with {touched.batch}</h2>
              {also.length ? (
                <ul className="orders">
                  {also.map((s) => (
                    <li key={s.order}>
                      <button className="link" onClick={() => pick(s.order)}>
                        {s.order}
                      </button>{" "}
                      {s.late ? `${count(s.late, "day")} late` : s.shipped ? "left on time" : "not due yet"}
                    </li>
                  ))}
                </ul>
              ) : (
                touched.maybe.length === 0 && <p>None. Only this order uses it.</p>
              )}
              {touched.maybe.map((m) => (
                <p key={m.order}>
                  Possibly {m.order} too. {m.why}
                </p>
              ))}
              {cause?.kind === "bad_lot" && touched.same_lot.length > 0 && (
                <p>
                  {count(touched.same_lot.length, "more order")} used other batches from lot {touched.lot}.
                </p>
              )}
            </section>
          )}
          {fitting.length > 0 && (
            <section>
              <h2>What to do</h2>
              {fitting.map((a) => (
                <div className="advice" key={a.kind + a.target}>
                  <p>{a.reason}</p>
                  {me.may_correct ? (
                    <button onClick={() => ask(a)}>{a.title}</button>
                  ) : (
                    <p className="quiet">Your role can read this but not suggest it.</p>
                  )}
                </div>
              ))}
            </section>
          )}
        </div>
      </div>
    </article>
  );
}
