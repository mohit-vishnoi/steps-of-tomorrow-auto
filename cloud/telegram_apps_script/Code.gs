/**
 * Steps of Tomorrow — 24/7 Cloud Backend for:
 *   1. Two-way Telegram AI Bot (@Stepsoftomorrowbot)
 *   2. GitHub Pages Creator Portal (Email + Password + Email OTP Auth, Live Updates Feed, Analytics, AI Chat & Full Workflow Controls)
 *
 * Script Properties (Project Settings -> Script properties):
 *   TELEGRAM_BOT_TOKEN  (BotFather token)
 *   ALLOWED_CHAT_ID     (Comma-separated authorized Telegram chat IDs, e.g. 6603952547)
 *   GEMINI_API_KEY      (Google AI Studio / Gemini API key)
 *   YT_CLIENT_ID        (YouTube OAuth Client ID)
 *   YT_CLIENT_SECRET    (YouTube OAuth Client Secret)
 *   YT_REFRESH_TOKEN    (YouTube OAuth Refresh Token with youtube + yt-analytics.readonly)
 *   GH_PAT              (Fine-grained GitHub PAT with Actions: Read and write on repo)
 *   OWNER_EMAIL         (Optional allowlisted owner email e.g. pwdmohitvishnoi@gmail.com; if blank, locks to first verified user)
 * Optional:
 *   GITHUB_REPO         (Default: mohit-vishnoi/steps-of-tomorrow-auto)
 */

var DEFAULT_GITHUB_REPO = "mohit-vishnoi/steps-of-tomorrow-auto";
var DEFAULT_WEB_APP_URL = "https://script.google.com/macros/s/AKfycbwzEZjWLDEgq_Yu5knX8-CsQPbpY7PCkaR1fCKvsQHkv7Qjgnc-FGgqee80wVeuwys1/exec";
var WORKFLOW_FILENAME = "auto-video.yml";
var GEMINI_TEXT_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-helium",
  "gemini-3.1-flash-lite",
  "gemini-4-hydrogen"
];
var ALLOWED_WORKFLOW_FILES = [
  ".github/workflows/auto-video.yml",
  "automation/config.py",
  "automation/run_pipeline.py",
  "automation/notifier.py",
  "automation/youtube_client.py",
  "automation/youtube_analytics.py",
  "automation/gemini_pipeline.py",
  "automation/media_builder.py",
  "automation/self_heal.py",
  "automation/telegram_assistant.py",
  "GITHUB_AUTOMATION_SETUP.md"
];

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return jsonOut_({
    ok: true,
    service: "Steps of Tomorrow Cloud Assistant & Web Portal API",
    time_ist: Utilities.formatDate(new Date(), "Asia/Kolkata", "yyyy-MM-dd HH:mm:ss 'IST'")
  });
}

function doPost(e) {
  var isTelegram = false;
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut_({ ok: false, error: "Empty request body." });
    }
    var payload = JSON.parse(e.postData.contents);

    // 1. Website API requests (from GitHub Pages frontend)
    if (payload && payload.action) {
      return jsonOut_(handleWebPortalApi_(payload));
    }

    // 2. Telegram Bot Webhook updates
    if (payload && (payload.update_id !== undefined || payload.message || payload.edited_message || payload.callback_query)) {
      isTelegram = true;
      processTelegramUpdate_(payload);
      return jsonOut_({ ok: true });
    }

    recordTgDebug_({
      ts_ist: Utilities.formatDate(new Date(), "Asia/Kolkata", "HH:mm:ss"),
      status: "unsupported_payload",
      keys: payload ? Object.keys(payload).slice(0, 6) : []
    });
    return jsonOut_({ ok: false, error: "Unsupported request payload." });
  } catch (err) {
    var msgErr = String(err && err.stack ? err.stack : err).slice(0, 240);
    console.error("doPost error: " + msgErr);
    if (isTelegram) {
      recordTgDebug_({
        ts_ist: Utilities.formatDate(new Date(), "Asia/Kolkata", "HH:mm:ss"),
        status: "dopost_tg_exception",
        err: msgErr
      });
      return jsonOut_({ ok: true, handled_err: true });
    }
    return jsonOut_({ ok: false, error: String(err) });
  }
}

function registerTelegramWebhook() {
  var result = syncTelegramWebhookInternal_();
  console.log("WEBHOOK_SET: " + result.status + " " + result.body);
  return result;
}

function syncTelegramWebhookInternal_(dropPending) {
  var props = PropertiesService.getScriptProperties();
  var token = (props.getProperty("TELEGRAM_BOT_TOKEN") || "").trim();
  if (!token) return { ok: false, error: "TELEGRAM_BOT_TOKEN missing" };
  var webUrl = (props.getProperty("WEB_APP_URL") || "").trim();
  if (!webUrl || webUrl.slice(-5) !== "/exec") {
    try {
      var svcUrl = ScriptApp.getService().getUrl() || "";
      if (svcUrl.slice(-5) === "/exec") webUrl = svcUrl;
    } catch (e) {}
  }
  if (!webUrl || webUrl.slice(-5) !== "/exec") {
    webUrl = DEFAULT_WEB_APP_URL;
  }

  var body = { url: webUrl, allowed_updates: ["message", "edited_message", "callback_query"] };
  if (dropPending) body.drop_pending_updates = true;
  var resp = UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/setWebhook", {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  return {
    ok: resp.getResponseCode() === 200,
    url_tail: webUrl.slice(-32),
    status: resp.getResponseCode(),
    body: resp.getContentText().slice(0, 260)
  };
}

function clearPendingWebhookQueueAndReset() {
  var res = syncTelegramWebhookInternal_(true);
  console.log("WEBHOOK_RESET_DROP_PENDING: " + JSON.stringify(res));
  return res;
}

function getTelegramWebhookSnapshot_() {
  var cachedWh = cacheGetJson_("tg_webhook_info_v1");
  if (cachedWh && cachedWh.ok) return cachedWh;

  var props = PropertiesService.getScriptProperties();
  var token = (props.getProperty("TELEGRAM_BOT_TOKEN") || "").trim();
  if (!token) return { ok: false, error: "TELEGRAM_BOT_TOKEN missing" };
  var meJson = {};
  var whJson = {};
  var whErr = "";
  try {
    var meResp = UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/getMe", { muteHttpExceptions: true });
    if (meResp.getResponseCode() === 200) {
      meJson = JSON.parse(meResp.getContentText()).result || {};
    }
  } catch (e) {
    if (isUrlFetchQuotaError_(e)) {
      return {
        ok: false,
        quota_urlfetch_exceeded: true,
        error: "Apps Script daily UrlFetch quota resting — webhook health uses cached GitHub telemetry."
      };
    }
  }
  try {
    var whResp = UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/getWebhookInfo", { muteHttpExceptions: true });
    if (whResp.getResponseCode() === 200) {
      whJson = JSON.parse(whResp.getContentText()).result || {};
    } else {
      whErr = "Telegram HTTP " + whResp.getResponseCode();
    }
  } catch (e2) {
    var msg2 = String(e2 && e2.message ? e2.message : e2);
    if (isUrlFetchQuotaError_(msg2)) {
      return {
        ok: false,
        quota_urlfetch_exceeded: true,
        error: "Apps Script daily UrlFetch quota resting — webhook health uses cached GitHub telemetry."
      };
    }
    whErr = msg2;
  }
  if (whErr && !whJson.url) {
    return { ok: false, error: whErr || "Could not query Telegram webhook." };
  }
  var whUrl = String(whJson.url || "");
  var out = {
    ok: true,
    bot_username: meJson.username ? "@" + meJson.username : "@Stepsoftomorrowbot",
    url_tail: whUrl.slice(-36),
    is_exec: whUrl.slice(-5) === "/exec",
    pending_update_count: Number(whJson.pending_update_count || 0),
    last_error_date_ist: whJson.last_error_date ? fmtIst_(new Date(whJson.last_error_date * 1000).toISOString()) : "",
    last_error_message: whJson.last_error_message || ""
  };
  cachePutSafe_("tg_webhook_info_v1", out, 600);
  return out;
}

function debugTelegramWebhook() {
  var props = PropertiesService.getScriptProperties();
  var token = (props.getProperty("TELEGRAM_BOT_TOKEN") || "").trim();
  var allowed = (props.getProperty("ALLOWED_CHAT_ID") || "").trim();
  if (!token) {
    console.log("DEBUG_ERR: TELEGRAM_BOT_TOKEN missing");
    return;
  }
  var meResp = UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/getMe", { muteHttpExceptions: true });
  var whResp = UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/getWebhookInfo", { muteHttpExceptions: true });
  var meJson = {};
  var whJson = {};
  try { meJson = JSON.parse(meResp.getContentText()).result || {}; } catch (e) {}
  try { whJson = JSON.parse(whResp.getContentText()).result || {}; } catch (e) {}
  console.log("BOT_ME: id=" + (meJson.id || "") + " username=@" + (meJson.username || "") + " me_http=" + meResp.getResponseCode());
  console.log("ALLOWED_CHAT_ID: " + allowed);
  console.log("WEBHOOK_INFO: " + JSON.stringify({
    url_tail: String(whJson.url || "").slice(-32),
    pending_update_count: whJson.pending_update_count || 0,
    last_error_date_ist: whJson.last_error_date ? fmtIst_(new Date(whJson.last_error_date * 1000).toISOString()) : "",
    last_error_message: whJson.last_error_message || "",
    max_connections: whJson.max_connections || 0,
    allowed_updates: whJson.allowed_updates || []
  }));
  console.log("TG_LAST_DEBUG: " + (props.getProperty("TG_LAST_DEBUG") || "[]"));
}

function clearTelegramWebhook() {
  var token = (PropertiesService.getScriptProperties().getProperty("TELEGRAM_BOT_TOKEN") || "").trim();
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN missing.");
  var resp = UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/deleteWebhook", {
    method: "post",
    muteHttpExceptions: true
  });
  console.log("WEBHOOK_CLEAR: " + resp.getContentText());
}

function testBotSelfCheck() {
  var ans = askGeminiResearchAgent_("क्या आज मेरे चैनल पर वीडियो बनेगी और पिछले 28 दिनों का प्रदर्शन कैसा है?", "");
  console.log("TEST_OK (" + ans.model + ", tools=" + JSON.stringify(ans.toolsUsed) + "):\n" + ans.answer);
}

/* ============================================================================
 * WEBSITE PORTAL AUTHENTICATION (Email + Password + Email OTP Verification)
 * ========================================================================== */

function bytesToHex_(bytes) {
  return bytes.map(function (b) {
    var v = (b < 0 ? b + 256 : b).toString(16);
    return v.length === 1 ? "0" + v : v;
  }).join("");
}

function randomHex_(chars) {
  var out = "";
  while (out.length < chars) {
    var raw = Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      Utilities.getUuid() + "|" + Math.random() + "|" + Date.now()
    );
    out += bytesToHex_(raw);
  }
  return out.slice(0, chars);
}

function hashPassword_(password, salt) {
  var acc = salt + ":" + String(password || "");
  for (var i = 0; i < 4000; i++) {
    acc = bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, acc + ":" + i, Utilities.Charset.UTF_8));
  }
  return acc;
}

function safeEqual_(a, b) {
  var sa = String(a || "");
  var sb = String(b || "");
  if (sa.length !== sb.length) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function normalizeEmail_(raw) {
  return String(raw || "").trim().toLowerCase();
}

function isValidEmail_(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function getAllowedOwnerEmails_() {
  var raw = (PropertiesService.getScriptProperties().getProperty("OWNER_EMAIL") || "").trim();
  if (!raw) return [];
  return raw.split(",").map(normalizeEmail_).filter(Boolean);
}

function getStoredWebUser_() {
  var raw = PropertiesService.getScriptProperties().getProperty("WEB_PORTAL_USER");
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

function saveWebUser_(userObj) {
  PropertiesService.getScriptProperties().setProperty("WEB_PORTAL_USER", JSON.stringify(userObj));
}

function issueSessionToken_(email) {
  var tok = randomHex_(48);
  var expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
  var props = PropertiesService.getScriptProperties();
  var sessions = {};
  try {
    sessions = JSON.parse(props.getProperty("WEB_PORTAL_SESSIONS") || "{}") || {};
  } catch (e) {
    sessions = {};
  }
  var now = Date.now();
  var pruned = {};
  Object.keys(sessions).forEach(function (k) {
    if (sessions[k] && sessions[k].expires_at > now) pruned[k] = sessions[k];
  });
  pruned[tok] = { email: email, expires_at: expiresAt, created_at: now };
  props.setProperty("WEB_PORTAL_SESSIONS", JSON.stringify(pruned));
  return { token: tok, expires_at: expiresAt };
}

function requireWebSession_(payload) {
  var tok = String((payload && payload.token) || "").trim();
  if (!tok) return null;
  var props = PropertiesService.getScriptProperties();
  try {
    var sessions = JSON.parse(props.getProperty("WEB_PORTAL_SESSIONS") || "{}") || {};
    var rec = sessions[tok];
    if (rec && rec.expires_at > Date.now()) {
      return { token: tok, email: rec.email, expires_at: rec.expires_at };
    }
  } catch (e) {}
  return null;
}

function revokeWebSession_(tok) {
  if (!tok) return;
  var props = PropertiesService.getScriptProperties();
  try {
    var sessions = JSON.parse(props.getProperty("WEB_PORTAL_SESSIONS") || "{}") || {};
    delete sessions[tok];
    props.setProperty("WEB_PORTAL_SESSIONS", JSON.stringify(sessions));
  } catch (e) {}
}

function sendVerificationEmailOtp_(email, purpose) {
  var code = String(Math.floor(100000 + Math.random() * 900000));
  var cache = CacheService.getScriptCache();
  var key = "otp_" + purpose + "_" + email;
  cache.put(key, JSON.stringify({ code: code, attempts: 0 }), 900); // 15 min

  var subject = purpose === "reset"
    ? "Steps of Tomorrow Portal — Password Reset Code (OTP)"
    : purpose === "setup"
    ? "Steps of Tomorrow Portal — Cloud Secret Sync Code (OTP)"
    : "Steps of Tomorrow Portal — Email Verification Code (OTP)";
  var actionTxt = purpose === "reset"
    ? "reset your password"
    : purpose === "setup"
    ? "sync your YouTube & Gemini credentials to Google Apps Script"
    : "verify your email and finish signing up";
  var body =
    "Hello,\n\n" +
    "Your 6-digit verification code (OTP) to " + actionTxt + " on the Steps of Tomorrow Creator Portal:\n\n" +
    "    " + code + "\n\n" +
    "This code is valid for 15 minutes. If you did not request this, you can safely ignore this email.\n\n" +
    "— Steps of Tomorrow Automation";

  MailApp.sendEmail({
    to: email,
    subject: subject,
    body: body
  });
}

function verifyEmailOtp_(email, purpose, otpInput) {
  var cache = CacheService.getScriptCache();
  var key = "otp_" + purpose + "_" + email;
  var raw = cache.get(key);
  if (!raw) {
    return { ok: false, error: "Verification code expired. Please request a new OTP code." };
  }
  var data = JSON.parse(raw);
  if (data.attempts >= 5) {
    cache.remove(key);
    return { ok: false, error: "Too many incorrect attempts. Please request a new OTP code." };
  }
  if (!safeEqual_(String(otpInput || "").trim(), data.code)) {
    data.attempts += 1;
    cache.put(key, JSON.stringify(data), 900);
    return { ok: false, error: "Incorrect OTP code. Please check and try again." };
  }
  cache.remove(key);
  return { ok: true };
}

function checkRateLimit_(bucketKey) {
  var cache = CacheService.getScriptCache();
  var count = Number(cache.get(bucketKey) || "0");
  return count < 6;
}

function recordFailureRateLimit_(bucketKey) {
  var cache = CacheService.getScriptCache();
  var count = Number(cache.get(bucketKey) || "0") + 1;
  cache.put(bucketKey, String(count), 900);
}

function utf8ByteLen_(s) {
  try {
    return Utilities.newBlob(String(s || "")).getBytes().length;
  } catch (e) {
    return String(s || "").length * 3;
  }
}

function splitUtf8Safe_(raw, maxBytes, maxChunks) {
  var out = [];
  var idx = 0;
  var total = raw.length;
  var stepGuess = Math.floor(maxBytes * 0.65);
  while (idx < total && out.length < maxChunks) {
    var end = Math.min(total, idx + Math.max(500, stepGuess));
    var chunk = raw.slice(idx, end);
    while (utf8ByteLen_(chunk) > maxBytes && end > idx + 100) {
      end = idx + Math.floor((end - idx) * 0.8);
      chunk = raw.slice(idx, end);
    }
    while (end < total) {
      var nextEnd = Math.min(total, end + 250);
      var cand = raw.slice(idx, nextEnd);
      if (utf8ByteLen_(cand) <= maxBytes) {
        chunk = cand;
        end = nextEnd;
      } else {
        break;
      }
    }
    out.push(chunk);
    idx = end;
  }
  return idx >= total ? out : [];
}

function appendWebActivityLog_(title, message, eventName) {
  try {
    var props = PropertiesService.getScriptProperties();
    var raw = props.getProperty("WEB_ACTIVITY_LOG");
    var list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) list = [];
    list.unshift({
      id: "web_" + Date.now(),
      timestamp_ist: Utilities.formatDate(new Date(), "Asia/Kolkata", "yyyy-MM-dd'T'HH:mm:ss+05:30"),
      event: eventName || "portal_action",
      title: String(title || "पोर्टल गतिविधि").slice(0, 100),
      message: String(message || "").slice(0, 220),
      source: "web_portal"
    });
    list = list.slice(0, 18);
    while (list.length > 1 && utf8ByteLen_(JSON.stringify(list)) > 6800) {
      list.pop();
    }
    props.setProperty("WEB_ACTIVITY_LOG", JSON.stringify(list));
  } catch (e) {}
}

var __MEM_CORE_VIDEOS_ = null;

function isUrlFetchQuotaError_(err) {
  var s = String(err && err.message ? err.message : err).toLowerCase();
  return s.indexOf("urlfetch") !== -1 || s.indexOf("too many times for one day") !== -1;
}

function cachePutSafe_(key, obj, ttlSec) {
  try {
    var raw = JSON.stringify(obj);
    if (raw && raw.length < 92000) {
      CacheService.getScriptCache().put(key, raw, ttlSec);
      return true;
    }
  } catch (e) {}
  return false;
}

function cacheGetJson_(key) {
  try {
    var raw = CacheService.getScriptCache().get(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function invalidateStudioCaches_() {
  __MEM_CORE_VIDEOS_ = null;
  try {
    CacheService.getScriptCache().removeAll([
      "dash_snap_v3",
      "dash_snap_v2",
      "dash_snap_burst_ts",
      "last_good_snap_full_v2",
      "last_good_snap_full",
      "core_videos_45_v2",
      "wf_runs_state_15",
      "wf_runs_state_10",
      "gh_notify_feed_v2",
      "gh_notify_feed_v1",
      "yt_an_bundle_28"
    ]);
  } catch (e) {}
}

function saveSnapshotFallback_(snap) {
  try {
    var slimNotifs = (snap.notifications || []).slice(0, 24).map(function (n, idx) {
      var c = Object.assign({}, n);
      if (idx >= 5) {
        delete c.thumb_data_url;
        if (c.metadata) {
          c.metadata = Object.assign({}, c.metadata);
          delete c.metadata.thumb_data_url;
          if (idx >= 12) delete c.metadata.description;
        }
      }
      return c;
    });
    var fullSlim = Object.assign({}, snap, { notifications: slimNotifs });
    cachePutSafe_("last_good_snap_full_v2", fullSlim, 21600);

    var props = PropertiesService.getScriptProperties();
    ["LAST_GOOD_SNAP_N", "LAST_GOOD_MINI_SNAP", "LAST_GOOD_SNAP_P0", "LAST_GOOD_SNAP_P1", "LAST_GOOD_SNAP_P2", "LAST_GOOD_SNAP_P3"].forEach(function (oldK) {
      try { props.deleteProperty(oldK); } catch (e) {}
    });
    var fullRaw = JSON.stringify(fullSlim);
    var chunks = splitUtf8Safe_(fullRaw, 7000, 4);
    if (chunks.length >= 1) {
      props.setProperty("LAST_GOOD_SNAP_N_V2", String(chunks.length));
      for (var pi = 0; pi < 4; pi++) {
        if (pi < chunks.length) props.setProperty("LAST_GOOD_SNAP_P_V2_" + pi, chunks[pi]);
        else props.deleteProperty("LAST_GOOD_SNAP_P_V2_" + pi);
      }
    }

    var mini = {
      ok: true,
      cached_fallback: true,
      quota_warning: true,
      synced_at_ist: snap.synced_at_ist || "",
      channel: snap.channel || {},
      schedule_decision: snap.schedule_decision || {},
      analytics: {
        available: Boolean(snap.analytics && snap.analytics.available),
        period_days: (snap.analytics && snap.analytics.period_days) || 28,
        summary_28d: (snap.analytics && snap.analytics.summary_28d) || {},
        summary_7d: (snap.analytics && snap.analytics.summary_7d) || {},
        daily_trend: [],
        top_videos: []
      },
      videos: (snap.videos || []).slice(0, 14),
      workflow: {
        ok: true,
        daily_notify_state: (snap.workflow && snap.workflow.daily_notify_state) || {},
        workflow_runs: ((snap.workflow && (snap.workflow.workflow_runs || snap.workflow.recent_runs)) || []).slice(0, 8)
      },
      notifications: slimNotifs.slice(0, 12).map(function (n, nIdx) {
        var m = Object.assign({}, n);
        if (nIdx >= 1 || !m.preview_thumb_url) {
          if (nIdx >= 2) delete m.thumb_data_url;
        }
        if (m.metadata) {
          m.metadata = Object.assign({}, m.metadata);
          if (nIdx >= 2) delete m.metadata.thumb_data_url;
          if (nIdx >= 4) delete m.metadata.description;
        }
        return m;
      }),
      config_status: snap.config_status || {},
      portal_prefs: snap.portal_prefs || {}
    };
    var miniRaw = JSON.stringify(mini);
    if (utf8ByteLen_(miniRaw) <= 7200) {
      props.setProperty("LAST_GOOD_MINI_SNAP_V2", miniRaw);
    }
  } catch (e) {}
}

function isNotificationDeleted_(it, deletedMap) {
  if (!it) return true;
  var del = deletedMap || getDeletedTestVideoSet_();
  var md = it.metadata || {};
  if (it.id && del[String(it.id)]) return true;
  if (md.tg_file_id && del[String(md.tg_file_id)]) return true;
  if (it.tg_file_id && del[String(it.tg_file_id)]) return true;
  if (md.preview_video_url && del[String(md.preview_video_url)]) return true;
  if (it.preview_video_url && del[String(it.preview_video_url)]) return true;
  if (md.gh_run_id && del["run:" + String(md.gh_run_id)] && it.event !== "episode_scheduled" && it.event !== "episode_published") return true;
  if (md.slug && del["slug:" + String(md.slug)] && (it.event === "test_video_ready" || it.event === "episode_dry_run" || (it.event === "episode_started" && md.dry_run))) return true;
  return false;
}

function scrubDeletedFromSnapshots_(deletedMap) {
  var del = deletedMap || getDeletedTestVideoSet_();
  var filterSnap = function (snapObj) {
    if (!snapObj || !Array.isArray(snapObj.notifications)) return snapObj;
    snapObj.notifications = snapObj.notifications.filter(function (it) { return !isNotificationDeleted_(it, del); });
    return snapObj;
  };
  try {
    var props = PropertiesService.getScriptProperties();
    ["LAST_GOOD_SNAP_N", "LAST_GOOD_MINI_SNAP", "LAST_GOOD_SNAP_P0", "LAST_GOOD_SNAP_P1", "LAST_GOOD_SNAP_P2", "LAST_GOOD_SNAP_P3"].forEach(function (oldK) {
      try { props.deleteProperty(oldK); } catch (e) {}
    });
    var rawLog = props.getProperty("WEB_ACTIVITY_LOG");
    if (rawLog) {
      var arrLog = JSON.parse(rawLog);
      if (Array.isArray(arrLog)) {
        var cleanLog = arrLog.filter(function (it) { return !isNotificationDeleted_(it, del); }).slice(0, 18);
        while (cleanLog.length > 1 && utf8ByteLen_(JSON.stringify(cleanLog)) > 6800) cleanLog.pop();
        props.setProperty("WEB_ACTIVITY_LOG", JSON.stringify(cleanLog));
      }
    }
    var nParts = Number(props.getProperty("LAST_GOOD_SNAP_N_V2") || "0");
    if (nParts >= 1 && nParts <= 4) {
      var joined = "";
      for (var pi = 0; pi < nParts; pi++) joined += (props.getProperty("LAST_GOOD_SNAP_P_V2_" + pi) || "");
      if (joined) {
        var parsedFull = filterSnap(JSON.parse(joined));
        var newRaw = JSON.stringify(parsedFull);
        var nextChunks = splitUtf8Safe_(newRaw, 7000, 4);
        if (nextChunks.length >= 1) {
          props.setProperty("LAST_GOOD_SNAP_N_V2", String(nextChunks.length));
          for (var p2 = 0; p2 < 4; p2++) {
            if (p2 < nextChunks.length) props.setProperty("LAST_GOOD_SNAP_P_V2_" + p2, nextChunks[p2]);
            else props.deleteProperty("LAST_GOOD_SNAP_P_V2_" + p2);
          }
        }
      }
    }
    var miniRaw = props.getProperty("LAST_GOOD_MINI_SNAP_V2");
    if (miniRaw) {
      var miniObj = filterSnap(JSON.parse(miniRaw));
      var outMini = JSON.stringify(miniObj);
      if (utf8ByteLen_(outMini) <= 7200) props.setProperty("LAST_GOOD_MINI_SNAP_V2", outMini);
    }
  } catch (e) {}
}

function loadSnapshotFallback_(email) {
  var del = getDeletedTestVideoSet_();
  var cleanHit = function (obj) {
    if (obj && Array.isArray(obj.notifications)) {
      obj.notifications = obj.notifications.filter(function (it) { return !isNotificationDeleted_(it, del); });
    }
    return obj;
  };
  var hit = cacheGetJson_("last_good_snap_full_v2");
  if (hit && hit.ok) {
    cleanHit(hit);
    hit.cached_fallback = true;
    hit.quota_warning = true;
    hit.portal_prefs = loadPortalPrefs_(email);
    return hit;
  }
  try {
    var props = PropertiesService.getScriptProperties();
    var nParts = Number(props.getProperty("LAST_GOOD_SNAP_N_V2") || "0");
    if (nParts >= 1 && nParts <= 4) {
      var joined = "";
      for (var pi = 0; pi < nParts; pi++) joined += (props.getProperty("LAST_GOOD_SNAP_P_V2_" + pi) || "");
      if (joined) {
        var fullParsed = JSON.parse(joined);
        if (fullParsed && fullParsed.ok) {
          cleanHit(fullParsed);
          fullParsed.cached_fallback = true;
          fullParsed.quota_warning = true;
          fullParsed.portal_prefs = loadPortalPrefs_(email);
          fullParsed.config_status = getConfigStatusMap_();
          return fullParsed;
        }
      }
    }
    var raw = props.getProperty("LAST_GOOD_MINI_SNAP_V2");
    if (raw) {
      var parsed = JSON.parse(raw);
      cleanHit(parsed);
      parsed.cached_fallback = true;
      parsed.quota_warning = true;
      parsed.portal_prefs = loadPortalPrefs_(email);
      parsed.config_status = getConfigStatusMap_();
      return parsed;
    }
  } catch (e) {}
  return null;
}

function buildCachedQuotaFallbackAnswer_(question, email) {
  var snap = cacheGetJson_("dash_snap_v3") || loadSnapshotFallback_(email || "");
  var q = String(question || "");
  var hasDevanagari = /[\u0900-\u097F]/.test(q);
  if (!snap) {
    return hasDevanagari
      ? "Google Apps Script का दैनिक UrlFetch कोटा अभी पूरा हो गया है (यह दोपहर ~1:30 IST पर रीसेट होता है)। कृपया सेटिंग्स में अपना बैकअप Gemini API Key जोड़ें ताकि AI असिस्टेंट बिना रुके चलता रहे।"
      : "Google Apps Script's daily UrlFetchApp quota is currently exhausted (resets around 1:30 PM IST). You can add a Backup Gemini API Key in Settings so Studio AI keeps responding directly right away.";
  }
  var ch = snap.channel || {};
  var sd = snap.schedule_decision || {};
  var s28 = (snap.analytics && snap.analytics.summary_28d) || {};
  var vids = snap.videos || [];
  var upList = sd.upcoming_scheduled_videos || [];
  var nextUp = upList.length ? (upList[0].title + " (" + upList[0].publish_ist + ")") : (sd.scheduled_until || "None");
  var synced = snap.synced_at_ist || "cached";

  if (hasDevanagari) {
    return (
      "Apps Script का दैनिक UrlFetch कोटा अभी सीमित है (डेटा सिंक समय: " + synced + "), लेकिन मेरे पास आपका सहेजा हुआ चैनल डेटा मौजूद है:\n\n" +
      "• चैनल: " + (ch.title || "Steps of Tomorrow") + " | सब्सक्राइबर्स: " + Number(ch.subscribers || 0) + " | कुल व्यूज़: " + Number(ch.total_views || 0) + "\n" +
      "• आज की वीडियो स्थिति (" + (sd.today_ist || "आज") + "): " + (sd.will_produce_today ? "आज वीडियो उत्पादन आवश्यक है (" + (sd.formats_needed_today || ["short"]).join(", ") + ")" : "आज की शेड्यूल्ड वीडियो पहले से कवर्ड है") + "\n" +
      "• अगली शेड्यूल्ड वीडियो: " + nextUp + " (कतार तक: " + (sd.scheduled_until || "N/A") + ")\n" +
      "• 28-दिन एनालिटिक्स: " + Number(s28.views || 0) + " व्यूज़, " + Math.round(Number(s28.estimatedMinutesWatched || 0)) + " वॉच मिनट\n" +
      "• नवीनतम वीडियो: " + (vids[0] ? vids[0].title : "कोई नहीं") + "\n\n" +
      "टिप: कोटा रीसेट (~1:30 PM IST) तक पूरी लाइव AI चैट के लिए Settings में Backup Gemini API Key सेव करें।"
    );
  }
  return (
    "Apps Script's daily UrlFetchApp quota is currently exhausted (last synced: " + synced + "). Here are your latest cached studio metrics:\n\n" +
    "- Channel: " + (ch.title || "Steps of Tomorrow") + " | Subscribers: " + Number(ch.subscribers || 0) + " | Total Views: " + Number(ch.total_views || 0) + "\n" +
    "- Today's Schedule (" + (sd.today_ist || "Today") + "): " + (sd.will_produce_today ? "Video needed today (" + (sd.formats_needed_today || ["short"]).join(", ") + ")" : "Today's release is already covered on YouTube") + "\n" +
    "- Next Scheduled Release: " + nextUp + " (Queue covered until: " + (sd.scheduled_until || "N/A") + ")\n" +
    "- 28-Day Analytics: " + Number(s28.views || 0) + " views, " + Math.round(Number(s28.estimatedMinutesWatched || 0)) + " min watch time\n" +
    "- Latest Video: " + (vids[0] ? vids[0].title : "N/A") + "\n\n" +
    "Tip: Save a Backup Gemini API Key in Settings to bypass UrlFetchApp limits immediately when quota is low."
  );
}

function handleWebPortalApi_(payload) {
  var action = String(payload.action || "").trim();

  if (action === "auth_signup") {
    var email = normalizeEmail_(payload.email);
    var password = String(payload.password || "");
    if (!isValidEmail_(email)) {
      return { ok: false, error: "Please enter a valid email address." };
    }
    if (password.length < 8) {
      return { ok: false, error: "Password must be at least 8 characters long." };
    }
    var allowlist = getAllowedOwnerEmails_();
    if (allowlist.length > 0 && allowlist.indexOf(email) === -1) {
      return { ok: false, error: "This portal is restricted to the authorized channel owner email." };
    }
    var existing = getStoredWebUser_();
    if (existing && existing.verified && existing.email !== email) {
      return { ok: false, error: "A verified owner account is already registered on this portal." };
    }
    if (existing && existing.verified && existing.email === email) {
      return { ok: false, error: "This email is already registered and verified. Please sign in from the Sign In tab." };
    }

    var salt = randomHex_(24);
    var pwHash = hashPassword_(password, salt);
    saveWebUser_({
      email: email,
      salt: salt,
      pw_hash: pwHash,
      verified: false,
      created_at: new Date().toISOString()
    });
    sendVerificationEmailOtp_(email, "verify");
    return {
      ok: true,
      needs_verification: true,
      email: email,
      message: "A 6-digit verification code (OTP) has been sent to your email."
    };
  }

  if (action === "auth_verify_email") {
    var vEmail = normalizeEmail_(payload.email);
    var otp = String(payload.otp || "").trim();
    var user = getStoredWebUser_();
    if (!user || user.email !== vEmail) {
      return { ok: false, error: "Please sign up with this email address first." };
    }
    var check = verifyEmailOtp_(vEmail, "verify", otp);
    if (!check.ok) return check;
    user.verified = true;
    user.verified_at = new Date().toISOString();
    saveWebUser_(user);
    var sess = issueSessionToken_(vEmail);
    appendWebActivityLog_("Portal Email Verified", vEmail + " verified their account and signed in.", "auth_verified");
    return { ok: true, verified: true, email: vEmail, token: sess.token, expires_at: sess.expires_at };
  }

  if (action === "auth_resend_otp") {
    var rEmail = normalizeEmail_(payload.email);
    var purpose = payload.purpose === "reset" ? "reset" : "verify";
    var userR = getStoredWebUser_();
    if (!userR || userR.email !== rEmail) {
      return { ok: false, error: "Email address not found in portal records." };
    }
    sendVerificationEmailOtp_(rEmail, purpose);
    return { ok: true, message: "A new verification code has been sent to your email." };
  }

  if (action === "auth_login") {
    var lEmail = normalizeEmail_(payload.email);
    var lPass = String(payload.password || "");
    var rlKey = "rl_login_" + lEmail;
    if (!checkRateLimit_(rlKey)) {
      return { ok: false, error: "Too many failed attempts. Try again in 15 minutes or reset your password." };
    }
    var lUser = getStoredWebUser_();
    if (!lUser || lUser.email !== lEmail) {
      recordFailureRateLimit_(rlKey);
      return { ok: false, error: "Incorrect email or password, or sign up first." };
    }
    var calcHash = hashPassword_(lPass, lUser.salt);
    if (!safeEqual_(calcHash, lUser.pw_hash)) {
      recordFailureRateLimit_(rlKey);
      return { ok: false, error: "Incorrect password." };
    }
    if (!lUser.verified) {
      sendVerificationEmailOtp_(lEmail, "verify");
      return {
        ok: true,
        needs_verification: true,
        email: lEmail,
        message: "Your email is not verified yet. A fresh 6-digit OTP has been sent to your email."
      };
    }
    CacheService.getScriptCache().remove(rlKey);
    var lSess = issueSessionToken_(lEmail);
    return { ok: true, email: lEmail, token: lSess.token, expires_at: lSess.expires_at };
  }

  if (action === "auth_forgot_password") {
    var fEmail = normalizeEmail_(payload.email);
    var fUser = getStoredWebUser_();
    if (!fUser || fUser.email !== fEmail) {
      return { ok: false, error: "Registered email address not found." };
    }
    sendVerificationEmailOtp_(fEmail, "reset");
    return { ok: true, email: fEmail, message: "A 6-digit password reset code has been sent to your email." };
  }

  if (action === "auth_reset_password") {
    var rpEmail = normalizeEmail_(payload.email);
    var rpOtp = String(payload.otp || "").trim();
    var newPw = String(payload.new_password || "");
    if (newPw.length < 8) {
      return { ok: false, error: "New password must be at least 8 characters long." };
    }
    var rpUser = getStoredWebUser_();
    if (!rpUser || rpUser.email !== rpEmail) {
      return { ok: false, error: "Registered account not found." };
    }
    var rpCheck = verifyEmailOtp_(rpEmail, "reset", rpOtp);
    if (!rpCheck.ok) return rpCheck;
    var newSalt = randomHex_(24);
    rpUser.salt = newSalt;
    rpUser.pw_hash = hashPassword_(newPw, newSalt);
    rpUser.verified = true;
    saveWebUser_(rpUser);
    var rpSess = issueSessionToken_(rpEmail);
    return { ok: true, email: rpEmail, token: rpSess.token, message: "Password updated successfully." };
  }

  if (action === "auth_logout") {
    revokeWebSession_(String(payload.token || ""));
    return { ok: true };
  }

  if (action === "setup_request_otp") {
    var sEmail = normalizeEmail_(payload.email);
    var allowlistS = getAllowedOwnerEmails_();
    var curUser = getStoredWebUser_();
    if (!isValidEmail_(sEmail)) {
      return { ok: false, error: "Please enter a valid owner email address." };
    }
    if (allowlistS.length > 0 && allowlistS.indexOf(sEmail) === -1) {
      return { ok: false, error: "Only the configured OWNER_EMAIL can authorize portal setup." };
    }
    if (allowlistS.length === 0 && (!curUser || curUser.email !== sEmail)) {
      return { ok: false, error: "Sign up on the web portal or set OWNER_EMAIL first." };
    }
    var rlSetup = "rl_setup_" + sEmail;
    if (!checkRateLimit_(rlSetup)) {
      return { ok: false, error: "Too many setup OTP attempts. Wait 15 minutes and try again." };
    }
    recordFailureRateLimit_(rlSetup);
    sendVerificationEmailOtp_(sEmail, "setup");
    return { ok: true, email: sEmail, message: "A 6-digit setup verification OTP was sent to " + sEmail };
  }

  if (action === "setup_sync_config") {
    var syncSess = requireWebSession_(payload);
    if (!syncSess) {
      var stEmail = normalizeEmail_(payload.email);
      var stAllow = getAllowedOwnerEmails_();
      var stUser = getStoredWebUser_();
      var ownerOk = stAllow.length > 0 ? stAllow.indexOf(stEmail) !== -1 : (stUser && stUser.email === stEmail);
      if (!ownerOk) {
        return { ok: false, error: "Unauthorized owner email." };
      }
      var otpRes = verifyEmailOtp_(stEmail, "setup", payload.otp);
      if (!otpRes.ok) return otpRes;
    }
    var allowedKeys = [
      "GEMINI_API_KEY",
      "GEMINI_API_KEY_BACKUP",
      "LLAMA_API_KEY",
      "LLAMA_BASE_URL",
      "LLAMA_MODEL",
      "YT_CLIENT_ID",
      "YT_CLIENT_SECRET",
      "YT_REFRESH_TOKEN",
      "TELEGRAM_BOT_TOKEN",
      "ALLOWED_CHAT_ID",
      "GH_PAT",
      "GITHUB_REPO"
    ];
    var incoming = payload.secrets || {};
    var propsObj = PropertiesService.getScriptProperties();
    var updatedKeys = [];
    allowedKeys.forEach(function (k) {
      if (incoming[k] !== undefined && String(incoming[k]).trim() !== "") {
        propsObj.setProperty(k, String(incoming[k]).trim());
        updatedKeys.push(k);
      }
    });
    CacheService.getScriptCache().remove("yt_access_tok");
    var whSync = syncTelegramWebhookInternal_();
    appendWebActivityLog_("Portal Credentials Synced", "Updated keys: " + updatedKeys.join(", "), "setup_sync");
    return { ok: true, updated_keys: updatedKeys, webhook: whSync, status: getConfigStatusMap_() };
  }

  // All actions below require an authenticated verified session token
  var sess = requireWebSession_(payload);
  if (!sess) {
    return { ok: false, auth_required: true, error: "Session expired. Please sign in again." };
  }

  if (action === "auth_me") {
    return { ok: true, email: sess.email, expires_at: sess.expires_at };
  }

  if (action === "dashboard_snapshot") {
    var forceSnap = Boolean(payload && payload.force);
    var bypassBurst = Boolean(payload && payload.bypass_cooldown);
    var cachedSnap = cacheGetJson_("dash_snap_v3");
    if (cachedSnap && cachedSnap.ok) {
      var lastTs = Number(CacheService.getScriptCache().get("dash_snap_burst_ts") || "0");
      var ageSec = lastTs ? (Date.now() - lastTs) / 1000 : 9999;
      if (!forceSnap || (!bypassBurst && ageSec < 60)) {
        cachedSnap.config_status = getConfigStatusMap_();
        cachedSnap.portal_prefs = loadPortalPrefs_(sess.email);
        cachedSnap.email = sess.email;
        return cachedSnap;
      }
    }
    try {
      var sched = toolChannelAndSchedule_();
      var analytics = toolYouTubeAnalytics_({ days: 28, dimensions: "bundle" });
      var recent = toolRecentVideos_({ limit: 30 });
      var workflow = toolWorkflowRunsAndState_({ limit: 15 });
      var feed = fetchUnifiedNotificationFeed_();
      var snapOut = {
        ok: true,
        email: sess.email,
        synced_at_ist: Utilities.formatDate(new Date(), "Asia/Kolkata", "dd MMM yyyy, HH:mm:ss 'IST'"),
        channel: sched.channel,
        schedule_decision: sched.schedule_decision,
        analytics: analytics,
        videos: recent.videos || [],
        workflow: workflow,
        notifications: feed,
        config_status: getConfigStatusMap_(),
        portal_prefs: loadPortalPrefs_(sess.email)
      };
      var wfRuns = (workflow && (workflow.workflow_runs || workflow.recent_runs)) || [];
      var hasActiveRun = wfRuns.some(function (r) {
        return ["in_progress", "queued", "pending", "waiting", "requested"].indexOf(String((r && r.status) || "")) !== -1;
      });
      cachePutSafe_("dash_snap_v3", snapOut, hasActiveRun ? 120 : 300);
      try { CacheService.getScriptCache().put("dash_snap_burst_ts", String(Date.now()), 65); } catch (e) {}
      saveSnapshotFallback_(snapOut);
      return snapOut;
    } catch (snapErr) {
      if (isUrlFetchQuotaError_(snapErr)) {
        var fb = loadSnapshotFallback_(sess.email);
        if (fb) {
          fb.quota_error = String(snapErr).slice(0, 180);
          fb.config_status = getConfigStatusMap_();
          fb.portal_prefs = loadPortalPrefs_(sess.email);
          fb.email = sess.email;
          return fb;
        }
        return {
          ok: false,
          quota_urlfetch_exceeded: true,
          email: sess.email,
          config_status: getConfigStatusMap_(),
          portal_prefs: loadPortalPrefs_(sess.email),
          error: "Apps Script daily UrlFetch quota resting; loading live GitHub telemetry snapshot."
        };
      }
      throw snapErr;
    }
  }

  if (action === "video_details") {
    try {
      return toolVideoCommentsAndDetails_({ video_id: payload.video_id });
    } catch (vdErr) {
      var vdMsg = String(vdErr && vdErr.message ? vdErr.message : vdErr);
      return {
        ok: false,
        quota_urlfetch_exceeded: isUrlFetchQuotaError_(vdMsg),
        error: vdMsg.slice(0, 220)
      };
    }
  }

  if (action === "analytics_breakdown") {
    var bdDays = Math.min(Math.max(Number(payload.days || 28), 7), 365);
    var bdKey = "an_bd_" + bdDays;
    var bdHit = cacheGetJson_(bdKey);
    if (bdHit && bdHit.ok) return bdHit;
    try {
      var bundle = toolYouTubeAnalytics_({ days: bdDays, dimensions: "bundle" });
      var traffic = toolYouTubeAnalytics_({ days: bdDays, dimensions: "insightTrafficSourceType", max_results: 10 });
      var subSplit = toolYouTubeAnalytics_({ days: bdDays, dimensions: "subscribedStatus", max_results: 5 });
      var bdOut = {
        ok: true,
        period_days: bdDays,
        analytics: bundle,
        traffic_sources: traffic.available ? (traffic.rows || []) : [],
        audience_split: subSplit.available ? (subSplit.rows || []) : []
      };
      cachePutSafe_(bdKey, bdOut, 1800);
      return bdOut;
    } catch (bdErr) {
      if (isUrlFetchQuotaError_(bdErr)) {
        return { ok: false, quota_urlfetch_exceeded: true, error: "Analytics temporarily limited by daily UrlFetch quota." };
      }
      throw bdErr;
    }
  }

  if (action === "webhook_health") {
    try {
      if (payload.repair) {
        var repRes = syncTelegramWebhookInternal_(Boolean(payload.drop_pending));
        try { CacheService.getScriptCache().remove("tg_webhook_info_v1"); } catch (e) {}
        appendWebActivityLog_("Telegram Webhook Repaired", "Synced webhook to /exec endpoint" + (payload.drop_pending ? " (dropped stale queue)" : ""), "webhook_repair");
        return { ok: Boolean(repRes.ok), repair_result: repRes, info: getTelegramWebhookSnapshot_() };
      }
      var whInfo = getTelegramWebhookSnapshot_();
      if (!whInfo.ok && whInfo.quota_urlfetch_exceeded) {
        return { ok: false, quota_urlfetch_exceeded: true, error: whInfo.error, info: whInfo };
      }
      return { ok: Boolean(whInfo.ok), info: whInfo, error: whInfo.error || "" };
    } catch (whErr) {
      var whErrStr = String(whErr && whErr.message ? whErr.message : whErr);
      return { ok: false, quota_urlfetch_exceeded: isUrlFetchQuotaError_(whErrStr), error: whErrStr.slice(0, 220) };
    }
  }

  if (action === "save_portal_prefs") {
    var savedPrefs = savePortalPrefs_(sess.email, payload.prefs || {});
    invalidateStudioCaches_();
    return { ok: true, portal_prefs: savedPrefs };
  }

  if (action === "save_backup_gemini_key") {
    var bkVal = String(payload.backup_gemini_key || "").trim();
    var bkProps = PropertiesService.getScriptProperties();
    if (payload.clear || !bkVal) {
      bkProps.deleteProperty("GEMINI_API_KEY_BACKUP");
      if ((bkProps.getProperty("GEMINI_ACTIVE_SLOT") || "") === "BACKUP") {
        bkProps.setProperty("GEMINI_ACTIVE_SLOT", "MAIN");
      }
      if ((bkProps.getProperty("AI_ACTIVE_SLOT") || "") === "BACKUP") {
        bkProps.setProperty("AI_ACTIVE_SLOT", "MAIN");
      }
      try { CacheService.getScriptCache().put("gemini_active_slot", "MAIN", 21600); } catch (e) {}
    } else {
      bkProps.setProperty("GEMINI_API_KEY_BACKUP", bkVal);
    }
    invalidateStudioCaches_();
    return { ok: true, config_status: getConfigStatusMap_() };
  }

  if (action === "save_backup_llama_key") {
    var llVal = String(payload.llama_api_key || "").trim();
    var llProps = PropertiesService.getScriptProperties();
    if (payload.clear || !llVal) {
      llProps.deleteProperty("LLAMA_API_KEY");
      if ((llProps.getProperty("AI_ACTIVE_SLOT") || "") === "LLAMA") {
        llProps.setProperty("AI_ACTIVE_SLOT", "MAIN");
      }
    } else {
      llProps.setProperty("LLAMA_API_KEY", llVal);
    }
    invalidateStudioCaches_();
    return { ok: true, config_status: getConfigStatusMap_() };
  }

  if (action === "delete_test_video") {
    var delRes = toolDeleteTestVideo_(payload || {});
    if (delRes && delRes.ok) invalidateStudioCaches_();
    return delRes;
  }

  if (action === "chat_ask") {
    var msgTxt = String(payload.message || "").trim();
    if (!msgTxt) return { ok: false, error: "Please enter a question or command." };
    var props = PropertiesService.getScriptProperties();
    var key = "web_prev_int_" + sess.email;
    var prevId = props.getProperty(key) || "";
    try {
      var res = askGeminiResearchAgent_(msgTxt, prevId);
      if (res.interactionId) {
        props.setProperty(key, res.interactionId);
      }
      var outResp = { ok: true, answer: res.answer, reply: res.answer, model: res.model, tools_used: res.toolsUsed || [] };
      if (res.toolsUsed && (
        res.toolsUsed.indexOf("trigger_video_workflow") !== -1 ||
        res.toolsUsed.indexOf("update_youtube_video_schedule") !== -1 ||
        res.toolsUsed.indexOf("delete_test_video") !== -1
      )) {
        invalidateStudioCaches_();
        appendWebActivityLog_("AI Web Command Executed", msgTxt + "\n\n" + res.answer.slice(0, 350), "web_ai_command");
        if (res.toolsUsed.indexOf("delete_test_video") !== -1) {
          var dkList = [];
          try { dkList = JSON.parse(props.getProperty("DELETED_TEST_KEYS_JSON") || "[]"); } catch (_dke) {}
          outResp.deleted_test_keys = Array.isArray(dkList) ? dkList.slice(0, 80) : [];
        }
      }
      return outResp;
    } catch (chatErr) {
      var errMsg = String(chatErr && chatErr.message ? chatErr.message : chatErr);
      if (isUrlFetchQuotaError_(errMsg)) {
        return {
          ok: false,
          quota_urlfetch_exceeded: true,
          fallback_answer: buildCachedQuotaFallbackAnswer_(msgTxt, sess.email),
          error: "Apps Script daily UrlFetchApp quota reached. Using local/cached fallback."
        };
      }
      return { ok: false, error: "Assistant temporarily unavailable: " + errMsg.slice(0, 240) };
    }
  }

  if (action === "chat_reset") {
    PropertiesService.getScriptProperties().deleteProperty("web_prev_int_" + sess.email);
    return { ok: true };
  }

  if (action === "control_trigger") {
    try {
      var trig = toolTriggerVideoWorkflow_(payload.params || {});
      if (trig.ok) {
        invalidateStudioCaches_();
        appendWebActivityLog_(
          "Workflow Triggered from Web Portal",
          "Mode: " + JSON.stringify(trig.inputs) + "\nRun URL: " + trig.run_url,
          "web_control_trigger"
        );
      }
      return trig;
    } catch (trErr) {
      var trMsg = String(trErr && trErr.message ? trErr.message : trErr);
      return { ok: false, quota_urlfetch_exceeded: isUrlFetchQuotaError_(trMsg), error: trMsg.slice(0, 220) };
    }
  }

  if (action === "control_update_video") {
    try {
      var upd = toolUpdateVideoSchedule_(payload.params || {});
      if (upd.ok) {
        invalidateStudioCaches_();
        appendWebActivityLog_(
          "YouTube Video Schedule Updated",
          upd.title + " -> " + upd.privacy_status + (upd.publish_at ? " (" + upd.publish_at + ")" : " (Public)"),
          "web_update_video"
        );
      }
      return upd;
    } catch (upErr) {
      var upMsg = String(upErr && upErr.message ? upErr.message : upErr);
      return { ok: false, quota_urlfetch_exceeded: isUrlFetchQuotaError_(upMsg), error: upMsg.slice(0, 220) };
    }
  }

  if (action === "control_cancel_run") {
    try {
      var cRes = toolCancelWorkflowRun_(payload.params || {});
      if (cRes && cRes.ok) invalidateStudioCaches_();
      return cRes;
    } catch (cnErr) {
      var cnMsg = String(cnErr && cnErr.message ? cnErr.message : cnErr);
      return { ok: false, quota_urlfetch_exceeded: isUrlFetchQuotaError_(cnMsg), error: cnMsg.slice(0, 220) };
    }
  }

  if (action === "get_test_video") {
    var fileId = String(payload.file_id || "").trim();
    var directUrl = String(payload.preview_video_url || "").trim();
    if ((!directUrl || !fileId) && (payload.feed_id || fileId)) {
      try {
        var fdList = cacheGetJson_("gh_notify_feed_v2") || [];
        var fdHit = fdList.filter(function (x) {
          if (!x) return false;
          var xFid = String(x.tg_file_id || (x.metadata && x.metadata.tg_file_id) || "");
          return (payload.feed_id && String(x.id || "") === String(payload.feed_id || "")) || (fileId && xFid === fileId);
        })[0];
        if (fdHit) {
          if (!fileId) fileId = String(fdHit.tg_file_id || (fdHit.metadata && fdHit.metadata.tg_file_id) || "").trim();
          if (!directUrl) directUrl = String(fdHit.preview_video_url || (fdHit.metadata && fdHit.metadata.preview_video_url) || "").trim();
        }
      } catch (e) {}
    }
    if (directUrl) {
      return { ok: true, direct_url: directUrl, mime_type: "video/mp4" };
    }
    if (!fileId) return { ok: false, error: "Preview URL or file_id is required." };
    var botTok = (PropertiesService.getScriptProperties().getProperty("TELEGRAM_BOT_TOKEN") || "").trim();
    if (!botTok) return { ok: false, error: "TELEGRAM_BOT_TOKEN is not configured." };

    var reqOffset = Math.max(0, Number(payload.offset || 0));
    var reqChunkSize = Math.min(Math.max(Number(payload.chunk_size || 2621440), 262144), 3670016);
    var cache = CacheService.getScriptCache();
    var metaKey = "tg_fmeta_" + fileId.slice(0, 48);
    var filePath = "";
    var reportedSize = 0;
    try {
      var cachedMeta = cache.get(metaKey);
      if (cachedMeta) {
        var parsedMeta = JSON.parse(cachedMeta);
        filePath = parsedMeta.file_path || "";
        reportedSize = Number(parsedMeta.file_size || 0);
      }
    } catch (e) {}

    try {
      if (!filePath) {
        var infoResp = UrlFetchApp.fetch(
          "https://api.telegram.org/bot" + botTok + "/getFile?file_id=" + encodeURIComponent(fileId),
          { muteHttpExceptions: true }
        );
        var infoJson = {};
        try { infoJson = JSON.parse(infoResp.getContentText()); } catch (e) {}
        if (!infoJson.ok || !infoJson.result || !infoJson.result.file_path) {
          var desc = String((infoJson && infoJson.description) || "");
          if (desc.toLowerCase().indexOf("too big") !== -1) {
            return {
              ok: false,
              error: "This preview video exceeds Telegram's 20 MB bot download limit. Delete it and create a fresh test video."
            };
          }
          return { ok: false, error: desc || "Could not locate video file from Telegram storage." };
        }
        filePath = infoJson.result.file_path;
        reportedSize = Number(infoJson.result.file_size || 0);
        try {
          cache.put(metaKey, JSON.stringify({ file_path: filePath, file_size: reportedSize }), 3600);
        } catch (e) {}
      }

      if (reqOffset === 0 && reportedSize > 0 && reportedSize <= 4200000) {
        reqChunkSize = reportedSize;
      }

      var fileUrl = "https://api.telegram.org/file/bot" + botTok + "/" + filePath;
      var rangeEnd = reqOffset + reqChunkSize - 1;
      if (reportedSize > 0 && rangeEnd >= reportedSize) rangeEnd = reportedSize - 1;
      var binResp = UrlFetchApp.fetch(fileUrl, {
        headers: { Range: "bytes=" + reqOffset + "-" + rangeEnd },
        muteHttpExceptions: true
      });
      var code = binResp.getResponseCode();
      if (code !== 200 && code !== 206) {
        return { ok: false, error: "Video stream failed (HTTP " + code + ")" };
      }
      var rawBytes = binResp.getBlob().getBytes();
      var totalBytes = reportedSize;
      var sliceBytes = rawBytes;
      if (code === 200) {
        totalBytes = rawBytes.length;
        if (reqOffset === 0 && totalBytes <= 4200000) {
          sliceBytes = rawBytes;
        } else {
          sliceBytes = rawBytes.slice(reqOffset, Math.min(totalBytes, reqOffset + reqChunkSize));
        }
      } else if (totalBytes <= 0) {
        var crHeader = String((binResp.getHeaders() || {})["Content-Range"] || (binResp.getHeaders() || {})["content-range"] || "");
        var m = crHeader.match(/\/(\d+)/);
        totalBytes = m ? Number(m[1]) : (reqOffset + rawBytes.length);
      }
      var nextOffset = reqOffset + sliceBytes.length;
      var eof = sliceBytes.length === 0 || (totalBytes > 0 ? nextOffset >= totalBytes : sliceBytes.length < reqChunkSize);
      return {
        ok: true,
        mime_type: "video/mp4",
        total_bytes: totalBytes || nextOffset,
        offset: reqOffset,
        chunk_len: sliceBytes.length,
        next_offset: nextOffset,
        eof: eof,
        base64: Utilities.base64Encode(sliceBytes)
      };
    } catch (vidErr) {
      return {
        ok: false,
        quota_urlfetch_exceeded: isUrlFetchQuotaError_(vidErr),
        error: isUrlFetchQuotaError_(vidErr)
          ? "Apps Script daily UrlFetch quota reached for Telegram relay. Sync Studio feed to stream directly via GitHub CDN."
          : ("Stream unavailable: " + String(vidErr).slice(0, 180))
      };
    }
  }

  if (action === "get_test_thumb") {
    var tId = String(payload.thumb_file_id || "").trim();
    var feedThumb = "";
    try {
      var tfList = cacheGetJson_("gh_notify_feed_v2") || [];
      var tfHit = tfList.filter(function (x) {
        return x && ((tId && String(x.tg_thumb_file_id || (x.metadata && x.metadata.tg_thumb_file_id) || "") === tId) || (payload.feed_id && String(x.id || "") === String(payload.feed_id || "")));
      })[0];
      if (tfHit) {
        feedThumb = String(tfHit.preview_thumb_url || tfHit.thumb_data_url || (tfHit.metadata && (tfHit.metadata.preview_thumb_url || tfHit.metadata.thumb_data_url)) || "").trim();
      }
    } catch (e) {}
    if (feedThumb) {
      return { ok: true, data_url: feedThumb };
    }
    if (!tId) return { ok: false, error: "thumb_file_id required." };
    var tCache = CacheService.getScriptCache();
    var tCacheKey = "tg_thumb_" + tId.slice(0, 48);
    try {
      var hitThumb = tCache.get(tCacheKey);
      if (hitThumb) return { ok: true, data_url: hitThumb };
    } catch (e) {}
    var tTok = (PropertiesService.getScriptProperties().getProperty("TELEGRAM_BOT_TOKEN") || "").trim();
    if (!tTok) return { ok: false, error: "TELEGRAM_BOT_TOKEN missing." };
    try {
      var tInfo = JSON.parse(UrlFetchApp.fetch("https://api.telegram.org/bot" + tTok + "/getFile?file_id=" + encodeURIComponent(tId), { muteHttpExceptions: true }).getContentText());
      if (!tInfo.ok || !tInfo.result || !tInfo.result.file_path) return { ok: false, error: "Thumbnail not found." };
      var tBin = UrlFetchApp.fetch("https://api.telegram.org/file/bot" + tTok + "/" + tInfo.result.file_path, { muteHttpExceptions: true });
      if (tBin.getResponseCode() !== 200) return { ok: false, error: "Thumbnail fetch failed." };
      var dataUrl = "data:image/jpeg;base64," + Utilities.base64Encode(tBin.getBlob().getBytes());
      try {
        if (dataUrl.length < 95000) tCache.put(tCacheKey, dataUrl, 21600);
      } catch (e) {}
      return { ok: true, data_url: dataUrl };
    } catch (thumbErr) {
      return { ok: false, error: isUrlFetchQuotaError_(thumbErr) ? "Daily UrlFetch quota exceeded for thumbnail fetch." : String(thumbErr).slice(0, 180) };
    }
  }

  return { ok: false, error: "Unknown portal action: " + action };
}

function getConfigStatusMap_() {
  var props = PropertiesService.getScriptProperties();
  var keys = [
    "GEMINI_API_KEY",
    "GEMINI_API_KEY_BACKUP",
    "LLAMA_API_KEY",
    "YT_CLIENT_ID",
    "YT_CLIENT_SECRET",
    "YT_REFRESH_TOKEN",
    "TELEGRAM_BOT_TOKEN",
    "ALLOWED_CHAT_ID",
    "GH_PAT",
    "GITHUB_REPO"
  ];
  var out = {};
  keys.forEach(function (k) {
    if (k === "GITHUB_REPO") {
      out[k] = Boolean((props.getProperty(k) || DEFAULT_GITHUB_REPO).trim());
    } else {
      out[k] = Boolean((props.getProperty(k) || "").trim());
    }
  });
  return out;
}

function getDeletedTestVideoSet_() {
  var props = PropertiesService.getScriptProperties();
  var out = {};
  try {
    var arr = JSON.parse(props.getProperty("DELETED_TEST_VIDEOS") || "[]") || [];
    if (Array.isArray(arr)) arr.forEach(function (k) { if (k) out[String(k)] = true; });
  } catch (e) {}
  return out;
}

function addDeletedTestVideoKeys_(keys) {
  var props = PropertiesService.getScriptProperties();
  var arr = [];
  try {
    arr = JSON.parse(props.getProperty("DELETED_TEST_VIDEOS") || "[]") || [];
    if (!Array.isArray(arr)) arr = [];
  } catch (e) { arr = []; }
  keys.forEach(function (k) {
    if (k && arr.indexOf(k) === -1) arr.unshift(String(k));
  });
  props.setProperty("DELETED_TEST_VIDEOS", JSON.stringify(arr.slice(0, 120)));
}

function loadPortalPrefs_(email) {
  var key = "PORTAL_PREFS_" + bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(email || ""))).slice(0, 16);
  var defaults = {
    theme: "dark",
    density: "spacious",
    default_video_type: "short",
    default_publish_mode: "test_only",
    default_notify_lang: "en",
    refresh_interval_sec: 90
  };
  try {
    var saved = JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || "{}");
    Object.keys(defaults).forEach(function (k) {
      if (saved[k] !== undefined && saved[k] !== "") defaults[k] = saved[k];
    });
  } catch (e) {}
  return defaults;
}

function savePortalPrefs_(email, incoming) {
  var key = "PORTAL_PREFS_" + bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(email || ""))).slice(0, 16);
  var merged = loadPortalPrefs_(email);
  ["theme", "density", "default_video_type", "default_publish_mode", "default_notify_lang", "refresh_interval_sec"].forEach(function (k) {
    if (incoming && incoming[k] !== undefined) merged[k] = incoming[k];
  });
  PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(merged));
  return merged;
}

function fetchUnifiedNotificationFeed_() {
  var repo = (PropertiesService.getScriptProperties().getProperty("GITHUB_REPO") || DEFAULT_GITHUB_REPO).trim();
  var items = [];
  var ghCached = cacheGetJson_("gh_notify_feed_v2");
  if (Array.isArray(ghCached)) {
    items = items.concat(ghCached);
  } else {
    try {
      var resp = UrlFetchApp.fetch(
        "https://raw.githubusercontent.com/" + repo + "/main/automation/notification_feed.json?t=" + Math.floor(Date.now() / 25000),
        { muteHttpExceptions: true }
      );
      if (resp.getResponseCode() === 200) {
        var ghArr = JSON.parse(resp.getContentText());
        if (Array.isArray(ghArr)) {
          items = items.concat(ghArr);
          cachePutSafe_("gh_notify_feed_v2", ghArr.slice(0, 30), 240);
        }
      }
    } catch (e) {}
  }

  try {
    var rawLocal = PropertiesService.getScriptProperties().getProperty("WEB_ACTIVITY_LOG");
    var localArr = rawLocal ? JSON.parse(rawLocal) : [];
    if (Array.isArray(localArr)) items = items.concat(localArr);
  } catch (e) {}

  var deleted = getDeletedTestVideoSet_();
  items = items.filter(function (it) {
    return !isNotificationDeleted_(it, deleted);
  });

  items.sort(function (a, b) {
    var ta = String((a && (a.timestamp_ist || a.created_at_ist)) || "");
    var tb = String((b && (b.timestamp_ist || b.created_at_ist)) || "");
    return ta > tb ? -1 : ta < tb ? 1 : 0;
  });
  return items.slice(0, 40).map(function (it) {
    var meta = (it && it.metadata) || {};
    var copy = Object.assign({}, it);
    if (!copy.tg_file_id && meta.tg_file_id) copy.tg_file_id = String(meta.tg_file_id);
    if (!copy.preview_video_url && meta.preview_video_url) copy.preview_video_url = String(meta.preview_video_url);
    if (!copy.preview_thumb_url && meta.preview_thumb_url) copy.preview_thumb_url = String(meta.preview_thumb_url);
    if (!copy.gh_video_asset_id && meta.gh_video_asset_id) copy.gh_video_asset_id = String(meta.gh_video_asset_id);
    if (!copy.gh_thumb_asset_id && meta.gh_thumb_asset_id) copy.gh_thumb_asset_id = String(meta.gh_thumb_asset_id);
    if (!copy.tg_thumb_file_id && meta.tg_thumb_file_id) copy.tg_thumb_file_id = String(meta.tg_thumb_file_id);
    if (!copy.thumb_data_url && meta.thumb_data_url) copy.thumb_data_url = String(meta.thumb_data_url);
    if (!copy.tg_message_id && meta.tg_message_id) copy.tg_message_id = String(meta.tg_message_id);
    if (!copy.created_at_ist && copy.timestamp_ist) copy.created_at_ist = copy.timestamp_ist;
    return copy;
  });
}

/* ============================================================================
 * TELEGRAM BOT & SHARED RESEARCH/CONTROL AGENT
 * ========================================================================== */

function recordTgDebug_(entry) {
  try {
    var props = PropertiesService.getScriptProperties();
    var arr = [];
    try {
      arr = JSON.parse(props.getProperty("TG_LAST_DEBUG") || "[]") || [];
      if (!Array.isArray(arr)) arr = [];
    } catch (e) { arr = []; }
    arr.unshift(entry);
    props.setProperty("TG_LAST_DEBUG", JSON.stringify(arr.slice(0, 8)));
  } catch (e) {}
}

function getGeminiKeyPool_() {
  var props = PropertiesService.getScriptProperties();
  var kMain = (props.getProperty("GEMINI_API_KEY") || "").trim();
  var kBak = (props.getProperty("GEMINI_API_KEY_BACKUP") || "").trim();
  var list = [];
  if (kMain) list.push({ slot: "MAIN", key: kMain });
  if (kBak && kBak !== kMain) list.push({ slot: "BACKUP", key: kBak });
  if (list.length <= 1) return list;
  var savedSlot = "";
  try { savedSlot = String(CacheService.getScriptCache().get("gemini_active_slot") || "").trim(); } catch (e) {}
  if (!savedSlot) savedSlot = String(props.getProperty("GEMINI_ACTIVE_SLOT") || "MAIN").trim();
  if (savedSlot === "BACKUP") {
    return [list[1], list[0]];
  }
  return list;
}

function persistGeminiActiveSlot_(slot) {
  var clean = slot === "BACKUP" ? "BACKUP" : "MAIN";
  try { CacheService.getScriptCache().put("gemini_active_slot", clean, 21600); } catch (e) {}
  try { PropertiesService.getScriptProperties().setProperty("GEMINI_ACTIVE_SLOT", clean); } catch (e) {}
}

function getAiTextPool_() {
  var props = PropertiesService.getScriptProperties();
  var list = [];
  var gemPool = getGeminiKeyPool_();
  for (var i = 0; i < gemPool.length; i++) {
    list.push({ slot: gemPool[i].slot, provider: "gemini", key: gemPool[i].key });
  }
  var kLlama = (props.getProperty("LLAMA_API_KEY") || props.getProperty("META_LLAMA_API_KEY") || "").trim();
  if (kLlama) {
    list.push({ slot: "LLAMA", provider: "llama", key: kLlama });
  }
  if (list.length <= 1) return list;
  var savedSlot = "";
  try { savedSlot = String(CacheService.getScriptCache().get("ai_active_slot") || "").trim(); } catch (e) {}
  if (!savedSlot) savedSlot = String(props.getProperty("AI_ACTIVE_SLOT") || "").trim();
  if (savedSlot) {
    for (var sIdx = 0; sIdx < list.length; sIdx++) {
      if (list[sIdx].slot === savedSlot) {
        return list.slice(sIdx).concat(list.slice(0, sIdx));
      }
    }
  }
  return list;
}

function persistAiActiveSlot_(slot) {
  var clean = slot === "LLAMA" ? "LLAMA" : (slot === "BACKUP" ? "BACKUP" : "MAIN");
  try { CacheService.getScriptCache().put("ai_active_slot", clean, 21600); } catch (e) {}
  try { PropertiesService.getScriptProperties().setProperty("AI_ACTIVE_SLOT", clean); } catch (e) {}
  if (clean === "MAIN" || clean === "BACKUP") persistGeminiActiveSlot_(clean);
}

function detectLlamaBackendJs_(apiKey) {
  var props = PropertiesService.getScriptProperties();
  var envBase = (props.getProperty("LLAMA_BASE_URL") || "").trim().replace(/\/chat\/completions\/?$/i, "").replace(/\/+$/, "");
  var envModel = (props.getProperty("LLAMA_MODEL") || "").trim();
  var k = String(apiKey || "").trim();
  var baseUrl = envBase;
  var models = [];
  if (!baseUrl) {
    if (k.indexOf("gsk_") === 0) {
      baseUrl = "https://api.groq.com/openai/v1";
      models = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b", "meta-llama/llama-4-maverick-17b-128e-instruct"];
    } else if (k.indexOf("sk-or-") === 0) {
      baseUrl = "https://openrouter.ai/api/v1";
      models = ["meta-llama/llama-4-maverick:free", "meta-llama/llama-4-scout:free", "meta-llama/llama-4-maverick"];
    } else if (k.indexOf("csk-") === 0) {
      baseUrl = "https://api.cerebras.ai/v1";
      models = ["llama-4-scout-17b-16e-instruct", "llama-4-maverick-17b-128e-instruct"];
    } else if (k.indexOf("github_pat_") === 0 || k.indexOf("ghp_") === 0 || k.indexOf("gho_") === 0) {
      baseUrl = "https://models.github.ai/inference";
      models = ["meta/Llama-4-Maverick-17B-128E-Instruct-FP8", "meta/Llama-4-Scout-17B-16E-Instruct-FP8"];
    } else {
      baseUrl = "https://api.llama.com/compat/v1";
      models = ["Llama-4-Maverick-17B-128E-Instruct-FP8", "Llama-4-Scout-17B-16E-Instruct-FP8"];
    }
  } else {
    models = ["Llama-4-Maverick-17B-128E-Instruct-FP8", "Llama-4-Scout-17B-16E-Instruct-FP8"];
  }
  if (envModel && models.indexOf(envModel) === -1) models.unshift(envModel);
  return { baseUrl: baseUrl, models: models };
}

function geminiToolsToOpenAiJs_(tools) {
  var out = [];
  for (var i = 0; i < (tools || []).length; i++) {
    var t = tools[i];
    if (!t || !t.name) continue;
    out.push({
      type: "function",
      function: {
        name: t.name,
        description: t.description || "",
        parameters: t.parameters || { type: "object", properties: {} }
      }
    });
  }
  return out;
}

function callLlamaChatJs_(apiKey, model, baseUrl, messages, openAiTools) {
  var hdrs = { Authorization: "Bearer " + apiKey };
  if (baseUrl.indexOf("github.ai") !== -1) hdrs.Accept = "application/vnd.github+json";
  var body = { model: model, messages: messages, temperature: 0.35 };
  if (openAiTools && openAiTools.length) {
    body.tools = openAiTools;
    body.tool_choice = "auto";
  }
  var resp = UrlFetchApp.fetch(baseUrl.replace(/\/+$/, "") + "/chat/completions", {
    method: "post",
    headers: hdrs,
    contentType: "application/json",
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  var code = resp.getResponseCode();
  var raw = resp.getContentText();
  if (code < 200 || code >= 300) {
    throw new Error("Llama HTTP " + code + ": " + raw.slice(0, 260));
  }
  var data = JSON.parse(raw);
  var msg = (data.choices && data.choices[0] && data.choices[0].message) || {};
  var rawCalls = msg.tool_calls || [];
  var calls = [];
  for (var i = 0; i < rawCalls.length; i++) {
    var tc = rawCalls[i] || {};
    var fn = tc.function || {};
    var parsedArgs = {};
    try {
      parsedArgs = typeof fn.arguments === "string" ? JSON.parse(fn.arguments || "{}") : (fn.arguments || {});
    } catch (e) {}
    if (fn.name) {
      calls.push({
        id: tc.id || ("call_" + (i + 1)),
        name: fn.name,
        arguments: parsedArgs,
        rawArguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(parsedArgs)
      });
    }
  }
  return { text: String(msg.content || "").trim(), toolCalls: calls };
}

function isGeminiKeyOrQuotaErr_(errText) {
  var low = String(errText || "").toLowerCase();
  return (
    low.indexOf("429") !== -1 ||
    low.indexOf("resource_exhausted") !== -1 ||
    low.indexOf("quota") !== -1 ||
    low.indexOf("rate") !== -1 ||
    low.indexOf("limit") !== -1 ||
    low.indexOf("api_key_invalid") !== -1 ||
    low.indexOf("api key not valid") !== -1 ||
    low.indexOf("permission_denied") !== -1 ||
    low.indexOf("401") !== -1 ||
    low.indexOf("403") !== -1 ||
    low.indexOf("503") !== -1 ||
    low.indexOf("unavailable") !== -1
  );
}

function transcribeTelegramAudio_(token, fileId, mimeType) {
  try {
    var pool = getGeminiKeyPool_();
    if (!pool.length || !fileId) return "";
    var infoResp = UrlFetchApp.fetch(
      "https://api.telegram.org/bot" + token + "/getFile?file_id=" + encodeURIComponent(fileId),
      { muteHttpExceptions: true }
    );
    var infoJson = JSON.parse(infoResp.getContentText());
    if (!infoJson.ok || !infoJson.result || !infoJson.result.file_path) return "";
    var binResp = UrlFetchApp.fetch(
      "https://api.telegram.org/file/bot" + token + "/" + infoJson.result.file_path,
      { muteHttpExceptions: true }
    );
    if (binResp.getResponseCode() !== 200) return "";
    var b64 = Utilities.base64Encode(binResp.getBlob().getBytes());
    for (var i = 0; i < GEMINI_TEXT_MODELS.length; i++) {
      for (var kIdx = 0; kIdx < pool.length; kIdx++) {
        var entry = pool[kIdx];
        try {
          var gResp = UrlFetchApp.fetch(
            "https://generativelanguage.googleapis.com/v1beta/models/" + GEMINI_TEXT_MODELS[i] + ":generateContent",
            {
              method: "post",
              headers: { "x-goog-api-key": entry.key },
              contentType: "application/json",
              payload: JSON.stringify({
                contents: [{
                  parts: [
                    { inlineData: { mimeType: mimeType || "audio/ogg", data: b64 } },
                    { text: "Transcribe this Hindi/English/Hinglish voice message accurately word for word. Return only the spoken words." }
                  ]
                }]
              }),
              muteHttpExceptions: true
            }
          );
          if (gResp.getResponseCode() >= 200 && gResp.getResponseCode() < 300) {
            var gJson = JSON.parse(gResp.getContentText());
            var cand = (gJson.candidates && gJson.candidates[0] && gJson.candidates[0].content && gJson.candidates[0].content.parts) || [];
            var txt = cand.map(function (p) { return p.text || ""; }).join(" ").trim();
            if (txt) {
              persistGeminiActiveSlot_(entry.slot);
              return txt;
            }
          }
          var errBody = gResp.getContentText().slice(0, 200);
          if (pool.length > 1 && isGeminiKeyOrQuotaErr_("HTTP " + gResp.getResponseCode() + " " + errBody)) {
            var nextEntry = pool[(kIdx + 1) % pool.length];
            console.log("GEMINI_KEY_SWITCH (transcribe): " + entry.slot + " -> " + nextEntry.slot);
            persistGeminiActiveSlot_(nextEntry.slot);
            continue;
          }
          break;
        } catch (e) {
          if (isUrlFetchQuotaError_(e)) return "";
          if (pool.length > 1 && isGeminiKeyOrQuotaErr_(String(e))) {
            persistGeminiActiveSlot_(pool[(kIdx + 1) % pool.length].slot);
            continue;
          }
          break;
        }
      }
    }
  } catch (err) {
    console.error("transcribeTelegramAudio_ err: " + err);
  }
  return "";
}

function processTelegramUpdate_(update) {
  var startedMs = Date.now();
  var props = PropertiesService.getScriptProperties();
  var token = (props.getProperty("TELEGRAM_BOT_TOKEN") || "").trim();
  var allowedRaw = (props.getProperty("ALLOWED_CHAT_ID") || "").trim();
  var updateId = String((update && update.update_id) || "");
  var msg = update.message || update.edited_message || (update.callback_query && update.callback_query.message);
  var msgType = msg ? (msg.text ? "text" : (msg.voice ? "voice" : (msg.audio ? "audio" : (msg.caption ? "caption" : "other")))) : "none";
  var chatId = msg && msg.chat ? String(msg.chat.id || "").trim() : "";

  var dbg = {
    ts_ist: Utilities.formatDate(new Date(), "Asia/Kolkata", "HH:mm:ss"),
    update_id: updateId,
    chat_id: chatId,
    allowed: allowedRaw,
    msg_type: msgType,
    status: "init"
  };

  var lock = null;
  var gotLock = false;
  try {
    if (!token || !msg || !chatId) {
      dbg.status = !token ? "no_token" : "no_msg_or_chat";
      return;
    }

    var allowed = allowedRaw.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
    if (allowed.length > 0 && allowed.indexOf(chatId) === -1) {
      dbg.status = "unauthorized_chat";
      console.log("TG_UNAUTHORIZED chat_id=" + chatId + " allowed=" + allowedRaw);
      return;
    }

    lock = LockService.getScriptLock();
    gotLock = lock.tryLock(5000);
    dbg.got_lock = gotLock;
    var cache = CacheService.getScriptCache();
    var donePropIds = [];
    try { donePropIds = JSON.parse(props.getProperty("TG_DONE_IDS") || "[]") || []; } catch (e) {}
    if (updateId && (cache.get("tg_done_" + updateId) || donePropIds.indexOf(updateId) !== -1)) {
      dbg.status = "cache_hit_done";
      return;
    }
    var markUpdateDone_ = function () {
      if (!updateId) return;
      try { cache.put("tg_done_" + updateId, "1", 21600); } catch (e) {}
      try {
        if (donePropIds.indexOf(updateId) === -1) {
          donePropIds.unshift(updateId);
          props.setProperty("TG_DONE_IDS", JSON.stringify(donePropIds.slice(0, 30)));
        }
      } catch (e) {}
    };

    var text = String(msg.text || msg.caption || (update.callback_query && update.callback_query.data) || "").trim();
    if (!text && (msg.voice || msg.audio)) {
      var mediaObj = msg.voice || msg.audio;
      try {
        UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/sendChatAction", {
          method: "post",
          contentType: "application/json",
          payload: JSON.stringify({ chat_id: chatId, action: "typing" }),
          muteHttpExceptions: true
        });
      } catch (e) {}
      text = transcribeTelegramAudio_(token, mediaObj.file_id, mediaObj.mime_type || "audio/ogg");
      dbg.voice_transcribed = Boolean(text);
    }

    if (!text) {
      var sNon = sendTelegramMessage_(token, chatId, "कृपया अपना सवाल टेक्स्ट या वॉइस मैसेज में भेजें।");
      if (sNon.ok) markUpdateDone_();
      dbg.status = "non_text_prompted";
      dbg.send = sNon;
      return;
    }

    if (text.toLowerCase() === "/reset" || text.toLowerCase() === "/new") {
      props.deleteProperty("prev_int_" + chatId);
      var sReset = sendTelegramMessage_(token, chatId, "पिछली बातचीत रीसेट हो गई है। अब आप चैनल के बारे में नया सवाल पूछ सकते हैं या वीडियो बनाने का निर्देश दे सकते हैं।");
      if (sReset.ok) markUpdateDone_();
      dbg.status = "reset_ok";
      dbg.send = sReset;
      return;
    }

    if (text.toLowerCase() === "/start") {
      var sStart = sendTelegramMessage_(
        token,
        chatId,
        "नमस्ते! मैं आपके 'Steps of Tomorrow' चैनल का AI सहायक हूँ। आप मुझसे व्यूज़, वॉच टाइम, एनालिटिक्स व 'क्या आज वीडियो बनेगी?' पूछ सकते हैं, और 'टेस्टिंग वीडियो बनाकर भेजो' या 'आज ज़बरदस्ती शॉर्ट वीडियो बनाकर वायरल/तुरंत टाइम पर पब्लिश करो' जैसे आदेश भी दे सकते हैं।"
      );
      if (sStart.ok) markUpdateDone_();
      dbg.status = "start_ok";
      dbg.send = sStart;
      return;
    }

    try {
      UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/sendChatAction", {
        method: "post",
        contentType: "application/json",
        payload: JSON.stringify({ chat_id: chatId, action: "typing" }),
        muteHttpExceptions: true
      });
    } catch (e) {}

    try {
      var prevId = props.getProperty("prev_int_" + chatId) || "";
      var result = askGeminiResearchAgent_(text, prevId);
      if (result.interactionId) {
        props.setProperty("prev_int_" + chatId, result.interactionId);
      }
      if (result.toolsUsed && (result.toolsUsed.indexOf("trigger_video_workflow") !== -1 || result.toolsUsed.indexOf("update_youtube_video_schedule") !== -1)) {
        appendWebActivityLog_("Telegram AI कमांड चलाया गया", text + "\n\n" + result.answer.slice(0, 350), "telegram_ai_command");
      }
      var sAns = sendTelegramMessage_(token, chatId, result.answer);
      if (sAns.ok) markUpdateDone_();
      dbg.status = sAns.ok ? "replied_ok" : "send_failed";
      dbg.model = result.model;
      dbg.tools = result.toolsUsed;
      dbg.send = sAns;
    } catch (err) {
      console.error("Agent error: " + err);
      var sErr = sendTelegramMessage_(token, chatId, "क्षमा करें, अभी चैनल डेटा या कमांड चलाने में अस्थायी समस्या आई: " + String(err).slice(0, 180));
      if (sErr.ok) markUpdateDone_();
      dbg.status = "agent_err";
      dbg.err = String(err).slice(0, 200);
      dbg.send = sErr;
    }
  } finally {
    dbg.dur_ms = Date.now() - startedMs;
    recordTgDebug_(dbg);
    if (gotLock && lock) {
      try { lock.releaseLock(); } catch (e) {}
    }
  }
}

function getAssistantTools_() {
  return [
    {
      type: "function",
      name: "get_channel_and_schedule_status",
      description: "Inspect live YouTube channel totals, today's IST schedule coverage, Sunday dual vs weekday Short production decision (whether a new video will be made today or skipped), upcoming scheduled videos, and viral publish time.",
      parameters: { type: "object", properties: {}, required: [] }
    },
    {
      type: "function",
      name: "get_youtube_analytics_report",
      description: "Fetch YouTube Analytics API v2 channel and video metrics (views, watch time minutes, average view duration, retention percentage, subscribers gained/lost, likes, comments, shares, daily trend, or traffic sources).",
      parameters: {
        type: "object",
        properties: {
          days: { type: "integer", description: "Past days to query (default 28)." },
          dimensions: { type: "string", description: "Optional dimension: '', 'day', 'video', 'insightTrafficSourceType', 'subscribedStatus'." },
          filters: { type: "string", description: "Optional filter e.g. 'video==VIDEO_ID'." },
          max_results: { type: "integer", description: "Max rows (default 15)." }
        },
        required: []
      }
    },
    {
      type: "function",
      name: "get_recent_videos_performance",
      description: "List recent uploaded and scheduled YouTube videos with titles, URLs, short/long format, publish/schedule time IST, views, likes, comments, and duration.",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "integer", description: "Max videos to return (default 20)." }
        },
        required: []
      }
    },
    {
      type: "function",
      name: "get_workflow_runs_and_state",
      description: "Inspect recent and active GitHub Actions workflow runs (including live step progress), daily morning/night notification state JSON, and topic history JSON.",
      parameters: {
        type: "object",
        properties: {
          limit: { type: "integer", description: "Recent runs and history entries count (default 10)." }
        },
        required: []
      }
    },
    {
      type: "function",
      name: "inspect_workflow_file",
      description: "Read an automation workflow file (cron schedules, config constants, pipeline logic, script generation prompts, or analytics) from the GitHub repository.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", enum: ALLOWED_WORKFLOW_FILES, description: "Relative file path in repository." },
          start_line: { type: "integer", description: "1-based start line (default 1)." },
          end_line: { type: "integer", description: "1-based end line (default 220)." }
        },
        required: ["path"]
      }
    },
    {
      type: "function",
      name: "get_video_comments_and_details",
      description: "Fetch detailed metadata and top viewer comments for a specific YouTube video ID.",
      parameters: {
        type: "object",
        properties: {
          video_id: { type: "string", description: "11-character YouTube video ID." }
        },
        required: ["video_id"]
      }
    },
    {
      type: "function",
      name: "trigger_video_workflow",
      description: "Start a GitHub Actions workflow run with full control: send test MP4 directly to Telegram (dry_run=true, force_run=true, send_to_telegram=true), force-create Short/Long video even if today is covered (force_run=true), publish immediately (publish_now=true), publish at exact IST timestamp (publish_at) or viral time (viral_time_ist), or run audit / night summary.",
      parameters: {
        type: "object",
        properties: {
          video_type: { type: "string", enum: ["auto", "short", "long"], description: "Video format to create ('long' for >=3m / documentary, 'short' for <3m)." },
          topic: { type: "string", description: "Optional custom Hindi/English topic." },
          target_duration_sec: { type: "string", description: "Optional video duration or range in seconds/minutes, e.g. '45', '45-60', '300' (5 min Long), '300-480'." },
          custom_prompt: { type: "string", description: "Optional extra creative prompt instructions." },
          dont_upload: { type: "boolean", description: "MUST be true whenever the user asks for a test/preview video or says DO NOT upload to YouTube." },
          force_run: { type: "boolean", description: "Force creation even if today already has a scheduled video." },
          dry_run: { type: "boolean", description: "Create test video without uploading to YouTube." },
          send_to_telegram: { type: "boolean", description: "Send rendered MP4 video directly to Telegram chat." },
          publish_now: { type: "boolean", description: "Publish immediately as public on YouTube instead of scheduling." },
          viral_time_ist: { type: "string", description: "'auto' or explicit HH:MM IST like '18:30'." },
          publish_at: { type: "string", description: "Exact ISO-8601 IST time e.g. '2026-12-25T19:30:00+05:30'." },
          auto_bgm: { type: "boolean", description: "Force fresh royalty-free BGM download online." },
          audit_only: { type: "boolean", description: "Run QA self-audit only." },
          night_summary: { type: "boolean", description: "Send night daily progress report." },
          notify_lang: { type: "string", enum: ["auto", "en", "hi"], description: "Language for automated workflow notifications ('en' when user wrote English/Hinglish or requested English, 'hi' when user wrote Hindi)." }
        },
        required: []
      }
    },
    {
      type: "function",
      name: "update_youtube_video_schedule",
      description: "Update an existing YouTube video's privacy or publish schedule: make a scheduled private video public immediately (privacy_status='public', publish_at='now') or reschedule publish_at (ISO-8601 IST).",
      parameters: {
        type: "object",
        properties: {
          video_id: { type: "string", description: "YouTube video ID." },
          privacy_status: { type: "string", enum: ["public", "private", "unlisted"], description: "Target privacy status." },
          publish_at: { type: "string", description: "New ISO-8601 IST timestamp or 'now' to publish immediately." }
        },
        required: ["video_id"]
      }
    },
    {
      type: "function",
      name: "cancel_workflow_run",
      description: "Cancel a queued or in-progress GitHub Actions workflow run by run_id.",
      parameters: {
        type: "object",
        properties: {
          run_id: { type: "integer", description: "GitHub Actions workflow run ID to cancel." }
        },
        required: ["run_id"]
      }
    },
    {
      type: "function",
      name: "delete_test_video",
      description: "Permanently purge one or all generated test preview videos—removing the video file, metadata, thumbnail, GitHub Release assets, workflow artifacts, repository feed entries, and Telegram messages.",
      parameters: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["latest", "all", "specific"], description: "Which test video(s) to delete." },
          title: { type: "string", description: "Optional partial title match when deleting a specific test video." },
          file_id: { type: "string", description: "Optional Telegram file_id to delete." }
        },
        required: []
      }
    }
  ];
}

function askGeminiResearchAgent_(question, previousInteractionId) {
  var pool = getAiTextPool_();
  if (!pool.length) throw new Error("Neither GEMINI_API_KEY, GEMINI_API_KEY_BACKUP, nor LLAMA_API_KEY is configured in Script Properties.");

  var nowIst = Utilities.formatDate(new Date(), "Asia/Kolkata", "yyyy-MM-dd HH:mm 'IST' (EEEE)");
  var sysInst =
    "You are the private, intelligent AI assistant & workflow controller for the YouTube channel 'Steps of Tomorrow'.\n" +
    "Current Indian Standard Time (IST): " + nowIst + ".\n\n" +
    "CRITICAL RULES:\n" +
    "1. LANGUAGE MIRRORING (MANDATORY): Always respond in the EXACT SAME language and script as the user's current message:\n" +
    "   - English input -> 100% clear English response.\n" +
    "   - Hindi Devanagari input -> 100% clear Hindi Devanagari response.\n" +
    "   - Romanized Hinglish input -> clean Romanized Hinglish matching their style.\n" +
    "   - Also pass `notify_lang: 'en'` (English/Hinglish) or `'hi'` (Hindi) whenever calling `trigger_video_workflow`, so automated status updates match the user's language.\n" +
    "2. ACCESSIBILITY (SCREEN READERS): Never use emojis anywhere so NVDA and Android TalkBack read responses cleanly.\n" +
    "3. RESEARCH FIRST: Before answering about stats, analytics, schedule, or whether a video will be made today, ALWAYS inspect live tools (`get_channel_and_schedule_status`, `get_youtube_analytics_report`, `get_workflow_runs_and_state`, `inspect_workflow_file`).\n" +
    "4. WORKFLOW CONTROLS:\n" +
    "   - Test / Preview / No-upload video (e.g. '5 min testing video without YouTube upload') -> MUST set `dry_run=true, dont_upload=true, publish_now=false, force_run=true, send_to_telegram=true`, `video_type` ('long' if >=3 min else 'short'), `target_duration_sec` (e.g. '300' for 5 min, '45-60' for 45-60s), and `notify_lang`.\n" +
    "   - Forced creation today -> `force_run=true` with `viral_time_ist='auto'`, custom `publish_at` (+05:30 ISO), or `publish_now=true` for immediate Public release.\n" +
    "   - Reschedule/publish existing video -> resolve `video_id` via `get_channel_and_schedule_status` then call `update_youtube_video_schedule`.\n" +
    "   - Delete test video previews -> call `delete_test_video(target='latest'|'all'|'specific', title=..., file_id=...)`.\n" +
    "5. HONESTY: Claim a run started/completed only after tool success (`ok: true`). State clearly that building a video takes ~3 to 5 minutes, and report honestly if `needs_gh_pat: true` or Analytics `available: false`.";

  var tools = getAssistantTools_();
  var openAiTools = geminiToolsToOpenAiJs_(tools);
  var prevId = previousInteractionId || "";
  var lastErr = "";

  var geminiCount = GEMINI_TEXT_MODELS.length;
  var llamaMaxModels = 4;
  var maxTiers = Math.max(geminiCount, llamaMaxModels);

  for (var tier = 0; tier < maxTiers; tier++) {
    for (var sIdx = 0; sIdx < pool.length; sIdx++) {
      var slotObj = pool[sIdx];
      var toolsUsed = [];
      var model = "";
      try {
        if (slotObj.provider === "gemini") {
          if (tier >= GEMINI_TEXT_MODELS.length) continue;
          model = GEMINI_TEXT_MODELS[tier];
          var body = {
            model: model,
            input: question,
            system_instruction: sysInst,
            tools: tools,
            generation_config: { thinking_level: "medium" }
          };
          if (prevId) {
            body.previous_interaction_id = prevId;
          }

          var data = callGeminiInteractions_(slotObj.key, body);
          for (var round = 0; round < 7; round++) {
            var calls = extractFunctionCalls_(data);
            if (calls.length === 0) break;

            var toolResults = [];
            for (var c = 0; c < calls.length; c++) {
              var fc = calls[c];
              toolsUsed.push(fc.name);
              var out = dispatchTool_(fc.name, fc.arguments || {}, question);
              toolResults.push({
                type: "function_result",
                name: fc.name,
                call_id: fc.id,
                result: [{ type: "text", text: JSON.stringify(out) }]
              });
            }
            data = callGeminiInteractions_(slotObj.key, {
              model: model,
              input: toolResults,
              system_instruction: sysInst,
              tools: tools,
              previous_interaction_id: data.id,
              generation_config: { thinking_level: "medium" }
            });
          }

          var answerTxt = stripEmojis_(extractFinalText_(data)).trim();
          if (!answerTxt) throw new Error("Empty model answer from " + model);
          persistAiActiveSlot_(slotObj.slot);
          return {
            answer: answerTxt,
            model: model,
            keySlot: slotObj.slot,
            interactionId: data.id || "",
            toolsUsed: toolsUsed
          };
        } else {
          var lCfg = detectLlamaBackendJs_(slotObj.key);
          if (tier >= lCfg.models.length) continue;
          model = lCfg.models[tier];
          var messages = [
            { role: "system", content: sysInst },
            { role: "user", content: question }
          ];
          var llamaAnswer = "";
          for (var lRound = 0; lRound < 7; lRound++) {
            var lRes = callLlamaChatJs_(slotObj.key, model, lCfg.baseUrl, messages, openAiTools);
            if (!lRes.toolCalls || lRes.toolCalls.length === 0) {
              llamaAnswer = stripEmojis_(lRes.text).trim();
              break;
            }
            messages.push({
              role: "assistant",
              content: lRes.text || "",
              tool_calls: lRes.toolCalls.map(function (tc) {
                return { id: tc.id, type: "function", function: { name: tc.name, arguments: tc.rawArguments } };
              })
            });
            for (var lt = 0; lt < lRes.toolCalls.length; lt++) {
              var ltc = lRes.toolCalls[lt];
              toolsUsed.push(ltc.name);
              var lOut = dispatchTool_(ltc.name, ltc.arguments || {}, question);
              messages.push({ role: "tool", tool_call_id: ltc.id, content: JSON.stringify(lOut) });
            }
          }
          if (!llamaAnswer) throw new Error("Empty model answer from " + model);
          persistAiActiveSlot_(slotObj.slot);
          return {
            answer: llamaAnswer,
            model: model,
            keySlot: slotObj.slot,
            interactionId: "",
            toolsUsed: toolsUsed
          };
        }
      } catch (err) {
        lastErr = String(err);
        if (isUrlFetchQuotaError_(lastErr)) {
          throw new Error("URLFETCH_QUOTA_EXCEEDED: " + lastErr);
        }
        if (prevId && lastErr.toLowerCase().indexOf("interaction") !== -1) {
          prevId = "";
        }
        if (pool.length > 1 && isGeminiKeyOrQuotaErr_(lastErr)) {
          var altObj = pool[(sIdx + 1) % pool.length];
          console.log("AI_KEY_SWITCH (agent): " + slotObj.slot + " -> " + altObj.slot + " | " + lastErr.slice(0, 120));
          persistAiActiveSlot_(altObj.slot);
          prevId = "";
        }
      }
    }
  }
  throw new Error("All AI providers failed: " + lastErr);
}

function callGeminiInteractions_(apiKey, payload) {
  var resp = UrlFetchApp.fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "post",
    headers: { "x-goog-api-key": apiKey },
    contentType: "application/json",
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  var code = resp.getResponseCode();
  var raw = resp.getContentText();
  if (code < 200 || code >= 300) {
    throw new Error("Gemini HTTP " + code + ": " + raw.slice(0, 260));
  }
  return JSON.parse(raw);
}

function extractFunctionCalls_(data) {
  var list = data.steps || data.outputs || [];
  var calls = [];
  for (var i = 0; i < list.length; i++) {
    var step = list[i];
    if (step && step.type === "function_call") {
      var args = step.arguments || {};
      if (typeof args === "string") {
        try { args = JSON.parse(args); } catch (e) { args = {}; }
      }
      calls.push({ id: step.id || "", name: step.name || "", arguments: args });
    }
  }
  return calls;
}

function extractFinalText_(data) {
  if (data.output_text) return String(data.output_text);
  var list = data.steps || data.outputs || [];
  var parts = [];
  for (var i = 0; i < list.length; i++) {
    var step = list[i];
    if (!step) continue;
    if (step.type === "model_output" && Array.isArray(step.content)) {
      for (var j = 0; j < step.content.length; j++) {
        if (step.content[j] && step.content[j].type === "text" && step.content[j].text) {
          parts.push(step.content[j].text);
        }
      }
    } else if (step.type === "text" && step.text) {
      parts.push(step.text);
    }
  }
  return parts.join("\n").trim();
}

function dispatchTool_(name, args, userQuestion) {
  try {
    var safeArgs = Object.assign({}, args || {});
    if (name === "get_channel_and_schedule_status") return toolChannelAndSchedule_();
    if (name === "get_youtube_analytics_report") return toolYouTubeAnalytics_(safeArgs);
    if (name === "get_recent_videos_performance") return toolRecentVideos_(safeArgs);
    if (name === "get_workflow_runs_and_state") return toolWorkflowRunsAndState_(safeArgs);
    if (name === "inspect_workflow_file") return toolInspectWorkflowFile_(safeArgs);
    if (name === "get_video_comments_and_details") return toolVideoCommentsAndDetails_(safeArgs);
    if (name === "trigger_video_workflow") {
      if (userQuestion && !safeArgs._user_question) safeArgs._user_question = String(userQuestion);
      var tOut = toolTriggerVideoWorkflow_(safeArgs);
      if (tOut && tOut.ok) invalidateStudioCaches_();
      return tOut;
    }
    if (name === "update_youtube_video_schedule") {
      var uOut = toolUpdateVideoSchedule_(safeArgs);
      if (uOut && uOut.ok) invalidateStudioCaches_();
      return uOut;
    }
    if (name === "cancel_workflow_run") {
      var cOut = toolCancelWorkflowRun_(safeArgs);
      if (cOut && cOut.ok) invalidateStudioCaches_();
      return cOut;
    }
    if (name === "delete_test_video") {
      var dOut = toolDeleteTestVideo_(safeArgs);
      if (dOut && dOut.ok) invalidateStudioCaches_();
      return dOut;
    }
    return { ok: false, error: "Unknown tool: " + name };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

function getYouTubeAccessToken_() {
  var cache = CacheService.getScriptCache();
  var cached = cache.get("yt_access_tok");
  if (cached) return cached;

  var props = PropertiesService.getScriptProperties();
  var cid = (props.getProperty("YT_CLIENT_ID") || "").trim();
  var csec = (props.getProperty("YT_CLIENT_SECRET") || "").trim();
  var rtok = (props.getProperty("YT_REFRESH_TOKEN") || "").trim();
  if (!cid || !csec || !rtok) {
    throw new Error("YouTube OAuth secrets missing in Script Properties.");
  }

  var resp = UrlFetchApp.fetch("https://oauth2.googleapis.com/token", {
    method: "post",
    payload: {
      client_id: cid,
      client_secret: csec,
      refresh_token: rtok,
      grant_type: "refresh_token"
    },
    muteHttpExceptions: true
  });
  var obj = JSON.parse(resp.getContentText());
  if (!obj.access_token) {
    throw new Error("YouTube OAuth refresh failed: " + resp.getContentText().slice(0, 200));
  }
  cache.put("yt_access_tok", obj.access_token, Math.max(60, Number(obj.expires_in || 3600) - 180));
  return obj.access_token;
}

function ytJsonRequest_(method, url, bodyObj) {
  var tok = getYouTubeAccessToken_();
  var opts = {
    method: method,
    headers: { Authorization: "Bearer " + tok },
    muteHttpExceptions: true
  };
  if (bodyObj !== null && bodyObj !== undefined) {
    opts.contentType = "application/json";
    opts.payload = JSON.stringify(bodyObj);
  }
  var resp = UrlFetchApp.fetch(url, opts);
  var code = resp.getResponseCode();
  var txt = resp.getContentText();
  if (code < 200 || code >= 300) {
    throw new Error("HTTP " + code + ": " + txt.slice(0, 260));
  }
  return JSON.parse(txt);
}

function ytJsonGet_(url) {
  return ytJsonRequest_("get", url, null);
}

function parseDurationSec_(iso) {
  if (!iso) return 0;
  var m = String(iso).toUpperCase().match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return 0;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}

function classifyFormat_(vid) {
  var title = ((vid.snippet && vid.snippet.title) || "").toLowerCase();
  var dur = parseDurationSec_(vid.contentDetails && vid.contentDetails.duration);
  if (dur > 195) return "long";
  if ((dur > 0 && dur <= 195) || title.indexOf("#short") !== -1) return "short";
  return "long";
}

function fmtIst_(isoStr) {
  if (!isoStr) return "";
  return Utilities.formatDate(new Date(isoStr), "Asia/Kolkata", "yyyy-MM-dd HH:mm 'IST'");
}

function istDateKey_(isoStr) {
  if (!isoStr) return "";
  return Utilities.formatDate(new Date(isoStr), "Asia/Kolkata", "yyyy-MM-dd");
}

function fetchRecentVideosCore_(maxCount) {
  var cnt = Math.min(Math.max(maxCount || 45, 1), 50);
  if (__MEM_CORE_VIDEOS_ && __MEM_CORE_VIDEOS_.videos && __MEM_CORE_VIDEOS_.maxCount >= cnt) {
    return __MEM_CORE_VIDEOS_;
  }
  var cHit = cacheGetJson_("core_videos_45_v2");
  if (cHit && cHit.videos && cHit.channel && cnt <= 45) {
    __MEM_CORE_VIDEOS_ = cHit;
    return cHit;
  }

  var ch = ytJsonGet_("https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true");
  if (!ch.items || ch.items.length === 0) throw new Error("No YouTube channel found.");
  var item = ch.items[0];
  var uploadsId = item.contentDetails.relatedPlaylists.uploads;
  var pl = ytJsonGet_(
    "https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=" +
      encodeURIComponent(uploadsId) + "&maxResults=" + cnt
  );
  var ids = (pl.items || []).map(function (x) { return x.contentDetails && x.contentDetails.videoId; }).filter(Boolean);
  var videos = [];
  if (ids.length > 0) {
    var vResp = ytJsonGet_(
      "https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,status,contentDetails&id=" +
        encodeURIComponent(ids.join(","))
    );
    videos = (vResp.items || []).map(function (v) {
      var sn = v.snippet || {};
      return {
        id: v.id,
        snippet: {
          title: sn.title || "",
          publishedAt: sn.publishedAt || "",
          thumbnails: sn.thumbnails || {}
        },
        statistics: v.statistics || {},
        status: v.status || {},
        contentDetails: { duration: (v.contentDetails && v.contentDetails.duration) || "" }
      };
    });
  }
  var out = {
    maxCount: cnt,
    channel: {
      id: item.id,
      title: (item.snippet && item.snippet.title) || "",
      custom_url: (item.snippet && item.snippet.customUrl) || "",
      subscribers: Number((item.statistics && item.statistics.subscriberCount) || 0),
      total_views: Number((item.statistics && item.statistics.viewCount) || 0),
      video_count: Number((item.statistics && item.statistics.videoCount) || 0)
    },
    videos: videos
  };
  __MEM_CORE_VIDEOS_ = out;
  if (cnt <= 45) cachePutSafe_("core_videos_45_v2", out, 600);
  return out;
}

function toolChannelAndSchedule_() {
  var core = fetchRecentVideosCore_(45);
  var todayStr = Utilities.formatDate(new Date(), "Asia/Kolkata", "yyyy-MM-dd");
  var dayName = Utilities.formatDate(new Date(), "Asia/Kolkata", "EEEE");
  var isSunday = dayName === "Sunday";

  var todayVideos = [];
  var upcoming = [];
  var scheduledDates = {};

  for (var i = 0; i < core.videos.length; i++) {
    var v = core.videos[i];
    var status = v.status || {};
    var snippet = v.snippet || {};
    var fmt = classifyFormat_(v);
    if (status.publishAt) {
      var sKey = istDateKey_(status.publishAt);
      scheduledDates[sKey] = true;
      var entry = {
        video_id: v.id,
        url: "https://youtu.be/" + v.id,
        title: snippet.title || "",
        format: fmt,
        mode: "scheduled",
        publish_ist: fmtIst_(status.publishAt)
      };
      if (sKey === todayStr) todayVideos.push(entry);
      if (sKey >= todayStr) upcoming.push(entry);
    } else if (status.privacyStatus === "public" && istDateKey_(snippet.publishedAt) === todayStr) {
      todayVideos.push({
        video_id: v.id,
        url: "https://youtu.be/" + v.id,
        title: snippet.title || "",
        format: fmt,
        mode: "published_today",
        publish_ist: fmtIst_(snippet.publishedAt)
      });
    }
  }

  var hasShortToday = todayVideos.some(function (x) { return x.format === "short"; });
  var hasLongToday = todayVideos.some(function (x) { return x.format === "long"; });
  var needed = [];
  if (!hasShortToday) needed.push("short");
  if (isSunday && !hasLongToday) needed.push("long");

  var schedKeys = Object.keys(scheduledDates).sort();
  upcoming.sort(function (a, b) { return a.publish_ist < b.publish_ist ? -1 : 1; });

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
      scheduled_until: schedKeys.length ? schedKeys[schedKeys.length - 1] : null,
      upcoming_scheduled_videos: upcoming.slice(0, 15)
    }
  };
}

function queryAnalyticsSingle_(startDate, endDate, metrics, dimensions, sort, filters, maxResults) {
  var qs = [
    "ids=" + encodeURIComponent("channel==MINE"),
    "startDate=" + encodeURIComponent(startDate),
    "endDate=" + encodeURIComponent(endDate),
    "metrics=" + encodeURIComponent(metrics)
  ];
  if (dimensions) qs.push("dimensions=" + encodeURIComponent(dimensions));
  if (sort) qs.push("sort=" + encodeURIComponent(sort));
  if (filters) qs.push("filters=" + encodeURIComponent(filters));
  if (dimensions && maxResults) qs.push("maxResults=" + Number(maxResults));

  var tok = getYouTubeAccessToken_();
  var resp = UrlFetchApp.fetch("https://youtubeanalytics.googleapis.com/v2/reports?" + qs.join("&"), {
    method: "get",
    headers: { Authorization: "Bearer " + tok },
    muteHttpExceptions: true
  });
  var code = resp.getResponseCode();
  var txt = resp.getContentText();
  if (code < 200 || code >= 300) {
    return { available: false, status_code: code, error: txt.slice(0, 260) };
  }
  var parsed = JSON.parse(txt);
  var headers = (parsed.columnHeaders || []).map(function (c) { return c.name; });
  var rows = (parsed.rows || []).map(function (r) {
    var obj = {};
    for (var i = 0; i < headers.length; i++) obj[headers[i]] = r[i];
    return obj;
  });
  return { available: true, start_date: startDate, end_date: endDate, dimensions: dimensions || "", rows: rows };
}

function toolYouTubeAnalytics_(args) {
  var days = Math.min(Math.max(Number(args.days || 28), 1), 365);
  var endMs = Date.now();
  var startDate = Utilities.formatDate(new Date(endMs - days * 86400000), "Asia/Kolkata", "yyyy-MM-dd");
  var endDate = Utilities.formatDate(new Date(endMs), "Asia/Kolkata", "yyyy-MM-dd");
  var metrics = "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost,likes,comments,shares";
  var dim = String(args.dimensions || "").trim();

  if (!dim || dim === "bundle") {
    var anKey = "yt_an_bundle_" + days;
    var anHit = cacheGetJson_(anKey);
    if (anHit && anHit.available) return anHit;

    var s28 = queryAnalyticsSingle_(startDate, endDate, metrics, "", "", "", 0);
    if (!s28.available) return s28;
    var start7 = Utilities.formatDate(new Date(endMs - 7 * 86400000), "Asia/Kolkata", "yyyy-MM-dd");
    var s7 = queryAnalyticsSingle_(start7, endDate, metrics, "", "", "", 0);
    var daily = queryAnalyticsSingle_(
      Utilities.formatDate(new Date(endMs - 14 * 86400000), "Asia/Kolkata", "yyyy-MM-dd"),
      endDate,
      "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained",
      "day",
      "day",
      "",
      20
    );
    var topVids = queryAnalyticsSingle_(
      startDate,
      endDate,
      "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained",
      "video",
      "-estimatedMinutesWatched",
      "",
      10
    );
    var anOut = {
      available: true,
      period_days: days,
      summary_28d: (s28.rows && s28.rows[0]) || {},
      summary_7d: (s7.available && s7.rows && s7.rows[0]) || {},
      daily_trend: daily.available ? daily.rows : [],
      top_videos: topVids.available ? topVids.rows : []
    };
    cachePutSafe_(anKey, anOut, 3600);
    return anOut;
  }

  var sortMap = { day: "day", video: "-estimatedMinutesWatched", insightTrafficSourceType: "-views", subscribedStatus: "-views" };
  return queryAnalyticsSingle_(startDate, endDate, metrics, dim, sortMap[dim] || "", args.filters || "", args.max_results || 15);
}

function toolRecentVideos_(args) {
  var core = fetchRecentVideosCore_(45);
  var limit = Math.min(Math.max(Number(args.limit || 20), 1), 45);
  var rows = [];
  for (var i = 0; i < Math.min(core.videos.length, limit); i++) {
    var v = core.videos[i];
    var snippet = v.snippet || {};
    var stats = v.statistics || {};
    var status = v.status || {};
    var thObj = (snippet.thumbnails && (snippet.thumbnails.medium || snippet.thumbnails.high || snippet.thumbnails.default)) || {};
    rows.push({
      video_id: v.id,
      url: "https://youtu.be/" + v.id,
      thumbnail_url: thObj.url || ("https://i.ytimg.com/vi/" + v.id + "/mqdefault.jpg"),
      title: snippet.title || "",
      format: classifyFormat_(v),
      duration_sec: parseDurationSec_(v.contentDetails && v.contentDetails.duration),
      privacy: status.privacyStatus || "",
      scheduled_publish_ist: status.publishAt ? fmtIst_(status.publishAt) : "",
      published_ist: snippet.publishedAt ? fmtIst_(snippet.publishedAt) : "",
      views: Number(stats.viewCount || 0),
      likes: Number(stats.likeCount || 0),
      comments: Number(stats.commentCount || 0)
    });
  }
  return { ok: true, channel: core.channel, videos: rows };
}

function getGithubHeaders_(requireAuth) {
  var props = PropertiesService.getScriptProperties();
  var pat = (props.getProperty("GH_PAT") || "").trim();
  if (requireAuth && !pat) return null;
  var headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "StepsOfTomorrowBot",
    "X-GitHub-Api-Version": "2022-11-28"
  };
  if (pat) headers.Authorization = "Bearer " + pat;
  return headers;
}

function toolWorkflowRunsAndState_(args) {
  var repo = (PropertiesService.getScriptProperties().getProperty("GITHUB_REPO") || DEFAULT_GITHUB_REPO).trim();
  var limit = Math.min(Math.max(Number(args.limit || 10), 1), 25);
  var wfCacheKey = "wf_runs_state_" + limit;
  var wfHit = cacheGetJson_(wfCacheKey);
  if (wfHit && wfHit.ok) return wfHit;

  var headers = getGithubHeaders_(false);

  var dispatchHistory = [];
  try {
    dispatchHistory = JSON.parse(PropertiesService.getScriptProperties().getProperty("LAST_DISPATCH_HISTORY") || "[]") || [];
  } catch (e) {}

  var runs = [];
  try {
    var rResp = UrlFetchApp.fetch("https://api.github.com/repos/" + repo + "/actions/runs?per_page=" + limit, {
      headers: headers,
      muteHttpExceptions: true
    });
    if (rResp.getResponseCode() === 200) {
      var list = JSON.parse(rResp.getContentText()).workflow_runs || [];
      runs = list.map(function (r) {
        var rCreatedMs = r.created_at ? new Date(r.created_at).getTime() : 0;
        var matchedInputs = null;
        for (var di = 0; di < dispatchHistory.length; di++) {
          var dh = dispatchHistory[di];
          if (dh && dh.run_id && Number(dh.run_id) === Number(r.id)) {
            matchedInputs = dh.inputs || null;
            break;
          }
        }
        if (!matchedInputs && rCreatedMs && r.event === "workflow_dispatch") {
          for (var dj = 0; dj < dispatchHistory.length; dj++) {
            var dh2 = dispatchHistory[dj];
            if (dh2 && dh2.dispatched_ms && Math.abs(rCreatedMs - Number(dh2.dispatched_ms)) < 240000) {
              matchedInputs = dh2.inputs || null;
              break;
            }
          }
        }
        var row = {
          id: r.id,
          run_number: r.run_number || "",
          name: r.name || "Steps of Tomorrow Auto Producer",
          display_title: r.display_title || r.name || "Steps of Tomorrow Auto Producer",
          event: r.event || "",
          actor: (r.triggering_actor && r.triggering_actor.login) || (r.actor && r.actor.login) || "",
          head_branch: r.head_branch || "main",
          status: r.status || "",
          conclusion: r.conclusion || "",
          created_ist: fmtIst_(r.created_at),
          created_at_ist: fmtIst_(r.created_at),
          updated_at_ist: fmtIst_(r.updated_at),
          url: r.html_url,
          html_url: r.html_url,
          inputs: matchedInputs
        };
        if (["queued", "in_progress", "pending", "waiting", "requested"].indexOf(r.status) !== -1 && runs.length === 0) {
          try {
            var jResp = UrlFetchApp.fetch("https://api.github.com/repos/" + repo + "/actions/runs/" + r.id + "/jobs", {
              headers: headers,
              muteHttpExceptions: true
            });
            if (jResp.getResponseCode() === 200) {
              var jobs = JSON.parse(jResp.getContentText()).jobs || [];
              if (jobs.length > 0 && Array.isArray(jobs[0].steps)) {
                var allSteps = jobs[0].steps;
                var active = allSteps.filter(function (s) { return s.status === "in_progress"; });
                var doneSteps = allSteps.filter(function (s) { return s.status === "completed"; });
                row.active_step = active.length ? active[0].name : "";
                row.active_step_number = active.length ? active[0].number : 0;
                row.completed_steps = doneSteps.length;
                row.total_steps = allSteps.length;
                row.progress_pct = allSteps.length ? Math.min(95, Math.max(12, Math.round(((doneSteps.length + (active.length ? 0.5 : 0)) / allSteps.length) * 100))) : 15;
              } else {
                row.progress_pct = r.status === "pending" || r.status === "queued" ? 10 : 25;
              }
            }
          } catch (je) {}
        }
        return row;
      });
    }
  } catch (e) {}

  var notifyState = {};
  var history = [];
  try {
    var nResp = UrlFetchApp.fetch("https://raw.githubusercontent.com/" + repo + "/main/automation/daily_notify_state.json", { muteHttpExceptions: true });
    if (nResp.getResponseCode() === 200) notifyState = JSON.parse(nResp.getContentText());
  } catch (e) {}
  try {
    var hResp = UrlFetchApp.fetch("https://raw.githubusercontent.com/" + repo + "/main/automation/topic_history.json", { muteHttpExceptions: true });
    if (hResp.getResponseCode() === 200) {
      var arr = JSON.parse(hResp.getContentText());
      if (Array.isArray(arr)) history = arr.slice(-limit);
    }
  } catch (e) {}

  var wfOut = { ok: true, repo: repo, daily_notify_state: notifyState, recent_topic_history: history, workflow_runs: runs, recent_runs: runs };
  var hasActiveWf = runs.some(function (r) {
    return ["queued", "in_progress", "pending", "waiting", "requested"].indexOf(String((r && r.status) || "")) !== -1;
  });
  cachePutSafe_(wfCacheKey, wfOut, hasActiveWf ? 45 : 300);
  return wfOut;
}

function toolInspectWorkflowFile_(args) {
  var path = String(args.path || "").trim().replace(/^\/+/, "");
  if (ALLOWED_WORKFLOW_FILES.indexOf(path) === -1) {
    return { ok: false, error: "File not allowed: " + path };
  }
  var repo = (PropertiesService.getScriptProperties().getProperty("GITHUB_REPO") || DEFAULT_GITHUB_REPO).trim();
  var resp = UrlFetchApp.fetch("https://raw.githubusercontent.com/" + repo + "/main/" + path, { muteHttpExceptions: true });
  if (resp.getResponseCode() !== 200) {
    return { ok: false, error: "HTTP " + resp.getResponseCode() + " reading " + path };
  }
  var lines = resp.getContentText().split("\n");
  var s = Math.max(1, Number(args.start_line || 1));
  var e = Math.min(lines.length, Math.max(s, Number(args.end_line || (s + 219))));
  var out = [];
  for (var i = s; i <= e; i++) {
    out.push(i + ": " + lines[i - 1]);
  }
  return { ok: true, path: path, total_lines: lines.length, start_line: s, end_line: e, content: out.join("\n").slice(0, 12000) };
}

function toolVideoCommentsAndDetails_(args) {
  var vid = String(args.video_id || "").trim();
  if (!vid) return { ok: false, error: "video_id is required." };
  var vResp = ytJsonGet_("https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,status,contentDetails&id=" + encodeURIComponent(vid));
  if (!vResp.items || vResp.items.length === 0) return { ok: false, error: "Video not found." };
  var item = vResp.items[0];
  var comments = [];
  try {
    var cResp = ytJsonGet_("https://www.googleapis.com/youtube/v3/commentThreads?part=snippet&order=relevance&maxResults=20&textFormat=plainText&videoId=" + encodeURIComponent(vid));
    comments = (cResp.items || []).map(function (c) {
      var top = (c.snippet && c.snippet.topLevelComment && c.snippet.topLevelComment.snippet) || {};
      return {
        author: top.authorDisplayName || "",
        text: String(top.textDisplay || "").slice(0, 400),
        likes: Number(top.likeCount || 0),
        published_ist: top.publishedAt ? fmtIst_(top.publishedAt) : ""
      };
    });
  } catch (e) {}

  return {
    ok: true,
    video: {
      id: vid,
      url: "https://youtu.be/" + vid,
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

function toolTriggerVideoWorkflow_(args) {
  var headers = getGithubHeaders_(true);
  if (!headers) {
    return {
      ok: false,
      needs_gh_pat: true,
      error: "GH_PAT (Actions: Read and write) Script Property is missing in Google Apps Script."
    };
  }
  var repo = (PropertiesService.getScriptProperties().getProperty("GITHUB_REPO") || DEFAULT_GITHUB_REPO).trim();
  var vtype = String(args.video_type || "auto").toLowerCase();
  if (["auto", "short", "long"].indexOf(vtype) === -1) vtype = "auto";
  var bstr = function (v, def) {
    if (v === undefined || v === null || v === "") return def ? "true" : "false";
    if (typeof v === "string") {
      return ["true", "1", "yes"].indexOf(v.trim().toLowerCase()) !== -1 ? "true" : "false";
    }
    return Boolean(v) ? "true" : "false";
  };

  var rawQ = String(args._user_question || "").toLowerCase();
  var rawMetaHint = [rawQ, String(args.topic || ""), String(args.custom_prompt || "")].join(" ").toLowerCase();
  var explicitTestIntent = /(\b(test|testing|preview|sample|dry[\s_-]*run)\b|upload\s*(mat|nahi|nhi|na)\s*(kar|karna)|do\s*not\s*upload|don't\s*upload|without\s*upload|टेस्ट|परीक्षण|प्रीव्यू|अपलोड\s*मत|मत\s*करना)/.test(rawMetaHint);
  var rawDry = bstr(args.dry_run, false);
  var dontUp = bstr(args.dont_upload, false);
  var isSafeDry = rawDry === "true" || dontUp === "true" || explicitTestIntent;

  // Infer duration minutes/seconds from natural prompt if LLM forgot target_duration_sec
  var durSpec = String(args.target_duration_sec || "").trim();
  if (!durSpec && rawQ) {
    var mMatch = rawQ.match(/(\d+(?:\s*[-–to]+\s*\d+)?)\s*(?:min|mins|minute|minutes|मिनट)\b/);
    var sMatch = rawQ.match(/(\d+(?:\s*[-–to]+\s*\d+)?)\s*(?:sec|secs|second|seconds|सेकंड)\b/);
    if (mMatch) durSpec = mMatch[1].replace(/\s+/g, "") + "m";
    else if (sMatch) durSpec = sMatch[1].replace(/\s+/g, "") + "s";
  }

  var nLang = String(args.notify_lang || "auto").trim().toLowerCase();
  if (["auto", "en", "hi"].indexOf(nLang) === -1) nLang = "auto";
  var inputs = {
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

  var resp = UrlFetchApp.fetch(
    "https://api.github.com/repos/" + repo + "/actions/workflows/" + WORKFLOW_FILENAME + "/dispatches",
    {
      method: "post",
      headers: headers,
      contentType: "application/json",
      payload: JSON.stringify({ ref: "main", inputs: inputs }),
      muteHttpExceptions: true
    }
  );
  if (resp.getResponseCode() < 200 || resp.getResponseCode() >= 300) {
    return { ok: false, status_code: resp.getResponseCode(), error: resp.getContentText().slice(0, 260), inputs: inputs };
  }

  Utilities.sleep(2000);
  var runUrl = "https://github.com/" + repo + "/actions/workflows/" + WORKFLOW_FILENAME;
  var runId = null;
  try {
    var rResp = UrlFetchApp.fetch(
      "https://api.github.com/repos/" + repo + "/actions/runs?per_page=3&event=workflow_dispatch",
      { headers: headers, muteHttpExceptions: true }
    );
    if (rResp.getResponseCode() === 200) {
      var list = JSON.parse(rResp.getContentText()).workflow_runs || [];
      if (list.length > 0) {
        runId = list[0].id;
        runUrl = list[0].html_url || runUrl;
      }
    }
  } catch (e) {}

  try {
    var dhProps = PropertiesService.getScriptProperties();
    var dhList = [];
    try { dhList = JSON.parse(dhProps.getProperty("LAST_DISPATCH_HISTORY") || "[]") || []; } catch (e) {}
    dhList.unshift({ run_id: runId || 0, dispatched_ms: Date.now(), inputs: inputs });
    dhProps.setProperty("LAST_DISPATCH_HISTORY", JSON.stringify(dhList.slice(0, 12)));
  } catch (e) {}

  return { ok: true, dispatched: true, run_id: runId, run_url: runUrl, inputs: inputs };
}

function toolUpdateVideoSchedule_(args) {
  var vid = String(args.video_id || "").trim();
  if (!vid) return { ok: false, error: "video_id is required." };
  try {
    var cur = ytJsonGet_("https://www.googleapis.com/youtube/v3/videos?part=status,snippet&id=" + encodeURIComponent(vid));
    if (!cur.items || cur.items.length === 0) return { ok: false, error: "Video not found: " + vid };
    var curItem = cur.items[0];
    var curSt = curItem.status || {};
    var curSnippet = curItem.snippet || {};
    var reqPub = String(args.publish_at || "").trim();
    var reqPriv = String(args.privacy_status || "").trim().toLowerCase();
    var reqPubNow = args.publish_now === true || String(args.publish_now || "").toLowerCase() === "true";
    var reqTitle = String(args.title || "").trim().slice(0, 100);

    if (reqTitle && reqTitle !== String(curSnippet.title || "").trim()) {
      var snipBody = {
        id: vid,
        snippet: {
          title: reqTitle,
          description: curSnippet.description || "",
          categoryId: curSnippet.categoryId || "28"
        }
      };
      if (curSnippet.tags && curSnippet.tags.length) snipBody.snippet.tags = curSnippet.tags;
      if (curSnippet.defaultLanguage) snipBody.snippet.defaultLanguage = curSnippet.defaultLanguage;
      if (curSnippet.defaultAudioLanguage) snipBody.snippet.defaultAudioLanguage = curSnippet.defaultAudioLanguage;
      ytJsonRequest_("put", "https://www.googleapis.com/youtube/v3/videos?part=snippet", snipBody);
    }

    var statusObj = {
      selfDeclaredMadeForKids: Boolean(curSt.selfDeclaredMadeForKids),
      embeddable: curSt.embeddable !== undefined ? Boolean(curSt.embeddable) : true,
      publicStatsViewable: curSt.publicStatsViewable !== undefined ? Boolean(curSt.publicStatsViewable) : true
    };
    if (curSt.containsSyntheticMedia) statusObj.containsSyntheticMedia = true;

    if (reqPubNow || reqPub.toLowerCase() === "now" || reqPriv === "public") {
      statusObj.privacyStatus = "public";
    } else if (reqPub) {
      statusObj.privacyStatus = "private";
      statusObj.publishAt = reqPub;
    } else {
      statusObj.privacyStatus = reqPriv || curSt.privacyStatus || "private";
      if (statusObj.privacyStatus === "private" && curSt.publishAt) statusObj.publishAt = curSt.publishAt;
    }

    var upd = ytJsonRequest_("put", "https://www.googleapis.com/youtube/v3/videos?part=status", {
      id: vid,
      status: statusObj
    });
    var outSt = upd.status || {};
    var effectivePriv = outSt.privacyStatus || statusObj.privacyStatus;
    return {
      ok: true,
      video_id: vid,
      url: "https://youtu.be/" + vid,
      title: reqTitle || curSnippet.title || "",
      privacy_status: effectivePriv,
      publish_at: outSt.publishAt || ""
    };
  } catch (err) {
    return { ok: false, error: "YouTube update failed: " + String(err && err.message ? err.message : err) };
  }
}

function toolCancelWorkflowRun_(args) {
  var headers = getGithubHeaders_(true);
  if (!headers) return { ok: false, needs_gh_pat: true, error: "GH_PAT missing." };
  var runId = Number(args.run_id || 0);
  if (!runId) return { ok: false, error: "run_id is required." };
  var repo = (PropertiesService.getScriptProperties().getProperty("GITHUB_REPO") || DEFAULT_GITHUB_REPO).trim();
  var resp = UrlFetchApp.fetch("https://api.github.com/repos/" + repo + "/actions/runs/" + runId + "/cancel", {
    method: "post",
    headers: headers,
    muteHttpExceptions: true
  });
  var code = resp.getResponseCode();
  return { ok: code >= 200 && code < 300, status_code: code, run_id: runId };
}

function toolDeleteTestVideo_(args) {
  var props = PropertiesService.getScriptProperties();
  var repo = (props.getProperty("GITHUB_REPO") || DEFAULT_GITHUB_REPO).trim();
  var ghHeaders = getGithubHeaders_(true);
  var rawContentsObj = null;
  var repoFeedArr = null;
  var urlFetchQuotaHit = false;
  try {
    var cfUrl = "https://api.github.com/repos/" + repo + "/contents/automation/notification_feed.json";
    var cfResp = UrlFetchApp.fetch(cfUrl, { headers: ghHeaders || { "Accept": "application/vnd.github+json" }, muteHttpExceptions: true });
    if (cfResp.getResponseCode() === 200) {
      rawContentsObj = JSON.parse(cfResp.getContentText());
      var decodedFeed = Utilities.newBlob(Utilities.base64Decode(rawContentsObj.content || "")).getDataAsString("UTF-8");
      var parsedArr = JSON.parse(decodedFeed);
      if (Array.isArray(parsedArr)) repoFeedArr = parsedArr;
    }
  } catch (e) {
    if (isUrlFetchQuotaError_(e)) urlFetchQuotaHit = true;
  }

  var feed = Array.isArray(repoFeedArr) ? repoFeedArr : fetchUnifiedNotificationFeed_();
  var testItems = feed.filter(function (it) {
    return it && ((it.metadata && (it.metadata.tg_file_id || it.metadata.preview_video_url)) || it.tg_file_id || it.preview_video_url || it.event === "test_video_ready" || it.event === "episode_dry_run");
  });

  var target = String((args && args.target) || "latest").trim().toLowerCase();
  var reqFid = String((args && (args.file_id || args.tg_file_id)) || "").trim();
  var reqFeedId = String((args && (args.feed_id || args.id)) || "").trim();
  var reqPurl = String((args && args.preview_video_url) || "").trim();
  var reqSlug = String((args && args.slug) || "").trim();
  var reqTitle = String((args && args.title) || "").trim().toLowerCase();
  var purgeAll = target === "all";

  var matches = [];
  if (reqFeedId) {
    matches = testItems.filter(function (it) { return it.id === reqFeedId; });
  } else if (reqFid) {
    matches = testItems.filter(function (it) {
      var f = String(it.tg_file_id || (it.metadata && it.metadata.tg_file_id) || "");
      return f === reqFid;
    });
  } else if (reqPurl) {
    matches = testItems.filter(function (it) {
      var p = String(it.preview_video_url || (it.metadata && it.metadata.preview_video_url) || "");
      return p === reqPurl;
    });
  } else if (reqSlug) {
    matches = testItems.filter(function (it) {
      return String((it.metadata && it.metadata.slug) || "") === reqSlug;
    });
  } else if (purgeAll) {
    matches = testItems;
  } else if (reqTitle) {
    matches = testItems.filter(function (it) {
      var t = String((it.metadata && it.metadata.title) || it.title || "").toLowerCase();
      return t.indexOf(reqTitle) !== -1;
    });
  } else {
    var readyOnly = testItems.filter(function (it) { return it.event === "test_video_ready" || it.tg_file_id || (it.metadata && it.metadata.tg_file_id) || (it.metadata && it.metadata.preview_video_url); });
    matches = readyOnly.length ? [readyOnly[0]] : (testItems.length ? [testItems[0]] : []);
  }

  if (matches.length === 0 && !purgeAll) {
    if (!reqFeedId && !reqFid && !reqPurl && !reqSlug) {
      return { ok: false, error: "No matching test preview video found." };
    }
  }

  var delKeys = [];
  var delSlugs = {};
  var delRunIds = {};
  var delRunNums = {};
  var delTitles = {};
  var deletedTitles = [];
  var pushDelKey = function (k) {
    if (k && delKeys.indexOf(String(k)) === -1) delKeys.push(String(k));
  };
  if (reqFeedId) pushDelKey(reqFeedId);
  if (reqFid) pushDelKey(reqFid);
  if (reqPurl) pushDelKey(reqPurl);
  if (reqSlug) {
    delSlugs[reqSlug] = true;
    pushDelKey("slug:" + reqSlug);
  }

  matches.forEach(function (m) {
    var md = m.metadata || {};
    if (m.id) pushDelKey(m.id);
    if (md.tg_file_id || m.tg_file_id) pushDelKey(md.tg_file_id || m.tg_file_id);
    if (md.tg_thumb_file_id || m.tg_thumb_file_id) pushDelKey(md.tg_thumb_file_id || m.tg_thumb_file_id);
    if (md.preview_video_url || m.preview_video_url) {
      var pv = String(md.preview_video_url || m.preview_video_url);
      pushDelKey(pv);
      var rm = pv.match(/-r(\d+)(?:\.mp4|-thumb\.jpg)/);
      if (rm && rm[1]) delRunNums[rm[1]] = true;
    }
    if (md.preview_thumb_url || m.preview_thumb_url) pushDelKey(md.preview_thumb_url || m.preview_thumb_url);
    if (md.slug) {
      delSlugs[String(md.slug)] = true;
      pushDelKey("slug:" + String(md.slug));
    }
    if (md.gh_run_id) {
      delRunIds[String(md.gh_run_id)] = true;
      pushDelKey("run:" + String(md.gh_run_id));
    }
    if (md.gh_run_number) delRunNums[String(md.gh_run_number)] = true;
    var dt = String(md.title || m.title || "Test Video");
    delTitles[dt] = true;
    if (m.event === "test_video_ready" || matches.length === 1) deletedTitles.push(dt);
  });
  if (deletedTitles.length === 0) deletedTitles = Object.keys(delTitles);

  var hasPublishedSlug = {};
  feed.forEach(function (it) {
    if (it && (it.event === "episode_scheduled" || it.event === "episode_published")) {
      var sl = String((it.metadata && it.metadata.slug) || "");
      if (sl) hasPublishedSlug[sl] = true;
    }
  });

  var isCompanionMatch = function (it) {
    if (!it) return false;
    var ev = String(it.event || "");
    if (ev === "episode_scheduled" || ev === "episode_published" || ev === "night_summary" || ev.indexOf("morning_") === 0) return false;
    var md = it.metadata || {};
    if (purgeAll && (ev === "test_video_ready" || ev === "episode_dry_run" || md.dry_run)) return true;
    if (it.id && delKeys.indexOf(String(it.id)) !== -1) return true;
    if (md.tg_file_id && delKeys.indexOf(String(md.tg_file_id)) !== -1) return true;
    if (md.preview_video_url && delKeys.indexOf(String(md.preview_video_url)) !== -1) return true;
    if (md.gh_run_id && delRunIds[String(md.gh_run_id)]) return true;
    var sl = String(md.slug || "");
    var tt = String(md.title || it.title || "");
    if ((ev === "test_video_ready" || ev === "episode_dry_run") && ((sl && delSlugs[sl]) || (tt && delTitles[tt]))) return true;
    if (ev === "episode_started" && (md.dry_run || (sl && delSlugs[sl] && !hasPublishedSlug[sl]))) return true;
    return false;
  };

  var purgedRows = feed.filter(isCompanionMatch);
  purgedRows.forEach(function (pr) {
    if (pr && pr.id) pushDelKey(pr.id);
    var pmd = (pr && pr.metadata) || {};
    if (pmd.gh_run_id) {
      delRunIds[String(pmd.gh_run_id)] = true;
      pushDelKey("run:" + String(pmd.gh_run_id));
    }
    if (pmd.gh_run_number) delRunNums[String(pmd.gh_run_number)] = true;
  });

  var botTok = (props.getProperty("TELEGRAM_BOT_TOKEN") || "").trim();
  var allowedChats = (props.getProperty("ALLOWED_CHAT_ID") || "").split(",").map(function (s) { return s.trim(); }).filter(Boolean);
  var tgDeleted = 0;
  var tgMsgMap = {};
  if (args && (args.tg_message_id || args.message_id)) {
    tgMsgMap[String(args.tg_message_id || args.message_id)] = true;
  }
  matches.concat(purgedRows).forEach(function (rowObj) {
    var md = (rowObj && rowObj.metadata) || {};
    var singleMid = String(md.tg_message_id || rowObj.tg_message_id || "").trim();
    if (singleMid) tgMsgMap[singleMid] = true;
    ["tg_message_ids", "tg_thumb_message_ids"].forEach(function (lk) {
      if (Array.isArray(md[lk])) md[lk].forEach(function (mv) { if (mv) tgMsgMap[String(mv)] = true; });
    });
  });

  if (botTok && allowedChats.length > 0) {
    Object.keys(tgMsgMap).forEach(function (midStr) {
      var nMid = Number(midStr);
      if (!nMid) return;
      allowedChats.forEach(function (cid) {
        try {
          var dr = UrlFetchApp.fetch("https://api.telegram.org/bot" + botTok + "/deleteMessage", {
            method: "post",
            contentType: "application/json",
            payload: JSON.stringify({ chat_id: cid, message_id: nMid }),
            muteHttpExceptions: true
          });
          if (dr.getResponseCode() === 200) tgDeleted += 1;
        } catch (e) {}
      });
    });
  }

  var ghAssetsDeleted = 0;
  var ghArtifactsDeleted = 0;
  if (ghHeaders) {
    var assetMap = {};
    var urlNames = {};
    matches.concat(purgedRows).forEach(function (m) {
      var md = (m && m.metadata) || {};
      ["gh_video_asset_id", "gh_thumb_asset_id"].forEach(function (ak) {
        var aid = String(md[ak] || m[ak] || "").trim();
        if (aid) assetMap[aid] = true;
      });
      var pu = String(md.preview_video_url || m.preview_video_url || "");
      var tu = String(md.preview_thumb_url || m.preview_thumb_url || "");
      [pu, tu].forEach(function (u) {
        if (u) {
          var b = u.split("?")[0].split("/").pop();
          if (b) urlNames[b] = true;
        }
      });
    });
    try {
      var relResp = UrlFetchApp.fetch("https://api.github.com/repos/" + repo + "/releases/tags/test-previews", { headers: ghHeaders, muteHttpExceptions: true });
      if (relResp.getResponseCode() === 200) {
        var assets = JSON.parse(relResp.getContentText()).assets || [];
        assets.forEach(function (a) {
          var aname = String((a && a.name) || "");
          var aid = String((a && a.id) || "");
          if (!aid) return;
          var slugHit = Object.keys(delSlugs).some(function (sl) { return sl && aname.indexOf(sl) !== -1; });
          if (purgeAll || urlNames[aname] || slugHit) assetMap[aid] = true;
        });
      }
    } catch (e) {}
    Object.keys(assetMap).forEach(function (aid) {
      try {
        var ad = UrlFetchApp.fetch("https://api.github.com/repos/" + repo + "/releases/assets/" + encodeURIComponent(aid), {
          method: "delete",
          headers: ghHeaders,
          muteHttpExceptions: true
        });
        if (ad.getResponseCode() >= 200 && ad.getResponseCode() < 300) ghAssetsDeleted += 1;
      } catch (e) {}
    });

    try {
      var artResp = UrlFetchApp.fetch("https://api.github.com/repos/" + repo + "/actions/artifacts?per_page=100", { headers: ghHeaders, muteHttpExceptions: true });
      if (artResp.getResponseCode() === 200) {
        var arts = JSON.parse(artResp.getContentText()).artifacts || [];
        arts.forEach(function (art) {
          var aname = String((art && art.name) || "");
          if (aname.indexOf("produced-video-") !== 0) return;
          var rId = String((art.workflow_run && art.workflow_run.id) || "");
          var rNum = aname.replace("produced-video-", "");
          if (purgeAll || (rId && delRunIds[rId]) || (rNum && delRunNums[rNum])) {
            try {
              var adr = UrlFetchApp.fetch("https://api.github.com/repos/" + repo + "/actions/artifacts/" + encodeURIComponent(String(art.id)), {
                method: "delete",
                headers: ghHeaders,
                muteHttpExceptions: true
              });
              if (adr.getResponseCode() >= 200 && adr.getResponseCode() < 300) ghArtifactsDeleted += 1;
            } catch (e) {}
          }
        });
      }
    } catch (e) {}
  }

  addDeletedTestVideoKeys_(delKeys);
  var deletedMapNow = getDeletedTestVideoSet_();
  scrubDeletedFromSnapshots_(deletedMapNow);

  var ghSynced = false;
  try {
    if (ghHeaders) {
      if (!rawContentsObj || !Array.isArray(repoFeedArr)) {
        var getFeedResp = UrlFetchApp.fetch("https://api.github.com/repos/" + repo + "/contents/automation/notification_feed.json", {
          headers: ghHeaders,
          muteHttpExceptions: true
        });
        if (getFeedResp.getResponseCode() === 200) {
          rawContentsObj = JSON.parse(getFeedResp.getContentText());
          var decoded2 = Utilities.newBlob(Utilities.base64Decode(rawContentsObj.content || "")).getDataAsString("UTF-8");
          var parsed2 = JSON.parse(decoded2);
          if (Array.isArray(parsed2)) repoFeedArr = parsed2;
        }
      }
      if (rawContentsObj && Array.isArray(repoFeedArr)) {
        var filtered = repoFeedArr.filter(function (it) {
          return !isCompanionMatch(it) && !isNotificationDeleted_(it, deletedMapNow);
        });
        var updResp = UrlFetchApp.fetch("https://api.github.com/repos/" + repo + "/contents/automation/notification_feed.json", {
          method: "put",
          headers: ghHeaders,
          contentType: "application/json",
          payload: JSON.stringify({
            message: "Purge deleted test video, metadata, and thumbnail from repository feed",
            content: Utilities.base64Encode(Utilities.newBlob(JSON.stringify(filtered, null, 2) + "\n").getBytes()),
            sha: rawContentsObj.sha
          }),
          muteHttpExceptions: true
        });
        ghSynced = updResp.getResponseCode() >= 200 && updResp.getResponseCode() < 300;
      }
    }
  } catch (e) {
    if (isUrlFetchQuotaError_(e)) urlFetchQuotaHit = true;
  }

  invalidateStudioCaches_();
  appendWebActivityLog_("Test Video Purged", deletedTitles.join(", "), "test_video_deleted");
  return {
    ok: true,
    partial_quota: urlFetchQuotaHit || !ghSynced,
    quota_urlfetch_exceeded: urlFetchQuotaHit,
    deleted_count: deletedTitles.length,
    purged_feed_rows: purgedRows.length,
    deleted_titles: deletedTitles,
    telegram_messages_deleted: tgDeleted,
    github_release_assets_deleted: ghAssetsDeleted,
    github_artifacts_deleted: ghArtifactsDeleted,
    github_feed_synced: ghSynced
  };
}

function stripEmojis_(text) {
  return String(text || "").replace(/[\u2600-\u27BF\uFE0F]|[\uD83C-\uDBFF][\uDC00-\uDFFF]/g, "");
}

function markdownToTelegramHtml_(text) {
  var escaped = String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  escaped = escaped.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
  escaped = escaped.replace(/\*([^*]+)\*/g, "<b>$1</b>");
  escaped = escaped.replace(/`([^`]+)`/g, "<code>$1</code>");
  return escaped;
}

function sendTelegramMessage_(token, chatId, text) {
  var url = "https://api.telegram.org/bot" + token + "/sendMessage";
  var htmlBody = markdownToTelegramHtml_(text);
  var lastOk = false;
  var lastCode = 0;
  var lastErr = "";
  for (var i = 0; i < htmlBody.length; i += 3900) {
    var chunk = htmlBody.slice(i, i + 3900);
    var resp = UrlFetchApp.fetch(url, {
      method: "post",
      contentType: "application/json",
      payload: JSON.stringify({ chat_id: chatId, text: chunk, parse_mode: "HTML", disable_web_page_preview: true }),
      muteHttpExceptions: true
    });
    lastCode = resp.getResponseCode();
    if (lastCode >= 200 && lastCode < 300) {
      lastOk = true;
    } else {
      lastErr = resp.getContentText().slice(0, 160);
      console.error("TG_SEND_HTML_ERR " + lastCode + " " + lastErr);
      var r2 = UrlFetchApp.fetch(url, {
        method: "post",
        contentType: "application/json",
        payload: JSON.stringify({ chat_id: chatId, text: String(text).slice(0, 4000), disable_web_page_preview: true }),
        muteHttpExceptions: true
      });
      lastCode = r2.getResponseCode();
      lastOk = lastCode >= 200 && lastCode < 300;
      if (!lastOk) {
        lastErr = r2.getContentText().slice(0, 160);
        console.error("TG_SEND_PLAIN_ERR " + lastCode + " " + lastErr);
      }
      break;
    }
  }
  return { ok: lastOk, code: lastCode, err: lastErr };
}
