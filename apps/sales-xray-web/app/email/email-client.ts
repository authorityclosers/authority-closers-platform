export type Mailbox = {
  id: string;
  provider: string;
  address: string | null;
  status: string;
  synced_at: string | null;
};
export type EmailSettings = {
  manager: boolean;
  providers: { provider: "microsoft" | "google"; ready: boolean }[];
  bulk_ready: boolean;
  variables: string[];
  mailboxes: Mailbox[];
};
export type EmailMessage = {
  id: string;
  lead_id: string;
  direction: string;
  status: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  at: string;
  error_code: string | null;
};
export type History = {
  email: string | null;
  email_opt_in: boolean;
  messages: EmailMessage[];
  more: boolean;
};
export type Template = {
  id: string;
  version: number;
  name: string;
  subject: string;
  body: string;
  archived: boolean;
  at: string;
};
export type Campaign = {
  id: string;
  name: string;
  kind: string;
  status: string;
  counts: Record<string, number>;
};
export type Send = {
  command_id: string;
  mailbox_id: string;
  subject: string;
  body: string;
};

export class EmailError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** A price, day or promise in it differs from the approved answer. */
    readonly held = false,
  ) {
    super(message);
  }
}

export async function emailCall<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`/v1/lead-desk/email${path}`, {
    method,
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal,
    headers: {
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    let words = "Email could not be loaded. Try again.";
    try {
      const error = (await response.json()) as { detail?: unknown };
      if (typeof error.detail === "string") words = error.detail;
    } catch {
      /* Keep safe fallback. */
    }
    throw new EmailError(
      words,
      response.status,
      response.headers.get("x-message-held") === "1",
    );
  }
  return (await response.json()) as T;
}

export function textBody(value: string): string {
  return `<p>${value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>")}</p>`;
}
export function editorText(value: string): string {
  const doc = new DOMParser().parseFromString(
    value.replace(/<br\s*\/?\s*>/gi, "\n").replace(/<\/p>/gi, "\n"),
    "text/html",
  );
  return doc.body.textContent?.trim() ?? "";
}
export const statusWords: Record<string, string> = {
  queued: "Queued",
  dispatching: "Sending",
  accepted: "Accepted by the email provider; delivery is not confirmed",
  uncertain:
    "Delivery unconfirmed. Check your Sent folder before sending again.",
  failed: "The provider did not accept this email",
  cancelled: "Stopped",
  received: "Reply received",
  delivered: "Delivered",
  bounced: "Not delivered",
  replied: "Replied",
  held: "Waiting for a recovery review",
};

export function messageStatus(status: string): string {
  return statusWords[status] ?? "Status unavailable";
}

const campaignStatusWords: Record<string, string> = {
  running: "In progress",
  paused: "Paused",
  cancelled: "Stopped",
  complete: "Finished",
};
export function campaignStatus(status: string): string {
  return campaignStatusWords[status] ?? "Status unavailable";
}
