/**
 * "Things to send" (/v1/lead-desk/whatsapp/things): the company's price list,
 * brochure, place, hours and links, kept once and sent with one tap. The server
 * keeps them and builds every message (lead_desk/whatsapp/things.py); here is
 * the same message for the eye, and WhatsApp's limits in plain words, so nobody
 * finds out after Send.
 */

import { waCall } from "../leads/whatsapp-client";

export type Thing = {
  id: string;
  kind: "file" | "link" | "place" | "text";
  name: string;
  /** What goes with it unless the seller writes something else. */
  words: string;
  state: "ready" | "missing" | "off";
  file?: {
    id: string;
    kind: string;
    filename: string;
    size: number;
    /** Where it is seen, when that is not among the WhatsApp files. */
    src?: string;
  } | null;
  link?: string | null;
  place?: {
    latitude?: number | null;
    longitude?: number | null;
    name: string;
    address?: string | null;
    link: string;
  } | null;
  text?: string | null;
  /** The part that always goes with the words: the link, the hours, the answer. */
  fixed?: string | null;
  /** What stands here now: a send of something changed since is refused. */
  mark?: string;
  own?: boolean;
  /** It comes from what the company told us already. */
  known?: boolean;
  /** A person picks it by hand; it stands on no button. */
  personOnly?: boolean;
  question?: boolean;
  /** The kinds of file it takes. */
  takes?: string[];
};

export type Shelf = {
  things: Thing[];
  questions: Thing[];
  /** Questions buyers ask that nobody answered yet: for a manager. */
  unanswered: string[];
  canManage: boolean;
};

/** One answer to tap: a thing of the shelf, or words of the seller's own. */
export type Choice = { thing?: string; title: string; line?: string };

/** What a message offers of the company's products: the lead remembers it. */
export type ProductOffer = {
  productId: string;
  versionId?: string;
  pieces: number;
  each?: number;
};

/** WhatsApp's own limits (things.py has the same). */
export const MOST_BUTTONS = 3;
export const MOST_ROWS = 10;
export const BUTTON_LETTERS = 20;
export const ROW_LETTERS = 24;
export const NAME_LETTERS = 20;
export const WORDS_LETTERS = 300;
export const TEXT_LETTERS = 700;
const BODY_LETTERS = 1024;
/** What opens a list, in their WhatsApp. */
export const OPEN_WORDS = "See the list";

const PATH = "/whatsapp/things";

const shelf = (answer: Shelf | null): Shelf => ({
  things: answer?.things ?? [],
  questions: answer?.questions ?? [],
  unanswered: answer?.unanswered ?? [],
  canManage: Boolean(answer?.canManage),
});

export const readShelf = async (signal?: AbortSignal): Promise<Shelf> =>
  shelf(await waCall<Shelf>(PATH, { signal }));

export type ThingChange = {
  name?: string;
  words?: string;
  mediaId?: string;
  link?: string;
  place?: string;
  text?: string;
  on?: boolean;
  /** The `mark` it had on this screen. */
  seen?: string;
};

export const saveThing = async (
  id: string,
  change: ThingChange,
): Promise<Shelf> =>
  shelf(
    await waCall<Shelf>(`${PATH}/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(change),
    }),
  );

export const addThing = async (
  what: ThingChange & {
    /** The same one again adds no second thing. */
    commandId: string;
    kind: "file" | "link" | "text";
  },
): Promise<Shelf> =>
  shelf(
    await waCall<Shelf>(PATH, { method: "POST", body: JSON.stringify(what) }),
  );

export const saveAnswer = async (what: {
  question: string;
  answer: string;
  was?: string;
}): Promise<Shelf> =>
  shelf(
    await waCall<Shelf>(`${PATH}/questions`, {
      method: "PUT",
      body: JSON.stringify(what),
    }),
  );

export const fileUrl = (id: string) =>
  `/v1/lead-desk/whatsapp/media/${encodeURIComponent(id)}/file`;

/** Ready, whatever it is: what may be sent at all. */
export const ready = (all: Shelf | null): Thing[] =>
  all
    ? [...all.things, ...all.questions].filter((one) => one.state === "ready")
    : [];

/** What a button may ask for: a thing, never a question's answer or how to pay. */
export const onButtons = (all: Shelf | null): Thing[] =>
  (all?.things ?? []).filter((one) => one.state === "ready" && !one.personOnly);

/** What is on a list's row beside its name: the file, the site, the words. */
export function about(thing: Thing): string {
  if (thing.file) return thing.file.filename;
  if (thing.link) return thing.link.replace(/^https?:\/\/(www\.)?/i, "");
  return thing.place?.address || thing.text || "On the map";
}

const pinned = (thing: Thing | null) =>
  typeof thing?.place?.latitude === "number";

/** More than three answers, or a small line under one: WhatsApp's list. */
export const asList = (choices: Choice[]) =>
  choices.length > MOST_BUTTONS || choices.some((one) => one.line);

/** The message as it will stand in their chat. */
export function written(
  words: string,
  thing: Thing | null,
  choices: Choice[],
): { kind: string; body: string; pin: boolean } {
  const said = words.trim();
  if (thing?.file) return { kind: thing.file.kind, body: said, pin: false };
  if (thing && pinned(thing) && !said && !choices.length)
    return { kind: "location", body: "", pin: true };
  const body = [said, thing?.fixed]
    .filter(Boolean)
    .join(thing?.text ? "\n\n" : "\n");
  return { kind: choices.length ? "interactive" : "text", body, pin: false };
}

/** Why it can't go like this, in plain words; null when it can. */
export function whyNot(
  words: string,
  thing: Thing | null,
  choices: Choice[],
  most = 4096,
): string | null {
  const { kind, body } = written(words, thing, choices);
  const list = asList(choices);
  if (list && thing?.file)
    return `A file can go with ${MOST_BUTTONS} buttons. Take one away.`;
  if (choices.length > MOST_ROWS)
    return `A list can have ${MOST_ROWS} answers. Take one away.`;
  const letters = list ? ROW_LETTERS : BUTTON_LETTERS;
  const long = choices.find((one) => one.title.length > letters);
  if (long)
    return `A button can have ${letters} letters: “${long.title}” is longer.`;
  if (choices.length && !body) return "Write a line to go with the buttons.";
  if (kind === "text" && !body) return "Write a message.";
  const limit = kind === "text" ? most : Math.min(BODY_LETTERS, most);
  if (body.length > limit)
    return `This is ${(body.length - limit).toLocaleString("en-IN")} letters too long.`;
  return null;
}
