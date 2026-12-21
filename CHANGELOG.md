# Changelog

## 2.41.0 (2026-12-15)

- **Undo and Redo are now instant and never flash the red-grid loading screen.** The content script's `stepHistory` applies the restored snapshot to the live planner before awaiting any async history storage. On updated Room TBA builds it dispatches the existing `gradesim:planner-plan` in-place hydration event; on deployed Room TBA builds that lack that listener, the document-start page-world bridge (`room-tba-page.js`) resolves Room TBA's already-loaded planner chunk, finds the exported `plannerStore` singleton, writes the restored `plans` / `activePlanIdByTerm` straight into its Svelte `$state` fields, calls its `persist()` path for localStorage/account sync, and acknowledges with a sync tick so the content script knows the hydration succeeded. Undo/Redo therefore repaint the grid, overlap lanes, conflict list and sidebar cards synchronously (measured ~4-8 ms) with no iframe navigation, no loading overlay text, and no stale store left for the next native drag; rapid double undo/redo and Undo after a page reload also stay instant. If a page bridge is unavailable, the fallback reload still posts `ROOM_TBA_LOCAL_SWAP_ACTIVITY` with a cooldown so the parent's `Loading classes, please wait...` grid stays hidden. Regression tests cover the in-place bridge event/tick path, the no-reload instant Undo/Redo behavior, and the hook's store-discovery/persist bridge, while the live production check verified ~5 ms Undo/Redo on both `/planner` and `/amis-planner` with no navigation or loader.
- **Dotted `.1` lab courses (CHEM 18.1, ENSC 10.1, PHYS 51.1, ...) are draggable again, and dragging no longer leaves stuck dashed boxes when the Snipping Tool steals focus.** Room TBA's `/api/classes` treats `course_code` as a prefix, so a plan with both CHEM 18 and CHEM 18.1 fetched the same 16 CHEM 18.1 lab rows twice (once from `CHEM 18`, again from `CHEM 18.1`) and concatenated them. Dragging the CHEM 18.1 lab then built duplicate ghost targets with the same key, crashing Svelte with `each_key_duplicate` so the drag produced nothing. `PlannerScreen` now keeps only each fetch's exact course code and dedupes rows by term/course/section/type; `groupClassesByOffering` also merges duplicate rows and `PlannerGrid` dedupes ghost targets with collision-proof keys and unique ghost columns. Numeric-only lab sections (`1L`..`16L`) are no longer misread as children of lecture section `1` by Room TBA's `parentLectureSection`/`parentCandidatesOf` or GradeSim's `sectionUnit`/parent-candidate logic, and dotted course codes are accepted by Room TBA search query normalization and GradeSim's AMIS enrollment/code regexes. For the focus-loss drag bug, `PlannerGrid` now listens for window pointermove/pointerup/pointercancel, `blur`, `visibilitychange`, and `pagehide`; a drop released over a ghost still commits through the window pointerup fallback, while Snipping Tool/focus loss or Escape cancels the drag and clears the dashed ghosts without leaving a stale click guard. Regression tests cover duplicate prefix rows for `.1` labs, numeric-only section parsing, dotted course query normalization, `.1` lab drag targets, and blur cancellation. For deployed Room TBA builds that do not yet advertise `data-room-tba-plan-sync="1"`, a document-start page-world hook (`room-tba-page.js`, `world: "MAIN"`) dedupes the planner's combined per-course fetch results by `termId::courseCode::section::type` before Svelte groups offerings ? fixing why dragging a `.1` lab rendered duplicate ghost keys and threw `each_key_duplicate`. Room TBA's own native Svelte drag then updates the real planner store on drop, so the grid overlap lanes, conflict badges/list, sidebar sections and localStorage all stay in sync immediately with no frame reload or DOM-only swap (a subject block can no longer move while the rest of the timetable stays pseudo-dragged or hides an overlapped subject under a full-width block). Overlapping drag ghost targets with different lengths (for example CHEM 32.1 Thu 7L 7?1, 12L 10?4, 8L 1?7) are re-laned side by side by their actual intervals so every alternative stays hit-testable, while the fixed plan-sync build keeps its own precomputed ghost geometry. If focus loss (for example the Snipping Tool), hidden visibility or `pagehide` interrupts a legacy native drag, the content script dispatches a synthetic `pointercancel` to the pressed block so Room TBA's own drag state, ghosts and long-press timer clear without changing the plan. The AMIS dialog still guards its red-grid `Loading classes, please wait...` overlay: the content script posts `ROOM_TBA_LOCAL_SWAP_ACTIVITY` during a block drag and its short post-drop cooldown, and the parent suppresses the overlay during that window so dragging/swapping never flashes the refresh modal.
- **Opening the planner from AMIS no longer shows a loading iframe.** As soon as the AMIS content script detects a logged-in AMIS page, it bootstraps the saved enlisted refs, programme and active term, then prewarms the last-used planner tab inside a closed dialog (`warmPlannerDialog()`). Pressing **Open planner** only reveals that already-loaded dialog synchronously - no new iframe, no bootstrap request and no `Loading class schedule.`/`Loading course planner.` flash. The other tab still mounts lazily on first switch. If AMIS's background refresh writes newly stored enlisted refs, programme or `amisPlannerTab` before the first open, the hidden Room TBA frame reloads with the updated URL so the first visible paint matches what a fresh click would have shown. Logging out removes the prewarmed dialog and frames, and logging back in prewarms a fresh session; the logged-out AMIS login page never creates planner iframes. Added regression tests for the hidden prewarm, synchronous reveal, hidden live-class delivery, pre-open storage updates and logout cleanup.
- **Planner loading now has a red-grid fallback, and the picker no longer flashes 1st Year — 1st Sem then blank then the right year.** If **Open planner** is pressed before the active planner iframe reports READY, or when switching to a not-yet-loaded tab, reloading a frame, or receiving live classes on a legacy Room TBA build that remounts its `PlannerScreen`, the dialog stage is covered by the same red grid as the class-refresh overlay with the exact message `Loading classes, please wait`, a live `⏱ 0.0s` stopwatch and rotating `AMIS tip:` guidance every two seconds. The overlay is driven by iframe `load`/resets and clears immediately on `GRADESIM_PLANNER_READY`; legacy Room TBA (no `liveInPlace` flag in `ROOM_TBA_PLANNER_READY`) holds it through the live-class post and 550 ms remount settle, while the updated Room TBA build advertises `liveInPlace: true` and never remounts on live rows. The repeated-open curriculum glitch from the recording is also fixed at its source: `rebuildCurriculum()` previously ignored `YEAR_SESSION_KEY` on the first bind (showing the first curriculum group, `1st Year — 1st Sem`, while the saved generated list said `2nd Year — 2nd Sem`), then a Room TBA live remount left the mirrored programme/year dropdowns blank until the app's async program list arrived, and only the next rebind showed the remembered year. Now the remembered year (or the stored generated-schedule label when the session has no explicit choice) is restored on the first bind and every remount, and `bindProgramSelect()` immediately seeds the mirrored picker from cached native options (falling back to bundled `UPLB_PROGRAMS`) when Room TBA's native options are still loading, then syncs the native select once it appears. The saved-schedule load also aligns an untouched picker, so reopening or remounting the planner stays on the chosen year with no first-year/blank/normal sequence. Added runtime tests for the loader message/timer/tip/READY clear, legacy settle and live-in-place skip, plus static regression checks for the remembered-year/saved-list restoration and immediate programme-option fill.
- **Logging out of AMIS now freezes the planner immediately.** The AMIS content script reports the auth state in `amisAuthState` (`chrome.storage.local`), and also detects the login screen even when a stale token remains in `localStorage`. While logged out, the `Open planner` launcher and dialog are closed/disabled, and Room TBA's host controls and shadow-root controls are disabled with a capture guard so no planner button, select, input or shortcut stays functional.
- **A logged-out AMIS session shows the red top-right message `Log in first before using the planner` and fades it out.** All planner toasts now sit in the top-right corner and fade in/out; the inline apply notice was removed in favour of the same fading toast. The AMIS apply notice is red for errors, click-through, top-right and auto-fades.
- **Apply to AMIS no longer crashes the AMIS login page.** `openEnrollmentForApply` checks the sender tab's credentials (or the stored logged-out state) before storing an active apply lock or navigating. `resumeApplySchedule`/`runApplySchedule` check auth and the visible login screen before drawing the wait overlay, and a mid-apply logout aborts the run, removes the overlay, stops the heartbeat and records a failed apply state instead of leaving the 90-second `Please wait...` overlay blocking the login button. The apply waits and automation loops abort as soon as the session ends.
- Added regression tests for the shared logged-out message, AMIS login-page detection with a stale token, logged-out background apply rejection, immediate abort of a pending apply on the login page, disabled planner controls, top-right red fading toasts, and the removal of the duplicate/inline apply notice.
- **Room TBA now receives the live AMIS class list in its own expected shape.** `amis-data.js` adapts the compact cache rows into raw AMIS fields (`course_code`, `courseCode`, `course_title`, `parent.course_code`, parent dates, term, room and schedule) without faculty data. Previously the compact rows were posted as-is, so Room TBA's `normalizeAmisClass` rejected every row and fell back to its outdated class database. That is why BS Computer Science 3rd Year — 2nd Semester showed `F`/`F-1L` sections instead of the live AMIS `EF` sections, marked valid AMIS sections as "Not offered this term", showed stale course-search results (`CMSC 173 F-1L`), and drew dashed drag alternatives (`F-1L` … `F-5L`, `S-…`) that did not correspond to AMIS.
- **The embedded AMIS dialog and standalone `/planner` both deliver live rows robustly.** The AMIS parent adapts the cache before `ROOM_TBA_LIVE_CLASSES`; standalone Room TBA uses the same adapter and retries until the planner remounts after accepting the live payload, then stops (no remount loop). Room TBA's search results, add controls, drag alternatives and `refreshActivePlan` now refine sections and interconnected lecture/lab groups from AMIS, so pressing Add adds the AMIS lecture+lab unit instead of falling back to a wrong reference section.
- **Moving a block keeps the previously chosen child section.** `previousPlanSections` now checks all undo snapshots instead of stopping at the first non-empty snapshot (which could already be the post-drop lecture-only plan). Moving CMSC 173 and restoring the same lecture reuses the previous AMIS lab such as `EF-5L` instead of defaulting to the first cached lab `EF-1L`. Added regression coverage for the Room TBA live-row adapter, live payload retry handshake, and the moved-section history fix.
- **Room TBA live remounts no longer duplicate or blank the program/curriculum picker.** Room TBA re-creates `PlannerScreen` when it accepts a live AMIS payload. The old detached view stayed in `connectViews`, so the next render re-attached its stale curriculum bar into the new sidebar next to the new one. `pruneStaleViews()` now deletes disconnected views, removes their old bars/overlays, clears the stale curriculum host and restores the session's selected program/year (including custom schedules) on rebind. The embedded planner also notifies the AMIS parent when Create/Add/refresh automation is busy so a new live payload is deferred until the work finishes instead of remounting the planner mid-automation. Standalone and embedded live payloads preserve AMIS `activity` metadata for HK 12 titles and still keep faculty data out. A reloaded Room TBA frame now receives the cached live rows again on `ROOM_TBA_PLANNER_READY` (the parent resets its `fetchedAt` post dedupe), instead of falling back to its stale class database after Undo/Redo, reconcile or alias migration.
- **The planner no longer reloads in an endless loop when Room TBA's first DB-only mount marks an aliased section stale.** After migrating `ABE 52 B1C` to `B-1C`, Room TBA's initial `refreshActivePlan` still checked its stale class DB before the live AMIS overlay arrived, marked `B-1C` stale, and the old reconcile treated that as a migration change and reloaded the frame — which reset the live overlay and repeated the cycle (the flickering `Loading your class planner…` and repeated `Schedule updated` toast in the recording). The reconcile now distinguishes real identity changes (alias rename, duplicate removal, missing/extra unit sections that require hydrating Room TBA's Svelte store) from a transient stale flag on an already-valid alias: it refreshes the stored section from the AMIS cache in place, asks Room TBA to re-apply the live rows (`ROOM_TBA_REFRESH_LIVE_CLASSES`, with a bounded standalone/embedded retry) instead of reloading, and keeps a short-lived session guard so the same automatic reconcile/migration result can never reload twice in a row. Room TBA's metadata-only `refreshActivePlan` rewrites (schedule/room/title and stale toggles) are also compared by plan structure for undo history, so they no longer create phantom undo entries or raise `Schedule updated` on load. Also fixed the embedded dialog losing its live-class sender after Close/Reopen, stale in-page fallback rows overriding a newly stored class cache, and a live-post race while the planner becomes busy mid-storage-read. Regression tests cover in-place stale cleanup with no reload, repeated page loads converging, the reload guard, metadata-only history silence, the embedded live-refresh request, and the existing alias/ghost/Apply/migration suites.
- **The planner no longer blinks or briefly separates ABE 52's lecture/CPT when Room TBA accepts live classes.** Room TBA's own AMIS class rows are now canonicalized to the same dashed/synthetic aliases as the extension: `src/lib/amis/section-aliases.ts` applies the mapping during AMIS imports and live-row normalization, and migration `0066_merge_amis_section_aliases.sql` merges all existing terms' `classes` rows (plus matching `final_exams` sections) in place and bumps the classes/final-exams sync keys. Room TBA's `AmisPlanner`/`Entry` no longer remount `PlannerScreen` via `{#key liveLoads}`; they pass a reactive `liveVersion` prop and `PlannerScreen` refetches rows in place with a shared sequence guard that discards an older DB-only fetch, so the migrated DB rows and live AMIS rows agree on the very first paint (including ABE 52 `B-1C`/`B-2C`), without the transition flash or transient stale separation. Old `?plan=` refs and saved plans carrying raw AMIS names (`B2C`, `UV11R`, `EF1L`, `TBA1`) are canonicalized against the course's lecture rows in `resolveSharedPlan()`/`refreshActivePlan()` instead of going stale. `classes-api.ts` versions the `/api/classes` query key for the alias migration so CDN-cached pre-migration rows are bypassed immediately. GradeSim's content script now hydrates plan repairs in place through the `gradesim:planner-plan` event when Room TBA advertises `data-room-tba-plan-sync="1"` (falling back to a bounded frame reload for older Room TBA builds), so alias migrations, reconciles, Undo/Redo and fallback writes insert instantly without flashing the frame. Verified Room TBA's section-alias/live/import tests, planner store/component tests, and PGlite replay of migration 0066 over all 13,224 term-1262 rows (exactly the 44 intended aliases, idempotent on rerun).
- **ABE 52 and every other conjoined compact lecture/component class now render as LEC+component offerings in Room TBA, with no stray lecture drag ghost.** Analysed Room TBA's entire deployed grouping code (`class-offering-groups.ts`, `live-classes.ts`, `normalize-class.ts`, `alternatives.ts`, `PlannerGrid.svelte` ghost logic, planner store/share/refresh paths) and scanned the current-term AMIS mirror (13,224 rows, 1,688 courses). ABE 52 has `B` LEC, `B1C` CPT and `B2C` CPT: the CPT rows are conjoined alternatives under lecture `B`, not standalone subjects. Room TBA's `parentLectureSection` only recognises hyphenated children, compact labs ending in `L`, and trailing-`R` recits, so it left 44 conjoined child rows separate: 16 CPT rows (ABE 52 `B1C`/`B2C`, ABE 62 `D1C`/`D2C`, ABE 77 `AB1C`/`AB2C`, ABSE 162 `V1C`, CE 133 `CD1C`/`CD2C`, FPPS 183 `AB1C`/`CD11C`/`CD21C`/`GH1C`/`UV1C`, ME 45 `CD1C`/`CD2C`), 14 multi-digit-lecture recits (DEVC 30/50/195 `UV11R`/`UV12R`/`CD11R` families under `UV1`/`CD1`/`UV2`/`CD2`), plus 14 numerically/named component rows: 7 `TBA1` labs under `TBA` (FBS 240/242, VEPI 225, VMCB 227, VPAR 236, VPH 224, VPTH 223), reversed `VPHY 243` `TBA` lab under `TBA1`, `CHEM 192 EF1L/EF2L` under `EF1/EF2`, `BMS 302 TBA` under `TBA1L`, `VEPI 226 TBA` under `TB`, and `VMED 311/312 TBAL` under `TBA`. `roomTbaSectionAliases()` now gives those live rows the dashed/synthetic Room TBA spellings (`B1C -> B-1C`, `CD11C -> CD1-1C`, `UV11R -> UV1-1R`, `CHEM 192 EF1L -> EF1-1L`, `TBA1 -> TBA-1L`, `BMS 302 TBA -> TBA1L-1L`, `VEPI 226 TBA -> TB-1L`, `VMED 311 TBAL -> TBA-1L`, `VPHY 243 TBA -> TBA1-1L`, and arbitrary explicit AMIS `parent` links) while keeping AMIS titles, times, rooms and parent links authoritative. Because Room TBA's `PlannerGrid` skips LEC ghost blocks only when their offering has a distinguishing lab/CPT/recit row, eliminating the standalone lecture groups removes the extra `B` dashed box for ABE 52 and every similar class; only lab/CPT ghosts appear and the lecture stays pre-inserted like CMSC 173 `EF`/`EF-5L`. A re-scan of every lecture/component relation reports zero unlinked pairs. Also fixed the planner engine's circular-parent case where a lecture section could look like a child of its lab (BMS 302 `TBA1L` under `TBA`), and added activity-letter/reversed fallback grouping. Plans, migration, instructor lookup and reconciles use canonical AMIS identities, and `coursesForAmis()` maps aliases back to original section names before Apply. Old or stale plans with undashed compact children are migrated once and reloaded; tests cover all alias families, Room TBA grouping/ghost absence, embedded parents, plan migration and Apply mapping.

## 2.40.0 (2026-12-14)

- **FE and MAJ electives are now real planner roles.** Programme groups carry their `allow`/specialization metadata. `FE`/`FE 1..N` pick randomly from live, non-required subjects whose catalog prerequisites are satisfied by every curriculum group **before the target year/semester** (a midyear follows that year’s second semester). `MAJ`/`MAJ 1..N` search the programme’s `allow` prefixes/exact codes, specialization pools/courses and primary major prefix, apply the same prerequisite unlock, and fall back to the FE pool when no major candidate is available.
- **GEs and non-elective courses cannot enter FE or MAJ.** The resolver checks the shared GE detector (so `PHLO 1` and `HIST 1` are rejected even under a major prefix), the catalog title, and the course number. Master’s/doctoral subjects (200+), theses/dissertations, special topics, special problems/studies, practicum, major practice, internship, seminars, supervised field work/student teaching and HK/PE/NSTP are excluded.
- **FE sampling follows a discipline cluster ladder.** `programClusterFor()` builds each programme's cluster from its primary prefix, strong major/support prefixes, allow/specialization prefixes, mapped academic families, and related prefixes. The cluster owns 70% of the category weight (degree prefix 43%, related cluster 27%); the other 30% keeps non-cluster language no-prerequisite (11%), other no-prerequisite (9%), prerequisite-satisfied (7%), and unknown-catalog (3%) subjects reachable. For example, BS Agriculture clusters with ABME/AAE/ABT/ANSC/HORT/CRSC/ENT/PPTH/SOIL, BS Statistics with CMSC/MATH/AMAT, BS Chemical Engineering with Chemistry (`CHEM`/`CHE`), and BA Sociology with ANTH/PSY/HIST/POSC/ECON/SOSC/PHLO. All candidates still pass the GE, curriculum, level, title and prerequisite filters.
- **MAJ sampling is 100% degree-prefix first.** The live database is scanned for every subject sharing the degree prefix (BS ABT → `ABT`, BA Sociology → `SOC`, BS Computer Science → `CMSC`); if any live non-curriculum subject with that prefix exists, it is the only general MAJ category used. When none exists, the fallback is strictly the programme's academic cluster. Language/statistics allow-list slots keep their own category. Curriculum subjects and GEs remain excluded. Duplicate flexible picks are prevented by the finalist filter and local repair.
- **MAJ and FE choices rotate across Create presses.** The planner keeps a per-programme history in `sessionStorage` under `gradesimPlannerRotation`: `MAJ/<program>/<prefix>` for general majors, `MAJ/<program>/<scope>` for language/statistics slots, and `FE/<program>` for free electives and BSCS `ELECTIVE` slots. Unused codes are preferred. Strict MAJ rotation reserves a distinct fresh code per slot, so two MAJ slots in one schedule cannot chase the same subject; if the fresh pool cannot be placed, the builder retries once with recent codes. FE rotation is fresh-first with a recent-code fallback. When every code has been used, the least-recently-used code is favoured so the cycle keeps moving. The history keeps the last 24 picks per category and is never written to `chrome.storage.local`. This fixes BS Statistics repeatedly inserting `STAT 166` instead of alternating with `STAT 164`, and applies the same rotation to every degree programme with MAJ or FE slots.
- **Class refresh is faster and reports an ETA.** The background asks for 20,000 rows first (one page for a normal ~13,000-row term) and falls back to 10,000 if AMIS rejects that size. A second page is prefetched alongside page 1, pages are compacted as they arrive, and the cache/status writes are reduced. The red refresh overlay now shows `Estimated finish: ~Xs` below the stopwatch, using the previous run's page/mapping/save timings; the first run targets 5 seconds. The overlay is held for a minimum of five seconds, and its red block carries `Please wait, refreshing classes from AMIS` plus the refreshed AMIS guidance list (Mac Chrome requirement, 5–7 minute login window, 1–3 tab limit, 504 hard refresh, consent timing, finalization warnings, prerogative tips, RoomTBA routes, and more). The tip advances to the next phrase every 2 seconds while the overlay stays open.
- **Dramatic schedule reveal.** A single `PREDICT MY NEXT SEMESTER SCHEDULE` button in the planner action bar builds the randomized schedule behind a three-act “Enlistment Vault” stage: obsidian scanline backdrop, amber/crimson tension palette, fast-to-slow course reels, a 3–2–1 lock-in countdown, pulsing heartbeat card, progress bar, and skip control. The bundled `drumroll.mp3`, `heartbeat.mp3` and `clap.mp3` play during Acts I–III; browsers that block autoplay still get the full visual show. The prompt carries the exact warning `WARNING ! This will be the schedule you'll get next semester. This will be your fate and destiny`. The climax shows the exact `CONGRATULATIONS (or not) THIS WILL BE YOUR SCHEDULE FOR AMIS` headline, the predicted timetable image first, a clean/chaotic verdict, `Download Schedule Image` (PNG only, only on click), `Apply to AMIS`, and `Keep Editing`. The schedule is committed to the planner and undo history before the reveal, so Undo/Redo and Apply work immediately; a reveal that needs a planner reload is restored after reload. `Create a Schedule` now uses the same amber-to-crimson gradient.
- **Add your own schedule.** The curriculum dropdown places `Add your own schedule` directly below `Choose year and semester`, styled bold blue; selecting it no longer recolors the rest of the dropdown. The custom editor uses the site’s light bordered-card language: the search field and bold green `Add` action are separate boxes side by side, and every added course is its own encompassing card with an italic `Input N` label, bold subject code, subject name underneath, and a red `Remove` rectangle. It also has a subject-count pill, a disabled-when-empty Clear action, and an empty state. If the live AMIS subject list is missing, pressing Add automatically refreshes classes first and retries the subject. A custom schedule needs subject codes only, and GradeSim picks the sections randomly.
- **Duplicate numeric lecture aliases no longer break Create a Schedule.** When AMIS echoes a lecture as both `W`/`W1` (or `X`/`X1`) and the base lecture exists, the generator keeps the base section and drops the numeric alias even if the echoed meeting differs, instead of writing a section Room TBA reports as not offered. A numeric section stays usable when no base lecture exists.
- **Repeated-enrollment suffixes are ignored in planner search.** A curriculum row such as `CHE 200 (2)` is treated as `CHE 200`, so Create a Schedule and the Add press use the live AMIS subject instead of searching for a nonexistent parenthesized code.
- **FE/MAJ chips are labels, not Add buttons.** Create a Schedule fills them with actual course codes; clicking a literal subject still adds it directly.
- Programme groups attach `programCode` and `slotInfo`; the 2018 BSCS table is unchanged.
- Added tests for prior-term prerequisite unlock, MAJ/FE category priority, related-category availability, duplicate FE avoidance, GE/master’s/research/practicum/internship/seminar exclusion, BS Statistics `STAT 164`/`STAT 166` alternation, multi-slot and cross-semester MAJ rotation, FE rotation and recent-code fallback, the 20,000-row refresh fallback, and refresh timing metadata.

## 2.39.0 (2026-12-14)

- **Lectures and CPT/lab components stay together when a planner block is repositioned.** Room TBA’s drag replaces the whole course with the dragged offering rows; because its own parent rule does not recognise `B2C`, it can drop the lecture or the CPT. GradeSim now watches pointer drops and runs a plan-unit reconcile: it compares the current plan with AMIS’s `parent` links and adds only the missing lecture or child, or removes extra child alternatives. It does not rebuild the plan from scratch. The planner also had its own copy of the parent rule; it now uses the shared `GradeSimAmis.sectionUnit`, so the engine, Apply validation and planner cannot disagree about `B2C` again.
- **The same reconcile runs after every class refresh.** The plan (Room TBA’s version) is compared with the AMIS cache; when they differ, the AMIS grouping wins. Only the plan’s courses are scanned, so the 13,000-row cache is not rebuilt into the planner.
- **Create a Schedule is one undo step.** While Create clears a tab, presses Add and repairs conflicts, history recording is suspended. The complete action is stored as one undo entry; Undo removes the whole generated schedule, and Redo restores it. The history write is awaited before the planner reload.
- **Undo/Redo now actually repaint the grid.** Room TBA's Svelte store does not listen to storage events, so writing the restored plan to `localStorage` alone only changed the toast. Undo/Redo now write the snapshot, persist the history, and reload the planner frame once so its store hydrates the restored plan. The same applies to the drag/refresh unit reconcile.
- **Class refresh shows the red timetable grid and a stopwatch.** The explicit refresh and the automatic no-cache refresh cover the planner grid with the same red pattern as Apply to AMIS, the message `PLEASE WAIT FOR THE CLASSES TO REFRESH`, and a live timer. The overlay follows the grid’s bounds and is removed on `done`/`error`.
- **Refresh efficiency:** the cache-first policy remains (a full AMIS load reuses the term cache), the plan reconcile scans only the plan’s course codes, the refresh overlay caches the grid element, and the planner does not hand live classes to Room TBA while generating/applying.
- Added static regression coverage for the grouped Create history, the drag/refresh reconcile, and the red refresh overlay.

## 2.38.0 (2026-12-14)

- **CPT components now stay with their lecture.** `ABE 52 B2C` and `B1C` are alternatives under `ABE 52 B`, not standalone subjects. The engine previously only recognized compact child names ending in `L` or `R`, so CPT names such as `B2C` bypassed grouping; the scheduler could place the CPT without its lecture (or the lecture without the CPT). `parentOfSection` now uses a greedy `^(.+)\d+[A-Z]+$` pattern (`B2C` → `B`, `CD11C` → `CD1`), `sectionChoices` prefers AMIS's explicit `parent` link, and `amis-data.js` uses the same rule for Apply conflict validation. A parent from another term is ignored. Room TBA's Add recognises `A-1L` but not `B2C`, so GradeSim now detects the missing exact lecture after the Add pass and writes the full lecture + CPT offering once, then reloads.
- **Class refresh is cache-first.** A full AMIS load reuses the cached class list for the active term; it fetches only when that term has no cache. If the cache belongs to another planner term, the AMIS page leaves it alone and the planner asks for its own term when needed. The new small `amisClassMeta` key (`term`, `fetchedAt`, `count`) lets the page decide without reading the multi-megabyte list. Explicit **Refresh classes from AMIS** is still the manual recache point.
- **Create a Schedule refreshes silently after the press.** If the cache is older than 15 minutes, the planner starts a background refresh without changing the status text or waiting. The engine builds from the current cache; the next run/repair uses the fresh list.
- **The planner programme becomes the default only when the AMIS tab closes.** The background tracks the programme per AMIS tab in `gradesimTabPrograms`. `tabs.onRemoved` promotes the last value to `selectedProgram`, so with several AMIS tabs the last one closed wins. A new AMIS tab restores the default from the URL, while a reload keeps the tab's session choice.
- **The Apply completion notice no longer blocks the account menu.** It sits below the AMIS header, is `pointer-events:none`, and fades after 6 seconds (12 for errors).
- **Switching AMIS accounts clears the previous class cache and instructor names** before the new session can reuse them.
- The planner does not hand a fresh class list to Room TBA while it is generating or applying, avoiding a live-overlay re-render under the automation.
- Added regression tests for CPT grouping (including multi-digit parents and explicit parent links), Apply conflict units, tab-close programme promotion, cache metadata, and the notice fade.

## 2.37.0 (2026-12-14)

- **AMIS class refresh no longer blocks the page.** The AMIS class list is about 13,000 rows and several megabytes. Fetching, `JSON.parse` and compacting it in the content script froze the AMIS page for roughly ten seconds. Those steps now run in the background service worker; the AMIS page only supplies its token and session id. `background.js` loads `amis-data.js` with `importScripts`, and the Firefox background script loads it before `background.js`.
- **Pages are fetched in parallel.** Remaining pages are fetched four at a time instead of sleeping 400 ms between each page. Simultaneous refreshes for the same term share one in-flight fetch, so several AMIS tabs do not duplicate the download.
- The automatic refresh waits for the page's load/idle window and skips while a schedule application is active, so it does not compete with AMIS's own boot requests or the Apply automation.
- **Opening the Class schedule tab no longer refetches.** Switching tabs and the frame-ready event use the cached list; one post per `fetchedAt` is sent to Room TBA.
- **The planner refresh button returns immediately when a cache exists.** It sends `wait: false`, reports progress through the small `amisClassRefresh` key, and updates the status text when the background result arrives. With no cache it still waits for the result so Create a Schedule has classes.
- **The refresh is cancellable.** A newer term or a login/logout aborts the old fetch. A failed refresh keeps the last good cache, and the AMIS token is never persisted.
- Removed unused per-row class sizes from the stored offerings to reduce storage size.
- Added background regression tests for page fetching, compact mapping, privacy, token reuse, in-flight deduplication, early return, cache preservation on 401, and logout clearing.

## 2.36.0 (2026-12-14)

- **AMIS refreshes its class list on every full tab load.** Reloading AMIS, opening a newly created AMIS tab, or logging in now fetches the active term’s classes by default. The one-hour freshness skip and the planner-requested-term skip were removed. The log says `trigger: 'amis-tab-load'`.
- **A failed refresh no longer wipes the cache.** `fetchInstructors` used to remove `amisInstructors` before its first page request; a network error or 401 left the planner with zero classes. The cache is now replaced only after every page succeeds. The 401 path also preserves the last good cache.
- Logging in triggers the default refresh; logging out clears the cache.
- Added regression assertions for the every-load trigger, cache preservation, and login refresh.

## 2.35.0 (2026-12-14)

- **AMIS Apply accepts course codes with periods.** `background.js` validated course codes with `/^[A-Z0-9][A-Z0-9 -]{0,31}$/`, so a valid code such as `ENSC 10.1` (BS Industrial Engineering) rejected the entire payload with “The planner schedule is empty or has invalid course selections.” even though the plan was complete and overlap-free. The course-code and section validators now allow `.`.
- Added a background regression test: an Apply payload containing `ENSC 10.1` and `IE 151` is accepted, stored as the apply state, and opens AMIS enrollment.

## 2.34.0 (2026-12-14)

- **Embedded parent lectures are expanded before grouping.** AMIS often returns a lab/recit row with its lecture only inside the `parent` field and no separate lecture row. The engine previously saw a lab-only subject, so the plan contained labs but the lectures disappeared from the grid. `withEmbeddedParents` now adds those parent rows with the inherited course, section, type, room and `class_dates` before `sectionChoices` runs. This applies to the engine, the fallback plan writer, `pickFittingSection`, the pills and the repairs.
- Added a regression test for a `CMSC 100 U-1L` row whose only lecture is the embedded `U` parent.

## 2.33.0 (2026-12-14)

- **Local schedule repair:** after the search picks a leaf, if it still has an avoidable overlap (for example CMSC 57 S’s TTh 7–8 lecture against ARTS 1 S1), the chosen placement is moved to a fitting section/alternative. The lecture+lab unit’s full meeting list is used, and codes already used by another slot are not duplicated.
- **Plan-level repair after the automatic add:** the extension validates the planner’s actual stored times and, on a conflict, switches the conflicting course to a section that fits every other planned course. This catches both a rare missed clean leaf and a difference between the AMIS cache and the planner’s displayed times. Every conflict pair and both sides are tried, so majors, HK and NSTP are repaired too; the busy set excludes only the unit being replaced, keeping other HK 12 activities protected. If no fitting section exists, the conflict is left visible rather than hidden.
- **Strict fitting mode:** the repair never falls back to an overlapping section. The normal pill path keeps the existing behavior.
- The generated list and saved schedule are refreshed from the repaired plan, and the status reports how many conflicts were resolved.

## 2.32.0 (2026-12-14)

- **Lecture+lab conjunctions:** a chosen child offering is always the parent lecture plus exactly one child. The parent's own lab is no longer pulled into every child alternative, and a parent section that itself carries a lab is kept as its own offering. The lecture is part of the busy/conflict set in the lookahead, tree, and conflict checks.
- **Same-unit rules:** a lecture and its own child are one unit and do not count as two overlapping subjects; two different child alternatives of the same lecture are still checked and conflict if they overlap.
- **Apply false positives:** planned courses now come from the stored plan, not every `[data-amis-instructor]` span (which includes course search results). Apply validation uses only the plan's own schedule strings, in the format the planner accepts; live-cache and DOM-derived times are excluded. A lecture/lab pair is skipped, but real cross-subject overlaps are still reported.
- Added regression tests for a parent lecture with its own lab plus a child alternative, four lab alternatives, two competing alternatives, and plan-only Apply validation.

## 2.31.0 (2026-12-14)

- **Classes are filtered to the planner's term.** The AMIS cache can belong to the
  other semester (the AMIS page auto-refreshes its own active term). The old
  engine used every cached row, which put first-semester sections into a
  second-semester plan: missing majors, wrong labs, and presses the planner
  could not find. Generation now uses only rows whose `term_id` matches the
  planner term and requests a refresh for that term when none match.
- **One lecture plus one chosen lab/recit alternative.** CMSC 57 has A-1L…A-4L, CMSC 21 has AB-1L…AB-5L; the old grouping put every alternative into one offering, so the grid drew the lab four or five times and the course occupied all those slots. Each alternative is now its own choice, so exactly one lab is placed.
- **Add targets the lab row.** A lecture with lab alternatives has no lecture-only search row; the generated list and the automatic Add now press the chosen child section. The list also displays that child (e.g. `CMSC 57 A-3L`) while still merging it with its lecture.
- **Randomised output.** Generation chooses uniformly among the diverse clean finalists instead of always taking the single best score. Live 1st Year 2nd Sem and 3rd Year 2nd Sem runs produced three different clean schedules with all subjects and one lab each.
- **Stale list cleared.** Changing the programme or year/semester clears the last-generated list, so its Add buttons cannot inject a different group's subjects into the current plan.
- Recit units are canonicalised (`AB1R` → `AB`), so a recit and its lecture merge in the list and are not compared as two overlapping subjects.
- Live verification for term 1262: 1st Year 2nd Sem and 3rd Year 2nd Sem place every subject with `partial: false`, `overlaps: 0`, and exactly one lab per course.

## 2.30.0 (2026-12-14)

- **HK 12 / NSTP adds no longer trigger a needless reload.** The search now inspects every activity card (not the first eight), matches the activity title loosely, and checks the plan by offering unit before pressing. If the section is already in the plan, the press is skipped instead of writing a fallback plan and reloading.
- A fallback reload now preserves the chosen programme and year/semester; a fresh tab or a normal user reload still starts on **Pick a Program**.
- **Labs and recits belong to their lecture.** AMIS rows without a `parent` are grouped by section pattern (`A-1L`, `AB3L`, `AB1R`) exactly as the planner does, so their meeting times are part of the schedule. TBA components are kept as unscheduled instead of rejecting the whole offering.
- Generated list rows merge lecture and lab into one offering row; Add presses once per unit.
- **Overlap policy:** conflict-free methods run first, including the tree search. Overlapping leaves are kept only in the final fallback, so a clean schedule is chosen whenever one exists and overlaps appear only when every arrangement needs one. Unavoidable overlaps are reported in the same six-second bottom-left message.
- **False overlap messages:** a lecture and its own lab/recit are no longer compared as two subjects; TBA rows are not treated as missing AMIS data; the rectangle/right-panel overlap heuristic was removed. Apply validation now relies on parsed meeting times and the planner's own conflict badge.
- Added BS Accountancy 2nd Year 2nd Sem regression tests with the real section times, plus lab, TBA, and HK 12 unit tests.

## 2.29.0 (2026-12-14)

- **Create a Schedule** now asks first: **New plan tab**, **Replace this tab**, or **Cancel**. New plan tab presses the planner's own New plan control; Replace presses its Remove controls (with the section toggle as a fallback); Cancel changes nothing.
- The guaranteed-render plan write now targets the chosen plan id, so it never creates an unexpected second tab.
- Courses with no live section are listed in a six-second bottom-left message. The message is saved with the generated schedule so it still appears after the one-time reload.
- The Create button is disabled while a generation runs, and a second press is ignored. The planner's plan tabs are locked during preparation and generation so the Add presses cannot land in a different tab.
- Extracted the planner row finder so Add and Remove use the same `.section-row__toggle` path.
- The prompt is a labelled dialog with Escape and backdrop-to-cancel.
- Update the planner scheduling documentation for the prompt, plan targeting, and missing-course message.

## 2.28.0 (2026-12-14)

- Recommended-section Add now clicks the planner's real control: `#planner-course-search` → `.course-item__header` → `.section-row__toggle`. The old code clicked a section row and then fired two click events on its Add button, which added and immediately removed the section. Success is read from the control's own `aria-pressed` state.
- Write plans in the planner's exact schema: `{ v: 1, plans, activePlanIdByTerm }` with `schedule` as an array of single-meeting strings. The planner drops any section whose `schedule` is a bare string, which is why written plans never rendered.
- Create the plan for the term when the planner has none; drop stale entries written by the old broken schema; set `active-term-id` so the hydrated grid shows that term.
- If a press cannot be completed, write the whole plan and reload the planner once (throttled to one reload per 15 seconds) so its store hydrates the sections.
- Expire abandoned AMIS apply locks after three minutes without a heartbeat. The AMIS apply writes `amisApplyHeartbeat` every five seconds; the planner clears the red overlay and re-enables its controls when the heartbeat stops. AMIS also refuses to resume a stale apply. The overlay itself has an **Unlock the planner** button for an AMIS tab that was closed or never opened.
- Wait for the initial class-cache read before asking AMIS for a refresh, so a fast press no longer reports `liveClasses: 0` while the cache is already there.
- Stop running the 309-group curriculum self-test automatically on every planner load. It is now diagnostics-only through the existing `GRADESIM_SELFTEST` bridge, removing a load-time freeze and a noisy console line.
- Remove the dead random UI-first path and the old page-wide section heuristics.

## 2.27.0 (2026-12-13)

- Recommended-section adds now confirm a press the same way a normal add does: the grid's block count must rise after the section row or Add control is pressed. The `Sections (N)` check is gone, since it is hidden in narrow layouts and falsely reported success.
- Removed the storage write that the planner never read, so a recommended add reports only what the planner really accepted.

## 2.26.0 (2026-12-13)

- Expand the planner's "N sections" label inside a course card before searching for section rows. Sections are hidden behind that control, which is why every press reported `section-not-listed`.
- Retry failed sections up to three passes with a randomized order each pass, starting from whichever subject still needs a slot.
- Shorten the status text after generation: `N sections ready.` instead of the long method and score summary.

## 2.25.0 (2026-12-13)

- Search results fall back to a page-wide scan when the planner filters a full-width list instead of showing suggestions under the input. This fixes `no-search-result`.
- Section rows are matched by course code plus section token anywhere on the page, no `LEC`/`LAB` label required. Section `<select>` controls inside a card are also set. This targets `section-not-listed`.
- Each generated row now has an **Add** button that presses the planner for that one section, so the press flow can be retried per subject.

## 2.24.0 (2026-12-13)

- Stop wiping `amisInstructors` whenever an AMIS page loads. That wipe is why `liveClasses` was 0 and every schedule run aborted.
- Refresh the AMIS class list automatically on AMIS page load when the cache is missing, for another term, or older than an hour. Logged as `[GradeSim] AMIS class auto-refresh`.
- Reveal hover-only controls before searching for an Add button, and accept `Add`, `Add section`, `Select`, `Choose`, and `+` controls.

## 2.23.0 (2026-12-13)

- Create a Schedule refreshes the AMIS class list automatically when the cache is empty, instead of aborting with "refresh required". It logs the refresh response, waits up to 60 seconds for classes to arrive, and reports the exact reason if they do not.
- Render the generated schedule in priority order: majors first, then GE electives, then HK/NSTP, with lecture and lab merged into one row per section.

## 2.22.0 (2026-12-13)

- Verify a pressed section by the planner's `Sections (N)` counter, or by the course code appearing on the timetable when the counter is hidden in a narrow window. The counter was not visible at the window size used in testing, which stopped every press before it ran.
- Look for section rows across the whole page when the right panel does not show them.
- Restore the generating tab exactly: the painted element is marked and restored, so the red tab returns to normal after generation.

## 2.21.0 (2026-12-13)

- Remove the random UI-first pass. It added unrelated sections before the schedule was computed.
- Compute the schedule first (Method 0 pairwise lookahead, then the fallback methods), save and show it, then press Add for each planned section in one pass: search the course, open its card, click the matching section row and its Add control, and verify with the planner's `Sections (N)` counter.
- Majors are pressed first, then GE, then HK/NSTP. Each step logs `add listed section` with `ok`, `reason`, and `placed`/`unplaced`.
- If any section cannot be pressed, the plan is still written to the planner as a fallback.

## 2.20.0 (2026-12-13)

- Verify UI placements with the planner's own `Sections (N)` counter. A placement counts only when N rises. The previous check counted page elements and reported success while the grid stayed empty.
- Stop automation from clicking Google Calendar, Export, Download, or Save image controls. Blocked download events are now only logged when they actually occur.
- Persist the generated schedule in `chrome.storage.local` as JSON text, parse it back into objects on load, and render it as a readable list in the sidebar, so the result is visible even when the planner grid does not redraw. Nothing is downloaded.

## 2.19.0 (2026-12-13)

- Add a pairwise lookahead method as Method 0: every candidate is compared with every other subject's candidates, the most-constrained subject is placed next, and each step samples random comparison instances. Overlap-free schedules are preferred.
- Cache every pairwise comparison and persist the cache in `chrome.storage.local` (`plannerPairCache`), so later presses and page loads reuse earlier comparisons.
- Fix an early return: a UI placement that did not redraw the grid no longer ends the run. It now falls through to the data engine, so a schedule is always generated and saved.

## 2.18.0 (2026-12-13)

- Widen the automatic-download guard: it now blocks untrusted clicks on `.ics`/`text/calendar` links, `download=` links, `blob:`/`data:` links, and export controls labelled Google Calendar, Export, Download, or Save image. Real user clicks are unaffected.
- Make the four fallback methods genuinely different: Method 1 randomized BFS, Method 2 randomized DFS, Method 3 most-constrained-first (fewest-section subjects placed first) BFS+DFS, Method 4 randomized BFS+DFS with overlaps kept.

## 2.17.0 (2026-12-13)

- Place overlapping subjects anyway: the tree search no longer rejects a collision, `pickFittingSection` falls back to an overlapping section, and the schedule reports `overlapCount` instead of failing.
- Four automatic methods run in order with a 3000 ms budget each and an async yield between them: randomized picker, shuffled multi-pass, component-aware, guaranteed inclusion.
- Block synthetic `.ics` / `text/calendar` downloads; only a real user click can download a calendar.
- Clean logs: omit `reason` on success, add `reason` on every failure, log each method fallback with `yearKey`/`program`/`method`/`ok`/`reason`/`codes`/`overlaps`/`elapsedMs`, and summarise the curriculum self-test to counts plus ten compact failures.

## 2.16.0 (2026-12-13)

- Remove the automatic reload entirely: generating never refreshes the page, switches plan tabs, or triggers calendar downloads.
- Colour the active plan tab red while a schedule is generating, and restore its colour in a `finally` block.
- Add `[GradeSim]` debug logging for every stage: engine start/result, resolved codes, each UI add result, plan write payload, repaint check, and failures.
- Add `gradeSimStorageReport()` plus a `GRADESIM_STORAGE_REPORT` message bridge that reports origin, iframe state, `localStorage`, `sessionStorage`, IndexedDB databases, and whether a plan key exists — because the planner was found to keep no plan in `localStorage`.

## 2.15.0 (2026-12-13)

- Replace the whole solver ladder with a randomized search tree: BFS and DFS over the same tree, with a reshuffled root order and reshuffled child order on every press.
- Delete the previous randomized-repair, MRV/CSP and brute-force build path; the engine now reports `randomized BFS+DFS tree search`, node count, feasible count, finalists and the root order it used.
- Reload the planner once per session after a direct plan write when the grid does not repaint, so the saved `schedule`/`roomCode`/`courseTitle` sections actually render.

## 2.14.0 (2026-12-13)

- Add pointer events (`pointerdown`/`pointerup`) and Enter/Space keyboard activation to card and section clicks, so React/Vue handlers that ignore `.click()` still fire.
- Cache the section row index that worked per term+course in `chrome.storage.local`, and try it first on the next press.
- Prioritise majors before GE electives, then HK/NSTP, both in the schedule engine and in the order subjects are added to the planner.

## 2.13.0 (2026-12-13)

- Treat the planner as the source of truth: it keeps its plan in memory, so writing `room-tba-planner` cannot update the grid. Schedule creation now places subjects by driving the planner's own card → section flow.
- Replace the search-only Method 1 with a verified `card → section row` sequence, with relaxed section-row detection (no strict time format needed) and three click strategies.
- Log `[GradeSim] planner add failed` with the search results and right-panel text when a subject cannot be placed, so the exact control can be identified.
- Only report a subject as placed when the grid or a planner block actually changes.

## 2.12.0 (2026-12-13)

- Write the planner's real section schema — `courseCode`, `section`, `type`, `schedule`, `roomCode`, `courseTitle` — discovered from a live section in the console. Previously only three fields were written, so the planner discarded every generated section.
- Build the `schedule` display string from AMIS meeting times (`M 7:00 AM-8:00 AM`), carry `courseTitle` and `roomCode`, and drop sections without a schedule before saving.
- Expose `gradeSimCurriculumSelfTest()` to the page console through a `GRADESIM_SELFTEST` postMessage bridge, since content scripts live in an isolated world.
- Self-test baseline on the reported term: 309 groups checked, 123 fully placed, 186 partial — mainly groups with no live sections in that term.

## 2.11.1 (2026-12-13)

- Detect the timetable grid itself (M/T/W/Th/F header row) and verify placements against blocks inside it, instead of relying on side-panel cards.
- Clone the section schema from any section already in the planner before writing, so a saved plan uses the exact keys the planner accepts; the observed key list is logged once.
- Repaint detection now waits for the grid via `waitForMutation` instead of fixed sleeps.
- Add `gradeSimCurriculumSelfTest()` (and an automatic run once classes load) that builds a schedule for every group of all 35 programmes against the live class list and logs a pass/fail summary.
- Add a `fast` mode to the scheduler (60 candidates, 25 repair moves, 300 ms, no brute force) for that sweep.

## 2.11.0 (2026-12-13)

- Verify every placement instead of trusting a click: a subject only counts once the planner actually renders it, and a section only counts once the grid changes.
- Add `waitForMutation()` so placement waits for the planner's own repaint (MutationObserver + bounded poll) instead of fixed sleeps.
- Use a strict Fisher–Yates `shuffleInPlace()` for slot/row selection.
- Fix the contradictory status line (`placed 6; no free section for …`): a verified success now leaves the retry list, and an ignored click is removed from the placed list.
- When the planner registers nothing, say so and fall through to the randomized repair / CSP / brute-force engine that writes the plan directly.

## 2.10.2 (2026-12-13)

- Add an exhaustive brute-force final fallback: pruned depth-first enumeration of the whole section cartesian product, capped at 400 000 combinations or 2 500 ms.
- Small search spaces (≤ 50 000 combinations) are brute forced even when a randomized schedule exists, so the provably best arrangement is used; equal-scoring optima are still chosen at random.
- Report `exhaustive` vs `capped` coverage, the combination count, and a `✓`/`✗` log of every method attempted in the planner status line.
- When no complete schedule exists, return and report the best partial placement instead of claiming an invalid timetable.

## 2.10.1 (2026-12-13)

- Use randomized candidate generation with overlaps allowed during exploration, hard-conflict measurement, bounded section move/swap repair, separate strict validation, weighted optimization, and diversity selection as the data-driven schedule engine.
- Keep candidate generation and strict validation separate; only zero-hard-violation schedules can be final alternatives.
- Track generated/feasible/repaired candidates, average initial conflicts, first-feasible time and elapsed search time; show method and quality stats in the planner status line.
- Bound candidate count, repair steps, option neighbourhood and total runtime; keep MRV/CSP as a fallback and partial non-conflicting placement as the final fallback.
- Keep the planner-native Find schedules route first when available, and use the randomized repair engine before the MRV/CSP fallback.

## 2.10.0 (2026-12-13)

- Rebuild the schedule engine as a constraint-based timetabling solver: hard constraints (no overlap, Mon–Sat 7:00 AM–7:00 PM window, atomic lecture/lab groups, distinct courses) plus MRV backtracking with a node budget.
- Rank complete schedules with the weighted objective `Z = 1·V + 2·B + 1.5·I + 4·W` (vacant periods, daily imbalance, long idle gaps, early/late classes) and keep the top five distinct alternatives.
- Keep a greedy best-effort fill for over-constrained terms, and report the number of alternatives and the objective score in the status row.
- Keep the planner's own Find schedules engine as the first choice when its panel is available.

## 2.9.9 (2026-12-13)

- Drop `HK 13` from the curriculum: `HK 12 or 13` now resolves to `HK 12`, and HK 13 is filtered out of every programme.
- Create a Schedule now randomises the planner's own **Find me a schedule** controls (start time, free weekday, lunch, walking) and picks one of the generated candidate schedules at random, so each press gives a different valid timetable.
- Report how many candidates the planner offered in the status line.

## 2.9.8 (2026-12-13)

- Fix `visible is not defined` in the planner content script by giving it its own visibility helper, which also repairs the planner conflict check.
- Expand either-or curriculum tokens properly: `HK 12 or 13` now yields `HK 12` and `HK 13`, and bare numbers such as `13` are never listed as subjects in any curriculum.

## 2.9.7 (2026-12-13)

- Keep Your program and CURRICULUM selected across planner re-renders and Browse all courses; only a fresh tab or reload returns to Pick a Program.
- Create a Schedule now falls back to the Browse all courses cards when the search box lists nothing, and reports the method that actually produced the schedule (Method 1 planner Find schedules, Method 2 search/section match, Method 2b browse cards, Method 5 plan write).
- Force the planner to redraw after a written plan by re-selecting plan tabs, and state plainly when the grid did not redraw.

## 2.9.6 (2026-12-13)

- Stop placing a subject from switching the sidebar to Browse all courses; the sidebar keeps the clicked subject's sections, and the search box is restored to that code.
- Add an opaque planner notification for Add, Remove, Undo, Redo and Create a Schedule, so confirmation no longer fades out.
- Surface the real Create a Schedule error in the status row and the console instead of a generic message.

## 2.9.5 (2026-12-13)

- Mount the curriculum block directly under the **Search courses** bar instead of at the end of the sidebar, so it never requires scrolling past the course list.
- Keep every control inside the grey block and let long labels, selects and codes wrap onto new lines.
- Add more insertion methods for Create a Schedule: multi-strategy typing (native setter, `setRangeText`, `execCommand`, real key events, Enter), mouse/pointer clicking, and browsing the full course list with **Show more** pagination.
- Remind the flow to try the planner's own **Find schedules → Use this schedule** generator first, then the section matcher, then the AMIS solver, then a direct plan write.

## 2.9.4 (2026-12-13)

- Create a Schedule now uses the planner's own **Find me a schedule → Use this schedule** generator first, so the chosen sections come from the planner's real data model.
- Fall back through per-subject fitting-section placement, then the AMIS-data backtracking solver, then a direct plan write.
- Add a real **Your program** dropdown that always starts on **Pick a Program** on a fresh tab or reload; the planner's own select is kept hidden as the value carrier.
- **Browse all courses** now lives under the grey curriculum block, and the planner's duplicate button under Your program is hidden.
- Programme and curriculum dropdowns stay mounted while searching or browsing courses.

## 2.9.3 (2026-12-13)

- Generate schedules by driving the planner's own course search and section list, so subjects are inserted exactly like a student adds them and really appear on the grid.
- Create a Schedule no longer depends on the AMIS class cache; the AMIS-data path remains as a fallback when the planner search box is not found.
- Move **Browse all courses** under the CURRICULUM dropdown, where course searching happens.
- Start both dropdowns blank: the programme select is cleared when it offers a placeholder, and CURRICULUM stays empty until a programme is chosen.

## 2.9.2 (2026-12-13)

- The CURRICULUM dropdown now follows the **Your program** selection and is built from the UPLB programme database, so any degree programme can be browsed (BSCS keeps the curated 2018 sheet with GE/ELECTIVE, Thesis and SP groups).
- Both dropdowns start empty: nothing is listed until a programme is actually selected.
- Hide the planner's own course-chip list under the programme picker; **Display All Subjects** now shows every subject of the selected programme.
- Stop Create a Schedule from reloading the page: the restored plan is verified through the planner's own store, and a rejected write is reported instead of silently refreshing.
- Expose the programme and catalog databases to the planner content script so prerequisites and curricula resolve on that page.

## 2.9.1 (2026-12-13)

- Move the curriculum picker (year/semester dropdown, codes, Create a Schedule, Display All Subjects) out of the toolbar and into the left sidebar course list, re-attaching it whenever the planner re-renders.
- Make every curriculum subject pill clickable: it picks a random section that fits the current schedule, merges it into the plan, and records the change on the undo stack.
- Replace Create a Schedule's single greedy pass with randomized backtracking plus reshuffled restarts, and fall back to a partial best-effort schedule that reports the subjects it could not place.
- Report missing AMIS section data ("Refresh classes from AMIS") instead of failing silently, and keep GE/ELECTIVE pills read-only since Create a Schedule fills them.

## 2.9.0 (2026-12-13)

- Add the 2018 BSCS curriculum picker under the planner toolbar: 1st–4th year, 1st/2nd sem, midyear, and the Thesis/SP 4th year groups, showing course codes only.
- Add **Create a Schedule** for the selected year: it randomises real AMIS sections into a conflict-free schedule, fills `GE` slots from the GE elective list, and fills `ELECTIVE` slots from live courses outside the curriculum whose prerequisites are satisfied by the 1st–3rd year subjects.
- Add **Display All Subjects** to show every curriculum code again.
- Every generated schedule is written to the active planner plan and recorded on the undo stack, so `Ctrl + Z` restores the previous schedule.
- Load the curriculum schedule builder and catalog on the planner page; expose `meetingDays`/`minutes` from the AMIS data module for reuse.
- Keep the removal loop, the LIFO `addStack`, the planner-only conflict check and the AMIS overlay messages unchanged.

## 2.8.0 (2026-12-13)

- Rebuild the Add phase as a LIFO `addStack`: the top course is searched, its green Add is clicked immediately, and it is popped only once Active Enlistment reports it as Bookmarked.
- Prefetch the next top-of-stack search while the current Add is confirmed, so adding runs at removal speed with no fixed sleeps.
- Add planner Undo (`Ctrl + Z`) and Redo (`Ctrl + Y`) buttons to the Class Planner toolbar, backed by undo/redo snapshot stacks that survive a reload.
- Record every planner move, section swap, addition and removal as a history step; ignore the shortcuts while typing and disable each button when its stack is empty.
- Keep the working removal loop, the blank-enlistment gate, the Add-only rule and the planner-internal conflict check unchanged.

## 2.7.1 (2026-12-13)

- Remove the startup lag: the enrollment readiness check no longer serializes the whole page body, and the enrollment-section probe checks the id before the full text scan.
- Poll removal with a cheap Remove/Cancel counter instead of the full emptiness check, and run the authoritative blank check once the rows are gone.
- Remove the fixed 2.5 s stall when a row has no visible Remove control, and click every Remove without pausing between clicks.
- Accept a Remove confirmation as soon as it appears, with no leading delay.
- Keep every check: the Add phase still refuses to start unless `enlistmentIsEmpty()` passes.

## 2.7.0 (2026-12-13)

- Add a broad-search burst: clear the filter, list every planned class in one request, then fire all matching Adds back to back and confirm them together.
- Fire the Add click without waiting for the response, and verify the previous course only before the next Add; retry through the full ladder only when the click never landed.
- Remove existing courses in one burst pass instead of one round trip per row, with the verified sequential loop kept as the fallback.
- Cache result-row lookups and throttle the "no data" scan, so polling no longer rescans the page every 25 ms.
- Keep the blank-enlistment gate, the Add-only rule, and Bookmarked verification unchanged.

## 2.6.0 (2026-12-13)

- Cut every fixed sleep in the apply run (removal pacing 1200 → 120 ms, add pacing 900 → 80 ms) and rely on DOM-change polling at 50 ms.
- Keep accepting AMIS confirmation dialogs while polling so short timeouts stay reliable.
- Pipeline the Add phase: the next course is searched while the previous Add settles, and its Bookmarked confirmation is awaited before the next Add is fired.
- Rewind to the first unconfirmed course when resuming, so a pipelined run never skips a subject.

## 2.5.1 (2026-12-13)

- Detect the search result Add control through three passes: green markup, Add labels, and an XPath text scan, including green `<div>` buttons and labels with screen-reader text.
- Stop skipping valid Add controls that sit inside a broad `#active-enlistment` wrapper, and log detection diagnostics when no row matches.

## 2.5.0 (2026-12-13)

- Rebuild the Add phase as a fallback ladder: verified field filling, Apply Filter retries, scored row discovery, click/pointer/keyboard/form activation, and Bookmarked union verification.
- Document every DOM method used to add a planned course in `extension/docs/amis-add-dom-methods.md`.

## 2.4.10 (2026-12-13)

- Recheck Active Enlistment after each section search before activating that row's green Add control.

## 2.4.9 (2026-12-13)

- Restrict planner addition actions to the exact green Add control and advance only after Bookmarked verification.

## 2.4.8 (2026-12-13)

- Restrict Add confirmation detection to actual dialogs so result-row Add links are clicked and verified.

## 2.4.7 (2026-12-13)

- Trigger section-specific green Add controls with the same keyboard, scripted-click, retry, and Bookmarked verification pattern as removal.

## 2.4.6 (2026-12-13)

- Resume planner courses by index after verified removal, adding each section via Search and Add until Bookmarked.

## 2.4.5 (2026-12-13)

- Target the inspected AMIS grid rows and red Remove buttons directly, with slower verified removal steps and Add still paused.

## 2.4.4 (2026-12-13)

- Use the inspected `#active-enlistment` red Remove buttons with slower verified retries; keep course addition paused.

## 2.4.3 (2026-12-13)

- Pause after verified AMIS course removal; keep the Add phase disabled while removal reliability is tested.

## 2.4.2 (2026-12-13)

- Retry and verify disabled bookmarked-course removals, resolve row-level green Add controls, and avoid rejecting schedules when AMIS time metadata is incomplete.

## 2.4.1 (2026-12-13)

- Match AMIS Active Enlistment, Filter, and Add controls when applying a planner schedule.

## 2.4.0 (2026-12-13)

- Validate schedule conflicts before applying, and verify complete DOM removal and section-specific additions.

## 2.2.9 (2026-12-11)

- BS Agriculture, BS Human Ecology, BA Communication Arts, BS Agricultural Biotechnology, BS Agricultural and Biosystems Engineering, BS Electrical Engineering and BS Forestry now list all their majors, streams and specializations, with a Major picker under the program selector and auto-detection from your AMIS grades.
- BS Chemical Engineering has its three majors. Pick General, Sugar Technology or Pulp and Paper Technology under Major, and the checklist and honors count follow that major's curriculum.
- Terms with a GWA from 1.7501 to 2.0000 and at least 15 academic units now show Honor Roll.
- Added a shareable Simple GWA story card on the Grades tab and as a Simple card style in Wrapped.
- The Grades home now shows the latest semester GWA beside the overall GWA, and Simple story cards can use your own background image.

## 2.2.8 (2026-12-11)

- Buttons, tabs and selects are 44 px tall on touch screens.
- PHYS 72, BIO 130A, MATH 133 and SFI 30 need their prerequisites again, so a failed course can delay the plan as it should.
- The Wrapped photo button matches the other buttons.
- Dropdown arrows sit in from the edge.
- The "Set a target" link under the GWA no longer stretches the line above it.
- Save backup and Load backup are now Save a file and Load a file, matching the web app.
- The class planner inside AMIS gets the live AMIS sections and schedules for the term, so it plans with what AMIS shows today.
- The planner on room-tba.uplb.tools gets the same live AMIS classes when you click Refresh classes from AMIS with AMIS open in another tab.
- The "Only N% of courses have known prerequisites" warning is gone. It counted courses with no prerequisite as missing data.
- The honors target and the What if tab use your GWA for Latin honors, so they agree with the honors badge.
- Target has "Try grades on what's left". Pick a grade for any course you still need and see your GWA and Latin honor.
- The sem card can be drawn on Reann Vargas's lunch tray.

## 2.2.7 (2026-12-10)

- The Grades tab says which Latin honor is in reach and the average it needs, with a link to Target.
- The popup shows one notice at a time above the tabs.
- The web app can tell why the last AMIS read failed, so it names the next step.
- The Latin honors GWA note is one line, with the left-out electives in a closed row.

## 2.2.6 (2026-12-10)

- GradeSim's course planner opens inside AMIS next to Room TBA's class planner.

## 2.2.5 (2026-12-10)

- The store summary matches the listing.

## 2.2.4 (2026-12-09)

- Wrapped cards take a photo you choose from your device.
- The program stays unset until you pick one, and the catalog covers every AMIS undergraduate course.

## 2.2.3 (2026-12-09)

- Practicum, thesis and special problem courses wait for incoming senior standing.

## 2.2.2 (2026-12-09)

- Text on the Wrapped highlights card lines up with the tray.

## 2.2.1 (2026-12-09)

- Text, the photo and the credit line sit in the right place on all six Wrapped cards.

## 2.2.0 (2026-12-08)

- Open Room TBA's class planner inside AMIS, with backup plans and conflict checks.
- Show AMIS instructor names locally in Room TBA without adding them to synced notes or exports.
- Leave Firefox update checks to the browser.

## 2.1.36 (2026-12-02)

### Fixes
- BS Human Ecology's HUME 199 can be taken in either 1st or 2nd sem, as AMIS's Program Course Listing shows.

## 2.1.35 (2026-11-27)

### Fixes
- The sem stats card uses Reann Vargas's updated art. The GWA and the link are no longer drawn twice, and the GWA and the hidden-GWA star fit the new tray.
- The Wrapped cards credit Reann Vargas, who drew the art.

## 2.1.34 (2026-11-21)

### Fixes
- BS Economics' two Language Elective rows take only a foreign language course (French, Japanese or Spanish), like BA Communication Arts' foreign language elective.

## 2.1.33 (2026-11-21)

### Fixes
- BS Human Ecology has a Human Settlements Planning major to pick. It fills the seven Major rows with CERP 122, 162, 163, 164, 165, 166 and 170, as the department lists them.
- BS Electrical Engineering's internship (EE 198) sits in the midyear after second year, as the 2018 curriculum and the 2025 catalog put it.

## 2.1.32 (2026-11-20)

### Fixes
- Every special problem (190) counts all its units in the GWA, like CMSC 190. AMIS shows the early units as S, and the final grade applies to them too.
- A thesis (200) counts all its units the same way. Each sem is S while the work is in progress, and the final grade applies to all of it. A 1-unit sem taken to finish it adds no units.

## 2.1.31 (2026-11-20)

### Changes
- When a new version is downloaded, the popup says so and has an Update button that installs it at once. The toolbar icon shows an arrow until then.
- The Wrapped sem card uses Reann Vargas's new SEM STATS tin. It shows your name, the sem, your program, the sem's units, your standing and the GWA. The own line and the best course options are gone, since the new card has no spot for them.

## 2.1.30 (2026-11-18)

### Fixes
- A CMSC 190 unit graded S takes the latest passing CMSC 190 grade, as in the web app. It took the earliest one when there were two.

## 2.1.29 (2026-11-18)

### Changes
- The Planner tab has See my classes in Room TBA. It opens the classes AMIS lists as enlisted in Room TBA's planner, which shows the rooms on the map and saves the schedule to a calendar.

## 2.1.28 (2026-11-18)

### Fixes
- The four HK rows are HK 11 (Wellness and Basic Injury Management) and then HK 12 three times, as the checklists list them. Only HK 11 fills the first row.

## 2.1.27 (2026-11-17)

### Fixes
- A special topics course (191) taken again with a new topic fills another elective slot. AMIS lets every 190, 191, 199 and 200 be taken again.

## 2.1.26 (2026-11-17)

### Fixes
- BS AAE's Major Farm Practice rows take AAE 200, the only code AMIS offers for it.

## 2.1.25 (2026-11-17)

### Fixes
- CMSC 190 counts all three units in the GWA. AMIS shows its first unit as S, and the final grade now applies to it too.

## 2.1.24 (2026-11-17)

### Changes
- BS Agriculture students can pick Agronomy, Animal Science, Horticulture, Agricultural Systems, Landscape Agroforestry, Soil Science or Agricultural Extension as their major, and its major courses and seminar fill the major slots. Animal Science and the four ASI majors also fill their specialized course slots from their institute lists.

## 2.1.23 (2026-11-17)

### Changes
- A checklist line that names either of two courses, like SOC 130 or SOC 135 in BA Socio and CERP, HFDS or SDS 200 in BS HE, takes either one. Eight programs have these lines in the 2025 catalogs.
- BS Industrial Engineering's technical cognates take only the six courses the IE department lists.
- BA Communication Arts' major slots take only the Speech, Theater Arts and Writing courses in the Department of Humanities catalog.
- AA Sports Studies has its ARTS 1 or STS 1 row in first year, as the CAS checklist has it, so another GE course no longer fills it.
- AA Sports Studies' HK Elective slots take only the eight PEd courses the CAS catalog marks as electives.
- The GWA card says when the latest sem's grades below 3.00 mean a warning, probation or worse under UPLB's rules on scholastic standing.
- A 4.00's removal picker says it turns into 5.00 after a year if it isn't removed.
- BA Philosophy's Readings in Speculative Thought slot takes only SPEC, the AMIS code for that course.
- BA Sociology's social science electives take only Anthropology, History, Political Science or Psychology, as the CAS catalog footnote says.

## 2.1.22 (2026-11-16)

### Changes
- GradeSim uses UP maroon (#7b1113), the same maroon as Room TBA.

## 2.1.21 (2026-11-16)

### Changes
- The Latin honors badge names each past sem with under 15 units, since honors need at least 15 units a sem unless the checklist's load is lower or the college accepted a reason.
- BS Math's major electives take only MATH courses, as the CAS catalog says.

## 2.1.20 (2026-11-16)

### Changes
- A restricted elective, such as BA Comm's foreign language and SOSC or PHLO electives, takes only the subjects its checklist names. A PHLO course no longer counts as a foreign language.

## 2.1.19 (2026-11-16)

### Changes
- The sem card and the ID card each keep their own GWA choice. The sem card starts on the full GWA, like the web app.
- A Wrapped card shows a tinted block while it draws.

## 2.1.18 (2026-11-16)

### Changes
- The sem card lines up with Reann's tin. The photo covers the note, and the text follows the tin's tilt and sits centered on the cloth.
- The line under each Wrapped card is gone, and the photo hint sits under its checkbox.
- Previous, Next and Save this card sit right under the card in Wrapped, with the card options below a line.
- The Wrapped cards drop the words after each fact, such as "Your peak", "Tough load" and "You didn't give up".

## 2.1.17 (2026-11-16)

### Changes
- HK 12 taken for more than one sport now fills one HK slot each time. Before, only the first HK 12 counted.
- BS CS free electives no longer wait for senior standing.
- Every Wrapped card credits its design to Reann Vargas and Danica Manadong at the bottom of the image.
- The sem card sits in Reann's tin with a spot for your photo, its GWA, your best course and a ribbon for University or College Scholar. Every other card can leave a polaroid spot for a photo you add in Instagram or Facebook.

## 2.1.16 (2026-11-16)

### Changes
- When AMIS posts new grades, or an INC becomes a grade, the toolbar icon shows how many. Opening the popup says how many are new and clears the badge.
- Help ends with a link to ask a question on GitHub.
- Wrapped opens on a card for your latest sem. It shows University or College Scholar when the sem qualifies, how much you went up from last sem, and your top grade.
- On that card you can pick the sem, write your own line and hide the top grade. The GWA can show as the tier only, 1.xx, 1.8x, 1.x7, 1.87 or in full.
- Cards get a From AMIS mark with the date when the extension read your grades from AMIS and you haven't entered a removal result or left a course out. A loaded backup no longer brings back the read date.

## 2.1.15 (2026-11-16)

### Changes
- Every Wrapped card is drawn on Reann Vargas's picnic art. The GWA card shows your tier, and a checkbox adds the number.
- Semester stats shows a line of your sem GWAs and your comeback sem. The 5.00 count is now part of the grade collection card, so Wrapped has five cards.
- Each card shows gradesim.uplb.tools, and a card saves as a JPEG.

## 2.1.14 (2026-11-16)

### Changes
- The popup uses the same names as the web app. A semester is a sem, a subject is a course, What if is Target, and Export JSON and Import JSON are Save backup and Load backup.
- A sem's GWA shows 4 decimals, like the overall GWA.
- A file GradeSim can't load and an AMIS that doesn't answer now say what to do next.

## 2.1.13 (2026-11-16)

### Changes
- The planner now opens in the web app at gradesim.uplb.tools, which gets your grades from the extension. The extension's own planner page is gone, and Web app replaces Full tab.
- The web app also gets your removal exam results, track, specialization and planner marks, and it loads newer grades by itself after the first import.

## 2.1.12 (2026-11-16)

### Changes
- The Semester stats slide in Wrapped is drawn in the tin frame too, with the best and toughest sems in the tray.
- The GWA slide is always the tin's ID card. The photo upload is gone, and the picture slot is left for a photo added in Instagram or Facebook.

## 2.1.11 (2026-11-16)

### Changes
- The GWA slide in Wrapped is drawn in Reann Vargas's tin frame, and it saves as a 1080 x 1920 story image.
- A name or a photo turns that slide into the tin's ID card, with the year and the program code filled in. Both stay on the device.

## 2.1.10 (2026-11-16)

### Changes
- The GWA sits at the top of the Grades tab instead of above every tab, and What if says the current GWA above its result.
- All text uses Figtree in place of Inter and Raleway.

## 2.1.9 (2026-11-15)

### Fixes
- Each term on the Grades tab opens and closes from its header, and only the newest one starts open.
- The track notice on What if is one short sentence.

## 2.1.8 (2026-11-15)

### Fixes
- The GWA card drops the course count, and What if drops the GWA units and Left to take lists, since the result and the planner already show them.
- No text in the popup or the planner is smaller than 13px.

## 2.1.7 (2026-11-15)

### Fixes
- The Grades tab lists terms newest first by their AMIS term number, and grades imported without a term name show the semester and year in place of "Term 1241".

## 2.1.6 (2026-11-15)

### Fixes
- The Grades tab shows Leave out of GWA only after you press Leave courses out of the GWA, so each course takes less room.
- The What if result no longer repeats your current GWA and target.
- The GWA card has a one-line disclaimer and a plain Updated line, and the site and terms links show once.

## 2.1.5 (2026-11-15)

### Fixes
- The planner no longer lets you mark a course failed when a course that needs it is passed, or mark a course passed when its prerequisite is failed.
- With no grades, the popup shows one line with Refresh and Open AMIS, and Export JSON waits until there are grades.
- A passed course's details no longer show what a failure would block.
- The popup and planner copy uses contractions and full sentences.

## 2.1.4 (2026-11-15)

### Features
- Plan options can save your plan to a file, load it back and export it to Excel.
- Plan options has Print, which puts every term on paper like the official checklist.
- Max load has a third choice, The checklist's load, which allows each sem the units your checklist puts in it.
- The planner is a checklist sheet grouped by academic year, with one line per course. Finished terms collapse to one line with their sem GWA, and a course's details open under its row. It replaces the card grid and its arrows.
- The planner warns when you passed a course whose prerequisite you failed.

### Fixes
- BS CS lists CMSC 190 and CMSC 200 in two sems each, CMSC 198 Practicum in midyear and CMSC 199 Undergraduate Seminar. Taking a course again fills its second row.
- CMSC 131 shows its full title, a free elective in the last term no longer gets a Critical line, and the disclaimer wraps evenly.
- Thesis, special problem and seminar courses that run over two sems show as two rows, like the checklists.
- BS Accountancy, BS ABE, BS CS, BS ME, BS EE, BS FST and BS MatE follow their checklists in the 2025 college catalogs, and 108 rows across 16 programs moved to their checklist sem.
- BS MatE and the four associate programs are available.
- Wrong course titles in BS Agriculture, BS FST, BS AChem, BS ABio and BS CE are fixed, and MATH 27 and 28 are Calculus II and III.
- HK and NSTP no longer count toward the 18-unit cap, so many plans finish a sem or more sooner.
- Among courses with the same prerequisites, the planner places the one not offered next sem first, then follows the checklist order.
- The popup hides the Full tab button on phones.

## 2.1.3 (2026-11-13)

### Features
- BS Biology has its eight majors and BS MST its four specializations. BS MST is rebuilt from the 2025 CAS catalog and is available again.
- A 4.00 gets a removal exam picker. A pass counts as 3.00 and a fail as 5.00 in the GWA, What if and the planner.
- The GWA card shows a separate GWA for Latin honors that counts only as many electives as your program requires.

## 2.1.2 (2026-10-06)

### Features
- BS AAE, BS ABME and BS Economics get a specialization picker.

## 2.1.1 (2026-10-06)

### Fixes
- HIST 1 fills KAS 1 without a manual substitution.
- Planner prerequisite arrows run on evenly spaced lanes.

## 2.1.0 (2026-10-06)

### Features
- The web app at gradesim.uplb.tools can import your grades straight from the extension when you press Import there.
- The planner follows your SP or thesis track.
- First run asks for your program, with a one line terms notice instead of a terms wall. Programs without a checklist yet show as coming soon.
- The What if tab leads with the average you need. When a target is out of reach it shows the best GWA still possible, the best honor still in reach, and a link that opens the planner on the failed course.
- The popup shows when grades were last updated, has Refresh in the main view, and says what to do when AMIS is logged out or does not answer.
- A rough guide notice in the popup and planner for programs with thin prerequisite data.

### Fixes
- A 4.00 or 5.00 stays in the GWA but no longer counts as a completed course. PEd majors' courses are no longer dropped as PE. No honors show before any graded unit, and scholar badges need 15 units with no 5.00, 4.00 or INC.
- The popup fills the screen on Firefox for Android.
- Grades load without reloading AMIS. The extension calls the AMIS grades API once per hour with your login, and Refresh in the popup fetches right away from the open AMIS tab.
- Only the course fields GradeSim uses are saved, not the whole AMIS response.
- Export JSON saves every setting, including planner pins, petitions and theme, with a schema version. Import no longer accepts the terms for you.
- New Clear my data button in Help.
- What if and the planner count remaining units the same way. HK and NSTP complete, GE courses count by code, programs without tracks get no made up free electives, and an average above 3.00 means any passing grade is enough.
- The planner plans 18 units a sem unless you choose 21, free elective cards are never critical, Reset plan asks in a dialog, and a button shows when terms run past the right edge.
- AMIS term ids past 2029 parse.
- A one line unofficial estimate disclaimer sits under the GWA and on the planner.
- Sharper toolbar icons at 16, 32 and 48 px, and one store name, Elbi GradeSim, everywhere.

## [2.0.4] - 2026-10-06

- Same code as 2.0.3, published again.

## [2.0.3] - 2026-10-05

### Fixes
- Planner legend chips are added without `insertAdjacentHTML`, which the Firefox add-on review flags.

## [2.0.2] - 2026-10-05

### Fixes
- Planner markup is built with `DOMParser` instead of `innerHTML`.

## [2.0.1] - 2026-10-05

### Fixes
- Planner icon placeholders are swapped without assigning `outerHTML`.

## [2.0.0] - 2026-10-05

### Features
- Course planner. A curriculum map of your program with prerequisites from the AMIS catalog, the critical path, retakes, petitions and what-if plans, laid out term by term.
- UPLB Tools look. New colors, self-hosted fonts, light and dark themes, and a flat plumbob icon.
- Links point to the new home at gradesim.uplb.tools and its hosted terms and privacy pages.
- Store builds for Chrome, Firefox and Edge are published from CI.

## [1.2.1] - 2026-05-29

### Features
- **Backup & Restore**: You can now export your grades and settings to a JSON file. Use this to safely back up your data or transfer your setup to another device.
- **Official Website**: Launched the official GradeSim landing page and web presence, which is now linked directly from the extension's header and credits.
- **Better Full-Screen Mode**: Constrained the maximum width of the app when opened in a full browser tab so you don't have to strain your eyes scanning across wide screens.

### Improvements & Fixes
- **Help Guide Overhaul**: Completely rewrote the Help section to be specific to UPLB and moved it into its own scrollable menu.
- **Grade Legend**: Added a full UP grading system reference directly inside the Help menu.
- **Easier on the Eyes**: Tweaked the green color palette to be more muted and increased text contrast across the board to reduce eye strain.
- **Smarter Sorting**: Semesters now display in proper chronological order (1st Sem, 2nd Sem, Midyear) instead of alphabetically.
- **Curriculum Updates**: Cleaned up some formatting typos in the curriculum data and officially updated "BS Human Development and Family Studies" to its current name, "BS Human Ecology".
- Fixed an issue where text would get cut off or overlap in smaller badges.
