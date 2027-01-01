/**
 * The board in 3D: a thick disc of dark glass with the light of the company in
 * its middle, and a pillar of lit glass for everybody who sells the same. Built
 * on Home's one stage (dashboard/hero-stage.ts), which draws only while
 * something moves and hands back to the flat drawing on a weak phone.
 */
import {
  CanvasTexture,
  CircleGeometry,
  Color,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  LatheGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  Shape,
  TorusGeometry,
  Vector2,
} from "three";

import type { HeroBuild } from "../dashboard/hero-types";
import { cameraFor, DISC, HALF, type Board, type Stand } from "./board-look";

const ENTER_MS = 860;
const THICK = 0.95;

/** Light that is strongest where it comes from and gone at the rim. */
function haze(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const g = canvas.getContext("2d");
  if (g) {
    const light = g.createRadialGradient(128, 128, 4, 128, 128, 126);
    for (const [at, strength] of [
      [0, 0.95],
      [0.22, 0.5],
      [0.55, 0.16],
      [1, 0],
    ])
      light.addColorStop(at, `rgb(255 255 255 / ${strength})`);
    g.fillStyle = light;
    g.fillRect(0, 0, 256, 256);
  }
  return new CanvasTexture(canvas);
}

/** The light inside a pillar: bright at the top, a little again at the foot. */
function inner(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 128;
  const g = canvas.getContext("2d");
  if (g) {
    const light = g.createLinearGradient(0, 0, 0, 128);
    for (const [at, value] of [
      [0, 255],
      [0.3, 150],
      [0.78, 48],
      [1, 118],
    ])
      light.addColorStop(at, `rgb(${value} ${value} ${value})`);
    g.fillStyle = light;
    g.fillRect(0, 0, 4, 128);
  }
  return new CanvasTexture(canvas);
}

/** The pillar's light on the dark glass at its foot. */
function mirrored(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 128;
  const g = canvas.getContext("2d");
  if (g) {
    const light = g.createLinearGradient(0, 128, 0, 0);
    light.addColorStop(0, "rgb(255 255 255 / 0.9)");
    light.addColorStop(0.45, "rgb(255 255 255 / 0.24)");
    light.addColorStop(1, "rgb(255 255 255 / 0)");
    g.fillStyle = light;
    g.fillRect(0, 0, 4, 128);
  }
  return new CanvasTexture(canvas);
}

function pillar(tall: number): ExtrudeGeometry {
  const [half, round, edge] = [HALF - 0.12, 0.4, 0.12];
  const cut = new Shape();
  cut.moveTo(-half + round, -half);
  cut.lineTo(half - round, -half);
  cut.quadraticCurveTo(half, -half, half, -half + round);
  cut.lineTo(half, half - round);
  cut.quadraticCurveTo(half, half, half - round, half);
  cut.lineTo(-half + round, half);
  cut.quadraticCurveTo(-half, half, -half, half - round);
  cut.lineTo(-half, -half + round);
  cut.quadraticCurveTo(-half, -half, -half + round, -half);
  const shape = new ExtrudeGeometry(cut, {
    depth: Math.max(0.05, tall - 2 * edge),
    bevelEnabled: true,
    bevelSize: edge,
    bevelThickness: edge,
    bevelSegments: 4,
    curveSegments: 8,
  });
  shape.rotateX(-Math.PI / 2);
  shape.translate(0, edge, 0);
  const { position, uv } = shape.attributes;
  for (let n = 0; n < position.count; n += 1)
    uv.setXY(n, 0.5, Math.min(1, Math.max(0, position.getY(n) / tall)));
  return shape;
}

export type BoardScene = Readonly<{
  build: HeroBuild;
  /** Turns the disc, in radians. */
  turn: (angle: number) => void;
}>;

export function sceneOf(board: Board, chosen: () => string | null): BoardScene {
  let turnTo: (angle: number) => void = () => {};
  let angle = 0;
  const build: HeroBuild = (stage, _data, theme) => {
    const dark = theme === "dark";
    const { scene, camera, colour } = stage;
    const tones: Record<Stand["kind"], Color> = {
      you: colour("--lx-glow"),
      less: colour("--lx-focus-on-film"),
      more: colour("--xr-blue-mark"),
      same: colour("--lx-glow"),
      none: colour("--lx-muted"),
    };
    const table = new Group();
    scene.add(table);
    const things: { dispose: () => void }[] = [];
    const keep = <T extends { dispose: () => void }>(thing: T): T => {
      things.push(thing);
      return thing;
    };

    // The disc: one turned piece with a round edge.
    const rim: Vector2[] = [new Vector2(0, -THICK)];
    const bend = 0.42;
    for (let n = 0; n <= 10; n += 1) {
      const a = -Math.PI / 2 + (n / 10) * Math.PI;
      rim.push(
        new Vector2(
          DISC - bend + bend * Math.cos(a),
          -THICK / 2 + (THICK / 2) * Math.sin(a),
        ),
      );
    }
    rim.push(new Vector2(0, 0));
    const disc = new Mesh(
      keep(new LatheGeometry(rim, 128)),
      keep(
        new MeshPhysicalMaterial({
          color: dark ? 0x0a100e : 0xf3f8f6,
          roughness: dark ? 0.2 : 0.34,
          metalness: dark ? 0.35 : 0,
          clearcoat: dark ? 1 : 0.6,
          clearcoatRoughness: 0.08,
          envMapIntensity: dark ? 0.75 : 0.8,
        }),
      ),
    );
    disc.receiveShadow = true;
    table.add(disc);
    const soft = keep(haze());
    const light = new Mesh(
      keep(new CircleGeometry(DISC - 0.5, 96)),
      keep(
        new MeshBasicMaterial({
          color: dark ? colour("--lx-glow") : colour("--lx-teal-2"),
          map: soft,
          transparent: true,
          opacity: dark ? 0.46 : 0.3,
          depthWrite: false,
        }),
      ),
    );
    light.rotation.x = -Math.PI / 2;
    light.position.y = 0.012;
    table.add(light);
    for (const { radius } of board.rings) {
      const ring = new Mesh(
        keep(new TorusGeometry(radius, 0.028, 8, 128)),
        keep(
          new MeshBasicMaterial({
            color: dark ? colour("--lx-glow") : colour("--lx-teal"),
            transparent: true,
            opacity: dark ? 0.34 : 0.3,
          }),
        ),
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.02;
      table.add(ring);
    }

    const within = keep(inner());
    const below = keep(mirrored());
    const pillars = board.stands.map((stand) => {
      const tone = tones[stand.kind];
      const flat = stand.kind === "none";
      const material = keep(
        new MeshPhysicalMaterial({
          color: tone.clone().multiplyScalar(dark ? 0.2 : flat ? 0.75 : 0.62),
          roughness: 0.16,
          metalness: dark ? 0.2 : 0,
          clearcoat: 1,
          clearcoatRoughness: 0.04,
          envMapIntensity: dark ? 1.1 : 0.45,
          emissive: tone,
          emissiveMap: within,
          // Drawn after its own light on the floor, which lies under all.
          transparent: true,
        }),
      );
      const body = new Mesh(keep(pillar(stand.tall)), material);
      body.castShadow = body.receiveShadow = true;
      body.renderOrder = 2;
      const shine = new Mesh(
        body.geometry,
        keep(
          new MeshBasicMaterial({
            color: tone,
            map: below,
            transparent: true,
            opacity: dark ? 0.42 : 0.2,
            depthTest: false,
            depthWrite: false,
          }),
        ),
      );
      shine.renderOrder = 1;
      shine.scale.y = -Math.min(0.5, 1.5 / stand.tall);
      const halo = new Mesh(
        light.geometry,
        keep(
          new MeshBasicMaterial({
            color: tone,
            map: soft,
            transparent: true,
            depthWrite: false,
          }),
        ),
      );
      halo.rotation.x = -Math.PI / 2;
      halo.position.y = 0.03;
      halo.scale.setScalar(0.27);
      const spot = new Group();
      spot.position.set(stand.x, 0, stand.z);
      spot.add(body, halo, ...(flat ? [] : [shine]));
      table.add(spot);
      return { stand, body, material, halo };
    });

    const lamp = new DirectionalLight(0xffffff, dark ? 1.9 : 1.5);
    lamp.position.set(-9, 17, 8);
    lamp.castShadow = true;
    lamp.shadow.mapSize.set(1024, 1024);
    lamp.shadow.bias = -0.0015;
    lamp.shadow.radius = 5;
    Object.assign(lamp.shadow.camera, {
      left: -13,
      right: 13,
      top: 13,
      bottom: -13,
      near: 1,
      far: 40,
    });
    scene.add(lamp);

    const lit = () => {
      const id = chosen();
      for (const { stand, material, halo } of pillars) {
        const here = stand.id === id;
        const mine = stand.kind === "you";
        const flat = stand.kind === "none";
        material.emissiveIntensity =
          (dark ? 0.72 : 0.5) * (here ? 1.7 : mine ? 1.15 : flat ? 0.35 : 0.8);
        halo.material.opacity = here ? 0.95 : mine ? 0.5 : flat ? 0.1 : 0.26;
      }
    };
    const aim = () => {
      const { view, y, z, lookY } = cameraFor(stage.width, stage.height);
      camera.fov = view;
      camera.position.set(0, y, z);
      camera.lookAt(0, lookY, 0);
      camera.updateProjectionMatrix();
    };
    turnTo = (to) => {
      angle = to;
      table.rotation.y = to;
      stage.draw();
    };
    table.rotation.y = angle;
    aim();
    lit();

    return {
      resize() {
        aim();
        stage.draw();
      },
      show() {
        // They rise one after another, the nearest first.
        const wait = 0.5 / Math.max(1, pillars.length);
        stage.run(ENTER_MS, (part) => {
          pillars.forEach(({ body }, at) => {
            const own = Math.min(1, Math.max(0, (part - at * wait) / 0.5));
            body.scale.y = Math.max(0.02, 1 - (1 - own) ** 4);
          });
        });
      },
      still: () => pillars.forEach(({ body }) => body.scale.setY(1)),
      told() {
        lit();
        stage.draw();
      },
      dispose() {
        turnTo = () => {};
        things.forEach((thing) => thing.dispose());
        lamp.dispose();
      },
    };
  };
  return { build, turn: (to) => turnTo(to) };
}
