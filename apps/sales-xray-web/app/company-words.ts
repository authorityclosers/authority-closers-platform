/**
 * The company app says one thing one way: a call nobody answered is "No
 * answer" on the button, on the lead, in the lists and on Home. The server
 * names the stage "Not connected" and the reason "Did not pick"; a company's own name for it
 * stays as it is.
 */
import { isCompanyApp } from "./in-app";

const SERVER = /^(?:not connected|did not pick)$/i;
const LABEL = /(?:^|_)label$|^stage$/;

/** One label as this app says it. */
export const companyWord = <T extends string | null | undefined>(
  label: T,
): T =>
  label && isCompanyApp() && SERVER.test(label) ? ("No answer" as T) : label;

/** Every label in an answer of the server, as this app says it. */
export function companyWords<T>(answer: T): T {
  return isCompanyApp() ? (walk(answer) as T) : answer;
}

function walk(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(walk);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      typeof item === "string" && LABEL.test(key)
        ? companyWord(item)
        : walk(item),
    ]),
  );
}
