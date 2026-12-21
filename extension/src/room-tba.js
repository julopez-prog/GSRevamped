(function () {
  'use strict';
  const data = globalThis.GradeSimAmis;
  const AMIS_ORIGIN = 'https://amis.uplb.edu.ph';
  const WAIT_MESSAGE = 'Please wait for the program to apply your schedule. Do not close or refresh.';
  const DONE_MESSAGE = 'New schedule application done.';
  let cache = null;
  let cacheReady = null;
  let cacheLoaded = false;
  let applyState = null;
  let applyNotice = null;
  let amisAuthState = null;
  let loginNoticeShown = false;
  let classRefreshState = null;
  // Refresh buttons waiting for the background class fetch to finish. The
  // request returns immediately when a cache exists; this keeps the status
  // text honest without blocking the planner.
  const refreshStatuses = new Map();
  let classRefreshOverlay = null;
  let classRefreshOverlayTerm = '';
  let classRefreshGrid = null;
  let classRefreshTimer = null;
  let classRefreshStarted = 0;
  let classRefreshStopTimer = null;
  let classRefreshFinishTimer = null;
  let classRefreshEta = null;
  let classRefreshEstimateMs = 0;
  let classRefreshTipIndex = -1;
  let classRefreshTip = null;
  let classRefreshTipTimer = null;
  let revealOverlay = null;
  let revealTimer = null;
  let revealStatusTimer = null;
  let revealStarted = 0;
  let revealSkipped = false;
  let revealProgressBar = null;
  let revealStatusLine = null;
  let revealReel = null;
  let revealCountdown = null;
  let revealHeartbeatTimer = null;
  let revealAudio = null;
  const roots = new WeakMap();
  const connectViews = new Set();
  const disabledHostControls = new Map();
  let scheduled = false;
  let livePostKey = '';
  let livePostDoneKey = '';
  let livePostNode = null;
  let livePostTries = 0;
  let livePostTimer = null;
  let sentParentBusy = null;
  let pendingUnitReconcile = false;
  let reconcileNeedsFreshCache = false;
  let lastObservedPlanRaw = null;
  let lastObservedTermKey = '';
  let liveRefreshWindowStart = 0;
  let liveRefreshAttempts = 0;
  const PLAN_KEY = 'room-tba-planner';
  const RELOAD_GUARD_KEY = 'gradesimPlannerReloadGuard';
  const RELOAD_GUARD_MS = 15000;
  const HISTORY_KEY = 'amisPlannerHistory';
  const AUTH_STORAGE_KEY = 'amisAuthState';
  const LOGIN_REQUIRED_MESSAGE = 'Log in first before using the planner';
  const CLASS_REFRESH_MIN_MS = 5000;
  const CUSTOM_KEY = '__custom__';
  const CUSTOM_SESSION_KEY = 'gradesimPlannerCustomSubjects';
  const ROTATION_SESSION_KEY = 'gradesimPlannerRotation';
  const REVEAL_SESSION_KEY = 'gradesimPendingReveal';
  const REVEAL_MIN_MS = 5200;
  const REVEAL_HEADLINE = 'CONGRATULATIONS (or not) THIS WILL BE YOUR SCHEDULE FOR AMIS';
  const REVEAL_SOUNDS = {
    drumroll: 'media/drumroll.mp3',
    heartbeat: 'media/heartbeat.mp3',
    clap: 'media/clap.mp3',
  };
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
  const HISTORY_LIMIT = 50;
  const APPLY_STALE_MS = 3 * 60 * 1000;
  // Create a Schedule is allowed to use a recent cache. Older data is
  // refreshed silently in the background after the press, never before it.
  const CLASS_REFRESH_AFTER_CREATE_MS = 15 * 60 * 1000;
  const history = { undo: [], redo: [], last: null, ready: false, loaded: false, suspended: false, createBefore: null };
  let historySaveChain = Promise.resolve();
  let lastApplyHeartbeat = 0;
  let applyStaleCleared = false;
  const usable = () => cache && Date.now() - cache.fetchedAt < data.maxAge;

  // An apply run owns the planner only while it is alive. The AMIS tab writes a
  // heartbeat every few seconds; without one, a failed or abandoned apply used
  // to leave the red overlay up forever and disabled every control, including
  // our Add buttons.
  function applyLocked() {
    const state = applyState;
    if (!state?.active) {
      applyStaleCleared = false;
      return false;
    }
    const stamp = Math.max(
      Number(state.heartbeatAt) || 0,
      Number(state.updatedAt) || 0,
      Number(state.startedAt) || 0,
      lastApplyHeartbeat,
    );
    if (stamp && Date.now() - stamp < APPLY_STALE_MS) return true;
    if (!applyStaleCleared) {
      applyStaleCleared = true;
      const stale = {
        ...state,
        active: false,
        status: 'failed',
        message: 'The previous apply to AMIS did not finish. The planner is unlocked; try again when AMIS is open.',
      };
      applyState = stale;
      applyNotice = { message: stale.message, error: true, at: Date.now() };
      try {
        chrome.storage.local.set?.({ amisApplySchedule: stale, amisApplyNotice: applyNotice });
      } catch { /* optional */ }
      debugLog('apply lock expired', {
        startedAt: state.startedAt,
        updatedAt: state.updatedAt,
        heartbeatAt: lastApplyHeartbeat || null,
      });
      schedule();
    }
    return false;
  }

  // The AMIS content script reports whether its auth token still exists. A
  // logged-out session must freeze the planner instead of letting Refresh,
  // Create, Apply or host planner controls mutate a stale cache.
  function loginRequired() {
    return amisAuthState?.loggedIn === false;
  }

  function plannerLocked() {
    return applyLocked() || loginRequired();
  }

  const normalizeText = value => String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();
  // Digits and letters only, so "T1L" and "T-1L" compare equal. Room TBA's
  // dashed live aliases (B-1C for AMIS B1C, CD1-1C for CD11C) squash back to
  // the original section name for plan, search and Apply comparisons.
  const squashed = value => normalizeText(value).replace(/[^A-Z0-9]/g, '');
  // "CHE 200 (2)" is the second enrollment of CHE 200; AMIS only knows CHE 200.
  const baseTextCode = value => normalizeText(value).replace(/\s*\(\d+\)$/, '').trim();

  let roomTbaAliasSource = null;
  let roomTbaAliasTerm = '';
  let roomTbaAliasEntries = new Map();
  let instructorIndexSource = null;
  let instructorIndexMap = null;

  function roomTbaTermKey(term = null) {
    const cacheTerm = String(cache?.term ?? '').trim();
    return String(term ?? '').trim() || cacheTerm;
  }

  function roomTbaAliasKey(term, courseCode, section) {
    return `${String(term ?? '').trim()}|${normalizeText(courseCode)}|${squashed(section)}`;
  }

  // Map of term|course|squashed section -> dashed Room TBA live section for
  // compact conjoined children such as ABE 52 B1C -> B-1C, DEVC 30 UV11R ->
  // UV1-1R, or FBS 240 TBA1 -> TBA-1L. The map's non-enumerable `originals`
  // maps an alias back to the real AMIS section for Apply/search. Cached per
  // class-cache object so plan writes stay cheap.
  function roomTbaAliasMap(term = null) {
    const source = cache;
    const cacheTerm = String(source?.term ?? '').trim();
    const targetTerm = roomTbaTermKey(term);
    if (!source || !Array.isArray(source.classes) || !source.classes.length) return new Map();
    if (cacheTerm && targetTerm && cacheTerm !== targetTerm) return new Map();
    if (roomTbaAliasSource !== source || roomTbaAliasTerm !== cacheTerm) {
      roomTbaAliasSource = source;
      roomTbaAliasTerm = cacheTerm;
      roomTbaAliasEntries = typeof data?.roomTbaSectionAliases === 'function'
        ? data.roomTbaSectionAliases(source.classes, source.term ?? term)
        : new Map();
    }
    return roomTbaAliasEntries;
  }

  function roomTbaSectionTarget(courseCode, section, type = '', term = null) {
    const code = normalizeText(courseCode);
    const value = normalizeText(section);
    if (!code || !value) return value;
    const targetTerm = roomTbaTermKey(term);
    const aliases = roomTbaAliasMap(targetTerm);
    const lookupKey = roomTbaAliasKey(targetTerm, code, value);
    const alias = aliases.get(lookupKey);
    if (alias) return normalizeText(alias);
    // A synthetic alias (TBA-1L) does not share the AMIS section's squash;
    // recognize it through the inverse table and keep it unchanged.
    if (aliases.originals?.has(lookupKey)) return value;
    return value;
  }

  function roomTbaOriginalSectionName(courseCode, section, type = '', term = null) {
    const code = normalizeText(courseCode);
    const value = normalizeText(section);
    if (!code || !value) return value;
    const targetTerm = roomTbaTermKey(term);
    const aliases = roomTbaAliasMap(targetTerm);
    const original = aliases.originals?.get(roomTbaAliasKey(targetTerm, code, value));
    return normalizeText(original || value);
  }

  function canonicalSectionKey(courseCode, section, term = null) {
    return squashed(roomTbaOriginalSectionName(courseCode, section, '', term));
  }

  const normalizedSectionKey = (courseCode, section, type, term = null) =>
    `${normalizeText(courseCode)}|${canonicalSectionKey(courseCode, section, term)}|${normalizeText(type || 'LEC')}`;

  function effectiveSectionUnit(courseCode, section, type = '', term = null) {
    const value = normalizeText(section);
    if (normalizeText(type) === 'LEC') return value;
    const target = roomTbaSectionTarget(courseCode, value, type, term);
    const parent = sectionUnit(target);
    if (parent && parent !== target) return parent;
    return sectionUnit(value);
  }

  function roomTbaSectionName(courseCode, section, type = '', term = null) {
    return normalizeText(roomTbaSectionTarget(courseCode, section, type, term));
  }

  // AMIS instructor names are cached by the raw section (B1C), while the
  // planner DOM/plan may show Room TBA's dashed live alias (B-1C). Keep the
  // direct lookup and fall back to a squashed index built once per cache.
  function instructorNamesFor(term, course, section, type) {
    if (!cache?.names) return undefined;
    const direct = cache.names[data.key(term, course, section, type)];
    if (direct?.length) return direct;
    if (instructorIndexSource !== cache.names) {
      instructorIndexSource = cache.names;
      instructorIndexMap = new Map();
      for (const rawKey of Object.keys(cache.names)) {
        try {
          const parsed = JSON.parse(rawKey);
          if (!Array.isArray(parsed) || parsed.length < 4) continue;
          const list = cache.names[rawKey];
          if (!Array.isArray(list)) continue;
          const lookupKey = `${normalizeText(parsed[0])}|${squashed(parsed[1])}|${squashed(parsed[2])}|${normalizeText(parsed[3] || 'LEC')}`;
          if (!instructorIndexMap.has(lookupKey)) instructorIndexMap.set(lookupKey, list);
        } catch { /* ignore non-JSON keys */ }
      }
    }
    const original = roomTbaOriginalSectionName(course, section, type, term);
    return instructorIndexMap.get(
      `${normalizeText(term)}|${squashed(course)}|${squashed(original)}|${normalizeText(type || 'LEC')}`,
    );
  }

  // Layout helper: the planner script does not share the AMIS content script's
  // helpers, so visibility is defined here too.
  function visible(node) {
    if (!node || typeof node !== 'object') return false;
    if (node.hidden) return false;
    const rect = node.getBoundingClientRect?.();
    if (rect && rect.width <= 0 && rect.height <= 0) return false;
    try {
      const style = globalThis.getComputedStyle?.(node);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    } catch { /* detached node */ }
    return true;
  }

  // "KAS 1 / HIST 1" → both codes; "HK 12 or 13" → "HK 12", "HK 13" (never a
  // bare number such as "13").
  function expandToken(token) {
    const text = baseTextCode(token);
    if (!text) return [];
    if (text === 'GE' || text === 'ELECTIVE') return [text];
    // HK 13 is not offered, so "HK 12 or 13" means HK 12.
    if (/^HK\s*12\s*(?:or|\/)\s*13$/i.test(text)) return ['HK 12'];
    const parts = text.split(/\s*\/\s*|\s+or\s+/i).map(part => part.trim()).filter(Boolean);
    if (parts.length <= 1) return [baseTextCode(text)];
    const prefix = parts[0].split(/\s+/)[0];
    return parts
      .map(part => (/^\d/.test(part) ? baseTextCode(`${prefix} ${part}`) : baseTextCode(part)))
      .filter(code => code && !/^\d+$/.test(code) && code !== 'HK 13');
  }

  // ---- Planner undo/redo -------------------------------------------------
  // The planner keeps its schedule in localStorage, so a snapshot of that value
  // is a complete "schedule state". undoStack holds earlier states, redoStack
  // holds states the user stepped back from.
  const readPlan = () => {
    try { return globalThis.localStorage?.getItem?.(PLAN_KEY) ?? null; } catch { return null; }
  };

  function activeTermKey() {
    const slot = document.querySelector?.('[data-amis-connect]');
    return String(slot?.dataset?.term || globalThis.localStorage?.getItem?.('active-term-id') || '');
  }


  // Visible planner notifications. They live in the top-right corner, fade in
  // and fade out, and never keep the pointer from reaching the page. Errors
  // (including the logged-out warning) use a solid red surface.
  let toastTimer = null;
  let toastHideTimer = null;
  function plannerToast(message, duration = 2800, { error = false } = {}) {
    if (!message) return;
    let node = document.getElementById?.('gradesim-planner-toast');
    if (!node) {
      node = document.createElement('div');
      node.id = 'gradesim-planner-toast';
      node.setAttribute('role', 'status');
      node.setAttribute('aria-live', 'polite');
      if (node.style) {
        node.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;max-width:min(360px,calc(100vw - 32px));padding:10px 14px;border-radius:8px;border:1px solid #5c0c0e;background:#7b1113;color:#fff;font:700 13px/1.45 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.4);opacity:0;transform:translateY(-8px);transition:opacity .3s ease,transform .3s ease;pointer-events:none;';
      }
      try { (document.body || document.documentElement)?.append?.(node); } catch { /* notifications are optional */ }
    }
    try { clearTimeout(toastTimer); } catch { /* optional */ }
    try { clearTimeout(toastHideTimer); } catch { /* optional */ }
    try { node.textContent = message; } catch { /* optional */ }
    try { node.setAttribute('role', error ? 'alert' : 'status'); } catch { /* optional */ }
    if (node.style) {
      node.style.background = error ? '#b91c1c' : '#7b1113';
      node.style.borderColor = error ? '#7f1d1d' : '#5c0c0e';
      node.style.opacity = '1';
      node.style.transform = 'translateY(0)';
    }
    try {
      toastTimer = setTimeout(() => {
        if (node.style) {
          node.style.opacity = '0';
          node.style.transform = 'translateY(-8px)';
        }
        try {
          toastHideTimer = setTimeout(() => {
            if (node.style?.opacity === '0') {
              try { node.textContent = ''; } catch { /* optional */ }
            }
          }, 350);
        } catch { /* optional */ }
      }, duration);
    } catch { /* notifications are optional */ }
  }

  function showLoginRequiredNotice() {
    if (!loginRequired() || loginNoticeShown) return;
    loginNoticeShown = true;
    plannerToast(LOGIN_REQUIRED_MESSAGE, 5000, { error: true });
  }

  function saveHistory() {
    const snapshot = {
      undo: history.undo.slice(-HISTORY_LIMIT),
      redo: history.redo.slice(-HISTORY_LIMIT),
      last: history.last,
    };
    // The planner is reloaded right after Undo/Redo and a unit repair. Write
    // the history synchronously to this origin so the next page never races
    // the async chrome.storage write and starts with an empty redo stack.
    try { globalThis.localStorage?.setItem?.(HISTORY_KEY, JSON.stringify(snapshot)); } catch { /* optional */ }
    historySaveChain = historySaveChain
      .then(() => chrome.storage.local.set?.({ [HISTORY_KEY]: snapshot }))
      .catch(() => { /* history is optional */ });
    return historySaveChain;
  }

  // Schedule identity, ignoring metadata Room TBA's refreshActivePlan rewrites
  // on mount (schedule/room/title, transient stale flags) and the selected tab.
  // A metadata-only rewrite must never look like a user edit: otherwise it
  // pushes a phantom undo entry and raises "Schedule updated" on every load.
  function planStructureSignature(raw) {
    if (raw == null) return '';
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return String(raw); }
    if (!parsed || !Array.isArray(parsed.plans)) return String(raw);
    const plans = parsed.plans
      .filter(plan => Array.isArray(plan?.sections)
        && plan.sections.some(section => section && typeof section === 'object'))
      .map(plan => {
        const term = String(plan?.termId ?? '');
        const sections = plan.sections
          .filter(section => section && typeof section === 'object')
          .map(section => {
            const code = normalizeText(section.courseCode || section.course || '');
            return `${code}|${canonicalSectionKey(code, section.section, term)}|${normalizeText(section.type || 'LEC')}`;
          });
        return `${String(plan?.id ?? '')}@${term}:${sections.join(',')}`;
      });
    return plans.join('||');
  }

  function rawHash(raw) {
    const text = String(raw ?? '');
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16);
  }

  // Called after every render: a changed plan means the user moved a subject.
  function recordPlannerChange({ silent = false } = {}) {
    if (history.suspended) return;
    // Wait for the class cache: its alias map is needed to compare dashed
    // Room TBA section names (TBA-1L) with their original AMIS names (TBA1).
    if (!cacheLoaded) return;
    const current = readPlan();
    if (!history.loaded) {
      // The saved undo/redo stacks are still being read. Do not overwrite them
      // with an empty stack from the first render after a reload.
      history.ready = true;
      history.last = current;
      return;
    }
    if (!history.ready) {
      history.ready = true;
      history.last = current;
      saveHistory();
      syncHistoryButtons();
      return;
    }
    if (current === history.last) return;
    if (planStructureSignature(current) === planStructureSignature(history.last)) {
      history.last = current;
      saveHistory();
      return;
    }
    if (history.last !== null) {
      history.undo.push(history.last);
      if (history.undo.length > HISTORY_LIMIT) history.undo.shift();
    }
    history.redo.length = 0;
    history.last = current;
    saveHistory();
    syncHistoryButtons();
    if (!silent) plannerToast('Schedule updated');
  }

  function syncHistoryButtons() {
    const locked = plannerLocked() || history.suspended
      || [...connectViews].some(view => view.generating || view.preparing || view.refreshing);
    for (const view of connectViews) {
      if (!view.undoButton) continue;
      view.undoButton.disabled = locked || history.undo.length === 0;
      view.redoButton.disabled = locked || history.redo.length === 0;
      view.undoButton.setAttribute('aria-disabled', view.undoButton.disabled ? 'true' : 'false');
      view.redoButton.setAttribute('aria-disabled', view.redoButton.disabled ? 'true' : 'false');
    }
  }

  function canStepHistory(direction) {
    if (plannerLocked() || history.suspended) return false;
    if ([...connectViews].some(view => view.generating || view.preparing || view.refreshing)) return false;
    return (direction === 'undo' ? history.undo : history.redo).length > 0;
  }

  async function stepHistory(direction) {
    if (!canStepHistory(direction)) return false;
    plannerInteractedAt = 0;
    const from = direction === 'undo' ? history.undo : history.redo;
    const to = direction === 'undo' ? history.redo : history.undo;
    const current = readPlan();
    const next = from[from.length - 1];
    try { globalThis.localStorage?.setItem?.(PLAN_KEY, next); } catch { return false; }
    from.pop();
    if (current !== null) {
      to.push(current);
      if (to.length > HISTORY_LIMIT) to.shift();
    }
    history.last = next;
    syncHistoryButtons();
    plannerToast(direction === 'undo' ? 'Undid the last change' : 'Redid the last change');
    // Apply the restored snapshot to the live planner immediately. Updated
    // Room TBA builds (and deployed builds with the page-world store bridge)
    // hydrate the Svelte store in place, so Undo/Redo never reloads the frame
    // or flashes the red-grid loading screen.
    const historySaved = saveHistory();
    const synced = syncPlannerPlanInPlace();
    if (!synced) {
      // Bare old build with no in-place store bridge: still suppress the
      // red-grid loader across the fallback reload so Undo/Redo stays calm.
      notifyRoomTbaDragParent(false, 2500);
      reloadPlannerForSchedule(direction === 'undo' ? 'undo' : 'redo');
    }
    await historySaved;
    return true;
  }

  const undoPlanner = () => {
    if (!canStepHistory('undo')) return false;
    void stepHistory('undo');
    return true;
  };
  const redoPlanner = () => {
    if (!canStepHistory('redo')) return false;
    void stepHistory('redo');
    return true;
  };

  // Create a Schedule touches many sections and may clear a tab first. Keep
  // that whole action as one undo entry instead of one per pressed Add.
  function recordCreateHistory(before, after) {
    if (before == null || after == null || before === after) return;
    if (history.undo[history.undo.length - 1] !== before) {
      history.undo.push(before);
      if (history.undo.length > HISTORY_LIMIT) history.undo.shift();
    }
    history.redo.length = 0;
    history.last = after;
  }

  function beginCreateHistory() {
    if (history.suspended) return;
    plannerInteractedAt = 0;
    recordPlannerChange({ silent: true });
    history.createBefore = readPlan();
    history.suspended = true;
    syncHistoryButtons();
  }

  async function finishCreateHistory() {
    if (!history.suspended) return;
    history.suspended = false;
    const before = history.createBefore;
    history.createBefore = null;
    const after = readPlan();
    if (before != null && after != null && before !== after) recordCreateHistory(before, after);
    await saveHistory();
    syncHistoryButtons();
  }

  // ---- 2018 BSCS curriculum picker + randomized schedule -----------------
  const scheduleData = globalThis.GradeSimPlannerSchedule || null;
  let curriculumHost = null;
  const programState = { select: null, signature: '', code: '', reported: '', nativeOptions: [] };
  const PROGRAM_SESSION_KEY = 'gradesimPlannerProgram';
  const YEAR_SESSION_KEY = 'gradesimPlannerYear';
  const AUTO_RELOAD_SESSION_KEY = 'gradesimPlannerAutoReload';
  let restoreYearOnNextBind = false;
  const readSession = key => {
    try { return String(globalThis.sessionStorage?.getItem?.(key) || ''); } catch { return ''; }
  };
  const writeSession = (key, value) => {
    try {
      if (value) globalThis.sessionStorage?.setItem?.(key, value);
      else globalThis.sessionStorage?.removeItem?.(key);
    } catch { /* optional */ }
  };

  // Recent MAJ/FE picks per programme. The schedule engine is stateless, so
  // without this the same convenient section can win every Create press.
  function readRotationHistory() {
    const empty = { recent: {} };
    try {
      const raw = readSession(ROTATION_SESSION_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      const source = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed.recent : null;
      if (!source || typeof source !== 'object' || Array.isArray(source)) return empty;
      const recent = {};
      for (const [key, list] of Object.entries(source)) {
        if (!Array.isArray(list)) continue;
        const codes = list.map(baseTextCode).filter(Boolean).slice(-24);
        if (codes.length) recent[key] = codes;
      }
      return { recent };
    } catch { return empty; }
  }

  function writeRotationHistory(rotation) {
    try {
      const recent = rotation?.recent || {};
      writeSession(ROTATION_SESSION_KEY, Object.keys(recent).length
        ? JSON.stringify({ recent })
        : '');
    } catch { /* optional */ }
  }

  const plannerRotation = readRotationHistory();

  function readCustomSubjects() {
    try {
      const raw = readSession(CUSTOM_SESSION_KEY);
      const list = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(list)) return [];
      return [...new Set(list.map(baseTextCode).filter(Boolean))].slice(0, 24);
    } catch { return []; }
  }

  function writeCustomSubjects(view) {
    writeSession(CUSTOM_SESSION_KEY, view?.customSubjects?.length
      ? JSON.stringify([...new Set(view.customSubjects.map(baseTextCode).filter(Boolean))].slice(0, 24))
      : '');
  }

  function customScheduleEntry(view) {
    return {
      key: CUSTOM_KEY,
      year: 1,
      sem: '1',
      label: 'Your own schedule',
      codes: [...(view?.customSubjects || [])],
      slotInfo: new Map(),
      programCode: view?.programCode || '',
    };
  }

  function curriculumSelection(view, yearKey) {
    if (yearKey === CUSTOM_KEY) {
      const entry = customScheduleEntry(view);
      if (!entry.codes.length) return null;
      return { groups: [entry], entry };
    }
    const groups = view?.curriculumGroups || [];
    const entry = groups.find(item => item.key === yearKey);
    return entry ? { groups, entry } : null;
  }

  // Resolve a degree-programme label ("BS Computer Science") to its code.
  function programCodeFor(label) {
    const programs = globalThis.UPLB_PROGRAMS || {};
    const target = normalizeText(label);
    if (!target) return '';
    if (programs[target]) return target;
    const byName = Object.values(programs).find(item => normalizeText(item?.name) === target);
    if (byName) return normalizeText(byName.code);
    const byCode = Object.values(programs).find(item => normalizeText(item?.code) === target);
    return byCode ? normalizeText(byCode.code) : '';
  }

  // The planner's own "Your program" dropdown.
  function programSelect() {
    return [...(document.querySelectorAll?.('select') || [])].find(select => {
      if (select.closest?.('#gradesim-curriculum-host')) return false;
      return [...(select.options || [])].some(option => programCodeFor(option.textContent));
    }) || null;
  }

  // The planner renders its own course-chip list under the programme picker.
  // Hide it so the curriculum picker is the only subject list in the sidebar.
  function hideSiteCourseChips(host) {
    const scope = host?.parentElement;
    if (!scope) return;
    const isCode = text => /^[A-Z]{2,8}\s*\d{1,3}(?:\.\d{1,2})?[A-Z]?$/.test(text);
    for (const container of scope.querySelectorAll?.('div,ul,ol,section') || []) {
      if (container === host || container.contains?.(host)) continue;
      if (container.closest?.('#gradesim-curriculum-host')) continue;
      if (programState.select && container.contains?.(programState.select)) continue;
      if (container.querySelector?.('#gradesim-curriculum-host')) continue;
      const codes = [...(container.querySelectorAll?.('button,a,[role="button"]') || [])]
        .filter(element => isCode(normalizeText(element.textContent)));
      if (codes.length >= 3) {
        container.style.display = 'none';
        container.setAttribute('data-gradesim-chips-hidden', 'true');
      }
    }
  }

  function nativeProgramOptions(select) {
    return [...(select?.options || [])]
      .map(option => ({ value: option.value, text: String(option.textContent || '').trim() }))
      .filter(option => option.value && option.text);
  }

  function fallbackProgramOptions() {
    if (Array.isArray(programState.nativeOptions) && programState.nativeOptions.length) {
      return programState.nativeOptions;
    }
    const programs = globalThis.UPLB_PROGRAMS || {};
    return Object.values(programs)
      .map(program => ({
        value: normalizeText(program?.code || ''),
        text: String(program?.name || program?.code || '').trim(),
      }))
      .filter(option => option.value && option.text)
      .sort((a, b) => a.text.localeCompare(b.text));
  }

  function fillOwnProgramSelect(view, options) {
    view.programSelect.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Pick a Program';
    view.programSelect.append(placeholder);
    for (const option of options) {
      const copy = document.createElement('option');
      copy.value = option.value;
      copy.textContent = option.text;
      view.programSelect.append(copy);
    }
    if (!programState.code) programState.code = readSession(PROGRAM_SESSION_KEY);
    if (!programState.code) {
      try {
        const fromUrl = new URL(location.href).searchParams.get('program') || '';
        programState.code = programCodeFor(fromUrl);
      } catch { /* optional */ }
    }
    const chosen = programState.code
      ? [...view.programSelect.options].find(option => programCodeFor(option.textContent) === programState.code)
      : null;
    view.programSelect.value = chosen ? chosen.value : '';
    view.programCode = chosen ? programState.code : '';
    if (!chosen) programState.code = '';
    reportProgram(programState.code);
    rebuildCurriculum(view);
  }

  function bindProgramSelect(view) {
    if (!view?.programSelect) return;
    const select = programSelect();
    if (!select) {
      // Room TBA fetches its programme list asynchronously. Populate our own
      // picker immediately (cached native options, then bundled UPLB
      // programmes) so a remount never flashes blank dropdowns.
      if (!view.programFallbackReady) {
        view.programFallbackReady = true;
        fillOwnProgramSelect(view, fallbackProgramOptions());
      }
      return;
    }
    const signature = [...(select.options || [])].map(option => option.textContent).join('|');
    const ownOptions = view.programSelect.options?.length || 0;
    if (programState.select === select && programState.signature === signature && ownOptions > 1) return;
    programState.select = select;
    programState.signature = signature;
    programState.nativeOptions = nativeProgramOptions(select);
    // The planner's own select stays in the page as the value carrier, but the
    // visible control is ours so it can start on "Pick a Program".
    if (select.style) select.style.display = 'none';
    view.programSelect.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Pick a Program';
    view.programSelect.append(placeholder);
    for (const option of [...(select.options || [])]) {
      const text = String(option.textContent || '').trim();
      if (!text) continue;
      const copy = document.createElement('option');
      copy.value = option.value;
      copy.textContent = text;
      view.programSelect.append(copy);
    }
    // Keep the chosen programme across planner re-renders. A fresh tab uses
    // the extension's saved default (passed in the URL); a tab that already
    // chose something keeps its session choice. The default is only updated
    // by the background when the AMIS tab closes.
    const autoReload = readSession(AUTO_RELOAD_SESSION_KEY) === '1';
    if (autoReload) writeSession(AUTO_RELOAD_SESSION_KEY, '');
    const restoreYear = autoReload || restoreYearOnNextBind;
    restoreYearOnNextBind = false;
    if (!programState.code) programState.code = readSession(PROGRAM_SESSION_KEY);
    if (!programState.code) {
      try {
        const fromUrl = new URL(location.href).searchParams.get('program') || '';
        programState.code = programCodeFor(fromUrl);
      } catch { /* optional */ }
    }
    if (!programState.code) {
      const selected = select.selectedOptions?.[0];
      programState.code = programCodeFor(String(selected?.textContent || '').trim());
    }
    const chosen = programState.code
      ? [...view.programSelect.options].find(option => programCodeFor(option.textContent) === programState.code)
      : null;
    view.programSelect.value = chosen ? chosen.value : '';
    view.programCode = chosen ? programState.code : '';
    if (!chosen) programState.code = '';
    // Keep the planner's hidden select in step with the restored default.
    if (chosen && select.value !== chosen.value) {
      select.value = chosen.value;
      try { select.dispatchEvent(new Event('change', { bubbles: true })); } catch { /* optional */ }
    }
    reportProgram(programState.code);
    rebuildCurriculum(view, { restoreYear });
  }

  // Tell the background the programme currently shown in this AMIS tab. It is
  // only promoted to the saved default when the AMIS tab closes.
  function reportProgram(program, { force = false } = {}) {
    const code = String(program || '').trim().toUpperCase();
    if (!force && programState.reported === code) return;
    programState.reported = code;
    let embedded = false;
    try { embedded = globalThis.top !== globalThis; } catch { embedded = true; }
    try {
      chrome.runtime.sendMessage?.({ type: 'GRADESIM_REMEMBER_PROGRAM', program: code, embedded })?.catch?.(() => {});
    } catch { /* optional */ }
  }
  // A reload or tab close re-sends the last choice even if the worker restarted
  // and lost its in-memory copy.
  try { globalThis.addEventListener?.('pagehide', () => reportProgram(programState.code, { force: true })); } catch { /* optional */ }

  // Mirror the choice onto the planner's hidden select so its plan follows.
  function chooseProgram(view, option) {
    if (plannerLocked()) return;
    const select = programState.select;
    const text = String(option?.textContent || '').trim();
    programState.code = programCodeFor(text);
    view.programCode = programState.code;
    view.showAllSubjects = false;
    writeSession(PROGRAM_SESSION_KEY, programState.code);
    reportProgram(programState.code);
    writeSession(YEAR_SESSION_KEY, '');
    clearGeneratedSchedule(view);
    if (select && option) {
      select.value = option.value;
      try { select.dispatchEvent(new Event('change', { bubbles: true })); } catch { /* Optional. */ }
    }
    rebuildCurriculum(view);
    if (view.curriculumYear) writeSession(YEAR_SESSION_KEY, view.curriculumYear);
    hideSiteCourseChips(curriculumHost);
  }

  // A generated list belongs to one group. Keeping it after a programme or
  // year change lets its Add buttons inject the wrong group's sections into the
  // current plan, which is how mixed schedules and conflicts appeared.
  function clearGeneratedSchedule(view) {
    if (view?.generatedList) view.generatedList.replaceChildren();
    savedSchedule = null;
    savedScheduleCleared = true;
    try { chrome.storage.local.remove?.('plannerGeneratedSchedule'); } catch { /* optional */ }
  }

  // Rebuild the CURRICULUM dropdown from the selected programme's curriculum.
  // It stays empty until a programme has actually been chosen.
  function rebuildCurriculum(view, { restoreYear = false } = {}) {
    if (!scheduleData || !view?.curriculumSelect) return;
    const groups = view.programCode ? scheduleData.groupsForProgram(view.programCode) : [];
    const customSubjects = view.customSubjects || [];
    view.curriculumGroups = groups;
    view.curriculumSelect.replaceChildren();

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = groups.length
      ? 'Choose year and semester'
      : (view.programCode ? 'No curriculum data' : 'Select a program or add your own');
    view.curriculumSelect.append(placeholder);

    const customOption = document.createElement('option');
    customOption.value = CUSTOM_KEY;
    customOption.textContent = 'Add your own schedule';
    customOption.style.color = '#1d4ed8';
    customOption.style.fontWeight = '800';
    customOption.style.background = '#eff6ff';
    view.curriculumSelect.append(customOption);
    for (const entry of groups) {
      const option = document.createElement('option');
      option.value = entry.key;
      option.textContent = entry.label;
      view.curriculumSelect.append(option);
    }

    // Restore the remembered year/semester on every bind, including the first
    // planner open and any Room TBA remount. When the session has no explicit
    // choice, match the stored generated-schedule list so the picker never
    // starts on 1st Year — 1st Sem while the saved list says another year.
    const rememberedYear = readSession(YEAR_SESSION_KEY) || '';
    const canRestoreRemembered = rememberedYear === CUSTOM_KEY
      ? customSubjects.length > 0
      : groups.some(entry => entry.key === rememberedYear);
    const savedYearEntry = savedSchedule?.label
      ? groups.find(entry => entry.label === savedSchedule.label)
      : null;
    if (!view.curriculumYear) {
      if (canRestoreRemembered) view.curriculumYear = rememberedYear;
      else if (savedYearEntry) view.curriculumYear = savedYearEntry.key;
    }
    if (view.curriculumYear !== CUSTOM_KEY
      && !groups.some(entry => entry.key === view.curriculumYear)) {
      view.curriculumYear = canRestoreRemembered
        ? rememberedYear
        : (savedYearEntry?.key || groups[0]?.key || CUSTOM_KEY);
    }
    view.curriculumSelect.value = view.curriculumYear;
    view.curriculumSelect.style.color = '#292524';
    view.curriculumSelect.style.fontWeight = '400';
    view.curriculumSelect.disabled = plannerLocked();
    const noSelection = !groups.length && !customSubjects.length;
    const customEmpty = view.curriculumYear === CUSTOM_KEY && !customSubjects.length;
    view.createScheduleButton.disabled = plannerLocked() || noSelection || customEmpty;
    if (view.topRevealButton) view.topRevealButton.disabled = plannerLocked() || noSelection || customEmpty;
    view.curriculumAllButton.disabled = plannerLocked()
      || view.curriculumYear === CUSTOM_KEY || !groups.length;
    renderCurriculumCodes(view);
    renderCustomSchedule(view);
  }

  // The planner renders its course list in the left sidebar. The picker belongs
  // directly under the search bar, above the scrolling course list.
  function sidebarAnchor() {
    const input = plannerSearchInput();
    if (input) {
      return { node: input.closest?.('div,label,form') || input.parentElement || input, after: true };
    }
    const select = programSelect();
    if (select) {
      return { node: select.closest?.('div,section,aside,fieldset')?.parentElement || select.parentElement || select, after: false };
    }
    const label = [...(document.querySelectorAll?.('label,span,div,p,strong') || [])]
      .find(element => normalizeText(element.textContent) === 'YOUR PROGRAM');
    if (label) return { node: label.closest?.('div,section,aside')?.parentElement || label.parentElement, after: false };
    return null;
  }

  // Start both dropdowns blank so a new student is not presented with a
  // programme they never chose.

  // "Browse all courses" belongs under the grey curriculum block. The planner's
  // own control is hidden; ours forwards the click to it (or to the search box).
  function installBrowseButton(view) {
    if (!view?.browseAllButton || view.browseAllButton.dataset.ready === 'true') return;
    view.browseAllButton.dataset.ready = 'true';
    view.browseAllButton.addEventListener('click', () => {
      if (plannerLocked()) return;
      const original = [...(document.querySelectorAll?.('button,a') || [])]
        .find(element => /BROWSE ALL COURSES/i.test(normalizeText(element.textContent)) && !isOurNode(element));
      if (original) {
        original.click();
        return;
      }
      const input = plannerSearchInput();
      if (input) {
        input.focus();
        setInputValue(input, '');
      }
    });
  }

  function hideOriginalBrowseButtons() {
    for (const element of document.querySelectorAll?.('button,a') || []) {
      if (isOurNode(element)) continue;
      if (!/BROWSE ALL COURSES/i.test(normalizeText(element.textContent))) continue;
      element.style.display = 'none';
      element.setAttribute('data-gradesim-browse-hidden', 'true');
    }
  }

  // The picker now lives in the page (light DOM), so it carries its own styles.
  function ensureCurriculumStyle() {
    if (document.getElementById?.('gradesim-curriculum-style')) return;
    const style = document.createElement('style');
    style.id = 'gradesim-curriculum-style';
    style.textContent = `#gradesim-curriculum-host{max-width:100%;min-width:0}#gradesim-curriculum-host .curriculum-bar{display:flex;align-items:stretch;flex-direction:column;flex-wrap:wrap;gap:6px;width:100%;min-width:0;max-width:100%;padding:8px 10px;border:1px solid #e7e5e4;border-radius:8px;background:#fafaf9;box-sizing:border-box;font:13px/1.4 system-ui,sans-serif;overflow-wrap:anywhere;word-break:break-word}#gradesim-curriculum-host .curriculum-label{font-size:11px;font-weight:700;color:#57534e;text-transform:uppercase;letter-spacing:.04em;white-space:normal}#gradesim-curriculum-host .curriculum-row{display:flex;align-items:center;flex-wrap:wrap;gap:6px;width:100%;min-width:0;max-width:100%}#gradesim-curriculum-host .curriculum-row .curriculum-select{flex:1 1 120px;min-width:0;max-width:100%}#gradesim-curriculum-host .curriculum-btn--browse{margin-left:0}#gradesim-curriculum-host .curriculum-select{font:inherit;font-size:12px;padding:4px 6px;border:1px solid #d6d3d1;border-radius:6px;background:#fff;color:#292524;box-sizing:border-box;text-overflow:ellipsis}#gradesim-curriculum-host .curriculum-btn{font:inherit;font-size:12px;font-weight:650;color:#7b1113;background:#fff;border:1px solid #c9a9a9;border-radius:6px;padding:4px 9px;cursor:pointer;white-space:normal;overflow-wrap:anywhere;text-align:left;max-width:100%;box-sizing:border-box}#gradesim-curriculum-host .curriculum-btn:hover:not(:disabled){background:#fdf2f2}#gradesim-curriculum-host .curriculum-btn:disabled{opacity:.5;cursor:not-allowed}#gradesim-curriculum-host .curriculum-codes{display:flex;flex-wrap:wrap;gap:4px;width:100%;min-width:0}#gradesim-curriculum-host .curriculum-chip{font-size:11px;font-weight:650;color:#44403c;background:#fff;border:1px solid #d6d3d1;border-radius:999px;padding:2px 8px;white-space:normal;overflow-wrap:anywhere;cursor:pointer;max-width:100%;box-sizing:border-box}#gradesim-curriculum-host .curriculum-chip:hover:not(:disabled){border-color:#7b1113;color:#7b1113}#gradesim-curriculum-host .curriculum-chip:disabled{cursor:not-allowed;opacity:.55}#gradesim-curriculum-host .curriculum-generated{display:flex;flex-direction:column;gap:2px;width:100%;min-width:0;font-size:11px;color:#292524;overflow-wrap:anywhere}#gradesim-curriculum-host .curriculum-generated__title{font-weight:700;color:#7b1113}#gradesim-curriculum-host .curriculum-generated__row{white-space:normal;padding:2px 0;border-bottom:1px solid #e7e5e4;display:flex;align-items:center;gap:6px;justify-content:space-between}#gradesim-curriculum-host .curriculum-generated__add{font:inherit;font-size:10px;font-weight:700;color:#7b1113;background:#fff;border:1px solid #c9a9a9;border-radius:5px;padding:1px 6px;cursor:pointer;flex:0 0 auto}#gradesim-curriculum-host .curriculum-generated__add:disabled{opacity:.6;cursor:default}#gradesim-curriculum-host .curriculum-status{font-size:11px;font-weight:600;color:#166534;width:100%;white-space:normal;overflow-wrap:anywhere}`;
    (document.head || document.documentElement)?.append(style);
  }

  // The curriculum editor is mounted into Room TBA's light DOM, not the
  // toolbar's shadow root. Its styles must therefore be installed in the
  // document and scoped to our data attribute. The old shadow-root rules made
  // these controls look like plain text in the sidebar.
  function ensureCustomScheduleStyle() {
    let style = document.getElementById?.('gradesim-custom-schedule-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'gradesim-custom-schedule-style';
      (document.head || document.documentElement)?.append(style);
    }
    style.textContent = `
      [data-gradesim-curriculum="true"] *,
      [data-gradesim-curriculum="true"] *::before,
      [data-gradesim-curriculum="true"] *::after { box-sizing:border-box; }
      [data-gradesim-curriculum="true"] .curriculum-bar {
        display:flex; flex-direction:column; align-items:stretch; gap:7px;
        width:100%; min-width:0; max-width:100%; padding:9px;
        border:1px solid #e7e5e4; border-radius:9px; background:#fafaf9;
        color:#292524; font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;
        overflow-wrap:anywhere; word-break:normal;
      }
      [data-gradesim-curriculum="true"] .curriculum-row {
        display:grid; grid-template-columns:auto minmax(0,1fr); align-items:center;
        gap:7px; width:100%; min-width:0; margin:0;
      }
      [data-gradesim-curriculum="true"] .curriculum-label {
        color:#57534e; font:750 10px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif;
        letter-spacing:.045em; text-transform:uppercase; white-space:nowrap;
      }
      [data-gradesim-curriculum="true"] .curriculum-select {
        display:block; width:100%; min-width:0; max-width:100%; height:32px;
        margin:0; padding:5px 9px; border:1px solid #d6d3d1; border-radius:7px;
        background:#fff; color:#292524; font:500 12px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif;
        text-overflow:ellipsis; box-shadow:0 1px 2px #00000008;
      }
      [data-gradesim-curriculum="true"] .curriculum-select:focus {
        outline:2px solid #e7c9c9; outline-offset:1px; border-color:#a84646;
      }
      [data-gradesim-curriculum="true"] .curriculum-select option { color:#292524; background:#fff; font-weight:400; }
      [data-gradesim-curriculum="true"] .curriculum-select option[value="__custom__"] {
        color:#1d4ed8; background:#eff6ff; font-weight:800;
      }
      [data-gradesim-curriculum="true"] .curriculum-btn {
        display:flex; align-items:center; justify-content:flex-start; width:100%;
        min-width:0; min-height:32px; margin:0; padding:6px 10px;
        border:1px solid #d6baba; border-radius:7px; background:#fff;
        color:#7b1113; font:700 12px/1.25 system-ui,-apple-system,"Segoe UI",sans-serif;
        text-align:left; white-space:normal; cursor:pointer;
        box-shadow:0 1px 2px #00000005; transition:background-color .15s,border-color .15s;
      }
      [data-gradesim-curriculum="true"] .curriculum-btn:hover:not(:disabled) {
        background:#fdf2f2; border-color:#c99a9a;
      }
      [data-gradesim-curriculum="true"] .curriculum-btn:focus-visible,
      [data-gradesim-curriculum="true"] .curriculum-custom button:focus-visible,
      [data-gradesim-curriculum="true"] .curriculum-custom input:focus-visible {
        outline:2px solid #93c5fd; outline-offset:2px;
      }
      [data-gradesim-curriculum="true"] .curriculum-btn:disabled {
        opacity:.52; cursor:not-allowed; box-shadow:none;
      }
      [data-gradesim-curriculum="true"] .curriculum-btn--create {
        justify-content:center; min-height:36px; border-color:#7b1113;
        background:linear-gradient(135deg,#b45309,#7b1113); color:#fff;
        font-weight:800; letter-spacing:.01em;
      }
      [data-gradesim-curriculum="true"] .curriculum-btn--create:hover:not(:disabled) {
        background:linear-gradient(135deg,#d97706,#991b1b);
      }
      [data-gradesim-curriculum="true"] .curriculum-btn--create:disabled {
        background:#a8a29e; border-color:#a8a29e;
      }
      [data-gradesim-curriculum="true"] .curriculum-btn--browse { margin:0; }
      [data-gradesim-curriculum="true"] .curriculum-btn--mini {
        width:auto; min-height:27px; padding:4px 9px; border-radius:999px;
        background:#fff5f5; color:#991b1b; border-color:#fecaca; font-size:11px;
      }
      [data-gradesim-curriculum="true"] .curriculum-codes {
        display:flex; flex-wrap:wrap; gap:4px; width:100%; min-width:0;
      }
      [data-gradesim-curriculum="true"] .curriculum-chip {
        display:inline-flex; align-items:center; max-width:100%; margin:0;
        padding:3px 8px; border:1px solid #d6d3d1; border-radius:999px;
        background:#fff; color:#44403c; font:650 10px/1.25 system-ui,sans-serif;
        white-space:normal; overflow-wrap:anywhere; cursor:pointer;
      }
      [data-gradesim-curriculum="true"] .curriculum-chip:hover:not(:disabled) {
        border-color:#7b1113; color:#7b1113;
      }
      [data-gradesim-curriculum="true"] .curriculum-status {
        display:block; width:100%; margin:0; color:#166534;
        font:600 10px/1.35 system-ui,sans-serif; white-space:normal;
      }
      [data-gradesim-curriculum="true"] .curriculum-generated {
        display:flex; flex-direction:column; gap:3px; width:100%; min-width:0;
        color:#292524; font:11px/1.35 system-ui,sans-serif;
      }
      [data-gradesim-curriculum="true"] .curriculum-generated__title {
        margin-top:3px; color:#7b1113; font-weight:800;
      }
      [data-gradesim-curriculum="true"] .curriculum-generated__row {
        display:flex; align-items:center; justify-content:space-between; gap:6px;
        min-width:0; padding:4px 0; border-bottom:1px solid #e7e5e4;
        color:#44403c; font-size:10px; white-space:normal; overflow-wrap:anywhere;
      }
      [data-gradesim-curriculum="true"] .curriculum-generated__add {
        flex:0 0 auto; width:auto; min-height:25px; padding:3px 8px;
        border:1px solid #d6baba; border-radius:6px; background:#fff;
        color:#7b1113; font:750 10px/1 system-ui,sans-serif; cursor:pointer;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom {
        display:flex; flex-direction:column; gap:9px; width:100%; min-width:0;
        margin:1px 0 2px; padding:11px; border:1px solid #e7e5e4;
        border-radius:10px; background:#fff; color:#292524;
        box-shadow:0 2px 8px #0000000a; font:13px/1.4 system-ui,sans-serif;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom[hidden] { display:none !important; }
      [data-gradesim-curriculum="true"] .curriculum-custom__head {
        display:flex; align-items:center; gap:8px; min-width:0;
        padding-bottom:8px; border-bottom:1px solid #f5f5f4;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__head>span:first-child {
        margin-right:auto; color:#7b1113; font:800 12px/1.25 system-ui,sans-serif;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__count {
        flex:0 0 auto; padding:3px 8px; border:1px solid #e7e5e4;
        border-radius:999px; background:#fafaf9; color:#57534e;
        font:750 10px/1.2 system-ui,sans-serif; white-space:nowrap;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__addrow {
        display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:stretch;
        gap:7px; width:100%; min-width:0; margin:0;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__addbox {
        display:flex; align-items:center; min-width:0; height:36px; padding:0 9px;
        border:1px solid #d6d3d1; border-radius:8px; background:#fff;
        box-shadow:inset 0 1px 2px #00000005;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__addbox:focus-within {
        outline:2px solid #bbf7d0; border-color:#16a34a;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__addbox input {
        display:block; flex:1 1 auto; min-width:0; width:100%; height:auto; margin:0;
        padding:0; border:0; border-radius:0; outline:0; background:transparent;
        box-shadow:none; color:#292524;
        font:500 12px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__addbox input::placeholder { color:#a8a29e; }
      [data-gradesim-curriculum="true"] .curriculum-custom__add {
        display:inline-flex; align-items:center; justify-content:center; width:auto;
        min-width:58px; height:36px; margin:0; padding:0 13px;
        border:1px solid #86efac; border-radius:8px; background:#f0fdf4;
        color:#15803d; font:800 12px/1 system-ui,sans-serif; cursor:pointer;
        box-shadow:0 1px 2px #00000005;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__add:hover:not(:disabled) {
        border-color:#4ade80; background:#dcfce7; color:#166534;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__add:disabled { opacity:.48; cursor:not-allowed; }
      [data-gradesim-curriculum="true"] .curriculum-custom__rows {
        display:flex; flex-direction:column; gap:7px; width:100%; min-width:0;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__course {
        display:flex; flex-direction:column; gap:6px; width:100%; min-width:0;
        margin:0; padding:9px 10px; border:1px solid #e7e5e4;
        border-radius:9px; background:#fff; color:#292524;
        box-shadow:0 1px 2px #00000005;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__course-head {
        display:flex; align-items:center; justify-content:space-between; gap:8px;
        width:100%; min-width:0; margin:0;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__course-index {
        color:#78716c; font:italic 600 11px/1.2 system-ui,sans-serif;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__course-remove {
        display:inline-flex; align-items:center; justify-content:center; flex:0 0 auto;
        width:auto; min-width:64px; min-height:27px; margin:0; padding:4px 9px;
        border:1px solid #fecaca; border-radius:6px; background:#fff5f5;
        color:#b91c1c; font:700 10px/1 system-ui,sans-serif; cursor:pointer;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__course-remove:hover {
        border-color:#fca5a5; background:#fee2e2;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__course-body {
        display:flex; flex-direction:column; gap:2px; width:100%; min-width:0;
        margin:0; padding:0; color:#292524;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__course-body strong {
        display:block; color:#292524; font:800 12px/1.3 system-ui,sans-serif;
        overflow-wrap:anywhere;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__course-body span {
        display:block; width:100%; margin:0; color:#78716c;
        font:400 10px/1.4 system-ui,sans-serif; white-space:normal;
        overflow-wrap:anywhere; word-break:normal;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__empty {
        width:100%; margin:0; padding:10px 8px; border:1px dashed #e7e5e4;
        border-radius:8px; background:#fafaf9; color:#78716c;
        font:500 11px/1.45 system-ui,sans-serif; text-align:center;
      }
      [data-gradesim-curriculum="true"] .curriculum-custom__status {
        display:block; width:100%; min-height:16px; margin:0; padding-top:2px;
        color:#57534e; font:600 10px/1.4 system-ui,sans-serif;
        white-space:normal; overflow-wrap:anywhere;
      }
      @media(max-width:420px) {
        [data-gradesim-curriculum="true"] .curriculum-custom { padding:9px; }
        [data-gradesim-curriculum="true"] .curriculum-custom__course { padding:8px; }
      }
    `;
  }

  // Room TBA re-creates PlannerScreen whenever it accepts a live AMIS payload.
  // Drop views whose host slot left the DOM; otherwise the next render moves
  // the old curriculum bar into the new sidebar too and duplicates the program
  // and curriculum pickers.
  function pruneStaleViews() {
    let removed = false;
    for (const view of [...connectViews]) {
      if (view?.slot?.isConnected) continue;
      removed = true;
      connectViews.delete(view);
      try { view.curriculumBar?.remove?.(); } catch { /* optional */ }
      try { view.lockOverlay?.remove?.(); } catch { /* optional */ }
    }
    if (removed) {
      restoreYearOnNextBind = true;
      // A live AMIS payload remounts Room TBA's PlannerScreen. Reconcile once
      // the new view is up so compact section aliases (B1C -> B-1C) imported
      // from AMIS enrollment refs or saved in an older plan are migrated.
      pendingUnitReconcile = true;
    }
    if (curriculumHost && !curriculumHost.isConnected) curriculumHost = null;
  }

  // Move the picker into the sidebar, re-attaching it when the planner re-renders
  // the sidebar. Falls back to the toolbar surface when no anchor is found.
  function mountCurriculum(view) {
    if (!view?.curriculumBar) return;
    if (view.slot && !view.slot.isConnected) {
      try { view.curriculumBar.remove?.(); } catch { /* optional */ }
      return;
    }
    ensureCustomScheduleStyle();
    if (curriculumHost?.isConnected && view.curriculumBar.isConnected) return;
    const anchor = sidebarAnchor();
    if (!anchor) {
      if (!view.curriculumBar.isConnected) view.root.append(view.curriculumBar);
      return;
    }
    if (curriculumHost?.isConnected) {
      if (!view.curriculumBar.isConnected) curriculumHost.append(view.curriculumBar);
      return;
    }
    curriculumHost = document.createElement('div');
    curriculumHost.id = 'gradesim-curriculum-host';
    curriculumHost.setAttribute('data-gradesim-curriculum', 'true');
    if (curriculumHost.style) {
      curriculumHost.style.cssText = 'display:block;width:100%;min-width:0;margin:8px 0;box-sizing:border-box;overflow:visible;';
    }
    // Directly under the search bar, above the scrolling course list.
    if (anchor.after) anchor.node.insertAdjacentElement?.('afterend', curriculumHost);
    else anchor.node.append?.(curriculumHost);
    if (!curriculumHost.isConnected) anchor.node.append?.(curriculumHost);
    curriculumHost.append(view.curriculumBar);
    ensureCurriculumStyle();
    ensureCustomScheduleStyle();
    installBrowseButton(view);
    hideOriginalBrowseButtons();
    hideSiteCourseChips(curriculumHost);
  }

  // Replace the active plan's sections with the generated ones. Only the three
  // fields the planner and the AMIS handoff read are written, so a restore can
  // never carry stale meeting times from an unrelated course.
  // Any section already in the planner proves the schema it accepts. Reusing its
  // keys (minus identity/time fields) is what makes a written plan render.
  function sectionTemplate() {
    try {
      const parsed = JSON.parse(readPlan() || 'null');
      for (const plan of parsed?.plans || []) {
        for (const section of plan?.sections || []) {
          if (section && typeof section === 'object' && !Array.isArray(section)) return section;
        }
      }
    } catch { /* ignore */ }
    return null;
  }

  // The planner's own section schema, read from a live section:
  //   courseCode, section, type, schedule[], roomCode, courseTitle
  // `schedule` must be an array of strings: parsePlanner() drops any section
  // whose schedule is a bare string, which is why written plans never rendered.
  function plannerSectionRecord(section) {
    const schedule = (Array.isArray(section.schedule)
      ? section.schedule
      : String(section.schedule || '').split(','))
      .map(part => String(part).trim())
      .filter(Boolean);
    return {
      courseCode: normalizeText(section.courseCode),
      section: normalizeText(section.section),
      type: normalizeText(section.type || 'LEC'),
      schedule: schedule.length ? schedule : ['TBA'],
      roomCode: section.roomCode ? String(section.roomCode) : null,
      courseTitle: section.courseTitle ? String(section.courseTitle) : null,
    };
  }

  // Merge sections into the active plan for the term, creating the plan when the
  // planner has none. Returns the exact JSON the planner itself serialises.
  // `fresh` always creates a new plan: account sync gives a remote copy priority
  // for a shared plan id, so a brand-new id is the only guaranteed render.
  // `planId` targets a specific tab (the new one, or the cleared current one).
  function writePlannerSections(sections, {
    merge = true, label = '', termId = null, fresh = false, planId = null, replaceCourseCode = '',
  } = {}) {
    const termKey = String(termId || activeTermKey() || '').trim();
    const numericTerm = Number(termKey);
    let parsed;
    try { parsed = JSON.parse(readPlan() || 'null'); } catch { parsed = null; }
    if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.plans)) {
      parsed = { v: 1, plans: [], activePlanIdByTerm: {} };
    }
    if (!parsed.activePlanIdByTerm || typeof parsed.activePlanIdByTerm !== 'object') {
      parsed.activePlanIdByTerm = {};
    }
    let plan = null;
    if (planId) {
      plan = parsed.plans.find(item => item && String(item.id) === String(planId)) || null;
      // Never write across terms: the tab must belong to this planner term.
      if (plan && termKey && String(plan.termId) !== termKey) plan = null;
    }
    if (!plan && !fresh && !planId) {
      plan = parsed.plans.find(item => item && String(item.id) === String(parsed.activePlanIdByTerm[termKey]))
        || parsed.plans.find(item => item && String(item.termId) === termKey);
    }
    if (!plan) {
      if (!Number.isFinite(numericTerm) || numericTerm <= 0) return null;
      const base = label || 'Untitled Plan';
      let unique = base;
      let n = 2;
      while (parsed.plans.some(item => String(item?.termId) === termKey && item?.label === unique)) {
        unique = `${base} (${n})`;
        n += 1;
      }
      plan = {
        id: globalThis.crypto?.randomUUID?.() || `gradesim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        label: unique,
        termId: numericTerm,
        sections: [],
      };
      parsed.plans.push(plan);
    }
    const withRoomTbaAlias = section => ({
      ...section,
      section: roomTbaSectionName(section.courseCode, section.section, section.type || 'LEC', termKey),
    });
    const clean = sections.map(plannerSectionRecord)
      .map(withRoomTbaAlias)
      .filter(section => section.courseCode && section.section);
    const dedupe = list => {
      const seen = new Set();
      return list.filter(section => {
        const key = normalizedSectionKey(section?.courseCode, section?.section, section?.type || 'LEC', termKey);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    };
    // A pill swap replaces the same course (and, for HK 12, the same activity),
    // never the whole plan.
    const replaceCode = normalizeText(replaceCourseCode);
    if (replaceCode) {
      const title = clean[0]?.courseTitle || '';
      plan.sections = (Array.isArray(plan.sections) ? plan.sections : []).filter(section => {
        if (normalizeText(section?.courseCode) !== replaceCode) return true;
        if (!title) return false;
        return normalizeText(section?.courseTitle) !== normalizeText(title);
      });
    }
    const existing = (Array.isArray(plan.sections) ? plan.sections : [])
      .filter(section => section
        && typeof section === 'object'
        && Array.isArray(section.schedule)
        && section.schedule.every(part => typeof part === 'string'))
      .map(withRoomTbaAlias);
    if (!merge) {
      plan.sections = dedupe(clean);
    } else {
      const seen = new Set(existing.map(item =>
        normalizedSectionKey(item?.courseCode, item?.section, item?.type || 'LEC', termKey)));
      for (const section of clean) {
        const key = normalizedSectionKey(section.courseCode, section.section, section.type, termKey);
        if (seen.has(key)) continue;
        seen.add(key);
        existing.push(section);
      }
      plan.sections = dedupe(existing);
    }
    // The planner's parser drops a section without a string-array schedule.
    plan.sections = plan.sections.filter(section => section
      && Array.isArray(section.schedule)
      && section.schedule.every(part => typeof part === 'string'));
    parsed.activePlanIdByTerm[termKey] = plan.id;
    try { globalThis.localStorage?.setItem?.('active-term-id', termKey); } catch { /* optional */ }
    return JSON.stringify(parsed);
  }

  // Write a plan and reload the planner so its Svelte store hydrates the new
  // sections. Called only from a user-initiated create/add, never on load, so a
  // reload cannot loop.
  function persistPlannerPlan(raw) {
    if (!raw) return false;
    try { globalThis.localStorage?.setItem?.(PLAN_KEY, raw); } catch { return false; }
    return true;
  }

  function classDateLabel(classDates) {
    return (classDates || []).map(date => {
      const days = data.meetingDays(date?.date);
      const start = data.minutes(date?.start_time);
      const end = data.minutes(date?.end_time);
      if (!days.length || start == null || end == null || end <= start) return '';
      const clock = value => {
        const hour24 = Math.floor(value / 60);
        const hour = hour24 % 12 || 12;
        return `${hour}:${String(value % 60).padStart(2, '0')} ${hour24 < 12 ? 'AM' : 'PM'}`;
      };
      return `${days.map(day => day === 'TH' ? 'Th' : day).join('')} ${clock(start)}-${clock(end)}`;
    }).filter(Boolean).join(', ');
  }

  function cachePlannedSection(row) {
    const courseCode = row.course?.course_code || row.course_code;
    const type = row.type || 'LEC';
    return plannerSectionRecord({
      courseCode,
      section: roomTbaSectionName(courseCode, row.section, type, row.term_id ?? activeTermKey()),
      type,
      schedule: classDateLabel(row.class_dates),
      roomCode: row.facility_id || row.roomCode || '',
      courseTitle: row.course?.title || '',
    });
  }

  function activePlanForTerm(term) {
    try {
      const parsed = JSON.parse(readPlan() || 'null');
      if (!parsed || !Array.isArray(parsed.plans)) return null;
      const key = String(term || activeTermKey() || '');
      const activeId = parsed.activePlanIdByTerm?.[key];
      return parsed.plans.find(plan => plan && String(plan.id) === String(activeId))
        || parsed.plans.find(plan => plan && String(plan.termId) === key)
        || null;
    } catch { return null; }
  }

  function planSectionsForCode(raw, term, code) {
    try {
      const parsed = JSON.parse(raw || 'null');
      const key = String(term || '');
      const activeId = parsed?.activePlanIdByTerm?.[key];
      const plan = parsed?.plans?.find(item => item && String(item.id) === String(activeId))
        || parsed?.plans?.find(item => item && String(item.termId) === key);
      return (plan?.sections || []).filter(section => normalizeText(section.courseCode) === code);
    } catch { return []; }
  }

  // The plan before the drag/removal, so the previously chosen child is kept
  // when the new lecture is the same or its alternatives are restored.
  // Include every snapshot, not just the first non-empty one: history.last
  // can already be the post-drop lecture-only plan, while the chosen child is
  // in the undo snapshot. Returning the first snapshot alone reset a moved
  // section to the first AMIS lab (EF-1L).
  function previousPlanSections(term, code) {
    const snapshots = [history.last, ...[...history.undo].reverse()];
    const out = [];
    const seen = new Set();
    for (const raw of snapshots) {
      for (const section of planSectionsForCode(raw, term, code)) {
        const key = normalizedSectionKey(section?.courseCode, section?.section, section?.type || 'LEC', term);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(section);
      }
    }
    return out;
  }

  let repairingPlanUnits = false;

  // Cache rows by course/squashed section/type so a plan section may be
  // matched whether it still uses AMIS B1C or Room TBA's live alias B-1C.
  function planCacheRowsForTerm(term) {
    const rows = withEmbeddedParentRows(classesForTerm(term));
    const map = new Map();
    for (const row of rows) {
      const code = normalizeText(row.course?.course_code || row.course_code);
      const type = normalizeText(row.type || 'LEC');
      const rawSection = normalizeText(row.section);
      const target = roomTbaSectionTarget(code, rawSection, type, term);
      const keys = new Set([
        `${code}|${squashed(rawSection)}|${type}`,
        `${code}|${squashed(target)}|${type}`,
        `${code}|${canonicalSectionKey(code, rawSection, term)}|${type}`,
      ]);
      for (const key of keys) if (!map.has(key)) map.set(key, row);
    }
    return map;
  }

  // Room TBA's live overlay renames compact conjoined children to dashed
  // aliases (ABE 52 B1C -> B-1C, DEVC 30 UV11R -> UV1-1R) so its own parent
  // parser groups them. Any plan imported from AMIS enrollment refs or saved
  // before this update still has the undashed name; rename it in place (and
  // refresh its schedule/room from the AMIS cache) so Room TBA's refresh no
  // longer marks the child stale.
  function migrateActivePlanAliases(raw, term) {
    if (!raw) return { changed: false, reload: false, raw, plan: null, parsed: null };
    let parsed;
    try { parsed = JSON.parse(raw); } catch { return { changed: false, reload: false, raw, plan: null, parsed: null }; }
    if (!parsed || !Array.isArray(parsed.plans)) return { changed: false, reload: false, raw, plan: null, parsed: null };
    const key = String(term || activeTermKey() || '');
    const activeId = parsed.activePlanIdByTerm?.[key];
    const plan = parsed.plans.find(item => item && String(item.id) === String(activeId))
      || parsed.plans.find(item => item && String(item.termId) === key)
      || null;
    if (!plan || !Array.isArray(plan.sections) || !plan.sections.length) {
      return { changed: false, reload: false, raw, plan, parsed };
    }
    const aliases = roomTbaAliasMap(term);
    if (!aliases.size) return { changed: false, reload: false, raw, plan, parsed };
    const cacheTerm = String(cache?.term ?? term ?? '').trim();
    const rowByKey = planCacheRowsForTerm(term || cacheTerm);
    let changed = false;
    // Only an identity change (alias rename, duplicate removal) requires a
    // page reload to hydrate Room TBA's store. Refreshing a section that Room
    // TBA temporarily marked stale during its DB-only mount must not reload:
    // that reload resets the live overlay and makes the next mount stale again,
    // which was an endless reload loop on aliased CPT/recit sections.
    let reload = false;
    const seen = new Map();
    const next = [];
    for (const section of plan.sections) {
      if (!section || typeof section !== 'object') { next.push(section); continue; }
      const code = normalizeText(section.courseCode);
      const type = normalizeText(section.type || 'LEC');
      const currentName = normalizeText(section.section);
      const targetName = code && currentName
        ? normalizeText(roomTbaSectionTarget(code, currentName, type, term))
        : currentName;
      const renamed = Boolean(targetName && targetName !== currentName);
      if (renamed) {
        section.section = targetName;
        changed = true;
        reload = true;
      }
      const row = code && targetName
        ? rowByKey.get(`${code}|${squashed(targetName)}|${type}`)
        : null;
      if (row && (renamed || section.stale)) {
        const fresh = cachePlannedSection(row);
        section.courseCode = fresh.courseCode || section.courseCode;
        section.type = fresh.type || type;
        section.schedule = fresh.schedule;
        section.roomCode = fresh.roomCode;
        section.courseTitle = fresh.courseTitle || section.courseTitle || null;
        delete section.stale;
        changed = true;
      }
      const dedupeKey = normalizedSectionKey(
        section.courseCode, section.section, section.type || 'LEC', term,
      );
      if (seen.has(dedupeKey)) {
        changed = true;
        reload = true;
        const at = seen.get(dedupeKey);
        if (Boolean(next[at]?.stale) && !section.stale) next[at] = section;
        continue;
      }
      seen.set(dedupeKey, next.length);
      next.push(section);
    }
    if (!changed) return { changed: false, reload: false, raw, plan, parsed };
    plan.sections = next;
    return { changed: true, reload, raw: JSON.stringify(parsed), plan, parsed };
  }

  async function finishPlanAliasMigration(raw, term) {
    try { globalThis.localStorage?.setItem?.(PLAN_KEY, raw); } catch { return false; }
    history.last = raw;
    await saveHistory();
    debugLog('plan alias migration', { term });
    return reloadPlannerForSchedule('plan alias migration');
  }

  // Compare the plan (Room TBA's version) with AMIS's section links. Add only
  // the missing lecture/child and drop extra child alternatives; never rebuild
  // the whole plan. This is what keeps ABE 52 B + B2C together after a drag or
  // a class refresh.
  async function ensureActivePlanUnits() {
    if (repairingPlanUnits || plannerLocked()) return false;
    if ([...connectViews].some(view => view.generating || view.preparing)) return false;
    const term = activeTermKey().trim();
    if (reconcileNeedsFreshCache) {
      reconcileNeedsFreshCache = false;
      try {
        const stored = await chrome.storage.local.get('amisInstructors');
        if (stored?.amisInstructors) cache = stored.amisInstructors;
      } catch { /* optional */ }
    }
    const rawBefore = readPlan();
    const migration = migrateActivePlanAliases(rawBefore, term);
    const plan = migration.plan;
    if (!plan || !Array.isArray(plan.sections)) return false;
    let wroteMigration = false;
    if (migration.changed) {
      try { globalThis.localStorage?.setItem?.(PLAN_KEY, migration.raw); } catch { return false; }
      wroteMigration = true;
    }
    // A stale flag on an already-aliased section is Room TBA's transient
    // DB-only mount notice, not an edit. Clean the stored plan and ask Room TBA
    // to re-apply the live rows in place instead of reloading the whole frame.
    const finishSilentCleanup = async () => {
      history.last = migration.raw;
      await saveHistory();
      debugLog('plan unit cleanup', { term });
      requestLiveClassesRefresh('plan unit cleanup');
      return false;
    };
    const planned = plan.sections.filter(section => section && !section.stale);
    if (!planned.length) {
      if (!wroteMigration) return false;
      if (migration.reload) return finishPlanAliasMigration(migration.raw, term);
      return finishSilentCleanup();
    }
    const codes = new Set(planned.map(section => normalizeText(section?.courseCode)).filter(Boolean));
    const classes = classesForTerm(term).filter(row =>
      codes.has(normalizeText(row.course?.course_code || row.course_code)));
    if (!classes.length) {
      if (!wroteMigration) return false;
      if (migration.reload) return finishPlanAliasMigration(migration.raw, term);
      return finishSilentCleanup();
    }
    const rowsByCourse = new Map();
    for (const row of classes) {
      const code = normalizeText(row.course?.course_code || row.course_code);
      if (!rowsByCourse.has(code)) rowsByCourse.set(code, []);
      rowsByCourse.get(code).push(row);
    }
    const additions = [];
    const removeKeys = new Set();
    const keyOf = section => normalizedSectionKey(section.courseCode, section.section, section.type || 'LEC', term);
    const byCourse = new Map();
    for (const section of planned) {
      const code = normalizeText(section?.courseCode);
      if (!code) continue;
      if (!byCourse.has(code)) byCourse.set(code, []);
      byCourse.get(code).push(section);
    }
    for (const [code, sections] of byCourse) {
      const courseRows = withEmbeddedParentRows(rowsByCourse.get(code) || []);
      if (!courseRows.length) continue;
      const names = sectionNamesIn(courseRows);
      const cacheByKey = new Map();
      const cacheBySection = new Map();
      for (const row of courseRows) {
        const sectionKey = canonicalSectionKey(code, row.section, term);
        const type = normalizeText(row.type || 'LEC');
        if (!cacheByKey.has(`${sectionKey}|${type}`)) cacheByKey.set(`${sectionKey}|${type}`, row);
        if (!cacheBySection.has(sectionKey)) cacheBySection.set(sectionKey, row);
      }
      // AMIS's explicit parent link wins over the section-name pattern.
      const unitForRow = row => {
        const explicit = normalizeText(row?.parent?.section);
        const section = normalizeText(row?.section);
        if (explicit && explicit !== section && names.has(explicit)) return explicit;
        return resolveUnitIn(names, section, row?.type, code, term);
      };
      const lectures = sections.filter(section => (normalizeText(section.type) || 'LEC') === 'LEC');
      const children = sections.filter(section => (normalizeText(section.type) || 'LEC') !== 'LEC');
      const lecture = lectures[0] || null;
      // A child whose AMIS parent is a different lecture still needs that
      // lecture; do not leave an orphan just because another lecture exists.
      for (const child of children) {
        const childKey = canonicalSectionKey(code, child.section, term);
        const cacheChild = cacheByKey.get(`${childKey}|${normalizeText(child.type || 'LEC')}`)
          || cacheBySection.get(childKey);
        const parentSection = cacheChild ? unitForRow(cacheChild)
          : resolveUnitIn(names, child.section, child.type, code, term);
        if (!parentSection || canonicalSectionKey(code, parentSection, term) === childKey) continue;
        const parentPresent = sections.some(section =>
          (normalizeText(section.type) || 'LEC') === 'LEC'
          && canonicalSectionKey(code, section.section, term) === canonicalSectionKey(code, parentSection, term));
        if (parentPresent) continue;
        const parentRow = courseRows.find(row =>
          canonicalSectionKey(code, row.section, term) === canonicalSectionKey(code, parentSection, term)
          && (normalizeText(row.type) || 'LEC') === 'LEC');
        if (parentRow) additions.push(cachePlannedSection(parentRow));
      }
      if (!lecture && children.length) {
        // A child survived without its lecture: restore the AMIS parent.
        const child = children[0];
        const parentSection = resolveUnitIn(names, child.section, child.type, code, term);
        const parentRow = courseRows.find(row =>
          canonicalSectionKey(code, row.section, term) === canonicalSectionKey(code, parentSection, term)
          && (normalizeText(row.type) || 'LEC') === 'LEC');
        if (parentRow) additions.push(cachePlannedSection(parentRow));
        continue;
      }
      if (!lecture) continue;
      const amisChildren = courseRows.filter(row => {
        const type = normalizeText(row.type || 'LEC');
        if (type === 'LEC') return false;
        return unitForRow(row) === normalizeText(lecture.section);
      });
      if (!amisChildren.length) continue;
      const lectureKey = canonicalSectionKey(code, lecture.section, term);
      const matching = children.filter(child => {
        const childKey = canonicalSectionKey(code, child.section, term);
        const cacheChild = cacheByKey.get(`${childKey}|${normalizeText(child.type || 'LEC')}`)
          || cacheBySection.get(childKey);
        const parent = cacheChild ? unitForRow(cacheChild)
          : resolveUnitIn(names, child.section, child.type, code, term);
        return canonicalSectionKey(code, parent, term) === lectureKey;
      });
      if (!matching.length) {
        const previous = previousPlanSections(term, code);
        const previousChild = previous.find(section => (normalizeText(section.type) || 'LEC') !== 'LEC'
          && canonicalSectionKey(code, resolveUnitIn(names, section.section, section.type, code, term), term) === lectureKey);
        const chosen = previousChild
          ? amisChildren.find(row => canonicalSectionKey(code, row.section, term)
            === canonicalSectionKey(code, previousChild.section, term)
            && (normalizeText(row.type) || 'LEC') === (normalizeText(previousChild.type) || 'LEC'))
          : null;
        additions.push(cachePlannedSection(chosen || amisChildren[0]));
      } else if (matching.length > 1) {
        for (const extra of matching.slice(1)) removeKeys.add(keyOf(extra));
      }
    }
    if (!additions.length && !removeKeys.size && !wroteMigration) return false;
    repairingPlanUnits = true;
    try {
      const beforeFinal = readPlan();
      let raw = beforeFinal;
      if (additions.length) {
        raw = writePlannerSections(additions, { merge: true, termId: term }) || raw;
      }
      if (removeKeys.size && raw) {
        try {
          const parsed = JSON.parse(raw);
          const key = String(term || '');
          const activeId = parsed?.activePlanIdByTerm?.[key];
          const target = parsed.plans?.find(item => item && String(item.id) === String(activeId))
            || parsed.plans?.find(item => item && String(item.termId) === key);
          if (target && Array.isArray(target.sections)) {
            target.sections = target.sections.filter(section => !removeKeys.has(keyOf(section)));
            raw = JSON.stringify(parsed);
          }
        } catch { /* keep the additions */ }
      }
      const planChanged = Boolean(raw && raw !== beforeFinal);
      if (raw && (planChanged || migration.reload)) {
        if (planChanged) {
          try { globalThis.localStorage?.setItem?.(PLAN_KEY, raw); } catch { return false; }
        }
        history.last = raw;
        await saveHistory();
        debugLog('plan unit reconcile', { additions: additions.length, removed: removeKeys.size, aliasMigration: wroteMigration, term });
        return reloadPlannerForSchedule('plan unit reconcile');
      }
      if (wroteMigration) {
        history.last = raw;
        await saveHistory();
        debugLog('plan unit cleanup', { term });
        requestLiveClassesRefresh('plan unit cleanup');
      }
      return false;
    } finally {
      repairingPlanUnits = false;
    }
  }
  try { globalThis.gradeSimEnsurePlanUnits = ensureActivePlanUnits; } catch { /* optional */ }
  try { globalThis.gradeSimCoursesForAmis = coursesForAmis; } catch { /* optional */ }

  // A Room TBA drag replaces the whole course with the dragged offering rows.
  // Its parent rule does not recognise CPT names such as B2C, so the lecture or
  // the CPT can vanish. Wait for the drop to persist, then reconcile against
  // AMIS. The same function runs after a class refresh.
  let plannerInteractedAt = 0;
  let manualRemoveAt = 0;
  try {
    let plannerDragging = false;
    let plannerPressedLabel = null;
    // Focus loss (for example the Snipping Tool overlay) can steal pointer
    // capture mid-drag on deployed Room TBA builds, whose own drag cleanup only
    // listens for pointerup/pointercancel on the block. Dispatch a cancel on
    // the pressed block so its Svelte drag state, ghosts and long-press timer
    // clear instead of leaving stuck dashed boxes.
    const cancelStuckRoomTbaDrag = () => {
      const label = plannerPressedLabel;
      plannerPressedLabel = null;
      if (!plannerDragging && !label) return;
      plannerDragging = false;
      notifyRoomTbaDragParent(false, 900);
      if (!label?.dispatchEvent) return;
      try {
        const cancel = typeof PointerEvent === 'function'
          ? new PointerEvent('pointercancel', { bubbles: true })
          : new Event('pointercancel', { bubbles: true });
        label.dispatchEvent(cancel);
      } catch { /* optional */ }
    };
    document.addEventListener?.('pointerdown', event => {
      const label = event.target?.closest?.('.planner-block__label');
      if (!label) return;
      plannerPressedLabel = label;
      plannerDragging = true;
      plannerInteractedAt = Date.now();
      notifyRoomTbaDragParent(true);
    }, true);
    document.addEventListener?.('pointerup', () => {
      plannerPressedLabel = null;
      if (!plannerDragging) return;
      plannerDragging = false;
      notifyRoomTbaDragParent(false, 900);
      setTimeout(() => { void ensureActivePlanUnits().catch(() => {}); }, 250);
      // A slow alternative lookup can persist after the first attempt.
      setTimeout(() => { void ensureActivePlanUnits().catch(() => {}); }, 1200);
    }, false);
    document.addEventListener?.('pointercancel', () => {
      plannerPressedLabel = null;
      if (!plannerDragging) return;
      plannerDragging = false;
      notifyRoomTbaDragParent(false, 900);
    }, true);
    globalThis.window?.addEventListener?.('blur', cancelStuckRoomTbaDrag, false);
    globalThis.window?.addEventListener?.('pagehide', cancelStuckRoomTbaDrag, false);
    document.addEventListener?.('visibilitychange', () => {
      if (document.visibilityState === 'hidden') cancelStuckRoomTbaDrag();
    }, true);
    document.addEventListener?.('click', event => {
      const control = event.target?.closest?.('button, [role="button"]');
      if (!control) return;
      const label = normalizeText(control.textContent || control.getAttribute?.('aria-label') || '');
      if (label === 'REMOVE' || label.startsWith('REMOVE ')) manualRemoveAt = Date.now();
    }, true);
    // A click-to-swap may not fire a pointer drag. Watch the planner's own
    // store for a change shortly after a block interaction, but never override
    // a manual Remove.
    let lastPlanRaw = readPlan();
    setInterval(() => {
      const raw = readPlan();
      if (raw === lastPlanRaw) return;
      lastPlanRaw = raw;
      if (!plannerInteractedAt || Date.now() - plannerInteractedAt > 5000) return;
      if (manualRemoveAt && Date.now() - manualRemoveAt < 3000) return;
      setTimeout(() => { void ensureActivePlanUnits().catch(() => {}); }, 200);
    }, 500);
  } catch { /* optional */ }

  // Native Room TBA lab drags are optimistic Svelte state updates. Tell the
  // embedded AMIS dialog when a block drag is active or just settled so its
  // red-grid loading fallback never flashes over the swap.
  function notifyRoomTbaDragParent(active, cooldownMs = 0) {
    const parent = globalThis.window?.parent;
    if (!parent || parent === globalThis.window) return;
    try {
      parent.postMessage({
        type: 'ROOM_TBA_LOCAL_SWAP_ACTIVITY',
        active: Boolean(active),
        cooldownMs: Math.max(0, Number(cooldownMs) || 0),
        at: Date.now(),
      }, AMIS_ORIGIN);
    } catch { /* optional */ }
  }

  // Deployed Room TBA's ghost layer only splits alternatives that share the
  // exact same start/end slot. Overlapping but different-length alternatives
  // (for example CHEM 32.1 7L Thu 7-1, 12L Thu 10-4 and 8L Thu 1-7) would
  // otherwise stack full-width, hiding the lower ghosts from pointer hit-tests.
  // Re-lane every active ghost by its actual interval; Room TBA's own hover and
  // drop handlers still read the same [data-ghost] nodes via elementFromPoint.
  function enhanceRoomTbaGhostLanes() {
    if (document.documentElement?.dataset?.roomTbaPlanSync === '1') return;
    const ghosts = [...(document.querySelectorAll?.('.planner-ghost') || [])];
    if (!ghosts.length) return;
    const byBody = new Map();
    let order = 0;
    for (const ghost of ghosts) {
      if (!ghost || ghost.hidden) continue;
      const body = ghost.closest?.('.planner-grid__day-body');
      if (!body) continue;
      const top = parseFloat(ghost.style?.top);
      const height = parseFloat(ghost.style?.height);
      if (!Number.isFinite(top) || !Number.isFinite(height) || height <= 0) continue;
      let list = byBody.get(body);
      if (!list) {
        list = [];
        byBody.set(body, list);
      }
      list.push({ ghost, top, end: top + height, order: order++ });
    }
    for (const list of byBody.values()) {
      const sorted = [...list].sort((a, b) =>
        a.top - b.top || a.end - b.end || a.order - b.order);
      let cluster = [];
      let laneEnds = [];
      let clusterEnd = -Infinity;
      const apply = () => {
        const colCount = Math.max(1, laneEnds.length);
        for (const item of cluster) {
          const left = `calc(${(item.col / colCount) * 100}% + 1px)`;
          const width = `calc(${100 / colCount}% - 2px)`;
          if (!item.ghost.style) continue;
          if (item.ghost.style.left !== left) item.ghost.style.left = left;
          if (item.ghost.style.width !== width) item.ghost.style.width = width;
        }
        cluster = [];
        laneEnds = [];
      };
      for (const item of sorted) {
        if (item.top >= clusterEnd - 0.01) {
          apply();
          clusterEnd = -Infinity;
        }
        let lane = laneEnds.findIndex(end => end <= item.top + 0.01);
        if (lane === -1) {
          lane = laneEnds.length;
          laneEnds.push(item.end);
        } else {
          laneEnds[lane] = item.end;
        }
        item.col = lane;
        cluster.push(item);
        clusterEnd = Math.max(clusterEnd, item.end);
      }
      apply();
    }
  }
  try { globalThis.gradeSimEnhanceRoomTbaGhostLanes = enhanceRoomTbaGhostLanes; } catch { /* optional */ }

  // Newer Room TBA builds listen for `gradesim:planner-plan` and rehydrate the
  // Svelte planner store in place. Use that path when advertised so Undo/Redo,
  // alias migration, reconciles and fallback schedule writes insert instantly
  // without reloading/flashing the whole planner frame.
  function syncPlannerPlanInPlace() {
    const root = document.documentElement;
    const fixedBuild = root?.dataset?.roomTbaPlanSync === '1';
    const pageBridge = root?.getAttribute?.('data-gradesim-roomtba-plan-sync') === '1';
    if (!fixedBuild && !pageBridge) return false;
    try {
      const beforeTick = root?.getAttribute?.('data-gradesim-roomtba-plan-sync-tick') || '';
      if (typeof Event === 'function') {
        globalThis.dispatchEvent?.(new Event('gradesim:planner-plan'));
      } else {
        globalThis.dispatchEvent?.({ type: 'gradesim:planner-plan', key: PLAN_KEY });
      }
      if (fixedBuild) return true;
      return (root?.getAttribute?.('data-gradesim-roomtba-plan-sync-tick') || '') !== beforeTick;
    } catch { return false; }
  }

  function reloadPlannerForSchedule(reason) {
    const label = String(reason || '');
    if (syncPlannerPlanInPlace()) {
      debugLog('synced planner plan in place', { reason: label });
      return true;
    }
    const automatic = label === 'plan unit reconcile' || label === 'plan alias migration';
    if (automatic) {
      // Defense in depth: never let an automatic reconcile reload the same
      // resulting plan twice in a row. If Room TBA rewrites the plan back to
      // the pre-reload shape during its own mount race, a second full reload
      // would repeat that race forever.
      const planHash = rawHash(readPlan());
      const now = Date.now();
      let guard = null;
      try { guard = JSON.parse(readSession(RELOAD_GUARD_KEY) || 'null'); } catch { /* optional */ }
      if (guard && guard.reason === label && guard.planHash === planHash
        && Number(guard.at) && now >= Number(guard.at) && now - Number(guard.at) < RELOAD_GUARD_MS) {
        debugLog('planner reload suppressed', { reason: label });
        return false;
      }
      writeSession(RELOAD_GUARD_KEY, JSON.stringify({ reason: label, planHash, at: now }));
    }
    debugLog('reloading planner to show schedule', { reason: label });
    // Tell the next page load this reload was ours so the programme/year can be
    // restored. A user-initiated reload has no flag and starts fresh.
    writeSession(AUTO_RELOAD_SESSION_KEY, '1');
    try { globalThis.location?.reload?.(); } catch { return false; }
    return true;
  }

  function catalogData() {
    return typeof UPLB_CATALOG === 'object' && UPLB_CATALOG ? UPLB_CATALOG : {};
  }

  // Meeting blocks already on the active plan, used to keep a clicked subject
  // from overlapping what the student already placed.
  function currentBusyMeetings(view) {
    const courses = extractPlannedCourses(view?.slot?.dataset?.term);
    const offerings = plannerScheduleOfferings(courses, view?.slot?.dataset?.term || cache?.term);
    const busy = [];
    for (const offering of offerings) {
      for (const date of offering.class_dates || []) {
        const days = data.meetingDays(date?.date);
        const start = data.minutes(date?.start_time);
        const end = data.minutes(date?.end_time);
        if (!days.length || start == null || end == null || end <= start) continue;
        busy.push({ days, start, end });
      }
    }
    return busy;
  }

  // Busy meetings of every planned course except one offering unit, using the
  // planner's actual stored times. For HK 12, this keeps the other activities in
  // the busy set so a repaired activity cannot overlap them.
  function planBusyExcluding(term, excludedCode, excludedSection = '') {
    const code = normalizeText(excludedCode);
    const offerings = plannerScheduleOfferings(extractPlannedCourses(term), term);
    const courseOfferings = offerings.filter(offering => normalizeText(offering.course?.course_code) === code);
    const names = sectionNamesIn(courseOfferings);
    const excludedOffering = excludedSection
      ? courseOfferings.find(offering => canonicalSectionKey(code, offering.section, term)
        === canonicalSectionKey(code, excludedSection, term))
      : null;
    const unit = excludedSection
      ? resolveUnitIn(names, excludedSection, excludedOffering?.type, code, term)
      : '';
    const busy = [];
    for (const offering of offerings) {
      const offeringCode = normalizeText(offering.course?.course_code);
      if (offeringCode === code && (!unit
        || resolveUnitIn(names, offering.section, offering.type, code, term) === unit)) continue;
      for (const date of offering.class_dates || []) {
        const days = data.meetingDays(date?.date);
        const start = data.minutes(date?.start_time);
        const end = data.minutes(date?.end_time);
        if (!days.length || start == null || end == null || end <= start) continue;
        busy.push({ days, start, end });
      }
    }
    return busy;
  }

  // After the automatic add, validate the planner's actual times and switch a
  // conflicting course to a fitting section. This catches both a rare missed
  // clean leaf and a cache/planner time difference. Every conflict pair and
  // both sides are tried, so majors, HK and NSTP are repaired too.
  async function repairPlanConflicts(view, term) {
    let fixed = 0;
    const classes = classesForTerm(term);
    if (!classes.length) return { ok: false, fixed, reason: 'no-classes' };
    for (let step = 0; step < 8; step++) {
      const courses = extractPlannedCourses(term);
      const offerings = plannerScheduleOfferings(courses, term);
      const result = data.scheduleConflicts(courses, offerings, term);
      if (!result.conflicts.length) return { ok: true, fixed };
      let repaired = false;
      for (const conflict of result.conflicts.slice(0, 8)) {
        const sides = [conflict.second, conflict.first].filter(Boolean);
        for (const side of sides) {
          const courseCode = normalizeText(side.courseCode);
          if (!courseCode) continue;
          const busy = planBusyExcluding(term, courseCode, side.section);
          const picked = scheduleData.pickFittingSection(courseCode, classes, busy, Math.random, { strict: true });
          if (!picked?.length) continue;
          const child = picked.find(entry => normalizeText(entry.section)
            !== effectiveSectionUnit(courseCode, entry.section, entry.type, term)) || picked[0];
          if (!child?.section) continue;
          if (planContainsSection({ courseCode, section: child.section })) continue;
          const added = await addPlannedSection({ courseCode, section: child.section, courseTitle: child.courseTitle });
          if (!added.ok) continue;
          fixed += 1;
          repaired = true;
          await sleep(60);
          break;
        }
        if (repaired) break;
      }
      if (!repaired) return { ok: false, fixed, reason: 'no-fitting' };
    }
    return { ok: false, fixed, reason: 'still-conflicting' };
  }

  const liveClasses = () => (Array.isArray(cache?.classes) ? cache.classes : []);
  // The AMIS cache can belong to a different semester than the planner tab
  // (the AMIS page auto-refreshes its own active term). Never schedule those
  // rows into another term's plan.
  const classesForTerm = term => {
    const all = liveClasses();
    if (term == null || term === '') return all;
    const key = String(term);
    return all.filter(row => row?.term_id == null || String(row.term_id) === key);
  };

  // ---- Inserting through the planner's own UI (abstracted) ----------------
  const isOurNode = node => Boolean(node?.closest?.('#gradesim-curriculum-host'));
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function until(check, timeout = 1200, interval = 50) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      try { if (check()) return true; } catch { /* keep polling */ }
      await sleep(interval);
    }
    return false;
  }

  // Mutation-driven wait: resolves the moment the planner repaints, instead of
  // guessing with a fixed delay. This is what keeps React/Vue re-renders sane.
  function waitForMutation(check, timeout = 1500) {
    return new Promise(resolve => {
      let done = false;
      let observer = null;
      let poll = null;
      const finish = value => {
        if (done) return;
        done = true;
        try { observer?.disconnect(); } catch { /* optional */ }
        clearTimeout(poll);
        resolve(value);
      };
      const test = () => {
        try { return Boolean(check()); } catch { return false; }
      };
      if (typeof MutationObserver === 'function') {
        try {
          observer = new MutationObserver(() => { if (test()) finish(true); });
          observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
        } catch { observer = null; }
      }
      const started = Date.now();
      if (test()) return finish(true);
      const tick = () => {
        if (done) return;
        if (test()) return finish(true);
        if (Date.now() - started >= timeout) return finish(false);
        poll = setTimeout(tick, 60);
      };
      poll = setTimeout(tick, 60);
    });
  }

  // Strict Fisher-Yates shuffle, as recommended for slot selection.
  function shuffleInPlace(items, rng = Math.random) {
    for (let index = items.length - 1; index > 0; index--) {
      const swap = Math.floor(rng() * (index + 1));
      [items[index], items[swap]] = [items[swap], items[index]];
    }
    return items;
  }

  function plannerSearchInput() {
    const native = document.querySelector?.('#planner-course-search');
    if (native) return native;
    return [...(document.querySelectorAll?.('input') || [])].find(input => !isOurNode(input)
      && /SEARCH COURSES/i.test(`${input.getAttribute?.('placeholder') || ''} ${input.getAttribute?.('aria-label') || ''}`));
  }

  // The planner's own search panel (aside.course-search). Its Add controls are
  // the only ones that run togglePlan() and repaint the timetable grid.
  function courseSearchRoot() {
    return plannerSearchInput()?.closest?.('.course-search')
      || document.querySelector?.('.course-search')
      || null;
  }

  // One toggle for a panel whose cards expand and collapse. Firing click twice
  // (target.click() plus a dispatched click) added and then removed a section,
  // which is why the recommended adds never survived.
  function plainClick(target) {
    if (!target || isExportControl(target)) return false;
    try { target.click(); return true; } catch { return false; }
  }

  function setInputValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(globalThis.HTMLInputElement?.prototype || {}, 'value')?.set;
    try { if (setter) setter.call(input, value); else input.value = value; } catch { input.value = value; }
    for (const type of ['input', 'change']) {
      try { input.dispatchEvent(new Event(type, { bubbles: true })); } catch { /* ignore */ }
    }
  }

  function pressEnter(target) {
    for (const type of ['keydown', 'keypress', 'keyup']) {
      try {
        target.dispatchEvent(new KeyboardEvent(type, {
          key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
        }));
      } catch { /* ignore */ }
    }
  }

  function mouseClick(target) {
    if (isExportControl(target)) { debugLog('skipped export control', normalizeText(target?.textContent).slice(0, 40)); return; }
    try { target.click(); } catch { /* continue */ }
    for (const [type, button] of [['pointerdown', 1], ['mousedown', 1], ['pointerup', 0], ['mouseup', 0], ['click', 0]]) {
      try {
        if (type.startsWith('pointer') && typeof globalThis.PointerEvent === 'function') {
          target.dispatchEvent(new PointerEvent(type, {
            bubbles: true, cancelable: true, button, buttons: button ? 1 : 0, pointerId: 1, pointerType: 'mouse', isPrimary: true,
          }));
        } else {
          target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button, view: globalThis }));
        }
      } catch { /* ignore */ }
    }
  }

  // Keyboard activation is often the only path a framework listens to on cards.
  function activate(target) {
    if (isExportControl(target)) return;
    mouseClick(target);
    try { target.focus?.(); } catch { /* ignore */ }
    for (const key of ['Enter', ' ']) {
      for (const type of ['keydown', 'keypress', 'keyup']) {
        try {
          target.dispatchEvent(new KeyboardEvent(type, {
            key, code: key === ' ' ? 'Space' : 'Enter', keyCode: key === ' ' ? 32 : 13,
            which: key === ' ' ? 32 : 13, bubbles: true, cancelable: true,
          }));
        } catch { /* ignore */ }
      }
    }
  }

  // Several typing strategies, because a framework may ignore any single one.
  function typeSearch(input, code) {
    try { input.focus(); } catch { /* detached */ }
    setInputValue(input, '');
    setInputValue(input, code);
    if (normalizeText(input.value) !== normalizeText(code)) {
      try { input.setRangeText(code, 0, String(input.value || '').length, 'end'); } catch { /* ignore */ }
      try { input.dispatchEvent(new Event('input', { bubbles: true })); } catch { /* ignore */ }
    }
    if (normalizeText(input.value) !== normalizeText(code)) {
      try {
        input.select?.();
        document.execCommand?.('insertText', false, code);
      } catch { /* ignore */ }
    }
    if (normalizeText(input.value) !== normalizeText(code)) setInputValue(input, code);
  }

  function clickableFor(node) {
    let current = node;
    for (let depth = 0; current && depth < 5; depth++, current = current.parentElement) {
      if (current.matches?.('button,a,[role="button"],[role="option"],li')) return current;
    }
    return node;
  }

  // Suggestions that appear directly under the planner's search box. If the
  // planner filters a full-width list instead, fall back to a page-wide scan.
  function searchResults(code) {
    const input = plannerSearchInput();
    const wanted = normalizeText(code);
    const all = [...(document.querySelectorAll?.('button,a,[role="option"],li,div,span') || [])]
      .filter(node => !isOurNode(node) && visible(node) && !isExportControl(node))
      .filter(node => {
        const text = normalizeText(node.textContent);
        return text.startsWith(wanted) && text.length <= 80;
      })
      .sort((a, b) => normalizeText(a.textContent).length - normalizeText(b.textContent).length);
    const box = input?.getBoundingClientRect?.();
    if (!box) return all;
    const near = all.filter(node => {
      const rect = node.getBoundingClientRect?.();
      return rect && rect.top >= box.top - 12 && Math.abs(rect.left - box.left) < 460;
    });
    return near.length ? near : all;
  }

  // The right-hand details panel lists the sections of the selected course.
  function rightPanelNodes() {
    const width = globalThis.innerWidth || 1200;
    return [...(document.querySelectorAll?.('button,a,[role="button"],li,div,tr') || [])]
      .filter(node => !isOurNode(node) && visible(node))
      .filter(node => {
        const rect = node.getBoundingClientRect?.();
        return rect && rect.left >= width * 0.55 && rect.width < width * 0.45 && rect.height < 240;
      });
  }

  // Rank clickable section rows without depending on a strict time format.
  function sectionCandidates(code) {
    const wanted = normalizeText(code);
    const scored = [];
    for (const node of rightPanelNodes()) {
      const text = normalizeText(node.textContent);
      if (!text || text.length > 160) continue;
      let score = 0;
      if (wanted && text.includes(wanted)) score += 2;
      if (/\b(LEC|LAB|RECIT)\b/.test(text)) score += 2;
      if (/\bADD\b/.test(text)) score += 4;
      if (data.meetingsFromText(text).length) score += 2;
      if (/\b\d{1,2}(?::\d{2})?\s*-\s*\d{1,2}(?::\d{2})?\s*(?:AM|PM)\b/.test(text)) score += 2;
      if (score >= 2) scored.push({ node, score });
    }
    const innermost = scored.filter(row =>
      !scored.some(other => other !== row && row.node.contains?.(other.node)));
    return innermost.sort((a, b) => b.score - a.score).map(row => row.node);
  }

  // When a course code is given, only rows inside that course's card match so a
  // generated schedule never switches another course's section.
  function sectionRows(code) {
    const width = globalThis.innerWidth || 1200;
    const wanted = code ? normalizeText(code) : '';
    const belongs = node => {
      if (!wanted) return true;
      let current = node;
      for (let depth = 0; current && depth < 7; depth++, current = current.parentElement) {
        const text = normalizeText(current.textContent);
        if (text.length > 600) return false;
        if (text.includes(wanted)) return true;
      }
      return false;
    };
    const rows = [];
    for (const node of document.querySelectorAll?.('li,button,div,tr,section,article') || []) {
      if (isOurNode(node) || !visible(node)) continue;
      const rect = node.getBoundingClientRect?.();
      if (!rect || rect.left < width * 0.55) continue; // right panel only
      const text = normalizeText(node.textContent);
      if (!text || text.length > 200) continue;
      const meetings = data.meetingsFromText(text);
      if (!meetings.length) continue;
      if (!belongs(node)) continue;
      rows.push({ node, text, meetings });
    }
    return rows.filter(row => !rows.some(other => other !== row && row.node.contains?.(other.node)));
  }

  const rowsBusy = rows => rows.flatMap(row => row.meetings.map(meeting => {
    const days = data.meetingDays(meeting.date);
    const start = data.minutes(meeting.start_time);
    const end = data.minutes(meeting.end_time);
    return days.length && start != null && end != null ? { days, start, end } : null;
  })).filter(Boolean);

  const clashes = (meetings, busy) => meetings.some(meeting =>
    busy.some(other => meeting.days.some(day => other.days.includes(day))
      && meeting.start < other.end && other.start < meeting.end));

  // The planner ships its own "Find me a schedule" / "Use this schedule"
  // generator. Using it keeps the placement exactly in its own data model.
  function plannerButton(pattern) {
    return [...(document.querySelectorAll?.('button,a,[role="button"]') || [])]
      .find(element => !isOurNode(element) && visible(element) && pattern.test(normalizeText(element.textContent)));
  }

  function useScheduleButtons() {
    return [...(document.querySelectorAll?.('button,a,[role="button"]') || [])]
      .filter(element => !isOurNode(element) && visible(element)
        && /^USE THIS SCHEDULE$/i.test(normalizeText(element.textContent)));
  }

  function findSchedulePanel() {
    const label = [...(document.querySelectorAll?.('div,span,h1,h2,h3,h4,p,strong') || [])]
      .find(element => /^FIND ME A SCHEDULE$/i.test(normalizeText(element.textContent)) && !isOurNode(element));
    let node = label;
    for (let depth = 0; node && depth < 7; depth++, node = node.parentElement) {
      if ((node.querySelectorAll?.('button,input,select') || []).length >= 2) return node;
    }
    return label?.parentElement || null;
  }

  // Randomise the planner's own generator controls so each press explores a
  // different slice of its search space (start time, free day, lunch, walking).
  function randomizeFindControls() {
    const panel = findSchedulePanel();
    if (!panel) return;
    for (const box of panel.querySelectorAll?.('input[type="checkbox"]') || []) {
      const label = normalizeText(box.closest?.('label')?.textContent || box.parentElement?.textContent || '');
      if (!/LUNCH|WALK|FREE/i.test(label)) continue;
      if (Math.random() < 0.5) { try { box.click(); } catch { /* optional */ } }
    }
    for (const select of panel.querySelectorAll?.('select') || []) {
      const options = [...(select.options || [])];
      if (options.length < 2) continue;
      if (Math.random() < 0.7) {
        select.selectedIndex = Math.floor(Math.random() * options.length);
        try { select.dispatchEvent(new Event('change', { bubbles: true })); } catch { /* optional */ }
      }
    }
  }

  async function findScheduleThroughPlanner() {
    const find = plannerButton(/^FIND SCHEDULES?$/);
    if (!find) return { ok: false, reason: 'no-panel' };
    for (let attempt = 0; attempt < 3; attempt++) {
      randomizeFindControls();
      mouseClick(find);
      const ready = await until(() => useScheduleButtons().length > 0, 6000);
      const buttons = useScheduleButtons();
      if (ready && buttons.length) {
        // The planner lists its best combinations; take one at random.
        const chosen = buttons[Math.floor(Math.random() * buttons.length)];
        mouseClick(chosen);
        await until(() => useScheduleButtons().length === 0, 2500);
        return { ok: true, candidates: buttons.length };
      }
      await sleep(200);
    }
    return { ok: false, reason: 'no-result' };
  }

  // Type the code into the planner search and click the suggestion, exactly like
  // a student adding the course for the first time.
  async function addCourseThroughSearch(code) {
    const input = plannerSearchInput();
    if (!input) return { ok: false, reason: 'no-search' };
    typeSearch(input, code);
    let results = [];
    await waitForMutation(() => (results = searchResults(code)).length > 0, 1200);
    if (!results.length) {
      pressEnter(input);
      await waitForMutation(() => (results = searchResults(code)).length > 0, 1200);
    }
    if (!results.length) {
      try { input.focus(); } catch { /* ignore */ }
      for (const character of code) {
        try {
          input.dispatchEvent(new KeyboardEvent('keydown', { key: character, bubbles: true }));
          input.dispatchEvent(new KeyboardEvent('keyup', { key: character, bubbles: true }));
        } catch { /* ignore */ }
      }
      await waitForMutation(() => (results = searchResults(code)).length > 0, 1200);
    }
    if (!results.length) return { ok: false, reason: 'no-result' };

    // Click, then require the planner to actually show the subject. A click that
    // the framework ignores is not a placement.
    const target = clickableFor(results[0]);
    mouseClick(target);
    if (await waitForMutation(() => plannerShowsCode(code), 1200)) return { ok: true, verified: true };

    pressEnter(target);
    if (await waitForMutation(() => plannerShowsCode(code), 1200)) return { ok: true, verified: true };

    // Final attempt with a different suggestion, then with a pointer sequence.
    const alternative = results.find(node => node !== target);
    if (alternative) {
      mouseClick(clickableFor(alternative));
      if (await waitForMutation(() => plannerShowsCode(code), 1200)) return { ok: true, verified: true };
    }
    mouseClick(target);
    if (await waitForMutation(() => plannerShowsCode(code), 1500)) return { ok: true, verified: true };
    return { ok: false, reason: 'not-added' };
  }

  const EXPORT_LABEL = /ADD TO GOOGLE CALENDAR|CALENDAR|EXPORT|DOWNLOAD|SAVE IMAGE|\.ICS/i;
  function isExportControl(node) {
    const label = normalizeText(node?.textContent);
    return label.length < 40 && EXPORT_LABEL.test(label);
  }

  // The generated schedule is kept as JSON text in extension storage and parsed
  // back into objects on load. Nothing is downloaded.
  function saveGeneratedSchedule(sections, label, missing = [], overlaps = 0) {
    savedScheduleCleared = false;
    const payload = JSON.stringify({ label, at: Date.now(), sections, missing, overlaps });
    try { return chrome.storage.local.set?.({ plannerGeneratedSchedule: payload }); } catch { return null; }
  }
  let savedSchedule = null;
  let savedScheduleCleared = false;
  chrome.storage.local.get?.('plannerGeneratedSchedule').then(saved => {
    if (savedScheduleCleared) return;
    try { savedSchedule = saved?.plannerGeneratedSchedule ? JSON.parse(saved.plannerGeneratedSchedule) : null; } catch { savedSchedule = null; }
    // The stored generated list may finish loading after the first view bound.
    // Align a still-default picker to that list when no year was chosen yet.
    for (const view of connectViews) {
      if (!view?.curriculumSelect || readSession(YEAR_SESSION_KEY)) continue;
      if (!savedSchedule?.label || !Array.isArray(view.curriculumGroups) || !view.curriculumGroups.length) continue;
      const entry = view.curriculumGroups.find(item => item.label === savedSchedule.label);
      if (!entry || view.curriculumYear === entry.key) continue;
      view.curriculumYear = entry.key;
      rebuildCurriculum(view, { restoreYear: true });
    }
    // A generation that had to reload to render would otherwise lose its
    // "no live sections / unavoidable overlap" message. Show it once, then clear.
    if (savedSchedule?.missing?.length || savedSchedule?.overlaps > 0) {
      const notes = [];
      if (savedSchedule.missing?.length) notes.push(`No live sections: ${summarizeCodes(savedSchedule.missing)}`);
      if (savedSchedule.overlaps > 0) notes.push(`${savedSchedule.overlaps} unavoidable overlap${savedSchedule.overlaps === 1 ? '' : 's'}`);
      setTimeout(() => plannerToast(notes.join('. '), 6000), 1200);
      try {
        const next = { ...savedSchedule, missing: [], overlaps: 0 };
        savedSchedule = next;
        chrome.storage.local.set?.({ plannerGeneratedSchedule: JSON.stringify(next) });
      } catch { /* optional */ }
    }
  }).catch(() => { /* optional */ });

  // Pairwise comparisons persist across presses and page loads.
  chrome.storage.local.get?.('plannerPairCache').then(saved => {
    try { scheduleData?.importPairCache?.(saved?.plannerPairCache); } catch { /* optional */ }
  }).catch(() => { /* optional */ });
  function persistPairCache() {
    try { chrome.storage.local.set?.({ plannerPairCache: scheduleData?.exportPairCache?.() || [] }); } catch { /* optional */ }
  }

  // "A-1L", "AB3L", "B2C" and their lecture share one enrollment unit. Keep
  // this in amis-data.js so the planner, Apply validation and conflict repair
  // cannot drift apart.
  const sectionUnit = value => data.sectionUnit(value);
  // AMIS often lists only the child (B2C) and embeds the lecture (B) in
  // `parent`; the class refresh cache can therefore lack a top-level B row.
  // Expand those parents before comparing the plan with AMIS.
  function withEmbeddedParentRows(rows) {
    const list = Array.isArray(rows) ? rows.slice() : [];
    const seen = new Set(list.map(row => `${normalizeText(row.section)}|${normalizeText(row.type || 'LEC')}`));
    for (const row of rows || []) {
      const parent = row?.parent;
      if (!parent?.section) continue;
      if (parent.term_id != null && row?.term_id != null
        && String(parent.term_id) !== String(row.term_id)) continue;
      const section = normalizeText(parent.section);
      const type = normalizeText(parent.type || 'LEC');
      const key = `${section}|${type}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        ...parent,
        course: row.course || parent.course,
        course_code: row.course?.course_code || row.course_code,
        term_id: parent.term_id ?? row.term_id,
        section: parent.section,
        type: parent.type || 'LEC',
        class_dates: Array.isArray(parent.class_dates) ? parent.class_dates : [],
        facility_id: parent.facility_id || row.facility_id,
      });
    }
    return list;
  }

  function sectionNamesIn(sections) {
    return new Set((sections || [])
      .map(section => normalizeText(section?.section))
      .filter(Boolean));
  }
  // Resolve a child against the sections actually present in this schedule.
  // ST2R -> ST2 when ST2 is the lecture, otherwise ST; CD11C -> CD1; B2C -> B;
  // DEVC 30 UV11R -> UV1. Strip one trailing digit at a time so the digit
  // inside the lecture name is not skipped.
  function resolveUnitIn(names, section, type, courseCode = '', term = null) {
    const value = normalizeText(section);
    // A lecture is its own unit even if its name ends in digits (ST2, CD1).
    if ((normalizeText(type) || 'LEC') === 'LEC') return value;
    const mapped = courseCode ? roomTbaSectionTarget(courseCode, value, type, term) : value;
    let candidate = sectionUnit(mapped);
    while (candidate) {
      if (candidate !== value && names.has(candidate)) return candidate;
      if (!/\d$/.test(candidate)) break;
      candidate = candidate.slice(0, -1);
    }
    return sectionUnit(mapped);
  }
  function unitKeyIn(names, courseCode, section, type, term = null) {
    return `${normalizeText(courseCode)}|${resolveUnitIn(names, section, type, courseCode, term)}`;
  }

  // While a generation owns the planner, the plan tabs must not change: every
  // Add press lands in whichever tab is active. A capture listener stops the
  // planner's delegated tab clicks without altering its markup.
  let plannerTabsLocked = false;
  document.addEventListener?.('click', event => {
    if (!plannerTabsLocked) return;
    const tab = event.target?.closest?.('.planner-tab-item, .planner-tab__tools');
    if (!tab) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  function lockPlannerTabs(active) {
    plannerTabsLocked = active;
    for (const node of document.querySelectorAll?.('.planner-tab, .planner-tab__action, .planner-tab__tool--new') || []) {
      if (!node?.style) continue;
      if (active) {
        if (!node.hasAttribute?.('data-gradesim-tab-locked')) {
          node.dataset.gradesimTabPrevPointer = node.style.pointerEvents || '';
          node.setAttribute?.('data-gradesim-tab-locked', 'true');
        }
        node.style.pointerEvents = 'none';
      } else if (node.hasAttribute?.('data-gradesim-tab-locked')) {
        node.style.pointerEvents = node.dataset.gradesimTabPrevPointer || '';
        delete node.dataset.gradesimTabPrevPointer;
        node.removeAttribute?.('data-gradesim-tab-locked');
      }
    }
  }

  // Course cards under the planner's search box, matched by exact code. HK 12
  // appends its activity in parentheses, so that form is accepted too.
  function courseItemsFor(code) {
    const root = courseSearchRoot();
    const wanted = normalizeText(code);
    if (!root || !wanted) return [];
    return [...(root.querySelectorAll?.('.course-item') || [])].filter(item => {
      const text = normalizeText(item.querySelector('.course-item__code')?.textContent);
      return text === wanted || text.startsWith(`${wanted} (`);
    });
  }

  // Find the planner's own Add/Remove control for one section:
  //   #planner-course-search -> .course-item__header -> .section-row__toggle
  // The plan itself is the authority: a section already recorded there must not
  // trigger another press or a fallback reload.
  function planContainsSection(entry) {
    const code = normalizeText(entry?.courseCode);
    if (!code || !entry?.section) return false;
    const term = activeTermKey().trim() || cache?.term || null;
    const section = normalizeText(entry.section);
    const unit = effectiveSectionUnit(code, section, entry.type, term);
    const isChild = section !== unit;
    const plan = activePlanSections(null).filter(item => normalizeText(item?.courseCode) === code);
    if (isChild) {
      // The chosen child section is the key. The planner adds its lecture with
      // it; a different child means the course needs the new offering. Compare
      // canonical AMIS identities so B1C/B-1C and TBA1/TBA-1L are equal.
      const target = canonicalSectionKey(code, section, term);
      return plan.some(item => canonicalSectionKey(code, item?.section, term) === target);
    }
    const unitKey = canonicalSectionKey(code, unit, term);
    return plan.some(item =>
      canonicalSectionKey(code, effectiveSectionUnit(code, item?.section, item?.type, term), term) === unitKey);
  }

  // A child can satisfy planContainsSection for its unit while the exact
  // lecture is absent. Room TBA recognises A-1L but not a CPT such as B2C, so
  // after adding B2C the lecture B still needs a direct plan write.
  function exactPlanContains(entry) {
    const code = normalizeText(entry?.courseCode);
    const term = activeTermKey().trim() || cache?.term || null;
    const section = canonicalSectionKey(code, entry?.section, term);
    const type = normalizeText(entry?.type) || 'LEC';
    if (!code || !section) return false;
    return activePlanSections(null).some(item =>
      normalizeText(item?.courseCode) === code
      && canonicalSectionKey(code, item?.section, term) === section
      && (normalizeText(item?.type) || 'LEC') === type);
  }

  async function plannerRowFor(entry) {
    const code = normalizeText(entry.courseCode);
    const term = activeTermKey().trim() || cache?.term || null;
    const entrySection = normalizeText(entry.section);
    const entryTarget = roomTbaSectionTarget(code, entrySection, entry.type, term);
    const wanted = squashed(entryTarget);
    const entryUnit = effectiveSectionUnit(code, entrySection, entry.type, term);
    const entryIsChild = entrySection !== entryUnit;
    const input = plannerSearchInput();
    if (!input) return { ok: false, reason: 'no-search-box' };
    typeSearch(input, code);
    await waitForMutation(() => courseItemsFor(code).length > 0, 4000);
    let items = courseItemsFor(code);
    if (!items.length) return { ok: false, reason: 'no-search-result' };

    // HK 12 is one code covering many activities; match the activity title
    // loosely because AMIS and the planner word it differently.
    const looseTitle = value => normalizeText(value)
      .replace(/HUMAN KINETICS ACTIVITIES/g, '')
      .replace(/[()]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const title = looseTitle(entry.courseTitle);
    if (title && items.length > 1) {
      const titled = items.filter(item => {
        const text = looseTitle(item.querySelector('.course-item__title')?.textContent);
        return text && (text.includes(title) || title.includes(text));
      });
      if (titled.length) items = titled;
    }

    let sawRow = false;
    // No fixed 8-card cap: HK 12 has dozens of activities and the planned one
    // may sit far down the list. Every card is inspected, with a safe bound.
    for (const item of items.slice(0, 60)) {
      const header = item.querySelector('.course-item__header');
      if (header && header.getAttribute('aria-expanded') !== 'true') {
        plainClick(header);
        await waitForMutation(() => item.querySelector('.section-row'), 1200);
      }
      const rows = [...(item.querySelectorAll?.('.section-row') || [])];
      const rowText = node => normalizeText(node.querySelector('.section-row__name')?.textContent);
      const rowName = node => squashed(rowText(node));
      const exact = wanted ? rows.find(node => rowName(node) === wanted) : null;
      // AMIS labs are separate rows ("AB3L") but the planner groups them under
      // the lecture ("AB"), so a parent-section prefix is the same offering.
      const parent = wanted
        ? rows.find(node => {
          const name = rowName(node);
          return name && wanted.startsWith(name) && /^\d/.test(wanted.slice(name.length));
        })
        : null;
      // Clearing a lecture whose search card only lists lab rows: any child of
      // that unit removes the whole offering.
      const childMatch = wanted && !entryIsChild
        ? rows.find(node => squashed(effectiveSectionUnit(code, rowText(node), '', term)) === squashed(entryUnit))
        : null;
      const row = exact || parent || childMatch || (wanted ? null : rows[0]);
      if (!row) continue;
      sawRow = true;
      const toggle = row.querySelector('.section-row__toggle');
      if (toggle) return { ok: true, row, toggle };
    }
    return { ok: false, reason: sawRow ? 'row-without-toggle' : 'section-not-listed' };
  }

  // Press Add once. Success is the control's own aria-pressed state.
  async function addPlannedSection(entry) {
    if (planContainsSection(entry)) return { ok: true, verified: true, already: true };
    const found = await plannerRowFor(entry);
    if (!found.ok) return found;
    const { row, toggle } = found;
    if (toggle.getAttribute('aria-pressed') === 'true') {
      return { ok: true, verified: true, already: true };
    }
    const before = plannerBlockCount();
    if (!plainClick(toggle)) return { ok: false, reason: 'add-not-registered' };
    const isPressed = () => {
      const button = row.querySelector('.section-row__toggle') || toggle;
      return button.getAttribute('aria-pressed') === 'true'
        || /\bADDED\b/.test(normalizeText(button.textContent));
    };
    const settled = await waitForMutation(() => isPressed() || plannerBlockCount() !== before, 1500);
    return settled ? { ok: true, verified: true } : { ok: false, reason: 'add-not-registered' };
  }

  // Press the same control when it already says Added, which removes the offering.
  async function removePlannedSection(entry) {
    const found = await plannerRowFor(entry);
    if (!found.ok) return found;
    const { row, toggle } = found;
    if (toggle.getAttribute('aria-pressed') !== 'true') return { ok: true, already: true };
    const before = plannerBlockCount();
    if (!plainClick(toggle)) return { ok: false, reason: 'remove-not-registered' };
    const isUnpressed = () => {
      const button = row.querySelector('.section-row__toggle') || toggle;
      return button.getAttribute('aria-pressed') !== 'true'
        && !/\bADDED\b/.test(normalizeText(button.textContent));
    };
    const settled = await waitForMutation(() => isUnpressed() || plannerBlockCount() !== before, 1500);
    return settled ? { ok: true, verified: true } : { ok: false, reason: 'remove-not-registered' };
  }

  // Press Add for every listed section, majors first, with randomized retries:
  // a failed subject is retried from a different card order.
  async function addAllListed(view, sections) {
    // One press per offering unit: the planner's toggle adds the lecture and
    // its lab/recit together.
    const term = view?.slot?.dataset?.term || cache?.term || null;
    const units = new Map();
    const sectionNames = sectionNamesIn(sections);
    for (const section of sections) {
      const key = unitKeyIn(sectionNames, section.courseCode, section.section, section.type, term);
      const current = units.get(key);
      if (!current) {
        units.set(key, section);
        continue;
      }
      // The planner's search shows the lab/recit row, not the parent lecture.
      // Target the child component; the lecture comes with it.
      const isChild = normalizeText(section.section)
        !== effectiveSectionUnit(section.courseCode, section.section, section.type, term);
      const currentIsChild = normalizeText(current.section)
        !== effectiveSectionUnit(current.courseCode, current.section, current.type, term);
      if (isChild && !currentIsChild) units.set(key, section);
    }
    const targets = [...units.values()];
    // Units already recorded in the plan need no press. This also absorbs a
    // press whose aria signal was missed, so it cannot trigger a reload.
    let pending = targets
      .filter(section => !planContainsSection(section))
      .sort((a, b) => scheduleData.priorityOf(a.courseCode) - scheduleData.priorityOf(b.courseCode));
    const placedCount = () => targets.filter(section => planContainsSection(section)).length;
    const unplaced = [];
    for (let pass = 0; pass < 3 && pending.length; pass++) {
      const order = pass === 0 ? pending.slice() : shuffleInPlace(pending.slice(), Math.random);
      for (const section of order) {
        const result = await addPlannedSection(section);
        if (result.ok) {
          debugLog('add listed section', {
            code: section.courseCode,
            section: section.section,
            ok: true,
            method: 'planner-toggle',
            ...(result.already ? { already: true } : {}),
            pass,
            placed: placedCount(),
          });
        } else {
          debugLog('add listed section', {
            code: section.courseCode, section: section.section, ok: false, reason: result.reason, pass, placed: placedCount(),
          });
        }
        view.curriculumStatus.textContent = `Adding sections… ${placedCount()}/${targets.length}`;
        await sleep(50);
      }
      pending = pending.filter(section => !planContainsSection(section));
    }
    const remaining = targets.filter(section => !planContainsSection(section));
    for (const section of remaining) unplaced.push(`${section.courseCode} ${section.section}`);
    // Room TBA does not link every CPT name to its lecture. If the exact
    // lecture is missing, report the unit as incomplete so the caller writes
    // the full offering directly instead of leaving a CPT-only plan.
    const missingLectures = sections.filter(section =>
      normalizeText(section.type) === 'LEC' && !exactPlanContains(section));
    for (const lecture of missingLectures) {
      const label = `${lecture.courseCode} ${lecture.section}`;
      if (!unplaced.includes(label)) unplaced.push(label);
    }
    return { placed: placedCount(), unplaced };
  }

  // Small placement cache: which section row index worked for a course, so a
  // repeat press skips the failures it already paid for.
  const sectionCache = new Map();
  const cacheKey = code => `${activeTermKey()}|${normalizeText(code)}`;
  function rememberSection(code, index) {
    sectionCache.set(cacheKey(code), index);
    try { chrome.storage.local.set?.({ plannerSectionCache: Object.fromEntries(sectionCache) }); } catch { /* optional */ }
  }
  function cachedSectionIndex(code) {
    const value = sectionCache.get(cacheKey(code));
    return Number.isInteger(value) ? value : null;
  }
  chrome.storage.local.get?.('plannerSectionCache').then(saved => {
    for (const [key, value] of Object.entries(saved?.plannerSectionCache || {})) {
      if (!sectionCache.has(key) && Number.isInteger(value)) sectionCache.set(key, value);
    }
  }).catch(() => { /* optional */ });

  function logAddFailure(code) {
    try {
      console.info('[GradeSim] planner add failed', {
        code,
        searchBox: Boolean(plannerSearchInput()),
        results: searchResults(code).map(node => normalizeText(node.textContent).slice(0, 60)).slice(0, 6),
        rightPanel: rightPanelNodes().map(node => normalizeText(node.textContent).slice(0, 60)).slice(0, 10),
      });
    } catch { /* diagnostics are optional */ }
  }

  // Clicking a curriculum pill randomly places a fitting section of that subject.
  async function addSubjectToPlan(view, code) {
    if (plannerLocked() || !view) return;
    const courseCode = baseTextCode(code);
    if (!courseCode || courseCode === 'GE' || courseCode === 'ELECTIVE'
      || /^FE(?:\s*\d+)?$/.test(courseCode) || /^MAJ(?:\s*\d+)?$/.test(courseCode)) {
      view.curriculumStatus.textContent = 'Use Create a Schedule to pick GE, FE and MAJ electives.';
      return;
    }
    // The planner's own Add control is the only path that repaints its grid.
    if (plannerSearchInput()) {
      const classes = classesForTerm(view.slot?.dataset?.term || cache?.term || null);
      const picked = classes.length
        ? scheduleData.pickFittingSection(courseCode, classes, currentBusyMeetings(view), Math.random)
        : null;
      const term = view.slot?.dataset?.term || cache?.term || null;
      const child = picked?.find(entry => normalizeText(entry.section)
        !== effectiveSectionUnit(courseCode, entry.section, entry.type, term)) || picked?.[0];
      const result = await addPlannedSection({
        courseCode,
        section: child?.section || '',
        type: child?.type || '',
        courseTitle: child?.courseTitle || '',
      });
      debugLog('pill add result', {
        code: courseCode,
        ...(result.ok ? { ok: true } : { ok: false, reason: result.reason }),
      });
      if (result.ok) {
        view.curriculumStatus.textContent = `Added ${courseCode}.`;
        plannerToast(`Added ${courseCode}`);
        return;
      }
      if (!picked?.length) {
        view.curriculumStatus.textContent = `Could not press Add for ${courseCode}: ${result.reason}.`;
        return;
      }
      const raw = writePlannerSections(picked.map(entry => ({
        courseCode: entry.courseCode,
        section: entry.section,
        type: entry.type,
        schedule: entry.schedule,
        roomCode: entry.roomCode,
        courseTitle: entry.courseTitle,
      })), { merge: true, termId: view.slot?.dataset?.term || null, replaceCourseCode: courseCode });
      const wrote = persistPlannerPlan(raw);
      debugLog('pill plan write', { code: courseCode, wrote, planKeyExists: raw !== null });
      if (wrote && reloadPlannerForSchedule('pill add not pressed')) {
        view.curriculumStatus.textContent = 'Showing your schedule in the planner…';
        return;
      }
      view.curriculumStatus.textContent = `Could not press Add for ${courseCode}.`;
      return;
    }
    view.curriculumStatus.textContent = 'Open the planner search panel and try again.';
  }

  // The planner's timetable grid: the container that holds the M/T/W/Th/F
  // header cells. Blocks inside it are the only real evidence of placement.
  function gridContainer() {
    for (const node of document.querySelectorAll?.('div,table,section,main') || []) {
      const children = [...(node.children || [])];
      if (children.length < 5) continue;
      const headerLike = children.filter(child => /^(M|T|W|TH|F|MON|TUE|WED|THU|FRI)$/i.test(normalizeText(child.textContent)));
      if (headerLike.length >= 4) return node;
    }
    return null;
  }

  function classRefreshRect() {
    if (!classRefreshGrid || classRefreshGrid.isConnected === false) classRefreshGrid = gridContainer();
    const grid = classRefreshGrid;
    const rect = grid?.getBoundingClientRect?.();
    if (!rect || !rect.width || !rect.height) return null;
    const width = globalThis.innerWidth || document.documentElement?.clientWidth || 0;
    const height = globalThis.innerHeight || document.documentElement?.clientHeight || 0;
    if (rect.bottom <= 0 || rect.top >= height || rect.right <= 0 || rect.left >= width) return null;
    const top = Math.max(0, rect.top);
    const left = Math.max(0, rect.left);
    return {
      top,
      left,
      width: Math.max(0, Math.min(rect.width, width - left)),
      height: Math.max(0, Math.min(rect.height, height - top)),
    };
  }

  function updateClassRefreshOverlay() {
    if (!classRefreshOverlay) return;
    const rect = classRefreshRect();
    if (!rect) {
      classRefreshOverlay.style.display = 'none';
      return;
    }
    classRefreshOverlay.style.display = 'flex';
    classRefreshOverlay.style.top = `${rect.top}px`;
    classRefreshOverlay.style.left = `${rect.left}px`;
    classRefreshOverlay.style.width = `${rect.width}px`;
    classRefreshOverlay.style.height = `${rect.height}px`;
  }

  // The same red grid as Apply to AMIS, but limited to the timetable and with
  // a live stopwatch while the explicit class refresh runs.
  function estimateClassRefreshMs() {
    const hinted = Number(classRefreshState?.estimateMs) || 0;
    if (hinted > 0) return hinted;
    const timing = classRefreshState?.timings;
    if (timing) {
      const first = Number(timing.firstPageMs) || 0;
      const map = Number(timing.mapMs) || 0;
      const save = Number(timing.saveMs) || 0;
      const pageSize = Number(timing.pageSize) || 20000;
      const overlapFactor = pageSize > 10000 ? 0.35 : 1;
      if (first) return Math.max(1500, first + Math.round(first * overlapFactor) + map + save);
    }
    // First run: credentials + one parallel page round + mapping + storage.
    return 5000;
  }

  function nextAmisTip() {
    if (!AMIS_TIPS.length) return '';
    if (AMIS_TIPS.length === 1) return AMIS_TIPS[0];
    let index = Math.floor(Math.random() * AMIS_TIPS.length);
    if (index === classRefreshTipIndex) index = (index + 1) % AMIS_TIPS.length;
    classRefreshTipIndex = index;
    return AMIS_TIPS[index];
  }

  function startAmisTipRotation() {
    if (classRefreshTipTimer) clearInterval(classRefreshTipTimer);
    classRefreshTipTimer = setInterval(() => {
      if (!classRefreshTip) return;
      classRefreshTip.textContent = `AMIS tip: ${nextAmisTip()}`;
    }, 2000);
  }

  function startClassRefreshOverlay(term = '') {
    classRefreshStarted = Date.now();
    classRefreshEstimateMs = estimateClassRefreshMs();
    classRefreshOverlayTerm = term == null ? '' : String(term).trim();
    classRefreshGrid = gridContainer();
    if (classRefreshFinishTimer) {
      clearTimeout(classRefreshFinishTimer);
      classRefreshFinishTimer = null;
    }
    if (classRefreshOverlay) {
      if (classRefreshStopTimer) clearTimeout(classRefreshStopTimer);
      classRefreshStopTimer = setTimeout(() => stopClassRefreshOverlay(), 120000);
      const tip = classRefreshOverlay.querySelector?.('[data-gradesim-class-refresh-tip]');
      if (tip) tip.textContent = `AMIS tip: ${nextAmisTip()}`;
      classRefreshTip = tip || null;
      startAmisTipRotation();
      updateClassRefreshOverlay();
      return;
    }
    const overlay = document.createElement('div');
    overlay.setAttribute('data-gradesim-class-refresh', 'true');
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    overlay.style.cssText = 'position:fixed;z-index:2147483646;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;pointer-events:all;cursor:wait;background-color:rgba(123,17,19,.28);background-image:linear-gradient(to right,rgba(220,38,38,.5) 1px,transparent 1px),linear-gradient(to bottom,rgba(220,38,38,.5) 1px,transparent 1px);background-size:24px 24px;';
    const message = document.createElement('div');
    message.setAttribute('data-gradesim-class-refresh-message', 'true');
    message.style.cssText = 'display:flex;flex-direction:column;gap:8px;max-width:min(560px,calc(100vw - 48px));padding:18px 24px;border:2px solid #dc2626;border-radius:10px;background:#7b1113;color:#fff;font:800 16px/1.4 system-ui,sans-serif;text-align:center;box-shadow:0 10px 30px #0007;letter-spacing:.02em;';
    const title = document.createElement('div');
    title.textContent = 'Please wait, refreshing classes from AMIS';
    const tip = document.createElement('div');
    tip.setAttribute('data-gradesim-class-refresh-tip', 'true');
    tip.textContent = `AMIS tip: ${nextAmisTip()}`;
    tip.style.cssText = 'padding-top:8px;border-top:1px solid #ffffff40;font:600 13px/1.45 system-ui,sans-serif;color:#ffe4e6;letter-spacing:0;';
    message.append(title, tip);
    const timer = document.createElement('div');
    timer.setAttribute('data-gradesim-class-refresh-timer', 'true');
    timer.textContent = '⏱ 0.0s';
    timer.style.cssText = 'padding:6px 12px;border-radius:999px;background:#fff;color:#7b1113;font:700 13px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;box-shadow:0 2px 8px #0003;';
    const eta = document.createElement('div');
    eta.setAttribute('data-gradesim-class-refresh-eta', 'true');
    eta.textContent = `Estimated finish: ~${Math.max(1, Math.ceil(classRefreshEstimateMs / 1000))}s`;
    eta.style.cssText = 'padding:5px 12px;border-radius:999px;background:#fff1f2;color:#7b1113;font:600 12px/1.2 system-ui,sans-serif;box-shadow:0 2px 8px #0003;';
    overlay.append(message, timer, eta);
    (document.body || document.documentElement)?.append?.(overlay);
    classRefreshOverlay = overlay;
    classRefreshEta = eta;
    classRefreshTip = tip;
    startAmisTipRotation();
    updateClassRefreshOverlay();
    classRefreshTimer = setInterval(() => {
      updateClassRefreshOverlay();
      const elapsed = Date.now() - classRefreshStarted;
      timer.textContent = `⏱ ${(elapsed / 1000).toFixed(1)}s`;
      if (classRefreshEta && classRefreshEstimateMs > 0) {
        const remaining = classRefreshEstimateMs - elapsed;
        classRefreshEta.textContent = remaining > 0
          ? `Estimated finish: ~${Math.max(1, Math.ceil(remaining / 1000))}s`
          : 'Estimated finish: almost done…';
      }
    }, 100);
    classRefreshStopTimer = setTimeout(() => stopClassRefreshOverlay(), 120000);
  }

  function stopClassRefreshOverlay({ force = false } = {}) {
    if (!classRefreshOverlay) return;
    if (!force) {
      const remaining = classRefreshStarted + CLASS_REFRESH_MIN_MS - Date.now();
      if (remaining > 0) {
        if (!classRefreshFinishTimer) {
          classRefreshFinishTimer = setTimeout(() => {
            classRefreshFinishTimer = null;
            stopClassRefreshOverlay({ force: true });
          }, remaining);
        }
        return;
      }
    }
    if (classRefreshFinishTimer) {
      clearTimeout(classRefreshFinishTimer);
      classRefreshFinishTimer = null;
    }
    if (classRefreshTimer) clearInterval(classRefreshTimer);
    if (classRefreshStopTimer) clearTimeout(classRefreshStopTimer);
    if (classRefreshTipTimer) clearInterval(classRefreshTipTimer);
    classRefreshTimer = null;
    classRefreshStopTimer = null;
    classRefreshTipTimer = null;
    classRefreshOverlay?.remove?.();
    classRefreshOverlay = null;
    classRefreshOverlayTerm = '';
    classRefreshGrid = null;
    classRefreshEta = null;
    classRefreshTip = null;
  }

  function gridShowsCode(code) {
    const wanted = normalizeText(code);
    const grid = gridContainer();
    if (!grid || !wanted) return false;
    for (const node of grid.querySelectorAll?.('*') || []) {
      const text = normalizeText(node.textContent);
      if (text.startsWith(wanted) || text.includes(wanted)) return true;
    }
    return false;
  }

  function plannerShowsCode(code) {
    const wanted = normalizeText(code);
    if (!wanted) return false;
    if (gridShowsCode(wanted)) return true;
    for (const node of document.querySelectorAll?.('.planner-offering__course,[data-amis-instructor]') || []) {
      const text = normalizeText(node.textContent || node.getAttribute?.('data-course') || '');
      if (text === wanted) return true;
    }
    for (const node of document.querySelectorAll?.('[data-course]') || []) {
      if (normalizeText(node.getAttribute?.('data-course')) === wanted) return true;
    }
    return false;
  }

  // Any change in the number of planner blocks/cards, used to confirm a section
  // click actually reached the grid.
  function plannerBlockCount() {
    let count = 0;
    for (const selector of ['.planner-offering__part', '[data-amis-instructor]', '[data-course][data-section]']) {
      count += document.querySelectorAll?.(selector)?.length || 0;
    }
    // Grid blocks are plain positioned divs, so measure them by their code text.
    const grid = gridContainer();
    if (grid) {
      count += [...grid.querySelectorAll?.('*') || []]
        .filter(node => node.children.length === 0 && /^[A-Z]{2,8}\s?\d/.test(normalizeText(node.textContent))).length;
    }
    return count;
  }

  // Check whether the planner drew the codes. Never switches plan tabs while a
  // schedule is being generated; the active tab is only recoloured.
  async function forcePlannerRepaint(codes) {
    const list = (codes || []).filter(Boolean);
    if (!list.length || list.some(plannerShowsCode)) return true;
    try { globalThis.dispatchEvent?.(new StorageEvent('storage', { key: PLAN_KEY })); } catch { /* optional */ }
    await waitForMutation(() => list.some(plannerShowsCode), 1200);
    return list.some(plannerShowsCode);
  }

  // The active plan id for this term, straight from the planner's own storage.
  function plannerActivePlanId(view) {
    const termKey = String(view?.slot?.dataset?.term || activeTermKey() || '').trim();
    if (!termKey) return null;
    try {
      const parsed = JSON.parse(readPlan() || 'null');
      return parsed?.activePlanIdByTerm?.[termKey] || null;
    } catch { return null; }
  }

  function activePlanSections(view) {
    const termKey = String(view?.slot?.dataset?.term || activeTermKey() || '').trim();
    try {
      const parsed = JSON.parse(readPlan() || 'null');
      if (!parsed || !Array.isArray(parsed.plans)) return [];
      const activeId = parsed.activePlanIdByTerm?.[termKey];
      const plan = parsed.plans.find(item => item && String(item.id) === String(activeId))
        || parsed.plans.find(item => item && String(item.termId) === termKey)
        || null;
      return Array.isArray(plan?.sections) ? plan.sections : [];
    } catch { return []; }
  }

  // The planner's own "New plan" control creates and selects the tab.
  function plannerNewPlanButton() {
    return document.querySelector?.('.planner-tab__tool--new')
      || [...(document.querySelectorAll?.('button') || [])]
        .find(button => button.getAttribute?.('aria-label') === 'New plan')
      || null;
  }

  async function createNewPlanTab(view) {
    const before = plannerActivePlanId(view);
    const button = plannerNewPlanButton();
    if (!button) return { ok: false, reason: 'no-new-plan-button' };
    plainClick(button);
    const created = await waitForMutation(() => plannerActivePlanId(view) !== before, 1800);
    if (!created) return { ok: false, reason: 'new-plan-not-created' };
    const planId = plannerActivePlanId(view);
    await sleep(60);
    debugLog('new plan tab', { planId, before });
    return { ok: true, planId };
  }

  // Remove every offering from the current tab, using the planner's own Remove
  // controls first and the search panel's Added toggle as a fallback.
  async function clearCurrentPlan(view) {
    let removed = 0;
    for (let i = 0; i < 40; i++) {
      const buttons = [...(document.querySelectorAll?.('.planner-offering__remove') || [])];
      if (!buttons.length) break;
      const before = buttons.length;
      plainClick(buttons[0]);
      const gone = await waitForMutation(() => (document.querySelectorAll?.('.planner-offering__remove') || []).length < before, 1200);
      if (!gone) break;
      removed += 1;
      await sleep(40);
    }
    let remaining = activePlanSections(view);
    for (const section of remaining.slice(0, 20)) {
      const result = await removePlannedSection(section);
      if (result.ok) removed += 1;
      await sleep(40);
    }
    remaining = activePlanSections(view);
    debugLog('clear current plan', { removed, remaining: remaining.length });
    return { ok: remaining.length === 0, removed, remaining: remaining.length };
  }

  function summarizeCodes(list) {
    const unique = [...new Set((list || []).map(item => String(item || '').trim()).filter(Boolean))];
    if (!unique.length) return '';
    return unique.length > 4
      ? `${unique.slice(0, 4).join(', ')} +${unique.length - 4} more`
      : unique.join(', ');
  }

  function closeCreatePrompt(view) {
    if (!view?.createPrompt) return;
    try { view.createPrompt.remove(); } catch { /* optional */ }
    view.createPrompt = null;
  }

  // Asked before every generation: keep existing plans and add a tab, or replace
  // everything already in the current tab.
  function requestCreateSchedule(view, yearKey, { reveal = false } = {}) {
    if (!view || plannerLocked()) return;
    if (view.generating || view.preparing) return;
    if (!yearKey) {
      view.curriculumStatus.textContent = 'Choose a year/semester first.';
      return;
    }
    if (yearKey === CUSTOM_KEY && !view.customSubjects.length) {
      view.curriculumStatus.textContent = 'Add at least one subject to your custom schedule first.';
      renderCustomSchedule(view);
      return;
    }
    if (reveal) primeRevealSound();
    writeSession(YEAR_SESSION_KEY, yearKey);
    if (view.createPrompt && !view.createPrompt.isConnected) view.createPrompt = null;
    if (view.createPrompt) return;
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('data-gradesim-create-prompt', 'true');
    const card = document.createElement('div');
    card.className = 'modal-card';
    const title = document.createElement('h2');
    title.className = 'modal-title';
    title.id = `gradesim-create-title-${Date.now()}`;
    title.textContent = reveal ? 'Predict your next semester schedule' : 'Create a schedule';
    backdrop.setAttribute('aria-labelledby', title.id);
    const body = document.createElement('p');
    body.className = 'modal-body';
    if (reveal) {
      const warning = document.createElement('div');
      warning.className = 'create-warning';
      const warningTitle = document.createElement('strong');
      warningTitle.textContent = 'WARNING !';
      const warningText = document.createElement('div');
      const emphasis = document.createElement('em');
      emphasis.textContent = 'schedule';
      warningText.append(
        'This will be the ', emphasis,
        " you'll get next semester. This will be your fate and destiny",
      );
      warning.append(warningTitle, warningText);
      body.append(warning);
    } else {
      body.textContent = 'Put the new schedule in a new plan tab, or remove everything already in this tab and replace it?';
    }
    const actions = document.createElement('div');
    actions.className = 'modal-actions';

    const freshButton = document.createElement('button');
    freshButton.type = 'button';
    freshButton.className = 'modal-btn modal-btn--confirm';
    freshButton.textContent = 'New plan tab';

    const replaceButton = document.createElement('button');
    replaceButton.type = 'button';
    replaceButton.className = 'modal-btn modal-btn--danger';
    replaceButton.textContent = 'Replace this tab';

    const cancelButton = document.createElement('button');
    cancelButton.type = 'button';
    cancelButton.className = 'modal-btn modal-btn--cancel';
    cancelButton.textContent = 'Cancel';

    actions.append(freshButton, replaceButton, cancelButton);
    card.append(title, body, actions);
    backdrop.append(card);
    view.root.append(backdrop);
    view.createPrompt = backdrop;
    syncPlannerBusyState();

    const cancel = () => {
      closeCreatePrompt(view);
      view.curriculumStatus.textContent = 'Schedule creation cancelled.';
      syncPlannerBusyState();
    };
    let promptBusy = false;
    const lockPrompt = () => {
      if (promptBusy) return false;
      promptBusy = true;
      freshButton.disabled = true;
      replaceButton.disabled = true;
      cancelButton.disabled = true;
      return true;
    };
    cancelButton.addEventListener('click', cancel);
    backdrop.addEventListener('click', event => { if (event.target === backdrop) cancel(); });
    backdrop.addEventListener('keydown', event => { if (event.key === 'Escape') cancel(); });

    freshButton.addEventListener('click', async () => {
      if (!lockPrompt()) return;
      closeCreatePrompt(view);
      view.preparing = true;
      syncLockState();
      try {
        view.curriculumStatus.textContent = 'Creating a new plan tab…';
        const created = await createNewPlanTab(view);
        if (!created.ok) {
          view.curriculumStatus.textContent = 'Could not create a new plan tab in the planner.';
          return;
        }
        beginCreateHistory();
        await createYearSchedule(view, yearKey, { planId: created.planId, reveal });
      } finally {
        await finishCreateHistory();
        view.preparing = false;
        syncLockState();
        syncHistoryButtons();
      }
    });

    replaceButton.addEventListener('click', async () => {
      if (!lockPrompt()) return;
      closeCreatePrompt(view);
      view.preparing = true;
      lockPlannerTabs(true);
      syncLockState();
      try {
        view.curriculumStatus.textContent = 'Clearing this plan tab…';
        beginCreateHistory();
        const targetPlanId = plannerActivePlanId(view);
        const cleared = await clearCurrentPlan(view);
        if (!cleared.ok) {
          view.curriculumStatus.textContent = `Could not clear this tab (${cleared.remaining} section${cleared.remaining === 1 ? '' : 's'} left). Remove them with the planner's Remove buttons.`;
          return;
        }
        if (targetPlanId && plannerActivePlanId(view) !== targetPlanId) {
          view.curriculumStatus.textContent = 'The plan tab changed while clearing. Try again.';
          return;
        }
        await createYearSchedule(view, yearKey, { planId: targetPlanId || plannerActivePlanId(view), reveal });
      } finally {
        await finishCreateHistory();
        view.preparing = false;
        lockPlannerTabs(false);
        syncLockState();
        syncHistoryButtons();
      }
    });

    try { freshButton.focus(); } catch { /* optional */ }
  }

  // Create a Schedule: build from the AMIS section list, then press the
  // planner's own Add controls so the grid updates exactly like a normal add.
  async function createYearSchedule(view, yearKey, { planId = null, reveal = false } = {}) {
    if (plannerLocked() || !view || view.generating) return;
    const selection = curriculumSelection(view, yearKey);
    if (!selection) {
      view.curriculumStatus.textContent = yearKey === CUSTOM_KEY
        ? 'Add at least one subject to your custom schedule first.'
        : 'Choose a programme and year/semester first.';
      return;
    }
    const { groups, entry } = selection;
    view.generating = true;
    syncPlannerBusyState();
    lockPlannerTabs(true);
    view.curriculumStatus.textContent = reveal ? 'Summoning your schedule…' : 'Building a schedule…';
    markGenerating(true);
    if (reveal) startRevealSuspense(view, entry);
    debugLog('create schedule start', {
      yearKey, program: view.programCode, method: 'tree', planId: planId || 'active', reveal,
    });
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (reveal) {
        await new Promise(resolve => {
          if (typeof globalThis.requestAnimationFrame === 'function') {
            globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve));
          } else {
            setTimeout(resolve, 32);
          }
        });
      }
      // The press is the trigger, not a gate: the plan is built from the cache
      // immediately and a stale list is refreshed silently afterwards.
      const term = view.slot?.dataset?.term || cache?.term || null;
      const cached = classesForTerm(term);
      const cacheMatches = cache && term != null && String(cache.term) === String(term);
      const cacheAge = cacheMatches ? Date.now() - Number(cache.fetchedAt || 0) : Infinity;
      if (term != null && cached.length && cacheAge > CLASS_REFRESH_AFTER_CREATE_MS) {
        debugLog('silent class refresh scheduled', { term, ageMs: cacheAge });
        setTimeout(() => { void silentRefreshClasses(term); }, 0);
      }
      const result = await createYearScheduleFromData(view, yearKey, entry, groups, { planId, reveal });
      if (!reveal) return;
      if (!result?.ok) {
        view.curriculumStatus.textContent = result?.message || 'Could not build a schedule for the reveal.';
        return;
      }
      const payload = {
        ...result,
        headline: REVEAL_HEADLINE,
        at: Date.now(),
      };
      writeRevealSession(payload);
      setRevealStatus('Locking in sections…');
      const committed = await commitBuiltSchedule(view, entry, result.built, result.missing, result.overlaps, { planId });
      if (committed?.reloaded) return;
      await finishRevealSuspense();
      if (!committed?.ok) {
        view.curriculumStatus.textContent = committed?.message || 'The schedule was built but could not be shown in the planner.';
        clearRevealSession();
        return;
      }
      clearRevealSession();
      showRevealModal(view, payload);
    } catch (error) {
      clearRevealSession();
      try { console.info('[GradeSim] create schedule failed', error); } catch { /* logging is optional */ }
      view.curriculumStatus.textContent = error?.message || 'Could not create a schedule. Try again.';
    } finally {
      stopRevealSuspense();
      await finishCreateHistory();
      view.generating = false;
      lockPlannerTabs(false);
      markGenerating(false);
      syncLockState();
      syncHistoryButtons();
    }
  }

  function showRefreshState(statusEl, requestedAt = 0) {
    const state = classRefreshState;
    if (!statusEl || !state || state.state === 'refreshing') return false;
    // A previous refresh's result must not overwrite a new request.
    if (requestedAt && Number(state.at || 0) < requestedAt) return false;
    const took = Number(state.ms);
    statusEl.textContent = state.state === 'done'
      ? `Updated on this device${state.count ? ` (${state.count} classes)` : ''}${took > 0 ? ` in ${(took / 1000).toFixed(1)}s` : ''}.`
      : (state.error || 'Refresh failed.');
    return true;
  }

  // Ask the background for a fresh AMIS class list, then wait for the cache to
  // fill. The fetch and mapping run off the page; this is only a short poll.
  async function refreshClasses(view) {
    let storedTerm = '';
    try { storedTerm = globalThis.localStorage?.getItem?.('active-term-id') || ''; } catch { /* optional */ }
    const term = view?.slot?.dataset?.term || cache?.term || storedTerm || null;
    if (!term) {
      return { ok: false, reason: 'Could not determine the planner term. Choose the term in Room TBA, then try Add again.' };
    }
    const ready = () => classesForTerm(term).length > 0;
    const started = Date.now();
    let result = null;
    view.curriculumStatus.textContent = 'Refreshing classes from AMIS…';
    startClassRefreshOverlay(term);
    try {
      try {
        result = await chrome.runtime.sendMessage({ type: 'AMIS_INSTRUCTORS_REFRESH', term, wait: true });
        debugLog('refresh classes response', {
          ok: Boolean(result?.ok),
          reason: result?.ok ? 'updated' : (result?.error || 'unknown'),
          ms: result?.ms ?? null,
        });
      } catch (error) {
        result = { ok: false, error: error?.message || 'message failed' };
        debugLog('refresh classes response', { ok: false, reason: error?.message || 'message failed' });
      }
      // The background writes the cache before replying; sync it directly when
      // the storage event has not reached this frame yet.
      if (result?.ok && !ready()) {
        try {
          const stored = await chrome.storage.local.get('amisInstructors');
          if (stored?.amisInstructors) cache = stored.amisInstructors;
        } catch { /* optional */ }
      }
      if (ready()) return { ok: true, reason: 'updated' };
      if (!result?.ok) return { ok: false, reason: result?.error || 'AMIS classes for this term did not arrive; open AMIS on that term and log in.' };
      while (Date.now() - started < 3000) {
        if (ready()) return { ok: true, reason: 'updated' };
        await sleep(50);
      }
      return { ok: false, reason: result?.error || 'AMIS classes for this term did not arrive; open AMIS on that term and log in.' };
    } finally {
      stopClassRefreshOverlay();
    }
  }

  // Post-Create recache: no status text, no waiting, no toast. The background
  // writes the new cache; the planner's storage listener swaps it in.
  async function silentRefreshClasses(term) {
    try {
      const result = await chrome.runtime.sendMessage({ type: 'AMIS_INSTRUCTORS_REFRESH', term, wait: true });
      debugLog('silent class refresh finished', {
        ok: Boolean(result?.ok),
        reason: result?.ok ? 'updated' : (result?.error || 'unknown'),
        ms: result?.ms ?? null,
      });
    } catch (error) {
      debugLog('silent class refresh failed', { reason: error?.message || 'message failed' });
    }
  }

  // Fallback: build from the AMIS class list and write the plan directly.
  async function createYearScheduleFromData(view, yearKey, entry, groups, { planId = null, reveal = false } = {}) {
    const plannerTerm = view.slot?.dataset?.term || cache?.term || null;
    // The initial chrome.storage read may still be in flight on a fast press.
    if (!liveClasses().length && cacheReady) await cacheReady;
    let classes = classesForTerm(plannerTerm);
    debugLog('data engine start', {
      yearKey,
      liveClasses: classes.length,
      cacheTerm: cache?.term ?? null,
      plannerTerm,
      groups: groups.length,
    });
    if (!classes.length) {
      debugLog('no classes for this planner term; refreshing automatically', { yearKey, plannerTerm });
      view.curriculumStatus.textContent = 'Refreshing classes from AMIS…';
      const refreshed = await refreshClasses(view);
      debugLog('refresh classes finished', { ok: refreshed.ok, reason: refreshed.reason });
      classes = classesForTerm(plannerTerm);
      if (!classes.length) {
        view.curriculumStatus.textContent = refreshed.reason;
        return;
      }
      debugLog('classes arrived', { liveClasses: classes.length, plannerTerm });
    }
    const excludeCodes = new Set(groups.flatMap(group => group.codes.map(normalizeText)));
    const METHODS = [
      { name: 'Method 0 (pairwise lookahead, cached)', engine: 'pairwise', ordering: 'random', allowOverlaps: false },
      { name: 'Method 1 (randomized BFS)', strategy: 'bfs', ordering: 'random', allowOverlaps: false },
      { name: 'Method 2 (randomized DFS)', strategy: 'dfs', ordering: 'random', allowOverlaps: false },
      { name: 'Method 3 (most-constrained-first BFS+DFS)', strategy: 'both', ordering: 'mrv', allowOverlaps: false },
      { name: 'Method 4 (randomized BFS+DFS, overlaps kept)', strategy: 'both', ordering: 'random', allowOverlaps: true },
    ];
    // Prefer a full, overlap-free schedule. Overlaps are only kept when no
    // conflict-free arrangement can place every subject.
    const quality = result => (result?.ok ? 1000 : 0)
      - (result?.partial ? 100 : 0)
      - (result?.overlapCount || 0) * 10
      - ((result?.unplaced?.length || 0) * 5);
    let built = null;
    let fallback = null;
    for (const method of METHODS) {
      const started = Date.now();
      const candidate = scheduleData.buildYearSchedule({
        yearKey,
        groups,
        excludeCodes,
        classes,
        catalog: catalogData(),
        term: plannerTerm,
        rng: Math.random,
        strategy: method.strategy,
        ordering: method.ordering,
        engine: method.engine || 'tree',
        timeBudgetMs: 3000,
        allowOverlaps: method.allowOverlaps,
        rotation: plannerRotation,
      });
      debugLog('method fallback', {
        yearKey,
        program: view.programCode,
        method: method.name,
        ok: Boolean(candidate?.ok),
        reason: candidate?.ok ? 'placed' : (candidate?.reason || 'unknown'),
        codes: candidate?.codes?.length || 0,
        overlaps: candidate?.overlapCount || 0,
        partial: Boolean(candidate?.partial),
        elapsedMs: Date.now() - started,
      });
      if (candidate?.ok && !candidate.partial && (candidate.overlapCount || 0) === 0) {
        built = candidate;
        break;
      }
      if (!fallback || quality(candidate) > quality(fallback)) fallback = candidate;
      await new Promise(resolve => setTimeout(resolve, 0));  // yield between methods
    }
    built = built || fallback;
    // Record only the schedule that is actually used. The five methods each
    // start from the same history; recording per method would skip choices.
    if (built?.ok && built.rotationPicks?.length && scheduleData?.recordRotation) {
      scheduleData.recordRotation(plannerRotation, built.rotationPicks);
      writeRotationHistory(plannerRotation);
    }
    persistPairCache();
    debugLog('data engine result', {
      ok: built?.ok,
      reason: built?.ok ? 'placed' : (built?.reason || 'unknown'),
      codeCount: built?.codes?.length || 0,
      overlaps: built?.overlapCount || 0,
      partial: built?.partial,
      unplaced: built?.unplaced,
      method: built?.search?.method,
      score: built?.metrics?.score,
    });
    if (!built.ok) {
      view.curriculumStatus.textContent = built.message;
      return;
    }
    // Courses with no live section, or unavoidable overlaps, stay visible to the
    // user instead of being silently dropped.
    const missing = [...new Set((built.unplaced || []).map(normalizeText).filter(Boolean))];
    const overlaps = Number(built.overlapCount) || 0;
    const notes = [];
    if (missing.length) notes.push(`No live sections: ${summarizeCodes(missing)}`);
    if (overlaps > 0) notes.push(`${overlaps} unavoidable overlap${overlaps === 1 ? '' : 's'}`);
    if (notes.length) {
      debugLog('schedule notes', { yearKey, missing, overlaps });
      plannerToast(notes.join('. '), 6000);
    }
    if (reveal) return { ok: true, built, entry, missing, overlaps };
    return commitBuiltSchedule(view, entry, built, missing, overlaps, { planId });
  }

  async function commitBuiltSchedule(view, entry, built, missing, overlaps, { planId = null } = {}) {
    await saveGeneratedSchedule(built.sections, entry.label, missing, overlaps);
    savedSchedule = { label: entry.label, sections: built.sections, missing, overlaps };
    renderGeneratedSchedule(view, entry.label, built.sections);
    const termId = view.slot?.dataset?.term || cache?.term || null;
    const writeOptions = planId
      ? { merge: false, label: entry.label, termId, planId }
      : { merge: false, label: entry.label, termId, fresh: true };
    if (plannerSearchInput()) {
      const pressed = await addAllListed(view, built.sections);
      if (!pressed.unplaced.length) {
        const repaired = await repairPlanConflicts(view, termId);
        if (repaired.fixed) {
          debugLog('plan repair', { ...repaired, yearKey: entry.key, termId });
          const planSections = activePlanSections(view).map(section => ({
            ...section,
            schedule: Array.isArray(section.schedule) ? section.schedule.join(', ') : String(section.schedule || ''),
          }));
          const remainingOverlaps = repaired.ok ? 0 : overlaps;
          if (planSections.length) {
            savedSchedule = { label: entry.label, sections: planSections, missing, overlaps: remainingOverlaps };
            await saveGeneratedSchedule(planSections, entry.label, missing, remainingOverlaps);
            renderGeneratedSchedule(view, entry.label, planSections);
          }
          const conflictWord = repaired.fixed === 1 ? 'conflict' : 'conflicts';
          view.curriculumStatus.textContent = `${pressed.placed} sections added; resolved ${repaired.fixed} ${conflictWord}${repaired.ok ? '' : '; one conflict remains in the planner'}.`;
          const note = [`Resolved ${repaired.fixed} ${conflictWord}`];
          if (missing.length) note.push(`No live sections: ${summarizeCodes(missing)}`);
          plannerToast(note.join('. '), 5000);
          syncHistoryButtons();
          return { ok: true, reloaded: false };
        }
        view.curriculumStatus.textContent = missing.length
          ? `${pressed.placed} sections added; no live section for ${summarizeCodes(missing)}.`
          : `${pressed.placed} sections added.`;
        // Keep the missing/overlap message on screen instead of replacing it.
        if (!missing.length && overlaps === 0) plannerToast(`Added ${pressed.placed} sections`);
        syncHistoryButtons();
        return { ok: true, reloaded: false };
      }
      debugLog('recommended add incomplete', { placed: pressed.placed, unplaced: pressed.unplaced });
      // Write the same sections into the planner's own plan format and reload
      // once so its store hydrates them. This is the guaranteed render path.
      const raw = writePlannerSections(built.sections, writeOptions);
      const wrote = persistPlannerPlan(raw);
      debugLog('plan write', {
        wrote,
        bytes: raw?.length || 0,
        sections: built.sections.length,
        planId: planId || null,
        planKeyExists: raw !== null,
      });
      if (wrote) await finishCreateHistory();
      if (wrote && reloadPlannerForSchedule('press add incomplete')) {
        view.curriculumStatus.textContent = 'Showing your schedule in the planner…';
        return { ok: true, reloaded: true };
      }
      view.curriculumStatus.textContent = `${pressed.placed}/${built.codes.length} added; ${pressed.unplaced.length} written to the plan.`;
      syncHistoryButtons();
      return { ok: wrote, reloaded: false, message: wrote ? '' : 'Could not write the schedule into the planner.' };
    }
    const raw = writePlannerSections(built.sections, writeOptions);
    const wrote = persistPlannerPlan(raw);
    debugLog('plan write', { wrote, bytes: raw?.length || 0, sections: built.sections.length, planId: planId || null, planKeyExists: raw !== null });
    if (wrote) await finishCreateHistory();
    if (wrote && reloadPlannerForSchedule('no search box')) {
      view.curriculumStatus.textContent = 'Showing your schedule in the planner…';
      return { ok: true, reloaded: true };
    }
    view.curriculumStatus.textContent = `${built.codes.length} sections ready — open the planner tab to see them.`;
    return { ok: wrote, reloaded: false, message: wrote ? '' : 'Could not write the schedule into the planner.' };
  }

  function readRevealSession() {
    try {
      const raw = readSession(REVEAL_SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch { return null; }
  }

  function writeRevealSession(payload) {
    try { globalThis.sessionStorage?.setItem?.(REVEAL_SESSION_KEY, JSON.stringify(payload)); } catch { /* optional */ }
  }

  function clearRevealSession() {
    writeSession(REVEAL_SESSION_KEY, '');
  }

  function setRevealStatus(text) {
    if (revealStatusLine) revealStatusLine.textContent = text;
  }

  function revealSoundUrl(path) {
    try { return chrome.runtime.getURL(path); } catch { return path; }
  }

  function revealSoundBank() {
    if (revealAudio) return revealAudio;
    const make = (path, loop = false, volume = 0.45) => {
      const audio = new Audio(revealSoundUrl(path));
      audio.preload = 'auto';
      audio.loop = loop;
      audio.volume = volume;
      return audio;
    };
    revealAudio = {
      drumroll: make(REVEAL_SOUNDS.drumroll, true, 0.46),
      heartbeat: make(REVEAL_SOUNDS.heartbeat, true, 0.38),
      clap: make(REVEAL_SOUNDS.clap, false, 0.62),
    };
    return revealAudio;
  }

  // Called from the reveal button's user gesture so the later asynchronous
  // playback is allowed by the browser's autoplay policy.
  function primeRevealSound() {
    try {
      const bank = revealSoundBank();
      for (const audio of Object.values(bank)) {
        const volume = audio.volume;
        audio.volume = 0;
        const restore = () => {
          audio.pause();
          audio.currentTime = 0;
          audio.volume = volume;
        };
        const playback = audio.play();
        if (playback?.then) playback.then(restore).catch(() => { audio.volume = volume; });
        else restore();
      }
    } catch { /* sound is optional */ }
  }

  function playRevealSound(name) {
    try {
      const audio = revealSoundBank()[name];
      if (!audio) return;
      if (!audio.paused) return;
      audio.currentTime = 0;
      const playback = audio.play();
      if (playback?.catch) playback.catch(() => {});
    } catch { /* sound is optional */ }
  }

  function stopRevealSound(name) {
    try {
      const audio = revealAudio?.[name];
      if (!audio) return;
      audio.pause();
      audio.currentTime = 0;
    } catch { /* sound is optional */ }
  }

  function stopRevealSounds() {
    if (revealHeartbeatTimer) clearTimeout(revealHeartbeatTimer);
    revealHeartbeatTimer = null;
    stopRevealSound('drumroll');
    stopRevealSound('heartbeat');
  }

  function startRevealSuspense(view, entry) {
    stopRevealSuspense();
    revealSkipped = false;
    revealStarted = Date.now();
    const overlay = document.createElement('div');
    overlay.className = 'reveal-stage';
    overlay.setAttribute('data-gradesim-reveal-stage', 'true');
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    const card = document.createElement('div');
    card.className = 'reveal-stage__card';
    const kicker = document.createElement('div');
    kicker.className = 'reveal-stage__kicker';
    kicker.textContent = 'GRADESIM ORACLE';
    const title = document.createElement('div');
    title.className = 'reveal-stage__title';
    title.textContent = 'PREDICTING YOUR NEXT SEMESTER';
    const status = document.createElement('div');
    status.className = 'reveal-stage__status';
    status.textContent = 'Calculating your fate…';
    const reel = document.createElement('div');
    reel.className = 'reveal-reel';
    const lines = [];
    for (let index = 0; index < 3; index++) {
      const line = document.createElement('div');
      line.className = 'reveal-reel__line';
      line.textContent = '…';
      reel.append(line);
      lines.push(line);
    }
    const countdown = document.createElement('div');
    countdown.className = 'reveal-countdown';
    countdown.setAttribute('data-gradesim-reveal-countdown', 'true');
    const progress = document.createElement('div');
    progress.className = 'reveal-progress';
    const bar = document.createElement('span');
    progress.append(bar);
    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'reveal-stage__skip';
    skip.textContent = 'Skip the suspense';
    skip.addEventListener('click', () => {
      revealSkipped = true;
      skip.disabled = true;
      stopRevealSounds();
      setRevealStatus('Skipping to the reveal…');
    });
    card.append(kicker, title, status, reel, countdown, progress, skip);
    overlay.append(card);
    (view?.root || document.body || document.documentElement)?.append?.(overlay);
    revealOverlay = overlay;
    revealStatusLine = status;
    revealProgressBar = bar;
    revealReel = reel;
    revealCountdown = countdown;
    const liveCodes = liveSubjectCodes(view);
    const subjects = (liveCodes.length ? liveCodes : entry?.codes || [])
      .filter(code => code && !/^(GE|ELECTIVE|FE|MAJ)\b/i.test(code));
    const statuses = [
      'Calculating your fate…',
      'Locking in sections…',
      'Consulting the AMIS oracle…',
      'Checking for chaotic overlaps…',
      'Preparing your AMIS destiny…',
      'Finalizing your semester…',
    ];
    let statusIndex = 0;
    const spin = () => {
      const pool = subjects.length ? subjects : ['CMSC 100', 'MATH 27', 'STAT 101', 'HK 12', 'NSTP 1'];
      for (const line of lines) {
        line.textContent = pool[Math.floor(Math.random() * pool.length)];
      }
      const elapsed = Date.now() - revealStarted;
      if (revealProgressBar) {
        revealProgressBar.style.width = `${Math.min(92, Math.max(4, (elapsed / REVEAL_MIN_MS) * 92))}%`;
      }
    };
    const spinLoop = () => {
      spin();
      const elapsed = Date.now() - revealStarted;
      const delay = elapsed < 2200 ? 70 : elapsed < 4000 ? 135 : 250;
      revealTimer = setTimeout(spinLoop, delay);
    };
    spinLoop();
    revealStatusTimer = setInterval(() => {
      if (revealSkipped) return;
      statusIndex = (statusIndex + 1) % statuses.length;
      setRevealStatus(statuses[statusIndex]);
    }, 950);
    playRevealSound('drumroll');
    revealHeartbeatTimer = setTimeout(() => playRevealSound('heartbeat'), 2000);
  }

  async function finishRevealSuspense() {
    if (!revealOverlay) return;
    if (revealTimer) clearInterval(revealTimer);
    if (revealStatusTimer) clearInterval(revealStatusTimer);
    revealTimer = null;
    revealStatusTimer = null;
    if (revealProgressBar) revealProgressBar.style.width = '100%';
    const remaining = Math.max(0, REVEAL_MIN_MS - (Date.now() - revealStarted));
    if (revealSkipped) {
      setRevealStatus('Revealing now…');
      await new Promise(resolve => setTimeout(resolve, 180));
    } else if (remaining > 0) {
      const seconds = Math.max(1, Math.min(3, Math.ceil(remaining / 1000)));
      const lead = Math.max(0, remaining - seconds * 1000);
      if (lead) await new Promise(resolve => setTimeout(resolve, lead));
      for (let second = seconds; second >= 1; second--) {
        if (revealCountdown) revealCountdown.textContent = String(second);
        setRevealStatus(`Locking in ${second}…`);
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      if (revealCountdown) revealCountdown.textContent = '0';
      setRevealStatus('Destiny locked.');
      await new Promise(resolve => setTimeout(resolve, 250));
    } else {
      setRevealStatus('Destiny locked.');
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    revealOverlay?.classList?.add('reveal-stage--climax');
    await new Promise(resolve => setTimeout(resolve, 180));
    stopRevealSuspense();
  }

  function stopRevealSuspense() {
    stopRevealSounds();
    if (revealTimer) clearInterval(revealTimer);
    if (revealStatusTimer) clearInterval(revealStatusTimer);
    revealTimer = null;
    revealStatusTimer = null;
    revealOverlay?.remove?.();
    revealOverlay = null;
    revealProgressBar = null;
    revealStatusLine = null;
    revealReel = null;
    revealCountdown = null;
    revealSkipped = false;
  }

  function scheduleImageDataUrl(payload) {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 1800;
      canvas.height = 1180;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      ctx.fillStyle = '#fffbeb';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#7b1113';
      ctx.fillRect(0, 0, canvas.width, 210);
      ctx.fillStyle = '#fbbf24';
      ctx.font = '800 18px Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('GRADESIM • SCHEDULE REVEAL', canvas.width / 2, 44);
      ctx.fillStyle = '#fff';
      ctx.font = '900 34px Arial, sans-serif';
      const headline = String(payload.headline || REVEAL_HEADLINE).toUpperCase();
      const words = headline.split(' ');
      let line = '';
      const lines = [];
      for (const word of words) {
        const next = line ? `${line} ${word}` : word;
        if (ctx.measureText(next).width > 1560 && line) { lines.push(line); line = word; }
        else line = next;
      }
      if (line) lines.push(line);
      lines.slice(0, 2).forEach((text, index) => ctx.fillText(text, canvas.width / 2, 92 + index * 40));
      ctx.fillStyle = '#fde68a';
      ctx.font = '700 18px Arial, sans-serif';
      ctx.fillText(`${payload.entry?.label || 'Your schedule'} • ${payload.built?.codes?.length || 0} subjects`, canvas.width / 2, 182);

      const days = ['M', 'T', 'W', 'TH', 'F', 'S'];
      const gridX = 90;
      const gridY = 250;
      const gridW = 1620;
      const gridH = 720;
      const colW = gridW / days.length;
      const startMinute = 7 * 60;
      const endMinute = 19 * 60;
      const rowH = gridH / ((endMinute - startMinute) / 60);
      ctx.fillStyle = '#fff';
      ctx.fillRect(gridX, gridY, gridW, gridH);
      ctx.strokeStyle = '#d6d3d1';
      ctx.lineWidth = 1;
      ctx.font = '700 15px Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#7b1113';
      days.forEach((day, index) => {
        ctx.fillStyle = index % 2 ? '#fdf2f2' : '#fff7ed';
        ctx.fillRect(gridX + index * colW, gridY - 40, colW, 40);
        ctx.fillStyle = '#7b1113';
        ctx.fillText(day === 'TH' ? 'TH' : day, gridX + index * colW + colW / 2, gridY - 14);
      });
      for (let minute = startMinute; minute <= endMinute; minute += 60) {
        const y = gridY + ((minute - startMinute) / 60) * rowH;
        ctx.strokeStyle = '#e7e5e4';
        ctx.beginPath();
        ctx.moveTo(gridX, y);
        ctx.lineTo(gridX + gridW, y);
        ctx.stroke();
        ctx.fillStyle = '#57534e';
        ctx.font = '600 13px Arial, sans-serif';
        ctx.textAlign = 'right';
        const hour = Math.floor(minute / 60);
        const label = `${hour % 12 || 12}${hour < 12 ? 'AM' : 'PM'}`;
        ctx.fillText(label, gridX - 12, y + 5);
      }
      days.forEach((day, index) => {
        ctx.strokeStyle = '#e7e5e4';
        ctx.beginPath();
        ctx.moveTo(gridX + index * colW, gridY);
        ctx.lineTo(gridX + index * colW, gridY + gridH);
        ctx.stroke();
      });
      const palette = ['#0ea5e9', '#16a34a', '#f59e0b', '#8b5cf6', '#dc2626', '#0891b2', '#c026d3', '#65a30d'];
      const colorOf = code => {
        let hash = 0;
        for (const char of String(code)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
        return palette[hash % palette.length];
      };
      const tba = [];
      for (const section of payload.built?.sections || []) {
        const code = String(section.courseCode || '').toUpperCase();
        const text = String(section.schedule || '');
        const re = /([A-Za-z]+)\s+(\d{1,2}:\d{2}\s*[AP]M)\s*-\s*(\d{1,2}:\d{2}\s*[AP]M)/gi;
        let match;
        let drew = false;
        while ((match = re.exec(text))) {
          const meetingDays = data?.meetingDays ? data.meetingDays(match[1]) : match[1].toUpperCase().match(/TH|SU|M|T|W|F|S/g) || [];
          const start = data?.minutes ? data.minutes(match[2]) : null;
          const end = data?.minutes ? data.minutes(match[3]) : null;
          if (start == null || end == null || end <= start) continue;
          for (const day of meetingDays) {
            const index = days.indexOf(day);
            if (index < 0) continue;
            const x = gridX + index * colW + 4;
            const y = gridY + ((start - startMinute) / 60) * rowH + 3;
            const h = Math.max(22, ((end - start) / 60) * rowH - 6);
            ctx.fillStyle = colorOf(code);
            ctx.fillRect(x, y, colW - 8, h);
            ctx.fillStyle = '#fff';
            ctx.textAlign = 'left';
            ctx.font = '800 15px Arial, sans-serif';
            ctx.fillText(code, x + 6, y + 18);
            ctx.font = '600 12px Arial, sans-serif';
            ctx.fillText(`${section.section || ''} ${match[2]}-${match[3]}`.trim(), x + 6, y + 35);
            drew = true;
          }
        }
        if (!drew) tba.push(`${code} ${section.section || ''}`.trim());
      }
      ctx.textAlign = 'left';
      ctx.fillStyle = '#57534e';
      ctx.font = '600 15px Arial, sans-serif';
      const tbaText = tba.length ? `TBA / unscheduled: ${tba.slice(0, 8).join(', ')}` : 'Generated by GradeSim. Verify final sections in AMIS.';
      ctx.fillText(tbaText, gridX, gridY + gridH + 40);
      ctx.fillStyle = '#7b1113';
      ctx.font = '800 14px Arial, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('gradesim.uplb.tools', gridX + gridW, gridY + gridH + 40);
      return canvas.toDataURL('image/png');
    } catch { return ''; }
  }

  function closeRevealModal(view) {
    if (!view?.revealModal) return;
    view.revealModal.remove?.();
    view.revealModal = null;
    try { view.topRevealButton?.focus?.(); } catch { /* optional */ }
  }

  function showRevealModal(view, payload) {
    if (!view || !payload || plannerLocked()) return;
    playRevealSound('clap');
    closeRevealModal(view);
    const backdrop = document.createElement('div');
    backdrop.className = 'reveal-backdrop';
    backdrop.setAttribute('data-gradesim-reveal-modal', 'true');
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    const card = document.createElement('div');
    card.className = 'reveal-card';
    const kicker = document.createElement('div');
    kicker.className = 'reveal-kicker';
    kicker.textContent = 'THE ORACLE HAS SPOKEN';
    const headline = document.createElement('h2');
    headline.className = 'reveal-headline';
    headline.textContent = String(payload.headline || REVEAL_HEADLINE);
    const warning = document.createElement('div');
    warning.className = 'reveal-warning';
    const warningTitle = document.createElement('strong');
    warningTitle.textContent = 'WARNING !';
    const warningText = document.createElement('div');
    const emphasis = document.createElement('em');
    emphasis.textContent = 'schedule';
    warningText.append(
      'This will be the ', emphasis,
      " you'll get next semester. This will be your fate and destiny",
    );
    warning.append(warningTitle, warningText);
    const scheduleFigure = document.createElement('img');
    scheduleFigure.className = 'reveal-schedule-image';
    scheduleFigure.alt = 'Predicted schedule timetable';
    scheduleFigure.hidden = true;
    const verdict = document.createElement('div');
    const overlaps = Number(payload.built?.overlaps) || 0;
    verdict.className = `reveal-verdict ${overlaps ? 'reveal-verdict--chaos' : 'reveal-verdict--clean'}`;
    verdict.textContent = overlaps
      ? `⚠ CHAOTIC FIT: ${overlaps} block${overlaps === 1 ? '' : 's'} landed on top of another. You can still tweak or undo.`
      : '✨ CLEAN FIT: no overlapping blocks. The oracle has been kind.';
    const preview = document.createElement('div');
    preview.className = 'reveal-grid-preview';
    const seen = new Set();
    for (const section of payload.built?.sections || []) {
      const key = `${section.courseCode}|${section.section}`;
      if (!section.courseCode || seen.has(key)) continue;
      seen.add(key);
      const item = document.createElement('div');
      item.className = 'reveal-course';
      const strong = document.createElement('strong');
      strong.textContent = section.courseCode;
      const detail = document.createElement('span');
      detail.textContent = `${section.section || ''}${section.schedule ? ` · ${section.schedule}` : ''}`;
      item.append(strong, detail);
      preview.append(item);
    }
    const actions = document.createElement('div');
    actions.className = 'reveal-actions';
    const download = document.createElement('a');
    download.className = 'reveal-btn reveal-btn--download';
    download.setAttribute('download', 'gradesim-schedule.png');
    download.setAttribute('aria-disabled', 'true');
    download.textContent = 'Download Schedule Image';
    download.addEventListener('click', event => {
      if (!download.getAttribute('href')) event.preventDefault();
    });
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.className = 'reveal-btn reveal-btn--apply';
    apply.textContent = 'Apply to AMIS';
    apply.addEventListener('click', () => {
      closeRevealModal(view);
      view.applyButton?.click?.();
    });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'reveal-btn reveal-btn--ghost';
    close.textContent = 'Keep Editing';
    close.addEventListener('click', () => closeRevealModal(view));
    actions.append(download, apply, close);
    card.append(kicker, headline, warning, scheduleFigure, verdict, preview, actions);
    backdrop.append(card);
    backdrop.addEventListener('click', event => { if (event.target === backdrop) closeRevealModal(view); });
    backdrop.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); closeRevealModal(view); }
    });
    view.root.append(backdrop);
    view.revealModal = backdrop;
    setTimeout(() => {
      if (!view.revealModal) return;
      const dataUrl = scheduleImageDataUrl(payload);
      if (!dataUrl) return;
      scheduleFigure.src = dataUrl;
      scheduleFigure.hidden = false;
      download.href = dataUrl;
      download.removeAttribute('aria-disabled');
    }, 80);
    try { download.focus(); } catch { /* optional */ }
  }

  function showPendingReveal(view) {
    if (!view || view.revealModal || plannerLocked()) return;
    const payload = readRevealSession();
    if (!payload) return;
    if (!payload.at || Date.now() - Number(payload.at) > 10 * 60 * 1000) {
      clearRevealSession();
      return;
    }
    clearRevealSession();
    setTimeout(() => { if (!view.revealModal) showRevealModal(view, payload); }, 700);
  }

  // Test every curriculum group in the UPLB database against the live class list.
  // Exposed on the page console as gradeSimCurriculumSelfTest().
  function curriculumSelfTest(classes = liveClasses()) {
    if (!scheduleData) return { total: 0, ok: 0, failed: [{ reason: 'schedule engine missing' }], results: [] };
    if (!classes.length) return { total: 0, ok: 0, failed: [{ reason: 'no AMIS classes loaded' }], results: [] };
    const programs = Object.keys(globalThis.UPLB_PROGRAMS || {});
    const results = [];
    for (const program of programs) {
      const groups = scheduleData.groupsForProgram(program);
      for (const group of groups) {
        let built = null;
        try {
          built = scheduleData.buildYearSchedule({
            yearKey: group.key,
            groups,
            excludeCodes: new Set(groups.flatMap(item => item.codes.map(normalizeText))),
            classes,
            catalog: catalogData(),
            fast: true,
            rng: Math.random,
          });
        } catch (error) {
          results.push({ program, group: group.key, ok: false, reason: error?.message || 'threw' });
          continue;
        }
        results.push({
          program,
          group: group.key,
          required: group.codes.length,
          placed: built?.codes?.length || 0,
          ok: Boolean(built?.ok) && !built?.partial,
          partial: Boolean(built?.partial),
          method: built?.search?.method || null,
          reason: built?.reason || null,
        });
      }
    }
    const failed = results.filter(item => !item.ok);
    try {
      console.info('[GradeSim] curriculum self-test', {
        total: results.length,
        ok: results.length - failed.length,
        failed: failed.length,
        failures: failed.slice(0, 10).map(item => `${item.program}/${item.group}: ${item.reason || `${item.placed}/${item.required} placed`}`),
      });
    } catch { /* logging is optional */ }
    return { total: results.length, ok: results.length - failed.length, failed, results };
  }
  try { globalThis.gradeSimCurriculumSelfTest = curriculumSelfTest; } catch { /* optional */ }

  // Bridge so the page console can run the sweep despite the isolated world:
  //   addEventListener('message', e => e.data?.type === 'GRADESIM_SELFTEST_RESULT' && console.log(e.data.result));
  //   postMessage({ type: 'GRADESIM_SELFTEST' }, '*');
  try {
    globalThis.addEventListener?.('message', event => {
      if (!event?.data || event.data.type !== 'GRADESIM_SELFTEST') return;
      let result;
      try { result = curriculumSelfTest(); } catch (error) { result = { error: error?.message || 'failed' }; }
      try { globalThis.postMessage({ type: 'GRADESIM_SELFTEST_RESULT', result }, '*'); } catch { /* optional */ }
    });
  } catch { /* optional */ }

  // Diagnostics only: run gradeSimCurriculumSelfTest() (or post GRADESIM_SELFTEST)
  // when you need the sweep. It is never started automatically, because 309
  // builds on page load is a measurable freeze.

  // ---- Diagnostics ------------------------------------------------------
  function debugLog(step, data) {
    try { console.info(`[GradeSim] ${step}`, data === undefined ? '' : data); } catch { /* logging is optional */ }
  }

  // Colour the active plan tab while a schedule is being generated. The painted
  // element is marked, so restoring always touches the same tab.
  function markGenerating(active) {
    if (!active) {
      for (const painted of document.querySelectorAll?.('[data-gradesim-painted="true"]') || []) {
        painted.style.backgroundColor = painted.dataset.gradesimPrevBg || '';
        painted.style.color = painted.dataset.gradesimPrevColor || '';
        painted.removeAttribute('data-gradesim-painted');
      }
      return;
    }
    const tabs = [...(document.querySelectorAll?.('.planner-tab[role="tab"], .planner-tab[aria-selected]') || [])]
      .filter(element => visible(element));
    const target = tabs.find(element => element.getAttribute?.('aria-selected') === 'true') || tabs[0];
    if (!target?.style) return;
    target.dataset.gradesimPrevBg = target.style.backgroundColor || '';
    target.dataset.gradesimPrevColor = target.style.color || '';
    target.dataset.gradesimPainted = 'true';
    target.style.backgroundColor = '#dc2626';
    target.style.color = '#ffffff';
  }

  // Where does this planner actually keep its plan? Reports every store.
  async function storageReport() {
    const report = {
      origin: globalThis.location?.origin,
      href: globalThis.location?.href,
      inIframe: globalThis.top !== globalThis,
      topOrigin: (() => { try { return globalThis.top?.location?.origin || 'same'; } catch { return 'cross-origin'; } })(),
      localStorage: [],
      sessionStorage: [],
      indexedDb: [],
      planKeyFound: false,
      planSections: null,
    };
    try { report.localStorage = Object.keys(globalThis.localStorage || {}); } catch { report.localStorage = ['unreadable']; }
    try { report.sessionStorage = Object.keys(globalThis.sessionStorage || {}); } catch { report.sessionStorage = ['unreadable']; }
    try {
      if (typeof globalThis.indexedDB?.databases === 'function') {
        report.indexedDb = (await globalThis.indexedDB.databases()).map(db => db.name).filter(Boolean);
      }
    } catch { report.indexedDb = ['unreadable']; }
    const raw = readPlan();
    report.planKeyFound = raw !== null;
    try { report.planSections = raw ? (JSON.parse(raw)?.plans || []).length : 0; } catch { report.planSections = 'unparsable'; }
    debugLog('storage report', report);
    return report;
  }
  try { globalThis.gradeSimStorageReport = storageReport; } catch { /* optional */ }
  try {
    globalThis.addEventListener?.('message', event => {
      if (event?.data?.type !== 'GRADESIM_STORAGE_REPORT') return;
      storageReport().then(result => {
        try { globalThis.postMessage({ type: 'GRADESIM_STORAGE_REPORT_RESULT', result }, '*'); } catch { /* optional */ }
      });
    });
  } catch { /* optional */ }

  // Block automatic downloads: .ics files, blob/data downloads, and export
  // controls (Google Calendar, Save image). A real user click still works.
  try {
    const EXPORT_TEXT = /ADD TO GOOGLE CALENDAR|CALENDAR|EXPORT|DOWNLOAD|SAVE IMAGE|\.ICS/i;
    document.addEventListener('click', event => {
      if (event.isTrusted) return;
      const target = event.target?.closest?.('a,button,[role="button"]');
      if (!target) return;
      const href = target.getAttribute?.('href') || '';
      const isFileLink = target.hasAttribute?.('download')
        || /^(blob:|data:)/i.test(href)
        || /\.ics(\?|$)/i.test(href)
        || /text\/calendar/i.test(target.getAttribute?.('type') || '');
      const label = normalizeText(target.textContent);
      const isExport = label.length < 40 && EXPORT_TEXT.test(label);
      if (!isFileLink && !isExport) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      debugLog('blocked automatic download', { href: href.slice(0, 60), label: label.slice(0, 40) });
    }, true);
  } catch { /* optional */ }

  // Render the generated schedule as a readable, ordered list: majors first,
  // then GE, then HK/NSTP, with lecture/lab merged per section.
  function renderGeneratedSchedule(view, label, sections) {
    if (!view?.generatedList) return;
    view.generatedList.replaceChildren();
    const term = view?.slot?.dataset?.term || cache?.term || null;
    const merged = new Map();
    const sectionNames = sectionNamesIn(sections);
    for (const section of sections || []) {
      if (!section?.courseCode || !section?.section) continue;
      const key = unitKeyIn(sectionNames, section.courseCode, section.section, section.type, term);
      const member = { section: normalizeText(section.section), type: normalizeText(section.type) };
      const existing = merged.get(key);
      if (existing) {
        if (section.schedule && !existing.schedules.includes(section.schedule)) {
          existing.schedules.push(section.schedule);
        }
        if (!existing.members.some(item => item.section === member.section && item.type === member.type)) {
          existing.members.push(member);
        }
        continue;
      }
      merged.set(key, {
        key,
        courseCode: normalizeText(section.courseCode),
        section: effectiveSectionUnit(section.courseCode, section.section, section.type, term),
        members: [member],
        priority: scheduleData?.priorityOf?.(section.courseCode) ?? 1,
        schedules: section.schedule ? [section.schedule] : [],
      });
    }
    // The unit's parent is the actual lecture member, not necessarily the first
    // component (a CPT may arrive first in the generated list).
    for (const unit of merged.values()) {
      const lecture = unit.members.find(member => member.type === 'LEC');
      if (lecture) unit.section = lecture.section;
    }
    const ordered = [...merged.values()].sort((a, b) => a.priority - b.priority);
    const heading = document.createElement('div');
    heading.className = 'curriculum-generated__title';
    heading.textContent = `${label}: ${ordered.length} sections`;
    view.generatedList.append(heading);
    for (const section of ordered) {
      // Show the lab/recit section the planner will actually offer; the parent
      // lecture is not a search row when alternatives exist.
      const member = section.members.find(item => item.section !== section.section) || section.members[0];
      const displaySection = roomTbaSectionName(
        section.courseCode,
        member?.section || section.section,
        member?.type || '',
        term,
      );
      const row = document.createElement('div');
      row.className = 'curriculum-generated__row';
      const label = document.createElement('span');
      label.textContent = `${section.courseCode} ${displaySection}${section.schedules.length ? ` · ${section.schedules.join(' + ')}` : ' · time TBA'}`;
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'curriculum-generated__add';
      add.textContent = 'Add';
      add.title = `Press Add for ${section.courseCode} ${displaySection} in the planner`;
      add.addEventListener('click', async () => {
        if (plannerLocked() || view.generating || view.preparing) {
          add.title = 'Wait for the current schedule to finish first';
          return;
        }
        add.disabled = true;
        add.textContent = '…';
        const unitSections = (sections || []).filter(item =>
          normalizeText(item.courseCode) === section.courseCode
          && section.members.some(member => member.section === normalizeText(item.section)));
        const planned = unitSections.find(item => normalizeText(item.type) === 'CPT')
          || unitSections.find(item => normalizeText(item.section) !== section.section)
          || unitSections[0]
          || { courseCode: section.courseCode, section: displaySection };
        const result = await addPlannedSection(planned);
        add.disabled = false;
        add.textContent = result.ok ? '✓' : '✗';
        add.title = result.ok ? 'Added' : (result.reason || 'not added');
        if (!result.ok) {
          view.curriculumStatus.textContent = `Could not add ${section.courseCode} ${displaySection}: ${result.reason}.`;
        }
        if (result.ok) {
          const lecture = unitSections.find(item => normalizeText(item.type) === 'LEC');
          if (lecture && !exactPlanContains(lecture)) {
            // Room TBA added the CPT but not its lecture. Write both into the
            // plan and reload once; this is the same guaranteed path used by
            // Create a Schedule.
            const raw = writePlannerSections(unitSections, {
              merge: true,
              termId: view.slot?.dataset?.term || null,
              replaceCourseCode: section.courseCode,
            });
            const wrote = persistPlannerPlan(raw);
            debugLog('manual add lecture write', { code: section.courseCode, wrote, sections: unitSections.length });
            if (wrote) await finishCreateHistory();
            if (wrote && reloadPlannerForSchedule('manual add missing lecture')) {
              view.curriculumStatus.textContent = 'Showing your schedule in the planner…';
              return;
            }
            view.curriculumStatus.textContent = `${section.courseCode} ${displaySection} added; the lecture may need a planner refresh.`;
          }
        }
        debugLog('manual add row', {
          code: section.courseCode,
          section: section.section,
          ...(result.ok ? { ok: true } : { ok: false, reason: result.reason }),
        });
      });
      row.append(label, add);
      view.generatedList.append(row);
    }
  }

  function liveSubjectCodes(view) {
    const term = view?.slot?.dataset?.term || cache?.term || null;
    const codes = new Set();
    for (const row of classesForTerm(term)) {
      const code = normalizeText(row.course?.course_code || row.course_code);
      if (code) codes.add(code);
    }
    return [...codes].sort();
  }

  function renderCustomSchedule(view) {
    if (!view?.customSchedule) return;
    const active = view.curriculumYear === CUSTOM_KEY;
    view.customSchedule.hidden = !active;
    if (!active) return;
    const codes = liveSubjectCodes(view);
    view.customDatalist.replaceChildren();
    for (const code of codes) {
      const option = document.createElement('option');
      option.value = code;
      view.customDatalist.append(option);
    }
    resetCustomRows(view, false);
    if (!codes.length) {
      view.customStatus.textContent = 'Type a subject code and press Add; classes refresh automatically if needed.';
    } else if (!view.customStatus.textContent) {
      view.customStatus.textContent = 'Search a subject code, then press Enter or Add. GradeSim picks the sections randomly.';
    }
    view.curriculumAllButton.disabled = true;
    view.createScheduleButton.disabled = plannerLocked() || !view.customSubjects.length;
    if (view.topRevealButton) view.topRevealButton.disabled = plannerLocked() || !view.customSubjects.length;
  }

  function resetCustomRows(view, focus = false) {
    if (!view?.customRows) return;
    view.customRows.replaceChildren();
    const catalog = catalogData();
    const count = view.customSubjects.length;
    if (!count) {
      const empty = document.createElement('div');
      empty.className = 'curriculum-custom__empty';
      empty.textContent = 'No subjects yet. Type a subject code above to start your own schedule.';
      view.customRows.append(empty);
    }
    view.customSubjects.forEach((code, index) => {
      const row = document.createElement('div');
      row.className = 'curriculum-custom__course';
      const head = document.createElement('div');
      head.className = 'curriculum-custom__course-head';
      const label = document.createElement('span');
      label.className = 'curriculum-custom__course-index';
      label.textContent = `Input ${index + 1}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'curriculum-custom__course-remove';
      remove.textContent = 'Remove';
      remove.title = `Remove ${code}`;
      remove.setAttribute('aria-label', `Remove ${code}`);
      remove.addEventListener('click', () => {
        if (plannerLocked()) return;
        view.customSubjects.splice(index, 1);
        writeCustomSubjects(view);
        resetCustomRows(view, true);
        renderCurriculumCodes(view);
        view.customStatus.textContent = `Removed ${code}.`;
        syncLockState();
      });
      head.append(label, remove);
      const body = document.createElement('div');
      body.className = 'curriculum-custom__course-body';
      const strong = document.createElement('strong');
      strong.textContent = code;
      const detail = document.createElement('span');
      detail.textContent = catalog[code]?.title || 'Live AMIS subject';
      body.append(strong, detail);
      row.append(head, body);
      view.customRows.append(row);
    });
    if (view.customCount) {
      view.customCount.textContent = `${count} subject${count === 1 ? '' : 's'}`;
    }
    if (view.customInput) {
      view.customInput.placeholder = `Add subject ${count + 1} — e.g. CMSC 100`;
    }
    if (view.customAddButton) {
      view.customAddButton.disabled = count >= 24;
    }
    if (view.customClear) {
      view.customClear.disabled = count === 0;
    }
    if (focus) {
      try { view.customInput?.focus?.(); } catch { /* optional */ }
    }
  }

  async function addCustomSubject(view, value) {
    if (plannerLocked()) return;
    const code = baseTextCode(value);
    if (!code || view.customAdding) return;
    if (view.customSubjects.includes(code)) {
      view.customStatus.textContent = `${code} is already in your custom schedule.`;
      return;
    }
    if (view.customSubjects.length >= 24) {
      view.customStatus.textContent = 'Custom schedules are limited to 24 subjects.';
      return;
    }
    if (view.refreshing) {
      view.customStatus.textContent = 'Classes are already refreshing. Try Add again when it finishes.';
      return;
    }
    view.customAdding = true;
    syncPlannerBusyState();
    if (view.customAddButton) view.customAddButton.disabled = true;
    if (view.customInput) view.customInput.disabled = true;
    try {
      // The class-cache startup read can still be in flight when the user types
      // immediately after opening the planner. Let it settle before deciding
      // that an AMIS refresh is required.
      if (!liveClasses().length && cacheReady) await cacheReady;
      let codes = liveSubjectCodes(view);
      if (!codes.length) {
        view.customStatus.textContent = `Refreshing classes from AMIS, then adding ${code}…`;
        let refreshed;
        view.refreshing = true;
        try {
          refreshed = await refreshClasses(view);
        } catch (error) {
          refreshed = { ok: false, reason: error?.message || 'Refresh failed.' };
        } finally {
          view.refreshing = false;
        }
        if (!refreshed?.ok) {
          view.customStatus.textContent = refreshed?.reason || 'Could not refresh classes from AMIS.';
          return;
        }
        renderCustomSchedule(view);
        codes = liveSubjectCodes(view);
        if (!codes.length) {
          view.customStatus.textContent = 'AMIS returned no live classes for this term.';
          return;
        }
      }
      if (!codes.includes(code)) {
        view.customStatus.textContent = `No live section for ${code} this term.`;
        return;
      }
      view.customSubjects.push(code);
      writeCustomSubjects(view);
      clearGeneratedSchedule(view);
      if (view.customInput) view.customInput.value = '';
      renderCurriculumCodes(view);
      view.customStatus.textContent = `Added ${code}. Input ${view.customSubjects.length + 1} is ready.`;
    } finally {
      view.customAdding = false;
      if (view.customInput) view.customInput.disabled = false;
      resetCustomRows(view, true);
      syncLockState();
    }
  }

  function renderCurriculumCodes(view) {
    if (!view?.curriculumCodes) return;
    view.curriculumCodes.replaceChildren();
    if (view.curriculumYear === CUSTOM_KEY) return;
    const groups = Array.isArray(view.curriculumGroups) ? view.curriculumGroups : [];
    const entry = groups.find(item => item.key === view.curriculumYear);
    const tokens = view.showAllSubjects
      ? [...new Set(groups.flatMap(group => group.codes))]
      : (entry?.codes || []);
    const codes = tokens.flatMap(expandToken).filter(code => code && !/^\d+$/.test(code));
    for (const code of [...new Set(codes)]) {
      // GE / ELECTIVE / FE / MAJ are roles, not subjects: Create fills them.
      const role = code === 'GE' || code === 'ELECTIVE'
        || /^FE(?:\s*\d+)?$/.test(code) || /^MAJ(?:\s*\d+)?$/.test(code);
      const chip = document.createElement(role ? 'span' : 'button');
      chip.className = 'curriculum-chip';
      chip.textContent = code;
      if (role) chip.title = 'Filled by Create a Schedule';
      if (chip.tagName === 'BUTTON') {
        chip.type = 'button';
        chip.setAttribute('data-gradesim-subject', code);
        chip.title = `Add a ${code} section that fits the current schedule`;
        chip.addEventListener('click', () => { addSubjectToPlan(view, code); });
      }
      view.curriculumCodes.append(chip);
    }
    view.curriculumAllButton.textContent = view.showAllSubjects ? 'Show Year Subjects' : 'Display All Subjects';
    view.curriculumAllButton.disabled = !groups.length || plannerLocked();
  }

  function isTypingTarget(target) {
    if (!target || typeof target !== 'object') return false;
    const tag = String(target.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (target.isContentEditable) return true;
    const editable = target.closest?.('input,textarea,select,[contenteditable=""],[contenteditable="true"]');
    return Boolean(editable);
  }

  function blockPlannerInteraction(event) {
    if (!loginRequired()) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    event.stopImmediatePropagation?.();
    showLoginRequiredNotice();
  }
  document.addEventListener?.('click', blockPlannerInteraction, true);
  document.addEventListener?.('submit', blockPlannerInteraction, true);
  document.addEventListener?.('mousedown', blockPlannerInteraction, true);
  document.addEventListener?.('pointerdown', blockPlannerInteraction, true);
  document.addEventListener?.('touchstart', blockPlannerInteraction, true);

  document.addEventListener?.('keydown', event => {
    if (loginRequired()) {
      event.preventDefault?.();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
      showLoginRequiredNotice();
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (isTypingTarget(event.target)) return;
    const key = String(event.key || '').toLowerCase();
    if (key === 'z' && !event.shiftKey) {
      if (undoPlanner()) { event.preventDefault?.(); event.stopPropagation?.(); }
    } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
      if (redoPlanner()) { event.preventDefault?.(); event.stopPropagation?.(); }
    }
  }, true);

  function applySavedHistory(saved) {
    if (!saved || typeof saved !== 'object') return false;
    history.undo = Array.isArray(saved.undo) ? saved.undo.slice(-HISTORY_LIMIT) : [];
    history.redo = Array.isArray(saved.redo) ? saved.redo.slice(-HISTORY_LIMIT) : [];
    history.last = typeof saved.last === 'string' ? saved.last : null;
    history.ready = Boolean(saved.last);
    return true;
  }

  try {
    let localSaved = null;
    try {
      const raw = globalThis.localStorage?.getItem?.(HISTORY_KEY);
      if (raw) localSaved = JSON.parse(raw);
    } catch { /* fall back to extension storage */ }
    if (applySavedHistory(localSaved)) {
      history.loaded = true;
      syncHistoryButtons();
    } else {
      const loaded = chrome.storage.local.get?.(HISTORY_KEY);
      if (loaded?.then) {
        loaded.then(value => {
          const saved = value?.[HISTORY_KEY];
          applySavedHistory(saved);
          history.loaded = true;
          if (!saved) {
            history.last = readPlan();
            history.ready = true;
            saveHistory();
          }
          syncHistoryButtons();
        }).catch(() => { history.loaded = true; });
      } else {
        history.loaded = true;
        history.last = readPlan();
        history.ready = true;
        saveHistory();
      }
    }
  } catch { /* History is optional. */ }
  try {
    globalThis.gradeSimHistoryInfo = () => ({
      undo: history.undo.slice(),
      redo: history.redo.slice(),
      last: history.last,
      loaded: history.loaded,
    });
  } catch { /* optional */ }

  // Map Room TBA's dashed live aliases back to the real AMIS section names
  // before Apply (ABE 52 B-1C -> B1C, FBS 240 TBA-1L -> TBA1). The planner
  // itself keeps the dashed aliases so its grouping and refresh stay in sync.
  function coursesForAmis(courses, term = null) {
    const targetTerm = term || activeTermKey() || cache?.term || null;
    const mapSection = (code, section) =>
      roomTbaOriginalSectionName(code, section, '', targetTerm);
    return (courses || []).map(course => {
      if (!course || typeof course !== 'object') return course;
      const code = course.courseCode;
      return {
        ...course,
        lectureSection: course.lectureSection
          ? mapSection(code, course.lectureSection)
          : course.lectureSection,
        childSection: course.childSection
          ? mapSection(code, course.childSection)
          : course.childSection,
        sections: [...new Set((course.sections || []).map(section => mapSection(code, section)))],
      };
    });
  }

  function groupPlannedSections(rawSections) {
    const byCourse = new Map();
    for (const item of rawSections) {
      const courseCode = normalizeText(item.courseCode || item.course);
      const section = normalizeText(item.section);
      const type = normalizeText(item.type || 'LEC');
      if (!courseCode || !section) continue;
      let entry = byCourse.get(courseCode);
      if (!entry) {
        entry = { courseCode, lectureSection: null, childSection: null, sections: [] };
        byCourse.set(courseCode, entry);
      }
      if (!entry.sections.includes(section)) entry.sections.push(section);
      if (type === 'LEC' || !entry.lectureSection) {
        if (type === 'LEC') {
          if (entry.lectureSection && entry.lectureSection !== section && !entry.childSection) {
            entry.childSection = entry.lectureSection;
          }
          entry.lectureSection = section;
        } else if (!entry.lectureSection) {
          entry.lectureSection = section;
        } else if (!entry.childSection && section !== entry.lectureSection) {
          entry.childSection = section;
        }
      } else if (!entry.childSection && section !== entry.lectureSection) {
        entry.childSection = section;
      }
    }
    return [...byCourse.values()];
  }

  function extractPlannedCourses(termHint) {
    const rawSections = [];
    const seen = new Set();
    let planAuthoritative = false;
    const pushSection = (courseCode, section, type) => {
      const c = normalizeText(courseCode);
      const s = normalizeText(section);
      const t = normalizeText(type || 'LEC');
      if (!c || !s) return;
      const k = `${c}|${s}|${t}`;
      if (seen.has(k)) return;
      seen.add(k);
      rawSections.push({ courseCode: c, section: s, type: t });
    };

    try {
      const storedRaw = globalThis.localStorage?.getItem?.('room-tba-planner');
      if (storedRaw) {
        const parsed = JSON.parse(storedRaw);
        if (parsed && Array.isArray(parsed.plans)) {
          // The stored plan is the authority. The DOM also contains course
          // search results, whose [data-amis-instructor] spans are not planned
          // sections; reading them caused false overlap reports.
          planAuthoritative = true;
          const termKey = String(termHint || globalThis.localStorage?.getItem?.('active-term-id') || '');
          const activeId = termKey && parsed.activePlanIdByTerm?.[termKey];
          const plan = parsed.plans.find(p => p && p.id === activeId)
            || (termKey && parsed.plans.find(p => p && String(p.termId) === termKey))
            || parsed.plans[0];
          for (const sec of plan?.sections || []) {
            if (sec && !sec.stale) pushSection(sec.courseCode, sec.section, sec.type);
          }
        }
      }
    } catch { /* Fall back to DOM extraction when localStorage is unavailable. */ }

    if (!planAuthoritative) {
      // Plan-details spans only; never the search-result spans.
      for (const slot of document.querySelectorAll?.('.planner-side [data-amis-instructor]') || []) {
        if (slot?.dataset) pushSection(slot.dataset.course, slot.dataset.section, slot.dataset.type);
      }

      for (const card of document.querySelectorAll?.('.planner-offering') || []) {
        const courseEl = card.querySelector?.('.planner-offering__course');
        const courseCode = courseEl?.textContent;
        const parts = card.querySelectorAll?.('.planner-offering__part') || [];
        for (const part of parts) {
          const typeText = part.querySelector?.('.planner-offering__part-type')?.textContent || 'LEC';
          const secText = part.querySelector?.('.planner-offering__part-section')?.textContent || '';
          pushSection(courseCode, secText, typeText);
        }
      }
    }

    return groupPlannedSections(rawSections);
  }

  function formatClock(minutes) {
    const hour24 = Math.floor(minutes / 60);
    const hour = hour24 % 12 || 12;
    return `${hour}:${String(minutes % 60).padStart(2, '0')} ${hour24 < 12 ? 'AM' : 'PM'}`;
  }

  function plannerScheduleOfferings(courses, term) {
    const planned = new Set((courses || []).flatMap(course =>
      (course.sections || []).map(section =>
        `${normalizeText(course.courseCode)}|${canonicalSectionKey(course.courseCode, section, term)}`)));
    const offerings = [];
    // The planner's own accepted time format. A comma-joined or short-form
    // string is ignored by the grid, so it must be ignored here too.
    const PLANNER_SCHEDULE = /^([MTWThFSa]+)\s+(\d{1,2}):(\d{2})\s*(AM|PM)\s*-\s*(\d{1,2}):(\d{2})\s*(AM|PM)$/i;
    const add = (code, section, type, record) => {
      const courseCode = normalizeText(code), sectionCode = normalizeText(section);
      if (!planned.has(`${courseCode}|${canonicalSectionKey(courseCode, sectionCode, term)}`)) return false;
      const schedule = Array.isArray(record?.schedule) ? record.schedule : [];
      const dates = schedule.flatMap(value => {
        const text = String(value || '').trim();
        return PLANNER_SCHEDULE.test(text) ? data.meetingsFromText(text) : [];
      });
      if (!dates.length) return false;
      offerings.push({
        course: { course_code: courseCode }, section: sectionCode, type,
        term_id: term == null ? null : Number(term), class_dates: dates,
      });
      return true;
    };

    try {
      const stored = JSON.parse(globalThis.localStorage?.getItem?.('room-tba-planner') || 'null');
      if (Array.isArray(stored?.plans)) {
        const termKey = String(term || globalThis.localStorage?.getItem?.('active-term-id') || '');
        const activeId = termKey && stored.activePlanIdByTerm?.[termKey];
        const plan = stored.plans.find(item => item?.id === activeId)
          || stored.plans.find(item => termKey && String(item?.termId) === termKey)
          || stored.plans[0];
        for (const section of plan?.sections || []) {
          if (!section?.stale) add(section.courseCode, section.section, section.type, section);
        }
      }
    } catch { /* No plan times; the planner's own badge remains the reference. */ }

    return offerings;
  }

  function plannerNodeMatches(node, courseCode, section) {
    const text = normalizeText(node?.textContent);
    const escape = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const hasCourse = new RegExp(`(^|[^A-Z0-9])${escape(courseCode)}(?=$|[^A-Z0-9])`, 'i').test(text);
    const hasSection = new RegExp(`(^|[^A-Z0-9-])${escape(section)}(?=$|[\\s,;()/:])`, 'i').test(text);
    return hasCourse && hasSection;
  }

  function validatePlannedSchedule(courses, term) {
    // Validate exactly the times the planner shows. Adding live-cache or DOM
    // rows for the same section can invent a different time and report an
    // overlap the planner does not have.
    const offerings = plannerScheduleOfferings(courses, term);
    const result = data.scheduleConflicts(courses, offerings, term);
    if (result.conflicts.length) {
      const conflict = result.conflicts[0];
      const days = conflict.days.join('/');
      const time = `${formatClock(conflict.start)}–${formatClock(conflict.end)}`;
      return {
        ok: false,
        message: `${conflict.first.courseCode} ${conflict.first.section} overlaps ${conflict.second.courseCode} ${conflict.second.section} in your planner on ${days} (${time}). Create a valid, non-conflicting planner schedule before applying. Courses already in AMIS are not treated as conflicts.`,
      };
    }
    // Missing AMIS time metadata is not evidence of a conflict. The planner's
    // own grid badge covers the cases our cached times cannot see.
    return { ok: true };
  }

  let shownApplyNoticeKey = '';

  function setShadowControlsLocked(view, locked) {
    const root = view?.root;
    if (!root?.querySelectorAll) return;
    if (!view.lockedControls) view.lockedControls = new Map();
    if (locked) {
      for (const ctrl of root.querySelectorAll('button, input, select, textarea, a') || []) {
        if (ctrl?.closest?.('[data-gradesim-unlock]') || ctrl?.hasAttribute?.('data-gradesim-unlock')) continue;
        if (!view.lockedControls.has(ctrl)) {
          view.lockedControls.set(ctrl, {
            disabled: Boolean(ctrl.disabled),
            ariaDisabled: ctrl.getAttribute?.('aria-disabled') ?? null,
            pointerEvents: ctrl.style?.pointerEvents || '',
          });
        }
        if ('disabled' in ctrl) ctrl.disabled = true;
        ctrl.setAttribute?.('aria-disabled', 'true');
        if (ctrl.style) ctrl.style.pointerEvents = 'none';
      }
    } else if (view.lockedControls.size) {
      for (const [ctrl, prev] of view.lockedControls.entries()) {
        if ('disabled' in ctrl) ctrl.disabled = prev.disabled;
        if (prev.ariaDisabled === null) ctrl.removeAttribute?.('aria-disabled');
        else ctrl.setAttribute?.('aria-disabled', prev.ariaDisabled);
        if (ctrl.style) ctrl.style.pointerEvents = prev.pointerEvents;
      }
      view.lockedControls.clear();
    }
  }

  function showApplyNoticeToast() {
    const message = typeof applyNotice === 'string' ? applyNotice : applyNotice?.message || '';
    if (!message || plannerLocked()) return;
    // The AMIS dialog's parent content script shows apply notices at the top
    // level. Showing the same storage notice inside the frame duplicates it.
    const embedded = Boolean(globalThis.window?.parent && globalThis.window.parent !== globalThis.window);
    if (embedded) return;
    const key = `${applyNotice?.at || 0}|${message}|${Boolean(applyNotice?.error)}`;
    if (shownApplyNoticeKey === key) return;
    shownApplyNoticeKey = key;
    plannerToast(message, applyNotice?.error ? 6000 : 4000, { error: Boolean(applyNotice?.error) });
  }

  function syncLockState() {
    const applying = applyLocked();
    const loginBlocked = loginRequired();
    const locked = applying || loginBlocked;
    if (locked) {
      for (const ctrl of document.querySelectorAll?.('button, input, select, textarea, a') || []) {
        if (!disabledHostControls.has(ctrl)) {
          disabledHostControls.set(ctrl, {
            disabled: Boolean(ctrl.disabled),
            ariaDisabled: ctrl.getAttribute?.('aria-disabled') ?? null,
            pointerEvents: ctrl.style?.pointerEvents || '',
          });
        }
        if ('disabled' in ctrl) ctrl.disabled = true;
        ctrl.setAttribute?.('aria-disabled', 'true');
        if (ctrl.style) ctrl.style.pointerEvents = 'none';
      }
    } else if (disabledHostControls.size) {
      for (const [ctrl, prev] of disabledHostControls.entries()) {
        if ('disabled' in ctrl) ctrl.disabled = prev.disabled;
        if (prev.ariaDisabled === null) ctrl.removeAttribute?.('aria-disabled');
        else ctrl.setAttribute?.('aria-disabled', prev.ariaDisabled);
        if (ctrl.style) ctrl.style.pointerEvents = prev.pointerEvents;
      }
      disabledHostControls.clear();
    }

    for (const view of connectViews) {
      setShadowControlsLocked(view, locked);
      view.button.disabled = locked || view.refreshing;
      view.applyButton.disabled = locked;
      view.cancelButton.disabled = locked;
      view.confirmButton.disabled = locked;
      view.lockOverlay.hidden = !applying || loginBlocked;
      view.lockOverlay.setAttribute('aria-hidden', !applying || loginBlocked ? 'true' : 'false');
      // All transient messages go to the top-right toast, never an inline
      // notice that lingers beside the Apply button.
      view.applyNotice.textContent = '';
      view.applyNotice.hidden = true;
      if (view.createScheduleButton) {
        // Curriculum generation is unavailable while an apply run owns AMIS.
        const hasGroups = Array.isArray(view.curriculumGroups) && view.curriculumGroups.length > 0;
        const hasCustom = (view.customSubjects?.length || 0) > 0;
        const customEmpty = view.curriculumYear === CUSTOM_KEY && !hasCustom;
        const curriculumDisabled = locked || !scheduleData || (!hasGroups && !hasCustom)
          || Boolean(view.generating || view.preparing);
        view.createScheduleButton.disabled = curriculumDisabled || customEmpty;
        if (view.topRevealButton) {
          view.topRevealButton.disabled = curriculumDisabled || customEmpty;
        }
        view.curriculumAllButton.disabled = curriculumDisabled || view.curriculumYear === CUSTOM_KEY;
        view.curriculumSelect.disabled = curriculumDisabled;
      }
    }
    if (loginBlocked) showLoginRequiredNotice();
    else showApplyNoticeToast();
    syncHistoryButtons();
    syncPlannerBusyState();
  }

  // Publish the AMIS class list to Room TBA's own planner as live AMIS rows.
  // Its planner uses these rows for search results, drag alternatives and
  // refreshActivePlan, so the stale Room TBA class DB is never used for
  // section names. The AMIS dialog sends the same payload from the parent
  // side; standalone /planner tabs receive it here from the same window.
  function sendLiveClassesToRoomTba(key, node, attempt = 0) {
    const term = Number(cache?.term);
    if (!Number.isFinite(term)) return;
    const classes = typeof data?.roomTbaLiveRows === 'function'
      ? data.roomTbaLiveRows(cache.classes, term)
      : cache.classes;
    livePostTries = attempt + 1;
    try {
      window.postMessage({ type: 'ROOM_TBA_LIVE_CLASSES', term, classes }, location.origin);
    } catch { return; }
    try {
      livePostTimer = setTimeout(() => {
        livePostTimer = null;
        if (livePostKey !== key) return;
        const current = document.querySelector?.('[data-amis-connect]');
        if (!current) return;
        if (current !== node) {
          // The planner remounted after setLiveClasses -> the payload was
          // accepted and Room TBA is now using the AMIS rows.
          livePostNode = current;
          livePostDoneKey = key;
          return;
        }
        if (livePostTries >= 3) return;
        sendLiveClassesToRoomTba(key, current, livePostTries);
      }, 350 * (attempt + 1));
    } catch { /* optional */ }
  }

  // Tell the AMIS parent when the embedded planner is busy (Create / Add /
  // refresh). The parent defers a new live-class message until the work ends,
  // avoiding a Room TBA planner remount under an active automation run.
  function notifyParentPlannerBusy(busy) {
    const embedded = Boolean(globalThis.window?.parent && globalThis.window.parent !== globalThis.window);
    if (!embedded || sentParentBusy === busy) return;
    sentParentBusy = busy;
    try {
      globalThis.window.parent.postMessage({ type: 'ROOM_TBA_PLANNER_BUSY', busy: Boolean(busy) }, AMIS_ORIGIN);
    } catch { /* optional */ }
  }

  function plannerBusyNow() {
    return plannerLocked()
      || [...connectViews].some(item => item?.generating || item?.preparing
        || item?.refreshing || item?.customAdding || item?.createPrompt);
  }

  function syncPlannerBusyState() {
    const busy = plannerBusyNow();
    if (!busy) queueLiveClassesPost();
    notifyParentPlannerBusy(busy);
  }

  // Re-send the cached live rows without reloading the page. Room TBA remounts
  // PlannerScreen and runs refreshActivePlan against the live overlay, which
  // clears a transient stale flag left by its DB-only first mount.
  function requestLiveClassesRefresh(reason = '') {
    if (!Array.isArray(cache?.classes) || !cache.classes.length) return false;
    const embedded = Boolean(globalThis.window?.parent && globalThis.window.parent !== globalThis.window);
    const key = `${Number(cache?.term)}:${cache?.fetchedAt}:${cache?.classes?.length}`;
    // Standalone /planner: if the first post is still being delivered, let it
    // remount the planner instead of stacking a second remount on top of it.
    if (!embedded && livePostTimer && livePostKey === key && livePostDoneKey !== key) return true;
    const now = Date.now();
    if (!liveRefreshWindowStart || now - liveRefreshWindowStart > 30000) {
      liveRefreshWindowStart = now;
      liveRefreshAttempts = 0;
    }
    if (liveRefreshAttempts >= 4) return false;
    liveRefreshAttempts += 1;
    debugLog('requesting live class refresh', { reason, attempt: liveRefreshAttempts });
    if (embedded) {
      try {
        globalThis.window.parent.postMessage({ type: 'ROOM_TBA_REFRESH_LIVE_CLASSES' }, AMIS_ORIGIN);
        return true;
      } catch { return false; }
    }
    // Standalone /planner: Entry.svelte listens to the same window message.
    livePostKey = '';
    livePostDoneKey = '';
    livePostNode = null;
    livePostTries = 0;
    if (livePostTimer) {
      clearTimeout(livePostTimer);
      livePostTimer = null;
    }
    queueLiveClassesPost();
    return true;
  }

  function queueLiveClassesPost() {
    if (!Array.isArray(cache?.classes) || !cache.classes.length) return;
    // Inside the AMIS dialog the parent AMIS content script posts the same
    // message into the frame with the right parent source/origin.
    const embedded = Boolean(globalThis.window?.parent && globalThis.window.parent !== globalThis.window);
    if (embedded) return;
    const node = document.querySelector?.('[data-amis-connect]');
    if (!node) return;
    const term = Number(cache.term);
    if (!Number.isFinite(term)) return;
    const key = `${term}:${cache.fetchedAt}:${cache.classes.length}`;
    if (key !== livePostKey) {
      if (livePostTimer) clearTimeout(livePostTimer);
      livePostTimer = null;
      livePostKey = key;
      livePostDoneKey = '';
      livePostNode = node;
      livePostTries = 0;
      sendLiveClassesToRoomTba(key, node, 0);
      return;
    }
    if (livePostDoneKey === key) return;
    if (node !== livePostNode) {
      // Remount after an accepted live payload; keep the acknowledgment so
      // the same fetch does not trigger another remount loop.
      livePostNode = node;
      livePostDoneKey = key;
    }
  }

  function render() {
    const observedPlanRaw = readPlan();
    if (observedPlanRaw !== lastObservedPlanRaw) {
      lastObservedPlanRaw = observedPlanRaw;
      pendingUnitReconcile = true;
    }
    const observedTermKey = activeTermKey().trim();
    if (observedTermKey && observedTermKey !== lastObservedTermKey) {
      lastObservedTermKey = observedTermKey;
      pendingUnitReconcile = true;
    }
    pruneStaleViews();
    for (const slot of document.querySelectorAll('[data-amis-instructor]')) {
      let view = roots.get(slot);
      if (!view) {
        const host = document.createElement('span');
        host.setAttribute('data-dd-privacy', 'hidden');
        const root = host.attachShadow({ mode: 'closed' });
        const text = document.createElement('span');
        root.append(text); slot.replaceChildren(host); view = text; roots.set(slot, view);
      }
      const names = usable()
        ? instructorNamesFor(slot.dataset.term, slot.dataset.course, slot.dataset.section, slot.dataset.type)
        : undefined;
      const text = names?.length ? names.join(', ') : usable() ? 'No professor is available for this section.' : 'Refresh from AMIS to see the professor.';
      if (view.textContent !== text) view.textContent = text;
    }
    for (const slot of document.querySelectorAll('[data-amis-connect]')) {
      if (roots.has(slot)) continue;
      // A freshly mounted PlannerScreen (first load or live-class remount) may
      // expose the term only now; reconcile against it once the view exists.
      pendingUnitReconcile = true;
      const root = slot.attachShadow({ mode: 'closed' }); roots.set(slot, root);

      const style = document.createElement('style');
      style.textContent = `:host{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;width:100%;box-sizing:border-box}.bar-left,.bar-right{display:inline-flex;align-items:center;flex-wrap:wrap;gap:8px}.bar-right{margin-left:auto}.refresh-btn{font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:6px;padding:6px 10px;cursor:pointer}.refresh-btn:disabled{opacity:.55;cursor:not-allowed}.apply-btn{font:inherit;font-size:15px;font-weight:750;color:#fff;background:linear-gradient(135deg,#991b1b,#7b1113);border:1px solid #5c0c0e;border-radius:8px;padding:10px 20px;min-height:42px;cursor:pointer;box-shadow:0 3px 8px rgba(92,12,14,.32)}.apply-btn:hover:not(:disabled){background:#991b1b;box-shadow:0 4px 10px rgba(92,12,14,.38)}.apply-btn:active:not(:disabled){background:#5c0c0e}.apply-btn:disabled{opacity:.55;cursor:not-allowed;box-shadow:none}.refresh-btn:focus-visible,.apply-btn:focus-visible,.modal-btn:focus-visible{outline:3px solid #bd8618;outline-offset:2px}.reveal-top-btn{font:800 11px/1.15 system-ui,sans-serif;letter-spacing:.05em;color:#fff;background:linear-gradient(135deg,#b45309,#7b1113);border:1px solid #7b1113;border-radius:7px;padding:7px 12px;cursor:pointer;box-shadow:0 2px 8px #7b111340;white-space:nowrap}.reveal-top-btn:hover:not(:disabled){background:linear-gradient(135deg,#d97706,#991b1b);box-shadow:0 4px 12px #7b111355}.reveal-top-btn:disabled{opacity:.45;cursor:not-allowed;box-shadow:none}.reveal-top-btn:focus-visible{outline:3px solid #bd8618;outline-offset:2px}.history-btn{font:inherit;font-size:12px;font-weight:650;color:#44403c;background:#fff;border:1px solid #d6d3d1;border-radius:6px;padding:6px 10px;cursor:pointer;white-space:nowrap}.history-btn:hover:not(:disabled){background:#f5f5f4;border-color:#a8a29e}.history-btn:disabled{opacity:.45;cursor:not-allowed}.history-btn:focus-visible{outline:3px solid #bd8618;outline-offset:2px}.curriculum-bar{display:flex;align-items:center;flex-wrap:wrap;gap:8px;width:100%;margin-top:6px;padding:8px 10px;border:1px solid #e7e5e4;border-radius:8px;background:#fafaf9}.curriculum-label{font-size:12px;font-weight:700;color:#57534e;text-transform:uppercase;letter-spacing:.04em}.curriculum-select{font:inherit;font-size:12px;padding:5px 8px;border:1px solid #d6d3d1;border-radius:6px;background:#fff;color:#292524}.curriculum-select option[value="__custom__"]{color:#1d4ed8;font-weight:800;background:#eff6ff}.curriculum-btn{font:inherit;font-size:12px;font-weight:650;color:#7b1113;background:#fff;border:1px solid #c9a9a9;border-radius:6px;padding:5px 10px;cursor:pointer;white-space:nowrap}.curriculum-btn:hover:not(:disabled){background:#fdf2f2}.curriculum-btn:disabled{opacity:.5;cursor:not-allowed}.curriculum-codes{display:flex;flex-wrap:wrap;gap:4px;width:100%}.curriculum-chip{font-size:11px;font-weight:650;color:#44403c;background:#fff;border:1px solid #d6d3d1;border-radius:999px;padding:2px 8px;white-space:nowrap}.curriculum-status{font-size:11px;font-weight:600;color:#166534;margin-left:auto}.apply-notice{font-size:12px;font-weight:600;color:#166534;background:#dcfce7;border:1px solid #86efac;border-radius:6px;padding:4px 10px}.apply-notice--error{color:#991b1b;background:#fef2f2;border-color:#dc2626}.modal-backdrop{position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px}.modal-card{max-width:440px;width:100%;background:#fff;color:#292524;border:1px solid #d6d3d1;border-radius:10px;padding:20px;box-shadow:0 12px 32px rgba(0,0,0,.3)}.modal-title{margin:0 0 8px;font-size:16px;font-weight:700;color:#7b1113}.modal-body{margin:0 0 16px;font-size:13px;line-height:1.5;color:#44403c}.modal-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}.modal-btn{font:inherit;font-weight:600;border-radius:6px;padding:7px 14px;cursor:pointer}.modal-btn--cancel{background:#fff;color:#292524;border:1px solid #d6d3d1}.modal-btn--confirm{background:#7b1113;color:#fff;border:1px solid #5c0c0e}.modal-btn--danger{background:#fff;color:#991b1b;border:1px solid #dc2626}.lock-overlay{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;background-color:rgba(123,17,19,.28);background-image:linear-gradient(to right,rgba(220,38,38,.5) 1px,transparent 1px),linear-gradient(to bottom,rgba(220,38,38,.5) 1px,transparent 1px);background-size:24px 24px;cursor:wait;user-select:none;pointer-events:all}.lock-message{max-width:520px;padding:20px 28px;border:2px solid #dc2626;border-radius:10px;background:#7b1113;color:#fff;font-size:16px;font-weight:700;line-height:1.5;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,.45)}.lock-card{display:flex;flex-direction:column;align-items:center;gap:12px;max-width:560px}.lock-unlock{font:inherit;font-size:13px;font-weight:650;color:#7b1113;background:#fff;border:1px solid #fff;border-radius:8px;padding:8px 16px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.25)}.lock-unlock:hover{background:#fdf2f2}.curriculum-btn--create{color:#fff;background:linear-gradient(135deg,#b45309,#7b1113);border-color:#7b1113;font-weight:800;letter-spacing:.03em;box-shadow:0 2px 8px #7b111340}.curriculum-btn--create:hover:not(:disabled){background:linear-gradient(135deg,#d97706,#991b1b);box-shadow:0 4px 12px #7b111355}.curriculum-btn--create:disabled{background:#a8a29e;border-color:#a8a29e;color:#fff}.curriculum-btn--mini{padding:3px 8px;font-size:11px}.curriculum-custom__head .curriculum-btn--mini{padding:4px 10px;border-radius:999px;color:#991b1b;border-color:#fecaca;background:#fff5f5}.curriculum-custom__head .curriculum-btn--mini:hover:not(:disabled){background:#fee2e2}.curriculum-custom{display:flex;flex-direction:column;gap:8px;width:100%;padding:11px;border:1px solid #e7e5e4;border-radius:10px;background:#fff;box-shadow:0 2px 8px #0000000a}.curriculum-custom__head{display:flex;align-items:center;gap:8px;padding-bottom:7px;border-bottom:1px solid #f5f5f4}.curriculum-custom__head>span:first-child{font-size:12px;font-weight:800;color:#7b1113;letter-spacing:.01em;margin-right:auto}.curriculum-custom__count{font-size:10px;font-weight:800;color:#57534e;background:#f5f5f4;border:1px solid #e7e5e4;border-radius:999px;padding:2px 7px;white-space:nowrap}.curriculum-custom__addrow{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:7px;align-items:stretch}.curriculum-custom__addbox{display:flex;align-items:center;min-width:0;height:36px;padding:0 9px;border:1px solid #d6d3d1;border-radius:8px;background:#fff;box-shadow:inset 0 1px 2px #00000005}.curriculum-custom__addbox:focus-within{outline:2px solid #bbf7d0;border-color:#16a34a}.curriculum-custom__addbox input{flex:1;min-width:0;border:0;outline:0;background:transparent;font:inherit;font-size:12px;color:#292524;padding:0}.curriculum-custom__addrow .curriculum-custom__add{height:36px;font:800 12px/1 system-ui,sans-serif;color:#15803d;background:#f0fdf4;border:1px solid #86efac;border-radius:8px;padding:0 14px;cursor:pointer;box-shadow:0 1px 2px #00000005}.curriculum-custom__addrow .curriculum-custom__add:hover:not(:disabled){background:#dcfce7;border-color:#4ade80;color:#166534}.curriculum-custom__addrow .curriculum-custom__add:disabled{opacity:.45;cursor:not-allowed}.curriculum-custom__rows{display:flex;flex-direction:column;gap:6px}.curriculum-custom__course{display:flex;flex-direction:column;gap:7px;padding:9px 10px;border:1px solid #e7e5e4;border-radius:9px;background:#fff;box-shadow:0 1px 2px #00000005}.curriculum-custom__course-head{display:flex;align-items:center;justify-content:space-between;gap:8px}.curriculum-custom__course-index{font-size:11px;font-style:italic;font-weight:600;color:#78716c}.curriculum-custom__course-remove{font:700 10px/1 system-ui,sans-serif;color:#b91c1c;background:#fff5f5;border:1px solid #fecaca;border-radius:6px;padding:5px 8px;cursor:pointer}.curriculum-custom__course-remove:hover{background:#fee2e2;border-color:#fca5a5}.curriculum-custom__course-body{display:flex;flex-direction:column;gap:1px;min-width:0}.curriculum-custom__course-body strong{font-size:12px;font-weight:800;color:#292524;letter-spacing:.01em}.curriculum-custom__course-body span{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:10px;font-weight:500;line-height:1.35;color:#78716c}.curriculum-custom__empty{padding:10px 8px;border:1px dashed #e7e5e4;border-radius:8px;background:#fafaf9;text-align:center;font-size:11px;font-weight:500;line-height:1.4;color:#78716c}.curriculum-custom__status{font-size:11px;font-weight:600;line-height:1.35;color:#57534e;min-height:16px;padding-top:2px}.create-warning{font:600 13px/1.55 system-ui,sans-serif;color:#7b1113}.create-warning strong{display:block;margin-bottom:4px;font:900 16px/1.2 system-ui,sans-serif;letter-spacing:.04em;color:#991b1b}.create-warning em{font-style:italic;font-weight:900;color:#b45309}.reveal-backdrop{position:fixed;inset:0;z-index:2147483644;background:radial-gradient(circle at 50% 30%,#3b0a0c 0,#09090b 58%,#000 100%);display:flex;align-items:center;justify-content:center;padding:18px;pointer-events:all;overflow:auto}.reveal-card{width:min(940px,96vw);max-height:92vh;overflow:auto;border:2px solid #d97706;border-radius:16px;background:linear-gradient(160deg,#1c1917,#292524);color:#fff;box-shadow:0 24px 80px #000,0 0 0 1px #f59e0b55,0 0 40px #b4530955;padding:22px}.reveal-kicker{font:800 12px/1.2 system-ui,sans-serif;letter-spacing:.18em;color:#fbbf24;text-transform:uppercase;text-align:center}.reveal-headline{margin:8px 0 10px;font:900 26px/1.15 system-ui,sans-serif;text-align:center;color:#fff;text-transform:uppercase;text-shadow:0 2px 18px #f59e0b55}.reveal-sub{text-align:center;color:#fde68a;font:600 13px/1.45 system-ui,sans-serif}.reveal-warning{margin:10px auto 4px;max-width:820px;text-align:center;color:#fde68a;font:600 13px/1.5 system-ui,sans-serif}.reveal-warning strong{display:block;color:#fbbf24;font:900 16px/1.2 system-ui,sans-serif;letter-spacing:.08em;margin-bottom:3px}.reveal-warning em{font-style:italic;font-weight:900;color:#fff}.reveal-schedule-image{display:block;width:100%;max-height:44vh;object-fit:contain;margin:10px auto 4px;border:1px solid #f59e0b66;border-radius:10px;background:#fff;box-shadow:0 12px 32px #0008}.reveal-meta{margin:4px 0 8px;text-align:center;color:#a8a29e;font:600 11px/1.35 system-ui,sans-serif}.reveal-verdict{margin:14px auto;max-width:760px;padding:10px 14px;border-radius:10px;text-align:center;font:800 14px/1.4 system-ui,sans-serif}.reveal-verdict--clean{background:#052e16;border:1px solid #10b981;color:#bbf7d0;box-shadow:0 0 22px #10b98133}.reveal-verdict--chaos{background:#4c0519;border:1px solid #f43f5e;color:#ffe4e6;box-shadow:0 0 22px #f43f5e33}.reveal-grid-preview{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:7px;margin:14px 0;max-height:34vh;overflow:auto;padding:2px}.reveal-course{padding:7px 9px;border-radius:7px;background:#0c0a09;border:1px solid #44403c;font:600 12px/1.35 system-ui,sans-serif}.reveal-course strong{color:#fbbf24}.reveal-course span{display:block;color:#d6d3d1;font-size:11px}.reveal-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:16px}.reveal-btn{font:800 13px/1.2 system-ui,sans-serif;border-radius:8px;padding:10px 16px;cursor:pointer;border:1px solid #57534e;background:#fff;color:#292524}.reveal-btn--download{background:linear-gradient(135deg,#f59e0b,#b45309);border-color:#b45309;color:#fff;text-decoration:none;display:inline-flex;align-items:center}.reveal-btn--apply{background:#fff;color:#7b1113;border-color:#fca5a5}.reveal-btn--ghost{background:transparent;color:#fde68a;border-color:#a16207}.reveal-btn:hover{filter:brightness(1.08)}.reveal-btn:disabled{opacity:.5;cursor:not-allowed}.reveal-stage{position:fixed;inset:0;z-index:2147483644;display:flex;align-items:center;justify-content:center;padding:20px;background:radial-gradient(circle at 50% 25%,#4c0519 0,#18181b 55%,#000 100%);color:#fff;overflow:hidden}.reveal-stage:before{content:"";position:absolute;inset:-30%;background:conic-gradient(from 0deg,transparent 0deg,#f59e0b22 40deg,transparent 80deg,#dc262622 150deg,transparent 200deg);animation:gradesim-reveal-spin 8s linear infinite}.reveal-stage:after{content:"";position:absolute;inset:0;pointer-events:none;background-image:repeating-linear-gradient(0deg,#ffffff06 0 1px,transparent 1px 4px),linear-gradient(#f59e0b0b 1px,transparent 1px),linear-gradient(90deg,#f59e0b0b 1px,transparent 1px);background-size:auto,52px 52px,52px 52px;animation:gradesim-reveal-scan 2.6s linear infinite;mix-blend-mode:screen}.reveal-stage--climax{animation:gradesim-reveal-flash .45s ease-out}.reveal-countdown{height:64px;margin:6px 0 0;font:900 64px/1 ui-monospace,SFMono-Regular,Menlo,monospace;color:#fbbf24;text-shadow:0 0 30px #f59e0b,0 0 70px #ef4444;letter-spacing:.08em}.reveal-stage__card{position:relative;z-index:1;width:min(720px,94vw);text-align:center;border:1px solid #f59e0b66;border-radius:18px;background:#0c0a09dd;padding:26px;box-shadow:0 22px 90px #000,inset 0 0 50px #f59e0b12;animation:gradesim-reveal-pulse 1.5s ease-in-out infinite}.reveal-stage__kicker{font:900 12px/1.2 system-ui,sans-serif;letter-spacing:.2em;color:#fbbf24}.reveal-stage__title{margin:10px 0 4px;font:900 28px/1.15 system-ui,sans-serif;text-transform:uppercase;color:#fff;text-shadow:0 0 24px #f59e0b88}.reveal-stage__status{min-height:22px;margin:12px 0;font:700 14px/1.4 system-ui,sans-serif;color:#fde68a}.reveal-reel{display:flex;flex-direction:column;gap:6px;margin:16px auto;width:min(430px,88vw);padding:12px;border-radius:10px;background:#000;border:1px solid #f59e0b55;box-shadow:inset 0 0 30px #f59e0b18}.reveal-reel__line{font:800 18px/1.25 ui-monospace,SFMono-Regular,Menlo,monospace;color:#fbbf24;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;letter-spacing:.04em}.reveal-reel__line:nth-child(2){color:#f97316;opacity:.85}.reveal-reel__line:nth-child(3){color:#fb923c;opacity:.55}.reveal-progress{height:10px;border-radius:999px;background:#292524;border:1px solid #57534e;overflow:hidden;margin:16px 0}.reveal-progress span{display:block;height:100%;width:0;background:linear-gradient(90deg,#dc2626,#f59e0b,#fde68a);box-shadow:0 0 18px #f59e0b;transition:width .25s ease}.reveal-stage__skip{margin-top:6px;font:700 12px/1.2 system-ui,sans-serif;background:transparent;color:#e7e5e4;border:1px solid #57534e;border-radius:7px;padding:7px 12px;cursor:pointer}.reveal-stage__skip:hover{background:#292524}@keyframes gradesim-reveal-spin{to{transform:rotate(360deg)}}@keyframes gradesim-reveal-pulse{0%,100%{box-shadow:0 22px 90px #000,inset 0 0 50px #f59e0b12,0 0 0 1px #f59e0b22}50%{box-shadow:0 22px 110px #000,inset 0 0 70px #f59e0b22,0 0 28px #f59e0b33}}@keyframes gradesim-reveal-scan{to{background-position:0 4px,0 52px,52px 0}}@keyframes gradesim-reveal-flash{0%{filter:brightness(1)}18%{filter:brightness(2.6);background:#fff}38%{filter:brightness(1.4);background:#fef3c7}100%{filter:brightness(1)}}@media(max-width:640px){.reveal-headline{font-size:20px}.reveal-stage__title{font-size:22px}.reveal-card{padding:16px}}[hidden]{display:none!important}`;

      const leftGroup = document.createElement('div');
      leftGroup.className = 'bar-left';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'refresh-btn';
      button.textContent = 'Refresh classes from AMIS';
      if (button.style) button.style.cssText = 'font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:6px;padding:6px 10px;cursor:pointer';
      const status = document.createElement('span');
      status.setAttribute('role', 'status');
      if (status.style) status.style.marginLeft = '8px';
      const topRevealButton = document.createElement('button');
      topRevealButton.type = 'button';
      topRevealButton.className = 'reveal-top-btn';
      topRevealButton.setAttribute('data-gradesim-reveal-top', 'true');
      topRevealButton.textContent = 'PREDICT MY NEXT SEMESTER SCHEDULE';
      topRevealButton.disabled = true;
      leftGroup.append(button, status, topRevealButton);

      const rightGroup = document.createElement('div');
      rightGroup.className = 'bar-right';

      const undoButton = document.createElement('button');
      undoButton.type = 'button';
      undoButton.className = 'history-btn';
      undoButton.setAttribute('data-action', 'planner-undo');
      undoButton.textContent = 'Undo (Ctrl + Z)';
      undoButton.title = 'Undo the last planner change';
      undoButton.disabled = true;

      const redoButton = document.createElement('button');
      redoButton.type = 'button';
      redoButton.className = 'history-btn';
      redoButton.setAttribute('data-action', 'planner-redo');
      redoButton.textContent = 'Redo (Ctrl + Y)';
      redoButton.title = 'Redo the last undone planner change';
      redoButton.disabled = true;

      const applyNoticeEl = document.createElement('span');
      applyNoticeEl.className = 'apply-notice';
      applyNoticeEl.setAttribute('role', 'status');
      applyNoticeEl.setAttribute('data-amis-apply-notice', 'true');
      applyNoticeEl.hidden = true;

      const applyButton = document.createElement('button');
      applyButton.type = 'button';
      applyButton.className = 'apply-btn';
      applyButton.setAttribute('data-action', 'apply-to-amis');
      applyButton.textContent = 'Apply to AMIS';
      rightGroup.append(undoButton, redoButton, applyNoticeEl, applyButton);

      const confirmModal = document.createElement('div');
      confirmModal.className = 'modal-backdrop';
      confirmModal.hidden = true;
      confirmModal.setAttribute('role', 'alertdialog');
      confirmModal.setAttribute('aria-modal', 'true');
      confirmModal.setAttribute('data-amis-confirm-modal', 'true');

      const warningModal = document.createElement('div');
      warningModal.className = 'modal-backdrop';
      warningModal.hidden = true;
      warningModal.setAttribute('role', 'alertdialog');
      warningModal.setAttribute('aria-modal', 'true');
      warningModal.setAttribute('data-amis-conflict-modal', 'true');
      const warningCard = document.createElement('div');
      warningCard.className = 'modal-card';
      const warningTitle = document.createElement('h2');
      warningTitle.className = 'modal-title';
      warningTitle.textContent = 'Schedule needs attention';
      warningTitle.id = `gradesim-conflict-title-${connectViews.size + 1}`;
      const warningBody = document.createElement('p');
      warningBody.className = 'modal-body';
      warningBody.id = `gradesim-conflict-description-${connectViews.size + 1}`;
      const warningActions = document.createElement('div');
      warningActions.className = 'modal-actions';
      const warningClose = document.createElement('button');
      warningClose.type = 'button';
      warningClose.className = 'modal-btn modal-btn--cancel';
      warningClose.textContent = 'Close';
      warningModal.setAttribute('aria-labelledby', warningTitle.id);
      warningModal.setAttribute('aria-describedby', warningBody.id);
      warningActions.append(warningClose);
      warningCard.append(warningTitle, warningBody, warningActions);
      warningModal.append(warningCard);

      const modalCard = document.createElement('div');
      modalCard.className = 'modal-card';
      const modalTitle = document.createElement('h2');
      modalTitle.className = 'modal-title';
      modalTitle.textContent = 'Apply Schedule to AMIS?';
      modalTitle.id = `gradesim-apply-title-${connectViews.size + 1}`;
      const modalBody = document.createElement('p');
      modalBody.className = 'modal-body';
      modalBody.textContent = 'Continuing will remove your current AMIS schedule/bookmarked courses and replace it with the applied planner schedule. Do you want to continue?';
      modalBody.id = `gradesim-apply-description-${connectViews.size + 1}`;
      confirmModal.setAttribute('aria-labelledby', modalTitle.id);
      confirmModal.setAttribute('aria-describedby', modalBody.id);

      const modalActions = document.createElement('div');
      modalActions.className = 'modal-actions';
      const cancelButton = document.createElement('button');
      cancelButton.type = 'button';
      cancelButton.className = 'modal-btn modal-btn--cancel';
      cancelButton.setAttribute('data-action', 'cancel-apply');
      cancelButton.textContent = 'Cancel';

      const confirmButton = document.createElement('button');
      confirmButton.type = 'button';
      confirmButton.className = 'modal-btn modal-btn--confirm';
      confirmButton.setAttribute('data-action', 'confirm-apply');
      confirmButton.textContent = 'Yes, Continue';
      modalActions.append(cancelButton, confirmButton);
      modalCard.append(modalTitle, modalBody, modalActions);
      confirmModal.append(modalCard);

      const lockOverlay = document.createElement('div');
      lockOverlay.className = 'lock-overlay';
      lockOverlay.hidden = true;
      lockOverlay.setAttribute('role', 'alert');
      lockOverlay.setAttribute('aria-live', 'assertive');
      lockOverlay.setAttribute('data-gradesim-lock-overlay', 'true');
      const lockCard = document.createElement('div');
      lockCard.className = 'lock-card';
      const lockMessage = document.createElement('div');
      lockMessage.className = 'lock-message';
      lockMessage.textContent = WAIT_MESSAGE;
      // Escape hatch: an AMIS tab that was closed or never opened cannot keep
      // the planner locked. The timeout also clears it, but this is immediate.
      const lockUnlock = document.createElement('button');
      lockUnlock.type = 'button';
      lockUnlock.className = 'lock-unlock';
      lockUnlock.setAttribute('data-gradesim-unlock', 'true');
      lockUnlock.textContent = 'AMIS is closed or stuck? Unlock the planner';
      lockUnlock.addEventListener('click', () => {
        const unlocked = applyState?.active
          ? { ...applyState, active: false, status: 'failed', message: 'The planner was unlocked by the user.' }
          : applyState;
        applyState = unlocked;
        applyNotice = { message: 'Planner unlocked. Apply again when AMIS is open.', error: false, at: Date.now() };
        try {
          chrome.storage.local.set?.({ amisApplySchedule: unlocked, amisApplyNotice: applyNotice });
        } catch { /* optional */ }
        syncLockState();
      });
      lockCard.append(lockMessage, lockUnlock);
      lockOverlay.append(lockCard);

      // Programme + curriculum picker. Both dropdowns start on a placeholder so a
      // fresh tab never looks like a programme was already chosen.
      const curriculumBar = document.createElement('div');
      curriculumBar.className = 'curriculum-bar';
      curriculumBar.setAttribute('data-gradesim-curriculum', 'true');

      const programWrap = document.createElement('div');
      programWrap.className = 'curriculum-row';
      const programLabel = document.createElement('span');
      programLabel.className = 'curriculum-label';
      programLabel.textContent = 'Your program';
      const programSelect = document.createElement('select');
      programSelect.className = 'curriculum-select';
      programSelect.setAttribute('aria-label', 'Your program');
      programWrap.append(programLabel, programSelect);

      const curriculumWrap = document.createElement('div');
      curriculumWrap.className = 'curriculum-row';
      const curriculumLabel = document.createElement('span');
      curriculumLabel.className = 'curriculum-label';
      curriculumLabel.textContent = 'Curriculum';
      const curriculumSelect = document.createElement('select');
      curriculumSelect.className = 'curriculum-select';
      curriculumSelect.setAttribute('aria-label', 'Curriculum year and semester');
      curriculumWrap.append(curriculumLabel, curriculumSelect);

      const createScheduleButton = document.createElement('button');
      createScheduleButton.type = 'button';
      createScheduleButton.className = 'curriculum-btn curriculum-btn--create';
      createScheduleButton.textContent = 'Create a Schedule';
      const curriculumAllButton = document.createElement('button');
      curriculumAllButton.type = 'button';
      curriculumAllButton.className = 'curriculum-btn';
      curriculumAllButton.textContent = 'Display All Subjects';
      // Browse all courses sits under the grey curriculum block.
      const browseAllButton = document.createElement('button');
      browseAllButton.type = 'button';
      browseAllButton.className = 'curriculum-btn curriculum-btn--browse';
      browseAllButton.setAttribute('data-gradesim-browse', 'true');
      browseAllButton.textContent = 'Browse all courses';

      const customSchedule = document.createElement('div');
      customSchedule.className = 'curriculum-custom';
      customSchedule.hidden = true;
      customSchedule.setAttribute('data-gradesim-custom', 'true');
      const customHead = document.createElement('div');
      customHead.className = 'curriculum-custom__head';
      const customTitle = document.createElement('span');
      customTitle.textContent = 'Add your own schedule';
      const customCount = document.createElement('span');
      customCount.className = 'curriculum-custom__count';
      customCount.textContent = '0 subjects';
      const customClear = document.createElement('button');
      customClear.type = 'button';
      customClear.className = 'curriculum-btn curriculum-btn--mini';
      customClear.textContent = 'Clear';
      customHead.append(customTitle, customCount, customClear);
      const customAdd = document.createElement('div');
      customAdd.className = 'curriculum-custom__addrow';
      const customInput = document.createElement('input');
      customInput.type = 'search';
      customInput.placeholder = 'Add subject 1 — e.g. CMSC 100';
      customInput.autocomplete = 'off';
      customInput.setAttribute('data-gradesim-custom-input', 'true');
      const customAddBox = document.createElement('div');
      customAddBox.className = 'curriculum-custom__addbox';
      customAddBox.append(customInput);
      const customAddButton = document.createElement('button');
      customAddButton.type = 'button';
      customAddButton.className = 'curriculum-custom__add';
      customAddButton.textContent = 'Add';
      customAdd.append(customAddBox, customAddButton);
      const customRows = document.createElement('div');
      customRows.className = 'curriculum-custom__rows';
      const customStatus = document.createElement('div');
      customStatus.className = 'curriculum-custom__status';
      customStatus.setAttribute('role', 'status');
      const customDatalist = document.createElement('datalist');
      customDatalist.id = `gradesim-custom-subjects-${Date.now()}`;
      customInput.setAttribute('list', customDatalist.id);
      customSchedule.append(customHead, customAdd, customRows, customStatus, customDatalist);

      const curriculumStatus = document.createElement('span');
      curriculumStatus.className = 'curriculum-status';
      curriculumStatus.setAttribute('role', 'status');
      const curriculumCodes = document.createElement('div');
      curriculumCodes.className = 'curriculum-codes';
      const generatedList = document.createElement('div');
      generatedList.className = 'curriculum-generated';
      curriculumBar.append(programWrap, curriculumWrap, createScheduleButton,
        curriculumAllButton, browseAllButton, customSchedule, curriculumStatus, curriculumCodes,
        generatedList);

      root.append(style, leftGroup, rightGroup, confirmModal, warningModal, lockOverlay);

      const view = {
        slot,
        root,
        button,
        status,
        applyButton,
        applyNotice: applyNoticeEl,
        undoButton,
        redoButton,
        curriculumBar,
        programSelect,
        browseAllButton,
        curriculumSelect,
        curriculumCodes,
        curriculumStatus,
        curriculumAllButton,
        createScheduleButton,
        topRevealButton,
        customSchedule,
        customRows,
        customStatus,
        customDatalist,
        customInput,
        customAddButton,
        customCount,
        customClear,
        customSubjects: readCustomSubjects(),
        customAdding: false,
        curriculumYear: '',
        curriculumGroups: [],
        programCode: '',
        showAllSubjects: false,
        confirmModal,
        warningModal,
        warningBody,
        warningClose,
        cancelButton,
        confirmButton,
        lockOverlay,
        refreshing: false,
        generating: false,
        preparing: false,
        createPrompt: null,
        confirmedCourses: null,
        generatedList,
      };
      connectViews.add(view);

      undoButton.addEventListener('click', () => { undoPlanner(); });
      redoButton.addEventListener('click', () => { redoPlanner(); });
      programSelect.addEventListener('change', () => {
        if (plannerLocked()) return;
        const option = programSelect.selectedOptions?.[0];
        if (!option || !option.value) {
          view.programCode = '';
          programState.code = '';
          writeSession(PROGRAM_SESSION_KEY, '');
          reportProgram('');
          view.showAllSubjects = false;
          rebuildCurriculum(view);
          return;
        }
        chooseProgram(view, option);
      });
      installBrowseButton(view);

      if (scheduleData) {
        curriculumSelect.disabled = true;
        createScheduleButton.disabled = true;
        topRevealButton.disabled = true;
        curriculumAllButton.disabled = true;
        bindProgramSelect(view);
      } else {
        curriculumSelect.disabled = true;
        createScheduleButton.disabled = true;
        topRevealButton.disabled = true;
        curriculumAllButton.disabled = true;
      }
      curriculumSelect.addEventListener('change', () => {
        if (plannerLocked()) return;
        view.curriculumYear = curriculumSelect.value;
        view.showAllSubjects = false;
        curriculumSelect.style.color = '#292524';
        curriculumSelect.style.fontWeight = '400';
        writeSession(YEAR_SESSION_KEY, view.curriculumYear);
        clearGeneratedSchedule(view);
        renderCurriculumCodes(view);
        renderCustomSchedule(view);
        view.curriculumStatus.textContent = view.curriculumYear === CUSTOM_KEY
          ? ''
          : 'Curriculum changed. Press Create a Schedule.';
        syncLockState();
      });
      curriculumAllButton.addEventListener('click', () => {
        if (plannerLocked()) return;
        view.showAllSubjects = !view.showAllSubjects;
        renderCurriculumCodes(view);
      });
      customClear.addEventListener('click', () => {
        if (plannerLocked()) return;
        view.customSubjects = [];
        if (view.customInput) view.customInput.value = '';
        writeCustomSubjects(view);
        resetCustomRows(view, true);
        renderCurriculumCodes(view);
        view.customStatus.textContent = 'Custom schedule cleared.';
        syncLockState();
      });
      const submitCustomSubject = () => {
        if (plannerLocked()) return;
        addCustomSubject(view, view.customInput.value).catch(error => {
          view.customStatus.textContent = error?.message || 'Could not add that subject.';
        });
      };
      customAddButton.addEventListener('click', submitCustomSubject);
      customInput.addEventListener('keydown', event => {
        if (plannerLocked()) return;
        if (event.key !== 'Enter') return;
        event.preventDefault();
        submitCustomSubject();
      });
      createScheduleButton.addEventListener('click', () => { requestCreateSchedule(view, curriculumSelect.value); });
      topRevealButton.addEventListener('click', () => {
        requestCreateSchedule(view, view.curriculumSelect.value, { reveal: true });
      });
      if (scheduleData) renderCurriculumCodes(view);
      mountCurriculum(view);
      syncHistoryButtons();
      setTimeout(() => showPendingReveal(view), 900);

      button.addEventListener('click', async () => {
        if (plannerLocked()) return;
        const term = slot.dataset.term;
        const hasCache = classesForTerm(term).length > 0;
        const requestedAt = Date.now();
        let pendingRefresh = false;
        view.refreshing = true;
        syncPlannerBusyState();
        button.disabled = true;
        if (view.createScheduleButton) view.createScheduleButton.disabled = true;
        syncHistoryButtons();
        status.textContent = hasCache ? 'Refreshing in the background…' : 'Refreshing…';
        startClassRefreshOverlay(term);
        try {
          // With a cache, return immediately and let storage update the status.
          // Without one, wait for the background fetch so Create a Schedule can
          // use the classes right away.
          const result = await chrome.runtime.sendMessage({ type: 'AMIS_INSTRUCTORS_REFRESH', term, wait: !hasCache });
          pendingRefresh = Boolean(result?.pending);
          if (!result?.ok) {
            status.textContent = result?.error || 'Open AMIS and log in, then try again.';
          } else if (result.pending) {
            refreshStatuses.set(status, requestedAt);
            if (!showRefreshState(status, requestedAt)) status.textContent = 'Refreshing in the background…';
          } else {
            const took = Number(result.ms);
            status.textContent = `Updated on this device${result.count ? ` (${result.count} classes)` : ''}${took > 0 ? ` in ${(took / 1000).toFixed(1)}s` : ''}.`;
          }
        } catch { status.textContent = 'Reload this page after updating GradeSim.'; }
        finally {
          if (!pendingRefresh) stopClassRefreshOverlay();
          view.refreshing = false;
          button.disabled = plannerLocked();
          if (view.createScheduleButton) {
            view.createScheduleButton.disabled = plannerLocked() || view.generating || view.preparing || !view.programCode;
          }
          syncHistoryButtons();
          syncPlannerBusyState();
        }
      });

      applyButton.addEventListener('click', () => {        if (plannerLocked()) return;
        const courses = extractPlannedCourses(slot.dataset?.term);
        if (!courses.length) {
          warningBody.textContent = 'Add at least one scheduled course to your plan before applying it to AMIS.';
          warningModal.hidden = false;
          warningClose.focus();
          return;
        }
        const term = Number(slot.dataset?.term) || Number(cache?.term) || null;
        const validation = validatePlannedSchedule(courses, term);
        if (!validation.ok) {
          warningBody.textContent = validation.message;
          warningModal.hidden = false;
          warningClose.focus();
          return;
        }
        view.confirmedCourses = courses;
        confirmModal.hidden = false;
        confirmModal.setAttribute('data-open', 'true');
        cancelButton.focus();
      });

      const closeConfirmation = () => {
        confirmModal.hidden = true;
        confirmModal.setAttribute('data-open', 'false');
        view.confirmedCourses = null;
        applyButton.focus();
      };
      cancelButton.addEventListener('click', closeConfirmation);
      confirmModal.addEventListener('click', event => {
        if (event.target === confirmModal) closeConfirmation();
      });
      confirmModal.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeConfirmation();
        }
      });

      const closeWarning = () => {
        warningModal.hidden = true;
        applyButton.focus();
      };
      warningClose.addEventListener('click', closeWarning);
      warningModal.addEventListener('click', event => {
        if (event.target === warningModal) closeWarning();
      });
      warningModal.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeWarning();
        }
      });

      confirmButton.addEventListener('click', async () => {
        if (plannerLocked()) return;
        confirmModal.hidden = true;
        confirmModal.setAttribute('data-open', 'false');
        const plannedCourses = view.confirmedCourses || [];
        view.confirmedCourses = null;
        if (!plannedCourses.length) {
          status.textContent = 'Add at least one scheduled course to your plan before applying it to AMIS.';
          return;
        }
        const term = Number(slot.dataset?.term) || Number(cache?.term) || null;
        const courses = coursesForAmis(plannedCourses, term);
        const payload = {
          active: true,
          status: 'applying',
          term,
          courses,
          pendingCourses: courses,
          startedAt: Date.now(),
        };
        applyState = payload;
        applyNotice = null;
        syncLockState();
        await chrome.storage.local.set?.({ amisApplySchedule: payload, amisApplyNotice: null });
        if (globalThis.window?.parent && globalThis.window.parent !== globalThis.window) {
          globalThis.window.parent.postMessage({ type: 'ROOM_TBA_APPLY_AMIS', payload }, AMIS_ORIGIN);
        } else if (chrome.runtime?.sendMessage) {
          try {
            const res = await chrome.runtime.sendMessage({ type: 'AMIS_APPLY_SCHEDULE', payload });
            if (!res?.ok) {
              const error = res?.error || 'Could not open AMIS enrollment. Your planner schedule is unchanged.';
              applyState = { ...payload, active: false, status: 'failed', message: error };
              applyNotice = { message: error, error: true, at: Date.now() };
              await chrome.storage.local.set?.({ amisApplySchedule: applyState, amisApplyNotice: applyNotice });
              status.textContent = error;
              syncLockState();
            }
          } catch {
            const error = 'Could not reach the GradeSim extension background. Your planner schedule is unchanged.';
            applyState = { ...payload, active: false, status: 'failed', message: error };
            applyNotice = { message: error, error: true, at: Date.now() };
            await chrome.storage.local.set?.({ amisApplySchedule: applyState, amisApplyNotice: applyNotice });
            status.textContent = error;
            syncLockState();
          }
        }
      });

      syncLockState();
    }
    // Do not hand a fresh class list to Room TBA while it is generating,
    // refreshing or applying: its live overlay can re-render the grid under
    // the automation.
    syncPlannerBusyState();
    if (pendingUnitReconcile && !plannerBusyNow()) {
      pendingUnitReconcile = false;
      void ensureActivePlanUnits().catch(() => { /* reconcile is best effort */ });
    }
    document.documentElement.dataset.gradesimConnected = 'true';
    // Re-attach the curriculum picker if the planner re-rendered the sidebar.
    for (const view of connectViews) {
      if (!scheduleData) continue;
      bindProgramSelect(view);
      mountCurriculum(view);
      if (savedSchedule && view.generatedList && !view.generatedList.childElementCount) {
        renderGeneratedSchedule(view, savedSchedule.label, savedSchedule.sections || []);
      }
      hideOriginalBrowseButtons();
      hideSiteCourseChips(curriculumHost);
    }
    enhanceRoomTbaGhostLanes();
    syncLockState();
    recordPlannerChange();
  }
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; render(); });
  };
  // One read for every startup key, including the class cache. Reading
  // amisInstructors twice copied several megabytes twice on every planner load.
  cacheReady = chrome.storage.local.get(['amisInstructors', 'amisClassRefresh', 'amisApplySchedule', 'amisApplyNotice', 'amisApplyHeartbeat', AUTH_STORAGE_KEY]).then(value => {
    cache = value?.amisInstructors;
    classRefreshState = value?.amisClassRefresh || null;
    applyState = value?.amisApplySchedule || null;
    applyNotice = value?.amisApplyNotice || null;
    amisAuthState = value?.[AUTH_STORAGE_KEY] || null;
    loginNoticeShown = false;
    lastApplyHeartbeat = Number(value?.amisApplyHeartbeat) || 0;
    cacheLoaded = true;
    pendingUnitReconcile = true;
    schedule();
  }).catch(() => { cacheLoaded = true; pendingUnitReconcile = true; schedule(); /* optional */ });

  chrome.storage.onChanged.addListener(changes => {
    if (changes.amisInstructors) {
      cache = changes.amisInstructors.newValue;
      pendingUnitReconcile = true;
      for (const view of connectViews) {
        if (view.curriculumYear === CUSTOM_KEY) renderCustomSchedule(view);
      }
      // The class list itself is the strongest completion signal; stop the
      // overlay as soon as this term's new rows arrive.
      if (classRefreshOverlay && cache?.fetchedAt
        && (!classRefreshOverlayTerm || String(cache.term).trim() === classRefreshOverlayTerm)
        && Number(cache.fetchedAt) >= classRefreshStarted) {
        stopClassRefreshOverlay();
      }
      // Update a waiting refresh button even if the small status record was missed.
      if (refreshStatuses.size && cache?.fetchedAt) {
        for (const [statusEl, requestedAt] of [...refreshStatuses]) {
          if (Number(cache.fetchedAt) >= requestedAt) {
            statusEl.textContent = `Updated on this device${cache.classes?.length ? ` (${cache.classes.length} classes)` : ''}.`;
            refreshStatuses.delete(statusEl);
          }
        }
      }
    }
    if (changes.amisClassRefresh) {
      classRefreshState = changes.amisClassRefresh.newValue || null;
      if (classRefreshOverlay && classRefreshState?.estimateMs) {
        classRefreshEstimateMs = Number(classRefreshState.estimateMs) || classRefreshEstimateMs;
      }
      if ((classRefreshState?.state === 'done' || classRefreshState?.state === 'error')
        && (!classRefreshOverlayTerm || classRefreshState.term == null
          || String(classRefreshState.term).trim() === classRefreshOverlayTerm)) {
        stopClassRefreshOverlay();
      }
      if (classRefreshState?.state === 'done') {
        pendingUnitReconcile = true;
        reconcileNeedsFreshCache = true;
        schedule();
      }
      for (const [statusEl, requestedAt] of [...refreshStatuses]) {
        if (showRefreshState(statusEl, requestedAt)) refreshStatuses.delete(statusEl);
      }
    }
    if (changes[AUTH_STORAGE_KEY]) {
      amisAuthState = changes[AUTH_STORAGE_KEY].newValue || null;
      loginNoticeShown = false;
    }
    if (changes.amisApplySchedule) applyState = changes.amisApplySchedule.newValue || null;
    if (changes.amisApplyNotice) applyNotice = changes.amisApplyNotice.newValue || null;
    if (changes.amisApplyHeartbeat) lastApplyHeartbeat = Number(changes.amisApplyHeartbeat.newValue) || 0;
    if (changes.amisInstructors || changes.amisApplySchedule || changes.amisApplyNotice
      || changes.amisApplyHeartbeat || changes[AUTH_STORAGE_KEY]) {
      syncLockState();
      schedule();
    }
  });
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-term', 'data-course', 'data-section', 'data-type'] });
  setInterval(schedule, 30000);
})();
