export type Machine = {
  id: string;
  kind: number;
  limit: number | null;
  stops: [number, number | null, string][];
  services: number[];
  shaking: [number, number][];
};
export type FloorBatch = {
  id: string;
  machine: number;
  lot: string;
  plan: [number, number];
  start: number;
  finish: number;
  failed: number | null;
  ready: number;
  done: boolean;
};
export type FloorOrder = { id: string; due: number; ship: number; left: boolean; late: number; batches: string[] };
export type Lot = { id: string; supplier: string; due: number; came: number };
export type Trouble = {
  key: string;
  kind: string;
  about: string;
  text: string;
  sources: number[];
  began: number;
  cost: number;
  orders: Record<string, number>;
  batches: string[];
  other: { batches: Record<string, [number, number, number]>; orders: Record<string, number> };
  action: { kind: string; target: string; title: string } | null;
};
export type Warning = {
  order: string;
  due: string;
  expected: string;
  late: number;
  batch: string;
  text: string;
  sources: number[];
};
export type FloorData = {
  begin: string;
  now: number;
  machines: Machine[];
  batches: FloorBatch[];
  orders: FloorOrder[];
  lots: Lot[];
  problems: Trouble[];
  total: number;
  warnings: Warning[];
};
