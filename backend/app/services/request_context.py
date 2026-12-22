from __future__ import annotations

from contextvars import ContextVar


current_visitor: ContextVar[str | None] = ContextVar("ortayol_visitor", default=None)  # daily hash of the address
current_session: ContextVar[str | None] = ContextVar("ortayol_session", default=None)
