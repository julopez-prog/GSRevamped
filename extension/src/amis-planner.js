(function () {
  'use strict';
  const GRADESIM_ORIGIN = 'https://gradesim.uplb.tools';
  const ROOM_TBA_ORIGIN = 'https://room-tba.uplb.tools';
  const AMIS_ORIGIN = 'https://amis.uplb.edu.ph';
  const ENROLLMENT_URL = 'https://amis.uplb.edu.ph/student/enrollment';
  const APPLY_STORAGE_KEY = 'amisApplySchedule';
  const APPLY_NOTICE_KEY = 'amisApplyNotice';
  const WAIT_MESSAGE = 'Please wait for the program to apply your schedule. Do not close or refresh.';
  const DONE_MESSAGE = 'New schedule application done.';
  const REMOVAL_PAUSED_MESSAGE = 'Existing AMIS courses removed. Course addition is paused while removal is being tested.';
  const ADD_PHASE_ENABLED = false;
  const REMOVE_STEP_DELAY = 1200;
  const LAST_TAB_KEY = 'amisPlannerTab';
  const BASE = 'https://api-amis.uplb.edu.ph/api';
  const data = globalThis.GradeSimAmis;
  let pending = null;
  let live = null;
  void chrome.storage.local.remove('amisInstructors');
  let previousToken = localStorage.getItem('auth._token.local');

  async function get(path) {
    const token = localStorage.getItem('auth._token.local');
    if (!token || token === 'false') throw new Error('Log in to AMIS, then try again.');
    const headers = { Accept: 'application/json', Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}` };
    const session = localStorage.getItem('x-session-id');
    if (session) headers['X-Session-Id'] = session;
    const response = await fetch(`${BASE}${path}`, { headers, credentials: 'include', signal: AbortSignal.timeout(30000) });
    if (response.status === 401 || response.status === 403) {
      await chrome.storage.local.remove('amisInstructors');
      throw new Error('Log in to AMIS, then try again.');
    }
    if (!response.ok) throw new Error('AMIS couldn’t load the classes. Try again.');
    return response.json();
  }

  async function fetchInstructors(term) {
    const token = localStorage.getItem('auth._token.local');
    await chrome.storage.local.remove('amisInstructors');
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
    if (token !== localStorage.getItem('auth._token.local')) throw new Error('Your AMIS session changed. Try again.');
    live = { term: Number(term), classes };
    await chrome.storage.local.set({ amisInstructors: { term: String(term), fetchedAt: Date.now(), names, classes } });
    return { ok: true };
  }

  function refresh(term) {
    if (!Number.isSafeInteger(Number(term)) || Number(term) < 1000 || Number(term) > 9999) return Promise.resolve({ ok: false, error: 'Choose a valid term.' });
    if (pending) return Promise.resolve({ ok: false, error: 'AMIS is still refreshing. Try again shortly.' });
    pending = fetchInstructors(term).catch(error => ({ ok: false, error: error.message })).finally(() => { pending = null; });
    return pending;
  }

  let applyRunning = false;
  let isApplyingLock = false;
  let applyState = null;
  let dialogControls = null;
  let dialogControlState = new Map();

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

  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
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

  function showApplyOverlay(active, message = WAIT_MESSAGE) {
    isApplyingLock = active;
    launcher.disabled = active;
    if (dialogControls) {
      for (const control of dialogControls) {
        if (active) {
          if (!dialogControlState.has(control)) {
            dialogControlState.set(control, {
              disabled: Boolean(control.disabled),
              ariaDisabled: control.getAttribute?.('aria-disabled') ?? null,
            });
          }
          if ('disabled' in control) control.disabled = true;
          control.setAttribute?.('aria-disabled', 'true');
        } else {
          const previous = dialogControlState.get(control);
          if (previous && 'disabled' in control) control.disabled = previous.disabled;
          if (previous?.ariaDisabled == null) control.removeAttribute?.('aria-disabled');
          else control.setAttribute?.('aria-disabled', previous.ariaDisabled);
        }
      }
      if (!active) dialogControlState.clear();
    }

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

  function showApplyNotice(message, isError = false) {
    const notice = element('div', message);
    notice.setAttribute('role', isError ? 'alert' : 'status');
    notice.style.cssText = `position:fixed;top:18px;right:18px;z-index:2147483647;max-width:min(520px,calc(100vw - 36px));padding:12px 16px;border:1px solid ${isError ? '#dc2626' : '#86efac'};border-radius:8px;background:${isError ? '#fef2f2' : '#dcfce7'};color:${isError ? '#991b1b' : '#166534'};font:600 14px/1.4 system-ui,sans-serif;box-shadow:0 4px 16px #0002`;
    root.querySelector?.('[data-gradesim-apply-notice]')?.remove();
    notice.setAttribute('data-gradesim-apply-notice', 'true');
    root.append(notice);
  }

  function waitUntil(check, { timeout = 30000, interval = 250, description = 'AMIS page' } = {}) {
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
        let result;
        try { result = check(); } catch { result = null; }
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
      await pause(100);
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
    return /(?:^|\s)[A-Z][A-Z0-9&-]*(?:\s+[A-Z0-9&-]+)*\s+\d{1,3}[A-Z]?(?:\s|$)/.test(text);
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
    const fallback = controlsIn(scope).filter(control => controlHasLabel(control, 'REMOVE'));
    return [...new Set([...observed, ...fallback])];
  }

  function enlistmentIsEmpty() {
    const scope = enlistmentContainer();
    if (!scope) return false;
    const explicitEmpty = /\bNO ACTIVE ENLISTMENT\b/.test(normalizeText(scope.textContent));
    const hasRemove = removeControls(scope).length > 0
      || controlsIn(scope).some(control => controlHasLabel(control, 'CANCEL'));
    return explicitEmpty && !hasRemove && enlistmentRows().length === 0;
  }

  function enlistmentStateReady() {
    const scope = enlistmentContainer();
    if (!scope) return false;
    return enlistmentIsEmpty()
      || enlistmentRows().length > 0
      || controlsIn(scope).some(control => controlHasLabel(control, 'REMOVE')
        || controlHasLabel(control, 'CANCEL') || controlHasLabel(control, 'ENLIST'));
  }

  function enlistmentHasCourse(course) {
    return enlistmentRows().some(row => rowMatchesCourse(row, course));
  }

  function hasEnrollmentSection() {
    return Boolean(findExactText('ACTIVE ENLISTMENT') || document.querySelector?.('#active-enlistment, #active-enlistments'));
  }

  function findRowButton(row, label) {
    return [...(row?.querySelectorAll?.(CONTROL_SELECTOR) || [])].find(button => controlHasLabel(button, label));
  }

  function actionConfirmationDialogs(action) {
    const dialogs = [...(document.querySelectorAll?.('dialog[open],[role="dialog"],[aria-modal="true"],.modal.show,div') || [])]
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
    await pause(150);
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
      await pause(150);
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

  async function waitForStep(check, timeout = 1000, interval = 100) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      try { if (check()) return true; } catch { /* Wait for the DOM to settle. */ }
      await pause(interval);
    }
    return false;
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

  async function removeExistingCourses(state) {
    const maxRemovals = 100;
    for (let attempt = 0; attempt < maxRemovals; attempt++) {
      if (enlistmentIsEmpty()) {
        await pause(REMOVE_STEP_DELAY);
        if (enlistmentIsEmpty()) return;
      }
      const scope = enlistmentContainer();
      const rows = enlistmentRows();
      const removalControls = [...removeControls(scope), ...controlsIn(scope).filter(control => controlHasLabel(control, 'CANCEL'))];
      const row = rows.find(candidate => findRowButton(candidate, 'REMOVE') || findRowButton(candidate, 'CANCEL'))
        || (removalControls.length === 1 && /\bBOOKMARKED\b/.test(normalizeText(scope?.textContent)) ? scope : null);
      const remove = (row && (findRowButton(row, 'REMOVE') || findRowButton(row, 'CANCEL')))
        || enlistmentAction('REMOVE') || enlistmentAction('CANCEL');
      if (!remove) {
        if (enlistmentIsEmpty()) {
          await pause(REMOVE_STEP_DELAY);
          if (enlistmentIsEmpty()) return;
        }
        const refreshed = await waitForStep(() => enlistmentIsEmpty()
          || removeControls(enlistmentContainer()).length > 0, 5000);
        if (enlistmentIsEmpty()) return;
        if (refreshed) continue;
        const disabled = removeControls(scope).filter(isDisabledControl).length;
        throw new Error(disabled
          ? `AMIS still has ${disabled} disabled Remove control(s); no bookmarked row could be safely identified.`
          : 'AMIS still has courses in Active Enlistment, but no Remove control was found in #active-enlistment.');
      }
      if (isDisabledControl(remove)) {
        await waitForStep(() => !isDisabledControl(remove) || remove.isConnected === false, 1200);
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
          await waitForStep(() => !isDisabledControl(currentRemove) || currentRemove.isConnected === false, 800);
          if (currentRemove.isConnected === false) continue;
          if (!enableBookmarkedRemove(currentRemove, currentRow)) break;
        }
        pressKey(currentRemove);
        let moved = await waitForStep(() => actionConfirmationDialogs('remove').length > 0 || removed(), 1600);
        if (!moved) {
          try {
            await activateDomControl(currentRemove, () => actionConfirmationDialogs('remove').length > 0 || removed(), {
              timeout: 15000,
              description: 'AMIS to respond to Remove',
              fallbackDelay: 2500,
              watch: currentRow || scope || currentRemove.parentElement,
            });
          } catch { /* Retry only after checking whether AMIS changed the course state. */ }
        }
        if (actionConfirmationDialogs('remove').length) await acceptAmisConfirmation('remove');
        completed = await waitForStep(removed, 10000);
        if (!completed) await pause(REMOVE_STEP_DELAY);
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
    const dialog = [...(document.querySelectorAll?.('[role="dialog"][aria-modal="true"],dialog[open]') || [])]
      .find(node => visible(node) && /\bFILTER\b/.test(buttonText(node))
        && controlsIn(node).some(control => buttonText(control).includes('APPLY FILTER')));
    if (dialog) return dialog;
    const apply = controlsIn(document).find(control => buttonText(control).includes('APPLY FILTER'));
    if (!apply) return null;
    let node = apply.parentElement;
    for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
      const text = normalizeText(node.textContent);
      if (text.includes('COURSE CODE') && /\bSECTION\b/.test(text) && !text.includes('SEARCH CLASS')) return node;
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
      siblingInput = sibling.matches?.('input,textarea') ? sibling : sibling.querySelector?.('input,textarea');
    }
    const fromLabel = label?.querySelector?.('input,textarea') || siblingInput;
    if (fromLabel && visible(fromLabel)) return fromLabel;
    return [...(panel.querySelectorAll?.('input') || [])].find(input => visible(input) && normalizeText([
      input.getAttribute?.('placeholder'), input.getAttribute?.('aria-label'), input.getAttribute?.('name'),
    ].join(' ')).includes(caption)) || null;
  }

  function searchInputs() {
    const panel = filterPanel();
    const inputs = [...(panel?.querySelectorAll?.('input') || [])].filter(visible);
    const courseInput = panel && (inputForCaption(panel, 'COURSE CODE') || inputs[0]);
    const sectionInput = panel && (inputForCaption(panel, 'SECTION') || inputs.find(input => input !== courseInput));
    return { courseInput, sectionInput };
  }

  async function ensureSearchPanelOpen() {
    if (filterPanel()) return;
    const openSearch = controlsIn(document)
      .find(button => /^(OPEN )?(FILTER|FILTER\/SEARCH|SEARCH FILTERS?)$/.test(buttonText(button)));
    if (!openSearch) throw new Error('Could not locate AMIS Open Filter/Search.');
    await activateDomControl(openSearch, () => Boolean(filterPanel()), {
      timeout: 10000, description: 'the AMIS course filter dialog',
    });
  }

  function setTextInput(input, value) {
    if (!input) return;
    const next = String(value);
    const setter = Object.getOwnPropertyDescriptor(globalThis.HTMLInputElement?.prototype || {}, 'value')?.set;
    const write = text => {
      if (setter) setter.call(input, text);
      else input.value = text;
    };
    input.focus?.();
    try { write(''); } catch { input.value = ''; }
    const emit = (inputType, data) => {
      const Type = globalThis.InputEvent || Event;
      const init = { bubbles: true };
      if (globalThis.InputEvent) {
        init.inputType = inputType;
        init.data = data;
      }
      input.dispatchEvent(new Type('input', init));
    };
    emit('deleteContentBackward', '');
    try { write(next); } catch { input.value = next; }
    if (input.value !== next) input.value = next;
    emit('insertText', next);
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function addResultFor(course) {
    const specific = course.childSection || course.lectureSection;
    const rows = [...(document.querySelectorAll?.('tr.transition-all,tr,[role="row"]') || [])].filter(visible);
    const exactRows = rows.filter(row => rowMatchesCourse(row, course));
    const sectionRows = exactRows.length ? exactRows : rows.filter(row =>
      containsWholeValue(enrollmentRowText(row), course.courseCode)
      && specific && containsWholeSection(enrollmentRowText(row), specific));
    for (const row of sectionRows) {
      const byLabel = controlsIn(row).find(control => controlHasLabel(control, 'ADD'));
      const byObservedAction = [...(row.querySelectorAll?.(
        'a[href="#active-enlistment"].bg-green-500,a[href="#active-enlistment"],a.bg-green-500,button.bg-green-500',
      ) || [])].find(visible);
      const add = byLabel || byObservedAction;
      if (add) return { add, row };
    }

    for (const add of controlsIn(document).filter(control => controlHasLabel(control, 'ADD'))) {
      let node = add.parentElement;
      for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
        const text = normalizeText(node.textContent);
        if (text.includes('ACTIVE ENLISTMENT') && text.includes('SEARCH CLASS')) break;
        if (rowMatchesCourse(node, course)) return { add, row: node };
      }
    }
    return null;
  }

  function enableMatchedAdd(control, row, course) {
    if (!control || !row || !controlHasLabel(control, 'ADD')
        && !control.matches?.('a[href="#active-enlistment"].bg-green-500,button.bg-green-500')) return false;
    if (!rowMatchesCourse(row, course)
        && !(containsWholeValue(enrollmentRowText(row), course.courseCode)
          && containsWholeSection(enrollmentRowText(row), course.childSection || course.lectureSection))) return false;
    if (control.closest?.('fieldset:disabled,[inert]')) return false;
    control.disabled = false;
    control.removeAttribute?.('disabled');
    control.removeAttribute?.('aria-disabled');
    control.classList?.remove('disabled', 'is-disabled', 'pointer-events-none', 'cursor-not-allowed');
    if (control.style) control.style.pointerEvents = 'auto';
    return !isDisabledControl(control);
  }

  function searchSettled(course) {
    const found = addResultFor(course);
    if (found) return found;
    const empty = [...(document.querySelectorAll?.('td,div,p,span') || [])]
      .some(el => visible(el) && /\bNO (DATA AVAILABLE|RESULTS|MATCHING RECORDS)\b/.test(buttonText(el)));
    return empty ? { add: null, row: null } : null;
  }

  async function filterCourseRows(course) {
    await ensureSearchPanelOpen();
    const { courseInput, sectionInput } = searchInputs();
    if (!courseInput) throw new Error('Could not locate AMIS Course Code search.');
    const specificSection = course.childSection || course.lectureSection;
    setTextInput(courseInput, course.courseCode);
    if (sectionInput && specificSection) setTextInput(sectionInput, specificSection);
    const apply = controlsIn(filterPanel() || document).find(button => buttonText(button).includes('APPLY FILTER'));
    if (!apply) throw new Error('Could not locate the AMIS Apply Filter button.');
    return activateDomControl(apply, () => searchSettled(course), {
      timeout: 20000,
      description: `search results for ${course.courseCode} ${specificSection || ''}`,
      watch: document.querySelector?.('table') || document.body,
    });
  }

  function containsWholeValue(text, value) {
    const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(^|[^A-Z0-9])${escaped}(?=$|[^A-Z0-9])`, 'i').test(text);
  }

  function containsWholeSection(text, value) {
    const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp(`(^|[^A-Z0-9-])${escaped}(?=$|[\\s,;()/:])`, 'i').test(text);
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
    const course = text.match(/\b[A-Z][A-Z0-9&-]*(?:\s+[A-Z0-9&-]+)*\s+\d{1,3}[A-Z]?\b/)?.[0] || '';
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

  async function addPlannedCourses(state) {
    const courses = normalizePlannedCourses(state.courses);
    const queue = Array.isArray(state.pendingCourses)
      ? state.pendingCourses.map(item => normalizePlannedCourses([item])[0]).filter(Boolean)
      : courses.slice();
    state.pendingCourses = queue;
    while (queue.length) {
      const course = queue[0];
      const alreadyAdded = enlistmentHasCourse(course);
      if (alreadyAdded) {
        queue.shift();
        state.pendingCourses = queue;
        state.completedAdditions = (state.completedAdditions || 0) + 1;
        await setApplyState({ ...state, status: 'adding', pendingCourses: queue.slice(), updatedAt: Date.now() });
        continue;
      }
      let verified = false;
      for (let clickAttempt = 0; clickAttempt < 3 && !verified; clickAttempt++) {
        if (enlistmentHasCourse(course)) {
          verified = true;
          break;
        }
        const result = await filterCourseRows(course);
        const add = result?.add;
        if (!add) {
          if (clickAttempt < 2) {
            await pause(500);
            continue;
          }
          throw new Error(`AMIS did not expose a matching Add control for ${course.courseCode} ${course.sections.join(' / ')}.`);
        }
        if (isDisabledControl(add) && !enableMatchedAdd(add, result.row, course)) {
          if (clickAttempt < 2) {
            await pause(500);
            continue;
          }
          throw new Error(`AMIS Add control remained disabled for ${course.courseCode} ${course.sections.join(' / ')}.`);
        }
        try {
          await activateDomControl(add, () => actionConfirmationDialogs('add').length > 0
            || enlistmentHasCourse(course), {
            timeout: 8000,
            description: `AMIS to respond to Add for ${course.courseCode} ${course.sections.join(' / ')}`,
            fallbackDelay: 1000,
            watch: enlistmentContainer() || add.parentElement,
          });
        } catch { /* Re-search and retry only after checking the enlistment state. */ }
        await acceptAmisConfirmation('add');
        verified = await waitForStep(() => enlistmentHasCourse(course), 6000);
        if (!verified) await pause(400);
      }
      if (!verified) {
        throw new Error(`AMIS did not verify ${course.courseCode} ${course.sections.join(' / ')} in Active Enlistment after 3 attempts.`);
      }
      queue.shift();
      state.pendingCourses = queue;
      state.completedAdditions = (state.completedAdditions || 0) + 1;
      await setApplyState({ ...state, status: 'adding', pendingCourses: queue.slice(), updatedAt: Date.now() });
      await pause(350);
    }
  }

  async function completeApplySchedule(state) {
    if (state.pendingCourses?.length) throw new Error('AMIS still has courses waiting to be added.');
    const missing = (state.courses || []).filter(course => !enlistmentHasCourse(course));
    if (missing.length) {
      throw new Error(`Could not verify these courses in Active Enlistment: ${missing.map(course => `${course.courseCode} ${course.sections.join(' / ')}`).join(', ')}.`);
    }
    applyRunning = false;
    await chrome.storage.local.remove(APPLY_STORAGE_KEY);
    applyState = null;
    showApplyOverlay(false);
    showApplyNotice(DONE_MESSAGE);
    await chrome.storage.local.set({ [APPLY_NOTICE_KEY]: { message: DONE_MESSAGE, error: false, at: Date.now() } });
  }

  async function failApplySchedule(error, state) {
    applyRunning = false;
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
    const courses = normalizePlannedCourses(rawState?.courses);
    if (!courses.length) return { ok: false, error: 'The planner has no selected courses to apply.' };
    const state = {
      ...rawState,
      courses,
      pendingCourses: courses.map(course => ({ ...course, sections: [...course.sections] })),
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
    applyRunning = true;
    let progress = state;
    showApplyOverlay(true, WAIT_MESSAGE);
    try {
      await waitUntil(() => hasEnrollmentSection() &&
        enlistmentStateReady() &&
        document.querySelector?.('button') &&
        document.body?.textContent?.includes('Search Class'), {
        timeout: 90000, description: 'the AMIS enrollment controls',
      });
      const latest = (await chrome.storage.local.get(APPLY_STORAGE_KEY))[APPLY_STORAGE_KEY] || state;
      progress = latest;
      if (!latest.removalsComplete) {
        await setApplyState({ ...latest, status: 'removing', updatedAt: Date.now() });
        await removeExistingCourses(latest);
        latest.removalsComplete = true;
      }
      if (!ADD_PHASE_ENABLED) {
        await finishRemovalPhase(latest);
        return;
      }
      latest.pendingCourses ||= normalizePlannedCourses(latest.courses);
      await addPlannedCourses(latest);
      await completeApplySchedule(latest);
    } catch (error) {
      await failApplySchedule(error, progress);
    }
  }

  async function resumeApplySchedule() {
    const stored = await chrome.storage.local.get([APPLY_STORAGE_KEY, APPLY_NOTICE_KEY]).catch(() => ({}));
    const state = stored?.[APPLY_STORAGE_KEY];
    if (state?.active && location.origin === AMIS_ORIGIN && /^\/student\/enrollment\/?$/.test(location.pathname)) {
      showApplyOverlay(true, WAIT_MESSAGE);
      void runApplySchedule(state);
    } else if (stored?.[APPLY_NOTICE_KEY]?.message) {
      showApplyNotice(stored[APPLY_NOTICE_KEY].message, stored[APPLY_NOTICE_KEY].error);
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type === 'FETCH_INSTRUCTORS') {
      refresh(message.term).then(reply);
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
    if (changes[APPLY_STORAGE_KEY]) {
      applyState = changes[APPLY_STORAGE_KEY].newValue || null;
      const active = Boolean(applyState?.active);
      showApplyOverlay(active, applyState?.message || WAIT_MESSAGE);
      if (!active && applyState?.status === 'failed' && applyState.message) showApplyNotice(applyState.message, true);
    }
    if (changes[APPLY_NOTICE_KEY]?.newValue?.message) {
      const notice = changes[APPLY_NOTICE_KEY].newValue;
      showApplyNotice(notice.message, notice.error);
    }
  });

  setInterval(() => {
    const token = localStorage.getItem('auth._token.local');
    if (token !== previousToken) {
      previousToken = token;
      live = null;
      chrome.storage.local.remove('amisInstructors');
    }
    launcher.hidden = !token || token === 'false';
  }, 2000);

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
  style.textContent = `:host{all:initial;font:14px/1.5 system-ui;color:#292524}button,a{font:inherit}button{cursor:pointer}button:focus-visible,a:focus-visible{outline:3px solid #bd8618;outline-offset:3px}.launch{position:fixed;bottom:20px;right:20px;z-index:2147483646;border:0;border-radius:8px;padding:12px 18px;background:#7b1113;color:white;box-shadow:0 4px 14px #0003}dialog{position:fixed;inset:0;width:calc(100vw - 24px);height:calc(100dvh - 24px);max-width:none;max-height:none;margin:auto;padding:0;border:0;border-radius:8px;background:#faf9f6;color:#292524}dialog::backdrop{background:#0007}.panel{display:flex;flex-direction:column;height:100%}header{display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid #d6d3d1}.brand{font-weight:700;margin-right:4px}.tabs{display:flex;gap:4px;margin-right:auto;background:#efede8;padding:3px;border-radius:8px}.tab{border:0;border-radius:6px;padding:5px 12px;background:transparent;color:#57534e;font-weight:500}.tab[aria-selected="true"]{background:white;color:#7b1113;font-weight:600;box-shadow:0 1px 2px #0001}header a{color:#7b1113}header .close{padding:6px 12px;border:1px solid #d6d3d1;border-radius:6px;background:white}.frames{flex:1;display:flex;min-height:0}iframe{width:100%;height:100%;flex:1;border:0;min-height:0}.status{margin:0;padding:6px 16px;font-size:12px;color:#57534e;border-bottom:1px solid #e7e5e4}[hidden]{display:none!important}@media(max-width:640px){header{gap:8px;flex-wrap:wrap}dialog{width:100vw;height:100dvh;border-radius:0}.tabs{order:3;width:100%;margin-right:0}.tab{flex:1}.brand{margin-right:auto}}`;
  root.append(style);
  const launcher = element('button', 'Open planner');
  launcher.className = 'launch';
  launcher.hidden = !previousToken || previousToken === 'false';
  root.append(launcher);
  document.documentElement.append(host);

  let dialog;
  launcher.addEventListener('click', async () => {
    if (dialog) {
      dialog.showModal();
      return;
    }
    if (launcher.disabled) return;
    launcher.disabled = true;

    const stored = await chrome.storage.local.get(['enlisted', 'selectedProgram', LAST_TAB_KEY]).catch(() => ({}));
    const enlisted = stored.enlisted || {};
    let currentProgram = validProgram(stored.selectedProgram) ? stored.selectedProgram.trim().toUpperCase() : null;
    const savedKeys = Object.keys(enlisted).map(Number).filter(validTerm);
    let currentTerm = savedKeys.length ? Math.max(...savedKeys) : null;
    try {
      const schedule = await get('/scheduled-features/student_enlistment?role=student');
      const detected = schedule.nextSchedule?.term_id || schedule.activeTerm?.term_id;
      if (validTerm(detected)) currentTerm = Number(detected);
    } catch { /* The planner can still open with its saved term. */ }

    let activeTab = stored[LAST_TAB_KEY] === 'room-tba' ? 'room-tba' : 'gradesim';
    let gradesimFrame = null;
    let roomTbaFrame = null;
    let gradesimReady = false;
    let roomTbaReady = false;
    let pendingGradeSimTake = null;
    let pendingRoomTbaImport = null;
    const sendLive = () => {
      if (!roomTbaReady || live?.term !== currentTerm || !roomTbaFrame?.contentWindow) return;
      roomTbaFrame.contentWindow.postMessage({ type: 'ROOM_TBA_LIVE_CLASSES', ...live }, ROOM_TBA_ORIGIN);
    };
    let gradesimNewTabUrl = buildGradeSimUrl();
    let roomTbaNewTabUrl = buildRoomTbaUrl({
      term: currentTerm,
      refs: validTerm(currentTerm) && enlisted[currentTerm]?.length ? enlisted[currentTerm] : null,
      program: currentProgram,
    });

    dialog = element('dialog');
    dialog.setAttribute('aria-label', 'GradeSim and Room TBA planner');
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
    close.addEventListener('click', () => dialog.close());
    header.append(brand, tablist, fallback, close);

    const status = element('p');
    status.className = 'status';
    status.setAttribute('role', 'status');

    const frames = element('div');
    frames.className = 'frames';

    function statusFor(tab) {
      if (tab === 'gradesim') {
        return gradesimReady
          ? 'Course planner ready. Your grades and plan stay in your browser.'
          : 'Loading course planner. If it doesn’t appear, open it in a new tab.';
      }
      return roomTbaReady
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

      if (persist) void chrome.storage.local.set({ [LAST_TAB_KEY]: activeTab }).catch(() => {});
      if (!isGradeSim && validTerm(currentTerm)) void refresh(currentTerm).then(sendLive);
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
      const payload = event.data;
      if (!payload || typeof payload !== 'object') return;
      if (event.origin === GRADESIM_ORIGIN && gradesimFrame && event.source === gradesimFrame.contentWindow) {
        if (payload.type === 'GRADESIM_PLANNER_READY') {
          gradesimReady = true;
          if (activeTab === 'gradesim') status.textContent = statusFor('gradesim');
          if (pendingGradeSimTake && gradesimFrame.contentWindow) {
            gradesimFrame.contentWindow.postMessage({ type: 'GRADESIM_TAKE_COURSES', ...pendingGradeSimTake }, GRADESIM_ORIGIN);
            pendingGradeSimTake = null;
          }
          return;
        }
        if (payload.type === 'GRADESIM_PLANNER_CLOSE') {
          dialog.close();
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
        if (payload.type === 'ROOM_TBA_PLANNER_READY') {
          roomTbaReady = true;
          sendLive();
          if (activeTab === 'room-tba') status.textContent = statusFor('room-tba');
          if (pendingRoomTbaImport && roomTbaFrame.contentWindow) {
            roomTbaFrame.contentWindow.postMessage({ type: 'ROOM_TBA_IMPORT_PLAN', ...pendingRoomTbaImport }, ROOM_TBA_ORIGIN);
            pendingRoomTbaImport = null;
          }
          return;
        }
        if (payload.type === 'ROOM_TBA_APPLY_AMIS') {
          const target = payload.payload;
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
          dialog.close();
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
      dialog.addEventListener('close', () => launcher.focus());
    dialogControls = [tabGradeSim, tabRoomTba, fallback, close];
    if (isApplyingLock) showApplyOverlay(true, applyState?.message || WAIT_MESSAGE);
    panel.append(header, status, frames);
    dialog.append(panel);
    root.append(dialog);
    setActiveTab(activeTab, { persist: false });
    dialog.showModal();
    launcher.disabled = false;
    if (validTerm(currentTerm)) void refresh(currentTerm).then(sendLive);
  });

  void resumeApplySchedule();
})();
