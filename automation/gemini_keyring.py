"""Multi-provider API key manager with cyclic Main <-> Backup <-> Meta Llama 4 failover."""

from __future__ import annotations

import json
import os
import re
import threading
from dataclasses import dataclass
from typing import Any, Sequence

import requests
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
    "invalid_api_key",
    "invalid api key",
    "unauthorized",
    "permission_denied",
    "billing",
    "insufficient_quota",
    "credit",
    "expired",
    "401",
    "402",
    "403",
    "503",
    "unavailable",
    "overloaded",
    "timeout",
    "timed out",
)

_FATAL_AUTH_TOKENS = (
    "api_key_invalid",
    "api key not valid",
    "invalid_api_key",
    "invalid api key",
    "permission_denied",
    "unauthorized",
    "401",
    "403",
)

LLAMA_PROVIDER_PRESETS: dict[str, dict[str, Any]] = {
    "meta": {
        "name": "Meta Llama API",
        "base_url": "https://api.llama.com/compat/v1",
        "models": [
            "Llama-4-Maverick-17B-128E-Instruct-FP8",
            "Llama-4-Scout-17B-16E-Instruct-FP8",
        ],
    },
    "groq": {
        "name": "Groq Open Models / Llama 4",
        "base_url": "https://api.groq.com/openai/v1",
        "models": [
            "openai/gpt-oss-120b",
            "qwen/qwen3.8-27b",
            "openai/gpt-oss-20b",
            "meta-llama/llama-4-maverick-17b-128e-instruct",
        ],
    },
    "openrouter": {
        "name": "OpenRouter Llama 4",
        "base_url": "https://openrouter.ai/api/v1",
        "models": [
            "meta-llama/llama-4-maverick:free",
            "meta-llama/llama-4-scout:free",
            "meta-llama/llama-4-maverick",
            "meta-llama/llama-4-scout",
        ],
    },
    "cerebras": {
        "name": "Cerebras Llama 4",
        "base_url": "https://api.cerebras.ai/v1",
        "models": [
            "llama-4-scout-17b-16e-instruct",
            "llama-4-maverick-17b-128e-instruct",
        ],
    },
    "github": {
        "name": "GitHub Models Llama 4",
        "base_url": "https://models.github.ai/inference",
        "models": [
            "meta/Llama-4-Maverick-17B-128E-Instruct-FP8",
            "meta/Llama-4-Scout-17B-16E-Instruct-FP8",
        ],
    },
    "huggingface": {
        "name": "HuggingFace Router Llama 4",
        "base_url": "https://router.huggingface.co/v1",
        "models": [
            "meta-llama/Llama-4-Maverick-17B-128E-Instruct",
            "meta-llama/Llama-4-Scout-17B-16E-Instruct",
        ],
    },
}


class LlamaApiError(RuntimeError):
    """Structured OpenAI-compatible Llama API error with HTTP status."""

    def __init__(self, status_code: int, message: str) -> None:
        self.status_code = int(status_code)
        super().__init__(f"HTTP {self.status_code}: {message}")


@dataclass(frozen=True)
class TextTarget:
    slot_label: str
    provider: str  # "gemini" or "llama"
    api_key: str
    model: str
    base_url: str = ""
    backend_name: str = ""


def _split_key_values(raw: str) -> list[str]:
    out: list[str] = []
    for part in str(raw or "").replace("\r", "\n").replace(",", "\n").split("\n"):
        cleaned = part.strip()
        if cleaned:
            out.append(cleaned)
    return out


def detect_llama_provider(api_key: str, base_url_override: str = "") -> tuple[str, str, list[str]]:
    """Infer provider backend, normalized OpenAI-compat base URL, and default Llama 4 models."""
    key = str(api_key or "").strip()
    override = str(base_url_override or os.environ.get("LLAMA_BASE_URL", "")).strip().rstrip("/")
    if override.endswith("/chat/completions"):
        override = override[: -len("/chat/completions")].rstrip("/")

    env_model = str(os.environ.get("LLAMA_MODEL", "")).strip()

    def _with_env_model(models: Sequence[str]) -> list[str]:
        out = [env_model] if env_model else []
        for m in models:
            if m and m not in out:
                out.append(m)
        return out

    low_url = override.lower()
    if override:
        for pid, cfg in LLAMA_PROVIDER_PRESETS.items():
            if pid in low_url or (pid == "github" and "github.ai" in low_url):
                return pid, override, _with_env_model(cfg["models"])
        return "custom", override, _with_env_model(LLAMA_PROVIDER_PRESETS["meta"]["models"])

    if key.startswith("gsk_"):
        cfg = LLAMA_PROVIDER_PRESETS["groq"]
        return "groq", str(cfg["base_url"]), _with_env_model(cfg["models"])
    if key.startswith("sk-or-"):
        cfg = LLAMA_PROVIDER_PRESETS["openrouter"]
        return "openrouter", str(cfg["base_url"]), _with_env_model(cfg["models"])
    if key.startswith("csk-"):
        cfg = LLAMA_PROVIDER_PRESETS["cerebras"]
        return "cerebras", str(cfg["base_url"]), _with_env_model(cfg["models"])
    if key.startswith(("github_pat_", "ghp_", "gho_", "ghs_", "ghu_")):
        cfg = LLAMA_PROVIDER_PRESETS["github"]
        return "github", str(cfg["base_url"]), _with_env_model(cfg["models"])
    if key.startswith("hf_"):
        cfg = LLAMA_PROVIDER_PRESETS["huggingface"]
        return "huggingface", str(cfg["base_url"]), _with_env_model(cfg["models"])

    # Meta official Llama API (LLM|... or bare key from llama.developer.meta.com)
    cfg = LLAMA_PROVIDER_PRESETS["meta"]
    return "meta", str(cfg["base_url"]), _with_env_model(cfg["models"])


def extract_json_object(raw_text: str) -> Any:
    """Parse JSON cleanly even when wrapped in markdown code fences or prose."""
    txt = str(raw_text or "").strip()
    if not txt:
        raise ValueError("Empty JSON response text")
    if txt.startswith("```"):
        txt = re.sub(r"^```(?:json)?\s*|\s*```$", "", txt, flags=re.IGNORECASE | re.DOTALL).strip()
    try:
        return json.loads(txt)
    except json.JSONDecodeError:
        start = txt.find("{")
        end = txt.rfind("}")
        if start != -1 and end > start:
            return json.loads(txt[start : end + 1])
        raise


def gemini_tools_to_openai(tools: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """Convert Gemini interaction function definitions to OpenAI chat tool format."""
    converted: list[dict[str, Any]] = []
    for t in tools:
        if not isinstance(t, dict):
            continue
        if t.get("type") == "function" and isinstance(t.get("function"), dict):
            converted.append(t)
            continue
        name = str(t.get("name", "")).strip()
        if not name:
            continue
        params = t.get("parameters") if isinstance(t.get("parameters"), dict) else {"type": "object", "properties": {}}
        converted.append(
            {
                "type": "function",
                "function": {
                    "name": name,
                    "description": str(t.get("description", "")),
                    "parameters": params,
                },
            }
        )
    return converted


def call_llama_chat_completion(
    *,
    api_key: str,
    model: str,
    messages: list[dict[str, Any]],
    base_url: str = "",
    json_mode: bool = False,
    tools: list[dict[str, Any]] | None = None,
    temperature: float = 0.4,
    timeout_sec: float = 90.0,
) -> dict[str, Any]:
    """Execute an OpenAI-compatible Meta Llama 4 / aggregator chat completion call."""
    backend_id, resolved_base, _ = detect_llama_provider(api_key, base_url_override=base_url)
    endpoint = f"{resolved_base.rstrip('/')}/chat/completions"

    headers: dict[str, str] = {
        "Authorization": f"Bearer {api_key.strip()}",
        "Content-Type": "application/json",
    }
    if backend_id == "github":
        headers["Accept"] = "application/vnd.github+json"
    elif backend_id == "openrouter":
        headers["HTTP-Referer"] = "https://github.com/mohit-vishnoi/steps-of-tomorrow-auto"
        headers["X-Title"] = "Steps of Tomorrow Studio"

    body: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
    }
    if json_mode:
        body["response_format"] = {"type": "json_object"}
    if tools:
        body["tools"] = tools
        body["tool_choice"] = "auto"

    def _post(req_body: dict[str, Any]) -> requests.Response:
        return requests.post(endpoint, headers=headers, json=req_body, timeout=timeout_sec)

    resp = _post(body)
    # Some OpenAI-compat backends reject response_format when paired with tools or custom prompts.
    if resp.status_code == 400 and "response_format" in body and "response_format" in resp.text.lower():
        retry_body = dict(body)
        retry_body.pop("response_format", None)
        resp = _post(retry_body)

    if not resp.ok:
        raise LlamaApiError(resp.status_code, resp.text[:400])

    try:
        data = resp.json()
    except ValueError as exc:
        raise LlamaApiError(502, f"Non-JSON response from {endpoint}: {resp.text[:200]}") from exc

    choices = data.get("choices") if isinstance(data, dict) else None
    if not choices or not isinstance(choices, list):
        raise LlamaApiError(502, f"Missing choices in Llama response: {str(data)[:240]}")

    msg = choices[0].get("message") or {}
    content = msg.get("content")
    if isinstance(content, list):
        text = "".join(str(part.get("text", "")) for part in content if isinstance(part, dict))
    else:
        text = str(content or "")

    raw_tool_calls = msg.get("tool_calls") or []
    parsed_calls: list[dict[str, Any]] = []
    for tc in raw_tool_calls:
        if not isinstance(tc, dict):
            continue
        fn = tc.get("function") or {}
        name = str(fn.get("name") or "").strip()
        raw_args = fn.get("arguments") or "{}"
        if isinstance(raw_args, dict):
            args_dict = raw_args
        else:
            try:
                args_dict = json.loads(str(raw_args))
            except ValueError:
                args_dict = {}
        if name:
            parsed_calls.append(
                {
                    "id": str(tc.get("id") or f"call_{len(parsed_calls) + 1}"),
                    "name": name,
                    "arguments": args_dict if isinstance(args_dict, dict) else {},
                    "raw_arguments": raw_args if isinstance(raw_args, str) else json.dumps(args_dict, ensure_ascii=False),
                }
            )

    return {
        "text": text.strip(),
        "tool_calls": parsed_calls,
        "message": msg,
        "model": str(data.get("model") or model),
        "backend": backend_id,
    }


class GeminiKeyManager:
    """Thread-safe cyclic key pool across Gemini (MAIN <-> BACKUP) and Meta Llama 4 (LLAMA)."""

    def __init__(
        self,
        primary_key: str = "",
        backup_key: str = "",
        llama_key: str = "",
    ) -> None:
        self._lock = threading.Lock()
        # Gemini-only slots (used for genai.Client, TTS, Audio Transcription)
        self.slots: list[tuple[str, str]] = []
        # Full cyclic text-generation pool: list of (label, provider, key, base_url, default_models, backend_name)
        self._text_slots: list[tuple[str, str, str, str, list[str], str]] = []
        seen_gemini: set[str] = set()
        seen_llama: set[str] = set()

        def _append_gemini_group(vals: Sequence[str], prefix: str) -> None:
            for idx, val in enumerate(vals):
                if not val or val in seen_gemini:
                    continue
                seen_gemini.add(val)
                label = prefix if idx == 0 else f"{prefix}_{idx + 1}"
                self.slots.append((label, val))
                self._text_slots.append((label, "gemini", val, "", [], "Google Gemini"))

        def _append_llama_group(vals: Sequence[str], prefix: str) -> None:
            for idx, val in enumerate(vals):
                if not val or val in seen_llama:
                    continue
                seen_llama.add(val)
                backend_id, base_url, models = detect_llama_provider(val)
                label = prefix if idx == 0 else f"{prefix}_{idx + 1}"
                bname = str(LLAMA_PROVIDER_PRESETS.get(backend_id, {}).get("name") or f"Llama 4 ({backend_id})")
                self._text_slots.append((label, "llama", val, base_url, models, bname))

        prim_vals = _split_key_values(primary_key or os.environ.get("GEMINI_API_KEY", ""))
        bak_vals = _split_key_values(
            backup_key
            or os.environ.get("GEMINI_API_KEY_BACKUP", "")
            or os.environ.get("BACKUP_GEMINI_API_KEY", "")
        )
        llama_vals = _split_key_values(
            llama_key
            or os.environ.get("LLAMA_API_KEY", "")
            or os.environ.get("META_LLAMA_API_KEY", "")
            or os.environ.get("LLAMA4_API_KEY", "")
        )
        _append_gemini_group(prim_vals, "MAIN")
        _append_gemini_group(bak_vals, "BACKUP")
        _append_llama_group(llama_vals, "LLAMA")

        self._active_idx = 0
        self._active_text_idx = 0
        self._clients: dict[tuple[str, int], genai.Client] = {}

    @property
    def has_any(self) -> bool:
        """True if at least one Gemini key is configured (for Gemini-specific TTS/Audio)."""
        return bool(self.slots)

    @property
    def has_llama(self) -> bool:
        return any(prov == "llama" for _, prov, *_ in self._text_slots)

    @property
    def has_any_text(self) -> bool:
        """True if at least one text provider (Gemini or Meta Llama 4) is configured."""
        return bool(self._text_slots)

    @property
    def count(self) -> int:
        """Count of Gemini keys (MAIN/BACKUP)."""
        return len(self.slots)

    @property
    def text_count(self) -> int:
        """Count of all cyclic text keys (MAIN + BACKUP + LLAMA)."""
        return len(self._text_slots)

    def current_slot(self) -> tuple[str, str]:
        with self._lock:
            if not self.slots:
                return ("NONE", "")
            return self.slots[self._active_idx % len(self.slots)]

    def current_label(self) -> str:
        return self.current_slot()[0]

    def current_key(self) -> str:
        return self.current_slot()[1]

    def current_text_slot(self) -> tuple[str, str, str]:
        with self._lock:
            if not self._text_slots:
                return ("NONE", "none", "")
            slot = self._text_slots[self._active_text_idx % len(self._text_slots)]
            return (slot[0], slot[1], slot[2])

    def current_text_label(self) -> str:
        return self.current_text_slot()[0]

    def summary(self) -> str:
        if not self.slots:
            return "NONE"
        return "+".join(lbl for lbl, _ in self.slots)

    def text_summary(self) -> str:
        if not self._text_slots:
            return "NONE"
        return "+".join(s[0] for s in self._text_slots)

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

    def get_client_for_key(self, key: str, timeout_ms: int = 60_000) -> genai.Client:
        if not key:
            raise RuntimeError("Empty Gemini API key.")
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

    def iter_text_targets(self, gemini_models: Sequence[str]) -> list[TextTarget]:
        """Build ordered failover targets across (slot x model) starting cleanly at active text slot."""
        with self._lock:
            n = len(self._text_slots)
            if n == 0:
                return []
            start = self._active_text_idx % n
            ordered_slots = [self._text_slots[(start + offset) % n] for offset in range(n)]

        max_gemini = len(gemini_models)
        max_llama = max((len(s[4]) for s in ordered_slots if s[1] == "llama"), default=0)
        max_tiers = max(max_gemini, max_llama, 1)

        targets: list[TextTarget] = []
        for tier in range(max_tiers):
            for lbl, prov, key, base_url, llama_models, bname in ordered_slots:
                if prov == "gemini":
                    if tier < len(gemini_models):
                        targets.append(
                            TextTarget(
                                slot_label=lbl,
                                provider="gemini",
                                api_key=key,
                                model=gemini_models[tier],
                                backend_name=bname,
                            )
                        )
                elif prov == "llama":
                    if tier < len(llama_models):
                        targets.append(
                            TextTarget(
                                slot_label=lbl,
                                provider="llama",
                                api_key=key,
                                model=llama_models[tier],
                                base_url=base_url,
                                backend_name=bname,
                            )
                        )
        return targets

    def activate_text_slot(self, slot_label: str) -> None:
        with self._lock:
            for i, s in enumerate(self._text_slots):
                if s[0] == slot_label:
                    self._active_text_idx = i
                    if s[1] == "gemini":
                        for gi, gs in enumerate(self.slots):
                            if gs[0] == slot_label:
                                self._active_idx = gi
                                break
                    break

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
        """Flip active Gemini key (MAIN <-> BACKUP) and sync text cursor."""
        if not force and not self.is_switchable_error(exc):
            return False
        with self._lock:
            if len(self.slots) < 2:
                return False
            old_label = self.slots[self._active_idx][0]
            self._active_idx = (self._active_idx + 1) % len(self.slots)
            new_label = self.slots[self._active_idx][0]
            for i, ts in enumerate(self._text_slots):
                if ts[0] == new_label:
                    self._active_text_idx = i
                    break
        ctx = f" [{reason}]" if reason else ""
        print(f"GEMINI_KEY_SWITCH: {old_label} -> {new_label}{ctx} | err={str(exc)[:140]}")
        return True

    def rotate_text_on_error(self, exc: Exception | str, reason: str = "", force: bool = False) -> bool:
        """Cyclically rotate text slot across MAIN -> BACKUP -> LLAMA -> MAIN."""
        if not force and not self.is_switchable_error(exc):
            return False
        with self._lock:
            if len(self._text_slots) < 2:
                return False
            old_label = self._text_slots[self._active_text_idx][0]
            self._active_text_idx = (self._active_text_idx + 1) % len(self._text_slots)
            new_slot = self._text_slots[self._active_text_idx]
            new_label = new_slot[0]
            if new_slot[1] == "gemini":
                for gi, gs in enumerate(self.slots):
                    if gs[0] == new_label:
                        self._active_idx = gi
                        break
        ctx = f" [{reason}]" if reason else ""
        print(f"AI_KEY_SWITCH: {old_label} -> {new_label}{ctx} | err={str(exc)[:140]}")
        return True


_GLOBAL_KEYRING_LOCK = threading.Lock()
_GLOBAL_KEYRING: GeminiKeyManager | None = None


def configure_keyring(
    primary_key: str = "",
    backup_key: str = "",
    llama_key: str = "",
) -> GeminiKeyManager:
    global _GLOBAL_KEYRING
    with _GLOBAL_KEYRING_LOCK:
        _GLOBAL_KEYRING = GeminiKeyManager(
            primary_key=primary_key,
            backup_key=backup_key,
            llama_key=llama_key,
        )
        return _GLOBAL_KEYRING


def get_keyring(
    primary_key: str = "",
    backup_key: str = "",
    llama_key: str = "",
) -> GeminiKeyManager:
    global _GLOBAL_KEYRING
    with _GLOBAL_KEYRING_LOCK:
        if _GLOBAL_KEYRING is None:
            _GLOBAL_KEYRING = GeminiKeyManager(
                primary_key=primary_key,
                backup_key=backup_key,
                llama_key=llama_key,
            )
            return _GLOBAL_KEYRING
        known_keys = {s[2] for s in _GLOBAL_KEYRING._text_slots}
        if (
            (primary_key and primary_key.strip() and primary_key.strip() not in known_keys)
            or (backup_key and backup_key.strip() and backup_key.strip() not in known_keys)
            or (llama_key and llama_key.strip() and llama_key.strip() not in known_keys)
        ):
            _GLOBAL_KEYRING = GeminiKeyManager(
                primary_key=primary_key or os.environ.get("GEMINI_API_KEY", ""),
                backup_key=backup_key or os.environ.get("GEMINI_API_KEY_BACKUP", ""),
                llama_key=llama_key or os.environ.get("LLAMA_API_KEY", ""),
            )
        return _GLOBAL_KEYRING
