/**
 * What a person sees that is new, in plain words (owner, 25 Dec 2026). The list
 * comes with the pages themselves, so it never tells of something these pages
 * don't have yet, and it needs no internet.
 *
 * Every release that changes what a person sees adds one entry or more at the
 * top: a title of at most four words, one sentence, the day it goes live. No
 * names and no figures. The release text in docs/releases names it: "What's
 * new: <title>", or "What's new: nothing to see". news.test.ts fails when that
 * line is missing, or when the newest entry is too old.
 */
import { looksLikeApp } from "../in-app";
import type { Capability } from "../organisation/roles";

export type NewsEntry = Readonly<{
  id: string;
  /** The day it went live, "2026-12-25". */
  date: string;
  title: string;
  line: string;
  /** Only for people whose role may do this; everybody without it. */
  needs?: Capability;
  /** Not in the phone apps yet: they don't tell of it. */
  website?: true;
}>;

export const NEWS: readonly NewsEntry[] = [
  {
    id: "payments-ring",
    date: "2026-12-28",
    title: "Payments ring at once",
    line: "When a customer pays, owners, admins and the lead’s seller hear it on the phone.",
  },
  {
    id: "map-of-india",
    date: "2026-12-28",
    title: "Your map of India",
    line: "See in which states and cities your leads and customers are, down to the streets.",
  },
  {
    id: "train-new-sellers",
    date: "2026-12-28",
    title: "Train your new sellers",
    line: "They learn your own answers day by day, and you see who is ready to call.",
    needs: "org.manage",
  },
  {
    id: "commission",
    date: "2026-12-28",
    title: "Commission, counted for you",
    line: "Set a percent of the money received or of the profit, and every payment adds to it.",
    needs: "org.manage",
    website: true,
  },
  {
    id: "other-lists",
    date: "2026-12-28",
    title: "Lists for other people",
    line: "Keep partners, suppliers and experts beside Sales, so only buyers count as sales.",
    needs: "leads.manage",
  },
  {
    id: "who-is-interested",
    date: "2026-12-28",
    title: "What Interested now means",
    line: "It counts only people who answered or whom a person moved there, so it can be lower.",
  },
  {
    id: "products",
    date: "2026-12-28",
    title: "Products on a shelf",
    line: "Bring them in from your website or price list, and see the price for any number.",
  },
  {
    id: "clear-start",
    date: "2026-12-28",
    title: "A clear start",
    line: "Sign in, join your team or set up your business with one clear step at a time.",
  },
  {
    id: "stop-in-any-words",
    date: "2026-12-27",
    title: "Stop in any words",
    line: "Who asks for no more messages gets nothing automatic until they say yes.",
  },
  {
    id: "computer-screens",
    date: "2026-12-26",
    title: "Made for computers",
    line: "Leads, chats and calls use the whole screen, with the next person beside the list.",
    website: true,
  },
  {
    id: "what-ai-may-use",
    date: "2026-12-26",
    title: "What the AI remembers",
    line: "Choose what it may use: each customer’s chat, or answers from your Founders Brain.",
    needs: "leads.manage",
  },
  {
    id: "home-fits",
    date: "2026-12-26",
    title: "Home fits your company",
    line: "It opens on what matters now: first steps, new people, your week or the month.",
    needs: "leads.manage",
  },
  {
    id: "campaigns",
    date: "2026-12-26",
    title: "Which ads bring customers",
    line: "Results, Campaigns, shows what each ad cost and the leads and sales it brought.",
    needs: "leads.manage",
  },
  {
    id: "website-tags",
    date: "2026-12-26",
    title: "Test your website tags",
    line: "Paste an ID from Google, Meta, Clarity or LinkedIn, and one tap says if it runs.",
    needs: "leads.manage",
  },
  {
    id: "lead-stages-road",
    date: "2026-12-26",
    title: "Lead stages, one road",
    line: "See how many people stand at each stage and what your team must add there.",
    needs: "leads.manage",
  },
  {
    id: "settings-one-look",
    date: "2026-12-26",
    title: "Settings in one look",
    line: "Pages say first how things stand, and every switch works and looks the same.",
  },
  {
    id: "money-to-collect",
    date: "2026-12-26",
    title: "Money to collect",
    line: "See who still owes you, remind them on WhatsApp and mark what came in.",
  },
  {
    id: "pages-ready",
    date: "2026-12-26",
    title: "Pages open ready",
    line: "Chats, reports and growth open with what you saw last and say when it is from.",
  },
  {
    id: "practice",
    date: "2026-12-26",
    title: "Practise, then hear it",
    line: "Take a short test each week and see if a pinned skill is heard in your real calls.",
  },
  {
    id: "team-training",
    date: "2026-12-26",
    title: "Training for your team",
    line: "See who practises what and give one lesson to one person with a day.",
    needs: "leads.manage",
  },
  {
    id: "one-sign-in",
    date: "2026-12-26",
    title: "One sign-in page",
    line: "Every way to sign in is on one page, and you land right where you were going.",
  },
  {
    id: "whatsapp-way-on",
    date: "2026-12-26",
    title: "When WhatsApp says no",
    line: "A chat now says why a message was held back, and shows one way to go on.",
  },
  {
    id: "money-coins",
    date: "2026-12-26",
    title: "Your money, in coins",
    line: "On Home, tap Slipping away or Can still come to see the two piles of coins.",
    needs: "leads.manage",
  },
  {
    id: "teach-your-ai",
    date: "2026-12-26",
    title: "Teach your AI",
    line: "It asks what customers ask you, one by one, and answers nobody until you say so.",
    needs: "leads.manage",
  },
  {
    id: "team-steps",
    date: "2026-12-26",
    title: "Your team, on steps",
    line: "See who leads, who sells and who needs you now, and make a partner an owner beside you.",
    needs: "leads.manage",
  },
  {
    id: "call-story",
    date: "2026-12-26",
    title: "Calls, step by step",
    line: "See how it went, the moment that decided it and what to say next time, one step at a time.",
  },
  {
    id: "live-chats",
    date: "2026-12-26",
    title: "Chats are live",
    line: "New messages show at once, and you see when somebody from your team is typing.",
  },
  {
    id: "ask-dipak-cards",
    date: "2026-12-26",
    title: "Ask Dipak, hands on",
    line: "Pick a choice, fill in a message, try a price or take a short quiz inside the answer.",
  },
  {
    id: "home-pictures",
    date: "2026-12-26",
    title: "Home in one picture",
    line: "See the month climb, who is closest to buying or whom to call first, with a swipe.",
    needs: "leads.manage",
  },
  {
    id: "promises-kept",
    date: "2026-12-25",
    title: "Your promises are kept",
    line: "Say you will write back, and one tap sets a reminder beside the call they asked for.",
  },
  {
    id: "things-to-send",
    date: "2026-12-25",
    title: "Things to send",
    line: "Your price list, places and answers to tap go out from a WhatsApp chat in a tap or two.",
  },
  {
    id: "answers-keep-up",
    date: "2026-12-25",
    title: "Ready answers keep up",
    line: "When they write again, the answer to their newest message takes the place of the last.",
  },
  {
    id: "whole-pictures",
    date: "2026-12-25",
    title: "See it before playing",
    line: "In a chat, voice notes show how long they are, and pictures show whole.",
  },
  {
    id: "say-what-you-sell",
    date: "2026-12-25",
    title: "Say what you sell",
    line: "A few quick questions on Home, and your money estimate uses your own price.",
    needs: "org.manage",
    website: true,
  },
  {
    id: "whatsapp-repaired",
    date: "2026-12-25",
    title: "WhatsApp chats, repaired",
    line: "Orders and forms now show as new messages, and a failed one tells you what to do.",
  },
  {
    id: "calmer-phone-pages",
    date: "2026-12-25",
    title: "Calmer phone pages",
    line: "Home, Leads, Calls and Ask Dipak share one quiet look on a phone.",
  },
  {
    id: "updates-by-themselves",
    date: "2026-12-25",
    title: "Updates come by themselves",
    line: "Settings, App updates, shows which one you have and what is new.",
  },
  {
    id: "easier-chats",
    date: "2026-12-25",
    title: "Easier chats",
    line: "One plain list, a new chat in a tap, and quick replies in the reply box.",
  },
  {
    id: "leads-open-at-once",
    date: "2026-12-24",
    title: "Leads open at once",
    line: "Tap a lead and its page is there, also on a slow phone.",
  },
  {
    id: "connect-website",
    date: "2026-12-24",
    title: "Connect your website",
    line: "Add website takes three steps and says Connected by itself.",
    needs: "org.manage",
  },
  {
    id: "answers-stay-safe",
    date: "2026-12-24",
    title: "Your answer stays safe",
    line: "How a call went is kept on the phone and sent once, also on a slow line.",
  },
  {
    id: "numbers-open-lists",
    date: "2026-12-24",
    title: "Numbers open their list",
    line: "Tap a number, like missed calls, and you see exactly those.",
  },
  {
    id: "one-tap-after-call",
    date: "2026-12-23",
    title: "One tap after calls",
    line: "Not connected plans the next try for you, and you can change it.",
  },
  {
    id: "team-today",
    date: "2026-12-23",
    title: "Team today",
    line: "One row for each seller, those who need help first.",
    needs: "team.view",
  },
  {
    id: "work-without-internet",
    date: "2026-12-23",
    title: "Work without internet",
    line: "A task, a note or a new stage waits on the phone and goes once.",
  },
  {
    id: "duplicates-page",
    date: "2026-12-23",
    title: "One page for duplicates",
    line: "See two leads side by side, merge them, or take the merge back.",
    needs: "leads.manage",
  },
  {
    id: "clearer-lead-page",
    date: "2026-12-22",
    title: "Clearer lead page",
    line: "Plain words, and the main buttons close to your thumb.",
  },
];

const inApp = () =>
  typeof window !== "undefined" &&
  looksLikeApp(window.navigator.userAgent, window);

/** The entries for this person, here: `can` says what their role may do. */
export const newsFor = (
  can: (needs: Capability) => boolean | null,
  entries: readonly NewsEntry[] = NEWS,
) =>
  entries.filter(
    (entry) =>
      (!entry.needs || can(entry.needs) === true) &&
      !(entry.website && inApp()),
  );
