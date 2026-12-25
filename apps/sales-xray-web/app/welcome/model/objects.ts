/**
 * What stands on the table: one object per trade, one more to finish the
 * scene ("extras"), and the pieces every trade shares. Each object is meant
 * to be known at a glance, without its word.
 */
import { INK, type Kit } from "./kit";
import { NAME_BOARDS, PRICE_BOARD, STONES, STONE_TOP, TABLE } from "./view";
import type { World } from "./trades";

const TOP = TABLE.top;
/** The middle of the plot the object stands on. */
export const PLOT = [-1.5, TOP, -1.3] as const;

type Build = (kit: Kit) => void;

/** A lit window at night, plain glass by day. */
const pane = (
  kit: Kit,
  size: readonly [number, number, number],
  at: readonly [number, number, number],
  lit = true,
) => {
  if (kit.dark && lit)
    kit.box("glow", kit.chance() < 0.5 ? "#ffc665" : "#ffb04a", size, at);
  else kit.box("glass", kit.dark ? "#1d454c" : "#5f9ea6", size, at);
};

const property: Build = (kit) => {
  const w = 3.1;
  const d = 2.5;
  const floor = 0.8;
  const wall = "#f3ede2";
  const rail = kit.dark ? "#7fe6d6" : "#bfe9e4";
  kit.box("matte", "#cfc7b9", [3.9, 0.09, 3.25], [0, 0.03, 0], 0.03);
  kit.box("matte", "#d8d2c6", [w + 0.36, 0.16, d + 0.36], [0, 0.08, 0], 0.04);
  kit.box("matte", INK.stone, [w - 0.3, floor, d - 0.3], [0, 0.56, 0]);
  for (const x of [-1.05, -0.35, 0.35, 1.05])
    pane(kit, [0.56, 0.52, 0.06], [x, 0.46, d / 2 - 0.15]);
  pane(kit, [0.06, 0.62, 0.66], [w / 2 - 0.15, 0.48, 0.15]);
  pane(kit, [0.06, 0.52, 0.5], [w / 2 - 0.15, 0.46, -0.7]);
  kit.box("gloss", INK.teal, [0.72, 0.07, 1.05], [w / 2 + 0.12, 0.92, 0.15]);
  for (const z of [-0.28, 0.58])
    kit.rod("matte", INK.night, 0.03, 0.78, [w / 2 + 0.4, 0.54, z], {
      sides: 6,
    });
  let y = 0.96;
  for (let level = 0; level < 5; level++, y += floor) {
    kit.box("matte", INK.white, [w + 0.06, 0.1, d + 0.06], [0, y, 0]);
    kit.box("matte", wall, [w - 0.22, floor - 0.06, d - 0.22], [0, y + 0.4, 0]);
    kit.box("matte", INK.stone, [0.5, floor, 0.12], [0, y + 0.4, d / 2 - 0.08]);
    for (const s of [-1, 1]) {
      const x = s * 0.86;
      pane(
        kit,
        [0.8, 0.56, 0.05],
        [x, y + 0.36, d / 2 - 0.1],
        kit.chance() < 0.62,
      );
      kit.box("matte", INK.night, [0.035, 0.56, 0.07], [x, y + 0.36, 1.16]);
      kit.box("matte", INK.white, [1.06, 0.08, 0.5], [x, y + 0.02, 1.45]);
      kit.box("clear", rail, [1.02, 0.25, 0.025], [x, y + 0.19, 1.68]);
      kit.box("matte", INK.night, [1.06, 0.03, 0.045], [x, y + 0.33, 1.68]);
    }
    for (const z of [-0.72, 0.1, 0.8]) {
      const big = z === 0.1;
      pane(
        kit,
        [0.05, big ? 0.56 : 0.4, big ? 0.6 : 0.36],
        [w / 2 - 0.1, y + 0.4, z],
        kit.chance() < 0.55,
      );
      if (big) {
        kit.box("matte", INK.white, [0.4, 0.08, 0.86], [1.67, y + 0.02, z]);
        kit.box("clear", rail, [0.025, 0.25, 0.82], [1.85, y + 0.19, z]);
        kit.box("matte", INK.night, [0.045, 0.03, 0.86], [1.85, y + 0.33, z]);
      } else
        kit.box("matte", INK.white, [0.16, 0.04, 0.46], [1.55, y + 0.64, z]);
    }
  }
  kit.box("matte", INK.white, [w + 0.14, 0.14, d + 0.14], [0, y, 0]);
  for (const s of [-1, 1]) {
    kit.box("matte", wall, [w, 0.26, 0.08], [0, y + 0.16, (s * d) / 2]);
    kit.box("matte", wall, [0.08, 0.26, d], [(s * w) / 2, y + 0.16, 0]);
  }
  kit.box("matte", INK.stone, [1.0, 0.62, 0.9], [-0.6, y + 0.36, -0.5]);
  kit.box("matte", INK.white, [1.12, 0.08, 1.02], [-0.6, y + 0.7, -0.5]);
  kit.rod("gloss", "#20262b", 0.27, 0.5, [0.6, y + 0.34, -0.6], { sides: 14 });
};

const coaching: Build = (kit) => {
  // Three big school books and the cap of the last day.
  const book = (
    colour: string,
    [w, h, d]: readonly [number, number, number],
    y: number,
    turn: number,
  ) =>
    kit.on({ at: [0, y, 0], turn: [0, turn, 0] }, () => {
      kit.box("gloss", colour, [w, 0.11, d], [0, 0.055, 0], 0.03);
      kit.box("gloss", colour, [w, 0.11, d], [0, h - 0.055, 0], 0.03);
      kit.box("gloss", colour, [w, h, 0.12], [0, h / 2, d / 2 - 0.06], 0.04);
      kit.box(
        "matte",
        "#fff3dc",
        [w - 0.16, h - 0.2, d - 0.14],
        [0, h / 2, -0.06],
      );
      for (let i = 1; i < 5; i++)
        kit.box(
          "matte",
          "#dccfb4",
          [0.012, 0.02, d - 0.2],
          [w / 2 - 0.075, 0.1 + (i * (h - 0.2)) / 5, -0.06],
        );
      for (const s of [-1, 1])
        kit.box(
          "gloss",
          INK.amber,
          [0.09, h - 0.05, 0.02],
          [s * (w / 2 - 0.2), h / 2, d / 2 + 0.005],
        );
    });
  book("#2f7fd6", [3.7, 0.98, 2.9], 0, 0);
  book(INK.coral, [3.25, 0.72, 2.6], 0.98, -0.12);
  book(INK.teal, [2.9, 0.62, 2.4], 1.7, 0.14);
  kit.on({ at: [0, 2.32, 0], turn: [0, 0.62, 0] }, () => {
    kit.rod("gloss", "#25323b", 0.86, 0.72, [0, 0.36, 0], {
      top: 0.8,
      sides: 18,
    });
    kit.box("gloss", "#2f404b", [2.75, 0.13, 2.75], [0, 0.78, 0], 0.04);
    kit.rod("gloss", INK.amber, 0.13, 0.09, [0, 0.89, 0]);
    kit.box("gloss", INK.amber, [0.05, 0.04, 1.36], [0, 0.87, 0.68]);
    kit.box("gloss", INK.amber, [0.05, 0.62, 0.05], [0, 0.55, 1.38]);
    kit.rod("gloss", INK.amber, 0.17, 0.5, [0, 0.05, 1.38], {
      top: 0.07,
      sides: 8,
    });
  });
};

/** A small family house, used under the umbrella. */
const house = (kit: Kit, roof: string) => {
  kit.box("matte", INK.cream, [2.5, 1.15, 1.7], [0, 0.57, 0]);
  kit.cut(
    "matte",
    roof,
    [
      [-1.05, 0],
      [1.05, 0],
      [0, 0.85],
    ],
    2.85,
    { at: [0, 1.15, 0], turn: [0, Math.PI / 2, 0] },
  );
  kit.box("matte", INK.coral, [0.34, 0.8, 0.34], [0.75, 1.75, -0.45]);
};

const insurance: Build = (kit) => {
  kit.box("matte", "#c9d3e6", [3.7, 0.08, 3.2], [0, 0.04, 0], 0.03);
  kit.on({ at: [0, 0.06, 0.55], size: 1.12 }, () => {
    house(kit, INK.coral);
    kit.box("gloss", INK.deep, [0.42, 0.72, 0.05], [0.95, 0.36, 0.86]);
    pane(kit, [0.05, 0.5, 0.6], [1.26, 0.62, 0.1]);
  });
  // The umbrella over it: eight cloths, scalloped, a little tipped back.
  kit.on({ at: [0, 0, -0.1], turn: [-0.2, 0, 0.05] }, () => {
    const cloths = 8;
    const radius = 2.55;
    for (let i = 0; i < cloths; i++) {
      const rows = kit.detail > 1 ? 14 : 6;
      const across = kit.detail > 1 ? 14 : 6;
      const point = (u: number, v: number): [number, number, number] => {
        const angle = ((i + u) / cloths) * Math.PI * 2;
        const slope = v * 1.25;
        const bow = Math.sin(u * Math.PI) * v * v;
        const r = radius * Math.sin(slope) * (1 - 0.045 * bow);
        return [
          r * Math.cos(angle),
          3.05 + radius * 0.62 * Math.cos(slope) + 0.2 * bow,
          r * Math.sin(angle),
        ];
      };
      kit.sheet("gloss", i % 2 ? INK.white : INK.violet, point, across, rows);
    }
    kit.rod("gloss", INK.night, 0.075, 4.4, [0, 2.4, 0], { sides: 8 });
    kit.ball("gloss", INK.amber, 0.14, [0, 4.72, 0], 8);
  });
};

/** The rupee sign, in bars, for a coin that faces forward. */
const rupee = (kit: Kit, colour: string, size: number, z: number) =>
  kit.on({ at: [0, 0, z], size }, () => {
    const bar = 0.12;
    kit.box("gloss", colour, [0.82, bar, 0.08], [0.02, 0.5, 0]);
    kit.box("gloss", colour, [0.82, bar, 0.08], [0.02, 0.22, 0]);
    kit.ring(
      "gloss",
      colour,
      0.27,
      0.065,
      { at: [-0.05, 0.24, 0], turn: [0, 0, -Math.PI / 2], size: [1, 1, 0.6] },
      Math.PI,
    );
    kit.box("gloss", colour, [0.36, bar, 0.08], [-0.22, -0.03, 0]);
    kit.box(
      "gloss",
      colour,
      [0.82, bar, 0.08],
      [0.02, -0.32, 0],
      0,
      [0, 0, -0.86],
    );
  });

const GOLD = "#f7b02c";
const coin = (
  kit: Kit,
  radius: number,
  at: readonly [number, number, number],
  sides = 24,
) => {
  const thick = radius * 0.3;
  kit.rod("gloss", GOLD, radius, thick, at, { sides });
  kit.rod(
    "gloss",
    "#ffcb5c",
    radius * 0.8,
    0.02,
    [at[0], at[1] + thick / 2, at[2]],
    { sides },
  );
};

const loans: Build = (kit) => {
  // A bank with its columns, and money that stands in front of it.
  for (let i = 0; i < 3; i++)
    kit.box(
      "matte",
      "#ddd3c0",
      [3.9 - i * 0.22, 0.16, 3.1 - i * 0.22],
      [0, 0.08 + i * 0.16, 0],
    );
  kit.box("matte", "#e9dfcd", [3.0, 1.8, 2.0], [0, 1.36, -0.25]);
  kit.box("matte", INK.deep, [0.8, 1.35, 0.08], [0, 1.15, 0.78]);
  for (const x of [-1.42, -0.62, 0.62, 1.42]) {
    kit.box("matte", INK.white, [0.46, 0.14, 0.46], [x, 0.55, 1.12]);
    kit.rod("matte", INK.white, 0.19, 1.55, [x, 1.38, 1.12], {
      top: 0.165,
      sides: 14,
    });
    kit.box("matte", INK.white, [0.46, 0.14, 0.46], [x, 2.2, 1.12]);
  }
  for (const z of [-0.3, 0.4])
    pane(kit, [0.05, 0.85, 0.36], [1.52, 1.3, z - 0.1]);
  kit.box("matte", "#f1e7d5", [3.5, 0.66, 2.75], [0, 2.6, 0.02]);
  kit.cut(
    "matte",
    "#e4d7c0",
    [
      [-1.9, 0],
      [1.9, 0],
      [0, 0.95],
    ],
    2.85,
    { at: [0, 2.93, 0.02] },
  );
  kit.on({ at: [0, 3.27, 1.47], turn: [Math.PI / 2, 0, 0], size: 0.52 }, () =>
    coin(kit, 0.62, [0, 0, 0]),
  );
  // The big coin leans on its stack.
  for (let i = 0; i < 5; i++)
    coin(kit, 0.62, [2.28 + (i % 2) * 0.05, 0.1 + i * 0.19, -0.75]);
  for (let i = 0; i < 3; i++)
    coin(kit, 0.62, [-1.95 + (i % 2) * 0.05, 0.1 + i * 0.19, 1.95]);
  kit.on({ at: [-0.72, 0.93, 2.12], turn: [-0.12, 0.3, 0] }, () => {
    kit.on({ turn: [Math.PI / 2, 0, 0] }, () => coin(kit, 0.95, [0, 0, 0], 32));
    rupee(kit, "#a85f00", 0.98, 0.17);
  });
};

const solar: Build = (kit) => {
  kit.box("matte", "#e6d5b4", [3.8, 0.08, 3.2], [0, 0.04, 0], 0.03);
  kit.box("matte", INK.cream, [3.1, 1.75, 2.1], [0, 0.88, 0.3]);
  kit.box("gloss", INK.deep, [0.56, 0.95, 0.06], [-0.95, 0.5, 1.36]);
  pane(kit, [0.95, 0.5, 0.06], [0.55, 0.58, 1.35]);
  pane(kit, [0.06, 0.6, 0.9], [1.55, 0.95, 0.35]);
  // The whole roof is panels, tipped toward us and the sun.
  kit.on({ at: [0, 2.45, 0.05], turn: [0.56, 0, 0] }, () => {
    kit.box("matte", INK.white, [3.75, 0.14, 3.0], [0, 0, 0], 0.03);
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 3; j++) {
        const x = -1.35 + i * 0.9;
        const z = -0.94 + j * 0.94;
        kit.box("glass", "#1e55b8", [0.84, 0.05, 0.87], [x, 0.09, z]);
        for (const s of [-1, 1])
          kit.box(
            "matte",
            "#8fb6ec",
            [0.018, 0.012, 0.85],
            [x + s * 0.14, 0.12, z],
          );
        for (const s of [-1, 1])
          kit.box(
            "matte",
            "#8fb6ec",
            [0.82, 0.012, 0.018],
            [x, 0.12, z + s * 0.15],
          );
      }
  });
  for (const x of [-1.4, 1.4])
    kit.box("matte", INK.night, [0.1, 1.5, 0.1], [x, 2.4, -1.0]);
  kit.on({ at: [1.75, 4.35, -0.8] }, () => {
    kit.ball("glow", kit.dark ? "#ffc23d" : "#ffb71f", 0.5, [0, 0, 0], 16);
    for (let i = 0; i < 10; i++)
      kit.on({ turn: [0, 0.5, (i / 10) * Math.PI * 2] }, () =>
        kit.box("glow", "#ffb21c", [0.09, 0.3, 0.09], [0, 0.82, 0]),
      );
  });
};

const software: Build = (kit) => {
  const shell = "#d5dde4";
  kit.box("gloss", shell, [4.1, 0.24, 2.7], [0, 0.16, 0.45], 0.07);
  for (let row = 0; row < 4; row++)
    for (let i = 0; i < 11; i++)
      kit.box(
        "matte",
        INK.night,
        [0.27, 0.05, 0.25],
        [-1.65 + i * 0.33, 0.3, -0.35 + row * 0.32],
      );
  kit.box("matte", "#b7c3cc", [1.3, 0.02, 0.6], [0, 0.29, 1.4]);
  kit.on({ at: [0, 0.2, -0.92], turn: [-0.2, 0, 0] }, () => {
    kit.box("gloss", shell, [4.1, 3.0, 0.16], [0, 1.55, 0], 0.07);
    kit.box("glass", "#0d1b20", [3.84, 2.74, 0.03], [0, 1.55, 0.08]);
    // Lines of code, in a program's colours.
    const lines: readonly (readonly [number, number, string])[] = [
      [0, 1.2, "#2dd4bf"],
      [0.35, 0.9, "#ffb23e"],
      [0.35, 1.9, "#5ea9f5"],
      [0.7, 1.2, "#ff7a55"],
      [0.35, 0.7, "#a58bff"],
      [0, 0.5, "#2dd4bf"],
    ];
    lines.forEach(([indent, long, colour], i) => {
      const y = 2.0 - i * 0.3;
      kit.box(
        "glow",
        colour,
        [long, 0.13, 0.03],
        [-1.6 + indent + long / 2, y, 0.11],
      );
      if (i % 2 === 0)
        kit.box(
          "glow",
          "#dfeaf0",
          [0.55, 0.13, 0.03],
          [-1.6 + indent + long + 0.42, y, 0.11],
        );
    });
  });
};

const marketing: Build = (kit) => {
  kit.box("gloss", INK.deep, [3.5, 0.95, 2.6], [0, 0.48, 0.22], 0.08);
  kit.box("gloss", INK.teal, [3.7, 0.14, 2.8], [0, 1.0, 0.22], 0.05);
  kit.rod("gloss", INK.night, 0.17, 1.0, [-0.5, 1.5, 0.1]);
  // Seen from the side, mouth to the right: the outline everybody knows.
  kit.on({ at: [-0.35, 2.75, 0.1], turn: [0, 0.06, 0.24], size: 1.28 }, () => {
    kit.lathe(
      "gloss",
      INK.coral,
      [
        [0.32, -1.15],
        [0.4, -0.7],
        [0.52, -0.15],
        [0.78, 0.5],
        [1.12, 1.0],
        [1.17, 1.03],
        [1.1, 1.05],
        [0.72, 0.5],
        [0.44, -0.15],
        [0.28, -0.6],
        [0, -0.62],
      ],
      { turn: [0, 0, -Math.PI / 2] },
      24,
    );
    kit.ring("gloss", INK.white, 1.14, 0.09, {
      at: [1.03, 0, 0],
      turn: [0, Math.PI / 2, 0],
    });
    kit.rod("gloss", INK.white, 0.46, 0.6, [-1.3, 0, 0], {
      sides: 16,
      turn: [0, 0, Math.PI / 2],
    });
    kit.rod("gloss", INK.night, 0.33, 0.18, [-1.68, 0, 0], {
      sides: 16,
      turn: [0, 0, Math.PI / 2],
    });
    kit.box("gloss", INK.night, [0.3, 0.8, 0.28], [-0.98, -0.75, 0], 0.08);
    // The sound that leaves it, turned to where we look from.
    kit.on({ at: [0.9, 0, 0], turn: [0, 0.42, 0] }, () => {
      for (const r of [0.85, 1.25, 1.65])
        kit.ring(
          "glow",
          kit.dark ? "#ffb23e" : "#f58a12",
          r,
          0.075,
          { turn: [0, 0, -0.48] },
          0.96,
        );
    });
  });
};

const cross = (
  kit: Kit,
  size: number,
  at: readonly [number, number, number],
  finish: "gloss" | "glow" = "gloss",
) => {
  const colour = finish === "glow" ? "#2fe0c4" : INK.teal;
  kit.box(finish, colour, [size, size * 0.34, size * 0.2], at);
  kit.box(finish, colour, [size * 0.34, size, size * 0.2], at);
};

const clinic: Build = (kit) => {
  kit.box("matte", "#d3e2dd", [3.9, 0.09, 3.25], [0, 0.03, 0], 0.03);
  kit.box("matte", INK.white, [3.4, 2.1, 2.3], [0, 1.12, 0.12]);
  kit.box("matte", INK.white, [2.0, 1.5, 1.8], [0, 2.9, -0.05]);
  kit.box("gloss", INK.teal, [3.56, 0.12, 2.46], [0, 2.2, 0.12]);
  kit.box("gloss", INK.teal, [2.14, 0.12, 1.94], [0, 3.68, -0.05]);
  cross(kit, 1.15, [0, 2.96, 0.94], kit.dark ? "glow" : "gloss");
  for (const x of [-1.25, 1.25]) pane(kit, [0.62, 0.62, 0.05], [x, 0.72, 1.28]);
  pane(kit, [0.95, 0.95, 0.05], [0, 0.56, 1.28]);
  kit.box("matte", INK.night, [0.04, 0.95, 0.07], [0, 0.56, 1.29]);
  kit.box("gloss", INK.teal, [1.5, 0.1, 0.7], [0, 1.12, 1.55]);
  for (const s of [-1, 1])
    kit.rod("matte", INK.night, 0.035, 1.05, [s * 0.65, 0.55, 1.8], {
      sides: 6,
    });
  for (const y of [0.72, 1.6])
    for (const z of [-0.6, 0.1, 0.8])
      pane(kit, [0.05, 0.42, 0.4], [1.71, y, z], kit.chance() < 0.7);
  for (const z of [-0.45, 0.35])
    pane(kit, [0.05, 0.5, 0.45], [1.01, 2.95, z], true);
  ambulance(kit);
};

const wheels = (kit: Kit, xs: readonly number[], half: number, r = 0.15) => {
  for (const x of xs)
    for (const s of [-1, 1])
      kit.rod("matte", "#17191c", r, 0.1, [x, r, s * half], {
        sides: 12,
        turn: [Math.PI / 2, 0, 0],
      });
};

const ambulance: Build = (kit) =>
  kit.on({ at: [-0.75, 0.05, 2.35], turn: [0, 0.32, 0], size: 1.18 }, () => {
    kit.box("gloss", INK.white, [1.15, 0.72, 0.7], [-0.18, 0.52, 0], 0.06);
    kit.box("gloss", INK.white, [0.5, 0.46, 0.68], [0.6, 0.38, 0], 0.08);
    kit.box("glass", "#1d3a42", [0.34, 0.2, 0.7], [0.56, 0.56, 0]);
    kit.box("gloss", INK.coral, [1.6, 0.09, 0.72], [0.02, 0.32, 0]);
    kit.box("glow", "#4f9be8", [0.24, 0.1, 0.4], [0.18, 0.93, 0]);
    cross(kit, 0.34, [-0.22, 0.62, 0.34]);
    wheels(kit, [-0.42, 0.52], 0.34);
  });

const factory: Build = (kit) => {
  kit.box("matte", "#b9bdbb", [3.9, 0.09, 3.3], [0, 0.03, 0], 0.03);
  kit.box("matte", INK.cream, [3.5, 1.62, 2.4], [0, 0.86, 0.1]);
  for (let i = 0; i < 3; i++) {
    const x = -1.17 + i * 1.17;
    kit.cut(
      "gloss",
      INK.teal,
      [
        [-0.585, 0],
        [0.585, 0],
        [0.585, 0.14],
        [-0.585, 0.95],
      ],
      2.44,
      { at: [x, 1.67, 0.1] },
    );
    kit.box("matte", INK.white, [0.05, 0.98, 2.46], [x - 0.585, 2.15, 0.1]);
  }
  for (const [x, tall] of [
    [-1.3, 4.0],
    [-0.45, 3.45],
  ] as const) {
    kit.rod("gloss", INK.coral, 0.3, tall, [x, tall / 2, -1.35], {
      top: 0.22,
      sides: 14,
    });
    kit.rod("gloss", INK.white, 0.262, 0.3, [x, tall - 0.42, -1.35], {
      top: 0.25,
      sides: 14,
    });
    const puff = kit.dark ? "#9fb0b3" : "#f1f4f6";
    kit.ball("matte", puff, 0.27, [x + 0.12, tall + 0.3, -1.35], 10);
    kit.ball("matte", puff, 0.36, [x + 0.42, tall + 0.66, -1.4], 10);
    kit.ball("matte", puff, 0.24, [x + 0.8, tall + 0.86, -1.4], 10);
  }
  kit.box("matte", INK.night, [1.0, 0.92, 0.06], [-0.95, 0.55, 1.31]);
  for (let i = 0; i < 4; i++)
    kit.box(
      "matte",
      "#4c5a62",
      [0.96, 0.03, 0.07],
      [-0.95, 0.3 + i * 0.2, 1.32],
    );
  for (const x of [0.2, 0.75, 1.3])
    pane(kit, [0.42, 0.42, 0.05], [x, 0.72, 1.31]);
  for (const z of [-0.6, 0.1, 0.8])
    pane(kit, [0.05, 0.42, 0.42], [1.76, 0.85, z]);
  for (const [x, y, z, s] of [
    [-0.3, 0.27, 1.85, 0.5],
    [0.32, 0.27, 1.95, 0.5],
    [0.02, 0.75, 1.9, 0.46],
  ] as const) {
    kit.box("matte", "#cf9a62", [s, s * 0.9, s], [x, y, z], 0.02);
    kit.box("matte", "#f1d2a4", [0.1, s * 0.92, s + 0.02], [x, y, z]);
  }
};

const neutral: Build = (kit) => {
  // Somebody's own shop: a door, a window, a striped cloth.
  kit.box("matte", "#cfccc4", [3.9, 0.1, 3.2], [0, 0.05, 0], 0.03);
  kit.box("matte", INK.cream, [3.4, 2.9, 2.2], [0, 1.5, 0.1]);
  kit.box("matte", INK.white, [3.56, 0.14, 2.36], [0, 3.0, 0.1]);
  pane(kit, [1.7, 1.05, 0.06], [-0.62, 0.95, 1.21]);
  kit.box("matte", INK.night, [1.84, 0.08, 0.12], [-0.62, 0.4, 1.24]);
  kit.box("gloss", INK.deep, [0.8, 1.45, 0.06], [0.98, 0.84, 1.21]);
  pane(kit, [0.5, 0.75, 0.07], [0.98, 1.05, 1.22]);
  kit.on({ at: [0, 2.02, 1.2], turn: [0.62, 0, 0] }, () => {
    for (let i = 0; i < 8; i++) {
      const x = -1.575 + i * 0.45;
      const colour = i % 2 ? INK.white : INK.teal;
      kit.box("gloss", colour, [0.45, 0.06, 1.0], [x, 0, 0.45]);
      kit.rod("gloss", colour, 0.225, 0.06, [x, 0, 0.95], { sides: 12 });
    }
  });
  pane(kit, [0.06, 0.8, 1.1], [1.7, 1.2, 0.1]);
  for (const x of [-1.0, -0.2]) {
    kit.rod("matte", INK.coral, 0.2, 0.32, [x, 0.26, 1.72], { top: 0.26 });
    kit.ball("matte", INK.leafLight, 0.3, [x, 0.62, 1.72], 8);
  }
};

const OBJECTS: Readonly<Record<World, Build>> = {
  property,
  coaching,
  insurance,
  loans,
  solar,
  software,
  marketing,
  clinic,
  factory,
  neutral,
};

const carBody = (kit: Kit, colour: string) => {
  kit.box("gloss", colour, [1.3, 0.28, 0.62], [0, 0.29, 0], 0.09);
  kit.box("glass", "#15252a", [0.76, 0.27, 0.54], [-0.04, 0.52, 0], 0.08);
  kit.box("gloss", colour, [0.56, 0.05, 0.5], [-0.04, 0.66, 0]);
  for (const s of [-1, 1])
    kit.box("glow", "#fff0c4", [0.03, 0.08, 0.14], [0.65, 0.31, s * 0.2]);
  wheels(kit, [-0.41, 0.41], 0.29, 0.14);
};
const truck = (kit: Kit) => {
  kit.box("gloss", INK.teal, [0.5, 0.62, 0.7], [0.78, 0.5, 0], 0.06);
  kit.box("glass", "#15252a", [0.3, 0.24, 0.72], [0.9, 0.64, 0]);
  kit.box("gloss", INK.white, [1.3, 0.85, 0.76], [-0.18, 0.66, 0], 0.03);
  wheels(kit, [-0.55, 0.75], 0.36, 0.17);
};
const pencil = (kit: Kit) =>
  kit.on({ turn: [0, 0, Math.PI / 2], at: [0, 0.16, 0] }, () => {
    kit.rod("gloss", INK.amber, 0.16, 1.7, [0, 0, 0], { sides: 6 });
    kit.rod("matte", "#f3d9ae", 0.16, 0.34, [0, 1.02, 0], {
      top: 0.05,
      sides: 6,
    });
    kit.rod("matte", INK.night, 0.05, 0.1, [0, 1.24, 0], { top: 0, sides: 6 });
    kit.rod("gloss", INK.coral, 0.16, 0.2, [0, -0.95, 0], { sides: 8 });
  });
const phone = (kit: Kit) => {
  kit.box("gloss", INK.night, [0.85, 1.6, 0.13], [0, 0.85, 0], 0.06);
  kit.box("glow", "#1c8f83", [0.74, 1.42, 0.02], [0, 0.85, 0.07]);
  kit.box("glow", "#d8fff7", [0.5, 0.1, 0.02], [0, 1.3, 0.085]);
  kit.box("glow", "#ffb23e", [0.5, 0.4, 0.02], [0, 0.95, 0.085]);
};
const balloons = (kit: Kit) => {
  for (const [x, y, z, c] of [
    [-0.3, 1.7, 0, INK.violet],
    [0.25, 2.0, 0.1, INK.amber],
    [0.05, 1.45, 0.35, INK.teal],
  ] as const) {
    kit.rod("matte", INK.cream, 0.012, y, [x / 2, y / 2, z / 2], { sides: 4 });
    kit.ball("gloss", c, 0.33, [x / 2 + x * 0.6, y, z], 12);
  }
};

/** What drives up when everything is ready, one for each trade. */
const VISITORS: Readonly<Record<World, Build>> = {
  property: (kit) => carBody(kit, "#e8503a"),
  coaching: pencil,
  insurance: (kit) => carBody(kit, INK.sky),
  loans: (kit) => carBody(kit, INK.deep),
  solar: (kit) => carBody(kit, INK.white),
  software: phone,
  marketing: balloons,
  clinic: (kit) => carBody(kit, INK.amber),
  factory: truck,
  neutral: (kit) => carBody(kit, INK.coral),
};

export function buildObject(kit: Kit, world: World): void {
  kit.on({ at: PLOT }, () => OBJECTS[world](kit));
}

/** The dark board the company's name is written on. */
export function buildNameBoard(kit: Kit, world: World): void {
  const { at, width, height, turn, lean = 0 } = NAME_BOARDS[world];
  kit.on({ at, turn: [-lean, turn, 0] }, () => {
    kit.box("gloss", "#0c1f1f", [width, height, 0.12], [0, 0, -0.065], 0.05);
    if (world === "property")
      for (const x of [-1.15, 0, 1.15])
        kit.box("matte", INK.night, [0.06, 0.6, 0.06], [x, -0.5, -0.09]);
  });
}

export function buildPlate(kit: Kit): void {
  const { at, width, height, turn } = PRICE_BOARD;
  kit.on({ at: [at[0], TOP, at[2]], turn: [0, turn, 0] }, () => {
    for (const s of [-1, 1])
      kit.rod("matte", "#0f1a1b", 0.055, 0.7, [s * width * 0.3, 0.35, -0.1]);
    kit.box(
      "gloss",
      "#0c8a7e",
      [width, height, 0.17],
      [0, at[1] - TOP, -0.09],
      0.07,
    );
  });
}

/** Pegs, string and the drawn frame of what may come. */
export function buildOutline(kit: Kit): void {
  kit.on({ at: PLOT }, () => {
    kit.box("matte", "#d9b48a", [3.9, 0.08, 3.25], [0, 0.02, 0], 0.03);
    const corners = [
      [-1.75, -1.42],
      [1.75, -1.42],
      [1.75, 1.42],
      [-1.75, 1.42],
    ] as const;
    corners.forEach(([x, z], i) => {
      kit.rod("matte", "#fff6e6", 0.06, 0.58, [x, 0.29, z], { sides: 8 });
      kit.rod("gloss", INK.coral, 0.064, 0.13, [x, 0.5, z], { sides: 8 });
      const [nx, nz] = corners[(i + 1) % 4];
      const along = Math.abs(nx - x) > 0.1;
      kit.box(
        "gloss",
        INK.coral,
        along ? [3.5, 0.03, 0.03] : [0.03, 0.03, 2.84],
        [(x + nx) / 2, 0.44, (z + nz) / 2],
      );
    });
    const line = kit.dark ? "#2dd4bf" : "#0a8f82";
    const t = kit.dark ? 0.045 : 0.055;
    const [w, d, h] = [2.8, 2.2, 3.6];
    for (const sx of [-1, 1])
      for (const sz of [-1, 1])
        kit.box("glow", line, [t, h, t], [(sx * w) / 2, h / 2, (sz * d) / 2]);
    for (let level = 0; level <= 4; level++)
      for (const s of [-1, 1]) {
        const y = 0.05 + (level * h) / 4;
        kit.box("glow", line, [w, t, t], [0, y, (s * d) / 2]);
        kit.box("glow", line, [t, t, d], [(s * w) / 2, y, 0]);
      }
  });
}

export function buildStone(kit: Kit): void {
  kit.rod("matte", "#fffaf0", 0.43, 0.12, [0, 0.07, 0], {
    top: 0.4,
    sides: 20,
  });
  kit.rod("gloss", kit.dark ? "#22d3bd" : "#12b3a2", 0.31, 0.03, [0, 0.14, 0], {
    sides: 20,
  });
}

/** The good call's flag. It stands on whichever stone the company chose. */
export function buildFlag(kit: Kit): void {
  const tall = 2.3;
  kit.rod("matte", "#f6f1e7", 0.19, 0.09, [0, 0.045, 0], { sides: 14 });
  kit.rod("gloss", "#f6f1e7", 0.045, tall, [0, tall / 2, 0], { sides: 8 });
  kit.ball("gloss", "#ffcf70", 0.085, [0, tall + 0.04, 0], 8);
  kit.sheet(
    // At night the good call has a light of its own.
    kit.dark ? "glow" : "gloss",
    kit.dark ? "#f56a2c" : "#ff6f38",
    (u, v) => [
      0.04 + u * 1.02,
      tall - 0.08 - v * 0.74 - u * 0.05,
      Math.sin(u * 6.2 + v * 0.5) * 0.14 * u - u * 0.38,
    ],
    14,
    3,
  );
}

const person = (kit: Kit, stone: number, side: number, colour: string) => {
  const [x, z] = STONES[stone];
  kit.on({ at: [x + side, STONE_TOP, z - side * 0.4], size: 1.12 }, () => {
    kit.lathe(
      "gloss",
      colour,
      [
        [0, 0],
        [0.13, 0],
        [0.14, 0.04],
        [0.085, 0.2],
        [0.075, 0.36],
        [0.12, 0.46],
        [0.09, 0.53],
        [0, 0.56],
      ],
      {},
      12,
    );
    kit.ball("gloss", colour, 0.11, [0, 0.64, 0], 10);
  });
};

export function buildExtras(kit: Kit, world: World): void {
  person(kit, 1, 0.14, INK.amber);
  person(kit, 4, 0.18, "#ffffff");
  person(kit, 4, -0.18, INK.teal);
  kit.on({ at: [3.15, TOP + 0.02, -1.7], turn: [0, 0.3, 0] }, () =>
    VISITORS[world](kit),
  );
  for (const [x, z] of [
    [3.1, 2.1],
    [3.0, -0.5],
  ] as const) {
    kit.rod("matte", "#23292c", 0.035, 0.95, [x, TOP + 0.47, z], { sides: 6 });
    kit.ball(
      kit.dark ? "glow" : "gloss",
      kit.dark ? "#ffd891" : "#fff1cf",
      0.13,
      [x, TOP + 1.02, z],
      10,
    );
  }
}
