'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Whether this window can be frosted (Windows 11 22H2 and later). Asked once and kept, so the page knows before it draws.
let frostSupported = false;
try {
  frostSupported = !!(ipcRenderer.sendSync('host:frost-info') || {}).supported;
} catch (_) {
  frostSupported = false;
}

// The address of the folder that keeps the person's background videos (a file: address ending in "/"). Asked once and kept, so the
// page can paint a saved video the moment it starts. The page builds the video's address from it, only for names it can check.
let bgVideoBase = '';
try {
  bgVideoBase = String(ipcRenderer.sendSync('host:bg-video-base') || '');
} catch (_) {
  bgVideoBase = '';
}

contextBridge.exposeInMainWorld('aulaHost', {
  getSettings: () => ipcRenderer.invoke('host:get-settings'),
  setSettings: (patch) => ipcRenderer.invoke('host:set-settings', patch),
  version: () => ipcRenderer.invoke('host:version'),
  customDevices: () => ipcRenderer.invoke('host:custom-devices'), // keyboards added by hand: { devices, problems, file }
  openCustomDevices: () => ipcRenderer.invoke('host:open-custom-devices'),
  whatsNew: () => ipcRenderer.invoke('host:whats-new'),
  whatsNewSeen: () => ipcRenderer.send('host:whats-new-seen'),
  openSupport: (id) => ipcRenderer.invoke('host:open-support', String(id)),
  listBackgrounds: () => ipcRenderer.invoke('host:list-backgrounds'),
  bgImageData: (name) => ipcRenderer.invoke('host:bg-image-data', String(name || '')), // a preset picture as a data: address, for the GPU glass (a file: picture is another origin to WebGL)
  bgVideoBase,
  pickBackground: () => ipcRenderer.invoke('host:pick-bg'), // one dialog for a picture, a video or a GIF
  saveBackgroundPicture: (bytes) => ipcRenderer.invoke('host:save-bg-picture', bytes), // a shrunk picture -> kept as a file for the recently used list
  readBackgroundPicture: (name) => ipcRenderer.invoke('host:read-bg-picture', String(name || '')),
  tidyBackgroundVideo: (keep) => ipcRenderer.invoke('host:tidy-bg-video', Array.isArray(keep) ? keep.map(String) : String(keep || '')), // delete the kept files except these
  loadMemory: () => ipcRenderer.sendSync('host:mem-load'),
  setMemory: (key, value) => ipcRenderer.send('host:mem-set', key, value),
  removeMemory: (key) => ipcRenderer.send('host:mem-remove', key),
  winControl: (action) => ipcRenderer.send('host:win-control', action),
  setTheme: (pref) => ipcRenderer.send('host:theme', pref),
  winState: () => ipcRenderer.invoke('host:win-state'),
  shown: () => ipcRenderer.invoke('host:shown'),
  onShown: (cb) => {
    const fn = (_e, shown) => cb(!!shown);
    ipcRenderer.on('host:shown', fn);
    return () => ipcRenderer.removeListener('host:shown', fn);
  },
  onWinState: (cb) => {
    const fn = (_e, state) => cb(state);
    ipcRenderer.on('host:win-state', fn);
    return () => ipcRenderer.removeListener('host:win-state', fn);
  },
  frost: { supported: frostSupported, set: (on) => ipcRenderer.send('host:frost', !!on) },
  onPower: (cb) => {
    const fn = (_e, kind) => cb(kind);
    ipcRenderer.on('host:power', fn);
    return () => ipcRenderer.removeListener('host:power', fn);
  },
  bluetoothBattery: (pattern) => ipcRenderer.invoke('host:bt-battery', pattern),
  idleSeconds: () => ipcRenderer.invoke('host:idle'),
  setTray: (text) => ipcRenderer.send('host:tray', text),
  notify: (title, body) => ipcRenderer.send('host:notify', { title, body }),
  // What the system media session is playing, with its cover (Windows). start() begins reading it; onTrack gets null when nothing plays.
  nowPlaying: {
    start: () => ipcRenderer.invoke('np:start'),
    stop: () => ipcRenderer.invoke('np:stop'),
    current: () => ipcRenderer.invoke('np:current'),
    onTrack: (cb) => {
      const fn = (_e, info) => cb(info);
      ipcRenderer.on('np:track', fn);
      return () => ipcRenderer.removeListener('np:track', fn);
    },
  },
  // Traffic recorder (main.js writes the file; src/js/capture.js sends it records).
  capture: {
    append: (records) => ipcRenderer.send('capture:append', records),
    status: () => ipcRenderer.invoke('capture:status'),
    set: (patch) => ipcRenderer.invoke('capture:set', patch),
    tail: (n) => ipcRenderer.invoke('capture:tail', n),
    openFolder: () => ipcRenderer.invoke('capture:open-folder'),
    saveCopy: () => ipcRenderer.invoke('capture:save-copy'),
    clearOld: () => ipcRenderer.invoke('capture:clear-old'),
    openOfficial: () => ipcRenderer.invoke('capture:official-open'),
    closeOfficial: () => ipcRenderer.send('capture:official-close'),
    onOfficialState: (cb) => {
      const fn = (_e, state) => cb(state);
      ipcRenderer.on('capture:official-state', fn);
      return () => ipcRenderer.removeListener('capture:official-state', fn);
    },
  },
  saveFile: (name, text, opts) => ipcRenderer.invoke('host:save-file', opts && opts.base64 ? { name, base64: String(text) } : { name, text }),
  openFile: () => ipcRenderer.invoke('host:open-file'),
  update: {
    info: () => ipcRenderer.invoke('update:info'),
    pending: () => ipcRenderer.invoke('update:pending'),
    latest: () => ipcRenderer.invoke('update:latest'),
    check: () => ipcRenderer.invoke('update:check'),
    start: () => ipcRenderer.invoke('update:start'),
    install: () => ipcRenderer.invoke('update:install'),
    cancel: () => ipcRenderer.send('update:cancel'),
    dismiss: () => ipcRenderer.send('update:dismiss'),
    onBadge: (cb) => ipcRenderer.on('update:badge', (_e, info) => cb(info)),
    onAvailable: (cb) => ipcRenderer.on('update:available', (_e, info) => cb(info)),
    onProgress: (cb) => ipcRenderer.on('update:progress', (_e, p) => cb(p)),
    onState: (cb) => ipcRenderer.on('update:state', (_e, s) => cb(s)),
  },
});
