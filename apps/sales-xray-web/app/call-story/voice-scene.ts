/**
 * The street of voices in 3D (voice-land.ts says how tall and how bright). The
 * camera walks to the second each step of the story is about. One renderer,
 * drawn only while something moves; a phone that is too slow hands back to the
 * flat street. Loaded after the page stands (voice-stage.tsx).
 */
import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Fog,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  NeutralToneMapping,
  NormalBlending,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  SRGBColorSpace,
  Scene,
  Sprite,
  SpriteMaterial,
  Vector3,
  WebGLRenderer,
} from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

import { FIRST_DRAW_MS, FrameWatch } from "../welcome/model/fallback";
import { lightOf, type Land, type Look } from "./voice-land";

export type Theme = "dark" | "light";
export type VoiceScene = Readonly<{
  look: (look: Look) => void;
  /** Other words came in: the slabs grow to them. */
  grow: (land: Land) => void;
  /** Where the recording plays, 0 to 1; null when it rests. */
  play: (part: number | null) => void;
  stop: () => void;
}>;

const TALL = 4.3;
const BASE = 0.34;
const WIDE = 0.7;
const APART = 1.75;
const WALK_MS = 1_050;
/** While the call is worked on a light goes along the street, again and again:
    a sign that something goes on, never how far it is. */
const SWEEP_MS = 3_600;

type View = Readonly<{ eye: Vector3; to: Vector3; fov: number }>;

/** Where one looks from. x runs along the call, the seller's row at the back. */
function viewOf(look: Look, count: number, portrait: boolean): View {
  const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
  if (look.at === "moment") {
    const x = (look.from + look.to) / 2;
    // From the side of whoever speaks: nobody stands before the moment.
    const side = look.side === "seller" ? -1 : 1;
    return {
      eye: v(x - 5.6, 3.5, side * (portrait ? 10.8 : 9.8)),
      to: v(x + 0.2, portrait ? 1.55 : 1.75, side * 0.9),
      fov: 38,
    };
  }
  if (look.at === "side") {
    const seller = look.side === "seller";
    const marks = look.marks.length ? look.marks : [count * 0.45];
    const x = marks.reduce((sum, mark) => sum + mark, 0) / marks.length;
    const spread = Math.max(...marks) - Math.min(...marks);
    const away = Math.min(22, 12 + spread * 0.42);
    return {
      eye: v(x - away * 0.62, 3.4 + away * 0.16, seller ? -away : away),
      to: v(x + 0.8, 1.6, seller ? -APART : APART),
      fov: 40,
    };
  }
  if (look.at === "after")
    return {
      // Down the middle, out of the call.
      eye: v(count - 8, 4.6, 0.5),
      to: v(count + 5, 1.3, 0),
      fov: portrait ? 46 : 40,
    };
  if (look.at === "waiting")
    return {
      eye: v(-7, 6.4, portrait ? 12.5 : 12),
      to: v(count * 0.28, 0.5, -0.4),
      fov: 42,
    };
  return {
    eye: v(portrait ? -9.5 : -8.5, portrait ? 7.2 : 6.6, portrait ? 1.5 : 3.4),
    to: v(count * 0.3, 0.2, portrait ? 0 : -0.3),
    fov: portrait ? 38 : 42,
  };
}

/** A token's colour as the page has it now, painted once to be read. */
function colourIn(box: HTMLElement, token: string): Color {
  const probe = document.createElement("i");
  probe.style.color = `var(${token})`;
  box.append(probe);
  const read = getComputedStyle(probe).color;
  probe.remove();
  const paint = document.createElement("canvas").getContext("2d");
  if (!paint) return new Color(0.5, 0.5, 0.5);
  paint.fillStyle = read;
  paint.fillRect(0, 0, 1, 1);
  const [r, g, b] = paint.getImageData(0, 0, 1, 1).data;
  return new Color().setRGB(r / 255, g / 255, b / 255, SRGBColorSpace);
}

/** Soft lamps for the slabs to mirror. */
function lamps(renderer: WebGLRenderer, dark: boolean) {
  const room = new Scene();
  room.background = new Color(dark ? 0x030706 : 0xdce9e4);
  const lamp = (
    [w, h]: readonly [number, number],
    at: readonly [number, number, number],
    strength: number,
    colour = 0xffffff,
  ) => {
    const pane = new Mesh(
      new PlaneGeometry(w, h),
      new MeshBasicMaterial({
        color: new Color(colour).multiplyScalar(strength),
        side: DoubleSide,
      }),
    );
    pane.position.set(...at);
    pane.lookAt(0, 0, 0);
    room.add(pane);
  };
  if (dark) {
    lamp([16, 3], [-2, 9, 3], 6);
    lamp([2, 12], [-11, 3, 3], 5, 0xd5fff0);
    lamp([1.4, 10], [9, 4, 7], 5);
    lamp([6, 5], [6, 6, -9], 3, 0xc9d8ff);
  } else {
    lamp([18, 8], [-3, 10, 4], 3.2);
    lamp([3, 12], [-11, 3, 3], 1.4, 0xd7f5ea);
    lamp([3, 10], [10, 4, 6], 3);
    lamp([4, 8], [9, 1, -6], 0.35, 0x24342e);
  }
  const maker = new PMREMGenerator(renderer);
  const target = maker.fromScene(room, 0.03);
  maker.dispose();
  room.traverse((item) => {
    if (!(item instanceof Mesh)) return;
    item.geometry.dispose();
    (item.material as MeshBasicMaterial).dispose();
  });
  return target;
}

function halo(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const paint = canvas.getContext("2d");
  if (paint) {
    const fill = paint.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [at, light] of [
      [0, 0.95],
      [0.22, 0.5],
      [0.52, 0.15],
      [1, 0],
    ])
      fill.addColorStop(at, `rgba(255,255,255,${light})`);
    paint.fillStyle = fill;
    paint.fillRect(0, 0, 128, 128);
  }
  return new CanvasTexture(canvas);
}

const ease = (part: number) => 1 - Math.pow(1 - part, 4);
const mix = (a: number, b: number, part: number) => a + (b - a) * part;

export function startVoices(options: {
  box: HTMLElement;
  theme: Theme;
  land: Land;
  look: Look;
  onReady: () => void;
  onGiveUp: () => void;
}): VoiceScene | null {
  const { box, theme, onReady, onGiveUp } = options;
  const dark = theme === "dark";
  const began = performance.now();
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ alpha: true, antialias: true });
  } catch {
    return null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NeutralToneMapping;
  const canvas = renderer.domElement;
  canvas.setAttribute("aria-hidden", "true");

  const scene = new Scene();
  const tokenColour = (token: string) => colourIn(box, token);
  const air = lamps(renderer, dark);
  scene.environment = air.texture;
  scene.environmentIntensity = dark ? 0.62 : 0.82;
  scene.fog = new Fog(tokenColour("--story-ground"), 14, 88);
  const camera = new PerspectiveCamera(42, 1, 0.1, 120);

  const count = options.land.seller.length;
  const total = count * 2;
  const shape = new RoundedBoxGeometry(WIDE, BASE, 1.05, 4, 0.13);
  const heights = new InstancedBufferAttribute(new Float32Array(total), 1);
  const lights = new InstancedBufferAttribute(new Float32Array(total), 1);
  const tones = new InstancedBufferAttribute(new Float32Array(total * 3), 3);
  heights.setUsage(DynamicDrawUsage);
  lights.setUsage(DynamicDrawUsage);
  shape.setAttribute("aHeight", heights);
  shape.setAttribute("aLight", lights);
  shape.setAttribute("aTone", tones);
  const seller = tokenColour("--story-seller");
  const customer = tokenColour("--story-customer");
  for (let index = 0; index < count; index += 1) {
    seller.toArray(tones.array, index * 3);
    customer.toArray(tones.array, (count + index) * 3);
  }

  /** The upper half of a small rounded block goes up by its height: its
      corners stay round however tall it gets. `turned`: its mirror image. */
  const slab = (turned: boolean) => {
    const material = new MeshPhysicalMaterial({
      color: dark ? 0x0b1412 : 0xf4f8f6,
      metalness: dark ? 0.35 : 0,
      roughness: dark ? 0.2 : 0.3,
      clearcoat: turned ? 0 : 1,
      clearcoatRoughness: 0.08,
      transparent: turned,
      depthWrite: !turned,
      side: turned ? DoubleSide : 0,
    });
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
          attribute float aHeight; attribute float aLight; attribute vec3 aTone;
          varying float vLight; varying vec3 vTone; varying float vUp; varying float vTall;`,
        )
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
          vLight = aLight; vTone = aTone; vTall = aHeight + ${BASE.toFixed(2)};
          if (position.y > 0.0) transformed.y += aHeight;
          transformed.y += ${(BASE / 2).toFixed(3)};
          vUp = transformed.y;
          ${turned ? "transformed.y = -transformed.y;" : ""}`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          varying float vLight; varying vec3 vTone; varying float vUp; varying float vTall;`,
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          diffuseColor.rgb = mix(diffuseColor.rgb, vTone, ${dark ? "vLight * 0.34" : "min(1.0, 0.34 + vLight * 0.9)"});
          ${turned ? `diffuseColor.a = ${dark ? "0.34" : "0.2"} * exp(-vUp * 1.15);` : ""}`,
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          float up = clamp(vUp / max(vTall, 0.4), 0.0, 1.0);
          totalEmissiveRadiance += vTone * vLight * ${dark ? "(0.1 + 1.45 * pow(up, 2.6))" : "(0.06 + 0.3 * pow(up, 2.0))"};`,
        );
    };
    material.customProgramCacheKey = () => `voices-${theme}-${turned}`;
    return material;
  };
  const place = new Matrix4();
  const rows = [slab(false), slab(true)].map((material) => {
    const mesh = new InstancedMesh(shape, material, total);
    for (let index = 0; index < total; index += 1)
      mesh.setMatrixAt(
        index,
        place.makeTranslation(index % count, 0, index < count ? -APART : APART),
      );
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
  });

  // What comes next: one bright slab past the last word.
  const gateShape = new RoundedBoxGeometry(0.42, 3.7, 3.5, 5, 0.2);
  const gateTone = tokenColour("--story-seller");
  const gate = new MeshPhysicalMaterial({
    color: gateTone.clone().multiplyScalar(dark ? 0.3 : 1),
    emissive: gateTone,
    emissiveIntensity: 0,
    roughness: 0.16,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    transparent: true,
    opacity: 0,
  });
  const gateMesh = new Mesh(gateShape, gate);
  gateMesh.position.set(count + 5, 1.95, 0);
  gateMesh.rotation.y = 0.2;
  gateMesh.visible = false;
  scene.add(gateMesh);

  const soft = halo();
  const glow = (size: number) => {
    const sprite = new Sprite(
      new SpriteMaterial({
        map: soft,
        transparent: true,
        depthWrite: false,
        fog: false,
        opacity: 0,
        blending: dark ? AdditiveBlending : NormalBlending,
      }),
    );
    sprite.scale.set(size, size, 1);
    scene.add(sprite);
    return sprite;
  };
  const end = glow(30);
  end.position.set(count + 4, 3, 0);
  const spot = glow(13);
  const TONE = {
    good: tokenColour("--story-seller"),
    open: tokenColour("--story-open"),
    bad: tokenColour("--story-bad"),
  } as const;

  /* ---------- What stands now, and where it goes ---------- */
  type State = {
    eye: Vector3;
    to: Vector3;
    fov: number;
    heights: Float32Array;
    lights: Float32Array;
    gate: number;
    end: number;
    endTone: Color;
    spot: number;
    spotAt: Vector3;
    spotTone: Color;
  };
  let land = options.land;
  let look = options.look;
  let playing: number | null = null;
  const portrait = () => box.clientHeight > box.clientWidth * 0.86;
  const aim = (): State => {
    const view = viewOf(look, count, portrait());
    const light = lightOf(land, look);
    const tall = [...land.seller, ...land.customer].map((part) =>
      part > 0 ? part * TALL : 0,
    );
    const moment = look.at === "moment" ? look : null;
    const mid = moment ? (moment.from + moment.to) / 2 : 0;
    const mark = look.at === "side" && look.marks.length ? look.marks[0] : null;
    const back = moment
      ? moment.side === "seller"
      : look.at === "side" && look.side === "seller";
    return {
      ...view,
      heights: Float32Array.from(tall),
      lights: Float32Array.from([...light.seller, ...light.customer]),
      gate: look.at === "after" ? 1 : 0,
      end: look.at === "whole" ? (dark ? 0.62 : 0.5) : 0,
      endTone: look.at === "whole" ? TONE[look.tone] : TONE.good,
      spot: moment || mark !== null ? (dark ? 0.42 : 0.3) : 0,
      spotAt: new Vector3(
        moment ? mid : (mark ?? count / 2),
        2.6,
        // Behind both rows as one looks: it lights the slab, never cuts it.
        back ? 5.5 : -5.5,
      ),
      spotTone: back ? seller : customer,
    };
  };
  let now = aim();
  let from = now;
  let goal = now;
  let moveAt: number | null = null;
  let frame = 0;
  let over = false;
  let seen = true;
  const watch = new FrameWatch();

  const settle = (part: number) => {
    const p = ease(part);
    const between = (a: Float32Array, b: Float32Array) =>
      a.map((value, index) => mix(value, b[index], p));
    now = {
      eye: from.eye.clone().lerp(goal.eye, p),
      to: from.to.clone().lerp(goal.to, p),
      fov: mix(from.fov, goal.fov, p),
      heights: between(from.heights, goal.heights),
      lights: between(from.lights, goal.lights),
      gate: mix(from.gate, goal.gate, p),
      end: mix(from.end, goal.end, p),
      endTone: from.endTone.clone().lerp(goal.endTone, p),
      spot: mix(from.spot, goal.spot, p),
      spotAt: from.spotAt.clone().lerp(goal.spotAt, p),
      spotTone: from.spotTone.clone().lerp(goal.spotTone, p),
    };
  };
  const dress = (time: number) => {
    (heights.array as Float32Array).set(now.heights);
    const bright = lights.array as Float32Array;
    bright.set(now.lights);
    if (playing !== null) {
      const at = playing * count - 0.5;
      for (let index = 0; index < total; index += 1) {
        const away = (index % count) - at;
        bright[index] = Math.max(
          bright[index],
          1.15 * Math.exp(-(away * away) / 0.7),
        );
      }
    }
    if (look.at === "waiting" && !look.rests) {
      const at = ((time % SWEEP_MS) / SWEEP_MS) * (count * 0.8) - 6;
      for (let index = 0; index < total; index += 1) {
        const away = ((index % count) - at) / 2.4;
        bright[index] += 0.85 * Math.exp(-away * away);
      }
    }
    heights.needsUpdate = true;
    lights.needsUpdate = true;
    gateMesh.visible = now.gate > 0.01;
    gate.opacity = now.gate;
    gate.emissiveIntensity = now.gate * (dark ? 0.34 : 0.12);
    end.material.opacity = Math.max(now.end, now.gate * (dark ? 0.5 : 0.34));
    end.material.color.copy(now.endTone);
    spot.material.opacity = now.spot;
    spot.material.color.copy(now.spotTone);
    spot.position.copy(now.spotAt);
    camera.position.copy(now.eye);
    camera.lookAt(now.to);
    camera.fov = now.fov;
    camera.updateProjectionMatrix();
  };

  const paint = (at: number) => {
    frame = 0;
    if (over || !seen || document.hidden) return;
    if (moveAt !== null) {
      if (moveAt === 0) {
        moveAt = at;
        watch.begin();
      }
      const part = Math.min(1, (at - moveAt) / WALK_MS);
      settle(part);
      if (watch.frame(at)) return giveUp();
      if (part >= 1) moveAt = null;
    }
    dress(at);
    renderer.render(scene, camera);
    if (moveAt !== null || (look.at === "waiting" && !look.rests))
      frame = requestAnimationFrame(paint);
  };
  const draw = () => {
    if (!frame && !over) frame = requestAnimationFrame(paint);
  };
  const walk = () => {
    from = now;
    goal = aim();
    moveAt = 0;
    draw();
  };
  const fit = () => {
    const { clientWidth: width, clientHeight: height } = box;
    if (!width || !height) return;
    renderer.setSize(width, height);
    camera.aspect = width / height;
    if (moveAt === null) {
      now = goal = from = aim();
      dress(0);
      renderer.render(scene, camera);
    }
  };
  const sized = new ResizeObserver(fit);
  const view = new IntersectionObserver(([entry]) => {
    seen = entry.isIntersecting;
    if (seen) draw();
  });
  const wake = () => {
    if (!document.hidden) draw();
  };
  const lost = (event: Event) => {
    event.preventDefault();
    giveUp();
  };
  function stop() {
    if (over) return;
    over = true;
    cancelAnimationFrame(frame);
    sized.disconnect();
    view.disconnect();
    document.removeEventListener("visibilitychange", wake);
    canvas.removeEventListener("webglcontextlost", lost);
    canvas.remove();
    for (const row of rows) {
      (row.material as MeshPhysicalMaterial).dispose();
      row.dispose();
    }
    shape.dispose();
    gateShape.dispose();
    gate.dispose();
    end.material.dispose();
    spot.material.dispose();
    soft.dispose();
    air.dispose();
    renderer.dispose();
  }
  function giveUp() {
    stop();
    onGiveUp();
  }

  box.append(canvas);
  fit();
  if (performance.now() - began > FIRST_DRAW_MS * 2) {
    giveUp();
    return null;
  }
  sized.observe(box);
  view.observe(box);
  document.addEventListener("visibilitychange", wake);
  canvas.addEventListener("webglcontextlost", lost);
  requestAnimationFrame(() => {
    if (!over) onReady();
  });
  return {
    look(next) {
      look = next;
      walk();
    },
    grow(next) {
      land = next;
      walk();
    },
    play(part) {
      playing = part;
      draw();
    },
    stop,
  };
}
