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
  const sameUnitRows = [
    { course: { course_code: 'CMSC 50' }, section: 'A', term_id: 1262,
      class_dates: [{ date: 'M', start_time: '9:00 AM', end_time: '10:00 AM' }] },
    { course: { course_code: 'CMSC 50' }, section: 'A-1L', term_id: 1262,
      class_dates: [{ date: 'M', start_time: '9:00 AM', end_time: '10:00 AM' }] },
  ];
  assert.strictEqual(p.data.scheduleConflicts([
    { courseCode: 'CMSC 50', sections: ['A', 'A-1L'] },
  ], sameUnitRows, 1262).conflicts.length, 0, 'a lecture and its lab are not two overlapping subjects');
  const recitRows = [
    { course: { course_code: 'CMSC 60' }, section: 'AB', term_id: 1262,
      class_dates: [{ date: 'M', start_time: '9:00 AM', end_time: '10:00 AM' }] },
    { course: { course_code: 'CMSC 60' }, section: 'AB1R', term_id: 1262,
      class_dates: [{ date: 'M', start_time: '9:00 AM', end_time: '10:00 AM' }] },
  ];
  assert.strictEqual(p.data.scheduleConflicts([
    { courseCode: 'CMSC 60', sections: ['AB', 'AB1R'] },
  ], recitRows, 1262).conflicts.length, 0, 'a recit and its lecture are not two overlapping subjects');
  const cptRows = [
    { course: { course_code: 'ABE 52' }, section: 'B', term_id: 1262,
      class_dates: [{ date: 'W', start_time: '9:00 AM', end_time: '10:00 AM' }] },
    { course: { course_code: 'ABE 52' }, section: 'B2C', term_id: 1262,
      parent: { section: 'B', type: 'LEC', term_id: 1262 },
      class_dates: [{ date: 'W', start_time: '9:30 AM', end_time: '10:30 AM' }] },
  ];
  assert.strictEqual(p.data.scheduleConflicts([
    { courseCode: 'ABE 52', sections: ['B', 'B2C'] },
  ], cptRows, 1262).conflicts.length, 0, 'a CPT component and its lecture are one unit');
  const numericChildRows = [
    { course: { course_code: 'FPPS 183' }, section: 'CD1', term_id: 1262,
      class_dates: [{ date: 'M', start_time: '8:00 AM', end_time: '9:00 AM' }] },
    { course: { course_code: 'FPPS 183' }, section: 'CD11C', term_id: 1262,
      parent: { section: 'CD1', type: 'LEC', term_id: 1262 },
      class_dates: [{ date: 'M', start_time: '8:00 AM', end_time: '9:00 AM' }] },
    { course: { course_code: 'FPPS 183' }, section: 'CD21C', term_id: 1262,
      parent: { section: 'CD2', type: 'LEC', term_id: 1262 },
      class_dates: [{ date: 'M', start_time: '8:00 AM', end_time: '9:00 AM' }] },
  ];
  assert.strictEqual(p.data.scheduleConflicts([
    { courseCode: 'FPPS 183', sections: ['CD1', 'CD11C'] },
  ], numericChildRows, 1262).conflicts.length, 0, 'CD11C is one unit with CD1');
  assert.strictEqual(p.data.scheduleConflicts([
    { courseCode: 'FPPS 183', sections: ['CD11C', 'CD21C'] },
  ], numericChildRows, 1262).conflicts.length, 1, 'different CPT alternatives are separate units');
  const tbaRows = [
    { course: { course_code: 'CMSC 199' }, section: 'A', term_id: 1262,
      class_dates: [{ date: 'TBA', start_time: '', end_time: '' }] },
  ];
  assert.strictEqual(p.data.scheduleConflicts([
    { courseCode: 'CMSC 199', sections: ['A'] },
  ], tbaRows, 1262).missing.length, 0, 'a TBA row is present, not missing');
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
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.strictEqual(reloads, 2, 'undo and redo reload the planner frame to hydrate the restored plan');

  // A reload must keep the whole redo chain, not just one step.
  const planC = planJson([
    { courseCode: 'CMSC 12', section: 'A', type: 'LEC' },
    { courseCode: 'MATH 27', section: 'B', type: 'LEC' },
    { courseCode: 'STS 1', section: 'C', type: 'LEC' },
  ]);
  const reloadStore = new Map([
    ['room-tba-planner', planA],
    ['active-term-id', '1262'],
    ['amisPlannerHistory', JSON.stringify({ undo: [], redo: [planC, planB], last: planA })],
  ]);
  let reloadAnimation, reloadKeydown;
  const reloadContext = vm.createContext({
    document: {
      createElement: element,
      documentElement: { dataset: {} },
      querySelector: selector => (selector === '[data-amis-connect]' ? { dataset: { term: '1262' } } : null),
      querySelectorAll: selector => (selector === '.planner-offering' ? cardsFor(reloadStore.get('room-tba-planner')) : []),
      addEventListener: (type, callback) => { if (type === 'keydown') reloadKeydown = callback; },
    },
    localStorage: { getItem: key => reloadStore.get(key) ?? null, setItem: (key, value) => reloadStore.set(key, value) },
    dispatchEvent: () => true,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    StorageEvent: class { constructor(type, init) { this.type = type; this.key = init?.key; } },
    location: { origin: 'https://room-tba.uplb.tools', reload: () => {} },
    requestAnimationFrame: callback => { reloadAnimation = callback; },
    setTimeout: callback => { callback(); return 0; },
    setInterval() {},
    MutationObserver: class { observe() {} },
    chrome: { storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } } },
  });
  vm.runInContext(source('amis-data'), reloadContext);
  vm.runInContext(source('room-tba'), reloadContext);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.strictEqual(reloadContext.gradeSimHistoryInfo().redo.length, 2,
    'the reloaded history keeps both redo steps');
  const reloadPress = key => reloadKeydown({
    key, ctrlKey: true, preventDefault() {}, stopPropagation() {}, target: { tagName: 'DIV' },
  });
  reloadPress('y');
  assert.strictEqual(reloadStore.get('room-tba-planner'), planB,
    'the first redo after a reload applies the next snapshot');
  reloadPress('y');
  assert.strictEqual(reloadStore.get('room-tba-planner'), planC,
    'the second redo after a reload reaches the end of the redo chain');

  // A dropped block can lose either half of a CPT offering. The reconcile
  // compares the plan with the AMIS cache and repairs only that unit.
  async function planUnitsContext(sections) {
    const plan = JSON.stringify({
      v: 1,
      plans: [{ id: 'p1', termId: '1262', sections }],
      activePlanIdByTerm: { 1262: 'p1' },
    });
    const store = new Map([['room-tba-planner', plan], ['active-term-id', '1262']]);
    const abe = { course_code: 'ABE 52', title: 'Agricultural Structures I' };
    const cache = {
      term: '1262', fetchedAt: Date.now(), names: {},
      classes: [
        { term_id: 1262, course: abe, section: 'B1C', type: 'CPT',
          parent: { section: 'B', type: 'LEC', term_id: 1262, facility_id: 'WPD Hall LR108',
            class_dates: [{ date: 'WF', start_time: '9:00 AM', end_time: '10:00 AM' }] },
          class_dates: [{ date: 'T', start_time: '1:00 PM', end_time: '4:00 PM' }] },
        { term_id: 1262, course: abe, section: 'B2C', type: 'CPT',
          parent: { section: 'B', type: 'LEC', term_id: 1262, facility_id: 'WPD Hall LR108',
            class_dates: [{ date: 'WF', start_time: '9:00 AM', end_time: '10:00 AM' }] },
          class_dates: [{ date: 'TH', start_time: '1:00 PM', end_time: '4:00 PM' }] },
      ],
    };
    const context = vm.createContext({
      document: {
        createElement: element,
        documentElement: { dataset: {} },
        querySelector: selector => (selector === '[data-amis-connect]' ? { dataset: { term: '1262' } } : null),
        querySelectorAll: () => [],
        addEventListener() {},
      },
      localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
      dispatchEvent: () => true,
      CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
      StorageEvent: class { constructor(type, init) { this.type = type; this.key = init?.key; } },
      requestAnimationFrame() {},
      setTimeout: callback => { callback(); return 0; },
      setInterval() {},
      MutationObserver: class { observe() {} },
      chrome: {
        storage: {
          local: { get: async () => ({ amisInstructors: cache }), set: async () => {} },
          onChanged: { addListener() {} },
        },
        runtime: {},
      },
    });
    vm.runInContext(source('amis-data'), context);
    vm.runInContext(source('room-tba'), context);
    await new Promise(resolve => setTimeout(resolve, 0));
    return { context, plan: () => JSON.parse(store.get('room-tba-planner')) };
  }

  let unitRun = await planUnitsContext([
    { courseCode: 'ABE 52', section: 'B2C', type: 'CPT', schedule: ['Th 1:00PM-4:00PM'] },
  ]);
  assert.strictEqual(await unitRun.context.gradeSimEnsurePlanUnits(), true);
  let unitSections = unitRun.plan().plans[0].sections.map(section => `${section.section}:${section.type}`);
  assert(unitSections.includes('B:LEC') && unitSections.includes('B2C:CPT'),
    'a CPT without its lecture gets the AMIS lecture added');

  unitRun = await planUnitsContext([
    { courseCode: 'ABE 52', section: 'B', type: 'LEC', schedule: ['WF 9:00AM-10:00AM'] },
  ]);
  assert.strictEqual(await unitRun.context.gradeSimEnsurePlanUnits(), true);
  unitSections = unitRun.plan().plans[0].sections.map(section => `${section.section}:${section.type}`);
  assert(unitSections.includes('B:LEC') && unitSections.some(section => /:(CPT|LAB|RCT)$/.test(section)),
    'a lecture without its CPT gets an AMIS child added');

  unitRun = await planUnitsContext([
    { courseCode: 'ABE 52', section: 'B', type: 'LEC', schedule: ['WF 9:00AM-10:00AM'] },
    { courseCode: 'ABE 52', section: 'B2C', type: 'CPT', schedule: ['Th 1:00PM-4:00PM'] },
    { courseCode: 'ABE 52', section: 'B1C', type: 'CPT', schedule: ['T 1:00PM-4:00PM'] },
  ]);
  assert.strictEqual(await unitRun.context.gradeSimEnsurePlanUnits(), true);
  unitSections = unitRun.plan().plans[0].sections.map(section => `${section.section}:${section.type}`);
  assert(!unitSections.includes('B1C:CPT'), 'extra child alternatives are removed, keeping one');
  assert(unitSections.includes('B:LEC') && unitSections.includes('B2C:CPT'));

  const roomSource = source('room-tba');
  assert(/function visible\(/.test(roomSource), 'the planner script defines its own visibility helper');
  assert(/function expandToken\(/.test(roomSource), 'either-or curriculum tokens expand to real course codes');
  assert(source('planner-schedule').includes('/^\\d+$/.test(courseCode)'), 'bare numbers are never listed as subjects');
  assert(roomSource.includes("'Undo (Ctrl + Z)'"), 'the toolbar shows an Undo (Ctrl + Z) button');
  assert(roomSource.includes("'Redo (Ctrl + Y)'"), 'the toolbar shows a Redo (Ctrl + Y) button');
  assert(/history\.undo\.push/.test(roomSource) && /history\.redo\.length = 0/.test(roomSource), 'a planner change pushes undo history and clears redo');
  assert(/from\.pop\(\)/.test(roomSource) && /to\.push\(current\)/.test(roomSource), 'undo and redo swap snapshots between the two stacks');
  assert(/function isTypingTarget\(/.test(roomSource), 'shortcuts are ignored while typing in a field');
  assert(/function recordPlannerChange\(/.test(roomSource), 'planner changes are recorded as history');
  assert(/function beginCreateHistory\(/.test(roomSource) && /function finishCreateHistory\(/.test(roomSource)
    && /history\.suspended/.test(roomSource) && /recordCreateHistory/.test(roomSource),
    'Create a Schedule records one grouped undo entry instead of one per Add');
  assert(/reloadPlannerForSchedule\(direction === 'undo' \? 'undo' : 'redo'\)/.test(roomSource),
    'undo and redo reload the planner frame so the restored plan reaches the grid');
  assert(roomSource.includes("'Create a Schedule'"), 'each curriculum group offers Create a Schedule');
  assert(roomSource.includes("'Display All Subjects'"), 'the picker offers Display All Subjects');
  assert(/function createYearSchedule\(/.test(roomSource), 'Create a Schedule builds and applies a schedule');
  assert(/function requestCreateSchedule\(/.test(roomSource) && /'New plan tab'/.test(roomSource)
    && /'Replace this tab'/.test(roomSource) && /'Cancel'/.test(roomSource),
    'Create a Schedule asks for a new tab, replacing the current tab, or cancel');
  assert(/function createNewPlanTab\(/.test(roomSource) && /planner-tab__tool--new/.test(roomSource),
    'the new-tab choice presses the planner own New plan control');
  assert(/function clearCurrentPlan\(/.test(roomSource) && /planner-offering__remove/.test(roomSource),
    'the replace choice presses the planner own Remove controls');
  assert(/function removePlannedSection\(/.test(roomSource) && /remove-not-registered/.test(roomSource),
    'a section is removed through the same planner toggle when Remove is unavailable');
  assert(/No live sections/.test(roomSource) && /summarizeCodes/.test(roomSource) && /, 6000\)/.test(roomSource),
    'courses with no live section raise a longer bottom-left message');
  assert(/view\.generating/.test(roomSource), 'a second Create a Schedule press is ignored while one is running');
  assert(/function lockPlannerTabs\(/.test(roomSource) && /plannerTabsLocked/.test(roomSource),
    'plan tabs are locked while a schedule is being built');
  assert(/function planContainsSection\(/.test(roomSource) && /unitKey/.test(roomSource),
    'the plan is checked by offering unit before pressing or reloading');
  assert(/const offerings = plannerScheduleOfferings\(courses, term\);/.test(roomSource)
    && !/\[\s*\.\.\.liveClasses,\s*\.\.\.plannerScheduleOfferings/.test(roomSource),
    'Apply validates the plan’s own times instead of mixing live/DOM rows');
  assert(/function repairPlanConflicts\(/.test(roomSource) && /repairPlanConflicts\(view, termId\)/.test(roomSource),
    'the generated plan is repaired against the planner’s actual times');
  assert(/function planBusyExcluding\(term, excludedCode, excludedSection/.test(roomSource)
    && /planBusyExcluding\(term, courseCode, side\.section\)/.test(roomSource),
    'the repair keeps other activities of the same code in the busy set');
  assert(/function withEmbeddedParents\(/.test(source('planner-schedule'))
    && /parent\.class_dates/.test(source('planner-schedule')),
    'embedded AMIS parent lectures are expanded before grouping');
  assert(/conflicts\.slice\(0, 8\)/.test(roomSource) && /slice\(0, 12\)/.test(source('planner-schedule')),
    'the repair tries every conflict and both sides, including majors, HK and NSTP');
  assert(/pickFittingSection\(courseCode, classes, busy, Math\.random, \{ strict: true \}\)/.test(roomSource),
    'the repair never chooses an overlapping section');
  assert(/planAuthoritative/.test(roomSource) && /\.planner-side \[data-amis-instructor\]/.test(roomSource),
    'planned courses come from the stored plan, not course search results');
  assert(/items\.slice\(0, 60\)/.test(roomSource), 'HK 12 activities beyond the first eight are inspected');
  assert(/PROGRAM_SESSION_KEY/.test(roomSource) && /YEAR_SESSION_KEY/.test(roomSource),
    'the chosen programme and year survive the one-time planner reload');
  assert(/allowOverlaps: false/.test(roomSource) && /allowOverlaps: true/.test(roomSource),
    'conflict-free methods run before the overlap fallback');
  assert(/parentSectionIn = \(section, known\)/.test(source('planner-schedule')) && /function offerEntries\(/.test(source('planner-schedule')) && /'TBA'/.test(source('planner-schedule')),
    'labs and TBA components belong to their lecture offering');
  assert(/overlaps\.length && !allowOverlaps/.test(source('planner-schedule')),
    'the tree search keeps overlapping leaves when overlaps are allowed');
  assert(/function writePlannerSections\(/.test(roomSource), 'a generated schedule is written to the active plan');
  assert(/history\.last = raw;[\s\S]{0,300}reloadPlannerForSchedule\('plan unit reconcile'\)/.test(roomSource),
    'the unit reconcile hydrates only a plan that actually changed');
  assert(/function renderCurriculumCodes\(/.test(roomSource), 'the curriculum chips render course codes only');
  assert(/function mountCurriculum\(/.test(roomSource) && /function sidebarAnchor\(/.test(roomSource),
    'the curriculum picker is moved into the left sidebar course list');
  assert(/function bindProgramSelect\(/.test(roomSource), 'the picker follows the Your program dropdown');
  assert(/function rebuildCurriculum\(/.test(roomSource), 'the CURRICULUM dropdown is rebuilt per programme');
  assert(/function hideSiteCourseChips\(/.test(roomSource), 'the planner course chips are hidden in favour of Display All Subjects');
  assert(/Pick a Program/.test(roomSource), 'the programme dropdown starts on Pick a Program');
  assert(/function installBrowseButton\(/.test(roomSource) && /function hideOriginalBrowseButtons\(/.test(roomSource),
    'Browse all courses is moved under the curriculum block');
  assert(/function findScheduleThroughPlanner\(/.test(roomSource), 'the planner Find me a schedule engine is used first');
  assert(/function plannerToast\(/.test(roomSource), 'add, remove, undo and redo raise a visible notification');
  assert(/function waitForMutation\(/.test(roomSource), 'placement waits for the planner to repaint');
  assert(/function shuffleInPlace\(/.test(roomSource), 'slot randomness uses a Fisher-Yates shuffle');
  assert(/function plannerBlockCount\(/.test(roomSource), 'a section click is verified against the grid');
  assert(/reason: 'not-added'/.test(roomSource), 'an ignored search click is not counted as placed');
  assert(/function courseItemsFor\(/.test(roomSource) && /course-item__header/.test(roomSource),
    'course cards under the planner search box are opened before pressing a section');
  assert(/for \(let pass = 0; pass < 3/.test(roomSource), 'failed sections are retried in a randomized order');
  assert(/function plainClick\(/.test(roomSource) && /section-row__toggle/.test(roomSource),
    'the planner\'s own Add toggle is pressed exactly once');
  assert(/aria-pressed/.test(roomSource), 'a press is verified by the planner Add control\'s own state');
  assert(/function writePlannerSections\(/.test(roomSource) && /schedule: schedule\.length \? schedule : \['TBA'\]/.test(roomSource),
    "a written section carries the planner's string-array schedule");
  assert(/fresh: true/.test(roomSource), 'the guaranteed render path creates a fresh plan that account sync cannot overwrite');
  assert(/startApplyHeartbeat/.test(source('amis-planner')) && /stopApplyHeartbeat/.test(source('amis-planner')),
    'the AMIS apply writes a heartbeat and clears it when it ends');
  assert(/activePlanIdByTerm\[termKey\] = plan\.id/.test(roomSource) && /termId: numericTerm/.test(roomSource),
    'a plan is created for the term when the planner has none');
  assert(/function reloadPlannerForSchedule\(/.test(roomSource) && /reloading planner to show schedule/.test(roomSource),
    'the planner reloads once from a user action to hydrate a written plan');
  assert(/APPLY_STALE_MS/.test(roomSource) && /function applyLocked\(/.test(roomSource) && /apply lock expired/.test(roomSource),
    'an abandoned AMIS apply lock expires instead of freezing the planner');
  assert(/curriculum-generated__add/.test(roomSource), 'each generated row has an Add button that presses the planner');
  const plannerSource = source('amis-planner');
  const backgroundSource = source('background');
  assert(/autoRefreshClassesOnLoad/.test(plannerSource) && /classCacheMeta/.test(plannerSource),
    'AMIS reuses its class cache on load and only fetches when the term has none');
  assert(/trigger: 'amis-tab-load'/.test(plannerSource) && /AMIS class cache reused/.test(plannerSource),
    'cache reuse and first-time refresh are logged separately');
  assert(/fetchInstructorsLocally/.test(plannerSource) && /requestClassRefresh/.test(plannerSource),
    'the AMIS page only uses its local fetch as a fallback');
  assert(/function pageIdle\(/.test(plannerSource) && /requestIdleCallback/.test(plannerSource),
    'the automatic refresh waits for AMIS to finish booting');
  assert(/async function autoRefreshClassesOnLoad[\s\S]{0,2200}classCacheMeta/.test(plannerSource)
    && /if \(meta\?\.matches\)[\s\S]{0,400}return;/.test(plannerSource)
    && /AMIS class cache belongs to another term/.test(plannerSource)
    && !/async function autoRefreshClassesOnLoad[\s\S]{0,2200}fetchInstructorsLocally/.test(plannerSource),
    'the automatic load path does not parse the class list on the AMIS page');
  assert(!/async function fetchInstructorsLocally[\s\S]{0,800}remove\('amisInstructors'\)/.test(plannerSource),
    'a failed refresh preserves the previous class cache');
  assert(/if \(token && token !== 'false'\)[\s\S]{0,700}autoRefreshClassesOnLoad/.test(plannerSource),
    'logging in to AMIS refreshes classes by default');
  assert(/importScripts\('amis-data\.js'\)/.test(backgroundSource) && /AMIS_PAGE_CONCURRENCY/.test(backgroundSource)
    && /fetchAmisClassPage/.test(backgroundSource),
    'the background worker fetches and maps the class list in parallel');
  assert(/AMIS_INSTRUCTORS_REFRESH/.test(backgroundSource) && /wait !== false/.test(backgroundSource),
    'the planner can return immediately while classes refresh');
  assert(/AMIS_CLASS_META_KEY/.test(backgroundSource) && /classCacheMeta/.test(plannerSource),
    'a small metadata key avoids reading the full class list on load');
  assert(/switchedAccount/.test(plannerSource) && /amisClassMeta/.test(plannerSource),
    'switching AMIS accounts clears the previous class cache');
  assert(/amisClassRefresh/.test(backgroundSource) && /amisClassRefresh/.test(roomSource),
    'refresh progress is reported without blocking the planner');
  assert(/cacheReady = chrome\.storage\.local\.get\(\['amisInstructors'/.test(roomSource),
    'the planner reads the class cache once at startup');
  assert(/CLASS_REFRESH_AFTER_CREATE_MS/.test(roomSource) && /silentRefreshClasses/.test(roomSource)
    && /silent class refresh scheduled/.test(roomSource),
    'a stale cache refreshes silently after Create a Schedule');
  assert(/Please wait, refreshing classes from AMIS/.test(roomSource)
    && /data-gradesim-class-refresh/.test(roomSource) && /classRefreshStarted/.test(roomSource),
    'class refresh shows the red grid and a stopwatch over the timetable');
  assert(/data-gradesim-class-refresh-eta/.test(roomSource) && /Estimated finish/.test(roomSource)
    && /estimateClassRefreshMs/.test(roomSource),
    'class refresh shows an estimated finish below the stopwatch');
  assert(/data-gradesim-class-refresh-tip/.test(roomSource) && /AMIS tip:/.test(roomSource)
    && /504 Bad Gateway/.test(roomSource) && /Google Chrome if you are on a Mac/.test(roomSource)
    && /RoomTBA to plan your walking routes/.test(roomSource),
    'the red block carries the updated AMIS tip list');
  assert(/classRefreshTipTimer/.test(roomSource) && /startAmisTipRotation/.test(roomSource)
    && /}, 2000\)/.test(roomSource),
    'AMIS tips rotate to the next phrase every two seconds');
  assert(/CLASS_REFRESH_MIN_MS = 5000/.test(roomSource) && /classRefreshFinishTimer/.test(roomSource),
    'the refresh overlay is held for at least five seconds');
  assert(/PREDICT MY NEXT SEMESTER SCHEDULE/.test(roomSource)
    && /data-gradesim-reveal/.test(roomSource) && /reveal-stage/.test(roomSource)
    && /CONGRATULATIONS \(or not\) THIS WILL BE YOUR SCHEDULE FOR AMIS/.test(roomSource),
    'the reveal button launches the suspense stage and exact headline');
  assert(/WARNING !/.test(roomSource) && /fate and destiny/.test(roomSource)
    && /data-gradesim-reveal-countdown/.test(roomSource),
    'the reveal warning and lock-in countdown are present');
  assert(/Download Schedule Image/.test(roomSource) && /gradesim-schedule\.png/.test(roomSource)
    && /scheduleImageDataUrl/.test(roomSource) && /data-gradesim-reveal-modal/.test(roomSource),
    'the reveal card offers an explicit PNG download');
  assert(/media\/drumroll\.mp3/.test(roomSource) && /media\/heartbeat\.mp3/.test(roomSource)
    && /media\/clap\.mp3/.test(roomSource) && /playRevealSound/.test(roomSource),
    'the reveal stage uses the bundled drumroll, heartbeat and clap sounds');
  assert(/curriculum-btn--create/.test(roomSource) && /linear-gradient\(135deg,#b45309,#7b1113\)/.test(roomSource),
    'Create a Schedule uses the gradient call to action');
  assert(/Add your own schedule/.test(roomSource) && /CUSTOM_SESSION_KEY/.test(roomSource)
    && /curriculum-custom__row/.test(roomSource) && /resetCustomRows/.test(roomSource)
    && /Input \$\{/.test(roomSource),
    'the curriculum dropdown accepts a custom subject-by-subject schedule');
  assert(/customOption\.style\.color = '#1d4ed8'/.test(roomSource)
    && /curriculum-custom__course-body/.test(roomSource) && /curriculum-custom__addbox/.test(roomSource)
    && /curriculum-custom__course-remove/.test(roomSource) && /curriculum-custom__empty/.test(roomSource),
    'the custom editor uses boxed add controls and structured course cards');
  assert(/async function addCustomSubject/.test(roomSource) && /await refreshClasses\(view\)/.test(roomSource),
    'Add automatically refreshes AMIS when the live subject list is missing');
  assert(/function ensureCustomScheduleStyle\(/.test(roomSource)
    && /gradesim-custom-schedule-style/.test(roomSource)
    && /\[data-gradesim-curriculum="true"\] \.curriculum-custom__course/.test(roomSource),
    'custom editor CSS is installed in the light DOM and scoped to the GradeSim host');
  assert(/curriculum-custom__addbox/.test(roomSource)
    && /color:#15803d/.test(roomSource)
    && /curriculum-custom__course-index/.test(roomSource)
    && /font:italic 600/.test(roomSource)
    && /curriculum-custom__course-body strong/.test(roomSource)
    && /curriculum-custom__course-remove/.test(roomSource),
    'custom add controls and course cards receive explicit scoped typography and colors');
  assert(/async function ensureActivePlanUnits\(/.test(roomSource) && /plan unit reconcile/.test(roomSource)
    && /planner-block__label/.test(roomSource),
    'a dropped planner block reconciles the lecture/CPT unit against AMIS');
  assert(/function exactPlanContains\(/.test(roomSource) && /missingLectures/.test(roomSource)
    && /manual add lecture write/.test(roomSource),
    'a CPT added without its lecture falls back to a full offering write');
  assert(/GRADESIM_REMEMBER_PROGRAM/.test(roomSource) && /GRADESIM_REMEMBER_PROGRAM/.test(backgroundSource)
    && /tabs\.onRemoved/.test(backgroundSource),
    'the planner program becomes the default only when the AMIS tab closes');
  assert(/searchParams\.get\('program'\)/.test(roomSource) && /reportProgram\(programState\.code\)/.test(roomSource),
    'a new tab restores the saved default program and reports the current one');
  assert(!/if \(!isGradeSim && validTerm\(currentTerm\)\) void refresh/.test(plannerSource)
    && /if \(!isGradeSim && validTerm\(currentTerm\)\) void sendLive\(\)/.test(plannerSource),
    'switching to the Class schedule tab uses the cache instead of refetching');
  assert(/const ordered = \[\.\.\.merged\.values\(\)\]\.sort/.test(roomSource),
    'the rendered schedule lists majors first, then GE, then HK/NSTP');
  assert(/function isExportControl\(/.test(roomSource) && /skipped export control/.test(roomSource),
    'export and calendar controls are never clicked by automation');
  assert(/plannerGeneratedSchedule/.test(roomSource) && /function renderGeneratedSchedule\(/.test(roomSource),
    'the generated schedule is persisted as text and rendered from parsed objects');
  assert(/engine: method\.engine/.test(roomSource) && /function randomizedLookaheadSearch\(/.test(source('planner-schedule')),
    'the pairwise lookahead method is wired in as Method 0');
  assert(/function comparePlacements\(/.test(source('planner-schedule')) && /plannerPairCache/.test(roomSource),
    'pairwise comparisons are cached and persisted');
  assert(/plainClick/.test(roomSource) && /plannerBlockCount\(\) !== before/.test(roomSource),
    'a native Add press is a single click and is verified against the grid');
  assert(/function forcePlannerRepaint\(/.test(roomSource), 'a written schedule is forced onto the grid');
  assert(/plannerBlockCount\(\) !== before/.test(roomSource) && !/sectionAppeared|readSectionCount\(\) > before/.test(roomSource),
    'a placement is verified by the planner grid, not a page-wide text count');
  assert(/gradesimPainted/.test(roomSource), 'the generating tab is restored from its marked element');
  assert(/function addAllListed\(/.test(roomSource) && /function addPlannedSection\(/.test(roomSource) && /section-row__toggle/.test(roomSource),
    'Add is pressed for every planned section in one pass');
  assert(/function sectionCandidates\(/.test(roomSource), 'section rows are found without a strict time format');
  assert(/function activate\(/.test(roomSource), 'cards and rows are activated with pointer and keyboard events');
  assert(/function rememberSection\(/.test(roomSource), 'the section that worked is cached for the next press');
  assert(/priorityOf/.test(roomSource), 'majors are added before GE and HK/NSTP');
  assert(/function randomizeFindControls\(/.test(roomSource), 'the planner generator controls are randomised');
  assert(/useScheduleButtons\(\)\.length/.test(roomSource), 'a random generated candidate is chosen');
  assert(/function typeSearch\(/.test(roomSource) && /function mouseClick\(/.test(roomSource) && /function pressEnter\(/.test(roomSource),
    'search typing and clicking fall back through several input methods');
  assert(/afterend/.test(roomSource), 'the curriculum block mounts under the search bar');
  assert(/function courseSearchRoot\(/.test(roomSource) && /function plannerSearchInput\(/.test(roomSource),
    "subjects are inserted through the planner's own search panel");
  assert(/function createYearScheduleFromData\(/.test(roomSource), 'a data-driven fallback still builds a schedule');
  assert(!/location\?\.reload/.test(roomSource) || /reloadPlannerForSchedule/.test(roomSource),
    'generating a schedule never switches tabs; the only reload is the bounded plan hydration');
  assert(/blob:\|data:/.test(roomSource) && /ADD TO GOOGLE CALENDAR/.test(roomSource),
    'download guard covers blob links and calendar export controls');
  assert(/ordering: 'mrv'/.test(roomSource) && /ordering = 'random'/.test(source('planner-schedule')),
    'methods 3 uses most-constrained-first ordering');
  assert(/function markGenerating\(/.test(roomSource), 'the active plan tab is coloured while generating');
  assert(/function debugLog\(/.test(roomSource) && /function storageReport\(/.test(roomSource),
    'generation steps and storage layout are logged for debugging');
  assert(/function addSubjectToPlan\(/.test(roomSource), 'clicking a subject places a fitting section');
  assert(/pickFittingSection/.test(roomSource), 'subject clicks use the fitting-section picker');
  assert(/chip\.tagName === 'BUTTON'/.test(roomSource), 'curriculum pills are clickable buttons');
  assert(/Filled by Create a Schedule/.test(roomSource) && /pick GE, FE and MAJ electives/.test(roomSource),
    'FE and MAJ chips are roles, not literal Add buttons');
  assert(!/writePlannerSections\(picked, \{ merge: true \}\)/.test(roomSource), 'a clicked subject is not written to storage the planner never reads');

  const scheduleSource = source('planner-schedule');
  assert(/BSCS_YEARS/.test(scheduleSource) && /GE_ELECTIVES/.test(scheduleSource), 'the 2018 BSCS table and GE list are embedded');
  assert(/function buildYearSchedule\(/.test(scheduleSource), 'the schedule builder is available to the planner');
  assert(/function recordRotation\(/.test(scheduleSource) && /function rotationCandidateCodes\(/.test(scheduleSource),
    'MAJ and FE picks rotate across Create presses');
  assert(/gradesimPlannerRotation/.test(roomSource) && /rotation: plannerRotation/.test(roomSource)
    && /recordRotation\(plannerRotation, built\.rotationPicks\)/.test(roomSource),
    'Create presses share one per-programme rotation history in session storage');
  assert(/function pickFittingSection\(/.test(scheduleSource), 'the planner can place a single subject');
  assert(/function randomizedRepairSearch\(/.test(scheduleSource), 'random restarts and local repair are the primary data-driven method');
  assert(/function strictlyValidCandidate\(/.test(scheduleSource), 'only hard-constraint-valid schedules are retained');
  assert(/function bruteForceSchedules\(/.test(scheduleSource), 'an exhaustive brute-force tier is the final fallback');
  assert(/function randomizedTreeSearch\(/.test(scheduleSource), 'BFS and DFS share one randomized search tree');
  assert(/const rootOrder = ordering === 'mrv'/.test(scheduleSource) && /shuffle\(subjects\.slice\(\), rng\)/.test(scheduleSource),
    'the tree root order is randomized, with an optional most-constrained-first mode');
  assert(/randomized \$\{strategy === 'both' \? 'BFS\+DFS'/.test(scheduleSource), 'the method reports the randomized tree search');
  assert(/maxNodes: fast \? 4000 : 14000/.test(scheduleSource), 'the tree search has a node bound');
  assert(/timeBudgetMs: timeBudgetMs \|\| \(fast \? 400 : 3000\)/.test(scheduleSource),
    'each method has a 3 second wall-time bound');
  assert(/function collectSchedules\(/.test(scheduleSource), 'Create a Schedule uses CSP backtracking');
  assert(scheduleSource.includes('viable.length < options.length'), 'subjects with the fewest sections are placed first');
  assert(/function scheduleMetrics\(/.test(scheduleSource), 'the weighted objective scores vacant periods and imbalance');
  assert(/partial: unplaced\.length > 0/.test(scheduleSource), 'an over-constrained term returns a partial schedule');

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
  assert(/function dismissApplyNotice\(/.test(applyAutomation) && /applyNoticeTimer/.test(applyAutomation)
    && /pointer-events:none/.test(applyAutomation),
    'the apply notice fades out and never blocks the AMIS account menu');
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
  let messageHandler;
  let bgFetchCalls = 0;
  let bgFetchPages = [];
  let bgFetchStatus = 200;
  let bgFetchToken = 'Bearer synthetic-token';
  let bgRejectLargePage = false;
  let bgTabs = [];
  let bgTabMessages = {};
  let bgTabRemoved = null;
  const bgFetch = async (url, options) => {
    bgFetchCalls += 1;
    const parsed = new URL(url);
    if (!parsed.pathname.endsWith('/students/classes')) {
      return { ok: true, status: 200, json: async () => ({}) };
    }
    assert.strictEqual(options.headers.Authorization, bgFetchToken);
    if (bgRejectLargePage && Number(parsed.searchParams.get('items')) > 10000) {
      return { ok: false, status: 422 };
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 5);
      options.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(options.signal.reason);
      }, { once: true });
    });
    if (bgFetchStatus !== 200) return { ok: false, status: bgFetchStatus };
    const page = Number(parsed.searchParams.get('page')) - 1;
    if (!bgFetchPages[page]) return { ok: false, status: 500 };
    return { ok: true, status: 200, json: async () => ({ classes: { data: bgFetchPages[page], last_page: bgFetchPages.length } }) };
  };
  const bgCtx = vm.createContext({
    URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    fetch: bgFetch,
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
      tabs: {
        query: async () => bgTabs,
        create: async () => ({ id: 1 }),
        update: async () => {},
        sendMessage: async (tabId, message) => bgTabMessages[tabId]?.(message),
        onRemoved: { addListener(fn) { bgTabRemoved = fn; } },
      },
      runtime: {
        onMessage: { addListener(fn) { messageHandler = fn; } },
        onMessageExternal: { addListener(fn) { externalHandler = fn; } },
        onUpdateAvailable: { addListener() {} },
        onInstalled: { addListener() {} },
      },
    },
  });
  vm.runInContext(source('amis-data'), bgCtx);
  vm.runInContext(source('background'), bgCtx);
  const sendBackground = (message, sender) => new Promise(resolve => {
    const handled = messageHandler(message, sender, resolve);
    if (!handled) resolve({ rejected: true });
  });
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

  // AMIS_APPLY_SCHEDULE accepts UPLB course codes with periods (ENSC 10.1).
  const applyResult = await sendBackground({
    type: 'AMIS_APPLY_SCHEDULE',
    payload: {
      term: 1262,
      courses: [
        { courseCode: 'ENSC 10.1', sections: ['14L'], lectureSection: '14L' },
        { courseCode: 'IE 151', sections: ['UV', 'UV2L'], lectureSection: 'UV', childSection: 'UV2L' },
      ],
    },
  }, { url: 'https://room-tba.uplb.tools/planner', tab: { id: 1 } });
  assert.deepStrictEqual(plain(applyResult), { ok: true, tabId: 1 });
  assert(bgStore.amisApplySchedule?.courses?.some(course => course.courseCode === 'ENSC 10.1'),
    'a course code with a period is accepted for AMIS apply');
  assert(bgStore.amisApplySchedule.courses.some(course => course.courseCode === 'IE 151'));

  // The planner's programme becomes the saved default only when its AMIS tab closes.
  assert.strictEqual(typeof bgTabRemoved, 'function', 'the background watches tab closes');
  const remembered = await sendBackground({
    type: 'GRADESIM_REMEMBER_PROGRAM', program: 'BSABE',
  }, { url: 'https://room-tba.uplb.tools/amis-planner', tab: { id: 9, url: 'https://amis.uplb.edu.ph/student/enrollment' } });
  assert.deepStrictEqual(plain(remembered), { ok: true });
  assert.strictEqual(bgStore.gradesimTabPrograms?.['9']?.program, 'BSABE');
  bgTabRemoved(9);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.strictEqual(bgStore.selectedProgram, 'BSABE', 'closing the AMIS tab promotes its programme to the default');
  assert.strictEqual(bgStore.gradesimTabPrograms?.['9'], undefined);
  assert.deepStrictEqual(plain(await sendBackground({
    type: 'GRADESIM_REMEMBER_PROGRAM', program: 'BSABE',
  }, { url: 'https://room-tba.uplb.tools/planner', tab: { id: 10, url: 'https://room-tba.uplb.tools/planner' } })), { ok: false },
  'a standalone Room TBA tab does not change the AMIS default');
  assert.deepStrictEqual(plain(await sendBackground({
    type: 'GRADESIM_REMEMBER_PROGRAM', program: 'BSABE', embedded: true,
  }, { url: 'https://room-tba.uplb.tools/amis-planner', tab: { id: 11, url: 'https://room-tba.uplb.tools/amis-planner' } })), { ok: true },
  'the embedded planner can report its programme when the top tab URL is hidden');
  bgTabRemoved(11);
  await new Promise(resolve => setTimeout(resolve, 20));

  // AMIS class refresh runs in the background, maps compact rows, and never
  // stores the token or instructor user ids.
  const bgRow = {
    id: 1, course_code: 'CMSC 12', section: 'A-1L', type: 'LAB', term_id: 1262, facility_id: 'SMA 1',
    course: { course_code: 'CMSC 12', title: 'Programming' },
    class_dates: [{ date: 'M', start_time: '7:00 AM', end_time: '10:00 AM', faculty: faculty('SYNTHETIC TEACHER') }],
    parent: { id: 2, section: 'A', type: 'LEC', term_id: 1262, facility_id: 'SMA 2',
      class_dates: [{ date: 'TTh', start_time: '8:00 AM', end_time: '9:00 AM' }],
      faculties: [faculty('SYNTHETIC LECTURER')] },
    faculties: [faculty('SYNTHETIC TEACHER')],
  };
  bgFetchPages = [[bgRow], [{ ...bgRow, id: 3, section: 'A-2L' }]];
  bgFetchCalls = 0;
  const bgRefresh = await sendBackground({
    type: 'AMIS_INSTRUCTORS_REFRESH', term: 1262, wait: true,
    token: 'Bearer synthetic-token', sessionId: 'session-1',
  }, { url: 'https://amis.uplb.edu.ph/student/enrollment' });
  assert.strictEqual(bgRefresh.ok, true);
  assert.strictEqual(bgRefresh.source, 'background');
  assert.strictEqual(bgRefresh.count, 2);
  assert.strictEqual(bgRefresh.pages, 2);
  assert.strictEqual(bgFetchCalls, 2, 'both AMIS pages are fetched');
  assert(Number.isFinite(bgRefresh.timings?.firstPageMs) && Number.isFinite(bgRefresh.timings?.mapMs)
    && Number.isFinite(bgRefresh.timings?.saveMs) && Number.isFinite(bgRefresh.timings?.totalMs)
    && bgRefresh.timings?.pageSize === 20000,
    'the background reports the page size, page, mapping and save timings used by the ETA');
  assert(bgStore.amisClassRefresh.estimateMs >= 1500, 'the refresh status carries an ETA estimate');
  assert.strictEqual(bgStore.amisInstructors.classes.length, 2);
  assert.strictEqual(bgStore.amisInstructors.classes[0].active_class_size, undefined,
    'unused class sizes are not stored');
  const bgNames = JSON.parse(JSON.stringify(bgStore.amisInstructors.names));
  assert.deepStrictEqual(bgNames[bgCtx.GradeSimAmis.key(1262, 'CMSC 12', 'A-1L', 'LAB')], ['SYNTHETIC TEACHER']);
  assert.deepStrictEqual(bgNames[bgCtx.GradeSimAmis.key(1262, 'CMSC 12', 'A', 'LEC')], ['SYNTHETIC LECTURER']);
  assert(!JSON.stringify(bgStore).includes('private-user-id'));
  assert(!JSON.stringify(bgStore).includes('synthetic-token'), 'the AMIS token is never persisted');
  assert.strictEqual(bgStore.amisClassRefresh.state, 'done');
  assert.strictEqual(bgStore.amisClassMeta.term, '1262');
  assert.strictEqual(bgStore.amisClassMeta.count, 2);

  // A larger first page is a speed optimisation only: if AMIS rejects it, the
  // background retries at the old 10,000-row size.
  bgFetchPages = [[bgRow]];
  bgRejectLargePage = true;
  bgFetchCalls = 0;
  const fallback = await sendBackground({
    type: 'AMIS_INSTRUCTORS_REFRESH', term: 1256, wait: true,
    token: 'Bearer synthetic-token', sessionId: 'session-1',
  }, { url: 'https://amis.uplb.edu.ph/student/enrollment' });
  assert.strictEqual(fallback.ok, true, fallback.error);
  assert.strictEqual(fallback.count, 1);
  assert(bgFetchCalls >= 3, 'a rejected large page is retried at 10,000 rows');
  bgRejectLargePage = false;

  // Two tabs asking for the same term share one background fetch.
  bgFetchPages = [[bgRow]];
  bgFetchCalls = 0;
  const [refreshA, refreshB] = await Promise.all([
    sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1261, wait: true }, { url: 'https://room-tba.uplb.tools/planner' }),
    sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1261, wait: true }, { url: 'https://room-tba.uplb.tools/planner' }),
  ]);
  assert.strictEqual(refreshA.ok, true);
  assert.strictEqual(refreshB.ok, true);
  assert.strictEqual(bgFetchCalls, 2,
    'a simultaneous refresh reuses the in-flight page 1 + speculative page 2 fetch');

  // A newer term aborts the older fetch instead of letting it overwrite the cache.
  bgFetchPages = [[bgRow]];
  const slower = sendBackground({
    type: 'AMIS_INSTRUCTORS_REFRESH', term: 1258, wait: true,
    token: 'Bearer synthetic-token', sessionId: '',
  }, { url: 'https://amis.uplb.edu.ph/student/enrollment' });
  await new Promise(resolve => setTimeout(resolve, 1));
  const newer = sendBackground({
    type: 'AMIS_INSTRUCTORS_REFRESH', term: 1257, wait: true,
    token: 'Bearer synthetic-token', sessionId: '',
  }, { url: 'https://amis.uplb.edu.ph/student/enrollment' });
  const [slowerResult, newerResult] = await Promise.all([slower, newer]);
  assert.strictEqual(slowerResult.ok, false);
  assert(/replaced/.test(slowerResult.error), 'the older refresh reports that it was replaced');
  assert.strictEqual(newerResult.ok, true);
  assert.strictEqual(String(bgStore.amisInstructors.term), '1257', 'the newest term owns the cache');

  // A planner with a cache does not wait for the network.
  bgFetchPages = [[bgRow]];
  bgFetchCalls = 0;
  const early = await sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1260, wait: false },
    { url: 'https://room-tba.uplb.tools/planner' });
  assert.strictEqual(early.ok, true);
  assert.strictEqual(early.pending, true);
  for (let i = 0; i < 200
    && (String(bgStore.amisInstructors?.term) !== '1260' || bgStore.amisClassRefresh?.state !== 'done'); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.strictEqual(bgStore.amisClassRefresh.state, 'done');
  assert.strictEqual(String(bgStore.amisInstructors.term), '1260');
  const fetchCountBeforeReuse = bgFetchCalls;
  const reused = await sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1260, wait: false },
    { url: 'https://room-tba.uplb.tools/planner' });
  assert.strictEqual(reused.reused, true);
  assert.strictEqual(bgFetchCalls, fetchCountBeforeReuse, 'a just-finished refresh is reused instead of downloaded again');

  // A failed refresh keeps the last good cache.
  bgStore.amisInstructors = { term: '1262', fetchedAt: 1, names: {}, classes: [{ section: 'OLD' }] };
  bgFetchToken = 'Bearer expired';
  bgFetchStatus = 401;
  const denied = await sendBackground({
    type: 'AMIS_INSTRUCTORS_REFRESH', term: 1259, wait: true,
    token: 'Bearer expired', sessionId: '',
  }, { url: 'https://amis.uplb.edu.ph/student/enrollment' });
  assert.strictEqual(denied.ok, false);
  assert.strictEqual(bgStore.amisInstructors.classes[0].section, 'OLD');
  bgFetchStatus = 200;

  // Logging out clears the remembered AMIS session.
  await sendBackground({ type: 'AMIS_CLASS_CREDENTIALS', token: '' }, { url: 'https://amis.uplb.edu.ph/student/enrollment' });
  bgFetchCalls = 0;
  const noSession = await sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1263, wait: true },
    { url: 'https://room-tba.uplb.tools/planner' });
  assert.strictEqual(noSession.ok, false);
  assert.strictEqual(bgFetchCalls, 0);
  // After a worker restart, the planner can borrow a token from an open AMIS tab.
  bgTabs = [{ id: 7, active: true, url: 'https://amis.uplb.edu.ph/student/enrollment' }];
  bgTabMessages = { 7: message => (message.type === 'AMIS_CLASS_CREDENTIALS'
    ? { ok: true, token: 'Bearer tab-token', sessionId: 'tab-session' } : null) };
  bgFetchToken = 'Bearer tab-token';
  bgFetchPages = [[bgRow]];
  const viaTab = await sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1256, wait: true },
    { url: 'https://room-tba.uplb.tools/planner' });
  assert.strictEqual(viaTab.ok, true);
  assert.strictEqual(String(bgStore.amisInstructors.term), '1256');
  bgTabs = [];
  bgTabMessages = {};
  assert.deepStrictEqual(await sendBackground({ type: 'AMIS_INSTRUCTORS_REFRESH', term: 1262 },
    { url: 'https://evil.example' }), { rejected: true });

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
