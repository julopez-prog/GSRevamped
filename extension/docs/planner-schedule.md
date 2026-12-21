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

## Dotted `.1` laboratories and drag robustness

AMIS encodes some paired lecture/lab courses as separate course codes with a
`.1` suffix (for example `CHEM 18` lecture and `CHEM 18.1` laboratory, plus
`ENSC 10`/`10.1`, `PHYS 51`/`51.1`, `BIO 11`/`11.1`). Two issues affected those
labs in Room TBA's planner:

- **Duplicate rows from prefix queries.** `/api/classes?course_code=` is a
  prefix filter, so fetching alternatives for `CHEM 18` also returns all
  `CHEM 18.1`, `CHEM 180`, `CHEM 181`, etc. rows; a plan containing both
  `CHEM 18` and `CHEM 18.1` fetched `CHEM 18.1` twice and concatenated the
  rows. `PlannerScreen` now filters each fetch result to its exact requested
  course code and dedupes rows by `termId::courseCode::section::type`;
  `groupClassesByOffering` also merges duplicate course/section/type rows so
  `alternativeOfferings`, `findSchedules`, class search, and drag ghosts stay
  unique. `PlannerGrid` dedupes ghost target slots and uses a collision-proof
  key including section, start/end time and index, which removes the Svelte
  `each_key_duplicate` crash that made `.1` lab drags do nothing.
- **Numeric-only lab section names.** Sections such as `10L`..`16L` belong to
  a lab-only course code (`CHEM 18.1`); they must not be parsed as children of
  lecture section `1` by the compact `^(.+)\d+[A-Z]+$`/`\dL` patterns. The
  section-parent rules in Room TBA (`parentLectureSection`,
  `parentCandidatesOf`) and GradeSim (`sectionUnit`, `parentCandidatesOf`,
  Room TBA alias mirror) now require a leading letter before digits, so `1L`,
  `9L`, `10L`..`16L` stay standalone while `ST11L`, `CD11C`, `UV11R`, `B2C`
  keep their existing parent behavior. Course-code parsing for search
  suggestions and AMIS DOM/enrollment identity now also accepts dotted
  numbers like `CHEM 18.1` and `ENSC 10.1`.

For the Snipping Tool/focus-loss drag bug, `PlannerGrid` keeps its primary
block pointer handlers but adds window-level `pointermove`/`pointerup`/
`pointercancel` fallbacks while a drag is active; releasing over a dashed ghost
still commits the section swap even if pointer capture was lost. `blur`,
`visibilitychange` (hidden), `pagehide`, and `Escape` cancel the drag and clear
the dashed ghosts, and cancellation does not leave the post-drag click guard
set (so the next tap selects normally). The pending/long-press touch state is
also cancelled on those focus/visibility events.

GradeSim also repairs older deployed Room TBA builds (those without
`data-room-tba-plan-sync="1"`) without intercepting drags or patching the
timetable DOM. A document-start main-world content script (`room-tba-page.js`,
`world: "MAIN"`) wraps `Array.prototype.flatMap` for the planner's combined
`Promise.all` per-course fetch result shape (`{ code, ok, rows }[]`) and dedupes
rows by `termId::courseCode::section::type`. That is the same combined result
`PlannerScreen` groups into `courseRows`; deduping before grouping removes the
duplicate section rows created when both `CHEM 32` and `CHEM 32.1` are in the
plan (the DB prefix query and live overlay both return the longer code's rows),
so Room TBA's own native Svelte drag can start and drop without
`each_key_duplicate`. Because the page's real planner store updates, the grid
overlap lanes, conflict outlines, conflict list, sidebar cards and persisted
localStorage stay in sync in the drop frame ? no iframe reload and no DOM-only
swap that leaves half the timetable stale. The same document-start bridge
resolves Room TBA's loaded planner chunk (via `performance` resource URLs) and
finds the exported `plannerStore` singleton whose Svelte `$state` fields expose
`plans`/`activePlanIdByTerm` setters; on `gradesim:planner-plan` it writes the
saved plan into those fields, calls the store's `persist()` path for
localStorage/account sync and bumps a sync-tick attribute so the content script
can confirm the in-place hydration. While a block drag is active or in
its short post-drop cooldown, the content script posts
`ROOM_TBA_LOCAL_SWAP_ACTIVITY` to the AMIS dialog parent; the parent suppresses
its red-grid `Loading classes, please wait...` overlay for that window even if
a background frame load races in.

Deployed Room TBA's ghost renderer only splits alternatives sharing the exact
same start/end slot, so overlapping alternatives with different lengths (for
example `CHEM 32.1` Thursday `7L` 7?1, `12L` 10?4 and `8L` 1?7) stacked
full-width and hid the lower boxes from `elementFromPoint`. The content script
re-lanes every active `.planner-ghost` by its actual top/height interval during
`render()`, keeping `[data-ghost]` nodes and the page's own hover/drop handlers
intact. The extension skips this on plan-sync builds because those precompute
their own drop rects and already lay out overlapping alternatives in lanes in
`PlannerGrid`. Deployed Room TBA's drag cleanup only listens on the block, so a
Snipping Tool/focus-loss or hidden-visibility interruption would leave its
drag state, ghosts or touch long-press timer armed; the content script's block
pointer listener tracks the pressed label and dispatches a synthetic
`pointercancel` to it on `blur`, `pagehide`, or hidden `visibilitychange`, which
runs Room TBA's own cleanup without touching the plan.

## Planner warm-up (abstraction)

The planner dialog is prewarmed when the AMIS content script detects a
logged-in AMIS page, not when the user clicks **Open planner**. The content
script reads `enlisted`, `selectedProgram` and `amisPlannerTab`
(`chrome.storage.local`), resolves the active term from AMIS's
`/scheduled-features/student_enlistment?role=student` endpoint, and mounts the
last-used tab's iframe (`Course planner` or `Class schedule`) inside a closed
`<dialog>` in the shadow root. The iframe boots, runs its READY handshake and
(for Room TBA) receives `ROOM_TBA_LIVE_CLASSES` and imports the encoded AMIS
plan while hidden. `warmPlannerDialog()` is idempotent and cached per session;
only the saved active tab is prewarmed, and the inactive tab still mounts
lazily on its first tab switch.

Clicking **Open planner** calls `controller.show()`, which opens the existing
dialog synchronously with `showModal()`, re-attaches the live-class sender,
refreshes the status text and sends the cached live rows if Room TBA is active.
No iframe is created, no enrollment bootstrap is repeated and no loading text
paints. If the prewarm is still in flight when the user clicks, the click waits
for that same warm promise and then reveals the dialog; a failed prewarm
resets cleanly and retries on the next click. If the click happens while
logged out, the normal session-ended logout path runs instead.

The dialog stage carries a red-grid loading fallback
(`data-gradesim-planner-loader`) over the iframe area, matching the class
refresh overlay. It shows the exact message `Loading classes, please wait`, a
live `⏱ 0.0s` stopwatch updated every 100 ms and an `AMIS tip:` line rotated
every 2 seconds from the same AMIS guidance list. It is visible only while the
dialog is open and the active tab is not ready: clicking **Open planner** before
the prewarmed iframe sends `GRADESIM_PLANNER_READY` or `ROOM_TBA_PLANNER_READY`,
switching to a lazily mounted tab that is still loading, or an iframe `load`
event that resets readiness (including a planner frame reload) keeps the
fallback up until the next READY message. The header tabs and Close button stay
usable above the stage.

`ROOM_TBA_PLANNER_READY` accepts a `liveInPlace: true` capability flag from the
updated Room TBA build, which updates live rows through its reactive
`liveVersion` prop without remounting `PlannerScreen`; the fallback clears as
soon as READY arrives. Older deployed Room TBA builds omit that flag and
remount on `ROOM_TBA_LIVE_CLASSES` with a short `PlannerScreen` transition;
for those, the fallback stays over the stage through the live post and a short
550 ms settle hold (also when a later live class post happens while the dialog
is open), so the washed-out/blank transition is never shown. The hold timer is
cleared on reload, READY with `liveInPlace`, dialog close and logout.

If AMIS's background refresh writes `enlisted`, `selectedProgram` or
`amisPlannerTab` after the prewarm started but before the first open, the
controller updates its hidden Room TBA frame (reloading it in place with the
new plan/term/program URL and clearing its readiness flags) or switches its
hidden active tab, so the first visible paint matches a fresh click. Once the
dialog has been opened, later storage changes do not disturb it, matching the
existing kept-alive dialog behavior.

Logging out calls `resetPlannerWarm()`, which increments a session generation,
closes/removes the prewarmed dialog, removes its `window` message listener and
clears the pending promises, so the login page never keeps hidden planner
iframes. Logging back in (including switching AMIS accounts) destroys any old
session dialog and creates a fresh one for the new session. The apply overlay
and auth lock still disable the prewarmed dialog's controls while active.

## Room TBA live AMIS reference list

Room TBA's planner can overlay live AMIS classes sent by GradeSim. Its
normalizer expects raw AMIS fields at the top level (`course_code`,
`course_title`, `section`, `type`, `term_id`, `facility_id`, `class_dates`, and
a `parent` with the same course fields). The compact `amisInstructors` cache
stores the code under `course.course_code`, so posting cache rows directly
caused Room TBA to reject every row and fall back to its own class database.
That database was stale for some terms (for example BS Computer Science 3rd
Year — 2nd Semester showed `CMSC 173` lecture/lab `F`/`F-1L` instead of the
live AMIS `EF` sections), marked live AMIS sections as “Not offered this term”,
and produced wrong dashed drag alternatives.

`GradeSimAmis.roomTbaLiveRows()` adapts the compact rows into that raw shape
(including embedded parent lectures) while keeping faculty data out. The AMIS
dialog parent sends the adapted rows through `ROOM_TBA_LIVE_CLASSES`; standalone
Room TBA `/planner` tabs send the same message from the content script and
retry until the planner screen remounts after accepting the payload, then stop.
Room TBA's course search, Add controls, drag alternatives and
`refreshActivePlan` therefore use the AMIS sections and lecture/lab links
instead of its stale DB. When a moved block leaves its lecture without a child,
the content script also checks every undo snapshot so it restores the
previously chosen AMIS lab (for example `EF-5L`), never defaulting to the first
cached lab (`EF-1L`).

Room TBA's deployed `parentLectureSection` only links hyphenated children
(`EF-5L`, `B-1C`), compact labs ending in `L` (`AB1L`, `ST11L`), and compact
recits ending in `R` (`AB1R`). A full scan of the current-term AMIS mirror
(13,224 rows, 1,688 courses) found 44 conjoined child rows it left standalone:
16 compact CPT rows (`ABE 52 B1C/B2C`, `ABE 62 D1C/D2C`, `ABE 77 AB1C/AB2C`,
`ABSE 162 V1C`, `CE 133 CD1C/CD2C`, `FPPS 183 AB1C/CD11C/CD21C/GH1C/UV1C`,
`ME 45 CD1C/CD2C`), 14 multi-digit-lecture recits (`DEVC 30`, `DEVC 50`,
`DEVC 195`: `UV11R`, `UV12R`, `CD11R`, … under `UV1`/`CD1`), and 14 more
numerically/named component rows: 7 `TBA1` labs under `TBA` (`FBS 240`,
`FBS 242`, `VEPI 225`, `VMCB 227`, `VPAR 236`, `VPH 224`, `VPTH 223`),
`VPHY 243`'s reversed `TBA` lab under `TBA1`, `CHEM 192 EF1L/EF2L` under
`EF1/EF2`, `BMS 302 TBA` under `TBA1L`, `VEPI 226 TBA` under `TB`, and
`VMED 311/312 TBAL` under `TBA` (including explicit AMIS `parent` links for
any other unrelated-section naming). `GradeSimAmis.roomTbaSectionAliases()`
gives exactly those children a live-only Room TBA section alias so its own
grouping works without changing AMIS: `ABE 52 B1C -> B-1C`,
`FPPS 183 CD11C -> CD1-1C`, `DEVC 30 UV11R -> UV1-1R`, `CHEM 192 EF1L ->
EF1-1L`, `FBS 240 TBA1 -> TBA-1L`, `BMS 302 TBA -> TBA1L-1L`,
`VEPI 226 TBA -> TB-1L`, `VMED 311 TBAL -> TBA-1L`, and `VPHY 243 TBA ->
TBA1-1L`. Already hyphenated or compact-lab sections, standalone lab courses,
lectures, and numeric lecture echoes are never renamed. AMIS remains
authoritative for existence, title, section, type, time and room; the live row
still carries the real parent link and embedded parent lecture.

Room TBA's `PlannerGrid` builds drag alternatives with `groupClassesByOffering`
and skips each lecture row as a ghost whenever its offering also has a
non-LEC lab/CPT/recit component (`hasDistinguishing`), because the lecture is
already pre-inserted in the plan. When a conjoined child was not linked, its
lecture survived as a separate lecture-only offering and showed up as an extra
dashed ghost box over the planned lecture (`ABE 52` showed `B` alongside
`B2C`). After the alias table was extended, a deep scan of every
lecture/component relation in the current term found zero unlinked pairs: the
Room TBA grouping simulation leaves no standalone lecture-only offering
alongside a child offering for `ABE 52`, `CHEM 192`, `BMS 302`, `VEPI 226`,
`VMED 311/312`, `FBS 240`, `VPHY 243`, `DEVC`, or the other alias classes, so
only lab/CPT/recit dashed ghosts appear and the lecture stays fixed.

The alias table also keeps an inverse original-section map. Plan writes,
`migrateActivePlanAliases()`, unit reconciliation, the generated schedule
labels and instructor lookups use canonical AMIS identities, while
`coursesForAmis()` maps plan aliases back to the real AMIS section names right
before **Apply to AMIS** (for example `B-2C -> B2C`, `TBA-1L -> TBA1`). Plans
imported from AMIS enrollment refs or saved before this update that contain the
undashed child are migrated in place (including clearing a stale flag and
restoring the cached AMIS time) and the planner reloads once. If Room TBA's
DB-only first mount marks an **already-aliased** child stale before the live
overlay arrives, the reconcile clears that transient flag in place and asks the
AMIS parent (or standalone `Entry.svelte`) to re-send the live rows via
`ROOM_TBA_REFRESH_LIVE_CLASSES` instead of reloading; reloading used to reset
the live overlay, make the next mount stale again, and loop forever. A
session-scoped reload guard also suppresses an automatic reconcile/migration
reload for the same resulting plan twice in a row. Whenever Room TBA's frame
reloads, the AMIS dialog's next `ROOM_TBA_PLANNER_READY` resets the live-post
dedupe and re-sends the cached rows, because the frame's Room TBA module state
was reset as well. Room TBA's metadata-only `refreshActivePlan` writes
(schedule/room/title/stale changes with the same section identities) are
ignored by undo history, so they cannot create phantom undo steps or repeated
`Schedule updated` toasts.

To avoid **micro-refreshes** at the source, Room TBA's own AMIS database rows
are now merged onto the same dashed/synthetic section aliases as the live
overlay: `applyRoomTbaSectionAliases()` runs during AMIS imports, migration
`0066_merge_amis_section_aliases.sql` backfills existing `classes` and matching
`final_exams` rows and bumps their sync keys, and live-row normalization applies
the mapping idempotently. Room TBA also no longer remounts `PlannerScreen` when
a live payload arrives — `AmisPlanner`/`Entry` pass a reactive `liveVersion`
prop and `PlannerScreen` refetches in place with a sequence guard that discards
an older DB-only fetch, so ABE 52's lecture+CPT and every other conjoined family
render grouped on the very first paint with no fade/flash. Old saved plans and
`?plan=` refs still carrying raw AMIS names (`B2C`, `UV11R`, `EF1L`, `TBA1`) are
canonicalized against the course's lecture rows instead of becoming stale. When
Room TBA advertises `data-room-tba-plan-sync="1"`, the content script pushes
plan repairs to it through the `gradesim:planner-plan` event so migrations,
reconciles, Undo/Redo and fallback writes hydrate in place. Older deployed
builds do not listen for that event, so the page-world bridge resolves their
exported `plannerStore` and performs the same in-place state write; only if
that bridge cannot be resolved does the content script fall back to a bounded
reload (with the loader guard active). Older Room TBA builds still remount on live
payloads; the content script consequently keeps `pruneStaleViews()` to drop
detached views, remove their old curriculum bars/overlays, clear the stale
`#gradesim-curriculum-host` and restore the selected programme and year (or
custom schedule) from session storage on the replacement view. While the
embedded planner is generating, refreshing, adding a custom subject or showing
its create prompt, the content script notifies the AMIS parent
(`ROOM_TBA_PLANNER_BUSY`); the parent defers a new `ROOM_TBA_LIVE_CLASSES`
message until the work is idle instead of updating under an active automation
run.

## Program default

The programme chosen in the planner belongs to the AMIS tab while it is open.
The background stores the current value per AMIS tab in
`gradesimTabPrograms`. When that AMIS tab closes, the last value is promoted to
`selectedProgram`; with several AMIS tabs, the last one closed wins. A reload
does not promote anything. A new AMIS tab reads `selectedProgram` from the URL
and restores it in the planner selector, so a temporary switch in one tab does
not change every other tab until that tab is actually closed.

The curriculum year/semester picker restores `YEAR_SESSION_KEY` on the first
bind as well as after an automatic reload, and when the session has no explicit
choice it matches the stored `plannerGeneratedSchedule` label to the
curriculum groups. This prevents the first open from showing the first group
(`1st Year — 1st Sem`) while a saved generated list belongs to another year.
When Room TBA remounts its planner screen, `pruneStaleViews()` flags the next
bind and `bindProgramSelect()` seeds the mirrored programme dropdown
immediately from cached native options (or bundled `UPLB_PROGRAMS` when the
native list has not loaded yet), restores the chosen programme and remembered
year, and rebuilds the curriculum chips before the native async program select
appears. Once Room TBA's native select arrives, the mirror syncs its options
and value without resetting the year, so reopening/remounting never displays
the first-year default, blank dropdowns, then the correct year in sequence.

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

With the live aliases above, Room TBA's own Add, Remove, Refresh and drag code
now sees `ABE 52 B-1C`/`B-2C` and keeps the lecture paired just like `CMSC 173
EF-5L`. GradeSim still checks for the exact lecture after the Add pass as a
fallback; when it is missing (for example a stale Room TBA DB row or a fetched
override that dropped parent metadata), it writes the full offering (lecture +
CPT) into the plan and reloads once. The generated row's manual **Add** uses the
same check.

Room TBA's drag replaces the whole course with the dragged offering rows. After
a pointer drop or any observed plan change, GradeSim compares the plan with the
AMIS cache and reconciles only the affected units: a missing lecture is added,
a missing child is restored (the previous child first, otherwise the first AMIS
alternative), and extra child alternatives are removed. The plan is never
rebuilt from scratch. The same reconcile runs after a class refresh and when a
plan first appears or reloads, so AMIS's `parent` links win over Room TBA's
grouping. Room TBA's Svelte store does not listen to storage events, so a
changed reconcile/migration writes the plan and reloads the planner frame once
to hydrate it. Only identity changes reload: transient stale flags and metadata
refreshes are repaired in place and synced through the live overlay, and the
session reload guard bounds automatic reloads against mount races.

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
AMIS header, and fades after 6 seconds (8 seconds for an error), so it cannot
block the account menu.

## Login, logout and the apply lock

The AMIS content script writes `amisAuthState` to `chrome.storage.local`
(`{ loggedIn, checkedAt, reason }`). Logout is detected when the AMIS token
disappears, when an AMIS API request returns 401/403, or when the AMIS login
screen (`Login with UPmail`) is visible even with a stale token still in
`localStorage`.

While logged out:

- the `Open planner` launcher is hidden and disabled, and an open planner dialog
  is closed and its controls disabled;
- Room TBA disables its host controls (including the planner's own controls)
  and all shadow controls, and a capture-phase click/submit/keydown guard stops
  shortcuts and synthetic activation;
- the red toast **`Log in first before using the planner`** appears in the
  top-right corner and fades out. All planner messages and apply notices use the
  same top-right fading toast; the old bottom-left toast and inline apply notice
  are gone.

**Apply to AMIS** verifies the AMIS tab's token before it stores an active apply
lock or navigates to `/student/enrollment`. Resuming on an AMIS page also checks
auth and the login screen before drawing the wait overlay. If the session ends
mid-apply, the run stops, the overlay and heartbeat are removed, and the saved
apply state becomes a failed non-active record with the login message. This
prevents the wait overlay from sitting over the AMIS login button for 90 seconds
when an expired session redirects an apply to the login page.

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
restores it. A single subject click still records its own entry. Undo/Redo are
disabled while a generation, preparation or apply is running.

Room TBA's deployed Svelte store does not listen to `storage` events, so writing
a restored snapshot to `localStorage` alone does not repaint the grid. Undo/Redo
now apply the snapshot to the live store synchronously before awaiting the
async history write: updated Room TBA builds hydrate through the
`gradesim:planner-plan` event, and deployed builds use the page-world bridge's
resolved `plannerStore` (`plans` / `activePlanIdByTerm` state assignment +
`persist()`), confirmed by a sync-tick attribute. The grid, overlap lanes,
conflict list and sidebar cards repaint on the next frame (~4-8 ms measured),
with no iframe reload, no red-grid loading overlay, and no stale store left for
subsequent drags/removes; history writes remain queued and synchronous
`localStorage` snapshots keep multi-step/rapid Undo/Redo and post-reload redo
chains intact. Only if no in-place bridge is available does a guarded fallback
reload run, with `ROOM_TBA_LOCAL_SWAP_ACTIVITY` cooldown suppressing the
parent's `Loading classes, please wait...` grid across it. The same one-time
reload fallback applies to drag/refresh unit reconciles when the store bridge is
unavailable.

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
