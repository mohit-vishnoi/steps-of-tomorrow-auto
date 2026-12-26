"""Cloud self-healing agent for GitHub Actions failures when the user's desktop is offline."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

from google import genai

from .config import ROOT_DIR, TEXT_MODELS
from .gemini_keyring import call_llama_chat_completion, configure_keyring, extract_json_object
from .notifier import format_failure_message, send_notifications

AUTOMATION_DIR = (ROOT_DIR / "automation").resolve()

HEAL_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "diagnosis_hi": {"type": "string"},
        "is_transient_network_or_quota": {"type": "boolean"},
        "needs_user_action": {"type": "boolean"},
        "can_auto_fix": {"type": "boolean"},
        "target_file": {"type": "string"},
        "search_block": {"type": "string"},
        "replace_block": {"type": "string"},
    },
    "required": [
        "diagnosis_hi",
        "is_transient_network_or_quota",
        "needs_user_action",
        "can_auto_fix",
        "target_file",
        "search_block",
        "replace_block",
    ],
}

UNRECOVERABLE_MARKERS = (
    "invalid_grant",
    "youtube oauth environment variables",
    "gemini_api_key is not set",
    "api key not valid",
    "api_key_invalid",
    "uploadlimitexceeded",
)


def _write_summary(md: str) -> None:
    p = os.environ.get("GITHUB_STEP_SUMMARY")
    if p:
        with Path(p).open("a", encoding="utf-8") as fh:
            fh.write(md + "\n")


def _extract_error_context(log_text: str) -> tuple[str, dict[str, str]]:
    """Return log tail plus line snippets around automation/*.py frames in any traceback."""
    tail = "\n".join(log_text.splitlines()[-120:])
    snippets: dict[str, str] = {}
    matches = re.findall(r"automation[\\/]([a-zA-Z0-9_]+\.py)\",\s*line\s*(\d+)", tail)
    for fname, line_s in matches:
        if fname == "self_heal.py":
            continue
        target = (AUTOMATION_DIR / fname).resolve()
        if not target.exists() or target.parent != AUTOMATION_DIR:
            continue
        lines = target.read_text(encoding="utf-8").splitlines()
        ln = max(1, int(line_s))
        lo = max(0, ln - 45)
        hi = min(len(lines), ln + 35)
        numbered = "\n".join(f"{i + 1}: {lines[i]}" for i in range(lo, hi))
        snippets[f"automation/{fname}"] = numbered
    return tail[-6000:], snippets


def _recent_auto_heal_commits() -> int:
    proc = subprocess.run(
        ["git", "log", "-n", "4", "--pretty=format:%s"],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return 0
    return sum(1 for ln in proc.stdout.splitlines() if ln.strip().startswith("chore(auto-heal):"))


def _validate_python_repo() -> bool:
    py_files = sorted(str(p) for p in AUTOMATION_DIR.glob("*.py"))
    c_proc = subprocess.run(
        [sys.executable, "-m", "py_compile", *py_files],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        check=False,
    )
    if c_proc.returncode != 0:
        print(f"SELF_HEAL_PYCOMPILE_FAIL: {c_proc.stderr}")
        return False
    imp_proc = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import automation.config, automation.youtube_client, automation.notifier, "
                "automation.gemini_pipeline, automation.media_builder, automation.run_pipeline, automation.self_audit"
            ),
        ],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        check=False,
    )
    if imp_proc.returncode != 0:
        print(f"SELF_HEAL_IMPORT_FAIL: {imp_proc.stderr}")
        return False
    return True


def _apply_patch(target_rel: str, search_block: str, replace_block: str) -> bool:
    norm = target_rel.replace("\\", "/").lstrip("./")
    if not norm.startswith("automation/") or not norm.endswith(".py") or norm == "automation/self_heal.py":
        print(f"SELF_HEAL_REJECT_PATH: {target_rel}")
        return False
    target = (ROOT_DIR / norm).resolve()
    if target.parent != AUTOMATION_DIR or not target.exists():
        print(f"SELF_HEAL_MISSING_TARGET: {target}")
        return False
    if not search_block or not replace_block or search_block == replace_block:
        return False

    original = target.read_text(encoding="utf-8")
    if original.count(search_block) != 1:
        print(f"SELF_HEAL_SEARCH_MISMATCH: occurrences={original.count(search_block)} in {norm}")
        return False

    patched = original.replace(search_block, replace_block, 1)
    target.write_text(patched, encoding="utf-8")
    if not _validate_python_repo():
        target.write_text(original, encoding="utf-8")
        return False
    return True


def _commit_and_push_fix(diagnosis: str) -> bool:
    subprocess.run(["git", "config", "user.name", "github-actions[bot]"], cwd=str(ROOT_DIR), check=False)
    subprocess.run(
        ["git", "config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"],
        cwd=str(ROOT_DIR),
        check=False,
    )
    subprocess.run(["git", "add", "automation/"], cwd=str(ROOT_DIR), check=False)
    diff = subprocess.run(["git", "diff", "--cached", "--quiet"], cwd=str(ROOT_DIR), check=False)
    if diff.returncode == 0:
        return False
    short_msg = re.sub(r"[\r\n]+", " ", diagnosis).strip()[:58] or "auto-patched runtime error"
    c = subprocess.run(
        ["git", "commit", "-m", f"chore(auto-heal): {short_msg} [skip ci]"],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        check=False,
    )
    if c.returncode != 0:
        print(f"SELF_HEAL_COMMIT_WARN: {c.stderr}")
        return False
    subprocess.run(["git", "pull", "--rebase"], cwd=str(ROOT_DIR), check=False)
    p = subprocess.run(["git", "push"], cwd=str(ROOT_DIR), capture_output=True, text=True, check=False)
    if p.returncode != 0:
        print(f"SELF_HEAL_PUSH_WARN: {p.stderr}")
        return False
    print("SELF_HEAL_COMMIT_PUSHED=True")
    return True


def _create_alert_issue(title: str, body: str) -> None:
    try:
        subprocess.run(
            ["gh", "issue", "create", "--title", title[:120], "--body", body[:4000]],
            cwd=str(ROOT_DIR),
            capture_output=True,
            text=True,
            check=False,
        )
    except Exception:
        pass


def _humanize_failure_hindi(log_tail: str) -> str:
    """Convert raw failure tracebacks into clear, emoji-free pure Hindi diagnostics."""
    low = (log_tail or "").lower()
    if "invalid_grant" in low or "oauth" in low:
        return "YouTube खाते का लॉगिन टोकन समाप्त हो गया है या मान्य नहीं रहा। कृपया Google Cloud OAuth से नया टोकन बनाकर GitHub Secrets में अपडेट करें।"
    if "uploadlimitexceeded" in low:
        return "आपके YouTube चैनल की दैनिक वीडियो अपलोड सीमा आज पूरी हो चुकी है। तैयार किया गया वीडियो सुरक्षित है और अगली सीमा खुलने पर स्वतः अपलोड किया जा सकेगा।"
    if "api_key_invalid" in low or "api key not valid" in low or "gemini_api_key" in low:
        return "Gemini API कुंजी अमान्य है या सेट नहीं की गई है। कृपया GitHub Secrets में GEMINI_API_KEY जांचें।"
    if "429" in low or "resource_exhausted" in low or "quota" in low:
        return "AI सेवा की तात्कालिक उपयोग सीमा अस्थायी रूप से पूरी हो गई थी। अगला निर्धारित समय स्वतः पुनः प्रयास करेगा।"
    if "failed broadcast audio/frame qa" in low or "video_qa_fail" in low:
        return "वीडियो निर्माण के दौरान दृश्य या ध्वनि गुणवत्ता जांच में एक त्रुटि मिली जिसे स्वतः सुधार प्रयास भी ठीक नहीं कर पाए।"
    if "timeout" in low or "timed out" in low or "connection" in low:
        return "बाहरी नेटवर्क या मीडिया सर्वर से संपर्क करने में अत्यधिक समय लगने के कारण कार्य बाधित हुआ।"
    return "स्वचालित वीडियो निर्माण प्रक्रिया में एक अप्रत्याशित तकनीकी व्यवधान आ गया है। पूरा विवरण देखने के लिए नीचे दिए गए लॉग लिंक की जांच करें।"


def main() -> int:
    parser = argparse.ArgumentParser(description="Diagnose and self-heal automation failures.")
    parser.add_argument("--log-file", default="/tmp/pipeline.log")
    parser.add_argument("--mode", choices=["heal", "alert"], default="heal")
    args = parser.parse_args()

    log_path = Path(args.log_file)
    log_text = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else "(log file missing)"
    tail, snippets = _extract_error_context(log_text)
    tail_low = tail.lower()

    if args.mode == "alert":
        _write_summary("### Self-Heal Retry Failed\nManual attention required; created GitHub Issue alert.")
        _create_alert_issue(
            "Steps of Tomorrow: Automation Needs Attention",
            f"Automated pipeline retry failed.\n\n### Recent Error Log\n```text\n{tail[-3000:]}\n```",
        )
        run_url = ""
        srv, repo, rid = (
            os.environ.get("GITHUB_SERVER_URL", "").strip(),
            os.environ.get("GITHUB_REPOSITORY", "").strip(),
            os.environ.get("GITHUB_RUN_ID", "").strip(),
        )
        if srv and repo and rid:
            run_url = f"{srv}/{repo}/actions/runs/{rid}"
        send_notifications(
            format_failure_message(
                _humanize_failure_hindi(tail),
                run_url=run_url,
                lang=os.environ.get("NOTIFY_LANG", "hi"),
            ),
            event="failure",
        )
        return 1

    if any(marker in tail_low for marker in UNRECOVERABLE_MARKERS):
        msg = "Credential, API key, or YouTube 24h upload limit error detected — cannot auto-fix via code patch."
        print(f"SELF_HEAL_UNRECOVERABLE: {msg}")
        _write_summary(f"### Self-Heal Skipped (User Action / Limit)\n- {msg}")
        return 2

    if _recent_auto_heal_commits() >= 2:
        msg = "Auto-heal loop protection active (2+ recent auto-heal commits)."
        print(f"SELF_HEAL_GUARD: {msg}")
        _write_summary(f"### Self-Heal Guard Triggered\n- {msg}")
        return 2

    kr = configure_keyring(
        os.environ.get("GEMINI_API_KEY", ""),
        os.environ.get("GEMINI_API_KEY_BACKUP", ""),
        os.environ.get("LLAMA_API_KEY", ""),
    )
    if not kr.has_any_text:
        print("SELF_HEAL_NO_KEY: retrying once in case of transient runner glitch.")
        return 0

    snippet_block = "\n\n".join(f"### {k}\n```python\n{v}\n```" for k, v in snippets.items()) or "(no local traceback lines)"
    prompt = f"""You are a cloud SRE self-healing agent for a Python GitHub Actions pipeline.
Analyze the failure log and code context below.

RULES:
1. If the error is transient (503 high demand, 429 temporary rate limit, network timeout, transient HTTP error), set `is_transient_network_or_quota=true` and `can_auto_fix=false`.
2. If there is a deterministic Python bug inside `automation/*.py` (NOT `self_heal.py`), provide an exact minimal drop-in patch (`target_file`, `search_block`, `replace_block`) where `search_block` matches the file verbatim.
3. Never touch `.github/workflows/`, secrets, or add shell hacks. If credentials/API keys are invalid, set `needs_user_action=true`.

FAILURE LOG TAIL:
```text
{tail}
```

CODE SNIPPETS:
{snippet_block}
"""

    decision: dict[str, Any] | None = None
    tried_pairs: set[tuple[str, str]] = set()
    schema_str = json.dumps(HEAL_SCHEMA, ensure_ascii=False)
    for tgt in kr.iter_text_targets(TEXT_MODELS):
        pair = (tgt.slot_label, tgt.model)
        if pair in tried_pairs:
            continue
        tried_pairs.add(pair)
        try:
            if tgt.provider == "gemini":
                client = kr.get_client_for_key(tgt.api_key, timeout_ms=60_000)
                res = client.interactions.create(
                    model=tgt.model,
                    input=prompt,
                    generation_config={"thinking_level": "low"},
                    response_format={"type": "text", "mime_type": "application/json", "schema": HEAL_SCHEMA},
                    timeout=60.0,
                )
                decision = extract_json_object(res.output_text or "")
            else:
                llama_res = call_llama_chat_completion(
                    api_key=tgt.api_key,
                    model=tgt.model,
                    base_url=tgt.base_url,
                    messages=[
                        {"role": "system", "content": f"Return ONLY valid JSON matching schema:\n{schema_str}"},
                        {"role": "user", "content": prompt},
                    ],
                    json_mode=True,
                    temperature=0.2,
                    timeout_sec=60.0,
                )
                decision = extract_json_object(llama_res["text"])
            print(f"SELF_HEAL_DIAGNOSIS ({tgt.model} [{tgt.slot_label}]): {decision.get('diagnosis_hi', '')}")
            break
        except Exception as exc:
            print(f"SELF_HEAL_MODEL_WARN ({tgt.model} [{tgt.slot_label}]): {exc}")
            kr.rotate_text_on_error(exc, reason=f"self_heal:{tgt.model}")

    if not decision:
        print("SELF_HEAL_FALLBACK: Gemini diagnosis unavailable; allowing safe transient retry.")
        return 0

    diag = str(decision.get("diagnosis_hi", "Runtime error detected"))
    if decision.get("needs_user_action"):
        _write_summary(f"### Self-Heal Report\n- **Diagnosis:** {diag}\n- **Action:** User attention required.")
        return 2

    if decision.get("can_auto_fix"):
        applied = _apply_patch(
            str(decision.get("target_file", "")),
            str(decision.get("search_block", "")),
            str(decision.get("replace_block", "")),
        )
        if applied:
            _commit_and_push_fix(diag)
            _write_summary(
                f"### Self-Heal Auto-Patch Applied\n- **File:** `{decision['target_file']}`\n- **Diagnosis:** {diag}\n- **Next:** Retrying pipeline automatically."
            )
            return 0
        print("SELF_HEAL_PATCH_NOT_APPLIED: falling back to transient retry.")

    _write_summary(f"### Self-Heal Transient Retry\n- **Diagnosis:** {diag}\n- **Action:** Waiting 20s and retrying pipeline automatically.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
