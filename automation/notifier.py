"""Cloud notification dispatcher supporting Gmail/Email, WhatsApp, and webhooks."""

from __future__ import annotations

import html as html_lib
import os
import re
import smtplib
import ssl
from datetime import date, datetime, timedelta
from email.message import EmailMessage
from typing import Any

import requests

from .config import IST


def _parse_iso_ist(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        return datetime.fromisoformat(str(raw).replace("Z", "+00:00")).astimezone(IST)
    except ValueError:
        return None


def _coerce_ist_date(val: Any) -> date:
    if isinstance(val, datetime):
        return val.astimezone(IST).date()
    if isinstance(val, date):
        return val
    return date.fromisoformat(str(val))


def _clean_phone(raw: str) -> str:
    return re.sub(r"[^\d]", "", raw or "")


_WEEKDAYS_HI = ("सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार", "रविवार")


def format_morning_schedule_whatsapp_message(
    today_ist: Any,
    today_videos: list[dict[str, Any]],
    run_kinds: list[str],
    max_scheduled_date: Any = None,
    viral_source: str = "",
    target_publish_at: str = "",
) -> str:
    """Format the daily morning schedule report covering Short/Long status and planned action."""
    day_idx = today_ist.weekday() if hasattr(today_ist, "weekday") else 0
    day_hi = _WEEKDAYS_HI[day_idx] if 0 <= day_idx < 7 else ""
    is_sunday = day_idx == 6

    shorts = [v for v in today_videos if v.get("format") == "short"]
    longs = [v for v in today_videos if v.get("format") == "long"]

    def _fmt_vid(v: dict[str, Any]) -> str:
        fmt = str(v.get("format") or "?").upper()
        tm = str(v.get("time_ist") or "").replace(f"{today_ist} ", "")
        mode = "लाइव/पब्लिश्ड" if v.get("mode") == "published_today" else "शेड्यूल्ड"
        vid_id = str(v.get("id") or "").strip()
        link = f" (https://youtu.be/{vid_id})" if vid_id else ""
        return f"• [{fmt} | {mode}] `{tm}` — {v.get('title', '')}{link}"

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

    if run_kinds and target_publish_at:
        lines.append(f"⏰ *टारगेट पब्लिश समय (IST):* `{target_publish_at}`")
    if viral_source:
        lines.append(f"📈 *वायरल टाइम रणनीति:* {viral_source}")
    if max_scheduled_date:
        lines.append(f"📅 *चैनल शेड्यूल:* `{max_scheduled_date}` तक")
    return "\n".join(lines)


def format_episode_started_message(info: dict[str, Any]) -> str:
    """Format a live step-by-step notification when topic & script lock and rendering begins."""
    kind = str(info.get("video_type") or "short").upper()
    title = str(info.get("title") or "Untitled")
    trend_source = str(info.get("trend_source") or "AI trend analysis")
    beat_count = info.get("beat_count", "-")
    publish_at = str(info.get("publish_at") or "-")
    summary = str(info.get("topic_summary") or "").strip()

    lines = [
        "🎬 *Steps of Tomorrow — नया वीडियो बनना शुरू!*",
        f"🎞️ *Format:* {kind} ({beat_count} सीन/बीट्स)",
        f"📝 *Title:* {title}",
        f"🔍 *Trend / Strategy:* {trend_source}",
        f"🕒 *Target Publish (IST):* `{publish_at}`",
    ]
    if summary:
        lines.append(f"💡 *Core Hook:* {summary}")
    lines.append("⚙️ *स्टेटस:* स्क्रिप्ट लॉक हो चुकी है — अभी Hindi वॉइसओवर (TTS), HD स्टॉक B-Roll क्लिप्स और साउंड मिक्सिंग चल रही है।")
    return "\n".join(lines)


def format_night_summary_message(
    today_ist: Any,
    recent_videos: list[dict[str, Any]],
    history: list[dict[str, Any]],
    notify_state: dict[str, Any] | None = None,
    max_scheduled_date: Any = None,
    posted_comments_now: list[str] | None = None,
) -> str:
    """Format the 9-10 PM IST full-day progress report (no video generation, reporting only)."""
    day_date = _coerce_ist_date(today_ist)
    tomorrow = day_date + timedelta(days=1)
    today_str = str(day_date)
    day_idx = day_date.weekday()
    day_hi = _WEEKDAYS_HI[day_idx] if 0 <= day_idx < 7 else ""
    state = notify_state or {}

    lines = [f"🌙 *Steps of Tomorrow — रात की दैनिक रिपोर्ट* ({today_str}, {day_hi})"]

    # 1. Morning Check Summary
    if str(state.get("last_morning_date") or "") == today_str:
        last_action = str(state.get("last_action") or "")
        if last_action == "skip_covered":
            lines.append("☀️ *सुबह 5:00 AM चेक:* आज के लिए वीडियो पहले से शेड्यूल था, इसलिए अतिरिक्त वीडियो नहीं बनाया गया।")
        elif last_action.startswith("produce_"):
            fmts = last_action.replace("produce_", "").replace("_", " + ").upper()
            lines.append(f"☀️ *सुबह 5:00 AM चेक:* आज *{fmts}* बनाने का निर्णय लिया गया था।")
        else:
            lines.append(f"☀️ *सुबह 5:00 AM चेक:* स्टेटस `{last_action or 'logged'}`")
    else:
        lines.append("☀️ *सुबह की रिपोर्ट:* आज के लिए अलग से सुबह का नोटिफिकेशन रिकॉर्ड नहीं मिला।")

    # 2. Produced / Scheduled Today (from topic_history + scheduled list)
    produced_today = [h for h in history if str(h.get("created_at") or "").startswith(today_str)]
    seen_ids: set[str] = set()
    lines.append("")
    lines.append("🛠️ *आज का प्रोडक्शन व शेड्यूलिंग:*")
    if produced_today:
        for item in produced_today:
            fmt = str(item.get("video_type") or "short").upper()
            title = str(item.get("title") or "Untitled")
            st = str(item.get("status") or "scheduled")
            pub_at = str(item.get("publish_at") or "-")
            vid_id = str(item.get("video_id") or "").strip()
            if vid_id:
                seen_ids.add(vid_id)
            cmt_txt = "✅ कमेंट पोस्टेड" if item.get("comment_posted") else "⏳ लाइव होने पर कमेंट होगा"
            link = f" | 🔗 https://youtu.be/{vid_id}" if vid_id else ""
            lines.append(f"• [{fmt}] {title} — `{st}` | पब्लिश: `{pub_at}` | {cmt_txt}{link}")
    else:
        lines.append("• आज कोई नया ऑटो-वीडियो जेनरेट नहीं हुआ।")

    # 3. Videos published live on YouTube today + performance metrics
    live_today: list[dict[str, Any]] = []
    tomorrow_sched: list[dict[str, Any]] = []
    public_views: list[int] = []

    for vid in recent_videos:
        vid_id = str(vid.get("id") or "").strip()
        snippet = vid.get("snippet") or {}
        status_obj = vid.get("status") or {}
        stats = vid.get("statistics") or {}
        privacy = str(status_obj.get("privacyStatus") or "")
        title = str(snippet.get("title") or "Untitled")

        dur_raw = str((vid.get("contentDetails") or {}).get("duration") or "")
        m_dur = re.match(r"^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$", dur_raw.strip().upper())
        dur_sec = (
            int(m_dur.group(1) or 0) * 3600 + int(m_dur.group(2) or 0) * 60 + int(m_dur.group(3) or 0)
            if m_dur
            else 0
        )
        fmt = "SHORT" if ("#short" in title.lower() or (0 < dur_sec <= 195)) else "LONG"

        if privacy == "public":
            public_views.append(int(stats.get("viewCount") or 0))
            pub_dt = _parse_iso_ist(snippet.get("publishedAt"))
            if pub_dt and pub_dt.date() == day_date:
                live_today.append(
                    {
                        "id": vid_id,
                        "fmt": fmt,
                        "time": pub_dt.strftime("%H:%M IST"),
                        "title": title,
                        "views": int(stats.get("viewCount") or 0),
                        "likes": int(stats.get("likeCount") or 0),
                        "comments": int(stats.get("commentCount") or 0),
                    }
                )

        sched_dt = _parse_iso_ist(status_obj.get("publishAt"))
        if sched_dt and sched_dt.date() == tomorrow:
            tomorrow_sched.append(
                {"id": vid_id, "fmt": fmt, "time": sched_dt.strftime("%H:%M IST"), "title": title}
            )
        elif sched_dt and sched_dt.date() == day_date and vid_id not in seen_ids:
            lines.append(
                f"• [{fmt} | पहले से शेड्यूल्ड] {title} — आज `{sched_dt:%H:%M IST}` के लिए शेड्यूल | 🔗 https://youtu.be/{vid_id}"
            )

    lines.append("")
    lines.append("📺 *आज YouTube पर लाइव हुए वीडियो व रिस्पॉन्स:*")
    if live_today:
        for lv in live_today:
            lines.append(
                f"• [{lv['fmt']}] `{lv['time']}` — {lv['title']} "
                f"(👁️ {lv['views']} | 👍 {lv['likes']} | 💬 {lv['comments']}) — https://youtu.be/{lv['id']}"
            )
    else:
        lines.append("• आज कोई नया वीडियो YouTube पर लाइव नहीं हुआ।")

    if posted_comments_now:
        lines.append(f"💬 *नए Auto-Comments पोस्ट हुए:* {len(posted_comments_now)} वीडियो पर")

    lines.append("")
    lines.append(f"🗓️ *कल ({tomorrow}) की तैयारी:*")
    if tomorrow_sched:
        for ts in tomorrow_sched:
            lines.append(f"• ✅ पहले से शेड्यूल: [{ts['fmt']}] `{ts['time']}` — {ts['title']} (https://youtu.be/{ts['id']})")
    else:
        lines.append("• ⏳ कल के लिए अभी कोई वीडियो शेड्यूल नहीं है — कल सुबह 5:00 AM IST पर अपने-आप जांच व निर्माण होगा।")

    if public_views:
        avg_v = int(round(sum(public_views) / len(public_views)))
        lines.append(
            f"📊 *चैनल आँकड़े (पिछले {len(public_views)} पब्लिक वीडियो):* कुल `{sum(public_views)}` Views | औसत `{avg_v}` Views/वीडियो"
        )
    if max_scheduled_date:
        lines.append(f"📅 *आगे का शेड्यूल:* `{max_scheduled_date}` तक")
    else:
        lines.append("📅 *आगे का शेड्यूल:* अभी कोई अपकमिंग शेड्यूल नहीं")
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


def build_notification_subject(event: str, metadata: dict[str, Any] | None = None) -> str:
    """Create a clear Hindi/English email subject line for morning, upload, and failure events."""
    meta = metadata or {}
    if event.startswith("morning_skip"):
        return f"☀️ Steps of Tomorrow ({meta.get('date', 'Today')}) — वीडियो पहले से शेड्यूल है"
    if event.startswith("morning_produce_"):
        kinds = "+".join(str(k).upper() for k in (meta.get("run_kinds") or [])) or "VIDEO"
        return f"🎬 Steps of Tomorrow ({meta.get('date', 'Today')}) — आज नया {kinds} बनेगा"
    if event == "night_summary":
        return f"🌙 Steps of Tomorrow ({meta.get('date', 'Today')}) — रात की दैनिक व पूरी रिपोर्ट"
    if event == "episode_started":
        title = str(meta.get("title") or meta.get("slug") or "New Video")
        return f"🎬 Steps of Tomorrow — वीडियो बनना शुरू: {title[:70]}"
    if event.startswith("episode_"):
        title = str(meta.get("title") or meta.get("slug") or "New Video")
        return f"✅ Steps of Tomorrow — वीडियो तैयार: {title[:70]}"
    if event == "failure":
        return "🚨 Steps of Tomorrow — Automation Alert (Attention Needed)"
    return "Steps of Tomorrow — Automation Update"


def _markdown_to_simple_html(text: str) -> str:
    escaped = html_lib.escape(text)
    escaped = re.sub(r"\*([^*]+)\*", r"<strong>\1</strong>", escaped)
    escaped = re.sub(r"`([^`]+)`", r"<code>\1</code>", escaped)
    escaped = re.sub(r"(https?://[^\s<]+)", r'<a href="\1">\1</a>', escaped)
    body_html = "<br>".join(escaped.splitlines())
    return (
        '<div style="font-family:Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.6;'
        'color:#0f172a;background:#f8fafc;padding:20px;border-radius:10px;border:1px solid #cbd5e1">'
        f"{body_html}</div>"
    )


def send_email_notification(
    message: str,
    *,
    subject: str = "",
    event: str = "pipeline",
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Send email via Gmail SMTP App Password or Apps Script Email Webhook."""
    subj = subject.strip() or build_notification_subject(event, metadata)
    results: list[dict[str, Any]] = []

    gmail_user = os.environ.get("GMAIL_USER", "").strip()
    gmail_pass = os.environ.get("GMAIL_APP_PASSWORD", "").strip().replace(" ", "")
    email_to = os.environ.get("EMAIL_TO", "").strip() or gmail_user

    if gmail_user and gmail_pass and email_to:
        try:
            msg = EmailMessage()
            msg["Subject"] = subj
            msg["From"] = f"Steps of Tomorrow Auto <{gmail_user}>"
            msg["To"] = email_to
            msg.set_content(message)
            msg.add_alternative(_markdown_to_simple_html(message), subtype="html")
            ctx = ssl.create_default_context()
            with smtplib.SMTP_SSL("smtp.gmail.com", 465, context=ctx, timeout=25) as srv:
                srv.login(gmail_user, gmail_pass)
                srv.send_message(msg)
            results.append({"provider": "gmail_smtp", "ok": True, "to": email_to})
            print(f"EMAIL_NOTIFY_OK [gmail_smtp]: sent to {email_to}")
        except Exception as exc:
            results.append({"provider": "gmail_smtp", "ok": False, "error": str(exc)})
            print(f"EMAIL_NOTIFY_WARN [gmail_smtp]: {exc}")

    email_webhook = os.environ.get("EMAIL_WEBHOOK_URL", "").strip()
    if email_webhook:
        try:
            resp = requests.post(
                email_webhook,
                json={"to": email_to, "subject": subj, "body": message, "event": event, "metadata": metadata or {}},
                timeout=20,
            )
            results.append({"provider": "email_webhook", "ok": resp.ok, "status": resp.status_code})
            print(f"EMAIL_NOTIFY_{'OK' if resp.ok else 'WARN'} [email_webhook]: status={resp.status_code}")
        except Exception as exc:
            results.append({"provider": "email_webhook", "ok": False, "error": str(exc)})
            print(f"EMAIL_NOTIFY_WARN [email_webhook]: {exc}")

    if not results:
        print("EMAIL_NOTIFY_SKIPPED: no GMAIL_USER/GMAIL_APP_PASSWORD or EMAIL_WEBHOOK_URL configured yet.")
        return {"sent": False, "skipped": True, "providers": []}

    return {"sent": any(r.get("ok") for r in results), "skipped": False, "providers": results}


def _markdown_to_telegram_html(text: str) -> str:
    escaped = html_lib.escape(text)
    escaped = re.sub(r"\*([^*]+)\*", r"<b>\1</b>", escaped)
    escaped = re.sub(r"`([^`]+)`", r"<code>\1</code>", escaped)
    return escaped


def send_telegram_notification(
    message: str,
    *,
    event: str = "pipeline",
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Send instant formatted notifications via Telegram Bot API."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    raw_chats = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    if not token or not raw_chats:
        print("TELEGRAM_NOTIFY_SKIPPED: no TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID configured yet.")
        return {"sent": False, "skipped": True, "providers": []}

    chat_ids = [c.strip() for c in raw_chats.split(",") if c.strip()]
    results: list[dict[str, Any]] = []
    api_url = f"https://api.telegram.org/bot{token}/sendMessage"
    html_body = _markdown_to_telegram_html(message)
    chunks = [html_body[i : i + 3900] for i in range(0, len(html_body), 3900)] or [""]

    for chat_id in chat_ids:
        try:
            all_ok = True
            last_status = 0
            for chunk in chunks:
                resp = requests.post(
                    api_url,
                    json={
                        "chat_id": chat_id,
                        "text": chunk,
                        "parse_mode": "HTML",
                        "disable_web_page_preview": True,
                    },
                    timeout=20,
                )
                last_status = resp.status_code
                if not resp.ok:
                    # Retry plain text if HTML tags happen to split cleanly across chunks
                    resp_plain = requests.post(
                        api_url,
                        json={"chat_id": chat_id, "text": message[:4000], "disable_web_page_preview": True},
                        timeout=20,
                    )
                    last_status = resp_plain.status_code
                    if not resp_plain.ok:
                        all_ok = False
                        break
            results.append({"provider": "telegram", "ok": all_ok, "status": last_status, "chat_id": chat_id})
            print(f"TELEGRAM_NOTIFY_{'OK' if all_ok else 'WARN'} [telegram]: status={last_status}")
        except Exception as exc:
            results.append({"provider": "telegram", "ok": False, "error": str(exc), "chat_id": chat_id})
            print(f"TELEGRAM_NOTIFY_WARN [telegram]: {exc}")

    return {"sent": any(r.get("ok") for r in results), "skipped": False, "providers": results}


def send_notifications(
    message: str,
    *,
    subject: str = "",
    event: str = "pipeline",
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Dispatch notifications across all configured Email (Gmail), Telegram, and WhatsApp channels."""
    email_res = send_email_notification(message, subject=subject, event=event, metadata=metadata)
    tg_res = send_telegram_notification(message, event=event, metadata=metadata)
    wa_res = send_whatsapp_notification(message, event=event, metadata=metadata)
    return {
        "sent": bool(email_res.get("sent") or tg_res.get("sent") or wa_res.get("sent")),
        "email": email_res,
        "telegram": tg_res,
        "whatsapp": wa_res,
    }
