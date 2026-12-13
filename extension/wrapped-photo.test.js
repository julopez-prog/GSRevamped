const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const elements = new Map();
const element = id => {
  if (!elements.has(id)) elements.set(id, { value: '', textContent: '', checked: true, disabled: false });
  return elements.get(id);
};
const drawn = [];
const ctx = new Proxy({ measureText: () => ({ width: 0 }), drawImage: (...args) => drawn.push(args) }, {
  get: (target, key) => target[key] ?? (() => {}),
});
let revoked = 0;
let broken = false;
const popup = vm.createContext({
  document: { addEventListener() {}, getElementById: element, fonts: { load: async () => {} } },
  URL: { createObjectURL: () => 'blob:photo', revokeObjectURL: () => revoked++ },
  Image: class {
    naturalWidth = 300;
    naturalHeight = 100;
    async decode() { if (broken) throw new Error('broken image'); }
  },
});
for (const file of ['curriculum.js', 'requirements.js', 'popup.js']) {
  vm.runInContext(fs.readFileSync(require.resolve(`./src/${file}`), 'utf8'), popup);
}
vm.runInContext('redrawTin = () => {};', popup);

(async () => {
  const input = element('wrappedPhotoFile');
  input.files = [{ type: 'image/png', size: 100 }];
  await popup.loadWrappedPhoto({ currentTarget: input });
  const photo = vm.runInContext('wrappedPhotoImage', popup);
  assert.ok(photo);
  assert.equal(revoked, 1);
  assert.equal(input.disabled, false);
  assert.equal(input.value, '');

  input.files = [{ type: 'text/plain', size: 100 }];
  await popup.loadWrappedPhoto({ currentTarget: input });
  assert.match(element('wrappedPhotoError').textContent, /under 10 MB/);
  input.files = [{ type: 'image/png', size: 11 * 1024 * 1024 }];
  await popup.loadWrappedPhoto({ currentTarget: input });
  assert.match(element('wrappedPhotoError').textContent, /under 10 MB/);
  assert.equal(revoked, 1);

  broken = true;
  input.files = [{ type: 'image/png', size: 100 }];
  await popup.loadWrappedPhoto({ currentTarget: input });
  assert.match(element('wrappedPhotoError').textContent, /couldn't be opened/);
  assert.equal(vm.runInContext('wrappedPhotoImage', popup), photo);
  assert.equal(input.disabled, false);
  assert.equal(element('wrappedExport').disabled, false);
  assert.equal(revoked, 2);
  broken = false;

  element('programSelect').value = 'BSCS';
  const canvas = { getContext: () => ctx };
  for (const frame of ['sem', 'id', 'tin', 'note', 'tray', 'open']) {
    drawn.length = 0;
    await popup.drawTinFrame(canvas, {
      frame, title: 'Test', value: '2.0000', subtitle: '1st sem AY 2026-2027', units: 18,
      sems: [], badges: [], highlights: [{ label: 'Best', name: 'CMSC 12', detail: 'Grade 1.00' }], extra: '',
    });
    const crop = drawn.find(args => args[0] === photo);
    assert.ok(crop, `${frame} includes the chosen photo`);
    assert.equal(crop.length, 9);
    assert.ok(crop[1] > 100 && crop[1] < 150, `${frame} crops the landscape photo centrally`);
    assert.ok(Math.abs(crop[2]) < 1e-10);
    assert.ok(Math.abs(crop[4] - 100) < 1e-10);
    assert.equal(canvas.width, 1080);
    assert.equal(canvas.height, 1920);
  }
  element('wrappedCard').value = 'lunch';
  drawn.length = 0;
  await popup.drawTinFrame(canvas, { frame: 'sem', title: 'Test', value: '2.0000', subtitle: '1st sem AY 2026-2027', units: 18 });
  assert.ok(drawn.find(args => args[0] === photo), 'the lunch tray includes the chosen photo');
  element('wrappedCard').value = 'tin';
  element('wrappedPhoto').checked = false;
  drawn.length = 0;
  await popup.drawTinFrame(canvas, { frame: 'open', value: '20%', subtitle: '', title: '', extra: '' });
  assert.ok(drawn.every(args => args[0] !== photo));
  console.log('wrapped-photo.test.js: local images, validation, cleanup and all six card crops pass');
})().catch(error => { console.error(error); process.exitCode = 1; });
