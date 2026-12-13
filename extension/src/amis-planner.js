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
  const buttonText = el => normalizeText(el?.textContent);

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
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const poll = () => {
        let result;
        try { result = check(); } catch { result = null; }
        if (result) return resolve(result);
        if (Date.now() - started >= timeout) return reject(new Error(`Timed out waiting for ${description}.`));
        setTimeout(poll, interval);
      };
      poll();
    });
  }

  function enrollmentRows() {
    const activeList = document.querySelector?.('#active-enlistment, #active-enlistments');
    let scope = activeList;
    if (!scope) {
      const heading = [...(document.querySelectorAll?.('h1,h2,h3,h4,h5,h6,[role="heading"]') || [])]
        .find(node => visible(node) && buttonText(node) === 'ACTIVE ENLISTMENT');
      scope = heading?.closest?.('section, article, .card, [class*="enlistment"]')
        || heading?.parentElement?.parentElement
        || null;
    }
    if (!scope) return [];

    const candidates = [...(scope.querySelectorAll?.('tr,[role="row"],.grid.grid-cols-5,.enlistment-row,.active-enlistment-row,li') || [])];
    const rows = candidates.filter(row => visible(row)
      && [...(row.querySelectorAll?.('button,a') || [])].some(control => ['REMOVE', 'CANCEL', 'ENLIST'].includes(buttonText(control))));
    if (rows.length) return [...new Set(rows)];

    const fallback = [];
    for (const control of scope.querySelectorAll?.('button,a') || []) {
      if (!['REMOVE', 'CANCEL', 'ENLIST'].includes(buttonText(control))) continue;
      let row = control.parentElement;
      while (row && row !== scope) {
        const text = normalizeText(row.textContent);
        if (/\b(BOOKMARKED|ENLISTED|ENROLLED|FINALIZED)\b/.test(text)) {
          fallback.push(row);
          break;
        }
        row = row.parentElement;
      }
    }
    return [...new Set(fallback)].filter(visible);
  }

  function hasEnrollmentSection() {
    if (document.querySelector?.('#active-enlistment, #active-enlistments')) return true;
    return [...(document.querySelectorAll?.('h1,h2,h3,h4,h5,h6,[role="heading"]') || [])]
      .some(node => visible(node) && buttonText(node) === 'ACTIVE ENLISTMENT');
  }

  function findRowButton(row, label) {
    return [...(row?.querySelectorAll?.('button,a') || [])].find(button => buttonText(button) === label);
  }

  async function removeExistingBookmarks(state) {
    const maxActions = 60;
    for (let action = 0; action < maxActions; action++) {
      const rows = enrollmentRows();
      const bookmarked = rows.find(row => /\bBOOKMARKED\b/.test(normalizeText(row.textContent)));
      if (!bookmarked) {
        const enlisted = rows.find(row => /\b(ENLISTED|ENROLLED)\b/.test(normalizeText(row.textContent)));
        if (enlisted) {
          const cancel = findRowButton(enlisted, 'CANCEL');
          if (!cancel || cancel.disabled) {
            throw new Error('AMIS has an enlisted course that cannot currently be cancelled. It was not changed.');
          }
          cancel.click();
          await setApplyState({ ...state, status: 'awaiting-amis-cancellation-confirmation', updatedAt: Date.now() });
          await waitUntil(() => !enlisted.isConnected || !/\b(ENLISTED|ENROLLED)\b/.test(normalizeText(enlisted.textContent)), {
            timeout: 120000, description: 'your confirmation of the AMIS cancellation',
          });
          state.completedRemovals = (state.completedRemovals || 0) + 1;
          await setApplyState({ ...state, status: 'removing', updatedAt: Date.now() });
          await pause(500);
          continue;
        }
        const finalized = rows.some(row => /\bFINALIZED\b/.test(normalizeText(row.textContent)));
        if (finalized) {
          throw new Error('AMIS has finalized courses that cannot be replaced automatically. They were not changed.');
        }
        return;
      }
      const remove = findRowButton(bookmarked, 'REMOVE');
      if (!remove || remove.disabled) throw new Error('Could not safely locate an enabled Remove button for a bookmarked course.');
      remove.click();
      await waitUntil(() => !bookmarked.isConnected || !/\bBOOKMARKED\b/.test(normalizeText(bookmarked.textContent)), {
        timeout: 20000, description: 'the bookmarked course removal to settle',
      });
      await pause(350);
      state.completedRemovals = (state.completedRemovals || 0) + 1;
      await setApplyState({ ...state, status: 'removing', updatedAt: Date.now() });
    }
    throw new Error('AMIS still shows bookmarked courses after the safe removal limit.');
  }

  function searchInputs() {
    const inputs = [...(document.querySelectorAll?.('#active-enlistment ~ * input[type="text"], input[type="text"]') || [])]
      .filter(input => visible(input) && !input.closest?.('#active-enlistment'));
    let courseInput = null;
    let sectionInput = null;
    for (const input of inputs) {
      const region = normalizeText([
        input.getAttribute?.('aria-label'),
        input.getAttribute?.('placeholder'),
        input.getAttribute?.('name'),
        input.closest?.('label')?.textContent,
        input.parentElement?.textContent,
        input.parentElement?.parentElement?.textContent,
      ].filter(Boolean).join(' '));
      if (!courseInput && /\bCOURSE CODE\b/.test(region)) courseInput = input;
      if (!sectionInput && /\bSECTION\b/.test(region) && input !== courseInput) sectionInput = input;
    }
    const fallbackInputs = courseInput
      ? [courseInput, sectionInput].filter(Boolean)
      : inputs.filter(input => !/\b(SEARCH|FILTER)\b/.test(normalizeText(input.getAttribute?.('placeholder'))));
    return { courseInput, sectionInput, fallbackInputs };
  }

  async function ensureSearchPanelOpen() {
    if (searchInputs().fallbackInputs.length) return;
    const openSearch = [...(document.querySelectorAll?.('button') || [])]
      .find(button => visible(button) && /^(OPEN )?(FILTER|FILTER\/SEARCH|SEARCH FILTERS?)$/.test(buttonText(button)));
    if (openSearch) {
      openSearch.click();
      await pause(250);
    }
    await waitUntil(() => searchInputs().fallbackInputs.length > 0, {
      timeout: 10000, description: 'the AMIS course search fields',
    });
  }

  function setTextInput(input, value) {
    if (!input) return;
    const setter = Object.getOwnPropertyDescriptor(globalThis.HTMLInputElement?.prototype || {}, 'value')?.set;
    if (setter) setter.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function filterCourseRows(course) {
    await ensureSearchPanelOpen();
    const { courseInput, sectionInput, fallbackInputs } = searchInputs();
    const codeField = courseInput || fallbackInputs[0];
    const sectionField = sectionInput || fallbackInputs[1];
    if (!codeField) throw new Error('Could not locate AMIS Course Code search.');
    setTextInput(codeField, course.courseCode);
    if (sectionField && course.lectureSection) setTextInput(sectionField, course.lectureSection);
    const apply = [...(document.querySelectorAll?.('button') || [])]
      .find(button => buttonText(button).includes('APPLY FILTER') && visible(button));
    if (!apply) throw new Error('Could not locate the AMIS Apply Filter button.');
    apply.click();
    await pause(600);
    return waitUntil(() => {
      const rows = [...(document.querySelectorAll?.('tbody tr') || [])].filter(visible);
      if (rows.some(row => rowMatchesCourse(row, course))) return rows;
      if (rows.some(row => /NO (MATCHING )?RECORDS|NO RESULTS/.test(normalizeText(row.textContent)))) return rows;
      return null;
    }, { timeout: 20000, description: `search results for ${course.courseCode}` });
  }

  function rowMatchesCourse(row, course) {
    const text = normalizeText(row.textContent);
    if (!text.includes(course.courseCode)) return false;
    const targets = [course.lectureSection, course.childSection].filter(Boolean);
    return targets.length > 0 && targets.every(section => text.includes(section));
  }

  async function addPlannedCourses(state) {
    const courses = normalizePlannedCourses(state.courses);
    for (const course of courses) {
      const rows = await filterCourseRows(course);
      const candidate = rows.find(row => rowMatchesCourse(row, course));
      if (!candidate) {
        throw new Error(`AMIS did not show an offering matching ${course.courseCode} ${course.sections.join(' / ')}.`);
      }
      const add = [...(candidate.querySelectorAll?.('a,button') || [])]
        .find(control => buttonText(control) === 'ADD' && visible(control));
      if (!add) throw new Error(`Could not locate the Add control for ${course.courseCode}.`);
      add.click();
      await waitUntil(() => enrollmentRows().some(row => {
        const text = normalizeText(row.textContent);
        return text.includes(course.courseCode) && /\bBOOKMARKED\b/.test(text);
      }), { timeout: 20000, description: `AMIS to bookmark ${course.courseCode}` });
      state.completedAdditions = (state.completedAdditions || 0) + 1;
      await setApplyState({ ...state, status: 'adding', updatedAt: Date.now() });
      await pause(350);
    }
  }

  async function completeApplySchedule(state) {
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
    await chrome.storage.local.set({ [APPLY_STORAGE_KEY]: recoverable });
    showApplyOverlay(false);
    showApplyNotice(message, true);
  }

  async function startApplySchedule(rawState) {
    if (applyRunning) return { ok: false, error: 'Schedule application is already running.' };
    const courses = normalizePlannedCourses(rawState?.courses);
    if (!courses.length) return { ok: false, error: 'The planner has no selected courses to apply.' };
    const state = {
      ...rawState,
      courses,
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
        document.querySelector?.('button') &&
        document.body?.textContent?.includes('Search Class'), {
        timeout: 90000, description: 'the AMIS enrollment controls',
      });
      const latest = (await chrome.storage.local.get(APPLY_STORAGE_KEY))[APPLY_STORAGE_KEY] || state;
      progress = latest;
      await setApplyState({ ...latest, status: 'removing', updatedAt: Date.now() });
      await removeExistingBookmarks(latest);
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
