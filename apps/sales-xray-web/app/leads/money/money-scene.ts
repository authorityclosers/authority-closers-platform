/**
 * The big amount of Money to collect in 3D: cut from one block of lit amber
 * glass like Home's late number, green as far as the money came in. It stands
 * where the flat one stands (hero-late-number.ts).
 */
import {
  CanvasTexture,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshPhysicalMaterial,
  SRGBColorSpace,
} from "three";
import { SVGLoader } from "three/addons/loaders/SVGLoader.js";

import { DEPTH, middleOf, numberLook } from "../../dashboard/hero-late-number";
import type { HeroBuild } from "../../dashboard/hero-types";
import { moneyGlyphs } from "./money-glyphs";

/** Pixels in one of the scene's units. */
const UNIT = 100;
const EDGE = 16;
const ENTER_MS = 820;

type Paint = readonly [came: string, outside: string];

/** Across: green up to `done`, then amber. Up: strongest on top, and a little
 *  again at the foot. */
function painted(done: number, [came, outside]: Paint, lit: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 128;
  const g = canvas.getContext("2d");
  if (g) {
    g.fillStyle = outside;
    g.fillRect(0, 0, 1024, 128);
    g.fillStyle = came;
    g.fillRect(0, 0, Math.round(1024 * done), 128);
    if (lit) {
      const shade = g.createLinearGradient(0, 0, 0, 128);
      for (const [at, dark] of [
        [0, 0],
        [0.45, 0.22],
        [0.8, 0.41],
        [1, 0.16],
      ])
        shade.addColorStop(at, `rgb(0 0 0 / ${dark})`);
      g.fillStyle = shade;
      g.fillRect(0, 0, 1024, 128);
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/** `done`: how much of the amount is green, 0 to 1. */
export const moneyScene =
  (text: string, done: number): HeroBuild =>
  (stage, _data, theme) => {
    const { scene, camera } = stage;
    const dark = theme === "dark";
    const { glyphs, width } = moneyGlyphs(text);
    const middle = middleOf(width);
    const made = [
      painted(
        done,
        dark ? ["#04543d", "#8a3200"] : ["#0a7f5c", "#c94a00"],
        false,
      ),
      painted(done, ["#12d695", "#ff7a10"], true),
      painted(
        done,
        dark ? ["#02261c", "#3a1400"] : ["#065a41", "#9c3a00"],
        false,
      ),
      painted(done, ["#0aa673", "#ff5a00"], false),
    ];
    const [face, faceLight, side, sideLight] = made;
    const front = new MeshPhysicalMaterial({
      map: face,
      roughness: 0.13,
      metalness: dark ? 0.25 : 0.05,
      clearcoat: dark ? 1 : 0.35,
      clearcoatRoughness: 0.03,
      envMapIntensity: dark ? 1.5 : 0.22,
      emissive: 0xffffff,
      emissiveMap: faceLight,
      emissiveIntensity: dark ? 0.8 : 0.62,
    });
    const edge = new MeshPhysicalMaterial({
      map: side,
      roughness: dark ? 0.2 : 0.45,
      metalness: dark ? 0.5 : 0,
      clearcoat: dark ? 1 : 0.12,
      envMapIntensity: dark ? 1.7 : 0.18,
      emissive: 0xffffff,
      emissiveMap: sideLight,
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
        bevelSegments: 4,
        curveSegments: glyphs.length > 4 ? 12 : 20,
      });
      const { position, uv } = shape.attributes;
      for (let n = 0; n < position.count; n += 1)
        uv.setXY(
          n,
          Math.min(0.999, Math.max(0.001, (position.getX(n) + x) / width)),
          Math.min(0.99, Math.max(0.01, (position.getY(n) + 30) / 800)),
        );
      shape.translate(x - middle.x, -middle.y, -DEPTH / 2 + EDGE);
      const mesh = new Mesh(shape, [front, edge]);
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
        made.forEach((texture) => texture.dispose());
        front.dispose();
        edge.dispose();
        lamp.dispose();
      },
    };
  };
