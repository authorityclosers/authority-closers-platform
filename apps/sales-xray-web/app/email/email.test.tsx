// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EmailError } from "./email-client";
import { EmailSettingsPanel } from "./email-settings";
import { LeadEmail } from "./lead-email";

const api = vi.hoisted(() => ({
  call: vi.fn(),
  leads: vi.fn(),
  notify: vi.fn(),
  role: "owner",
}));
vi.mock("../notice-center", () => ({ notify: api.notify }));
vi.mock("./email-client", async (original) => ({
  ...(await original<object>()),
  emailCall: api.call,
}));
vi.mock("../leads/leads-client", () => ({
  readLeads: api.leads,
  LeadsError: class extends Error {},
}));
vi.mock("../leads/say/use-role-here", () => ({ useRoleHere: () => api.role }));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));
let host: HTMLDivElement;
let root: Root;
const settings = {
  manager: true,
  providers: [
    { provider: "microsoft", ready: false },
    { provider: "google", ready: false },
  ],
  bulk_ready: false,
  variables: ["firstName"],
  mailboxes: [],
};
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  api.call.mockReset();
  api.notify.mockReset();
  api.leads.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
async function render(element: React.ReactNode) {
  await act(async () => root.render(element));
}
async function click(words: string) {
  const button = [...host.querySelectorAll("button")].find(
    (item) => item.textContent === words,
  );
  expect(button).toBeTruthy();
  await act(async () => button!.click());
}

/** What a row says to a reader: its logo is only a picture. */
const says = (row: Element) => {
  const copy = row.cloneNode(true) as Element;
  copy
    .querySelectorAll('[aria-hidden="true"]')
    .forEach((item) => item.remove());
  return copy.textContent;
};

it("says what is being set up, with nothing to press or fill in for it", async () => {
  api.call.mockImplementation(async (path: string) =>
    path === "/settings" ? settings : [],
  );
  await render(<EmailSettingsPanel />);
  const rows = [...host.querySelectorAll("li")].map(says);
  expect(rows).toEqual([
    "OutlookBeing set up",
    "GmailBeing set up",
    "New template",
    "Bulk emailBeing set up",
  ]);
  // Only a new template can be opened: no mailbox to connect, nothing to send.
  expect(host.querySelectorAll("button")).toHaveLength(1);
  expect(host.querySelector("form")).toBeNull();
});

it("shows a mailbox's address and keeps what it can do one tap away", async () => {
  api.call.mockImplementation(async (path: string) =>
    path === "/settings"
      ? {
          ...settings,
          manager: false,
          providers: [
            { provider: "microsoft", ready: true },
            { provider: "google", ready: true },
          ],
          mailboxes: [
            {
              id: "mailbox",
              provider: "google",
              status: "connected",
              address: "sender@example.test",
              synced_at: null,
            },
          ],
        }
      : { added: 1 },
  );
  await render(<EmailSettingsPanel />);
  const row = [...host.querySelectorAll("li")][1];
  expect(says(row)).toBe("Gmailsender@example.testConnected");
  await act(async () => row.querySelector("button")!.click());
  await click("Check replies");
  expect(api.call).toHaveBeenCalledWith("/mailboxes/mailbox/sync", "POST");
  await click("Disconnect");
  expect(api.call).toHaveBeenCalledWith(
    "/mailboxes/mailbox/disconnect",
    "POST",
  );
  // The other one offers its one button on the row.
  expect(
    [...host.querySelectorAll("li")][0].querySelector("button")?.textContent,
  ).toBe("Connect");
});

it("says a page that didn't load, never that a mailbox is connected, and reads it again", async () => {
  api.call.mockRejectedValue(new Error("Sign in to this workspace."));
  await render(<EmailSettingsPanel />);
  expect(api.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      tone: "error",
      message: "Sign in to this workspace.",
    }),
  );
  expect(host.textContent).toContain("Email didn't load");
  expect(host.textContent).not.toContain("Connected");
  api.call.mockImplementation(async (path: string) =>
    path === "/settings" ? settings : [],
  );
  await act(async () => host.querySelector("button")!.click());
  expect(host.textContent).toContain("New template");
});

it("loads email only on request and labels accepted and uncertain sends accurately", async () => {
  api.call.mockImplementation(async (path: string) => {
    if (path === "/settings") return settings;
    if (path === "/templates") return [];
    return {
      email: "buyer@example.test",
      email_opt_in: false,
      more: false,
      messages: [
        {
          id: "one",
          subject: "First",
          direction: "outbound",
          status: "accepted",
          from: "sender@example.test",
          to: "buyer@example.test",
          text: "<script>display as text</script>",
          at: "2026-12-04T12:00:00Z",
        },
        {
          id: "two",
          subject: "Second",
          direction: "outbound",
          status: "uncertain",
          from: "sender@example.test",
          to: "buyer@example.test",
          text: "Hello",
          at: "2026-12-04T12:01:00Z",
        },
      ],
    };
  });
  await render(<LeadEmail leadId="fictional-lead" />);
  expect(api.call).not.toHaveBeenCalled();
  const details = host.querySelector("details")!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
  expect(host.textContent).toContain("delivery is not confirmed");
  expect(host.textContent).toContain("Check your Sent folder");
  expect(host.querySelector("script")).toBeNull();
  expect(host.textContent).not.toContain("Email sent successfully");
  await click("Refresh status");
  expect(
    api.call.mock.calls.filter((call) => call[0] === "/leads/fictional-lead")
      .length,
  ).toBeGreaterThan(1);
});

async function change(
  control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  const prototype =
    control instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : control instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      control,
      value,
    );
    control.dispatchEvent(
      new Event(control instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      }),
    );
  });
}

it("puts what each lead fills in where the person writes, by its plain name", async () => {
  api.call.mockImplementation(async (path: string) =>
    path === "/settings"
      ? { ...settings, variables: ["createdAt", "firstName", "newOne"] }
      : [],
  );
  await render(<EmailSettingsPanel />);
  await click("New template");
  const group = host.querySelector('[aria-label="Fill in for each lead"]')!;
  expect(
    [...group.querySelectorAll("button")].map((item) => item.textContent),
  ).toEqual(["First name", "Date added", "newOne"]);
  const field = host.querySelector("textarea")!;
  await change(field, "Hello , thank you");
  field.focus();
  field.setSelectionRange(6, 6);
  await click("First name");
  expect(field.value).toBe("Hello {{firstName}}, thank you");
});

it("reuses the exact template command after a lost save response", async () => {
  let attempts = 0;
  api.call.mockImplementation(async (path: string, method: string) => {
    if (method === "PUT") {
      if (++attempts === 1) throw new TypeError("Lost save response");
      return {};
    }
    return path === "/settings" ? settings : [];
  });
  await render(<EmailSettingsPanel />);
  await click("New template");
  const form = host.querySelectorAll("form")[0];
  const fields = form.querySelectorAll("input");
  await change(fields[0], "Welcome");
  await change(fields[1], "Hello");
  await change(form.querySelector("textarea")!, "Welcome buyer");
  await act(async () =>
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    ),
  );
  expect(form.querySelector("fieldset")?.disabled).toBe(true);
  expect(host.textContent).toContain("save result is unconfirmed");
  await act(async () =>
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    ),
  );
  const writes = api.call.mock.calls.filter((call) => call[1] === "PUT");
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});

it("reuses the same frozen welcome campaign after an interrupted response", async () => {
  let attempts = 0;
  const template = {
    id: "template",
    version: 1,
    name: "Welcome",
    subject: "Hello",
    body: "<p>Welcome</p>",
    archived: false,
  };
  api.call.mockImplementation(async (path: string, method: string) => {
    if (method === "POST") {
      if (++attempts === 1) throw new TypeError("Lost campaign response");
      return {};
    }
    if (path === "/settings")
      return {
        ...settings,
        bulk_ready: true,
        mailboxes: [
          {
            id: "mailbox",
            status: "connected",
            address: "sender@example.test",
          },
        ],
      };
    return path === "/templates" ? [template] : [];
  });
  await render(<EmailSettingsPanel />);
  await click("New bulk email");
  const form = host.querySelectorAll("form")[0];
  await change(form.querySelector("input")!, "New leads");
  await change(form.querySelectorAll("select")[0], "welcome");
  await change(form.querySelectorAll("select")[1], "template");
  await act(async () =>
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    ),
  );
  expect(form.querySelector("fieldset")?.disabled).toBe(true);
  expect(host.textContent).toContain("campaign result is unconfirmed");
  await act(async () =>
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    ),
  );
  const writes = api.call.mock.calls.filter((call) => call[1] === "POST");
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});

it("uses plain outcome labels in campaign summaries and recipient logs", async () => {
  api.call.mockImplementation(async (path: string) => {
    if (path === "/settings") return settings;
    if (path === "/campaigns")
      return [
        {
          id: "fictional",
          name: "Welcome",
          status: "running",
          counts: { dispatching: 1, uncertain: 2, held: 1, cancelled: 1 },
        },
      ];
    if (path.includes("/messages"))
      return {
        more: false,
        messages: [
          { id: "message", to: "buyer@example.test", status: "uncertain" },
        ],
      };
    return [];
  });
  await render(<EmailSettingsPanel />);
  await click("WelcomeIn progress");
  await click("Who got it");
  expect(host.textContent).toContain("Sending: 1");
  expect(host.textContent).toContain("Stopped: 1");
  expect(host.textContent).toContain("Delivery unconfirmed");
  expect(host.textContent).toContain("Waiting for a recovery review");
  expect(host.textContent).not.toMatch(/dispatching|uncertain|running/);
});

it("shows lead load failures through the corner notification pattern", async () => {
  api.call.mockRejectedValue(new Error("Email could not be loaded."));
  await render(<LeadEmail leadId="fictional-lead" />);
  const details = host.querySelector("details")!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
  expect(api.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      tone: "error",
      message: "Email could not be loaded.",
    }),
  );
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).not.toContain("Email could not be loaded.");
});

it.each(["owner", "member"])(
  "lets only the owner send a held email as it is (%s)",
  async (role) => {
    api.role = role;
    api.call.mockImplementation(async (path: string) => {
      if (path === "/settings")
        return {
          ...settings,
          providers: [{ provider: "google", ready: true }],
          mailboxes: [
            {
              id: "mailbox",
              provider: "google",
              status: "connected",
              address: "sender@example.test",
            },
          ],
        };
      if (path === "/templates") return [];
      if (path.endsWith("/send"))
        throw new EmailError("You wrote “₹175”. Approved: ₹199.", 409, true);
      if (path.endsWith("asItIs=true")) return { status: "queued" };
      return { email: "buyer@example.test", more: false, messages: [] };
    });
    await render(<LeadEmail leadId="fictional-lead" />);
    const details = host.querySelector("details")!;
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
    });
    const form = host.querySelector("form")!;
    await change(form.querySelector("input")!, "Your lamp");
    await change(form.querySelector("textarea")!, "One lamp is ₹175.");
    expect(host.textContent).not.toContain("Send as it is");
    await act(async () =>
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      ),
    );
    if (role !== "owner") {
      expect(host.textContent).not.toContain("Send as it is");
      return;
    }
    // Other words are read anew.
    await change(form.querySelector("textarea")!, "One lamp is ₹170.");
    expect(host.textContent).not.toContain("Send as it is");
    await change(form.querySelector("textarea")!, "One lamp is ₹175.");
    await click("Send as it is");
    const sends = api.call.mock.calls.filter(([path]) =>
      String(path).includes("/send"),
    );
    expect(sends.map(([path]) => path)).toEqual([
      "/leads/fictional-lead/send",
      "/leads/fictional-lead/send?asItIs=true",
    ]);
    expect(sends[1][2]).toMatchObject({
      subject: "Your lamp",
      body: "<p>One lamp is ₹175.</p>",
    });
    expect(host.textContent).not.toContain("Send as it is");
  },
);
