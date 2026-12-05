<!--
  RETAKING THE SCREENSHOTS (note for anyone who edits this project, people and AI assistants alike).

  Only retake the screenshots when the developer tells you to. Do not retake them on your own after a UI change.

  When told to, retake them in the Liquid glass UI, with the default preset and a custom image as the background
  (Settings > Theme > Background). The gallery in the "Screenshots" section below must match the pictures in
  docs/screenshots:

    1. Existing screen: run   npm run screenshots   and commit the new pictures.
    2. New screen or state: add a scene for it in scripts/screenshots.js, run the script, and add the new
       picture to the "Screenshots" section below.
    3. Screen removed: delete its scene and its picture, and remove it from the "Screenshots" section.

  One-time setup:  npm install --no-save playwright sharp   then   npx playwright install chromium
  (sharp is optional; it makes the pictures about 4x smaller). `npm run screenshots -- --list` shows the scene
  names, and `npm run screenshots -- lighting battery` redraws only those. The pictures show the real UI with a
  simulated keyboard, so no hardware is needed. `npm test` checks that every picture in the folder is used here
  and every picture used here exists.
-->

<!--
  THE VERSION (note for anyone who edits this project, people and AI assistants alike).

  Do not bump or edit the version by hand. The "Build and release" workflow (.github/workflows/build.yml) is the only
  place a version is chosen: when it is run it asks for the version (for example X.Y.Z or X.Y.Z-beta.1) and the release
  type (stable or pre-release), writes that version into package.json ("version"), builds the app with it and publishes
  the release v<version>. The app reads its version from package.json, and its update check compares it with the
  releases the workflow publishes. The 0.0.0 in package.json is only a placeholder that the workflow replaces: leave it
  alone (the key must stay, because the workflow edits it).
  The Version badge below is live: it asks GitHub for the latest stable release (pre-releases are not counted), so
  there is no version to edit in this README either.
  Nothing else is edited when releasing. What the app shows in its "What's new" window after an update is the text written
  on the GitHub release page of that version (the workflow only writes the header "What's new in X.Y.Z" there), so the notes
  are written on the release page, not in any file of this project. `npm test` checks that the badge is the live one and
  that no version number is typed into the README.
-->

<div align="center">

<a href="https://faizasta.github.io/Aula-F75-software/"><img src="docs/banner.png" width="800" alt="Aula Control"></a>

# Aula Control

**An unofficial Windows and Linux app for AULA F75 keyboards.**<br>
Battery, lighting effects, per-key RGB and a live preview.

[![Website](https://img.shields.io/badge/WEBSITE-OPEN-0053f1?style=for-the-badge&logo=googlechrome&logoColor=white&labelColor=14161f)](https://faizasta.github.io/Aula-F75-software/)
[![Version](https://img.shields.io/github/v/release/FaizAsta/Aula-F75-software?style=for-the-badge&label=VERSION&logo=github&logoColor=white&labelColor=14161f&color=0053f1)](../../releases)
[![Downloads](https://img.shields.io/github/downloads/FaizAsta/Aula-F75-software/total?style=for-the-badge&label=DOWNLOADS&logo=github&logoColor=white&labelColor=14161f&color=22c55e)](../../releases)
[![Platform](https://img.shields.io/badge/PLATFORM-WINDOWS%20%7C%20LINUX-0078d4?style=for-the-badge&logo=linux&logoColor=white&labelColor=14161f)](#download)
[![Discord](https://img.shields.io/badge/DISCORD-JOIN%20THE%20SERVER-5865F2?style=for-the-badge&logo=discord&logoColor=white&labelColor=14161f)](https://discord.gg/BdeQygyRwN)

![Aula Control, Lighting tab](docs/screenshots/lighting-glass.png)

</div>

## New: Liquid glass UI

- Panels, buttons, sliders and switches become glass that blurs the picture behind them. **Classic** is still the default.
- Looks best with a background picture (Settings > Theme).
- On an older computer, set **Refraction** to 0 under **Customise** for much lighter glass. Switch back to **Classic** there any time.

## Picture and video backgrounds

**Settings > Theme > Background** puts your own picture or looping video (live wallpaper) behind the app.

- **Choose picture or video:** PNG, JPEG, WebP, MP4, WebM or GIF. The app works out which it is. Videos in H.264, VP8, VP9 or AV1 normally play (some `.mov` files do not).
- **Pictures:** a shrunk copy is kept, so moving or deleting the original is fine.
- **Videos and GIFs (up to 500 MB):** copied into the app's data folder and played muted in a loop. Paused when the window is hidden, minimized or not in focus (a GIF can't pause, so it is hidden instead).
- Pick **None** to remove your background and delete the copy.
- **Opacity** works for both.
- **Warning:** video uses the GPU. 1080p is plenty, 4K uses the most, and Liquid glass is the heaviest with video. If it stutters, try a lower resolution, a shorter file, or Classic.
- Video files placed in `src/img/backgrounds` are not presets. Use **Choose picture or video** instead.

## Read this first

- **Use at your own risk.** Made with the help of AI.
- **Tested on the AULA F75, F75 Max and F75 HE.** The F75 Pro and F87 are untested. If you get an error, let us know on the [Discord server](https://discord.gg/BdeQygyRwN).
- Not affiliated with AULA.

## Download

Everything is on the [Releases](../../releases) page.

**Windows 10 / 11**

1. Download **Aula-Control-Setup.exe** and run it. No admin needed. (Or **Aula-Control-Portable.exe**, which needs no install.)
2. If Windows warns about an unknown publisher (the app isn't code-signed), choose **More info**, then **Run anyway**.

No keyboard? Try the demo: click the Aula logo, choose **Demo keyboards**, then **Demo AULA F75**, **Demo AULA F75 Pro**, **Demo AULA F87 / F87 Pro**, **Demo F75 Max** or **Demo F75 HE**.

**Linux (64-bit, new and untested)**

- **Ubuntu, Debian, Mint, Pop!_OS:** download **Aula-Control-amd64.deb**, double-click it and press Install (or run
  `sudo apt install ./Aula-Control-amd64.deb`). Then unplug and plug the keyboard once.
- **Any other distro:** download **Aula-Control-x86_64.AppImage**, right-click it, Properties, allow executing as a
  program, then double-click it. The AppImage cannot set up keyboard access itself, so also download
  **99-aula-control.rules** from the same release and run this, then unplug and plug the keyboard:

  ```
  sudo cp 99-aula-control.rules /etc/udev/rules.d/ && sudo udevadm control --reload-rules && sudo udevadm trigger
  ```

  The AppImage carries update information, so tools like AppImageUpdate, Gear Lever or AppImageLauncher can update it
  from the latest release (the release has an **Aula-Control-x86_64.AppImage.zsync** file for that).

## Community

- Join the [Discord server](https://discord.gg/BdeQygyRwN) to ask for help, share ideas or report a problem. Feature ideas are welcome.
- In the app, press **Support** (start screen and top bar) for the Discord invite and other links.

> [!WARNING]
> Please don't make changes to the repository (commits, pull requests and so on) without asking first. The project is kept
> up to date from the maintainer's own local files, and outside changes would get in the way of that.

## Features

**By keyboard model**

| Feature | F75 | F75 Pro | F87 | F75 Max | F75 HE |
| :-- | :-: | :-: | :-: | :-: | :-: |
| Lighting effects (15; 20 on the F75 Max, 19 on the F75 HE) | ✅ | ✅ | ✅ | ✅ | ✅ |
| Per-key RGB | ✅ | ✅ | ✅ | ✅ | ✅ |
| Live preview of your model | ✅ | ✅ | ✅ | ✅ | ✅ |
| Battery level | ✅ | ✅ | ✅ | ✅ | ✅ |
| Key assignment (experimental) | ✅ | ✅ | ✅ | ❌ | ❌ |
| Keyboard section (replaces the Keys tab) | ❌ | ❌ | ❌ | ✅ | ✅ |
| Screen cover: what's playing (Windows) | ❌ | ❌ | ❌ | ✅ | ❌ |
| TFT Editor tab: draw, text, pictures, animations (experimental) | ❌ | ❌ | ❌ | ✅ | ❌ |
| Tested by the author | ✅ | ❌ | ❌ | ✅ | ✅ |

**By connection**

| Feature | 2.4G dongle | USB-C cable | Bluetooth |
| :-- | :-: | :-: | :-: |
| Lighting effects and per-key RGB | ✅ | ✅ | ❌ |
| F75 Max screen cover | ❌ | ✅ | ❌ |
| F75 Max TFT Editor tab | ❌ | ✅ | ❌ |
| Key assignment (experimental; F75, F75 Pro, F87) | ✅ | ✅ | ❌ |
| Battery level | ✅ | ❌ | ✅ |
| Charging indicator | ✅ | ✅ | ❌ |
| Low and fully charged alerts | ✅ | ❌ | ✅ |
| Red breathing light on the keyboard while the battery is low | ✅ | ❌ | ❌ |
| Battery history and estimate | ✅ | ❌ | ✅ |

**The app**

| Feature | Windows installer | Windows portable | Linux |
| :-- | :-: | :-: | :-: |
| Dark and light themes | ✅ | ✅ | ✅ |
| Tray icon | ✅ | ✅ | ✅ |
| Demo keyboard (no keyboard needed) | ✅ | ✅ | ✅ |
| Start with Windows | ✅ | ✅ | ❌ |
| Tells you when a new version is out | ✅ | ✅ | ✅ |
| Downloads and installs updates itself | ✅ | ❌ | ❌ |
| Opens the release page for a new version | ❌ | ✅ | ✅ |
| What's new window after an update | ✅ | ✅ | ✅ |

## Screenshots

The two Liquid glass Lighting pictures (the top one and **Liquid glass: Realistic**) are captures of the real app on a real AULA F75 over the 2.4G dongle. All others use a simulated keyboard (Demo). Click a picture to enlarge.

<table>
<tr>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/start.png"><img src="docs/screenshots/start.png" alt="The start screen" width="260"></a><br><sub>Start screen</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/light-theme.png"><img src="docs/screenshots/light-theme.png" alt="The Lighting tab in the light theme" width="260"></a><br><sub>Light theme</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/sending.png"><img src="docs/screenshots/sending.png" alt="Sending settings to the keyboard, with the transfer animation" width="260"></a><br><sub>Apply: transfer animation</sub></td>
</tr>
<tr>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/per-key.png"><img src="docs/screenshots/per-key.png" alt="The Per-key tab with every key painted" width="260"></a><br><sub>Per-key</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/keys.png"><img src="docs/screenshots/keys.png" alt="The Keys tab with Caps Lock changed to F13" width="260"></a><br><sub>Key assignment</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/charging.png"><img src="docs/screenshots/charging.png" alt="The Battery screen while charging over the cable on the 2.4G dongle" width="260"></a><br><sub>Charging, 2.4G dongle</sub></td>
</tr>
<tr>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/settings.png"><img src="docs/screenshots/settings.png" alt="Settings, Keyboard page" width="260"></a><br><sub>Settings: Keyboard</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/settings-theme.png"><img src="docs/screenshots/settings-theme.png" alt="Settings, Theme page with the background pictures" width="260"></a><br><sub>Settings: Theme</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/connecting.png"><img src="docs/screenshots/connecting.png" alt="Reading your keyboard, waking it up" width="260"></a><br><sub>Reading the keyboard</sub></td>
</tr>
<tr>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/asleep.png"><img src="docs/screenshots/asleep.png" alt="Keyboard is asleep" width="260"></a><br><sub>Keyboard asleep</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/he-perkey.png"><img src="docs/screenshots/he-perkey.png" alt="The Per-key tab of an F75 HE with every key painted" width="260"></a><br><sub>F75 HE: Per-key</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/demo-keyboards.png"><img src="docs/screenshots/demo-keyboards.png" alt="Demo keyboards" width="260"></a><br><sub>Demo keyboards</sub></td>
</tr>
<tr>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/lighting-glass-realistic.png"><img src="docs/screenshots/lighting-glass-realistic.png" alt="The Lighting tab in the Liquid glass UI with Realistic glass, dark theme" width="260"></a><br><sub>Liquid glass: Realistic</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/max.png"><img src="docs/screenshots/max.png" alt="F75 Max, Lighting tab" width="260"></a><br><sub>F75 Max (experimental): Lighting</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/max-screen.png"><img src="docs/screenshots/max-screen.png" alt="F75 Max, Screen cover card" width="260"></a><br><sub>F75 Max (experimental): Screen cover</sub></td>
</tr>
<tr>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/max-editor.png"><img src="docs/screenshots/max-editor.png" alt="F75 Max, TFT Editor" width="260"></a><br><sub>F75 Max (experimental): TFT Editor</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/max-screen-vinyl.png"><img src="docs/screenshots/max-screen-vinyl.png" alt="F75 Max, Vinyl disc speed" width="260"></a><br><sub>F75 Max (experimental): Vinyl disc speed</sub></td>
</tr>
</table>

## Troubleshooting

- Close the official AULA driver. Only one program can use the keyboard at a time.
- Lighting works over the 2.4G dongle (best) or USB-C cable. Bluetooth only gives the battery level.
- The red low-battery light is written by the app, so it only works while Aula Control is running. Hidden in the tray is fine; if you quit the app, nothing watches the battery. Turn on **Start with Windows** in Settings, App to keep it running. Hover the tray icon to see what the app uses right now (CPU and memory, measured by Electron).

---

*Made with the help of AI.*
