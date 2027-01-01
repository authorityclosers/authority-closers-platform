import { notify } from "../../notice-center";
import { MoneyError } from "./money-client";

export const sayFailed = (title: string, error: unknown) =>
  notify({
    id: "money-failed",
    tone: "error",
    title,
    message:
      error instanceof MoneyError ? error.message : "Try again in a moment.",
  });
