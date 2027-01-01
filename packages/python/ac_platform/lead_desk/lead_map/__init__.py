"""The map: where a company's leads, customers and other companies are.

- ``gazetteer``: a typed city read as one place on earth, or as none. Pure.
- ``read``: the places with their counts, and who is in one of them.
- ``http``: what the app reads (``/v1/lead-desk/map``).

No table of its own and nothing is asked outside: ``places.tsv`` is built once from public
lists (scripts/map). A city nobody can place is counted and said so, never put somewhere.
"""
