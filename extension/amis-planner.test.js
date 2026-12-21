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
  // Room TBA's live AMIS overlay reads raw top-level field names. Posting the
  // compact cache row directly made it reject every row and fall back to its
  // stale class DB (CMSC 173 F instead of the live EF sections).
  const adaptedLive = p.data.roomTbaLiveRows([p.data.offering({
    ...row, id: 7, term_id: 1262, course: { course_code: 'CMSC 12', title: 'Programming' },
    class_dates: [{ date: 'TTh', start_time: '7:00AM', end_time: '10:00AM', faculty: faculty('SYNTHETIC TEACHER') }],
    parent: {
      id: 1, section: 'A', type: 'LEC', term_id: 1262, facility_id: 'ICSMH',
      class_dates: [{ date: 'M', start_time: '7:00AM', end_time: '10:00AM', faculty: faculty('SYNTHETIC LECTURER') }],
      faculties: [faculty('SYNTHETIC LECTURER')],
    },
  })], 1262);
  assert.strictEqual(adaptedLive.length, 1, 'compact cache rows adapt to Room TBA live rows');
  assert.strictEqual(adaptedLive[0].course_code, 'CMSC 12');
  assert.strictEqual(adaptedLive[0].courseCode, 'CMSC 12');
  assert.strictEqual(adaptedLive[0].course?.title, 'Programming');
  assert.strictEqual(adaptedLive[0].course_title, 'Programming');
  assert.strictEqual(adaptedLive[0].term_id, 1262);
  assert.strictEqual(adaptedLive[0].parent?.course_code, 'CMSC 12');
  assert.strictEqual(adaptedLive[0].parent?.section, 'A');
  assert.strictEqual(adaptedLive[0].parent?.class_dates?.[0]?.date, 'M');
  assert.strictEqual(adaptedLive[0].class_dates?.[0]?.date, 'TTh');
  assert(!/SYNTHETIC|private-user-id|faculties|formatted_name/.test(JSON.stringify(adaptedLive)),
    'live rows keep the no-faculty privacy boundary');

  // Room TBA's deployed parentLectureSection only links hyphenated children,
  // compact labs ending in L, and trailing R. Across the whole term it leaves
  // compact CPT children (ABE 52 B1C/B2C, FPPS 183 CD11C) and multi-digit
  // lecture recits (DEVC 30 UV11R under UV1) as standalone offerings. The
  // adapter inserts a dash for exactly those conjoined children so Room TBA
  // groups the lecture + component like CMSC 173's EF + EF-5L.
  const aliasFixture = [
    { term_id: 1262, id: 1, course: { course_code: 'ABE 52', title: 'Agricultural Structures I' },
      section: 'B', type: 'LEC', class_dates: [{ date: 'WF', start_time: '9:00 AM', end_time: '10:00 AM' }] },
    { term_id: 1262, id: 2, course: { course_code: 'ABE 52', title: 'Agricultural Structures I' },
      section: 'B1C', type: 'CPT', parent: { section: 'B', type: 'LEC', term_id: 1262 },
      class_dates: [{ date: 'T', start_time: '1:00 PM', end_time: '4:00 PM' }] },
    { term_id: 1262, id: 3, course: { course_code: 'ABE 52', title: 'Agricultural Structures I' },
      section: 'B2C', type: 'CPT', parent: { section: 'B', type: 'LEC', term_id: 1262 },
      class_dates: [{ date: 'Th', start_time: '1:00 PM', end_time: '4:00 PM' }] },
    { term_id: 1262, id: 4, course: { course_code: 'FPPS 183', title: 'Policy Analysis' },
      section: 'CD1', type: 'LEC', class_dates: [] },
    { term_id: 1262, id: 5, course: { course_code: 'FPPS 183', title: 'Policy Analysis' },
      section: 'CD11C', type: 'CPT', parent: { section: 'CD1', type: 'LEC', term_id: 1262 },
      class_dates: [] },
    { term_id: 1262, id: 6, course: { course_code: 'DEVC 30', title: 'Development Communication' },
      section: 'UV1', type: 'LEC', class_dates: [] },
    { term_id: 1262, id: 7, course: { course_code: 'DEVC 30', title: 'Development Communication' },
      section: 'UV11R', type: 'RCT', parent: { section: 'UV1', type: 'LEC', term_id: 1262 },
      class_dates: [] },
    { term_id: 1262, id: 8, course: { course_code: 'ABSE 162', title: 'Agri-Biosystems Engineering' },
      section: 'V1C', type: 'CPT', parent: { section: 'V', type: 'LEC', term_id: 1262 },
      class_dates: [] },
    { term_id: 1262, id: 9, course: { course_code: 'ABE 53', title: 'Agricultural Structures II' },
      section: 'AB', type: 'LEC', class_dates: [] },
    { term_id: 1262, id: 10, course: { course_code: 'ABE 53', title: 'Agricultural Structures II' },
      section: 'AB1L', type: 'LAB', parent: { section: 'AB', type: 'LEC', term_id: 1262 },
      class_dates: [] },
    { term_id: 1262, id: 11, course: { course_code: 'CMSC 173', title: 'Human-Computer Interaction' },
      section: 'EF', type: 'LEC', class_dates: [] },
    { term_id: 1262, id: 12, course: { course_code: 'CMSC 173', title: 'Human-Computer Interaction' },
      section: 'EF-5L', type: 'LAB', parent: { section: 'EF', type: 'LEC', term_id: 1262 },
      class_dates: [] },
    { term_id: 1262, id: 13, course: { course_code: 'CHEM 18.1', title: 'Chemistry Laboratory' },
      section: '1L', type: 'LAB', class_dates: [] },
    { term_id: 1262, id: 14, course: { course_code: 'FBS 240', title: 'Phytopathological Methods' },
      section: 'TBA', type: 'LEC', class_dates: [] },
    { term_id: 1262, id: 15, course: { course_code: 'FBS 240', title: 'Phytopathological Methods' },
      section: 'TBA1', type: 'LAB', parent: { section: 'TBA', type: 'LEC', term_id: 1262 },
      class_dates: [] },
    { term_id: 1262, id: 16, course: { course_code: 'VPHY 243', title: 'Advanced Mammalian Physiology' },
      section: 'TBA1', type: 'LEC', class_dates: [] },
    { term_id: 1262, id: 17, course: { course_code: 'VPHY 243', title: 'Advanced Mammalian Physiology' },
      section: 'TBA', type: 'LAB', parent: { section: 'TBA1', type: 'LEC', term_id: 1262 },
      class_dates: [] },
    { term_id: 1262, id: 18, course: { course_code: 'CHEM 192', title: 'Chemical Information' },
      section: 'EF1', type: 'LEC', class_dates: [] },
    { term_id: 1262, id: 19, course: { course_code: 'CHEM 192', title: 'Chemical Information' },
      section: 'EF1L', type: 'LAB', parent: { section: 'EF1', type: 'LEC', term_id: 1262 },
      class_dates: [] },
    { term_id: 1262, id: 20, course: { course_code: 'CHEM 192', title: 'Chemical Information' },
      section: 'EF2', type: 'LEC', class_dates: [] },
    { term_id: 1262, id: 21, course: { course_code: 'CHEM 192', title: 'Chemical Information' },
      section: 'EF2L', type: 'LAB', parent: { section: 'EF2', type: 'LEC', term_id: 1262 },
      class_dates: [] },
    { term_id: 1262, id: 22, course: { course_code: 'BMS 302', title: 'Applied Anatomy and Physiology Laboratory' },
      section: 'TBA1L', type: 'LEC', class_dates: [] },
    { term_id: 1262, id: 23, course: { course_code: 'BMS 302', title: 'Applied Anatomy and Physiology Laboratory' },
      section: 'TBA', type: 'LAB', parent: { section: 'TBA1L', type: 'LEC', term_id: 1262 },
      class_dates: [] },
    { term_id: 1262, id: 24, course: { course_code: 'VEPI 226', title: 'Veterinary Informatics' },
      section: 'TB', type: 'LEC', class_dates: [] },
    { term_id: 1262, id: 25, course: { course_code: 'VEPI 226', title: 'Veterinary Informatics' },
      section: 'TBA', type: 'LAB', parent: { section: 'TB', type: 'LEC', term_id: 1262 },
      class_dates: [] },
    { term_id: 1262, id: 26, course: { course_code: 'VMED 311', title: 'Applied Anatomy Equine Foot' },
      section: 'TBA', type: 'LEC', class_dates: [] },
    { term_id: 1262, id: 27, course: { course_code: 'VMED 311', title: 'Applied Anatomy Equine Foot' },
      section: 'TBAL', type: 'LAB', parent: { section: 'TBA', type: 'LEC', term_id: 1262 },
      class_dates: [] },
  ];
  const aliasedLive = p.data.roomTbaLiveRows(aliasFixture, 1262);
  const liveByKey = new Map(aliasedLive.map(row =>
    [`${row.course_code}::${row.section}::${row.type}`, row.section]));
  assert.strictEqual(liveByKey.get('ABE 52::B-1C::CPT'), 'B-1C');
  assert.strictEqual(liveByKey.get('ABE 52::B-2C::CPT'), 'B-2C');
  assert.strictEqual(liveByKey.get('ABE 52::B::LEC'), 'B');
  assert.strictEqual(liveByKey.get('FPPS 183::CD1-1C::CPT'), 'CD1-1C');
  assert.strictEqual(liveByKey.get('DEVC 30::UV1-1R::RCT'), 'UV1-1R');
  assert.strictEqual(liveByKey.get('ABSE 162::V-1C::CPT'), 'V-1C');
  assert.strictEqual(liveByKey.get('ABE 53::AB1L::LAB'), 'AB1L',
    'a compact lab Room TBA already links is not renamed');
  assert.strictEqual(liveByKey.get('CMSC 173::EF-5L::LAB'), 'EF-5L',
    'an already hyphenated lab is not renamed');
  assert.strictEqual(liveByKey.get('CHEM 18.1::1L::LAB'), '1L',
    'a standalone lab course with no lecture is not renamed');
  assert.strictEqual(liveByKey.get('FBS 240::TBA-1L::LAB'), 'TBA-1L',
    'a digits-only TBA1 lab gets a type-letter suffix Room TBA can group');
  assert.strictEqual(liveByKey.get('VPHY 243::TBA1-1L::LAB'), 'TBA1-1L',
    'a reversed TBA lab under lecture TBA1 is grouped with that lecture');
  assert.strictEqual(liveByKey.get('CHEM 192::EF1-1L::LAB'), 'EF1-1L',
    'an activity-letter lab EF1L under lecture EF1 is grouped');
  assert.strictEqual(liveByKey.get('CHEM 192::EF2-1L::LAB'), 'EF2-1L');
  assert.strictEqual(liveByKey.get('BMS 302::TBA1L-1L::LAB'), 'TBA1L-1L');
  assert.strictEqual(liveByKey.get('VEPI 226::TB-1L::LAB'), 'TB-1L');
  assert.strictEqual(liveByKey.get('VMED 311::TBA-1L::LAB'), 'TBA-1L');
  const aliasMap = p.data.roomTbaSectionAliases(aliasFixture, 1262);
  assert.strictEqual(aliasMap.get('1262|ABE 52|B1C'), 'B-1C');
  assert.strictEqual(aliasMap.get('1262|DEVC 30|UV11R'), 'UV1-1R');
  assert.strictEqual(aliasMap.get('1262|FBS 240|TBA1'), 'TBA-1L');
  assert.strictEqual(aliasMap.get('1262|VPHY 243|TBA'), 'TBA1-1L');
  assert.strictEqual(aliasMap.get('1262|CHEM 192|EF1L'), 'EF1-1L');
  assert.strictEqual(aliasMap.get('1262|BMS 302|TBA'), 'TBA1L-1L');
  assert.strictEqual(aliasMap.get('1262|VEPI 226|TBA'), 'TB-1L');
  assert.strictEqual(aliasMap.get('1262|VMED 311|TBAL'), 'TBA-1L');
  assert.strictEqual(aliasMap.originals.get('1262|CHEM 192|EF11L'), 'EF1L');
  assert.strictEqual(aliasMap.originals.get('1262|BMS 302|TBA1L1L'), 'TBA');
  assert.strictEqual(aliasMap.originals.get('1262|VEPI 226|TB1L'), 'TBA');
  assert.strictEqual(aliasMap.originals.get('1262|VMED 311|TBA1L'), 'TBAL');
  assert.strictEqual(aliasMap.originals.get('1262|FBS 240|TBA1L'), 'TBA1');
  assert.strictEqual(aliasMap.originals.get('1262|VPHY 243|TBA11L'), 'TBA');
  assert.strictEqual(aliasMap.size, 12,
    'only conjoined children get dashed/synthetic live aliases');
  assert.strictEqual(p.data.sectionUnit('B-1C'), 'B');
  assert.strictEqual(p.data.sectionUnit('B1C'), 'B');
  assert.strictEqual(p.data.sectionUnit('UV1-1R'), 'UV1');
  assert.strictEqual(p.data.sectionUnit('ST11L'), 'ST1');
  assert.strictEqual(p.data.sectionUnit('1AB2L'), '1AB',
    'lettered section families with a numeric prefix still resolve their lecture');
  for (const numericLab of ['1L', '9L', '10L', '13L', '16L']) {
    assert.strictEqual(p.data.sectionUnit(numericLab), numericLab,
      `numeric-only lab section ${numericLab} (e.g. CHEM 18.1) stays standalone, not a child of lecture 1`);
  }
  assert.strictEqual(p.data.scheduleConflicts([
    { courseCode: 'DEVC 30', sections: ['UV1-1R'] },
    { courseCode: 'ABE 52', sections: ['B-1C'] },
  ], [
    { course: { course_code: 'DEVC 30' }, section: 'UV11R', term_id: 1262,
      class_dates: [{ date: 'T', start_time: '12:00 PM', end_time: '1:00 PM' }] },
    { course: { course_code: 'ABE 52' }, section: 'B1C', term_id: 1262,
      class_dates: [{ date: 'T', start_time: '12:00 PM', end_time: '1:00 PM' }] },
  ], 1262).conflicts.length, 1,
  'a dashed live alias resolves to the original AMIS section timing');

  // Mirror Room TBA's groupClassesByOffering + embedded-parent extraction to
  // prove ABE 52 now renders as B-1C and B-2C offerings with both lecture and
  // CPT components, just like CMSC 173 EF-5L and ABE 53 AB1L.
  function roomTbaGroups(rows) {
    const flat = rows.slice();
    const ids = new Set(flat.map(row => row.id).filter(id => id != null));
    const parents = new Map();
    for (const row of flat) {
      const parent = row.parent;
      if (!parent || !parent.section) continue;
      const pid = parent.id;
      if (pid == null || ids.has(pid) || parents.has(pid)) continue;
      parents.set(pid, { ...parent, course_code: parent.course_code ?? row.course_code, course: parent.course ?? row.course });
    }
    flat.push(...parents.values());
    const norm2 = value => String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();
    const rtbParent = value => {
      const section = norm2(value);
      const hy = section.match(/^(.+)-\d+[A-Z]+$/);
      if (hy?.[1]) return hy[1];
      const lab = section.match(/^(.+)\dL$/);
      if (lab?.[1]) return lab[1];
      if (section.endsWith('R') && section.length > 1) return section.slice(0, -1);
      return null;
    };
    const rtbCandidates = value => {
      const first = rtbParent(value);
      if (!first) return [];
      const stripped = first.replace(/\d+$/, '');
      return stripped && stripped !== first ? [first, stripped] : [first];
    };
    const groups = new Map();
    for (const row of flat) {
      const code = norm2(row.course_code);
      const section = norm2(row.section);
      const key = `${code}::${section}`;
      if (!groups.has(key)) groups.set(key, { key, code, section, rows: [] });
      groups.get(key).rows.push({ code, section, type: norm2(row.type) });
    }
    const linked = new Set();
    for (const group of groups.values()) {
      for (const row of group.rows) {
        let parent = null;
        for (const candidate of rtbCandidates(row.section)) {
          const found = groups.get(`${row.code}::${candidate}`);
          if (found && found !== group) { parent = found; break; }
        }
        if (!parent) continue;
        if (parent.rows.some(item => item.type === 'LEC')) linked.add(parent.key);
      }
    }
    const result = [];
    for (const group of groups.values()) {
      if (linked.has(group.key) && !group.rows.some(item => item.type !== 'LEC')) continue;
      const sections = group.rows.slice();
      for (const row of group.rows) {
        for (const candidate of rtbCandidates(row.section)) {
          const parent = groups.get(`${row.code}::${candidate}`);
          if (!parent || parent === group) continue;
          for (const parentRow of parent.rows) {
            if (parentRow.type !== 'LEC') continue;
            if (!sections.some(item => item.code === parentRow.code && item.section === parentRow.section && item.type === parentRow.type)) {
              sections.unshift(parentRow);
            }
          }
          break;
        }
      }
      result.push({
        key: group.key,
        section: group.section,
        rows: sections.map(item => `${item.section}:${item.type}`),
      });
    }
    return result;
  }
  const groupedLive = roomTbaGroups(aliasedLive);
  assert.deepStrictEqual(
    groupedLive.filter(group => group.key.startsWith('ABE 52::')).map(group => [group.section, group.rows]),
    [
      ['B-1C', ['B:LEC', 'B-1C:CPT']],
      ['B-2C', ['B:LEC', 'B-2C:CPT']],
    ],
    'ABE 52 renders one grouped offering per CPT alternative with its lecture',
  );
  assert.deepStrictEqual(
    groupedLive.filter(group => group.key.startsWith('FPPS 183::')).map(group => [group.section, group.rows]),
    [['CD1-1C', ['CD1:LEC', 'CD1-1C:CPT']]],
  );
  assert.deepStrictEqual(
    groupedLive.filter(group => group.key.startsWith('DEVC 30::')).map(group => [group.section, group.rows]),
    [['UV1-1R', ['UV1:LEC', 'UV1-1R:RCT']]],
  );
  assert.deepStrictEqual(
    groupedLive.filter(group => group.key.startsWith('ABSE 162::')).map(group => [group.section, group.rows]),
    [['V-1C', ['V:LEC', 'V-1C:CPT']]],
    'an embedded parent lecture surfaces with the aliased child',
  );
  assert.deepStrictEqual(
    groupedLive.find(group => group.key === 'ABE 53::AB1L')?.rows,
    ['AB:LEC', 'AB1L:LAB'],
    'already-recognised compact LAB children remain grouped',
  );
  assert.deepStrictEqual(
    groupedLive.find(group => group.key === 'CMSC 173::EF-5L')?.rows,
    ['EF:LEC', 'EF-5L:LAB'],
    'already-hyphenated LAB children remain grouped',
  );
  assert.deepStrictEqual(
    groupedLive.find(group => group.key === 'CHEM 18.1::1L')?.rows,
    ['1L:LAB'],
    'a standalone lab course stays a standalone offering',
  );
  assert.deepStrictEqual(
    groupedLive.filter(group => group.key.startsWith('FBS 240::')).map(group => [group.section, group.rows]),
    [['TBA-1L', ['TBA:LEC', 'TBA-1L:LAB']]],
    'TBA1 groups under its TBA lecture as one LEC+LAB offering',
  );
  assert.deepStrictEqual(
    groupedLive.filter(group => group.key.startsWith('VPHY 243::')).map(group => [group.section, group.rows]),
    [['TBA1-1L', ['TBA1:LEC', 'TBA1-1L:LAB']]],
    'the reversed TBA lab groups under lecture TBA1',
  );
  assert.deepStrictEqual(
    groupedLive.filter(group => group.key.startsWith('CHEM 192::')).map(group => [group.section, group.rows]),
    [
      ['EF1-1L', ['EF1:LEC', 'EF1-1L:LAB']],
      ['EF2-1L', ['EF2:LEC', 'EF2-1L:LAB']],
    ],
    'EF1L/EF2L labs group under numeric lectures EF1/EF2',
  );
  assert.deepStrictEqual(
    groupedLive.filter(group => group.key.startsWith('BMS 302::')).map(group => [group.section, group.rows]),
    [['TBA1L-1L', ['TBA1L:LEC', 'TBA1L-1L:LAB']]],
  );
  assert.deepStrictEqual(
    groupedLive.filter(group => group.key.startsWith('VEPI 226::')).map(group => [group.section, group.rows]),
    [['TB-1L', ['TB:LEC', 'TB-1L:LAB']]],
  );
  assert.deepStrictEqual(
    groupedLive.filter(group => group.key.startsWith('VMED 311::')).map(group => [group.section, group.rows]),
    [['TBA-1L', ['TBA:LEC', 'TBA-1L:LAB']]],
  );
  // Room TBA's PlannerGrid creates drag ghosts from alternatives and skips
  // LEC rows only when their offering has a distinguishing non-LEC component.
  // No lecture-only group may survive alongside these lab/CPT offerings, or
  // its lecture appears as a stray dashed ghost box over the planned lecture.
  for (const code of ['ABE 52', 'FPPS 183', 'DEVC 30', 'ABSE 162', 'ABE 53', 'CMSC 173',
    'FBS 240', 'VPHY 243', 'CHEM 192', 'BMS 302', 'VEPI 226', 'VMED 311']) {
    const courseGroups = groupedLive.filter(group => group.key.startsWith(`${code}::`));
    assert(courseGroups.length > 0, `${code} has grouped offerings`);
    assert(courseGroups.every(group => group.rows.some(row => !row.endsWith(':LEC'))),
      `${code} has no standalone lecture drag-ghost offering`);
  }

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
  // Room TBA's refreshActivePlan rewrites schedule/room/title and toggles
  // stale flags without changing which sections are planned. That metadata
  // refresh must not look like an undoable user edit (or raise "Schedule
  // updated" on every load).
  const planAMeta = JSON.stringify({
    plans: [{ id: 'p1', termId: '1262', sections: [{
      courseCode: 'CMSC 12', section: 'A', type: 'LEC',
      schedule: ['MW 7:00AM-8:00AM'], roomCode: 'REFRESHED ROOM', stale: true,
    }] }],
    activePlanIdByTerm: { 1262: 'p1' },
  });
  store.set('room-tba-planner', planAMeta);
  historyAnimation();
  assert.strictEqual(historyContext.gradeSimHistoryInfo().undo.length, 0,
    'a metadata-only plan refresh creates no phantom undo entry');
  assert.strictEqual(historyContext.gradeSimHistoryInfo().last, planAMeta,
    'history silently follows the refreshed section metadata');
  store.set('room-tba-planner', planA);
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

  // With the page-world store bridge present, Undo/Redo hydrate the live
  // planner store synchronously through gradesim:planner-plan, so no reload or
  // loading-grid fallback runs.
  const pageBridgeStore = new Map([['room-tba-planner', planA]]);
  let pageBridgeAnimation, pageBridgeKeydown, pageBridgeReloads = 0, pageBridgeTick = 0;
  const pageBridgeEvents = [];
  const pageBridgeContext = vm.createContext({
    document: {
      createElement: element,
      documentElement: {
        dataset: {},
        getAttribute(name) {
          if (name === 'data-gradesim-roomtba-plan-sync') return '1';
          if (name === 'data-gradesim-roomtba-plan-sync-tick') return String(pageBridgeTick);
          return null;
        },
      },
      querySelector: selector => (selector === '[data-amis-connect]' ? { dataset: { term: '1262' } } : null),
      querySelectorAll: () => [],
      addEventListener: (type, callback) => { if (type === 'keydown') pageBridgeKeydown = callback; },
    },
    localStorage: { getItem: key => pageBridgeStore.get(key) ?? null, setItem: (key, value) => pageBridgeStore.set(key, value) },
    dispatchEvent: event => {
      if (event?.type === 'gradesim:planner-plan') pageBridgeEvents.push(event.type);
      pageBridgeTick += 1;
      return true;
    },
    Event: class { constructor(type) { this.type = type; } },
    location: { origin: 'https://room-tba.uplb.tools', reload: () => { pageBridgeReloads += 1; } },
    requestAnimationFrame: callback => { pageBridgeAnimation = callback; },
    setTimeout: callback => { callback(); return 0; },
    setInterval() {},
    MutationObserver: class { observe() {} },
    chrome: { storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } } },
  });
  vm.runInContext(source('amis-data'), pageBridgeContext);
  vm.runInContext(source('room-tba'), pageBridgeContext);
  await new Promise(resolve => setTimeout(resolve, 0));
  pageBridgeStore.set('room-tba-planner', planA);
  pageBridgeAnimation();
  pageBridgeStore.set('room-tba-planner', planB);
  pageBridgeAnimation();
  const pageBridgePress = (key, extra = {}) => pageBridgeKeydown({
    key, ctrlKey: true, preventDefault() {}, stopPropagation() {}, ...extra,
  });
  pageBridgePress('z', { target: { tagName: 'DIV' } });
  assert.strictEqual(pageBridgeStore.get('room-tba-planner'), planA,
    'Ctrl+Z restores the previous snapshot immediately');
  assert.strictEqual(pageBridgeReloads, 0,
    'Undo uses the in-place planner store bridge without reloading the frame');
  assert.deepStrictEqual(pageBridgeEvents, ['gradesim:planner-plan'],
    'Undo dispatches the in-place planner-plan event synchronously');
  pageBridgePress('y', { target: { tagName: 'DIV' } });
  assert.strictEqual(pageBridgeStore.get('room-tba-planner'), planB,
    'Ctrl+Y reapplies the undone snapshot immediately');
  assert.strictEqual(pageBridgeReloads, 0, 'Redo also stays in place without a reload');
  assert.strictEqual(pageBridgeEvents.length, 2,
    'Redo dispatches one in-place planner-plan event');
  pageBridgePress('z', { target: { tagName: 'INPUT' } });
  assert.strictEqual(pageBridgeEvents.length, 2,
    'Undo/Redo shortcut still ignores typing targets with the bridge active');
  await new Promise(resolve => setTimeout(resolve, 10));

  // A dropped block can lose either half of a CPT offering. The reconcile
  // compares the plan with the AMIS cache and repairs only that unit.
  async function planUnitsContext(sections, {
    classes = null, historyRaw = null, store: existingStore = null, sessionStore: existingSession = null,
    planSync = false,
  } = {}) {
    const store = existingStore || new Map();
    if (!store.has('room-tba-planner')) {
      const plan = JSON.stringify({
        v: 1,
        plans: [{ id: 'p1', termId: '1262', sections }],
        activePlanIdByTerm: { 1262: 'p1' },
      });
      store.set('room-tba-planner', plan);
      store.set('active-term-id', '1262');
    }
    if (historyRaw) store.set('amisPlannerHistory', historyRaw);
    const sessionStore = existingSession || new Map();
    const abe = { course_code: 'ABE 52', title: 'Agricultural Structures I' };
    const cache = {
      term: '1262', fetchedAt: Date.now(), names: {},
      classes: classes || [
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
    let reloadCount = 0;
    const livePosts = [];
    const inPlaceEvents = [];
    const context = vm.createContext({
      document: {
        createElement: element,
        documentElement: { dataset: planSync ? { roomTbaPlanSync: '1' } : {} },
        querySelector: selector => (selector === '[data-amis-connect]' ? { dataset: { term: '1262' } } : null),
        querySelectorAll: () => [],
        addEventListener() {},
      },
      window: { postMessage: (message, origin) => livePosts.push({ data: message, origin }) },
      localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
      sessionStorage: {
        getItem: key => sessionStore.get(key) ?? null,
        setItem: (key, value) => sessionStore.set(key, String(value)),
        removeItem: key => sessionStore.delete(key),
      },
      location: { origin: 'https://room-tba.uplb.tools', reload: () => { reloadCount += 1; } },
      Event: class { constructor(type) { this.type = type; } },
      dispatchEvent: event => { inPlaceEvents.push(event?.type); return true; },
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
    return {
      context,
      plan: () => JSON.parse(store.get('room-tba-planner')),
      store,
      sessionStore,
      reloads: () => reloadCount,
      livePosts,
      inPlaceEvents,
    };
  }

  let unitRun = await planUnitsContext([
    { courseCode: 'ABE 52', section: 'B2C', type: 'CPT', schedule: ['Th 1:00PM-4:00PM'] },
  ]);
  assert.strictEqual(await unitRun.context.gradeSimEnsurePlanUnits(), true);
  let unitSections = unitRun.plan().plans[0].sections.map(section => `${section.section}:${section.type}`);
  assert(unitSections.includes('B:LEC') && unitSections.includes('B-2C:CPT'),
    'a CPT without its lecture gets the AMIS lecture added and uses Room TBA dashed alias');

  unitRun = await planUnitsContext([
    { courseCode: 'ABE 52', section: 'B', type: 'LEC', schedule: ['WF 9:00AM-10:00AM'] },
  ]);
  assert.strictEqual(await unitRun.context.gradeSimEnsurePlanUnits(), true);
  unitSections = unitRun.plan().plans[0].sections.map(section => `${section.section}:${section.type}`);
  assert(unitSections.includes('B:LEC') && unitSections.includes('B-1C:CPT'),
    'a lecture without its CPT gets an AMIS child added with the Room TBA alias');

  unitRun = await planUnitsContext([
    { courseCode: 'ABE 52', section: 'B', type: 'LEC', schedule: ['WF 9:00AM-10:00AM'] },
    { courseCode: 'ABE 52', section: 'B2C', type: 'CPT', schedule: ['Th 1:00PM-4:00PM'] },
    { courseCode: 'ABE 52', section: 'B1C', type: 'CPT', schedule: ['T 1:00PM-4:00PM'] },
  ]);
  assert.strictEqual(await unitRun.context.gradeSimEnsurePlanUnits(), true);
  unitSections = unitRun.plan().plans[0].sections.map(section => `${section.section}:${section.type}`);
  assert(!unitSections.includes('B-1C:CPT'), 'extra child alternatives are removed, keeping one');
  assert(unitSections.includes('B:LEC') && unitSections.includes('B-2C:CPT'));

  // A plan imported from AMIS enrollment refs before the live payload arrives
  // can have the undashed child marked stale by Room TBA's live refresh.
  // Migrate it to the dashed alias and restore its AMIS schedule.
  unitRun = await planUnitsContext([
    { courseCode: 'ABE 52', section: 'B', type: 'LEC', schedule: ['WF 9:00AM-10:00AM'] },
    { courseCode: 'ABE 52', section: 'B1C', type: 'CPT', schedule: ['TBA'], stale: true },
  ]);
  assert.strictEqual(await unitRun.context.gradeSimEnsurePlanUnits(), true);
  const migratedChild = unitRun.plan().plans[0].sections.find(section => section.section === 'B-1C');
  assert(migratedChild && !migratedChild.stale && migratedChild.schedule.includes('T 1:00 PM-4:00 PM'),
    'a stale undashed CPT child migrates to B-1C and recovers its live AMIS time');
  assert(!unitRun.plan().plans[0].sections.some(section => section.section === 'B1C'),
    'the old undashed section is not left behind as a duplicate');

  // DEVC 30's UV11R recit belongs to UV1, not UV; Room TBA's own regex looks
  // for UV11/UV, so the adapter aliases it to UV1-1R.
  const devc = { course_code: 'DEVC 30', title: 'Development Communication' };
  const devcRun = await planUnitsContext([
    { courseCode: 'DEVC 30', section: 'UV11R', type: 'RCT', schedule: ['TBA'], stale: true },
  ], {
    classes: [
      { term_id: 1262, course: devc, section: 'UV1', type: 'LEC',
        class_dates: [{ date: 'TTh', start_time: '11:00 AM', end_time: '12:00 PM' }],
        facility_id: 'CDC ANNEX1' },
      { term_id: 1262, course: devc, section: 'UV11R', type: 'RCT',
        parent: { section: 'UV1', type: 'LEC', term_id: 1262, facility_id: 'CDC ANNEX1',
          class_dates: [{ date: 'TTh', start_time: '11:00 AM', end_time: '12:00 PM' }] },
        class_dates: [{ date: 'T', start_time: '12:00 PM', end_time: '1:00 PM' }] },
    ],
  });
  assert.strictEqual(await devcRun.context.gradeSimEnsurePlanUnits(), true);
  unitSections = devcRun.plan().plans[0].sections.map(section => `${section.section}:${section.type}`);
  assert(unitSections.includes('UV1:LEC') && unitSections.includes('UV1-1R:RCT'),
    'DEVC 30 UV11R migrates to UV1-1R and keeps its UV1 lecture');
  const abeMapRun = await planUnitsContext([]);
  const mappedAbe = abeMapRun.context.gradeSimCoursesForAmis([
    { courseCode: 'ABE 52', sections: ['B', 'B-2C'], lectureSection: 'B', childSection: 'B-2C' },
  ], 1262);
  assert.deepStrictEqual(Array.from(mappedAbe[0].sections), ['B', 'B2C'],
    'Apply sends the original AMIS section name, not the Room TBA alias');
  assert.strictEqual(mappedAbe[0].childSection, 'B2C');

  // FBS 240's TBA1 LAB has a digits-only child name; Room TBA needs the
  // synthetic TBA-1L alias, while Apply restores TBA1.
  const fbs = { course_code: 'FBS 240', title: 'Phytopathological Methods' };
  const fbsRun = await planUnitsContext([
    { courseCode: 'FBS 240', section: 'TBA1', type: 'LAB', schedule: ['TBA'], stale: true },
  ], {
    classes: [
      { term_id: 1262, course: fbs, section: 'TBA', type: 'LEC', class_dates: [], facility_id: null },
      { term_id: 1262, course: fbs, section: 'TBA1', type: 'LAB',
        parent: { section: 'TBA', type: 'LEC', term_id: 1262 },
        class_dates: [], facility_id: null },
    ],
  });
  assert.strictEqual(await fbsRun.context.gradeSimEnsurePlanUnits(), true);
  unitSections = fbsRun.plan().plans[0].sections.map(section => `${section.section}:${section.type}`);
  assert(unitSections.includes('TBA:LEC') && unitSections.includes('TBA-1L:LAB'),
    'FBS 240 TBA1 migrates to TBA-1L and keeps its TBA lecture');
  const mappedFbs = fbsRun.context.gradeSimCoursesForAmis([
    { courseCode: 'FBS 240', sections: ['TBA', 'TBA-1L'], lectureSection: 'TBA', childSection: 'TBA-1L' },
  ], 1262);
  assert.deepStrictEqual(Array.from(mappedFbs[0].sections), ['TBA', 'TBA1'],
    'Apply maps the synthetic TBA-1L alias back to AMIS TBA1');
  assert.strictEqual(mappedFbs[0].childSection, 'TBA1');

  // CHEM 192's EF1L/EF2L labs are named lecture + activity letter; the live
  // alias EF1-1L groups them under EF1/EF2 and Apply restores EF1L.
  const chem = { course_code: 'CHEM 192', title: 'Chemical Information' };
  const chemRun = await planUnitsContext([
    { courseCode: 'CHEM 192', section: 'EF1', type: 'LEC', schedule: ['M 1:00PM-3:00PM'] },
    { courseCode: 'CHEM 192', section: 'EF1L', type: 'LAB', schedule: ['TBA'], stale: true },
  ], {
    classes: [
      { term_id: 1262, course: chem, section: 'EF1', type: 'LEC',
        class_dates: [{ date: 'M', start_time: '1:00 PM', end_time: '3:00 PM' }] },
      { term_id: 1262, course: chem, section: 'EF1L', type: 'LAB',
        parent: { section: 'EF1', type: 'LEC', term_id: 1262,
          class_dates: [{ date: 'M', start_time: '1:00 PM', end_time: '3:00 PM' }] },
        class_dates: [{ date: 'M', start_time: '4:00 PM', end_time: '7:00 PM' }] },
    ],
  });
  assert.strictEqual(await chemRun.context.gradeSimEnsurePlanUnits(), true);
  unitSections = chemRun.plan().plans[0].sections.map(section => `${section.section}:${section.type}`);
  assert(unitSections.includes('EF1:LEC') && unitSections.includes('EF1-1L:LAB'),
    'CHEM 192 EF1L migrates to EF1-1L and keeps its EF1 lecture');
  const mappedChem = chemRun.context.gradeSimCoursesForAmis([
    { courseCode: 'CHEM 192', sections: ['EF1', 'EF1-1L'], lectureSection: 'EF1', childSection: 'EF1-1L' },
  ], 1262);
  assert.deepStrictEqual(Array.from(mappedChem[0].sections), ['EF1', 'EF1L'],
    'Apply maps EF1-1L back to AMIS EF1L');
  assert.strictEqual(mappedChem[0].childSection, 'EF1L');

  // Room TBA's DB-only first mount can mark an already-aliased child stale
  // before the live overlay arrives. Cleaning that transient flag must not
  // reload the page: reloading resets the live overlay, the next DB-only mount
  // marks it stale again, and the planner reloads forever.
  const cleanupRun = await planUnitsContext([
    { courseCode: 'ABE 52', section: 'B', type: 'LEC', schedule: ['WF 9:00 AM-10:00 AM'] },
    { courseCode: 'ABE 52', section: 'B-1C', type: 'CPT', schedule: ['TBA'], stale: true },
  ]);
  assert.strictEqual(await cleanupRun.context.gradeSimEnsurePlanUnits(), false,
    'an already-aliased stale child is cleaned without a reconcile reload');
  assert.strictEqual(cleanupRun.reloads(), 0,
    'stale alias cleanup never reloads the planner');
  const cleanupChild = cleanupRun.plan().plans[0].sections.find(section =>
    section.section === 'B-1C' && section.type === 'CPT');
  assert(cleanupChild && !cleanupChild.stale
    && cleanupChild.schedule.includes('T 1:00 PM-4:00 PM'),
  'the stale alias recovers its AMIS schedule in place');
  assert(cleanupRun.livePosts.some(post => post.data?.type === 'ROOM_TBA_LIVE_CLASSES'),
    'stale alias cleanup asks Room TBA for the live rows instead of reloading');

  // A second page load with the same migrated plan and another transient
  // stale flag must converge without reloading again.
  const secondLoadPlan = cleanupRun.plan();
  secondLoadPlan.plans[0].sections.find(section =>
    section.section === 'B-1C' && section.type === 'CPT').stale = true;
  cleanupRun.store.set('room-tba-planner', JSON.stringify(secondLoadPlan));
  const secondLoad = await planUnitsContext([], {
    store: cleanupRun.store, sessionStore: cleanupRun.sessionStore,
  });
  assert.strictEqual(await secondLoad.context.gradeSimEnsurePlanUnits(), false);
  assert.strictEqual(secondLoad.reloads(), 0,
    'repeated planner loads with transient stale aliases do not reload again');

  // When Room TBA advertises in-place plan hydration
  // (`data-room-tba-plan-sync="1"`), the same migration inserts instantly via
  // the reactive store event instead of reloading/flashing the frame.
  const inPlaceRun = await planUnitsContext([
    { courseCode: 'ABE 52', section: 'B', type: 'LEC', schedule: ['WF 9:00AM-10:00AM'] },
    { courseCode: 'ABE 52', section: 'B1C', type: 'CPT', schedule: ['TBA'], stale: true },
  ], { planSync: true });
  assert.strictEqual(await inPlaceRun.context.gradeSimEnsurePlanUnits(), true);
  assert.strictEqual(inPlaceRun.reloads(), 0,
    'Room TBA plan-sync capability hydrates the migrated plan without a reload');
  assert(inPlaceRun.inPlaceEvents.includes('gradesim:planner-plan'),
    'the migrated plan is pushed through Room TBA\'s in-place planner event');
  assert(inPlaceRun.plan().plans[0].sections.some(section =>
    section.section === 'B-1C' && section.type === 'CPT' && !section.stale),
  'the in-place migration still writes the aliased CPT to the plan');

  // A legacy undashed alias still migrates with one reload, but if a mount
  // race reverts it to the same pre-migration shape immediately, the reload
  // guard prevents auto-reloading the same resulting plan twice in a row.
  const migrateRun = await planUnitsContext([
    { courseCode: 'ABE 52', section: 'B', type: 'LEC', schedule: ['WF 9:00AM-10:00AM'] },
    { courseCode: 'ABE 52', section: 'B1C', type: 'CPT', schedule: ['TBA'], stale: true },
  ]);
  assert.strictEqual(await migrateRun.context.gradeSimEnsurePlanUnits(), true);
  assert.strictEqual(migrateRun.reloads(), 1,
    'a legacy undashed alias migrates with one reload');
  const revertedPlan = migrateRun.plan();
  const revertedChild = revertedPlan.plans[0].sections.find(section =>
    section.section === 'B-1C' && section.type === 'CPT');
  revertedChild.section = 'B1C';
  revertedChild.schedule = ['TBA'];
  revertedChild.stale = true;
  migrateRun.store.set('room-tba-planner', JSON.stringify(revertedPlan));
  const repeatLoad = await planUnitsContext([], {
    store: migrateRun.store, sessionStore: migrateRun.sessionStore,
  });
  assert.strictEqual(await repeatLoad.context.gradeSimEnsurePlanUnits(), false,
    'the auto-reload guard suppresses a repeat reload for the same resulting plan');
  assert.strictEqual(repeatLoad.reloads(), 0,
    'the same migrated plan is never auto-reloaded twice in a row');

  // Dragging back to a lecture-only plan must restore the previous AMIS lab
  // (EF-5L here), not silently fall back to the first cached lab (EF-1L).
  const cmsc173 = { course_code: 'CMSC 173', title: 'Human-Computer Interaction' };
  const cmsc173Labs = ['EF-1L', 'EF-2L', 'EF-3L', 'EF-4L', 'EF-5L'].map((section, index) => ({
    term_id: 1262, course: cmsc173, section, type: 'LAB',
    parent: {
      id: 173, section: 'EF', type: 'LEC', term_id: 1262, facility_id: 'EAA LH',
      class_dates: [{ date: 'WF', start_time: '2:00 PM', end_time: '3:00 PM' }],
    },
    class_dates: [{ date: 'T', start_time: `${1 + index}:00 PM`, end_time: `${4 + index}:00 PM` }],
  }));
  const priorCmsc173 = {
    v: 1, plans: [{
      id: 'p1', termId: '1262', sections: [
        { courseCode: 'CMSC 173', section: 'EF', type: 'LEC', schedule: ['WF 2:00PM-3:00PM'] },
        { courseCode: 'CMSC 173', section: 'EF-5L', type: 'LAB', schedule: ['Th 2:00PM-5:00PM'] },
      ],
    }], activePlanIdByTerm: { 1262: 'p1' },
  };
  const efHistoryRaw = JSON.stringify({
    undo: [JSON.stringify(priorCmsc173)],
    redo: [],
    last: JSON.stringify({
      v: 1, plans: [{
        id: 'p1', termId: '1262', sections: [
          { courseCode: 'CMSC 173', section: 'EF', type: 'LEC', schedule: ['WF 2:00PM-3:00PM'] },
        ],
      }], activePlanIdByTerm: { 1262: 'p1' },
    }),
  });
  const efRun = await planUnitsContext([
    { courseCode: 'CMSC 173', section: 'EF', type: 'LEC', schedule: ['WF 2:00PM-3:00PM'] },
  ], { classes: cmsc173Labs, historyRaw: efHistoryRaw });
  assert.strictEqual(await efRun.context.gradeSimEnsurePlanUnits(), true);
  const efSections = efRun.plan().plans[0].sections.map(section => `${section.section}:${section.type}`);
  assert(efSections.includes('EF-5L:LAB') && efSections.includes('EF:LEC'),
    'the moved lecture restores the previously chosen AMIS lab');
  assert(!efSections.includes('EF-1L:LAB'),
    'moving a block never defaults back to the first cached lab EF-1L');

  // Deployed Room TBA fetches each planned course separately and combines the
  // rows with Promise.all(...).flatMap(result => result.rows). A prefix pair
  // such as CHEM 32 + CHEM 32.1 therefore duplicates the .1 rows and makes
  // native Svelte drag throw each_key_duplicate. The document_start page hook
  // dedupes the combined result before Svelte groups offerings, so Room TBA's
  // own native drag updates its real planner store (no DOM-only swap).
  const roomPageHook = source('room-tba-page');
  const hookAttrs = new Map();
  const hookDocument = {
    documentElement: { setAttribute(name, value) { hookAttrs.set(name, value); } },
    addEventListener() {},
  };
  const hookContext = vm.createContext({ document: hookDocument });
  vm.runInContext(roomPageHook, hookContext);
  assert.strictEqual(hookAttrs.get('data-gradesim-roomtba-dedupe'), '1',
    'the page hook marks that native prefix-lab drags are deduped');
  const dedupedPlannerRows = JSON.parse(JSON.stringify(vm.runInContext(`
    ([
      { code: 'CHEM 18', ok: true, rows: [
        { termId: 1262, courseCode: 'CHEM 18', section: 'V', type: 'LEC', id: 1 },
        { termId: 1262, courseCode: 'CHEM 18.1', section: '9L', type: 'LAB', id: 2 },
      ] },
      { code: 'CHEM 18.1', ok: true, rows: [
        { termId: 1262, courseCode: 'CHEM 18.1', section: '9L', type: 'LAB', id: 99 },
        { termId: 1262, courseCode: 'CHEM 18.1', section: '13L', type: 'LAB', id: 3 },
      ] },
    ]).flatMap(result => result.rows)
  `, hookContext)));
  assert.deepStrictEqual(dedupedPlannerRows, [
    { termId: 1262, courseCode: 'CHEM 18', section: 'V', type: 'LEC', id: 1 },
    { termId: 1262, courseCode: 'CHEM 18.1', section: '9L', type: 'LAB', id: 2 },
    { termId: 1262, courseCode: 'CHEM 18.1', section: '13L', type: 'LAB', id: 3 },
  ], 'combined planner fetch rows dedupe by term/course/section/type, keeping the first row');
  const distinctCourseRows = JSON.parse(JSON.stringify(vm.runInContext(`
    ([
      { code: 'CHEM 32', ok: true, rows: [{ termId: 1, courseCode: 'CHEM 32', section: 'F', type: 'LEC' }] },
      { code: 'CHEM 32.1', ok: true, rows: [{ termId: 1, courseCode: 'CHEM 32.1', section: 'F', type: 'LAB' }] },
    ]).flatMap(result => result.rows)
  `, hookContext)));
  assert.strictEqual(distinctCourseRows.length, 2,
    'dedupe keeps prefix-related but distinct course codes separate');
  const ordinaryFlatMap = JSON.parse(JSON.stringify(vm.runInContext(`
    [[1], [1]].flatMap(items => items)
  `, hookContext)));
  assert.deepStrictEqual(ordinaryFlatMap, [1, 1],
    'the page hook leaves non-planner flatMap calls untouched');
  vm.runInContext(roomPageHook, hookContext);
  assert.strictEqual(vm.runInContext(`
    ([{ code: 'A', ok: true, rows: [
      { courseCode: 'A', section: '1', type: 'LEC' },
      { courseCode: 'A', section: '1', type: 'LEC' },
    ] }]).flatMap(result => result.rows).length
  `, hookContext), 1, 'the page hook still dedupes after a repeated injection');
  assert.strictEqual(vm.runInContext(`[[1], [1]].flatMap(items => items).length`, hookContext), 2,
    're-running the page hook keeps flatMap idempotent for ordinary arrays');
  for (const browser of ['chrome', 'firefox', 'opera']) {
    const manifest = JSON.parse(fs.readFileSync(`${__dirname}/manifests/manifest.${browser}.json`, 'utf8'));
    const pageHook = (manifest.content_scripts || []).find(entry =>
      Array.isArray(entry.js) && entry.js.includes('room-tba-page.js'));
    assert(pageHook && pageHook.world === 'MAIN'
      && pageHook.run_at === 'document_start'
      && pageHook.all_frames === true
      && Array.isArray(pageHook.matches)
      && pageHook.matches.includes('https://room-tba.uplb.tools/*'),
    `the ${browser} manifest runs the dedupe hook in the page world before planner scripts`);
  }
  assert(fs.readFileSync(`${__dirname}/build.sh`, 'utf8').includes('"$SRC_DIR"/room-tba-page.js'),
    'build.sh copies the page-world dedupe hook');
  assert(/data-gradesim-roomtba-plan-sync/.test(roomPageHook)
    && /gradesim:planner-plan/.test(roomPageHook)
    && /plannerStore\.plans = parsed\.plans/.test(roomPageHook)
    && /persist\.call\(plannerStore\)/.test(roomPageHook)
    && /importLoadedModule/.test(roomPageHook)
    && /script\.textContent = \[/.test(roomPageHook)
    && /loadedModuleUrls/.test(roomPageHook)
    && /isPlannerStore/.test(roomPageHook),
  'the page-world bridge discovers the deployed planner store and hydrates it in place');

  // Overlapping ghosts of different lengths (Thu 7L 7-1, 12L 10-4, 8L 1-7)
  // must be side by side so elementFromPoint can reach every alternative.
  const ghostBodies = { a: { id: 'Thu' }, b: { id: 'Fri' } };
  const ghostNode = (dayKey, top, height, label) => ({
    className: 'planner-ghost',
    hidden: false,
    style: { top: `${top}%`, height: `${height}%`, left: '', width: '' },
    dataset: { ghost: label },
    textContent: label,
    closest(selector) { return selector === '.planner-grid__day-body' ? ghostBodies[dayKey] : null; },
  });
  const ghostNodes = [
    ghostNode('a', 0, 50, '7L'),
    ghostNode('a', 25, 50, '12L'),
    ghostNode('a', 50, 50, '8L'),
    ghostNode('b', 0, 25, '10L'),
  ];
  const ghostDocument = {
    documentElement: { dataset: {} },
    head: { append() {} },
    body: { append() {}, style: {} },
    visibilityState: 'visible',
    querySelector: () => null,
    querySelectorAll: selector => (selector === '.planner-ghost' ? ghostNodes : []),
    getElementById: () => null,
    addEventListener() {},
    createElement: () => ({ style: {}, setAttribute() {}, append() {} }),
  };
  const ghostWindow = { addEventListener() {}, postMessage() {} };
  const ghostContext = vm.createContext({
    document: ghostDocument,
    window: ghostWindow,
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { origin: 'https://room-tba.uplb.tools', reload() {} },
    Event: class { constructor(type) { this.type = type; } },
    dispatchEvent: () => true,
    requestAnimationFrame() {},
    setTimeout: () => 0,
    setInterval: () => 0,
    MutationObserver: class { observe() {} },
    chrome: {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener() {} },
      },
      runtime: {},
    },
  });
  vm.runInContext(source('amis-data'), ghostContext);
  vm.runInContext(source('room-tba'), ghostContext);
  await new Promise(resolve => setTimeout(resolve, 0));
  ghostContext.gradeSimEnhanceRoomTbaGhostLanes();
  const ghostLayout = ghostNodes.map(node => ({
    label: node.dataset.ghost, left: node.style.left, width: node.style.width,
  }));
  assert.deepStrictEqual(ghostLayout, [
    { label: '7L', left: 'calc(0% + 1px)', width: 'calc(50% - 2px)' },
    { label: '12L', left: 'calc(50% + 1px)', width: 'calc(50% - 2px)' },
    { label: '8L', left: 'calc(0% + 1px)', width: 'calc(50% - 2px)' },
    { label: '10L', left: 'calc(0% + 1px)', width: 'calc(100% - 2px)' },
  ], 'overlapping ghost slots are re-laned side by side while separate days stay full width');
  // The fixed Room TBA build caches its own drop rects; only enhance legacy
  // builds whose own hit-testing reads elementFromPoint live.
  for (const node of ghostNodes) { node.style.left = ''; node.style.width = ''; }
  ghostDocument.documentElement.dataset.roomTbaPlanSync = '1';
  ghostContext.gradeSimEnhanceRoomTbaGhostLanes();
  assert(ghostNodes.every(node => node.style.left === '' && node.style.width === ''),
    'plan-sync Room TBA builds keep their own precomputed ghost geometry');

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
  assert(/const historySaved = saveHistory\(\);[\s\S]{0,260}const synced = syncPlannerPlanInPlace\(\);/.test(roomSource)
    && /if \(!synced\) \{[\s\S]{0,320}notifyRoomTbaDragParent\(false, 2500\)[\s\S]{0,200}reloadPlannerForSchedule\(direction === 'undo' \? 'undo' : 'redo'\)/.test(roomSource),
  'undo and redo hydrate the live planner synchronously and only reload as a guarded fallback');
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
  assert(/function resetPlannerWarm\(/.test(plannerSource)
    && /function warmPlannerDialog\(/.test(plannerSource)
    && /void warmPlannerDialog\(\);/.test(plannerSource)
    && /if \(plannerDialogController\) \{\s*plannerDialogController\.show\(\);\s*return;\s*\}/.test(plannerSource)
    && /if \(!dialogEl\.open\) dialogEl\.showModal\(\)/.test(plannerSource),
  'AMIS login detection prewarms the dialog closed and Open planner reveals it synchronously');
  assert(/Loading classes, please wait/.test(plannerSource)
    && /data-gradesim-planner-loader-timer/.test(plannerSource)
    && /data-gradesim-planner-loader-tip/.test(plannerSource)
    && /const AMIS_TIPS = \[/.test(plannerSource)
    && /\.toFixed\(1\)/.test(plannerSource)
    && /loaderTimerId = setInterval\([\s\S]{0,220}\}, 100\)/.test(plannerSource)
    && /loaderTipTimerId = setInterval\([\s\S]{0,220}\}, 2000\)/.test(plannerSource),
  'the planner loading fallback is a red grid with the exact message, stopwatch and rotating AMIS tips');
  assert(/payload\.liveInPlace === true/.test(plannerSource)
    && /function settleLegacyRoomTba\(/.test(plannerSource)
    && /!roomTbaLiveInPlace && dialogEl\.open\) settleLegacyRoomTba\(\)/.test(plannerSource)
    && /syncPlannerLoader\(\);/.test(plannerSource),
  'legacy Room TBA live remounts are covered by the fallback while live-in-place builds clear immediately');
  assert(/function nativeProgramOptions\(/.test(roomSource)
    && /function fallbackProgramOptions\(/.test(roomSource)
    && /function fillOwnProgramSelect\(/.test(roomSource)
    && /if \(!view\.programFallbackReady\)/.test(roomSource),
  'the curriculum mirror fills immediately while Room TBA program options are still loading');
  assert(/const rememberedYear = readSession\(YEAR_SESSION_KEY\) \|\| ''/.test(roomSource)
    && !/const rememberedYear = restoreYear \? readSession\(YEAR_SESSION_KEY\)/.test(roomSource)
    && /const savedYearEntry = savedSchedule\?\.label/.test(roomSource)
    && /for \(const view of connectViews\)[\s\S]{0,500}readSession\(YEAR_SESSION_KEY\)[\s\S]{0,500}rebuildCurriculum\(view, \{ restoreYear: true \}\)/.test(roomSource),
  'the curriculum picker restores the remembered/saved year on first open and every remount instead of flashing the first group and blank selects');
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
  assert(/function roomTbaLiveRow\(/.test(source('amis-data'))
    && /roomTbaLiveRows\(payload\.classes, payload\.term\)/.test(plannerSource)
    && /function queueLiveClassesPost\(/.test(roomSource)
    && /roomTbaLiveRows\(cache\.classes, term\)/.test(roomSource),
    'live AMIS rows are adapted to Room TBA raw fields for embedded and standalone planners');
  assert(/function previousPlanSections\([\s\S]{0,900}for \(const section of planSectionsForCode/.test(roomSource),
    'a moved section checks every undo snapshot before restoring its previous lab');
  assert(/const previousChild = previous\.find\(section => \(normalizeText\(section\.type\) \|\| 'LEC'\) !== 'LEC'/.test(roomSource),
    'the reconcile preference uses the previous lab instead of the first cached lab');
  assert(/function pruneStaleViews\(/.test(roomSource) && /connectViews\.delete\(view\)/.test(roomSource)
    && /view\.curriculumBar\?\.remove/.test(roomSource) && /curriculumHost = null/.test(roomSource)
    && /restoreYearOnNextBind/.test(roomSource)
    && /const restoreYear = autoReload \|\| restoreYearOnNextBind/.test(roomSource),
    'a Room TBA live remount drops stale views and restores the program and curriculum picker');
  assert(/function planStructureSignature\(/.test(roomSource)
    && /planStructureSignature\(current\) === planStructureSignature\(history\.last\)/.test(roomSource),
  'metadata-only Room TBA refreshes create no phantom undo entries');
  assert(/function requestLiveClassesRefresh\(/.test(roomSource)
    && /ROOM_TBA_REFRESH_LIVE_CLASSES/.test(roomSource)
    && /ROOM_TBA_REFRESH_LIVE_CLASSES/.test(plannerSource),
  'transient stale alias cleanup asks for live rows in place instead of reloading');
  assert(/let reload = false;/.test(roomSource) && /RELOAD_GUARD_KEY/.test(roomSource)
    && /planner reload suppressed/.test(roomSource),
  'automatic reconcile and alias migration reloads are bounded against repeat loops');
  assert(/function syncPlannerPlanInPlace\(/.test(roomSource)
    && /roomTbaPlanSync/.test(roomSource)
    && /data-gradesim-roomtba-plan-sync/.test(roomSource)
    && /data-gradesim-roomtba-plan-sync-tick/.test(roomSource)
    && /gradesim:planner-plan/.test(roomSource),
  'Room TBA plan-sync capability (including the deployed page bridge) hydrates plan repairs in place without a frame reload');
  assert(!/function legacyRoomTbaApplyGridSwap\(/.test(roomSource)
    && !/function legacyRoomTbaApplySidebarSwap\(/.test(roomSource)
    && !/gradesim-legacy-drag-ghost/.test(roomSource)
    && /function enhanceRoomTbaGhostLanes\(/.test(roomSource)
    && /gradeSimEnhanceRoomTbaGhostLanes/.test(roomSource)
    && /const cancelStuckRoomTbaDrag = \(\) => \{/.test(roomSource)
    && /'pagehide', cancelStuckRoomTbaDrag/.test(roomSource)
    && /visibilityState === 'hidden'\) cancelStuckRoomTbaDrag/.test(roomSource)
    && /function notifyRoomTbaDragParent\(/.test(roomSource)
    && /ROOM_TBA_LOCAL_SWAP_ACTIVITY/.test(roomSource)
    && /ROOM_TBA_LOCAL_SWAP_ACTIVITY/.test(plannerSource)
    && /function roomTbaLoaderSuppressed\(/.test(plannerSource),
  'native Room TBA lab drags update the real planner store while ghost lanes and the loading-overlay guard stay consistent');
  assert(roomSource.includes('const isCode = text => /^[A-Z]{2,8}\\s*\\d{1,3}(?:\\.\\d{1,2})?[A-Z]?$/.test(text);')
    && plannerSource.includes('\\d{1,3}(?:\\.\\d{1,2})?[A-Z]?')
    && source('planner-schedule').includes('const compactChild = section.match(/^(.+)\\d+[A-Z]+$/);')
    && source('planner-schedule').includes('if (!/[A-Z]/.test(current)) return;'),
  'course-code parsing accepts dotted .1 lab courses and numeric-only lab sections stay standalone');
  assert(/function notifyParentPlannerBusy\(/.test(roomSource)
    && /ROOM_TBA_PLANNER_BUSY/.test(roomSource) && /ROOM_TBA_PLANNER_BUSY/.test(plannerSource)
    && /liveDeferred/.test(plannerSource),
    'live class payloads defer while the embedded planner is generating or refreshing');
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
  assert(plannerSource.includes("const LOGIN_REQUIRED_MESSAGE = 'Log in first before using the planner'")
    && roomSource.includes("const LOGIN_REQUIRED_MESSAGE = 'Log in first before using the planner'")
    && backgroundSource.includes("const LOGIN_REQUIRED_MESSAGE = 'Log in first before using the planner'"),
    'every planner surface shares the exact logged-out message');
  assert(/const AUTH_STORAGE_KEY = 'amisAuthState'/.test(plannerSource)
    && /const AUTH_STORAGE_KEY = 'amisAuthState'/.test(roomSource)
    && /const AMIS_AUTH_STATE_KEY = 'amisAuthState'/.test(backgroundSource),
    'AMIS login state is shared through chrome.storage.local');
  assert(/function amisLoginPageVisible\(/.test(plannerSource)
    && /LOGIN WITH UPMAIL/.test(plannerSource)
    && /function amisLoggedIn\(/.test(plannerSource),
    'a stale token on the AMIS login screen is still detected as logged out');
  assert(/async function resumeApplySchedule[\s\S]{0,900}if \(!amisLoggedIn\(\)\)/.test(plannerSource)
    && /async function abortApplyForLogout\(/.test(plannerSource)
    && /stopApplyHeartbeat\(\)/.test(plannerSource),
    'a logged-out AMIS page aborts resume instead of starting the wait overlay');
  assert(/abort: \(\) => \(!amisLoggedIn\(\) \|\| applySessionLost \? LOGIN_REQUIRED_MESSAGE : null\)/.test(plannerSource)
    && /function checkApplySession\(/.test(plannerSource),
    'the apply wait and automation stop as soon as the AMIS session ends');
  assert(/async function amisApplyAuthCheck\(/.test(backgroundSource)
    && /senderOrigin === AMIS_ORIGIN/.test(backgroundSource)
    && /loggedOut: true/.test(backgroundSource)
    && /AMIS_AUTH_STATE_KEY/.test(backgroundSource),
    'background apply rejects a logged-out AMIS tab or session before navigating');
  assert(/function loginRequired\(/.test(roomSource)
    && /function plannerLocked\(/.test(roomSource)
    && /function setShadowControlsLocked\(/.test(roomSource)
    && /function blockPlannerInteraction\(/.test(roomSource)
    && /plannerLocked\(\) \|\| history\.suspended/.test(roomSource),
    'the planner freezes host and shadow controls when logged out');
  assert(/top:16px;right:16px/.test(roomSource)
    && /transition:opacity \.3s ease,transform \.3s ease/.test(roomSource)
    && /node\.style\.transform = 'translateY\(-8px\)'/.test(roomSource)
    && /plannerToast\(LOGIN_REQUIRED_MESSAGE, 5000, \{ error: true \}\)/.test(roomSource)
    && !/position:fixed;left:16px;bottom:16px/.test(roomSource),
    'planner messages sit in the top-right corner and fade out');
  assert(/#b91c1c/.test(plannerSource) && /top:72px;right:18px/.test(plannerSource)
    && /transition:opacity \.35s ease,transform \.35s ease/.test(plannerSource)
    && /showApplyNotice\(LOGIN_REQUIRED_MESSAGE, true\)/.test(plannerSource),
    'the AMIS login-required notice is red, top-right and auto-fading');
  assert(/view\.applyNotice\.hidden = true/.test(roomSource)
    && /function showApplyNoticeToast\(/.test(roomSource),
    'the planner apply notice also uses the fading top-corner toast');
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
  async function mountDialog(initialStore = {}, { click = true } = {}) {
    const store = JSON.parse(JSON.stringify(initialStore));
    const windowListeners = new Map();
    const storageListeners = [];
    let enrollmentFetches = 0;
    function makeEl(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        children: [],
        attrs: {},
        listeners: {},
        hidden: false,
        open: false,
        removed: false,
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
        remove() { this.removed = true; },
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
      URL, URLSearchParams, AbortSignal, TextEncoder, btoa, setTimeout, clearTimeout,
      setInterval() {}, clearInterval() {},
      localStorage: { getItem: key => key === 'auth._token.local' ? 'Bearer synthetic-token' : null },
      window: {
        addEventListener(type, fn) { (windowListeners.get(type) || windowListeners.set(type, []).get(type)).push(fn); },
        removeEventListener(type, fn) {
          const list = windowListeners.get(type) || [];
          const index = list.indexOf(fn);
          if (index >= 0) list.splice(index, 1);
        },
        dispatchMessage(event) { (windowListeners.get('message') || []).forEach(fn => fn(event)); },
      },
      document: {
        documentElement: docEl,
        createElement(tag) { const el = makeEl(tag); created.push(el); return el; },
      },
      chrome: {
        storage: {
          local: {
            get: async keys => {
              if (Array.isArray(keys)) return Object.fromEntries(keys.map(k => [k, store[k]]));
              return { ...store };
            },
            set: async value => Object.assign(store, value),
            remove: async key => { delete store[key]; },
          },
          onChanged: { addListener: fn => storageListeners.push(fn) },
        },
        runtime: { onMessage: { addListener() {} } },
      },
      fetch: async url => {
        if (String(url).includes('student_enlistment')) {
          enrollmentFetches += 1;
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
    const findDialog = () => created.find(el => el.tagName === 'DIALOG');
    const frames = () => created.filter(el => el.tagName === 'IFRAME');
    if (click) await launcher.click();
    else {
      for (let i = 0; i < 80 && !findDialog(); i++) await new Promise(resolve => setTimeout(resolve, 0));
      assert(findDialog(), 'the logged-in AMIS page prewarms the planner dialog before Open planner is clicked');
    }
    const tabGradeSim = created.find(el => el.id === 'tab-gradesim');
    const tabRoomTba = created.find(el => el.id === 'tab-room-tba');
    const fallback = created.find(el => el.tagName === 'A');
    const dialog = findDialog();
    return {
      store, context, created, launcher, dialog, tabGradeSim, tabRoomTba, fallback, frames,
      enrollmentFetches: () => enrollmentFetches,
      emitStorageChange: changes => storageListeners.forEach(fn => fn(changes, 'local')),
    };
  }

  // Detection abstraction: a logged-in AMIS page prewarms the saved active
  // planner frame in a closed dialog as soon as the content script initializes.
  const prewarm = await mountDialog({
    selectedProgram: 'BSCS',
    enlisted: { 1262: [['CMSC 128', 'AB-1L', 'LEC']] },
  }, { click: false });
  assert.strictEqual(prewarm.dialog.open, false,
    'the prewarmed planner dialog stays closed until Open planner is clicked');
  assert.strictEqual(prewarm.frames().length, 1,
    'only the saved active planner tab is prewarmed; the other tab stays lazy');
  assert.strictEqual(prewarm.frames()[0].src, 'https://gradesim.uplb.tools/amis-planner/');
  const prewarmFrame = prewarm.frames()[0];
  const beforeOpen = {
    created: prewarm.created.length,
    fetches: prewarm.enrollmentFetches(),
  };
  const openPromise = prewarm.launcher.click();
  assert.strictEqual(prewarm.dialog.open, true,
    'Open planner reveals the prewarmed dialog synchronously without awaiting bootstrap');
  await openPromise;
  assert.strictEqual(prewarm.frames().length, 1, 'revealing the warm dialog mounts no second iframe');
  assert.strictEqual(prewarm.frames()[0], prewarmFrame, 'the already-loaded planner frame is reused');
  assert.strictEqual(prewarm.created.filter(el => el.tagName === 'DIALOG').length, 1);
  assert.strictEqual(prewarm.enrollmentFetches(), beforeOpen.fetches,
    'Open planner does not re-run the enrollment bootstrap');
  assert.strictEqual(prewarm.created.length, beforeOpen.created,
    'revealing the prewarmed dialog creates no extra DOM nodes');

  // Fallback red-grid loader: if the user opens before the prewarmed iframe is
  // ready, the dialog shows the same red grid, exact message, timer and tips
  // instead of a blank/loading iframe; it clears as soon as READY arrives.
  const prewarmLoader = prewarm.created.find(el => el.attrs?.['data-gradesim-planner-loader'] === 'true');
  const prewarmLoaderMessage = prewarm.created.find(el =>
    el.attrs?.['data-gradesim-planner-loader-message'] === 'true');
  const prewarmLoaderTimer = prewarm.created.find(el =>
    el.attrs?.['data-gradesim-planner-loader-timer'] === 'true');
  const prewarmLoaderTip = prewarm.created.find(el =>
    el.attrs?.['data-gradesim-planner-loader-tip'] === 'true');
  assert(prewarmLoader && prewarmLoader.hidden === false,
    'the red-grid loading fallback covers the active frame until its READY handshake');
  assert.strictEqual(prewarmLoaderMessage?.textContent, 'Loading classes, please wait');
  assert.strictEqual(prewarmLoaderTimer?.textContent, '⏱ 0.0s');
  assert(/^AMIS tip: /.test(prewarmLoaderTip?.textContent || ''),
    'the planner loading fallback starts with an AMIS tip');
  prewarm.context.window.dispatchMessage({
    origin: 'https://gradesim.uplb.tools',
    source: prewarmFrame.contentWindow,
    data: { type: 'GRADESIM_PLANNER_READY' },
  });
  assert.strictEqual(prewarmLoader.hidden, true,
    'the loading fallback clears immediately when the active planner reports READY');
  prewarm.dialog.close();
  const reopenPromise = prewarm.launcher.click();
  assert.strictEqual(prewarm.dialog.open, true);
  await reopenPromise;
  assert.strictEqual(prewarmLoader.hidden, true,
    'reopening an already-ready planner neither reloads the iframe nor shows the loader');
  assert.strictEqual(prewarm.frames().length, 1);
  assert.strictEqual(prewarm.frames()[0], prewarmFrame);
  assert.strictEqual(prewarm.created.length, beforeOpen.created);

  // The saved Class schedule tab is prewarmed in the background too, and its
  // READY/live handshake completes before the dialog is opened.
  const prewarmRoom = await mountDialog({ amisPlannerTab: 'room-tba', selectedProgram: 'BSCS' }, { click: false });
  assert.strictEqual(prewarmRoom.dialog.open, false);
  assert.strictEqual(prewarmRoom.frames().length, 1);
  const prewarmRoomFrame = prewarmRoom.frames()[0];
  const prewarmRoomUrl = new URL(prewarmRoomFrame.src);
  assert.strictEqual(prewarmRoomUrl.origin + prewarmRoomUrl.pathname, 'https://room-tba.uplb.tools/amis-planner');
  assert.strictEqual(prewarmRoomUrl.searchParams.get('term'), '1262');
  assert.strictEqual(prewarmRoomUrl.searchParams.get('plan'), null);
  // A background storage refresh that finishes before the first click updates
  // the still-hidden Room TBA frame with the freshly stored AMIS refs.
  prewarmRoom.emitStorageChange({
    enlisted: { newValue: { 1262: [['CMSC 128', 'AB-1L', 'LEC']] } },
  });
  const refreshedPrewarmUrl = new URL(prewarmRoomFrame.src);
  assert(refreshedPrewarmUrl.searchParams.get('plan'),
    'the hidden prewarmed Room TBA frame reloads with newly stored enlisted refs');
  assert.strictEqual(prewarmRoom.frames().length, 1);
  prewarmRoom.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: prewarmRoomFrame.contentWindow,
    data: { type: 'ROOM_TBA_PLANNER_READY', liveInPlace: true },
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert(prewarmRoomFrame.posted.some(entry => entry.data.type === 'ROOM_TBA_LIVE_CLASSES'),
    'the hidden prewarmed Room TBA frame receives live classes before it is shown');
  const roomOpen = prewarmRoom.launcher.click();
  assert.strictEqual(prewarmRoom.dialog.open, true);
  await roomOpen;
  assert.strictEqual(prewarmRoom.frames().length, 1);
  assert.strictEqual(prewarmRoom.frames()[0], prewarmRoomFrame);
  const prewarmRoomLoader = prewarmRoom.created.find(el =>
    el.attrs?.['data-gradesim-planner-loader'] === 'true');
  assert.strictEqual(prewarmRoomLoader?.hidden, true,
    'a live-in-place Room TBA READY clears the loading fallback immediately');

  // Legacy Room TBA remounts on live classes; hold the fallback through the
  // short remount transition then clear it.
  const legacyRoom = await mountDialog({ amisPlannerTab: 'room-tba', selectedProgram: 'BSCS' }, { click: false });
  const legacyRoomFrame = legacyRoom.frames()[0];
  legacyRoom.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: legacyRoomFrame.contentWindow,
    data: { type: 'ROOM_TBA_PLANNER_READY' },
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  const legacyOpen = legacyRoom.launcher.click();
  assert.strictEqual(legacyRoom.dialog.open, true);
  await legacyOpen;
  const legacyLoader = legacyRoom.created.find(el =>
    el.attrs?.['data-gradesim-planner-loader'] === 'true');
  assert.strictEqual(legacyLoader?.hidden, false,
    'legacy Room TBA keeps the red-grid fallback covered through its live remount');
  await new Promise(resolve => setTimeout(resolve, 620));
  assert.strictEqual(legacyLoader?.hidden, true,
    'the legacy Room TBA fallback clears after the remount settles');

  // A local lab drag/swap must never be covered by the red-grid
  // "Loading classes, please wait..." loader, even if a background frame load
  // races in during the active drag or post-drop cooldown.
  const guardedRoom = await mountDialog(
    { amisPlannerTab: 'room-tba', selectedProgram: 'BSCS' },
    { click: false },
  );
  const guardedFrame = guardedRoom.frames()[0];
  guardedRoom.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: guardedFrame.contentWindow,
    data: { type: 'ROOM_TBA_PLANNER_READY', liveInPlace: true },
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  await guardedRoom.launcher.click();
  const guardedLoader = guardedRoom.created.find(el =>
    el.attrs?.['data-gradesim-planner-loader'] === 'true');
  assert.strictEqual(guardedLoader?.hidden, true,
    'the opened Room TBA frame starts ready without the loading overlay');
  guardedRoom.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: guardedFrame.contentWindow,
    data: { type: 'ROOM_TBA_LOCAL_SWAP_ACTIVITY', active: true, cooldownMs: 0, at: Date.now() },
  });
  for (const listener of guardedFrame.listeners?.load || []) listener();
  assert.strictEqual(guardedLoader?.hidden, true,
    'the loading overlay stays hidden while a lab drag is active even if a frame load races in');
  guardedRoom.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: guardedFrame.contentWindow,
    data: { type: 'ROOM_TBA_LOCAL_SWAP_ACTIVITY', active: false, cooldownMs: 90, at: Date.now() },
  });
  assert.strictEqual(guardedLoader?.hidden, true,
    'the loading overlay stays hidden during the post-drop cooldown');
  await new Promise(resolve => setTimeout(resolve, 140));
  assert.strictEqual(guardedLoader?.hidden, false,
    'the loading overlay only returns after the cooldown if the active frame is genuinely not ready');
  guardedRoom.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: guardedFrame.contentWindow,
    data: { type: 'ROOM_TBA_PLANNER_READY', liveInPlace: true },
  });
  assert.strictEqual(guardedLoader?.hidden, true);
  guardedRoom.dialog.close();

  // Logout destroys the hidden prewarmed frames; logging back in prewarms a
  // fresh dialog for the new AMIS session instead of reusing the old one.
  prewarm.emitStorageChange({ amisAuthState: { newValue: { loggedIn: false } } });
  for (let i = 0; i < 50 && !prewarm.dialog.removed; i++) await new Promise(resolve => setTimeout(resolve, 0));
  assert.strictEqual(prewarm.dialog.removed, true, 'logging out removes the prewarmed planner dialog');
  assert.strictEqual(prewarm.launcher.hidden, true);
  prewarm.emitStorageChange({ amisAuthState: { newValue: { loggedIn: true } } });
  for (let i = 0; i < 80 && prewarm.created.filter(el => el.tagName === 'DIALOG').length < 2; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  const reloginDialogs = prewarm.created.filter(el => el.tagName === 'DIALOG');
  assert.strictEqual(reloginDialogs.length, 2, 'logging back in prewarms a new planner dialog');
  assert.strictEqual(reloginDialogs[1].open, false, 'the new prewarmed dialog waits for Open planner');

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
  // A planner reload (Undo/Redo, reconcile, alias migration) resets Room
  // TBA's module state; the READY handshake must re-send the same cached
  // live classes even though fetchedAt did not change.
  ui.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: rtbaFrame.contentWindow,
    data: { type: 'ROOM_TBA_PLANNER_READY' },
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  const reposted = rtbaFrame.posted.slice(1).filter(entry => entry.data.type === 'ROOM_TBA_LIVE_CLASSES');
  assert(reposted.length >= 1 && Array.isArray(reposted[0].data.classes),
    'a reloaded Room TBA frame receives the cached live classes again');
  rtbaFrame.posted.splice(1);
  // The frame can also request a live refresh without reloading the page
  // (transient stale alias cleanup on its DB-only first mount).
  rtbaFrame.posted.length = 0;
  ui.context.window.dispatchMessage({
    origin: 'https://room-tba.uplb.tools',
    source: rtbaFrame.contentWindow,
    data: { type: 'ROOM_TBA_REFRESH_LIVE_CLASSES' },
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert(rtbaFrame.posted.length >= 1
    && rtbaFrame.posted.every(entry => entry.data.type === 'ROOM_TBA_LIVE_CLASSES')
    && Array.isArray(rtbaFrame.posted[0].data.classes),
  'a refresh request re-posts the cached live classes without a page reload');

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

  // A logged-out session must never start an apply lock or navigate AMIS.
  const savedApplyState = bgStore.amisApplySchedule;
  delete bgStore.amisApplySchedule;
  bgStore.amisAuthState = { loggedIn: false, checkedAt: Date.now(), reason: 'logged-out' };
  bgTabs = [];
  bgTabMessages = {};
  const blockedApply = await sendBackground({
    type: 'AMIS_APPLY_SCHEDULE',
    payload: {
      term: 1262,
      courses: [{ courseCode: 'CMSC 12', sections: ['A'], lectureSection: 'A' }],
    },
  }, { url: 'https://room-tba.uplb.tools/planner', tab: { id: 1 } });
  assert.deepStrictEqual(plain(blockedApply), {
    ok: false, error: 'Log in first before using the planner', loggedOut: true,
  });
  assert.strictEqual(bgStore.amisApplySchedule, undefined,
    'logged-out apply does not persist an active lock');
  bgTabs = [{ id: 3, url: 'https://amis.uplb.edu.ph/student/enrollment' }];
  bgTabMessages = {
    3: message => (message.type === 'AMIS_CLASS_CREDENTIALS'
      ? { ok: false, error: 'Log in to AMIS, then try again.' } : null),
  };
  delete bgStore.amisAuthState;
  const blockedAmisApply = await sendBackground({
    type: 'AMIS_APPLY_SCHEDULE',
    payload: {
      term: 1262,
      courses: [{ courseCode: 'CMSC 12', sections: ['A'], lectureSection: 'A' }],
    },
  }, {
    url: 'https://amis.uplb.edu.ph/student/enrollment',
    tab: { id: 3, url: 'https://amis.uplb.edu.ph/student/enrollment' },
  });
  assert.deepStrictEqual(plain(blockedAmisApply), {
    ok: false, error: 'Log in first before using the planner', loggedOut: true,
  });
  assert.strictEqual(bgStore.amisApplySchedule, undefined,
    'an AMIS tab without credentials cannot start an apply lock');
  bgTabs = [];
  bgTabMessages = {};
  bgStore.amisApplySchedule = savedApplyState;
  delete bgStore.amisAuthState;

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

  // A logged-out AMIS login page aborts a pending apply immediately and shows
  // the red top-right login message without drawing the wait overlay.
  function authNode(tag) {
    return {
      tagName: String(tag || '').toUpperCase(),
      style: {}, attrs: {}, children: [], listeners: {}, dataset: {},
      hidden: false, disabled: false, open: false, textContent: '', className: '',
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      removeAttribute(k) { delete this.attrs[k]; },
      hasAttribute(k) { return k in this.attrs; },
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.children.push(child); return child; },
      remove() {},
      focus() {},
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
      getClientRects() { return [{ width: 10, height: 10 }]; },
      attachShadow() { return authNode('shadow'); },
    };
  }
  const authStore = {
    amisAuthState: { loggedIn: true, checkedAt: 1 },
    amisApplyHeartbeat: Date.now(),
    amisApplySchedule: {
      active: true, status: 'waiting-for-enrollment', startedAt: Date.now(), term: 1262,
      courses: [{ courseCode: 'CMSC 12', sections: ['A'], lectureSection: 'A' }],
      pendingCourses: [{ courseCode: 'CMSC 12', sections: ['A'], lectureSection: 'A' }],
    },
  };
  const authCreated = [];
  const authLoginButton = authNode('button');
  authLoginButton.textContent = 'Login with UPmail';
  const authBody = authNode('body');
  authBody.textContent = 'Welcome to UPLB AMIS Login with UPmail Version 5.5.6';
  const authContext = {
    URL, URLSearchParams, AbortSignal, TextEncoder, btoa, setTimeout, clearTimeout,
    setInterval: () => 0, clearInterval: () => {},
    localStorage: { getItem: key => key === 'auth._token.local' ? 'Bearer stale-token' : null },
    // The apply can land on /student/enrollment while AMIS renders its login
    // screen there; detection must not rely on the URL path alone.
    location: { origin: 'https://amis.uplb.edu.ph', pathname: '/student/enrollment' },
    document: {
      documentElement: authNode('html'),
      body: authBody,
      createElement(tag) { const node = authNode(tag); authCreated.push(node); return node; },
      querySelectorAll: selector => (selector === 'button,a,[role="button"]' ? [authLoginButton] : []),
      querySelector: () => null,
    },
    window: { addEventListener() {} },
    chrome: {
      storage: {
        local: {
          get: async keys => (Array.isArray(keys) ? Object.fromEntries(keys.map(k => [k, authStore[k]])) : { ...authStore }),
          set: async value => Object.assign(authStore, value),
          remove: async key => { delete authStore[key]; },
        },
        onChanged: { addListener() {} },
      },
      runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }) },
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    console,
  };
  vm.createContext(authContext);
  vm.runInContext(source('amis-data'), authContext);
  vm.runInContext(source('amis-planner'), authContext);
  for (let i = 0; i < 50 && authStore.amisApplySchedule?.active !== false; i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.strictEqual(authStore.amisAuthState?.loggedIn, false,
    'a stale token on the AMIS login page is reported as logged out');
  assert.strictEqual(authStore.amisApplySchedule?.active, false,
    'a pending apply is aborted on the AMIS login page');
  assert.strictEqual(authStore.amisApplySchedule?.status, 'failed');
  assert.strictEqual(authStore.amisApplySchedule?.message, 'Log in first before using the planner');
  assert.strictEqual(authStore.amisApplyNotice?.message, 'Log in first before using the planner');
  assert.strictEqual(authStore.amisApplyNotice?.error, true);
  assert.strictEqual('amisApplyHeartbeat' in authStore, false,
    'the apply heartbeat stops when the login page is detected');
  assert(!authCreated.some(node => node.attrs['data-gradesim-apply-overlay'] === 'true'),
    'no wait overlay is ever drawn over the AMIS login page');
  const authNotice = authCreated.find(node => node.attrs['data-gradesim-apply-notice'] === 'true');
  assert(authNotice, 'the logged-out AMIS notice is rendered');
  assert.strictEqual(authNotice.textContent, 'Log in first before using the planner');
  assert(/background:#b91c1c/.test(authNotice.style.cssText)
    && /top:72px;right:18px/.test(authNotice.style.cssText)
    && /transition:opacity \.35s ease/.test(authNotice.style.cssText),
  'the logged-out AMIS notice is red, top-right and fades');
  const authLauncher = authCreated.find(node => node.textContent === 'Open planner');
  assert(authLauncher && authLauncher.hidden && authLauncher.disabled,
    'the logged-out Open planner launcher is hidden and disabled');
  assert(!authCreated.some(node => node.tagName === 'DIALOG' || node.tagName === 'IFRAME'),
    'the logged-out AMIS login page never prewarms the planner dialog or its frames');

  // Room TBA freezes host controls and shows the same red fading toast.
  const lockHostButton = authNode('button');
  lockHostButton.textContent = 'Planner host button';
  const lockBody = authNode('body');
  const lockDocumentElement = authNode('html');
  let lockRaf = null;
  let lockStorageListener = null;
  const lockStorage = { amisAuthState: { loggedIn: false, checkedAt: 1 } };
  const lockContext = {
    document: {
      documentElement: lockDocumentElement,
      body: lockBody,
      head: authNode('head'),
      createElement: tag => authNode(tag),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: selector => (selector === 'button, input, select, textarea, a' ? [lockHostButton] : []),
      addEventListener() {},
    },
    window: { postMessage() {} },
    location: { origin: 'https://room-tba.uplb.tools', reload() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    localStorage: { getItem: () => null, setItem() {} },
    requestAnimationFrame: callback => { lockRaf = callback; },
    setTimeout, clearTimeout,
    setInterval: () => 0, clearInterval: () => {},
    MutationObserver: class { observe() {} },
    chrome: {
      storage: {
        local: {
          get: async () => lockStorage,
          set: async value => Object.assign(lockStorage, value),
          remove: async key => { delete lockStorage[key]; },
        },
        onChanged: { addListener: fn => { lockStorageListener = fn; } },
      },
      runtime: {},
    },
  };
  vm.createContext(lockContext);
  vm.runInContext(source('amis-data'), lockContext);
  vm.runInContext(source('room-tba'), lockContext);
  await new Promise(resolve => setTimeout(resolve, 10));
  if (lockRaf) lockRaf();
  assert.strictEqual(lockHostButton.disabled, true, 'host planner controls are disabled after logout');
  assert.strictEqual(lockHostButton.getAttribute('aria-disabled'), 'true');
  assert.strictEqual(lockHostButton.style.pointerEvents, 'none');
  const lockToast = lockBody.children.find(node => node.id === 'gradesim-planner-toast');
  assert(lockToast, 'the logged-out planner toast is rendered');
  assert.strictEqual(lockToast.textContent, 'Log in first before using the planner');
  assert(lockToast.style.background === '#b91c1c'
    && /top:16px;right:16px/.test(lockToast.style.cssText)
    && /transition:opacity \.3s ease/.test(lockToast.style.cssText),
  'the planner logged-out toast is red, top-right and fades');
  lockStorage.amisAuthState = { loggedIn: true, checkedAt: 2 };
  lockStorageListener({ amisAuthState: { newValue: lockStorage.amisAuthState } });
  assert.strictEqual(lockHostButton.disabled, false, 'planner controls unlock when AMIS login returns');

  console.log('amis-planner.test.js: extraction, pagination, hidden faculty, account changes, unified tabs, handoff, bridge sync, and failure handling pass');
})().catch(error => { console.error(error); process.exit(1); });
