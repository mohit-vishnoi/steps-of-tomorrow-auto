"""Fast zero-quota self-audit verifying workflow invariants, Sunday dual rule, and audio/visual QA checks."""

from __future__ import annotations

import shutil
import sys
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from .config import (
    BGM_TRACKS,
    DEFAULT_TRANSITION_SFX_PATH,
    IST,
    LONG_IMAGES_PER_PHOTO_BEAT,
    LONG_PROFILE,
    ROOT_DIR,
    SHORT_IMAGES_PER_PHOTO_BEAT,
    SHORT_MAX_SECONDS,
    SHORT_MIN_SECONDS,
    SHORT_PROFILE,
)
from .gemini_pipeline import (
    _align_script_words,
    _build_karaoke_ass_line,
    _condition_beat_wav,
    _detect_subtitle_font,
    _measure_wav_rms_db,
    _parse_rss_titles,
    run_ffmpeg,
)
from .media_builder import (
    _build_mood_sfx_bank,
    _validate_audio_file,
    mix_master_audio,
    render_final_video,
    verify_rendered_video,
)
from .notifier import (
    _markdown_to_telegram_html,
    _record_notification_feed,
    format_episode_started_message,
    format_failure_message,
    format_morning_schedule_message,
    format_night_summary_message,
    format_production_message,
    send_notifications,
    send_telegram_notification,
    send_telegram_video,
)
from .run_pipeline import _decide_run_kinds, _pick_sunday_long_publish_at, _should_run_night_summary
from .self_heal import _humanize_failure_hindi
from .telegram_assistant import (
    _build_workflow_dispatch_inputs,
    _compute_today_decision_fields,
    build_assistant_system_instruction,
    execute_assistant_tool,
)
from .youtube_analytics import _parse_analytics_rows, fetch_channel_analytics_bundle, format_analytics_prompt_context, query_analytics_report
from .youtube_client import YouTubeClient, YouTubeCredentials


def _assert(cond: bool, msg: str) -> None:
    if not cond:
        raise AssertionError(f"AUDIT_ASSERT_FAILED: {msg}")


def run_self_audit(check_youtube: bool = False) -> dict[str, Any]:
    """Run deterministic config, audio conditioning, Sunday rule, and FFmpeg QA detection tests."""
    # 1. Config & bundled media asset invariants
    _assert(SHORT_PROFILE.ass_margin_v >= 500, f"Short marginV too low: {SHORT_PROFILE.ass_margin_v}")
    _assert(SHORT_PROFILE.ass_fontsize >= 70, f"Short caption fontsize too small: {SHORT_PROFILE.ass_fontsize}")
    _assert(LONG_PROFILE.ass_fontsize >= 64, f"Long caption fontsize too small: {LONG_PROFILE.ass_fontsize}")
    _assert(120.0 < SHORT_MIN_SECONDS < SHORT_MAX_SECONDS < 180.0, "Short bounds not strictly 2-3m")
    _assert(SHORT_IMAGES_PER_PHOTO_BEAT >= 2, "Shorts multi-image density < 2")
    _assert(LONG_IMAGES_PER_PHOTO_BEAT >= 3, "Long multi-image density < 3")
    _assert(DEFAULT_TRANSITION_SFX_PATH.exists(), f"Missing bundled SFX: {DEFAULT_TRANSITION_SFX_PATH}")
    for key, info in BGM_TRACKS.items():
        p = Path(str(info["path"]))
        _assert(p.exists(), f"Missing BGM track {key}: {p}")

    # 2. Sunday Dual Rule logic checks (Sunday -> short+long, Mon-Sat -> short only)
    sunday = date(2027, 1, 3)  # Sunday
    monday = date(2027, 1, 4)  # Monday
    _assert(sunday.weekday() == 6 and monday.weekday() == 0, "Weekday sanity check failed")
    _assert(_decide_run_kinds("auto", sunday, "") == ["short", "long"], "Sunday auto did not return short+long")
    _assert(
        _decide_run_kinds("auto", sunday, "", today_videos=[{"format": "short"}]) == ["long"],
        "Sunday with Short scheduled should produce only Long",
    )
    _assert(
        _decide_run_kinds("auto", sunday, "", today_videos=[{"format": "long"}]) == ["short"],
        "Sunday with Long scheduled should produce only Short",
    )
    _assert(
        _decide_run_kinds("auto", sunday, "", today_videos=[{"format": "short"}, {"format": "long"}]) == [],
        "Sunday with both Short+Long scheduled should skip",
    )
    _assert(_decide_run_kinds("auto", monday, "") == ["short"], "Monday auto did not return short only")
    _assert(_decide_run_kinds("auto", monday, "", today_videos=[{"format": "short"}]) == [], "Monday covered should skip")
    _assert(_decide_run_kinds("auto", monday, "", today_videos=[{"format": "long"}]) == ["short"], "Monday long-only should produce short")
    _assert(_decide_run_kinds("auto", sunday, "custom topic") == ["short"], "Custom topic auto should stay single")
    _assert(_decide_run_kinds("long", monday, "") == ["long"], "Explicit long override failed")
    sun_long_time = _pick_sunday_long_publish_at(sunday, "2027-01-03T18:15:00+05:30")
    _assert("T" in sun_long_time and "+05:30" in sun_long_time, f"Invalid Sunday long schedule: {sun_long_time}")

    # 2b. Trending RSS XML parser + Channel performance brief + Karaoke ASS + Morning Telegram scenarios
    sample_rss = "<rss><channel><item><title>Daily Search Trends</title></item><item><title>NASA Webb Exoplanet</title></item></channel></rss>"
    _assert(_parse_rss_titles(sample_rss) == ["NASA Webb Exoplanet"], "RSS trending parser failed")
    perf = YouTubeClient.build_channel_performance_brief(
        [
            {
                "id": "v1",
                "snippet": {"title": "Black Hole Mystery #Shorts", "publishedAt": "2026-12-23T11:30:00Z"},
                "status": {"privacyStatus": "public"},
                "statistics": {"viewCount": "1200", "likeCount": "30", "commentCount": "4"},
                "contentDetails": {"duration": "PT2M25S"},
            }
        ]
    )
    _assert(perf["total_public"] == 1 and perf["avg_views"] == 1200, f"Perf brief invalid: {perf}")
    karaoke_txt = _build_karaoke_ass_line(
        ["ज़रा", "सोचिए", "अगर", "तारा", "फट", "जाए"],
        [(0.1, 0.4), (0.4, 0.8), (0.8, 1.1), (1.1, 1.5), (1.5, 1.8), (1.8, 2.1)],
        0.1,
    )
    _assert(r"\kf" in karaoke_txt and r"\1c" in karaoke_txt and r"\blur" in karaoke_txt, f"Colorful karaoke ASS missing tags: {karaoke_txt}")
    def _has_emoji(txt: str) -> bool:
        return any(
            0x2600 <= ord(ch) <= 0x27BF or 0x1F300 <= ord(ch) <= 0x1FAFF or ord(ch) == 0xFE0F
            for ch in txt
        )

    prod_preview = format_production_message(
        {
            "status": "scheduled",
            "video_type": "short",
            "title": "Test",
            "publish_at": "2026-12-26T17:00:00+05:30",
            "duration_sec": 153.7,
        }
    )
    _assert(
        "Steps of Tomorrow" in prod_preview and "शॉर्ट वीडियो" in prod_preview and "2 मिनट 34 सेकंड" in prod_preview and callable(send_notifications),
        f"Notifier formatter invalid: {prod_preview}",
    )
    _assert(
        "<b>Steps</b> <code>ok</code>" in _markdown_to_telegram_html("**Steps** `ok` & more") and callable(send_telegram_notification),
        "Telegram HTML formatter invalid",
    )
    started_msg = format_episode_started_message(
        {"video_type": "short", "title": "Test Video", "beat_count": 6, "publish_at": "2027-01-04T17:00:00+05:30"}
    )
    _assert("निर्माण की शुरुआत" in started_msg and "शॉर्ट वीडियो" in started_msg and "शाम 5:00 बजे" in started_msg, f"Started message invalid: {started_msg}")
    sample_analytics = {
        "available": True,
        "period_days": 28,
        "summary_28d": {
            "views": 4100,
            "estimatedMinutesWatched": 1820,
            "averageViewDuration": 54,
            "averageViewPercentage": 61.5,
            "subscribersGained": 19,
            "subscribersLost": 2,
        },
        "summary_7d": {"views": 950, "estimatedMinutesWatched": 420, "averageViewPercentage": 64.0, "subscribersGained": 5},
        "top_videos": [{"video": "abc123", "views": 1200, "estimatedMinutesWatched": 510, "averageViewPercentage": 68.2}],
    }
    night_msg = format_night_summary_message(
        today_ist=monday,
        recent_videos=[],
        history=[{"created_at": "2027-01-04T05:10:00+05:30", "video_type": "short", "title": "Test", "status": "scheduled", "publish_at": "2027-01-04T17:00:00+05:30"}],
        notify_state={"last_morning_date": "2027-01-04", "last_action": "produce_short"},
        analytics=sample_analytics,
    )
    _assert("संपूर्ण दैनिक प्रगति रिपोर्ट" in night_msg and "5 जनवरी 2027" in night_msg and "4100" in night_msg, f"Night summary invalid: {night_msg}")
    fail_msg = format_failure_message("Test error detail", run_url="https://example.com")
    _assert("ध्यान दें" in fail_msg and "दिक्कत" in fail_msg, "Failure message invalid")
    _assert(_should_run_night_summary(False, "schedule", datetime(2027, 1, 4, 21, 13, tzinfo=IST)), "Night cron >= 20:00 should trigger night summary")
    _assert(not _should_run_night_summary(False, "schedule", datetime(2027, 1, 4, 5, 11, tzinfo=IST)), "Morning cron should NOT trigger night summary")
    _assert(not _should_run_night_summary(False, "workflow_dispatch", datetime(2027, 1, 4, 21, 15, tzinfo=IST)), "Manual evening dispatch without night_summary=true must NOT skip video production")
    _assert(_should_run_night_summary(True, "workflow_dispatch", datetime(2027, 1, 4, 11, 0, tzinfo=IST)), "Explicit night_summary flag must trigger night summary")
    m_skip = format_morning_schedule_message(monday, [{"format": "short", "time_ist": "2027-01-04 17:00 IST", "title": "S"}], [])
    m_both = format_morning_schedule_message(sunday, [], ["short", "long"])
    m_long = format_morning_schedule_message(sunday, [{"format": "short", "time_ist": "2027-01-03 18:15 IST", "title": "S"}], ["long"])
    m_short = format_morning_schedule_message(sunday, [{"format": "long", "time_ist": "2027-01-03 11:00 IST", "title": "L"}], ["short"])
    _assert("नहीं बनाया जाएगा" in m_skip and "एक नया शॉर्ट वीडियो और एक नया लॉन्ग वीडियो" in m_both, f"Morning Hindi skip/both failed: {m_skip} / {m_both}")
    _assert("केवल एक नया लॉन्ग वीडियो" in m_long and "केवल एक नया शॉर्ट वीडियो" in m_short, f"Morning Hindi single-gap failed: {m_long} / {m_short}")
    for sample_name, sample_txt in [
        ("prod_preview", prod_preview),
        ("started_msg", started_msg),
        ("night_msg", night_msg),
        ("fail_msg", fail_msg),
        ("m_skip", m_skip),
        ("m_both", m_both),
        ("m_long", m_long),
        ("m_short", m_short),
    ]:
        _assert(not _has_emoji(sample_txt), f"Unexpected emoji in {sample_name}: {sample_txt}")

    parsed_rows = _parse_analytics_rows({"columnHeaders": [{"name": "day"}, {"name": "views"}], "rows": [["2026-12-24", 350]]})
    _assert(parsed_rows == [{"day": "2026-12-24", "views": 350}], f"Analytics row parser invalid: {parsed_rows}")
    analytics_ctx = format_analytics_prompt_context(sample_analytics, {"abc123": "Sample Top Video"})
    _assert("Sample Top Video" in analytics_ctx and "61.5%" in analytics_ctx, f"Analytics context invalid: {analytics_ctx}")
    _assert(callable(query_analytics_report) and callable(_compute_today_decision_fields), "Analytics/assistant callables missing")
    wf_doc = execute_assistant_tool("inspect_workflow_file", {"path": "automation/config.py", "start_line": 1, "end_line": 30})
    _assert(wf_doc.get("ok") and "TEXT_MODELS" in str(wf_doc.get("content")), f"Workflow inspector failed: {wf_doc}")
    pub_now_preview = format_production_message(
        {
            "status": "public",
            "video_type": "short",
            "title": "Instant Test",
            "duration_sec": 140.0,
        }
    )
    _assert(
        "तुरंत सार्वजनिक" in pub_now_preview and not _has_emoji(pub_now_preview) and callable(send_telegram_video),
        f"Immediate public formatter invalid: {pub_now_preview}",
    )
    _assert(hasattr(YouTubeClient, "update_video_schedule_or_privacy"), "Missing YouTube schedule/privacy updater")
    wf_inputs = _build_workflow_dispatch_inputs({"video_type": "short", "dry_run": True, "topic": "Black Holes"})
    _assert(
        wf_inputs["dry_run"] == "true" and wf_inputs["force_run"] == "true" and wf_inputs["send_to_telegram"] == "true" and wf_inputs["video_type"] == "short",
        f"Workflow dispatch dry-run defaults invalid: {wf_inputs}",
    )
    wf_force_pub = _build_workflow_dispatch_inputs({"video_type": "short", "force_run": True, "publish_now": True})
    _assert(wf_force_pub["publish_now"] == "true" and wf_force_pub["send_to_telegram"] == "false", f"Immediate publish flags invalid: {wf_force_pub}")
    _assert((ROOT_DIR / "cloud" / "cloudflare_worker" / "worker.js").exists(), "Missing Cloudflare Worker worker.js")
    _assert((ROOT_DIR / "cloud" / "cloudflare_worker" / "wrangler.jsonc").exists(), "Missing Cloudflare Worker wrangler.jsonc")
    _assert("Steps of Tomorrow" in build_assistant_system_instruction() and callable(_compute_today_decision_fields), "Assistant prompt invalid")

    # Verify non-monotonic / out-of-order ASR fallback stays strictly monotonic and rejects invalid audio files
    aligned_spans = _align_script_words(
        ["कदम", "आगे", "बढ़ाओ", "सपने", "सच", "होंगे"],
        [
            {"text": "कदम", "start": 0.5, "end": 1.2},
            {"text": "बढ़ाओ", "start": 0.9, "end": 1.1},
            {"text": "होंगे", "start": 0.0, "end": 0.0},
        ],
        beat_dur=3.2,
    )
    _assert(len(aligned_spans) == 6, f"Aligned count mismatch: {aligned_spans}")
    for i in range(len(aligned_spans)):
        _assert(aligned_spans[i][1] > aligned_spans[i][0], f"Zero/negative span: {aligned_spans}")
        if i > 0:
            _assert(aligned_spans[i][0] >= aligned_spans[i - 1][1] - 1e-6, f"Non-monotonic alignment: {aligned_spans}")
    _assert("YouTube" in _humanize_failure_hindi("invalid_grant error"), "Failure humanizer invalid")
    _assert(not _has_emoji(_humanize_failure_hindi("Traceback: timeout occurred")), "Failure humanizer contained emoji")

    # 3. Audio conditioning no-cut preservation + broadcast mix + QA positive/negative verification
    audit_dir = ROOT_DIR / "build_tmp" / "_self_audit"
    if audit_dir.exists():
        shutil.rmtree(audit_dir, ignore_errors=True)
    audit_dir.mkdir(parents=True, exist_ok=True)
    try:
        bad_audio_file = audit_dir / "bad_audio.mp3"
        bad_audio_file.write_bytes(b"NOT_AN_AUDIO_FILE" * 100)
        _assert(not _validate_audio_file(bad_audio_file, 1.0, 60.0), "Corrupt audio file was not rejected")

        raw_tone = audit_dir / "tone_raw.wav"
        trim_tone = audit_dir / "tone_trim.wav"
        cond_tone = audit_dir / "tone_cond.wav"
        # 1.6s soft-tail voice-frequency test tone surrounded by brief leading/trailing silence
        run_ffmpeg(
            [
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1.6:sample_rate=24000",
                "-af",
                "afade=t=in:st=0:d=0.15,afade=t=out:st=1.2:d=0.4",
                "-ar",
                "24000",
                "-ac",
                "1",
                str(raw_tone),
            ]
        )
        cond_dur = _condition_beat_wav(raw_tone, trim_tone, cond_tone)
        _assert(cond_dur >= 1.45, f"Over-aggressive silenceremove clipped speech: {cond_dur:.2f}s")
        _assert(_measure_wav_rms_db(cond_tone) > -26.0, "Conditioned tone RMS unexpectedly quiet")

        # Broadcast audio mix with bundled transition SFX + True Peak limiter
        master_dlg = audit_dir / "master.wav"
        run_ffmpeg(
            [
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=320:duration=4.2:sample_rate=48000",
                "-ar",
                "48000",
                "-ac",
                "2",
                str(master_dlg),
            ]
        )
        sfx_bank = _build_mood_sfx_bank(audit_dir)
        for mood_k in ("whoosh", "boom", "tick", "rise"):
            _assert(mood_k in sfx_bank and sfx_bank[mood_k].exists(), f"Missing mood SFX: {mood_k}")

        mixed_wav = audit_dir / "mixed.wav"
        bgm_path = Path(str(BGM_TRACKS["lightless_dawn"]["path"]))
        mix_dur = mix_master_audio(
            master_dlg,
            bgm_path,
            [(1.2, sfx_bank["boom"]), (2.4, sfx_bank["tick"])],
            mixed_wav,
        )
        _assert(abs(mix_dur - 4.2) <= 0.15, f"Mixed audio duration mismatch: {mix_dur:.2f}s")

        # Synthetic 4.2s test ASS (with retention progress bar, HookBadge & Hindi text) & bright MP4 -> MUST PASS broadcast QA
        font_name = _detect_subtitle_font()
        ass_test = audit_dir / "test.ass"
        ass_test.write_text(
            "[Script Info]\nScriptType: v4.00+\nPlayResX: 360\nPlayResY: 640\n\n"
            "[V4+ Styles]\n"
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
            "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
            "Alignment, MarginL, MarginR, MarginV, Encoding\n"
            f"Style: Default,{font_name},24,&H00FFFFFF,&H0000FFFF,&H00000000,&H99040814,-1,0,0,0,100,100,0,0,1,2,1,2,20,20,170,1\n"
            f"Style: HookBadge,{font_name},18,&H0024BFFB,&H00FFFFFF,&H0028130B,&HCC28130B,-1,0,0,0,100,100,0,0,3,6,0,8,20,20,40,1\n"
            f"Style: ProgTrack,{font_name},20,&H55FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1\n"
            f"Style: ProgFill,{font_name},20,&H00F8BD38,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1\n\n"
            "[Events]\n"
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
            r"Dialogue: 2,0:00:00.00,0:00:04.20,ProgTrack,,0,0,0,,{\an7\pos(0,0)\p1}m 0 0 l 360 0 l 360 6 l 0 6{\p0}" + "\n"
            r"Dialogue: 3,0:00:00.00,0:00:04.20,ProgFill,,0,0,0,,{\an7\pos(0,0)\clip(0,0,1,6)\t(0,4200,\clip(0,0,360,6))\p1}m 0 0 l 360 0 l 360 6 l 0 6{\p0}" + "\n"
            r"Dialogue: 2,0:00:00.20,0:00:02.20,HookBadge,,0,0,0,,{\fad(120,180)}Steps of Tomorrow Audit" + "\n"
            f"Dialogue: 0,0:00:00.20,0:00:04.00,Default,,0,0,0,,{karaoke_txt}\n",
            encoding="utf-8",
        )
        # Keep Synthetic profile matching video test dimensions
        from dataclasses import replace

        test_prof = replace(SHORT_PROFILE, width=360, height=640, fps=24)
        timeline = [
            {"id": "beat_01", "start": 0.2, "end": 2.1},
            {"id": "beat_02", "start": 2.1, "end": 4.0},
        ]

        # Test rendering mixed motion MP4 B-roll + JPG photo + Karaoke ASS via render_final_video
        sample_clip = audit_dir / "sample_broll.mp4"
        sample_img = audit_dir / "sample_photo.jpg"
        run_ffmpeg(
            [
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=360x640:rate=24:duration=2.5",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                str(sample_clip),
            ]
        )
        run_ffmpeg(
            [
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=360x640:rate=1:duration=1",
                "-frames:v",
                "1",
                str(sample_img),
            ]
        )
        good_mp4 = audit_dir / "good.mp4"
        render_rep = render_final_video(
            beat_timeline=timeline,
            beat_visuals={"beat_01": sample_clip, "beat_02": sample_img},
            final_audio=mixed_wav,
            ass_path=ass_test,
            profile=test_prof,
            work_dir=audit_dir,
            video_out_path=good_mp4,
        )
        _assert(render_rep.get("video_clip_shots") == 1, f"Stock MP4 B-roll shot not counted: {render_rep}")
        good_qa = verify_rendered_video(
            good_mp4,
            expected_audio_dur=4.2,
            beat_timeline=timeline,
            profile=test_prof,
            work_dir=audit_dir,
            enforce_short_bounds=False,
        )
        _assert(good_qa["overall_qa_ok"], f"Clean broadcast sample failed audit: {good_qa}")

        # Negative test A: 1.5s Blackout injection in middle -> MUST FAIL frame QA
        black_mp4 = audit_dir / "blackout.mp4"
        run_ffmpeg(
            [
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=360x640:rate=24:duration=4.2",
                "-i",
                str(mixed_wav),
                "-vf",
                "drawbox=x=0:y=0:w=iw:h=ih:color=black@1.0:t=fill:enable='between(t,1.2,3.0)'",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-ar",
                "48000",
                "-shortest",
                str(black_mp4),
            ]
        )
        black_qa = verify_rendered_video(
            black_mp4,
            expected_audio_dur=4.2,
            beat_timeline=timeline,
            profile=test_prof,
            work_dir=audit_dir,
            enforce_short_bounds=False,
        )
        _assert(not black_qa["frame_qa_ok"], "Blackout detector failed to catch mid-video black frames")
        _assert(any("blackout" in x for x in black_qa["issues"]), f"Missing blackout issue: {black_qa['issues']}")

        # Negative test B: Dropped/cut voice on beat_02 -> MUST FAIL audio QA
        cut_mp4 = audit_dir / "voice_cut.mp4"
        run_ffmpeg(
            [
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=360x640:rate=24:duration=4.2",
                "-i",
                str(mixed_wav),
                "-af",
                "volume=enable='between(t,2.0,4.2)':volume=0",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-ar",
                "48000",
                "-shortest",
                str(cut_mp4),
            ]
        )
        cut_qa = verify_rendered_video(
            cut_mp4,
            expected_audio_dur=4.2,
            beat_timeline=timeline,
            profile=test_prof,
            work_dir=audit_dir,
            enforce_short_bounds=False,
        )
        _assert(not cut_qa["audio_qa_ok"], "Audio continuity verifier failed to catch dropped beat_02 dialogue")
        _assert("beat_02" in cut_qa["bad_audio_beats"], f"Did not flag beat_02: {cut_qa}")

        feed_test_path = audit_dir / "test_feed.json"
        feed_rows = _record_notification_feed("Steps of Tomorrow परीक्षण सूचना", event="audit_test", feed_path=feed_test_path)
        _assert(len(feed_rows) == 1 and feed_rows[0]["event"] == "audit_test" and feed_test_path.exists(), "Notification feed persistence failed")
        for web_file in ("index.html", "assistant.html", "create.html", "videos.html", "analytics.html", "activity.html", "settings.html", "theme-init.js", "styles.css", "app.js", "logo.png"):
            _assert((ROOT_DIR / "docs" / web_file).exists(), f"Missing GitHub Pages asset: docs/{web_file}")
        for page_name in ("index.html", "assistant.html", "create.html", "videos.html", "analytics.html", "activity.html", "settings.html"):
            pg_html = (ROOT_DIR / "docs" / page_name).read_text(encoding="utf-8")
            _assert(pg_html.count("<main") == 1, f"Expected strictly one <main> landmark in docs/{page_name}")
            for req_marker in ('lang="en"', 'class="skip-link"', 'aria-live="polite"', 'sr-live-announcer', 'aria-current="page"', 'id="workspace-heading"', 'data-theme-toggle', 'id="modal-root"'):
                _assert(req_marker in pg_html, f"Missing multi-page studio marker {req_marker} in docs/{page_name}")
            _assert(pg_html.index('id="sr-announcer"') > pg_html.index('</main>'), f"Live announcer must sit outside header after </main> in docs/{page_name}")
            for bad_trap in ('id="main-content" tabindex="-1"', 'role="tabpanel"', 'role="log"', 'role="feed"', 'backend-url-input', 'save-backend-btn', 'Backend Connection Settings'):
                _assert(bad_trap not in pg_html, f"Found TalkBack container trap or removed backend UI {bad_trap} in docs/{page_name}")
        _assert('scope="col"' in (ROOT_DIR / "docs" / "videos.html").read_text(encoding="utf-8"), "Missing table scope=col in docs/videos.html")
        styles_css = (ROOT_DIR / "docs" / "styles.css").read_text(encoding="utf-8")
        _assert("backdrop-filter:" not in styles_css and ".bg-orb" not in styles_css and '[data-theme="light"]' in styles_css, "Check light/dark theme or TalkBack overlay CSS in docs/styles.css")
        _assert("--sidebar-bg:" in styles_css and "--header-bg:" in styles_css and ".sr-live-announcer" in styles_css, "docs/styles.css missing sidebar/header tokens or .sr-live-announcer")
        cf_worker_js = (ROOT_DIR / "cloud" / "cloudflare_worker" / "worker.js").read_text(encoding="utf-8")
        cf_wrangler = (ROOT_DIR / "cloud" / "cloudflare_worker" / "wrangler.jsonc").read_text(encoding="utf-8")
        _assert('"binding": "AI"' in cf_wrangler and '"binding": "STUDIO_KV"' in cf_wrangler and '"binding": "DB"' in cf_wrangler and '"crons"' in cf_wrangler and '"traces"' in cf_wrangler, "wrangler.jsonc missing AI, STUDIO_KV, D1 DB, crons, or traces")
        for cf_marker in ("notify_lang", "LANGUAGE MIRRORING", "delete_test_video", "save_portal_prefs", "thumbnail_url", "video_details", "analytics_breakdown", "webhook_health", "preview_video_url", "GEMINI_API_KEY_BACKUP", "GEMMA4_CF_MODEL", "@cf/google/gemma-4-26b-a4b-it", "GROQ_DISABLED", "decideAndWriteAiTelegramMessage", "ai_telegram_compose", "getAiTextPool", "detectLlamaBackend", "askAiResearchAgent", "callCloudflareWorkersAiChat", "runCronProgressAndSync", "/pipeline_progress", "D1_DATABASE", "AI_GATEWAY", "CLOUDFLARE_AI_TEXT", "github_artifacts_deleted", "getConfigStatusMap", "generateWorkersAiImage", "/ai_image", "/telegram"):
            _assert(cf_marker in cf_worker_js, f"Cloudflare worker.js missing {cf_marker}")
        _assert((ROOT_DIR / "automation" / "export_snapshot.py").exists(), "Missing automation/export_snapshot.py")
        sync_wf = ROOT_DIR / ".github" / "workflows" / "sync-snapshot.yml"
        _assert(sync_wf.exists(), "Missing .github/workflows/sync-snapshot.yml")
        auto_wf_txt = (ROOT_DIR / ".github" / "workflows" / "auto-video.yml").read_text(encoding="utf-8")
        _assert("automation.export_snapshot" in auto_wf_txt and "studio_snapshot.json" in auto_wf_txt, "auto-video.yml missing studio_snapshot.json export step")
        kr_py = (ROOT_DIR / "automation" / "gemini_keyring.py").read_text(encoding="utf-8")
        _assert("GeminiKeyManager" in kr_py and "GEMINI_API_KEY_BACKUP" in kr_py and "GEMINI_KEY_SWITCH" in kr_py and "LLAMA_API_KEY" in kr_py and "AI_KEY_SWITCH" in kr_py and "call_llama_chat_completion" in kr_py, "gemini_keyring.py missing 3-way cyclic failover")
        from .gemini_keyring import GeminiKeyManager, detect_llama_provider
        km = GeminiKeyManager(primary_key="AIzaMainTest", backup_key="AIzaBakTest", llama_key="sk-or-testgemma")
        _assert(km.has_any and km.has_llama and km.has_any_text and km.text_count == 3, f"3-way keyring count wrong: {km.text_summary()}")
        _assert(km.current_text_label() == "MAIN", "Expected MAIN initial text slot")
        _assert(km.rotate_text_on_error("HTTP 429 resource_exhausted") and km.current_text_label() == "BACKUP", "Expected MAIN -> BACKUP rotation")
        _assert(km.rotate_text_on_error("HTTP 429 quota") and km.current_text_label() == "LLAMA", "Expected BACKUP -> LLAMA rotation")
        _assert(km.rotate_text_on_error("HTTP 429 rate_limit") and km.current_text_label() == "MAIN", "Expected LLAMA -> MAIN wrap rotation")
        km_groq = GeminiKeyManager(primary_key="AIzaMainTest", backup_key="", llama_key="gsk_shouldskip")
        _assert(not km_groq.has_llama and km_groq.text_count == 1, "Groq key must be skipped by policy")
        _assert(detect_llama_provider("gsk_abc")[0] == "disabled_groq" and detect_llama_provider("sk-or-abc")[0] == "openrouter" and detect_llama_provider("LLM|123")[0] == "meta", "Provider auto-detection mismatch")
        app_js = (ROOT_DIR / "docs" / "app.js").read_text(encoding="utf-8")
        _assert('https://steps-of-tomorrow-api.pwdmohitvishnoi.workers.dev' in app_js and 'aria-modal' in app_js and 'fetchTestVideoBlobChunked' in app_js and 'shouldSkipDomRewrite' in app_js and 'CONCURRENCY = 3' in app_js and 'getItemFileId' in app_js and 'res.answer || res.reply' in app_js and 'formatWorkflowInputsChips' in app_js and 'preview_video_url' in app_js and 'syncPublicGitHubTelemetry' in app_js and 'studio_snapshot.json' in app_js and '2500' in app_js and 'setAttribute("aria-hidden", "true")' in app_js, "docs/app.js missing Cloudflare Worker URL, transient speech auto-clear, or required controls")
        settings_html = (ROOT_DIR / "docs" / "settings.html").read_text(encoding="utf-8")
        _assert("settings-config-status" in settings_html and "open-password-modal-btn" in settings_html and "backup-llama-key-input" not in settings_html and "backup-gemini-key-input" not in settings_html and "backup-gh-pat-input" not in settings_html, "docs/settings.html still contains removed backup key inputs or missing security controls")
        for removed_js in ("script.google.com/macros", "backend-url-input", "save-backend-btn", "STORAGE_API_KEY", "updateBackendStatusHint", "backupGeminiKey", "backupLlamaKey", "backupGhPat", "callDirectBrowserAiFallback"):
            _assert(removed_js not in app_js, f"Found removed legacy JS marker in docs/app.js: {removed_js}")
        notifier_py = (ROOT_DIR / "automation" / "notifier.py").read_text(encoding="utf-8")
        _assert('"160k"' in notifier_py and '"48000"' in notifier_py and '_upload_preview_assets_to_github' in notifier_py, "notifier.py must preserve HD 160k/48kHz audio and direct GitHub release preview upload")
        gp_py = (ROOT_DIR / "automation" / "gemini_pipeline.py").read_text(encoding="utf-8")
        mb_py = (ROOT_DIR / "automation" / "media_builder.py").read_text(encoding="utf-8")
        rp_py = (ROOT_DIR / "automation" / "run_pipeline.py").read_text(encoding="utf-8")
        _assert((ROOT_DIR / "automation" / "skills" / "space_decoded_skill.md").exists(), "Missing automation/skills/space_decoded_skill.md")
        _assert("SKILL_FILE" in gp_py and "SPACE_BGM_KEYS" in gp_py and "SPACE_BGM_ONLY" in mb_py and "SAFETY_TAIL_SEC" in mb_py, "Pipeline missing Space Decoded Skill, space BGM lock, or 1.2s safety tail")
        _assert("start_threshold=-70dB" in gp_py and "afade=t=out" in gp_py and "_generate_json_with_failover" in gp_py and "use_ai_image" in gp_py and "ai_image_prompt" in gp_py and "visual_style_guide" in gp_py and "_try_cloudflare_ai_image" in mb_py and "ThreadPoolExecutor" in mb_py and "tail_clone_sec" in mb_py and "_report_cf_progress" in rp_py, "Pipeline missing tail fade, 3-way failover, Cloudflare AI image generation, parallel prefetch, or progress reporting")
        en_morning = format_morning_schedule_message(monday, [{"format": "short", "time_ist": "2027-01-04 17:00 IST", "title": "S"}], [], lang="en")
        en_prod = format_production_message({"status": "public", "video_type": "short", "title": "Space Fact", "duration_sec": 135}, lang="en")
        en_night = format_night_summary_message(today_ist=monday, recent_videos=[], history=[], analytics=sample_analytics, lang="en")
        _assert("Morning Schedule Report" in en_morning and "Published Immediately" in en_prod and "Night Daily Progress Report" in en_night, "English notification formatter check failed")
        for en_s in (en_morning, en_prod, en_night):
            _assert(not _has_emoji(en_s), f"Emoji found in English notification: {en_s}")
        wf_lang = _build_workflow_dispatch_inputs({"video_type": "short", "notify_lang": "en"})
        _assert(wf_lang["notify_lang"] == "en", f"notify_lang dispatch mismatch: {wf_lang}")

        yt_info: dict[str, Any] = {"checked": False}
        if check_youtube:
            yt = YouTubeClient(YouTubeCredentials.from_env())
            vids = yt.list_recent_videos(max_results=15)
            st = yt.analyze_channel_schedule(vids)
            an_bundle = fetch_channel_analytics_bundle(yt, days=28, today_ist=st.today_ist)
            _assert(an_bundle.get("available"), f"YouTube Analytics API live check failed: {an_bundle}")
            s28 = an_bundle.get("summary_28d") or {}
            yt_info = {
                "checked": True,
                "today_ist": str(st.today_ist),
                "today_covered": st.today_covered,
                "scheduled_until": str(st.max_scheduled_date),
                "viral_source": st.viral_source,
                "recent_count": len(vids),
                "analytics_28d_views": int(s28.get("views") or 0),
                "analytics_28d_watch_min": int(round(float(s28.get("estimatedMinutesWatched") or 0))),
            }
            print(f"AUDIT_YT_OK: {yt_info}")

        import os
        if (os.environ.get("AUDIT_ONLY", "").strip().lower() == "true" or "--ai-image" in sys.argv) and (
            os.environ.get("TELEGRAM_BOT_TOKEN", "").strip() or os.environ.get("GH_PAT", "").strip()
        ):
            from .media_builder import _try_cloudflare_ai_image

            cf_probe = audit_dir / "cf_ai_probe.jpg"
            cf_ok = _try_cloudflare_ai_image(
                "photorealistic Andromeda spiral galaxy nebula in deep space, astronomy telescope photo, crisp starfield",
                cf_probe,
                is_portrait=False,
                seed=42,
            )
            _assert(
                cf_ok and cf_probe.exists() and cf_probe.stat().st_size > 8000,
                f"Live Cloudflare Workers AI /ai_image probe failed: ok={cf_ok}",
            )
            print(f"AUDIT_CF_AI_OK: bytes={cf_probe.stat().st_size} path={cf_probe.name}")

        print(
            f"SELF_AUDIT_ALL_OK: clean_luma={good_qa['avg_luma']} | lufs={good_qa['lufs']} | "
            f"tp={good_qa['true_peak_db']}dBTP | blackout_caught={black_qa['issues']} | "
            f"voice_cut_caught={cut_qa['bad_audio_beats']}"
        )
        return {"good_qa": good_qa, "black_qa": black_qa, "cut_qa": cut_qa, "youtube": yt_info}
    finally:
        shutil.rmtree(audit_dir, ignore_errors=True)


if __name__ == "__main__":
    import os

    has_yt = all(os.environ.get(k, "").strip() for k in ("YT_CLIENT_ID", "YT_CLIENT_SECRET", "YT_REFRESH_TOKEN"))
    run_self_audit(check_youtube=("--youtube" in sys.argv or has_yt))
