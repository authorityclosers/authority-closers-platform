/**
 * Tests and pictures only: /v1/lead-desk/ai-replies/training in memory. It
 * begins with the shared examples (examples.json, one made-up company in seven
 * states) and follows the server's rules: what is said lights its place, and
 * the AI answers by itself only once it was taught. Nothing leaves the machine.
 */
import {
  FACTS_NEEDED,
  NEEDED,
  type AskedAnswer,
  type CardId,
  type CardValue,
  type PlaceId,
  type TrainingView,
} from "./client";
import examples from "./examples.json";
import { dayWords, hourWords, spanWords } from "./words";

export type Known = keyof typeof examples;
export type Answer = { status: number; body: unknown };
type Loose<T> = { -readonly [K in keyof T]: Loose<T[K]> };
type Body = Record<string, unknown>;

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
    draft: "Yes, 2 BHK homes are from ₹65 lakh. Can you come on Sunday?",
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

  constructor(known: Known = "two_to_go", change: Partial<TrainingView> = {}) {
    this.view = structuredClone({
      ...examples[known],
      ...change,
    }) as Loose<TrainingView>;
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
              replyId: "try-1",
              status: "queued",
              handoff: false,
              draft: null,
              words: "",
            }
          : { replyId: "try-1", ...this.reply },
    };
  }
}
