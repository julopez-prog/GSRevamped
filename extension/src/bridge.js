// extension/src/bridge.js

// Web app bridge for Firefox, which has no externally_connectable for web
// pages. Runs on https://gradesim.uplb.tools (including the AMIS frame) and
// answers requests the page posts to itself: GRADESIM_PING, GRADESIM_GET_GRADES,
// and GRADESIM_SAVE_PLAN. The reply stays inside this browser tab; nothing is
// sent over the network. Chromium browsers use externally_connectable in
// background.js instead.

(function () {
  'use strict';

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

  function sendReply(request, payload) {
    // Firefox content scripts see the page through an Xray wrapper; cloneInto
    // makes the object readable by the page.
    const out = { type: 'GRADESIM_REPLY', request, payload };
    window.postMessage(typeof cloneInto === 'function' ? cloneInto(out, window) : out, window.location.origin);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const type = event.data && event.data.type;
    if (type === 'GRADESIM_SAVE_PLAN') {
      const clean = sanitizePlanPatch(event.data && event.data.payload);
      if (!clean) {
        sendReply(type, { ok: false });
        return;
      }
      Promise.resolve(clean.selectedTracks ? chrome.storage.local.get('selectedTracks') : null)
        .then(existing => {
          if (clean.selectedTracks && isPlainObject(existing?.selectedTracks)) {
            clean.selectedTracks = { ...existing.selectedTracks, ...clean.selectedTracks };
          }
          return chrome.storage.local.set(clean);
        })
        .then(() => sendReply(type, { ok: true }), () => sendReply(type, { ok: false }));
      return;
    }
    if (type !== 'GRADESIM_PING' && type !== 'GRADESIM_GET_GRADES') return;

    chrome.storage.local.get(['gradesData', 'fetchedAt', 'selectedProgram', 'selectedTracks', 'selectedSpecializations', 'excludedCourses', 'substitutions',
      'removals', 'customCourseStatus', 'plannerPins', 'plannerPetitions', 'plannerOptions', 'lastError']).then(({ lastError, ...data }) => {
      const hasGrades = !!(data.gradesData && data.gradesData.student_grades);
      let payload = { hasGrades, fetchedAt: data.fetchedAt || null, lastError: lastError || null };
      if (type === 'GRADESIM_GET_GRADES') {
        payload = hasGrades ? {
          ...data,
          source: 'elbi-gradesim',
          timestamp: new Date().toISOString(),
          ...(data.selectedProgram ? { selectedProgram: data.selectedProgram } : {}),
          excludedCourses: data.excludedCourses || [],
          substitutions: data.substitutions || {},
        } : null;
      }
      sendReply(type, payload);
    });
  });
})();
