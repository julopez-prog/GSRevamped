// Self-check for curriculum helpers. Run: node extension/curriculum.test.js
const assert = require('assert');
const {
  UPLB_PROGRAMS,
  isGECourse,
  isNonGwaCourseCode,
  countCompletedGE,
  genericRequirementCourses,
  getCompletedRequirementSlotCodes,
  activeProgramCourses,
  specializationLabel,
  detectSpecialization
} = require('./src/curriculum.js');

assert.strictEqual(isGECourse('ARTS 1', 'Critical Perspectives in the Arts'), true);
assert.strictEqual(isGECourse('GE 1', 'General Education'), true);
assert.strictEqual(isGECourse('CMSC 12', 'Foundations of Computer Science'), false);
assert.strictEqual(isNonGwaCourseCode('HK 11'), true);
assert.strictEqual(isNonGwaCourseCode('NSTP 1'), true);
assert.strictEqual(isNonGwaCourseCode('ARTS 1'), false);

const completed = [
  { code: 'ARTS 1', title: 'Critical Perspectives in the Arts' },
  { code: 'COMM 10', title: 'Critical Perspectives in Communication' },
  { code: 'HK 11', title: 'Human Kinetics' },
  { code: 'NSTP 1', title: 'National Service Training Program I' }
];
assert.strictEqual(countCompletedGE(completed), 2);

const bscsSlots = genericRequirementCourses(UPLB_PROGRAMS.BSCS);
assert.strictEqual(bscsSlots.filter(c => c.genericRequirement === 'ge').length, 3);
assert.deepStrictEqual(
  UPLB_PROGRAMS.BSCS.majorCourses.filter(c => ['ETHICS 1', 'STS 1', 'ARTS 1', 'KAS 1', 'PI 10', 'COMM 10'].includes(c.code)).map(c => c.code),
  ['ETHICS 1', 'STS 1', 'ARTS 1', 'KAS 1', 'PI 10', 'COMM 10']
);
assert.strictEqual(bscsSlots.filter(c => c.genericRequirement === 'hk').length, 4);
assert.strictEqual(bscsSlots.filter(c => c.genericRequirement === 'nstp').length, 2);

const doneSlots = getCompletedRequirementSlotCodes(completed, UPLB_PROGRAMS.BSCS);
assert.strictEqual(doneSlots.has('GE 1'), false);
assert.strictEqual(doneSlots.has('GE 2'), false);
assert.strictEqual(doneSlots.has('GE 3'), false);
assert.strictEqual(doneSlots.has('HK 11'), true);
assert.strictEqual(doneSlots.has('HK 2'), false);
assert.strictEqual(doneSlots.has('NSTP 1'), true);
assert.strictEqual(doneSlots.has('NSTP 2'), false);

const oneListedGE = {
  geCoursesRequired: 2,
  majorCourses: [{ code: 'ARTS 1', title: 'Critical Perspectives in the Arts', units: 3 }]
};
const listedOnly = getCompletedRequirementSlotCodes([{ code: 'ARTS 1', title: 'Critical Perspectives in the Arts' }], oneListedGE);
assert.deepStrictEqual(Array.from(listedOnly), []);

// Tracks: CMSC 190 (SP, 18 free elective units) or CMSC 200 (thesis, 15), never both.
const { detectTrack, getPlannerCourses, trackCourses, getFreeElectiveUnits } = require('./src/curriculum.js');
const BSCS = UPLB_PROGRAMS.BSCS;
const codesOf = list => list.map(c => c.code);
const feUnits = list => list.filter(c => c.genericRequirement === 'elective').reduce((s, c) => s + c.units, 0);

const spPlan = getPlannerCourses(BSCS, 'sp');
assert.ok(codesOf(spPlan).includes('CMSC 190'));
assert.ok(!codesOf(spPlan).includes('CMSC 200'));
assert.strictEqual(feUnits(spPlan), 18);

const thesisPlan = getPlannerCourses(BSCS, 'thesis');
assert.ok(codesOf(thesisPlan).includes('CMSC 200'));
assert.ok(!codesOf(thesisPlan).includes('CMSC 190'));
assert.strictEqual(feUnits(thesisPlan), 15);

// Unknown track falls back to the program default (SP for BSCS).
assert.ok(codesOf(trackCourses(BSCS, undefined)).includes('CMSC 190'));
assert.strictEqual(getFreeElectiveUnits('thesis', BSCS), 15);

// Detection counts the course being taken now (no grade) and ignores drops.
assert.strictEqual(detectTrack([{ courseCode: 'CMSC 200', grade: null }], BSCS), 'thesis');
assert.strictEqual(detectTrack([{ code: 'CMSC 190', grade: '' }], BSCS), 'sp');
assert.strictEqual(detectTrack([{ courseCode: 'CMSC 200', grade: 'DRP' }], BSCS), null);
assert.strictEqual(detectTrack([{ courseCode: 'CMSC 12', grade: '1.00' }], BSCS), null);
// Longest code wins: AAE 200A is the MFP track, not thesis AAE 200.
assert.strictEqual(detectTrack([{ code: 'AAE 200A' }], UPLB_PROGRAMS.BSAAE), 'mfp');

// Data quality for the low-confidence banner (#79).
const { getProgramDataQuality } = require('./src/curriculum.js');
assert.deepStrictEqual(getProgramDataQuality('BSCS'), { confident: true, reasons: [] });
assert.strictEqual(getProgramDataQuality('BAPHILO').confident, true);
UPLB_PROGRAMS.SOON = { ...UPLB_PROGRAMS.BSCS, available: false };
assert.strictEqual(getProgramDataQuality('SOON').confident, false);
delete UPLB_PROGRAMS.SOON;
assert.strictEqual(getProgramDataQuality('NOPE').confident, false);

const CHE = UPLB_PROGRAMS.BSCHE;
const units = list => list.reduce((s, c) => s + c.units, 0);
assert.ok(codesOf(getPlannerCourses(CHE, null, 'general')).includes('CHE 191'));
const pulpPlan = getPlannerCourses(CHE, null, 'pulp');
assert.ok(codesOf(pulpPlan).includes('FPPS 111') && !codesOf(pulpPlan).includes('CHE 191'));
assert.strictEqual(units(CHE.specializations.pulp.majorCourses) + 9, 165);
assert.strictEqual(units(CHE.specializations.sugar.majorCourses) + 9, 163);
assert.ok(activeProgramCourses(CHE, 'pulp').some(c => c.code === 'FPPS 111'));
assert.ok(!activeProgramCourses(CHE, 'pulp').some(c => c.code === 'CHE 191'));

assert.strictEqual(specializationLabel(UPLB_PROGRAMS.BSAGRI), 'Major');
assert.strictEqual(specializationLabel(UPLB_PROGRAMS.BSFOR), 'Stream');
assert.strictEqual(specializationLabel(UPLB_PROGRAMS.BSABME), 'Track');
assert.strictEqual(specializationLabel(UPLB_PROGRAMS.BSABE), 'Specialization');
assert.strictEqual(specializationLabel(UPLB_PROGRAMS.BSCS), 'Specialization');

assert.strictEqual(detectSpecialization(CHE, [{ code: 'FPPS 111' }]), 'pulp');
assert.strictEqual(detectSpecialization(CHE, [{ code: 'SUTC 148' }]), 'sugar');
assert.strictEqual(detectSpecialization(CHE, [{ code: 'FPPS 111', result: 'failed' }]), null);

assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BSHE, [{ code: 'CERP 162' }]), 'hsp');
assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BSHE, [{ code: 'HFDS 135' }]), 'hfd');
assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BSHE, [{ code: 'SDS 152' }]), 'soctech');

assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BSAGRI, [{ code: 'ENT 101' }]), 'entomology');
assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BSAGRI, [{ code: 'PPTH 101' }]), 'plant_pathology');
assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BSAGRI, [{ code: 'WSC 101' }]), 'weed_science');

assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BACOMM, [{ code: 'SPCM 151' }]), 'speech');
assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BACOMM, [{ code: 'THEA 151' }]), 'theatre');
assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BACOMM, [{ code: 'ENG 151' }]), 'writing');

assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BSABE, [{ code: 'AFBE 155' }]), 'afbe');
assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BSABE, [{ code: 'LWRE 177' }]), 'lwre');

assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BSEE, [{ code: 'EE 177' }]), null);
assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BSEE, [{ code: 'EE 177' }, { code: 'EE 162' }]), 'power');

assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BSABIO, [{ code: 'ABT 120' }]), 'animal');
assert.strictEqual(detectSpecialization(UPLB_PROGRAMS.BSABIO, [{ code: 'ABT 140' }]), 'crop_protection');

console.log('curriculum.test.js: all assertions passed');
