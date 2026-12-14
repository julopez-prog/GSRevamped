# Elbi GradeSim extension

Source for the Elbi GradeSim browser extension. Start with the [main README](../README.md) for what it does and where to install it.

![Elbi GradeSim](icons/icon128.png)

## How grades get in

`src/content.js` runs on `amis.uplb.edu.ph`. When the page loads it reads the AMIS login token from the page's `localStorage` and calls `https://api-amis.uplb.edu.ph/api/students/grades?summarize=true` once. It saves the result to `chrome.storage.local`:

| Key | Meaning |
| --- | --- |
| `gradesData` | `{ student_grades: { <termId>: { term, values: [...] } } }` with only id, grade, unit_taken, section, status, course code and title, and grade term |
| `fetchedAt` | Time of the last good fetch, in ms |
| `lastError` | `'not-logged-in'`, `'amis-error'` or `null` |
| `enlisted` | `{ <termId>: [[course code, section, type]] }` for the sem in session and the one being enlisted, from `/api/students/enlistments`. Bookmarked classes are left out |
| `amisInstructors` | `{ term, fetchedAt, names, classes }`: the compact AMIS class list and instructor names used by the planner and Room TBA handoff |
| `amisClassRefresh` | `{ state: 'refreshing' \| 'done' \| 'error', term, at, count?, pages?, ms?, error? }`, the small progress record the planner uses to update its refresh status without blocking |
| `amisClassMeta` | `{ term, fetchedAt, count, pages }`, the small pointer used to reuse the class cache on AMIS load without reading the full list |
| `gradesimTabPrograms` | `{ <tabId>: { program, at } }`, the programme chosen in each AMIS planner tab; promoted to `selectedProgram` when that AMIS tab closes |

It skips the automatic fetch when `fetchedAt` is under an hour old. The popup's Refresh button sends `{ type: 'FETCH_GRADES', force: true }` to the open AMIS tab, which fetches right away and replies with `{ ok, lastError, fetchedAt }`.

Other keys: `selectedProgram`, `selectedTracks`, `selectedSpecializations` (program code to specialization key), `excludedCourses`, `substitutions`, `customCourseStatus`, `removals` (`<termId>:<code>` to `pass` or `fail` for a 4.00), `plannerPins`, `plannerPetitions`, `plannerOptions`, `theme`, `termsAccepted`, `newGrades` (grades AMIS added or changed since the popup last opened, shown as the toolbar badge). Export JSON writes all of them plus `schemaVersion`. Import restores all of them except `termsAccepted`, `lastError` and `newGrades`. `{ type: 'CLEAR_DATA' }` to the background script clears everything.

## Permissions

| Permission | Why |
| --- | --- |
| `storage` | Keeps grades and settings on your device |
| `amis.uplb.edu.ph` | Runs the content script on AMIS and lets the popup find the AMIS tab for Refresh |
| `api-amis.uplb.edu.ph` | Lets the content scripts call the grades API and the background worker fetch the class list without CORS restrictions |
| `externally_connectable` / `bridge.js` | Lets gradesim.uplb.tools (including the AMIS frame) read grades and save planner choices back to local storage |

## Build and test

```sh
bash build.sh all
for t in *.test.js; do node "$t"; done
npx -y web-ext@8 lint -s dist/firefox
```

Load `dist/chrome` (Chrome, Edge, Brave, Opera) or `dist/firefox` as an unpacked extension.

## Curriculum data

Programs live in `src/curriculum.js` and the AMIS course catalog in `src/catalog.js`. `curriculum.js` is edited by hand now, because the generators in `../scratch/` predate tracks and specializations.

## Planners in AMIS

While you're logged into AMIS, press **Open planner** to open a two-tab dialog inside AMIS with GradeSim's **Course planner** (`https://gradesim.uplb.tools/amis-planner/`) and Room TBA's **Class schedule** (`https://room-tba.uplb.tools/amis-planner`). The extension remembers your last opened tab in `amisPlannerTab` (defaulting to the Course planner) and keeps both planners linked so courses move between them without leaving the dialog. Planning doesn't enlist or drop classes.

The class list is cached in `chrome.storage.local`. A full AMIS load reuses it; only **Refresh classes from AMIS**, a missing term cache, or a cache older than 15 minutes when you press **Create a Schedule** fetches a new list. The post-Create refresh runs silently in the background. The explicit refresh shows the red timetable wait grid with a stopwatch. Repositioning a block or refreshing classes reconciles the plan with AMIS's parent links, so a lecture and its CPT/lab stay together. Create a Schedule is one Undo step. `FE`/`FE 1..N` prioritize the degree prefix, then languages and other subjects with no prerequisites, then subjects whose prerequisites are already satisfied by earlier curriculum terms; `MAJ`/`MAJ 1..N` make the degree prefix the highest-probability pick (for example CMSC 165 for BSCS) while still drawing from related categories such as PSY, HIST and SOSC, and fall back to FE. GEs, 200+ master's subjects, theses, special topics/problems, practicum, internship and seminars are never chosen. The generated list shows course codes only. The programme chosen in the planner is remembered per AMIS tab and becomes the saved default only when that AMIS tab closes.

Grades never cross `postMessage` through AMIS: the embedded GradeSim planner reads `gradesData` directly from extension storage via `externally_connectable` (Chromium) or `bridge.js` (`all_frames: true` on Firefox) and syncs planner edits (`GRADESIM_SAVE_PLAN`) back to local storage. Only non-sensitive handoff data (`term`, course `codes`, `program`, and encoded Room TBA `plan`) crosses the AMIS bridge.

GradeSim reads instructor display names that AMIS makes available to your session. It respects hidden faculty rows. On Room TBA, press **Refresh professors from AMIS** with an AMIS tab open. Names are shown for an hour after a fetch; a failed refresh keeps the last good list, and a logout clears it. Names stay in extension storage and extension-rendered display slots. They aren't added to account-synced notes, share links, calendar exports or timetable images. The AMIS token is passed to the extension's background worker for the request and is never written to storage.

The Room TBA content script runs on `https://room-tba.uplb.tools/*`, including the AMIS planner frame. Both `/amis-planner` routes allow framing only by `https://amis.uplb.edu.ph`. An **Open in a new tab** link is available if your browser blocks embedding.
