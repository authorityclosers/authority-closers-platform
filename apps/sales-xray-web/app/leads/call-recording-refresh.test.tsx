import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { CallRecordingAttach } from "./call-recording-attach";
import { usePhoneEvidenceRefresh } from "./use-phone-evidence-refresh";
import type { LeadDetail } from "./leads-client";
import { readLead } from "./leads-client";
import { resetBackCloseForTests } from "../ui/back-close";

const mocks = vi.hoisted(() => ({
  phone: true,
  read: vi.fn(),
  upload: vi.fn(),
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    status: "ready",
    authenticated: true,
    context: {
      tenantId: "synthetic-tenant",
      personId: "synthetic-person",
      sessionId: "synthetic-session",
    },
  }),
}));
vi.mock("./native-phone", async (original) => ({
  ...(await original<typeof import("./native-phone")>()),
  inPhoneApp: () => mocks.phone,
}));
vi.mock("./leads-client", () => ({ readLead: mocks.read }));
vi.mock("./simulated-call", () => ({
  attemptId: async () => "synthetic-submission",
  readUploadPolicy: async () => ({
    title: "Terms",
    description: "Synthetic terms",
    maximum_file_bytes: 100,
  }),
  runRecordingUpload: mocks.upload,
}));
vi.mock("../notice-center", () => ({ notify: vi.fn() }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  resetBackCloseForTests();
  vi.restoreAllMocks();
});

it.each([true, false])(
  "refreshes the original call after attachment without losing an answer (phone=%s)",
  async (phone) => {
    mocks.phone = phone;
    resetBackCloseForTests();
    window.history.replaceState({}, "", "/leads");
    const before = {
      lead: { lead_id: "synthetic-lead" },
      can_edit: true,
      events: [{ kind: "call", event_id: "synthetic-call", recording: false }],
    } as unknown as LeadDetail;
    const after = {
      ...before,
      events: [
        {
          kind: "call",
          event_id: "synthetic-call",
          recording: true,
          submission_id: "synthetic-submission",
        },
      ],
    };
    mocks.read.mockReset().mockResolvedValue(before);
    mocks.upload.mockReset().mockImplementation(async () => {
      mocks.read.mockResolvedValue(after);
      return after;
    });
    const refresh = vi.fn();
    function Parent() {
      const [detail, setDetail] = useState(before);
      const [answer, setAnswer] = useState("Keep this unsaved answer");
      usePhoneEvidenceRefresh("synthetic-lead", (signal) => {
        refresh();
        void readLead("synthetic-lead", signal, true).then((next) => {
          if (!signal.aborted) setDetail(next);
        });
      });
      return (
        <>
          <input
            aria-label="Answer"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
          />
          {detail.events[0].submission_id ? (
            <a href={"/analysis/calls/" + detail.events[0].submission_id}>
              View report
            </a>
          ) : null}
          <CallRecordingAttach
            leadId="synthetic-lead"
            eventId="synthetic-call"
          />
        </>
      );
    }
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const signals: string[] = [];
    const observe = (event: Event) =>
      signals.push((event as CustomEvent).detail.event);
    window.addEventListener("sx-phone", observe);
    try {
      await act(async () => root!.render(<Parent />));
      await act(async () => host.querySelector("button")!.click());
      const input =
        document.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(input, "files", {
        value: [new File(["audio"], "synthetic.mp3")],
      });
      await act(async () =>
        input.dispatchEvent(new Event("change", { bubbles: true })),
      );
      await act(async () =>
        document
          .querySelector<HTMLInputElement>('input[type="checkbox"]')!
          .click(),
      );
      const send = [...document.querySelectorAll("button")].find(
        (b) => b.textContent === "Attach and analyse",
      )!;
      await act(async () => send.click());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
      expect(mocks.upload).toHaveBeenCalledOnce();
      expect(signals).toEqual(["recordings"]);
      expect(refresh).toHaveBeenCalledOnce();
      expect(host.querySelector("a")?.getAttribute("href")).toBe(
        "/analysis/calls/synthetic-submission",
      );
      expect(
        host.querySelector<HTMLInputElement>('input[aria-label="Answer"]')
          ?.value,
      ).toBe("Keep this unsaved answer");
      expect(mocks.read).toHaveBeenLastCalledWith(
        "synthetic-lead",
        expect.any(AbortSignal),
        true,
      );
    } finally {
      window.removeEventListener("sx-phone", observe);
    }
  },
);
