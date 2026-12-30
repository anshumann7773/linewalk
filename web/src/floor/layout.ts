import * as THREE from "three";

// Where things stand in the hall. Material flows from the racks on the left to the trucks on the right.
export const RACK = -15.5;
export const QUEUE = -4.6;
export const OUT = 3.4;
export const CHECK = 9.5;
export const BAYS = 17.5;
export const HOLD_Z = 10.4;
export const GAP = 5.6; // between two machines

export const COLORS = {
  ok: "#93a886",
  waiting: "#7d8f9b",
  bad: "#e0341c",
  held: "#f0be1e",
  lit: "#ff5a36",
  ghost: "#7ff0ff",
};

export const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export const machineZ = (index: number, machines: number) => (index - (machines - 1) / 2) * GAP;

export const bay = (i: number) =>
  V(BAYS + Math.floor(i / 8) * 3.4 + Math.floor(i / 16) * 0.3, 0.1, -10.6 + (i % 8) * 3);

/** 0 before a, 1 after b, and a soft curve between. */
export function smooth(a: number, b: number, t: number) {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
}
