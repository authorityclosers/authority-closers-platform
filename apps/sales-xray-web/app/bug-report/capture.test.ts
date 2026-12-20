import { afterEach, expect, it, vi } from "vitest";
import { copyScreen, pictureSvg, screenFrame } from "./capture";

// Dipak, 20 Dec 2026: the shake picture was cut off at the bottom and the
// tab bar and Call bar were missing or drawn at the top. The picture is cut
// from the part of the window on the screen, and keeps the bars fixed to it.

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** The test browser loads no frames: the copy's frame for plain styles is
 *  this page, with a box of its own. */
function plainStyleFrame() {
  const body = document.createElement("div");
  vi.spyOn(
    HTMLIFrameElement.prototype,
    "contentDocument",
    "get",
  ).mockReturnValue({
    body,
    defaultView: window,
    createElement: (name: string) => document.createElement(name),
    createElementNS: (space: string, name: string) =>
      document.createElementNS(space, name),
  } as unknown as Document);
}

it("takes the whole window when nothing is zoomed", () => {
  expect(screenFrame({ innerWidth: 360, innerHeight: 780 })).toEqual({
    width: 360,
    height: 780,
    view: { left: 0, top: 0, width: 360, height: 780 },
    zoom: 1,
  });
});

it("takes the part on the screen when pinched in, as sharp as it is shown", () => {
  const frame = screenFrame({
    innerWidth: 360,
    innerHeight: 780,
    visualViewport: {
      width: 257,
      height: 557,
      offsetLeft: 40,
      offsetTop: 100,
      scale: 1.4,
    },
  });
  expect(frame.view).toEqual({ left: 40, top: 100, width: 257, height: 557 });
  expect(frame.zoom).toBe(1.4);
});

it("keeps the part on the screen inside the window when the page slid sideways", () => {
  // A line wider than the phone widened the window to 472 px; the screen
  // shows 360 of it, moved 200 px over.
  const frame = screenFrame({
    innerWidth: 472,
    innerHeight: 1023,
    visualViewport: {
      width: 360,
      height: 780,
      offsetLeft: 200,
      offsetTop: 0,
      scale: 1,
    },
  });
  expect(frame.width).toBe(472);
  expect(frame.view).toEqual({ left: 112, top: 0, width: 360, height: 780 });
});

it("never takes more than the window, with the keyboard opening", () => {
  const frame = screenFrame({
    innerWidth: 360,
    innerHeight: 430,
    visualViewport: {
      width: 360,
      height: 780,
      offsetLeft: 0,
      offsetTop: 0,
      scale: 1,
    },
  });
  expect(frame.view).toEqual({ left: 0, top: 0, width: 360, height: 430 });
});

it("draws the window's layout and cuts it to the part on the screen", () => {
  const frame = screenFrame({
    innerWidth: 360,
    innerHeight: 780,
    visualViewport: {
      width: 257,
      height: 557,
      offsetLeft: 40,
      offsetTop: 100,
      scale: 1.4,
    },
  });
  const svg = pictureSvg(frame, "<div></div>", "");
  expect(svg).toContain('width="257" height="557" viewBox="0 0 257 557"');
  expect(svg).toContain(
    '<foreignObject x="-40" y="-100" width="360" height="780">',
  );
});

/** Puts a box where the copy sees it on the screen. */
function placeAt(element: Element, top: number, height: number) {
  element.getBoundingClientRect = () =>
    ({
      top,
      bottom: top + height,
      left: 0,
      right: 360,
      width: 360,
      height,
      x: 0,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
}

it("keeps the tab bar when the frame holding it has scrolled off the screen", async () => {
  // The app's frame is one screen tall; a long lead page over it scrolls
  // the window past it, but the tab bar in it stays fixed to the window.
  const frame = document.createElement("div");
  frame.style.height = "780px";
  const row = document.createElement("div");
  row.textContent = "Fictional list row";
  const wrap = document.createElement("div");
  const tabs = document.createElement("nav");
  tabs.style.position = "fixed";
  tabs.style.bottom = "0px";
  tabs.textContent = "Home Leads";
  wrap.append(tabs);
  frame.append(row, wrap);
  document.body.append(frame);
  placeAt(frame, -1500, 780);
  placeAt(row, -1500, 60);
  placeAt(wrap, -1440, 0);
  placeAt(tabs, 716, 64);
  plainStyleFrame();

  const copy = await copyScreen(
    screenFrame({ innerWidth: 360, innerHeight: 780 }),
  );
  expect(copy?.querySelector("nav")?.textContent).toBe("Home Leads");
  // The rest of what is off the screen is left out.
  expect(copy?.textContent).not.toContain("Fictional list row");
});

it("keeps an empty box's hint in its own pale colour", async () => {
  const box = document.createElement("textarea");
  box.placeholder = "Write a reply";
  document.body.append(box);
  placeAt(box, 100, 40);
  plainStyleFrame();
  const copy = await copyScreen(
    screenFrame({ innerWidth: 360, innerHeight: 780 }),
  );
  expect(copy?.querySelector("textarea")?.className).toMatch(/sxcap\d+/);
  expect(copy?.dataset.pseudo).toContain("::placeholder{");
});
