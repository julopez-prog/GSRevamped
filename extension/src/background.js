// extension/src/background.js

// Background service worker for Elbi GradeSim
// Privacy: All data is stored locally using chrome.storage.local
// No data is ever sent to external servers

// Clear my data (popup Help). Removes every key this extension stored.
const AMIS_ENROLLMENT_URL = 'https://amis.uplb.edu.ph/student/enrollment';
const APPLY_STATE_KEY = 'amisApplySchedule';
const APPLY_NOTICE_KEY = 'amisApplyNotice';
const AMIS_AUTH_STATE_KEY = 'amisAuthState';
const LOGIN_REQUIRED_MESSAGE = 'Log in first before using the planner';
const APPLY_ALLOWED_ORIGINS = new Set(['https://amis.uplb.edu.ph', 'https://room-tba.uplb.tools']);
const normalizeCourseText = value => String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();

// ---- AMIS class list ------------------------------------------------------
// The class list is ~13,000 rows and several megabytes. Parsing and mapping it
// on the AMIS page blocked that page for seconds, so the service worker does
// the network request, JSON parse and compact mapping instead. Firefox loads
// amis-data.js from the manifest; Chrome and Opera load it here.
try {
  if (typeof importScripts === 'function' && !globalThis.GradeSimAmis) importScripts('amis-data.js');
} catch { /* The manifest may already have loaded the helper. */ }

const AMIS_API_BASE = 'https://api-amis.uplb.edu.ph/api';
const AMIS_ORIGIN = 'https://amis.uplb.edu.ph';
const ROOM_TBA_ORIGIN = 'https://room-tba.uplb.tools';
const AMIS_CLASS_CACHE_KEY = 'amisInstructors';
const AMIS_CLASS_META_KEY = 'amisClassMeta';
const AMIS_CLASS_STATUS_KEY = 'amisClassRefresh';
// A normal term is ~13,000 rows. Ask for 20,000 in the first request so most
// terms fit in one page; if AMIS rejects that size, retry at the old 10,000.
const AMIS_PAGE_SIZE = 20000;
const AMIS_FALLBACK_PAGE_SIZE = 10000;
const AMIS_PAGE_CONCURRENCY = 4;
const AMIS_REFRESH_REUSE_MS = 3000;
const AMIS_SESSION_MAX_AGE_MS = 30 * 60 * 1000;
const AMIS_REPLACED_ERROR = new Error('Refresh was replaced by a newer request.');
const TAB_PROGRAMS_KEY = 'gradesimTabPrograms';

let amisSession = null;
let amisSessionVersion = 0;
let amisRefresh = null;
let amisLastSuccess = null;

const originOf = value => {
  try { return new URL(value).origin; } catch { return ''; }
};

const validAmisTerm = value => {
  const term = Number(value);
  return Number.isSafeInteger(term) && term >= 1000 && term <= 9999 ? term : null;
};

function cleanAmisCredentials(value) {
  if (!value || typeof value !== 'object') return null;
  const token = typeof value.token === 'string' ? value.token.trim() : '';
  if (!token || token === 'false' || token.length > 4096) return null;
  const sessionId = typeof value.sessionId === 'string' ? value.sessionId.trim().slice(0, 512) : '';
  return { token, sessionId, at: Date.now() };
}

async function setAmisAuthState(loggedIn, reason = 'token') {
  try {
    await chrome.storage.local.set({
      [AMIS_AUTH_STATE_KEY]: { loggedIn: Boolean(loggedIn), checkedAt: Date.now(), reason },
    });
  } catch { /* optional */ }
}

function setAmisSession(next) {
  const previous = amisSession;
  const changed = Boolean(next?.token) !== Boolean(previous?.token) || Boolean(next && previous && next.token !== previous.token);
  if (changed) amisSessionVersion += 1;
  if (!next || (previous && next.token !== previous.token)) {
    try { amisRefresh?.controller.abort(AMIS_REPLACED_ERROR); } catch { /* optional */ }
  }
  amisSession = next;
  void setAmisAuthState(Boolean(next), next ? 'token' : 'logged-out');
}

async function setAmisRefreshStatus(value) {
  try { await chrome.storage.local.set({ [AMIS_CLASS_STATUS_KEY]: value }); } catch { /* status is optional */ }
}

// The planner's programme choice belongs to the AMIS tab while it is open.
// Only when that tab closes does it become the saved default, so a temporary
// switch in one tab does not overwrite the default immediately.
async function rememberTabProgram(tabId, program) {
  // A pagehide message can arrive after tabs.onRemoved. Do not recreate an
  // entry for a tab that is already gone.
  if (typeof chrome.tabs.get === 'function') {
    try { await chrome.tabs.get(tabId); } catch { return; }
  }
  const stored = await chrome.storage.local.get(TAB_PROGRAMS_KEY).catch(() => ({}));
  const current = stored?.[TAB_PROGRAMS_KEY];
  const map = current && typeof current === 'object' && !Array.isArray(current) ? { ...current } : {};
  const key = String(tabId);
  if (program) map[key] = { program, at: Date.now() };
  else delete map[key];
  await chrome.storage.local.set({ [TAB_PROGRAMS_KEY]: map });
}

chrome.tabs.onRemoved?.addListener(tabId => {
  chrome.storage.local.get(TAB_PROGRAMS_KEY).then(stored => {
    const current = stored?.[TAB_PROGRAMS_KEY];
    const entry = current?.[String(tabId)];
    if (!entry?.program) return;
    const map = { ...current };
    delete map[String(tabId)];
    return chrome.storage.local.set({ [TAB_PROGRAMS_KEY]: map, selectedProgram: entry.program });
  }).catch(() => { /* optional */ });
});

async function fetchAmisWithTimeout(url, options, outerSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort(outerSignal?.reason);
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort(outerSignal.reason);
    else outerSignal.addEventListener('abort', abort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error('AMIS took too long to respond. Try again.')), 30000);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener?.('abort', abort);
  }
}

async function fetchAmisClassPage(term, page, credentials, outerSignal, pageSize = AMIS_PAGE_SIZE) {
  const params = new URLSearchParams({
    page: String(page), items: String(pageSize), status: 'Active', by_term_type: 'true',
    term_id: String(term), course_code_like: '--', section_like: '--', class_status: '--',
  });
  const headers = { Accept: 'application/json', Authorization: credentials.token.startsWith('Bearer ') ? credentials.token : `Bearer ${credentials.token}` };
  if (credentials.sessionId) headers['X-Session-Id'] = credentials.sessionId;
  const response = await fetchAmisWithTimeout(`${AMIS_API_BASE}/students/classes?${params}`, { headers, credentials: 'include' }, outerSignal);
  if (response.status === 401 || response.status === 403) {
    amisSession = null;
    amisSessionVersion += 1;
    void setAmisAuthState(false, 'unauthorized');
    throw new Error(LOGIN_REQUIRED_MESSAGE);
  }
  if (!response.ok) {
    const error = new Error('AMIS couldn’t load the classes. Try again.');
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function refreshAmisClasses(term, credentials) {
  if (amisRefresh?.term === term && amisRefresh.token === credentials.token) return amisRefresh.promise;
  if (amisRefresh) {
    try { amisRefresh.controller.abort(AMIS_REPLACED_ERROR); } catch { /* optional */ }
    amisRefresh = null;
  }
  if (amisLastSuccess?.term === term && Date.now() - amisLastSuccess.at < AMIS_REFRESH_REUSE_MS) {
    return Promise.resolve({ ...amisLastSuccess.result, reused: true });
  }
  const controller = new AbortController();
  const version = amisSessionVersion;
  const promise = (async () => {
    const started = Date.now();
    let estimateMs = 5000;
    try {
      const previous = await chrome.storage.local.get(AMIS_CLASS_STATUS_KEY);
      const timing = previous?.[AMIS_CLASS_STATUS_KEY]?.timings;
      const first = Number(timing?.firstPageMs) || 0;
      const map = Number(timing?.mapMs) || 0;
      const save = Number(timing?.saveMs) || 0;
      const total = Number(timing?.totalMs || previous?.[AMIS_CLASS_STATUS_KEY]?.ms) || 0;
      const pageSize = Number(timing?.pageSize) || AMIS_PAGE_SIZE;
      const overlapFactor = pageSize > AMIS_FALLBACK_PAGE_SIZE ? 0.35 : 1;
      if (first) {
        // Page 2 now overlaps page 1, so only its transfer cost remains. In
        // fallback mode the second page is still sequential.
        estimateMs = Math.max(1500, first + Math.round(first * overlapFactor) + map + save);
      } else if (total) {
        estimateMs = total;
      }
    } catch { /* keep the 5 second target */ }
    await setAmisRefreshStatus({ state: 'refreshing', term, at: started, startedAt: started, estimateMs });

    const helper = globalThis.GradeSimAmis;
    if (!helper?.offering || !helper?.instructors) throw new Error('The class list helper did not load.');
    const classes = [];
    const names = Object.create(null);
    let mapMs = 0;
    const mapPage = payload => {
      const data = payload?.classes?.data;
      if (!Array.isArray(data)) throw new Error('AMIS returned an unfamiliar class list.');
      const mapStarted = Date.now();
      // A loop, not push(...spread): a page can hold 20,000 rows and the spread
      // argument limit is smaller on some engines.
      for (const row of data) classes.push(helper.offering(row));
      const found = helper.instructors(data, term);
      for (const [key, values] of Object.entries(found)) {
        const existing = names[key];
        if (!existing) { names[key] = values; continue; }
        for (const value of values) if (!existing.includes(value)) existing.push(value);
      }
      mapMs += Date.now() - mapStarted;
    };

    // Request a typical term in one page. The speculative page 2 starts at the
    // same time as page 1, so a two-page term pays for one network round trip
    // instead of two. If AMIS rejects the larger page size, abort it and retry
    // at the old 10,000-row size.
    let pageSize = AMIS_PAGE_SIZE;
    const secondController = new AbortController();
    let secondAttempt = fetchAmisClassPage(term, 2, credentials, secondController.signal, pageSize)
      .then(payload => ({ payload }), error => ({ error }));
    let first;
    try {
      first = await fetchAmisClassPage(term, 1, credentials, controller.signal, pageSize);
    } catch (error) {
      if (![400, 413, 422, 500].includes(Number(error?.status))) throw error;
      secondController.abort();
      pageSize = AMIS_FALLBACK_PAGE_SIZE;
      first = await fetchAmisClassPage(term, 1, credentials, controller.signal, pageSize);
      secondAttempt = null;
    }
    const firstPageMs = Date.now() - started;
    const envelope = first?.classes;
    if (!envelope || !Array.isArray(envelope.data)) throw new Error('AMIS returned an unfamiliar class list.');
    let lastPage = Number(envelope.last_page);
    if (!Number.isSafeInteger(lastPage) || lastPage < 1 || lastPage > 100) throw new Error('AMIS returned an unfamiliar page count.');
    // If AMIS reports a total and a smaller per-page cap than requested, derive
    // the real page count instead of trusting a possibly clamped last_page.
    const totalRows = Number(envelope.total);
    const perPage = Number(envelope.per_page);
    if (Number.isSafeInteger(totalRows) && totalRows > 0) {
      const effectivePageSize = perPage > 0 ? perPage : pageSize;
      lastPage = Math.max(lastPage, Math.ceil(totalRows / effectivePageSize));
      if (lastPage > 100) throw new Error('AMIS returned an unfamiliar page count.');
    }

    mapPage(first);
    const pageTasks = [];
    if (lastPage >= 2) {
      if (secondAttempt) {
        const second = await secondAttempt;
        if (second.error) throw second.error;
        mapPage(second.payload);
      } else {
        mapPage(await fetchAmisClassPage(term, 2, credentials, controller.signal, pageSize));
      }
    } else {
      secondController.abort();
    }
    if (lastPage > 2) {
      const queue = [];
      for (let page = 3; page <= lastPage; page++) queue.push(page);
      const workers = Math.min(AMIS_PAGE_CONCURRENCY, queue.length);
      for (let worker = 0; worker < workers; worker++) {
        pageTasks.push((async () => {
          while (queue.length) {
            const page = queue.shift();
            mapPage(await fetchAmisClassPage(term, page, credentials, controller.signal, pageSize));
          }
        })());
      }
      await Promise.all(pageTasks);
    }
    if (version !== amisSessionVersion) throw new Error('Your AMIS session changed. Try again.');
    if (!classes.length) throw new Error('AMIS returned no classes for this term.');

    const cache = { term: String(term), fetchedAt: Date.now(), names, classes };
    const beforeSave = Date.now();
    await chrome.storage.local.set({
      [AMIS_CLASS_CACHE_KEY]: cache,
      [AMIS_CLASS_META_KEY]: {
        term: String(term), fetchedAt: cache.fetchedAt, count: classes.length, pages: lastPage,
        ms: beforeSave - started,
        timings: { firstPageMs, mapMs, pageSize, totalMs: beforeSave - started },
      },
    });
    const totalMs = Date.now() - started;
    const timings = {
      firstPageMs,
      mapMs,
      pageSize,
      saveMs: totalMs - (beforeSave - started),
      totalMs,
    };
    const result = {
      ok: true, term, count: classes.length, pages: lastPage, ms: totalMs, timings, source: 'background',
    };
    amisLastSuccess = { term, at: Date.now(), result };
    const overlapFactor = pageSize > AMIS_FALLBACK_PAGE_SIZE ? 0.35 : 1;
    const nextEstimateMs = Math.max(
      1500,
      firstPageMs + Math.round(firstPageMs * overlapFactor) + mapMs + timings.saveMs,
    );
    await setAmisRefreshStatus({
      state: 'done', term, at: Date.now(), count: classes.length, pages: lastPage, ms: totalMs,
      timings, estimateMs: nextEstimateMs,
    });
    try {
      console.info('[GradeSim] AMIS classes refreshed', {
        term, count: classes.length, pages: lastPage, pageSize, ms: totalMs, timings,
      });
    } catch { /* optional */ }
    return result;
  })().catch(async error => {
    const raw = error?.message || 'AMIS couldn’t be reached. Try again.';
    const replaced = error === AMIS_REPLACED_ERROR || error?.message === AMIS_REPLACED_ERROR.message;
    const message = replaced
      ? AMIS_REPLACED_ERROR.message
      : /QUOTA_BYTES|quota/i.test(raw)
        ? 'The AMIS class list is too large for local storage.'
        : raw;
    if (!replaced) {
      await setAmisRefreshStatus({ state: 'error', term, at: Date.now(), error: message });
    }
    try { console.info('[GradeSim] AMIS class refresh failed', { term, error: message }); } catch { /* optional */ }
    return { ok: false, term, error: message };
  }).finally(() => {
    if (amisRefresh?.promise === promise) amisRefresh = null;
  });
  amisRefresh = { term, controller, promise, token: credentials.token };
  return promise;
}

async function findAmisCredentials(term) {
  if (amisSession && Date.now() - amisSession.at < AMIS_SESSION_MAX_AGE_MS) return { credentials: amisSession };
  const tabs = await chrome.tabs.query({ url: 'https://amis.uplb.edu.ph/*' }).catch(() => []);
  const list = tabs || [];
  if (list.length) {
    // First AMIS tab with a token wins. Waiting for every tab let one frozen or
    // background-throttled tab delay the whole planner refresh.
    const credentials = await new Promise(resolve => {
      let settled = false;
      let remaining = list.length;
      let timer = null;
      const finish = value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      timer = setTimeout(() => finish(null), 1500);
      const done = () => {
        remaining -= 1;
        if (remaining === 0) finish(null);
      };
      for (const tab of list) {
        Promise.resolve()
          .then(() => chrome.tabs.sendMessage(tab.id, { type: 'AMIS_CLASS_CREDENTIALS', term }))
          .then(reply => {
            if (!reply?.ok) return;
            const found = cleanAmisCredentials(reply);
            if (found) finish(found);
          })
          .catch(() => {})
          .finally(done);
      }
    });
    if (credentials) {
      setAmisSession(credentials);
      return { credentials };
    }
  }
  // An AMIS tab opened before this update only understands FETCH_INSTRUCTORS.
  // Let it run the legacy fetch so a reload is not required. The active tab is
  // tried first and each message is bounded.
  const ordered = [...list].sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)));
  for (const tab of ordered) {
    let timer = null;
    try {
      const result = await Promise.race([
        chrome.tabs.sendMessage(tab.id, { type: 'FETCH_INSTRUCTORS', term }),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), 2000); }),
      ]);
      if (result && typeof result === 'object') return { legacy: result };
    } catch { /* keep trying the other AMIS tabs */ }
    finally { clearTimeout(timer); }
  }
  return null;
}

function sanitizeApplyPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.courses)) return null;
  if (payload.courses.length > 30) return null;
  const courses = [];
  for (const raw of payload.courses) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const courseCode = normalizeCourseText(raw.courseCode || raw.course || raw.code);
    // UPLB course codes include periods (ENSC 10.1, BA 114.2) and hyphens.
    if (!/^[A-Z0-9][A-Z0-9 .-]{0,31}$/.test(courseCode)) return null;
    const sections = Array.isArray(raw.sections) ? raw.sections : [];
    const lectureSection = normalizeCourseText(raw.lectureSection || raw.section || '');
    const childSection = normalizeCourseText(raw.childSection || '');
    const cleanSections = [...new Set([...sections, lectureSection, childSection]
      .map(normalizeCourseText).filter(value => /^[A-Z0-9.-]{1,24}$/.test(value)))];
    if (!cleanSections.length) return null;
    courses.push({ courseCode, lectureSection: lectureSection || cleanSections[0],
      childSection: childSection || cleanSections[1] || null, sections: cleanSections });
  }
  if (!courses.length) return null;
  return {
    courses,
    pendingCourses: courses.map(course => ({ ...course, sections: [...course.sections] })),
    addIndex: 0,
    removalsComplete: false,
    term: Number.isSafeInteger(Number(payload.term)) ? Number(payload.term) : null,
    active: true,
    status: 'waiting-for-enrollment',
    startedAt: Number(payload.startedAt) || Date.now(),
    completedRemovals: 0,
    completedAdditions: 0,
    completedEnlistments: 0,
  };
}

async function amisApplyAuthCheck(sender, senderOrigin) {
  if (senderOrigin === AMIS_ORIGIN && sender.tab?.id != null) {
    try {
      const reply = await chrome.tabs.sendMessage(sender.tab.id, { type: 'AMIS_CLASS_CREDENTIALS' });
      const found = cleanAmisCredentials(reply);
      if (reply?.ok && found) {
        setAmisSession(found);
        return { ok: true };
      }
      if (reply && reply.ok === false) return { ok: false, error: LOGIN_REQUIRED_MESSAGE, loggedOut: true };
    } catch { /* fall through to the stored state below */ }
    return { ok: false, error: LOGIN_REQUIRED_MESSAGE, loggedOut: true };
  }
  try {
    const stored = await chrome.storage.local.get(AMIS_AUTH_STATE_KEY);
    if (stored?.[AMIS_AUTH_STATE_KEY]?.loggedIn === false) {
      return { ok: false, error: LOGIN_REQUIRED_MESSAGE, loggedOut: true };
    }
  } catch { /* optional */ }
  return { ok: true };
}

async function openEnrollmentForApply(payload, sender) {
  if (!sender.url || !APPLY_ALLOWED_ORIGINS.has(new URL(sender.url).origin)) {
    return { ok: false, error: 'Schedule application request was not from an approved planner page.' };
  }
  const senderOrigin = new URL(sender.url).origin;
  const auth = await amisApplyAuthCheck(sender, senderOrigin);
  if (!auth.ok) {
    if (auth.loggedOut) {
      setAmisSession(null);
      void setAmisAuthState(false, 'apply-logged-out');
    }
    return { ok: false, error: auth.error || LOGIN_REQUIRED_MESSAGE, loggedOut: Boolean(auth.loggedOut) };
  }
  const state = sanitizeApplyPayload(payload);
  if (!state) return { ok: false, error: 'The planner schedule is empty or has invalid course selections.' };
  await chrome.storage.local.set({ [APPLY_STATE_KEY]: state, [APPLY_NOTICE_KEY]: null });

  const tabs = await chrome.tabs.query({ url: 'https://amis.uplb.edu.ph/*' });
  const currentTab = tabs.find(tab => tab.id === sender.tab?.id);
  const existingEnrollment = tabs.find(tab => {
    try { return new URL(tab.url).pathname.replace(/\/+$/, '') === '/student/enrollment'; }
    catch { return false; }
  });
  const target = currentTab || existingEnrollment;
  if (target?.id != null) {
    await chrome.tabs.update(target.id, { url: AMIS_ENROLLMENT_URL, active: true });
    chrome.tabs.sendMessage(target.id, { type: 'RESUME_AMIS_APPLY' }).catch(() => {});
    return { ok: true, tabId: target.id };
  }
  const tab = await chrome.tabs.create({ url: AMIS_ENROLLMENT_URL, active: true });
  return { ok: true, tabId: tab.id };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'AMIS_APPLY_SCHEDULE') {
    openEnrollmentForApply(message.payload, sender)
      .then(sendResponse, error => sendResponse({ ok: false, error: error?.message || 'Could not open AMIS enrollment.' }));
    return true;
  }
  if (message?.type === 'AMIS_CLASS_CREDENTIALS') {
    if (originOf(sender.url || sender.tab?.url) !== AMIS_ORIGIN) return false;
    setAmisSession(cleanAmisCredentials(message));
    sendResponse({ ok: true });
    return false;
  }
  if (message?.type === 'GRADESIM_REMEMBER_PROGRAM') {
    const tabId = sender.tab?.id;
    const fromAmisTab = originOf(sender.tab?.url || '') === AMIS_ORIGIN;
    // Firefox can hide the top tab URL; the content script knows it is the
    // embedded planner frame and the sender URL is Room TBA.
    const fromEmbedded = message.embedded === true && originOf(sender.url || '') === ROOM_TBA_ORIGIN;
    if (tabId == null || (!fromAmisTab && !fromEmbedded)) {
      sendResponse({ ok: false });
      return false;
    }
    const raw = typeof message.program === 'string' ? message.program.trim().toUpperCase() : '';
    const program = /^[A-Z0-9-]{2,20}$/.test(raw) ? raw : '';
    rememberTabProgram(tabId, program).then(
      () => sendResponse({ ok: true }),
      () => sendResponse({ ok: false }),
    );
    return true;
  }
  if (message?.type === 'AMIS_INSTRUCTORS_REFRESH') {
    const senderOrigin = originOf(sender.url || sender.tab?.url);
    const fromAmis = senderOrigin === AMIS_ORIGIN;
    const fromPlanner = senderOrigin === ROOM_TBA_ORIGIN;
    if (!fromAmis && !fromPlanner) return false;
    const term = validAmisTerm(message.term);
    if (!term) {
      sendResponse({ ok: false, error: 'Choose a valid term.' });
      return false;
    }
    // An AMIS tab can send its token directly. The planner cannot read the
    // token, so it either reuses the last AMIS session or asks an AMIS tab.
    const direct = fromAmis ? cleanAmisCredentials(message) : null;
    if (direct) setAmisSession(direct);
    const wait = message.wait !== false;
    (async () => {
      const found = direct ? { credentials: direct } : await findAmisCredentials(term);
      if (!found) return { ok: false, error: 'Open AMIS and log in, then try again.' };
      if (found.legacy) return found.legacy;
      if (!wait && amisRefresh?.term !== term
        && amisLastSuccess?.term === term && Date.now() - amisLastSuccess.at < AMIS_REFRESH_REUSE_MS) {
        return { ...amisLastSuccess.result, reused: true };
      }
      const run = refreshAmisClasses(term, found.credentials);
      if (wait) return run;
      // The planner already has a cache, so it should not wait for the network.
      // The result and the class list arrive through storage.
      run.catch(() => {});
      return { ok: true, term, pending: true, source: 'background' };
    })().then(sendResponse, error => sendResponse({ ok: false, error: error?.message || 'AMIS couldn’t be reached. Try again.' }));
    return true;
  }
  if (!message || message.type !== 'CLEAR_DATA') return false;
  setAmisSession(null);
  amisLastSuccess = null;
  chrome.storage.local.clear().then(() => sendResponse({ ok: true }));
  return true;
});

// Toolbar badge with the number of new grades, cleared when the popup opens,
// or an arrow while an update waits.
const showBadge = () => chrome.storage.local.get(['newGrades', 'updateReady'])
  .then(d => chrome.action.setBadgeText({ text: d.newGrades ? String(d.newGrades) : d.updateReady ? '↑' : '' }));
chrome.action.setBadgeBackgroundColor({ color: '#7b1113' });
showBadge();
chrome.storage.onChanged.addListener(changes => {
  if (changes.newGrades || changes.updateReady) showBadge();
});

// A downloaded update waits for the Update button in the popup.
chrome.runtime.onUpdateAvailable.addListener(details => chrome.storage.local.set({ updateReady: details.version }));
chrome.runtime.onInstalled.addListener(() => chrome.storage.local.remove('updateReady'));

// Web app bridge (Chrome, Edge, Opera, Brave). The manifest lists
// https://gradesim.uplb.tools under externally_connectable, so only that site
// can send these. GRADESIM_PING says whether grades exist, when AMIS was last
// read and why the last read failed; GRADESIM_GET_GRADES returns them with the student's choices in the same
// shape as Export JSON; GRADESIM_SAVE_PLAN writes planner choices back to local
// storage. The data goes straight to the page in the browser; nothing is sent
// over the network.
const WEB_APP_ORIGIN = 'https://gradesim.uplb.tools';
const WEB_APP_KEYS = ['gradesData', 'fetchedAt', 'selectedProgram', 'selectedTracks', 'selectedSpecializations', 'excludedCourses', 'substitutions',
  'removals', 'customCourseStatus', 'plannerPins', 'plannerPetitions', 'plannerOptions'];
const PLAN_OBJECT_KEYS = ['selectedTracks', 'selectedSpecializations', 'customCourseStatus', 'plannerPins', 'plannerPetitions', 'plannerOptions'];
const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
function sanitizePlanPatch(payload) {
  if (!isPlainObject(payload)) return null;
  const clean = {};
  if (typeof payload.selectedProgram === 'string' && /^[A-Z0-9-]{2,20}$/.test(payload.selectedProgram)) {
    clean.selectedProgram = payload.selectedProgram;
  }
  for (const key of PLAN_OBJECT_KEYS) {
    if (isPlainObject(payload[key])) clean[key] = payload[key];
  }
  return Object.keys(clean).length ? clean : null;
}

if (chrome.runtime.onMessageExternal) {
  chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
    if (sender.origin !== WEB_APP_ORIGIN || !message) return false;
    if (message.type === 'GRADESIM_SAVE_PLAN') {
      const clean = sanitizePlanPatch(message.payload);
      if (!clean) {
        sendResponse({ ok: false });
        return false;
      }
      Promise.resolve(clean.selectedTracks ? chrome.storage.local.get('selectedTracks') : null)
        .then(existing => {
          if (clean.selectedTracks && isPlainObject(existing?.selectedTracks)) {
            clean.selectedTracks = { ...existing.selectedTracks, ...clean.selectedTracks };
          }
          return chrome.storage.local.set(clean);
        })
        .then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
      return true;
    }
    if (message.type !== 'GRADESIM_PING' && message.type !== 'GRADESIM_GET_GRADES') return false;
    chrome.storage.local.get([...WEB_APP_KEYS, 'lastError']).then(({ lastError, ...data }) => {
      const hasGrades = !!(data.gradesData && data.gradesData.student_grades);
      if (message.type === 'GRADESIM_PING') {
        sendResponse({ hasGrades, fetchedAt: data.fetchedAt || null, lastError: lastError || null });
        return;
      }
      sendResponse(hasGrades ? {
        ...data,
        source: 'elbi-gradesim',
        timestamp: new Date().toISOString(),
        ...(data.selectedProgram ? { selectedProgram: data.selectedProgram } : {}),
        excludedCourses: data.excludedCourses || [],
        substitutions: data.substitutions || {},
      } : null);
    });
    return true; // answer asynchronously
  });
}
