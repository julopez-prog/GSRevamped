const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const source = name => fs.readFileSync(`${__dirname}/src/${name}.js`, 'utf8');

async function page(pages, tokenChange = false) {
  const store = {};
  let listener;
  let token = 'Bearer synthetic-token';
  const element = () => ({ append() {}, attachShadow: element, setAttribute() {}, addEventListener() {} });
  const context = {
    URL, URLSearchParams, AbortSignal, setTimeout, setInterval() {},
    localStorage: { getItem: key => key === 'auth._token.local' ? token : null },
    document: { createElement: element, documentElement: element() },
    chrome: {
      storage: { local: {
        get: async () => store,
        set: async value => Object.assign(store, value),
        remove: async key => { delete store[key]; },
      } },
      runtime: { onMessage: { addListener: fn => { listener = fn; } } },
    },
    fetch: async (url, options) => {
      assert.strictEqual(options.headers.Authorization, 'Bearer synthetic-token');
      const index = Number(new URL(url).searchParams.get('page')) - 1;
      if (!pages[index]) return { ok: false, status: 500 };
      if (tokenChange) token = 'Bearer other-account';
      return { ok: true, status: 200, json: async () => ({ classes: { data: pages[index], last_page: pages.length } }) };
    },
  };
  vm.createContext(context);
  vm.runInContext(source('amis-data'), context);
  vm.runInContext(source('amis-planner'), context);
  return { store, data: context.GradeSimAmis, refresh: term => new Promise(resolve => listener({ type: 'FETCH_INSTRUCTORS', term }, {}, resolve)) };
}

(async () => {
  const faculty = name => ({ faculty: { user: { formatted_name: name, id: 'private-user-id' } } });
  const parent = { section: 'A', type: 'LEC', faculties: [faculty('SYNTHETIC LECTURER')] };
  const row = { course_code: 'CMSC 12', section: 'A-1L', type: 'LAB', faculties: [faculty('SYNTHETIC TEACHER'), faculty('SYNTHETIC TEACHER')], parent };
  let p = await page([[row], [{ ...row, faculties: [faculty('SYNTHETIC SECOND TEACHER')] }]]);
  assert.strictEqual((await p.refresh(1262)).ok, true);
  const names = JSON.parse(JSON.stringify(p.store.amisInstructors.names));
  assert.deepStrictEqual(names[p.data.key(1262, ' cmsc  12 ', 'a-1l', 'lab')], ['SYNTHETIC TEACHER', 'SYNTHETIC SECOND TEACHER']);
  assert.deepStrictEqual(names[p.data.key(1262, 'CMSC 12', 'A', 'LEC')], ['SYNTHETIC LECTURER']);
  assert(!JSON.stringify(p.store).includes('private-user-id'));
  assert.strictEqual(names[p.data.key(1261, 'CMSC 12', 'A', 'LEC')], undefined);
  assert.strictEqual(Object.keys(p.data.instructors([{ ...row, parent: null, hide_faculty: true }], 1262)).length, 0);

  assert.strictEqual(Object.keys(p.data.instructors([{ ...row, term_id: 1261, parent: { ...parent, term_id: 1261 } }], 1262)).length, 0);

  const sent = JSON.stringify(p.data.offering({ ...row, id: 7, term_id: 1262, course: { course_code: 'CMSC 12', title: 'Programming' },
    class_dates: [{ date: 'M', start_time: '7:00AM', end_time: '10:00AM', faculty: faculty('SYNTHETIC TEACHER') }] }));
  assert(sent.includes('7:00AM') && sent.includes('"A-1L"') && sent.includes('"LEC"'));
  assert(!/SYNTHETIC|private-user-id|faculties/.test(sent), 'offerings carry no faculty data');

  const scheduleRows = [
    { course: { course_code: 'CMSC 12' }, section: 'A', term_id: 1262,
      class_dates: [{ date: 'M', start_time: '09:00 AM', end_time: '10:00 AM' }] },
    { course: { course_code: 'CMSC 12' }, section: 'A-1L', term_id: 1262,
      class_dates: [{ date: 'TTh', start_time: '01:00PM', end_time: '03:00PM' }],
      parent: { section: 'A', term_id: 1262, class_dates: [{ date: 'M', start_time: '09:00 AM', end_time: '10:00 AM' }] } },
    { course: { course_code: 'CMSC 23' }, section: 'B', term_id: 1262,
      class_dates: [{ date: 'Monday', start_time: '09:30 AM', end_time: '10:30 AM' }] },
  ];
  const conflictCheck = p.data.scheduleConflicts([
    { courseCode: 'CMSC 12', sections: ['A', 'A-1L'] },
    { courseCode: 'CMSC 23', sections: ['B'] },
  ], scheduleRows, 1262);
  assert.strictEqual(conflictCheck.missing.length, 0);
  assert.strictEqual(conflictCheck.conflicts.length, 1);
  assert.deepStrictEqual([...conflictCheck.conflicts[0].days], ['M']);
  assert.deepStrictEqual([...p.data.scheduleConflicts([
    { courseCode: 'CMSC 12', sections: ['A', 'A-1L'] },
  ], scheduleRows, 1262).conflicts], []);
  assert.strictEqual(p.data.scheduleConflicts([
    { courseCode: 'CMSC 40', sections: ['C'] },
  ], scheduleRows, 1262).missing.length, 1, 'unknown section timings fail validation');
  assert.deepStrictEqual([...p.data.meetingsFromText('HEL2 M 09:00 AM - 12:00 PM')].map(meeting =>
    `${meeting.date}:${meeting.start_time}-${meeting.end_time}`), ['M:09:00 AM-12:00 PM']);
  const parsedTextMeeting = p.data.scheduleConflicts([
    { courseCode: 'NSTP 1', sections: ['HEL2'] },
    { courseCode: 'PI 10', sections: ['E1'] },
  ], [
    { course: { course_code: 'NSTP 1' }, section: 'HEL2', term_id: 1262,
      class_dates: p.data.meetingsFromText('HEL2 M 09:00 AM - 12:00 PM') },
    { course: { course_code: 'PI 10' }, section: 'E1', term_id: 1262,
      class_dates: p.data.meetingsFromText('E1 T 09:00 AM - 12:00 PM') },
  ], 1262);
  assert.strictEqual(parsedTextMeeting.conflicts.length, 0, 'non-overlapping text-derived times are accepted');

  p = await page([[row], null]);
  assert.strictEqual((await p.refresh(1262)).ok, false);
  assert.strictEqual(p.store.amisInstructors, undefined);
  p = await page([[row]], true);
  assert.strictEqual((await p.refresh(1262)).ok, false);
  assert.strictEqual(p.store.amisInstructors, undefined);
  assert.strictEqual((await p.refresh('1262&other=1')).ok, false);

  let animation, mutation, changed, writes = 0;
  const slot = { dataset: { term: '1262', course: 'CMSC 12', section: 'A', type: 'LEC' }, replaceChildren() {} };
  const element = () => ({
    append() {}, setAttribute() {}, attachShadow: element,
    get textContent() { return this.text || ''; },
    set textContent(value) { this.text = value; writes++; },
  });
  const room = vm.createContext({
    document: { createElement: element, documentElement: { dataset: {} },
      querySelectorAll: selector => selector === '[data-amis-instructor]' ? [slot] : [] },
    requestAnimationFrame: callback => { animation = callback; }, setInterval() {},
    MutationObserver: class { constructor(callback) { mutation = callback; } observe() {} },
    chrome: { storage: { local: { get: async () => ({}) }, onChanged: { addListener: callback => { changed = callback; } } } },
  });
  vm.runInContext(source('amis-data'), room);
  vm.runInContext(source('room-tba'), room);
  await Promise.resolve();
  animation();
  const firstRenderWrites = writes;
  mutation(); animation();
  assert.strictEqual(writes, firstRenderWrites, 'unchanged instructor text must not trigger another DOM mutation');
  changed({ amisInstructors: { newValue: { fetchedAt: Date.now(), names } } }); animation();
  assert.strictEqual(writes, firstRenderWrites + 1);

  const posts = [];
  let roomChanged, roomAnimation;
  const standalone = vm.createContext({
    document: { createElement: element, documentElement: { dataset: {} }, querySelectorAll: () => [], querySelector: () => ({}) },
    window: { postMessage: (message, origin) => posts.push([message, origin]) }, location: { origin: 'https://room-tba.uplb.tools' },
    requestAnimationFrame: callback => { roomAnimation = callback; }, setInterval() {},
    MutationObserver: class { observe() {} },
    chrome: { storage: { local: { get: async () => ({}) }, onChanged: { addListener: callback => { roomChanged = callback; } } } },
  });
  vm.runInContext(source('amis-data'), standalone);
  vm.runInContext(source('room-tba'), standalone);
  await Promise.resolve();
  roomChanged({ amisInstructors: { newValue: { term: '1262', fetchedAt: Date.now(), names: {}, classes: [{ section: 'A' }] } } });
  roomAnimation(); roomAnimation();
  assert.strictEqual(posts.length, 1, 'live classes go to the standalone planner once per fetch');
  assert.strictEqual(posts[0][0].type, 'ROOM_TBA_LIVE_CLASSES');
  assert.strictEqual(posts[0][0].term, 1262);
  assert.strictEqual(posts[0][1], 'https://room-tba.uplb.tools');

  // Undo/redo: a planner change pushes the previous snapshot to the undo stack,
  // Ctrl+Z restores it, Ctrl+Y reapplies it, and typing targets are ignored.
  const planJson = sections => JSON.stringify({
    plans: [{ id: 'p1', termId: '1262', sections }],
    activePlanIdByTerm: { 1262: 'p1' },
  });
  const planA = planJson([{ courseCode: 'CMSC 12', section: 'A', type: 'LEC' }]);
  const planB = planJson([
    { courseCode: 'CMSC 12', section: 'A', type: 'LEC' },
    { courseCode: 'MATH 27', section: 'B', type: 'LEC' },
  ]);
  const store = new Map([['room-tba-planner', planA]]);
  let historyAnimation, historyKeydown, reloads = 0;
  const planCard = (courseCode, section, type) => ({
    querySelector: selector => (selector === '.planner-offering__course' ? { textContent: courseCode } : null),
    querySelectorAll: () => [{
      querySelector: selector => (selector === '.planner-offering__part-type' ? { textContent: type }
        : selector === '.planner-offering__part-section' ? { textContent: section } : null),
    }],
  });
  const cardsFor = raw => {
    try {
      const parsed = JSON.parse(raw);
      return (parsed?.plans?.[0]?.sections || []).map(item => planCard(item.courseCode, item.section, item.type || 'LEC'));
    } catch { return []; }
  };
  const historyContext = vm.createContext({
    document: {
      createElement: element,
      documentElement: { dataset: {} },
      querySelector: selector => (selector === '[data-amis-connect]' ? { dataset: { term: '1262' } } : null),
      querySelectorAll: selector => (selector === '.planner-offering' ? cardsFor(store.get('room-tba-planner')) : []),
      addEventListener: (type, callback) => { if (type === 'keydown') historyKeydown = callback; },
    },
    localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
    dispatchEvent: () => true,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    StorageEvent: class { constructor(type, init) { this.type = type; this.key = init?.key; } },
    location: { origin: 'https://room-tba.uplb.tools', reload: () => { reloads++; } },
    requestAnimationFrame: callback => { historyAnimation = callback; },
    setTimeout: (callback) => { callback(); return 0; },
    setInterval() {},
    MutationObserver: class { observe() {} },
    chrome: { storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } } },
  });
  vm.runInContext(source('amis-data'), historyContext);
  vm.runInContext(source('room-tba'), historyContext);
  await Promise.resolve();
  historyAnimation();
  store.set('room-tba-planner', planB);
  historyAnimation();
  const press = (key, extra = {}) => historyKeydown({ key, ctrlKey: true, preventDefault() {}, stopPropagation() {}, ...extra });
  press('z', { target: { tagName: 'DIV' } });
  assert.strictEqual(store.get('room-tba-planner'), planA, 'Ctrl+Z restores the previous planner snapshot');
  press('y', { target: { tagName: 'DIV' } });
  assert.strictEqual(store.get('room-tba-planner'), planB, 'Ctrl+Y reapplies the undone planner snapshot');
  press('z', { target: { tagName: 'INPUT' } });
  assert.strictEqual(store.get('room-tba-planner'), planB, 'Ctrl+Z is ignored while typing in a field');
  assert.strictEqual(reloads, 0, 'a repainted planner is not reloaded after undo/redo');

  const roomSource = source('room-tba');
  assert(roomSource.includes("'Undo (Ctrl + Z)'"), 'the toolbar shows an Undo (Ctrl + Z) button');
  assert(roomSource.includes("'Redo (Ctrl + Y)'"), 'the toolbar shows a Redo (Ctrl + Y) button');
  assert(/history\.undo\.push/.test(roomSource) && /history\.redo\.length = 0/.test(roomSource), 'a planner change pushes undo history and clears redo');
  assert(/from\.pop\(\)/.test(roomSource) && /to\.push\(current\)/.test(roomSource), 'undo and redo swap snapshots between the two stacks');
  assert(/function isTypingTarget\(/.test(roomSource), 'shortcuts are ignored while typing in a field');
  assert(/function recordPlannerChange\(/.test(roomSource), 'planner changes are recorded as history');

  let backupBlob;
  const buttons = {};
  const backupContext = vm.createContext({
    Blob, URL: { createObjectURL: blob => { backupBlob = blob; return 'blob:test'; }, revokeObjectURL() {} },
    document: { addEventListener() {}, getElementById: id => buttons[id] ||= { addEventListener(event, callback) { this[event] = callback; } } },
    chrome: { storage: { local: { get: async () => ({ gradesData: { student_grades: {} }, amisInstructors: { names } }) } } },
    h: () => ({ click() {} }),
  });
  for (const file of ['curriculum', 'requirements', 'popup']) vm.runInContext(source(file), backupContext);
  backupContext.wireBackup();
  await buttons.exportBtn.click();
  const backup = JSON.parse(await backupBlob.text());
  assert.deepStrictEqual(backup.gradesData, { student_grades: {} });
  assert.strictEqual(backup.amisInstructors, undefined);

  // Static check: Firefox review rejects innerHTML/outerHTML/insertAdjacentHTML.
  for (const name of ['amis-planner', 'background', 'bridge']) {
    assert(!/\b(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(source(name)), `${name}.js must not use innerHTML/outerHTML/insertAdjacentHTML`);
  }
  const applyAutomation = source('amis-planner');
  assert(/function pressKey\(/.test(applyAutomation), 'Remove controls use the keyboard event fallback');
  assert(/enableBookmarkedRemove/.test(applyAutomation), 'disabled Remove controls are handled for bookmarked rows');
  assert(/const maxRemovals = 100/.test(applyAutomation), 'removal processing has a finite retry bound');
  assert(/const ADD_PHASE_ENABLED = true/.test(applyAutomation), 'the verified indexed Add phase is enabled after removal');
  assert(/while \(addStack\.length\)/.test(applyAutomation), 'course addition drains a LIFO addStack');
  assert(/const topCourse = addStack\[addStack\.length - 1\]/.test(applyAutomation), 'the top of addStack is processed first');
  assert(/await popTop\(\)/.test(applyAutomation), 'a course is popped only after it is Bookmarked');
  assert(/function retryTopAdd\(/.test(applyAutomation), 'an unconfirmed Add is retried through the ladder');
  assert(/function activateAddControl\(/.test(applyAutomation), 'Add controls are activated through a fallback ladder');
  assert(/function fireAddRequest\(/.test(applyAutomation), 'Add is clicked without blocking on the response');
  assert(/function addCandidates\(/.test(applyAutomation) === false, 'the broad-search candidate scan is gone');
  assert(/function burstRemoveCourses\(/.test(applyAutomation), 'existing courses are removed in one burst');
  assert(/function removalWorkload\(/.test(applyAutomation), 'removal polling uses a cheap counter');
  assert(/function waitForEnlistmentClear\(/.test(applyAutomation), 'removal waits for the table to clear');
  assert(/if \(removalWorkload\(\) > 0\) return false/.test(applyAutomation), 'emptiness still rejects a live Remove');
  assert(/AMIS Active Enlistment is not blank yet/.test(applyAutomation), 'addition still refuses to start on a non-blank enlistment');
  for (const rung of ['prototype-click', 'pointer-sequence', 'enter-key', 'space-key', 'form-submit']) {
    assert(applyAutomation.includes(`['${rung}'`), `the Add ladder keeps the ${rung} fallback`);
  }
  assert(/function fillSearchFields\(/.test(applyAutomation), 'Course Code and Section fields are filled and verified');
  assert(/function runFilterSearch\(/.test(applyAutomation), 'Apply Filter is triggered with a results wait');
  assert(/function observedAddControls\(/.test(applyAutomation), 'green Add controls are discovered by selector');
  assert(/function labelledAddControls\(/.test(applyAutomation), 'Add controls are discovered by label');
  assert(/function textAddControls\(/.test(applyAutomation), 'Add controls are discovered by exact text via XPath');
  assert(!/const ADD_LABEL_BLOCK = .*ENLIST/.test(applyAutomation), 'Add labels are not rejected for mentioning Enlist');
  assert(/function enlistmentHasBookmarkedCourse\(/.test(applyAutomation), 'Bookmarked verification reads Active Enlistment rows');
  assert(/targets\.every\(section => rows\.some/.test(applyAutomation), 'Bookmarked verification unions lecture and lab rows');
  assert(/button\.bg-red-500/.test(applyAutomation), 'the inspected AMIS Remove button selector is used');
  assert(!/while\s*\(\s*true\s*\)/.test(applyAutomation), 'AMIS automation must not use an unbounded busy loop');
  assert(!/enlist(?:Button)?\.click\(/i.test(applyAutomation), 'planned courses must never be added using Enlist');

  // Unified dialog tabs, memory, lazy mounting, and bidirectional handoff.
  async function mountDialog(initialStore = {}) {
    const store = JSON.parse(JSON.stringify(initialStore));
    const windowListeners = new Map();
    function makeEl(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        children: [],
        attrs: {},
        listeners: {},
        hidden: false,
        open: false,
        textContent: '',
        className: '',
        href: '',
        src: '',
        tabIndex: 0,
        posted: [],
        append(...nodes) { this.children.push(...nodes); },
        attachShadow() { return makeEl('shadow-root'); },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k]; },
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        showModal() { this.open = true; },
        close() { this.open = false; (this.listeners.close || []).forEach(fn => fn()); },
        focus() {},
        async click() { for (const fn of this.listeners.click || []) await fn(); },
      };
      if (tag === 'iframe') {
        el.contentWindow = { postMessage(data, origin) { el.posted.push({ data, origin }); } };
      }
      return el;
    }
    const created = [];
    const docEl = makeEl('html');
    const context = {
      URL, URLSearchParams, AbortSignal, TextEncoder, btoa, setTimeout, setInterval() {},
      localStorage: { getItem: key => key === 'auth._token.local' ? 'Bearer synthetic-token' : null },
      window: {
        addEventListener(type, fn) { (windowListeners.get(type) || windowListeners.set(type, []).get(type)).push(fn); },
        dispatchMessage(event) { (windowListeners.get('message') || []).forEach(fn => fn(event)); },
      },
      document: {
        documentElement: docEl,
        createElement(tag) { const el = makeEl(tag); created.push(el); return el; },
      },
      chrome: {
        storage: { local: {
          get: async keys => {
            if (Array.isArray(keys)) return Object.fromEntries(keys.map(k => [k, store[k]]));
            return { ...store };
          },
          set: async value => Object.assign(store, value),
          remove: async key => { delete store[key]; },
        } },
        runtime: { onMessage: { addListener() {} } },
      },
      fetch: async url => {
        if (String(url).includes('student_enlistment')) {
          return { ok: true, status: 200, json: async () => ({ nextSchedule: { term_id: 1262 } }) };
        }
        return { ok: true, status: 200, json: async () => ({ classes: { data: [], last_page: 1 } }) };
      },
    };
    vm.createContext(context);
    vm.runInContext(source('amis-data'), context);
    vm.runInContext(source('amis-planner'), context);
    const launcher = created.find(el => el.tagName === 'BUTTON' && el.textContent === 'Open planner');
    assert(launcher, 'launcher button must say Open planner');
    await launcher.click();
    const tabGradeSim = created.find(el => el.id === 'tab-gradesim');
    const tabRoomTba = created.find(el => el.id === 'tab-room-tba');
    const fallback = created.find(el => el.tagName === 'A');
    const dialog = created.find(el => el.tagName === 'DIALOG');
    const frames = () => created.filter(el => el.tagName === 'IFRAME');
    return { store, context, dialog, tabGradeSim, tabRoomTba, fallback, frames };
  }

  // Default opens on GradeSim Course planner and switches to Room TBA lazily.
  let ui = await mountDialog({
    selectedProgram: 'BSCS',
    enlisted: { 1262: [['CMSC 128', 'AB-1L', 'LEC']] },
  });
  assert.strictEqual(ui.tabGradeSim.getAttribute('aria-selected'), 'true');
  assert.strictEqual(ui.tabRoomTba.getAttribute('aria-selected'), 'false');
  assert.strictEqual(ui.frames().length, 1);
  assert.strictEqual(ui.frames()[0].src, 'https://gradesim.uplb.tools/amis-planner/');
  assert.strictEqual(ui.fallback.href, 'https://gradesim.uplb.tools/?from=extension#planner');

  await ui.tabRoomTba.click();
  assert.strictEqual(ui.store.amisPlannerTab, 'room-tba');
  assert.strictEqual(ui.tabRoomTba.getAttribute('aria-selected'), 'true');
  assert.strictEqual(ui.frames().length, 2);
  const rtbaFrame = ui.frames()[1];
  const rtbaUrl = new URL(rtbaFrame.src);
  assert.strictEqual(rtbaUrl.origin + rtbaUrl.pathname, 'https://room-tba.uplb.tools/amis-planner');
  assert.strictEqual(rtbaUrl.searchParams.get('term'), '1262');
  assert.strictEqual(rtbaUrl.searchParams.get('program'), 'BSCS');
  assert(rtbaUrl.searchParams.get('plan'));

  // Reopening with saved amisPlannerTab opens Room TBA first.
  const ui2 = await mountDialog({ amisPlannerTab: 'room-tba', selectedProgram: 'BSCS' });
  assert.strictEqual(ui2.tabRoomTba.getAttribute('aria-selected'), 'true');
  assert.strictEqual(ui2.frames().length, 1);
  assert(ui2.frames()[0].src.startsWith('https://room-tba.uplb.tools/amis-planner'));

  // Spoofed origin/source ignored; valid GRADESIM_OPEN_ROOM_TBA imports into Room TBA.
  const gsFrame = ui.frames()[0];
  ui.context.window.dispatchMessage({
    origin: 'https://evil.example',
    source: gsFrame.contentWindow,
    data: { type: 'GRADESIM_OPEN_ROOM_TBA', term: 1262, codes: ['CMSC 130'], program: 'BSCS' },
  });
  assert.strictEqual(rtbaFrame.posted.length, 0);

  // Ready Room TBA receives ROOM_TBA_IMPORT_PLAN in-place.
  ui.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: rtbaFrame.contentWindow,
    data: { type: 'ROOM_TBA_PLANNER_READY' },
  });
  ui.context.window.dispatchMessage({
    origin: 'https://gradesim.uplb.tools',
    source: gsFrame.contentWindow,
    data: { type: 'GRADESIM_OPEN_ROOM_TBA', term: 1262, codes: ['CMSC 130'], program: 'BSCS' },
  });
  assert.strictEqual(ui.tabRoomTba.getAttribute('aria-selected'), 'true');
  const livePost = rtbaFrame.posted.findIndex(entry => entry.data.type === 'ROOM_TBA_LIVE_CLASSES');
  assert(livePost >= 0 && Array.isArray(rtbaFrame.posted[livePost].data.classes), 'ready Room TBA gets the live AMIS classes');
  assert(!/faculties|formatted_name/.test(JSON.stringify(rtbaFrame.posted[livePost].data)));
  rtbaFrame.posted.splice(livePost, 1);
  assert.strictEqual(rtbaFrame.posted.length, 1);
  assert.strictEqual(rtbaFrame.posted[0].origin, 'https://room-tba.uplb.tools');
  assert.strictEqual(rtbaFrame.posted[0].data.type, 'ROOM_TBA_IMPORT_PLAN');
  assert.strictEqual(rtbaFrame.posted[0].data.program, 'BSCS');

  // Ready GradeSim receives GRADESIM_TAKE_COURSES when Room TBA sends courses back.
  ui.context.window.dispatchMessage({
    origin: 'https://gradesim.uplb.tools',
    source: gsFrame.contentWindow,
    data: { type: 'GRADESIM_PLANNER_READY' },
  });
  ui.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: rtbaFrame.contentWindow,
    data: { type: 'ROOM_TBA_OPEN_GRADESIM', term: 1262, codes: ['CMSC 128', 'CMSC 130'] },
  });
  const plain = value => JSON.parse(JSON.stringify(value));
  assert.strictEqual(ui.tabGradeSim.getAttribute('aria-selected'), 'true');
  assert.strictEqual(gsFrame.posted.length, 1);
  assert.strictEqual(gsFrame.posted[0].origin, 'https://gradesim.uplb.tools');
  assert.deepStrictEqual(plain(gsFrame.posted[0].data), {
    type: 'GRADESIM_TAKE_COURSES',
    term: 1262,
    codes: ['CMSC 128', 'CMSC 130'],
  });

  // First-time handoff from Room TBA mounts GradeSim with ?take=&term=.
  ui2.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: ui2.frames()[0].contentWindow,
    data: { type: 'ROOM_TBA_OPEN_GRADESIM', term: 1262, codes: ['CMSC 128'] },
  });
  assert.strictEqual(ui2.frames().length, 2);
  const handoffUrl = new URL(ui2.frames()[1].src);
  assert.strictEqual(handoffUrl.origin + handoffUrl.pathname, 'https://gradesim.uplb.tools/amis-planner/');
  assert.strictEqual(handoffUrl.searchParams.get('take'), 'CMSC 128');
  assert.strictEqual(handoffUrl.searchParams.get('term'), '1262');

  // background.js GRADESIM_SAVE_PLAN sanitizes keys, merges selectedTracks, and checks origin.
  const bgStore = { selectedTracks: { BSBIO: 'micro' }, gradesData: { student_grades: { 1261: { values: [] } } } };
  let externalHandler;
  const bgCtx = vm.createContext({
    URL,
    chrome: {
      storage: {
        local: {
          get: async keys => (typeof keys === 'string' ? { [keys]: bgStore[keys] } : { ...bgStore }),
          set: async value => Object.assign(bgStore, value),
          remove: async () => {},
          clear: async () => {},
        },
        onChanged: { addListener() {} },
      },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
      tabs: { query: async () => [], sendMessage: async () => {} },
      runtime: {
        onMessage: { addListener() {} },
        onMessageExternal: { addListener(fn) { externalHandler = fn; } },
        onUpdateAvailable: { addListener() {} },
        onInstalled: { addListener() {} },
      },
    },
  });
  vm.runInContext(source('background'), bgCtx);
  const sendExternal = (origin, message) => new Promise(resolve => {
    const handled = externalHandler(message, { origin }, resolve);
    if (!handled) resolve({ rejected: true });
  });
  assert.deepStrictEqual(
    await sendExternal('https://evil.example', { type: 'GRADESIM_SAVE_PLAN', payload: { selectedProgram: 'BSCS' } }),
    { rejected: true },
  );
  const saveRes = await sendExternal('https://gradesim.uplb.tools', {
    type: 'GRADESIM_SAVE_PLAN',
    payload: {
      selectedProgram: 'BSCS',
      selectedTracks: { BSCS: 'sp' },
      plannerPins: { 'CMSC 128': 6079 },
      gradesData: { hacked: true },
      amisInstructors: { leaked: true },
      unknownKey: 'nope',
    },
  });
  assert.deepStrictEqual(plain(saveRes), { ok: true });
  assert.strictEqual(bgStore.selectedProgram, 'BSCS');
  assert.deepStrictEqual(plain(bgStore.selectedTracks), { BSBIO: 'micro', BSCS: 'sp' });
  assert.deepStrictEqual(plain(bgStore.plannerPins), { 'CMSC 128': 6079 });
  assert.deepStrictEqual(plain(bgStore.gradesData), { student_grades: { 1261: { values: [] } } });
  assert.strictEqual(bgStore.amisInstructors, undefined);
  assert.strictEqual(bgStore.unknownKey, undefined);

  // bridge.js GRADESIM_SAVE_PLAN sanitizes keys and replies over window.postMessage.
  const bridgeStore = { selectedTracks: { BSBIO: 'micro' } };
  let bridgeListener;
  const bridgeReplies = [];
  const bridgeWin = {
    location: { origin: 'https://gradesim.uplb.tools' },
    addEventListener(type, fn) { if (type === 'message') bridgeListener = fn; },
    postMessage(msg, origin) { bridgeReplies.push({ msg, origin }); },
  };
  const bridgeCtx = vm.createContext({
    window: bridgeWin,
    chrome: {
      storage: {
        local: {
          get: async keys => (typeof keys === 'string' ? { [keys]: bridgeStore[keys] } : { ...bridgeStore }),
          set: async value => Object.assign(bridgeStore, value),
        },
      },
    },
  });
  vm.runInContext(source('bridge'), bridgeCtx);
  bridgeListener({
    source: bridgeWin,
    origin: 'https://gradesim.uplb.tools',
    data: {
      type: 'GRADESIM_SAVE_PLAN',
      payload: {
        selectedProgram: 'BSCS',
        selectedTracks: { BSCS: 'thesis' },
        customCourseStatus: { 'CMSC 21': 'inprogress' },
        gradesData: { bad: true },
      },
    },
  });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.strictEqual(bridgeStore.selectedProgram, 'BSCS');
  assert.deepStrictEqual(plain(bridgeStore.selectedTracks), { BSBIO: 'micro', BSCS: 'thesis' });
  assert.deepStrictEqual(plain(bridgeStore.customCourseStatus), { 'CMSC 21': 'inprogress' });
  assert.strictEqual(bridgeStore.gradesData, undefined);
  assert.deepStrictEqual(plain(bridgeReplies[0]), {
    msg: { type: 'GRADESIM_REPLY', request: 'GRADESIM_SAVE_PLAN', payload: { ok: true } },
    origin: 'https://gradesim.uplb.tools',
  });

  console.log('amis-planner.test.js: extraction, pagination, hidden faculty, account changes, unified tabs, handoff, bridge sync, and failure handling pass');
})().catch(error => { console.error(error); process.exit(1); });
