"""Cloud notification dispatcher for Telegram Bot alerts."""

from __future__ import annotations

import base64
import html as html_lib
import json
import os
import re
import subprocess
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import requests

from .config import IST, NOTIFY_FEED_FILE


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
        return "लॉन्ग वीडियो (विस्तृत डॉक्यूमेंट्री)"
    return "शॉर्ट वीडियो (लघु)"


def _fmt_date_en(val: Any) -> str:
    if not val:
        return ""
    try:
        d = _coerce_ist_date(val)
        return d.strftime("%d %b %Y")
    except Exception:
        return str(val)


def _fmt_time_en(raw: Any, *, today_ist: Any = None, include_date: bool = True) -> str:
    txt = str(raw or "").strip()
    if not txt:
        return ""
    dt = _parse_iso_ist(txt)
    if dt is not None:
        tm = dt.strftime("%I:%M %p IST").lstrip("0")
        if not include_date:
            return tm
        if today_ist is not None:
            try:
                td = _coerce_ist_date(today_ist)
                if dt.date() == td:
                    return f"Today at {tm}"
                if dt.date() == td + timedelta(days=1):
                    return f"Tomorrow at {tm}"
            except Exception:
                pass
        return f"{dt.strftime('%d %b')}, {tm}"
    return txt


def _fmt_kind_en(kind: Any) -> str:
    k = str(kind or "").strip().lower()
    if k == "long":
        return "Long Documentary Video"
    return "Short Video"


def _fmt_dur_en(dur_sec: Any) -> str:
    try:
        sec_i = max(0, int(round(float(dur_sec))))
    except Exception:
        return str(dur_sec or "-")
    mins, secs = divmod(sec_i, 60)
    if mins > 0 and secs > 0:
        return f"{mins}m {secs}s"
    if mins > 0:
        return f"{mins}m"
    return f"{secs}s"


def _resolve_lang(lang: str | None) -> str:
    raw = str(lang or os.environ.get("NOTIFY_LANG", "hi")).strip().lower()
    return "en" if raw.startswith("en") else "hi"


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


def format_morning_schedule_message(
    today_ist: Any,
    today_videos: list[dict[str, Any]],
    run_kinds: list[str],
    max_scheduled_date: Any = None,
    viral_source: str = "",
    target_publish_at: str = "",
    lang: str = "hi",
) -> str:
    """Format the daily morning schedule report in clean, emoji-free Hindi or English."""
    if _resolve_lang(lang) == "en":
        day_name = today_ist.strftime("%A") if hasattr(today_ist, "strftime") else ""
        date_en = _fmt_date_en(today_ist)
        is_sunday = hasattr(today_ist, "weekday") and today_ist.weekday() == 6
        shorts = [v for v in today_videos if v.get("format") == "short"]
        longs = [v for v in today_videos if v.get("format") == "long"]

        def _fmt_vid_en(v: dict[str, Any]) -> str:
            kind_en = _fmt_kind_en(v.get("format"))
            tm_en = _fmt_time_en(v.get("publish_iso") or v.get("time_ist"), today_ist=today_ist, include_date=False)
            mode_en = "already published today" if v.get("mode") == "published_today" else "already scheduled for today"
            vid_id = str(v.get("id") or "").strip()
            row = f"- *{kind_en}* ({mode_en} at {tm_en})\n  Title: {v.get('title', '')}"
            if vid_id:
                row += f"\n  Link: https://youtu.be/{vid_id}"
            return row

        lines = [
            "*Steps of Tomorrow — Morning Schedule Report*",
            f"Date: {date_en} ({day_name})",
            "",
        ]
        if not run_kinds:
            lines.append("*Today's Schedule Status:*")
            lines.append("All required videos for today are already covered on YouTube:")
            for v in today_videos:
                lines.append(_fmt_vid_en(v))
            lines.append("")
            lines.append("*Decision:*")
            lines.append(
                "No new video will be produced today because today's schedule is already complete."
                if not is_sunday
                else "Both Sunday Short and Long videos are already scheduled/published today, so no new video will be produced."
            )
        else:
            lines.append("*Today's Schedule Status:*")
            for v in shorts + longs:
                lines.append(_fmt_vid_en(v))
            needed_str = " and ".join(_fmt_kind_en(k) for k in run_kinds)
            lines.append("")
            lines.append("*Decision:*")
            lines.append(f"The pipeline will now automatically produce and schedule: *{needed_str}*.")
            if target_publish_at:
                lines.append(f"*Target Publish Time:* {_fmt_time_en(target_publish_at, today_ist=today_ist)}")
                if viral_source:
                    lines.append(f"Timing Source: {viral_source}")
        if max_scheduled_date:
            lines.extend(["", f"*Schedule Horizon:* Videos are currently lined up through *{_fmt_date_en(max_scheduled_date)}*."])
        return "\n".join(lines)

    day_idx = today_ist.weekday() if hasattr(today_ist, "weekday") else 0
    day_hi = _WEEKDAYS_HI[day_idx] if 0 <= day_idx < 7 else ""
    date_hi = _fmt_hindi_date(today_ist)
    is_sunday = day_idx == 6

    shorts = [v for v in today_videos if v.get("format") == "short"]
    longs = [v for v in today_videos if v.get("format") == "long"]

    def _fmt_vid(v: dict[str, Any]) -> str:
        kind_hi = _fmt_kind_hi(v.get("format"))
        tm_hi = _fmt_hindi_time(v.get("publish_iso") or v.get("time_ist"), today_ist=today_ist, include_date=False)
        mode_hi = (
            "चैनल पर सार्वजनिक रूप से प्रसारित हो चुका है"
            if v.get("mode") == "published_today"
            else "आज के प्रसारण के लिए पहले से निर्धारित है"
        )
        vid_id = str(v.get("id") or "").strip()
        row = f"- *{kind_hi}* ({tm_hi} पर {mode_hi})\n  शीर्षक: {v.get('title', '')}"
        if vid_id:
            row += f"\n  सीधा लिंक: https://youtu.be/{vid_id}"
        return row

    lines = [
        "*Steps of Tomorrow — प्रातःकालीन विस्तृत जांच रिपोर्ट*",
        f"तिथि: {date_hi} ({day_hi})",
        "",
    ]

    if not run_kinds:
        lines.append("*आज के चैनल शेड्यूल की स्थिति:*")
        lines.append("प्रातःकालीन जांच में पाया गया है कि आज के लिए आवश्यक वीडियो पहले से ही आपके YouTube चैनल पर व्यवस्थित है:")
        for v in today_videos:
            lines.append(_fmt_vid(v))
        lines.append("")
        lines.append("*आज का निर्णय:*")
        if is_sunday:
            lines.append(
                "आज रविवार के दिन निर्धारित शॉर्ट और लॉन्ग दोनों प्रकार के वीडियो पहले से तैयार हैं। इसलिए आज कोई अतिरिक्त या नया वीडियो निर्मित नहीं किया जाएगा, जिससे चैनल का नियमित अनुशासन और विषय-चयन संतुलित बना रहे।"
            )
        else:
            lines.append(
                "चूंकि आज के लिए निर्धारित वीडियो पहले से ही तैयार और व्यवस्थित है, इसलिए आज कोई नया वीडियो नहीं बनाया जाएगा।"
            )
    elif "short" in run_kinds and "long" in run_kinds:
        lines.append("*आज के चैनल शेड्यूल की स्थिति:*")
        lines.append(
            "रविवार के दिन चैनल पर एक शॉर्ट वीडियो तथा एक विस्तृत डॉक्यूमेंट्री वीडियो, दोनों का प्रसारण निर्धारित होता है। आज की जांच में दोनों में से कोई भी वीडियो पहले से तैयार नहीं मिला है।"
        )
        lines.append("")
        lines.append("*आज का निर्णय:*")
        lines.append(
            "प्रणाली आज क्रमशः दोनों वीडियो — एक नया शॉर्ट वीडियो और एक नया लॉन्ग वीडियो — तैयार करेगी। स्क्रिप्ट लेखन, हिंदी कथावाचन की रिकॉर्डिंग, उच्च गुणवत्ता वाले दृश्य संयोजन तथा पूर्ण गुणवत्ता परीक्षण के उपरांत दोनों वीडियो को स्वतः YouTube पर निर्धारित समय के लिए अपलोड किया जाएगा।"
        )
    elif run_kinds == ["long"]:
        lines.append("*आज के चैनल शेड्यूल की स्थिति:*")
        if shorts:
            lines.append("आज के लिए शॉर्ट वीडियो पहले से ही चैनल पर तैयार पाया गया है:")
            for v in shorts:
                lines.append(_fmt_vid(v))
        lines.append("परंतु रविवार के लिए निर्धारित लॉन्ग वीडियो (विस्तृत डॉक्यूमेंट्री) अभी रिक्त है।")
        lines.append("")
        lines.append("*आज का निर्णय:*")
        lines.append(
            "आज केवल एक नया लॉन्ग वीडियो (डॉक्यूमेंट्री) तैयार किया जाएगा और पूर्ण गुणवत्ता जांच के बाद स्वतः YouTube पर निर्धारित समय के लिए अपलोड कर दिया जाएगा।"
        )
    elif run_kinds == ["short"] and longs:
        lines.append("*आज के चैनल शेड्यूल की स्थिति:*")
        lines.append("आज के लिए लॉन्ग वीडियो पहले से ही चैनल पर तैयार पाया गया है:")
        for v in longs:
            lines.append(_fmt_vid(v))
        lines.append("परंतु आज के लिए निर्धारित शॉर्ट वीडियो का स्थान अभी रिक्त है।")
        lines.append("")
        lines.append("*आज का निर्णय:*")
        lines.append(
            "आज केवल एक नया शॉर्ट वीडियो तैयार किया जाएगा और पूर्ण गुणवत्ता जांच के पश्चात स्वतः YouTube पर अपलोड करके निर्धारित समय पर सेट कर दिया जाएगा।"
        )
    else:
        lines.append("*आज के चैनल शेड्यूल की स्थिति:*")
        lines.append("आज की प्रातःकालीन जांच में पाया गया है कि आज के लिए कोई भी नया शॉर्ट वीडियो पहले से निर्धारित नहीं है।")
        lines.append("")
        lines.append("*आज का निर्णय:*")
        lines.append(
            "प्रणाली अभी एक ताजा और रोचक विषय का चयन करके नया शॉर्ट वीडियो बनाने का कार्य प्रारंभ कर रही है। निर्माण, ध्वनि संतुलन और गुणवत्ता जांच पूर्ण होते ही वीडियो को स्वतः YouTube पर निर्धारित समय के लिए अपलोड किया जाएगा।"
        )

    if run_kinds and target_publish_at:
        lines.append("")
        lines.append(f"*नए वीडियो के प्रसारण का संभावित समय:* {_fmt_hindi_time(target_publish_at, today_ist=today_ist)}")
        if "top views" in (viral_source or "").lower():
            lines.append(
                "समय चयन का आधार: यह समय आपके चैनल पर पूर्व में सर्वाधिक देखे गए वीडियो के दर्शक-सक्रियता विश्लेषण के आधार पर चुना गया है।"
            )

    if max_scheduled_date:
        lines.append("")
        lines.append(
            f"*आगामी योजना:* वर्तमान में आपके चैनल पर *{_fmt_hindi_date(max_scheduled_date)}* तक के वीडियो पहले से ही क्रमबद्ध और निर्धारित हैं। जिस किसी आगामी दिवस का स्थान रिक्त मिलेगा, प्रणाली उस दिन स्वतः नया वीडियो तैयार करेगी।"
        )
    return "\n".join(lines)


def format_episode_started_message(info: dict[str, Any], lang: str = "hi") -> str:
    """Format an emoji-free notification when episode creation starts in Hindi or English."""
    kind_raw = info.get("video_type")
    title = str(info.get("title") or "")
    summary = str(info.get("topic_summary") or "").strip()
    if _resolve_lang(lang) == "en":
        kind_en = _fmt_kind_en(kind_raw)
        pub_en = _fmt_time_en(info.get("publish_at"))
        lines = [
            "*Steps of Tomorrow — Video Production Started*",
            "",
            f"Topic selected and automated creation has started ({kind_en}). Estimated completion time: 3 to 5 minutes.",
            "",
            f"- Type: {kind_en}",
            f"- Title: {title or 'New Episode'}",
        ]
        if pub_en:
            lines.append(f"- Target Publish: {pub_en}")
        if summary:
            lines.append(f"- Summary: {summary}")
        lines.extend(["", "Voiceover, stock motion visuals, subtitles, music mixing, and broadcast QA checks are running now."])
        return "\n".join(lines)

    kind_hi = _fmt_kind_hi(kind_raw)
    title = title or "नया विषय"
    publish_hi = _fmt_hindi_time(info.get("publish_at"))

    lines = [
        "*Steps of Tomorrow — नए वीडियो के निर्माण की शुरुआत*",
        "",
        "प्रणाली ने आज के लिए एक उपयुक्त, रोचक एवं तथ्यपरक विषय का चयन पूर्ण कर लिया है और अब वीडियो बनाने की प्रक्रिया आरंभ हो चुकी है।",
        "",
        "*चयनित वीडियो का प्रारंभिक विवरण:*",
        f"- वीडियो का प्रकार: {kind_hi}",
        f"- निर्धारित शीर्षक: {title}",
        "- अनुमानित निर्माण समय: लगभग 3 से 5 मिनट",
    ]
    if publish_hi:
        lines.append(f"- संभावित प्रसारण समय: {publish_hi}")
    if summary:
        lines.append(f"- मुख्य कथा-सार: {summary}")
    lines.extend(
        [
            "",
            "*वर्तमान कार्य-प्रगति:*",
            "इस समय संपूर्ण हिंदी कथा-लेखन पूर्ण हो चुका है। अब प्राकृतिक हिंदी स्वर में कथावाचन की रिकॉर्डिंग, विषय के अनुरूप उच्च गुणवत्ता वाली चलचित्र क्लिप्स और वास्तविक वैज्ञानिक चित्रों का संकलन तथा पृष्ठभूमि संगीत के साथ ध्वनि-संतुलन किया जा रहा है। वीडियो के पूर्ण रूप से तैयार होकर अपलोड होते ही आपको अगली विस्तृत सूचना प्राप्त होगी।",
        ]
    )
    return "\n".join(lines)


def format_night_summary_message(
    today_ist: Any,
    recent_videos: list[dict[str, Any]],
    history: list[dict[str, Any]],
    notify_state: dict[str, Any] | None = None,
    max_scheduled_date: Any = None,
    posted_comments_now: list[str] | None = None,
    analytics: dict[str, Any] | None = None,
    lang: str = "hi",
) -> str:
    """Format the 9-10 PM IST full-day progress summary in emoji-free Hindi or English."""
    day_date = _coerce_ist_date(today_ist)
    tomorrow = day_date + timedelta(days=1)
    today_str = str(day_date)
    state = notify_state or {}
    if _resolve_lang(lang) == "en":
        produced_today = [h for h in history if str(h.get("created_at") or "").startswith(today_str)]
        lines = [
            "*Steps of Tomorrow — Night Daily Progress Report*",
            f"Date: {_fmt_date_en(day_date)} ({day_date.strftime('%A')})",
            "",
            "*1. Morning Check Status:*",
        ]
        if str(state.get("last_morning_date") or "") == today_str:
            act = str(state.get("last_action") or "")
            lines.append(
                "- Morning check ran cleanly and found today's schedule already covered (no duplicate created)."
                if act == "skip_covered"
                else f"- Morning check triggered automated production action: {act}."
            )
        else:
            lines.append("- No separate morning state entry recorded today.")
        lines.extend(["", "*2. Today's Production & Scheduling:*"])
        if produced_today:
            for item in produced_today:
                pub_en = _fmt_time_en(item.get("publish_at"), today_ist=day_date)
                vid_id = str(item.get("video_id") or "").strip()
                row = f"- *{_fmt_kind_en(item.get('video_type'))}:* {item.get('title', 'New Video')} ({item.get('status', 'scheduled')} @ {pub_en})"
                if vid_id:
                    row += f"\n  Link: https://youtu.be/{vid_id}"
                lines.append(row)
        else:
            lines.append("- No new automated video was produced today.")
        public_views = [
            int((v.get("statistics") or {}).get("viewCount") or 0)
            for v in recent_videos
            if (v.get("status") or {}).get("privacyStatus") == "public"
        ]
        lines.extend(["", "*3. Overall Channel & Analytics Summary:*"])
        if public_views:
            lines.append(f"- Recent {len(public_views)} public videos average *{int(round(sum(public_views) / len(public_views)))}* views each.")
        if max_scheduled_date:
            lines.append(f"- Scheduled queue covered through *{_fmt_date_en(max_scheduled_date)}*.")
        if analytics and analytics.get("available"):
            s28 = analytics.get("summary_28d") or {}
            mins_28 = int(round(float(s28.get("estimatedMinutesWatched") or 0)))
            avg_pct = round(float(s28.get("averageViewPercentage") or 0), 1)
            subs_net = int(s28.get("subscribersGained") or 0) - int(s28.get("subscribersLost") or 0)
            lines.append(
                f"- YouTube Analytics (28d): *{int(s28.get('views') or 0)}* views, *{mins_28}* watch minutes ({round(mins_28 / 60.0, 1)}h), avg retention *{avg_pct}%*, net subscribers *{subs_net:+}*."
            )
        return "\n".join(lines)

    day_idx = day_date.weekday()
    day_hi = _WEEKDAYS_HI[day_idx] if 0 <= day_idx < 7 else ""
    date_hi = _fmt_hindi_date(day_date)
    tomorrow_hi = _fmt_hindi_date(tomorrow)
    state = notify_state or {}

    lines = [
        "*Steps of Tomorrow — रात्रि की संपूर्ण दैनिक प्रगति रिपोर्ट*",
        f"तिथि: {date_hi} ({day_hi})",
        "",
        "*1. प्रातःकालीन जांच एवं निर्णय का विवरण:*",
    ]

    if str(state.get("last_morning_date") or "") == today_str:
        last_action = str(state.get("last_action") or "")
        if last_action == "skip_covered":
            lines.append(
                "- आज प्रातः लगभग 5:00 बजे चैनल की स्वतः जांच की गई थी। जांच में यह स्पष्ट हुआ कि आज के लिए आवश्यक वीडियो पहले से तैयार था, इसलिए कोई अतिरिक्त या नया वीडियो नहीं बनाया गया।"
            )
        elif last_action.startswith("produce_"):
            parts = last_action.replace("produce_", "").split("_")
            fmts_hi = " और ".join(_fmt_kind_hi(p) for p in parts if p)
            lines.append(
                f"- आज प्रातः लगभग 5:00 बजे चैनल की जांच के बाद *{fmts_hi}* के निर्माण का निर्णय लिया गया और प्रणाली ने कार्य आरंभ किया।"
            )
        else:
            lines.append("- आज प्रातःकालीन जांच समय पर सफलतापूर्वक पूर्ण की गई।")
    else:
        lines.append("- आज प्रातःकालीन जांच का अलग से विवरण अभिलेख में दर्ज नहीं मिला है।")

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
            if st == "scheduled":
                st_hi = f"सफलतापूर्वक निर्मित होकर {pub_hi} पर प्रसारण हेतु निर्धारित किया गया"
            elif st == "upload_limit_exceeded":
                st_hi = "वीडियो निर्मित हो गया, किंतु YouTube की दैनिक अपलोड सीमा पूर्ण होने के कारण अपलोड रोका गया"
            else:
                st_hi = f"तैयार होकर {pub_hi} के लिए व्यवस्थित हुआ"
            cmt_txt = (
                "दर्शक-संवाद हेतु पहला कमेंट जोड़ा जा चुका है"
                if item.get("comment_posted")
                else "सार्वजनिक होते ही पहला संवाद कमेंट स्वतः जुड़ जाएगा"
            )
            row = f"- *{kind_hi}:* {title}\n  वर्तमान स्थिति: {st_hi}। {cmt_txt}।"
            if vid_id:
                row += f"\n  सीधा लिंक: https://youtu.be/{vid_id}"
            prod_lines.append(row)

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
        kind_hi = "शॉर्ट वीडियो (लघु)" if ("#short" in title.lower() or (0 < dur_sec <= 195)) else "लॉन्ग वीडियो (डॉक्यूमेंट्री)"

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
                f"- *{kind_hi} (पूर्व से आज के लिए निर्धारित था):* {title}\n  निर्धारित समय: आज {_fmt_hour_min_hi(sched_dt.hour, sched_dt.minute)}\n  सीधा लिंक: https://youtu.be/{vid_id}"
            )

    lines.extend(["", "*2. आज के निर्माण और शेड्यूलिंग की स्थिति:*"])
    if prod_lines:
        lines.extend(prod_lines)
    else:
        lines.append("- आज कोई नया स्वचालित वीडियो निर्मित नहीं किया गया।")

    lines.extend(["", "*3. आज YouTube पर प्रसारित हुए वीडियो एवं दर्शकों की प्रतिक्रिया:*"])
    if live_today:
        for lv in live_today:
            lines.append(
                f"- *{lv['kind_hi']}* (आज {lv['time_hi']} पर प्रसारित)\n"
                f"  शीर्षक: {lv['title']}\n"
                f"  दर्शक प्रतिक्रिया: अब तक इस वीडियो को *{lv['views']}* बार देखा जा चुका है, *{lv['likes']}* दर्शकों ने इसे पसंद किया है तथा इस पर *{lv['comments']}* टिप्पणियाँ प्राप्त हुई हैं।\n"
                f"  सीधा लिंक: https://youtu.be/{lv['id']}"
            )
    else:
        lines.append("- आज YouTube पर कोई नया वीडियो सार्वजनिक रूप से प्रसारित नहीं हुआ।")

    if posted_comments_now:
        lines.append(
            f"- आज *{len(posted_comments_now)}* नए प्रकाशित वीडियो के नीचे दर्शकों से जुड़ाव बढ़ाने हेतु पहला प्रश्न-आधारित कमेंट भी स्वतः जोड़ा गया है।"
        )

    lines.extend(["", f"*4. आगामी दिवस ({tomorrow_hi}) की तैयारी:*"])
    if tomorrow_sched:
        for ts in tomorrow_sched:
            lines.append(
                f"- कल के लिए एक *{ts['kind_hi']}* पहले से ही तैयार एवं निर्धारित है, जो कल *{ts['time_hi']}* पर स्वतः प्रसारित होगा।\n"
                f"  शीर्षक: {ts['title']}\n"
                f"  सीधा लिंक: https://youtu.be/{ts['id']}"
            )
    else:
        lines.append(
            "- कल के लिए अभी कोई वीडियो तैयार या निर्धारित नहीं है। कल प्रातः 5:00 बजे प्रणाली स्वतः चैनल की जांच करके नया वीडियो बनाने की प्रक्रिया आरंभ करेगी।"
        )

    lines.extend(["", "*5. चैनल की समग्र स्थिति एवं आगे की योजना:*"])
    if public_views:
        avg_v = int(round(sum(public_views) / len(public_views)))
        lines.append(
            f"- आपके चैनल के पिछले *{len(public_views)}* सार्वजनिक वीडियो का औसत प्रदर्शन *{avg_v}* दृश्य प्रति वीडियो रहा है।"
        )
    if max_scheduled_date:
        lines.append(
            f"- वर्तमान में आपके चैनल पर आगामी *{_fmt_hindi_date(max_scheduled_date)}* तक के वीडियो पहले से ही सुव्यवस्थित और निर्धारित हैं।"
        )
    else:
        lines.append("- वर्तमान में आगामी दिनों के लिए कोई पूर्व-निर्धारित वीडियो पंक्ति में नहीं है।")
    if analytics and analytics.get("available"):
        s28 = analytics.get("summary_28d") or {}
        views_28 = int(s28.get("views") or 0)
        mins_28 = int(round(float(s28.get("estimatedMinutesWatched") or 0)))
        hrs_28 = round(mins_28 / 60.0, 1)
        avg_pct = round(float(s28.get("averageViewPercentage") or 0), 1)
        subs_net = int(s28.get("subscribersGained") or 0) - int(s28.get("subscribersLost") or 0)
        lines.append(
            f"- YouTube एनालिटिक्स (पिछले 28 दिन): कुल *{views_28}* दृश्य, *{mins_28}* मिनट ({hrs_28} घंटे) वॉच टाइम, औसत रिटेंशन *{avg_pct}%* तथा *{subs_net:+}* नेट सब्सक्राइबर्स।"
        )
    return "\n".join(lines)


def format_production_message(info: dict[str, Any], lang: str = "hi") -> str:
    """Format an emoji-free notification when episode creation finishes in Hindi or English."""
    status = str(info.get("status") or "scheduled")
    title = str(info.get("title") or "")
    url = str(info.get("url") or "")
    if _resolve_lang(lang) == "en":
        kind_en = _fmt_kind_en(info.get("video_type"))
        dur_en = _fmt_dur_en(info.get("duration_sec"))
        pub_en = _fmt_time_en(info.get("publish_at"))
        header = "*Steps of Tomorrow — New Video Ready & Scheduled*"
        intro = "Your new video passed all voice clarity, visual continuity, and loudness QA checks."
        if status == "public":
            header = "*Steps of Tomorrow — New Video Published Immediately*"
            intro = "Your new video is live as Public on YouTube right now."
        elif status == "dry_run":
            header = "*Steps of Tomorrow — Test Video Ready (Not Uploaded)*"
            intro = "Your test video passed all QA checks and has been delivered for preview."
        elif status == "upload_limit_exceeded":
            header = "*Steps of Tomorrow — Video Ready (YouTube Daily Upload Limit Reached)*"
            intro = "The video passed QA, but YouTube's 24-hour upload limit blocked uploading today."
        lines = [header, "", intro, "", f"- Format: {kind_en}", f"- Title: {title or 'New Video'}", f"- Duration: {dur_en}"]
        if status == "public":
            lines.append("- Visibility: Published Public Immediately")
        elif pub_en and status != "dry_run":
            lines.append(f"- Scheduled Publish: {pub_en}")
        if url:
            lines.append(f"- YouTube Link: {url}")
        return "\n".join(lines)

    kind_hi = _fmt_kind_hi(info.get("video_type"))
    title = title or "नया वीडियो"
    pub_hi = _fmt_hindi_time(info.get("publish_at"))
    url = str(info.get("url") or "")
    dur_hi = _fmt_dur_hi(info.get("duration_sec"))

    header = "*Steps of Tomorrow — नया वीडियो पूर्णतः तैयार एवं निर्धारित हो गया*"
    intro = "आपका नया वीडियो सफलतापूर्वक निर्मित हो चुका है और प्रसारण के लिए सभी तकनीकी एवं गुणवत्ता मानकों पर खरा उतरा है।"
    if status == "public":
        header = "*Steps of Tomorrow — नया वीडियो पूर्णतः तैयार एवं तुरंत सार्वजनिक हो गया*"
        intro = "आपका नया वीडियो सफलतापूर्वक निर्मित होकर तुरंत सार्वजनिक रूप से YouTube पर प्रकाशित कर दिया गया है।"
    elif status == "upload_limit_exceeded":
        header = "*Steps of Tomorrow — वीडियो निर्मित हुआ, किंतु YouTube अपलोड सीमा पूर्ण है*"
        intro = "वीडियो का निर्माण और संपूर्ण गुणवत्ता परीक्षण सफलतापूर्वक पूर्ण हो चुका है, लेकिन YouTube चैनल की आज की अपलोड सीमा पूरी हो जाने के कारण इसे अभी अपलोड नहीं किया जा सका।"
    elif status == "dry_run":
        header = "*Steps of Tomorrow — परीक्षण वीडियो पूर्णतः तैयार (अपलोड नहीं किया गया)*"
        intro = "परीक्षण के उद्देश्य से यह वीडियो सफलतापूर्वक बनाया गया है और सभी गुणवत्ता जांच में पास हो चुका है। निर्देशानुसार इसे YouTube पर अपलोड नहीं किया गया है।"

    lines = [
        header,
        "",
        intro,
        "",
        "*निर्मित वीडियो का विस्तृत विवरण:*",
        f"- वीडियो का प्रकार: {kind_hi}",
        f"- शीर्षक: {title}",
        f"- कुल अवधि: {dur_hi}",
    ]
    if status == "public":
        lines.append("- प्रसारण स्थिति: अभी तुरंत सार्वजनिक (Public)")
    elif pub_hi and status != "dry_run":
        lines.append(f"- निर्धारित प्रसारण समय: {pub_hi}")
    lines.append(
        "- गुणवत्ता जांच परिणाम: कथावाचन की स्पष्टता, पर्दे पर प्रदर्शित हिंदी शब्दों का सटीक तालमेल, चलचित्र दृश्यों की चमक तथा ध्वनि का संतुलन पूरी तरह मानकों के अनुरूप पाया गया है।"
    )
    if url:
        lines.append(f"- सीधा YouTube लिंक: {url}")
    posted_comments = info.get("posted_comments") or []
    if posted_comments:
        lines.append(
            f"- संवाद सक्रियता: आपके {len(posted_comments)} नए प्रकाशित वीडियो के नीचे दर्शकों की भागीदारी बढ़ाने हेतु पहला कमेंट भी स्वतः जोड़ दिया गया है।"
        )
    return "\n".join(lines)


def format_failure_message(diagnosis: str, run_url: str = "", lang: str = "hi") -> str:
    """Format an emoji-free, jargon-free failure alert when retry could not recover in Hindi or English."""
    if _resolve_lang(lang) == "en":
        lines = [
            "Steps of Tomorrow — Needs Attention",
            "",
            "We hit a small snag while making today's video and paused after retrying.",
            "",
            f"What happened: {diagnosis[:350]}",
        ]
        if run_url:
            lines.extend(["", f"Details: {run_url}"])
        return "\n".join(lines)

    lines = [
        "Steps of Tomorrow — ध्यान दें",
        "",
        "आज की वीडियो तैयार करते समय एक छोटी सी दिक्कत आ गई थी। दोबारा कोशिश की गई, लेकिन वीडियो पूरी नहीं हो पाई।",
        "",
        f"वजह: {diagnosis[:350]}",
    ]
    if run_url:
        lines.extend(["", f"पूरी जानकारी: {run_url}"])
    return "\n".join(lines)


def _markdown_to_telegram_html(text: str) -> str:
    escaped = html_lib.escape(text)
    escaped = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", escaped)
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
            msg_ids: list[str] = []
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
                if resp.ok:
                    try:
                        mid = (resp.json().get("result") or {}).get("message_id")
                        if mid:
                            msg_ids.append(str(mid))
                    except Exception:
                        pass
                else:
                    resp_plain = requests.post(
                        api_url,
                        json={"chat_id": chat_id, "text": message[:4000], "disable_web_page_preview": True},
                        timeout=20,
                    )
                    last_status = resp_plain.status_code
                    if resp_plain.ok:
                        try:
                            mid = (resp_plain.json().get("result") or {}).get("message_id")
                            if mid:
                                msg_ids.append(str(mid))
                        except Exception:
                            pass
                    else:
                        all_ok = False
                        break
            results.append({"provider": "telegram", "ok": all_ok, "status": last_status, "chat_id": chat_id, "message_ids": msg_ids})
            print(f"TELEGRAM_NOTIFY_{'OK' if all_ok else 'WARN'} [telegram]: status={last_status}")
        except Exception as exc:
            results.append({"provider": "telegram", "ok": False, "error": str(exc), "chat_id": chat_id, "message_ids": []})
            print(f"TELEGRAM_NOTIFY_WARN [telegram]: {exc}")

    all_mids = [mid for r in results for mid in (r.get("message_ids") or [])]
    return {"sent": any(r.get("ok") for r in results), "skipped": False, "message_ids": all_mids, "providers": results}


def _record_notification_feed(
    message: str,
    *,
    event: str = "pipeline",
    metadata: dict[str, Any] | None = None,
    feed_path: Path = NOTIFY_FEED_FILE,
) -> list[dict[str, Any]]:
    """Persist recent notifications in a capped JSON log so the web portal mirrors Telegram."""
    try:
        existing: list[dict[str, Any]] = []
        if feed_path.exists():
            raw = json.loads(feed_path.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                existing = raw
    except Exception:
        existing = []

    clean_lines = [ln.strip().replace("*", "") for ln in str(message or "").splitlines() if ln.strip()]
    title = (clean_lines[0] if clean_lines else "Steps of Tomorrow सूचना")[:140]
    now_dt = datetime.now(IST)
    entry: dict[str, Any] = {
        "id": f"feed_{int(now_dt.timestamp() * 1000)}_{event}",
        "timestamp_ist": now_dt.isoformat(timespec="seconds"),
        "event": event,
        "title": title,
        "message": str(message or ""),
        "source": "pipeline",
    }
    if metadata:
        entry["metadata"] = metadata

    updated = [entry, *existing][:40]
    # Keep compact embedded thumbnail previews on newest 12 items so JSON stays fast & lightweight
    for idx, row in enumerate(updated):
        if idx >= 12 and isinstance(row, dict) and isinstance(row.get("metadata"), dict):
            row["metadata"].pop("thumb_data_url", None)
    try:
        feed_path.parent.mkdir(parents=True, exist_ok=True)
        feed_path.write_text(json.dumps(updated, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    except Exception as exc:
        print(f"NOTIFY_FEED_WRITE_WARN: {exc}")
    return updated


def _build_compact_thumb_data_url(thumb_path: Path | None) -> str:
    """Create a compact <=26 KB base64 JPEG data URL so test thumbnails show instantaneously everywhere."""
    if not thumb_path or not thumb_path.exists():
        return ""
    tmp_jpg = thumb_path.with_name(f"{thumb_path.stem}_web_preview.jpg")
    try:
        subprocess.run(
            [
                "ffmpeg",
                "-nostdin",
                "-y",
                "-i",
                str(thumb_path),
                "-vf",
                "scale='min(360,iw)':-2",
                "-q:v",
                "6",
                "-frames:v",
                "1",
                str(tmp_jpg),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=25,
        )
        raw = tmp_jpg.read_bytes()
        if 100 < len(raw) <= 26000:
            return "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")
    except Exception:
        pass
    finally:
        tmp_jpg.unlink(missing_ok=True)
    return ""


def _upload_preview_assets_to_github(
    mp4_path: Path,
    thumb_path: Path | None,
    slug: str,
) -> dict[str, Any]:
    """Upload preview MP4 & JPEG thumbnail to GitHub Release `test-previews` for zero-quota streaming."""
    gh_tok = os.environ.get("GITHUB_TOKEN", "").strip() or os.environ.get("GH_TOKEN", "").strip()
    repo = os.environ.get("GITHUB_REPOSITORY", "mohit-vishnoi/steps-of-tomorrow-auto").strip()
    if not gh_tok or not repo or not mp4_path.exists():
        return {}
    headers = {
        "Authorization": f"Bearer {gh_tok}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    try:
        rel_id = None
        r_get = requests.get(
            f"https://api.github.com/repos/{repo}/releases/tags/test-previews",
            headers=headers,
            timeout=20,
        )
        if r_get.ok:
            rel_id = r_get.json().get("id")
        elif r_get.status_code == 404:
            r_new = requests.post(
                f"https://api.github.com/repos/{repo}/releases",
                headers=headers,
                json={
                    "tag_name": "test-previews",
                    "name": "Studio Test Video Previews",
                    "body": "Direct streaming MP4 and thumbnail preview assets for Steps of Tomorrow Studio.",
                    "draft": False,
                    "prerelease": True,
                },
                timeout=20,
            )
            if r_new.ok:
                rel_id = r_new.json().get("id")
            else:
                r_retry = requests.get(
                    f"https://api.github.com/repos/{repo}/releases/tags/test-previews",
                    headers=headers,
                    timeout=20,
                )
                if r_retry.ok:
                    rel_id = r_retry.json().get("id")
        if not rel_id:
            return {}

        ts = int(datetime.now(IST).timestamp())
        safe_stem = re.sub(r"[^a-zA-Z0-9._-]+", "-", slug or mp4_path.stem).strip("-")[:48] or "preview"
        mp4_name = f"{safe_stem}-{ts}.mp4"
        out: dict[str, Any] = {}

        with mp4_path.open("rb") as fh:
            up_v = requests.post(
                f"https://uploads.github.com/repos/{repo}/releases/{rel_id}/assets?name={mp4_name}",
                headers={**headers, "Content-Type": "video/mp4"},
                data=fh,
                timeout=180,
            )
        if up_v.ok:
            vj = up_v.json()
            out["preview_video_url"] = str(vj.get("browser_download_url") or "")
            out["gh_video_asset_id"] = str(vj.get("id") or "")
            print(f"GITHUB_PREVIEW_VIDEO_OK: {out['preview_video_url']}")

        if thumb_path and thumb_path.exists():
            th_name = f"{safe_stem}-{ts}-thumb.jpg"
            with thumb_path.open("rb") as th:
                up_t = requests.post(
                    f"https://uploads.github.com/repos/{repo}/releases/{rel_id}/assets?name={th_name}",
                    headers={**headers, "Content-Type": "image/jpeg"},
                    data=th,
                    timeout=60,
                )
            if up_t.ok:
                tj = up_t.json()
                out["preview_thumb_url"] = str(tj.get("browser_download_url") or "")
                out["gh_thumb_asset_id"] = str(tj.get("id") or "")
                print(f"GITHUB_PREVIEW_THUMB_OK: {out['preview_thumb_url']}")
        return out
    except Exception as exc:
        print(f"GITHUB_PREVIEW_UPLOAD_WARN: {exc}")
        return {}


def send_telegram_video(
    video_path: Path,
    *,
    caption: str = "",
    thumb_path: Path | None = None,
    title: str = "",
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Send rendered MP4 directly to Telegram, mirror preview assets to GitHub Release, and persist metadata."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    raw_chats = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    if not video_path.exists():
        print("TELEGRAM_VIDEO_SKIPPED: video file missing.")
        return {"sent": False, "skipped": True, "providers": []}

    upload_path = video_path
    temp_preview: Path | None = None
    # Keep <= 8.5 MB with full 160kbps 48kHz HD stereo voice so previews never sound tinny or phone-like
    max_bytes = int(8.5 * 1024 * 1024)
    if video_path.stat().st_size > max_bytes:
        temp_preview = video_path.with_name(f"{video_path.stem}_tg_preview.mp4")
        try:
            subprocess.run(
                [
                    "ffmpeg",
                    "-y",
                    "-i",
                    str(video_path),
                    "-vf",
                    "scale='min(540,iw)':-2",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "29",
                    "-maxrate",
                    "280k",
                    "-bufsize",
                    "560k",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "160k",
                    "-ar",
                    "48000",
                    "-ac",
                    "2",
                    "-movflags",
                    "+faststart",
                    str(temp_preview),
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                timeout=180,
            )
            if temp_preview.exists() and 0 < temp_preview.stat().st_size <= int(48 * 1024 * 1024):
                upload_path = temp_preview
        except Exception as exc:
            print(f"TELEGRAM_VIDEO_COMPRESS_WARN: {exc}")

    slug_hint = str((metadata or {}).get("slug") or video_path.stem)
    gh_preview = _upload_preview_assets_to_github(upload_path, thumb_path, slug_hint)

    chat_ids = [c.strip() for c in raw_chats.split(",") if c.strip()] if (token and raw_chats) else []
    results: list[dict[str, Any]] = []
    cap_parts: list[str] = []
    if caption:
        cap_parts.append(caption.strip())
    elif title:
        cap_parts.append(f"*{title}*")
    if isinstance(metadata, dict):
        tsum = str(metadata.get("topic_summary") or "").strip()
        if tsum and tsum not in (caption or ""):
            cap_parts.append(f"Summary: {tsum}")
        ht_list = [str(x).strip() for x in (metadata.get("hashtags") or []) if str(x).strip()][:5]
        if ht_list:
            cap_parts.append(" ".join(ht_list))
    cap_html = _markdown_to_telegram_html("\n".join(cap_parts))[:1000] if cap_parts else ""
    captured_file_id = ""
    captured_message_id = ""
    captured_thumb_id = ""
    captured_thumb_msg_ids: list[str] = []
    compact_thumb_data_url = _build_compact_thumb_data_url(thumb_path)
    try:
        for chat_id in chat_ids:
            try:
                sent_ok = False
                last_status = 0
                file_id = ""
                msg_id = ""
                thumb_id = ""
                with upload_path.open("rb") as vf:
                    files: dict[str, Any] = {"video": (video_path.name, vf, "video/mp4")}
                    thumb_fh = thumb_path.open("rb") if (thumb_path and thumb_path.exists()) else None
                    try:
                        if thumb_fh is not None:
                            files["thumbnail"] = (thumb_path.name, thumb_fh, "image/jpeg")
                        resp = requests.post(
                            f"https://api.telegram.org/bot{token}/sendVideo",
                            data={
                                "chat_id": chat_id,
                                "caption": cap_html,
                                "parse_mode": "HTML",
                                "supports_streaming": "true",
                            },
                            files=files,
                            timeout=180,
                        )
                        last_status = resp.status_code
                        sent_ok = resp.ok
                        if resp.ok:
                            r_res = (resp.json().get("result") or {})
                            vid_obj = r_res.get("video") or r_res.get("document") or {}
                            file_id = str(vid_obj.get("file_id") or "")
                            msg_id = str(r_res.get("message_id") or "")
                            t_obj = vid_obj.get("thumbnail") or vid_obj.get("thumb") or {}
                            thumb_id = str(t_obj.get("file_id") or "")
                    finally:
                        if thumb_fh is not None:
                            thumb_fh.close()
                if not sent_ok:
                    with upload_path.open("rb") as df:
                        resp_doc = requests.post(
                            f"https://api.telegram.org/bot{token}/sendDocument",
                            data={"chat_id": chat_id, "caption": (caption or "")[:1000]},
                            files={"document": (video_path.name, df, "video/mp4")},
                            timeout=180,
                        )
                        last_status = resp_doc.status_code
                        sent_ok = resp_doc.ok
                        if resp_doc.ok:
                            r_res = (resp_doc.json().get("result") or {})
                            doc_obj = r_res.get("document") or {}
                            file_id = str(doc_obj.get("file_id") or "")
                            msg_id = str(r_res.get("message_id") or "")
                            thumb_id = str(((doc_obj.get("thumbnail") or {}).get("file_id")) or "")
                if not thumb_id and thumb_path and thumb_path.exists():
                    try:
                        with thumb_path.open("rb") as pf:
                            resp_ph = requests.post(
                                f"https://api.telegram.org/bot{token}/sendPhoto",
                                data={
                                    "chat_id": chat_id,
                                    "caption": f"Thumbnail Preview: {(title or video_path.name)[:180]}",
                                    "disable_notification": "true",
                                },
                                files={"photo": (thumb_path.name, pf, "image/jpeg")},
                                timeout=60,
                            )
                            if resp_ph.ok:
                                ph_res = resp_ph.json().get("result") or {}
                                ph_mid = str(ph_res.get("message_id") or "")
                                if ph_mid:
                                    captured_thumb_msg_ids.append(ph_mid)
                                photos = ph_res.get("photo") or []
                                if photos:
                                    thumb_id = str((photos[-1] or {}).get("file_id") or "")
                    except Exception:
                        pass
                if file_id and not captured_file_id:
                    captured_file_id = file_id
                    captured_message_id = msg_id
                    captured_thumb_id = thumb_id
                elif thumb_id and not captured_thumb_id:
                    captured_thumb_id = thumb_id
                results.append({"provider": "telegram_video", "ok": sent_ok, "status": last_status, "chat_id": chat_id, "file_id": file_id})
                print(f"TELEGRAM_VIDEO_{'OK' if sent_ok else 'WARN'}: status={last_status}")
            except Exception as exc:
                results.append({"provider": "telegram_video", "ok": False, "error": str(exc), "chat_id": chat_id})
                print(f"TELEGRAM_VIDEO_WARN: {exc}")
    finally:
        if temp_preview and temp_preview.exists():
            temp_preview.unlink(missing_ok=True)

    if (captured_file_id or gh_preview.get("preview_video_url")) and os.environ.get("SKIP_FEED_WRITE") != "1":
        meta: dict[str, Any] = dict(metadata) if isinstance(metadata, dict) else {}
        if captured_file_id:
            meta["tg_file_id"] = captured_file_id
        meta["filename"] = video_path.name
        meta["title"] = title or str(meta.get("title") or video_path.name)
        if captured_message_id:
            meta["tg_message_id"] = captured_message_id
        if captured_thumb_msg_ids:
            meta["tg_thumb_message_ids"] = captured_thumb_msg_ids
        if captured_thumb_id:
            meta["tg_thumb_file_id"] = captured_thumb_id
        gh_rid = os.environ.get("GITHUB_RUN_ID", "").strip()
        gh_rnum = os.environ.get("GITHUB_RUN_NUMBER", "").strip()
        if gh_rid:
            meta["gh_run_id"] = gh_rid
        if gh_rnum:
            meta["gh_run_number"] = gh_rnum
        if compact_thumb_data_url:
            meta["thumb_data_url"] = compact_thumb_data_url
        if gh_preview.get("preview_video_url"):
            meta["preview_video_url"] = gh_preview["preview_video_url"]
        if gh_preview.get("preview_thumb_url"):
            meta["preview_thumb_url"] = gh_preview["preview_thumb_url"]
        if gh_preview.get("gh_video_asset_id"):
            meta["gh_video_asset_id"] = gh_preview["gh_video_asset_id"]
        if gh_preview.get("gh_thumb_asset_id"):
            meta["gh_thumb_asset_id"] = gh_preview["gh_thumb_asset_id"]
        _record_notification_feed(
            caption or f"परीक्षण वीडियो तैयार होकर Telegram व वेबसाइट पर उपलब्ध है: {meta['title']}",
            event="test_video_ready",
            metadata=meta,
        )

    return {
        "sent": any(r.get("ok") for r in results) or bool(gh_preview.get("preview_video_url")),
        "skipped": False,
        "file_id": captured_file_id,
        "thumb_file_id": captured_thumb_id,
        "preview_video_url": gh_preview.get("preview_video_url", ""),
        "preview_thumb_url": gh_preview.get("preview_thumb_url", ""),
        "providers": results,
    }


def _compose_ai_telegram_message(
    fallback_message: str,
    *,
    event: str = "pipeline",
    metadata: dict[str, Any] | None = None,
) -> tuple[bool, str]:
    """Ask Cloudflare Gemma 4 to turn raw update facts into a friendly, jargon-free Telegram message.

    Returns (should_send, final_message). Never blocks delivery if the AI endpoint is unreachable.
    """
    if os.environ.get("SKIP_AI_REWRITE") == "1":
        return True, fallback_message
    tg_tok = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    gh_pat = os.environ.get("GH_PAT", "").strip()
    secret = tg_tok or gh_pat
    if not secret:
        return True, fallback_message
    try:
        import hashlib
        from .config import CLOUDFLARE_WORKER_URL

        pipe_auth = hashlib.sha256(f"sot-ai-img:{secret}".encode("utf-8")).hexdigest()
        meta = dict(metadata) if isinstance(metadata, dict) else {}
        lang = str(meta.get("notify_lang") or os.environ.get("NOTIFY_LANG") or "hi").strip().lower()
        should_decide = event == "episode_started"
        resp = requests.post(
            f"{CLOUDFLARE_WORKER_URL}/ai_telegram_compose",
            headers={"Content-Type": "application/json", "X-Pipeline-Auth": pipe_auth},
            json={
                "action": "ai_telegram_compose",
                "event_type": event,
                "lang": lang,
                "should_decide": should_decide,
                "facts": {
                    "summary_text": fallback_message[:1800],
                    "metadata": {k: v for k, v in meta.items() if k in ("title", "video_type", "dry_run", "status", "slug")},
                },
                "fallback_message": fallback_message,
            },
            timeout=25,
        )
        if resp.ok:
            data = resp.json()
            if data.get("ok"):
                if not data.get("send", True):
                    print(f"TELEGRAM_AI_SKIP [{event}]: {data.get('reason', 'ai_decided_skip')}")
                    return False, ""
                ai_msg = str(data.get("message") or "").strip()
                if ai_msg:
                    return True, ai_msg
    except Exception as exc:
        print(f"TELEGRAM_AI_COMPOSE_WARN [{event}]: {exc}")
    return True, fallback_message


def send_notifications(
    message: str,
    *,
    subject: str = "",
    event: str = "pipeline",
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Dispatch AI-composed friendly notifications via Telegram Bot and sync to the web feed."""
    del subject  # Email & WhatsApp intentionally unused; Telegram is the sole channel
    should_send, final_message = _compose_ai_telegram_message(message, event=event, metadata=metadata)
    if not should_send or not final_message.strip():
        return {"sent": False, "skipped_by_ai": True, "telegram": {"sent": False, "skipped": True, "providers": []}}
    tg_res = send_telegram_notification(final_message, event=event, metadata=metadata)
    if os.environ.get("SKIP_FEED_WRITE") != "1":
        enriched_meta: dict[str, Any] = dict(metadata) if isinstance(metadata, dict) else {}
        gh_rid = os.environ.get("GITHUB_RUN_ID", "").strip()
        gh_rnum = os.environ.get("GITHUB_RUN_NUMBER", "").strip()
        if gh_rid and "gh_run_id" not in enriched_meta:
            enriched_meta["gh_run_id"] = gh_rid
        if gh_rnum and "gh_run_number" not in enriched_meta:
            enriched_meta["gh_run_number"] = gh_rnum
        if tg_res.get("message_ids"):
            enriched_meta["tg_message_ids"] = list(tg_res["message_ids"])
            enriched_meta.setdefault("tg_message_id", str(tg_res["message_ids"][0]))
        _record_notification_feed(final_message, event=event, metadata=enriched_meta)
    return {
        "sent": bool(tg_res.get("sent")),
        "telegram": tg_res,
    }
