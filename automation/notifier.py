"""Cloud notification dispatcher supporting Telegram Bot alerts and optional WhatsApp webhooks."""

from __future__ import annotations

import html as html_lib
import os
import re
from datetime import date, datetime, timedelta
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
        return "लॉन्ग वीडियो (विस्तृत डॉक्यूमेंट्री)"
    return "शॉर्ट वीडियो (लघु)"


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
    """Format the daily morning schedule report in deep, formal, emoji-free pure Hindi."""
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


def format_episode_started_message(info: dict[str, Any]) -> str:
    """Format a deep, emoji-free pure Hindi notification when episode creation starts."""
    kind_hi = _fmt_kind_hi(info.get("video_type"))
    title = str(info.get("title") or "नया विषय")
    publish_hi = _fmt_hindi_time(info.get("publish_at"))
    summary = str(info.get("topic_summary") or "").strip()

    lines = [
        "*Steps of Tomorrow — नए वीडियो के निर्माण की शुरुआत*",
        "",
        "प्रणाली ने आज के लिए एक उपयुक्त, रोचक एवं तथ्यपरक विषय का चयन पूर्ण कर लिया है और अब वीडियो बनाने की प्रक्रिया आरंभ हो चुकी है।",
        "",
        "*चयनित वीडियो का प्रारंभिक विवरण:*",
        f"- वीडियो का प्रकार: {kind_hi}",
        f"- निर्धारित शीर्षक: {title}",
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
) -> str:
    """Format the 9-10 PM IST full-day progress summary in deep, emoji-free pure Hindi."""
    day_date = _coerce_ist_date(today_ist)
    tomorrow = day_date + timedelta(days=1)
    today_str = str(day_date)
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
    return "\n".join(lines)


def format_production_whatsapp_message(info: dict[str, Any]) -> str:
    """Format a deep, emoji-free pure Hindi notification when episode creation finishes."""
    status = str(info.get("status") or "scheduled")
    kind_hi = _fmt_kind_hi(info.get("video_type"))
    title = str(info.get("title") or "नया वीडियो")
    pub_hi = _fmt_hindi_time(info.get("publish_at"))
    url = str(info.get("url") or "")
    dur_hi = _fmt_dur_hi(info.get("duration_sec"))

    header = "*Steps of Tomorrow — नया वीडियो पूर्णतः तैयार एवं निर्धारित हो गया*"
    intro = "आपका नया वीडियो सफलतापूर्वक निर्मित हो चुका है और प्रसारण के लिए सभी तकनीकी एवं गुणवत्ता मानकों पर खरा उतरा है।"
    if status == "upload_limit_exceeded":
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
    if pub_hi and status != "dry_run":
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


def format_failure_whatsapp_message(diagnosis: str, run_url: str = "") -> str:
    """Format a deep, emoji-free pure Hindi failure alert when retry could not recover."""
    lines = [
        "*Steps of Tomorrow — महत्वपूर्ण सूचना (निर्माण कार्य में व्यवधान)*",
        "",
        "आज के स्वचालित वीडियो निर्माण कार्य के दौरान एक तकनीकी समस्या उत्पन्न हो गई है। प्रणाली ने स्वतः सुधार करके पुनः प्रयास किया, किंतु समस्या बनी रहने के कारण इस कार्य को रोकना पड़ा।",
        "",
        "*समस्या का विवरण:*",
        diagnosis[:350],
    ]
    if run_url:
        lines.extend(["", f"*संपूर्ण विवरण देखने का लिंक:* {run_url}"])
    return "\n".join(lines)


def _format_whatsapp_template_param(message: str, max_len: int = 950) -> str:
    """Compact multiline Hindi alerts into a single Meta-compliant template parameter."""
    safe_max = max(20, max_len)
    lines = [
        re.sub(r"[ \t]+", " ", ln).strip()
        for ln in str(message).replace("\r\n", "\n").replace("\r", "\n").split("\n")
    ]
    joined = " | ".join(ln for ln in lines if ln)
    joined = re.sub(r" {2,}", " ", joined).strip()
    if not joined:
        return "Steps of Tomorrow सूचना"
    if len(joined) <= safe_max:
        return joined
    cut = joined[: safe_max - 3].rsplit(" ", 1)[0].rstrip(" |*")
    if not cut:
        cut = joined[: safe_max - 3]
    compact = f"{cut}..."
    if compact.count("*") % 2 == 1:
        last_star = compact.rfind("*")
        compact = compact[:last_star] + compact[last_star + 1 :]
    return compact


def _build_meta_whatsapp_attempts(
    to_phone: str,
    message: str,
    *,
    template_name: str = "steps_tomorrow_update_hi",
    template_lang: str = "hi",
) -> list[tuple[str, dict[str, Any]]]:
    """Build ordered Meta Cloud API payloads (custom Hindi template -> full text -> hello_world)."""
    attempts: list[tuple[str, dict[str, Any]]] = []
    clean_tpl = template_name.strip()
    clean_lang = template_lang.strip() or "hi"
    hello_world_attempt: tuple[str, dict[str, Any]] = (
        "template:hello_world",
        {
            "messaging_product": "whatsapp",
            "to": to_phone,
            "type": "template",
            "template": {"name": "hello_world", "language": {"code": "en_US"}},
        },
    )
    if clean_tpl == "hello_world":
        return [hello_world_attempt]
    if clean_tpl:
        attempts.append(
            (
                f"template:{clean_tpl}",
                {
                    "messaging_product": "whatsapp",
                    "to": to_phone,
                    "type": "template",
                    "template": {
                        "name": clean_tpl,
                        "language": {"code": clean_lang},
                        "components": [
                            {
                                "type": "body",
                                "parameters": [
                                    {"type": "text", "text": _format_whatsapp_template_param(message)}
                                ],
                            }
                        ],
                    },
                },
            )
        )
    attempts.append(
        (
            "text",
            {
                "messaging_product": "whatsapp",
                "to": to_phone,
                "type": "text",
                "text": {"preview_url": False, "body": message[:4000]},
            },
        )
    )
    attempts.append(hello_world_attempt)
    return attempts


def _send_meta_cloud_whatsapp(
    token: str,
    phone_id: str,
    to_phone: str,
    message: str,
) -> dict[str, Any]:
    """Send WhatsApp alert via Meta Cloud API with automatic template/text fallback."""
    tpl_name = os.environ.get("WHATSAPP_CLOUD_TEMPLATE", "steps_tomorrow_update_hi")
    tpl_lang = os.environ.get("WHATSAPP_CLOUD_TEMPLATE_LANG", "hi")
    url = f"https://graph.facebook.com/v21.0/{phone_id}/messages"
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    attempts = _build_meta_whatsapp_attempts(
        to_phone,
        message,
        template_name=tpl_name,
        template_lang=tpl_lang,
    )
    last_status = 0
    last_error = ""
    for mode, payload in attempts:
        try:
            resp = requests.post(url, headers=headers, json=payload, timeout=20)
            last_status = resp.status_code
            if resp.ok:
                msg_id = ""
                try:
                    msg_id = str(resp.json().get("messages", [{}])[0].get("id", ""))
                except (ValueError, IndexError, AttributeError):
                    msg_id = ""
                print(f"WHATSAPP_NOTIFY_OK [meta_cloud]: status={resp.status_code} mode={mode} id={msg_id}")
                return {"provider": "meta_cloud", "ok": True, "status": resp.status_code, "mode": mode, "id": msg_id}
            try:
                err_obj = resp.json().get("error", {})
                err_code = err_obj.get("code", "")
                err_msg = str(err_obj.get("message", ""))[:140]
                last_error = f"code={err_code} {err_msg}".strip()
            except ValueError:
                last_error = resp.text[:140]
            print(f"WHATSAPP_NOTIFY_FALLBACK [meta_cloud]: mode={mode} status={resp.status_code} ({last_error})")
        except Exception as exc:
            print(f"WHATSAPP_NOTIFY_WARN [meta_cloud]: mode={mode} error={exc}")
            return {"provider": "meta_cloud", "ok": False, "error": str(exc), "mode": mode}

    print(f"WHATSAPP_NOTIFY_WARN [meta_cloud]: status={last_status} error={last_error}")
    return {"provider": "meta_cloud", "ok": False, "status": last_status, "error": last_error}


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
        results.append(_send_meta_cloud_whatsapp(meta_token, meta_phone_id, meta_to, message))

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
    """Dispatch notifications via Telegram (and optional WhatsApp webhooks if configured)."""
    del subject  # Email notifications intentionally removed per user preference
    tg_res = send_telegram_notification(message, event=event, metadata=metadata)
    wa_res = send_whatsapp_notification(message, event=event, metadata=metadata)
    return {
        "sent": bool(tg_res.get("sent") or wa_res.get("sent")),
        "telegram": tg_res,
        "whatsapp": wa_res,
    }
