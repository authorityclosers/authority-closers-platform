/** Message templates: writing, correcting, deleting and choosing them. */
import { waCall, type WaStatus } from "../whatsapp-client";
import { toTemplate, type Kind, type Part } from "./rules";

export type Draft = {
  text: string;
  parts: Part[];
  kind: Kind;
  language: string;
};

const written = ({ text, parts, kind }: Draft) => {
  const made = toTemplate(text, parts);
  return { category: kind, ...made };
};

/** Sent to Meta for approval; without a name the server makes one. */
export const createTemplate = (
  numberId: string,
  draft: Draft,
  name?: string,
): Promise<WaStatus> =>
  waCall<WaStatus>(`/whatsapp/numbers/${numberId}/templates`, {
    method: "POST",
    body: JSON.stringify({
      ...written(draft),
      language: draft.language,
      ...(name ? { name } : {}),
    }),
  });

/** New words under the same name; Meta checks them again. */
export const changeTemplate = (
  numberId: string,
  name: string,
  draft: Draft,
): Promise<WaStatus> =>
  waCall<WaStatus>(
    `/whatsapp/numbers/${numberId}/templates/${name}/${draft.language}`,
    { method: "PUT", body: JSON.stringify(written(draft)) },
  );

/** One language of it; the others stay. */
export const deleteTemplate = (
  numberId: string,
  name: string,
  language: string,
): Promise<WaStatus> =>
  waCall<WaStatus>(
    `/whatsapp/numbers/${numberId}/templates/${name}?language=${language}`,
    { method: "DELETE" },
  );

/** Everything as Meta has it now. */
export const checkTemplates = (numberId: string): Promise<WaStatus> =>
  waCall<WaStatus>(`/whatsapp/numbers/${numberId}/templates/sync`, {
    method: "POST",
  });

/** One of the workspace's WhatsApp files. */
export type WaMedia = {
  id: string;
  label: string;
  kind: string;
  filename: string;
};

export async function readMedia(signal?: AbortSignal): Promise<WaMedia[]> {
  const files = await waCall<WaMedia[]>("/whatsapp/media", { signal });
  return Array.isArray(files) ? files : [];
}

/** Keeps a new file with the workspace's WhatsApp files. */
export const addMedia = (file: File): Promise<WaMedia> =>
  waCall<WaMedia>(
    `/whatsapp/media?${new URLSearchParams({
      label: file.name.replace(/\.[^.]+$/, "").slice(0, 80) || "File",
      filename: file.name.slice(-200),
    })}`,
    {
      method: "POST",
      body: file,
      headers: { "content-type": file.type || "application/octet-stream" },
    },
  );
