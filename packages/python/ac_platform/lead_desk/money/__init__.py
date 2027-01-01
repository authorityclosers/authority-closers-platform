"""Money to collect: what a company's customers still owe it (owner's order, 26 Dec 2026).

- ``sheet``: an outstanding list as the company has it (Excel, CSV, Tally), read row by row.
- ``book``: who owes what, what came in, the promised day; rights and history.
- ``remind``: the kind words on WhatsApp, by hand or by the ladder a manager switched on.
- ``http``: ``/v1/lead-desk/money``.

No money goes through Sales XRay: a customer pays the company's own UPI address and a person
says when it came in, or pays by a link of its own Razorpay, which says so itself (``razorpay``).
"""
