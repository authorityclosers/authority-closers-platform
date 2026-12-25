import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { toTemplate } from "../leads/wa-templates/rules";
import { started, STARTERS } from "../leads/wa-templates/starters";
import { numbered } from "../leads/wa-templates/blanks";
import type { WaTemplate } from "../leads/whatsapp-client";
import {
  greeting,
  partsFor,
  partsOf,
  restOf,
  startValues,
  templateLabel,
  templatesFor,
} from "./template-parts";

// The server's tests read these too. Read, not imported: the website is built
// without the folder they stand in.
const shared = <T>(name: string) =>
  JSON.parse(
    readFileSync(join(__dirname, "../../../../tests/fixtures", name), "utf8"),
  ) as T;
const ready_made = shared<{ key: string; language: string; text: string }[]>(
  "whatsapp_ready_made.json",
);
const talks = shared<
  {
    talk: string;
    fits: Record<string, number>;
    first: string | null;
    messages: {
      way: "in" | "out";
      hours: number;
      text?: string;
      kind?: string;
      template?: string;
    }[];
  }[]
>("whatsapp_talks.json");

// Fictional templates only.
const kinds = (text: string) => partsOf(text).map((part) => part.kind);
const template = (name: string, text: string, extra = {}): WaTemplate => ({
  name,
  language: "en",
  category: "UTILITY",
  status: "APPROVED",
  text,
  parts: (text.match(/\{\{\d+\}\}/g) ?? []).length,
  ...extra,
});

it.each([
  ["Hi {{1}}, {{2}} here. When can we call?", ["name", "business"]],
  ["Hello {{1}}, this is {{2}} from {{3}}.", ["name", "me", "business"]],
  ["Hi {{1}}, this is {{2}}. Shall we talk?", ["name", "business"]],
  [
    "Dear {{1}}, thank you for contacting {{2}}. Are you free?",
    ["name", "business"],
  ],
  ["Hi {{1}}, thanks for your interest in {{2}}.", ["name", "about"]],
  ["Hi {{1}}, your visit is on {{2}} at {{3}}.", ["name", "date", "time"]],
  ["Your payment of ₹{{1}} for order no. {{2}} is due.", ["amount", "number"]],
  ["नमस्ते {{1}} जी, {{2}} की ओर से।", ["name", "business"]],
  ["{{1}}, call us on {{2}}. Link: {{3}}", ["name", "phone", "link"]],
])("reads what each part of %j is", (text, expected) => {
  expect(kinds(text)).toEqual(expected);
});

it("names a part it can't tell by the words before it, never by a number", () => {
  const [part] = partsOf("We kept the corner plot in {{1}} for you.");
  expect(part).toEqual({ kind: "other", label: "After “corner plot in”" });
  for (const text of ["{{1}}", "{{1}} is ready", "Hello! {{1}} waits"])
    expect(partsOf(text)[0].label).not.toMatch(/part|\d/i);
});

it("fills the name, the business and the seller by itself", () => {
  const hello = template("a", "Hello {{1}}, this is {{2}} from {{3}}.");
  const fill = { name: "Asha", business: "Fictional Homes", me: "Neha Rao" };
  expect(startValues(hello, { fill }, "Asha Fictional")).toEqual([
    "Asha",
    "Neha",
    "Fictional Homes",
  ]);
  // Only a number: their own WhatsApp name greets them.
  expect(
    startValues(
      hello,
      { fill: { business: "Us" }, profile: "Ravi K" },
      "+91 0",
    ),
  ).toEqual(["Ravi", "", "Us"]);
});

it.each([
  ["Dr. Meera Fictional", "Dr. Meera Fictional"],
  ["~Ravi Sample", "Ravi"],
  ["Mr", ""],
  ["New WhatsApp contact", ""],
  ["+91 00000 00000", ""],
])("greets %s as %j", (name, greeted) => {
  expect(greeting(name)).toBe(greeted);
});

const WELCOME = template("lead_welcome", "Hi {{1}}, welcome to {{2}}.");
const FOLLOW = template("follow_up", "Hi {{1}}, just following up.");
const VISIT = template("visit_reminder", "Hi {{1}}, your visit is on {{2}}.");
const AUTO = template("hello_there", "Hi {{1}}, good to meet you.");
const names = (list: WaTemplate[]) => list.map((each) => each.name);
const talk = (direction: "in" | "out", text = "Hello") => ({
  id: "m",
  direction,
  kind: "text",
  text,
  status: "read",
  at: new Date(0).toISOString(),
});

it("never welcomes somebody who has already talked", () => {
  const detail = {
    templates: [WELCOME, AUTO, VISIT, FOLLOW],
    messages: [talk("in"), talk("out")],
    // The one new leads get by themselves counts as a welcome too.
    welcome: "hello_there",
    fill: { business: "Fictional Homes" },
  };
  expect(names(templatesFor(detail, "Asha"))).toEqual([
    "follow_up",
    "visit_reminder",
  ]);
  expect(
    names(templatesFor({ ...detail, messages: [] }, "Asha")).slice(0, 2),
  ).toEqual(["lead_welcome", "hello_there"]);
});

it("offers the language they write in first", () => {
  const hindi = template(
    "follow_up",
    "नमस्ते {{1}}, क्या अभी बात हो सकती है?",
    {
      language: "hi",
    },
  );
  const list = templatesFor(
    { templates: [FOLLOW, hindi], messages: [talk("in", "भाव क्या है?")] },
    "Asha",
  );
  expect(list[0]).toBe(hindi);
  expect(templateLabel(hindi, list)).toBe("Follow up, Hindi");
  expect(templateLabel(VISIT, [VISIT])).toBe("Visit reminder");
});

it("takes the writer's own meaning of a part before the words around it", () => {
  const named = template("a", "Hi {{1}}, {{2}} keeps {{3}} for you.", {
    blanks: [
      { means: "name", label: "Their name", example: "Asha" },
      { means: "other", label: "Site manager", example: "Neha" },
      { means: "other", label: "What comes after “keeps”", example: "" },
    ],
  });
  expect(partsFor(named)).toEqual([
    { kind: "name", label: "Customer's name" },
    { kind: "other", label: "Site manager" },
    { kind: "other", label: "After “keeps”" },
  ]);
});

it("numbers named parts as they are sent, the title's behind the message's", () => {
  const made = numbered(
    template("a", "Hi {{customer_name}}, see you on {{day}}.", {
      title: "Visit to {{project}}",
      parts: 3,
      blanks: [
        { means: "name", label: "Their name", example: "" },
        { means: "other", label: "Day or time", example: "" },
        { means: "other", label: "Project", example: "" },
      ],
    }),
  );
  expect([made.text, made.title]).toEqual([
    "Hi {{1}}, see you on {{2}}.",
    "Visit to {{3}}",
  ]);
  expect(partsFor(made).map((part) => part.label)).toEqual([
    "Customer's name",
    "Date",
    "Project",
  ]);
  expect(startValues(made, { fill: {} }, "Asha Fictional")).toEqual([
    "Asha",
    "",
    "",
  ]);
});

it("offers no template twice to somebody who hasn't answered the first", () => {
  const sent = { ...talk("out"), kind: "template", template: "lead_welcome" };
  const detail = {
    templates: [WELCOME, VISIT, FOLLOW],
    fill: { business: "Fictional Homes" },
  };
  expect(names(templatesFor({ ...detail, messages: [sent] }, "Asha"))[0]).toBe(
    "follow_up",
  );
  // One that never went doesn't count.
  expect(
    names(
      templatesFor(
        { ...detail, messages: [{ ...sent, status: "failed" }] },
        "Asha",
      ),
    )[0],
  ).toBe("lead_welcome");
});

/** The ready messages as a chat gets them, each with what the server says of it. */
const ready = (
  fits: Record<string, number | null> = {},
  language: "en" | "hi" | "mr" = "en",
) =>
  STARTERS.map((starter) => {
    const { text, parts } = started(starter, language, "Fictional Homes");
    const made = toTemplate(text, parts);
    return template(starter.key, made.body, {
      language,
      category: starter.kind,
      parts: made.parts.length,
      blanks: made.parts,
      told: true,
      fit: starter.key in fits ? fits[starter.key] : 0,
    });
  });
const NOT_NOW = Object.fromEntries(
  STARTERS.filter((each) => !["welcome", "follow_up"].includes(each.key)).map(
    (each) => [each.key, null],
  ),
);
const quiet = {
  messages: [talk("in", "2 BHK, what is the price?")],
  fill: { business: "Fictional Homes" },
};

it("offers a plain follow-up when nothing special is known, never a missed call", () => {
  const detail = { ...quiet, templates: ready(NOT_NOW) };
  expect(names(templatesFor(detail, "Asha"))).toEqual(["follow_up"]);
  // Still there to pick by hand.
  expect(names(restOf(detail))).toContain("missed_call");
});

it.each([
  ["missed_call", 9],
  ["details", 8],
  ["meeting_reminder", 10],
])("puts %s first while it is true of them", (key, fit) => {
  const templates = ready({ ...NOT_NOW, [key]: fit });
  const [first, second] = templatesFor({ ...quiet, templates }, "Asha");
  expect([first.name, second.name]).toEqual([key, "follow_up"]);
});

it.each(talks.map((each) => [each.talk, each] as const))(
  "offers first what is true: %s",
  (_, each) => {
    // What the server says of each (test_whatsapp_moments.py), in three languages.
    const fits: Record<string, number | null> = {
      ...Object.fromEntries(STARTERS.map(({ key }) => [key, null])),
      ...each.fits,
    };
    const detail = {
      templates: (["hi", "mr", "en"] as const).flatMap((language) =>
        ready(fits, language),
      ),
      messages: each.messages.map((one) => ({
        ...talk(one.way, one.text ?? ""),
        kind: one.kind ?? "text",
        template: one.template ?? null,
        at: new Date(Date.now() - one.hours * 3600_000).toISOString(),
      })),
      fill: { business: "Fictional Homes", when: "Monday 4 January, 11:00 am" },
    };
    const [first] = templatesFor(detail, "Asha");
    expect(first ? `${first.name} ${first.language}` : null).toBe(each.first);
  },
);

it("doesn't put the meeting's time where another day is meant", () => {
  const fill = { business: "Us", when: "Monday 4 January, 11:00 am" };
  const late = template("last_days", "Hi {{1}}, visit us before {{2}}.", {
    blanks: [
      { means: "name", label: "Their name", example: "" },
      { means: "other", label: "Day", example: "" },
    ],
    told: true,
    fit: 0,
  });
  expect(startValues(late, { fill }, "Asha")).toEqual(["Asha", ""]);
});

it("greets somebody new unless something is known of them", () => {
  const fresh = { ...quiet, messages: [] };
  const first = (fits: Record<string, number | null>) =>
    templatesFor({ ...fresh, templates: ready(fits) }, "Asha")[0].name;
  expect(first(NOT_NOW)).toBe("welcome");
  expect(first({ ...NOT_NOW, tried_calling: 7 })).toBe("tried_calling");
});

it("knows every part of a ready message from the one who wrote it", () => {
  for (const language of ["en", "hi"] as const)
    for (const made of ready({}, language)) {
      const said = made.blanks!.map((blank) =>
        blank.means === "other" ? blank.label : blank.means,
      );
      expect([
        made.name,
        ...partsFor(made).map((part) =>
          part.kind === "name" || part.kind === "business"
            ? part.kind
            : part.label,
        ),
      ]).toEqual([made.name, ...said]);
      const at = made.blanks!.findIndex((blank) => blank.means === "business");
      expect(startValues(made, quiet, "Asha")[at]).toBe("Fictional Homes");
    }
});

it("fills in the booked time where a message speaks of the meeting", () => {
  const when = "Saturday 26 December, 11:00 am";
  const values = (key: string) =>
    startValues(
      ready({ meeting_reminder: 10 }).find((each) => each.name === key)!,
      { fill: { business: "Us", when } },
      "Asha",
    );
  expect(values("meeting_reminder")).toEqual(["Asha", "Us", when]);
  expect(values("offer").at(-1)).toBe("");
});

it("tells the server the ready messages as they are written here", () => {
  // The server decides by these words when each may be offered (moments.py).
  expect(
    ready_made.map(({ key, language, text }) => [key, language, text]),
  ).toEqual(
    STARTERS.flatMap((starter) =>
      (["en", "hi", "mr"] as const).map((language) => {
        const { text, parts } = started(starter, language);
        return [starter.key, language, toTemplate(text, parts).body];
      }),
    ),
  );
});
