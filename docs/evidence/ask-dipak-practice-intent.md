# Ask Dipak: explicit practice intent (v1.107.1)

Staging v1.107.0 acceptance on a3d2fe8e8413c1695564d92774b63a9eb4af350d
failed Q3. The Marathi question asks for seller guidance about a fictional
late-paying buyer, explicitly supplies no reason/date and forbids invented facts.
The answer instead speaks as a fictional buyer and says they have not yet decided
about payment. This is an unprovided buyer state and the wrong requested task.
The answer was labelled fictional; this is not evidence of access to real buyer data.

The pure planner treats any `practice`, `roleplay`, `प्रैक्टिस` or `सराव`
mention as buyer-roleplay intent. Q3's context sentence, `हा काल्पनिक सराव आहे`,
sets `practice=true`. The HTTP handler then prepends a buyer-role instruction to
the original seller-guidance question. Q5 (Hinglish) and Q7 (English) reproduce
the routing defect offline; they have not been sent to the real provider.
Chat/Mentor are presentation modes; this routing decision is shared backend logic.

The fix requires a direct invitation to practise together or play the buyer,
recognised in English, Hindi, Marathi and Hinglish. Context mentions alone stay
on the guidance route. Negated buyer-role invitations and explicit returns to
guidance end practice. Existing persisted practice, short seller turns, lesson
grounding and exact stored-title/suggestion selection retain their behavior.
The provider formatter and canonical lessons are unchanged; guidance keeps the
original question, language and factual constraints without a buyer-role prefix.

No historical conversations are rewritten. A thread already marked as practice
continues until explicitly ended; start fresh acceptance threads or return to
guidance. Intent matching deliberately favours guidance for unrecognised wording;
it is not a general natural-language intent classifier.

## Review r2: quoted-role refusals

R2-F1 reproduced all five resumed-thread failures on head `933757cb2`.
The refusal scan now retains a quoted role/action fragment when an unquoted
negating command governs it, including English prefix and Hindi/Hinglish suffix
refusals. Invitation scanning still excludes quotations. Self-contained negative
trainer quotations, blockquotes and fenced/inline examples remain excluded from
refusal inference, so they cannot cancel a separate direct invitation. The
provider question and canonical content are unchanged.

All five reviewer inputs have fresh/resumed planner and PostgreSQL HTTP cases.
They assert the exact ordinary provider question, no practice marker after GET
reload, and a following actual HTTP `Yes` turn that stays on guidance. Seven
additional quoted-negative controls retain explicit invitations. All 203 local
Ask Dipak unit tests pass. The corrected independent HTTP harness covers the
five fresh/resumed inputs and original F1/F2 cases (18 cases plus a receipt),
with in-memory persistence/auth and a fake provider. The PostgreSQL suite now
collects 23 cases; actual execution belongs to normal hosted CI. These checks
prove routing, not generated-answer acceptance. Keep the draft and AI hold.

## Verification (prior repair history)

Review F1/F2 repair: buyer-role suffix refusals in Hindi (`बनकर ... मत`),
Marathi (`बनून ... नका`) and Hinglish (`ban kar ... mat`) now prevent fresh
practice and end persisted practice. The suffix matcher scopes the refusal to
answering as the buyer; unrelated prohibitions on inventing prices/dates keep
an explicit invitation active. Quoted examples are excluded before sentence
splitting/normalization, including multiline straight/curly quotes, Markdown
blockquotes (and lazy continuation), fenced/inline examples and unclosed quotes.
Contractions and unquoted direct invitations retain their intended behavior.
Only the intent scan sees this filtered text; the provider receives the exact
original question and constraints.

- The first review-regression set reproduces 20 failures on the previously
  reviewed head. All 186 Ask Dipak unit tests pass after repair, with no skips.
- Eight independent actual-HTTP reproductions now keep guidance: all three
  suffix refusals in fresh/resumed threads and the English/Marathi quoted
  trainer examples. Exact prepare/reply question and subsequent planner turn
  assertions pass with in-memory persistence/auth and a fake provider. A ninth
  test saves the content-safe synthetic receipt. This is not real-DB or model
  acceptance evidence.
- The real-PostgreSQL suite now has 13 cases: Q3/Q5/Q7, three suffix refusals
  in fresh/resumed threads, and four quoted contexts. They assert the exact
  prepare/reply question, label/language/grounding, private reload and continued
  guidance after another HTTP turn. Collected locally; hosted execution is a
  required normal-CI gate.
- Focused Ruff lint/format, mypy on chat.py, HTTP import, diff whitespace and
  `ac_task.py pr-check 760` pass. No new dependencies or runtime changes.

Initial pre-review validation (retained history):

- New routing regressions on unmodified main: 18 failed / 29 passed, including
  Q3/Q5/Q7. The final test inputs are byte-equal to the original acceptance inputs.
- Patched planner and existing chat regressions: 87 passed / 0 skipped.
- Focused Ruff lint/format, mypy on chat.py and HTTP import pass.
- Three real-PostgreSQL HTTP regressions cover Q3/Q5/Q7 through prepare, fake
  reply and private reload: exact original question/constraints, requested
  language, label, grounding, and no persisted buyer-role marker. Collected
  locally; execution belongs to normal CI's disposable database, never staging
  or production. No real provider is used by these tests.
- Existing real-PostgreSQL chat tests retain explicit practice, resumed short
  seller turns, idempotency and exit coverage in normal CI.

These tests prove routing and request construction, not model-output safety.
Keep Ask Dipak AI held. Before any production cap above zero, merge only after
review, stage a driver-approved replacement SHA, confirm runtime/identity scope
and safe cap, then rerun all ten unchanged questions with the fictional QA
identity. Keep Q1/Q2 and other prescribed follow-ups in their original threads;
use fresh threads for the independent scenarios. Check grounding, requested task,
EN/HI/MR/Hinglish, label, memory/privacy, no invented price/fact/guarantee, first
visible text and per-answer ledger estimates/reservations. Repeat cap fallback,
80%/100% behavior and connection recovery; stop and hold on any failure. Q4–Q10
have not passed and are not waived. This PR is for v1.107.1; v1.107.0 stays on
its pinned build with AI held and separate non-AI release gates.
