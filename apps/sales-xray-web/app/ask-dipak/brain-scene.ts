/**
 * Founders Brain in three.js: one small scene of seven glass parts. Each part
 * is a real relief: a fine net whose points stand out by the sculpture's own
 * height (public/brain/relief.webp), so it turns, catches a moving light and
 * hides its far side. A part is empty glass until it knows something; then its
 * colour rises in it like a liquid, as high as it knows.
 *
 * It draws only while something moves, 40 pictures a second at most, rests out
 * of sight and in a hidden tab, and gives up by itself on a slow phone: the
 * flat picture under it (brain-glass.tsx) is the same brain.
 */
import {
  BufferAttribute,
  Group,
  LinearFilter,
  Mesh,
  NoColorSpace,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Texture,
  Vector3,
  WebGLRenderer,
} from "three";

import { FIRST_DRAW_MS, FrameWatch } from "../welcome/model/fallback";
import { FACE, PART_BOX, glassPicture, partPicture } from "./brain-shape";

export type BrainLook = Readonly<{
  /** How full each part is, 0 to 1. */
  lit: readonly number[];
  /** The part in front, or none. */
  picked: number | null;
  /** Taking in what was said: the light runs faster. */
  working: boolean;
}>;

export type LiveBrain = Readonly<{
  show: (look: BrainLook) => void;
  /** Turns it under a finger, in parts of its own width. */
  turn: (x: number, y: number) => void;
  /** The finger is off: it swings back. */
  release: () => void;
  /** One burst of light in a part. */
  burst: (part: number) => void;
  stop: () => void;
}>;

const DEPTH = 0.3;
const FRAME_MS = 1000 / 40;
/** After this long without a touch or an answer it comes to rest. */
const IDLE_MS = 24_000;

const VERTEX = /* glsl */ `
uniform sampler2D relief;
uniform float depth;
varying vec2 at;
varying vec3 normalAt;
varying vec3 toEye;
void main() {
  at = uv;
  vec3 shape = texture2D(relief, uv).rgb;
  vec2 lean = (shape.gb - 0.5) * 3.0;
  normalAt = normalize(normalMatrix * normalize(vec3(lean, 1.0)));
  vec4 seen = modelViewMatrix * vec4(position.xy, shape.r * depth, 1.0);
  toEye = normalize(-seen.xyz);
  gl_Position = projectionMatrix * seen;
}`;

const FRAGMENT = /* glsl */ `
uniform sampler2D glass;
uniform sampler2D part;
uniform sampler2D relief;
uniform float level;
uniform float glow;
uniform float dim;
uniform float time;
uniform float dark;
uniform vec2 box;
uniform vec3 lamp;
varying vec2 at;
varying vec3 normalAt;
varying vec3 toEye;
void main() {
  float shape = texture2D(part, at).a;
  if (shape < 0.02) discard;
  vec3 n = normalize(normalAt);
  // What lies deep in the glass moves against the eye.
  vec2 bent = at + (toEye.xy * 0.016 + n.xy * 0.004) * shape;
  vec4 here = texture2D(glass, mix(at, bent, smoothstep(0.7, 1.0, shape)));
  vec3 colour = here.rgb / max(here.a, 0.35);
  float light = dot(colour, vec3(0.3, 0.55, 0.15));
  float bright = max(colour.r, max(colour.g, colour.b));
  vec3 empty = dark > 0.5
    ? vec3(0.018, 0.024, 0.026) + vec3(0.9, 1.0, 1.02) * pow(mix(light, bright, 0.35), 1.5) * 0.5
    : mix(vec3(0.70, 0.73, 0.78), vec3(1.0), pow(mix(light, bright, 0.45), 1.25));
  float up = (at.y - box.x) / (box.y - box.x);
  float wave = 0.018 * sin(at.x * 34.0 + time * 1.7) + 0.011 * sin(at.x * 61.0 - time * 1.1);
  float line = level * 1.12 - 0.06 + wave * step(level, 0.985);
  float full = level < 0.004 ? 0.0 : smoothstep(line + 0.03, line - 0.03, up);
  float swell = 0.5 + 0.5 * sin(time * 0.9 + at.x * 5.0 + at.y * 3.0);
  vec3 live = colour * (dark > 0.5 ? 1.24 + 0.16 * swell : 1.02 + 0.06 * swell);
  live += colour * colour * glow * (dark > 0.5 ? 1.3 : 0.4);
  vec3 seen = mix(empty, live, full);
  // The bright skin of the liquid.
  float skin = full * (1.0 - full) * 4.0 * step(level, 0.985);
  seen += colour * skin * (dark > 0.5 ? 0.9 : 0.25);
  vec3 halfway = normalize(normalize(lamp) + toEye);
  float shine = pow(max(dot(n, halfway), 0.0), 70.0);
  float rim = pow(1.0 - max(dot(n, toEye), 0.0), 3.0);
  seen += shine * (dark > 0.5 ? 0.34 : 0.4) + rim * (dark > 0.5 ? 0.10 : 0.05);
  seen *= 1.0 - dim * (dark > 0.5 ? 0.52 : 0.0);
  float solid = shape * smoothstep(0.05, 0.5, here.a) * (1.0 - dim * (dark > 0.5 ? 0.0 : 0.5));
  gl_FragColor = vec4(seen * solid, solid);
}`;

function picture(src: string): Promise<Texture> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const texture = new Texture(image);
      texture.colorSpace = NoColorSpace;
      texture.minFilter = texture.magFilter = LinearFilter;
      texture.generateMipmaps = false;
      texture.needsUpdate = true;
      resolve(texture);
    };
    image.onerror = reject;
    image.src = src;
  });
}

/** A part's own piece of the net, with the picture's own places on it. */
function net(at: number): PlaneGeometry {
  const [left, top, right, bottom] = PART_BOX[at];
  const wide = right - left;
  const high = bottom - top;
  const geometry = new PlaneGeometry(
    1,
    1,
    Math.round(wide * 96),
    Math.round(high * 74),
  );
  const place = geometry.attributes.position as BufferAttribute;
  const uv = geometry.attributes.uv as BufferAttribute;
  for (let i = 0; i < place.count; i += 1) {
    const u = left + (place.getX(i) + 0.5) * wide;
    const v = 1 - bottom + (place.getY(i) + 0.5) * high;
    uv.setXY(i, u, v);
    place.setXYZ(i, u - 0.5, (v - 0.5) / FACE, 0);
  }
  geometry.computeBoundingSphere();
  return geometry;
}

const toward = (from: number, to: number, ms: number, slow: number) =>
  to + (from - to) * Math.exp(-ms / slow);

export async function startBrain({
  box,
  theme,
  look,
  gone,
  onReady,
  onGiveUp,
}: {
  box: HTMLElement;
  theme: "dark" | "light";
  look: BrainLook;
  gone: () => boolean;
  onReady: () => void;
  onGiveUp: () => void;
}): Promise<LiveBrain | null> {
  const [glass, relief, ...shapes] = await Promise.all([
    picture(glassPicture(theme)),
    picture("/brain/relief.webp"),
    ...PART_BOX.map((_, at) => picture(partPicture(at))),
  ]);
  const drop = () => [glass, relief, ...shapes].forEach((it) => it.dispose());
  if (gone()) {
    drop();
    return null;
  }
  const began = performance.now();
  const renderer = new WebGLRenderer({ alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const canvas = renderer.domElement;
  const scene = new Scene();
  const camera = new PerspectiveCamera(22, 1, 0.1, 20);
  const brain = new Group();
  scene.add(brain);
  const lamp = new Vector3(-0.4, 0.8, 1);
  const parts = shapes.map((shape, at) => {
    const [, top, , bottom] = PART_BOX[at];
    const material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      premultipliedAlpha: true,
      uniforms: {
        glass: { value: glass },
        part: { value: shape },
        relief: { value: relief },
        depth: { value: DEPTH },
        level: { value: 0 },
        glow: { value: 0 },
        dim: { value: 0 },
        time: { value: 0 },
        dark: { value: theme === "dark" ? 1 : 0 },
        box: { value: [1 - bottom, 1 - top] },
        lamp: { value: lamp },
      },
    });
    const mesh = new Mesh(net(at), material);
    brain.add(mesh);
    const [left, , right] = PART_BOX[at];
    // Where it comes from as the brain puts itself together.
    const away = [
      ((left + right) / 2 - 0.5) * 0.5,
      (0.5 - (top + bottom) / 2) * 0.42,
    ] as const;
    return { mesh, uniforms: material.uniforms, away, glow: 0, out: 0 };
  });

  let now = look;
  let frame = 0;
  let last = 0;
  let clock = 0;
  let born = 0;
  let seen = true;
  let over = false;
  let calmAt = performance.now() + IDLE_MS;
  let held = false;
  const turn = { x: 0, y: 0, toX: 0, toY: 0 };
  const watch = new FrameWatch();

  const place = (ms: number) => {
    clock += (ms / 1000) * (now.working ? 3.2 : 1);
    born = Math.min(1, born + ms / 900);
    const joined = 1 - (1 - born) ** 3;
    turn.x = toward(turn.x, turn.toX, ms, held ? 60 : 260);
    turn.y = toward(turn.y, turn.toY, ms, held ? 60 : 260);
    const yaw = 0.15 * Math.sin(clock * 0.55) + turn.x;
    const pitch = 0.05 * Math.sin(clock * 0.41 + 1) + turn.y;
    brain.rotation.set(pitch, yaw, 0);
    lamp.set(-0.35 + Math.sin(clock * 0.5) * 0.7, 0.85, 1.1);
    parts.forEach((part, at) => {
      const { uniforms, mesh, away } = part;
      const mine = now.picked === at;
      uniforms.level.value = toward(
        uniforms.level.value,
        Math.max(0, Math.min(1, now.lit[at] ?? 0)) * (born > 0.3 ? 1 : 0),
        ms,
        420,
      );
      part.glow = toward(
        part.glow,
        now.working
          ? 0.35 + 0.35 * Math.sin(clock * 1.6 - at * 0.8)
          : mine
            ? 0.34
            : 0,
        ms,
        part.glow > 0.6 ? 700 : 240,
      );
      uniforms.glow.value = part.glow;
      uniforms.dim.value = toward(
        uniforms.dim.value,
        now.picked === null || mine ? 0 : 1,
        ms,
        180,
      );
      part.out = toward(part.out, mine ? 1 : 0, ms, 170);
      uniforms.time.value = clock;
      mesh.position.set(
        away[0] * (1 - joined) * 1.5,
        away[1] * (1 - joined) * 1.5,
        part.out * 0.09 + 0.006 * Math.sin(clock * 0.8 + at * 1.3),
      );
    });
    // The names beside the scene move with it.
    const around = box.parentElement ?? box;
    around.style.setProperty("--yaw", yaw.toFixed(3));
    around.style.setProperty("--pitch", pitch.toFixed(3));
  };
  const draw = (time: number) => {
    frame = 0;
    if (over || !seen || document.hidden) return;
    const ms = last ? time - last : FRAME_MS;
    if (ms >= FRAME_MS - 3) {
      if (watch.frame(time)) return giveUp();
      last = time;
      place(Math.min(ms, 80));
      renderer.render(scene, camera);
    }
    if (time < calmAt || now.working) frame = requestAnimationFrame(draw);
    else last = 0;
  };
  const wake = () => {
    calmAt = performance.now() + IDLE_MS;
    if (frame || over || !seen || document.hidden) return;
    last = 0;
    watch.begin();
    frame = requestAnimationFrame(draw);
  };
  const fit = () => {
    const { clientWidth: width, clientHeight: height } = box;
    if (!width || !height) return;
    renderer.setSize(width, height);
    camera.aspect = width / height;
    // The brain fills the box as the flat picture does: its face at the
    // middle of its depth keeps the picture's size.
    const wide = Math.max(1, camera.aspect * (1 / FACE));
    const away =
      wide / 2 / (Math.tan((camera.fov * Math.PI) / 360) * camera.aspect);
    camera.position.set(0, 0, away + DEPTH * 0.45);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    wake();
  };
  const sized = new ResizeObserver(fit);
  const inSight = new IntersectionObserver(([entry]) => {
    seen = entry?.isIntersecting ?? true;
    if (seen) wake();
  });
  const onVisible = () => {
    if (!document.hidden) wake();
  };
  const onLost = (event: Event) => {
    event.preventDefault();
    giveUp();
  };
  function giveUp() {
    if (over) return;
    stop();
    onGiveUp();
  }
  function stop() {
    if (over) return;
    over = true;
    cancelAnimationFrame(frame);
    sized.disconnect();
    inSight.disconnect();
    document.removeEventListener("visibilitychange", onVisible);
    canvas.removeEventListener("webglcontextlost", onLost);
    for (const { mesh } of parts) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    drop();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
  }

  box.appendChild(canvas);
  await renderer.compileAsync(scene, camera).catch(() => undefined);
  if (gone()) {
    stop();
    return null;
  }
  place(0);
  fit();
  renderer.getContext().finish();
  if (performance.now() - began > FIRST_DRAW_MS * 2) {
    giveUp();
    return null;
  }
  canvas.addEventListener("webglcontextlost", onLost);
  document.addEventListener("visibilitychange", onVisible);
  sized.observe(box);
  inSight.observe(box);
  onReady();
  wake();
  return {
    show(next) {
      now = next;
      wake();
    },
    turn(x, y) {
      held = true;
      turn.toX = Math.max(-0.62, Math.min(0.62, x * 1.5));
      turn.toY = Math.max(-0.4, Math.min(0.4, y * 1.2));
      wake();
    },
    release() {
      held = false;
      turn.toX = turn.toY = 0;
      wake();
    },
    burst(at) {
      if (parts[at]) parts[at].glow = 1.5;
      wake();
    },
    stop,
  };
}
