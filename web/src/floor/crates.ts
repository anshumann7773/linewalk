import * as THREE from "three";
import { bay, CHECK, HOLD_Z, machineZ, QUEUE, RACK, smooth, V } from "./layout";
import type { FloorBatch, FloorData, FloorOrder, Trouble } from "./types";

type Times = { plan: number; came: number; start: number; finish: number; failed: number | null; ready: number };
export type State = "waiting" | "making" | "checking" | "held" | "done";

/** One crate: a batch, or the share of a batch that goes into one order. */
export type Piece = {
  batch: FloorBatch;
  order: FloorOrder | null;
  nth: number;
  times: Times;
  ship: number;
  bay: number;
  hold: number;
  z: number; // of its machine
  from: THREE.Vector3; // the rack its material came from
};

/** Turn the records into crates, and give each a free place in the hold area and the shipping bays. */
export function crates(data: FloorData, places: Map<string, THREE.Vector3>) {
  const lots = new Map(data.lots.map((l) => [l.id, l]));
  const byBatch = new Map<string, FloorOrder[]>();
  for (const o of data.orders) for (const b of o.batches) byBatch.set(b, [...(byBatch.get(b) ?? []), o]);
  const holds: number[] = [];
  const pieces: Piece[] = [];
  for (const b of [...data.batches].sort((x, y) => (x.failed ?? 1e9) - (y.failed ?? 1e9))) {
    const lot = lots.get(b.lot);
    const from = places.get(`supplier:${lot?.supplier}`);
    const z = machineZ(b.machine, data.machines.length);
    const times: Times = {
      plan: b.plan[0],
      came: lot?.came ?? b.plan[0],
      start: b.start,
      finish: b.finish,
      failed: b.failed,
      ready: b.ready,
    };
    let hold = 0;
    if (b.failed !== null) {
      hold = holds.findIndex((free) => free < b.failed!);
      if (hold < 0) hold = holds.length;
      holds[hold] = b.ready + 0.3;
    }
    const orders = byBatch.get(b.id) ?? [null];
    orders.forEach((order, nth) =>
      pieces.push({
        batch: b,
        order,
        nth,
        times,
        ship: order?.ship ?? b.ready + 1,
        bay: 0,
        hold,
        z,
        from: from ?? V(RACK, 1.4, z),
      }),
    );
  }
  // Give every order a bay for as long as something of it stands there.
  const free: number[] = [];
  const arrive = (o: FloorOrder) => Math.min(...pieces.filter((p) => p.order === o).map((p) => p.times.ready));
  for (const [o, begin] of data.orders.map((o) => [o, arrive(o)] as const).sort((a, b) => a[1] - b[1])) {
    let bay = free.findIndex((f) => f < begin);
    if (bay < 0) bay = free.length;
    free[bay] = o.ship + 0.4;
    for (const p of pieces) if (p.order === o) p.bay = bay;
  }
  return pieces;
}

/** Where one crate stands at time t, or null when it is not in the hall. */
export function where(p: Piece, t: number, out: THREE.Vector3): State | null {
  const { plan, came, start, finish, failed, ready } = p.times;
  const { z, from } = p;
  const arrives = Math.min(Math.max(plan - 0.6, came), start - 0.02);
  if (t < arrives - 0.25 || t > p.ship + 0.35) return null;
  if (p.nth && t < ready) return null; // split between orders only after the check
  const checked = failed ?? Math.max(finish + 0.12, Math.min(ready, finish + 0.3));
  const lift = (k: number, h = 0.5) => Math.sin(k * Math.PI) * h;
  if (t < start) {
    const k = smooth(arrives - 0.25, arrives, t);
    out.set(THREE.MathUtils.lerp(from.x, QUEUE, k), 0.9 + lift(k, 1.5), THREE.MathUtils.lerp(from.z, z, k));
    return "waiting";
  }
  if (t < finish) {
    const k = smooth(start, start + 0.06, t);
    out.set(THREE.MathUtils.lerp(QUEUE, -2.2, k), 0.9, z);
    return "making";
  }
  if (t < checked) {
    const k = Math.min(1, (t - finish) / Math.max(0.05, checked - finish));
    if (k < 0.35) out.set(THREE.MathUtils.lerp(2.4, 6, k / 0.35), 0.9, z);
    else if (k < 0.7) out.set(6, 0.9, THREE.MathUtils.lerp(z, 0, (k - 0.35) / 0.35));
    else out.set(THREE.MathUtils.lerp(6, CHECK, (k - 0.7) / 0.3), 0.9, 0);
    return "checking";
  }
  const hold = V(
    CHECK - 2.1 + (p.hold % 4) * 1.4,
    0.42 + Math.floor(p.hold / 20) * 0.7,
    HOLD_Z - 2.9 + (Math.floor(p.hold / 4) % 5) * 1.45,
  );
  if (failed !== null && t < ready) {
    const k = smooth(failed, failed + 0.18, t);
    out.set(CHECK, 0.9, 0).lerp(hold, k);
    out.y += lift(k, 1);
    return "held";
  }
  const place = bay(p.bay);
  const slot = p.order ? p.order.batches.indexOf(p.batch.id) : 0;
  place.x += (slot % 2) * 1.1 - 0.55;
  place.z += (Math.floor(slot / 2) % 2) * 1.0 - 0.45;
  place.y = 0.45 + Math.floor(slot / 4) * 0.66;
  const k = smooth(ready, ready + 0.2, t);
  out.copy(failed !== null ? hold : V(CHECK, 0.9, 0)).lerp(place, k);
  out.y += lift(k, 1.2);
  if (t > p.ship) out.x += smooth(p.ship, p.ship + 0.35, t) * 12;
  return "done";
}

/** The same crates as they would have moved without one problem. Crates that did not change are left out. */
export function cratesWithout(problem: Trouble, pieces: Piece[]) {
  const moved: Piece[] = [];
  for (const p of pieces) {
    const o = problem.other.batches[p.batch.id];
    if (!o) continue;
    const [start, finish, ready] = o;
    const repaired = problem.batches.includes(p.batch.id) && problem.kind !== "late_lot";
    const failed = p.times.failed === null || repaired ? null : p.times.failed + finish - p.times.finish;
    moved.push({
      ...p,
      times: { plan: p.times.plan, came: Math.min(p.times.came, start), start, finish, failed, ready },
      ship: p.order ? (problem.other.orders[p.order.id] ?? p.ship) : ready + 1,
    });
  }
  return moved;
}
