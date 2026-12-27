import { notify } from "../notice-center";
import type { ConnectOutcome } from "./app-connect";

const WORDS: Record<string, { title: string; message: string }> = {
  cancelled: {
    title: "Meta wasn't connected",
    message: "The sign-in was closed. Nothing changed.",
  },
  nopages: {
    title: "No Facebook Page there",
    message: "Sign in with the account that runs the Page and allow access.",
  },
  failed: {
    title: "Meta didn't finish connecting",
    message: "Try once more.",
  },
};

/** What Meta's sign-in came back with, or why it never opened, when it didn't connect. */
export function sayMetaNotConnected({ result, message }: ConnectOutcome) {
  const words = WORDS[result] ?? WORDS.failed;
  notify({
    id: "meta-connect",
    tone: result === "cancelled" ? "info" : "error",
    title: words.title,
    message: message ?? words.message,
  });
}
