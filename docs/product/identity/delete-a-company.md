# Delete a company, and tests

**Settings → Delete** holds both endings in one place: each company the person owns, and their
own account ([account-deletion.md](account-deletion.md), whose rules are unchanged and whose
row in Security stays).

## Deleting a company

Only an owner sees a company here. Its row opens in place and shows what goes (people, leads,
recordings, connections), then asks for one thing at a time:

1. **A plan that renews.** Its renewal is stopped first, under Plan & billing.
2. **A session older than 10 minutes.** Sign out, sign in, and come back.
3. **The name.** The company's name is typed; then **Delete company** is enabled.

The panel says until which day the company can come back. It closes at once. Nobody opens it, it
leaves every list, and its messages, alerts, reminders, campaigns, automatic replies and calls,
and its copies to Google Sheets and other apps stop: each of them looks whether the company is
open right before it sends. Every owner is told by email. For 30 days any owner can
press **Take back**, on the same page, and everything is as it was. The last owner deletes the
same way; somebody whose only company is closed still has their own calls. If the last owner
then deletes their account too, they are asked about this company first
([account-deletion.md](account-deletion.md)).

A company that is back goes on as usual, but nothing that fell due while it was closed (for more
than an hour) goes out late: a planned campaign step is skipped and the next one keeps its
distance, a broadcast is paused for a person to look at, an unsent automatic reply stays unsent.
Staff who open a company again leave it in the same state: its closing mark goes
(`organisation.reopened`).

Nothing is removed by a program. The company is suspended (`tenants.status`) and carries a mark
with the last day (`lead_desk_settings.config.company_closed`). There is no timer. After the
30 days the removal is carried out by a person through AGENTS.md, OWNER-APPROVED DELETIONS.
Both steps are in the audit log: `organisation.closed` and `organisation.taken_back`.

| Route                                | What it does                                        |
| ------------------------------------ | --------------------------------------------------- |
| `GET /v1/me/companies`               | The companies the person is in, and the closed ones |
| `GET /v1/me/companies/{id}/closing`  | What goes, and what is asked for now                |
| `POST /v1/me/companies/{id}/close`   | Closes it; `name` as typed                          |
| `POST /v1/me/companies/{id}/return`  | Takes it back, within the 30 days                   |
| `PUT /v1/me/companies/{id}/test`     | A test or a real one; `people_real` for its people  |
| `POST /v1/me/companies/clear-tests`  | Closes their test companies that hold nothing real  |
| `GET /v1/lead-desk/tests`            | The test leads here, and how many may be people     |
| `PUT /v1/lead-desk/tests/leads/{id}` | One lead is a test, or a real one                   |
| `POST /v1/lead-desk/tests/clear`     | The made-up ones away; `others` for the rest too    |
| `POST /v1/lead-desk/tests/back`      | Cleared test leads back                             |

## Tests

A **test company** is made with **Just a test** on the first screen of a new company, or an
owner marks an open one. It says "Test" wherever its name stands. Its leads are test leads, no
number outside it counts them, and it uses no trial. When its owner says it is no test, Sales
XRay asks once whether the leads nobody made up are real people; on yes they are real leads,
all together. One that was made as a test starts its free trial then, as a new company does.

A **test lead** in a real company says "Test" on its row, and is in no number, report, reminder
or campaign. Whoever manages leads says of one lead **This is a real lead** or **This is a test
lead**, in the lead's own menu.

**Settings → Tests** lists both. **Clear all tests** takes what was made up out of sight in one
tap: test companies close as above, without the typed name, and made-up leads go to the archive.
Test leads that came in some other way may be people: how many, and how they came, is shown
first. **Bring back** returns all of them.

Only a company that was made as a test goes in one tap, and only while it holds nothing of
anybody else: no other person or open invitation, no real lead (the Bin counts), no recording, no
connection, no paid seat. Every other one, also one that was marked as a test later, is deleted
under Delete, by its name and with a new sign-in.

## A new company

`/welcome?company=new` is the one way to make a company; every "Create an organisation" goes
there. Name or website, what was found about the company (each fact kept or corrected), Founders
Brain with at most three open questions, then the first leads. The step is kept on the server
(`GET /v1/lead-desk/company-start`), so leaving loses nothing and Home shows the way back.
Only the company's own public pages are read. The website of a work email address is taken as
given: the person has signed in with it. One guessed from the company's name is a question ("Is
this you?") until somebody says yes; nothing of it is kept before that.
