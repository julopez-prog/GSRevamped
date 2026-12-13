(function () {
  'use strict';
  const data = globalThis.GradeSimAmis;
  const AMIS_ORIGIN = 'https://amis.uplb.edu.ph';
  const WAIT_MESSAGE = 'Please wait for the program to apply your schedule. Do not close or refresh.';
  const DONE_MESSAGE = 'New schedule application done.';
  let cache = null;
  let applyState = null;
  let applyNotice = null;
  const roots = new WeakMap();
  const connectViews = new Set();
  const disabledHostControls = new Map();
  let scheduled = false;
  let posted = 0;
  const PLAN_KEY = 'room-tba-planner';
  const HISTORY_KEY = 'amisPlannerHistory';
  const HISTORY_LIMIT = 50;
  const history = { undo: [], redo: [], last: null, ready: false };
  let historySaved = false;
  const usable = () => cache && Date.now() - cache.fetchedAt < data.maxAge;

  const normalizeText = value => String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();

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

  // Course|Section|Type pairs of the active plan, used to check that the page
  // re-rendered after a restore.
  function planSignature(raw) {
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.plans)) return '';
      const termKey = activeTermKey();
      const activeId = termKey && parsed.activePlanIdByTerm?.[termKey];
      const plan = parsed.plans.find(item => item && item.id === activeId)
        || parsed.plans.find(item => termKey && String(item?.termId) === termKey)
        || parsed.plans[0];
      return [...new Set((plan?.sections || [])
        .filter(section => section && !section.stale)
        .map(section => `${normalizeText(section.courseCode)}|${normalizeText(section.section)}|${normalizeText(section.type || 'LEC')}`))]
        .sort().join(';');
    } catch { return ''; }
  }

  function domSignature() {
    const parts = [];
    for (const slot of document.querySelectorAll?.('[data-amis-instructor]') || []) {
      if (slot?.dataset) parts.push(`${normalizeText(slot.dataset.course)}|${normalizeText(slot.dataset.section)}|${normalizeText(slot.dataset.type || 'LEC')}`);
    }
    for (const card of document.querySelectorAll?.('.planner-offering') || []) {
      const courseCode = normalizeText(card.querySelector?.('.planner-offering__course')?.textContent);
      for (const part of card.querySelectorAll?.('.planner-offering__part') || []) {
        const type = normalizeText(part.querySelector?.('.planner-offering__part-type')?.textContent || 'LEC');
        const section = normalizeText(part.querySelector?.('.planner-offering__part-section')?.textContent);
        if (courseCode && section) parts.push(`${courseCode}|${section}|${type}`);
      }
    }
    return [...new Set(parts)].sort().join(';');
  }

  function saveHistory() {
    if (historySaved) return;
    historySaved = true;
    Promise.resolve().then(() => {
      historySaved = false;
      chrome.storage.local.set?.({
        [HISTORY_KEY]: { undo: history.undo.slice(-HISTORY_LIMIT), redo: history.redo.slice(-HISTORY_LIMIT), last: history.last },
      });
    });
  }

  // Called after every render: a changed plan means the user moved a subject.
  function recordPlannerChange() {
    const current = readPlan();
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
  }

  function syncHistoryButtons() {
    const locked = Boolean(applyState?.active);
    for (const view of connectViews) {
      if (!view.undoButton) continue;
      view.undoButton.disabled = locked || history.undo.length === 0;
      view.redoButton.disabled = locked || history.redo.length === 0;
      view.undoButton.setAttribute('aria-disabled', view.undoButton.disabled ? 'true' : 'false');
      view.redoButton.setAttribute('aria-disabled', view.redoButton.disabled ? 'true' : 'false');
    }
  }

  // Write a snapshot back, let the planner repaint, and reload only if it did not.
  async function restorePlan(raw) {
    if (raw === null) return false;
    const expected = planSignature(raw);
    const previous = readPlan();
    try { globalThis.localStorage?.setItem?.(PLAN_KEY, raw); } catch { return false; }
    try {
      globalThis.dispatchEvent?.(new StorageEvent('storage', { key: PLAN_KEY, oldValue: previous, newValue: raw }));
    } catch { /* StorageEvent with storageArea is not constructible everywhere. */ }
    try {
      globalThis.dispatchEvent?.(new CustomEvent('roomtba:planner-restore', { detail: { raw } }));
    } catch { /* Optional integration hook. */ }
    history.last = raw;
    saveHistory();
    schedule();
    const rendered = await new Promise(resolve => {
      const started = Date.now();
      const check = () => {
        if (expected !== '' && domSignature() === expected) return resolve(true);
        if (Date.now() - started > 400) return resolve(false);
        setTimeout(check, 40);
      };
      check();
    });
    if (!rendered) {
      // The planner ignored the write: reload so the restored snapshot renders.
      try { globalThis.localStorage?.setItem?.(PLAN_KEY, raw); } catch { /* The reload below reads what it can. */ }
      globalThis.location?.reload?.();
    }
    return true;
  }

  function stepHistory(direction) {
    if (applyState?.active) return false;
    const from = direction === 'undo' ? history.undo : history.redo;
    const to = direction === 'undo' ? history.redo : history.undo;
    if (!from.length) return false;
    const current = readPlan();
    const next = from.pop();
    if (current !== null) {
      to.push(current);
      if (to.length > HISTORY_LIMIT) to.shift();
    }
    restorePlan(next);
    syncHistoryButtons();
    return true;
  }

  const undoPlanner = () => stepHistory('undo');
  const redoPlanner = () => stepHistory('redo');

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
        if (!saved) return;
        history.undo = Array.isArray(saved.undo) ? saved.undo.slice(-HISTORY_LIMIT) : [];
        history.redo = Array.isArray(saved.redo) ? saved.redo.slice(-HISTORY_LIMIT) : [];
        history.last = typeof saved.last === 'string' ? saved.last : null;
        history.ready = Boolean(saved.last);
        syncHistoryButtons();
      }).catch(() => { /* History is optional. */ });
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

    for (const slot of document.querySelectorAll?.('[data-amis-instructor]') || []) {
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

    return groupPlannedSections(rawSections);
  }

  function formatClock(minutes) {
    const hour24 = Math.floor(minutes / 60);
    const hour = hour24 % 12 || 12;
    return `${hour}:${String(minutes % 60).padStart(2, '0')} ${hour24 < 12 ? 'AM' : 'PM'}`;
  }

  function meetingRecords(value, depth = 0, output = []) {
    if (!value || depth > 5) return output;
    if (typeof value === 'object' && typeof value.nodeType === 'number') return output;
    if (Array.isArray(value)) {
      for (const item of value) meetingRecords(item, depth + 1, output);
      return output;
    }
    if (typeof value !== 'object') return output;
    const day = value.date || value.day || value.days || value.weekday || value.weekdays;
    const start = value.start_time || value.startTime || value.start || value.from;
    const end = value.end_time || value.endTime || value.end || value.to;
    if (day && start && end) output.push({ date: day, start_time: start, end_time: end });
    for (const child of Object.values(value)) {
      if (child && typeof child === 'object') meetingRecords(child, depth + 1, output);
    }
    return output;
  }

  function plannerScheduleOfferings(courses, term) {
    const planned = new Set((courses || []).flatMap(course =>
      (course.sections || []).map(section => `${normalizeText(course.courseCode)}|${normalizeText(section)}`)));
    const offerings = [];
    const add = (code, section, type, record, text) => {
      const courseCode = normalizeText(code), sectionCode = normalizeText(section);
      if (!planned.has(`${courseCode}|${sectionCode}`)) return;
      const raw = meetingRecords(record);
      const dates = raw.length ? raw : data.meetingsFromText(text || '');
      if (!dates.length) return;
      offerings.push({
        course: { course_code: courseCode }, section: sectionCode, type,
        term_id: term == null ? null : Number(term), class_dates: dates,
      });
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
          if (!section?.stale) add(section.courseCode, section.section, section.type, section, JSON.stringify(section));
        }
      }
    } catch { /* Continue with the currently rendered planner details. */ }

    for (const card of document.querySelectorAll?.('.planner-offering') || []) {
      const code = card.querySelector?.('.planner-offering__course')?.textContent;
      for (const part of card.querySelectorAll?.('.planner-offering__part') || []) {
        const section = part.querySelector?.('.planner-offering__part-section')?.textContent;
        const type = part.querySelector?.('.planner-offering__part-type')?.textContent || 'LEC';
        add(code, section, type, part, part.textContent);
      }
    }
    return offerings;
  }

  function plannerNodeMatches(node, courseCode, section) {
    const text = normalizeText(node?.textContent);
    const escape = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const hasCourse = new RegExp(`(^|[^A-Z0-9])${escape(courseCode)}(?=$|[^A-Z0-9])`, 'i').test(text);
    const hasSection = new RegExp(`(^|[^A-Z0-9-])${escape(section)}(?=$|[\\s,;()/:])`, 'i').test(text);
    return hasCourse && hasSection;
  }

  function plannerVisualConflict(courses) {
    const blocks = [];
    const candidates = [...(document.querySelectorAll?.(
      '[data-amis-instructor],.planner-offering__part,[class*="schedule-event"],[class*="course-block"],[data-course][data-section]',
    ) || [])].filter(node => visible(node) && node.getClientRects?.().length);
    for (const course of courses || []) {
      for (const section of course.sections || []) {
        for (const node of candidates) {
          const attrs = node.dataset || {};
          const dataMatches = normalizeText(attrs.course) === normalizeText(course.courseCode)
            && normalizeText(attrs.section) === normalizeText(section);
          if (!dataMatches && !plannerNodeMatches(node, course.courseCode, section)) continue;
          let block = null;
          for (let parent = node.parentElement, depth = 0; parent && depth < 8; parent = parent.parentElement, depth++) {
            if (!plannerNodeMatches(parent, course.courseCode, section)) continue;
            const style = globalThis.getComputedStyle?.(parent);
            const className = typeof parent.className === 'string' ? parent.className : '';
            if (style?.position === 'absolute'
                || (style?.gridRowStart && style.gridRowStart !== 'auto')
                || (style?.gridColumnStart && style.gridColumnStart !== 'auto')
                || /schedule-event|course-block|planner-event|timetable-event/i.test(className)) {
              block = parent;
            }
          }
          if (!block) continue;
          const rect = block.getBoundingClientRect();
          if (rect.width > 2 && rect.height > 2
              && rect.width < (globalThis.innerWidth || 5000) * 0.8
              && rect.height < (globalThis.innerHeight || 5000) * 0.8) {
            blocks.push({ courseCode: course.courseCode, section, block, rect });
            break;
          }
        }
      }
    }
    for (let i = 0; i < blocks.length; i++) {
      for (let j = i + 1; j < blocks.length; j++) {
        const a = blocks[i], b = blocks[j];
        if (a.block === b.block) continue;
        const overlapX = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
        const overlapY = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
        if (overlapX > 2 && overlapY > 2) return { first: a, second: b };
      }
    }
    return null;
  }

  function validatePlannedSchedule(courses, term) {
    const liveClasses = usable() && Array.isArray(cache.classes)
      && (term == null || String(cache.term) === String(term)) ? cache.classes : [];
    const offerings = [...liveClasses, ...plannerScheduleOfferings(courses, term)];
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
    if (result.missing.length) {
      const visual = plannerVisualConflict(courses);
      if (visual) {
        return {
          ok: false,
          message: `${visual.first.courseCode} ${visual.first.section} overlaps ${visual.second.courseCode} ${visual.second.section} in the planner grid. Create a valid, non-conflicting planner schedule before applying.`,
        };
      }
    }
    // Missing AMIS time metadata is not evidence of a conflict. The visible
    // planner grid is the final fallback, so valid plans are not rejected.
    return { ok: true };
  }

  function syncLockState() {
    const locked = Boolean(applyState?.active);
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
      view.applyNotice.hidden = !noticeText;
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
      style.textContent = `:host{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;width:100%;box-sizing:border-box}.bar-left,.bar-right{display:inline-flex;align-items:center;flex-wrap:wrap;gap:8px}.bar-right{margin-left:auto}.refresh-btn{font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:6px;padding:6px 10px;cursor:pointer}.refresh-btn:disabled{opacity:.55;cursor:not-allowed}.apply-btn{font:inherit;font-size:15px;font-weight:750;color:#fff;background:linear-gradient(135deg,#991b1b,#7b1113);border:1px solid #5c0c0e;border-radius:8px;padding:10px 20px;min-height:42px;cursor:pointer;box-shadow:0 3px 8px rgba(92,12,14,.32)}.apply-btn:hover:not(:disabled){background:#991b1b;box-shadow:0 4px 10px rgba(92,12,14,.38)}.apply-btn:active:not(:disabled){background:#5c0c0e}.apply-btn:disabled{opacity:.55;cursor:not-allowed;box-shadow:none}.refresh-btn:focus-visible,.apply-btn:focus-visible,.modal-btn:focus-visible{outline:3px solid #bd8618;outline-offset:2px}.history-btn{font:inherit;font-size:12px;font-weight:650;color:#44403c;background:#fff;border:1px solid #d6d3d1;border-radius:6px;padding:6px 10px;cursor:pointer;white-space:nowrap}.history-btn:hover:not(:disabled){background:#f5f5f4;border-color:#a8a29e}.history-btn:disabled{opacity:.45;cursor:not-allowed}.history-btn:focus-visible{outline:3px solid #bd8618;outline-offset:2px}.apply-notice{font-size:12px;font-weight:600;color:#166534;background:#dcfce7;border:1px solid #86efac;border-radius:6px;padding:4px 10px}.modal-backdrop{position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px}.modal-card{max-width:440px;width:100%;background:#fff;color:#292524;border:1px solid #d6d3d1;border-radius:10px;padding:20px;box-shadow:0 12px 32px rgba(0,0,0,.3)}.modal-title{margin:0 0 8px;font-size:16px;font-weight:700;color:#7b1113}.modal-body{margin:0 0 16px;font-size:13px;line-height:1.5;color:#44403c}.modal-actions{display:flex;justify-content:flex-end;gap:8px}.modal-btn{font:inherit;font-weight:600;border-radius:6px;padding:7px 14px;cursor:pointer}.modal-btn--cancel{background:#fff;color:#292524;border:1px solid #d6d3d1}.modal-btn--confirm{background:#7b1113;color:#fff;border:1px solid #5c0c0e}.lock-overlay{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;background-color:rgba(123,17,19,.28);background-image:linear-gradient(to right,rgba(220,38,38,.5) 1px,transparent 1px),linear-gradient(to bottom,rgba(220,38,38,.5) 1px,transparent 1px);background-size:24px 24px;cursor:wait;user-select:none;pointer-events:all}.lock-message{max-width:520px;padding:20px 28px;border:2px solid #dc2626;border-radius:10px;background:#7b1113;color:#fff;font-size:16px;font-weight:700;line-height:1.5;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,.45)}[hidden]{display:none!important}`;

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
      const lockMessage = document.createElement('div');
      lockMessage.className = 'lock-message';
      lockMessage.textContent = WAIT_MESSAGE;
      lockOverlay.append(lockMessage);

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
        confirmModal,
        warningModal,
        warningBody,
        warningClose,
        cancelButton,
        confirmButton,
        lockOverlay,
        refreshing: false,
        confirmedCourses: null,
      };
      connectViews.add(view);

      undoButton.addEventListener('click', () => { undoPlanner(); });
      redoButton.addEventListener('click', () => { redoPlanner(); });
      syncHistoryButtons();

      button.addEventListener('click', async () => {
        if (applyState?.active) return;
        view.refreshing = true;
        button.disabled = true; status.textContent = 'Refreshing…';
        try {
          const result = await chrome.runtime.sendMessage({ type: 'AMIS_INSTRUCTORS_REFRESH', term: slot.dataset.term });
          status.textContent = result?.ok ? 'Updated on this device.' : result?.error || 'Open AMIS and log in, then try again.';
        } catch { status.textContent = 'Reload this page after updating GradeSim.'; }
        finally {
          view.refreshing = false;
          button.disabled = Boolean(applyState?.active);
        }
      });

      applyButton.addEventListener('click', () => {        if (applyState?.active) return;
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
        if (applyState?.active) return;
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
    if (usable() && cache.classes && posted !== cache.fetchedAt && document.querySelector('[data-amis-connect]')) {
      posted = cache.fetchedAt;
      window.postMessage({ type: 'ROOM_TBA_LIVE_CLASSES', term: Number(cache.term), classes: cache.classes }, location.origin);
    }
    document.documentElement.dataset.gradesimConnected = 'true';
    recordPlannerChange();
  }
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; render(); });
  };
  chrome.storage.local.get(['amisInstructors', 'amisApplySchedule', 'amisApplyNotice']).then(value => {
    cache = value?.amisInstructors;
    applyState = value?.amisApplySchedule || null;
    applyNotice = value?.amisApplyNotice || null;
    schedule();
  });
  chrome.storage.onChanged.addListener(changes => {
    if (changes.amisInstructors) cache = changes.amisInstructors.newValue;
    if (changes.amisApplySchedule) applyState = changes.amisApplySchedule.newValue || null;
    if (changes.amisApplyNotice) applyNotice = changes.amisApplyNotice.newValue || null;
    if (changes.amisInstructors || changes.amisApplySchedule || changes.amisApplyNotice) {
      syncLockState();
      schedule();
    }
  });
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-term', 'data-course', 'data-section', 'data-type'] });
  setInterval(schedule, 30000);
})();
