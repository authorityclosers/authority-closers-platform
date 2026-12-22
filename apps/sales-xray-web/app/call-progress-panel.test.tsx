import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { panels } = vi.hoisted(() => ({ panels: { mounted: 0 } }));
vi.mock("./acquisition-processing-panel", () => ({
  AcquisitionProcessingPanel: function Panel({
    upload,
    fileName,
  }: {
    upload?: { fraction: number | null };
    fileName?: string;
  }) {
    useEffect(() => {
      panels.mounted += 1;
    }, []);
    return (
      <p data-panel={fileName}>
        {upload ? `sent ${upload.fraction ?? "unknown"}` : "analysing"}
      </p>
    );
  },
}));

import { CallProgressPanel } from "./call-progress-panel";
import {
  UploadSessionProvider,
  useUploadSession,
  type UploadSessionStore,
} from "./hooks/upload-session";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const intentId = "11111111-1111-4111-8111-111111111111";
let container: HTMLDivElement;
let root: Root;
let store: UploadSessionStore | null;
let drawn: number;

function Around({ sending }: { sending: boolean }) {
  const session = useUploadSession();
  useEffect(() => {
    store = session;
    drawn += 1;
  });
  return (
    <CallProgressPanel
      sending={sending}
      stageRows={[]}
      statusText=""
      fileName="call.wav"
    />
  );
}

const draw = (sending: boolean) =>
  act(async () =>
    root.render(
      <UploadSessionProvider>
        <Around sending={sending} />
      </UploadSessionProvider>,
    ),
  );

beforeEach(() => {
  panels.mounted = 0;
  store = null;
  drawn = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it("passes on how much of the file has gone without drawing the page around it again", async () => {
  await draw(true);
  expect(container.textContent).toBe("sent unknown");
  await act(async () => {
    void store!.run(
      {
        intentId,
        fileName: "call.wav",
        totalBytes: 10,
        reportLanguage: null,
        homeHref: "/",
        sourceSha256: null,
      },
      new File(["audio"], "call.wav"),
      () => new Promise<{ submissionId: string }>(() => {}),
    );
    store!.markSending(intentId);
  });
  const before = drawn;
  await act(async () => store!.markArrived(intentId, 0.25));
  expect(container.textContent).toBe("sent 0.25");
  await act(async () => store!.markArrived(intentId, 1));
  expect(container.textContent).toBe("sent 1");
  expect(drawn).toBe(before);
});

it("stays the same panel when sending turns into analysing", async () => {
  await draw(true);
  await draw(false);
  expect(container.textContent).toBe("analysing");
  expect(panels.mounted).toBe(1);
});
