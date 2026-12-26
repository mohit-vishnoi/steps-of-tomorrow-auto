"""Bidirectional Main <-> Backup Gemini API key manager with automatic quota failover."""

from __future__ import annotations

import os
import threading
from typing import Sequence

from google import genai

_QUOTA_OR_KEY_TOKENS = (
    "429",
    "resource_exhausted",
    "quota",
    "rate limit",
    "rate_limit",
    "too_many_requests",
    "per day",
    "daily",
    "requestsperday",
    "limit: 0",
    "api_key_invalid",
    "api key not valid",
    "permission_denied",
    "billing",
    "expired",
    "401",
    "403",
    "503",
    "unavailable",
    "overloaded",
)

_FATAL_AUTH_TOKENS = (
    "api_key_invalid",
    "api key not valid",
    "permission_denied",
    "401",
    "403",
)


def _split_key_values(raw: str) -> list[str]:
    out: list[str] = []
    for part in str(raw or "").replace("\r", "\n").replace(",", "\n").split("\n"):
        cleaned = part.strip()
        if cleaned:
            out.append(cleaned)
    return out


class GeminiKeyManager:
    """Thread-safe pool supporting automatic bidirectional switching between MAIN and BACKUP keys."""

    def __init__(self, primary_key: str = "", backup_key: str = "") -> None:
        self._lock = threading.Lock()
        self.slots: list[tuple[str, str]] = []
        seen: set[str] = set()

        def _append_group(vals: Sequence[str], prefix: str) -> None:
            for idx, val in enumerate(vals):
                if not val or val in seen:
                    continue
                seen.add(val)
                label = prefix if idx == 0 else f"{prefix}_{idx + 1}"
                self.slots.append((label, val))

        prim_vals = _split_key_values(primary_key or os.environ.get("GEMINI_API_KEY", ""))
        bak_vals = _split_key_values(
            backup_key
            or os.environ.get("GEMINI_API_KEY_BACKUP", "")
            or os.environ.get("BACKUP_GEMINI_API_KEY", "")
        )
        _append_group(prim_vals, "MAIN")
        _append_group(bak_vals, "BACKUP")

        self._active_idx = 0
        self._clients: dict[tuple[str, int], genai.Client] = {}

    @property
    def has_any(self) -> bool:
        return bool(self.slots)

    @property
    def count(self) -> int:
        return len(self.slots)

    def current_slot(self) -> tuple[str, str]:
        with self._lock:
            if not self.slots:
                return ("NONE", "")
            return self.slots[self._active_idx % len(self.slots)]

    def current_label(self) -> str:
        return self.current_slot()[0]

    def current_key(self) -> str:
        return self.current_slot()[1]

    def summary(self) -> str:
        if not self.slots:
            return "NONE"
        return "+".join(lbl for lbl, _ in self.slots)

    def get_client(self, timeout_ms: int = 60_000) -> genai.Client:
        label, key = self.current_slot()
        if not key:
            raise RuntimeError("No Gemini API key configured (MAIN or BACKUP).")
        cache_k = (key, int(timeout_ms))
        with self._lock:
            client = self._clients.get(cache_k)
            if client is None:
                client = genai.Client(
                    api_key=key,
                    http_options={
                        "api_version": "v1beta",
                        "timeout": int(timeout_ms),
                        "retry_options": {"attempts": 1},
                    },
                )
                self._clients[cache_k] = client
            return client

    @staticmethod
    def is_fatal_auth_error(exc: Exception | str) -> bool:
        low = str(exc).lower()
        return any(tok in low for tok in _FATAL_AUTH_TOKENS)

    @staticmethod
    def is_daily_quota_error(exc: Exception | str) -> bool:
        low = str(exc).lower()
        return any(tok in low for tok in ("per day", "daily", "requestsperday", "limit: 0"))

    @staticmethod
    def is_switchable_error(exc: Exception | str) -> bool:
        low = str(exc).lower()
        return any(tok in low for tok in _QUOTA_OR_KEY_TOKENS)

    def rotate_on_error(self, exc: Exception | str, reason: str = "", force: bool = False) -> bool:
        """Flip active key (MAIN -> BACKUP, and BACKUP -> MAIN) whenever the active key fails."""
        if not force and not self.is_switchable_error(exc):
            return False
        with self._lock:
            if len(self.slots) < 2:
                return False
            old_label = self.slots[self._active_idx][0]
            self._active_idx = (self._active_idx + 1) % len(self.slots)
            new_label = self.slots[self._active_idx][0]
        ctx = f" [{reason}]" if reason else ""
        print(f"GEMINI_KEY_SWITCH: {old_label} -> {new_label}{ctx} | err={str(exc)[:140]}")
        return True


_GLOBAL_KEYRING_LOCK = threading.Lock()
_GLOBAL_KEYRING: GeminiKeyManager | None = None


def configure_keyring(primary_key: str = "", backup_key: str = "") -> GeminiKeyManager:
    global _GLOBAL_KEYRING
    with _GLOBAL_KEYRING_LOCK:
        _GLOBAL_KEYRING = GeminiKeyManager(primary_key=primary_key, backup_key=backup_key)
        return _GLOBAL_KEYRING


def get_keyring(primary_key: str = "", backup_key: str = "") -> GeminiKeyManager:
    global _GLOBAL_KEYRING
    with _GLOBAL_KEYRING_LOCK:
        if _GLOBAL_KEYRING is None:
            _GLOBAL_KEYRING = GeminiKeyManager(primary_key=primary_key, backup_key=backup_key)
            return _GLOBAL_KEYRING
        if primary_key and primary_key.strip() and primary_key.strip() not in {k for _, k in _GLOBAL_KEYRING.slots}:
            _GLOBAL_KEYRING = GeminiKeyManager(primary_key=primary_key, backup_key=backup_key)
        return _GLOBAL_KEYRING
