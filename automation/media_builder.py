"""Universal Browser + API image fetcher, Playwright Canvas renderer, and FFmpeg video assembler."""

from __future__ import annotations

import base64
import hashlib
import html as html_lib
import json
import math
import os
import random
import re
import struct
import subprocess
import threading
import wave
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any
from urllib.parse import quote_plus

import requests
from PIL import Image, ImageChops, ImageDraw, ImageStat
from playwright.sync_api import Page, sync_playwright

from .config import (
    BGM_TRACKS,
    CLOUDFLARE_WORKER_URL,
    DEFAULT_TRANSITION_SFX_PATH,
    LOGO_PATH,
    LONG_IMAGES_PER_PHOTO_BEAT,
    SAFETY_TAIL_SEC,
    SHORT_IMAGES_PER_PHOTO_BEAT,
    SPACE_BGM_KEYS,
    SPACE_BGM_ONLY,
    RenderProfile,
)
from .gemini_pipeline import probe_duration, run_ffmpeg

NASA_SEARCH_URL = "https://images-api.nasa.gov/search"
WIKIMEDIA_API_URL = "https://commons.wikimedia.org/w/api.php"
BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
API_UA = "StepsOfTomorrowAutoProducer/1.0 (https://github.com/steps-of-tomorrow)"

BLOCKED_STOCK_DOMAINS = (
    "shutterstock.com",
    "gettyimages.com",
    "istockphoto.com",
    "alamy.com",
    "123rf.com",
    "dreamstime.com",
    "depositphotos.com",
    "vecteezy.com",
    "dreamstime",
    "watermark",
)

SPACE_KEYWORDS = (
    "nasa",
    "hubble",
    "jwst",
    "chandra",
    "galaxy",
    "nebula",
    "black hole",
    "white hole",
    "planet",
    "exoplanet",
    "supernova",
    "cosmos",
    "space",
    "universe",
    "star",
    "sun",
    "solar",
    "mars",
    "jupiter",
    "saturn",
    "moon",
    "asteroid",
    "comet",
    "pulsar",
    "magnetar",
)

PLATE_TEMPLATE_HTML = r"""<!DOCTYPE html>
<html lang="hi">
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; width: __W__px; height: __H__px; overflow: hidden; background: #030712; }
  canvas { display: block; width: __W__px; height: __H__px; }
  img.preload { display: none; }
</style>
</head>
<body>
<img id="heroImg" class="preload" src="__IMG_SRC__">
<canvas id="c" width="__W__" height="__H__"></canvas>
<script>
const CFG = __PLATE_JSON__;
const IS_ENDCARD = __IS_ENDCARD__;
const IS_LONG = __IS_LONG__;
const FONT_STACK = '"Noto Sans Devanagari", "Nirmala UI", "DejaVu Sans", sans-serif';

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawStars(ctx, W, H, accent) {
  let seed = 4219;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  for (let i = 0; i < 320; i++) {
    const x = rand() * W;
    const y = rand() * H;
    const r = rand() * 2.2 + 0.4;
    const a = rand() * 0.75 + 0.15;
    ctx.fillStyle = (i % 19 === 0) ? accent : `rgba(235, 244, 255, ${a.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

function fitText(ctx, text, maxWidth, baseSize, bold) {
  let sz = baseSize;
  while (sz >= 20) {
    ctx.font = `${bold ? "bold " : "600 "}${sz}px ${FONT_STACK}`;
    if (ctx.measureText(text).width <= maxWidth) return sz;
    sz -= 2;
  }
  return sz;
}

function renderPlate() {
  const canvas = document.getElementById("c");
  const ctx = canvas.getContext("2d");
  const W = __W__, H = __H__;
  const accent = IS_ENDCARD ? "#fbbf24" : (CFG.accent || "#38bdf8");

  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#020614");
  bg.addColorStop(0.45, "#071028");
  bg.addColorStop(1, "#02040b");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const neb = ctx.createRadialGradient(W * 0.5, H * 0.3, 60, W * 0.5, H * 0.3, W * 0.65);
  neb.addColorStop(0, accent + "33");
  neb.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = neb;
  ctx.fillRect(0, 0, W, H);

  drawStars(ctx, W, H, accent);
  const img = document.getElementById("heroImg");

  if (!IS_LONG) {
    // 9:16 Vertical Shorts Plate (all visuals stay <= y=1410 so subtitles sit cleanly below)
    if (!IS_ENDCARD) {
      roundRectPath(ctx, 110, 165, 1220, 72, 36);
      ctx.fillStyle = "rgba(10, 18, 38, 0.88)";
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = accent;
      ctx.stroke();

      ctx.fillStyle = accent;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      fitText(ctx, CFG.tag, 1140, 34, true);
      ctx.fillText(CFG.tag, 720, 202);

      const cx = 720, cy = 535, r = 262;
      const halo = ctx.createRadialGradient(cx, cy, r * 0.78, cx, cy, r + 95);
      halo.addColorStop(0, accent + "66");
      halo.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 95, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      const iw = img.naturalWidth || 1920, ih = img.naturalHeight || 1080;
      const sc = Math.max((r * 2.4) / iw, (r * 2.4) / ih);
      ctx.drawImage(img, cx - (iw * sc) / 2, cy - (ih * sc) / 2, iw * sc, ih * sc);
      ctx.restore();

      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.lineWidth = 5;
      ctx.strokeStyle = accent;
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.fillStyle = "#ffffff";
      fitText(ctx, CFG.title, 1280, 60, true);
      ctx.fillText(CFG.title, 720, 875);

      ctx.fillStyle = "#cbd5e1";
      fitText(ctx, CFG.subtitle, 1280, 35, false);
      ctx.fillText(CFG.subtitle, 720, 945);

      const cardW = 392, cardH = 195, gap = 28;
      const startX = (W - (3 * cardW + 2 * gap)) / 2;
      const cardY = 1005;
      (CFG.stats || []).slice(0, 3).forEach((st, idx) => {
        const x = startX + idx * (cardW + gap);
        roundRectPath(ctx, x, cardY, cardW, cardH, 24);
        ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = accent + "99";
        ctx.stroke();
        ctx.fillStyle = accent;
        fitText(ctx, st.label, cardW - 36, 30, true);
        ctx.fillText(st.label, x + cardW / 2, cardY + 58);
        ctx.fillStyle = "#f8fafc";
        fitText(ctx, st.value, cardW - 36, 34, true);
        ctx.fillText(st.value, x + cardW / 2, cardY + 132);
      });

      roundRectPath(ctx, 84, 1245, 1272, 138, 28);
      ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
      ctx.fill();
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = accent;
      ctx.stroke();
      ctx.fillStyle = "#fef08a";
      fitText(ctx, CFG.callout, 1200, 38, true);
      ctx.fillText(CFG.callout, 720, 1316);
    } else {
      const cx = 720, cy = 365, r = 175;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      const iw = img.naturalWidth || 1024, ih = img.naturalHeight || 1024;
      const sc = Math.max((r * 2.08) / iw, (r * 2.08) / ih);
      ctx.drawImage(img, cx - (iw * sc) / 2, cy - (ih * sc) / 2, iw * sc, ih * sc);
      ctx.restore();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.lineWidth = 6;
      ctx.strokeStyle = "#fbbf24";
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#fbbf24";
      ctx.font = `bold 62px ${FONT_STACK}`;
      ctx.fillText("STEPS OF TOMORROW", 720, 610);
      ctx.fillStyle = "#e2e8f0";
      fitText(ctx, CFG.tagline, 1220, 36, false);
      ctx.fillText(CFG.tagline, 720, 675);

      const cw = 610, ch = 205, gx = 40, gy = 30;
      const sx = (W - (2 * cw + gx)) / 2, sy = 735;
      (CFG.items || []).slice(0, 4).forEach((it, idx) => {
        const col = idx % 2, row = Math.floor(idx / 2);
        const x = sx + col * (cw + gx), y = sy + row * (ch + gy);
        roundRectPath(ctx, x, y, cw, ch, 26);
        ctx.fillStyle = "rgba(15, 23, 42, 0.90)";
        ctx.fill();
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = it.color || "#38bdf8";
        ctx.stroke();
        ctx.fillStyle = it.color || "#38bdf8";
        fitText(ctx, it.name, cw - 40, 40, true);
        ctx.fillText(it.name, x + cw / 2, y + 68);
        ctx.fillStyle = "#f8fafc";
        fitText(ctx, it.desc, cw - 40, 32, true);
        ctx.fillText(it.desc, x + cw / 2, y + 142);
      });

      roundRectPath(ctx, 90, 1235, 1260, 145, 72);
      ctx.fillStyle = "#e11d48";
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = "#fde047";
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      fitText(ctx, CFG.cta, 1180, 40, true);
      ctx.fillText(CFG.cta, 720, 1308);
    }
  } else {
    // 16:9 Widescreen Long Documentary Plate (1920x1080)
    if (!IS_ENDCARD) {
      const cx = 420, cy = 460, r = 270;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      const iw = img.naturalWidth || 1920, ih = img.naturalHeight || 1080;
      const sc = Math.max((r * 2.2) / iw, (r * 2.2) / ih);
      ctx.drawImage(img, cx - (iw * sc) / 2, cy - (ih * sc) / 2, iw * sc, ih * sc);
      ctx.restore();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.lineWidth = 6;
      ctx.strokeStyle = accent;
      ctx.stroke();

      const rx = 770, rw = 1040;
      roundRectPath(ctx, rx, 130, rw, 64, 32);
      ctx.fillStyle = "rgba(10, 18, 38, 0.90)";
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = accent;
      ctx.stroke();
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = accent;
      fitText(ctx, CFG.tag, rw - 60, 28, true);
      ctx.fillText(CFG.tag, rx + 32, 162);

      ctx.fillStyle = "#ffffff";
      fitText(ctx, CFG.title, rw, 54, true);
      ctx.fillText(CFG.title, rx, 265);
      ctx.fillStyle = "#cbd5e1";
      fitText(ctx, CFG.subtitle, rw, 32, false);
      ctx.fillText(CFG.subtitle, rx, 335);

      const cw = 326, ch = 185, gap = 28;
      (CFG.stats || []).slice(0, 3).forEach((st, idx) => {
        const x = rx + idx * (cw + gap);
        roundRectPath(ctx, x, 405, cw, ch, 22);
        ctx.fillStyle = "rgba(15, 23, 42, 0.90)";
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = accent + "99";
        ctx.stroke();
        ctx.textAlign = "center";
        ctx.fillStyle = accent;
        fitText(ctx, st.label, cw - 30, 26, true);
        ctx.fillText(st.label, x + cw / 2, 460);
        ctx.fillStyle = "#f8fafc";
        fitText(ctx, st.value, cw - 30, 30, true);
        ctx.fillText(st.value, x + cw / 2, 530);
      });

      roundRectPath(ctx, rx, 640, rw, 120, 24);
      ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = accent;
      ctx.stroke();
      ctx.textAlign = "center";
      ctx.fillStyle = "#fef08a";
      fitText(ctx, CFG.callout, rw - 60, 34, true);
      ctx.fillText(CFG.callout, rx + rw / 2, 700);
    } else {
      const cx = 960, cy = 225, r = 135;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      const iw = img.naturalWidth || 1024, ih = img.naturalHeight || 1024;
      const sc = Math.max((r * 2.05) / iw, (r * 2.05) / ih);
      ctx.drawImage(img, cx - (iw * sc) / 2, cy - (ih * sc) / 2, iw * sc, ih * sc);
      ctx.restore();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.lineWidth = 6;
      ctx.strokeStyle = "#fbbf24";
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#fbbf24";
      ctx.font = `bold 54px ${FONT_STACK}`;
      ctx.fillText("STEPS OF TOMORROW", 960, 415);
      if (CFG.tagline) {
        ctx.fillStyle = "#94a3b8";
        fitText(ctx, CFG.tagline, 1400, 28, false);
        ctx.fillText(CFG.tagline, 960, 455);
      }

      const cw = 390, ch = 165, gap = 30;
      const sx = (W - (4 * cw + 3 * gap)) / 2;
      (CFG.items || []).slice(0, 4).forEach((it, idx) => {
        const x = sx + idx * (cw + gap);
        roundRectPath(ctx, x, 485, cw, ch, 22);
        ctx.fillStyle = "rgba(15, 23, 42, 0.90)";
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = it.color || "#38bdf8";
        ctx.stroke();
        ctx.fillStyle = it.color || "#38bdf8";
        fitText(ctx, it.name, cw - 32, 32, true);
        ctx.fillText(it.name, x + cw / 2, 540);
        ctx.fillStyle = "#f8fafc";
        fitText(ctx, it.desc, cw - 32, 26, true);
        ctx.fillText(it.desc, x + cw / 2, 600);
      });

      roundRectPath(ctx, 360, 710, 1200, 115, 58);
      ctx.fillStyle = "#e11d48";
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = "#fde047";
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      fitText(ctx, CFG.cta, 1120, 36, true);
      ctx.fillText(CFG.cta, 960, 768);
    }
  }
}

window.__PLATE_READY = false;
function __runPlateRender() {
  try {
    renderPlate();
  } finally {
    window.__PLATE_READY = true;
  }
}

window.addEventListener("load", () => {
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(__runPlateRender);
  } else {
    __runPlateRender();
  }
});
</script>
</body>
</html>
"""

THUMB_TEMPLATE_HTML = r"""<!DOCTYPE html>
<html lang="hi">
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; width: __W__px; height: __H__px; overflow: hidden; background: #040711; }
  canvas { display: block; width: __W__px; height: __H__px; }
  img.preload { display: none; }
</style>
</head>
<body>
<img id="img1" class="preload" src="__IMG1__">
<img id="img2" class="preload" src="__IMG2__">
<canvas id="c" width="__W__" height="__H__"></canvas>
<script>
const TH = __THUMB_JSON__;
const IS_LONG = __IS_LONG__;
const FONT_STACK = '"Noto Sans Devanagari", "Nirmala UI", "DejaVu Sans", sans-serif';

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fitText(ctx, text, maxWidth, baseSize, bold) {
  let sz = baseSize;
  while (sz >= 22) {
    ctx.font = `${bold ? "bold " : "600 "}${sz}px ${FONT_STACK}`;
    if (ctx.measureText(text).width <= maxWidth) return sz;
    sz -= 2;
  }
  return sz;
}

function renderThumb() {
  const canvas = document.getElementById("c");
  const ctx = canvas.getContext("2d");
  const W = __W__, H = __H__;
  const img1 = document.getElementById("img1");
  const img2 = document.getElementById("img2");

  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#050914");
  bg.addColorStop(0.5, "#0b132b");
  bg.addColorStop(1, "#04060e");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  if (!IS_LONG) {
    // 1440x2560 Shorts Thumbnail
    roundRectPath(ctx, 82, 95, 860, 96, 14);
    ctx.fillStyle = "#e11d48";
    ctx.fill();
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = "#ffffff";
    fitText(ctx, TH.pill, 790, 44, true);
    ctx.fillText(TH.pill, 118, 144);

    ctx.textAlign = "center";
    ctx.shadowColor = "rgba(0,0,0,0.9)";
    ctx.shadowBlur = 24;
    ctx.fillStyle = "#ffd60a";
    fitText(ctx, TH.headline_top, 1300, 128, true);
    ctx.fillText(TH.headline_top, 720, 325);
    ctx.fillStyle = "#ffffff";
    fitText(ctx, TH.headline_bottom, 1300, 116, true);
    ctx.fillText(TH.headline_bottom, 720, 490);
    ctx.shadowBlur = 0;

    ctx.fillStyle = "#0e172a";
    ctx.fillRect(62, 610, 1316, 165);
    ctx.fillStyle = "#ffd60a";
    ctx.fillRect(62, 610, 1316, 5);
    ctx.fillRect(62, 770, 1316, 5);
    ctx.fillStyle = "#ffffff";
    fitText(ctx, TH.sub_banner, 1240, 48, true);
    ctx.fillText(TH.sub_banner, 720, 694);

    const bx = 66, by = 855, bw = 1308, bh = 1195;
    ctx.save();
    roundRectPath(ctx, bx, by, bw, bh, 42);
    ctx.clip();

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + bw, by);
    ctx.lineTo(bx, by + bh);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(img1, bx - 120, by - 40, bw + 240, bh + 80);
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(bx + bw, by);
    ctx.lineTo(bx + bw, by + bh);
    ctx.lineTo(bx, by + bh);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(img2, bx - 120, by + 20, bw + 240, bh + 40);
    ctx.restore();

    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(bx + bw, by);
    ctx.lineTo(bx, by + bh);
    ctx.stroke();
    ctx.restore();

    roundRectPath(ctx, bx, by, bw, bh, 42);
    ctx.lineWidth = 7;
    ctx.strokeStyle = "#38bdf8";
    ctx.stroke();

    roundRectPath(ctx, 135, 2145, 1170, 170, 34);
    ctx.fillStyle = "#0a1020";
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = "#ffd60a";
    ctx.stroke();
    ctx.fillStyle = "#ffd60a";
    fitText(ctx, TH.bottom_callout, 1100, 60, true);
    ctx.fillText(TH.bottom_callout, 720, 2232);
  } else {
    // 1920x1080 Widescreen Long Thumbnail
    ctx.drawImage(img1, 0, 0, W, H);
    const grad = ctx.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, "rgba(2, 6, 23, 0.94)");
    grad.addColorStop(0.55, "rgba(2, 6, 23, 0.72)");
    grad.addColorStop(1, "rgba(2, 6, 23, 0.15)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    roundRectPath(ctx, 80, 90, 680, 74, 14);
    ctx.fillStyle = "#e11d48";
    ctx.fill();
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = "#ffffff";
    fitText(ctx, TH.pill, 630, 36, true);
    ctx.fillText(TH.pill, 110, 128);

    ctx.shadowColor = "rgba(0,0,0,0.9)";
    ctx.shadowBlur = 24;
    ctx.fillStyle = "#ffd60a";
    fitText(ctx, TH.headline_top, 1020, 112, true);
    ctx.fillText(TH.headline_top, 80, 300);
    ctx.fillStyle = "#ffffff";
    fitText(ctx, TH.headline_bottom, 1020, 100, true);
    ctx.fillText(TH.headline_bottom, 80, 445);
    ctx.shadowBlur = 0;

    ctx.fillStyle = "#e2e8f0";
    fitText(ctx, TH.sub_banner, 980, 42, true);
    ctx.fillText(TH.sub_banner, 80, 580);

    roundRectPath(ctx, 80, 720, 860, 118, 24);
    ctx.fillStyle = "rgba(10, 16, 32, 0.92)";
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = "#ffd60a";
    ctx.stroke();
    ctx.fillStyle = "#ffd60a";
    fitText(ctx, TH.bottom_callout, 790, 48, true);
    ctx.fillText(TH.bottom_callout, 115, 780);
  }
}

window.addEventListener("load", () => {
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(renderThumb);
  } else {
    renderThumb();
  }
});
</script>
</body>
</html>
"""


def _create_fallback_cosmos_image(dest: Path, seed: int) -> None:
    """Create a rich glowing nebula & starfield fallback image that never reads as black."""
    rng = random.Random(seed)
    w, h = 1920, 1080
    img = Image.new("RGB", (w, h), (10, 20, 48))
    draw = ImageDraw.Draw(img)
    # Soft layered radial glow blobs so even center 9:16 portrait crop stays vivid
    glow_palettes = [
        (32, 74, 155),
        (82, 46, 138),
        (24, 102, 132),
        (135, 76, 46),
    ]
    for gx, gy, gr, col in (
        (w // 2, h // 2, 460, glow_palettes[seed % len(glow_palettes)]),
        (w // 2 + rng.randint(-180, 180), h // 2 + rng.randint(-140, 140), 320, glow_palettes[(seed + 1) % len(glow_palettes)]),
        (w // 2, h // 2, 190, (90, 140, 210)),
    ):
        for step in range(8, 0, -1):
            frac = step / 8.0
            rad = int(gr * frac)
            blend = tuple(max(12, min(240, int(10 + col[c] * (1.0 - frac * 0.72)))) for c in range(3))
            draw.ellipse((gx - rad, gy - rad, gx + rad, gy + rad), fill=blend)
    for _ in range(520):
        x = rng.randint(0, w - 1)
        y = rng.randint(0, h - 1)
        r = rng.choice([1, 1, 2, 2, 3])
        c = rng.randint(185, 255)
        draw.ellipse((x - r, y - r, x + r, y + r), fill=(c, c, 255))
    img.save(dest, format="JPEG", quality=92)


def _measure_image_luma(img_path: Path) -> tuple[float, float]:
    """Return (mean_luma, std_luma) across the image center region."""
    with Image.open(img_path) as im:
        gray = im.convert("L")
        w, h = gray.size
        crop_w = min(w, max(64, int(h * 9 / 16)))
        left = max(0, (w - crop_w) // 2)
        center = gray.crop((left, 0, left + crop_w, h))
        st = ImageStat.Stat(center)
        return float(st.mean[0]), float(st.stddev[0])


_RUN_USED_URLS: dict[str, set[str]] = {}
_RUN_MIN_LUMA: dict[str, float] = {}
_RUN_PORTRAIT_CROP: dict[str, bool] = {}
_BAD_IMAGE_URL_HINTS = (
    "cartoon",
    "clipart",
    "infographic",
    "diagram",
    "coloring-page",
    "coloring_page",
    "free-vector",
    "watermark",
    "favicon",
    "emoji",
    "sticker",
    "sprite",
    "avatar",
)


def _is_clean_image_url(url: str) -> bool:
    low = url.lower()
    if not low.startswith(("http://", "https://")):
        return False
    if any(bad in low for bad in BLOCKED_STOCK_DOMAINS):
        return False
    if any(hint in low for hint in _BAD_IMAGE_URL_HINTS):
        return False
    if low.endswith((".svg", ".svgz", ".gif", ".ico")):
        return False
    return True


def _validate_and_save_image(
    raw_bytes: bytes,
    dest: Path,
    min_w: int = 600,
    min_h: int = 420,
    min_luma: float = 21.0,
    require_portrait_center: bool = True,
) -> bool:
    if len(raw_bytes) < 25_000:
        return False
    tmp_path = dest.with_suffix(".tmp")
    tmp_path.write_bytes(raw_bytes)
    try:
        with Image.open(tmp_path) as im:
            w, h = im.size
            if w >= min_w and h >= min_h:
                rgb = im.convert("RGB")
                gray = rgb.convert("L")
                full_stat = ImageStat.Stat(gray)
                if full_stat.mean[0] < min_luma or full_stat.stddev[0] < 13.0:
                    return False
                if require_portrait_center:
                    # Reject wide images whose 9:16 portrait center strip is empty black void
                    crop_w = min(w, max(64, int(h * 9 / 16)))
                    left = max(0, (w - crop_w) // 2)
                    c_stat = ImageStat.Stat(gray.crop((left, 0, left + crop_w, h)))
                    if c_stat.mean[0] < max(14.0, min_luma - 2.0) or c_stat.stddev[0] < 11.0:
                        return False
                rgb.save(dest, format="JPEG", quality=92)
                return True
    except Exception:
        pass
    finally:
        tmp_path.unlink(missing_ok=True)
    return False


def _try_download_url(
    url: str,
    dest: Path,
    page: Page | None = None,
    min_w: int = 600,
    min_h: int = 420,
    skip_used: bool = True,
) -> bool:
    if not _is_clean_image_url(url):
        return False
    run_key = str(dest.parent.resolve())
    used = _RUN_USED_URLS.setdefault(run_key, set())
    min_luma = _RUN_MIN_LUMA.get(run_key, 21.0)
    portrait_crop = _RUN_PORTRAIT_CROP.get(run_key, True)
    norm_url = url.split("#", 1)[0].strip()
    if skip_used and norm_url in used:
        return False
    should_try_browser = False
    try:
        resp = requests.get(
            url,
            headers={"User-Agent": BROWSER_UA, "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"},
            timeout=10,
        )
        if resp.ok and _validate_and_save_image(
            resp.content,
            dest,
            min_w=min_w,
            min_h=min_h,
            min_luma=min_luma,
            require_portrait_center=portrait_crop,
        ):
            used.add(norm_url)
            return True
        if resp.status_code in (401, 403, 406, 429):
            should_try_browser = True
    except Exception:
        pass
    if page is not None and should_try_browser:
        try:
            api_resp = page.context.request.get(url, timeout=10_000)
            if api_resp.ok and _validate_and_save_image(
                api_resp.body(),
                dest,
                min_w=min_w,
                min_h=min_h,
                min_luma=min_luma,
                require_portrait_center=portrait_crop,
            ):
                used.add(norm_url)
                return True
        except Exception:
            pass
    return False


def _nasa_url_rank(url: str) -> tuple[int, str]:
    low = url.lower()
    if "~large" in low:
        return (0, low)
    if "~orig" in low:
        return (1, low)
    return (2, low)


def _try_nasa_api(query: str, dest: Path) -> bool:
    queries = [query]
    short_q = " ".join(query.split()[:3]).strip()
    if short_q and short_q.lower() != query.lower():
        queries.append(short_q)

    fallback_urls: list[str] = []
    for nasa_q in queries:
        try:
            resp = requests.get(
                NASA_SEARCH_URL,
                params={"q": nasa_q, "media_type": "image"},
                timeout=20,
            )
            if not resp.ok:
                continue
            items = resp.json().get("collection", {}).get("items") or []
            for item in items[:8]:
                href = item.get("href")
                if not href:
                    continue
                coll = requests.get(href, timeout=15)
                if not coll.ok:
                    continue
                urls = coll.json()
                preferred = sorted(
                    (
                        u
                        for u in urls
                        if isinstance(u, str)
                        and u.lower().endswith((".jpg", ".jpeg", ".png"))
                        and any(tag in u.lower() for tag in ("~large", "~medium", "~orig"))
                    ),
                    key=_nasa_url_rank,
                )
                for img_url in preferred[:3]:
                    if _try_download_url(img_url, dest, min_w=900, min_h=540):
                        return True
                    fallback_urls.append(img_url)
        except Exception as exc:
            print(f"NASA_WARN ({nasa_q}): {exc}")

    for img_url in fallback_urls[:6]:
        if _try_download_url(img_url, dest, min_w=600, min_h=420):
            return True
    return False


def _try_wikimedia_api(query: str, dest: Path) -> bool:
    try:
        resp = requests.get(
            WIKIMEDIA_API_URL,
            params={
                "action": "query",
                "generator": "search",
                "gsrsearch": query,
                "gsrnamespace": 6,
                "gsrlimit": 8,
                "prop": "imageinfo",
                "iiprop": "url|size|mime",
                "iiurlwidth": 1600,
                "format": "json",
            },
            headers={"User-Agent": API_UA},
            timeout=20,
        )
        if not resp.ok:
            return False
        pages = (resp.json().get("query") or {}).get("pages") or {}
        for _, page_obj in pages.items():
            infos = page_obj.get("imageinfo") or []
            if not infos:
                continue
            ii = infos[0]
            mime = str(ii.get("mime", "")).lower()
            if mime not in ("image/jpeg", "image/png", "image/webp"):
                continue
            if int(ii.get("width") or 0) < 700 or int(ii.get("height") or 0) < 450:
                continue
            img_url = ii.get("thumburl") or ii.get("url")
            if img_url and _try_download_url(str(img_url), dest):
                return True
    except Exception as exc:
        print(f"WIKIMEDIA_WARN ({query}): {exc}")
    return False


def _try_pexels_or_pixabay_api(query: str, dest: Path) -> bool:
    pexels_key = os.environ.get("PEXELS_API_KEY", "").strip()
    if pexels_key:
        try:
            resp = requests.get(
                "https://api.pexels.com/v1/search",
                params={"query": query, "per_page": 6},
                headers={"Authorization": pexels_key},
                timeout=20,
            )
            if resp.ok:
                for ph in resp.json().get("photos") or []:
                    u = (ph.get("src") or {}).get("large2x") or (ph.get("src") or {}).get("large")
                    if u and _try_download_url(u, dest):
                        return True
        except Exception as exc:
            print(f"PEXELS_WARN ({query}): {exc}")

    pixabay_key = os.environ.get("PIXABAY_API_KEY", "").strip()
    if pixabay_key:
        try:
            resp = requests.get(
                "https://pixabay.com/api/",
                params={"key": pixabay_key, "q": query, "image_type": "photo", "per_page": 6},
                timeout=20,
            )
            if resp.ok:
                for hit in resp.json().get("hits") or []:
                    u = hit.get("largeImageURL") or hit.get("webformatURL")
                    if u and _try_download_url(u, dest):
                        return True
        except Exception as exc:
            print(f"PIXABAY_WARN ({query}): {exc}")
    return False


def _validate_and_save_video(url: str, dest_mp4: Path, min_luma: float = 21.0) -> bool:
    """Download, size/duration-check, and brightness-verify an MP4 stock video clip."""
    run_key = str(dest_mp4.parent.resolve())
    used = _RUN_USED_URLS.setdefault(run_key, set())
    norm_url = url.split("#", 1)[0].strip()
    if not norm_url.startswith(("http://", "https://")) or norm_url in used:
        return False

    tmp_mp4 = dest_mp4.with_suffix(".tmp.mp4")
    thumb_chk = dest_mp4.with_suffix(".chk.jpg")
    try:
        with requests.get(url, headers={"User-Agent": BROWSER_UA}, stream=True, timeout=20) as resp:
            if not resp.ok:
                return False
            c_len = int(resp.headers.get("Content-Length") or 0)
            if c_len > 35 * 1024 * 1024:
                return False
            total = 0
            with tmp_mp4.open("wb") as fh:
                for chunk in resp.iter_content(chunk_size=65536):
                    if not chunk:
                        continue
                    total += len(chunk)
                    if total > 35 * 1024 * 1024:
                        return False
                    fh.write(chunk)
        if total < 80_000:
            return False

        probe = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height:format=duration",
                "-of",
                "json",
                str(tmp_mp4),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if probe.returncode != 0:
            return False
        pdata = json.loads(probe.stdout or "{}")
        streams = pdata.get("streams") or []
        dur = float((pdata.get("format") or {}).get("duration") or 0.0)
        if not streams or dur < 2.5:
            return False
        vw = int(streams[0].get("width") or 0)
        vh = int(streams[0].get("height") or 0)
        if vw < 480 or vh < 480:
            return False

        for sample_t in (0.45, max(0.6, dur * 0.45), max(0.8, min(dur - 0.4, dur * 0.85))):
            thumb_chk.unlink(missing_ok=True)
            run_ffmpeg(["-ss", f"{sample_t:.2f}", "-i", str(tmp_mp4), "-frames:v", "1", "-q:v", "4", str(thumb_chk)])
            if not thumb_chk.exists() or thumb_chk.stat().st_size <= 0:
                return False
            mean_luma, std_luma = _measure_image_luma(thumb_chk)
            if mean_luma < min_luma or std_luma < 11.0:
                return False

        tmp_mp4.replace(dest_mp4)
        used.add(norm_url)
        return True
    except Exception:
        return False
    finally:
        tmp_mp4.unlink(missing_ok=True)
        thumb_chk.unlink(missing_ok=True)


def _try_pexels_video_api(query: str, dest_mp4: Path, is_portrait: bool) -> bool:
    pexels_key = os.environ.get("PEXELS_API_KEY", "").strip()
    if not pexels_key:
        return False
    try:
        resp = requests.get(
            "https://api.pexels.com/videos/search",
            params={
                "query": query,
                "orientation": "portrait" if is_portrait else "landscape",
                "per_page": 6,
            },
            headers={"Authorization": pexels_key},
            timeout=20,
        )
        if not resp.ok:
            return False
        for vid in resp.json().get("videos") or []:
            if float(vid.get("duration") or 0) < 3.0:
                continue
            files = [
                f
                for f in (vid.get("video_files") or [])
                if str(f.get("file_type") or "").startswith("video/mp4") and f.get("link")
            ]
            files.sort(key=lambda f: abs(int(f.get("width") or 1280) - (1080 if is_portrait else 1280)))
            for vf in files[:2]:
                if _validate_and_save_video(str(vf["link"]), dest_mp4):
                    return True
    except Exception as exc:
        print(f"PEXELS_VIDEO_WARN ({query}): {exc}")
    return False


def _try_pixabay_video_api(query: str, dest_mp4: Path) -> bool:
    pixabay_key = os.environ.get("PIXABAY_API_KEY", "").strip()
    if not pixabay_key:
        return False
    queries = [query.strip()]
    words = query.strip().split()
    if len(words) > 2:
        queries.append(" ".join(words[:2]))
    queries.append("space galaxy universe")
    seen: set[str] = set()
    for q in queries:
        if not q or q.lower() in seen:
            continue
        seen.add(q.lower())
        try:
            resp = requests.get(
                "https://pixabay.com/api/videos/",
                params={"key": pixabay_key, "q": q, "per_page": 8, "min_duration": 3},
                timeout=20,
            )
            if not resp.ok:
                continue
            for hit in resp.json().get("hits") or []:
                vids = hit.get("videos") or {}
                for size_key in ("medium", "large", "small"):
                    vinfo = vids.get(size_key) or {}
                    u = vinfo.get("url")
                    if u and int(vinfo.get("width") or 0) >= 640 and _validate_and_save_video(str(u), dest_mp4, min_luma=12.0):
                        return True
        except Exception as exc:
            print(f"PIXABAY_VIDEO_WARN ({q}): {exc}")
    return False


def _try_nasa_video_api(query: str, dest_mp4: Path) -> bool:
    words = query.split()
    candidates = [" ".join(words[:3]).strip() or query, "deep space galaxy", "nebula stars cosmos"]
    seen: set[str] = set()
    for short_q in candidates:
        if not short_q or short_q.lower() in seen:
            continue
        seen.add(short_q.lower())
        try:
            resp = requests.get(
                NASA_SEARCH_URL,
                params={"q": short_q, "media_type": "video"},
                timeout=15,
            )
            if not resp.ok:
                continue
            items = resp.json().get("collection", {}).get("items") or []
            for item in items[:6]:
                href = item.get("href")
                if not href:
                    continue
                coll = requests.get(href, timeout=12)
                if not coll.ok:
                    continue
                mp4s = sorted(
                    (
                        u
                        for u in coll.json()
                        if isinstance(u, str)
                        and u.lower().endswith(".mp4")
                        and not any(bad in u.lower() for bad in ("_thumb", "audio"))
                    ),
                    key=lambda u: (
                        0 if "~medium" in u.lower() else (1 if "~small" in u.lower() else (2 if "~large" in u.lower() else 3)),
                        u,
                    ),
                )
                for u in mp4s[:3]:
                    if _validate_and_save_video(u, dest_mp4, min_luma=10.0):
                        return True
        except Exception as exc:
            print(f"NASA_VIDEO_WARN ({short_q}): {exc}")
    return False


def _try_download_stock_video(query: str, dest_mp4: Path, is_portrait: bool) -> bool:
    """Fetch an HD MP4 stock B-roll clip from Pexels, Pixabay, or NASA Video (always space-enabled)."""
    if _try_pexels_video_api(query, dest_mp4, is_portrait=is_portrait):
        print(f"VID_BROLL_OK [Pexels]: {query}")
        return True
    if _try_pixabay_video_api(query, dest_mp4):
        print(f"VID_BROLL_OK [Pixabay]: {query}")
        return True
    if _try_nasa_video_api(query, dest_mp4):
        print(f"VID_BROLL_OK [NASA]: {query}")
        return True
    print(f"VID_BROLL_MISS: {query}")
    return False


def _try_browser_image_search(query: str, dest: Path, page: Page) -> bool:
    """Use headless Chromium browser to search & download high-res images for ANY topic."""
    photo_query = f"{query} -cartoon -clipart -infographic -diagram -vector -poster -text -watermark"
    encoded_photo = quote_plus(photo_query)
    encoded_wiki = quote_plus(query)
    search_urls = [
        f"https://www.bing.com/images/search?q={encoded_photo}&qft=+filterui:imagesize-large+filterui:photo-photo",
        f"https://www.bing.com/images/search?q={encoded_photo}&qft=+filterui:imagesize-large",
        f"https://commons.wikimedia.org/w/index.php?search={encoded_wiki}&title=Special:MediaSearch&type=image",
    ]
    for s_url in search_urls:
        try:
            page.goto(s_url, wait_until="domcontentloaded", timeout=15_000)
            page.wait_for_timeout(900)
            candidates: list[str] = []

            if "bing.com" in s_url:
                raw_attrs = page.eval_on_selector_all(
                    "a.iusc",
                    "els => els.slice(0, 15).map(e => e.getAttribute('m') || '')",
                )
                for raw_m in raw_attrs:
                    if not raw_m:
                        continue
                    try:
                        meta = json.loads(html_lib.unescape(raw_m))
                        if meta.get("murl"):
                            candidates.append(str(meta["murl"]))
                    except Exception:
                        continue
                if not candidates:
                    content = page.content()
                    for m in re.finditer(r'm="([^"]*murl[^"]*)"', content):
                        try:
                            meta = json.loads(html_lib.unescape(m.group(1)))
                            if meta.get("murl"):
                                candidates.append(str(meta["murl"]))
                        except Exception:
                            continue
            else:
                img_urls = page.eval_on_selector_all(
                    "img.sd-image, img",
                    "els => els.map(e => e.getAttribute('data-src') || e.src || '').filter(Boolean)",
                )
                candidates.extend(
                    u.replace("/thumb/", "/").rsplit("/", 1)[0]
                    if "/thumb/" in u and any(ext in u.lower() for ext in (".jpg/", ".jpeg/", ".png/"))
                    else u
                    for u in img_urls
                )

            for cand in candidates[:6]:
                if _try_download_url(cand, dest, page=page):
                    return True
        except Exception as exc:
            print(f"BROWSER_IMG_WARN ({s_url[:60]}): {exc}")
    return False


_URL_LOCK = threading.Lock()


def _get_cloudflare_worker_url() -> str:
    return (
        os.environ.get("CLOUDFLARE_WORKER_URL", "").strip()
        or os.environ.get("PORTAL_API_URL", "").strip()
        or CLOUDFLARE_WORKER_URL
    ).rstrip("/")


def _build_cf_pipeline_auth() -> str:
    secret = (
        os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
        or os.environ.get("GH_PAT", "").strip()
    )
    if not secret:
        return ""
    return hashlib.sha256(f"sot-ai-img:{secret}".encode("utf-8")).hexdigest()


def _try_cloudflare_ai_image(
    prompt: str,
    dest: Path,
    *,
    is_portrait: bool = False,
    style_guide: str = "",
    seed: int | None = None,
    min_luma: float = 16.0,
) -> bool:
    """Generate a photorealistic custom image via Cloudflare Workers AI (matching real-photo style)."""
    clean_p = str(prompt or "").strip()
    if not clean_p:
        return False
    style_suffix = (
        f"{style_guide.strip()}, "
        if style_guide.strip()
        else "natural 35mm documentary photography, film realism, balanced contrast, "
    )
    full_prompt = (
        f"{clean_p}. {style_suffix}"
        "Photorealistic real-world DSLR camera shot, authentic textures, cinematic atmospheric depth, "
        "no cartoon, no anime, no text overlay, no watermark."
    )[:1180]
    w, h = (720, 1280) if is_portrait else (1280, 720)
    aspect = "9:16" if is_portrait else "16:9"

    # 1. Preferred path: our Cloudflare Worker edge endpoint with bound Workers AI (env.AI)
    worker_url = _get_cloudflare_worker_url()
    pipe_auth = _build_cf_pipeline_auth()
    if worker_url and pipe_auth:
        try:
            body: dict[str, Any] = {
                "action": "generate_ai_image",
                "prompt": full_prompt,
                "aspect_ratio": aspect,
                "width": w,
                "height": h,
                "pipeline_auth": pipe_auth,
            }
            if seed is not None:
                body["seed"] = int(seed)
            resp = requests.post(
                f"{worker_url}/ai_image",
                json=body,
                headers={"X-Pipeline-Auth": pipe_auth, "Content-Type": "application/json"},
                timeout=45,
            )
            if resp.ok:
                data = resp.json()
                b64_img = str(data.get("image_base64") or "").strip()
                if data.get("ok") and b64_img:
                    raw_bytes = base64.b64decode(b64_img)
                    if _validate_and_save_image(
                        raw_bytes,
                        dest,
                        min_w=512,
                        min_h=512,
                        min_luma=min_luma,
                        require_portrait_center=is_portrait,
                    ):
                        print(f"IMG_OK [CloudflareAI:{data.get('model', 'flux')}]: {clean_p[:70]}")
                        return True
        except Exception as exc:
            print(f"CF_WORKER_IMG_WARN ({clean_p[:50]}): {exc}")

    # 2. Optional direct Cloudflare REST API fallback if credentials are configured
    cf_acct = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "").strip()
    cf_tok = os.environ.get("CLOUDFLARE_API_TOKEN", "").strip()
    if cf_acct and cf_tok:
        for model in ("@cf/black-forest-labs/flux-2-klein-9b", "@cf/black-forest-labs/flux-2-klein-4b"):
            try:
                files = {
                    "prompt": (None, full_prompt),
                    "width": (None, str(w)),
                    "height": (None, str(h)),
                }
                if seed is not None:
                    files["seed"] = (None, str(int(seed)))
                resp = requests.post(
                    f"https://api.cloudflare.com/client/v4/accounts/{cf_acct}/ai/run/{model}",
                    headers={"Authorization": f"Bearer {cf_tok}"},
                    files=files,
                    timeout=45,
                )
                if resp.ok:
                    ctype = (resp.headers.get("Content-Type") or "").lower()
                    if "json" in ctype:
                        b64_img = str(((resp.json().get("result") or {}).get("image")) or "")
                        raw_bytes = base64.b64decode(b64_img) if b64_img else b""
                    else:
                        raw_bytes = resp.content
                    if raw_bytes and _validate_and_save_image(
                        raw_bytes,
                        dest,
                        min_w=512,
                        min_h=512,
                        min_luma=min_luma,
                        require_portrait_center=is_portrait,
                    ):
                        print(f"IMG_OK [CloudflareDirect:{model}]: {clean_p[:70]}")
                        return True
            except Exception as exc:
                print(f"CF_DIRECT_IMG_WARN ({model}): {exc}")
    return False


def _download_nonbrowser_image(
    query: str,
    dest: Path,
    *,
    ai_prompt: str = "",
    style_guide: str = "",
    prefer_ai: bool = False,
    is_portrait: bool = False,
    seed: int = 0,
) -> bool:
    """Thread-safe fast image resolver using Cloudflare Workers AI + NASA + Stock + Wikimedia APIs."""
    q_low = query.lower()
    is_space = any(kw in q_low for kw in SPACE_KEYWORDS)
    if prefer_ai and _try_cloudflare_ai_image(
        ai_prompt or query, dest, is_portrait=is_portrait, style_guide=style_guide, seed=seed
    ):
        return True
    if is_space and _try_nasa_api(query, dest):
        print(f"IMG_OK [NASA]: {query}")
        return True
    if _try_pexels_or_pixabay_api(query, dest):
        print(f"IMG_OK [StockAPI]: {query}")
        return True
    if _try_wikimedia_api(query, dest):
        print(f"IMG_OK [Wikimedia]: {query}")
        return True
    if not is_space and _try_nasa_api(query, dest):
        print(f"IMG_OK [NASA-Fallback]: {query}")
        return True
    return False


def _download_topic_image(
    query: str,
    dest: Path,
    page: Page | None,
    seed: int,
    *,
    ai_prompt: str = "",
    style_guide: str = "",
    prefer_ai: bool = False,
    is_portrait: bool = False,
) -> Path:
    """Multi-source image resolver blending web photos, stock APIs, and Cloudflare Workers AI realism."""
    if prefer_ai and _try_cloudflare_ai_image(
        ai_prompt or query, dest, is_portrait=is_portrait, style_guide=style_guide, seed=seed
    ):
        return dest

    q_low = query.lower()
    is_space = any(kw in q_low for kw in SPACE_KEYWORDS)

    if is_space and _try_nasa_api(query, dest):
        print(f"IMG_OK [NASA]: {query}")
        return dest
    if _try_pexels_or_pixabay_api(query, dest):
        print(f"IMG_OK [StockAPI]: {query}")
        return dest
    if page is not None and _try_browser_image_search(query, dest, page):
        print(f"IMG_OK [Browser]: {query}")
        return dest
    if _try_wikimedia_api(query, dest):
        print(f"IMG_OK [Wikimedia]: {query}")
        return dest
    if not is_space and _try_nasa_api(query, dest):
        print(f"IMG_OK [NASA-Fallback]: {query}")
        return dest
    if not prefer_ai and _try_cloudflare_ai_image(
        ai_prompt or query, dest, is_portrait=is_portrait, style_guide=style_guide, seed=seed
    ):
        return dest

    print(f"IMG_FALLBACK [Procedural]: {query}")
    _create_fallback_cosmos_image(dest, seed)
    return dest


def _validate_audio_file(audio_path: Path, min_dur: float, max_dur: float) -> bool:
    try:
        probe = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=codec_type:format=duration",
                "-of",
                "json",
                str(audio_path),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if probe.returncode != 0:
            return False
        pdata = json.loads(probe.stdout or "{}")
        if not (pdata.get("streams") or []):
            return False
        dur = float((pdata.get("format") or {}).get("duration") or 0.0)
        return min_dur <= dur <= max_dur
    except Exception:
        return False


def _try_download_binary(url: str, dest: Path, page: Page | None = None, min_bytes: int = 8_000) -> bool:
    should_try_browser = False
    try:
        resp = requests.get(url, headers={"User-Agent": BROWSER_UA}, timeout=15)
        if resp.ok and len(resp.content) >= min_bytes:
            dest.write_bytes(resp.content)
            return True
        if resp.status_code in (401, 403, 406, 429):
            should_try_browser = True
    except Exception:
        pass
    if page is not None and should_try_browser:
        try:
            api_resp = page.context.request.get(url, timeout=15_000)
            if api_resp.ok and len(api_resp.body()) >= min_bytes:
                dest.write_bytes(api_resp.body())
                return True
        except Exception:
            pass
    return False


def _download_dynamic_bgm(
    bgm_id: str,
    bgm_query: str,
    force_download: bool,
    work_dir: Path,
    page: Page,
) -> tuple[Path, str]:
    """Use curated `audio/space/` BGM tracks (per channel rule) before any online fallback."""
    if SPACE_BGM_ONLY:
        chosen_key = bgm_id if bgm_id in SPACE_BGM_KEYS else ""
        if not chosen_key:
            q_low = str(bgm_query or "").lower()
            chosen_key = "martian_cowboy" if any(w in q_low for w in ("mystery", "thriller", "suspense", "black hole", "danger", "mars", "sci-fi")) else "lightless_dawn"
        for cand in (chosen_key, *SPACE_BGM_KEYS):
            info = BGM_TRACKS.get(cand)
            if info:
                p = Path(str(info["path"]))
                if p.exists():
                    print(f"BGM_SPACE_LOCK_OK: {cand} ({p.name})")
                    return p, str(info["credit"])

    if not force_download and bgm_id in BGM_TRACKS:
        local_info = BGM_TRACKS[bgm_id]
        local_path = Path(str(local_info["path"]))
        if local_path.exists():
            print(f"BGM_LOCAL_OK: {bgm_id} ({local_path.name})")
            return local_path, str(local_info["credit"])

    bgm_dir = work_dir / "bgm_dl"
    bgm_dir.mkdir(parents=True, exist_ok=True)
    raw_dl = bgm_dir / "downloaded_bgm.mp3"
    query = (bgm_query or "cinematic ambient documentary").strip()
    slug_word = re.sub(r"[^a-z0-9]+", "-", query.lower()).strip("-").split("-")[0] or "cinematic"

    # 1. Mixkit Free Stock Music (via browser & page scrape)
    mixkit_urls = [
        f"https://mixkit.co/free-stock-music/?q={quote_plus(query)}",
        f"https://mixkit.co/free-stock-music/{slug_word}/",
        "https://mixkit.co/free-stock-music/cinematic/",
    ]
    for m_url in mixkit_urls:
        try:
            page.goto(m_url, wait_until="domcontentloaded", timeout=15_000)
            page.wait_for_timeout(900)
            html_txt = page.content()
            matches = re.findall(r"https://assets\.mixkit\.co/music/[^\"'\s]+\.mp3", html_txt)
            for mp3_url in matches[:3]:
                if _try_download_binary(mp3_url, raw_dl, page=page, min_bytes=120_000):
                    if _validate_audio_file(raw_dl, min_dur=20.0, max_dur=900.0):
                        print(f"BGM_DOWNLOAD_OK [Mixkit]: {mp3_url}")
                        return raw_dl, "Music via Mixkit Stock Music Free License (https://mixkit.co/license/)"
        except Exception as exc:
            print(f"BGM_MIXKIT_WARN ({m_url}): {exc}")

    # 2. Archive.org CC/Public Domain Audio Fallback
    try:
        ar = requests.get(
            "https://archive.org/advancedsearch.php",
            params={
                "q": f"{query} AND mediatype:(audio)",
                "fl[]": ["identifier", "title"],
                "rows": 5,
                "output": "json",
            },
            headers={"User-Agent": API_UA},
            timeout=20,
        )
        if ar.ok:
            for doc in (ar.json().get("response") or {}).get("docs") or []:
                ident = doc.get("identifier")
                if not ident:
                    continue
                meta = requests.get(f"https://archive.org/metadata/{ident}", timeout=15)
                if not meta.ok:
                    continue
                for fobj in meta.json().get("files") or []:
                    fname = str(fobj.get("name", ""))
                    if fname.lower().endswith(".mp3"):
                        dl_url = f"https://archive.org/download/{ident}/{fname}"
                        if _try_download_binary(dl_url, raw_dl, min_bytes=150_000):
                            if _validate_audio_file(raw_dl, min_dur=25.0, max_dur=1200.0):
                                print(f"BGM_DOWNLOAD_OK [Archive]: {dl_url}")
                                return raw_dl, f"Music via Internet Archive: {doc.get('title', ident)}"
    except Exception as exc:
        print(f"BGM_ARCHIVE_WARN: {exc}")

    # 3. Safe fallback to local library track
    fallback = BGM_TRACKS["lightless_dawn"]
    print("BGM_FALLBACK_LOCAL: lightless_dawn")
    return Path(str(fallback["path"])), str(fallback["credit"])


def _synth_fallback_sfx(sfx_query: str, dest_wav: Path) -> bool:
    """Synthesize broadcast-ready mood SFX (boom, tick, rise, or airy whoosh) via FFmpeg."""
    q = sfx_query.lower().strip()
    try:
        if any(k in q for k in ("boom", "impact", "hit", "thunder", "explosion", "dramatic")):
            run_ffmpeg(
                [
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=56:duration=0.90:sample_rate=48000",
                    "-af",
                    "aresample=48000,pan=stereo|c0=c0|c1=c0,afade=t=in:st=0:d=0.03,afade=t=out:st=0.14:d=0.76,volume=-19dB",
                    "-ar",
                    "48000",
                    "-ac",
                    "2",
                    str(dest_wav),
                ]
            )
            return True
        if any(k in q for k in ("tick", "ui", "chime", "data", "plate", "pop")):
            run_ffmpeg(
                [
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=1180:duration=0.22:sample_rate=48000",
                    "-af",
                    "aresample=48000,pan=stereo|c0=c0|c1=c0,afade=t=in:st=0:d=0.008,afade=t=out:st=0.04:d=0.18,volume=-22dB",
                    "-ar",
                    "48000",
                    "-ac",
                    "2",
                    str(dest_wav),
                ]
            )
            return True
        if any(k in q for k in ("rise", "swell", "build", "tension")):
            run_ffmpeg(
                [
                    "-f",
                    "lavfi",
                    "-i",
                    "anoisesrc=color=pink:duration=0.95:sample_rate=48000",
                    "-af",
                    "bandpass=f=750:width_type=h:w=600,aresample=48000,pan=stereo|c0=c0|c1=c0,afade=t=in:st=0:d=0.65,afade=t=out:st=0.78:d=0.17,volume=-22dB",
                    "-ar",
                    "48000",
                    "-ac",
                    "2",
                    str(dest_wav),
                ]
            )
            return True
        # Smooth airy whoosh transition
        run_ffmpeg(
            [
                "-f",
                "lavfi",
                "-i",
                "anoisesrc=color=pink:duration=0.85:sample_rate=48000",
                "-af",
                "bandpass=f=650:width_type=h:w=500,aresample=48000,pan=stereo|c0=c0|c1=c0,afade=t=in:st=0:d=0.25,afade=t=out:st=0.35:d=0.5,volume=-22dB",
                "-ar",
                "48000",
                "-ac",
                "2",
                str(dest_wav),
            ]
        )
        return True
    except Exception:
        return False


def _build_mood_sfx_bank(sfx_dir: Path) -> dict[str, Path]:
    """Prepare broadcast-leveled stereo WAV sound effects for whoosh, boom, tick, and rise moods."""
    bank: dict[str, Path] = {}
    whoosh_wav = sfx_dir / "sfx_whoosh.wav"
    if DEFAULT_TRANSITION_SFX_PATH.exists():
        run_ffmpeg(["-i", str(DEFAULT_TRANSITION_SFX_PATH), "-ar", "48000", "-ac", "2", str(whoosh_wav)])
        bank["whoosh"] = whoosh_wav
    elif _synth_fallback_sfx("whoosh", whoosh_wav):
        bank["whoosh"] = whoosh_wav

    for mood in ("boom", "tick", "rise"):
        dest = sfx_dir / f"sfx_{mood}.wav"
        if _synth_fallback_sfx(mood, dest):
            bank[mood] = dest
    return bank


def _download_or_synth_sfx(sfx_query: str, dest_wav: Path, page: Page) -> bool:
    """Download royalty-free sound effect via Mixkit/Wikimedia/Freesound or synthesize fallback."""
    q = sfx_query.strip()
    if not q:
        return False
    raw_tmp = dest_wav.with_suffix(".raw")
    slug_q = re.sub(r"[^a-z0-9]+", "-", q.lower()).strip("-") or "whoosh"

    # 1. Mixkit Free Sound Effects (Playwright Browser)
    mixkit_urls = [
        f"https://mixkit.co/free-sound-effects/?q={quote_plus(q)}",
        f"https://mixkit.co/free-sound-effects/{slug_q}/",
    ]
    for m_url in mixkit_urls:
        try:
            page.goto(m_url, wait_until="domcontentloaded", timeout=15_000)
            page.wait_for_timeout(700)
            html_txt = page.content()
            matches = re.findall(
                r"https://assets\.mixkit\.co/active_storage/sfx/[^\"'\s]+\.(?:mp3|wav)", html_txt
            )
            for sfx_url in matches[:3]:
                if _try_download_binary(sfx_url, raw_tmp, page=page, min_bytes=4_000):
                    if _validate_audio_file(raw_tmp, min_dur=0.2, max_dur=15.0):
                        run_ffmpeg(
                            [
                                "-i",
                                str(raw_tmp),
                                "-t",
                                "3.5",
                                "-af",
                                "aresample=48000,pan=stereo|c0=c0|c1=c0,afade=t=out:st=2.8:d=0.7,loudnorm=I=-22:TP=-2:LRA=9",
                                "-ar",
                                "48000",
                                "-ac",
                                "2",
                                str(dest_wav),
                            ]
                        )
                        raw_tmp.unlink(missing_ok=True)
                        print(f"SFX_OK [Mixkit]: {q}")
                        return True
        except Exception as exc:
            print(f"SFX_MIXKIT_WARN ({q}): {exc}")

    # 2. Wikimedia Commons Audio Search
    try:
        wr = requests.get(
            WIKIMEDIA_API_URL,
            params={
                "action": "query",
                "generator": "search",
                "gsrsearch": q,
                "gsrnamespace": 6,
                "gsrlimit": 5,
                "prop": "imageinfo",
                "iiprop": "url|mime",
                "format": "json",
            },
            headers={"User-Agent": API_UA},
            timeout=15,
        )
        if wr.ok:
            for _, pobj in ((wr.json().get("query") or {}).get("pages") or {}).items():
                infos = pobj.get("imageinfo") or []
                if not infos:
                    continue
                ii = infos[0]
                mime = str(ii.get("mime", "")).lower()
                if mime.startswith("audio/") or mime == "application/ogg":
                    u = ii.get("url")
                    if u and _try_download_binary(str(u), raw_tmp, min_bytes=4_000):
                        if _validate_audio_file(raw_tmp, min_dur=0.2, max_dur=20.0):
                            run_ffmpeg(
                                [
                                    "-i",
                                    str(raw_tmp),
                                    "-t",
                                    "3.5",
                                    "-af",
                                    "aresample=48000,pan=stereo|c0=c0|c1=c0,afade=t=out:st=2.8:d=0.7,loudnorm=I=-22:TP=-2:LRA=9",
                                    "-ar",
                                    "48000",
                                    "-ac",
                                    "2",
                                    str(dest_wav),
                                ]
                            )
                            raw_tmp.unlink(missing_ok=True)
                            print(f"SFX_OK [Wikimedia]: {q}")
                            return True
    except Exception as exc:
        print(f"SFX_WIKI_WARN ({q}): {exc}")

    raw_tmp.unlink(missing_ok=True)
    # 3. FFmpeg procedural SFX fallback
    if _synth_fallback_sfx(q, dest_wav):
        print(f"SFX_OK [Synth]: {q}")
        return True
    return False


def mix_master_audio(
    master_dialogue: Path,
    bgm_path: Path,
    sfx_events: list[tuple[float, Path]],
    final_audio_out: Path,
) -> float:
    """Mix dialogue + sidechain-ducked BGM + timed SFX tracks to -13.5 LUFS stereo WAV."""
    dlg_dur = probe_duration(master_dialogue)
    fade_start = max(0.1, round(dlg_dur - 2.5, 3))

    cmd: list[str] = ["-i", str(master_dialogue), "-stream_loop", "-1", "-i", str(bgm_path)]
    filter_parts = [
        (
            f"[1:a]atrim=0:{dlg_dur:.3f},asetpts=PTS-STARTPTS,aresample=48000,"
            f"aformat=sample_fmts=fltp:channel_layouts=stereo,volume=0.18,"
            f"afade=t=in:st=0:d=1.2,afade=t=out:st={fade_start:.3f}:d=2.5[bgm]"
        ),
        "[0:a]aresample=48000:filter_size=32:phase_shift=10,aformat=sample_fmts=fltp:channel_layouts=stereo,equalizer=f=145:width_type=h:width=130:g=1.4,equalizer=f=2800:width_type=h:width=1600:g=1.0,treble=g=2.2:f=7500,asplit=2[dlg_main][dlg_sc]",
        "[bgm][dlg_sc]sidechaincompress=threshold=0.025:ratio=6:attack=35:release=350:makeup=1[bgm_ducked]",
    ]

    mix_inputs = ["[dlg_main]", "[bgm_ducked]"]
    weights = ["1", "0.9"]
    for idx, (start_sec, sfx_path) in enumerate(sfx_events[:20]):
        inp_idx = 2 + idx
        cmd.extend(["-i", str(sfx_path)])
        delay_ms = max(0, int(round(start_sec * 1000)))
        filter_parts.append(
            f"[{inp_idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,"
            f"adelay={delay_ms}|{delay_ms},volume=0.32[sfx_{idx}]"
        )
        mix_inputs.append(f"[sfx_{idx}]")
        weights.append("0.6")

    n_in = len(mix_inputs)
    end_fade_st = max(0.1, round(dlg_dur - 0.22, 3))
    filter_parts.append(
        f"{''.join(mix_inputs)}amix=inputs={n_in}:duration=first:weights={' '.join(weights)}:normalize=0,"
        f"loudnorm=I=-15.5:TP=-1.5:LRA=11,alimiter=limit=0.89:attack=4:release=50,"
        f"afade=t=out:st={end_fade_st:.3f}:d=0.20[outa]"
    )

    cmd.extend(["-filter_complex", ";".join(filter_parts), "-map", "[outa]", "-ar", "48000", "-ac", "2", str(final_audio_out)])
    fallback_bgm = Path(str(BGM_TRACKS["lightless_dawn"]["path"]))
    try:
        run_ffmpeg(cmd)
    except Exception as exc:
        if bgm_path.resolve() == fallback_bgm.resolve() or not fallback_bgm.exists():
            raise
        print(f"MIX_BGM_FALLBACK: retrying mix with bundled BGM ({exc})")
        cmd[cmd.index(str(bgm_path))] = str(fallback_bgm)
        run_ffmpeg(cmd)
    return probe_duration(final_audio_out)


def prepare_media_and_audio_assets(
    plan: dict[str, Any],
    beat_timeline: list[dict[str, Any]],
    profile: RenderProfile,
    work_dir: Path,
    thumb_out_path: Path,
    force_download_bgm: bool = False,
) -> dict[str, Any]:
    """Download topic images, dynamic BGM, and SFX via Browser/APIs, and render plates & thumbnail."""
    img_dir = work_dir / "topic_images"
    plates_dir = work_dir / "plates"
    sfx_dir = work_dir / "sfx"
    img_dir.mkdir(parents=True, exist_ok=True)
    plates_dir.mkdir(parents=True, exist_ok=True)
    sfx_dir.mkdir(parents=True, exist_ok=True)

    run_key = str(img_dir.resolve())
    _RUN_USED_URLS[run_key] = set()
    _RUN_MIN_LUMA.pop(run_key, None)
    _RUN_PORTRAIT_CROP[run_key] = profile.kind == "short"

    beat_images: dict[str, Path] = {}
    beat_image_lists: dict[str, list[Path]] = {}
    cache_by_query: dict[str, Path] = {}
    sfx_cache: dict[str, Path] = {}
    sfx_events: list[tuple[float, Path]] = []
    is_long_js = "true" if profile.kind == "long" else "false"
    rendered_plates: dict[str, Path] = {}

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-dev-shm-usage"])
        context = browser.new_context(
            user_agent=BROWSER_UA,
            viewport={"width": profile.plate_width, "height": profile.plate_height},
            device_scale_factor=1,
        )
        page = context.new_page()

        def _ensure_page() -> Page:
            nonlocal context, page
            try:
                if page.is_closed():
                    page = context.new_page()
            except Exception:
                context = browser.new_context(
                    user_agent=BROWSER_UA,
                    viewport={"width": profile.plate_width, "height": profile.plate_height},
                    device_scale_factor=1,
                )
                page = context.new_page()
            return page

        # 1. Visuals for every beat (parallel pre-fetch of Cloudflare AI custom scenes, API images & HD video B-roll)
        images_per_photo_beat = (
            SHORT_IMAGES_PER_PHOTO_BEAT if profile.kind == "short" else LONG_IMAGES_PER_PHOTO_BEAT
        )
        has_stock_video_keys = bool(
            os.environ.get("PEXELS_API_KEY", "").strip() or os.environ.get("PIXABAY_API_KEY", "").strip()
        )
        max_video_clips = sum(
            1 for idx_b, b_obj in enumerate(plan["beats"])
            if not ((b_obj.get("visual_kind") == "plate") or idx_b == len(plan["beats"]) - 1)
        )
        video_clips_fetched = 0
        is_portrait = profile.kind == "short"
        style_guide = str(plan.get("visual_style_guide") or "").strip()

        beat_slots: list[dict[str, Any]] = []
        image_tasks: list[tuple[int, int, str, Path, str, bool, int, bool]] = []
        planned_video_indices: list[tuple[int, str, Path]] = []

        for idx, beat in enumerate(plan["beats"]):
            bid = beat["id"]
            is_last = idx == len(plan["beats"]) - 1
            is_plate = (beat.get("visual_kind") == "plate") or is_last
            q_main = (beat.get("image_query") or beat.get("nasa_query") or plan.get("title") or "cosmos").strip()
            q_video = (beat.get("video_query") or q_main).strip()
            ai_prompt = str(beat.get("ai_image_prompt") or "").strip()
            use_ai = (not is_plate) and bool(beat.get("use_ai_image", False)) and bool(ai_prompt or q_main)

            beat_queries = [q_main]
            if not is_plate:
                seen_q = {q_main.lower()}
                for extra_q in beat.get("extra_image_queries") or []:
                    cand = str(extra_q).strip()
                    if cand and cand.lower() not in seen_q:
                        beat_queries.append(cand)
                        seen_q.add(cand.lower())
                for mod in ("wide view space", "closeup real photography"):
                    if len(beat_queries) >= images_per_photo_beat:
                        break
                    beat_queries.append(f"{q_main} {mod}")
                beat_queries = beat_queries[:images_per_photo_beat]

            slot_dests: list[Path] = []
            for sub_idx, q in enumerate(beat_queries):
                if is_plate and q in cache_by_query:
                    dest = cache_by_query[q]
                else:
                    suffix_tag = "" if sub_idx == 0 else f"_{sub_idx}"
                    dest = img_dir / f"img_{idx:02d}{suffix_tag}.jpg"
                    if sub_idx == 0:
                        cache_by_query[q] = dest
                    prefer_ai_shot = bool(use_ai and sub_idx == 0)
                    shot_ai_prompt = ai_prompt if (sub_idx == 0 and ai_prompt) else f"{q}, {ai_prompt or 'realistic documentary photograph'}"
                    image_tasks.append((idx, sub_idx, q, dest, shot_ai_prompt, prefer_ai_shot, 100 + idx * 10 + sub_idx, is_plate))
                slot_dests.append(dest)

            # Always fetch real internet video B-roll for non-plate beats so videos & images mix richly
            if not is_plate and len(planned_video_indices) < max_video_clips:
                planned_video_indices.append((idx, q_video, img_dir / f"broll_{idx:02d}.mp4"))

            beat_slots.append({
                "idx": idx,
                "bid": bid,
                "is_plate": is_plate,
                "queries": beat_queries,
                "dests": slot_dests,
                "ai_prompt": ai_prompt,
                "use_ai": use_ai,
            })

        prefetch_ok: set[str] = set()
        vid_ok: dict[int, Path] = {}
        with ThreadPoolExecutor(max_workers=4) as pool:
            futs: list[tuple[str, Any, Any]] = []
            for _idx, _sidx, q, dest, shot_ai_prompt, prefer_ai_shot, sd, _is_pl in image_tasks:
                if dest.exists() and str(dest) in prefetch_ok:
                    continue
                fut = pool.submit(
                    _download_nonbrowser_image,
                    q,
                    dest,
                    ai_prompt=shot_ai_prompt,
                    style_guide=style_guide,
                    prefer_ai=prefer_ai_shot,
                    is_portrait=is_portrait,
                    seed=sd,
                )
                futs.append(("img", str(dest), fut))
            for vidx, q_video, vdest in planned_video_indices:
                vfut = pool.submit(_try_download_stock_video, q_video, vdest, is_portrait)
                futs.append(("vid", (vidx, vdest), vfut))

            for kind_tag, ref, fut in futs:
                try:
                    ok_res = bool(fut.result(timeout=55))
                    if ok_res and kind_tag == "img":
                        prefetch_ok.add(str(ref))
                    elif ok_res and kind_tag == "vid":
                        vid_ok[ref[0]] = ref[1]
                except Exception as exc:
                    print(f"PREFETCH_WARN ({kind_tag}): {exc}")

        for idx, sub_idx, q, dest, shot_ai_prompt, prefer_ai_shot, sd, _is_pl in image_tasks:
            if str(dest) in prefetch_ok and dest.exists():
                continue
            try:
                _download_topic_image(
                    q,
                    dest,
                    _ensure_page(),
                    seed=sd,
                    ai_prompt=shot_ai_prompt,
                    style_guide=style_guide,
                    prefer_ai=False,
                    is_portrait=is_portrait,
                )
            except Exception as exc:
                print(f"IMG_SAFE_FALLBACK ({q}): {exc}")
                _create_fallback_cosmos_image(dest, seed=sd)

        for slot in beat_slots:
            idx = slot["idx"]
            bid = slot["bid"]
            paths_for_beat = list(slot["dests"])
            if idx in vid_ok and vid_ok[idx].exists():
                paths_for_beat[0] = vid_ok[idx]
                video_clips_fetched += 1
            beat_images[bid] = paths_for_beat[0]
            beat_image_lists[bid] = paths_for_beat
        print(f"VIDEO_BROLL_SUMMARY: fetched {video_clips_fetched}/{len(planned_video_indices)} real internet video clips")

        # 2. Thumbnail images
        th = plan["thumbnail"]
        q1 = (th.get("image_query_primary") or th.get("nasa_query_primary") or plan["title"]).strip()
        q2 = (th.get("image_query_secondary") or th.get("nasa_query_secondary") or q1).strip()
        thumb_img1 = img_dir / "thumb_primary.jpg"
        thumb_img2 = img_dir / "thumb_secondary.jpg"
        for q_th, dest_th, sd in ((q1, thumb_img1, 901), (q2, thumb_img2, 902)):
            try:
                _download_topic_image(q_th, dest_th, _ensure_page(), seed=sd)
            except Exception as exc:
                print(f"THUMB_IMG_SAFE_FALLBACK ({q_th}): {exc}")
                _create_fallback_cosmos_image(dest_th, seed=sd)

        # 3. Dynamic BGM (local curated library OR Mixkit/Archive browser download)
        try:
            bgm_path, bgm_credit = _download_dynamic_bgm(
                bgm_id=str(plan.get("bgm_id", "lightless_dawn")),
                bgm_query=str(plan.get("bgm_query", "")),
                force_download=force_download_bgm,
                work_dir=work_dir,
                page=_ensure_page(),
            )
        except Exception as exc:
            print(f"BGM_SAFE_FALLBACK: {exc}")
            fb = BGM_TRACKS["lightless_dawn"]
            bgm_path, bgm_credit = Path(str(fb["path"])), str(fb["credit"])

        # 4. Dynamic Mood-Based Sound Effects (whoosh, boom, tick, rise)
        disable_sfx = os.environ.get("DISABLE_SFX", "").strip().lower() in ("1", "true", "yes")
        if not disable_sfx:
            sfx_bank = _build_mood_sfx_bank(sfx_dir)
            beats_by_id = {b["id"]: b for b in plan.get("beats", [])}
            mood_counts: dict[str, int] = {}
            if sfx_bank:
                first_bt = beat_timeline[0] if beat_timeline else None
                if first_bt:
                    b0 = beats_by_id.get(first_bt["id"], {})
                    m0 = str(b0.get("sfx_mood") or "").strip().lower()
                    if m0 in ("boom", "rise") and m0 in sfx_bank:
                        sfx_events.append((0.12, sfx_bank[m0]))
                        mood_counts[m0] = mood_counts.get(m0, 0) + 1
                for bt in beat_timeline[1:]:
                    if len(sfx_events) >= 20:
                        break
                    b_obj = beats_by_id.get(bt["id"], {})
                    mood = str(b_obj.get("sfx_mood") or "").strip().lower()
                    if mood == "none":
                        continue
                    if mood not in sfx_bank:
                        mood = "tick" if b_obj.get("visual_kind") == "plate" and "tick" in sfx_bank else "whoosh"
                    chosen_wav = sfx_bank.get(mood) or sfx_bank.get("whoosh")
                    if chosen_wav and chosen_wav.exists():
                        sfx_events.append((max(0.0, float(bt["start"]) - 0.30), chosen_wav))
                        mood_counts[mood] = mood_counts.get(mood, 0) + 1
                print(f"SFX_MOOD_BANK_OK: {len(sfx_events)} cues | moods={mood_counts}")

        # 5. HTML5 Canvas Plates & Endcard
        for idx, beat in enumerate(plan["beats"]):
            is_last = idx == len(plan["beats"]) - 1
            if beat["visual_kind"] != "plate" and not is_last:
                continue

            if is_last:
                hero_src = (
                    LOGO_PATH.resolve().as_uri()
                    if LOGO_PATH.exists()
                    else beat_images[beat["id"]].resolve().as_uri()
                )
                cfg_json = json.dumps(plan["endcard"], ensure_ascii=False)
                is_end_js = "true"
            else:
                hero_src = beat_images[beat["id"]].resolve().as_uri()
                cfg_json = json.dumps(beat["plate"], ensure_ascii=False)
                is_end_js = "false"

            html = (
                PLATE_TEMPLATE_HTML.replace("__W__", str(profile.plate_width))
                .replace("__H__", str(profile.plate_height))
                .replace("__IMG_SRC__", hero_src)
                .replace("__PLATE_JSON__", cfg_json.replace("</", "<\\/"))
                .replace("__IS_ENDCARD__", is_end_js)
                .replace("__IS_LONG__", is_long_js)
            )
            html_path = plates_dir / f"{beat['id']}.html"
            png_path = plates_dir / f"{beat['id']}.png"
            html_path.write_text(html, encoding="utf-8")
            try:
                p = _ensure_page()
                p.goto(html_path.resolve().as_uri(), wait_until="load")
                try:
                    p.wait_for_function("window.__PLATE_READY === true", timeout=8_000)
                except Exception:
                    pass
                p.wait_for_timeout(200)
                p.screenshot(path=str(png_path))
                p_mean, p_std = _measure_image_luma(png_path)
                if p_mean >= 14.0 and p_std >= 12.0:
                    rendered_plates[beat["id"]] = png_path
                else:
                    print(f"PLATE_DARK_SKIP ({beat['id']}): mean={p_mean:.1f}, std={p_std:.1f}; keeping photo visual")
            except Exception as exc:
                print(f"PLATE_RENDER_WARN ({beat['id']}): {exc}")

        # 6. Thumbnail PNG -> JPG
        thumb_html = (
            THUMB_TEMPLATE_HTML.replace("__W__", str(profile.plate_width))
            .replace("__H__", str(profile.plate_height))
            .replace("__IMG1__", thumb_img1.resolve().as_uri())
            .replace("__IMG2__", thumb_img2.resolve().as_uri())
            .replace("__THUMB_JSON__", json.dumps(th, ensure_ascii=False).replace("</", "<\\/"))
            .replace("__IS_LONG__", is_long_js)
        )
        thumb_html_path = plates_dir / "thumb.html"
        thumb_png_path = plates_dir / "thumb.png"
        thumb_html_path.write_text(thumb_html, encoding="utf-8")
        try:
            p = _ensure_page()
            p.goto(thumb_html_path.resolve().as_uri(), wait_until="load")
            p.wait_for_timeout(350)
            p.screenshot(path=str(thumb_png_path))
        except Exception as exc:
            print(f"THUMB_RENDER_WARN: falling back to primary image ({exc})")
            thumb_png_path = thumb_img1
        browser.close()

    run_ffmpeg(["-i", str(thumb_png_path), "-q:v", "2", str(thumb_out_path)])
    print(f"THUMBNAIL_OK: {thumb_out_path}")
    return {
        "beat_visuals": {bid: rendered_plates.get(bid, beat_images[bid]) for bid in beat_images},
        "beat_visual_sequences": {
            bid: ([rendered_plates[bid]] if bid in rendered_plates else beat_image_lists[bid])
            for bid in beat_images
        },
        "bgm_path": bgm_path,
        "bgm_credit": bgm_credit,
        "sfx_events": sfx_events,
    }


_PRO_XFADE_TRANSITIONS = (
    "fadewhite",
    "smoothleft",
    "hblur",
    "radial",
    "fadewhite",
    "circleopen",
    "smoothright",
    "distance",
    "fadewhite",
    "dissolve",
    "diagtl",
    "smoothup",
)


def _build_ken_burns_expr(
    idx: int,
    frames: int,
    width: int,
    height: int,
    fps: int,
    is_plate: bool,
) -> str:
    """Return dynamic documentary Ken Burns pan/tilt/zoom with organic gimbal float (no commas)."""
    n_den = max(1, frames)
    fps_safe = max(1, fps)
    if is_plate:
        if idx % 2 == 0:
            z_expr = f"1.02+0.09*(on/{n_den})"
        else:
            z_expr = f"1.11-0.08*(on/{n_den})"
        x_expr = f"(iw-iw/zoom)*(0.50+0.12*sin(2*PI*on/{fps_safe}/5.0))"
        y_expr = f"(ih-ih/zoom)*(0.50+0.08*cos(2*PI*on/{fps_safe}/6.0))"
        return f"zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={frames}:s={width}x{height}:fps={fps}"

    mode = idx % 6
    if mode == 0:
        z_expr = f"1.03+0.21*(on/{n_den})"
        x_expr = f"(iw-iw/zoom)*(0.50+0.08*sin(2*PI*on/{fps_safe}/4.5))"
        y_expr = f"(ih-ih/zoom)*(0.55-0.14*(on/{n_den}))"
    elif mode == 1:
        z_expr = f"1.08+0.15*(on/{n_den})"
        x_expr = f"(iw-iw/zoom)*(0.15+0.68*(on/{n_den}))"
        y_expr = f"(ih-ih/zoom)*(0.50+0.06*sin(2*PI*on/{fps_safe}/4.0))"
    elif mode == 2:
        z_expr = f"1.24-0.20*(on/{n_den})"
        x_expr = f"(iw-iw/zoom)*(0.50+0.07*cos(2*PI*on/{fps_safe}/5.0))"
        y_expr = f"(ih-ih/zoom)*(0.45+0.12*(on/{n_den}))"
    elif mode == 3:
        z_expr = f"1.08+0.15*(on/{n_den})"
        x_expr = f"(iw-iw/zoom)*(0.85-0.68*(on/{n_den}))"
        y_expr = f"(ih-ih/zoom)*(0.50+0.06*sin(2*PI*on/{fps_safe}/4.2))"
    elif mode == 4:
        z_expr = f"1.08+0.16*(on/{n_den})"
        x_expr = f"(iw-iw/zoom)*(0.32+0.36*(on/{n_den}))"
        y_expr = f"(ih-ih/zoom)*(0.82-0.62*(on/{n_den}))"
    else:
        z_expr = f"1.22-0.16*(on/{n_den})"
        x_expr = f"(iw-iw/zoom)*(0.68-0.36*(on/{n_den}))"
        y_expr = f"(ih-ih/zoom)*(0.18+0.62*(on/{n_den}))"

    return f"zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={frames}:s={width}x{height}:fps={fps}"


def _run_xfade_batch(
    clip_paths: list[Path],
    local_offsets: list[float],
    transitions: list[str],
    trans_d: float,
    fps: int,
    out_mp4: Path,
) -> None:
    cmd_inputs: list[str] = []
    filter_chains: list[str] = []
    for k, sp in enumerate(clip_paths):
        cmd_inputs.extend(["-i", str(sp)])
        filter_chains.append(f"[{k}:v]fps={fps},settb=1/90000,format=yuv420p[vin{k}]")

    prev_label = "vin0"
    for k in range(len(clip_paths) - 1):
        tr = transitions[k]
        out_label = "vout" if k == len(clip_paths) - 2 else f"vx{k}"
        filter_chains.append(
            f"[{prev_label}][vin{k + 1}]xfade=transition={tr}:duration={trans_d:.3f}:offset={local_offsets[k]:.3f}[{out_label}]"
        )
        prev_label = out_label

    run_ffmpeg(
        [
            *cmd_inputs,
            "-filter_complex",
            ";".join(filter_chains),
            "-map",
            "[vout]",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "17",
            "-pix_fmt",
            "yuv420p",
            "-r",
            str(fps),
            str(out_mp4),
        ]
    )


def _join_segments_xfade(
    seg_paths: list[Path],
    offsets: list[float],
    transitions: list[str],
    trans_d: float,
    fps: int,
    work_dir: Path,
    silent_mp4: Path,
) -> None:
    """Tree-batch xfade concatenation so long documentaries with 30-50 shots stay memory-safe."""
    cur_clips = list(seg_paths)
    cur_offs = list(offsets)
    cur_trs = list(transitions)
    level = 0

    while len(cur_clips) > 10:
        next_clips: list[Path] = []
        next_offs: list[float] = []
        next_trs: list[str] = []
        batch_sz = 8
        idx = 0
        c_idx = 0
        while idx < len(cur_clips):
            end = min(len(cur_clips) - 1, idx + batch_sz - 1)
            base_off = 0.0 if idx == 0 else cur_offs[idx - 1]
            if idx == end:
                next_clips.append(cur_clips[idx])
            else:
                chunk_mp4 = work_dir / "segs" / f"xf_l{level}_{c_idx:02d}.mp4"
                local_offs = [round(cur_offs[k] - base_off, 3) for k in range(idx, end)]
                local_trs = [cur_trs[k] for k in range(idx, end)]
                _run_xfade_batch(cur_clips[idx : end + 1], local_offs, local_trs, trans_d, fps, chunk_mp4)
                next_clips.append(chunk_mp4)
            if end < len(cur_clips) - 1:
                next_offs.append(cur_offs[end])
                next_trs.append(cur_trs[end])
            idx = end + 1
            c_idx += 1
        cur_clips, cur_offs, cur_trs = next_clips, next_offs, next_trs
        level += 1

    _run_xfade_batch(cur_clips, cur_offs, cur_trs, trans_d, fps, silent_mp4)


def render_final_video(
    beat_timeline: list[dict[str, Any]],
    beat_visuals: dict[str, Path],
    final_audio: Path,
    ass_path: Path,
    profile: RenderProfile,
    work_dir: Path,
    video_out_path: Path,
    beat_visual_sequences: dict[str, list[Path]] | None = None,
) -> dict[str, Any]:
    """Assemble multi-shot pro Ken Burns + xfade transitions/VFX segments, burn ASS captions, and run ffprobe QA."""
    segs_dir = work_dir / "segs"
    segs_dir.mkdir(parents=True, exist_ok=True)

    seg_paths: list[Path] = []
    total_beats = len(beat_timeline)
    audio_dur = probe_duration(final_audio)

    # Expand beats into photorealistic B-roll visual shots while preserving exact beat timeline boundaries
    shots: list[tuple[Path, float]] = []
    for idx, bt in enumerate(beat_timeline):
        bid = bt["id"]
        start_t = 0.0 if idx == 0 else bt["start"]
        next_start = beat_timeline[idx + 1]["start"] if idx + 1 < total_beats else audio_dur
        beat_dur = max(1.2, next_start - start_t)
        raw_paths = (beat_visual_sequences or {}).get(bid) or [beat_visuals[bid]]
        max_shots = max(1, int(beat_dur // 2.5))
        chosen_paths = raw_paths[:max_shots]
        sub_dur = beat_dur / len(chosen_paths)
        for p_idx, img_p in enumerate(chosen_paths):
            dur_piece = sub_dur if p_idx < len(chosen_paths) - 1 else max(1.2, beat_dur - sub_dur * (len(chosen_paths) - 1))
            shots.append((img_p, dur_piece))

    total_shots = len(shots)
    slot_durs = [s[1] for s in shots]
    cum_starts: list[float] = [0.0]
    for sd in slot_durs:
        cum_starts.append(cum_starts[-1] + sd)

    trans_d = round(min(0.45, min(slot_durs) * 0.28), 3) if total_shots >= 2 else 0.0
    use_xfade = total_shots >= 2 and trans_d >= 0.20
    offsets: list[float] = []
    render_durs: list[float] = []
    if use_xfade:
        for idx in range(total_shots - 1):
            offsets.append(max(0.4, round(cum_starts[idx + 1] - (trans_d * 0.5), 3)))
        render_durs.append(round(offsets[0] + trans_d + 0.08, 3))
        for idx in range(1, total_shots - 1):
            render_durs.append(round(slot_durs[idx] + trans_d + 0.08, 3))
        render_durs.append(max(1.0, round(audio_dur - offsets[-1], 3)))
    else:
        render_durs = [round(d, 3) for d in slot_durs]

    video_clip_shots = 0
    for idx, (img_path, _) in enumerate(shots):
        seg_dur = render_durs[idx]
        frames = max(profile.fps, int(round(seg_dur * profile.fps)))
        seg_mp4 = segs_dir / f"seg_{idx:02d}.mp4"

        is_video_clip = img_path.suffix.lower() == ".mp4"
        is_plate = img_path.suffix.lower() == ".png"
        zp_expr = _build_ken_burns_expr(
            idx=idx,
            frames=frames,
            width=profile.width,
            height=profile.height,
            fps=profile.fps,
            is_plate=is_plate,
        )

        pre_w = int(profile.width * 1.28)
        pre_h = int(profile.height * 1.28)
        post_fx: list[str] = []
        if not is_plate:
            grade_idx = idx % 3
            if grade_idx == 0:
                post_fx.append("eq=contrast=1.08:saturation=1.18:gamma=0.98,unsharp=5:5:0.45:5:5:0.0,vignette=PI/5")
            elif grade_idx == 1:
                post_fx.append(
                    "colorbalance=rs=.04:gs=.01:bs=-.03,eq=contrast=1.06:saturation=1.14,unsharp=5:5:0.45:5:5:0.0,vignette=PI/5"
                )
            else:
                post_fx.append(
                    "colorbalance=rs=-.02:gs=.01:bs=.05,eq=contrast=1.08:saturation=1.15,unsharp=5:5:0.45:5:5:0.0,vignette=PI/5"
                )
        if idx == 0:
            post_fx.append("fade=t=in:st=0:d=0.30")
        if idx == total_shots - 1:
            fade_out_st = max(0.2, round(seg_dur - 0.22, 3))
            post_fx.append(f"fade=t=out:st={fade_out_st:.3f}:d=0.22")
        fx_chain = ("," + ",".join(post_fx)) if post_fx else ""

        img_vf = (
            f"scale={pre_w}:{pre_h}:force_original_aspect_ratio=increase,"
            f"crop={pre_w}:{pre_h},"
            f"{zp_expr}{fx_chain},setsar=1,format=yuv420p"
        )
        vid_vf = (
            f"fps={profile.fps},"
            f"scale={profile.width}:{profile.height}:force_original_aspect_ratio=increase,"
            f"crop={profile.width}:{profile.height}{fx_chain},setsar=1,format=yuv420p"
        )
        common_enc = [
            "-an",
            "-t",
            f"{seg_dur:.3f}",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-r",
            str(profile.fps),
            str(seg_mp4),
        ]
        try:
            if is_video_clip:
                run_ffmpeg(["-stream_loop", "-1", "-i", str(img_path), "-vf", vid_vf, *common_enc])
                video_clip_shots += 1
            else:
                run_ffmpeg(["-i", str(img_path), "-vf", img_vf, *common_enc])
        except Exception as exc:
            print(f"SEG_RETRY_FALLBACK ({idx + 1}/{total_shots}): {exc}")
            fb_img = segs_dir / f"fallback_{idx:02d}.jpg"
            _create_fallback_cosmos_image(fb_img, seed=700 + idx)
            run_ffmpeg(["-i", str(fb_img), "-vf", img_vf, *common_enc])
        seg_paths.append(seg_mp4)
        print(f"SEG_OK {idx + 1}/{total_shots}: {seg_mp4.name} ({seg_dur:.2f}s, {'video' if is_video_clip else 'photo/plate'})")

    silent_mp4 = work_dir / "silent_concat.mp4"
    xfade_applied = False
    if use_xfade:
        used_transitions = [_PRO_XFADE_TRANSITIONS[k % len(_PRO_XFADE_TRANSITIONS)] for k in range(total_shots - 1)]
        try:
            _join_segments_xfade(
                seg_paths=seg_paths,
                offsets=offsets,
                transitions=used_transitions,
                trans_d=trans_d,
                fps=profile.fps,
                work_dir=work_dir,
                silent_mp4=silent_mp4,
            )
            xfade_applied = True
            print(f"PRO_EDIT_XFADE_OK: {len(used_transitions)} transitions ({', '.join(used_transitions[:12])})")
        except Exception as exc:
            print(f"XFADE_FALLBACK_WARN: reverting to hard concat ({exc})")

    if not xfade_applied:
        seg_list = work_dir / "video_concat.txt"
        seg_list.write_text("\n".join(f"file '{p.as_posix()}'" for p in seg_paths), encoding="utf-8")
        run_ffmpeg(["-f", "concat", "-safe", "0", "-i", str(seg_list), "-c", "copy", str(silent_mp4)])

    # Dynamically clone-pad tail video duration to audio_duration + 1.2s safety tail (Space Decoded Skill Rule)
    silent_dur = probe_duration(silent_mp4)
    tail_clone_sec = max(SAFETY_TAIL_SEC, round((audio_dur - silent_dur) + SAFETY_TAIL_SEC, 3))
    ass_escaped = ass_path.resolve().as_posix().replace(":", "\\:")
    run_ffmpeg(
        [
            "-i",
            str(silent_mp4),
            "-i",
            str(final_audio),
            "-vf",
            f"ass='{ass_escaped}',tpad=stop_mode=clone:stop_duration={tail_clone_sec:.3f}",
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "19",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "256k",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-shortest",
            "-movflags",
            "+faststart",
            str(video_out_path),
        ]
    )

    # QA verification via ffprobe
    probe = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,width,height,r_frame_rate:format=duration,size",
            "-of",
            "json",
            str(video_out_path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    info = json.loads(probe.stdout)
    vid_dur = float(info["format"]["duration"])
    size_mb = int(info["format"]["size"]) / (1024 * 1024)
    diff_sec = abs(vid_dur - audio_dur)
    if diff_sec > 1.0:
        raise RuntimeError(f"A/V duration mismatch too large: video={vid_dur:.2f}s audio={audio_dur:.2f}s")

    return {
        "video_path": str(video_out_path),
        "duration_sec": round(vid_dur, 2),
        "audio_duration_sec": round(audio_dur, 2),
        "av_diff_sec": round(diff_sec, 3),
        "size_mb": round(size_mb, 2),
        "shot_count": total_shots,
        "video_clip_shots": video_clip_shots,
        "avg_shot_sec": round(vid_dur / max(1, total_shots), 2),
        "streams": info.get("streams", []),
    }


def _map_time_to_beat_id(t_sec: float, beat_timeline: list[dict[str, Any]]) -> str:
    chosen = beat_timeline[0]["id"] if beat_timeline else "beat_01"
    for bt in beat_timeline:
        if t_sec >= float(bt["start"]):
            chosen = str(bt["id"])
        else:
            break
    return chosen


def _scan_beat_audio_continuity(
    wav_path: Path,
    beat_timeline: list[dict[str, Any]],
) -> tuple[float, list[str]]:
    """Verify every beat interval inside exported MP4 audio carries audible speech rather than dropped silence."""
    min_beat_rms = 0.0
    silent_beats: list[str] = []
    if not wav_path.exists() or not beat_timeline:
        return -96.0, []
    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)
    if sr <= 0 or len(raw) < 2:
        return -96.0, [str(b["id"]) for b in beat_timeline]
    total_samples = len(raw) // 2
    samples = struct.unpack(f"<{total_samples}h", raw[: total_samples * 2])

    for bt in beat_timeline:
        bid = str(bt["id"])
        s_t = max(0.0, float(bt["start"]) + 0.10)
        e_t = max(s_t + 0.15, float(bt["end"]) - 0.10)
        i0 = min(total_samples - 1, max(0, int(s_t * sr)))
        i1 = min(total_samples, max(i0 + 1, int(e_t * sr)))
        seg = samples[i0:i1]
        if not seg:
            silent_beats.append(bid)
            min_beat_rms = min(min_beat_rms, -96.0)
            continue
        mean_sq = sum(s * s for s in seg) / float(len(seg))
        rms_db = 20.0 * math.log10(max(1e-5, math.sqrt(mean_sq) / 32768.0)) if mean_sq > 0.0 else -96.0
        min_beat_rms = min(min_beat_rms, rms_db)
        if rms_db < -34.0:
            silent_beats.append(bid)
    return round(min_beat_rms, 1), silent_beats


def verify_rendered_video(
    video_out_path: Path,
    expected_audio_dur: float,
    beat_timeline: list[dict[str, Any]],
    profile: RenderProfile,
    work_dir: Path,
    enforce_short_bounds: bool = True,
    shot_count: int = 0,
) -> dict[str, Any]:
    """Audit rendered MP4 frame-by-frame & audio-continuity / broadcast standards before upload."""
    issues: list[str] = []
    bad_beats: set[str] = set()
    bad_audio_beats: set[str] = set()

    probe = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name,width,height,sample_rate,channels,duration:format=duration",
            "-of",
            "json",
            str(video_out_path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    pdata = json.loads(probe.stdout)
    vid_dur = float(pdata["format"]["duration"])
    v_streams = [s for s in pdata.get("streams", []) if s.get("codec_type") == "video"]
    a_streams = [s for s in pdata.get("streams", []) if s.get("codec_type") == "audio"]
    if not v_streams:
        issues.append("missing_video_stream")
    elif (int(v_streams[0].get("width", 0)), int(v_streams[0].get("height", 0))) != (profile.width, profile.height):
        issues.append(f"resolution_mismatch_{v_streams[0].get('width')}x{v_streams[0].get('height')}")
    if not a_streams:
        issues.append("missing_audio_stream")
    else:
        a_dur = float(a_streams[0].get("duration") or vid_dur)
        if a_dur < expected_audio_dur - 0.18:
            issues.append(f"audio_truncated_{a_dur:.2f}s_vs_{expected_audio_dur:.2f}s")
    if abs(vid_dur - expected_audio_dur) > 1.0:
        issues.append(f"av_sync_diff_{abs(vid_dur - expected_audio_dur):.2f}s")
    if enforce_short_bounds:
        if getattr(profile, "target_max_sec", 0.0) > 0.0 and getattr(profile, "target_min_sec", 0.0) > 0.0:
            lo_bound = max(12.0, profile.target_min_sec * 0.78)
            hi_bound = profile.target_max_sec * 1.22
            if not (lo_bound <= vid_dur <= hi_bound):
                issues.append(f"custom_duration_out_of_bounds_{vid_dur:.2f}s")
        elif profile.kind == "short" and not (120.0 <= vid_dur <= 179.0):
            issues.append(f"short_duration_out_of_bounds_{vid_dur:.2f}s")
    if shot_count > 0:
        avg_shot = vid_dur / float(shot_count)
        max_shot_avg = 12.5 if profile.kind == "short" else 20.0
        if enforce_short_bounds and avg_shot > max_shot_avg:
            issues.append(f"visual_pacing_too_slow_{avg_shot:.1f}s")

    # Broadcast loudness (EBU R128 I/LRA/True Peak), volumedetect, and dead-silence scan
    ebur_proc = subprocess.run(
        ["ffmpeg", "-nostdin", "-i", str(video_out_path), "-af", "ebur128=peak=true", "-f", "null", "-"],
        capture_output=True,
        text=True,
        check=False,
    )
    ebur_txt = ebur_proc.stderr or ""
    lufs_matches = re.findall(r"I:\s*([-\d.]+)\s*LUFS", ebur_txt)
    lra_matches = re.findall(r"LRA:\s*([-\d.]+)\s*LU", ebur_txt)
    peak_matches = re.findall(r"Peak:\s*([-\d.]+)\s*dBFS", ebur_txt)
    lufs = float(lufs_matches[-1]) if lufs_matches else -99.0
    lra = float(lra_matches[-1]) if lra_matches else 0.0
    true_peak = float(peak_matches[-1]) if peak_matches else -99.0

    vol_proc = subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-i",
            str(video_out_path),
            "-af",
            "volumedetect,silencedetect=noise=-42dB:d=2.2",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    vol_txt = vol_proc.stderr or ""
    max_vol_m = re.search(r"max_volume:\s*([-\d.]+)\s*dB", vol_txt)
    mean_vol_m = re.search(r"mean_volume:\s*([-\d.]+)\s*dB", vol_txt)
    max_vol = float(max_vol_m.group(1)) if max_vol_m else -99.0
    mean_vol = float(mean_vol_m.group(1)) if mean_vol_m else -99.0
    if true_peak <= -90.0:
        true_peak = max_vol

    audio_issues: list[str] = []
    if max_vol < -15.0 or mean_vol < -32.0:
        audio_issues.append(f"audio_too_quiet(mean={mean_vol:.1f}dB,max={max_vol:.1f}dB)")
    if lufs > -90.0 and not (-20.0 <= lufs <= -11.5):
        audio_issues.append(f"broadcast_lufs_out_of_range({lufs:.1f}LUFS)")
    if true_peak > -0.2:
        audio_issues.append(f"audio_peak_clipping({true_peak:.1f}dBTP)")
    if lra > 17.0:
        audio_issues.append(f"dynamic_range_excessive(LRA={lra:.1f})")

    pending_s0: float | None = None
    for v_ln in vol_txt.splitlines():
        m_st = re.search(r"silence_start:\s*([-\d.]+)", v_ln)
        if m_st:
            pending_s0 = float(m_st.group(1))
            continue
        m_en = re.search(r"silence_end:\s*([-\d.]+)", v_ln)
        if m_en and pending_s0 is not None:
            s0, s1 = pending_s0, float(m_en.group(1))
            pending_s0 = None
            if s0 >= 0.6 and s1 <= max(1.0, vid_dur - 2.2):
                audio_issues.append(f"dead_audio_gap_{s0:.1f}s-{s1:.1f}s")
                bad_audio_beats.add(_map_time_to_beat_id((s0 + s1) * 0.5, beat_timeline))

    qa_audio_wav = work_dir / "qa_audio_check.wav"
    min_beat_rms = 0.0
    try:
        run_ffmpeg(["-i", str(video_out_path), "-vn", "-c:a", "pcm_s16le", "-ac", "1", "-ar", "8000", str(qa_audio_wav)])
        min_beat_rms, silent_beats = _scan_beat_audio_continuity(qa_audio_wav, beat_timeline)
        for sb in silent_beats:
            audio_issues.append(f"silent_beat_{sb}")
            bad_audio_beats.add(sb)
    finally:
        qa_audio_wav.unlink(missing_ok=True)

    # Frame-by-frame luminance and freeze scan across the entire video
    qa_frames = work_dir / "qa_frames"
    if qa_frames.exists():
        for old_f in qa_frames.iterdir():
            old_f.unlink(missing_ok=True)
    else:
        qa_frames.mkdir(parents=True, exist_ok=True)

    sample_fps = 2 if vid_dur <= 240.0 else 1
    run_ffmpeg(
        [
            "-i",
            str(video_out_path),
            "-vf",
            f"fps={sample_fps},scale=270:-1",
            "-q:v",
            "6",
            str(qa_frames / "f_%05d.jpg"),
        ]
    )

    frame_files = sorted(qa_frames.glob("f_*.jpg"))
    min_luma = 255.0
    luma_sum = 0.0
    dark_streak = 0
    dark_start_t = 0.0
    frozen_streak = 0
    cmp_step = max(1, sample_fps * 2)
    gray_history: list[Image.Image] = []
    visual_issues: list[str] = []

    body_start = 0.55
    body_end = max(1.0, vid_dur - 0.55)
    for f_idx, f_path in enumerate(frame_files):
        t_sec = f_idx / float(sample_fps)
        with Image.open(f_path) as im:
            gray = im.convert("L")
            gray.load()
        st = ImageStat.Stat(gray)
        f_mean = float(st.mean[0])
        f_std = float(st.stddev[0])
        luma_sum += f_mean
        if body_start <= t_sec <= body_end:
            min_luma = min(min_luma, f_mean)
            if f_mean < 12.0 or f_std < 8.5:
                if dark_streak == 0:
                    dark_start_t = t_sec
                dark_streak += 1
                bad_beats.add(_map_time_to_beat_id(t_sec, beat_timeline))
            else:
                if dark_streak >= max(2, sample_fps):
                    visual_issues.append(f"blackout_{dark_start_t:.1f}s-{t_sec:.1f}s")
                dark_streak = 0

            if f_idx >= cmp_step:
                prev_cmp_gray = gray_history[f_idx - cmp_step]
                diff_stat = ImageStat.Stat(ImageChops.difference(prev_cmp_gray, gray))
                if float(diff_stat.mean[0]) < 0.35:
                    frozen_streak += 1
                    if frozen_streak == max(10 * sample_fps, 10):
                        visual_issues.append(f"frozen_video_near_{t_sec:.1f}s")
                        bad_beats.add(_map_time_to_beat_id(t_sec, beat_timeline))
                else:
                    frozen_streak = 0
        gray_history.append(gray)

    if dark_streak >= max(2, sample_fps):
        visual_issues.append(f"blackout_{dark_start_t:.1f}s-{body_end:.1f}s")

    for old_f in qa_frames.iterdir():
        old_f.unlink(missing_ok=True)
    try:
        qa_frames.rmdir()
    except OSError:
        pass

    avg_luma = (luma_sum / len(frame_files)) if frame_files else 0.0
    all_issues = [*issues, *visual_issues, *audio_issues]
    frame_qa_ok = len(issues) == 0 and len(visual_issues) == 0 and len(frame_files) > 0
    audio_qa_ok = len(audio_issues) == 0 and not any(x.startswith(("missing_audio", "audio_truncated")) for x in issues)
    overall_qa_ok = frame_qa_ok and audio_qa_ok

    if overall_qa_ok:
        print(
            f"VIDEO_QA_FRAME_OK: {len(frame_files)} frames | min_luma={min_luma:.1f} avg={avg_luma:.1f} | "
            f"lufs={lufs:.1f} lra={lra:.1f} tp={true_peak:.1f}dBTP min_beat_rms={min_beat_rms:.1f}dB"
        )
    else:
        print(
            f"VIDEO_QA_FAIL: issues={all_issues} | bad_beats={sorted(bad_beats)} | "
            f"bad_audio_beats={sorted(bad_audio_beats)} | tp={true_peak:.1f}dBTP"
        )

    return {
        "frame_qa_ok": frame_qa_ok,
        "audio_qa_ok": audio_qa_ok,
        "overall_qa_ok": overall_qa_ok,
        "issues": all_issues,
        "bad_beats": sorted(bad_beats),
        "bad_audio_beats": sorted(bad_audio_beats),
        "frames_checked": len(frame_files),
        "min_luma": round(min_luma, 1),
        "avg_luma": round(avg_luma, 1),
        "lufs": round(lufs, 1),
        "lra": round(lra, 1),
        "true_peak_db": round(true_peak, 1),
        "min_beat_rms_db": min_beat_rms,
        "mean_vol_db": round(mean_vol, 1),
        "max_vol_db": round(max_vol, 1),
    }


def repair_bad_beat_visuals(
    bad_beat_ids: list[str],
    plan: dict[str, Any],
    media_assets: dict[str, Any],
    profile: RenderProfile,
    work_dir: Path,
    attempt: int,
) -> None:
    """Replace dark/broken visuals on flagged beats before re-rendering."""
    img_dir = work_dir / "topic_images"
    segs_dir = work_dir / "segs"
    if segs_dir.exists():
        for f in segs_dir.iterdir():
            f.unlink(missing_ok=True)

    run_key = str(img_dir.resolve())
    _RUN_MIN_LUMA[run_key] = 28.0 + attempt * 6.0
    beats_by_id = {b["id"]: b for b in plan.get("beats", [])}
    seqs: dict[str, list[Path]] = media_assets.setdefault("beat_visual_sequences", {})
    singles: dict[str, Path] = media_assets["beat_visuals"]

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-dev-shm-usage"])
        context = browser.new_context(
            user_agent=BROWSER_UA,
            viewport={"width": profile.plate_width, "height": profile.plate_height},
            device_scale_factor=1,
        )
        _RUN_PORTRAIT_CROP[run_key] = profile.kind == "short"
        all_beats = plan.get("beats", [])
        last_bid = all_beats[-1]["id"] if all_beats else ""
        page = context.new_page()
        for idx, bid in enumerate(bad_beat_ids):
            beat = beats_by_id.get(bid, {})
            if beat.get("visual_kind") == "plate" or bid == last_bid:
                # Preserve rendered HTML5 plate / closing endcard PNG rather than overwriting with stock JPG
                existing_vis = singles.get(bid)
                if existing_vis and Path(existing_vis).exists() and str(existing_vis).lower().endswith(".png"):
                    print(f"QA_VISUAL_PLATE_KEPT ({bid}): preserving HTML5 plate visual")
                    continue
            q_base = str(beat.get("image_query") or plan.get("title") or "cosmos nebula").strip()
            target_n = len(seqs.get(bid) or [singles.get(bid)]) or 1
            repaired_list: list[Path] = []
            for sub_idx in range(target_n):
                repair_dest = img_dir / f"repair_a{attempt}_{bid}_{sub_idx}.jpg"
                repair_q = f"{q_base} vibrant colorful high resolution photograph" if attempt == 1 else "Mars red terrain NASA rover colorful daylight"
                try:
                    if page.is_closed():
                        page = context.new_page()
                    _download_topic_image(
                        repair_q,
                        repair_dest,
                        page,
                        seed=900 + attempt * 50 + idx * 10 + sub_idx,
                        ai_prompt=str(beat.get("ai_image_prompt") or repair_q),
                        style_guide=str(plan.get("visual_style_guide") or ""),
                        prefer_ai=(attempt >= 1),
                        is_portrait=(profile.kind == "short"),
                    )
                except Exception:
                    _create_fallback_cosmos_image(repair_dest, seed=900 + attempt * 50 + idx * 10 + sub_idx)
                repaired_list.append(repair_dest)
            seqs[bid] = repaired_list
            singles[bid] = repaired_list[0]
            print(f"QA_VISUAL_REPAIRED ({bid}): {len(repaired_list)} bright replacement(s)")
        browser.close()
