/**
 * A picture of the screen for a bug report, made on the device.
 *
 * The visible part of the page is copied with its computed styles into an SVG
 * foreignObject, drawn on a canvas and saved as WebP (JPEG where WebP cannot
 * be written). It is what the person sees: inner panels keep their scroll,
 * fields keep what was typed (passwords are dotted), and every open layer
 * (side panels, sheets, dialogs, menus) is drawn over the page behind it, in
 * order (dev #2, 26 Oct 2026). Tokens, keys and long opaque strings read as
 * markers. Left out: the reporter's own sheet, the corner cards, anything
 * marked data-capture-skip, video, frames and pictures from other sites (blank
 * boxes). Nothing leaves the device here; the person sees the picture and
 * chooses to send it.
 *
 * It is the part of the page on the screen (Dipak, 20 Dec 2026: on a lead
 * page the picture lost the Call band and the tab bar): the page is laid out
 * as wide and tall as the window's layout (where its fixed bars sit), the
 * bars fixed to the window and those stuck to a scroll edge stay where they
 * are, and the picture is cut to what the screen shows (the visual viewport:
 * zoomed in, or moved sideways). The phone's own bars are never in it.
 *
 * Fails quietly: any problem, or more than ten seconds, gives null, and the
 * reporter offers "Choose a picture" instead.
 */

import { maskSecrets } from "./scrub";

const SKIP =
  "[data-capture-skip], script, noscript, template, iframe, video, audio, object, embed, link, meta, style";
/** Marks the reporter's own sheet, which its picture leaves out. */
export const REPORTER_MARK = "data-bug-reporter";
const SVG_NS = "http://www.w3.org/2000/svg";
const MAX_NODES = 8000;
const MAX_EDGE = 1600;
const MAX_INLINE_BYTES = 3 * 1024 * 1024;
const TIME_LIMIT_MS = 10000;
// A picture has nothing to scroll: no scroll bars over its panels.
const NO_SCROLLBARS =
  "*{scrollbar-width:none!important}*::-webkit-scrollbar{display:none!important}";

/**
 * Where the picture is cut from (exported for tests): the window's layout
 * (`width` x `height`, what fixed bars are placed against) and, inside it,
 * the part on the screen (`view`), in CSS pixels, with the zoom it is shown at.
 */
export type ScreenFrame = {
  width: number;
  height: number;
  view: { left: number; top: number; width: number; height: number };
  zoom: number;
};

type Viewport = {
  innerWidth: number;
  innerHeight: number;
  visualViewport?: {
    width: number;
    height: number;
    offsetLeft: number;
    offsetTop: number;
    scale: number;
  } | null;
};

/** The frame for a window: the visible part, kept inside the layout. */
export function screenFrame(win: Viewport): ScreenFrame {
  const width = Math.max(1, Math.round(win.innerWidth));
  const height = Math.max(1, Math.round(win.innerHeight));
  const seen = win.visualViewport;
  if (!seen || !(seen.width > 0) || !(seen.height > 0)) {
    return { width, height, view: { left: 0, top: 0, width, height }, zoom: 1 };
  }
  const viewWidth = Math.min(width, seen.width);
  const viewHeight = Math.min(height, seen.height);
  const left = Math.min(Math.max(0, seen.offsetLeft), width - viewWidth);
  const top = Math.min(Math.max(0, seen.offsetTop), height - viewHeight);
  return {
    width,
    height,
    view: { left, top, width: viewWidth, height: viewHeight },
    zoom: seen.scale > 0 ? seen.scale : 1,
  };
}

/**
 * How far a stuck box (position: sticky) sits from where it would be
 * unstuck. Measured on the page itself in one go, with nothing painted in
 * between, so nobody sees it move.
 */
function stuckBy(element: HTMLElement): [number, number] {
  const now = element.getBoundingClientRect();
  const style = element.getAttribute("style");
  element.style.setProperty("position", "relative", "important");
  for (const side of ["top", "right", "bottom", "left"])
    element.style.setProperty(side, "auto", "important");
  const rest = element.getBoundingClientRect();
  if (style === null) element.removeAttribute("style");
  else element.setAttribute("style", style);
  return [now.left - rest.left, now.top - rest.top];
}

type Run = {
  budget: number;
  width: number;
  height: number;
  defaults: Map<string, Map<string, string>>;
  sandbox: Document;
  pseudo: string[];
  images: Array<[HTMLImageElement, HTMLImageElement]>;
  serial: number;
  /** Boxes looked through for bars fixed to the window (fixedInside). */
  looked: number;
  /** Open top-layer copies (modal dialogs, popovers), drawn last over the page. */
  layers: Element[];
};

/** A modal dialog or an open popover: the browser draws it over everything. */
function onTopLayer(element: Element): boolean {
  for (const selector of [":modal", ":popover-open"]) {
    try {
      if (element.matches(selector)) return true;
    } catch {
      // An older browser without that layer.
    }
  }
  return false;
}

/** A modal's dimmed backdrop, when it has one. */
function backdropOf(element: Element): HTMLElement | null {
  let style: CSSStyleDeclaration;
  try {
    style = getComputedStyle(element, "::backdrop");
  } catch {
    return null;
  }
  const color = style.getPropertyValue("background-color");
  const image = style.getPropertyValue("background-image");
  const clear =
    !color || color === "transparent" || color === "rgba(0, 0, 0, 0)";
  if (clear && (!image || image === "none")) return null;
  const backdrop = document.createElement("div");
  backdrop.setAttribute(
    "style",
    `position:fixed;inset:0;background-color:${color || "transparent"};background-image:${image || "none"}`,
  );
  return backdrop;
}

function defaultsFor(run: Run, element: Element): Map<string, string> {
  const svg = element.namespaceURI === SVG_NS;
  const key = `${svg ? "svg:" : ""}${element.localName}`;
  const known = run.defaults.get(key);
  if (known) return known;
  const probe = svg
    ? run.sandbox.createElementNS(SVG_NS, element.localName)
    : run.sandbox.createElement(element.localName);
  const host = svg
    ? run.sandbox.body.appendChild(run.sandbox.createElementNS(SVG_NS, "svg"))
    : run.sandbox.body;
  host.appendChild(probe);
  const style = run.sandbox.defaultView!.getComputedStyle(probe);
  const values = new Map<string, string>();
  for (let index = 0; index < style.length; index += 1) {
    const name = style.item(index);
    values.set(name, style.getPropertyValue(name));
  }
  probe.remove();
  if (svg) host.remove();
  run.defaults.set(key, values);
  return values;
}

/** Only the properties that differ from the element's plain default. */
function styleText(
  style: CSSStyleDeclaration,
  defaults: Map<string, string>,
): string {
  const parts: string[] = [];
  for (let index = 0; index < style.length; index += 1) {
    const name = style.item(index);
    const value = style.getPropertyValue(name);
    if (defaults.get(name) !== value) parts.push(`${name}:${value}`);
  }
  return parts.join(";");
}

function outside(run: Run, element: Element): boolean {
  const box = element.getBoundingClientRect();
  return (
    box.bottom < 0 ||
    box.right < 0 ||
    box.top > run.height ||
    box.left > run.width
  );
}

function copyPseudo(run: Run, element: Element, out: Element) {
  for (const which of ["::before", "::after"] as const) {
    const style = getComputedStyle(element, which);
    const content = style.getPropertyValue("content");
    if (!content || content === "none" || content === "normal") continue;
    const name = `sxcap${(run.serial += 1)}`;
    out.classList.add(name);
    const parts: string[] = [];
    for (let index = 0; index < style.length; index += 1) {
      const property = style.item(index);
      parts.push(`${property}:${style.getPropertyValue(property)}`);
    }
    run.pseudo.push(`.${name}${which}{${parts.join(";")}}`);
  }
}

/** An empty box's hint keeps its own pale colour (it came out as text). */
function copyPlaceholder(run: Run, element: Element, out: Element) {
  if (!element.hasAttribute("placeholder")) return;
  const style = getComputedStyle(element, "::placeholder");
  const name = `sxcap${(run.serial += 1)}`;
  out.classList.add(name);
  // The fill colour too: the copied box carries its own, and the hint
  // would take that over its colour.
  const fill = style.getPropertyValue("-webkit-text-fill-color");
  run.pseudo.push(
    `.${name}::placeholder{color:${style.color};-webkit-text-fill-color:${fill || style.color};opacity:${style.opacity}}`,
  );
}

/** Lets the page breathe every so often, so typing in the sheet never stalls. */
function breathe(run: Run): Promise<void> | null {
  return run.budget % 120 === 0
    ? new Promise((resolve) => window.setTimeout(resolve, 0))
    : null;
}

/** No handlers, and no other image sources than the one inlined. */
function dropAttributes(out: Element) {
  for (const attribute of Array.from(out.attributes)) {
    if (
      attribute.name.startsWith("on") ||
      attribute.name === "srcset" ||
      attribute.name === "sizes" ||
      attribute.name === "loading"
    ) {
      out.removeAttribute(attribute.name);
    }
  }
}

/**
 * The bars fixed to the window inside a box that is off the screen, each with
 * its line of boxes and none of their other insides. The tab bar sits in the
 * app's frame, which scrolls away under a long lead page (Dipak, 20 Dec 2026:
 * the tab bar left the picture). Not counted in the budget.
 */
async function fixedInside(run: Run, element: Element): Promise<Element[]> {
  const kept: Element[] = [];
  for (const child of Array.from(element.children)) {
    if (child.matches(SKIP) || child instanceof SVGElement) continue;
    run.looked += 1;
    if (run.looked % 400 === 0) {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }
    const style = getComputedStyle(child);
    if (style.display === "none") continue;
    if (style.position === "fixed") {
      const copied = await copyNode(run, child);
      if (copied instanceof Element) kept.push(copied);
      continue;
    }
    const inside = await fixedInside(run, child);
    if (!inside.length) continue;
    const box = child.cloneNode(false) as Element;
    dropAttributes(box);
    const text = styleText(style, defaultsFor(run, child));
    if (text) box.setAttribute("style", text);
    box.append(...inside);
    kept.push(box);
  }
  return kept;
}

async function copyNode(run: Run, node: Node): Promise<Node | null> {
  if (node.nodeType === Node.TEXT_NODE) {
    return document.createTextNode(maskSecrets(node.textContent ?? ""));
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const element = node as Element;
  if (element.matches(SKIP) || run.budget <= 0) return null;
  // The reporter's own sheet is not part of the screen it reports.
  if (
    element.localName === "dialog" &&
    element.querySelector(`[${REPORTER_MARK}]`)
  )
    return null;
  run.budget -= 1;
  await breathe(run);
  const style = getComputedStyle(element);
  if (style.display === "none") return null;

  let out: Element;
  if (element instanceof HTMLCanvasElement) {
    out = document.createElement("img");
    try {
      out.setAttribute("src", element.toDataURL());
    } catch {
      // A canvas holding another site's pixels stays a blank box.
    }
  } else {
    out = element.cloneNode(false) as Element;
  }
  dropAttributes(out);
  let text = styleText(style, defaultsFor(run, element));
  // A bar stuck to a scroll edge stays where it is on the screen: the copy
  // has nothing to scroll, so it is moved there.
  if (style.position === "sticky" && element instanceof HTMLElement) {
    const [left, top] = stuckBy(element);
    text += `;position:relative;left:${left}px;top:${top}px;right:auto;bottom:auto`;
  }
  if (text) out.setAttribute("style", text);

  if (element instanceof HTMLImageElement && out instanceof HTMLImageElement) {
    out.removeAttribute("src");
    run.images.push([element, out]);
  } else if (element instanceof HTMLInputElement) {
    if (element.type === "password") out.setAttribute("value", "••••••");
    else if (element.type === "checkbox" || element.type === "radio") {
      if (element.checked) out.setAttribute("checked", "");
      else out.removeAttribute("checked");
    } else out.setAttribute("value", maskSecrets(element.value));
    copyPlaceholder(run, element, out);
  } else if (element instanceof HTMLTextAreaElement) {
    out.textContent = maskSecrets(element.value);
    copyPlaceholder(run, element, out);
    return out;
  } else if (element instanceof HTMLSelectElement) {
    for (const option of Array.from(out.querySelectorAll("option"))) {
      option.removeAttribute("selected");
    }
  }

  // A box wholly off the screen keeps its size, not its insides, but for
  // the bars fixed to the window.
  if (!(element instanceof SVGElement) && outside(run, element)) {
    out.append(...(await fixedInside(run, element)));
    return out;
  }
  if (element instanceof HTMLElement || element instanceof SVGSVGElement) {
    copyPseudo(run, element, out);
  }
  for (const child of Array.from(element.childNodes)) {
    const copied = await copyNode(run, child);
    if (copied) out.appendChild(copied);
  }
  if (element instanceof HTMLSelectElement) {
    const chosen = out.querySelectorAll("option")[element.selectedIndex];
    chosen?.setAttribute("selected", "");
  }
  // A modal or popover goes over the whole page, as the browser draws it.
  if (onTopLayer(element)) {
    const backdrop = backdropOf(element);
    if (backdrop) run.layers.push(backdrop);
    run.layers.push(out);
    return null;
  }
  // Inner panels keep their scroll: their children move up and left.
  const top = element.scrollTop;
  const left = element.scrollLeft;
  if (top || left) {
    for (const child of Array.from(out.children)) {
      if (!(child instanceof HTMLElement || child instanceof SVGElement))
        continue;
      const before = child.style.transform;
      child.style.transform = `translate(${-left}px, ${-top}px)${
        before && before !== "none" ? ` ${before}` : ""
      }`;
    }
  }
  return out;
}

function asDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("unreadable"));
    reader.readAsDataURL(blob);
  });
}

/** Same-site pictures go inside the copy; others stay blank boxes. */
async function inlineImages(run: Run) {
  let total = 0;
  for (const [original, copy] of run.images.slice(0, 30)) {
    const source = original.currentSrc || original.src;
    if (!source) continue;
    if (source.startsWith("data:")) {
      copy.setAttribute("src", source);
      continue;
    }
    let url: URL;
    try {
      url = new URL(source, window.location.href);
    } catch {
      continue;
    }
    if (url.origin !== window.location.origin && url.protocol !== "blob:")
      continue;
    try {
      const blob = await (
        await fetch(url, { credentials: "same-origin" })
      ).blob();
      total += blob.size;
      if (total > MAX_INLINE_BYTES || !blob.type.startsWith("image/")) continue;
      copy.setAttribute("src", await asDataUrl(blob));
    } catch {
      // Left blank.
    }
  }
}

const FONT_TIME_MS = 2500;

function family(value: string): string {
  return value.replace(/["']/g, "").trim().toLowerCase();
}

function range(value: string): string {
  return value.replace(/\s+/g, "").toLowerCase();
}

/**
 * The page's own fonts (same site) that it has actually loaded, fetched
 * together, so the picture's text looks like the screen. If they take longer
 * than 2.5 seconds the picture uses the device's fonts instead.
 */
async function fontRules(): Promise<string> {
  const loaded = new Set(
    Array.from(document.fonts ?? [])
      .filter((face) => face.status === "loaded")
      .map((face) => `${family(face.family)}|${range(face.unicodeRange)}`),
  );
  const wanted: Array<{ text: string; urls: Array<[string, URL]> }> = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let list: CSSRuleList;
    try {
      list = sheet.cssRules;
    } catch {
      continue; // another site's sheet
    }
    for (const rule of Array.from(list)) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const key = `${family(rule.style.getPropertyValue("font-family"))}|${range(
        rule.style.getPropertyValue("unicode-range") || "U+0-10FFFF",
      )}`;
      if (!loaded.has(key)) continue;
      const urls: Array<[string, URL]> = [];
      for (const [whole, raw] of rule.cssText.matchAll(
        /url\(["']?([^"')]+)["']?\)/g,
      )) {
        try {
          urls.push([whole, new URL(raw, sheet.href ?? window.location.href)]);
        } catch {
          // Left out.
        }
      }
      if (urls.every(([, url]) => url.origin === window.location.origin)) {
        wanted.push({ text: rule.cssText, urls });
      }
    }
  }
  const embed = Promise.all(
    wanted.map(async ({ text, urls }) => {
      let rule = text;
      for (const [whole, url] of urls) {
        const blob = await (await fetch(url)).blob();
        rule = rule.replace(whole, `url("${await asDataUrl(blob)}")`);
      }
      return rule;
    }),
  ).then((rules) => {
    const css = rules.join("");
    return css.length > MAX_INLINE_BYTES * 1.4 ? "" : css;
  });
  return Promise.race([
    embed.catch(() => ""),
    new Promise<string>((resolve) =>
      window.setTimeout(() => resolve(""), FONT_TIME_MS),
    ),
  ]);
}

function escapeStyle(text: string): string {
  return text.replace(/</g, "\\3c ").replace(/]]>/g, "]] >");
}

function drawn(
  svg: string,
  width: number,
  height: number,
  zoom = 1,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      // As sharp as the screen shows it (zoomed in: sharper), at most MAX_EDGE.
      const scale = Math.min(
        (window.devicePixelRatio || 1) * zoom,
        MAX_EDGE / Math.max(width, height),
      );
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext("2d");
      if (!context) return resolve(null);
      context.scale(scale, scale);
      try {
        context.drawImage(image, 0, 0, width, height);
        canvas.toBlob(
          (webp) => {
            if (webp?.type === "image/webp") return resolve(webp);
            canvas.toBlob((jpeg) => resolve(jpeg), "image/jpeg", 0.85);
          },
          "image/webp",
          0.82,
        );
      } catch {
        resolve(null); // a tainted canvas
      }
    };
    image.onerror = () => resolve(null);
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

/**
 * The copy of the screen the picture is drawn from: the page, then each open
 * layer over it (exported for tests).
 */
export async function copyScreen(
  frame: ScreenFrame = screenFrame(window),
): Promise<HTMLElement | null> {
  const { width, height } = frame;
  const sandboxFrame = document.createElement("iframe");
  sandboxFrame.setAttribute("aria-hidden", "true");
  sandboxFrame.setAttribute("data-capture-skip", "");
  sandboxFrame.style.cssText =
    "position:fixed;left:-10000px;top:0;width:10px;height:10px;border:0;visibility:hidden";
  document.body.appendChild(sandboxFrame);
  try {
    const sandbox = sandboxFrame.contentDocument;
    if (!sandbox?.body) return null;
    const run: Run = {
      budget: MAX_NODES,
      width,
      height,
      defaults: new Map(),
      sandbox,
      pseudo: [],
      images: [],
      serial: 0,
      looked: 0,
      layers: [],
    };
    const page = document.createElement("div");
    page.setAttribute(
      "style",
      `${styleText(getComputedStyle(document.documentElement), defaultsFor(run, document.documentElement))};width:${width}px;height:${height}px;overflow:hidden;margin:0;position:relative`,
    );
    // The window's scroll moves the page, as the browser does. Moved by its
    // position, not a transform: a transform would carry the bars fixed to
    // the window along with the page (the lead page's Call band and the tab
    // bar left the picture).
    const body = document.createElement("div");
    body.setAttribute(
      "style",
      `${styleText(getComputedStyle(document.body), defaultsFor(run, document.body))};margin:0;transform:none;position:relative;left:${-window.scrollX}px;top:${-window.scrollY}px`,
    );
    for (const child of Array.from(document.body.childNodes)) {
      const copied = await copyNode(run, child);
      if (copied) body.appendChild(copied);
    }
    page.appendChild(body);
    // Open layers over the page, in order; outside the scrolled body, as the
    // browser places them against the window.
    run.layers.forEach((layer, index) => {
      const element = layer as HTMLElement;
      element.style.zIndex = String(2147483000 + index);
      page.appendChild(element);
    });
    await inlineImages(run);
    page.dataset.pseudo = run.pseudo.join("");
    return page;
  } finally {
    sandboxFrame.remove();
  }
}

/** The picture's drawing: the page laid out at the window's size, cut to
 *  the part on the screen (exported for tests). */
export function pictureSvg(
  frame: ScreenFrame,
  markup: string,
  css: string,
): string {
  const { view } = frame;
  return (
    `<svg xmlns="${SVG_NS}" width="${view.width}" height="${view.height}" viewBox="0 0 ${view.width} ${view.height}">` +
    `<style>${escapeStyle(css)}</style>` +
    `<foreignObject x="${-view.left}" y="${-view.top}" width="${frame.width}" height="${frame.height}">${markup}</foreignObject></svg>`
  );
}

async function capture(): Promise<Blob | null> {
  const frame = screenFrame(window);
  const page = await copyScreen(frame);
  if (!page) return null;
  const pseudo = page.dataset.pseudo ?? "";
  delete page.dataset.pseudo;
  const fonts = await fontRules().catch(() => "");
  const markup = new XMLSerializer().serializeToString(page);
  const svg = pictureSvg(frame, markup, fonts + NO_SCROLLBARS + pseudo);
  return drawn(svg, frame.view.width, frame.view.height, frame.zoom);
}

/** A picture of what is on the screen now, or null. */
export function captureScreen(): Promise<Blob | null> {
  if (typeof window === "undefined" || typeof XMLSerializer === "undefined") {
    return Promise.resolve(null);
  }
  return Promise.race([
    capture().catch(() => null),
    new Promise<null>((resolve) =>
      window.setTimeout(() => resolve(null), TIME_LIMIT_MS),
    ),
  ]);
}
