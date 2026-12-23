# Testing Cull Studio Pro

Thanks for trying it! It runs on your own computer. Your photos and clips are never uploaded or changed: it only reads them, and writes star ratings into separate Lightroom files (.xmp) when you export.

Downloads: https://github.com/richp718/RichpTV/releases/tag/cull-studio-latest

This is a **tester version**: it says TESTER at the top and works **until January 2, 2027**. After that your albums still open and export, but new culling stops. The full version comes after that, under a new name.

## Windows

1. Download **CullStudioPro-Setup.exe** and run it. If you'd rather not install anything, use **CullStudioPro-Portable.exe** instead.
2. Windows may say **"Windows protected your PC"**. The app isn't signed by a paid certificate yet. Click **More info**, then **Run anyway**.
3. It updates itself: when a new version is out, an **Update** button appears at the top.

## Mac (test build)

1. Download the right one:
   - **CullStudioPro-Mac-AppleSilicon.dmg** for Macs with M1, M2, M3, M4 or newer. To check, open the Apple menu, then **About This Mac**. Look at the "Chip" line.
   - **CullStudioPro-Mac-Intel.dmg** for Macs that say "Processor … Intel".
2. Open the .dmg and drag **Cull Studio Pro** into **Applications**.
3. Open it from Applications. The Mac will say it can't verify the app, because it isn't registered with Apple yet. Click **Done** (not Move to Bin).
4. Open **System Settings**, then **Privacy & Security**. Scroll down to the message about Cull Studio Pro and click **Open Anyway**. Confirm with your password. You only do this once.
5. If it asks to access folders or drives, click **Allow**: it needs that to read your photos.
6. Updates: the Mac version tells you when a new one is out. Download it again from the same link and replace the old one in Applications.

## New: Styles (automatic editing)

After culling, click **Edit with a Style** (Pro: right panel; Simple: **Style** next to Export). Pick a built-in style, or **Load from Lightroom (.xmp)** to use your own look. In Lightroom Classic, select a photo you edited and press Ctrl+S (⌘S on Mac): that saves its .xmp next to the photo. An exported preset .xmp works too. Drag the line on the photo to compare before and after, then **Apply**.

**Make your own preset:** use the **Adjust** sliders on the right of the Styles window (on a style, or on "No style" to start from scratch), type a name and press **Save as preset**. Change one of your presets and press **Update** to save the change. Warmth and Tint work on JPEG photos; for RAW photos set white balance in Lightroom.

Please test this in Lightroom Classic, it is new:
1. Apply a style, then **Export › Send to Lightroom** and import.
2. Check that the photos open in Lightroom with the style's sliders set (Basic, Tone Curve, HSL, Color Grading), for both RAW and JPEG photos.
3. Tell us if anything is missing, looks wrong, or differs a lot from the preview in the app (the preview is close, not exact).

**Save edited JPEGs** makes finished JPEGs without Lightroom. For RAW photos those are made from the preview picture inside the RAW file, so use Lightroom when you need full RAW quality.

## Rating many photos at once

Tick the check mark on each photo you want (or Ctrl/⌘-click, Shift-click a range, or Ctrl/⌘+A for all shown). A bar appears at the bottom: press a star, Pick or Reject there, or on any selected photo's card, and every selected photo changes. Press Esc or **Done** to finish.

## Sending feedback

Click **Feedback** at the top of the app. You can send it from your email app, Gmail, or copy the text into any email. It includes the app version and computer type; no photos, names or file paths.

Most useful to hear:
- photos or clips it **kept that you'd reject, or rejected that you'd keep**, and why
- anything that was **confusing**, **slow**, or **didn't work**
- what you'd need before you'd **use it for real jobs**
- **Styles in Lightroom**: did the look come through, on RAW and JPEG?
