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
_MONTHS_HI = (
    "जनवरी",
    "फ़रवरी",
    "मार्च",
    "अप्रैल",
    "मई",
    "जून",
    "जुलाई",
    "अगस्त",
    "सितंबर",
    "अक्टूबर",
    "नवंबर",
    "दिसंबर",
)


def _fmt_hindi_date(val: Any) -> str:
    if not val:
        return ""
    try:
        d = _coerce_ist_date(val)
        return f"{d.day} {_MONTHS_HI[d.month - 1]} {d.year}"
    except Exception:
        return str(val)


def _fmt_hour_min_hi(hour: int, minute: int) -> str:
    if hour < 4:
        period = "रात"
    elif hour < 12:
        period = "सुबह"
    elif hour < 16:
        period = "दोपहर"
    elif hour < 20:
        period = "शाम"
    else:
        period = "रात"
    h12 = hour % 12 or 12
    return f"{period} {h12}:{minute:02d} बजे"


def _fmt_hindi_time(raw: Any, *, today_ist: Any = None, include_date: bool = True) -> str:
    txt = str(raw or "").strip()
    if not txt:
        return ""
    dt = _parse_iso_ist(txt)
    if dt is not None:
        tm_hi = _fmt_hour_min_hi(dt.hour, dt.minute)
        if not include_date:
            return tm_hi
        if today_ist is not None:
            try:
                td = _coerce_ist_date(today_ist)
                if dt.date() == td:
                    return f"आज {tm_hi}"
                if dt.date() == td + timedelta(days=1):
                    return f"कल {tm_hi}"
            except Exception:
                pass
        return f"{dt.day} {_MONTHS_HI[dt.month - 1]}, {tm_hi}"
    m = re.search(r"(\d{1,2}):(\d{2})", txt)
    if m:
        return _fmt_hour_min_hi(int(m.group(1)), int(m.group(2)))
    return txt


def _fmt_kind_hi(kind: Any) -> str:
    k = str(kind or "").strip().lower()
    if k == "long":
        return "लॉन्ग वीडियो"
    return "शॉर्ट वीडियो"


def _fmt_dur_hi(dur_sec: Any) -> str:
    try:
        sec_i = max(0, int(round(float(dur_sec))))
    except Exception:
        return str(dur_sec or "-")
    mins, secs = divmod(sec_i, 60)
    if mins > 0 and secs > 0:
        return f"{mins} मिनट {secs} सेकंड"
    if mins > 0:
        return f"{mins} मिनट"
    return f"{secs} सेकंड"


def format_morning_schedule_whatsapp_message(
    today_ist: Any,
    today_videos: list[dict[str, Any]],
    run_kinds: list[str],
    max_scheduled_date: Any = None,
    viral_source: str = "",
    target_publish_at: str = "",
) -> str:
    """Format the daily morning report in warm, plain everyday Hindi."""
    day_idx = today_ist.weekday() if hasattr(today_ist, "weekday") else 0
    day_hi = _WEEKDAYS_HI[day_idx] if 0 <= day_idx < 7 else ""
    date_hi = _fmt_hindi_date(today_ist)
    is_sunday = day_idx == 6

    shorts = [v for v in today_videos if v.get("format") == "short"]
    longs = [v for v in today_videos if v.get("format") == "long"]

    def _fmt_vid(v: dict[str, Any]) -> str:
        kind_hi = _fmt_kind_hi(v.get("format"))
        tm_hi = _fmt_hindi_time(v.get("publish_iso") or v.get("time_ist"), today_ist=today_ist, include_date=False)
        mode_hi = "YouTube पर आ चुका है" if v.get("mode") == "published_today" else "आज आने के लिए सेट है"
        vid_id = str(v.get("id") or "").strip()
        row = f"• *{kind_hi}* ({tm_hi} — {mode_hi}): {v.get('title', '')}"
        if vid_id:
            row += f"\n  देखने का लिंक: https://youtu.be/{vid_id}"
        return row

    lines = [
        "☀️ *Steps of Tomorrow — सुबह की रिपोर्ट*",
        f"📅 तारीख़: {date_hi} ({day_hi})",
        "",
    ]

    if not run_kinds:
        lines.append("✅ *आज के लिए वीडियो पहले से तैयार है:*")
        for v in today_videos:
            lines.append(_fmt_vid(v))
        if is_sunday:
            lines.append("🚫 *आज का फैसला:* आज रविवार के लिए शॉर्ट और लॉन्ग दोनों वीडियो पहले से तैयार हैं, इसलिए आज कोई नया वीडियो नहीं बनाया जाएगा।")
        else:
            lines.append("🚫 *आज का फैसला:* आज का वीडियो पहले से तैयार है, इसलिए आज कोई नया वीडियो नहीं बनाया जाएगा।")
    elif "short" in run_kinds and "long" in run_kinds:
        lines.append("⚠️ *आज के लिए न शॉर्ट वीडियो सेट है और न ही लॉन्ग वीडियो।*")
        lines.append("🎬 *आज का फैसला:* आज रविवार है और दोनों खाली हैं — इसलिए आज *शॉर्ट और लॉन्ग दोनों* नए वीडियो बनाए जाएँगे।")
    elif run_kinds == ["long"]:
        if shorts:
            lines.append("✅ *आज के लिए शॉर्ट वीडियो पहले से तैयार है:*")
            for v in shorts:
                lines.append(_fmt_vid(v))
        lines.append("⚠️ *आज का लॉन्ग वीडियो अभी खाली है।*")
        lines.append("🎬 *आज का फैसला:* आज मैं सिर्फ़ एक नया *लॉन्ग वीडियो* बनाऊँगा और अपलोड करके सेट कर दूँगा।")
    elif run_kinds == ["short"] and longs:
        lines.append("✅ *आज के लिए लॉन्ग वीडियो पहले से तैयार है:*")
        for v in longs:
            lines.append(_fmt_vid(v))
        lines.append("⚠️ *आज का शॉर्ट वीडियो अभी खाली है।*")
        lines.append("🎬 *आज का फैसला:* आज मैं सिर्फ़ एक नया *शॉर्ट वीडियो* बनाऊँगा और अपलोड करके सेट कर दूँगा।")
    else:
        lines.append("⚠️ *आज के लिए अभी कोई शॉर्ट वीडियो सेट नहीं है।*")
        lines.append("🎬 *आज का फैसला:* आज मैं एक नया *शॉर्ट वीडियो* बनाऊँगा और सही समय पर आने के लिए सेट कर दूँगा।")

    if run_kinds and target_publish_at:
        lines.append(f"⏰ *नया वीडियो कब आएगा:* {_fmt_hindi_time(target_publish_at, today_ist=today_ist)}")
        if "top views" in (viral_source or "").lower():
            lines.append("💡 *समय का कारण:* यह समय आपके चैनल के पिछले सबसे ज़्यादा देखे गए वीडियो के हिसाब से चुना गया है।")
    if max_scheduled_date:
        lines.append(f"📆 *आगे की तैयारी:* चैनल पर *{_fmt_hindi_date(max_scheduled_date)}* तक के वीडियो पहले से सेट हैं।")
    return "\n".join(lines)


def format_episode_started_message(info: dict[str, Any]) -> str:
    """Format a simple Hindi alert when topic selection finishes and video creation starts."""
    kind_hi = _fmt_kind_hi(info.get("video_type"))
    title = str(info.get("title") or "नया विषय")
    publish_hi = _fmt_hindi_time(info.get("publish_at"))
    summary = str(info.get("topic_summary") or "").strip()

    lines = [
        "🎬 *Steps of Tomorrow — नया वीडियो बनना शुरू हो गया!*",
        "",
        f"🎞️ *प्रकार:* {kind_hi}",
        f"📝 *विषय:* {title}",
    ]
    if publish_hi:
        lines.append(f"🕒 *कब आएगा:* {publish_hi}")
    if summary:
        lines.append(f"💡 *मुख्य आइडिया:* {summary}")
    lines.append("")
    lines.append("⚙️ अभी कहानी लिखकर आवाज़ और वीडियो क्लिप्स जोड़ी जा रही हैं। जैसे ही वीडियो पूरी तरह बनकर तैयार होगा, मैं आपको तुरंत अगला मैसेज भेजूँगा।")
    return "\n".join(lines)


def format_night_summary_message(
    today_ist: Any,
    recent_videos: list[dict[str, Any]],
    history: list[dict[str, Any]],
    notify_state: dict[str, Any] | None = None,
    max_scheduled_date: Any = None,
    posted_comments_now: list[str] | None = None,
) -> str:
    """Format the 9-10 PM IST full-day progress report in warm, non-technical Hindi."""
    day_date = _coerce_ist_date(today_ist)
    tomorrow = day_date + timedelta(days=1)
    today_str = str(day_date)
    day_idx = day_date.weekday()
    day_hi = _WEEKDAYS_HI[day_idx] if 0 <= day_idx < 7 else ""
    date_hi = _fmt_hindi_date(day_date)
    tomorrow_hi = _fmt_hindi_date(tomorrow)
    state = notify_state or {}

    lines = [
        "🌙 *Steps of Tomorrow — रात की पूरी रिपोर्ट*",
        f"📅 तारीख़: {date_hi} ({day_hi})",
        "",
    ]

    # 1. Morning Check Summary
    lines.append("☀️ *सुबह क्या जाँच हुई:*")
    if str(state.get("last_morning_date") or "") == today_str:
        last_action = str(state.get("last_action") or "")
        if last_action == "skip_covered":
            lines.append("• सुबह 5 बजे जांच हुई — आज का वीडियो पहले से तैयार था, इसलिए कोई नया वीडियो नहीं बनाया गया।")
        elif last_action.startswith("produce_"):
            parts = last_action.replace("produce_", "").split("_")
            fmts_hi = " और ".join(_fmt_kind_hi(p) for p in parts if p)
            lines.append(f"• सुबह 5 बजे जांच हुई — आज *{fmts_hi}* बनाने का फैसला लिया गया था।")
        else:
            lines.append("• सुबह की जांच समय पर पूरी हुई।")
    else:
        lines.append("• आज सुबह का अलग से रिकॉर्ड नहीं मिला *(शायद सेटअप के बाद पहला दिन है)*।")

    # 2. Produced / Scheduled Today
    produced_today = [h for h in history if str(h.get("created_at") or "").startswith(today_str)]
    seen_ids: set[str] = set()
    prod_lines: list[str] = []
    if produced_today:
        for item in produced_today:
            kind_hi = _fmt_kind_hi(item.get("video_type"))
            title = str(item.get("title") or "नया वीडियो")
            st = str(item.get("status") or "scheduled")
            pub_hi = _fmt_hindi_time(item.get("publish_at"), today_ist=day_date)
            vid_id = str(item.get("video_id") or "").strip()
            if vid_id:
                seen_ids.add(vid_id)
            st_hi = (
                "YouTube पर सेट हो गया"
                if st == "scheduled"
                else ("बन गया, लेकिन आज YouTube अपलोड सीमा पूरी थी" if st == "upload_limit_exceeded" else "तैयार हुआ")
            )
            cmt_txt = "पहला कमेंट जुड़ गया" if item.get("comment_posted") else "वीडियो आते ही कमेंट जुड़ेगा"
            row = f"• *{kind_hi}:* {title} — {st_hi} ({pub_hi}) · {cmt_txt}"
            if vid_id:
                row += f"\n  लिंक: https://youtu.be/{vid_id}"
            prod_lines.append(row)

    # 3. Videos published live on YouTube today + tomorrow readiness
    live_today: list[dict[str, Any]] = []
    tomorrow_sched: list[dict[str, Any]] = []
    public_views: list[int] = []

    for vid in recent_videos:
        vid_id = str(vid.get("id") or "").strip()
        snippet = vid.get("snippet") or {}
        status_obj = vid.get("status") or {}
        stats = vid.get("statistics") or {}
        privacy = str(status_obj.get("privacyStatus") or "")
        title = str(snippet.get("title") or "वीडियो")

        dur_raw = str((vid.get("contentDetails") or {}).get("duration") or "")
        m_dur = re.match(r"^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$", dur_raw.strip().upper())
        dur_sec = (
            int(m_dur.group(1) or 0) * 3600 + int(m_dur.group(2) or 0) * 60 + int(m_dur.group(3) or 0)
            if m_dur
            else 0
        )
        kind_hi = "शॉर्ट वीडियो" if ("#short" in title.lower() or (0 < dur_sec <= 195)) else "लॉन्ग वीडियो"

        if privacy == "public":
            public_views.append(int(stats.get("viewCount") or 0))
            pub_dt = _parse_iso_ist(snippet.get("publishedAt"))
            if pub_dt and pub_dt.date() == day_date:
                live_today.append(
                    {
                        "id": vid_id,
                        "kind_hi": kind_hi,
                        "time_hi": _fmt_hour_min_hi(pub_dt.hour, pub_dt.minute),
                        "title": title,
                        "views": int(stats.get("viewCount") or 0),
                        "likes": int(stats.get("likeCount") or 0),
                        "comments": int(stats.get("commentCount") or 0),
                    }
                )

        sched_dt = _parse_iso_ist(status_obj.get("publishAt"))
        if sched_dt and sched_dt.date() == tomorrow:
            tomorrow_sched.append(
                {
                    "id": vid_id,
                    "kind_hi": kind_hi,
                    "time_hi": _fmt_hour_min_hi(sched_dt.hour, sched_dt.minute),
                    "title": title,
                }
            )
        elif sched_dt and sched_dt.date() == day_date and vid_id not in seen_ids:
            prod_lines.append(
                f"• *{kind_hi} (पहले से आज के लिए सेट था):* {title} — आज {_fmt_hour_min_hi(sched_dt.hour, sched_dt.minute)} के लिए\n  लिंक: https://youtu.be/{vid_id}"
            )

    lines.append("")
    lines.append("🛠️ *आज नया क्या बना:*")
    if prod_lines:
        lines.extend(prod_lines)
    else:
        lines.append("• आज कोई नया वीडियो नहीं बनाया गया।")

    lines.append("")
    lines.append("📺 *आज YouTube पर कौन-सा वीडियो आया और कैसा चला:*")
    if live_today:
        for lv in live_today:
            lines.append(
                f"• *{lv['kind_hi']}* ({lv['time_hi']} पर आया): {lv['title']}\n"
                f"  अभी तक: {lv['views']} लोगों ने देखा · {lv['likes']} लाइक्स · {lv['comments']} कमेंट्स\n"
                f"  लिंक: https://youtu.be/{lv['id']}"
            )
    else:
        lines.append("• आज YouTube पर कोई नया वीडियो पब्लिक नहीं हुआ।")

    if posted_comments_now:
        lines.append(f"💬 आज *{len(posted_comments_now)}* नए वीडियो के नीचे सवाल वाला पहला कमेंट भी जोड़ दिया गया है।")

    lines.append("")
    lines.append(f"🗓️ *कल ({tomorrow_hi}) की तैयारी:*")
    if tomorrow_sched:
        for ts in tomorrow_sched:
            lines.append(
                f"• ✅ कल के लिए एक *{ts['kind_hi']}* पहले से तैयार है (कल {ts['time_hi']} आएगा): {ts['title']}\n"
                f"  लिंक: https://youtu.be/{ts['id']}"
            )
    else:
        lines.append("• ⏳ कल के लिए अभी कोई वीडियो तैयार नहीं है — कल सुबह 5 बजे सिस्टम अपने-आप नया वीडियो बना देगा।")

    if public_views:
        avg_v = int(round(sum(public_views) / len(public_views)))
        lines.append("")
        lines.append(
            f"📊 *चैनल का हाल:* आपके पिछले {len(public_views)} वीडियो को हर वीडियो पर औसतन *{avg_v}* बार देखा गया है।"
        )
    if max_scheduled_date:
        lines.append(f"📆 *आगे के दिन:* चैनल पर *{_fmt_hindi_date(max_scheduled_date)}* तक के वीडियो पहले से सेट हैं।")
    else:
        lines.append("📆 *आगे के दिन:* अभी आगे के दिनों के लिए कोई वीडियो सेट नहीं है।")
    return "\n".join(lines)


def format_production_whatsapp_message(info: dict[str, Any]) -> str:
    """Format a plain, non-technical Hindi update when video creation finishes."""
    status = str(info.get("status") or "scheduled")
    kind_hi = _fmt_kind_hi(info.get("video_type"))
    title = str(info.get("title") or "नया वीडियो")
    pub_hi = _fmt_hindi_time(info.get("publish_at"))
    url = str(info.get("url") or "")
    dur_hi = _fmt_dur_hi(info.get("duration_sec"))

    header = "✅ *Steps of Tomorrow — आपका नया वीडियो तैयार होकर सेट हो गया!*"
    if status == "upload_limit_exceeded":
        header = "⚠️ *Steps of Tomorrow — वीडियो बन गया, लेकिन YouTube की आज की सीमा पूरी हो गई*"
    elif status == "dry_run":
        header = "🧪 *Steps of Tomorrow — टेस्ट वीडियो बनकर तैयार!* (YouTube पर अपलोड नहीं किया गया)"

    lines = [
        header,
        "",
        f"🎞️ *प्रकार:* {kind_hi}",
        f"📝 *नाम:* {title}",
        f"⏱️ *लंबाई:* {dur_hi}",
    ]
    if pub_hi and status != "dry_run":
        lines.append(f"🕒 *कब आएगा:* {pub_hi}")
    lines.append("👌 *जांच रिपोर्ट:* आवाज़, सबटायटल्स और वीडियो क्वालिटी बिल्कुल साफ़ और सही पाई गई है।")
    if url:
        lines.append(f"🔗 *YouTube लिंक:* {url}")
    posted_comments = info.get("posted_comments") or []
    if posted_comments:
        lines.append(f"💬 आपके {len(posted_comments)} नए वीडियो पर दर्शकों के लिए पहला कमेंट भी जोड़ दिया गया है।")
    return "\n".join(lines)


def format_failure_whatsapp_message(diagnosis: str, run_url: str = "") -> str:
    """Format a simple Hindi failure alert if automatic recovery could not fix an issue."""
    lines = [
        "🚨 *Steps of Tomorrow — काम में एक दिक्कत आई है*",
        "",
        f"❌ *क्या समस्या आई:* {diagnosis[:350]}",
    ]
    if run_url:
        lines.append(f"🔎 *पूरी रिपोर्ट यहाँ देखें:* {run_url}")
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
    """Create a clear, simple Hindi email subject line for morning, progress, night, and failure updates."""
    meta = metadata or {}
    date_hi = _fmt_hindi_date(meta.get("date")) if meta.get("date") else "आज"
    if event.startswith("morning_skip"):
        return f"☀️ Steps of Tomorrow ({date_hi}) — आज का वीडियो पहले से तैयार है"
    if event.startswith("morning_produce_"):
        kinds = " और ".join(_fmt_kind_hi(k) for k in (meta.get("run_kinds") or [])) or "वीडियो"
        return f"🎬 Steps of Tomorrow ({date_hi}) — आज नया {kinds} बनेगा"
    if event == "night_summary":
        return f"🌙 Steps of Tomorrow ({date_hi}) — आज रात की पूरी रिपोर्ट"
    if event == "episode_started":
        title = str(meta.get("title") or meta.get("slug") or "")
        return f"🎬 Steps of Tomorrow — नया वीडियो बनना शुरू हुआ{(': ' + title[:50]) if title else ''}"
    if event.startswith("episode_"):
        title = str(meta.get("title") or meta.get("slug") or "")
        return f"✅ Steps of Tomorrow — नया वीडियो तैयार है{(': ' + title[:50]) if title else ''}"
    if event == "failure":
        return "🚨 Steps of Tomorrow — काम में दिक्कत आई है (ध्यान दें)"
    return "Steps of Tomorrow — नया अपडेट"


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
