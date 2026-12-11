import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import type { Page } from "./data";
import { planFrom, RoutePlan } from "./plan";

const page: Page = {
  page_id: "12345",
  name: "Example Homes",
  active: false,
  form_count: 12,
  forms_sending: 0,
  forms: "all",
  picked_by: null,
  picked_at: null,
  last_lead_at: null,
  leads_7: 0,
  problem: null,
};

it("shows the three ways to route a Page and explains unticked forms", () => {
  const plan = planFrom(null, page, 3);
  const html = renderToStaticMarkup(
    <RoutePlan
      page={page}
      plan={plan}
      people={[]}
      update={() => {}}
      all={false}
      setAll={() => {}}
    />,
  );
  expect(html).toContain("A different person per form");
  expect(html).toContain("One person");
  expect(html).toContain("A team");
  expect(html).toContain("New leads from other forms wait for you to assign.");
  expect(html).toContain("What this means");
  expect(html).toMatch(/name="form-scope"/);
  expect(html).not.toContain("<select");
});

it("keeps a saved plan and uses the current workspace revision", () => {
  const restored = planFrom(
    null,
    {
      ...page,
      routing: {
        mode: "one",
        people: ["ananya"],
        by_form: {},
        shares: [],
        revision: 1,
      },
    },
    6,
  );
  expect(restored).toMatchObject({ people: ["ananya"], revision: 6 });
});
