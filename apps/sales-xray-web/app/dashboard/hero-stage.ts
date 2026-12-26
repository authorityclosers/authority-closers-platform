/**
 * The one 3D stage behind the pictures on top of Home: one renderer, one
 * canvas, whichever picture is in front. It draws only while something moves
 * and then stands still; it rests off screen and in the background. It says
 * that it stands only once something is really drawn; a drawing the browser
 * took back, a phone that is too slow and one that draws nothing hand back to
 * the flat drawing.
 * Fetched after the page stands (hero-deck.tsx); nothing else on Home loads
 * three.js.
 */
import {
  Color,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  NeutralToneMapping,
  PCFShadowMap,
  PMREMGenerator,
  PerspectiveCamera,
  PlaneGeometry,
  SRGBColorSpace,
  Scene,
  WebGLRenderer,
  type Texture,
} from "three";

import { openDrawing } from "../ui/drawings";
import type {
  HeroBuild,
  HeroData,
  HeroScene,
  HeroStage,
  HeroTheme,
} from "./hero-types";

/** Four frames in a row slower than this, and the phone is too weak. */
const SLOW_MS = 140;
const SLOW_FRAMES = 4;
/** A first picture that takes the page this long is not worth it. */
const FIRST_MS = 2_600;

/** A studio of soft lamps: what the glass and the edges mirror. */
function studio(renderer: WebGLRenderer, theme: HeroTheme): Texture {
  const room = new Scene();
  const dark = theme === "dark";
  room.background = new Color(dark ? 0x020504 : 0xc4e4d8);
  const lamp = (
    [w, h]: [number, number],
    at: [number, number, number],
    strength: number,
    colour = 0xffffff,
  ) => {
    const mesh = new Mesh(
      new PlaneGeometry(w, h),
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
    lamp([14, 3], [-3, 9, 4], 7);
    lamp([2, 12], [-11, 3, 3], 5, 0xcffff0);
    lamp([1.2, 10], [10, 4, 6], 6);
    lamp([10, 1], [2, -5, 8], 1.2, 0x9fffd9);
    lamp([5, 5], [6, 6, -9], 3, 0xbfe9ff);
  } else {
    lamp([16, 6], [-3, 10, 4], 3.4);
    lamp([3, 12], [-11, 3, 3], 0.7, 0x9fe8cc);
    lamp([2, 10], [10, 4, 6], 4);
    lamp([6, 3], [0, 2, 11], 0.35, 0x20302b);
    lamp([3, 8], [9, 1, -6], 0.2, 0x0c1a16);
  }
  const maker = new PMREMGenerator(renderer);
  const { texture } = maker.fromScene(room, 0.03);
  maker.dispose();
  room.traverse((item) => {
    if (!(item instanceof Mesh)) return;
    item.geometry.dispose();
    (item.material as MeshBasicMaterial).dispose();
  });
  return texture;
}

/** A token's colour as the page has it now. */
export function tokenColour(token: string): Color {
  const probe = document.createElement("i");
  probe.style.color = `var(${token})`;
  document.body.append(probe);
  const read = getComputedStyle(probe).color;
  probe.remove();
  // A colour the browser hands back in a newer form is painted to be read.
  if (/^rgba?\(/.test(read)) return new Color(read.replace(/rgba/, "rgb"));
  const paint = document.createElement("canvas").getContext("2d");
  if (!paint) return new Color(0x888888);
  paint.fillStyle = read;
  paint.fillRect(0, 0, 1, 1);
  const [r, g, b] = paint.getImageData(0, 0, 1, 1).data;
  return new Color().setRGB(r / 255, g / 255, b / 255, SRGBColorSpace);
}

/** Why the stage ended by itself. "lost": the browser took the drawing back,
 *  and a new one can stand. "weak": this phone is too slow for it, or draws
 *  nothing. */
export type StageEnd = "lost" | "weak";

/** Something is drawn: looked for in five lines across the sheet, in the same
 *  moment it was drawn. A phone may take every order and still paint nothing. */
function isDrawn(renderer: WebGLRenderer): boolean {
  const gl = renderer.getContext();
  const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
  const line = new Uint8Array(width * 4);
  for (const at of [0.5, 0.35, 0.65, 0.2, 0.8]) {
    gl.readPixels(
      0,
      Math.floor(height * at),
      width,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      line,
    );
    for (let alpha = 3; alpha < line.length; alpha += 4)
      if (line[alpha] > 8) return true;
  }
  return false;
}

export type StageHost = {
  /** Puts a picture's scene on the stage, in `box`, once that has a size.
   *  Answers true when it is drawn, false when the stage ended or was given
   *  another picture meanwhile. `enter`: with its entrance. */
  put: (
    box: HTMLElement,
    build: HeroBuild,
    data: HeroData,
    options: { theme: HeroTheme; wide: boolean; enter: boolean; word?: number },
  ) => Promise<boolean>;
  tell: (word: number) => void;
  close: () => void;
};

/** Opens the stage, or null where there is no 3D. `onEnd`: it ended by itself
 *  and the flat drawings stand again. */
export function openStage(onEnd: (why: StageEnd) => void): StageHost | null {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ alpha: true, antialias: true });
  } catch {
    return null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const canvas = renderer.domElement;
  canvas.setAttribute("aria-hidden", "true");

  let over = false;
  let frame = 0;
  let seen = true;
  let stale = false;
  let turn = 0;
  let light: { theme: HeroTheme; texture: Texture } | null = null;
  let now: {
    box: HTMLElement;
    stage: HeroStage;
    scene: HeroScene | null;
  } | null = null;
  let moving: {
    from: number;
    ms: number;
    step: (part: number) => void;
  } | null = null;
  let last = 0;
  let slow = 0;
  /** Ends the wait for a box that has no size yet. */
  let enough: () => void = () => undefined;

  const end = (why: StageEnd) => {
    if (over) return;
    close();
    onEnd(why);
  };
  const isLost = () => renderer.getContext().isContextLost();

  const paint = (at: number) => {
    frame = 0;
    if (over || !now) return;
    if (!seen || document.hidden) {
      stale = true;
      return;
    }
    if (moving) {
      // Timed from its own first frame, so a slow start skips nothing.
      if (!moving.from) moving.from = at;
      else {
        slow = at - last > SLOW_MS ? slow + 1 : 0;
        if (slow >= SLOW_FRAMES) return end("weak");
      }
      last = at;
      const { from, ms, step } = moving;
      const part = Math.min(1, (at - from) / ms);
      if (part >= 1) moving = null;
      step(part);
    }
    renderer.render(now.stage.scene, now.stage.camera);
    stale = false;
    if (moving && !frame) frame = requestAnimationFrame(paint);
  };
  const draw = () => {
    stale = true;
    if (!frame && !over && now && seen && !document.hidden)
      frame = requestAnimationFrame(paint);
  };
  const again = () => {
    if (stale || moving) draw();
  };

  const sized = new ResizeObserver(() => {
    if (!now) return;
    const { clientWidth: width, clientHeight: height } = now.box;
    const { stage, scene } = now;
    if (!width || !height || (width === stage.width && height === stage.height))
      return;
    stage.width = width;
    stage.height = height;
    renderer.setSize(width, height);
    stage.camera.aspect = width / height;
    stage.camera.updateProjectionMatrix();
    scene?.resize(width, height);
    // Emptied by its new size: filled again before it is seen.
    renderer.render(stage.scene, stage.camera);
  });
  const inSight = new IntersectionObserver((entries) => {
    seen = entries.at(-1)?.isIntersecting ?? true;
    if (seen) again();
  });
  // Back from another app or page: the sheet may have been taken or emptied
  // meanwhile, with or without a word.
  const onBack = () => {
    if (document.hidden) return;
    if (isLost()) end("lost");
    else draw();
  };
  const onLost = (event: Event) => {
    event.preventDefault();
    end("lost");
  };
  document.addEventListener("visibilitychange", onBack);
  window.addEventListener("pageshow", onBack);
  canvas.addEventListener("webglcontextlost", onLost);

  const clear = () => {
    moving = null;
    enough();
    sized.disconnect();
    inSight.disconnect();
    now?.scene?.dispose();
    now = null;
  };

  function close() {
    if (over) return;
    over = true;
    if (frame) cancelAnimationFrame(frame);
    document.removeEventListener("visibilitychange", onBack);
    window.removeEventListener("pageshow", onBack);
    canvas.removeEventListener("webglcontextlost", onLost);
    clear();
    light?.texture.dispose();
    renderer.dispose();
    if (!isLost()) renderer.forceContextLoss();
    canvas.remove();
    left();
  }
  const left = openDrawing(() => end("lost"), true);

  /** A box that is hidden has no size: a picture drawn for it would be one
   *  point. */
  const hasSize = (box: HTMLElement) =>
    new Promise<void>((done) => {
      const there = () => box.clientWidth > 0 && box.clientHeight > 0;
      if (there()) return done();
      const watch = new ResizeObserver(() => there() && enough());
      enough = () => {
        enough = () => undefined;
        watch.disconnect();
        done();
      };
      watch.observe(box);
    });

  return {
    async put(box, build, data, { theme, wide, enter, word }) {
      if (over) return false;
      const mine = ++turn;
      clear();
      await hasSize(box);
      if (over || mine !== turn) return false;
      const { clientWidth: width, clientHeight: height } = box;
      const start = performance.now();
      if (light?.theme !== theme) {
        light?.texture.dispose();
        light = { theme, texture: studio(renderer, theme) };
      }
      const scene = new Scene();
      scene.environment = light.texture;
      const camera = new PerspectiveCamera(24, width / height, 0.1, 200);
      const stage: HeroStage = {
        width,
        height,
        wide,
        renderer,
        scene,
        camera,
        colour: tokenColour,
        font: getComputedStyle(box).fontFamily,
        draw,
        run: (ms, step) => {
          moving = { from: 0, ms, step };
          slow = 0;
          draw();
        },
      };
      // A scene that is still being built is not drawn.
      const built = await build(stage, data, theme);
      if (over || mine !== turn) {
        built.dispose();
        return false;
      }
      now = { box, stage, scene: built };
      // It has nothing to show in 3D: that is no fault of the phone's.
      if (!scene.children.length) {
        clear();
        return false;
      }
      // Only now: a new size empties the sheet, and the one before it stands
      // there until this one is drawn.
      renderer.setSize(width, height);
      if (word !== undefined) built.told?.(word);
      if (enter) built.show();
      else built.still();
      renderer.render(scene, camera);
      const slowly = performance.now() - start > FIRST_MS;
      if (isLost()) end("lost");
      else if (slowly || !isDrawn(renderer)) end("weak");
      if (over) return false;
      box.append(canvas);
      sized.observe(box);
      inSight.observe(box);
      draw();
      return true;
    },
    tell(word) {
      now?.scene?.told?.(word);
    },
    close,
  };
}
