/**
 * The company's own buyers to practise with (/v1/sales-xray/practice-buyers):
 * made-up people an approver said yes to. Without one everything is as before.
 */
import { humanDetail } from "../chat-state";
import { PracticeError } from "./client";

const BASE = "/v1/sales-xray/practice-buyers";

/** What the approver writes of a buyer. */
export type BuyerWords = Readonly<{
  name: string;
  who: string;
  line: string;
  wants: string;
}>;
export type CompanyBuyer = Readonly<{
  id: string;
  name: string;
  who: string;
  line: string;
  /** What starts this buyer in the chat. */
  ask: string;
  /** The day of the training path it stands on; 0 for none. */
  day: number;
  /** Mine: done once a talk had no wrong must-know. */
  stands: "done" | "again" | null;
  /** For owners and admins only. */
  wants?: string;
  version?: number;
  by?: string;
  at?: string;
}>;
export type CompanyBuyers = Readonly<{
  on: boolean;
  buyers?: readonly CompanyBuyer[];
  approves?: boolean;
  /** Ours to begin with; nobody meets them before a yes. */
  starters?: readonly (BuyerWords & Readonly<{ id: string }>)[];
}>;

async function call(
  path = "",
  method = "GET",
  body?: unknown,
): Promise<CompanyBuyers> {
  const response = await fetch(`${BASE}${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    method,
    headers: {
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new PracticeError(0, "No internet just now. Try again.");
  });
  const found = (await response.json().catch(() => null)) as
    | (CompanyBuyers & { detail?: unknown })
    | null;
  if (!response.ok || found === null)
    throw new PracticeError(
      response.status,
      humanDetail(found?.detail) ?? "That didn’t work. Try again.",
    );
  return found;
}

export const readBuyers = () => call();
export const saveBuyer = (
  id: string | null,
  written: BuyerWords & Readonly<{ seen: number; day: number }>,
) =>
  call(
    id ? `/${encodeURIComponent(id)}` : "/new",
    id ? "PUT" : "POST",
    written,
  );
export const dropBuyer = (id: string) =>
  call(`/${encodeURIComponent(id)}/remove`, "POST");
