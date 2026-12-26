/**
 * Records the falling coins of "Money in your leads": every pile the card can
 * show is let fall many times, and the fall that ends best is kept.
 *   node scripts/money-coins/record.mjs [--search [--tries 900]] [name...]
 * The best of about a thousand are in KEPT; --search looks again.
 * Names: left-<2..8> (the ledges, with the one or two that slide off), through
 * (straight through the opening), right-<3..14>. Without a name it makes all.
 * Then make the stills again (stills.mjs), and after a change of either give
 * the folder a new name here, there and in app/dashboard/money-coins.tsx.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  FALL_S,
  FLOOR,
  HOLE,
  LEFT_MOST,
  PART,
  R,
  RATE,
  RIGHT_MOST,
  ROOM,
  STAY_MOST,
  T,
  WIDE,
  parting,
  slipOf,
} from "../../app/dashboard/money-coins-vessel.ts";
import { DT, Sim, random } from "./solver.mjs";

const args = process.argv.slice(2);
const at = args.indexOf("--tries");
const tries = at < 0 ? 200 : Number(args[at + 1]);
const asked = args.filter((a, i) => !a.startsWith("--") && i !== at + 1);
const out = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../public/home-fx/coins-v1",
);
mkdirSync(out, { recursive: true });

const TOP = 1.78;
/** The clock slows from here and stands from there. */
const SLOW_AT = 1.6;
const STILL_AT = 2.15;
const EYE = [0, 0.51, 0.86];

/** The fall of each pile that ended best. */
const KEPT = {
  "left-2": 662,
  "left-3": 659,
  "left-4": 829,
  "left-5": 418,
  "left-6": 321,
  "left-7": 453,
  "left-8": 852,
  "right-3": 1377,
  "right-4": 859,
  "right-5": 446,
  "right-6": 884,
  "right-7": 33,
  "right-8": 354,
  "right-9": 627,
  "right-10": 519,
  "right-11": 159,
  "right-12": 321,
  "right-13": 455,
  "right-14": 824,
};

/** One fall: who comes when and where, then the box does the rest. */
function fall(kind, count, seed) {
  const rnd = random(seed);
  const slip = kind === "left" ? slipOf(count) : 0;
  const most = count + slip;
  const sim = new Sim(most);
  sim.lay = 260;
  // Most come down flat and slide over one another; some face the glass.
  sim.flat = count > 10 ? 0.94 : 0.8;
  const side = kind === "right" ? 2 : 1;
  const inner = parting(0.3);
  const coins = Array.from({ length: most }, (_, i) => {
    const lean = 0.02 + rnd() * 0.2;
    const about = (rnd() - 0.35) * 2.4;
    sim.lean.set(
      [Math.sin(about) * lean, Math.cos(lean), Math.cos(about) * lean],
      i * 3,
    );
    if (kind === "left") {
      // One ledge and the other; what slides off comes last, on top.
      const right = (i + (seed & 1)) % 2;
      const [from, to] = right
        ? [HOLE.to + 0.1, inner - PART - R + 0.02]
        : [-WIDE / 2 + R + 0.01, HOLE.from - 0.1];
      return {
        when: 0.05 + (i / most) * 0.62 + rnd() * 0.05,
        x: from + (to - from) * rnd(),
        z: (rnd() - 0.5) * 0.06,
        right,
      };
    }
    const [from, to] = [inner + PART + R + 0.03, WIDE / 2 - R - 0.03];
    // Toward the middle, so it is a pile and not a floor.
    const u = 0.5 + (rnd() + rnd() - 1) * (count < 7 ? 0.42 : 0.5);
    return {
      when: 0.1 + (i / count) * Math.min(0.85, count * 0.08) + rnd() * 0.03,
      x: from + (to - from) * u,
      z: (rnd() - 0.5) * 0.08,
    };
  });
  const pictures = Array.from({ length: most }, () => ({ first: -1, all: [] }));
  const steps = Math.round(FALL_S / DT);
  const every = Math.round(1 / RATE / DT);
  let moved = 0;
  let rest = 0;
  let clock = 0;
  let sent = 0;
  let wrong = 0;
  for (let step = 0; step <= steps; step += 1) {
    const now = step * DT;
    while (sent < most && coins[sent].when <= now) {
      const { x, z } = coins[sent];
      sim.drop(sent, side, x, TOP, z, rnd);
      sent += 1;
    }
    // What slides off: the ledge lets go of it.
    for (let i = count; i < most; i += 1) {
      const go = 1.12 + (i - count) * 0.2;
      if (now < go || sim.state[i] !== 1) continue;
      sim.ice[i] = 1;
      const j = i * 3;
      sim.vel[j] += (coins[i].right ? -1 : 1) * 7.5 * DT;
    }
    const quiet = Math.max(0, now - (slip ? 1.55 : 1.2));
    sim.drag = Math.min(80, quiet * quiet * 260);
    if (step % every === 0)
      for (let i = 0; i < most; i += 1) {
        if (!sim.state[i]) continue;
        const one = pictures[i];
        if (one.first < 0) one.first = step / every;
        one.all.push([
          ...sim.p.subarray(i * 3, i * 3 + 3),
          ...sim.q.subarray(i * 4, i * 4 + 4),
        ]);
      }
    // Weight comes to rest: from here the box's own clock runs out, so what is
    // left of any movement ends with it and nothing creeps.
    const u = Math.min(1, Math.max(0, (now - SLOW_AT) / (STILL_AT - SLOW_AT)));
    const before = clock;
    clock += (1 - u) * (1 - u);
    if (Math.floor(clock) === Math.floor(before) && u > 0) continue;
    sim.step();
    for (let i = 0; i < count; i += 1) {
      const j = i * 3;
      const speed = Math.max(
        Math.hypot(sim.vel[j], sim.vel[j + 1], sim.vel[j + 2]),
        Math.hypot(sim.w[j], sim.w[j + 1], sim.w[j + 2]) * R,
      );
      if (!sim.state[i]) continue;
      if (speed > 0.06) moved = now;
      if (now > STILL_AT - 0.25) rest = Math.max(rest, speed);
      if (sent === most && sim.state[i] !== side) wrong += 1;
    }
  }
  return { sim, pictures, moved, rest, wrong, most };
}

/** Those that fall straight through: two lanes in front of the ledges, facing
 *  the eye, so none ever runs into another or into a coin that lies there. */
function through(count) {
  const rnd = random(11);
  const pictures = Array.from({ length: count }, (_, i) => {
    const when = 0.08 + i * 0.056;
    const [x, z] = [HOLE.x + (rnd() - 0.5) * 0.13, i % 2 ? 0.236 : 0.165];
    const [drift, push] = [(rnd() - 0.5) * 0.08, 2.3 + rnd() * 0.2];
    const [spin, from] = [(rnd() - 0.5) * 5, rnd() * 6];
    const [nod, shake, beat] = [rnd() * 6, rnd() * 6, 7 + rnd() * 4];
    const first = Math.ceil(when * RATE);
    const all = [];
    for (let frame = first; ; frame += 1) {
      const t = frame / RATE - when;
      const y = TOP - push * t - 7.5 * t * t;
      const [a, b, c] = [
        Math.sin(nod + t * beat) * 0.14 - 0.12,
        Math.sin(shake + t * beat * 0.8) * 0.2,
        (from + spin * t) / 2,
      ];
      // Nod, then shake, then its own spin.
      const [s1, c1, s2, c2] = [
        Math.sin(a),
        Math.cos(a),
        Math.sin(b),
        Math.cos(b),
      ];
      const [s3, c3] = [Math.sin(c), Math.cos(c)];
      const [x0, y0, z0, w0] = [s1 * c2, c1 * s2, s1 * s2, c1 * c2];
      all.push([
        x + drift * t,
        y,
        z,
        x0 * c3 + y0 * s3,
        y0 * c3 - x0 * s3,
        z0 * c3 + w0 * s3,
        w0 * c3 - z0 * s3,
      ]);
      if (y < -0.3) break;
    }
    return { first, all };
  });
  return {
    pictures,
    sim: { state: [] },
    moved: 0,
    cost: 0,
    seed: 1,
    free: true,
  };
}

/** Lower is better; null is a fall that must not be shown. */
function judge(kind, count, { sim, moved, rest, wrong, most }) {
  const { p, n, state } = sim;
  for (let i = count; i < most; i += 1) if (state[i]) return null;
  if (wrong || rest > 0.12) return null;
  let cost = Math.max(0, moved - 1.7) * 2;
  let middle = 0;
  let seen = 0;
  let open = 0;
  const highs = [];
  for (let i = 0; i < count; i += 1) {
    const j = i * 3;
    const flat = Math.abs(n[j + 1]);
    if (flat < 0.8) return null;
    const rim = Math.sqrt(1 - flat * flat) * R + T;
    // As the eye above sees it: what stands behind stands higher.
    if (p[j + 1] + rim - p[j + 2] * 0.45 > ROOM + 0.02) return null;
    if (kind === "right" && p[j + 1] < FLOOR) return null;
    cost += Math.max(0, 0.93 - flat) * 1.2;
    middle += p[j] / count;
    highs.push(p[j + 1]);
    let covered = 0;
    for (let b = 0; b < count; b += 1) {
      if (b === i) continue;
      const k = b * 3;
      const far = Math.hypot(p[k] - p[j], p[k + 2] - p[j + 2]);
      if (p[k + 1] > p[j + 1] && far < R * 1.5) covered = 1;
      // Two in one place.
      if (far < 0.05 && Math.abs(p[k + 1] - p[j + 1]) < T * 1.4) cost += 0.6;
    }
    if (!covered) {
      const s = n[j + 1] < 0 ? -1 : 1;
      seen += Math.max(0, s * (n[j + 1] * EYE[1] + n[j + 2] * EYE[2]));
      open += 1;
    }
  }
  cost -= (seen / open) * 2.2;
  if (kind === "right") {
    const want = (parting(0.2) + WIDE / 2) / 2;
    cost += Math.abs(middle - want) * 3;
    // A heap: its top near its middle.
    const top = highs.indexOf(Math.max(...highs));
    cost += Math.abs(p[top * 3] - middle) * 0.8;
    cost -= Math.max(...highs) * (count > 6 ? 0.7 : 0.25);
  } else {
    // Neither ledge is bare, and they are not twins.
    const right = Array.from({ length: count }, (_, i) => i).filter(
      (i) => p[i * 3] > HOLE.x,
    ).length;
    if (!right || right === count) return null;
    cost += Math.abs(Math.abs(count - 2 * right) - (count % 2 ? 1 : 2)) * 0.4;
  }
  return cost;
}

/** Struck round, a coin's sign may stand any way: turned about its own axis,
 *  the same in every picture, so that at rest it can be read. */
function upright(all, rnd) {
  const end = all.at(-1);
  const [, , , x, y, z, w] = end;
  const side = [2 * (x * y + w * z), 2 * (x * z - w * y)];
  const up = [1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
  // Up on the screen: a little up, mostly away.
  const see = ([a, b]) => a * 0.85 - b * 0.5;
  const turn = Math.atan2(-see(side), see(up)) + (rnd() - 0.5) * 0.5;
  const [hs, hc] = [Math.sin(turn / 2), Math.cos(turn / 2)];
  return all.map(([px, py, pz, a, b, c, d]) => [
    px,
    py,
    pz,
    a * hc + b * hs,
    b * hc - a * hs,
    c * hc + d * hs,
    d * hc - c * hs,
  ]);
}

function write(name, { pictures, sim, free }, seed) {
  const rnd = random(seed + 9);
  const head = [pictures.length];
  const body = [];
  for (const [i, { first, all }] of pictures.entries()) {
    let kept = free ? all : upright(all, rnd);
    // Once it lies still it needs no more pictures, all of them the last one.
    const end = kept.at(-1);
    let count = kept.length;
    while (
      count > 1 &&
      kept[count - 2].every((v, k) => Math.abs(v - end[k]) < 0.0012)
    )
      count -= 1;
    kept = [...kept.slice(0, count - 1), end];
    // What fell through is gone, not lying under the box.
    if (!sim.state[i]) {
      kept.push([end[0], -3.9, ...end.slice(2)]);
      count += 1;
    }
    head.push(first, count);
    for (const one of kept)
      body.push(
        ...one.slice(0, 3).map((v) => Math.round(v * 8192)),
        ...one.slice(3).map((v) => Math.round(v * 32767)),
      );
  }
  const file = Int16Array.from([...head, ...body]);
  // Numbers in a JSON list: the phone apps take only plain web files.
  writeFileSync(join(out, `${name}.json`), `${JSON.stringify([...file])}\n`);
  return file.byteLength;
}

const jobs = [
  ...Array.from({ length: STAY_MOST - 1 }, (_, i) => ["left", i + 2]),
  ["through", LEFT_MOST - STAY_MOST - slipOf(STAY_MOST)],
  ...Array.from({ length: RIGHT_MOST - 2 }, (_, i) => ["right", i + 3]),
];
for (const [kind, count] of jobs) {
  const name = kind === "through" ? kind : `${kind}-${count}`;
  if (asked.length && !asked.includes(name)) continue;
  let best = kind === "through" ? through(count) : null;
  let fit = 0;
  const seeds =
    best || (KEPT[name] && !args.includes("--search"))
      ? [KEPT[name]].filter(Boolean)
      : Array.from({ length: tries }, (_, i) => i + 1);
  for (const seed of seeds) {
    const one = fall(kind, count, seed * 7919 + count);
    const cost = judge(kind, count, one);
    if (cost === null) continue;
    fit += 1;
    if (!best || cost < best.cost) best = { ...one, cost, seed };
  }
  if (!best) {
    console.log(name, "no fall ends well");
    continue;
  }
  const size = write(name, best, best.seed);
  console.log(
    `${name}: ${fit}/${seeds.length} fit, kept ${best.seed} (${best.cost.toFixed(2)}), still at ${best.moved.toFixed(2)} s, ${size} bytes`,
  );
}
