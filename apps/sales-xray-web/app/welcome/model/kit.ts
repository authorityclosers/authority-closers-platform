/**
 * The building kit of the model world. Pieces are put down one by one and
 * then poured into one mesh per finish, coloured by their corners: a whole
 * trade is five or six draws and no picture is ever loaded for it.
 */
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Euler,
  ExtrudeGeometry,
  IcosahedronGeometry,
  LatheGeometry,
  Matrix4,
  Quaternion,
  Shape,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  Vector3,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

import type { Theme } from "./trades";

/** matt, polished, window glass, a thing that shines by itself, clear glass */
export const FINISHES = ["matte", "gloss", "glass", "glow", "clear"] as const;
export type Finish = (typeof FINISHES)[number];

export type Place = Readonly<{
  at?: readonly [x: number, y: number, z: number];
  turn?: readonly [x: number, y: number, z: number];
  size?: number | readonly [x: number, y: number, z: number];
}>;

export const INK = {
  cream: "#fbf5ea",
  white: "#fffdf8",
  teal: "#12a594",
  deep: "#0b6f66",
  amber: "#ffb23e",
  coral: "#ff7450",
  night: "#1e2a30",
  sky: "#4f9be8",
  violet: "#7d6bf0",
  stone: "#c9a27c",
  steel: "#dfe5ea",
  leaf: "#4f8f45",
  leafLight: "#6aa84f",
} as const;

const matrixOf = ({ at = [0, 0, 0], turn = [0, 0, 0], size = 1 }: Place) =>
  new Matrix4().compose(
    new Vector3(...at),
    new Quaternion().setFromEuler(new Euler(...turn)),
    typeof size === "number"
      ? new Vector3(size, size, size)
      : new Vector3(...size),
  );

export class Kit {
  private readonly pieces: Record<Finish, BufferGeometry[]> = {
    matte: [],
    gloss: [],
    glass: [],
    glow: [],
    clear: [],
  };
  private spot = new Matrix4();
  private seed: number;

  constructor(
    readonly theme: Theme,
    /** 1 on a phone; more for the pictures that are made once. */
    readonly detail = 1,
    seed = 7,
  ) {
    this.seed = seed;
  }

  get dark(): boolean {
    return this.theme === "dark";
  }

  /** The same "chance" every time, so a still matches the live scene. */
  chance(from = 0, to = 1): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return from + ((to - from) * this.seed) / 2147483647;
  }

  /** Everything put down inside `build` stands on this place. */
  on(place: Place, build: () => void): void {
    const before = this.spot;
    this.spot = before.clone().multiply(matrixOf(place));
    build();
    this.spot = before;
  }

  put(
    finish: Finish,
    colour: string,
    geometry: BufferGeometry,
    place: Place = {},
  ): void {
    const piece = geometry.index ? geometry.toNonIndexed() : geometry;
    if (piece !== geometry) geometry.dispose();
    for (const name of Object.keys(piece.attributes))
      if (name !== "position" && name !== "normal") piece.deleteAttribute(name);
    piece.applyMatrix4(
      new Matrix4().multiplyMatrices(this.spot, matrixOf(place)),
    );
    const count = piece.getAttribute("position").count;
    const { r, g, b } = new Color(colour);
    const paint = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) paint.set([r, g, b], i * 3);
    piece.setAttribute("color", new BufferAttribute(paint, 3));
    piece.clearGroups();
    this.pieces[finish].push(piece);
  }

  /** A box by its middle. `round` softens the edges, for more triangles. */
  box(
    finish: Finish,
    colour: string,
    [w, h, d]: readonly [number, number, number],
    at: readonly [number, number, number],
    round = 0,
    turn?: readonly [number, number, number],
  ): void {
    const soft = Math.min(round, w / 2.01, h / 2.01, d / 2.01);
    this.put(
      finish,
      colour,
      soft > 0
        ? new RoundedBoxGeometry(w, h, d, this.detail > 1 ? 3 : 1, soft)
        : new BoxGeometry(w, h, d),
      { at, turn },
    );
  }

  /** An upright rod, or a cone when `top` differs. */
  rod(
    finish: Finish,
    colour: string,
    radius: number,
    height: number,
    at: readonly [number, number, number],
    more: {
      top?: number;
      sides?: number;
      turn?: readonly [number, number, number];
    } = {},
  ): void {
    const sides = Math.round((more.sides ?? 10) * (this.detail > 1 ? 2.4 : 1));
    this.put(
      finish,
      colour,
      new CylinderGeometry(more.top ?? radius, radius, height, sides),
      { at, turn: more.turn },
    );
  }

  ball(
    finish: Finish,
    colour: string,
    radius: number,
    at: readonly [number, number, number],
    sides = 14,
  ): void {
    const more = this.detail > 1 ? 2 : 1;
    this.put(
      finish,
      colour,
      new SphereGeometry(radius, sides * more, Math.ceil(sides * 0.7) * more),
      { at },
    );
  }

  ring(
    finish: Finish,
    colour: string,
    radius: number,
    thick: number,
    place: Place,
    arc = Math.PI * 2,
  ): void {
    const more = this.detail > 1 ? 2 : 1;
    this.put(
      finish,
      colour,
      new TorusGeometry(radius, thick, 7 * more, 24 * more, arc),
      place,
    );
  }

  /** A form turned round the upright line, from its outline. */
  lathe(
    finish: Finish,
    colour: string,
    outline: readonly (readonly [number, number])[],
    place: Place,
    sides = 18,
  ): void {
    this.put(
      finish,
      colour,
      new LatheGeometry(
        outline.map(([x, y]) => new Vector2(x, y)),
        sides * (this.detail > 1 ? 3 : 1),
      ),
      place,
    );
  }

  /** A flat outline pushed `depth` deep, its middle at the place. */
  cut(
    finish: Finish,
    colour: string,
    outline: readonly (readonly [number, number])[],
    depth: number,
    place: Place,
  ): void {
    const shape = new Shape(outline.map(([x, y]) => new Vector2(x, y)));
    const geometry = new ExtrudeGeometry(shape, { depth, bevelEnabled: false });
    geometry.translate(0, 0, -depth / 2);
    this.put(finish, colour, geometry, place);
  }

  /** A cloth: `point` gives its place for u and v from 0 to 1. Both sides
      are made, so it is seen from under as well. */
  sheet(
    finish: Finish,
    colour: string,
    point: (u: number, v: number) => readonly [number, number, number],
    across: number,
    down: number,
  ): void {
    const corners: number[] = [];
    const faces: number[] = [];
    for (let j = 0; j <= down; j++)
      for (let i = 0; i <= across; i++)
        corners.push(...point(i / across, j / down));
    const row = across + 1;
    for (let j = 0; j < down; j++)
      for (let i = 0; i < across; i++) {
        const a = j * row + i;
        faces.push(a, a + row, a + 1, a + 1, a + row, a + row + 1);
      }
    for (const side of [faces, [...faces].reverse()]) {
      const cloth = new BufferGeometry();
      cloth.setAttribute(
        "position",
        new BufferAttribute(new Float32Array(corners), 3),
      );
      cloth.setIndex(side);
      cloth.computeVertexNormals();
      this.put(finish, colour, cloth);
    }
  }

  tree(x: number, z: number, size: number, colour: string, y = 0.55): void {
    const blobs = [
      [0, 1.02, 0, 0.5],
      [0.32, 0.86, 0.12, 0.35],
      [-0.3, 0.9, 0.12, 0.36],
      [0.02, 0.88, -0.3, 0.34],
      [0.05, 1.36, 0.02, 0.35],
    ] as const;
    this.on({ at: [x, y, z], size }, () => {
      this.rod("matte", "#7a5a40", 0.09, 0.75, [0, 0.37, 0], {
        top: 0.055,
        sides: 6,
      });
      const shade = new Color();
      for (const [bx, by, bz, r] of blobs) {
        // Leaves: a ball whose skin is broken up, each patch its own green.
        const ball = new IcosahedronGeometry(r, this.detail > 1 ? 7 : 2);
        const at = ball.getAttribute("position");
        const bump = new Map<string, number>();
        for (let i = 0; i < at.count; i++) {
          const key = [at.getX(i), at.getY(i), at.getZ(i)]
            .map((v) => v.toFixed(3))
            .join();
          const by = bump.get(key) ?? this.chance(0.88, 1.12);
          bump.set(key, by);
          at.setXYZ(i, at.getX(i) * by, at.getY(i) * by, at.getZ(i) * by);
        }
        ball.computeVertexNormals();
        this.put("matte", colour, ball, { at: [bx, by, bz] });
        const paint = this.pieces.matte.at(-1)!.getAttribute("color");
        for (let i = 0; i < paint.count; i += 3) {
          shade
            .set(colour)
            .offsetHSL(
              this.chance(-0.02, 0.025),
              this.chance(-0.06, 0.05),
              this.chance(-0.07, 0.06),
            );
          for (let k = 0; k < 3; k++)
            paint.setXYZ(i + k, shade.r, shade.g, shade.b);
        }
      }
    });
  }

  /** Blades of grass (or straw) where `grows` allows it. */
  tufts(
    colour: string,
    count: number,
    grows: (x: number, z: number) => boolean,
    y: number,
    area: readonly [width: number, depth: number],
  ): void {
    const all = count * (this.detail > 1 ? 14 : 1);
    const corners: number[] = [];
    const normals: number[] = [];
    const paint: number[] = [];
    const shade = new Color();
    for (let done = 0, tries = 0; done < all && tries < all * 5; tries++) {
      const x = this.chance(-area[0] / 2, area[0] / 2);
      const z = this.chance(-area[1] / 2, area[1] / 2);
      if (!grows(x, z)) continue;
      done += 1;
      const tall = this.chance(0.08, 0.17);
      const turn = this.chance(0, Math.PI);
      // Each blade shows its lit side to the camera, which never moves.
      const side = Math.cos(turn) * 0.88 - Math.sin(turn) * 0.48 < 0 ? -1 : 1;
      const wx = Math.cos(turn) * 0.022 * side;
      const wz = Math.sin(turn) * 0.022 * side;
      corners.push(x - wx, y, z - wz, x + wx, y, z + wz);
      corners.push(
        x + this.chance(-0.05, 0.05),
        y + tall,
        z + this.chance(-0.05, 0.05),
      );
      shade
        .set(colour)
        .offsetHSL(
          this.chance(-0.02, 0.025),
          this.chance(-0.08, 0.06),
          this.chance(-0.05, 0.07),
        );
      for (let k = 0; k < 3; k++) {
        normals.push(0.2, 0.96, 0.2);
        paint.push(shade.r, shade.g, shade.b);
      }
    }
    if (!corners.length) return;
    const blades = new ConeGeometry(1, 1, 3).toNonIndexed();
    for (const name of Object.keys(blades.attributes))
      blades.deleteAttribute(name);
    const set = (name: string, list: number[]) =>
      blades.setAttribute(name, new BufferAttribute(new Float32Array(list), 3));
    set("position", corners);
    set("normal", normals);
    set("color", paint);
    blades.clearGroups();
    blades.applyMatrix4(this.spot);
    this.pieces.matte.push(blades);
  }

  /** One shape per finish that was used. The kit is empty afterwards. */
  pour(): { finish: Finish; geometry: BufferGeometry }[] {
    return FINISHES.flatMap((finish) => {
      const pieces = this.pieces[finish];
      if (!pieces.length) return [];
      const geometry = mergeGeometries(pieces);
      pieces.forEach((piece) => piece.dispose());
      this.pieces[finish] = [];
      return [{ finish, geometry }];
    });
  }
}
