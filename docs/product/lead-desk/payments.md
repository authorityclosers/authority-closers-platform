# Confirmed payments and the Won rule

Owner, 19 Dec 2026: a sale should be marked only when the money has really come
in, checked by the product itself, from the app, the CLI and connected apps, in
any workspace.

Code: `packages/python/ac_platform/lead_desk/payments/`. Screens: Settings ›
Payments and the Payments line on a lead. Tables: `lead_desk_payments`,
`lead_desk_payment_accounts` (migration 0177).

## What counts as money received

| Where it comes from                                        | State                      | Counts for Won                              |
| ---------------------------------------------------------- | -------------------------- | ------------------------------------------- |
| Razorpay's signed webhook, live mode                       | confirmed                  | yes                                         |
| An owner, admin or manager records it, or presses Received | confirmed                  | yes                                         |
| A seller, an API key, an AI app or the CLI reports it      | waiting                    | no, until Razorpay or a manager confirms it |
| Razorpay test mode                                         | confirmed, marked Test     | never                                       |
| Refunded                                                   | confirmed, less the refund | only what is left                           |

Reporting a payment needs the key permission `payments:write`, which only an
organisation's own key can hold. A bot's key without it can move leads and read
payments, but not report one. The reference may be the bank's UTR or Razorpay's own
`pay_...` id.

An API key can never confirm a payment, choose its lead, or change the rule.
One narrow case links a lead: an app, or a seller on their own lead, that reports the
exact reference and amount of a Razorpay payment still without a lead says whose it is;
Razorpay already proved the money.
That includes an organisation's own admin key: those three admin actions are for
operators only.

## The rule (Settings › Payments)

- **Who needs a confirmed payment before Won:** nobody (the default, as before),
  apps, or everyone.
- **Mark Won when the money arrives** (off by default).
- **Smallest payment that counts as a sale.** A lead's payments are added up.

A refund after Won is taken off what the lead paid and noted in its history. The lead stays
Won with its deal amount until a person changes it.

Every workspace starts with nothing changed. The check is in
`payments/rule.py` and every way into Won calls it: the stage sheet, the API,
the MCP, the CLI and imports by an app.

## Connecting Razorpay

Settings › Payments › Connect Razorpay gives a webhook address and a secret. The
owner pastes both in Razorpay and ticks `payment.captured`, `payment_link.paid`,
`order.paid` and `refund.processed`. No Razorpay key is asked for or kept; the
webhook secret is sealed with `AC_LEAD_DESK_TOKEN_KEY`.

Each payment finds its lead by, in order: the lead's id or external id in the
notes; the payment link's reference or the order's receipt; the buyer's phone;
an email only one lead has. With none of these it waits under "No lead" for
someone to choose.

## From the CLI, the API and AI apps

```bash
sx payments                          # what was paid, newest first
sx payments LEAD_ID                  # one lead
sx payments --view waiting           # to check
sx paid LEAD_ID 199 --ref UTR123     # report it; a manager or Razorpay confirms
sx stage LEAD_ID won --amount 199
```

- `GET /v1/api/payments?lead_id=&view=all|waiting|no_lead`
- `POST /v1/api/leads/{lead_id}/payments`
- MCP: `list_payments`, `add_payment` (an organisation's key only); `move_stage` takes `amount`

A Won refused for lack of money answers `payment_missing` and says what is
short.

## Not built

Matching bank statements by UTR, making payment links, and alerts when a
payment arrives.

## Not in the phone apps yet

Payments show on the website only (`app/leads/payments-here.ts`). In the iPhone
and Android apps Settings has no Payments, a lead shows and records none, and the
history, Search and Activity leave out what a payment wrote. The Won sheet fills in no
amount there and says only that Won is locked. No payment can be sent from the apps
either: every payment request stops in `app/settings/payments-client.ts`, whatever
screen asks. Before they show there, the apps'
privacy answers at Apple and Google Play must name this data.

## When something is deleted

Deleting a lead keeps its payments for the business's accounts, without the
payer's phone, email, the note and the link to the lead. A payment that never
found a lead loses its phone and email too when either is the deleted lead's (an
email another lead still has stays until that lead goes). The reference stays, so
the bank or Razorpay could still say who paid. Deleting a whole workspace deletes
its payments and Razorpay connections too
([account deletion](../identity/account-deletion.md)).
