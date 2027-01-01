# From an Instagram reel to a paid order

**Off by default.** An owner or admin maps a connected account and reel to one shop item. Each item has an approved name, INR amount, delivery terms, optional trust answer, optional Hinglish and Marathi wording and a public HTTPS checkout. There is no default shop, price or URL. The environment AI switch, organisation’s Instagram Auto mode, business profile, price permission and Page connection must also be on to sell. Suggest mode stays manual. [Review twenty conversations](instagram-review.md) before enabling.

1. **Start once.** Use the current keyword rule for one private invitation. Wait for a real reply. A view, a click and a comment give no permission for another DM. No Live comments. Meta allows [one reply within seven days](https://www.postman.com/meta/instagram/request/swd3blx/private-replies) on regular media.
2. **Understand the request.** In the existing AI runner a constrained set of English, Hinglish and Marathi intents selects approved words. It asks what’s needed, answers price, delivery and trust questions, and identifies itself. It cannot generate discounts, urgency, reviews or shipping promises. No external model writes a shop answer. Requests outside the supported wording go to a seller. A stop ends automation. Human requests, complaints and payment claims use the existing Chats handoff.
3. **Offer the right item.** Match one replied-to comment in the past seven days, since setup, by organisation, account, lead and the private message’s actual recipient. Unmapped and ambiguous chats on that account go to people. A buyer can ask for the link or accept its explicit offer. A bare yes never selects a product on its own. Recheck the conversation and catalogue before sending. Allow one order per lead in seven days.
4. **Check out.** The unguessable order URL shows the item, amount, terms and shop host. Only the button opens checkout and counts a tap. The shop must retain the appended `sx_order` reference. Editing the shop invalidates earlier links and follow-ups. Links close on verified payment or after seven days. No checkout credentials, buyer details or amounts come from the URL.
5. **Finish.** A shop owner or admin matches a settled receipt to that reference and exact INR amount. This audited confirmation is manual on this branch. It does not change the money ledger, commissions, lead stage or access. Thank once if still eligible. Without confirmation, ask once after two quiet hours between 10 am and 7 pm India time. No message after the buyer’s 24 hours, a newer turn, a seller’s intervention, a stop, disconnection or a disabled switch. Record attempts before sending. Never use [Human Agent](https://www.postman.com/meta/instagram/request/czb5sse/send-a-message-with-human-agent-tag) for automation.

## Pilot API

Use the signed-in Sales XRay owner or admin session and same-origin writes under `/v1/lead-desk`. Setup, reporting and reconciliation are API-only. Existing Chats handles the conversation.

- Read `GET /messaging/status` for the connected account UUID. Read `GET /instagram/shop` for the current revision. Save with `PUT /instagram/shop`. The example remains disabled. Never put credentials or signed payment URLs in these fields.
- Read `GET /instagram/reels?days=30` for the last 1–90 days by comment date. Asked counts retained keyword matches, opened counts read receipts for private replies, answered counts distinct matched comments with attributed assistant turns, tapped counts checkout button presses once per order and paid counts verified orders. A missing read receipt is unknown. Multiple comments can come from one person.
- After reconciling the shop receipt, `POST /instagram/orders/{sx_order}/paid` with `{"verified":true,"amount_rupees":329}` for a ₹329 order. A retry is harmless. A mismatched amount or an order without a tap is refused. A late receipt can count without causing a DM.

```json
{
  "revision": 1,
  "enabled": false,
  "items": [{
    "account": "00000000-0000-4000-8000-000000000001",
    "reel": "123456",
    "name": "Sample notebook",
    "rupees": 120,
    "delivery": "Delivery included.",
    "trust": "Check the shop name and total before paying.",
    "translations": {"mr": {"name": "वही", "delivery": "टपाल खर्च समाविष्ट आहे."}},
    "checkout": "https://shop.example.invalid/notebook"
  }]
}
```

For rollback, save the current revision with `enabled` false. Standard AI and comment rules are independent. Turn those off separately if all automation must stop. No migration or new service.
