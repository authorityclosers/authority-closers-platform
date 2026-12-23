// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { telemetry } from "../telemetry";
import { Picker } from "./picker";
import { SHEET_PHONE_QUERY } from "./sheet";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The one picker (owner, 31 Oct 2026): rows with a colour dot, a name, a live
// count and a check; the row that clears the choice first; a listbox the
// keyboard drives.
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const OPTIONS = [
  { key: "new", label: "New Lead", tone: "var(--lx-closing)", count: 12 },
  {
    key: "open_leads",
    label: "Open Leads",
    tone: "var(--lx-teal)",
    count: 1234,
  },
  { key: "lost", label: "Closed / Lost", tone: "var(--lx-danger)" },
];

const button = () =>
  host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
const options = () => [
  ...host.querySelectorAll<HTMLElement>('[role="option"]'),
];
const press = (target: Element, key: string) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });

it("shows the choice, then a listbox with All first, live counts and a check on the chosen row", async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <Picker
        title="Pipeline stage"
        label="Pipeline stage:"
        value="open_leads"
        options={OPTIONS}
        all={{ label: "All stages", count: 1246 }}
        onChange={onChange}
      />,
    ),
  );
  expect(button().textContent).toBe("Pipeline stage:Open Leads");
  expect(button().getAttribute("aria-expanded")).toBe("false");
  expect(options()).toHaveLength(0);
  await act(async () => button().click());
  expect(button().getAttribute("aria-expanded")).toBe("true");
  const list = host.querySelector('[role="listbox"]')!;
  expect(list.getAttribute("aria-label")).toBe("Pipeline stage");
  expect(button().getAttribute("aria-controls")).toBe(list.id);
  expect(
    options().map((row) => [
      row.textContent,
      row.getAttribute("aria-selected"),
    ]),
  ).toEqual([
    ["All stages1,246", "false"],
    ["New Lead12", "false"],
    ["Open Leads1,234", "true"],
    ["Closed / Lost", "false"],
  ]);
  // Picking the choice already on changes nothing.
  await act(async () => options()[2].click());
  expect(onChange).not.toHaveBeenCalled();
  expect(options()).toHaveLength(0);
  await act(async () => button().click());
  await act(async () => options()[1].click());
  expect(onChange).toHaveBeenCalledWith("new");
  expect(options()).toHaveLength(0);
});

it("moves with the arrows, picks with Enter, and Escape closes without picking", async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <Picker
        title="Pipeline stage"
        value={null}
        options={OPTIONS}
        all={{ label: "All stages" }}
        onChange={onChange}
      />,
    ),
  );
  await press(button(), "ArrowDown");
  expect(options()).toHaveLength(4);
  const list = () => host.querySelector('[role="listbox"]')!;
  await press(list(), "ArrowDown");
  await press(list(), "ArrowDown");
  expect(document.activeElement?.textContent).toBe("Open Leads1,234");
  await press(list(), "End");
  expect(document.activeElement?.textContent).toBe("Closed / Lost");
  await press(list(), "Enter");
  expect(onChange).toHaveBeenCalledWith("lost");
  expect(document.activeElement).toBe(button());

  await act(async () => button().click());
  await press(list(), "Escape");
  expect(options()).toHaveLength(0);
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(button());
});

it("closes a popover on a click elsewhere", async () => {
  await act(async () =>
    root.render(
      <Picker
        title="Stage"
        value={null}
        options={OPTIONS}
        onChange={vi.fn()}
      />,
    ),
  );
  await act(async () => button().click());
  expect(options()).toHaveLength(3);
  await act(async () => {
    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
  });
  expect(options()).toHaveLength(0);
});

it("inside a sheet opens in place, and its rows can't be reached while closed", async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <Picker
        mode="inline"
        title="Lead source"
        label="Lead source"
        value={null}
        options={[
          { key: "meta", label: "Meta Ads" },
          { key: "google", label: "Google Ads" },
        ]}
        all={{ label: "Every source" }}
        onChange={onChange}
      />,
    ),
  );
  const drawer = () =>
    host.querySelector('[role="listbox"]')!.closest("[inert], [data-open]")!;
  expect(button().textContent).toBe("Lead sourceEvery source");
  expect(drawer().hasAttribute("inert")).toBe(true);
  // Rows without colours draw no dots.
  expect(
    host.querySelector('[role="listbox"]')!.hasAttribute("data-plain"),
  ).toBe(true);
  await act(async () => button().click());
  expect(drawer().hasAttribute("inert")).toBe(false);
  expect(drawer().hasAttribute("data-open")).toBe(true);
  await act(async () => options()[2].click());
  expect(onChange).toHaveBeenCalledWith("google");
  expect(drawer().hasAttribute("inert")).toBe(true);
});

it("stands in for a form's select: its name, a placeholder, a form value, and shut while disabled", async () => {
  const onChange = vi.fn();
  const ref = createRef<HTMLButtonElement | null>();
  const draw = (value: string | null, disabled = false) =>
    act(async () =>
      root.render(
        <form>
          <Picker
            id="country"
            title="Country or region"
            ariaLabel="Country or region"
            placeholder="Choose a country"
            name="country"
            value={value}
            options={[
              { key: "IN", label: "India (+91)" },
              { key: "GB", label: "United Kingdom (+44)" },
            ]}
            describedBy="country-help"
            invalid={!value}
            disabled={disabled}
            buttonRef={ref}
            onChange={onChange}
          />
        </form>,
      ),
    );
  const field = () => new FormData(host.querySelector("form")!).get("country");
  await draw(null);
  expect(button().textContent).toBe("Country or region Choose a country");
  expect(button().id).toBe("country");
  expect(ref.current).toBe(button());
  expect(button().getAttribute("aria-describedby")).toBe("country-help");
  expect(button().hasAttribute("data-invalid")).toBe(true);
  expect(field()).toBe("");
  // The placeholder is not a row.
  await act(async () => button().click());
  expect(options().map((row) => row.textContent)).toEqual([
    "India (+91)",
    "United Kingdom (+44)",
  ]);
  await act(async () => options()[1].click());
  expect(onChange).toHaveBeenCalledWith("GB");

  await draw("GB", true);
  expect(button().textContent).toBe("Country or region United Kingdom (+44)");
  expect(button().hasAttribute("data-invalid")).toBe(false);
  expect(field()).toBe("GB");
  expect(button().disabled).toBe(true);
  await act(async () => button().click());
  expect(options()).toHaveLength(0);
});

it("inside a label, a tap on a row stops there, so the label can't reopen the list", async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <label>
        <span>Theme</span>
        <Picker
          title="Theme"
          value="light"
          options={[
            { key: "light", label: "Light" },
            { key: "dark", label: "Dark" },
          ]}
          onChange={onChange}
        />
      </label>,
    ),
  );
  await act(async () => button().click());
  const tap = new MouseEvent("click", { bubbles: true, cancelable: true });
  await act(async () => {
    options()[1].dispatchEvent(tap);
  });
  expect(tap.defaultPrevented).toBe(true);
  expect(onChange).toHaveBeenCalledWith("dark");
  expect(options()).toHaveLength(0);
});

it("as a table cell's editor opens at once above the page, never as a sheet, and shuts when the page scrolls", async () => {
  const real = window.matchMedia;
  // A phone: still no sheet for a cell.
  window.matchMedia = ((query: string) => ({
    matches: query === SHEET_PHONE_QUERY,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  try {
    await act(async () =>
      root.render(
        <Picker
          mode="cell"
          defaultOpen
          title="Stage of Meera Fictional"
          value="new"
          options={OPTIONS}
          onChange={vi.fn()}
        />,
      ),
    );
    expect(host.querySelector("dialog")).toBeNull();
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(options()).toHaveLength(3);
    const floating = host.querySelector('[role="listbox"]')!.parentElement!;
    expect(floating.getAttribute("popover")).toBe("manual");
    // The list's own scroll keeps it; the page scrolling under it shuts it.
    await act(async () => {
      floating.dispatchEvent(new Event("scroll"));
    });
    expect(options()).toHaveLength(3);
    await act(async () => {
      window.dispatchEvent(new Event("scroll"));
    });
    expect(options()).toHaveLength(0);
  } finally {
    window.matchMedia = real;
  }
});

it("in float mode floats above a clipping card on a computer and is the sheet on a phone (issue 234)", async () => {
  const real = window.matchMedia;
  const phone = (on: boolean) => {
    window.matchMedia = ((query: string) => ({
      matches: on && query === SHEET_PHONE_QUERY,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
  };
  const show = () =>
    act(async () =>
      root.render(
        <Picker
          mode="float"
          defaultOpen
          title="Sound for New lead"
          value="new"
          options={OPTIONS}
          onChange={vi.fn()}
        />,
      ),
    );
  try {
    phone(false);
    await show();
    expect(host.querySelector("dialog")).toBeNull();
    const floating = host.querySelector('[role="listbox"]')!.parentElement!;
    expect(floating.getAttribute("popover")).toBe("manual");
    await act(async () => root.unmount());
    root = createRoot(host);
    phone(true);
    await show();
    expect(host.querySelector('[popover="manual"]')).toBeNull();
  } finally {
    window.matchMedia = real;
  }
});

it("tells a tap on the chosen row only to who asks for it", async () => {
  const onChange = vi.fn();
  const onAgain = vi.fn();
  const pickNew = async (again?: typeof onAgain) => {
    await act(async () =>
      root.render(
        <Picker
          title="Pipeline stage"
          value="new"
          options={OPTIONS}
          onChange={onChange}
          onAgain={again}
        />,
      ),
    );
    await act(async () => button().click());
    await act(async () => options()[0].click());
    expect(button().getAttribute("aria-expanded")).toBe("false");
  };
  await pickNew();
  expect(onAgain).not.toHaveBeenCalled();
  await pickNew(onAgain);
  expect(onAgain).toHaveBeenCalledExactlyOnceWith("new");
  expect(onChange).not.toHaveBeenCalled();
});

// Leads part 03: a row with nothing in it stays listed and tappable, muted.
it("marks a row with nothing in it, and still picks it", async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <Picker
        title="Pipeline stage"
        value={null}
        all={{ label: "All stages", count: 3 }}
        options={[
          { key: "new", label: "New lead", count: 3 },
          { key: "won", label: "Won", count: 0 },
        ]}
        onChange={onChange}
      />,
    ),
  );
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!
      .click(),
  );
  const rows = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(rows.map((row) => row.hasAttribute("data-empty"))).toEqual([
    false,
    false,
    true,
  ]);
  await act(async () => rows[2].click());
  expect(onChange).toHaveBeenCalledWith("won");
});

it("uses the same allowlisted, custom, and All values in the DOM and change events", async () => {
  const active = vi.spyOn(telemetry, "active").mockReturnValue(true);
  const track = vi.spyOn(telemetry, "track");
  try {
    await act(async () =>
      root.render(
        <Picker
          title="Choices"
          data-sx-feature="example_picker"
          sxKeys={["mine", "30"]}
          value="initial"
          options={[
            { key: "mine", label: "Mine" },
            { key: "30", label: "30 days" },
            { key: "Private.person@example.test", label: "Unlisted" },
          ]}
          all={{ label: "All" }}
          onChange={vi.fn()}
        />,
      ),
    );
    await act(async () => button().click());
    expect(options().map((row) => row.getAttribute("data-sx-value"))).toEqual([
      "all",
      "mine",
      "30",
      "custom",
    ]);
    await act(async () => options()[1].click());
    await act(async () => button().click());
    await act(async () => options()[3].click());
    await act(async () => button().click());
    await act(async () => options()[0].click());
    await act(async () => button().click());
    await act(async () => options()[2].click());
    expect(track.mock.calls).toEqual([
      [
        "sx.feature_used",
        {
          feature: "example_picker",
          screen: "home",
          kind: "change",
          value: "mine",
        },
      ],
      [
        "sx.feature_used",
        {
          feature: "example_picker",
          screen: "home",
          kind: "change",
          value: "custom",
        },
      ],
      [
        "sx.feature_used",
        {
          feature: "example_picker",
          screen: "home",
          kind: "change",
          value: "all",
        },
      ],
      [
        "sx.feature_used",
        {
          feature: "example_picker",
          screen: "home",
          kind: "change",
          value: "30",
        },
      ],
    ]);
  } finally {
    active.mockRestore();
    track.mockRestore();
  }
});
