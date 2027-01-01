/**
 * A long talk that is not in the brain yet: his words, how far they are cut,
 * and what he changed on each piece. It stays on this phone, for one person in
 * one workspace (leads/drafts.ts), until he keeps it or drops it.
 */
import { keepDraft, readDraft } from "../leads/drafts";
import { isPrivate, type BrainPart, type OpenBrain } from "./brain-parts";
import { firstWords, sortTalk, type TalkPiece } from "./brain-talk-sort";
import {
  MAX_ANSWER,
  MAX_QUESTION,
  type TalkAnswer,
} from "./founders-brain-client";

export type Piece = TalkPiece &
  Readonly<{ key: number; dropped?: boolean; onlyYou?: boolean }>;

export type HeldTalk = Readonly<{
  /** The same for as long as these words wait: sent twice, kept once. */
  id: string;
  lines: readonly string[];
  /** The first so many lines are in the pieces already. */
  cut: number;
  pieces: readonly Piece[];
  /** The part he was asked to talk about. */
  home: number | null;
}>;

export const newTalk = (home: number | null = null): HeldTalk => ({
  id: crypto.randomUUID(),
  lines: [],
  cut: 0,
  pieces: [],
  home,
});

const keyOf = (who: string) => `founders-brain:${who}:talk`;

export const saysSomething = (talk: HeldTalk) =>
  talk.pieces.some(({ dropped }) => !dropped) ||
  talk.lines.slice(talk.cut).some((line) => line.trim());

export function readTalk(who: string | null): HeldTalk {
  if (who)
    try {
      const talk = JSON.parse(readDraft(keyOf(who)) || "null") as HeldTalk;
      if (
        typeof talk?.id === "string" &&
        Array.isArray(talk.lines) &&
        Array.isArray(talk.pieces) &&
        Number.isInteger(talk.cut)
      )
        return talk;
    } catch {
      // Not one of ours: he begins afresh.
    }
  return newTalk();
}

export function holdTalk(who: string | null, talk: HeldTalk) {
  if (who)
    keepDraft(keyOf(who), saysSomething(talk) ? JSON.stringify(talk) : "");
}

/**
 * What was said since the last cut, in pieces beside those there already. He
 * came back to one of them: it goes under that answer, after his changes.
 */
export function cutTalk(talk: HeldTalk, brain: OpenBrain): HeldTalk {
  const pieces = [...talk.pieces];
  let key = Math.max(0, ...pieces.map((piece) => piece.key)) + 1;
  for (const piece of sortTalk(talk.lines.slice(talk.cut), brain, talk.home)) {
    const at = pieces.findIndex(
      (one) =>
        piece.asked &&
        one.asked === piece.asked &&
        !one.dropped &&
        one.text.length + piece.text.length + 2 <= MAX_ANSWER,
    );
    if (at < 0) pieces.push({ ...piece, key: key++ });
    else
      pieces[at] = {
        ...pieces[at],
        text: `${pieces[at].text}\n\n${piece.text}`,
      };
  }
  return { ...talk, cut: talk.lines.length, pieces };
}

/** Who will see a piece: his choice, else as that question's answer is now. */
export const isHidden = (piece: Piece, brain: OpenBrain) =>
  piece.onlyYou ?? (piece.asked ? isPrivate(brain, piece.asked) : false);

/** Where a piece goes when its question has an answer already: under it, or,
 *  read by others or too long together, beside it as one of its own. */
export function besideEarlier(
  piece: Piece,
  brain: OpenBrain,
): "under" | "beside" | null {
  const before = brain.questions.find(({ id }) => id === piece.asked)?.answer;
  if (!piece.asked || !before) return null;
  return isHidden(piece, brain) === isPrivate(brain, piece.asked) &&
    before.length + piece.text.trim().length + 2 <= MAX_ANSWER
    ? "under"
    : "beside";
}

/** Half an emoji, cut off by a length, is no letter: the server refuses it. */
const whole = (text: string) => text.replace(/\p{Surrogate}/gu, "");

/** The pieces as the server keeps them. */
export const answersOf = (
  talk: HeldTalk,
  parts: readonly BrainPart[],
  brain: OpenBrain,
): TalkAnswer[] =>
  talk.pieces
    .filter(({ dropped, text }) => !dropped && text.trim())
    .map((piece) => ({ ...piece, hidden: isHidden(piece, brain) }))
    .map(({ key, text, asked, question, part, hidden }) => ({
      key,
      text: whole(text.trim().slice(0, MAX_ANSWER)),
      question_id: asked,
      question: asked
        ? ""
        : whole((question.trim() || firstWords(text)).slice(0, MAX_QUESTION)),
      topic: asked ? "" : (parts[part]?.name ?? ""),
      owner_only: hidden,
    }));
