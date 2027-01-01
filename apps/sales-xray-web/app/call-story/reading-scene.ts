/**
 * The wait for a report in 3D. The call is two sheets of silk, one for each
 * voice, that run through a ring of glass: the reader. Until somebody has been
 * heard the silk lies flat; then it takes the shape of who really spoke how
 * much and when. The ring goes to where each quoted line was said, and the line
 * stays there as a small glass bubble. While the report is written the silk
 * runs into a sheet of glass. No step begins before the server is at it, and
 * nothing here says how far it is. Loaded after the page stands; a phone that
 * is too slow hands back to the flat picture (reading-stage.tsx).
 */
import {
  AdditiveBlending,
  Color,
  DataTexture,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  InstancedMesh,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  NeutralToneMapping,
  NormalBlending,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Scene,
  ShaderMaterial,
  Shape,
  ShapeGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
  WebGLRenderer,
  type BufferGeometry,
  type Material,
} from "three";

import { FIRST_DRAW_MS, FrameWatch } from "../welcome/model/fallback";
import { CURVE, type Reading } from "./reading-land";
import { colourIn, halo, lamps } from "./voice-kit";
import type { Theme } from "./voice-scene";

export type ReadingScene = Readonly<{
  set: (reading: Reading) => void;
  stop: () => void;
}>;

/** How long the call lies, end to end. */
const LONG = 26;
const TALL = 2.15;
const BUBBLES = 7;
const ROWS = 8;
/** Moves are drawn at every frame, the quiet flow at thirty a second: the wait
    is minutes long, and a phone should stay cool. */
const MOVES_MS = 1_600;
const QUIET_FRAME_MS = 31;

const vertex = /* glsl */ `
  uniform sampler2D uVoices;
  uniform float uTime, uFlow, uSide, uPhase, uKnown;
  varying float vAlong, vUp, vX, vTall;
  void main() {
    vAlong = uv.x; vUp = uv.y;
    vec4 said = texture2D(uVoices, vec2(uv.x, 0.5));
    float ends = smoothstep(0.0, 0.05, uv.x) * smoothstep(1.0, 0.95, uv.x);
    float flow = uv.x * 30.0 - uFlow + uPhase;
    float calm = 0.15 + 0.05 * sin(flow * 0.7);
    float tall = mix(calm, 0.05 + (uSide > 0.0 ? said.r : said.g), uKnown) * ends;
    vTall = tall;
    float wave = 0.6 * sin(flow) + 0.4 * sin(flow * 1.7 + 1.3);
    vX = (uv.x - 0.5) * ${LONG.toFixed(1)};
    vec3 at = vec3(vX, 0.0, 0.0);
    at.y = uSide * uv.y * tall * ${TALL.toFixed(1)} * (1.0 + 0.12 * wave)
      + 0.14 * sin(uv.x * 9.0 + uTime * 0.4);
    at.z = uSide * -0.1
      + sin(uv.y * 2.7 + flow * 0.5 + uPhase) * (0.24 + 0.62 * tall)
      + 0.2 * sin(uv.x * 6.0 - uTime * 0.3);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(at, 1.0);
  }`;
const fragment = /* glsl */ `
  uniform vec3 uTone, uCrest;
  uniform float uRing, uGlow, uBody, uStrands;
  varying float vAlong, vUp, vX, vTall;
  void main() {
    float at = vUp * uStrands;
    float wide = max(fwidth(at), 0.0001);
    float thread = 1.0 - min(abs(fract(at - 0.5) - 0.5) / wide, 1.0);
    // Where threads would lie closer than a pixel they are one cloth.
    thread = mix(thread, 0.34, smoothstep(0.3, 0.8, wide));
    float crest = exp(-pow((1.0 - vUp) * 9.0, 2.0));
    float near = exp(-pow((vX - uRing) / 1.9, 2.0));
    float ends = smoothstep(0.0, 0.1, vAlong) * smoothstep(1.0, 0.94, vAlong);
    float light = uBody * (0.35 + 0.65 * vUp) + thread * 0.42 + crest * 0.8;
    light *= (0.62 + near * uGlow) * ends;
    gl_FragColor = vec4(mix(uTone, uCrest, clamp(crest * 0.55 + near * 0.3, 0.0, 1.0)), clamp(light, 0.0, 1.0));
    #include <colorspace_fragment>
  }`;

/** A rounded pane; with a tail it is a speech bubble. */
function pane(width: number, height: number, round: number, tail = 0): Shape {
  const [w, h] = [width / 2, height / 2];
  const shape = new Shape();
  shape.moveTo(-w + round, -h);
  if (tail) {
    shape.lineTo(-tail * 0.8, -h);
    shape.quadraticCurveTo(
      -tail * 0.3,
      -h - tail * 0.5,
      -tail * 0.1,
      -h - tail,
    );
    shape.quadraticCurveTo(tail * 0.6, -h - tail * 0.5, tail * 0.8, -h);
  }
  shape.lineTo(w - round, -h);
  shape.quadraticCurveTo(w, -h, w, -h + round);
  shape.lineTo(w, h - round);
  shape.quadraticCurveTo(w, h, w - round, h);
  shape.lineTo(-w + round, h);
  shape.quadraticCurveTo(-w, h, -w, h - round);
  shape.lineTo(-w, -h + round);
  shape.quadraticCurveTo(-w, -h, -w + round, -h);
  return shape;
}

const mix = (a: number, b: number, part: number) => a + (b - a) * part;
const placeOf = (at: number) => (at - 0.5) * LONG * 0.92;

export function startReading(options: {
  box: HTMLElement;
  theme: Theme;
  reading: Reading;
  onReady: () => void;
  onGiveUp: () => void;
}): ReadingScene | null {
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
  const air = lamps(renderer, dark);
  scene.environment = air.texture;
  scene.environmentIntensity = dark ? 0.9 : 1;
  const camera = new PerspectiveCamera(40, 1, 0.1, 90);
  const kept: (BufferGeometry | Material)[] = [];
  const keep = <T extends BufferGeometry | Material>(one: T): T => {
    kept.push(one);
    return one;
  };

  const TONES = {
    seller: colourIn(box, "--story-seller"),
    customer: colourIn(box, "--story-customer"),
  };
  const white = new Color(1, 1, 1);
  const crestOf = (tone: Color) =>
    dark ? tone.clone().lerp(white, 0.5) : tone.clone().multiplyScalar(0.72);

  /* ---------- The two voices ---------- */
  const heard = new Uint8Array(CURVE * 4);
  const voices = new DataTexture(heard, CURVE, 1);
  voices.minFilter = voices.magFilter = LinearFilter;
  const cloth = keep(new PlaneGeometry(1, 1, 420, 14));
  const silks = (["seller", "customer"] as const).flatMap((side) =>
    [0, 1, 2].map((layer) => {
      const material = keep(
        new ShaderMaterial({
          vertexShader: vertex,
          fragmentShader: fragment,
          transparent: true,
          depthWrite: false,
          side: DoubleSide,
          blending: dark ? AdditiveBlending : NormalBlending,
          uniforms: {
            uVoices: { value: voices },
            uTime: { value: 0 },
            uFlow: { value: 0 },
            uSide: { value: side === "seller" ? 1 : -1 },
            uPhase: { value: layer * 1.9 + (side === "seller" ? 0 : 0.8) },
            uKnown: { value: 0 },
            uTone: { value: TONES[side] },
            uCrest: { value: crestOf(TONES[side]) },
            uRing: { value: 0 },
            uGlow: { value: 1 },
            uBody: { value: (dark ? 0.16 : 0.3) - layer * 0.04 },
            uStrands: { value: 9 + layer * 4 },
          },
        }),
      );
      const mesh = new Mesh(cloth, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = 2 + layer;
      scene.add(mesh);
      return material;
    }),
  );

  /* ---------- The reader ---------- */
  const glass = (tone: Color, clear = 1) =>
    keep(
      new MeshPhysicalMaterial({
        color: dark
          ? tone.clone().lerp(white, 0.25).multiplyScalar(0.5)
          : tone.clone().lerp(white, 0.55),
        metalness: dark ? 0.78 : 0.24,
        roughness: 0.12,
        clearcoat: 1,
        clearcoatRoughness: 0.05,
        iridescence: 0.9,
        iridescenceIOR: 1.32,
        transparent: clear < 1,
        opacity: clear,
      }),
    );
  const reader = new Group();
  const ringShape = keep(new TorusGeometry(2.3, 0.15, 28, 128));
  const ring = new Mesh(
    ringShape,
    glass(TONES.seller.clone().lerp(white, 0.3)),
  );
  const inner = new Mesh(
    keep(new TorusGeometry(2.12, 0.024, 10, 128)),
    keep(new MeshBasicMaterial({ color: crestOf(TONES.seller) })),
  );
  reader.add(ring, inner);
  reader.rotation.y = -1.36;
  scene.add(reader);
  const softLight = halo();
  const glow = (tone: Color, size: number) => {
    const material = keep(
      new SpriteMaterial({
        map: softLight,
        color: tone,
        transparent: true,
        depthWrite: false,
        opacity: 0,
        blending: dark ? AdditiveBlending : NormalBlending,
      }),
    ) as SpriteMaterial;
    const sprite = new Sprite(material);
    sprite.scale.set(size, size, 1);
    sprite.renderOrder = 1;
    scene.add(sprite);
    return sprite;
  };
  const ringLight = glow(TONES.seller, 8.5);

  /* ---------- The quoted lines ---------- */
  const bubbleShape = keep(
    new ExtrudeGeometry(pane(1.24, 0.78, 0.27, 0.26), {
      depth: 0.13,
      bevelEnabled: true,
      bevelSize: 0.05,
      bevelThickness: 0.05,
      bevelSegments: 4,
      curveSegments: 10,
    }),
  );
  const wordShape = keep(new ShapeGeometry(pane(1, 0.075, 0.037), 6));
  const tinted = glass(white, 1);
  tinted.color.set(dark ? 0x2a2a2a : 0xffffff);
  tinted.emissive.set(0xffffff);
  tinted.emissiveIntensity = dark ? 0.16 : 0.05;
  // Each bubble shines in its own voice's colour.
  tinted.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      "#include <emissivemap_fragment>\n totalEmissiveRadiance *= vColor.rgb;",
    );
  };
  const bubbles = new InstancedMesh(bubbleShape, tinted, BUBBLES);
  const words = new InstancedMesh(
    wordShape,
    keep(new MeshBasicMaterial({ color: white })),
    BUBBLES * 2,
  );
  for (let index = 0; index < BUBBLES; index += 1)
    bubbles.setColorAt(index, white);
  bubbles.frustumCulled = words.frustumCulled = false;
  bubbles.renderOrder = 6;
  words.renderOrder = 7;
  scene.add(bubbles, words);

  /* ---------- The report ---------- */
  const sheet = new Group();
  const leaf = new Mesh(
    keep(
      new ExtrudeGeometry(pane(3.5, 4.6, 0.42), {
        depth: 0.08,
        bevelEnabled: true,
        bevelSize: 0.05,
        bevelThickness: 0.05,
        bevelSegments: 4,
        curveSegments: 14,
      }),
    ),
    glass(TONES.seller, dark ? 0.9 : 0.92),
  );
  // The leaf below it: a report is more than one page.
  const under = new Mesh(leaf.geometry, glass(TONES.customer, 0.5));
  under.position.set(0.34, -0.26, -0.5);
  under.rotation.z = -0.045;
  under.renderOrder = 3;
  const lines = new InstancedMesh(
    wordShape,
    keep(
      new MeshBasicMaterial({
        color: dark ? white : TONES.seller.clone().multiplyScalar(0.5),
        transparent: true,
        opacity: 0.94,
      }),
    ),
    ROWS,
  );
  leaf.renderOrder = 4;
  lines.renderOrder = 5;
  lines.frustumCulled = false;
  sheet.add(under, leaf, lines);
  sheet.position.set(LONG / 2 + 0.7, 0.1, 0);
  sheet.rotation.set(-0.04, -0.52, 0.02);
  scene.add(sheet);
  const sheetLight = glow(TONES.seller, 13);
  sheetLight.position.set(LONG / 2 + 0.4, 0, -1.4);

  /* ---------- What stands now, and where it goes ---------- */
  let reading = options.reading;
  const goalVoices = new Float32Array(CURVE * 2);
  const nowVoices = new Float32Array(CURVE * 2);
  const eye = new Vector3();
  const to = new Vector3();
  const eyeGoal = new Vector3();
  const toGoal = new Vector3();
  const now = { known: 0, ring: 0, run: 0, sheet: 0, flow: 0 };
  const grown = new Float32Array(BUBBLES);
  let saidKey = "";
  const readingRing = () =>
    reading.step === "writing"
      ? LONG / 2 - 3.6
      : reading.said.length
        ? placeOf(reading.said[reading.said.length - 1].at)
        : 0;
  const aim = () => {
    const tall = box.clientHeight > box.clientWidth * 0.86;
    const x = readingRing();
    if (reading.step === "writing") {
      eyeGoal.set(x - 1.4, 2, tall ? 13.6 : 11);
      toGoal.set(x + 3, tall ? 0 : 0.1, 0);
    } else {
      const back = reading.voices ? 1.7 : 0;
      eyeGoal.set(x - 5.6, 2.7, (tall ? 10.6 : 9) + back);
      toGoal.set(x + 0.8, reading.voices ? 0.35 : 0, 0);
    }
    for (let at = 0; at < CURVE; at += 1) {
      goalVoices[at * 2] = reading.voices?.seller[at] ?? 0;
      goalVoices[at * 2 + 1] = reading.voices?.customer[at] ?? 0;
    }
    // A bubble that stands goes on standing; a new one grows from nothing.
    const key = reading.said.map((one) => one.at).join();
    if (key !== saidKey) {
      const before = saidKey.split(",");
      const sizes = reading.said.map((one) => {
        const was = before.indexOf(String(one.at));
        return saidKey && was >= 0 ? grown[was] : 0;
      });
      grown.fill(0);
      grown.set(sizes.slice(-BUBBLES));
      saidKey = key;
    }
  };

  const place = new Matrix4();
  const turn = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const point = new Vector3();
  const size = new Vector3();
  const flip = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI);
  const facing = new Quaternion();
  const dress = (seconds: number, passed: number) => {
    const running = reading.step !== "rest";
    const part = 1 - Math.exp(-passed * 3.1);
    now.known = mix(now.known, reading.voices ? 1 : 0, part);
    now.ring = mix(now.ring, readingRing(), 1 - Math.exp(-passed * 2.6));
    now.run = mix(now.run, running ? 1 : 0, part);
    now.sheet = mix(now.sheet, reading.step === "writing" ? 1 : 0, part);
    now.flow += passed * mix(0.25, 2.1, now.run);
    eye.lerp(eyeGoal, 1 - Math.exp(-passed * 2.2));
    to.lerp(toGoal, 1 - Math.exp(-passed * 2.5));
    for (let at = 0; at < CURVE; at += 1)
      for (const row of [0, 1]) {
        const index = at * 2 + row;
        nowVoices[index] = mix(nowVoices[index], goalVoices[index], part);
        heard[at * 4 + row] = Math.round(255 * Math.min(1, nowVoices[index]));
      }
    voices.needsUpdate = true;
    for (const { uniforms } of silks) {
      uniforms.uTime.value = seconds;
      uniforms.uFlow.value = now.flow;
      uniforms.uKnown.value = now.known;
      uniforms.uRing.value = now.ring;
      uniforms.uGlow.value = mix(0.2, 1.15, now.run);
    }
    const breath = 0.5 + 0.5 * Math.sin(seconds * 1.5);
    reader.position.set(now.ring, 0.05, 0);
    reader.rotation.z = Math.sin(seconds * 0.5) * 0.04;
    ringLight.position.set(now.ring, 0, -0.6);
    ringLight.material.opacity =
      now.run * (dark ? 0.2 + 0.09 * breath : 0.16 + 0.06 * breath);

    // The bubbles look at whoever looks at them, and keep upright.
    facing.setFromAxisAngle(up, Math.atan2(eye.x - to.x, eye.z - to.z) * 0.8);
    reading.said.slice(-BUBBLES).forEach((one, index, all) => {
      const newest = index === all.length - 1;
      const curve = Math.round(one.at * (CURVE - 1));
      const seller = one.side === "seller";
      const high = nowVoices[curve * 2 + (seller ? 0 : 1)] * TALL;
      // Where a later line stands on the same spot, the earlier one makes room.
      const covered = all
        .slice(index + 1)
        .some((other) => Math.abs(other.at - one.at) * LONG < 1.05);
      const wish = covered ? 0 : 1;
      grown[index] = mix(grown[index], wish, 1 - Math.exp(-passed * 4.2));
      const big = grown[index] * (newest ? 1.16 : 0.74);
      point.set(
        placeOf(one.at),
        (seller ? 1 : -1) * (high * 0.92 + 0.62 * big + 0.24),
        newest ? 1.5 : 0.5 + (index % 2) * 0.24,
      );
      turn.copy(facing);
      if (!seller) turn.multiply(flip);
      bubbles.setMatrixAt(
        index,
        place.compose(point, turn, size.setScalar(Math.max(big, 0.0001))),
      );
      bubbles.setColorAt(
        index,
        TONES[one.side]
          .clone()
          .multiplyScalar(newest ? (dark ? 3.2 : 1.15) : dark ? 1.2 : 0.85),
      );
      for (const row of [0, 1]) {
        const word = new Vector3(row ? -0.14 : 0, row ? -0.11 : 0.11, 0.2)
          .multiplyScalar(big)
          .applyQuaternion(facing)
          .add(point);
        words.setMatrixAt(
          index * 2 + row,
          place.compose(
            word,
            facing,
            size.set(big * (row ? 0.46 : 0.74), big, big),
          ),
        );
      }
    });
    bubbles.count = Math.min(BUBBLES, reading.said.length);
    words.count = bubbles.count * 2;
    bubbles.instanceMatrix.needsUpdate = true;
    words.instanceMatrix.needsUpdate = true;
    if (bubbles.instanceColor) bubbles.instanceColor.needsUpdate = true;

    // A row at a time is written, over and over: a sign of work, no measure.
    sheet.visible = now.sheet > 0.01;
    sheetLight.material.opacity = now.sheet * (dark ? 0.26 : 0.2);
    sheet.scale.setScalar(mix(0.7, 1, now.sheet));
    sheet.position.y = mix(-1.6, 0.1, now.sheet);
    const pen = (seconds * 0.9) % (ROWS + 3);
    for (let row = 0; row < ROWS; row += 1) {
      const full = [1.5, 2.6, 2.3, 2.5, 1.7, 2.6, 2.2, 1.3][row];
      const done = Math.min(1, Math.max(0, pen - row));
      const wide = Math.max(0.0001, full * (1 - Math.pow(1 - done, 3)));
      lines.setMatrixAt(
        row,
        place.compose(
          point.set(-1.3 + wide / 2, 1.66 - row * 0.46, 0.16),
          turn.identity(),
          size.set(wide, row ? 1.2 : 2.4, 1),
        ),
      );
    }
    lines.instanceMatrix.needsUpdate = true;
    camera.position.set(
      eye.x + Math.sin(seconds * 0.21) * 0.35,
      eye.y + Math.sin(seconds * 0.27) * 0.16,
      eye.z,
    );
    camera.lookAt(to);
  };

  let frame = 0;
  let over = false;
  let seen = true;
  let last = 0;
  let clock = 0;
  let movesTill = 0;
  let watched = false;
  const watch = new FrameWatch();
  const paint = (at: number) => {
    frame = 0;
    if (over || !seen || document.hidden) {
      last = 0;
      return;
    }
    frame = requestAnimationFrame(paint);
    const moving = at < movesTill;
    if (!moving && last && at - last < QUIET_FRAME_MS) return;
    if (moving && watched && watch.frame(at)) return giveUp();
    const passed = last ? Math.min(0.08, (at - last) / 1000) : 0.016;
    last = at;
    clock += passed;
    dress(clock, passed);
    renderer.render(scene, camera);
    if (!watched && moving) {
      watched = true;
      watch.begin();
    }
  };
  const draw = () => {
    if (!frame && !over) frame = requestAnimationFrame(paint);
  };
  const move = () => {
    movesTill = performance.now() + MOVES_MS;
    watched = false;
    draw();
  };
  const fit = () => {
    const { clientWidth: width, clientHeight: height } = box;
    if (!width || !height) return;
    renderer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    aim();
    eye.copy(eyeGoal);
    to.copy(toGoal);
    dress(clock, 0);
    renderer.render(scene, camera);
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
    for (const one of kept) one.dispose();
    bubbles.dispose();
    words.dispose();
    lines.dispose();
    voices.dispose();
    softLight.dispose();
    air.dispose();
    renderer.dispose();
  }
  function giveUp() {
    stop();
    onGiveUp();
  }

  box.append(canvas);
  // It begins as it stands: only what comes later moves.
  aim();
  now.ring = readingRing();
  now.known = reading.voices ? 1 : 0;
  now.run = reading.step === "rest" ? 0 : 1;
  now.sheet = reading.step === "writing" ? 1 : 0;
  nowVoices.set(goalVoices);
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
    if (over) return;
    onReady();
    move();
  });
  return {
    set(next) {
      reading = next;
      aim();
      move();
    },
    stop,
  };
}
