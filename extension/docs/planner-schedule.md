# Planner curriculum picker and randomized schedules

The Class Planner toolbar (injected on `https://room-tba.uplb.tools`) carries a
second row under the action bar. It organizes each programme's curriculum into
year/semester groups and can generate a randomized schedule for the selected
group. Conflict-free schedules are preferred; a subject is still placed when the
only arrangement overlaps, and the overlap count is logged.

## Which term is used

The planner tab's term is authoritative. AMIS rows are filtered to that
`term_id`; if the cache belongs to another semester, the planner asks the AMIS
tab to refresh the planner's term before scheduling. This prevents first-semester
sections from leaking into a second-semester plan, which produced missing majors,
wrong labs, and failed Add presses.

## Class refresh

The class list is cached, not re-downloaded on every AMIS load. A full load
(reload, new AMIS tab, or login) reuses the cache for the active term and only
fetches when that term has no cache at all. A small `amisClassMeta` key
(`term`, `fetchedAt`, `count`) makes that decision without reading the
multi-megabyte list.

The fetch, JSON parse and compact mapping run in the **background service
worker**, not on the AMIS page. A term has roughly 13,000 class rows and several
megabytes of JSON; doing that work in the content script blocked the AMIS page
for seconds. The page now only supplies its token and session id. Pages after
the first are fetched four at a time with no 400 ms sleep, and simultaneous
requests for the same term share one in-flight fetch. The AMIS token stays in
memory and is never written to storage. The automatic refresh waits for the
page's load/idle window and is skipped while a schedule application is active,
so it does not compete with AMIS's own requests or the Apply automation.

`amisInstructors` and `amisClassMeta` are replaced only after every page
succeeds, so a network error or an expired session keeps the last good cache
instead of leaving the planner with zero classes. Logging out clears both and
the remembered session. Switching AMIS accounts also clears them before the new
session can reuse the previous account's class list.

The planner's **Refresh classes from AMIS** button is the explicit recache
point. It returns immediately when a cache exists (`wait: false`) and records
progress in `amisClassRefresh` (`refreshing`, then `done` or `error`). The
status text is updated from that key and from the class-list storage change,
so the planner stays responsive while the background fetch finishes. With no
cache, the planner waits for the background result so Create a Schedule has
classes to use. A local sequential fetch remains only as a fallback when the
service worker cannot be reached.

The background refresh asks for 20,000 rows first, which covers a normal
~13,000-row term in one request. If AMIS rejects that size, it retries at
10,000. When a second page is needed it is prefetched at the same time as page
one, so the two responses overlap instead of adding two network round trips.
Each page is compacted as soon as it arrives, while the other pages are still
downloading. The cache, metadata and status are written once at the end, and
the overlay stops on the class-list storage change, not after another status
write.

**Create a Schedule** uses the cache immediately. If the cache is older than
15 minutes, it also starts a silent background refresh after the press. There is
no status text, toast, or blocking wait; the engine builds from the current
cache and the next run/repair sees the fresh list. The generated schedule is not
held back by the refresh.

The explicit **Refresh classes from AMIS** button and the automatic no-cache
refresh cover the timetable with the same red grid as Apply to AMIS, the
message `Please wait, refreshing classes from AMIS`, and a live stopwatch.
Inside the red block, below the message, is an `AMIS tip:` selected from the
current AMIS guidance list: Mac Chrome support, the 5–7 minute login window,
the direct-login bookmark, 1–3 tab limit, 504 hard refresh, inactive Enlist
buttons, Enlist All and second-tab handling, the 20-item search dropdown,
bookmark/remove cautions, consent timing and backups, prerequisites and unit
limits, finalization/CONFIRM warnings, prerogative steps, RoomTBA routes and
Enlistment Warnings. The tip advances to the next phrase every 2 seconds while
the overlay remains open.
Below the red block is an estimated finish. The first run uses a 5-second
complexity target (credentials + one parallel page round + O(N) mapping +
O(N) storage); later runs use the measured `firstPageMs`, `mapMs`, `saveMs`
and `pages` from `amisClassRefresh.timings` and account for page 2 overlapping
page 1. The overlay is held for at least five seconds even when the cache
arrives sooner, then follows the grid bounds and is removed. When the refresh
finishes, the plan is reconciled with AMIS's section links; only the plan's
courses are compared, and the plan is never rebuilt from scratch.

The full list is **not** written to AMIS `localStorage`: the compact cache is
about 7.8 MB, `localStorage` is typically limited to ~5 MB per origin, and it is
not readable by the background worker or the Room TBA origin. `chrome.storage`
is the extension-wide cache; `amisClassMeta` is the small pointer that makes
load-time checks cheap.

## Program default

The programme chosen in the planner belongs to the AMIS tab while it is open.
The background stores the current value per AMIS tab in
`gradesimTabPrograms`. When that AMIS tab closes, the last value is promoted to
`selectedProgram`; with several AMIS tabs, the last one closed wins. A reload
does not promote anything. A new AMIS tab reads `selectedProgram` from the URL
and restores it in the planner selector, so a temporary switch in one tab does
not change every other tab until that tab is actually closed.

## Labs, recits and TBA

A section is an offering unit: a lecture plus **one** chosen lab/recit
alternative. AMIS lists `A-1L`, `A-2L`, `A-3L`, `A-4L` under the same lecture;
those are alternatives, not four labs. Each alternative is its own candidate,
so the plan always contains exactly one lab and never multiplies it. If the
lecture section itself also carries a lab, that parent offering is kept as its
own choice; a child choice contains the parent **lecture** and one child, never
the parent's lab as well. The embedded parent lecture is added before grouping (`withEmbeddedParents`):
AMIS often returns `U-1L` with its `U` lecture only in the child's `parent`
field and no separate lecture row. Without that expansion the engine saw a
lab-only subject and the lecture disappeared from the grid. Components are
grouped even when AMIS omits a separate lecture row, and every component's
meeting time is part of the search. A component with no
usable time (`TBA`) is kept as unscheduled rather than rejecting the offering.
The generated list merges the lecture and chosen child into one row and the Add
pass presses the child row; the planner adds its lecture with it.

CPT components use the same rule: `ABE 52 B2C` and `B1C` are alternatives under
`ABE 52 B`, never standalone subjects. Grouping uses AMIS's explicit `parent`
link first and the section-name pattern as a fallback. The compact pattern is
greedy so `CD11C` belongs to `CD1`, not to a non-existent `CD` lecture. A parent
from another term is never attached to a child in this term. A numeric lecture
echo such as `W1` or `X1` is treated as an alias whenever the live base lecture
(`W`/`X`) exists and never becomes a standalone plan section; Room TBA only
offers the base section, so writing the alias would make Create a Schedule
report the course as not offered. A numeric section with no base lecture stays
usable. The planner,
the schedule engine and Apply validation all use the same
`GradeSimAmis.sectionUnit`; the planner previously had its own copy that did
not recognise `B2C`, which is why the fix could still miss in the grid.

Room TBA's own Add recognises `A-1L` but not a CPT name such as `B2C`, so it
can record only the CPT. GradeSim checks for the exact lecture after the Add
pass; when it is missing, it writes the full offering (lecture + CPT) into the
plan and reloads once. The generated row's manual **Add** uses the same check.

Room TBA's drag also replaces the whole course with the dragged offering rows.
Because its parent rule does not recognise `B2C`, dragging the lecture can drop
the CPT, and dragging the CPT can drop the lecture. After a pointer drop,
GradeSim compares the plan with the AMIS cache and reconciles only the affected
units: a missing lecture is added, a missing child is restored (the previous
child first, otherwise the first AMIS alternative), and extra child
alternatives are removed. The plan is never rebuilt from scratch. Room TBA's
Svelte store does not listen to storage events, so a changed reconcile writes
the plan and reloads the planner frame once to hydrate it. The same reconcile
runs after a class refresh, so AMIS's `parent` links win over Room TBA's
grouping.

## Free and major electives

`FE`, `FE 1..N`, `MAJ` and `MAJ 1..N` are roles, not literal course codes.

- **Assumed passed:** every literal course in a group earlier than the target
  year/semester. A midyear comes after that year's second semester. GE/elective
  placeholders are skipped. A prerequisite such as `MATH 28` from `1st Year —
  2nd Sem` therefore unlocks a course in `2nd Year — 2nd Sem`.
- **Never electives:** GEs (even when they sit under a major prefix, such as
  `PHLO 1` or `HIST 1`), master's/doctoral subjects (course number 200 and
  above), theses/dissertations, special topics, special problems, special
  studies/projects, practicum, major practice, internship, seminars, supervised
  field work/student teaching, and HK/PE/NSTP. The GE check uses the shared GE
  detector, the BSCS GE list and the catalog title, so a GE cannot enter
  through FE or MAJ.
- **FE priority and cluster:** every live course outside the entire curriculum
  that passes the exclusion and prerequisite checks falls into six categories:
  degree-prefix course (43%), related programme-cluster course (27%), language
  without prerequisites (11%), other no-prerequisite course (9%),
  prerequisite already satisfied by an earlier curriculum term (7%), and
  unknown catalog data (3%). The cluster (70%) is built by
  `programClusterFor()` from the degree's primary prefix, strong major/support
  prefixes, allow/specialization prefixes, mapped academic families, and
  related course prefixes. Examples: BS Agriculture with ABME/AAE/ABT/ANSC/
  HORT/CRSC/ENT/PPTH/SOIL; BS Statistics with CMSC/MATH/AMAT; BS Chemical
  Engineering with Chemistry (`CHEM`/`CHE`); BA Sociology with ANTH/PSY/HIST/
  POSC/ECON/SOSC/PHLO. Category totals are normalised over whichever
  categories have live sections, so a small degree-prefix pool keeps its share
  against a large unrelated pool.
- **MAJ priority:** the degree programme's prefix is scanned across the entire
  live subject database. If any live subject with that prefix exists outside
  the curriculum, general MAJ slots use **100% degree-prefix** candidates. If
  none exists, the fallback is **strictly the programme's academic cluster** —
  never unrelated allow-list or database prefixes. Courses already listed
  anywhere in the curriculum are excluded, as are GEs and non-elective titles.
  A language or statistics slot keeps its own allow list category instead of
  being replaced by the degree prefix. If neither the prefix nor the cluster
  has a candidate, the slot falls back to the FE pool.
- Duplicate flexible picks are removed by the finalist filter and local repair,
  so two FE or MAJ slots do not choose the same subject.
- **Rotation:** the planner keeps a per-programme history in `sessionStorage`
  (`gradesimPlannerRotation`), shared by every Create press for that programme.
  General MAJ slots use `MAJ/<program>/<prefix>`, language/statistics slots use
  `MAJ/<program>/<scope>`, and FE/`ELECTIVE` slots use `FE/<program>`. Codes not
  seen yet are preferred; strict MAJ rotation reserves a distinct fresh code per
  slot so two MAJ slots in one schedule cannot chase the same subject. If the
  fresh pool cannot be placed, the builder retries once with recent codes. FE
  rotation is fresh-first with a recent fallback. Once a whole pool has been
  used, the least-recently-used code is favoured so the next cycle keeps
  rotating. The history keeps the last 24 picks per category and stays in
  session storage, never in `chrome.storage.local`.
- The curriculum bar shows `FE 1`/`MAJ 1` as labels; Create a Schedule fills
  them with actual course codes. The generated list displays codes only.

## Reveal and custom schedule

`PREDICT MY NEXT SEMESTER SCHEDULE` is the single reveal button in the planner
action bar (the duplicate under the curriculum controls was removed). It runs
the same randomized generator but holds the result behind a three-act
“Enlistment Vault” stage: obsidian scanlines and spotlight, amber/crimson
tension palette, fast-to-slow course reels, a 3–2–1 lock-in countdown, pulsing
heartbeat card, progress bar, and a skip control. It starts before generation,
so the AMIS wait is part of the show, and remains for at least 5.2 seconds. CSS
compositor animations keep the stage moving while a synchronous
`buildYearSchedule` pass is running.

The bundled `media/drumroll.mp3`, `media/heartbeat.mp3` and `media/clap.mp3`
provide the Act I–III sound bed. They are packaged with the extension in every
browser build and are only played by the reveal. If autoplay is blocked, the
visual show is unchanged.

The reveal prompt is preceded by the exact warning `WARNING ! This will be the
schedule you'll get next semester. This will be your fate and destiny`. The
reveal card then puts the rendered predicted timetable first, followed by the
exact headline `CONGRATULATIONS (or not) THIS WILL BE YOUR SCHEDULE FOR AMIS`,
a clean/chaotic overlap verdict, the course list, and:

- **Download Schedule Image** — a PNG rendered from the generated timetable by
  `scheduleImageDataUrl`; it downloads only on a real click.
- **Apply to AMIS** — closes the card and opens the normal overwrite
  confirmation, red-grid lock, and AMIS automation.
- **Keep Editing** — returns to the planner with Undo/Redo and the generated
  schedule already synced.

No `.ics` file is ever downloaded automatically. A reveal that commits through
the planner-reload path stores a short-lived session payload and reopens after
the reload. `Create a Schedule` uses the same amber-to-crimson gradient as the
predict button.

The curriculum dropdown places **Add your own schedule** directly below
`Choose year and semester` and styles the option bold blue; selecting it does
not recolor the rest of the control. The editor uses the site’s light
bordered-card language: the subject search field sits in its own compact box
with a separate bold-green `Add` box to its right. Each added course is an
encompassing card with an italic `Input N` label, bold subject code, subject
name directly underneath, and a red `Remove` rectangle. The header carries a
subject-count pill and a Clear action that disables when empty; an empty-state
card explains the next step. Each input is an actual subject code searched
through the live AMIS subject datalist and validated before it is added. If the
live AMIS class list is missing, pressing Add automatically runs the class
refresh first and retries the subject. Only the subject is needed — GradeSim
chooses a fitting section and still places subjects even if an overlap remains.

## Apply validation

**Apply to AMIS** validates the stored active plan, not course search results.
Earlier it read every `[data-amis-instructor]` span, including spans rendered
for search results, so unplanned sections could look like conflicts. Planned
courses now come from the plan storage. Validation uses the plan's own
`schedule` strings in the planner's accepted format (`TTh 08:30AM-11:30AM`);
live-cache and DOM-derived times are excluded. A lecture and its own child are
one unit; two different child alternatives are still conflict-checked. UPLB
course codes may contain periods (`ENSC 10.1`, `BA 114.2`); the Apply payload
validator accepts them instead of rejecting the whole plan.

The **New schedule application done.** notice is click-through, sits below the
AMIS header, and fades after 6 seconds (12 seconds for an error), so it cannot
block the account menu.

## Schedule repair

Two safety nets keep a lecture from colliding with a GE, a major, or another
subject:

1. **Engine repair.** After the search chooses a leaf, `repairCandidate` looks
   for an avoidable overlap and moves one subject to another section or
   alternative that fits every other placement. It uses the complete
   lecture+lab meeting list and never duplicates a course code.
2. **Plan repair.** After the automatic Add, `repairPlanConflicts` reads the
   planner’s actual stored times, re-runs the same conflict check Apply uses,
   and switches the conflicting course through the planner’s own Add control.
   It uses strict fitting, so it never chooses another overlapping section. It
   tries every conflict pair and both sides — majors, HK and NSTP included — and
   the busy set excludes only the offering unit being replaced, so other HK 12
   activities remain protected. The generated list is refreshed from the
   repaired plan. If no fitting section exists, the conflict remains visible
   instead of being hidden.

## HK 12 and NSTP

HK 12 is one code with many activities. The adder inspects every activity card,
matches the activity title loosely, and checks the plan by offering unit before
pressing Add. A section already recorded in the plan is never pressed again, so
it cannot trigger a fallback write or reload. NSTP uses the same path.

## Curriculum groups

Course codes only, exactly as printed on the 2018 BSCS sheet:

| Group | Codes |
| --- | --- |
| 1st Year — 1st Sem | `CMSC 12`, `CMSC 56`, `ETHICS 1`, `MATH 27`, `STS 1`, `HK 11` |
| 1st Year — 2nd Sem | `ARTS 1`, `CMSC 21`, `CMSC 57`, `MATH 28`, `KAS 1 / HIST 1`, `HK 12 or 13` |
| 2nd Year — 1st Sem | `CMSC 22`, `CMSC 123`, `CMSC 130`, `CMSC 150`, `PI 10`, `HK 12 or 13`, `NSTP 1` |
| 2nd Year — 2nd Sem | `CMSC 23`, `CMSC 100`, `CMSC 127`, `CMSC 131`, `STAT 101`, `HK 12 or 13`, `NSTP 2` |
| 3rd Year — 1st Sem | `COMM 10`, `CMSC 124`, `CMSC 125`, `CMSC 132`, `CMSC 141`, `CMSC 170` |
| 3rd Year — 2nd Sem | `CMSC 128`, `CMSC 137`, `CMSC 142`, `CMSC 173`, `CMSC 180`, `GE` |
| 3rd Year — Midyear | `CMSC 198` |
| 4th Year — 1st Sem (Thesis) | `CMSC 199`, `CMSC 200`, `ENG 10`, `GE`, `ELECTIVE`, `ELECTIVE` |
| 4th Year — 2nd Sem (Thesis) | `CMSC 200`, `GE`, `ELECTIVE` ×4 |
| 4th Year — 1st Sem (SP) | `CMSC 190`, `CMSC 199`, `ENG 10`, `GE`, `ELECTIVE` ×3 |
| 4th Year — 2nd Sem (SP) | `CMSC 190`, `GE`, `ELECTIVE` ×4 |

Either-or slots (`KAS 1 / HIST 1`, `HK 12 or 13`) are resolved to whichever
course has a live section that term.

## GE electives

`HUM 3`, `KAS 4`, `MATH 10`, `PHILARTS 1`, `PHILO 1`, `PS 21`, `SAS 1`,
`SCIENCE 10`, `SCIENCE 11`, `SOSC 3`, `WIKA 1` — codes only.

## Where it lives

The picker is mounted inside the planner's left sidebar, directly under the
degree-programme selector, and re-attached whenever the planner re-renders that
area. The planner's own course-chip list in that area is hidden, so the sidebar
shows just **Your program** and **CURRICULUM**.

## Which curriculum is shown

The **CURRICULUM** dropdown follows the **Your program** selection and is built
from the UPLB programme database in `curriculum.js`:

- `BSCS` uses the curated 2018 sheet, including the `GE`, `ELECTIVE`, Thesis and
  SP groups.
- Every other programme is grouped from its own `majorCourse` year/semester
  data, e.g. `BSMATH` → `1st Year — 1st Sem`, `1st Year — 2nd Sem`, `…`.
- A repeated enrollment written `CHE 200 (2)` is searched and added as
  `CHE 200`; the parenthesized number is a curriculum accounting marker, not an
  AMIS course code.

A new AMIS tab starts on the saved programme default; a reload keeps the tab’s
session choice. The curriculum dropdown then lists that programme’s groups.
When no default or session choice exists, both start empty until a programme is
selected in **Your program**. **Display All Subjects** then lists every subject
of the chosen programme.

## Clicking a subject

Every subject pill is a button. Clicking it picks a random live section, merges
it into the plan, and pushes the previous plan onto the undo stack. Overlapping
sections are still placed; the planner shows the overlap. `GE` and `ELECTIVE`
pills are labels, not buttons — Create a Schedule fills those roles. If AMIS
section data has not arrived yet, the row says so instead of placing anything.

## Undo and Create a Schedule

Create a Schedule is one history entry. While the tab is cleared, sections are
pressed and conflicts are repaired, history recording is suspended. The final
plan is committed once: **Undo** removes the whole generated schedule, **Redo**
restores it. A single subject click still records its own entry. History writes
are queued and awaited before a planner reload, so the entry survives the
navigation. Undo/Redo are disabled while a generation, preparation or apply is
running.

Room TBA's Svelte store does not listen to `storage` events, so writing a
restored snapshot to `localStorage` alone does not repaint the grid. Undo/Redo
therefore write the snapshot, persist the history, and reload the planner frame
once to hydrate it. The same one-time reload is used after a drag/refresh unit
reconcile.

## How a planned section reaches the grid

The planner renders its timetable from its own Svelte store, so a plan written
to `localStorage` behind a live page cannot repaint the grid. Insertion therefore
clicks the planner's own controls, in this exact order:

1. Type the course code into `#planner-course-search`.
2. Open the matching `.course-item` with `.course-item__header` (one click).
3. Click `.section-row__toggle` for the planned section (one click; this is the
   same handler as a normal add). The control's `aria-pressed="true"` is the
   success signal.
4. If any section cannot be pressed, write the complete plan in the planner's
   own schema and reload the planner once so it hydrates the plan.

The written schema is the planner's, not ours:

```json
{
  "v": 1,
  "plans": [{
    "id": "<uuid>",
    "label": "3rd Year - 2nd Sem",
    "termId": 1262,
    "sections": [{
      "courseCode": "CMSC 128",
      "section": "T-3L",
      "type": "LEC",
      "schedule": ["T 9:00 AM-10:00 AM", "TH 9:00 AM-10:00 AM"],
      "roomCode": "ICS 1",
      "courseTitle": null
    }]
  }],
  "activePlanIdByTerm": { "1262": "<uuid>" }
}
```

`schedule` must be an array of single-meeting strings. A bare string is silently
dropped by the planner's `parsePlanner`, which is why earlier written plans
looked empty.

The AMIS apply lock is heartbeat-based: the AMIS tab refreshes
`amisApplyHeartbeat` every five seconds, and the planner treats an apply with no
heartbeat for three minutes as abandoned, clears the red overlay and re-enables its
controls. The overlay also offers **Unlock the planner** for an AMIS tab that was
closed or never opened. The same stale guard prevents AMIS from resuming an old
apply later.

## Create a Schedule choices

Pressing **Create a Schedule** asks where the result belongs:

- **New plan tab** presses the planner's own `.planner-tab__tool--new`, waits for
  the active plan id to change, and adds the sections there.
- **Replace this tab** presses the planner's `.planner-offering__remove` controls
  until the tab is empty, then adds there. If a Remove control does not register,
  the section is removed through the search panel's `Added` toggle.
- **Cancel** leaves the planner unchanged.

The fallback plan write targets the chosen plan id, so it never creates a second
tab. Courses with no live section are listed in a six-second bottom-left toast;
the list is saved with the generated schedule so it survives the one-time reload.

## Create a Schedule (randomized generation + repair)

The engine picks uniformly among the diverse clean finalists, so pressing
**Create a Schedule** again produces a different clean arrangement when one
exists. A single best score is never forced.

The data-driven engine follows the randomized-candidate/repair/validation
recommendations:

1. **Random candidate generation** — choose a random available section group
   for each slot. Candidate generation is allowed to overlap, so the search
   explores alternatives rather than locking into a first-fit order.
2. **Conflict measurement** — count missing slots, duplicate course codes,
   out-of-window meetings, and overlapping student meetings. This is a
   single-student timetable, so simultaneous classes are conflicts only when
   their day/time blocks overlap for that student's selected schedule.
3. **Local repair** — select an implicated/flexible course and try another
   section. If a single move stalls, try swapping conflicting assignments.
   Simulated-annealing acceptance permits a temporary worse move early in a
   bounded repair run, helping escape local minima.
4. **Strict validation** — a candidate is retained only when all slots are
   filled, codes are distinct, meetings fit Monday–Saturday 7:00 AM–7:00 PM,
   and no intervals overlap. A soft score can never make an invalid candidate
   eligible.
5. **Optimization** — valid schedules are scored with
   `Z = 1·V + 2·B + 1.5·I + 4·W`, where `V` is vacant minutes between classes,
   `B` is daily workload imbalance, `I` is idle time beyond two hours, and `W`
   counts unusually early or late classes.
6. **Diversity selection** — keep up to five distinct valid alternatives and
   return a random finalist, not a repeatedly fixed first result.
7. **Bounded fallback** — after the random-repair budget, run MRV/CSP
   backtracking; if that also finds no full arrangement, return the best
   non-conflicting partial placement and list the unplaced subjects.

### Final fallback: exhaustive brute force

When repair and CSP both fail, the engine enumerates the **full section
cartesian product** as a pruned depth-first walk:

- The subject with the fewest sections is expanded first, so collisions prune
  whole sub-trees early.
- Every leaf that passes the strict validator is scored; the best score is known
  exactly once the walk completes.
- The walk is capped at **400 000 combinations** or **2 500 ms**; the result
  reports `exhaustive: true` when the whole space was covered and
  `exhaustive: false` when the cap was reached.
- If no leaf is valid, the best partial placement is returned and the subjects
  that could not fit are named — the extension never claims an invalid schedule.
- Small spaces (≤ 50 000 combinations) are brute forced even when a randomized
  schedule already exists, so the planner gets the provably best arrangement.
  Equal-scoring optima are chosen at random, so pressing again still varies.

Every attempt is recorded (`✓`/`✗` plus its method) and logged. The generated
list in the sidebar is the source of truth for what was planned; the grid is
updated by pressing the planner's own Add controls.

The search is bounded per method (3000 ms each) and yields between methods, so
the page keeps responding. Search stats (generated, feasible, finalists, score)
are logged rather than poured into the status line.

`GE` slots pick a random GE elective from the list; `ELECTIVE` slots pick a live
course outside the programme's curriculum.

## Display All Subjects

Toggles the chip row between the selected group and every curriculum code.

## Testing

`extension/planner-schedule.test.js` covers the curriculum groups, GE and
elective rules, randomized search, overlap-allowed placement, strict rejection
of malformed candidates, diversity, objective ranking, and clean failure paths.
