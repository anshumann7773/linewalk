import * as THREE from "three";
import { bay, BAYS, CHECK, GAP, HOLD_Z, machineZ, OUT, QUEUE, RACK, V } from "./layout";
import { MachineModel } from "./machines";
import type { FloorData } from "./types";

export type Shelf = { lot: string; at: THREE.Vector3; from: number; to: number };
export type Sign = { key: string; text: string; at: THREE.Vector3; machine?: number };
export type Building = {
  group: THREE.Group;
  machines: MachineModel[];
  places: Map<string, THREE.Vector3>;
  shelves: Shelf[];
  signs: Sign[];
};

export function addLights(scene: THREE.Scene) {
  scene.add(new THREE.HemisphereLight("#a8c8c0", "#1a1f18", 0.55));
  const moon = new THREE.DirectionalLight("#cfe4ff", 1.5);
  moon.position.set(-16, 30, 18);
  moon.castShadow = true;
  moon.shadow.mapSize.set(4096, 4096);
  Object.assign(moon.shadow.camera, { left: -34, right: 34, top: 26, bottom: -26, near: 1, far: 90 });
  moon.shadow.bias = -0.0004;
  moon.shadow.normalBias = 0.03;
  scene.add(moon);
}

/** The painted floor: walkways, machine zones, the hold area and the shipping bays. */
function floorTexture(depth: number, zs: number[]) {
  const c = document.createElement("canvas");
  const s = 32;
  [c.width, c.height] = [64 * s, depth * s];
  const g = c.getContext("2d")!;
  const X = (x: number) => (x + 32) * s,
    Z = (z: number) => (z + depth / 2) * s;
  g.fillStyle = "#4b534d";
  g.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = `rgba(${i % 2 ? "255,255,245" : "10,20,12"},${Math.random() * 0.05})`;
    g.fillRect(Math.random() * c.width, Math.random() * c.height, Math.random() * 90, Math.random() * 3 + 1);
  }
  g.strokeStyle = "rgba(20,28,22,.55)";
  g.lineWidth = 3;
  for (let x = 0; x <= 64; x += 8) {
    g.beginPath();
    g.moveTo(x * s, 0);
    g.lineTo(x * s, c.height);
    g.stroke();
  }
  for (let z = 0; z <= depth; z += 8) {
    g.beginPath();
    g.moveTo(0, z * s);
    g.lineTo(c.width, z * s);
    g.stroke();
  }
  // Green walkway with white edges, as in a real plant.
  for (const [x, w] of [
    [-10.6, 2.6],
    [13.1, 2.2],
  ]) {
    g.fillStyle = "#3f6a4f";
    g.fillRect(X(x), 0, w * s, c.height);
    g.fillStyle = "#cfd6cc";
    g.fillRect(X(x) - 4, 0, 6, c.height);
    g.fillRect(X(x + w), 0, 6, c.height);
  }
  g.strokeStyle = "#e9c63a";
  g.lineWidth = 7;
  for (const z of zs) g.strokeRect(X(-6), Z(z - 2.1), 11.2 * s, 4.2 * s);
  // Hold area
  const hz = HOLD_Z,
    w = 6.4,
    d = 8.2;
  g.save();
  g.beginPath();
  g.rect(X(CHECK - w / 2) - 14, Z(hz - d / 2) - 14, w * s + 28, d * s + 28);
  g.rect(X(CHECK - w / 2) + 14, Z(hz - d / 2) + 14, w * s - 28, d * s - 28);
  g.clip("evenodd");
  for (let i = -80; i < 160; i++) {
    g.fillStyle = i % 2 ? "#e9b81c" : "#1c1f1a";
    g.beginPath();
    const x0 = X(CHECK - w / 2) - 20 + i * 16,
      y0 = Z(hz - d / 2) - 20;
    g.moveTo(x0, y0);
    g.lineTo(x0 + 16, y0);
    g.lineTo(x0 + 16 - 330, y0 + 330);
    g.lineTo(x0 - 330, y0 + 330);
    g.fill();
  }
  g.restore();
  g.font = "800 58px 'Sofia Sans Semi Condensed Variable', sans-serif";
  g.textAlign = "center";
  g.fillStyle = "rgba(233,184,28,.85)";
  g.fillText("HOLD", X(CHECK), Z(hz + d / 2 + 1.7));
  g.strokeStyle = "rgba(225,232,222,.7)";
  g.lineWidth = 5;
  for (let i = 0; i < 16; i++) {
    const p = bay(i);
    g.strokeRect(X(p.x - 1.35), Z(p.z - 1.15), 2.7 * s, 2.3 * s);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Build the hall for one factory: as many machines, racks and suppliers as its records name. */
export function build(data: FloorData): Building {
  const group = new THREE.Group();
  const machines: MachineModel[] = [];
  const places = new Map<string, THREE.Vector3>();
  const shelves: Shelf[] = [];
  const signs: Sign[] = [];
  const n = data.machines.length;
  const zs = data.machines.map((_, i) => machineZ(i, n));
  const depth = Math.max(n * GAP + 10, 40);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(64, depth),
    new THREE.MeshStandardMaterial({ map: floorTexture(depth, zs), roughness: 0.5, metalness: 0.15 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  group.add(floor);
  const wall = new THREE.MeshStandardMaterial({ color: "#26312a", roughness: 0.9 });
  const column = new THREE.MeshStandardMaterial({ color: "#39483e", roughness: 0.6, metalness: 0.4 });
  const add = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    b.position.set(x, y, z);
    b.castShadow = b.receiveShadow = true;
    group.add(b);
    return b;
  };
  add(64, 1.1, 0.4, 0, 0.55, -depth / 2, wall);
  add(0.4, 1.1, depth, -32, 0.55, 0, wall);
  for (let x = -28; x <= 28; x += 14) add(0.55, 11, 0.55, x, 5.5, -depth / 2, column);
  add(60, 0.5, 0.4, 0, 10.6, -depth / 2, column);
  // Lamps over the machines: a bright tube and a soft cone of light.
  const tube = new THREE.MeshBasicMaterial({ color: "#fff1cf" });
  const cone = new THREE.MeshBasicMaterial({
    color: "#ffe3ab",
    transparent: true,
    opacity: 0.02,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  for (const z of zs) {
    add(3.4, 0.08, 0.16, 0, 8.2, z, tube).castShadow = false;
    const light = new THREE.SpotLight("#ffdca6", 95, 17, 0.6, 0.9, 1.7);
    light.position.set(0, 8.1, z);
    light.target.position.set(0, 0, z);
    const c = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 4.2, 8, 36, 1, true), cone);
    c.position.set(0, 4.1, z);
    group.add(light, light.target, c);
  }
  for (const [x, z, color, power] of [
    [CHECK, 0, "#dcffe9", 90],
    [CHECK, HOLD_Z, "#ffb43a", 130],
    [BAYS + 3, -6, "#cfe0ff", 150],
    [BAYS + 3, 7, "#cfe0ff", 150],
    [RACK + 4, -6, "#cfe0ff", 130],
    [RACK + 4, 6, "#cfe0ff", 130],
  ] as const) {
    const light = new THREE.SpotLight(color, power, 19, 0.75, 0.9, 1.6);
    light.position.set(x, 9, z);
    light.target.position.set(x, 0, z);
    group.add(light, light.target);
  }
  // Racks: one bay for each supplier
  const suppliers = [...new Set(data.lots.map((l) => l.supplier))].sort();
  const beam = new THREE.MeshStandardMaterial({ color: "#2b6c8c", roughness: 0.5, metalness: 0.4 });
  const shelf = new THREE.MeshStandardMaterial({ color: "#aab3a8", roughness: 0.5, metalness: 0.6 });
  suppliers.forEach((name, i) => {
    const z = (i - (suppliers.length - 1) / 2) * 5.4;
    places.set(`supplier:${name}`, V(RACK, 1.4, z));
    const taken: number[] = [];
    for (const l of data.lots.filter((l) => l.supplier === name).sort((a, b) => a.came - b.came)) {
      const to = Math.max(...data.batches.filter((b) => b.lot === l.id).map((b) => b.start), l.came);
      let slot = taken.findIndex((free) => free < l.came);
      if (slot < 0) slot = taken.length;
      if (slot > 14) continue;
      taken[slot] = to;
      shelves.push({
        lot: l.id,
        at: V(RACK, 1.7 + [0, 1.3, -1.3][Math.floor(slot / 5)] + 0.13, z - 1.6 + (slot % 5) * 0.8),
        from: l.came,
        to,
      });
    }
    for (const dz of [-2.2, 2.2]) for (const dx of [-0.7, 0.7]) add(0.12, 3.9, 0.12, RACK + dx, 1.95, z + dz, beam);
    for (const y of [0.35, 1.65, 2.95]) add(1.6, 0.09, 4.5, RACK, y, z, shelf);
    signs.push({ key: `supplier:${name}`, text: name, at: V(RACK, 4.5, z) });
  });
  // Conveyors
  const belt = new THREE.MeshStandardMaterial({ color: "#1e2421", roughness: 0.8 });
  const frame = new THREE.MeshStandardMaterial({ color: "#8b978c", roughness: 0.35, metalness: 0.8 });
  const conveyor = (x: number, z: number, w: number, d: number) => {
    add(w, 0.12, d, x, 0.52, z, belt);
    add(w + (w < d ? 0.16 : 0), 0.18, d + (w < d ? 0 : 0.16), x, 0.4, z, frame);
  };
  for (const z of zs) {
    conveyor(QUEUE + 0.2, z, 4.4, 1.1);
    conveyor((OUT + 6) / 2 - 0.6, z, 6 - OUT + 1.9, 1.1);
  }
  conveyor(6, 0, 1.1, Math.abs(zs[0]) * 2 + 1.2);
  conveyor(8, 0, 2.9, 1.1);
  // Quality gate: an arch that scans each batch
  const arch = new THREE.MeshStandardMaterial({ color: "#d8ded6", roughness: 0.35, metalness: 0.2 });
  for (const z of [-1.1, 1.1]) add(0.7, 2.5, 0.3, CHECK, 1.25, z, arch);
  add(0.7, 0.35, 2.5, CHECK, 2.6, 0, arch);
  add(0.06, 0.05, 1.9, CHECK, 2.4, 0, new THREE.MeshBasicMaterial({ color: "#a8ffd0" })).castShadow = false;
  // Trucks wait behind the shipping bays
  const trailer = new THREE.MeshStandardMaterial({ color: "#5d6f64", roughness: 0.45, metalness: 0.3 });
  const rubber = new THREE.MeshStandardMaterial({ color: "#121614", roughness: 0.9 });
  for (const z of [-11, 0, 11]) {
    if (Math.abs(z) > depth / 2 - 4) continue;
    add(6.5, 2.7, 2.6, 29.6, 2.4, z, trailer);
    add(6.4, 0.2, 2.2, 29.6, 0.95, z, column);
    for (const x of [28.2, 29.4])
      for (const dz of [-1.05, 1.05]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.34, 28), rubber);
        wheel.rotation.x = Math.PI / 2;
        wheel.position.set(x, 0.5, z + dz);
        group.add(wheel);
      }
    add(0.06, 2.3, 2.2, 26.32, 2.4, z, new THREE.MeshBasicMaterial({ color: "#8f7b52" })).castShadow = false;
  }
  data.machines.forEach((m, i) => {
    const model = new MachineModel(m.kind);
    model.group.position.set(0, 0, zs[i]);
    model.group.userData.index = i;
    machines.push(model);
    group.add(model.group);
    places.set(`machine:${m.id}`, V(0, 1.5, zs[i]));
    signs.push({ key: `machine:${m.id}`, text: m.id, at: V(0, [3.3, 4.1, 5.4][m.kind % 3] + 0.55, zs[i]), machine: i });
  });
  places.set("check", V(CHECK, 1, 0));
  places.set("hold", V(CHECK, 0.6, HOLD_Z));
  signs.push({ key: "check", text: "Quality check", at: V(CHECK, 3.3, 0) });
  signs.push({ key: "hold", text: "On hold", at: V(CHECK, 2.4, HOLD_Z) });
  signs.push({ key: "ship", text: "Shipping", at: V(BAYS + 3.4, 3.2, -depth / 2 + 5) });
  return { group, machines, places, shelves, signs };
}
