import { type FormEvent, useState } from "react";
import { type Answer, api } from "./api";

const EXAMPLES = [
  "Which orders need attention?",
  "Which supplier causes the most trouble?",
  "What is the vibration limit of the mill?",
];

export function Ask({ factory, show }: { factory: string; show: (ids: number[], title: string) => void }) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rated, setRated] = useState(false);

  async function send(text: string) {
    setQuestion(text);
    setBusy(true);
    setError("");
    setRated(false);
    setAnswer(null);
    try {
      setAnswer(await api<Answer>(`/${factory}/ask`, { question: text }));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (question.trim().length > 1) {
      send(question);
    }
  };
  const rate = async (helpful: boolean) => {
    if (answer) {
      await api(`/${factory}/answers/${answer.id}`, { helpful });
      setRated(true);
    }
  };

  return (
    <section className="ask">
      <form onSubmit={submit}>
        <input
          aria-label="Ask about this factory"
          placeholder="Ask about this factory"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={400}
        />
        <button disabled={busy}>{busy ? "Looking…" : "Ask"}</button>
      </form>
      {!answer && !busy && !error && (
        <p className="examples">
          {EXAMPLES.map((x) => (
            <button className="link" key={x} onClick={() => send(x)}>
              {x}
            </button>
          ))}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {answer && (
        <div className="answer" aria-live="polite">
          <button className="close" aria-label="Close the answer" onClick={() => [setAnswer(null), setQuestion("")]}>
            ×
          </button>
          {answer.message && <p>{answer.message}</p>}
          {answer.summary.length > 0 && (
            <p className="summary">
              {answer.summary.map((s, i) => (
                <span key={i}>
                  {s.text} <sup>{s.facts.join(", ")}</sup>.{" "}
                </span>
              ))}
            </p>
          )}
          {answer.facts.length > 0 && (
            <ol>
              {answer.facts.map((f, i) => (
                <li key={i}>
                  {f.text}{" "}
                  {f.sources.length > 0 && (
                    <button className="link" onClick={() => show(f.sources, `Records behind fact ${i + 1}`)}>
                      {f.sources.length === 1 ? "1 record" : `${f.sources.length} records`}
                    </button>
                  )}
                </li>
              ))}
            </ol>
          )}
          <p className="quiet">
            {rated ? (
              "Thank you, saved."
            ) : (
              <>
                Did this help?{" "}
                <button className="link" onClick={() => rate(true)}>
                  Yes
                </button>{" "}
                <button className="link" onClick={() => rate(false)}>
                  No
                </button>
              </>
            )}
          </p>
        </div>
      )}
    </section>
  );
}
