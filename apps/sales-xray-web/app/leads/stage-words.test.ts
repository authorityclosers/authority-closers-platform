import { expect, it } from "vitest";

import type { LeadEvent } from "./leads-client";
import { eventText } from "./lead-sheet";

// Stage moves in plain sentences (owner, 25 Oct 2026: "New → New Lead" lines
// were hard to read); a new stage list's moves are nobody's work (AUT-2218).
const move = (event: Partial<LeadEvent>): LeadEvent =>
  ({
    kind: "stage",
    at: "2026-10-25T05:00:00Z",
    actor_name: "Kavya Fictional",
    stage: "interested",
    stage_label: "Interested",
    from_label: "New Lead",
    ...event,
  }) as LeadEvent;

it("says who moved the lead, to where, and where it was", () => {
  expect(eventText(move({}))).toEqual({
    title: "Kavya Fictional moved this lead to Interested",
    detail: "It was in New Lead",
  });
  expect(
    eventText(
      move({
        action: "close",
        stage_label: "Closed / Lost",
        outcome_reason_label: "Price",
      }),
    ),
  ).toEqual({
    title: "Kavya Fictional closed this lead as Closed / Lost",
    detail: "It was in New Lead · Price",
  });
  expect(eventText(move({ action: "reopen", from_label: null }))).toEqual({
    title: "Kavya Fictional reopened this lead in Interested",
    detail: undefined,
  });
});

it("words a new stage list's moves as the list's, never a person's", () => {
  expect(
    eventText(
      move({
        move_source: "template",
        from_label: "Spoke to owner",
        stage_label: "Discussion Incomplete",
      }),
    ),
  ).toEqual({
    title: "Stages updated: Spoke to owner is now Discussion Incomplete",
    detail: undefined,
  });
  expect(
    eventText(move({ move_source: "template", from_label: null })).title,
  ).toBe("Stages updated: now in Interested");
  expect(eventText(move({ move_source: "template" })).title).not.toMatch(
    /moved/,
  );
});

it("says what a Won deal was worth, once (ph1-13, 1 Nov 2026)", () => {
  expect(
    eventText(
      move({
        action: "close",
        stage: "won",
        stage_label: "Won",
        from_label: "Interested",
        amount: 250000,
      }),
    ).title,
  ).toBe("Kavya Fictional closed this lead as Won · ₹2.5 L");
});

it("says what a task is and what happened to it, never only Updated", () => {
  const task = (event: Partial<LeadEvent>) =>
    eventText(move({ kind: "task", stage: null, stage_label: null, ...event }));
  expect(task({ task_action: "done", task_kind: "whatsapp" })).toEqual({
    title: "Kavya Fictional finished the task “WhatsApp”",
  });
  const added = task({
    task_action: "created",
    task_kind: "call_back",
    due_at: "2026-10-27T09:30:00Z",
  });
  // When it is for is part of its words: under them stands only when it
  // happened (the row read "Due today 2:39 pm · 2:24 pm").
  expect(added.title).toMatch(
    /^Kavya Fictional added the task “Call back” for 27 Oct .*[ap]m$/,
  );
  expect(added.detail).toBeUndefined();
  expect(
    task({
      task_action: "snoozed",
      task_kind: "call_back",
      due_at: "2026-10-27T09:30:00Z",
    }).title,
  ).toMatch(/^Kavya Fictional moved the task “Call back” to 27 Oct .*[ap]m$/);
  // One that went with its lead names who has it now, also when that is the
  // person who moved it, and nobody when the lead has no owner yet.
  const moved = { task_action: "reassigned", task_kind: "call_back" } as const;
  expect(task({ ...moved, owner_name: "Kavya Fictional" }).title).toBe(
    "The task “Call back” went to Kavya Fictional with the lead",
  );
  expect(task({ ...moved, owner_name: null }).title).toBe(
    "The task “Call back” moved with the lead",
  );
  // One the page has no words for still says a task changed.
  expect(task({ task_action: "later", task_kind: null }).title).toBe(
    "Kavya Fictional changed a task",
  );
});
