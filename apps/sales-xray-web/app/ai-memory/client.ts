/**
 * What the AI knows (/v1/lead-desk): about one lead, from what they wrote, and
 * what it may use beside what it was taught. Every write answers with the
 * whole, so a screen never guesses what stands now.
 */
import type { AiChannel } from "../leads/ai-replies-client";
import { waCall } from "../leads/whatsapp-client";

export type KnownFact = Readonly<{
  id: string;
  label: string;
  value: string;
  /** Their own words in the chat; empty where a person typed the value. */
  words: string;
  channel: AiChannel;
  at: string;
  due: string | null;
  /** Who put it right. */
  by: string | null;
  /** What stood here and nobody cleared up. */
  before: string | null;
}>;
export type LeadMemory = Readonly<{
  /** The company lets the AI remember what customers say. */
  on: boolean;
  facts: readonly KnownFact[];
  writes: string | null;
  sent: readonly Readonly<{ name: string; at: string }>[];
  calls: readonly Readonly<{ label: string; value: string; at: string }>[];
}>;

export type SourceId = "chats" | "brain" | "calls";
export type FounderAnswer = Readonly<{
  id: string;
  question: string;
  /** What the AI would say of it; empty where only prices stand in it. */
  words: string;
  told: boolean;
  /** The kind customers usually ask about: it stands first, switched off. */
  fits: boolean;
}>;
export type Knows = Readonly<{
  chats: boolean;
  brain: boolean;
  calls: boolean;
  hasBrain: boolean;
  /** What calls said: a row only where the server offers it. */
  hasCalls: boolean;
  answers: readonly FounderAnswer[];
  canChange: boolean;
}>;

const send = <T>(path: string, method: string, body: unknown) =>
  waCall<T>(path, { method, body: JSON.stringify(body) });
const of = (leadId: string) => `/leads/${encodeURIComponent(leadId)}/ai-memory`;
const line = (leadId: string, fact: KnownFact) =>
  `${of(leadId)}/${encodeURIComponent(fact.id)}`;

export const readMemory = (leadId: string, signal?: AbortSignal) =>
  waCall<LeadMemory>(of(leadId), { signal });
export const correctFact = (leadId: string, fact: KnownFact, value: string) =>
  send<LeadMemory>(line(leadId, fact), "PUT", { value, seen: fact.value });
export const forgetFact = (leadId: string, fact: KnownFact) =>
  send<LeadMemory>(`${line(leadId, fact)}/forget`, "POST", {
    seen: fact.value,
  });

const KNOWS = "/ai-replies/knows";
export const readKnows = (signal?: AbortSignal) =>
  waCall<Knows>(KNOWS, { signal });
export const switchSource = (source: SourceId, on: boolean) =>
  send<Knows>(KNOWS, "PUT", { source, on });
export const tellAnswer = (answer: FounderAnswer, told: boolean) =>
  send<Knows>(`${KNOWS}/answers/${encodeURIComponent(answer.id)}`, "PUT", {
    told,
    ...(told ? { seen: answer.words } : {}),
  });
