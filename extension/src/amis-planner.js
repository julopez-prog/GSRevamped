(function () {
  'use strict';
  const GRADESIM_ORIGIN = 'https://gradesim.uplb.tools';
  const ROOM_TBA_ORIGIN = 'https://room-tba.uplb.tools';
  const AMIS_ORIGIN = 'https://amis.uplb.edu.ph';
  const ENROLLMENT_URL = 'https://amis.uplb.edu.ph/student/enrollment';
  const APPLY_STORAGE_KEY = 'amisApplySchedule';
  const APPLY_NOTICE_KEY = 'amisApplyNotice';
  const AUTH_STORAGE_KEY = 'amisAuthState';
  const LOGIN_REQUIRED_MESSAGE = 'Log in first before using the planner';
  const WAIT_MESSAGE = 'Please wait for the program to apply your schedule. Do not close or refresh.';
  const APPLY_STALE_MS = 3 * 60 * 1000;
  const DONE_MESSAGE = 'New schedule application done.';
  const REMOVAL_PAUSED_MESSAGE = 'Existing AMIS courses removed. Course addition is paused while removal is being tested.';
  const ADD_PHASE_ENABLED = true;
  const REMOVE_STEP_DELAY = 20;
  const BOOKMARK_WINDOW = 4000;
  const FAST_POLL = 25;
  const SEARCH_RETRY_WINDOW = 2200;
  const LAST_TAB_KEY = 'amisPlannerTab';
  const BASE = 'https://api-amis.uplb.edu.ph/api';
  // Same AMIS guidance list used by the Room TBA class-refresh red grid.
  const AMIS_TIPS = [
    'Log into AMIS using Google Chrome if you are on a Mac because Safari is not supported.',
    'Log into AMIS around 5 to 7 minutes before your enlistment schedule starts to secure an active session.',
    'Bookmark the direct Google authentication link so you can jump straight into your dashboard during heavy traffic.',
    'Keep only 1 to 3 AMIS tabs open at once to avoid overwhelming your browser during enlistment.',
    'Press Ctrl + Shift + R to hard refresh the page if you get stuck in a 504 Bad Gateway login loop.',
    'Switch to another sidebar tab and return to the Enlistment Module if your Enlist buttons appear inactive.',
    'Do not close a tab that is still loading after you click Enlist All because the system is processing your request.',
    'Open a second tab to check if your courses went through while your first tab is still loading.',
    'Increase the Number of items dropdown to 20 when searching for classes so you can view more sections at once.',
    'Remember that bookmarked classes are only saved on your list and do not guarantee a slot until enlisted.',
    'Be careful when clicking the Remove button on a bookmarked course because it deletes the class immediately without a prompt.',
    'Check the slot counts of your bookmarked courses after the previous batch finishes to spot open sections.',
    'Apply for Consent of Instructor or Departmental Consent at least a week before enlistment begins.',
    'Prepare at least two backup sections for courses that require consent in case your first choice fills up.',
    'Cancel a pending Consent of Instructor application if you decide to apply for a different section of the same course.',
    'Write a polite and concise appeal that includes your degree program and standing when requesting instructor consent.',
    "Check your department's official social media page to confirm if they require departmental consent even when you have the prerequisites.",
    'Use the Academic Catalog to check course prerequisites and semester offerings while planning your subjects.',
    'Verify your allowed maximum units in the Enlistment Module so you do not accidentally overload.',
    'Click the Finalize Schedule button once your classes are complete so your enlistment is processed properly.',
    'Double check every section before typing CONFIRM because finalized classes can only be removed through official dropping.',
    'Request prerogative enrollment during the Change of Matriculation period if you end up underloaded after general registration.',
    'Visit the actual classroom before class starts to politely ask the instructor if they accept face-to-face prerogatives.',
    'Submit an official prerogative request in AMIS after getting verbal approval from your instructor.',
    'Avoid submitting multiple prerogative requests for the same class or approaching an instructor while another class is ongoing.',
    'Use helper tags like Graduating or Underload when filing a prerogative appeal in AMIS to highlight your priority.',
    'Check the UPLB Digital Transformation Program page for official announcements regarding finalization and enlistment rules.',
    'Check RoomTBA to locate your assigned lecture halls and laboratory rooms across the campus map before classes start.',
    'Use RoomTBA to plan your walking routes between buildings so you can avoid being late for back-to-back classes.',
    'Check the Enlistment Warnings box at the top of the schedule grid to verify that your subjects have no time conflicts.',
  ];
  const data = globalThis.GradeSimAmis;
  let localPending = null;
  let live = null;
  // The class cache must survive AMIS page loads: schedule generation on the
  // planner reads it, so wiping it here emptied every schedule run.
  function readAuthToken() {
    try {
      const token = localStorage.getItem('auth._token.local');
      return token && token !== 'false' ? token : null;
    } catch { return null; }
  }
  let rejectedToken = null;
  function activeAuthToken() {
    const token = readAuthToken();
    return token && token !== rejectedToken ? token : null;
  }
  // AMIS can render its login screen even when a stale localStorage token is
  // still present (for example after a server-side session timeout). Never
  // trust the token alone before starting or resuming an apply.
  function amisLoginPageVisible() {
    try {
      const path = String(globalThis.location?.pathname || '');
      if (/^\/(?:login|signin|auth)(?:\/|$)/i.test(path)) return true;
      if (hasEnrollmentSection()) return false;
      const controls = [...(document.querySelectorAll?.('button,a,[role="button"]') || [])];
      if (controls.some(control => /^LOGIN WITH UPMAIL$/i.test(buttonText(control)) && visible(control))) return true;
      const text = String(document.body?.textContent || '');
      return /WELCOME TO UPLB AMIS/i.test(text) && /LOGIN WITH UPMAIL/i.test(text);
    } catch { return false; }
  }
  function amisLoggedIn() {
    return Boolean(activeAuthToken()) && !amisLoginPageVisible();
  }
  let previousToken = readAuthToken();
  let lastReportedAuth = Boolean(previousToken);
  let authLocked = false;
  let applySessionLost = false;
  let launcherBusy = false;
  let liveSender = null;
  chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName === 'local' && changes.amisInstructors) {
      // A background/local refresh replaced the class cache; do not keep
      // posting an older in-page fallback copy.
      live = null;
      liveSender?.();
    }
  });

  async function get(path) {
    const token = activeAuthToken();
    if (!token) {
      void handleLoggedOut('api-no-token', { announce: true });
      throw new Error(LOGIN_REQUIRED_MESSAGE);
    }
    const headers = { Accept: 'application/json', Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}` };
    const session = localStorage.getItem('x-session-id');
    if (session) headers['X-Session-Id'] = session;
    const response = await fetch(`${BASE}${path}`, { headers, credentials: 'include', signal: AbortSignal.timeout(30000) });
    if (response.status === 401 || response.status === 403) {
      rejectedToken = readAuthToken();
      void handleLoggedOut('api-unauthorized', { announce: true });
      throw new Error(LOGIN_REQUIRED_MESSAGE);
    }
    if (!response.ok) throw new Error('AMIS couldn’t load the classes. Try again.');
    return response.json();
  }

  // Compatibility fallback only. The normal refresh runs in the service
  // worker so the multi-megabyte class list never blocks this page.
  async function fetchInstructorsLocally(term) {
    const started = Date.now();
    const token = activeAuthToken();
    if (!token) throw new Error(LOGIN_REQUIRED_MESSAGE);
    const names = Object.create(null);
    const classes = [];
    for (let page = 1; ; page++) {
      const params = new URLSearchParams({ page, items: 10000, status: 'Active', by_term_type: true,
        term_id: term, course_code_like: '--', section_like: '--', class_status: '--' });
      const payload = await get(`/students/classes?${params}`);
      const envelope = payload.classes;
      if (!envelope || !Array.isArray(envelope.data)) throw new Error('AMIS returned an unfamiliar class list.');
      const last = Number(envelope.last_page);
      if (!Number.isSafeInteger(last) || last < page || last > 100) throw new Error('AMIS returned an unfamiliar page count.');
      classes.push(...envelope.data.map(data.offering));
      const found = data.instructors(envelope.data, term);
      for (const [key, values] of Object.entries(found)) names[key] = [...new Set([...(names[key] || []), ...values])];
      if (page === last) break;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    if (token !== activeAuthToken()) throw new Error(LOGIN_REQUIRED_MESSAGE);
    const fetchedAt = Date.now();
    live = { term: Number(term), classes, fetchedAt };
    // Only replace the cache after every page succeeded. Removing it first
    // emptied the planner whenever a refresh failed.
    await chrome.storage.local.set({ amisInstructors: { term: String(term), fetchedAt, names, classes } });
    return { ok: true, count: classes.length, ms: Date.now() - started, source: 'local' };
  }

  function refreshLocally(term) {
    if (!Number.isSafeInteger(Number(term)) || Number(term) < 1000 || Number(term) > 9999) return Promise.resolve({ ok: false, error: 'Choose a valid term.' });
    if (localPending) return Promise.resolve({ ok: false, error: 'AMIS is still refreshing. Try again shortly.' });
    localPending = fetchInstructorsLocally(term).catch(error => ({ ok: false, error: error.message })).finally(() => { localPending = null; });
    return localPending;
  }

  function classCredentials() {
    if (!amisLoggedIn()) return null;
    const token = activeAuthToken();
    if (!token) return null;
    return { token, sessionId: localStorage.getItem('x-session-id') || '' };
  }

  async function requestClassRefresh(term, { wait = true } = {}) {
    const credentials = classCredentials();
    if (!credentials) {
      void handleLoggedOut('request-without-token', { announce: true });
      return { ok: false, error: LOGIN_REQUIRED_MESSAGE };
    }
    try {
      const result = await chrome.runtime.sendMessage({ type: 'AMIS_INSTRUCTORS_REFRESH', term, wait, ...credentials });
      if (result) return result;
    } catch { /* Extension reloaded: use the bounded local fallback. */ }
    return refreshLocally(term);
  }

  // Let the page finish its own boot before competing for AMIS bandwidth.
  function pageIdle() {
    return new Promise(resolve => {
      if (!document?.readyState) { resolve(); return; }
      const start = () => {
        if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 800 });
        else setTimeout(resolve, 250);
      };
      if (document.readyState === 'complete') start();
      else if (typeof addEventListener === 'function') addEventListener('load', start, { once: true });
      else start();
    });
  }

  async function activeTermId() {
    try {
      const payload = await get('/scheduled-features/student_enlistment?role=student');
      const term = Number(payload?.activeTerm?.term_id || payload?.nextSchedule?.term_id);
      return Number.isSafeInteger(term) ? term : null;
    } catch {
      return null;
    }
  }

  // A tiny metadata key lets the page decide whether a cache exists without
  // reading the multi-megabyte class list on every AMIS load.
  async function classCacheMeta(term) {
    try {
      const stored = await chrome.storage.local.get('amisClassMeta');
      const meta = stored?.amisClassMeta;
      // The meta key always describes the one class cache. If it is for another
      // term, this term has no cache; no need to read the full list.
      if (meta && Number(meta.fetchedAt) > 0) {
        return { ...meta, count: Number(meta.count) || 0, matches: String(meta.term) === String(term) };
      }
    } catch { /* fall through to the full cache */ }
    try {
      const stored = await chrome.storage.local.get('amisInstructors');
      const cache = stored?.amisInstructors;
      if (cache && Number(cache.fetchedAt) > 0) {
        const meta = { term: String(cache.term), fetchedAt: Number(cache.fetchedAt), count: cache.classes?.length || 0 };
        const matches = String(cache.term) === String(term);
        // Only persist the pointer for this term. A different term's cache is
        // left for the background/planner to replace, avoiding a meta/cache race.
        if (matches) {
          try { await chrome.storage.local.set({ amisClassMeta: meta }); } catch { /* optional */ }
        }
        return { ...meta, matches };
      }
    } catch { /* optional */ }
    return null;
  }

  // A full AMIS page load only fetches when this term has no cache at all.
  // Explicit Refresh and the silent post-Create refresh are the recache points.
  async function autoRefreshClassesOnLoad() {
    try {
      if (!amisLoggedIn()) return;
      await pageIdle();
      if (!amisLoggedIn()) return;
      // Do not compete with a schedule application that is using AMIS right now.
      const apply = await chrome.storage.local.get('amisApplySchedule').catch(() => null);
      if (apply?.amisApplySchedule?.active) return;
      const term = await activeTermId();
      if (!term) return;
      const meta = await classCacheMeta(term);
      if (meta?.matches) {
        try {
          console.info('[GradeSim] AMIS class cache reused', {
            term,
            trigger: 'amis-tab-load',
            count: meta.count,
            ageMs: Date.now() - Number(meta.fetchedAt || 0),
          });
        } catch { /* optional */ }
        return;
      }
      if (meta) {
        // Do not overwrite the planner's cache for another term. The planner
        // asks for its own term when it needs one.
        try {
          console.info('[GradeSim] AMIS class cache belongs to another term', {
            term,
            cachedTerm: meta.term,
            count: meta.count,
          });
        } catch { /* optional */ }
        return;
      }
      const started = Date.now();
      const result = await requestClassRefresh(term, { wait: true });
      try {
        console.info('[GradeSim] AMIS class auto-refresh', {
          term,
          trigger: 'amis-tab-load',
          ok: Boolean(result?.ok),
          reason: result?.ok ? 'updated' : (result?.error || 'background unavailable'),
          count: result?.count ?? 0,
          ms: result?.ms ?? Date.now() - started,
          source: result?.source || 'background',
        });
      } catch { /* optional */ }
    } catch { /* AMIS not logged in yet */ }
  }

  let applyRunning = false;
  let isApplyingLock = false;
  let applyState = null;
  let dialogControls = null;
  let dialogControlState = new Map();
  let applyHeartbeat = null;
  let applyNoticeTimer = null;

  // While the run is alive, tell the planner it is alive. A closed AMIS tab or
  // a crashed run stops the heartbeat, and the planner unlocks itself instead
  // of showing the red overlay forever.
  function startApplyHeartbeat() {
    if (applyHeartbeat) return;
    const beat = () => {
      try { chrome.storage.local.set({ amisApplyHeartbeat: Date.now() }); } catch { /* optional */ }
    };
    beat();
    applyHeartbeat = setInterval(beat, 5000);
  }

  function stopApplyHeartbeat() {
    if (applyHeartbeat) clearInterval(applyHeartbeat);
    applyHeartbeat = null;
    try { chrome.storage.local.remove('amisApplyHeartbeat'); } catch { /* optional */ }
  }

  const normalizeText = value => String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();

  function normalizePlannedCourses(rawCourses) {
    if (!Array.isArray(rawCourses)) return [];
    const byCourse = new Map();
    for (const item of rawCourses) {
      if (!item) continue;
      if (typeof item === 'string') {
        const code = normalizeText(item);
        if (code && !byCourse.has(code)) {
          byCourse.set(code, { courseCode: code, lectureSection: null, childSection: null, sections: [] });
        }
        continue;
      }
      if (Array.isArray(item)) {
        const code = normalizeText(item[0]);
        const sec = normalizeText(item[1]);
        const type = normalizeText(item[2] || 'LEC');
        if (!code) continue;
        let entry = byCourse.get(code);
        if (!entry) {
          entry = { courseCode: code, lectureSection: null, childSection: null, sections: [] };
          byCourse.set(code, entry);
        }
        if (sec && !entry.sections.includes(sec)) entry.sections.push(sec);
        if (sec) {
          if (type === 'LEC' || !entry.lectureSection) entry.lectureSection = sec;
          else if (!entry.childSection && sec !== entry.lectureSection) entry.childSection = sec;
        }
        continue;
      }
      if (typeof item === 'object') {
        const code = normalizeText(item.courseCode || item.course || item.code);
        if (!code) continue;
        let entry = byCourse.get(code);
        if (!entry) {
          entry = { courseCode: code, lectureSection: null, childSection: null, sections: [] };
          byCourse.set(code, entry);
        }
        if (item.lectureSection) {
          const lec = normalizeText(item.lectureSection);
          if (lec) {
            entry.lectureSection = lec;
            if (!entry.sections.includes(lec)) entry.sections.push(lec);
          }
        }
        if (item.childSection) {
          const child = normalizeText(item.childSection);
          if (child) {
            entry.childSection = child;
            if (!entry.sections.includes(child)) entry.sections.push(child);
          }
        }
        if (item.section) {
          const sec = normalizeText(item.section);
          const type = normalizeText(item.type || 'LEC');
          if (sec) {
            if (!entry.sections.includes(sec)) entry.sections.push(sec);
            if (type === 'LEC' || !entry.lectureSection) entry.lectureSection = sec;
            else if (!entry.childSection && sec !== entry.lectureSection) entry.childSection = sec;
          }
        }
        if (Array.isArray(item.sections)) {
          for (const s of item.sections) {
            const sec = normalizeText(s);
            if (!sec) continue;
            if (!entry.sections.includes(sec)) entry.sections.push(sec);
            if (!entry.lectureSection) entry.lectureSection = sec;
            else if (!entry.childSection && sec !== entry.lectureSection) entry.childSection = sec;
          }
        }
      }
    }
    return [...byCourse.values()];
  }

  function checkApplySession() {
    if (!applyRunning) return;
    if (applySessionLost || !amisLoggedIn()) {
      applySessionLost = true;
      throw new Error(LOGIN_REQUIRED_MESSAGE);
    }
  }
  const pause = ms => new Promise((resolve, reject) => setTimeout(() => {
    try {
      checkApplySession();
      resolve();
    } catch (error) {
      reject(error);
    }
  }, ms));
  const visible = el => !!el && el.isConnected !== false && (el.getClientRects?.().length ?? 1) > 0;
  const CONTROL_SELECTOR = 'button,a,[role="button"],input[type="button"],input[type="submit"]';
  const buttonText = el => {
    const text = String(el?.textContent || el?.value || '').trim();
    return normalizeText(text || el?.getAttribute?.('aria-label') || el?.getAttribute?.('title') || el?.dataset?.action);
  };
  const controlHasLabel = (el, label) => {
    const text = buttonText(el);
    return text === label || text.startsWith(`${label} `);
  };

  function setDialogControlsLocked(locked) {
    if (!dialogControls) return;
    if (locked) {
      for (const control of dialogControls) {
        if (!dialogControlState.has(control)) {
          dialogControlState.set(control, {
            disabled: Boolean(control.disabled),
            ariaDisabled: control.getAttribute?.('aria-disabled') ?? null,
          });
        }
        if ('disabled' in control) control.disabled = true;
        control.setAttribute?.('aria-disabled', 'true');
      }
      return;
    }
    for (const control of dialogControls) {
      const previous = dialogControlState.get(control);
      if (previous && 'disabled' in control) control.disabled = previous.disabled;
      if (previous?.ariaDisabled == null) control.removeAttribute?.('aria-disabled');
      else control.setAttribute?.('aria-disabled', previous.ariaDisabled);
    }
    dialogControlState.clear();
  }

  function syncLauncher() {
    if (!launcher) return;
    const loggedIn = amisLoggedIn();
    launcher.hidden = !loggedIn || authLocked;
    launcher.disabled = !loggedIn || authLocked || isApplyingLock || launcherBusy;
  }

  function showApplyOverlay(active, message = WAIT_MESSAGE) {
    const allowed = amisLoggedIn() && !authLocked;
    active = Boolean(active) && allowed;
    isApplyingLock = active;
    setDialogControlsLocked(active || authLocked || !amisLoggedIn());
    syncLauncher();

    let overlay = root.querySelector?.('[data-gradesim-apply-overlay]');
    if (active && !overlay) {
      const style = element('style');
      style.setAttribute('data-gradesim-apply-style', 'true');
      style.textContent = `.apply-overlay{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;pointer-events:all;user-select:none;background-color:rgba(123,17,19,.3);background-image:linear-gradient(to right,rgba(220,38,38,.5) 1px,transparent 1px),linear-gradient(to bottom,rgba(220,38,38,.5) 1px,transparent 1px);background-size:24px 24px;cursor:wait}.apply-overlay__message{max-width:560px;padding:20px 28px;border:2px solid #dc2626;border-radius:10px;background:#7b1113;color:#fff;font:700 16px/1.5 system-ui,sans-serif;text-align:center;box-shadow:0 10px 30px #0007}`;
      overlay = element('div');
      overlay.className = 'apply-overlay';
      overlay.setAttribute('data-gradesim-apply-overlay', 'true');
      overlay.setAttribute('role', 'alertdialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-live', 'assertive');
      overlay.tabIndex = 0;
      const label = element('div', message);
      label.className = 'apply-overlay__message';
      overlay.append(label);
      root.append(style, overlay);
      overlay.focus();
    } else if (active && overlay) {
      const label = overlay.querySelector?.('.apply-overlay__message');
      if (label) label.textContent = message;
    } else if (!active && overlay) {
      overlay.remove();
      root.querySelector?.('[data-gradesim-apply-style]')?.remove();
    }
  }

  async function setApplyState(nextState) {
    applyState = nextState;
    await chrome.storage.local.set({ [APPLY_STORAGE_KEY]: nextState });
    showApplyOverlay(Boolean(nextState?.active), nextState?.message || WAIT_MESSAGE);
  }

  let applyNoticeShownKey = '';
  let applyNoticeShownAt = 0;
  function dismissApplyNotice(notice) {
    if (!notice) return;
    if (notice.style) {
      notice.style.opacity = '0';
      notice.style.transform = 'translateY(-6px)';
    }
    setTimeout(() => notice.remove(), 350);
  }

  function showApplyNotice(message, isError = false) {
    if (!message) return;
    if (!amisLoggedIn() && message !== LOGIN_REQUIRED_MESSAGE) return;
    const now = Date.now();
    const key = `${isError ? 'error' : 'ok'}:${message}`;
    if (applyNoticeShownKey === key && now - applyNoticeShownAt < 1200) return;
    applyNoticeShownKey = key;
    applyNoticeShownAt = now;
    if (applyNoticeTimer) clearTimeout(applyNoticeTimer);
    applyNoticeTimer = null;
    root.querySelector?.('[data-gradesim-apply-notice]')?.remove();
    const notice = element('div', message);
    notice.setAttribute('role', isError ? 'alert' : 'status');
    notice.setAttribute('data-gradesim-apply-notice', 'true');
    // Top-right, click-through, and auto-fading. Red is reserved for errors
    // such as a logged-out AMIS session and the blocked-action message.
    if (notice.style) {
      notice.style.cssText = `position:fixed;top:72px;right:18px;z-index:2147483647;max-width:min(520px,calc(100vw - 36px));padding:12px 16px;border:1px solid ${isError ? '#7f1d1d' : '#86efac'};border-radius:8px;background:${isError ? '#b91c1c' : '#dcfce7'};color:${isError ? '#fff' : '#166534'};font:600 14px/1.4 system-ui,sans-serif;box-shadow:0 4px 16px #0003;pointer-events:none;opacity:0;transform:translateY(-8px);transition:opacity .35s ease,transform .35s ease`;
    }
    root.append(notice);
    const reveal = () => {
      if (!notice.style) return;
      notice.style.opacity = '1';
      notice.style.transform = 'translateY(0)';
    };
    setTimeout(reveal, 16);
    applyNoticeTimer = setTimeout(() => {
      applyNoticeTimer = null;
      dismissApplyNotice(notice);
    }, isError ? 8000 : 6000);
  }

  function writeAuthState(loggedIn, reason = 'token') {
    try {
      const result = chrome.storage.local.set({
        [AUTH_STORAGE_KEY]: { loggedIn: Boolean(loggedIn), checkedAt: Date.now(), reason },
      });
      result?.catch?.(() => {});
    } catch { /* optional */ }
  }

  function clearAmisCache() {
    try {
      const result = chrome.storage.local.remove(['amisInstructors', 'amisClassMeta', 'amisClassRefresh']);
      result?.catch?.(() => {});
    } catch { /* optional */ }
  }

  function sendEmptyCredentials() {
    try {
      const result = chrome.runtime.sendMessage?.({ type: 'AMIS_CLASS_CREDENTIALS', token: '' });
      result?.catch?.(() => {});
    } catch { /* optional */ }
  }

  function lockAuthUi() {
    authLocked = true;
    try {
      if (launcher) { launcher.hidden = true; launcher.disabled = true; }
    } catch { /* optional */ }
    setDialogControlsLocked(true);
    if (dialog?.open) {
      try { dialog.close(); } catch { /* optional */ }
    }
    resetPlannerWarm();
  }

  function unlockAuthUi() {
    authLocked = false;
    setDialogControlsLocked(false);
    syncLauncher();
  }

  function showLoginRequiredNotice() {
    showApplyNotice(LOGIN_REQUIRED_MESSAGE, true);
  }

  async function abortApplyForLogout() {
    let state = applyState;
    if (!state?.active && !applyRunning && !isApplyingLock) {
      try {
        const stored = await chrome.storage.local.get(APPLY_STORAGE_KEY);
        if (stored?.[APPLY_STORAGE_KEY]?.active) state = stored[APPLY_STORAGE_KEY];
      } catch { /* optional */ }
    }
    const active = Boolean(state?.active || applyRunning || isApplyingLock);
    applySessionLost = true;
    applyRunning = false;
    stopApplyHeartbeat();
    showApplyOverlay(false);
    if (!active) return false;
    const failed = {
      ...(state || {}),
      active: false,
      status: 'failed',
      message: LOGIN_REQUIRED_MESSAGE,
      updatedAt: Date.now(),
    };
    applyState = failed;
    try {
      await chrome.storage.local.set({
        [APPLY_STORAGE_KEY]: failed,
        [APPLY_NOTICE_KEY]: { message: LOGIN_REQUIRED_MESSAGE, error: true, at: Date.now() },
      });
    } catch { /* optional */ }
    showLoginRequiredNotice();
    return true;
  }

  async function handleLoggedOut(reason = 'logged-out', { announce = true } = {}) {
    const wasLoggedIn = lastReportedAuth === true || Boolean(previousToken && previousToken !== 'false');
    const staleToken = readAuthToken();
    if (staleToken) rejectedToken = staleToken;
    lastReportedAuth = false;
    writeAuthState(false, reason);
    clearAmisCache();
    sendEmptyCredentials();
    const hadApply = await abortApplyForLogout();
    lockAuthUi();
    if (announce || wasLoggedIn || hadApply) showLoginRequiredNotice();
  }

  async function handleLoggedIn({ switchedAccount = false } = {}) {
    lastReportedAuth = true;
    rejectedToken = null;
    previousToken = readAuthToken();
    applySessionLost = false;
    authLocked = false;
    writeAuthState(true, 'token');
    if (switchedAccount) {
      clearAmisCache();
      resetPlannerWarm();
      // Never reuse the previous account's class cache or instructor names.
      sendEmptyCredentials();
    }
    const existingNotice = root.querySelector?.('[data-gradesim-apply-notice]');
    if (existingNotice?.textContent === LOGIN_REQUIRED_MESSAGE) {
      if (applyNoticeTimer) clearTimeout(applyNoticeTimer);
      applyNoticeTimer = null;
      dismissApplyNotice(existingNotice);
    }
    unlockAuthUi();
    void warmPlannerDialog();
    const token = readAuthToken();
    if (token && token !== 'false') {
      // A login is a new AMIS session: refresh only if this term has no cache.
      void autoRefreshClassesOnLoad();
    }
  }

  function waitUntil(check, {
    timeout = 30000, interval = FAST_POLL, description = 'AMIS page', abort = null,
  } = {}) {
    return new Promise((resolve, reject) => {
      let observer = null;
      let pollTimer = null;
      let timeoutTimer = null;
      let settled = false;
      const cleanup = () => {
        observer?.disconnect();
        if (pollTimer) clearInterval(pollTimer);
        if (timeoutTimer) clearTimeout(timeoutTimer);
      };
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else resolve(value);
      };
      const poll = () => {
        if (applyRunning) {
          try { checkApplySession(); } catch (error) { finish(error); return; }
        }
        if (abort) {
          let reason = null;
          try { reason = abort(); } catch (error) { finish(error); return; }
          if (reason) {
            finish(new Error(typeof reason === 'string' ? reason : LOGIN_REQUIRED_MESSAGE));
            return;
          }
        }
        let result;
        try { result = check(); } catch (error) {
          if (error?.message === LOGIN_REQUIRED_MESSAGE) { finish(error); return; }
          result = null;
        }
        if (result) finish(null, result);
      };
      if (typeof globalThis.MutationObserver === 'function' && document.documentElement) {
        observer = new MutationObserver(poll);
        observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
      }
      pollTimer = setInterval(poll, interval);
      timeoutTimer = setTimeout(() => finish(new Error(`Timed out waiting for ${description}.`)), timeout);
      poll();
    });
  }

  function dispatchMouseFallback(control) {
    const view = control.ownerDocument?.defaultView || globalThis;
    const base = { bubbles: true, cancelable: true, view, button: 0 };
    try { control.focus?.(); } catch { /* Continue with the event fallback. */ }
    const pointer = (type, buttons) => {
      if (typeof globalThis.PointerEvent !== 'function') return;
      try {
        control.dispatchEvent(new PointerEvent(type, {
          ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons,
        }));
      } catch { /* Some older browsers do not support synthetic pointer events. */ }
    };
    const mouse = (type, buttons) => {
      try {
        const event = typeof globalThis.MouseEvent === 'function'
          ? new MouseEvent(type, { ...base, buttons })
          : new Event(type, { bubbles: true, cancelable: true });
        control.dispatchEvent(event);
      } catch { /* The regular click and state verification remain the primary path. */ }
    };
    pointer('pointerdown', 1);
    mouse('mousedown', 1);
    pointer('pointerup', 0);
    mouse('mouseup', 0);
    mouse('click', 0);
  }

  async function activateDomControl(control, check, {
    timeout = 30000, description = 'the AMIS page to update', fallbackDelay = 1200,
    watch = control.parentElement || document.documentElement,
  } = {}) {
    let observedMutation = false;
    let observer = null;
    if (typeof globalThis.MutationObserver === 'function' && watch) {
      observer = new MutationObserver(() => { observedMutation = true; });
      observer.observe(watch, { childList: true, subtree: true, attributes: true, characterData: true });
    }
    const clickStarted = Date.now();
    try {
      control.focus?.();
      control.click();
    } catch { /* Try the framework-friendly pointer/mouse fallback below. */ }
    const clickDuration = Date.now() - clickStarted;
    const started = Date.now();
    while (Date.now() - started < fallbackDelay) {
      let changed = false;
      try { changed = Boolean(check()); } catch { /* Keep waiting for a usable DOM state. */ }
      if (changed) {
        observer?.disconnect();
        return true;
      }
      await pause(FAST_POLL);
    }
    const mayFallback = !observedMutation && clickDuration < 120
      && control.isConnected !== false && !control.disabled
      && control.getAttribute?.('aria-busy') !== 'true'
      && !control.closest?.('[aria-busy="true"]');
    observer?.disconnect();
    if (mayFallback) dispatchMouseFallback(control);
    return waitUntil(check, { timeout, description });
  }

  function findExactText(text) {
    const matches = [...(document.querySelectorAll?.('h1,h2,h3,h4,h5,h6,div,span,p,strong,label') || [])]
      .filter(el => visible(el) && buttonText(el) === text);
    return matches.find(el => !matches.some(other => other !== el && el.contains?.(other))) || null;
  }

  function controlsIn(scope) {
    return [...(scope?.querySelectorAll?.(CONTROL_SELECTOR) || [])].filter(visible);
  }

  const looksLikeCourseEntry = el => {
    const text = normalizeText(el?.textContent);
    return /(?:^|\s)[A-Z][A-Z0-9&-]*(?:\s+[A-Z0-9&-]+)*\s+\d{1,3}(?:\.\d{1,2})?[A-Z]?(?:\s|$)/.test(text);
  };
  const isDisabledControl = control => {
    let pointerEvents = control?.style?.pointerEvents;
    try { pointerEvents ||= globalThis.getComputedStyle?.(control)?.pointerEvents; } catch { /* Detached node. */ }
    return Boolean(control?.disabled
      || control?.hasAttribute?.('disabled')
      || String(control?.getAttribute?.('aria-disabled')).toLowerCase() === 'true'
      || control?.matches?.(':disabled')
      || control?.classList?.contains('disabled')
      || control?.classList?.contains('is-disabled')
      || control?.classList?.contains('pointer-events-none')
      || pointerEvents === 'none');
  };

  function enlistmentContainer() {
    const byId = document.querySelector?.('#active-enlistment, #active-enlistments');
    if (byId) return byId;
    const heading = findExactText('ACTIVE ENLISTMENT');
    if (!heading) return null;
    let node = heading.parentElement;
    while (node && node !== document.body) {
      const searchSibling = [...(node.children || [])].find(child =>
        !child.contains?.(heading) && /\bSEARCH CLASS\b/.test(buttonText(child)));
      if (searchSibling) return [...node.children].find(child => child.contains?.(heading)) || heading.parentElement;
      const controls = controlsIn(node);
      const hasAction = controls.some(control => controlHasLabel(control, 'REMOVE') || controlHasLabel(control, 'CANCEL'));
      if (hasAction || /\bNO ACTIVE ENLISTMENT\b/.test(normalizeText(node.textContent))) return node;
      node = node.parentElement;
    }
    return heading.parentElement;
  }

  function enlistmentRows() {
    const scope = enlistmentContainer();
    if (!scope) return [];
    const observedRows = [...(scope.querySelectorAll?.('div.grid.grid-cols-5,[class*="grid-cols-5"]') || [])]
      .filter(row => row !== scope && visible(row) && (
        row.querySelector?.('select')
        || [...(row.querySelectorAll?.('button.bg-red-500') || [])].some(control => controlHasLabel(control, 'REMOVE'))
        || [...(row.querySelectorAll?.(CONTROL_SELECTOR) || [])].some(control => controlHasLabel(control, 'REMOVE'))
      ));
    if (observedRows.length) return [...new Set(observedRows)];
    const actions = controlsIn(scope).filter(control =>
      controlHasLabel(control, 'REMOVE') || controlHasLabel(control, 'CANCEL') || controlHasLabel(control, 'ENLIST'));
    const rows = [];
    for (const control of actions) {
      const explicit = control.closest?.('.active-enlistment,tr,[role="row"],.enlistment-row,.grid.grid-cols-5,[class*="grid-cols-5"]');
      if (explicit && explicit !== scope && looksLikeCourseEntry(explicit)
          && controlsIn(explicit).filter(item => controlHasLabel(item, 'REMOVE') || controlHasLabel(item, 'CANCEL')).length <= 1) {
        rows.push(explicit);
        continue;
      }
      let node = control.parentElement;
      while (node && node !== scope) {
        const text = normalizeText(node.textContent);
        if (looksLikeCourseEntry(node) && (/\b(BOOKMARKED|ENLISTED|ENROLLED|FINALIZED)\b/.test(text)
            || controlsIn(node).some(item => controlHasLabel(item, 'REMOVE')))) {
          rows.push(node);
          break;
        }
        node = node.parentElement;
      }
    }
    return [...new Set(rows)].filter(visible);
  }

  function enlistmentAction(label) {
    if (label === 'REMOVE') {
      const observed = [...(enlistmentContainer()?.querySelectorAll?.('button.bg-red-500') || [])]
        .find(control => visible(control) && controlHasLabel(control, 'REMOVE'));
      if (observed) return observed;
    }
    const controls = controlsIn(enlistmentContainer()).filter(control => controlHasLabel(control, label));
    return controls.find(control => !isDisabledControl(control)) || controls[0] || null;
  }

  function removeControls(scope = enlistmentContainer()) {
    if (!scope) return [];
    const observed = [...(scope.querySelectorAll?.('button.bg-red-500') || [])]
      .filter(control => visible(control) && controlHasLabel(control, 'REMOVE'));
    if (observed.length) return observed;
    const fallback = controlsIn(scope).filter(control => controlHasLabel(control, 'REMOVE'));
    return [...new Set(fallback)];
  }

  // Cheap "is there still a Remove/Cancel to press" counter. It skips
  // getComputedStyle and the full text scan so polling it every frame is safe;
  // the authoritative emptiness gate below still runs the full check.
  function removalWorkload() {
    const scope = enlistmentContainer();
    if (!scope) return 0;
    const red = scope.querySelectorAll?.('button.bg-red-500')?.length || 0;
    if (red) return red;
    return [...(scope.querySelectorAll?.(CONTROL_SELECTOR) || [])]
      .filter(control => controlHasLabel(control, 'REMOVE') || controlHasLabel(control, 'CANCEL')).length;
  }

  function enlistmentIsEmpty() {
    const scope = enlistmentContainer();
    if (!scope) return false;
    // Cheap rejection first: a live Remove means there is still a course.
    if (removalWorkload() > 0) return false;
    if (enlistmentRows().length > 0) return false;
    return /\bNO ACTIVE ENLISTMENT\b/.test(normalizeText(scope.textContent));
  }

  // Poll the cheap counter, then confirm with the full gate only once the rows
  // are gone. Accepts a Remove confirmation whenever AMIS shows one.
  async function waitForEnlistmentClear(timeout) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (actionConfirmationDialogs('remove').length) await acceptAmisConfirmation('remove');
      if (removalWorkload() === 0 && enlistmentIsEmpty()) return true;
      await pause(FAST_POLL);
    }
    if (actionConfirmationDialogs('remove').length) await acceptAmisConfirmation('remove');
    return enlistmentIsEmpty();
  }

  function enlistmentStateReady() {
    const scope = enlistmentContainer();
    if (!scope) return false;
    return enlistmentIsEmpty()
      || enlistmentRows().length > 0
      || controlsIn(scope).some(control => controlHasLabel(control, 'REMOVE')
        || controlHasLabel(control, 'CANCEL') || controlHasLabel(control, 'ENLIST'));
  }

  function plannedSections(course) {
    return [...new Set([course?.lectureSection, course?.childSection, ...(course?.sections || [])].filter(Boolean))];
  }

  function enlistmentRowsFor(course) {
    return enlistmentRows().filter(row => containsWholeValue(enrollmentRowText(row), course.courseCode));
  }

  function enlistmentHasCourse(course) {
    const rows = enlistmentRowsFor(course);
    if (!rows.length) return false;
    const targets = plannedSections(course);
    if (!targets.length) return true;
    return targets.some(section => rows.some(row => containsWholeSection(enrollmentRowText(row), section)));
  }

  // AMIS can render a lecture and its lab as two rows, so a course counts as
  // bookmarked when every planned section is bookmarked in some row.
  function enlistmentHasBookmarkedCourse(course) {
    const rows = enlistmentRowsFor(course)
      .filter(row => /\bBOOKMARKED\b/.test(normalizeText(enrollmentRowText(row))));
    if (!rows.length) return false;
    const targets = plannedSections(course);
    if (!targets.length) return true;
    return targets.every(section => rows.some(row => containsWholeSection(enrollmentRowText(row), section)));
  }

  // Snapshot of which planned sections are still missing from Active Enlistment.
  function enlistmentCourseState(course) {
    const rows = enlistmentRowsFor(course);
    const bookmarked = rows.filter(row => /\bBOOKMARKED\b/.test(normalizeText(enrollmentRowText(row))));
    const targets = plannedSections(course);
    const missing = targets.filter(section =>
      !bookmarked.some(row => containsWholeSection(enrollmentRowText(row), section)));
    const allPresent = targets.length > 0
      && targets.every(section => rows.some(row => containsWholeSection(enrollmentRowText(row), section)));
    return { rows, bookmarked, targets, missing, allPresent };
  }

  function enlistmentContainsOnlyCourses(courses) {
    const rows = enlistmentRows();
    return rows.every(row => (courses || []).some(course => rowMatchesCourse(row, course)
      && /\bBOOKMARKED\b/.test(normalizeText(row.textContent))));
  }

  function hasEnrollmentSection() {
    // Check the id first: the text scan walks the whole document and this is
    // called from the readiness poll.
    if (document.querySelector?.('#active-enlistment, #active-enlistments')) return true;
    return Boolean(findExactText('ACTIVE ENLISTMENT'));
  }

  function findRowButton(row, label) {
    return [...(row?.querySelectorAll?.(CONTROL_SELECTOR) || [])].find(button => controlHasLabel(button, label));
  }

  function actionConfirmationDialogs(action) {
    const dialogs = [...(document.querySelectorAll?.('dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"],.modal.show,.modal.in') || [])]
      .filter(dialog => visible(dialog) && !dialog.hasAttribute?.('data-gradesim-apply-overlay'));
    return dialogs.filter(dialog => {
      const text = buttonText(dialog);
      if (!text || text.length > 240) return false;
      if (!/\b(COURSE|CLASS|BOOKMARK|SECTION|ENLIST)\b/.test(text)) return false;
      const matchesAction = action === 'remove' ? /\b(REMOVE|DELETE|DROP)\b/.test(text) : /\b(ADD|BOOKMARK)\b/.test(text);
      return matchesAction && controlsIn(dialog).some(control => /^(REMOVE|DELETE|YES|CONFIRM|OK|ADD)\b/.test(buttonText(control)));
    });
  }

  async function acceptAmisConfirmation(action) {
    for (const dialog of actionConfirmationDialogs(action)) {
      const accepted = [...(dialog.querySelectorAll?.(CONTROL_SELECTOR) || [])]
        .find(control => {
          const label = buttonText(control);
          const isConfirm = action === 'remove'
            ? /^(REMOVE|DELETE|YES|CONFIRM|OK)\b/.test(label)
            : /^(ADD|YES|CONFIRM|OK)\b/.test(label);
          return isConfirm && !control.disabled;
        });
      if (!accepted) continue;
      accepted.click();
      await pause(20);
    }
  }

  function pressKey(control, key = 'Enter') {
    try { control.focus?.(); } catch { /* Continue with synthetic key events. */ }
    const keyCode = key === ' ' ? 32 : 13;
    for (const type of ['keydown', 'keypress', 'keyup']) {
      try {
        control.dispatchEvent(new KeyboardEvent(type, {
          key, code: key === ' ' ? 'Space' : 'Enter', bubbles: true, cancelable: true,
          keyCode, which: keyCode,
        }));
      } catch {
        control.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
      }
    }
  }

  async function waitForStep(check, timeout = 1000, interval = FAST_POLL) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      try { if (check()) return true; } catch { /* Wait for the DOM to settle. */ }
      await pause(interval);
    }
    return false;
  }

  // Poll a state change and keep accepting AMIS's confirmation dialog while it
  // is on screen, so tight timeouts still work on slower responses.
  async function waitForAction(check, action, timeout = 6000, interval = FAST_POLL) {
    const started = Date.now();
    let lastDialog = null;
    while (Date.now() - started < timeout) {
      let satisfied = false;
      try { satisfied = Boolean(check()); } catch { /* Keep polling. */ }
      if (satisfied) return true;
      const dialogs = actionConfirmationDialogs(action);
      // Accept each confirmation once; a re-render creates a new dialog node.
      if (dialogs.length && dialogs[0] !== lastDialog) {
        lastDialog = dialogs[0];
        await acceptAmisConfirmation(action);
      }
      await pause(interval);
    }
    try { return Boolean(check()); } catch { return false; }
  }

  function enableBookmarkedRemove(control, row) {
    if (!control || !row || !/\bBOOKMARKED\b/.test(normalizeText(row.textContent))) return false;
    if (control.closest?.('fieldset:disabled,[inert]')) return false;
    control.disabled = false;
    control.removeAttribute?.('disabled');
    control.removeAttribute?.('aria-disabled');
    control.classList?.remove('disabled', 'is-disabled', 'pointer-events-none', 'cursor-not-allowed');
    if (control.style) control.style.pointerEvents = 'auto';
    control.tabIndex = 0;
    return !isDisabledControl(control);
  }

  // Remove every current row in one pass. The clicks are issued together and
  // the clear-wait is cheap, so an existing schedule costs about one round trip
  // instead of one per row. Anything left behind falls back to the verified
  // sequential loop, and `enlistmentIsEmpty()` still gates the Add phase.
  async function burstRemoveCourses(state) {
    const started = Date.now();
    const pressed = new Set();
    let clicked = 0;
    for (let round = 0; round < 3; round++) {
      const targets = enlistmentRows()
        .map(row => ({ row, control: findRowButton(row, 'REMOVE') || findRowButton(row, 'CANCEL') }))
        .filter(item => item.control);
      if (!targets.length) break;
      for (const { row, control } of targets) {
        if (!control.isConnected) continue;
        // Never send a second Remove for a row that is already being removed.
        const key = enrollmentCourseIdentity(row) || row;
        if (pressed.has(key)) continue;
        if (isDisabledControl(control) && !enableBookmarkedRemove(control, row)) continue;
        pressed.add(key);
        try { control.click(); clicked++; } catch { /* The sequential loop retries this row. */ }
      }
      if (actionConfirmationDialogs('remove').length) await acceptAmisConfirmation('remove');
      if (await waitForEnlistmentClear(round ? 1200 : 2000)) {
        if (!clicked) return false;
        state.completedRemovals = (state.completedRemovals || 0) + clicked;
        await setApplyState({ ...state, status: 'removing', updatedAt: Date.now() });
        try { console.info(`[GradeSim] Removed ${clicked} row(s) in ${Date.now() - started} ms.`); } catch { /* Logging is optional. */ }
        return true;
      }
      // No Remove left to press but the panel text has not flipped yet.
      if (!enlistmentRows().some(row => findRowButton(row, 'REMOVE') || findRowButton(row, 'CANCEL'))) break;
    }
    // The table cleared while we were polling: report it instead of falling back.
    if (clicked && await waitForEnlistmentClear(600)) {
      state.completedRemovals = (state.completedRemovals || 0) + clicked;
      await setApplyState({ ...state, status: 'removing', updatedAt: Date.now() });
      try { console.info(`[GradeSim] Removed ${clicked} row(s) in ${Date.now() - started} ms.`); } catch { /* Logging is optional. */ }
      return true;
    }
    return false;
  }

  async function removeExistingCourses(state) {
    if (await burstRemoveCourses(state)) return;
    const maxRemovals = 100;
    for (let attempt = 0; attempt < maxRemovals; attempt++) {
      if (enlistmentIsEmpty()) return;
      const scope = enlistmentContainer();
      const rows = enlistmentRows();
      const removalControls = [...removeControls(scope), ...controlsIn(scope).filter(control => controlHasLabel(control, 'CANCEL'))];
      const row = rows.find(candidate => findRowButton(candidate, 'REMOVE') || findRowButton(candidate, 'CANCEL'))
        || (removalControls.length === 1 && /\bBOOKMARKED\b/.test(normalizeText(scope?.textContent)) ? scope : null);
      const remove = (row && (findRowButton(row, 'REMOVE') || findRowButton(row, 'CANCEL')))
        || enlistmentAction('REMOVE') || enlistmentAction('CANCEL');
      if (!remove) {
        if (enlistmentIsEmpty()) return;
        // Cheap wait: either the table clears or another Remove becomes usable.
        const refreshed = await waitForStep(() => enlistmentIsEmpty() || removalWorkload() > 0, 1200);
        if (enlistmentIsEmpty()) return;
        if (refreshed) continue;
        const disabled = removeControls(scope).filter(isDisabledControl).length;
        throw new Error(disabled
          ? `AMIS still has ${disabled} disabled Remove control(s); no bookmarked row could be safely identified.`
          : 'AMIS still has courses in Active Enlistment, but no Remove control was found in #active-enlistment.');
      }
      if (isDisabledControl(remove)) {
        await waitForStep(() => !isDisabledControl(remove) || remove.isConnected === false, 600);
        if (remove.isConnected === false) continue;
        if (isDisabledControl(remove) && !enableBookmarkedRemove(remove, row)) {
          throw new Error('AMIS has a disabled Remove control that is not a safely identified bookmarked course.');
        }
      }
      const beforeRows = enlistmentRows();
      const beforeControls = removeControls(scope).length
        + controlsIn(scope).filter(control => controlHasLabel(control, 'CANCEL')).length;
      const identity = row ? enrollmentCourseIdentity(row) : '';
      const removed = () => {
        const currentRows = enlistmentRows();
        const currentScope = enlistmentContainer();
        const currentControls = removeControls(currentScope).length
          + controlsIn(currentScope).filter(control => controlHasLabel(control, 'CANCEL')).length;
        return currentControls < beforeControls
          || (identity && !currentRows.some(candidate => enrollmentCourseIdentity(candidate) === identity))
          || currentRows.length < beforeRows.length;
      };
      let completed = false;
      for (let clickAttempt = 0; clickAttempt < 3 && !completed; clickAttempt++) {
        const currentRows = enlistmentRows();
        const currentRow = (identity && currentRows.find(candidate => enrollmentCourseIdentity(candidate) === identity))
          || currentRows[0]
          || row;
        const currentRemove = (currentRow && (findRowButton(currentRow, 'REMOVE') || findRowButton(currentRow, 'CANCEL')))
          || enlistmentAction('REMOVE') || enlistmentAction('CANCEL');
        if (!currentRemove) break;
        if (isDisabledControl(currentRemove)) {
          await waitForStep(() => !isDisabledControl(currentRemove) || currentRemove.isConnected === false, 400);
          if (currentRemove.isConnected === false) continue;
          if (!enableBookmarkedRemove(currentRemove, currentRow)) break;
        }
        // Click first (the sequence AMIS actually listens to); the keyboard is
        // only a fallback, so a working click never pays for the gamble.
        let moved = false;
        try {
          moved = await activateDomControl(currentRemove, () => actionConfirmationDialogs('remove').length > 0 || removed(), {
            timeout: 4000,
            description: 'AMIS to respond to Remove',
            fallbackDelay: 120,
            watch: currentRow || scope || currentRemove.parentElement,
          });
        } catch { /* Retry only after checking whether AMIS changed the course state. */ }
        if (!moved) {
          pressKey(currentRemove);
          await waitForAction(() => actionConfirmationDialogs('remove').length > 0 || removed(), 'remove', 900);
        }
        if (actionConfirmationDialogs('remove').length) await acceptAmisConfirmation('remove');
        completed = await waitForAction(removed, 'remove', 5000);
        if (!completed) await pause(50);
      }
      if (!completed) {
        throw new Error(`AMIS did not remove the course after 3 verified attempts: ${normalizeText(row?.textContent || 'Remove control').slice(0, 60)}.`);
      }
      state.completedRemovals = (state.completedRemovals || 0) + 1;
      await setApplyState({ ...state, status: 'removing', updatedAt: Date.now() });
      await pause(REMOVE_STEP_DELAY);
    }
    throw new Error('AMIS did not finish removing courses after 100 verified attempts.');
  }

  function filterPanel() {
    const containers = [...(document.querySelectorAll?.(
      '[role="dialog"][aria-modal="true"],dialog[open],[role="dialog"],.modal,.modal-dialog',
    ) || [])];
    const withApply = containers
      .filter(node => visible(node)
        && controlsIn(node).some(control => /^APPLY FILTER\b/.test(buttonText(control))))
      .sort((a, b) => (a.textContent?.length || 0) - (b.textContent?.length || 0));
    if (withApply.length) return withApply[0];
    const apply = controlsIn(document).find(control => /^APPLY FILTER\b/.test(buttonText(control)));
    if (!apply) return null;
    let node = apply.parentElement;
    let best = null;
    for (let depth = 0; node && depth < 12; depth++, node = node.parentElement) {
      const text = normalizeText(node.textContent);
      if (text.includes('COURSE CODE') || /\bSECTION\b/.test(text)) {
        best = node;
        if (text.length < 800) return node;
      }
    }
    return best;
  }

  // Resolve a caption such as "Course Code" to its real field across label,
  // aria, name, id, formcontrolname, and wrapper layouts.
  function inputForCaption(panel, caption) {
    const scopes = [panel, document].filter(Boolean);
    const captionText = normalizeText(caption);
    const captionKey = captionText.replace(/\s+/g, '');
    const fieldsIn = scope => [...(scope.querySelectorAll?.('input,textarea,select') || [])]
      .filter(field => field && visible(field)
        && !/^(hidden|button|submit|reset|checkbox|radio)$/i.test(field.type || ''));

    for (const scope of scopes) {
      const labels = [...(scope.querySelectorAll?.('label,span,div,p,strong,th,legend') || [])]
        .filter(el => visible(el) && buttonText(el).replace(/\s*\*$/, '') === captionText)
        .sort((a, b) => (a.textContent?.length || 0) - (b.textContent?.length || 0));
      for (const label of labels) {
        const id = label.getAttribute?.('for') || label.getAttribute?.('htmlFor');
        const byFor = id ? (document.getElementById?.(id) || document.querySelector?.(`[id="${String(id).replace(/"/g, '\\"')}"]`)) : null;
        if (byFor && visible(byFor)) return byFor;
        const nested = label.querySelector?.('input,textarea,select');
        if (nested && visible(nested)) return nested;
        let sibling = label.nextElementSibling;
        for (let i = 0; sibling && i < 3; i++, sibling = sibling.nextElementSibling) {
          if (sibling.matches?.('input,textarea,select') && visible(sibling)) return sibling;
          const inside = sibling.querySelector?.('input,textarea,select');
          if (inside && visible(inside)) return inside;
        }
        const wrapper = label.closest?.('div,td,li,tr');
        const nearby = fieldsIn(wrapper?.parentElement || wrapper || scope)[0];
        if (nearby) return nearby;
      }
      const byAttribute = fieldsIn(scope).find(field => {
        const haystack = normalizeText([
          field.getAttribute?.('placeholder'), field.getAttribute?.('aria-label'),
          field.getAttribute?.('name'), field.getAttribute?.('id'),
          field.getAttribute?.('formcontrolname'), field.getAttribute?.('data-placeholder'),
        ].join(' ')).replace(/\s+/g, '');
        return haystack.includes(captionKey);
      });
      if (byAttribute) return byAttribute;
    }
    return null;
  }

  function inputForCaption(panel, caption) {
    const labels = [...(panel.querySelectorAll?.('label,span,div,p,strong') || [])]
      .filter(el => visible(el) && buttonText(el) === caption);
    const label = labels.find(el => !labels.some(other => other !== el && el.contains?.(other)));
    let sibling = label?.nextElementSibling;
    let siblingInput = null;
    for (let i = 0; sibling && i < 3 && !siblingInput; i++, sibling = sibling.nextElementSibling) {
      siblingInput = sibling.matches?.('input,textarea,select') ? sibling : sibling.querySelector?.('input,textarea,select');
    }
    const fromLabel = label?.querySelector?.('input,textarea,select') || siblingInput;
    if (fromLabel && visible(fromLabel)) return fromLabel;
    return [...(panel.querySelectorAll?.('input,textarea,select') || [])].find(input => visible(input) && normalizeText([
      input.getAttribute?.('placeholder'), input.getAttribute?.('aria-label'), input.getAttribute?.('name'),
      input.getAttribute?.('formcontrolname'), input.getAttribute?.('id'),
    ].join(' ')).includes(caption)) || null;
  }

  function searchInputs() {
    const panel = filterPanel() || document;
    const fields = [...(panel.querySelectorAll?.('input,textarea,select') || [])]
      .filter(field => visible(field) && !/^(hidden|button|submit|reset|checkbox|radio)$/i.test(field.type || ''));
    const courseInput = inputForCaption(panel, 'COURSE CODE') || fields[0] || null;
    let sectionInput = inputForCaption(panel, 'SECTION');
    if (sectionInput === courseInput) sectionInput = null;
    if (!sectionInput) {
      const index = fields.indexOf(courseInput);
      sectionInput = fields[index + 1] || fields.find(field => field !== courseInput) || null;
    }
    return { courseInput, sectionInput };
  }

  async function ensureSearchPanelOpen() {
    if (filterPanel()) return;
    const candidates = controlsIn(document).filter(control =>
      /\b(FILTER|SEARCH)\b/.test(buttonText(control))
      && !/APPLY FILTER|SEARCH CLASS|CLEAR|RESET|FILTER RESULTS/.test(buttonText(control)));
    const openSearch = candidates.find(control => /FILTER\/SEARCH|OPEN FILTER/.test(buttonText(control)))
      || candidates.find(control => buttonText(control).startsWith('FILTER'))
      || candidates.find(control => buttonText(control).startsWith('SEARCH'))
      || candidates[0];
    if (!openSearch) throw new Error('Could not locate AMIS Open Filter/Search.');
    await activateDomControl(openSearch, () => Boolean(filterPanel()), {
      timeout: 10000, description: 'the AMIS course filter dialog',
    });
  }

  function setNativeValue(field, value) {
    const next = String(value ?? '');
    const setter = Object.getOwnPropertyDescriptor(globalThis.HTMLInputElement?.prototype || {}, 'value')?.set;
    try {
      if (setter) setter.call(field, next);
      else field.value = next;
    } catch { field.value = next; }
  }

  function setTextInput(input, value) {
    if (!input) return false;
    const next = String(value ?? '');
    const emit = type => {
      try {
        if (type === 'input' && globalThis.InputEvent) {
          input.dispatchEvent(new InputEvent(type, { bubbles: true, inputType: 'insertText', data: next }));
        } else {
          input.dispatchEvent(new Event(type, { bubbles: true }));
        }
      } catch { /* Older engines: the native setter above still updates the field. */ }
    };
    try { input.focus?.(); } catch { /* Detached input. */ }
    setNativeValue(input, '');
    emit('input');
    setNativeValue(input, next);
    if (String(input.value ?? '') !== next && typeof input.setRangeText === 'function') {
      try { input.setRangeText(next, 0, String(input.value ?? '').length, 'end'); } catch { /* Keep the setter value. */ }
    }
    if (String(input.value ?? '') !== next) setNativeValue(input, next);
    emit('input');
    emit('change');
    return normalizeText(input.value) === normalizeText(next);
  }

  function setSelectValue(select, value) {
    const wanted = normalizeText(value);
    const options = [...(select.options || [])];
    const option = options.find(item => normalizeText(item.textContent) === wanted
        || normalizeText(item.value) === wanted)
      || options.find(item => normalizeText(item.textContent).includes(wanted));
    if (!option) return false;
    select.value = option.value;
    try {
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    } catch { /* The value assignment still stands. */ }
    return true;
  }

  const setFieldValue = (field, value) => {
    if (!field) return false;
    return field.tagName === 'SELECT' ? setSelectValue(field, value) : setTextInput(field, value);
  };

  const fieldHolds = (field, value) => Boolean(field)
    && normalizeText(field.tagName === 'SELECT'
      ? (field.selectedOptions?.[0]?.textContent || field.value)
      : field.value) === normalizeText(value);

  // Fill both filter fields and confirm the framework kept the values.
  async function fillSearchFields(course, courseInput, sectionInput) {
    const specificSection = course.childSection || course.lectureSection;
    setFieldValue(courseInput, course.courseCode);
    await pause(20);
    if (sectionInput && specificSection) setFieldValue(sectionInput, specificSection);
    await pause(30);
    if (!fieldHolds(courseInput, course.courseCode)) {
      setFieldValue(courseInput, course.courseCode);
      await pause(30);
    }
    if (sectionInput && specificSection && !fieldHolds(sectionInput, specificSection)) {
      setFieldValue(sectionInput, specificSection);
      await pause(30);
    }
    return fieldHolds(courseInput, course.courseCode)
      && (!sectionInput || !specificSection || fieldHolds(sectionInput, specificSection));
  }

  // Exact "Add" wins; a longer "Add ..." label is only a fallback.
  // Add labels are matched by leading word so "Add to Enlistment" and
  // "<svg> Add" still count, while Apply Filter / Remove / Search never do.
  const ADD_LABEL_BLOCK = /\b(FILTER|SEARCH|REMOVE|CANCEL|CLEAR|RESET|APPLY|ADD ALL)\b/;

  function addLabelScore(control) {
    const text = buttonText(control).replace(/^[^A-Z0-9]+/, '');
    if (!text) return 0;
    if (text === 'ADD') return 3;
    if (/^ADD\b/.test(text) && !ADD_LABEL_BLOCK.test(text)) return 2;
    return 0;
  }

  const isAddLabel = control => addLabelScore(control) > 0;

  // A green Add inside a row that also carries Remove/Enlist/Cancel belongs to
  // the Active Enlistment table, not to the search results.
  function isEnlistmentAction(control) {
    let row = control.closest?.('tr,[role="row"],li');
    if (!row) {
      let node = control.parentElement;
      for (let depth = 0; node && node !== document.body && depth < 5; depth++, node = node.parentElement) {
        if (looksLikeCourseEntry(node)) { row = node; break; }
      }
    }
    if (!row) return false;
    return [...(row.querySelectorAll?.(CONTROL_SELECTOR) || [])]
      .some(item => controlHasLabel(item, 'REMOVE') || controlHasLabel(item, 'ENLIST') || controlHasLabel(item, 'CANCEL'));
  }

  const ADD_SELECTOR = [
    'a[href="#active-enlistment"]',
    'a[href*="active-enlistment"]',
    'a.bg-green-500',
    'button.bg-green-500',
    '[role="button"].bg-green-500',
    '[class*="bg-green-"]',
  ].join(',');

  // Pass 1: controls that match the inspected AMIS markup.
  function observedAddControls() {
    return [...(document.querySelectorAll?.(ADD_SELECTOR) || [])]
      .filter(control => control.tagName !== 'HTML' && visible(control)
        && isAddLabel(control) && !isEnlistmentAction(control));
  }

  // Pass 2: any interactive element labelled Add.
  function labelledAddControls() {
    return controlsIn(document)
      .filter(control => isAddLabel(control) && !isEnlistmentAction(control));
  }

  // Pass 3: plain div/span buttons found by their exact text through the
  // browser's own XPath engine (cheap even on a large page).
  function textAddControls() {
    if (typeof document.evaluate !== 'function' || !globalThis.XPathResult) return [];
    const fold = 'translate(normalize-space(.),"abcdefghijklmnopqrstuvwxyz","ABCDEFGHIJKLMNOPQRSTUVWXYZ")';
    const expressions = [
      `//*[self::button or self::a or @role="button" or @onclick or @tabindex][contains(${fold},"ADD")]`,
      `//*[contains(@class,"green")][contains(${fold},"ADD")]`,
    ];
    const found = [];
    for (const expression of expressions) {
      let snapshot;
      try {
        snapshot = document.evaluate(expression, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      } catch { continue; }
      for (let index = 0; index < snapshot.snapshotLength; index++) found.push(snapshot.snapshotItem(index));
    }
    return [...new Set(found)].filter(control => control && visible(control)
      && isAddLabel(control) && !isEnlistmentAction(control));
  }

  // Climb from the Add control to the row that carries the course text.
  function rowCandidateFor(control) {
    const structural = control.closest?.('tr,[role="row"],li');
    if (structural) return structural;
    let best = null;
    let node = control.parentElement;
    for (let depth = 0; node && node !== document.body && depth < 10; depth++, node = node.parentElement) {
      if (/\b(APPLY FILTER|ACTIVE ENLISTMENT)\b/.test(buttonText(node))) break;
      best = node;
      if (looksLikeCourseEntry(node)) return node;
    }
    return best;
  }

  // Higher score means a better row match; -1 rejects the row entirely.
  function addRowMatchScore(row, course) {
    if (!row) return -1;
    const text = enrollmentRowText(row);
    if (!containsWholeValue(text, course.courseCode)) return -1;
    const targets = plannedSections(course);
    if (!targets.length) return 1;
    const matched = targets.filter(section => containsWholeSection(text, section));
    if (!matched.length) return -1;
    const specific = course.childSection || course.lectureSection;
    let score = matched.length;
    if (specific && matched.includes(specific)) score += 4;
    if (matched.length === targets.length) score += 8;
    return score;
  }

  function bestAddFor(controls, course) {
    const specific = course.childSection || course.lectureSection;
    const candidates = [];
    for (const add of controls) {
      let row = rowCandidateFor(add);
      let score = addRowMatchScore(row, course);
      // Rowspan layouts put the course code on the row above the Add cell.
      if (score < 0 && row?.previousElementSibling) {
        const above = row.previousElementSibling;
        const aboveScore = addRowMatchScore(above, course);
        if (aboveScore >= 0) { row = above; score = aboveScore; }
      }
      if (score < 0) continue;
      candidates.push({
        add,
        row,
        score,
        label: addLabelScore(add),
        specific: Boolean(specific && containsWholeSection(enrollmentRowText(row), specific)),
      });
    }
    if (!candidates.length) return null;
    const specificMatches = candidates.filter(item => item.specific);
    if (specific && !specificMatches.length) return null; // never add another section
    const pool = (specificMatches.length ? specificMatches : candidates)
      .sort((a, b) => (b.score - a.score) || (b.label - a.label));
    return { add: pool[0].add, row: pool[0].row };
  }

  // The label and XPath discovery passes are expensive on a big page, so a
  // lookup is reused for a moment while the result table settles.
  let addLookupCache = { key: '', at: 0, value: null };

  function addResultFor(course) {
    const key = `${course.courseCode}|${plannedSections(course).join(',')}`;
    const now = Date.now();
    if (addLookupCache.key === key && now - addLookupCache.at < 60) return addLookupCache.value;
    let value = null;
    for (const discover of [observedAddControls, labelledAddControls, textAddControls]) {
      const result = bestAddFor(discover(), course);
      if (result) { value = result; break; }
    }
    addLookupCache = { key, at: now, value };
    return value;
  }

  function enableMatchedAdd(control, row, course) {
    if (!control || !row || !isAddLabel(control)) return false;
    if (addRowMatchScore(row, course) < 0) return false;
    if (control.closest?.('fieldset:disabled,[inert]')) return false;
    control.disabled = false;
    control.removeAttribute?.('disabled');
    control.removeAttribute?.('aria-disabled');
    control.classList?.remove('disabled', 'is-disabled', 'pointer-events-none', 'cursor-not-allowed', 'opacity-60');
    if (control.style) control.style.pointerEvents = 'auto';
    control.tabIndex = 0;
    return !isDisabledControl(control);
  }

  const ADD_SUCCESS_TEXT = /\b(CLASS SUCCESSFULLY UPDATED|SUCCESSFULLY ADDED|SUCCESSFULLY BOOKMARKED)\b/;

  function addPageToast() {
    return normalizeText(document.body?.textContent || '');
  }

  // Signals that the Add request has been accepted, without waiting for the
  // enlistment table to finish re-rendering.
  function addRequestSignal(control, course, baselineToast) {
    return () => {
      if (enlistmentHasBookmarkedCourse(course)) return 'bookmarked';
      if (actionConfirmationDialogs('add').length) return 'dialog';
      if (!baselineToast && ADD_SUCCESS_TEXT.test(addPageToast())) return 'toast';
      if (control.getAttribute?.('aria-busy') === 'true') return 'busy';
      if (control.isConnected === false) return 'detached';
      return null;
    };
  }

  // Activation ladder from the cleanest event to the most explicit fallbacks.
  async function activateAddControl(add, course) {
    const baselineToast = ADD_SUCCESS_TEXT.test(addPageToast());
    const signal = addRequestSignal(add, course, baselineToast);
    const rungs = [
      ['click', () => { try { add.focus?.(); } catch { /* Continue with click. */ } add.click(); }],
      ['prototype-click', () => {
        const proto = add.tagName === 'A' ? globalThis.HTMLAnchorElement?.prototype
          : add.tagName === 'BUTTON' ? globalThis.HTMLButtonElement?.prototype
            : globalThis.HTMLElement?.prototype;
        if (proto?.click) proto.click.call(add);
        else add.click();
      }],
      ['pointer-sequence', () => dispatchMouseFallback(add)],
      ['enter-key', () => pressKey(add, 'Enter')],
      ['space-key', () => pressKey(add, ' ')],
      ['form-submit', () => {
        const form = add.closest?.('form');
        if (form?.requestSubmit) form.requestSubmit(add);
        else if (form?.submit) form.submit();
      }],
    ];
    for (const [name, run] of rungs) {
      if (signal()) return name;
      // A row that already exists means the request went through; stop
      // stacking activations so AMIS only receives one Add per section.
      if (name !== 'click' && enlistmentHasCourse(course)) return 'click';
      try { run(); } catch { continue; }
      const hit = await waitForStep(signal, 600);
      if (hit) return name;
      if (!add.isConnected) return name;
    }
    return null;
  }

  // Dispatch the Add click and return immediately. The Bookmarked check in
  // the caller confirms it, so the next course's search overlaps the response
  // instead of waiting for it.
  function fireAddRequest(control, course) {
    if (!isAddLabel(control)) {
      throw new Error('Refusing to activate a control that is not labeled Add.');
    }
    if (isDisabledControl(control)) return false;
    try { control.focus?.({ preventScroll: true }); } catch { /* Detached control. */ }
    try { control.click(); } catch { return false; }
    try { console.info(`[GradeSim] Add for ${course.courseCode} ${course.sections.join(' / ')} fired.`); } catch { /* Logging is optional. */ }
    return true;
  }

  // Fire the Add request and return as soon as AMIS acknowledges it. The
  // Bookmarked confirmation is awaited by the caller so the next search can
  // start in parallel.
  async function triggerAddRequest(control, course) {
    if (!isAddLabel(control)) {
      throw new Error('Refusing to activate a control that is not labeled Add.');
    }
    if (isDisabledControl(control)) return false;
    const used = await activateAddControl(control, course);
    if (used) {
      try { console.info(`[GradeSim] Add for ${course.courseCode} ${course.sections.join(' / ')} used ${used}.`); } catch { /* Logging is optional. */ }
    }
    await acceptAmisConfirmation('add');
    return Boolean(used) || enlistmentHasCourse(course);
  }

  // Walking every leaf node is expensive, so throttle it: the search wait only
  // needs to know about "no data" long after the rows failed to appear.
  let noResultsCache = { at: 0, value: false };
  function noSearchResults() {
    const now = Date.now();
    if (now - noResultsCache.at < 250) return noResultsCache.value;
    const value = [...(document.querySelectorAll?.('td,div,p,span') || [])]
      .some(el => visible(el) && (el.children?.length || 0) === 0
        && /\bNO (DATA AVAILABLE|RESULTS|MATCHING RECORDS|CLASSES? FOUND|RECORDS FOUND)\b/.test(buttonText(el)));
    noResultsCache = { at: now, value };
    return value;
  }

  function applyFilterControl() {
    const scopes = [filterPanel(), document].filter(Boolean);
    for (const scope of scopes) {
      const observed = [...(scope.querySelectorAll?.(
        'button.bg-blue-600,button[type="submit"],button,input[type="submit"],[role="button"]',
      ) || [])].find(control => visible(control) && /^APPLY FILTER\b/.test(buttonText(control)));
      if (observed) return observed;
      const labelled = controlsIn(scope).find(control => /^APPLY FILTER\b/.test(buttonText(control)));
      if (labelled) return labelled;
    }
    return null;
  }

  // Apply Filter with one click; the caller's result wait retries with Enter
  // and a form submit only when nothing renders, so a working click never
  // fires a second search request.
  function activateFilter(apply) {
    try { apply.focus?.({ preventScroll: true }); } catch { /* Continue with the click. */ }
    try { apply.click(); } catch { /* Keyboard fallback below. */ }
  }

  // Poll for the result row while accepting an Add dialog that AMIS may still
  // be showing for the previous course.
  async function waitForResults(course, timeout) {
    const started = Date.now();
    let nextNoResultsCheck = started + 600;
    while (Date.now() - started < timeout) {
      const result = addResultFor(course);
      if (result) return result;
      const now = Date.now();
      if (now >= nextNoResultsCheck) {
        nextNoResultsCheck = now + 250;
        if (noSearchResults()) return null;
      }
      if (actionConfirmationDialogs('add').length) await acceptAmisConfirmation('add');
      await pause(FAST_POLL);
    }
    return addResultFor(course);
  }

  async function runFilterSearch(apply, course) {
    activateFilter(apply);
    let found = await waitForResults(course, SEARCH_RETRY_WINDOW);
    if (found) return found;
    pressKey(apply, 'Enter');
    found = await waitForResults(course, SEARCH_RETRY_WINDOW);
    if (found) return found;
    try {
      const form = apply.closest?.('form');
      if (form?.requestSubmit) form.requestSubmit(apply);
      else if (form?.submit) form.submit();
    } catch { /* The caller reports a clear failure. */ }
    return waitForResults(course, SEARCH_RETRY_WINDOW);
  }

  async function filterCourseRows(course) {
    await ensureSearchPanelOpen();
    const { courseInput, sectionInput } = searchInputs();
    if (!courseInput) throw new Error('Could not locate AMIS Course Code search.');
    const specificSection = course.childSection || course.lectureSection;
    const alreadyFilled = fieldHolds(courseInput, course.courseCode)
      && (!sectionInput || !specificSection || fieldHolds(sectionInput, specificSection));
    await fillSearchFields(course, courseInput, sectionInput);

    if (alreadyFilled) {
      const reused = addResultFor(course);
      if (reused) return reused;
    }

    const apply = applyFilterControl();
    if (!apply) throw new Error('Could not locate the AMIS Apply Filter button.');
    let found = await runFilterSearch(apply, course);

    // Section formats vary between planners and AMIS. If the section filter
    // hides every row, search by course code and match the section in the row.
    if (!found && sectionInput && specificSection) {
      setFieldValue(sectionInput, sectionInput.tagName === 'SELECT' ? '--' : '');
      await pause(80);
      found = await runFilterSearch(apply, course);
    }

    if (!found) {
      try {
        console.info('[GradeSim] Add detection failed', {
          course: course.courseCode,
          section: specificSection,
          empty: noSearchResults(),
          observed: observedAddControls().map(control => buttonText(control)),
          labelled: labelledAddControls().map(control => buttonText(control)).slice(0, 12),
          byText: textAddControls().map(control => buttonText(control)).slice(0, 12),
          addButtons: [...(document.querySelectorAll?.('button,a,[role="button"],[role="menuitem"]') || [])]
            .filter(control => /\bADD\b/.test(buttonText(control)))
            .slice(0, 8)
            .map(control => ({
              tag: control.tagName,
              className: String(control.className || '').slice(0, 80),
              label: buttonText(control).slice(0, 40),
              row: normalizeText(rowCandidateFor(control)?.textContent || '').slice(0, 180),
            })),
        });
      } catch { /* Diagnostics are optional. */ }
      throw new Error(noSearchResults()
        ? `AMIS returned no class for ${course.courseCode} ${specificSection || ''}.`
        : `AMIS did not expose a matching Add control for ${course.courseCode} ${specificSection || ''}.`);
    }
    return found;
  }

  function containsWholeValue(text, value) {
    const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(^|[^A-Z0-9])${escaped}(?=$|[^A-Z0-9])`, 'i').test(text);
  }

  function containsWholeSection(text, value) {
    const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    if (new RegExp(`(^|[^A-Z0-9-])${escaped}(?=$|[\\s,;()/:])`, 'i').test(text)) return true;
    // Tolerate AMIS variants such as "T1L" for "T-1L".
    const squash = item => String(item || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const target = squash(value);
    if (target.length < 2) return false;
    return squash(text).includes(target);
  }

  function enrollmentRowText(row) {
    const selects = [...(row?.querySelectorAll?.('select') || [])];
    const clone = selects.length ? row.cloneNode?.(true) : null;
    if (clone) clone.querySelectorAll?.('select').forEach(select => select.remove());
    const selected = selects.map(select => {
      const option = select.selectedOptions?.[0] || select.options?.[select.selectedIndex];
      return option?.textContent || select.value || '';
    });
    return normalizeText(`${clone?.textContent ?? row?.textContent ?? ''} ${selected.join(' ')}`);
  }

  function enrollmentCourseIdentity(row) {
    const text = enrollmentRowText(row);
    const course = text.match(/\b[A-Z][A-Z0-9&-]*(?:\s+[A-Z0-9&-]+)*\s+\d{1,3}(?:\.\d{1,2})?[A-Z]?\b/)?.[0] || '';
    const selected = [...(row?.querySelectorAll?.('select') || [])].map(select => {
      const option = select.selectedOptions?.[0] || select.options?.[select.selectedIndex];
      return normalizeText(option?.textContent || select.value || '');
    });
    return `${course}|${selected.join('|')}`;
  }

  function rowMatchesCourse(row, course) {
    const text = enrollmentRowText(row);
    if (!containsWholeValue(text, course.courseCode)) return false;
    const targets = [...new Set([course.lectureSection, course.childSection, ...(course.sections || [])].filter(Boolean))];
    return targets.length > 0 && targets.every(section => containsWholeSection(text, section));
  }

  // LIFO add stack: the top course is searched, its green Add is fired, and it
  // is popped only once Active Enlistment reports it as Bookmarked. The search
  // for the next top item runs while the current Add is being confirmed, so a
  // whole plan costs about one AMIS round trip per course with no fixed waits.
  async function addPlannedCourses(state) {
    const plannerCourses = normalizePlannedCourses(state.courses);
    const addStack = Array.isArray(state.pendingCourses) && state.pendingCourses.length
      ? state.pendingCourses.map(item => normalizePlannedCourses([item])[0]).filter(Boolean)
      : plannerCourses.slice();

    // Drop anything this device already confirmed so a resume never re-adds it.
    for (let index = addStack.length - 1; index >= 0; index--) {
      if (enlistmentHasBookmarkedCourse(addStack[index])) addStack.splice(index, 1);
    }
    state.pendingCourses = addStack;
    await setApplyState({ ...state, status: 'adding', pendingCourses: addStack.slice(), updatedAt: Date.now() });

    const popTop = async () => {
      addStack.pop();
      state.pendingCourses = addStack;
      state.completedAdditions = (state.completedAdditions || 0) + 1;
      await setApplyState({
        ...state,
        status: 'adding',
        pendingCourses: addStack.slice(),
        addIndex: (Number(state.addIndex) || 0) + 1,
        updatedAt: Date.now(),
      });
    };

    // Search the next top item while the current Add is still being confirmed.
    let prefetch = null;
    const prefetchNext = () => {
      const next = addStack[addStack.length - 2];
      if (!next || prefetch?.course === next) return;
      prefetch = { course: next, result: filterCourseRows(next).catch(() => null) };
    };

    while (addStack.length) {
      const topCourse = addStack[addStack.length - 1];
      const label = `${topCourse.courseCode} ${topCourse.sections.join(' / ')}`.trim();
      const started = Date.now();

      // 1. Already Bookmarked: pop and move straight to the next item.
      const current = enlistmentCourseState(topCourse);
      if (!current.missing.length && (current.targets.length > 0 || current.rows.length > 0)) {
        await popTop();
        continue;
      }
      // 2. Every section is in the stack but not Bookmarked yet: confirm, never duplicate.
      if (current.allPresent) {
        if (await waitForAction(() => enlistmentHasBookmarkedCourse(topCourse), 'add', BOOKMARK_WINDOW)) {
          await popTop();
          continue;
        }
        throw new Error(`${label} is present in Active Enlistment but is not Bookmarked.`);
      }

      // 3. Take the prefetched search for this course, otherwise search now.
      let result = null;
      if (prefetch?.course === topCourse) {
        result = await prefetch.result;
        prefetch = null;
      }
      if (!result) {
        try { result = await filterCourseRows(topCourse); } catch { result = null; }
      }
      if (enlistmentHasBookmarkedCourse(topCourse)) {
        await popTop();
        continue;
      }
      if (enlistmentCourseState(topCourse).allPresent) {
        if (await waitForAction(() => enlistmentHasBookmarkedCourse(topCourse), 'add', BOOKMARK_WINDOW)) {
          await popTop();
          continue;
        }
        throw new Error(`${label} is present in Active Enlistment but is not Bookmarked.`);
      }
      if (!result?.add) {
        throw new Error(`AMIS did not expose a matching Add control for ${topCourse.courseCode} ${topCourse.childSection || topCourse.lectureSection || ''}.`);
      }
      if (isDisabledControl(result.add) && !enableMatchedAdd(result.add, result.row, topCourse)) {
        throw new Error(`AMIS Add control remained disabled for ${label}.`);
      }

      // 4. Fire the green Add, start the next search, then confirm this course.
      if (!fireAddRequest(result.add, topCourse) && !(await triggerAddRequest(result.add, topCourse))) {
        throw new Error(`AMIS did not accept the Add request for ${label}.`);
      }
      prefetchNext();

      // 5. Pop only when the enlistment table reports Bookmarked.
      if (!(await waitForAction(() => enlistmentHasBookmarkedCourse(topCourse), 'add', BOOKMARK_WINDOW))) {
        // Let the prefetched search settle first so it cannot overwrite the
        // retry's result table mid-click.
        if (prefetch) {
          await prefetch.result;
          prefetch = null;
        }
        if (!(await retryTopAdd(topCourse))) {
          throw new Error(`AMIS did not verify ${label} as Bookmarked.`);
        }
      }
      await popTop();
      try { console.info(`[GradeSim] Added ${label} in ${Date.now() - started} ms.`); } catch { /* Logging is optional. */ }
    }

    if (prefetch) prefetch.result.catch(() => null);
  }

  // One full-ladder retry for a course whose fast click was not confirmed.
  async function retryTopAdd(course) {
    if (enlistmentCourseState(course).allPresent) {
      return waitForAction(() => enlistmentHasBookmarkedCourse(course), 'add', BOOKMARK_WINDOW);
    }
    try {
      await filterCourseRows(course);
      const retry = addResultFor(course);
      if (!retry?.add) return false;
      if (isDisabledControl(retry.add) && !enableMatchedAdd(retry.add, retry.row, course)) return false;
      if (!(await triggerAddRequest(retry.add, course))) return false;
      return waitForAction(() => enlistmentHasBookmarkedCourse(course), 'add', BOOKMARK_WINDOW);
    } catch {
      return false;
    }
  }

  async function completeApplySchedule(state) {
    if (state.pendingCourses?.length) throw new Error('AMIS still has courses waiting to be added.');
    const courses = normalizePlannedCourses(state.courses);
    const missing = courses.filter(course => !enlistmentHasBookmarkedCourse(course));
    if (missing.length) {
      throw new Error(`Could not verify these courses as Bookmarked in Active Enlistment: ${missing.map(course => `${course.courseCode} ${course.sections.join(' / ')}`).join(', ')}.`);
    }
    if (!enlistmentContainsOnlyCourses(courses)) {
      throw new Error('Active Enlistment contains a course that is not part of the plan.');
    }
    try { console.info(`[GradeSim] Schedule applied in ${Date.now() - (Number(state.startedAt) || Date.now())} ms.`); } catch { /* Logging is optional. */ }
    applyRunning = false;
    stopApplyHeartbeat();
    await chrome.storage.local.remove(APPLY_STORAGE_KEY);
    applyState = null;
    showApplyOverlay(false);
    showApplyNotice(DONE_MESSAGE);
    await chrome.storage.local.set({ [APPLY_NOTICE_KEY]: { message: DONE_MESSAGE, error: false, at: Date.now() } });
  }

  async function failApplySchedule(error, state) {
    applyRunning = false;
    stopApplyHeartbeat();
    const message = error instanceof Error ? error.message : 'Schedule application failed. Check AMIS and try again.';
    const recoverable = { ...state, active: false, status: 'failed', message, updatedAt: Date.now() };
    applyState = recoverable;
    await chrome.storage.local.set({
      [APPLY_STORAGE_KEY]: recoverable,
      [APPLY_NOTICE_KEY]: { message, error: true, at: Date.now() },
    });
    showApplyOverlay(false);
    showApplyNotice(message, true);
  }

  async function finishRemovalPhase(state) {
    applyRunning = false;
    stopApplyHeartbeat();
    const finished = {
      ...state,
      active: false,
      removalsComplete: true,
      status: 'removal-complete-paused',
      message: REMOVAL_PAUSED_MESSAGE,
      updatedAt: Date.now(),
    };
    applyState = finished;
    await chrome.storage.local.set({
      [APPLY_STORAGE_KEY]: finished,
      [APPLY_NOTICE_KEY]: { message: REMOVAL_PAUSED_MESSAGE, error: false, at: Date.now() },
    });
    showApplyOverlay(false);
    showApplyNotice(REMOVAL_PAUSED_MESSAGE);
  }

  async function startApplySchedule(rawState) {
    if (applyRunning) return { ok: false, error: 'Schedule application is already running.' };
    if (!amisLoggedIn()) {
      await handleLoggedOut('apply-start-logged-out', { announce: true });
      return { ok: false, error: LOGIN_REQUIRED_MESSAGE, loggedOut: true };
    }
    const courses = normalizePlannedCourses(rawState?.courses);
    if (!courses.length) return { ok: false, error: 'The planner has no selected courses to apply.' };
    const state = {
      ...rawState,
      courses,
      pendingCourses: courses.map(course => ({ ...course, sections: [...course.sections] })),
      addIndex: 0,
      removalsComplete: false,
      active: true,
      status: 'waiting-for-enrollment',
      term: Number(rawState?.term) || null,
      startedAt: rawState?.startedAt || Date.now(),
    };
    await setApplyState(state);
    if (location.origin !== AMIS_ORIGIN) return { ok: false, error: 'Open AMIS to continue applying the schedule.' };
    if (!/^\/student\/enrollment\/?$/.test(location.pathname)) {
      location.assign(ENROLLMENT_URL);
      return { ok: true, navigating: true };
    }
    void runApplySchedule(state);
    return { ok: true, started: true };
  }

  async function runApplySchedule(state) {
    if (applyRunning) return;
    if (!amisLoggedIn()) {
      applyState = state;
      await handleLoggedOut('apply-login-required', { announce: true });
      if (applyState?.active || state?.active) await failApplySchedule(new Error(LOGIN_REQUIRED_MESSAGE), state);
      return;
    }
    applyState = state;
    applyRunning = true;
    applySessionLost = false;
    startApplyHeartbeat();
    let progress = state;
    showApplyOverlay(true, WAIT_MESSAGE);
    try {
      await waitUntil(() => hasEnrollmentSection() &&
        enlistmentStateReady() &&
        document.querySelector?.('button'), {
        timeout: 90000, description: 'the AMIS enrollment controls',
        abort: () => (!amisLoggedIn() || applySessionLost ? LOGIN_REQUIRED_MESSAGE : null),
      });
      const latest = (await chrome.storage.local.get(APPLY_STORAGE_KEY))[APPLY_STORAGE_KEY] || state;
      progress = latest;
      if (!latest.removalsComplete) {
        await setApplyState({ ...latest, status: 'removing', updatedAt: Date.now() });
        await removeExistingCourses(latest);
        if (!enlistmentIsEmpty()) {
          throw new Error('AMIS Active Enlistment is not blank yet; course addition has not started.');
        }
        latest.removalsComplete = true;
        latest.pendingCourses = normalizePlannedCourses(latest.courses);
        latest.addIndex = 0;
        latest.status = 'adding';
        await setApplyState({
          ...latest,
          pendingCourses: latest.pendingCourses.map(course => ({ ...course, sections: [...course.sections] })),
          updatedAt: Date.now(),
        });
      } else {
        const courses = normalizePlannedCourses(latest.courses);
        if (Number(latest.addIndex) > 0 && enlistmentIsEmpty()) {
          latest.addIndex = 0;
          latest.pendingCourses = courses;
          await setApplyState({
            ...latest,
            addIndex: 0,
            pendingCourses: courses.map(course => ({ ...course, sections: [...course.sections] })),
            updatedAt: Date.now(),
          });
        }
        if (!enlistmentContainsOnlyCourses(courses)) {
          throw new Error('Active Enlistment does not match the saved planner queue; refusing to add over unexpected courses.');
        }
      }
      if (!ADD_PHASE_ENABLED) {
        await finishRemovalPhase(latest);
        return;
      }
      await addPlannedCourses(latest);
      await completeApplySchedule(latest);
    } catch (error) {
      if (applySessionLost || !amisLoggedIn()) {
        // The session ended mid-apply. Never leave the wait overlay up on the
        // AMIS login page or keep the planner heartbeat locked.
        await handleLoggedOut('apply-session-lost', { announce: true });
        if (applyState?.active) await failApplySchedule(new Error(LOGIN_REQUIRED_MESSAGE), progress);
      } else {
        await failApplySchedule(error, progress);
      }
    }
  }

  async function resumeApplySchedule() {
    const stored = await chrome.storage.local
      .get([APPLY_STORAGE_KEY, APPLY_NOTICE_KEY, 'amisApplyHeartbeat'])
      .catch(() => ({}));
    const state = stored?.[APPLY_STORAGE_KEY];
    if (!amisLoggedIn()) {
      // A logged-out AMIS page is the login screen, never an enrollment page.
      // Abort any pending apply instead of starting the 90-second wait overlay
      // over the login controls.
      if (state?.active) {
        applyState = state;
        await handleLoggedOut('resume-logged-out', { announce: true });
      } else {
        lockAuthUi();
      }
      return;
    }
    const stamp = Math.max(
      Number(state?.heartbeatAt) || 0,
      Number(state?.updatedAt) || 0,
      Number(state?.startedAt) || 0,
      Number(stored?.amisApplyHeartbeat) || 0,
    );
    // An abandoned run must never resume days later and remove the schedule.
    if (state?.active && (!stamp || Date.now() - stamp > APPLY_STALE_MS)) {
      const stale = {
        ...state,
        active: false,
        status: 'failed',
        message: 'The previous apply to AMIS did not finish. Nothing was changed.',
      };
      applyState = stale;
      showApplyOverlay(false);
      await chrome.storage.local.set({
        [APPLY_STORAGE_KEY]: stale,
        [APPLY_NOTICE_KEY]: { message: stale.message, error: true, at: Date.now() },
      }).catch(() => {});
      showApplyNotice(stale.message, true);
      return;
    }
    if (state?.active && location.origin === AMIS_ORIGIN && /^\/student\/enrollment\/?$/.test(location.pathname)) {
      applyState = state;
      showApplyOverlay(true, WAIT_MESSAGE);
      void runApplySchedule(state);
    } else if (stored?.[APPLY_NOTICE_KEY]?.message) {
      showApplyNotice(stored[APPLY_NOTICE_KEY].message, stored[APPLY_NOTICE_KEY].error);
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type === 'AMIS_CLASS_CREDENTIALS') {
      const credentials = classCredentials();
      reply(credentials ? { ok: true, ...credentials, term: message.term } : { ok: false, error: 'Log in to AMIS, then try again.' });
      return false;
    }
    if (message?.type === 'FETCH_INSTRUCTORS') {
      // Legacy path for an already-open tab with an older background worker.
      refreshLocally(message.term).then(reply);
      return true;
    }
    if (message?.type === 'RESUME_AMIS_APPLY') {
      resumeApplySchedule().then(() => reply({ ok: true }));
      return true;
    }
    return false;
  });

  chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (changes[AUTH_STORAGE_KEY]) {
      const nextLoggedIn = changes[AUTH_STORAGE_KEY].newValue?.loggedIn;
      if (nextLoggedIn === false && lastReportedAuth !== false) {
        void handleLoggedOut('storage-logout', { announce: true });
      } else if (nextLoggedIn === true && lastReportedAuth === false) {
        void handleLoggedIn();
      }
    }
    if (changes[APPLY_STORAGE_KEY]) {
      applyState = changes[APPLY_STORAGE_KEY].newValue || null;
      if (applyState?.active && !amisLoggedIn()) {
        void handleLoggedOut('apply-storage-logout', { announce: true });
        return;
      }
      const active = Boolean(applyState?.active) && amisLoggedIn();
      showApplyOverlay(active, applyState?.message || WAIT_MESSAGE);
      if (!active && applyState?.status === 'failed' && applyState.message) showApplyNotice(applyState.message, true);
    }
    if (changes[APPLY_NOTICE_KEY]?.newValue?.message) {
      const notice = changes[APPLY_NOTICE_KEY].newValue;
      showApplyNotice(notice.message, notice.error);
    }
    if (changes.enlisted || changes.selectedProgram || changes[LAST_TAB_KEY]) {
      plannerDialogController?.updatePrewarmedStorage?.({
        enlisted: changes.enlisted ? (changes.enlisted.newValue || {}) : undefined,
        selectedProgram: changes.selectedProgram ? changes.selectedProgram.newValue : undefined,
        activeTab: changes[LAST_TAB_KEY]
          ? (changes[LAST_TAB_KEY].newValue === 'room-tba' ? 'room-tba' : 'gradesim')
          : undefined,
      });
    }
  });

  function syncAmisAuthFromToken() {
    const token = readAuthToken();
    const loggedIn = Boolean(token) && token !== rejectedToken && !amisLoginPageVisible();
    const tokenChanged = token !== previousToken;
    const authChanged = loggedIn !== lastReportedAuth;
    if (tokenChanged || authChanged) {
      const switchedAccount = Boolean(token && token !== 'false'
        && previousToken && previousToken !== 'false' && token !== previousToken);
      const wasLoggedIn = lastReportedAuth === true || Boolean(previousToken && previousToken !== 'false');
      previousToken = token;
      if (tokenChanged && token !== rejectedToken) rejectedToken = null;
      live = null;
      if (loggedIn) {
        void handleLoggedIn({ switchedAccount });
      } else {
        void handleLoggedOut(tokenChanged && wasLoggedIn ? 'token-cleared' : 'session-ended', {
          announce: Boolean(wasLoggedIn || authChanged),
        });
      }
    }
    syncLauncher();
  }
  setInterval(syncAmisAuthFromToken, 2000);
  globalThis.addEventListener?.('storage', event => {
    if (!event?.key || event.key === 'auth._token.local') syncAmisAuthFromToken();
  });
  globalThis.addEventListener?.('focus', syncAmisAuthFromToken);
  document.addEventListener?.('visibilitychange', () => {
    if (!document.hidden) syncAmisAuthFromToken();
  });

  const validTerm = term => Number.isSafeInteger(Number(term)) && Number(term) >= 1000 && Number(term) <= 9999;
  const validProgram = program => typeof program === 'string' && /^[A-Z0-9-]{2,20}$/i.test(program.trim());
  function validCodes(codes) {
    if (!Array.isArray(codes) || !codes.length || codes.length > 30) return null;
    const out = [];
    for (const code of codes) {
      if (typeof code !== 'string') return null;
      const trimmed = code.trim();
      if (!trimmed || trimmed.length > 32) return null;
      out.push(trimmed);
    }
    return out;
  }

  function encodePlan(term, refs) {
    const json = JSON.stringify({ v: 1, t: Number(term), s: refs });
    return btoa(String.fromCharCode(...new TextEncoder().encode(json)))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function buildGradeSimUrl({ take, term, embedded = false } = {}) {
    const url = new URL(embedded ? '/amis-planner/' : '/?from=extension#planner', GRADESIM_ORIGIN);
    if (take?.length && validTerm(term)) {
      url.searchParams.set('take', take.join(','));
      url.searchParams.set('term', String(term));
    }
    return url.href;
  }

  function buildRoomTbaUrl({ term, refs, program, embedded = false } = {}) {
    const url = new URL(embedded ? '/amis-planner' : '/planner', ROOM_TBA_ORIGIN);
    if (validTerm(term)) url.searchParams.set('term', String(term));
    if (refs?.length && validTerm(term)) url.searchParams.set('plan', encodePlan(term, refs));
    if (validProgram(program)) url.searchParams.set('program', program.trim().toUpperCase());
    return url.href;
  }

  function element(tag, text) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    return el;
  }

  const host = element('div');
  const root = host.attachShadow({ mode: 'closed' });
  const style = element('style');
  style.textContent = `:host{all:initial;font:14px/1.5 system-ui;color:#292524}button,a{font:inherit}button{cursor:pointer}button:focus-visible,a:focus-visible{outline:3px solid #bd8618;outline-offset:3px}.launch{position:fixed;bottom:20px;right:20px;z-index:2147483646;border:0;border-radius:8px;padding:12px 18px;background:#7b1113;color:white;box-shadow:0 4px 14px #0003}dialog{position:fixed;inset:0;width:calc(100vw - 24px);height:calc(100dvh - 24px);max-width:none;max-height:none;margin:auto;padding:0;border:0;border-radius:8px;background:#faf9f6;color:#292524}dialog::backdrop{background:#0007}.panel{display:flex;flex-direction:column;height:100%}header{display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid #d6d3d1}.brand{font-weight:700;margin-right:4px}.tabs{display:flex;gap:4px;margin-right:auto;background:#efede8;padding:3px;border-radius:8px}.tab{border:0;border-radius:6px;padding:5px 12px;background:transparent;color:#57534e;font-weight:500}.tab[aria-selected="true"]{background:white;color:#7b1113;font-weight:600;box-shadow:0 1px 2px #0001}header a{color:#7b1113}header .close{padding:6px 12px;border:1px solid #d6d3d1;border-radius:6px;background:white}.stage{position:relative;flex:1;display:flex;min-height:0}.frames{flex:1;display:flex;min-height:0}iframe{width:100%;height:100%;flex:1;border:0;min-height:0}.planner-loader{position:absolute;inset:0;z-index:5;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;pointer-events:all;cursor:wait;background-color:rgba(123,17,19,.28);background-image:linear-gradient(to right,rgba(220,38,38,.5) 1px,transparent 1px),linear-gradient(to bottom,rgba(220,38,38,.5) 1px,transparent 1px);background-size:24px 24px}.planner-loader__card{display:flex;flex-direction:column;gap:8px;max-width:min(560px,calc(100% - 48px));padding:18px 24px;border:2px solid #dc2626;border-radius:10px;background:#7b1113;color:#fff;font:800 16px/1.4 system-ui,sans-serif;text-align:center;box-shadow:0 10px 30px #0007;letter-spacing:.02em}.planner-loader__tip{padding-top:8px;border-top:1px solid #ffffff40;font:600 13px/1.45 system-ui,sans-serif;color:#ffe4e6;letter-spacing:0}.planner-loader__timer{padding:6px 12px;border-radius:999px;background:#fff;color:#7b1113;font:700 13px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;box-shadow:0 2px 8px #0003}.status{margin:0;padding:6px 16px;font-size:12px;color:#57534e;border-bottom:1px solid #e7e5e4}[hidden]{display:none!important}@media(max-width:640px){header{gap:8px;flex-wrap:wrap}dialog{width:100vw;height:100dvh;border-radius:0}.tabs{order:3;width:100%;margin-right:0}.tab{flex:1}.brand{margin-right:auto}}`;
  root.append(style);
  const launcher = element('button', 'Open planner');
  launcher.className = 'launch';
  root.append(launcher);
  document.documentElement.append(host);
  syncLauncher();

  let dialog;
  let plannerDialogController = null;
  let plannerBootstrapPromise = null;
  let plannerWarmPromise = null;
  let plannerSessionGeneration = 0;

  // Bootstrap AMIS's enlisted refs/program/active term before the user asks
  // for the planner. The prewarmed dialog and its active iframe can then be
  // shown synchronously on Open planner instead of flashing a loading screen.
  async function loadPlannerBootstrap() {
    const stored = await chrome.storage.local.get(['enlisted', 'selectedProgram', LAST_TAB_KEY]).catch(() => ({}));
    const enlisted = stored?.enlisted || {};
    const currentProgram = validProgram(stored?.selectedProgram) ? stored.selectedProgram.trim().toUpperCase() : null;
    let detectedTerm = null;
    try {
      const schedule = await get('/scheduled-features/student_enlistment?role=student');
      const detected = schedule?.nextSchedule?.term_id || schedule?.activeTerm?.term_id;
      if (validTerm(detected)) detectedTerm = Number(detected);
    } catch { /* The planner can still open with its saved term. */ }
    const savedKeys = Object.keys(enlisted).map(Number).filter(validTerm);
    const currentTerm = detectedTerm ?? (savedKeys.length ? Math.max(...savedKeys) : null);
    return {
      stored, enlisted, currentProgram, currentTerm,
      activeTab: stored?.[LAST_TAB_KEY] === 'room-tba' ? 'room-tba' : 'gradesim',
    };
  }

  function plannerBootstrap() {
    if (!plannerBootstrapPromise) plannerBootstrapPromise = loadPlannerBootstrap();
    return plannerBootstrapPromise;
  }

  function resetPlannerWarm() {
    plannerSessionGeneration += 1;
    plannerBootstrapPromise = null;
    plannerWarmPromise = null;
    const controller = plannerDialogController;
    plannerDialogController = null;
    controller?.destroy?.();
    dialogControls = null;
    dialogControlState.clear();
  }

  // Warm the planner as soon as AMIS reports a valid session. The dialog stays
  // closed in the DOM while its active iframe boots, so Open planner only has
  // to reveal the already-loaded view instead of mounting a loading frame.
  function warmPlannerDialog() {
    if (plannerDialogController) return Promise.resolve(plannerDialogController);
    if (!amisLoggedIn() || authLocked) return Promise.resolve(null);
    if (plannerWarmPromise) return plannerWarmPromise;
    const generation = plannerSessionGeneration;
    let promise;
    promise = (async () => {
      try {
        const boot = await plannerBootstrap();
        if (generation !== plannerSessionGeneration || authLocked || !amisLoggedIn()) return null;
        if (plannerDialogController) return plannerDialogController;
        const controller = createPlannerDialog(boot);
        plannerDialogController = controller;
        return controller;
      } catch {
        if (generation === plannerSessionGeneration) {
          plannerBootstrapPromise = null;
          if (plannerWarmPromise === promise) plannerWarmPromise = null;
        }
        return null;
      }
    })();
    plannerWarmPromise = promise;
    return promise;
  }

  function createPlannerDialog(boot) {
    let enlisted = boot.enlisted || {};
    let currentProgram = boot.currentProgram;
    let currentTerm = boot.currentTerm;
    let activeTab = boot.activeTab === 'room-tba' ? 'room-tba' : 'gradesim';
    let gradesimFrame = null;
    let roomTbaFrame = null;
    let gradesimReady = false;
    let roomTbaReady = false;
    let roomTbaSettling = false;
    let roomTbaLiveInPlace = false;
    let roomTbaBusy = false;
    let liveDeferred = false;
    let livePosted = 0;
    let pendingGradeSimTake = null;
    let pendingRoomTbaImport = null;
    let opened = false;
    let destroyed = false;
    let loaderStarted = 0;
    let loaderTimerId = null;
    let loaderTipTimerId = null;
    let loaderTipIndex = -1;
    let loaderSettleTimer = null;
    let roomTbaDragActive = false;
    let roomTbaDragGuardUntil = 0;
    let roomTbaLoaderGuardTimer = null;
    const sendLive = async () => {
      if (destroyed || !roomTbaReady || !roomTbaFrame?.contentWindow) return;
      if (roomTbaBusy) {
        liveDeferred = true;
        return;
      }
      let payload = live && String(live.term) === String(currentTerm) ? live : null;
      if (!payload) {
        try {
          const stored = await chrome.storage.local.get('amisInstructors');
          const cache = stored?.amisInstructors;
          if (cache?.classes?.length && String(cache.term) === String(currentTerm)) {
            payload = { term: Number(cache.term), classes: cache.classes, fetchedAt: cache.fetchedAt };
          }
        } catch { return; }
      }
      if (destroyed || !payload) return;
      // The planner may have started generating while storage was being read.
      // Defer rather than remounting under the active automation.
      if (roomTbaBusy) {
        liveDeferred = true;
        return;
      }
      // Switching tabs and the frame-ready event must not clone the class list
      // twice; one post per fetch is enough.
      if (payload.fetchedAt && livePosted === payload.fetchedAt) return;
      if (payload.fetchedAt) livePosted = payload.fetchedAt;
      const classes = typeof data?.roomTbaLiveRows === 'function'
        ? data.roomTbaLiveRows(payload.classes, payload.term)
        : payload.classes;
      // Older Room TBA builds remount PlannerScreen when new live classes
      // arrive (the visible washed-out/blank refresh in the recording). Cover
      // that short remount with the red grid while the dialog is visible; the
      // updated Room TBA build advertises liveInPlace and needs no hold.
      if (!roomTbaLiveInPlace && dialogEl.open) settleLegacyRoomTba();
      roomTbaFrame.contentWindow.postMessage({ type: 'ROOM_TBA_LIVE_CLASSES', term: payload.term, classes }, ROOM_TBA_ORIGIN);
    };
    const sendLiveFromStorage = () => { if (activeTab === 'room-tba') void sendLive(); };
    liveSender = sendLiveFromStorage;
    let gradesimNewTabUrl = buildGradeSimUrl();
    let roomTbaNewTabUrl = buildRoomTbaUrl({
      term: currentTerm,
      refs: validTerm(currentTerm) && enlisted[currentTerm]?.length ? enlisted[currentTerm] : null,
      program: currentProgram,
    });

    const dialogEl = element('dialog');
    dialog = dialogEl;
    dialogEl.setAttribute('aria-label', 'GradeSim and Room TBA planner');
    const panel = element('div');
    panel.className = 'panel';
    const header = element('header');
    const brand = element('strong', 'GradeSim');
    brand.className = 'brand';

    const tablist = element('div');
    tablist.className = 'tabs';
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', 'Planner views');

    const tabGradeSim = element('button', 'Course planner');
    tabGradeSim.id = 'tab-gradesim';
    tabGradeSim.className = 'tab';
    tabGradeSim.type = 'button';
    tabGradeSim.setAttribute('role', 'tab');

    const tabRoomTba = element('button', 'Class schedule');
    tabRoomTba.id = 'tab-room-tba';
    tabRoomTba.className = 'tab';
    tabRoomTba.type = 'button';
    tabRoomTba.setAttribute('role', 'tab');
    tablist.append(tabGradeSim, tabRoomTba);

    const fallback = element('a', 'Open in a new tab');
    fallback.target = '_blank';
    fallback.rel = 'noopener noreferrer';
    const close = element('button', 'Close');
    close.className = 'close';
    close.type = 'button';
    close.addEventListener('click', () => dialogEl.close());
    header.append(brand, tablist, fallback, close);

    const status = element('p');
    status.className = 'status';
    status.setAttribute('role', 'status');

    const frames = element('div');
    frames.className = 'frames';
    const stage = element('div');
    stage.className = 'stage';
    const loader = element('div');
    loader.className = 'planner-loader';
    loader.hidden = true;
    loader.setAttribute('data-gradesim-planner-loader', 'true');
    loader.setAttribute('role', 'status');
    loader.setAttribute('aria-live', 'polite');
    const loaderCard = element('div');
    loaderCard.className = 'planner-loader__card';
    loaderCard.setAttribute('data-gradesim-planner-loader-card', 'true');
    const loaderMessage = element('div', 'Loading classes, please wait');
    loaderMessage.className = 'planner-loader__message';
    loaderMessage.setAttribute('data-gradesim-planner-loader-message', 'true');
    const loaderTip = element('div');
    loaderTip.className = 'planner-loader__tip';
    loaderTip.setAttribute('data-gradesim-planner-loader-tip', 'true');
    loaderCard.append(loaderMessage, loaderTip);
    const loaderClock = element('div', '⏱ 0.0s');
    loaderClock.className = 'planner-loader__timer';
    loaderClock.setAttribute('data-gradesim-planner-loader-timer', 'true');
    loader.append(loaderCard, loaderClock);
    stage.append(frames, loader);

    function nextLoaderTip() {
      if (!AMIS_TIPS.length) return '';
      if (AMIS_TIPS.length === 1) return AMIS_TIPS[0];
      let index = Math.floor(Math.random() * AMIS_TIPS.length);
      if (index === loaderTipIndex) index = (index + 1) % AMIS_TIPS.length;
      loaderTipIndex = index;
      return AMIS_TIPS[index];
    }

    function clearRoomTbaLoaderGuardTimer() {
      if (roomTbaLoaderGuardTimer) globalThis.clearTimeout?.(roomTbaLoaderGuardTimer);
      roomTbaLoaderGuardTimer = null;
    }

    function armRoomTbaLoaderGuardTimer() {
      clearRoomTbaLoaderGuardTimer();
      const remaining = roomTbaDragGuardUntil - Date.now();
      if (remaining <= 0) return;
      roomTbaLoaderGuardTimer = setTimeout(() => {
        roomTbaLoaderGuardTimer = null;
        syncPlannerLoader();
      }, remaining);
    }

    // Lab drag/hover/swap is a local optimistic edit. Never cover the Room TBA
    // frame with the red-grid loader while a drag is active or during the
    // short post-drop cooldown, even if a background frame load races in.
    function roomTbaLoaderSuppressed() {
      return activeTab === 'room-tba'
        && (roomTbaDragActive || Date.now() < roomTbaDragGuardUntil);
    }

    function showPlannerLoader() {
      if (roomTbaLoaderSuppressed()) return;
      if (!loader.hidden) return;
      loaderStarted = Date.now();
      loader.hidden = false;
      loaderClock.textContent = '⏱ 0.0s';
      loaderTip.textContent = `AMIS tip: ${nextLoaderTip()}`;
      if (loaderTimerId) globalThis.clearInterval?.(loaderTimerId);
      loaderTimerId = setInterval(() => {
        const elapsed = Date.now() - loaderStarted;
        loaderClock.textContent = `⏱ ${(elapsed / 1000).toFixed(1)}s`;
      }, 100);
      if (loaderTipTimerId) globalThis.clearInterval?.(loaderTipTimerId);
      loaderTipTimerId = setInterval(() => {
        loaderTip.textContent = `AMIS tip: ${nextLoaderTip()}`;
      }, 2000);
    }

    function hidePlannerLoader() {
      if (loaderTimerId) globalThis.clearInterval?.(loaderTimerId);
      if (loaderTipTimerId) globalThis.clearInterval?.(loaderTipTimerId);
      loaderTimerId = null;
      loaderTipTimerId = null;
      loader.hidden = true;
    }

    function activeTabReady() {
      return activeTab === 'room-tba'
        ? roomTbaReady && !roomTbaSettling
        : gradesimReady;
    }

    function syncPlannerLoader() {
      const visible = opened && !destroyed && dialogEl.open && !activeTabReady()
        && !roomTbaLoaderSuppressed();
      if (visible) showPlannerLoader();
      else hidePlannerLoader();
    }

    function clearLegacyRoomTbaSettle() {
      if (loaderSettleTimer) globalThis.clearTimeout?.(loaderSettleTimer);
      loaderSettleTimer = null;
    }

    function settleLegacyRoomTba(delay = 550) {
      roomTbaSettling = true;
      clearLegacyRoomTbaSettle();
      if (activeTab === 'room-tba') status.textContent = statusFor('room-tba');
      syncPlannerLoader();
      loaderSettleTimer = setTimeout(() => {
        loaderSettleTimer = null;
        roomTbaSettling = false;
        if (activeTab === 'room-tba') status.textContent = statusFor('room-tba');
        syncPlannerLoader();
      }, delay);
    }

    function statusFor(tab) {
      if (tab === 'gradesim') {
        return gradesimReady
          ? 'Course planner ready. Your grades and plan stay in your browser.'
          : 'Loading course planner. If it doesn’t appear, open it in a new tab.';
      }
      return roomTbaReady && !roomTbaSettling
        ? 'Your plan is saved on this device. AMIS enlistment stays under your control.'
        : 'Loading class schedule. If it doesn’t appear, open it in a new tab.';
    }

    function mountGradeSim(handoff) {
      if (gradesimFrame) return;
      gradesimFrame = element('iframe');
      gradesimFrame.title = 'GradeSim course planner';
      gradesimFrame.referrerPolicy = 'no-referrer';
      gradesimFrame.src = buildGradeSimUrl({ take: handoff?.codes, term: handoff?.term, embedded: true });
      gradesimNewTabUrl = buildGradeSimUrl({ take: handoff?.codes, term: handoff?.term, embedded: false });
      gradesimFrame.addEventListener('load', () => {
        if (destroyed) return;
        gradesimReady = false;
        if (activeTab === 'gradesim') status.textContent = statusFor('gradesim');
        syncPlannerLoader();
      });
      frames.append(gradesimFrame);
    }

    function mountRoomTba(handoff) {
      if (roomTbaFrame) return;
      const term = handoff?.term ?? currentTerm;
      const refs = handoff?.refs ?? (validTerm(term) && enlisted[term]?.length ? enlisted[term] : null);
      const program = handoff?.program ?? currentProgram;
      roomTbaFrame = element('iframe');
      roomTbaFrame.title = 'Room TBA class schedule';
      roomTbaFrame.referrerPolicy = 'no-referrer';
      roomTbaFrame.src = buildRoomTbaUrl({ term, refs, program, embedded: true });
      roomTbaNewTabUrl = buildRoomTbaUrl({ term, refs, program, embedded: false });
      roomTbaFrame.addEventListener('load', () => {
        if (destroyed) return;
        roomTbaReady = false;
        roomTbaSettling = false;
        roomTbaLiveInPlace = false;
        roomTbaBusy = false;
        liveDeferred = false;
        livePosted = 0;
        clearLegacyRoomTbaSettle();
        if (activeTab === 'room-tba') status.textContent = statusFor('room-tba');
        syncPlannerLoader();
      });
      frames.append(roomTbaFrame);
    }

    function setActiveTab(tab, { persist = true, handoff = null } = {}) {
      activeTab = tab === 'room-tba' ? 'room-tba' : 'gradesim';
      const isGradeSim = activeTab === 'gradesim';
      tabGradeSim.setAttribute('aria-selected', isGradeSim ? 'true' : 'false');
      tabGradeSim.tabIndex = isGradeSim ? 0 : -1;
      tabRoomTba.setAttribute('aria-selected', isGradeSim ? 'false' : 'true');
      tabRoomTba.tabIndex = isGradeSim ? -1 : 0;

      if (isGradeSim) mountGradeSim(handoff);
      else mountRoomTba(handoff);

      if (gradesimFrame) gradesimFrame.hidden = !isGradeSim;
      if (roomTbaFrame) roomTbaFrame.hidden = isGradeSim;
      fallback.href = isGradeSim ? gradesimNewTabUrl : roomTbaNewTabUrl;
      status.textContent = statusFor(activeTab);
      syncPlannerLoader();

      if (persist) void chrome.storage.local.set({ [LAST_TAB_KEY]: activeTab }).catch(() => {});
      // Opening the Class schedule tab uses the cache. A full AMIS refresh on
      // every tab switch was another multi-second wait for no new data.
      if (!isGradeSim && validTerm(currentTerm)) void sendLive();
    }

    tabGradeSim.addEventListener('click', () => setActiveTab('gradesim'));
    tabRoomTba.addEventListener('click', () => setActiveTab('room-tba'));
    tablist.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const next = activeTab === 'gradesim' ? 'room-tba' : 'gradesim';
      setActiveTab(next);
      (next === 'gradesim' ? tabGradeSim : tabRoomTba).focus();
    });

    const onMessage = event => {
      if (destroyed) return;
      const payload = event.data;
      if (!payload || typeof payload !== 'object') return;
      if (event.origin === GRADESIM_ORIGIN && gradesimFrame && event.source === gradesimFrame.contentWindow) {
        if (payload.type === 'GRADESIM_PLANNER_READY') {
          gradesimReady = true;
          if (activeTab === 'gradesim') status.textContent = statusFor('gradesim');
          syncPlannerLoader();
          if (pendingGradeSimTake && gradesimFrame.contentWindow) {
            gradesimFrame.contentWindow.postMessage({ type: 'GRADESIM_TAKE_COURSES', ...pendingGradeSimTake }, GRADESIM_ORIGIN);
            pendingGradeSimTake = null;
          }
          return;
        }
        if (payload.type === 'GRADESIM_PLANNER_CLOSE') {
          dialogEl.close();
          return;
        }
        if (payload.type === 'GRADESIM_OPEN_ROOM_TBA') {
          const codes = validCodes(payload.codes);
          if (!validTerm(payload.term) || !codes) return;
          currentTerm = Number(payload.term);
          const program = validProgram(payload.program) ? payload.program.trim().toUpperCase() : currentProgram;
          if (program) currentProgram = program;
          const refs = codes.map(c => [c, '', '']);
          const plan = encodePlan(currentTerm, refs);
          roomTbaNewTabUrl = buildRoomTbaUrl({ term: currentTerm, refs, program, embedded: false });
          if (!roomTbaFrame) {
            setActiveTab('room-tba', { handoff: { term: currentTerm, refs, program } });
          } else {
            setActiveTab('room-tba');
            if (roomTbaReady && roomTbaFrame.contentWindow) {
              roomTbaFrame.contentWindow.postMessage({ type: 'ROOM_TBA_IMPORT_PLAN', term: currentTerm, plan, program }, ROOM_TBA_ORIGIN);
            } else {
              pendingRoomTbaImport = { term: currentTerm, plan, program };
            }
          }
        }
        return;
      }

      if (event.origin === ROOM_TBA_ORIGIN && roomTbaFrame && event.source === roomTbaFrame.contentWindow) {
        if (payload.type === 'ROOM_TBA_LOCAL_SWAP_ACTIVITY') {
          roomTbaDragActive = payload.active === true;
          if (!roomTbaDragActive) {
            const at = Number(payload.at);
            const cooldown = Math.max(0, Number(payload.cooldownMs) || 0);
            const base = Number.isFinite(at) && at > 0
              ? Math.min(at, Date.now() + 5000)
              : Date.now();
            roomTbaDragGuardUntil = Math.max(
              roomTbaDragGuardUntil,
              base + Math.min(cooldown, 5000),
            );
            armRoomTbaLoaderGuardTimer();
          }
          syncPlannerLoader();
          return;
        }
        if (payload.type === 'ROOM_TBA_PLANNER_BUSY') {
          roomTbaBusy = payload.busy === true;
          if (!roomTbaBusy && roomTbaReady && liveDeferred) {
            liveDeferred = false;
            void sendLive();
          }
          return;
        }
        if (payload.type === 'ROOM_TBA_REFRESH_LIVE_CLASSES') {
          // The extension's content script asks for a fresh live overlay when
          // Room TBA's DB-only mount raced ahead and marked a real alias stale.
          if (roomTbaBusy) {
            liveDeferred = true;
            livePosted = 0;
          } else if (roomTbaReady) {
            livePosted = 0;
            void sendLive();
          }
          return;
        }
        if (payload.type === 'ROOM_TBA_PLANNER_READY') {
          roomTbaReady = true;
          roomTbaLiveInPlace = payload.liveInPlace === true;
          // A planner reload (Undo/Redo, reconcile, alias migration) creates
          // a fresh Room TBA module state, so the cached live rows must be
          // posted again even though fetchedAt did not change.
          roomTbaBusy = false;
          liveDeferred = false;
          livePosted = 0;
          const livePost = sendLive();
          if (!roomTbaLiveInPlace) {
            // Legacy Room TBA remounts its PlannerScreen when live rows arrive;
            // hold the red-grid loader through the post + transition so the
            // washed-out/blank refresh is never shown.
            roomTbaSettling = true;
            clearLegacyRoomTbaSettle();
            syncPlannerLoader();
            Promise.resolve(livePost).catch(() => {}).then(() => {
              if (!destroyed && roomTbaReady && !roomTbaLiveInPlace) settleLegacyRoomTba();
            });
          } else {
            roomTbaSettling = false;
            clearLegacyRoomTbaSettle();
            syncPlannerLoader();
          }
          if (activeTab === 'room-tba') status.textContent = statusFor('room-tba');
          if (pendingRoomTbaImport && roomTbaFrame.contentWindow) {
            roomTbaFrame.contentWindow.postMessage({ type: 'ROOM_TBA_IMPORT_PLAN', ...pendingRoomTbaImport }, ROOM_TBA_ORIGIN);
            pendingRoomTbaImport = null;
          }
          return;
        }
        if (payload.type === 'ROOM_TBA_APPLY_AMIS') {
          const target = payload.payload;
          if (!amisLoggedIn()) {
            void chrome.storage.local.set({
              [APPLY_STORAGE_KEY]: { ...(target || {}), active: false, status: 'failed', message: LOGIN_REQUIRED_MESSAGE, updatedAt: Date.now() },
              [APPLY_NOTICE_KEY]: { message: LOGIN_REQUIRED_MESSAGE, error: true, at: Date.now() },
            });
            void handleLoggedOut('apply-request-logged-out', { announce: true });
            return;
          }
          const courses = normalizePlannedCourses(target?.courses);
          if (!courses.length) {
            showApplyNotice('The planner has no selected courses to apply.', true);
            return;
          }
          const state = {
            ...target,
            courses,
            active: true,
            status: 'waiting-for-enrollment',
            startedAt: target?.startedAt || Date.now(),
          };
          void chrome.runtime.sendMessage({ type: 'AMIS_APPLY_SCHEDULE', payload: state }).then(result => {
            if (!result?.ok) {
              const error = result?.error || 'Could not open AMIS enrollment. Your planner schedule is unchanged.';
              void chrome.storage.local.set({
                [APPLY_STORAGE_KEY]: { ...state, active: false, status: 'failed', message: error },
                [APPLY_NOTICE_KEY]: { message: error, error: true, at: Date.now() },
              });
              if (result?.loggedOut || error === LOGIN_REQUIRED_MESSAGE) {
                void handleLoggedOut('apply-rejected-logged-out', { announce: true });
              }
            }
          }).catch(() => {
            const error = 'Could not reach the GradeSim extension background. Your planner schedule is unchanged.';
            void chrome.storage.local.set({
              [APPLY_STORAGE_KEY]: { ...state, active: false, status: 'failed', message: error },
              [APPLY_NOTICE_KEY]: { message: error, error: true, at: Date.now() },
            });
          });
          return;
        }
        if (payload.type === 'ROOM_TBA_PLANNER_CLOSE') {
          dialogEl.close();
          return;
        }
        if (payload.type === 'ROOM_TBA_OPEN_GRADESIM') {
          const codes = validCodes(payload.codes);
          if (!validTerm(payload.term) || !codes) return;
          const term = Number(payload.term);
          gradesimNewTabUrl = buildGradeSimUrl({ take: codes, term, embedded: false });
          if (!gradesimFrame) {
            setActiveTab('gradesim', { handoff: { term, codes } });
          } else {
            setActiveTab('gradesim');
            if (gradesimReady && gradesimFrame.contentWindow) {
              gradesimFrame.contentWindow.postMessage({ type: 'GRADESIM_TAKE_COURSES', term, codes }, GRADESIM_ORIGIN);
            } else {
              pendingGradeSimTake = { term, codes };
            }
          }
        }
      }
    };

    window.addEventListener('message', onMessage);
    dialogEl.addEventListener('close', () => {
      if (destroyed) return;
      hidePlannerLoader();
      liveSender = null;
      launcher.focus?.();
    });
    const controls = [tabGradeSim, tabRoomTba, fallback, close];
    dialogControls = controls;
    if (isApplyingLock) showApplyOverlay(true, applyState?.message || WAIT_MESSAGE);
    panel.append(header, status, stage);
    dialogEl.append(panel);
    root.append(dialogEl);
    setActiveTab(activeTab, { persist: false });
    if (validTerm(currentTerm)) void sendLive();

    function reloadPrewarmedRoomTba() {
      const refs = validTerm(currentTerm) && enlisted[currentTerm]?.length ? enlisted[currentTerm] : null;
      roomTbaNewTabUrl = buildRoomTbaUrl({ term: currentTerm, refs, program: currentProgram, embedded: false });
      if (activeTab === 'room-tba') fallback.href = roomTbaNewTabUrl;
      if (!roomTbaFrame) return;
      // AMIS's background refresh can finish after the prewarm started but
      // before the user clicks Open planner. Reload the still-hidden frame so
      // it imports the freshly stored enlisted refs instead of stale ones.
      roomTbaReady = false;
      roomTbaSettling = false;
      roomTbaLiveInPlace = false;
      roomTbaBusy = false;
      liveDeferred = false;
      livePosted = 0;
      pendingRoomTbaImport = null;
      clearLegacyRoomTbaSettle();
      roomTbaFrame.src = buildRoomTbaUrl({ term: currentTerm, refs, program: currentProgram, embedded: true });
      if (activeTab === 'room-tba') status.textContent = statusFor('room-tba');
      syncPlannerLoader();
    }

    const controller = {
      show() {
        if (destroyed) return;
        opened = true;
        if (!dialogEl.open) dialogEl.showModal();
        liveSender = sendLiveFromStorage;
        status.textContent = statusFor(activeTab);
        syncPlannerLoader();
        if (activeTab === 'room-tba' && validTerm(currentTerm)) void sendLive();
      },
      updatePrewarmedStorage(changes) {
        if (destroyed || opened) return;
        let reload = false;
        if (changes?.enlisted !== undefined) {
          const nextEnlisted = changes.enlisted && typeof changes.enlisted === 'object' ? changes.enlisted : {};
          if (JSON.stringify(nextEnlisted) !== JSON.stringify(enlisted)) {
            enlisted = nextEnlisted;
            reload = true;
          }
        }
        if (changes?.selectedProgram !== undefined) {
          const nextProgram = validProgram(changes.selectedProgram)
            ? changes.selectedProgram.trim().toUpperCase()
            : null;
          if (nextProgram !== currentProgram) {
            currentProgram = nextProgram;
            reload = true;
          }
        }
        if (reload && validTerm(currentTerm)) reloadPrewarmedRoomTba();
        if (changes?.activeTab !== undefined && changes.activeTab !== activeTab) {
          setActiveTab(changes.activeTab, { persist: false });
        }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        hidePlannerLoader();
        clearLegacyRoomTbaSettle();
        clearRoomTbaLoaderGuardTimer();
        roomTbaSettling = false;
        roomTbaDragActive = false;
        window.removeEventListener?.('message', onMessage);
        if (dialogEl.open) {
          try { dialogEl.close(); } catch { /* optional */ }
        }
        dialogEl.remove?.();
        if (dialog === dialogEl) dialog = null;
        if (liveSender === sendLiveFromStorage) liveSender = null;
        if (dialogControls === controls) dialogControls = null;
      },
    };
    return controller;
  }

  launcher.addEventListener('click', async () => {
    if (!amisLoggedIn()) {
      void handleLoggedOut('launcher-logged-out', { announce: true });
      return;
    }
    if (plannerDialogController) {
      plannerDialogController.show();
      return;
    }
    if (launcher.disabled) return;
    launcherBusy = true;
    syncLauncher();
    try {
      let controller = await warmPlannerDialog();
      if (!amisLoggedIn() || authLocked) {
        void handleLoggedOut('launcher-session-ended', { announce: true });
        return;
      }
      if (!controller) controller = await warmPlannerDialog();
      if (controller) controller.show();
    } finally {
      launcherBusy = false;
      syncLauncher();
    }
  });

  async function initAmisAuthState() {
    let stored = {};
    try { stored = await chrome.storage.local.get([AUTH_STORAGE_KEY, APPLY_STORAGE_KEY]) || {}; } catch { /* optional */ }
    previousToken = readAuthToken();
    const loggedIn = Boolean(previousToken) && previousToken !== rejectedToken && !amisLoginPageVisible();
    if (loggedIn) {
      lastReportedAuth = true;
      authLocked = false;
      writeAuthState(true, 'token');
      unlockAuthUi();
      void warmPlannerDialog();
      const token = previousToken;
      if (token && token !== 'false') {
        // A login is a new AMIS session: refresh only if this term has no cache.
        void autoRefreshClassesOnLoad();
      }
      return;
    }
    const previousState = stored?.[AUTH_STORAGE_KEY];
    const hadSession = previousState?.loggedIn === true;
    const hadApply = Boolean(stored?.[APPLY_STORAGE_KEY]?.active);
    lastReportedAuth = false;
    writeAuthState(false, hadSession ? 'session-ended' : 'not-logged-in');
    clearAmisCache();
    sendEmptyCredentials();
    if (hadApply) await abortApplyForLogout();
    lockAuthUi();
    if (hadSession || hadApply) showLoginRequiredNotice();
  }

  void initAmisAuthState().catch(() => {}).then(() => resumeApplySchedule());
})();
