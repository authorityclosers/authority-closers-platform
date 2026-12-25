/**
 * A photo too big for WhatsApp (5 MB), made smaller on this device, as WhatsApp
 * does it. Anything else, or a browser that can't, gets its file back unchanged.
 */

const SIDES = [2560, 1600];

export async function shrinkPhoto(file: File): Promise<File> {
  if (!/^image\/(jpeg|png)$/.test(file.type)) return file;
  try {
    const photo = await createImageBitmap(file, {
      imageOrientation: "from-image",
    });
    for (const side of SIDES) {
      const scale = Math.min(1, side / Math.max(photo.width, photo.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(photo.width * scale);
      canvas.height = Math.round(photo.height * scale);
      const draw = canvas.getContext("2d");
      if (!draw) return file;
      // A see-through picture stands on white, never on black.
      draw.fillStyle = "white";
      draw.fillRect(0, 0, canvas.width, canvas.height);
      draw.drawImage(photo, 0, 0, canvas.width, canvas.height);
      const small = await new Promise<Blob | null>((done) =>
        canvas.toBlob(done, "image/jpeg", 0.85),
      );
      if (small && small.size <= 5 * 1024 * 1024)
        return new File([small], file.name.replace(/\.\w+$/, "") + ".jpg", {
          type: "image/jpeg",
        });
    }
  } catch {
    /* a browser that can't read it */
  }
  return file;
}
