"use client";

/**
 * Message templates in every state, with made-up data and no server: nothing
 * is read from one and nothing is ever sent.
 *
 *   /review-fixture/wa-templates?state=list            all three groups
 *   …?state=empty | new | own | long | fix | language | ready | refused
 *   …?state=replies | pick | many | plan | over | open | thread
 *   &theme=dark
 */
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { applyTheme } from "../../lightbox/theme";
import { SendToMany } from "../../leads/wa-templates/send-to-many";
import { WhatsAppThread } from "../../leads/whatsapp-thread";
import type { WaStatus, WaTemplate } from "../../leads/whatsapp-client";
import { AppScreen } from "../../settings/app-screens";
import { Sheet } from "../../ui/sheet";

const NUMBER = "00000000-0000-4000-8000-000000000001";
const OURS = "Example Homes";
const NAME = { means: "name", label: "Their name", example: "Asha" } as const;
const BUSINESS = {
  means: "business",
  label: "Your business",
  example: OURS,
} as const;
const WHEN = {
  means: "other",
  label: "Day and time",
  example: "Monday, 5 pm",
} as const;

const template = (more: Partial<WaTemplate>): WaTemplate => ({
  name: "welcome",
  language: "en",
  category: "UTILITY",
  status: "APPROVED",
  text: "Hi {{1}}, thank you for contacting {{2}}. We have your enquiry and will call you soon. You can also ask us anything here.",
  parts: 2,
  blanks: [NAME, BUSINESS],
  editable: true,
  numberIds: [NUMBER],
  ...more,
});

const TEMPLATES: WaTemplate[] = [
  template({}),
  template({
    language: "hi",
    status: "PENDING",
    editable: false,
    text: "नमस्ते {{1}}, {{2}} से संपर्क करने के लिए धन्यवाद। आपकी पूछताछ हमें मिल गई है और हम जल्द ही आपको कॉल करेंगे।",
  }),
  template({
    name: "visit_time",
    status: "REJECTED",
    text: "Hi {{1}}, your visit is on {{2}}",
    blanks: [NAME, WHEN],
    rejectedReason: "INVALID_FORMAT",
    why: "WhatsApp says: A part to fill in can’t be at the end of the message. Add a few words after it.",
  }),
  template({
    name: "festival_greeting",
    category: "MARKETING",
    status: "PAUSED",
    text: "Hi {{1}}, all of us at {{2}} wish you a very happy {{3}}. Thank you for being with us.",
    parts: 3,
    blanks: [
      NAME,
      BUSINESS,
      { means: "other", label: "Festival", example: "Diwali" },
    ],
    buttons: ["Stop offers"],
    why: "Too many people blocked or ignored it, so WhatsApp is resting it for a few hours. It comes back by itself, or change the words.",
  }),
  template({
    name: "meeting_reminder",
    status: "PENDING",
    editable: false,
    text: "Hi {{1}}, a reminder of your meeting with {{2}} on {{3}}. Reply here if you can’t make it.",
    parts: 3,
    blanks: [NAME, BUSINESS, WHEN],
  }),
  template({
    name: "follow_up",
    category: "MARKETING",
    turned: true,
    text: "Hi {{1}}, you had asked {{2}} about our services. Are you still interested? Reply here and we will help you with the next step.",
    buttons: ["Stop offers"],
  }),
  template({
    name: "price_list",
    file: "document",
    editable: false,
    text: "Hi {{1}}, here is the price list you asked {{2}} for. Reply here if anything is not clear.",
  }),
];

const status = (templates: WaTemplate[]): WaStatus => ({
  configured: true,
  business: OURS,
  numbers: [
    {
      id: NUMBER,
      displayNumber: "+91 90000 00000",
      testPhone: "+91 90000 00001",
      autoReplies: {
        firstReply: {
          on: true,
          template: "welcome",
          language: "en",
          who: "every_lead",
          agreed: true,
        },
        outOfHours: { on: false, text: "" },
      },
    },
  ],
  templates,
});

/** What each state shows: a screen, and the taps that lead to it. */
const STATES: Record<
  string,
  { screen: string; tap?: string[]; words?: string; empty?: boolean }
> = {
  list: { screen: "templates" },
  empty: { screen: "templates", empty: true },
  open: { screen: "templates", tap: ["Welcome", "Follow up"] },
  new: { screen: "new-template" },
  ready: { screen: "new-template", tap: ["Meeting reminder"] },
  own: { screen: "new-template", tap: ["Write my own"] },
  long: {
    screen: "new-template",
    tap: ["Write my own"],
    words: "Hi, a 20% discount this week only at",
  },
  fix: { screen: "templates", tap: ["Visit time", "Fix it"] },
  refused: {
    screen: "new-template",
    tap: ["Missed call", "Send for approval"],
  },
  language: { screen: "templates", tap: ["Welcome", "Add a language"] },
  replies: { screen: "replies" },
  pick: { screen: "replies", tap: ["Welcome"] },
  thread: { screen: "thread" },
  many: { screen: "many" },
  plan: { screen: "many", tap: ["Welcome", "See who gets it"] },
  over: { screen: "many", tap: ["Welcome", "See who gets it"] },
};

const json = (body: unknown, code = 200) =>
  new Response(JSON.stringify(body), {
    status: code,
    headers: { "Content-Type": "application/json" },
  });

function answer(url: string, method: string, empty: boolean): Response {
  if (url.includes("/bulk-whatsapp"))
    return json({
      ready: 18,
      skipped: [
        { reason: "no_yes", words: "haven’t said yes to WhatsApp", count: 4 },
        { reason: "said_stop", words: "asked us to stop", count: 1 },
      ],
      sent: 0,
      failed: 0,
      text: "",
      limit: 100,
      cost: window.location.search.includes("state=over")
        ? { rupees: 18, left: 7, fits: false }
        : { rupees: 18, left: 240, fits: true },
    });
  if (/\/leads\/[^/]+\/whatsapp$/.test(url))
    return json({
      configured: true,
      connected: true,
      business: OURS,
      numbers: status([]).numbers,
      messages: [
        {
          id: "m1",
          direction: "in",
          kind: "text",
          text: "Is the 3 BHK available?",
          status: "received",
          at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
        },
      ],
      windowOpen: false,
      windowClosesAt: null,
      optedIn: true,
      optInHow: "They messaged you on WhatsApp",
      templates: TEMPLATES.filter((item) => item.status === "APPROVED"),
    });
  if (url.endsWith("/whatsapp/media"))
    return json([
      {
        id: "00000000-0000-4000-8000-000000000009",
        label: "Price list 2027",
        kind: "document",
        filename: "price-list.pdf",
      },
    ]);
  if (method === "GET" && !url.includes("/whatsapp/"))
    return json({ detail: "Not Found" }, 404);
  if (method === "GET" || url.endsWith("/templates/sync"))
    return json(status(empty ? [] : TEMPLATES));
  return json(
    {
      detail:
        "Review only: nothing was sent. WhatsApp’s own words stand here when it refuses.",
    },
    422,
  );
}

export function Preview() {
  const params = useSearchParams();
  const name = params.get("state") ?? "list";
  const state = STATES[name] ?? STATES.list;
  const [ready, setReady] = useState(false);
  const tapped = useRef(false);

  useEffect(() => {
    const theme = params.get("theme") === "dark" ? "dark" : "light";
    applyTheme(document.documentElement, theme, theme);
    // Everything the page asks is answered here; nothing leaves it.
    const previous = window.fetch;
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.includes("/v1/")
        ? answer(url, (init?.method ?? "GET").toUpperCase(), !!state.empty)
        : previous(input, init);
    };
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReady(true);
    return () => {
      window.fetch = previous;
    };
  }, [params, state]);

  useEffect(() => {
    if (!ready || tapped.current) return;
    const left = [...(state.tap ?? [])];
    const timer = window.setInterval(() => {
      const [next] = left;
      if (!next) {
        const box = document.querySelector("textarea");
        if (state.words && box && !box.value) {
          Object.getOwnPropertyDescriptor(
            HTMLTextAreaElement.prototype,
            "value",
          )!.set!.call(box, state.words);
          box.dispatchEvent(new Event("input", { bubbles: true }));
        }
        tapped.current = true;
        window.clearInterval(timer);
        return;
      }
      const target = [
        ...document.querySelectorAll<HTMLButtonElement>("main button"),
      ].find(
        (item) => item.textContent?.trim().startsWith(next) && !item.disabled,
      );
      if (!target) return;
      target.click();
      left.shift();
    }, 450);
    return () => window.clearInterval(timer);
  }, [ready, state]);

  return (
    <main
      style={{
        maxWidth: 720,
        margin: "0 auto",
        padding: 16,
        minHeight: "100dvh",
        background: "var(--sx-paper)",
        color: "var(--sx-ink)",
      }}
    >
      {!ready ? null : state.screen === "thread" ? (
        <WhatsAppThread leadId="l1" name="Asha Example" canSend />
      ) : state.screen === "many" ? (
        <Sheet
          open
          onClose={() => undefined}
          title="Send a WhatsApp"
          wide="center"
        >
          <SendToMany leadIds={["a", "b", "c"]} onDone={() => undefined} />
        </Sheet>
      ) : (
        <AppScreen slug={`whatsapp/${state.screen}`} />
      )}
    </main>
  );
}
