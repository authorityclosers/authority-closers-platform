import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../notice-center", () => ({ notify: () => undefined }));

import {
  GOOGLE_FILES_CONNECT,
  type GoogleFiles,
} from "../leads/google-files-client";
import { GoogleFilesCard } from "./google-files-card";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Settings → Connected apps → Google Sheets and Drive (Lead OS, 27 Oct 2026).
let root: Root;
let host: HTMLDivElement;
let state: GoogleFiles;
let status = 200;
const sent: string[] = [];

const files = (over: Partial<GoogleFiles> = {}): GoogleFiles => ({
  configured: true,
  picker: true,
  connected: true,
  email: "owner@fictional.example",
  connected_by: "Priya Example",
  folder_url: "https://drive.google.com/drive/folders/fictional",
  copy: { on: false, url: null, sent: 0, last_sent_at: null, problem: null },
  ...over,
});

beforeEach(() => {
  sent.length = 0;
  status = 200;
  state = files();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    sent.push(`${method} ${url}`);
    if (status !== 200) return Response.json({ detail: "No." }, { status });
    if (url.endsWith("/google/sheet-copy"))
      state = files({
        copy:
          method === "POST"
            ? {
                on: true,
                url: "https://docs.google.com/spreadsheets/d/fictional",
                sent: 3,
                last_sent_at: null,
                problem: null,
              }
            : {
                on: false,
                url: null,
                sent: 3,
                last_sent_at: null,
                problem: null,
              },
      });
    if (url.endsWith("/google/files/disconnect"))
      state = files({
        connected: false,
        email: null,
        connected_by: null,
        copy: null,
      });
    return Response.json(state);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = async () =>
  act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  });

const show = async () => {
  await act(async () => root.render(<GoogleFilesCard />));
  await settle();
};

const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (item) => item.textContent === label,
  );

it("stays away where the server doesn't offer it", async () => {
  status = 404;
  await show();
  expect(host.innerHTML).toBe("");
});

it("connects through Google when it isn't connected, and adds a Sheet by its link when Google isn't set up", async () => {
  state = files({
    connected: false,
    email: null,
    connected_by: null,
    copy: null,
  });
  await show();
  expect(host.textContent).toContain("Not connected");
  const connect = host.querySelector<HTMLAnchorElement>("a[data-variant]");
  expect(connect?.textContent).toBe("Connect");
  expect(connect?.getAttribute("href")).toBe(GOOGLE_FILES_CONNECT);

  await act(async () => root.unmount());
  root = createRoot(host);
  state = files({ configured: false, connected: false, copy: null });
  await show();
  // What works today, as Leads offers it (ph1-23): one tap away (22 Dec 2026).
  expect(host.textContent).not.toContain("Coming soon");
  const sheet = host.querySelector<HTMLAnchorElement>("a[data-variant]");
  expect(sheet?.textContent).toBe("Add a Sheet");
  expect(sheet?.getAttribute("href")).toBe("/settings/sources");
});

it("keeps a copy in Google Sheets with one switch, and disconnects in two taps", async () => {
  await show();
  expect(host.textContent).toContain(
    "owner@fictional.example · connected by Priya Example",
  );
  const copy = host.querySelector<HTMLInputElement>('input[role="switch"]')!;
  expect(copy.checked).toBe(false);
  await act(async () => copy.click());
  await settle();
  expect(sent).toContain("POST /v1/lead-desk/google/sheet-copy");
  expect(
    host.querySelector<HTMLInputElement>('input[role="switch"]')!.checked,
  ).toBe(true);
  expect(host.textContent).toContain("3 leads added");
  expect(
    host.querySelector(
      'a[href="https://docs.google.com/spreadsheets/d/fictional"]',
    )?.textContent,
  ).toBe("Open the Sheet");

  await act(async () => button("Disconnect")!.click());
  expect(sent.some((line) => line.includes("disconnect"))).toBe(false);
  await act(async () => button("Disconnect Google")!.click());
  await settle();
  expect(sent).toContain("POST /v1/lead-desk/google/files/disconnect");
  expect(host.textContent).toContain("Not connected");
});

// IA-fix (11 Dec 2026): the card has the apps' card look and hover, so a click
// anywhere on its own area opens its main link; its switch and buttons stay
// theirs.
const follow = (link: HTMLAnchorElement, opened: string[]) =>
  link.addEventListener("click", (event) => {
    event.preventDefault();
    opened.push(link.getAttribute("href")!);
  });
const card = () => host.querySelector<HTMLElement>("article")!;

it("connects from anywhere on the card when it isn't connected", async () => {
  state = files({
    connected: false,
    email: null,
    connected_by: null,
    copy: null,
  });
  await show();
  const opened: string[] = [];
  follow(host.querySelector<HTMLAnchorElement>("a[data-variant]")!, opened);
  for (const part of [card().querySelector("h3")!, card().querySelector("p")!])
    await act(async () => (part as HTMLElement).click());
  expect(opened).toEqual([GOOGLE_FILES_CONNECT, GOOGLE_FILES_CONNECT]);
});

it("opens the Sheet, else the Drive folder, and leaves the switch and Disconnect theirs", async () => {
  await show();
  const opened: string[] = [];
  for (const link of host.querySelectorAll<HTMLAnchorElement>("a"))
    follow(link, opened);
  // Connected, no copy yet: the Drive folder.
  await act(async () => card().querySelector("h3")!.click());
  expect(opened).toEqual(["https://drive.google.com/drive/folders/fictional"]);
  // The switch's own row turns the copy on and opens nothing.
  opened.length = 0;
  const row = host.querySelector<HTMLInputElement>('input[role="switch"]')!
    .parentElement!.parentElement!;
  await act(async () => row.click());
  expect(opened).toEqual([]);
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[role="switch"]')!.click(),
  );
  await settle();
  expect(sent).toContain("POST /v1/lead-desk/google/sheet-copy");
  expect(opened).toEqual([]);
  // With the copy on: the Sheet.
  for (const link of host.querySelectorAll<HTMLAnchorElement>("a"))
    follow(link, opened);
  await act(async () => card().querySelector("h3")!.click());
  expect(opened).toEqual(["https://docs.google.com/spreadsheets/d/fictional"]);
  // Disconnect asks first, and while it asks the card opens nothing.
  opened.length = 0;
  await act(async () => button("Disconnect")!.click());
  expect(opened).toEqual([]);
  await act(async () => card().querySelector("h3")!.click());
  expect(opened).toEqual([]);
  await act(async () => button("Keep it")!.click());
  await act(async () => card().querySelector("h3")!.click());
  expect(opened).toHaveLength(1);
});

it("opens Lead sources from anywhere on the card when Google isn't set up", async () => {
  state = files({ configured: false, connected: false, copy: null });
  await show();
  expect(card().querySelector("[data-card-main]")?.getAttribute("href")).toBe(
    "/settings/sources",
  );
});

it("says why a copy stopped by itself, and offers to connect again", async () => {
  state = files({
    copy: {
      on: false,
      url: "https://docs.google.com/spreadsheets/d/fictional",
      sent: 3,
      last_sent_at: null,
      problem: "The person who connected Google left the team. Connect yours.",
    },
  });
  await show();
  expect(card().dataset.state).toBe("problem");
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    state.copy?.problem,
  );
  const links = [...host.querySelectorAll("a")].map((link) => link.textContent);
  expect(links).toEqual(["Connect"]);
});
