/**
 * The live reception desk in the company's own world. It stands in the same
 * scene as the set-up's model (welcome/model) and has its manners: it draws
 * only while something moves, rests out of sight, gives up by itself when the
 * phone turns out too slow, and frees everything when the screen is left.
 */
import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  Group,
  Mesh,
  MeshBasicMaterial,
  NormalBlending,
  PCFShadowMap,
  PlaneGeometry,
  PointLight,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type BufferGeometry,
  type Material,
} from "three";

import { FIRST_DRAW_MS, FrameWatch } from "../../welcome/model/fallback";
import { INK, Kit } from "../../welcome/model/kit";
import { drawLetters, NAME_COLOUR } from "../../welcome/model/lettering";
import { ease, standingAt } from "../../welcome/model/moves";
import { makeFinishes, ModelScene } from "../../welcome/model/scene";
import { dress, LOOK } from "../../welcome/model/stage";
import type { Theme, World } from "../../welcome/model/trades";
import type { Point } from "../../welcome/model/view";
import {
  CELL,
  CUSTOMER,
  DESK,
  LAMP,
  LAMP_SIZE,
  cellAt,
  cellIn,
  customerIn,
  extentOf,
  frameFor,
  standsBack,
  type Extent,
  type Framing,
  type DeskShown,
  type Look,
} from "./desk-view";

/** The strokes of an icon as the page draws them, each with its measures. */
export type Strokes = readonly Readonly<{
  tag: string;
  of: Readonly<Record<string, string>>;
}>[];

export type DeskOptions = Readonly<{
  box: HTMLElement;
  world: World | null;
  theme: Theme;
  font: string;
  name: string;
  icons: readonly Strokes[];
  shown: DeskShown;
  /** The screen was left while the scene was being built. */
  gone: () => boolean;
  /** The first picture stands: the flat desk may go. */
  onReady: () => void;
  /** Too slow, or the graphics chip gave up: the flat desk for good. */
  onGiveUp: () => void;
}>;
export type LiveDesk = Readonly<{
  show: (shown: DeskShown) => void;
  /** Where a place stands in the box once the camera rests. */
  cell: (index: number) => { x: number; y: number; width: number };
  customer: () => { x: number; y: number };
  stop: () => void;
}>;

type CellState = "empty" | "here" | "lit";
type Cell = {
  mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  halo: Glow;
  faces: Partial<Record<CellState, CanvasTexture>>;
  state: CellState;
};
type Glow = Mesh<PlaneGeometry, MeshBasicMaterial>;
type Tween = { from: number; to: number; at: number; takes: number };

const COMPILE_WAIT_MS = 4_000;
const { width: W, height: H, depth: D } = DESK;
const PAPERS = [
  "#fffaf0",
  "#ff7450",
  "#ffd27a",
  "#8ed8cb",
  "#fffaf0",
  "#7d6bf0",
  "#fffaf0",
  "#4f9be8",
  "#ffb23e",
];
const PEOPLE: readonly (readonly [string, number, number])[] = [
  ["#ffffff", ...CUSTOMER],
  [INK.amber, 1.05, 1.95],
  [INK.coral, 2.3, 1.65],
  [INK.sky, 2.95, 2.45],
  [INK.violet, -1.55, 2.15],
];

function texture(canvas: HTMLCanvasElement): CanvasTexture {
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}

function drawing(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return { canvas, pen: canvas.getContext("2d") };
}

/** An icon in the middle of the pen's canvas. */
function drawIcon(
  pen: CanvasRenderingContext2D,
  strokes: Strokes,
  size: number,
  colour: string,
  thick: number,
) {
  const { width, height } = pen.canvas;
  pen.save();
  pen.translate((width - size) / 2, (height - size) / 2);
  pen.scale(size / 24, size / 24);
  pen.strokeStyle = colour;
  pen.lineWidth = thick;
  pen.lineCap = pen.lineJoin = "round";
  for (const { tag, of } of strokes) {
    const n = (key: string) => Number(of[key] ?? 0);
    const line = tag === "path" ? new Path2D(of.d) : new Path2D();
    if (tag === "circle") line.arc(n("cx"), n("cy"), n("r"), 0, 7);
    else if (tag === "rect")
      line.roundRect(n("x"), n("y"), n("width"), n("height"), n("rx"));
    else if (tag === "line") {
      line.moveTo(n("x1"), n("y1"));
      line.lineTo(n("x2"), n("y2"));
    }
    pen.stroke(line);
  }
  pen.restore();
}

/** One place's face: lit paper, or the drawn room of what is still missing. */
function face(strokes: Strokes, state: CellState, dark: boolean) {
  const { canvas, pen } = drawing(326, 182);
  if (!pen) return texture(canvas);
  const { width: w, height: h } = canvas;
  const round = (inset: number, r: number) => {
    pen.beginPath();
    pen.roundRect(inset, inset, w - inset * 2, h - inset * 2, r);
  };
  round(4, 28);
  if (state === "lit") {
    const light = pen.createRadialGradient(
      w / 2,
      h * 0.42,
      6,
      w / 2,
      h / 2,
      w * 0.6,
    );
    light.addColorStop(0, "#fffbee");
    light.addColorStop(0.5, "#ffe9b4");
    light.addColorStop(1, "#ffc35a");
    pen.fillStyle = light;
    pen.fill();
    drawIcon(pen, strokes, 108, "#4a2c05", 2.3);
  } else {
    pen.fillStyle = dark ? "#04211f" : "#075e56";
    pen.fill();
    if (state === "here") {
      pen.lineWidth = 10;
      pen.strokeStyle = "#ffcf6b";
      round(9, 24);
      pen.stroke();
      drawIcon(pen, strokes, 98, "#ffcf6b", 2.2);
    } else drawIcon(pen, strokes, 94, dark ? "#2b8d80" : "#7fd6c9", 2);
  }
  return texture(canvas);
}

function softSpot(colour: string): CanvasTexture {
  const { canvas, pen } = drawing(128, 128);
  if (pen) {
    const { r, g, b } = new Color(colour).convertLinearToSRGB();
    const rgb = [r, g, b].map((v) => Math.round(v * 255)).join();
    const light = pen.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (let i = 0; i <= 8; i++)
      light.addColorStop(
        i / 8,
        `rgba(${rgb},${((1 - i / 8) ** 2).toFixed(3)})`,
      );
    pen.fillStyle = light;
    pen.fillRect(0, 0, 128, 128);
  }
  return texture(canvas);
}

const person = (kit: Kit, colour: string) =>
  kit.on({ size: 1.75 }, () => {
    kit.lathe(
      "gloss",
      colour,
      [
        [0, 0],
        [0.13, 0],
        [0.14, 0.04],
        [0.085, 0.2],
        [0.075, 0.36],
        [0.12, 0.46],
        [0.09, 0.53],
        [0, 0.56],
      ],
      {},
      16,
    );
    kit.ball("gloss", colour, 0.115, [0, 0.64, 0], 12);
  });

function buildDesk(k: Kit, dark: boolean) {
  k.box("matte", "#10201f", [W - 0.3, 0.14, D - 0.2], [0, 0.07, 0], 0.03);
  k.box(
    "gloss",
    dark ? "#0b7a6e" : "#0f9484",
    [W, H - 0.1, D],
    [0, H / 2 + 0.07, 0],
    0.16,
  );
  k.box(
    "gloss",
    "#fbf3e2",
    [W + 0.34, 0.17, D + 0.42],
    [0, H + 0.12, 0.02],
    0.08,
  );
  k.box(
    "gloss",
    INK.amber,
    [W + 0.02, 0.035, D + 0.03],
    [0, H - 0.02, 0],
    0.01,
  );
  // The lamp's foot and stem.
  const [lampX, , lampZ] = LAMP;
  k.rod("gloss", INK.amber, 0.3, 0.07, [lampX, H + 0.24, lampZ], {
    top: 0.26,
    sides: 20,
  });
  k.rod("gloss", INK.amber, 0.045, 0.62, [lampX, H + 0.56, lampZ], {
    sides: 10,
  });
  // The bell.
  k.rod("matte", INK.night, 0.33, 0.07, [2.55, H + 0.24, 0.12], { sides: 20 });
  k.lathe(
    "gloss",
    "#ffc24d",
    [
      [0.3, 0],
      [0.3, 0.04],
      [0.27, 0.15],
      [0.17, 0.25],
      [0.04, 0.29],
      [0, 0.29],
    ],
    { at: [2.55, H + 0.28, 0.12] },
    18,
  );
  k.ball("gloss", "#fff1cf", 0.06, [2.55, H + 0.6, 0.12], 10);
  // The tray for the things to send.
  k.box("gloss", INK.night, [1.5, 0.06, 0.95], [0.95, H + 0.23, -0.02], 0.03);
  for (const side of [-1, 1])
    k.box(
      "gloss",
      INK.night,
      [0.05, 0.16, 0.95],
      [0.95 + side * 0.74, H + 0.28, -0.02],
      0.02,
    );
  k.box("gloss", INK.night, [1.5, 0.16, 0.05], [0.95, H + 0.28, -0.48], 0.02);
}

export function* pointsOf(object: Group, all = false): Generator<Point> {
  object.updateWorldMatrix(true, true);
  const at = new Vector3();
  for (const item of allMeshes(object)) {
    // Words and light lie on it; they reach no higher.
    if (!all && item.material instanceof MeshBasicMaterial) continue;
    const place = item.geometry.getAttribute("position");
    for (let i = 0; i < place.count; i++) {
      at.fromBufferAttribute(place, i).applyMatrix4(item.matrixWorld);
      yield [at.x, at.y, at.z];
    }
  }
}

function allMeshes(root: Group): Mesh<BufferGeometry, Material>[] {
  const found: Mesh<BufferGeometry, Material>[] = [];
  root.traverse((item) => {
    if (item instanceof Mesh) found.push(item);
  });
  return found;
}

const GHOST = { empty: 0, here: 0, lit: 1 } as const;

/** Everything that stands on the table, and how it looks at a moment. */
class DeskScene {
  readonly model: ModelScene;
  readonly extent: Extent;
  private readonly dark: boolean;
  private readonly desk = new Group();
  private readonly finishes;
  private readonly cells: Cell[];
  private readonly people: Group[] = [];
  private readonly asks: Group[] = [];
  private readonly papers: Group[] = [];
  private readonly floor: Glow;
  private readonly lampGlow: Glow;
  private readonly lampCore: Glow;
  private readonly lamp = new PointLight("#ff9a4a", 0, 12, 1.4);
  private readonly bulb = new MeshBasicMaterial();
  private readonly tweens = new Map<string, Tween>();
  private framing: Framing = { scale: 1, x: 0, y: 0 };
  private before: Framing | null = null;
  private look: Look;
  private width = 1;
  private height = 1;

  constructor(private readonly options: DeskOptions) {
    const { world, theme, name, font, icons, shown } = options;
    const dark = (this.dark = theme === "dark");
    this.look = shown.look;
    this.model = new ModelScene(world, theme);
    // The name stands on the desk.
    this.model.write({ name: "", price: "" });
    const { share, by } = standsBack(world);
    const object = this.model.stepBack(share, by) as Group;
    this.model.stand(standingAt(world ? "chosen" : "nothing", false));
    this.extent = extentOf(
      world ? pointsOf(object) : pointsOf(this.model.outline, true),
    );

    this.finishes = makeFinishes(LOOK.nothingCut, dark);
    this.desk.position.set(...DESK.at);
    this.desk.rotation.y = DESK.turn;
    this.model.scene.add(this.desk);
    this.pour((kit) => buildDesk(kit, dark), this.desk);

    const sign = drawing(1180, 100).canvas;
    drawLetters(sign, name, font, NAME_COLOUR);
    const words = this.sheet(5.9, 0.5, texture(sign));
    words.position.set(0, 2.11, D / 2 + 0.012);
    this.desk.add(words);

    PAPERS.forEach((colour, i) => {
      const paper = new Group();
      this.pour(
        (kit) =>
          kit.box("gloss", colour, [1.22, 0.045, 0.78], [0, 0, 0], 0.015, [
            0,
            ((i % 3) - 1) * 0.07,
            0,
          ]),
        paper,
      );
      paper.position.set(0.95, H + 0.29 + i * 0.05, 0);
      this.papers.push(paper);
      this.desk.add(paper);
    });

    const ball = new Group();
    this.pour(
      (kit) => kit.ball("glow", "#ffffff", LAMP_SIZE, [0, 0, 0], 18),
      ball,
    );
    for (const mesh of allMeshes(ball)) mesh.material = this.bulb;
    ball.position.set(...LAMP);
    this.desk.add(ball);
    this.lampGlow = this.soft(3.4, 3.4, dark ? "#ff8f2a" : "#ffc45a");
    this.lampGlow.position.set(LAMP[0], LAMP[1], LAMP[2] - 0.37);
    this.lampCore = this.soft(1.7, 1.7, dark ? "#ffb347" : "#ff9d2e");
    this.lampCore.position.set(LAMP[0], LAMP[1], LAMP[2] + 0.41);
    this.floor = this.soft(9.6, 5.4, dark ? "#ff7d1c" : "#ffb74a");
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.set(0, 0.025, 1.5);
    this.lamp.position.set(0, 1.5, 2.1);
    this.desk.add(this.lampGlow, this.lampCore, this.floor, this.lamp);

    this.cells = icons.map((strokes, i) => {
      const faces = { empty: face(strokes, "empty", dark) };
      const mesh = this.sheet(CELL.width, CELL.height, faces.empty);
      mesh.position.set(...cellAt(i));
      const halo = this.soft(CELL.width * 1.9, CELL.height * 2.4, "#ff8a2a");
      halo.position.set(...cellAt(i));
      halo.position.z += 0.018;
      this.desk.add(mesh, halo);
      return { mesh, halo, faces, state: "empty" as const };
    });

    for (const [colour, x, z] of PEOPLE) {
      const one = new Group();
      this.pour((kit) => person(kit, colour), one);
      one.position.set(x, 0, z);
      this.people.push(one);
      this.desk.add(one);
    }
    // New questions stand on the counter until somebody answers them.
    for (let i = 0; i < 2; i++) {
      const card = new Group();
      this.pour(
        (kit) =>
          kit.box("glow", "#ffeec4", [0.88, 0.68, 0.07], [0, 0.34, 0], 0.03),
        card,
      );
      const { canvas, pen } = drawing(224, 172);
      if (pen) {
        pen.fillStyle = "#b4530a";
        pen.font = `800 152px ${font}`;
        pen.textAlign = "center";
        pen.textBaseline = "middle";
        pen.fillText("?", 112, 94);
      }
      const mark = this.sheet(0.88, 0.68, texture(canvas));
      mark.position.set(0, 0.34, 0.04);
      card.add(mark);
      card.position.set(-1.36 + i * 0.96, H + 0.2, 0.3);
      card.rotation.x = -0.1;
      this.asks.push(card);
      this.desk.add(card);
    }
    this.show(shown, 0, true);
  }

  private pour(build: (kit: Kit) => void, into: Group) {
    const kit = new Kit(this.options.theme, 1);
    build(kit);
    for (const { finish, geometry } of kit.pour()) {
      const material = this.finishes[finish];
      const mesh = new Mesh(geometry, material);
      const flat = finish === "glow";
      mesh.castShadow = !flat && !material.transparent;
      mesh.receiveShadow = !flat;
      into.add(mesh);
    }
  }

  private sheet(width: number, height: number, map: CanvasTexture) {
    return new Mesh(
      new PlaneGeometry(width, height),
      new MeshBasicMaterial({ map, transparent: true, toneMapped: false }),
    );
  }

  private soft(width: number, height: number, colour: string): Glow {
    const glow = this.sheet(width, height, softSpot(colour));
    Object.assign(glow.material, {
      depthWrite: false,
      opacity: 0,
      blending: this.dark ? AdditiveBlending : NormalBlending,
    });
    return glow;
  }

  private go(key: string, to: number, now: number, takes: number, wait = 0) {
    const had = this.tweens.get(key);
    if (had?.to === to) return;
    this.tweens.set(key, {
      from: had && takes ? this.value(key, now) : takes ? 0 : to,
      to,
      at: now + wait,
      takes,
    });
  }

  private value(key: string, now: number): number {
    const tween = this.tweens.get(key);
    if (!tween) return 0;
    const { from, to, at, takes } = tween;
    if (!takes) return to;
    return from + (to - from) * (now <= at ? 0 : ease((now - at) / takes));
  }

  moving(now: number): boolean {
    for (const { at, takes } of this.tweens.values())
      if (now < at + takes) return true;
    return false;
  }

  /** Tells the newest answers; `atOnce`: they stand there from the start. */
  show(shown: DeskShown, now: number, atOnce = false) {
    const ms = (takes: number) => (atOnce ? 0 : takes);
    this.cells.forEach((cell, i) => {
      const state: CellState = shown.lit[i]
        ? "lit"
        : shown.here === i
          ? "here"
          : "empty";
      this.go(`cell${i}`, GHOST[state], now, ms(420));
      if (state === cell.state) return;
      cell.state = state;
      cell.faces[state] ??= face(this.options.icons[i], state, this.dark);
      cell.mesh.material.map = cell.faces[state] ?? null;
    });
    const part =
      shown.lit.filter(Boolean).length / Math.max(1, shown.lit.length);
    this.go("light", shown.lamp ? part : part * 0.7, now, ms(700));
    this.go("lamp", shown.lamp ? 1 : 0, now, ms(500));
    this.people.forEach((_, i) =>
      this.go(`man${i}`, i < shown.people ? 1 : 0, now, ms(420), i * 70),
    );
    this.asks.forEach((_, i) =>
      this.go(`ask${i}`, i < shown.asks ? 1 : 0, now, ms(420), i * 90),
    );
    this.papers.forEach((_, i) =>
      this.go(`paper${i}`, i < shown.papers ? 1 : 0, now, ms(340), i * 40),
    );
    if (shown.look !== this.look) {
      this.before = this.frameAt(now);
      this.look = shown.look;
      this.framing = this.target();
      this.tweens.set("look", { from: 0, to: 1, at: now, takes: ms(620) });
    }
  }

  private target(): Framing {
    return frameFor(this.extent, this.width, this.height, this.look);
  }

  private frameAt(now: number): Framing {
    const to = this.framing;
    const from = this.before;
    if (!from) return to;
    const part = this.value("look", now);
    const mix = (key: keyof Framing) =>
      from[key] + (to[key] - from[key]) * part;
    return { scale: mix("scale"), x: mix("x"), y: mix("y") };
  }

  size(width: number, height: number) {
    this.width = width || 1;
    this.height = height || 1;
    this.before = null;
    this.framing = this.target();
  }

  get rest(): Framing {
    return this.framing;
  }

  /** Puts everything as it is at this moment. */
  stand(now: number) {
    const { dark, width, height } = this;
    const { camera } = this.model;
    const { scale, x, y } = this.frameAt(now);
    camera.aspect = width / height;
    camera.fov = (Math.atan(height / 2 / scale) * 360) / Math.PI;
    camera.setViewOffset(
      width,
      height,
      width / 2 - x,
      height / 2 - y,
      width,
      height,
    );
    const light = this.value("light", now);
    const lamp = this.value("lamp", now);
    this.cells.forEach((cell, i) => {
      const part = this.value(`cell${i}`, now);
      cell.mesh.scale.setScalar(
        cell.state === "lit" ? 1 + Math.sin(part * Math.PI) * 0.16 : 1,
      );
      cell.halo.material.opacity = part * (dark ? 0.2 : 0.16);
    });
    this.floor.material.opacity = light * (dark ? 0.62 : 0.5);
    this.lampGlow.material.opacity = lamp * (dark ? 0.6 : 0.7);
    this.lampCore.material.opacity = lamp * (dark ? 0.5 : 0.42);
    this.lamp.intensity = light * (dark ? 15 : 8);
    this.bulb.color
      .set(dark ? "#33413e" : "#b9c4c0")
      .lerp(new Color(dark ? "#ffe3a0" : "#ffe9a8"), lamp);
    const rise = (part: Group, stands: number) => {
      part.visible = stands > 0.01;
      const wide = 0.8 + 0.2 * stands;
      part.scale.set(wide, Math.max(0.001, stands), wide);
    };
    this.people.forEach((one, i) => rise(one, this.value(`man${i}`, now)));
    this.asks.forEach((one, i) => rise(one, this.value(`ask${i}`, now)));
    this.papers.forEach((one, i) => {
      const part = this.value(`paper${i}`, now);
      one.visible = part > 0.01;
      one.position.y = H + 0.29 + i * 0.05 + (1 - part) * 0.9;
    });
  }

  dispose() {
    for (const { faces } of this.cells)
      Object.values(faces).forEach((map) => map.dispose());
    this.bulb.dispose();
    // The desk is part of the model's scene and goes with it.
    this.model.dispose();
    Object.values(this.finishes).forEach((finish) => finish.dispose());
    this.lamp.dispose();
  }
}

/** Builds the desk and answers once its first picture stands, or null when
 *  the phone gave up or the screen was left. */
export async function startDesk(
  options: DeskOptions,
): Promise<LiveDesk | null> {
  const { box, theme, gone, onReady, onGiveUp } = options;
  let busy = -performance.now();
  const renderer = new WebGLRenderer({ alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.localClippingEnabled = true;
  const desk = new DeskScene(options);
  const { scene, camera } = desk.model;
  const undress = dress(renderer, scene, theme);
  const canvas = renderer.domElement;
  box.appendChild(canvas);

  const watch = new FrameWatch();
  let frame = 0;
  let inView = true;
  let stale = true;
  let over = false;

  const giveUp = () => {
    if (over) return;
    stop();
    onGiveUp();
  };
  const render = (now: number) => {
    desk.stand(now);
    renderer.shadowMap.needsUpdate = true;
    renderer.render(scene, camera);
    stale = false;
  };
  const draw = () => {
    frame = 0;
    if (over || !inView || document.hidden) return;
    const now = performance.now();
    const moving = desk.moving(now);
    if (moving && watch.frame(now)) return giveUp();
    render(now);
    if (moving) frame = requestAnimationFrame(draw);
  };
  const wake = () => {
    stale = true;
    if (!frame && inView && !document.hidden && !over)
      frame = requestAnimationFrame(draw);
  };
  const fit = () => {
    const { clientWidth: width, clientHeight: height } = box;
    if (!width || !height) return;
    renderer.setSize(width, height);
    desk.size(width, height);
    // The canvas is empty after a new size: drawn before the page is.
    if (!over && inView && !document.hidden) render(performance.now());
    wake();
  };
  const sized = new ResizeObserver(fit);
  const inSight = new IntersectionObserver(([entry]) => {
    inView = entry?.isIntersecting ?? true;
    if (inView && stale) wake();
  });
  const onVisible = () => {
    if (!document.hidden && stale) wake();
  };
  const onLost = (event: Event) => {
    event.preventDefault();
    giveUp();
  };
  function stop(): void {
    if (over) return;
    over = true;
    if (frame) cancelAnimationFrame(frame);
    sized.disconnect();
    inSight.disconnect();
    document.removeEventListener("visibilitychange", onVisible);
    canvas.removeEventListener("webglcontextlost", onLost);
    desk.dispose();
    undress();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }

  renderer.setSize(box.clientWidth || 1, box.clientHeight || 1);
  desk.size(box.clientWidth, box.clientHeight);
  desk.stand(performance.now());
  busy += performance.now();
  await Promise.race([
    renderer.compileAsync(scene, camera),
    new Promise((resolve) => setTimeout(resolve, COMPILE_WAIT_MS)),
  ]);
  if (gone()) {
    stop();
    return null;
  }
  busy -= performance.now();
  render(performance.now());
  renderer.getContext().finish();
  busy += performance.now();
  if (busy > FIRST_DRAW_MS) {
    giveUp();
    return null;
  }
  canvas.addEventListener("webglcontextlost", onLost);
  document.addEventListener("visibilitychange", onVisible);
  sized.observe(box);
  inSight.observe(box);
  onReady();
  return {
    show(shown) {
      if (over) return;
      watch.begin();
      desk.show(shown, performance.now());
      wake();
    },
    cell: (index) => cellIn(desk.rest, index),
    customer: () => customerIn(desk.rest),
    stop,
  };
}
