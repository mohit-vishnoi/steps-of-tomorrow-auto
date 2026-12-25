"""Configuration defaults and channel asset paths for Steps of Tomorrow."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta, timezone
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
AUDIO_DIR = ROOT_DIR / "audio"
AUDIO_SPACE_DIR = AUDIO_DIR / "space"
AUDIO_MOTIVATIONAL_DIR = AUDIO_DIR / "motivational"
AUDIO_SFX_DIR = AUDIO_DIR / "sfx"
DEFAULT_TRANSITION_SFX_PATH = AUDIO_SFX_DIR / "transition_whoosh.mp3"
LOGO_PATH = ROOT_DIR / "steps-of-tomorrow-logo.png"
STATE_FILE = ROOT_DIR / "automation" / "topic_history.json"
NOTIFY_STATE_FILE = ROOT_DIR / "automation" / "daily_notify_state.json"
NOTIFY_FEED_FILE = ROOT_DIR / "automation" / "notification_feed.json"

IST = timezone(timedelta(hours=5, minutes=30))

CHANNEL_NAME = "Steps of Tomorrow"
DEFAULT_LANGUAGE = "hi"
DEFAULT_CATEGORY_ID = "28"  # Science & Technology (or general edu/story)
DEFAULT_FALLBACK_VIRAL_HOUR_IST = 17  # 5:00 PM IST fallback based on top channel views
DEFAULT_FALLBACK_VIRAL_MINUTE_IST = 0

TEXT_MODELS = ["gemini-3.5-flash-lite", "gemini-helium", "gemini-3.1-flash-lite", "gemini-4-hydrogen"]
TTS_UNARY_MODELS = ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"]
TTS_LIVE_MODELS = ["gemini-live-1", "gemini-4-live"]
TRANSCRIBE_MODELS = ["gemini-transcribe-1", "gemini-3.5-transcribe"]
TTS_VOICE = "Charon"

MIXKIT_LICENSE = "Music via Mixkit Stock Music Free License (https://mixkit.co/license/)"
INCOMPETECH_LICENSE = (
    "Licensed under Creative Commons: By Attribution 4.0 License\n"
    "http://creativecommons.org/licenses/by/4.0/"
)

BGM_TRACKS: dict[str, dict[str, object]] = {
    "martian_cowboy": {
        "path": AUDIO_SPACE_DIR / "space_07_martian_cowboy_ref_bgm.mp3",
        "mood": "Space, mystery, sci-fi suspense, cosmic hooks",
        "credit": f'"Martian Cowboy" by Kevin MacLeod (incompetech.com)\n{INCOMPETECH_LICENSE}',
    },
    "lightless_dawn": {
        "path": AUDIO_SPACE_DIR / "space_08_lightless_dawn_ref_bgm.mp3",
        "mood": "Deep cosmic wonder, universe documentary, philosophical reflection",
        "credit": f'"Lightless Dawn" by Kevin MacLeod (incompetech.com)\n{INCOMPETECH_LICENSE}',
    },
    "dreaming_big": {
        "path": AUDIO_MOTIVATIONAL_DIR / "mixkit_31_dreaming_big.mp3",
        "mood": "Inspiring success story, futuristic breakthroughs, uplifting motivation",
        "credit": f'"Dreaming Big" — {MIXKIT_LICENSE}',
    },
    "driving_ambition": {
        "path": AUDIO_MOTIVATIONAL_DIR / "mixkit_32_driving_ambition.mp3",
        "mood": "High-energy motivation, innovation, achievement, fast-paced facts",
        "credit": f'"Driving Ambition" — {MIXKIT_LICENSE}',
    },
    "epical_drums": {
        "path": AUDIO_MOTIVATIONAL_DIR / "mixkit_680_epical_drums.mp3",
        "mood": "Epic history, battles, power, dramatic revelations",
        "credit": f'"Epical Drums" — {MIXKIT_LICENSE}',
    },
    "just_keep_walking": {
        "path": AUDIO_MOTIVATIONAL_DIR / "mixkit_963_just_keep_walking.mp3",
        "mood": "Patience, perseverance, mindset, life lessons",
        "credit": f'"Just Keep Walking" — {MIXKIT_LICENSE}',
    },
    "bansuri_pain": {
        "path": AUDIO_DIR / "01_Bansuri_Heartbreak_Pain_Mixkit21.mp3",
        "mood": "Indian emotional story, reflection, poignant historical drama",
        "credit": f'"Sad Bansuri & Tanpura" — {MIXKIT_LICENSE}',
    },
    "emotional_strings": {
        "path": AUDIO_DIR / "04_Emotional_Strings_Climax_Mixkit714.mp3",
        "mood": "Emotional climax, inspiring human stories, cinematic drama",
        "credit": f'"Emotional Piano & Strings" — {MIXKIT_LICENSE}',
    },
    "haveli_tension": {
        "path": AUDIO_DIR / "05_Haveli_Tension_Sitar_Dhaka.mp3",
        "mood": "Indian mystery, suspense, historical intrigue",
        "credit": f'"Dhaka" by Kevin MacLeod (incompetech.com)\n{INCOMPETECH_LICENSE}',
    },
    "santoor_calm": {
        "path": AUDIO_DIR / "07_Santoor_Calm_Emotional_EasternThought.mp3",
        "mood": "Calm Indian heritage, philosophy, moral tales",
        "credit": f'"Eastern Thought" by Kevin MacLeod (incompetech.com)\n{INCOMPETECH_LICENSE}',
    },
}


@dataclass(frozen=True)
class RenderProfile:
    """Video format and rendering settings for Short vs Long videos."""

    kind: str
    width: int
    height: int
    fps: int
    plate_width: int
    plate_height: int
    target_beats: int
    max_words_per_beat: int
    ass_fontsize: int
    ass_margin_l: int
    ass_margin_r: int
    ass_margin_v: int


SHORT_MIN_WORDS = 315
SHORT_MAX_WORDS = 380
SHORT_TARGET_MIN_WORDS = 325
SHORT_TARGET_MAX_WORDS = 370
SHORT_MIN_SECONDS = 126.0
SHORT_MAX_SECONDS = 174.0
SHORT_IMAGES_PER_PHOTO_BEAT = 2
LONG_IMAGES_PER_PHOTO_BEAT = 3
SFX_MOODS = ("whoosh", "boom", "tick", "rise", "none")
TTS_LOCK_FALLBACK_VOICE = "hi-IN-MadhurNeural"

SHORT_PROFILE = RenderProfile(
    kind="short",
    width=1080,
    height=1920,
    fps=30,
    plate_width=1440,
    plate_height=2560,
    target_beats=10,
    max_words_per_beat=52,
    ass_fontsize=56,
    ass_margin_l=85,
    ass_margin_r=155,
    ass_margin_v=520,
)

LONG_PROFILE = RenderProfile(
    kind="long",
    width=1920,
    height=1080,
    fps=24,
    plate_width=1920,
    plate_height=1080,
    target_beats=18,
    max_words_per_beat=85,
    ass_fontsize=52,
    ass_margin_l=110,
    ass_margin_r=110,
    ass_margin_v=65,
)
