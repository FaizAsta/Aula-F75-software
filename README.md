<!--
  RETAKING THE SCREENSHOTS (note for anyone who edits this project, people and AI assistants alike).

  Only retake the screenshots when the developer tells you to. Do not retake them on your own after a UI change.

  When told to, retake them in the Liquid glass UI, with the default preset and a custom image as the background
  (Settings > Theme > Background). That image is scripts/screenshot-background.jpg: replace the file to change it.
  The gallery in the "Screenshots" section below must match the pictures in docs/screenshots:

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

<!--
  KEEP IT SHORT (note for anyone who edits this project, people and AI assistants alike).

  Whenever the README is updated or anything new is added to it, write it as short bullet points.
  Do not add long descriptions or paragraphs.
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
- **Edge shape** under **Customise**: **Circle** (soft, round bend, the default) or **Squircle** (flat middle, bend packed against the edge).
- **Transparency** under **Customise**: how see-through the glass is. 50% is the usual look, 100% is fully clear glass (no tint at all), 0% is fully solid glass (nothing shows through).

## Picture and video backgrounds

**Settings > Theme > Background** puts your own picture or looping video (live wallpaper) behind the app.

- **Choose picture or video:** PNG, JPEG, WebP, MP4, WebM or GIF. The app works out which it is. Videos in H.264, VP8, VP9 or AV1 normally play (some `.mov` files do not).
- **Pictures (up to 100 MB):** a shrunk copy is kept, so moving or deleting the original is fine.
- **Videos and GIFs (up to 500 MB):** copied into the app's data folder and played muted in a loop. Paused when the window is hidden, minimized or not in focus (a GIF can't pause, so it is hidden instead).
- Pick **None** to remove your background and delete the copy.
- **Opacity** works for both.
- **Warning:** video uses the GPU. 1080p is plenty, 4K uses the most, and Liquid glass is the heaviest with video. If it stutters, try a lower resolution, a shorter file, or Classic.
- Video files placed in `src/img/backgrounds` are not presets. Use **Choose picture or video** instead.

## Music rhythm

- **Lighting > Custom > Music rhythm** makes the keys follow the sound the computer is playing.
- **Every model**, on the USB-C cable or the 2.4G dongle. The F75, F75 Pro and F87 use the keyboard's live mode. The F75 HE and F75 Max have no live mode, so the app draws it for them (see below).
- **Windows:** system sound only, never the microphone. On Linux pick the input that starts with "Monitor of".
- **Effect:** Audio dance - soft. Pick its picture on the left; Gain factor, Smoothness, the colour picker (seven editable swatches, and the rainbow is ColorFull) and Start / Stop are in the right-hand column, where Brightness, Speed and Colour are for the other effects.
- **F75, F75 Pro, F87:** uses the keyboard's live mode, so nothing is saved on it. The dongle runs at about 14 frames a second and uses more battery.
- **F75 HE:** the app writes the per-key table, only the pages that changed, on the cable or the dongle. It reads the keyboard's lighting and key colours first and writes them back when you press Stop.
- **F75 Max, USB-C cable:** every key follows the sound. The app puts the keyboard in its per-key mode and writes the table without the save step, so nothing is kept in flash. Every step is still acknowledged by the keyboard; if one is not, the stream slows down. When you press Stop the Lighting page's effect is written back (the Max cannot be read, so its per-key colours need **Apply** again).
- **F75 Max, 2.4G dongle:** the dongle cannot carry a key table, so the whole board pulses to the sound in one colour (Static, following the chosen colour or the rainbow).
- **F75 HE and F75 Max** are drawn by this app, not by the keyboard: it stops when you press Stop, the keyboard is unplugged, or you apply another effect. If the app is closed while it runs, the keyboard keeps its last picture until you apply a lighting from the app. The first time on a real keyboard the app asks you to say go on. It is not known whether these keyboards keep every update in their permanent memory.
- New and untested on a real keyboard. On the F75 Max the USB-C speed is the part to watch: it starts with short pauses between steps and lengthens them if the keyboard falls behind.

## Per-key: paint from a picture

- **Per-key > Colour > Image** colours the keys from a picture (PNG, JPEG, WebP, GIF or BMP). Choose one or drop it on the box.
- A frame in the keyboard's shape sits on the picture. Drag it to move, drag a handle to resize, **Fit frame** puts it back. Each key takes the average colour under it, and the keyboard picture follows live.
- **Saturation** brightens dull photos. **Remove** forgets the picture.
- All models, F75 Max and F75 HE included. Press **Apply to keyboard** to write it, like any other paint.
- Still pictures only: an animated GIF uses its first picture. The picture is not saved, only the colours you apply.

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

## Updates

- **Settings > App > Check for updates automatically** looks on GitHub for a newer version.
- Beta (pre-release) versions are not offered by default. Turn on **Get beta updates** in the same place to be offered them too. Betas may have bugs.
- The installed Windows app installs updates itself. The portable file and Linux open the download page.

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
| Music rhythm (USB-C cable or 2.4G dongle; on the F75 Max dongle the whole board pulses) | ✅ | ✅ | ✅ | ✅ | ✅ |
| Live preview of your model | ✅ | ✅ | ✅ | ✅ | ✅ |
| Battery level | ✅ | ✅ | ✅ | ✅ | ✅ |
| Key assignment (experimental) | ✅ | ✅ | ✅ | ✅ | ✅ |
| Tested by the author | ✅ | ❌ | ❌ | ✅ | ✅ |

**Key assignment on the F75 Max and F75 HE** (experimental)

Both have it on their **Keyboard** tab: click a key on the picture, choose what it does, press Apply. The Fn key is never changed. The keyboard's own settings (the F75 Max's key response, sleep and key locks, the F75 HE's info) are in **Settings > Keyboard**.

- **F75 HE**: the app reads the keyboard's key table, changes only the keys you picked, writes the table back and reads it again to check. Reading was checked against a real F75 HE (its factory keys decode correctly in the tests); *writing* a key table has not been seen working on a real one, nor has the Fn layer. Keys the app does not know (the keyboard's own function keys, dynamic keystrokes, SOCD, mouse buttons) are shown and never overwritten. Keys that read as "Factory default" (the F-row, on the keyboard that was checked) can be given a key and put back with Restore. There is no "disable key": its bytes are not known.
- **F75 Max**: the keyboard cannot be read, so the app keeps its own record of the keys you changed and writes a whole layer from it (a zero record means "keep the factory key", so only your changes are written). It cannot check the result, and a layer it writes replaces key changes made in other programs on that layer. It needs the USB-C cable (the 2.4G dongle carries 32 bytes at a time; a layer is 576). The byte layout comes from the public notes of the vendor driver (rexdotsh/aula-f75-max-screen, VitalyArt/Aula-F75-Max-Driver) and has not been tried on a real F75 Max by the author.

**By connection**

| Feature | 2.4G dongle | USB-C cable | Bluetooth |
| :-- | :-: | :-: | :-: |
| Lighting effects and per-key RGB | ✅ | ✅ | ❌ |
| F75 Max screen cover | ❌ | ✅ | ❌ |
| F75 Max TFT Editor tab | ❌ | ✅ | ❌ |
| Key assignment (experimental; the F75 Max needs the USB-C cable) | ✅ | ✅ | ❌ |
| Battery level | ✅ | ❌ | ✅ |
| Charging indicator | ✅ | ✅ | ❌ |
| Low and fully charged alerts | ✅ | ❌ | ✅ |
| Red breathing light on the keyboard while the battery is low | ✅ | ❌ | ❌ |
| Battery history and estimate | ✅ | ❌ | ✅ |

## Screenshots

All pictures show the Liquid glass UI over a background photo, with a simulated keyboard (Demo). Click a picture to enlarge.

<table>
<tr>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/start.png"><img src="docs/screenshots/start.png" alt="The start screen" width="260"></a><br><sub>Start screen</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/light-theme.png"><img src="docs/screenshots/light-theme.png" alt="The Lighting tab in the light theme" width="260"></a><br><sub>Light theme</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/per-key.png"><img src="docs/screenshots/per-key.png" alt="The Per-key tab with every key painted" width="260"></a><br><sub>Per-key</sub></td>
</tr>
<tr>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/keys.png"><img src="docs/screenshots/keys.png" alt="The Keys tab with Caps Lock changed to F13" width="260"></a><br><sub>Key assignment</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/charging.png"><img src="docs/screenshots/charging.png" alt="The Battery screen while charging over the cable on the 2.4G dongle" width="260"></a><br><sub>Charging, 2.4G dongle</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/settings-theme.png"><img src="docs/screenshots/settings-theme.png" alt="Settings, Theme page with the background picture" width="260"></a><br><sub>Settings: Theme</sub></td>
</tr>
<tr>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/demo-keyboards.png"><img src="docs/screenshots/demo-keyboards.png" alt="Demo keyboards" width="260"></a><br><sub>Demo keyboards</sub></td>
<td align="center" valign="top" width="33%"><a href="docs/screenshots/max-screen-vinyl.png"><img src="docs/screenshots/max-screen-vinyl.png" alt="F75 Max, Vinyl disc speed" width="260"></a><br><sub>F75 Max (experimental): Vinyl disc speed</sub></td>
</tr>
</table>

## Troubleshooting

- Close the official AULA driver. Only one program can use the keyboard at a time.
- Lighting works over the 2.4G dongle (best) or USB-C cable. Bluetooth only gives the battery level.
- **F75 Max screen over the 2.4G dongle** is not possible yet: nothing known says how a picture reaches the keyboard that way. **Settings > Debugging > F75 Max screen > Check the screen** shows whether the dongle offers an interface for pictures (it only reads, it sends nothing). Save the compatibility report there and send it on Discord.
- The red low-battery light is written by the app, so it only works while Aula Control is running. Hidden in the tray is fine; if you quit the app, nothing watches the battery. Turn on **Start with Windows** in Settings, App to keep it running. Hover the tray icon to see what the app uses right now (CPU and memory, measured by Electron).

## Other keyboards and what every code means

- **What each code does:** [docs/PROTOCOL.md](docs/PROTOCOL.md) lists every command the app sends or hears, for the F75 dongle, the F75 USB-C cable, the F75 Max and the F75 HE. The traffic recorder adds `; what it does` after each report it knows.
- **Another keyboard on the F75 protocol (other USB ids):** **Settings > Debugging > Add another keyboard > Open custom devices file**, add a line like `{ "vid": "0x258a", "pid": "0x010c", "link": "wired" }` (`link` is `dongle` or `wired`), save. No restart. The compatibility report prints a ready line for devices that look like it.
- Only the F75 protocol can be added by hand. The F75 Max and F75 HE keep their own ids. On Linux each added keyboard also needs a udev rule (the report prints it).
- **Link quality:** the compatibility report now shows retries, timeouts and answer times. A reply with a wrong checksum is thrown away only on a link that has shown it fills the checksum in.

## Traffic recorder (for bug reports)

- Always on: every report between a program and the keyboard, both ways, on the 2.4G dongle and the USB-C cable (F75, F75 Max, F75 HE). It keeps recording while the window is in the background or hidden in the tray.
- Files are in the app's data folder, `captures/`, one text file per run (`aula-capture-<date>_<time>.txt`). Old ones are deleted past 40 files or 120 MB. Keystrokes are never recorded, only AULA's vendor interfaces.
- **Settings > Debugging > Traffic recorder**: switch it off, open the folder, save a copy, see the last lines. Send the newest file on Discord. **Save compatibility report** includes its last 200 lines.
- **Open official driver and record** opens AULA's web driver (hub.aulacn.com) in its own window and records everything it sends. Aula Control lets go of the keyboard while that window is open.
- A native AULA program on the computer cannot be recorded fully: only what the keyboard answers it is seen (**Also listen to other programs**), not what it sends. Use the web driver for a complete picture.

---

*Made with the help of AI.*
