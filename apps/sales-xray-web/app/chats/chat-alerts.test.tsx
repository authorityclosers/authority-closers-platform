import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  path: "/home",
  push: vi.fn(),
  play: vi.fn(),
  notify: vi.fn(),
  line: null as ReactNode,
  sayHere: vi.fn(),
  answerChat: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => seen.path,
  useRouter: () => ({ push: seen.push }),
}));
vi.mock("next/dynamic", async () => {
  const { ChatLine } = await import("./chat-line");
  return { default: () => ChatLine };
});
vi.mock("../sounds/player", () => ({ playEvent: seen.play }));
vi.mock("../notice-center", () => ({
  notify: seen.notify,
  showTopLine: (line: ReactNode) => {
    seen.line = line;
  },
}));
vi.mock("../leads/ai-replies-client", () => ({
  sayHere: seen.sayHere,
  answerChat: seen.answerChat,
}));

import { LeadsError } from "../leads/leads-client";
import { ChatAlerts, LINE_STAYS_MS } from "./chat-alerts";
import { HERE_EVERY_MS, resetHere } from "./here";

const LEAD = "11111111-1111-4111-8111-111111111111";
const alert = {
  key: `${LEAD}:whatsapp`,
  leadId: LEAD,
  channel: "whatsapp",
  name: "Rahul Fictional",
  said: "Is parking covered?",
  note: "answer ready",
  mark: "one",
  messageId: "m1",
  ready: true,
  answer: "Yes, parking is covered.",
  canAi: false,
};

let root: Root;
let host: HTMLDivElement;
/** The page, with the line where the notice centre would draw it. */
const show = async () => {
  await act(async () =>
    root.render(
      <>
        <ChatAlerts live />
        {seen.line}
      </>,
    ),
  );
};
const turn = async (ms = 0) => {
  await act(async () => await vi.advanceTimersByTimeAsync(ms));
  await show();
};
const button = (feature: string) =>
  host.querySelector<HTMLButtonElement>(`[data-sx-feature="${feature}"]`);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  seen.path = "/home";
  seen.line = null;
  seen.sayHere.mockResolvedValue({ alerts: [alert] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetHere();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shows one line with one sound, changes in place, and rings again only when told", async () => {
  await show();
  await turn();
  expect(host.textContent).toContain("Rahul Fictional");
  expect(host.textContent).toContain("Yes, parking is covered.");
  expect(seen.play).toHaveBeenCalledExactlyOnceWith("sx.new_message");
  seen.sayHere.mockResolvedValue({
    alerts: [{ ...alert, said: "And a gym?", answer: null, note: "" }],
  });
  await turn(HERE_EVERY_MS - 1000);
  await turn(1000);
  expect(seen.play).toHaveBeenCalledOnce();
  seen.sayHere.mockResolvedValue({ alerts: [{ ...alert, mark: "two" }] });
  await turn(HERE_EVERY_MS);
  expect(seen.play).toHaveBeenCalledTimes(2);
});

it("sends the answer it shows, once, for the message it was shown for", async () => {
  seen.answerChat.mockResolvedValue({});
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ threads: [] }))),
  );
  await show();
  await turn();
  await act(async () => {
    button("chats_line_act")!.click();
    button("chats_line_act")!.click();
  });
  expect(seen.answerChat).toHaveBeenCalledExactlyOnceWith(
    LEAD,
    "whatsapp",
    "send_ready",
    "m1",
    "Yes, parking is covered.",
  );
  await turn();
  expect(host.textContent).toBe("");
});

it("opens the chat when the tap came too late, and when the answer is long", async () => {
  seen.answerChat.mockRejectedValue(
    new LeadsError("They wrote again. Read it first.", 409),
  );
  await show();
  await turn();
  await act(async () => button("chats_line_act")!.click());
  expect(seen.notify).toHaveBeenCalledWith(
    expect.objectContaining({ title: "They wrote again. Read it first." }),
  );
  expect(seen.push).toHaveBeenCalledWith(`/chats#chat=whatsapp:${LEAD}`);
  seen.sayHere.mockResolvedValue({
    alerts: [{ ...alert, mark: "long", answer: "Long. ".repeat(40) }],
  });
  await turn(HERE_EVERY_MS);
  // Nobody sends what they can't read whole here.
  expect(button("chats_line_act")).toBeNull();
  expect(host.textContent).toContain("answer ready");
});

it("leaves by itself, and stays away over the list of chats", async () => {
  await show();
  await turn();
  await turn(LINE_STAYS_MS);
  await turn();
  expect(host.textContent).toBe("");
  seen.path = "/chats";
  seen.sayHere.mockResolvedValue({ alerts: [{ ...alert, mark: "three" }] });
  await turn(HERE_EVERY_MS);
  expect(host.textContent).toBe("");
  expect(seen.play).toHaveBeenCalledTimes(2);
});
