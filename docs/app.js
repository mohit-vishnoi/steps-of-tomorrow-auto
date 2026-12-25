/* Steps of Tomorrow — Multi-Page Accessible Creator Studio (TalkBack + NVDA Ready) */

const PORTAL_API_URL = "https://script.google.com/macros/s/AKfycbwzEZjWLDEgq_Yu5knX8-CsQPbpY7PCkaR1fCKvsQHkv7Qjgnc-FGgqee80wVeuwys1/exec";
const STORAGE_TOKEN_KEY = "sot_portal_session_token";
const STORAGE_EMAIL_KEY = "sot_portal_user_email";
const SESSION_SNAP_KEY = "sot_portal_snapshot_v2";
const STORAGE_CHAT_KEY = "sot_portal_chat_v2";

const DEFAULT_AI_GREETING =
  'Hello! Ask any question about your YouTube channel, Analytics, or automation workflow, or give commands like "Create a test Short and send it here" or "Force publish a Short immediately." I always reply in the language you write in.';

const state = {
  page: document.body.dataset.page || "overview",
  token: localStorage.getItem(STORAGE_TOKEN_KEY) || "",
  email: localStorage.getItem(STORAGE_EMAIL_KEY) || "",
  pendingEmail: "",
  resetRequested: false,
  snapshot: null,
  pollTimer: null,
  activeBlobUrl: "",
  reschedVideoId: "",
  reschedRestoreEl: null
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
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener" style="color:#38bdf8">$1</a>');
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

/* ==================== AUTH VIEW (index.html only) ==================== */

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

/* ==================== SHARED STUDIO CHROME + BANNER ==================== */

function renderSharedChrome(snap) {
  state.snapshot = snap;
  try {
    sessionStorage.setItem(SESSION_SNAP_KEY, JSON.stringify(snap));
  } catch {}

  const ch = snap.channel || {};
  const sd = snap.schedule_decision || {};
  const wf = snap.workflow || {};

  if ($("sidebar-channel-name")) {
    $("sidebar-channel-name").textContent = ch.title || "Steps of Tomorrow";
  }
  if ($("sidebar-user-email") && (snap.email || state.email)) {
    $("sidebar-user-email").textContent = snap.email || state.email;
  }
  if ($("header-sync-time") && snap.synced_at_ist) {
    $("header-sync-time").textContent = `Last synced: ${snap.synced_at_ist}`;
  }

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
  if (!banner) return;
  const activeRun = (runs || []).find((r) => r.status === "in_progress" || r.status === "queued");
  if (!activeRun) {
    banner.classList.add("hidden");
    banner.hidden = true;
    scheduleRefresh(30000);
    return;
  }
  banner.classList.remove("hidden");
  banner.hidden = false;
  $("live-job-title-text").textContent =
    activeRun.status === "queued"
      ? `Workflow run #${activeRun.id} is queued and starting soon...`
      : `Workflow run #${activeRun.id} is actively running`;
  const stepTxt = activeRun.active_step ? `Stage: ${activeRun.active_step}` : "Running on GitHub Actions";
  $("live-job-detail").textContent = `${stepTxt} · Estimated total: 3 to 5 minutes · Started: ${activeRun.created_ist || ""}`;
  $("live-job-link").href = activeRun.url || "#";
  const pct = activeRun.status === "queued" ? 18 : 65;
  $("live-job-bar").style.width = `${pct}%`;
  $("live-job-progressbar").setAttribute("aria-valuenow", String(pct));
  $("live-job-cancel-btn").setAttribute("aria-label", `Cancel workflow run ${activeRun.id}`);
  $("live-job-cancel-btn").onclick = () => cancelWorkflowRun(activeRun.id);
  scheduleRefresh(8000);
}

function scheduleRefresh(intervalMs) {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(() => {
    const portal = $("portal-view");
    if (state.token && portal && !portal.hidden) {
      refreshDashboard(true);
    }
  }, intervalMs);
}

/* ==================== PAGE-SPECIFIC RENDERERS ==================== */

function renderPageFromSnapshot(snap) {
  renderSharedChrome(snap);
  if (state.page === "overview") renderOverviewPage(snap);
  else if (state.page === "videos") renderVideosPage(snap);
  else if (state.page === "analytics") renderAnalyticsPage(snap);
  else if (state.page === "activity") renderActivityPage(snap);
}

function renderOverviewPage(snap) {
  const ch = snap.channel || {};
  const sd = snap.schedule_decision || {};
  const an = snap.analytics || {};

  $("kpi-channel").textContent = `${Number(ch.subscribers || 0).toLocaleString()} subs · ${Number(ch.views || 0).toLocaleString()} views`;
  $("kpi-channel-sub").textContent = `Total videos: ${Number(ch.video_count || 0)} (${ch.custom_url || "@stepsoftomorrow"})`;

  if (sd.will_produce_today) {
    const fmts = (sd.formats_needed_today || []).join(" + ").toUpperCase() || "SHORT";
    $("kpi-today-decision").textContent = `Yes — ${fmts} needed`;
    $("kpi-today-sub").textContent = `No ${fmts} scheduled yet for ${sd.today_ist}.`;
    $("overview-hero-title").textContent = `New ${fmts} Video Needed Today (${sd.today_ist})`;
    $("overview-hero-desc").textContent = "Your automation workflow will generate and schedule today's video automatically, or you can launch a custom build now.";
  } else {
    $("kpi-today-decision").textContent = "No — Covered today";
    const schedUntil = sd.scheduled_until ? `Scheduled through ${sd.scheduled_until}` : "Covered today";
    $("kpi-today-sub").textContent = `${schedUntil} (${(sd.today_videos || []).length} scheduled today)`;
    $("overview-hero-title").textContent = `Today (${sd.today_ist}) Is Covered`;
    $("overview-hero-desc").textContent = `${schedUntil}. You can still force-create a bonus video or test preview anytime from Create & Schedule.`;
  }

  if (an.available && an.summary_28d) {
    const s28 = an.summary_28d;
    const hrs = (Number(s28.estimatedMinutesWatched || 0) / 60).toFixed(1);
    const ret = Number(s28.averageViewPercentage || 0).toFixed(1);
    $("kpi-analytics").textContent = `${Number(s28.views || 0).toLocaleString()} views · ${hrs}h`;
    $("kpi-analytics-sub").textContent = `Avg retention: ${ret}% · New subs: +${Number(s28.subscribersGained || 0)}`;
  } else {
    $("kpi-analytics").textContent = "Unavailable";
    $("kpi-analytics-sub").textContent = an.error ? String(an.error).slice(0, 85) : "Analytics unavailable.";
  }

  const upcomingWrap = $("overview-upcoming-list");
  const upcoming = (snap.videos || []).filter((v) => v.privacy !== "public").slice(0, 5);
  if (!upcoming.length) {
    upcomingWrap.innerHTML = `<p class="muted small">No upcoming private/scheduled videos right now.</p>`;
  } else {
    upcomingWrap.innerHTML = upcoming
      .map(
        (v) => `
        <div class="item-card">
          <div class="item-head">
            <h3><a href="${escapeHtml(v.url)}" target="_blank" rel="noopener" style="color:#fff;text-decoration:none">${escapeHtml(v.title)}</a></h3>
            <span class="pill pill-warn">${escapeHtml(String(v.format || "").toUpperCase())}</span>
          </div>
          <p class="muted small" style="margin:0">Scheduled IST: ${escapeHtml(v.scheduled_publish_ist || v.published_ist || "-")}</p>
        </div>`
      )
      .join("");
  }
}

/* ==================== VIDEOS & TEST PLAYER PAGE ==================== */

function renderVideosPage(snap) {
  renderTestVideosList(snap.notifications || []);
  renderFilteredYouTubeVideos();
}

function renderTestVideosList(notifications) {
  const container = $("test-videos-list");
  if (!container) return;
  const testItems = (notifications || []).filter((n) => n && n.metadata && n.metadata.tg_file_id);
  if (!testItems.length) {
    container.innerHTML = `<div class="item-card muted small">No test MP4 previews recorded yet. Go to Create &amp; Schedule or ask the AI Assistant to create a test video.</div>`;
    return;
  }
  container.innerHTML = testItems
    .map((item) => {
      const title = (item.metadata && item.metadata.title) || item.title || "Test Video";
      return `
      <div class="item-card">
        <div class="item-head">
          <h3>${escapeHtml(title)}</h3>
          <span class="muted tiny">${escapeHtml(item.timestamp_ist || "")}</span>
        </div>
        <p class="muted small" style="margin:0 0 12px">${escapeHtml(item.message || "")}</p>
        <button type="button" class="btn btn-primary play-test-btn"
          aria-label="Play test video on website: ${escapeHtml(title)}"
          data-file-id="${escapeHtml(item.metadata.tg_file_id)}"
          data-title="${escapeHtml(title)}">
          Play on Website
        </button>
      </div>`;
    })
    .join("");

  container.querySelectorAll(".play-test-btn").forEach((btn) => {
    btn.addEventListener("click", () => playTestVideo(btn.dataset.fileId, btn.dataset.title, btn));
  });
}

async function playTestVideo(fileId, title, btnEl) {
  if (!fileId) return;
  const orig = btnEl.textContent;
  btnEl.disabled = true;
  btnEl.textContent = "Loading MP4...";
  announce("Loading test video preview, please wait.");
  try {
    const res = await callBackend("get_test_video", { file_id: fileId });
    const binary = atob(res.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: res.mime_type || "video/mp4" });
    if (state.activeBlobUrl) URL.revokeObjectURL(state.activeBlobUrl);
    state.activeBlobUrl = URL.createObjectURL(blob);

    const stage = $("test-video-stage");
    stage.classList.remove("hidden");
    stage.hidden = false;
    const player = $("web-test-player");
    player.src = state.activeBlobUrl;
    player.setAttribute("aria-label", `Test video player: ${title || "Steps of Tomorrow"}`);
    $("player-video-title").textContent = title || "Test Preview";
    $("player-download-link").href = state.activeBlobUrl;
    $("test-player-heading").focus();
    announce(`Test video loaded: ${title || ""}`);
    player.play().catch(() => {});
  } catch (err) {
    announce(`Failed to load video: ${err.message}`, true);
    alert(err.message);
  } finally {
    btnEl.disabled = false;
    btnEl.textContent = orig;
  }
}

function renderFilteredYouTubeVideos() {
  const tbody = $("youtube-videos-tbody");
  if (!tbody || !state.snapshot) return;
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

  if (!videos.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">No matching videos found.</td></tr>`;
    return;
  }

  tbody.innerHTML = videos
    .map((v) => {
      const isPrivate = v.privacy !== "public";
      const timeTxt = v.scheduled_publish_ist || v.published_ist || "-";
      const badge = isPrivate
        ? `<span class="pill pill-warn">${escapeHtml(v.privacy || "scheduled")}</span>`
        : `<span class="pill pill-ok">public</span>`;
      const actionBtns = isPrivate
        ? `<div class="row-wrap">
             <button type="button" class="btn btn-primary pub-now-btn" data-vid="${escapeHtml(v.video_id)}" aria-label="Publish ${escapeHtml(v.title)} immediately">Publish Now</button>
             <button type="button" class="btn btn-secondary resched-btn" data-vid="${escapeHtml(v.video_id)}" data-title="${escapeHtml(v.title)}" aria-label="Reschedule ${escapeHtml(v.title)}">Reschedule</button>
           </div>`
        : `<a href="${escapeHtml(v.url)}" target="_blank" rel="noopener" class="btn btn-ghost" aria-label="Watch ${escapeHtml(v.title)} on YouTube">Open</a>`;
      return `
        <tr>
          <td>
            <a href="${escapeHtml(v.url)}" target="_blank" rel="noopener" style="color:#fff;font-weight:600;text-decoration:none">${escapeHtml(v.title)}</a>
            <div class="tiny muted">${escapeHtml(String(v.format || "").toUpperCase())} · ${Number(v.duration_sec || 0)}s</div>
          </td>
          <td>${badge}</td>
          <td class="small">${escapeHtml(timeTxt)}</td>
          <td class="small">${Number(v.views || 0)} / ${Number(v.likes || 0)}</td>
          <td>${actionBtns}</td>
        </tr>`;
    })
    .join("");

  tbody.querySelectorAll(".pub-now-btn").forEach((b) => {
    b.addEventListener("click", () => updateVideoSchedule(b.dataset.vid, "public", "now", b));
  });
  tbody.querySelectorAll(".resched-btn").forEach((b) => {
    b.addEventListener("click", () => openRescheduleDrawer(b.dataset.vid, b.dataset.title, b));
  });
}

function openRescheduleDrawer(videoId, title, triggerEl) {
  const drawer = $("resched-drawer");
  if (!drawer) return;
  state.reschedVideoId = videoId;
  state.reschedRestoreEl = triggerEl;
  $("resched-video-name").textContent = `Video: ${title}`;
  drawer.classList.remove("hidden");
  drawer.hidden = false;
  $("resched-heading").focus();
  announce(`Reschedule form opened for ${title}`);
}

function closeRescheduleDrawer() {
  const drawer = $("resched-drawer");
  if (!drawer) return;
  drawer.classList.add("hidden");
  drawer.hidden = true;
  if (state.reschedRestoreEl) {
    state.reschedRestoreEl.focus();
  }
  state.reschedVideoId = "";
  state.reschedRestoreEl = null;
}

/* ==================== ANALYTICS PAGE ==================== */

function renderAnalyticsPage(snap) {
  const an = snap.analytics || {};
  const videos = snap.videos || [];

  if (!an.available) {
    $("an-views-28").textContent = "Unavailable";
    $("an-views-7").textContent = an.error || "Analytics API not available.";
    $("analytics-daily-chart").innerHTML = "";
    $("analytics-daily-tbody").innerHTML = `<tr><td colspan="6" class="muted">${escapeHtml(an.error || "No analytics data.")}</td></tr>`;
    $("analytics-top-videos").innerHTML = `<p class="muted small">Enable YouTube Analytics API to view top videos.</p>`;
    return;
  }

  const s28 = an.summary_28d || {};
  const s7 = an.summary_7d || {};
  const hrs28 = (Number(s28.estimatedMinutesWatched || 0) / 60).toFixed(1);
  const netSubs = Number(s28.subscribersGained || 0) - Number(s28.subscribersLost || 0);

  $("an-views-28").textContent = Number(s28.views || 0).toLocaleString();
  $("an-views-7").textContent = `Last 7 days: ${Number(s7.views || 0).toLocaleString()} views`;
  $("an-watch-28").textContent = `${Math.round(Number(s28.estimatedMinutesWatched || 0)).toLocaleString()} min (${hrs28}h)`;
  $("an-watch-7").textContent = `Last 7 days: ${Math.round(Number(s7.estimatedMinutesWatched || 0)).toLocaleString()} min`;
  $("an-ret-28").textContent = `${Number(s28.averageViewPercentage || 0).toFixed(1)}%`;
  $("an-dur-28").textContent = `Avg duration: ${Math.round(Number(s28.averageViewDuration || 0))}s`;
  $("an-subs-28").textContent = `${netSubs >= 0 ? "+" : ""}${netSubs} net (+${Number(s28.subscribersGained || 0)})`;
  $("an-engage-28").textContent = `Likes: ${Number(s28.likes || 0)} · Comments: ${Number(s28.comments || 0)} · Shares: ${Number(s28.shares || 0)}`;

  const daily = an.daily_trend || [];
  renderDailyChartSvg(daily);
  const dBody = $("analytics-daily-tbody");
  if (!daily.length) {
    dBody.innerHTML = `<tr><td colspan="6" class="muted">No daily trend rows available yet.</td></tr>`;
  } else {
    dBody.innerHTML = daily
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
  }

  const titleMap = {};
  videos.forEach((v) => { titleMap[v.video_id] = v.title; });
  const topWrap = $("analytics-top-videos");
  const tops = an.top_videos || [];
  if (!tops.length) {
    topWrap.innerHTML = `<p class="muted small">No top video breakdown available yet.</p>`;
  } else {
    topWrap.innerHTML = tops
      .map((tv) => {
        const retPct = Math.min(100, Math.max(0, Number(tv.averageViewPercentage || 0)));
        return `
        <div class="item-card">
          <div class="item-head">
            <h3>${escapeHtml(titleMap[tv.video] || tv.video)}</h3>
            <span class="pill pill-ok">${retPct.toFixed(1)}% retention</span>
          </div>
          <p class="muted small" style="margin:0">${Number(tv.views || 0).toLocaleString()} views · ${Math.round(Number(tv.estimatedMinutesWatched || 0)).toLocaleString()} min watched · Avg ${Math.round(Number(tv.averageViewDuration || 0))}s · +${Number(tv.subscribersGained || 0)} subscribers</p>
          <div class="retention-bar-track"><div class="retention-bar-fill" style="width:${retPct.toFixed(1)}%"></div></div>
        </div>`;
      })
      .join("");
  }
}

function renderDailyChartSvg(dailyRows) {
  const host = $("analytics-daily-chart");
  if (!host) return;
  if (!dailyRows || !dailyRows.length) {
    host.innerHTML = "";
    return;
  }
  const w = Math.max(580, dailyRows.length * 46);
  const h = 180;
  const maxViews = Math.max(10, ...dailyRows.map((d) => Number(d.views || 0)));
  const bars = dailyRows
    .map((d, idx) => {
      const val = Number(d.views || 0);
      const barH = Math.max(4, Math.round((val / maxViews) * 116));
      const x = 16 + idx * 44;
      const y = 140 - barH;
      const shortDay = String(d.day || "").slice(5);
      return `
        <g>
          <rect x="${x}" y="${y}" width="26" height="${barH}" rx="6" fill="#38bdf8" opacity="0.88" />
          <text x="${x + 13}" y="${y - 6}" text-anchor="middle" fill="#f8fafc" font-size="11">${val}</text>
          <text x="${x + 13}" y="162" text-anchor="middle" fill="#cbd5e1" font-size="10">${escapeHtml(shortDay)}</text>
        </g>`;
    })
    .join("");
  host.innerHTML = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="presentation">${bars}</svg>`;
}

/* ==================== ACTIVITY & HEALTH PAGE ==================== */

function renderActivityPage(snap) {
  renderConfigStatus(snap.config_status || {});
  renderFilteredUpdatesFeed();
  renderWorkflowRuns(snap.workflow && snap.workflow.workflow_runs ? snap.workflow.workflow_runs : []);
}

function renderConfigStatus(statusMap) {
  const wrap = $("config-status-pills");
  if (!wrap) return;
  const labels = [
    ["GEMINI_API_KEY", "Gemini AI"],
    ["YT_REFRESH_TOKEN", "YouTube + Analytics"],
    ["TELEGRAM_BOT_TOKEN", "Telegram Bot"],
    ["GH_PAT", "Workflow Trigger PAT"]
  ];
  wrap.innerHTML = labels
    .map(([k, title]) => {
      const ok = Boolean(statusMap && statusMap[k]);
      return `<span class="pill ${ok ? "pill-ok" : "pill-warn"}">${escapeHtml(title)}: ${ok ? "Connected" : "Missing"}</span>`;
    })
    .join("");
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
    el.innerHTML = `<div class="item-card muted small">No updates match this filter yet.</div>`;
    return;
  }
  el.innerHTML = items
    .map(
      (it) => `
      <div class="item-card">
        <div class="item-head">
          <h3>${escapeHtml(it.title || it.event || "Update")}</h3>
          <span class="muted tiny">${escapeHtml(it.timestamp_ist || "")}</span>
        </div>
        <div class="msg-text small">${formatSimpleMarkdown(it.message || "")}</div>
      </div>`
    )
    .join("");
}

function renderWorkflowRuns(runs) {
  const el = $("workflow-runs-list");
  if (!el) return;
  if (!runs.length) {
    el.innerHTML = `<div class="item-card muted small">No GitHub Actions runs found.</div>`;
    return;
  }
  el.innerHTML = runs
    .map((r) => {
      const active = r.status === "in_progress" || r.status === "queued";
      const cls = active ? "pill-info" : r.conclusion === "success" ? "pill-ok" : "pill-warn";
      const label = active ? r.status : r.conclusion || r.status;
      return `
        <div class="item-card">
          <div class="item-head">
            <h3>Run #${escapeHtml(r.id)} · ${escapeHtml(r.event || "")}</h3>
            <span class="pill ${cls}">${escapeHtml(label)}</span>
          </div>
          <p class="muted tiny" style="margin:0 0 10px">${escapeHtml(r.created_ist || "")}${r.active_step ? ` · Stage: ${escapeHtml(r.active_step)}` : ""}</p>
          <div class="row-wrap">
            <a href="${escapeHtml(r.url || "#")}" target="_blank" rel="noopener" class="btn btn-ghost" aria-label="View GitHub logs for run #${escapeHtml(r.id)}">View Logs</a>
            ${active ? `<button type="button" class="btn btn-danger cancel-run-btn" data-run-id="${escapeHtml(r.id)}" aria-label="Cancel running workflow #${escapeHtml(r.id)}">Cancel</button>` : ""}
          </div>
        </div>`;
    })
    .join("");

  el.querySelectorAll(".cancel-run-btn").forEach((b) => {
    b.addEventListener("click", () => cancelWorkflowRun(b.dataset.runId));
  });
}

/* ==================== ASSISTANT CHAT PERSISTENCE ==================== */

function getStoredChatMessages() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORAGE_CHAT_KEY) || "[]");
    if (Array.isArray(arr) && arr.length) return arr;
  } catch {}
  return [{ role: "assistant", speaker: "Steps of Tomorrow AI", text: DEFAULT_AI_GREETING }];
}

function saveStoredChatMessages(arr) {
  try {
    localStorage.setItem(STORAGE_CHAT_KEY, JSON.stringify(arr.slice(-36)));
  } catch {}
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
  thinkEl.innerHTML = `<h3 class="msg-speaker">Steps of Tomorrow AI</h3><div class="msg-text muted">Researching live channel data and workflow...</div>`;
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

/* ==================== BACKEND ACTIONS ==================== */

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
      btn.textContent = btn.dataset.origLabel || btn.textContent.replace("Refreshing...", "Refresh Data");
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
    setAlertBox($("trigger-feedback"), `Workflow started! Estimated time: 3 to 5 minutes. Run URL: ${res.run_url || ""}`, false);
    refreshDashboard(true);
  } catch (err) {
    setAlertBox($("trigger-feedback"), err.message, true);
  } finally {
    buttonEl.disabled = false;
    buttonEl.textContent = orig;
  }
}

async function updateVideoSchedule(videoId, privacyStatus, publishAt, btnEl) {
  const orig = btnEl.textContent;
  btnEl.disabled = true;
  btnEl.textContent = "Updating...";
  try {
    await callBackend("control_update_video", {
      params: { video_id: videoId, privacy_status: privacyStatus, publish_at: publishAt }
    });
    announce("YouTube video schedule updated.");
    closeRescheduleDrawer();
    await refreshDashboard(true);
  } catch (err) {
    announce(err.message, true);
    alert(err.message);
  } finally {
    btnEl.disabled = false;
    btnEl.textContent = orig;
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

/* ==================== BOOTSTRAP ==================== */

document.addEventListener("DOMContentLoaded", async () => {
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
      announce(open ? "Studio menu opened." : "Studio menu closed.");
    });
  }

  if ($("logout-btn")) {
    $("logout-btn").addEventListener("click", async () => {
      try { await callBackend("auth_logout"); } catch {}
      clearSession();
      redirectToAuth("You have signed out.");
    });
  }

  // Auth form handlers (only present on index.html)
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
      emailEl.removeAttribute("aria-invalid");
      pwEl.removeAttribute("aria-invalid");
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

  // Assistant page bindings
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

  // Create & Schedule page bindings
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

  // Videos page bindings
  if ($("video-search-input")) {
    $("video-search-input").addEventListener("input", renderFilteredYouTubeVideos);
  }
  if ($("video-filter-select")) {
    $("video-filter-select").addEventListener("change", renderFilteredYouTubeVideos);
  }
  if ($("resched-drawer")) {
    $("resched-drawer").addEventListener("submit", (e) => {
      e.preventDefault();
      const iso = $("resched-iso-input").value.trim();
      if (state.reschedVideoId && iso) {
        updateVideoSchedule(state.reschedVideoId, "private", iso, $("resched-save-btn"));
      }
    });
    $("resched-cancel-btn").addEventListener("click", closeRescheduleDrawer);
  }

  // Activity page bindings
  if ($("feed-filter-select")) {
    $("feed-filter-select").addEventListener("change", renderFilteredUpdatesFeed);
  }
  if ($("manual-secrets-form")) {
    $("manual-secrets-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const alertBox = $("manual-secrets-alert");
      const secrets = {};
      const tgVal = $("sec-tg-tok").value.trim();
      const ghVal = $("sec-gh-pat").value.trim();
      const gmVal = $("sec-gemini").value.trim();
      if (tgVal) secrets.TELEGRAM_BOT_TOKEN = tgVal;
      if (ghVal) secrets.GH_PAT = ghVal;
      if (gmVal) secrets.GEMINI_API_KEY = gmVal;
      if (!Object.keys(secrets).length) {
        setAlertBox(alertBox, "Enter at least one credential field to save.", true);
        return;
      }
      const btn = $("manual-secrets-btn");
      btn.disabled = true;
      try {
        const res = await callBackend("setup_sync_config", { secrets });
        $("sec-tg-tok").value = "";
        $("sec-gh-pat").value = "";
        $("sec-gemini").value = "";
        setAlertBox(alertBox, `Saved: ${(res.updated_keys || []).join(", ")}. Telegram webhook ok=${Boolean(res.webhook && res.webhook.ok)}`, false);
        renderConfigStatus(res.status || {});
      } catch (err) {
        setAlertBox(alertBox, err.message, true);
      } finally {
        btn.disabled = false;
      }
    });
  }

  // Verify session on startup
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
