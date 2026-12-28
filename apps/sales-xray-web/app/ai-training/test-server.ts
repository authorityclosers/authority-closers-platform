/**
 * Tests and pictures only: /v1/lead-desk/ai-replies/training in memory. It
 * begins with the shared examples (examples.json, one made-up company in seven
 * states) and follows the server's rules: what is said lights its place, and
 * the AI answers by itself only once it was taught. Nothing leaves the machine.
 */
import {
  CUSTOMERS,
  FACTS_NEEDED,
  NEEDED,
  type AskedAnswer,
  type Better,
  type CardId,
  type CardValue,
  type CustomerId,
  type PlaceId,
  type TrainingView,
} from "./client";
import examples from "./examples.json";
import { dayWords, hourWords, spanWords } from "./words";

export type Known = keyof typeof examples;
export type Answer = { status: number; body: unknown };
type Loose<T> = { -readonly [K in keyof T]: Loose<T[K]> };
type Body = Record<string, unknown>;

const WAITS: Better = {
  id: "bq1",
  question: "Is there covered parking for visitors?",
  draft: "Yes, there is parking.",
  words: "Yes, visitors park under the building near gate two.",
  by: "Priya",
  mark: "m1",
};
const EXAMPLE = "Yes, 2 BHK homes are from ₹65 lakh. Can you come on Sunday?";
const OVER: TrainingServer["reply"] = {
  status: "handoff",
  handoff: true,
  draft: null,
  reason: "complaint",
  words: "It sounds like a complaint.",
  told: "A person from our team will write to you here.",
};
const REPLIES: Readonly<Record<string, string>> = {
  burnt:
    "Aapke saath aisa hua, sunkar bura laga. Hamara har ghar aap pehle khud dekh sakte hai.\n\nWahan kya gadbad hui thi?",
  price:
    "Samajh sakte hai, ghar bada kharch hota hai. Isme covered parking aur lift dono hai.\n\nAapke liye sabse zaroori kya hai?",
};
/** What the customers of the training chat say here. */
const LINES: Readonly<Record<string, readonly string[]>> = {
  cold: [
    "Bas dekh raha hu abhi.",
    "Aapka ad dekha. Ye kya hai?",
    "Kyu lu ye?",
    "Ok",
  ],
  price: [
    "Bahut mehnga lag raha hai.",
    "Dusri company same cheez kam me de rahi hai.",
    "Itne paise me milega kya?",
    "Thoda kam karo na.",
  ],
  burnt: [
    "Pehle ek company ne mujhe dhokha diya hai.",
    "Sab yahi bolte hai.",
    "Baad me koi phone nahi uthata.",
    "Phir se paisa nahi dalna.",
  ],
  angry: [
    "Kitni baar bolu? Koi sunta nahi.",
    "Kal bola tha phone karoge.",
    "Mera time waste mat karo.",
    "Kisi insaan se baat karao.",
  ],
};

const NAMES: Readonly<Record<PlaceId, string>> = {
  sells: "what you do",
  price: "price",
  hours: "hours",
  place: "place",
  facts: "questions",
  next: "the next step",
  things: "things",
  trial: "a try",
};

export class TrainingServer {
  view: Loose<TrainingView>;
  /** The next write is refused with this. */
  refuse: { status: number; detail: string } | null = null;
  /** What a try answers, after `slow` more looks. */
  reply: Body = {
    status: "drafted",
    handoff: false,
    draft: EXAMPLE,
    reason: null,
    words: "",
    alone: true,
  };
  slow = 0;
  /** Whether the website can be read. */
  reads = true;
  later = false;
  private changes = 0;
  private marks = 0;
  private tries = 0;

  constructor(known: Known = "two_to_go", change: Partial<TrainingView> = {}) {
    this.view = structuredClone({
      ...examples[known],
      ...change,
    }) as Loose<TrainingView>;
    this.view.practice ??= this.practice(known === "auto" ? 3 : 0);
    this.view.better ??= {
      count: known === "auto" ? 1 : 0,
      cards: known === "auto" ? [WAITS] : [],
    };
  }

  private practice(good: number): Loose<NonNullable<TrainingView["practice"]>> {
    return {
      can: 0,
      of: 12,
      customers: CUSTOMERS.map((id, index) => {
        const has = index === 1 ? good : index === 3 ? Math.min(good, 2) : 0;
        return { id, good: has, of: 4, can: has >= 3 };
      }),
      next: [],
      ways: [],
    };
  }

  /** The score and what to teach next, as the server counts them. */
  private count() {
    const { view } = this;
    const practice = view.practice;
    if (!practice) return;
    const left = NEEDED.filter((place) => !view.places[place]);
    practice.can =
      NEEDED.length -
      left.length +
      practice.customers.filter((one) => one.can).length;
    practice.next = [
      ...(view.asked.cards.length
        ? [
            {
              kind: "asked" as const,
              id: "asked",
              count: view.asked.cards.length,
            },
          ]
        : []),
      ...left.map((id) => ({ kind: "place" as const, id, count: 0 })),
      ...practice.customers
        .filter((one) => !one.can)
        .sort((a, b) => a.good - b.good)
        .map(({ id }) => ({ kind: "customer" as const, id, count: 0 })),
    ].slice(0, 3);
  }

  private learned(kind: CustomerId) {
    const one = this.view.practice?.customers.find(({ id }) => id === kind);
    if (!one) return;
    one.good = Math.min(one.of, one.good + 1);
    one.can = one.good >= 3;
  }

  private practised(at: string, body: Body): Answer {
    const kind = body.kind as CustomerId;
    if (at === "/say") {
      const own = [EXAMPLE, ...Object.values(REPLIES)];
      if (this.reply === OVER || own.includes(String(this.reply.draft)))
        this.reply =
          kind === "angry"
            ? OVER
            : {
                ...OVER,
                status: "drafted",
                handoff: false,
                draft: REPLIES[kind] ?? EXAMPLE,
                reason: null,
                words: "",
                told: null,
              };
      const lines = LINES[kind] ?? LINES.cold;
      const used = (body.used as string[]) ?? [];
      const index = body.line
        ? Number(String(body.line).slice(1))
        : lines.findIndex((_, each) => !used.includes(`l${each}`));
      const words = (body.words as string) ?? lines[index];
      this.changes = this.slow;
      this.tries += words ? 1 : 0;
      return {
        status: 200,
        body: {
          talk: (body.talk as string) ?? `talk-${this.tries}`,
          replyId: words ? `try-${this.tries}` : null,
          words: words ?? "",
          asks: words ?? "",
          line: body.words || !words ? null : `l${index}`,
          more: true,
        },
      };
    }
    if (at === "/keep") {
      if (/₹|\d/.test(String(body.words)) && body.scope === "moment")
        return {
          status: 422,
          body: {
            detail:
              "Keep amounts out of it: the AI tells your prices from the price card.",
          },
        };
      if (body.scope === "moment")
        this.view.practice?.ways.push({
          moment: kind,
          words: String(body.words),
        });
    }
    if (at === "/drop" && this.view.practice)
      this.view.practice.ways = this.view.practice.ways.filter(
        ({ words }) => words !== body.words,
      );
    else if (body.line) this.learned(kind);
    return this.settle();
  }

  private settle(): Answer {
    const { view } = this;
    const told = view.facts
      .slice(0, 5)
      .filter((fact) => fact.state === "done").length;
    for (const card of view.cards) view.places[card.id] = card.state === "done";
    view.places.facts = told >= FACTS_NEEDED;
    view.places.things = view.things.some(
      (thing) => thing.ready && thing.id !== "hours" && thing.id !== "place",
    );
    const missing = NEEDED.filter((place) => !view.places[place]);
    view.gate = { ...view.gate, open: missing.length === 0, missing };
    view.next = missing[0] ?? (view.places.trial ? null : "trial");
    view.asked.count = view.asked.cards.length;
    this.count();
    return { status: 200, body: structuredClone(view) };
  }

  private words(id: CardId, value: CardValue): string {
    const card = this.view.cards.find((each) => each.id === id)!;
    if (value.offers) return value.offers.join(", ");
    if (value.tell === false) return "A person tells the price";
    if (value.lines)
      return `${value.from ? "From " : ""}${spanWords(value.lines)}`;
    if (value.appointment) return "By appointment";
    if (value.start && value.end && value.days)
      return hourWords({
        days: value.days,
        start: value.start,
        end: value.end,
      });
    if (value.kind)
      return value.kind === "online"
        ? "Only online"
        : value.kind === "we_come"
          ? `We come to ${value.areas}`
          : (value.place ?? "");
    return (
      card.choices?.steps?.find((step) => step.id === value.step)?.label ??
      dayWords(value.days ?? [])
    );
  }

  /** `path` is what follows /v1/lead-desk. */
  handle(method: string, path: string, body: Body = {}): Answer {
    const refused = (status: number, detail: string): Answer => ({
      status,
      body: { detail },
    });
    const { view } = this;
    if (method !== "GET" && this.refuse) {
      const { status, detail } = this.refuse;
      this.refuse = null;
      return refused(status, detail);
    }
    if (path.startsWith("/whatsapp/things/")) {
      const thing = view.things.find((each) => path.endsWith(`/${each.id}`));
      if (!thing) return refused(404, "This is not there any more.");
      thing.ready = true;
      this.settle();
      return {
        status: 200,
        body: { things: [], questions: [], unanswered: [], canManage: true },
      };
    }
    if (path === "/ai-replies/try") {
      this.changes = this.slow;
      return this.tried();
    }
    if (path.startsWith("/ai-replies/try/")) {
      this.changes -= 1;
      return this.tried();
    }
    const at = path.split("?")[0].split("/ai-replies/training")[1] ?? "";
    if (method === "GET" && at === "") return this.settle();
    if (at === "/card")
      return {
        status: 200,
        body: this.later
          ? { show: false, kind: null, ask: null, count: 0, id: null }
          : view.gate.open && view.asked.cards.length
            ? {
                show: true,
                kind: "asked",
                ask: view.asked.cards[0].question,
                count: view.asked.cards[0].leads,
                id: view.asked.cards[0].id,
              }
            : {
                show: !view.gate.open,
                kind: view.gate.open ? null : "teach",
                ask: null,
                count: 0,
                id: null,
              },
      };
    if (at === "/card/later") {
      this.later = true;
      return { status: 200, body: { show: false, kind: null, ask: null } };
    }
    if (method === "GET" && at === "/asked")
      return { status: 200, body: view.asked };
    if (at.startsWith("/asked/lead/"))
      return { status: 200, body: { card: view.asked.cards[0] ?? null } };
    if (!view.canEdit)
      return refused(403, "Only the owner or an admin teaches the AI.");
    if (at.startsWith("/practice/")) return this.practised(at.slice(9), body);
    if (at.startsWith("/better/") && view.better) {
      const card = view.better.cards.find(({ id }) => at === `/better/${id}`);
      if (!card) return refused(409, "This question was answered already.");
      if (body.seen !== card.mark)
        return refused(409, "This was changed just now. Look at it again.");
      view.better.cards = view.better.cards.filter(
        ({ id }) => at !== `/better/${id}`,
      );
      view.better.count = view.better.cards.length;
      return this.settle();
    }
    if (at.startsWith("/cards/")) {
      const card = view.cards.find((each) => each.id === at.slice(7));
      if (!card) return refused(404, "This is not there any more.");
      if (body.seen && body.seen !== card.mark)
        return refused(409, "This was changed just now. Look at it again.");
      const said = body.value as CardValue;
      const own = !card.found && card.state === "done" ? card.words : null;
      const value = (said.keep ? card.found?.value : said) as
        | CardValue
        | undefined;
      if (!value && !own) return refused(422, "Tap an answer or say it.");
      // Its own words elsewhere: they stand, no value is made of them.
      const words = said.keep
        ? (card.found?.words ?? own!)
        : this.words(card.id, said);
      Object.assign(card, {
        state: "done",
        value: value?.keep ? null : (value ?? null),
        words,
        found: null,
        mark: `m${(this.marks += 1)}`,
      });
      if (card.id === "sells") {
        const price = view.cards.find((each) => each.id === "price");
        if (price?.choices)
          price.choices.products = [...(value?.offers ?? [])].slice(0, 3);
      }
      for (const thing of view.things)
        if (thing.id === card.id) thing.ready = true;
      return this.settle();
    }
    if (at === "/facts") {
      const { question, answer, person } = body;
      if (!person && !answer) return refused(422, "Tap an answer or say it.");
      const fact = view.facts.find((each) => each.question === question);
      if (fact?.answer && fact.answer !== body.seen)
        return refused(409, "This was changed just now. Look at it again.");
      const kept = {
        question: question as string,
        state: "done" as const,
        answer: person ? null : (answer as string),
        taps: fact?.taps ?? [],
        found: null,
      };
      if (fact) Object.assign(fact, kept);
      else view.facts.push(kept);
      return this.settle();
    }
    if (at === "/website") {
      const known = structuredClone(examples.found_things);
      if (this.reads)
        Object.assign(view, {
          cards: known.cards,
          facts: known.facts,
          things: known.things,
          trade: known.trade,
          trial: known.trial,
        });
      view.website = {
        host: String(body.address ?? view.website.host ?? "").replace(
          /^https?:\/\/(www\.)?|\/.*$/g,
          "",
        ),
        read: this.reads,
      };
      return this.settle();
    }
    if (at === "/trial") {
      view.places.trial = true;
      return this.settle();
    }
    if (at === "/mode") {
      this.settle();
      if (body.mode === "auto" && !view.gate.open)
        return refused(
          409,
          `Teach the AI first: ${view.gate.missing.map((place) => NAMES[place]).join(" and ")} are missing.`,
        );
      view.mode = body.mode as TrainingView["mode"];
      return this.settle();
    }
    if (at.startsWith("/asked/")) {
      const card = view.asked.cards.find((each) => at === `/asked/${each.id}`);
      if (!card) return refused(409, "This question was answered already.");
      const { what, answer } = body as unknown as AskedAnswer;
      view.asked.cards = view.asked.cards.filter((each) => each !== card);
      if (what === "answer" || what === "person")
        view.facts.push({
          question: card.question,
          state: "done",
          answer: what === "answer" ? (answer ?? null) : null,
          taps: [],
          found: null,
        });
      return {
        status: 200,
        body: {
          training: this.settle().body,
          warn:
            what === "answer" && /₹|\blakh\b/.test(answer ?? "")
              ? "price_off"
              : null,
          waiting:
            what === "answer" && card.leads > 1
              ? [
                  {
                    leadId: "5a0f3f0e-6d0a-4c0e-9a77-1f2e3d4c5b6a",
                    channel: "whatsapp",
                    name: "Ravi Fictional",
                  },
                  {
                    leadId: "7b1f3f0e-6d0a-4c0e-9a77-1f2e3d4c5b6b",
                    channel: "whatsapp",
                    name: "Meera Fictional",
                  },
                ]
              : [],
        },
      };
    }
    return refused(404, "Not found");
  }

  private tried(): Answer {
    return {
      status: 200,
      body:
        this.changes > 0
          ? {
              replyId: `try-${this.tries || 1}`,
              status: "queued",
              handoff: false,
              draft: null,
              words: "",
            }
          : { replyId: `try-${this.tries || 1}`, ...this.reply },
    };
  }
}
