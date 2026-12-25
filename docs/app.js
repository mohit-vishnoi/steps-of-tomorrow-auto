/* Steps of Tomorrow — Pro Studio Multi-Page Controller (Light/Dark + Modals + TalkBack/NVDA Ready) */

const PORTAL_API_URL = "https://script.google.com/macros/s/AKfycbwzEZjWLDEgq_Yu5knX8-CsQPbpY7PCkaR1fCKvsQHkv7Qjgnc-FGgqee80wVeuwys1/exec";
const STORAGE_TOKEN_KEY = "sot_portal_session_token";
const STORAGE_EMAIL_KEY = "sot_portal_user_email";
const SESSION_SNAP_KEY = "sot_portal_snapshot_v3";
const STORAGE_CHAT_KEY = "sot_portal_chat_v2";
const STORAGE_THEME_KEY = "sot_portal_theme";
const STORAGE_DENSITY_KEY = "sot_portal_density";
const STORAGE_PREFS_KEY = "sot_portal_prefs_v1";

const DEFAULT_AI_GREETING =
  'Hello! Ask any question about your YouTube channel, Analytics, or automation workflow, or give commands like "Create a test Short", "Delete the latest test video", or "Force publish a Short immediately." I always reply in the language you write in.';

const state = {
  page: document.body.dataset.page || "overview",
  token: localStorage.getItem(STORAGE_TOKEN_KEY) || "",
  email: localStorage.getItem(STORAGE_EMAIL_KEY) || "",
  pendingEmail: "",
  resetRequested: false,
  snapshot: null,
  pollTimer: null,
  videoBlobCache: {},
  thumbCache: {},
  videoViewMode: "grid",
  modalOpener: null,
  modalKeyHandler: null
};

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(raw) {
  return String(raw == null ? "" : raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatSimpleMarkdown(raw) {
  const esc = escapeHtml(raw);
  return esc
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener" style="color:var(--accent)">$1</a>');
}

function announce(msg, assertive = false) {
  const el = $(assertive ? "sr-alert" : "sr-announcer");
  if (!el || !msg) return;
  el.textContent = "";
  setTimeout(() => {
    el.textContent = msg;
  }, 45);
}

function setAlertBox(el, msg, isError = false) {
  if (!el) return;
  if (!msg) {
    el.classList.add("hidden");
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.innerHTML = formatSimpleMarkdown(msg);
  el.className = `alert-box ${isError ? "alert-error" : "alert-ok"}`;
  el.hidden = false;
  announce(msg, isError);
}

function getThumbUrl(v) {
  if (v && v.thumbnail_url) return v.thumbnail_url;
  if (v && v.video_id) return `https://i.ytimg.com/vi/${encodeURIComponent(v.video_id)}/mqdefault.jpg`;
  return "";
}

/* ==================== THEME & PREFERENCES ==================== */

function getCurrentTheme() {
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

function applyTheme(theme, persist = true) {
  const next = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  if (persist) {
    try { localStorage.setItem(STORAGE_THEME_KEY, next); } catch {}
  }
  document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    const isLight = next === "light";
    btn.textContent = isLight ? "Dark Mode" : "Light Mode";
    btn.setAttribute("aria-pressed", isLight ? "true" : "false");
    btn.setAttribute("aria-label", isLight ? "Switch to Dark Mode" : "Switch to Light Mode");
  });
  if ($("set-theme")) $("set-theme").value = next;
}

function applyDensity(density, persist = true) {
  const next = density === "compact" ? "compact" : "spacious";
  document.documentElement.setAttribute("data-density", next);
  if (persist) {
    try { localStorage.setItem(STORAGE_DENSITY_KEY, next); } catch {}
  }
  if ($("set-density")) $("set-density").value = next;
}

function getLocalPrefs() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_PREFS_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function applyPrefsToControls(prefs) {
  if (!prefs) return;
  try { localStorage.setItem(STORAGE_PREFS_KEY, JSON.stringify(prefs)); } catch {}
  if (prefs.theme) applyTheme(prefs.theme, true);
  if (prefs.density) applyDensity(prefs.density, true);

  if ($("set-video-type") && prefs.default_video_type) $("set-video-type").value = prefs.default_video_type;
  if ($("set-publish-mode") && prefs.default_publish_mode) $("set-publish-mode").value = prefs.default_publish_mode;
  if ($("set-notify-lang") && prefs.default_notify_lang) $("set-notify-lang").value = prefs.default_notify_lang;
  if ($("set-refresh-sec") && prefs.refresh_interval_sec !== undefined) $("set-refresh-sec").value = String(prefs.refresh_interval_sec);

  if ($("ctrl-video-type") && prefs.default_video_type) $("ctrl-video-type").value = prefs.default_video_type;
  if ($("ctrl-publish-mode") && prefs.default_publish_mode) {
    $("ctrl-publish-mode").value = prefs.default_publish_mode;
    const isCustom = prefs.default_publish_mode === "custom";
    if ($("ctrl-custom-time-wrap")) {
      $("ctrl-custom-time-wrap").classList.toggle("hidden", !isCustom);
      $("ctrl-custom-time-wrap").hidden = !isCustom;
    }
  }
  if ($("ctrl-notify-lang") && prefs.default_notify_lang) $("ctrl-notify-lang").value = prefs.default_notify_lang;
}

/* ==================== ACCESSIBLE ARIA MODAL ENGINE ==================== */

function setBackgroundInert(isInert) {
  const portal = $("portal-view");
  const auth = $("auth-view");
  [portal, auth].forEach((el) => {
    if (!el || el.hidden) return;
    el.inert = Boolean(isInert);
    if (isInert) el.setAttribute("aria-hidden", "true");
    else el.removeAttribute("aria-hidden");
  });
}

function closeModal() {
  const root = $("modal-root");
  if (!root) return;
  const vid = root.querySelector("video");
  if (vid) {
    try { vid.pause(); } catch {}
  }
  if (state.modalKeyHandler) {
    document.removeEventListener("keydown", state.modalKeyHandler);
    state.modalKeyHandler = null;
  }
  root.innerHTML = "";
  setBackgroundInert(false);
  if (state.modalOpener && typeof state.modalOpener.focus === "function") {
    try { state.modalOpener.focus(); } catch {}
  }
  state.modalOpener = null;
}

function openAccessibleModal({ title, bodyHtml, footerHtml = "", openerEl = null, onMount = null }) {
  const root = $("modal-root");
  if (!root) return;
  closeModal();
  state.modalOpener = openerEl || document.activeElement;
  setBackgroundInert(true);

  root.innerHTML = `
    <div class="modal-backdrop" id="active-modal-backdrop">
      <div class="modal-dialog" id="active-modal-dialog" role="dialog" aria-modal="true" aria-labelledby="active-modal-title">
        <div class="modal-header">
          <h2 id="active-modal-title" class="modal-title" tabindex="-1">${escapeHtml(title)}</h2>
          <button type="button" id="active-modal-close-x" class="btn btn-ghost btn-sm" aria-label="Close dialog">Close</button>
        </div>
        <div class="modal-body" id="active-modal-body">${bodyHtml}</div>
        ${footerHtml ? `<div class="modal-footer" id="active-modal-footer">${footerHtml}</div>` : ""}
      </div>
    </div>`;

  const dialog = $("active-modal-dialog");
  const backdrop = $("active-modal-backdrop");
  $("active-modal-close-x").addEventListener("click", closeModal);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) closeModal();
  });

  state.modalKeyHandler = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeModal();
      return;
    }
    if (e.key === "Tab") {
      const focusables = Array.from(
        dialog.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]')
      );
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === $("active-modal-title"))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  document.addEventListener("keydown", state.modalKeyHandler);

  if (typeof onMount === "function") onMount(dialog);
  $("active-modal-title").focus();
}

/* ==================== BACKEND CLIENT ==================== */

async function callBackend(action, extra = {}) {
  const resp = await fetch(PORTAL_API_URL, {
    method: "POST",
    body: JSON.stringify({ action, token: state.token, ...extra })
  });
  const text = await resp.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Unexpected backend response (HTTP ${resp.status}).`);
  }
  if (data && data.auth_required) {
    clearSession();
    redirectToAuth("Session expired. Please sign in again.");
    throw new Error(data.error || "Session expired.");
  }
  if (!data || !data.ok) {
    throw new Error((data && data.error) || "Request failed.");
  }
  return data;
}

function saveSession(token, email) {
  state.token = token;
  state.email = email;
  localStorage.setItem(STORAGE_TOKEN_KEY, token);
  localStorage.setItem(STORAGE_EMAIL_KEY, email);
}

function clearSession() {
  state.token = "";
  state.email = "";
  localStorage.removeItem(STORAGE_TOKEN_KEY);
  localStorage.removeItem(STORAGE_EMAIL_KEY);
  sessionStorage.removeItem(SESSION_SNAP_KEY);
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function redirectToAuth(alertMsg = "") {
  if (state.page !== "overview") {
    window.location.replace("./index.html");
    return;
  }
  showAuthView(alertMsg);
}

/* ==================== AUTH VIEW ==================== */

function switchAuthMode(mode) {
  const forms = {
    login: $("login-form"),
    signup: $("signup-form"),
    verify: $("verify-form"),
    reset: $("reset-form")
  };
  Object.entries(forms).forEach(([k, formEl]) => {
    if (!formEl) return;
    const on = k === mode;
    formEl.classList.toggle("hidden", !on);
    formEl.hidden = !on;
  });

  document.querySelectorAll("[data-auth-tab]").forEach((btn) => {
    const active = btn.dataset.authTab === mode || (mode === "verify" && btn.dataset.authTab === "signup");
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function showAuthView(alertMsg = "", isError = false) {
  const authView = $("auth-view");
  const portalView = $("portal-view");
  if (!authView) {
    window.location.replace("./index.html");
    return;
  }
  if (portalView) {
    portalView.classList.add("hidden");
    portalView.hidden = true;
  }
  authView.classList.remove("hidden");
  authView.hidden = false;
  switchAuthMode("login");
  setAlertBox($("auth-alert"), alertMsg, isError);
}

function showPortalShell() {
  const authView = $("auth-view");
  if (authView) {
    authView.classList.add("hidden");
    authView.hidden = true;
  }
  const portalView = $("portal-view");
  if (portalView) {
    portalView.classList.remove("hidden");
    portalView.hidden = false;
  }
  if ($("sidebar-user-email") && state.email) {
    $("sidebar-user-email").textContent = state.email;
  }
  if ($("settings-account-email") && state.email) {
    $("settings-account-email").textContent = `Signed in as ${state.email}`;
  }

  applyPrefsToControls(getLocalPrefs());

  try {
    const cachedRaw = sessionStorage.getItem(SESSION_SNAP_KEY);
    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw);
      if (cached && cached.ok) renderPageFromSnapshot(cached);
    }
  } catch {}

  if (state.page === "assistant") {
    renderStoredChatLog();
  }
  refreshDashboard(Boolean(state.snapshot));
}

/* ==================== SHARED CHROME & POLLING ==================== */

function renderSharedChrome(snap) {
  state.snapshot = snap;
  try { sessionStorage.setItem(SESSION_SNAP_KEY, JSON.stringify(snap)); } catch {}
  if (snap.portal_prefs) applyPrefsToControls(snap.portal_prefs);

  const ch = snap.channel || {};
  const sd = snap.schedule_decision || {};
  const wf = snap.workflow || {};

  if ($("sidebar-channel-name")) $("sidebar-channel-name").textContent = ch.title || "Steps of Tomorrow";
  if ($("sidebar-user-email") && (snap.email || state.email)) $("sidebar-user-email").textContent = snap.email || state.email;
  if ($("settings-account-email") && (snap.email || state.email)) $("settings-account-email").textContent = `Signed in as ${snap.email || state.email}`;

  const pill = $("today-status-pill");
  if (pill) {
    if (sd.will_produce_today) {
      const fmts = (sd.formats_needed_today || []).join(" + ").toUpperCase() || "SHORT";
      pill.textContent = `Producing today (${fmts})`;
      pill.className = "pill pill-warn";
    } else {
      pill.textContent = "Today covered";
      pill.className = "pill pill-ok";
    }
  }

  renderLiveJobBanner(wf.workflow_runs || []);
}

function renderLiveJobBanner(runs) {
  const banner = $("live-job-banner");
  const prefs = getLocalPrefs();
  const baseInterval = Number(prefs.refresh_interval_sec !== undefined ? prefs.refresh_interval_sec : 30) * 1000;
  const activeRun = (runs || []).find((r) => r.status === "in_progress" || r.status === "queued");

  if (!banner) {
    if (baseInterval > 0) scheduleRefresh(activeRun ? 8000 : baseInterval);
    return;
  }
  if (!activeRun) {
    banner.classList.add("hidden");
    banner.hidden = true;
    if (baseInterval > 0) scheduleRefresh(baseInterval);
    else if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
    return;
  }
  banner.classList.remove("hidden");
  banner.hidden = false;
  $("live-job-title-text").textContent =
    activeRun.status === "queued"
      ? `Workflow run #${activeRun.id} queued`
      : `Workflow run #${activeRun.id} running`;
  const stepTxt = activeRun.active_step ? `Stage: ${activeRun.active_step}` : "GitHub Actions";
  $("live-job-detail").textContent = `${stepTxt} · Started: ${activeRun.created_ist || ""}`;
  $("live-job-link").href = activeRun.url || "#";
  const pct = activeRun.status === "queued" ? 18 : 65;
  $("live-job-bar").style.width = `${pct}%`;
  $("live-job-progressbar").setAttribute("aria-valuenow", String(pct));
  $("live-job-cancel-btn").onclick = () => cancelWorkflowRun(activeRun.id);
  scheduleRefresh(8000);
}

function scheduleRefresh(intervalMs) {
  if (state.pollTimer) clearInterval(state.pollTimer);
  if (!intervalMs || intervalMs <= 0) return;
  state.pollTimer = setInterval(() => {
    const portal = $("portal-view");
    if (state.token && portal && !portal.hidden) {
      refreshDashboard(true);
    }
  }, intervalMs);
}

/* ==================== PAGE RENDERERS ==================== */

function renderPageFromSnapshot(snap) {
  renderSharedChrome(snap);
  if (state.page === "overview") renderOverviewPage(snap);
  else if (state.page === "videos") renderVideosPage(snap);
  else if (state.page === "analytics") renderAnalyticsPage(snap);
  else if (state.page === "activity") renderActivityPage(snap);
  else if (state.page === "settings") renderConfigStatus(snap.config_status || {});
}

function buildYouTubeCardHtml(v) {
  const isPrivate = v.privacy !== "public";
  const badge = isPrivate ? "pill-warn" : "pill-ok";
  const thumb = getThumbUrl(v);
  const timeTxt = v.scheduled_publish_ist || v.published_ist || "-";
  return `
    <div class="video-card">
      <div class="thumb-wrap">
        <img src="${escapeHtml(thumb)}" alt="Thumbnail for ${escapeHtml(v.title)}" class="thumb-img" loading="lazy" />
        <span class="thumb-badge">${escapeHtml(String(v.format || "").toUpperCase())} · ${Number(v.duration_sec || 0)}s</span>
      </div>
      <div class="video-card-body">
        <h3 class="video-card-title">${escapeHtml(v.title)}</h3>
        <div class="row-wrap" style="justify-content:space-between">
          <span class="pill ${badge}">${escapeHtml(v.privacy || "scheduled")}</span>
          <span class="muted tiny">${Number(v.views || 0).toLocaleString()} views · ${Number(v.likes || 0)} likes</span>
        </div>
        <p class="muted tiny" style="margin:0">${escapeHtml(timeTxt)}</p>
        <div class="video-card-actions">
          <button type="button" class="btn btn-secondary btn-sm manage-yt-btn" data-vid="${escapeHtml(v.video_id)}">Manage</button>
          <a href="${escapeHtml(v.url)}" target="_blank" rel="noopener" class="btn btn-ghost btn-sm" aria-label="Watch ${escapeHtml(v.title)} on YouTube">Open</a>
        </div>
      </div>
    </div>`;
}

function bindManageVideoButtons(container) {
  if (!container || !state.snapshot) return;
  container.querySelectorAll(".manage-yt-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const vid = btn.dataset.vid;
      const v = (state.snapshot.videos || []).find((x) => x.video_id === vid);
      if (v) openManageYouTubeModal(v, btn);
    });
  });
}

function renderOverviewPage(snap) {
  const ch = snap.channel || {};
  const sd = snap.schedule_decision || {};
  const an = snap.analytics || {};

  $("kpi-channel").textContent = `${Number(ch.subscribers || 0).toLocaleString()} subs · ${Number(ch.views || 0).toLocaleString()} views`;
  $("kpi-channel-sub").textContent = `${Number(ch.video_count || 0)} videos (${ch.custom_url || "@stepsoftomorrow"})`;

  if (sd.will_produce_today) {
    const fmts = (sd.formats_needed_today || []).join(" + ").toUpperCase() || "SHORT";
    $("kpi-today-decision").textContent = `Yes — ${fmts}`;
    $("kpi-today-sub").textContent = `Not scheduled yet for ${sd.today_ist}`;
    $("overview-hero-title").textContent = `New ${fmts} Needed Today (${sd.today_ist})`;
    $("overview-hero-desc").textContent = "Automation will create and schedule today's video automatically, or you can launch one now.";
  } else {
    $("kpi-today-decision").textContent = "Covered today";
    const schedUntil = sd.scheduled_until ? `Scheduled through ${sd.scheduled_until}` : "Covered today";
    $("kpi-today-sub").textContent = schedUntil;
    $("overview-hero-title").textContent = `Today (${sd.today_ist}) Is Covered`;
    $("overview-hero-desc").textContent = `${schedUntil}. Create a custom bonus video or test preview anytime.`;
  }

  if (an.available && an.summary_28d) {
    const s28 = an.summary_28d;
    const hrs = (Number(s28.estimatedMinutesWatched || 0) / 60).toFixed(1);
    const ret = Number(s28.averageViewPercentage || 0).toFixed(1);
    $("kpi-analytics").textContent = `${Number(s28.views || 0).toLocaleString()} views · ${hrs}h`;
    $("kpi-analytics-sub").textContent = `${ret}% retention · +${Number(s28.subscribersGained || 0)} subs`;
  } else {
    $("kpi-analytics").textContent = "Pending";
    $("kpi-analytics-sub").textContent = an.error ? String(an.error).slice(0, 75) : "Unavailable";
  }

  const grid = $("overview-videos-grid");
  const recent4 = (snap.videos || []).slice(0, 4);
  if (!recent4.length) {
    grid.innerHTML = `<p class="muted small">No channel videos found yet.</p>`;
  } else {
    grid.innerHTML = recent4.map(buildYouTubeCardHtml).join("");
    bindManageVideoButtons(grid);
  }
}

/* ==================== VIDEOS, CHUNKED PLAYER & MODALS ==================== */

function renderVideosPage(snap) {
  renderTestVideosList(snap.notifications || []);
  renderFilteredYouTubeVideos();
}

function hydrateTestThumbnails(notifications) {
  (notifications || []).forEach(async (item) => {
    const tId = item && item.metadata && item.metadata.tg_thumb_file_id;
    const fId = item && item.metadata && item.metadata.tg_file_id;
    if (!tId || !fId) return;
    if (state.thumbCache[tId]) {
      const img = document.querySelector(`[data-test-thumb="${CSS.escape(fId)}"]`);
      if (img) img.outerHTML = `<img src="${escapeHtml(state.thumbCache[tId])}" alt="Test preview thumbnail" class="thumb-img" />`;
      return;
    }
    try {
      const res = await callBackend("get_test_thumb", { thumb_file_id: tId });
      if (res.data_url) {
        state.thumbCache[tId] = res.data_url;
        const img = document.querySelector(`[data-test-thumb="${CSS.escape(fId)}"]`);
        if (img) img.outerHTML = `<img src="${escapeHtml(res.data_url)}" alt="Test preview thumbnail" class="thumb-img" />`;
      }
    } catch {}
  });
}

function renderTestVideosList(notifications) {
  const container = $("test-videos-list");
  if (!container) return;
  const testItems = (notifications || []).filter((n) => n && n.metadata && n.metadata.tg_file_id);
  const delAllBtn = $("delete-all-tests-btn");
  if (delAllBtn) {
    delAllBtn.classList.toggle("hidden", testItems.length === 0);
    delAllBtn.hidden = testItems.length === 0;
  }

  if (!testItems.length) {
    container.innerHTML = `<div class="card card-pad muted small">No test MP4 previews recorded. Generate one from Create Video or AI Assistant.</div>`;
    return;
  }

  container.innerHTML = testItems
    .map((item) => {
      const meta = item.metadata || {};
      const title = meta.title || item.title || "Test Video";
      const fileId = meta.tg_file_id;
      const thumbId = meta.tg_thumb_file_id || "";
      const thumbMarkup = thumbId && state.thumbCache[thumbId]
        ? `<img src="${escapeHtml(state.thumbCache[thumbId])}" alt="Thumbnail for ${escapeHtml(title)}" class="thumb-img" />`
        : `<div class="thumb-poster-fallback" data-test-thumb="${escapeHtml(fileId)}"><span>MP4 Test Preview</span><span class="tiny" style="opacity:0.75">Ready to play</span></div>`;

      return `
      <div class="video-card">
        <div class="thumb-wrap">
          ${thumbMarkup}
          <span class="thumb-badge">TEST MP4</span>
        </div>
        <div class="video-card-body">
          <h3 class="video-card-title">${escapeHtml(title)}</h3>
          <p class="muted tiny" style="margin:0">${escapeHtml(item.timestamp_ist || "")}</p>
          <div class="video-card-actions">
            <button type="button" class="btn btn-primary btn-sm play-test-btn"
              data-file-id="${escapeHtml(fileId)}"
              data-title="${escapeHtml(title)}">
              Watch Preview
            </button>
            <button type="button" class="btn btn-danger btn-sm del-test-btn"
              data-file-id="${escapeHtml(fileId)}"
              data-feed-id="${escapeHtml(item.id || "")}"
              data-title="${escapeHtml(title)}">
              Delete
            </button>
          </div>
        </div>
      </div>`;
    })
    .join("");

  container.querySelectorAll(".play-test-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      openVideoPlayerModal(btn.dataset.fileId, btn.dataset.title, btn);
    });
  });

  container.querySelectorAll(".del-test-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      openDeleteTestModal(
        { target: "specific", fileId: btn.dataset.fileId, feedId: btn.dataset.feedId, title: btn.dataset.title },
        btn
      );
    });
  });

  hydrateTestThumbnails(testItems);
}

async function fetchTestVideoBlobChunked(fileId, onProgress) {
  if (state.videoBlobCache[fileId]) return state.videoBlobCache[fileId];
  const chunks = [];
  let offset = 0;
  let totalBytes = 0;

  for (let i = 0; i < 20; i += 1) {
    const res = await callBackend("get_test_video", {
      file_id: fileId,
      offset,
      chunk_size: 1800000
    });
    if (res.total_bytes) totalBytes = Number(res.total_bytes);
    const b64 = res.base64 || "";
    if (b64) {
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k += 1) arr[k] = bin.charCodeAt(k);
      chunks.push(arr);
    }
    offset = Number(res.next_offset || offset);
    if (typeof onProgress === "function") {
      const pct = totalBytes > 0 ? Math.min(100, Math.round((offset / totalBytes) * 100)) : 50;
      onProgress(pct, offset, totalBytes);
    }
    if (res.eof || !b64) break;
  }

  const blob = new Blob(chunks, { type: "video/mp4" });
  const blobUrl = URL.createObjectURL(blob);
  state.videoBlobCache[fileId] = blobUrl;
  return blobUrl;
}

function openVideoPlayerModal(fileId, title, openerEl) {
  openAccessibleModal({
    title: title || "Test Video Preview",
    openerEl,
    bodyHtml: `
      <div id="modal-player-status" class="alert-box alert-ok" role="status">Loading MP4 stream cleanly... 0%</div>
      <div class="progress-track" id="modal-player-prog-wrap">
        <div id="modal-player-prog-bar" class="progress-fill" style="width: 5%"></div>
      </div>
      <video id="modal-video-el" controls playsinline class="video-player hidden" hidden aria-label="Test preview video player"></video>`,
    footerHtml: `
      <a id="modal-download-mp4" href="#" download="steps-of-tomorrow-preview.mp4" class="btn btn-secondary btn-sm hidden" hidden>Download MP4</a>
      <button type="button" id="modal-delete-from-player" class="btn btn-danger btn-sm">Delete Preview</button>
      <button type="button" id="modal-player-done" class="btn btn-primary btn-sm">Close</button>`,
    onMount: async () => {
      $("modal-player-done").addEventListener("click", closeModal);
      $("modal-delete-from-player").addEventListener("click", () => {
        openDeleteTestModal({ target: "specific", fileId, title }, openerEl);
      });
      const statusBox = $("modal-player-status");
      const bar = $("modal-player-prog-bar");
      const progWrap = $("modal-player-prog-wrap");
      const vidEl = $("modal-video-el");
      const dlEl = $("modal-download-mp4");
      try {
        const blobUrl = await fetchTestVideoBlobChunked(fileId, (pct) => {
          if (statusBox) statusBox.textContent = `Loading preview stream... ${pct}%`;
          if (bar) bar.style.width = `${Math.max(8, pct)}%`;
        });
        if (!document.body.contains(vidEl)) return;
        statusBox.classList.add("hidden");
        statusBox.hidden = true;
        progWrap.classList.add("hidden");
        progWrap.hidden = true;
        vidEl.classList.remove("hidden");
        vidEl.hidden = false;
        vidEl.src = blobUrl;
        dlEl.href = blobUrl;
        dlEl.classList.remove("hidden");
        dlEl.hidden = false;
        announce(`Preview ready to play: ${title}`);
        vidEl.play().catch(() => {});
      } catch (err) {
        if (statusBox) {
          statusBox.textContent = err.message;
          statusBox.className = "alert-box alert-error";
        }
        announce(`Video failed to load: ${err.message}`, true);
      }
    }
  });
}

function openDeleteTestModal({ target, fileId = "", feedId = "", title = "Test Preview" }, openerEl) {
  const isAll = target === "all";
  openAccessibleModal({
    title: isAll ? "Delete All Test Previews?" : "Delete Test Preview?",
    openerEl,
    bodyHtml: `
      <p style="margin:0">${
        isAll
          ? "This removes every test MP4 preview from the Website Player and Telegram chat feed."
          : `Delete <strong>${escapeHtml(title)}</strong> from the Website Player and Telegram chat?`
      }</p>
      <div id="modal-del-alert" class="alert-box hidden" hidden role="alert"></div>`,
    footerHtml: `
      <button type="button" id="modal-del-cancel" class="btn btn-secondary btn-sm">Cancel</button>
      <button type="button" id="modal-del-confirm" class="btn btn-danger btn-sm">Delete Permanently</button>`,
    onMount: () => {
      $("modal-del-cancel").addEventListener("click", closeModal);
      const confirmBtn = $("modal-del-confirm");
      confirmBtn.addEventListener("click", async () => {
        confirmBtn.disabled = true;
        confirmBtn.textContent = "Deleting...";
        try {
          await callBackend("delete_test_video", {
            target: isAll ? "all" : "specific",
            file_id: fileId,
            feed_id: feedId,
            title
          });
          if (fileId && state.videoBlobCache[fileId]) {
            URL.revokeObjectURL(state.videoBlobCache[fileId]);
            delete state.videoBlobCache[fileId];
          }
          closeModal();
          announce(isAll ? "All test previews deleted." : `Deleted ${title}.`);
          await refreshDashboard(true);
        } catch (err) {
          setAlertBox($("modal-del-alert"), err.message, true);
          confirmBtn.disabled = false;
          confirmBtn.textContent = "Delete Permanently";
        }
      });
    }
  });
}

function openManageYouTubeModal(v, openerEl) {
  const isPrivate = v.privacy !== "public";
  const thumb = getThumbUrl(v);
  const schedDefault = String(v.scheduled_publish_ist || "").replace(" IST", "").replace(" ", "T");
  openAccessibleModal({
    title: "Manage YouTube Video",
    openerEl,
    bodyHtml: `
      <div class="row-wrap" style="align-items:flex-start;flex-wrap:nowrap">
        <img src="${escapeHtml(thumb)}" alt="Thumbnail for ${escapeHtml(v.title)}" class="thumb-mini" style="width:120px;height:68px" />
        <div>
          <h3 style="margin:0 0 4px;font-size:0.96rem">${escapeHtml(v.title)}</h3>
          <p class="muted tiny" style="margin:0">${escapeHtml(String(v.format || "").toUpperCase())} · Status: <strong>${escapeHtml(v.privacy || "")}</strong></p>
          <p class="muted tiny" style="margin:2px 0 0">${Number(v.views || 0)} views · ${Number(v.likes || 0)} likes</p>
        </div>
      </div>
      ${
        isPrivate
          ? `<form id="modal-resched-form" class="stack-form">
               <div class="field-group">
                 <label for="modal-resched-iso">Reschedule IST Time (ISO-8601)</label>
                 <input id="modal-resched-iso" type="text" required value="${escapeHtml(schedDefault ? `${schedDefault}:00+05:30` : "")}" placeholder="2026-12-26T18:30:00+05:30" />
               </div>
               <div id="modal-yt-alert" class="alert-box hidden" hidden role="alert"></div>
               <div class="row-wrap">
                 <button type="submit" id="modal-resched-save" class="btn btn-primary btn-sm">Save Schedule</button>
                 <button type="button" id="modal-pub-now" class="btn btn-secondary btn-sm">Publish Public Now</button>
               </div>
             </form>`
          : `<p class="muted small" style="margin:0">This video is live as Public on YouTube.</p>`
      }`,
    footerHtml: `
      <a href="${escapeHtml(v.url)}" target="_blank" rel="noopener" class="btn btn-ghost btn-sm">Open on YouTube</a>
      <button type="button" id="modal-yt-close" class="btn btn-secondary btn-sm">Close</button>`,
    onMount: () => {
      $("modal-yt-close").addEventListener("click", closeModal);
      if (isPrivate) {
        $("modal-resched-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const btn = $("modal-resched-save");
          const iso = $("modal-resched-iso").value.trim();
          btn.disabled = true;
          btn.textContent = "Saving...";
          try {
            await callBackend("control_update_video", {
              params: { video_id: v.video_id, privacy_status: "private", publish_at: iso }
            });
            closeModal();
            announce("Video schedule updated.");
            refreshDashboard(true);
          } catch (err) {
            setAlertBox($("modal-yt-alert"), err.message, true);
            btn.disabled = false;
            btn.textContent = "Save Schedule";
          }
        });
        $("modal-pub-now").addEventListener("click", async () => {
          const btn = $("modal-pub-now");
          btn.disabled = true;
          btn.textContent = "Publishing...";
          try {
            await callBackend("control_update_video", {
              params: { video_id: v.video_id, privacy_status: "public", publish_at: "now" }
            });
            closeModal();
            announce("Video published immediately on YouTube.");
            refreshDashboard(true);
          } catch (err) {
            setAlertBox($("modal-yt-alert"), err.message, true);
            btn.disabled = false;
            btn.textContent = "Publish Public Now";
          }
        });
      }
    }
  });
}

function renderFilteredYouTubeVideos() {
  const gridEl = $("youtube-videos-grid");
  const tableWrap = $("youtube-videos-table-wrap");
  const tbody = $("youtube-videos-tbody");
  if (!gridEl || !tbody || !state.snapshot) return;

  const query = ($("video-search-input") ? $("video-search-input").value : "").trim().toLowerCase();
  const mode = $("video-filter-select") ? $("video-filter-select").value : "all";

  const videos = (state.snapshot.videos || []).filter((v) => {
    if (query && !String(v.title || "").toLowerCase().includes(query)) return false;
    if (mode === "scheduled" && v.privacy === "public") return false;
    if (mode === "public" && v.privacy !== "public") return false;
    if (mode === "short" && v.format !== "short") return false;
    if (mode === "long" && v.format !== "long") return false;
    return true;
  });

  const isTable = state.videoViewMode === "table";
  gridEl.classList.toggle("hidden", isTable);
  gridEl.hidden = isTable;
  tableWrap.classList.toggle("hidden", !isTable);
  tableWrap.hidden = !isTable;

  if (!videos.length) {
    gridEl.innerHTML = `<div class="card card-pad muted small">No matching videos found.</div>`;
    tbody.innerHTML = `<tr><td colspan="6" class="muted">No matching videos found.</td></tr>`;
    return;
  }

  gridEl.innerHTML = videos.map(buildYouTubeCardHtml).join("");
  bindManageVideoButtons(gridEl);

  tbody.innerHTML = videos
    .map((v) => {
      const isPrivate = v.privacy !== "public";
      const badge = isPrivate ? `<span class="pill pill-warn">${escapeHtml(v.privacy || "scheduled")}</span>` : `<span class="pill pill-ok">public</span>`;
      const timeTxt = v.scheduled_publish_ist || v.published_ist || "-";
      return `
        <tr>
          <td><img src="${escapeHtml(getThumbUrl(v))}" alt="Thumbnail for ${escapeHtml(v.title)}" class="thumb-mini" loading="lazy" /></td>
          <td>
            <a href="${escapeHtml(v.url)}" target="_blank" rel="noopener" style="color:var(--text);font-weight:600;text-decoration:none">${escapeHtml(v.title)}</a>
            <div class="tiny muted">${escapeHtml(String(v.format || "").toUpperCase())} · ${Number(v.duration_sec || 0)}s</div>
          </td>
          <td>${badge}</td>
          <td class="small">${escapeHtml(timeTxt)}</td>
          <td class="small">${Number(v.views || 0)} views · ${Number(v.likes || 0)} likes</td>
          <td><button type="button" class="btn btn-secondary btn-sm manage-yt-btn" data-vid="${escapeHtml(v.video_id)}">Manage</button></td>
        </tr>`;
    })
    .join("");
  bindManageVideoButtons(tbody);
}

/* ==================== ANALYTICS PAGE ==================== */

function renderAnalyticsPage(snap) {
  const an = snap.analytics || {};
  const videos = snap.videos || [];

  if (!an.available) {
    $("an-views-28").textContent = "Unavailable";
    $("an-views-7").textContent = an.error || "Analytics API disabled";
    $("analytics-daily-chart").innerHTML = "";
    $("analytics-top-videos").innerHTML = `<p class="muted small">Enable YouTube Analytics API to view top videos.</p>`;
    return;
  }

  const s28 = an.summary_28d || {};
  const s7 = an.summary_7d || {};
  const hrs28 = (Number(s28.estimatedMinutesWatched || 0) / 60).toFixed(1);
  const netSubs = Number(s28.subscribersGained || 0) - Number(s28.subscribersLost || 0);

  $("an-views-28").textContent = Number(s28.views || 0).toLocaleString();
  $("an-views-7").textContent = `Last 7d: ${Number(s7.views || 0).toLocaleString()}`;
  $("an-watch-28").textContent = `${hrs28}h`;
  $("an-watch-7").textContent = `${Math.round(Number(s28.estimatedMinutesWatched || 0)).toLocaleString()} min (7d: ${Math.round(Number(s7.estimatedMinutesWatched || 0))})`;
  $("an-ret-28").textContent = `${Number(s28.averageViewPercentage || 0).toFixed(1)}%`;
  $("an-dur-28").textContent = `Avg duration: ${Math.round(Number(s28.averageViewDuration || 0))}s`;
  $("an-subs-28").textContent = `${netSubs >= 0 ? "+" : ""}${netSubs}`;
  $("an-engage-28").textContent = `${Number(s28.likes || 0)} likes · ${Number(s28.comments || 0)} comments`;

  renderDailyChartSvg(an.daily_trend || []);

  const vidMap = {};
  videos.forEach((v) => { vidMap[v.video_id] = v; });
  const topWrap = $("analytics-top-videos");
  const tops = an.top_videos || [];
  if (!tops.length) {
    topWrap.innerHTML = `<p class="muted small">No video breakdown available yet.</p>`;
  } else {
    topWrap.innerHTML = tops
      .map((tv) => {
        const retPct = Math.min(100, Math.max(0, Number(tv.averageViewPercentage || 0)));
        const vObj = vidMap[tv.video] || { video_id: tv.video, title: tv.video };
        return `
        <div class="item-card" style="align-items:stretch">
          <div class="row-wrap" style="flex:1;flex-wrap:nowrap">
            <img src="${escapeHtml(getThumbUrl(vObj))}" alt="Thumbnail for ${escapeHtml(vObj.title)}" class="thumb-mini" loading="lazy" />
            <div style="flex:1;min-width:0">
              <div class="section-head-row" style="margin-bottom:4px">
                <h3 style="margin:0;font-size:0.94rem">${escapeHtml(vObj.title)}</h3>
                <span class="pill pill-ok">${retPct.toFixed(1)}% retention</span>
              </div>
              <p class="muted tiny" style="margin:0">${Number(tv.views || 0).toLocaleString()} views · ${Math.round(Number(tv.estimatedMinutesWatched || 0)).toLocaleString()} min · +${Number(tv.subscribersGained || 0)} subs</p>
              <div class="retention-bar-track"><div class="retention-bar-fill" style="width:${retPct.toFixed(1)}%"></div></div>
            </div>
          </div>
        </div>`;
      })
      .join("");
  }
}

function openDailyAnalyticsModal(dailyRows, openerEl) {
  const rowsHtml = !dailyRows.length
    ? `<tr><td colspan="6" class="muted">No daily analytics rows available yet.</td></tr>`
    : dailyRows
        .slice()
        .reverse()
        .map(
          (d) => `
          <tr>
            <td>${escapeHtml(d.day || "-")}</td>
            <td>${Number(d.views || 0).toLocaleString()}</td>
            <td>${Math.round(Number(d.estimatedMinutesWatched || 0)).toLocaleString()}</td>
            <td>${Math.round(Number(d.averageViewDuration || 0))}s</td>
            <td>${Number(d.averageViewPercentage || 0).toFixed(1)}%</td>
            <td>+${Number(d.subscribersGained || 0)}</td>
          </tr>`
        )
        .join("");

  openAccessibleModal({
    title: "14-Day Daily Analytics Table",
    openerEl,
    bodyHtml: `
      <div class="table-wrap">
        <table class="data-table">
          <caption class="sr-only">Daily YouTube views, watch time minutes, average view duration, retention percentage, and subscriber growth</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Views</th>
              <th scope="col">Watch (min)</th>
              <th scope="col">Duration</th>
              <th scope="col">Retention</th>
              <th scope="col">Subs</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`,
    footerHtml: `<button type="button" id="modal-daily-close" class="btn btn-primary btn-sm">Close</button>`,
    onMount: () => {
      $("modal-daily-close").addEventListener("click", closeModal);
    }
  });
}

function renderDailyChartSvg(dailyRows) {
  const host = $("analytics-daily-chart");
  if (!host) return;
  if (!dailyRows || !dailyRows.length) {
    host.innerHTML = "";
    return;
  }
  const w = Math.max(580, dailyRows.length * 46);
  const h = 165;
  const maxViews = Math.max(10, ...dailyRows.map((d) => Number(d.views || 0)));
  const bars = dailyRows
    .map((d, idx) => {
      const val = Number(d.views || 0);
      const barH = Math.max(4, Math.round((val / maxViews) * 104));
      const x = 16 + idx * 44;
      const y = 128 - barH;
      const shortDay = String(d.day || "").slice(5);
      return `
        <g>
          <rect x="${x}" y="${y}" width="24" height="${barH}" rx="5" fill="#0284c7" opacity="0.9" />
          <text x="${x + 12}" y="${y - 6}" text-anchor="middle" fill="var(--text)" font-size="11">${val}</text>
          <text x="${x + 12}" y="150" text-anchor="middle" fill="var(--muted)" font-size="10">${escapeHtml(shortDay)}</text>
        </g>`;
    })
    .join("");
  host.innerHTML = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="presentation">${bars}</svg>`;
}

/* ==================== ACTIVITY PAGE + DETAIL MODALS ==================== */

function renderActivityPage(snap) {
  renderFilteredUpdatesFeed();
  renderWorkflowRuns((snap.workflow && snap.workflow.workflow_runs) || []);
}

function renderFilteredUpdatesFeed() {
  const el = $("updates-feed-list");
  if (!el || !state.snapshot) return;
  const filter = $("feed-filter-select") ? $("feed-filter-select").value : "all";
  const items = (state.snapshot.notifications || []).filter((it) => {
    const ev = String((it && it.event) || "").toLowerCase();
    if (filter === "schedule") return ev.includes("morning") || ev.includes("night");
    if (filter === "video") return ev.includes("video") || ev.includes("test") || Boolean(it.metadata && it.metadata.tg_file_id);
    if (filter === "ai") return ev.includes("ai_command") || ev.includes("setup");
    return true;
  });

  if (!items.length) {
    el.innerHTML = `<div class="card card-pad muted small">No updates match this filter.</div>`;
    return;
  }

  el.innerHTML = items
    .map(
      (it, idx) => `
      <div class="item-card">
        <div style="flex:1;min-width:220px">
          <h3 style="margin:0 0 3px;font-size:0.94rem">${escapeHtml(it.title || it.event || "Update")}</h3>
          <p class="muted tiny" style="margin:0">${escapeHtml(it.timestamp_ist || "")}</p>
        </div>
        <button type="button" class="btn btn-secondary btn-sm feed-detail-btn" data-feed-idx="${idx}">View Message</button>
      </div>`
    )
    .join("");

  el.querySelectorAll(".feed-detail-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const it = items[Number(btn.dataset.feedIdx)];
      if (!it) return;
      openAccessibleModal({
        title: it.title || it.event || "Notification Detail",
        openerEl: btn,
        bodyHtml: `
          <p class="muted tiny" style="margin:0">${escapeHtml(it.timestamp_ist || "")} · Source: ${escapeHtml(it.source || "pipeline")}</p>
          <div class="msg-text">${formatSimpleMarkdown(it.message || "")}</div>`,
        footerHtml: `<button type="button" id="modal-feed-ok" class="btn btn-primary btn-sm">Close</button>`,
        onMount: () => {
          $("modal-feed-ok").addEventListener("click", closeModal);
        }
      });
    });
  });
}

function renderWorkflowRuns(runs) {
  const el = $("workflow-runs-list");
  if (!el) return;
  if (!runs.length) {
    el.innerHTML = `<div class="card card-pad muted small">No GitHub Actions runs found.</div>`;
    return;
  }
  el.innerHTML = runs
    .map((r, idx) => {
      const active = r.status === "in_progress" || r.status === "queued";
      const cls = active ? "pill-info" : r.conclusion === "success" ? "pill-ok" : "pill-warn";
      const label = active ? r.status : r.conclusion || r.status;
      return `
        <div class="item-card">
          <div>
            <div class="row-wrap" style="margin-bottom:3px">
              <strong style="font-size:0.94rem">Run #${escapeHtml(r.id)}</strong>
              <span class="pill ${cls}">${escapeHtml(label)}</span>
            </div>
            <p class="muted tiny" style="margin:0">${escapeHtml(r.created_ist || "")}${r.active_step ? ` · Stage: ${escapeHtml(r.active_step)}` : ""}</p>
          </div>
          <div class="row-wrap">
            <button type="button" class="btn btn-secondary btn-sm run-detail-btn" data-run-idx="${idx}">Details</button>
            ${active ? `<button type="button" class="btn btn-danger btn-sm cancel-run-btn" data-run-id="${escapeHtml(r.id)}">Cancel</button>` : ""}
          </div>
        </div>`;
    })
    .join("");

  el.querySelectorAll(".run-detail-btn").forEach((b) => {
    b.addEventListener("click", () => {
      const r = runs[Number(b.dataset.runIdx)];
      if (!r) return;
      openAccessibleModal({
        title: `Workflow Run #${r.id}`,
        openerEl: b,
        bodyHtml: `
          <p style="margin:0"><strong>Status:</strong> ${escapeHtml(r.conclusion || r.status || "")}</p>
          <p style="margin:0"><strong>Trigger Event:</strong> ${escapeHtml(r.event || "")}</p>
          <p style="margin:0"><strong>Created:</strong> ${escapeHtml(r.created_ist || "")}</p>
          ${r.active_step ? `<p style="margin:0"><strong>Current Stage:</strong> ${escapeHtml(r.active_step)}</p>` : ""}`,
        footerHtml: `
          <a href="${escapeHtml(r.url || "#")}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">Open GitHub Logs</a>
          <button type="button" id="modal-run-close" class="btn btn-primary btn-sm">Close</button>`,
        onMount: () => {
          $("modal-run-close").addEventListener("click", closeModal);
        }
      });
    });
  });

  el.querySelectorAll(".cancel-run-btn").forEach((b) => {
    b.addEventListener("click", () => cancelWorkflowRun(b.dataset.runId));
  });
}

/* ==================== SETTINGS PAGE & MODALS ==================== */

function renderConfigStatus(statusMap) {
  const wrap = $("config-status-pills");
  if (!wrap) return;
  const labels = [
    ["GEMINI_API_KEY", "Gemini AI"],
    ["YT_REFRESH_TOKEN", "YouTube + Analytics"],
    ["TELEGRAM_BOT_TOKEN", "Telegram Bot"],
    ["GH_PAT", "Workflow PAT"]
  ];
  wrap.innerHTML = labels
    .map(([k, title]) => {
      const ok = Boolean(statusMap && statusMap[k]);
      return `<span class="pill ${ok ? "pill-ok" : "pill-warn"}">${escapeHtml(title)}: ${ok ? "Connected" : "Missing"}</span>`;
    })
    .join("");
}

function openApiKeysModal(openerEl) {
  openAccessibleModal({
    title: "Update Cloud API Credentials",
    openerEl,
    bodyHtml: `
      <p class="muted small" style="margin:0">Leave any field blank to keep the existing stored key.</p>
      <form id="modal-keys-form" class="stack-form">
        <div class="field-group">
          <label for="m-sec-tg">Telegram Bot Token</label>
          <input id="m-sec-tg" type="password" placeholder="Optional" autocomplete="off" />
        </div>
        <div class="field-group">
          <label for="m-sec-pat">GitHub Actions PAT</label>
          <input id="m-sec-pat" type="password" placeholder="Optional" autocomplete="off" />
        </div>
        <div class="field-group">
          <label for="m-sec-gemini">Gemini API Key</label>
          <input id="m-sec-gemini" type="password" placeholder="Optional" autocomplete="off" />
        </div>
        <div id="modal-keys-alert" class="alert-box hidden" hidden role="status"></div>
        <button type="submit" id="modal-keys-save" class="btn btn-primary btn-sm">Save Credentials</button>
      </form>`,
    footerHtml: `<button type="button" id="modal-keys-close" class="btn btn-secondary btn-sm">Close</button>`,
    onMount: () => {
      $("modal-keys-close").addEventListener("click", closeModal);
      $("modal-keys-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const secrets = {};
        if ($("m-sec-tg").value.trim()) secrets.TELEGRAM_BOT_TOKEN = $("m-sec-tg").value.trim();
        if ($("m-sec-pat").value.trim()) secrets.GH_PAT = $("m-sec-pat").value.trim();
        if ($("m-sec-gemini").value.trim()) secrets.GEMINI_API_KEY = $("m-sec-gemini").value.trim();
        if (!Object.keys(secrets).length) {
          setAlertBox($("modal-keys-alert"), "Enter at least one field to update.", true);
          return;
        }
        const btn = $("modal-keys-save");
        btn.disabled = true;
        btn.textContent = "Saving...";
        try {
          const res = await callBackend("setup_sync_config", { secrets });
          renderConfigStatus(res.status || {});
          setAlertBox($("modal-keys-alert"), `Updated: ${(res.updated_keys || []).join(", ")}`, false);
        } catch (err) {
          setAlertBox($("modal-keys-alert"), err.message, true);
        } finally {
          btn.disabled = false;
          btn.textContent = "Save Credentials";
        }
      });
    }
  });
}

function openChangePasswordModal(openerEl) {
  let codeSent = false;
  openAccessibleModal({
    title: "Change Studio Password",
    openerEl,
    bodyHtml: `
      <p class="muted small" style="margin:0">Verify with a 6-digit OTP emailed to <strong>${escapeHtml(state.email || "owner")}</strong>.</p>
      <form id="modal-pw-form" class="stack-form">
        <div id="modal-pw-step2" class="stack-form hidden" hidden>
          <div class="field-group">
            <label for="m-pw-otp">6-Digit OTP Code</label>
            <input id="m-pw-otp" type="text" inputmode="numeric" maxlength="6" placeholder="123456" autocomplete="one-time-code" />
          </div>
          <div class="field-group">
            <label for="m-pw-new">New Password (min 8 chars)</label>
            <input id="m-pw-new" type="password" minlength="8" autocomplete="new-password" />
          </div>
        </div>
        <div id="modal-pw-alert" class="alert-box hidden" hidden role="status"></div>
        <button type="submit" id="modal-pw-submit" class="btn btn-primary btn-sm">Send Verification Code</button>
      </form>`,
    footerHtml: `<button type="button" id="modal-pw-close" class="btn btn-secondary btn-sm">Cancel</button>`,
    onMount: () => {
      $("modal-pw-close").addEventListener("click", closeModal);
      $("modal-pw-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = $("modal-pw-submit");
        btn.disabled = true;
        try {
          if (!codeSent) {
            const res = await callBackend("auth_forgot_password", { email: state.email });
            codeSent = true;
            $("modal-pw-step2").classList.remove("hidden");
            $("modal-pw-step2").hidden = false;
            $("m-pw-otp").required = true;
            $("m-pw-new").required = true;
            btn.textContent = "Update Password";
            setAlertBox($("modal-pw-alert"), res.message, false);
            $("m-pw-otp").focus();
          } else {
            const res = await callBackend("auth_reset_password", {
              email: state.email,
              otp: $("m-pw-otp").value.trim(),
              new_password: $("m-pw-new").value
            });
            saveSession(res.token, res.email);
            closeModal();
            announce("Password updated successfully.");
          }
        } catch (err) {
          setAlertBox($("modal-pw-alert"), err.message, true);
        } finally {
          btn.disabled = false;
        }
      });
    }
  });
}

/* ==================== AI ASSISTANT ==================== */

function getStoredChatMessages() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORAGE_CHAT_KEY) || "[]");
    if (Array.isArray(arr) && arr.length) return arr;
  } catch {}
  return [{ role: "assistant", speaker: "Steps of Tomorrow AI", text: DEFAULT_AI_GREETING }];
}

function saveStoredChatMessages(arr) {
  try { localStorage.setItem(STORAGE_CHAT_KEY, JSON.stringify(arr.slice(-36))); } catch {}
}

function renderStoredChatLog() {
  const log = $("chat-messages");
  if (!log) return;
  const msgs = getStoredChatMessages();
  log.innerHTML = msgs
    .map(
      (m) => `
      <div class="chat-bubble ${m.role === "user" ? "user" : "assistant"}">
        <h3 class="msg-speaker">${escapeHtml(m.speaker || (m.role === "user" ? "You" : "Steps of Tomorrow AI"))}</h3>
        <div class="msg-text">${m.role === "user" ? escapeHtml(m.text) : formatSimpleMarkdown(m.text)}</div>
      </div>`
    )
    .join("");
  log.scrollTop = log.scrollHeight;
}

async function sendChatQuestion(questionText) {
  const log = $("chat-messages");
  if (!log) return;
  const history = getStoredChatMessages();
  history.push({ role: "user", speaker: "You", text: questionText });
  saveStoredChatMessages(history);

  const msgEl = document.createElement("div");
  msgEl.className = "chat-bubble user";
  msgEl.innerHTML = `<h3 class="msg-speaker">You</h3><div class="msg-text">${escapeHtml(questionText)}</div>`;
  log.appendChild(msgEl);

  const thinkEl = document.createElement("div");
  thinkEl.className = "chat-bubble assistant";
  thinkEl.innerHTML = `<h3 class="msg-speaker">Steps of Tomorrow AI</h3><div class="msg-text muted">Thinking...</div>`;
  log.appendChild(thinkEl);
  log.scrollTop = log.scrollHeight;

  $("chat-send-btn").disabled = true;
  $("chat-send-btn").setAttribute("aria-busy", "true");
  try {
    const res = await callBackend("chat_ask", { message: questionText });
    const toolsBadge = res.tools_used && res.tools_used.length ? ` · Tools: ${res.tools_used.join(", ")}` : "";
    const speaker = `Steps of Tomorrow AI (${res.model || ""}${toolsBadge})`;
    thinkEl.innerHTML = `<h3 class="msg-speaker">${escapeHtml(speaker)}</h3><div class="msg-text">${formatSimpleMarkdown(res.answer || "")}</div>`;
    history.push({ role: "assistant", speaker, text: res.answer || "" });
    saveStoredChatMessages(history);
    announce(`AI replied: ${String(res.answer || "").slice(0, 220)}`);
    refreshDashboard(true);
  } catch (err) {
    thinkEl.innerHTML = `<h3 class="msg-speaker">Error</h3><div class="msg-text">${escapeHtml(err.message)}</div>`;
    announce(`Assistant error: ${err.message}`, true);
  } finally {
    $("chat-send-btn").disabled = false;
    $("chat-send-btn").removeAttribute("aria-busy");
    log.scrollTop = log.scrollHeight;
  }
}

/* ==================== BACKEND TRIGGERS & CANCEL ==================== */

async function refreshDashboard(silent = false) {
  const btn = $("refresh-btn");
  if (btn && !silent) {
    btn.disabled = true;
    btn.textContent = "Refreshing...";
  }
  try {
    const snap = await callBackend("dashboard_snapshot");
    renderPageFromSnapshot(snap);
    if (!silent) announce("Studio data refreshed.");
  } catch (err) {
    if (!silent) {
      announce(err.message, true);
      alert(err.message);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = btn.dataset.origLabel || "Refresh";
    }
  }
}

async function triggerWorkflowControl(params, buttonEl) {
  const orig = buttonEl.textContent;
  buttonEl.disabled = true;
  buttonEl.textContent = "Starting...";
  setAlertBox($("trigger-feedback"), "");
  try {
    const res = await callBackend("control_trigger", { params });
    setAlertBox($("trigger-feedback"), `Workflow started! Estimated build time: 3 to 5 minutes. Run URL: ${res.run_url || ""}`, false);
    refreshDashboard(true);
  } catch (err) {
    setAlertBox($("trigger-feedback"), err.message, true);
  } finally {
    buttonEl.disabled = false;
    buttonEl.textContent = orig;
  }
}

async function cancelWorkflowRun(runId) {
  if (!confirm(`Cancel workflow run #${runId}?`)) return;
  try {
    await callBackend("control_cancel_run", { params: { run_id: Number(runId) } });
    announce(`Workflow run ${runId} cancellation requested.`);
    refreshDashboard(true);
  } catch (err) {
    announce(err.message, true);
    alert(err.message);
  }
}

/* ==================== INITIALIZATION ==================== */

document.addEventListener("DOMContentLoaded", async () => {
  applyTheme(getCurrentTheme(), false);

  document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = getCurrentTheme() === "light" ? "dark" : "light";
      applyTheme(next, true);
      announce(`Switched to ${next} mode.`);
      if (state.token) {
        callBackend("save_portal_prefs", { prefs: { theme: next } }).catch(() => {});
      }
    });
  });

  if ($("refresh-btn")) {
    $("refresh-btn").dataset.origLabel = $("refresh-btn").textContent;
    $("refresh-btn").addEventListener("click", () => refreshDashboard());
  }

  const menuBtn = $("mobile-menu-btn");
  const sidebar = $("studio-sidebar");
  if (menuBtn && sidebar) {
    menuBtn.addEventListener("click", () => {
      const open = sidebar.classList.toggle("open");
      menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
      announce(open ? "Menu opened." : "Menu closed.");
    });
  }

  const signOutFn = async () => {
    try { await callBackend("auth_logout"); } catch {}
    clearSession();
    redirectToAuth("You have signed out.");
  };
  if ($("logout-btn")) $("logout-btn").addEventListener("click", signOutFn);
  if ($("settings-signout-btn")) $("settings-signout-btn").addEventListener("click", signOutFn);

  // Auth form handlers (index.html)
  document.querySelectorAll("[data-auth-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchAuthMode(btn.dataset.authTab);
      announce(`${btn.textContent} form selected.`);
    });
  });

  document.querySelectorAll("[data-toggle-pw]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = $(btn.dataset.togglePw);
      if (!target) return;
      const show = target.type === "password";
      target.type = show ? "text" : "password";
      btn.setAttribute("aria-pressed", String(show));
      btn.textContent = show ? "Hide" : "Show";
    });
  });

  if ($("login-form")) {
    $("login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      setAlertBox($("auth-alert"), "");
      const emailEl = $("login-email");
      const pwEl = $("login-password");
      try {
        const res = await callBackend("auth_login", { email: emailEl.value.trim(), password: pwEl.value });
        if (res.needs_verification) {
          state.pendingEmail = res.email;
          $("verify-email-label").textContent = res.email;
          switchAuthMode("verify");
          setAlertBox($("auth-alert"), res.message, false);
          $("verify-otp").focus();
          return;
        }
        saveSession(res.token, res.email);
        showPortalShell();
      } catch (err) {
        pwEl.setAttribute("aria-invalid", "true");
        setAlertBox($("auth-alert"), err.message, true);
      }
    });
  }

  if ($("signup-form")) {
    $("signup-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      setAlertBox($("auth-alert"), "");
      const pw = $("signup-password").value;
      if (pw !== $("signup-confirm").value) {
        $("signup-confirm").setAttribute("aria-invalid", "true");
        setAlertBox($("auth-alert"), "Passwords do not match.", true);
        return;
      }
      try {
        const res = await callBackend("auth_signup", { email: $("signup-email").value.trim(), password: pw });
        state.pendingEmail = res.email;
        $("verify-email-label").textContent = res.email;
        switchAuthMode("verify");
        setAlertBox($("auth-alert"), res.message, false);
        $("verify-otp").focus();
      } catch (err) {
        setAlertBox($("auth-alert"), err.message, true);
      }
    });
  }

  if ($("verify-form")) {
    $("verify-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      setAlertBox($("auth-alert"), "");
      try {
        const res = await callBackend("auth_verify_email", { email: state.pendingEmail, otp: $("verify-otp").value.trim() });
        saveSession(res.token, res.email);
        showPortalShell();
      } catch (err) {
        $("verify-otp").setAttribute("aria-invalid", "true");
        setAlertBox($("auth-alert"), err.message, true);
      }
    });
  }

  if ($("resend-verify-btn")) {
    $("resend-verify-btn").addEventListener("click", async () => {
      try {
        const res = await callBackend("auth_resend_otp", { email: state.pendingEmail, purpose: "verify" });
        setAlertBox($("auth-alert"), res.message, false);
      } catch (err) {
        setAlertBox($("auth-alert"), err.message, true);
      }
    });
  }

  if ($("reset-form")) {
    $("reset-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      setAlertBox($("auth-alert"), "");
      const email = $("reset-email").value.trim();
      try {
        if (!state.resetRequested) {
          const res = await callBackend("auth_forgot_password", { email });
          state.resetRequested = true;
          $("reset-step2").classList.remove("hidden");
          $("reset-step2").hidden = false;
          $("reset-otp").required = true;
          $("reset-new-password").required = true;
          $("reset-submit-btn").textContent = "Save New Password";
          setAlertBox($("auth-alert"), res.message, false);
          $("reset-otp").focus();
        } else {
          const res = await callBackend("auth_reset_password", {
            email,
            otp: $("reset-otp").value.trim(),
            new_password: $("reset-new-password").value
          });
          saveSession(res.token, res.email);
          showPortalShell();
        }
      } catch (err) {
        setAlertBox($("auth-alert"), err.message, true);
      }
    });
  }

  // Assistant page
  if ($("chat-form")) {
    $("chat-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const txt = $("chat-input").value.trim();
      if (!txt) return;
      $("chat-input").value = "";
      sendChatQuestion(txt);
    });
  }
  document.querySelectorAll("[data-prompt]").forEach((chip) => {
    chip.addEventListener("click", () => sendChatQuestion(chip.dataset.prompt));
  });
  if ($("chat-reset-btn")) {
    $("chat-reset-btn").addEventListener("click", async () => {
      try {
        await callBackend("chat_reset");
        localStorage.removeItem(STORAGE_CHAT_KEY);
        renderStoredChatLog();
        announce("Conversation cleared.");
      } catch (err) {
        alert(err.message);
      }
    });
  }

  // Create page
  if ($("ctrl-publish-mode")) {
    $("ctrl-publish-mode").addEventListener("change", () => {
      const isCustom = $("ctrl-publish-mode").value === "custom";
      $("ctrl-custom-time-wrap").classList.toggle("hidden", !isCustom);
      $("ctrl-custom-time-wrap").hidden = !isCustom;
    });
  }
  if ($("trigger-form")) {
    $("trigger-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const mode = $("ctrl-publish-mode").value;
      triggerWorkflowControl(
        {
          video_type: $("ctrl-video-type").value,
          topic: $("ctrl-topic").value.trim(),
          notify_lang: $("ctrl-notify-lang").value,
          force_run: $("ctrl-force-run").checked,
          send_to_telegram: $("ctrl-send-tg").checked || mode === "test_only",
          dry_run: mode === "test_only",
          publish_now: mode === "now",
          viral_time_ist: mode === "custom" ? ($("ctrl-viral-time").value.trim() || "auto") : "auto",
          publish_at: mode === "custom" ? $("ctrl-publish-at").value.trim() : ""
        },
        $("trigger-submit-btn")
      );
    });
  }
  if ($("btn-night-summary")) {
    $("btn-night-summary").addEventListener("click", (e) => {
      triggerWorkflowControl({ night_summary: true, notify_lang: $("ctrl-notify-lang").value }, e.currentTarget);
    });
  }
  if ($("btn-self-audit")) {
    $("btn-self-audit").addEventListener("click", (e) => {
      triggerWorkflowControl({ audit_only: true }, e.currentTarget);
    });
  }

  // Videos page
  if ($("video-search-input")) $("video-search-input").addEventListener("input", renderFilteredYouTubeVideos);
  if ($("video-filter-select")) $("video-filter-select").addEventListener("change", renderFilteredYouTubeVideos);
  if ($("view-grid-btn") && $("view-table-btn")) {
    $("view-grid-btn").addEventListener("click", () => {
      state.videoViewMode = "grid";
      $("view-grid-btn").className = "btn btn-secondary btn-sm";
      $("view-grid-btn").setAttribute("aria-pressed", "true");
      $("view-table-btn").className = "btn btn-ghost btn-sm";
      $("view-table-btn").setAttribute("aria-pressed", "false");
      renderFilteredYouTubeVideos();
    });
    $("view-table-btn").addEventListener("click", () => {
      state.videoViewMode = "table";
      $("view-table-btn").className = "btn btn-secondary btn-sm";
      $("view-table-btn").setAttribute("aria-pressed", "true");
      $("view-grid-btn").className = "btn btn-ghost btn-sm";
      $("view-grid-btn").setAttribute("aria-pressed", "false");
      renderFilteredYouTubeVideos();
    });
  }
  if ($("delete-all-tests-btn")) {
    $("delete-all-tests-btn").addEventListener("click", (e) => {
      openDeleteTestModal({ target: "all", title: "All Test Previews" }, e.currentTarget);
    });
  }

  // Analytics page
  if ($("open-daily-table-btn")) {
    $("open-daily-table-btn").addEventListener("click", (e) => {
      const daily = (state.snapshot && state.snapshot.analytics && state.snapshot.analytics.daily_trend) || [];
      openDailyAnalyticsModal(daily, e.currentTarget);
    });
  }

  // Activity page
  if ($("feed-filter-select")) $("feed-filter-select").addEventListener("change", renderFilteredUpdatesFeed);

  // Settings page
  if ($("settings-form")) {
    $("settings-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const prefs = {
        theme: $("set-theme").value,
        density: $("set-density").value,
        default_video_type: $("set-video-type").value,
        default_publish_mode: $("set-publish-mode").value,
        default_notify_lang: $("set-notify-lang").value,
        refresh_interval_sec: Number($("set-refresh-sec").value || 30)
      };
      applyPrefsToControls(prefs);
      const btn = $("settings-save-btn");
      btn.disabled = true;
      btn.textContent = "Saving...";
      try {
        await callBackend("save_portal_prefs", { prefs });
        setAlertBox($("settings-feedback"), "Preferences saved cleanly.", false);
      } catch (err) {
        setAlertBox($("settings-feedback"), err.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = "Save Preferences";
      }
    });
  }
  if ($("open-keys-modal-btn")) {
    $("open-keys-modal-btn").addEventListener("click", (e) => openApiKeysModal(e.currentTarget));
  }
  if ($("open-pw-modal-btn")) {
    $("open-pw-modal-btn").addEventListener("click", (e) => openChangePasswordModal(e.currentTarget));
  }

  // Check authentication
  if (state.token) {
    try {
      await callBackend("auth_me");
      showPortalShell();
    } catch {
      clearSession();
      redirectToAuth();
    }
  } else {
    redirectToAuth();
  }
});
