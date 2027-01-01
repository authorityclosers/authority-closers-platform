"use client";

/**
 * Money to collect with made-up people and amounts, for looking at it:
 * `?show=empty` nobody yet, `clear` all paid, `seller` one seller's own,
 * `links` payment links of the company's own Razorpay, `samelinks` with a "Same?" question, `noupi` no UPI address, `cold` outside the 24 hours, `nowa` no number.
 * What is pressed changes this page's own copy; nothing is sent anywhere.
 */

import { Suspense, useState } from "react";

import { MoneyRoute } from "../../leads/money/money-page";
import type {
  Ask,
  ListCheck,
  MoneyPageData,
  MoneySettings,
  PersonMoney,
} from "../../leads/money/money-client";
import {
  dayAfter,
  dayWords,
  daysTo,
  rupees,
} from "../../leads/money/money-words";
import type { PayLink } from "../../leads/products/products-client";
import { FixtureWorkspace } from "../leads/leads-preview";

const SELLERS = [
  ["a1000000-0000-4000-8000-000000000001", "Rohan Fictional"],
  ["a1000000-0000-4000-8000-000000000002", "Meera Sample"],
] as const;
type Someone = [string, number, number | null, string | null, number, number?];
const PEOPLE: Someone[] = [
  ["Joshi Dairy", 120000, -12, "Second part", 0],
  ["Meena Salvi", 86000, -9, null, 1],
  ["Omkar Bhide", 74000, -4, "Bill 2041", 0, 3],
  ["Shree Balaji Hardware and Electricals", 1250000, -1, null, 1],
  ["Anil Shinde", 110000, 0, "Advance", 0],
  ["Shirish Pawar", 40000, 3, null, 1],
  ["Latika Bhosale", 30000, 5, "Last part", 0],
  ["Zoya Sayyed", 8450.5, null, null, 1],
];
const id = (n: number) =>
  `b1000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`;

function person(
  [name, left, away, what, seller, promise]: Someone,
  n: number,
): PersonMoney {
  const due = away === null ? null : dayAfter(away);
  return {
    person: {
      lead_id: id(n),
      name,
      phone_last4: "0110",
      phone: `+9198111001${String(10 + n)}`,
      owner_person_id: SELLERS[seller][0],
      owner_name: SELLERS[seller][1],
      left,
      due,
      days_late: Math.max(0, -(away ?? 0)),
      promised: promise ? dayAfter(promise) : null,
      reminded_at: null,
      can_change: true,
    },
    dues: [
      {
        due_id: `due-${n}`,
        amount: left,
        left,
        due,
        days_late: Math.max(0, -(away ?? 0)),
        what,
        ref: null,
        source: "file",
        file: "outstanding.xlsx",
        by: SELLERS[0][1],
        at: new Date().toISOString(),
      },
    ],
    pays: [],
  };
}

function world(show: string) {
  const all = new Map<string, PersonMoney>();
  if (show !== "empty")
    PEOPLE.slice(0, show === "seller" ? 3 : undefined).forEach((one, n) =>
      all.set(id(n), person(one, n)),
    );
  const came: MoneyPageData["came"] = [];
  const pay = (
    at: PersonMoney,
    amount: number,
    how: string,
    command: string = crypto.randomUUID(),
  ) => {
    let rest = amount;
    for (const due of at.dues) {
      const part = Math.min(rest, due.left);
      due.left -= part;
      rest -= part;
    }
    at.person.left -= amount;
    const one = {
      pay_id: command.replaceAll("-", ""),
      amount,
      how,
      by: SELLERS[0][1] as string,
      at: new Date().toISOString(),
      undone_by: null,
      undone_at: null,
    };
    at.pays.unshift(one);
    came.unshift({
      ...one,
      lead_id: at.person.lead_id,
      name: at.person.name,
      can_change: true,
    });
  };
  if (show !== "empty") {
    const paid = person(["Hemant Rane", 160000, -2, null, 0], 20);
    all.set(id(20), paid);
    pay(paid, 160000, "upi");
  }
  if (show === "clear")
    for (const one of all.values())
      if (one.person.left) pay(one, one.person.left, "cash");
  const setup: MoneySettings = {
    revision: 1,
    upi: show === "noupi" ? null : "fictionalhomes@okbank",
    payee: show === "noupi" ? null : "Fictional Homes",
    suggested_upi: show === "noupi" ? "fictionalhomes@okbank" : null,
    company: "Fictional Homes",
    ladder: false,
    steps: ["before", "day", "after3", "after7"],
    whatsapp: show === "nowa" ? "no_number" : "ready",
    template: "payment_reminder",
    sample:
      "Hi Asha, a small reminder from Fictional Homes: your payment of ₹5,000 is due on 28 Dec. If you have already paid, please ignore this.",
    can_set_upi: show !== "seller",
    can_manage: show !== "seller",
    pay_link: show.endsWith("links"),
  };
  const page = (): MoneyPageData => {
    const rows = [...all.values()]
      .map((one) => one.person)
      .filter((row) => row.left > 0);
    const late = rows.filter((row) => row.days_late > 0);
    return {
      total: rows.reduce((sum, row) => sum + row.left, 0),
      people: rows.length,
      late: late.length,
      late_left: late.reduce((sum, row) => sum + row.left, 0),
      most_days: Math.max(0, ...late.map((row) => row.days_late)),
      promised: rows.filter((row) => row.promised && daysTo(row.promised) >= 0)
        .length,
      came_in: came.reduce((sum, one) => sum + one.amount, 0),
      rows: structuredClone(rows),
      asks: structuredClone(rows.filter((row) => row.same?.length)),
      more: 0,
      came: structuredClone(came),
      sold: 2,
      last_list: {
        file_id: id(90),
        name: "outstanding.xlsx",
        rows: 8,
        at: new Date().toISOString(),
      },
      can_add: true,
      can_manage: setup.can_manage,
    };
  };
  const ask = (at: PersonMoney, language: string | null): Ask => {
    const { person: who } = at;
    const late = who.days_late > 0;
    const day = who.due ? dayWords(who.due) : "";
    const words = {
      en: `Hi ${who.name}, a small reminder from Fictional Homes: ${rupees(who.left)} ${late ? `was due by ${day}` : "is still to be paid"}. If you have already paid, thank you, please ignore this message.`,
      hi: `नमस्ते ${who.name}, Fictional Homes की ओर से एक छोटी याद: ${rupees(who.left)} का भुगतान बाकी है। अगर आप भुगतान कर चुके हैं तो धन्यवाद, इस संदेश पर ध्यान न दें।`,
      mr: `नमस्कार ${who.name}, Fictional Homes कडून एक छोटी आठवण: ${rupees(who.left)} चे पेमेंट बाकी आहे. पैसे भरले असतील तर धन्यवाद, या संदेशाकडे दुर्लक्ष करा.`,
    };
    const code = (language ?? "en") as keyof typeof words;
    const cold = show === "cold";
    const none = show === "nowa";
    return {
      can_send: !none,
      how: none ? null : cold ? "template" : "words",
      text:
        words[code] +
        (cold || !setup.upi
          ? ""
          : `\n\nYou can pay by UPI: ${setup.upi} (${setup.payee})`),
      language: code,
      languages: cold ? ["en"] : ["en", "hi", "mr"],
      amount: who.left,
      day: who.due,
      with_qr: !cold && !none && setup.upi !== null,
      upi: cold ? null : setup.upi,
      payee: cold ? null : setup.payee,
      mark: "sample",
      needs_yes: cold,
      why: none ? "number" : null,
      words: none ? "Your company’s WhatsApp isn’t connected yet." : null,
    };
  };
  const check: ListCheck = {
    file_name: "outstanding.xlsx",
    digest: "0".repeat(64),
    headers: ["Party's Name", "Mobile", "Bill No", "Pending Amount", "Due on"],
    columns: {
      name: "Party's Name",
      phone: "Mobile",
      amount: "Pending Amount",
      due: "Due on",
      ref: "Bill No",
    },
    tabs: [],
    tab: null,
    truncated: false,
    rows: [
      ...(
        [
          ["Kiran Stores", 9000, -6, "new", null],
          ["Joshi Dairy", 120000, -12, "same", null],
          ["Deshpande Tours", 45500, 9, "new", null],
          ["Gokhale Classes", 12000, null, "new", null],
          ["Nobody Amount", 0, null, "fault", "Amount not read: soon"],
          ["Asha Fictional", 18000, 2, "changed", null],
        ] as const
      ).map(([name, amount, away, fate, note], n) => ({
        row: n + 5,
        name,
        phone: n === 3 ? null : `+9198111002${10 + n}`,
        amount: amount || null,
        due: away === null ? null : dayAfter(away),
        what: null,
        ref: null,
        fate,
        note,
        before: fate === "changed" ? 24000 : null,
        already: null,
      })),
    ],
    people: 3,
    adds: 66500,
    counts: { new: 3, changed: 1, same: 1, fault: 1 },
    not_in: [
      { lead_id: id(5), name: "Shirish Pawar", left: 40000 },
      { lead_id: id(7), name: "Zoya Sayyed", left: 8450.5 },
    ],
    not_in_count: 2,
  };
  const link = (n: number, part: Partial<PayLink>) => ({
    lead_id: id(n),
    lead_name: PEOPLE[n][0],
    link: {
      link_id: `plink_${n}`,
      amount: 40_000,
      words: "The Quiet Habit × 100",
      url: "https://rzp.io/i/made-up",
      state: "open",
      paid: 0,
      back: 0,
      made_at: new Date(Date.now() - 86_400_000).toISOString(),
      by_name: SELLERS[0][1],
      paid_at: null,
      ends_at: new Date(Date.now() + 6 * 86_400_000).toISOString(),
      test: false,
      ...part,
    } as PayLink,
  });
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  const links = !setup.pay_link
    ? []
    : [
        link(5, {}),
        link(3, {
          state: "part",
          amount: 1_250_000,
          paid: 400_000,
          paid_at: yesterday,
          words: "Shelves for the second shop, first of three parts",
        }),
        link(6, { state: "paid", paid: 40_000, paid_at: yesterday }),
        ...(show === "samelinks"
          ? [
              {
                ...link(2, { state: "paid", paid: 700, amount: 700 }),
                place: "bin" as const,
              },
              {
                ...link(4, {
                  state: "paid",
                  paid: 900,
                  amount: 900,
                  other: [{ amount: "USD 25.00", back: false }],
                }),
                lead_name: "",
                place: "gone" as const,
              },
            ]
          : []),
      ];
  if (show === "samelinks")
    all.get(id(1))!.person.same = [
      {
        pay_id: "same-1",
        amount: 4000,
        typed_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
        link_at: yesterday,
      },
    ];
  return { all, came, setup, page, ask, check, pay, links };
}

function install() {
  if (typeof window === "undefined") return;
  const show = new URLSearchParams(window.location.search).get("show") ?? "";
  const here = world(show);
  const real = window.fetch.bind(window);
  const say = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  window.fetch = async (input, init) => {
    const url = new URL(
      String(input instanceof Request ? input.url : input),
      window.location.origin,
    );
    // The links of the company's own Razorpay, and one lead as its link needs it.
    if (url.pathname === "/v1/lead-desk/razorpay")
      return say({ account: {}, links: here.links });
    const of = url.pathname.match(
      /^\/v1\/lead-desk\/(razorpay\/)?leads\/([0-9a-f-]{36})/,
    );
    if (of) {
      const made = JSON.parse(String(init?.body ?? "{}"));
      if (url.pathname.endsWith("/links"))
        here.links.unshift({
          ...here.links[0],
          lead_id: of[2],
          lead_name: here.all.get(of[2])?.person.name ?? "",
          link: {
            ...here.links[0].link,
            link_id: `plink_${here.links.length + 10}`,
            amount: made.amount,
            words: made.words ?? "",
          },
        });
      const sales = {
        products: true,
        pay: true,
        wants: [],
        total: null,
        links: here.links
          .filter(({ lead_id }) => lead_id === of[2])
          .map(({ link: one }) => one),
      };
      if (url.pathname.endsWith("/links"))
        return say({
          link_id: sales.links[0].link_id,
          url: sales.links[0].url,
          message: `${sales.links[0].words}\n${sales.links[0].url}`,
          sales,
        });
      return say(
        of[1]
          ? sales
          : {
              lead: { lead_id: of[2] },
              phone: here.all.get(of[2])?.person.phone ?? null,
              can_edit: true,
              sales,
            },
      );
    }
    const at = url.pathname.match(/^\/v1\/lead-desk\/money(\/.*)?$/)?.[1];
    if (!url.pathname.startsWith("/v1/lead-desk/money"))
      return real(input, init);
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, never>)
        : ({} as Record<string, never>);
    if (!at) return say(here.page());
    if (at === "/settings") {
      if (init?.method === "PUT")
        Object.assign(here.setup, body, { revision: here.setup.revision + 1 });
      return say({ ...here.setup });
    }
    if (at === "/sold")
      return say({
        leads: ["Kavya Fictional", "Nikhil Sample"].map((name, n) => ({
          lead_id: id(40 + n),
          name,
          amount: n ? null : 285000,
          won_at: new Date(Date.now() - n * 86_400_000 * 3).toISOString(),
          owner_name: SELLERS[n][1],
        })),
      });
    if (at === "/list/check") return say(here.check);
    if (at.startsWith("/list"))
      return say({
        file_id: id(91),
        people: 3,
        added: 3,
        changed: 1,
        rupees: 66500,
      });
    const [, lead, act] = at.split("/");
    const one = here.all.get(lead);
    if (!one) return say({ detail: "This customer isn't here any more." }, 404);
    if (act === "remind" && init?.method !== "POST")
      return say(here.ask(one, url.searchParams.get("language")));
    if (act === "remind") {
      one.person.reminded_at = new Date().toISOString();
      return say({ sent: true, problem: null, money: structuredClone(one) });
    }
    if (act === "reminded") one.person.reminded_at = new Date().toISOString();
    if (at.endsWith("/same")) {
      if (!body.same) here.pay(one, 4000, "link");
      delete one.person.same;
      return say(structuredClone(one));
    }
    if (act === "paid" && !at.endsWith("/undo"))
      here.pay(one, body.amount ?? one.person.left, body.how, body.command_id);
    if (at.endsWith("/undo")) {
      const pay = one.pays.find(({ undone_at }) => !undone_at);
      if (pay) {
        pay.undone_at = new Date().toISOString();
        pay.undone_by = SELLERS[0][1];
        one.person.left += pay.amount;
        one.dues[0].left += pay.amount;
        here.came.splice(
          here.came.findIndex(({ pay_id }) => pay_id === pay.pay_id),
          1,
        );
      }
    }
    if (act === "promise") one.person.promised = body.day ?? null;
    return say(structuredClone(one));
  };
}

function Installed() {
  useState(install);
  return <MoneyRoute />;
}

export function MoneyFixture() {
  return (
    <FixtureWorkspace>
      <Suspense>
        <Installed />
      </Suspense>
    </FixtureWorkspace>
  );
}
