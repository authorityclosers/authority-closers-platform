"use client";

/** The screens under Settings, AI answers: the hub's own ones lie over the
 *  whole app (settings/sections.tsx). */
import { AskedScreen } from "./asked-screen";
import { PracticeScreen } from "./practice";
import { SingleScreen } from "./single-screens";
import { TrainingFlow } from "./training-flow";
import { FullScreen } from "./training-frame";
import { HUB } from "./way";

export function TrainingScreen({ slug }: { slug: string }) {
  return (
    <FullScreen path={`${HUB}/${slug}`}>
      {slug === "train" ? (
        <TrainingFlow />
      ) : slug === "asked" ? (
        <AskedScreen />
      ) : slug === "practice" ? (
        <PracticeScreen />
      ) : slug === "things" || slug === "try" ? (
        <SingleScreen screen={slug} />
      ) : null}
    </FullScreen>
  );
}
