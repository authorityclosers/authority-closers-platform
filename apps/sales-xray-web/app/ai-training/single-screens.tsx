"use client";

/** "Things to send" and "Try it" by themselves, opened from the hub. */
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { haptic } from "../ui/haptics";
import { Waiting } from "../welcome/company/company-screens";
import { saveTrial } from "./client";
import { ThingsScreen } from "./screens/things";
import { TrialScreen } from "./screens/trial";
import { useTraining } from "./store";
import { deskOf, Frame, NotYours, type Refusal } from "./training-frame";
import { reasonOf } from "./training-flow";
import { carry, HUB, leaveFor, markWay } from "./way";
import { cardFor } from "./words";

export function SingleScreen({ screen }: { screen: "things" | "try" }) {
  const { view, failed, denied, retry, read, set } = useTraining();
  const router = useRouter();
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [busy, setBusy] = useState(false);
  const head = { titleId, heading };
  useEffect(() => markWay(), []);
  const leave = () => leaveFor(HUB, (to) => router.replace(to));
  const card = (place: string) =>
    router.push(`${HUB}/train?card=${encodeURIComponent(place)}&from=things`);
  const refused = (error: unknown) => {
    haptic("error");
    setRefusal({ message: reasonOf(error) });
  };
  async function good() {
    if (!view?.canEdit) return leave();
    setBusy(true);
    setRefusal(null);
    try {
      set(await saveTrial());
      haptic("success");
      leave();
    } catch (error) {
      refused(error);
    }
    setBusy(false);
  }
  return (
    <Frame
      view={view}
      desk={deskOf(view, {
        at: screen === "things" ? "things" : "trial",
        people: screen === "try" ? 1 : 0,
        lamp: true,
      })}
      screen={view ? screen : `${screen}:wait`}
      titleId={titleId}
      busy={busy}
      refusal={refusal}
      onBack={leave}
      side={null}
    >
      {denied ? (
        <NotYours {...head} />
      ) : !view ? (
        <Waiting {...head} failed={failed} onRetry={retry} />
      ) : screen === "things" ? (
        <ThingsScreen
          {...head}
          view={view}
          word="Done"
          busy={busy}
          onCard={card}
          onSaved={async () => {
            setRefusal(null);
            await read();
            haptic("success");
          }}
          onRefused={refused}
          onNext={leave}
        />
      ) : (
        <TrialScreen
          {...head}
          view={view}
          busy={busy}
          onGood={() => void good()}
          onChange={(words) => {
            const to = cardFor(words, view);
            carry(words);
            router.push(
              `${HUB}/train?card=${to.place}&from=trial${to.question ? `&question=${encodeURIComponent(to.question)}` : ""}`,
            );
          }}
          onNext={leave}
        />
      )}
    </Frame>
  );
}
