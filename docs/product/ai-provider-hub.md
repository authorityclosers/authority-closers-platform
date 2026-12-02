# Unified AI provider hub: implementation status

Owner brief: one platform control panel for provider keys, models, routes and usage.
This change extends the existing `/sales-xray/providers` hub and key store. It is a
foundation for that brief; universal runtime routing is **not complete** and this
branch must not be presented as a finished staging release.

## Implemented

- Providers / Models / Routing / Usage in the existing admin page; previous engine,
  approved routes, benchmarks and public catalogue remain under Advanced tools.
- Anthropic, OpenAI, Gemini, xAI and OpenAI-compatible endpoint kinds. Compatibility
  presets include OpenRouter, Groq, Mistral and DeepSeek; custom HTTPS endpoints are
  supported. Discovery can return “manual” when the endpoint has no list API.
- A short synthetic connection test, with a five-minute credential/actor/model/URL
  bound receipt required for save. Testing uses provider tokens. Keys clear after
  save, never return in API responses, and display only their last four characters.
- New provider-only envelope encryption, fresh data key and nonces per credential,
  authenticated row/workspace/environment binding; read compatibility for legacy
  integration secrets. No automatic credential import or master-key rotation.
- Control-account + operations workspace + admin-host admission remains in place;
  mutation requires browser origin and recent sign-in. Write audit records carry
  ids and safe outcomes only. Body validation avoids default secret echoing.
- Custom requests pin a validated public IP, keep original TLS SNI and Host, reject
  private/mixed DNS, disable redirects/proxies, and bound responses and timeouts.
- Normalized text/tools/stream adapters, deterministic fallback on explicit
  retryable rejection, and an attempt-ledger protocol. Uncertain transports do not
  fall back. Fixed-source routes require their exact approved target.
- Additive migration 0168: immutable application route revisions and content-free
  attempt accounting; empty-only downgrade and all three backup/restore maps.
- Worker bridge for the existing Gemini text transports; saved-key lookup for
  call-data/lead replies, pointer reviews, partner facts and one-pass. Legacy
  requests remain exact while routing is disabled. This requires worker access to
  its environment's injected platform key, database and operations workspace.

## Required before runtime activation

Every feature must resolve and pin its route **before** consent/destination checks,
price quote/reservation, budget admission and start receipts. Its saved provider,
model and cost attribution must identify every actual attempt. Existing classic
broker children deliberately receive only narrowly scoped credentials; they need
an approved hub-aware launcher, not a new database secret copied into that child.

Therefore route edits are currently drafts. The bridge defaults to the existing
feature callback. Even its internal rollout switch refuses a changed provider or
model, preventing an accidental switch from mispricing old feature records. This
switch is not an activation recipe. Do not enable it on staging or production as
an alternative to completing the pre-admission integration.

Remaining: classic transcription/facts/report and native speech adapters; all
worker admission/launcher and attribution changes; full streaming cancellation
accounting; durable tests/discovery accounting; stored model refresh without
repasting a key; legacy/new ledger reconciliation; envelope rewrap/key ring;
source boundary CI enforcement; feature-specific synthetic integration and real
staging panel journeys. Ask Dipak remains the approved deterministic library,
with no additional AI call or content change.

Migration 0167 belongs to the unmerged Ask Dipak lane. Migration 0168 currently
follows released 0166. The release operator must reconcile the two heads and
backup contracts once the final release chain is known. Do not deploy parallel
heads by guessing their order.

## Verification

All tests/builds run on hosted GitHub runners, never on the production VPS.
Synthetic fixtures exist at `/review-fixture/ai-providers` in development only,
with `tab=models|routing|usage` and `empty=1`. They never contact a provider.
Full run results and exact tested pins live in the worker's `TEST-REPORT.md`.
