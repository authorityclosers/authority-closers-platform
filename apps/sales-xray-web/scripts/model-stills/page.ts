/**
 * The browser's half of `make.mjs`: takes pictures of the model world's own
 * scene. A phone draws one light once; here the same light is moved a little
 * and a soft sky is added over many rounds, so shadows and edges are fine.
 */
import {
  Color,
  DirectionalLight,
  FloatType,
  Group,
  HalfFloatType,
  Mesh,
  NoBlending,
  OrthographicCamera,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector3,
  WebGLRenderTarget,
  WebGLRenderer,
  type MeshStandardMaterial,
} from "three";

import { Kit } from "../../app/welcome/model/kit";
import { drawLetters, LETTER_SCALE } from "../../app/welcome/model/lettering";
import { standingAt } from "../../app/welcome/model/moves";
import { PLOT, buildObject } from "../../app/welcome/model/objects";
import { ModelScene, makeFinishes } from "../../app/welcome/model/scene";
import { dress, LOOK } from "../../app/welcome/model/stage";
import type { Stage, Theme, World } from "../../app/welcome/model/trades";

export type Shot = {
  width: number;
  height: number;
  rounds: number;
  theme: Theme;
  detail?: number;
} & (
  | { kind: "tile"; world: World }
  | {
      kind: "still";
      world: World | null;
      stage: Stage;
      only?: "plate" | "flag";
      company?: string;
      price?: string;
    }
);

/** Even spread of numbers from 0 to 1. */
function spread(index: number, base: number): number {
  let share = 1;
  let sum = 0;
  for (let left = index + 1; left > 0; left = Math.floor(left / base)) {
    share /= base;
    sum += share * (left % base);
  }
  return sum;
}

const VERTEX =
  "varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}";

function take(
  scene: Scene,
  camera: PerspectiveCamera,
  light: DirectionalLight,
  { width, height, rounds, theme }: Shot,
): string {
  const renderer = new WebGLRenderer({
    alpha: true,
    preserveDrawingBuffer: true,
  });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.localClippingEnabled = true;
  dress(renderer, scene, theme);
  // The sky takes most of what the room gave, and brings contact shadows.
  scene.environmentIntensity *= 0.55;
  const sky = new DirectionalLight("#ffffff", theme === "dark" ? 1.5 : 1.75);
  sky.castShadow = true;
  sky.shadow.mapSize.set(1024, 1024);
  Object.assign(sky.shadow.camera, {
    left: -8,
    right: 8,
    top: 8,
    bottom: -8,
    near: 4,
    far: 50,
  });
  sky.shadow.bias = -0.0006;
  sky.shadow.normalBias = 0.03;
  scene.add(sky, sky.target);
  light.shadow.mapSize.set(2048, 2048);
  light.shadow.radius = 1;
  light.intensity *= 0.86;

  const sheet = () => new WebGLRenderTarget(width, height, { type: FloatType });
  const now = new WebGLRenderTarget(width, height, {
    type: HalfFloatType,
    samples: 4,
  });
  let kept = sheet();
  let next = sheet();
  const flat = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const add = new ShaderMaterial({
    uniforms: { a: { value: null }, b: { value: null } },
    vertexShader: VERTEX,
    fragmentShader:
      "uniform sampler2D a,b;varying vec2 v;void main(){gl_FragColor=texture2D(a,v)+texture2D(b,v);}",
    blending: NoBlending,
    depthTest: false,
  });
  const print = new ShaderMaterial({
    uniforms: { a: { value: null }, n: { value: rounds } },
    vertexShader: VERTEX,
    fragmentShader: `uniform sampler2D a;uniform float n;varying vec2 v;
      void main(){
        vec4 c=texture2D(a,v)/n;
        gl_FragColor=vec4(c.a>.001?c.rgb/c.a:vec3(0.),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        gl_FragColor=vec4(gl_FragColor.rgb*c.a,c.a);
      }`,
    blending: NoBlending,
    depthTest: false,
  });
  const quad = new Mesh(new PlaneGeometry(2, 2), add);
  const paper = new Scene();
  paper.add(quad);
  const home = light.position.clone();
  for (let i = 0; i < rounds; i++) {
    const [u, v, p, q] = [2, 3, 5, 7].map((base) => spread(i, base));
    const wide = home.length() * 0.055 * Math.sqrt(u);
    light.position
      .copy(home)
      .add(
        new Vector3(
          Math.cos(v * 6.283) * wide,
          (p - 0.5) * wide,
          Math.sin(v * 6.283) * wide,
        ),
      );
    const up = Math.sqrt(1 - p * 0.95);
    const out = Math.sqrt(1 - up * up);
    sky.position.set(
      Math.cos(q * 6.283) * out * 26,
      up * 26,
      Math.sin(q * 6.283) * out * 26,
    );
    sky.color
      .set(theme === "dark" ? "#9fd4dc" : "#f2f6ff")
      .lerp(new Color(theme === "dark" ? "#2f8f88" : "#ffffff"), 1 - up);
    camera.setViewOffset(
      width,
      height,
      spread(i, 11) - 0.5,
      spread(i, 13) - 0.5,
      width,
      height,
    );
    renderer.setRenderTarget(now);
    renderer.setClearColor(0, 0);
    renderer.clear();
    renderer.render(scene, camera);
    if (i === 0) {
      renderer.setRenderTarget(kept);
      renderer.clear();
    }
    add.uniforms.a.value = kept.texture;
    add.uniforms.b.value = now.texture;
    renderer.setRenderTarget(next);
    renderer.render(paper, flat);
    [kept, next] = [next, kept];
  }
  quad.material = print;
  print.uniforms.a.value = kept.texture;
  renderer.setRenderTarget(null);
  renderer.clear();
  renderer.render(paper, flat);
  const png = renderer.domElement.toDataURL("image/png");
  renderer.dispose();
  renderer.forceContextLoss();
  return png;
}

/** The trade's object alone, close up, for its button. */
function tile(shot: Shot & { kind: "tile" }): string {
  const scene = new Scene();
  const { world } = shot;
  const finishes = makeFinishes(LOOK.nothingCut, true);
  // By day, but with the lights on: small windows need their colour.
  const kit = new Kit("dark", shot.detail ?? 6);
  buildObject(kit, world);
  const group = new Group();
  for (const { finish, geometry } of kit.pour()) {
    const mesh = new Mesh(geometry, finishes[finish]);
    mesh.castShadow = mesh.receiveShadow = !(
      finishes[finish] as MeshStandardMaterial
    ).transparent;
    group.add(mesh);
  }
  group.position.set(-PLOT[0], -PLOT[1], -PLOT[2]);
  scene.add(group);
  const [middle, away] = LOOK.tiles[world];
  const camera = new PerspectiveCamera(14, shot.width / shot.height, 1, 90);
  const above = 0.5;
  camera.position.set(
    Math.sin(0.5) * Math.cos(above) * away,
    middle + Math.sin(above) * away,
    Math.cos(0.5) * Math.cos(above) * away,
  );
  camera.lookAt(0, middle, 0);
  const light = new DirectionalLight("#fff3e2", 3);
  light.position.set(-9, 21, 15);
  light.castShadow = true;
  Object.assign(light.shadow.camera, {
    left: -5,
    right: 5,
    top: 6,
    bottom: -4,
    near: 8,
    far: 46,
  });
  light.shadow.normalBias = 0.03;
  scene.add(light, light.target);
  return take(scene, camera, light, shot);
}

function still(shot: Shot & { kind: "still" }): string {
  const model = new ModelScene(shot.world, shot.theme, shot.detail ?? 6);
  model.setFont("Jakarta");
  model.write({ name: shot.company ?? " ", price: shot.price ?? "" });
  // A still carries the empty boards: the words are laid over it.
  if (shot.company === undefined) model.emptyBoards();
  const standing = standingAt(shot.stage, shot.price !== undefined);
  model.stand({
    ...standing,
    plate: shot.only === "plate" ? 1 : standing.plate,
    flag:
      shot.only === "flag" ? 1 : shot.company === undefined ? 0 : standing.flag,
  });
  if (shot.only) model.alone(shot.only);
  model.size(shot.width, shot.height);
  const png = take(model.scene, model.camera, model.light, shot);
  model.dispose();
  return png;
}

Object.assign(window, {
  shoot: async (shot: Shot) => {
    await document.fonts.load("800 40px Jakarta");
    return shot.kind === "tile" ? tile(shot) : still(shot);
  },
  letters: (text: string, width: number, height: number, colour: string) => {
    const canvas = document.createElement("canvas");
    canvas.width = width * LETTER_SCALE;
    canvas.height = height * LETTER_SCALE;
    drawLetters(canvas, text, "Jakarta", colour);
    return canvas.toDataURL();
  },
});
