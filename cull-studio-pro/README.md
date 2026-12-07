# Cull Studio Pro

A desktop photo-culling app for Windows (it also runs on macOS and Linux). Everything runs on
your own computer: there is no cloud service, no account and no subscription API.

![Cull Studio Pro](docs/screenshots/00-home.png)

Version 0.9.0. The previous browser version is kept in `legacy/cull-v1-browser.html`.

## Install (Windows)

**From the installer:** run `CullStudioPro-Setup.exe` (built by the GitHub Actions workflow *Cull Studio Pro - Windows installer*; download it from the run's Artifacts while signed in to GitHub). There is also `CullStudioPro-Portable.exe`, which runs without installing. It is not code-signed yet, so
Windows SmartScreen will say "Windows protected your PC": click **More info → Run anyway**.
The installer lets you pick the folder, then adds desktop and Start-menu shortcuts.
Uninstalling keeps your projects and settings.

**From source:**

1. Install Node.js 22 LTS or newer from nodejs.org.
2. In this folder:

```
npm install
npm start            # run the app
npm test             # unit tests
npm run dist:win     # build dist/CullStudioPro-Setup-<version>.exe
```

Data locations:

- Projects and settings: `%APPDATA%\Cull Studio Pro\`.
- Thumbnail cache: the folder chosen in Settings. The default is inside the same folder.

**Updates:** the installed version checks the `cull-studio-latest` GitHub release 8 seconds after start
and every 4 hours (turn it off in Settings → Updates). When a newer build is there, the title bar
shows **Update**: click it to download, then **Restart to update**. The portable exe updates itself
too: it downloads the new exe next to itself, checks its SHA-512, and swaps it in on restart. A release is published only when someone runs the
workflow by hand with *publish* ticked.

## Simple and Professional mode

A switch in the title bar. Same engine, two screens.

- **Simple:** three steps across the top (Choose photos → Cull automatically → Review & export),
  tabs for Selected / Maybe / Not selected / All, a Keep: Fewer / Balanced / More choice, and one
  Export button. No side panels, sorting, filters, stacks or profiles. Albums made in Simple mode
  are culled automatically. Existing installs stay in Pro.
- **First launch:** a new install opens on a welcome screen with three choices: Simple (recommended),
  Pro, and Video. The choice is saved, the screen is not shown again, and the Simple / Pro / Video
  switch in the title bar changes it later.
- **Professional:** the full screen, plus three per-album sliders in the right panel (0–100,
  50 = normal): **Duplicate sensitivity** (how alike shots must be to group), **Focus
  sensitivity** (how soon a photo counts as soft) and **Closed-eye sensitivity** (whether
  half-closed eyes count as closed).

## Video Mode

Albums of video clips, culled on this computer with the same three steps (Choose clips → Culled
fast → Review & export). Video albums show on Home with a "Video" tag; opening one switches to
Video Mode.

- **Formats.** MP4 and MOV (H.264, H.265, ProRes…), plus MXF, MTS, AVI, MKV, WebM. Clips the
  built-in player cannot play (for example ProRes) get a small preview copy in the cache the first
  time they are opened.
- **RED (.R3D) and Blackmagic RAW (.braw)** cannot be decoded without the camera makers' SDKs,
  which are not included. Instead the app looks for the clip's **proxy file** (same name, or with
  `_P` / `_proxy` added, anywhere in the album's folders, for example a `Proxy` folder) and checks
  that. R3D segments (`_001.R3D`, `_002.R3D` …) count as one clip. A RAW clip without a proxy is
  listed ("RAW without proxy") and can be selected by hand; it is exported like any other.
- **What is measured, every second** (ffmpeg reads 12 frames a second at 320 px wide):
  **shake** (frame-to-frame camera motion minus its smooth one-second path, so steady pans and
  tilts do not count), **sharpness** (Laplacian spread of the sharpest tiles, compared with the
  rest of the album), **brightness**. Every 2 seconds a 540 px frame is checked by the same face
  model as photos for **closed eyes**.
- **Decisions.** Each second is good / okay / bad. A clip is Selected when it has enough good
  seconds (Keep: Fewer 6 s, Balanced 4 s, More 2 s, or 60 % of a short clip), Maybe when good +
  okay seconds are enough, otherwise Not selected. Clips under 2 seconds are Not selected. The
  **best moment** is the best stretch of up to 10 seconds; drag it on the timeline to change it.
  Plain reasons are shown ("Shaky at the start", "Closed eyes at 0:38"). Fine-tune sliders for
  shake, focus and closed eyes re-score instantly.
- **Review.** Player with timecode (from the camera's start timecode when there is one), a timeline
  coloured green / yellow / red, closed-eye markers, Select (P), Not selected (X), Grab still (S),
  Set best moment (B), Space to play, J / L to jump 2 s, ← / → for the previous / next clip.
- **Export** copies the selected clips (RAW segments and sidecars such as `.RMD` and `.sidecar`
  included, optionally the proxies) into a folder you choose, saves the marked stills as full-size
  JPEGs (from the proxy for RAW clips), and writes a CSV with the best-moment in / out times and
  timecodes. Files are never overwritten (a ` (2)` copy is made). Originals are only read.
- **Not yet:** no direct export to Premiere / Resolve / Final Cut (the CSV is a plain list), no
  trimming of the clips themselves, no audio checks, no face recognition.

## Home screen

- Feature cards: AI Culling (new album), Lightroom Export, AI Profiles.
- Albums: grid or list, search, sort (last opened, date added, shoot date, name, size), and a ⋯
  menu (open, rename, show folder, delete album data). Each album shows whether it is Culled.
- Right column: a next-step assistant, Quick Actions (Cull, Review, Compare, Export), Progress of
  the current album (selected, maybe, rejected, duplicate stacks, culling time) and Recent Activity.
- Title bar: "X / Y Photos" with a progress ring for the current album. Purple or gold accent in
  Settings.

## What it does

1. **New project.** Pick one or more folders. Sub-folders are included, and RAW+JPEG pairs
   are grouped into one photo.
2. **Analysis.** Runs in the background in several worker threads, with pause, resume and
   cancel, and shows a time estimate. If the app closes, the project resumes where it stopped.
3. **Culling.** In **Auto** mode the app sets Picks and Rejects itself. In **Assisted** mode
   (the default) it only suggests, and you accept per photo, per group or for everything shown.
   In **Manual** mode it shows the analysis but never sets flags.
   - Preference: Strict, Balanced or Generous.
   - Optional target count. It is a preference only: photos scoring 75 or more are never
     rejected to reach it.
   - Seven profiles (Weddings, Portraits, Corporate, Sports, Family, Real estate, General),
     plus your own custom profiles with editable weights.
4. **Review.**
   - Grid or list view, virtualised and tested to 10,000 photos.
   - Loupe from fit up to 200 %, full screen and a filmstrip.
   - Compare up to 8 photos with synced zoom and pan, plus face and eye close-ups for each.
   - Focus-map overlay.
   - Sidebar categories: duplicates, faces, blur, closed eyes, exposure, ratings.
   - Search, sort and filters.
   - Undo and redo.
5. **Export.**
   - **Send to Lightroom Classic:** copies the selected photos (RAW+JPEG together, each RAW with an
     .xmp sidecar holding its rating and label) into a new folder named after the album and date
     (default `Pictures\Cull Studio Pro`), then starts Lightroom Classic with that folder so its
     Import window opens on it. Lightroom is found through the Windows App Paths registry key or the
     usual install folders, or you point to Lightroom.exe once. There is no plug-in and no catalog
     access: you click Import in Lightroom.
   - XMP sidecars: Pick → 5★/Green, Reject → red label. The mapping is configurable.
   - Copy the selected photos to a folder.
   - CSV report.

Every recommendation lists its reasons, for example "Eyes closed (2 of 3 faces)", "Softer than
the other 4 in this burst" or "Highlights clipped 7 %".

## Safety

- Original files are never changed, moved or deleted. "Delete project" removes only the
  project's own data and thumbnails.
- XMP export merges only `xmp:Rating` and `xmp:Label` into an existing sidecar. Develop
  settings (`crs:*`), keywords and everything else are kept. Each existing sidecar is backed
  up first, to `%APPDATA%\Cull Studio Pro\xmp-backups\`, and files are written atomically.
- Copy-export never overwrites. Name clashes get a numbered suffix, and a RAW and its JPEG keep
  matching names.

## What is machine learning and what is classic image processing

| Feature | How it works |
|---|---|
| Face detection, 478 landmarks, eyes closed, smile | **ML:** MediaPipe Face Landmarker (blendshapes `eyeBlink*`, `mouthSmile*`). A second tiled pass finds small faces in group shots. |
| Visual similarity / near-duplicates | **ML:** MobileNet-V3 image embeddings with cosine similarity, combined with capture time and a 64-bit difference hash. |
| Sharpness, focus map, motion blur | **Classic:** Laplacian spread per tile, measured on full-resolution face and eye crops when faces are found. Motion blur uses structure-tensor coherence. |
| Exposure | **Classic:** histogram clipping and percentiles, with exceptions for silhouettes and for high-key and low-key photos. |
| Score, keep/reject, confidence | **Rules:** weighted sum per profile, scored against the shoot's own median. Confidence is the margin from the decision line. It is **not** a calibrated probability. |

Bursts and duplicates:

- The app keeps the best photo of each group, or the best one or two in Generous mode.
- A photo is rejected only if a better near-identical photo is kept.
- In the Real estate profile, exposure brackets are kept as complete sets.

## Formats

| Format | How it is read |
|---|---|
| JPEG, PNG, TIFF (8/16-bit, uncompressed, LZW or Deflate) | Decoded in full |
| NEF (including Nikon Z6 III), CR2, CR3, ARW, RAF, DNG, RW2, ORF, PEF | Analysed from the **full-size embedded JPEG preview** inside the RAW, not from a RAW demosaic. The app labels these as "Embedded preview". |

Metadata (camera, lens, ISO, aperture, shutter speed, focal length, capture time with
sub-seconds, orientation) is read with exifr.

A RAW with no usable embedded preview is reported as an error; the app does not guess.

## Processing and hardware

- The two models run with WebAssembly on the CPU, or with WebGL on the GPU when Chromium
  reports a real hardware GPU. On an RTX 3060 this is GPU acceleration through WebGL, not
  CUDA.
- Classic image processing always runs on the CPU, across 1 to 16 worker threads. Settings →
  Processing controls the thread count and the GPU option.
- Workers are restarted every 300 photos to keep memory stable.

## Keyboard (all customisable in Settings → Shortcuts)

| Key | Action |
|---|---|
| P / X / U | Pick / Reject / Unflag. Pressing P on a picked photo (including an AI pick) un-picks it; same for X. Every photo also has ✓ and ✕ buttons under it, and the corner badge can be clicked to undo it |
| 1–5, 0 | Star rating, clear rating (or click the stars under any photo, or in the large view) |
| 6–9 | Red, Yellow, Green, Blue label |
| A | Accept the recommendation |
| ← → | Previous / next photo |
| Space or Enter, or double-click a photo | View large (loupe) |
| Z | Zoom (fit, 50 %, 100 %, 200 %) |
| C | Compare |
| G | Grid |
| N | Next group |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo |
| Ctrl+S | Save |
| F11 | Full screen (in the viewer) |

## Architecture

```
src/main/         Electron main process
  main.js         window, csp:// protocol (app files, previews, thumbnail cache), IPC, exports
  raw.js          embedded-preview extraction, orientation, EXIF
  xmp.js          sidecar merge (Rating/Label only), atomic write, backups
  exporter.js     copy / sidecar / CSV export
  store.js        settings and project JSON storage (atomic writes)
  license.js      edition stub (no payments, see below)
  preload.js      the only bridge between the page and Node
src/renderer/     the interface
  js/analyzer.worker.js   per-photo analysis (models + image processing) in Web Workers
  js/engine.mjs           grouping, scoring, decisions, reasons
  js/profiles.mjs         built-in profiles
  js/view.js, viewer.js, pages.js, app.js, actions.js, project.js, keys.js
models/           MediaPipe models (Apache-2.0, see THIRD_PARTY_NOTICES.md)
test/             unit tests, end-to-end and performance scripts, fixture generators
```

## Testing

```
npm test                                               # 18 unit tests: XMP merge, RAW preview, engine
python3 test/make-fixtures.py test/sample-images test/fixtures
npm run e2e                                            # drives the real app with Playwright
node test/video-tests.js                               # 22 video tests (needs ffmpeg; CSP_FFMPEG_DIR or PATH)
node test/e2e-video.js <clipsFolder> <out>             # Video Mode in the real app (makes test clips if empty)
python3 test/make-scale.py <out> 1000 3000             # N photos, W px wide, with burst EXIF
node test/e2e-perf.js <folder> <out> [killFraction]    # timing, memory, frame times; optional crash and resume
```

Results in the build environment were measured on a Linux container with no GPU, so the
models ran on the CPU. Speeds on a desktop with an RTX 3060 should be higher, but **this has
not been measured**.

| Test | Result |
|---|---|
| Unit tests | 18 / 18 pass |
| End-to-end shoot (31 photos: JPEG, PNG, 8- and 16-bit TIFF, NEF Z6 III-style, RAW+JPEG pairs, orientation 6 and 8, corrupt JPEG and NEF, duplicates, bursts, blurred, dark, bright) | All features exercised. Corrupt files are reported as errors. 31 XMP sidecars written. Originals byte-identical (SHA-256) after export. The project restores after restart. |
| 100 photos, 6048 px | 12 s analysis. Scroll median 16.4 ms per frame (60 fps). Peak 2.1 GB. |
| 1,000 photos, 3000 px | 92.8 s including a forced crash at 42 % and an automatic resume. Scroll median 16.7 ms. Re-scoring the whole project takes 12 ms. Peak 2.2 GB. |
| 10,000 photos, 3000 px | 612 s (about 10 minutes, 16.4 photos/s on 3 CPU threads with no GPU), 0 failures. Memory stayed between 1.7 and 2.3 GB for the whole run (workers are recycled). Grid scroll median 16.7 ms per frame, p95 17.1 ms. Interface during analysis: median 16.4 ms per frame, with occasional spikes up to 107 ms. Re-scoring 10,000 photos takes 75 ms; saving the project takes 66 ms (26 MB). |

## Known limitations

- **No real RAW test files.** No real Z6 III NEF, CR2, CR3, ARW, RAF, RW2, ORF or PEF files
  were available. The NEF path was tested with a synthetic file built to the Z6 III layout.
  Please try a folder of your own RAWs before relying on it.
- **Lightroom compatibility is not verified.** Lightroom was not available. The sidecars
  follow Adobe's XMP format, so in Lightroom Classic use *Metadata → Read Metadata from Files*
  on RAW files.
  - Lightroom reads sidecars only for RAW files. For JPEG, TIFF and PNG it reads metadata
    embedded in the file, which this app deliberately does not modify.
  - There is no Lightroom plug-in or catalog integration. "Send to Lightroom Classic" starts
    Lightroom with a folder; that Lightroom then opens its Import window for it was **not tested**
    here (tested with a stand-in program that records its arguments).
  - JPEG-only photos sent to Lightroom carry no rating: Lightroom reads ratings from sidecars only
    for RAW files.
- **Not tested on an RTX 3060 or under Windows.** Only the Windows installer build itself was
  produced here.
- **No closed-eye test photo.** The blink detection is MediaPipe's, but it was not checked
  against a real closed-eye photo here.
- **Video Mode was tested with generated clips only** (steady, shaky, panning, blurred, dark, very
  short, ProRes, and stand-in R3D / BRAW files with real proxies). No footage from a RED, Blackmagic
  or other camera was available, and no real R3D or BRAW file was decoded (that needs the makers'
  SDKs). Thresholds for shake and focus may need tuning on real footage.
- **No face recognition.** "Important people" (for example the couple) are not identified.
  Larger, central faces count for more.
- **Updates need a published release.** Until the workflow has been run with *publish*, the
  update check finds nothing. The workflow lives on the feature branch, so the *Run workflow* button
  appears on GitHub only once it is merged to the default branch.
- **Licensing is a stub.** The editions (Trial 100 photos, Standard, Professional) are
  modelled in `src/main/license.js`, but there is no payment and no key validation; the build
  runs as "Development". A real store needs server-side licence signing.
- **The installer is unsigned,** which causes the SmartScreen warning.
- **The 5,000-photo size was not run separately;** 1,000 and 10,000 were.
