/*
 * Draws the grains of voice-shapes.ts with the graphics chip: one shader, one
 * buffer, no library, so the first picture is there at once on a small phone.
 * The grains move from the voice to its two voices, to the moments, to the page
 * and, when the report is here, outward and away.
 */
import { fewerGrains, GRAIN } from "./voice-shapes";

/** The sheet reaches this much of the picture's height above and below it, so
 *  what flies outward at the end is never cut off in a straight line. */
export const SPILL = 0.45;

/** Everything that changes from frame to frame. */
export type VoiceFrame = {
  /** Seconds; the same clock for every stage on the page. */
  time: number;
  /** 0-1: from one voice to the two rows of who speaks. */
  split: number;
  /** Where in the call the light listens (0-1), and to which row: -1 the first
   *  voice, 1 the others. Below 0: it passes along the whole call. */
  spot: number;
  row: number;
  /** 0-1: from the voice to its moments, from the moments to the page. */
  gather: number;
  page: number;
  /** 0-1: the opening outward at the end. */
  open: number;
  /** 0-1: how far the voice is lit (sending). 1 = all of it. */
  lit: number;
  /** 0-1: how much it is being heard: the light that passes along it. */
  hear: number;
  /** 0-1: at rest: lower, quieter, without colour. */
  rest: number;
  /** How tall the voice stands, 0-1. */
  tall: number;
  /** A finger on the light: where (CSS px) and how strongly (0-1). */
  touch: readonly [number, number, number];
};

export type VoicePalette = {
  /** good, calls, info, problem, ink; each 0-1 rgb. */
  tones: readonly (readonly [number, number, number])[];
  dark: boolean;
};

const VERTEX = `
precision highp float;
attribute vec4 a_voice;
attribute vec4 a_moment;
attribute vec4 a_page;
attribute vec4 a_seed;
attribute float a_said;
uniform vec2 u_size;
uniform float u_ratio, u_time, u_split, u_spot, u_row, u_gather, u_page, u_open, u_lit, u_hear, u_rest, u_tall, u_dark;
uniform vec3 u_touch;
uniform vec3 u_tone[5];
varying vec4 v_color;
varying float v_soft;
varying float v_cover;

float ease(float t) { t = clamp(t, 0., 1.); return t * t * (3. - 2. * t); }
/* Each grain leaves at its own moment, so a picture never jumps. */
float own(float progress, float seed) { return ease(progress * 1.55 - seed * .55); }

vec3 tone(float index) {
  if (index < .5) return u_tone[0];
  if (index < 1.5) return u_tone[1];
  if (index < 2.5) return u_tone[2];
  if (index < 3.5) return u_tone[3];
  return u_tone[4];
}

/* Along the call: teal, sky, violet, rose, drifting slowly. */
vec3 along(float x) {
  float t = clamp(x, 0., 1.) * 3.;
  vec3 c = mix(u_tone[0], u_tone[1], smoothstep(0., 1.15, t));
  c = mix(c, u_tone[2], smoothstep(1., 2.1, t));
  return mix(c, u_tone[3], smoothstep(2.05, 3., t));
}

void main() {
  float x = a_voice.x, level = a_voice.y, strand = a_voice.z;
  float glow = step(1.5, a_voice.w), dust = a_voice.w * (1. - glow);
  float r0 = a_seed.x, r1 = a_seed.y, r2 = a_seed.z, r3 = a_seed.w;
  float part = x / u_size.x;
  float t = u_time;

  float side = strand < 0. ? -1. : 1.;

  /* The voice: threads that weave inside the call's own loudness. */
  float pace = mix(1., .4, u_rest);
  float s = strand * 3.2;
  float weave = sin(part * 11. + s * 1.7 - t * (1.05 + .16 * s) * pace) * .58
              + sin(part * 23. - s * 2.3 + t * (.72 + .1 * s) * pace) * .27
              + sin(part * 5.2 + s + t * .33 * pace) * .32;
  float ear = 0.;
  if (u_hear > .001) {
    float told = step(0., u_spot);
    float d = (part - mix(.5 + .56 * sin(t * .62), u_spot, told)) / mix(.13, .07, told);
    ear = exp(-d * d) * u_hear * mix(1., step(0., side * u_row), told);
  }
  float tall = u_size.y * .43 * u_tall * mix(1., .4, u_rest) * (1. + ear * .2);
  float wide = strand * .5 + weave * .62;
  float y = u_size.y * .5 + level * tall * mix(wide, strand * .95 + weave * .12, dust);
  vec2 voice = vec2(x + dust * sin(t * .35 + r0 * 6.283) * 7., y);

  /* The two voices: each its own threads, loud where that person speaks and
     nearly still where the other does. */
  float apart = own(u_split, r2);
  float mine = strand * 2. - side;
  float row = u_size.y * (.5 + side * .23 + a_said * .19 * (1. + ear * .25)
            * mix(mine * .5 + weave * .62, mine * .95 + weave * .12, dust));
  voice.y = mix(voice.y, row, apart);

  /* A moment: a round body that turns; or the thread between two. */
  float turn = t * (.34 + .2 * fract(a_moment.w * .37)) + a_moment.w;
  float z = r0 * 2. - 1.;
  float ring = sqrt(max(0., 1. - z * z));
  float angle = r1 * 6.283 + turn;
  vec3 ball = vec3(ring * cos(angle), z, ring * sin(angle)) * (1. - glow);
  float body = step(.5, a_moment.z);
  float swell = 1. + .045 * sin(t * 1.25 + a_moment.x * .05);
  vec2 moment = a_moment.xy + ball.xy * a_moment.z * swell
              + (1. - body) * vec2(sin(t * .8 + r2 * 6.283), cos(t * .7 + r3 * 6.283)) * 1.6
              + vec2(0., sin(t * .7 + a_moment.x * .03) * 3.);

  vec2 page = a_page.xy + vec2(sin(t * 1.1 + r2 * 6.283), cos(t * .9 + r3 * 6.283)) * .55;

  float g = own(u_gather, r2), p = own(u_page, mix(a_page.z, r3, .35));
  vec2 at = mix(voice, moment, g);
  /* On its way a grain swings out a little instead of sliding straight. */
  float swing = sin(g * 3.1416) * (1. - p) + sin(p * 3.1416);
  at += vec2(cos(r3 * 6.283), sin(r3 * 6.283)) * swing * (10. + 26. * r0);
  at = mix(at, page, p);

  /* The report is here: outward, and gone. */
  float o = 1. - pow(1. - u_open, 3.);
  vec2 away = at - u_size * .5;
  at += normalize(away + vec2(r0 - .5, r1 - .5) * 24.) * o * (70. + 340. * r2 * r2 + 90. * r3);

  /* A finger parts the light. */
  vec2 near = at - u_touch.xy;
  float close = exp(-dot(near, near) / 2600.) * u_touch.z;
  at += normalize(near + .001) * close * 30.;

  float shown = 1. - smoothstep(u_lit - .03, u_lit + .015, part);
  /* Where the file has got to: a soft light, not a line. */
  float edge = exp(-pow((part - u_lit + .018) / .04, 2.)) * step(.001, u_lit) * step(u_lit, .999);
  /* Lit from above left, so a moment is a body and not a disc. */
  float front = clamp(dot(ball, vec3(-.42, -.58, .7)) * .62 + .42, 0., 1.);

  vec3 voiced = along(part + strand * .09 + .06 * sin(t * .21));
  voiced = mix(voiced, side < 0. ? u_tone[2] : u_tone[0], apart);
  vec3 color = mix(voiced, tone(a_moment.w), g);
  color = mix(color, tone(a_page.w), p);
  color = mix(color, u_tone[4], max(u_rest * .7, (1. - shown) * .8) * (1. - p));
  /* Dark: the light burns white where it is dense. Light: it stays ink-deep. */
  color = mix(color, vec3(1.), u_dark * (.04 + .2 * ear + .22 * edge + .3 * front * front * body * g * (1. - p)));

  float power = mix(mix(mix(.82, .4, u_dark), .34, dust), mix(.42, .14 + .86 * front, body), g);
  /* Writing: a light goes down the page, line by line. */
  float write = fract(t * .24) * 1.5 - .2;
  float wet = 1. - smoothstep(0., .2, abs(a_page.z - write));
  power = mix(power, .5 + .5 * wet, p);
  power *= mix(1., .4 + .6 * smoothstep(.03, .3, a_said), apart * (1. - max(g, p)));
  power *= mix(.24, 1., max(shown, max(g, p)));
  power *= 1. + ear * .5 + edge * .5;
  power *= mix(1., .62, u_rest);
  power *= 1. - smoothstep(.25, 1., u_open + r3 * .12);
  /* Thin air towards the sheet's own top and bottom. */
  float rim = u_size.y * ${SPILL.toFixed(2)};
  power *= smoothstep(-rim, -rim * .35, at.y) * smoothstep(-rim, -rim * .35, u_size.y - at.y);

  float grain = mix(mix(1.5, 1.2 + r3 * 1.4, dust), 1.1 + .95 * front * body, g);
  grain = mix(grain, 1.5 + .5 * wet, p);
  grain *= (1. + ear * .35 + edge * .3) * (1. + u_open * 1.3);
  grain *= mix(1.16, 1., u_dark);

  gl_Position = vec4(
    at.x / u_size.x * 2. - 1.,
    1. - (at.y + rim) / (u_size.y + 2. * rim) * 2.,
    0., 1.);
  gl_PointSize = max(1., grain * u_ratio * 1.35);
  v_soft = mix(.62, .3, clamp(grain / 3., 0., 1.));
  if (glow > .5) {
    float here = g * (1. - p) * (1. - smoothstep(0., .5, u_open));
    gl_PointSize = max(1., a_moment.z * (3.5 + .16 * sin(t * 1.25 + a_moment.x * .05)) * u_ratio * (.4 + .6 * g));
    v_soft = 0.;
    power = here * mix(.2, .3, u_dark);
    color = tone(a_moment.w);
  }
  v_color = vec4(color, clamp(power, 0., 1.));
  /* Dark: light adds to light. Light theme: pigment over paper. */
  v_cover = mix(1., .18, u_dark);
}
`;

const FRAGMENT = `
precision mediump float;
varying vec4 v_color;
varying float v_soft;
varying float v_cover;
void main() {
  float d = length(gl_PointCoord - .5) * 2.;
  float a = v_color.a * (1. - smoothstep(v_soft, 1., d));
  gl_FragColor = vec4(v_color.rgb * a, a * v_cover);
}
`;

const FLOATS = [
  "u_ratio",
  "u_time",
  "u_split",
  "u_spot",
  "u_row",
  "u_gather",
  "u_page",
  "u_open",
  "u_lit",
  "u_hear",
  "u_rest",
  "u_tall",
  "u_dark",
] as const;

export type VoiceField = {
  /** New grains: another size, or the call has just been measured. */
  fill: (grains: Float32Array, width: number, height: number) => void;
  draw: (frame: VoiceFrame, palette: VoicePalette, share?: number) => void;
  end: () => void;
};

function shader(gl: WebGLRenderingContext, type: number, source: string) {
  const made = gl.createShader(type);
  if (!made) return null;
  gl.shaderSource(made, source);
  gl.compileShader(made);
  return gl.getShaderParameter(made, gl.COMPILE_STATUS) ? made : null;
}

/** The drawing on this canvas, or null where the device cannot do it. */
export function voiceField(
  canvas: HTMLCanvasElement,
  ratio: number,
): VoiceField | null {
  const gl = canvas.getContext("webgl", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    powerPreference: "low-power",
  });
  if (!gl) return null;
  const vertex = shader(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = shader(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  const program = gl.createProgram();
  const buffer = gl.createBuffer();
  if (!vertex || !fragment || !program || !buffer) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  ["a_voice", "a_moment", "a_page", "a_seed", "a_said"].forEach((name, index) =>
    gl.bindAttribLocation(program, index, name),
  );
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  for (let index = 0; index < 4; index += 1) {
    gl.enableVertexAttribArray(index);
    gl.vertexAttribPointer(index, 4, gl.FLOAT, false, GRAIN * 4, index * 16);
  }
  gl.enableVertexAttribArray(4);
  gl.vertexAttribPointer(4, 1, gl.FLOAT, false, GRAIN * 4, 64);
  gl.enable(gl.BLEND);
  const at = Object.fromEntries(
    FLOATS.map((name) => [name, gl.getUniformLocation(program, name)]),
  ) as Record<(typeof FLOATS)[number], WebGLUniformLocation | null>;
  const size = gl.getUniformLocation(program, "u_size");
  const touch = gl.getUniformLocation(program, "u_touch");
  const tones = gl.getUniformLocation(program, "u_tone[0]");
  let count = 0;
  let box: [number, number] = [1, 1];
  return {
    fill(grains, width, height) {
      count = grains.length / GRAIN;
      box = [width, height];
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * (1 + 2 * SPILL) * ratio));
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.bufferData(gl.ARRAY_BUFFER, grains, gl.STATIC_DRAW);
    },
    draw(frame, palette, share = 1) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.blendFunc(gl.ONE, palette.dark ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform2f(size, box[0], box[1]);
      gl.uniform1f(at.u_ratio, ratio);
      gl.uniform1f(at.u_time, frame.time);
      gl.uniform1f(at.u_split, frame.split);
      gl.uniform1f(at.u_spot, frame.spot);
      gl.uniform1f(at.u_row, frame.row);
      gl.uniform1f(at.u_gather, frame.gather);
      gl.uniform1f(at.u_page, frame.page);
      gl.uniform1f(at.u_open, frame.open);
      gl.uniform1f(at.u_lit, frame.lit);
      gl.uniform1f(at.u_hear, frame.hear);
      gl.uniform1f(at.u_rest, frame.rest);
      gl.uniform1f(at.u_tall, frame.tall);
      gl.uniform1f(at.u_dark, palette.dark ? 1 : 0);
      gl.uniform3f(touch, frame.touch[0], frame.touch[1], frame.touch[2]);
      gl.uniform3fv(tones, palette.tones.flat());
      gl.drawArrays(gl.POINTS, 0, Math.min(count, fewerGrains(count, share)));
    },
    end() {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      // Frees the chip's memory now: a page may open several of these.
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
