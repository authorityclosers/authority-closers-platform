"use client";

/**
 * Analyse a call: the kinds of file it takes as a real 3D ring (owner, live
 * bench, 15 Dec 2026: "a magnificent 3D animation here"; three.js and GSAP
 * approved the same day). Glass tiles round a cylinder, tipped toward the
 * viewer; a finger drags the ring round, it coasts and settles a tile in
 * front (GSAP); left alone it turns slowly. Tiles at the back fade and
 * shrink. three and GSAP load only here, after the page is drawn; with
 * reduced motion or on a low-end phone nothing loads and the CSS ring stays.
 */
import {
  createElement,
  useEffect,
  useRef,
  useState,
  type ComponentType,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";

import styles from "./report-library.module.css";

/** How fast a ring of this radius turns, against the phone's (radius 3.5). */
export function ringPace(radius: number): number {
  return Math.min(1, 3.5 / radius);
}

type Mark = ComponentType<{
  size?: number;
  color?: string;
  strokeWidth?: number;
}>;

/** Too weak a phone, or motion turned off: keep the CSS ring. */
function staysFlat(): boolean {
  if (typeof window === "undefined") return true;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
    return true;
  const nav = navigator as Navigator & { deviceMemory?: number };
  if ((nav.deviceMemory ?? 8) <= 2) return true;
  if ((navigator.hardwareConcurrency ?? 8) <= 3) return true;
  try {
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl2") ?? probe.getContext("webgl");
    // Given back at once: a phone holds only a few of these.
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return !gl;
  } catch {
    return true;
  }
}

/** One tile's face: rounded glass, the kind's mark, its name. */
async function tileFace(
  kind: string,
  Icon: Mark,
  accent: string,
  ink: string,
  font: string,
  dark: boolean,
): Promise<HTMLCanvasElement> {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const r = 58;
  const box = new Path2D();
  box.roundRect(8, 8, size - 16, size - 16, r);
  // Dark: smoked glass with a bright rim. Light: frosted white glass with a
  // soft grey rim (owner, 15 Dec 2026: light mode looked flat and grey).
  const glass = ctx.createLinearGradient(0, 0, size, size);
  glass.addColorStop(
    0,
    dark ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.95)",
  );
  glass.addColorStop(
    1,
    dark ? "rgba(255,255,255,0.03)" : "rgba(236,240,244,0.85)",
  );
  ctx.fillStyle = dark ? "rgba(14,17,21,0.86)" : "rgba(250,251,252,0.94)";
  ctx.fill(box);
  ctx.fillStyle = glass;
  ctx.fill(box);
  const sheen = ctx.createLinearGradient(0, 8, 0, 90);
  sheen.addColorStop(
    0,
    dark ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.9)",
  );
  sheen.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = sheen;
  ctx.fill(box);
  ctx.lineWidth = 3;
  ctx.strokeStyle = dark ? "rgba(255,255,255,0.22)" : "rgba(20,30,40,0.12)";
  ctx.stroke(box);
  const svg = renderToStaticMarkup(
    createElement(Icon, { size: 84, color: accent, strokeWidth: 1.9 }),
  );
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode().catch(() => undefined);
  ctx.drawImage(image, (size - 84) / 2, 46, 84, 84);
  ctx.fillStyle = ink;
  ctx.font = `750 44px ${font}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(kind, size / 2, 200);
  return canvas;
}

export default function FormatRing3D({
  kinds,
  marks,
}: {
  kinds: readonly string[];
  marks: Readonly<Record<string, Mark>>;
}) {
  const host = useRef<HTMLDivElement>(null);
  // The ring redraws its tiles when the theme flips.
  const [dark, setDark] = useState(
    () =>
      typeof document !== "undefined" &&
      document.documentElement.dataset.theme === "dark",
  );
  useEffect(() => {
    const html = document.documentElement;
    const watch = new MutationObserver(() =>
      setDark(html.dataset.theme === "dark"),
    );
    watch.observe(html, { attributes: true, attributeFilter: ["data-theme"] });
    return () => watch.disconnect();
  }, []);
  // A wider card rebuilds the ring wider (owner, 16 Dec 2026: on a big
  // screen the ring must still run off the card's edges as cleanly as on a
  // phone); widths are bucketed so a resize does not rebuild every frame.
  const [span, setSpan] = useState(0);
  useEffect(() => {
    const box = host.current;
    if (!box) return;
    const watch = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      setSpan(Math.round(width / 48) * 48);
    });
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    const box = host.current;
    if (!box || !span || staysFlat()) return;
    let stop = () => {};
    let cancelled = false;
    (async () => {
      const [THREE, gsapModule] = await Promise.all([
        import("three"),
        import("gsap"),
      ]);
      if (cancelled) return;
      const gsap = gsapModule.gsap ?? gsapModule.default;
      const style = getComputedStyle(box);
      const accent =
        style.getPropertyValue("--sx-tone-good").trim() || "rgb(90,211,166)";
      const ink = style.getPropertyValue("--sx-ink").trim() || "white";
      const font = style.fontFamily || "system-ui, sans-serif";

      const width = box.clientWidth || 343;
      const height = box.clientHeight || 170;
      const renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: true,
      });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(width, height);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      box.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      // A narrow lens far back, so the ring's ends sweep off past the card's
      // sides and only the near arc shows (owner, 15 Dec 2026: "the curve
      // should go outside the screen").
      // The ring grows with the card: its widest point on screen always lies
      // a quarter past the card's side, the front tile at the same distance
      // (so the same size) and the tiles the same spacing, however wide.
      const FOV = 13.7;
      const NEAR = 4.5;
      const sideTan = Math.tan(((FOV / 2) * Math.PI) / 180) * (width / height);
      const reach = Math.max(sideTan * 1.25, 0.4865);
      const k2 = reach * reach;
      const radius = (9 * k2 + Math.sqrt(81 * k2 * k2 + 81 * k2)) / 2;
      const camera = new THREE.PerspectiveCamera(FOV, width / height, 0.1, 80);
      camera.position.set(0, 1.35, radius + NEAR);
      camera.lookAt(0, 0.02, radius);

      const ring = new THREE.Group();
      ring.rotation.x = 0.04;
      // The tilt pivots on the ring's middle, so a bigger ring would drop its
      // front tiles: lift it back to where the phone's sit.
      ring.position.y = (radius - 3.5) * Math.sin(0.04);
      scene.add(ring);
      // Tiles about 0.85 apart round the ring, the kinds repeated as often as
      // that needs (twice round on a phone).
      const rounds = Math.max(
        2,
        Math.round((2 * Math.PI * radius) / (0.846 * kinds.length)),
      );
      const ringKinds = Array.from({ length: rounds }, () => kinds).flat();
      const step = (Math.PI * 2) / ringKinds.length;
      const tiles: {
        tile: InstanceType<typeof THREE.Group>;
        face: InstanceType<typeof THREE.MeshBasicMaterial>;
        shade: InstanceType<typeof THREE.MeshBasicMaterial>;
        angle: number;
      }[] = [];

      const faces = await Promise.all(
        kinds.map((kind) =>
          tileFace(kind, marks[kind], accent, ink, font, dark),
        ),
      );
      const ringFaces = Array.from({ length: rounds }, () => faces).flat();
      if (cancelled) {
        renderer.dispose();
        renderer.forceContextLoss();
        renderer.domElement.remove();
        return;
      }
      const plane = new THREE.PlaneGeometry(0.7, 0.7);
      // Depth without a box behind (owner, 15 Dec 2026: "the slab behind
      // looks ugly"): each tile floats over its own soft shadow.
      const shadowCanvas = document.createElement("canvas");
      shadowCanvas.width = 128;
      shadowCanvas.height = 128;
      const shadowCtx = shadowCanvas.getContext("2d")!;
      const shadowGlow = shadowCtx.createRadialGradient(64, 64, 6, 64, 64, 62);
      shadowGlow.addColorStop(
        0,
        dark ? "rgba(0,0,0,0.55)" : "rgba(30,40,60,0.28)",
      );
      shadowGlow.addColorStop(1, "rgba(0,0,0,0)");
      shadowCtx.fillStyle = shadowGlow;
      shadowCtx.fillRect(0, 0, 128, 128);
      const shadowTexture = new THREE.CanvasTexture(shadowCanvas);
      const shadowPlane = new THREE.PlaneGeometry(0.95, 0.95);
      ringFaces.forEach((faceCanvas, index) => {
        const texture = new THREE.CanvasTexture(faceCanvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = 4;
        const face = new THREE.MeshBasicMaterial({
          map: texture,
          transparent: true,
          depthWrite: false,
        });
        const shade = new THREE.MeshBasicMaterial({
          map: shadowTexture,
          transparent: true,
          depthWrite: false,
        });
        const tile = new THREE.Group();
        const shadowMesh = new THREE.Mesh(shadowPlane, shade);
        shadowMesh.position.set(0.03, -0.06, -0.08);
        const faceMesh = new THREE.Mesh(plane, face);
        tile.add(shadowMesh, faceMesh);
        const angle = index * step;
        tile.position.set(
          Math.sin(angle) * radius,
          0,
          Math.cos(angle) * radius,
        );
        tile.rotation.y = angle;
        ring.add(tile);
        tiles.push({ tile, face, shade, angle });
      });

      // The turn, its drag and its settle. A wider card has a bigger ring, so
      // the same turn would sweep the tiles past faster; the pace keeps them
      // moving at the phone's speed on any width, and a drag still follows
      // the finger (owner, live bench, 17 Dec 2026: "so fast for larger
      // screens"). 3.5 is the phone's radius.
      const pace = ringPace(radius);
      const state = { turn: 0 };
      let dragging = false;
      let lastX = 0;
      let speed = 0;
      let settling: gsap.core.Tween | null = null;
      const settle = () => {
        const aim = Math.round((state.turn + speed * 18) / step) * step;
        settling = gsap.to(state, {
          turn: aim,
          duration: 1.1,
          ease: "power3.out",
          onComplete: () => {
            settling = null;
          },
        });
      };
      const down = (event: PointerEvent) => {
        dragging = true;
        lastX = event.clientX;
        speed = 0;
        settling?.kill();
        settling = null;
        renderer.domElement.setPointerCapture(event.pointerId);
      };
      const move = (event: PointerEvent) => {
        if (!dragging) return;
        const dx = event.clientX - lastX;
        lastX = event.clientX;
        speed = dx * 0.009 * pace;
        state.turn += speed;
      };
      const up = () => {
        if (!dragging) return;
        dragging = false;
        settle();
      };
      const canvas = renderer.domElement;
      canvas.style.touchAction = "pan-y";
      canvas.addEventListener("pointerdown", down);
      canvas.addEventListener("pointermove", move);
      canvas.addEventListener("pointerup", up);
      canvas.addEventListener("pointercancel", up);

      // Draw only while it is on screen and the page is showing.
      let frame = 0;
      let last = performance.now();
      let seen = true;
      const draw = (now: number) => {
        frame = 0;
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        if (!dragging && !settling) state.turn -= dt * 0.22 * pace;
        ring.rotation.y = state.turn;
        for (const { tile, face, shade, angle } of tiles) {
          // How far round to the front a tile is: 1 in front, 0 behind.
          const front = (Math.cos(angle + state.turn) + 1) / 2;
          const shown = Math.max(0, front * 1.6 - 0.6);
          face.opacity = shown;
          shade.opacity = shown;
          tile.scale.setScalar(0.88 + front * 0.18);
          // The tile coming round to the front catches the light.
          face.color.setScalar(0.78 + front * front * 0.3);
          tile.renderOrder = Math.round(front * 100);
        }
        renderer.render(scene, camera);
        if (seen && !document.hidden) frame = requestAnimationFrame(draw);
      };
      const wake = () => {
        if (!frame && seen && !document.hidden) {
          last = performance.now();
          frame = requestAnimationFrame(draw);
        }
      };
      const watch = new IntersectionObserver(([entry]) => {
        seen = entry?.isIntersecting ?? true;
        wake();
      });
      watch.observe(box);
      document.addEventListener("visibilitychange", wake);
      box.dataset.ready = "";
      box.parentElement?.setAttribute("data-ring3d", "");
      wake();

      stop = () => {
        if (frame) cancelAnimationFrame(frame);
        settling?.kill();
        watch.disconnect();
        document.removeEventListener("visibilitychange", wake);
        canvas.removeEventListener("pointerdown", down);
        canvas.removeEventListener("pointermove", move);
        canvas.removeEventListener("pointerup", up);
        canvas.removeEventListener("pointercancel", up);
        for (const { face, shade } of tiles) {
          face.map?.dispose();
          face.dispose();
          shade.dispose();
        }
        plane.dispose();
        shadowPlane.dispose();
        shadowTexture.dispose();
        renderer.dispose();
        renderer.forceContextLoss();
        canvas.remove();
        box.parentElement?.removeAttribute("data-ring3d");
      };
    })();
    return () => {
      cancelled = true;
      stop();
    };
  }, [kinds, marks, dark, span]);
  return <div ref={host} className={styles.ring3d} aria-hidden="true" />;
}
