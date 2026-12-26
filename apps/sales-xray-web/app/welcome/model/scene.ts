/**
 * The model world as one scene: a table, one light, one camera and one set of
 * finishes for every trade. It knows how the parts stand (`Standing`) and
 * nothing of screens, clocks or phones; `stage.ts` moves and draws it, and
 * the still pictures are taken from this same scene.
 */
import {
  AdditiveBlending,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  SRGBColorSpace,
  Scene,
  Shape,
  ShapeGeometry,
  Vector3,
  type Material,
  type Object3D,
} from "three";

import { EDGES, ROADS, buildPlants, paintGround } from "./grounds";
import { Kit, type Finish } from "./kit";
import {
  LETTER_SCALE,
  NAME_COLOUR,
  PRICE_COLOUR,
  drawLetters,
} from "./lettering";
import type { Standing } from "./moves";
import {
  PLOT,
  buildExtras,
  buildFlag,
  buildNameBoard,
  buildObject,
  buildOutline,
  buildPlate,
  buildStone,
} from "./objects";
import type { Theme, World } from "./trades";
import {
  CAMERA,
  NAME_BOARDS,
  PRICE_BOARD,
  ROAD,
  SHADOW,
  STONES,
  STONE_TOP,
  TABLE,
  eye,
  fovFor,
  type Board,
} from "./view";

/** A plane that cuts nothing until a new world sweeps in. */
const SWEEP = new Vector3(0.94, 0, -0.34).normalize();
const FAR = 9;

type Finishes = Record<Finish, Material>;

export function makeFinishes(cut: Plane, dark: boolean): Finishes {
  const common = {
    vertexColors: true,
    clippingPlanes: [cut],
    clipShadows: true,
  };
  return {
    matte: new MeshStandardMaterial({ ...common, roughness: 0.82 }),
    gloss: new MeshStandardMaterial({ ...common, roughness: 0.34 }),
    glass: new MeshStandardMaterial({
      ...common,
      roughness: 0.12,
      metalness: 0.25,
    }),
    glow: new MeshBasicMaterial(common),
    clear: new MeshStandardMaterial({
      ...common,
      transparent: true,
      opacity: dark ? 0.4 : 0.5,
      roughness: 0.08,
      depthWrite: false,
    }),
  };
}

function roundedTable(margin: number): Shape {
  const x = TABLE.width / 2 + margin;
  const y = TABLE.depth / 2 + margin;
  const r = TABLE.corner + margin;
  const shape = new Shape();
  shape.moveTo(-x + r, -y);
  shape.lineTo(x - r, -y);
  shape.absarc(x - r, -y + r, r, -Math.PI / 2, 0, false);
  shape.lineTo(x, y - r);
  shape.absarc(x - r, y - r, r, 0, Math.PI / 2, false);
  shape.lineTo(-x + r, y);
  shape.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI, false);
  shape.lineTo(-x, -y + r);
  shape.absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5, false);
  return shape;
}

function slab(margin: number, height: number, bevel: number, curve: number) {
  const geometry = new ExtrudeGeometry(roundedTable(margin - bevel), {
    depth: height - bevel * 2,
    bevelEnabled: true,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 3,
    curveSegments: curve,
  });
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, bevel, 0);
  return geometry;
}

function softSpot(colour: string, strength: number): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const c = canvas.getContext("2d");
  if (c) {
    const { r, g, b } = new Color(colour).convertLinearToSRGB();
    const rgb = [r, g, b].map((v) => Math.round(v * 255)).join(",");
    const spot = c.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      const fade = SHADOW.at(t);
      spot.addColorStop(t, `rgba(${rgb},${(fade * strength).toFixed(3)})`);
    }
    c.fillStyle = spot;
    c.fillRect(0, 0, 128, 128);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/** A board's words on their own thin sheet. */
class Words {
  readonly mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly canvas = document.createElement("canvas");
  private readonly texture: CanvasTexture;
  private shown: string | null = null;

  constructor(
    { width, height, at, turn, lean = 0 }: Board,
    private readonly colour: string,
    cut?: Plane,
  ) {
    this.canvas.width = Math.round(width * LETTER_SCALE);
    this.canvas.height = Math.round(height * LETTER_SCALE);
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = 4;
    this.mesh = new Mesh(
      new PlaneGeometry(width, height),
      new MeshBasicMaterial({
        map: this.texture,
        transparent: true,
        depthWrite: false,
        clippingPlanes: cut ? [cut] : [],
      }),
    );
    this.mesh.position.set(...at);
    this.mesh.rotation.set(-lean, turn, 0, "YXZ");
    this.mesh.translateZ(0.012);
    this.mesh.renderOrder = 2;
  }

  /** Answers true when the words changed. */
  write(text: string, font: string): boolean {
    const now = `${font}|${text}`;
    if (now === this.shown) return false;
    this.shown = now;
    drawLetters(this.canvas, text, font, this.colour);
    this.texture.needsUpdate = true;
    return true;
  }
}

/** The ground, the object and the visitors of one trade. */
class Land {
  readonly group = new Group();
  readonly cut = new Plane(SWEEP.clone().negate(), FAR);
  readonly object = new Group();
  readonly extras = new Group();
  readonly words: Words | null;
  readonly board = new Group();
  readonly finishes: Finishes;
  triangles = 0;

  constructor(
    readonly world: World | null,
    theme: Theme,
    detail: number,
  ) {
    this.finishes = makeFinishes(this.cut, theme === "dark");
    const curve = detail > 1 ? 24 : 7;
    const side = new Mesh(
      slab(0, TABLE.top, 0.05, curve),
      new MeshStandardMaterial({
        color: EDGES[world ?? "property"],
        roughness: 0.95,
        clippingPlanes: [this.cut],
      }),
    );
    const top = new ShapeGeometry(roundedTable(-0.04), curve);
    const at = top.getAttribute("position");
    const uv = top.getAttribute("uv");
    for (let i = 0; i < at.count; i++)
      uv.setXY(
        i,
        at.getX(i) / TABLE.width + 0.5,
        at.getY(i) / TABLE.depth + 0.5,
      );
    top.rotateX(-Math.PI / 2);
    const map = new CanvasTexture(paintGround(world, theme));
    map.colorSpace = SRGBColorSpace;
    map.anisotropy = 4;
    const ground = new Mesh(
      top,
      new MeshStandardMaterial({
        map,
        roughness: 0.9,
        clippingPlanes: [this.cut],
      }),
    );
    ground.position.y = TABLE.top + 0.004;
    this.group.add(side, ground);

    const pour = (build: (kit: Kit) => void, into: Group) => {
      const kit = new Kit(theme, detail);
      build(kit);
      for (const { finish, geometry } of kit.pour())
        into.add(new Mesh(geometry, this.finishes[finish]));
    };
    pour((kit) => buildPlants(kit, world), this.group);
    // The object and what comes later grow from the ground: their own zero is
    // the top of the table.
    for (const part of [this.object, this.extras]) {
      part.position.set(PLOT[0], TABLE.top, PLOT[2]);
      this.group.add(part);
    }
    const grown = (build: (kit: Kit) => void, into: Group) =>
      pour(
        (kit) =>
          kit.on({ at: [-PLOT[0], -TABLE.top, -PLOT[2]] }, () => build(kit)),
        into,
      );
    if (world) {
      grown((kit) => buildObject(kit, world), this.object);
      grown((kit) => buildNameBoard(kit, world), this.board);
      grown((kit) => buildExtras(kit, world), this.extras);
      const board = NAME_BOARDS[world];
      this.words = new Words(
        {
          ...board,
          at: [
            board.at[0] - PLOT[0],
            board.at[1] - TABLE.top,
            board.at[2] - PLOT[2],
          ],
        },
        NAME_COLOUR,
        this.cut,
      );
      this.board.add(this.words.mesh);
      this.object.add(this.board);
      if (theme === "dark") {
        // Light from the windows falls on the ground in front.
        const glow = new Mesh(
          new PlaneGeometry(6.4, 4.4),
          new MeshBasicMaterial({
            map: softSpot(world === "software" ? "#2bb9d9" : "#ff9d3c", 0.34),
            transparent: true,
            depthWrite: false,
            blending: AdditiveBlending,
            clippingPlanes: [this.cut],
          }),
        );
        glow.rotation.x = -Math.PI / 2;
        glow.position.set(0.3, 0.02, 1.5);
        this.object.add(glow);
      }
    } else this.words = null;
    castShadows(this.group);
  }

  /** 0: not there yet, 1: all of it. `leaving` cuts from the other side. */
  sweep(part: number, leaving: boolean): void {
    const line = -FAR * 0.62 + part * FAR * 1.24;
    if (leaving) this.cut.set(SWEEP, part >= 1 ? -FAR * 2 : -line);
    else this.cut.set(SWEEP.clone().negate(), part >= 1 ? FAR * 2 : line);
  }

  dispose(): void {
    disposeTree(this.group);
    Object.values(this.finishes).forEach((finish) => finish.dispose());
  }
}

function castShadows(root: Object3D): void {
  root.traverse((item) => {
    if (!(item instanceof Mesh)) return;
    const flat = item.material instanceof MeshBasicMaterial;
    const see = (item.material as Material).transparent;
    item.castShadow = !flat && !see;
    item.receiveShadow = !flat;
  });
}

function disposeTree(root: Object3D): void {
  root.traverse((item) => {
    if (!(item instanceof Mesh)) return;
    (item.geometry as BufferGeometry).dispose();
    const material = item.material as MeshStandardMaterial;
    material.map?.dispose();
    material.dispose();
  });
}

/** Comes up out of the ground, a touch narrow at first. */
const rise = (part: Object3D, stands: number) => {
  part.visible = stands > 0.002;
  const wide = 0.86 + 0.14 * stands;
  part.scale.set(wide, Math.max(0.001, stands), wide);
};

export class ModelScene {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(CAMERA.fov, 1, 1, 90);
  readonly light: DirectionalLight;
  private readonly fixed: Finishes;
  private land: Land;
  private old: Land | null = null;
  readonly outline = new Group();
  private readonly plate = new Group();
  private readonly stones: Group[] = [];
  private readonly road: Mesh<BufferGeometry, MeshStandardMaterial>;
  private readonly flag = new Group();
  private readonly price: Words;
  private readonly shadow: Mesh;
  private flagAt = 2;
  private font = "sans-serif";
  private name = "";
  /** How large the object stands; smaller beside something else of the page. */
  private share = 1;

  constructor(
    world: World | null,
    private readonly theme: Theme,
    private readonly detail = 1,
  ) {
    const dark = theme === "dark";
    const never = new Plane(SWEEP.clone(), FAR * 9);
    this.fixed = makeFinishes(never, dark);
    this.camera.position.set(...eye());
    this.camera.lookAt(new Vector3(...CAMERA.target));

    this.light = new DirectionalLight(
      dark ? "#d5e6ff" : "#fff0da",
      dark ? 2.5 : 3.3,
    );
    if (dark) this.light.position.set(11, 21, 15);
    else this.light.position.set(-13, 21, 13);
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(1024, 1024);
    Object.assign(this.light.shadow.camera, {
      left: -7,
      right: 7,
      top: 7,
      bottom: -7,
      near: 8,
      far: 46,
    });
    this.light.shadow.bias = -0.0006;
    this.light.shadow.normalBias = 0.03;
    this.light.shadow.radius = 4;
    this.scene.add(this.light, this.light.target);

    const tray = new Mesh(
      slab(0.17, 0.34, 0.09, detail > 1 ? 24 : 7),
      new MeshStandardMaterial({
        color: dark ? "#263a37" : "#fbf8f1",
        roughness: 0.4,
      }),
    );
    tray.receiveShadow = tray.castShadow = true;
    const under = (this.shadow = new Mesh(
      new PlaneGeometry(SHADOW.width, SHADOW.depth),
      new MeshBasicMaterial({
        map: softSpot("#000000", SHADOW.strength[theme]),
        transparent: true,
        depthWrite: false,
      }),
    ));
    under.rotation.x = -Math.PI / 2;
    under.position.set(SHADOW.middle, -0.03, 0);
    under.renderOrder = -1;
    this.scene.add(under, tray);

    this.pour(buildOutline, this.outline, [PLOT[0], TABLE.top, PLOT[2]]);
    this.pour(buildPlate, this.plate, [
      PRICE_BOARD.at[0],
      TABLE.top,
      PRICE_BOARD.at[2],
    ]);
    this.price = new Words(
      { ...PRICE_BOARD, at: [0, PRICE_BOARD.at[1] - TABLE.top, 0] },
      PRICE_COLOUR,
      never,
    );
    this.plate.add(this.price.mesh);
    this.pour(buildFlag, this.flag, null);
    // Thin cloth would lie in its own shadow.
    for (const cloth of this.flag.children) cloth.receiveShadow = false;
    STONES.forEach(([x, z]) => {
      const stone = new Group();
      this.pour(buildStone, stone, null);
      stone.position.set(x, TABLE.top, z);
      this.stones.push(stone);
    });
    this.road = new Mesh(
      roadGeometry(),
      new MeshStandardMaterial({
        color: ROADS[world ?? "property"],
        roughness: 0.95,
        clippingPlanes: [never],
      }),
    );
    this.road.receiveShadow = true;
    this.scene.add(this.road);
    this.land = new Land(world, theme, detail);
    this.scene.add(this.land.group);
    this.land.sweep(1, false);
    this.setFlag(this.flagAt);
  }

  /** Builds a part whose zero is `zero` (or already is), and puts it there. */
  private pour(
    build: (kit: Kit) => void,
    into: Group,
    zero: readonly [number, number, number] | null,
  ): void {
    const kit = new Kit(this.theme, this.detail);
    const [x, y, z] = zero ?? [0, 0, 0];
    kit.on({ at: [-x, -y, -z] }, () => build(kit));
    for (const { finish, geometry } of kit.pour())
      into.add(new Mesh(geometry, this.fixed[finish]));
    into.position.set(x, y, z);
    castShadows(into);
    this.scene.add(into);
  }

  get world(): World | null {
    return this.land.world;
  }

  /** Puts a new trade on the table. `sweep` then brings it in. */
  change(world: World | null): void {
    this.endSweep();
    this.old = this.land;
    this.road.material.color.set(ROADS[world ?? "property"]);
    this.land = new Land(world, this.theme, this.detail);
    this.scene.add(this.land.group);
    this.write({ name: this.name });
    this.sweep(0);
  }

  sweep(part: number): void {
    this.land.sweep(part, false);
    this.old?.sweep(part, true);
    if (part >= 1) this.endSweep();
  }

  private endSweep(): void {
    if (!this.old) return;
    this.scene.remove(this.old.group);
    this.old.dispose();
    this.old = null;
    this.land.sweep(1, false);
  }

  setFlag(stone: number): void {
    this.flagAt = Math.min(STONES.length - 1, Math.max(0, stone));
    const [x, z] = STONES[this.flagAt];
    this.flag.position.set(x, STONE_TOP, z);
  }

  setFont(font: string): void {
    this.font = font;
  }

  /** Words on the boards. Answers true when something has to be drawn. */
  write(words: { name?: string; price?: string }): boolean {
    let changed = false;
    if (words.price !== undefined)
      changed = this.price.write(words.price, this.font);
    if (words.name !== undefined) {
      this.name = words.name;
      this.land.board.visible = words.name.trim() !== "";
      changed =
        (this.land.words?.write(words.name, this.font) ?? false) || changed;
    }
    return changed;
  }

  /** For the stills: the boards stand, their words are laid over later, and
      the page draws the soft shadow itself (it would triple the picture). */
  emptyBoards(): void {
    this.shadow.visible = false;
    this.land.board.visible = true;
    if (this.land.words) this.land.words.mesh.visible = false;
    this.price.mesh.visible = false;
  }

  /** For the stills: one piece by itself, to be laid over any trade. */
  alone(part: "plate" | "flag"): void {
    for (const item of this.scene.children)
      if (item !== this.light && item !== this.light.target)
        item.visible = item === this[part];
  }

  /** The object makes room: smaller, and back on the table. Answers with it,
      for whoever has to know how high it still reaches. */
  stepBack(share: number, by: number): Object3D {
    const { object } = this.land;
    this.share = share;
    object.position.set(PLOT[0] - by, TABLE.top, PLOT[2] - by);
    return object;
  }

  stand(standing: Standing): void {
    rise(this.outline, standing.outline);
    rise(this.land.object, standing.object);
    this.land.object.scale.multiplyScalar(this.share);
    rise(this.land.extras, standing.extras);
    rise(this.plate, standing.plate);
    rise(this.flag, standing.flag);
    // The stones come one after the other, the road runs along with them.
    const last = this.stones.length - 1;
    this.stones.forEach((stone, i) => {
      const from = (i / last) * 0.62;
      const part = Math.min(1, Math.max(0, (standing.path - from) / 0.38));
      stone.visible = part > 0;
      stone.scale.setScalar(Math.max(0.001, part * (1.7 - 0.7 * part)));
    });
    this.road.visible = standing.path > 0;
    const count = this.road.geometry.index?.count ?? 0;
    this.road.geometry.setDrawRange(
      0,
      Math.round((count / 6) * standing.path) * 6,
    );
  }

  size(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    this.camera.fov = fovFor(width, height);
    this.camera.updateProjectionMatrix();
  }

  triangles(): number {
    let count = 0;
    this.scene.traverse((item) => {
      if (!(item instanceof Mesh)) return;
      const geometry = item.geometry as BufferGeometry;
      count +=
        (geometry.index?.count ?? geometry.getAttribute("position").count) / 3;
    });
    return count;
  }

  dispose(): void {
    this.endSweep();
    this.land.dispose();
    disposeTree(this.scene);
    Object.values(this.fixed).forEach((finish) => finish.dispose());
    this.light.dispose();
  }
}

/** The path from the table's edge over all stones to the door. */
function roadGeometry(): BufferGeometry {
  const points = ROAD;
  const steps = 14;
  const half = 0.3;
  const line: [number, number][] = [];
  // A smooth line through the stones (Catmull-Rom).
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, p1, p2, p3] = [i - 1, i, i + 1, i + 2].map(
      (at) => points[Math.min(points.length - 1, Math.max(0, at))],
    );
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const along = (axis: 0 | 1) =>
        0.5 *
        (2 * p1[axis] +
          (p2[axis] - p0[axis]) * t +
          (2 * p0[axis] - 5 * p1[axis] + 4 * p2[axis] - p3[axis]) * t * t +
          (3 * p1[axis] - p0[axis] - 3 * p2[axis] + p3[axis]) * t ** 3);
      line.push([along(0), along(1)]);
    }
  }
  const corners: number[] = [];
  const faces: number[] = [];
  line.forEach(([x, z], i) => {
    const [ax, az] = line[Math.max(0, i - 1)];
    const [bx, bz] = line[Math.min(line.length - 1, i + 1)];
    const long = Math.hypot(bx - ax, bz - az) || 1;
    const nx = (-(bz - az) / long) * half;
    const nz = ((bx - ax) / long) * half;
    corners.push(x + nx, 0, z + nz, x - nx, 0, z - nz);
    if (i < line.length - 1) {
      const a = i * 2;
      faces.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  });
  const geometry = new BufferGeometry();
  geometry.setIndex(faces);
  geometry.setAttribute("position", new Float32BufferAttribute(corners, 3));
  geometry.computeVertexNormals();
  geometry.translate(0, TABLE.top + 0.03, 0);
  return geometry;
}
