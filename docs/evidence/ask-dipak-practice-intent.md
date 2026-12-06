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

## Verification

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
