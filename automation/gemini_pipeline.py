"""Gemini Interactions + Live WebSocket + Transcribe pipeline for Steps of Tomorrow."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import asyncio
import base64
import json
import math
import os
import re
import struct
import subprocess
import time
import wave
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import requests
import websockets
from google import genai

from .config import (
    BGM_TRACKS,
    LONG_PROFILE,
    SFX_MOODS,
    SHORT_MAX_SECONDS,
    SHORT_MAX_WORDS,
    SHORT_MIN_SECONDS,
    SHORT_MIN_WORDS,
    SHORT_PROFILE,
    SHORT_TARGET_MAX_WORDS,
    SHORT_TARGET_MIN_WORDS,
    SKILL_FILE,
    SPACE_BGM_KEYS,
    TEXT_MODELS,
    TRANSCRIBE_MODELS,
    TTS_LIVE_MODELS,
    TTS_LOCK_FALLBACK_VOICE,
    TTS_UNARY_MODELS,
    TTS_VOICE,
    RenderProfile,
    resolve_render_profile,
)
from .gemini_keyring import (
    GeminiKeyManager,
    call_llama_chat_completion,
    extract_json_object,
    get_keyring,
)

EPISODE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "slug": {"type": "string"},
        "title": {"type": "string"},
        "topic_summary": {"type": "string"},
        "trend_source": {"type": "string"},
        "visual_style_guide": {"type": "string"},
        "bgm_id": {"type": "string", "enum": [*list(BGM_TRACKS.keys()), "auto_download"]},
        "bgm_query": {"type": "string"},
        "description_intro": {"type": "string"},
        "key_points": {"type": "array", "items": {"type": "string"}},
        "sources": {"type": "string"},
        "tags": {"type": "array", "items": {"type": "string"}},
        "hashtags": {"type": "array", "items": {"type": "string"}},
        "engagement_comment": {"type": "string"},
        "thumbnail": {
            "type": "object",
            "properties": {
                "pill": {"type": "string"},
                "headline_top": {"type": "string"},
                "headline_bottom": {"type": "string"},
                "sub_banner": {"type": "string"},
                "bottom_callout": {"type": "string"},
                "image_query_primary": {"type": "string"},
                "image_query_secondary": {"type": "string"},
            },
            "required": [
                "pill",
                "headline_top",
                "headline_bottom",
                "sub_banner",
                "bottom_callout",
                "image_query_primary",
                "image_query_secondary",
            ],
        },
        "beats": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "role": {"type": "string"},
                    "chapter_title": {"type": "string"},
                    "hindi_narration": {"type": "string"},
                    "visual_kind": {"type": "string", "enum": ["image", "plate"]},
                    "video_query": {"type": "string"},
                    "image_query": {"type": "string"},
                    "use_ai_image": {"type": "boolean"},
                    "ai_image_prompt": {"type": "string"},
                    "extra_image_queries": {"type": "array", "items": {"type": "string"}},
                    "sfx_mood": {"type": "string", "enum": list(SFX_MOODS)},
                    "sfx_query": {"type": "string"},
                    "plate": {
                        "type": "object",
                        "properties": {
                            "tag": {"type": "string"},
                            "title": {"type": "string"},
                            "subtitle": {"type": "string"},
                            "accent": {"type": "string"},
                            "callout": {"type": "string"},
                            "stats": {
                                "type": "array",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "label": {"type": "string"},
                                        "value": {"type": "string"},
                                    },
                                    "required": ["label", "value"],
                                },
                            },
                        },
                        "required": ["tag", "title", "subtitle", "accent", "callout", "stats"],
                    },
                },
                "required": [
                    "id",
                    "role",
                    "chapter_title",
                    "hindi_narration",
                    "visual_kind",
                    "video_query",
                    "image_query",
                    "use_ai_image",
                    "ai_image_prompt",
                    "extra_image_queries",
                    "sfx_mood",
                    "sfx_query",
                    "plate",
                ],
            },
        },
        "endcard": {
            "type": "object",
            "properties": {
                "tagline": {"type": "string"},
                "cta": {"type": "string"},
                "items": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": {"type": "string"},
                            "desc": {"type": "string"},
                            "color": {"type": "string"},
                        },
                        "required": ["name", "desc", "color"],
                    },
                },
            },
            "required": ["tagline", "cta", "items"],
        },
    },
    "required": [
        "slug",
        "title",
        "topic_summary",
        "bgm_id",
        "bgm_query",
        "description_intro",
        "key_points",
        "sources",
        "tags",
        "hashtags",
        "engagement_comment",
        "thumbnail",
        "beats",
        "endcard",
    ],
}


def run_ffmpeg(args: list[str]) -> None:
    """Execute ffmpeg with one transient retry and raise a readable error on failure."""
    cmd = ["ffmpeg", "-nostdin", "-y", "-v", "error", *args]
    last_stderr = ""
    last_code = 1
    for attempt in range(2):
        proc = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        if proc.returncode == 0:
            return
        last_code = proc.returncode
        last_stderr = proc.stderr.strip()
        if attempt == 0:
            time.sleep(1.0)
    raise RuntimeError(f"ffmpeg failed ({last_code}): {last_stderr}")


def probe_duration(media_path: Path) -> float:
    """Return duration in seconds via ffprobe."""
    proc = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=nw=1:nk=1",
            str(media_path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return float(proc.stdout.strip())


def _get_genai_client(api_key: str) -> genai.Client:
    return genai.Client(
        api_key=api_key,
        http_options={
            "api_version": "v1beta",
            "timeout": 45_000,
            "retry_options": {"attempts": 1},
        },
    )


def _parse_rss_titles(xml_text: str, limit: int = 12) -> list[str]:
    titles: list[str] = []
    try:
        root = ET.fromstring(xml_text)
        for item in root.findall(".//item/title"):
            txt = (item.text or "").strip()
            if txt and txt.lower() not in ("daily search trends", "rss"):
                titles.append(txt)
                if len(titles) >= limit:
                    break
    except Exception:
        pass
    return titles


def fetch_trending_topics_context() -> dict[str, list[str]]:
    """Fetch live trending search/science/space topics across Google Trends, Wikimedia, and NASA/Science RSS."""
    headers = {"User-Agent": "StepsOfTomorrowAutoProducer/1.0"}
    signals: dict[str, list[str]] = {
        "google_trends_in": [],
        "wiki_hi": [],
        "wiki_en": [],
        "science_news": [],
    }

    try:
        r = requests.get("https://trends.google.com/trending/rss?geo=IN", headers=headers, timeout=6)
        if r.ok:
            signals["google_trends_in"] = _parse_rss_titles(r.text, limit=12)
    except Exception:
        pass

    now_utc = datetime.now(timezone.utc)
    for key, wiki_lang in (("wiki_hi", "hi.wikipedia"), ("wiki_en", "en.wikipedia")):
        for days_ago in (1, 2):
            if signals[key]:
                break
            day_path = (now_utc - timedelta(days=days_ago)).strftime("%Y/%m/%d")
            try:
                url = f"https://wikimedia.org/api/rest_v1/metrics/pageviews/top/{wiki_lang}/all-access/{day_path}"
                r = requests.get(url, headers=headers, timeout=6)
                if r.ok:
                    arts = (r.json().get("items") or [{}])[0].get("articles") or []
                    clean: list[str] = []
                    for a in arts:
                        t = str(a.get("article") or "").replace("_", " ").strip()
                        if not t or ":" in t or t.lower() in ("main page", "मुख्य पृष्ठ", "wikipedia"):
                            continue
                        clean.append(t)
                        if len(clean) >= 12:
                            break
                    signals[key] = clean
            except Exception:
                pass

    for feed_url in (
        "https://www.nasa.gov/news-release/feed/",
        "https://www.sciencedaily.com/rss/space_time.xml",
    ):
        if len(signals["science_news"]) >= 12:
            break
        try:
            r = requests.get(feed_url, headers=headers, timeout=6)
            if r.ok:
                signals["science_news"].extend(_parse_rss_titles(r.text, limit=6))
        except Exception:
            pass

    print(
        "TRENDING_SIGNALS_OK: "
        f"gtrends_in={len(signals['google_trends_in'])} | "
        f"wiki_hi={len(signals['wiki_hi'])} | wiki_en={len(signals['wiki_en'])} | "
        f"science={len(signals['science_news'])}"
    )
    return signals


def _is_fatal_auth_error(exc: Exception) -> bool:
    return GeminiKeyManager.is_fatal_auth_error(exc)


def _is_daily_quota_error(exc: Exception) -> bool:
    return GeminiKeyManager.is_daily_quota_error(exc)


def _normalize_episode_plan(plan: dict[str, Any], *, target_beats: int) -> dict[str, Any]:
    """Ensure required schema keys and defaults exist regardless of Gemini or Llama 4 backend."""
    out = dict(plan or {})
    if str(out.get("bgm_id", "")).strip() not in BGM_TRACKS and out.get("bgm_id") != "auto_download":
        out["bgm_id"] = "auto_download"
    out.setdefault("bgm_query", "cinematic dark ambient space")
    out.setdefault("trend_source", "Science & Space")
    out.setdefault(
        "visual_style_guide",
        "natural 35mm documentary realism, dramatic cinema lighting, authentic photographic grain, high detail, balanced contrast",
    )
    out.setdefault("description_intro", str(out.get("topic_summary") or out.get("title") or ""))
    out.setdefault("sources", "NASA / JPL / ESA / ISRO public scientific releases")
    if not isinstance(out.get("key_points"), list):
        out["key_points"] = []
    if not isinstance(out.get("tags"), list):
        out["tags"] = ["Steps of Tomorrow", "Space Facts Hindi", "Science Hindi"]
    if not isinstance(out.get("hashtags"), list):
        out["hashtags"] = ["#StepsOfTomorrow", "#SpaceFactsHindi"]
    out.setdefault("engagement_comment", "आपको इस रहस्य का सबसे चौंकाने वाला हिस्सा कौन सा लगा? कमेंट में बताइए!")

    thumb = out.get("thumbnail") if isinstance(out.get("thumbnail"), dict) else {}
    out["thumbnail"] = {
        "pill": str(thumb.get("pill") or "BREAKING MYSTERY"),
        "headline_top": str(thumb.get("headline_top") or "अंतरिक्ष का बड़ा राज़"),
        "headline_bottom": str(thumb.get("headline_bottom") or "सच चौंका देगा!"),
        "sub_banner": str(thumb.get("sub_banner") or "वैज्ञानिक भी रह गए दंग"),
        "bottom_callout": str(thumb.get("bottom_callout") or "पूरा सच जानें"),
        "image_query_primary": str(thumb.get("image_query_primary") or "deep space nebula planet photography"),
        "image_query_secondary": str(thumb.get("image_query_secondary") or "astronomy observatory night stars"),
    }

    endcard = out.get("endcard") if isinstance(out.get("endcard"), dict) else {}
    ec_items = endcard.get("items") if isinstance(endcard.get("items"), list) else []
    while len(ec_items) < 4:
        ec_items.append({"name": "Steps of Tomorrow", "desc": "Daily space & science stories", "color": "#38bdf8"})
    out["endcard"] = {
        "tagline": str(endcard.get("tagline") or "भविष्य के विज्ञान और अंतरिक्ष के अनसुलझे रहस्य"),
        "cta": str(endcard.get("cta") or "Subscribe to Steps of Tomorrow"),
        "items": ec_items[:4],
    }

    raw_beats = list(out.get("beats") or [])
    norm_beats: list[dict[str, Any]] = []
    for idx, b in enumerate(raw_beats):
        if not isinstance(b, dict):
            continue
        bid = str(b.get("id") or f"beat_{idx + 1:02d}").strip()
        if not re.match(r"^beat_\d{2}$", bid):
            bid = f"beat_{idx + 1:02d}"
        mood = str(b.get("sfx_mood") or "whoosh").strip().lower()
        if mood not in SFX_MOODS:
            mood = "whoosh"
        vkind = "plate" if str(b.get("visual_kind") or "").strip().lower() == "plate" else "image"
        plate = b.get("plate") if isinstance(b.get("plate"), dict) else {}
        stats = plate.get("stats") if isinstance(plate.get("stats"), list) else []
        while len(stats) < 3:
            stats.append({"label": "SIGNAL", "value": "VERIFIED"})
        norm_beats.append(
            {
                "id": bid,
                "role": str(b.get("role") or ("hook" if idx == 0 else "story")),
                "chapter_title": str(b.get("chapter_title") or f"अध्याय {idx + 1}"),
                "hindi_narration": str(b.get("hindi_narration") or "").strip(),
                "visual_kind": vkind,
                "video_query": str(b.get("video_query") or b.get("image_query") or "deep space galaxy stars"),
                "image_query": str(b.get("image_query") or "deep space stars photography"),
                "use_ai_image": bool(b.get("use_ai_image", False)),
                "ai_image_prompt": str(b.get("ai_image_prompt") or "").strip(),
                "extra_image_queries": list(b.get("extra_image_queries") or []),
                "sfx_mood": mood,
                "sfx_query": str(b.get("sfx_query") or ""),
                "plate": {
                    "tag": str(plate.get("tag") or f"CHAPTER {idx + 1}"),
                    "title": str(plate.get("title") or b.get("chapter_title") or "Cosmic Fact"),
                    "subtitle": str(plate.get("subtitle") or "Verified scientific data"),
                    "accent": str(plate.get("accent") or "#38bdf8"),
                    "callout": str(plate.get("callout") or "Steps of Tomorrow"),
                    "stats": stats[:3],
                },
            }
        )
    out["beats"] = norm_beats
    if len(norm_beats) != target_beats or len({b["id"] for b in norm_beats}) != target_beats:
        raise RuntimeError(f"Model returned {len(norm_beats)} beat(s) instead of required {target_beats}.")
    return out


def _generate_json_with_failover(
    kr: GeminiKeyManager,
    prompt: str,
    schema: dict[str, Any],
    *,
    stage_label: str = "text",
    normalizer: Any = None,
    max_passes: int = 2,
) -> tuple[dict[str, Any], str, str]:
    """Run structured JSON generation with cyclic mid-video failover across Gemini MAIN/BACKUP and Meta Llama 4."""
    if not kr.has_any_text:
        raise RuntimeError("No text generation API key configured (GEMINI_API_KEY, GEMINI_API_KEY_BACKUP, or LLAMA_API_KEY).")

    last_err: Exception | None = None
    schema_str = json.dumps(schema, ensure_ascii=False)
    for round_idx in range(max_passes):
        targets = kr.iter_text_targets(TEXT_MODELS)
        tried_pairs: set[tuple[str, str]] = set()
        for tgt in targets:
            pair = (tgt.slot_label, tgt.model)
            if pair in tried_pairs:
                continue
            tried_pairs.add(pair)
            try:
                print(
                    f"TEXT_MODEL_TRY: {tgt.model} "
                    f"(pass {round_idx + 1}, slot={tgt.slot_label}, provider={tgt.provider})"
                )
                if tgt.provider == "gemini":
                    client = kr.get_client_for_key(tgt.api_key, timeout_ms=90_000)
                    interaction = client.interactions.create(
                        model=tgt.model,
                        input=prompt,
                        generation_config={"thinking_level": "low"},
                        response_format={
                            "type": "text",
                            "mime_type": "application/json",
                            "schema": schema,
                        },
                        timeout=90.0,
                    )
                    parsed = extract_json_object(interaction.output_text or "")
                else:
                    sys_msg = (
                        "Return ONLY valid raw JSON matching this exact JSON Schema (no markdown fences, no commentary). "
                        "Keep Devanagari Hindi script purely natural and conversational where requested.\n"
                        f"JSON_SCHEMA:\n{schema_str}"
                    )
                    llama_res = call_llama_chat_completion(
                        api_key=tgt.api_key,
                        model=tgt.model,
                        base_url=tgt.base_url,
                        messages=[
                            {"role": "system", "content": sys_msg},
                            {"role": "user", "content": prompt},
                        ],
                        json_mode=True,
                        temperature=0.45,
                        timeout_sec=110.0,
                    )
                    parsed = extract_json_object(llama_res["text"])

                if not isinstance(parsed, dict):
                    raise RuntimeError(f"Expected JSON object from {tgt.model}, got {type(parsed).__name__}")
                if normalizer is not None:
                    parsed = normalizer(parsed)
                kr.activate_text_slot(tgt.slot_label)
                print(f"TEXT_MODEL_OK: {tgt.model} [{tgt.slot_label}]")
                return parsed, tgt.model, tgt.slot_label
            except Exception as exc:
                last_err = exc
                print(f"TEXT_MODEL_RETRY ({tgt.model} [{tgt.slot_label}]): {exc}")
                switched = kr.rotate_text_on_error(exc, reason=f"{stage_label}:{tgt.model}")
                if switched:
                    time.sleep(0.5)
                    continue
                if _is_fatal_auth_error(exc) and kr.text_count <= 1:
                    raise RuntimeError(f"API authentication/key error on {tgt.slot_label}: {exc}") from exc
                time.sleep(1.5)
        if round_idx + 1 < max_passes:
            print("TEXT_MODEL_COOLDOWN: waiting 10s before second multi-provider fallback pass...")
            time.sleep(10)
    raise RuntimeError(f"All text generation models failed across providers: {last_err}")


def generate_episode_plan(
    api_key: str,
    profile: RenderProfile,
    existing_titles: list[str],
    custom_topic: str = "",
    viral_hits: list[str] | None = None,
    performance_brief: dict[str, Any] | None = None,
    custom_prompt: str = "",
) -> dict[str, Any]:
    """Generate a complete Hindi viral/trending script, visual cues, and YouTube metadata JSON."""
    kr = get_keyring(primary_key=api_key)
    recent_block = "\n".join(f"- {t}" for t in existing_titles[:50]) or "- (none)"
    bgm_menu = "\n".join(f"- {k}: {v['mood']}" for k, v in BGM_TRACKS.items() if k in SPACE_BGM_KEYS)
    skill_text = ""
    try:
        if SKILL_FILE.exists():
            skill_text = SKILL_FILE.read_text(encoding="utf-8").strip()
    except Exception:
        skill_text = ""
    skill_block = (
        f"\n\nMANDATORY CHANNEL SKILL GUIDE (Space Decoded V2.0 Pro - 3D Space Edition):\n{skill_text}\n\n"
        "NON-NEGOTIABLE AUTONOMOUS CHANNEL OVERRIDES (ALWAYS APPLY):\n"
        "- AUTO-TOPIC SELECTION: NEVER ask the user to choose from a 1-10 menu. Automatically select the SINGLE strongest fresh Space/Universe/Astronomy/Astrophysics/NASA/ISRO topic.\n"
        "- STRICT NO-DUPLICATE RULE: NEVER pick any topic, planet mystery, mission, or title that matches or closely overlaps ANY video already uploaded/scheduled in ALREADY PUBLISHED / SCHEDULED VIDEOS below.\n"
        "- ALWAYS AI VOICEOVER: Assume HD AI Hindi voiceover (`hi-IN`) automatically; NEVER ask the user to upload their own voiceover.\n"
        "- SPACE FOLDER BGM ONLY: Always choose `bgm_id` strictly from our curated `audio/space/` tracks (`martian_cowboy` or `lightless_dawn`). Do NOT choose `auto_download` and do NOT omit background music.\n"
        "- VISUAL STYLE: Realistic 3D/cinematic space, planets, black holes, nebulae, spacecraft flybys, NASA/ISRO missions only. Zero cartoons, zero horror, zero user photos/talking heads/avatars.\n"
        "- NARRATION TONE: Dhruv Rathee style — calm, confident, analytical, conversational Hindi (e.g., 'आसान भाषा में समझें तो...', 'ज़रा सोचिए...', 'क्या आपने कभी सोचा है...').\n"
        "- DEFAULT DURATIONS & CUSTOM OVERRIDE: Default Shorts = 2 to 3 minutes; default Long-Form = 15 to 20 minutes. If a custom duration is requested via App, Website, or AI prompt, strictly honor that custom duration.\n"
        "- SFX & TAIL: Pair transitions/reveals with crisp animation-synced SFX moods (`whoosh`, `boom`, `tick`, `rise`) and keep final spoken lines complete for the `audio_duration + 1.2s` safety tail.\n"
        if skill_text
        else ""
    )
    is_short = profile.kind == "short"
    has_custom_dur = profile.target_max_sec > 0.0 and profile.target_min_sec > 0.0
    if has_custom_dur:
        mid_s = (profile.target_min_sec + profile.target_max_sec) * 0.5
        dur_min_w = max(45, int(round(profile.target_min_sec * 2.34)))
        dur_max_w = max(dur_min_w + 18, int(round(profile.target_max_sec * 2.48)))
        dur_t_min_w = max(dur_min_w + 4, int(round((profile.target_min_sec + mid_s) * 0.5 * 2.40)))
        dur_t_max_w = min(dur_max_w - 4, int(round((profile.target_max_sec + mid_s) * 0.5 * 2.44)))
        per_b_min = max(12, int(round(dur_t_min_w / profile.target_beats)))
        per_b_max = max(per_b_min + 6, int(round(dur_t_max_w / profile.target_beats)))
        format_dur_label = f"{int(round(profile.target_min_sec))}s to {int(round(profile.target_max_sec))}s (~{int(round(mid_s))}s)"
    else:
        dur_min_w = SHORT_MIN_WORDS
        dur_max_w = SHORT_MAX_WORDS
        dur_t_min_w = SHORT_TARGET_MIN_WORDS
        dur_t_max_w = SHORT_TARGET_MAX_WORDS
        per_b_min = 33
        per_b_max = 38
        format_dur_label = (
            "strictly 2 to 3 minutes natural speech (approx 280 to 420 Hindi words)"
            if is_short
            else "15 to 20 minutes natural speech (approx 2,100 to 2,850 Hindi words total)"
        )

    perf_summary = str((performance_brief or {}).get("prompt_summary") or "").strip()
    if custom_topic.strip():
        topic_directive = f'MANDATORY USER TOPIC: "{custom_topic.strip()}"'
        if perf_summary:
            topic_directive += f"\n\nCHANNEL AUDIENCE ANALYTICS:\n{perf_summary}"
    else:
        trends = fetch_trending_topics_context()
        trend_lines: list[str] = []
        if trends["science_news"]:
            trend_lines.append("Breaking NASA / Space / Science News: " + "; ".join(trends["science_news"][:8]))
        if trends["google_trends_in"]:
            trend_lines.append("Live Google Trends India: " + "; ".join(trends["google_trends_in"][:10]))
        if trends["wiki_hi"]:
            trend_lines.append("Trending Hindi Searches: " + "; ".join(trends["wiki_hi"][:8]))
        if trends["wiki_en"]:
            trend_lines.append("Trending Global Topics: " + "; ".join(trends["wiki_en"][:8]))
        if perf_summary:
            trend_lines.append("Channel Performance Intelligence:\n" + perf_summary)
        elif viral_hits:
            trend_lines.append("Channel Proven High-View Viral Patterns: " + "; ".join(viral_hits[:5]))
        trends_block = "\n".join(f"  * {x}" for x in trend_lines) or "  * Deep cosmic mysteries, black holes, exoplanets, breaking space science"
        topic_directive = (
            "MANDATORY VIRAL & TRENDING SELECTION RULE:\n"
            "Select the SINGLE highest-viral-potential TRENDING topic right now inspired by the live signals AND channel "
            "performance data below (prioritize topics/angles that match our highest views, likes, and comments while staying "
            "fresh and strictly NOT overlapping any already-published title below). Explain your choice briefly in `trend_source` "
            "(and keep `topic_summary` concise <= 42 chars for the on-screen top hook badge).\n"
            f"LIVE TRENDING & PERFORMANCE SIGNALS:\n{trends_block}"
        )

    extra_prompt_note = f"\n\nADDITIONAL CREATIVE DIRECTIONS:\n{custom_prompt.strip()}" if custom_prompt.strip() else ""

    prompt = f"""You are an award-winning Hindi storyteller & retention writer for YouTube channel "Steps of Tomorrow".
Create a complete, factually accurate, deeply human Hindi {"YouTube Shorts (9:16 vertical story, " + format_dur_label + ")" if is_short else "Long Documentary Video (16:9 widescreen, " + format_dur_label + ")"} episode plan.

{topic_directive}{skill_block}{extra_prompt_note}

ALREADY PUBLISHED / SCHEDULED VIDEOS (DO NOT REPEAT THESE TOPICS):
{recent_block}

AVAILABLE SPACE BACKGROUND MUSIC TRACKS (pick ONLY from `audio/space/` — `martian_cowboy` or `lightless_dawn`):
{bgm_menu}

STRICT PRODUCTION & RETENTION RULES:
1. Hyper-Natural Human Hindi & Spoken Pacing (CRITICAL):
   - Write `hindi_narration` EXACTLY like a charismatic Indian narrator speaking face-to-face to a friend — conversational, vivid, emotional, rhythmic, and effortless to listen to.
   - NEVER sound like robotic textbook translation or formal newsreading. Use natural spoken bridges ("ज़रा सोचिए...", "सुनकर यकीन नहीं होगा...", "लेकिन असली मोड़ तो यहीं आता है...", "पर रुकिए—"), short punchy sentences mixed with thoughtful pauses (`—`), and direct "आप" curiosity hooks.
   - BANNED CLICHÉ INTROS: NEVER start `beat_01` with "नमस्कार दोस्तों", "आज के वीडियो में हम जानेंगे", or "स्वागत है".
   - 0–3s SCROLL-STOPPER HOOK (`beat_01`): Drop the viewer straight into a jaw-dropping paradox, question, or visual scene in the very first sentence.
   - RETENTION OPEN LOOPS: Place mini-cliffhangers at `beat_03` and `beat_07` ("लेकिन इसके पीछे का असली राज़ जो वैज्ञानिकों को भी डराता है...") so viewers watch to the end!
   - SEAMLESS LOOP ENDING (`beat_{profile.target_beats:02d}`): Deliver the emotional payoff + connect smoothly back to the opening hook + natural CTA mentioning "स्टेप्स ऑफ़ टुमॉरो" and subscribing.
   - Spell out numbers, years, and English acronyms phonetically in Devanagari inside `hindi_narration` so TTS pronounces them cleanly (e.g., "दो सौ पचास प्रकाश वर्ष", "एच डी एक आठ नौ सात तीन तीन बी", "सोलह सौ ईस्वी"), while keeping crisp English/Hindi labels on `plate` and `thumbnail`.
   - Total beats: exactly {profile.target_beats} beats (`beat_01` .. `beat_{profile.target_beats:02d}`).
   - CRITICAL NATURAL LENGTH RULE: Each beat's `hindi_narration` MUST be {f"{per_b_min} to {per_b_max} Hindi words (so TOTAL narration across all {profile.target_beats} beats equals {dur_t_min_w} to {dur_t_max_w} words — matching {format_dur_label} naturally at 1.0x speed!)" if (is_short or has_custom_dur) else "55 to 85 Hindi words"}.
2. Title, Slug, Engagement Comment & Metadata:
   - `slug`: short lowercase ASCII kebab-case (max 36 chars, e.g. `mars-deepest-secrets`).
   - `title`: punchy Hindi + English curiosity hook under 90 characters{" ending with #Shorts" if is_short else ""}.
   - `tags`: 10-14 relevant Hindi & English tags, keeping total text concise (<380 chars).
   - `hashtags`: 4-6 concise hashtags without spaces (e.g., `#SpaceFactsHindi`, `#StepsOfTomorrow`).
   - `engagement_comment`: 1 short, intriguing Hindi question for the comment section asking viewers their opinion/guess about the video's mystery (to boost comments!).
   - `bgm_query`: short English mood/genre keywords for BGM fallback or fresh download (e.g. `"dark ambient space"`, `"cinematic mystery"`).
3. Stock Motion Video B-Roll, Realistic Photos, Cloudflare AI Custom Scenes & Mood SFX:
   - `visual_style_guide`: one crisp English cinematography style phrase (lens, lighting, color palette) shared across the episode so stock photos, video clips, and AI-generated realistic visuals look visually unified and matching.
   - Mix `visual_kind`: {"use `'plate'` on ONLY 2 beats (`beat_04` for a concise scientific comparison card, and `beat_10` for the closing endcard) and use `'image'` on ALL other 8 beats for dramatic real-world / NASA / stock video visuals!" if is_short else "use `'plate'` on 3 to 4 key beats (including final endcard) and `'image'` on all other beats."}
   - `video_query`: 2 to 4 concise English keywords optimized for real stock motion video B-roll (e.g. `"galaxy stars deep space"`, `"scientist telescope night"`, `"ocean waves storm"`, `"planet mars orbit"`).
   - `image_query`: concise, descriptive English search keywords for a **REAL, photorealistic photograph or genuine NASA/JPL/ESO scientific space visual** matching the first half of that beat (NO cartoon, NO illustration charts, NO poster text). Every beat MUST have a unique `image_query`.
   - `use_ai_image` & `ai_image_prompt`: Keep real web images and stock video B-roll as the backbone, AND set `"use_ai_image": true` on {"2 to 3" if is_short else "3 to 5"} `'image'` beats where a bespoke, hyper-realistic scene (e.g. an imagined cosmic surface, historical reconstruction, futuristic rover close-up, or rare event not cleanly found on stock sites) makes the video look dramatically more lifelike! Provide a vivid **photorealistic real-camera `ai_image_prompt`** on ALL `'image'` beats (e.g. `"Raw 35mm DSLR documentary photograph of ..., natural atmospheric light, realistic surface texture, consistent color palette, zero cartoon, zero text"`) — even when `use_ai_image` is `false` (used automatically via Cloudflare Workers AI if web image search finds no realistic photo!). Set `use_ai_image: false` and `ai_image_prompt: ""` on `'plate'` beats.
   - `extra_image_queries`: provide {1 if is_short else 2} MORE distinct real photograph search query({"s" if not is_short else ""}) for EVERY `'image'` beat (set `[]` only for `'plate'` beats).
   - `sfx_mood`: choose `"boom"` (major reveal/shock/opening hook), `"tick"` (data/plate/fact reveal), `"rise"` (tension build), `"whoosh"` (normal visual transition), or `"none"`.
   - `sfx_query`: set `""` (empty string).
   - `plate.stats`: exactly 3 short stat items per plate (`label` <= 18 chars, `value` <= 22 chars).
   - `plate.accent`: bright hex color like `#38bdf8`, `#fbbf24`, `#fb923c`, `#f43f5e`, `#a78bfa`, or `#34d399`.
   - `endcard.items`: exactly 4 concise summary items for the closing screen.
4. Thumbnail:
   - Short punchy lines that fit cleanly on a poster (`headline_top` <= 18 chars, `headline_bottom` <= 20 chars, `sub_banner` <= 42 chars, `bottom_callout` <= 28 chars).
   - Provide `image_query_primary` and `image_query_secondary` for realistic high-resolution space/planet photography.
"""

    rebalance_schema = {
        "type": "object",
        "properties": {
            "beats": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string"},
                        "hindi_narration": {"type": "string"},
                    },
                    "required": ["id", "hindi_narration"],
                },
            }
        },
        "required": ["beats"],
    }

    last_err: Exception | None = None
    for plan_attempt in range(max(2, kr.text_count)):
        try:
            plan, used_model, used_slot = _generate_json_with_failover(
                kr,
                prompt,
                EPISODE_SCHEMA,
                stage_label="episode_plan",
                normalizer=lambda obj: _normalize_episode_plan(obj, target_beats=profile.target_beats),
                max_passes=2,
            )

            if is_short or has_custom_dur:
                for reb_try in range(2):
                    total_words = sum(len(str(b.get("hindi_narration", "")).split()) for b in plan["beats"])
                    if reb_try == 0:
                        print(
                            f"WORD_COUNT_INITIAL ({profile.kind}): {total_words} words across "
                            f"{len(plan['beats'])} beats (target {dur_t_min_w}-{dur_t_max_w})"
                        )
                    if dur_min_w <= total_words <= dur_max_w:
                        break
                    action_dir = "Condense/trim" if total_words > dur_max_w else "Expand naturally"
                    fix_prompt = (
                        f"{action_dir} ONLY the `hindi_narration` of each beat below so EVERY beat is strictly "
                        f"{per_b_min} to {per_b_max} natural conversational Hindi Devanagari words and the TOTAL word count across all "
                        f"{len(plan['beats'])} beats is strictly {dur_t_min_w} to {dur_t_max_w} words "
                        f"(current was {total_words} words; must stay within {dur_min_w}-{dur_max_w} words so speech flows naturally at 1.0x speed). "
                        f"Keep the hyper-natural human tone, open loops, phonetic Devanagari numbers/acronyms, and closing CTA.\n\n"
                        + json.dumps(
                            [{"id": b["id"], "hindi_narration": b["hindi_narration"]} for b in plan["beats"]],
                            ensure_ascii=False,
                        )
                    )
                    try:
                        reb_obj, reb_model, reb_slot = _generate_json_with_failover(
                            kr,
                            fix_prompt,
                            rebalance_schema,
                            stage_label=f"rebalance_{reb_try + 1}",
                            max_passes=1,
                        )
                        by_id = {
                            it["id"]: it["hindi_narration"]
                            for it in (reb_obj.get("beats") or [])
                            if isinstance(it, dict) and it.get("hindi_narration")
                        }
                        for b in plan["beats"]:
                            if b["id"] in by_id:
                                b["hindi_narration"] = str(by_id[b["id"]]).strip()
                        new_total = sum(len(str(b.get("hindi_narration", "")).split()) for b in plan["beats"])
                        print(f"WORD_COUNT_REBALANCED (pass {reb_try + 1} via {reb_model} [{reb_slot}]): {new_total} words")
                    except Exception as rex:
                        print(f"WORD_REBALANCE_WARN: {rex}")
                        break

                final_words = sum(len(str(b.get("hindi_narration", "")).split()) for b in plan["beats"])
                slack_w = max(25, int(round(dur_min_w * 0.16)))
                if final_words < dur_min_w - slack_w or final_words > dur_max_w + slack_w:
                    raise RuntimeError(
                        f"Word count remained wildly out of bounds ({final_words} words vs {dur_min_w}-{dur_max_w}) on {used_model} [{used_slot}]."
                    )

            return plan
        except Exception as exc:
            last_err = exc
            print(f"EPISODE_PLAN_RETRY (attempt {plan_attempt + 1}): {exc}")
            kr.rotate_text_on_error(exc, reason="replan", force=True)
    raise RuntimeError(f"All text generation models failed: {last_err}")


def _unary_tts(client: genai.Client, model: str, text: str, raw_wav: Path) -> None:
    interaction = client.interactions.create(
        model=model,
        input=[
            {
                "type": "user_input",
                "content": [
                    {
                        "type": "text",
                        "text": text,
                        "annotations": [
                            {
                                "type": "speech_metadata",
                                "style": (
                                    "dramatic, authoritative, clear Hindi documentary & storytelling "
                                    "narration with steady pacing"
                                ),
                            }
                        ],
                    }
                ],
            }
        ],
        response_format={"type": "audio"},
        generation_config={"speech_config": [{"voice": TTS_VOICE}]},
        timeout=45.0,
    )
    if not interaction.output_audio or not interaction.output_audio.data:
        raise RuntimeError(f"{model} returned no output_audio payload.")
    audio_bytes = base64.b64decode(interaction.output_audio.data)
    if audio_bytes[:4] == b"RIFF":
        raw_wav.write_bytes(audio_bytes)
    else:
        raw_pcm = raw_wav.with_suffix(".pcm")
        raw_pcm.write_bytes(audio_bytes)
        try:
            run_ffmpeg(["-f", "s16le", "-ar", "24000", "-ac", "1", "-i", str(raw_pcm), str(raw_wav)])
        finally:
            raw_pcm.unlink(missing_ok=True)


async def _live_tts_batch(
    api_key: str,
    model: str,
    batch: list[tuple[str, str, Path]],
    voice_name: str = TTS_VOICE,
) -> None:
    """Synthesize a batch of beats over one BidiGenerateContent WebSocket connection."""
    uri = (
        "wss://generativelanguage.googleapis.com/ws/"
        "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
        f"?key={api_key}"
    )
    setup_msg = {
        "setup": {
            "model": f"models/{model}",
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {
                    "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice_name}}
                },
                "thinkingConfig": {"thinkingLevel": "MINIMAL"},
            },
            "outputAudioTranscription": {},
            "systemInstruction": {
                "parts": [
                    {
                        "text": (
                            "You are a professional Hindi documentary and storytelling narrator for "
                            "Steps of Tomorrow. For every user message, read aloud verbatim "
                            "ONLY the exact Hindi script provided after SCRIPT:, word for word, "
                            "with dramatic, authoritative, clear Devanagari pronunciation and "
                            "steady pacing. Never add greetings, commentary, acknowledgments, "
                            "translations, or extra words. Start immediately with the first word."
                        )
                    }
                ]
            },
        }
    }

    async with websockets.connect(uri, max_size=32 * 1024 * 1024, open_timeout=60) as ws:
        await ws.send(json.dumps(setup_msg, ensure_ascii=False))
        ack_raw = await asyncio.wait_for(ws.recv(), timeout=60)
        ack = json.loads(ack_raw)
        if "setupComplete" not in ack:
            raise RuntimeError(f"Live WS missing setupComplete: {ack_raw[:300]}")

        for beat_id, text, raw_wav in batch:
            turn_msg = {
                "clientContent": {
                    "turns": [{"role": "user", "parts": [{"text": f"SCRIPT:\n{text}"}]}],
                    "turnComplete": True,
                }
            }
            await ws.send(json.dumps(turn_msg, ensure_ascii=False))
            pcm_buf = bytearray()
            while True:
                raw_msg = await asyncio.wait_for(ws.recv(), timeout=120)
                msg = json.loads(raw_msg)
                if msg.get("error"):
                    raise RuntimeError(f"Live WS returned error: {msg['error']}")
                sc = msg.get("serverContent")
                if not sc:
                    continue
                mt = sc.get("modelTurn") or {}
                for part in mt.get("parts") or []:
                    inline = part.get("inlineData") or {}
                    if inline.get("data"):
                        pcm_buf.extend(base64.b64decode(inline["data"]))
                if sc.get("turnComplete"):
                    break
            if len(pcm_buf) < 1600:
                raise RuntimeError(f"Live TTS produced empty audio for {beat_id}.")
            raw_pcm = raw_wav.with_suffix(".pcm")
            raw_pcm.write_bytes(bytes(pcm_buf))
            try:
                run_ffmpeg(["-f", "s16le", "-ar", "24000", "-ac", "1", "-i", str(raw_pcm), str(raw_wav)])
            finally:
                raw_pcm.unlink(missing_ok=True)


async def _edge_tts_synthesize(text: str, raw_wav: Path, voice: str = "hi-IN-MadhurNeural") -> None:
    """Tier-3 quota-free emergency neural Hindi TTS fallback using edge-tts."""
    import edge_tts

    raw_mp3 = raw_wav.with_suffix(".edge.mp3")
    comm = edge_tts.Communicate(text, voice)
    try:
        await comm.save(str(raw_mp3))
        run_ffmpeg(["-i", str(raw_mp3), "-ar", "48000", "-ac", "1", str(raw_wav)])
    finally:
        raw_mp3.unlink(missing_ok=True)


def _edge_tts_batch(batch: list[tuple[str, str, Path]], preferred_voice: str = TTS_LOCK_FALLBACK_VOICE) -> str:
    """Synthesize a batch uniformly with a single locked voice (never mixing speakers mid-video)."""
    voices = [preferred_voice] if preferred_voice == "hi-IN-SwaraNeural" else [TTS_LOCK_FALLBACK_VOICE, "hi-IN-SwaraNeural"]
    last_exc: Exception | None = None
    for voice in voices:
        try:
            for bid, text, raw_wav in batch:
                asyncio.run(_edge_tts_synthesize(text, raw_wav, voice=voice))
                print(f"TTS_EDGE_OK: {bid} via {voice}")
            return voice
        except Exception as exc:
            last_exc = exc
            print(f"TTS_EDGE_WARN ({voice}): {exc}")
    raise RuntimeError(f"Tier-3 edge-tts failed across all voices: {last_exc}")


def _measure_wav_rms_db(wav_path: Path) -> float:
    """Measure overall RMS amplitude in dBFS of a PCM WAV file using stdlib wave."""
    try:
        with wave.open(str(wav_path), "rb") as wf:
            frames = wf.readframes(wf.getnframes())
            sampwidth = wf.getsampwidth()
        if not frames or sampwidth != 2:
            return -96.0
        n_samples = len(frames) // 2
        if n_samples == 0:
            return -96.0
        samples = struct.unpack(f"<{n_samples}h", frames)
        mean_sq = sum(s * s for s in samples) / float(n_samples)
        if mean_sq <= 0.0:
            return -96.0
        rms = math.sqrt(mean_sq) / 32768.0
        return round(20.0 * math.log10(max(1e-5, rms)), 2)
    except Exception:
        return -96.0


def _condition_beat_wav(raw_wav: Path, trim_wav: Path, cond_wav: Path) -> float:
    # Gentle 10ms/-70dB trim never amputates trailing Hindi syllables or ending breaths
    run_ffmpeg(
        [
            "-i",
            str(raw_wav),
            "-af",
            (
                "silenceremove=start_periods=1:start_duration=0.01:start_threshold=-70dB:"
                "detection=rms,areverse,"
                "silenceremove=start_periods=1:start_duration=0.01:start_threshold=-70dB:"
                "detection=rms,areverse"
            ),
            str(trim_wav),
        ]
    )
    trim_dur = max(0.25, probe_duration(trim_wav))
    fade_out_st = max(0.05, round(trim_dur - 0.055, 3))
    run_ffmpeg(
        [
            "-i",
            str(trim_wav),
            "-af",
            (
                f"afade=t=in:st=0:d=0.035,afade=t=out:st={fade_out_st:.3f}:d=0.055,"
                "adelay=140|140,apad=pad_dur=0.26,"
                "aresample=48000:filter_size=32:phase_shift=10,pan=stereo|c0=c0|c1=c0,"
                "highpass=f=55,loudnorm=I=-14:TP=-1.5:LRA=11"
            ),
            "-ar",
            "48000",
            "-ac",
            "2",
            str(cond_wav),
        ]
    )
    return probe_duration(cond_wav)


def synthesize_beats(
    api_key: str,
    beats: list[dict[str, Any]],
    work_dir: Path,
) -> list[dict[str, Any]]:
    """Synthesize every Hindi beat with unary TTS and Live WebSocket fallback."""
    raw_dir = work_dir / "tts_raw"
    trim_dir = work_dir / "tts_trim"
    cond_dir = work_dir / "tts_cond"
    for d in (raw_dir, trim_dir, cond_dir):
        d.mkdir(parents=True, exist_ok=True)

    kr = get_keyring(primary_key=api_key)
    exhausted_unary_pairs: set[tuple[str, str]] = set()
    remaining_for_live: list[tuple[dict[str, Any], Path, Path, Path]] = []
    beat_files: dict[str, tuple[Path, Path, Path]] = {}
    beat_voice_family: dict[str, str] = {}

    for b in beats:
        bid = b["id"]
        raw_wav = raw_dir / f"{bid}.wav"
        trim_wav = trim_dir / f"{bid}.wav"
        cond_wav = cond_dir / f"{bid}.wav"
        beat_files[bid] = (raw_wav, trim_wav, cond_wav)

        avail_any_unary = any(
            (lbl, m) not in exhausted_unary_pairs
            for lbl, _ in kr.slots
            for m in TTS_UNARY_MODELS
        )
        if not avail_any_unary:
            remaining_for_live.append((b, raw_wav, trim_wav, cond_wav))
            continue

        ok = False
        for model in TTS_UNARY_MODELS:
            for _k in range(max(1, kr.count)):
                cur_label = kr.current_label()
                if (cur_label, model) in exhausted_unary_pairs:
                    if kr.count > 1:
                        kr.rotate_on_error("model quota exhausted on slot", reason=f"skip_unary:{model}", force=True)
                        cur_label = kr.current_label()
                    if (cur_label, model) in exhausted_unary_pairs:
                        break
                try:
                    print(f"TTS_UNARY_TRY: {bid} via {model} [{cur_label}]")
                    _unary_tts(kr.get_client(timeout_ms=60_000), model, b["hindi_narration"], raw_wav)
                    ok = True
                    beat_voice_family[bid] = "gemini_charon"
                    print(f"TTS_UNARY_OK: {bid} via {model} [{cur_label}]")
                    time.sleep(1.5)
                    break
                except Exception as exc:
                    msg = str(exc)
                    low_msg = msg.lower()
                    print(f"TTS_UNARY_WARN ({bid}, {model} [{cur_label}]): {msg[:240]}")
                    if _is_fatal_auth_error(exc) or _is_daily_quota_error(exc):
                        exhausted_unary_pairs.add((cur_label, model))
                    switched = kr.count > 1 and kr.rotate_on_error(exc, reason=f"tts_unary:{bid}:{model}")
                    if switched:
                        time.sleep(0.6)
                        continue
                    if _is_fatal_auth_error(exc) and kr.count <= 1:
                        raise RuntimeError(f"Gemini API authentication/key error in TTS: {exc}") from exc
                    if "429" in msg or "too_many_requests" in low_msg or "rate limit" in low_msg:
                        time.sleep(3.5)
                    else:
                        time.sleep(1.5)
                    break
            if ok:
                break
        if not ok:
            remaining_for_live.append((b, raw_wav, trim_wav, cond_wav))

    if remaining_for_live:
        # Batch remaining beats over Live WebSocket (Charon) or fallback uniformly to hi-IN-MadhurNeural.
        batch_size = 5
        use_edge_only = False
        for start in range(0, len(remaining_for_live), batch_size):
            chunk = remaining_for_live[start : start + batch_size]
            batch_payload = [(b["id"], b["hindi_narration"], rw) for b, rw, _, _ in chunk]
            done = False
            last_exc: Exception | None = None
            if not use_edge_only and kr.has_any:
                live_attempts = max(2, kr.count)
                for live_model in TTS_LIVE_MODELS:
                    for attempt in range(live_attempts):
                        cur_label = kr.current_label()
                        try:
                            asyncio.run(_live_tts_batch(kr.current_key(), live_model, batch_payload, voice_name=TTS_VOICE))
                            for bid_ok, _, _ in batch_payload:
                                beat_voice_family[bid_ok] = "gemini_charon"
                            print(f"TTS_LIVE_OK: {[x[0] for x in batch_payload]} via {live_model} ({TTS_VOICE}, {cur_label})")
                            done = True
                            break
                        except Exception as exc:
                            last_exc = exc
                            print(f"TTS_LIVE_WARN ({live_model}, {TTS_VOICE} [{cur_label}], try {attempt + 1}): {str(exc)[:240]}")
                            kr.rotate_on_error(exc, reason=f"tts_live:{live_model}")
                            time.sleep(2.0)
                    if done:
                        break
            if not done:
                print(f"TTS_LIVE_EXHAUSTED: switching batch {[x[0] for x in batch_payload]} to edge-tts Hindi ({last_exc})")
                use_edge_only = True
                _edge_tts_batch(batch_payload)
                for bid_ok, _, _ in batch_payload:
                    beat_voice_family[bid_ok] = "edge_madhur"
            time.sleep(1.2)

    # Run per-beat duration/amplitude integrity check BEFORE final narrator-voice unification
    raw_durs: dict[str, float] = {}
    for b in beats:
        bid = b["id"]
        raw_wav, trim_wav, cond_wav = beat_files[bid]
        dur = _condition_beat_wav(raw_wav, trim_wav, cond_wav)
        rms_db = _measure_wav_rms_db(cond_wav)
        n_words = len([w for w in b["hindi_narration"].split() if w and w not in ("\u2014", "-")])
        min_expected = max(1.2, n_words * 0.16)
        if dur < min_expected or rms_db < -38.0:
            print(
                f"TTS_INTEGRITY_RETRY: {bid} too short/quiet "
                f"(dur={dur:.2f}s < {min_expected:.2f}s, rms={rms_db:.1f}dB); re-synthesizing cleanly"
            )
            retried_live = False
            if beat_voice_family.get(bid) == "gemini_charon" and kr.has_any:
                for live_model in TTS_LIVE_MODELS:
                    for _k in range(max(1, kr.count)):
                        try:
                            asyncio.run(_live_tts_batch(kr.current_key(), live_model, [(bid, b["hindi_narration"], raw_wav)], voice_name=TTS_VOICE))
                            dur = _condition_beat_wav(raw_wav, trim_wav, cond_wav)
                            rms_db = _measure_wav_rms_db(cond_wav)
                            if dur >= min_expected and rms_db >= -38.0:
                                retried_live = True
                                break
                        except Exception as exc_int:
                            kr.rotate_on_error(exc_int, reason=f"tts_integrity:{bid}")
                    if retried_live:
                        break
            if not retried_live:
                _edge_tts_batch([(bid, b["hindi_narration"], raw_wav)])
                beat_voice_family[bid] = "edge_madhur"
                dur = _condition_beat_wav(raw_wav, trim_wav, cond_wav)
        raw_durs[bid] = dur

    # Lock consistent narrator voice across the whole video if mixed providers occurred due to mid-run quota/repairs
    families_used = set(beat_voice_family.values())
    if len(families_used) > 1 and "edge_madhur" in families_used:
        to_unify = [
            (b["id"], b["hindi_narration"], beat_files[b["id"]][0])
            for b in beats
            if beat_voice_family.get(b["id"]) != "edge_madhur"
        ]
        if to_unify:
            print(f"TTS_VOICE_UNIFY: unifying {len(to_unify)} beat(s) to {TTS_LOCK_FALLBACK_VOICE} for consistent voice")
            _edge_tts_batch(to_unify)
            for bid_u, _, _ in to_unify:
                beat_voice_family[bid_u] = "edge_madhur"
                rw_u, tw_u, cw_u = beat_files[bid_u]
                raw_durs[bid_u] = _condition_beat_wav(rw_u, tw_u, cw_u)

    results: list[dict[str, Any]] = []
    for b in beats:
        bid = b["id"]
        raw_wav, trim_wav, cond_wav = beat_files[bid]
        dur = raw_durs.get(bid) or _condition_beat_wav(raw_wav, trim_wav, cond_wav)
        rms_db = _measure_wav_rms_db(cond_wav)
        results.append(
            {
                **b,
                "raw_wav": str(raw_wav),
                "trim_wav": str(trim_wav),
                "cond_wav": str(cond_wav),
                "duration": dur,
                "rms_db": rms_db,
                "voice_family": beat_voice_family.get(bid, TTS_VOICE),
            }
        )
        print(f"AUDIO_COND_OK {bid}: {dur:.2f}s (rms={rms_db:.1f}dB, voice={beat_voice_family.get(bid, '?')})")
    return results


def re_synthesize_beats_fallback(
    beat_records: list[dict[str, Any]],
    target_beat_ids: list[str],
) -> list[str]:
    """Re-synthesize any cut/silent beat via reliable neural Hindi fallback and preserve consistent metadata."""
    target_set = set(target_beat_ids)
    repaired: list[str] = []
    for rec in beat_records:
        bid = str(rec["id"])
        if bid not in target_set:
            continue
        raw_wav = Path(rec["raw_wav"])
        trim_wav = Path(rec["trim_wav"])
        cond_wav = Path(rec["cond_wav"])
        used_voice = _edge_tts_batch([(bid, rec["hindi_narration"], raw_wav)])
        dur = _condition_beat_wav(raw_wav, trim_wav, cond_wav)
        rec["duration"] = dur
        rec["rms_db"] = _measure_wav_rms_db(cond_wav)
        rec["voice_family"] = "edge_swara" if used_voice == "hi-IN-SwaraNeural" else "edge_madhur"
        rec.pop("cached_words", None)
        repaired.append(bid)
        print(f"AUDIO_BEAT_REPAIRED: {bid} -> {dur:.2f}s (rms={rec['rms_db']:.1f}dB, voice={rec['voice_family']})")
    return repaired


def _parse_offset(val: str | float | int | None) -> float:
    if val is None:
        return 0.0
    if isinstance(val, (int, float)):
        return float(val)
    return float(str(val).rstrip("s").strip() or "0")


def _transcribe_beat(
    client: genai.Client | None,
    trim_wav: Path,
    keyring: GeminiKeyManager | None = None,
) -> list[dict[str, Any]]:
    """Run Gemini Transcribe 1 with word-level timestamps and bidirectional key failover."""
    if client is None and (keyring is None or not keyring.has_any):
        print(f"TRANSCRIBE_FALLBACK ({trim_wav.name}): no Gemini key for STT; using proportional timing")
        return []
    last_err: Exception | None = None
    key_attempts = max(1, keyring.count) if keyring is not None else 1
    for model in TRANSCRIBE_MODELS:
        for key_try in range(key_attempts):
            active_client = keyring.get_client(timeout_ms=60_000) if keyring is not None else client
            cur_label = keyring.current_label() if keyring is not None else "DEFAULT"
            uploaded = None
            try:
                uploaded = active_client.files.upload(file=str(trim_wav))
                interaction = active_client.interactions.create(
                    model=model,
                    input=[
                        {
                            "type": "audio",
                            "uri": uploaded.uri,
                            "mime_type": uploaded.mime_type or "audio/wav",
                        }
                    ],
                    generation_config={
                        "transcription_config": {
                            "mode": {"type": "verbatim", "timestamp_granularities": ["word"]},
                            "language_codes": ["hi-IN"],
                        }
                    },
                    timeout=45.0,
                )
                words: list[dict[str, Any]] = []
                for step in getattr(interaction, "steps", None) or []:
                    if getattr(step, "type", None) != "model_output":
                        continue
                    for content in getattr(step, "content", None) or []:
                        for ann in getattr(content, "annotations", None) or []:
                            if getattr(ann, "type", None) == "word_info":
                                words.append(
                                    {
                                        "text": getattr(ann, "text", ""),
                                        "start": _parse_offset(getattr(ann, "start_offset", 0.0)),
                                        "end": _parse_offset(getattr(ann, "end_offset", 0.0)),
                                    }
                                )
                return words
            except Exception as exc:
                last_err = exc
                print(f"TRANSCRIBE_WARN ({trim_wav.name}, {model} [{cur_label}]): {str(exc)[:220]}")
                if keyring is not None and keyring.count > 1 and keyring.rotate_on_error(exc, reason=f"transcribe:{model}"):
                    if key_try + 1 < key_attempts:
                        time.sleep(0.5)
                        continue
                time.sleep(1.0)
                break
            finally:
                if uploaded is not None:
                    try:
                        active_client.files.delete(name=uploaded.name)
                    except Exception:
                        pass
    print(f"TRANSCRIBE_FALLBACK ({trim_wav.name}): using proportional timing ({last_err})")
    return []


def _normalize_hindi_token(token: str) -> str:
    cleaned = re.sub(r"[^\w\u0900-\u097F]+", "", token)
    cleaned = cleaned.replace("\u093C", "").replace("\u0901", "\u0902")
    cleaned = cleaned.replace("\u095B", "\u091C").replace("\u095E", "\u092B").replace("\u0959", "\u0916")
    return cleaned.strip().lower()


def _split_cue_two_lines(tokens: list[str]) -> str:
    joined = " ".join(tokens)
    if len(tokens) <= 2 or len(joined) <= 21:
        return joined
    best_idx = len(tokens) // 2
    best_score = 99999
    for k in range(1, len(tokens)):
        l1 = " ".join(tokens[:k])
        l2 = " ".join(tokens[k:])
        diff = abs(len(l1) - len(l2))
        bonus = -12 if re.search(r"[,|\u0964|\u2014|!|\?]$", tokens[k - 1]) else 0
        score = diff + bonus
        if score < best_score:
            best_score = score
            best_idx = k
    return " ".join(tokens[:best_idx]) + "\n" + " ".join(tokens[best_idx:])


_ASS_CAPTION_PALETTES = [
    {
        "style": "CapGold",
        "primary": "&H0000D6FF",    # Electric Yellow (#FFD600 - Space Decoded Skill hooks)
        "secondary": "&H00FFFFFF",  # Crisp Pure White (#FFFFFF) upcoming text
        "outline": "&H00120B08",    # Deep Cosmos Navy stroke
        "emphasis": "&H00006DFF",   # Bright Orange (#FF6D00) shock accent
    },
    {
        "style": "CapCyan",
        "primary": "&H00FFE500",    # Electric Cyan (#00E5FF - cosmic scale)
        "secondary": "&H00FFFFFF",
        "outline": "&H00140B08",
        "emphasis": "&H004D4DFF",   # Plasma Red (#FF4D4D) danger accent
    },
    {
        "style": "CapMint",
        "primary": "&H0076E600",    # Neon Mint (#00E676 - numbers & reveals)
        "secondary": "&H00FFFFFF",
        "outline": "&H00121808",
        "emphasis": "&H0007C1FF",   # Gold (#FFC107) key reveal accent
    },
    {
        "style": "CapRose",
        "primary": "&H0007C1FF",    # Solar Gold (#FFC107)
        "secondary": "&H00FFFFFF",
        "outline": "&H001D0A1A",
        "emphasis": "&H00FFE500",   # Cyan (#00E5FF) contrast accent
    },
]

_CAPTION_POWER_TOKENS = {
    "अंतरिक्ष", "ब्रह्मांड", "ब्लैक", "होल", "सूरज", "धरती", "चंद्रमा", "मंगल",
    "वैज्ञानिक", "भविष्य", "इंसान", "करोड़", "अरब", "लाख", "हज़ार", "रॉकेट",
    "तारा", "तारे", "आकाशगंगा", "समय", "रोशनी", "दिमाग", "तकनीक", "गूगल",
    "रोबोट", "खतरनाक", "चमत्कार", "रहस्य", "सबूत", "सवाल", "सोचिए", "सच",
}


def _is_caption_emphasis_token(tok: str) -> bool:
    """Highlight numeric values and high-impact power words inside bilingual Hindi captions."""
    norm = _normalize_hindi_token(tok)
    if not norm:
        return False
    if any(ch.isdigit() for ch in tok) or "%" in tok:
        return True
    if norm in _CAPTION_POWER_TOKENS:
        return True
    if tok.isascii() and len(norm) >= 2 and tok.isupper():
        return True
    return False


def _build_karaoke_ass_line(
    tokens: list[str],
    word_spans: list[tuple[float, float]],
    cue_start_rel: float,
    primary_colour: str = "&H002EE6FF",
    emphasis_colour: str = "&H00FFE626",
) -> str:
    """Format a colorful 2-line ASS dialogue text with smooth \\kf sweep and keyword glow."""
    wrapped = _split_cue_two_lines(tokens)
    lines = wrapped.split("\n")
    tok_idx = 0
    cursor_t = cue_start_rel
    out_lines: list[str] = []
    # Guarantee at most 2 highlighted words per cue so contrast remains punchy, never noisy
    accent_budget = 2
    has_explicit_power = any(_is_caption_emphasis_token(t) for t in tokens)
    fallback_mid = len(tokens) // 2 if (not has_explicit_power and len(tokens) >= 3) else -1

    for line in lines:
        parts = line.split(" ") if line else []
        tagged_parts: list[str] = []
        for tok in parts:
            if tok_idx < len(word_spans):
                ws, we = word_spans[tok_idx]
            else:
                ws, we = cursor_t, cursor_t + 0.25
            lead_cs = max(0, int(round((ws - cursor_t) * 100)))
            word_cs = max(6, int(round(max(0.06, we - ws) * 100)))
            cursor_t = max(cursor_t, we)
            cur_idx = tok_idx
            tok_idx += 1
            prefix = f"{{\\kf{lead_cs}}}" if lead_cs > 0 else ""
            safe_tok = tok.replace("{", "").replace("}", "")
            is_accent = accent_budget > 0 and (
                _is_caption_emphasis_token(tok) or cur_idx == fallback_mid
            )
            if is_accent:
                accent_budget -= 1
                color_tag = f"\\1c{emphasis_colour}&\\blur2.2"
            else:
                color_tag = f"\\1c{primary_colour}&\\blur0.8"
            tagged_parts.append(f"{prefix}{{\\kf{word_cs}{color_tag}}}{safe_tok}")
        out_lines.append(" ".join(tagged_parts))
    return "\\N".join(out_lines)


def _format_srt_time(sec: float) -> str:
    sec = max(0.0, sec)
    ms_total = int(round(sec * 1000))
    hrs, rem = divmod(ms_total, 3600_000)
    mins, rem = divmod(rem, 60_000)
    secs, ms = divmod(rem, 1000)
    return f"{hrs:02d}:{mins:02d}:{secs:02d},{ms:03d}"


def _format_ass_time(sec: float) -> str:
    sec = max(0.0, sec)
    cs_total = int(round(sec * 100))
    hrs, rem = divmod(cs_total, 360_000)
    mins, rem = divmod(rem, 6_000)
    secs, cs = divmod(rem, 100)
    return f"{hrs:d}:{mins:02d}:{secs:02d}.{cs:02d}"


def _align_script_words(script_words: list[str], words: list[dict[str, Any]], beat_dur: float) -> list[tuple[float, float]]:
    n_s = len(script_words)
    if n_s == 0:
        return []
    if not words:
        weights = [max(2.0, float(len(w))) for w in script_words]
        total_w = sum(weights)
        usable = max(0.4, beat_dur - 0.14)
        cur = 0.06
        out: list[tuple[float, float]] = []
        for wt in weights:
            sl = usable * (wt / total_w)
            out.append((cur, cur + sl))
            cur += sl
        return out

    n_w = len(words)
    if n_s == n_w:
        out_eq: list[tuple[float, float]] = []
        cur_eq = 0.0
        for w in words:
            ws = max(cur_eq, float(w.get("start", 0.0)))
            we = max(ws + 0.08, float(w.get("end", ws + 0.08)))
            out_eq.append((ws, we))
            cur_eq = we
        return out_eq

    norm_s = [_normalize_hindi_token(w) for w in script_words]
    norm_w = [_normalize_hindi_token(w["text"]) for w in words]
    anchors: dict[int, int] = {}
    wi = 0
    for si, tok in enumerate(norm_s):
        if not tok:
            continue
        limit = min(n_w - 1, wi + 10)
        for j in range(wi, limit + 1):
            if norm_w[j] == tok:
                anchors[si] = j
                wi = j + 1
                break

    w_times: list[tuple[float, float]] = [(0.0, 0.0)] * n_s
    prev_si = -1
    prev_time_end = max(0.0, float(words[0].get("start", 0.0)))

    for si in range(n_s + 1):
        is_end = si == n_s
        if is_end or si in anchors:
            gap_start = prev_si + 1
            gap_end = si - 1
            n_gap = max(0, gap_end - gap_start + 1)
            min_gap_dur = 0.05 * n_gap
            if is_end:
                tail_end = float(words[-1].get("end", 0.0))
                fallback_end = max(prev_time_end + min_gap_dur, beat_dur - 0.16)
                anchor_start = tail_end if tail_end > prev_time_end + min_gap_dur else fallback_end
            else:
                wi_idx = anchors[si]
                anchor_start = max(prev_time_end + min_gap_dur, float(words[wi_idx].get("start", prev_time_end)))

            if gap_end >= gap_start:
                span_dur = max(min_gap_dur, anchor_start - prev_time_end)
                weights = [max(2.0, float(len(script_words[g]))) for g in range(gap_start, gap_end + 1)]
                sum_w = sum(weights)
                t_cur = prev_time_end
                for idx, wt in enumerate(weights):
                    sl = span_dur * (wt / sum_w)
                    w_times[gap_start + idx] = (t_cur, t_cur + sl)
                    t_cur += sl

            if not is_end:
                wi_idx = anchors[si]
                we = max(anchor_start + 0.06, float(words[wi_idx].get("end", anchor_start + 0.06)))
                w_times[si] = (anchor_start, we)
                prev_si = si
                prev_time_end = we
    return w_times


def _detect_subtitle_font() -> str:
    if os.name == "nt":
        return "Nirmala UI"
    try:
        proc = subprocess.run(
            ["fc-list", ":family"],
            capture_output=True,
            text=True,
            check=False,
        )
        if "Noto Sans Devanagari" in proc.stdout:
            return "Noto Sans Devanagari"
    except Exception:
        pass
    return "Noto Sans Devanagari"


def build_dialogue_and_subtitles(
    api_key: str,
    beat_records: list[dict[str, Any]],
    profile: RenderProfile,
    work_dir: Path,
    srt_out_path: Path,
    ass_out_path: Path,
    hook_badge_text: str = "",
    skip_transcribe_existing: bool = False,
) -> dict[str, Any]:
    """Transcribe beats, verify dialogue completeness, assemble master WAV, and generate rich ASS subtitles."""
    kr = get_keyring(primary_key=api_key)
    client = kr.get_client(timeout_ms=60_000) if kr.has_any else None
    cond_dir = work_dir / "tts_cond"

    lead_pad = 0.45
    gap_pad = 0.55
    tail_pad = 2.50

    lead_wav = cond_dir / "sil_lead.wav"
    gap_wav = cond_dir / "sil_gap.wav"
    tail_wav = cond_dir / "sil_tail.wav"
    run_ffmpeg(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", str(lead_pad), str(lead_wav)])
    run_ffmpeg(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", str(gap_pad), str(gap_wav)])
    run_ffmpeg(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", str(tail_pad), str(tail_wav)])

    concat_lines = [f"file '{lead_wav.as_posix()}'"]
    cursor = lead_pad
    timeline: list[dict[str, Any]] = []
    repaired_dialogue_beats: list[str] = []

    for idx, b in enumerate(beat_records):
        script_words = [
            w for w in b["hindi_narration"].split() if w and w not in ("\u2014", "-")
        ]
        if skip_transcribe_existing and b.get("cached_words") is not None:
            words = list(b["cached_words"])
        else:
            print(f"TRANSCRIBE_TRY: {b['id']}")
            words = _transcribe_beat(client, Path(b["trim_wav"]), keyring=kr)
            print(f"TRANSCRIBE_DONE: {b['id']} words={len(words)}")

            # Verify full dialogue coverage — catch clipped ending words or mid-sentence cutoffs
            dur_check = float(b["duration"])
            spoken_dur = max(0.2, dur_check - 0.26)
            if words and len(script_words) >= 3:
                ratio = len(words) / float(len(script_words))
                tail_end = max(float(w.get("end", 0.0)) for w in words)
                hard_tail_cut = tail_end >= spoken_dur - 0.12 and ratio < 0.93
                if ratio < 0.72 or hard_tail_cut:
                    print(
                        f"DIALOGUE_CUTOFF_DETECTED ({b['id']}): spoken={len(words)}/{len(script_words)} "
                        f"ratio={ratio:.2f} tail={tail_end:.2f}/{spoken_dur:.2f}s -> re-synthesizing!"
                    )
                    repaired_live = False
                    if b.get("voice_family") == "gemini_charon" and kr.has_any:
                        for live_model in TTS_LIVE_MODELS:
                            for _k in range(max(1, kr.count)):
                                try:
                                    asyncio.run(
                                        _live_tts_batch(
                                            kr.current_key(),
                                            live_model,
                                            [(b["id"], b["hindi_narration"], Path(b["raw_wav"]))],
                                            voice_name=TTS_VOICE,
                                        )
                                    )
                                    new_dur = _condition_beat_wav(
                                        Path(b["raw_wav"]), Path(b["trim_wav"]), Path(b["cond_wav"])
                                    )
                                    new_words = _transcribe_beat(kr.get_client() if kr.has_any else None, Path(b["trim_wav"]), keyring=kr)
                                    if len(new_words) >= max(len(words) + 1, int(len(script_words) * 0.72)):
                                        b["duration"] = new_dur
                                        b["rms_db"] = _measure_wav_rms_db(Path(b["cond_wav"]))
                                        words = new_words
                                        repaired_live = True
                                        break
                                except Exception as exc_cut:
                                    kr.rotate_on_error(exc_cut, reason=f"cutoff_repair:{b['id']}")
                            if repaired_live:
                                break
                    if not repaired_live:
                        re_synthesize_beats_fallback([b], [b["id"]])
                        words = _transcribe_beat(kr.get_client() if kr.has_any else None, Path(b["trim_wav"]), keyring=kr)
                    repaired_dialogue_beats.append(b["id"])
                    print(f"DIALOGUE_REPAIRED ({b['id']}): words={len(words)}, dur={b['duration']:.2f}s")
            b["cached_words"] = words

        dur = float(b["duration"])
        timeline.append(
            {
                **b,
                "start": cursor,
                "end": cursor + dur,
                "words": words,
            }
        )
        concat_lines.append(f"file '{Path(b['cond_wav']).as_posix()}'")
        cursor += dur
        if idx < len(beat_records) - 1:
            concat_lines.append(f"file '{gap_wav.as_posix()}'")
            cursor += gap_pad
        if not (skip_transcribe_existing and b.get("cached_words") is not None):
            time.sleep(0.4)

    concat_lines.append(f"file '{tail_wav.as_posix()}'")
    cursor += tail_pad

    concat_file = work_dir / "audio_concat.txt"
    concat_file.write_text("\n".join(concat_lines), encoding="utf-8")

    master_dlg = work_dir / "master_dialogue.wav"
    run_ffmpeg(["-f", "concat", "-safe", "0", "-i", str(concat_file), "-c", "copy", str(master_dlg)])
    dlg_dur = probe_duration(master_dlg)

    # Guarantee Shorts stay strictly within 2m06s .. 2m54s (126s .. 174s)
    tempo = 1.0
    custom_bounds = profile.target_max_sec > 0.0 and profile.target_min_sec > 0.0
    if custom_bounds or profile.kind == "short":
        min_sec = profile.target_min_sec if custom_bounds else SHORT_MIN_SECONDS
        max_sec = profile.target_max_sec if custom_bounds else SHORT_MAX_SECONDS
        mid_target = (min_sec + max_sec) * 0.5
        if dlg_dur < min_sec:
            tempo = max(0.86, dlg_dur / ((min_sec + mid_target) * 0.5 if custom_bounds else 132.0))
        elif dlg_dur > max_sec:
            tempo = min(1.20, dlg_dur / ((max_sec + mid_target) * 0.5 if custom_bounds else 168.0))

        if abs(tempo - 1.0) > 0.005:
            scaled_dlg = work_dir / "master_dialogue_scaled.wav"
            run_ffmpeg(["-i", str(master_dlg), "-af", f"atempo={tempo:.5f}", "-ar", "48000", "-ac", "2", str(scaled_dlg)])
            scaled_dlg.replace(master_dlg)
            new_dur = probe_duration(master_dlg)
            print(f"SHORT_DURATION_ADJUSTED: {dlg_dur:.2f}s -> {new_dur:.2f}s (atempo={tempo:.4f})")
            dlg_dur = new_dur
            for bt in timeline:
                bt["start"] /= tempo
                bt["end"] /= tempo
                bt["duration"] /= tempo
                bt["words"] = [
                    {**w, "start": w["start"] / tempo, "end": w["end"] / tempo}
                    for w in (bt.get("words") or [])
                ]

    # Build SRT and ASS subtitle cues
    all_cues: list[dict[str, Any]] = []
    for bt in timeline:
        script_words = [
            w for w in bt["hindi_narration"].split() if w and w not in ("\u2014", "-")
        ]
        w_times = _align_script_words(script_words, bt["words"], bt["duration"])
        chunks: list[dict[str, Any]] = []
        cur: list[str] = []
        cur_start_idx = 0
        n_s = len(script_words)

        for si, tok in enumerate(script_words):
            if not cur:
                cur_start_idx = si
            cur.append(tok)
            rem = n_s - 1 - si
            char_len = len(" ".join(cur))
            is_punct_end = bool(re.search(r"[,|\u0964|!|\?]$", tok))
            should_break = (
                (len(cur) >= 3 and is_punct_end and rem >= 2)
                or (len(cur) >= 6 and rem >= 2)
                or (char_len >= 34 and len(cur) >= 4 and rem >= 2)
            )
            if should_break or si == n_s - 1:
                chunks.append(
                    {
                        "tokens": list(cur),
                        "word_spans": w_times[cur_start_idx : si + 1],
                        "rel_start": w_times[cur_start_idx][0],
                        "start": bt["start"] + w_times[cur_start_idx][0],
                        "end": bt["start"] + w_times[si][1],
                    }
                )
                cur = []

        for c_idx, ch in enumerate(chunks):
            if c_idx < len(chunks) - 1:
                ch["end"] = chunks[c_idx + 1]["start"]
            pal = _ASS_CAPTION_PALETTES[len(all_cues) % len(_ASS_CAPTION_PALETTES)]
            all_cues.append(
                {
                    "index": len(all_cues) + 1,
                    "start": ch["start"],
                    "end": max(ch["start"] + 0.35, ch["end"]),
                    "style": pal["style"],
                    "text": _split_cue_two_lines(ch["tokens"]),
                    "ass_text": _build_karaoke_ass_line(
                        ch["tokens"],
                        ch["word_spans"],
                        ch["rel_start"],
                        primary_colour=pal["primary"],
                        emphasis_colour=pal["emphasis"],
                    ),
                }
            )

    srt_lines = []
    for cue in all_cues:
        srt_lines.append(str(cue["index"]))
        srt_lines.append(f"{_format_srt_time(cue['start'])} --> {_format_srt_time(cue['end'])}")
        srt_lines.append(cue["text"])
        srt_lines.append("")
    srt_out_path.write_text("\n".join(srt_lines), encoding="utf-8")

    font_name = _detect_subtitle_font()
    badge_mv = 128 if profile.kind == "short" else 34
    badge_fs = 42 if profile.kind == "short" else 34
    palette_styles = "\n".join(
        f"Style: {pal['style']},{font_name},{profile.ass_fontsize},{pal['primary']},{pal['secondary']},"
        f"{pal['outline']},&HB8040814,-1,0,0,0,100,100,0.4,0,1,6,3.2,2,"
        f"{profile.ass_margin_l},{profile.ass_margin_r},{profile.ass_margin_v},1"
        for pal in _ASS_CAPTION_PALETTES
    )
    ass_header = (
        "[Script Info]\n"
        "Title: Steps of Tomorrow Hindi Captions\n"
        "ScriptType: v4.00+\n"
        "WrapStyle: 0\n"
        "ScaledBorderAndShadow: yes\n"
        f"PlayResX: {profile.width}\n"
        f"PlayResY: {profile.height}\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, "
        "BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, "
        "BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Default,{font_name},{profile.ass_fontsize},&H002EE6FF,&H00FFFFFF,&H002A0F08,"
        f"&HB8040814,-1,0,0,0,100,100,0.4,0,1,6,3.2,2,{profile.ass_margin_l},{profile.ass_margin_r},"
        f"{profile.ass_margin_v},1\n"
        f"{palette_styles}\n"
        f"Style: HookBadge,{font_name},{badge_fs},&H0024BFFB,&H00FFFFFF,&H0028130B,"
        f"&HD028130B,-1,0,0,0,100,100,0,0,3,16,0,8,60,60,{badge_mv},1\n"
        f"Style: ProgTrack,{font_name},20,&H55FFFFFF,&H00FFFFFF,&H00000000,"
        "&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1\n"
        f"Style: ProgFill,{font_name},20,&H00F8BD38,&H00FFFFFF,&H00000000,"
        "&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1\n\n"
        "[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )
    end_ass = _format_ass_time(dlg_dur)
    dur_ms = max(500, int(round(dlg_dur * 1000)))
    bar_h = 8 if profile.kind == "short" else 6
    ass_events = [
        # Top animated retention progress bar across full video duration
        f"Dialogue: 2,0:00:00.00,{end_ass},ProgTrack,,0,0,0,,"
        + rf"{{\an7\pos(0,0)\p1}}m 0 0 l {profile.width} 0 l {profile.width} {bar_h} l 0 {bar_h}{{\p0}}",
        f"Dialogue: 3,0:00:00.00,{end_ass},ProgFill,,0,0,0,,"
        + rf"{{\an7\pos(0,0)\clip(0,0,1,{bar_h})\t(0,{dur_ms},\clip(0,0,{profile.width},{bar_h}))\p1}}"
        + f"m 0 0 l {profile.width} 0 l {profile.width} {bar_h} l 0 {bar_h}{{\\p0}}",
    ]
    badge_clean = re.sub(r"[\r\n{}]+", " ", re.sub(r"#\S+", "", hook_badge_text)).strip()
    if badge_clean:
        if len(badge_clean) > 42:
            badge_clean = badge_clean[:39].rsplit(" ", 1)[0] + "..."
        hook_end = _format_ass_time(min(4.4, max(2.2, dlg_dur * 0.25)))
        ass_events.append(
            f"Dialogue: 2,0:00:00.20,{hook_end},HookBadge,,0,0,0,,"
            + r"{\fad(240,340)\fscx90\fscy90\t(0,180,\fscx100\fscy100)}"
            + badge_clean
        )

    ass_events.extend(
        f"Dialogue: 0,{_format_ass_time(c['start'])},{_format_ass_time(c['end'])},{c.get('style', 'Default')},,0,0,0,,"
        + r"{\fad(80,60)\blur2.8\t(0,125,\blur0.8)\fscx91\fscy91\t(0,115,\fscx103\fscy103)\t(115,195,\fscx100\fscy100)}"
        + str(c.get("ass_text") or c["text"].replace("\n", "\\N"))
        for c in all_cues
    )
    ass_out_path.write_text(ass_header + "\n".join(ass_events) + "\n", encoding="utf-8")
    print(f"DIALOGUE_INTEGRITY_OK: {len(beat_records)} beats | repaired={repaired_dialogue_beats} | dur={dlg_dur:.2f}s")

    return {
        "timeline": timeline,
        "master_dialogue": str(master_dlg),
        "dialogue_duration": dlg_dur,
        "cue_count": len(all_cues),
        "repaired_dialogue_beats": repaired_dialogue_beats,
    }


def load_render_profile(video_type: str, target_duration_spec: str = "") -> RenderProfile:
    """Return SHORT_PROFILE or LONG_PROFILE optionally tailored for a target duration."""
    return resolve_render_profile(video_type, target_duration_spec)
