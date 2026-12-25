"use client";

/**
 * Fire behind the glass of Revenue at risk (owner, live bench, 18 Dec 2026:
 * "burning glass animation with a burning glass sound, so the loss feels like
 * burning"). It lights when the card comes on screen, licks up the glass for
 * about four seconds and dies down to glowing cracks; a tap on the money
 * lights it again. Only a picture: nothing for a screen reader, nothing
 * for reduced motion, a saved-data connection or a phone on lite glass, and
 * nothing is drawn while it is still or off screen. A picture that can't be
 * drawn, or a drawing the browser took back, leaves the calm glass.
 */

import { useEffect, useRef } from "react";

import { playsFor } from "../sounds/prefs";
import styles from "./risk-fire.module.css";

const PLATE = "/home-fx/risk-fire-v1.webp";
const SOUND = "/home-fx/risk-fire-v1.mp3";
/** From the first spark to the still glow. */
export const BURN_MS = 4_200;
const FRAME_MS = 1000 / 30;
const HEARD = "sx-risk-fire-heard";

/** How high the fire stands, 0 to 1, `at` ms after it was lit. */
export function heat(at: number): number {
  if (at <= 0 || at >= BURN_MS) return 0;
  const rise = Math.min(1, at / 650);
  const fall = Math.min(1, (BURN_MS - at) / 1_900);
  const ease = (x: number) => x * x * (3 - 2 * x);
  return ease(rise) * ease(fall);
}

/** False where the fire would cost more than it gives. */
export function mayBurn(): boolean {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
    return false;
  if (document.documentElement.getAttribute("data-sx-glass") === "lite")
    return false;
  return !(navigator as Navigator & { connection?: { saveData?: boolean } })
    .connection?.saveData;
}

const VERTEX =
  "attribute vec2 p;varying vec2 v;void main(){v=p*.5+.5;gl_Position=vec4(p,0.,1.);}";
/* The plate's top half is flames, its bottom half the cracks they leave. The
   flames climb in two layers half a turn apart, so neither is seen to jump. */
const FRAGMENT = `precision mediump float;
varying vec2 v;uniform sampler2D s;uniform float t,h,g,a,d;
float flame(vec2 u){return texture2D(s,vec2(fract(u.x),clamp(1.-u.y,0.,1.)*.49)).r;}
float crack(vec2 u){return texture2D(s,vec2(fract(u.x),.505+clamp(1.-u.y,0.,1.)*.49)).r;}
float layer(vec2 u,float k){
  float q=fract(t*.55+k);
  float w=sin(u.y*9.-t*5.+k*6.)*.5+sin(u.x*17.+u.y*5.-t*3.3)*.5;
  vec2 m=vec2(u.x+w*.028*u.y+k*.37,(u.y-(q-.5)*.24*u.y)/max(h*.95,.05));
  return flame(m)*(1.-abs(2.*q-1.));
}
void main(){
  vec2 u=vec2(v.x*a,v.y);
  float f=layer(u,0.)+layer(u,.5);
  f*=(1.-smoothstep(.35,1.,v.y/max(h,.05)))*smoothstep(0.,.18,h);
  float c=crack(vec2(u.x,v.y*1.25))*g;
  float low=exp(-v.y*5.)*(.22*g+.35*h);
  // The plate's foot is one white band: held back, so the words there stay
  // easy to read and the fire keeps its tongues.
  f*=mix(.5,1.,smoothstep(.02,.34,v.y));
  float i=clamp(f*.92+c*.95+low,0.,1.);
  vec3 deep=mix(vec3(.72,.07,.02),vec3(.62,.05,.02),d);
  vec3 col=mix(deep,vec3(1.,.42,.06),smoothstep(.12,.55,i));
  col=mix(col,mix(vec3(1.,.66,.2),vec3(1.,.86,.5),d),smoothstep(.6,1.,i));
  float o=i*mix(.5,.74,d);
  gl_FragColor=vec4(col*o,o);
}`;

type Fire = {
  /** False when nothing could be drawn. */
  draw: (at: number, glow: number) => boolean;
  end: () => void;
};

function build(canvas: HTMLCanvasElement, plate: HTMLImageElement) {
  const gl = canvas.getContext("webgl", {
    alpha: true,
    antialias: false,
    depth: false,
    powerPreference: "low-power",
    preserveDrawingBuffer: true,
  });
  if (!gl) return null;
  const program = gl.createProgram();
  if (!program) return null;
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW,
  );
  const corner = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.LUMINANCE,
    gl.LUMINANCE,
    gl.UNSIGNED_BYTE,
    plate,
  );
  // The plate is not a power of two: no repeat, no mipmaps.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  const at = (name: string) => gl.getUniformLocation(program, name);
  const [time, high, glow, wide, dark] = ["t", "h", "g", "a", "d"].map(at);
  const fire: Fire = {
    draw(now, left) {
      const box = canvas.getBoundingClientRect();
      if (!box.width || !box.height || gl.isContextLost()) return false;
      const scale = Math.min(1.5, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.round(box.width * scale));
      const height = Math.max(1, Math.round(box.height * scale));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      gl.uniform1f(time!, now / 1000);
      gl.uniform1f(high!, heat(now) * 0.82);
      gl.uniform1f(glow!, left);
      gl.uniform1f(wide!, Math.min(1, width / height) * 0.98);
      gl.uniform1f(
        dark!,
        document.documentElement.getAttribute("data-theme") === "dark" ? 1 : 0,
      );
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    },
    end() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
  return fire;
}

/** The crackle: once a visit by itself, and on every tap. Quiet for a person
 *  who picked no sound for a new lead, the app's loudest moment. */
function crackle(tapped: boolean) {
  try {
    if (playsFor("sx.new_lead") === "none") return;
    if (!tapped) {
      if (window.sessionStorage.getItem(HEARD)) return;
      window.sessionStorage.setItem(HEARD, "1");
    }
    const audio = new Audio(SOUND);
    audio.volume = 0.4;
    void audio.play()?.catch(() => undefined);
  } catch {
    // No sound here: the fire is enough.
  }
}

export function RiskFire() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const host = ref.current;
    // The part that burns may be one pane of its card.
    const card =
      host?.closest<HTMLElement>("[data-burns]") ?? host?.parentElement;
    if (!host || !card || typeof IntersectionObserver === "undefined") return;
    if (!mayBurn()) return;
    // A canvas of its own each time: Home stays drawn while another tab is
    // open (shell/kept-tabs.tsx), and one that was given up never draws again.
    const canvas = document.createElement("canvas");
    host.append(canvas);
    let fire: Fire | null = null;
    let plate: HTMLImageElement | null = null;
    let frame = 0;
    let lit = 0;
    let drawn = 0;
    let visible = false;
    let gone = false;

    /** Back to the calm glass, at once. */
    const out = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      delete host.dataset.lit;
      delete card.dataset.burning;
    };
    const step = (now: number) => {
      frame = 0;
      if (gone || !fire || !lit) return;
      const at = now - lit;
      // The still glow is right wherever it is; the flames wait to be seen.
      if (!visible && at < BURN_MS) return;
      if (now - drawn >= FRAME_MS - 2 || at >= BURN_MS) {
        drawn = now;
        if (!fire.draw(Math.min(at, BURN_MS), Math.min(1, at / 1_600) * 0.8))
          return out();
        host.dataset.lit = "";
      }
      if (at >= BURN_MS) return void delete card.dataset.burning;
      card.dataset.burning = "";
      frame = requestAnimationFrame(step);
    };
    /** Draws what stands now again: another size, another theme, back in view. */
    const again = () => {
      cancelAnimationFrame(frame);
      drawn = 0;
      step(performance.now());
    };
    const light = (tapped: boolean) => {
      if (gone || !fire) return;
      lit = performance.now();
      crackle(tapped);
      if (!frame) frame = requestAnimationFrame(step);
    };
    const load = (tapped: boolean) => {
      if (fire) return light(tapped);
      if (plate) return;
      plate = new Image();
      plate.decoding = "async";
      plate.onload = () => {
        if (gone || !plate) return;
        fire = build(canvas, plate);
        light(tapped);
      };
      // The next look or tap asks for it again.
      plate.onerror = () => {
        plate = null;
      };
      plate.src = PLATE;
    };
    // The browser takes the drawing back when it runs short: the glass stands
    // alone until it gives it again.
    const lost = (event: Event) => {
      event.preventDefault();
      fire = null;
      out();
    };
    const restored = () => {
      if (gone || !plate) return;
      fire = build(canvas, plate);
      again();
    };
    canvas.addEventListener("webglcontextlost", lost);
    canvas.addEventListener("webglcontextrestored", restored);
    const watcher = new IntersectionObserver(
      (entries) => {
        // Several changes can come at once: the last one is where it is now.
        visible = !!entries.at(-1)?.isIntersecting;
        if (!visible) return;
        if (!plate) load(false);
        else again();
      },
      { threshold: 0.55 },
    );
    watcher.observe(card);
    const sizes = new ResizeObserver(again);
    sizes.observe(host);
    const theme = new MutationObserver(again);
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    const back = () => {
      if (!document.hidden) again();
    };
    document.addEventListener("visibilitychange", back);
    const money = card.querySelector("[data-ignite]");
    const tap = () => load(true);
    money?.addEventListener("click", tap);
    return () => {
      gone = true;
      watcher.disconnect();
      sizes.disconnect();
      theme.disconnect();
      document.removeEventListener("visibilitychange", back);
      money?.removeEventListener("click", tap);
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", restored);
      out();
      canvas.remove();
      fire?.end();
    };
  }, []);
  return <span ref={ref} className={styles.fire} aria-hidden="true" />;
}
