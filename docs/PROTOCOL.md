# What every code means

<!-- Generated from src/js/codes.js by `node scripts/gen-protocol-doc.js`. Do not edit by hand: edit codes.js and regenerate. `npm test` checks that this file is up to date. -->

AULA built its keyboards on four different chips, so the app speaks four protocols. This page names every code the app sends or hears.

- **read**: only asks the keyboard a question.
- **write**: changes a setting. The app reads it back where the keyboard allows it, and keeps a copy to put back.
- **never**: a code the app is not allowed to send (it can wipe or brick a board).

## F75 / F75 Pro / F87 over the 2.4G dongle

- USB ids: 3554:fa09 (dongle)
- Source files: `src/js/protocol.js, src/js/transport.js (Transport)`
- Frame: Output/input report id 0x13, 20 bytes with the id. [0] 13, [1] command, [2] fragments in the message, [3] this fragment, [4] (sub << 4) | payload length (max 14), [5..18] payload, [19] sum of bytes 0..18 modulo 256. Reads: the host sends the command with an empty payload, the keyboard answers with the fragments. Writes: the host sends the fragments one by one, the keyboard acknowledges each one by echoing it. Bit 7 of byte 1 or byte 2 in an answer means the keyboard refused.

| Code | Name | From | Kind | What it does |
|---|---|---|---|---|
| `0x01` | SET_MATRIX | app | write | Write one key layer (what each key does). The layer number is the "sub" nibble of byte 4. |
| `0x02` | SET_COLORS | app | write | Write the per-key colour block (planar: 126 reds, then 126 greens, then 126 blues; 384 bytes with padding). |
| `0x04` | SET_LED | app | write | Write the 128-byte lighting block: running effect, brightness, speed, colour choice, sleep time. |
| `0x07` | GET_ONLINE | app | read | Ask whether the keyboard is awake and linked to the dongle. |
| `0x09` | SET_RGBTAB | app | write | Write the palette table: 7 colours for each effect. |
| `0x0a` | SAVE / EVENT | both | write | From the app (payload 07): commit, "keep what I just wrote". From the keyboard: a notification, byte 5 = 2 is "now online / asleep". |
| `0x41` | GET_MATRIX | app | read | Read one key layer. |
| `0x42` | GET_COLORS | app | read | Read the per-key colour block. |
| `0x44` | GET_LED | app | read | Read the 128-byte lighting block (it must end in 5A A5, or it is not a real block). |
| `0x49` | GET_RGBTAB | app | read | Read the palette table. |
| `0x4a` | GET_STATUS | app | read | Read the battery: the first data byte is the percentage (0..100). |
| `0x88` | REALTIME | keyboard | read | Live lighting frames for Music rhythm; anything the keyboard sends back is ignored. |

## F75 / F75 Pro / F87 over the USB-C cable

- USB ids: 258a:010c (cable)
- Source files: `src/js/protocol.js (buildFeature, WIRE), src/js/transport.js (FeatureTransport)`
- Frame: One 519-byte feature report, id 0x06 (520 bytes with the id). [0] 06, [1] command (bit 7 set = read), [2..5] address, always 00 00 01 00 (byte 2 doubles as the layer number for the key matrix), [6..7] length of the data, little endian, [8..] data. A read is a SET_FEATURE with the read command followed by a GET_FEATURE on the same id; a GET on its own returns nothing. Nothing is ever pushed to the host, so there is no battery or "awake" report on the cable. The blocks carry the same bytes as over the dongle, only framed differently.

| Code | Name | From | Kind | What it does |
|---|---|---|---|---|
| `0x04` | WRITE led | app | write | Write the 128-byte lighting block (the same bytes as the dongle's SET_LED). |
| `0x84` | READ led | app | read | Read the lighting block. |
| `0x0a` | WRITE rgb | app | write | Write the palette table (512 bytes). |
| `0x8a` | READ rgb | app | read | Read the palette table. |
| `0x06` | WRITE colors | app | write | Write the per-key colours (378 bytes, planar). |
| `0x86` | READ colors | app | read | Read the per-key colours. Not documented anywhere else: a failed read is taken as "not available over the cable". |
| `0x03` | WRITE matrix | app | write | Write one key layer (byte 2 of the header is the layer). |
| `0x83` | READ matrix | app | read | Read one key layer. |

## F75 Max (SONiX silicon)

- USB ids: 0c45:800a (cable), 05ac:024f (dongle)
- Source files: `src/js/max.js`
- Frame: USB-C: 64-byte feature reports, id 0. A command is "04 <op> ..."; its reply is read with a feature GET and has 01 at byte 3 once the keyboard accepted it. A write is begin (04 18), a header that selects a block, the data packets, apply (04 02) and for settings kept in flash save (04 f0). 2.4G: 32-byte output reports, id 0, the low 8 bits of the sum of bytes 0..30 in byte 31; the battery answer comes back as an input report "20 01 .. <percent>". The keyboard cannot be asked what its lighting or settings hold, so the app remembers what it last sent.

| Code | Link | Name | From | Kind | What it does |
|---|---|---|---|---|---|
| `0x18` | cable | begin | app | write | Start a write sequence. Every write begins with this. |
| `0x13` | cable | select lighting | app | write | The next packet is the lighting block: mode, RGB, colourful, brightness 1..5, speed 1..5, direction, then AA 55. |
| `0x17` | cable | select settings | app | write | The next packet is the settings block: Win / Alt+F4 / Alt+Tab locks, Fn switch, sleep 0..3, response 1..5. |
| `0x23` | cable | select key colours | app | write | The next nine packets are the per-key colour table (576 bytes, 4 per light: index r g b). |
| `0x11` | cable | select key layer | app | write | The next nine packets are the normal key layer (what each key does). |
| `0x27` | cable | select Fn layer | app | write | The next nine packets are the layer that is active under Fn. |
| `0x72` | cable | screen header | app | write | Announce a picture for the screen: the slot and the number of 4096-byte chunks (bytes 8..9, little endian). |
| `0x02` | cable | apply | app | write | Make what was just sent take effect. Also the screen commit after the picture chunks. |
| `0xf0` | cable | save | app | write | Keep the change in flash memory so it survives power-off. |
| `0x05` | dongle | lighting report | app | write | Byte 1 = 10, byte 3 mode, 4..6 RGB, 11 colourful, 12 brightness, 13 speed, 14 direction, 17..18 AA 55. |
| `0x07` | dongle | response report | app | write | Fn switch (byte 8), sleep 0..3 (byte 9), response time 1..5 (byte 11). |
| `0x0f` | dongle | lighting commit | app | write | Commit after a lighting report. |
| `0x20` | dongle | battery | both | read | Query (20 01 ...) from the app; the keyboard answers 20 01 .. <percent> at byte 3. |

## F75 HE (Hall effect, AULA "HFD" family)

- USB ids: 38a6:2729 (cable), 0c45:fefe (dongle, shared with other HE boards)
- Source files: `src/js/he.js`
- Frame: Reports of 64 bytes (cable, usage page 0xff68) or 32 bytes (dongle, usage page 0xff60), id 0. Request: AA <cmd> <len> <offset lo> <offset hi> 00 <last> 00 <payload...>. Reply: 55 <cmd> <len> <offset lo> <offset hi> ... data from byte 8. A table is paged: each frame carries (frame size - 8) bytes at its byte offset, the last page has byte 6 set, every page is acknowledged before the next goes. The app only ever builds the commands in the table below.

| Code | Name | From | Kind | What it does |
|---|---|---|---|---|
| `0x10` | INFO | app | read | Read the device info: its USB ids, firmware version, battery percentage and charging state. This is how an HE is told from other HFD boards on the shared receiver. |
| `0x12` | GET_KEYMAP | app | read | Read the key table of the normal layer (126 records of 4 bytes). |
| `0x22` | SET_KEYMAP | app | write | Write the key table of the normal layer. Only sent as read, change the keys the person edited, write all of it back. |
| `0x13` | GET_LIGHT | app | read | Read the 16-byte lighting block. |
| `0x23` | SET_LIGHT | app | write | Write the 16-byte lighting block: mode, RGB, colourful, brightness, speed, direction, then AA 55. |
| `0x14` | GET_KEYS | app | read | Read the per-key colour table (records of key, r, g, b). |
| `0x24` | SET_KEYS | app | write | Write the per-key colour table. |
| `0x16` | GET_FNMAP | app | read | Read the key table of the layer under Fn. |
| `0x26` | SET_FNMAP | app | write | Write the key table of the layer under Fn. |
| `0x0f` | FACTORY RESET | app | never | Wipes the keyboard's settings. The app never sends it. |
| `0x4f` | FIRMWARE FLASH | app | never | Starts a firmware update. A wrong one bricks the board. The app never sends it. |
| `0x64` | CALIBRATION | app | never | Hall-sensor calibration. The app never sends it. |
| `0x65` | CALIBRATION | app | never | Hall-sensor calibration. The app never sends it. |
| `0x66` | UNKNOWN | app | never | Not understood; listed with the commands that can wipe or brick a board. The app never sends it. |
| `0x67` | UNKNOWN | app | never | Not understood; listed with the commands that can wipe or brick a board. The app never sends it. |
| `0x30` | UNKNOWN | app | never | Not understood; listed with the commands that can wipe or brick a board. The app never sends it. |
| `0x31` | UNKNOWN | app | never | Not understood; listed with the commands that can wipe or brick a board. The app never sends it. |

## The F75 lighting block, byte by byte

128 bytes, the same over the dongle (`0x44` / `0x04`) and the cable (`0x84` / `0x04`). Offsets in hex.

| Offset | Name | What it does |
|---|---|---|
| `0x09` | APPLY / CUSTOM flag | Dongle: the firmware sets it to 1 once it applied a config, and ignores a write that still carries 1, so the app sends 0. Cable: it is the per-key flag, written 1 with the Per-key effect and 0 with every other effect. |
| `0x0a` | MODE | The running effect number (0 off, 1 Static ... 21 Per-key). See the effect list. |
| `0x0b` | KNOB | What the knob does: 0 lighting, 1 volume. Set on the keyboard by holding the knob, so the app never changes it. |
| `0x0c` | COLOR_MODE | 1 = use the palette / multicolour the config selects, 3 = firmware defaults. The app writes 1 when the edit is about colour. |
| `0x18` | SLEEP | Lights-off timeout in units of 30 seconds (10 = 5 minutes). |
| `0x3a` | SLOTS | Two bytes per effect from here: byte A = brightness level (0..9), byte B = speed in the high nibble (0..4) and colour index in the low nibble (0..6 palette entry, 7 multicolour). Slot = mode - 1; Per-key uses slot 18 for the old byte and slot 20 for brightness. |
| `0x7e` | TRAILER | 5A A5. A block without it is not a lighting block, and the app refuses to write it back. |

## F75 effect numbers

| Mode | Effect |
|---|---|
| 0 | Off |
| 1 | Static |
| 2 | Breathing |
| 3 | Rainbow |
| 4 | Flash away |
| 5 | Raindrops |
| 6 | Rainbow wheel |
| 7 | Ripples |
| 8 | Twinkling stars |
| 10 | Snake |
| 11 | Neon stream |
| 12 | Reactive |
| 13 | Sine wave |
| 15 | Windmill |
| 16 | Color waterfall |
| 17 | Blossom |
| 21 | Per-key |

Modes 9, 14 and 18 exist in the firmware table but are not present on the F75.
