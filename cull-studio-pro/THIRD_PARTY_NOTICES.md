# Third-party components

Cull Studio Pro bundles the components below. All licences permit commercial use and
redistribution with attribution. Check each model card again before a commercial release,
because Google can update model terms.

| Component | Version | Licence | Use |
|---|---|---|---|
| Electron (Chromium, Node.js) | 44.12.1 | MIT (Chromium: BSD-style, see LICENSES.chromium.html in the install folder) | Desktop runtime |
| MediaPipe Tasks Vision (`@mediapipe/tasks-vision`) | 1.2.3 | Apache-2.0 | Runs the face and image models (WebAssembly + WebGL) |
| MediaPipe Face Landmarker model (`face_landmarker.task`, float16 v1) | 1 | Apache-2.0 (per the MediaPipe model card) | Faces, 478 landmarks, eye-blink and smile blendshapes |
| MediaPipe Image Embedder, MobileNet-V3 small (`mobilenet_v3_small.tflite`) | 1 | Apache-2.0 | Visual similarity for grouping |
| exifr | 7.1.3 | MIT | EXIF / TIFF metadata (NEF, CR2, ARW, DNG, JPEG…) |
| UTIF.js | 3.1.0 | MIT | TIFF decoding |
| pako | 2.1.0 | MIT and Zlib | Deflate for compressed TIFFs |
| Barlow typeface (Jeremy Tribby) | Google Fonts 2026 | SIL Open Font License 1.1 | Interface font |
| FFmpeg (ffmpeg.exe, ffprobe.exe and their DLLs, LGPL "shared" build by BtbN/FFmpeg-Builds) | master build at packaging time (exact version in `resources/ffmpeg/VERSION.txt`) | LGPL-2.1-or-later (text in `resources/ffmpeg/LICENSE.txt`); no GPL or non-free parts | Video Mode: reads clips, measures frames, makes preview copies and stills. Run as separate programs, not linked into the app. Source: https://github.com/FFmpeg/FFmpeg, build scripts: https://github.com/BtbN/FFmpeg-Builds |
| electron-builder (build only, not shipped) | 26.0.12 | MIT | Windows installer |

Models were downloaded from `storage.googleapis.com/mediapipe-models/` and are shipped
unchanged in `models/`.

Not used: no cloud AI service, no telemetry, no network access except the optional,
user-configured update check.
