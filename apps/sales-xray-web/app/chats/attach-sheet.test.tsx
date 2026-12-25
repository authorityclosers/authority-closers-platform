import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const notify = vi.hoisted(() => vi.fn());
vi.mock("../notice-center", async (original) => ({
  ...(await original<typeof import("../notice-center")>()),
  notify,
}));

import { AttachSheet } from "./attach-sheet";
import { tooBig, type ChatDetail } from "./chats-client";

const LEAD = "11111111-1111-4111-8111-111111111111";
const MB = 1024 * 1024;
const SAVED = {
  id: "44444444-4444-4444-8444-444444444444",
  label: "Price list",
  kind: "document",
  filename: "prices.pdf",
  sizeBytes: 420000,
};

let root: Root;
let host: HTMLDivElement;
const onPick = vi.fn();
const onClose = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => Response.json([SAVED])),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function show(can?: ChatDetail["can"]) {
  await act(async () =>
    root.render(
      <AttachSheet
        open
        onClose={onClose}
        detail={
          {
            channel: "whatsapp",
            accountId: null,
            messages: [],
            windowOpen: true,
            optedIn: true,
            templates: [
              {
                name: "visit_reminder",
                language: "en",
                text: "Hi {{1}}",
                parts: 1,
                status: "APPROVED",
              },
            ],
            others: [],
            can,
          } as unknown as ChatDetail
        }
        to={{ channel: "whatsapp", leadId: LEAD, accountId: null }}
        onPick={onPick}
      />,
    ),
  );
  await act(async () => Promise.resolve());
}
const ways = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[data-sx-feature^="chats_attach"]',
    ),
  ].map(
    (node) =>
      node.dataset.sxValue ??
      node.dataset.sxFeature!.replace("chats_attach_", ""),
  );
const sized = (name: string, type: string, size: number) => {
  const file = new File(["fictional"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
};
async function choose(label: string, file: File) {
  const input = document.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`,
  )!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () =>
    input.dispatchEvent(new Event("change", { bubbles: true })),
  );
}

it.each([[undefined], [[]], [["replies", "reactions", "voice"] as const]])(
  "opens on the templates where the server takes no files (can: %s)",
  async (can) => {
    await show(can as ChatDetail["can"]);
    expect(ways()).toEqual([]);
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(document.querySelector("dialog")!.textContent).toContain(
      "Send a template",
    );
    expect(document.querySelector("dialog")!.textContent).toContain("Hi");
    expect(
      document.querySelector('dialog [aria-label="Customer\'s name"]'),
    ).not.toBeNull();
    // The team's files aren't even asked for.
    expect(fetch).not.toHaveBeenCalled();
  },
);

it("offers the phone's files, templates and the team's files where it does", async () => {
  await show(["files"]);
  expect(ways()).toEqual(["photos", "camera", "document", "template", "saved"]);
  await act(async () =>
    document.querySelector<HTMLElement>('[data-sx-value="saved"]')!.click(),
  );
  expect(onPick).toHaveBeenCalledWith({ saved: SAVED });
});

it("refuses a file over 16 MB before anything is uploaded, in plain words", async () => {
  await show(["files"]);
  vi.mocked(fetch).mockClear();
  await choose(
    "Choose a document",
    sized("plan.pdf", "application/pdf", 16 * MB + 1),
  );
  expect(onPick).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Too big to send",
      message: "This file is 16.1 MB. You can send files up to 16 MB here.",
    }),
  );
  const fits = sized("plan.pdf", "application/pdf", 16 * MB);
  await choose("Choose a document", fits);
  expect(onPick).toHaveBeenCalledWith({ file: fits });
});

it("holds pictures to WhatsApp's 5 MB and videos to 16", () => {
  expect(tooBig(sized("site.jpg", "image/jpeg", 5 * MB))).toBeNull();
  expect(tooBig(sized("site.jpg", "image/jpeg", 7.2 * MB))).toBe(
    "This picture is 7.2 MB. WhatsApp takes pictures up to 5 MB.",
  );
  expect(tooBig(sized("tour.mp4", "video/mp4", 12 * MB))).toBeNull();
  expect(tooBig(sized("tour.mp4", "video/mp4", 40 * MB))).toContain("16 MB");
});
