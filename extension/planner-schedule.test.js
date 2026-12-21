// Tests for the planner schedule builder (2018 BSCS curriculum).
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = name => fs.readFileSync(path.join(__dirname, 'src', name), 'utf8');
const context = vm.createContext({ console, setTimeout, clearTimeout });
vm.runInContext(read('amis-data.js'), context);
vm.runInContext(read('curriculum.js'), context);
vm.runInContext(read('planner-schedule.js'), context);
const planner = context.GradeSimPlannerSchedule;
const plain = value => JSON.parse(JSON.stringify(value));

const lcg = seed => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

const DAYS = ['M', 'T', 'W', 'TH', 'F'];
const row = (code, section, start, end, day, type = 'LEC') => ({
  course: { course_code: code },
  section,
  type,
  term_id: 1262,
  class_dates: [{ date: day, start_time: start, end_time: end }],
});
const titledRow = (code, title, section, start, end, day, type = 'LEC') => ({
  ...row(code, section, start, end, day, type),
  course: { course_code: code, course_title: title },
});

// Two non-overlapping sections per course so a valid schedule always exists and
// randomisation can pick either one.
function classesFor(codes) {
  const rows = [];
  codes.forEach((code, index) => {
    const dayA = DAYS[index % DAYS.length];
    rows.push(row(code, 'A', '7:00 AM', '8:00 AM', dayA));
    rows.push(row(code, 'B', '8:00 AM', '9:00 AM', dayA));
  });
  return rows;
}

// Unique day/time slot per course, so rotation tests can make every candidate
// feasible and detect a forced repeat rather than a genuine conflict.
const clockText = minutes => {
  const hour = Math.floor(minutes / 60);
  const shown = hour % 12 || 12;
  return `${shown}:${String(minutes % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
};
const spacedClassesFor = codes => codes.map((code, index) => {
  const start = (7 + Math.floor(index / DAYS.length)) * 60;
  return row(code, 'A', clockText(start), clockText(start + 50), DAYS[index % DAYS.length]);
});
const literalGroupCodes = group => group.codes.filter(code => {
  const key = String(code).toUpperCase();
  return !/^(GE|ELECTIVE|FE|MAJ)(\s*\d+)?$/.test(key);
});

// 1. Curriculum data matches the sheet.
assert.strictEqual(planner.BSCS_YEARS.length, 11, 'all 2018 BSCS year/sem groups exist');
assert.deepStrictEqual(plain(
  planner.BSCS_YEARS.map(entry => entry.key)),
  ['1-1', '1-2', '2-1', '2-2', '3-1', '3-2', '3-M', '4-1-thesis', '4-2-thesis', '4-1-sp', '4-2-sp'],
);
assert.deepStrictEqual(plain(planner.BSCS_YEARS[0].codes), ['CMSC 12', 'CMSC 56', 'ETHICS 1', 'MATH 27', 'STS 1', 'HK 11']);
assert.deepStrictEqual(plain(
  planner.BSCS_YEARS.find(entry => entry.key === '4-1-thesis').codes),
  ['CMSC 199', 'CMSC 200', 'ENG 10', 'GE', 'ELECTIVE', 'ELECTIVE'],
);
assert.strictEqual(planner.BSCS_YEARS.find(entry => entry.key === '4-2-sp').codes.filter(c => c === 'ELECTIVE').length, 4);
assert.deepStrictEqual(plain(planner.GE_ELECTIVES), [
  'HUM 3', 'KAS 4', 'MATH 10', 'PHILARTS 1', 'PHILO 1', 'PS 21', 'SAS 1',
  'SCIENCE 10', 'SCIENCE 11', 'SOSC 3', 'WIKA 1',
]);
assert(!planner.CURRICULUM_CODES.has('GE'), 'the GE placeholder is not a course code');
assert(!planner.CURRICULUM_CODES.has('ELECTIVE'), 'the ELECTIVE placeholder is not a course code');
assert(!planner.CURRICULUM_CODES.has('HK 13'), 'HK 13 is not an offered subject');
assert(planner.CURRICULUM_CODES.has('HIST 1') && planner.CURRICULUM_CODES.has('KAS 1'), 'either-or slots are expanded');
assert.strictEqual(planner.priorityOf('CMSC 100'), 1, 'majors are placed first');
assert.strictEqual(planner.priorityOf('HUM 3'), 2, 'GE electives come after majors');
assert.strictEqual(planner.priorityOf('HK 12'), 3, 'HK comes last');
assert.strictEqual(planner.priorityOf('NSTP 2'), 3, 'NSTP comes last');

// 2. A first-year schedule resolves every code with no overlap.
const firstYearClasses = classesFor(['CMSC 12', 'CMSC 56', 'ETHICS 1', 'MATH 27', 'STS 1', 'HK 11']);
const firstYear = planner.buildYearSchedule({ yearKey: '1-1', classes: firstYearClasses, rng: lcg(1) });
assert.strictEqual(firstYear.ok, true, firstYear.message);
assert.deepStrictEqual(plain(firstYear.codes).sort(), ['CMSC 12', 'CMSC 56', 'ETHICS 1', 'HK 11', 'MATH 27', 'STS 1']);

// Real overlap check on the generated sections by replaying their AMIS rows.
const rowsByKey = new Map(firstYearClasses.map(item => [`${item.course.course_code}|${item.section}`, item]));
const replayed = firstYear.sections.map(section => ({
  courseCode: section.courseCode,
  meetings: planner.meetingsOf(rowsByKey.get(`${section.courseCode}|${section.section}`)),
}));
assert.deepStrictEqual(plain(planner.conflicts(replayed)), [], 'the generated schedule has no overlapping blocks');
assert(replayed.every(item => item.meetings.length), 'every generated section has a meeting time');

// 2b. A lab/recit without an AMIS `parent` still belongs to its lecture unit.
const labRows = [
  row('CMSC 12', 'A', '9:00 AM', '10:00 AM', 'M'),
  row('CMSC 12', 'A-1L', '10:00 AM', '11:00 AM', 'T', 'LAB'),
];
const labPick = planner.pickFittingSection('CMSC 12', labRows, [], lcg(1));
assert.deepStrictEqual(plain(labPick.map(entry => entry.section)), ['A', 'A-1L'],
  'a lecture and its lab are one offering');
assert.deepStrictEqual(plain(labPick.map(entry => entry.type)), ['LEC', 'LAB']);

// 2b1. AMIS may provide the lecture only inside the lab's `parent` field.
const embeddedParent = [{
  course: { course_code: 'CMSC 100' }, section: 'U-1L', type: 'LAB', term_id: 1262,
  class_dates: [{ date: 'M', start_time: '10:00 AM', end_time: '1:00 PM' }],
  parent: {
    section: 'U', type: 'LEC', term_id: 1262,
    class_dates: [{ date: 'TTh', start_time: '10:00 AM', end_time: '11:00 AM' }],
  },
}];
const embeddedPick = planner.pickFittingSection('CMSC 100', embeddedParent, [], Math.random);
assert(embeddedPick.some(entry => entry.type === 'LEC' && entry.section === 'U'),
  'an embedded parent lecture is included in the offering');
assert(embeddedPick.some(entry => entry.type === 'LAB' && entry.section === 'U-1L'));

// 2b2. One lecture with four lab alternatives must produce one lab per offering,
// never all four at once (the "lab multiplied by 4" case).
const fourLabs = [
  row('CMSC 57', 'A', '7:00 AM', '8:00 AM', 'M'),
  row('CMSC 57', 'A-1L', '1:00 PM', '4:00 PM', 'T', 'LAB'),
  row('CMSC 57', 'A-2L', '10:00 AM', '1:00 PM', 'W', 'LAB'),
  row('CMSC 57', 'A-3L', '1:00 PM', '4:00 PM', 'TH', 'LAB'),
  row('CMSC 57', 'A-4L', '4:00 PM', '7:00 PM', 'TH', 'LAB'),
];
const seenLabs = new Set();
for (let seed = 1; seed <= 24; seed++) {
  const pick = planner.pickFittingSection('CMSC 57', fourLabs, [], lcg(seed));
  assert.strictEqual(pick.filter(entry => entry.type === 'LAB').length, 1,
    'exactly one lab alternative is selected');
  seenLabs.add(pick.find(entry => entry.type === 'LAB').section);
}
assert(seenLabs.size > 1, 'the chosen lab alternative is randomised');
const strictPick = planner.pickFittingSection('CMSC 57', fourLabs, [{ days: ['M'], start: 0, end: 1440 }], lcg(1), { strict: true });
assert.strictEqual(strictPick, null, 'strict fitting never falls back to an overlapping section');

// 2b3. A lecture section that itself carries a lab, plus a child alternative,
// must not duplicate the parent lab into the child offering.
const mixedLabRows = [
  row('CMSC 61', 'A', '8:00 AM', '9:00 AM', 'M'),
  row('CMSC 61', 'A', '10:00 AM', '11:00 AM', 'M', 'LAB'),
  row('CMSC 61', 'A-1L', '12:00 PM', '1:00 PM', 'T', 'LAB'),
];
const mixedLabs = new Set();
for (let attempt = 0; attempt < 80; attempt++) {
  const pick = planner.pickFittingSection('CMSC 61', mixedLabRows, [], Math.random);
  assert.strictEqual(pick.filter(entry => entry.type === 'LAB').length, 1,
    'a parent lab is not duplicated into a child offering');
  mixedLabs.add(pick.find(entry => entry.type === 'LAB').section);
}
assert(mixedLabs.has('A') && mixedLabs.has('A-1L'), 'both the parent lab and child alternative are offered');
assert.strictEqual(planner.pickFittingSection('CMSC 61', mixedLabRows, [], Math.random)
  .filter(entry => entry.type === 'LEC').length, 1, 'the parent lecture is always included');

// 2b4. CPT components follow the same parent rule, including compact names
// (ABE 52 B2C -> B) and multi-digit parents (FPPS 183 CD11C -> CD1).
const cptRows = [
  row('ABE 52', 'B', '9:00 AM', '10:00 AM', 'W'),
  { ...row('ABE 52', 'B1C', '1:00 PM', '4:00 PM', 'T', 'CPT'), parent: { section: 'B', type: 'LEC', term_id: 1262 } },
  { ...row('ABE 52', 'B2C', '1:00 PM', '4:00 PM', 'TH', 'CPT'), parent: { section: 'B', type: 'LEC', term_id: 1262 } },
];
const cptChoices = planner.sectionChoices(cptRows);
assert.deepStrictEqual(plain(cptChoices.map(choice => choice.section)), ['B1C', 'B2C'],
  'each CPT alternative is one child offering, never a standalone CPT');
for (const choice of cptChoices) {
  assert.deepStrictEqual(plain(choice.entries.map(entry => `${entry.section}:${entry.type}`)),
    ['B:LEC', `${choice.section}:CPT`], 'the CPT offering always carries its lecture');
}
const cptPick = planner.pickFittingSection('ABE 52', cptRows, [], lcg(1));
assert.deepStrictEqual(plain(cptPick.map(entry => entry.type)), ['LEC', 'CPT']);
assert.strictEqual(cptPick.find(entry => entry.type === 'LEC').section, 'B');
assert.strictEqual(cptPick.filter(entry => entry.type === 'CPT').length, 1,
  'exactly one CPT alternative is selected with the lecture');
assert.deepStrictEqual(plain(planner.conflicts([
  { courseCode: 'ABE 52', section: 'B', meetings: planner.meetingsOf(cptRows[0]) },
  { courseCode: 'ABE 52', section: 'B2C', meetings: planner.meetingsOf(cptRows[2]) },
])), [], 'a CPT and its lecture are one unit');

const multiDigitRows = [
  row('FPPS 183', 'CD1', '8:00 AM', '9:00 AM', 'M'),
  { ...row('FPPS 183', 'CD11C', '1:00 PM', '4:00 PM', 'T', 'CPT'), parent: { section: 'CD1', type: 'LEC', term_id: 1262 } },
  row('FPPS 183', 'CD2', '8:00 AM', '9:00 AM', 'T'),
  { ...row('FPPS 183', 'CD21C', '1:00 PM', '4:00 PM', 'W', 'CPT'), parent: { section: 'CD2', type: 'LEC', term_id: 1262 } },
];
const multiDigitChoices = planner.sectionChoices(multiDigitRows);
assert.deepStrictEqual(plain(multiDigitChoices.map(choice => choice.section)), ['CD11C', 'CD21C']);
assert.deepStrictEqual(plain(multiDigitChoices.map(choice => choice.entries.map(entry => entry.section))),
  [['CD1', 'CD11C'], ['CD2', 'CD21C']],
  'CD11C belongs to CD1, not to a non-existent CD lecture');

const sameSlot = [{ days: ['M'], start: 480, end: 540 }];
assert.strictEqual(planner.conflicts([
  { courseCode: 'FPPS 183', section: 'CD1', meetings: sameSlot },
  { courseCode: 'FPPS 183', section: 'CD11C', meetings: sameSlot },
]).length, 0, 'CD11C and CD1 are one unit even at the same time');
assert.strictEqual(planner.conflicts([
  { courseCode: 'FPPS 183', section: 'CD11C', meetings: sameSlot },
  { courseCode: 'FPPS 183', section: 'CD21C', meetings: sameSlot },
]).length, 1, 'two different CPT alternatives are different units');

// 2b4b. Compact CPT names also group from the section-name fallback when AMIS
// omits `parent`, and DEVC 30's UV11R recit belongs to UV1 (not UV).
const compactCptRows = [
  row('ABE 52', 'B', '9:00 AM', '10:00 AM', 'W'),
  row('ABE 52', 'B1C', '1:00 PM', '4:00 PM', 'T', 'CPT'),
  row('ABE 52', 'B2C', '1:00 PM', '4:00 PM', 'TH', 'CPT'),
];
const compactCptChoices = planner.sectionChoices(compactCptRows);
assert.deepStrictEqual(plain(compactCptChoices.map(choice => choice.section)), ['B1C', 'B2C']);
assert.deepStrictEqual(plain(compactCptChoices.map(choice => choice.entries.map(entry => entry.section))),
  [['B', 'B1C'], ['B', 'B2C']], 'compact CPT children still carry their lecture without parent metadata');
const devcRecitRows = [
  row('DEVC 30', 'UV1', '11:00 AM', '12:00 PM', 'TTh'),
  row('DEVC 30', 'UV11R', '12:00 PM', '1:00 PM', 'T', 'RCT'),
  row('DEVC 30', 'UV12R', '12:00 PM', '1:00 PM', 'TH', 'RCT'),
  row('DEVC 30', 'UV2', '11:00 AM', '12:00 PM', 'TTh'),
  row('DEVC 30', 'UV21R', '12:00 PM', '1:00 PM', 'T', 'RCT'),
];
const devcChoices = planner.sectionChoices(devcRecitRows);
assert.deepStrictEqual(plain(devcChoices.map(choice => choice.section)), ['UV11R', 'UV12R', 'UV21R']);
assert.deepStrictEqual(plain(devcChoices.map(choice => choice.entries[0].section)),
  ['UV1', 'UV1', 'UV2'], 'UV11R belongs to UV1, not to a missing UV lecture');
assert.deepStrictEqual(plain(planner.conflicts([
  { courseCode: 'DEVC 30', section: 'UV1', meetings: sameSlot },
  { courseCode: 'DEVC 30', section: 'UV11R', meetings: sameSlot },
])), [], 'UV11R and UV1 are one unit');
const tbaLabRows = [
  row('FBS 240', 'TBA', '8:00 AM', '9:00 AM', 'M'),
  { ...row('FBS 240', 'TBA1', '1:00 PM', '4:00 PM', 'T', 'LAB'),
    parent: { section: 'TBA', type: 'LEC', term_id: 1262 } },
];
const tbaLabChoices = planner.sectionChoices(tbaLabRows);
assert.deepStrictEqual(plain(tbaLabChoices.map(choice => choice.section)), ['TBA1'],
  'a TBA1 lab offering groups under its TBA lecture when parent metadata is present');
assert.deepStrictEqual(plain(tbaLabChoices[0].entries.map(entry => `${entry.section}:${entry.type}`)),
  ['TBA:LEC', 'TBA1:LAB'], 'the TBA lecture comes with its TBA1 lab component');
assert.deepStrictEqual(
  plain(planner.sectionChoices(tbaLabRows.map(rowItem => ({ ...rowItem, parent: undefined }))).map(choice => choice.section)),
  ['TBA1'],
  'the TBA1 lab still groups by digits-only lecture prefix without parent metadata',
);
// 2b4c. Activity-letter labs (CHEM 192 EF1L under EF1), reversed placeholder
// labs (BMS 302 TBA under TBA1L), and lecture+letter naming (VEPI 226 TBA
// under TB) must also stay with their lecture without parent metadata.
const chemLabRows = [
  row('CHEM 192', 'EF1', '1:00 PM', '3:00 PM', 'M'),
  row('CHEM 192', 'EF1L', '4:00 PM', '7:00 PM', 'M', 'LAB'),
  row('CHEM 192', 'EF2', '2:00 PM', '4:00 PM', 'W'),
  row('CHEM 192', 'EF2L', '4:00 PM', '7:00 PM', 'W', 'LAB'),
];
const chemLabChoices = planner.sectionChoices(chemLabRows);
assert.deepStrictEqual(plain(chemLabChoices.map(choice => choice.section)), ['EF1L', 'EF2L'],
  'EF1L and EF2L are child offerings, not standalone labs');
assert.deepStrictEqual(plain(chemLabChoices.map(choice => choice.entries[0].section)), ['EF1', 'EF2'],
  'EF1L belongs to lecture EF1 and EF2L belongs to EF2');
assert.deepStrictEqual(plain(planner.conflicts([
  { courseCode: 'CHEM 192', section: 'EF1', meetings: sameSlot },
  { courseCode: 'CHEM 192', section: 'EF1L', meetings: sameSlot },
])), [], 'EF1 and EF1L are one enrollment unit');
const bmsRows = [
  row('BMS 302', 'TBA1L', '8:00 AM', '9:00 AM', 'M'),
  { ...row('BMS 302', 'TBA', '1:00 PM', '4:00 PM', 'T', 'LAB'),
    parent: { section: 'TBA1L', type: 'LEC', term_id: 1262 } },
];
const bmsChoices = planner.sectionChoices(bmsRows);
assert.deepStrictEqual(plain(bmsChoices.map(choice => choice.section)), ['TBA'],
  'BMS 302 TBA lab groups under lecture TBA1L');
assert.deepStrictEqual(plain(bmsChoices[0].entries.map(entry => `${entry.section}:${entry.type}`)),
  ['TBA1L:LEC', 'TBA:LAB']);
const vepiRows = [
  row('VEPI 226', 'TB', '8:00 AM', '9:00 AM', 'M'),
  { ...row('VEPI 226', 'TBA', '1:00 PM', '4:00 PM', 'T', 'LAB'),
    parent: { section: 'TB', type: 'LEC', term_id: 1262 } },
];
const vepiChoices = planner.sectionChoices(vepiRows);
assert.deepStrictEqual(plain(vepiChoices.map(choice => choice.section)), ['TBA'],
  'VEPI 226 TBA lab groups under lecture TB');
assert.deepStrictEqual(plain(vepiChoices[0].entries[0].section), 'TB');
assert.strictEqual(planner.conflicts([
  { courseCode: 'STAT 135', section: 'WX', meetings: sameSlot },
  { courseCode: 'STAT 135', section: 'WX1R', meetings: sameSlot },
]).length, 0, 'WX1R and WX are one unit');

const numericRecitRows = [
  row('STAT 135', 'WX', '8:00 AM', '9:00 AM', 'M'),
  { ...row('STAT 135', 'WX1R', '1:00 PM', '4:00 PM', 'T', 'RCT'), parent: { section: 'WX', type: 'LEC', term_id: 1262 } },
];
const numericRecitChoices = planner.sectionChoices(numericRecitRows);
assert.deepStrictEqual(plain(numericRecitChoices.map(choice => choice.section)), ['WX1R']);
assert.deepStrictEqual(plain(numericRecitChoices[0].entries.map(entry => entry.section)), ['WX', 'WX1R'],
  'a numeric recit such as WX1R still carries its WX lecture');

// 2b5. A numeric lecture alias ("X1") with the same meeting as "X" must not
// become a standalone plan section; Room TBA only offers "X".
const numericAliasRows = [
  row('ENG 10', 'X', '2:30 PM', '4:00 PM', 'TTh'),
  row('ENG 10', 'X1', '2:30 PM', '4:00 PM', 'TTh'),
];
const numericAliasChoices = planner.sectionChoices(numericAliasRows);
assert.deepStrictEqual(plain(numericAliasChoices.map(choice => choice.section)), ['X'],
  'a duplicate numeric lecture alias is dropped in favor of the base section');
const numericAliasBuilt = planner.buildYearSchedule({
  yearKey: '1-1',
  groups: [{ key: '1-1', year: 1, sem: '1', codes: ['ENG 10'], slotInfo: new Map() }],
  classes: numericAliasRows,
  catalog: {},
  term: 1262,
  rng: lcg(1),
  timeBudgetMs: 500,
});
assert(numericAliasBuilt.ok, 'the aliased schedule still builds');
assert.deepStrictEqual(plain(numericAliasBuilt.sections.map(section => section.section)), ['X'],
  'the generated schedule contains X, never its X1 alias');
const distinctNumericRows = [
  row('WIKA 1', 'W', '8:00 AM', '9:00 AM', 'M'),
  row('WIKA 1', 'W1', '10:00 AM', '11:00 AM', 'T'),
];
assert.deepStrictEqual(
  plain(planner.sectionChoices(distinctNumericRows).map(choice => choice.section)),
  ['W'],
  'a numeric lecture alias is dropped even when its echoed meeting differs',
);
const onlyNumericRows = [row('WIKA 1', 'W1', '10:00 AM', '11:00 AM', 'T')];
assert.deepStrictEqual(
  plain(planner.sectionChoices(onlyNumericRows).map(choice => choice.section)),
  ['W1'],
  'a numeric section stays usable when no base lecture exists',
);

// An explicit AMIS parent link also groups a component whose name does not
// follow any section-name pattern.
const oddParentRows = [
  row('X 1', 'LECX', '8:00 AM', '9:00 AM', 'M'),
  { ...row('X 1', 'SPECIAL', '1:00 PM', '4:00 PM', 'T', 'CPT'), parent: { section: 'LECX', type: 'LEC', term_id: 1262 } },
];
const oddChoices = planner.sectionChoices(oddParentRows);
assert.deepStrictEqual(plain(oddChoices.map(choice => choice.section)), ['SPECIAL']);
assert.deepStrictEqual(plain(oddChoices[0].entries.map(entry => entry.section)), ['LECX', 'SPECIAL'],
  'the explicit parent link supplies the lecture');

// 2c. A TBA component does not reject the whole offering.
const tbaRows = [
  row('CMSC 12', 'A', '9:00 AM', '10:00 AM', 'M'),
  row('CMSC 12', 'A-1L', null, null, 'T', 'LAB'),
];
const tbaPick = planner.pickFittingSection('CMSC 12', tbaRows, [], lcg(1));
assert.ok(tbaPick.some(entry => entry.schedule === 'TBA'), 'a TBA lab is kept as unscheduled');

// 2d. A lecture and its own lab are one unit, but two HK 12 activities are not.
const unitMeetings = [
  { courseCode: 'CMSC 12', section: 'A', meetings: [{ days: ['M'], start: 540, end: 600 }] },
  { courseCode: 'CMSC 12', section: 'A-1L', meetings: [{ days: ['M'], start: 540, end: 600 }] },
];
assert.deepStrictEqual(plain(planner.conflicts(unitMeetings)), [],
  'a lecture and its lab do not count as two overlapping subjects');
const hkMeetings = [
  { courseCode: 'HK 12', section: 'A1', meetings: [{ days: ['M'], start: 540, end: 600 }] },
  { courseCode: 'HK 12', section: 'B1', meetings: [{ days: ['M'], start: 540, end: 600 }] },
];
assert.strictEqual(planner.conflicts(hkMeetings).length, 1, 'two HK 12 activities can conflict');
const recitMeetings = [
  { courseCode: 'CMSC 60', section: 'AB', meetings: [{ days: ['M'], start: 540, end: 600 }] },
  { courseCode: 'CMSC 60', section: 'AB1R', meetings: [{ days: ['M'], start: 540, end: 600 }] },
];
assert.deepStrictEqual(plain(planner.conflicts(recitMeetings)), [],
  'a recit and its lecture are one unit');
const alternativeLabs = [
  { courseCode: 'CMSC 61', section: 'A-1L', meetings: [{ days: ['M'], start: 540, end: 600 }] },
  { courseCode: 'CMSC 61', section: 'A-2L', meetings: [{ days: ['M'], start: 540, end: 600 }] },
];
assert.strictEqual(planner.conflicts(alternativeLabs).length, 1,
  'two different lab alternatives are not one unit');

// 2d2. A local repair must switch the conflicting placement to a fitting one.
const makePlace = (code, section, day, start, end) => ({
  code,
  section,
  meetings: [{ days: [day], start, end }],
  entries: [{ courseCode: code, section, type: 'LEC', meetings: [{ days: [day], start, end }] }],
});
const xA = makePlace('X 1', 'A', 'M', 8 * 60, 9 * 60);
const xB = makePlace('X 1', 'B', 'M', 10 * 60, 11 * 60);
const yA = makePlace('Y 1', 'A', 'M', 8 * 60, 9 * 60);
const repairMap = new Map([['0', [xA, xB]], ['1', [yA]]]);
const repaired = planner.repairCandidate([xA, yA], repairMap, lcg(1));
assert.strictEqual(repaired[0].section, 'B', 'the conflicting subject moves to a fitting section');
assert.deepStrictEqual(plain(planner.conflicts(repaired.flatMap(place => place.entries))), [],
  'the repaired candidate no longer overlaps');
const hkA = makePlace('HK 12', 'A', 'M', 8 * 60, 9 * 60);
const hkB = makePlace('HK 12', 'B', 'M', 10 * 60, 11 * 60);
const major = makePlace('CMSC 57', 'S', 'M', 8 * 60, 9 * 60);
const hkMap = new Map([['0', [hkA, hkB]], ['1', [major]]]);
const repairedHk = planner.repairCandidate([hkA, major], hkMap, lcg(2));
assert.strictEqual(repairedHk[0].section, 'B', 'an HK activity is moved when it collides with a major');

// 3. Randomisation produces more than one schedule across seeds.
const variants = new Set();
for (let seed = 1; seed <= 20; seed++) {
  const built = planner.buildYearSchedule({ yearKey: '1-1', classes: firstYearClasses, rng: Math.random });
  variants.add(built.sections.map(item => `${item.courseCode}|${item.section}`).sort().join(','));
}
assert(variants.size > 1, 'Create a Schedule randomises the chosen sections');

// 4. GE slots come only from the GE elective list.
const geClasses = [...classesFor(['CMSC 128', 'CMSC 137', 'CMSC 142', 'CMSC 173', 'CMSC 180']),
  row('HUM 3', 'A', '7:00 AM', '8:00 AM', 'M'),
  row('WIKA 1', 'A', '8:00 AM', '9:00 AM', 'M')];
const thirdYear = planner.buildYearSchedule({ yearKey: '3-2', classes: geClasses, rng: lcg(7) });
assert.strictEqual(thirdYear.ok, true, thirdYear.message);
assert.strictEqual(thirdYear.ge.length, 1, 'the GE slot resolves to one GE elective');
assert(planner.GE_ELECTIVES.includes(thirdYear.ge[0]), 'the GE pick is from the GE elective list');

// 5. Free electives: outside the curriculum, prerequisites satisfied, distinct.
const electiveClasses = [...classesFor(['CMSC 190', 'CMSC 199', 'ENG 10']),
  row('HUM 3', 'A', '7:00 AM', '8:00 AM', 'M'),
  row('AMAT 105', 'A', '8:00 AM', '9:00 AM', 'T'),
  row('AMAT 110', 'A', '9:00 AM', '10:00 AM', 'W'),
  row('AMAT 152', 'A', '10:00 AM', '11:00 AM', 'TH'),
  row('ZOO 14', 'A', '11:00 AM', '12:00 PM', 'F')];
const catalog = {
  'AMAT 105': { units: 3, pre: [['MATH 28']] },
  'AMAT 110': { units: 3, pre: [['MATH 27']] },
  'AMAT 152': { units: 3, pre: [['MATH 28']] },
  'ZOO 14': { units: 3, pre: [['BIO 30']] },
};
const fourthYear = planner.buildYearSchedule({
  yearKey: '4-1-sp', classes: electiveClasses, catalog, rng: lcg(3),
});
assert.strictEqual(fourthYear.ok, true, fourthYear.message);
assert.strictEqual(fourthYear.electives.length, 3, 'three free elective slots are filled');
assert.strictEqual(new Set(fourthYear.electives).size, 3, 'free electives are distinct');
for (const code of fourthYear.electives) {
  assert(!planner.CURRICULUM_CODES.has(code), `${code} is outside the BSCS curriculum`);
  assert(!planner.GE_ELECTIVES.includes(code), `${code} is not a GE elective`);
  assert.notStrictEqual(code, 'ZOO 14', 'a subject with an unmet prerequisite is not picked');
}
const electiveMeetings = fourthYear.sections.map(section => ({
  courseCode: section.courseCode,
  meetings: planner.meetingsOf(electiveClasses.find(item =>
    item.course.course_code === section.courseCode && item.section === section.section)),
}));
assert.deepStrictEqual(plain(planner.conflicts(electiveMeetings)), [], 'electives fit without overlapping');

// 5b. BS Accountancy 2nd Year 2nd Sem: a clean section wins; overlapping is the
// last resort only when every section of a 6-unit course clashes.
const bsacctGroups = planner.groupsForProgram('BSACCT');
const bsacctExclude = new Set(bsacctGroups.flatMap(group => group.codes.map(code => code.toUpperCase())));
const bsacctRow = (code, section, start, end, day, type = 'LEC', parent = null) => ({
  course: { course_code: code, title: code }, section, type, term_id: 1262,
  parent: parent ? { section: parent } : null,
  class_dates: [{ date: day, start_time: start, end_time: end }],
});
const bsacctClash = [
  bsacctRow('MGT 141', 'A', '8:00 AM', '10:00 AM', 'M'),
  bsacctRow('BA 114.2', 'A', '9:00 AM', '10:00 AM', 'T'),
  bsacctRow('BA 114.2', 'A-1L', '8:00 AM', '10:00 AM', 'M', 'LAB', 'A'),
  bsacctRow('BA 116', 'A', '10:00 AM', '11:00 AM', 'W'),
];
const bsacctOverlap = planner.buildYearSchedule({
  yearKey: '2-2', groups: bsacctGroups, excludeCodes: bsacctExclude,
  classes: bsacctClash, rng: lcg(9), engine: 'tree', timeBudgetMs: 5000, allowOverlaps: true,
});
assert.strictEqual(bsacctOverlap.ok, true, bsacctOverlap.message);
assert.strictEqual(bsacctOverlap.partial, false, 'every accounting subject is placed');
assert.strictEqual(bsacctOverlap.overlapCount, 1, 'overlap is kept only when the lab has no clean slot');
const bsacctClean = [...bsacctClash.filter(item => item.course.course_code !== 'BA 114.2'),
  bsacctRow('BA 114.2', 'B', '11:00 AM', '12:00 PM', 'T'),
  bsacctRow('BA 114.2', 'B-1L', '11:00 AM', '12:00 PM', 'F', 'LAB', 'B')];
const bsacctBest = planner.buildYearSchedule({
  yearKey: '2-2', groups: bsacctGroups, excludeCodes: bsacctExclude,
  classes: bsacctClean, rng: lcg(9), engine: 'tree', timeBudgetMs: 5000, allowOverlaps: true,
});
assert.strictEqual(bsacctBest.overlapCount, 0, 'a clean section is chosen when one exists');
assert.strictEqual(bsacctBest.partial, false);

// 6. Missing sections fail cleanly instead of inventing a schedule.
const empty = planner.buildYearSchedule({ yearKey: '1-1', classes: [] });
assert.strictEqual(empty.ok, false);
assert.strictEqual(empty.reason, 'no-classes');
const otherTerm = firstYearClasses.map(row => ({ ...row, term_id: 1261 }));
const mismatched = planner.buildYearSchedule({ yearKey: '1-1', classes: otherTerm, term: 1262 });
assert.strictEqual(mismatched.ok, false, 'another semesterâ€™s rows are never scheduled');
assert.strictEqual(mismatched.reason, 'no-classes-term');
const unknown = planner.buildYearSchedule({ yearKey: 'nope', classes: firstYearClasses });
assert.strictEqual(unknown.ok, false);
assert.strictEqual(unknown.reason, 'unknown-year');

// 7. Display All Subjects lists every curriculum code.
const all = planner.allCurriculumCodes();
assert(all.includes('CMSC 12') && all.includes('CMSC 200'));
assert(!all.includes('ELECTIVE'));

// 10. Weighted objective ranks a compact schedule above a gappy one.
const compactSchedule = planner.scheduleMetrics([
  { courseCode: 'A 1', meetings: [{ days: ['M'], start: 8 * 60, end: 9 * 60 }] },
  { courseCode: 'B 1', meetings: [{ days: ['M'], start: 9 * 60, end: 10 * 60 }] },
]);
const gappySchedule = planner.scheduleMetrics([
  { courseCode: 'A 1', meetings: [{ days: ['M'], start: 8 * 60, end: 9 * 60 }] },
  { courseCode: 'B 1', meetings: [{ days: ['M'], start: 13 * 60, end: 14 * 60 }] },
]);
assert(compactSchedule.score < gappySchedule.score, 'fewer vacant periods score better');
assert(gappySchedule.vacant > 0 && gappySchedule.score > 0, 'vacant periods are measured');

// 11. Hard window: classes must stay inside 7:00 AM â€“ 7:00 PM.
assert.strictEqual(planner.withinWindow([{ days: ['M'], start: 7 * 60, end: 8 * 60 }]), true);
assert.strictEqual(planner.withinWindow([{ days: ['M'], start: 6 * 60, end: 8 * 60 }]), false);
assert.strictEqual(planner.withinWindow([{ days: ['M'], start: 18 * 60, end: 20 * 60 }]), false);

// 11b. Random restarts allow exploratory overlaps, repair them, then strictly
// validate before admitting the candidate to the final set.
const place = (code, section, start, end) => ({
  code,
  section,
  entries: [{ courseCode: code, section, type: 'LEC', meetings: [{ days: ['M'], start, end }] }],
  meetings: [{ days: ['M'], start, end }],
});
const repairRandomValues = [0.99, 0.1, 0.1, 0.1, 0.99];
let repairRandomIndex = 0;
const repairRng = () => repairRandomValues[repairRandomIndex++ % repairRandomValues.length];
const repairSearch = planner.randomizedRepairSearch({
  subjects: ['0', '1'],
  placementsBySubject: new Map([
    ['0', [place('CMSC 12', 'A', 420, 480), place('CMSC 12', 'B', 480, 540)]],
    ['1', [place('MATH 27', 'A', 420, 480)]],
  ]),
  rng: repairRng,
  maxCandidates: 1,
  maxRepairSteps: 12,
  timeBudgetMs: 1000,
  topK: 5,
});
assert(repairSearch.stats.generated > 0, 'randomized candidates are generated');
assert(repairSearch.stats.repairAttempts > 0, 'overlapping candidates are measured and repaired');
assert(repairSearch.stats.repaired > 0, 'a repaired zero-conflict candidate is retained');
assert(repairSearch.solutions.length > 0, 'strictly feasible results are collected');
assert(repairSearch.stats.averageInitialViolations > 0, 'initial hard conflicts are measured');
assert(repairSearch.solutions.length <= 5, 'the final set is capped at five alternatives');
for (const solution of repairSearch.solutions) {
  assert.strictEqual(plain(planner.conflicts(solution.sections)).length, 0,
    'no candidate with a hard overlap reaches the final alternatives');
  assert(Number.isFinite(solution.metrics.score), 'every feasible candidate has a quality score');
}
assert.strictEqual(
  planner.strictlyValidCandidate(
    [place('CMSC 12', 'A', 420, 480), place('MATH 27', 'A', 420, 480)],
    2,
  ),
  false,
  'strict validation rejects a candidate with a hard time conflict',
);

// 12. The engine returns ranked alternatives and honours the window.
assert(firstYear.alternatives >= 1, 'at least one optimised schedule is produced');
assert(Number.isFinite(firstYear.metrics.score), 'the objective score is reported');
assert(firstYear.search.generated > 0, 'schedule results report search statistics');
for (const section of replayed) {
  assert(section.meetings.every(meeting => meeting.start >= 7 * 60 && meeting.end <= 19 * 60),
    'every block sits inside the school window');
}


assert.strictEqual(planner.groupsForProgram('').length, 0, 'nothing is listed until a programme is chosen');
assert.strictEqual(planner.groupsForProgram('BSCS').length, 11, 'BSCS keeps the curated 2018 groups');
const bsMath = planner.groupsForProgram('BSMATH');
assert(bsMath.length >= 8, 'another programme gets its own year/semester groups');
assert(bsMath.every(group => group.codes.length > 0), 'every group lists its own course codes');
assert(bsMath.every(group => /Year/.test(group.label)), 'groups are labelled by year and semester');
const bsMathCodes = new Set(bsMath.flatMap(group => group.codes));
assert(bsMathCodes.has('MATH 20'), 'the programme database supplies the codes');
assert(!bsMathCodes.has('CMSC 12'), 'another programme does not show BSCS codes');
assert.strictEqual(planner.programName('BSMATH'), 'BS Mathematics');

// 8. Clicking a subject picks a random section that fits the current schedule.
const pillClasses = [
  row('CMSC 12', 'A', '7:00 AM', '8:00 AM', 'M'),
  row('CMSC 12', 'B', '9:00 AM', '10:00 AM', 'M'),
];
const busy = [{ days: ['M'], start: 420, end: 480 }];
for (let seed = 1; seed <= 20; seed++) {
  const picked = planner.pickFittingSection('CMSC 12', pillClasses, busy, lcg(seed));
  assert(picked && picked.length, 'a fitting section is returned');
  assert.strictEqual(picked[0].section, 'B', 'a section that overlaps the current schedule is never chosen');
}
const overlappingPick = planner.pickFittingSection('CMSC 12', pillClasses, [{ days: ['M'], start: 0, end: 1440 }]);
assert(overlappingPick && overlappingPick.length, 'an overlapping subject is still placed');
assert(['A', 'B'].includes(overlappingPick[0].section), 'the overlapping pick uses a real section');
assert.strictEqual(planner.pickFittingSection('NOPE 1', pillClasses, []), null, 'an unknown subject returns nothing');
const varied = new Set();
for (let attempt = 0; attempt < 30; attempt++) {
  varied.add(planner.pickFittingSection('CMSC 12', pillClasses, [], Math.random)[0].section);
}
assert.strictEqual(varied.size, 2, 'the fitting section is randomised');

// 9. Over-constrained terms still place what fits and report the rest.
const partialClasses = classesFor(['CMSC 12', 'CMSC 56', 'MATH 27']);
const partial = planner.buildYearSchedule({ yearKey: '1-1', classes: partialClasses, rng: lcg(5) });
assert.strictEqual(partial.ok, true, 'a partial schedule is still produced');
assert.strictEqual(partial.partial, true, 'the result is flagged as partial');
assert(partial.unplaced.length >= 3, 'unplaced subjects are reported');
assert(partial.sections.length > 0, 'the subjects that fit are placed');

// 13. FINAL FALLBACK: brute force finds the only valid combination.
const brutePlace = (code, section, start, end) => ({
  code,
  section,
  entries: [{ courseCode: code, section, type: 'LEC', meetings: [{ days: ['M'], start, end }] }],
  meetings: [{ days: ['M'], start, end }],
});
const brute = planner.bruteForceSchedules({
  subjects: ['0', '1'],
  placementsBySubject: new Map([
    ['0', [brutePlace('CMSC 12', 'A', 420, 480), brutePlace('CMSC 12', 'B', 540, 600)]],
    ['1', [brutePlace('MATH 27', 'A', 420, 480)]],
  ]),
  rng: () => 0.5,
  maxCombinations: 1000,
  timeBudgetMs: 2000,
  topK: 5,
});
assert.strictEqual(brute.stats.exhaustive, true, 'a small search space is enumerated exhaustively');
assert(brute.solutions.length > 0, 'brute force finds a valid schedule');
for (const solution of brute.solutions) {
  assert.strictEqual(plain(planner.conflicts(solution.sections)).length, 0,
    'brute force never returns an overlapping schedule');
}
const bruteSections = brute.solutions[0].sections.map(item => `${item.courseCode}|${item.section}`).sort();
assert(plain(bruteSections).includes('CMSC 12|B'), 'brute force picks the section that avoids the clash');

// 14. Brute force reports when no complete schedule exists.
const impossible = planner.bruteForceSchedules({
  subjects: ['0', '1'],
  placementsBySubject: new Map([
    ['0', [brutePlace('CMSC 12', 'A', 420, 480)]],
    ['1', [brutePlace('MATH 27', 'A', 420, 480)]],
  ]),
  rng: () => 0.5,
  maxCombinations: 1000,
  timeBudgetMs: 2000,
});
assert.strictEqual(impossible.solutions.length, 0, 'no schedule is invented when every combination clashes');
assert.strictEqual(impossible.stats.exhaustive, true, 'the whole space was checked');
assert(impossible.stats.bestPartial && impossible.stats.bestPartial.placed === 1,
  'the best partial placement is reported');

// 15. The build reports the randomized tree it searched.
assert(/BFS\+DFS tree search/.test(firstYear.search.method || ''), 'the engine reports a randomized tree search');
assert(firstYear.search.generated > 0, 'search nodes are counted');
assert(Array.isArray(firstYear.search.rootOrder) && firstYear.search.rootOrder.length > 0,
  'the randomized root order is recorded');

// 16. Pairwise lookahead finds the overlap-free combination and persists its cache.
const lookahead = planner.randomizedLookaheadSearch({
  subjects: ['0', '1'],
  placementsBySubject: new Map([
    ['0', [brutePlace('CMSC 12', 'A', 420, 480), brutePlace('CMSC 12', 'B', 540, 600)]],
    ['1', [brutePlace('MATH 27', 'A', 420, 480)]],
  ]),
  rng: lcg(9),
  budgetMs: 500,
  restarts: 60,
});
assert(lookahead.solutions.length > 0, 'pairwise lookahead finds a schedule');
assert.strictEqual(plain(planner.conflicts(lookahead.solutions[0].sections)).length, 0,
  'pairwise lookahead prefers an overlap-free schedule');
assert(lookahead.stats.cacheSize > 0, 'pairwise comparisons are cached');
const exported = planner.exportPairCache();
assert(exported.length > 0, 'the comparison cache can be exported for persistence');
assert.strictEqual(planner.importPairCache(exported) >= exported.length, true, 'the cache can be re-imported');

// 16b. The shared GE detector is available to the planner, so a GE hidden under
// a major prefix is never treated as a major elective.
assert.strictEqual(typeof context.UPLB_IS_GE, 'function', 'the shared GE detector is exported');
assert(context.UPLB_IS_GE('HIST 1', '') && context.UPLB_IS_GE('PHLO 1', ''),
  'HIST 1 and PHLO 1 are recognized as GEs');

// 16c. Programme groups carry the MAJ/FE metadata used by the resolver.
const socioGroups = planner.groupsForProgram('BASOCIO');
const socioTerm = socioGroups.find(group => group.key === '2-2');
assert(socioTerm && socioTerm.programCode === 'BASOCIO', 'a programme group carries its programme code');
assert(socioTerm.slotInfo.get('MAJ 1')?.allow?.includes('ANTH'), 'MAJ slots carry their allow list');
assert(socioTerm.slotInfo.has('FE 1'), 'FE slots carry slot metadata');

const socioEntry = socioGroups.find(group => group.key === '2-2');
const socioClasses = [
  row('AERS 160', 'A', '9:00 AM', '10:00 AM', 'M'),
  row('SOC 140', 'A', '8:00 AM', '9:00 AM', 'M'),
  row('PI 10', 'A', '8:00 AM', '9:00 AM', 'T'),
  row('ANTH 120', 'A', '8:00 AM', '9:00 AM', 'W'),
  row('HIST 110', 'A', '8:00 AM', '9:00 AM', 'TH'),
  row('SOC 150', 'A', '8:00 AM', '9:00 AM', 'F'),
];
const socioBuilt = planner.buildYearSchedule({
  yearKey: '2-2', groups: socioGroups, classes: socioClasses,
  catalog: { 'STAT 166': { pre: [] }, 'SOC 150': { pre: [['STAT 166']] } },
  term: 1262, rng: lcg(5), timeBudgetMs: 1500,
});
assert.strictEqual(socioBuilt.ok, true, socioBuilt.message);
assert.strictEqual(socioBuilt.partial, false, socioBuilt.unplaced?.join(', '));
assert(socioBuilt.codes.includes('SOC 140') && socioBuilt.codes.includes('PI 10'),
  'the required Sociology subjects are placed');
assert(socioBuilt.codes.some(code => /^(ANTH|HIST|POSC|PSY) \d+$/.test(code)),
  'the Sociology MAJ slots use the programme allow list');
assert(socioBuilt.codes.includes('SOC 150'),
  'the Sociology FE slot unlocks a course whose prerequisite is in an earlier term');
const socioSectionCodes = socioBuilt.sections.map(section => section.courseCode);
assert.strictEqual(new Set(socioSectionCodes).size, socioSectionCodes.length,
  'the Sociology FE and MAJ slots do not duplicate a course');

// 17. FE slots use prior-term prerequisites, not the current term.
const fePrior = { key: '2-1', year: 2, sem: '1', codes: ['STAT 166'], slotInfo: new Map() };
const feTarget = {
  key: '2-2', year: 2, sem: '2', codes: ['SOC 140', 'FE 1'], programCode: 'BASOCIO',
  slotInfo: new Map([['SOC 140', {}], ['FE 1', {}]]),
};
const feCatalog = {
  'STAT 166': { pre: [] },
  'SOC 150': { pre: [['STAT 166']] },
  'SOC 160': { pre: [['SOC 199']] },
};
const feClasses = [
  row('SOC 140', 'A', '8:00 AM', '9:00 AM', 'M'),
  row('STAT 166', 'A', '8:00 AM', '9:00 AM', 'T'),
  row('SOC 150', 'A', '8:00 AM', '9:00 AM', 'W'),
  row('SOC 160', 'A', '8:00 AM', '9:00 AM', 'TH'),
];
const feBuilt = planner.buildYearSchedule({
  yearKey: '2-2', groups: [fePrior, feTarget], classes: feClasses, catalog: feCatalog,
  term: 1262, rng: lcg(1), timeBudgetMs: 1000,
});
assert.strictEqual(feBuilt.ok, true, feBuilt.message);
assert(feBuilt.codes.includes('SOC 140'), 'the required subject is placed');
assert(feBuilt.codes.includes('SOC 150'), 'an FE whose prerequisite is from an earlier term is unlocked');
assert(!feBuilt.codes.includes('SOC 160'), 'an FE whose prerequisite is not in an earlier term is not unlocked');

// 18. MAJ slots search the programme's allow/specialization database.
const majPrior = { key: '2-1', year: 2, sem: '1', codes: ['STAT 166'], slotInfo: new Map() };
const majTarget = {
  key: '3-1', year: 3, sem: '1', codes: ['MAJ 1', 'MAJ 2'], programCode: 'BASOCIO',
  slotInfo: new Map([
    ['MAJ 1', { allow: ['ANTH'] }],
    ['MAJ 2', { allow: ['HIST'] }],
  ]),
};
const majClasses = [
  row('STAT 166', 'A', '8:00 AM', '9:00 AM', 'M'),
  row('ANTH 120', 'A', '8:00 AM', '9:00 AM', 'T'),
  row('HIST 110', 'A', '8:00 AM', '9:00 AM', 'W'),
];
const majBuilt = planner.buildYearSchedule({
  yearKey: '3-1', groups: [majPrior, majTarget], classes: majClasses, catalog: {},
  term: 1262, rng: lcg(2), timeBudgetMs: 1000,
});
assert.strictEqual(majBuilt.ok, true, majBuilt.message);
assert(majBuilt.codes.includes('ANTH 120'), 'a MAJ slot uses its allowed ANTH database');
assert(majBuilt.codes.includes('HIST 110'), 'a MAJ slot uses its allowed HIST database');

const socMajorTarget = {
  key: '3-1', year: 3, sem: '1', codes: ['MAJ 1'], programCode: 'BASOCIO',
  slotInfo: new Map([['MAJ 1', { allow: ['ANTH'] }]]),
};
const socMajorBuilt = planner.buildYearSchedule({
  yearKey: '3-1', groups: [majPrior, socMajorTarget], classes: [row('SOC 150', 'A', '8:00 AM', '9:00 AM', 'M')],
  catalog: {}, term: 1262, rng: lcg(6), timeBudgetMs: 1000,
});
assert.strictEqual(socMajorBuilt.ok, true, socMajorBuilt.message);
assert(socMajorBuilt.codes.includes('SOC 150'),
  'the degree programme primary prefix is part of the MAJ database');

// 18b. Two FE slots must not pick the same subject.
const feTwoTarget = {
  key: '2-2', year: 2, sem: '2', codes: ['FE 1', 'FE 2'], programCode: 'BASOCIO',
  slotInfo: new Map([['FE 1', {}], ['FE 2', {}]]),
};
const feTwoClasses = [
  row('SOC 150', 'A', '8:00 AM', '9:00 AM', 'M'),
  row('SOC 165', 'A', '9:00 AM', '10:00 AM', 'M'),
];
const feTwoBuilt = planner.buildYearSchedule({
  yearKey: '2-2', groups: [feTwoTarget], classes: feTwoClasses, catalog: {},
  term: 1262, rng: lcg(4), timeBudgetMs: 1000,
});
assert.strictEqual(feTwoBuilt.ok, true, feTwoBuilt.message);
assert.strictEqual(new Set(feTwoBuilt.codes.filter(code => ['SOC 150', 'SOC 165'].includes(code))).size, 2,
  'two FE slots choose two different subjects');

// 19. A MAJ slot with no database candidate falls back to the FE rule.
const fallbackTarget = {
  key: '3-1', year: 3, sem: '1', codes: ['MAJ 1'], programCode: 'BASOCIO',
  slotInfo: new Map([['MAJ 1', { allow: ['NOPE'] }]]),
};
const fallbackClasses = [
  row('STAT 166', 'A', '8:00 AM', '9:00 AM', 'M'),
  row('SOC 150', 'A', '8:00 AM', '9:00 AM', 'T'),
];
const fallbackBuilt = planner.buildYearSchedule({
  yearKey: '3-1', groups: [majPrior, fallbackTarget], classes: fallbackClasses, catalog: feCatalog,
  term: 1262, rng: lcg(3), timeBudgetMs: 1000,
});
assert.strictEqual(fallbackBuilt.ok, true, fallbackBuilt.message);
assert(fallbackBuilt.codes.includes('SOC 150'), 'a MAJ slot with no database match falls back to an eligible FE');

// 20. FE never picks a GE, a master's subject or a research/field course.
const feFilterTarget = {
  key: '2-2', year: 2, sem: '2', codes: ['FE 1'], programCode: 'BASOCIO',
  slotInfo: new Map([['FE 1', {}]]),
};
const feFilterClasses = [
  titledRow('PHLO 1', '(GE). Understanding Philosophy', 'A', '7:00 AM', '8:00 AM', 'M'),
  titledRow('HIST 1', 'Philippine History', 'A', '7:00 AM', '8:00 AM', 'T'),
  titledRow('HNF 221', 'Biochemical Aspects of Human Nutrition', 'A', '7:00 AM', '8:00 AM', 'W'),
  titledRow('PHLO 191', 'Special Topics', 'A', '7:00 AM', '8:00 AM', 'TH'),
  titledRow('PHLO 200', 'Undergraduate Thesis', 'A', '7:00 AM', '8:00 AM', 'F'),
  titledRow('PHLO 190', 'Special Problems', 'A', '7:00 AM', '8:00 AM', 'M'),
  titledRow('SPAN 10', 'Elementary Spanish I', 'A', '8:00 AM', '9:00 AM', 'M'),
  titledRow('SOC 150', 'Introduction to Demography', 'A', '8:00 AM', '9:00 AM', 'T'),
];
const feFilterCatalog = {
  'PHLO 1': { title: '(GE). Understanding Philosophy', pre: [] },
  'HIST 1': { title: 'Philippine History', pre: [] },
  'HNF 221': { title: 'Biochemical Aspects of Human Nutrition', pre: [] },
  'PHLO 191': { title: 'Special Topics', pre: [] },
  'PHLO 200': { title: 'Undergraduate Thesis', pre: [] },
  'PHLO 190': { title: 'Special Problems', pre: [] },
  'SPAN 10': { title: 'Elementary Spanish I', pre: [] },
  'SOC 150': { title: 'Introduction to Demography', pre: [['STAT 166']] },
};
const blockedFe = new Set(['PHLO 1', 'HIST 1', 'HNF 221', 'PHLO 191', 'PHLO 200', 'PHLO 190']);
const allowedFe = new Set(['SPAN 10', 'SOC 150']);
for (let seed = 1; seed <= 20; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '2-2', groups: [fePrior, feFilterTarget], classes: feFilterClasses,
    catalog: feFilterCatalog, term: 1262, rng: lcg(seed), timeBudgetMs: 1000,
  });
  assert.strictEqual(built.ok, true, built.message);
  assert(built.codes.some(code => allowedFe.has(code)),
    'an FE prefers a language or a course unlocked by earlier curriculum terms');
  for (const code of built.codes) assert(!blockedFe.has(code), `FE must not pick ${code}`);
}

// 21. MAJ never picks a GE, a master's subject or a research/field course.
const philoFilterTarget = {
  key: '3-1', year: 3, sem: '1', codes: ['MAJ 1'], programCode: 'BAPHILO',
  slotInfo: new Map([['MAJ 1', { allow: ['PHLO'] }]]),
};
const philoFilterClasses = [
  titledRow('PHLO 1', '(GE). Understanding Philosophy', 'A', '7:00 AM', '8:00 AM', 'M'),
  titledRow('PHLO 11', 'Fundamental Approaches to Philosophy', 'A', '7:00 AM', '8:00 AM', 'T'),
  titledRow('PHLO 191', 'Special Topics', 'A', '7:00 AM', '8:00 AM', 'W'),
  titledRow('PHLO 200', 'Undergraduate Thesis', 'A', '7:00 AM', '8:00 AM', 'TH'),
  titledRow('PHLO 190', 'Special Problems', 'A', '7:00 AM', '8:00 AM', 'F'),
];
const blockedMaj = new Set(['PHLO 1', 'PHLO 191', 'PHLO 200', 'PHLO 190']);
for (let seed = 1; seed <= 10; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '3-1', groups: [majPrior, philoFilterTarget], classes: philoFilterClasses,
    catalog: feFilterCatalog, term: 1262, rng: lcg(seed), timeBudgetMs: 1000,
  });
  assert.strictEqual(built.ok, true, built.message);
  assert(built.codes.includes('PHLO 11'), 'a live PHLO major elective is picked');
  for (const code of built.codes) assert(!blockedMaj.has(code), `MAJ must not pick ${code}`);
}

// 21b. A HIST MAJ slot rejects HIST 1 (a GE) and keeps a real HIST elective.
const histTarget = {
  key: '3-1', year: 3, sem: '1', codes: ['MAJ 1'], programCode: 'BASOCIO',
  slotInfo: new Map([['MAJ 1', { allow: ['HIST'] }]]),
};
const histClasses = [
  titledRow('HIST 1', 'Philippine History', 'A', '7:00 AM', '8:00 AM', 'M'),
  titledRow('HIST 110', 'The Philippine Presidency', 'A', '8:00 AM', '9:00 AM', 'T'),
];
for (let seed = 1; seed <= 20; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '3-1', groups: [majPrior, histTarget], classes: histClasses,
    catalog: { 'HIST 1': { title: 'Philippine History', pre: [] } },
    term: 1262, rng: lcg(seed), timeBudgetMs: 1000,
  });
  assert.strictEqual(built.ok, true, built.message);
  assert(built.codes.includes('HIST 110'), 'a real HIST major elective is picked');
  assert(!built.codes.includes('HIST 1'), 'HIST 1 is a GE, not a MAJ');
}

// 21c. A language MAJ slot stays inside its language allow list.
const languageTarget = {
  key: '3-1', year: 3, sem: '1', codes: ['MAJ 1'], programCode: 'BACOMM',
  slotInfo: new Map([[
    'MAJ 1', { title: 'Elective (Foreign Language)', allow: ['FRCH', 'JAP', 'SPAN'] },
  ]]),
};
const languageClasses = [
  row('COMA 100', 'A', '7:00 AM', '8:00 AM', 'M'),
  titledRow('SPAN 10', 'Elementary Spanish I', 'A', '8:00 AM', '9:00 AM', 'T'),
];
for (let seed = 1; seed <= 20; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '3-1', groups: [majPrior, languageTarget], classes: languageClasses,
    catalog: { 'SPAN 10': { title: 'Elementary Spanish I', pre: [] } },
    term: 1262, rng: lcg(seed), timeBudgetMs: 1000,
  });
  assert.strictEqual(built.ok, true, built.message);
  assert(built.codes.includes('SPAN 10'), 'the language MAJ slot picks a language subject');
  assert(!built.codes.includes('COMA 100'), 'the degree primary prefix does not dilute a language slot');
}

// 22. General MAJ slots are 100% degree-prefix when that prefix is live; if it
// is absent, the fallback is strictly the programme cluster.
const narrowTarget = {
  key: '3-1', year: 3, sem: '1', codes: ['MAJ 1'], programCode: 'BASOCIO',
  slotInfo: new Map([['MAJ 1', { allow: ['ANTH'] }]]),
};
const narrowClasses = [
  row('ANTH 120', 'A', '7:00 AM', '8:00 AM', 'M'),
  row('SOC 150', 'A', '8:00 AM', '9:00 AM', 'T'),
];
const narrowPicked = new Set();
for (let seed = 1; seed <= 50; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '3-1', groups: [majPrior, narrowTarget], classes: narrowClasses, catalog: {},
    term: 1262, rng: lcg(seed), timeBudgetMs: 1000,
  });
  assert.strictEqual(built.ok, true, built.message);
  for (const code of built.codes) narrowPicked.add(code);
}
assert(narrowPicked.has('SOC 150'), 'the degree-prefix major is always used when it exists');
assert(!narrowPicked.has('ANTH 120'), 'a related major is not mixed in while the degree prefix exists');

const clusterFallbackClasses = [
  row('ANTH 120', 'A', '7:00 AM', '8:00 AM', 'M'),
  row('HIST 110', 'A', '8:00 AM', '9:00 AM', 'T'),
];
const clusterFallbackPicked = new Set();
for (let seed = 1; seed <= 50; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '3-1', groups: [majPrior, narrowTarget], classes: clusterFallbackClasses, catalog: {},
    term: 1262, rng: lcg(seed), timeBudgetMs: 1000,
  });
  assert.strictEqual(built.ok, true, built.message);
  for (const code of built.codes) clusterFallbackPicked.add(code);
}
assert(clusterFallbackPicked.has('ANTH 120'),
  'when the degree prefix is absent the cluster supplies the major');
assert(clusterFallbackPicked.has('HIST 110'),
  'other social-science cluster prefixes remain in the fallback');

// 23. A repeated-enrollment suffix such as CHE 200 (2) is dropped for search.
const cheGroups = planner.groupsForProgram('BSCHE');
const che41 = cheGroups.find(group => group.key === '4-1');
const che42 = cheGroups.find(group => group.key === '4-2');
assert(che41 && che41.codes.includes('CHE 200'), 'CHE 200 is kept in the first thesis term');
assert(che42 && che42.codes.includes('CHE 200'), 'CHE 200 (2) becomes CHE 200 in the second thesis term');
assert(!che42.codes.includes('CHE 200 (2)'), 'the parenthesized enrollment suffix is not searched');

const suffixTarget = {
  key: '4-2', year: 4, sem: '2', codes: ['CHE 200 (2)'], slotInfo: new Map(),
};
const suffixBuilt = planner.buildYearSchedule({
  yearKey: '4-2', groups: [suffixTarget],
  classes: [row('CHE 200', 'A', '8:00 AM', '9:00 AM', 'M')],
  catalog: {}, term: 1262, rng: lcg(1), timeBudgetMs: 1000,
});
assert.strictEqual(suffixBuilt.ok, true, suffixBuilt.message);
assert(suffixBuilt.codes.includes('CHE 200'), 'the planner searches the base code, not the suffix');

// 24. A same-prefix MAJ has the highest probability, but the programme's
// related major database still appears.
const majorPriorityTarget = {
  key: '3-1', year: 3, sem: '1', codes: ['MAJ 1'], programCode: 'BSCS',
  slotInfo: new Map([['MAJ 1', { title: 'Major Elective', allow: [] }]]),
};
const majorPriorityClasses = [
  row('CMSC 165', 'A', '7:00 AM', '8:00 AM', 'M'),
  row('MATH 100', 'A', '8:00 AM', '9:00 AM', 'T'),
  row('STAT 100', 'A', '9:00 AM', '10:00 AM', 'W'),
];
const majorPriorityCounts = {};
for (let seed = 1; seed <= 100; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '3-1', groups: [majorPriorityTarget], classes: majorPriorityClasses,
    catalog: {}, term: 1262, rng: lcg(seed), timeBudgetMs: 500,
  });
  const picked = built.codes.find(code => ['CMSC 165', 'MATH 100', 'STAT 100'].includes(code));
  if (picked) majorPriorityCounts[picked] = (majorPriorityCounts[picked] || 0) + 1;
}
assert.strictEqual(majorPriorityCounts['CMSC 165'] || 0, 100,
  'the degree-prefix major is the only general MAJ category');
assert.strictEqual((majorPriorityCounts['MATH 100'] || 0) + (majorPriorityCounts['STAT 100'] || 0), 0,
  'related major categories are not mixed in while the degree prefix exists');

// 24b. A large degree-prefix pool must not crowd every related category out of
// the search window.
const manyMajorClasses = [];
for (let index = 0; index < 40; index++) {
  manyMajorClasses.push(row(`CMSC ${101 + index}`, 'A', '7:00 AM', '8:00 AM', 'M'));
}
for (let index = 0; index < 10; index++) {
  manyMajorClasses.push(row(`MATH ${101 + index}`, 'A', '7:00 AM', '8:00 AM', 'M'));
  manyMajorClasses.push(row(`STAT ${101 + index}`, 'A', '7:00 AM', '8:00 AM', 'M'));
}
let manyPrimary = 0;
let manyRelated = 0;
for (let seed = 1; seed <= 100; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '3-1', groups: [majorPriorityTarget], classes: manyMajorClasses,
    catalog: {}, term: 1262, rng: lcg(seed), timeBudgetMs: 500,
  });
  const picked = built.codes[0] || '';
  if (picked.startsWith('CMSC ')) manyPrimary += 1;
  else if (picked.startsWith('MATH ') || picked.startsWith('STAT ')) manyRelated += 1;
}
assert.strictEqual(manyPrimary, 100, 'the degree prefix wins every draw when it exists');
assert.strictEqual(manyRelated, 0, 'related categories are not used while the degree prefix exists');

// 25. BA Sociology MAJ keeps SOC highest, allows PSY/HIST/SOSC, and rejects
// HIST 1 plus practicum/internship/seminar courses.
const socioMajorTarget = {
  key: '3-1', year: 3, sem: '1', codes: ['MAJ 1'], programCode: 'BASOCIO',
  slotInfo: new Map([['MAJ 1', { title: 'Elective (SOSC)', allow: ['ANTH', 'HIST', 'POSC', 'PSY'] }]]),
};
const socioMajorClasses = [
  titledRow('SOC 165', 'Sociology of Development', 'A', '7:00 AM', '8:00 AM', 'M'),
  titledRow('HIST 110', 'The Philippine Presidency', 'A', '8:00 AM', '9:00 AM', 'T'),
  titledRow('SOSC 10', 'Introduction to Social Science', 'A', '9:00 AM', '10:00 AM', 'W'),
  titledRow('PSY 140', 'Psychology of Learning', 'A', '10:00 AM', '11:00 AM', 'TH'),
  titledRow('HIST 1', 'Philippine History', 'A', '11:00 AM', '12:00 PM', 'F'),
  titledRow('SOC 198', 'Internship', 'A', '1:00 PM', '2:00 PM', 'M'),
  titledRow('SOC 199', 'Undergraduate Seminar', 'A', '2:00 PM', '3:00 PM', 'T'),
  titledRow('SOC 200A', 'Practicum', 'A', '3:00 PM', '4:00 PM', 'W'),
];
const socioMajorCatalog = {
  'HIST 1': { title: 'Philippine History', pre: [] },
  'SOC 198': { title: 'Internship', pre: [] },
  'SOC 199': { title: 'Undergraduate Seminar', pre: [] },
  'SOC 200A': { title: 'Practicum', pre: [] },
};
const socioMajorCounts = {};
for (let seed = 1; seed <= 200; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '3-1', groups: [socioMajorTarget], classes: socioMajorClasses,
    catalog: socioMajorCatalog, term: 1262, rng: lcg(seed), timeBudgetMs: 500,
  });
  const picked = built.codes.find(code =>
    ['SOC 165', 'HIST 110', 'SOSC 10', 'PSY 140', 'HIST 1', 'SOC 198', 'SOC 199', 'SOC 200A'].includes(code));
  if (picked) socioMajorCounts[picked] = (socioMajorCounts[picked] || 0) + 1;
  for (const blocked of ['HIST 1', 'SOC 198', 'SOC 199', 'SOC 200A']) {
    assert(!built.codes.includes(blocked), `MAJ must not pick ${blocked}`);
  }
}
assert.strictEqual(socioMajorCounts['SOC 165'] || 0, 200, 'SOC is always used for BA Sociology MAJ when live');
assert(['HIST 110', 'SOSC 10', 'PSY 140'].every(code => !(socioMajorCounts[code] || 0)),
  'related social-science categories are not mixed in while SOC exists');

// 26. FE priority: programme prefix, language without prerequisites, other
// no-prerequisite subject, then a subject whose prerequisite is already met.
const fePriorityPrior = { key: '2-1', year: 2, sem: '1', codes: ['CMSC 12'], slotInfo: new Map() };
const fePriorityTarget = {
  key: '2-2', year: 2, sem: '2', codes: ['FE 1'], programCode: 'BSCS',
  slotInfo: new Map([['FE 1', {}]]),
};
const fePriorityClasses = [
  titledRow('CMSC 165', 'Interactive Computer Graphics', 'A', '7:00 AM', '8:00 AM', 'M'),
  titledRow('SPAN 10', 'Elementary Spanish I', 'A', '8:00 AM', '9:00 AM', 'T'),
  titledRow('ANTH 10', 'Introduction to Anthropology', 'A', '9:00 AM', '10:00 AM', 'W'),
  titledRow('HIST 110', 'The Philippine Presidency', 'A', '10:00 AM', '11:00 AM', 'TH'),
  titledRow('SOC 198', 'Internship', 'A', '11:00 AM', '12:00 PM', 'F'),
  titledRow('SOC 199', 'Undergraduate Seminar', 'A', '1:00 PM', '2:00 PM', 'M'),
  titledRow('SOC 200A', 'Practicum', 'A', '2:00 PM', '3:00 PM', 'T'),
];
const fePriorityCatalog = {
  'CMSC 12': { pre: [] },
  'CMSC 165': { pre: [] },
  'SPAN 10': { pre: [] },
  'ANTH 10': { pre: [] },
  'HIST 110': { pre: [['CMSC 12']] },
  'SOC 198': { title: 'Internship', pre: [] },
  'SOC 199': { title: 'Undergraduate Seminar', pre: [] },
  'SOC 200A': { title: 'Practicum', pre: [] },
};
const fePriorityCounts = {};
for (let seed = 1; seed <= 200; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '2-2', groups: [fePriorityPrior, fePriorityTarget], classes: fePriorityClasses,
    catalog: fePriorityCatalog, term: 1262, rng: lcg(seed), timeBudgetMs: 500,
  });
  const picked = built.codes.find(code =>
    ['CMSC 165', 'SPAN 10', 'ANTH 10', 'HIST 110', 'SOC 198', 'SOC 199', 'SOC 200A'].includes(code));
  if (picked) fePriorityCounts[picked] = (fePriorityCounts[picked] || 0) + 1;
  for (const blocked of ['SOC 198', 'SOC 199', 'SOC 200A']) {
    assert(!built.codes.includes(blocked), `FE must not pick ${blocked}`);
  }
}
assert((fePriorityCounts['CMSC 165'] || 0) > (fePriorityCounts['SPAN 10'] || 0),
  'the degree-prefix FE is more likely than a language FE');
assert((fePriorityCounts['SPAN 10'] || 0) > 0 && (fePriorityCounts['ANTH 10'] || 0) > 0
  && (fePriorityCounts['HIST 110'] || 0) > 0,
  'language, no-prerequisite and prerequisite-satisfied FEs all remain possible');

// 26b. Programme clusters are specific and include related non-curriculum
// prefixes without pulling in unrelated departments.
const agriCluster = planner.programClusterFor('BSAGRI');
assert(['AGRI', 'ABME', 'AAE', 'ABT', 'ANSC', 'HORT', 'CRSC', 'ENT', 'PPTH', 'SOIL']
  .every(prefix => agriCluster.includes(prefix)), 'BS Agriculture has its agriculture cluster');
const socioCluster = planner.programClusterFor('BASOCIO');
assert(['SOC', 'ANTH', 'PSY', 'HIST', 'POSC', 'ECON', 'SOSC', 'PHLO']
  .every(prefix => socioCluster.includes(prefix)), 'BA Sociology has the social-science cluster');
const csCluster = planner.programClusterFor('BSCS');
assert(['CMSC', 'MATH', 'STAT', 'AMAT']
  .every(prefix => csCluster.includes(prefix)), 'BS Computer Science has the computation cluster');
const statCluster = planner.programClusterFor('BSSTAT');
assert(['STAT', 'CMSC', 'MATH'].every(prefix => statCluster.includes(prefix)),
  'BS Statistics reaches CMSC and MATH in its cluster');
const cheCluster = planner.programClusterFor('BSCHE');
assert(['CHE', 'CHEM'].every(prefix => cheCluster.includes(prefix)),
  'BS Chemical Engineering is clustered with Chemistry');
const chemCluster = planner.programClusterFor('BSCHEM');
assert(['CHEM', 'CHE', 'MCB'].every(prefix => chemCluster.includes(prefix)),
  'BS Chemistry is clustered with chemical engineering and biochemistry');

// 27. FE cluster for BS Agriculture: AGRI is primary, ABME/AAE are related
// agriculture prefixes, and the cluster takes about 70% of the draw.
const agriFeTarget = {
  key: '2-1', year: 2, sem: '1', codes: ['FE 1'], programCode: 'BSAGRI',
  slotInfo: new Map([['FE 1', {}]]),
};
const agriFeClasses = [
  row('AGRI 100', 'A', '7:00 AM', '8:00 AM', 'M'),
  row('ABME 100', 'A', '8:00 AM', '9:00 AM', 'T'),
  row('AAE 100', 'A', '9:00 AM', '10:00 AM', 'W'),
  row('SPAN 10', 'A', '10:00 AM', '11:00 AM', 'TH'),
  row('ANTH 10', 'A', '11:00 AM', '12:00 PM', 'F'),
];
const agriFeCatalog = {
  'AGRI 100': { pre: [] }, 'ABME 100': { pre: [] }, 'AAE 100': { pre: [] },
  'SPAN 10': { pre: [] }, 'ANTH 10': { pre: [] },
};
const agriFeCounts = {};
for (let seed = 1; seed <= 200; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '2-1', groups: [agriFeTarget], classes: agriFeClasses, catalog: agriFeCatalog,
    term: 1262, rng: lcg(seed), timeBudgetMs: 500,
  });
  const picked = built.codes.find(code =>
    ['AGRI 100', 'ABME 100', 'AAE 100', 'SPAN 10', 'ANTH 10'].includes(code));
  if (picked) agriFeCounts[picked] = (agriFeCounts[picked] || 0) + 1;
}
const agriClusterCount = (agriFeCounts['AGRI 100'] || 0)
  + (agriFeCounts['ABME 100'] || 0) + (agriFeCounts['AAE 100'] || 0);
const agriOtherCount = (agriFeCounts['SPAN 10'] || 0) + (agriFeCounts['ANTH 10'] || 0);
assert(agriClusterCount > agriOtherCount, 'the agriculture cluster beats the non-cluster FEs');
assert(agriClusterCount > 100, 'the cluster takes roughly 70% of the FE draw');
assert((agriFeCounts['AGRI 100'] || 0) > (agriFeCounts['ABME 100'] || 0),
  'the degree-prefix FE leads the related cluster');
assert((agriFeCounts['ABME 100'] || 0) > 0 && (agriFeCounts['AAE 100'] || 0) > 0,
  'related agriculture prefixes such as ABME and AAE remain reachable');

// 28. BS Statistics cluster reaches CMSC 150 through its prerequisite corridor.
const statFePrior = {
  key: '1-2', year: 1, sem: '2', codes: ['CMSC 21', 'MATH 28'], slotInfo: new Map(),
};
const statFeTarget = {
  key: '2-1', year: 2, sem: '1', codes: ['FE 1'], programCode: 'BSSTAT',
  slotInfo: new Map([['FE 1', {}]]),
};
const statFeClasses = [
  row('STAT 100', 'A', '7:00 AM', '8:00 AM', 'M'),
  row('CMSC 150', 'A', '8:00 AM', '9:00 AM', 'T'),
  row('SPAN 10', 'A', '9:00 AM', '10:00 AM', 'W'),
];
const statFeCatalog = {
  'STAT 100': { pre: [] },
  'CMSC 150': { pre: [['CMSC 21'], ['MATH 28']] },
  'SPAN 10': { pre: [] },
};
let statCmscPicks = 0;
for (let seed = 1; seed <= 100; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '2-1', groups: [statFePrior, statFeTarget], classes: statFeClasses,
    catalog: statFeCatalog, term: 1262, rng: lcg(seed), timeBudgetMs: 500,
  });
  if (built.codes.includes('CMSC 150')) statCmscPicks += 1;
}
assert(statCmscPicks > 0, 'BS Statistics can sample the related CMSC computation subject');

// 29. BS Chemical Engineering cluster includes Chemistry.
const cheFeTarget = {
  key: '2-1', year: 2, sem: '1', codes: ['FE 1'], programCode: 'BSCHE',
  slotInfo: new Map([['FE 1', {}]]),
};
const cheFeClasses = [
  row('CHE 100', 'A', '7:00 AM', '8:00 AM', 'M'),
  row('CHEM 100', 'A', '8:00 AM', '9:00 AM', 'T'),
  row('SPAN 10', 'A', '9:00 AM', '10:00 AM', 'W'),
];
let cheChemPicks = 0;
for (let seed = 1; seed <= 100; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '2-1', groups: [cheFeTarget], classes: cheFeClasses, catalog: agriFeCatalog,
    term: 1262, rng: lcg(seed), timeBudgetMs: 500,
  });
  if (built.codes.includes('CHEM 100')) cheChemPicks += 1;
}
assert(cheChemPicks > 0, 'BS Chemical Engineering can sample Chemistry as a related FE');

// 30. Rotation bookkeeping is bounded, de-duplicated and moves a repeated pick
// to the most-recent end.
const rotationBook = { recent: {} };
for (let index = 0; index < 26; index++) {
  planner.recordRotation(rotationBook, [{ key: 'MAJ/TEST/SOC', code: `SOC ${100 + index}` }]);
}
assert.strictEqual(rotationBook.recent['MAJ/TEST/SOC'].length, 24,
  'rotation history keeps only the last 24 picks');
planner.recordRotation(rotationBook, [{ key: 'MAJ/TEST/SOC', code: 'SOC 120' }]);
const rotationList = rotationBook.recent['MAJ/TEST/SOC'];
assert.strictEqual(rotationList[rotationList.length - 1], 'SOC 120',
  'a repeated pick moves to the end of the history');
assert.strictEqual(rotationList.filter(code => code === 'SOC 120').length, 1,
  'a repeated pick is not duplicated in the history');

// 31. BS Statistics 3rd Year 2nd Sem must not keep inserting STAT 166. The
// shared history alternates the two live STAT major electives.
const statRotationGroups = planner.groupsForProgram('BSSTAT');
const statRotation32 = statRotationGroups.find(group => group.key === '3-2');
const statRotationClasses = spacedClassesFor([
  ...literalGroupCodes(statRotation32), 'STAT 164', 'STAT 166',
]);
const statRotation = { recent: {} };
const statPicks = [];
for (let seed = 1; seed <= 4; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '3-2', groups: statRotationGroups, classes: statRotationClasses,
    catalog: {}, term: 1262, rng: lcg(seed), timeBudgetMs: 2000,
    rotation: statRotation, allowOverlaps: false,
  });
  assert.strictEqual(built.ok, true, built.message);
  assert.strictEqual(built.partial, false, built.unplaced?.join(', '));
  const pick = built.codes.find(code => code === 'STAT 164' || code === 'STAT 166');
  assert(pick, 'the BS Statistics MAJ 2 slot picks a live STAT elective');
  statPicks.push(pick);
  planner.recordRotation(statRotation, built.rotationPicks);
}
for (let index = 1; index < statPicks.length; index++) {
  assert.notStrictEqual(statPicks[index], statPicks[index - 1],
    `BS Statistics MAJ 2 rotates instead of repeating ${statPicks[index - 1]}`);
}
assert.deepStrictEqual([...new Set(statPicks)].sort(), ['STAT 164', 'STAT 166'],
  'both STAT 164 and STAT 166 appear across repeated generations');
assert(statRotation.recent['MAJ/BSSTAT/STAT'].length >= 2,
  'the BS Statistics major rotation history is recorded under its degree prefix');

// 32. The three BS Statistics MAJ slots (3-1, 3-2, 4-1) share the programme
// history, so generating the semesters in sequence does not pick one subject
// for all three.
const statProgramRotation = { recent: {} };
const statProgramPicks = [];
for (const key of ['3-1', '3-2', '4-1']) {
  const group = statRotationGroups.find(item => item.key === key);
  const classes = spacedClassesFor([...literalGroupCodes(group), 'STAT 164', 'STAT 166']);
  const built = planner.buildYearSchedule({
    yearKey: key, groups: statRotationGroups, classes, catalog: {}, term: 1262,
    rng: lcg(7), timeBudgetMs: 2000, rotation: statProgramRotation, allowOverlaps: false,
  });
  assert.strictEqual(built.ok, true, built.message);
  assert.strictEqual(built.partial, false, built.unplaced?.join(', '));
  const pick = built.codes.find(code => code === 'STAT 164' || code === 'STAT 166');
  assert(pick, `${key} picks a live STAT major elective`);
  statProgramPicks.push(pick);
  planner.recordRotation(statProgramRotation, built.rotationPicks);
}
assert.strictEqual(new Set(statProgramPicks).size, 2,
  'the three BS Statistics MAJ slots use both live STAT electives');
assert.notStrictEqual(statProgramPicks[0], statProgramPicks[1],
  'consecutive BS Statistics semesters rotate the major elective');

// 33. A controlled MAJ pool cycles through every live code before repeating.
const rotationMajorTarget = {
  key: '3-1', year: 3, sem: '1', codes: ['MAJ 1'], programCode: 'BASOCIO',
  slotInfo: new Map([['MAJ 1', { title: 'Sociology Major Elective' }]]),
};
const rotationMajorClasses = spacedClassesFor(['SOC 150', 'SOC 165', 'SOC 175']);
const majorCycleRotation = { recent: {} };
const majorCyclePicks = [];
for (let seed = 1; seed <= 3; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '3-1', groups: [rotationMajorTarget], classes: rotationMajorClasses,
    catalog: {}, term: 1262, rng: lcg(seed), timeBudgetMs: 2000,
    rotation: majorCycleRotation, allowOverlaps: false,
  });
  assert.strictEqual(built.ok, true, built.message);
  const pick = built.codes.find(code => ['SOC 150', 'SOC 165', 'SOC 175'].includes(code));
  assert(pick, 'the controlled MAJ slot picks a live SOC elective');
  majorCyclePicks.push(pick);
  planner.recordRotation(majorCycleRotation, built.rotationPicks);
}
assert.strictEqual(new Set(majorCyclePicks).size, 3,
  'three MAJ generations use each live SOC elective once before repeating');

// 34. Two MAJ slots in one semester never duplicate a course, and the next
// generation still rotates a new code into the pair.
const rotationMultiTarget = {
  key: '3-1', year: 3, sem: '1', codes: ['MAJ 1', 'MAJ 2'], programCode: 'BASOCIO',
  slotInfo: new Map([
    ['MAJ 1', { title: 'Sociology Major Elective' }],
    ['MAJ 2', { title: 'Sociology Major Elective' }],
  ]),
};
const multiMajorRotation = { recent: {} };
const multiMajorPicks = [];
for (let seed = 1; seed <= 3; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '3-1', groups: [rotationMultiTarget], classes: rotationMajorClasses,
    catalog: {}, term: 1262, rng: lcg(seed), timeBudgetMs: 2000,
    rotation: multiMajorRotation, allowOverlaps: false,
  });
  assert.strictEqual(built.ok, true, built.message);
  assert.strictEqual(built.partial, false, built.unplaced?.join(', '));
  const picks = built.codes.filter(code => ['SOC 150', 'SOC 165', 'SOC 175'].includes(code));
  assert.strictEqual(picks.length, 2, 'both MAJ slots are filled');
  assert.strictEqual(new Set(picks).size, 2, 'two MAJ slots never share a course');
  multiMajorPicks.push(...picks);
  planner.recordRotation(multiMajorRotation, built.rotationPicks);
}
assert.strictEqual(new Set(multiMajorPicks).size, 3,
  'the next MAJ generation rotates the remaining SOC elective into the pair');

// 35. FE choices rotate too: repeated Create presses do not keep the same
// elective.
const feRotationTarget = {
  key: '2-2', year: 2, sem: '2', codes: ['FE 1'], programCode: 'BASOCIO',
  slotInfo: new Map([['FE 1', {}]]),
};
const feRotationClasses = spacedClassesFor([
  'SOC 150', 'SOC 165', 'SOC 175', 'SOC 135', 'SPAN 10', 'ANTH 120',
]);
const feRotation = { recent: {} };
const feRotationPicks = [];
for (let seed = 1; seed <= 5; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '2-2', groups: [feRotationTarget], classes: feRotationClasses,
    catalog: {}, term: 1262, rng: lcg(seed), timeBudgetMs: 2000,
    rotation: feRotation, allowOverlaps: false,
  });
  assert.strictEqual(built.ok, true, built.message);
  const pick = built.codes[0];
  assert(pick, 'the FE slot picks a live subject');
  feRotationPicks.push(pick);
  planner.recordRotation(feRotation, built.rotationPicks);
}
for (let index = 1; index < feRotationPicks.length; index++) {
  assert.notStrictEqual(feRotationPicks[index], feRotationPicks[index - 1],
    `FE rotation does not repeat ${feRotationPicks[index - 1]}`);
}
assert(new Set(feRotationPicks).size >= 4,
  'five FE generations use at least four different subjects');

// 36. Rotation is best-effort: when the fresh code's only section conflicts,
// the recent code is used instead of dropping the subject.
const rotationFallbackTarget = {
  key: '3-1', year: 3, sem: '1', codes: ['SOC 140', 'MAJ 1'], programCode: 'BASOCIO',
  slotInfo: new Map([['MAJ 1', { title: 'Sociology Major Elective' }]]),
};
const rotationFallbackClasses = [
  row('SOC 140', 'A', '7:00 AM', '8:00 AM', 'M'),
  row('SOC 150', 'A', '8:00 AM', '9:00 AM', 'M'),
  row('SOC 165', 'A', '7:00 AM', '8:00 AM', 'M'),
];
const rotationFallback = { recent: { 'MAJ/BASOCIO/SOC': ['SOC 150'] } };
const fallbackRotationBuilt = planner.buildYearSchedule({
  yearKey: '3-1', groups: [rotationFallbackTarget], classes: rotationFallbackClasses,
  catalog: {}, term: 1262, rng: lcg(3), timeBudgetMs: 2000,
  rotation: rotationFallback, allowOverlaps: false,
});
assert.strictEqual(fallbackRotationBuilt.ok, true, fallbackRotationBuilt.message);
assert.strictEqual(fallbackRotationBuilt.partial, false,
  fallbackRotationBuilt.unplaced?.join(', '));
assert(fallbackRotationBuilt.codes.includes('SOC 150'),
  'the recent MAJ code is used when the fresh code cannot fit');
assert(!fallbackRotationBuilt.codes.includes('SOC 165'),
  'the conflicting fresh MAJ code is not forced into the schedule');

// 37. Rotation never opens the programme cluster while a same-prefix subject
// exists.
const clusterGuardTarget = {
  key: '3-1', year: 3, sem: '1', codes: ['MAJ 1'], programCode: 'BASOCIO',
  slotInfo: new Map([['MAJ 1', { title: 'Sociology Major Elective' }]]),
};
const clusterGuardBuilt = planner.buildYearSchedule({
  yearKey: '3-1', groups: [clusterGuardTarget],
  classes: spacedClassesFor(['SOC 135', 'ANTH 120']),
  catalog: {}, term: 1262, rng: lcg(4), timeBudgetMs: 2000, allowOverlaps: false,
  rotation: { recent: { 'MAJ/BASOCIO/SOC': ['SOC 150', 'SOC 165', 'SOC 175'] } },
});
assert.strictEqual(clusterGuardBuilt.ok, true, clusterGuardBuilt.message);
assert(clusterGuardBuilt.codes.includes('SOC 135'),
  'the remaining degree-prefix major is used first');
assert(!clusterGuardBuilt.codes.includes('ANTH 120'),
  'the cluster stays out while the degree prefix has a live candidate');

// 38. A programme with several MAJ slots in one semester rotates them as a
// group: three distinct BIO electives now, a different mix next time.
const bioRotationGroups = planner.groupsForProgram('BSBIO');
const bioRotationGroup = bioRotationGroups.find(group => group.key === '4-1');
const bioMajorCodes = ['BIO 125', 'BIO 130A', 'BIO 131', 'BIO 134'];
const bioRotationClasses = spacedClassesFor([
  ...literalGroupCodes(bioRotationGroup), ...bioMajorCodes,
]);
const bioRotation = { recent: {} };
const bioGenerationPicks = [];
for (let seed = 1; seed <= 2; seed++) {
  const built = planner.buildYearSchedule({
    yearKey: '4-1', groups: bioRotationGroups, classes: bioRotationClasses,
    catalog: {}, term: 1262, rng: lcg(seed), timeBudgetMs: 2000,
    rotation: bioRotation, allowOverlaps: false,
  });
  assert.strictEqual(built.ok, true, built.message);
  assert.strictEqual(built.partial, false, built.unplaced?.join(', '));
  const picks = built.rotationPicks
    .filter(pick => pick.key === 'MAJ/BSBIO/BIO')
    .map(pick => pick.code);
  assert.strictEqual(picks.length, 3, 'the BSBIO MAJ slots are filled');
  assert.strictEqual(new Set(picks).size, picks.length, 'BSBIO MAJ slots never duplicate a course');
  bioGenerationPicks.push(picks);
  planner.recordRotation(bioRotation, built.rotationPicks);
}
assert.strictEqual(new Set(bioGenerationPicks[0]).size, 3,
  'three BSBIO MAJ slots use three distinct BIO electives');
assert(new Set(bioGenerationPicks.flat()).size > 3,
  'the next BSBIO generation rotates a different BIO elective into the group');

console.log('planner-schedule.test.js: curriculum groups, randomisation, GE/free-elective rules and MAJ/FE rotation pass');
