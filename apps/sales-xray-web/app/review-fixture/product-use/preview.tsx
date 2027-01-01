"use client";

/**
 * What a made-up lead wants, and payment links for them, on the real lead page
 * and in the real chat: `?show=lead`, `none` (nothing yet), `asked` (a link that
 * waits), `paid`, `back`, `offer` (an offer made and one paid link), `won` (a
 * won lead whose money can go back), `chat`, and the screen that connects Razorpay
 * (`razorpay`, `connected`, `heard`, `testkeys`, `member`). What is pressed changes this page's own copy.
 */

import { useState, useSyncExternalStore, type ReactNode } from "react";

import type { LeadDetail } from "../../leads/leads-client";
import type { PayAccount } from "../../leads/products/pay-client";
import type {
  LeadSales,
  PayLink,
  WantIn,
} from "../../leads/products/products-client";
import { each } from "../../leads/products/products-words";
import { ChatsPreview } from "../chats/chats-preview";
import { RazorpayScreen } from "../../settings/razorpay";
import { FixtureWorkspace, LeadsPreview } from "../leads/leads-preview";
import { shelf } from "../products/preview";

const SCREENS = [
  "razorpay",
  "connected",
  "heard",
  "testkeys",
  "member",
  "notready",
];
const LEAD = /^\/v1\/lead-desk\/leads\/([0-9a-f-]{36})$/;
const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();

const dayIn = (days: number) => at(days).slice(0, 10);

const link = (part: Partial<PayLink>): PayLink => ({
  link_id: "plink_made_up",
  amount: 15_000,
  words: "The Quiet Habit × 100",
  url: "https://rzp.io/i/made-up",
  state: "open",
  paid: 0,
  back: 0,
  made_at: at(-1),
  by_name: "Priya Shah",
  paid_at: null,
  ends_at: at(6),
  test: false,
  ...part,
});

/** The connection: `razorpay` none yet, `connected`, `heard` once Razorpay sent a message,
 *  `testkeys`, `member` who can't change it. */
const account = (show: string): PayAccount => {
  const on = ["connected", "heard", "testkeys"].includes(show);
  return {
    connected: on,
    can_change: show !== "member",
    ready: show !== "notready",
    key: on ? `rzp_${show === "testkeys" ? "test" : "live"}_…4kQz` : null,
    test: show === "testkeys",
    since: on ? at(-2) : null,
    by_name: on ? "Priya Shah" : null,
    webhook: on
      ? "https://app.example/v1/lead-desk/razorpay/0a1b2c3d4e5f60718293a4b5c6d7e8f9/webhook"
      : null,
    events: on
      ? ["payment_link.paid", "payment_link.partially_paid", "refund.processed"]
      : [],
    heard_at: show === "heard" ? at(-0.1) : null,
  };
};

/** The lead behind a chat; the made-up chats have none of their own. */
const inChat = (lead_id: string) => ({
  lead: {
    lead_id,
    revision: 1,
    name: "Asha Fictional",
    company: null,
    city: "Pune",
    language: null,
    interest: null,
    phone_last4: "3210",
    stage: "interested",
    stage_label: "Interested",
    source: "manual",
    source_label: "Added by hand",
    owner_person_id: null,
    owner_name: "Rahul Example",
    why: "",
    why_kind: "new",
    next_action_at: null,
    created_at: at(-2),
    attempts: 0,
    calls: 0,
    last_result: null,
    last_result_label: null,
    test_data: false,
  },
  phone: "+91 98765 43210",
  email: null,
  owner_reason: null,
  next_action_note: null,
  fields: [],
  source_fields: [],
  events: [],
  can_edit: true,
  can_assign: true,
  reps: [],
  call_mode: "phone",
});

const OFFER = "0".repeat(12);

function install(show: string) {
  const products = shelf("").map((one, at) =>
    at
      ? one
      : {
          ...one,
          first: 50,
          least: 10,
          last_order: dayIn(20),
          delivery: dayIn(40),
          languages: ["Hindi", "Marathi"],
        },
  );
  const wanted = (wants: WantIn[]): Pick<LeadSales, "wants" | "total"> => {
    const lines = wants.map((want) => {
      const product = products.find(
        (one) => one.product_id === want.product_id,
      )!;
      const version =
        product.versions.find((one) => one.version_id === want.version_id) ??
        null;
      const price = want.each ?? each(product, want.pieces, version);
      return {
        product_id: product.product_id,
        name: product.name,
        version_id: version?.version_id ?? null,
        version: version?.name ?? null,
        pieces: want.pieces,
        each: price,
        amount: price === null ? null : price * want.pieces,
        by_hand: Boolean(want.each),
        picture: product.picture,
        selling: true,
      };
    });
    return {
      wants: lines,
      total: lines.reduce((sum, one) => sum + (one.amount ?? 0), 0) || null,
    };
  };
  const [first, second] = products;
  let sales: LeadSales = {
    products: true,
    pay: true,
    ...wanted(
      show === "none"
        ? []
        : [
            { product_id: first.product_id, pieces: 100 },
            ...(show === "lead"
              ? [{ product_id: second.product_id, pieces: 2, each: 2200 }]
              : []),
          ],
    ),
    links:
      show === "asked"
        ? [link({})]
        : show === "paid" || show === "offer" || show === "won"
          ? [
              link({ state: "paid", paid: 15_000, paid_at: at(0) }),
              link({ link_id: "plink_old", amount: 900, state: "ended" }),
            ]
          : show === "back"
            ? [
                link({
                  state: "back",
                  paid: 15_000,
                  back: 15_000,
                  paid_at: at(-3),
                }),
              ]
            : show === "given"
              ? [
                  link({ amount: 7_500, words: "The rest" }),
                  link({
                    link_id: "plink_first",
                    amount: 7_500,
                    state: "paid",
                    paid: 7_500,
                    back: 1_768,
                    paid_at: at(-3),
                  }),
                ]
              : show === "same"
                ? [
                    link({
                      state: "paid",
                      paid: 15_000,
                      paid_at: at(0),
                      other: [{ amount: "USD 25.00", back: false }],
                    }),
                  ]
                : [],
    can_offer: show === "offer" || show === "lead",
    ...(show === "offer"
      ? {
          offers: [
            {
              offer_id: OFFER,
              product_id: products[0].product_id,
              product: products[0].name,
              version: "Hardcover",
              language: "Hindi",
              languages: ["Hindi"],
              buyer: "Asha Fictional",
              company: "Fictional Traders",
              pieces: 100,
              each: 150,
              total: 15_000,
              first: 7500,
              includes: "Printing your name on the cover",
              last_order: dayIn(20),
              delivery: dayIn(40),
              until: dayIn(5),
              ended: false,
              name_id: null,
              pay_url: "https://rzp.io/i/made-up",
              upi: "shop@okaxis",
              payee: "Fictional Shop",
              made_at: at(-1),
              by_name: "Priya Shah",
              sent_at: at(-1),
            },
          ],
        }
      : {}),
    ...(show === "given"
      ? {
          same_refunds: [
            {
              refund_id: "rfnd_made_up",
              amount: 742,
              at: at(0),
              written: 1_768,
            },
          ],
        }
      : {}),
    ...(show === "same"
      ? {
          same: [
            {
              pay_id: "same-1",
              amount: 15_000,
              typed_at: at(-2),
              link_at: at(0),
            },
          ],
        }
      : {}),
  };
  let off = false;
  const won = (detail: LeadDetail) => ({
    ...detail,
    sales,
    takes_worth: true,
    won_amount: off ? null : 15_000,
    lead: {
      ...detail.lead,
      stage: off ? "new" : "won",
      stage_label: off ? "New" : "Won",
    },
  });
  const real = window.fetch;
  window.fetch = async (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : String(input),
      window.location.href,
    );
    const path = url.pathname;
    const method = init?.method ?? "GET";
    const sent =
      typeof init?.body === "string" && init.body.startsWith("{")
        ? JSON.parse(init.body)
        : {};
    if (path.startsWith("/v1/lead-desk/money/")) {
      sales = { ...sales, same: [] };
      return Response.json({});
    }
    if (path === "/v1/lead-desk/products")
      return Response.json({
        products,
        can_change: true,
        days: 90,
        price_list: [],
        most: 300,
      });
    if (path.startsWith("/v1/lead-desk/products/leads/")) {
      sales = { ...sales, ...wanted(sent.wants) };
      return Response.json(sales);
    }
    if (path.startsWith("/v1/lead-desk/razorpay") && !path.includes("/leads/"))
      return Response.json({
        account: account(
          /\/(connect|hook)$/.test(path)
            ? "connected"
            : path.endsWith("/disconnect")
              ? "razorpay"
              : show,
        ),
        secret: /\/(connect|hook)$/.test(path) ? "made-up-secret" : null,
        links: [],
      });
    if (path.startsWith("/v1/lead-desk/razorpay/leads/")) {
      if (path.includes("/refunds/")) sales = { ...sales, same_refunds: [] };
      if (path.endsWith("/end"))
        sales = {
          ...sales,
          links: sales.links.map((one) => ({ ...one, state: "ended" })),
        };
      if (!path.endsWith("/links")) return Response.json(sales);
      const made = link({ amount: sent.amount, words: sent.words ?? "" });
      sales = { ...sales, links: [made, ...sales.links] };
      return Response.json({
        link_id: made.link_id,
        url: made.url,
        message: `${made.words}\n${made.url}`,
        sales,
      });
    }
    if (path === "/v1/lead-desk/whatsapp/things")
      return Response.json({
        things: [
          {
            id: "brochure",
            kind: "link",
            name: "Brochure",
            words: "Our brochure",
            state: "ready",
            link: "https://shop.example/brochure",
            fixed: "https://shop.example/brochure",
            mark: "1",
          },
        ],
        questions: [],
        unanswered: [],
        canManage: true,
      });
    const answer = await real(input, init);
    if (show === "given" && path.endsWith("/refund")) {
      // Two refunds of other amounts were told; all of it takes the sale back.
      if (sent.amount && !sent.another_than)
        return Response.json(
          {
            detail: "Is this another one?",
            came_back: [
              { refund_id: "rfnd_one", amount: 1_000, at: at(-1) },
              { refund_id: "rfnd_two", amount: 742, at: at(0) },
            ],
          },
          { status: 409 },
        );
      off = !sent.amount;
      const its = await real(path.replace(/\/refund$/, ""));
      return Response.json(won(await its.json()));
    }
    if (method !== "GET") return answer;
    if (LEAD.test(path)) {
      const detail = answer.ok
        ? await answer.json()
        : inChat(path.split("/").pop()!);
      return Response.json({
        ...(show === "won" || show === "given" ? won(detail) : detail),
        sales,
      });
    }
    if (/\/whatsapp$/.test(path) && answer.ok) {
      const chat = await answer.json();
      return Response.json({ ...chat, can: [...(chat.can ?? []), "things"] });
    }
    return answer;
  };
}

/** Put in place after the page's own made-up answers, so these go first. */
function Over({ show, children }: { show: string; children: ReactNode }) {
  useState(() => typeof window !== "undefined" && install(show));
  return children;
}

export function ProductUse() {
  // The address is read once the page is in a browser.
  const show = useSyncExternalStore(
    () => () => {},
    () => new URLSearchParams(window.location.search).get("show") ?? "lead",
    () => "",
  );
  if (!show) return null;
  return (
    <Later show={show}>
      {show === "chat" ? (
        <ChatsPreview />
      ) : SCREENS.includes(show) ? (
        <FixtureWorkspace>
          <main style={{ padding: "20px 16px", maxWidth: 640 }}>
            <RazorpayScreen />
          </main>
        </FixtureWorkspace>
      ) : (
        <LeadsPreview />
      )}
    </Later>
  );
}

/** The page's own answers are installed as it first draws; ours lie over
 *  them, for the calls it makes once it has drawn. */
function Later({ show, children }: { show: string; children: ReactNode }) {
  return (
    <>
      {children}
      <Over show={show}>{null}</Over>
    </>
  );
}
