"""Your market: who else sells what a company sells, what changed in its trade this week, and
what its people say when a customer names another company.

Off for every company until staff turn it on (``org.set_market_watch``). Every fact shows
where it stands and on which day; what has no source is not kept.

- ``rules``: what a found fact must pass before anybody sees it. Pure.
- ``maker``: the one AI company it may ask, and the web search that comes with it.
- ``store``: each company's own pages, in the knowledge store; looks and their cost, in the
  audit log. No table of its own.
- ``runner``: the looks, one at a time, under three limits.
- ``http``: what the app reads and changes.
"""
