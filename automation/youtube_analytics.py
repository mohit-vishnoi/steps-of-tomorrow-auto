"""YouTube Analytics API v2 client and reporting helpers for Steps of Tomorrow."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any

from .config import IST
from .youtube_client import YouTubeClient

YT_ANALYTICS_API_BASE = "https://youtubeanalytics.googleapis.com/v2"
DEFAULT_ANALYTICS_METRICS = (
    "views,estimatedMinutesWatched,averageViewDuration,"
    "averageViewPercentage,subscribersGained,subscribersLost,likes,comments,shares"
)
ANALYTICS_READONLY_SCOPE = "https://www.googleapis.com/auth/yt-analytics.readonly"


def _parse_analytics_rows(payload: dict[str, Any]) -> list[dict[str, Any]]:
    headers = [str(col.get("name") or "") for col in (payload.get("columnHeaders") or [])]
    rows: list[dict[str, Any]] = []
    for raw_row in payload.get("rows") or []:
        if not isinstance(raw_row, list) or not headers:
            continue
        rows.append(dict(zip(headers, raw_row)))
    return rows


def query_analytics_report(
    yt_client: YouTubeClient,
    *,
    start_date: str,
    end_date: str,
    metrics: str = DEFAULT_ANALYTICS_METRICS,
    dimensions: str = "",
    sort: str = "",
    filters: str = "",
    max_results: int = 25,
) -> dict[str, Any]:
    """Query the YouTube Analytics API v2 reports endpoint safely."""
    params: dict[str, Any] = {
        "ids": "channel==MINE",
        "startDate": start_date,
        "endDate": end_date,
        "metrics": metrics,
    }
    if dimensions.strip():
        params["dimensions"] = dimensions.strip()
    if sort.strip():
        params["sort"] = sort.strip()
    if filters.strip():
        params["filters"] = filters.strip()
    if dimensions.strip() and max_results > 0:
        params["maxResults"] = min(max(int(max_results), 1), 200)

    try:
        resp = yt_client._request_with_retry(
            "GET",
            f"{YT_ANALYTICS_API_BASE}/reports",
            params=params,
            timeout=30,
        )
    except Exception as exc:
        return {
            "available": False,
            "status_code": 0,
            "error": str(exc)[:220],
            "needs_setup": False,
        }

    if resp.ok:
        data = resp.json()
        return {
            "available": True,
            "start_date": start_date,
            "end_date": end_date,
            "metrics": metrics,
            "dimensions": dimensions,
            "rows": _parse_analytics_rows(data),
        }

    err_msg = resp.text[:240]
    err_reason = ""
    try:
        err_obj = resp.json().get("error") or {}
        err_msg = str(err_obj.get("message") or err_msg)[:240]
        errs = err_obj.get("errors") or []
        if errs and isinstance(errs, list):
            err_reason = str(errs[0].get("reason") or "")
    except ValueError:
        pass

    needs_setup = resp.status_code in (401, 403)
    return {
        "available": False,
        "status_code": resp.status_code,
        "reason": err_reason,
        "error": err_msg,
        "needs_setup": needs_setup,
        "action_needed": (
            "Enable YouTube Analytics API (youtubeanalytics.googleapis.com) in Google Cloud Console "
            "and re-authorize OAuth with yt-analytics.readonly scope."
            if needs_setup
            else ""
        ),
    }


def fetch_channel_analytics_bundle(
    yt_client: YouTubeClient,
    *,
    days: int = 28,
    today_ist: date | None = None,
) -> dict[str, Any]:
    """Fetch 28d/7d channel totals, daily trend, top watch-time videos, and traffic sources."""
    day_end = today_ist or datetime.now(IST).date()
    span = max(1, min(int(days), 365))
    start_main = (day_end - timedelta(days=span)).isoformat()
    start_7 = (day_end - timedelta(days=7)).isoformat()
    start_14 = (day_end - timedelta(days=14)).isoformat()
    end_str = day_end.isoformat()

    overall = query_analytics_report(
        yt_client,
        start_date=start_main,
        end_date=end_str,
        metrics=DEFAULT_ANALYTICS_METRICS,
    )
    if not overall.get("available"):
        return overall

    rep_7d = query_analytics_report(
        yt_client,
        start_date=start_7,
        end_date=end_str,
        metrics=DEFAULT_ANALYTICS_METRICS,
    )
    daily = query_analytics_report(
        yt_client,
        start_date=start_14,
        end_date=end_str,
        metrics="views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained",
        dimensions="day",
        sort="day",
        max_results=20,
    )
    top_vids = query_analytics_report(
        yt_client,
        start_date=start_main,
        end_date=end_str,
        metrics="views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,likes,comments",
        dimensions="video",
        sort="-estimatedMinutesWatched",
        max_results=10,
    )
    traffic = query_analytics_report(
        yt_client,
        start_date=start_main,
        end_date=end_str,
        metrics="views,estimatedMinutesWatched",
        dimensions="insightTrafficSourceType",
        sort="-views",
        max_results=8,
    )

    return {
        "available": True,
        "period_days": span,
        "end_date": end_str,
        "summary_28d": (overall.get("rows") or [{}])[0],
        "summary_7d": (rep_7d.get("rows") or [{}])[0] if rep_7d.get("available") else {},
        "daily_trend": daily.get("rows") or [] if daily.get("available") else [],
        "top_videos": top_vids.get("rows") or [] if top_vids.get("available") else [],
        "traffic_sources": traffic.get("rows") or [] if traffic.get("available") else [],
    }


def format_analytics_prompt_context(
    bundle: dict[str, Any] | None,
    video_titles: dict[str, str] | None = None,
) -> str:
    """Format concise retention, watch-time, and growth insights for Gemini prompts."""
    if not bundle or not bundle.get("available"):
        return ""
    s28 = bundle.get("summary_28d") or {}
    s7 = bundle.get("summary_7d") or {}
    titles = video_titles or {}
    lines = [
        f"YouTube Analytics ({bundle.get('period_days', 28)}d): "
        f"views={int(s28.get('views') or 0)}, "
        f"watch_min={int(round(float(s28.get('estimatedMinutesWatched') or 0)))}, "
        f"avg_view_sec={int(round(float(s28.get('averageViewDuration') or 0)))}, "
        f"avg_retention={round(float(s28.get('averageViewPercentage') or 0), 1)}%, "
        f"subs_net={int(s28.get('subscribersGained') or 0) - int(s28.get('subscribersLost') or 0):+}"
    ]
    if s7:
        lines.append(
            f"Last 7d: views={int(s7.get('views') or 0)}, "
            f"watch_min={int(round(float(s7.get('estimatedMinutesWatched') or 0)))}, "
            f"avg_retention={round(float(s7.get('averageViewPercentage') or 0), 1)}%, "
            f"subs_gained={int(s7.get('subscribersGained') or 0)}"
        )
    top_rows = (bundle.get("top_videos") or [])[:5]
    if top_rows:
        lines.append("Top Watch-Time / Retention Videos:")
        for row in top_rows:
            vid = str(row.get("video") or "")
            label = titles.get(vid, vid)
            lines.append(
                f"  - {label}: {int(row.get('views') or 0)} views, "
                f"{int(round(float(row.get('estimatedMinutesWatched') or 0)))} min watched, "
                f"{round(float(row.get('averageViewPercentage') or 0), 1)}% retention"
            )
    return "\n".join(lines)
