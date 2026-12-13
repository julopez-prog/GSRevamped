// extension/src/background.js

// Background service worker for Elbi GradeSim
// Privacy: All data is stored locally using chrome.storage.local
// No data is ever sent to external servers

// Clear my data (popup Help). Removes every key this extension stored.
const AMIS_ENROLLMENT_URL = 'https://amis.uplb.edu.ph/student/enrollment';
const APPLY_STATE_KEY = 'amisApplySchedule';
const APPLY_NOTICE_KEY = 'amisApplyNotice';
const APPLY_ALLOWED_ORIGINS = new Set(['https://amis.uplb.edu.ph', 'https://room-tba.uplb.tools']);
const normalizeCourseText = value => String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();

function sanitizeApplyPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.courses)) return null;
  if (payload.courses.length > 30) return null;
  const courses = [];
  for (const raw of payload.courses) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const courseCode = normalizeCourseText(raw.courseCode || raw.course || raw.code);
    if (!/^[A-Z0-9][A-Z0-9 -]{0,31}$/.test(courseCode)) return null;
    const sections = Array.isArray(raw.sections) ? raw.sections : [];
    const lectureSection = normalizeCourseText(raw.lectureSection || raw.section || '');
    const childSection = normalizeCourseText(raw.childSection || '');
    const cleanSections = [...new Set([...sections, lectureSection, childSection]
      .map(normalizeCourseText).filter(value => /^[A-Z0-9-]{1,24}$/.test(value)))];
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

async function openEnrollmentForApply(payload, sender) {
  if (!sender.url || !APPLY_ALLOWED_ORIGINS.has(new URL(sender.url).origin)) {
    return { ok: false, error: 'Schedule application request was not from an approved planner page.' };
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
  if (message?.type === 'AMIS_INSTRUCTORS_REFRESH') {
    if (!sender.url || new URL(sender.url).origin !== 'https://room-tba.uplb.tools') return false;
    chrome.tabs.query({ url: 'https://amis.uplb.edu.ph/*' }).then(async tabs => {
      for (const tab of tabs) {
        try {
          const result = await chrome.tabs.sendMessage(tab.id, { type: 'FETCH_INSTRUCTORS', term: message.term });
          if (result?.ok) return result;
          if (result?.error) return result;
        } catch { /* An AMIS tab may have opened before the extension updated. */ }
      }
      return { ok: false, error: 'Open AMIS and log in, then try again.' };
    }).then(sendResponse, () => sendResponse({ ok: false, error: 'AMIS couldn’t be reached. Try again.' }));
    return true;
  }
  if (!message || message.type !== 'CLEAR_DATA') return false;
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
