"use client";

/**
 * The map with a made-up company, for screenshots: `?known=` is all | empty |
 * lost (cities nobody can place) | seller | failed | reading; `&others=no`
 * leaves the other companies out; `&flat=1` draws it without the live map.
 * The people in a place are made up in the browser; nothing leaves it.
 */
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";

import { example as market } from "../../market/market-example";
import type { LeadMap, People, PeopleKind } from "../../map/map-client";
import { example } from "../../map/map-example";
import { MapView } from "../../map/map-page";
import { ofLens } from "../../map/map-words";
import type { Read } from "../../map/use-map-data";

const none: LeadMap = {
  ...example,
  leads: 0,
  customers: 0,
  without: 0,
  unplaced: 0,
  unplaced_most: [],
  places: [],
};
const KNOWN: Record<string, Read<LeadMap>> = {
  all: { at: "here", is: example },
  empty: { at: "here", is: none },
  lost: { at: "here", is: { ...none, leads: 20, without: 20 } },
  seller: {
    at: "here",
    is: {
      ...example,
      scope: "mine",
      shows_ads: false,
      places: example.places
        .slice(0, 5)
        .map((one) => ({ ...one, meta: null, google: null })),
    },
  },
  failed: { at: "failed" },
  reading: { at: "reading" },
};
const NAMES = [
  "Asha Sample",
  "Ravi Example",
  "Meera Madeup",
  "Venkatalakshmi Subramanian Example",
  "Kabir Fictional",
  "Tara Sample",
];

function peopleOf(key: string, kind: PeopleKind, offset: number): People {
  const place = example.places.find((one) => one.key === key)!;
  const total = ofLens(place, kind);
  const people = Array.from(
    { length: Math.min(30, total - offset) },
    (_, n) => ({
      lead_id: `00000000-0000-4000-8000-${String(offset + n).padStart(12, "0")}`,
      name: NAMES[(offset + n) % NAMES.length],
      company: n % 3 ? null : "Sample Homes",
      typed: n % 4 === 1 ? `Baner, ${place.name}` : null,
      stage:
        kind === "customers"
          ? "won"
          : ["new", "follow_up", "interested"][n % 3],
      owner_name: n % 2 ? "Nisha Example" : "Rahul Example",
      ad: n % 3 === 0 ? ("meta" as const) : n % 5 ? null : ("google" as const),
    }),
  );
  const next = offset + people.length;
  return {
    key,
    name: place.name,
    total,
    people,
    next_offset: next < total ? next : null,
  };
}

function Inner() {
  const asked = useSearchParams();
  useState(() => {
    if (typeof window === "undefined") return;
    const real = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      const found =
        /\/v1\/lead-desk\/map\/places\/([^?]+)\?kind=(\w+)&offset=(\d+)/.exec(
          url,
        );
      return found
        ? Response.json(
            peopleOf(found[1], found[2] as PeopleKind, Number(found[3])),
          )
        : real(input, init);
    };
  });
  return (
    <MapView
      read={KNOWN[asked.get("known") ?? "all"] ?? KNOWN.all}
      market={asked.get("others") === "no" ? null : market}
      onAgain={() => {}}
      flat={asked.get("flat") === "1"}
    />
  );
}

export function MapPreview() {
  return (
    // On phones the map is fixed. Give its standalone preview the same
    // viewport as the app shell, even when nothing is in normal flow.
    <main style={{ minHeight: "100dvh" }}>
      <Suspense>
        <Inner />
      </Suspense>
    </main>
  );
}
