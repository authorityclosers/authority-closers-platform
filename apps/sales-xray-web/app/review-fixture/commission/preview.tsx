"use client";

/**
 * Commission with made-up sellers, customers and sums, for looking at it: `?show=owner`
 * (default) everybody's with the questions that wait, `quiet` without them,
 * `seller` one seller's own, `profit` the seller's of the profit, `new` not
 * switched on yet. What is pressed changes nothing.
 */

import { useState, useSyncExternalStore } from "react";

import { CommissionRoute } from "../../leads/money/commission/commission-page";
import type {
  CommissionPage,
  Line,
  Rule,
  Seller,
} from "../../leads/money/commission/commission-client";
import { dayAfter } from "../../leads/money/money-words";
import { FixtureWorkspace } from "../leads/leads-preview";

const id = (n: number) =>
  `c1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RULE: Rule = {
  first_percent: 10,
  repeat_percent: 5,
  start: dayAfter(-60),
  pay_day: 5,
};
const line = (n: number, part: Partial<Line>): Line => ({
  line_id: String(n),
  lead_id: id(100 + n),
  name: "Meera Fictional",
  what: "The Quiet Habit × 100",
  received: 15_000,
  percent: 10,
  order: "first",
  commission: 1500,
  day: dayAfter(-n),
  state: "earned",
  paid_on: null,
  ...part,
});
const seller = (n: number, name: string, part: Partial<Seller>): Seller => ({
  person_id: id(n),
  name,
  rule: RULE,
  to_pay: 0,
  waiting: 0,
  paid: 0,
  next_pay_day: dayAfter(8),
  lines: [],
  more: 0,
  payouts: [],
  ...part,
});
const LINES = [
  line(1, {}),
  line(3, {
    name: "Shree Balaji Hardware and Electricals",
    what: null,
    received: 86_400,
    percent: 5,
    order: "repeat",
    commission: 4320,
  }),
  line(6, {
    name: "Kabir Fictional",
    received: -4975,
    commission: -497.5,
    state: "back",
  }),
  line(24, { commission: 2250, state: "paid", paid_on: dayAfter(-20) }),
];
const SELLERS = [
  seller(1, "Rohan Fictional", {
    to_pay: 5322.5,
    waiting: 2400,
    paid: 2250,
    lines: LINES,
    payouts: [
      {
        payout_id: "p1",
        day: dayAfter(-20),
        reference: "UPI 4021",
        amount: 2250,
        undone: false,
      },
    ],
  }),
  seller(2, "Venkatalakshmi Subramanian Example", { to_pay: 1243.75 }),
  seller(3, "Tara Sample", { rule: null, next_pay_day: null }),
];
const ask = (n: number, name: string, received: number) => ({
  lead_id: id(200 + n),
  due_id: `due-${n}`,
  name,
  what: "First order",
  received,
});

function pageOf(show: string): CommissionPage {
  const owner = show === "owner" || show === "quiet" || show === "new";
  const own =
    show === "profit"
      ? {
          ...SELLERS[0],
          rule: { ...RULE, of: "profit" as const },
          lines: LINES.map((one) => ({
            ...one,
            percent: null,
            of: "profit" as const,
          })),
          waits: [
            {
              lead_id: id(300),
              name: "Asha Sample",
              what: null,
              received: 8000,
            },
          ],
        }
      : SELLERS[0];
  return {
    on: show !== "new",
    can_set: owner,
    mine: owner ? null : own,
    choices:
      show === "new"
        ? null
        : { repeat: "customer", lasts: "always", web: true, fee_percent: 0 },
    sellers: owner ? SELLERS : [],
    questions:
      show === "owner"
        ? [
            {
              ...ask(1, "Zoya Sayyed", 12_000),
              people: SELLERS.slice(0, 2),
              why: "moved",
            },
          ]
        : [],
    nobody: [],
    same:
      show === "owner"
        ? [
            {
              lead_id: id(401),
              pay_id: "same-1",
              name: "Omkar Bhide",
              amount: 4000,
              link_day: dayAfter(-1),
              typed_day: dayAfter(-2),
            },
          ]
        : [],
    ...(show === "owner"
      ? {
          profit: true,
          costs: [
            { ...ask(2, "Joshi Dairy", 18_000), agreed: 18_000, guess: 9500 },
          ],
        }
      : {}),
  };
}

function install(show: string) {
  const real = window.fetch;
  window.fetch = async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : String(input),
      window.location.href,
    );
    const at = pathname.split("/v1/lead-desk/money/commission")[1];
    if (at === undefined) return real(input, init);
    const one = SELLERS.find((each) => at.startsWith(`/${each.person_id}`));
    return Response.json(one ?? pageOf(show));
  };
}

/** Inside the made-up workspace, so this page's answers go before its. */
function Shown() {
  // The address is read once the page is in a browser.
  const show = useSyncExternalStore(
    () => () => {},
    () => new URLSearchParams(window.location.search).get("show") || "owner",
    () => "",
  );
  const [ready, setReady] = useState("");
  if (!show) return null;
  if (ready !== show) {
    install(show);
    setReady(show);
    return null;
  }
  return <CommissionRoute />;
}

export function CommissionFixture() {
  return (
    <FixtureWorkspace>
      <Shown />
    </FixtureWorkspace>
  );
}
