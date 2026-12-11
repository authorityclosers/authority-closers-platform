import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { initialForms, type Form, type Page } from "./data";
import { matchingForms, FormPicker } from "./forms";
import { Footer, Frame } from "./frame";
import { Done, Review } from "./results";
import { PagePicker, Sources } from "./sources";

const page: Page = {
  page_id: "12345",
  name: "Example Homes",
  active: true,
  picked_by: "Ananya Kulkarni",
  picked_at: "2026-12-06T08:36:00Z",
  forms: ["101"],
  form_count: 2,
  forms_sending: 1,
  last_lead_at: null,
  leads_7: 0,
  problem: null,
};

const first: Form = {
  id: "101",
  name: "New flats",
  status: "ACTIVE",
  created_time: "2026-12-09T08:36:00Z",
  last_lead_at: null,
  leads_7: 0,
  leads_30: 0,
  ad_leads_30: 0,
  group: "suggested",
  reason: "Made in the last 7 days",
  questions: [],
};

const old: Form = {
  ...first,
  id: "102",
  name: "Earlier form",
  created_time: "2026-11-09T08:36:00Z",
  group: "old",
  status: "ARCHIVED",
};

describe("Meta lead setup", () => {
  it("uses the Facebook and Instagram marks and the current Page status", () => {
    const html = renderToStaticMarkup(
      <Sources
        catalogue={{ configured: true, pages: [page], hidden: 1 }}
        resume={false}
      />,
    );
    expect(html).toContain("facebook.svg");
    expect(html).toContain("instagram.svg");
    expect(html).toContain("Example Homes");
    expect(html).toContain("Set up Meta Lead Ads");
  });

  it("explains why an already added Page is listed", () => {
    const html = renderToStaticMarkup(
      <PagePicker
        catalogue={{ configured: true, pages: [page], hidden: 1 }}
        picked="12345"
        pick={() => {}}
        outcome={null}
      />,
    );
    expect(html).toContain("1 of 2 forms send leads");
    expect(html).toContain("Ananya Kulkarni");
    expect(html).toContain("No lead yet");
    expect(html).toContain("1 Page from other businesses is hidden.");
    expect(html).toContain("wizard=1");
    expect(html).not.toContain('name="page"');
    expect(html.match(/Example Homes/g)).toHaveLength(1);
  });

  it("keeps existing picks and uses suggestions only for a new Page", () => {
    const alternative = { ...first, id: "103" };
    const forms = [first, old, alternative];
    expect(initialForms(page, forms)).toEqual(["101"]);
    expect(initialForms({ ...page, active: false }, forms)).toEqual([
      "101",
      "103",
    ]);
  });

  it("sorts and filters names, IDs, status and dates", () => {
    const now = Date.parse("2026-12-10T00:00:00Z");
    expect(matchingForms([old, first], "", "all", 0, "newest", now)).toEqual([
      first,
      old,
    ]);
    expect(
      matchingForms([old, first], "102", "ARCHIVED", 0, "newest", now),
    ).toEqual([old]);
    expect(matchingForms([old, first], "", "all", 7, "newest", now)).toEqual([
      first,
    ]);
    expect(
      matchingForms([old, first], "earlier", "ACTIVE", 0, "newest", now),
    ).toEqual([]);
  });

  it("shows selection reasons, lead counts and archived forms", () => {
    const html = renderToStaticMarkup(
      <FormPicker
        page={page}
        forms={[first, old]}
        selected={["101"]}
        change={() => {}}
      />,
    );
    expect(html).toContain("Selected for you");
    expect(html).toContain("Made in the last 7 days");
    expect(html).toContain("this week,");
    expect(html).toContain("this month");
    expect(html).toContain("Old or paused");
    expect(html.match(/Selected for you/g)).toHaveLength(1);
    expect(html).not.toContain("<select");
    expect(html).not.toContain("Salesperson for selected forms");
    expect(html).toMatch(
      /type="checkbox" disabled="" aria-label="Select Earlier form"/,
    );
  });

  it("reviews unselected leads and disables an empty selection", () => {
    const html = renderToStaticMarkup(
      <Frame
        step="review"
        close="/leads"
        footer={<Footer label="Next" disabled />}
      >
        <Review
          page={page}
          picked={[first]}
          total={2}
          mode="forms"
          routes="A salesperson for each form"
          recipients={{ [first.id]: "Ananya Kulkarni" }}
        />
      </Frame>,
    );
    expect(html).toContain('aria-current="step"');
    expect(html).toContain("New leads from the other 1 form");
    expect(html).toContain(
      "Each chosen form goes to the salesperson listed below.",
    );
    expect(html).toContain("Ananya Kulkarni");
    expect(html).not.toContain("workspace’s current lead rules");
    expect(html).toMatch(/<button [^>]*disabled/);
  });

  it("offers a test on Done and tells the user what happens next", () => {
    const html = renderToStaticMarkup(<Done page={page} eligible={[first]} />);
    expect(html).toContain("Example Homes is connected");
    expect(html).toContain("Send a test lead");
    expect(html).toContain("Waiting for the first real lead");
    expect(html).toContain("Older leads wait for you");
  });
});

it("keeps newest-first as the default and can show the model's suggested order", () => {
  const earlier = {
    ...first,
    id: "104",
    created_time: "2026-12-08T08:36:00Z",
    rank: 1,
  };
  const newer = { ...first, rank: 2 };
  expect(matchingForms([earlier, newer], "", "all", 0, "newest")).toEqual([
    newer,
    earlier,
  ]);
  expect(matchingForms([newer, earlier], "", "all", 0, "suggested")).toEqual([
    earlier,
    newer,
  ]);
});

it("shows the explanation and confidence without changing an unticked form", () => {
  const form = {
    ...first,
    suggested: true,
    confidence: 0.93,
    explanation: "Recent ads brought leads for this project.",
  };
  const html = renderToStaticMarkup(
    <FormPicker page={page} forms={[form]} selected={[]} change={() => {}} />,
  );
  expect(html).toContain("93% confidence");
  expect(html).toContain("Recent ads brought leads for this project.");
  expect(html).not.toMatch(/aria-label="Select New flats"[^>]*checked/);
});
