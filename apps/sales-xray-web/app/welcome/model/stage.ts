/**
 * Puts the model world on a canvas: moves it when an answer changes it, draws
 * only while something moves, rests while it is out of sight, and gives up by
 * itself when the phone turns out too slow.
 */
import {
  NeutralToneMapping,
  Color,
  Mesh,
  MeshBasicMaterial,
  PCFShadowMap,
  PMREMGenerator,
  Plane,
  SRGBColorSpace,
  Scene,
  SphereGeometry,
  Vector3,
  WebGLRenderer,
  BackSide,
  FrontSide,
} from "three";

import { FIRST_DRAW_MS, FrameWatch } from "./fallback";
import { LONGEST_MS, Moves, ease, standingAt } from "./moves";
import { ModelScene } from "./scene";
import type { Stage as Step, Theme, World } from "./trades";

/** Tile pictures: the middle height of each object and the camera's way. */
export const LOOK = {
  nothingCut: new Plane(new Vector3(0, 1, 0), 99),
  exposure: { dark: 1.02, light: 1 },
  room: { dark: 0.5, light: 0.62 },
  tiles: {
    property: [2.62, 29.5],
    coaching: [1.62, 23],
    insurance: [2.15, 26.5],
    loans: [1.6, 25.5],
    solar: [2.12, 25.5],
    software: [1.55, 23],
    marketing: [1.95, 24.5],
    clinic: [1.6, 25],
    factory: [2.2, 27.5],
    neutral: [1.6, 24],
  } satisfies Record<World, readonly [middle: number, away: number]>,
} as const;

/** After this the first picture is drawn, ready or not. */
const COMPILE_WAIT_MS = 4_000;

/** The room round the table: a soft sky, a warm lamp, a dim floor. It gives
    the polished pieces something to mirror. */
function room(renderer: WebGLRenderer, theme: Theme) {
  const scene = new Scene();
  const ball = (
    colour: string,
    strength: number,
    size: number,
    at: Vector3,
  ) => {
    const mesh = new Mesh(
      new SphereGeometry(size, 16, 10),
      new MeshBasicMaterial({
        color: new Color(colour).multiplyScalar(strength),
        side: size > 20 ? BackSide : FrontSide,
      }),
    );
    mesh.position.copy(at);
    scene.add(mesh);
    return mesh;
  };
  const dark = theme === "dark";
  ball(dark ? "#5c7f88" : "#dfe8f5", dark ? 0.7 : 0.95, 40, new Vector3());
  ball(dark ? "#d8ecff" : "#ffffff", dark ? 7 : 6, 9, new Vector3(-12, 24, 8));
  ball(dark ? "#35dcc4" : "#fff1dc", dark ? 3 : 3, 6, new Vector3(-24, 6, -12));
  ball(dark ? "#0d1514" : "#cfc9bd", 1, 16, new Vector3(0, -26, 0));
  const maker = new PMREMGenerator(renderer);
  const target = maker.fromScene(scene, 0.05, 1, 100, { size: 64 });
  maker.dispose();
  scene.traverse((item) => {
    if (!(item instanceof Mesh)) return;
    item.geometry.dispose();
    item.material.dispose();
  });
  return target;
}

/** The colours and the room, the same for the live scene and the stills. */
export function dress(
  renderer: WebGLRenderer,
  scene: Scene,
  theme: Theme,
): () => void {
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = LOOK.exposure[theme];
  const target = room(renderer, theme);
  scene.environment = target.texture;
  scene.environmentIntensity = LOOK.room[theme];
  return () => target.dispose();
}

export type Shown = Readonly<{
  world: World | null;
  step: Step;
  name: string;
  price: string;
  /** Stone of the good call, 0 to 5. */
  flag: number;
}>;

export type StageOptions = Readonly<{
  box: HTMLElement;
  theme: Theme;
  font: string;
  shown: Shown;
  /** The first picture stands: the still may go. */
  onReady: () => void;
  /** The screen was left while the scene was being built. */
  gone: () => boolean;
  /** Too slow, or the graphics chip gave up: show the still for good. */
  onGiveUp: () => void;
}>;

export type LiveStage = Readonly<{
  /** Tells the newest answers. Quick changes run into each other. */
  show: (shown: Shown) => void;
  stop: () => void;
}>;

/** Builds the scene and answers once its first picture stands, or null when
    the phone gave up or the screen was left. */
export async function startStage(
  options: StageOptions,
): Promise<LiveStage | null> {
  const { box, theme, font, gone, onReady, onGiveUp } = options;
  let busy = -performance.now();
  let shown = options.shown;
  const renderer = new WebGLRenderer({ alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.localClippingEnabled = true;
  const model = new ModelScene(shown.world, theme);
  const undress = dress(renderer, model.scene, theme);
  model.setFont(font);
  model.setFlag(shown.flag);
  model.write(shown);
  const canvas = renderer.domElement;
  box.appendChild(canvas);

  const moves = new Moves(standingAt(shown.step, shown.price !== ""));
  const watch = new FrameWatch();
  let sweepFrom: number | null = null;
  let frame = 0;
  let seen = true;
  let stale = true;
  let over = false;

  const giveUp = () => {
    if (over) return;
    stop();
    onGiveUp();
  };

  const draw = () => {
    frame = 0;
    if (over || !seen || document.hidden) return;
    const now = performance.now();
    const moving = moves.moving(now) || sweepFrom !== null;
    if (moving && watch.frame(now)) return giveUp();
    if (sweepFrom !== null) {
      const part = (now - sweepFrom) / LONGEST_MS;
      model.sweep(part >= 1 ? 1 : ease(part) * 0.999);
      if (part >= 1) sweepFrom = null;
    }
    model.stand(moves.at(now));
    renderer.shadowMap.needsUpdate = true;
    renderer.render(model.scene, model.camera);
    stale = false;
    if (moving) frame = requestAnimationFrame(draw);
  };
  /** Draw once; the drawing goes on by itself while something moves. */
  const wake = () => {
    stale = true;
    if (!frame && seen && !document.hidden && !over)
      frame = requestAnimationFrame(draw);
  };

  const fit = () => {
    const { clientWidth: width, clientHeight: height } = box;
    if (!width || !height) return;
    renderer.setSize(width, height);
    model.size(width, height);
    wake();
  };
  const sized = new ResizeObserver(fit);
  const inSight = new IntersectionObserver(([entry]) => {
    seen = entry?.isIntersecting ?? true;
    if (seen && stale) wake();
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
    model.dispose();
    undress();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }

  // The chip prepares its programs beside the page, so typing stays smooth.
  // What the page itself has to do is timed: a weak phone chokes on it.
  const { clientWidth: width, clientHeight: height } = box;
  renderer.setSize(width || 1, height || 1);
  model.size(width || 1, height || 1);
  busy += performance.now();
  await Promise.race([
    renderer.compileAsync(model.scene, model.camera),
    new Promise((resolve) => setTimeout(resolve, COMPILE_WAIT_MS)),
  ]);
  if (gone()) {
    stop();
    return null;
  }
  busy -= performance.now();
  model.stand(moves.at(performance.now()));
  renderer.shadowMap.needsUpdate = true;
  renderer.render(model.scene, model.camera);
  renderer.getContext().finish();
  stale = false;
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

  const apply = (next: Shown) => {
    const before = shown;
    shown = next;
    let changed = false;
    if (next.world !== before.world) model.change(next.world);
    // The clock starts when the new trade is built.
    const now = performance.now();
    if (next.world !== before.world) {
      sweepFrom = now;
      watch.begin();
      changed = true;
    }
    if (next.flag !== before.flag) {
      model.setFlag(next.flag);
      changed = true;
    }
    // An emptied price leaves with its plate, not before it.
    const price = next.price === "" ? undefined : next.price;
    changed = model.write({ name: next.name, price }) || changed;
    if (moves.go(standingAt(next.step, next.price !== ""), now)) {
      if (sweepFrom === null) watch.begin();
      changed = true;
    }
    if (changed) wake();
  };

  let wanted = shown;
  let waiting = false;
  return {
    show(next) {
      wanted = next;
      if (over || waiting) return;
      if (next.world === shown.world) return apply(next);
      // Building a trade takes a moment: the tapped button is drawn first.
      waiting = true;
      requestAnimationFrame(() =>
        setTimeout(() => {
          waiting = false;
          if (!over) apply(wanted);
        }),
      );
    },
    stop,
  };
}
