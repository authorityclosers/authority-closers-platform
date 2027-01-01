/** A file and its words on their way out of a lead's page. A phone shares both
 *  together; a computer keeps the file and opens WhatsApp with the words. */

import { whatsappHref } from "../leads-client";

export function keepFile(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** False: the person changed their mind, so nothing went. */
export async function goes(
  file: File,
  text: string,
  phone: string | null | undefined,
): Promise<boolean> {
  const all = { files: [file], ...(text ? { text } : {}) };
  if (
    typeof navigator.share === "function" &&
    window.matchMedia("(pointer: coarse)").matches &&
    navigator.canShare?.(all)
  ) {
    try {
      await navigator.share(all);
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError")
        return false;
    }
  }
  keepFile(file);
  window.open(
    phone
      ? whatsappHref(phone, text || undefined)
      : `https://wa.me/?text=${encodeURIComponent(text)}`,
    "_blank",
    "noopener",
  );
  return true;
}
