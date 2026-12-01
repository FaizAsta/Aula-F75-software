'use strict';

/*
 * What is playing, and its cover picture. Windows only: it reads the system media session, the same one the volume flyout and the
 * lock screen show, so it works for Spotify, Apple Music, YouTube Music in a browser, the Windows media player and anything else
 * that tells Windows what it plays. An app that gives Windows no cover gives this none either.
 *
 * One PowerShell process is started and kept: starting PowerShell for every look would cost far more than the look. It checks the
 * session every 1.5 s and writes a line of JSON only when something changed (a new song, play / pause, the cover arriving: players
 * often publish the title first and the cover a moment later, so the cover is looked for again on the next rounds, for about 45 s; when it cannot be read, the reason is sent along so the page can say why). The cover
 * is sent as base64 of whatever picture the player provided.
 *
 * Nothing leaves the computer. The page only gets { key, title, artist, album, app, playing, cover, coverWhy } for the current session.
 * coverWhy is '' when there is nothing to explain, 'none' when the player gives Windows no cover (yet), and otherwise why a cover that exists could not be read.
 */

const { spawn: nodeSpawn } = require('node:child_process');

const POLL_MS = 1500;

// Written as lines joined by "\n" (not a template string) because PowerShell's own escape character is the backtick.
const SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false',
  'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
  '$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]',
  '$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties,Windows.Media.Control,ContentType=WindowsRuntime]',
  '$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType,Windows.Storage.Streams,ContentType=WindowsRuntime]',
  "$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]",
  '$null = [Windows.Storage.Streams.IInputStream,Windows.Storage.Streams,ContentType=WindowsRuntime]',
  '$null = [Windows.Storage.Streams.DataReader,Windows.Storage.Streams,ContentType=WindowsRuntime]',
  "$asStreamForRead = ([System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsStreamForRead' -and $_.GetParameters().Count -eq 1 })[0]",
  'function Await($op, $type) {',
  '  $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op))',
  '  if (-not $t.Wait(8000)) { return $null }',
  '  return $t.Result',
  '}',
  "$script:why = ''",
  'function Thumb($p) {',
  "  $script:why = ''",
  '  try {',
  "    if ($p.Thumbnail -eq $null) { $script:why = 'none'; return $null }",
  '    $st = Await ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])',
  "    if ($st -eq $null) { $script:why = 'the cover could not be opened'; return $null }",
  '    $bytes = $null',
  '    try {',
  '      $net = $asStreamForRead.Invoke($null, @($st))',
  '      $ms = New-Object System.IO.MemoryStream',
  '      $net.CopyTo($ms)',
  '      $bytes = $ms.ToArray()',
  "    } catch { $script:why = 'stream: ' + $_.Exception.Message }",
  '    if ($bytes -eq $null -or $bytes.Length -lt 100) {',
  '      try {',
  '        $size = [uint32]$st.Size',
  '        $rd = [Activator]::CreateInstance([Windows.Storage.Streams.DataReader], @($st))',
  '        $null = Await ($rd.LoadAsync($size)) ([uint32])',
  '        $b = New-Object byte[] $size',
  '        $rd.ReadBytes($b)',
  '        $bytes = $b',
  "      } catch { $script:why = $script:why + ' | reader: ' + $_.Exception.Message }",
  '    }',
  '    try { $st.Dispose() } catch { try { $st.Close() } catch {} }',
  '    if ($bytes -eq $null -or $bytes.Length -lt 100) {',
  "      if ($script:why -eq '') { $script:why = 'the cover was empty' }",
  '      return $null',
  '    }',
  '    return [Convert]::ToBase64String($bytes)',
  "  } catch { $script:why = 'error: ' + $_.Exception.Message; return $null }",
  '}',
  '$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])',
  "$lastKey = ''",
  "$lastState = ''",
  "$lastWhy = ''",
  '$coverDone = $false',
  '$tries = 0',
  'while ($true) {',
  '  $line = $null',
  '  try {',
  '    $s = $mgr.GetCurrentSession()',
  '    if ($s -eq $null) {',
  "      if ($lastKey -ne '') { $lastKey = ''; $lastState = ''; $line = @{ key = '' } }",
  '    } else {',
  '      $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])',
  '      if ($p -ne $null) {',
  '        $state = [string]$s.GetPlaybackInfo().PlaybackStatus',
  "        $key = '' + $p.Title + '|' + $p.Artist + '|' + $p.AlbumTitle + '|' + $s.SourceAppUserModelId",
  '        if ($key -ne $lastKey) {',
  "          $lastKey = $key; $lastState = $state; $coverDone = $false; $tries = 0; $lastWhy = ''",
  '          $line = @{ key = $key; title = [string]$p.Title; artist = [string]$p.Artist; album = [string]$p.AlbumTitle; app = [string]$s.SourceAppUserModelId; state = $state }',
  '        } elseif ($state -ne $lastState) {',
  '          $lastState = $state; $line = @{ key = $key; state = $state }',
  '        }',
  '        if (-not $coverDone -and $tries -lt 30) {',
  '          $tries++',
  '          $b64 = Thumb $p',
  "          if ($b64) { $coverDone = $true; if ($line -eq $null) { $line = @{ key = $key } }; $line.cover = $b64; $line.why = '' }",
  '          elseif ($script:why -ne $lastWhy) { $lastWhy = $script:why; if ($line -eq $null) { $line = @{ key = $key } }; $line.why = $script:why }',
  '        }',
  '      }',
  '    }',
  '  } catch {}',
  '  if ($line -ne $null) { [Console]::Out.WriteLine(($line | ConvertTo-Json -Compress)); [Console]::Out.Flush() }',
  `  Start-Sleep -Milliseconds ${POLL_MS}`,
  '}',
].join('\n');

/** One line of the script's output: an object, or null when it is not one of ours. */
function parseLine(line) {
  const t = String(line || '').replace(/^\uFEFF/, '').trim();
  if (!t || t[0] !== '{') return null;
  try {
    const o = JSON.parse(t);
    if (!o || typeof o !== 'object' || typeof o.key !== 'string') return null;
    const str = (v) => (typeof v === 'string' ? v : undefined);
    return { key: o.key, title: str(o.title), artist: str(o.artist), album: str(o.album), app: str(o.app), state: str(o.state), cover: str(o.cover), why: str(o.why) };
  } catch (_) {
    return null;
  }
}

/** What the page gets for the current song. */
const publicInfo = (c) => (c ? { key: c.key, title: c.title, artist: c.artist, album: c.album, app: c.app, playing: c.state === 'Playing', cover: c.cover || null, coverWhy: c.why || '' } : null);

/**
 * `onChange(info | null)` is called with the current song (null when nothing plays). `spawn` and `platform` are parameters so the
 * tests can run it without Windows.
 */
function createNowPlaying({ onChange = () => {}, spawn = nodeSpawn, platform = process.platform, setTimer = setTimeout } = {}) {
  const supported = platform === 'win32';
  let child = null;
  let wanted = false;
  let restarts = 0;
  let cur = null; // { key, title, artist, album, app, state, cover }
  let buf = '';

  function onLine(line) {
    const m = parseLine(line);
    if (!m) return;
    if (m.key === '') {
      cur = null;
    } else if (m.title !== undefined) {
      cur = { key: m.key, title: m.title, artist: m.artist || '', album: m.album || '', app: m.app || '', state: m.state || '', cover: m.cover || null, why: m.why || '' };
    } else if (cur && cur.key === m.key) {
      if (m.state) cur.state = m.state;
      if (m.cover) cur.cover = m.cover;
      if (m.why !== undefined) cur.why = m.why;
    } else {
      return; // an update for a song we never heard of: ignore it
    }
    try {
      onChange(publicInfo(cur));
    } catch (_) {
      /* a listener must not stop the reader */
    }
  }

  function launch() {
    if (child || !supported || !wanted) return;
    let p;
    try {
      p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (_) {
      return;
    }
    child = p;
    buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        onLine(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    });
    p.on('error', () => {});
    p.on('exit', () => {
      if (child === p) child = null;
      if (wanted && restarts < 3) {
        restarts++;
        setTimer(launch, 3000); // it should not end by itself: try again a few times, then leave it
      }
    });
  }

  return {
    supported,
    start() {
      wanted = true;
      restarts = 0;
      launch();
      return supported;
    },
    stop() {
      wanted = false;
      if (child) {
        try {
          child.kill();
        } catch (_) {
          /* already gone */
        }
        child = null;
      }
      cur = null;
    },
    current: () => publicInfo(cur),
    get running() {
      return !!child;
    },
  };
}

module.exports = { createNowPlaying, parseLine, publicInfo, SCRIPT, POLL_MS };
