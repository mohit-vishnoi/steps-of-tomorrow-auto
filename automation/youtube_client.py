"""Cross-platform YouTube Data API v3 client using OAuth 2.0 refresh tokens."""

from __future__ import annotations

import json
import os
import re
import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import requests

from .config import (
    DEFAULT_CATEGORY_ID,
    DEFAULT_FALLBACK_VIRAL_HOUR_IST,
    DEFAULT_FALLBACK_VIRAL_MINUTE_IST,
    DEFAULT_LANGUAGE,
    IST,
)

TOKEN_URL = "https://oauth2.googleapis.com/token"
YT_API_BASE = "https://www.googleapis.com/youtube/v3"
YT_UPLOAD_BASE = "https://www.googleapis.com/upload/youtube/v3"


class UploadLimitExceededError(RuntimeError):
    """Raised when YouTube enforces the daily upload quota on the channel."""


@dataclass
class YouTubeCredentials:
    """OAuth 2.0 client credentials and refresh token."""

    client_id: str
    client_secret: str
    refresh_token: str

    @classmethod
    def from_env(cls) -> "YouTubeCredentials":
        """Load YouTube OAuth credentials from environment variables."""
        cid = os.environ.get("YT_CLIENT_ID", "").strip()
        csec = os.environ.get("YT_CLIENT_SECRET", "").strip()
        rtok = os.environ.get("YT_REFRESH_TOKEN", "").strip()
        missing = [
            name
            for name, val in [
                ("YT_CLIENT_ID", cid),
                ("YT_CLIENT_SECRET", csec),
                ("YT_REFRESH_TOKEN", rtok),
            ]
            if not val
        ]
        if missing:
            raise RuntimeError(f"Missing YouTube OAuth environment variables: {', '.join(missing)}")
        return cls(client_id=cid, client_secret=csec, refresh_token=rtok)


@dataclass
class ScheduleStatus:
    """Daily schedule inspection result for the YouTube channel."""

    today_ist: date
    today_covered: bool
    today_videos: list[dict[str, str]]
    max_scheduled_date: date | None
    scheduled_dates_count: int
    viral_hour_ist: int
    viral_minute_ist: int
    viral_source: str
    recommended_publish_at: str


class YouTubeClient:
    """Lightweight YouTube Data API v3 client for listing, analyzing, uploading, and scheduling."""

    def __init__(self, creds: YouTubeCredentials) -> None:
        self.creds = creds
        self._access_token: str | None = None

    def get_access_token(self, force_refresh: bool = False) -> str:
        """Exchange the OAuth refresh token for a fresh short-lived access token."""
        if self._access_token and not force_refresh:
            return self._access_token
        last_exc: Exception | None = None
        for attempt in range(4):
            try:
                resp = requests.post(
                    TOKEN_URL,
                    data={
                        "client_id": self.creds.client_id,
                        "client_secret": self.creds.client_secret,
                        "refresh_token": self.creds.refresh_token,
                        "grant_type": "refresh_token",
                    },
                    timeout=30,
                )
                if resp.status_code in (408, 429, 500, 502, 503, 504) and attempt < 3:
                    time.sleep(2 ** attempt)
                    continue
                if not resp.ok:
                    raise RuntimeError(
                        f"OAuth token refresh failed ({resp.status_code}): {resp.text}. "
                        "If this shows invalid_grant, switch Google Cloud OAuth Consent Screen "
                        "from Testing to In Production and regenerate YT_REFRESH_TOKEN."
                    )
                payload = resp.json()
                self._access_token = payload["access_token"]
                return self._access_token
            except requests.RequestException as exc:
                last_exc = exc
                if attempt < 3:
                    time.sleep(2 ** attempt)
                    continue
        raise RuntimeError(f"OAuth token refresh network error after retries: {last_exc}")

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.get_access_token()}"}

    def _request_with_retry(
        self,
        method: str,
        url: str,
        *,
        retries: int = 4,
        auth_refresh: bool = True,
        **kwargs: Any,
    ) -> requests.Response:
        """Execute HTTP request with backoff retries and automatic 401 token refresh."""
        refreshed = False
        last_exc: Exception | None = None
        for attempt in range(retries):
            req_kwargs = dict(kwargs)
            if auth_refresh:
                base_headers = dict(req_kwargs.get("headers") or {})
                base_headers["Authorization"] = f"Bearer {self.get_access_token(force_refresh=refreshed)}"
                req_kwargs["headers"] = base_headers
            try:
                resp = requests.request(method, url, **req_kwargs)
                if resp.status_code == 401 and auth_refresh and not refreshed:
                    refreshed = True
                    continue
                if resp.status_code in (408, 429, 500, 502, 503, 504) and attempt < retries - 1:
                    wait_s = min(16, 2 ** (attempt + 1))
                    print(f"YT_HTTP_RETRY ({resp.status_code}) on {method} in {wait_s}s...")
                    time.sleep(wait_s)
                    continue
                return resp
            except requests.RequestException as exc:
                last_exc = exc
                if attempt < retries - 1:
                    wait_s = min(16, 2 ** (attempt + 1))
                    print(f"YT_NET_RETRY ({exc}) in {wait_s}s...")
                    time.sleep(wait_s)
                    continue
        raise RuntimeError(f"YouTube HTTP {method} {url} failed after {retries} attempts: {last_exc}")

    def get_channel_overview(self) -> dict[str, Any]:
        """Return live channel title, handle, subscriber count, views, and video count."""
        resp = self._request_with_retry(
            "GET",
            f"{YT_API_BASE}/channels",
            params={"part": "snippet,statistics,contentDetails", "mine": "true"},
            timeout=30,
        )
        if not resp.ok:
            raise RuntimeError(f"channels.list overview failed ({resp.status_code}): {resp.text}")
        items = resp.json().get("items") or []
        if not items:
            raise RuntimeError("No YouTube channel found for the authorized account.")
        ch = items[0]
        snippet = ch.get("snippet") or {}
        stats = ch.get("statistics") or {}
        return {
            "channel_id": str(ch.get("id") or ""),
            "title": str(snippet.get("title") or ""),
            "custom_url": str(snippet.get("customUrl") or ""),
            "subscribers": int(stats.get("subscriberCount") or 0),
            "total_views": int(stats.get("viewCount") or 0),
            "video_count": int(stats.get("videoCount") or 0),
            "uploads_playlist_id": str((ch.get("contentDetails") or {}).get("relatedPlaylists", {}).get("uploads") or ""),
        }

    def get_video_comments(self, video_id: str, max_results: int = 20) -> list[dict[str, Any]]:
        """Fetch top-level comments for a specific YouTube video."""
        vid = video_id.strip()
        if not vid:
            return []
        resp = self._request_with_retry(
            "GET",
            f"{YT_API_BASE}/commentThreads",
            params={
                "part": "snippet",
                "videoId": vid,
                "order": "relevance",
                "maxResults": min(max(int(max_results), 1), 50),
                "textFormat": "plainText",
            },
            timeout=30,
        )
        if not resp.ok:
            return []
        rows: list[dict[str, Any]] = []
        for item in resp.json().get("items") or []:
            top = ((item.get("snippet") or {}).get("topLevelComment") or {}).get("snippet") or {}
            rows.append(
                {
                    "author": str(top.get("authorDisplayName") or ""),
                    "text": str(top.get("textDisplay") or "")[:400],
                    "likes": int(top.get("likeCount") or 0),
                    "published_at": str(top.get("publishedAt") or ""),
                }
            )
        return rows

    def update_video_schedule_or_privacy(
        self,
        video_id: str,
        *,
        privacy_status: str | None = None,
        publish_at: str | None = None,
    ) -> dict[str, Any]:
        """Update privacyStatus or scheduled publishAt on an existing YouTube video."""
        vid = video_id.strip()
        if not vid:
            raise ValueError("video_id is required")
        cur_resp = self._request_with_retry(
            "GET",
            f"{YT_API_BASE}/videos",
            params={"part": "status,snippet", "id": vid},
            timeout=30,
        )
        if not cur_resp.ok:
            raise RuntimeError(f"videos.list failed ({cur_resp.status_code}): {cur_resp.text}")
        items = cur_resp.json().get("items") or []
        if not items:
            raise RuntimeError(f"Video not found on channel: {vid}")
        cur_status = dict((items[0].get("status") or {}))
        title = str((items[0].get("snippet") or {}).get("title") or "")

        req_pub = (publish_at or "").strip()
        req_priv = (privacy_status or "").strip().lower()
        status_payload: dict[str, Any] = {
            "selfDeclaredMadeForKids": bool(cur_status.get("selfDeclaredMadeForKids", False)),
            "embeddable": bool(cur_status.get("embeddable", True)),
            "publicStatsViewable": bool(cur_status.get("publicStatsViewable", True)),
        }
        if cur_status.get("containsSyntheticMedia"):
            status_payload["containsSyntheticMedia"] = True

        if req_pub.lower() == "now" or req_priv == "public":
            status_payload["privacyStatus"] = "public"
        elif req_pub:
            status_payload["privacyStatus"] = "private"
            status_payload["publishAt"] = req_pub
        else:
            status_payload["privacyStatus"] = req_priv or str(cur_status.get("privacyStatus") or "private")
            if status_payload["privacyStatus"] == "private" and cur_status.get("publishAt"):
                status_payload["publishAt"] = cur_status["publishAt"]

        upd = self._request_with_retry(
            "PUT",
            f"{YT_API_BASE}/videos",
            params={"part": "status"},
            headers={"Content-Type": "application/json; charset=utf-8"},
            data=json.dumps({"id": vid, "status": status_payload}, ensure_ascii=False).encode("utf-8"),
            timeout=30,
        )
        if not upd.ok:
            raise RuntimeError(f"videos.update failed ({upd.status_code}): {upd.text}")
        out_st = (upd.json().get("status") or {})
        return {
            "ok": True,
            "video_id": vid,
            "url": f"https://youtu.be/{vid}",
            "title": title,
            "privacy_status": str(out_st.get("privacyStatus") or status_payload["privacyStatus"]),
            "publish_at": str(out_st.get("publishAt") or ""),
        }

    def list_recent_videos(self, max_results: int = 40) -> list[dict[str, Any]]:
        """Return recent uploaded and scheduled videos with statistics on the channel."""
        ch_resp = self._request_with_retry(
            "GET",
            f"{YT_API_BASE}/channels",
            params={"part": "snippet,contentDetails", "mine": "true"},
            timeout=30,
        )
        if not ch_resp.ok:
            raise RuntimeError(f"channels.list failed ({ch_resp.status_code}): {ch_resp.text}")
        items = ch_resp.json().get("items") or []
        if not items:
            raise RuntimeError("No YouTube channel found for the authorized account.")

        uploads_playlist = items[0]["contentDetails"]["relatedPlaylists"]["uploads"]
        pl_resp = self._request_with_retry(
            "GET",
            f"{YT_API_BASE}/playlistItems",
            params={
                "part": "contentDetails",
                "playlistId": uploads_playlist,
                "maxResults": min(max(max_results, 1), 50),
            },
            timeout=30,
        )
        if not pl_resp.ok:
            raise RuntimeError(f"playlistItems.list failed ({pl_resp.status_code}): {pl_resp.text}")
        video_ids = [
            it["contentDetails"]["videoId"]
            for it in (pl_resp.json().get("items") or [])
            if it.get("contentDetails", {}).get("videoId")
        ]
        if not video_ids:
            return []

        vid_resp = self._request_with_retry(
            "GET",
            f"{YT_API_BASE}/videos",
            params={"part": "snippet,status,contentDetails,statistics", "id": ",".join(video_ids)},
            timeout=30,
        )
        if not vid_resp.ok:
            raise RuntimeError(f"videos.list failed ({vid_resp.status_code}): {vid_resp.text}")
        return vid_resp.json().get("items") or []

    @staticmethod
    def _parse_iso_ist(raw: str | None) -> datetime | None:
        if not raw:
            return None
        try:
            return datetime.fromisoformat(raw.replace("Z", "+00:00")).astimezone(IST)
        except ValueError:
            return None

    @staticmethod
    def _parse_iso_duration_sec(dur_iso: str | None) -> float:
        if not dur_iso:
            return 0.0
        m = re.match(r"^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$", dur_iso.strip().upper())
        if not m:
            return 0.0
        return float(int(m.group(1) or 0) * 3600 + int(m.group(2) or 0) * 60 + int(m.group(3) or 0))

    @classmethod
    def _classify_video_format(cls, vid: dict[str, Any]) -> str:
        title = str((vid.get("snippet") or {}).get("title") or "").lower()
        dur_sec = cls._parse_iso_duration_sec((vid.get("contentDetails") or {}).get("duration"))
        if dur_sec > 195.0:
            return "long"
        if 0 < dur_sec <= 195.0 or "#short" in title:
            return "short"
        return "long"

    @classmethod
    def detect_viral_time_ist(
        cls,
        recent_videos: list[dict[str, Any]],
        viral_time_pref: str = "auto",
    ) -> tuple[int, int, str]:
        """Determine best viral publish hour:minute IST from explicit config or top-viewed videos."""
        pref = (viral_time_pref or "auto").strip().lower()
        if pref and pref != "auto":
            parts = pref.split(":")
            hour = max(0, min(23, int(parts[0])))
            minute = max(0, min(59, int(parts[1]) if len(parts) > 1 else 0))
            return hour, minute, f"configured ({hour:02d}:{minute:02d} IST)"

        hour_scores: dict[int, float] = {}
        hour_minutes: dict[int, list[int]] = {}
        for vid in recent_videos:
            status = vid.get("status") or {}
            if status.get("privacyStatus") != "public":
                continue
            views = int((vid.get("statistics") or {}).get("viewCount") or 0)
            if views < 20:
                continue
            pub_dt = cls._parse_iso_ist((vid.get("snippet") or {}).get("publishedAt"))
            if not pub_dt:
                continue
            # Weight by views so high-performing viral hours win naturally
            hour_scores[pub_dt.hour] = hour_scores.get(pub_dt.hour, 0.0) + float(views)
            hour_minutes.setdefault(pub_dt.hour, []).append(pub_dt.minute)

        if hour_scores:
            best_hour = max(hour_scores, key=lambda h: hour_scores[h])
            mins = hour_minutes.get(best_hour) or [0]
            avg_min = round(sum(mins) / len(mins) / 15.0) * 15
            if avg_min >= 60:
                avg_min = 30
            return (
                best_hour,
                avg_min,
                f"auto-detected from channel top views ({best_hour:02d}:{avg_min:02d} IST)",
            )

        return (
            DEFAULT_FALLBACK_VIRAL_HOUR_IST,
            DEFAULT_FALLBACK_VIRAL_MINUTE_IST,
            f"default ({DEFAULT_FALLBACK_VIRAL_HOUR_IST:02d}:{DEFAULT_FALLBACK_VIRAL_MINUTE_IST:02d} IST)",
        )

    @classmethod
    def build_channel_performance_brief(
        cls,
        recent_videos: list[dict[str, Any]],
    ) -> dict[str, Any]:
        """Analyze views, likes, comments, duration & pacing across public videos for AI script optimization."""
        public_rows: list[dict[str, Any]] = []
        for vid in recent_videos:
            status = vid.get("status") or {}
            if status.get("privacyStatus") != "public":
                continue
            snippet = vid.get("snippet") or {}
            stats = vid.get("statistics") or {}
            title = str(snippet.get("title") or "").strip()
            if not title:
                continue
            views = int(stats.get("viewCount") or 0)
            likes = int(stats.get("likeCount") or 0)
            comments = int(stats.get("commentCount") or 0)
            dur_sec = int(round(cls._parse_iso_duration_sec((vid.get("contentDetails") or {}).get("duration"))))
            fmt = cls._classify_video_format(vid)
            pub_dt = cls._parse_iso_ist(snippet.get("publishedAt"))
            pub_hour = pub_dt.strftime("%H:%M IST") if pub_dt else "?"
            eng_rate = round(((likes + 2.0 * comments) / max(1, views)) * 100.0, 2)
            score = views + (likes * 18) + (comments * 35)
            public_rows.append(
                {
                    "id": str(vid.get("id") or ""),
                    "title": title,
                    "format": fmt,
                    "duration_sec": dur_sec,
                    "views": views,
                    "likes": likes,
                    "comments": comments,
                    "engagement_pct": eng_rate,
                    "publish_ist": pub_hour,
                    "score": score,
                }
            )

        if not public_rows:
            return {
                "total_public": 0,
                "avg_views": 0,
                "best_short_duration_sec": 145,
                "top_winners": [],
                "low_performers": [],
                "prompt_summary": "No public history yet; prioritize bold curiosity hooks and crisp spoken Hindi.",
            }

        public_rows.sort(key=lambda r: (r["score"], r["views"]), reverse=True)
        top = public_rows[:5]
        low = [r for r in reversed(public_rows) if r not in top][:3]
        short_winners = [r["duration_sec"] for r in top if r["format"] == "short" and r["duration_sec"] > 0]
        best_short_dur = int(round(sum(short_winners) / len(short_winners))) if short_winners else 145
        avg_views = int(round(sum(r["views"] for r in public_rows) / len(public_rows)))

        win_lines = [
            f"{r['title']} -> {r['views']} views, {r['likes']} likes, {r['comments']} comments "
            f"({r['engagement_pct']}% eng, {r['duration_sec']}s, {r['publish_ist']})"
            for r in top
        ]
        low_lines = [
            f"{r['title']} -> {r['views']} views, {r['likes']} likes ({r['duration_sec']}s)"
            for r in low
        ]
        summary = (
            f"Channel Avg Views: {avg_views} across {len(public_rows)} public videos | "
            f"Winning Short Sweet-Spot: ~{best_short_dur}s.\n"
            f"  * TOP PERFORMERS (mirror this curiosity/emotion/hook energy):\n    - "
            + "\n    - ".join(win_lines)
        )
        if low_lines:
            summary += "\n  * LOWER PERFORMERS (avoid slow/generic framing like these):\n    - " + "\n    - ".join(
                low_lines
            )
        return {
            "total_public": len(public_rows),
            "avg_views": avg_views,
            "best_short_duration_sec": best_short_dur,
            "top_winners": win_lines,
            "low_performers": low_lines,
            "prompt_summary": summary,
        }

    def post_engagement_comment(self, video_id: str, comment_text: str) -> dict[str, Any]:
        """Post a top-level engagement comment on a public YouTube video using commentThreads.insert."""
        text = comment_text.strip()
        if not video_id or not text:
            return {"ok": False, "reason": "missing_video_or_text"}
        resp = self._request_with_retry(
            "POST",
            f"{YT_API_BASE}/commentThreads",
            params={"part": "snippet"},
            headers={"Content-Type": "application/json; charset=utf-8"},
            data=json.dumps(
                {
                    "snippet": {
                        "videoId": video_id,
                        "topLevelComment": {"snippet": {"textOriginal": text[:2000]}},
                    }
                },
                ensure_ascii=False,
            ).encode("utf-8"),
            timeout=30,
        )
        if not resp.ok:
            return {"ok": False, "status": resp.status_code, "error": resp.text[:300]}
        data = resp.json()
        return {"ok": True, "comment_id": data.get("id", ""), "video_id": video_id}

    def sync_pending_comments(
        self,
        recent_videos: list[dict[str, Any]],
        history: list[dict[str, Any]],
    ) -> list[str]:
        """Post queued creator engagement comments onto recently published public videos."""
        by_id = {str(v.get("id") or ""): v for v in recent_videos if v.get("id")}
        posted_ids: list[str] = []
        for entry in history:
            vid = str(entry.get("video_id") or "").strip()
            comment_txt = str(entry.get("engagement_comment") or "").strip()
            if not vid or not comment_txt or entry.get("comment_posted"):
                continue
            vid_obj = by_id.get(vid)
            if not vid_obj:
                continue
            privacy = str((vid_obj.get("status") or {}).get("privacyStatus") or "")
            if privacy != "public":
                continue
            res = self.post_engagement_comment(vid, comment_txt)
            if res.get("ok"):
                entry["comment_posted"] = True
                posted_ids.append(vid)
                print(f"AUTO_COMMENT_OK: posted engagement comment on https://youtu.be/{vid}")
            else:
                print(f"AUTO_COMMENT_WARN ({vid}): {res}")
        return posted_ids

    @classmethod
    def analyze_channel_schedule(
        cls,
        recent_videos: list[dict[str, Any]],
        viral_time_pref: str = "auto",
        requested_publish_at: str = "",
    ) -> ScheduleStatus:
        """Check whether today (IST) already has a scheduled/published video and compute publishAt."""
        now_ist = datetime.now(IST)
        today = now_ist.date()

        scheduled_dates: set[date] = set()
        today_videos: list[dict[str, str]] = []

        for vid in recent_videos:
            vid_id = vid.get("id", "")
            title = (vid.get("snippet") or {}).get("title", "")
            status = vid.get("status") or {}
            privacy = status.get("privacyStatus", "")

            sched_dt = cls._parse_iso_ist(status.get("publishAt"))
            if sched_dt:
                scheduled_dates.add(sched_dt.date())
                if sched_dt.date() == today:
                    today_videos.append(
                        {
                            "id": vid_id,
                            "title": title,
                            "mode": "scheduled",
                            "format": cls._classify_video_format(vid),
                            "publish_iso": sched_dt.isoformat(timespec="seconds"),
                            "time_ist": sched_dt.strftime("%Y-%m-%d %H:%M IST"),
                        }
                    )
                continue

            if privacy == "public":
                pub_dt = cls._parse_iso_ist((vid.get("snippet") or {}).get("publishedAt"))
                if pub_dt and pub_dt.date() == today:
                    today_videos.append(
                        {
                            "id": vid_id,
                            "title": title,
                            "mode": "published_today",
                            "format": cls._classify_video_format(vid),
                            "publish_iso": pub_dt.isoformat(timespec="seconds"),
                            "time_ist": pub_dt.strftime("%Y-%m-%d %H:%M IST"),
                        }
                    )

        max_sched = max(scheduled_dates) if scheduled_dates else None
        v_hour, v_min, v_src = cls.detect_viral_time_ist(recent_videos, viral_time_pref)

        if requested_publish_at.strip().lower() == "now":
            rec_publish = "now"
        elif requested_publish_at.strip():
            dt = datetime.fromisoformat(requested_publish_at.strip())
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=IST)
            min_future = now_ist + timedelta(minutes=20)
            if dt < min_future:
                dt = min_future.replace(second=0, microsecond=0)
            rec_publish = dt.isoformat(timespec="seconds")
        else:
            target_today = datetime(
                today.year, today.month, today.day, v_hour, v_min, 0, tzinfo=IST
            )
            if target_today < now_ist + timedelta(minutes=25):
                # If today's viral time already passed or is <25 min away, schedule 30 min ahead today
                # (or tomorrow at viral time if it's already after 23:00 IST)
                if now_ist.hour >= 23:
                    tom = today + timedelta(days=1)
                    target_today = datetime(
                        tom.year, tom.month, tom.day, v_hour, v_min, 0, tzinfo=IST
                    )
                else:
                    target_today = (now_ist + timedelta(minutes=30)).replace(second=0, microsecond=0)
            rec_publish = target_today.isoformat(timespec="seconds")

        return ScheduleStatus(
            today_ist=today,
            today_covered=len(today_videos) > 0,
            today_videos=today_videos,
            max_scheduled_date=max_sched,
            scheduled_dates_count=len(scheduled_dates),
            viral_hour_ist=v_hour,
            viral_minute_ist=v_min,
            viral_source=v_src,
            recommended_publish_at=rec_publish,
        )

    @staticmethod
    def sanitize_tags(tags: list[str], max_total_chars: int = 440) -> list[str]:
        """Trim tag list so YouTube Data API v3 never rejects on tag length."""
        cleaned: list[str] = []
        total = 0
        seen: set[str] = set()
        for raw in tags:
            t = raw.strip().replace("<", "").replace(">", "")
            if not t or t.lower() in seen:
                continue
            added = len(t) + (2 if " " in t else 0) + (1 if cleaned else 0)
            if total + added > max_total_chars:
                continue
            cleaned.append(t)
            seen.add(t.lower())
            total += added
        return cleaned

    def upload_and_schedule(
        self,
        video_path: Path,
        title: str,
        description: str,
        tags: list[str],
        publish_at: str,
        caption_path: Path | None = None,
        thumbnail_path: Path | None = None,
        language: str = DEFAULT_LANGUAGE,
        category_id: str = DEFAULT_CATEGORY_ID,
        contains_synthetic_media: bool = True,
        publish_now: bool = False,
    ) -> dict[str, Any]:
        """Perform chunked resumable upload, attach captions & thumbnail, and schedule or publish now."""
        if not video_path.exists() or video_path.stat().st_size <= 0:
            raise RuntimeError(f"Video file missing or empty: {video_path}")

        safe_title = title.strip()[:100]
        safe_tags = self.sanitize_tags(tags)
        total_bytes = video_path.stat().st_size
        is_immediate = bool(publish_now or str(publish_at or "").strip().lower() == "now")

        status_obj: dict[str, Any] = {
            "privacyStatus": "public" if is_immediate else "private",
            "selfDeclaredMadeForKids": False,
        }
        if not is_immediate:
            status_obj["publishAt"] = publish_at
        if contains_synthetic_media:
            status_obj["containsSyntheticMedia"] = True

        metadata = {
            "snippet": {
                "title": safe_title,
                "description": description.strip()[:5000],
                "categoryId": category_id,
                "defaultLanguage": language,
                "defaultAudioLanguage": language,
                "tags": safe_tags,
            },
            "status": status_obj,
        }

        init_headers = {
            "Content-Type": "application/json; charset=utf-8",
            "X-Upload-Content-Length": str(total_bytes),
            "X-Upload-Content-Type": "video/mp4",
        }
        init_resp = self._request_with_retry(
            "POST",
            f"{YT_UPLOAD_BASE}/videos",
            params={"uploadType": "resumable", "part": "snippet,status"},
            headers=init_headers,
            data=json.dumps(metadata, ensure_ascii=False).encode("utf-8"),
            timeout=60,
        )
        if not init_resp.ok:
            if "uploadLimitExceeded" in init_resp.text:
                raise UploadLimitExceededError(init_resp.text)
            raise RuntimeError(f"Resumable upload init failed ({init_resp.status_code}): {init_resp.text}")

        upload_uri = init_resp.headers.get("Location")
        if not upload_uri:
            raise RuntimeError("YouTube API did not return resumable upload Location URL.")

        chunk_size = 8 * 1024 * 1024
        offset = 0
        video_res: dict[str, Any] | None = None
        with video_path.open("rb") as fh:
            while offset < total_bytes:
                chunk = fh.read(chunk_size)
                if not chunk:
                    break
                end_byte = offset + len(chunk) - 1
                put_resp = self._request_with_retry(
                    "PUT",
                    upload_uri,
                    headers={
                        "Content-Type": "video/mp4",
                        "Content-Length": str(len(chunk)),
                        "Content-Range": f"bytes {offset}-{end_byte}/{total_bytes}",
                    },
                    data=chunk,
                    timeout=300,
                )
                if put_resp.status_code == 308:
                    offset += len(chunk)
                    pct = (offset / total_bytes) * 100.0
                    print(f"UPLOAD_PROGRESS={pct:.1f}% ({offset}/{total_bytes})")
                elif put_resp.status_code in (200, 201):
                    video_res = put_resp.json()
                    print("UPLOAD_PROGRESS=100.0%")
                    break
                else:
                    if "uploadLimitExceeded" in put_resp.text:
                        raise UploadLimitExceededError(put_resp.text)
                    raise RuntimeError(f"Chunk upload failed ({put_resp.status_code}): {put_resp.text}")

        if not video_res or not video_res.get("id"):
            raise RuntimeError("Upload finished without a valid YouTube video ID.")

        video_id = video_res["id"]
        caption_status = "skipped"
        thumb_status = "skipped"

        if caption_path and caption_path.exists():
            try:
                self._upload_caption(video_id, caption_path, language=language)
                caption_status = "uploaded"
            except Exception as exc:
                caption_status = f"warning: {exc}"
                print(f"CAPTION_WARN: {exc}")

        if thumbnail_path and thumbnail_path.exists():
            try:
                self._upload_thumbnail(video_id, thumbnail_path)
                thumb_status = "uploaded"
            except Exception as exc:
                thumb_status = f"warning: {exc}"
                print(f"THUMBNAIL_WARN: {exc}")

        return {
            "video_id": video_id,
            "url": f"https://youtu.be/{video_id}",
            "studio_url": f"https://studio.youtube.com/video/{video_id}/edit",
            "publish_at": "now" if is_immediate else publish_at,
            "published_immediately": is_immediate,
            "caption_status": caption_status,
            "thumbnail_status": thumb_status,
        }

    def _upload_caption(self, video_id: str, caption_path: Path, language: str = "hi") -> None:
        boundary = "===SOT_CAPTION_BOUNDARY==="
        meta_json = json.dumps(
            {
                "snippet": {
                    "videoId": video_id,
                    "language": language,
                    "name": "Hindi",
                    "isDraft": False,
                }
            },
            ensure_ascii=False,
        ).encode("utf-8")
        srt_bytes = caption_path.read_bytes()
        body = (
            f"--{boundary}\r\n"
            f"Content-Type: application/json; charset=utf-8\r\n\r\n"
        ).encode("utf-8") + meta_json + (
            f"\r\n--{boundary}\r\n"
            f"Content-Type: application/octet-stream\r\n\r\n"
        ).encode("utf-8") + srt_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")

        resp = self._request_with_retry(
            "POST",
            f"{YT_UPLOAD_BASE}/captions",
            params={"uploadType": "multipart", "part": "snippet"},
            headers={"Content-Type": f"multipart/related; boundary={boundary}"},
            data=body,
            timeout=120,
        )
        if not resp.ok:
            raise RuntimeError(f"Caption upload failed ({resp.status_code}): {resp.text}")

    def _upload_thumbnail(self, video_id: str, thumbnail_path: Path) -> None:
        mime = "image/png" if thumbnail_path.suffix.lower() == ".png" else "image/jpeg"
        resp = self._request_with_retry(
            "POST",
            f"{YT_UPLOAD_BASE}/thumbnails/set",
            params={"videoId": video_id},
            headers={"Content-Type": mime},
            data=thumbnail_path.read_bytes(),
            timeout=120,
        )
        if not resp.ok:
            raise RuntimeError(f"Thumbnail upload failed ({resp.status_code}): {resp.text}")
