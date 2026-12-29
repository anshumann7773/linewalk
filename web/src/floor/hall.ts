import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { MachineModel } from "./machines";
import type { FloorBatch, FloorData, FloorOrder, Trouble } from "./types";

export type Spot = { at: THREE.Vector3; from: THREE.Vector3 };
type Times = { plan: number; came: number; start: number; finish: number; failed: number | null; ready: number };
type Piece = { batch: FloorBatch; order: FloorOrder | null; nth: number; times: Times; ship: number; bay: number; hold: number; real: boolean };

const RACK = -15.5, QUEUE = -4.6, OUT = 3.4, CHECK = 9.5, BAYS = 17.5, GAP = 5.6;
const COLORS = { ok: "#93a886", waiting: "#7d8f9b", bad: "#e0341c", held: "#f0be1e", lit: "#ff5a36", ghost: "#7ff0ff" };
const smooth = (a: number, b: number, t: number) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
};
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** The factory hall. Every crate, lamp and shake at time `t` comes from the records. */
export class Hall {
  readonly labels = document.createElement("div");
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(36, 1, 0.1, 160);
  private readonly controls: OrbitControls;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly crates: THREE.InstancedMesh;
  private readonly straps: THREE.InstancedMesh;
  private readonly ghosts: THREE.InstancedMesh;
  private readonly missing: THREE.InstancedMesh;
  private readonly stock: THREE.InstancedMesh;
  private readonly sparks: THREE.Points;
  private readonly sparkData: { life: number; v: THREE.Vector3 }[] = [];
  private readonly machines: MachineModel[] = [];
  private readonly beams = new THREE.Group();
  private readonly movable = new THREE.Group();
  private readonly tags = new Map<string, { el: HTMLElement; at: () => THREE.Vector3 | null }>();
  private readonly places = new Map<string, THREE.Vector3>();
  private pieces: Piece[] = [];
  private shadows: Piece[] = [];
  private data!: FloorData;
  private shelves: { lot: string; at: THREE.Vector3; from: number; to: number }[] = [];
  private t = 0;
  private clock = performance.now();
  private time = 0;
  private frame = 0;
  private sharp = 1.75;
  private slow = 0;
  private flight: { from: Spot; to: Spot; begin: number; length: number } | null = null;
  private litBatches = new Set<string>();
  private litOrders = new Set<string>();
  private dimmed = false;
  private litLot = "";
  private open = -1;
  private readonly calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  onMachine: (index: number) => void = () => {};
  onFree: () => void = () => {};

  constructor(private readonly holder: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.92;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    holder.append(this.renderer.domElement, this.labels);
    this.labels.className = "labels";
    this.scene.background = new THREE.Color("#0b120e");
    this.scene.fog = new THREE.Fog("#0b120e", 42, 100);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.28;
    this.scene.add(this.beams, this.movable);

    const crate = new THREE.BoxGeometry(0.92, 0.62, 0.92);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.1 });
    this.crates = new THREE.InstancedMesh(crate, mat, 500);
    this.straps = new THREE.InstancedMesh(new THREE.BoxGeometry(0.95, 0.64, 0.12), new THREE.MeshStandardMaterial({ color: "#1d2520", roughness: 0.6 }), 500);
    this.ghosts = new THREE.InstancedMesh(crate, new THREE.MeshBasicMaterial({ color: COLORS.ghost, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false }), 200);
    this.missing = new THREE.InstancedMesh(crate, new THREE.MeshBasicMaterial({ color: "#69c4ff", wireframe: true, transparent: true, opacity: 0.7 }), 100);
    for (const mesh of [this.crates, this.straps, this.ghosts, this.missing]) {
      mesh.frustumCulled = false;
      mesh.castShadow = mesh === this.crates;
      this.scene.add(mesh);
    }
    this.crates.receiveShadow = true;
    // Raw parts on the racks: six short bars stand for one lot.
    const bar = new THREE.CylinderGeometry(0.13, 0.13, 1.25, 14);
    bar.rotateZ(Math.PI / 2);
    this.stock = new THREE.InstancedMesh(bar, new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.85 }), 600);
    this.stock.frustumCulled = false;
    this.stock.castShadow = true;
    this.scene.add(this.stock);
    const points = new THREE.BufferGeometry();
    points.setAttribute("position", new THREE.BufferAttribute(new Float32Array(180 * 3).fill(-99), 3));
    this.sparks = new THREE.Points(points, new THREE.PointsMaterial({ color: "#ffc36b", size: 0.055, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    this.sparks.frustumCulled = false;
    for (let i = 0; i < 180; i++) this.sparkData.push({ life: 0, v: V(0, 0, 0) });
    this.scene.add(this.sparks);
    this.lights();

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: 0.06, minDistance: 5, maxDistance: 62, maxPolarAngle: 1.45, enablePan: true, zoomSpeed: 0.6 });
    this.controls.addEventListener("start", () => ((this.flight = null), this.onFree()));
    this.composer = new EffectComposer(this.renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.42, 0.55, 0.95);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.renderer.domElement.addEventListener("click", this.pick);
    addEventListener("resize", this.resize);
    this.resize();
    this.frame = requestAnimationFrame(this.loop);
  }

  // ---- the building

  private lights() {
    this.scene.add(new THREE.HemisphereLight("#a8c8c0", "#1a1f18", 0.55));
    const moon = new THREE.DirectionalLight("#cfe4ff", 1.5);
    moon.position.set(-16, 30, 18);
    moon.castShadow = true;
    moon.shadow.mapSize.set(4096, 4096);
    Object.assign(moon.shadow.camera, { left: -34, right: 34, top: 26, bottom: -26, near: 1, far: 90 });
    moon.shadow.bias = -0.0004;
    moon.shadow.normalBias = 0.03;
    this.scene.add(moon);
  }

  private floorTexture(depth: number, zs: number[]) {
    const c = document.createElement("canvas");
    const s = 32;
    [c.width, c.height] = [64 * s, depth * s];
    const g = c.getContext("2d")!;
    const X = (x: number) => (x + 32) * s, Z = (z: number) => (z + depth / 2) * s;
    g.fillStyle = "#4b534d";
    g.fillRect(0, 0, c.width, c.height);
    for (let i = 0; i < 9000; i++) {
      g.fillStyle = `rgba(${i % 2 ? "255,255,245" : "10,20,12"},${Math.random() * 0.05})`;
      g.fillRect(Math.random() * c.width, Math.random() * c.height, Math.random() * 90, Math.random() * 3 + 1);
    }
    g.strokeStyle = "rgba(20,28,22,.55)";
    g.lineWidth = 3;
    for (let x = 0; x <= 64; x += 8) (g.beginPath(), g.moveTo(x * s, 0), g.lineTo(x * s, c.height), g.stroke());
    for (let z = 0; z <= depth; z += 8) (g.beginPath(), g.moveTo(0, z * s), g.lineTo(c.width, z * s), g.stroke());
    // Green walkway with white edges, as in a real plant.
    for (const [x, w] of [[-10.6, 2.6], [13.1, 2.2]]) {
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
    const hz = this.holdZ(), w = 6.4, d = 8.2;
    g.save();
    g.beginPath();
    g.rect(X(CHECK - w / 2) - 14, Z(hz - d / 2) - 14, w * s + 28, d * s + 28);
    g.rect(X(CHECK - w / 2) + 14, Z(hz - d / 2) + 14, w * s - 28, d * s - 28);
    g.clip("evenodd");
    for (let i = -80; i < 160; i++) {
      g.fillStyle = i % 2 ? "#e9b81c" : "#1c1f1a";
      g.beginPath();
      const x0 = X(CHECK - w / 2) - 20 + i * 16, y0 = Z(hz - d / 2) - 20;
      (g.moveTo(x0, y0), g.lineTo(x0 + 16, y0), g.lineTo(x0 + 16 - 330, y0 + 330), g.lineTo(x0 - 330, y0 + 330), g.fill());
    }
    g.restore();
    g.font = "800 58px 'Sofia Sans Semi Condensed Variable', sans-serif";
    g.textAlign = "center";
    g.fillStyle = "rgba(233,184,28,.85)";
    g.fillText("HOLD", X(CHECK), Z(hz + d / 2 + 1.7));
    g.strokeStyle = "rgba(225,232,222,.7)";
    g.lineWidth = 5;
    for (let i = 0; i < 16; i++) {
      const p = this.bay(i);
      g.strokeRect(X(p.x - 1.35), Z(p.z - 1.15), 2.7 * s, 2.3 * s);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
  }

  private build() {
    const n = this.data.machines.length;
    const zs = this.data.machines.map((_, i) => this.machineZ(i));
    const depth = Math.max(n * GAP + 10, 40);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(64, depth), new THREE.MeshStandardMaterial({ map: this.floorTexture(depth, zs), roughness: 0.5, metalness: 0.15 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.movable.add(floor);
    const wall = new THREE.MeshStandardMaterial({ color: "#26312a", roughness: 0.9 });
    const column = new THREE.MeshStandardMaterial({ color: "#39483e", roughness: 0.6, metalness: 0.4 });
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      b.position.set(x, y, z);
      b.castShadow = b.receiveShadow = true;
      this.movable.add(b);
      return b;
    };
    add(64, 1.1, 0.4, 0, 0.55, -depth / 2, wall);
    add(0.4, 1.1, depth, -32, 0.55, 0, wall);
    for (let x = -28; x <= 28; x += 14) add(0.55, 11, 0.55, x, 5.5, -depth / 2, column);
    add(60, 0.5, 0.4, 0, 10.6, -depth / 2, column);
    // Lamps over the machines: a bright tube and a soft cone of light.
    const tube = new THREE.MeshBasicMaterial({ color: "#fff1cf" });
    const cone = new THREE.MeshBasicMaterial({ color: "#ffe3ab", transparent: true, opacity: 0.02, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    for (const z of zs) {
      add(3.4, 0.08, 0.16, 0, 8.2, z, tube).castShadow = false;
      const light = new THREE.SpotLight("#ffdca6", 95, 17, 0.6, 0.9, 1.7);
      light.position.set(0, 8.1, z);
      light.target.position.set(0, 0, z);
      const c = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 4.2, 8, 36, 1, true), cone);
      c.position.set(0, 4.1, z);
      this.movable.add(light, light.target, c);
    }
    for (const [x, z, color, power] of [[CHECK, 0, "#dcffe9", 90], [CHECK, this.holdZ(), "#ffb43a", 130], [BAYS + 3, -6, "#cfe0ff", 150], [BAYS + 3, 7, "#cfe0ff", 150], [RACK + 4, -6, "#cfe0ff", 130], [RACK + 4, 6, "#cfe0ff", 130]] as const) {
      const light = new THREE.SpotLight(color, power, 19, 0.75, 0.9, 1.6);
      light.position.set(x, 9, z);
      light.target.position.set(x, 0, z);
      this.movable.add(light, light.target);
    }
    // Racks: one bay for each supplier
    const suppliers = [...new Set(this.data.lots.map((l) => l.supplier))].sort();
    const beam = new THREE.MeshStandardMaterial({ color: "#2b6c8c", roughness: 0.5, metalness: 0.4 });
    const shelf = new THREE.MeshStandardMaterial({ color: "#aab3a8", roughness: 0.5, metalness: 0.6 });
    suppliers.forEach((name, i) => {
      const z = (i - (suppliers.length - 1) / 2) * 5.4;
      this.places.set(`supplier:${name}`, V(RACK, 1.4, z));
      const taken: number[] = [];
      for (const l of this.data.lots.filter((l) => l.supplier === name).sort((a, b) => a.came - b.came)) {
        const to = Math.max(...this.data.batches.filter((b) => b.lot === l.id).map((b) => b.start), l.came);
        let slot = taken.findIndex((free) => free < l.came);
        if (slot < 0) slot = taken.length;
        if (slot > 14) continue;
        taken[slot] = to;
        this.shelves.push({ lot: l.id, at: V(RACK, 1.7 + [0, 1.3, -1.3][Math.floor(slot / 5)] + 0.13, z - 1.6 + (slot % 5) * 0.8), from: l.came, to });
      }
      for (const dz of [-2.2, 2.2]) for (const dx of [-0.7, 0.7]) add(0.12, 3.9, 0.12, RACK + dx, 1.95, z + dz, beam);
      for (const y of [0.35, 1.65, 2.95]) add(1.6, 0.09, 4.5, RACK, y, z, shelf);
      this.label(`supplier:${name}`, name, "place", () => V(RACK, 4.5, z));
    });
    // Conveyors
    const belt = new THREE.MeshStandardMaterial({ color: "#1e2421", roughness: 0.8 });
    const frame = new THREE.MeshStandardMaterial({ color: "#8b978c", roughness: 0.35, metalness: 0.8 });
    const conveyor = (x: number, z: number, w: number, d: number) => (add(w, 0.12, d, x, 0.52, z, belt), add(w + (w < d ? 0.16 : 0), 0.18, d + (w < d ? 0 : 0.16), x, 0.4, z, frame));
    for (const z of zs) (conveyor(QUEUE + 0.2, z, 4.4, 1.1), conveyor((OUT + 6) / 2 - 0.6, z, 6 - OUT + 1.9, 1.1));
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
      for (const x of [28.2, 29.4]) for (const dz of [-1.05, 1.05]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.34, 28), rubber);
        wheel.rotation.x = Math.PI / 2;
        wheel.position.set(x, 0.5, z + dz);
        this.movable.add(wheel);
      }
      add(0.06, 2.3, 2.2, 26.32, 2.4, z, new THREE.MeshBasicMaterial({ color: "#8f7b52" })).castShadow = false;
    }
    this.data.machines.forEach((m, i) => {
      const model = new MachineModel(m.kind);
      model.group.position.set(0, 0, zs[i]);
      model.group.userData.index = i;
      this.machines.push(model);
      this.movable.add(model.group);
      this.places.set(`machine:${m.id}`, V(0, 1.5, zs[i]));
      this.label(`machine:${m.id}`, m.id, "machine", () => V(0, [3.3, 4.1, 5.4][m.kind % 3] + 0.55, zs[i]), () => this.onMachine(i));
    });
    this.places.set("check", V(CHECK, 1, 0));
    this.places.set("hold", V(CHECK, 0.6, this.holdZ()));
    this.label("check", "Quality check", "place", () => V(CHECK, 3.3, 0));
    this.label("hold", "On hold", "place", () => V(CHECK, 2.4, this.holdZ()));
    this.label("ship", "Shipping", "place", () => V(BAYS + 3.4, 3.2, -depth / 2 + 5));
  }

  private machineZ = (i: number) => (i - (this.data.machines.length - 1) / 2) * GAP;
  private holdZ = () => 10.4;
  private bay = (i: number) => V(BAYS + Math.floor(i / 8) * 3.4 + Math.floor(i / 16) * 0.3, 0.1, -10.6 + (i % 8) * 3);

  // ---- the records

  load(data: FloorData) {
    this.data = data;
    this.tags.clear();
    this.labels.replaceChildren();
    this.machines.length = 0;
    this.places.clear();
    this.shelves = [];
    this.movable.clear();
    this.highlight();
    this.compare(null);
    this.build();
    const lots = new Map(data.lots.map((l) => [l.id, l]));
    const byBatch = new Map<string, FloorOrder[]>();
    for (const o of data.orders) for (const b of o.batches) byBatch.set(b, [...(byBatch.get(b) ?? []), o]);
    const holds: number[] = [];
    this.pieces = [];
    for (const b of [...data.batches].sort((x, y) => (x.failed ?? 1e9) - (y.failed ?? 1e9))) {
      const lot = lots.get(b.lot);
      const times: Times = { plan: b.plan[0], came: lot?.came ?? b.plan[0], start: b.start, finish: b.finish, failed: b.failed, ready: b.ready };
      let hold = 0;
      if (b.failed !== null) {
        hold = holds.findIndex((free) => free < b.failed!);
        if (hold < 0) hold = holds.length;
        holds[hold] = b.ready + 0.3;
      }
      const orders = byBatch.get(b.id) ?? [null];
      orders.forEach((order, nth) => this.pieces.push({ batch: b, order, nth, times, ship: order?.ship ?? b.ready + 1, bay: 0, hold, real: true }));
    }
    // Give every order a bay for as long as something of it stands there.
    const free: number[] = [];
    const arrive = (o: FloorOrder) => Math.min(...this.pieces.filter((p) => p.order === o).map((p) => p.times.ready));
    for (const [o, begin] of data.orders.map((o) => [o, arrive(o)] as const).sort((a, b) => a[1] - b[1])) {
      let bay = free.findIndex((f) => f < begin);
      if (bay < 0) bay = free.length;
      free[bay] = o.ship + 0.4;
      for (const p of this.pieces) if (p.order === o) p.bay = bay;
    }
    this.fly(this.wide(), 0);
  }

  /** Where one crate stands at time t, or null when it is not in the hall. */
  private where(p: Piece, t: number, out: THREE.Vector3): "waiting" | "making" | "checking" | "held" | "done" | null {
    const { plan, came, start, finish, failed, ready } = p.times;
    const z = this.machineZ(p.batch.machine);
    const arrives = Math.min(Math.max(plan - 0.6, came), start - 0.02);
    if (t < arrives - 0.25 || t > p.ship + 0.35) return null;
    if (p.nth && t < ready) return null; // split between orders only after the check
    const checked = failed ?? Math.max(finish + 0.12, Math.min(ready, finish + 0.3));
    const lift = (k: number, h = 0.5) => Math.sin(k * Math.PI) * h;
    if (t < start) {
      const k = smooth(arrives - 0.25, arrives, t);
      const from = this.places.get(`supplier:${this.data.lots.find((l) => l.id === p.batch.lot)?.supplier}`);
      out.set(THREE.MathUtils.lerp(from?.x ?? RACK, QUEUE, k), 0.9 + lift(k, 1.5), THREE.MathUtils.lerp(from?.z ?? z, z, k));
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
    const hold = V(CHECK - 2.1 + (p.hold % 4) * 1.4, 0.42 + Math.floor(p.hold / 20) * 0.7, this.holdZ() - 2.9 + (Math.floor(p.hold / 4) % 5) * 1.45);
    if (failed !== null && t < ready) {
      const k = smooth(failed, failed + 0.18, t);
      out.set(CHECK, 0.9, 0).lerp(hold, k);
      out.y += lift(k, 1);
      return "held";
    }
    const bay = this.bay(p.bay);
    const slot = p.order ? p.order.batches.indexOf(p.batch.id) : 0;
    bay.x += (slot % 2) * 1.1 - 0.55;
    bay.z += (Math.floor(slot / 2) % 2) * 1.0 - 0.45;
    bay.y = 0.45 + Math.floor(slot / 4) * 0.66;
    const k = smooth(ready, ready + 0.2, t);
    out.copy(failed !== null ? hold : V(CHECK, 0.9, 0)).lerp(bay, k);
    out.y += lift(k, 1.2);
    if (t > p.ship) out.x += smooth(p.ship, p.ship + 0.35, t) * 12;
    return "done";
  }

  setTime(t: number) {
    this.t = t;
  }

  /** Show, next to what happened, how the same crates would have moved without one problem. */
  compare(problem: Trouble | null) {
    this.shadows = [];
    if (!problem) return;
    for (const p of this.pieces) {
      const o = problem.other.batches[p.batch.id];
      if (!o) continue;
      const [start, finish, ready] = o;
      const failed = p.times.failed !== null && problem.batches.includes(p.batch.id) && problem.kind !== "late_lot" ? null : p.times.failed === null ? null : p.times.failed + finish - p.times.finish;
      this.shadows.push({ ...p, times: { plan: p.times.plan, came: Math.min(p.times.came, start), start, finish, failed, ready }, ship: p.order ? (problem.other.orders[p.order.id] ?? p.ship) : ready + 1, real: false });
    }
  }

  highlight(batches: Iterable<string> = [], orders: Iterable<string> = [], open = -1, lot = "") {
    this.litLot = lot;
    [this.litBatches, this.litOrders] = [new Set(batches), new Set(orders)];
    this.dimmed = this.litBatches.size > 0 || this.litOrders.size > 0;
    this.open = open;
    for (const key of [...this.tags.keys()]) if (key.startsWith("order:") || key.startsWith("batch:")) (this.tags.get(key)!.el.remove(), this.tags.delete(key));
    for (const id of this.litOrders) this.label(`order:${id}`, id, "order", () => this.find((p) => p.order?.id === id, 1.1));
    const shelf = this.shelves.find((s) => s.lot === lot);
    if (shelf) this.label(`batch:${lot}`, lot, "batch", () => (this.t >= shelf.from && this.t <= shelf.to ? shelf.at.clone().setY(shelf.at.y + 0.9) : null));
    if (this.litBatches.size <= 4) for (const id of this.litBatches) this.label(`batch:${id}`, id, "batch", () => this.find((p) => p.batch.id === id && !p.nth, 0.9));
  }

  private find(test: (p: Piece) => boolean, up: number) {
    const at = V(0, 0, 0);
    let best: THREE.Vector3 | null = null;
    for (const p of this.pieces) {
      if (!test(p)) continue;
      const state = this.where(p, this.t, at);
      if (state && (up < 1 || state === "done")) best = at.clone().setY(at.y + up);
    }
    return best;
  }

  /** Draw glowing paths through a list of places. */
  connect(paths: string[][]) {
    this.beams.clear();
    for (const path of paths) {
      const points = path.map((k) => this.spot(k)).filter((p): p is THREE.Vector3 => !!p).map((p) => p.clone().setY(3.1));
      if (points.length < 2) continue;
      const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points, false, "catmullrom", 0.25), 160, 0.05, 8);
      const mat = new THREE.ShaderMaterial({
        uniforms: { time: { value: 0 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        vertexShader: "varying vec2 v; void main(){ v = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
        fragmentShader: "uniform float time; varying vec2 v; void main(){ float s = smoothstep(.55, 1., fract(v.x * 9. - time * .8)); gl_FragColor = vec4(vec3(1., .28, .12) * (0.5 + s * 2.6), .35 + s * .65); }",
      });
      this.beams.add(new THREE.Mesh(tube, mat));
    }
  }

  private spot(key: string): THREE.Vector3 | null {
    const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    if (kind === "order") return this.bay(this.pieces.find((p) => p.order?.id === id)?.bay ?? 0);
    if (kind === "lot" && this.shelves.some((s) => s.lot === id)) return this.shelves.find((s) => s.lot === id)!.at;
    if (kind === "lot") return this.places.get(`supplier:${this.data.lots.find((l) => l.id === id)?.supplier}`) ?? null;
    if (kind === "batch") return this.find((p) => p.batch.id === id && !p.nth, 0) ?? this.places.get("hold")!;
    return this.places.get(key) ?? null;
  }

  // ---- the camera

  private narrow = () => this.holder.clientWidth < 760;
  wide(): Spot {
    const far = this.narrow() ? 1.75 : 1;
    return { at: V(3.2, 0, 1.4), from: V(-15 * far, 21 * far, 33 * far) };
  }

  view(key: string): Spot {
    if (key === "wide") return this.wide();
    const at = (this.spot(key) ?? V(0, 1, 0)).clone();
    const kind = key.split(":")[0];
    const away = { machine: V(4.4, 2.7, 7.4), lot: V(6.6, 3.0, 5.4), order: V(-6.5, 6, 8.5), batch: V(-5.5, 4.5, 7), hold: V(-8.5, 7, 9.5), check: V(-7, 5, 9) }[kind] ?? V(-8, 7, 10);
    if (kind === "machine") at.y = 1.75;
    return { at, from: at.clone().add(away.multiplyScalar(this.narrow() ? 1.7 : 1.15)) };
  }

  fly(to: Spot, seconds = 2.2) {
    if (!seconds || this.calm) {
      (this.camera.position.copy(to.from), this.controls.target.copy(to.at));
      this.flight = null;
      return;
    }
    this.flight = { from: { at: this.controls.target.clone(), from: this.camera.position.clone() }, to, begin: performance.now(), length: seconds * 1000 };
  }

  private pick = (e: MouseEvent) => {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
    for (const m of this.machines) if (ray.intersectObject(m.group, true).length) return this.onMachine(m.group.userData.index);
  };

  // ---- drawing

  private label(key: string, text: string, kind: string, at: () => THREE.Vector3 | null, click?: () => void) {
    const el = document.createElement(click ? "button" : "span");
    el.className = `label ${kind}`;
    el.textContent = text;
    if (click) el.addEventListener("click", click);
    this.labels.append(el);
    this.tags.set(key, { el, at });
  }

  private resize = () => {
    const [w, h] = [this.holder.clientWidth, this.holder.clientHeight];
    if (!w || !h) return;
    const ratio = Math.min(devicePixelRatio, this.sharp);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    // The list covers the left side, so the hall's middle moves to the right.
    if (w >= 760) this.camera.setViewOffset(w, h, -170, 0, w, h);
    else this.camera.setViewOffset(w, h, 0, h * 0.2, w, h);
    this.camera.updateProjectionMatrix();
  };

  /** Vibration at time t, as a share of the manual's limit. */
  shakeAt(i: number, t: number) {
    const m = this.data.machines[i];
    let [low, high] = [0, m.shaking.length - 1];
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (m.shaking[mid][0] <= t) low = mid;
      else high = mid - 1;
    }
    const near = m.shaking[low];
    return near && m.limit && Math.abs(near[0] - t) < 0.6 ? near[1] : null;
  }

  stateAt(i: number, t: number): "running" | "idle" | "stopped" {
    if (this.data.machines[i].stops.some(([a, b]) => t >= a && t < (b ?? this.data.now + 0.5))) return "stopped";
    return this.data.batches.some((b) => b.machine === i && t >= b.start && t < b.finish) ? "running" : "idle";
  }

  private readonly m4 = new THREE.Matrix4();
  private readonly color = new THREE.Color();
  private readonly at = V(0, 0, 0);

  private draw() {
    let [n, miss] = [0, 0];
    const queued = new Map<number, number>();
    const future = this.t > this.data.now + 0.02;
    for (const p of this.pieces) {
      const lateLot = p.times.came > p.times.plan && this.t > p.times.plan && this.t < Math.min(p.times.came, p.times.start) && !p.nth;
      if (lateLot && miss < 100) {
        this.m4.makeTranslation(QUEUE - 0.4, 0.9 + 0.68 * (queued.get(p.batch.machine) ?? 0), this.machineZ(p.batch.machine));
        queued.set(p.batch.machine, (queued.get(p.batch.machine) ?? 0) + 1);
        this.missing.setMatrixAt(miss++, this.m4);
      }
      const state = this.where(p, this.t, this.at);
      if (!state || state === "making" || n >= 500) continue;
      if (state === "waiting" && this.at.x > QUEUE - 0.05) {
        const k = queued.get(p.batch.machine) ?? 0;
        queued.set(p.batch.machine, k + 1);
        this.at.y += (k % 3) * 0.65;
        this.at.x -= Math.floor(k / 3) * 1.05;
      }
      this.m4.makeTranslation(this.at.x, this.at.y, this.at.z);
      this.crates.setMatrixAt(n, this.m4);
      this.straps.setMatrixAt(n, this.m4);
      const lit = this.litBatches.has(p.batch.id) || (p.order && state === "done" && this.litOrders.has(p.order.id));
      const late = state === "done" && p.order && this.t > p.order.due + 1;
      this.color.set(state === "held" ? COLORS.bad : state === "waiting" ? COLORS.waiting : late ? COLORS.held : COLORS.ok);
      if (lit) this.color.set(COLORS.lit).multiplyScalar(1.5 + Math.sin(this.time * 4) * 0.5);
      else if (this.dimmed) this.color.multiplyScalar(0.28);
      if (future) this.color.lerp(new THREE.Color("#9ab8c9"), 0.35);
      this.crates.setColorAt(n++, this.color);
    }
    let bars = 0;
    for (const s of this.shelves) {
      if (this.t < s.from || this.t > s.to || bars > 590) continue;
      const lit = this.litLot === s.lot;
      this.color.set(lit ? COLORS.lit : "#aeb9bd").multiplyScalar(lit ? 1.6 + Math.sin(this.time * 4) * 0.6 : this.dimmed ? 0.35 : 1);
      for (let i = 0; i < 6; i++) {
        const row = i < 3 ? 0 : i < 5 ? 1 : 2;
        const k = i - [0, 3, 5][row];
        this.m4.makeTranslation(s.at.x, s.at.y + row * 0.225, s.at.z + (k - (2 - row) / 2) * 0.26);
        this.stock.setMatrixAt(bars, this.m4);
        this.stock.setColorAt(bars++, this.color);
      }
    }
    this.stock.count = bars;
    this.crates.count = this.straps.count = n;
    this.missing.count = miss;
    let g = 0;
    for (const p of this.shadows) {
      const state = this.where(p, this.t, this.at);
      if (!state || g >= 200) continue;
      this.m4.makeScale(1.08, 1.08, 1.08).setPosition(this.at.x, this.at.y + 0.05, this.at.z);
      this.ghosts.setMatrixAt(g++, this.m4);
    }
    this.ghosts.count = g;
    for (const mesh of [this.crates, this.straps, this.missing, this.ghosts, this.stock]) mesh.instanceMatrix.needsUpdate = true;
    for (const mesh of [this.crates, this.stock]) if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  private spray(dt: number, running: number[]) {
    const pos = this.sparks.geometry.attributes.position as THREE.BufferAttribute;
    this.sparkData.forEach((s, i) => {
      s.life -= dt;
      if (s.life <= 0 && running.length && Math.random() < 0.08) {
        const m = running[Math.floor(Math.random() * running.length)];
        pos.setXYZ(i, (Math.random() - 0.5) * 0.3 + (this.data.machines[m].kind % 3 ? 0 : 0.2), 1.55, this.machineZ(m) + 0.15);
        s.v.set((Math.random() - 0.5) * 2.4, Math.random() * 2.6, Math.random() * 1.2);
        s.life = 0.35 + Math.random() * 0.4;
      } else if (s.life > 0) {
        s.v.y -= 9 * dt;
        pos.setXYZ(i, pos.getX(i) + s.v.x * dt, Math.max(0.7, pos.getY(i) + s.v.y * dt), pos.getZ(i) + s.v.z * dt);
      } else pos.setY(i, -99);
    });
    pos.needsUpdate = true;
  }

  private loop = () => {
    this.frame = requestAnimationFrame(this.loop);
    const now = performance.now();
    // On a weak graphics card, draw fewer pixels instead of fewer frames.
    this.slow = now - this.clock > 30 ? this.slow + 1 : Math.max(0, this.slow - 2);
    if (this.slow > 45 && this.sharp > 1 && !document.hidden) {
      [this.sharp, this.slow] = [Math.max(1, this.sharp - 0.4), 0];
      this.resize();
    }
    const dt = Math.min(0.05, (now - this.clock) / 1000);
    this.clock = now;
    if (!this.data) return;
    this.time += this.calm ? 0 : dt;
    if (this.flight) {
      const k = Math.min(1, (now - this.flight.begin) / this.flight.length);
      const e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
      this.controls.target.lerpVectors(this.flight.from.at, this.flight.to.at, e);
      this.camera.position.lerpVectors(this.flight.from.from, this.flight.to.from, e);
      this.camera.position.y += Math.sin(e * Math.PI) * 2;
      if (k >= 1) this.flight = null;
    }
    this.controls.update();
    const running: number[] = [];
    this.machines.forEach((m, i) => {
      const state = this.stateAt(i, this.t);
      const v = this.shakeAt(i, this.t);
      m.group.visible = this.open < 0 || i <= this.open; // nothing between the camera and an open machine
      m.update(dt, this.time, state, v && this.data.machines[i].limit ? v / this.data.machines[i].limit! : 0.5, this.open === i ? 1 : 0);
      if (state === "running") running.push(i);
      const tag = this.tags.get(`machine:${this.data.machines[i].id}`);
      if (tag) tag.el.dataset.state = state === "stopped" ? "stopped" : v && v > this.data.machines[i].limit! && state === "running" ? "over" : state;
    });
    this.draw();
    this.spray(dt, this.calm ? [] : running);
    for (const b of this.beams.children) ((b as THREE.Mesh).material as THREE.ShaderMaterial).uniforms.time.value = this.time;
    this.composer.render(dt);
    const [w, h] = [this.holder.clientWidth, this.holder.clientHeight];
    const placed: { x: number; y: number }[] = [];
    for (const { el, at } of this.tags.values()) {
      const p = at()?.project(this.camera);
      const on = p && p.z < 1 && Math.abs(p.x) < 1.05 && Math.abs(p.y) < 1.05;
      el.style.visibility = on ? "visible" : "hidden";
      if (!on) continue;
      const x = ((p.x + 1) / 2) * w;
      let y = ((1 - p.y) / 2) * h;
      for (const q of placed) if (Math.abs(q.x - x) < 74 && Math.abs(q.y - y) < 22) y = q.y - 24;
      placed.push({ x, y });
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    }
  };

  dispose() {
    cancelAnimationFrame(this.frame);
    removeEventListener("resize", this.resize);
    this.controls.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    this.holder.replaceChildren();
  }
}
