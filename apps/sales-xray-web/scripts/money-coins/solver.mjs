/**
 * Coins as rigid discs in the card's glass box, for `record.mjs` only: a phone
 * plays the recordings and never runs this. A coin is a flat disc with a
 * rounded edge, so the closest point between two coins, or a coin and a wall,
 * is exact arithmetic. Places are solved in small sub-steps (XPBD), then speed,
 * friction and spin are read back from what moved.
 */
import {
  DEEP,
  FLOOR,
  LEDGE,
  LEDGES,
  PART,
  R,
  T,
  WIDE,
  parting,
} from "../../app/dashboard/money-coins-vessel.ts";

const F = R - T; // the flat disc inside the rounded edge
const SAMPLES = 10;
const COS = Float32Array.from({ length: SAMPLES }, (_, i) =>
  Math.cos((i / SAMPLES) * Math.PI * 2),
);
const SIN = Float32Array.from({ length: SAMPLES }, (_, i) =>
  Math.sin((i / SAMPLES) * Math.PI * 2),
);
const GRAVITY = 17;
const SUB = 8;
export const DT = 1 / 60;
const H = DT / SUB;
const IT = 1 / (0.25 * R * R + 0.333 * T * T); // about a diameter
const IA = 1 / (0.5 * R * R); // about its own axis
const FRICTION = 0.5;
const BOUNCE = 0.18;
const MEETS = 4000;

export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Sim {
  constructor(most) {
    this.most = most;
    const f = (k) => new Float32Array(most * k);
    this.p = f(3);
    this.pp = f(3);
    this.q = f(4);
    this.pq = f(4);
    this.vel = f(3);
    this.w = f(3);
    this.th = f(3); // how far it turned in this sub-step
    this.n = f(3); // axis
    this.u = f(3); // two directions in its plane
    this.r = f(3);
    /** 0 away, 1 left part, 2 right part, 3 fallen through. */
    this.state = new Uint8Array(most);
    this.pairs = new Uint16Array(most * most);
    this.pairCount = 0;
    /** The touches of this sub-step: who, the arms, the way, the speed before. */
    this.who = new Int16Array(MEETS * 2);
    this.how = new Float32Array(MEETS * 10);
    this.met = 0;
    /** Set once a coin has touched something: from then on it wants to lie. */
    this.down = new Uint8Array(most);
    /** Coins that slide off as if the ledge were ice. */
    this.ice = new Uint8Array(most);
    this.lean = f(3);
    this.drag = 0;
  }

  drop(i, side, x, y, z, rnd) {
    const { p, q, vel, w } = this;
    p.set([x, y, z], i * 3);
    // Most come down flat and slide over one another; some face the glass.
    const flat = rnd() < this.flat;
    const tilt = flat ? -1.4 + (rnd() - 0.5) * 0.8 : 0.35 + (rnd() - 0.5) * 1.2;
    const yaw = (rnd() - 0.5) * 1.3;
    const roll = (rnd() - 0.5) * 1.2;
    const [a, b, c] = [tilt / 2, yaw / 2, roll / 2];
    const [s1, c1, s2, c2, s3, c3] = [
      Math.sin(a),
      Math.cos(a),
      Math.sin(b),
      Math.cos(b),
      Math.sin(c),
      Math.cos(c),
    ];
    q.set(
      [
        s1 * c2 * c3 + c1 * s2 * s3,
        c1 * s2 * c3 - s1 * c2 * s3,
        c1 * c2 * s3 + s1 * s2 * c3,
        c1 * c2 * c3 - s1 * s2 * s3,
      ],
      i * 4,
    );
    vel.set(
      [(rnd() - 0.5) * (side === 2 ? 0.5 : 0.1), -1.6 - rnd() * 0.8, 0],
      i * 3,
    );
    w.set([(rnd() - 0.5) * 7, (rnd() - 0.5) * 5, (rnd() - 0.5) * 5], i * 3);
    this.state[i] = side;
    this.axes(i);
  }

  axes(i) {
    const { q, n, u, r } = this;
    const k = i * 4;
    const j = i * 3;
    const [x, y, z, w] = [q[k], q[k + 1], q[k + 2], q[k + 3]];
    u[j] = 1 - 2 * (y * y + z * z);
    u[j + 1] = 2 * (x * y + w * z);
    u[j + 2] = 2 * (x * z - w * y);
    r[j] = 2 * (x * y - w * z);
    r[j + 1] = 1 - 2 * (x * x + z * z);
    r[j + 2] = 2 * (y * z + w * x);
    n[j] = 2 * (x * z + w * y);
    n[j + 1] = 2 * (y * z - w * x);
    n[j + 2] = 1 - 2 * (x * x + y * y);
  }

  turn(i, x, y, z) {
    const { q, th } = this;
    const k = i * 4;
    const t = i * 3;
    th[t] += x;
    th[t + 1] += y;
    th[t + 2] += z;
    const [a, b, c, d] = [q[k], q[k + 1], q[k + 2], q[k + 3]];
    let e = a + 0.5 * (x * d + y * c - z * b);
    let f = b + 0.5 * (y * d + z * a - x * c);
    let g = c + 0.5 * (z * d + x * b - y * a);
    let h = d - 0.5 * (x * a + y * b + z * c);
    const l = 1 / Math.sqrt(e * e + f * f + g * g + h * h);
    q[k] = e * l;
    q[k + 1] = f * l;
    q[k + 2] = g * l;
    q[k + 3] = h * l;
  }

  /** How little a push along `d` at arm `a` moves coin i, and the turn it gives. */
  give(i, ax, ay, az, dx, dy, dz) {
    const { n } = this;
    const j = i * 3;
    const cx = ay * dz - az * dy;
    const cy = az * dx - ax * dz;
    const cz = ax * dy - ay * dx;
    const along = (cx * n[j] + cy * n[j + 1] + cz * n[j + 2]) * (IA - IT);
    this.tx = cx * IT + along * n[j];
    this.ty = cy * IT + along * n[j + 1];
    this.tz = cz * IT + along * n[j + 2];
    return 1 + cx * this.tx + cy * this.ty + cz * this.tz;
  }

  push(i, ax, ay, az, dx, dy, dz, by) {
    this.give(i, ax, ay, az, dx, dy, dz);
    const j = i * 3;
    this.p[j] += dx * by;
    this.p[j + 1] += dy * by;
    this.p[j + 2] += dz * by;
    this.turn(i, this.tx * by, this.ty * by, this.tz * by);
  }

  /** How fast the two sides of a touch part along d. */
  parting(a, b, ax, ay, az, bx, by, bz, dx, dy, dz) {
    const { vel, w } = this;
    const i = a * 3;
    let s =
      (vel[i] + w[i + 1] * az - w[i + 2] * ay) * dx +
      (vel[i + 1] + w[i + 2] * ax - w[i] * az) * dy +
      (vel[i + 2] + w[i] * ay - w[i + 1] * ax) * dz;
    if (b < 0) return s;
    const j = b * 3;
    s -=
      (vel[j] + w[j + 1] * bz - w[j + 2] * by) * dx +
      (vel[j + 1] + w[j + 2] * bx - w[j] * bz) * dy +
      (vel[j + 2] + w[j] * by - w[j + 1] * bx) * dz;
    return s;
  }

  note(a, b, ax, ay, az, bx, by, bz, dx, dy, dz) {
    if (this.met >= MEETS) return;
    const { who, how } = this;
    const m = this.met++;
    who[m * 2] = a;
    who[m * 2 + 1] = b;
    const k = m * 10;
    how[k] = ax;
    how[k + 1] = ay;
    how[k + 2] = az;
    how[k + 3] = bx;
    how[k + 4] = by;
    how[k + 5] = bz;
    how[k + 6] = dx;
    how[k + 7] = dy;
    how[k + 8] = dz;
    how[k + 9] = this.parting(a, b, ax, ay, az, bx, by, bz, dx, dy, dz);
  }

  /** Coming out of one another is no speed of its own: only a real knock
   *  bounces, a little. */
  settle() {
    const { who, how, vel, w } = this;
    for (let m = 0; m < this.met; m++) {
      const a = who[m * 2];
      const b = who[m * 2 + 1];
      const k = m * 10;
      const ax = how[k];
      const ay = how[k + 1];
      const az = how[k + 2];
      const bx = how[k + 3];
      const by = how[k + 4];
      const bz = how[k + 5];
      const dx = how[k + 6];
      const dy = how[k + 7];
      const dz = how[k + 8];
      const now = this.parting(a, b, ax, ay, az, bx, by, bz, dx, dy, dz);
      const want = how[k + 9] < -0.6 ? -how[k + 9] * BOUNCE : 0;
      const more = want - now;
      if (now <= 0 && want === 0 && more < 1e-4) continue;
      const wa = this.give(a, ax, ay, az, dx, dy, dz);
      const tax = this.tx;
      const tay = this.ty;
      const taz = this.tz;
      const wb = b < 0 ? 0 : this.give(b, bx, by, bz, dx, dy, dz);
      const by2 = more / (wa + wb);
      const i = a * 3;
      vel[i] += dx * by2;
      vel[i + 1] += dy * by2;
      vel[i + 2] += dz * by2;
      w[i] += tax * by2;
      w[i + 1] += tay * by2;
      w[i + 2] += taz * by2;
      if (b < 0) continue;
      const j = b * 3;
      vel[j] -= dx * by2;
      vel[j + 1] -= dy * by2;
      vel[j + 2] -= dz * by2;
      w[j] -= this.tx * by2;
      w[j + 1] -= this.ty * by2;
      w[j + 2] -= this.tz * by2;
    }
  }

  /** Coin i, at arm a, is `deep` inside something fixed that pushes along d. */
  fixed(i, ax, ay, az, dx, dy, dz, deep) {
    if (dy > 0.5) this.down[i] = 1;
    this.note(i, -1, ax, ay, az, 0, 0, 0, dx, dy, dz);
    const w = this.give(i, ax, ay, az, dx, dy, dz);
    const by = Math.min(deep, 0.02) / w;
    this.push(i, ax, ay, az, dx, dy, dz, by);
    // Friction: hold back what slid along the wall in this sub-step.
    const j = i * 3;
    const { p, pp, th } = this;
    const sx = p[j] - pp[j] + th[j + 1] * az - th[j + 2] * ay;
    const sy = p[j + 1] - pp[j + 1] + th[j + 2] * ax - th[j] * az;
    const sz = p[j + 2] - pp[j + 2] + th[j] * ay - th[j + 1] * ax;
    const away = sx * dx + sy * dy + sz * dz;
    const [fx, fy, fz] = [sx - away * dx, sy - away * dy, sz - away * dz];
    const slid = Math.sqrt(fx * fx + fy * fy + fz * fz);
    if (slid < 1e-7) return;
    const wf = this.give(i, ax, ay, az, fx / slid, fy / slid, fz / slid);
    const hold = Math.min(slid / wf, (this.ice[i] ? 0.02 : FRICTION) * by);
    this.push(i, ax, ay, az, -fx / slid, -fy / slid, -fz / slid, hold);
  }

  /** The deepest points of coin i against a plane through c facing d. */
  plane(i, cx, cy, cz, dx, dy, dz) {
    const { p, n } = this;
    const j = i * 3;
    const far = (p[j] - cx) * dx + (p[j + 1] - cy) * dy + (p[j + 2] - cz) * dz;
    if (far > R) return;
    const a = dx * n[j] + dy * n[j + 1] + dz * n[j + 2];
    // Straight down the plane, in the coin.
    let ex = -dx + a * n[j];
    let ey = -dy + a * n[j + 1];
    let ez = -dz + a * n[j + 2];
    const l = Math.sqrt(ex * ex + ey * ey + ez * ez);
    if (far > F * l + T) return;
    const [mx, my, mz] = [-dx * T, -dy * T, -dz * T];
    if (l > 0.04) {
      ex *= F / l;
      ey *= F / l;
      ez *= F / l;
      this.fixed(i, ex + mx, ey + my, ez + mz, dx, dy, dz, -(far - F * l - T));
    }
    if (l < 0.5) {
      // Nearly flat on it: three more points, so it lies still.
      const { u, r } = this;
      for (let k = 0; k < SAMPLES; k += 3) {
        const [c, s] = [COS[k] * F, SIN[k] * F];
        const x = u[j] * c + r[j] * s;
        const y = u[j + 1] * c + r[j + 1] * s;
        const z = u[j + 2] * c + r[j + 2] * s;
        const d =
          (p[j] + x - cx) * dx +
          (p[j + 1] + y - cy) * dy +
          (p[j + 2] + z - cz) * dz -
          T;
        if (d < 0) this.fixed(i, x + mx, y + my, z + mz, dx, dy, dz, -d);
      }
    }
  }

  /** Coin i against a bar along z (a shelf's edge, the parting), by its rim. */
  bar(i, x0, y0, x1, y1, half) {
    const { p, u, r } = this;
    const j = i * 3;
    const [bx, by] = [x1 - x0, y1 - y0];
    const ll = bx * bx + by * by;
    const near = Math.max(
      0,
      Math.min(1, ((p[j] - x0) * bx + (p[j + 1] - y0) * by) / ll),
    );
    const gx = p[j] - x0 - bx * near;
    const gy = p[j + 1] - y0 - by * near;
    if (gx * gx + gy * gy > (R + half) ** 2) return;
    const reach = half + T;
    for (let k = -1; k < SAMPLES; k++) {
      const c = k < 0 ? 0 : COS[k] * F;
      const s = k < 0 ? 0 : SIN[k] * F;
      const ax = u[j] * c + r[j] * s;
      const ay = u[j + 1] * c + r[j + 1] * s;
      const az = u[j + 2] * c + r[j + 2] * s;
      const px = p[j] + ax;
      const py = p[j + 1] + ay;
      const t = Math.max(
        0,
        Math.min(1, ((px - x0) * bx + (py - y0) * by) / ll),
      );
      let dx = px - x0 - bx * t;
      let dy = py - y0 - by * t;
      let d = Math.sqrt(dx * dx + dy * dy);
      if (d >= reach) continue;
      if (d < 1e-5) [dx, dy, d] = [gx, gy, Math.hypot(gx, gy) || 1];
      dx /= d;
      dy /= d;
      this.fixed(i, ax - dx * T, ay - dy * T, az, dx, dy, 0, reach - d);
    }
  }

  statics(i) {
    const { p, state } = this;
    const j = i * 3;
    const side = state[i];
    const d = DEEP / 2;
    if (side === 3) return;
    this.plane(i, 0, 0, -d, 0, 0, 1);
    this.plane(i, 0, 0, d, 0, 0, -1);
    if (side === 1) this.plane(i, -WIDE / 2, 0, 0, 1, 0, 0);
    else {
      this.plane(i, WIDE / 2, 0, 0, -1, 0, 0);
      this.plane(i, 0, FLOOR, 0, 0, 1, 0);
    }
    // The parting: the flat that touches its curve at this height.
    const y = Math.max(0, p[j + 1]);
    const slope = (parting(y + 0.04) - parting(y - 0.04)) / 0.08;
    const l = 1 / Math.sqrt(1 + slope * slope);
    const s = side === 1 ? -1 : 1;
    this.plane(i, parting(y) + s * PART * 1.2, y, 0, s * l, -s * slope * l, 0);
    if (side === 1)
      for (const { x0, y0, x1, y1 } of LEDGES)
        this.bar(i, x0, y0 - LEDGE, x1, y1 - LEDGE, LEDGE);
  }

  touch(a, b, ax, ay, az, bx, by, bz, dx, dy, dz, deep) {
    if (dy > 0.4) this.down[a] = 1;
    else if (dy < -0.4) this.down[b] = 1;
    this.note(a, b, ax, ay, az, bx, by, bz, dx, dy, dz);
    const wa = this.give(a, ax, ay, az, dx, dy, dz);
    const wb = this.give(b, bx, by, bz, dx, dy, dz);
    const by2 = Math.min(deep, 0.016) / (wa + wb);
    this.push(a, ax, ay, az, dx, dy, dz, by2);
    this.push(b, bx, by, bz, -dx, -dy, -dz, by2);
    const { p, pp, th } = this;
    const i = a * 3;
    const j = b * 3;
    let sx =
      p[i] -
      pp[i] +
      th[i + 1] * az -
      th[i + 2] * ay -
      (p[j] - pp[j] + th[j + 1] * bz - th[j + 2] * by);
    let sy =
      p[i + 1] -
      pp[i + 1] +
      th[i + 2] * ax -
      th[i] * az -
      (p[j + 1] - pp[j + 1] + th[j + 2] * bx - th[j] * bz);
    let sz =
      p[i + 2] -
      pp[i + 2] +
      th[i] * ay -
      th[i + 1] * ax -
      (p[j + 2] - pp[j + 2] + th[j] * by - th[j + 1] * bx);
    const away = sx * dx + sy * dy + sz * dz;
    sx -= away * dx;
    sy -= away * dy;
    sz -= away * dz;
    const slid = Math.sqrt(sx * sx + sy * sy + sz * sz);
    if (slid < 1e-7) return;
    sx /= slid;
    sy /= slid;
    sz /= slid;
    const fa = this.give(a, ax, ay, az, sx, sy, sz);
    const fb = this.give(b, bx, by, bz, sx, sy, sz);
    const hold = Math.min(
      slid / (fa + fb),
      (this.ice[a] || this.ice[b] ? 0.02 : FRICTION) * by2,
    );
    this.push(a, ax, ay, az, -sx, -sy, -sz, hold);
    this.push(b, bx, by, bz, sx, sy, sz, hold);
  }

  /** The point of coin b's flat disc nearest to (x, y, z), into this.c*. */
  near(b, x, y, z) {
    const { p, n } = this;
    const j = b * 3;
    let ex = x - p[j];
    let ey = y - p[j + 1];
    let ez = z - p[j + 2];
    const h = ex * n[j] + ey * n[j + 1] + ez * n[j + 2];
    ex -= h * n[j];
    ey -= h * n[j + 1];
    ez -= h * n[j + 2];
    const l = Math.sqrt(ex * ex + ey * ey + ez * ez);
    if (l > F) {
      ex *= F / l;
      ey *= F / l;
      ez *= F / l;
    }
    this.cx = p[j] + ex;
    this.cy = p[j + 1] + ey;
    this.cz = p[j + 2] + ez;
  }

  meet(a, b, px, py, pz) {
    // (px, py, pz) lies in a's flat disc.
    this.near(b, px, py, pz);
    let dx = px - this.cx;
    let dy = py - this.cy;
    let dz = pz - this.cz;
    let d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d >= 2 * T) return;
    const { p, n } = this;
    const [i, j] = [a * 3, b * 3];
    if (d < 0.004) {
      // Right through: out along b's face, to the side a's middle is on.
      const s =
        (p[i] - p[j]) * n[j] +
          (p[i + 1] - p[j + 1]) * n[j + 1] +
          (p[i + 2] - p[j + 2]) * n[j + 2] <
        0
          ? -1
          : 1;
      dx = n[j] * s;
      dy = n[j + 1] * s;
      dz = n[j + 2] * s;
      d = Math.max(d, 1e-4);
    } else {
      dx /= d;
      dy /= d;
      dz /= d;
    }
    this.touch(
      a,
      b,
      px - dx * T - p[i],
      py - dy * T - p[i + 1],
      pz - dz * T - p[i + 2],
      this.cx + dx * T - p[j],
      this.cy + dy * T - p[j + 1],
      this.cz + dz * T - p[j + 2],
      dx,
      dy,
      dz,
      2 * T - d,
    );
  }

  coins(a, b) {
    const { p, u, r } = this;
    const [i, j] = [a * 3, b * 3];
    const gx = p[i] - p[j];
    const gy = p[i + 1] - p[j + 1];
    const gz = p[i + 2] - p[j + 2];
    if (gx * gx + gy * gy + gz * gz > 4 * R * R) return;
    // The two nearest points of the discs, by going back and forth.
    let [x, y, z] = [p[i], p[i + 1], p[i + 2]];
    for (let k = 0; k < 5; k++) {
      this.near(b, x, y, z);
      [x, y, z] = [this.cx, this.cy, this.cz];
      this.near(a, x, y, z);
      [x, y, z] = [this.cx, this.cy, this.cz];
    }
    this.near(b, x, y, z);
    if (
      (x - this.cx) ** 2 + (y - this.cy) ** 2 + (z - this.cz) ** 2 >
      4 * T * T
    )
      return;
    this.meet(a, b, x, y, z);
    for (let k = 0; k < SAMPLES; k += 2) {
      const [c, s] = [COS[k] * F, SIN[k] * F];
      this.meet(
        a,
        b,
        p[i] + u[i] * c + r[i] * s,
        p[i + 1] + u[i + 1] * c + r[i + 1] * s,
        p[i + 2] + u[i + 2] * c + r[i + 2] * s,
      );
      this.meet(
        b,
        a,
        p[j] + u[j] * c + r[j] * s,
        p[j + 1] + u[j + 1] * c + r[j + 1] * s,
        p[j + 2] + u[j + 2] * c + r[j + 2] * s,
      );
    }
  }

  step() {
    const { most, p, pp, q, pq, vel, w, th, state } = this;
    // Who can meet whom in this step.
    this.pairCount = 0;
    for (let a = 0; a < most; a++) {
      if (!state[a] || state[a] === 3) continue;
      for (let b = a + 1; b < most; b++) {
        if (state[b] !== state[a]) continue;
        const [i, j] = [a * 3, b * 3];
        const d =
          (p[i] - p[j]) ** 2 +
          (p[i + 1] - p[j + 1]) ** 2 +
          (p[i + 2] - p[j + 2]) ** 2;
        if (d < (2 * R + 0.12) ** 2) {
          this.pairs[this.pairCount++] = a;
          this.pairs[this.pairCount++] = b;
        }
      }
    }
    const still = Math.exp(-(0.35 + this.drag) * H);
    const calm = Math.exp(-(1.6 + this.drag * 1.3) * H);
    for (let sub = 0; sub < SUB; sub++) {
      for (let i = 0; i < most; i++) {
        if (!state[i]) continue;
        const j = i * 3;
        pp[j] = p[j];
        pp[j + 1] = p[j + 1];
        pp[j + 2] = p[j + 2];
        const k = i * 4;
        pq[k] = q[k];
        pq[k + 1] = q[k + 1];
        pq[k + 2] = q[k + 2];
        pq[k + 3] = q[k + 3];
        vel[j + 1] -= GRAVITY * H;
        if (this.down[i] && state[i] !== 3) {
          // A coin that has landed lies down, on the face it is nearer to.
          const { n, lean } = this;
          const s = n[j + 1] < 0 ? -1 : 1;
          const [lx, ly, lz] = [lean[j] * s, lean[j + 1] * s, lean[j + 2] * s];
          const k = this.lay * H;
          w[j] += (n[j + 1] * lz - n[j + 2] * ly) * k;
          w[j + 1] += (n[j + 2] * lx - n[j] * lz) * k;
          w[j + 2] += (n[j] * ly - n[j + 1] * lx) * k;
        }
        p[j] += vel[j] * H;
        p[j + 1] += vel[j + 1] * H;
        p[j + 2] += vel[j + 2] * H;
        th[j] = 0;
        th[j + 1] = 0;
        th[j + 2] = 0;
        this.turn(i, w[j] * H, w[j + 1] * H, w[j + 2] * H);
        this.axes(i);
      }
      this.met = 0;
      for (let k = 0; k < this.pairCount; k += 2)
        this.coins(this.pairs[k], this.pairs[k + 1]);
      for (let i = 0; i < most; i++) if (state[i]) this.statics(i);
      for (let i = 0; i < most; i++) {
        if (!state[i]) continue;
        const j = i * 3;
        const k = i * 4;
        const free = state[i] === 3;
        const f = free ? 1 : still;
        const g = free ? 1 : calm;
        for (let c = 0; c < 3; c++) {
          const s = ((p[j + c] - pp[j + c]) / H) * f;
          vel[j + c] = Math.max(-5.5, Math.min(5.5, s));
        }
        // The turn from before to now, as a speed.
        const [ax, ay, az, aw] = [-pq[k], -pq[k + 1], -pq[k + 2], pq[k + 3]];
        const [bx, by, bz, bw] = [q[k], q[k + 1], q[k + 2], q[k + 3]];
        const x = bw * ax + bx * aw + by * az - bz * ay;
        const y = bw * ay - bx * az + by * aw + bz * ax;
        const z = bw * az + bx * ay - by * ax + bz * aw;
        const o = bw * aw - bx * ax - by * ay - bz * az;
        const m = ((o < 0 ? -2 : 2) / H) * g;
        w[j] = Math.max(-16, Math.min(16, x * m));
        w[j + 1] = Math.max(-16, Math.min(16, y * m));
        w[j + 2] = Math.max(-16, Math.min(16, z * m));
        this.axes(i);
      }
      this.settle();
    }
    for (let i = 0; i < most; i++) {
      const y = p[i * 3 + 1];
      if (state[i] === 1 && y < 0.12) state[i] = 3;
      else if (state[i] === 3 && y < -0.3) state[i] = 0;
    }
  }

  /** The fastest thing still in the vessel. */
  speed() {
    let most = 0;
    for (let i = 0; i < this.most; i++) {
      if (!this.state[i]) continue;
      const j = i * 3;
      most = Math.max(
        most,
        Math.hypot(this.vel[j], this.vel[j + 1], this.vel[j + 2]),
        Math.hypot(this.w[j], this.w[j + 1], this.w[j + 2]) * R,
      );
    }
    return most;
  }
}
