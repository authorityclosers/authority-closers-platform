import { Inbox } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { notify } from "../notice-center";
import { toastWithUndo } from "./page-actions";
import { CalmPage, EmptyState, PageHeader } from "./page-kit";
import { countChanges } from "./save-bar";

vi.mock("../notice-center", () => ({ notify: vi.fn() }));

test("an empty section keeps its action secondary to the view primary", () => {
  const markup = renderToStaticMarkup(
    <CalmPage>
      <PageHeader
        title="Calls"
        primary={{ label: "Upload calls", onClick: vi.fn() }}
      />
      <EmptyState
        icon={Inbox}
        title="No matching calls"
        action={{ label: "Clear filters", onClick: vi.fn() }}
      />
    </CalmPage>,
  );
  expect(markup.match(/data-primary=/g)).toHaveLength(1);
  expect(markup).toContain("Clear filters");
});

test("counts changed, added and removed form fields", () => {
  expect(
    countChanges(
      { title: "Before", enabled: true },
      { title: "After", enabled: true },
    ),
  ).toBe(1);
  expect(
    countChanges<Record<string, unknown>>({ retired: 1 }, { added: 2 }),
  ).toBe(2);
  expect(countChanges({ filters: [1, 2] }, { filters: [1, 2] })).toBe(0);
});

test("undo stays on the collapsed notice and runs once", async () => {
  const undo = vi.fn(async () => undefined);
  toastWithUndo({ id: "archive", title: "Call archived", undo });
  const notice = vi.mocked(notify).mock.calls.at(-1)?.[0];
  expect(notice).toMatchObject({
    title: "Call archived",
    pillAction: true,
    action: { label: "Undo" },
  });
  notice?.action?.run();
  notice?.action?.run();
  await Promise.resolve();
  expect(undo).toHaveBeenCalledTimes(1);
});
