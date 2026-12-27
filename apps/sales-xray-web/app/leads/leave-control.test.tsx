import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LeaveControl, MyLeave } from "./leave-control";
import {
  availabilityWords,
  readMyAvailability,
  saveAvailability,
  type Availability,
} from "./leave-client";

vi.mock("./leave-client", async (original) => ({
  ...(await original<typeof import("./leave-client")>()),
  readMyAvailability: vi.fn(),
  saveAvailability: vi.fn(),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const available: Availability = {
  person_id: "00000000-0000-4000-8000-000000000002",
  name: "Asha Fictional",
  revision: 0,
  status: "available",
  state: "available",
  starts_on: null,
  ends_on: null,
  reason: null,
  assigned_leads: 12,
  today: "2026-12-04",
};
let host: HTMLDivElement;
let root: Root;
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (value) => value.textContent?.trim() === name,
  )!;
const input = (label: string) =>
  [...document.querySelectorAll("label")]
    .find((value) => value.textContent?.startsWith(label))!
    .querySelector("input")!;
async function fill(label: string, value: string) {
  await act(async () => {
    const field = input(label);
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit() {
  await act(async () =>
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(saveAvailability).mockResolvedValue({
    ...available,
    revision: 1,
    state: "scheduled",
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.resetAllMocks();
});

it("books future or indefinite leave with dates, reason and the server revision", async () => {
  const changed = vi.fn();
  await act(async () =>
    root.render(<LeaveControl value={available} self onChanged={changed} />),
  );
  await act(async () => button("Schedule leave").click());
  expect(input("Leave start date").value).toBe("2026-12-04");
  expect(document.querySelector("dialog")?.textContent).toContain(
    "Leads already assigned stay with you.",
  );
  await fill("Leave start date", "2026-12-05");
  await fill("Leave reason", " Annual leave ");
  await submit();
  expect(saveAvailability).toHaveBeenCalledWith(
    available,
    {
      status: "on_leave",
      starts_on: "2026-12-05",
      ends_on: null,
      reason: "Annual leave",
    },
    expect.any(String),
  );
  expect(changed).toHaveBeenCalledWith(
    expect.objectContaining({ revision: 1 }),
  );
});

it("rejects reversed dates without sending a request", async () => {
  await act(async () =>
    root.render(<LeaveControl value={available} self onChanged={vi.fn()} />),
  );
  await act(async () => button("Schedule leave").click());
  await fill("Leave end date", "2026-12-03");
  await submit();
  expect(saveAvailability).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "End date must be on or after",
  );
});

it("keeps the editor's original revision when a background refresh finds another edit", async () => {
  const changed = vi.fn();
  await act(async () =>
    root.render(<LeaveControl value={available} self onChanged={changed} />),
  );
  await act(async () => button("Schedule leave").click());
  await fill("Leave reason", "Sick leave");
  await act(async () =>
    root.render(
      <LeaveControl
        value={{
          ...available,
          revision: 1,
          state: "scheduled",
          starts_on: "2026-12-10",
        }}
        self
        onChanged={changed}
      />,
    ),
  );
  vi.mocked(saveAvailability).mockRejectedValueOnce(
    new Error("Availability changed. Reload and try again."),
  );
  await submit();
  expect(saveAvailability).toHaveBeenCalledWith(
    available,
    expect.objectContaining({ reason: "Sick leave" }),
    expect.any(String),
  );
  expect(changed).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Availability changed",
  );
});

it.each(["scheduled", "on_leave"] as const)(
  "cancels or returns from %s without changing Taking new leads",
  async (state) => {
    const value = {
      ...available,
      revision: 3,
      status: "on_leave" as const,
      state,
      starts_on: "2026-12-04",
    };
    await act(async () =>
      root.render(<LeaveControl value={value} self onChanged={vi.fn()} />),
    );
    await act(async () => button("Manage leave").click());
    await act(async () =>
      button(
        state === "scheduled" ? "Cancel booked leave" : "I'm back (available)",
      ).click(),
    );
    expect(saveAvailability).toHaveBeenCalledWith(
      value,
      { status: "available" },
      expect.any(String),
    );
  },
);

it("preserves input and retries the same command after a dropped response", async () => {
  vi.mocked(saveAvailability).mockRejectedValueOnce(
    new Error("Sales XRay isn't answering. Try again."),
  );
  await act(async () =>
    root.render(<LeaveControl value={available} self onChanged={vi.fn()} />),
  );
  await act(async () => button("Schedule leave").click());
  await fill("Leave reason", "Sick leave");
  await submit();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Try again",
  );
  expect(input("Leave reason").value).toBe("Sick leave");
  await submit();
  expect(vi.mocked(saveAvailability).mock.calls[0][2]).toBe(
    vi.mocked(saveAvailability).mock.calls[1][2],
  );
});

it("labels team leave and links the assigned lead count, allowing managers to edit", async () => {
  const value = {
    ...available,
    state: "on_leave" as const,
    starts_on: "2026-12-04",
  };
  await act(async () =>
    root.render(
      <LeaveControl value={value} canEdit showLeads onChanged={vi.fn()} />,
    ),
  );
  expect(host.querySelector("[data-state]")?.textContent).toBe("On leave");
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    `/leads?who=team&side=inbound&stage=open&seller=${available.person_id}`,
  );
  await act(async () => button("Manage leave").click());
  expect(document.querySelector("dialog")?.textContent).toContain(
    "Leave for Asha Fictional",
  );
  expect(button("Mark available now")).toBeTruthy();
});

it("shows read failure and a working retry, then the on-leave banner", async () => {
  vi.mocked(readMyAvailability).mockRejectedValueOnce(new Error("offline"));
  vi.mocked(readMyAvailability).mockResolvedValue({
    ...available,
    state: "on_leave",
    reason: "Annual leave",
  });
  await act(async () => root.render(<MyLeave />));
  await act(async () => button("Try again").click());
  expect(host.textContent).toContain(
    "You are on leave. New leads go to your teammates.",
  );
  expect(host.textContent).toContain("Annual leave");
});

it("says your leave and its reason on one line of the Settings row", async () => {
  vi.mocked(readMyAvailability).mockResolvedValue({
    ...available,
    state: "scheduled",
    starts_on: "2026-12-05",
    ends_on: "2026-12-07",
    reason: "Family wedding",
  });
  await act(async () => root.render(<MyLeave row />));
  expect(host.textContent).toBe("LeaveFrom 5 Dec to 7 Dec · Family wedding");
});

it("keeps a teammate read-only and shows future dates without calling them away today", async () => {
  const value = {
    ...available,
    state: "scheduled" as const,
    starts_on: "2026-12-05",
    ends_on: "2026-12-07",
  };
  expect(availabilityWords(value)).toBe(
    "Leave from 2026-12-05 through 2026-12-07",
  );
  await act(async () =>
    root.render(<LeaveControl value={value} onChanged={vi.fn()} />),
  );
  expect(host.querySelector("[data-state]")?.textContent).toBe(
    "Leave from 5 Dec to 7 Dec",
  );
  expect(host.querySelector("button")).toBeNull();
  expect(host.textContent).not.toContain("On leave");
  await act(async () =>
    root.render(
      <LeaveControl
        value={{ ...value, can_edit: false }}
        self
        onChanged={vi.fn()}
      />,
    ),
  );
  expect(host.querySelector("button")).toBeNull();
});
