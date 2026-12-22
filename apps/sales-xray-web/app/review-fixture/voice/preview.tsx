"use client";

import { useEffect, useState } from "react";

import type { WaveformEnvelope } from "../../source-waveform";
import { VoiceStage, type VoicePhase } from "../../voice-stage/voice-stage";
import { VoiceMark } from "../../voice-stage/voice-mark";
import { repeatable } from "../../voice-stage/voice-shapes";

const TOUR: VoicePhase[] = [
  "picked",
  "sending",
  "listening",
  "finding",
  "writing",
  "ready",
];

/** A made-up call: turns of two people, pauses, a few louder passages. */
function madeUpCall(): WaveformEnvelope {
  const random = repeatable(7);
  const points: WaveformEnvelope["points"] = [];
  let turn = 0;
  let loud = 0.4;
  for (let index = 0; index < 900; index += 1) {
    if (turn <= 0) {
      turn = 8 + Math.floor(random() * 34);
      loud = random() < 0.16 ? 0.03 : 0.22 + random() ** 1.6 * 0.72;
    }
    turn -= 1;
    points.push({
      start_ms: index * 400,
      level: Math.min(1, loud * (0.45 + random() * 0.55)),
    });
  }
  return {
    schema: "ac.sales-xray.waveform/1",
    kind: "rms_envelope",
    duration_ms: 360_000,
    points,
  };
}

export function VoicePreview({
  phase,
  arrived,
  quiet,
  tour,
}: {
  phase: string;
  arrived?: number;
  quiet: boolean;
  tour: boolean;
}) {
  const [call] = useState(madeUpCall);
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!tour) return;
    const timer = setInterval(
      () => setStep((value) => (value + 1) % TOUR.length),
      3_200,
    );
    return () => clearInterval(timer);
  }, [tour]);
  const shown = tour ? TOUR[step] : (phase as VoicePhase);
  return (
    <main
      style={{ display: "grid", minHeight: "100dvh", alignContent: "center" }}
    >
      <div style={{ height: "min(46dvh, 380px)" }}>
        <VoiceStage
          envelope={quiet ? null : call}
          phase={shown}
          arrived={arrived}
        />
      </div>
      <p
        style={{
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          gap: 20,
        }}
      >
        {(["working", "done", "rest"] as const).map((state) => (
          <span key={state} style={{ display: "flex", alignItems: "center" }}>
            <VoiceMark state={state} className="voice-large" />
            <VoiceMark state={state} />
          </span>
        ))}
        <style>{".voice-large { width: 56px; height: 56px; }"}</style>
      </p>
    </main>
  );
}
