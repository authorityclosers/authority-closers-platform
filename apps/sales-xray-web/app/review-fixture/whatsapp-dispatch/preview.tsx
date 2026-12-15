"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

import { AppCard, AppLogo, SubCard, cardStyles } from "../../leads/app-card";
import { WhatsAppDispatchPolicy } from "../../leads/whatsapp-dispatch-policy";
import type { WaNumber, WaStatus } from "../../leads/whatsapp-client";
import { applyTheme } from "../../lightbox/theme";

const NUMBER: WaNumber = {
  id: "00000000-0000-4000-8000-000000000001",
  displayNumber: "+1 202 555 0123",
  autoReplies: { firstReply: { on: false }, outOfHours: { on: false } },
  dispatchPolicy: {
    mode: "ALLOWLIST_ONLY",
    allowlist: ["+12025550123"],
    paused: false,
    revision: 1,
    enforced: true,
    globalStop: false,
  },
};

export function Preview() {
  const params = useSearchParams();
  const [number, setNumber] = useState<WaNumber>(() => {
    const state = params.get("state");
    return {
      ...NUMBER,
      dispatchPolicy: {
        ...NUMBER.dispatchPolicy!,
        ...(state === "stopped" ? { globalStop: true } : {}),
        ...(state === "rollout" ? { enforced: false } : {}),
        ...(state === "missing"
          ? { mode: null, paused: true, revision: 0, allowlist: [] }
          : {}),
      },
    };
  });
  useEffect(() => {
    const theme = params.get("theme") === "dark" ? "dark" : "light";
    applyTheme(document.documentElement, theme, theme);
    // All fixture writes are synthetic. Never forward a send or settings request.
    const previous = window.fetch;
    window.fetch = async (input, init) => {
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (["GET", "HEAD"].includes(method.toUpperCase()))
        return previous(input, init);
      return new Response(
        JSON.stringify({ detail: "Review only: no change was saved." }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      );
    };
    return () => {
      window.fetch = previous;
    };
  }, [params]);
  return (
    <main
      style={{
        maxWidth: 640,
        margin: "0 auto",
        padding: 20,
        minHeight: "100dvh",
        background: "var(--sx-bg)",
        color: "var(--sx-ink)",
      }}
    >
      <AppCard
        title="WhatsApp"
        logo={<AppLogo brands={["whatsapp"]} />}
        summary="Choose who this number can message."
      >
        <SubCard title="Business number" meta={number.displayNumber}>
          <WhatsAppDispatchPolicy
            number={number}
            onSaved={(status: WaStatus) => setNumber(status.numbers[0])}
          />
        </SubCard>
        {params.get("state") === "refresh" ? (
          <button
            data-sx-feature="review_whatsapp_dispatch_review_refresh_controls"
            type="button"
            className={cardStyles.secondary}
            onClick={() =>
              setNumber((previous) => ({
                ...previous,
                dispatchPolicy: {
                  ...previous.dispatchPolicy!,
                  revision: previous.dispatchPolicy!.revision + 1,
                  paused: true,
                },
              }))
            }
          >
            Review: refresh controls
          </button>
        ) : null}
      </AppCard>
    </main>
  );
}
