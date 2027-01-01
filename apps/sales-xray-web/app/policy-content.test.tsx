import { readFileSync } from "node:fs";

import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import type { Plan } from "./billing/contract";
import { PolicyPage, type PolicySlug } from "./policy-content";

const samplePlans: Plan[] = [
  {
    key: "personal",
    name: "Sample Personal",
    audience: "Fictional individual plan",
    status: "active",
    prices: {
      monthlyPaise: 123400,
      yearlyPaise: null,
      monthlyCents: null,
      yearlyCents: null,
    },
    includedMinutes: 40,
    seatMin: 1,
    seatMax: 1,
    perSeat: false,
    longestCallMinutes: 30,
    retentionDays: 7,
    rolloverMonths: null,
    featureKeys: [],
    topUpPacks: [
      {
        key: "sample-pack",
        minutes: 10,
        validityRule: "billing_year_end",
        pricePaise: 9000,
        priceCents: null,
      },
    ],
    sortOrder: 1,
    revision: 1,
  },
  {
    key: "organisation",
    name: "Sample Organisation",
    audience: "Fictional team plan",
    status: "active",
    prices: {
      monthlyPaise: 234500,
      yearlyPaise: null,
      monthlyCents: null,
      yearlyCents: null,
    },
    includedMinutes: 60,
    seatMin: 2,
    seatMax: 5,
    perSeat: true,
    longestCallMinutes: 45,
    retentionDays: 14,
    rolloverMonths: null,
    featureKeys: [],
    topUpPacks: [],
    sortOrder: 2,
    revision: 1,
  },
  {
    key: "enterprise",
    name: "Sample Enterprise",
    audience: "Fictional large team plan",
    status: "coming_soon",
    prices: null,
    includedMinutes: null,
    seatMin: 6,
    seatMax: null,
    perSeat: true,
    longestCallMinutes: null,
    retentionDays: null,
    rolloverMonths: null,
    featureKeys: [],
    topUpPacks: [],
    sortOrder: 3,
    revision: 1,
  },
  {
    key: "company",
    name: "Must not be shown",
    audience: "Not part of the catalogue pages",
    status: "active",
    prices: null,
    includedMinutes: null,
    seatMin: null,
    seatMax: null,
    perSeat: false,
    longestCallMinutes: null,
    retentionDays: null,
    rolloverMonths: null,
    featureKeys: [],
    topUpPacks: [],
    sortOrder: 0,
    revision: 1,
  },
];

const policyRoutes: PolicySlug[] = [
  "pricing",
  "terms",
  "privacy",
  "refunds",
  "delivery",
  "contact",
  "data-deletion",
];

it("names Google (Gemini) for AI-drafted replies, and what is never sent", () => {
  const markup = renderToStaticMarkup(
    <PolicyPage slug="privacy" pricingPlans={samplePlans} />,
  );
  expect(markup).toContain("AI replies to messages");
  expect(markup).toContain("Google (the Gemini API, provided by Google LLC)");
  expect(markup).toContain(
    "up to the last 10 messages in that one conversation",
  );
  expect(markup).toContain(
    "does not send Google the answers given in Facebook or Instagram lead forms",
  );
  // What ai_replies/offers.py tells the model of the things to send: ids and names.
  expect(markup).toContain(
    "If the business keeps things to send, such as a price list, their names are sent too, never the files or what is in them.",
  );
  // Dated 28 Oct 2026: a new version naming Microsoft Clarity (usage analytics notice v3).
  // Before it, 27 Oct 2026: what a connected AI assistant can read (the owner approved it).
  expect(markup).toContain('dateTime="2027-01-01"');
});

it("says what AI replies remember, and who gets facts from calls", () => {
  const markup = renderToStaticMarkup(<PolicyPage slug="privacy" />);
  expect(markup).toContain(
    "The business can see, correct and delete each note, and all of them are deleted with the person&#x27;s record.",
  );
  expect(markup).toContain(
    "Anthropic never gets them, and they are never used for a person who came from a Facebook or Instagram lead form.",
  );
});

it("names every company the server may send a chat to for AI replies", () => {
  const file =
    "../../../packages/python/ac_platform/lead_desk/ai_replies/companies.py";
  const server = readFileSync(new URL(file, import.meta.url), "utf8");
  const sent = /ON_THE_PRIVACY_PAGE: [^=]+= \(([^)]*)\)/.exec(server)?.[1];
  const companies = [...(sent ?? "").matchAll(/"([a-z_]+)"/g)].map(
    (match) => match[1],
  );
  expect(companies).toContain("gemini");
  const names: Record<string, string> = {
    gemini: "Google (the Gemini API, provided by Google LLC)",
    anthropic: "Anthropic (the Claude API, provided by Anthropic PBC, USA)",
  };
  const markup = renderToStaticMarkup(<PolicyPage slug="privacy" />);
  const section = markup.slice(
    markup.indexOf("AI replies to messages</h2>"),
    markup.indexOf("Ask Dipak&#x27;s AI</h2>"),
  );
  for (const company of companies) {
    expect(names[company], company).toBeTruthy();
    expect(section, company).toContain(names[company]);
    // In the list of who we share with, too.
    expect(markup).toContain(
      `${names[company]}, to draft replies to messages, only for a business that switches on AI replies.`,
    );
  }
});

it("says what Anthropic gets for AI replies, and what it may do with it", () => {
  const markup = renderToStaticMarkup(<PolicyPage slug="privacy" />);
  expect(markup).toContain("It gets the same as Google and never more");
  expect(markup).toContain("no call recording or transcript");
  expect(markup).toContain("it may not train its models on this data");
  expect(markup).toContain("Anthropic keeps it for up to 30 days");
});

it("names Microsoft Clarity: masked replays and heatmaps, only while usage analytics is on", () => {
  const markup = renderToStaticMarkup(<PolicyPage slug="privacy" />);
  expect(markup).toContain(
    "Microsoft (Microsoft Clarity, provided by Microsoft Corporation, USA), for masked replays and heatmaps of how pages are used, only while usage analytics is on.",
  );
  expect(markup).toContain(
    "is masked on your device before anything reaches Clarity, and Sales XRay never tells Clarity who you are",
  );
  expect(markup).toContain(
    "keeps replays for 30 days (13 months for one we save to study) and heatmaps for 13 months",
  );
});

it("says what a connected AI assistant can read, in the owner's words", () => {
  const markup = renderToStaticMarkup(<PolicyPage slug="privacy" />);
  // Approved verbatim by the owner, 27 Oct 2026 (the ChatGPT and Claude directories).
  expect(markup).toContain(
    "When you connect an AI assistant such as ChatGPT or Claude, it can read the calls, reports and leads you allow, including your leads&#x27; contact details, only while you stay connected.",
  );
});

it("names the AI providers for call analysis, OpenAI with its training and retention terms", () => {
  const markup = renderToStaticMarkup(<PolicyPage slug="privacy" />);
  expect(markup).toContain("AI service providers for call analysis");
  // 26 Oct 2026 (owner): since one-pass, Google receives the call audio; ElevenLabs only
  // transcribed calls analysed before 21 October 2026.
  expect(markup).toContain(
    "Google (the Gemini API, provided by Google LLC): the call audio and its transcript",
  );
  expect(markup).not.toContain(
    "ElevenLabs (its Scribe speech-to-text API): the call audio",
  );
  expect(markup).toContain("Calls analysed before 21 October 2026");
  expect(markup).toContain(
    "OpenAI (the OpenAI API, provided by OpenAI, L.L.C., USA)",
  );
  expect(markup).toContain("not used to train OpenAI&#x27;s models");
  expect(markup).toContain("for up to 30 days");
  expect(markup).toContain("zero data retention");
  expect(markup).toContain(
    "the upload terms for that call name which of these providers will process it",
  );
});

for (const slug of policyRoutes) {
  it("snapshots the " + slug + " policy page", () => {
    const markup = renderToStaticMarkup(
      <PolicyPage slug={slug} pricingPlans={samplePlans} />,
    );
    expect(
      markup.replace(/ data-sx-(?:feature|value|kind)="[^"]*"/g, ""),
    ).toMatchSnapshot();
    expect(markup).toContain('href="/pricing"');
    expect(markup).toContain('href="/terms"');
    expect(markup).toContain('href="/privacy"');
    expect(markup).toContain('href="/refunds"');
    expect(markup).toContain('href="/delivery"');
    expect(markup).toContain('href="/contact"');
  });
}

it("does not show the superseded Company tier on pricing", () => {
  const markup = renderToStaticMarkup(
    <PolicyPage slug="pricing" pricingPlans={samplePlans} />,
  );
  const terms = renderToStaticMarkup(
    <PolicyPage slug="terms" pricingPlans={samplePlans} />,
  );
  expect(markup).not.toContain("Must not be shown");
  expect(terms).not.toContain("GST");
});

it("shows each plan's GST treatment next to its catalogue prices", () => {
  const markup = renderToStaticMarkup(
    <PolicyPage slug="pricing" pricingPlans={samplePlans} />,
  );
  expect(markup).toContain("₹1,234 / month (GST included)");
  expect(markup).toContain("₹90 (GST included)");
  expect(markup).toContain("₹2,345 per seat / month + GST");
  // Enterprise is not on sale in the sample, so it shows no price or GST note.
  expect(markup.split("+ GST")).toHaveLength(2);
});

it("lists the Enterprise inclusions and an open seat range", () => {
  const markup = renderToStaticMarkup(
    <PolicyPage slug="pricing" pricingPlans={samplePlans} />,
  );
  expect(markup).toContain(
    "Everything in Organisation, plus priority support and an onboarding session for your team.",
  );
  expect(markup).toContain("Seats: 6 or more");
  expect(markup).toContain("Seats: 2–5");
  expect(markup).toContain("Seats: 1<");
});

it("makes none of the promises the owner removed on 3 October", () => {
  const pages = policyRoutes
    .map((slug) =>
      renderToStaticMarkup(
        <PolicyPage slug={slug} pricingPlans={samplePlans} />,
      ),
    )
    .join("\n");
  for (const removed of [
    "working day",
    "within 30",
    "5–7",
    "remind you",
    "under contract",
    "10:00–19:00",
    "UPI",
  ]) {
    expect(pages).not.toContain(removed);
  }
  expect(pages).toContain("Vikriya Solutions LLP");
  expect(pages).toContain(
    "Failed, duplicate or wrongly charged payments are refunded in full.",
  );
});

it("hides unavailable plan prices and top-up amounts", () => {
  const comingSoon: Plan = {
    ...samplePlans[2],
    prices: {
      monthlyPaise: 765_432_100,
      yearlyPaise: 1_234_567_800,
      monthlyCents: null,
      yearlyCents: null,
    },
    topUpPacks: [
      {
        key: "fictional-coming-soon-pack",
        minutes: 300,
        validityRule: "billing_year_end",
        pricePaise: 9_876_543,
        priceCents: null,
      },
    ],
  };
  const pricingWithComingSoon = renderToStaticMarkup(
    <PolicyPage
      slug="pricing"
      pricingPlans={[...samplePlans.slice(0, 2), comingSoon, samplePlans[3]]}
    />,
  );
  const pricingWithMissingPrice = renderToStaticMarkup(
    <PolicyPage slug="pricing" pricingPlans={samplePlans} />,
  );

  expect(pricingWithComingSoon).toContain("Not currently on sale");
  expect(pricingWithComingSoon).not.toContain("₹7,654,321");
  expect(pricingWithComingSoon).not.toContain("₹12,345,678");
  expect(pricingWithComingSoon).not.toContain("₹98,765.43");
  expect(pricingWithComingSoon).toContain("₹1,234 / month");
  expect(pricingWithComingSoon).toContain("₹90");
  expect(pricingWithMissingPrice).toContain(
    "Price is not listed in the catalogue.",
  );
});

it("explains how to delete data, including leads from Meta lead forms", () => {
  const page = renderToStaticMarkup(<PolicyPage slug="data-deletion" />);
  const privacy = renderToStaticMarkup(<PolicyPage slug="privacy" />);
  expect(page).toContain("<h1>Data deletion</h1>");
  expect(page).toContain("admin@authorityclosers.com");
  expect(page).toContain("Facebook or Instagram lead forms");
  expect(page).toContain("What we keep");
  expect(page).toContain('dateTime="2027-01-02"');
  // Google Play, 23 Oct 2026: the in-app way first, then the email.
  expect(page).toContain(
    "open Settings, then Delete account, and type DELETE to confirm. If Delete account is not there, as on the website, open Sign-in &amp; security first.",
  );
  expect(page).toContain("If you own an organisation");
  expect(page).toContain("If you signed in with Facebook");
  expect(page).toContain("remove Sales XRay Sign-in");
  expect(privacy).toMatch(
    /see <a [^>]*href="\/data-deletion"[^>]*>\/data-deletion<\/a>/,
  );
  expect(page).toMatch(/<a [^>]*href="\/privacy"[^>]*>\/privacy<\/a>/);
});

// Owner, 16 Oct 2026: "2 days deadline for this to be completed" (deletion
// requests only; this supersedes the 3 Oct no-deadline rule for them alone) and
// "admin@ is the one ... no need for EA, I mean we need it for AC".
it("promises a deadline only for deletion, and gives AC's address everywhere", () => {
  const pages = Object.fromEntries(
    policyRoutes.map((slug) => [
      slug,
      renderToStaticMarkup(
        <PolicyPage slug={slug} pricingPlans={samplePlans} />,
      ),
    ]),
  );
  expect(pages["data-deletion"]).toContain(
    "complete the deletion within 2 days",
  );
  for (const [slug, markup] of Object.entries(pages)) {
    if (slug !== "data-deletion") expect(markup).not.toContain("within 2 days");
    expect(markup).not.toContain("estateautopilots.com");
  }
  expect(pages.contact).toContain('href="mailto:admin@authorityclosers.com"');
  expect(pages.privacy).toContain("admin@authorityclosers.com");
  expect(pages.refunds).toContain("admin@authorityclosers.com");
});

it("states what the iPhone app and Ask Dipak's AI do with data", () => {
  const html = renderToStaticMarkup(<PolicyPage slug="privacy" />).replaceAll(
    "&#x27;",
    "'",
  );
  expect(html).not.toContain("nothing is sent until you tap");
  for (const words of [
    "When your team uses Money to collect, we keep the amounts customers owe, due dates, payments, remaining balances and the payment method your team records against a lead. This helps your team follow up and reconcile payments.",
    "Chats may include photos, videos and voice notes.",
    "A problem report can include an image, a voice note, recent actions, loading times and errors to help diagnose the problem.",
    "On iPhone, Apple may process your speech to turn questions and practice answers into text. You can edit a question before sending it. Spoken practice answers may go straight into the exercise.",
    "If you choose Not now, Sales XRay does not send your question to Google.",
    "<h2>iPhone app</h2>",
    "cannot read your phone's call log or the call recordings saved on your phone",
    "The microphone check in company setup turns the microphone on for a moment to see that it works. Nothing is recorded or sent.",
    "your iPhone asks for the camera",
    "Microsoft Clarity does not run in the iPhone app, and the app does not include Firebase Crashlytics.",
    "<h2>Ask Dipak's AI</h2>",
    "sends Google your question as text, earlier messages in the same chat, and the lessons by Dipak that match it",
    "asks for your permission before your first message goes to Google",
  ])
    expect(html).toContain(words);
});

it("names the leads a business keeps, and what its team adds to them", () => {
  const markup = renderToStaticMarkup(<PolicyPage slug="privacy" />);
  expect(markup).toContain("The leads a business keeps in Sales XRay");
  expect(markup).toContain(
    "such as the stage, notes, follow-ups, meetings and the deal amount",
  );
});

// What lead_desk/journey/providers sends; a new platform or field changes this line too.
it("says what a connected ad account is told about leads", () => {
  const markup = renderToStaticMarkup(<PolicyPage slug="privacy" />);
  expect(markup).toContain(
    "(Meta, Google Ads, LinkedIn, TikTok or Microsoft Advertising) and switches on sending",
  );
  expect(markup).toContain("LinkedIn does not get the phone number.");
  expect(markup).toContain(
    "We do not send names, notes, deal amounts or call details.",
  );
});

it("distinguishes the manual dialer from versions with optional call permissions", () => {
  const words = renderToStaticMarkup(<PolicyPage slug="privacy" />).replaceAll(
    "&#x27;",
    "'",
  );
  expect(words).toContain(
    "In the Android version for manual call logging, tapping Call opens your phone's dialer. This version does not read your phone's call history or search for recordings. When you return, you can save the result and a follow-up. If you called outside the app, open the lead and log the call by hand.",
  );
  expect(words).toContain(
    "Other Android versions may ask to read your call log",
  );
  expect(words).toContain(
    "Where available, automatic work-call logging is optional",
  );
  expect(words).toContain(
    "Versions with recording access read saved recordings",
  );
  expect(words).not.toContain("With your permission, the Android app reads");
});
