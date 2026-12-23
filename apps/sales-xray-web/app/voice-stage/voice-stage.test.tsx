import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VoiceMark } from "./voice-mark";
import { voiceGrains, voiceLevels } from "./voice-shapes";
import { lightDevice, voiceAim, VoiceStage, voiceStep } from "./voice-stage";
import { restingPlace } from "./voice-still";

describe("where each step takes the picture", () => {
  it("lights the voice as far as the file has really gone", () => {
    expect(voiceAim("sending", 0.4).lit).toBe(0.4);
    expect(voiceAim("sending", 7).lit).toBe(1);
    expect(voiceAim("sending", -1).lit).toBe(0);
    // Not known yet: all of it, with the light passing along; no invented share.
    expect(voiceAim("sending").lit).toBe(1);
    expect(voiceAim("sending").hear).toBeGreaterThan(0);
  });

  it("goes voice, moments, page, open; and rests when it is stopped", () => {
    expect(voiceAim("listening")).toMatchObject({
      gather: 0,
      page: 0,
      open: 0,
    });
    expect(voiceAim("finding")).toMatchObject({ gather: 1, page: 0, open: 0 });
    expect(voiceAim("writing")).toMatchObject({ gather: 1, page: 1, open: 0 });
    expect(voiceAim("ready")).toMatchObject({ gather: 1, page: 1, open: 1 });
    expect(voiceAim("rest")).toMatchObject({ rest: 1, open: 0 });
  });

  it("arrives in about a second and a half, and stays there", () => {
    let now = voiceAim("listening");
    const to = voiceAim("finding");
    for (let frame = 0; frame < 45; frame += 1)
      now = voiceStep(now, to, 1 / 60);
    expect(now.gather).toBeGreaterThan(0.4);
    expect(now.gather).toBeLessThan(0.6);
    for (let frame = 0; frame < 60; frame += 1)
      now = voiceStep(now, to, 1 / 60);
    expect(now.gather).toBe(1);
  });

  it("parts the voices, and lets them go to the moments from their own rows", () => {
    let now = voiceAim("listening");
    for (let frame = 0; frame < 80; frame += 1)
      now = voiceStep(now, voiceAim("voices"), 1 / 60);
    expect(now).toMatchObject({ split: 1, gather: 0 });
    now = voiceStep(now, voiceAim("finding"), 0.25);
    expect(now.split).toBe(1);
    expect(now.gather).toBeGreaterThan(0);
  });

  it("shows the two rows as a still too", () => {
    const grains = voiceGrains(voiceLevels(null), 360, 300, 900, [
      { voice: 0, from: 0, to: 1 },
    ]);
    for (let at = 5 * 17; at < grains.length; at += 17) {
      const [, y] = restingPlace(grains, at, "voices", 300, 360);
      if (grains[at + 3] === 0) expect(y < 150).toBe(grains[at + 2] < 0);
      expect(y).toBeGreaterThan(-10);
      expect(y).toBeLessThan(310);
    }
  });

  it("draws the lighter film on a phone with few cores or little memory", () => {
    expect(lightDevice({ hardwareConcurrency: 4, deviceMemory: 4 })).toBe(true);
    expect(lightDevice({ hardwareConcurrency: 8, deviceMemory: 2 })).toBe(true);
    expect(lightDevice({ hardwareConcurrency: 8, deviceMemory: 4 })).toBe(
      false,
    );
    // An iPhone tells no memory.
    expect(lightDevice({ hardwareConcurrency: 6 })).toBe(false);
  });

  it("opens in under a second, however slow the device draws", () => {
    let now = voiceAim("writing");
    for (let frame = 0; frame < 4; frame += 1)
      now = voiceStep(now, voiceAim("ready"), 0.25);
    expect(now.open).toBe(1);
  });
});

describe("on the page", () => {
  let root: Root;
  let box: HTMLElement;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    box = document.body.appendChild(document.createElement("div"));
    root = createRoot(box);
  });
  afterEach(() => {
    act(() => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  });

  it("is one named picture and says which step it shows, also without graphics", () => {
    act(() =>
      root.render(
        <VoiceStage envelope={null} phase="listening" label="Your call" />,
      ),
    );
    const stage = box.querySelector('[role="img"]');
    expect(stage?.getAttribute("aria-label")).toBe("Your call");
    expect(stage?.getAttribute("data-phase")).toBe("listening");
    act(() =>
      root.render(
        <VoiceStage envelope={null} phase="rest" label="Your call" />,
      ),
    );
    expect(box.querySelector('[role="img"]')).toBe(stage);
    expect(stage?.getAttribute("data-phase")).toBe("rest");
  });

  it("the small one is quiet for a screen reader: the words beside it speak", () => {
    act(() => root.render(<VoiceMark state="done" className="mine" />));
    const mark = box.querySelector("span");
    expect(mark?.getAttribute("aria-hidden")).toBe("true");
    expect(mark?.getAttribute("data-state")).toBe("done");
    expect(mark?.className).toContain("mine");
  });
});
