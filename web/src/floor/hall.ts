import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { addLights, build, type Building } from "./building";
import { crates, cratesWithout, type Piece, where } from "./crates";
import { bay, COLORS, machineZ, QUEUE, V } from "./layout";
import type { FloorData, Trouble } from "./types";

export type Spot = { at: THREE.Vector3; from: THREE.Vector3 };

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
  private readonly beams = new THREE.Group();
  private readonly tags = new Map<string, { el: HTMLElement; at: () => THREE.Vector3 | null }>();
  // Empty until load() has the data; the screen may already ask for things before that.
  private building: Building = { group: new THREE.Group(), machines: [], places: new Map(), shelves: [], signs: [] };
  private pieces: Piece[] = [];
  private shadows: Piece[] = [];
  private data!: FloorData;
  private t = 0;
  private clock = performance.now();
  private time = 0;
  private frame = 0;
  private sharp = 1.75;
  private slow = 0;
  private drawn = 0;
  private panels: { left: number; right: number; top: number; bottom: number }[] = [];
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
    this.scene.add(this.beams);

    const crate = new THREE.BoxGeometry(0.92, 0.62, 0.92);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.1 });
    this.crates = new THREE.InstancedMesh(crate, mat, 500);
    this.straps = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.95, 0.64, 0.12),
      new THREE.MeshStandardMaterial({ color: "#1d2520", roughness: 0.6 }),
      500,
    );
    this.ghosts = new THREE.InstancedMesh(
      crate,
      new THREE.MeshBasicMaterial({
        color: COLORS.ghost,
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      200,
    );
    this.missing = new THREE.InstancedMesh(
      crate,
      new THREE.MeshBasicMaterial({ color: "#69c4ff", wireframe: true, transparent: true, opacity: 0.7 }),
      100,
    );
    for (const mesh of [this.crates, this.straps, this.ghosts, this.missing]) {
      mesh.frustumCulled = false;
      mesh.castShadow = mesh === this.crates;
      this.scene.add(mesh);
    }
    this.crates.receiveShadow = true;
    // Raw parts on the racks: six short bars stand for one lot.
    const bar = new THREE.CylinderGeometry(0.13, 0.13, 1.25, 14);
    bar.rotateZ(Math.PI / 2);
    this.stock = new THREE.InstancedMesh(
      bar,
      new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.85 }),
      600,
    );
    this.stock.frustumCulled = false;
    this.stock.castShadow = true;
    this.scene.add(this.stock);
    const points = new THREE.BufferGeometry();
    points.setAttribute("position", new THREE.BufferAttribute(new Float32Array(180 * 3).fill(-99), 3));
    this.sparks = new THREE.Points(
      points,
      new THREE.PointsMaterial({
        color: "#ffc36b",
        size: 0.055,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
      }),
    );
    this.sparks.frustumCulled = false;
    for (let i = 0; i < 180; i++) this.sparkData.push({ life: 0, v: V(0, 0, 0) });
    this.scene.add(this.sparks);
    addLights(this.scene);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    Object.assign(this.controls, {
      enableDamping: true,
      dampingFactor: 0.06,
      minDistance: 5,
      maxDistance: 62,
      maxPolarAngle: 1.45,
      enablePan: true,
      zoomSpeed: 0.6,
    });
    this.controls.addEventListener("start", () => {
      this.flight = null;
      this.onFree();
    });
    this.composer = new EffectComposer(
      this.renderer,
      new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }),
    );
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.42, 0.55, 0.95);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.renderer.domElement.addEventListener("click", this.pick);
    addEventListener("resize", this.resize);
    this.resize();
    this.frame = requestAnimationFrame(this.loop);
  }

  // ---- the records

  load(data: FloorData) {
    this.data = data;
    this.tags.clear();
    this.labels.replaceChildren();
    this.building.group.removeFromParent();
    this.building = build(data);
    this.scene.add(this.building.group);
    for (const { key, text, at, machine } of this.building.signs) {
      if (machine === undefined) this.label(key, text, "place", () => at.clone());
      else
        this.label(
          key,
          text,
          "machine",
          () => at.clone(),
          () => this.onMachine(machine),
        );
    }
    this.pieces = crates(data, this.building.places);
    this.highlight();
    this.compare(null);
    this.fly(this.wide(), 0);
  }

  setTime(t: number) {
    this.t = t;
  }

  /** Show, next to what happened, how the same crates would have moved without one problem. */
  compare(problem: Trouble | null) {
    this.shadows = problem ? cratesWithout(problem, this.pieces) : [];
  }

  highlight(batches: Iterable<string> = [], orders: Iterable<string> = [], open = -1, lot = "") {
    this.litLot = lot;
    [this.litBatches, this.litOrders] = [new Set(batches), new Set(orders)];
    this.dimmed = this.litBatches.size > 0 || this.litOrders.size > 0;
    this.open = open;
    for (const key of [...this.tags.keys()])
      if (key.startsWith("order:") || key.startsWith("batch:")) {
        this.tags.get(key)!.el.remove();
        this.tags.delete(key);
      }
    for (const id of this.litOrders)
      this.label(`order:${id}`, id, "order", () => this.find((p) => p.order?.id === id, 1.1));
    const shelf = this.building.shelves.find((s) => s.lot === lot);
    if (shelf)
      this.label(`batch:${lot}`, lot, "batch", () =>
        this.t >= shelf.from && this.t <= shelf.to ? shelf.at.clone().setY(shelf.at.y + 0.9) : null,
      );
    if (this.litBatches.size <= 4)
      for (const id of this.litBatches)
        this.label(`batch:${id}`, id, "batch", () => this.find((p) => p.batch.id === id && !p.nth, 0.9));
  }

  private find(test: (p: Piece) => boolean, up: number) {
    const at = V(0, 0, 0);
    let best: THREE.Vector3 | null = null;
    for (const p of this.pieces) {
      if (!test(p)) continue;
      const state = where(p, this.t, at);
      if (state && (up < 1 || state === "done")) best = at.clone().setY(at.y + up);
    }
    return best;
  }

  /** Draw glowing paths through a list of places. */
  connect(paths: string[][]) {
    this.beams.clear();
    for (const path of paths) {
      const points = path
        .map((k) => this.spot(k))
        .filter((p): p is THREE.Vector3 => !!p)
        .map((p) => p.clone().setY(3.1));
      if (points.length < 2) continue;
      const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points, false, "catmullrom", 0.25), 160, 0.05, 8);
      const mat = new THREE.ShaderMaterial({
        uniforms: { time: { value: 0 } },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader:
          "varying vec2 v; void main(){ v = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
        fragmentShader:
          "uniform float time; varying vec2 v; void main(){ float s = smoothstep(.55, 1., fract(v.x * 9. - time * .8)); gl_FragColor = vec4(vec3(1., .28, .12) * (0.5 + s * 2.6), .35 + s * .65); }",
      });
      this.beams.add(new THREE.Mesh(tube, mat));
    }
  }

  private spot(key: string): THREE.Vector3 | null {
    const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    if (kind === "order") return bay(this.pieces.find((p) => p.order?.id === id)?.bay ?? 0);
    if (kind === "lot" && this.building.shelves.some((s) => s.lot === id))
      return this.building.shelves.find((s) => s.lot === id)!.at;
    if (kind === "lot")
      return this.building.places.get(`supplier:${this.data.lots.find((l) => l.id === id)?.supplier}`) ?? null;
    if (kind === "batch") return this.find((p) => p.batch.id === id && !p.nth, 0) ?? this.building.places.get("hold")!;
    return this.building.places.get(key) ?? null;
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
    const away =
      {
        machine: V(4.4, 2.7, 7.4),
        lot: V(6.6, 3.0, 5.4),
        order: V(-6.5, 6, 8.5),
        batch: V(-5.5, 4.5, 7),
        hold: V(-8.5, 7, 9.5),
        check: V(-7, 5, 9),
      }[kind] ?? V(-8, 7, 10);
    if (kind === "machine") at.y = 1.75;
    return { at, from: at.clone().add(away.multiplyScalar(this.narrow() ? 1.7 : 1.15)) };
  }

  fly(to: Spot, seconds = 2.2) {
    if (!seconds || this.calm) {
      this.camera.position.copy(to.from);
      this.controls.target.copy(to.at);
      this.flight = null;
      return;
    }
    this.flight = {
      from: { at: this.controls.target.clone(), from: this.camera.position.clone() },
      to,
      begin: performance.now(),
      length: seconds * 1000,
    };
  }

  private pick = (e: MouseEvent) => {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(
      new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1),
      this.camera,
    );
    for (const m of this.building.machines)
      if (ray.intersectObject(m.group, true).length) return this.onMachine(m.group.userData.index);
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
      const lateLot =
        p.times.came > p.times.plan &&
        this.t > p.times.plan &&
        this.t < Math.min(p.times.came, p.times.start) &&
        !p.nth;
      if (lateLot && miss < 100) {
        this.m4.makeTranslation(
          QUEUE - 0.4,
          0.9 + 0.68 * (queued.get(p.batch.machine) ?? 0),
          machineZ(p.batch.machine, this.data.machines.length),
        );
        queued.set(p.batch.machine, (queued.get(p.batch.machine) ?? 0) + 1);
        this.missing.setMatrixAt(miss++, this.m4);
      }
      const state = where(p, this.t, this.at);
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
      this.color.set(
        state === "held" ? COLORS.bad : state === "waiting" ? COLORS.waiting : late ? COLORS.held : COLORS.ok,
      );
      if (lit) this.color.set(COLORS.lit).multiplyScalar(1.5 + Math.sin(this.time * 4) * 0.5);
      else if (this.dimmed) this.color.multiplyScalar(0.28);
      if (future) this.color.lerp(new THREE.Color("#9ab8c9"), 0.35);
      this.crates.setColorAt(n++, this.color);
    }
    let bars = 0;
    for (const s of this.building.shelves) {
      if (this.t < s.from || this.t > s.to || bars > 590) continue;
      const lit = this.litLot === s.lot;
      this.color
        .set(lit ? COLORS.lit : "#aeb9bd")
        .multiplyScalar(lit ? 1.6 + Math.sin(this.time * 4) * 0.6 : this.dimmed ? 0.35 : 1);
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
      const state = where(p, this.t, this.at);
      if (!state || g >= 200) continue;
      this.m4.makeScale(1.08, 1.08, 1.08).setPosition(this.at.x, this.at.y + 0.05, this.at.z);
      this.ghosts.setMatrixAt(g++, this.m4);
    }
    this.ghosts.count = g;
    for (const mesh of [this.crates, this.straps, this.missing, this.ghosts, this.stock])
      mesh.instanceMatrix.needsUpdate = true;
    for (const mesh of [this.crates, this.stock]) if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  private spray(dt: number, running: number[]) {
    const pos = this.sparks.geometry.attributes.position as THREE.BufferAttribute;
    this.sparkData.forEach((s, i) => {
      s.life -= dt;
      if (s.life <= 0 && running.length && Math.random() < 0.08) {
        const m = running[Math.floor(Math.random() * running.length)];
        pos.setXYZ(
          i,
          (Math.random() - 0.5) * 0.3 + (this.data.machines[m].kind % 3 ? 0 : 0.2),
          1.55,
          machineZ(m, this.data.machines.length) + 0.15,
        );
        s.v.set((Math.random() - 0.5) * 2.4, Math.random() * 2.6, Math.random() * 1.2);
        s.life = 0.35 + Math.random() * 0.4;
      } else if (s.life > 0) {
        s.v.y -= 9 * dt;
        pos.setXYZ(i, pos.getX(i) + s.v.x * dt, Math.max(0.7, pos.getY(i) + s.v.y * dt), pos.getZ(i) + s.v.z * dt);
      } else pos.setY(i, -99);
    });
    pos.needsUpdate = true;
  }

  private moveCamera(now: number) {
    if (this.flight) {
      const k = Math.min(1, (now - this.flight.begin) / this.flight.length);
      const e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
      this.controls.target.lerpVectors(this.flight.from.at, this.flight.to.at, e);
      this.camera.position.lerpVectors(this.flight.from.from, this.flight.to.from, e);
      this.camera.position.y += Math.sin(e * Math.PI) * 2;
      if (k >= 1) this.flight = null;
    }
    this.controls.update();
  }

  /** Returns the machines that are running. */
  private drawMachines(dt: number) {
    const running: number[] = [];
    this.building.machines.forEach((m, i) => {
      const state = this.stateAt(i, this.t);
      const v = this.shakeAt(i, this.t);
      m.group.visible = this.open < 0 || i <= this.open; // nothing between the camera and an open machine
      m.update(
        dt,
        this.time,
        state,
        v && this.data.machines[i].limit ? v / this.data.machines[i].limit! : 0.5,
        this.open === i ? 1 : 0,
      );
      if (state === "running") running.push(i);
      const tag = this.tags.get(`machine:${this.data.machines[i].id}`);
      if (tag)
        tag.el.dataset.state =
          state === "stopped"
            ? "stopped"
            : v && v > this.data.machines[i].limit! && state === "running"
              ? "over"
              : state;
    });
    return running;
  }

  /** The text panels over the hall. No name may show through them. */
  private findPanels() {
    const hall = this.holder.getBoundingClientRect();
    return [...this.holder.parentElement!.querySelectorAll(":scope > section")].map((panel) => {
      const { left, right, top, bottom } = panel.getBoundingClientRect();
      return { left: left - hall.left, right: right - hall.left, top: top - hall.top, bottom: bottom - hall.top };
    });
  }

  private placeLabels() {
    const [w, h] = [this.holder.clientWidth, this.holder.clientHeight];
    const placed: { x: number; y: number }[] = [];
    if (this.drawn++ % 20 === 0) this.panels = this.findPanels();
    for (const { el, at } of this.tags.values()) {
      const p = at()?.project(this.camera);
      const on = p && p.z < 1 && Math.abs(p.x) < 1.05 && Math.abs(p.y) < 1.05;
      el.style.visibility = on ? "visible" : "hidden";
      if (!on) continue;
      const x = ((p.x + 1) / 2) * w;
      let y = ((1 - p.y) / 2) * h;
      for (const q of placed) if (Math.abs(q.x - x) < 74 && Math.abs(q.y - y) < 22) y = q.y - 24;
      const half = el.offsetWidth / 2;
      if (this.panels.some((q) => x + half > q.left && x - half < q.right && y > q.top && y - 24 < q.bottom)) {
        el.style.visibility = "hidden";
        continue;
      }
      placed.push({ x, y });
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    }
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
    this.moveCamera(now);
    const running = this.drawMachines(dt);
    this.draw();
    this.spray(dt, this.calm ? [] : running);
    for (const b of this.beams.children)
      ((b as THREE.Mesh).material as THREE.ShaderMaterial).uniforms.time.value = this.time;
    this.composer.render(dt);
    this.placeLabels();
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
