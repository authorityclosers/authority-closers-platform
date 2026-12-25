import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import {
  asRead,
  business,
  costWords,
  edited,
  fill,
  firstName,
  fromTemplate,
  kindOf,
  languageOf,
  NAME,
  problems,
  toTemplate,
  withPart,
} from "./rules";
import { started, starterOf, STARTERS } from "./starters";

const cases = JSON.parse(
  readFileSync(
    join(
      __dirname,
      "../../../../../tests/fixtures/whatsapp_template_checks.json",
    ),
    "utf8",
  ),
) as { body: string; found: string[] }[];
const PARTS = [NAME, business("Example Homes")];

it.each(cases)("finds what the server finds in “$body”", ({ body, found }) => {
  expect(problems(body, Array(9).fill("Asha"))).toEqual(found);
});

it("turns named parts into numbers with an example and a meaning each", () => {
  const made = toTemplate(
    "Hi [Their name], [Your business] will call you, [Their name]. Thanks.",
    PARTS,
  );
  expect(made.body).toBe("Hi {{1}}, {{2}} will call you, {{3}}. Thanks.");
  expect(made.example).toEqual(["Asha", "Example Homes", "Asha"]);
  expect(made.parts.map((part) => part.means)).toEqual([
    "name",
    "business",
    "name",
  ]);
});

it("opens a template as words with named parts, never a number", () => {
  const other = { means: "other", label: "Day", example: "Monday" } as const;
  const open = fromTemplate(
    {
      text: "Hi {{1}}, {{2}} or {{3}} at {{4}}. Fine?",
      parts: 4,
      blanks: [
        { ...NAME, example: "" },
        other,
        { ...other, example: "Tuesday" },
        { ...business(), example: "" },
      ],
    },
    "Example Homes",
  );
  expect(open.text).toBe(
    "Hi [Their name], [Day] or [Day 2] at [Your business]. Fine?",
  );
  expect(asRead(open.text, open.parts)).toBe(
    "Hi Asha, Monday or Tuesday at Example Homes. Fine?",
  );
});

it("takes a part out whole and types nothing inside it", () => {
  const text = "Hi [Their name], hello";
  // Backspace at the end of the part.
  expect(edited(text, "Hi [Their name, hello", PARTS)).toEqual({
    text: "Hi , hello",
    caret: 3,
  });
  // A letter in the middle of it goes behind it.
  expect(edited(text, "Hi [Theirx name], hello", PARTS)).toEqual({
    text: "Hi [Their name]x, hello",
    caret: 16,
  });
  expect(edited(text, `${text}!`, PARTS).text).toBe(`${text}!`);
});

it("puts a part in with the spaces it needs, never inside another", () => {
  expect(withPart("Hi", 2, NAME, PARTS).text).toBe("Hi [Their name]");
  expect(withPart("Hi [Their name], hello", 6, PARTS[1], PARTS).text).toBe(
    "Hi [Their name] [Your business], hello",
  );
});

it("works out the kind and the language from the words", () => {
  expect(kindOf("Hi Asha, 20% off this week")).toBe("MARKETING");
  expect(kindOf("Hi Asha, your visit is booked for Monday")).toBe("UTILITY");
  expect(languageOf("Hello")).toBe("en");
  expect(languageOf("नमस्ते, आप कैसे हैं")).toBe("hi");
  expect(languageOf("नमस्कार, तुमची भेट ठरली आहे")).toBe("mr");
  expect(languageOf("வணக்கம்")).toBe("ta");
});

it("says what it costs only for an Indian number", () => {
  expect(costWords("MARKETING", "+91 90000 00000")).toMatch(/₹/);
  expect(costWords("MARKETING", "+1 202 555 0123")).toBe("Costs more");
});

it("fills numbered and named parts in the order they are sent", () => {
  expect(fill("Hi {{1}}, on {{2}}", ["Asha", "Monday"])).toBe(
    "Hi Asha, on Monday",
  );
  expect(fill("Hi {{first_name}}, {{ shop }}", ["Asha", "Example"])).toBe(
    "Hi Asha, Example",
  );
  expect(fill("Hi {{1}}", [""])).toBe("Hi {{1}}");
});

it("greets nobody by a number or a stand-in", () => {
  expect(firstName("Asha Example")).toBe("Asha");
  expect(firstName("Dr Asha")).toBe("Dr Asha");
  expect(firstName("+91 90000 00000")).toBe("");
  expect(firstName("New WhatsApp contact")).toBe("");
});

it("has ready messages WhatsApp takes as they are, in three languages", () => {
  for (const starter of STARTERS)
    for (const language of ["en", "hi", "mr"] as const) {
      const { text, parts } = started(starter, language, "Example Homes");
      const made = toTemplate(text, parts);
      expect([
        starter.key,
        language,
        ...problems(made.body, made.example),
      ]).toEqual([starter.key, language]);
      expect(text).not.toMatch(/[{}]|undefined/);
      expect(languageOf(asRead(text, parts))).toBe(language);
    }
  // What reads like an offer is marked as one.
  for (const starter of STARTERS.filter((item) => item.kind === "UTILITY"))
    expect([starter.key, kindOf(starter.text.en)]).toEqual([
      starter.key,
      "UTILITY",
    ]);
  expect(starterOf("welcome_2")?.key).toBe("welcome");
});
