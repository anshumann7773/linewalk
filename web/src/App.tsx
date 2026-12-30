import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { type Advice, api, count, type Me, setToken, type Today } from "./api";
import { Ask } from "./Ask";
import { Actions, Check, Evidence } from "./Panels";
import { onePage } from "./onepage";
import { Story } from "./Story";

const Floor = lazy(() => import("./floor/Floor"));
type View = "floor" | "late" | "check" | "actions";

export function App() {
  const [people, setPeople] = useState<{ id: string; name: string; job: string }[]>([]);
  const [me, setMe] = useState<Me | null>(null);
  const [factory, setFactory] = useState("");
  const [today, setToday] = useState<Today | null>(null);
  const [view, setView] = useState<View>("floor");
  const [order, setOrder] = useState("");
  const [visit, setVisit] = useState<{ order: string; about: string } | null>(null); // what to rewind to on the floor
  const [proof, setProof] = useState<{ ids: number[]; title: string } | null>(null);
  const [notice, setNotice] = useState("");

  const signIn = async (id: string) => {
    const { token } = await api<{ token: string }>("/login", { person: id });
    setToken(token);
    const who = await api<Me>("/me");
    setMe(who);
    setFactory((f) => (who.factories.some((x) => x.id === f) ? f : who.factories[0].id));
  };
  useEffect(() => {
    api<typeof people>("/people").then((p) => {
      setPeople(p);
      if (p[0]) {
        signIn(p[0].id);
      }
    });
  }, []);

  const refresh = useCallback(async () => {
    if (factory) setToday(await api<Today>(`/${factory}/today`));
  }, [factory, me]);
  useEffect(() => {
    setToday(null);
    setOrder("");
    setNotice("");
    refresh();
  }, [refresh]);

  const show = useCallback((ids: number[], title: string) => setProof({ ids, title }), []);
  const suggest = async (a: Advice) => {
    try {
      await api(`/${factory}/actions`, { kind: a.kind, target: a.target });
      setNotice(`“${a.title}” now waits for a manager's decision.`);
    } catch (e) {
      setNotice((e as Error).message);
    }
    refresh();
  };

  if (!me || !today) return <p className="empty">Opening the factory…</p>;
  const chosen = today.late.some((o) => o.id === order) ? order : today.late[0]?.id;
  const down = today.sources.filter((s) => !s.ok);
  const inside = today.late.filter((o) => !o.shipped);
  const gone = today.late.filter((o) => o.shipped);
  const go = (v: View) => {
    setView(v);
    setNotice("");
    if (v !== "floor") setVisit(null);
  };
  const tab = (v: View, text: string) => (
    <button aria-current={view === v ? "page" : undefined} onClick={() => go(v)}>
      {text}
    </button>
  );
  const list = (orders: typeof inside) =>
    orders.map((o) => (
      <li key={o.id}>
        <button aria-current={o.id === chosen ? "true" : undefined} onClick={() => setOrder(o.id)}>
          <b>{o.id}</b>
          <span className="late">{count(o.late, "day")}</span>
          <span className="cause">{o.cause ? o.cause.short : "no cause in the records"}</span>
        </button>
      </li>
    ));

  return (
    <>
      <header className={view === "floor" ? "top night" : "top"}>
        <strong>Linewalk</strong>
        <nav>
          {tab("floor", "Factory floor")}
          {tab("late", "Late orders")}
          {tab("check", `Records to check (${today.problems})`)}
          {tab("actions", "Actions")}
        </nav>
        <label>
          Factory{" "}
          <select value={factory} onChange={(e) => setFactory(e.target.value)}>
            {me.factories.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        {people.length > 1 && (
          <label>
            Signed in as{" "}
            <select value={me.id} onChange={(e) => signIn(e.target.value)}>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}, {p.job}
                </option>
              ))}
            </select>
          </label>
        )}
        {onePage && <a href="https://github.com/anshumann7773/linewalk">Code on GitHub</a>}
      </header>
      {down.length > 0 && (
        <p className="warning" role="alert">
          {down.map((s) => s.label).join(", ")} did not answer. You see its last good rows, so newer events may be
          missing.
        </p>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}{" "}
          <button className="link" onClick={() => go("actions")}>
            Open actions
          </button>
        </p>
      )}
      {view !== "floor" && <Ask factory={factory} show={show} key={factory + me.id} />}
      {view === "floor" && (
        <Suspense fallback={<p className="empty dark">Switching on the lights…</p>}>
          <Floor
            factory={factory}
            me={me}
            advice={today.advice}
            show={show}
            suggest={suggest}
            visit={visit}
            open={(id) => {
              setOrder(id);
              go("late");
            }}
            key={factory + me.id}
          />
        </Suspense>
      )}
      {view === "late" && (
        <main className="late-view">
          <aside>
            <h2>{count(inside.length, "late order")} still here</h2>
            <ul>{list(inside)}</ul>
            {gone.length > 0 && (
              <>
                <h2>Left late this week</h2>
                <ul>{list(gone)}</ul>
              </>
            )}
          </aside>
          {chosen ? (
            <Story
              factory={factory}
              id={chosen}
              me={me}
              advice={today.advice}
              pick={setOrder}
              show={show}
              ask={suggest}
              rewind={(about) => {
                go("floor");
                setVisit({ order: chosen, about });
              }}
              key={factory + me.id}
            />
          ) : (
            <p className="empty">No order is late.</p>
          )}
        </main>
      )}
      {view === "check" && (
        <main>
          <Check factory={factory} me={me} show={show} changed={refresh} key={factory + me.id} />
        </main>
      )}
      {view === "actions" && (
        <main>
          <Actions factory={factory} me={me} show={show} changed={refresh} key={factory + me.id} />
        </main>
      )}
      {view !== "floor" && (
        <footer>
          A demo with simulated factories. All names and numbers are invented.
          {onePage && " This one-file version saves and sends nothing."}
        </footer>
      )}
      {proof && <Evidence factory={factory} {...proof} close={() => setProof(null)} />}
    </>
  );
}
