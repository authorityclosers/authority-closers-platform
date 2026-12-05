# Google start duplication investigation (SX-16)

At base ea7f33de9, AccountAuth starts browser OAuth only from the provider button.
The mount effect fetches configuration, not `/v1/auth/google/start`. Its
synchronous `inFlight` ref stops a second click before the async fresh-policy
request returns. A usable popup receives one start navigation; the alternative
redirect path runs only without that popup. Native sign-in has its own POST
endpoint and does not also run the browser start after success.

Add a regression for both browser modes under StrictMode: two rapid clicks while
the fresh-policy read is held, rerender before resolving it, then rerender after
navigation. Each mode opens at most one window and navigates to the Google start
exactly once. All 40 AccountAuth tests pass locally under low CPU/IO priority.

This does not establish the cause of the reported production duplicate. The
worker cannot read production request logs or the affected account's session
activity. No OAuth flow was started against Google during this investigation.
The server redirects and host routing were inspected; no redirect to the start
route itself was found. A sanitized two-request record (timestamps, host, status,
initiator, and whether query flow IDs match) is needed to distinguish an actual
double start from proxy/browser retries or two deliberate attempts. Never include
OAuth state, authorization codes, cookies, passwords or tokens in that record.

No behavior change or speculative auth fix is included. This PR preserves the
requested regression coverage while the reported incident remains unconfirmed.
