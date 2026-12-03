# Ask Dipak private thread context — issue694

The chat API previously supplied only the current question and retrieved lessons
to the optional mentor provider. This slice supplies the already seller/workspace
scoped thread, so an admitted model can interpret follow-ups. It changes no
canonical lessons, stored history, UI or API response schema and activates no
provider. Production has no Ask Dipak route/key; no live intelligence improvement
is claimed from this source change.

`ask_dipak.memory.context_for` retains up to12 recent messages within16,000
serialized UTF-8 bytes, with6,000 bytes of older verbatim excerpts and explicit
omission counts. The complete context stays below24,000 bytes. Large messages
keep their opening and ending, mark excerpts and preserve the latest correction.
This is deliberately lossy extractive summarization, not semantic/model-generated
memory. Older details may be omitted; the prompt asks for clarification when needed.
The immutable transcript remains unchanged, including complete original messages.

Only user/assistant text enters context. Row IDs, request IDs, person/workspace IDs,
timestamps, sources and arbitrary metadata do not enter the model payload. History
is JSON data within one user request, never new system/tool instructions. The
system prompt treats previous assistant text as unverified drafts, user statements
as unverified facts, and grants no access to calls, leads or other threads. The
current request and serialized bounded memory are both bound to admission. The
existing request digest rejects swapping memory after planning before key access.

Coverage added:

- Multi-turn question/prior-answer context, older summary, chronological order,
  multilingual/escaped JSON byte bounds, corrections, metadata exclusion and role
  injection boundary. These prove request construction, not a live model's quality.
- Real migrated PostgreSQL chat endpoint with mocked mentor: correct own-thread
  history, new-thread isolation, cross-account read/write denial before provider,
  retry exactly once and saved rendered replies.
- Existing five normalized provider transports now assert synthetic history reaches
  their payload while internal lesson locks stay server-side. Admission rejects a
  changed history payload without opening a key or writing a paid attempt.
- Existing no-key, hold, budget reservation, unknown usage, route retirement,
  library revision and rate-limit regressions remain unchanged and required.

Validation status and exact CI/source pins live in
`/home/acdev/orch/out/ask-dipak-ai/PR-READY.md` on ac when green. This is a
backend-only slice; baseline screenshots show released232d903e, not this branch.
No screenshot is claimed as proof of new model behavior. All model HTTP tests use
synthetic adapters on disposable hosted-runner PostgreSQL. No paid provider test,
staging deployment, device acceptance or production release is represented.

Still required as separate reviewed slices: durable user-turn commit and provider
call outside the API transaction, streaming isolated worker/executor/API/client,
Stop/disconnect reconciliation, instant stored answers, Markdown/mobile polish,
latest tested Claude route and per-day cap readiness, authorized call/lead context.
No provider/key entry or live spend is authorized for the worker. The driver reviews
this PR before the next slice; never self-merge.
