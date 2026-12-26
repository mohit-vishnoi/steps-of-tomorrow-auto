"""Export non-secret channel, schedule, analytics, and webhook telemetry snapshot to JSON."""

from __future__ import annotations

import json
import os
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import requests

from .config import CLOUDFLARE_WORKER_URL, IST, ROOT_DIR
from .youtube_analytics import fetch_channel_analytics_bundle, query_analytics_report
from .youtube_client import YouTubeClient, YouTubeCredentials

STUDIO_SNAPSHOT_FILE = ROOT_DIR / "automation" / "studio_snapshot.json"
DEFAULT_WEB_APP_URL = CLOUDFLARE_WORKER_URL
DEFAULT_TELEGRAM_WEBHOOK_URL = f"{CLOUDFLARE_WORKER_URL}/telegram"


def _fmt_ist(dt: datetime | None) -> str:
    if dt is None:
        return ""
    return dt.astimezone(IST).strftime("%Y-%m-%d %H:%M IST")


def _build_webhook_health() -> dict[str, Any]:
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not token:
        return {"ok": False, "error": "TELEGRAM_BOT_TOKEN missing"}
    me_obj: dict[str, Any] = {}
    wh_obj: dict[str, Any] = {}
    try:
        r_me = requests.get(f"https://api.telegram.org/bot{token}/getMe", timeout=15)
        if r_me.ok:
            me_obj = (r_me.json().get("result") or {}) if isinstance(r_me.json(), dict) else {}
    except Exception:
        pass
    try:
        r_wh = requests.get(f"https://api.telegram.org/bot{token}/getWebhookInfo", timeout=15)
        if r_wh.ok:
            wh_obj = (r_wh.json().get("result") or {}) if isinstance(r_wh.json(), dict) else {}
        else:
            return {"ok": False, "error": f"Telegram getWebhookInfo HTTP {r_wh.status_code}"}
    except Exception as exc:
        return {"ok": False, "error": f"Telegram webhook check error: {exc}"}

    wh_url = str(wh_obj.get("url") or "")
    last_err_ts = int(wh_obj.get("last_error_date") or 0)
    last_err_ist = (
        _fmt_ist(datetime.fromtimestamp(last_err_ts, tz=IST)) if last_err_ts > 0 else ""
    )
    uname = str(me_obj.get("username") or "").strip()
    is_cf = wh_url.startswith(CLOUDFLARE_WORKER_URL) or wh_url.endswith("/telegram")
    return {
        "ok": True,
        "bot_username": f"@{uname}" if uname else "@Stepsoftomorrowbot",
        "url_tail": wh_url[-36:],
        "is_cloudflare": is_cf,
        "is_exec": is_cf,
        "pending_update_count": int(wh_obj.get("pending_update_count") or 0),
        "last_error_date_ist": last_err_ist,
        "last_error_message": str(wh_obj.get("last_error_message") or ""),
    }


def _build_safe_config_status() -> dict[str, bool]:
    """Boolean-only configuration status (zero secrets ever written)."""
    has_gh_auth = bool(
        os.environ.get("GH_PAT", "").strip() or os.environ.get("GITHUB_TOKEN", "").strip()
    )
    return {
        "GEMINI_API_KEY": bool(os.environ.get("GEMINI_API_KEY", "").strip()),
        "GEMINI_API_KEY_BACKUP": bool(
            os.environ.get("GEMINI_API_KEY_BACKUP", "").strip()
            or os.environ.get("BACKUP_GEMINI_API_KEY", "").strip()
        ),
        "LLAMA_API_KEY": bool(os.environ.get("LLAMA_API_KEY", "").strip()),
        "YT_CLIENT_ID": bool(os.environ.get("YT_CLIENT_ID", "").strip()),
        "YT_CLIENT_SECRET": bool(os.environ.get("YT_CLIENT_SECRET", "").strip()),
        "YT_REFRESH_TOKEN": bool(os.environ.get("YT_REFRESH_TOKEN", "").strip()),
        "TELEGRAM_BOT_TOKEN": bool(os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()),
        "ALLOWED_CHAT_ID": bool(os.environ.get("TELEGRAM_CHAT_ID", "").strip()),
        "GH_PAT": has_gh_auth,
        "GITHUB_REPO": True,
    }


def build_studio_snapshot(max_videos: int = 40) -> dict[str, Any]:
    """Collect fresh YouTube, Analytics, Schedule, and Webhook status into a single JSON snapshot."""
    now_ist = datetime.now(IST)
    today_str = now_ist.date().isoformat()
    day_name = now_ist.strftime("%A")
    is_sunday = day_name == "Sunday"

    yt = YouTubeClient(YouTubeCredentials.from_env())
    channel_ov = yt.get_channel_overview()
    recent_raw = yt.list_recent_videos(max_results=max_videos)

    today_videos: list[dict[str, Any]] = []
    upcoming: list[dict[str, Any]] = []
    scheduled_dates: set[str] = set()
    videos_out: list[dict[str, Any]] = []

    for idx, v in enumerate(recent_raw):
        vid = str(v.get("id") or "").strip()
        snippet = v.get("snippet") or {}
        stats = v.get("statistics") or {}
        status = v.get("status") or {}
        thumbs = snippet.get("thumbnails") or {}
        th_obj = thumbs.get("medium") or thumbs.get("high") or thumbs.get("default") or {}
        fmt = YouTubeClient._classify_video_format(v)
        dur_sec = int(round(YouTubeClient._parse_iso_duration_sec((v.get("contentDetails") or {}).get("duration"))))

        pub_at_dt = YouTubeClient._parse_iso_ist(status.get("publishAt"))
        published_dt = YouTubeClient._parse_iso_ist(snippet.get("publishedAt"))
        sched_ist = _fmt_ist(pub_at_dt)
        pub_ist = _fmt_ist(published_dt)

        if pub_at_dt is not None:
            s_key = pub_at_dt.date().isoformat()
            scheduled_dates.add(s_key)
            entry = {
                "video_id": vid,
                "url": f"https://youtu.be/{vid}",
                "title": str(snippet.get("title") or ""),
                "format": fmt,
                "mode": "scheduled",
                "publish_ist": sched_ist,
            }
            if s_key == today_str:
                today_videos.append(entry)
            if s_key >= today_str:
                upcoming.append(entry)
        elif status.get("privacyStatus") == "public" and published_dt is not None and published_dt.date().isoformat() == today_str:
            today_videos.append(
                {
                    "video_id": vid,
                    "url": f"https://youtu.be/{vid}",
                    "title": str(snippet.get("title") or ""),
                    "format": fmt,
                    "mode": "published_today",
                    "publish_ist": pub_ist,
                }
            )

        comments: list[dict[str, Any]] = []
        if idx < 12 and vid:
            try:
                raw_cmts = yt.get_video_comments(vid, max_results=6)
                for c in raw_cmts:
                    c_dt = YouTubeClient._parse_iso_ist(c.get("published_at"))
                    comments.append(
                        {
                            "author": str(c.get("author") or ""),
                            "text": str(c.get("text") or "")[:320],
                            "likes": int(c.get("likes") or 0),
                            "published_ist": _fmt_ist(c_dt),
                        }
                    )
            except Exception:
                pass

        videos_out.append(
            {
                "video_id": vid,
                "url": f"https://youtu.be/{vid}",
                "thumbnail_url": str(th_obj.get("url") or f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg"),
                "title": str(snippet.get("title") or ""),
                "format": fmt,
                "duration_sec": dur_sec,
                "privacy": str(status.get("privacyStatus") or ""),
                "scheduled_publish_ist": sched_ist,
                "published_ist": pub_ist,
                "views": int(stats.get("viewCount") or 0),
                "likes": int(stats.get("likeCount") or 0),
                "comments": int(stats.get("commentCount") or 0),
                "description": str(snippet.get("description") or "")[:1000],
                "tags": list((snippet.get("tags") or [])[:14]),
                "top_comments": comments,
            }
        )

    has_short_today = any(x.get("format") == "short" for x in today_videos)
    has_long_today = any(x.get("format") == "long" for x in today_videos)
    needed: list[str] = []
    if not has_short_today:
        needed.append("short")
    if is_sunday and not has_long_today:
        needed.append("long")

    upcoming.sort(key=lambda x: str(x.get("publish_ist") or ""))
    sorted_sched_dates = sorted(scheduled_dates)

    schedule_decision = {
        "today_ist": today_str,
        "weekday": day_name,
        "is_sunday": is_sunday,
        "today_covered_completely": len(needed) == 0,
        "will_produce_today": len(needed) > 0,
        "formats_needed_today": needed,
        "today_videos": today_videos,
        "scheduled_until": sorted_sched_dates[-1] if sorted_sched_dates else None,
        "upcoming_scheduled_videos": upcoming[:15],
    }

    # Pre-compute 7d, 28d, 90d analytics breakdowns for instant chart/filter switching in Studio UI
    an_28 = fetch_channel_analytics_bundle(yt, days=28, today_ist=now_ist.date())
    breakdowns: dict[str, Any] = {}
    end_str = now_ist.date().isoformat()
    for span in (7, 28, 90):
        b = an_28 if span == 28 else fetch_channel_analytics_bundle(yt, days=span, today_ist=now_ist.date())
        start_span = (now_ist.date() - timedelta(days=span)).isoformat()
        subs_res = query_analytics_report(
            yt,
            start_date=start_span,
            end_date=end_str,
            metrics="views,estimatedMinutesWatched",
            dimensions="subscribedStatus",
            sort="-views",
            max_results=5,
        )
        breakdowns[str(span)] = {
            "ok": True,
            "period_days": span,
            "analytics": b,
            "traffic_sources": b.get("traffic_sources") or [],
            "audience_split": subs_res.get("rows") or [] if subs_res.get("available") else [],
        }

    return {
        "ok": True,
        "snapshot_source": "github_actions_sync",
        "synced_at_ist": now_ist.strftime("%d %b %Y, %H:%M:%S IST"),
        "synced_epoch_ms": int(now_ist.timestamp() * 1000),
        "channel": {
            "id": channel_ov.get("channel_id", ""),
            "title": channel_ov.get("title", "Steps of Tomorrow"),
            "custom_url": channel_ov.get("custom_url", ""),
            "subscribers": int(channel_ov.get("subscribers") or 0),
            "total_views": int(channel_ov.get("total_views") or 0),
            "video_count": int(channel_ov.get("video_count") or 0),
        },
        "schedule_decision": schedule_decision,
        "analytics": an_28,
        "analytics_breakdowns": breakdowns,
        "videos": videos_out,
        "webhook_info": _build_webhook_health(),
        "config_status": _build_safe_config_status(),
    }


def write_studio_snapshot(out_path: Path = STUDIO_SNAPSHOT_FILE) -> Path:
    snap = build_studio_snapshot()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(snap, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(
        f"STUDIO_SNAPSHOT_OK: videos={len(snap['videos'])} | subs={snap['channel']['subscribers']} | "
        f"analytics_ok={snap['analytics'].get('available')} | webhook_exec={snap['webhook_info'].get('is_exec')}"
    )
    return out_path


if __name__ == "__main__":
    write_studio_snapshot()
