# Adding a planned course to AMIS: DOM method catalog

This is the reference for `addPlannedCourses()` in [`extension/src/amis-planner.js`](../src/amis-planner.js).
Every method below is implemented in the shipped order of the activation ladder, from the
cleanest standard DOM call to the most explicit fallback. The extension never clicks
**Enlist**; it only ever activates a control whose label is **Add**, and it advances the
planner queue only after the course appears **Bookmarked** in `#active-enlistment`.

Target flow on `https://amis.uplb.edu.ph/student/enrollment`:

1. `Open Filter/Search` opens the **Filter** dialog (`[role="dialog"]`).
2. Fill **Course Code** and **Section**.
3. Press the blue **Apply Filter** (`button.bg-blue-600…`).
4. Find the matching row (`tr.transition-all…`, `td.px-3.py-2`).
5. Activate its green **Add** (`a[href="#active-enlistment"].bg-green-500`).
6. Verify the row is **Bookmarked** inside `#active-enlistment`.

---

## 1. Input and filter trigger methods

### 1.1 Native value setter + `input` / `change` dispatch

- **How it works:** AMIS is a reactive SPA. Assigning `input.value` directly can be ignored
  by frameworks that track the previous value, so set through the prototype setter and then
  dispatch the events the framework listens to.
- **Used by:** `setTextInput()`, `fillSearchFields()`.
- **Code**

```js
const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;

setter.call(courseInput, '');                       // clear so the model sees a change
courseInput.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '' }));

setter.call(courseInput, course.courseCode);        // write the planned code
courseInput.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: course.courseCode }));
courseInput.dispatchEvent(new Event('change', { bubbles: true }));      // commit on blur-style handlers
```

- **Pros:** works with Vue, React, Alpine, and plain handlers.
- **Edge cases:** some builds re-format on `blur`; re-read `input.value` afterwards and rewrite
  once if it did not stick (`fillSearchFields()` does exactly that).
- **Fallback use:** always the first attempt.

### 1.2 `setRangeText` / `execCommand('insertText')` insertion

- **How it works:** edits the field through its text-editing API, which fires the same
  before/after input bookkeeping as typing.
- **Used by:** `setTextInput()` when the value does not match after the setter.
- **Code**

```js
if (input.value !== next) input.setRangeText(next, 0, input.value.length, 'end');
input.dispatchEvent(new Event('change', { bubbles: true }));
```

- **Pros:** reaches editors that guard the `value` property.
- **Edge cases:** no-op on `type="number"`/`email`; skip when the input is a `<select>`.
- **Fallback use:** second attempt inside the same field fill.

### 1.3 Caption and attribute based field discovery

- **How it works:** resolve the visible caption (`Course Code`, `Section`) to the control via
  `label[for]`, nested label, next siblings, wrapper scan, then `placeholder` / `aria-label` /
  `name` / `id` / `formcontrolname`.
- **Used by:** `inputForCaption()`, `searchInputs()`.
- **Code**

```js
const label = panel.querySelector('label[for], label');            // caption element
const field = document.getElementById(label.getAttribute('for'))   // explicit association
  || label.querySelector('input,textarea,select')                  // nested control
  || label.nextElementSibling?.querySelector?.('input,textarea,select'); // sibling wrapper
```

- **Pros:** survives markup changes and the dialog moving in the DOM.
- **Edge cases:** two fields may resolve to the same node; `searchInputs()` then pairs them
  positionally (`fields[index + 1]`).
- **Fallback use:** before any positional guess.

### 1.4 `<select>` section filter

- **How it works:** when **Section** is a dropdown instead of a text field, choose the option
  whose text or value matches the planned section.
- **Used by:** `setSelectValue()`.
- **Code**

```js
const option = [...sectionSelect.options].find(item => normalizeText(item.textContent) === wanted);
sectionSelect.value = option.value;
sectionSelect.dispatchEvent(new Event('change', { bubbles: true }));  // trigger the SPA listener
```

- **Pros:** exact section matching without typing.
- **Edge cases:** placeholder options such as `--`; reject when no option matches.
- **Fallback use:** automatic when the field tag is `SELECT`.

### 1.5 Apply Filter activation ladder

- **How it works:** native `.click()` first; if the results area does not change, press
  **Enter**, then submit the surrounding form.
- **Used by:** `activateFilter()`, `applyFilterControl()`.
- **Code**

```js
const before = resultsStamp();                    // text signature of the results area
apply.click();
if (await waitForStep(() => resultsStamp() !== before, 700)) return;
pressKey(apply, 'Enter');                          // keyboard activation
if (await waitForStep(() => resultsStamp() !== before, 700)) return;
apply.closest('form')?.requestSubmit?.(apply);     // last resort: form submission
```

- **Pros:** covers `<button type="submit">`, `[role="button"]`, and JS-only filters.
- **Edge cases:** double submission is harmless because filtering is idempotent.
- **Fallback use:** all three steps run in order until the results area changes.

---

## 2. Row and Add control discovery methods

### 2.1 Selector-observed green Add

- **How it works:** query the inspected markup and any green utility class.
- **Used by:** `observedAddControls()`.
- **Code**

```js
document.querySelectorAll(
  'a[href="#active-enlistment"],a[href*="active-enlistment"],a.bg-green-500,button.bg-green-500,[role="button"].bg-green-500,[class*="bg-green-"]',
);
```

- **Pros:** fastest and matches the real AMIS control exactly.
- **Edge cases:** an Add that shares its row with Remove/Enlist belongs to Active Enlistment and
  is skipped by `isEnlistmentAction()`; other controls fall through to the label and XPath passes.
- **Fallback use:** first discovery pass.

### 2.2 Label scan across all controls

- **How it works:** walk `button, a, [role=button], input[type=button], input[type=submit]`
  and keep the ones labelled `Add` (exact match first, `Add …` second). Leading glyphs such as
  `+` are stripped, and `Add to Enlistment` is accepted, while `Apply Filter`, `Remove`,
  `Search`, and `Add All` are rejected.
- **Used by:** `labelledAddControls()`, `isAddLabel()`, `addLabelScore()`.
- **Code**

```js
const controls = [...document.querySelectorAll('button,a,[role="button"],input[type="button"],input[type="submit"]')]
  .filter(node => visible(node) && /^ADD\b/.test(buttonText(node).replace(/^[^A-Z0-9]+/, '')))
  .filter(node => !isEnlistmentAction(node));   // skip rows that own Remove/Enlist buttons
```

- **Pros:** finds greyed/disabled variants and non-anchor markup.
- **Edge cases:** screen-reader text inside the button (`Add Add to enlistment`) still counts.
- **Fallback use:** when no green control exists.

### 2.2b Exact-text XPath scan

- **How it works:** ask the browser's XPath engine for any interactive or green element whose
  text contains `Add`, then keep the ones whose label is a real Add control.
- **Used by:** `textAddControls()`.
- **Code**

```js
const fold = 'translate(normalize-space(.),"abcdefghijklmnopqrstuvwxyz","ABCDEFGHIJKLMNOPQRSTUVWXYZ")';
const snapshot = document.evaluate(
  `//*[self::button or self::a or @role="button" or @onclick or @tabindex][contains(${fold},"ADD")]`,
  document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null,
);
```

- **Pros:** catches `<div class="bg-green-500">Add</div>` controls that are not real buttons and
  have no ARIA role — the markup that defeated the selector and label passes.
- **Edge cases:** still validated by label and row matching, so a green container that merely
  mentions Add is ignored.
- **Fallback use:** final discovery pass before reporting a missing Add control.

### 2.3 Row climb with structural and text heuristics

- **How it works:** take the closest `tr` / `[role=row]` / `li`; otherwise climb up to ten
  ancestors until the node contains a course entry, stopping at the filter or enlistment
  panel.
- **Used by:** `rowCandidateFor()`, `addRowMatchScore()`.
- **Code**

```js
let row = add.closest('tr,[role="row"],li');
for (let depth = 0; !row && node && depth < 10; depth++, node = node.parentElement) {
  if (/\b(APPLY FILTER|ACTIVE ENLISTMENT)\b/.test(buttonText(node))) break;
  if (looksLikeCourseEntry(node)) row = node;
}
```

- **Pros:** works for table rows, card lists, and grid divs.
- **Edge cases:** stop climbing before reaching a wrapper that holds every row.
- **Fallback use:** always after a control is found.

### 2.4 Scored course/section row matching

- **How it works:** score every row that contains the course code; require the specific
  section, prefer rows matching every planned section, and never accept a row for a different
  section.
- **Used by:** `addRowMatchScore()`, `addResultFor()`.
- **Code**

```js
const matched = plannedSections(course).filter(section => containsWholeSection(rowText, section));
if (!matched.length) return -1;                       // wrong section
let score = matched.length;
if (matched.includes(specific)) score += 4;           // the section being applied
if (matched.length === targets.length) score += 8;    // full lecture + lab match
```

- **Pros:** tolerates combined lecture/lab rows and extra columns.
- **Edge cases:** section formats like `T1L` vs `T-1L` are accepted by squashed comparison.
- **Fallback use:** replaces the old all-or-nothing `rowMatchesCourse()` check for Add.

---

## 3. Click and event dispatch methods

### 3.1 Native `HTMLElement.click()`

- **How it works:** runs the element's activation behaviour and fires a bubbling click.
- **Used by:** first rung of `activateAddControl()`.
- **Code**

```js
add.focus();
add.click();
```

- **Pros:** simplest, works with delegated and framework listeners.
- **Edge cases:** ignored if a handler needs pointer events or a trusted gesture.
- **Fallback use:** always first.

### 3.2 Prototype `click.call(element)`

- **How it works:** bypasses an own `click` property shadowing the prototype method.
- **Used by:** second rung (`prototype-click`).
- **Code**

```js
const proto = add.tagName === 'A' ? HTMLAnchorElement.prototype : HTMLButtonElement.prototype;
proto.click.call(add);
```

- **Pros:** still a real activation event, immune to instance-level overrides.
- **Edge cases:** none for anchors and buttons; guard when the prototype is missing.

### 3.3 Pointer + mouse sequence

- **How it works:** dispatch `pointerdown → mousedown → pointerup → mouseup → click` in order
  with `bubbles`, `cancelable`, and `button: 0`.
- **Used by:** `dispatchMouseFallback()`, third rung (`pointer-sequence`).
- **Code**

```js
const base = { bubbles: true, cancelable: true, view: window, button: 0 };
add.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerId: 1, buttons: 1 }));
add.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
add.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerId: 1, buttons: 0 }));
add.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
add.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
```

- **Pros:** reaches handlers bound to pointer or mouse down instead of click.
- **Edge cases:** no physical cursor movement; older engines without `PointerEvent` skip those
  steps.
- **Fallback use:** after `.click()` produced no signal.

### 3.4 Focus + keyboard activation

- **How it works:** focus the control and dispatch `keydown`, `keypress`, `keyup` for **Enter**
  and then **Space**.
- **Used by:** `pressKey()`, rungs `enter-key` and `space-key`.
- **Code**

```js
add.focus();
for (const type of ['keydown', 'keypress', 'keyup']) {
  add.dispatchEvent(new KeyboardEvent(type, {
    key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, keyCode: 13, which: 13,
  }));
}
```

- **Pros:** matches keyboard-operable anchors and buttons.
- **Edge cases:** a focused anchor may also navigate to `#active-enlistment`; that is the same
  hash AMIS already uses, so it is harmless.
- **Fallback use:** after pointer dispatch.

### 3.5 Form submission

- **How it works:** when the Add control lives inside a form, submit it with the control as the
  submitter.
- **Used by:** final rung (`form-submit`).
- **Code**

```js
const form = add.closest('form');
if (form?.requestSubmit) form.requestSubmit(add);
else form?.submit();
```

- **Pros:** covers `<input type="submit">`-style Add controls.
- **Edge cases:** `submit()` bypasses validation; only reached after every other rung failed.

---

## 4. Attribute, style, and guard unblocking methods

### 4.1 Clear disabled state

- **How it works:** remove `disabled`, `aria-disabled`, `disabled`/`is-disabled` classes, and
  restore `pointer-events`.
- **Used by:** `enableMatchedAdd()`.
- **Code**

```js
add.disabled = false;
add.removeAttribute('disabled');
add.removeAttribute('aria-disabled');
add.classList.remove('disabled', 'is-disabled', 'pointer-events-none', 'cursor-not-allowed', 'opacity-60');
add.style.pointerEvents = 'auto';
add.tabIndex = 0;
```

- **Pros:** mirrors the working Remove flow, which also unblocks Bookmarked rows.
- **Edge cases:** refuse when the control sits in `fieldset:disabled` or `[inert]`, and confirm
  with `isDisabledControl()` before activating.
- **Fallback use:** only when the matched Add is disabled.

### 4.2 Hit-test and viewport preparation

- **How it works:** the extension never moves the cursor; activation is dispatched on the node
  itself, so `scrollIntoView()` is only needed for debugging.
- **Code**

```js
add.scrollIntoView({ block: 'center', inline: 'nearest' });
```

- **Pros:** useful when recording a trace of what was activated.
- **Edge cases:** unnecessary for programmatic dispatch and can shift the page.

---

## 5. Reactive and framework hook methods

### 5.1 Native event path through the reactive root

- **How it works:** content scripts live in an isolated world, so page globals (`Vue`, `React`,
  `jQuery`) are not visible. Instead, dispatch the exact events the framework listens for on the
  real node; the events cross the world boundary.
- **Used by:** `setTextInput()`, `dispatchMouseFallback()`, `pressKey()`.
- **Code**

```js
field.dispatchEvent(new InputEvent('input', { bubbles: true, data: value }));  // model updates
field.dispatchEvent(new Event('change', { bubbles: true }));                   // validation/commit
add.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
```

- **Pros:** no page-world injection, no CSP issues, no extra permissions.
- **Edge cases:** handlers that check `event.isTrusted` cannot be satisfied by any content
  script; AMIS does not do this because the Remove flow works the same way.
- **Fallback use:** always the mechanism behind every rung.

### 5.2 Delegated handler discovery

- **How it works:** AMIS binds one handler on a table or document and filters by selector
  (`a[href="#active-enlistment"]`). Dispatching on the node with `bubbles: true` reaches it.
- **Used by:** all activation rungs.
- **Code**

```js
// no direct listener on the anchor is required
add.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
```

- **Pros:** works even when `add.onclick` and `getEventListeners(add)` are empty.
- **Edge cases:** if the handler is on `pointerdown`, the pointer sequence covers it.

---

## 6. Async verification, retry, and fallback chaining

### 6.1 Bounded polling with `waitUntil` / `waitForStep`

- **How it works:** poll a predicate on a short interval while a `MutationObserver` re-checks on
  every DOM change, with a hard timeout.
- **Used by:** `waitUntil()`, `waitForStep()`, `runFilterSearch()`.
- **Code**

```js
await waitUntil(() => Boolean(addResultFor(course)) || noSearchResults(), {
  timeout: 20000, interval: 150, description: `search results for ${course.courseCode}`,
});
```

- **Pros:** non-blocking, no `while (true)`, wakes on mutations.
- **Edge cases:** always pair with a finite timeout and a clear error message.

### 6.2 Request-accepted signal set

- **How it works:** treat the Add as accepted when any of these appear: the Bookmarked row, a
  confirmation dialog, a success toast, `aria-busy`, or the control detaching after a re-render.
- **Used by:** `addRequestSignal()`.
- **Code**

```js
const signal = () => enlistmentHasBookmarkedCourse(course) ? 'bookmarked'
  : actionConfirmationDialogs('add').length ? 'dialog'
  : (!baselineToast && /CLASS SUCCESSFULLY UPDATED|SUCCESSFULLY ADDED/.test(pageText)) ? 'toast'
  : add.getAttribute('aria-busy') === 'true' ? 'busy'
  : add.isConnected === false ? 'detached'
  : null;
```

- **Pros:** stops the ladder as soon as AMIS reacts, which prevents duplicate Adds.
- **Edge cases:** snapshot the toast text first, otherwise a stale toast reads as a new signal.

### 6.3 Ladder chaining with duplicate protection

- **How it works:** run each rung, wait up to 1.5 s for a signal, and stop immediately if the
  course row now exists in Active Enlistment.
- **Used by:** `activateAddControl()`.
- **Code**

```js
for (const [name, run] of rungs) {
  if (signal()) return name;
  if (name !== 'click' && enlistmentHasCourse(course)) return 'click';  // already accepted
  run();
  if (await waitForStep(signal, 1500)) return name;
}
```

- **Pros:** no repeated Add requests for one section.
- **Edge cases:** a detached control means AMIS re-rendered after accepting the request, so the
  ladder stops and verification takes over.

### 6.4 Confirmation dialog acceptance

- **How it works:** only real dialogs (`dialog[open]`, `[role=dialog]`, `[role=alertdialog]`,
  `.modal.show/.in`) whose text mentions the course/class and that contain an Add/Yes/OK
  control are accepted.
- **Used by:** `actionConfirmationDialogs()`, `acceptAmisConfirmation('add')`.
- **Code**

```js
const dialogs = [...document.querySelectorAll('dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"],.modal.show,.modal.in')]
  .filter(dialog => visible(dialog) && /\b(ADD|BOOKMARK)\b/.test(buttonText(dialog)));
for (const dialog of dialogs) dialog.querySelector('button')?.click();
```

- **Pros:** result rows are no longer mistaken for dialogs (the 2.4.8 Chrome bug).
- **Edge cases:** cap text length so a page-level container is not treated as a dialog.

### 6.5 Bookmarked verification with union matching

- **How it works:** gather every enlistment row for the course code, keep the Bookmarked ones,
  and require every planned section to appear in at least one of them. Lecture and lab may be
  separate rows.
- **Used by:** `enlistmentHasBookmarkedCourse()`, `completeApplySchedule()`.
- **Code**

```js
const rows = enlistmentRows()
  .filter(row => containsWholeValue(rowText(row), course.courseCode))
  .filter(row => /\bBOOKMARKED\b/.test(rowText(row)));
return plannedSections(course).every(section =>
  rows.some(row => containsWholeSection(rowText(row), section)));
```

- **Pros:** handles combined and split lecture/lab rows.
- **Edge cases:** rows still rendering are not Bookmarked yet, so poll up to 4 s before retrying.

### 6.6 Settle, verify, and retry only when the click missed

- **How it works:** the Add is a plain click that returns immediately. Before the next Add is
  fired, `settle()` confirms the previous course is Bookmarked. It only re-searches and retries
  when the course never appeared at all; a row that exists but is slow to say Bookmarked gets a
  second wait instead of a duplicate Add.
- **Used by:** `addPlannedCourses()` with the local `awaiting` / `settle()` pair.
- **Code**

```js
if (await waitForAction(() => enlistmentHasBookmarkedCourse(pending.course), 'add', BOOKMARK_WINDOW)) {
  awaiting = null; return true;                       // confirmed, nothing else to do
}
if (enlistmentHasCourse(pending.course)) {
  return waitForAction(() => enlistmentHasBookmarkedCourse(pending.course), 'add', BOOKMARK_WINDOW);
}
// The click never landed: re-search and retry once through the full ladder.
await filterCourseRows(pending.course);
const retry = addResultFor(pending.course);
return retry?.add ? triggerAddRequest(retry.add, pending.course) : false;
```

- **Pros:** one network round trip per course instead of one search plus one activation pause;
  the retry path is only paid for when something actually failed.
- **Edge cases:** a course whose row exists but is refused by AMIS ends with a concrete error
  and the overlay is released, so nothing is added twice.

### 6.7 Section-filter fallback

- **How it works:** if filtering by course plus section returns no rows, search by course code
  only (`Section` cleared or set to `--`) and let the scored row matcher pick the section.
- **Used by:** `filterCourseRows()`.
- **Code**

```js
let found = await runFilterSearch(apply, course);
if (!found && sectionInput && specificSection) {
  setFieldValue(sectionInput, sectionInput.tagName === 'SELECT' ? '--' : '');
  found = await runFilterSearch(apply, course);
}
```

- **Pros:** recovers from planner/AMIS section-format differences.
- **Edge cases:** the row matcher still refuses a different section, so nothing wrong is added.

### 6.8 LIFO `addStack`: pop a course only once it is Bookmarked

- **How it works:** every planned course is pushed onto `addStack`. The top item is searched,
  its green **Add** is clicked immediately, and it is popped only when `#active-enlistment`
  reports **Bookmarked**. The search for the next top item already runs while the current Add
  is being confirmed, so there are no fixed sleeps between courses.
- **Used by:** `addPlannedCourses()`, `retryTopAdd()`, `fireAddRequest()`.
- **Code**

```js
while (addStack.length) {
  const topCourse = addStack[addStack.length - 1];       // peek the top
  if (enlistmentHasBookmarkedCourse(topCourse)) { await popTop(); continue; }

  const result = await filterCourseRows(topCourse);       // Course Code + Section + Apply Filter
  if (result?.add) fireAddRequest(result.add, topCourse); // click, do not wait
  prefetchNext();                                         // search the next top item now

  if (!(await waitForAction(() => enlistmentHasBookmarkedCourse(topCourse), 'add', BOOKMARK_WINDOW))) {
    if (!(await retryTopAdd(topCourse, label))) throw new Error(...);
  }
  await popTop();                                         // pop only after Bookmarked
}
```

- **Pros:** matches the removal speed — one search request in flight per course, the
  confirmation is a 25 ms micro-poll on the enlistment table, and the next search is prefetched
  during that poll. No `pause()` guards the loop.
- **Edge cases:** a course already Bookmarked is popped without a request; a course present but
  not yet Bookmarked is waited on instead of being added twice; an unconfirmed click falls back
  to the full activation ladder once, then releases the overlay with a concrete error.

### 6.9 Burst removal

- **How it works:** click every Remove in the Active Enlistment table, accept any confirmation
  once, then wait for the table to go blank. Up to three rounds handle a re-render, and rows
  left over fall back to the verified sequential removal loop.
- **Used by:** `burstRemoveCourses()`.
- **Code**

```js
for (const { row, control } of enlistmentRows().map(row => ({ row, control: findRowButton(row, 'REMOVE') }))) {
  if (isDisabledControl(control) && !enableBookmarkedRemove(control, row)) continue;
  control.click();
}
await waitForEnlistmentClear(2000);
```

- **Pros:** an existing schedule clears in one round trip instead of one per row.
- **Edge cases:** never bypasses the blank gate — `runApplySchedule()` still refuses to add
  until `enlistmentIsEmpty()` passes, and a row already pressed is never pressed again.

### 6.10 Planner undo/redo history

- **How it works:** the Class Planner stores its schedule in `localStorage['room-tba-planner']`,
  so one snapshot of that value is a complete schedule state. Every render compares the stored
  value with the last snapshot: a difference pushes the previous state onto `undoStack` and
  clears `redoStack`. Undo pops `undoStack`, pushes the current state onto `redoStack`, and
  restores the snapshot; redo does the reverse.
- **Used by:** `room-tba.js` — `recordPlannerChange()`, `stepHistory()`, `restorePlan()`.
- **Code**

```js
function recordPlannerChange() {
  const current = readPlan();
  if (current === history.last) return;
  history.undo.push(history.last);
  history.redo.length = 0;
  history.last = current;
}

function stepHistory(direction) {
  const from = direction === 'undo' ? history.undo : history.redo;
  const to = direction === 'undo' ? history.redo : history.undo;
  const current = readPlan();
  const next = from.pop();
  if (current !== null) to.push(current);
  restorePlan(next);
}
```

- **Pros:** covers moves, section swaps, additions and removals with one mechanism, needs no
  cooperation from the planner app, and survives a page reload because the stacks are saved in
  `chrome.storage.local`.
- **Edge cases:** shortcuts are ignored while typing in an input; the buttons disable when their
  stack is empty or while an apply run is locked; if the planner does not repaint from the
  restored snapshot within 400 ms the page reloads so the restored schedule renders.

---

## Ordering summary

| Step | Primary | Fallback 1 | Fallback 2 | Final |
| --- | --- | --- | --- | --- |
| Bulk add | LIFO `addStack`, click + micro-poll | prefetched next search | full activation ladder on retry | concrete error after release |
| Bulk removal | one-pass Remove burst | second/third burst round | verified sequential loop | disabled-row refusal |
| Planner history | snapshot on change | Ctrl+Z / Ctrl+Y | toolbar buttons | reload when the grid ignores the write |
| Field fill | prototype setter + `input` | `setRangeText` | attribute/label rediscovery | positional pairing |
| Apply Filter | `.click()` | Enter / Space | `form.requestSubmit()` | — |
| Add discovery | green Add selector | label scan | row climb + score | section-filter retry |
| Add activation | `.click()` | prototype `click.call` | pointer sequence | Enter, Space, form submit |
| Verification | Bookmarked poll | union section match | second wait when the row exists | one ladder retry, then release UI |
