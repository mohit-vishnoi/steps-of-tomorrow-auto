"""Two-way Gemini research, analytics, and full workflow-control assistant for Steps of Tomorrow."""

from __future__ import annotations

import argparse
import json
import os
import re
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import requests
from google import genai

from .config import IST, NOTIFY_FEED_FILE, NOTIFY_STATE_FILE, ROOT_DIR, STATE_FILE, TEXT_MODELS
from .gemini_keyring import (
    call_llama_chat_completion,
    configure_keyring,
    gemini_tools_to_openai,
)
from .notifier import _markdown_to_telegram_html
from .youtube_analytics import fetch_channel_analytics_bundle, query_analytics_report
from .youtube_client import YouTubeClient, YouTubeCredentials

GITHUB_REPO_DEFAULT = "mohit-vishnoi/steps-of-tomorrow-auto"
WORKFLOW_FILENAME = "auto-video.yml"

ALLOWED_WORKFLOW_FILES: tuple[str, ...] = (
    ".github/workflows/auto-video.yml",
    "automation/config.py",
    "automation/run_pipeline.py",
    "automation/notifier.py",
    "automation/youtube_client.py",
    "automation/youtube_analytics.py",
    "automation/gemini_pipeline.py",
    "automation/gemini_keyring.py",
    "automation/media_builder.py",
    "automation/self_heal.py",
    "automation/telegram_assistant.py",
    "GITHUB_AUTOMATION_SETUP.md",
)

ASSISTANT_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "name": "get_channel_and_schedule_status",
        "description": (
            "Inspect live YouTube channel totals, today's IST schedule coverage, Sunday dual vs weekday Short "
            "production decision (whether a new video will be made today or skipped), upcoming scheduled videos, "
            "and auto-detected viral publish time."
        ),
        "parameters": {"type": "object", "properties": {}, "required": []},
    },
    {
        "type": "function",
        "name": "get_youtube_analytics_report",
        "description": (
            "Fetch YouTube Analytics API v2 channel & video metrics (views, watch time minutes, average view "
            "duration, retention percentage, subscribers gained/lost, likes, comments, shares, daily trend, "
            "or traffic sources)."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "days": {"type": "integer", "description": "Number of past days to analyze (default 28, max 365)."},
                "dimensions": {
                    "type": "string",
                    "description": "Optional Analytics dimension: '', 'day', 'video', 'insightTrafficSourceType', or 'subscribedStatus'.",
                },
                "filters": {"type": "string", "description": "Optional filter string, e.g. 'video==VIDEO_ID'."},
                "max_results": {"type": "integer", "description": "Max rows for breakdown queries (default 15)."},
            },
            "required": [],
        },
    },
    {
        "type": "function",
        "name": "get_recent_videos_performance",
        "description": (
            "List recent public & scheduled YouTube videos with titles, URLs, format (short/long), "
            "publish/schedule IST time, views, likes, comments, engagement rate, and top winners summary."
        ),
        "parameters": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "description": "Recent videos count (default 20, max 45)."}},
            "required": [],
        },
    },
    {
        "type": "function",
        "name": "get_workflow_runs_and_state",
        "description": (
            "Inspect recent and currently running GitHub Actions workflow runs (including live step progress), "
            "daily morning/night notification state, and recent automated episode creation history."
        ),
        "parameters": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "description": "Recent runs/history count (default 10)."}},
            "required": [],
        },
    },
    {
        "type": "function",
        "name": "inspect_workflow_file",
        "description": (
            "Read one of the automation repository files (cron schedules, config constants, pipeline logic, "
            "script prompts, analytics, or self-heal logic) to answer workflow questions accurately."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "enum": list(ALLOWED_WORKFLOW_FILES),
                    "description": "Relative repository file path to inspect.",
                },
                "start_line": {"type": "integer", "description": "1-based start line (default 1)."},
                "end_line": {"type": "integer", "description": "1-based inclusive end line (default 220)."},
            },
            "required": ["path"],
        },
    },
    {
        "type": "function",
        "name": "get_video_comments_and_details",
        "description": "Fetch full metadata and top viewer comments for a specific YouTube video ID.",
        "parameters": {
            "type": "object",
            "properties": {"video_id": {"type": "string", "description": "11-character YouTube video ID."}},
            "required": ["video_id"],
        },
    },
    {
        "type": "function",
        "name": "trigger_video_workflow",
        "description": (
            "Start a GitHub Actions automation run immediately with full controls: create & send a test MP4 video "
            "to Telegram (dry_run=true, force_run=true, send_to_telegram=true), force-create a Short or Long video "
            "even if today is already covered (force_run=true), publish immediately (publish_now=true), publish at "
            "a custom IST timestamp (publish_at) or viral time (viral_time_ist), or run audit / night summary."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "video_type": {
                    "type": "string",
                    "enum": ["auto", "short", "long"],
                    "description": "Video format to create (default 'short' if test short requested, else 'auto').",
                },
                "topic": {"type": "string", "description": "Optional custom topic in Hindi or English (blank = AI picks trending)."},
                "target_duration_sec": {
                    "type": "string",
                    "description": "Optional video length or range in seconds/minutes, e.g. '45', '45-60', '300' (5 min Long), '300-480'. Blank = default length.",
                },
                "custom_prompt": {
                    "type": "string",
                    "description": "Optional extra creative prompt instructions for the AI script writer.",
                },
                "dont_upload": {
                    "type": "boolean",
                    "description": "Set true whenever user asks for a test/preview video or says DO NOT upload to YouTube.",
                },
                "force_run": {"type": "boolean", "description": "Force creation even if today already has a scheduled video."},
                "dry_run": {"type": "boolean", "description": "Create test video without uploading to YouTube."},
                "send_to_telegram": {"type": "boolean", "description": "Deliver rendered MP4 file directly in Telegram chat."},
                "publish_now": {"type": "boolean", "description": "Publish immediately as public on YouTube instead of scheduling."},
                "viral_time_ist": {"type": "string", "description": "Viral time IST like 'auto' or '18:30'."},
                "publish_at": {"type": "string", "description": "Exact schedule ISO-8601 IST e.g. '2026-12-25T19:30:00+05:30'."},
                "auto_bgm": {"type": "boolean", "description": "Force fresh royalty-free BGM download online."},
                "audit_only": {"type": "boolean", "description": "Run QA self-audit only without producing video."},
                "night_summary": {"type": "boolean", "description": "Send night daily progress summary immediately."},
                "notify_lang": {
                    "type": "string",
                    "enum": ["auto", "en", "hi"],
                    "description": "Language for automated workflow notifications ('en' when user writes English/requests English, 'hi' when user writes Hindi).",
                },
            },
            "required": [],
        },
    },
    {
        "type": "function",
        "name": "update_youtube_video_schedule",
        "description": (
            "Modify an existing YouTube video's schedule or privacy: publish a scheduled private video immediately "
            "(privacy_status='public', publish_at='now') or reschedule publish_at (ISO-8601 IST)."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "video_id": {"type": "string", "description": "YouTube video ID to update."},
                "privacy_status": {
                    "type": "string",
                    "enum": ["public", "private", "unlisted"],
                    "description": "Target privacy status.",
                },
                "publish_at": {
                    "type": "string",
                    "description": "Target IST ISO-8601 schedule time, or 'now' to publish immediately.",
                },
            },
            "required": ["video_id"],
        },
    },
    {
        "type": "function",
        "name": "cancel_workflow_run",
        "description": "Cancel an in-progress or queued GitHub Actions workflow run by run_id.",
        "parameters": {
            "type": "object",
            "properties": {"run_id": {"type": "integer", "description": "GitHub Actions workflow run ID to cancel."}},
            "required": ["run_id"],
        },
    },
    {
        "type": "function",
        "name": "delete_test_video",
        "description": "Permanently purge one or all generated test preview videos—including the video file, metadata, thumbnail, release assets, workflow artifacts, repository feed entries, and Telegram messages.",
        "parameters": {
            "type": "object",
            "properties": {
                "target": {
                    "type": "string",
                    "enum": ["latest", "all", "specific"],
                    "description": "Delete the latest test video, all test videos, or a specific one matching title/file_id.",
                },
                "title": {"type": "string", "description": "Optional partial title match when target is specific."},
                "file_id": {"type": "string", "description": "Optional Telegram file_id of the test video."},
            },
            "required": [],
        },
    },
]


def _read_json_safe(path: Path, default: Any) -> Any:
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return default
    return default


def _build_yt_client() -> YouTubeClient | None:
    required = ("YT_CLIENT_ID", "YT_CLIENT_SECRET", "YT_REFRESH_TOKEN")
    if not all(os.environ.get(k, "").strip() for k in required):
        return None
    return YouTubeClient(YouTubeCredentials.from_env())


def _github_headers() -> dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "StepsOfTomorrowBot",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    gh_tok = (
        os.environ.get("GH_PAT", "").strip()
        or os.environ.get("GH_TOKEN", "").strip()
        or os.environ.get("GITHUB_TOKEN", "").strip()
    )
    if gh_tok:
        headers["Authorization"] = f"Bearer {gh_tok}"
    return headers


def _build_workflow_dispatch_inputs(params: dict[str, Any]) -> dict[str, str]:
    """Normalize tool parameters into strict GitHub Actions workflow_dispatch string inputs."""
    vtype = str(params.get("video_type") or "auto").strip().lower()
    if vtype not in ("auto", "short", "long"):
        vtype = "auto"

    def _bstr(key: str, default: bool = False) -> str:
        val = params.get(key, default)
        if isinstance(val, str):
            return "true" if val.strip().lower() in ("true", "1", "yes") else "false"
        return "true" if bool(val) else "false"

    dry_flag = _bstr("dry_run", False)
    send_tg = _bstr("send_to_telegram", dry_flag == "true")
    force_flag = _bstr("force_run", dry_flag == "true")

    n_lang = str(params.get("notify_lang") or "auto").strip().lower()
    if n_lang not in ("auto", "en", "hi"):
        n_lang = "auto"

    # Protect testing/preview requests from accidental YouTube upload
    prompt_blob = " ".join([
        str(params.get("topic") or ""),
        str(params.get("custom_prompt") or ""),
    ]).lower()
    explicit_test = bool(re.search(r"\b(test|testing|preview|dry\s*run|sample)\b|टेस्ट|परीक्षण|प्रीव्यू", prompt_blob))
    dont_upload = _bstr("dont_upload", False) == "true" or explicit_test
    is_dry = dry_flag == "true" or dont_upload
    pub_now = "false" if is_dry else _bstr("publish_now", False)

    return {
        "video_type": vtype,
        "topic": str(params.get("topic") or "").strip()[:160],
        "viral_time_ist": str(params.get("viral_time_ist") or "auto").strip() or "auto",
        "publish_at": "" if is_dry else str(params.get("publish_at") or "").strip(),
        "target_duration_sec": str(params.get("target_duration_sec") or "").strip()[:32],
        "custom_prompt": str(params.get("custom_prompt") or "").strip()[:300],
        "force_run": "true" if is_dry else force_flag,
        "auto_bgm": _bstr("auto_bgm", False),
        "dry_run": "true" if is_dry else "false",
        "publish_now": pub_now,
        "send_to_telegram": "true" if is_dry else send_tg,
        "notify_lang": n_lang,
        "audit_only": _bstr("audit_only", False),
        "night_summary": _bstr("night_summary", False),
    }


def _compute_today_decision_fields(recent_videos: list[dict[str, Any]], viral_time: str = "auto") -> dict[str, Any]:
    """Compute exact schedule status and today's Short/Long production plan."""
    from .run_pipeline import _decide_run_kinds

    sched = YouTubeClient.analyze_channel_schedule(recent_videos, viral_time_pref=viral_time)
    run_kinds = _decide_run_kinds("auto", sched.today_ist, "", today_videos=sched.today_videos, force=False)
    is_sunday = sched.today_ist.weekday() == 6

    upcoming: list[dict[str, Any]] = []
    for vid in recent_videos:
        status = vid.get("status") or {}
        sched_dt = YouTubeClient._parse_iso_ist(status.get("publishAt"))
        if sched_dt and sched_dt.date() >= sched.today_ist:
            upcoming.append(
                {
                    "video_id": str(vid.get("id") or ""),
                    "url": f"https://youtu.be/{vid.get('id', '')}",
                    "title": str((vid.get("snippet") or {}).get("title") or ""),
                    "format": YouTubeClient._classify_video_format(vid),
                    "publish_ist": sched_dt.strftime("%Y-%m-%d %H:%M IST"),
                }
            )
    upcoming.sort(key=lambda r: r["publish_ist"])

    return {
        "today_ist": str(sched.today_ist),
        "is_sunday": is_sunday,
        "today_covered_completely": len(run_kinds) == 0,
        "will_produce_today": len(run_kinds) > 0,
        "formats_needed_today": run_kinds,
        "today_videos": sched.today_videos,
        "scheduled_until": str(sched.max_scheduled_date) if sched.max_scheduled_date else None,
        "scheduled_days_count": sched.scheduled_dates_count,
        "viral_time_source": sched.viral_source,
        "recommended_next_publish_ist": sched.recommended_publish_at,
        "upcoming_scheduled_videos": upcoming[:15],
    }


def _tool_get_channel_and_schedule_status(yt_client: YouTubeClient | None) -> dict[str, Any]:
    if yt_client is None:
        return {"ok": False, "error": "YouTube OAuth secrets are not configured in environment."}
    overview = yt_client.get_channel_overview()
    recent = yt_client.list_recent_videos(max_results=45)
    decision = _compute_today_decision_fields(recent)
    return {"ok": True, "channel": overview, "schedule_decision": decision}


def _tool_get_youtube_analytics_report(
    yt_client: YouTubeClient | None,
    *,
    days: int = 28,
    dimensions: str = "day",
    filters: str = "",
    max_results: int = 15,
) -> dict[str, Any]:
    if yt_client is None:
        return {"available": False, "error": "YouTube OAuth secrets are not configured."}
    today_ist = datetime.now(IST).date()
    span = max(1, min(int(days or 28), 365))
    start_date = (today_ist - timedelta(days=span)).isoformat()
    end_date = today_ist.isoformat()

    dim = str(dimensions or "").strip()
    if dim in ("", "bundle"):
        return fetch_channel_analytics_bundle(yt_client, days=span, today_ist=today_ist)

    sort_map = {
        "day": "day",
        "video": "-estimatedMinutesWatched",
        "insightTrafficSourceType": "-views",
        "subscribedStatus": "-views",
    }
    return query_analytics_report(
        yt_client,
        start_date=start_date,
        end_date=end_date,
        dimensions=dim,
        sort=sort_map.get(dim, ""),
        filters=filters,
        max_results=max_results,
    )


def _tool_get_recent_videos_performance(yt_client: YouTubeClient | None, *, limit: int = 20) -> dict[str, Any]:
    if yt_client is None:
        return {"ok": False, "error": "YouTube OAuth secrets are not configured."}
    cap = max(1, min(int(limit or 20), 45))
    recent = yt_client.list_recent_videos(max_results=45)
    brief = YouTubeClient.build_channel_performance_brief(recent)
    items: list[dict[str, Any]] = []
    for vid in recent[:cap]:
        snippet = vid.get("snippet") or {}
        stats = vid.get("statistics") or {}
        status = vid.get("status") or {}
        dur_sec = int(round(YouTubeClient._parse_iso_duration_sec((vid.get("contentDetails") or {}).get("duration"))))
        sched_dt = YouTubeClient._parse_iso_ist(status.get("publishAt"))
        pub_dt = YouTubeClient._parse_iso_ist(snippet.get("publishedAt"))
        items.append(
            {
                "video_id": str(vid.get("id") or ""),
                "url": f"https://youtu.be/{vid.get('id', '')}",
                "title": str(snippet.get("title") or ""),
                "format": YouTubeClient._classify_video_format(vid),
                "duration_sec": dur_sec,
                "privacy": str(status.get("privacyStatus") or ""),
                "scheduled_publish_ist": sched_dt.strftime("%Y-%m-%d %H:%M IST") if sched_dt else "",
                "published_ist": pub_dt.strftime("%Y-%m-%d %H:%M IST") if pub_dt else "",
                "views": int(stats.get("viewCount") or 0),
                "likes": int(stats.get("likeCount") or 0),
                "comments": int(stats.get("commentCount") or 0),
            }
        )
    return {"ok": True, "performance_brief": brief, "videos": items}


def _tool_get_workflow_runs_and_state(*, limit: int = 10) -> dict[str, Any]:
    cap = max(1, min(int(limit or 10), 25))
    repo = os.environ.get("GITHUB_REPOSITORY", GITHUB_REPO_DEFAULT).strip() or GITHUB_REPO_DEFAULT
    notify_state = _read_json_safe(NOTIFY_STATE_FILE, {})
    history = _read_json_safe(STATE_FILE, [])
    recent_history = history[-cap:] if isinstance(history, list) else []

    runs_list: list[dict[str, Any]] = []
    runs_error = ""
    try:
        headers = _github_headers()
        resp = requests.get(
            f"https://api.github.com/repos/{repo}/actions/runs",
            params={"per_page": cap},
            headers=headers,
            timeout=15,
        )
        if resp.ok:
            for r in (resp.json().get("workflow_runs") or [])[:cap]:
                dt_ist = YouTubeClient._parse_iso_ist(r.get("created_at"))
                entry: dict[str, Any] = {
                    "id": r.get("id"),
                    "name": r.get("name"),
                    "event": r.get("event"),
                    "status": r.get("status"),
                    "conclusion": r.get("conclusion"),
                    "created_ist": dt_ist.strftime("%Y-%m-%d %H:%M IST") if dt_ist else str(r.get("created_at") or ""),
                    "url": r.get("html_url"),
                }
                if r.get("status") in ("queued", "in_progress"):
                    try:
                        j_resp = requests.get(
                            f"https://api.github.com/repos/{repo}/actions/runs/{r['id']}/jobs",
                            headers=headers,
                            timeout=10,
                        )
                        if j_resp.ok:
                            jobs = j_resp.json().get("jobs") or []
                            if jobs:
                                steps = jobs[0].get("steps") or []
                                active = [s.get("name") for s in steps if s.get("status") == "in_progress"]
                                done = [s.get("name") for s in steps if s.get("status") == "completed"]
                                entry["active_step"] = active[0] if active else ""
                                entry["completed_steps"] = len(done)
                    except Exception:
                        pass
                runs_list.append(entry)
        else:
            runs_error = f"GitHub API HTTP {resp.status_code}"
    except Exception as exc:
        runs_error = str(exc)[:160]

    return {
        "ok": True,
        "repo": repo,
        "daily_notify_state": notify_state,
        "recent_topic_history": recent_history,
        "workflow_runs": runs_list,
        "workflow_runs_error": runs_error,
    }


def _tool_inspect_workflow_file(path: str, *, start_line: int = 1, end_line: int = 220) -> dict[str, Any]:
    clean = str(path or "").strip().lstrip("/")
    if clean not in ALLOWED_WORKFLOW_FILES:
        return {"ok": False, "error": f"File not in allowlist. Allowed: {list(ALLOWED_WORKFLOW_FILES)}"}
    target = ROOT_DIR / clean
    if target.exists():
        lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
    else:
        repo = os.environ.get("GITHUB_REPOSITORY", GITHUB_REPO_DEFAULT).strip() or GITHUB_REPO_DEFAULT
        raw_url = f"https://raw.githubusercontent.com/{repo}/main/{clean}"
        resp = requests.get(raw_url, timeout=15)
        if not resp.ok:
            return {"ok": False, "error": f"Could not read {clean} (HTTP {resp.status_code})."}
        lines = resp.text.splitlines()

    s = max(1, int(start_line or 1))
    e = min(len(lines), max(s, int(end_line or (s + 219))))
    excerpt = "\n".join(f"{idx}: {lines[idx - 1]}" for idx in range(s, e + 1))
    return {
        "ok": True,
        "path": clean,
        "total_lines": len(lines),
        "start_line": s,
        "end_line": e,
        "content": excerpt[:12000],
    }


def _tool_get_video_comments_and_details(yt_client: YouTubeClient | None, *, video_id: str) -> dict[str, Any]:
    if yt_client is None:
        return {"ok": False, "error": "YouTube OAuth secrets are not configured."}
    vid = str(video_id or "").strip()
    if not vid:
        return {"ok": False, "error": "video_id is required."}
    resp = yt_client._request_with_retry(
        "GET",
        "https://www.googleapis.com/youtube/v3/videos",
        params={"part": "snippet,statistics,status,contentDetails", "id": vid},
        timeout=30,
    )
    if not resp.ok:
        return {"ok": False, "error": f"videos.list failed ({resp.status_code})"}
    items = resp.json().get("items") or []
    if not items:
        return {"ok": False, "error": f"No video found with id={vid}"}
    v = items[0]
    comments = yt_client.get_video_comments(vid, max_results=20)
    return {
        "ok": True,
        "video": {
            "id": vid,
            "url": f"https://youtu.be/{vid}",
            "title": (v.get("snippet") or {}).get("title", ""),
            "description": str((v.get("snippet") or {}).get("description", ""))[:1200],
            "tags": (v.get("snippet") or {}).get("tags", []),
            "privacy": (v.get("status") or {}).get("privacyStatus", ""),
            "publish_at": (v.get("status") or {}).get("publishAt", ""),
            "published_at": (v.get("snippet") or {}).get("publishedAt", ""),
            "statistics": v.get("statistics") or {},
        },
        "top_comments": comments,
    }


def _tool_trigger_video_workflow(params: dict[str, Any]) -> dict[str, Any]:
    headers = _github_headers()
    if "Authorization" not in headers:
        return {
            "ok": False,
            "needs_gh_pat": True,
            "error": "GH_PAT (Actions: Read and write token) is not configured yet in environment/Script Properties.",
        }
    repo = os.environ.get("GITHUB_REPOSITORY", GITHUB_REPO_DEFAULT).strip() or GITHUB_REPO_DEFAULT
    inputs = _build_workflow_dispatch_inputs(params)
    resp = requests.post(
        f"https://api.github.com/repos/{repo}/actions/workflows/{WORKFLOW_FILENAME}/dispatches",
        headers=headers,
        json={"ref": "main", "inputs": inputs},
        timeout=20,
    )
    if not resp.ok:
        return {"ok": False, "status_code": resp.status_code, "error": resp.text[:260], "inputs": inputs}

    run_url = f"https://github.com/{repo}/actions/workflows/{WORKFLOW_FILENAME}"
    run_id = None
    time.sleep(2.0)
    try:
        r_resp = requests.get(
            f"https://api.github.com/repos/{repo}/actions/runs",
            params={"per_page": 3, "event": "workflow_dispatch"},
            headers=headers,
            timeout=10,
        )
        if r_resp.ok and (r_resp.json().get("workflow_runs") or []):
            latest = r_resp.json()["workflow_runs"][0]
            run_id = latest.get("id")
            run_url = latest.get("html_url") or run_url
    except Exception:
        pass

    return {"ok": True, "dispatched": True, "run_id": run_id, "run_url": run_url, "inputs": inputs}


def _tool_update_youtube_video_schedule(yt_client: YouTubeClient | None, params: dict[str, Any]) -> dict[str, Any]:
    if yt_client is None:
        return {"ok": False, "error": "YouTube OAuth secrets are not configured."}
    vid = str(params.get("video_id") or "").strip()
    if not vid:
        return {"ok": False, "error": "video_id is required."}
    try:
        return yt_client.update_video_schedule_or_privacy(
            vid,
            privacy_status=params.get("privacy_status"),
            publish_at=params.get("publish_at"),
        )
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:260]}


def _tool_cancel_workflow_run(params: dict[str, Any]) -> dict[str, Any]:
    headers = _github_headers()
    if "Authorization" not in headers:
        return {"ok": False, "needs_gh_pat": True, "error": "GH_PAT is missing."}
    run_id = params.get("run_id")
    if not run_id:
        return {"ok": False, "error": "run_id is required."}
    repo = os.environ.get("GITHUB_REPOSITORY", GITHUB_REPO_DEFAULT).strip() or GITHUB_REPO_DEFAULT
    resp = requests.post(
        f"https://api.github.com/repos/{repo}/actions/runs/{int(run_id)}/cancel",
        headers=headers,
        timeout=15,
    )
    return {"ok": resp.ok, "status_code": resp.status_code, "run_id": int(run_id)}


def _tool_delete_test_video(params: dict[str, Any]) -> dict[str, Any]:
    feed = _read_json_safe(NOTIFY_FEED_FILE, [])
    if not isinstance(feed, list):
        feed = []
    test_rows = [
        it
        for it in feed
        if isinstance(it, dict)
        and (
            (it.get("metadata") or {}).get("tg_file_id")
            or (it.get("metadata") or {}).get("preview_video_url")
            or it.get("event") in ("test_video_ready", "episode_dry_run")
        )
    ]
    target = str(params.get("target") or "latest").strip().lower()
    req_fid = str(params.get("file_id") or "").strip()
    req_id = str(params.get("id") or params.get("feed_id") or "").strip()
    req_purl = str(params.get("preview_video_url") or "").strip()
    req_slug = str(params.get("slug") or "").strip()
    req_title = str(params.get("title") or "").strip().lower()

    if req_id:
        matches = [it for it in test_rows if str(it.get("id") or "") == req_id]
    elif req_fid:
        matches = [it for it in test_rows if (it.get("metadata") or {}).get("tg_file_id") == req_fid]
    elif req_purl:
        matches = [it for it in test_rows if (it.get("metadata") or {}).get("preview_video_url") == req_purl]
    elif req_slug:
        matches = [it for it in test_rows if (it.get("metadata") or {}).get("slug") == req_slug]
    elif target == "all":
        matches = list(test_rows)
    elif req_title:
        matches = [
            it
            for it in test_rows
            if req_title in str((it.get("metadata") or {}).get("title") or it.get("title") or "").lower()
        ]
    else:
        primary = [r for r in test_rows if r.get("event") == "test_video_ready"]
        matches = [primary[0]] if primary else (test_rows[:1] if test_rows else [])

    if not matches and target != "all":
        return {"ok": False, "error": "No matching test video found."}

    drop_ids = {str(m.get("id") or "") for m in matches if m.get("id")}
    drop_fids = {str((m.get("metadata") or {}).get("tg_file_id") or "") for m in matches if (m.get("metadata") or {}).get("tg_file_id")}
    drop_purls = {str((m.get("metadata") or {}).get("preview_video_url") or "") for m in matches if (m.get("metadata") or {}).get("preview_video_url")}
    drop_slugs = {str((m.get("metadata") or {}).get("slug") or "") for m in matches if (m.get("metadata") or {}).get("slug")}
    drop_run_ids = {str((m.get("metadata") or {}).get("gh_run_id") or "") for m in matches if (m.get("metadata") or {}).get("gh_run_id")}
    drop_run_nums = {str((m.get("metadata") or {}).get("gh_run_number") or "") for m in matches if (m.get("metadata") or {}).get("gh_run_number")}
    for p in drop_purls:
        m_num = re.search(r"-r(\d+)(?:\.mp4|-thumb\.jpg)", p)
        if m_num:
            drop_run_nums.add(m_num.group(1))
    drop_titles = {str((m.get("metadata") or {}).get("title") or m.get("title") or "") for m in matches}

    # Find companion rows (episode_dry_run & dry-run episode_started) sharing slug/title/run_id
    def _is_companion_test_row(it: dict[str, Any]) -> bool:
        ev = str(it.get("event") or "")
        md = it.get("metadata") or {}
        if ev in ("episode_scheduled", "episode_published", "night_summary", "morning_skip_covered", "morning_produce_short", "morning_produce_long"):
            return False
        if target == "all" and ev in ("test_video_ready", "episode_dry_run"):
            return True
        if str(it.get("id") or "") in drop_ids:
            return True
        if str(md.get("tg_file_id") or "") in drop_fids:
            return True
        if str(md.get("preview_video_url") or "") in drop_purls:
            return True
        if str(md.get("gh_run_id") or "") in drop_run_ids and ev in ("test_video_ready", "episode_dry_run", "episode_started"):
            return True
        sl = str(md.get("slug") or "")
        tt = str(md.get("title") or it.get("title") or "")
        if ev in ("test_video_ready", "episode_dry_run") and (sl in drop_slugs or tt in drop_titles):
            return True
        if ev == "episode_started" and (md.get("dry_run") or (sl and sl in drop_slugs and not any(x.get("event") in ("episode_scheduled", "episode_published") and (x.get("metadata") or {}).get("slug") == sl for x in feed))):
            return True
        return False

    purged_rows = [it for it in feed if isinstance(it, dict) and _is_companion_test_row(it)]
    remaining = [it for it in feed if isinstance(it, dict) and not _is_companion_test_row(it)]

    # Purge Telegram messages across ALL matching companion rows
    tg_tok = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    chats = [c.strip() for c in os.environ.get("TELEGRAM_CHAT_ID", "").split(",") if c.strip()]
    tg_msg_ids: set[str] = set()
    for pr in purged_rows + matches:
        md = pr.get("metadata") or {}
        for k_mid in ("tg_message_id",):
            v = str(md.get(k_mid) or pr.get(k_mid) or "").strip()
            if v.isdigit():
                tg_msg_ids.add(v)
        for list_k in ("tg_message_ids", "tg_thumb_message_ids"):
            for mv in (md.get(list_k) or []):
                if str(mv).strip().isdigit():
                    tg_msg_ids.add(str(mv).strip())
    if tg_tok and chats and tg_msg_ids:
        for cid in chats:
            for mid in tg_msg_ids:
                try:
                    requests.post(
                        f"https://api.telegram.org/bot{tg_tok}/deleteMessage",
                        json={"chat_id": cid, "message_id": int(mid)},
                        timeout=12,
                    )
                except Exception:
                    pass

    raw_headers = _github_headers()
    headers = raw_headers if "Authorization" in raw_headers else {}
    repo = os.environ.get("GITHUB_REPOSITORY", GITHUB_REPO_DEFAULT).strip() or GITHUB_REPO_DEFAULT
    if headers:
        asset_ids_to_del: set[str] = set()
        for m in purged_rows + matches:
            md = m.get("metadata") or {}
            for ak in ("gh_video_asset_id", "gh_thumb_asset_id"):
                aid = str(md.get(ak) or "").strip()
                if aid:
                    asset_ids_to_del.add(aid)
        # Also match release assets by URL filename / slug (or wipe all test-previews when target == 'all')
        try:
            rel_resp = requests.get(f"https://api.github.com/repos/{repo}/releases/tags/test-previews", headers=headers, timeout=15)
            if rel_resp.ok:
                url_names = {u.rstrip("/").split("/")[-1] for u in drop_purls if u}
                for a in rel_resp.json().get("assets", []):
                    aname = str(a.get("name") or "")
                    aid_str = str(a.get("id") or "")
                    if not aid_str:
                        continue
                    if target == "all" or aname in url_names or any(sl and sl in aname for sl in drop_slugs):
                        asset_ids_to_del.add(aid_str)
        except Exception:
            pass
        for aid in asset_ids_to_del:
            try:
                requests.delete(f"https://api.github.com/repos/{repo}/releases/assets/{aid}", headers=headers, timeout=15)
            except Exception:
                pass

        # Purge GitHub Actions artifacts (produced-video-*) belonging to deleted test runs
        try:
            art_resp = requests.get(f"https://api.github.com/repos/{repo}/actions/artifacts?per_page=100", headers=headers, timeout=15)
            if art_resp.ok:
                for art in art_resp.json().get("artifacts", []):
                    aname = str(art.get("name") or "")
                    if not aname.startswith("produced-video-"):
                        continue
                    run_obj = art.get("workflow_run") or {}
                    run_id_s = str(run_obj.get("id") or "")
                    run_num_s = aname.replace("produced-video-", "", 1).strip()
                    if target == "all" or run_id_s in drop_run_ids or run_num_s in drop_run_nums:
                        try:
                            requests.delete(
                                f"https://api.github.com/repos/{repo}/actions/artifacts/{art.get('id')}",
                                headers=headers,
                                timeout=15,
                            )
                        except Exception:
                            pass
        except Exception:
            pass

    new_feed_txt = json.dumps(remaining, ensure_ascii=False, indent=2) + "\n"
    NOTIFY_FEED_FILE.write_text(new_feed_txt, encoding="utf-8")

    # Sync updated notification_feed.json back to GitHub repo via Contents API
    if headers:
        try:
            cf = requests.get(f"https://api.github.com/repos/{repo}/contents/automation/notification_feed.json", headers=headers, timeout=15)
            if cf.ok:
                import base64
                sha = cf.json().get("sha")
                requests.put(
                    f"https://api.github.com/repos/{repo}/contents/automation/notification_feed.json",
                    headers=headers,
                    json={
                        "message": "Purge deleted test video, metadata, and thumbnail from repository feed",
                        "content": base64.b64encode(new_feed_txt.encode("utf-8")).decode("ascii"),
                        "sha": sha,
                    },
                    timeout=20,
                )
        except Exception:
            pass

    deleted_titles = [str((m.get("metadata") or {}).get("title") or m.get("title") or "Test Video") for m in matches if m.get("event") == "test_video_ready"] or [str((m.get("metadata") or {}).get("title") or m.get("title") or "Test Video") for m in matches]
    return {
        "ok": True,
        "deleted_count": max(1, len(deleted_titles)) if (purged_rows or matches) else 0,
        "purged_feed_rows": len(purged_rows),
        "deleted_titles": deleted_titles,
    }


def execute_assistant_tool(name: str, args: dict[str, Any] | None, yt_client: YouTubeClient | None = None) -> dict[str, Any]:
    """Dispatch an AI research or workflow-control tool call against YouTube and GitHub APIs."""
    params = args or {}
    client = yt_client if yt_client is not None else _build_yt_client()
    if name == "get_channel_and_schedule_status":
        return _tool_get_channel_and_schedule_status(client)
    if name == "get_youtube_analytics_report":
        return _tool_get_youtube_analytics_report(
            client,
            days=int(params.get("days") or 28),
            dimensions=str(params.get("dimensions") or "day"),
            filters=str(params.get("filters") or ""),
            max_results=int(params.get("max_results") or 15),
        )
    if name == "get_recent_videos_performance":
        return _tool_get_recent_videos_performance(client, limit=int(params.get("limit") or 20))
    if name == "get_workflow_runs_and_state":
        return _tool_get_workflow_runs_and_state(limit=int(params.get("limit") or 10))
    if name == "inspect_workflow_file":
        return _tool_inspect_workflow_file(
            str(params.get("path") or ""),
            start_line=int(params.get("start_line") or 1),
            end_line=int(params.get("end_line") or 220),
        )
    if name == "get_video_comments_and_details":
        return _tool_get_video_comments_and_details(client, video_id=str(params.get("video_id") or ""))
    if name == "trigger_video_workflow":
        return _tool_trigger_video_workflow(params)
    if name == "update_youtube_video_schedule":
        return _tool_update_youtube_video_schedule(client, params)
    if name == "cancel_workflow_run":
        return _tool_cancel_workflow_run(params)
    if name == "delete_test_video":
        return _tool_delete_test_video(params)
    return {"ok": False, "error": f"Unknown tool: {name}"}


def _strip_emojis(text: str) -> str:
    return "".join(
        ch
        for ch in text
        if not (0x2600 <= ord(ch) <= 0x27BF or 0x1F300 <= ord(ch) <= 0x1FAFF or ord(ch) == 0xFE0F)
    )


def build_assistant_system_instruction(now_ist: datetime | None = None) -> str:
    """Build the system instruction governing research, workflow control, language mirroring, and accessibility."""
    dt = now_ist or datetime.now(IST)
    return (
        "You are the private, intelligent AI assistant & workflow controller for the YouTube channel 'Steps of Tomorrow'.\n"
        f"Current Indian Standard Time (IST): {dt.strftime('%Y-%m-%d %H:%M IST (%A)')}.\n\n"
        "CRITICAL RULES:\n"
        "1. LANGUAGE MIRRORING (MANDATORY): Always reply in the EXACT SAME language and script as the user's current message:\n"
        "   - User writes in English -> reply 100% in clear, natural English.\n"
        "   - User writes in Hindi Devanagari -> reply 100% in simple, clear Hindi Devanagari.\n"
        "   - User writes in Romanized Hinglish -> reply cleanly in Romanized Hinglish matching their style.\n"
        "   - Also pass `notify_lang='en'` (for English) or `notify_lang='hi'` (for Hindi) whenever calling `trigger_video_workflow`, so automated workflow status updates also arrive in the user's chosen language.\n"
        "2. ACCESSIBILITY (SCREEN READERS): Never use emojis anywhere so NVDA and Android TalkBack read responses cleanly.\n"
        "3. RESEARCH FIRST: Before answering any question about channel stats, analytics, schedule, or whether a video will be made today, ALWAYS call `get_channel_and_schedule_status`, `get_youtube_analytics_report`, `get_workflow_runs_and_state`, or `inspect_workflow_file`.\n"
        "4. WORKFLOW CONTROL COMMANDS:\n"
        "   - Test / Preview / No-upload video (e.g. '5 minute testing video', 'test short banao YouTube par upload mat karna') -> MUST pass `dry_run=true, dont_upload=true, publish_now=false, force_run=true, send_to_telegram=true, notify_lang=...`, plus `video_type` ('long' for >=3 min / documentary, 'short' for <3 min) and `target_duration_sec` (e.g. '300' for 5 min, '45-60' for 45-60s).\n"
        "   - Forced creation today -> `force_run=true` with `viral_time_ist='auto'`, explicit `publish_at` (`+05:30` ISO), or `publish_now=true` for immediate Public release.\n"
        "   - Existing video reschedule/publish -> resolve `video_id` via `get_channel_and_schedule_status` then call `update_youtube_video_schedule`.\n"
        "   - Delete test videos -> call `delete_test_video(target='latest'|'all'|'specific', title=..., file_id=...)`.\n"
        "5. HONESTY: Only claim a workflow started/completed after tool success (`ok: true`). Mention honestly when a video build takes ~3 to 5 minutes, or if `needs_gh_pat: true` / YouTube Analytics `available: false`.\n"
    )


def _extract_tool_calls(interaction: Any) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []
    steps = getattr(interaction, "steps", None) or getattr(interaction, "outputs", None) or []
    for step in steps:
        if getattr(step, "type", "") == "function_call":
            raw_args = getattr(step, "arguments", None) or {}
            if isinstance(raw_args, str):
                try:
                    raw_args = json.loads(raw_args)
                except ValueError:
                    raw_args = {}
            calls.append(
                {
                    "id": str(getattr(step, "id", "") or ""),
                    "name": str(getattr(step, "name", "") or ""),
                    "arguments": raw_args if isinstance(raw_args, dict) else {},
                }
            )
    return calls


def answer_channel_question(
    question: str,
    *,
    previous_interaction_id: str = "",
    yt_client: YouTubeClient | None = None,
) -> dict[str, Any]:
    """Think, research live APIs/workflow, execute requested controls via Gemini or Meta Llama 4, and return simple Hindi."""
    kr = configure_keyring(
        os.environ.get("GEMINI_API_KEY", ""),
        os.environ.get("GEMINI_API_KEY_BACKUP", ""),
        os.environ.get("LLAMA_API_KEY", ""),
    )
    if not kr.has_any_text:
        raise RuntimeError("Neither GEMINI_API_KEY, GEMINI_API_KEY_BACKUP, nor LLAMA_API_KEY is configured.")

    q_text = str(question or "").strip()
    if not q_text:
        return {"answer": "कृपया अपना प्रश्न या निर्देश लिखें।", "interaction_id": previous_interaction_id, "tools_used": []}

    sys_inst = build_assistant_system_instruction()
    local_yt = yt_client if yt_client is not None else _build_yt_client()
    openai_tools = gemini_tools_to_openai(ASSISTANT_TOOLS)

    last_err: Exception | None = None
    prev_id = previous_interaction_id
    targets = kr.iter_text_targets(TEXT_MODELS)
    tried_pairs: set[tuple[str, str]] = set()
    for tgt in targets:
        pair = (tgt.slot_label, tgt.model)
        if pair in tried_pairs:
            continue
        tried_pairs.add(pair)
        tools_used: list[str] = []
        try:
            if tgt.provider == "gemini":
                client = kr.get_client_for_key(tgt.api_key, timeout_ms=60_000)
                kwargs: dict[str, Any] = {
                    "model": tgt.model,
                    "input": q_text,
                    "system_instruction": sys_inst,
                    "tools": ASSISTANT_TOOLS,
                    "generation_config": {"thinking_level": "medium"},
                    "timeout": 60.0,
                }
                if prev_id:
                    kwargs["previous_interaction_id"] = prev_id

                interaction = client.interactions.create(**kwargs)

                for _ in range(7):
                    calls = _extract_tool_calls(interaction)
                    if not calls:
                        break
                    results_payload: list[dict[str, Any]] = []
                    for fc in calls:
                        tools_used.append(fc["name"])
                        res = execute_assistant_tool(fc["name"], fc["arguments"], yt_client=local_yt)
                        results_payload.append(
                            {
                                "type": "function_result",
                                "name": fc["name"],
                                "call_id": fc["id"],
                                "result": [{"type": "text", "text": json.dumps(res, ensure_ascii=False)}],
                            }
                        )
                    interaction = client.interactions.create(
                        model=tgt.model,
                        input=results_payload,
                        system_instruction=sys_inst,
                        tools=ASSISTANT_TOOLS,
                        previous_interaction_id=interaction.id,
                        generation_config={"thinking_level": "medium"},
                        timeout=60.0,
                    )

                answer_raw = (getattr(interaction, "output_text", None) or "").strip()
                out_interaction_id = str(getattr(interaction, "id", "") or "")
            else:
                messages: list[dict[str, Any]] = [
                    {"role": "system", "content": sys_inst},
                    {"role": "user", "content": q_text},
                ]
                answer_raw = ""
                for _ in range(7):
                    llama_res = call_llama_chat_completion(
                        api_key=tgt.api_key,
                        model=tgt.model,
                        base_url=tgt.base_url,
                        messages=messages,
                        tools=openai_tools,
                        temperature=0.35,
                        timeout_sec=65.0,
                    )
                    calls = llama_res.get("tool_calls") or []
                    if not calls:
                        answer_raw = str(llama_res.get("text") or "").strip()
                        break
                    assistant_msg: dict[str, Any] = {
                        "role": "assistant",
                        "content": llama_res.get("text") or "",
                        "tool_calls": [
                            {
                                "id": fc["id"],
                                "type": "function",
                                "function": {"name": fc["name"], "arguments": fc["raw_arguments"]},
                            }
                            for fc in calls
                        ],
                    }
                    messages.append(assistant_msg)
                    for fc in calls:
                        tools_used.append(fc["name"])
                        res = execute_assistant_tool(fc["name"], fc["arguments"], yt_client=local_yt)
                        messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": fc["id"],
                                "content": json.dumps(res, ensure_ascii=False),
                            }
                        )
                out_interaction_id = ""

            if not answer_raw:
                raise RuntimeError(f"Empty response from model {tgt.model}")
            kr.activate_text_slot(tgt.slot_label)
            clean_answer = _strip_emojis(answer_raw).strip()
            return {
                "answer": clean_answer,
                "model": tgt.model,
                "key_slot": tgt.slot_label,
                "interaction_id": out_interaction_id,
                "tools_used": tools_used,
            }
        except Exception as exc:
            last_err = exc
            if prev_id and ("interaction" in str(exc).lower() or "not found" in str(exc).lower()):
                prev_id = ""
            if kr.rotate_text_on_error(exc, reason=f"assistant:{tgt.model}"):
                prev_id = ""

    raise RuntimeError(f"All AI models failed for Telegram assistant: {last_err}")


def _send_telegram_reply(token: str, chat_id: str, text: str) -> None:
    api_url = f"https://api.telegram.org/bot{token}/sendMessage"
    html_body = _markdown_to_telegram_html(text)
    chunks = [html_body[i : i + 3900] for i in range(0, len(html_body), 3900)] or [""]
    for chunk in chunks:
        resp = requests.post(
            api_url,
            json={"chat_id": chat_id, "text": chunk, "parse_mode": "HTML", "disable_web_page_preview": True},
            timeout=20,
        )
        if not resp.ok:
            requests.post(
                api_url,
                json={"chat_id": chat_id, "text": text[:4000], "disable_web_page_preview": True},
                timeout=20,
            )


def _is_authorized_chat(chat_id: str) -> bool:
    raw = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    if not raw:
        return False
    allowed = {c.strip() for c in raw.split(",") if c.strip()}
    return chat_id in allowed


def handle_telegram_update(update: dict[str, Any], *, chat_sessions: dict[str, str] | None = None) -> dict[str, Any]:
    """Process a single Telegram update object for an authorized user chat."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    msg = update.get("message") or update.get("edited_message") or {}
    chat = msg.get("chat") or {}
    chat_id = str(chat.get("id") or "").strip()
    text = str(msg.get("text") or "").strip()
    if not chat_id or not text:
        return {"handled": False, "reason": "no_text"}
    if not _is_authorized_chat(chat_id):
        return {"handled": False, "reason": "unauthorized_chat", "chat_id": chat_id}

    if text.lower() in ("/reset", "/new"):
        if chat_sessions is not None:
            chat_sessions.pop(chat_id, None)
        if token:
            _send_telegram_reply(token, chat_id, "पिछली बातचीत रीसेट हो गई है। अब आप चैनल के बारे में नया सवाल या आदेश दे सकते हैं।")
        return {"handled": True, "reset": True}

    if token:
        try:
            requests.post(
                f"https://api.telegram.org/bot{token}/sendChatAction",
                json={"chat_id": chat_id, "action": "typing"},
                timeout=10,
            )
        except Exception:
            pass

    prev_id = (chat_sessions or {}).get(chat_id, "")
    result = answer_channel_question(text, previous_interaction_id=prev_id)
    if chat_sessions is not None and result.get("interaction_id"):
        chat_sessions[chat_id] = result["interaction_id"]

    if token:
        _send_telegram_reply(token, chat_id, result["answer"])
    return {"handled": True, "chat_id": chat_id, **result}


def manage_telegram_webhook(*, set_url: str = "", delete: bool = False, info: bool = False) -> dict[str, Any]:
    """Set, inspect, or delete the Telegram bot webhook."""
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not token:
        raise RuntimeError("TELEGRAM_BOT_TOKEN is not set.")
    base = f"https://api.telegram.org/bot{token}"
    if set_url:
        resp = requests.post(
            f"{base}/setWebhook",
            json={"url": set_url.strip(), "allowed_updates": ["message"]},
            timeout=20,
        )
        return resp.json()
    if delete:
        return requests.post(f"{base}/deleteWebhook", timeout=20).json()
    if info:
        return requests.get(f"{base}/getWebhookInfo", timeout=20).json()
    return {}


def main() -> int:
    parser = argparse.ArgumentParser(description="Steps of Tomorrow two-way Telegram AI channel & workflow control assistant.")
    parser.add_argument("--ask", default="", help="Ask one channel/analytics/workflow question or command.")
    parser.add_argument("--poll-once", action="store_true", help="Fetch pending Telegram updates once and reply.")
    parser.add_argument("--serve", action="store_true", help="Run continuous Telegram long-polling loop.")
    parser.add_argument("--set-webhook", default="", help="Register HTTPS webhook URL (e.g. Cloudflare Worker /telegram).")
    parser.add_argument("--webhook-info", action="store_true", help="Inspect current Telegram webhook status.")
    parser.add_argument("--delete-webhook", action="store_true", help="Remove active Telegram webhook.")
    args = parser.parse_args()

    if args.ask.strip():
        res = answer_channel_question(args.ask.strip())
        print(f"ASSISTANT_OK ({res['model']}, tools={res['tools_used']}):\n{res['answer']}")
        return 0
    if args.set_webhook or args.webhook_info or args.delete_webhook:
        print(json.dumps(manage_telegram_webhook(set_url=args.set_webhook, delete=args.delete_webhook, info=args.webhook_info), indent=2, ensure_ascii=False))
        return 0

    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not token:
        raise RuntimeError("TELEGRAM_BOT_TOKEN is required for Telegram polling.")

    sessions: dict[str, str] = {}
    offset = 0
    while True:
        resp = requests.get(
            f"https://api.telegram.org/bot{token}/getUpdates",
            params={"offset": offset, "timeout": 20 if args.serve else 1},
            timeout=30,
        )
        data = resp.json()
        for upd in data.get("result") or []:
            offset = max(offset, int(upd.get("update_id", 0)) + 1)
            handle_telegram_update(upd, chat_sessions=sessions)
        if not args.serve:
            break
        time.sleep(0.5)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
