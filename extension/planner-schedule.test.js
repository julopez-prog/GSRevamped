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
assert.strictEqual(mismatched.ok, false, 'another semester’s rows are never scheduled');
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

// 11. Hard window: classes must stay inside 7:00 AM – 7:00 PM.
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

console.log('planner-schedule.test.js: curriculum groups, randomisation, GE and free-elective rules pass');
