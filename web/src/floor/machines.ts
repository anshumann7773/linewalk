import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

const paint = new THREE.MeshPhysicalMaterial({
  color: "#4f6b4c",
  roughness: 0.42,
  metalness: 0.15,
  clearcoat: 0.5,
  clearcoatRoughness: 0.35,
});
const base = new THREE.MeshStandardMaterial({ color: "#26302a", roughness: 0.7, metalness: 0.3 });
const pale = new THREE.MeshPhysicalMaterial({ color: "#9ba89a", roughness: 0.45, metalness: 0.1, clearcoat: 0.3 });
const steel = new THREE.MeshStandardMaterial({ color: "#c5ccd0", roughness: 0.22, metalness: 1 });
const dark = new THREE.MeshStandardMaterial({ color: "#3b4347", roughness: 0.35, metalness: 0.9 });
const brass = new THREE.MeshStandardMaterial({ color: "#c08a3e", roughness: 0.3, metalness: 1 });
const glass = new THREE.MeshPhysicalMaterial({
  color: "#a9c4b4",
  roughness: 0.05,
  transparent: true,
  opacity: 0.22,
  depthWrite: false,
});

function box(w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, z = 0, r = 0.06) {
  const mesh = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2.01, h / 2.01, d / 2.01)), mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}
function rod(
  r1: number,
  r2: number,
  h: number,
  mat: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
  axis: "x" | "y" | "z" = "y",
  sides = 36,
) {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, h, sides), mat);
  if (axis === "x") mesh.rotation.z = Math.PI / 2;
  if (axis === "z") mesh.rotation.x = Math.PI / 2;
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  return mesh;
}

/** One machine tool. The housing can slide apart to show the spindle and its bearing. */
export class MachineModel {
  readonly group = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly shell: { part: THREE.Object3D; home: THREE.Vector3; away: THREE.Vector3 }[] = [];
  private readonly spin: THREE.Object3D[] = [];
  private readonly tool = new THREE.Group();
  private readonly lamps: THREE.MeshStandardMaterial[] = [];
  private readonly bearing = new THREE.MeshStandardMaterial({
    color: "#d5a64c",
    roughness: 0.3,
    metalness: 0.9,
    emissive: "#ff3414",
    emissiveIntensity: 0,
  });
  private readonly screen = new THREE.MeshStandardMaterial({
    color: "#0c1510",
    emissive: "#8fe3b0",
    emissiveIntensity: 0.7,
    roughness: 0.3,
  });
  private readonly inside = new THREE.PointLight("#ffe2b0", 0, 5, 1.6);
  private open = 0;
  private turned = 0;

  constructor(readonly kind: number) {
    this.group.add(this.body);
    [this.lathe, this.mill, this.drill][kind % 3].call(this);
    this.body.add(this.inside);
    this.group.add(box(3.7, 0.24, 2.7, base, 0, 0.12, 0, 0.04));
    this.andon();
  }

  private slide(part: THREE.Object3D, x: number, y: number, z: number) {
    this.shell.push({ part, home: part.position.clone(), away: part.position.clone().add(new THREE.Vector3(x, y, z)) });
    this.body.add(part);
  }

  private panel(x: number, y: number, z: number) {
    const arm = new THREE.Group();
    arm.add(box(0.1, 0.1, 0.5, dark, 0, 0.1, -0.25), box(0.62, 0.8, 0.12, pale, 0, 0, 0));
    arm.add(box(0.48, 0.34, 0.02, this.screen, 0, 0.16, 0.065, 0.01));
    for (let i = 0; i < 8; i++)
      arm.add(
        rod(
          0.028,
          0.028,
          0.03,
          i === 7 ? brass : dark,
          -0.18 + (i % 4) * 0.12,
          -0.14 - Math.floor(i / 4) * 0.12,
          0.07,
          "z",
          12,
        ),
      );
    arm.position.set(x, y, z);
    this.slide(arm, 0.5, 0, 0.7);
  }

  private lathe() {
    const bed = box(3.2, 0.7, 1.5, base, 0, 0.6, 0);
    this.body.add(bed, box(3.0, 0.08, 0.1, steel, 0, 1.0, 0.3), box(3.0, 0.08, 0.1, steel, 0, 1.0, -0.3));
    // Headstock with two bearings, chuck and jaws.
    const head = box(0.75, 0.95, 1.05, pale, -1.15, 1.45, 0);
    this.slide(head, 0, 1.55, -0.5);
    const shaft = new THREE.Group();
    shaft.add(rod(0.16, 0.16, 1.5, steel, 0, 0, 0, "x"));
    for (const x of [-0.42, 0.22]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.09, 14, 40), this.bearing);
      ring.rotation.y = Math.PI / 2;
      ring.position.x = x;
      shaft.add(ring);
      for (let i = 0; i < 9; i++) {
        const ball = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), steel);
        ball.position.set(x, Math.cos((i / 9) * 6.283) * 0.2, Math.sin((i / 9) * 6.283) * 0.2);
        shaft.add(ball);
      }
    }
    shaft.add(rod(0.42, 0.42, 0.3, dark, 0.72, 0, 0, "x"));
    for (let i = 0; i < 3; i++) {
      const jaw = box(0.24, 0.24, 0.14, steel, 0.95, Math.cos(i * 2.094) * 0.26, Math.sin(i * 2.094) * 0.26, 0.02);
      jaw.rotation.x = i * 2.094;
      shaft.add(jaw);
    }
    shaft.add(rod(0.17, 0.2, 1.0, brass, 1.4, 0, 0, "x"));
    shaft.position.set(-1.15, 1.45, 0);
    this.spin.push(shaft);
    this.body.add(shaft);
    this.tool.add(
      box(0.55, 0.3, 0.7, dark, 0, -0.32, 0.55),
      rod(0.27, 0.27, 0.22, steel, 0, 0, 0.62, "x", 8),
      box(0.06, 0.06, 0.34, brass, 0, 0, 0.32, 0.01),
    );
    this.tool.position.set(0.6, 1.45, 0);
    this.body.add(this.tool, rod(0.05, 0.05, 2.6, steel, 0.2, 1.1, 0.62, "x", 12));
    // Housing
    this.slide(box(3.5, 1.9, 0.12, paint, 0, 1.4, -0.95), 0, 0, -1.3);
    this.slide(box(3.5, 0.14, 1.95, paint, 0, 2.38, 0), 0, 1.7, -0.6);
    this.slide(box(0.14, 1.9, 1.9, paint, -1.7, 1.4, 0), -1.3, 0, 0);
    this.slide(box(0.14, 1.9, 1.9, paint, 1.7, 1.4, 0), 1.3, 0, 0);
    this.slide(box(3.4, 0.62, 0.14, paint, 0, 0.72, 0.93), 0, -0.1, 1.2);
    this.slide(box(2.2, 1.3, 0.05, glass, 0.35, 1.7, 0.93), 2.3, 0, 0.9);
    this.slide(box(1.05, 1.3, 0.12, paint, -1.2, 1.7, 0.93), -1.6, 0, 0.9);
    this.panel(1.25, 1.65, 1.2);
    this.inside.position.set(0.4, 2.1, 0.2);
  }

  private mill() {
    this.body.add(box(2.6, 0.6, 1.7, base, 0, 0.55, 0), box(0.9, 2.5, 0.8, pale, 0, 2.0, -0.75));
    const table = new THREE.Group();
    table.add(box(2.0, 0.16, 0.8, steel, 0, 0, 0, 0.02), box(0.6, 0.42, 0.5, brass, 0, 0.28, 0, 0.03));
    for (let i = -2; i <= 2; i++) table.add(box(1.96, 0.03, 0.04, dark, 0, 0.09, i * 0.15, 0.005));
    table.position.set(0, 1.05, 0.15);
    this.tool.add(table);
    this.body.add(this.tool);
    const spindle = new THREE.Group();
    spindle.add(
      rod(0.12, 0.12, 1.4, steel, 0, 0.2, 0),
      rod(0.2, 0.12, 0.3, dark, 0, -0.62, 0),
      rod(0.07, 0.07, 0.4, steel, 0, -0.92, 0, "y", 5),
    );
    for (const y of [-0.2, 0.45]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.085, 14, 40), this.bearing);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = y;
      spindle.add(ring);
    }
    spindle.position.set(0, 2.75, 0.15);
    this.spin.push(spindle);
    this.body.add(spindle);
    this.slide(box(0.85, 1.25, 0.8, pale, 0, 2.95, 0.12), 0, 1.35, 0);
    this.slide(box(3.1, 2.7, 0.12, paint, 0, 1.75, -1.2), 0, 0, -1.2);
    this.slide(box(0.14, 2.7, 2.3, paint, -1.5, 1.75, -0.05), -1.4, 0, 0);
    this.slide(box(0.14, 2.7, 2.3, paint, 1.5, 1.75, -0.05), 1.4, 0, 0);
    this.slide(box(3.0, 0.7, 0.12, paint, 0, 0.75, 1.1), 0, 0, 1.2);
    this.slide(box(1.4, 1.95, 0.05, glass, -0.72, 2.1, 1.1), -1.9, 0, 0.9);
    this.slide(box(1.4, 1.95, 0.05, glass, 0.72, 2.1, 1.1), 1.9, 0, 0.9);
    this.panel(1.72, 1.7, 1.25);
    this.inside.position.set(0, 2.2, 0.7);
  }

  private drill() {
    this.body.add(
      box(2.8, 0.5, 1.9, base, 0, 0.5, 0),
      box(0.55, 3.3, 0.55, paint, -1.05, 2.3, -0.35),
      box(0.55, 3.3, 0.55, paint, 1.05, 2.3, -0.35),
    );
    this.body.add(
      rod(0.06, 0.06, 2.9, steel, -0.6, 2.3, -0.2),
      rod(0.06, 0.06, 2.9, steel, 0.6, 2.3, -0.2),
      box(1.1, 0.7, 0.9, brass, 0, 1.1, 0.1, 0.05),
    );
    const spindle = new THREE.Group();
    spindle.add(
      rod(0.13, 0.13, 0.9, steel, 0, 0.55, 0),
      rod(0.055, 0.055, 1.5, steel, 0, -0.55, 0, "y", 6),
      rod(0.17, 0.1, 0.28, dark, 0, 0.05, 0),
    );
    for (const y of [0.35, 0.8]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.085, 14, 40), this.bearing);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = y;
      spindle.add(ring);
    }
    this.spin.push(spindle);
    this.tool.add(spindle, box(1.5, 0.22, 0.3, pale, 0, 0.6, -0.28));
    this.tool.position.set(0, 2.7, 0.1);
    this.body.add(this.tool);
    this.slide(box(2.75, 0.75, 1.15, paint, 0, 4.0, -0.2, 0.1), 0, 1.3, 0);
    this.slide(box(0.95, 0.9, 0.7, pale, 0, 3.35, 0.12, 0.08), 0, 0, 1.7);
    this.slide(box(1.6, 1.8, 0.05, glass, 0, 1.75, 0.95), 0, 0, 1.5);
    this.panel(1.62, 1.7, 0.95);
    this.inside.position.set(0, 2.2, 0.9);
  }

  private andon() {
    const mast = new THREE.Group();
    const top = [2.45, 3.12, 4.38][this.kind % 3];
    mast.add(rod(0.035, 0.035, 0.5, steel, 0, 0.2, 0));
    ["#ff2a12", "#ffb514", "#3dff8c"].forEach((color, i) => {
      const mat = new THREE.MeshStandardMaterial({
        color: "#1c211e",
        emissive: color,
        emissiveIntensity: 0,
        roughness: 0.3,
      });
      this.lamps.push(mat);
      mast.add(rod(0.13, 0.13, 0.2, mat, 0, 0.98 - i * 0.22, 0));
    });
    mast.position.set(-1.2, top, -0.5);
    this.group.add(mast);
  }

  /** `state`: running, idle or stopped. `shake` is vibration divided by the manual's limit. */
  update(dt: number, time: number, state: "running" | "idle" | "stopped", shake: number, open: number) {
    this.open += (open - this.open) * Math.min(1, dt * 3.2);
    const ease = this.open * this.open * (3 - 2 * this.open);
    for (const s of this.shell) s.part.position.lerpVectors(s.home, s.away, ease);
    const run = state === "running";
    this.turned += dt * (run ? 9 : 0);
    for (const s of this.spin) {
      if (this.kind % 3 === 0) s.rotation.x = this.turned;
      else s.rotation.y = this.turned;
    }
    const pass = run ? Math.sin(time * 0.9) : 0;
    if (this.kind % 3 === 0) this.tool.position.x = 0.65 + pass * 0.35;
    else if (this.kind % 3 === 1) this.tool.position.x = pass * 0.45;
    else this.tool.position.y = 2.75 + pass * 0.35;
    const over = Math.max(0, shake - 1);
    // Small in reality, enlarged here so that people can see it.
    const jolt = run ? 0.004 * shake + over * 0.13 : 0;
    this.body.position.set(
      Math.sin(time * 71) * jolt,
      Math.abs(Math.sin(time * 83)) * jolt * 0.6,
      Math.cos(time * 67) * jolt,
    );
    this.bearing.emissiveIntensity = run ? over * 9 : 0;
    this.inside.intensity = run ? 5 : 0.7;
    const on = [
      state === "stopped" ? 3.2 + Math.sin(time * 6) * 2 : 0,
      state === "idle" ? 1.6 : over > 0.02 && run ? 3 : 0,
      run && over <= 0.02 ? 2.6 : 0,
    ];
    this.lamps.forEach((lamp, i) => (lamp.emissiveIntensity = on[i]));
    this.screen.emissive.set(state === "stopped" ? "#ff5a3c" : over > 0.02 && run ? "#ffc14d" : "#8fe3b0");
  }
}
