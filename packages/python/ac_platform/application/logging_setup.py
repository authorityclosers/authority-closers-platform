"""What a service process writes to its output, which the server's journal keeps.

Python's own loggers get one line with the time (UTC), level, logger name and message.
Only the app's loggers go down to the chosen level. Every library stays at WARNING: at
INFO the HTTP client writes each address in full, and an address can carry a token.
Lines below WARNING go to stdout and the rest to stderr, so the journal's priority still
tells them apart. The structured loggers keep their own format, at the same level.
"""

from __future__ import annotations

import logging
import sys
import time

import structlog

_APP_LOGGERS = "ac_platform"
_OUTPUT = "ac-platform-output"


def configure_logging(level: str = "INFO") -> None:
    """Call at the start of a service process. Called again, it only sets the level.

    An unknown level name counts as INFO: a wrong setting must not stop a service.
    """

    chosen = logging.getLevelNamesMapping().get(level.strip().upper(), logging.INFO)
    root = logging.getLogger()
    if _OUTPUT not in {handler.name for handler in root.handlers}:
        formatter = logging.Formatter(
            "%(asctime)s %(levelname)s %(name)s %(message)s", "%Y-%m-%dT%H:%M:%SZ"
        )
        formatter.converter = time.gmtime
        lines = logging.StreamHandler(sys.stdout)
        lines.addFilter(lambda record: record.levelno < logging.WARNING)
        problems = logging.StreamHandler(sys.stderr)
        problems.setLevel(logging.WARNING)
        for handler in (lines, problems):
            handler.name = _OUTPUT
            handler.setFormatter(formatter)
            root.addHandler(handler)
    logging.getLogger(_APP_LOGGERS).setLevel(chosen)
    structlog.configure(wrapper_class=structlog.make_filtering_bound_logger(chosen))


__all__ = ["configure_logging"]
