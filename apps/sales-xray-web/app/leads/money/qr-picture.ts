/**
 * The payment QR as a picture that can be sent or shared: who gets the money,
 * the amount, the code and the UPI address. Drawn on this device.
 */
import { rupees } from "./money-words";

const WIDTH = 720;
const HEIGHT = 940;

export function qrPicture(
  code: HTMLCanvasElement,
  pay: { payee: string; amount: number; upi: string },
): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const g = canvas.getContext("2d");
  if (!g) return null;
  const font = getComputedStyle(document.body).fontFamily;
  const write = (text: string, y: number, size: number, weight: number) => {
    let at = size;
    do {
      g.font = `${weight} ${at}px ${font}`;
      at -= 2;
    } while (g.measureText(text).width > WIDTH - 80 && at > 18);
    g.fillText(text, WIDTH / 2, y);
  };
  g.fillStyle = "white";
  g.fillRect(0, 0, WIDTH, HEIGHT);
  g.fillStyle = "black";
  g.textAlign = "center";
  write(pay.payee, 72, 36, 700);
  write(rupees(pay.amount), 164, 84, 800);
  g.imageSmoothingEnabled = false;
  g.drawImage(code, 80, 208, 560, 560);
  write("Scan with any UPI app", 832, 32, 700);
  write(pay.upi, 886, 28, 500);
  return canvas;
}

/** The picture's bytes for the server, base64 without its heading. */
export const pngBytes = (canvas: HTMLCanvasElement) =>
  canvas.toDataURL("image/png").split(",")[1] ?? null;

export const pngFile = (canvas: HTMLCanvasElement) =>
  new Promise<File | null>((done) =>
    canvas.toBlob(
      (blob) =>
        done(
          blob
            ? new File([blob], "Pay by UPI.png", { type: "image/png" })
            : null,
        ),
      "image/png",
    ),
  );
