# Ask Dipak and the coaching loop

The optional chat AI path now supplies bounded context from the current authorized
seller/workspace thread: recent text plus a lossy extractive summary of older
turns. Context is source-bound before provider admission; prior assistant drafts
and user claims do not become verified company facts. This does not activate a
provider or fetch call/lead data. See [private-memory evidence](../evidence/ask-dipak-private-memory.md)
for byte limits, privacy tests and the remaining streaming/transaction work.

Ask Dipak is Dipak's sales-learning library: 10 categories, 150 questions with stable IDs, and 150 complete bundled lessons. Its sources are Dipak's spec and clickable sample, dated 13 Nov 2026. Its December mentor entry retrieves approved lessons, offers guided practice and can use the budgeted provider-hub draft route. The private-chat implementation and remaining release gates are documented below.

The coaching loop around it comes from the 13 Nov 2026 meeting (section 5; decisions D7, D9 and D10):

1. A report's weaknesses lead to Dipak's questions.
2. Reading a lesson, the seller ticks its Next-call mission.
3. The seller keeps up to six ticked missions active.
4. After each call, the seller answers yes or no for each active mission.
5. The count per mission is the number of calls it was done on. The seller sees their own counts; the owner sees every seller's.

Nothing else is tracked or scored. A tick or a "yes" is the seller's own word, never proof of what happened on a call.

## Where things live

| What                              | Where                                                                                                                                                                             |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The library, word for word        | `apps/sales-xray-web/app/ask-dipak/library.json` (the app). The server has the same file at `packages/python/ac_platform/ask_dipak/library.json`, and a test keeps the two equal. |
| Dipak's internal coaching notes   | `apps/sales-xray-web/app/ask-dipak/coach-notes.json`. No screen, API, MCP tool or CLI command serves them.                                                                        |
| Saved lessons and ticked missions | Table `sales_xray_ask_dipak_events` (migration 0153): saved, unsaved, mission_done, mission_undone.                                                                               |
| Active missions                   | Table `sales_xray_ask_dipak_focus_events` (migration 0155): activated, deactivated.                                                                                               |
| After-call answers                | Table `sales_xray_ask_dipak_call_checks` (migration 0155): one row per answer, linked to the call and the lead.                                                                   |
| Report → questions table          | `packages/python/ac_platform/ask_dipak/how_to_improve.py`                                                                                                                         |

### How the tables work

All three tables are append-only. Where a person stands is folded from their newest rows.

- Unticking a mission also drops it from the active six.
- A call is the lead's call event, because the after-call question comes before any recording exists. When the call is also analysed, it is the analysed call too. Answering by either ID gives one answer per mission.
- All three tables are erased with the person's account.

## The app's API (signed-in person, Sales X-Ray hosts)

Writes need the app's own origin. Every answer is `private, no-store`.

| Method and path                                                                      | What it does                                                                                                                    |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/sales-xray/ask-dipak/progress`                                              | `{saved, missions, missions_done}`                                                                                              |
| `PUT /v1/sales-xray/ask-dipak/progress/{id}` `{item: saved\|mission, on}`            | Saves or clears a bookmark, or ticks or unticks a mission.                                                                      |
| `GET /v1/sales-xray/ask-dipak/lessons?q=`                                            | Keyword search, the app's own: titles, categories, IDs and aliases. An empty `q` gives the six suggestions.                     |
| `GET /v1/sales-xray/ask-dipak/lessons/{id}`                                          | `{question, lesson}`. `lesson` is null while the question has none.                                                             |
| `GET /v1/sales-xray/ask-dipak/how-to-improve?skills=&objections=`                    | Dipak's questions for a report's weaknesses (see the table below).                                                              |
| `GET /v1/sales-xray/ask-dipak/growth`                                                | `{max_active, active, missions[]}`. Each mission has `active`, `ticked`, `done_calls`, `not_done_calls` and `last_answered_at`. |
| `PUT /v1/sales-xray/ask-dipak/focus/{id}` `{active}`                                 | Makes a ticked mission active or drops it. A seventh active mission is refused with 409.                                        |
| `GET /v1/sales-xray/ask-dipak/calls`                                                 | My latest calls from leads in this workspace. Each lists `waiting`: the active missions not yet answered for it.                |
| `GET /v1/sales-xray/ask-dipak/calls/{call}/check`                                    | The after-call question for one of my calls.                                                                                    |
| `PUT /v1/sales-xray/ask-dipak/calls/{call}/check` `{answers: [{question_id, done}]}` | Records my yes or no. Only an active mission, or one already answered for this call, can be answered.                           |
| `GET /v1/sales-xray/ask-dipak/team`                                                  | Every current seller's missions and counts in this workspace. Owner, admin, manager and viewer only.                            |

`{call}` is the lead's call event ID or the analysed call's ID. Another person's call answers 404.

## For Claude and other apps: API keys, connected apps, MCP and the CLI

Everything above is also served through the integrations `Reader` (`ask_dipak/integration.py`). The same key scopes, plan tiers, rate limits and role rules apply as for calls.

### Scopes

The orchestrator set these on 14 Nov 2026, mirroring the call scopes. No plan or price changed.

| Scope            | Who can hold it                                            | What it allows                                                                                                   | Plans                                       |
| ---------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| (none)           | any key or connection                                      | Lessons, search, "how to improve"                                                                                | all                                         |
| `coaching:read`  | API keys and connected apps                                | My missions and counts, my latest calls. The team's counts for an organisation key or a role that sees the team. | the same as `calls:read` (trial and up)     |
| `coaching:write` | connected apps only (`APP_SCOPES`), acting as their person | Save lessons, tick missions, keep up to three active, answer after a call                                        | the same as `calls:write` (Personal and up) |

Missions belong to a person. An organisation's API key gets `person_only` for them and can read only the team's counts.

> **Note:** the scope lists for each tier are code defaults (`tier_policy.DEFAULTS`). A workspace whose platform settings were saved before the coaching scopes existed keeps its saved lists until they are saved again.

### API routes, under `/v1/api/ask-dipak`

| Method and path                                               | Scope                                           |
| ------------------------------------------------------------- | ----------------------------------------------- |
| `GET lessons?q=` and `GET lessons/{id}`                       | none                                            |
| `GET how-to-improve?skills=a,b&objections=c`                  | none                                            |
| `GET missions`, `GET calls`, `GET calls/{call}/check`         | `coaching:read`                                 |
| `GET team`                                                    | `coaching:read` (organisation key or team role) |
| `PUT saved/{id}`, `PUT ticked/{id}`, `PUT active/{id}` `{on}` | `coaching:write`                                |
| `PUT calls/{call}/check` `{answers: [{question_id, done}]}`   | `coaching:write`                                |

### MCP tools, on the remote server `/v1/mcp`

| Tools                                                                                              | Scope            |
| -------------------------------------------------------------------------------------------------- | ---------------- |
| `ask_dipak_search`, `ask_dipak_lesson`, `ask_dipak_how_to_improve`                                 | none             |
| `ask_dipak_my_missions`, `ask_dipak_recent_calls`, `ask_dipak_team_missions`                       | `coaching:read`  |
| `ask_dipak_save_lesson`, `ask_dipak_tick_mission`, `ask_dipak_set_active`, `ask_dipak_answer_call` | `coaching:write` |

Every write is idempotent: the same change twice changes nothing. The MCP resource metadata offers both coaching scopes (`oauth_http.MCP_SCOPES`). A connector that asks for no scope still gets only `calls:read reports:read leads:read`, so it sees just the lesson tools.

### CLI: `sx dipak` (`/developers/sx.py`)

```
sx dipak search [WORDS]          sx dipak lesson PB03
sx dipak improve --skills closing_decision_management --objections stall
sx dipak missions | calls | team
sx dipak save|tick|active QUESTION_ID [--off]
sx dipak answer CALL_ID QUESTION_ID yes|no
```

`SX_API_KEY` can be:

- an organisation key (`sxk_`), for lessons and the team's counts;
- a connected app's token (`sxa_`), to act as that person.

## Report → "How to improve"

A report's weaknesses are:

- its skills whose `call_state` is `needs_attention`, in the report's order;
- the kinds of objection raised on the call (`call_map.objections[].kind`).

`how_to_improve.questions_for` takes one question per weakness first, then each weakness's next one, never the same question twice, and returns up to 4 (the §18 change to exactly three and report return context is still open). `how_to_improve.for_report(report)` does the same for a report's JSON.

The table below is the one in the code, printed for Dipak to review. To change a row, edit `how_to_improve.py`; its test checks that every ID is one of Dipak's 150.

| Report skill (`dimension_id`)      | Dipak's questions, in order                                                                                                                                                                                            |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `human_connection_trust`           | RP01 — What is rapport, really? (lesson ready)<br>RP02 — How do I build trust with someone I've just met?<br>RP04 — Should I agree with the customer to build rapport?                                                 |
| `discovery_deep_understanding`     | PG01 — How do I find the customer's real problem? (lesson ready)<br>LI01 — What does good listening actually mean in sales?<br>AQ03 — How do I ask deeper questions naturally?                                         |
| `qualification`                    | DM01 — How do I identify who makes the buying decision? (lesson ready)<br>DM02 — “मुझे wife/partner से पूछना है।” क्या यह objection है? (lesson ready)<br>DP02 — What's the difference between interest and readiness? |
| `problem_impact_desire`            | IM01 — Why is understanding the problem alone not enough? (lesson ready)<br>IM02 — How do I help customers see what a problem is costing them?<br>PG03 — How do I understand what the customer truly wants?            |
| `solution_relevance_presentation`  | EX02 — Features, benefits and outcomes: what is the difference? (lesson ready)<br>MS04 — How do I connect my solution to the actual problem?<br>MS02 — Why is pitching too early a bad idea?                           |
| `certainty_objection_intelligence` | PB03 — Customer कहता है, “Price बहुत high है।” क्या करूँ? (lesson ready)<br>OB03 — Customer बोलता है, “मैं सोचकर बताऊँगा।” अब क्या करूँ? (lesson ready)<br>OB02 — How do I find the real reason behind an objection?   |
| `closing_decision_management`      | NX02 — How do I secure a meaningful next step? (lesson ready)<br>CL01 — When is the right time to close?<br>CL04 — What if they are interested but do not decide?                                                      |
| `communication_tonality`           | TP03 — When should I pause during a sales call? (lesson ready)<br>TP02 — How do I know whether I'm speaking too fast?<br>TP05 — How can I sound confident without sounding aggressive?                                 |

| Objection (`call_map.objections[].kind`) | Dipak's questions, in order                                                                                                                                                                                 |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `price_concern`                          | PB03 — Customer कहता है, “Price बहुत high है।” क्या करूँ? (lesson ready)<br>PB04 — Is it really a budget problem?<br>PB05 — When should I offer a discount?                                                 |
| `affordability_gap`                      | PB04 — Is it really a budget problem?<br>PB03 — Customer कहता है, “Price बहुत high है।” क्या करूँ? (lesson ready)<br>NEW-033 — How do I negotiate approved payment terms?                                   |
| `time_constraint`                        | NEW-031 — What if they say 'I don't have time'?<br>OB03 — Customer बोलता है, “मैं सोचकर बताऊँगा।” अब क्या करूँ? (lesson ready)                                                                              |
| `stall`                                  | OB03 — Customer बोलता है, “मैं सोचकर बताऊँगा।” अब क्या करूँ? (lesson ready)<br>CL04 — What if they are interested but do not decide?<br>NEW-029 — When should I stop handling an objection and accept 'no'? |
| `competitor_or_status_quo`               | OB02 — How do I find the real reason behind an objection?<br>OB04 — What if they tried a similar solution and failed?<br>NEW-032 — How do I understand what failed last time?                               |
| `decision_maker_absent`                  | DM02 — “मुझे wife/partner से पूछना है।” क्या यह objection है? (lesson ready)<br>DM05 — What if the person can't make the final decision?<br>DM03 — When should I involve another decision-maker?            |
| `trust_concern`                          | NEW-005 — How do I build trust after a bad experience?<br>RP02 — How do I build trust with someone I've just met?<br>NEW-007 — How do I rebuild trust after misunderstanding?                               |
| `other`                                  | OB02 — How do I find the real reason behind an objection?<br>OB01 — What is an objection and why does it happen?                                                                                            |

Fallback when nothing above applies: NEW-035 — How do I use Sales X-Ray coaching for my next five calls?, CO02 — How do I identify my biggest weakness?.

## December interactive mentor (askdipak-2)

The home starts with a typed/spoken draft and approved stored-lesson practice. Speech is optional browser recognition in Hindi/Hinglish, English or Marathi; the seller reviews the words and explicitly sends. Unsupported/declined speech keeps typing available. No generated voice, provider request, personal evaluation or autonomous CRM action is added. New questions with ambiguous keyword matches offer three related lessons to choose from. The standalone lesson keeps its existing MCQ-first order; the mentor gives the stored answer first.

The mentor has MCQ reasoning, compare options, one diagnosis, Skip/End and mission pinning. This visit's practice resets on leaving; durable private conversation history remains open. All approved SQL lesson words and 150 IDs are preserved. An account/workspace change remounts practice, clearing the previous draft/question.

Migration `20261202_0167` adds nullable `answer` to call checks. Modern app writes accept `yes`, `partly`, `not_yet`, `no_opportunity`. Only `yes` increments `done_calls`. Partly and No opportunity have separate counters. Old boolean rows and API clients keep their existing counts; a legacy False is not relabelled as one of the new specific answers. Repeated answers are idempotent; edits append superseding events. Person-row locks serialize cap and check writes from multiple devices.

The optional pinned-skills section ("Your pinned skills": Yes / Partly / Not yet / Didn’t come up for each active mission) shows within the existing **saved connected-call** wrap-up. The owner approved this timing on 12 Dec 2026 (after the call's own answers, skippable), so the former `NEXT_PUBLIC_ASK_DIPAK_COMBINED_CHECKIN` build flag is gone. It reads the saved canonical call, never creates a call, has one batch practice save and Skip, and never blocks saving the call outcome. No additional dialog appears. A failed practice save keeps selected answers for Retry; My missions remains available later.

The migration is additive and has no backfill. Backup/restore mappings recognize its new schema revision with the existing full-table set. Downgrade refuses after explicit answer history exists; recover forward. Production promotion is not authorized by this branch.

## Private chat implementation (December 2.1, issue #680)

The chat home adds user/mentor bubbles, a compact text/voice composer, progressive
visual reveal with an immediate full-reply action, optional A/B/C suggestions and
History. Reduced motion displays the answer immediately. Stored answers are
retrieved without a provider request; history reopens the exact saved reply.
Existing full lessons, optional MCQ practice, bookmarks and missions retain their
IDs and screens. Global navigation keeps its deployed labels.

The server tries an exact approved lesson first, diagnoses broad price questions,
then uses multilingual intents and conservative retrieval. Only a question without
a confident fit can reach `provider_hub.mentor.reply`, with retrieved lessons and
the existing feature preferences, spend reservations and ledger. No configured
route or an external-side-effects hold returns a related approved lesson plus one
clarifying question. It creates no provider account or key. Generated guidance has
the explicit “AI guidance based on Dipak's material, not reviewed by Dipak” label.

Migration `20261203_0169` adds `sales_xray_ask_dipak_conversations`. Every query is
scoped to both the signed-in person and workspace; team and integration readers do
not expose these conversations. Appends serialize on the person row, request IDs
make retries idempotent, and the latest message ID rejects stale choices. The
stored transcript includes rendered text, source IDs/version, language and
suggestions. Account/workspace erasure cascades to private transcripts. The
migration refuses downgrade after history exists; restore or recover forward. All three full-table
backup/restore consumers recognize the new revision/table.

| Method and path                                     | Behaviour                                                                                                                                     |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/sales-xray/ask-dipak/conversations`        | My latest 100 conversation titles/dates                                                                                                       |
| `GET /v1/sales-xray/ask-dipak/conversations/{uuid}` | My saved rendered transcript                                                                                                                  |
| `POST .../{uuid}/messages`                          | Append a user message and grounded answer; body has `request_id`, `text`, `language`, optional `suggestion_id` and prior assistant ID `after` |
| `PATCH .../{uuid}`                                  | Rename my conversation                                                                                                                        |
| `DELETE .../{uuid}`                                 | Delete my conversation after the UI confirmation; saved lessons/missions stay separate                                                        |

Writes require a safe app origin. Responses are `private, no-store`. Neither a
workspace owner role nor a guessed thread ID grants access to another seller's
chat. Drafts and pending request IDs stay in account/workspace-scoped session
storage; only language/introduction/challenge preferences use local storage.

Translations are presentation assets in `chat_translations.json`, separate from
the canonical lesson library, and pinned to each source lesson's content hash.
They are labelled translated and not reviewed by Dipak. A later source edit
invalidates the translation instead of silently teaching stale content. The
asset covers all 150 lesson titles, Quick Answers and better-thinking lines in
EN/HI/MR/Hinglish. Hindi replies retain the approved Hindi text, including its
familiar English sales terms. These are chat presentation translations, not
translated exercises or new canonical lessons; full lessons and answer keys
remain unchanged. Follow-ups use the same source lesson's Next Questions IDs and
their translated titles. Validated suggestion taps preserve the thread language;
an explicit picker still overrides it. Exact translated titles also work in Auto
mode, including Marathi titles the general language recognizer cannot identify.
Report-to-chat context entry and expanded final acceptance remain unfinished.
Existing report/full-lesson links are preserved. Desktop browser evidence does not certify Android/iPhone
microphone recognition; the real-phone gate remains required.

## Founders Brain

The founder's answers to the interview's 171 questions and to the company's own questions,
under `/v1/sales-xray/founders-brain`. Off for every workspace until turned on
(`org.set_founders_brain`, or `admin.py founders-brain on`).

| Method and path          | Behaviour                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| `GET`                    | The interview with its answers, `own`, `owner_only` (question ids), `counts` and `can_edit` |
| `PUT /answers/{id}`      | `text`, optional `owner_only`; when it is not given, who may see the answer stays as it was |
| `PUT /skips/{id}`        | Puts a question aside for now                                                               |
| `POST /own`              | `question`, `answer`, `topic` (60 characters at most), `owner_only`; gives the item back    |
| `PUT /own/{id}`          | The same body, in part or whole                                                             |
| `POST /own/{id}/archive` | Puts it away: kept in the store, shown nowhere                                              |
| `GET /search?q=`         | At most 8 `hits`, best first, of what this person may see                                   |

The owner and admins write and see everything. An owner-only answer is absent for everyone
else on every road: the page, its counts, search, the reply in Ask Dipak, the notice to the
team, the general knowledge search and chats from before. It is never part of what goes to an
AI provider, not even from the owner's chat.

A founder message in a chat may carry `closest: true` (it only comes near the question: a note
above Dipak's own answer), `owner_only: true` and `founder_kind: "own"`.

`admin.py founders-brain import --tenant T --file FILE.json` brings a prepared file in: a list
of `{id, topic, question, answer, language, source, owner_only, last_day}`. The same `id` is always the
same question; the app shows an id made from it, so a gap in the file's ids tells nobody that
an owner-only one exists. See
`docs/product/lead-desk/admin-cli.md` for how every change is rehearsed and recorded.

### One long talk (26 December 2026)

The owner or an admin talks for up to ten minutes and gets it back as separate answers.

- **Hearing** is the browser's or phone's own speech recognition, as everywhere in the app;
  nothing is recorded or stored as sound. Words show while they are spoken where the browser
  gives them. Inside the Android app they come after each pause. Where there is no
  recognition the talk is typed or pasted. One language is heard at a time (English, Hindi or
  Marathi), and it can be changed in the middle.
- **Cutting** is a set of fixed rules in the app (`brain-talk-sort.ts`), without an AI: his
  words are never changed or added to. What no rule knows becomes an answer of its own, named
  by its first words, and he can pick its question himself.
- **Until it is kept** the talk stays on that phone, also after a lost connection or a closed
  app. "Keep all" sends one request; the same talk sent twice is kept once.
- An answer to a question that already has one is added under it, and who may see the earlier
  answer stays as it was.

### What the team asks (26 December 2026)

Anybody in the workspace can ask the founder what the brain does not know: from under a reply
of Ask Dipak that had no founder's answer, from the brain's search, or from its first page.

| Method and path          | Behaviour                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| `POST /talk`             | Owner and admins: `talk` (its id) and at most 40 `pieces`, all of them or none                   |
| `POST /asks`             | `question`, optional `chat` and `message`; gives `known` when it has its answer, unless `anyway` |
| `POST /asks/{id}/answer` | Owner and admins: `text`, `to` (`everyone` or `askers`), optional `question`                     |
| `POST /asks/{id}/away`   | Owner and admins: removes it unanswered                                                          |
| `POST /asks/{id}/back`   | The person who asked takes it back                                                               |

The founder sees each question once, with who asked and how often, the most asked first;
other words for the same question join it, with the same careful matching as search.
"Everyone" makes the answer one of the company's own; "only them" keeps it from everyone
else, on every road above, and is chosen beforehand for a question about discounts or people.
Everyone who asked gets one line in the bell and finds the answer in the chat; it is put there
when the chat is read and never goes to an AI provider with the chat. A person sees only their
own questions. Owners and admins hear of new questions at most once a day.

### A yes to every answer, a file and a last day (27 December 2026)

Off for every company until its owner turns training on (`/v1/sales-xray/seller-path/switch`);
until then nothing in the brain is different, except that the owner sees "Train new sellers".

- **Draft and approved.** What the owner saves is approved at once, with his name and the
  time. What an admin saves or a file brings is a draft, unless the owner picked that admin
  as somebody who may say yes. Until the yes the team keeps the answer it had. A draft is on
  no road: not the page, search, chat, a notice, training or any AI.
- **A yes names the words that were seen.** If they changed since, it is refused.
- **A last day** counts in Indian time. The day after, the team, practice and every AI are
  without the answer; the owner still has it, marked as ended, and gets one line in the bell.
- **A file** is a JSON list as above or a sheet (CSV or Excel, 2 MB at most) with Topic,
  Question, Answer, Who may see it (Team or Owner only) and Last day. It is looked at first;
  only then kept, as drafts. What was changed, removed or left out in the app stays so.

| Method and path                 | Behaviour                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------ |
| `GET /review`                   | Owner and admins: the drafts, each beside the answer the team has now          |
| `POST /review/approve`          | `items` of `key` and `seen`; with one item also `change`, its new words        |
| `POST /review/leave`            | Leaves one draft out                                                           |
| `PUT /approvers`                | Owner only: which admins may say yes                                           |
| `POST /file/look`, `/file/keep` | The file as the body, `name` in the query: what it brings; the same, as drafts |

### Seven days for a new seller (27 December 2026)

Under `/v1/sales-xray/seller-path`, with the same switch. The path holds only approved
answers that the whole team may see. A day without one says "Needs your answers"; nothing is
filled in. The owner or an approver arranges the days, picks what everybody must know, and
writes each question with its right and wrong options. A fixed rule marks them; no AI takes
part. After an answer changes its question rests until it is saved again.

A seller reads an answer, then gets checks of three to five questions. A must-know that went
wrong comes back until it is right. An answer that changed after it was read is shown alone,
as "This changed"; nothing else is asked again. Progress is each person's own, and what they
picked is never rewritten.

The state is `learning`, `ready` (all read, all asked, every must-know right) or `early` (let
through before that). "Let them call" is the owner's, also for somebody who is ready, and is
kept with who and when. `seller_path.may_call(db, tenant_id, person_id)` answers for other
parts of the app: true for everybody who is not on a path and for companies without one.

| Method and path                                     | Who                                    |
| --------------------------------------------------- | -------------------------------------- |
| `GET`, `POST /read`, `POST /answers`                | The seller on the path, for themselves |
| `GET /manage`                                       | Owner and admins                       |
| `PUT /plan`, `/questions/{key}`, `…/remove`         | Owner and the admins he picked         |
| `PUT /switch`, `/people/{id}/start`, `stop`, `call` | Owner only                             |

## Cards in an answer (26 December 2026)

An answer may end with one card. The model writes it as a fenced `sx-<kind>` block of
JSON; `ask_dipak/blocks.py` reads it, checks every value and writes it again before
anything is saved, so no code or markup of the model ever reaches a screen. The kinds:

| Kind        | What it is                                                      |
| ----------- | --------------------------------------------------------------- |
| `choices`   | two to four buttons; the one tapped is the person's next words  |
| `message`   | a message to a lead with blanks to fill, for WhatsApp or copy   |
| `cards`     | steps to swipe, one at a time                                   |
| `objection` | what they say, what you say, and a practice button              |
| `price`     | price, discount and instalments; the sums are done on the page  |
| `lesson`    | one of the lessons of this answer, with its video if it has one |
| `quiz`      | short questions with a score                                    |
| `table`     | two or three things side by side                                |
| `script`    | a short talk, line by line                                      |

A block that does not fit, or that a phone does not know yet, is shown as plain words.
A price, a discount and the months come only from what the seller typed, and a lesson only from the ones retrieved.
Saved chats keep the same text, so they open the same; the older `steps`, `compare` and
`action` blocks still draw. What was filled in, ticked or scored is not saved. The names
of the buttons are in English.

## Ask Dipak on Claude (26 December 2026)

Off until the privacy page and the iPhone app name Anthropic for Ask Dipak
(`companies.ASK_DIPAK_ON_THE_PRIVACY_PAGE`) and an admin saves an Anthropic key on Sales XRay → Providers and picks it for Ask
Dipak. `provider_hub/mentor_claude.py` holds the rules:

- **Which questions.** One about a recorded call, a transcript, a report or a score, or a
  talk pasted in, stays with the default provider, and so does the rest of that chat. The
  rule is a list of words in English, Hindi, Marathi and Hinglish and takes the careful
  side; the same rule runs again right before a request is sent.
- **Which model.** `claude-haiku-5-5`. A plan or negotiation, a long question, or two
  questions in one go to `claude-sonnet-5-6` if the saved key has it.
- **What is kept.** The rules and Dipak's 150 short answers come first and are the same
  for everybody, so Claude keeps them for five minutes at a tenth of the price.
- **Money.** Ask Dipak's daily cap counts every provider together. On top, Claude has a
  total since its first answer (`TOTAL_USD`: production 70, development 20, staging 10
  dollars). At the end of either the default provider or Dipak's lesson answers. Every
  answer's cost is in `ai_provider_attempts` and in the log line `ask_dipak_answer_cost`.
- **Answers arrive whole**, not word by word, on Claude.
- **Comparing.** `scripts/ask-dipak/compare_claude.py` asks 60 made-up questions
  (`claude_questions.json`) with a key from the environment and stops at its own limit.
  Without `--run` it only says what a run would cost.

## Practice (26 Dec 2026)

Does a seller really use the skill? Four parts, no new table.

| Part                | Where                                                         | Kept in                                                        |
| ------------------- | ------------------------------------------------------------- | -------------------------------------------------------------- |
| Heard in calls      | `GET /v1/me/coaching/heard`, `/heard/{person}` (owner, admin) | nothing: read from finished reports                            |
| Weekly test         | `/v1/sales-xray/ask-dipak/practice/test`, `/test/answers`     | `practice_*` tables                                            |
| Role play score     | `POST /v1/sales-xray/ask-dipak/practice/role-play/{chat}`     | the lines in the person's own chat, five marks in `practice_*` |
| Training for a team | `/practice/team`, `/practice/team/{person}`, `/practice/give` | a task on no lead (`lead_desk_tasks`)                          |

- **Heard** reads `how_to_improve.py` backwards: the part of a report, or the kind of objection, that
  can hear a pinned lesson (`heard.py`). The report listens to a part of the call, not to one
  sentence, and the screen names that part. Four weeks, 40 calls at most. No AI is asked.
- **The key of the weekly test** is `practice_key.json`: which of the three answers fits, read from
  Dipak's word on each, with a digest of the text. A lesson whose text changes with an import is
  not asked until its key is read again; the unit test names it.
- **A role play is marked** only after four real turns, by the AI route of Ask Dipak (its switch,
  limits and money cap), never by Claude. Every mark above zero must stand on the seller's own
  words, found by the server in the talk. Otherwise there is no score, and one talk is asked about three times at most.
- **Rights.** A seller reads their own. `team.view` reads results, never a talk or an answer.
  `leads.manage` gives a lesson, three waiting at a time.
- These are practice results, never an official score of a person.
- **The screens** (`app/ask-dipak/practice/`) lie over the app at `/ask-dipak?practice=<screen>`:
  `today`, `mine` (an owner's own practice, from the team's page), `test`, `buyers`, `score`, `heard`, `team`, `person`, `give`. Where buyers can't be
  used, the screen says so and offers a lesson. Try them with made-up people at
  `/review-fixture/ask-dipak?practice=today` (`&role=owner` for the team, `&talk=1` for a talk).
