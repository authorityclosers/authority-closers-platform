import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { WaveformEnvelope } from "./source-waveform";

// The browser's measurement of the chosen file (decoded locally).
const measured = vi.hoisted(() => ({ envelope: null as unknown }));
vi.mock("./analysis-wave-file", () => ({
  useFileWave: (file: File | null) => (file ? measured.envelope : null),
}));

// What the voice is given to draw.
const drawn = vi.hoisted(() => ({
  props: null as null | { phase: string; envelope: unknown },
}));
vi.mock("./voice-stage/voice-stage", () => ({
  VoiceStage: (props: { phase: string; envelope: unknown }) => {
    drawn.props = props;
    return null;
  },
}));

const { AcquisitionFileStage } = await import("./acquisition-file-stage");

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const call = new File([new Uint8Array(2048)], "Discovery call.m4a", {
  type: "audio/mp4",
});
const wave = (durationMs: number): WaveformEnvelope => ({
  schema: "ac.sales-xray.waveform/1",
  kind: "rms_envelope",
  duration_ms: durationMs,
  points: Array.from({ length: 60 }, (_, index) => ({
    start_ms: Math.floor((index * durationMs) / 60),
    level: index % 3 ? 0.05 : 0.2,
  })),
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = () =>
  act(async () =>
    root.render(
      <AcquisitionFileStage
        files={[call]}
        selectedFile={call}
        maxBytes={32 * 1048576}
        maxMinutes={60}
        disabled={false}
        onSelect={() => {}}
        onRemove={() => {}}
        onClear={() => {}}
        onAddFiles={() => {}}
      />,
    ),
  );

it("draws the chosen call's own voice and says how long it is", async () => {
  measured.envelope = null;
  await render();
  // Not measured yet: no length, and nothing made up in its place.
  expect(host.querySelector("small")?.textContent).toBe("3 KB");
  expect(drawn.props).toMatchObject({ phase: "picked", envelope: null });
  measured.envelope = wave(1_508_000);
  await render();
  // Its facts and nothing else: no word that says what every file here is.
  expect(host.querySelector("small")?.textContent).toBe("25:08 · 3 KB");
  expect(drawn.props?.envelope).toBe(measured.envelope);
});

it("says before sending when a call is longer than the plan allows", async () => {
  measured.envelope = wave(72 * 60_000);
  await render();
  expect(host.querySelector("small")?.textContent).toBe(
    "1:12:00 · 3 KB · Longer than 60 min",
  );
});
