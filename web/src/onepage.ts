/** The one-file version: answers come from the page itself, and actions live only until it is closed. */
import type { Action, Today } from "./api";

const store = document.getElementById("baked");
const baked: Record<string, unknown> | null = store && JSON.parse(store.textContent!);
export const onePage = baked !== null;
const actions: Record<string, Action[]> = {};
const only = "This one-file version cannot do that. The full version can.";

export async function fromPage(path: string, body?: { [k: string]: unknown }): Promise<unknown> {
  const all = baked!;
  const [, factory, what, number] = path.split("/");
  const mine = (actions[factory] ??= []);
  if (path === "/login") return { token: "" };
  if (what === "ask") {
    const answer = all[`/${factory}/ask ${body!.question}`];
    if (answer) return answer;
    throw new Error("This one-file version only knows the example questions. The full version answers your own.");
  }
  if (what?.startsWith("records")) {
    const rows = all[`/${factory}/records`] as Record<string, unknown>;
    return path
      .split("ids=")[1]
      .split(",")
      .map((i) => rows[i])
      .filter(Boolean);
  }
  if (what === "answers") return { ok: true };
  if (what === "actions") {
    if (!body) return { actions: [...mine].reverse(), can_move_on: false };
    if (number)
      return Object.assign(mine[Number(number) - 1], {
        status: body.yes ? "approved" : "rejected",
        decided_by: "Meera",
      });
    const tip = (all[`/${factory}/today`] as Today).advice.find(
      (a) => a.kind === body.kind && a.target === body.target,
    )!;
    if (mine.some((a) => a.kind === tip.kind && a.target === tip.target))
      throw new Error("This action is already open");
    mine.push({
      ...tip,
      id: mine.length + 1,
      evidence: tip.sources,
      status: "waiting",
      asked_by: "meera",
      decided_by: null,
      note: null,
      sent_as: null,
      measured: null,
      outcome: null,
    });
    return mine.at(-1);
  }
  const found = body ? null : all[decodeURIComponent(path)];
  if (!found) throw new Error(only);
  if (what === "today")
    return {
      ...(found as Today),
      advice: (found as Today).advice.filter((a) => !mine.some((m) => m.kind === a.kind && m.target === a.target)),
    };
  return found;
}
