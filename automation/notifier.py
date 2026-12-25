"""Cloud WhatsApp notification dispatcher supporting CallMeBot, Meta Cloud API, and webhooks."""

from __future__ import annotations

import os
import re
from typing import Any

import requests


def _clean_phone(raw: str) -> str:
    return re.sub(r"[^\d]", "", raw or "")


def format_production_whatsapp_message(info: dict[str, Any]) -> str:
    """Format a concise Hindi/English WhatsApp update for produced/scheduled videos."""
    status = str(info.get("status") or "scheduled")
    kind = str(info.get("video_type") or "short").upper()
    title = str(info.get("title") or "Untitled")
    pub_at = str(info.get("publish_at") or "-")
    url = str(info.get("url") or "")
    dur = info.get("duration_sec", "-")
    lufs = info.get("lufs", "-")
    tp = info.get("true_peak_db", "-")
    broll_clips = info.get("video_clip_shots", 0)
    total_shots = info.get("shot_count", 0)

    header = "✅ *Steps of Tomorrow — नया वीडियो तैयार!*"
    if status == "upload_limit_exceeded":
        header = "⚠️ *Steps of Tomorrow — वीडियो तैयार (YouTube लिमिट)*"
    elif status == "dry_run":
        header = "🧪 *Steps of Tomorrow — Dry Run टेस्ट सफल*"

    lines = [
        header,
        f"🎬 *Format:* {kind}",
        f"📝 *Title:* {title}",
        f"📌 *Status:* {status}",
        f"🕒 *Publish (IST):* {pub_at}",
        f"🎛️ *QA:* {dur}s | {lufs} LUFS | TP={tp}dB | {broll_clips}/{total_shots} motion clips",
    ]
    if url:
        lines.append(f"🔗 *YouTube:* {url}")
    posted_comments = info.get("posted_comments") or []
    if posted_comments:
        lines.append(f"💬 *Auto-Comment:* {len(posted_comments)} लाइव वीडियो पर पोस्ट किया गया")
    return "\n".join(lines)


def format_failure_whatsapp_message(diagnosis: str, run_url: str = "") -> str:
    """Format a concise WhatsApp failure alert when cloud self-heal retry fails."""
    lines = [
        "🚨 *Steps of Tomorrow — Automation Alert*",
        f"❌ *Issue:* {diagnosis[:350]}",
    ]
    if run_url:
        lines.append(f"🔎 *Logs:* {run_url}")
    return "\n".join(lines)


def send_whatsapp_notification(
    message: str,
    *,
    event: str = "pipeline",
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Send WhatsApp alert via configured free CallMeBot, Meta Cloud API, or webhook."""
    results: list[dict[str, Any]] = []

    # 1. Free CallMeBot WhatsApp API
    cb_phone = _clean_phone(os.environ.get("WHATSAPP_PHONE", ""))
    cb_key = os.environ.get("WHATSAPP_CALLMEBOT_KEY", "").strip()
    if cb_phone and cb_key:
        try:
            resp = requests.get(
                "https://api.callmebot.com/whatsapp.php",
                params={"phone": cb_phone, "text": message, "apikey": cb_key},
                timeout=20,
            )
            ok = resp.ok and "error" not in resp.text.lower()
            results.append({"provider": "callmebot", "ok": ok, "status": resp.status_code})
            print(f"WHATSAPP_NOTIFY_{'OK' if ok else 'WARN'} [callmebot]: status={resp.status_code}")
        except Exception as exc:
            results.append({"provider": "callmebot", "ok": False, "error": str(exc)})
            print(f"WHATSAPP_NOTIFY_WARN [callmebot]: {exc}")

    # 2. Official Meta WhatsApp Cloud API
    meta_token = os.environ.get("WHATSAPP_CLOUD_TOKEN", "").strip()
    meta_phone_id = os.environ.get("WHATSAPP_PHONE_NUMBER_ID", "").strip()
    meta_to = _clean_phone(os.environ.get("WHATSAPP_TO", "")) or cb_phone
    if meta_token and meta_phone_id and meta_to:
        try:
            resp = requests.post(
                f"https://graph.facebook.com/v21.0/{meta_phone_id}/messages",
                headers={"Authorization": f"Bearer {meta_token}", "Content-Type": "application/json"},
                json={
                    "messaging_product": "whatsapp",
                    "to": meta_to,
                    "type": "text",
                    "text": {"preview_url": False, "body": message[:4000]},
                },
                timeout=20,
            )
            results.append({"provider": "meta_cloud", "ok": resp.ok, "status": resp.status_code})
            print(f"WHATSAPP_NOTIFY_{'OK' if resp.ok else 'WARN'} [meta_cloud]: status={resp.status_code}")
        except Exception as exc:
            results.append({"provider": "meta_cloud", "ok": False, "error": str(exc)})
            print(f"WHATSAPP_NOTIFY_WARN [meta_cloud]: {exc}")

    # 3. Generic Webhook (Make / n8n / Twilio bridge)
    webhook_url = os.environ.get("WHATSAPP_WEBHOOK_URL", "").strip()
    if webhook_url:
        try:
            resp = requests.post(
                webhook_url,
                json={"event": event, "message": message, "metadata": metadata or {}},
                timeout=20,
            )
            results.append({"provider": "webhook", "ok": resp.ok, "status": resp.status_code})
            print(f"WHATSAPP_NOTIFY_{'OK' if resp.ok else 'WARN'} [webhook]: status={resp.status_code}")
        except Exception as exc:
            results.append({"provider": "webhook", "ok": False, "error": str(exc)})
            print(f"WHATSAPP_NOTIFY_WARN [webhook]: {exc}")

    if not results:
        print("WHATSAPP_NOTIFY_SKIPPED: no WHATSAPP_* secrets configured yet.")
        return {"sent": False, "skipped": True, "providers": []}

    return {"sent": any(r.get("ok") for r in results), "skipped": False, "providers": results}
