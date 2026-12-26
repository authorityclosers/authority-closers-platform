/**
 * The team's picture in 3D: people as upright glass plates on three glass
 * steps. Plates and camera glide to each new state; it draws only while
 * something moves and then stands still. A phone that turns out too slow, or
 * loses its graphics chip, goes back to the flat picture. Fetched after the
 * words and buttons stand (people-picture.tsx); nothing else here loads it.
 */
import {
  AdditiveBlending,
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  LineBasicMaterial,
  LineLoop,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  NeutralToneMapping,
  NormalBlending,
  PCFShadowMap,
  PMREMGenerator,
  PerspectiveCamera,
  PlaneGeometry,
  SRGBColorSpace,
  Scene,
  Shape,
  Vector3,
  WebGLRenderer,
  type Material,
  type Object3D,
  type Texture,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

import { FrameWatch } from "../../welcome/model/fallback";
import { initialsOf } from "../family";
import {
  DEEP,
  RISE,
  WIDE,
  fovFor,
  type Camera,
  type Plate,
  type Shot,
} from "./shots";
import { firstOf } from "./people";

type Theme = "dark" | "light";
type Move = Pick<Required<Plate>, "x" | "y" | "z" | "s">;

export type PeopleStage = {
  show: (shot: Shot) => void;
  /** Turns the ground a little under a finger; 0 brings it back. */
  turn: (angle: number) => void;
  stop: () => void;
};

const MOVE_MS = 460;
const ease = (part: number) => 1 - (1 - Math.min(1, Math.max(0, part))) ** 4;

/** Every geometry, material and texture under `item` leaves the chip. */
function free(item: Object3D) {
  item.traverse((part) => {
    const { geometry, material } = part as Partial<Mesh>;
    geometry?.dispose();
    for (const one of [material].flat() as (Material | undefined)[]) {
      if (!one) continue;
      for (const value of Object.values(one))
        if ((value as Texture | null)?.isTexture) (value as Texture).dispose();
      one.dispose();
    }
  });
}

/** A studio of soft lamps: what the glass mirrors. */
function studio(renderer: WebGLRenderer, dark: boolean): Texture {
  const room = new Scene();
  room.background = new Color(dark ? 0x020504 : 0xc4e4d8);
  const lamp = (
    width: number,
    height: number,
    at: [number, number, number],
    strength: number,
    colour = 0xffffff,
  ) => {
    const mesh = new Mesh(
      new PlaneGeometry(width, height),
      new MeshBasicMaterial({
        color: new Color(colour).multiplyScalar(strength),
        side: DoubleSide,
      }),
    );
    mesh.position.set(...at);
    mesh.lookAt(0, 0, 0);
    room.add(mesh);
  };
  if (dark) {
    lamp(14, 3, [-3, 9, 4], 7);
    lamp(2, 12, [-11, 3, 3], 5, 0xcffff0);
    lamp(1.2, 10, [10, 4, 6], 6);
    lamp(10, 1, [2, -5, 8], 1.2, 0x9fffd9);
    lamp(5, 5, [6, 6, -9], 3, 0xbfe9ff);
  } else {
    lamp(16, 6, [-3, 10, 4], 3.4);
    lamp(3, 12, [-11, 3, 3], 0.7, 0x9fe8cc);
    lamp(2, 10, [10, 4, 6], 4);
    lamp(6, 3, [0, 2, 11], 0.35, 0x20302b);
    lamp(3, 8, [9, 1, -6], 0.2, 0x0c1a16);
  }
  const maker = new PMREMGenerator(renderer);
  const { texture } = maker.fromScene(room, 0.03);
  maker.dispose();
  free(room);
  return texture;
}

function outline(width: number, height: number, corner: number): Shape {
  const shape = new Shape();
  const left = -width / 2;
  const right = width / 2;
  shape.moveTo(left + corner, 0);
  shape.lineTo(right - corner, 0);
  shape.absarc(right - corner, corner, corner, -Math.PI / 2, 0, false);
  shape.lineTo(right, height - corner);
  shape.absarc(right - corner, height - corner, corner, 0, Math.PI / 2, false);
  shape.lineTo(left + corner, height);
  shape.absarc(
    left + corner,
    height - corner,
    corner,
    Math.PI / 2,
    Math.PI,
    false,
  );
  shape.lineTo(left, corner);
  shape.absarc(left + corner, corner, corner, Math.PI, Math.PI * 1.5, false);
  return shape;
}

/** Canvas has rounded corners only in newer browsers. */
function rounded(
  pen: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  corner: number,
) {
  pen.moveTo(x + corner, y);
  pen.arcTo(x + width, y, x + width, y + height, corner);
  pen.arcTo(x + width, y + height, x, y + height, corner);
  pen.arcTo(x, y + height, x, y, corner);
  pen.arcTo(x, y, x + width, y, corner);
  pen.closePath();
}

type Inks = Record<
  "ink" | "dim" | "act" | "good" | "calls" | "info" | "action" | "problem",
  string
>;
/** The page's own colours, as the browser says them now. */
function readInks(box: HTMLElement): Inks {
  const probe = document.createElement("i");
  box.append(probe);
  const read = (token: string) => {
    probe.style.color = `var(${token})`;
    return getComputedStyle(probe).color || "gray";
  };
  const inks = {
    ink: read("--sx-ink"),
    dim: read("--sx-ink-3"),
    act: read("--sx-tone-action"),
    good: read("--sx-tone-good"),
    calls: read("--sx-tone-calls"),
    info: read("--sx-tone-info"),
    action: read("--sx-tone-action"),
    problem: read("--sx-tone-problem"),
  };
  probe.remove();
  return inks;
}

/** Top, middle and foot of a plate's glass, then its glow. */
const GLASS = {
  dark: {
    need: ["#5a3110", "#1d0e03", "#1d0e03", "255,140,40"],
    ok: ["#17463a", "#071a14", "#071a14", "47,240,168"],
    off: ["#1b2422", "#070b0a", "#070b0a", ""],
    empty: ["#1a2925", "#08110e", "#08110e", ""],
  },
  light: {
    need: ["#fff4e6", "#ffead0", "#ffd9a8", "255,140,20"],
    ok: ["#ffffff", "#ecfaf4", "#c9efdf", "12,196,135"],
    off: ["#eef1f2", "#e8ecee", "#dbe1e4", ""],
    empty: ["#f4faf8", "#edf5f2", "#e0ede8", ""],
  },
} as const;
/** The slab behind the glass: its colour, its glow and how strong. */
const SLAB = {
  dark: {
    need: [0x7a3c08, 0xff8412, 0.5],
    ok: [0x0c5a43, 0x18d693, 0.32],
    off: [0x141c1a, 0, 0],
    empty: [0x2b423b, 0x9fffd9, 0.05],
  },
  light: {
    need: [0xffb765, 0xff8412, 0.2],
    ok: [0x7fd9b8, 0x18d693, 0.1],
    off: [0xcfd6d9, 0, 0],
    empty: [0xcfe6de, 0x18d693, 0.04],
  },
} as const;

/** What stands on a plate: the face, the first name and one true line. */
function paint(
  plate: Plate,
  look: { theme: Theme; inks: Inks; font: string },
  photo: HTMLImageElement | null,
): CanvasTexture {
  const { theme, inks, font } = look;
  const dark = theme === "dark";
  const { st } = plate;
  const width = plate.mini || plate.lead ? 192 : 512;
  const height = Math.round((width * plate.h) / plate.w);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext("2d");
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  if (!pen) return texture;
  const face = (weight: number, size: number) => `${weight} ${size}px ${font}`;
  const [top, middle, low, glow] = GLASS[theme][st];
  pen.beginPath();
  rounded(pen, 3, 3, width - 6, height - 6, width * (plate.r ?? 0.15));
  pen.clip();
  const glass = pen.createLinearGradient(0, 0, width * 0.5, height);
  glass.addColorStop(0, top);
  glass.addColorStop(0.55, middle);
  glass.addColorStop(1, low);
  pen.globalAlpha = st === "empty" ? (dark ? 0.62 : 0.74) : 1;
  pen.fillStyle = glass;
  pen.fillRect(0, 0, width, height);
  pen.globalAlpha = 1;
  if (glow) {
    const shine = pen.createRadialGradient(
      width * 0.8,
      height * 1.02,
      0,
      width * 0.8,
      height * 1.02,
      width * 1.05,
    );
    shine.addColorStop(0, `rgba(${glow},${dark ? 0.5 : 0.36})`);
    shine.addColorStop(1, `rgba(${glow},0)`);
    pen.fillStyle = shine;
    pen.fillRect(0, 0, width, height);
  }
  pen.textBaseline = "alphabetic";
  const fit = (
    text: string,
    weight: number,
    size: number,
    room: number,
  ): number => {
    pen.font = face(weight, size);
    while (pen.measureText(text).width > room && size > 18)
      pen.font = face(weight, --size);
    return size;
  };
  const tone = inks[plate.tone];
  const disc = (x: number, y: number, radius: number) => {
    if (!plate.name) return;
    const seen = st === "off" ? 0.5 : 1;
    pen.beginPath();
    pen.arc(x, y, radius, 0, Math.PI * 2);
    if (photo) {
      pen.save();
      pen.globalAlpha = seen;
      pen.clip();
      const side = Math.min(photo.naturalWidth, photo.naturalHeight);
      pen.drawImage(
        photo,
        (photo.naturalWidth - side) / 2,
        (photo.naturalHeight - side) / 2,
        side,
        side,
        x - radius,
        y - radius,
        radius * 2,
        radius * 2,
      );
      pen.restore();
      return;
    }
    pen.globalAlpha = seen;
    pen.fillStyle = dark ? "#0b1512" : "#ffffff";
    pen.fill();
    pen.globalAlpha = seen * (dark ? 0.34 : 0.2);
    pen.fillStyle = tone;
    pen.fill();
    pen.globalAlpha = st === "off" ? 0.6 : 1;
    pen.fillStyle = dark ? "#ffffff" : tone;
    pen.font = face(800, radius * 0.82);
    pen.textAlign = "center";
    pen.fillText(initialsOf(plate.name), x, y + radius * 0.3);
    pen.globalAlpha = 1;
  };
  if (plate.lead) {
    pen.fillStyle =
      st === "need" ? inks.act : st === "ok" ? inks.good : inks.dim;
    pen.globalAlpha = st === "off" ? 0.28 : 0.95;
    pen.beginPath();
    rounded(
      pen,
      width * 0.17,
      height * 0.2,
      width * 0.5,
      height * 0.1,
      height * 0.05,
    );
    rounded(
      pen,
      width * 0.17,
      height * 0.4,
      width * 0.66,
      height * 0.07,
      height * 0.035,
    );
    pen.fill();
  } else if (plate.mini) disc(width / 2, height * 0.46, width * 0.36);
  else if (plate.name) {
    const first = firstOf(plate.name);
    const low2 = plate.line ? 0 : 0.05;
    disc(width / 2, height * (0.29 + low2), width * 0.225);
    pen.textAlign = "center";
    pen.fillStyle = inks.ink;
    pen.letterSpacing = "-2px";
    pen.globalAlpha = st === "off" ? 0.66 : 1;
    pen.font = face(800, fit(first, 800, width * 0.225, width * 0.86));
    pen.fillText(first, width / 2, height * (0.71 + low2));
    pen.globalAlpha = 1;
    if (plate.line) {
      pen.letterSpacing = "-1px";
      pen.fillStyle = st === "need" ? inks.act : inks.dim;
      pen.font = face(750, fit(plate.line, 750, width * 0.155, width * 0.88));
      pen.fillText(plate.line, width / 2, height * 0.87);
    }
  }
  texture.needsUpdate = true;
  return texture;
}

/** The step's own word, standing on it like the people do. */
function stepWord(
  said: string,
  count: string,
  inks: { word: string; count: string },
  font: string,
): Mesh {
  const lines = said.split("|");
  const width = 1.9;
  const height = 1.4;
  const canvas = document.createElement("canvas");
  canvas.width = width * 256;
  canvas.height = height * 256;
  const pen = canvas.getContext("2d");
  if (pen) {
    pen.textBaseline = "alphabetic";
    pen.letterSpacing = "-3px";
    let y = canvas.height - 26 - (lines.length - 1) * 84;
    lines.forEach((line, at) => {
      let size = 78;
      pen.font = `800 ${size}px ${font}`;
      while (pen.measureText(line).width > canvas.width - 8 && size > 20)
        pen.font = `800 ${--size}px ${font}`;
      pen.fillStyle = inks.word;
      pen.fillText(line, 2, y);
      if (count && at === lines.length - 1) {
        const after = pen.measureText(line).width;
        pen.fillStyle = inks.count;
        pen.fillText(count, after + 22, y);
      }
      y += 84;
    });
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  const mesh = new Mesh(
    new PlaneGeometry(width, height),
    new MeshBasicMaterial({
      map,
      transparent: true,
      toneMapped: false,
      depthWrite: false,
    }),
  );
  mesh.renderOrder = 2;
  return mesh;
}

type StepParts = {
  body: MeshPhysicalMaterial;
  top: MeshPhysicalMaterial;
  edge: MeshBasicMaterial;
  z: number;
  word: Mesh | null;
  said: string;
};

const photos = new Map<string, HTMLImageElement | null>();
/** Their photo once it is here; `tell` when it comes. */
function photoOf(url: string | null | undefined, tell: () => void) {
  if (!url) return null;
  const known = photos.get(url);
  if (known !== undefined) return known;
  photos.set(url, null);
  const image = new Image();
  image.onload = () => {
    photos.set(url, image);
    tell();
  };
  image.src = url;
  return null;
}

/** Opens the picture in `box`, or null where there is no 3D. */
export function startPeople({
  box,
  theme,
  shot: first,
  onReady,
  onGiveUp,
}: {
  box: HTMLElement;
  theme: Theme;
  shot: Shot;
  onReady: () => void;
  onGiveUp: () => void;
}): PeopleStage | null {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ alpha: true, antialias: true });
  } catch {
    return null;
  }
  const dark = theme === "dark";
  const look = {
    theme,
    inks: readInks(box),
    font: getComputedStyle(box).fontFamily || "sans-serif",
  };
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const canvas = renderer.domElement;
  canvas.setAttribute("aria-hidden", "true");

  const scene = new Scene();
  scene.environment = studio(renderer, dark);
  const camera = new PerspectiveCamera(18, 1, 0.1, 200);
  const ground = new Group();
  scene.add(ground);
  const lamp = new DirectionalLight(0xffffff, dark ? 1.6 : 2);
  lamp.position.set(-7, 14, 11);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(1024, 1024);
  Object.assign(lamp.shadow.camera, {
    left: -9,
    right: 9,
    top: 10,
    bottom: -8,
    far: 40,
  });
  lamp.shadow.radius = 6;
  lamp.shadow.intensity = dark ? 0.7 : 0.25;
  scene.add(lamp);

  let over = false;
  let frame = 0;
  let shot = first;
  let width = box.clientWidth || 1;
  let height = box.clientHeight || 1;
  let seen = true;
  const watch = new FrameWatch();

  /* ----- The steps ----- */
  let steps: StepParts[] = [];
  let stepGroup = new Group();
  let builtFront: number | null = null;
  const raise = (front: number) => {
    ground.remove(stepGroup);
    free(stepGroup);
    stepGroup = new Group();
    ground.add(stepGroup);
    builtFront = front;
    // The light runs down inside the glass.
    const strip = document.createElement("canvas");
    strip.width = 4;
    strip.height = 256;
    const pen = strip.getContext("2d");
    if (pen) {
      const down = pen.createLinearGradient(0, 0, 0, 256);
      for (const [at, how] of [
        [0, 255],
        [0.03, 150],
        [0.12, 74],
        [0.32, 26],
        [1, 4],
      ])
        down.addColorStop(at, `rgb(${how},${how},${how})`);
      pen.fillStyle = down;
      pen.fillRect(0, 0, 4, 256);
    }
    const glow = new CanvasTexture(strip);
    steps = [0, 1, 2].map((at) => {
      const tall = 5 + at * RISE;
      const z = -at * DEEP;
      const behind = at === 2 ? 0.4 : 0;
      const before = at ? 0 : front;
      const deep = DEEP + behind + before;
      const body = new MeshPhysicalMaterial({
        metalness: dark ? 0.5 : 0.05,
        roughness: 0.16,
        clearcoat: 1,
        clearcoatRoughness: 0.05,
        envMapIntensity: dark ? 1.4 : 0.5,
        emissiveMap: glow,
      });
      const block = new Mesh(
        new RoundedBoxGeometry(WIDE, tall, deep, 5, 0.09),
        body,
      );
      block.position.set(0, at * RISE - tall / 2, z - behind / 2 + before / 2);
      block.receiveShadow = true;
      block.castShadow = true;
      const top = new MeshPhysicalMaterial({
        roughness: 0.2,
        metalness: dark ? 0.35 : 0,
        clearcoat: 1,
        clearcoatRoughness: 0.06,
        envMapIntensity: dark ? 1 : 0.4,
      });
      const slab = new Mesh(
        new RoundedBoxGeometry(WIDE, 0.1, deep, 4, 0.045),
        top,
      );
      slab.position.set(0, at * RISE - 0.04, block.position.z);
      slab.receiveShadow = true;
      const edge = new MeshBasicMaterial({ transparent: true });
      const line = new Mesh(new BoxGeometry(WIDE - 0.2, 0.022, 0.022), edge);
      line.position.set(0, at * RISE + 0.008, z + DEEP / 2 + before - 0.03);
      stepGroup.add(block, slab, line);
      return { body, top, edge, z, word: null, said: "" };
    });
  };
  const light = (next: Shot) => {
    const front = next.front ?? 0;
    if (builtFront !== front) raise(front);
    steps.forEach((step, at) => {
      const lit = next.lit[at] ?? 0;
      step.body.emissive.set(dark ? 0x0bbf83 : 0x0fae79);
      step.body.emissiveIntensity = dark ? 0.07 + 0.66 * lit : 0.03 + 0.2 * lit;
      step.top.emissive.set(dark ? 0x12c98b : 0x18d693);
      step.top.emissiveIntensity = 0.02 + 0.1 * lit;
      step.body.color.set(
        lit ? (dark ? 0x03261b : 0x7fcfb1) : dark ? 0x0a1210 : 0xd3dfdb,
      );
      step.top.color.set(
        lit ? (dark ? 0x06402f : 0xd6f5ea) : dark ? 0x14211d : 0xe6eeeb,
      );
      step.edge.color.set(dark ? 0xc9ffe9 : 0x0b8f64);
      step.edge.opacity = lit ? 0.9 : 0.3;
      const word = next.names[at] ?? "";
      const count = next.counts?.[at] ?? "";
      const said = `${word}/${count}/${lit > 0}`;
      if (step.said !== said) {
        if (step.word) {
          stepGroup.remove(step.word);
          free(step.word);
        }
        step.word = word
          ? stepWord(
              word,
              count,
              {
                word: dark
                  ? lit
                    ? "#ffffff"
                    : "#7d918b"
                  : lit
                    ? "#0b2a20"
                    : "#6b7f79",
                count: dark ? "#a9bdb6" : "#4d625b",
              },
              look.font,
            )
          : null;
        if (step.word) stepGroup.add(step.word);
        step.said = said;
      }
      step.word?.position.set(
        -2.72 + 0.95,
        at * RISE + 0.72 + (front && !at ? 0.5 : 0),
        step.z + (front && !at ? -0.7 : 0.5),
      );
    });
  };

  /* ----- The plates ----- */
  type Stand = { group: Group; key: string; now: Move };
  const stands = new Map<string, Stand>();
  const dress = (stand: Stand, plate: Plate) => {
    const photo = photoOf(plate.photo, () => {
      if (over) return;
      stand.key = "";
      dress(stand, plate);
      draw();
    });
    const key = JSON.stringify([
      plate.name,
      plate.line,
      plate.st,
      plate.w,
      plate.h,
      plate.mini,
      plate.edge,
      plate.tone,
      !!photo,
    ]);
    if (key === stand.key) return;
    stand.key = key;
    free(stand.group);
    stand.group.clear();
    const { st, w, h } = plate;
    const corner = w * (plate.r ?? 0.15);
    const thick = plate.d ?? 0.13;
    const [colour, glow, how] = SLAB[theme][st];
    const slab = new Mesh(
      new ExtrudeGeometry(outline(w, h, corner), {
        depth: thick,
        bevelEnabled: true,
        bevelSize: 0.018 * Math.max(1, w),
        bevelThickness: 0.018,
        bevelSegments: 3,
        curveSegments: 12,
      }),
      new MeshPhysicalMaterial({
        color: colour,
        emissive: glow,
        emissiveIntensity: plate.edge ? how * 2.2 : how,
        roughness: 0.12,
        metalness: dark ? 0.55 : 0.05,
        clearcoat: 1,
        envMapIntensity: dark ? 1.9 : 0.8,
        transparent: st === "empty",
        opacity: st === "empty" ? 0.5 : 1,
      }),
    );
    slab.position.z = -thick - 0.02;
    slab.castShadow = true;
    const face = new Mesh(
      new PlaneGeometry(w, h),
      new MeshBasicMaterial({
        map: paint(plate, look, photo),
        transparent: true,
        toneMapped: false,
      }),
    );
    face.position.set(0, h / 2, 0.004);
    face.renderOrder = 3;
    stand.group.add(slab, face);
    if (st === "empty") {
      const points = outline(w, h, corner)
        .getPoints(14)
        .map((point) => new Vector3(point.x, point.y, 0.012));
      stand.group.add(
        new LineLoop(
          new BufferGeometry().setFromPoints(points),
          new LineBasicMaterial({
            color: dark ? 0x9fffd9 : 0x0b8f64,
            transparent: true,
            opacity: dark ? 0.9 : 0.8,
            blending: dark ? AdditiveBlending : NormalBlending,
          }),
        ),
      );
    }
  };
  const place = (stand: Stand, at: Move) => {
    stand.now = at;
    stand.group.position.set(at.x, at.y, at.z);
    stand.group.scale.setScalar(Math.max(0.001, at.s));
  };

  /* ----- Moving and drawing ----- */
  let moves: { stand: Stand; from: Move; to: Move }[] = [];
  let camFrom: Camera | null = null;
  let camNow: Camera = first.cam;
  let since = 0;
  let moving = false;
  const mix = (from: number, to: number, part: number) =>
    from + (to - from) * part;
  const look3 = (
    from: readonly [number, number, number],
    to: readonly [number, number, number],
    part: number,
  ) =>
    [
      mix(from[0], to[0], part),
      mix(from[1], to[1], part),
      mix(from[2], to[2], part),
    ] as const;
  const stepTo = (part: number) => {
    for (const { stand, from, to } of moves)
      place(stand, {
        x: mix(from.x, to.x, part),
        y: mix(from.y, to.y, part),
        z: mix(from.z, to.z, part),
        s: mix(from.s, to.s, part),
      });
    const from = camFrom ?? shot.cam;
    camNow = {
      at: look3(from.at, shot.cam.at, part),
      to: look3(from.to, shot.cam.to, part),
      fov: mix(from.fov, shot.cam.fov, part),
      ratio: mix(from.ratio, shot.cam.ratio, part),
    };
  };
  const render = () => {
    camera.position.set(...camNow.at);
    camera.fov = fovFor(camNow, width, height);
    camera.aspect = width / height;
    camera.lookAt(...camNow.to);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  };
  const giveUp = () => {
    if (over) return;
    stop();
    onGiveUp();
  };
  const tick = (now: number) => {
    frame = 0;
    if (over || !seen || document.hidden) return;
    if (moving) {
      if (!since) since = now;
      const part = (now - since) / MOVE_MS;
      stepTo(ease(part));
      if (part >= 1) moving = false;
      if (watch.frame(now)) return giveUp();
    }
    render();
    if (moving) frame = requestAnimationFrame(tick);
  };
  function draw() {
    if (!frame && !over) frame = requestAnimationFrame(tick);
  }
  const show = (next: Shot, still = false) => {
    if (over) return;
    shot = next;
    light(next);
    const here = new Set(next.plates.map((plate) => plate.k));
    for (const [key, stand] of stands)
      if (!here.has(key)) {
        ground.remove(stand.group);
        free(stand.group);
        stands.delete(key);
      }
    moves = next.plates.map((plate) => {
      const to: Move = {
        x: plate.x,
        y: plate.y,
        z: plate.z,
        s: plate.s ?? 1,
      };
      let stand = stands.get(plate.k);
      if (!stand) {
        stand = {
          group: new Group(),
          key: "",
          now: { ...to, s: still ? to.s : 0 },
        };
        stands.set(plate.k, stand);
        ground.add(stand.group);
      }
      dress(stand, plate);
      return { stand, from: stand.now, to };
    });
    camFrom = still ? next.cam : camNow;
    since = 0;
    moving = !still;
    stepTo(still ? 1 : 0);
    if (moving) watch.begin();
    draw();
  };

  const sized = new ResizeObserver(() => {
    if (over) return;
    const w = box.clientWidth;
    const h = box.clientHeight;
    if (!w || !h || (w === width && h === height)) return;
    width = w;
    height = h;
    renderer.setSize(width, height);
    // Emptied by its new size: filled again before it is seen.
    render();
  });
  const inSight = new IntersectionObserver((entries) => {
    seen = entries.at(-1)?.isIntersecting ?? true;
    if (seen) draw();
  });
  const onVisible = () => {
    if (!document.hidden) draw();
  };
  const onLost = (event: Event) => {
    event.preventDefault();
    giveUp();
  };
  function stop() {
    if (over) return;
    over = true;
    if (frame) cancelAnimationFrame(frame);
    sized.disconnect();
    inSight.disconnect();
    document.removeEventListener("visibilitychange", onVisible);
    canvas.removeEventListener("webglcontextlost", onLost);
    free(scene);
    scene.environment?.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }

  renderer.setSize(width, height);
  show(first, true);
  render();
  box.append(canvas);
  sized.observe(box);
  inSight.observe(box);
  document.addEventListener("visibilitychange", onVisible);
  canvas.addEventListener("webglcontextlost", onLost);
  onReady();

  return {
    show: (next) => show(next),
    turn: (angle) => {
      ground.rotation.y = angle;
      draw();
    },
    stop,
  };
}
