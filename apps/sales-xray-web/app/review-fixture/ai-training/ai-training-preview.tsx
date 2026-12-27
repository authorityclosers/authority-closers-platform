"use client";

/**
 * Teaching the AI with a made-up company, for screenshots: `?known=` is where
 * it begins (ai-training/examples.json: nothing_known, found_things, two_to_go,
 * ready, auto …), `&scene=` another kind of business, `&screen=` one of
 * hub|train|things|try|asked|practice|uses, `&card=` the card to open. `&off=1`: AI answers
 * are not switched on; `&unread=1`: the website can't be read. The whole flow
 * can be tapped through; nothing leaves the browser.
 */
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { WhatItUses } from "../../ai-memory/what-it-uses";
import { AskedScreen } from "../../ai-training/asked-screen";
import examples from "../../ai-training/examples.json";
import { PracticeScreen } from "../../ai-training/practice";
import { SingleScreen } from "../../ai-training/single-screens";
import { TrainingServer, type Known } from "../../ai-training/test-server";
import { FullScreen } from "../../ai-training/training-frame";
import { TrainingFlow } from "../../ai-training/training-flow";
import { TrainingHub } from "../../ai-training/training-hub";
import { aiMemoryAnswer } from "../_fixtures/ai-memory";

type Trades = {
  first: string[];
  trades: {
    id: string;
    name: string;
    scene: string;
    branches: { id: string; label: string }[];
  }[];
};
const PATH = "/review-fixture/ai-training";

function pretend(params: URLSearchParams, trades: Trades) {
  const known = params.get("known") ?? "two_to_go";
  const scene = params.get("scene");
  const kind = trades.trades.find((trade) => trade.scene === scene);
  const server = new TrainingServer(
    known in examples ? (known as Known) : "two_to_go",
    {
      ...(kind
        ? {
            trade: {
              id: kind.id,
              name: kind.name,
              scene: kind.scene,
              branch: null,
            },
          }
        : {}),
      ...(params.get("off") ? { available: false } : {}),
    },
  );
  server.reads = !params.get("unread");
  server.slow = 1;
  const company = {
    answers: {} as Record<string, unknown>,
    trade: null as Trades["trades"][number] | null,
  };
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : String(input),
      window.location.origin,
    );
    const method = init?.method ?? "GET";
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : {};
    const json = (value: unknown, status = 200) =>
      new Promise<Response>((resolve) =>
        setTimeout(
          () =>
            resolve(
              new Response(JSON.stringify(value), {
                status,
                headers: { "content-type": "application/json" },
              }),
            ),
          method === "GET" ? 60 : 260,
        ),
      );
    if (!url.pathname.startsWith("/v1/")) return real(input, init);
    const path = url.pathname.replace("/v1/lead-desk", "");
    if (path === "/company-profile/trades") return json(trades);
    if (path.startsWith("/company-profile")) {
      if (method === "PUT") {
        const picked = trades.trades.find((trade) => trade.id === body.trade);
        if (path.endsWith("/sells")) company.trade = picked ?? null;
        server.view.trade = company.trade && {
          id: company.trade.id,
          name: company.trade.name,
          scene: company.trade.scene,
          branch: null,
        };
        company.answers[path.split("/").pop()!] = body;
      }
      return json({
        steps: [
          "sells",
          ...(company.trade?.branches.length ? ["closest"] : []),
        ],
        trade: company.trade,
        answers: company.answers,
      });
    }
    const known = aiMemoryAnswer(method, path, body);
    if (known) return json(known);
    const answer = server.handle(method, path, body);
    return json(answer.body, answer.status);
  };
  return server;
}

function Preview({ trades }: { trades: Trades }) {
  const params = useSearchParams();
  // One server for the visit, before the first read.
  useState(() =>
    typeof window === "undefined"
      ? null
      : pretend(new URLSearchParams(params.toString()), trades),
  );
  const screen = params.get("screen") ?? "train";
  if (screen === "uses")
    return (
      <div style={{ maxWidth: 760, margin: "0 auto", padding: "16px" }}>
        <WhatItUses />
      </div>
    );
  if (screen === "hub")
    return (
      <div style={{ maxWidth: 760, margin: "0 auto", padding: "0 16px" }}>
        <TrainingHub />
      </div>
    );
  return (
    <FullScreen path={PATH}>
      {screen === "asked" ? (
        <AskedScreen />
      ) : screen === "practice" ? (
        <PracticeScreen />
      ) : screen === "things" || screen === "try" ? (
        <SingleScreen screen={screen} />
      ) : (
        <TrainingFlow />
      )}
    </FullScreen>
  );
}

export function AiTrainingPreview({ trades }: { trades: unknown }) {
  return (
    <Suspense>
      <Preview trades={trades as Trades} />
    </Suspense>
  );
}
