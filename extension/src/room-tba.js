(function () {
  'use strict';
  const data = globalThis.GradeSimAmis;
  const AMIS_ORIGIN = 'https://amis.uplb.edu.ph';
  const WAIT_MESSAGE = 'Please wait for the program to apply your schedule. Do not close or refresh.';
  const DONE_MESSAGE = 'New schedule application done.';
  let cache = null;
  let cacheReady = null;
  let applyState = null;
  let applyNotice = null;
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
  const roots = new WeakMap();
  const connectViews = new Set();
  const disabledHostControls = new Map();
  let scheduled = false;
  let posted = 0;
  const PLAN_KEY = 'room-tba-planner';
  const HISTORY_KEY = 'amisPlannerHistory';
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

  const normalizeText = value => String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();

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
    const text = String(token || '').trim();
    if (!text) return [];
    if (text === 'GE' || text === 'ELECTIVE') return [text];
    // HK 13 is not offered, so "HK 12 or 13" means HK 12.
    if (/^HK\s*12\s*(?:or|\/)\s*13$/i.test(text)) return ['HK 12'];
    const parts = text.split(/\s*\/\s*|\s+or\s+/i).map(part => part.trim()).filter(Boolean);
    if (parts.length <= 1) return [normalizeText(text)];
    const prefix = parts[0].split(/\s+/)[0];
    return parts
      .map(part => (/^\d/.test(part) ? normalizeText(`${prefix} ${part}`) : normalizeText(part)))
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
    const slot = document.querySelector('[data-amis-connect]');
    return String(slot?.dataset?.term || globalThis.localStorage?.getItem?.('active-term-id') || '');
  }


  // Visible planner notifications. The planner's own toasts fade too quickly,
  // so confirmations for add/remove/undo/redo are shown here, fully opaque.
  let toastTimer = null;
  let toastMessage = '';
  function plannerToast(message, duration = 2800) {
    if (!message || message === toastMessage) return;
    toastMessage = message;
    let node = document.getElementById?.('gradesim-planner-toast');
    if (!node) {
      node = document.createElement('div');
      node.id = 'gradesim-planner-toast';
      node.setAttribute('role', 'status');
      node.setAttribute('aria-live', 'polite');
      if (node.style) {
        node.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483647;max-width:340px;padding:10px 14px;border-radius:8px;background:#7b1113;color:#fff;font:600 13px/1.45 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.4);opacity:1;pointer-events:none;';
      }
      try { (document.body || document.documentElement)?.append?.(node); } catch { /* notifications are optional */ }
    }
    try { node.textContent = message; } catch { /* optional */ }
    if (node.style) node.style.opacity = '1';
    try { clearTimeout(toastTimer); } catch { /* optional */ }
    try {
      toastTimer = setTimeout(() => {
        if (node.style) node.style.opacity = '0';
        toastMessage = '';
      }, duration);
    } catch { /* notifications are optional */ }
  }

  function saveHistory() {
    const snapshot = {
      undo: history.undo.slice(-HISTORY_LIMIT),
      redo: history.redo.slice(-HISTORY_LIMIT),
      last: history.last,
    };
    historySaveChain = historySaveChain
      .then(() => chrome.storage.local.set?.({ [HISTORY_KEY]: snapshot }))
      .catch(() => { /* history is optional */ });
    return historySaveChain;
  }

  // Called after every render: a changed plan means the user moved a subject.
  function recordPlannerChange({ silent = false } = {}) {
    if (history.suspended) return;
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
    const locked = applyLocked() || history.suspended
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
    if (applyLocked() || history.suspended) return false;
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
    await saveHistory();
    syncHistoryButtons();
    plannerToast(direction === 'undo' ? 'Undid the last change' : 'Redid the last change');
    // Room TBA's Svelte store does not listen to storage events. Reload the
    // planner frame once so it hydrates the restored plan; the session flag
    // restores the programme and curriculum year.
    reloadPlannerForSchedule(direction === 'undo' ? 'undo' : 'redo');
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
  const programState = { select: null, signature: '', code: '', reported: '' };
  const PROGRAM_SESSION_KEY = 'gradesimPlannerProgram';
  const YEAR_SESSION_KEY = 'gradesimPlannerYear';
  const AUTO_RELOAD_SESSION_KEY = 'gradesimPlannerAutoReload';
  const readSession = key => {
    try { return String(globalThis.sessionStorage?.getItem?.(key) || ''); } catch { return ''; }
  };
  const writeSession = (key, value) => {
    try {
      if (value) globalThis.sessionStorage?.setItem?.(key, value);
      else globalThis.sessionStorage?.removeItem?.(key);
    } catch { /* optional */ }
  };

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
    const isCode = text => /^[A-Z]{2,8}\s*\d{1,3}[A-Z]?$/.test(text);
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

  function bindProgramSelect(view) {
    const select = programSelect();
    if (!select || !view?.programSelect) return;
    const signature = [...(select.options || [])].map(option => option.textContent).join('|');
    if (programState.select === select && programState.signature === signature) return;
    programState.select = select;
    programState.signature = signature;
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
    rebuildCurriculum(view, { restoreYear: autoReload });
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
    view.curriculumGroups = groups;
    view.curriculumSelect.replaceChildren();
    if (!groups.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = view.programCode ? 'No curriculum data' : 'Select a program first';
      view.curriculumSelect.append(option);
      view.curriculumSelect.disabled = true;
      view.createScheduleButton.disabled = true;
      view.curriculumAllButton.disabled = true;
      view.curriculumCodes.replaceChildren();
      return;
    }
    view.curriculumSelect.disabled = applyLocked();
    view.createScheduleButton.disabled = applyLocked();
    view.curriculumAllButton.disabled = applyLocked();
    for (const entry of groups) {
      const option = document.createElement('option');
      option.value = entry.key;
      option.textContent = entry.label;
      view.curriculumSelect.append(option);
    }
    // Restore the year/semester only after our own reload; a fresh tab or a
    // normal reload starts on the first group.
    const rememberedYear = restoreYear ? readSession(YEAR_SESSION_KEY) : '';
    if (!view.curriculumYear && rememberedYear && groups.some(entry => entry.key === rememberedYear)) {
      view.curriculumYear = rememberedYear;
    }
    if (!groups.some(entry => entry.key === view.curriculumYear)) view.curriculumYear = groups[0].key;
    view.curriculumSelect.value = view.curriculumYear;
    renderCurriculumCodes(view);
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

  // Move the picker into the sidebar, re-attaching it when the planner re-renders
  // the sidebar. Falls back to the toolbar surface when no anchor is found.
  function mountCurriculum(view) {
    if (!view?.curriculumBar) return;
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
    const clean = sections.map(plannerSectionRecord)
      .filter(section => section.courseCode && section.section);
    const dedupe = list => {
      const seen = new Set();
      return list.filter(section => {
        const key = `${normalizeText(section?.courseCode)}|${normalizeText(section?.section)}|${normalizeText(section?.type || 'LEC')}`;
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
        && Array.isArray(section.schedule)
        && section.schedule.every(part => typeof part === 'string'));
    if (!merge) {
      plan.sections = dedupe(clean);
    } else {
      const seen = new Set(existing.map(item =>
        `${normalizeText(item?.courseCode)}|${normalizeText(item?.section)}|${normalizeText(item?.type || 'LEC')}`));
      for (const section of clean) {
        const key = `${section.courseCode}|${section.section}|${section.type}`;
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
    return plannerSectionRecord({
      courseCode: row.course?.course_code || row.course_code,
      section: row.section,
      type: row.type || 'LEC',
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
  function previousPlanSections(term, code) {
    const snapshots = [history.last, ...[...history.undo].reverse()];
    for (const raw of snapshots) {
      const sections = planSectionsForCode(raw, term, code);
      if (sections.length) return sections;
    }
    return [];
  }

  let repairingPlanUnits = false;
  let pendingUnitReconcile = false;
  let reconcileNeedsFreshCache = false;

  // Compare the plan (Room TBA's version) with AMIS's section links. Add only
  // the missing lecture/child and drop extra child alternatives; never rebuild
  // the whole plan. This is what keeps ABE 52 B + B2C together after a drag or
  // a class refresh.
  async function ensureActivePlanUnits() {
    if (repairingPlanUnits || applyLocked()) return false;
    if ([...connectViews].some(view => view.generating || view.preparing)) return false;
    const term = activeTermKey().trim();
    const plan = activePlanForTerm(term);
    if (!plan || !Array.isArray(plan.sections)) return false;
    const planned = plan.sections.filter(section => section && !section.stale);
    if (!planned.length) return false;
    if (reconcileNeedsFreshCache) {
      reconcileNeedsFreshCache = false;
      try {
        const stored = await chrome.storage.local.get('amisInstructors');
        if (stored?.amisInstructors) cache = stored.amisInstructors;
      } catch { /* optional */ }
    }
    const codes = new Set(planned.map(section => normalizeText(section?.courseCode)).filter(Boolean));
    const classes = classesForTerm(term).filter(row =>
      codes.has(normalizeText(row.course?.course_code || row.course_code)));
    if (!classes.length) return false;
    const rowsByCourse = new Map();
    for (const row of classes) {
      const code = normalizeText(row.course?.course_code || row.course_code);
      if (!rowsByCourse.has(code)) rowsByCourse.set(code, []);
      rowsByCourse.get(code).push(row);
    }
    const additions = [];
    const removeKeys = new Set();
    const keyOf = section => `${normalizeText(section.courseCode)}|${normalizeText(section.section)}|${normalizeText(section.type || 'LEC')}`;
    const byCourse = new Map();
    for (const section of planned) {
      const code = normalizeText(section?.courseCode);
      if (!code) continue;
      if (!byCourse.has(code)) byCourse.set(code, []);
      byCourse.get(code).push(section);
    }
    for (const [code, sections] of byCourse) {
      const courseRows = rowsByCourse.get(code) || [];
      if (!courseRows.length) continue;
      const names = sectionNamesIn(courseRows);
      const cacheByKey = new Map();
      const cacheBySection = new Map();
      for (const row of courseRows) {
        const section = normalizeText(row.section);
        const type = normalizeText(row.type || 'LEC');
        if (!cacheByKey.has(`${section}|${type}`)) cacheByKey.set(`${section}|${type}`, row);
        if (!cacheBySection.has(section)) cacheBySection.set(section, row);
      }
      // AMIS's explicit parent link wins over the section-name pattern.
      const unitForRow = row => {
        const explicit = normalizeText(row?.parent?.section);
        const section = normalizeText(row?.section);
        if (explicit && explicit !== section && names.has(explicit)) return explicit;
        return resolveUnitIn(names, section, row?.type);
      };
      const lectures = sections.filter(section => (normalizeText(section.type) || 'LEC') === 'LEC');
      const children = sections.filter(section => (normalizeText(section.type) || 'LEC') !== 'LEC');
      const lecture = lectures[0] || null;
      // A child whose AMIS parent is a different lecture still needs that
      // lecture; do not leave an orphan just because another lecture exists.
      for (const child of children) {
        const cacheChild = cacheByKey.get(`${normalizeText(child.section)}|${normalizeText(child.type || 'LEC')}`)
          || cacheBySection.get(normalizeText(child.section));
        const parentSection = cacheChild ? unitForRow(cacheChild) : resolveUnitIn(names, child.section, child.type);
        if (!parentSection || parentSection === normalizeText(child.section)) continue;
        const parentPresent = sections.some(section =>
          (normalizeText(section.type) || 'LEC') === 'LEC'
          && normalizeText(section.section) === parentSection);
        if (parentPresent) continue;
        const parentRow = courseRows.find(row => normalizeText(row.section) === parentSection
          && (normalizeText(row.type) || 'LEC') === 'LEC');
        if (parentRow) additions.push(cachePlannedSection(parentRow));
      }
      if (!lecture && children.length) {
        // A child survived without its lecture: restore the AMIS parent.
        const child = children[0];
        const parentSection = resolveUnitIn(names, child.section, child.type);
        const parentRow = courseRows.find(row => normalizeText(row.section) === parentSection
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
      const matching = children.filter(child => {
        const cacheChild = cacheByKey.get(`${normalizeText(child.section)}|${normalizeText(child.type || 'LEC')}`)
          || cacheBySection.get(normalizeText(child.section));
        return (cacheChild ? unitForRow(cacheChild) : resolveUnitIn(names, child.section, child.type))
          === normalizeText(lecture.section);
      });
      if (!matching.length) {
        const previous = previousPlanSections(term, code);
        const previousChild = previous.find(section => (normalizeText(section.type) || 'LEC') !== 'LEC'
          && resolveUnitIn(names, section.section, section.type) === normalizeText(lecture.section));
        const chosen = previousChild
          ? amisChildren.find(row => normalizeText(row.section) === normalizeText(previousChild.section)
            && (normalizeText(row.type) || 'LEC') === (normalizeText(previousChild.type) || 'LEC'))
          : null;
        additions.push(cachePlannedSection(chosen || amisChildren[0]));
      } else if (matching.length > 1) {
        for (const extra of matching.slice(1)) removeKeys.add(keyOf(extra));
      }
    }
    if (!additions.length && !removeKeys.size) return false;
    repairingPlanUnits = true;
    try {
      let raw = readPlan();
      if (additions.length) {
        raw = writePlannerSections(additions, { merge: true, termId: term }) || raw;
      }
      if (removeKeys.size && raw) {
        try {
          const parsed = JSON.parse(raw);
          const key = String(term || '');
          const activeId = parsed?.activePlanIdByTerm?.[key];
          const target = parsed.plans?.find(item => item && String(item.id) === String(activeId));
          if (target && Array.isArray(target.sections)) {
            target.sections = target.sections.filter(section => !removeKeys.has(keyOf(section)));
            raw = JSON.stringify(parsed);
          }
        } catch { /* keep the additions */ }
      }
      if (raw && raw !== readPlan()) {
        try { globalThis.localStorage?.setItem?.(PLAN_KEY, raw); } catch { return false; }
        history.last = raw;
        await saveHistory();
        debugLog('plan unit reconcile', { additions: additions.length, removed: removeKeys.size, term });
        // The Svelte planner store does not listen to storage events; reload
        // once so it hydrates the repaired unit.
        reloadPlannerForSchedule('plan unit reconcile');
        return true;
      }
      return false;
    } finally {
      repairingPlanUnits = false;
    }
  }
  try { globalThis.gradeSimEnsurePlanUnits = ensureActivePlanUnits; } catch { /* optional */ }

  // A Room TBA drag replaces the whole course with the dragged offering rows.
  // Its parent rule does not recognise CPT names such as B2C, so the lecture or
  // the CPT can vanish. Wait for the drop to persist, then reconcile against
  // AMIS. The same function runs after a class refresh.
  let plannerInteractedAt = 0;
  let manualRemoveAt = 0;
  try {
    let plannerDragging = false;
    document.addEventListener?.('pointerdown', event => {
      if (!event.target?.closest?.('.planner-block__label')) return;
      plannerDragging = true;
      plannerInteractedAt = Date.now();
    }, true);
    document.addEventListener?.('pointerup', () => {
      if (!plannerDragging) return;
      plannerDragging = false;
      setTimeout(() => { void ensureActivePlanUnits(); }, 250);
      // A slow alternative lookup can persist after the first attempt.
      setTimeout(() => { void ensureActivePlanUnits(); }, 1200);
    }, false);
    document.addEventListener?.('pointercancel', () => { plannerDragging = false; }, true);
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
      setTimeout(() => { void ensureActivePlanUnits(); }, 200);
    }, 500);
  } catch { /* optional */ }

  function reloadPlannerForSchedule(reason) {
    debugLog('reloading planner to show schedule', { reason });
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
      ? courseOfferings.find(offering => normalizeText(offering.section) === normalizeText(excludedSection))
      : null;
    const unit = excludedSection ? resolveUnitIn(names, excludedSection, excludedOffering?.type) : '';
    const busy = [];
    for (const offering of offerings) {
      const offeringCode = normalizeText(offering.course?.course_code);
      if (offeringCode === code && (!unit || resolveUnitIn(names, offering.section, offering.type) === unit)) continue;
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
          const child = picked.find(entry => normalizeText(entry.section) !== sectionUnit(entry.section)) || picked[0];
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

  // Digits and letters only, so "T1L" and "T-1L" compare equal.
  const squashed = value => normalizeText(value).replace(/[^A-Z0-9]/g, '');

  // "A-1L", "AB3L", "B2C" and their lecture share one enrollment unit. Keep
  // this in amis-data.js so the planner, Apply validation and conflict repair
  // cannot drift apart.
  const sectionUnit = value => data.sectionUnit(value);
  function sectionNamesIn(sections) {
    return new Set((sections || [])
      .map(section => normalizeText(section?.section))
      .filter(Boolean));
  }
  // Resolve a child against the sections actually present in this schedule.
  // ST2R -> ST2 when ST2 is the lecture, otherwise ST; CD11C -> CD1; B2C -> B.
  function resolveUnitIn(names, section, type) {
    const value = normalizeText(section);
    // A lecture is its own unit even if its name ends in digits (ST2, CD1).
    if ((normalizeText(type) || 'LEC') === 'LEC') return value;
    const parent = sectionUnit(value);
    if (parent !== value && names.has(parent)) return parent;
    const stripped = parent.replace(/\d+$/, '');
    if (stripped && names.has(stripped)) return stripped;
    return parent;
  }
  function unitKeyIn(names, courseCode, section, type) {
    return `${normalizeText(courseCode)}|${resolveUnitIn(names, section, type)}`;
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
    const unit = sectionUnit(entry.section);
    const isChild = normalizeText(entry.section) !== unit;
    const plan = activePlanSections(null).filter(item => normalizeText(item?.courseCode) === code);
    if (isChild) {
      // The chosen child section is the key. The planner adds its lecture with
      // it; a different child means the course needs the new offering.
      return plan.some(item => normalizeText(item?.section) === normalizeText(entry.section));
    }
    return plan.some(item => sectionUnit(item?.section) === unit);
  }

  // A child can satisfy planContainsSection for its unit while the exact
  // lecture is absent. Room TBA recognises A-1L but not a CPT such as B2C, so
  // after adding B2C the lecture B still needs a direct plan write.
  function exactPlanContains(entry) {
    const code = normalizeText(entry?.courseCode);
    const section = normalizeText(entry?.section);
    const type = normalizeText(entry?.type) || 'LEC';
    if (!code || !section) return false;
    return activePlanSections(null).some(item =>
      normalizeText(item?.courseCode) === code
      && normalizeText(item?.section) === section
      && (normalizeText(item?.type) || 'LEC') === type);
  }

  async function plannerRowFor(entry) {
    const code = normalizeText(entry.courseCode);
    const wanted = squashed(entry.section);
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
      const rowName = node => squashed(node.querySelector('.section-row__name')?.textContent);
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
      const childMatch = wanted ? rows.find(node => sectionUnit(rowName(node)) === wanted) : null;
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
    const units = new Map();
    const sectionNames = sectionNamesIn(sections);
    for (const section of sections) {
      const key = unitKeyIn(sectionNames, section.courseCode, section.section, section.type);
      const current = units.get(key);
      if (!current) {
        units.set(key, section);
        continue;
      }
      // The planner's search shows the lab/recit row, not the parent lecture.
      // Target the child component; the lecture comes with it.
      const isChild = normalizeText(section.section) !== sectionUnit(section.section);
      const currentIsChild = normalizeText(current.section) !== sectionUnit(current.section);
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
    if (applyLocked() || !view) return;
    const courseCode = normalizeText(code);
    if (!courseCode || courseCode === 'GE' || courseCode === 'ELECTIVE') {
      view.curriculumStatus.textContent = 'Use Create a Schedule to pick GE and elective subjects.';
      return;
    }
    // The planner's own Add control is the only path that repaints its grid.
    if (plannerSearchInput()) {
      const classes = classesForTerm(view.slot?.dataset?.term || cache?.term || null);
      const picked = classes.length
        ? scheduleData.pickFittingSection(courseCode, classes, currentBusyMeetings(view), Math.random)
        : null;
      const child = picked?.find(entry => normalizeText(entry.section) !== sectionUnit(entry.section)) || picked?.[0];
      const result = await addPlannedSection({
        courseCode,
        section: child?.section || '',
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
  function startClassRefreshOverlay(term = '') {
    classRefreshStarted = Date.now();
    classRefreshOverlayTerm = term == null ? '' : String(term).trim();
    classRefreshGrid = gridContainer();
    if (classRefreshOverlay) {
      updateClassRefreshOverlay();
      return;
    }
    const overlay = document.createElement('div');
    overlay.setAttribute('data-gradesim-class-refresh', 'true');
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    overlay.style.cssText = 'position:fixed;z-index:2147483646;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;pointer-events:all;cursor:wait;background-color:rgba(123,17,19,.28);background-image:linear-gradient(to right,rgba(220,38,38,.5) 1px,transparent 1px),linear-gradient(to bottom,rgba(220,38,38,.5) 1px,transparent 1px);background-size:24px 24px;';
    const message = document.createElement('div');
    message.textContent = 'PLEASE WAIT FOR THE CLASSES TO REFRESH';
    message.style.cssText = 'max-width:min(520px,calc(100vw - 48px));padding:18px 24px;border:2px solid #dc2626;border-radius:10px;background:#7b1113;color:#fff;font:800 16px/1.4 system-ui,sans-serif;text-align:center;box-shadow:0 10px 30px #0007;letter-spacing:.02em;';
    const timer = document.createElement('div');
    timer.setAttribute('data-gradesim-class-refresh-timer', 'true');
    timer.textContent = '⏱ 0.0s';
    timer.style.cssText = 'padding:6px 12px;border-radius:999px;background:#fff;color:#7b1113;font:700 13px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;box-shadow:0 2px 8px #0003;';
    overlay.append(message, timer);
    (document.body || document.documentElement)?.append?.(overlay);
    classRefreshOverlay = overlay;
    updateClassRefreshOverlay();
    classRefreshTimer = setInterval(() => {
      updateClassRefreshOverlay();
      timer.textContent = `⏱ ${((Date.now() - classRefreshStarted) / 1000).toFixed(1)}s`;
    }, 100);
    classRefreshStopTimer = setTimeout(() => stopClassRefreshOverlay(), 120000);
  }

  function stopClassRefreshOverlay() {
    if (classRefreshTimer) clearInterval(classRefreshTimer);
    if (classRefreshStopTimer) clearTimeout(classRefreshStopTimer);
    classRefreshTimer = null;
    classRefreshStopTimer = null;
    classRefreshOverlay?.remove?.();
    classRefreshOverlay = null;
    classRefreshOverlayTerm = '';
    classRefreshGrid = null;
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
  function requestCreateSchedule(view, yearKey) {
    if (!view || applyLocked()) return;
    if (view.generating || view.preparing) return;
    if (!yearKey) {
      view.curriculumStatus.textContent = 'Choose a year/semester first.';
      return;
    }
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
    title.textContent = 'Create a schedule';
    backdrop.setAttribute('aria-labelledby', title.id);
    const body = document.createElement('p');
    body.className = 'modal-body';
    body.textContent = 'Put the new schedule in a new plan tab, or remove everything already in this tab and replace it?';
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

    const cancel = () => {
      closeCreatePrompt(view);
      view.curriculumStatus.textContent = 'Schedule creation cancelled.';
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
        await createYearSchedule(view, yearKey, { planId: created.planId });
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
        await createYearSchedule(view, yearKey, { planId: targetPlanId || plannerActivePlanId(view) });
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
  async function createYearSchedule(view, yearKey, { planId = null } = {}) {
    if (applyLocked() || !view || view.generating) return;
    view.generating = true;
    lockPlannerTabs(true);
    view.curriculumStatus.textContent = 'Building a schedule…';
    markGenerating(true);
    debugLog('create schedule start', { yearKey, program: view.programCode, method: 'tree', planId: planId || 'active' });
    try {
      await new Promise(resolve => setTimeout(resolve, 0));
      const groups = view.curriculumGroups || [];
      const entry = groups.find(item => item.key === yearKey);
      if (!entry) {
        view.curriculumStatus.textContent = 'Choose a programme and year/semester first.';
        return;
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
      await createYearScheduleFromData(view, yearKey, entry, groups, { planId });
    } catch (error) {
      try { console.info('[GradeSim] create schedule failed', error); } catch { /* logging is optional */ }
      view.curriculumStatus.textContent = error?.message || 'Could not create a schedule. Try again.';
    } finally {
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
    statusEl.textContent = state.state === 'done'
      ? `Updated on this device${state.count ? ` (${state.count} classes)` : ''}.`
      : (state.error || 'Refresh failed.');
    return true;
  }

  // Ask the background for a fresh AMIS class list, then wait for the cache to
  // fill. The fetch and mapping run off the page; this is only a short poll.
  async function refreshClasses(view) {
    const term = view?.slot?.dataset?.term || cache?.term || null;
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
  async function createYearScheduleFromData(view, yearKey, entry, groups, { planId = null } = {}) {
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
          debugLog('plan repair', { ...repaired, yearKey, termId });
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
          return;
        }
        view.curriculumStatus.textContent = missing.length
          ? `${pressed.placed} sections added; no live section for ${summarizeCodes(missing)}.`
          : `${pressed.placed} sections added.`;
        // Keep the missing/overlap message on screen instead of replacing it.
        if (!missing.length && overlaps === 0) plannerToast(`Added ${pressed.placed} sections`);
        syncHistoryButtons();
        return;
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
        return;
      }
      view.curriculumStatus.textContent = `${pressed.placed}/${built.codes.length} added; ${pressed.unplaced.length} written to the plan.`;
      syncHistoryButtons();
    } else {
      const raw = writePlannerSections(built.sections, writeOptions);
      const wrote = persistPlannerPlan(raw);
      debugLog('plan write', { wrote, bytes: raw?.length || 0, sections: built.sections.length, planId: planId || null, planKeyExists: raw !== null });
      if (wrote) await finishCreateHistory();
      if (wrote && reloadPlannerForSchedule('no search box')) {
        view.curriculumStatus.textContent = 'Showing your schedule in the planner…';
        return;
      }
      view.curriculumStatus.textContent = `${built.codes.length} sections ready — open the planner tab to see them.`;
    }
    markGenerating(false);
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
    const merged = new Map();
    const sectionNames = sectionNamesIn(sections);
    for (const section of sections || []) {
      if (!section?.courseCode || !section?.section) continue;
      const key = unitKeyIn(sectionNames, section.courseCode, section.section, section.type);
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
        section: sectionUnit(section.section),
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
      const displaySection = member?.section || section.section;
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
        if (applyLocked() || view.generating || view.preparing) {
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

  function renderCurriculumCodes(view) {
    if (!view?.curriculumCodes) return;
    view.curriculumCodes.replaceChildren();
    const groups = Array.isArray(view.curriculumGroups) ? view.curriculumGroups : [];
    const entry = groups.find(item => item.key === view.curriculumYear);
    const tokens = view.showAllSubjects
      ? [...new Set(groups.flatMap(group => group.codes))]
      : (entry?.codes || []);
    const codes = tokens.flatMap(expandToken).filter(code => code && !/^\d+$/.test(code));
    for (const code of [...new Set(codes)]) {
      // GE / ELECTIVE are roles, not subjects: Create a Schedule fills them.
      const chip = document.createElement(code === 'GE' || code === 'ELECTIVE' ? 'span' : 'button');
      chip.className = 'curriculum-chip';
      chip.textContent = code;
      if (chip.tagName === 'BUTTON') {
        chip.type = 'button';
        chip.setAttribute('data-gradesim-subject', code);
        chip.title = `Add a ${code} section that fits the current schedule`;
        chip.addEventListener('click', () => { addSubjectToPlan(view, code); });
      }
      view.curriculumCodes.append(chip);
    }
    view.curriculumAllButton.textContent = view.showAllSubjects ? 'Show Year Subjects' : 'Display All Subjects';
    view.curriculumAllButton.disabled = !groups.length || applyLocked();
  }

  function isTypingTarget(target) {
    if (!target || typeof target !== 'object') return false;
    const tag = String(target.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (target.isContentEditable) return true;
    const editable = target.closest?.('input,textarea,select,[contenteditable=""],[contenteditable="true"]');
    return Boolean(editable);
  }

  document.addEventListener?.('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (isTypingTarget(event.target)) return;
    const key = String(event.key || '').toLowerCase();
    if (key === 'z' && !event.shiftKey) {
      if (undoPlanner()) { event.preventDefault?.(); event.stopPropagation?.(); }
    } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
      if (redoPlanner()) { event.preventDefault?.(); event.stopPropagation?.(); }
    }
  }, true);

  try {
    const loaded = chrome.storage.local.get?.(HISTORY_KEY);
    if (loaded?.then) {
      loaded.then(value => {
        const saved = value?.[HISTORY_KEY];
        if (saved) {
          history.undo = Array.isArray(saved.undo) ? saved.undo.slice(-HISTORY_LIMIT) : [];
          history.redo = Array.isArray(saved.redo) ? saved.redo.slice(-HISTORY_LIMIT) : [];
          history.last = typeof saved.last === 'string' ? saved.last : null;
          history.ready = Boolean(saved.last);
        }
        history.loaded = true;
        if (!saved) {
          history.last = readPlan();
          history.ready = true;
          saveHistory();
        }
        syncHistoryButtons();
      }).catch(() => { history.loaded = true; });
    }
  } catch { /* History is optional. */ }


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
      (course.sections || []).map(section => `${normalizeText(course.courseCode)}|${normalizeText(section)}`)));
    const offerings = [];
    // The planner's own accepted time format. A comma-joined or short-form
    // string is ignored by the grid, so it must be ignored here too.
    const PLANNER_SCHEDULE = /^([MTWThFSa]+)\s+(\d{1,2}):(\d{2})\s*(AM|PM)\s*-\s*(\d{1,2}):(\d{2})\s*(AM|PM)$/i;
    const add = (code, section, type, record) => {
      const courseCode = normalizeText(code), sectionCode = normalizeText(section);
      if (!planned.has(`${courseCode}|${sectionCode}`)) return false;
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

  function syncLockState() {
    const locked = applyLocked();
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
      view.button.disabled = locked || view.refreshing;
      view.applyButton.disabled = locked;
      view.cancelButton.disabled = locked;
      view.confirmButton.disabled = locked;
      view.lockOverlay.hidden = !locked;
      view.lockOverlay.setAttribute('aria-hidden', locked ? 'false' : 'true');
      const noticeText = !locked
        ? (typeof applyNotice === 'string' ? applyNotice : applyNotice?.message || '')
        : '';
      if (view.applyNotice.textContent !== noticeText) view.applyNotice.textContent = noticeText;
      view.applyNotice.classList?.toggle?.('apply-notice--error', Boolean(!locked && applyNotice?.error));
      view.applyNotice.hidden = !noticeText;
      if (view.createScheduleButton) {
        // Curriculum generation is unavailable while an apply run owns AMIS.
        const hasGroups = Array.isArray(view.curriculumGroups) && view.curriculumGroups.length > 0;
        const curriculumDisabled = locked || !scheduleData || !hasGroups || Boolean(view.generating || view.preparing);
        view.createScheduleButton.disabled = curriculumDisabled;
        view.curriculumAllButton.disabled = curriculumDisabled;
        view.curriculumSelect.disabled = curriculumDisabled;
      }
    }
    syncHistoryButtons();
  }

  function render() {
    for (const slot of document.querySelectorAll('[data-amis-instructor]')) {
      let view = roots.get(slot);
      if (!view) {
        const host = document.createElement('span');
        host.setAttribute('data-dd-privacy', 'hidden');
        const root = host.attachShadow({ mode: 'closed' });
        const text = document.createElement('span');
        root.append(text); slot.replaceChildren(host); view = text; roots.set(slot, view);
      }
      const names = usable() && cache.names[data.key(slot.dataset.term, slot.dataset.course, slot.dataset.section, slot.dataset.type)];
      const text = names?.length ? names.join(', ') : usable() ? 'No professor is available for this section.' : 'Refresh from AMIS to see the professor.';
      if (view.textContent !== text) view.textContent = text;
    }
    for (const slot of document.querySelectorAll('[data-amis-connect]')) {
      if (roots.has(slot)) continue;
      const root = slot.attachShadow({ mode: 'closed' }); roots.set(slot, root);

      const style = document.createElement('style');
      style.textContent = `:host{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;width:100%;box-sizing:border-box}.bar-left,.bar-right{display:inline-flex;align-items:center;flex-wrap:wrap;gap:8px}.bar-right{margin-left:auto}.refresh-btn{font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:6px;padding:6px 10px;cursor:pointer}.refresh-btn:disabled{opacity:.55;cursor:not-allowed}.apply-btn{font:inherit;font-size:15px;font-weight:750;color:#fff;background:linear-gradient(135deg,#991b1b,#7b1113);border:1px solid #5c0c0e;border-radius:8px;padding:10px 20px;min-height:42px;cursor:pointer;box-shadow:0 3px 8px rgba(92,12,14,.32)}.apply-btn:hover:not(:disabled){background:#991b1b;box-shadow:0 4px 10px rgba(92,12,14,.38)}.apply-btn:active:not(:disabled){background:#5c0c0e}.apply-btn:disabled{opacity:.55;cursor:not-allowed;box-shadow:none}.refresh-btn:focus-visible,.apply-btn:focus-visible,.modal-btn:focus-visible{outline:3px solid #bd8618;outline-offset:2px}.history-btn{font:inherit;font-size:12px;font-weight:650;color:#44403c;background:#fff;border:1px solid #d6d3d1;border-radius:6px;padding:6px 10px;cursor:pointer;white-space:nowrap}.history-btn:hover:not(:disabled){background:#f5f5f4;border-color:#a8a29e}.history-btn:disabled{opacity:.45;cursor:not-allowed}.history-btn:focus-visible{outline:3px solid #bd8618;outline-offset:2px}.curriculum-bar{display:flex;align-items:center;flex-wrap:wrap;gap:8px;width:100%;margin-top:6px;padding:8px 10px;border:1px solid #e7e5e4;border-radius:8px;background:#fafaf9}.curriculum-label{font-size:12px;font-weight:700;color:#57534e;text-transform:uppercase;letter-spacing:.04em}.curriculum-select{font:inherit;font-size:12px;padding:5px 8px;border:1px solid #d6d3d1;border-radius:6px;background:#fff;color:#292524}.curriculum-btn{font:inherit;font-size:12px;font-weight:650;color:#7b1113;background:#fff;border:1px solid #c9a9a9;border-radius:6px;padding:5px 10px;cursor:pointer;white-space:nowrap}.curriculum-btn:hover:not(:disabled){background:#fdf2f2}.curriculum-btn:disabled{opacity:.5;cursor:not-allowed}.curriculum-codes{display:flex;flex-wrap:wrap;gap:4px;width:100%}.curriculum-chip{font-size:11px;font-weight:650;color:#44403c;background:#fff;border:1px solid #d6d3d1;border-radius:999px;padding:2px 8px;white-space:nowrap}.curriculum-status{font-size:11px;font-weight:600;color:#166534;margin-left:auto}.apply-notice{font-size:12px;font-weight:600;color:#166534;background:#dcfce7;border:1px solid #86efac;border-radius:6px;padding:4px 10px}.apply-notice--error{color:#991b1b;background:#fef2f2;border-color:#dc2626}.modal-backdrop{position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px}.modal-card{max-width:440px;width:100%;background:#fff;color:#292524;border:1px solid #d6d3d1;border-radius:10px;padding:20px;box-shadow:0 12px 32px rgba(0,0,0,.3)}.modal-title{margin:0 0 8px;font-size:16px;font-weight:700;color:#7b1113}.modal-body{margin:0 0 16px;font-size:13px;line-height:1.5;color:#44403c}.modal-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}.modal-btn{font:inherit;font-weight:600;border-radius:6px;padding:7px 14px;cursor:pointer}.modal-btn--cancel{background:#fff;color:#292524;border:1px solid #d6d3d1}.modal-btn--confirm{background:#7b1113;color:#fff;border:1px solid #5c0c0e}.modal-btn--danger{background:#fff;color:#991b1b;border:1px solid #dc2626}.lock-overlay{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;background-color:rgba(123,17,19,.28);background-image:linear-gradient(to right,rgba(220,38,38,.5) 1px,transparent 1px),linear-gradient(to bottom,rgba(220,38,38,.5) 1px,transparent 1px);background-size:24px 24px;cursor:wait;user-select:none;pointer-events:all}.lock-message{max-width:520px;padding:20px 28px;border:2px solid #dc2626;border-radius:10px;background:#7b1113;color:#fff;font-size:16px;font-weight:700;line-height:1.5;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,.45)}.lock-card{display:flex;flex-direction:column;align-items:center;gap:12px;max-width:560px}.lock-unlock{font:inherit;font-size:13px;font-weight:650;color:#7b1113;background:#fff;border:1px solid #fff;border-radius:8px;padding:8px 16px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.25)}.lock-unlock:hover{background:#fdf2f2}[hidden]{display:none!important}`;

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
      leftGroup.append(button, status);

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
      createScheduleButton.className = 'curriculum-btn';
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
      const curriculumStatus = document.createElement('span');
      curriculumStatus.className = 'curriculum-status';
      curriculumStatus.setAttribute('role', 'status');
      const curriculumCodes = document.createElement('div');
      curriculumCodes.className = 'curriculum-codes';
      const generatedList = document.createElement('div');
      generatedList.className = 'curriculum-generated';
      curriculumBar.append(programWrap, curriculumWrap, createScheduleButton, curriculumAllButton,
        browseAllButton, curriculumStatus, curriculumCodes, generatedList);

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
        curriculumAllButton.disabled = true;
        bindProgramSelect(view);
      } else {
        curriculumSelect.disabled = true;
        createScheduleButton.disabled = true;
        curriculumAllButton.disabled = true;
      }
      curriculumSelect.addEventListener('change', () => {
        view.curriculumYear = curriculumSelect.value;
        view.showAllSubjects = false;
        writeSession(YEAR_SESSION_KEY, view.curriculumYear);
        clearGeneratedSchedule(view);
        view.curriculumStatus.textContent = 'Curriculum changed. Press Create a Schedule.';
        renderCurriculumCodes(view);
      });
      curriculumAllButton.addEventListener('click', () => {
        view.showAllSubjects = !view.showAllSubjects;
        renderCurriculumCodes(view);
      });
      createScheduleButton.addEventListener('click', () => { requestCreateSchedule(view, curriculumSelect.value); });
      if (scheduleData) renderCurriculumCodes(view);
      mountCurriculum(view);
      syncHistoryButtons();

      button.addEventListener('click', async () => {
        if (applyLocked()) return;
        const term = slot.dataset.term;
        const hasCache = classesForTerm(term).length > 0;
        const requestedAt = Date.now();
        let pendingRefresh = false;
        view.refreshing = true;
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
            status.textContent = `Updated on this device${result.count ? ` (${result.count} classes)` : ''}.`;
          }
        } catch { status.textContent = 'Reload this page after updating GradeSim.'; }
        finally {
          if (!pendingRefresh) stopClassRefreshOverlay();
          view.refreshing = false;
          button.disabled = applyLocked();
          if (view.createScheduleButton) {
            view.createScheduleButton.disabled = applyLocked() || view.generating || view.preparing || !view.programCode;
          }
          syncHistoryButtons();
        }
      });

      applyButton.addEventListener('click', () => {        if (applyLocked()) return;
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
        if (applyLocked()) return;
        confirmModal.hidden = true;
        confirmModal.setAttribute('data-open', 'false');
        const courses = view.confirmedCourses || [];
        view.confirmedCourses = null;
        if (!courses.length) {
          status.textContent = 'Add at least one scheduled course to your plan before applying it to AMIS.';
          return;
        }
        const term = Number(slot.dataset?.term) || Number(cache?.term) || null;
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
            }
          } catch {
            const error = 'Could not reach the GradeSim extension background. Your planner schedule is unchanged.';
            applyState = { ...payload, active: false, status: 'failed', message: error };
            applyNotice = { message: error, error: true, at: Date.now() };
            await chrome.storage.local.set?.({ amisApplySchedule: applyState, amisApplyNotice: applyNotice });
            status.textContent = error;
          }
        }
      });

      syncLockState();
    }
    // Do not hand a fresh class list to Room TBA while it is generating or
    // applying: its live overlay can re-render the grid under the automation.
    const plannerBusy = applyLocked() || [...connectViews].some(item => item.generating || item.preparing);
    if (!plannerBusy && usable() && cache.classes && posted !== cache.fetchedAt && document.querySelector('[data-amis-connect]')) {
      posted = cache.fetchedAt;
      window.postMessage({ type: 'ROOM_TBA_LIVE_CLASSES', term: Number(cache.term), classes: cache.classes }, location.origin);
    }
    if (pendingUnitReconcile && !plannerBusy) {
      pendingUnitReconcile = false;
      void ensureActivePlanUnits();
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
    recordPlannerChange();
  }
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; render(); });
  };
  // One read for every startup key, including the class cache. Reading
  // amisInstructors twice copied several megabytes twice on every planner load.
  cacheReady = chrome.storage.local.get(['amisInstructors', 'amisClassRefresh', 'amisApplySchedule', 'amisApplyNotice', 'amisApplyHeartbeat']).then(value => {
    cache = value?.amisInstructors;
    classRefreshState = value?.amisClassRefresh || null;
    applyState = value?.amisApplySchedule || null;
    applyNotice = value?.amisApplyNotice || null;
    lastApplyHeartbeat = Number(value?.amisApplyHeartbeat) || 0;
    schedule();
  }).catch(() => { /* optional */ });

  chrome.storage.onChanged.addListener(changes => {
    if (changes.amisInstructors) {
      cache = changes.amisInstructors.newValue;
      // The class list itself is the strongest completion signal; update a
      // waiting refresh button even if the small status record was missed.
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
    if (changes.amisApplySchedule) applyState = changes.amisApplySchedule.newValue || null;
    if (changes.amisApplyNotice) applyNotice = changes.amisApplyNotice.newValue || null;
    if (changes.amisApplyHeartbeat) lastApplyHeartbeat = Number(changes.amisApplyHeartbeat.newValue) || 0;
    if (changes.amisInstructors || changes.amisApplySchedule || changes.amisApplyNotice || changes.amisApplyHeartbeat) {
      syncLockState();
      schedule();
    }
  });
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-term', 'data-course', 'data-section', 'data-type'] });
  setInterval(schedule, 30000);
})();
