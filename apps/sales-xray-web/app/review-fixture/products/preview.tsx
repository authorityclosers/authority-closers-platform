"use client";

/**
 * Products with made-up things and prices, for looking at them: `?show=empty`
 * nothing yet, `list` a price list that waits for its product, `one` a single
 * product, `seller` who can't change them, `failed` no answer, `waiting`,
 * `full` a hundred of them. What is pressed changes this page's own copy.
 */

import { useState, useSyncExternalStore } from "react";

import {
  ProductsRoute,
  ProductsSkeleton,
} from "../../leads/products/products-page";
import type {
  Found,
  FoundList,
  Parts,
  Product,
  ProductsData,
} from "../../leads/products/products-client";
import { FixtureWorkspace } from "../leads/leads-preview";

let made = 0;
function product(part: Partial<Product> & { name: string }): Product {
  made += 1;
  return {
    product_id: `${made}`.padStart(12, "0"),
    prices: [],
    versions: [],
    stock: null,
    left: null,
    resting: false,
    out: false,
    picture: null,
    link: "",
    code: "",
    group: "",
    words: "",
    usual: false,
    mark: `${made}:0`,
    asked: 0,
    won: 0,
    money: 0,
    ...part,
  };
}
const line = (...prices: [number, number][]) =>
  prices.map(([from, price]) => ({ from, price }));

export function shelf(show: string): Product[] {
  if (show === "empty" || show === "list") return [];
  const all = [
    product({
      name: "The Quiet Habit",
      prices: line([1, 200], [25, 180], [100, 150]),
      versions: [
        { version_id: "v1", name: "Hardcover", price: 320, stock: null },
        { version_id: "v2", name: "Marathi", price: null, stock: null },
      ],
      picture: "p1",
      usual: true,
      asked: 38,
      won: 9,
      money: 146_000,
      link: "https://shop.example/quiet-habit",
      words: "A small book on starting again. 144 pages, printed in Pune.",
    }),
    product({
      name: "Brass Desk Lamp with a Long Name for the Study",
      prices: line([1, 2400], [25, 2150]),
      picture: "p2",
      asked: 12,
      won: 4,
      money: 38_400,
      stock: 3,
      left: 3,
    }),
    product({
      name: "Blue Mug",
      prices: line([1, 249], [25, 220], [100, 185]),
      picture: "p3",
      asked: 7,
    }),
    product({
      name: "Letters to a Young Seller",
      prices: line([1, 180], [100, 140]),
      picture: "p4",
      asked: 5,
      won: 1,
      money: 180,
    }),
    product({
      name: "Workshop for Teams",
      prices: line([1, 45_000]),
      asked: 3,
    }),
    product({ name: "Reading Journal", prices: line([1, 120], [100, 90]) }),
    product({
      name: "Gift Box",
      versions: [
        { version_id: "v3", name: "Small", price: 499, stock: 0 },
        { version_id: "v4", name: "Large", price: 899, stock: 0 },
      ],
      left: 0,
    }),
    product({ name: "Old Calendar", prices: line([1, 60]), resting: true }),
    product({ name: "Sticker Sheet", out: true, prices: line([1, 20]) }),
  ];
  if (show === "one") return [{ ...all[0], picture: null }];
  if (show === "full")
    for (let at = 1; at <= 92; at += 1)
      all.push(
        product({
          name: `Pocket Guide ${at}`,
          prices: line([1, 90 + at], [100, 70 + at]),
        }),
      );
  return all;
}

const FOUND: Found[] = [
  ["The Quiet Habit", line([1, 210], [100, 150]), "changed", 200],
  ["Evening Pages", line([1, 240], [50, 199]), "new", null],
  ["Garden Bench, Teak", line([1, 12_500]), "new", null],
  ["Blue Mug", line([1, 249]), "same", null],
].map(
  ([name, prices, fate, was]) =>
    ({
      name,
      prices,
      versions: [],
      stock: null,
      link: "",
      code: "",
      group: "",
      words: "",
      picture: "",
      resting: false,
      rounded: false,
      at: [2],
      fate,
      was,
    }) as Found,
);

function world(show: string) {
  let products = shelf(show);
  const page = (): ProductsData => ({
    products,
    can_change: show !== "seller",
    days: 90,
    price_list: show === "list" ? line([1, 249], [50, 199], [100, 179]) : [],
    most: 300,
  });
  const change = (id: string, parts: Parts) => {
    products = products.map((one) =>
      one.product_id === id
        ? ({
            ...one,
            ...Object.fromEntries(
              Object.entries(parts).filter(([key]) => key !== "mark"),
            ),
            mark: `${one.mark}+`,
          } as Product)
        : one,
    );
    return page();
  };
  const found = (more: Partial<FoundList>): FoundList => ({
    rows: FOUND,
    left: [],
    columns: [],
    headers: [],
    pieces: [],
    tabs: [],
    tab: null,
    host: null,
    by: null,
    room: 290,
    ...more,
  });
  const answer = (
    path: string,
    method: string,
    sent: string,
  ): object | null => {
    const body = sent.startsWith("{") ? JSON.parse(sent) : {};
    if (path === "" && method === "GET") return page();
    if (path === "" && method === "POST") {
      products = [
        ...products,
        product({ versions: [], ...body, picture: null }),
      ];
      return page();
    }
    if (path === "/site/check") return found({ host: "shop.example" });
    if (path === "/list/check")
      return found({
        headers: ["Item", "Rate", "100+"],
        columns: [
          { name: "name", header: "Item" },
          { name: "price", header: "Rate" },
        ],
        left: [{ at: 7, said: "Old Lamp", fault: "price" }],
      });
    if (path === "/take") {
      const fresh = (body.rows as Found[]).filter(
        (row) => !products.some((one) => one.name === row.name),
      );
      products = [
        ...products,
        ...fresh.map((row) => product({ name: row.name, prices: row.prices })),
      ];
      return {
        batch: "0".repeat(12),
        added: fresh.length,
        changed: body.rows.length - fresh.length,
        same: 0,
        pictures: [],
        page: page(),
      };
    }
    if (path.endsWith("/picture"))
      return change(path.split("/")[1], { picture: "p2" } as Parts);
    if (method === "PATCH") return change(path.slice(1), body);
    return page();
  };
  const real = window.fetch;
  window.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input
          : input.url,
      window.location.href,
    );
    const base = "/v1/lead-desk/products";
    if (!url.pathname.startsWith(base)) return real(input, init);
    const path = url.pathname.slice(base.length);
    await new Promise((done) => setTimeout(done, 200));
    if (show === "failed")
      return Response.json(
        { detail: "The products didn’t load. Try again." },
        { status: 503 },
      );
    return Response.json(
      answer(
        path,
        init?.method ?? "GET",
        typeof init?.body === "string" ? init.body : "",
      ),
    );
  };
}

/** Inside the made-up workspace, so this page's answers go before its. */
function Shown() {
  // The address is read once the page is in a browser.
  const show = useSyncExternalStore(
    () => () => {},
    () => new URLSearchParams(window.location.search).get("show") || "wall",
    () => "",
  );
  const [ready, setReady] = useState("");
  if (!show) return null;
  if (ready !== show) {
    world(show);
    setReady(show);
    return null;
  }
  return show === "waiting" ? <ProductsSkeleton /> : <ProductsRoute />;
}

export function ProductsFixture() {
  return (
    <FixtureWorkspace>
      <Shown />
    </FixtureWorkspace>
  );
}
