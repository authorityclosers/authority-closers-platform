/**
 * The people nearest to buying as slabs of dark glass on a turning arc: the one
 * in front is lit from inside. The same painted cards and the same places as
 * the flat arc (hero-closest-card.ts, hero-closest-arc.ts); the picture says
 * how far it is turned.
 */
import {
  CanvasTexture,
  Color,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  Shape,
} from "three";

import { arcLook, placeOf, spotOf, type ArcLook } from "./hero-closest-arc";
import { cardInks, paintCard } from "./hero-closest-card";
import { closestOf, personOf, type ClosePerson } from "./hero-closest-rule";
import type { HeroBuild, HeroScene, HeroStage, HeroTheme } from "./hero-types";

/** One of the scene's units: a card is this high. */
const HIGH = 2.35;
const DEEP = 0.16;
const ENTER_MS = 760;

/** The slab's outline, its middle at 0. */
function outline(w: number, h: number): Shape {
  const shape = new Shape();
  const r = w * 0.105;
  const [x, y] = [w / 2, h / 2];
  shape.moveTo(-x + r, -y);
  shape.lineTo(x - r, -y);
  shape.absarc(x - r, -y + r, r, -Math.PI / 2, 0, false);
  shape.lineTo(x, y - r);
  shape.absarc(x - r, y - r, r, 0, Math.PI / 2, false);
  shape.lineTo(-x + r, y);
  shape.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI, false);
  shape.lineTo(-x, -y + r);
  shape.absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5, false);
  return shape;
}

export const build: HeroBuild = (stage, data, theme) => {
  const now = new Date(data.now);
  return buildPeople(
    stage,
    closestOf(data.near, now).map((row) => personOf(row, now)),
    theme,
  );
};

export async function buildPeople(
  stage: HeroStage,
  people: readonly ClosePerson[],
  theme: HeroTheme,
): Promise<HeroScene> {
  const { scene, camera, renderer } = stage;
  const dark = theme === "dark";
  await document.fonts?.ready;

  let look: ArcLook = arcLook(stage.width, stage.height, stage.wide);
  let pos = 0;
  /** Added to `pos` while it comes in. */
  let sway = 0;
  const shape = look.card.w / look.card.h;
  const w = HIGH * shape;
  const slabShape = new ExtrudeGeometry(outline(w, HIGH), {
    depth: DEEP,
    bevelEnabled: true,
    bevelSize: 0.02,
    bevelThickness: 0.02,
    bevelSegments: 4,
    curveSegments: 16,
  });
  slabShape.translate(0, 0, -DEEP - 0.022);
  const faceShape = new PlaneGeometry(w, HIGH);
  const good = stage.colour("--sx-tone-good");
  const inks = cardInks(document.documentElement);
  inks.font = stage.font || inks.font;
  // Dark: obsidian and lit emerald. Light: milk glass and the same green in it.
  const plain = dark
    ? good.clone().lerp(new Color(0x101414), 0.93)
    : good.clone().lerp(new Color(0xffffff), 0.88);
  const lit = dark
    ? good.clone().multiplyScalar(0.36)
    : good.clone().lerp(new Color(0xffffff), 0.55);
  const inside = good.clone();
  const sharp = renderer.capabilities.getMaxAnisotropy();

  const slabs = people.map((person) => {
    const face = (isLit: boolean) => {
      const map = new CanvasTexture(
        paintCard(person, look.card, { lit: isLit, rim: false, theme, inks }),
      );
      map.colorSpace = SRGBColorSpace;
      map.anisotropy = sharp;
      const material = new MeshBasicMaterial({
        map,
        transparent: true,
        toneMapped: false,
      });
      const mesh = new Mesh(faceShape, material);
      mesh.position.z = isLit ? 0.006 : 0.003;
      mesh.renderOrder = isLit ? 2 : 1;
      return { mesh, material, map };
    };
    const glass = new MeshPhysicalMaterial({
      roughness: 0.12,
      metalness: dark ? 0.6 : 0.05,
      clearcoat: 1,
      envMapIntensity: dark ? 2.2 : 0.8,
      emissive: inside,
      transparent: true,
    });
    const group = new Group();
    const [rest, front] = [face(false), face(true)];
    group.add(new Mesh(slabShape, glass), rest.mesh, front.mesh);
    scene.add(group);
    return { group, glass, rest, front };
  });
  const lamp = new DirectionalLight(0xffffff, dark ? 1.4 : 2.4);
  lamp.position.set(-3, 5, 6);
  scene.add(lamp);

  const place = () => {
    const unit = look.card.h / HIGH;
    slabs.forEach(({ group, glass, rest, front }, index) => {
      const at = placeOf(index, pos + sway, people.length, look.wide);
      const spot = spotOf(at, people.length, look);
      group.position.set(spot.x / unit, 0, spot.z / unit);
      group.rotation.y = spot.ry;
      group.visible = spot.seen > 0.02;
      // Nearer ones are drawn last, so a slab that is leaving lets them by.
      group.renderOrder = -Math.abs(at);
      glass.color.copy(plain).lerp(lit, spot.lit);
      glass.emissiveIntensity = spot.lit * (dark ? 0.32 : 0.08);
      glass.opacity = spot.seen;
      glass.depthWrite = spot.seen > 0.5;
      // Those further round stand in less light.
      const far = dark ? Math.max(0.6, 1 - 0.1 * Math.abs(at)) : 1;
      rest.material.color.setScalar(far);
      rest.material.opacity = spot.seen;
      front.material.opacity = spot.seen * spot.lit;
      front.mesh.visible = spot.lit > 0.01;
    });
  };
  /** The eye where the page's own perspective has it. */
  const aim = () => {
    const unit = look.card.h / HIGH;
    camera.position.set(
      (look.eye.x - look.front.x) / unit,
      (look.front.y - look.eye.y) / unit,
      look.far / unit,
    );
    camera.rotation.set(0, 0, 0);
    camera.fov = (Math.atan(stage.height / 2 / look.far) * 360) / Math.PI;
    camera.setViewOffset(
      stage.width,
      stage.height,
      stage.width / 2 - look.eye.x,
      stage.height / 2 - look.eye.y,
      stage.width,
      stage.height,
    );
    camera.updateProjectionMatrix();
  };
  aim();
  place();

  return {
    resize(width: number, height: number) {
      look = arcLook(width, height, stage.wide);
      aim();
      place();
      stage.draw();
    },
    show() {
      // Everyone is already there: the arc gives a little and comes to rest.
      if (people.length < 2) return;
      stage.run(ENTER_MS, (part) => {
        sway = Math.sin(part * Math.PI) * (1 - part) * 0.3;
        place();
      });
    },
    still() {
      sway = 0;
      place();
    },
    told(word: number) {
      pos = word;
      place();
      stage.draw();
    },
    dispose() {
      slabShape.dispose();
      faceShape.dispose();
      for (const { glass, rest, front } of slabs) {
        glass.dispose();
        for (const { material, map } of [rest, front]) {
          material.dispose();
          map.dispose();
        }
      }
    },
  };
}
