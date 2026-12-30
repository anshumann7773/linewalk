import { fromPage, onePage } from "./onepage";
export type Cause = { kind: string; about: string; short: string };
export type LateOrder = {
  id: string;
  product: string;
  qty: number;
  due: string;
  shipped: string | null;
  late: number;
  customer: string | null;
  value: number | null;
  cause: Cause | null;
};
export type Advice = { kind: string; target: string; title: string; reason: string; sources: number[] };
export type Source = {
  source: string;
  label: string;
  ok: boolean;
  rows: number;
  tries: number;
  error: string | null;
  at: string;
};
export type Today = {
  now: string;
  late: LateOrder[];
  open: number;
  problems: number;
  sources: Source[];
  advice: Advice[];
};
export type Step = {
  kind: string;
  about: string;
  days: number;
  saved: number;
  text: string;
  sources: number[];
  batch?: string;
  failed_batch?: string;
  via?: string[];
  likely?: boolean;
};
export type Batch = {
  id: string;
  machine: string;
  lot: string;
  lot_due: string | null;
  lot_received: string | null;
  how: string;
  state: string;
  plan_start: string;
  plan_end: string;
  start: string | null;
  finish: string | null;
  failed: string | null;
  passed: string | null;
  sources: number[];
};
export type Order = {
  order: string;
  product: string;
  qty: number;
  due: string;
  shipped: string | null;
  late: number;
  now: string;
  customer: string | null;
  batches: Batch[];
  steps: Step[];
  cause: Step | null;
  gaps: string[];
  source: number;
  slowest?: string;
};
export type Affected = {
  batch: string;
  sure: { order: string; late: number; shipped: string | null; how: string; sources: number[] }[];
  maybe: { order: string; why: string; sources: number[] }[];
  same_lot: string[];
  siblings: string[];
  lot: string;
  sources: number[];
};
export type Row = { id: number; source: string; place: string; raw: Record<string, unknown>; version: number };
export type Answer = {
  id: number;
  tool: string;
  message?: string;
  chosen_by: string;
  dropped: number;
  facts: { text: string; sources: number[] }[];
  summary: { text: string; facts: number[] }[];
};
export type Problem = {
  id: string;
  kind: string;
  text: string;
  typed: string | null;
  suggestion: string | null;
  choices: string[];
  record: number;
};
export type Count = { checked: number; failed: number };
export type Action = {
  id: number;
  kind: string;
  target: string;
  title: string;
  reason: string;
  evidence: number[];
  status: string;
  asked_by: string;
  decided_by: string | null;
  note: string | null;
  sent_as: string | null;
  measured: { before: Count; after: Count } | null;
  outcome: { orders_due: number; late_with: number; late_without: number } | null;
};
export type Me = {
  id: string;
  name: string;
  job: string;
  may_correct: boolean;
  may_approve: boolean;
  sees_customers: boolean;
  factories: { id: string; name: string }[];
};

let token = "";
export const setToken = (t: string) => (token = t);

export async function api<T>(path: string, body?: unknown): Promise<T> {
  if (onePage) return fromPage(path, body as Record<string, unknown>) as Promise<T>;
  const reply = await fetch(`/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!reply.ok) {
    const { detail } = await reply.json().catch(() => ({ detail: null }));
    throw new Error(typeof detail === "string" ? detail : `The server answered ${reply.status}. Try again.`);
  }
  return reply.json();
}

export const day = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : "";
export const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
