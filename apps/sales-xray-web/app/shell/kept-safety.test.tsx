/** What this device keeps is one person's, in one company, in one role, by one
 *  build; it ends with them, and it never breaks a page. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { identityOf } from "../calls-cache";
import {
  cachedLeadData,
  readFirstLeads,
  rememberLeadData,
} from "../leads/list-cache";
import { LEADS_CACHE_SLOT } from "../leads/list-cache-slot";
import { readLeads, type LeadPage } from "../leads/leads-client";
import { announceWorkspaceChange } from "../workspace-change";
import { forgetDevice, forgetPerson } from "./forget-device";
import {
  keepAnswer,
  keepData,
  keepExact,
  keepNewest,
  keepVisit,
  KEPT_FOR_MS,
  KEPT_LARGEST,
  KEPT_LONG_FOR_MS,
  KEPT_ROOM,
  keptNow,
  readKept,
  refusedKept,
  setKeptStoreForTests,
  warmKept,
  type KeptStore,
} from "./kept-data";

vi.mock("../leads/leads-client", () => ({ readLeads: vi.fn() }));

type Entry = Awaited<ReturnType<KeptStore["all"]>>[number];
const at = {
  personId: "asha",
  sessionId: "s1",
  tenantId: "demo-homes",
} as const;
const OWNER = identityOf({ ...at, role: "owner" })!;
const SELLER = identityOf({ ...at, role: "member" })!;

let disk: Map<string, Entry>;
const device = (): KeptStore => ({
  all: async () => [...disk.values()],
  put: async (entry) => {
    disk.set(`${entry.owner} ${entry.name}`, entry);
  },
  drop: async (entries) => {
    for (const entry of entries) disk.delete(`${entry.owner} ${entry.name}`);
  },
  clear: async () => disk.clear(),
});
const restart = () => setKeptStoreForTests(device());
const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
};

beforeEach(() => {
  disk = new Map();
  localStorage.clear();
  restart();
});
afterEach(() => {
  setKeptStoreForTests(null);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("keeps what one role read from the same person in another role", async () => {
  expect(OWNER).not.toBe(SELLER);
  keepData(OWNER, "results:pipeline", { open: 40 });
  rememberLeadData(OWNER, "list:team", ["Ravi Sample"]);
  expect(keptNow(SELLER, "results:pipeline")).toBeNull();
  expect(cachedLeadData(SELLER, "list:team")).toBeNull();
  restart();
  expect(await readKept(SELLER, "results:pipeline")).toBeNull();
  await settle();
  expect(disk.size).toBe(0);
});

it.each([
  ["a sign-out or a refusal", () => forgetPerson()],
  ["Refresh app data", () => forgetDevice()],
  ["another company or role", async () => announceWorkspaceChange("arrived")],
])("forgets the lists with everything else at %s", async (_, forget) => {
  keepAnswer(OWNER, "notes", { items: ["Call after six"] });
  rememberLeadData(OWNER, "list:team", ["Ravi Sample"]);
  await forget();
  await settle();
  expect(keptNow(OWNER, "notes")).toBeNull();
  expect(cachedLeadData(OWNER, "list:team")).toBeNull();
  expect(localStorage.getItem(LEADS_CACHE_SLOT)).toBeNull();
  expect(disk.size).toBe(0);
});

it("keeps nothing that arrives after a sign-out, until somebody is here again", async () => {
  let answer: (page: LeadPage) => void = () => {};
  vi.mocked(readLeads).mockReturnValue(
    new Promise((resolve) => (answer = resolve)),
  );
  const late = readFirstLeads(OWNER, { scope: "team" });
  await forgetPerson();
  keepData(OWNER, "home:desk", { open: 3 });
  answer({ leads: [], total: 9, next_offset: null } as unknown as LeadPage);
  await late;
  await settle();
  expect(disk.size).toBe(0);
  expect(localStorage.getItem(LEADS_CACHE_SLOT)).toBeNull();
  await warmKept(OWNER);
  keepData(OWNER, "home:desk", { open: 4 });
  expect(keptNow(OWNER, "home:desk")).toEqual({ open: 4 });
});

it("lets totals and settings stand three days, people one", async () => {
  const now = Date.now();
  const twoDays = now - 2 * KEPT_FOR_MS;
  for (const name of ["results:pipeline", "growth:months", "chats:list"])
    keepData(OWNER, name, { from: name }, twoDays);
  expect(keptNow(OWNER, "chats:list")).toBeNull();
  expect(keptNow(OWNER, "growth:months")).not.toBeNull();
  restart();
  expect(await readKept(OWNER, "results:pipeline")).not.toBeNull();
  expect(disk.size).toBe(2);
  keepData(OWNER, "results:sla", {}, now - KEPT_LONG_FOR_MS);
  expect(keptNow(OWNER, "results:sla")).toBeNull();
});

it("drops what another build wrote", async () => {
  keepData(OWNER, "notes", { items: [] });
  for (const entry of disk.values()) entry.release = "older";
  restart();
  expect(await readKept(OWNER, "notes")).toBeNull();
  await settle();
  expect(disk.size).toBe(0);
  rememberLeadData(OWNER, "list:team", ["Ravi Sample"]);
  localStorage.setItem(
    LEADS_CACHE_SLOT,
    localStorage.getItem(LEADS_CACHE_SLOT)!.replace("local", "older"),
  );
  await forgetDeviceMemoryOnly();
  expect(cachedLeadData(OWNER, "list:team")).toBeNull();
});

/** The next start: this page's memory gone, the stored lists as they are. */
async function forgetDeviceMemoryOnly() {
  const stored = localStorage.getItem(LEADS_CACHE_SLOT);
  await forgetDevice();
  if (stored !== null) localStorage.setItem(LEADS_CACHE_SLOT, stored);
}

it("opens as if nothing were kept when the store is damaged", async () => {
  keepData(OWNER, "notes", { items: [] });
  const damaged = [null, "rows", 7, { owner: OWNER }, { name: "home" }];
  setKeptStoreForTests({
    ...device(),
    all: async () => [...damaged, ...disk.values()] as unknown as Entry[],
  });
  await warmKept(OWNER);
  // The whole ones still count.
  expect(keptNow(OWNER, "notes")).toEqual({ items: [] });
  setKeptStoreForTests({
    ...device(),
    all: async () => "not a list" as unknown as Entry[],
  });
  await warmKept(OWNER);
  expect(keptNow(OWNER, "notes")).toBeNull();
  for (const text of ["[]", "{", '{"release":"local","identity":3}', "null"]) {
    localStorage.setItem(LEADS_CACHE_SLOT, text);
    expect(cachedLeadData(OWNER, "list:team")).toBeNull();
  }
});

it("goes on in memory when the device is full or says no", async () => {
  const full = () => Promise.reject(new Error("QuotaExceededError"));
  setKeptStoreForTests({ all: full, put: full, drop: full, clear: full });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  await warmKept(OWNER);
  keepAnswer(OWNER, "notes", { items: ["Call after six"] });
  rememberLeadData(OWNER, "list:team", ["Ravi Sample"]);
  expect(keptNow(OWNER, "notes")).toEqual({ items: ["Call after six"] });
  expect(cachedLeadData(OWNER, "list:team")).toEqual(["Ravi Sample"]);
  await expect(forgetPerson()).resolves.toBeUndefined();
});

it("keeps a very long answer for this visit only, and lets the older copy go", async () => {
  keepData(OWNER, "notes", "short");
  expect(disk.size).toBe(1);
  keepData(OWNER, "notes", "x".repeat(KEPT_LARGEST));
  await settle();
  expect(keptNow(OWNER, "notes")).toHaveLength(KEPT_LARGEST);
  expect(disk.size).toBe(0);
});

it("lets the oldest go first once there is no room", () => {
  const part = "x".repeat(KEPT_LARGEST - 2);
  const many = Math.floor(KEPT_ROOM / KEPT_LARGEST) + 2;
  for (let n = 0; n < many; n += 1) keepData(OWNER, `chat:${n}`, part);
  expect(keptNow(OWNER, "chat:0")).toBeNull();
  expect(keptNow(OWNER, "chat:1")).toBeNull();
  expect(keptNow(OWNER, "chat:2")).not.toBeNull();
  expect(keptNow(OWNER, `chat:${many - 1}`)).not.toBeNull();
  expect(disk.size).toBe(many - 2);
});

it("keeps only the newest of a kind", () => {
  for (let n = 0; n < 12; n += 1) keepData(OWNER, `chat:${n}`, n);
  keepData(OWNER, "notes", {});
  keepNewest(OWNER, "chat:", 10);
  expect(keptNow(OWNER, "chat:1")).toBeNull();
  expect(keptNow(OWNER, "chat:2")).toBe(2);
  expect(keptNow(OWNER, "notes")).toEqual({});
});

it("keeps no whole phone number on the device, in a list or an answer", async () => {
  const lead = { name: "Ravi Sample", phone: "+91 90000 00000" };
  keepAnswer(OWNER, "notes", { items: [lead] });
  rememberLeadData(OWNER, "list:team", [lead]);
  // This visit still has it, as the company shows it.
  expect(cachedLeadData(OWNER, "list:team")).toEqual([lead]);
  expect(JSON.stringify([...disk.values()])).not.toContain("90000 00000");
  expect(localStorage.getItem(LEADS_CACHE_SLOT)).not.toContain("90000 00000");
  // One changed for the device is not a copy: such an answer stays here only.
  keepExact(OWNER, "report:1", { said: "Call 90000 00000" });
  keepExact(OWNER, "report:2", { said: "Call me" });
  keepVisit(OWNER, "lead:1", lead);
  await settle();
  expect([...disk.values()].map((entry) => entry.name)).toEqual([
    "notes",
    "report:2",
  ]);
  expect(keptNow(OWNER, "report:1")).toEqual({ said: "Call 90000 00000" });
});

it("lets one answer go when it is no longer theirs or gone, not on a bad line", () => {
  keepData(OWNER, "notes", {});
  for (const status of [0, 401, 429, 500])
    expect(refusedKept(OWNER, "notes", { status })).toBe(false);
  expect(keptNow(OWNER, "notes")).toEqual({});
  expect(refusedKept(OWNER, "notes", { status: 403 })).toBe(true);
  expect(keptNow(OWNER, "notes")).toBeNull();
  keepData(OWNER, "notes", {});
  expect(refusedKept(OWNER, "notes", { status: 404 })).toBe(true);
  expect(disk.size).toBe(0);
});
