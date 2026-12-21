# Room TBA / GradeSim Section-Alias Fixes

## ABE 52, CMSC 173 EF, and the Misdirected-Class Families

This document explains the complete set of fixes made for AMIS lecture/component classes that Room TBA was rendering, grouping, migrating, or dragging incorrectly, with special attention to:

- **ABE 52** (`B` lecture + `B1C` / `B2C` CPT components)
- **CMSC 173** (`EF` lecture + `EF-1L` through `EF-5L` labs)
- The **44 conjoined section rows** found in the current-term AMIS mirror that Room TBA's deployed parent parser left standalone or misgrouped, including compact CPTs, multi-digit recits, TBA labs, activity-letter labs, and reversed placeholder labs.

The fixes span two codebases:

1. **Room TBA** (Svelte/Astro web app; worktree `room-tba-amis-aliases` on branch `fix/amis-section-aliases`)
2. **GradeSim extension** (browser extension embedded inside AMIS AMIS and standalone Room TBA planner; repo `GRADESIM`)

> **Important:** These changes are implemented and tested locally but were not deployed in this environment; the Room TBA worktree and GradeSim extension changes remain uncommitted. The GradeSim content script includes an in-browser compatibility path for the currently deployed Room TBA build while the Room TBA web deploy and migration `0066` remain pending.

---

## Table of Contents

1. [Executive Summary](#executive-summary)
2. [The Core Problem: AMIS Names vs. Room TBA's Parent Parser](#the-core-problem-amis-names-vs-room-tbas-parent-parser)
3. [Why Classes Were "Misdirected"](#why-classes-were-misdirected)
4. [ABE 52 Deep Dive](#abe-52-deep-dive)
5. [CMSC 173 EF Deep Dive](#cmsc-173-ef-deep-dive)
6. [The 44 Misdirected / Conjoined Section Rows](#the-44-misdirected--conjoined-section-rows)
7. [Alias Construction Algorithm](#alias-construction-algorithm)
8. [Implementation Layer by Layer](#implementation-layer-by-layer)
   - [Room TBA Shared Alias Module](#room-tba-shared-alias-module)
   - [Room TBA AMIS Import / Normalization / Live Overlay](#room-tba-amis-import--normalization--live-overlay)
   - [Room TBA Planner / Store / UI](#room-tba-planner--store--ui)
   - [Room TBA SQL Migration 0066](#room-tba-sql-migration-0066)
   - [GradeSim Extension Adapter](#gradesim-extension-adapter)
   - [GradeSim Extension Room TBA Content Script](#gradesim-extension-room-tba-content-script)
   - [GradeSim Schedule Engine](#gradesim-schedule-engine)
9. [Plan, Drag, Undo/Redo, and Apply Semantics](#plan-drag-undoredo-and-apply-semantics)
10. [Guardrails and Related Fixes](#guardrails-and-related-fixes)
11. [Verification and Test Coverage](#verification-and-test-coverage)
12. [Before/After Behavior Table](#beforeafter-behavior-table)
13. [File Reference Map](#file-reference-map)
14. [Manual Verification Checklist](#manual-verification-checklist)
15. [Known Limitations and Pending Deployment](#known-limitations-and-pending-deployment)

---

## Executive Summary

Room TBA's planner groups a lecture with its lab/CPT/recit component by parsing section names. AMIS, however, produces many section-name shapes that the deployed parser did not recognize:

- `ABE 52 B1C` and `B2C` are compact CPT children under lecture `B`, but Room TBA only recognized hyphenated children such as `B-1C`.
- `DEVC 30 UV11R` belongs to lecture `UV1`, but naive trailing-digit stripping resolves poorly against `UV1` vs `UV`.
- `FBS 240 TBA1` is a digits-only lab under lecture `TBA`; Room TBA's compact-lab rule expects a trailing `L`.
- `CHEM 192 EF1L` appends an activity letter `L` to lecture section `EF1`.
- `VPHY 243 TBA`, `BMS 302 TBA`, `VEPI 226 TBA`, and `VMED 311/312 TBAL` use reversed or non-prefix placeholder names.

The fix was not to invent parent links in AMIS. Instead, Room TBA and GradeSim now compute a **Room TBA-only alias** for exactly these conjoined AMIS child sections, while preserving the real AMIS section name for search, Apply, and identity checks.

Examples of verified mappings:

| Course | AMIS lecture | AMIS child | AMIS type | Room TBA alias | Reason |
| --- | --- | --- | --- | --- | --- |
| ABE 52 | B | B1C | CPT | B-1C | Compact CPT child needs a dash for Room TBA's parser |
| ABE 52 | B | B2C | CPT | B-2C | Compact CPT child needs a dash |
| FPPS 183 | CD1 | CD11C | CPT | CD1-1C | Greedy multi-digit lecture parent |
| DEVC 30 | UV1 | UV11R | RCT | UV1-1R | Multi-digit lecture recit under UV1, not UV |
| CHEM 192 | EF1 | EF1L | LAB | EF1-1L | Activity-letter lab suffix |
| CHEM 192 | EF2 | EF2L | LAB | EF2-1L | Activity-letter lab suffix |
| FBS 240 | TBA | TBA1 | LAB | TBA-1L | Digits-only lab suffix gets a type letter |
| VEPI 226 | TB | TBA | LAB | TB-1L | Non-prefix activity-letter lab |
| VMED 311 | TBA | TBAL | LAB | TBA-1L | Activity-letter lab suffix |
| VPHY 243 | TBA1 | TBA | LAB | TBA1-1L | Reversed placeholder lab |
| BMS 302 | TBA1L | TBA | LAB | TBA1L-1L | Reversed placeholder lab |
| ABSE 162 | V | V1C | CPT | V-1C | Compact CPT child |
| ABE 53 | AB | AB1L | LAB | AB1L (unchanged) | Already recognized by Room TBA's deployed rule |
| CMSC 173 | EF | EF-5L | LAB | EF-5L (unchanged) | Already hyphenated and already grouped by Room TBA |
| CHEM 18.1 | — | 1L / 10L / 13L / 16L | LAB | unchanged | Numeric-only lab sections remain standalone; they are not children of lecture section `1` |

At a high level:

1. A shared alias module computes aliases deterministically and idempotently.
2. The same aliases are applied to Room TBA's AMIS import, normalized live rows, and live overlay.
3. Migration `0066_merge_amis_section_aliases.sql` backfills existing database terms, including matching `final_exams` sections.
4. Room TBA's grouping/planner uses the aliases to pair lectures and components, keep the lecture fixed, and produce correct drag targets.
5. Plan writes keep canonical Room TBA identities; old raw AMIS plan sections are canonicalized when loaded or reconciled.
6. GradeSim's live-row adapter emits the same aliases so Room TBA's initially stale DB rows and live AMIS rows agree from the first paint.
7. **Apply to AMIS** maps aliases back to the real AMIS section names before submitting.

---

## The Core Problem: AMIS Names vs. Room TBA's Parent Parser

Room TBA's deployed `parentLectureSection` recognized only a narrow set of child naming patterns:

```ts
// Room TBA's deployed parser recognized:
// 1. Hyphenated children: "B-1C", "EF-5L", "UV1-1R"
/^(.+)-\d+[A-Z]+$/

// 2. Compact labs ending in L: "ST11L" -> "ST1", "AB1L" -> "AB"
/^(.+)\dL$/

// 3. Trailing recits: "AB1R" -> "AB1", "ST2R" -> "ST2"
section.endsWith("R")
```

It did **not** recognize:

- Compact CPT names: `ABE 52 B1C`, `ABE 52 B2C`, `FPPS 183 CD11C`
- Greedy multi-digit lecture recits: `DEVC 30 UV11R` under lecture `UV1`
- Digits-only labs: `FBS 240 TBA1`, `FBS 242 TBA2`, `VEPI 225 TBA1`, etc.
- Activity-letter lab suffixes: `CHEM 192 EF1L`, `CHEM 192 EF2L`, `VMED 311 TBAL`, `VMED 312 TBAL`
- Reversed/non-prefix placeholders: `VPHY 243 TBA` under lecture `TBA1`, `BMS 302 TBA` under lecture `TBA1L`, `VEPI 226 TBA` under lecture `TB`

Because AMIS rows often carry only the child section and sometimes an embedded `parent` object, this naming mismatch caused four distinct classes of bugs:

1. **Standalone components**: `B1C` was treated as a standalone offering rather than `B` + `B1C`.
2. **Standalone lecture ghosts/targets**: the lecture `B` remained a separate lecture-only offering, appearing as a stray dashed ghost beside the CPT alternatives.
3. **Drag loss / stale plans**: dragging could replace a course with only the child or only the lecture; old raw plan refs (`B2C`) did not match migrated alias rows (`B-2C`); reconciliation could mark them stale and reload in a loop.
4. **Live/DB mismatch**: DB rows had raw AMIS names while live AMIS overlay rows carried aliases, so the first DB-only planner mount briefly split or invalidated classes before the live overlay arrived.

The fix keeps AMIS authoritative and applies Room TBA's own needed section alias at every boundary.

---

## Why Classes Were "Misdirected"

"Misdirected" had several concrete causes, all fixed:

### 1. Wrong Section Identity from Stale DB Rows

GradeSim used to post compact cache rows directly into Room TBA's `ROOM_TBA_LIVE_CLASSES` channel. Room TBA's normalizer expects raw AMIS-style top-level fields (`course_code`, `course_code`, `course_title`, `section`, `type`, `term_id`, `facility_id`, `class_dates`, and a `parent` with the same field shape). The compact cache stores the course code under `course.course_code`, so Room TBA rejected the live rows and silently fell back to its outdated class database.

Result before the fix:

- **CMSC 173** showed stale lecture/lab combinations such as `F` / `F-1L` instead of live AMIS `EF` / `EF-1L`..`EF-5L`.
- Valid AMIS sections were marked **"Not offered this term"**.
- Dragging showed dashed alternatives (`F-1L -> F-5L`, etc.) that did not correspond to AMIS.
- Course search could show stale sections like `CMSC 173 F-1L`.

The adapter now produces raw Room TBA-compatible rows (`roomTbaLiveRows`) with no faculty PII, and Room TBA's `overlayLive` uses live AMIS rows as authoritative for section existence, title, type, and schedule while borrowing rooms/metadata from the DB by exact alias key.

### 2. Prefix Queries Returning Overlapping Courses

`/api/classes?course_code=` is a prefix filter. Fetching `CHEM 32` can return `CHEM 32`, `CHEM 32.1`, and `CHEM 320` rows; fetching `CHEM 18` can return `CHEM 18.1` and `CHEM 180` rows. Before exact filtering, a plan containing both base and `.1` course fetched the same `.1` rows twice and concatenated them. Ghost/alternative duplicate keys crashed Svelte with `each_key_duplicate`, blocking drag entirely.

Fixed by:

- exact normalized course filtering per fetch in `PlannerScreen.svelte`
- composite row dedupe by `termId::courseCode::section::type`
- dedupe inside `groupClassesByOffering`
- exact course/section `OfferingIndex` maps for alternatives
- collision-resistant ghost keys in `PlannerGrid.svelte`
- duplicate ghost-key guards in the extension page-world dedupe hook

### 3. Loose Section-Pattern Parsing

Loose regexes could misread numeric-only lab section names such as `10L`, `13L`, and `16L` as children of lecture section `1`. That made standalone `CHEM 18.1` labs look like they belonged to a nonexistent lecture `1`, causing misgrouping and wrong alternatives.

Fixed by requiring a letter in the parent candidate before numeric suffix stripping in both Room TBA's grouping helpers and GradeSim's `sectionUnit` / parent-candidate logic. Valid letter-bearing families such as `1AB2L -> 1AB`, `ST11L -> ST1`, `CD11C -> CD1`, and `UV11R -> UV1` still resolve.

### 4. Cross-Course Prefix Confusion

Room TBA's group and alternative code compared/grouped rows partly by prefix and raw section strings. A lab row of `CHEM 32.1` could show up in `CHEM 32` alternatives or be fetched from both courses, and old plan references could point to mismatched rows.

Fixed with exact normalized course keys, exact course filtering, row dedupe, and canonicalization of old plan/shared refs.

### 5. Plan Migration and Reconcile Loops

After aliases were introduced, old plans/refs still contained raw AMIS names such as `ABE 52 B2C` or `VMED 311 TBAL`. Room TBA's `refreshActivePlan` could mark those stale, trigger a reload, reset the live overlay, and repeat.

Fixed by:

- `canonicalizeRoomTbaSection` for old raw section refs
- compatibility alias migration in GradeSim's content script (`migrateActivePlanAliases`)
- in-place plan hydration when Room TBA advertises `data-room-tba-plan-sync="1"`
- live refresh requests (`ROOM_TBA_REFRESH_LIVE_CLASSES`) for transient stale flags instead of reloading
- a session-scoped reload guard for automatic reconcile/migration reloads
- reactive `liveVersion` refetching in Room TBA instead of remounting `PlannerScreen`

---

## ABE 52 Deep Dive

### AMIS Data Shape

ABE 52 represents Agricultural Structures I. The lecture row uses a short section name (`B`) while the CPT components use compact conjoined names (`B1C`, `B2C`). AMIS may also include an explicit `parent` object pointing at the lecture, but Room TBA's deployed parser did not use compact CPT names to link them.

### What Went Wrong Before the Fix

1. **Room TBA grouping**
   - `parentLectureSection` did not recognize `B1C` or `B2C` because the deployed rule only recognized hyphenated slots (`B-1C`) and compact labs ending in `L`.
   - `groupClassesByOffering` therefore produced separate groups:
     - standalone lecture `B`
     - standalone `B1C`
     - standalone `B2C`
2. **Drag ghost/targets**
   - `PlannerGrid` builds targets from grouped offerings. A standalone lecture group survived alongside the CPT offerings and rendered a stray dashed ghost box over the planned lecture (`ABE 52` showed `B` alongside `B2C`).
3. **Live/DB desync**
   - GradeSim's live adapter avoided renaming names Room TBA already understood, but Room TBA's DB still had raw `B1C`/`B2C`. The first DB fetch could replace live rows with old names, mark the component stale, refresh/remount the planner, and briefly separate the lecture from the CPT.
4. **Dragging and kept units**
   - Drag replaced the whole course with the dragged offering. If a lecture/CPT unit was not linked, the lecture could disappear or be replaced incorrectly.
   - Extra child alternatives could remain in the plan after a move, or moving a lecture could lose the previously selected CPT.
5. **Old saved plans**
   - Saved plans and shared links containing `B1C`/`B2C` did not match migrated alias rows `B-1C`/`B-2C`.

### What Was Changed for ABE 52

1. **Alias mapping**
   - `ABE 52 B1C -> B-1C`
   - `ABE 52 B2C -> B-2C`
   - The real AMIS names remain `B1C` and `B2C` in AMIS-facing flows.
2. **Room TBA shared alias module**
   - `src/lib/amis/section-aliases.ts` detects compact CPT children with the pattern `parent + digits + letter suffix` (`^(.+)\d+[A-Z]+$`), resolves the lecture prefix `B`, and injects a dash: `B-1C`, `B-2C`.
   - The alias map keeps an inverse `originals` map so the planner and extension can translate back to `B1C`/`B2C` before Apply.
3. **Room TBA import and live overlay**
   - `import-classes.ts` calls `applyRoomTbaSectionAliases(normalized)` before building class rows, so future imports store `B-1C`/`B-2C`.
   - `live-classes.ts` applies the same aliases to incoming live rows (`setLiveClasses`) and matches overlays against DB rows by exact alias key, so live rows and migrated DB rows line up on the first paint.
   - `overlayLive` preserves room metadata from the DB row keyed by `courseCode::section::type`, matching `ABE 52 B-1C CPT` to the DB's alias row.
4. **Room TBA grouping**
   - `groupClassesByOffering` now finds parent lecture groups via `parentLectureCandidates` / `resolveParentLecture`, merges duplicate rows by course/section/type, injects the lecture row `B` into each CPT offering (`B-1C`, `B-2C`), and filters out the standalone lecture-only group.
   - Each ABE 52 offering becomes `B` + `B-1C` or `B` + `B-2C`, with the CPT as the distinguishing component.
5. **Room TBA drag/ghost behavior**
   - `PlannerGrid` skips LEC rows when an offering contains a distinguishing non-LEC row (`hasDistinguishing`). The lecture `B` stays fixed in the plan; only `B-1C` and `B-2C` appear as dashed targets.
   - Ghost keys/columns dedupe by section/time and use collision-resistant keys.
6. **Migration `0066`**
   - SQL backfill rewrites matching `classes` rows for existing terms and updates matching `final_exams` rows to the same alias, then bumps the `"update"` sync keys for `classes` and `final_exams`.
7. **GradeSim live adapter and content script**
   - `extension/src/amis-data.js` mirrors the Room TBA alias logic, including compact CPT handling (`ABE 52 B1C -> B-1C`).
   - `extension/src/room-tba.js` uses the inverse map for plan/Apply translation and migrates saved plans from `B1C`/`B2C` to `B-1C`/`B-2C` without leaving duplicate or stale entries.
   - `ensureActivePlanUnits()` reconciles the plan against AMIS's real parent links: missing lectures are added, missing children are restored, and extra child alternatives are removed.
8. **Apply to AMIS**
   - `coursesForAmis()` maps `B-1C -> B1C` and `B-2C -> B2C` before constructing the AMIS enrollment payload.

### ABE 52 Before / After

| Stage | Before | After |
| --- | --- | --- |
| Grouping | Separate `B`, `B1C`, `B2C` offerings | `B` + `B-1C` and `B` + `B-2C` offerings |
| Drag targets | Stray lecture ghost `B` alongside CPT ghosts | Only CPT alternatives `B-1C`, `B-2C`; lecture stays fixed |
| Plan writes | Could contain raw/mixed name or lose lecture | Canonical alias rows; lecture + one CPT unit preserved |
| Old raw refs | Stale mismatch | Canonicalized to alias rows |
| Apply payload | Could send alias or miss unit | Sends original AMIS `B1C` / `B2C` with lecture |
| Conflict rules | Lecture/CPT could look like separate overlapping classes | Lecture and its CPT are one unit |

---

## CMSC 173 EF Deep Dive

### AMIS Data Shape

CMSC 173 (Human-Computer Interaction) has a lecture section `EF` and lab sections `EF-1L`, `EF-2L`, `EF-3L`, `EF-4L`, `EF-5L` (with AMIS `parent` metadata pointing to the lecture `EF`). The hyphenated lab names already match Room TBA's deployed parser pattern.

### What Went Wrong Before the Fix

The CMSC 173 EF issues were different from ABE 52's naming issue:

1. **Stale DB fallback replaced live AMIS data**
   - GradeSim posted compact cache rows in a shape Room TBA's live normalizer rejected.
   - Room TBA fell back to its own outdated database, showing `CMSC 173` as `F` / `F-1L` style sections instead of live AMIS `EF` / `EF-1L`..`EF-5L`.
   - The UI marked real AMIS sections as not offered and showed invalid drag alternatives.
2. **Wrong sections could be treated as competing lectures**
   - Because the DB fallback and live payload disagreed, room metadata and section identities were mixed. The planner could briefly show the lecture and labs from different sources.
3. **Lecture ghost pollution**
   - `PlannerGrid` must skip LEC rows when an offering has a distinguishing lab/recit component. Without correct grouping/identity, the lecture `EF` could appear as a separate dashed ghost instead of staying fixed.
4. **Moving a block reset the chosen lab**
   - After a drag, a lecture-only plan could be restored incorrectly. The old logic stopped at the first non-empty undo snapshot (which could already be the post-drop lecture-only plan), so restoring a moved CMSC 173 lecture could default to the first cached lab `EF-1L` instead of preserving the previously chosen `EF-5L`.
5. **Prefix/fetch races**
   - Draft/live payloads could refetch and temporarily replace aliased rows, making the grid flash or mark sections stale.

### What Was Changed for CMSC 173 EF

1. **Raw AMIS live-row adapter**
   - `roomTbaLiveRows()` in `extension/src/amis-data.js` adapts compact cache rows into Room TBA's expected raw shape:
     - top-level `course_code`, `courseCode`, `course_title`
     - nested `course.course_code` / `course.title`
     - `section`, `type`, `term_id`, `facility_id`
     - `class_dates`
     - `parent` with inherited course fields and parent dates
   - Faculty data is excluded from this payload.
2. **Embedded parent expansion**
   - `extractClassRows()` and `withEmbeddedParents()` add lecture rows that AMIS only embeds inside a child's `parent` field, so `EF` is present even when AMIS returns only lab rows.
   - Room TBA's `live-classes.ts` overlays live rows onto DB rows by exact alias key; live AMIS decides which sections exist and when they meet, while DB rows contribute rooms/metadata.
3. **No unnecessary renaming of CMSC 173**
   - `EF` is a lecture; `EF-5L` is already an accepted hyphenated child. Both are unchanged by `applyRoomTbaSectionAliases` — the function is idempotent and leaves lectures and already-valid slots alone.
   - `CMSC 173 EF-5L` is used as a control case in tests to ensure valid names are not doubled or renamed.
4. **Grouping and planner display**
   - Each offering is `EF` lecture + one `EF-1L`..`EF-5L` lab.
   - `PlannerGrid` renders ghosts only for the distinguishing lab component; the `EF` lecture block remains stable.
   - Drag alternatives use exact `CMSC 173` offerings, with collision-resistant keys and deduped rows.
5. **Preserve the chosen lab across moves/undo**
   - `previousPlanSections()` now scans **every** undo snapshot, not just the first non-empty one. Moving CMSC 173 and restoring it prefers the previously chosen lab (`EF-5L`) over the first cached lab (`EF-1L`).
   - `ensureActivePlanUnits()` restores a missing child from AMIS alternatives and removes extra alternatives, keeping one lecture + one lab.
6. **In-place live updates and reload safety**
   - Room TBA's `AmisPlanner`/`Entry` pass reactive `liveVersion` instead of remounting `PlannerScreen`; `PlannerScreen` refetches with a `refreshSeq` guard so an older DB-only promise cannot overwrite a newer live payload.
   - `refreshActivePlan` canonicalizes old raw refs against current rows.
   - GradeSim requests a live-row refresh instead of reloading when a transient stale flag appears on an already-aliased section.
7. **Apply mapping**
   - `coursesForAmis()` translates plan aliases to original AMIS names where needed; CMSC 173's unchanged hyphenated names pass through and the original `EF` / `EF-5L` identity is sent to AMIS.
8. **Conflict handling**
   - `sameUnitPair` / explicit AMIS parent links ensure a lecture and its own lab/CPT are one enrollment unit and are not flagged as a self-conflict.

### CMSC 173 EF Before / After

| Stage | Before | After |
| --- | --- | --- |
| Section source | Stale DB `F` / `F-1L` style rows | Live AMIS `EF` / `EF-1L`..`EF-5L` |
| Live overlay | Compact rows rejected, DB fallback used | Raw adapter accepted; live AMIS authoritative |
| Lecture identity | Could split/mislabel against DB rows | `EF` lecture groups with one `EF-NL` lab |
| Drag ghosts | Invalid/stale alternatives or stray lecture ghost | Valid lab alternatives; lecture fixed |
| Move/restore lab | Could reset to first cached `EF-1L` | Restores previous lab, e.g. `EF-5L` |
| Apply | Risk of mismatched raw/alias identity | Sends original AMIS `EF` / `EF-5L` |
| Reload/remount | Live remount flashed/faded planner | Reactive `liveVersion` updates rows in place |

---

## The 44 Misdirected / Conjoined Section Rows

A full scan of the current-term AMIS mirror (13,224 rows across 1,688 courses in term 1262) found **44 conjoined child rows** that Room TBA's deployed parent parser left standalone. They fall into these families.

### Family A — Compact CPT Children (16 rows)

Compact CPT names use a lecture prefix plus digits plus `C`/other letter, without a dash:

- `ABE 52` `B1C` / `B2C` under lecture `B`
- `ABE 62` `D1C` / `D2C`
- `ABE 77` `AB1C` / `AB2C`
- `ABSE 162` `V1C` under lecture `V`
- `CE 133` `CD1C` / `CD2C`
- `FPPS 183` `AB1C` / `CD11C` / `CD21C` / `GH1C` / `UV1C`
- `ME 45` `CD1C` / `CD2C`

Fix: find the actual lecture parent (including greedy multi-digit parent candidates such as `CD1` for `CD11C`) and insert a dash before the trailing numeric+letter component (`CD11C -> CD1-1C`, `B1C -> B-1C`).

### Family B — Multi-Digit Lecture Recits (14 rows)

Courses such as `DEVC 30`, `DEVC 50`, and `DEVC 195` have lecture sections such as `UV1`, `UV2`, `CD1` and recits such as `UV11R`, `UV12R`, `CD11R`.

Fix: strip trailing digits one at a time while preserving the letter check, preferring the most specific existing lecture (`UV11R -> UV1-1R`, not a nonexistent `UV`). The existing recit suffix rule was extended to carry the correct dashed alias for the deployed Room TBA parser.

### Family C — Digits-Only Labs Under `TBA` (7 rows)

`FBS 240`, `FBS 242`, `VEPI 225`, `VMCB 227`, `VPAR 236`, `VPH 224`, and `VPTH 223` use lecture section `TBA` with lab sections like `TBA1`.

Fix: resolve the longest matching lecture prefix, then append the AMIS component type letter so the alias matches Room TBA's hyphenated pattern: `TBA1 -> TBA-1L`.

### Family D — Activity-Letter Lab Suffixes (4+ rows)

`CHEM 192` has lectures `EF1`/`EF2` and labs `EF1L`/`EF2L`; `VMED 311`/`312` have lecture `TBA` and lab `TBAL`.

Fix: when the section is a lecture prefix followed only by activity letters and the row is a component type, synthesize `<parent>-1<typeLetter>`:

- `CHEM 192 EF1L -> EF1-1L`
- `CHEM 192 EF2L -> EF2-1L`
- `VMED 311 TBAL -> TBA-1L`

### Family E — Reversed / Non-Prefix Placeholder Labs

- `VPHY 243` has lecture `TBA1` and lab `TBA` -> `TBA1-1L`
- `BMS 302` has lecture `TBA1L` and lab `TBA` -> `TBA1L-1L`
- `VEPI 226` has lecture `TB` and lab `TBA` -> `TB-1L`

Fix: when the lab section is shorter than / reversed relative to a unique lecture and the remainder consists only of digits/letters, use the lecture's trailing digits (or default `1`) plus the component type letter as the synthetic remainder (`<parent>-<digits><typeLetter>`).

### Unchanged Valid Families

The following were deliberately left unchanged to avoid double-aliasing or breaking standalone labs:

- `CMSC 173 EF` + `EF-5L` — already hyphenated and recognized.
- `ABE 53 AB` + `AB1L` — already recognized as a compact lab.
- `CMSC 173 EF-5L` — control case confirming valid names are idempotent.
- `CHEM 18.1 1L`, `9L`, `10L`, `13L`, `16L` — numeric-only labs must stay standalone and are not children of lecture section `1`.

---

## Alias Construction Algorithm

Both Room TBA (`src/lib/amis/section-aliases.ts`, plus SQL mirror in migration `0066`) and GradeSim (`extension/src/amis-data.js`) implement the same precedence and safety checks.

For each exact `(term, course_code)` group:

1. **Index all existing rows**
   - Track every section name, squashed section name, lecture sections (`type === "LEC"`), and currently allocated aliases.
   - Include explicit `parent.section` in the known sections/lectures when it belongs to the same term.

2. **Consider only non-LEC component types**
   - Types covered: `LAB`, `CPT`, `RCT`, `REC`, `RECIT`, `IND`.
   - Lecture rows never get renamed.

3. **Resolve the actual AMIS parent lecture in this precedence order**
   - Explicit AMIS `parent.section` when valid (same term, different from child, and gives an existing parent context).
   - Section-pattern candidate chain:
     - hyphenated: `^(.+)-\d+[A-Z]+$` -> base before dash
     - trailing recit `R`: strip final `R`, then try digits chain
     - compact child: `^(.+)\d+[A-Z]+$` -> strip trailing digits/letters to a letter-bearing lecture; try specific candidates from most specific to least specific (e.g. `UV1` then `UV`)
   - Longest lecture prefix whose remainder is only digits (`^\d+$`), e.g. `FBS 240 TBA1` -> `TBA`.
   - Longest lecture prefix whose remainder is only letters (`^[A-Z]+$`), e.g. `CHEM 192 EF1L` -> `EF1`, `VEPI 226 TBA` -> `TB`.
   - Reversed unique placeholder: lecture starts with the child section and remainder matches `^(?:\d+[A-Z]*|[A-Z]+)$`, e.g. `VPHY 243 TBA` under `TBA1`, `BMS 302 TBA` under `TBA1L`.
   - If no parent is found, leave the row unchanged.

4. **Skip exactly what Room TBA already groups**
   - Compute the parent Room TBA's deployed parser would select from the raw section (`selectedParent`).
   - If `selectedParent === actualParent`, no alias is needed. This keeps `EF-5L` and `AB1L` unchanged and makes the operation idempotent.
   - Also skip already-generated aliases (`B-1C`, `TBA-1L`, etc.) because their selected parent is already their actual parent.

5. **Build the alias suffix**

   If the child starts with the actual lecture parent:

   - Remainder matches `^\d+[A-Z]+$` -> `parent-remainder` (e.g. `B1C -> B-1C`, `CD11C -> CD1-1C`, `UV11R -> UV1-1R`)
   - Remainder matches `^\d+$` -> append component type letter (`LAB = L`, `CPT = C`, `RCT/REC/RECIT = R`, else first type letter or `X`): `TBA1 -> TBA-1L`
   - Remainder matches `^[A-Z]+$` -> synthesize `1<typeLetter>`: `EF1L -> EF1-1L`, `TBAL -> TBA-1L`

   If the child is reversed / non-prefix with an explicit parent:

   - Use parent trailing digits (or `1`) plus type letter: `VPHY 243 TBA` under `TBA1 -> TBA1-1L`, `BMS 302 TBA` under `TBA1L -> TBA1L-1L`.

6. **Safety checks before accepting an alias**
   - Alias must be non-empty, different from the original, match Room TBA's hyphenated pattern `^(.+)-\d+[A-Z]+$`, and be at most 16 characters.
   - If the alias does not preserve the squashed section name (synthetic aliases such as `TBA-1L` vs `TBA1`), require that the algorithm constructed it synthetically and verify no existing section/alias collision exists.
   - Do not overwrite an existing section name, existing alias, or an alias already claimed by another original section.
   - Store both directions:
     - `term|COURSE CODE|SQUASHED_SECTION -> alias`
     - `originals: term|COURSE CODE|SQUASHED_SECTION -> real AMIS section`

7. **Idempotency**
   - Applying the alias map a second time produces zero aliases because aliases are already recognized and skipped.

### Why the Inverse Map Matters

After normalization, `B1C` and `B-1C` squash to the same letters/digits, so the forward lookup works with section squashing. Synthetic aliases intentionally change the characters (`TBA1` -> `TBA-1L` squashes differently), so the `originals` inverse map is required to map back to AMIS's real section when applying to AMIS or matching cached AMIS rows.

---

## Implementation Layer by Layer

### Room TBA Shared Alias Module

**File:** `src/lib/amis/section-aliases.ts`

Primary exports:

- `roomTbaSectionAliases(rows, fallbackTerm)` -> `Map` of forward aliases plus non-enumerable `originals`
- `applyRoomTbaSectionAliases(rows, fallbackTerm)` -> rows with aliases applied immutably
- `roomTbaSectionAliasKey(term, courseCode, section)` -> normalized key
- `originalRoomTbaSection(aliases, term, courseCode, section)` -> reverse lookup
- `canonicalizeRoomTbaSection(courseCode, section, type, rows, fallbackTerm)` -> maps old raw plan refs (`B2C`) onto migrated rows (`B-2C`)

Used by:

- `src/lib/amis/import-classes.ts`
- `src/lib/amis/live-classes.ts`
- `src/lib/planner/import-shared.ts`
- `PlannerStore.refreshActivePlan()` in `src/lib/stores/planner-store.svelte.ts`

### Room TBA AMIS Import / Normalization / Live Overlay

**Files:**

- `src/lib/amis/normalize-class.ts`
- `src/lib/amis/import-classes.ts`
- `src/lib/amis/live-classes.ts`
- `src/lib/amis/types.ts`

Key behaviors:

- `extractClassRows()` expands embedded `parent` lecture rows that AMIS only sends inside child rows. Parent term mismatch is rejected.
- `import-classes.ts` applies `applyRoomTbaSectionAliases()` before inserting class rows, so the database contains aliases (`B-1C`, `TBA-1L`, etc.) while preserving the original AMIS meaning through the alias inverse map.
- `live-classes.ts`:
  - `setLiveClasses(termId, payload)` normalizes incoming rows, applies aliases idempotently, and stores them.
  - `overlayLive(termId, prefix, dbRows)` overlays live rows by exact key `courseCode::section::type` (uppercased); live row existence/section/type/title/schedule win, DB row room/directions/ids are preserved when matched.
  - Other terms/prefixes fall through correctly, preventing stale and duplicate overlays.

### Room TBA Planner / Store / UI

**Files:**

- `src/components/svelte/planner/PlannerScreen.svelte`
- `src/components/svelte/planner/PlannerGrid.svelte`
- `src/components/svelte/planner/AmisPlanner.svelte`
- `src/components/svelte/Entry.svelte`
- `src/lib/class-offering-groups.ts`
- `src/lib/planner/alternatives.ts`
- `src/lib/planner/import-shared.ts`
- `src/lib/classes-api.ts`
- `src/lib/stores/planner-store.svelte.ts`

Key behaviors:

- **`class-offering-groups.ts`**
  - `parentLectureSection` / `parentLectureCandidates` / `resolveParentLecture` recognize hyphenated, compact lab, trailing recit, compact CPT, and greedy multi-digit lecture candidates while requiring a letter in the parent candidate.
  - `groupClassesByOffering` merges duplicate rows by course/section/type, injects parent lecture rows into each child offering, filters out linked lecture-only groups, and sorts components (`LEC`, `LAB`, `CPT`, `RCT`, etc.).
- **`alternatives.ts`**
  - `buildOfferingIndex` creates `Map<exactCourseCode, Map<section, ClassOfferingGroup>>`.
  - `alternativeOfferingsFromIndex` looks up alternatives by exact normalized course code and section.
  - `alternativeOfferings` remains as a compatibility helper that builds the index and filters; exact course codes like `CHEM 32` and `CHEM 32.1` never cross.
- **`PlannerScreen.svelte`**
  - Prefetches alternatives in a component-level exact-course cache and builds `alternativeIndex` once per rows update.
  - Filters each `/api/classes` fetch result to the exact requested course code and dedupes by term/course/section/type before merging.
  - Tracks `liveVersion`, uses a monotonic `refreshSeq` to ignore stale out-of-order fetches, and calls `plannerStore.refreshActivePlan(rows, fetchedCourses)`.
- **`PlannerGrid.svelte`**
  - Precomputes and memoizes ghost targets using collision-resistant composite keys and exact course/section identities.
  - Keeps ghost targets pre-mounted and toggles visibility classes; does not mount/teardown ghost DOM on drag.
  - Skips LEC rows in offerings that have a distinguishing lab/CPT/recit component (`hasDistinguishing`), so lecture `ABE 52 B` or `CMSC 173 EF` never renders as a stray ghost target over the fixed lecture.
  - Uses precomputed DOMRects at drag start, rAF/GPU transforms, passive listeners, optimistic drop commit, pointer-capture/lost-capture/blur/visibility cleanup.
- **`PlannerStore`**
  - `replaceCourse` swaps all planned rows of a course (HK 12 multiple activities respected by title) and supports deferred persistence.
  - `refreshActivePlan` matches fresh planned sections and uses `canonicalizeRoomTbaSection` to map old raw names (`B2C`) to aliased rows (`B-2C`) instead of marking them stale.
  - `reloadFromStorage` listens for `gradesim:planner-plan` and storage events; sets `data-room-tba-plan-sync="1"` when available so GradeSim can hydrate repairs in place.
- **`AmisPlanner.svelte` / `Entry.svelte`**
  - Deliver live AMIS rows and increment `liveVersion` instead of remounting `PlannerScreen`; embedded planner advertises `liveInPlace: true` in `ROOM_TBA_PLANNER_READY`.
- **`classes-api.ts`**
  - Cache-buster version string `amis-section-aliases-0066` makes the first request after alias migration bypass older CDN-cached pre-migration rows.

### Room TBA SQL Migration 0066

**File:** `drizzle/0066_merge_amis_section_aliases.sql`

Purpose: backfill existing terms so Room TBA's AMIS database rows use the same aliases as live overlays and future imports.

SQL logic mirrors `roomTbaSectionAliases()`:

1. Iterate distinct terms, then distinct uppercase course codes in `classes`.
2. Collect all uppercase `LEC` lecture section names for that term/course.
3. For each component row (`LAB`, `CPT`, `RCT`, `REC`, `RECIT`, `IND`):
   - Compute `actual_parent` in the same precedence order:
     - hyphenated / compact CPT / recit suffix pattern candidate chain
     - longest lecture prefix with digits-only remainder
     - longest lecture prefix with letters-only remainder
     - unique reversed placeholder lecture
   - Compute the parent Room TBA's deployed parser already recognizes (`selected_parent`); skip if it equals `actual_parent` (idempotency; skips existing aliases and already-valid names).
   - Build alias suffix:
     - `^\d+[A-Z]+$` -> keep dashed suffix
     - `^\d+$` -> append type letter (`L`/`C`/`R`/first type letter)
     - `^[A-Z]+$` -> synthesize `1<typeLetter>`
     - non-prefix explicit parent -> parent digits (or `1`) + type letter
   - Validate alias shape, length <= 16, no collision with an existing alias row.
   - Update `classes.section = alias_name` for the matched row.
   - Update matching `final_exams` rows for same term/course/original section so plan final-exam matching sees the same section alias.
4. If any rows changed, bump `"update".sync_key = gen_random_uuid()` for `classes` and `final_exams`.
5. Emit notice with merged row count.

Properties:

- **Idempotent:** rerunning changes 0 rows and does not bump sync keys again.
- **Safe on collisions:** existing alias rows prevent overwriting.
- **Validated locally:** PGlite replay over all 13,224 term-1262 rows produced exactly 44 intended aliases and was idempotent on rerun.

### GradeSim Extension Adapter

**Files:** `extension/src/amis-data.js` (and supporting planner logic `extension/src/planner-schedule.js`)

Key exports/behaviors:

- `roomTbaSectionAliases(rows, fallbackTerm)` mirrors Room TBA's alias algorithm for compact CPT, multi-digit recits, TBA labs, activity-letter labs, reversed placeholders, and explicit AMIS parent links.
- `roomTbaLiveRow(row, fallbackTerm, aliasMap)` converts compact cache rows into raw AMIS-like rows Room TBA's normalizer accepts:
  - `course_code`, `courseCode`, `course`, `course_title`
  - `section` (alias applied), `type`, `term_id`
  - `facility_id`
  - `class_dates`
  - `parent` with inherited course fields and parent dates
  - optional `activity`, `acad_group`, `acad_org`, schedule fallback
  - no faculty PII
- `roomTbaLiveRows(rows, fallbackTerm)` builds aliases once over the whole cache and maps all rows.
- `sectionParentCandidates(value)` and `sectionUnit(value)`:
  - greedy compact child matching (`ABE 52 B2C -> B`, `FPPS 183 CD11C -> CD1`)
  - multi-digit chain stripping (`DEVC 30 UV11R -> UV1` then `UV`)
  - numeric-only guard requiring a letter parent candidate, so `10L`..`16L` stay standalone
- `scheduleConflicts` / `sameUnitPair` treat a lecture and its own child as one unit (including explicit parent metadata), so they are not flagged as self-conflicts.

**Files:** `extension/src/background.js`, `extension/src/amis-planner.js`, `extension/src/content.js`

- Course-code validators accept dotted codes (`ENSC 10.1`, `BA 114.2`).
- Live cache adapter used by both embedded AMIS dialog (`ROOM_TBA_LIVE_CLASSES`) and standalone Room TBA planner.
- No faculty PII is sent in the live-row payload.

### GradeSim Extension Room TBA Content Script

**File:** `extension/src/room-tba.js`

Alias-aware helpers:

- `squashed()` compares section names after removing punctuation/dashes; `B-1C` and `B1C` compare equal.
- `roomTbaAliasMap()` / `roomTbaSectionTarget()` / `roomTbaOriginalSectionName()` wrap `GradeSimAmis.roomTbaSectionAliases()` and expose inverse lookup.
- `canonicalSectionKey()` / `normalizedSectionKey()` compare plan/cache/DOM section identities even across alias spelling.
- `instructorNamesFor()` falls back to a squashed instructor index so names cached under raw `B1C` display for dashed `B-1C`.
- `writePlannerSections()` applies Room TBA section aliases while writing plans.
- `migrateActivePlanAliases()`:
  - Rewrites raw old plan child names (`B1C`, `B2C`, `UV11R`, `TBA1`, etc.) to Room TBA aliases.
  - Refreshes schedule/room/title from cached AMIS rows.
  - Clears transient `stale` flags without triggering a reload loop.
  - Dedupes by normalized section key.
- `ensureActivePlanUnits()`:
  - Compares plan sections against AMIS grouping using explicit parent links first, then section-unit candidates.
  - Adds a missing lecture to a child offering if AMIS has one.
  - Restores a missing child using the previously chosen child in undo history before falling back to the first AMIS alternative.
  - Removes extra child alternatives so the plan keeps exactly one component.
  - Supports `data-room-tba-plan-sync="1"` in-place hydration via `gradesim:planner-plan` CustomEvent; older builds use bounded reload fallback.
- `previousPlanSections()` scans every undo snapshot (`history.undo` in reverse order) so moving a block restores the previous chosen child (`EF-5L` for CMSC 173) instead of defaulting to `EF-1L`.
- Undo/Redo behavior: `stepHistory()` applies the restored snapshot to the live planner synchronously through `gradesim:planner-plan` (updated Room TBA store listener or the deployed-build page-world `plannerStore` bridge) before awaiting async history writes; no reload/loading grid, ~4-8 ms repaint, and subsequent drags continue from the restored store.
- `coursesForAmis()` maps Room TBA aliases back to original AMIS section names before Apply:
  - `B-2C -> B2C`
  - `TBA-1L -> TBA1`
  - `EF1-1L -> EF1L`
  - `TBA1-1L -> TBA`
  - `TB-1L -> TBA`
  - and other inverse alias pairs
- `planStructureSignature()` ignores metadata-only Room TBA refreshes (title/room/schedule/stale toggles without identity changes), preventing phantom undo steps or `Schedule updated` toasts.
- Transient stale flags on already-aliased children trigger `requestLiveClassesRefresh` (`ROOM_TBA_REFRESH_LIVE_CLASSES`) instead of a full reload; a reload guard suppresses duplicate automatic reconcile/migration reloads.
- Compatibility for currently deployed Room TBA (before the Room TBA frontend deploy) runs a document-start page-world hook (`room-tba-page.js`, `world: "MAIN"`) that dedupes the planner's combined per-course fetch rows by term/course/section/type before Svelte groups offerings. Room TBA's own native Svelte drag then updates its real planner store on drop, keeping overlap lanes, the conflict list, sidebar cards and localStorage in sync with no iframe reload or DOM-only swap. Overlapping ghost targets with different lengths are re-laned side by side, focus loss/pagehide/hidden visibility dispatches a synthetic `pointercancel` to clear Room TBA's drag state, and parent overlay guard messages suppress `Loading classes, please wait...` during drag and post-drop cooldown.

### GradeSim Schedule Engine

**Files:** `extension/src/planner-schedule.js`, `extension/src/amis-data.js`

Key behaviors:

- `sectionChoices()` / `withEmbeddedParents()` group lecture with child alternatives.
- Uses AMIS explicit `parent.section` first when present, then section-name pattern fallbacks:
  - compact CPTs (`ABE 52 B1C/B2C -> B`)
  - multi-digit recits (`DEVC 30 UV11R -> UV1`)
  - digits-only labs (`FBS 240 TBA1 -> TBA`)
  - activity-letter labs (`CHEM 192 EF1L -> EF1`, `VMED 311 TBAL -> TBA`)
  - reversed placeholders (`BMS 302 TBA -> TBA1L`, `VEPI 226 TBA -> TB`)
- A child choice always includes the parent lecture plus exactly one child; never all labs at once.
- Recit units resolve to their lecture unit for conflicts and grouping.
- Drops duplicate numeric lecture echoes (`W1`/`X1`) when the base lecture (`W`/`X`) exists.
- Applies aliases to output rows sent to Room TBA and restores original AMIS names for Apply.

---

## Plan, Drag, Undo/Redo, and Apply Semantics

### Canonical Plan Storage

Room TBA's stored plan uses canonical Room TBA identities:

- `B-1C`, `B-2C` (not raw `B1C`/`B2C` for Room TBA grouping)
- `TBA-1L`, `TB-1L`, `TBA1L-1L`, etc.
- `CMSC 173 EF-5L` unchanged
- Original AMIS names remain available through `originals`.

### Loading Existing/Shared Plans

- `resolveSharedPlan()` in Room TBA canonicalizes incoming `?plan=` refs using `canonicalizeRoomTbaSection`, so old links with `ABE 52 B2C` resolve to migrated `B-2C` rows instead of going stale.
- `PlannerStore.refreshActivePlan()` similarly canonicalizes old plan section names when matching fetched rows.
- GradeSim's `migrateActivePlanAliases()` rewrites raw names in local plans and refreshes cached metadata.

### Reconciliation After Drop/Refresh

- `ensureActivePlanUnits()` only touches affected units:
  - missing lecture -> add from AMIS parent
  - missing child -> restore previous child from undo snapshots, else first AMIS child
  - multiple child alternatives -> keep one, remove extras
  - does not rebuild the whole plan
- Identity changes (alias rename/duplicate removal) hydrate the grid via in-place event when available, or one guarded reload on legacy builds.
- Metadata-only rewrites do not create undo history entries or toasts.

### Undo / Redo

- Extension `history.undo` / `history.redo` snapshots store complete plan JSON.
- `previousPlanSections()` scans all undo snapshots so moving/restoring a lecture keeps the user's chosen lab (e.g. `CMSC 173 EF-5L` instead of `EF-1L`).
- Step history writes the restored snapshot, persists history, updates buttons, and repaints the planner (in-place or reload).
- Grouped generated schedules are one undo step via history suspension.
- Native Svelte lab drags update the real planner store (no pseudo-drag), record one silent undo snapshot, and support `Ctrl+Z` / `Ctrl+Y`.

### Apply to AMIS

Before building the AMIS apply payload, `coursesForAmis()` translates aliases back to real AMIS section names:

| Plan alias | AMIS section sent |
| --- | --- |
| B-1C | B1C |
| B-2C | B2C |
| EF1-1L | EF1L |
| TBA-1L | TBA1 |
| TBA1-1L | TBA |
| TB-1L | TBA |
| TBA1L-1L | TBA |

Course codes containing dots (`ENSC 10.1`, `BA 114.2`) are accepted by the extension background validator.

---

## Guardrails and Related Fixes

The alias work is intentionally constrained by these fixes and invariants:

- **No invented AMIS parent course/component links.** Aliases only map section names within the same term and course, using AMIS `parent` metadata when available or existing lecture section rows in the same course. No cross-course AMIS relationship is created.
- **AMIS remains authoritative.** Live rows from the student's AMIS session determine section existence, title, type, and schedule; Room TBA DB rows supply room metadata where matching.
- **No faculty PII in live overlay.** `roomTbaLiveRows()` strips faculty details; instructor names stay local in extension storage/shadow display slots.
- **Exact course filtering preserved.** `CHEM 32` and `CHEM 32.1` remain distinct; prefix search behavior stays for search, while planner prefetch filters exact requested codes.
- **`each_key_duplicate` protection.** Duplicate rows are deduped at fetch/cache/grouping (and in the deployed-Room-TBA page hook before Svelte groups `Promise.all` planner results), and ghost keys are collision-resistant.
- **Numeric-only lab guard.** `10L`/`13L`/`16L` etc. are never parsed as children of lecture `1`.
- **Lost-pointer-capture recovery + focus cleanup.** Dragging clears ghosts on capture loss, `blur`, hidden `visibilitychange`, `pagehide`, and `Escape`; the extension dispatches a synthetic `pointercancel` to deployed Room TBA's pressed block on focus loss, `pagehide`, or hidden visibility so stuck dashed boxes and touch timers clear without changing the plan.
- **No automatic `.ics` downloads.** Calendar export remains user-initiated only.
- **In-place live updates.** Room TBA `liveVersion` updates rows without remounting `PlannerScreen`; legacy builds fall back to the bounded settle path.
- **Load feedback guard.** Local lab drags/swaps suppress the AMIS dialog's `Loading classes, please wait...` overlay during active drag and post-drop cooldown.
- **Migration cache safety.** `classes-api.ts` query version `amis-section-aliases-0066` bypasses stale CDN copies after migration.

---

## Verification and Test Coverage

### Room TBA Pure Tests

Command area: `src/lib/` and related pure test suites.

Covered scenarios include:

- `src/lib/amis/section-aliases.test.ts`
  - every explicit alias mapping (ABE 52, FPPS 183, DEVC 30, CHEM 192, FBS 240, VEPI 226, VMED 311, VPHY 243, BMS 302)
  - forward and inverse `originals` map
  - idempotency (`applyRoomTbaSectionAliases` twice)
  - lectures and valid names untouched (`CMSC 173 EF`, `CMSC 173 EF-5L`)
  - orphan child left unchanged
  - collision protection (`B1C`, `B-1C` existing)
  - canonicalization of raw plan refs (`ABE 52 B2C -> B-2C`, `VMED 311 TBAL -> TBA-1L`)
- `src/lib/amis/live-classes.test.ts`
  - live AMIS wins; DB rooms preserved
  - parent lecture surfaced
  - other terms/prefixes fall through
  - ABE 52 live aliases match DB alias rows and rooms, parent grouped
- `src/lib/planner/alternatives.test.ts`
  - exact course index preserves `CHEM 18` vs `CHEM 18.1` vs `CHEM 180`
  - exact section Map lookup active/current exclusion
  - duplicate `.1` rows deduped
- `src/lib/class-offering-groups.test.ts`
  - parent linking for hyphenated, compact labs, compact CPTs, multi-digit recits, numeric-only guard
  - duplicate row merging for prefix queries
  - linked lecture groups filtered
- `src/components/svelte/planner/PlannerScreen.component.test.ts` (Vitest)
  - `.1` lab drag/drop with prefix-overlapping mocked `/api/classes` rows
  - no `elementFromPoint` or class fetch on pointermove
  - touch drag immediate/no long-press wait
  - lost capture/blur cleanup
- `src/lib/stores/planner.store.test.ts` (Vitest)
  - `refreshActivePlan` upgrades old raw AMIS sections to aliases (`ABE 52 B2C -> B-2C`)
  - course swaps, unit removal, HK 12 multi-activity behavior
  - deferred persistence for optimistic drops
- Import/normalization tests (`import-classes.test.ts`, etc.)
  - aliases applied during import
  - embedded parents and fields normalized

### GradeSim Extension Runtime Tests

Command: `node extension/amis-planner.test.js` (also `node extension/planner-schedule.test.js`, all `extension/*.test.js`).

Covered scenarios include:

- **Alias fixture assertions** (`roomTbaLiveRows` / `roomTbaSectionAliases`):
  - `ABE 52 B1C -> B-1C`, `B2C -> B-2C`
  - `FPPS 183 CD11C -> CD1-1C`
  - `DEVC 30 UV11R -> UV1-1R`
  - `ABSE 162 V1C -> V-1C`
  - `ABE 53 AB1L` unchanged
  - `CMSC 173 EF-5L` unchanged
  - `CHEM 18.1 1L` unchanged
  - `FBS 240 TBA1 -> TBA-1L`
  - `VPHY 243 TBA -> TBA1-1L`
  - `CHEM 192 EF1L -> EF1-1L`, `EF2L -> EF2-1L`
  - `BMS 302 TBA -> TBA1L-1L`
  - `VEPI 226 TBA -> TB-1L`
  - `VMED 311 TBAL -> TBA-1L`
  - inverse map originals checks
  - `sectionUnit('B-1C')`, `sectionUnit('B1C')`, `sectionUnit('UV1-1R')`, `sectionUnit('ST11L')`, `sectionUnit('1AB2L')`; numeric-only `1L`/`9L`/`10L`/`13L`/`16L` unchanged
- **Grouping simulation**: ABE 52 produces two offerings (`B-1C` and `B-2C`) each with `B:LEC` + CPT row; no standalone lecture-only ghost group for alias families; FPPS 183, DEVC 30, ABSE 162, ABE 53, CMSC 173, FBS 240, VPHY 243, CHEM 192, BMS 302, VEPI 226, VMED 311 all grouped.
- **Plan unit reconcile**:
  - CPT without lecture gets AMIS lecture added (`B2C` -> `B:LEC` + `B-2C:CPT`)
  - lecture without CPT gets child added (`B` -> `B` + `B-1C:CPT`)
  - extra child alternatives removed
  - stale undashed child migrates to `B-1C` and recovers AMIS schedule
  - stale alias cleanup clears stale flag without reloading; requests live rows instead
  - repeated load converges without reload loop
  - `data-room-tba-plan-sync="1"` hydrates migrated plan in place without reload
  - auto-reload guard suppresses repeated same-plan migration reload
- **Previous child restore**: CMSC 173 lecture-only plan restores `EF-5L` from undo snapshot, not default `EF-1L`.
- **Apply mapping**:
  - `B-2C -> B2C`
  - `TBA-1L -> TBA1` (FBS 240)
  - `EF1-1L -> EF1L` (CHEM 192)
- **Content script behavior**:
  - deployed-Room-TBA page hook dedupes combined fetch rows so native Svelte drag works for `.1` labs (no `each_key_duplicate`, no DOM-only swap); overlapping active ghosts are re-laned side by side, focus loss clears drag state via synthetic `pointercancel`, native drop updates lanes/conflicts/sidebar/plan with no reload, and parent loader overlay is suppressed with `ROOM_TBA_LOCAL_SWAP_ACTIVITY`.
- **Loader guard**
  - parent suppresses `Loading classes, please wait` during active drag/cooldown and only shows after cooldown if frame is genuinely not ready.
- **Schedule engine**
  - CPT grouping with and without `parent` metadata
  - multi-digit recit parent mapping (`UV11R -> UV1`)
  - digits-only TBA labs (`TBA1` under `TBA`)
  - activity-letter labs (`EF1L -> EF1`)
  - reversed labs (`BMS 302 TBA -> TBA1L`)
  - numeric duplicate lecture alias dropped (`ENG 10 X1 -> X`)
- **All extension suites/build/lint**
  - `node extension/amis-planner.test.js` passes
  - all `extension/*.test.js` pass
  - Chrome, Firefox, Opera builds via `extension/build.sh all`
  - `web-ext@8 lint -s extension/dist/firefox`: 0 errors, 0 notices, 0 warnings
- **Migration 0066 verification**
  - PGlite replay over all 13,224 term-1262 class rows produced exactly 44 intended aliases
  - rerun was idempotent (0 additional changes)

### Production/Live Manual Checks Performed

- Live Room TBA planner reproductions confirmed pre-fix `.1` drag `each_key_duplicate` failure and validated post-fix behavior. Room TBA live production deployment of the frontend/migration 0066 is still pending credentials.
- Live GradeSim extension checks against current deployed Room TBA:
  - native lab drag updates plan, grid lanes, conflict list and sidebar synchronously on pointerup with no reload and no loader overlay text; overlapping ghost lanes are individually hit-testable and Undo/Redo work
  - Undo/Redo restored the prior/next section
  - zero console errors

---

## Before/After Behavior Table

| Case | Before Fix | After Fix |
| --- | --- | --- |
| ABE 52 `B1C` / `B2C` | Treated as standalone offerings; lecture `B` separate; stray lecture ghost; drag could split unit | Grouped as `B` + `B-1C` / `B` + `B-2C`; only CPT ghost targets; Apply sends `B1C`/`B2C` |
| CMSC 173 `EF` + labs | Stale DB `F`/`F-1L` fallback because live payload rejected; invalid alternatives; restored lab defaulted to `EF-1L` | Live AMIS `EF`/`EF-1L..EF-5L`; valid grouped offerings; previous lab `EF-5L` preserved; Apply sends real names |
| FPPS 183 `CD11C` | Standalone / ambiguous parent `CD` vs `CD1` | Greedy candidate resolves `CD1`; alias `CD1-1C`; lecture `CD1` paired |
| DEVC 30 `UV11R` | Misread against `UV` or left standalone | Multi-digit candidate chain resolves `UV1`; alias `UV1-1R`; lecture `UV1` paired |
| FBS 240 `TBA1` | Digits-only lab not recognized by compact-lab rule | Alias `TBA-1L`; lecture `TBA` paired |
| CHEM 192 `EF1L` / `EF2L` | Activity-letter lab not recognized | Aliases `EF1-1L` / `EF2-1L`; lectures `EF1`/`EF2` paired |
| VPHY 243 `TBA` under `TBA1` | Reversed placeholder lab standalone | Synthetic alias `TBA1-1L`; lecture `TBA1` paired |
| BMS 302 `TBA` under `TBA1L` | Reversed placeholder lab standalone | Synthetic alias `TBA1L-1L`; lecture `TBA1L` paired |
| VEPI 226 `TBA` under `TB` | Non-prefix lab standalone | Synthetic alias `TB-1L`; lecture `TB` paired |
| VMED 311 `TBAL` under `TBA` | Activity-letter lab standalone | Synthetic alias `TBA-1L`; lecture `TBA` paired |
| Old saved plan `ABE 52 B2C` | Marked stale; reload/reconcile loop possible | Canonicalized to `B-2C`; matches migrated row; no stale/reload loop |
| Old shared link `VMED 311 TBAL` | Stale import | Canonicalized to `TBA-1L`; resolves current row |
| `CHEM 18` + `CHEM 18.1` plan | Duplicate `.1` rows from prefix fetch caused `each_key_duplicate` | Exact-course filtering + dedupe (including deployed-page hook) + collision-resistant ghost keys |
| `CHEM 18.1` `10L`..`16L` | Could be mistaken as children of lecture `1` | Standalone numeric-only labs preserved |
| Lecture/lab conflict | Could be flagged as two overlapping subjects | Same offering unit; not a self-conflict |
| Live AMIS + DB | DB and live overlay disagreed on section names; flash/remount | Aliases applied to both; live overlay matches DB; reactive `liveVersion` updates in place |
| Apply to AMIS | Risk of sending alias name or losing component | `coursesForAmis()` sends original AMIS section names |

---

## File Reference Map

### Room TBA worktree (`room-tba-amis-aliases`)

| Path | Role |
| --- | --- |
| `src/lib/amis/section-aliases.ts` | Core alias algorithm, inverse map, canonicalization |
| `src/lib/amis/section-aliases.test.ts` | Alias/unit tests |
| `src/lib/amis/import-classes.ts` | Applies aliases during AMIS import |
| `src/lib/amis/import-classes.test.ts` | Import alias tests |
| `src/lib/amis/live-classes.ts` | Applies aliases to live payload; overlay by exact alias key |
| `src/lib/amis/live-classes.test.ts` | ABE 52 live-overlay/room/group tests |
| `src/lib/amis/normalize-class.ts` | Embedded parent extraction, normalization |
| `src/lib/amis/types.ts` | Normalized AMIS types |
| `src/lib/class-offering-groups.ts` | Parent linking, duplicate row merge, offering grouping |
| `src/lib/class-offering-groups.test.ts` | Grouping/guard tests |
| `src/lib/planner/alternatives.ts` | Exact course/section `OfferingIndex`, alternatives lookup |
| `src/lib/planner/alternatives.test.ts` | Exact-index/no-prefix-leak tests |
| `src/lib/planner/import-shared.ts` | Canonicalizes `?plan=` refs before resolution |
| `src/lib/planner/import-shared.test.ts` | Shared-plan canonicalization tests |
| `src/lib/search-suggestions.ts` | Dotted course-code normalization |
| `src/lib/classes-api.ts` | Query cache version `amis-section-aliases-0066` |
| `src/lib/stores/planner-store.svelte.ts` | Plan writes, refresh canonicalization, in-place storage reload, deferred persist |
| `src/lib/stores/planner.store.test.ts` | Store alias/refresh tests |
| `src/components/svelte/planner/PlannerScreen.svelte` | Exact fetch filtering/dedupe, prefetch, `liveVersion`, `alternativeIndex` |
| `src/components/svelte/planner/PlannerGrid.svelte` | Memoized ghost keys/columns, lecture ghost exclusion, drag/performance/cleanup |
| `src/components/svelte/planner/PlannerScreen.component.test.ts` | Component regression tests |
| `src/components/svelte/planner/AmisPlanner.svelte` | Embedded live messages, `liveInPlace: true`, `liveVersion` |
| `src/components/svelte/Entry.svelte` | Standalone Room TBA live messages, `liveVersion` |
| `drizzle/0066_merge_amis_section_aliases.sql` | Backfill classes/final_exams aliases and bump sync keys |
| `docs/amis-com-refresh-runbook.md` | Refresh/deploy operational notes |

### GradeSim extension

| Path | Role |
| --- | --- |
| `extension/src/amis-data.js` | Alias map, raw live-row adapter, section candidates/units, schedule conflicts |
| `extension/src/room-tba.js` | Alias-aware plan migration/reconcile, Apply mapping, live planner UI, ghost-lane enhancement, focus-loss cancel and loader guard |
| `extension/src/planner-schedule.js` | Lecture+component grouping for generated schedules |
| `extension/src/amis-planner.js` | Embedded AMIS dialog live payload, loader guard, status/tab flow |
| `extension/src/background.js` | Class refresh, cache, dotted-course validation, apply auth |
| `extension/src/content.js` | AMIS token/session/grades integration |
| `extension/amis-planner.test.js` | Runtime/static extension regression coverage |
| `extension/planner-schedule.test.js` | Schedule engine grouping/conflict tests |
| `extension/README.md` | Extension documentation |
| `extension/docs/planner-schedule.md` | Detailed planner/alias behavior documentation |
| `CHANGELOG.md` | Release notes (2.41.0) |

---

## Manual Verification Checklist

Use this checklist when verifying a concerning class such as ABE 52 or CMSC 173.

1. **Inspect API rows for the course**
   - Query `/api/classes?term_id=<term>&course_code=ABE%2052&limit=100` (or `CMSC%20173`).
   - Confirm whether the database rows already use aliases (`B-1C`, `B-2C`) or still raw names (`B1C`, `B2C`); migration `0066` should normalize existing terms.

2. **Verify live AMIS rows in the extension**
   - In an AMIS session with GradeSim, open the planner so AMIS classes are cached, or use `GradeSimAmis.roomTbaLiveRows(cache.classes, term)` in the extension context.
   - Confirm live rows have raw top-level fields (`course_code`, `course_title`, `section`, `type`, `term_id`, `class_dates`, `parent`) and no faculty fields.
   - Confirm aliases such as `ABE 52 B-1C`/`B-2C`, `DEVC 30 UV1-1R`, `CHEM 192 EF1-1L`, `FBS 240 TBA-1L`, `BMS 302 TBA1L-1L` appear as expected, while `CMSC 173 EF`/`EF-5L` and `CHEM 18.1 1L` stay unchanged.

3. **Verify grouping and ghosts**
   - Plan ABE 52 `B` + `B2C`: only one lecture block `B` should be fixed; dashed ghosts should be CPT alternatives (`B-1C`, `B-2C`), never a stray lecture `B` ghost.
   - Plan CMSC 173 `EF` + `EF-5L`: live sections should be `EF` and `EF-5L` (not `F`/`F-1L`), and the lecture `EF` should not appear as a drag ghost.
   - Drag CMSC 173 lecture/lab, drop, then undo/redo: the chosen lab (`EF-5L`) should be preserved rather than resetting to `EF-1L`.

4. **Verify plan canonicalization**
   - Load an old plan or share link containing raw `ABE 52 B2C` or `VMED 311 TBAL`.
   - It should resolve to `B-2C` / `TBA-1L` without being marked stale or triggering repeated reloads.

5. **Verify in-place hydration and no reload loop**
   - With a Room TBA build advertising `data-room-tba-plan-sync="1"`, migrating an old raw alias should update via `gradesim:planner-plan` without reloading the iframe.
   - With a transient `stale` flag on an already-aliased child, cleanup should clear it and request live rows (`ROOM_TBA_REFRESH_LIVE_CLASSES`) without reloading.
   - Repeated page loads should converge with no automatic reload loop.

6. **Verify Apply mapping**
   - With `ABE 52 B-2C`, `FBS 240 TBA-1L`, and `CHEM 192 EF1-1L` in the plan, inspect the Apply confirmation payload / `coursesForAmis()` output.
   - It must contain original AMIS sections `B2C`, `TBA1`, `EF1L`, with the lecture sections included as expected.
   - Dotted course codes such as `ENSC 10.1` must be accepted.

7. **Verify guardrails**
   - Plan `CHEM 18` + `CHEM 18.1`: dragging `.1` labs shows valid alternatives without `each_key_duplicate`; `10L`/`13L`/`16L` stay standalone.
   - Drag interruption via focus loss/blur/Escape clears ghosts cleanly.
   - No automatic `.ics` download occurs without explicit user action.

8. **Verify migration 0066**
   - Run `bun run scripts/apply-migrations.ts` in the target environment only when deployment credentials are available.
   - Re-running should report zero additional rows changed and should not bump sync keys again.
   - Spot-check `classes` and `final_exams` for ABE 52 / DEVC 30 / CHEM 192 / FBS 240 aliases.

---

## Known Limitations and Pending Deployment

- **Local worktrees are uncommitted.** Room TBA changes live in the `fix/amis-section-aliases` worktree; GradeSim changes are in the working tree. Nothing in this document claims a production deploy occurred.
- **Room TBA production still needs frontend deploy and migration 0066.** Until then, the currently deployed Room TBA frontend may still serve its old parser/bundle; GradeSim's extension includes the live adapter, alias-aware plan reconciliation, page-world dedupe + in-place planner-store bridge (instant Undo/Redo), ghost-lane/focus-loss handling, and loader guard to keep the extension experience working before that deploy.
- **CDN cache:** Once Room TBA is deployed, the `v=amis-section-aliases-0066` query version in `classes-api.ts` forces a fresh `/api/classes` fetch instead of reusing stale pre-migration rows.
- **No invented cross-course links:** Aliases only normalize section names within the same term/course; AMIS remains the source of truth for parent/child existence.
- **No automatic downloads or simulated cursor movement:** `.ics` export remains explicit user action; all automation guards remain intact.
