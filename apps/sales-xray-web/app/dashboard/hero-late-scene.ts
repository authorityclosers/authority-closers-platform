/**
 * The number of late follow-ups cut from one block of lit amber glass, standing
 * where the flat number stands (hero-late-number.ts).
 */
import {
  CanvasTexture,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshPhysicalMaterial,
} from "three";
import { SVGLoader } from "three/addons/loaders/SVGLoader.js";

import { DEPTH, middleOf, numberGlyphs, numberLook } from "./hero-late-number";
import type { HeroBuild } from "./hero-types";

/** Pixels in one of the scene's units: keeps lights and shadow near 1. */
const UNIT = 100;
const EDGE = 16;
const ENTER_MS = 820;

/** The light inside: strongest on top, and a little again at the foot. */
function glow(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 256;
  const g = canvas.getContext("2d");
  if (g) {
    const light = g.createLinearGradient(0, 0, 0, 256);
    for (const [at, value] of [
      [0, 255],
      [0.45, 200],
      [0.8, 150],
      [1, 215],
    ])
      light.addColorStop(at, `rgb(${value}, ${value}, ${value})`);
    g.fillStyle = light;
    g.fillRect(0, 0, 4, 256);
  }
  return new CanvasTexture(canvas);
}

export const build: HeroBuild = (stage, data, theme) => {
  const { scene, camera } = stage;
  const dark = theme === "dark";
  const { glyphs, width } = numberGlyphs(data.late?.count ?? 0);
  const middle = middleOf(width);
  const light = glow();
  const face = new MeshPhysicalMaterial({
    color: dark ? 0x8a3200 : 0xc94a00,
    roughness: 0.13,
    metalness: dark ? 0.25 : 0.05,
    clearcoat: dark ? 1 : 0.35,
    clearcoatRoughness: 0.03,
    envMapIntensity: dark ? 1.5 : 0.22,
    emissive: 0xff7a10,
    emissiveMap: light,
    emissiveIntensity: dark ? 0.8 : 0.62,
  });
  const side = new MeshPhysicalMaterial({
    color: dark ? 0x3a1400 : 0x9c3a00,
    roughness: dark ? 0.2 : 0.45,
    metalness: dark ? 0.5 : 0,
    // The light room is a pale green one: little of it belongs on amber.
    clearcoat: dark ? 1 : 0.12,
    envMapIntensity: dark ? 1.7 : 0.18,
    emissive: 0xff5a00,
    emissiveIntensity: dark ? 0.2 : 0.12,
  });
  const loader = new SVGLoader();
  const block = new Group();
  const shapes: ExtrudeGeometry[] = [];
  for (const { d, x } of glyphs) {
    const cut = loader
      .parse(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${d}"/></svg>`)
      .paths.flatMap((path) => path.toShapes());
    const shape = new ExtrudeGeometry(cut, {
      depth: DEPTH - 2 * EDGE,
      bevelEnabled: true,
      bevelSize: EDGE * 0.6,
      bevelThickness: EDGE,
      bevelSegments: 5,
      curveSegments: glyphs.length > 3 ? 14 : 26,
    });
    // The light inside runs from the foot to the top.
    const { position, uv } = shape.attributes;
    for (let n = 0; n < position.count; n += 1)
      uv.setXY(n, 0.5, (position.getY(n) + 30) / 800);
    shape.translate(x - middle.x, -middle.y, -DEPTH / 2 + EDGE);
    const mesh = new Mesh(shape, [face, side]);
    mesh.castShadow = mesh.receiveShadow = true;
    block.add(mesh);
    shapes.push(shape);
  }
  const stand = new Group();
  stand.add(block);
  scene.add(stand);
  const lamp = new DirectionalLight(0xffffff, dark ? 2 : 0.9);
  lamp.position.set(-4, 8, 10);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(1024, 1024);
  lamp.shadow.bias = -0.002;
  scene.add(lamp);

  let look = numberLook(stage.width, stage.height, width, stage.wide);
  const place = (swing = 0) => {
    stand.rotation.set(-look.rx, look.ry + swing, 0);
  };
  const aim = () => {
    look = numberLook(stage.width, stage.height, width, stage.wide);
    block.scale.setScalar(look.size / UNIT);
    const reach = Math.max(4, (width * look.size) / UNIT / 1.6);
    Object.assign(lamp.shadow.camera, {
      left: -reach,
      right: reach,
      top: reach,
      bottom: -reach,
      near: 1,
      far: 30,
    });
    lamp.shadow.camera.updateProjectionMatrix();
    camera.position.set(0, 0, look.far / UNIT);
    camera.rotation.set(0, 0, 0);
    camera.fov = (Math.atan(stage.height / 2 / look.far) * 360) / Math.PI;
    camera.updateProjectionMatrix();
    place();
  };
  aim();

  return {
    resize() {
      aim();
      stage.draw();
    },
    show() {
      // It turns a little in the light and comes back to where it stood.
      stage.run(ENTER_MS, (part) =>
        place(
          Math.sin(part * Math.PI) * (1 - part) * -0.7 * Math.sign(look.ry),
        ),
      );
    },
    still: () => place(),
    dispose() {
      shapes.forEach((shape) => shape.dispose());
      face.dispose();
      side.dispose();
      light.dispose();
      lamp.dispose();
    },
  };
};
