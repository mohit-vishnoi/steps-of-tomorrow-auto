/* =========================================================================
   Steps of Tomorrow Studio — Frontend Control Engine
   - Parallel chunked video loader + single-shot fast path + Blob memory cache
   - Zero-drift DOM updates & inert drawer/modal management for TalkBack & NVDA
   - Complete YouTube Data, Analytics, Workflow & Webhook Control Panel
   ========================================================================= */

(function () {
  "use strict";

  const PORTAL_API_URL = "https://script.google.com/macros/s/AKfycbwzEZjWLDEgq_Yu5knX8-CsQPbpY7PCkaR1fCKvsQHkv7Qjgnc-FGgqee80wVeuwys1/exec";
  const GITHUB_REPO = "mohit-vishnoi/steps-of-tomorrow-auto";

  const KEYS = {
    session: "sot_portal_session",
    email: "sot_portal_email",
    theme: "sot_portal_theme",
    density: "sot_portal_density",
    chat: "sot_portal_chat_history",
    videoView: "sot_portal_video_view",
    snapshot: "sot_portal_last_snapshot_v2",
    snapTs: "sot_portal_last_snap_ts_v2",
    deletedTestKeys: "sot_deleted_test_keys_v1",
    thumbPrefix: "sot_thumb_v1_",
    backupGeminiKey: "sot_portal_backup_gemini_key",
    backupLlamaKey: "sot_portal_backup_llama_key",
    backupGhPat: "sot_portal_backup_gh_pat"
  };

  const ICONS = {
    sun: '<svg class="svg-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>',
    moon: '<svg class="svg-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>',
    play: '<svg class="svg-icon svg-icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>',
    trash: '<svg class="svg-icon svg-icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
    edit: '<svg class="svg-icon svg-icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    info: '<svg class="svg-icon svg-icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
    external: '<svg class="svg-icon svg-icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" x2="21" y1="14" y2="3"/></svg>',
    copy: '<svg class="svg-icon svg-icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
    eye: '<svg class="svg-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
    eyeOff: '<svg class="svg-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>',
    film: '<svg class="svg-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m22 8-6 4 6 4V8Z"/><rect width="14" height="12" x="2" y="6" rx="2"/></svg>'
  };

  const state = {
    page: document.body.getAttribute("data-page") || "overview",
    token: "",
    email: "",
    pendingEmail: "",
    snapshot: null,
    analyticsDays: 28,
    analyticsExtra: null,
    chartMetric: "views",
    videoView: "grid",
    videoFilter: "all",
    videoSort: "recent",
    videoSearch: "",
    feedFilter: "all",
    refreshTimer: null,
    isRefreshing: false,
    domSignatures: {},
    videoBlobCache: new Map(),
    thumbMemoryCache: new Map(),
    modalPrevFocus: null,
    modalCleanup: null
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str === undefined || str === null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtNum(n) {
    const num = Number(n || 0);
    return Number.isFinite(num) ? num.toLocaleString("en-IN") : "0";
  }

  function fmtDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec || 0)));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return m + ":" + (rem < 10 ? "0" : "") + rem;
  }

  function setVisible(el, show) {
    if (!el) return;
    if (show) {
      el.hidden = false;
      el.classList.remove("hidden");
    } else {
      el.hidden = true;
      el.classList.add("hidden");
    }
  }

  function announce(msg, assertive) {
    const target = $(assertive ? "sr-alert" : "sr-announcer");
    if (!target) return;
    target.textContent = "";
    window.setTimeout(function () {
      target.textContent = String(msg || "");
    }, 30);
  }

  function showGlobalAlert(msg, kind) {
    const box = $("global-alert");
    if (!box) return;
    if (!msg) {
      setVisible(box, false);
      box.textContent = "";
      box.className = "alert-box hidden";
      return;
    }
    box.className = "alert-box " + (kind === "err" ? "err" : kind === "warn" ? "warn" : "ok");
    box.textContent = msg;
    setVisible(box, true);
    announce(msg, kind === "err");
  }

  function shouldSkipDomRewrite(key, el, dataForSig, options) {
    if (!el) return true;
    const opts = options || {};
    const sig = typeof dataForSig === "string" ? dataForSig : JSON.stringify(dataForSig);
    if (!opts.forceDom && state.domSignatures[key] === sig) {
      return true;
    }
    if (opts.background && el.contains(document.activeElement)) {
      return true;
    }
    state.domSignatures[key] = sig;
    return false;
  }

  async function tryDirectGitHubDispatch(params) {
    let pat = "";
    try { pat = (localStorage.getItem(KEYS.backupGhPat) || "").trim(); } catch (e) {}
    if (!pat) return null;
    const p = params || {};
    const bstr = function (v) { return v ? "true" : "false"; };
    const inputs = {
      video_type: String(p.video_type || "auto"),
      topic: String(p.topic || ""),
      viral_time_ist: String(p.viral_time_ist || "auto"),
      publish_at: p.dry_run ? "" : String(p.publish_at || ""),
      target_duration_sec: String(p.target_duration_sec || ""),
      custom_prompt: String(p.custom_prompt || ""),
      force_run: p.dry_run ? "true" : bstr(p.force_run),
      auto_bgm: bstr(p.auto_bgm),
      dry_run: bstr(p.dry_run),
      publish_now: p.dry_run ? "false" : bstr(p.publish_now),
      send_to_telegram: p.dry_run ? "true" : bstr(p.send_to_telegram),
      notify_lang: String(p.notify_lang || "auto"),
      audit_only: bstr(p.audit_only),
      night_summary: bstr(p.night_summary)
    };
    const resp = await fetch(
      "https://api.github.com/repos/" + GITHUB_REPO + "/actions/workflows/auto-video.yml/dispatches",
      {
        method: "POST",
        headers: {
          "Accept": "application/vnd.github+json",
          "Authorization": "Bearer " + pat,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ ref: "main", inputs: inputs })
      }
    );
    if (!resp.ok) {
      const txt = await resp.text().catch(function () { return ""; });
      return { ok: false, error: "Direct GitHub dispatch failed (HTTP " + resp.status + "): " + txt.slice(0, 140) };
    }
    return { ok: true, dispatched: true, direct_github: true, inputs: inputs };
  }

  async function tryDirectGitHubCancel(runId) {
    let pat = "";
    try { pat = (localStorage.getItem(KEYS.backupGhPat) || "").trim(); } catch (e) {}
    if (!pat || !runId) return null;
    const resp = await fetch(
      "https://api.github.com/repos/" + GITHUB_REPO + "/actions/runs/" + encodeURIComponent(String(runId)) + "/cancel",
      {
        method: "POST",
        headers: {
          "Accept": "application/vnd.github+json",
          "Authorization": "Bearer " + pat
        }
      }
    );
    return resp.ok ? { ok: true, direct_github: true } : { ok: false, error: "Direct GitHub cancel HTTP " + resp.status };
  }

  async function tryDirectGitHubPurgeTest(payload) {
    let pat = "";
    try { pat = (localStorage.getItem(KEYS.backupGhPat) || "").trim(); } catch (e) {}
    if (!pat) return null;
    const hdr = {
      "Accept": "application/vnd.github+json",
      "Authorization": "Bearer " + pat
    };
    const req = payload || {};
    const purgeAll = String(req.target || "").toLowerCase() === "all";
    const matchFeedId = String(req.id || req.feed_id || "").trim();
    const matchFid = String(req.tg_file_id || req.file_id || "").trim();
    const matchPurl = String(req.preview_video_url || "").trim();
    const matchSlug = String(req.slug || "").trim();
    const matchRunId = String(req.gh_run_id || "").trim();
    const allSlugs = matchSlug ? [matchSlug] : [];
    const allRunIds = matchRunId ? [matchRunId] : [];
    const allAssetIds = [];
    let feedUpdated = false;
    try {
      const gf = await fetch("https://api.github.com/repos/" + GITHUB_REPO + "/contents/automation/notification_feed.json", { headers: hdr });
      if (gf.ok) {
        const meta = await gf.json();
        const binStr = window.atob(String(meta.content || "").replace(/\s+/g, ""));
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
        const decoded = new TextDecoder("utf-8").decode(bytes);
        const arr = JSON.parse(decoded);
        if (Array.isArray(arr)) {
          const filtered = arr.filter(function (it) {
            if (!it) return false;
            const ev = String(it.event || "");
            if (ev === "episode_scheduled" || ev === "episode_published" || ev === "night_summary" || ev.indexOf("morning_") === 0) return true;
            const md = it.metadata || {};
            const isTestRel = (ev === "test_video_ready" || ev === "episode_dry_run" || Boolean(md.dry_run));
            const delHit = (purgeAll && isTestRel) ||
              (matchFeedId && it.id === matchFeedId) ||
              (matchFid && (it.tg_file_id === matchFid || md.tg_file_id === matchFid)) ||
              (matchPurl && (it.preview_video_url === matchPurl || md.preview_video_url === matchPurl)) ||
              (matchRunId && String(md.gh_run_id || "") === matchRunId) ||
              (matchSlug && String(md.slug || "") === matchSlug && isTestRel);
            if (delHit) {
              if (md.slug && allSlugs.indexOf(String(md.slug)) === -1) allSlugs.push(String(md.slug));
              if (md.gh_run_id && allRunIds.indexOf(String(md.gh_run_id)) === -1) allRunIds.push(String(md.gh_run_id));
              const va = it.gh_video_asset_id || md.gh_video_asset_id;
              const ta = it.gh_thumb_asset_id || md.gh_thumb_asset_id;
              if (va) allAssetIds.push(String(va));
              if (ta) allAssetIds.push(String(ta));
              return false;
            }
            return true;
          });
          const outText = JSON.stringify(filtered, null, 2) + "\n";
          const outBytes = new TextEncoder().encode(outText);
          let binOut = "";
          for (let i = 0; i < outBytes.length; i++) binOut += String.fromCharCode(outBytes[i]);
          const upd = await fetch("https://api.github.com/repos/" + GITHUB_REPO + "/contents/automation/notification_feed.json", {
            method: "PUT",
            headers: Object.assign({}, hdr, { "Content-Type": "application/json" }),
            body: JSON.stringify({
              message: "Purge deleted test video from repository feed via Studio",
              content: window.btoa(binOut),
              sha: meta.sha
            })
          });
          feedUpdated = upd.ok;
        }
      }
    } catch (e) {}

    let assetsDeleted = 0;
    try {
      const relResp = await fetch("https://api.github.com/repos/" + GITHUB_REPO + "/releases/tags/test-previews", { headers: hdr });
      if (relResp.ok) {
        const relObj = await relResp.json();
        const assets = Array.isArray(relObj.assets) ? relObj.assets : [];
        for (let ai = 0; ai < assets.length; ai++) {
          const a = assets[ai];
          if (!a || !a.id) continue;
          const aid = String(a.id);
          const aname = String(a.name || "");
          const hitA = purgeAll || allAssetIds.indexOf(aid) !== -1 || allSlugs.some(function (s) { return s && aname.indexOf(s) !== -1; });
          if (hitA) {
            const dr = await fetch("https://api.github.com/repos/" + GITHUB_REPO + "/releases/assets/" + encodeURIComponent(aid), { method: "DELETE", headers: hdr });
            if (dr.ok) assetsDeleted++;
          }
        }
      }
    } catch (e) {}

    let artifactsDeleted = 0;
    try {
      const artResp = await fetch("https://api.github.com/repos/" + GITHUB_REPO + "/actions/artifacts?per_page=100", { headers: hdr });
      if (artResp.ok) {
        const artObj = await artResp.json();
        const arts = Array.isArray(artObj.artifacts) ? artObj.artifacts : [];
        for (let ki = 0; ki < arts.length; ki++) {
          const art = arts[ki];
          if (!art || !art.id || String(art.name || "").indexOf("produced-video-") !== 0) continue;
          const wfRunId = art.workflow_run && art.workflow_run.id ? String(art.workflow_run.id) : "";
          const hitArt = purgeAll || (wfRunId && allRunIds.indexOf(wfRunId) !== -1) || allSlugs.some(function (s) { return s && String(art.name).indexOf(s) !== -1; });
          if (hitArt) {
            const da = await fetch("https://api.github.com/repos/" + GITHUB_REPO + "/actions/artifacts/" + encodeURIComponent(String(art.id)), { method: "DELETE", headers: hdr });
            if (da.ok) artifactsDeleted++;
          }
        }
      }
    } catch (e) {}

    return feedUpdated ? { ok: true, direct_github: true, github_feed_synced: true, github_assets_deleted: assetsDeleted, github_artifacts_deleted: artifactsDeleted } : null;
  }

  async function apiPost(action, data, timeoutMs) {
    const body = Object.assign({ action: action }, data || {});
    if (state.token && !body.token) body.token = state.token;
    const isLongAction = (action === "chat_ask" || action === "get_test_video" || action === "control_trigger" || action === "control_update_video" || action === "delete_test_video" || action === "setup_sync_config");
    const limitMs = Number(timeoutMs || (isLongAction ? 45000 : 12000));
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, limitMs) : null;
    let text = "";
    try {
      const fetchOpts = {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(body)
      };
      if (ctrl) fetchOpts.signal = ctrl.signal;
      const resp = await fetch(PORTAL_API_URL, fetchOpts);
      text = await resp.text();
    } catch (err) {
      if (timer) clearTimeout(timer);
      return {
        ok: false,
        timed_out: Boolean(err && err.name === "AbortError"),
        error: err && err.name === "AbortError" ? "Apps Script request timed out." : (err && err.message ? err.message : "Network error.")
      };
    }
    if (timer) clearTimeout(timer);
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      parsed = { ok: false, error: "Invalid server response." };
    }
    if (parsed && !parsed.ok && (parsed.quota_urlfetch_exceeded || /urlfetch|too many times/i.test(String(parsed.error || "")))) {
      parsed.quota_urlfetch_exceeded = true;
      if (action === "control_trigger") {
        const directRes = await tryDirectGitHubDispatch(body.params);
        if (directRes) return directRes;
      } else if (action === "control_cancel_run") {
        const directCn = await tryDirectGitHubCancel(body.params && body.params.run_id);
        if (directCn) return directCn;
      }
    }
    if (action === "delete_test_video" && parsed && !parsed.github_feed_synced) {
      const ghPurge = await tryDirectGitHubPurgeTest(body);
      if (ghPurge && ghPurge.github_feed_synced) {
        return Object.assign({}, parsed, ghPurge, { partial_quota: false });
      }
    }
    return parsed;
  }

  /* ===========================
     Theme & Preferences
     =========================== */

  function getCurrentTheme() {
    return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
  }

  function syncThemeUI() {
    const isLight = getCurrentTheme() === "light";
    document.querySelectorAll("[data-theme-toggle]").forEach(function (btn) {
      btn.setAttribute("aria-pressed", isLight ? "true" : "false");
      btn.setAttribute("aria-label", isLight ? "Switch to Dark theme" : "Switch to Light theme");
      const iconHost = btn.querySelector(".theme-icon");
      const lblHost = btn.querySelector(".btn-label");
      if (iconHost) iconHost.innerHTML = isLight ? ICONS.moon : ICONS.sun;
      if (lblHost) lblHost.textContent = isLight ? "Dark" : "Light";
    });
    const darkBtn = $("pref-theme-dark");
    const lightBtn = $("pref-theme-light");
    if (darkBtn) darkBtn.setAttribute("aria-pressed", isLight ? "false" : "true");
    if (lightBtn) lightBtn.setAttribute("aria-pressed", isLight ? "true" : "false");
  }

  function setTheme(nextTheme, persistRemote) {
    const t = nextTheme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", t);
    try { localStorage.setItem(KEYS.theme, t); } catch (e) {}
    syncThemeUI();
    announce(t === "light" ? "Light theme enabled" : "Dark theme enabled");
    if (persistRemote && state.token) {
      apiPost("save_portal_prefs", { prefs: { theme: t } }).catch(function () {});
    }
  }

  function applyDensity(d) {
    const val = d === "compact" ? "compact" : "spacious";
    document.documentElement.setAttribute("data-density", val);
    try { localStorage.setItem(KEYS.density, val); } catch (e) {}
  }

  function applyPortalPrefs(prefs) {
    if (!prefs) return;
    if (prefs.theme === "light" || prefs.theme === "dark") {
      document.documentElement.setAttribute("data-theme", prefs.theme);
      try { localStorage.setItem(KEYS.theme, prefs.theme); } catch (e) {}
      syncThemeUI();
    }
    if (prefs.density === "compact" || prefs.density === "spacious") {
      applyDensity(prefs.density);
    }
    if (state.page === "create" && !window.__sotCreateUserEdited) {
      if ($("create-type") && prefs.default_video_type) {
        $("create-type").value = prefs.default_video_type;
        if (typeof window.__sotSyncDurationPresets === "function") window.__sotSyncDurationPresets();
      }
      if ($("create-mode") && prefs.default_publish_mode) {
        $("create-mode").value = prefs.default_publish_mode;
        setVisible($("custom-ist-group"), prefs.default_publish_mode === "custom_ist");
      }
      if ($("create-notify-lang") && prefs.default_notify_lang) $("create-notify-lang").value = prefs.default_notify_lang;
    }
    if (state.page === "settings") {
      if ($("pref-density")) $("pref-density").value = prefs.density || "spacious";
      if ($("pref-default-format")) $("pref-default-format").value = prefs.default_video_type || "short";
      if ($("pref-default-mode")) $("pref-default-mode").value = prefs.default_publish_mode || "test_only";
      if ($("pref-notify-lang")) $("pref-notify-lang").value = prefs.default_notify_lang || "auto";
      if ($("pref-refresh-sec")) $("pref-refresh-sec").value = String(prefs.refresh_interval_sec !== undefined ? prefs.refresh_interval_sec : 90);
    }
  }

  /* ===========================
     Mobile Sidebar Drawer (Inert & TalkBack Safe)
     =========================== */

  const mobileMq = window.matchMedia ? window.matchMedia("(max-width: 960px)") : { matches: false };

  function setMobileDrawer(open, restoreFocus) {
    const sidebar = $("studio-sidebar");
    const backdrop = $("sidebar-backdrop");
    const menuBtn = $("mobile-menu-btn");
    const topbar = $("studio-topbar");
    const main = $("studio-main");
    if (!sidebar) return;

    const isMobile = Boolean(mobileMq.matches);
    if (!isMobile) {
      sidebar.classList.remove("open");
      sidebar.inert = false;
      sidebar.removeAttribute("aria-hidden");
      setVisible(backdrop, false);
      if (menuBtn) menuBtn.setAttribute("aria-expanded", "false");
      if (topbar) topbar.inert = false;
      if (main) main.inert = false;
      return;
    }

    if (open) {
      sidebar.classList.add("open");
      sidebar.inert = false;
      sidebar.setAttribute("aria-hidden", "false");
      setVisible(backdrop, true);
      if (menuBtn) menuBtn.setAttribute("aria-expanded", "true");
      if (topbar) topbar.inert = true;
      if (main) main.inert = true;
      window.requestAnimationFrame(function () {
        const target = sidebar.querySelector('.nav-link[aria-current="page"]') || $("sidebar-close-btn");
        if (target) target.focus();
      });
    } else {
      sidebar.classList.remove("open");
      sidebar.inert = true;
      sidebar.setAttribute("aria-hidden", "true");
      setVisible(backdrop, false);
      if (menuBtn) menuBtn.setAttribute("aria-expanded", "false");
      if (topbar) topbar.inert = false;
      if (main) main.inert = false;
      if (restoreFocus && menuBtn) menuBtn.focus();
    }
  }

  /* ===========================
     Accessible Modal Engine
     =========================== */

  function getFocusableIn(container) {
    if (!container) return [];
    return Array.from(container.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'))
      .filter(function (el) { return !el.hidden && !el.closest("[hidden]"); });
  }

  function openModal(opts) {
    const root = $("modal-root");
    const dialog = $("modal-dialog");
    const titleEl = $("modal-title");
    const bodyEl = $("modal-body");
    if (!root || !dialog || !titleEl || !bodyEl) return;

    if (typeof state.modalCleanup === "function") {
      try { state.modalCleanup(); } catch (e) {}
      state.modalCleanup = null;
    }

    state.modalPrevFocus = document.activeElement;
    dialog.className = "modal-dialog" + (opts.wide ? " modal-wide" : "");
    dialog.setAttribute("aria-modal", "true");
    titleEl.textContent = opts.title || "Dialog";
    bodyEl.innerHTML = opts.html || "";
    state.modalCleanup = opts.onClose || null;

    if ($("portal-view") && !$("portal-view").hidden) $("portal-view").inert = true;
    if ($("auth-view") && !$("auth-view").hidden) $("auth-view").inert = true;

    setVisible(root, true);
    if (typeof opts.onMount === "function") opts.onMount(bodyEl, dialog);

    window.requestAnimationFrame(function () {
      dialog.scrollTop = 0;
      const focusable = getFocusableIn(dialog);
      const preferred = (opts.focusInput ? (dialog.querySelector("[data-autofocus]") || focusable[0]) : null) || titleEl || dialog;
      preferred.focus();
    });
  }

  function closeModal() {
    const root = $("modal-root");
    const bodyEl = $("modal-body");
    if (!root || root.hidden) return;
    if (typeof state.modalCleanup === "function") {
      try { state.modalCleanup(); } catch (e) {}
      state.modalCleanup = null;
    }
    setVisible(root, false);
    if (bodyEl) bodyEl.innerHTML = "";
    if ($("portal-view")) $("portal-view").inert = false;
    if ($("auth-view")) $("auth-view").inert = false;
    const prev = state.modalPrevFocus;
    state.modalPrevFocus = null;
    if (prev && typeof prev.focus === "function" && document.contains(prev)) {
      prev.focus();
    } else if ($("workspace-heading")) {
      $("workspace-heading").focus();
    }
  }

  /* ===========================
     Fast Parallel Preview Streaming & Thumbnails
     =========================== */

  function b64ToUint8Array(b64) {
    const binStr = window.atob(b64);
    const len = binStr.length;
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = binStr.charCodeAt(i);
    }
    return out;
  }

  async function fetchTestVideoStream(item, onProgress) {
    const directUrl = getItemPreviewUrl(item);
    if (directUrl) {
      if (typeof onProgress === "function") onProgress(100, "Direct GitHub CDN Stream");
      return { url: directUrl, direct: true };
    }
    const fId = getItemFileId(item);
    if (!fId) {
      throw new Error("This notification entry does not carry a playable preview URL or video file reference.");
    }
    const resCheck = await apiPost("get_test_video", {
      file_id: fId,
      feed_id: (item && item.id) || "",
      offset: 0,
      chunk_size: 2621440
    });
    if (resCheck && resCheck.ok && resCheck.direct_url) {
      if (typeof onProgress === "function") onProgress(100, "Direct Stream Ready");
      return { url: resCheck.direct_url, direct: true };
    }
    const blobUrl = await fetchTestVideoBlobChunked(fId, onProgress, resCheck);
    return { url: blobUrl, direct: false };
  }

  async function fetchTestVideoBlobChunked(fileId, onProgress, prefetchedFirstChunk) {
    if (state.videoBlobCache.has(fileId)) {
      const cachedUrl = state.videoBlobCache.get(fileId);
      if (typeof onProgress === "function") onProgress(100, "Loaded from instant cache");
      return cachedUrl;
    }

    const CHUNK_SIZE = 2621440; // 2.5 MB
    const c0 = prefetchedFirstChunk || await apiPost("get_test_video", { file_id: fileId, offset: 0, chunk_size: CHUNK_SIZE });
    if (!c0 || !c0.ok || !c0.base64) {
      throw new Error((c0 && c0.error) || "Could not load preview stream.");
    }

    const totalBytes = Number(c0.total_bytes || c0.next_offset || 0);
    const bytes0 = b64ToUint8Array(c0.base64);

    if (c0.eof || !totalBytes || Number(c0.next_offset || 0) >= totalBytes) {
      if (typeof onProgress === "function") onProgress(100, "Ready");
      const singleBlob = new Blob([bytes0], { type: c0.mime_type || "video/mp4" });
      const url = URL.createObjectURL(singleBlob);
      state.videoBlobCache.set(fileId, url);
      return url;
    }

    const offsets = [];
    for (let off = Number(c0.next_offset); off < totalBytes; off += CHUNK_SIZE) {
      offsets.push(off);
    }

    const results = new Array(offsets.length + 1);
    results[0] = bytes0;
    let loadedBytes = bytes0.length;
    if (typeof onProgress === "function") {
      onProgress(Math.min(96, Math.round((loadedBytes / totalBytes) * 100)), fmtBytesProgress(loadedBytes, totalBytes));
    }

    let cursor = 0;
    const CONCURRENCY = 3;
    async function worker() {
      while (cursor < offsets.length) {
        const idx = cursor++;
        const offset = offsets[idx];
        const res = await apiPost("get_test_video", { file_id: fileId, offset: offset, chunk_size: CHUNK_SIZE });
        if (!res || !res.ok || !res.base64) {
          throw new Error((res && res.error) || "Video chunk download interrupted.");
        }
        const arr = b64ToUint8Array(res.base64);
        results[idx + 1] = arr;
        loadedBytes += arr.length;
        if (typeof onProgress === "function") {
          onProgress(Math.min(99, Math.round((loadedBytes / totalBytes) * 100)), fmtBytesProgress(loadedBytes, totalBytes));
        }
      }
    }

    const workers = [];
    const count = Math.min(CONCURRENCY, offsets.length);
    for (let w = 0; w < count; w++) workers.push(worker());
    await Promise.all(workers);

    const fullBlob = new Blob(results, { type: c0.mime_type || "video/mp4" });
    const objectUrl = URL.createObjectURL(fullBlob);
    state.videoBlobCache.set(fileId, objectUrl);
    if (typeof onProgress === "function") onProgress(100, "Ready");
    return objectUrl;
  }

  function fmtBytesProgress(loaded, total) {
    const mbL = (loaded / (1024 * 1024)).toFixed(1);
    const mbT = (total / (1024 * 1024)).toFixed(1);
    return mbL + " MB / " + mbT + " MB";
  }

  async function resolveTestThumbUrl(itemOrId) {
    if (!itemOrId) return "";
    if (typeof itemOrId === "object") {
      const directThumb = getItemPreviewThumbUrl(itemOrId);
      if (directThumb) return directThumb;
      const inlineThumb = getItemThumbDataUrl(itemOrId);
      if (inlineThumb) return inlineThumb;
      const tId = getItemThumbId(itemOrId);
      if (!tId) return "";
      return resolveTestThumbUrl(tId);
    }
    const thumbFileId = String(itemOrId || "").trim();
    if (!thumbFileId) return "";
    if (state.thumbMemoryCache.has(thumbFileId)) return state.thumbMemoryCache.get(thumbFileId);
    try {
      const sHit = sessionStorage.getItem(KEYS.thumbPrefix + thumbFileId.slice(0, 36));
      if (sHit) {
        state.thumbMemoryCache.set(thumbFileId, sHit);
        return sHit;
      }
    } catch (e) {}
    const res = await apiPost("get_test_thumb", { thumb_file_id: thumbFileId });
    if (res && res.ok && res.data_url) {
      state.thumbMemoryCache.set(thumbFileId, res.data_url);
      try { sessionStorage.setItem(KEYS.thumbPrefix + thumbFileId.slice(0, 36), res.data_url); } catch (e) {}
      return res.data_url;
    }
    return "";
  }

  /* ===========================
     Shared Renderers
     =========================== */

  function renderChannelChrome(snap) {
    if (!snap) return;
    if ($("sidebar-channel-name") && snap.channel && snap.channel.title) {
      $("sidebar-channel-name").textContent = snap.channel.title;
    }
    if ($("sidebar-user-email")) {
      $("sidebar-user-email").textContent = state.email || snap.email || "Creator Studio";
    }
    if ($("last-synced-label") && snap.synced_at_ist) {
      $("last-synced-label").textContent = "Synced " + snap.synced_at_ist;
    }

    const pill = $("today-status-pill");
    if (pill && snap.schedule_decision) {
      const sd = snap.schedule_decision;
      if (sd.will_produce_today) {
        pill.className = "pill pill-warn";
        pill.textContent = "Needed Today (" + (sd.formats_needed_today || ["short"]).join(", ") + ")";
      } else {
        pill.className = "pill pill-ok";
        pill.textContent = "Today Covered";
      }
    }

    renderLiveBanner(snap);
  }

  function getWorkflowRuns(snap) {
    return (snap && snap.workflow && (snap.workflow.workflow_runs || snap.workflow.recent_runs)) || [];
  }

  function isRunActive(r) {
    return r && ["in_progress", "queued", "pending", "waiting", "requested"].indexOf(r.status) !== -1;
  }

  function formatWorkflowInputsChips(r) {
    const chips = [];
    chips.push({ lbl: "Run ID", val: "#" + (r.id || "--") });
    if (r.event) chips.push({ lbl: "Trigger", val: r.event });
    if (r.actor) chips.push({ lbl: "Actor", val: r.actor });
    const inp = r.inputs;
    if (inp && typeof inp === "object") {
      if (inp.video_type) chips.push({ lbl: "Format", val: String(inp.video_type).toUpperCase() });
      if (inp.target_duration_sec) chips.push({ lbl: "Length", val: String(inp.target_duration_sec) });
      chips.push({ lbl: "Topic", val: inp.topic ? inp.topic : "AI Auto Discovery" });
      if (inp.custom_prompt) chips.push({ lbl: "Notes", val: String(inp.custom_prompt).slice(0, 60) });
      if (inp.audit_only === "true") chips.push({ lbl: "Mode", val: "QA Audit Only" });
      else if (inp.night_summary === "true") chips.push({ lbl: "Mode", val: "Night Recap" });
      else if (inp.dry_run === "true") chips.push({ lbl: "Mode", val: "Test Preview Only" });
      else if (inp.publish_now === "true") chips.push({ lbl: "Mode", val: "Publish Immediately" });
      else if (inp.publish_at) chips.push({ lbl: "Schedule IST", val: inp.publish_at });
      else chips.push({ lbl: "Viral Time IST", val: inp.viral_time_ist || "auto" });
      if (inp.auto_bgm !== undefined) chips.push({ lbl: "Fresh BGM", val: inp.auto_bgm === "true" ? "Yes" : "Studio" });
      if (inp.force_run !== undefined) chips.push({ lbl: "Override Check", val: inp.force_run === "true" ? "Yes" : "No" });
      if (inp.send_to_telegram === "true") chips.push({ lbl: "Send MP4", val: "Telegram + Web" });
      if (inp.notify_lang) chips.push({ lbl: "Alerts", val: String(inp.notify_lang).toUpperCase() });
    }
    return chips;
  }

  function renderLiveBanner(snap) {
    const banner = $("live-job-banner");
    if (!banner || !snap || !snap.workflow) return;
    const runs = getWorkflowRuns(snap);
    const active = runs.find(isRunActive);
    if (!active) {
      setVisible(banner, false);
      return;
    }
    setVisible(banner, true);
    const stLabel = active.status === "pending" || active.status === "queued"
      ? "Queued / Waiting for Runner"
      : (active.active_step ? "Running: " + active.active_step : "Executing Pipeline Stage");
    if ($("live-job-title-text")) {
      $("live-job-title-text").textContent = (active.display_title || active.name || "Automation Workflow Active") + (active.total_steps ? " (Step " + (active.active_step_number || active.completed_steps || 1) + "/" + active.total_steps + ")" : "");
    }
    if ($("live-job-detail")) {
      $("live-job-detail").textContent = stLabel + ((active.created_at_ist || active.created_ist) ? " • Started " + (active.created_at_ist || active.created_ist) : "");
    }
    if ($("live-job-link")) $("live-job-link").href = active.html_url || active.url || "#";

    let paramsHost = $("live-job-params");
    if (!paramsHost) {
      paramsHost = document.createElement("div");
      paramsHost.id = "live-job-params";
      paramsHost.className = "live-meta-grid";
      const barTrack = $("live-job-progressbar");
      if (barTrack && barTrack.parentElement === banner) {
        banner.insertBefore(paramsHost, barTrack);
      } else {
        banner.appendChild(paramsHost);
      }
    }
    const chips = formatWorkflowInputsChips(active);
    if (!shouldSkipDomRewrite("live_banner_params", paramsHost, chips, { background: true })) {
      paramsHost.innerHTML = chips.map(function (c) {
        return '<span class="pill pill-info">' + escapeHtml(c.lbl + ": " + c.val) + '</span>';
      }).join("");
    }

    const pct = Number(active.progress_pct || (active.status === "queued" || active.status === "pending" ? 12 : 55));
    if ($("live-job-bar")) $("live-job-bar").style.width = pct + "%";
    if ($("live-job-progressbar")) $("live-job-progressbar").setAttribute("aria-valuenow", String(pct));
    if ($("live-job-cancel-btn")) {
      $("live-job-cancel-btn").onclick = async function () {
        $("live-job-cancel-btn").disabled = true;
        const r = await apiPost("control_cancel_run", { params: { run_id: active.id } });
        $("live-job-cancel-btn").disabled = false;
        showGlobalAlert(r.ok ? "Cancellation requested for workflow run #" + active.id : (r.error || "Cancel failed."), r.ok ? "ok" : "err");
        refreshDashboard({ force: true });
      };
    }
  }

  function getItemFileId(it) {
    return String((it && (it.tg_file_id || (it.metadata && it.metadata.tg_file_id))) || "").trim();
  }

  function getItemPreviewUrl(it) {
    return String((it && (it.preview_video_url || (it.metadata && it.metadata.preview_video_url))) || "").trim();
  }

  function getItemPreviewThumbUrl(it) {
    return String((it && (it.preview_thumb_url || (it.metadata && it.metadata.preview_thumb_url))) || "").trim();
  }

  function getItemThumbId(it) {
    return String((it && (it.tg_thumb_file_id || (it.metadata && it.metadata.tg_thumb_file_id))) || "").trim();
  }

  function getItemThumbDataUrl(it) {
    return String((it && (it.thumb_data_url || (it.metadata && it.metadata.thumb_data_url))) || "").trim();
  }

  function getItemMeta(it) {
    const raw = (it && it.metadata && typeof it.metadata === "object") ? it.metadata : {};
    const fmt = String(raw.video_type || "").trim().toLowerCase();
    const tags = Array.isArray(raw.tags) ? raw.tags.map(String).filter(Boolean) : [];
    const hashtags = Array.isArray(raw.hashtags) ? raw.hashtags.map(String).filter(Boolean) : [];
    const keyPoints = Array.isArray(raw.key_points) ? raw.key_points.map(String).filter(Boolean) : [];
    const sources = Array.isArray(raw.sources) ? raw.sources.map(String).filter(Boolean) : [];
    return {
      format: fmt ? fmt.toUpperCase() : "PREVIEW",
      durationSec: Number(raw.duration_sec || 0),
      sizeMb: Number(raw.size_mb || 0),
      topicSummary: String(raw.topic_summary || "").trim(),
      description: String(raw.description || "").trim(),
      tags: tags,
      hashtags: hashtags,
      keyPoints: keyPoints,
      sources: sources,
      engagementComment: String(raw.engagement_comment || "").trim(),
      bgmId: String(raw.bgm_id || "").trim(),
      trendSource: String(raw.trend_source || "").trim(),
      lufs: raw.lufs !== undefined ? raw.lufs : "",
      truePeakDb: raw.true_peak_db !== undefined ? raw.true_peak_db : "",
      shotCount: Number(raw.shot_count || 0),
      clipShots: Number(raw.video_clip_shots || 0),
      targetDuration: String(raw.target_duration_sec || "").trim(),
      thumbnailTitle: String(raw.thumbnail_title || "").trim()
    };
  }

  function applyTestThumbToImg(imgEl, item) {
    if (!imgEl || !item) return;
    const directThumb = getItemPreviewThumbUrl(item);
    const inlineUrl = getItemThumbDataUrl(item);
    const showLoaded = function (src) {
      if (!src || !imgEl) return;
      imgEl.src = src;
      imgEl.hidden = false;
      const fb = imgEl.parentElement && imgEl.parentElement.querySelector(".video-thumb-fallback");
      if (fb) fb.hidden = true;
    };
    if (inlineUrl) {
      showLoaded(inlineUrl);
      return;
    }
    if (directThumb) {
      showLoaded(directThumb);
      return;
    }
    const thumbId = getItemThumbId(item);
    if (thumbId && !imgEl.getAttribute("src")) {
      resolveTestThumbUrl(thumbId).then(function (dataUrl) {
        if (dataUrl) showLoaded(dataUrl);
      });
    }
  }

  function getItemMsgId(it) {
    return String((it && (it.tg_message_id || (it.metadata && it.metadata.tg_message_id))) || "").trim();
  }

  function getItemTime(it) {
    return (it && (it.created_at_ist || it.timestamp_ist)) || "";
  }

  function getTestFeedItems(snap) {
    const list = (snap && snap.notifications) || [];
    return list.filter(function (n) {
      return Boolean(getItemPreviewUrl(n) || getItemFileId(n));
    });
  }

  function buildYouTubeCardHtml(v) {
    const isSched = v.privacy === "private" && v.scheduled_publish_ist;
    const statusLabel = isSched ? "Scheduled" : (v.privacy === "public" ? "Public" : v.privacy || "Private");
    const statusClass = isSched ? "pill-info" : (v.privacy === "public" ? "pill-ok" : "pill-warn");
    const formatLabel = v.format === "short" ? "Short" : "Long";
    const durText = fmtDuration(v.duration_sec);
    const whenText = isSched ? v.scheduled_publish_ist : (v.published_ist || "--");
    const titleSafe = escapeHtml(v.title || "Untitled Video");

    return (
      '<article class="card video-card">' +
        '<div class="video-thumb-wrap" aria-hidden="true">' +
          '<img src="' + escapeHtml(v.thumbnail_url || ("https://i.ytimg.com/vi/" + v.video_id + "/mqdefault.jpg")) + '" alt="" aria-hidden="true" class="video-thumb" loading="lazy" decoding="async" />' +
          '<span class="pill ' + statusClass + ' thumb-badge">' + escapeHtml(statusLabel) + '</span>' +
          '<span class="pill thumb-badge-right">' + escapeHtml(formatLabel + " • " + durText) + '</span>' +
        '</div>' +
        '<div class="video-card-body">' +
          '<div>' +
            '<h3 class="video-card-title">' + titleSafe + '</h3>' +
            '<p class="video-meta-line">' + escapeHtml(formatLabel + " (" + durText + ") • " + statusLabel) + " • " + fmtNum(v.views) + ' views • ' + escapeHtml(whenText) + '</p>' +
          '</div>' +
          '<div class="video-actions">' +
            '<button type="button" class="btn btn-secondary btn-sm" data-video-details="' + escapeHtml(v.video_id) + '" aria-label="Details and comments for ' + titleSafe + '">' + ICONS.info + '<span>Details</span></button>' +
            '<button type="button" class="btn btn-secondary btn-sm" data-video-manage="' + escapeHtml(v.video_id) + '" aria-label="Schedule and visibility for ' + titleSafe + '">' + ICONS.edit + '<span>Manage</span></button>' +
            '<a href="' + escapeHtml(v.url) + '" target="_blank" rel="noopener" class="btn btn-ghost btn-icon btn-sm" aria-label="Watch ' + titleSafe + ' on YouTube">' + ICONS.external + '</a>' +
          '</div>' +
        '</div>' +
      '</article>'
    );
  }

  function wireVideoCardActions(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll("[data-video-details]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        openVideoDetailsModal(btn.getAttribute("data-video-details"));
      });
    });
    rootEl.querySelectorAll("[data-video-manage]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const vid = btn.getAttribute("data-video-manage");
        const vObj = ((state.snapshot && state.snapshot.videos) || []).find(function (x) { return x.video_id === vid; });
        if (vObj) openManageVideoModal(vObj);
      });
    });
  }

  function bindTestPreviewActions(rootEl, items) {
    if (!rootEl) return;
    items.forEach(function (it) {
      const imgEl = rootEl.querySelector('[data-test-card-img="' + CSS.escape(String(it.id || "")) + '"]');
      if (imgEl) applyTestThumbToImg(imgEl, it);
    });
    rootEl.querySelectorAll("[data-play-test]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const id = btn.getAttribute("data-play-test");
        const item = items.find(function (x) { return x.id === id; });
        if (item) openTestPlayerModal(item);
      });
    });
    rootEl.querySelectorAll("[data-test-details]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const id = btn.getAttribute("data-test-details");
        const item = items.find(function (x) { return x.id === id; });
        if (item) openTestDetailsModal(item);
      });
    });
    rootEl.querySelectorAll("[data-delete-test]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const id = btn.getAttribute("data-delete-test");
        const item = items.find(function (x) { return x.id === id; });
        if (item) openDeleteTestModal(item);
      });
    });
  }

  function openTestDetailsModal(item) {
    const meta = getItemMeta(item);
    const titleSafe = escapeHtml(item.title || "Private Test Video");
    const durText = meta.durationSec > 0 ? fmtDuration(meta.durationSec) + " (" + meta.durationSec + "s)" : "--";
    const sizeText = meta.sizeMb > 0 ? meta.sizeMb + " MB" : "--";
    const tagsHtml = meta.tags.map(function (t) { return '<span class="pill">' + escapeHtml(t) + '</span>'; }).join("");
    const hashHtml = meta.hashtags.map(function (h) { return '<span class="pill pill-info">' + escapeHtml(h) + '</span>'; }).join("");
    const kpHtml = meta.keyPoints.length
      ? '<ul style="margin:4px 0 0 18px;padding:0">' + meta.keyPoints.map(function (k) { return '<li class="small">' + escapeHtml(k) + '</li>'; }).join("") + '</ul>'
      : "";
    const srcHtml = meta.sources.length
      ? '<p class="tiny muted" style="margin:4px 0 0">' + meta.sources.map(escapeHtml).join(" • ") + '</p>'
      : "";

    openModal({
      title: "Test Preview Thumbnail & Metadata",
      wide: true,
      html:
        '<div class="stack-form">' +
          '<div class="card-subtle" style="text-align:center">' +
            '<img id="td-thumb-img" class="test-detail-thumb hidden" hidden alt="Thumbnail preview for ' + titleSafe + '" />' +
            '<p id="td-thumb-empty" class="muted tiny" style="margin:8px 0">Loading thumbnail preview...</p>' +
            (meta.thumbnailTitle ? '<p class="tiny muted" style="margin:6px 0 0"><strong>Poster Text:</strong> ' + escapeHtml(meta.thumbnailTitle) + '</p>' : '') +
          '</div>' +
          '<div><h3 class="section-heading">' + titleSafe + '</h3>' +
          '<p class="tiny muted" style="margin:4px 0 0">Private Test Build (Not Uploaded to YouTube)' + (getItemTime(item) ? " • " + escapeHtml(getItemTime(item)) : "") + '</p></div>' +
          '<div class="grid-3">' +
            '<div class="card-subtle"><span class="kpi-label">Format &amp; Length</span><div class="small" style="font-weight:700">' + escapeHtml(meta.format) + ' • ' + escapeHtml(durText) + '</div></div>' +
            '<div class="card-subtle"><span class="kpi-label">Render Size &amp; Audio</span><div class="small" style="font-weight:700">' + escapeHtml(sizeText) + (meta.lufs !== "" ? " • " + escapeHtml(String(meta.lufs)) + " LUFS" : "") + '</div></div>' +
            '<div class="card-subtle"><span class="kpi-label">Visual Cuts / BGM</span><div class="small" style="font-weight:700">' + (meta.shotCount > 0 ? meta.shotCount + " cuts (" + meta.clipShots + " clips)" : "QA Verified") + (meta.bgmId ? " • " + escapeHtml(meta.bgmId) : "") + '</div></div>' +
          '</div>' +
          (meta.topicSummary ? '<div class="field-group"><span class="sub-heading">Topic Summary</span><p class="small" style="margin:0">' + escapeHtml(meta.topicSummary) + '</p></div>' : '') +
          (meta.description ? '<div class="field-group"><div class="row-between"><span class="sub-heading">Video Description</span><button type="button" id="td-copy-desc-btn" class="btn btn-secondary btn-sm">' + ICONS.copy + '<span>Copy Description</span></button></div><pre class="feed-detail-pre">' + escapeHtml(meta.description) + '</pre></div>' : '') +
          (tagsHtml ? '<div class="field-group"><div class="row-between"><span class="sub-heading">SEO Tags (' + meta.tags.length + ')</span><button type="button" id="td-copy-tags-btn" class="btn btn-secondary btn-sm">' + ICONS.copy + '<span>Copy Tags</span></button></div><div class="row-wrap">' + tagsHtml + '</div></div>' : '') +
          (hashHtml ? '<div class="field-group"><span class="sub-heading">Hashtags</span><div class="row-wrap">' + hashHtml + '</div></div>' : '') +
          (kpHtml ? '<div class="field-group"><span class="sub-heading">Key Takeaways</span>' + kpHtml + '</div>' : '') +
          (meta.engagementComment ? '<div class="field-group"><span class="sub-heading">Planned Pinned Comment</span><p class="small card-subtle" style="margin:0">' + escapeHtml(meta.engagementComment) + '</p></div>' : '') +
          (srcHtml ? '<div class="field-group"><span class="sub-heading">Verified Sources</span>' + srcHtml + '</div>' : '') +
          (!meta.description && !tagsHtml && !meta.topicSummary && item.message ? '<div class="field-group"><span class="sub-heading">Telegram Caption / Info</span><pre class="feed-detail-pre">' + escapeHtml(item.message) + '</pre></div>' : '') +
          '<div class="row-wrap" style="justify-content:flex-end">' +
            '<button type="button" id="td-watch-btn" class="btn btn-primary btn-sm">' + ICONS.play + '<span>Watch MP4 Preview</span></button>' +
            '<button type="button" id="td-delete-btn" class="btn btn-danger btn-sm">' + ICONS.trash + '<span>Delete Preview</span></button>' +
          '</div>' +
        '</div>',
      onMount: function () {
        const img = $("td-thumb-img");
        const emptyMsg = $("td-thumb-empty");
        const inlineUrl = getItemThumbDataUrl(item);
        const directThumbUrl = getItemPreviewThumbUrl(item);
        const showThumb = function (src) {
          if (src && img && document.contains(img)) {
            img.src = src;
            setVisible(img, true);
            setVisible(emptyMsg, false);
          } else if (emptyMsg && document.contains(emptyMsg)) {
            emptyMsg.textContent = "Thumbnail image preview was not attached to this older test entry.";
          }
        };
        if (directThumbUrl) {
          showThumb(directThumbUrl);
        } else if (inlineUrl) {
          showThumb(inlineUrl);
        } else {
          const tId = getItemThumbId(item);
          if (tId) {
            resolveTestThumbUrl(tId).then(function (u) { showThumb(u); });
          } else {
            showThumb("");
          }
        }
        if ($("td-copy-desc-btn")) {
          $("td-copy-desc-btn").addEventListener("click", function () {
            navigator.clipboard.writeText(meta.description).then(function () {
              announce("Description copied to clipboard");
              $("td-copy-desc-btn").innerHTML = ICONS.copy + '<span>Copied!</span>';
            });
          });
        }
        if ($("td-copy-tags-btn")) {
          $("td-copy-tags-btn").addEventListener("click", function () {
            navigator.clipboard.writeText(meta.tags.join(", ")).then(function () {
              announce("Tags copied to clipboard");
              $("td-copy-tags-btn").innerHTML = ICONS.copy + '<span>Copied!</span>';
            });
          });
        }
        $("td-watch-btn").addEventListener("click", function () { openTestPlayerModal(item); });
        $("td-delete-btn").addEventListener("click", function () { openDeleteTestModal(item); });
      }
    });
  }

  function openTestPlayerModal(item) {
    const titleSafe = escapeHtml(item.title || "Test Preview Video");
    const meta = getItemMeta(item);
    openModal({
      title: "Preview Player — " + (item.title || "Test Video"),
      wide: true,
      html:
        '<div class="stack-form">' +
          '<div id="player-status-box" class="card-subtle">' +
            '<div class="row-between" style="margin-bottom:8px">' +
              '<strong class="small" id="player-progress-text">Preparing preview stream...</strong>' +
              '<span class="tiny muted" id="player-pct-label">0%</span>' +
            '</div>' +
            '<div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="5" id="player-progressbar">' +
              '<div id="player-progress-fill" class="progress-fill" style="width:5%"></div>' +
            '</div>' +
          '</div>' +
          '<video id="modal-test-video" class="modal-video-player hidden" hidden controls playsinline preload="auto"></video>' +
          '<div class="row-between">' +
            '<div class="row-wrap" role="group" aria-label="Playback speed">' +
              '<button type="button" class="btn btn-secondary btn-sm" data-speed="1" aria-pressed="true">1x</button>' +
              '<button type="button" class="btn btn-secondary btn-sm" data-speed="1.25" aria-pressed="false">1.25x</button>' +
              '<button type="button" class="btn btn-secondary btn-sm" data-speed="1.5" aria-pressed="false">1.5x</button>' +
              '<button type="button" class="btn btn-secondary btn-sm" data-speed="2" aria-pressed="false">2x</button>' +
            '</div>' +
            '<div class="row-wrap">' +
              '<button type="button" id="modal-player-meta-btn" class="btn btn-secondary btn-sm">' + ICONS.info + '<span>Thumbnail &amp; Metadata</span></button>' +
              '<a id="modal-download-mp4" href="#" download="preview.mp4" class="btn btn-secondary btn-sm hidden" hidden>Download MP4</a>' +
              '<button type="button" id="modal-player-delete-btn" class="btn btn-danger btn-sm">' + ICONS.trash + '<span>Delete</span></button>' +
            '</div>' +
          '</div>' +
          '<p class="tiny muted" style="margin:0">' + titleSafe + (meta.durationSec > 0 ? " • " + fmtDuration(meta.durationSec) : "") + (meta.sizeMb > 0 ? " • " + meta.sizeMb + " MB" : "") + (getItemTime(item) ? " • " + escapeHtml(getItemTime(item)) : "") + '</p>' +
          (meta.topicSummary ? '<p class="small" style="margin:0">' + escapeHtml(meta.topicSummary) + '</p>' : '') +
        '</div>',
      onMount: function (body) {
        const videoEl = $("modal-test-video");
        const statusBox = $("player-status-box");
        const progText = $("player-progress-text");
        const pctLabel = $("player-pct-label");
        const progFill = $("player-progress-fill");
        const progBar = $("player-progressbar");
        const dlBtn = $("modal-download-mp4");
        const delBtn = $("modal-player-delete-btn");
        const metaBtn = $("modal-player-meta-btn");

        const directThumb = getItemPreviewThumbUrl(item);
        const inlineThumb = getItemThumbDataUrl(item);
        if (directThumb && videoEl) {
          videoEl.poster = directThumb;
        } else if (inlineThumb && videoEl) {
          videoEl.poster = inlineThumb;
        } else {
          const tId = getItemThumbId(item);
          if (tId && videoEl) {
            resolveTestThumbUrl(tId).then(function (u) {
              if (u && videoEl && document.contains(videoEl)) videoEl.poster = u;
            });
          }
        }
        if (metaBtn) {
          metaBtn.addEventListener("click", function () { openTestDetailsModal(item); });
        }

        body.querySelectorAll("[data-speed]").forEach(function (spBtn) {
          spBtn.addEventListener("click", function () {
            const rate = Number(spBtn.getAttribute("data-speed") || 1);
            if (videoEl) videoEl.playbackRate = rate;
            body.querySelectorAll("[data-speed]").forEach(function (b) {
              b.setAttribute("aria-pressed", b === spBtn ? "true" : "false");
            });
            announce("Playback speed set to " + rate + "x");
          });
        });

        if (delBtn) {
          delBtn.addEventListener("click", function () {
            openDeleteTestModal(item);
          });
        }

        const fId = getItemFileId(item);
        const previewUrl = getItemPreviewUrl(item);
        if (!fId && !previewUrl) {
          if (progText) progText.textContent = "This notification entry does not carry a playable video file reference.";
          if (pctLabel) pctLabel.textContent = "Unavailable";
          return;
        }

        fetchTestVideoStream(item, function (pct, msg) {
          if (progFill) progFill.style.width = pct + "%";
          if (progBar) progBar.setAttribute("aria-valuenow", String(pct));
          if (pctLabel) pctLabel.textContent = pct + "%";
          if (progText && msg) progText.textContent = "Streaming preview: " + msg;
        }).then(function (streamRes) {
          if (!document.contains(videoEl)) return;
          const playUrl = streamRes.url;
          setVisible(statusBox, false);
          videoEl.src = playUrl;
          setVisible(videoEl, true);
          if (dlBtn) {
            dlBtn.href = playUrl;
            if (streamRes.direct) dlBtn.setAttribute("target", "_blank");
            setVisible(dlBtn, true);
          }
          videoEl.play().catch(function () {});
          announce("Test preview ready for playback");
        }).catch(function (err) {
          if (!document.contains(progText)) return;
          progText.textContent = "Stream unavailable: " + (err && err.message ? err.message : "Failed to fetch video.");
          if (pctLabel) pctLabel.textContent = "Error";
        });
      },
      onClose: function () {
        const v = $("modal-test-video");
        if (v) v.pause();
      }
    });
  }

  function openDeleteTestModal(item) {
    openModal({
      title: "Purge Test Preview Everywhere?",
      html:
        '<div class="stack-form">' +
          '<p class="small" style="margin:0">Permanently delete <strong>' + escapeHtml(item.title || "this preview") + '</strong> (video, metadata, thumbnail, GitHub Release assets, workflow artifacts, repository feed, and Telegram)?</p>' +
          '<div id="del-test-alert" class="alert-box hidden" hidden role="alert"></div>' +
          '<div class="row-wrap" style="justify-content:flex-end">' +
            '<button type="button" id="cancel-del-test-btn" class="btn btn-secondary">Cancel</button>' +
            '<button type="button" id="confirm-del-test-btn" class="btn btn-danger">' + ICONS.trash + '<span>Delete Permanently</span></button>' +
          '</div>' +
        '</div>',
      onMount: function () {
        $("cancel-del-test-btn").addEventListener("click", closeModal);
        $("confirm-del-test-btn").addEventListener("click", async function () {
          const btn = $("confirm-del-test-btn");
          btn.disabled = true;
          const fId = getItemFileId(item);
          const mId = getItemMsgId(item);
          const pUrl = getItemPreviewUrl(item);
          const slug = String((item.metadata && item.metadata.slug) || "").trim();
          const ghRunId = String((item.metadata && item.metadata.gh_run_id) || "").trim();
          purgeTestFromLocalSnapshot([item.id, fId, pUrl, ghRunId], [slug], false);
          const res = await apiPost("delete_test_video", {
            id: item.id || "",
            tg_file_id: fId,
            tg_message_id: mId,
            preview_video_url: pUrl,
            slug: slug,
            gh_run_id: ghRunId
          });
          if (res && res.ok) {
            if (fId) state.videoBlobCache.delete(fId);
            closeModal();
            if (res.partial_quota && !res.github_feed_synced) {
              showGlobalAlert("Deleted from studio cache; Apps Script quota is resting so save GH_PAT in Settings or delete via Telegram/GitHub to purge remote storage.", "warn");
            } else {
              showGlobalAlert("Purged test video, metadata, thumbnail, release assets, artifacts, and repository feed.", "ok");
            }
            refreshDashboard({ force: true, bypass_cooldown: true, manual: true });
          } else {
            btn.disabled = false;
            const errBox = $("del-test-alert");
            errBox.className = "alert-box err";
            errBox.textContent = (res && res.error) || "Delete failed.";
            setVisible(errBox, true);
          }
        });
      }
    });
  }

  function openVideoDetailsModal(videoId) {
    function snapVideoToResponse(snapVid) {
      return {
        ok: true,
        video: {
          id: snapVid.video_id,
          url: snapVid.url || ("https://youtu.be/" + videoId),
          thumbnail_url: snapVid.thumbnail_url,
          title: snapVid.title,
          privacy: snapVid.privacy,
          publish_at: snapVid.scheduled_publish_ist || snapVid.published_ist || "",
          description: snapVid.description || "",
          tags: snapVid.tags || [],
          statistics: {
            viewCount: snapVid.views || 0,
            likeCount: snapVid.likes || 0,
            commentCount: snapVid.comments || 0
          }
        },
        top_comments: snapVid.top_comments || []
      };
    }

    function renderDetailsBody(body, res) {
      if (!document.contains(body)) return;
      const v = res.video;
      const st = v.statistics || {};
      const comments = res.top_comments || [];
      const tagsHtml = (v.tags || []).slice(0, 14).map(function (t) {
        return '<span class="pill">' + escapeHtml(t) + '</span>';
      }).join("");
      const commentsHtml = comments.length
        ? comments.map(function (c) {
            return (
              '<div class="card-subtle">' +
                '<div class="row-between"><strong class="small">' + escapeHtml(c.author || "Viewer") + '</strong><span class="tiny muted">' + escapeHtml(c.published_ist || "") + ' • ' + fmtNum(c.likes) + ' likes</span></div>' +
                '<p class="small" style="margin:6px 0 0">' + escapeHtml(c.text || "") + '</p>' +
              '</div>'
            );
          }).join("")
        : '<p class="muted small">No viewer comments found on this video yet.</p>';

      const thumbSrc = v.thumbnail_url || ("https://i.ytimg.com/vi/" + encodeURIComponent(videoId) + "/hqdefault.jpg");
      body.innerHTML =
        '<div class="stack-form">' +
          '<div class="card-subtle" style="text-align:center"><img src="' + escapeHtml(thumbSrc) + '" alt="Thumbnail for ' + escapeHtml(v.title) + '" class="test-detail-thumb" /></div>' +
          '<div><h3 class="section-heading">' + escapeHtml(v.title) + '</h3>' +
          '<p class="tiny muted" style="margin:4px 0 0">Status: ' + escapeHtml(v.privacy) + (v.publish_at ? " • Scheduled " + escapeHtml(v.publish_at) : "") + '</p></div>' +
          '<div class="grid-3">' +
            '<div class="card-subtle"><span class="kpi-label">Views</span><div class="kpi-value" style="font-size:1.25rem">' + fmtNum(st.viewCount) + '</div></div>' +
            '<div class="card-subtle"><span class="kpi-label">Likes</span><div class="kpi-value" style="font-size:1.25rem">' + fmtNum(st.likeCount) + '</div></div>' +
            '<div class="card-subtle"><span class="kpi-label">Comments</span><div class="kpi-value" style="font-size:1.25rem">' + fmtNum(st.commentCount) + '</div></div>' +
          '</div>' +
          '<div class="row-wrap">' +
            '<button type="button" id="copy-yt-link-btn" class="btn btn-secondary btn-sm">' + ICONS.copy + '<span>Copy YouTube Link</span></button>' +
            '<a href="' + escapeHtml(v.url) + '" target="_blank" rel="noopener" class="btn btn-primary btn-sm">' + ICONS.external + '<span>Open on YouTube</span></a>' +
          '</div>' +
          (v.description ? '<div class="field-group"><span class="sub-heading">Description</span><pre class="feed-detail-pre">' + escapeHtml(v.description) + '</pre></div>' : '') +
          (tagsHtml ? '<div class="field-group"><span class="sub-heading">Tags</span><div class="row-wrap">' + tagsHtml + '</div></div>' : '') +
          '<div class="field-group"><span class="sub-heading">Top Viewer Comments (' + comments.length + ')</span><div class="stack-form">' + commentsHtml + '</div></div>' +
        '</div>';

      const cpBtn = $("copy-yt-link-btn");
      if (cpBtn) {
        cpBtn.addEventListener("click", function () {
          navigator.clipboard.writeText(v.url).then(function () {
            cpBtn.innerHTML = ICONS.copy + '<span>Copied!</span>';
            announce("YouTube link copied to clipboard");
          });
        });
      }
    }

    openModal({
      title: "Video Insights & Comments",
      wide: true,
      html: '<p class="muted small">Loading YouTube metadata and audience comments...</p>',
      onMount: async function (body) {
        const snapVid = ((state.snapshot && state.snapshot.videos) || []).find(function (x) { return x.video_id === videoId; });
        if (snapVid) {
          renderDetailsBody(body, snapVideoToResponse(snapVid));
          if (state.snapshot && (state.snapshot.quota_warning || state.snapshot.quota_urlfetch_exceeded)) return;
        }
        const res = await apiPost("video_details", { video_id: videoId }, 9000);
        if (!document.contains(body)) return;
        if (res && res.ok && res.video) {
          renderDetailsBody(body, res);
        } else if (!snapVid) {
          body.innerHTML = '<div class="alert-box err">' + escapeHtml((res && res.error) || "Could not load video details.") + '</div>';
        }
      }
    });
  }

  function openManageVideoModal(v) {
    openModal({
      title: "Manage Video Schedule & Visibility",
      html:
        '<form id="manage-video-form" class="stack-form">' +
          '<p class="small" style="margin:0"><strong>' + escapeHtml(v.title) + '</strong></p>' +
          '<div class="field-group"><label for="mv-title">Title</label><input id="mv-title" type="text" maxlength="100" value="' + escapeHtml(v.title) + '" /></div>' +
          '<div class="field-group"><label for="mv-mode">Release Action</label>' +
            '<select id="mv-mode">' +
              '<option value="keep_schedule">Update Schedule / Publish Date (IST)</option>' +
              '<option value="public">Make Public Immediately</option>' +
              '<option value="unlisted">Make Unlisted</option>' +
              '<option value="private">Make Private</option>' +
            '</select>' +
          '</div>' +
          '<div id="mv-ist-wrap" class="field-group"><label for="mv-publish-ist">Scheduled Publish Time (IST ISO or YYYY-MM-DDTHH:MM+05:30)</label>' +
            '<input id="mv-publish-ist" type="text" placeholder="e.g. 2026-12-26T17:00:00+05:30" />' +
          '</div>' +
          '<div id="mv-alert" class="alert-box hidden" hidden role="alert"></div>' +
          '<div class="row-wrap" style="justify-content:flex-end">' +
            '<button type="button" id="mv-cancel-btn" class="btn btn-secondary">Cancel</button>' +
            '<button type="submit" id="mv-save-btn" class="btn btn-primary" data-autofocus>Save Changes</button>' +
          '</div>' +
        '</form>',
      onMount: function () {
        const modeEl = $("mv-mode");
        const istWrap = $("mv-ist-wrap");
        modeEl.addEventListener("change", function () {
          setVisible(istWrap, modeEl.value === "keep_schedule");
        });
        $("mv-cancel-btn").addEventListener("click", closeModal);
        $("manage-video-form").addEventListener("submit", async function (e) {
          e.preventDefault();
          const btn = $("mv-save-btn");
          btn.disabled = true;
          const mode = modeEl.value;
          const params = { video_id: v.video_id, title: $("mv-title").value.trim() };
          if (mode === "public") {
            params.publish_now = true;
            params.privacy_status = "public";
            params.publish_at = "now";
          } else if (mode === "unlisted" || mode === "private") {
            params.privacy_status = mode;
          } else {
            const pAt = $("mv-publish-ist").value.trim();
            if (pAt) params.publish_at = pAt;
          }
          const res = await apiPost("control_update_video", { params: params });
          if (res && res.ok) {
            closeModal();
            showGlobalAlert("Updated video " + v.video_id + " -> " + String(res.privacy_status || mode).toUpperCase(), "ok");
            refreshDashboard({ force: true });
          } else {
            btn.disabled = false;
            const errEl = $("mv-alert");
            errEl.className = "alert-box err";
            errEl.textContent = (res && res.error) || "Update failed.";
            setVisible(errEl, true);
          }
        });
      }
    });
  }

  /* ===========================
     Page Renderers (Zero TalkBack Focus Drift)
     =========================== */

  function renderPageFromSnapshot(snap, opts) {
    if (!snap) return;
    renderChannelChrome(snap);
    applyPortalPrefs(snap.portal_prefs);

    if (state.page === "overview") renderOverviewPage(snap, opts);
    else if (state.page === "videos") renderVideosPage(snap, opts);
    else if (state.page === "analytics") renderAnalyticsPage(snap, opts);
    else if (state.page === "activity") renderActivityPage(snap, opts);
    else if (state.page === "settings") renderSettingsPage(snap, opts);
  }

  function renderOverviewPage(snap, opts) {
    const kpiRow = $("kpi-row");
    const an = snap.analytics || {};
    const s28 = an.summary_28d || {};
    const avail = Boolean(an.available);
    const kpiPayload = { avail: avail, s28: s28, subsTotal: snap.channel && snap.channel.subscribers };

    if (!shouldSkipDomRewrite("ov_kpi", kpiRow, kpiPayload, opts)) {
      const netSubs = Number(s28.subscribersGained || 0) - Number(s28.subscribersLost || 0);
      kpiRow.innerHTML =
        '<div class="card kpi-card"><p class="kpi-readout"><span class="kpi-label">28-Day Views</span><span class="kpi-value">' + (avail ? fmtNum(s28.views) : "--") + '</span><span class="kpi-sub">Total channel views</span></p></div>' +
        '<div class="card kpi-card"><p class="kpi-readout"><span class="kpi-label">Watch Time</span><span class="kpi-value">' + (avail ? fmtNum(Math.round(s28.estimatedMinutesWatched || 0)) + " min" : "--") + '</span><span class="kpi-sub">Last 28 days IST</span></p></div>' +
        '<div class="card kpi-card"><p class="kpi-readout"><span class="kpi-label">Avg View Duration</span><span class="kpi-value">' + (avail ? fmtDuration(s28.averageViewDuration) : "--") + '</span><span class="kpi-sub">' + (avail ? Number(s28.averageViewPercentage || 0).toFixed(1) + "% avg retention" : "Analytics loading") + '</span></p></div>' +
        '<div class="card kpi-card"><p class="kpi-readout"><span class="kpi-label">Subscribers</span><span class="kpi-value">' + fmtNum(snap.channel && snap.channel.subscribers) + '</span><span class="kpi-sub">' + (netSubs >= 0 ? "+" : "") + fmtNum(netSubs) + ' in last 28d</span></p></div>';
    }

    const sd = snap.schedule_decision || {};
    const sdEl = $("schedule-decision-card");
    if ($("schedule-summary-text")) {
      $("schedule-summary-text").textContent = sd.will_produce_today
        ? "Today needs a new upload (" + (sd.formats_needed_today || ["short"]).join(", ") + "). Automated cron windows trigger staggered checks across IST."
        : "Today's release is already scheduled on YouTube. Automation holds production until the next uncovered day.";
    }
    if (!shouldSkipDomRewrite("ov_sched", sdEl, sd, opts)) {
      sdEl.innerHTML =
        '<div class="card-subtle"><p class="kpi-readout"><span class="kpi-label">Today Coverage</span><span class="small" style="font-weight:600">' + (sd.will_produce_today ? "Production Pending" : "Covered & Scheduled") + '</span></p></div>' +
        '<div class="card-subtle"><p class="kpi-readout"><span class="kpi-label">Scheduled Queue Until</span><span class="small" style="font-weight:600">' + escapeHtml(sd.scheduled_until || "No future slots") + '</span></p></div>' +
        '<div class="card-subtle"><p class="kpi-readout"><span class="kpi-label">Queued Uploads</span><span class="small" style="font-weight:600">' + fmtNum((sd.upcoming_scheduled_videos || []).length) + ' upcoming</span></p></div>';
    }

    const upEl = $("overview-upcoming-list");
    const upcoming = (sd.upcoming_scheduled_videos || []).slice(0, 3);
    if (upEl && !shouldSkipDomRewrite("ov_upcoming", upEl, upcoming, opts)) {
      upEl.innerHTML = upcoming.length
        ? upcoming.map(function (u) {
            const vidMatch = (snap.videos || []).find(function (x) { return x.video_id === u.video_id; }) || { video_id: u.video_id, title: u.title };
            return (
              '<div class="health-row">' +
                '<div style="min-width:0"><strong class="small" style="display:block">' + escapeHtml(u.title || "Scheduled Release") + '</strong><span class="tiny muted">' + escapeHtml((u.format === "short" ? "Short" : "Long") + " • " + (u.publish_ist || "--")) + '</span></div>' +
                '<button type="button" class="btn btn-secondary btn-sm" data-video-manage="' + escapeHtml(vidMatch.video_id || "") + '" aria-label="Manage schedule for ' + escapeHtml(u.title || "video") + '">Manage</button>' +
              '</div>'
            );
          }).join("")
        : '<p class="muted tiny" style="margin:0">No upcoming scheduled queue entries right now.</p>';
      wireVideoCardActions(upEl);
    }

    const healthEl = $("overview-health-list");
    const cfg = snap.config_status || {};
    const healthSig = { cfg: cfg, anAvail: avail, chan: Boolean(snap.channel && snap.channel.title) };
    if (healthEl && !shouldSkipDomRewrite("ov_health", healthEl, healthSig, opts)) {
      const checks = [
        { name: "YouTube Data API v3", ok: Boolean(snap.channel && snap.channel.title), tag: snap.channel && snap.channel.title ? "Connected" : "Waiting" },
        { name: "YouTube Analytics v2", ok: avail, tag: avail ? "Healthy" : "Unavailable" },
        { name: "Gemini + Groq 3-Way AI", ok: Boolean(cfg.GEMINI_API_KEY || cfg.GEMINI_API_KEY_BACKUP || cfg.LLAMA_API_KEY), tag: (cfg.GEMINI_API_KEY && cfg.LLAMA_API_KEY) ? "3-Way Ready" : (cfg.GEMINI_API_KEY ? "Gemini Ready" : "Missing") },
        { name: "GitHub Actions Dispatch", ok: Boolean(cfg.GH_PAT), tag: cfg.GH_PAT ? "Ready" : "Needs PAT" },
        { name: "Telegram Bot API", ok: Boolean(cfg.TELEGRAM_BOT_TOKEN && cfg.ALLOWED_CHAT_ID), tag: (cfg.TELEGRAM_BOT_TOKEN && cfg.ALLOWED_CHAT_ID) ? "Active" : "Incomplete" }
      ];
      healthEl.innerHTML = checks.map(function (c) {
        return (
          '<div class="health-row">' +
            '<span>' + escapeHtml(c.name) + '</span>' +
            '<span class="pill ' + (c.ok ? "pill-ok" : "pill-warn") + '">' + escapeHtml(c.tag) + '</span>' +
          '</div>'
        );
      }).join("");
    }

    const recentEl = $("overview-recent-grid");
    const recentVideos = (snap.videos || []).slice(0, 6);
    if (!shouldSkipDomRewrite("ov_recent", recentEl, recentVideos, opts)) {
      recentEl.innerHTML = recentVideos.length
        ? recentVideos.map(buildYouTubeCardHtml).join("")
        : '<p class="muted small">No recent videos returned yet.</p>';
      wireVideoCardActions(recentEl);
    }
  }

  function renderVideosPage(snap, opts) {
    const testEl = $("test-videos-list");
    const testItems = getTestFeedItems(snap);
    const delAllBtn = $("delete-all-tests-btn");
    setVisible(delAllBtn, testItems.length > 0);

    if (!shouldSkipDomRewrite("vid_tests", testEl, testItems, opts)) {
      if (!testItems.length) {
        testEl.innerHTML = '<div class="card"><p class="muted small" style="margin:0">No private test previews queued. Create a test render from Create Video or Assistant to inspect it here.</p></div>';
      } else {
        testEl.innerHTML = testItems.map(function (it) {
          const titleSafe = escapeHtml(it.title || "Private Test Video");
          const tThumb = getItemThumbId(it);
          const tWhen = getItemTime(it) || "Ready to play";
          const meta = getItemMeta(it);
          const rightBadge = (meta.durationSec > 0 ? meta.format + " • " + fmtDuration(meta.durationSec) : meta.format);
          const metaParts = ["Private Test"];
          if (meta.durationSec > 0) metaParts.push(fmtDuration(meta.durationSec));
          if (meta.sizeMb > 0) metaParts.push(meta.sizeMb + " MB");
          metaParts.push(tWhen);
          return (
            '<article class="card video-card">' +
              '<div class="video-thumb-wrap" aria-hidden="true">' +
                '<img data-test-card-img="' + escapeHtml(it.id || "") + '" data-thumb-id="' + escapeHtml(tThumb) + '" alt="" aria-hidden="true" class="video-thumb" hidden />' +
                '<div class="video-thumb-fallback">' + ICONS.film + '<span>MP4 Preview</span></div>' +
                '<span class="pill pill-accent thumb-badge">Test Preview</span>' +
                '<span class="pill thumb-badge-right">' + escapeHtml(rightBadge) + '</span>' +
              '</div>' +
              '<div class="video-card-body">' +
                '<div>' +
                  '<h3 class="video-card-title">' + titleSafe + '</h3>' +
                  '<p class="video-meta-line">' + escapeHtml(metaParts.join(" • ")) + '</p>' +
                  (meta.topicSummary ? '<p class="tiny muted" style="margin:4px 0 0">' + escapeHtml(meta.topicSummary) + '</p>' : '') +
                '</div>' +
                '<div class="video-actions">' +
                  '<button type="button" class="btn btn-primary btn-sm" data-play-test="' + escapeHtml(it.id) + '" aria-label="Watch test preview: ' + titleSafe + '">' + ICONS.play + '<span>Watch</span></button>' +
                  '<button type="button" class="btn btn-secondary btn-sm" data-test-details="' + escapeHtml(it.id) + '" aria-label="Details, thumbnail and metadata for ' + titleSafe + '">' + ICONS.info + '<span>Details</span></button>' +
                  '<button type="button" class="btn btn-danger btn-sm" data-delete-test="' + escapeHtml(it.id) + '" aria-label="Delete preview: ' + titleSafe + '">' + ICONS.trash + '<span>Delete</span></button>' +
                '</div>' +
              '</div>' +
            '</article>'
          );
        }).join("");
        bindTestPreviewActions(testEl, testItems);
      }
    }

    const q = state.videoSearch.trim().toLowerCase();
    const filtered = (snap.videos || []).filter(function (v) {
      if (q && !(v.title || "").toLowerCase().includes(q)) return false;
      if (state.videoFilter === "short") return v.format === "short";
      if (state.videoFilter === "long") return v.format === "long";
      if (state.videoFilter === "scheduled") return v.privacy === "private" && v.scheduled_publish_ist;
      if (state.videoFilter === "public") return v.privacy === "public";
      return true;
    }).slice();

    if (state.videoSort === "views") {
      filtered.sort(function (a, b) { return Number(b.views || 0) - Number(a.views || 0); });
    } else if (state.videoSort === "likes") {
      filtered.sort(function (a, b) { return Number(b.likes || 0) - Number(a.likes || 0); });
    } else if (state.videoSort === "scheduled") {
      filtered.sort(function (a, b) {
        const aS = a.privacy === "private" && a.scheduled_publish_ist ? 1 : 0;
        const bS = b.privacy === "private" && b.scheduled_publish_ist ? 1 : 0;
        return bS - aS;
      });
    }

    const isGrid = state.videoView !== "table";
    const gridEl = $("yt-videos-grid");
    const tableWrap = $("yt-videos-table-wrap");
    const tbody = $("yt-videos-tbody");

    setVisible(gridEl, isGrid);
    setVisible(tableWrap, !isGrid);
    if ($("view-grid-btn")) $("view-grid-btn").setAttribute("aria-pressed", isGrid ? "true" : "false");
    if ($("view-table-btn")) $("view-table-btn").setAttribute("aria-pressed", isGrid ? "false" : "true");

    const sigObj = { view: state.videoView, filter: state.videoFilter, sort: state.videoSort, q: q, items: filtered };
    if (isGrid) {
      if (!shouldSkipDomRewrite("vid_yt_grid", gridEl, sigObj, opts)) {
        gridEl.innerHTML = filtered.length
          ? filtered.map(buildYouTubeCardHtml).join("")
          : '<div class="card"><p class="muted small" style="margin:0">No channel videos match the active search or filter.</p></div>';
        wireVideoCardActions(gridEl);
      }
    } else if (!shouldSkipDomRewrite("vid_yt_table", tbody, sigObj, opts)) {
      tbody.innerHTML = filtered.length
        ? filtered.map(function (v) {
            const isSched = v.privacy === "private" && v.scheduled_publish_ist;
            const statusText = isSched ? "Scheduled" : (v.privacy || "Private");
            const titleSafe = escapeHtml(v.title || "");
            return (
              '<tr>' +
                '<td><div class="table-video-cell"><img src="' + escapeHtml(v.thumbnail_url) + '" alt="" aria-hidden="true" class="table-thumb" loading="lazy" /><span>' + titleSafe + '</span></div></td>' +
                '<td>' + escapeHtml(v.format === "short" ? "Short" : "Long") + " (" + fmtDuration(v.duration_sec) + ')</td>' +
                '<td>' + escapeHtml(statusText) + '</td>' +
                '<td>' + fmtNum(v.views) + '</td>' +
                '<td>' + escapeHtml(isSched ? v.scheduled_publish_ist : (v.published_ist || "--")) + '</td>' +
                '<td><div class="row-wrap">' +
                  '<button type="button" class="btn btn-secondary btn-sm" data-video-details="' + escapeHtml(v.video_id) + '" aria-label="Details for ' + titleSafe + '">Details</button>' +
                  '<button type="button" class="btn btn-secondary btn-sm" data-video-manage="' + escapeHtml(v.video_id) + '" aria-label="Manage ' + titleSafe + '">Manage</button>' +
                '</div></td>' +
              '</tr>'
            );
          }).join("")
        : '<tr><td colspan="6" class="muted small">No channel videos match your filter.</td></tr>';
      wireVideoCardActions(tbody);
    }
  }

  function renderAnalyticsPage(snap, opts) {
    const bdMap = (snap && snap.analytics_breakdowns) || {};
    const snapBd = bdMap[String(state.analyticsDays)] || bdMap["28"] || null;
    const effectiveExtra = (state.analyticsExtra && Number(state.analyticsExtra.period_days || 28) === state.analyticsDays)
      ? state.analyticsExtra
      : (snapBd || state.analyticsExtra);
    const src = (effectiveExtra && effectiveExtra.analytics) || snap.analytics || {};
    const s28 = src.summary_28d || {};
    const avail = Boolean(src.available);
    const kpiEl = $("analytics-kpi-row");

    if (!shouldSkipDomRewrite("an_kpi", kpiEl, { days: state.analyticsDays, s28: s28, avail: avail }, opts)) {
      const netSubs = Number(s28.subscribersGained || 0) - Number(s28.subscribersLost || 0);
      kpiEl.innerHTML =
        '<div class="card kpi-card"><p class="kpi-readout"><span class="kpi-label">Views (' + state.analyticsDays + 'd)</span><span class="kpi-value">' + (avail ? fmtNum(s28.views) : "--") + '</span></p></div>' +
        '<div class="card kpi-card"><p class="kpi-readout"><span class="kpi-label">Watch Minutes</span><span class="kpi-value">' + (avail ? fmtNum(Math.round(s28.estimatedMinutesWatched || 0)) : "--") + '</span></p></div>' +
        '<div class="card kpi-card"><p class="kpi-readout"><span class="kpi-label">Avg Retention</span><span class="kpi-value">' + (avail ? Number(s28.averageViewPercentage || 0).toFixed(1) + "%" : "--") + '</span></p></div>' +
        '<div class="card kpi-card"><p class="kpi-readout"><span class="kpi-label">Net Subscribers</span><span class="kpi-value">' + (avail ? ((netSubs >= 0 ? "+" : "") + fmtNum(netSubs)) : "--") + '</span></p></div>';
    }

    const dailyRows = (src.daily_trend || []).slice(-14);
    const chartEl = $("daily-trend-chart");
    const chartTableWrap = $("daily-trend-table-wrap");
    const mKey = state.chartMetric;
    if (!shouldSkipDomRewrite("an_chart", chartEl, { metric: mKey, daily: dailyRows }, opts)) {
      if (!dailyRows.length) {
        chartEl.innerHTML = '<p class="muted small">Daily YouTube Analytics time series not available yet.</p>';
        if (chartTableWrap) chartTableWrap.innerHTML = '<p class="muted small" style="padding:10px">No daily metrics available.</p>';
      } else {
        const vals = dailyRows.map(function (r) { return Number(r[mKey] || 0); });
        const maxVal = Math.max.apply(null, vals.concat([1]));
        chartEl.innerHTML = dailyRows.map(function (r) {
          const v = Number(r[mKey] || 0);
          const hPct = Math.max(6, Math.round((v / maxVal) * 100));
          const dayShort = String(r.day || "").slice(-5);
          const valLabel = mKey === "averageViewPercentage" ? v.toFixed(1) + "%" : fmtNum(Math.round(v));
          return (
            '<div class="chart-col">' +
              '<div class="chart-bar-wrap"><div class="chart-bar" style="height:' + hPct + '%" title="' + escapeHtml(r.day + ": " + valLabel) + '"></div></div>' +
              '<span class="chart-day">' + escapeHtml(dayShort) + '</span>' +
            '</div>'
          );
        }).join("");
        if (chartTableWrap) {
          chartTableWrap.innerHTML =
            '<table class="video-table"><thead><tr><th scope="col">Date</th><th scope="col">Views</th><th scope="col">Watch Min</th><th scope="col">Retention</th></tr></thead><tbody>' +
            dailyRows.slice().reverse().map(function (r) {
              return '<tr><td>' + escapeHtml(r.day || "") + '</td><td>' + fmtNum(r.views) + '</td><td>' + fmtNum(Math.round(r.estimatedMinutesWatched || 0)) + '</td><td>' + Number(r.averageViewPercentage || 0).toFixed(1) + '%</td></tr>';
            }).join("") +
            '</tbody></table>';
        }
      }
    }

    const trafficEl = $("traffic-sources-list");
    const tRows = (effectiveExtra && effectiveExtra.traffic_sources) || [];
    if (!shouldSkipDomRewrite("an_traffic", trafficEl, tRows, opts)) {
      if (!tRows.length) {
        trafficEl.innerHTML = '<p class="muted small">Traffic sources data not available for this window yet.</p>';
      } else {
        const totViews = tRows.reduce(function (acc, r) { return acc + Number(r.views || 0); }, 0) || 1;
        trafficEl.innerHTML = tRows.slice(0, 7).map(function (r) {
          const v = Number(r.views || 0);
          const pct = Math.round((v / totViews) * 100);
          const name = String(r.insightTrafficSourceType || "OTHER").replace(/_/g, " ");
          return (
            '<div class="metric-row">' +
              '<div class="row-between"><span class="small">' + escapeHtml(name) + '</span><span class="tiny muted">' + fmtNum(v) + ' views (' + pct + '%)</span></div>' +
              '<div class="meter-track"><div class="meter-fill" style="width:' + Math.max(3, pct) + '%"></div></div>' +
            '</div>'
          );
        }).join("");
      }
    }

    const audEl = $("audience-split-list");
    const aRows = (effectiveExtra && effectiveExtra.audience_split) || [];
    if (!shouldSkipDomRewrite("an_audience", audEl, aRows, opts)) {
      if (!aRows.length) {
        audEl.innerHTML = '<p class="muted small">Subscriber audience split not available for this window yet.</p>';
      } else {
        const totA = aRows.reduce(function (acc, r) { return acc + Number(r.views || 0); }, 0) || 1;
        audEl.innerHTML = aRows.map(function (r) {
          const v = Number(r.views || 0);
          const pct = Math.round((v / totA) * 100);
          const lbl = r.subscribedStatus === "SUBSCRIBED" ? "Subscribed Viewers" : "New / Non-Subscribed Viewers";
          return (
            '<div class="metric-row">' +
              '<div class="row-between"><span class="small">' + escapeHtml(lbl) + '</span><span class="tiny muted">' + fmtNum(v) + ' views (' + pct + '%)</span></div>' +
              '<div class="meter-track"><div class="meter-fill" style="width:' + Math.max(3, pct) + '%"></div></div>' +
            '</div>'
          );
        }).join("");
      }
    }

    const topEl = $("top-videos-list");
    const topVids = (src.top_videos || []).slice(0, 8);
    if (!shouldSkipDomRewrite("an_top", topEl, topVids, opts)) {
      const lib = snap.videos || [];
      topEl.innerHTML = topVids.length
        ? topVids.map(function (tv) {
            const match = lib.find(function (v) { return v.video_id === tv.video; });
            const title = (match && match.title) || ("YouTube Video " + tv.video);
            return (
              '<div class="card-subtle row-between">' +
                '<div style="min-width:0">' +
                  '<strong class="small" style="display:block">' + escapeHtml(title) + '</strong>' +
                  '<span class="tiny muted">' + fmtNum(tv.views) + ' views • ' + fmtNum(Math.round(tv.estimatedMinutesWatched || 0)) + ' watch min • ' + Number(tv.averageViewPercentage || 0).toFixed(1) + '% retention</span>' +
                '</div>' +
                '<button type="button" class="btn btn-secondary btn-sm" data-video-details="' + escapeHtml(tv.video) + '" aria-label="Insights for ' + escapeHtml(title) + '">Details</button>' +
              '</div>'
            );
          }).join("")
        : '<p class="muted small">No top video analytics rows available yet.</p>';
      wireVideoCardActions(topEl);
    }
  }

  function renderActivityPage(snap, opts) {
    const timelineEl = $("activity-timeline");
    const runsEl = $("workflow-runs-list");
    const allFeed = snap.notifications || [];
    const feed = allFeed.filter(function (n) {
      if (state.feedFilter === "videos") return (n.event || "").indexOf("video") !== -1 || Boolean(getItemFileId(n));
      if (state.feedFilter === "reports") return (n.event || "").indexOf("summary") !== -1 || (n.event || "").indexOf("morning") !== -1 || (n.event || "").indexOf("audit") !== -1;
      return true;
    });

    if (!shouldSkipDomRewrite("act_feed", timelineEl, { f: state.feedFilter, items: feed.slice(0, 20) }, opts)) {
      timelineEl.innerHTML = feed.length
        ? feed.slice(0, 20).map(function (n) {
            const hasVideo = Boolean(getItemPreviewUrl(n) || getItemFileId(n));
            const whenStr = getItemTime(n);
            return (
              '<article class="card-subtle feed-item">' +
                '<div class="row-between"><strong class="small">' + escapeHtml(n.title || n.event || "Studio Alert") + '</strong><span class="tiny muted">' + escapeHtml(whenStr) + '</span></div>' +
                '<p class="feed-body-preview">' + escapeHtml(n.message || "") + '</p>' +
                '<div class="row-wrap">' +
                  '<button type="button" class="btn btn-secondary btn-sm" data-inspect-feed="' + escapeHtml(n.id || "") + '">Inspect Message</button>' +
                  (hasVideo ? '<button type="button" class="btn btn-secondary btn-sm" data-test-details="' + escapeHtml(n.id) + '">' + ICONS.info + '<span>Details</span></button>' : '') +
                  (hasVideo ? '<button type="button" class="btn btn-primary btn-sm" data-play-test="' + escapeHtml(n.id) + '">' + ICONS.play + '<span>Watch MP4</span></button>' : '') +
                '</div>' +
              '</article>'
            );
          }).join("")
        : '<p class="muted small">No notifications match this filter.</p>';
      timelineEl.querySelectorAll("[data-inspect-feed]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const item = feed.find(function (x) { return String(x.id || "") === btn.getAttribute("data-inspect-feed"); });
          if (!item) return;
          openModal({
            title: item.title || "Automation Alert",
            wide: true,
            html:
              '<div class="stack-form">' +
                '<p class="tiny muted" style="margin:0">Timestamp: ' + escapeHtml(getItemTime(item) || "--") + ' • Event: ' + escapeHtml(item.event || "--") + '</p>' +
                '<pre class="feed-detail-pre">' + escapeHtml(item.message || "No detailed body logged.") + '</pre>' +
              '</div>'
          });
        });
      });
      bindTestPreviewActions(timelineEl, feed);
    }

    const runs = getWorkflowRuns(snap);
    if (!shouldSkipDomRewrite("act_runs", runsEl, runs, opts)) {
      runsEl.innerHTML = runs.length
        ? runs.map(function (r) {
            const conc = r.conclusion || r.status || "unknown";
            const pCls = conc === "success" ? "pill-ok" : (conc === "failure" || conc === "cancelled" ? "pill-danger" : "pill-info");
            const active = isRunActive(r);
            const chipsHtml = r.inputs ? ('<div class="live-meta-grid" style="margin-top:4px">' + formatWorkflowInputsChips(r).map(function (c) {
              return '<span class="pill">' + escapeHtml(c.lbl + ": " + c.val) + '</span>';
            }).join("") + '</div>') : "";
            return (
              '<article class="card-subtle feed-item">' +
                '<div class="row-between"><strong class="small">' + escapeHtml(r.display_title || r.name || "Workflow Run") + '</strong><span class="pill ' + pCls + '">' + escapeHtml(conc) + '</span></div>' +
                '<p class="tiny muted" style="margin:0">Started: ' + escapeHtml(r.created_at_ist || r.created_ist || "--") + (r.active_step ? " • Stage: " + escapeHtml(r.active_step) : "") + '</p>' +
                chipsHtml +
                '<div class="row-wrap">' +
                  '<a href="' + escapeHtml(r.html_url || r.url || "#") + '" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">' + ICONS.external + '<span>GitHub Logs</span></a>' +
                  (active ? '<button type="button" class="btn btn-danger btn-sm" data-cancel-run="' + escapeHtml(r.id) + '">Cancel</button>' : '') +
                '</div>' +
              '</article>'
            );
          }).join("")
        : '<p class="muted small">No recent GitHub Actions runs loaded.</p>';
      runsEl.querySelectorAll("[data-cancel-run]").forEach(function (btn) {
        btn.addEventListener("click", async function () {
          btn.disabled = true;
          const res = await apiPost("control_cancel_run", { params: { run_id: btn.getAttribute("data-cancel-run") } });
          showGlobalAlert(res.ok ? "Cancellation dispatched." : (res.error || "Cancel failed."), res.ok ? "ok" : "err");
          refreshDashboard({ force: true });
        });
      });
    }
  }

  function buildLocalSnapshotFallbackAnswer(question, snap) {
    const isHindi = /[\u0900-\u097F]/.test(String(question || ""));
    if (!snap) {
      return isHindi
        ? "अभी Apps Script का UrlFetch कोटा पूरा है और स्थानीय कैश उपलब्ध नहीं है। Settings में Backup Gemini API Key जोड़कर तुरंत जारी रखें।"
        : "Google Apps Script's daily UrlFetch quota is temporarily reached and no cached studio data is available yet. Add a Backup Gemini API Key in Settings to bypass this limit.";
    }
    const ch = snap.channel || {};
    const sd = snap.schedule_decision || {};
    const s28 = (snap.analytics && snap.analytics.summary_28d) || {};
    const upList = sd.upcoming_scheduled_videos || [];
    const nextUp = upList.length ? (upList[0].title + " (" + upList[0].publish_ist + ")") : (sd.scheduled_until || "None");
    if (isHindi) {
      return (
        "Apps Script UrlFetch कोटा सीमा के कारण कैश डेटा से जवाब (अंतिम सिंक: " + (snap.synced_at_ist || "recent") + "):\n\n" +
        "• चैनल: " + (ch.title || "Steps of Tomorrow") + " | सब्सक्राइबर्स: " + fmtNum(ch.subscribers) + " | कुल व्यूज़: " + fmtNum(ch.total_views) + "\n" +
        "• आज की वीडियो स्थिति (" + (sd.today_ist || "") + "): " + (sd.will_produce_today ? "आज नई वीडियो बनानी शेष है" : "आज की शेड्यूल्ड वीडियो पूरी तरह कवर्ड है") + "\n" +
        "• अगली वीडियो: " + nextUp + "\n" +
        "• 28-दिन: " + fmtNum(s28.views) + " व्यूज़, " + fmtNum(Math.round(s28.estimatedMinutesWatched || 0)) + " वॉच मिनट\n\n" +
        "Settings में अपनी Backup Gemini API Key सेव करने पर लाइव AI बिना कोटा रुकावट जवाब देगा।"
      );
    }
    return (
      "Cached Studio Summary (Apps Script UrlFetch quota reached; synced " + (snap.synced_at_ist || "recently") + "):\n\n" +
      "- Channel: " + (ch.title || "Steps of Tomorrow") + " | Subscribers: " + fmtNum(ch.subscribers) + " | Total Views: " + fmtNum(ch.total_views) + "\n" +
      "- Today (" + (sd.today_ist || "") + "): " + (sd.will_produce_today ? "Production needed today (" + (sd.formats_needed_today || ["short"]).join(", ") + ")" : "Today's release is already covered on YouTube") + "\n" +
      "- Next Scheduled Video: " + nextUp + "\n" +
      "- 28-Day Analytics: " + fmtNum(s28.views) + " views, " + fmtNum(Math.round(s28.estimatedMinutesWatched || 0)) + " watch min\n\n" +
      "Tip: Save a Backup Gemini API Key in Settings for full direct AI responses during Apps Script quota windows."
    );
  }

  async function callDirectBrowserAiFallback(question, geminiKey, llamaKey, snap) {
    const cleanSnap = snap ? {
      synced_at_ist: snap.synced_at_ist,
      channel: snap.channel,
      schedule_decision: snap.schedule_decision,
      analytics_summary_28d: snap.analytics && snap.analytics.summary_28d,
      recent_videos: (snap.videos || []).slice(0, 12).map(function (v) {
        return { title: v.title, format: v.format, privacy: v.privacy, views: v.views, scheduled_publish_ist: v.scheduled_publish_ist, published_ist: v.published_ist };
      }),
      recent_runs: getWorkflowRuns(snap).slice(0, 5).map(function (r) {
        return { id: r.id, status: r.status, conclusion: r.conclusion, created_at_ist: r.created_at_ist, active_step: r.active_step };
      })
    } : {};

    const sysPrompt =
      "You are Studio AI for YouTube channel 'Steps of Tomorrow'. Respond strictly in the SAME language/script as the user (Hindi Devanagari if Hindi, English if English, Hinglish if Hinglish). " +
      "Never use emojis (screen-reader accessibility). Use ONLY this cached studio context below and clarify if user wants to launch a new GitHub workflow from Create Video when Apps Script quota is exhausted:\n" +
      JSON.stringify(cleanSnap);

    const models = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-helium", "gemini-4-hydrogen"];
    const keyList = String(geminiKey || "").split(/[\s,]+/).filter(Boolean);
    for (let kIdx = 0; kIdx < keyList.length; kIdx++) {
      for (let i = 0; i < models.length; i++) {
        try {
          const resp = await fetch(
            "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(models[i]) + ":generateContent?key=" + encodeURIComponent(keyList[kIdx]),
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: sysPrompt }] },
                contents: [{ role: "user", parts: [{ text: question }] }]
              })
            }
          );
          if (resp.ok) {
            const data = await resp.json();
            const txt = (((data.candidates || [])[0] || {}).content || {}).parts || [];
            const out = txt.map(function (p) { return p.text || ""; }).join("\n").trim();
            if (out) return out + "\n\n(Answered via Direct Backup Gemini Key — Apps Script UrlFetch quota is resting)";
          }
        } catch (e) {}
      }
    }

    const llamaList = String(llamaKey || "").split(/[\s,]+/).filter(Boolean);
    for (let lIdx = 0; lIdx < llamaList.length; lIdx++) {
      const lk = llamaList[lIdx];
      let baseUrl = "https://api.llama.com/compat/v1";
      let lModels = ["Llama-4-Maverick-17B-128E-Instruct-FP8", "Llama-4-Scout-17B-16E-Instruct-FP8"];
      if (lk.indexOf("gsk_") === 0) {
        baseUrl = "https://api.groq.com/openai/v1";
        lModels = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b", "meta-llama/llama-4-maverick-17b-128e-instruct"];
      } else if (lk.indexOf("sk-or-") === 0) {
        baseUrl = "https://openrouter.ai/api/v1";
        lModels = ["meta-llama/llama-4-maverick:free", "meta-llama/llama-4-scout:free"];
      } else if (lk.indexOf("csk-") === 0) {
        baseUrl = "https://api.cerebras.ai/v1";
        lModels = ["llama-4-scout-17b-16e-instruct", "llama-4-maverick-17b-128e-instruct"];
      }
      for (let mIdx = 0; mIdx < lModels.length; mIdx++) {
        try {
          const resp = await fetch(baseUrl + "/chat/completions", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": "Bearer " + lk },
            body: JSON.stringify({
              model: lModels[mIdx],
              messages: [{ role: "system", content: sysPrompt }, { role: "user", content: question }],
              temperature: 0.35
            })
          });
          if (resp.ok) {
            const data = await resp.json();
            const out = ((((data.choices || [])[0] || {}).message || {}).content || "").trim();
            if (out) return out + "\n\n(Answered via Direct Meta Llama 4 Failover Key — Apps Script UrlFetch quota is resting)";
          }
        } catch (e) {}
      }
    }
    return "";
  }

  function renderSettingsPage(snap, opts) {
    if ($("settings-user-email")) $("settings-user-email").textContent = state.email || snap.email || "owner";
    const cfgEl = $("settings-config-status");
    const cfg = snap.config_status || {};
    if (!shouldSkipDomRewrite("set_cfg", cfgEl, cfg, opts)) {
      cfgEl.innerHTML = Object.keys(cfg).map(function (k) {
        const ok = Boolean(cfg[k]);
        return '<span class="pill ' + (ok ? "pill-ok" : "pill-danger") + '">' + escapeHtml(k) + ': ' + (ok ? "Configured" : "Missing") + '</span>';
      }).join("");
    }
    const bStatus = $("backup-gemini-status");
    if (bStatus) {
      let hasLocal = false;
      try { hasLocal = Boolean(localStorage.getItem(KEYS.backupGeminiKey)); } catch (e) {}
      const hasCloud = Boolean(cfg.GEMINI_API_KEY_BACKUP);
      if (hasLocal && hasCloud) {
        bStatus.className = "pill pill-ok";
        bStatus.textContent = "Cloud + Browser Ready (Auto-Switch ON)";
      } else if (hasCloud) {
        bStatus.className = "pill pill-ok";
        bStatus.textContent = "Cloud Auto-Switch Ready";
      } else if (hasLocal) {
        bStatus.className = "pill pill-warn";
        bStatus.textContent = "Browser Local Only";
      } else {
        bStatus.className = "pill pill-warn";
        bStatus.textContent = "Not Set";
      }
    }
    const lStatus = $("backup-llama-status");
    if (lStatus) {
      let hasLocalL = false;
      try { hasLocalL = Boolean(localStorage.getItem(KEYS.backupLlamaKey)); } catch (e) {}
      const hasCloudL = Boolean(cfg.LLAMA_API_KEY);
      if (hasLocalL && hasCloudL) {
        lStatus.className = "pill pill-ok";
        lStatus.textContent = "Llama 4 Cloud + Browser Ready";
      } else if (hasCloudL) {
        lStatus.className = "pill pill-ok";
        lStatus.textContent = "Llama 4 Cloud Ready";
      } else if (hasLocalL) {
        lStatus.className = "pill pill-warn";
        lStatus.textContent = "Browser Local Only";
      } else {
        lStatus.className = "pill pill-warn";
        lStatus.textContent = "Not Set";
      }
    }
    const ghPatStatus = $("backup-gh-pat-status");
    if (ghPatStatus) {
      let hasLocalPat = false;
      try { hasLocalPat = Boolean(localStorage.getItem(KEYS.backupGhPat)); } catch (e) {}
      if (hasLocalPat) {
        ghPatStatus.className = "pill pill-ok";
        ghPatStatus.textContent = "Direct Browser Shield Active";
      } else if (cfg.GH_PAT) {
        ghPatStatus.className = "pill pill-ok";
        ghPatStatus.textContent = "Cloud Configured (Add Local Optional)";
      } else {
        ghPatStatus.className = "pill pill-warn";
        ghPatStatus.textContent = "Not Set";
      }
    }
  }

  /* ===========================
     Page-Specific Bindings
     =========================== */

  function initAssistantPage() {
    const msgBox = $("chat-messages");
    let history = [];
    try { history = JSON.parse(sessionStorage.getItem(KEYS.chat) || "[]") || []; } catch (e) {}

    function appendChatMsg(role, text) {
      const div = document.createElement("div");
      div.className = "chat-msg " + (role === "user" ? "user" : "assistant");
      const head = document.createElement("div");
      head.className = "chat-msg-head";
      head.innerHTML = "<span>" + (role === "user" ? "You" : "Studio AI") + "</span>";
      if (role !== "user") {
        const cp = document.createElement("button");
        cp.type = "button";
        cp.className = "btn btn-ghost btn-sm";
        cp.style.minHeight = "26px";
        cp.style.padding = "2px 8px";
        cp.setAttribute("aria-label", "Copy assistant reply");
        cp.innerHTML = ICONS.copy + "<span>Copy</span>";
        cp.addEventListener("click", function () {
          navigator.clipboard.writeText(text).then(function () {
            cp.innerHTML = ICONS.copy + "<span>Copied</span>";
            announce("Assistant reply copied");
          });
        });
        head.appendChild(cp);
      }
      const body = document.createElement("div");
      body.className = "chat-msg-body";
      body.textContent = text;
      div.appendChild(head);
      div.appendChild(body);
      msgBox.appendChild(div);
      msgBox.scrollTop = msgBox.scrollHeight;
    }

    if (history.length && msgBox) {
      msgBox.innerHTML = "";
      history.forEach(function (m) { appendChatMsg(m.role, m.text); });
    }

    async function sendAsk(prompt) {
      const q = String(prompt || "").trim();
      if (!q) return;
      appendChatMsg("user", q);
      history.push({ role: "user", text: q });
      try { sessionStorage.setItem(KEYS.chat, JSON.stringify(history.slice(-24))); } catch (e) {}
      const sendBtn = $("chat-send-btn");
      sendBtn.disabled = true;
      announce("Sending query to Studio AI");
      let reply = "";
      try {
        const res = await apiPost("chat_ask", { message: q });
        if (res && res.ok && (res.answer || res.reply)) {
          reply = res.answer || res.reply;
          if (Array.isArray(res.tools_used) && res.tools_used.indexOf("delete_test_video") !== -1) {
            state.videoBlobCache.clear();
            const dKeys = Array.isArray(res.deleted_test_keys) ? res.deleted_test_keys : [];
            const dSlugs = Array.isArray(res.deleted_test_slugs) ? res.deleted_test_slugs : [];
            purgeTestFromLocalSnapshot(dKeys, dSlugs, Boolean(res.deleted_all));
            refreshDashboard({ force: true, bypass_cooldown: true, manual: false });
          }
        } else {
          const errStr = String((res && res.error) || "");
          const isQuota = Boolean(res && res.quota_urlfetch_exceeded) || /urlfetch|too many times/i.test(errStr);
          if (isQuota) {
            const qLow = q.toLowerCase();
            const asksDelAll = /(delete|remove|purge|clear|डिलीट|हटा|साफ)/i.test(qLow) && /(test|preview|टेस्ट|प्रीव्यू)/i.test(qLow) && /(all|every|सब|सभी|सारे|सारी)/i.test(qLow);
            let ghPatSaved = "";
            try { ghPatSaved = (localStorage.getItem(KEYS.backupGhPat) || "").trim(); } catch (e) {}
            if (asksDelAll && ghPatSaved) {
              const ghRes = await tryDirectGitHubPurgeTest({ target: "all" });
              if (ghRes && ghRes.github_feed_synced) {
                purgeTestFromLocalSnapshot([], [], true);
                state.videoBlobCache.clear();
                refreshDashboard({ force: true, bypass_cooldown: true, manual: false });
                const isHiQ = /[\u0900-\u097F]/.test(q);
                reply = isHiQ
                  ? "सेव किए गए GitHub PAT के जरिए सभी टेस्ट प्रीव्यू वीडियो, थंबनेल, रिलीज़ एसेट्स, वर्कफ़्लो आर्टिफैक्ट्स और रिपॉजिटरी फ़ीड को हटा दिया गया है। (Telegram चैट मैसेज क्लीनअप Apps Script कोटा रीसेट पर या मैन्युअल रूप से होगा।)"
                  : "All test previews, thumbnails, release assets, workflow artifacts, and repository feed entries have been purged using your saved GitHub PAT. (Telegram chat message deletion requires Apps Script quota reset.)";
              }
            }
            let bk = "";
            let lk = "";
            try { bk = (localStorage.getItem(KEYS.backupGeminiKey) || "").trim(); } catch (e) {}
            try { lk = (localStorage.getItem(KEYS.backupLlamaKey) || "").trim(); } catch (e) {}
            if (!reply && (bk || lk)) {
              const directAns = await callDirectBrowserAiFallback(q, bk, lk, state.snapshot);
              if (directAns) reply = directAns;
            }
            if (!reply) {
              const hasRichSnap = Boolean(state.snapshot && state.snapshot.channel && state.snapshot.channel.title);
              reply = hasRichSnap
                ? buildLocalSnapshotFallbackAnswer(q, state.snapshot)
                : ((res && res.fallback_answer) || buildLocalSnapshotFallbackAnswer(q, state.snapshot));
            }
          } else {
            reply = errStr || "Assistant could not produce a response.";
          }
        }
      } catch (err) {
        reply = "Network error while contacting AI Assistant: " + (err && err.message ? err.message : "Request failed.");
      }
      sendBtn.disabled = false;
      appendChatMsg("assistant", reply);
      history.push({ role: "assistant", text: reply });
      try { sessionStorage.setItem(KEYS.chat, JSON.stringify(history.slice(-24))); } catch (e) {}
      announce(reply.slice(0, 140));
    }

    $("chat-form").addEventListener("submit", function (e) {
      e.preventDefault();
      const inp = $("chat-input");
      const val = inp.value.trim();
      if (!val) return;
      inp.value = "";
      sendAsk(val);
    });

    document.querySelectorAll("[data-quick-ask]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        sendAsk(btn.getAttribute("data-quick-ask"));
      });
    });

    $("chat-reset-btn").addEventListener("click", async function () {
      await apiPost("chat_reset", {});
      history = [];
      try { sessionStorage.removeItem(KEYS.chat); } catch (e) {}
      msgBox.innerHTML = "";
      appendChatMsg("assistant", "Started a fresh Studio AI conversation thread.");
      announce("Conversation thread reset");
    });
  }

  function initCreatePage() {
    const form = $("create-video-form");
    const typeEl = $("create-type");
    const modeEl = $("create-mode");
    const istGroup = $("custom-ist-group");
    const durSelect = $("create-duration-preset");
    const customDurRow = $("create-custom-dur-row");

    const SHORT_DUR_OPTIONS = [
      { v: "", l: "Auto Default (2m15s – 2m40s Short)" },
      { v: "30-45s", l: "Short Quick: 30 – 45 sec" },
      { v: "45-60s", l: "Short Standard: 45 – 60 sec" },
      { v: "60-90s", l: "Short Medium: 60 – 90 sec" },
      { v: "120-165s", l: "Short Story: 2m – 2m 45s" },
      { v: "custom", l: "Custom Min–Max Range..." }
    ];
    const LONG_DUR_OPTIONS = [
      { v: "", l: "Auto Default (8 – 12 min Feature)" },
      { v: "180-300s", l: "Short Feature: 3 – 5 min" },
      { v: "300s", l: "Exact 5 Minutes (300s)" },
      { v: "300-480s", l: "Deep Dive: 5 – 8 min" },
      { v: "480-720s", l: "Standard Documentary: 8 – 12 min" },
      { v: "900-1200s", l: "Extended Documentary: 15 – 20 min" },
      { v: "custom", l: "Custom Min–Max Range..." }
    ];

    function syncDurationOptions() {
      if (!durSelect || !typeEl) return;
      const fmt = typeEl.value;
      const prev = durSelect.value;
      const list = fmt === "long" ? LONG_DUR_OPTIONS : SHORT_DUR_OPTIONS;
      durSelect.innerHTML = list.map(function (o) {
        return '<option value="' + escapeHtml(o.v) + '">' + escapeHtml(o.l) + '</option>';
      }).join("");
      if (list.some(function (o) { return o.v === prev; })) {
        durSelect.value = prev;
      } else {
        durSelect.value = "";
      }
      if ($("create-dur-unit")) {
        $("create-dur-unit").value = fmt === "long" ? "m" : "s";
        if (durSelect.value !== "custom") {
          $("create-dur-min").value = fmt === "long" ? "5" : "45";
          $("create-dur-max").value = fmt === "long" ? "8" : "60";
        }
      }
      setVisible(customDurRow, durSelect.value === "custom");
    }
    window.__sotSyncDurationPresets = syncDurationOptions;
    syncDurationOptions();

    if (typeEl) {
      typeEl.addEventListener("change", function () {
        syncDurationOptions();
        announce("Video format changed to " + typeEl.value);
      });
    }
    if (durSelect) {
      durSelect.addEventListener("change", function () {
        const isC = durSelect.value === "custom";
        setVisible(customDurRow, isC);
        announce(isC ? "Custom min-max video length controls opened" : ("Duration set to " + (durSelect.value || "Auto default")));
      });
    }

    form.addEventListener("input", function () { window.__sotCreateUserEdited = true; });
    form.addEventListener("change", function () { window.__sotCreateUserEdited = true; });

    modeEl.addEventListener("change", function () {
      setVisible(istGroup, modeEl.value === "custom_ist");
    });

    document.querySelectorAll("[data-topic-preset]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        window.__sotCreateUserEdited = true;
        const t = $("create-topic");
        t.value = btn.getAttribute("data-topic-preset") || "";
        t.focus();
      });
    });

    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      const btn = $("create-submit-btn");
      const fb = $("create-feedback");
      btn.disabled = true;
      const mode = modeEl.value;
      let publishAt = "";
      if (mode === "custom_ist") {
        const rawDt = $("create-custom-ist").value;
        if (rawDt) publishAt = rawDt.length === 16 ? rawDt + ":00+05:30" : rawDt + "+05:30";
      }
      let targetDur = durSelect ? durSelect.value : "";
      if (targetDur === "custom") {
        const minV = Number(($("create-dur-min") && $("create-dur-min").value) || 0);
        const maxV = Number(($("create-dur-max") && $("create-dur-max").value) || 0);
        const unit = ($("create-dur-unit") && $("create-dur-unit").value) || "s";
        if (minV > 0 && maxV > minV) targetDur = minV + "-" + maxV + unit;
        else if (minV > 0) targetDur = minV + unit;
        else if (maxV > 0) targetDur = maxV + unit;
        else targetDur = "";
      }
      const params = {
        video_type: typeEl.value,
        topic: $("create-topic").value.trim(),
        target_duration_sec: targetDur,
        custom_prompt: ($("create-custom-prompt") && $("create-custom-prompt").value.trim()) || "",
        viral_time_ist: $("create-viral-time").value.trim() || "auto",
        publish_at: publishAt,
        force_run: $("create-force-run").checked,
        auto_bgm: $("create-auto-bgm").checked,
        dry_run: mode === "test_only",
        publish_now: mode === "publish_now",
        send_to_telegram: mode === "test_only",
        notify_lang: $("create-notify-lang").value
      };
      const res = await apiPost("control_trigger", { params: params });
      btn.disabled = false;
      if (res && res.ok) {
        fb.className = "alert-box ok";
        fb.textContent = "Production workflow started on GitHub Actions. Progress will appear in the live banner above and Activity page.";
        setVisible(fb, true);
        announce("Video production workflow started");
        refreshDashboard({ force: true });
      } else {
        fb.className = "alert-box err";
        fb.textContent = (res && res.error) || "Could not dispatch workflow.";
        setVisible(fb, true);
        announce(fb.textContent, true);
      }
    });
  }

  function initVideosPage() {
    try {
      const savedV = localStorage.getItem(KEYS.videoView);
      if (savedV === "table" || savedV === "grid") state.videoView = savedV;
    } catch (e) {}

    $("view-grid-btn").addEventListener("click", function () {
      state.videoView = "grid";
      try { localStorage.setItem(KEYS.videoView, "grid"); } catch (e) {}
      if (state.snapshot) renderVideosPage(state.snapshot, { forceDom: true });
      announce("Switched to grid layout");
    });

    $("view-table-btn").addEventListener("click", function () {
      state.videoView = "table";
      try { localStorage.setItem(KEYS.videoView, "table"); } catch (e) {}
      if (state.snapshot) renderVideosPage(state.snapshot, { forceDom: true });
      announce("Switched to table layout");
    });

    $("video-search-input").addEventListener("input", function (e) {
      state.videoSearch = e.target.value || "";
      if (state.snapshot) renderVideosPage(state.snapshot, { forceDom: true });
    });

    if ($("video-sort-select")) {
      $("video-sort-select").addEventListener("change", function (e) {
        state.videoSort = e.target.value || "recent";
        if (state.snapshot) renderVideosPage(state.snapshot, { forceDom: true });
        announce("Sorted videos by " + state.videoSort);
      });
    }

    document.querySelectorAll("[data-video-filter]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.videoFilter = btn.getAttribute("data-video-filter") || "all";
        document.querySelectorAll("[data-video-filter]").forEach(function (b) {
          b.setAttribute("aria-pressed", b === btn ? "true" : "false");
        });
        if (state.snapshot) renderVideosPage(state.snapshot, { forceDom: true });
      });
    });

    $("delete-all-tests-btn").addEventListener("click", function () {
      const items = getTestFeedItems(state.snapshot);
      if (!items.length) return;
      openModal({
        title: "Purge All Test Previews (" + items.length + ")?",
        html:
          '<div class="stack-form">' +
            '<p class="small" style="margin:0">Permanently delete all ' + items.length + ' test previews, metadata, thumbnails, Release assets, workflow artifacts, repo feed rows, and Telegram messages.</p>' +
            '<div class="row-wrap" style="justify-content:flex-end">' +
              '<button type="button" id="cancel-delall-btn" class="btn btn-secondary">Cancel</button>' +
              '<button type="button" id="confirm-delall-btn" class="btn btn-danger" data-autofocus>Delete All</button>' +
            '</div>' +
          '</div>',
        onMount: function () {
          $("cancel-delall-btn").addEventListener("click", closeModal);
          $("confirm-delall-btn").addEventListener("click", async function () {
            const btn = $("confirm-delall-btn");
            btn.disabled = true;
            const allKeys = [];
            const allSlugs = [];
            for (const it of items) {
              const fId = getItemFileId(it);
              const pUrl = getItemPreviewUrl(it);
              const sl = String((it.metadata && it.metadata.slug) || "").trim();
              const rId = String((it.metadata && it.metadata.gh_run_id) || "").trim();
              if (it.id) allKeys.push(it.id);
              if (fId) allKeys.push(fId);
              if (pUrl) allKeys.push(pUrl);
              if (rId) allKeys.push("run:" + rId);
              if (sl) {
                allSlugs.push(sl);
                allKeys.push("slug:" + sl);
              }
            }
            purgeTestFromLocalSnapshot(allKeys, allSlugs, true);
            const res = await apiPost("delete_test_video", { target: "all" });
            state.videoBlobCache.clear();
            closeModal();
            if (res && res.ok) {
              if (res.partial_quota && !res.github_feed_synced) {
                showGlobalAlert("Purged from studio cache; save GH_PAT in Settings or delete via Telegram/GitHub to finish remote cloud purge while Apps Script quota rests.", "warn");
              } else {
                showGlobalAlert("Purged all test previews, metadata, thumbnails, release assets, artifacts, and repository feed.", "ok");
              }
            } else {
              showGlobalAlert((res && res.error) || "Deleted locally; backend purge will finish on next sync.", "warn");
            }
            refreshDashboard({ force: true, bypass_cooldown: true, manual: true });
          });
        }
      });
    });
  }

  async function loadAnalyticsBreakdown(days) {
    const d = Number(days || 28);
    const snapBd = state.snapshot && state.snapshot.analytics_breakdowns && state.snapshot.analytics_breakdowns[String(d)];
    if (snapBd && snapBd.ok) {
      state.analyticsExtra = snapBd;
      if (state.snapshot) renderAnalyticsPage(state.snapshot, { force: true });
    }
    const res = await apiPost("analytics_breakdown", { days: d });
    if (res && res.ok) {
      state.analyticsExtra = res;
      if (state.snapshot) renderAnalyticsPage(state.snapshot, { force: true });
    } else if (snapBd && snapBd.ok) {
      state.analyticsExtra = snapBd;
      if (state.snapshot) renderAnalyticsPage(state.snapshot, { force: true });
    }
  }

  function initAnalyticsPage() {
    document.querySelectorAll("[data-an-days]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.analyticsDays = Number(btn.getAttribute("data-an-days") || 28);
        document.querySelectorAll("[data-an-days]").forEach(function (b) {
          b.setAttribute("aria-pressed", b === btn ? "true" : "false");
        });
        loadAnalyticsBreakdown(state.analyticsDays);
        announce("Loading " + state.analyticsDays + " day analytics report");
      });
    });

    document.querySelectorAll("[data-chart-metric]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.chartMetric = btn.getAttribute("data-chart-metric") || "views";
        document.querySelectorAll("[data-chart-metric]").forEach(function (b) {
          b.setAttribute("aria-pressed", b === btn ? "true" : "false");
        });
        if (state.snapshot) renderAnalyticsPage(state.snapshot, { forceDom: true });
      });
    });
  }

  function initActivityPage() {
    document.querySelectorAll("[data-feed-filter]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.feedFilter = btn.getAttribute("data-feed-filter") || "all";
        document.querySelectorAll("[data-feed-filter]").forEach(function (b) {
          b.setAttribute("aria-pressed", b === btn ? "true" : "false");
        });
        if (state.snapshot) renderActivityPage(state.snapshot, { forceDom: true });
      });
    });

    $("run-audit-btn").addEventListener("click", async function () {
      const res = await apiPost("control_trigger", { params: { video_type: "auto", audit_only: true } });
      showGlobalAlert(res.ok ? "Full system QA audit dispatched." : (res.error || "Dispatch failed."), res.ok ? "ok" : "err");
      refreshDashboard({ force: true });
    });

    $("run-morning-btn").addEventListener("click", async function () {
      const res = await apiPost("control_trigger", { params: { video_type: "auto", force_run: false } });
      showGlobalAlert(res.ok ? "Daily schedule verification check started." : (res.error || "Dispatch failed."), res.ok ? "ok" : "err");
      refreshDashboard({ force: true });
    });

    $("run-night-btn").addEventListener("click", async function () {
      const res = await apiPost("control_trigger", { params: { video_type: "auto", night_summary: true } });
      showGlobalAlert(res.ok ? "Night daily progress report triggered." : (res.error || "Dispatch failed."), res.ok ? "ok" : "err");
      refreshDashboard({ force: true });
    });
  }

  function renderWebhookInfoBox(box, info, viaGitHub) {
    if (!box || !info) return;
    const badgeCls = info.is_exec ? "pill-ok" : "pill-danger";
    const badgeTxt = info.is_exec ? "/exec Connected" : "Wrong URL";
    const syncNote = viaGitHub ? " • Verified via GitHub snapshot" : "";
    box.innerHTML =
      '<div><strong>Bot:</strong> ' + escapeHtml(info.bot_username || "@Stepsoftomorrowbot") + ' &nbsp; ' +
      '<span class="pill ' + badgeCls + '">' + badgeTxt + '</span></div>' +
      '<div class="tiny muted" style="margin-top:6px">Pending queue: <strong>' + fmtNum(info.pending_update_count) + '</strong>' +
      (info.last_error_message ? " • Last error (" + escapeHtml(info.last_error_date_ist) + "): " + escapeHtml(info.last_error_message) : " • No webhook errors recorded") +
      escapeHtml(syncNote) + '</div>';
  }

  async function fetchWebhookHealth(repair, dropPending) {
    const box = $("webhook-status-box");
    const cachedWh = state.snapshot && state.snapshot.webhook_info;
    if (!repair && state.snapshot && (state.snapshot.quota_warning || state.snapshot.quota_urlfetch_exceeded) && cachedWh && cachedWh.ok && box) {
      renderWebhookInfoBox(box, cachedWh, true);
      return;
    }
    if (box) box.textContent = repair ? "Syncing Telegram webhook to /exec..." : "Checking Telegram Bot API...";
    const res = await apiPost("webhook_health", { repair: Boolean(repair), drop_pending: Boolean(dropPending) }, 8000);
    if (!box) return;
    if (!res || !res.info || !res.info.ok) {
      if (!repair && cachedWh && cachedWh.ok) {
        renderWebhookInfoBox(box, cachedWh, true);
        return;
      }
      box.textContent = (res && res.error) || (res && res.info && res.info.error) || "Could not check Telegram webhook.";
      return;
    }
    renderWebhookInfoBox(box, res.info, false);
    if (repair) showGlobalAlert(res.ok ? "Telegram webhook synchronized successfully." : "Webhook sync returned an error.", res.ok ? "ok" : "err");
  }

  function initSettingsPage() {
    $("pref-theme-dark").addEventListener("click", function () { setTheme("dark", true); });
    $("pref-theme-light").addEventListener("click", function () { setTheme("light", true); });

    $("save-prefs-btn").addEventListener("click", async function () {
      const btn = $("save-prefs-btn");
      btn.disabled = true;
      const prefs = {
        theme: getCurrentTheme(),
        density: $("pref-density").value,
        default_video_type: $("pref-default-format").value,
        default_publish_mode: $("pref-default-mode").value,
        default_notify_lang: $("pref-notify-lang").value,
        refresh_interval_sec: Number($("pref-refresh-sec").value)
      };
      applyDensity(prefs.density);
      const res = await apiPost("save_portal_prefs", { prefs: prefs });
      btn.disabled = false;
      showGlobalAlert(res && res.ok ? "Workspace preferences saved to your account." : ((res && res.error) || "Save failed."), res && res.ok ? "ok" : "err");
      scheduleRefresh();
    });

    $("check-webhook-btn").addEventListener("click", function () { fetchWebhookHealth(false, false); });
    $("repair-webhook-btn").addEventListener("click", function () { fetchWebhookHealth(true, false); });
    $("flush-webhook-btn").addEventListener("click", function () { fetchWebhookHealth(true, true); });

    $("open-api-keys-modal-btn").addEventListener("click", function () {
      openModal({
        title: "Update Apps Script Credentials",
        html:
          '<form id="keys-sync-form" class="stack-form">' +
            '<p class="tiny muted" style="margin:0">Leave any field blank to keep the existing credential unchanged.</p>' +
            '<div class="field-group"><label for="sk-gemini">GEMINI_API_KEY</label><input id="sk-gemini" type="password" placeholder="AQ... or AIza..." /></div>' +
            '<div class="field-group"><label for="sk-gemini-backup">GEMINI_API_KEY_BACKUP (Auto-Switch Failover)</label><input id="sk-gemini-backup" type="password" placeholder="AQ... or AIza..." /></div>' +
            '<div class="field-group"><label for="sk-llama">LLAMA_API_KEY (Meta Llama 4 3rd Failover)</label><input id="sk-llama" type="password" placeholder="LLM|... or gsk_... or sk-or-..." /></div>' +
            '<div class="field-group"><label for="sk-tg">TELEGRAM_BOT_TOKEN</label><input id="sk-tg" type="password" placeholder="12345:AAF..." /></div>' +
            '<div class="field-group"><label for="sk-gh">GH_PAT (Actions Read &amp; Write)</label><input id="sk-gh" type="password" placeholder="github_pat_..." /></div>' +
            '<div id="sk-alert" class="alert-box hidden" hidden role="alert"></div>' +
            '<div class="row-wrap" style="justify-content:flex-end">' +
              '<button type="button" id="sk-cancel-btn" class="btn btn-secondary">Cancel</button>' +
              '<button type="submit" id="sk-save-btn" class="btn btn-primary" data-autofocus>Sync Credentials</button>' +
            '</div>' +
          '</form>',
        onMount: function () {
          $("sk-cancel-btn").addEventListener("click", closeModal);
          $("keys-sync-form").addEventListener("submit", async function (e) {
            e.preventDefault();
            const secrets = {};
            if ($("sk-gemini").value.trim()) secrets.GEMINI_API_KEY = $("sk-gemini").value.trim();
            if ($("sk-gemini-backup") && $("sk-gemini-backup").value.trim()) secrets.GEMINI_API_KEY_BACKUP = $("sk-gemini-backup").value.trim();
            if ($("sk-llama") && $("sk-llama").value.trim()) secrets.LLAMA_API_KEY = $("sk-llama").value.trim();
            if ($("sk-tg").value.trim()) secrets.TELEGRAM_BOT_TOKEN = $("sk-tg").value.trim();
            if ($("sk-gh").value.trim()) secrets.GH_PAT = $("sk-gh").value.trim();
            const res = await apiPost("setup_sync_config", { secrets: secrets });
            if (res && res.ok) {
              closeModal();
              showGlobalAlert("Updated credentials cleanly.", "ok");
              refreshDashboard({ force: true });
            } else {
              const a = $("sk-alert");
              a.className = "alert-box err";
              a.textContent = (res && res.error) || "Update failed.";
              setVisible(a, true);
            }
          });
        }
      });
    });

    $("open-password-modal-btn").addEventListener("click", function () {
      openModal({
        title: "Change Studio Password",
        html:
          '<div class="stack-form">' +
            '<p class="small" style="margin:0">Send a 6-digit verification code to <strong>' + escapeHtml(state.email) + '</strong> to set a new password.</p>' +
            '<button type="button" id="pw-send-code-btn" class="btn btn-secondary" data-autofocus>Send Reset Code to Email</button>' +
            '<form id="pw-reset-modal-form" class="stack-form hidden" hidden>' +
              '<div class="field-group"><label for="pwm-otp">6-Digit Code</label><input id="pwm-otp" type="text" inputmode="numeric" maxlength="6" required /></div>' +
              '<div class="field-group"><label for="pwm-pass">New Password (min 8 chars)</label><input id="pwm-pass" type="password" minlength="8" required /></div>' +
              '<button type="submit" id="pwm-save-btn" class="btn btn-primary">Update Password</button>' +
            '</form>' +
            '<div id="pwm-alert" class="alert-box hidden" hidden role="alert"></div>' +
          '</div>',
        onMount: function () {
          $("pw-send-code-btn").addEventListener("click", async function () {
            const btn = $("pw-send-code-btn");
            btn.disabled = true;
            const res = await apiPost("auth_forgot_password", { email: state.email });
            btn.disabled = false;
            const a = $("pwm-alert");
            if (res && res.ok) {
              setVisible($("pw-reset-modal-form"), true);
              a.className = "alert-box ok";
              a.textContent = "Reset code emailed to " + state.email;
            } else {
              a.className = "alert-box err";
              a.textContent = (res && res.error) || "Could not send code.";
            }
            setVisible(a, true);
          });
          $("pw-reset-modal-form").addEventListener("submit", async function (e) {
            e.preventDefault();
            const res = await apiPost("auth_reset_password", {
              email: state.email,
              otp: $("pwm-otp").value.trim(),
              new_password: $("pwm-pass").value
            });
            if (res && res.ok) {
              closeModal();
              showGlobalAlert("Studio password updated.", "ok");
            } else {
              const a = $("pwm-alert");
              a.className = "alert-box err";
              a.textContent = (res && res.error) || "Password reset failed.";
              setVisible(a, true);
            }
          });
        }
      });
    });

    $("settings-logout-btn").addEventListener("click", handleLogout);

    if ($("save-backup-gemini-btn")) {
      $("save-backup-gemini-btn").addEventListener("click", async function () {
        const val = ($("backup-gemini-key-input") && $("backup-gemini-key-input").value.trim()) || "";
        if (!val) {
          showGlobalAlert("Enter your Gemini API key before saving.", "err");
          return;
        }
        try { localStorage.setItem(KEYS.backupGeminiKey, val); } catch (e) {}
        $("backup-gemini-key-input").value = "";
        const syncRes = await apiPost("save_backup_gemini_key", { backup_gemini_key: val });
        if (syncRes && syncRes.ok) {
          if (state.snapshot) state.snapshot.config_status = syncRes.config_status || state.snapshot.config_status;
          showGlobalAlert("Saved Backup Gemini API key to browser AND Cloud AI backend (Main <-> Backup auto-switch ON).", "ok");
          announce("Saved backup Gemini key to browser and cloud backend", true);
        } else {
          showGlobalAlert("Saved locally in browser (Cloud backend sync pending until quota resets).", "warn");
          announce("Saved backup Gemini key in local browser storage", true);
        }
        if (state.snapshot) renderSettingsPage(state.snapshot, { force: true });
      });
    }
    if ($("clear-backup-gemini-btn")) {
      $("clear-backup-gemini-btn").addEventListener("click", async function () {
        try { localStorage.removeItem(KEYS.backupGeminiKey); } catch (e) {}
        const syncRes = await apiPost("save_backup_gemini_key", { clear: true });
        if (syncRes && syncRes.ok && state.snapshot) {
          state.snapshot.config_status = syncRes.config_status || state.snapshot.config_status;
        }
        showGlobalAlert("Cleared Backup Gemini API key from browser and Cloud backend.", "ok");
        announce("Cleared backup direct AI key", true);
        if (state.snapshot) renderSettingsPage(state.snapshot, { force: true });
      });
    }
    if ($("save-backup-llama-btn")) {
      $("save-backup-llama-btn").addEventListener("click", async function () {
        const val = ($("backup-llama-key-input") && $("backup-llama-key-input").value.trim()) || "";
        if (!val) {
          showGlobalAlert("Enter your Meta Llama 4 / compatible API key before saving.", "err");
          return;
        }
        try { localStorage.setItem(KEYS.backupLlamaKey, val); } catch (e) {}
        $("backup-llama-key-input").value = "";
        const syncRes = await apiPost("save_backup_llama_key", { llama_api_key: val });
        if (syncRes && syncRes.ok) {
          if (state.snapshot) state.snapshot.config_status = syncRes.config_status || state.snapshot.config_status;
          showGlobalAlert("Saved Meta Llama 4 API key to browser AND Cloud backend (3-way failover ON).", "ok");
          announce("Saved Meta Llama 4 API key to browser and cloud backend", true);
        } else {
          showGlobalAlert("Saved Llama 4 key locally in browser (Cloud sync pending until quota resets).", "warn");
          announce("Saved Meta Llama 4 key in local browser storage", true);
        }
        if (state.snapshot) renderSettingsPage(state.snapshot, { force: true });
      });
    }
    if ($("clear-backup-llama-btn")) {
      $("clear-backup-llama-btn").addEventListener("click", async function () {
        try { localStorage.removeItem(KEYS.backupLlamaKey); } catch (e) {}
        const syncRes = await apiPost("save_backup_llama_key", { clear: true });
        if (syncRes && syncRes.ok && state.snapshot) {
          state.snapshot.config_status = syncRes.config_status || state.snapshot.config_status;
        }
        showGlobalAlert("Cleared Meta Llama 4 API key from browser and Cloud backend.", "ok");
        announce("Cleared Meta Llama 4 key", true);
        if (state.snapshot) renderSettingsPage(state.snapshot, { force: true });
      });
    }
    if ($("save-backup-gh-pat-btn")) {
      $("save-backup-gh-pat-btn").addEventListener("click", function () {
        const val = ($("backup-gh-pat-input") && $("backup-gh-pat-input").value.trim()) || "";
        if (!val) {
          showGlobalAlert("Enter your GitHub PAT before saving.", "err");
          return;
        }
        try { localStorage.setItem(KEYS.backupGhPat, val); } catch (e) {}
        $("backup-gh-pat-input").value = "";
        showGlobalAlert("Saved direct GitHub Dispatch token in this browser.", "ok");
        announce("Saved direct GitHub dispatch token locally", true);
        if (state.snapshot) renderSettingsPage(state.snapshot, { force: true });
      });
    }
    if ($("clear-backup-gh-pat-btn")) {
      $("clear-backup-gh-pat-btn").addEventListener("click", function () {
        try { localStorage.removeItem(KEYS.backupGhPat); } catch (e) {}
        showGlobalAlert("Cleared direct GitHub Dispatch token from browser.", "ok");
        announce("Cleared direct GitHub dispatch token", true);
        if (state.snapshot) renderSettingsPage(state.snapshot, { force: true });
      });
    }
    const cachedWhInit = state.snapshot && state.snapshot.webhook_info;
    if (state.snapshot && state.snapshot.quota_warning && cachedWhInit && cachedWhInit.ok && $("webhook-status-box")) {
      renderWebhookInfoBox($("webhook-status-box"), cachedWhInit, true);
    } else {
      fetchWebhookHealth(false, false);
    }
  }

  /* ===========================
     Auth Flow & Bootstrap
     =========================== */

  function setAuthTab(tab) {
    ["login", "signup", "reset"].forEach(function (t) {
      const btn = $("auth-tab-" + t);
      if (btn) {
        btn.classList.toggle("active", t === tab);
        btn.setAttribute("aria-pressed", t === tab ? "true" : "false");
      }
      setVisible($(t + "-form"), t === tab);
    });
    setVisible($("verify-form"), false);
    setVisible($("auth-alert"), false);
    const labelMap = {
      login: "Sign In mode selected. Enter your email address and password.",
      signup: "Sign Up mode selected. Enter your channel owner email and create a password.",
      reset: "Password Reset mode selected. Enter your registered email to receive a reset code."
    };
    const msg = labelMap[tab] || "Authentication mode changed.";
    if ($("auth-live-status")) $("auth-live-status").textContent = msg;
    announce(msg, true);
  }

  function clearAuthInvalid(formEl) {
    if (!formEl) return;
    formEl.querySelectorAll("[aria-invalid]").forEach(function (el) {
      el.removeAttribute("aria-invalid");
    });
  }

  function flagAuthInvalid(inputEl, msg) {
    if (inputEl) {
      inputEl.setAttribute("aria-invalid", "true");
      inputEl.focus();
    }
    showAuthAlert(msg, "err");
  }

  function showAuthAlert(msg, kind) {
    const a = $("auth-alert");
    if (!a) return;
    a.className = "alert-box " + (kind === "ok" ? "ok" : "err");
    a.textContent = msg;
    setVisible(a, true);
    if ($("auth-live-status")) $("auth-live-status").textContent = msg;
    announce(msg, true);
  }

  function initAuthForms() {
    if (!$("auth-view")) return;
    document.querySelectorAll("[data-auth-tab]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        setAuthTab(btn.getAttribute("data-auth-tab"));
      });
    });

    document.querySelectorAll("[data-toggle-pw]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const inp = $(btn.getAttribute("data-toggle-pw"));
        if (!inp) return;
        const show = inp.type === "password";
        inp.type = show ? "text" : "password";
        btn.setAttribute("aria-pressed", show ? "true" : "false");
        btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
        btn.innerHTML = show ? ICONS.eyeOff : ICONS.eye;
        announce(show ? "Password text visible" : "Password text hidden", false);
      });
    });

    $("login-form").addEventListener("submit", async function (e) {
      e.preventDefault();
      clearAuthInvalid($("login-form"));
      const em = $("login-email").value.trim();
      const pw = $("login-password").value;
      if (!em || em.indexOf("@") === -1) {
        flagAuthInvalid($("login-email"), "Please enter a valid email address.");
        return;
      }
      if (!pw) {
        flagAuthInvalid($("login-password"), "Please enter your password.");
        return;
      }
      const btn = $("login-submit-btn");
      btn.disabled = true;
      btn.setAttribute("aria-busy", "true");
      if ($("auth-live-status")) $("auth-live-status").textContent = "Signing in to Steps of Tomorrow studio...";
      announce("Signing in, please wait", false);
      const res = await apiPost("auth_login", { email: em, password: pw });
      btn.disabled = false;
      btn.removeAttribute("aria-busy");
      if (res && res.ok && res.token) {
        state.token = res.token;
        state.email = res.email || em;
        try {
          localStorage.setItem(KEYS.session, state.token);
          localStorage.setItem(KEYS.email, state.email);
        } catch (err) {}
        announce("Signed in successfully. Opening Control Panel.", true);
        enterPortal(true);
      } else if (res && res.needs_verification) {
        state.pendingEmail = res.email || em;
        $("verify-email-label").textContent = state.pendingEmail;
        setVisible($("login-form"), false);
        setVisible($("verify-form"), true);
        showAuthAlert("Please enter the 6-digit verification code sent to your email.", "ok");
        window.setTimeout(function () { if ($("verify-otp")) $("verify-otp").focus(); }, 60);
      } else {
        showAuthAlert((res && res.error) || "Sign in failed.", "err");
      }
    });

    $("signup-form").addEventListener("submit", async function (e) {
      e.preventDefault();
      clearAuthInvalid($("signup-form"));
      const email = $("signup-email").value.trim();
      const pw = $("signup-password").value;
      if (!email || email.indexOf("@") === -1) {
        flagAuthInvalid($("signup-email"), "Please enter a valid owner email address.");
        return;
      }
      if (pw.length < 8) {
        flagAuthInvalid($("signup-password"), "Password must be at least 8 characters long.");
        return;
      }
      if (pw !== $("signup-confirm").value) {
        flagAuthInvalid($("signup-confirm"), "Passwords do not match.");
        return;
      }
      const btn = $("signup-submit-btn");
      btn.disabled = true;
      btn.setAttribute("aria-busy", "true");
      if ($("auth-live-status")) $("auth-live-status").textContent = "Creating account and sending OTP email...";
      announce("Sending 6-digit verification code to " + email, false);
      const res = await apiPost("auth_signup", { email: email, password: pw });
      btn.disabled = false;
      btn.removeAttribute("aria-busy");
      if (res && res.ok) {
        state.pendingEmail = email;
        $("verify-email-label").textContent = email;
        setVisible($("signup-form"), false);
        setVisible($("verify-form"), true);
        showAuthAlert("Verification code sent to " + email + ". Enter the 6-digit OTP.", "ok");
        window.setTimeout(function () { if ($("verify-otp")) $("verify-otp").focus(); }, 60);
      } else {
        showAuthAlert((res && res.error) || "Sign up failed.", "err");
      }
    });

    $("verify-form").addEventListener("submit", async function (e) {
      e.preventDefault();
      clearAuthInvalid($("verify-form"));
      const otpVal = $("verify-otp").value.trim();
      if (!/^\d{6}$/.test(otpVal)) {
        flagAuthInvalid($("verify-otp"), "Please enter the 6-digit numeric OTP code.");
        return;
      }
      const btn = $("verify-submit-btn");
      if (btn) { btn.disabled = true; btn.setAttribute("aria-busy", "true"); }
      announce("Verifying 6-digit OTP code", false);
      const res = await apiPost("auth_verify_email", {
        email: state.pendingEmail || $("signup-email").value.trim(),
        otp: otpVal
      });
      if (btn) { btn.disabled = false; btn.removeAttribute("aria-busy"); }
      if (res && res.ok && res.token) {
        state.token = res.token;
        state.email = res.email || state.pendingEmail;
        try {
          localStorage.setItem(KEYS.session, state.token);
          localStorage.setItem(KEYS.email, state.email);
        } catch (err) {}
        announce("Account verified and signed in.", true);
        enterPortal(true);
      } else {
        showAuthAlert((res && res.error) || "Verification failed.", "err");
      }
    });

    $("resend-verify-btn").addEventListener("click", async function () {
      const email = state.pendingEmail || $("login-email").value.trim() || $("signup-email").value.trim();
      announce("Resending verification code", false);
      const res = await apiPost("auth_resend_otp", { email: email, purpose: "verify" });
      showAuthAlert(res && res.ok ? "Sent a fresh 6-digit verification code." : ((res && res.error) || "Could not resend."), res && res.ok ? "ok" : "err");
    });

    $("reset-form").addEventListener("submit", async function (e) {
      e.preventDefault();
      clearAuthInvalid($("reset-form"));
      const step2Visible = !$("reset-step2").hidden;
      const email = $("reset-email").value.trim();
      if (!email || email.indexOf("@") === -1) {
        flagAuthInvalid($("reset-email"), "Please enter your registered email address.");
        return;
      }
      const btn = $("reset-submit-btn");
      if (!step2Visible) {
        if (btn) { btn.disabled = true; btn.setAttribute("aria-busy", "true"); }
        announce("Sending password reset code", false);
        const r = await apiPost("auth_forgot_password", { email: email });
        if (btn) { btn.disabled = false; btn.removeAttribute("aria-busy"); }
        if (r && r.ok) {
          setVisible($("reset-step2"), true);
          $("reset-submit-btn").textContent = "Confirm Password Reset";
          showAuthAlert("Reset code sent to " + email + ". Enter OTP and new password.", "ok");
          window.setTimeout(function () { if ($("reset-otp")) $("reset-otp").focus(); }, 60);
        } else {
          showAuthAlert((r && r.error) || "Could not send reset code.", "err");
        }
      } else {
        const otpR = $("reset-otp").value.trim();
        const npw = $("reset-new-password").value;
        if (!/^\d{6}$/.test(otpR)) {
          flagAuthInvalid($("reset-otp"), "Enter the 6-digit reset OTP code.");
          return;
        }
        if (npw.length < 8) {
          flagAuthInvalid($("reset-new-password"), "New password must be at least 8 characters.");
          return;
        }
        if (btn) { btn.disabled = true; btn.setAttribute("aria-busy", "true"); }
        announce("Updating password", false);
        const r2 = await apiPost("auth_reset_password", {
          email: email,
          otp: otpR,
          new_password: npw
        });
        if (btn) { btn.disabled = false; btn.removeAttribute("aria-busy"); }
        if (r2 && r2.ok) {
          setAuthTab("login");
          showAuthAlert("Password updated. Please sign in with your new password.", "ok");
          window.setTimeout(function () { if ($("login-email")) $("login-email").focus(); }, 60);
        } else {
          showAuthAlert((r2 && r2.error) || "Password reset failed.", "err");
        }
      }
    });
  }

  async function handleLogout() {
    const tok = state.token;
    state.token = "";
    try {
      localStorage.removeItem(KEYS.session);
      localStorage.removeItem(KEYS.snapshot);
    } catch (e) {}
    if (state.refreshTimer) clearTimeout(state.refreshTimer);
    if (tok) apiPost("auth_logout", { token: tok }).catch(function () {});
    window.location.href = "./index.html";
  }

  function getLocalDeletedTestSet() {
    try {
      const arr = JSON.parse(localStorage.getItem(KEYS.deletedTestKeys) || "[]") || [];
      const set = new Set();
      if (Array.isArray(arr)) arr.forEach(function (k) { if (k) set.add(String(k)); });
      return set;
    } catch (e) {
      return new Set();
    }
  }

  function markLocalTestDeleted(keys) {
    try {
      const arr = JSON.parse(localStorage.getItem(KEYS.deletedTestKeys) || "[]") || [];
      const clean = Array.isArray(arr) ? arr : [];
      keys.forEach(function (k) {
        if (k && clean.indexOf(String(k)) === -1) clean.unshift(String(k));
      });
      localStorage.setItem(KEYS.deletedTestKeys, JSON.stringify(clean.slice(0, 120)));
    } catch (e) {}
  }

  function purgeTestFromLocalSnapshot(keys, slugs, purgeAllTests) {
    const cleanKeys = (keys || []).filter(Boolean).map(String);
    const slugSet = new Set((slugs || []).filter(Boolean).map(String));
    const extras = [];
    cleanKeys.forEach(function (k) { extras.push(k); });
    slugSet.forEach(function (sl) { extras.push("slug:" + sl); });
    markLocalTestDeleted(extras);

    const keySet = new Set(cleanKeys);
    if (state.snapshot && Array.isArray(state.snapshot.notifications)) {
      state.snapshot.notifications = state.snapshot.notifications.filter(function (it) {
        if (!it) return false;
        const ev = String(it.event || "");
        if (ev === "episode_scheduled" || ev === "episode_published" || ev === "night_summary" || ev.indexOf("morning_") === 0) return true;
        const md = it.metadata || {};
        if (purgeAllTests && (ev === "test_video_ready" || ev === "episode_dry_run" || md.dry_run)) return false;
        if (it.id && keySet.has(String(it.id))) return false;
        const fid = getItemFileId(it);
        const purl = getItemPreviewUrl(it);
        if ((fid && keySet.has(fid)) || (purl && keySet.has(purl))) return false;
        const sl = String(md.slug || "");
        if (sl && slugSet.has(sl) && (ev === "test_video_ready" || ev === "episode_dry_run" || (ev === "episode_started" && md.dry_run))) return false;
        return true;
      });
      try { localStorage.setItem(KEYS.snapshot, JSON.stringify(state.snapshot)); } catch (e) {}
      renderActivePage(state.snapshot, { force: true, forceDom: true });
    }
  }

  async function syncPublicGitHubTelemetry(baseSnap) {
    const snap = baseSnap ? Object.assign({}, baseSnap) : { ok: true };
    const bust = Math.floor(Date.now() / 15000);
    const delSet = getLocalDeletedTestSet();
    let updatedAny = false;

    try {
      const rFeed = await fetch("https://raw.githubusercontent.com/" + GITHUB_REPO + "/main/automation/notification_feed.json?t=" + bust);
      if (rFeed.ok) {
        const rawList = await rFeed.json();
        if (Array.isArray(rawList)) {
          const prevNotifs = Array.isArray(snap.notifications) ? snap.notifications : [];
          const webLocalOnly = prevNotifs.filter(function (x) { return x && x.source === "web_portal"; });
          const merged = rawList.concat(webLocalOnly).filter(function (it) {
            if (!it) return false;
            if (it.id && delSet.has(String(it.id))) return false;
            const fid = getItemFileId(it);
            const purl = getItemPreviewUrl(it);
            if (fid && delSet.has(fid)) return false;
            if (purl && delSet.has(purl)) return false;
            return true;
          }).map(function (it) {
            const md = it.metadata || {};
            const copy = Object.assign({}, it);
            if (!copy.tg_file_id && md.tg_file_id) copy.tg_file_id = String(md.tg_file_id);
            if (!copy.preview_video_url && md.preview_video_url) copy.preview_video_url = String(md.preview_video_url);
            if (!copy.preview_thumb_url && md.preview_thumb_url) copy.preview_thumb_url = String(md.preview_thumb_url);
            if (!copy.gh_video_asset_id && md.gh_video_asset_id) copy.gh_video_asset_id = String(md.gh_video_asset_id);
            if (!copy.gh_thumb_asset_id && md.gh_thumb_asset_id) copy.gh_thumb_asset_id = String(md.gh_thumb_asset_id);
            if (!copy.tg_thumb_file_id && md.tg_thumb_file_id) copy.tg_thumb_file_id = String(md.tg_thumb_file_id);
            if (!copy.thumb_data_url && md.thumb_data_url) copy.thumb_data_url = String(md.thumb_data_url);
            if (!copy.tg_message_id && md.tg_message_id) copy.tg_message_id = String(md.tg_message_id);
            if (!copy.created_at_ist && copy.timestamp_ist) copy.created_at_ist = copy.timestamp_ist;
            return copy;
          });
          merged.sort(function (a, b) {
            const ta = String((a && (a.timestamp_ist || a.created_at_ist)) || "");
            const tb = String((b && (b.timestamp_ist || b.created_at_ist)) || "");
            return ta > tb ? -1 : ta < tb ? 1 : 0;
          });
          snap.notifications = merged.slice(0, 40);
          updatedAny = true;
        }
      }
    } catch (e) {}

    try {
      const rSnap = await fetch("https://raw.githubusercontent.com/" + GITHUB_REPO + "/main/automation/studio_snapshot.json?t=" + bust);
      if (rSnap.ok) {
        const ghSnap = await rSnap.json();
        if (ghSnap && ghSnap.ok) {
          const needCoreHydrate = Boolean(
            !snap.ok ||
            snap.quota_warning ||
            snap.quota_urlfetch_exceeded ||
            snap.cached_fallback ||
            !(snap.channel && snap.channel.title) ||
            !(Array.isArray(snap.videos) && snap.videos.length)
          );
          if (needCoreHydrate) {
            snap.ok = true;
            if (ghSnap.channel && ghSnap.channel.title) snap.channel = ghSnap.channel;
            if (ghSnap.schedule_decision) snap.schedule_decision = ghSnap.schedule_decision;
            if (ghSnap.analytics && (!snap.analytics || !snap.analytics.available || snap.quota_warning || snap.quota_urlfetch_exceeded)) {
              snap.analytics = ghSnap.analytics;
            }
            if (Array.isArray(ghSnap.videos) && ghSnap.videos.length) snap.videos = ghSnap.videos;
            if (ghSnap.synced_at_ist && (!snap.synced_at_ist || snap.quota_warning || snap.quota_urlfetch_exceeded)) {
              snap.synced_at_ist = ghSnap.synced_at_ist + " (GitHub Sync)";
            }
          }
          if (ghSnap.analytics_breakdowns) snap.analytics_breakdowns = ghSnap.analytics_breakdowns;
          if (ghSnap.webhook_info && (!snap.webhook_info || !snap.webhook_info.ok || snap.quota_warning || snap.quota_urlfetch_exceeded)) {
            snap.webhook_info = ghSnap.webhook_info;
          }
          if (ghSnap.config_status || snap.config_status) {
            snap.config_status = Object.assign({}, ghSnap.config_status || {}, snap.config_status || {});
          }
          updatedAny = true;
        }
      }
    } catch (e) {}

    try {
      const rRuns = await fetch("https://api.github.com/repos/" + GITHUB_REPO + "/actions/runs?per_page=15", {
        headers: { Accept: "application/vnd.github+json" }
      });
      if (rRuns.ok) {
        const jRuns = await rRuns.json();
        if (Array.isArray(jRuns.workflow_runs)) {
          const oldWf = snap.workflow || {};
          const prevRuns = Array.isArray(oldWf.workflow_runs) ? oldWf.workflow_runs : [];
          const byId = {};
          prevRuns.forEach(function (pr) { if (pr && pr.id) byId[String(pr.id)] = pr; });
          const nextRuns = jRuns.workflow_runs.map(function (r) {
            const prevR = byId[String(r.id)] || {};
            return Object.assign({}, prevR, {
              id: r.id,
              run_number: r.run_number || "",
              name: r.name || "Steps of Tomorrow Auto Producer",
              display_title: r.display_title || r.name || "Steps of Tomorrow Auto Producer",
              event: r.event || "",
              actor: (r.triggering_actor && r.triggering_actor.login) || (r.actor && r.actor.login) || "",
              head_branch: r.head_branch || "main",
              status: r.status || "",
              conclusion: r.conclusion || "",
              created_ist: r.created_at ? new Date(r.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST" : "",
              created_at_ist: prevR.created_at_ist || (r.created_at ? new Date(r.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST" : ""),
              url: r.html_url,
              html_url: r.html_url
            });
          });
          snap.workflow = Object.assign({}, oldWf, { ok: true, workflow_runs: nextRuns, recent_runs: nextRuns });
          updatedAny = true;
        }
      }
    } catch (e) {}

    return updatedAny ? snap : null;
  }

  async function refreshDashboard(options) {
    if (!state.token || state.isRefreshing) return;
    state.isRefreshing = true;
    const opts = options || {};
    const rBtn = $("refresh-btn");
    if (rBtn && opts.manual) rBtn.disabled = true;

    try {
      const snap = await apiPost("dashboard_snapshot", {
        force: Boolean(opts.force),
        bypass_cooldown: Boolean(opts.bypass_cooldown)
      });
      if (snap && snap.auth_required) {
        handleLogout();
        return;
      }
      if (snap && snap.ok) {
        const mergedDirect = await syncPublicGitHubTelemetry(snap);
        const finalSnap = mergedDirect || snap;
        state.snapshot = finalSnap;
        try {
          localStorage.setItem(KEYS.snapshot, JSON.stringify(finalSnap));
          localStorage.setItem(KEYS.snapTs, String(Date.now()));
        } catch (e) {}
        renderPageFromSnapshot(finalSnap, { background: Boolean(opts.background) });
        if (finalSnap.quota_warning && opts.manual) {
          showGlobalAlert("Apps Script UrlFetch quota is resting (~1:30 PM IST reset) — showing live GitHub feed & direct CDN previews cleanly.", "warn");
        }
      } else {
        const seedSnap = Object.assign({}, state.snapshot || {}, {
          quota_warning: true,
          quota_urlfetch_exceeded: Boolean(snap && snap.quota_urlfetch_exceeded)
        });
        if (snap && snap.email) seedSnap.email = snap.email;
        if (snap && snap.portal_prefs) seedSnap.portal_prefs = snap.portal_prefs;
        if (snap && snap.config_status) {
          seedSnap.config_status = Object.assign({}, seedSnap.config_status || {}, snap.config_status);
        }
        const fallbackMerged = await syncPublicGitHubTelemetry(seedSnap);
        if (fallbackMerged) {
          state.snapshot = fallbackMerged;
          try { localStorage.setItem(KEYS.snapshot, JSON.stringify(fallbackMerged)); } catch (e) {}
          renderPageFromSnapshot(fallbackMerged, { background: Boolean(opts.background) });
        }
        if (snap && snap.quota_urlfetch_exceeded && opts.manual) {
          showGlobalAlert(snap.error || "Apps Script daily UrlFetch quota resting — GitHub live previews and cached metrics remain active.", "warn");
        }
      }
    } catch (e) {
      const fallbackMerged = await syncPublicGitHubTelemetry(state.snapshot);
      if (fallbackMerged) {
        state.snapshot = fallbackMerged;
        renderPageFromSnapshot(fallbackMerged, { background: Boolean(opts.background) });
      } else if (opts.manual) {
        showGlobalAlert("Could not reach backend service.", "err");
      }
    } finally {
      state.isRefreshing = false;
      if (rBtn) rBtn.disabled = false;
      scheduleRefresh();
    }
  }

  function scheduleRefresh() {
    if (state.refreshTimer) clearTimeout(state.refreshTimer);
    if (document.hidden) return;
    const prefs = state.snapshot && state.snapshot.portal_prefs;
    let intervalSec = prefs && prefs.refresh_interval_sec !== undefined ? Number(prefs.refresh_interval_sec) : 90;
    const runs = getWorkflowRuns(state.snapshot);
    const hasActive = runs.some(isRunActive);
    if (hasActive && intervalSec > 0) intervalSec = 15;
    if (!intervalSec || intervalSec <= 0) return;

    state.refreshTimer = window.setTimeout(function () {
      refreshDashboard({ background: true });
    }, intervalSec * 1000);
  }

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      if (state.refreshTimer) clearTimeout(state.refreshTimer);
    } else if (state.token) {
      scheduleRefresh();
    }
  });

  function enterPortal(fromInteractiveAuth) {
    if ($("auth-view")) {
      setVisible($("auth-view"), false);
      $("auth-view").inert = false;
    }
    setVisible($("portal-view"), true);
    setMobileDrawer(false, false);

    let cacheAgeSec = 9999;
    try {
      const cachedRaw = localStorage.getItem(KEYS.snapshot);
      const cachedTs = Number(localStorage.getItem(KEYS.snapTs) || "0");
      if (cachedTs > 0) cacheAgeSec = (Date.now() - cachedTs) / 1000;
      if (cachedRaw) {
        state.snapshot = JSON.parse(cachedRaw);
        renderPageFromSnapshot(state.snapshot, {});
      }
    } catch (e) {}

    if (fromInteractiveAuth && $("workspace-heading")) {
      window.requestAnimationFrame(function () {
        $("workspace-heading").focus();
      });
    }

    if (state.page === "overview") {
      $("overview-run-check-btn").addEventListener("click", async function () {
        const res = await apiPost("control_trigger", { params: { video_type: "auto", force_run: false } });
        showGlobalAlert(res.ok ? "Auto schedule check triggered." : (res.error || "Trigger failed."), res.ok ? "ok" : "err");
        refreshDashboard({ force: true, bypass_cooldown: true, manual: true });
      });
      $("overview-night-summary-btn").addEventListener("click", async function () {
        const res = await apiPost("control_trigger", { params: { video_type: "auto", night_summary: true } });
        showGlobalAlert(res.ok ? "Night daily summary dispatched to Telegram." : (res.error || "Trigger failed."), res.ok ? "ok" : "err");
        refreshDashboard({ force: true, bypass_cooldown: true, manual: true });
      });
    } else if (state.page === "assistant") {
      initAssistantPage();
    } else if (state.page === "create") {
      initCreatePage();
    } else if (state.page === "videos") {
      initVideosPage();
    } else if (state.page === "analytics") {
      initAnalyticsPage();
      loadAnalyticsBreakdown(28);
    } else if (state.page === "activity") {
      initActivityPage();
    } else if (state.page === "settings") {
      initSettingsPage();
    }

    if (cacheAgeSec > 75 || !state.snapshot) {
      refreshDashboard({ force: false, background: Boolean(state.snapshot) });
    } else {
      syncPublicGitHubTelemetry(state.snapshot).then(function (merged) {
        if (merged) {
          state.snapshot = merged;
          try { localStorage.setItem(KEYS.snapshot, JSON.stringify(merged)); } catch (e) {}
          renderPageFromSnapshot(merged, { background: true });
        }
      });
      scheduleRefresh();
    }
  }

  function initCommonChrome() {
    syncThemeUI();
    document.querySelectorAll("[data-theme-toggle]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        setTheme(getCurrentTheme() === "light" ? "dark" : "light", true);
      });
    });

    if ($("refresh-btn")) {
      $("refresh-btn").addEventListener("click", function () {
        refreshDashboard({ force: true, bypass_cooldown: true, manual: true });
        announce("Refreshing dashboard data");
      });
    }
    if ($("logout-btn")) $("logout-btn").addEventListener("click", handleLogout);

    if ($("mobile-menu-btn")) {
      $("mobile-menu-btn").addEventListener("click", function () {
        const sidebar = $("studio-sidebar");
        setMobileDrawer(!(sidebar && sidebar.classList.contains("open")), true);
      });
    }
    if ($("sidebar-close-btn")) {
      $("sidebar-close-btn").addEventListener("click", function () {
        setMobileDrawer(false, true);
      });
    }
    if ($("sidebar-backdrop")) {
      $("sidebar-backdrop").addEventListener("click", function () {
        setMobileDrawer(false, true);
      });
    }

    if ($("modal-close-btn")) $("modal-close-btn").addEventListener("click", closeModal);
    if ($("modal-backdrop")) $("modal-backdrop").addEventListener("click", closeModal);

    document.addEventListener("keydown", function (e) {
      const mRoot = $("modal-root");
      if (mRoot && !mRoot.hidden) {
        if (e.key === "Escape") {
          e.preventDefault();
          closeModal();
          return;
        }
        if (e.key === "Tab") {
          const dialog = $("modal-dialog");
          const f = getFocusableIn(dialog);
          if (f.length) {
            const first = f[0];
            const last = f[f.length - 1];
            if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
              e.preventDefault();
              last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault();
              first.focus();
            }
          }
        }
        return;
      }

      const sidebar = $("studio-sidebar");
      if (e.key === "Escape" && sidebar && sidebar.classList.contains("open")) {
        e.preventDefault();
        setMobileDrawer(false, true);
      }
    });

    if (typeof mobileMq.addEventListener === "function") {
      mobileMq.addEventListener("change", function () { setMobileDrawer(false, false); });
    }
  }

  function boot() {
    initCommonChrome();
    initAuthForms();

    try {
      state.token = localStorage.getItem(KEYS.session) || "";
      state.email = localStorage.getItem(KEYS.email) || "";
    } catch (e) {}

    if (state.token) {
      enterPortal();
    } else if ($("auth-view")) {
      setVisible($("auth-view"), true);
      setVisible($("portal-view"), false);
    } else {
      window.location.href = "./index.html";
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
