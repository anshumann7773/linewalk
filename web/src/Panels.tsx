import { useEffect, useRef, useState } from "react";
import { type Action, api, count, type Me, type Problem, type Row } from "./api";

type Show = (ids: number[], title: string) => void;

export function Evidence({
  factory,
  ids,
  title,
  close,
}: {
  factory: string;
  ids: number[];
  title: string;
  close: () => void;
}) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    box.current?.showModal();
    api<Row[]>(`/${factory}/records?ids=${ids.join(",")}`).then(setRows);
  }, [factory, ids]);
  return (
    <dialog className="evidence" ref={box} onClose={close} onClick={(e) => e.target === box.current && close()}>
      <div>
        <header>
          <h2>{title}</h2>
          <button className="close" onClick={close} aria-label="Close">
            ×
          </button>
        </header>
        <p className="quiet">These are the original rows, exactly as they were delivered.</p>
        {rows?.map((r) => (
          <section key={r.id}>
            <h3>{r.place}</h3>
            <dl>
              {Object.entries(r.raw)
                .filter(([, v]) => v !== null && v !== "")
                .map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{String(v)}</dd>
                  </div>
                ))}
            </dl>
          </section>
        ))}
      </div>
    </dialog>
  );
}

export function Check({ factory, me, show, changed }: { factory: string; me: Me; show: Show; changed: () => void }) {
  const [list, setList] = useState<Problem[] | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const load = () => api<Problem[]>(`/${factory}/problems`).then(setList);
  useEffect(() => {
    load();
  }, [factory]);
  if (!list) return <p className="empty">Reading the records…</p>;
  const decide = async (p: Problem, value: string | null) => {
    setBusy(p.id);
    setError("");
    try {
      await api(`/${factory}/problems`, { problem: p.id, value });
    } catch (e) {
      setError((e as Error).message);
    }
    await load();
    setBusy("");
    changed();
  };
  const open = list.filter((p) => p.kind === "which batch");
  const rest = list.filter((p) => p.kind !== "which batch");
  return (
    <div className="page">
      <h1>
        {open.length
          ? `${count(open.length, "quality report")} need a person to say which batch they belong to.`
          : "Every quality report is matched to a batch."}
      </h1>
      {error && <p role="alert">{error}</p>}
      <ul className="problems">
        {open.map((p) => (
          <li key={p.id}>
            <p>
              {p.text}.{" "}
              <button className="link" onClick={() => show([p.record], "The report")}>
                See the report
              </button>
            </p>
            <div className="choices">
              {p.choices.map((c) => (
                <button
                  key={c}
                  disabled={!me.may_correct || busy !== ""}
                  className={c === p.suggestion ? "" : "second"}
                  onClick={() => decide(p, c)}
                >
                  {c}
                  {c === p.suggestion && " (fits best)"}
                </button>
              ))}
              <button className="link" disabled={!me.may_correct || busy !== ""} onClick={() => decide(p, null)}>
                {p.choices.length ? "None of these" : "No batch fits, set it aside"}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {rest.length > 0 && <h2>Also worth fixing at the source</h2>}
      <ul className="problems small">
        {rest.map((p) => (
          <li key={p.id}>
            <p>
              {p.text}.{" "}
              <button className="link" onClick={() => show([p.record], "The record")}>
                See the record
              </button>
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

const share = (c: { checked: number; failed: number }) =>
  c.checked ? `${c.failed} of ${c.checked} batches failed` : "no batches yet";

export function Actions({ factory, me, show, changed }: { factory: string; me: Me; show: Show; changed: () => void }) {
  const [data, setData] = useState<{ actions: Action[]; can_move_on: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = () => api<{ actions: Action[]; can_move_on: boolean }>(`/${factory}/actions`).then(setData);
  useEffect(() => {
    load();
  }, [factory]);
  const run = async (path: string, body: unknown) => {
    setBusy(true);
    setError("");
    try {
      await api(`/${factory}${path}`, body);
    } catch (e) {
      setError((e as Error).message);
    }
    await load();
    setBusy(false);
    changed();
  };
  if (!data) return <p className="empty">Reading the records…</p>;
  const waiting = data.actions.filter((a) => a.status === "waiting").length;
  return (
    <div className="page">
      <h1>
        {waiting
          ? `${count(waiting, "action")} ${waiting === 1 ? "waits" : "wait"} for a decision.`
          : "No action is waiting for a decision."}
      </h1>
      {error && <p role="alert">{error}</p>}
      {!data.actions.length && (
        <p className="quiet">Open a late order and choose what to do about it. It will appear here.</p>
      )}
      <ul className="actions">
        {data.actions.map((a) => (
          <li key={a.id} className={a.status}>
            <h2>{a.title}</h2>
            <p>
              {a.reason}{" "}
              <button className="link" onClick={() => show(a.evidence, a.title)}>
                {count(a.evidence.length, "record")}
              </button>
            </p>
            {a.status === "waiting" &&
              (me.may_approve ? (
                <p className="choices">
                  <button disabled={busy} onClick={() => run(`/actions/${a.id}`, { yes: true })}>
                    Approve
                  </button>
                  <button className="second" disabled={busy} onClick={() => run(`/actions/${a.id}`, { yes: false })}>
                    Reject
                  </button>
                </p>
              ) : (
                <p className="quiet">Waiting for a manager.</p>
              ))}
            {a.status !== "waiting" && (
              <p className="quiet">
                {a.status === "approved" ? "Approved" : "Rejected"} by {a.decided_by}.
                {a.sent_as && ` Sent to maintenance as ${a.sent_as}.`}
              </p>
            )}
            {a.measured && a.status === "approved" && (
              <p>
                Two weeks before: {share(a.measured.before)}. Since then: {share(a.measured.after)}.
              </p>
            )}
            {a.outcome && (
              <p>
                Simulated: of {a.outcome.orders_due} orders due in those two weeks, {a.outcome.late_with} are late.
                Without your actions it would be {a.outcome.late_without}.
              </p>
            )}
          </li>
        ))}
      </ul>
      {data.can_move_on && (
        <aside>
          <p>This factory is a simulation, so you can let time pass and see whether approved actions helped.</p>
          <button className="second" disabled={busy} onClick={() => run("/move-on", {})}>
            {busy ? "Two weeks are passing…" : "Let two weeks pass"}
          </button>
        </aside>
      )}
    </div>
  );
}
