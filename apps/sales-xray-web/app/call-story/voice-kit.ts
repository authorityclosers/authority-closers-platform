/** What the 3D scenes of a call share: the page's own colours, soft lamps for
 *  glass to mirror, and one soft light. */
import {
  CanvasTexture,
  Color,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  PMREMGenerator,
  SRGBColorSpace,
  Scene,
  type WebGLRenderer,
} from "three";

/** A token's colour as the page has it now, painted once to be read. */
export function colourIn(box: HTMLElement, token: string): Color {
  const probe = document.createElement("i");
  probe.style.color = `var(${token})`;
  box.append(probe);
  const read = getComputedStyle(probe).color;
  probe.remove();
  const paint = document.createElement("canvas").getContext("2d");
  if (!paint) return new Color(0.5, 0.5, 0.5);
  paint.fillStyle = read;
  paint.fillRect(0, 0, 1, 1);
  const [r, g, b] = paint.getImageData(0, 0, 1, 1).data;
  return new Color().setRGB(r / 255, g / 255, b / 255, SRGBColorSpace);
}

/** Soft lamps for the slabs to mirror. */
export function lamps(renderer: WebGLRenderer, dark: boolean) {
  const room = new Scene();
  room.background = new Color(dark ? 0x030706 : 0xdce9e4);
  const lamp = (
    [w, h]: readonly [number, number],
    at: readonly [number, number, number],
    strength: number,
    colour = 0xffffff,
  ) => {
    const pane = new Mesh(
      new PlaneGeometry(w, h),
      new MeshBasicMaterial({
        color: new Color(colour).multiplyScalar(strength),
        side: DoubleSide,
      }),
    );
    pane.position.set(...at);
    pane.lookAt(0, 0, 0);
    room.add(pane);
  };
  if (dark) {
    lamp([16, 3], [-2, 9, 3], 6);
    lamp([2, 12], [-11, 3, 3], 5, 0xd5fff0);
    lamp([1.4, 10], [9, 4, 7], 5);
    lamp([6, 5], [6, 6, -9], 3, 0xc9d8ff);
  } else {
    lamp([18, 8], [-3, 10, 4], 3.2);
    lamp([3, 12], [-11, 3, 3], 1.4, 0xd7f5ea);
    lamp([3, 10], [10, 4, 6], 3);
    lamp([4, 8], [9, 1, -6], 0.35, 0x24342e);
  }
  const maker = new PMREMGenerator(renderer);
  const target = maker.fromScene(room, 0.03);
  maker.dispose();
  room.traverse((item) => {
    if (!(item instanceof Mesh)) return;
    item.geometry.dispose();
    (item.material as MeshBasicMaterial).dispose();
  });
  return target;
}

export function halo(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const paint = canvas.getContext("2d");
  if (paint) {
    const fill = paint.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [at, light] of [
      [0, 0.95],
      [0.22, 0.5],
      [0.52, 0.15],
      [1, 0],
    ])
      fill.addColorStop(at, `rgba(255,255,255,${light})`);
    paint.fillStyle = fill;
    paint.fillRect(0, 0, 128, 128);
  }
  return new CanvasTexture(canvas);
}
