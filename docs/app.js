/* Steps of Tomorrow — English Accessible GitHub Pages Portal (NVDA + TalkBack Ready) */

const DEFAULT_PORTAL_API_URL = "https://script.google.com/macros/s/AKfycbwzEZjWLDEgq_Yu5knX8-CsQPbpY7PCkaR1fCKvsQHkv7Qjgnc-FGgqee80wVeuwys1/exec";
const STORAGE_API_KEY = "sot_portal_api_url";
const STORAGE_TOKEN_KEY = "sot_portal_session_token";
const STORAGE_EMAIL_KEY = "sot_portal_user_email";

const state = {
  apiUrl: localStorage.getItem(STORAGE_API_KEY) || DEFAULT_PORTAL_API_URL,
  token: localStorage.getItem(STORAGE_TOKEN_KEY) || "",
  email: localStorage.getItem(STORAGE_EMAIL_KEY) || "",
  pendingEmail: "",
  resetRequested: false,
  snapshot: null,
  pollTimer: null,
  activeBlobUrl: ""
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
  }, 40);
}

function getApiUrl() {
  return (state.apiUrl || "").trim();
}

function setAuthAlert(msg, isError = false) {
  const box = $("auth-alert");
  if (!msg) {
    box.classList.add("hidden");
    box.textContent = "";
    return;
  }
  box.textContent = msg;
  box.className = `alert-box ${isError ? "alert-error" : "alert-ok"}`;
  announce(msg, isError);
}

function setTriggerAlert(msg, isError = false) {
  const box = $("trigger-feedback");
  if (!msg) {
    box.classList.add("hidden");
    box.textContent = "";
    return;
  }
  box.innerHTML = formatSimpleMarkdown(msg);
  box.className = `alert-box ${isError ? "alert-error" : "alert-ok"}`;
  announce(msg, isError);
}

async function callBackend(action, extra = {}) {
  const url = getApiUrl();
  if (!url) {
    throw new Error("Backend Web App URL is not configured. Open Backend Connection Settings below to paste your Google Apps Script URL.");
  }
  const resp = await fetch(url, {
    method: "POST",
    body: JSON.stringify({ action, token: state.token, ...extra })
  });
  const text = await resp.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Invalid response received from backend server. Verify your Apps Script Web App deployment.");
  }
  if (data.auth_required) {
    clearSession();
    showAuthView("Your session expired. Please sign in again.", true);
    throw new Error(data.error || "Authentication required");
  }
  if (!data.ok) {
    throw new Error(data.error || "Request failed.");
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
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function showAuthView(alertMsg = "", isError = false) {
  $("auth-view").classList.remove("hidden");
  $("auth-view").hidden = false;
  $("portal-view").classList.add("hidden");
  $("portal-view").hidden = true;
  setAuthAlert(alertMsg, isError);
}

function showPortalView() {
  $("auth-view").classList.add("hidden");
  $("auth-view").hidden = true;
  $("portal-view").classList.remove("hidden");
  $("portal-view").hidden = false;
  announce("Signed in to Steps of Tomorrow Creator Control Portal.");
  refreshDashboard();
}

function switchAuthTab(tabName) {
  document.querySelectorAll("[data-auth-tab]").forEach((btn) => {
    const selected = btn.dataset.authTab === tabName;
    btn.classList.toggle("active", selected);
    btn.setAttribute("aria-selected", String(selected));
    btn.tabIndex = selected ? 0 : -1;
  });
  const map = {
    login: $("login-form"),
    signup: $("signup-form"),
    reset: $("reset-form"),
    verify: $("verify-form")
  };
  Object.keys(map).forEach((k) => {
    const form = map[k];
    const show = k === tabName;
    form.classList.toggle("hidden", !show);
    form.hidden = !show;
  });
  setAuthAlert("");
}

function switchMainTab(tabName) {
  document.querySelectorAll("[data-main-tab]").forEach((btn) => {
    const selected = btn.dataset.mainTab === tabName;
    btn.classList.toggle("active", selected);
    btn.setAttribute("aria-selected", String(selected));
    btn.tabIndex = selected ? 0 : -1;
  });
  document.querySelectorAll("[role='tabpanel'][id^='tab-']").forEach((panel) => {
    const show = panel.id === `tab-${tabName}`;
    panel.classList.toggle("active", show);
    panel.classList.toggle("hidden", !show);
    panel.hidden = !show;
  });
}

function bindTablistKeyboard(tablistSelector, onSelectTab) {
  const list = document.querySelector(tablistSelector);
  if (!list) return;
  list.addEventListener("keydown", (e) => {
    const tabs = Array.from(list.querySelectorAll("[role='tab']"));
    const idx = tabs.indexOf(document.activeElement);
    if (idx === -1) return;
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = tabs.length - 1;
    if (nextIdx !== -1) {
      e.preventDefault();
      tabs[nextIdx].focus();
      onSelectTab(tabs[nextIdx]);
    }
  });
}

function updateBackendStatusHint() {
  const input = $("backend-url-input");
  const hint = $("backend-status-hint");
  input.value = getApiUrl();
  hint.textContent = getApiUrl()
    ? "Backend server URL is configured."
    : "No backend Web App URL configured yet.";
}

/* ==================== PORTAL RENDERING ==================== */

function renderDashboard(snap) {
  state.snapshot = snap;
  const ch = snap.channel || {};
  const sd = snap.schedule_decision || {};
  const an = snap.analytics || {};
  const wf = snap.workflow || {};

  $("header-channel-title").textContent = ch.title || "Steps of Tomorrow";
  $("header-sync-time").textContent = `Last synced: ${snap.synced_at_ist || "-"} (${snap.email || state.email})`;

  $("kpi-channel").textContent = `${Number(ch.subscribers || 0)} subscribers · ${Number(ch.total_views || 0)} views`;
  $("kpi-channel-sub").textContent = `Total videos: ${Number(ch.video_count || 0)} (${ch.custom_url || "@stepsoftomorrow"})`;

  const pill = $("today-status-pill");
  if (sd.will_produce_today) {
    const fmts = (sd.formats_needed_today || []).join(" + ").toUpperCase() || "SHORT";
    $("kpi-today-decision").textContent = `Yes — ${fmts} needed today`;
    $("kpi-today-sub").textContent = `No ${fmts} is scheduled yet for ${sd.today_ist}.`;
    pill.textContent = `Producing today (${fmts})`;
    pill.className = "pill pill-warn";
  } else {
    $("kpi-today-decision").textContent = "No — Today is already covered";
    const schedUntil = sd.scheduled_until ? `Scheduled through ${sd.scheduled_until}` : "Covered today";
    $("kpi-today-sub").textContent = `${schedUntil} (${(sd.today_videos || []).length} video scheduled today)`;
    pill.textContent = "Today covered";
    pill.className = "pill pill-ok";
  }

  if (an.available && an.summary_28d) {
    const s28 = an.summary_28d;
    const hrs = (Number(s28.estimatedMinutesWatched || 0) / 60).toFixed(1);
    const ret = Number(s28.averageViewPercentage || 0).toFixed(1);
    $("kpi-analytics").textContent = `${Number(s28.views || 0)} views · ${hrs}h watch time`;
    $("kpi-analytics-sub").textContent = `Avg retention: ${ret}% · New subscribers: +${Number(s28.subscribersGained || 0)}`;
  } else {
    $("kpi-analytics").textContent = "API setup pending";
    $("kpi-analytics-sub").textContent = an.error
      ? String(an.error).slice(0, 95)
      : "Enable YouTube Analytics API & yt-analytics.readonly OAuth scope in Google Cloud.";
  }

  renderLiveJobBanner(wf.workflow_runs || []);
  renderTestVideos(snap.notifications || []);
  renderYouTubeVideos(snap.videos || []);
  renderUpdatesFeed(snap.notifications || []);
  renderWorkflowRuns(wf.workflow_runs || []);
  renderConfigStatus(snap.config_status || {});
  renderAnalyticsDetail(an, snap.videos || []);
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

function renderLiveJobBanner(runs) {
  const activeRun = runs.find((r) => r.status === "in_progress" || r.status === "queued");
  const banner = $("live-job-banner");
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
  const stepTxt = activeRun.active_step ? `Current stage: ${activeRun.active_step}` : "Running on GitHub Actions";
  $("live-job-detail").textContent = `${stepTxt} · Estimated total duration: 3 to 5 minutes · Started: ${activeRun.created_ist || ""}`;
  $("live-job-link").href = activeRun.url || "#";
  const pct = activeRun.status === "queued" ? 18 : 65;
  $("live-job-bar").style.width = `${pct}%`;
  $("live-job-progressbar").setAttribute("aria-valuenow", String(pct));
  $("live-job-cancel-btn").setAttribute("aria-label", `Cancel workflow run number ${activeRun.id}`);
  $("live-job-cancel-btn").onclick = () => cancelWorkflowRun(activeRun.id);
  scheduleRefresh(8000);
}

function scheduleRefresh(intervalMs) {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(() => {
    if (state.token && !$("portal-view").classList.contains("hidden")) {
      refreshDashboard(true);
    }
  }, intervalMs);
}

function renderTestVideos(notifications) {
  const container = $("test-videos-list");
  const testItems = notifications.filter((n) => n && n.metadata && n.metadata.tg_file_id);
  if (testItems.length === 0) {
    container.innerHTML = `<div class="feed-item muted">No test video previews recorded yet. Select "Test Video Only" in Controls or ask the AI assistant to generate and send a test video.</div>`;
    return;
  }
  container.innerHTML = testItems
    .map((item) => {
      const title = (item.metadata && item.metadata.title) || item.title || "Test Video";
      return `
      <article class="feed-item">
        <div class="feed-item-head">
          <h3>${escapeHtml(title)}</h3>
          <span class="muted tiny">${escapeHtml(item.timestamp_ist || "")}</span>
        </div>
        <div class="feed-item-body small muted">${escapeHtml(item.message || "")}</div>
        <div style="margin-top:10px">
          <button type="button" class="btn btn-primary play-test-btn"
            aria-label="Play test video on website: ${escapeHtml(title)}"
            data-file-id="${escapeHtml(item.metadata.tg_file_id)}"
            data-title="${escapeHtml(title)}">
            Play on Website
          </button>
        </div>
      </article>`;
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
  btnEl.textContent = "Loading video...";
  announce("Loading test video preview, please wait.");
  try {
    const res = await callBackend("get_test_video", { file_id: fileId });
    const binary = atob(res.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: res.mime_type || "video/mp4" });
    if (state.activeBlobUrl) URL.revokeObjectURL(state.activeBlobUrl);
    state.activeBlobUrl = URL.createObjectURL(blob);

    const stage = $("test-video-stage");
    stage.classList.remove("hidden");
    stage.hidden = false;
    const player = $("web-test-player");
    player.src = state.activeBlobUrl;
    player.setAttribute("aria-label", `Test video player: ${title || "Steps of Tomorrow"}`);
    $("player-video-title").textContent = title || "Steps of Tomorrow Test Video";
    $("player-download-link").href = state.activeBlobUrl;
    $("test-player-heading").focus();
    announce(`Test video loaded and ready to play: ${title || ""}`);
    player.play().catch(() => {});
  } catch (err) {
    announce(`Failed to load video: ${err.message}`, true);
    alert(err.message);
  } finally {
    btnEl.disabled = false;
    btnEl.textContent = orig;
  }
}

function renderYouTubeVideos(videos) {
  const tbody = $("youtube-videos-tbody");
  if (!videos.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">No YouTube videos found on channel.</td></tr>`;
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
        ? `<div class="row-inline">
             <button type="button" class="btn btn-primary pub-now-btn" data-vid="${escapeHtml(v.video_id)}" aria-label="Publish ${escapeHtml(v.title)} immediately">Publish Now</button>
             <button type="button" class="btn btn-secondary resched-btn" data-vid="${escapeHtml(v.video_id)}" aria-label="Change schedule time for ${escapeHtml(v.title)}">Reschedule</button>
           </div>`
        : `<a href="${escapeHtml(v.url)}" target="_blank" rel="noopener" class="btn btn-ghost" aria-label="Watch ${escapeHtml(v.title)} on YouTube">Open</a>`;
      return `
        <tr>
          <td>
            <a href="${escapeHtml(v.url)}" target="_blank" rel="noopener" style="color:#fff;font-weight:600;text-decoration:none">${escapeHtml(v.title)}</a>
            <div class="tiny muted">${escapeHtml(v.format || "").toUpperCase()} · ${Number(v.duration_sec || 0)}s</div>
          </td>
          <td>${badge}</td>
          <td class="small">${escapeHtml(timeTxt)}</td>
          <td class="small">${Number(v.views || 0)} views / ${Number(v.likes || 0)} likes</td>
          <td>${actionBtns}</td>
        </tr>`;
    })
    .join("");

  tbody.querySelectorAll(".pub-now-btn").forEach((b) => {
    b.addEventListener("click", () => updateVideoSchedule(b.dataset.vid, "public", "now", b));
  });
  tbody.querySelectorAll(".resched-btn").forEach((b) => {
    b.addEventListener("click", () => {
      const nextIso = prompt("Enter new IST schedule timestamp (example: 2026-12-26T18:30:00+05:30):");
      if (nextIso && nextIso.trim()) {
        updateVideoSchedule(b.dataset.vid, "private", nextIso.trim(), b);
      }
    });
  });
}

function renderUpdatesFeed(items) {
  const el = $("updates-feed-list");
  if (!items.length) {
    el.innerHTML = `<div class="feed-item muted">No automated notifications recorded yet.</div>`;
    return;
  }
  el.innerHTML = items
    .map(
      (it) => `
      <article class="feed-item">
        <div class="feed-item-head">
          <h3>${escapeHtml(it.title || it.event || "Update")}</h3>
          <span class="muted tiny">${escapeHtml(it.timestamp_ist || "")}</span>
        </div>
        <div class="feed-item-body">${formatSimpleMarkdown(it.message || "")}</div>
      </article>`
    )
    .join("");
}

function renderWorkflowRuns(runs) {
  const el = $("workflow-runs-list");
  if (!runs.length) {
    el.innerHTML = `<div class="feed-item muted">No GitHub Actions runs found.</div>`;
    return;
  }
  el.innerHTML = runs
    .map((r) => {
      const active = r.status === "in_progress" || r.status === "queued";
      const cls = active ? "pill-info" : r.conclusion === "success" ? "pill-ok" : "pill-warn";
      const label = active ? r.status : r.conclusion || r.status;
      return `
        <article class="feed-item">
          <div class="feed-item-head">
            <h3>Run #${escapeHtml(r.id)} · ${escapeHtml(r.event || "")}</h3>
            <span class="pill ${cls}">${escapeHtml(label)}</span>
          </div>
          <div class="muted tiny">${escapeHtml(r.created_ist || "")}${r.active_step ? ` · Stage: ${escapeHtml(r.active_step)}` : ""}</div>
          <div class="row-inline" style="margin-top:8px">
            <a href="${escapeHtml(r.url || "#")}" target="_blank" rel="noopener" class="btn btn-ghost" aria-label="View GitHub logs for run #${escapeHtml(r.id)}">View Logs</a>
            ${active ? `<button type="button" class="btn btn-danger cancel-run-btn" data-run-id="${escapeHtml(r.id)}" aria-label="Cancel running workflow #${escapeHtml(r.id)}">Cancel</button>` : ""}
          </div>
        </article>`;
    })
    .join("");

  el.querySelectorAll(".cancel-run-btn").forEach((b) => {
    b.addEventListener("click", () => cancelWorkflowRun(b.dataset.runId));
  });
}

function renderAnalyticsDetail(an, videos) {
  const el = $("analytics-detail-body");
  if (!an.available) {
    el.innerHTML = `
      <article class="feed-item">
        <h3>YouTube Analytics API Not Enabled Yet</h3>
        <p class="muted small">${escapeHtml(an.error || "Enable YouTube Analytics API in Google Cloud Console and authorize yt-analytics.readonly scope to see detailed retention and watch time.")}</p>
      </article>`;
    return;
  }
  const s28 = an.summary_28d || {};
  const s7 = an.summary_7d || {};
  const titleMap = {};
  (videos || []).forEach((v) => { titleMap[v.video_id] = v.title; });
  const topRows = (an.top_videos || [])
    .map(
      (tv) => `
      <article class="feed-item">
        <div class="feed-item-head">
          <h3>${escapeHtml(titleMap[tv.video] || tv.video)}</h3>
          <span class="pill pill-ok">${Number(tv.averageViewPercentage || 0).toFixed(1)}% avg retention</span>
        </div>
        <div class="muted small">${Number(tv.views || 0)} views · ${Math.round(Number(tv.estimatedMinutesWatched || 0))} minutes watched · +${Number(tv.subscribersGained || 0)} subscribers</div>
      </article>`
    )
    .join("");

  el.innerHTML = `
    <article class="feed-item">
      <h3>28-Day vs 7-Day Channel Summary</h3>
      <p class="small">Last 28 days: <strong>${Number(s28.views || 0)}</strong> views, <strong>${Math.round(Number(s28.estimatedMinutesWatched || 0))}</strong> watch minutes, average view duration <strong>${Math.round(Number(s28.averageViewDuration || 0))}s</strong>.</p>
      <p class="small">Last 7 days: <strong>${Number(s7.views || 0)}</strong> views, <strong>${Math.round(Number(s7.estimatedMinutesWatched || 0))}</strong> watch minutes, subscribers gained <strong>+${Number(s7.subscribersGained || 0)}</strong>.</p>
    </article>
    ${topRows || ""}`;
}

/* ==================== USER ACTIONS ==================== */

async function refreshDashboard(silent = false) {
  const btn = $("refresh-btn");
  if (!silent) {
    btn.disabled = true;
    btn.textContent = "Refreshing...";
  }
  try {
    const snap = await callBackend("dashboard_snapshot");
    renderDashboard(snap);
    if (!silent) announce("Channel data refreshed.");
  } catch (err) {
    if (!silent) {
      announce(err.message, true);
      alert(err.message);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = "Refresh Data";
  }
}

async function sendChatQuestion(questionText) {
  const log = $("chat-messages");
  const msgArticle = document.createElement("article");
  msgArticle.className = "chat-msg user";
  msgArticle.innerHTML = `<h3 class="msg-meta">You</h3><div class="msg-body">${escapeHtml(questionText)}</div>`;
  log.appendChild(msgArticle);

  const thinkingArticle = document.createElement("article");
  thinkingArticle.className = "chat-msg assistant";
  thinkingArticle.innerHTML = `<h3 class="msg-meta">Steps of Tomorrow AI</h3><div class="msg-body muted">Researching live channel data and workflow...</div>`;
  log.appendChild(thinkingArticle);
  log.scrollTop = log.scrollHeight;

  $("chat-send-btn").disabled = true;
  $("chat-send-btn").setAttribute("aria-busy", "true");
  try {
    const res = await callBackend("chat_ask", { message: questionText });
    const toolsBadge = res.tools_used && res.tools_used.length
      ? ` · Tools: ${res.tools_used.join(", ")}`
      : "";
    thinkingArticle.innerHTML = `<h3 class="msg-meta">Steps of Tomorrow AI (${escapeHtml(res.model || "")}${escapeHtml(toolsBadge)})</h3><div class="msg-body">${formatSimpleMarkdown(res.answer || "")}</div>`;
    announce(`AI replied: ${String(res.answer || "").slice(0, 180)}`);
    refreshDashboard(true);
  } catch (err) {
    thinkingArticle.innerHTML = `<h3 class="msg-meta">Error</h3><div class="msg-body">${escapeHtml(err.message)}</div>`;
    announce(`Assistant error: ${err.message}`, true);
  } finally {
    $("chat-send-btn").disabled = false;
    $("chat-send-btn").removeAttribute("aria-busy");
    log.scrollTop = log.scrollHeight;
  }
}

async function triggerWorkflowControl(params, buttonEl) {
  const orig = buttonEl.textContent;
  buttonEl.disabled = true;
  buttonEl.textContent = "Starting...";
  setTriggerAlert("");
  try {
    const res = await callBackend("control_trigger", { params });
    setTriggerAlert(`Workflow started! Estimated build time: 3 to 5 minutes. Run URL: ${res.run_url || ""}`, false);
    refreshDashboard(true);
  } catch (err) {
    setTriggerAlert(err.message, true);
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
    refreshDashboard(true);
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

/* ==================== INITIALIZATION ==================== */

document.addEventListener("DOMContentLoaded", async () => {
  updateBackendStatusHint();

  document.querySelectorAll("[data-auth-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchAuthTab(btn.dataset.authTab);
      announce(`${btn.textContent} form selected.`);
    });
  });

  document.querySelectorAll("[data-main-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchMainTab(btn.dataset.mainTab);
      announce(`${btn.textContent} tab selected.`);
    });
  });

  bindTablistKeyboard(".auth-tabs", (btn) => {
    switchAuthTab(btn.dataset.authTab);
    announce(`${btn.textContent} tab`);
  });

  bindTablistKeyboard(".main-nav", (btn) => {
    switchMainTab(btn.dataset.mainTab);
    announce(`${btn.textContent} tab`);
  });

  document.querySelectorAll("[data-toggle-pw]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = $(btn.dataset.togglePw);
      if (!target) return;
      const show = target.type === "password";
      target.type = show ? "text" : "password";
      btn.setAttribute("aria-pressed", String(show));
      btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
      btn.textContent = show ? "Hide" : "Show";
    });
  });

  $("save-backend-btn").addEventListener("click", () => {
    const val = $("backend-url-input").value.trim();
    state.apiUrl = val;
    localStorage.setItem(STORAGE_API_KEY, val);
    updateBackendStatusHint();
    setAuthAlert("Backend server URL saved.", false);
  });

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    setAuthAlert("");
    const emailEl = $("login-email");
    const pwEl = $("login-password");
    emailEl.removeAttribute("aria-invalid");
    pwEl.removeAttribute("aria-invalid");
    try {
      const res = await callBackend("auth_login", {
        email: emailEl.value.trim(),
        password: pwEl.value
      });
      if (res.needs_verification) {
        state.pendingEmail = res.email;
        $("verify-email-label").textContent = res.email;
        switchAuthTab("verify");
        setAuthAlert(res.message, false);
        $("verify-otp").focus();
        return;
      }
      saveSession(res.token, res.email);
      showPortalView();
    } catch (err) {
      pwEl.setAttribute("aria-invalid", "true");
      setAuthAlert(err.message, true);
    }
  });

  $("signup-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    setAuthAlert("");
    const pw = $("signup-password").value;
    if (pw !== $("signup-confirm").value) {
      $("signup-confirm").setAttribute("aria-invalid", "true");
      setAuthAlert("Passwords do not match.", true);
      return;
    }
    try {
      const res = await callBackend("auth_signup", {
        email: $("signup-email").value.trim(),
        password: pw
      });
      state.pendingEmail = res.email;
      $("verify-email-label").textContent = res.email;
      switchAuthTab("verify");
      setAuthAlert(res.message, false);
      $("verify-otp").focus();
    } catch (err) {
      setAuthAlert(err.message, true);
    }
  });

  $("verify-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    setAuthAlert("");
    try {
      const res = await callBackend("auth_verify_email", {
        email: state.pendingEmail,
        otp: $("verify-otp").value.trim()
      });
      saveSession(res.token, res.email);
      showPortalView();
    } catch (err) {
      $("verify-otp").setAttribute("aria-invalid", "true");
      setAuthAlert(err.message, true);
    }
  });

  $("resend-verify-btn").addEventListener("click", async () => {
    try {
      const res = await callBackend("auth_resend_otp", { email: state.pendingEmail, purpose: "verify" });
      setAuthAlert(res.message, false);
    } catch (err) {
      setAuthAlert(err.message, true);
    }
  });

  $("reset-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    setAuthAlert("");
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
        setAuthAlert(res.message, false);
        $("reset-otp").focus();
      } else {
        const res = await callBackend("auth_reset_password", {
          email,
          otp: $("reset-otp").value.trim(),
          new_password: $("reset-new-password").value
        });
        saveSession(res.token, res.email);
        showPortalView();
      }
    } catch (err) {
      setAuthAlert(err.message, true);
    }
  });

  $("logout-btn").addEventListener("click", async () => {
    try { await callBackend("auth_logout"); } catch {}
    clearSession();
    showAuthView("You have signed out.");
  });

  $("refresh-btn").addEventListener("click", () => refreshDashboard());

  $("chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const txt = $("chat-input").value.trim();
    if (!txt) return;
    $("chat-input").value = "";
    sendChatQuestion(txt);
  });

  document.querySelectorAll("[data-prompt]").forEach((chip) => {
    chip.addEventListener("click", () => sendChatQuestion(chip.dataset.prompt));
  });

  $("chat-reset-btn").addEventListener("click", async () => {
    try {
      await callBackend("chat_reset");
      $("chat-messages").innerHTML = `<article class="chat-msg assistant"><h3 class="msg-meta">Steps of Tomorrow AI</h3><div class="msg-body">Conversation cleared. Ask a new question in English or Hindi.</div></article>`;
      announce("Chat history cleared.");
    } catch (err) {
      alert(err.message);
    }
  });

  $("ctrl-publish-mode").addEventListener("change", () => {
    const mode = $("ctrl-publish-mode").value;
    const isCustom = mode === "custom";
    $("ctrl-custom-time-wrap").classList.toggle("hidden", !isCustom);
    $("ctrl-custom-time-wrap").hidden = !isCustom;
  });

  $("trigger-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const mode = $("ctrl-publish-mode").value;
    const params = {
      video_type: $("ctrl-video-type").value,
      topic: $("ctrl-topic").value.trim(),
      notify_lang: $("ctrl-notify-lang").value,
      force_run: $("ctrl-force-run").checked,
      send_to_telegram: $("ctrl-send-tg").checked || mode === "test_only",
      dry_run: mode === "test_only",
      publish_now: mode === "now",
      viral_time_ist: mode === "custom" ? ($("ctrl-viral-time").value.trim() || "auto") : "auto",
      publish_at: mode === "custom" ? $("ctrl-publish-at").value.trim() : ""
    };
    triggerWorkflowControl(params, $("trigger-submit-btn"));
  });

  $("btn-night-summary").addEventListener("click", (e) => {
    triggerWorkflowControl({ night_summary: true, notify_lang: $("ctrl-notify-lang").value }, e.currentTarget);
  });
  $("btn-self-audit").addEventListener("click", (e) => {
    triggerWorkflowControl({ audit_only: true }, e.currentTarget);
  });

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
    if (Object.keys(secrets).length === 0) {
      alertBox.textContent = "Enter at least one credential field to save.";
      alertBox.className = "alert-box alert-error";
      return;
    }
    const btn = $("manual-secrets-btn");
    btn.disabled = true;
    try {
      const res = await callBackend("setup_sync_config", { secrets });
      $("sec-tg-tok").value = "";
      $("sec-gh-pat").value = "";
      $("sec-gemini").value = "";
      alertBox.textContent = `Saved: ${(res.updated_keys || []).join(", ")}. Telegram webhook ok=${Boolean(res.webhook && res.webhook.ok)}`;
      alertBox.className = "alert-box alert-ok";
      renderConfigStatus(res.status || {});
      announce("Cloud credentials saved securely.");
    } catch (err) {
      alertBox.textContent = err.message;
      alertBox.className = "alert-box alert-error";
      announce(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  if (state.token && getApiUrl()) {
    try {
      await callBackend("auth_me");
      showPortalView();
    } catch {
      clearSession();
      showAuthView();
    }
  } else {
    showAuthView();
  }
});
