# Home Priority keeps overdue work visible and excludes flagged test data

The v1.104 work queue added a new query and rendered up to ten uncontacted
leads before overdue tasks. It omitted the `_counted_leads()` predicate already
used by Home and the Leads work views, so flagged test leads entered a normal
workspace's work counts and Priority list. Hand-added leads are valid work;
neither their source nor a name containing “testing” makes them test data.

The queue now uses that shared predicate (including the existing sandbox
exception). Its linked tasks and visits follow the filtered lead set. Priority
renders overdue then today's tasks ahead of uncontacted leads. No ranking score,
lead classification, metric definition, schema, CSS or navigation was changed.

The supplied Android screenshot shows the bottom of **Done today**: Follow-ups
is `numbers.follow_ups_done`, not outstanding tasks. Talk time is today's measured
call time. Zero in those tiles alongside three overdue tasks is valid, and was
reproduced in the existing staging QA sandbox through read-only API requests.
That sandbox has three overdue tasks and nine uncontacted leads (seven flagged
as test data and seven hand-added). Sandbox test data intentionally remains
visible. No workspace data was written. The screenshot's chips wrap and Refresh
is in normal grid flow; it does not establish a clipping or overlap regression.

Release comparison: v1.103 has no Work queue; v1.104 adds it (#706) and moves it
after personal Home sections (#724). v1.105 changes call timing and effective
leave, with no queue layout/filter/order repair. These defects are in the
v1.104 incident code. Account-specific test flags are not proven by lead names;
the operator handoff includes a guarded read-only aggregate query for that.

Validation: the ordering regression failed before the UI repair; all 43 focused
Work queue/Seller Home/Sales Home tests then passed. Full Sales X-Ray tsc and
focused Ruff/format checks pass. PostgreSQL regressions cover normal versus
sandbox exclusion, fresh/stale counts, linked overdue tasks, legitimate manual
leads, and zero completed follow-ups/talk at 05:17 India with overdue work.
They run in ordinary hosted Application validation. No build or browser matrix
runs on production ac. No new screenshots are scored; the local checks establish
DOM order, not visual acceptance. The advisory currently renders shell/report
fixtures and does not cover this Home queue.

This is a review candidate, not a production fix or release claim. No merge,
deploy, Play upload, contact action or message was performed by this worker.
