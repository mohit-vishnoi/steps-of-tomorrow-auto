/**
 * Steps of Tomorrow — Complete Cloudflare Workers Studio & Bot Backend
 * Replaces Google Apps Script with 100k req/day capacity, KV state/caching,
 * 3-way cyclic AI auto-switching (GEMINI MAIN <-> GEMINI BACKUP <-> GEMMA 4 Workers AI),
 * YouTube Data v3 / Analytics v2, GitHub Actions dispatch/cancel/purge, and Telegram Bot webhook.
 *
 * All credentials live exclusively in Cloudflare Worker Secrets (never hardcoded).
 */

import { createHash } from "node:crypto";

const DEFAULT_GITHUB_REPO = "mohit-vishnoi/steps-of-tomorrow-auto";
const DEFAULT_WORKFLOW = "auto-video.yml";
const GEMMA4_CF_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const GEMINI_TEXT_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-helium",
  "gemini-3.1-flash-lite",
  "gemma-4-26b-a4b-it",
  "gemma-4-31b-it"
];
const ALLOWED_WORKFLOW_FILES = [
  ".github/workflows/auto-video.yml",
  ".github/workflows/sync-snapshot.yml",
  "automation/config.py",
  "automation/run_pipeline.py",
  "automation/youtube_client.py",
  "automation/youtube_analytics.py",
  "automation/gemini_pipeline.py",
  "automation/gemini_keyring.py",
  "automation/media_builder.py",
  "automation/notifier.py",
  "automation/export_snapshot.py",
  "automation/self_heal.py",
  "automation/self_audit.py"
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Telegram-Bot-Api-Secret-Token"
};

function jsonResponse(obj, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders
    }
  });
}

function logEvent(level, message, meta = {}) {
  const payload = { ts: new Date().toISOString(), level, message, ...meta };
  if (level === "error") console.error(JSON.stringify(payload));
  else console.log(JSON.stringify(payload));
}

function formatIst(dateInput = new Date(), includeSeconds = false) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "";
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: includeSeconds ? "2-digit" : undefined,
    hour12: false
  });
  const parts = {};
  for (const p of fmt.formatToParts(d)) parts[p.type] = p.value;
  const h = parts.hour === "24" ? "00" : parts.hour;
  const timePart = includeSeconds ? `${h}:${parts.minute}:${parts.second}` : `${h}:${parts.minute}`;
  return `${parts.year}-${parts.month}-${parts.day} ${timePart} IST`;
}

function formatIstDisplay(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).format(d) + " IST";
}

function istDateStr(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(d);
}

function istWeekday(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    weekday: "long"
  }).format(d);
}

function randomHex(chars) {
  const bytes = new Uint8Array(Math.ceil(chars / 2));
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, chars);
}

function randomOtp6() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(100000 + (arr[0] % 900000));
}

async function timingSafeEqualStr(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(String(a || ""))),
    crypto.subtle.digest("SHA-256", enc.encode(String(b || "")))
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

async function pbkdf2Hash(password, salt) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(String(password || "")), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(String(salt || "")), iterations: 100000, hash: "SHA-256" },
    key,
    256
  );
  return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(message) {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(String(message || "")));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacSha256Hex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(String(secret || "")),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(String(message || "")));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function normalizeEmail(raw) {
  return String(raw || "").trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function stripEmojis(text) {
  return String(text || "").replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "").trim();
}

function getRepo(env) {
  return String(env.GITHUB_REPO || DEFAULT_GITHUB_REPO).trim();
}

function getWorkflowFile(env) {
  return String(env.WORKFLOW_FILENAME || DEFAULT_WORKFLOW).trim();
}

function getConfigStatusMap(env) {
  return {
    GEMINI_API_KEY: Boolean(String(env.GEMINI_API_KEY || "").trim()),
    GEMINI_API_KEY_BACKUP: Boolean(String(env.GEMINI_API_KEY_BACKUP || "").trim()),
    LLAMA_API_KEY: Boolean(String(env.LLAMA_API_KEY || "").trim()),
    GROQ_DISABLED: true,
    GEMMA4_WORKERS_AI: Boolean(env.AI),
    TELEGRAM_UPDATE_MODE: "ai_decided",
    YT_CLIENT_ID: Boolean(String(env.YT_CLIENT_ID || "").trim()),
    YT_CLIENT_SECRET: Boolean(String(env.YT_CLIENT_SECRET || "").trim()),
    YT_REFRESH_TOKEN: Boolean(String(env.YT_REFRESH_TOKEN || "").trim()),
    TELEGRAM_BOT_TOKEN: Boolean(String(env.TELEGRAM_BOT_TOKEN || "").trim()),
    ALLOWED_CHAT_ID: Boolean(String(env.ALLOWED_CHAT_ID || "").trim()),
    GH_PAT: Boolean(String(env.GH_PAT || "").trim()),
    GITHUB_REPO: Boolean(getRepo(env)),
    CLOUDFLARE_EDGE: true,
    D1_DATABASE: Boolean(env.DB),
    AI_GATEWAY: Boolean(String(env.AI_GATEWAY_ID || "steps-of-tomorrow-gw").trim()),
    CLOUDFLARE_AI_TEXT: Boolean(env.AI),
    WORKERS_AI_IMAGE: Boolean(env.AI),
    CRON_TRIGGERS: true,
    R2_MEDIA_BUCKET: Boolean(env.MEDIA_BUCKET)
  };
}

async function isAuthorizedPipelineCall(request, env, payload) {
  const hdrTok = String(request.headers.get("X-Pipeline-Auth") || "").trim();
  const bodyTok = String((payload && payload.pipeline_auth) || "").trim();
  const tok = hdrTok || bodyTok;
  if (!tok) return false;
  const tg = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  const gh = String(env.GH_PAT || "").trim();
  const candidates = [];
  if (tg) candidates.push(await sha256Hex(`sot-ai-img:${tg}`));
  if (gh) candidates.push(await sha256Hex(`sot-ai-img:${gh}`));
  for (const exp of candidates) {
    if (await timingSafeEqualStr(tok, exp)) return true;
  }
  return false;
}

function uint8ToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

async function runAiBinding(env, model, inputs) {
  const gwId = String(env.AI_GATEWAY_ID || "steps-of-tomorrow-gw").trim();
  if (gwId) {
    try {
      return await env.AI.run(model, inputs, { gateway: { id: gwId } });
    } catch (err) {
      logEvent("warn", "ai_gateway_fallback", { model, err: String(err && err.message ? err.message : err).slice(0, 120) });
    }
  }
  return await env.AI.run(model, inputs);
}

async function generateWorkersAiImage(env, payload = {}) {
  if (!env.AI || typeof env.AI.run !== "function") {
    return { ok: false, error: "Cloudflare Workers AI binding (env.AI) is not configured." };
  }
  const prompt = String(payload.prompt || "").trim().slice(0, 1200);
  if (!prompt) return { ok: false, error: "Image prompt is required." };

  const ar = String(payload.aspect_ratio || "").trim();
  let reqW = Number(payload.width || (ar === "9:16" ? 720 : ar === "16:9" ? 1280 : 1024));
  let reqH = Number(payload.height || (ar === "9:16" ? 1280 : ar === "16:9" ? 720 : 1024));
  reqW = Math.min(Math.max(Math.round(reqW / 16) * 16, 512), 1344);
  reqH = Math.min(Math.max(Math.round(reqH / 16) * 16, 512), 1344);
  const hasSeed = payload.seed !== undefined && payload.seed !== null && String(payload.seed).trim() !== "";

  const flux2Models = [
    "@cf/black-forest-labs/flux-2-klein-9b",
    "@cf/black-forest-labs/flux-2-klein-4b"
  ];
  const errors = [];

  for (const model of flux2Models) {
    try {
      const form = new FormData();
      form.append("prompt", prompt);
      form.append("width", String(reqW));
      form.append("height", String(reqH));
      if (hasSeed) form.append("seed", String(Math.floor(Number(payload.seed))));
      const formResp = new Response(form);
      const resp = await runAiBinding(env, model, {
        multipart: {
          body: formResp.body,
          contentType: formResp.headers.get("content-type")
        }
      });
      if (resp && typeof resp === "object" && typeof resp.image === "string" && resp.image.length > 100) {
        return {
          ok: true,
          provider: "cloudflare_workers_ai",
          model,
          width: reqW,
          height: reqH,
          mime_type: "image/jpeg",
          image_base64: resp.image
        };
      }
      if (resp && (resp instanceof ReadableStream || resp instanceof Uint8Array || resp instanceof ArrayBuffer)) {
        const buf = resp instanceof ReadableStream ? await new Response(resp).arrayBuffer() : resp;
        const u8 = new Uint8Array(buf);
        if (u8.byteLength > 2000) {
          return {
            ok: true,
            provider: "cloudflare_workers_ai",
            model,
            width: reqW,
            height: reqH,
            mime_type: "image/png",
            image_base64: uint8ToBase64(u8)
          };
        }
      }
      errors.push(`${model}: empty image response`);
    } catch (e) {
      errors.push(`${model}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  try {
    const resp = await runAiBinding(env, "@cf/black-forest-labs/flux-1-schnell", { prompt, steps: 6 });
    if (resp && typeof resp === "object" && typeof resp.image === "string" && resp.image.length > 100) {
      return {
        ok: true,
        provider: "cloudflare_workers_ai",
        model: "@cf/black-forest-labs/flux-1-schnell",
        width: 1024,
        height: 1024,
        mime_type: "image/jpeg",
        image_base64: resp.image
      };
    }
    errors.push("flux-1-schnell: empty image response");
  } catch (e) {
    errors.push(`flux-1-schnell: ${e instanceof Error ? e.message : String(e)}`);
  }

  logEvent("error", "workers_ai_image_failed", { errors });
  return { ok: false, error: errors.join(" | ").slice(0, 400) };
}

function getGithubHeaders(env, requirePat = true) {
  const pat = String(env.GH_PAT || "").trim();
  if (requirePat && !pat) return null;
  const hdrs = {
    Accept: "application/vnd.github+json",
    "User-Agent": "StepsOfTomorrow-CloudflareWorker"
  };
  if (pat) hdrs.Authorization = `Bearer ${pat}`;
  return hdrs;
}

const MEM_KV_CACHE = new Map();

async function kvGetJson(env, key, fallback = null) {
  const nowMs = Date.now();
  const mem = MEM_KV_CACHE.get(key);
  if (mem && (!mem.exp || mem.exp > nowMs)) {
    return mem.val === undefined ? fallback : mem.val;
  }
  if (mem && mem.exp && mem.exp <= nowMs) {
    MEM_KV_CACHE.delete(key);
  }

  // Primary store: D1 kv_meta (5M reads/day & 100k writes/day free vs KV's 1k writes/day)
  if (env.DB) {
    try {
      const row = await env.DB.prepare("SELECT v FROM kv_meta WHERE k = ?").bind(key).first();
      if (row && typeof row.v === "string") {
        const parsed = JSON.parse(row.v);
        if (parsed && typeof parsed === "object" && Object.prototype.hasOwnProperty.call(parsed, "__kv_v")) {
          if (parsed.__kv_exp && parsed.__kv_exp <= nowMs) {
            return fallback;
          }
          MEM_KV_CACHE.set(key, { val: parsed.__kv_v, exp: parsed.__kv_exp || 0 });
          return parsed.__kv_v === undefined ? fallback : parsed.__kv_v;
        }
        MEM_KV_CACHE.set(key, { val: parsed, exp: 0 });
        return parsed;
      }
    } catch {}
  }

  // Legacy read-only fallback so existing KV sessions/prefs migrate lazily with ZERO KV writes
  if (env.STUDIO_KV && !String(key).startsWith("cache:")) {
    try {
      const val = await env.STUDIO_KV.get(key, "json");
      if (val !== null && val !== undefined) {
        MEM_KV_CACHE.set(key, { val, exp: nowMs + 120000 });
        if (env.DB) {
          const wrapped = JSON.stringify({ __kv_v: val, __kv_exp: 0 });
          await env.DB.prepare("INSERT OR REPLACE INTO kv_meta (k, v, updated_at) VALUES (?, ?, ?)").bind(key, wrapped, new Date().toISOString()).run().catch(() => {});
        }
        return val;
      }
    } catch {}
  }
  return fallback;
}

async function kvPutJson(env, key, obj, ttlSec = 0) {
  const exp = ttlSec > 0 ? Date.now() + Math.max(60, ttlSec) * 1000 : 0;
  MEM_KV_CACHE.set(key, { val: obj, exp });
  if (MEM_KV_CACHE.size > 250) {
    const oldest = MEM_KV_CACHE.keys().next().value;
    if (oldest) MEM_KV_CACHE.delete(oldest);
  }

  // Write to D1 instead of KV to preserve Workers KV daily write quota (1,000/day free limit)
  if (env.DB) {
    try {
      const wrapped = JSON.stringify({ __kv_v: obj, __kv_exp: exp });
      await env.DB.prepare("INSERT OR REPLACE INTO kv_meta (k, v, updated_at) VALUES (?, ?, ?)")
        .bind(key, wrapped, new Date().toISOString())
        .run();
      return;
    } catch (err) {
      logEvent("warn", "d1_kv_put_warn", { key, error: String(err && err.message ? err.message : err).slice(0, 120) });
    }
  }

  if (!env.STUDIO_KV) return;
  try {
    const opts = ttlSec > 0 ? { expirationTtl: Math.max(60, ttlSec) } : undefined;
    await env.STUDIO_KV.put(key, JSON.stringify(obj), opts);
  } catch (err) {
    logEvent("error", "kv_put_failed", { key, error: String(err) });
  }
}

async function kvDelete(env, key) {
  MEM_KV_CACHE.delete(key);
  if (env.DB) {
    await env.DB.prepare("DELETE FROM kv_meta WHERE k = ?").bind(key).run().catch(() => {});
    return;
  }
  if (env.STUDIO_KV) await env.STUDIO_KV.delete(key).catch(() => {});
}

async function d1Run(env, sql, params = []) {
  if (!env.DB) return null;
  try {
    return await env.DB.prepare(sql).bind(...params).run();
  } catch (err) {
    logEvent("warn", "d1_exec_warn", { error: String(err && err.message ? err.message : err).slice(0, 120) });
    return null;
  }
}

async function d1All(env, sql, params = []) {
  if (!env.DB) return [];
  try {
    const r = await env.DB.prepare(sql).bind(...params).all();
    return (r && Array.isArray(r.results)) ? r.results : [];
  } catch {
    return [];
  }
}

async function logAiUsageToD1(env, { channel = "portal", provider = "", model = "", slot = "", toolsUsed = [], latencyMs = 0, ok = true }) {
  if (!env.DB) return;
  await d1Run(
    env,
    "INSERT INTO ai_usage_logs (id, channel, provider, model, slot, tools_used, latency_ms, ok, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [`ai_${Date.now()}_${randomHex(6)}`, String(channel), String(provider), String(model), String(slot), JSON.stringify(toolsUsed || []), Math.round(Number(latencyMs || 0)), ok ? 1 : 0, new Date().toISOString()]
  );
}

async function syncTelemetryToD1(env, sched, analytics, videos) {
  if (!env.DB) return;
  try {
    const stmts = [];
    const nowIso = new Date().toISOString();
    const todayIst = (sched && sched.schedule_decision && sched.schedule_decision.today_ist) || istDateStr(new Date());
    const ch = (sched && sched.channel) || {};
    const s28 = (analytics && analytics.summary_28d) || {};
    stmts.push(
      env.DB.prepare(
        "INSERT OR REPLACE INTO analytics_history (day_ist, subscribers, total_views, video_count, views_28d, watch_min_28d, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).bind(
        String(todayIst),
        Number(ch.subscribers || 0),
        Number(ch.total_views || 0),
        Number(ch.video_count || 0),
        Number(s28.views || 0),
        Math.round(Number(s28.estimatedMinutesWatched || 0)),
        nowIso
      )
    );
    for (const v of (videos || []).slice(0, 40)) {
      if (!v || !v.video_id) continue;
      stmts.push(
        env.DB.prepare(
          "INSERT OR REPLACE INTO videos_cache (video_id, title, format, privacy, publish_ist, views, likes, comments, duration_sec, thumbnail_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(
          String(v.video_id),
          String(v.title || "").slice(0, 200),
          String(v.format || ""),
          String(v.privacy || ""),
          String(v.scheduled_publish_ist || v.published_ist || ""),
          Number(v.views || 0),
          Number(v.likes || 0),
          Number(v.comments || 0),
          Number(v.duration_sec || 0),
          String(v.thumbnail_url || ""),
          nowIso
        )
      );
    }
    if (stmts.length) await env.DB.batch(stmts);
  } catch (err) {
    logEvent("warn", "d1_sync_warn", { error: String(err && err.message ? err.message : err).slice(0, 120) });
  }
}

function getAllowedOwnerEmails(env) {
  const raw = String(env.OWNER_EMAIL || "").trim();
  if (!raw) return [];
  return raw.split(",").map(normalizeEmail).filter(Boolean);
}

async function getStoredWebUser(env) {
  return kvGetJson(env, "web_portal_user", null);
}

async function saveWebUser(env, userObj) {
  await kvPutJson(env, "web_portal_user", userObj);
}

async function issueSessionToken(env, email) {
  const tok = `cf_${randomHex(48)}`;
  const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
  await kvPutJson(env, `sess:${tok}`, { email, expires_at: expiresAt, created_at: Date.now() }, 7 * 24 * 3600);
  return { token: tok, expires_at: expiresAt };
}

async function requireWebSession(env, payload) {
  const tok = String((payload && payload.token) || "").trim();
  if (!tok) return null;
  const rec = await kvGetJson(env, `sess:${tok}`, null);
  if (rec && rec.expires_at > Date.now()) {
    return { token: tok, email: rec.email, expires_at: rec.expires_at };
  }
  const secret = String(env.WORKER_SIGNING_SECRET || "").trim();
  if (secret && tok.startsWith("hmac.")) {
    const parts = tok.split(".");
    if (parts.length === 4) {
      const email = parts[1];
      const exp = Number(parts[2] || 0);
      const sig = parts[3];
      if (exp > Date.now()) {
        const expectedSig = await hmacSha256Hex(secret, `${email}:${exp}`);
        if (await timingSafeEqualStr(sig, expectedSig)) {
          return { token: tok, email, expires_at: exp };
        }
      }
    }
  }
  return null;
}

function legacySha4kHash(password, salt) {
  let acc = `${salt}:${String(password || "")}`;
  for (let i = 0; i < 4000; i++) {
    acc = createHash("sha256").update(`${acc}:${i}`, "utf8").digest("hex");
  }
  return acc;
}

async function verifyPasswordMatch(password, userObj) {
  if (!userObj) return false;
  if (userObj.algo === "legacy_sha4k" || (!userObj.algo && userObj.salt && userObj.pw_hash)) {
    const h = legacySha4kHash(password, userObj.salt);
    return timingSafeEqualStr(h, userObj.pw_hash);
  }
  const h = await pbkdf2Hash(password, userObj.salt);
  return timingSafeEqualStr(h, userObj.pw_hash);
}

async function sendOtpNotification(env, email, purpose) {
  const code = randomOtp6();
  const key = `otp:${purpose}:${email}`;
  await kvPutJson(env, key, { code, attempts: 0 }, 900);

  const subject = purpose === "reset"
    ? "Steps of Tomorrow — Password Reset Code (OTP)"
    : "Steps of Tomorrow — Verification Code (OTP)";
  const bodyTxt =
    `${subject}\n\n` +
    `Account: ${email}\n` +
    `6-Digit OTP: ${code}\n` +
    `Valid for 15 minutes.`;

  const botTok = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = String(env.ALLOWED_CHAT_ID || "").split(",")[0].trim();
  if (botTok && chatId) {
    await sendTelegramMessage(botTok, chatId, bodyTxt);
    return { delivered: true, channel: "Telegram Bot" };
  }

  if (env.EMAIL && typeof env.EMAIL.send === "function") {
    await env.EMAIL.send({
      from: String(env.SENDER_EMAIL || email),
      to: email,
      subject,
      text: bodyTxt
    });
    return { delivered: true, channel: "Email" };
  }
  throw new Error("Neither TELEGRAM_BOT_TOKEN+ALLOWED_CHAT_ID nor EMAIL binding is configured for OTP delivery.");
}

async function verifyOtpCode(env, email, purpose, otpInput) {
  const key = `otp:${purpose}:${email}`;
  const data = await kvGetJson(env, key, null);
  if (!data) return { ok: false, error: "Verification code expired. Request a new OTP." };
  if (Number(data.attempts || 0) >= 5) {
    await kvDelete(env, key);
    return { ok: false, error: "Too many wrong attempts. Request a new OTP." };
  }
  const ok = await timingSafeEqualStr(String(otpInput || "").trim(), String(data.code || ""));
  if (!ok) {
    await kvPutJson(env, key, { code: data.code, attempts: Number(data.attempts || 0) + 1 }, 900);
    return { ok: false, error: "Incorrect OTP code." };
  }
  await kvDelete(env, key);
  return { ok: true };
}

async function checkRateLimit(env, bucketKey) {
  const rec = await kvGetJson(env, bucketKey, { count: 0 });
  return Number(rec.count || 0) < 6;
}

async function recordRateFailure(env, bucketKey) {
  const rec = await kvGetJson(env, bucketKey, { count: 0 });
  await kvPutJson(env, bucketKey, { count: Number(rec.count || 0) + 1 }, 900);
}

async function loadPortalPrefs(env, email) {
  const defaults = {
    theme: "dark",
    density: "spacious",
    default_video_type: "short",
    default_publish_mode: "test_only",
    default_notify_lang: "auto",
    refresh_interval_sec: 90
  };
  const saved = await kvGetJson(env, `prefs:${email}`, null);
  return saved ? { ...defaults, ...saved } : defaults;
}

async function savePortalPrefs(env, email, partial) {
  const cur = await loadPortalPrefs(env, email);
  const p = partial || {};
  if (p.theme === "dark" || p.theme === "light") cur.theme = p.theme;
  if (p.density === "compact" || p.density === "spacious") cur.density = p.density;
  if (["short", "long", "auto"].includes(p.default_video_type)) cur.default_video_type = p.default_video_type;
  if (["test_only", "auto_viral", "custom_ist", "publish_now"].includes(p.default_publish_mode)) {
    cur.default_publish_mode = p.default_publish_mode;
  }
  if (["auto", "en", "hi"].includes(p.default_notify_lang)) cur.default_notify_lang = p.default_notify_lang;
  if (p.refresh_interval_sec !== undefined) {
    const num = Number(p.refresh_interval_sec);
    if (!Number.isNaN(num)) cur.refresh_interval_sec = num <= 0 ? 0 : Math.min(Math.max(num, 30), 600);
  }
  await kvPutJson(env, `prefs:${email}`, cur);
  return cur;
}

async function appendWebActivityLog(env, title, message, eventName) {
  const list = await kvGetJson(env, "web_activity_log", []);
  const next = Array.isArray(list) ? list : [];
  const entry = {
    id: `web_${Date.now()}`,
    timestamp_ist: new Date().toISOString(),
    event: eventName || "portal_action",
    title: String(title || "Studio Activity").slice(0, 100),
    message: String(message || "").slice(0, 260),
    source: "web_portal"
  };
  next.unshift(entry);
  await kvPutJson(env, "web_activity_log", next.slice(0, 20));
  await d1Run(
    env,
    "INSERT OR REPLACE INTO activity_events (id, event, title, message, source, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [entry.id, entry.event, entry.title, entry.message, entry.source, entry.timestamp_ist]
  );
}

async function getDeletedTestSet(env) {
  const arr = await kvGetJson(env, "deleted_test_keys", []);
  const map = {};
  if (Array.isArray(arr)) {
    for (const k of arr) if (k) map[String(k)] = true;
  }
  return map;
}

async function recordDeletedTestKeys(env, keysList) {
  const arr = await kvGetJson(env, "deleted_test_keys", []);
  const cur = Array.isArray(arr) ? arr : [];
  const seen = new Set(cur.map(String));
  const merged = [...cur];
  for (const k of keysList || []) {
    const s = String(k || "").trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      merged.unshift(s);
    }
  }
  await kvPutJson(env, "deleted_test_keys", merged.slice(0, 180));
}

function isNotificationDeleted(it, delMap) {
  if (!it) return true;
  const md = it.metadata || {};
  if (it.id && delMap[String(it.id)]) return true;
  if (md.tg_file_id && delMap[String(md.tg_file_id)]) return true;
  if (it.tg_file_id && delMap[String(it.tg_file_id)]) return true;
  if (md.preview_video_url && delMap[String(md.preview_video_url)]) return true;
  if (it.preview_video_url && delMap[String(it.preview_video_url)]) return true;
  if (md.gh_run_id && delMap[`run:${md.gh_run_id}`] && it.event !== "episode_scheduled" && it.event !== "episode_published") return true;
  if (md.slug && delMap[`slug:${md.slug}`] && (it.event === "test_video_ready" || it.event === "episode_dry_run" || (it.event === "episode_started" && md.dry_run))) {
    return true;
  }
  return false;
}

async function invalidateStudioCaches(env) {
  const keys = ["cache:dash_snap_v3", "cache:core_videos_45", "cache:wf_state_15", "cache:gh_feed"];
  for (const k of keys) MEM_KV_CACHE.delete(k);
  if (env.DB) {
    await env.DB.prepare(
      "DELETE FROM kv_meta WHERE k IN ('cache:dash_snap_v3','cache:core_videos_45','cache:wf_state_15','cache:gh_feed')"
    ).run().catch(() => {});
    return;
  }
  if (!env.STUDIO_KV) return;
  await Promise.all(keys.map((k) => env.STUDIO_KV.delete(k).catch(() => {})));
}

/* ===========================
   YouTube Data v3 & Analytics v2
   =========================== */

async function getYouTubeAccessToken(env) {
  const cached = await kvGetJson(env, "cache:yt_access_tok", null);
  if (cached && cached.token && cached.exp > Date.now() + 60000) return cached.token;

  const cid = String(env.YT_CLIENT_ID || "").trim();
  const csec = String(env.YT_CLIENT_SECRET || "").trim();
  const rtok = String(env.YT_REFRESH_TOKEN || "").trim();
  if (!cid || !csec || !rtok) throw new Error("YouTube OAuth secrets missing in Cloudflare Worker Secrets.");

  const body = new URLSearchParams({
    client_id: cid,
    client_secret: csec,
    refresh_token: rtok,
    grant_type: "refresh_token"
  });
  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString()
  });
  const obj = await resp.json();
  if (!obj.access_token) throw new Error(`YouTube OAuth refresh failed: ${JSON.stringify(obj).slice(0, 200)}`);
  const ttl = Math.max(120, Number(obj.expires_in || 3600) - 180);
  await kvPutJson(env, "cache:yt_access_tok", { token: obj.access_token, exp: Date.now() + ttl * 1000 }, ttl);
  return obj.access_token;
}

async function ytJsonRequest(env, method, url, bodyObj = null) {
  const tok = await getYouTubeAccessToken(env);
  const opts = {
    method,
    headers: { Authorization: `Bearer ${tok}` }
  };
  if (bodyObj !== null) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(bodyObj);
  }
  const resp = await fetch(url, opts);
  const txt = await resp.text();
  if (!resp.ok) throw new Error(`YouTube HTTP ${resp.status}: ${txt.slice(0, 240)}`);
  return JSON.parse(txt);
}

function parseDurationSec(iso) {
  const m = String(iso || "").toUpperCase().match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return 0;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}

function classifyFormat(vid) {
  const title = String((vid.snippet && vid.snippet.title) || "").toLowerCase();
  const dur = parseDurationSec(vid.contentDetails && vid.contentDetails.duration);
  if (dur > 195) return "long";
  if ((dur > 0 && dur <= 195) || title.includes("#short")) return "short";
  return "long";
}

async function fetchRecentVideosCore(env, maxCount = 45, bypassCache = false) {
  const cnt = Math.min(Math.max(maxCount || 45, 1), 50);
  if (!bypassCache && cnt <= 45) {
    const hit = await kvGetJson(env, "cache:core_videos_45", null);
    if (hit && hit.videos && hit.channel) return hit;
  }

  const ch = await ytJsonRequest(env, "GET", "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true");
  if (!ch.items || !ch.items.length) throw new Error("No YouTube channel found.");
  const item = ch.items[0];
  const uploadsId = item.contentDetails.relatedPlaylists.uploads;
  const pl = await ytJsonRequest(
    env,
    "GET",
    `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(uploadsId)}&maxResults=${cnt}`
  );
  const ids = (pl.items || []).map((x) => x.contentDetails && x.contentDetails.videoId).filter(Boolean);
  let videos = [];
  if (ids.length > 0) {
    const vResp = await ytJsonRequest(
      env,
      "GET",
      `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,status,contentDetails&id=${encodeURIComponent(ids.join(","))}`
    );
    videos = (vResp.items || []).map((v) => ({
      id: v.id,
      snippet: {
        title: (v.snippet && v.snippet.title) || "",
        publishedAt: (v.snippet && v.snippet.publishedAt) || "",
        thumbnails: (v.snippet && v.snippet.thumbnails) || {},
        description: String((v.snippet && v.snippet.description) || "").slice(0, 1000),
        tags: ((v.snippet && v.snippet.tags) || []).slice(0, 14)
      },
      statistics: v.statistics || {},
      status: v.status || {},
      contentDetails: { duration: (v.contentDetails && v.contentDetails.duration) || "" }
    }));
  }

  const out = {
    channel: {
      id: item.id,
      title: (item.snippet && item.snippet.title) || "",
      custom_url: (item.snippet && item.snippet.customUrl) || "",
      subscribers: Number((item.statistics && item.statistics.subscriberCount) || 0),
      total_views: Number((item.statistics && item.statistics.viewCount) || 0),
      video_count: Number((item.statistics && item.statistics.videoCount) || 0)
    },
    videos
  };
  if (cnt <= 45) await kvPutJson(env, "cache:core_videos_45", out, 300);
  return out;
}

function buildScheduleFromCore(core) {
  const now = new Date();
  const todayStr = istDateStr(now);
  const dayName = istWeekday(now);
  const isSunday = dayName === "Sunday";
  const todayVideos = [];
  const upcoming = [];
  const schedDates = {};

  for (const v of core.videos) {
    const st = v.status || {};
    const sn = v.snippet || {};
    const fmt = classifyFormat(v);
    if (st.publishAt) {
      const sKey = istDateStr(st.publishAt);
      schedDates[sKey] = true;
      const entry = {
        video_id: v.id,
        url: `https://youtu.be/${v.id}`,
        title: sn.title || "",
        format: fmt,
        mode: "scheduled",
        publish_ist: formatIst(st.publishAt)
      };
      if (sKey === todayStr) todayVideos.push(entry);
      if (sKey >= todayStr) upcoming.push(entry);
    } else if (st.privacyStatus === "public" && istDateStr(sn.publishedAt) === todayStr) {
      todayVideos.push({
        video_id: v.id,
        url: `https://youtu.be/${v.id}`,
        title: sn.title || "",
        format: fmt,
        mode: "published_today",
        publish_ist: formatIst(sn.publishedAt)
      });
    }
  }

  const hasShort = todayVideos.some((x) => x.format === "short");
  const hasLong = todayVideos.some((x) => x.format === "long");
  const needed = [];
  if (!hasShort) needed.push("short");
  if (isSunday && !hasLong) needed.push("long");

  const sortedDates = Object.keys(schedDates).sort();
  upcoming.sort((a, b) => (a.publish_ist < b.publish_ist ? -1 : 1));
  return {
    ok: true,
    channel: core.channel,
    schedule_decision: {
      today_ist: todayStr,
      weekday: dayName,
      is_sunday: isSunday,
      today_covered_completely: needed.length === 0,
      will_produce_today: needed.length > 0,
      formats_needed_today: needed,
      today_videos: todayVideos,
      scheduled_until: sortedDates.length ? sortedDates[sortedDates.length - 1] : null,
      upcoming_scheduled_videos: upcoming.slice(0, 15)
    }
  };
}

function mapRecentVideos(core, limit = 40) {
  return (core.videos || []).slice(0, limit).map((v) => {
    const sn = v.snippet || {};
    const st = v.statistics || {};
    const status = v.status || {};
    const th = sn.thumbnails || {};
    const tObj = th.medium || th.high || th.default || {};
    return {
      video_id: v.id,
      url: `https://youtu.be/${v.id}`,
      thumbnail_url: tObj.url || `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`,
      title: sn.title || "",
      description: sn.description || "",
      tags: sn.tags || [],
      format: classifyFormat(v),
      duration_sec: parseDurationSec(v.contentDetails && v.contentDetails.duration),
      privacy: status.privacyStatus || "",
      scheduled_publish_ist: status.publishAt ? formatIst(status.publishAt) : "",
      published_ist: sn.publishedAt ? formatIst(sn.publishedAt) : "",
      views: Number(st.viewCount || 0),
      likes: Number(st.likeCount || 0),
      comments: Number(st.commentCount || 0)
    };
  });
}

async function queryAnalyticsSingle(env, startDate, endDate, metrics, dimensions = "", sort = "", filters = "", maxResults = 0) {
  const params = new URLSearchParams({
    ids: "channel==MINE",
    startDate,
    endDate,
    metrics
  });
  if (dimensions) params.set("dimensions", dimensions);
  if (sort) params.set("sort", sort);
  if (filters) params.set("filters", filters);
  if (dimensions && maxResults > 0) params.set("maxResults", String(maxResults));

  const tok = await getYouTubeAccessToken(env);
  const resp = await fetch(`https://youtubeanalytics.googleapis.com/v2/reports?${params.toString()}`, {
    headers: { Authorization: `Bearer ${tok}` }
  });
  const txt = await resp.text();
  if (!resp.ok) return { available: false, status_code: resp.status, error: txt.slice(0, 220) };
  const parsed = JSON.parse(txt);
  const headers = (parsed.columnHeaders || []).map((c) => c.name);
  const rows = (parsed.rows || []).map((r) => {
    const o = {};
    for (let i = 0; i < headers.length; i++) o[headers[i]] = r[i];
    return o;
  });
  return { available: true, rows };
}

async function toolYouTubeAnalytics(env, args = {}, bypassCache = false) {
  const days = Math.min(Math.max(Number(args.days || 28), 1), 365);
  const dim = String(args.dimensions || "bundle").trim();
  const filters = String(args.filters || "").trim();
  const maxRes = Math.min(Math.max(Number(args.max_results || 15), 1), 50);

  if (!bypassCache && dim === "bundle" && days === 28 && !filters) {
    const hit = await kvGetJson(env, "cache:yt_an_28", null);
    if (hit && hit.available) return hit;
  }

  const endDate = istDateStr(new Date());
  const startDate = istDateStr(new Date(Date.now() - days * 86400 * 1000));
  const metrics = "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost,likes,comments,shares";

  if (dim && dim !== "bundle") {
    const sort = dim === "day" ? "day" : "-views";
    const single = await queryAnalyticsSingle(env, startDate, endDate, metrics, dim, sort, filters, maxRes);
    return { period_days: days, start_date: startDate, end_date: endDate, ...single };
  }

  const [sum, daily, top] = await Promise.all([
    queryAnalyticsSingle(env, startDate, endDate, metrics, "", "", filters, 1),
    queryAnalyticsSingle(env, istDateStr(new Date(Date.now() - Math.min(days, 14) * 86400 * 1000)), endDate, metrics, "day", "day", filters, 14),
    filters ? Promise.resolve({ available: false, rows: [] }) : queryAnalyticsSingle(env, startDate, endDate, metrics, "video", "-estimatedMinutesWatched", "", 10)
  ]);

  if (!sum.available) {
    return { available: false, error: sum.error || "Analytics API error", start_date: startDate, end_date: endDate };
  }
  const bundle = {
    available: true,
    period_days: days,
    start_date: startDate,
    end_date: endDate,
    summary_28d: (sum.rows && sum.rows[0]) || {},
    daily_trend: daily.available ? daily.rows : [],
    top_videos: top.available ? top.rows : []
  };
  if (days === 28 && !filters) await kvPutJson(env, "cache:yt_an_28", bundle, 1800);
  return bundle;
}

/* ===========================
   GitHub Actions, Feed & Telegram
   =========================== */

async function fetchNotificationFeed(env, limit = 30) {
  const repo = getRepo(env);
  const delMap = await getDeletedTestSet(env);
  let ghItems = [];
  const cachedFeed = await kvGetJson(env, "cache:gh_feed", null);
  if (Array.isArray(cachedFeed)) {
    ghItems = cachedFeed;
  } else {
    try {
      const resp = await fetch(`https://raw.githubusercontent.com/${repo}/main/automation/notification_feed.json?t=${Math.floor(Date.now() / 15000)}`);
      if (resp.ok) {
        const parsed = await resp.json();
        if (Array.isArray(parsed)) {
          ghItems = parsed;
          await kvPutJson(env, "cache:gh_feed", parsed.slice(0, 40), 60);
        }
      }
    } catch {}
  }

  // Also merge live GitHub Release 'test-previews' MP4 assets so test videos ALWAYS appear
  // even when not recorded in notification_feed.json.
  const seenUrls = new Set(ghItems.map((x) => String(x && (x.preview_video_url || (x.metadata && x.metadata.preview_video_url)) || "")).filter(Boolean));
  try {
    const ghHdrs = getGithubHeaders(env, false);
    const relR = await fetch(`https://api.github.com/repos/${repo}/releases/tags/test-previews`, { headers: ghHdrs });
    if (relR.ok) {
      const relObj = await relR.json();
      const assets = Array.isArray(relObj.assets) ? relObj.assets : [];
      const thumbs = new Map();
      for (const a of assets) {
        const nm = String(a.name || "");
        if (nm.endsWith("-thumb.jpg") || nm.endsWith("-thumb.png")) {
          thumbs.set(nm.replace(/-thumb\.(jpg|png)$/i, ""), { id: String(a.id || ""), url: String(a.browser_download_url || "") });
        }
      }
      for (const a of assets) {
        const nm = String(a.name || "");
        if (!nm.toLowerCase().endsWith(".mp4")) continue;
        const url = String(a.browser_download_url || "");
        if (!url || seenUrls.has(url)) continue;
        const slug = nm.replace(/\.mp4$/i, "");
        const thumbInfo = thumbs.get(slug) || { id: "", url: "" };
        const cleanTitle = slug.replace(/-\d{8,}$/, "").replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
        const item = {
          id: `rel_${a.id}`,
          event: "test_video_ready",
          title: `Test Preview: ${cleanTitle}`,
          message: `Private test preview ready (${Math.round((Number(a.size || 0) / 1048576) * 10) / 10} MB). Tap Play to preview or Delete to remove permanently.`,
          timestamp_ist: String(a.updated_at || a.created_at || new Date().toISOString()),
          created_at_ist: formatIstDisplay(a.updated_at || a.created_at || new Date()),
          preview_video_url: url,
          preview_thumb_url: thumbInfo.url,
          gh_video_asset_id: String(a.id || ""),
          gh_thumb_asset_id: thumbInfo.id,
          metadata: {
            slug,
            title: cleanTitle,
            dry_run: true,
            preview_video_url: url,
            preview_thumb_url: thumbInfo.url,
            gh_video_asset_id: String(a.id || ""),
            gh_thumb_asset_id: thumbInfo.id,
            size_bytes: Number(a.size || 0)
          }
        };
        if (!isNotificationDeleted(item, delMap)) ghItems.push(item);
      }
    }
  } catch {}

  const webLogs = await kvGetJson(env, "web_activity_log", []);
  let mergedWeb = Array.isArray(webLogs) ? webLogs : [];
  if (!mergedWeb.length && env.DB) {
    const d1Rows = await d1All(env, "SELECT id, event, title, message, source, created_at AS timestamp_ist FROM activity_events ORDER BY created_at DESC LIMIT ?", [limit]);
    if (d1Rows.length) mergedWeb = d1Rows;
  }
  const filteredAll = [...ghItems, ...mergedWeb].filter((it) => !isNotificationDeleted(it, delMap));
  const pinnedTests = filteredAll.filter((it) => Boolean(it.preview_video_url || (it.metadata && it.metadata.preview_video_url) || it.tg_file_id || (it.metadata && it.metadata.tg_file_id)));
  const others = filteredAll.filter((it) => !pinnedTests.includes(it));
  const byTimeDesc = (a, b) => (Date.parse(b.timestamp_ist || b.created_at_ist || "") || 0) - (Date.parse(a.timestamp_ist || a.created_at_ist || "") || 0);
  pinnedTests.sort(byTimeDesc);
  others.sort(byTimeDesc);
  return [...pinnedTests, ...others].slice(0, Math.max(limit, pinnedTests.length));
}

async function getWorkflowRunsAndState(env, limit = 15, bypassCache = false) {
  const repo = getRepo(env);
  const headers = getGithubHeaders(env, false);
  if (!bypassCache && limit === 15) {
    const hit = await kvGetJson(env, "cache:wf_state_15", null);
    if (hit && hit.ok) return hit;
  }

  let runs = [];
  try {
    const rResp = await fetch(`https://api.github.com/repos/${repo}/actions/runs?per_page=${Math.min(limit, 20)}`, { headers });
    if (rResp.ok) {
      const j = await rResp.json();
      runs = (j.workflow_runs || []).map((r) => ({
        id: r.id,
        run_number: r.run_number || "",
        name: r.name || "Steps of Tomorrow Auto Producer",
        display_title: r.display_title || r.name || "Steps of Tomorrow Auto Producer",
        event: r.event || "",
        actor: (r.triggering_actor && r.triggering_actor.login) || (r.actor && r.actor.login) || "",
        head_branch: r.head_branch || "main",
        status: r.status || "",
        conclusion: r.conclusion || "",
        created_ist: formatIst(r.created_at),
        created_at_ist: formatIstDisplay(r.created_at),
        url: r.html_url,
        html_url: r.html_url
      }));
    }
  } catch {}

  const histList = await kvGetJson(env, "last_dispatch_history", []);
  const histByRun = {};
  if (Array.isArray(histList)) {
    for (const h of histList) if (h && h.run_id) histByRun[String(h.run_id)] = h;
  }
  const enrichedRuns = [];
  for (let i = 0; i < runs.length; i++) {
    const r = { ...runs[i] };
    const matched = histByRun[String(r.id)];
    if (matched && matched.inputs) r.inputs = matched.inputs;
    if (i < 2 && ["queued", "in_progress", "pending", "waiting", "requested"].includes(r.status)) {
      try {
        const jResp = await fetch(`https://api.github.com/repos/${repo}/actions/runs/${r.id}/jobs`, { headers });
        if (jResp.ok) {
          const jobs = (await jResp.json()).jobs || [];
          const activeStep = [];
          const doneSteps = [];
          let totalSteps = 0;
          for (const jb of jobs) {
            for (const st of jb.steps || []) {
              totalSteps += 1;
              if (st.status === "completed") doneSteps.push(st.name);
              else if (st.status === "in_progress") activeStep.push(st.name);
            }
          }
          if (activeStep.length) r.active_step = activeStep.join(" • ");
          if (totalSteps > 0) {
            r.total_steps = totalSteps;
            r.completed_steps = doneSteps.length;
            r.completed_gh_steps = doneSteps;
            r.active_step_number = Math.min(totalSteps, doneSteps.length + (activeStep.length ? 1 : 0));
            r.progress_pct = Math.round((doneSteps.length / totalSteps) * 100);
          }
        }
      } catch {}
      const pipeProg = await kvGetJson(env, `pipeline_progress:${r.id}`, null);
      if (pipeProg && pipeProg.stage) {
        if (pipeProg.percent !== undefined) r.progress_pct = Number(pipeProg.percent);
        if (pipeProg.stage_label) r.active_step = `${pipeProg.stage_label}${pipeProg.detail ? ` — ${pipeProg.detail}` : ""}`;
        if (pipeProg.detail) r.stage_detail = String(pipeProg.detail);
        if (Array.isArray(pipeProg.completed_stages)) r.completed_stages = pipeProg.completed_stages;
        if (Array.isArray(pipeProg.remaining_stages)) r.remaining_stages = pipeProg.remaining_stages;
        if (pipeProg.title && !r.pipeline_title) r.pipeline_title = String(pipeProg.title);
      }
    }
    enrichedRuns.push(r);
  }

  let notifyState = {};
  let topicHist = [];
  try {
    const [nsRes, thRes] = await Promise.all([
      fetch(`https://raw.githubusercontent.com/${repo}/main/automation/daily_notify_state.json`),
      fetch(`https://raw.githubusercontent.com/${repo}/main/automation/topic_history.json`)
    ]);
    if (nsRes.ok) notifyState = await nsRes.json();
    if (thRes.ok) {
      const thArr = await thRes.json();
      if (Array.isArray(thArr)) topicHist = thArr.slice(-limit);
    }
  } catch {}

  const wfOut = { ok: true, repo, daily_notify_state: notifyState, recent_topic_history: topicHist, workflow_runs: enrichedRuns, recent_runs: enrichedRuns };
  const hasActive = enrichedRuns.some((r) => ["queued", "in_progress", "pending", "waiting", "requested"].includes(r.status));
  await kvPutJson(env, "cache:wf_state_15", wfOut, hasActive ? 20 : 120);
  return wfOut;
}

async function toolInspectWorkflowFile(env, args) {
  const path = String(args.path || "").trim().replace(/^\/+/, "");
  if (!ALLOWED_WORKFLOW_FILES.includes(path)) return { ok: false, error: `File not allowed: ${path}` };
  const resp = await fetch(`https://raw.githubusercontent.com/${getRepo(env)}/main/${path}`);
  if (!resp.ok) return { ok: false, error: `HTTP ${resp.status} reading ${path}` };
  const lines = (await resp.text()).split("\n");
  const s = Math.max(1, Number(args.start_line || 1));
  const e = Math.min(lines.length, Math.max(s, Number(args.end_line || s + 219)));
  const out = [];
  for (let i = s; i <= e; i++) out.push(`${i}: ${lines[i - 1]}`);
  return { ok: true, path, total_lines: lines.length, start_line: s, end_line: e, content: out.join("\n").slice(0, 12000) };
}

async function toolTriggerVideoWorkflow(env, args = {}) {
  const headers = getGithubHeaders(env, true);
  if (!headers) return { ok: false, needs_gh_pat: true, error: "GH_PAT missing in Cloudflare Worker Secrets." };
  const repo = getRepo(env);
  let vtype = String(args.video_type || "auto").toLowerCase();
  if (!["auto", "short", "long"].includes(vtype)) vtype = "auto";
  const bstr = (v, def = false) => {
    if (v === undefined || v === null || v === "") return def ? "true" : "false";
    if (typeof v === "string") return ["true", "1", "yes"].includes(v.trim().toLowerCase()) ? "true" : "false";
    return v ? "true" : "false";
  };
  const rawQ = String(args._user_question || "").toLowerCase();
  const hint = [rawQ, String(args.topic || ""), String(args.custom_prompt || "")].join(" ").toLowerCase();
  const explicitTest = /(\b(test|testing|preview|sample|dry[\s_-]*run)\b|upload\s*(mat|nahi|nhi|na)\s*(kar|karna)|do\s*not\s*upload|don't\s*upload|without\s*upload|टेस्ट|परीक्षण|प्रीव्यू|अपलोड\s*मत|मत\s*करना)/.test(hint);
  const isSafeDry = bstr(args.dry_run) === "true" || bstr(args.dont_upload) === "true" || explicitTest;

  let durSpec = String(args.target_duration_sec || "").trim();
  if (!durSpec && rawQ) {
    const mm = rawQ.match(/(\d+(?:\s*[-–to]+\s*\d+)?)\s*(?:min|mins|minute|minutes|मिनट)\b/);
    const sm = rawQ.match(/(\d+(?:\s*[-–to]+\s*\d+)?)\s*(?:sec|secs|second|seconds|सेकंड)\b/);
    if (mm) durSpec = `${mm[1].replace(/\s+/g, "")}m`;
    else if (sm) durSpec = `${sm[1].replace(/\s+/g, "")}s`;
  }
  let nLang = String(args.notify_lang || "auto").trim().toLowerCase();
  if (!["auto", "en", "hi"].includes(nLang)) nLang = "auto";

  const inputs = {
    video_type: vtype,
    topic: String(args.topic || "").trim().slice(0, 160),
    viral_time_ist: String(args.viral_time_ist || "auto").trim() || "auto",
    publish_at: isSafeDry ? "" : String(args.publish_at || "").trim(),
    target_duration_sec: durSpec.slice(0, 32),
    custom_prompt: String(args.custom_prompt || "").trim().slice(0, 300),
    force_run: isSafeDry ? "true" : bstr(args.force_run, false),
    auto_bgm: bstr(args.auto_bgm, false),
    dry_run: isSafeDry ? "true" : "false",
    publish_now: isSafeDry ? "false" : bstr(args.publish_now, false),
    send_to_telegram: isSafeDry ? "true" : bstr(args.send_to_telegram, false),
    notify_lang: nLang,
    audit_only: bstr(args.audit_only, false),
    night_summary: bstr(args.night_summary, false)
  };

  const resp = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${getWorkflowFile(env)}/dispatches`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ ref: "main", inputs })
  });
  if (!resp.ok) {
    const errTxt = await resp.text();
    return { ok: false, status_code: resp.status, error: errTxt.slice(0, 260), inputs };
  }

  await new Promise((r) => setTimeout(r, 1800));
  let runUrl = `https://github.com/${repo}/actions/workflows/${getWorkflowFile(env)}`;
  let runId = null;
  try {
    const rResp = await fetch(`https://api.github.com/repos/${repo}/actions/runs?per_page=3&event=workflow_dispatch`, { headers });
    if (rResp.ok) {
      const list = (await rResp.json()).workflow_runs || [];
      if (list.length) {
        runId = list[0].id;
        runUrl = list[0].html_url || runUrl;
      }
    }
  } catch {}

  const dh = await kvGetJson(env, "last_dispatch_history", []);
  const nextDh = Array.isArray(dh) ? dh : [];
  nextDh.unshift({ run_id: runId || 0, dispatched_ms: Date.now(), inputs });
  await kvPutJson(env, "last_dispatch_history", nextDh.slice(0, 12));
  return { ok: true, dispatched: true, run_id: runId, run_url: runUrl, inputs };
}

async function toolUpdateVideoSchedule(env, args = {}) {
  const vid = String(args.video_id || "").trim();
  if (!vid) return { ok: false, error: "video_id is required." };
  const cur = await ytJsonRequest(env, "GET", `https://www.googleapis.com/youtube/v3/videos?part=status,snippet&id=${encodeURIComponent(vid)}`);
  if (!cur.items || !cur.items.length) return { ok: false, error: `Video not found: ${vid}` };
  const item = cur.items[0];
  const curSt = item.status || {};
  const curSn = item.snippet || {};
  const reqTitle = String(args.title || "").trim().slice(0, 100);
  if (reqTitle && reqTitle !== String(curSn.title || "").trim()) {
    await ytJsonRequest(env, "PUT", "https://www.googleapis.com/youtube/v3/videos?part=snippet", {
      id: vid,
      snippet: {
        title: reqTitle,
        description: curSn.description || "",
        categoryId: curSn.categoryId || "28",
        ...(curSn.tags && curSn.tags.length ? { tags: curSn.tags } : {}),
        ...(curSn.defaultLanguage ? { defaultLanguage: curSn.defaultLanguage } : {}),
        ...(curSn.defaultAudioLanguage ? { defaultAudioLanguage: curSn.defaultAudioLanguage } : {})
      }
    });
  }
  const statusObj = {
    selfDeclaredMadeForKids: Boolean(curSt.selfDeclaredMadeForKids),
    embeddable: curSt.embeddable !== undefined ? Boolean(curSt.embeddable) : true,
    publicStatsViewable: curSt.publicStatsViewable !== undefined ? Boolean(curSt.publicStatsViewable) : true,
    ...(curSt.containsSyntheticMedia ? { containsSyntheticMedia: true } : {})
  };
  const reqPubNow = args.publish_now === true || String(args.publish_now || "").toLowerCase() === "true";
  const reqPub = String(args.publish_at || "").trim();
  const reqPriv = String(args.privacy_status || "").trim().toLowerCase();
  if (reqPubNow || reqPub.toLowerCase() === "now" || reqPriv === "public") {
    statusObj.privacyStatus = "public";
  } else if (reqPub) {
    statusObj.privacyStatus = "private";
    statusObj.publishAt = reqPub;
  } else {
    statusObj.privacyStatus = reqPriv || curSt.privacyStatus || "private";
    if (statusObj.privacyStatus === "private" && curSt.publishAt) statusObj.publishAt = curSt.publishAt;
  }
  const upd = await ytJsonRequest(env, "PUT", "https://www.googleapis.com/youtube/v3/videos?part=status", {
    id: vid,
    status: statusObj
  });
  const outSt = upd.status || {};
  return {
    ok: true,
    video_id: vid,
    url: `https://youtu.be/${vid}`,
    title: reqTitle || curSn.title || "",
    privacy_status: outSt.privacyStatus || statusObj.privacyStatus,
    publish_at: outSt.publishAt || ""
  };
}

async function toolCancelWorkflowRun(env, args = {}) {
  const headers = getGithubHeaders(env, true);
  if (!headers) return { ok: false, needs_gh_pat: true, error: "GH_PAT missing." };
  const runId = Number(args.run_id || 0);
  if (!runId) return { ok: false, error: "run_id is required." };
  const resp = await fetch(`https://api.github.com/repos/${getRepo(env)}/actions/runs/${runId}/cancel`, {
    method: "POST",
    headers
  });
  if (resp.status >= 200 && resp.status < 300) return { ok: true, cancelled: true, run_id: runId };
  return { ok: false, error: `GitHub cancel HTTP ${resp.status}: ${(await resp.text()).slice(0, 180)}` };
}

async function toolVideoCommentsAndDetails(env, args = {}) {
  const vid = String(args.video_id || "").trim();
  if (!vid) return { ok: false, error: "video_id is required." };
  const vResp = await ytJsonRequest(env, "GET", `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,status,contentDetails&id=${encodeURIComponent(vid)}`);
  if (!vResp.items || !vResp.items.length) return { ok: false, error: "Video not found." };
  const item = vResp.items[0];
  let comments = [];
  try {
    const cResp = await ytJsonRequest(
      env,
      "GET",
      `https://www.googleapis.com/youtube/v3/commentThreads?part=snippet&order=relevance&maxResults=20&textFormat=plainText&videoId=${encodeURIComponent(vid)}`
    );
    comments = (cResp.items || []).map((c) => {
      const top = (c.snippet && c.snippet.topLevelComment && c.snippet.topLevelComment.snippet) || {};
      return {
        author: top.authorDisplayName || "",
        text: String(top.textDisplay || "").slice(0, 400),
        likes: Number(top.likeCount || 0),
        published_ist: top.publishedAt ? formatIst(top.publishedAt) : ""
      };
    });
  } catch {}
  return {
    ok: true,
    video: {
      id: vid,
      url: `https://youtu.be/${vid}`,
      title: (item.snippet && item.snippet.title) || "",
      description: String((item.snippet && item.snippet.description) || "").slice(0, 1200),
      tags: (item.snippet && item.snippet.tags) || [],
      privacy: (item.status && item.status.privacyStatus) || "",
      publish_at: (item.status && item.status.publishAt) || "",
      statistics: item.statistics || {}
    },
    top_comments: comments
  };
}

async function toolDeleteTestVideo(env, args = {}) {
  const repo = getRepo(env);
  const ghHdrs = getGithubHeaders(env, true);
  const botTok = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = String(env.ALLOWED_CHAT_ID || "").split(",")[0].trim();

  let target = String(args.target || "").trim().toLowerCase();
  if (!target) {
    target = (args.id || args.feed_id || args.tg_file_id || args.file_id || args.preview_video_url || args.slug || args.gh_run_id || args.title) ? "specific" : "latest";
  }
  const isAll = target === "all";
  const matchId = String(args.id || args.feed_id || "").trim();
  const matchFid = String(args.tg_file_id || args.file_id || "").trim();
  const matchPurl = String(args.preview_video_url || "").trim();
  const matchSlug = String(args.slug || "").trim();
  const matchRunId = String(args.gh_run_id || "").trim();
  const matchTitle = String(args.title || "").trim().toLowerCase();
  const explicitMsgId = String(args.tg_message_id || "").trim();

  let ghFeedMeta = null;
  let feedArr = [];
  if (ghHdrs) {
    try {
      const gf = await fetch(`https://api.github.com/repos/${repo}/contents/automation/notification_feed.json`, { headers: ghHdrs });
      if (gf.ok) {
        ghFeedMeta = await gf.json();
        const bin = atob(String(ghFeedMeta.content || "").replace(/\s+/g, ""));
        const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        feedArr = JSON.parse(new TextDecoder().decode(bytes)) || [];
      }
    } catch {}
  }
  if (!feedArr.length) {
    try {
      const rawR = await fetch(`https://raw.githubusercontent.com/${repo}/main/automation/notification_feed.json?t=${Date.now()}`);
      if (rawR.ok) feedArr = await rawR.json();
    } catch {}
  }

  const isTestItem = (it) => {
    if (!it) return false;
    const md = it.metadata || {};
    const ev = it.event || "";
    return ev === "test_video_ready" || ev === "episode_dry_run" || (ev === "episode_started" && Boolean(md.dry_run)) || Boolean(it.preview_video_url || md.preview_video_url || it.tg_file_id || md.tg_file_id);
  };

  let latestSlug = "";
  let latestRunId = "";
  if (target === "latest") {
    const first = feedArr.find(isTestItem);
    if (first) {
      const md = first.metadata || {};
      latestSlug = String(md.slug || "");
      latestRunId = String(md.gh_run_id || "");
    }
  }

  const matchedItems = [];
  const delSlugs = new Set(matchSlug ? [matchSlug] : []);
  const delRunIds = new Set(matchRunId ? [matchRunId] : []);
  const delAssetIds = new Set();
  const delKeys = [];
  const tgMsgIds = new Set(explicitMsgId ? [explicitMsgId] : []);

  if (matchId) delKeys.push(matchId);
  if (matchFid) delKeys.push(matchFid);
  if (matchPurl) delKeys.push(matchPurl);
  if (matchSlug) delKeys.push(`slug:${matchSlug}`);
  if (matchRunId) delKeys.push(`run:${matchRunId}`);

  const remainingFeed = [];
  for (const it of feedArr) {
    const md = it.metadata || {};
    const ev = it.event || "";
    const sl = String(md.slug || "");
    const rId = String(md.gh_run_id || "");
    const fid = String(it.tg_file_id || md.tg_file_id || "");
    const purl = String(it.preview_video_url || md.preview_video_url || "");
    let hit = false;
    if (isAll) {
      hit = isTestItem(it) || (ev === "episode_started" && Boolean(md.dry_run));
    } else if (target === "latest") {
      if ((latestSlug && sl === latestSlug) || (latestRunId && rId === latestRunId) || (!matchedItems.length && isTestItem(it))) hit = true;
    } else {
      if (matchId && it.id === matchId) hit = true;
      else if (matchFid && fid === matchFid) hit = true;
      else if (matchPurl && purl === matchPurl) hit = true;
      else if (matchRunId && rId === matchRunId && ev !== "episode_scheduled" && ev !== "episode_published") hit = true;
      else if (matchSlug && sl === matchSlug && (isTestItem(it) || ev === "episode_started")) hit = true;
      else if (matchTitle && isTestItem(it) && String(it.title || "").toLowerCase().includes(matchTitle)) hit = true;
    }
    if (hit) {
      matchedItems.push(it);
      if (it.id) delKeys.push(it.id);
      if (fid) delKeys.push(fid);
      if (purl) delKeys.push(purl);
      if (sl) { delSlugs.add(sl); delKeys.push(`slug:${sl}`); }
      if (rId) { delRunIds.add(rId); delKeys.push(`run:${rId}`); }
      const mid = String(it.tg_message_id || md.tg_message_id || "").trim();
      if (mid) tgMsgIds.add(mid);
      const va = String(it.gh_video_asset_id || md.gh_video_asset_id || "").trim();
      const ta = String(it.gh_thumb_asset_id || md.gh_thumb_asset_id || "").trim();
      if (va) delAssetIds.add(va);
      if (ta) delAssetIds.add(ta);
    } else {
      remainingFeed.push(it);
    }
  }

  let tgDeleted = 0;
  if (botTok && chatId && tgMsgIds.size) {
    for (const mid of tgMsgIds) {
      try {
        const dr = await fetch(`https://api.telegram.org/bot${botTok}/deleteMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, message_id: Number(mid) })
        });
        if (dr.ok && (await dr.json()).ok) tgDeleted++;
      } catch {}
    }
  }

  let ghAssetsDeleted = 0;
  let ghArtifactsDeleted = 0;
  let ghFeedSynced = false;
  if (ghHdrs) {
    try {
      const relR = await fetch(`https://api.github.com/repos/${repo}/releases/tags/test-previews`, { headers: ghHdrs });
      if (relR.ok) {
        const relObj = await relR.json();
        const assets = relObj.assets || [];
        const explicitVidAsset = String(args.gh_video_asset_id || (matchId.startsWith("rel_") ? matchId.slice(4) : "")).trim();
        const explicitThumbAsset = String(args.gh_thumb_asset_id || "").trim();
        if (explicitVidAsset) delAssetIds.add(explicitVidAsset);
        if (explicitThumbAsset) delAssetIds.add(explicitThumbAsset);
        if (target === "latest" && !delAssetIds.size && !delSlugs.size && assets.length) {
          const mp4s = assets.filter((x) => String(x.name || "").toLowerCase().endsWith(".mp4"));
          mp4s.sort((a, b) => String(b.updated_at || b.created_at || "").localeCompare(String(a.updated_at || a.created_at || "")));
          if (mp4s[0]) {
            const topSlug = String(mp4s[0].name || "").replace(/\.mp4$/i, "");
            if (topSlug) delSlugs.add(topSlug);
            delAssetIds.add(String(mp4s[0].id || ""));
          }
        }
        for (const a of assets) {
          const aid = String(a.id || "");
          const aname = String(a.name || "");
          const aurl = String(a.browser_download_url || "");
          const aslug = aname.replace(/(-thumb)?\.(mp4|jpg|png)$/i, "");
          const hitA = isAll
            || delAssetIds.has(aid)
            || (matchPurl && aurl === matchPurl)
            || (matchTitle && aname.toLowerCase().includes(matchTitle.replace(/\s+/g, "-")))
            || [...delSlugs].some((s) => s && (aname.includes(s) || aslug === s));
          if (hitA && aid) {
            const ad = await fetch(`https://api.github.com/repos/${repo}/releases/assets/${encodeURIComponent(aid)}`, {
              method: "DELETE",
              headers: ghHdrs
            });
            if (ad.ok) {
              ghAssetsDeleted++;
              delKeys.push(`rel_${aid}`);
              if (aurl) delKeys.push(aurl);
              if (aslug) delKeys.push(`slug:${aslug}`);
            }
          }
        }
      }
    } catch {}

    try {
      const artR = await fetch(`https://api.github.com/repos/${repo}/actions/artifacts?per_page=100`, { headers: ghHdrs });
      if (artR.ok) {
        const arts = (await artR.json()).artifacts || [];
        for (const art of arts) {
          if (!art.id || !String(art.name || "").startsWith("produced-video-")) continue;
          const wRunId = String((art.workflow_run && art.workflow_run.id) || "");
          const hitArt = isAll || (wRunId && delRunIds.has(wRunId)) || [...delSlugs].some((s) => s && String(art.name).includes(s));
          if (hitArt) {
            const da = await fetch(`https://api.github.com/repos/${repo}/actions/artifacts/${art.id}`, {
              method: "DELETE",
              headers: ghHdrs
            });
            if (da.ok) ghArtifactsDeleted++;
          }
        }
      }
    } catch {}

    if (ghFeedMeta && ghFeedMeta.sha) {
      const outJson = JSON.stringify(remainingFeed, null, 2) + "\n";
      const outBytes = new TextEncoder().encode(outJson);
      let bin = "";
      for (const b of outBytes) bin += String.fromCharCode(b);
      const putR = await fetch(`https://api.github.com/repos/${repo}/contents/automation/notification_feed.json`, {
        method: "PUT",
        headers: { ...ghHdrs, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Purge deleted test video from repository feed via Studio",
          content: btoa(bin),
          sha: ghFeedMeta.sha
        })
      });
      ghFeedSynced = putR.ok;
    }
  }

  await recordDeletedTestKeys(env, delKeys);
  await invalidateStudioCaches(env);
  return {
    ok: true,
    deleted_count: Math.max(matchedItems.length, ghAssetsDeleted > 0 ? 1 : 0),
    deleted_test_keys: delKeys,
    deleted_all: isAll,
    telegram_deleted: tgDeleted,
    github_assets_deleted: ghAssetsDeleted,
    github_artifacts_deleted: ghArtifactsDeleted,
    github_feed_synced: ghFeedSynced,
    partial_quota: !ghFeedSynced && Boolean(ghHdrs)
  };
}

/* ===========================
   Cyclic AI Engine (MAIN Gemini <-> BACKUP Gemini <-> GEMMA 4 Workers AI)
   Groq API is intentionally disabled; Gemma 4 is used across the workflow.
   =========================== */

function isGroqKey(apiKey) {
  return String(apiKey || "").trim().startsWith("gsk_");
}

async function getAiTextPool(env) {
  const pool = [];
  const kMain = String(env.GEMINI_API_KEY || "").trim();
  const kBak = String(env.GEMINI_API_KEY_BACKUP || "").trim();
  const kLlama = String(env.LLAMA_API_KEY || "").trim();
  // Prioritize Gemma 4 first to preserve Gemini API key quota; Gemini MAIN & BACKUP collaborate on failover.
  if (env.AI && typeof env.AI.run === "function") {
    pool.push({ slot: "GEMMA4", provider: "cloudflare_ai", key: "" });
  }
  if (kLlama && !isGroqKey(kLlama)) {
    pool.push({ slot: "GEMMA4_EXT", provider: "llama", key: kLlama });
  }
  if (kMain) pool.push({ slot: "MAIN", provider: "gemini", key: kMain });
  if (kBak && kBak !== kMain) pool.push({ slot: "BACKUP", provider: "gemini", key: kBak });
  if (pool.length <= 1) return pool;

  const active = await kvGetJson(env, "ai_active_slot", null);
  const slotName = active && active.slot ? String(active.slot) : "";
  const idx = pool.findIndex((x) => x.slot === slotName);
  return idx > 0 ? [...pool.slice(idx), ...pool.slice(0, idx)] : pool;
}

function detectLlamaBackend(env, apiKey) {
  const override = String(env.LLAMA_BASE_URL || "").trim().replace(/\/chat\/completions\/?$/i, "").replace(/\/+$/, "");
  const envModel = String(env.LLAMA_MODEL || "").trim();
  const k = String(apiKey || "").trim();
  if (isGroqKey(k) || override.toLowerCase().includes("api.groq.com")) {
    return { disabled: true, baseUrl: "", models: [] };
  }
  let baseUrl = override;
  let models = [];
  if (!baseUrl) {
    if (k.startsWith("sk-or-")) {
      baseUrl = "https://openrouter.ai/api/v1";
      models = ["google/gemma-4-26b-a4b-it:free", "google/gemma-4-31b-it:free"];
    } else if (k.startsWith("csk-")) {
      baseUrl = "https://api.cerebras.ai/v1";
      models = ["gemma-4-26b-a4b-it"];
    } else if (k.startsWith("ghp_") || k.startsWith("github_pat_")) {
      baseUrl = "https://models.github.ai/inference";
      models = ["google/gemma-4-26b-a4b-it"];
    } else {
      baseUrl = "https://api.llama.com/compat/v1";
      models = ["Llama-4-Maverick-17B-128E-Instruct-FP8", "Llama-4-Scout-17B-16E-Instruct-FP8"];
    }
  } else {
    models = ["gemma-4-26b-a4b-it", "gemma-4-31b-it"];
  }
  if (envModel && !models.includes(envModel)) models.unshift(envModel);
  return { disabled: false, baseUrl, models };
}

function getAssistantTools(env) {
  return [
    {
      type: "function",
      name: "get_channel_and_schedule_status",
      description: "Inspect live YouTube channel totals, today's IST schedule coverage, whether a new video will be produced today, and upcoming scheduled uploads.",
      parameters: { type: "object", properties: {}, required: [] }
    },
    {
      type: "function",
      name: "get_youtube_analytics_report",
      description: "Fetch YouTube Analytics API v2 channel and video metrics (views, watch time, retention, subscriber delta, daily trend, traffic sources).",
      parameters: {
        type: "object",
        properties: {
          days: { type: "integer", description: "Past days (default 28)." },
          dimensions: { type: "string", description: "'', 'day', 'video', 'insightTrafficSourceType', or 'subscribedStatus'." },
          filters: { type: "string" },
          max_results: { type: "integer" }
        },
        required: []
      }
    },
    {
      type: "function",
      name: "get_recent_videos_performance",
      description: "List recent uploaded and scheduled YouTube videos with views, likes, comments, duration, and URL.",
      parameters: { type: "object", properties: { limit: { type: "integer" } }, required: [] }
    },
    {
      type: "function",
      name: "get_workflow_runs_and_state",
      description: "Inspect recent and active GitHub Actions workflow runs and daily notification / topic history state.",
      parameters: { type: "object", properties: { limit: { type: "integer" } }, required: [] }
    },
    {
      type: "function",
      name: "inspect_workflow_file",
      description: "Read a repository automation file (`" + ALLOWED_WORKFLOW_FILES.join("`, `") + "`).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", enum: ALLOWED_WORKFLOW_FILES },
          start_line: { type: "integer" },
          end_line: { type: "integer" }
        },
        required: ["path"]
      }
    },
    {
      type: "function",
      name: "get_video_comments_and_details",
      description: "Fetch detailed metadata and top comments for a specific YouTube video ID.",
      parameters: { type: "object", properties: { video_id: { type: "string" } }, required: ["video_id"] }
    },
    {
      type: "function",
      name: "trigger_video_workflow",
      description: "Start a GitHub Actions video/audit workflow. For testing/preview videos without YouTube upload, pass dry_run=true, dont_upload=true, publish_now=false, send_to_telegram=true.",
      parameters: {
        type: "object",
        properties: {
          video_type: { type: "string", enum: ["auto", "short", "long"] },
          topic: { type: "string" },
          target_duration_sec: { type: "string" },
          custom_prompt: { type: "string" },
          dont_upload: { type: "boolean" },
          force_run: { type: "boolean" },
          dry_run: { type: "boolean" },
          send_to_telegram: { type: "boolean" },
          publish_now: { type: "boolean" },
          viral_time_ist: { type: "string" },
          publish_at: { type: "string" },
          auto_bgm: { type: "boolean" },
          audit_only: { type: "boolean" },
          night_summary: { type: "boolean" },
          notify_lang: { type: "string", enum: ["auto", "en", "hi"] }
        },
        required: []
      }
    },
    {
      type: "function",
      name: "update_youtube_video_schedule",
      description: "Update an existing YouTube video's privacy or publish schedule.",
      parameters: {
        type: "object",
        properties: {
          video_id: { type: "string" },
          privacy_status: { type: "string", enum: ["public", "private", "unlisted"] },
          publish_at: { type: "string" }
        },
        required: ["video_id"]
      }
    },
    {
      type: "function",
      name: "cancel_workflow_run",
      description: "Cancel a queued or running GitHub Actions workflow run by run_id.",
      parameters: { type: "object", properties: { run_id: { type: "integer" } }, required: ["run_id"] }
    },
    {
      type: "function",
      name: "delete_test_video",
      description: "Permanently purge one or all generated test preview videos across Studio, Telegram, GitHub Releases, workflow artifacts, and repository feed.",
      parameters: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["latest", "all", "specific"] },
          title: { type: "string" },
          file_id: { type: "string" }
        },
        required: []
      }
    }
  ];
}

async function dispatchAiTool(env, name, rawArgs, userQuestion) {
  const args = { ...(rawArgs || {}), _user_question: String(userQuestion || "") };
  try {
    if (name === "get_channel_and_schedule_status") return buildScheduleFromCore(await fetchRecentVideosCore(env, 45));
    if (name === "get_youtube_analytics_report") return toolYouTubeAnalytics(env, args);
    if (name === "get_recent_videos_performance") {
      const core = await fetchRecentVideosCore(env, 45);
      return { ok: true, videos: mapRecentVideos(core, Number(args.limit || 20)) };
    }
    if (name === "get_workflow_runs_and_state") return getWorkflowRunsAndState(env, Number(args.limit || 10));
    if (name === "inspect_workflow_file") return toolInspectWorkflowFile(env, args);
    if (name === "get_video_comments_and_details") return toolVideoCommentsAndDetails(env, args);
    if (name === "trigger_video_workflow") {
      const out = await toolTriggerVideoWorkflow(env, args);
      if (out.ok) await invalidateStudioCaches(env);
      return out;
    }
    if (name === "update_youtube_video_schedule") {
      const out = await toolUpdateVideoSchedule(env, args);
      if (out.ok) await invalidateStudioCaches(env);
      return out;
    }
    if (name === "cancel_workflow_run") {
      const out = await toolCancelWorkflowRun(env, args);
      if (out.ok) await invalidateStudioCaches(env);
      return out;
    }
    if (name === "delete_test_video") return toolDeleteTestVideo(env, args);
    return { ok: false, error: `Unknown tool: ${name}` };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

async function callGeminiInteractions(apiKey, payload) {
  const resp = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const txt = await resp.text();
  if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}: ${txt.slice(0, 260)}`);
  return JSON.parse(txt);
}

function isSwitchableAiErr(errText) {
  const low = String(errText || "").toLowerCase();
  return ["429", "resource_exhausted", "quota", "rate", "limit", "api_key_invalid", "invalid", "401", "402", "403", "503", "unavailable", "overloaded"].some((t) => low.includes(t));
}

async function callCloudflareWorkersAiChat(env, sysInst, question, openAiTools) {
  if (!env.AI || typeof env.AI.run !== "function") {
    throw new Error("Cloudflare Workers AI binding missing.");
  }
  const cfModels = [GEMMA4_CF_MODEL];
  let lastCfErr = "";
  for (const model of cfModels) {
    try {
      const toolsUsed = [];
      const messages = [
        { role: "system", content: sysInst },
        { role: "user", content: question }
      ];
      let ansTxt = "";
      for (let round = 0; round < 5; round++) {
        const payload = (round === 0 && Array.isArray(openAiTools) && openAiTools.length)
          ? { messages, tools: openAiTools, temperature: 0.25, max_tokens: 900, chat_template_kwargs: { enable_thinking: false } }
          : { messages, temperature: 0.25, max_tokens: 900, chat_template_kwargs: { enable_thinking: false } };
        const resp = await runAiBinding(env, model, payload);
        const msg = resp && Array.isArray(resp.choices) && resp.choices[0] ? (resp.choices[0].message || {}) : null;
        const tcs = (msg && Array.isArray(msg.tool_calls) && msg.tool_calls.length)
          ? msg.tool_calls
          : (Array.isArray(resp && resp.tool_calls) ? resp.tool_calls : []);
        if (tcs.length && round < 4) {
          messages.push({ role: "assistant", content: (msg && msg.content) || "", tool_calls: tcs });
          for (let i = 0; i < tcs.length; i++) {
            const tc = tcs[i] || {};
            const fn = tc.function || tc;
            const fnName = String(fn.name || "");
            let fArgs = {};
            try { fArgs = typeof fn.arguments === "string" ? JSON.parse(fn.arguments || "{}") : (fn.arguments || {}); } catch {}
            if (fnName) {
              toolsUsed.push(fnName);
              const out = await dispatchAiTool(env, fnName, fArgs, question);
              messages.push({ role: "tool", tool_call_id: tc.id || `call_${i}`, name: fnName, content: JSON.stringify(out) });
            }
          }
          continue;
        }
        ansTxt = stripEmojis((msg && msg.content) || (resp && resp.response) || "").trim();
        if (ansTxt) return { answer: ansTxt, model, keySlot: "GEMMA4", toolsUsed };
      }
    } catch (e) {
      lastCfErr = String(e && e.message ? e.message : e);
    }
  }
  throw new Error(`Gemma 4 Workers AI failed: ${lastCfErr}`);
}

function parseJsonObjectLoose(raw) {
  const txt = String(raw || "").trim();
  if (!txt) return null;
  const cleaned = txt.replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
  try { return JSON.parse(cleaned); } catch {}
  const s = cleaned.indexOf("{");
  const e = cleaned.lastIndexOf("}");
  if (s >= 0 && e > s) {
    try { return JSON.parse(cleaned.slice(s, e + 1)); } catch {}
  }
  return null;
}

const JARGON_STRIP_RE = /\b(workflow|github actions|runner|run id|pipeline|cron|checkout|commit|artifact|yaml|dispatch)\b/gi;

function sanitizeFriendlyTelegramText(rawText) {
  let t = stripEmojis(String(rawText || "")).trim();
  t = t.replace(/\[[#-]{5,}\]\s*\d+%/g, "").replace(/वर्कफ़्लो/g, "वीडियो सिस्टम").replace(/रन\s*ID\s*[:#]?\s*\d*/gi, "").replace(JARGON_STRIP_RE, "").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return t;
}

async function decideAndWriteAiTelegramMessage(env, { eventType = "update", facts = {}, lang = "hi", shouldDecide = true, fallbackMessage = "" } = {}) {
  const useHi = String(lang || "hi").toLowerCase() !== "en";
  const langRule = useHi
    ? "Write message in natural, warm, everyday Hindi (Devanagari script). Keep channel/video titles accurate."
    : "Write message in warm, natural, everyday English.";
  const decideRule = shouldDecide
    ? "Set send=true ONLY when there is a genuinely useful update worth messaging the creator (for example: a video is finally ready/uploaded/scheduled, a real error or stall needs attention, or an important milestone changed since the last message). For routine background checks, tiny percentage bumps, maintenance syncs, or repetitive 'still running' states, set send=false and leave message empty."
    : "Set send=true and write the best concise, friendly message for this event.";
  const sysPrompt =
    "You are the personal AI assistant for the YouTube channel 'Steps of Tomorrow', messaging the creator on Telegram.\n" +
    `Current IST: ${formatIst(new Date())}.\n` +
    "RULES:\n" +
    `1. ${langRule}\n` +
    `2. ${decideRule}\n` +
    "3. STRICT NO-JARGON RULE: Never use words like workflow, runner, run ID, pipeline, cron, checkout, commit, artifact, YAML, GitHub Actions, dispatch, or ASCII progress bars. Speak naturally about the video or channel (like a helpful teammate).\n" +
    "4. NO EMOJIS anywhere (screen-reader accessibility for TalkBack & NVDA).\n" +
    "5. Do NOT use preset robotic templates. Keep it short, clear, warm, and human (2 to 5 short lines).\n" +
    '6. Respond with ONLY valid JSON: {"send": true/false, "reason": "short reason", "message": "text or empty string"}';

  const userPrompt = `EVENT_TYPE: ${eventType}\nFACTS_JSON:\n${JSON.stringify(facts, null, 2)}`;
  if (env.AI && typeof env.AI.run === "function") {
    try {
      const resp = await runAiBinding(env, GEMMA4_CF_MODEL, {
        messages: [
          { role: "system", content: sysPrompt },
          { role: "user", content: userPrompt }
        ],
        max_tokens: 550,
        chat_template_kwargs: { enable_thinking: false },
        temperature: 0.3
      });
      const content = (resp && resp.choices && resp.choices[0] && resp.choices[0].message && resp.choices[0].message.content) || (resp && resp.response) || "";
      const parsed = parseJsonObjectLoose(content);
      if (parsed && typeof parsed.send === "boolean") {
        const cleanMsg = sanitizeFriendlyTelegramText(parsed.message || "");
        if (!parsed.send || !cleanMsg) {
          return { send: false, reason: String(parsed.reason || "ai_skipped"), message: "", model: GEMMA4_CF_MODEL };
        }
        return { send: true, reason: String(parsed.reason || "ai_decided"), message: cleanMsg, model: GEMMA4_CF_MODEL };
      }
    } catch (e) {
      logEvent("warn", "ai_tg_compose_err", { err: String(e && e.message ? e.message : e).slice(0, 140) });
    }
  }
  const fb = sanitizeFriendlyTelegramText(fallbackMessage);
  if (shouldDecide) {
    return { send: false, reason: "ai_unavailable_skip_spam", message: "", model: "none" };
  }
  return { send: Boolean(fb), reason: "fallback", message: fb, model: "fallback" };
}

async function askAiResearchAgent(env, question, threadKey = "default") {
  const startedMs = Date.now();
  const pool = await getAiTextPool(env);
  if (!pool.length && !env.AI) throw new Error("No AI API keys or Cloudflare AI binding configured.");

  const sysInst =
    "You are the private, intelligent AI assistant & workflow controller for the YouTube channel 'Steps of Tomorrow'.\n" +
    `Current Indian Standard Time (IST): ${formatIst(new Date())} (${istWeekday(new Date())}).\n\n` +
    "CRITICAL RULES:\n" +
    "1. LANGUAGE MIRRORING (MANDATORY): Reply in the EXACT SAME language and script as the user's current message (Hindi Devanagari -> Hindi Devanagari; English -> clear English; Hinglish -> Hinglish), and pass notify_lang ('hi' or 'en') on workflow triggers.\n" +
    "2. ACCESSIBILITY: Never use emojis anywhere (screen-reader safety for NVDA & TalkBack).\n" +
    "3. RESEARCH FIRST: Before answering about stats, analytics, or whether a video will be made today, ALWAYS call the live tools first.\n" +
    "4. WORKFLOW CONTROLS: For test/preview/no-upload video requests set dry_run=true, dont_upload=true, publish_now=false, force_run=true, send_to_telegram=true. For deleting test videos call delete_test_video.\n" +
    "5. HONESTY: Report tool results truthfully and state that video generation takes ~3 to 5 minutes.";

  const tools = getAssistantTools(env);
  const openAiTools = tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters }
  }));

  let prevId = String((await kvGetJson(env, `prev_int:${threadKey}`, null))?.id || "");
  const maxTiers = Math.max(GEMINI_TEXT_MODELS.length, 4);
  let lastErr = "";

  for (let tier = 0; tier < maxTiers; tier++) {
    for (let sIdx = 0; sIdx < pool.length; sIdx++) {
      const slotObj = pool[sIdx];
      const toolsUsed = [];
      try {
        if (slotObj.provider === "gemini") {
          if (tier >= GEMINI_TEXT_MODELS.length) continue;
          const model = GEMINI_TEXT_MODELS[tier];
          const body = {
            model,
            input: question,
            system_instruction: sysInst,
            tools,
            generation_config: { thinking_level: "medium" },
            ...(prevId ? { previous_interaction_id: prevId } : {})
          };
          let data = await callGeminiInteractions(slotObj.key, body);
          for (let round = 0; round < 7; round++) {
            const calls = (data.outputs || []).filter((o) => o && o.type === "function_call");
            if (!calls.length) break;
            const results = [];
            for (const fc of calls) {
              toolsUsed.push(fc.name);
              const out = await dispatchAiTool(env, fc.name, fc.arguments || {}, question);
              results.push({ type: "function_result", name: fc.name, call_id: fc.id, result: [{ type: "text", text: JSON.stringify(out) }] });
            }
            data = await callGeminiInteractions(slotObj.key, {
              model,
              input: results,
              system_instruction: sysInst,
              tools,
              previous_interaction_id: data.id,
              generation_config: { thinking_level: "medium" }
            });
          }
          const ansTxt = stripEmojis(((data.outputs || []).filter((o) => o && o.type === "text").map((o) => o.text || "").join("\n"))).trim();
          if (!ansTxt) throw new Error(`Empty response from ${model}`);
          if (data.id) await kvPutJson(env, `prev_int:${threadKey}`, { id: data.id }, 86400);
          await kvPutJson(env, "ai_active_slot", { slot: slotObj.slot, model }, 21600);
          await logAiUsageToD1(env, { channel: threadKey, provider: "gemini", model, slot: slotObj.slot, toolsUsed, latencyMs: Date.now() - startedMs, ok: true });
          return { answer: ansTxt, model, keySlot: slotObj.slot, toolsUsed };
        } else if (slotObj.provider === "cloudflare_ai") {
          if (tier > 0) continue;
          const cfRes = await callCloudflareWorkersAiChat(env, sysInst, question, openAiTools);
          await kvPutJson(env, "ai_active_slot", { slot: "GEMMA4", model: cfRes.model }, 21600);
          await logAiUsageToD1(env, { channel: threadKey, provider: "cloudflare_workers_ai", model: cfRes.model, slot: "GEMMA4", toolsUsed: cfRes.toolsUsed, latencyMs: Date.now() - startedMs, ok: true });
          return cfRes;
        } else {
          const lCfg = detectLlamaBackend(env, slotObj.key);
          if (lCfg.disabled || tier >= lCfg.models.length) continue;
          const model = lCfg.models[tier];
          const messages = [{ role: "system", content: sysInst }, { role: "user", content: question }];
          let ansTxt = "";
          for (let round = 0; round < 7; round++) {
            const hdrs = { Authorization: `Bearer ${slotObj.key}`, "Content-Type": "application/json" };
            if (lCfg.baseUrl.includes("github.ai")) hdrs.Accept = "application/vnd.github+json";
            const resp = await fetch(`${lCfg.baseUrl}/chat/completions`, {
              method: "POST",
              headers: hdrs,
              body: JSON.stringify({ model, messages, tools: openAiTools, tool_choice: "auto", temperature: 0.35 })
            });
            const raw = await resp.text();
            if (!resp.ok) throw new Error(`OpenModel HTTP ${resp.status}: ${raw.slice(0, 260)}`);
            const msg = ((JSON.parse(raw).choices || [])[0] || {}).message || {};
            const tcs = msg.tool_calls || [];
            if (!tcs.length) {
              ansTxt = stripEmojis(msg.content || "").trim();
              break;
            }
            messages.push({ role: "assistant", content: msg.content || "", tool_calls: tcs });
            for (const tc of tcs) {
              const fn = tc.function || {};
              let fArgs = {};
              try { fArgs = typeof fn.arguments === "string" ? JSON.parse(fn.arguments || "{}") : (fn.arguments || {}); } catch {}
              toolsUsed.push(fn.name);
              const out = await dispatchAiTool(env, fn.name, fArgs, question);
              messages.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify(out) });
            }
          }
          if (!ansTxt) throw new Error(`Empty response from ${model}`);
          await kvPutJson(env, "ai_active_slot", { slot: slotObj.slot, model }, 21600);
          await logAiUsageToD1(env, { channel: threadKey, provider: "gemma4_ext", model, slot: slotObj.slot, toolsUsed, latencyMs: Date.now() - startedMs, ok: true });
          return { answer: ansTxt, model, keySlot: slotObj.slot, toolsUsed };
        }
      } catch (err) {
        lastErr = String(err && err.message ? err.message : err);
        logEvent("warn", "ai_slot_failover", { slot: slotObj.slot, err: lastErr.slice(0, 140) });
        if (prevId && lastErr.toLowerCase().includes("interaction")) prevId = "";
        if (pool.length > 1 && isSwitchableAiErr(lastErr)) {
          const next = pool[(sIdx + 1) % pool.length];
          await kvPutJson(env, "ai_active_slot", { slot: next.slot }, 21600);
          prevId = "";
        }
      }
    }
  }

  if (env.AI) {
    try {
      const cfRes = await callCloudflareWorkersAiChat(env, sysInst, question, openAiTools);
      await kvPutJson(env, "ai_active_slot", { slot: "CLOUDFLARE_AI", model: cfRes.model }, 21600);
      await logAiUsageToD1(env, { channel: threadKey, provider: "cloudflare_workers_ai", model: cfRes.model, slot: "CLOUDFLARE_AI", toolsUsed: cfRes.toolsUsed, latencyMs: Date.now() - startedMs, ok: true });
      return cfRes;
    } catch (cfErr) {
      lastErr = `${lastErr} | ${cfErr && cfErr.message ? cfErr.message : String(cfErr)}`;
    }
  }
  await logAiUsageToD1(env, { channel: threadKey, provider: "failed", model: "", slot: "NONE", toolsUsed: [], latencyMs: Date.now() - startedMs, ok: false });
  throw new Error(`All AI providers failed: ${lastErr}`);
}

/* ===========================
   Telegram Bot Helpers & Webhook
   =========================== */

async function sendTelegramMessage(token, chatId, text) {
  const chunks = [];
  const raw = String(text || "");
  for (let i = 0; i < raw.length; i += 3800) chunks.push(raw.slice(i, i + 3800));
  for (const part of chunks) {
    const resp = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: part, disable_web_page_preview: true })
    });
    if (!resp.ok) return { ok: false, error: await resp.text() };
  }
  return { ok: true };
}

async function transcribeAudioBase64(env, b64, mimeType = "audio/mp4", rawBytes = null, channel = "voice_stt") {
  const cleanB64 = String(b64 || "").replace(/^data:[^;]+;base64,/, "").trim();
  if (!cleanB64) return { ok: false, transcript: "", provider: "none", model: "", error: "Empty audio payload." };
  const startedMs = Date.now();
  const kMain = String(env.GEMINI_API_KEY || "").trim();
  const kBak = String(env.GEMINI_API_KEY_BACKUP || "").trim();
  const gemKeys = [kMain, kBak].filter(Boolean);
  let lastErr = "";

  // Tier 1: Gemini Multimodal Audio Transcription (best Hindi/Hinglish/English accuracy)
  for (const model of GEMINI_TEXT_MODELS) {
    for (let i = 0; i < gemKeys.length; i++) {
      try {
        const gResp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST",
          headers: { "x-goog-api-key": gemKeys[i], "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{
              parts: [
                { inlineData: { mimeType: mimeType || "audio/mp4", data: cleanB64 } },
                { text: "Transcribe this Hindi, Hinglish, or English voice command accurately word for word. Return ONLY the clean spoken text with proper punctuation, no markdown or commentary." }
              ]
            }]
          })
        });
        if (gResp.ok) {
          const j = await gResp.json();
          const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
          const txt = stripEmojis(parts.map((p) => p.text || "").join(" ").trim());
          if (txt) {
            await logAiUsageToD1(env, { channel, provider: "gemini_stt", model, slot: i === 0 ? "MAIN" : "BACKUP", toolsUsed: [], latencyMs: Date.now() - startedMs, ok: true });
            return { ok: true, transcript: txt, provider: "gemini", model };
          }
        } else {
          lastErr = `Gemini STT HTTP ${gResp.status}`;
        }
      } catch (e) {
        lastErr = String(e && e.message ? e.message : e);
      }
    }
  }

  // Tier 2: Cloudflare Workers AI Whisper via AI Gateway (zero Gemini quota dependency)
  if (env.AI) {
    try {
      const turboRes = await runAiBinding(env, "@cf/openai/whisper-large-v3-turbo", { audio: cleanB64 });
      const txt = stripEmojis(String((turboRes && (turboRes.text || (turboRes.result && turboRes.result.text))) || "").trim());
      if (txt) {
        await logAiUsageToD1(env, { channel, provider: "cloudflare_workers_ai_stt", model: "@cf/openai/whisper-large-v3-turbo", slot: "CLOUDFLARE_AI", toolsUsed: [], latencyMs: Date.now() - startedMs, ok: true });
        return { ok: true, transcript: txt, provider: "cloudflare_ai", model: "@cf/openai/whisper-large-v3-turbo" };
      }
    } catch (e) {
      lastErr = String(e && e.message ? e.message : e);
    }
    if (rawBytes && rawBytes.length > 0 && rawBytes.length <= 450000) {
      try {
        const wRes = await runAiBinding(env, "@cf/openai/whisper", { audio: Array.from(rawBytes) });
        const txt = stripEmojis(String((wRes && (wRes.text || (wRes.result && wRes.result.text))) || "").trim());
        if (txt) {
          await logAiUsageToD1(env, { channel, provider: "cloudflare_workers_ai_stt", model: "@cf/openai/whisper", slot: "CLOUDFLARE_AI", toolsUsed: [], latencyMs: Date.now() - startedMs, ok: true });
          return { ok: true, transcript: txt, provider: "cloudflare_ai", model: "@cf/openai/whisper" };
        }
      } catch (e2) {
        lastErr = String(e2 && e2.message ? e2.message : e2);
      }
    }
  }

  await logAiUsageToD1(env, { channel, provider: "stt_failed", model: "", slot: "NONE", toolsUsed: [], latencyMs: Date.now() - startedMs, ok: false });
  return { ok: false, transcript: "", provider: "none", model: "", error: lastErr || "Speech-to-text could not transcribe audio." };
}

async function transcribeTelegramAudio(env, token, fileId, mimeType = "audio/ogg") {
  if (!token || !fileId) return "";
  try {
    const gFileR = await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`);
    const gFile = await gFileR.json();
    const fPath = gFile.result && gFile.result.file_path;
    if (!fPath) return "";
    const binR = await fetch(`https://api.telegram.org/file/bot${token}/${fPath}`);
    if (!binR.ok) return "";
    const buf = new Uint8Array(await binR.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    const res = await transcribeAudioBase64(env, btoa(bin), mimeType, buf, "telegram_stt");
    return res.ok ? res.transcript : "";
  } catch {
    return "";
  }
}

async function processTelegramUpdate(env, update) {
  const token = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  const allowedRaw = String(env.ALLOWED_CHAT_ID || "").trim();
  const updateId = String((update && update.update_id) || "");
  const msg = update.message || update.edited_message || (update.callback_query && update.callback_query.message);
  const chatId = msg && msg.chat ? String(msg.chat.id || "").trim() : "";
  if (!token || !msg || !chatId) return;

  const allowed = allowedRaw.split(",").map((s) => s.trim()).filter(Boolean);
  if (allowed.length && !allowed.includes(chatId)) return;

  if (updateId) {
    const done = await kvGetJson(env, `tg_done:${updateId}`, null);
    if (done) return;
    await kvPutJson(env, `tg_done:${updateId}`, { ts: Date.now() }, 21600);
  }

  let text = String(msg.text || msg.caption || (update.callback_query && update.callback_query.data) || "").trim();
  if (!text && (msg.voice || msg.audio)) {
    const m = msg.voice || msg.audio;
    await fetch(`https://api.telegram.org/bot${token}/sendChatAction`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, action: "typing" })
    }).catch(() => {});
    text = await transcribeTelegramAudio(env, token, m.file_id, m.mime_type || "audio/ogg");
  }
  if (!text) {
    const rep = await decideAndWriteAiTelegramMessage(env, {
      eventType: "empty_user_message",
      facts: { note: "User sent an empty or unreadable message." },
      lang: "hi",
      shouldDecide: false,
      fallbackMessage: "आप अपना सवाल लिखकर या वॉइस मैसेज में भेज सकते हैं।"
    });
    if (rep.message) await sendTelegramMessage(token, chatId, rep.message);
    return;
  }
  if (text.toLowerCase() === "/reset" || text.toLowerCase() === "/new") {
    await kvDelete(env, `prev_int:tg_${chatId}`);
    const rep = await decideAndWriteAiTelegramMessage(env, {
      eventType: "conversation_reset",
      facts: { note: "Previous conversation memory cleared. Ready for a fresh chat." },
      lang: "hi",
      shouldDecide: false,
      fallbackMessage: "पिछली बातचीत साफ कर दी है। अब नया सवाल पूछ सकते हैं।"
    });
    if (rep.message) await sendTelegramMessage(token, chatId, rep.message);
    return;
  }
  if (text.toLowerCase() === "/start") {
    const rep = await decideAndWriteAiTelegramMessage(env, {
      eventType: "bot_welcome",
      facts: { channel: "Steps of Tomorrow", capabilities: ["channel views and analytics", "schedule checks", "creating and deleting videos"] },
      lang: "hi",
      shouldDecide: false,
      fallbackMessage: "नमस्ते, मैं आपके Steps of Tomorrow चैनल का सहायक हूँ। आप व्यूज़, शेड्यूल या नई वीडियो के बारे में पूछ सकते हैं।"
    });
    if (rep.message) await sendTelegramMessage(token, chatId, rep.message);
    return;
  }

  await fetch(`https://api.telegram.org/bot${token}/sendChatAction`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, action: "typing" })
  }).catch(() => {});

  try {
    const res = await askAiResearchAgent(env, text, `tg_${chatId}`);
    if (res.toolsUsed && (res.toolsUsed.includes("trigger_video_workflow") || res.toolsUsed.includes("update_youtube_video_schedule") || res.toolsUsed.includes("delete_test_video"))) {
      await appendWebActivityLog(env, "Telegram AI Command Executed", `${text}\n\n${res.answer.slice(0, 300)}`, "telegram_ai_command");
    }
    await sendTelegramMessage(token, chatId, res.answer);
  } catch (err) {
    const rep = await decideAndWriteAiTelegramMessage(env, {
      eventType: "temporary_error",
      facts: { error_summary: String(err).slice(0, 120) },
      lang: "hi",
      shouldDecide: false,
      fallbackMessage: "अभी थोड़ी सी दिक्कत आ गई है। कृपया कुछ देर बाद दोबारा पूछें।"
    });
    await sendTelegramMessage(token, chatId, rep.message || "अभी थोड़ी सी दिक्कत आ गई है। कृपया कुछ देर बाद दोबारा पूछें।");
  }
}

async function getTelegramWebhookInfo(env) {
  const token = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!token) return { ok: false, error: "TELEGRAM_BOT_TOKEN missing in Cloudflare Secrets." };
  const cached = await kvGetJson(env, "cache:tg_webhook_v1", null);
  if (cached && cached.ok) return cached;
  const [meR, whR] = await Promise.all([
    fetch(`https://api.telegram.org/bot${token}/getMe`),
    fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`)
  ]);
  const meJ = await meR.json().catch(() => ({}));
  const whJ = await whR.json().catch(() => ({}));
  if (!whJ.ok) return { ok: false, error: whJ.description || "Telegram getWebhookInfo failed" };
  const r = whJ.result || {};
  const url = String(r.url || "");
    const urlTail = url.slice(-40);
    const isCf = url.includes("workers.dev") && url.includes("/telegram");
    const isLegacyExec = url.endsWith("/exec");
    const out = {
      ok: true,
      bot_username: (meJ.result && meJ.result.username) ? `@${meJ.result.username}` : "@Stepsoftomorrowbot",
      url,
      url_tail: urlTail,
      is_cloudflare: isCf,
      is_exec: isCf || isLegacyExec,
      pending_update_count: Number(r.pending_update_count || 0),
      last_error_date_ist: r.last_error_date ? formatIst(Number(r.last_error_date) * 1000) : "",
      last_error_message: String(r.last_error_message || "")
    };
  await kvPutJson(env, "cache:tg_webhook_v1", out, 180);
  return out;
}

/* ===========================
   Portal Action Dispatcher
   =========================== */

async function handlePortalApi(request, env, payload) {
  const action = String(payload.action || "").trim();
  const originUrl = new URL(request.url).origin;

  if (action === "auth_signup") {
    const email = normalizeEmail(payload.email);
    const password = String(payload.password || "");
    if (!isValidEmail(email)) return { ok: false, error: "Please enter a valid email address." };
    if (password.length < 8) return { ok: false, error: "Password must be at least 8 characters long." };
    const allow = getAllowedOwnerEmails(env);
    if (allow.length && !allow.includes(email)) return { ok: false, error: "Restricted to authorized channel owner email." };
    const existing = await getStoredWebUser(env);
    if (existing && existing.verified && existing.email !== email) return { ok: false, error: "A verified owner account already exists." };
    if (existing && existing.verified && existing.email === email) return { ok: false, error: "This email is already verified. Sign in instead." };
    const salt = randomHex(24);
    const pwHash = await pbkdf2Hash(password, salt);
    await saveWebUser(env, { email, salt, pw_hash: pwHash, algo: "pbkdf2_v1", verified: false, created_at: new Date().toISOString() });
    const deliv = await sendOtpNotification(env, email, "verify");
    return { ok: true, needs_verification: true, email, message: `A 6-digit OTP has been sent via ${deliv.channel}.` };
  }

  if (action === "auth_verify_email") {
    const email = normalizeEmail(payload.email);
    const user = await getStoredWebUser(env);
    if (!user || user.email !== email) return { ok: false, error: "Sign up with this email first." };
    const check = await verifyOtpCode(env, email, "verify", payload.otp);
    if (!check.ok) return check;
    user.verified = true;
    user.verified_at = new Date().toISOString();
    await saveWebUser(env, user);
    const sess = await issueSessionToken(env, email);
    await appendWebActivityLog(env, "Portal Account Verified", `${email} verified and signed in.`, "auth_verified");
    return { ok: true, verified: true, email, token: sess.token, expires_at: sess.expires_at };
  }

  if (action === "auth_resend_otp") {
    const email = normalizeEmail(payload.email);
    const purpose = payload.purpose === "reset" ? "reset" : "verify";
    const user = await getStoredWebUser(env);
    if (!user || user.email !== email) return { ok: false, error: "Email not found." };
    const deliv = await sendOtpNotification(env, email, purpose);
    return { ok: true, message: `A fresh OTP was sent via ${deliv.channel}.` };
  }

  if (action === "auth_login") {
    const email = normalizeEmail(payload.email);
    const password = String(payload.password || "");
    const rlKey = `rl:login:${email}`;
    if (!(await checkRateLimit(env, rlKey))) {
      return { ok: false, error: "Too many failed attempts. Wait 15 minutes or reset your password." };
    }
    const user = await getStoredWebUser(env);
    if (!user || user.email !== email) {
      await recordRateFailure(env, rlKey);
      return { ok: false, error: "Incorrect email or password, or sign up first." };
    }
    if (!(await verifyPasswordMatch(password, user))) {
      await recordRateFailure(env, rlKey);
      return { ok: false, error: "Incorrect password." };
    }
    if (user.algo !== "pbkdf2_v1") {
      const nextSalt = randomHex(24);
      user.salt = nextSalt;
      user.algo = "pbkdf2_v1";
      user.pw_hash = await pbkdf2Hash(password, nextSalt);
      await saveWebUser(env, user);
    }
    if (!user.verified) {
      const deliv = await sendOtpNotification(env, email, "verify");
      return { ok: true, needs_verification: true, email, message: `Account unverified. Fresh OTP sent via ${deliv.channel}.` };
    }
    await kvDelete(env, rlKey);
    const sess = await issueSessionToken(env, email);
    return { ok: true, email, token: sess.token, expires_at: sess.expires_at };
  }

  if (action === "auth_forgot_password") {
    const email = normalizeEmail(payload.email);
    const user = await getStoredWebUser(env);
    if (!user || user.email !== email) return { ok: false, error: "Registered email not found." };
    const deliv = await sendOtpNotification(env, email, "reset");
    return { ok: true, email, message: `A 6-digit password reset OTP was sent via ${deliv.channel}.` };
  }

  if (action === "auth_reset_password") {
    const email = normalizeEmail(payload.email);
    const newPw = String(payload.new_password || "");
    if (newPw.length < 8) return { ok: false, error: "Password must be at least 8 characters." };
    const user = await getStoredWebUser(env);
    if (!user || user.email !== email) return { ok: false, error: "Account not found." };
    const check = await verifyOtpCode(env, email, "reset", payload.otp);
    if (!check.ok) return check;
    const salt = randomHex(24);
    user.salt = salt;
    user.algo = "pbkdf2_v1";
    user.pw_hash = await pbkdf2Hash(newPw, salt);
    user.verified = true;
    await saveWebUser(env, user);
    const sess = await issueSessionToken(env, email);
    return { ok: true, email, token: sess.token, message: "Password updated cleanly." };
  }

  if (action === "auth_logout") {
    const tok = String(payload.token || "").trim();
    if (tok) await kvDelete(env, `sess:${tok}`);
    return { ok: true };
  }

  if (action === "setup_status") {
    return { ok: true, config_status: getConfigStatusMap(env) };
  }

  if (action === "generate_ai_image" || new URL(request.url).pathname === "/ai_image") {
    const isPipe = await isAuthorizedPipelineCall(request, env, payload);
    const sessOk = isPipe ? { email: "pipeline@system" } : await requireWebSession(env, payload);
    if (!sessOk) return { ok: false, auth_required: true, error: "Unauthorized AI image request." };
    const startedMs = Date.now();
    const imgRes = await generateWorkersAiImage(env, payload);
    await logAiUsageToD1(env, {
      channel: isPipe ? "pipeline" : "portal",
      provider: "cloudflare_workers_ai",
      model: imgRes.model || "flux-2-klein",
      slot: "WORKERS_AI_IMAGE",
      toolsUsed: [],
      latencyMs: Date.now() - startedMs,
      ok: Boolean(imgRes.ok)
    });
    return imgRes;
  }

  if (action === "ai_telegram_compose" || new URL(request.url).pathname === "/ai_telegram_compose") {
    const isPipe = await isAuthorizedPipelineCall(request, env, payload);
    if (!isPipe) return { ok: false, auth_required: true, error: "Unauthorized compose request." };
    const aiRes = await decideAndWriteAiTelegramMessage(env, {
      eventType: String(payload.event_type || "update"),
      facts: (payload.facts && typeof payload.facts === "object") ? payload.facts : {},
      lang: String(payload.lang || "hi"),
      shouldDecide: Boolean(payload.should_decide),
      fallbackMessage: String(payload.fallback_message || "")
    });
    return { ok: true, ...aiRes };
  }

  if (action === "pipeline_progress" || new URL(request.url).pathname === "/pipeline_progress") {
    const isPipe = await isAuthorizedPipelineCall(request, env, payload);
    if (!isPipe) return { ok: false, auth_required: true, error: "Unauthorized progress update." };
    const runId = String(payload.run_id || "").trim();
    if (!runId) return { ok: false, error: "run_id required" };
    const rec = {
      run_id: runId,
      title: String(payload.title || "").slice(0, 140),
      video_type: String(payload.video_type || ""),
      percent: Math.min(100, Math.max(0, Number(payload.percent || 0))),
      stage: String(payload.stage || ""),
      stage_label: String(payload.stage_label || payload.stage || ""),
      detail: String(payload.detail || "").slice(0, 180),
      completed_stages: Array.isArray(payload.completed_stages) ? payload.completed_stages : [],
      remaining_stages: Array.isArray(payload.remaining_stages) ? payload.remaining_stages : [],
      elapsed_sec: Math.max(0, Math.round(Number(payload.elapsed_sec || 0))),
      notify_lang: String(payload.notify_lang || "hi"),
      updated_at: new Date().toISOString()
    };
    await kvPutJson(env, `pipeline_progress:${runId}`, rec, 7200);
    await d1Run(env, "INSERT OR REPLACE INTO kv_meta (k, v, updated_at) VALUES (?, ?, ?)", [`progress:${runId}`, JSON.stringify(rec), rec.updated_at]);
    await invalidateStudioCaches(env);
    return { ok: true, run_id: runId, percent: rec.percent };
  }

  // Protected portal actions below
  const sess = await requireWebSession(env, payload);
  if (!sess) return { ok: false, auth_required: true, error: "Session expired. Please sign in again." };

  if (action === "system_stats") {
    const [evCnt, aiCnt, anCnt, vidCnt, recentAi, recentHist] = await Promise.all([
      d1All(env, "SELECT COUNT(*) AS c FROM activity_events"),
      d1All(env, "SELECT COUNT(*) AS c FROM ai_usage_logs"),
      d1All(env, "SELECT COUNT(*) AS c FROM analytics_history"),
      d1All(env, "SELECT COUNT(*) AS c FROM videos_cache"),
      d1All(env, "SELECT provider, model, slot, latency_ms, ok, created_at FROM ai_usage_logs ORDER BY created_at DESC LIMIT 8"),
      d1All(env, "SELECT day_ist, subscribers, views_28d, watch_min_28d FROM analytics_history ORDER BY day_ist DESC LIMIT 7")
    ]);
    return {
      ok: true,
      config_status: getConfigStatusMap(env),
      ai_gateway_id: String(env.AI_GATEWAY_ID || "steps-of-tomorrow-gw"),
      cron_schedule: "*/5 * * * *",
      d1_counts: {
        activity_events: Number((evCnt[0] && evCnt[0].c) || 0),
        ai_usage_logs: Number((aiCnt[0] && aiCnt[0].c) || 0),
        analytics_history: Number((anCnt[0] && anCnt[0].c) || 0),
        videos_cache: Number((vidCnt[0] && vidCnt[0].c) || 0)
      },
      recent_ai_logs: recentAi,
      analytics_history: recentHist
    };
  }

  if (action === "dashboard_snapshot") {
    const bypass = Boolean(payload.bypass_cooldown || payload.force);
    if (!bypass) {
      const cached = await kvGetJson(env, "cache:dash_snap_v3", null);
      if (cached && cached.ok) {
        cached.portal_prefs = await loadPortalPrefs(env, sess.email);
        cached.config_status = getConfigStatusMap(env);
        const delMap = await getDeletedTestSet(env);
        if (Array.isArray(cached.notifications)) cached.notifications = cached.notifications.filter((n) => !isNotificationDeleted(n, delMap));
        return cached;
      }
    }
    const core = await fetchRecentVideosCore(env, 45, bypass);
    const sched = buildScheduleFromCore(core);
    const [analytics, workflow, feed, webhookInfo, prefs, activeSlot] = await Promise.all([
      toolYouTubeAnalytics(env, { days: 28, dimensions: "bundle" }, bypass),
      getWorkflowRunsAndState(env, 15, bypass),
      fetchNotificationFeed(env, 30),
      getTelegramWebhookInfo(env).catch(() => null),
      loadPortalPrefs(env, sess.email),
      kvGetJson(env, "ai_active_slot", { slot: "MAIN" })
    ]);
    const mappedVideos = mapRecentVideos(core, 40);
    const out = {
      ok: true,
      backend: "cloudflare_workers",
      email: sess.email,
      synced_at_ist: formatIstDisplay(new Date()),
      channel: sched.channel,
      schedule_decision: sched.schedule_decision,
      analytics,
      videos: mappedVideos,
      workflow,
      notifications: feed,
      webhook_info: webhookInfo,
      active_ai_slot: (activeSlot && activeSlot.slot) || "MAIN",
      config_status: getConfigStatusMap(env),
      portal_prefs: prefs
    };
    await syncTelemetryToD1(env, sched, analytics, mappedVideos);
    const runs = (workflow && workflow.workflow_runs) || [];
    const hasActive = runs.some((r) => ["in_progress", "queued", "pending", "waiting", "requested"].includes(r.status));
    await kvPutJson(env, "cache:dash_snap_v3", out, hasActive ? 25 : 90);
    return out;
  }

  if (action === "video_details") return toolVideoCommentsAndDetails(env, { video_id: payload.video_id });

  if (action === "analytics_breakdown") {
    const bdDays = Math.min(Math.max(Number(payload.days || 28), 7), 365);
    const cacheKey = `cache:an_bd:${bdDays}`;
    const hit = await kvGetJson(env, cacheKey, null);
    if (hit && hit.ok) return hit;
    const [bundle, traffic, subSplit] = await Promise.all([
      toolYouTubeAnalytics(env, { days: bdDays, dimensions: "bundle" }),
      toolYouTubeAnalytics(env, { days: bdDays, dimensions: "insightTrafficSourceType", max_results: 10 }),
      toolYouTubeAnalytics(env, { days: bdDays, dimensions: "subscribedStatus", max_results: 5 })
    ]);
    const out = {
      ok: true,
      period_days: bdDays,
      analytics: bundle,
      traffic_sources: traffic.available ? traffic.rows : [],
      audience_split: subSplit.available ? subSplit.rows : []
    };
    await kvPutJson(env, cacheKey, out, 900);
    return out;
  }

  if (action === "webhook_health") {
    const token = String(env.TELEGRAM_BOT_TOKEN || "").trim();
    if (!token) return { ok: false, error: "TELEGRAM_BOT_TOKEN missing." };
    if (payload.repair) {
      const hookUrl = `${originUrl}/telegram`;
      const tgSecret = String(env.TELEGRAM_WEBHOOK_SECRET || "").trim();
      const setR = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: hookUrl,
          drop_pending_updates: Boolean(payload.drop_pending),
          ...(tgSecret ? { secret_token: tgSecret } : {})
        })
      });
      const setJ = await setR.json();
      await kvDelete(env, "cache:tg_webhook_v1");
      await appendWebActivityLog(env, "Telegram Webhook Connected to Cloudflare", `Webhook synced to ${hookUrl}`, "webhook_repair");
      return { ok: Boolean(setJ.ok), repair_result: setJ, info: await getTelegramWebhookInfo(env) };
    }
    const info = await getTelegramWebhookInfo(env);
    return { ok: Boolean(info.ok), info, error: info.error || "" };
  }

  if (action === "save_portal_prefs") {
    const saved = await savePortalPrefs(env, sess.email, payload.prefs || {});
    await invalidateStudioCaches(env);
    return { ok: true, portal_prefs: saved };
  }

  if (action === "delete_test_video") return toolDeleteTestVideo(env, payload || {});

  if (action === "chat_ask") {
    const msgTxt = String(payload.message || "").trim();
    if (!msgTxt) return { ok: false, error: "Please enter a question or command." };
    const res = await askAiResearchAgent(env, msgTxt, `web_${sess.email}`);
    const out = { ok: true, answer: res.answer, reply: res.answer, model: res.model, key_slot: res.keySlot, tools_used: res.toolsUsed };
    if (res.toolsUsed.some((t) => ["trigger_video_workflow", "update_youtube_video_schedule", "delete_test_video"].includes(t))) {
      await invalidateStudioCaches(env);
      await appendWebActivityLog(env, "AI Web Command Executed", `${msgTxt}\n\n${res.answer.slice(0, 300)}`, "web_ai_command");
      if (res.toolsUsed.includes("delete_test_video")) {
        out.deleted_test_keys = (await kvGetJson(env, "deleted_test_keys", [])).slice(0, 80);
      }
    }
    return out;
  }

  if (action === "chat_reset") {
    await kvDelete(env, `prev_int:web_${sess.email}`);
    return { ok: true };
  }

  if (action === "transcribe_voice") {
    const b64 = String(payload.audio_base64 || "").replace(/^data:[^;]+;base64,/, "").trim();
    const mimeType = String(payload.mime_type || "audio/mp4").trim();
    if (!b64) return { ok: false, error: "Recorded audio missing." };
    if (b64.length > 8000000) return { ok: false, error: "Voice clip too long (max ~6 MB)." };
    let rawBytes = null;
    if (b64.length <= 600000) {
      try {
        const binStr = atob(b64);
        rawBytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) rawBytes[i] = binStr.charCodeAt(i);
      } catch { rawBytes = null; }
    }
    return transcribeAudioBase64(env, b64, mimeType, rawBytes, `app_voice_${sess.email}`);
  }

  if (action === "control_trigger") {
    const res = await toolTriggerVideoWorkflow(env, payload.params || {});
    if (res.ok) {
      await invalidateStudioCaches(env);
      await appendWebActivityLog(env, "Workflow Dispatched via Cloudflare", `Mode: ${JSON.stringify(res.inputs)}`, "web_control_trigger");
    }
    return res;
  }

  if (action === "control_update_video") {
    const res = await toolUpdateVideoSchedule(env, payload.params || {});
    if (res.ok) {
      await invalidateStudioCaches(env);
      await appendWebActivityLog(env, "YouTube Video Schedule Updated", `${res.title} -> ${res.privacy_status}`, "web_update_video");
    }
    return res;
  }

  if (action === "control_cancel_run") {
    const res = await toolCancelWorkflowRun(env, payload.params || {});
    if (res.ok) await invalidateStudioCaches(env);
    return res;
  }

  if (action === "get_test_video" || action === "get_test_thumb") {
    let fId = String(payload.file_id || "").trim();
    let dUrl = String(payload.preview_video_url || "").trim();
    const isThumb = action === "get_test_thumb";
    if (!dUrl && !fId && payload.feed_id) {
      const feed = await fetchNotificationFeed(env, 30);
      const hit = feed.find((x) => x.id === payload.feed_id);
      if (hit) {
        const md = hit.metadata || {};
        dUrl = isThumb ? String(hit.preview_thumb_url || md.preview_thumb_url || "") : String(hit.preview_video_url || md.preview_video_url || "");
        fId = isThumb ? String(hit.tg_thumb_file_id || md.tg_thumb_file_id || "") : String(hit.tg_file_id || md.tg_file_id || "");
      }
    }
    let dlUrl = dUrl;
    if (!dlUrl && fId) {
      const token = String(env.TELEGRAM_BOT_TOKEN || "").trim();
      const gf = await (await fetch(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fId)}`)).json();
      if (!gf.ok || !gf.result || !gf.result.file_path) return { ok: false, error: "File not available on Telegram." };
      dlUrl = `https://api.telegram.org/file/bot${token}/${gf.result.file_path}`;
    }
    if (!dlUrl) return { ok: false, error: "Preview URL / file ID missing." };
    const off = Math.max(0, Number(payload.offset || 0));
    const cSz = Math.min(Math.max(Number(payload.chunk_size || (isThumb ? 2 * 1024 * 1024 : 3.5 * 1024 * 1024)), 256 * 1024), 4 * 1024 * 1024);
    const r = await fetch(dlUrl, { headers: { Range: `bytes=${off}-${off + cSz - 1}` } });
    if (!r.ok && r.status !== 206) return { ok: false, error: `Media HTTP ${r.status}` };
    const bytes = new Uint8Array(await r.arrayBuffer());
    const cr = r.headers.get("Content-Range") || "";
    const mTot = cr.match(/\/(\d+)$/);
    const totalBytes = mTot ? Number(mTot[1]) : bytes.length;
    const isEof = r.status === 200 || (off + bytes.length >= totalBytes);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return {
      ok: true,
      mime_type: r.headers.get("Content-Type") || (isThumb ? "image/jpeg" : "video/mp4"),
      base64: btoa(bin),
      offset: off,
      next_offset: off + bytes.length,
      total_bytes: totalBytes,
      is_eof: isEof
    };
  }

  return { ok: false, error: `Unsupported action: ${action}` };
}

function buildProgressBarStr(pct) {
  const filled = Math.min(10, Math.max(0, Math.round(Number(pct || 0) / 10)));
  return `[${"#".repeat(filled)}${"-".repeat(10 - filled)}] ${Math.round(Number(pct || 0))}%`;
}

function isActualVideoProductionRun(r) {
  if (!r) return false;
  const wfName = String(r.name || r.display_title || "").toLowerCase();
  const wfPath = String(r.path || "").toLowerCase();
  if (wfPath && !wfPath.includes("auto-video.yml")) return false;
  if (/pages build|sync|snapshot|night|morning|audit|health/.test(wfName)) return false;
  const inp = r.inputs || {};
  if (inp.audit_only === true || inp.audit_only === "true") return false;
  if (inp.night_summary === true || inp.night_summary === "true") return false;
  return true;
}

async function runCronProgressAndSync(controller, env) {
  const token = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatIds = String(env.ALLOWED_CHAT_ID || "").split(",").map((s) => s.trim()).filter(Boolean);
  const wf = await getWorkflowRunsAndState(env, 8, true);
  const runs = Array.isArray(wf.workflow_runs) ? wf.workflow_runs : [];
  const activeRun = runs.find((r) => ["queued", "in_progress", "pending", "waiting", "requested"].includes(r.status) && isActualVideoProductionRun(r));
  const tracker = (await kvGetJson(env, "cron_run_tracker", null)) || {};
  const nowMs = Date.now();
  const ownerEmail = getAllowedOwnerEmails(env)[0] || "";
  const prefs = ownerEmail ? await loadPortalPrefs(env, ownerEmail) : { default_notify_lang: "hi" };

  if (activeRun && token && chatIds.length) {
    const rid = String(activeRun.id);
    const sameRun = String(tracker.run_id || "") === rid;
    const inp = activeRun.inputs || {};
    const langPref = String(inp.notify_lang || prefs.default_notify_lang || "hi").toLowerCase();
    const curStage = String(activeRun.active_step || activeRun.status || "working");
    const stageChanged = !sameRun || String(tracker.last_stage || "") !== curStage;
    const minSinceLastCheck = (nowMs - Number(tracker.last_ai_check_ms || 0)) / 60000;
    const minSinceLastNotify = (nowMs - Number(tracker.last_notified_ms || 0)) / 60000;
    const startedMs = Date.parse(activeRun.run_started_at || activeRun.created_at || "") || nowMs;
    const elapsedMin = Math.max(0, Math.round((nowMs - startedMs) / 60000));

    // Only check real video production runs; Gemma 4 decides whether to send a friendly note.
    if (stageChanged || minSinceLastCheck >= 8 || elapsedMin >= 10) {
      const titleTxt = activeRun.pipeline_title || inp.topic || "";
      const aiDecision = await decideAndWriteAiTelegramMessage(env, {
        eventType: "video_in_progress_check",
        lang: langPref,
        shouldDecide: true,
        facts: {
          video_title: titleTxt || "New video",
          video_type: inp.video_type || "video",
          is_private_test: Boolean(inp.dry_run === true || inp.dry_run === "true"),
          current_activity: curStage,
          completed_parts: (activeRun.completed_stages || []).slice(-4),
          remaining_parts: (activeRun.remaining_stages || []).slice(0, 4),
          minutes_running: elapsedMin,
          minutes_since_last_telegram_message: tracker.last_notified_ms ? Math.round(minSinceLastNotify) : null,
          is_first_check_for_this_video: !sameRun,
          is_possible_stall: elapsedMin >= 12
        }
      });

      const nextState = {
        run_id: rid,
        in_flight: true,
        last_stage: curStage,
        last_ai_check_ms: nowMs,
        last_notified_ms: aiDecision.send ? nowMs : Number(tracker.last_notified_ms || 0)
      };

      if (aiDecision.send && aiDecision.message) {
        await sendTelegramMessage(token, chatIds[0], aiDecision.message);
        await appendWebActivityLog(env, "AI Update Sent", aiDecision.message.slice(0, 220), "ai_update");
      }
      await kvPutJson(env, "cron_run_tracker", nextState, 7200);
      await d1Run(env, "INSERT OR REPLACE INTO kv_meta (k, v, updated_at) VALUES (?, ?, ?)", ["cron_run_tracker", JSON.stringify(nextState), new Date().toISOString()]);
    }
  } else if (!activeRun && tracker && tracker.in_flight && tracker.run_id && token && chatIds.length) {
    const fin = runs.find((r) => String(r.id) === String(tracker.run_id));
    if (fin && fin.status === "completed") {
      const inp = fin.inputs || {};
      const langPref = String(inp.notify_lang || prefs.default_notify_lang || "hi").toLowerCase();
      const ok = fin.conclusion === "success";
      const aiFin = await decideAndWriteAiTelegramMessage(env, {
        eventType: ok ? "video_finished_check" : "video_issue_check",
        lang: langPref,
        shouldDecide: true,
        facts: {
          video_title: fin.pipeline_title || inp.topic || "New video",
          video_type: inp.video_type || "video",
          succeeded: ok,
          outcome: ok ? "finished successfully" : (fin.conclusion || "did not finish"),
          is_private_test: Boolean(inp.dry_run === true || inp.dry_run === "true"),
          note: ok ? "If the video production script already sent the final video link/summary, avoid sending a duplicate message unless there is a problem." : "Inform the creator warmly that an issue stopped the video from completing."
        }
      });
      if (aiFin.send && aiFin.message) {
        await sendTelegramMessage(token, chatIds[0], aiFin.message);
        await appendWebActivityLog(env, ok ? "Video Ready Update Sent" : "Issue Alert Sent", aiFin.message.slice(0, 220), "ai_update_finished");
      }
    }
    await kvPutJson(env, "cron_run_tracker", { run_id: String(tracker.run_id), in_flight: false, last_stage: "", last_ai_check_ms: nowMs, last_notified_ms: Number(tracker.last_notified_ms || 0) }, 7200);
  }

  const utcMin = new Date(controller && controller.scheduledTime ? controller.scheduledTime : nowMs).getUTCMinutes();
  if (!activeRun && (utcMin % 30) < 5) {
    try {
      const core = await fetchRecentVideosCore(env, 45, true);
      const sched = buildScheduleFromCore(core);
      const analytics = await toolYouTubeAnalytics(env, { days: 28, dimensions: "bundle" }, true);
      await syncTelemetryToD1(env, sched, analytics, mapRecentVideos(core, 40));
    } catch (e) {
      logEvent("warn", "cron_telemetry_warn", { error: String(e && e.message ? e.message : e).slice(0, 120) });
    }
  }
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runCronProgressAndSync(controller, env));
  },

  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      if (request.method === "GET") {
        if (url.pathname.startsWith("/media/")) {
          if (!env.MEDIA_BUCKET) return jsonResponse({ ok: false, error: "R2 MEDIA_BUCKET is not enabled in Cloudflare Dashboard yet." }, 503);
          const key = decodeURIComponent(url.pathname.slice(7)).replace(/^\/+/, "");
          if (!key) return jsonResponse({ ok: false, error: "Media key missing" }, 400);
          const obj = await env.MEDIA_BUCKET.get(key);
          if (!obj) return jsonResponse({ ok: false, error: "Object not found" }, 404);
          const hdrs = new Headers(CORS_HEADERS);
          obj.writeHttpMetadata(hdrs);
          hdrs.set("etag", obj.httpEtag);
          hdrs.set("Accept-Ranges", "bytes");
          return new Response(obj.body, { headers: hdrs });
        }
        return jsonResponse({
          ok: true,
          service: "Steps of Tomorrow Cloudflare Studio & Bot API",
          time_ist: formatIst(new Date(), true),
          features: {
            d1: Boolean(env.DB),
            ai: Boolean(env.AI),
            r2: Boolean(env.MEDIA_BUCKET),
            open_llm: GEMMA4_CF_MODEL,
            groq_enabled: false,
            telegram_updates: "ai_decided",
            kv_mode: env.DB ? "d1_primary_memory_cached" : "kv_fallback"
          }
        });
      }
      if (request.method !== "POST") {
        return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
      }

      if (url.pathname === "/media_upload") {
        if (!env.MEDIA_BUCKET) return jsonResponse({ ok: false, error: "Enable R2 in Cloudflare Dashboard before uploading to MEDIA_BUCKET." }, 503);
        const key = decodeURIComponent(url.searchParams.get("key") || "").replace(/^\/+/, "");
        const authOk = await isAuthorizedPipelineCall(request, env, {});
        if (!authOk) return jsonResponse({ ok: false, error: "Unauthorized upload" }, 403);
        if (!key) return jsonResponse({ ok: false, error: "Missing key query param" }, 400);
        const ct = request.headers.get("Content-Type") || "application/octet-stream";
        await env.MEDIA_BUCKET.put(key, request.body, { httpMetadata: { contentType: ct } });
        return jsonResponse({ ok: true, key, url: `${url.origin}/media/${encodeURIComponent(key)}` });
      }

      const rawText = await request.text();
      const body = rawText ? JSON.parse(rawText) : {};

      if (url.pathname === "/telegram" || body.update_id !== undefined) {
        const expectedSecret = String(env.TELEGRAM_WEBHOOK_SECRET || "").trim();
        if (expectedSecret) {
          const gotSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
          if (!(await timingSafeEqualStr(gotSecret, expectedSecret))) {
            return jsonResponse({ ok: false, error: "Unauthorized webhook" }, 403);
          }
        }
        ctx.waitUntil(processTelegramUpdate(env, body));
        return jsonResponse({ ok: true });
      }

      const out = await handlePortalApi(request, env, body);
      return jsonResponse(out, 200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logEvent("error", "unhandled_worker_error", { error: msg });
      return jsonResponse({ ok: false, error: `Worker error: ${msg.slice(0, 220)}` }, 500);
    }
  }
};
