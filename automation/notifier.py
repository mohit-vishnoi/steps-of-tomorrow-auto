"""Cloud WhatsApp notification dispatcher supporting CallMeBot, Meta Cloud API, and webhooks."""

from __future__ import annotations

import os
import re
from typing import Any

import requests


def _clean_phone(raw: str) -> str:
    return re.sub(r"[^\d]", "", raw or "")


_WEEKDAYS_HI = ("सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार", "रविवार")


def format_morning_schedule_whatsapp_message(
    today_ist: Any,
    today_videos: list[dict[str, Any]],
    run_kinds: list[str],
    max_scheduled_date: Any = None,
) -> str:
    """Format the daily morning WhatsApp status covering Short/Long schedule availability and planned action."""
    day_idx = today_ist.weekday() if hasattr(today_ist, "weekday") else 0
    day_hi = _WEEKDAYS_HI[day_idx] if 0 <= day_idx < 7 else ""
    is_sunday = day_idx == 6

    shorts = [v for v in today_videos if v.get("format") == "short"]
    longs = [v for v in today_videos if v.get("format") == "long"]

    def _fmt_vid(v: dict[str, Any]) -> str:
        fmt = str(v.get("format") or "?").upper()
        tm = str(v.get("time_ist") or "").replace(f"{today_ist} ", "")
        return f"• [{fmt}] `{tm}` — {v.get('title', '')}"

    lines = [f"☀️ *Steps of Tomorrow — सुबह की रिपोर्ट* ({today_ist}, {day_hi})"]

    if not run_kinds:
        lines.append("✅ *आज के लिए वीडियो पहले से शेड्यूल/पब्लिश है:*")
        for v in today_videos:
            lines.append(_fmt_vid(v))
        if is_sunday:
            lines.append("🚫 *फैसला:* आज रविवार के Short और Long दोनों पूरे हैं, इसलिए आज कोई नया वीडियो नहीं बनाया जाएगा।")
        else:
            lines.append("🚫 *फैसला:* आज के लिए वीडियो पहले से तैयार है, इसलिए आज नया वीडियो नहीं बनाया जाएगा।")
    elif "short" in run_kinds and "long" in run_kinds:
        lines.append("⚠️ *आज के लिए न Short शेड्यूल है और न Long!*")
        lines.append("🎬 *फैसला:* आज रविवार है और दोनों खाली हैं — आज मैं *Short और Long दोनों* नए वीडियो बनाऊँगा।")
    elif run_kinds == ["long"]:
        if shorts:
            lines.append("✅ *आज के लिए Short वीडियो पहले से शेड्यूल है:*")
            for v in shorts:
                lines.append(_fmt_vid(v))
        lines.append("⚠️ *Long वीडियो शेड्यूल नहीं है!*")
        lines.append("🎬 *फैसला:* आज मैं सिर्फ़ एक नया *Long डॉक्यूमेंट्री* वीडियो बनाऊँगा।")
    elif run_kinds == ["short"] and longs:
        lines.append("✅ *आज के लिए Long वीडियो पहले से शेड्यूल है:*")
        for v in longs:
            lines.append(_fmt_vid(v))
        lines.append("⚠️ *Short वीडियो शेड्यूल नहीं है!*")
        lines.append("🎬 *फैसला:* आज मैं सिर्फ़ एक नया *Short* वीडियो बनाऊँगा।")
    else:
        lines.append("⚠️ *आज के लिए अभी कोई Short वीडियो शेड्यूल नहीं है!*")
        lines.append("🎬 *फैसला:* आज मैं नया *Short* वीडियो बनाऊँगा और शेड्यूल करूँगा।")

    if max_scheduled_date:
        lines.append(f"📅 *चैनल शेड्यूल:* `{max_scheduled_date}` तक")
    return "\n".join(lines)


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
