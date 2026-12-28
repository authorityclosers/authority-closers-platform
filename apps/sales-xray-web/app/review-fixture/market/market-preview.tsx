"use client";

/**
 * Your market with made-up companies, for screenshots: `?known=` is nothing |
 * waiting | all | price (no distance known); `&view=week|say` opens a part by
 * tapping it. Every change works; nothing leaves the browser.
 */
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { example } from "../../market/market-example";
import type { MarketOn } from "../../market/market-client";
import { MarketView } from "../../market/market-page";

const KNOWN: Record<string, MarketOn> = {
  all: example,
  price: {
    ...example,
    map_credit: null,
    rivals: example.rivals.map((rival) => ({ ...rival, at: null })),
  },
  waiting: {
    ...example,
    rivals: [],
    news: [],
    says: [],
    also_named: [],
    rivals_on: null,
    news_on: null,
    waiting: "rivals",
    map_credit: null,
  },
  nothing: {
    ...example,
    asks: null,
    rivals: [],
    news: [],
    says: [],
    also_named: [],
    rivals_on: null,
    news_on: null,
    map_credit: null,
  },
};

function Inner() {
  const known = useSearchParams().get("known") ?? "all";
  const [market, setMarket] = useState(KNOWN[known] ?? example);
  useState(() => {
    if (typeof window === "undefined") return;
    const real = window.fetch.bind(window);
    let now = market;
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes("/v1/")) return real(input, init);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<
        string,
        unknown
      >;
      const id = url.split("/").at(-1);
      if (url.includes("/says/"))
        now = {
          ...now,
          says: now.says.map((card) =>
            card.id === id ? { ...card, ...body } : card,
          ),
        };
      if (url.endsWith("/asks"))
        now = { ...KNOWN.waiting, asks: body as MarketOn["asks"] };
      if (url.includes("/rivals/") && body.away)
        now = { ...now, rivals: now.rivals.filter((one) => one.id !== id) };
      return new Response(JSON.stringify(now), {
        headers: { "content-type": "application/json" },
      });
    };
  });
  return <MarketView market={market} onMarket={setMarket} />;
}

export function MarketPreview() {
  return (
    <main style={{ maxWidth: 1180, margin: "0 auto", padding: "0 16px" }}>
      <Suspense>
        <Inner />
      </Suspense>
    </main>
  );
}
