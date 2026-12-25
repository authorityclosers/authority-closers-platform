/**
 * The open parts of a template's words, {{1}} or {{name}}, and their values.
 * In a file of its own: the chats of every page need this much, and none of
 * the writing rules (rules.ts, chats/template-parts.ts).
 */
import type { WaTemplate } from "../whatsapp-client";

export const BLANK = /\{\{\s*([A-Za-z0-9_]{1,60})\s*\}\}/g;

/** The parts in the order their values go: 1, 2, 3, or names as they stand. */
export function tokensIn(text: string): string[] {
  const found = [...new Set([...text.matchAll(BLANK)].map((hit) => hit[1]))];
  if (!found.every((token) => /^\d+$/.test(token))) return found;
  return Array.from({ length: Math.max(0, ...found.map(Number)) }, (_, index) =>
    String(index + 1),
  );
}

/** A template with its values in place. */
export function fill(text: string, values: string[]): string {
  const order = tokensIn(text);
  return text.replace(
    BLANK,
    (whole, token: string) => values[order.indexOf(token)] || whole,
  );
}

/**
 * The template with its open parts numbered as their values go: those of the
 * message first, then the title's. One made in WhatsApp Manager may have names
 * there instead, and its title counts from 1 again.
 */
export function numbered(template: WaTemplate): WaTemplate {
  const own = tokensIn(template.text);
  const count = (text: string, from: number) => {
    const tokens = tokensIn(text);
    return text.replace(
      BLANK,
      (_, token: string) => `{{${from + tokens.indexOf(token) + 1}}}`,
    );
  };
  return {
    ...template,
    text: count(template.text, 0),
    ...(template.title ? { title: count(template.title, own.length) } : {}),
  };
}
