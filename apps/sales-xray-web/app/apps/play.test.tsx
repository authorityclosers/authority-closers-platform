import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("../notice-center", () => ({
  dismissNotice: vi.fn(),
  notify: (notice: unknown) => notices.list.push(notice),
}));

const { PLAY, PLAY_OPT_IN_URL, playWords } = await import("./play");
const { PlayMoveCard, PLAY_MOVE_SEEN } = await import("./play-move-card");
const { AppsView } = await import("./apps-view");
const { ANDROID_APP, PhoneAppDialog } = await import("../leads/phone-app");

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Listener = (event: { data: unknown }) => void;

function fakePhone(status: Record<string, unknown>) {
  const listeners: Listener[] = [];
  vi.stubGlobal("SXPhone", {
    addEventListener: (_: string, listener: Listener) =>
      listeners.push(listener),
    postMessage: (data: string) => {
      const message = JSON.parse(data) as { id: string };
      queueMicrotask(() =>
        listeners.forEach((listener) =>
          listener({
            data: JSON.stringify({ id: message.id, ok: true, result: status }),
          }),
        ),
      );
    },
  });
}

let root: Root;
let host: HTMLDivElement;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => await Promise.resolve());
};
const render = async (key: string) => {
  await act(async () => root.render(<PlayMoveCard key={key} />));
  await settle();
};

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  localStorage.clear();
  notices.list = [];
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("speaks to Play's testers until the store page is set, then to everyone", () => {
  expect(PLAY).toEqual(playWords(null));
  expect(PLAY.url).toBe(PLAY_OPT_IN_URL);
  expect(PLAY.get).toBe("Testers: install from Google Play");
  expect(PLAY).not.toHaveProperty("file");
  const store = playWords("https://play.google.com/store/apps/details?id=x");
  expect(store.url).toBe("https://play.google.com/store/apps/details?id=x");
  expect(store.get).toBe("Get it on Google Play");
  expect(store.cardTitle).toBe("Sales XRay is now on Google Play");
});

it("uses a single Google Play destination without a file fallback", async () => {
  await act(async () => root.render(<AppsView />));
  const first = host.querySelector("a[href^='https://']");
  expect(first?.getAttribute("href")).toBe(PLAY_OPT_IN_URL);
  expect(first?.textContent).toContain("Testers: install from Google Play");
  expect(
    host.querySelector('section[aria-label="Android"] details'),
  ).toBeNull();
  expect(host.querySelectorAll('section[aria-label="Android"] a')).toHaveLength(
    1,
  );
  expect(host.innerHTML).not.toMatch(
    /\.apk|github\.com|No Play invite\? Download the app/i,
  );
});

it("leads the Get the app dialog with Google Play too", () => {
  const html = renderToStaticMarkup(
    <PhoneAppDialog open onClose={() => undefined} />,
  );
  expect(html).toContain(`href="${PLAY_OPT_IN_URL}"`);
  expect(ANDROID_APP).toBe(PLAY_OPT_IN_URL);
  expect(html).not.toMatch(
    /\.apk|github\.com|No Play invite\? Download the app/i,
  );
});

it("tells existing direct users once in Settings and never repeats after a week", async () => {
  fakePhone({ platform: "android", store: "direct" });
  await render("first");
  expect(notices.list).toHaveLength(1);
  const card = notices.list[0] as {
    title: string;
    message: string;
    action: { label: string };
    dismissLabel: string;
    onDismiss: () => Promise<void>;
  };
  expect(card.title).toBe("Sales XRay is moving to Google Play");
  expect(card.message).toContain("use Google Play for your next install");
  expect(card.message).toContain(
    "Before you uninstall, open Reports and make sure every recording shows as sent.",
  );
  expect(card.message).toContain("No invite yet? Keep using this app");
  expect(card.action.label).toBe("Switch to Play");
  expect(card.dismissLabel).toBe("Got it");
  await card.onDismiss();
  expect(localStorage.getItem(PLAY_MOVE_SEEN)).not.toBeNull();

  await render("same-week");
  expect(notices.list).toHaveLength(1);

  localStorage.setItem(
    PLAY_MOVE_SEEN,
    new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
  );
  await render("a-week-later");
  expect(notices.list).toHaveLength(1);
});

it("counts an app that doesn't say its store as the download-link app", async () => {
  fakePhone({ platform: "android" });
  await render("old-build");
  expect(notices.list).toHaveLength(1);
});

it("says nothing in the Play app or in a browser", async () => {
  fakePhone({ platform: "android", store: "play" });
  await render("play");
  vi.unstubAllGlobals();
  await render("browser");
  expect(notices.list).toEqual([]);
});

const QUEUED = {
  id: "c-fictional-1",
  identity: "p-asha:t-homes",
  url: "/v1/lead-desk/leads/11111111-1111-4111-8111-111111111111/dispose",
  method: "POST",
  body: JSON.stringify({ command_id: "c-fictional-1", connected: true }),
  label: "A call result",
  lead: "11111111-1111-4111-8111-111111111111",
  at: Date.now() - 60_000,
  attempts: 1,
  nextAt: Date.now() + 60_000,
  state: "waiting",
  status: 0,
};

it("holds back Switch to Play while this phone has changes not sent yet", async () => {
  const { resetWrites, setWriteIdentity } = await import("../sync/write-queue");
  resetWrites();
  localStorage.setItem("sx-writes:v1", JSON.stringify([QUEUED]));
  setWriteIdentity("p-asha:t-homes");
  fakePhone({ platform: "android", store: "direct" });
  await render("unsent");
  const waiting = notices.list.at(-1) as {
    message: string;
    action: { label: string; run: () => void };
  };
  expect(waiting.message).toContain(
    "1 change not sent yet — open Sales XRay online first.",
  );
  expect(waiting.action.label).toBe("Send now");
  // Sent: the card offers the switch again.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 })),
  );
  await act(async () => waiting.action.run());
  await settle();
  const ready = notices.list.at(-1) as { action: { label: string } };
  expect(ready.action.label).toBe("Switch to Play");
  resetWrites();
});

it("says beside the uninstall step how many changes would be lost", async () => {
  const { resetWrites } = await import("../sync/write-queue");
  resetWrites();
  localStorage.setItem(
    "sx-writes:v1",
    JSON.stringify([QUEUED, { ...QUEUED, id: "c-2" }]),
  );
  await act(async () => root.render(<AppsView />));
  expect(host.textContent).toContain(
    "2 changes not sent yet — open Sales XRay online first.",
  );
  resetWrites();
});

it("remembers a displayed notice even when Settings closes without a tap", async () => {
  fakePhone({ platform: "android", store: "direct" });
  await render("first");
  expect(notices.list).toHaveLength(1);
  expect(localStorage.getItem(PLAY_MOVE_SEEN)).toBe("1");
  await render("reopen");
  expect(notices.list).toHaveLength(1);
});

it("keeps an iPhone out of the Android notice even when the store is missing", async () => {
  fakePhone({ platform: "ios" });
  await render("iphone");
  expect(notices.list).toEqual([]);
});
