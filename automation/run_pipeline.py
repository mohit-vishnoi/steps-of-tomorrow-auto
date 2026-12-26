"""Main CLI entrypoint for daily 5 AM schedule checking, video generation, and YouTube scheduling."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import requests

from .config import CLOUDFLARE_WORKER_URL, IST, NOTIFY_STATE_FILE, ROOT_DIR, STATE_FILE
from .gemini_keyring import configure_keyring
from .gemini_pipeline import (
    build_dialogue_and_subtitles,
    generate_episode_plan,
    load_render_profile,
    re_synthesize_beats_fallback,
    synthesize_beats,
)
from .media_builder import (
    mix_master_audio,
    prepare_media_and_audio_assets,
    render_final_video,
    repair_bad_beat_visuals,
    verify_rendered_video,
)
from .notifier import (
    format_episode_started_message,
    format_morning_schedule_message,
    format_night_summary_message,
    format_production_message,
    send_notifications,
    send_telegram_video,
)
from .youtube_analytics import fetch_channel_analytics_bundle, format_analytics_prompt_context
from .youtube_client import (
    ScheduleStatus,
    UploadLimitExceededError,
    YouTubeClient,
    YouTubeCredentials,
)


_PIPE_START_TS = time.monotonic()


def _report_cf_progress(
    *,
    stage: str,
    stage_label: str,
    percent: int,
    title: str = "",
    video_type: str = "",
    detail: str = "",
    completed_stages: list[str] | None = None,
    remaining_stages: list[str] | None = None,
    notify_lang: str = "hi",
) -> None:
    """Report live production stage progress to Cloudflare Worker/D1 for 5m Telegram & banner telemetry."""
    try:
        run_id = os.environ.get("GITHUB_RUN_ID", "").strip()
        if not run_id:
            return
        tok = (os.environ.get("TELEGRAM_BOT_TOKEN") or os.environ.get("GH_PAT") or os.environ.get("GITHUB_TOKEN") or "").strip()
        if not tok:
            return
        auth = hashlib.sha256(f"sot-ai-img:{tok}".encode("utf-8")).hexdigest()
        base = (os.environ.get("CLOUDFLARE_WORKER_URL") or CLOUDFLARE_WORKER_URL).strip().rstrip("/")
        requests.post(
            f"{base}/pipeline_progress",
            headers={"Content-Type": "application/json", "X-Pipeline-Auth": auth},
            json={
                "action": "pipeline_progress",
                "run_id": run_id,
                "title": title,
                "video_type": video_type,
                "percent": percent,
                "stage": stage,
                "stage_label": stage_label,
                "detail": detail,
                "completed_stages": completed_stages or [],
                "remaining_stages": remaining_stages or [],
                "elapsed_sec": int(max(0.0, time.monotonic() - _PIPE_START_TS)),
                "notify_lang": notify_lang,
            },
            timeout=4,
        )
    except Exception:
        pass


def _load_topic_history() -> list[dict[str, Any]]:
    if not STATE_FILE.exists():
        return []
    try:
        data = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_topic_history(entries: list[dict[str, Any]]) -> None:
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    STATE_FILE.write_text(json.dumps(entries[-100:], ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _load_notify_state() -> dict[str, Any]:
    default = {
        "last_morning_date": "",
        "last_action": "",
        "last_night_date": "",
        "last_night_status": "",
        "preferred_lang": "hi",
    }
    if not NOTIFY_STATE_FILE.exists():
        return default
    try:
        data = json.loads(NOTIFY_STATE_FILE.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {**default, **data}
    except Exception:
        pass
    return default


def _save_notify_state(
    *,
    morning_date: str | None = None,
    morning_action: str | None = None,
    night_date: str | None = None,
    night_status: str | None = None,
    preferred_lang: str | None = None,
) -> None:
    state = _load_notify_state()
    if morning_date is not None:
        state["last_morning_date"] = morning_date
    if morning_action is not None:
        state["last_action"] = morning_action
    if night_date is not None:
        state["last_night_date"] = night_date
    if night_status is not None:
        state["last_night_status"] = night_status
    if preferred_lang in ("en", "hi"):
        state["preferred_lang"] = preferred_lang
    NOTIFY_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    NOTIFY_STATE_FILE.write_text(
        json.dumps(state, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def _should_run_night_summary(
    night_flag: bool,
    event_name: str,
    now_ist: datetime,
    force: bool = False,
) -> bool:
    """Return True only when explicit night summary is requested or a scheduled cron runs >= 20:00 IST."""
    if night_flag:
        return True
    return event_name.strip().lower() == "schedule" and now_ist.hour >= 20 and not force


def _format_chapter_ts(seconds: float) -> str:
    sec_i = max(0, int(round(seconds)))
    m, s = divmod(sec_i, 60)
    h, m = divmod(m, 60)
    return f"{h}:{m:02d}:{s:02d}" if h > 0 else f"{m:02d}:{s:02d}"


def _build_description(plan: dict[str, Any], sub_info: dict[str, Any], is_long: bool) -> str:
    lines: list[str] = [plan["description_intro"].strip(), ""]
    if plan.get("key_points"):
        lines.append("इस वीडियो में जानें:")
        for pt in plan["key_points"]:
            lines.append(f"• {pt.strip()}")
        lines.append("")

    if sub_info.get("timeline"):
        lines.append("⏱️ Chapters:")
        for idx, bt in enumerate(sub_info["timeline"]):
            ts = "00:00" if idx == 0 else _format_chapter_ts(bt["start"])
            ch_title = bt.get("chapter_title") or bt.get("role") or f"Part {idx + 1}"
            lines.append(f"{ts} — {ch_title}")
        lines.append("")

    if plan.get("sources"):
        lines.append(f"🔬 स्रोत व संदर्भ:\n{plan['sources'].strip()}\n")

    lines.append(f"🎵 Background Music Attribution:\n{sub_info['bgm_credit']}\n")
    hashtags = " ".join(
        h if h.startswith("#") else f"#{h}" for h in (plan.get("hashtags") or []) if h.strip()
    )
    if hashtags:
        lines.append(hashtags)
    return "\n".join(lines).strip()


def _write_step_summary(markdown_text: str) -> None:
    summary_file = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_file:
        with Path(summary_file).open("a", encoding="utf-8") as fh:
            fh.write(markdown_text + "\n")


def _decide_run_kinds(
    video_type: str,
    today_ist: Any,
    custom_topic: str,
    today_videos: list[dict[str, Any]] | None = None,
    force: bool = False,
) -> list[str]:
    if video_type != "auto":
        return [video_type]
    if custom_topic.strip():
        return ["short"]

    vids = today_videos or []
    is_sunday = today_ist.weekday() == 6
    has_short = any(v.get("format") == "short" for v in vids)
    has_long = any(v.get("format") == "long" for v in vids)
    if is_sunday:
        if force and has_short and has_long:
            return ["short", "long"]
        missing: list[str] = []
        if not has_short:
            missing.append("short")
        if not has_long:
            missing.append("long")
        return missing

    if has_short and not force:
        return []
    return ["short"]


def _pick_sunday_long_publish_at(today_ist: Any, short_publish_at: str) -> str:
    now_ist = datetime.now(IST)
    min_valid = now_ist + timedelta(minutes=35)
    try:
        short_dt = datetime.fromisoformat(short_publish_at).astimezone(IST)
    except Exception:
        short_dt = now_ist + timedelta(hours=4)

    morning_long = datetime(today_ist.year, today_ist.month, today_ist.day, 11, 0, 0, tzinfo=IST)
    if morning_long >= min_valid and abs((short_dt - morning_long).total_seconds()) >= 5400:
        return morning_long.isoformat(timespec="seconds")

    evening_long = short_dt + timedelta(hours=2)
    if evening_long >= min_valid and evening_long.date() == today_ist:
        return evening_long.isoformat(timespec="seconds")

    afternoon_long = short_dt - timedelta(hours=2)
    if afternoon_long >= min_valid:
        return afternoon_long.isoformat(timespec="seconds")

    return max(min_valid, short_dt + timedelta(minutes=90)).isoformat(timespec="seconds")


def _produce_single_episode(
    kind: str,
    api_key: str,
    known_titles: list[str],
    history: list[dict[str, Any]],
    args: argparse.Namespace,
    yt_client: YouTubeClient | None,
    sched_status: ScheduleStatus | None,
    publish_at_override: str = "",
    viral_hits: list[str] | None = None,
    performance_brief: dict[str, Any] | None = None,
    posted_comments: list[str] | None = None,
) -> list[str]:
    profile = load_render_profile(kind, getattr(args, "target_duration", ""))
    print(
        f"PRODUCER_START: type={profile.kind} | beats={profile.target_beats} | "
        f"target_dur={profile.target_min_sec or 'default'}-{profile.target_max_sec or 'default'}s | "
        f"known_titles={len(known_titles)} | dry_run={args.dry_run}"
    )
    plan = generate_episode_plan(
        api_key,
        profile,
        known_titles,
        custom_topic=args.topic,
        viral_hits=viral_hits,
        performance_brief=performance_brief,
        custom_prompt=getattr(args, "custom_prompt", ""),
    )
    slug = "".join(ch if ch.isalnum() or ch in "-_" else "-" for ch in plan["slug"].lower()).strip("-") or "auto-episode"

    work_dir = ROOT_DIR / "build_tmp" / slug
    out_dir = ROOT_DIR / "output"
    if work_dir.exists():
        shutil.rmtree(work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    out_dir.mkdir(parents=True, exist_ok=True)

    video_out = out_dir / f"{slug}.mp4"
    srt_out = out_dir / f"{slug}.srt"
    ass_out = work_dir / f"{slug}.ass"
    thumb_out = out_dir / f"{slug}-thumb.jpg"
    desc_out = out_dir / f"{slug}-desc.txt"
    meta_out = out_dir / f"{slug}-metadata.json"

    print(f"TOPIC_SELECTED: {plan['title']} ({slug})")
    n_lang = getattr(args, "resolved_notify_lang", "hi")
    _report_cf_progress(
        stage="script_ready",
        stage_label="AI Script & Scene Plan Ready",
        percent=12,
        title=plan["title"],
        video_type=profile.kind,
        detail=f"{len(plan.get('beats') or [])} beats planned",
        completed_stages=["Setup", "AI Script & Plan"],
        remaining_stages=["HD Voiceover", "Subtitles", "Visuals & AI Images", "Audio Mix", "MP4 Render & QA", "Publish"],
        notify_lang=n_lang,
    )
    target_pub_preview = (
        publish_at_override.strip()
        or (
            sched_status.recommended_publish_at
            if sched_status is not None
            else (args.publish_at.strip() or (datetime.now(IST) + timedelta(hours=4)).isoformat(timespec="seconds"))
        )
    )
    if not args.dry_run or getattr(args, "send_to_telegram", False):
        start_msg = format_episode_started_message(
            {
                "video_type": profile.kind,
                "title": plan["title"],
                "trend_source": plan.get("trend_source") or "AI trend analysis",
                "beat_count": len(plan.get("beats") or []),
                "publish_at": target_pub_preview,
                "topic_summary": plan.get("topic_summary") or "",
            },
            lang=getattr(args, "resolved_notify_lang", "hi"),
        )
        send_notifications(
            start_msg,
            event="episode_started",
            metadata={
                "slug": slug,
                "title": plan["title"],
                "dry_run": bool(args.dry_run),
            },
        )
    print("STAGE_1_TTS: synthesizing Hindi narration...")
    beat_records = synthesize_beats(api_key, plan["beats"], work_dir)
    _report_cf_progress(
        stage="tts_done",
        stage_label="HD Hindi Voiceover Complete",
        percent=28,
        title=plan["title"],
        video_type=profile.kind,
        detail=f"{len(beat_records)} voice beats ready",
        completed_stages=["AI Script & Plan", "HD Voiceover"],
        remaining_stages=["Subtitles", "Visuals & AI Images", "Audio Mix", "MP4 Render & QA", "Publish"],
        notify_lang=n_lang,
    )
    print("STAGE_2_SUBS: building aligned Hindi subtitles...")
    sub_info = build_dialogue_and_subtitles(
        api_key=api_key,
        beat_records=beat_records,
        profile=profile,
        work_dir=work_dir,
        srt_out_path=srt_out,
        ass_out_path=ass_out,
        hook_badge_text=str(plan.get("topic_summary") or plan.get("title") or ""),
    )
    _report_cf_progress(
        stage="subs_done",
        stage_label="Subtitles Synchronized",
        percent=40,
        title=plan["title"],
        video_type=profile.kind,
        detail=f"{sub_info.get('cue_count', 0)} aligned cues",
        completed_stages=["AI Script & Plan", "HD Voiceover", "Subtitles"],
        remaining_stages=["Visuals & AI Images", "Audio Mix", "MP4 Render & QA", "Publish"],
        notify_lang=n_lang,
    )
    print("STAGE_3_MEDIA: downloading visuals/BGM/SFX & rendering plates...")
    media_assets = prepare_media_and_audio_assets(
        plan=plan,
        beat_timeline=sub_info["timeline"],
        profile=profile,
        work_dir=work_dir,
        thumb_out_path=thumb_out,
        force_download_bgm=args.auto_bgm,
    )
    _report_cf_progress(
        stage="media_done",
        stage_label="Visuals, B-Roll & Cloudflare AI Images Ready",
        percent=64,
        title=plan["title"],
        video_type=profile.kind,
        detail=f"{len(media_assets.get('beat_visuals') or {})} scene assets prepared",
        completed_stages=["AI Script & Plan", "HD Voiceover", "Subtitles", "Visuals & AI Images"],
        remaining_stages=["Audio Mix", "MP4 Render & QA", "Publish"],
        notify_lang=n_lang,
    )
    print("STAGE_4_MIX: mixing master dialogue + ducked BGM + SFX...")
    final_audio_path = work_dir / "final_audio.wav"
    mix_master_audio(
        master_dialogue=Path(sub_info["master_dialogue"]),
        bgm_path=Path(media_assets["bgm_path"]),
        sfx_events=media_assets["sfx_events"],
        final_audio_out=final_audio_path,
    )
    _report_cf_progress(
        stage="audio_mix_done",
        stage_label="Broadcast Audio Mastered",
        percent=74,
        title=plan["title"],
        video_type=profile.kind,
        detail="HD audio & BGM mix ready",
        completed_stages=["AI Script & Plan", "HD Voiceover", "Subtitles", "Visuals & AI Images", "Audio Mix"],
        remaining_stages=["MP4 Render & QA", "Publish"],
        notify_lang=n_lang,
    )
    sub_info["bgm_credit"] = media_assets["bgm_credit"]
    max_render_attempts = 3
    qa_report: dict[str, Any] = {}
    for render_attempt in range(1, max_render_attempts + 1):
        print(
            f"STAGE_5_VIDEO (attempt {render_attempt}/{max_render_attempts}): "
            "rendering final MP4 segments & burning subtitles..."
        )
        qa_report = render_final_video(
            beat_timeline=sub_info["timeline"],
            beat_visuals=media_assets["beat_visuals"],
            final_audio=final_audio_path,
            ass_path=ass_out,
            profile=profile,
            work_dir=work_dir,
            video_out_path=video_out,
            beat_visual_sequences=media_assets.get("beat_visual_sequences"),
        )
        print("STAGE_6_VERIFY: auditing rendered MP4 frame-by-frame, audio continuity & broadcast specs...")
        frame_qa = verify_rendered_video(
            video_out_path=video_out,
            expected_audio_dur=float(qa_report["audio_duration_sec"]),
            beat_timeline=sub_info["timeline"],
            profile=profile,
            work_dir=work_dir,
            shot_count=int(qa_report.get("shot_count", 0)),
        )
        qa_report["frame_qa"] = frame_qa
        if frame_qa.get("overall_qa_ok"):
            _report_cf_progress(
                stage="qa_verified",
                stage_label="MP4 Rendered & Broadcast QA Passed",
                percent=90,
                title=plan["title"],
                video_type=profile.kind,
                detail=f"{qa_report.get('duration_sec', '-')}s MP4 ready",
                completed_stages=["AI Script & Plan", "HD Voiceover", "Subtitles", "Visuals & AI Images", "Audio Mix", "MP4 Render & QA"],
                remaining_stages=["YouTube / Telegram Delivery"],
                notify_lang=n_lang,
            )
            break
        print(f"VIDEO_QA_REPAIR_TRIGGERED (attempt {render_attempt}): {frame_qa['issues']}")
        if render_attempt == max_render_attempts:
            raise RuntimeError(
                f"Video failed broadcast audio/frame QA after {max_render_attempts} attempts: {frame_qa['issues']}"
            )
        bad_audio = list(frame_qa.get("bad_audio_beats") or [])
        if bad_audio or not frame_qa.get("audio_qa_ok", True):
            repair_audio_ids = bad_audio or [str(b["id"]) for b in beat_records[-2:]]
            re_synthesize_beats_fallback(beat_records, repair_audio_ids)
            sub_info = build_dialogue_and_subtitles(
                api_key=api_key,
                beat_records=beat_records,
                profile=profile,
                work_dir=work_dir,
                srt_out_path=srt_out,
                ass_out_path=ass_out,
                hook_badge_text=str(plan.get("topic_summary") or plan.get("title") or ""),
                skip_transcribe_existing=True,
            )
            mix_master_audio(
                master_dialogue=Path(sub_info["master_dialogue"]),
                bgm_path=Path(media_assets["bgm_path"]),
                sfx_events=media_assets["sfx_events"],
                final_audio_out=final_audio_path,
            )
            sub_info["bgm_credit"] = media_assets["bgm_credit"]
        target_beats = list(frame_qa.get("bad_beats") or [])
        if not target_beats and not frame_qa.get("frame_qa_ok", True):
            target_beats = [sub_info["timeline"][-1]["id"]]
        if target_beats:
            repair_bad_beat_visuals(
                bad_beat_ids=target_beats,
                plan=plan,
                media_assets=media_assets,
                profile=profile,
                work_dir=work_dir,
                attempt=render_attempt,
            )

    description = _build_description(plan, sub_info, is_long=(profile.kind == "long"))
    desc_out.write_text(description, encoding="utf-8")

    publish_now_flag = bool(getattr(args, "publish_now", False) or str(publish_at_override or args.publish_at).strip().lower() == "now")
    publish_at = (
        "now"
        if publish_now_flag
        else (
            publish_at_override.strip()
            or (
                sched_status.recommended_publish_at
                if sched_status is not None
                else (args.publish_at.strip() or (datetime.now(IST) + timedelta(hours=4)).isoformat(timespec="seconds"))
            )
        )
    )
    meta_payload = {
        "title": plan["title"],
        "slug": slug,
        "video_type": profile.kind,
        "publish_at": publish_at,
        "viral_source": sched_status.viral_source if sched_status else "offline",
        "topic_summary": plan.get("topic_summary", ""),
        "description": description,
        "tags": plan.get("tags", []),
        "hashtags": plan.get("hashtags", []),
        "key_points": plan.get("key_points", []),
        "sources": plan.get("sources", []),
        "engagement_comment": plan.get("engagement_comment", ""),
        "bgm_id": plan.get("bgm_id", ""),
        "trend_source": plan.get("trend_source", ""),
        "thumbnail": plan.get("thumbnail", {}),
        "dry_run": bool(args.dry_run),
        "target_duration_sec": getattr(args, "target_duration", ""),
        "qa": qa_report,
        "cues": sub_info["cue_count"],
    }
    meta_out.write_text(json.dumps(meta_payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    upload_result: dict[str, Any] | None = None
    upload_status = "dry_run"

    if not args.dry_run and yt_client is not None:
        try:
            upload_result = yt_client.upload_and_schedule(
                video_path=video_out,
                title=plan["title"],
                description=description,
                tags=plan.get("tags", []),
                publish_at=publish_at,
                caption_path=srt_out,
                thumbnail_path=thumb_out,
                publish_now=publish_now_flag,
            )
            upload_status = "public" if upload_result.get("published_immediately") else "scheduled"
            print(f"YOUTUBE_{'PUBLISHED_NOW' if upload_status == 'public' else 'SCHEDULED'}_OK: {upload_result['url']} @ {upload_result['publish_at']}")
        except UploadLimitExceededError as exc:
            upload_status = "upload_limit_exceeded"
            print(f"YOUTUBE_LIMIT_WARNING: {exc}")

    if plan["title"] not in known_titles:
        known_titles.append(plan["title"])

    if upload_status in ("scheduled", "public", "upload_limit_exceeded"):
        history.append(
            {
                "slug": slug,
                "title": plan["title"],
                "video_type": profile.kind,
                "publish_at": upload_result["publish_at"] if upload_result else publish_at,
                "status": upload_status,
                "video_id": upload_result["video_id"] if upload_result else "",
                "engagement_comment": str(plan.get("engagement_comment") or "").strip(),
                "comment_posted": False,
                "created_at": datetime.now(IST).isoformat(timespec="seconds"),
            }
        )
        _save_topic_history(history)

    shutil.rmtree(work_dir, ignore_errors=True)

    if getattr(args, "send_to_telegram", False):
        th_info = plan.get("thumbnail") or {}
        thumb_title = " | ".join(
            [str(x).strip() for x in (th_info.get("headline_top"), th_info.get("headline_bottom"), th_info.get("sub_banner")) if str(x or "").strip()]
        )
        send_telegram_video(
            video_out,
            caption=f"*{plan['title']}*\nFormat: {profile.kind.upper()} | Duration: {qa_report.get('duration_sec', '-')}s | Size: {qa_report.get('size_mb', '-')} MB",
            thumb_path=thumb_out,
            title=plan["title"],
            metadata={
                "slug": slug,
                "video_type": profile.kind,
                "topic_summary": str(plan.get("topic_summary") or ""),
                "description": description[:2800],
                "tags": list(plan.get("tags") or [])[:16],
                "hashtags": list(plan.get("hashtags") or [])[:8],
                "key_points": list(plan.get("key_points") or [])[:8],
                "sources": list(plan.get("sources") or [])[:6],
                "engagement_comment": str(plan.get("engagement_comment") or ""),
                "bgm_id": str(plan.get("bgm_id") or ""),
                "trend_source": str(plan.get("trend_source") or ""),
                "thumbnail_title": thumb_title,
                "duration_sec": qa_report.get("duration_sec"),
                "size_mb": qa_report.get("size_mb"),
                "shot_count": qa_report.get("shot_count", 0),
                "video_clip_shots": qa_report.get("video_clip_shots", 0),
                "cues": sub_info.get("cue_count", 0),
                "lufs": frame_qa.get("lufs"),
                "true_peak_db": frame_qa.get("true_peak_db"),
                "avg_luma": frame_qa.get("avg_luma"),
                "dry_run": bool(args.dry_run),
                "target_duration_sec": getattr(args, "target_duration", ""),
            },
        )

    if upload_status in ("scheduled", "public"):
        for produced_file in (video_out, srt_out, thumb_out, desc_out, meta_out):
            produced_file.unlink(missing_ok=True)
        try:
            if out_dir.exists() and not any(out_dir.iterdir()):
                out_dir.rmdir()
        except OSError:
            pass
        print("OUTPUT_CLEANUP_OK: deleted produced output files after successful YouTube upload.")

    frame_qa = qa_report.get("frame_qa") or {}
    prod_msg = format_production_message(
        {
            "status": upload_status,
            "video_type": profile.kind,
            "title": plan["title"],
            "publish_at": upload_result["publish_at"] if upload_result else publish_at,
            "url": upload_result["url"] if upload_result else "",
            "duration_sec": qa_report.get("duration_sec", "-"),
            "lufs": frame_qa.get("lufs", "-"),
            "true_peak_db": frame_qa.get("true_peak_db", "-"),
            "video_clip_shots": qa_report.get("video_clip_shots", 0),
            "shot_count": qa_report.get("shot_count", 0),
            "posted_comments": posted_comments or [],
        },
        lang=getattr(args, "resolved_notify_lang", "hi"),
    )
    send_notifications(
        prod_msg,
        event=f"episode_{upload_status}",
        metadata={
            "slug": slug,
            "title": plan["title"],
            "dry_run": bool(args.dry_run),
        },
    )
    _report_cf_progress(
        stage="completed",
        stage_label="Pipeline Completed",
        percent=100,
        title=plan["title"],
        video_type=profile.kind,
        detail=f"Status: {upload_status}",
        completed_stages=["AI Script & Plan", "HD Voiceover", "Subtitles", "Visuals & AI Images", "Audio Mix", "MP4 Render & QA", "Delivery"],
        remaining_stages=[],
        notify_lang=n_lang,
    )

    summary_lines = [
        f"## Steps of Tomorrow — Auto Producer ({profile.kind.upper()})",
        f"- **Title:** {plan['title']}",
        f"- **Trend Strategy:** `{plan.get('trend_source') or 'trending+channel-viral'}`",
        f"- **Duration / Size:** {qa_report['duration_sec']}s · {qa_report['size_mb']} MB · {sub_info['cue_count']} Hindi cues · {qa_report.get('shot_count', 0)} visual cuts ({qa_report.get('video_clip_shots', 0)} stock video clips)",
        f"- **Broadcast & Frame QA:** `{frame_qa.get('frames_checked', 0)}` frames (`min_luma={frame_qa.get('min_luma')}`, `avg_luma={frame_qa.get('avg_luma')}`) · `{frame_qa.get('lufs')} LUFS` · `TP={frame_qa.get('true_peak_db')}dBTP` · `min_beat_rms={frame_qa.get('min_beat_rms_db')}dB`",
        f"- **Status:** `{upload_status}`",
    ]
    if sched_status:
        summary_lines.append(f"- **Viral Time Strategy:** `{sched_status.viral_source}`")
    if upload_result:
        summary_lines.extend(
            [
                f"- **YouTube URL:** {upload_result['url']}",
                f"- **Scheduled Publish (IST):** `{upload_result['publish_at']}`",
                f"- **Captions / Thumbnail:** `{upload_result['caption_status']}` / `{upload_result['thumbnail_status']}`",
                "- **Repo & Artifact Cleanup:** Local `output/` video files deleted after successful upload (nothing saved in repo or public artifacts).",
            ]
        )
    elif upload_status == "upload_limit_exceeded":
        summary_lines.append(
            "- **Action Needed:** YouTube 24h upload limit reached; rendered files are attached in the workflow Artifacts."
        )
    return summary_lines


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(line_buffering=True)
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(line_buffering=True)
    parser = argparse.ArgumentParser(description="Steps of Tomorrow daily schedule check & auto producer.")
    parser.add_argument("--type", choices=["auto", "short", "long"], default=os.environ.get("VIDEO_TYPE", "auto"))
    parser.add_argument("--topic", default=os.environ.get("CUSTOM_TOPIC", ""))
    parser.add_argument("--target-duration", default=os.environ.get("TARGET_DURATION_SEC", ""))
    parser.add_argument("--custom-prompt", default=os.environ.get("CUSTOM_PROMPT", ""))
    parser.add_argument("--publish-at", default=os.environ.get("PUBLISH_AT", ""))
    parser.add_argument("--viral-time", default=os.environ.get("VIRAL_TIME_IST", "auto"))
    parser.add_argument(
        "--buffer-hours",
        type=float,
        default=float(os.environ.get("BUFFER_HOURS", "0") or "0"),
    )
    parser.add_argument(
        "--force",
        action="store_true",
        default=os.environ.get("FORCE_RUN", "false").strip().lower() == "true",
    )
    parser.add_argument(
        "--auto-bgm",
        action="store_true",
        default=os.environ.get("AUTO_DOWNLOAD_BGM", "false").strip().lower() == "true",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        default=os.environ.get("DRY_RUN", "false").strip().lower() == "true",
    )
    parser.add_argument(
        "--publish-now",
        action="store_true",
        default=os.environ.get("PUBLISH_NOW", "false").strip().lower() == "true",
    )
    parser.add_argument(
        "--send-to-telegram",
        action="store_true",
        default=os.environ.get("SEND_TO_TELEGRAM", "false").strip().lower() == "true",
    )
    parser.add_argument(
        "--notify-lang",
        choices=["auto", "en", "hi"],
        default=(os.environ.get("NOTIFY_LANG", "auto").strip().lower() or "auto"),
    )
    parser.add_argument(
        "--audit-only",
        action="store_true",
        default=os.environ.get("AUDIT_ONLY", "false").strip().lower() == "true",
    )
    parser.add_argument(
        "--night-summary",
        action="store_true",
        default=os.environ.get("NIGHT_SUMMARY", "false").strip().lower() == "true",
    )
    args = parser.parse_args()

    if args.audit_only:
        from .self_audit import run_self_audit

        has_yt_creds_audit = all(
            os.environ.get(k, "").strip() for k in ("YT_CLIENT_ID", "YT_CLIENT_SECRET", "YT_REFRESH_TOKEN")
        )
        res = run_self_audit(check_youtube=has_yt_creds_audit)
        _write_step_summary(
            "\n".join(
                [
                    "## Steps of Tomorrow — Full Workflow Audit",
                    f"- **Synthetic Broadcast & Frame QA:** `overall_qa_ok={res['good_qa']['overall_qa_ok']}` (`{res['good_qa']['lufs']} LUFS`, `TP={res['good_qa']['true_peak_db']}dBTP`)",
                    f"- **Blackout Detector Catch:** `{res['black_qa']['issues']}`",
                    f"- **Voice Cutoff Detector Catch:** `{res['cut_qa']['bad_audio_beats']}`",
                    f"- **YouTube Live Check:** `{res['youtube']}`",
                ]
            )
        )
        return 0

    event_name = os.environ.get("GITHUB_EVENT_NAME", "").strip().lower()
    now_ist_entry = datetime.now(IST)
    # Fail-safe guard: never let dry_run or Telegram-only test previews upload publicly or privately to YouTube
    test_hint_text = f"{args.topic} {args.custom_prompt}".lower()
    if args.dry_run:
        args.publish_now = False
        args.publish_at = ""
    elif (
        args.send_to_telegram
        and not args.publish_now
        and not args.publish_at.strip()
        and event_name == "workflow_dispatch"
        and any(tok in test_hint_text for tok in ("test", "testing", "preview", "sample", "टेस्ट", "परीक्षण"))
    ):
        print("TEST_SAFETY_GUARD: Enforcing dry_run=True because request specifies test preview without YouTube publish.")
        args.dry_run = True
    is_night_summary = _should_run_night_summary(
        args.night_summary,
        event_name,
        now_ist_entry,
        force=args.force,
    )

    kr = configure_keyring(
        os.environ.get("GEMINI_API_KEY", ""),
        os.environ.get("GEMINI_API_KEY_BACKUP", ""),
        os.environ.get("LLAMA_API_KEY", ""),
    )
    if not kr.has_any_text and not is_night_summary:
        print(
            "ERROR: None of GEMINI_API_KEY, GEMINI_API_KEY_BACKUP, or LLAMA_API_KEY is set in environment/GitHub Secrets.",
            file=sys.stderr,
        )
        return 1
    if kr.has_any_text:
        print(f"GEMINI_KEYRING_READY: slots={kr.summary()} | auto_switch={'MAIN<->BACKUP' if kr.count > 1 else 'SINGLE'}")
        print(
            f"AI_KEYRING_READY: text_slots={kr.text_summary()} | "
            f"auto_switch={'MAIN<->BACKUP<->LLAMA' if kr.text_count >= 3 else ('DUAL' if kr.text_count == 2 else 'SINGLE')}"
        )
    api_key = kr.current_key() if kr.has_any else ""

    history = _load_topic_history()
    known_titles = [item.get("title", "") for item in history if item.get("title")]

    yt_client: YouTubeClient | None = None
    recent_videos: list[dict[str, Any]] = []
    sched_status: ScheduleStatus | None = None

    has_yt_creds = all(
        os.environ.get(k, "").strip() for k in ("YT_CLIENT_ID", "YT_CLIENT_SECRET", "YT_REFRESH_TOKEN")
    )

    viral_hits: list[str] = []
    perf_brief: dict[str, Any] | None = None
    yt_analytics: dict[str, Any] | None = None
    posted_comments: list[str] = []
    if not args.dry_run or has_yt_creds:
        yt_client = YouTubeClient(YouTubeCredentials.from_env())
        recent_videos = yt_client.list_recent_videos(max_results=45)
        ranked: list[tuple[int, str]] = []
        for v in recent_videos:
            t = (v.get("snippet") or {}).get("title")
            if t and t not in known_titles:
                known_titles.append(t)
            vc = int(((v.get("statistics") or {}).get("viewCount")) or 0)
            if t and vc > 0:
                ranked.append((vc, str(t)))
        ranked.sort(reverse=True)
        viral_hits = [f"{title} ({vc} views)" for vc, title in ranked[:5]]
        perf_brief = YouTubeClient.build_channel_performance_brief(recent_videos)
        print(f"PERF_BRIEF_OK: public={perf_brief['total_public']} | avg_views={perf_brief['avg_views']} | sweet_spot={perf_brief['best_short_duration_sec']}s")

        if not args.dry_run:
            posted_comments = yt_client.sync_pending_comments(recent_videos, history)
            if posted_comments:
                _save_topic_history(history)

        sched_status = yt_client.analyze_channel_schedule(
            recent_videos=recent_videos,
            viral_time_pref=args.viral_time,
            requested_publish_at=args.publish_at,
        )
        yt_analytics = fetch_channel_analytics_bundle(yt_client, days=28, today_ist=sched_status.today_ist)
        if yt_analytics.get("available"):
            title_map = {str(v.get("id") or ""): str((v.get("snippet") or {}).get("title") or "") for v in recent_videos}
            analytics_txt = format_analytics_prompt_context(yt_analytics, title_map)
            if analytics_txt:
                perf_brief["prompt_summary"] = f"{perf_brief['prompt_summary']}\n\n{analytics_txt}"
            s28 = yt_analytics.get("summary_28d") or {}
            print(
                f"YT_ANALYTICS_OK: 28d_views={int(s28.get('views') or 0)} | "
                f"watch_min={int(round(float(s28.get('estimatedMinutesWatched') or 0)))} | "
                f"avg_retention={round(float(s28.get('averageViewPercentage') or 0), 1)}%"
            )
        else:
            print(f"YT_ANALYTICS_INFO: {yt_analytics.get('error', 'unavailable')}")
        max_cov = str(sched_status.max_scheduled_date) if sched_status.max_scheduled_date else "none"
        print(
            f"SCHEDULE_CHECK: today={sched_status.today_ist} | today_covered={sched_status.today_covered} | "
            f"scheduled_until={max_cov} | viral_time={sched_status.viral_source} | "
            f"target_publish={sched_status.recommended_publish_at}"
        )

    today_ist = sched_status.today_ist if sched_status is not None else datetime.now(IST).date()
    today_vids = sched_status.today_videos if sched_status is not None else []
    notify_state = _load_notify_state()
    req_lang = str(getattr(args, "notify_lang", "auto") or "auto").strip().lower()
    active_lang = req_lang if req_lang in ("en", "hi") else str(notify_state.get("preferred_lang") or "hi")
    args.resolved_notify_lang = active_lang
    if req_lang in ("en", "hi") and req_lang != notify_state.get("preferred_lang"):
        _save_notify_state(preferred_lang=req_lang)
    today_key = str(today_ist)

    if is_night_summary:
        if event_name == "schedule" and not args.force and notify_state.get("last_night_date") == today_key:
            print(f"NIGHT_SUMMARY_ALREADY_SENT: {today_key}")
            return 0
        night_msg = format_night_summary_message(
            today_ist=today_ist,
            recent_videos=recent_videos,
            history=history,
            notify_state=notify_state,
            max_scheduled_date=sched_status.max_scheduled_date if sched_status else None,
            posted_comments_now=posted_comments,
            analytics=yt_analytics,
            lang=active_lang,
        )
        print(f"NIGHT_SUMMARY_DISPATCH:\n{night_msg}")
        if not args.dry_run:
            night_res = send_notifications(
                night_msg,
                event="night_summary",
                metadata={"date": today_key},
            )
            if night_res.get("sent") and (event_name == "schedule" or datetime.now(IST).hour >= 20):
                _save_notify_state(night_date=today_key, night_status="sent")
        _write_step_summary(f"## Night Daily Summary — `{today_key}`\n\n{night_msg}")
        return 0

    run_kinds = _decide_run_kinds(args.type, today_ist, args.topic, today_videos=today_vids, force=args.force)

    # Send daily morning Telegram schedule report once per IST day strictly inside the morning/daytime window
    # (>= 04:00 IST so post-midnight late-night runs between 00:00-03:59 IST never steal the 05:00 AM morning check)
    is_morning_window = 4 <= now_ist_entry.hour < 16
    if not args.dry_run and not args.force and not args.topic.strip() and is_morning_window:
        if notify_state.get("last_morning_date") != today_key:
            morning_msg = format_morning_schedule_message(
                today_ist=today_ist,
                today_videos=today_vids,
                run_kinds=run_kinds,
                max_scheduled_date=sched_status.max_scheduled_date if sched_status else None,
                viral_source=sched_status.viral_source if sched_status else "",
                target_publish_at=sched_status.recommended_publish_at if sched_status else "",
                lang=active_lang,
            )
            action_tag = "skip_covered" if not run_kinds else f"produce_{'_'.join(run_kinds)}"
            print(f"MORNING_REPORT_DISPATCH ({action_tag}):\n{morning_msg}")
            tg_morning = send_notifications(
                morning_msg,
                event=f"morning_{action_tag}",
                metadata={"date": today_key, "run_kinds": run_kinds},
            )
            if tg_morning.get("sent"):
                _save_notify_state(morning_date=today_key, morning_action=action_tag)
        else:
            print(f"MORNING_REPORT_ALREADY_SENT: {today_key} ({notify_state.get('last_action', '')})")

    if not run_kinds:
        covered_list = "\n".join(
            f"  - [{v.get('format', '?').upper()} | {v['mode']}] `{v['time_ist']}` — {v['title']}"
            for v in today_vids
        )
        print(f"SKIP_TODAY: All required videos for {today_ist} already scheduled/published. Taking no action.")
        _write_step_summary(
            "\n".join(
                [
                    f"## Daily 5:00 AM Check — `{today_ist}` (Skipped)",
                    f"- **Status:** Today is fully covered ({'Sunday Short+Long' if today_ist.weekday() == 6 else 'Weekday Short'}) — no new video needed.",
                    f"- **Channel Covered Until:** `{sched_status.max_scheduled_date if sched_status else 'none'}`",
                    f"- **Detected Viral Time:** `{sched_status.viral_source if sched_status else 'offline'}`",
                    "- **Today's Video(s):**",
                    covered_list,
                ]
            )
        )
        return 0

    if sched_status is not None and args.buffer_hours > 0 and not args.force and not args.publish_at.strip():
        now_ist = datetime.now(IST)
        viral_dt = datetime(
            sched_status.today_ist.year,
            sched_status.today_ist.month,
            sched_status.today_ist.day,
            sched_status.viral_hour_ist,
            sched_status.viral_minute_ist,
            0,
            tzinfo=IST,
        )
        earliest_start = viral_dt - timedelta(hours=args.buffer_hours)
        if now_ist < earliest_start:
            print(
                f"SKIP_BEFORE_BUFFER: Current IST {now_ist:%H:%M} is earlier than "
                f"{earliest_start:%H:%M} ({args.buffer_hours}h before viral time {viral_dt:%H:%M})."
            )
            return 0

    if args.type == "auto":
        if today_ist.weekday() == 6:
            print(f"SUNDAY_RULE_DECISION: {today_ist} -> missing/selected formats = {run_kinds} (existing today={len(today_vids)})")
        else:
            print(f"WEEKDAY_RULE: {today_ist} is {today_ist.strftime('%A')} -> generating {run_kinds}.")

    all_summary_lines: list[str] = []
    existing_short_iso = next(
        (str(v.get("publish_iso") or "") for v in today_vids if v.get("format") == "short" and v.get("publish_iso")),
        "",
    )
    short_pub_at = (
        existing_short_iso
        or (
            sched_status.recommended_publish_at
            if sched_status is not None
            else (args.publish_at.strip() or (datetime.now(IST) + timedelta(hours=4)).isoformat(timespec="seconds"))
        )
    )

    for idx, kind in enumerate(run_kinds):
        pub_override = ""
        if today_ist.weekday() == 6 and kind == "long" and not args.publish_at.strip() and not args.publish_now:
            pub_override = _pick_sunday_long_publish_at(today_ist, short_pub_at)
        ep_summary = _produce_single_episode(
            kind=kind,
            api_key=api_key,
            known_titles=known_titles,
            history=history,
            args=args,
            yt_client=yt_client,
            sched_status=sched_status,
            publish_at_override=pub_override,
            viral_hits=viral_hits,
            performance_brief=perf_brief,
            posted_comments=posted_comments,
        )
        if all_summary_lines:
            all_summary_lines.append("")
        all_summary_lines.extend(ep_summary)

    _write_step_summary("\n".join(all_summary_lines))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
