/** Ask before calling (permission.py on the server): the company's rule, one
 *  person's answers, and answers from a file. */

import {
  commandId,
  deskJson,
  deskRequest,
  type LeadDetail,
  type PermitState,
} from "./leads-client";

export type PermitChannel = "call" | "whatsapp";
export type PermissionRule = {
  on: boolean;
  /** Whom Start calling takes: all but a no or a stop, or a yes only. */
  calls: "open" | "only_yes";
  can_set: boolean;
  can_fill: boolean;
};
export type PermitFileRow = {
  row: number;
  name: string;
  fate: "new" | "same" | "stop" | "second" | "not_here" | "nothing" | "fault";
  call: PermitState | null;
  whatsapp: PermitState | null;
  note: string | null;
};
export type PermitFileRead = {
  saved: boolean;
  digest: string;
  rows: PermitFileRow[];
  counts: Partial<Record<PermitFileRow["fate"], number>>;
};

export const STATE_WORDS: Record<PermitState, string> = {
  not_asked: "Not asked",
  asked: "Asked",
  yes: "Yes",
  no: "No",
  stop: "Stop",
};
export const CALL_FILTER_WORDS = {
  ...STATE_WORDS,
  yes_not_called: "Yes, not called yet",
} as const;

export const readPermission = (signal?: AbortSignal) =>
  deskRequest<PermissionRule>("/permission", { signal });
export const savePermission = (
  next: Partial<Pick<PermissionRule, "on" | "calls">>,
) => deskRequest<PermissionRule>("/permission", deskJson("PUT", next));

export type PermitAnswer = {
  channel: PermitChannel;
  state: Exclude<PermitState, "not_asked">;
  how?: string | null;
  said_on?: string | null;
  call_at?: string | null;
};
export const notePermit = (leadId: string, answer: PermitAnswer, id: string) =>
  deskRequest<LeadDetail>(
    `/leads/${encodeURIComponent(leadId)}/permission`,
    deskJson("POST", { command_id: id, ...answer }),
  );

/** The file's answers: only read first, then the same bytes put in. */
export const sendPermitFile = (file: File, digest: string | null) => {
  const ask = new URLSearchParams({ file: file.name });
  if (digest) {
    ask.set("digest", digest);
    ask.set("command_id", commandId());
  }
  return deskRequest<PermitFileRead>(`/permission/file?${ask}`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: file,
  });
};
