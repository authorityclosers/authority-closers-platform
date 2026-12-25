/**
 * The month's stairs in 3D: solid green steps for the money that came, bright
 * glass for what can still come, orange glass for what is slipping away, clear
 * glass where nobody can carry the day yet. Where each stands is
 * hero-month-math.ts's.
 */
import {
  BoxGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshPhysicalMaterial,
  PointLight,
  type BufferGeometry,
  type Material,
  type Texture,
} from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

import {
  GROUND,
  heightOf,
  stairsOf,
  stepAt,
  viewOf,
  type StepKind,
} from "./hero-month-math";
import type { HeroBuild } from "./hero-types";

const SWEEP_MS = 850;

export const build: HeroBuild = (stage, data, theme) => {
  const dark = theme === "dark";
  const { scene, camera, wide } = stage;
  const kept: (BufferGeometry | Material | Texture)[] = [];
  const keep = <T extends BufferGeometry | Material | Texture>(item: T): T => {
    kept.push(item);
    return item;
  };
  const stairs = data.month ? stairsOf(data.month, data.money) : null;
  if (!stairs) return { resize() {}, show() {}, still() {}, dispose() {} };
  const count = stairs.steps.length;
  let view = viewOf(count, stage.width, stage.height, wide, stairs.past);
  const { pitch } = view;
  const at = (index: number) => stepAt(index, count, view);

  // Light gathers under each tread and drains away towards the ground.
  const ramp = (stops: readonly (readonly [number, number])[]) => {
    const canvas = document.createElement("canvas");
    canvas.width = 4;
    canvas.height = 256;
    const paint = canvas.getContext("2d");
    if (paint) {
      const fill = paint.createLinearGradient(0, 0, 0, 256);
      for (const [at, light] of stops)
        fill.addColorStop(at, `rgb(${light},${light},${light})`);
      paint.fillStyle = fill;
      paint.fillRect(0, 0, 4, 256);
    }
    return keep(new CanvasTexture(canvas));
  };
  const glow = ramp([
    [0, 255],
    [0.05, 190],
    [0.3, 92],
    [0.7, 26],
    [1, 6],
  ]);
  const fade = ramp([
    [0, 255],
    [0.25, 215],
    [0.7, 120],
    [1, 40],
  ]);
  const even = ramp([
    [0, 190],
    [1, 120],
  ]);

  /** Each step's own light, for the sweep that runs up them once. */
  const lights: {
    material: MeshPhysicalMaterial;
    index: number;
    rest: number;
  }[] = [];
  const lit = (material: MeshPhysicalMaterial, index: number) => {
    keep(material);
    lights.push({ material, index, rest: material.emissiveIntensity });
    return material;
  };
  const TINT: Record<Exclude<StepKind, "won">, Color> = {
    coming: new Color(dark ? 0x2ff0a8 : 0x05b97b),
    slipping: new Color(dark ? 0xff8412 : 0xff8000),
    open: new Color(dark ? 0x9fc4ba : 0xa9bab6),
  };
  const GLASS: Record<Exclude<StepKind, "won">, readonly [number, number]> = {
    // Light from inside, and how much is seen through it.
    coming: dark ? [0.8, 0.62] : [0.42, 0.82],
    slipping: dark ? [1, 0.74] : [0.5, 0.92],
    open: dark ? [0.1, 0.3] : [0.1, 0.34],
  };
  const EDGE: Record<Exclude<StepKind, "won">, readonly [number, number]> = {
    coming: dark ? [0xc9ffe9, 0.9] : [0x067a55, 0.45],
    slipping: dark ? [0xffe2bd, 0.95] : [0xa84f00, 0.5],
    open: dark ? [0xffffff, 0.42] : [0x54655f, 0.4],
  };
  const edges = Object.fromEntries(
    (["coming", "slipping", "open"] as const).map((kind) => [
      kind,
      keep(
        new LineBasicMaterial({
          color: EDGE[kind][0],
          transparent: true,
          opacity: EDGE[kind][1],
        }),
      ),
    ]),
  ) as Record<Exclude<StepKind, "won">, LineBasicMaterial>;

  const round = (dark ? 0.93 : 0.992) * pitch;
  const { depth } = view;
  stairs.steps.forEach((step, index) => {
    let from = GROUND;
    // Nearer today, brighter.
    const near = stairs.past
      ? 0.25 + 0.75 * Math.pow(Math.min(1, (index + 1) / stairs.past), 2.4)
      : 1;
    step.parts.forEach(({ kind, to }, part) => {
      const top = heightOf(to, stairs, view) + 0.12;
      const low = from;
      from = top;
      const height = Math.max(0.06, top - low);
      const shape = keep(
        new RoundedBoxGeometry(
          round,
          height,
          depth,
          4,
          Math.min(0.07, height / 2.2),
        ),
      );
      if (kind === "won") {
        const body = new Mesh(
          shape,
          lit(
            new MeshPhysicalMaterial({
              color: dark ? 0x03261b : 0x034a34,
              metalness: dark ? 0.55 : 0.2,
              roughness: 0.16,
              clearcoat: 1,
              clearcoatRoughness: 0.05,
              envMapIntensity: dark ? 1.5 : 0.4,
              emissive: dark ? 0x0bbf83 : 0x0fae79,
              emissiveMap: glow,
              emissiveIntensity: dark ? 0.16 + near * 0.5 : 0.1 + near * 0.34,
            }),
            index,
          ),
        );
        body.position.set(at(index), low + height / 2, 0);
        body.castShadow = true;
        body.receiveShadow = true;
        const tread = new Mesh(
          keep(new RoundedBoxGeometry(round, 0.12, depth, 3, 0.05)),
          lit(
            new MeshPhysicalMaterial({
              color: dark ? 0x0a5c43 : 0x046b46,
              roughness: 0.22,
              clearcoat: dark ? 1 : 0.5,
              clearcoatRoughness: 0.06,
              envMapIntensity: dark ? 1 : 0.22,
              emissive: dark ? 0x12c98b : 0x0aa36c,
              emissiveIntensity: dark ? 0.1 + 0.34 * near : 0.1 + 0.16 * near,
            }),
            index,
          ),
        );
        tread.position.set(at(index), top - 0.03, 0);
        tread.receiveShadow = true;
        scene.add(body, tread);
        return;
      }
      const cut = part > 0;
      const [light, through] = GLASS[kind];
      const pane = new Mesh(
        shape,
        lit(
          new MeshPhysicalMaterial({
            color: TINT[kind].clone().multiplyScalar(dark ? 0.2 : 0.62),
            roughness: 0.06,
            metalness: 0,
            transparent: true,
            opacity: cut && kind === "open" ? through * 0.8 : through,
            alphaMap: cut ? null : fade,
            clearcoat: 1,
            clearcoatRoughness: 0.03,
            envMapIntensity: dark ? 1.3 : 0.22,
            emissive: TINT[kind],
            emissiveMap: cut ? even : glow,
            emissiveIntensity: light,
          }),
          index,
        ),
      );
      pane.position.set(at(index), low + height / 2, 0);
      const box = new BoxGeometry(
        0.9 * pitch,
        Math.max(0.03, height - 0.03),
        depth - 0.03,
      );
      const line = new LineSegments(keep(new EdgesGeometry(box)), edges[kind]);
      box.dispose();
      line.position.copy(pane.position);
      scene.add(pane, line);
    });
  });

  const sun = new DirectionalLight(0xffffff, dark ? 1.5 : 1.35);
  sun.position.set(at(stairs.past) - 9, 17, 11);
  sun.target.position.set(at(stairs.past), 2, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, {
    left: -22,
    right: 22,
    top: 16,
    bottom: -14,
    far: 60,
  });
  sun.shadow.radius = 7;
  sun.shadow.intensity = dark ? 0.7 : 0.28;
  scene.add(sun, sun.target);
  if (dark && count - stairs.past > 2) {
    const top = data.month ? heightOf(data.month.won, stairs, view) : 0;
    const green = new PointLight(0x5dffc0, 40, 14);
    green.position.set(at(stairs.past + 1), top + 3, 4.6);
    scene.add(green);
    if (stairs.firstSlipping !== null) {
      const warm = new PointLight(0xffa24a, 50, 12);
      warm.position.set(
        at((stairs.firstSlipping + count) / 2),
        view.up + 2,
        4.6,
      );
      scene.add(warm);
    }
  }

  const look = () => {
    camera.fov = view.fov;
    camera.position.set(...view.eye);
    camera.lookAt(...view.to);
    camera.updateProjectionMatrix();
  };
  look();
  const still = () => {
    for (const { material, rest } of lights) material.emissiveIntensity = rest;
    stage.draw();
  };
  return {
    resize(width, height) {
      view = viewOf(count, width, height, wide, stairs.past);
      look();
    },
    show() {
      // One light runs up the stairs. Nothing moves: the flat drawing under it
      // stands in the same place.
      stage.run(SWEEP_MS, (part) => {
        const front = part * (count + 8) - 4;
        const fades = 1 - part * part;
        for (const { material, index, rest } of lights) {
          const away = (index - front) / 2.6;
          material.emissiveIntensity =
            rest * (1 + 1.5 * Math.exp(-away * away) * fades);
        }
        if (part >= 1) still();
      });
    },
    still,
    dispose() {
      sun.shadow.map?.dispose();
      sun.dispose();
      for (const item of kept) item.dispose();
    },
  };
};
