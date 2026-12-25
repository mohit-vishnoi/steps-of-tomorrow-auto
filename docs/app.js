/* Steps of Tomorrow — GitHub Pages Creator Portal Frontend (Zero secrets stored client-side) */

const DEFAULT_PORTAL_API_URL = "";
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
}

async function callBackend(action, extra = {}) {
  const url = getApiUrl();
  if (!url) {
    throw new Error("बैकएंड सर्वर URL सेट नहीं है। नीचे 'बैकएंड सर्वर कनेक्शन सेटिंग' में Apps Script URL डालें।");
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
    throw new Error("सर्वर से अमान्य उत्तर मिला। कृपया Apps Script URL और डिप्लॉयमेंट जाँचें।");
  }
  if (data.auth_required) {
    clearSession();
    showAuthView("सत्र समाप्त हो गया है। कृपया पुनः लॉगिन करें।", true);
    throw new Error(data.error || "Authentication required");
  }
  if (!data.ok) {
    throw new Error(data.error || "अनुरोध विफल रहा।");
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
  $("portal-view").classList.add("hidden");
  setAuthAlert(alertMsg, isError);
}

function showPortalView() {
  $("auth-view").classList.add("hidden");
  $("portal-view").classList.remove("hidden");
  refreshDashboard();
}

function switchAuthTab(tabName) {
  document.querySelectorAll("[data-auth-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.authTab === tabName);
  });
  $("login-form").classList.toggle("hidden", tabName !== "login");
  $("signup-form").classList.toggle("hidden", tabName !== "signup");
  $("reset-form").classList.toggle("hidden", tabName !== "reset");
  $("verify-form").classList.toggle("hidden", tabName !== "verify");
  setAuthAlert("");
}

function updateBackendStatusHint() {
  const input = $("backend-url-input");
  const hint = $("backend-status-hint");
  input.value = getApiUrl();
  hint.textContent = getApiUrl()
    ? "कनेक्टेड सर्वर सेट है।"
    : "अभी Apps Script Web App URL जुड़ा नहीं है।";
}

/* ==================== RENDERING PORTAL DATA ==================== */

function renderDashboard(snap) {
  state.snapshot = snap;
  const ch = snap.channel || {};
  const sd = snap.schedule_decision || {};
  const an = snap.analytics || {};
  const wf = snap.workflow || {};

  $("header-channel-title").textContent = ch.title || "Steps of Tomorrow";
  $("header-sync-time").textContent = `अंतिम अपडेट: ${snap.synced_at_ist || "-"} (${snap.email || state.email})`;

  $("kpi-channel").textContent = `${Number(ch.subscribers || 0)} सब्सक्राइबर्स · ${Number(ch.total_views || 0)} व्यूज़`;
  $("kpi-channel-sub").textContent = `कुल वीडियो: ${Number(ch.video_count || 0)} (${ch.custom_url || "@stepsoftomorrow"})`;

  const pill = $("today-status-pill");
  if (sd.will_produce_today) {
    const fmts = (sd.formats_needed_today || []).join(" + ").toUpperCase() || "SHORT";
    $("kpi-today-decision").textContent = `हाँ — नया ${fmts} बनेगा`;
    $("kpi-today-sub").textContent = `आज (${sd.today_ist}) के लिए स्थान रिक्त है।`;
    pill.textContent = `आज निर्माण होगा (${fmts})`;
    pill.className = "pill pill-warn";
  } else {
    $("kpi-today-decision").textContent = "नहीं — आज पहले से तय है";
    const schedUntil = sd.scheduled_until ? `शेड्यूल: ${sd.scheduled_until} तक` : "आज कवर है";
    $("kpi-today-sub").textContent = `${schedUntil} (${(sd.today_videos || []).length} वीडियो तय)`;
    pill.textContent = "आज शेड्यूल कवर है";
    pill.className = "pill pill-ok";
  }

  if (an.available && an.summary_28d) {
    const s28 = an.summary_28d;
    const hrs = (Number(s28.estimatedMinutesWatched || 0) / 60).toFixed(1);
    const ret = Number(s28.averageViewPercentage || 0).toFixed(1);
    $("kpi-analytics").textContent = `${Number(s28.views || 0)} व्यूज़ · ${hrs} घंटे`;
    $("kpi-analytics-sub").textContent = `औसत रिटेंशन: ${ret}% · नए सब्सक्राइबर्स: +${Number(s28.subscribersGained || 0)}`;
  } else {
    $("kpi-analytics").textContent = "अनुमति/API प्रतीक्षारत";
    $("kpi-analytics-sub").textContent = an.error
      ? String(an.error).slice(0, 90)
      : "Google Cloud में YouTube Analytics API व OAuth स्कोप सक्षम करें।";
  }

  renderLiveJobBanner(wf.workflow_runs || []);
  renderTestVideos(snap.notifications || []);
  renderYouTubeVideos(snap.videos || []);
  renderUpdatesFeed(snap.notifications || []);
  renderWorkflowRuns(wf.workflow_runs || []);
  renderAnalyticsDetail(an, snap.videos || []);
}

function renderLiveJobBanner(runs) {
  const activeRun = runs.find((r) => r.status === "in_progress" || r.status === "queued");
  const banner = $("live-job-banner");
  if (!activeRun) {
    banner.classList.add("hidden");
    scheduleRefresh(30000);
    return;
  }
  banner.classList.remove("hidden");
  $("live-job-title").textContent =
    activeRun.status === "queued"
      ? `रन #${activeRun.id} कतार में है (शुरू होने वाला है)...`
      : `रन #${activeRun.id} अभी चल रहा है`;
  const stepTxt = activeRun.active_step ? `वर्तमान चरण: ${activeRun.active_step}` : "GitHub Actions पर कार्य जारी है";
  $("live-job-detail").textContent = `${stepTxt} · अनुमानित कुल समय: 3–5 मिनट · शुरू हुआ: ${activeRun.created_ist || ""}`;
  $("live-job-link").href = activeRun.url || "#";
  $("live-job-bar").style.width = activeRun.status === "queued" ? "18%" : "64%";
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
    container.innerHTML = `<div class="feed-item muted">अभी कोई टेस्टिंग वीडियो उपलब्ध नहीं है। ऊपर नियंत्रण पैनल या AI चैट में "टेस्टिंग वीडियो बनाकर भेजो" चलाएँ।</div>`;
    return;
  }
  container.innerHTML = testItems
    .map(
      (item) => `
      <div class="feed-item">
        <div class="feed-item-head">
          <strong>${escapeHtml((item.metadata && item.metadata.title) || item.title)}</strong>
          <span class="muted tiny">${escapeHtml(item.timestamp_ist || "")}</span>
        </div>
        <div class="feed-item-body small muted">${escapeHtml(item.message || "")}</div>
        <div style="margin-top:10px">
          <button type="button" class="btn btn-primary play-test-btn"
            data-file-id="${escapeHtml(item.metadata.tg_file_id)}"
            data-title="${escapeHtml((item.metadata && item.metadata.title) || item.title)}">
            वेबसाइट पर वीडियो चलाएँ
          </button>
        </div>
      </div>`
    )
    .join("");

  container.querySelectorAll(".play-test-btn").forEach((btn) => {
    btn.addEventListener("click", () => playTestVideo(btn.dataset.fileId, btn.dataset.title, btn));
  });
}

async function playTestVideo(fileId, title, btnEl) {
  if (!fileId) return;
  const orig = btnEl.textContent;
  btnEl.disabled = true;
  btnEl.textContent = "वीडियो लोड हो रहा है...";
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

    $("test-video-stage").classList.remove("hidden");
    $("web-test-player").src = state.activeBlobUrl;
    $("player-video-title").textContent = title || "Steps of Tomorrow Test Video";
    $("player-download-link").href = state.activeBlobUrl;
    $("web-test-player").play().catch(() => {});
  } catch (err) {
    alert(err.message);
  } finally {
    btnEl.disabled = false;
    btnEl.textContent = orig;
  }
}

function renderYouTubeVideos(videos) {
  const wrap = $("youtube-videos-list");
  if (!videos.length) {
    wrap.innerHTML = `<p class="muted">YouTube वीडियो सूची खाली है।</p>`;
    return;
  }
  const rows = videos
    .map((v) => {
      const isPrivate = v.privacy !== "public";
      const timeTxt = v.scheduled_publish_ist || v.published_ist || "-";
      const badge = isPrivate
        ? `<span class="pill pill-warn">${escapeHtml(v.privacy || "scheduled")}</span>`
        : `<span class="pill pill-ok">public</span>`;
      const actionBtns = isPrivate
        ? `<div class="row-inline">
             <button type="button" class="btn btn-primary tiny-btn pub-now-btn" data-vid="${escapeHtml(v.video_id)}">अभी पब्लिक करें</button>
             <button type="button" class="btn btn-secondary tiny-btn resched-btn" data-vid="${escapeHtml(v.video_id)}">समय बदलें</button>
           </div>`
        : `<a href="${escapeHtml(v.url)}" target="_blank" rel="noopener" class="btn btn-ghost">देखें</a>`;
      return `
        <tr>
          <td>
            <a href="${escapeHtml(v.url)}" target="_blank" rel="noopener" style="color:#fff;font-weight:600;text-decoration:none">${escapeHtml(v.title)}</a>
            <div class="tiny muted">${escapeHtml(v.format || "").toUpperCase()} · ${Number(v.duration_sec || 0)}s</div>
          </td>
          <td>${badge}</td>
          <td class="small">${escapeHtml(timeTxt)}</td>
          <td class="small">${Number(v.views || 0)} / ${Number(v.likes || 0)}</td>
          <td>${actionBtns}</td>
        </tr>`;
    })
    .join("");

  wrap.innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th>शीर्षक</th>
          <th>स्थिति</th>
          <th>समय (IST)</th>
          <th>व्यूज़ / लाइक्स</th>
          <th>नियंत्रण</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;

  wrap.querySelectorAll(".pub-now-btn").forEach((b) => {
    b.addEventListener("click", () => updateVideoSchedule(b.dataset.vid, "public", "now", b));
  });
  wrap.querySelectorAll(".resched-btn").forEach((b) => {
    b.addEventListener("click", () => {
      const nextIso = prompt("नया IST समय दर्ज करें (उदाहरण: 2026-12-26T18:30:00+05:30):");
      if (nextIso && nextIso.trim()) {
        updateVideoSchedule(b.dataset.vid, "private", nextIso.trim(), b);
      }
    });
  });
}

function renderUpdatesFeed(items) {
  const el = $("updates-feed-list");
  if (!items.length) {
    el.innerHTML = `<div class="feed-item muted">अभी तक कोई ऑटोमैटिक अपडेट दर्ज नहीं हुआ है।</div>`;
    return;
  }
  el.innerHTML = items
    .map(
      (it) => `
      <div class="feed-item">
        <div class="feed-item-head">
          <strong>${escapeHtml(it.title || it.event || "अपडेट")}</strong>
          <span class="muted tiny">${escapeHtml(it.timestamp_ist || "")}</span>
        </div>
        <div class="feed-item-body">${formatSimpleMarkdown(it.message || "")}</div>
      </div>`
    )
    .join("");
}

function renderWorkflowRuns(runs) {
  const el = $("workflow-runs-list");
  if (!runs.length) {
    el.innerHTML = `<div class="feed-item muted">कोई वर्कफ़्लो रन रिकॉर्ड नहीं मिला।</div>`;
    return;
  }
  el.innerHTML = runs
    .map((r) => {
      const active = r.status === "in_progress" || r.status === "queued";
      const cls = active ? "pill-info" : r.conclusion === "success" ? "pill-ok" : "pill-warn";
      const label = active ? r.status : r.conclusion || r.status;
      return `
        <div class="feed-item">
          <div class="feed-item-head">
            <strong>#${escapeHtml(r.id)} · ${escapeHtml(r.event || "")}</strong>
            <span class="pill ${cls}">${escapeHtml(label)}</span>
          </div>
          <div class="muted tiny">${escapeHtml(r.created_ist || "")}${r.active_step ? ` · चरण: ${escapeHtml(r.active_step)}` : ""}</div>
          <div class="row-inline">
            <a href="${escapeHtml(r.url || "#")}" target="_blank" rel="noopener" class="btn btn-ghost">लॉग्स देखें</a>
            ${active ? `<button type="button" class="btn btn-danger cancel-run-btn" data-run-id="${escapeHtml(r.id)}">रद्द करें</button>` : ""}
          </div>
        </div>`;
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
      <div class="feed-item">
        <strong>YouTube Analytics API अभी सक्रिय नहीं है</strong>
        <p class="muted small">${escapeHtml(an.error || "Google Cloud में YouTube Analytics API और OAuth स्कोप (yt-analytics.readonly) सक्षम करने के बाद यहाँ पूरा ग्राफ़ व रिटेंशन डेटा दिखेगा।")}</p>
      </div>`;
    return;
  }
  const s28 = an.summary_28d || {};
  const s7 = an.summary_7d || {};
  const titleMap = {};
  (videos || []).forEach((v) => { titleMap[v.video_id] = v.title; });
  const topRows = (an.top_videos || [])
    .map(
      (tv) => `
      <div class="feed-item">
        <div class="feed-item-head">
          <strong>${escapeHtml(titleMap[tv.video] || tv.video)}</strong>
          <span class="pill pill-ok">${Number(tv.averageViewPercentage || 0).toFixed(1)}% रिटेंशन</span>
        </div>
        <div class="muted small">${Number(tv.views || 0)} व्यूज़ · ${Math.round(Number(tv.estimatedMinutesWatched || 0))} मिनट वॉच टाइम · +${Number(tv.subscribersGained || 0)} सब्सक्राइबर्स</div>
      </div>`
    )
    .join("");

  el.innerHTML = `
    <div class="feed-item">
      <strong>28 दिन बनाम 7 दिन सारांश</strong>
      <p class="small">पिछले 28 दिन: <strong>${Number(s28.views || 0)}</strong> व्यूज़, <strong>${Math.round(Number(s28.estimatedMinutesWatched || 0))}</strong> मिनट वॉच टाइम, औसत व्यू अवधि <strong>${Math.round(Number(s28.averageViewDuration || 0))} सेकंड</strong>।</p>
      <p class="small">पिछले 7 दिन: <strong>${Number(s7.views || 0)}</strong> व्यूज़, <strong>${Math.round(Number(s7.estimatedMinutesWatched || 0))}</strong> मिनट वॉच टाइम, नए सब्सक्राइबर्स <strong>+${Number(s7.subscribersGained || 0)}</strong>।</p>
    </div>
    ${topRows || ""}`;
}

/* ==================== ACTIONS ==================== */

async function refreshDashboard(silent = false) {
  const btn = $("refresh-btn");
  if (!silent) {
    btn.disabled = true;
    btn.textContent = "अपडेट हो रहा है...";
  }
  try {
    const snap = await callBackend("dashboard_snapshot");
    renderDashboard(snap);
  } catch (err) {
    if (!silent) alert(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "रिफ्रेश करें";
  }
}

async function sendChatQuestion(questionText) {
  const log = $("chat-messages");
  const msgDiv = document.createElement("div");
  msgDiv.className = "chat-msg user";
  msgDiv.innerHTML = `<div class="msg-meta">आप</div><div class="msg-body">${escapeHtml(questionText)}</div>`;
  log.appendChild(msgDiv);

  const thinkingDiv = document.createElement("div");
  thinkingDiv.className = "chat-msg assistant";
  thinkingDiv.innerHTML = `<div class="msg-meta">Steps of Tomorrow AI</div><div class="msg-body muted">रिसर्च व डेटा जाँच रहा हूँ...</div>`;
  log.appendChild(thinkingDiv);
  log.scrollTop = log.scrollHeight;

  $("chat-send-btn").disabled = true;
  try {
    const res = await callBackend("chat_ask", { message: questionText });
    const toolsBadge = res.tools_used && res.tools_used.length
      ? ` · टूल्स: ${res.tools_used.join(", ")}`
      : "";
    thinkingDiv.innerHTML = `<div class="msg-meta">Steps of Tomorrow AI (${escapeHtml(res.model || "")}${escapeHtml(toolsBadge)})</div><div class="msg-body">${formatSimpleMarkdown(res.answer || "")}</div>`;
    refreshDashboard(true);
  } catch (err) {
    thinkingDiv.innerHTML = `<div class="msg-meta">त्रुटि</div><div class="msg-body">${escapeHtml(err.message)}</div>`;
  } finally {
    $("chat-send-btn").disabled = false;
    log.scrollTop = log.scrollHeight;
  }
}

async function triggerWorkflowControl(params, buttonEl) {
  const orig = buttonEl.textContent;
  buttonEl.disabled = true;
  buttonEl.textContent = "शुरू किया जा रहा है...";
  setTriggerAlert("");
  try {
    const res = await callBackend("control_trigger", { params });
    setTriggerAlert(`वर्कफ़्लो सफलतापूर्वक शुरू हो गया है! अनुमानित समय 3–5 मिनट। रन लिंक: ${res.run_url || ""}`, false);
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
  btnEl.textContent = "...";
  try {
    await callBackend("control_update_video", {
      params: { video_id: videoId, privacy_status: privacyStatus, publish_at: publishAt }
    });
    refreshDashboard(true);
  } catch (err) {
    alert(err.message);
  } finally {
    btnEl.disabled = false;
    btnEl.textContent = orig;
  }
}

async function cancelWorkflowRun(runId) {
  if (!confirm(`क्या आप रन #${runId} को रोकना चाहते हैं?`)) return;
  try {
    await callBackend("control_cancel_run", { params: { run_id: Number(runId) } });
    refreshDashboard(true);
  } catch (err) {
    alert(err.message);
  }
}

/* ==================== EVENT WIRING ==================== */

document.addEventListener("DOMContentLoaded", async () => {
  updateBackendStatusHint();

  document.querySelectorAll("[data-auth-tab]").forEach((btn) => {
    btn.addEventListener("click", () => switchAuthTab(btn.dataset.authTab));
  });

  document.querySelectorAll("[data-main-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-main-tab]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      $(`tab-${btn.dataset.mainTab}`).classList.add("active");
    });
  });

  $("save-backend-btn").addEventListener("click", () => {
    const val = $("backend-url-input").value.trim();
    state.apiUrl = val;
    localStorage.setItem(STORAGE_API_KEY, val);
    updateBackendStatusHint();
    setAuthAlert("बैकएंड URL सुरक्षित रूप से सेव हो गया।", false);
  });

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    setAuthAlert("");
    try {
      const res = await callBackend("auth_login", {
        email: $("login-email").value.trim(),
        password: $("login-password").value
      });
      if (res.needs_verification) {
        state.pendingEmail = res.email;
        $("verify-email-label").textContent = res.email;
        switchAuthTab("verify");
        setAuthAlert(res.message, false);
        return;
      }
      saveSession(res.token, res.email);
      showPortalView();
    } catch (err) {
      setAuthAlert(err.message, true);
    }
  });

  $("signup-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    setAuthAlert("");
    const pw = $("signup-password").value;
    if (pw !== $("signup-confirm").value) {
      setAuthAlert("दोनों पासवर्ड एक जैसे नहीं हैं।", true);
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
        $("reset-otp").required = true;
        $("reset-new-password").required = true;
        $("reset-submit-btn").textContent = "नया पासवर्ड सेव करें";
        setAuthAlert(res.message, false);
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
    showAuthView("आप सफलतापूर्वक लॉगआउट हो गए हैं।");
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
      $("chat-messages").innerHTML = `<div class="chat-msg assistant"><div class="msg-meta">Steps of Tomorrow AI</div><div class="msg-body">चैट रीसेट हो गई है। अब आप नया प्रश्न पूछ सकते हैं।</div></div>`;
    } catch (err) {
      alert(err.message);
    }
  });

  $("ctrl-publish-mode").addEventListener("change", () => {
    const mode = $("ctrl-publish-mode").value;
    $("ctrl-custom-time-wrap").classList.toggle("hidden", mode !== "custom");
  });

  $("trigger-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const mode = $("ctrl-publish-mode").value;
    const params = {
      video_type: $("ctrl-video-type").value,
      topic: $("ctrl-topic").value.trim(),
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
    triggerWorkflowControl({ night_summary: true }, e.currentTarget);
  });
  $("btn-self-audit").addEventListener("click", (e) => {
    triggerWorkflowControl({ audit_only: true }, e.currentTarget);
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
