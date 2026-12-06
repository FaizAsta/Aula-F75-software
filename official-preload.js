'use strict';

/*
 * Runs in the official driver's window (see official-driver.js) before any script of the page. It puts the HID tap
 * (src/js/hid-tap.js) into the page's own world, so it sees every report the page sends to the keyboard, and hands it a function
 * that passes each record to the main process. Nothing is exposed on the page's window: the function is held only by the tap's closure.
 */

const { contextBridge, ipcRenderer } = require('electron');

try {
  // The text of the tap's install function, from the main process (a sandboxed preload cannot require a file of the app).
  const source = ipcRenderer.sendSync('capture:hook-source');
  if (source) {
    const install = new Function(`return (${source});`)();
    contextBridge.executeInMainWorld({
      func: install,
      args: [(rec) => ipcRenderer.send('capture:official-record', rec), { src: 'official', clicks: true, requests: true, plain: true }],
    });
  }
} catch (err) {
  ipcRenderer.send('capture:official-record', { k: 'note', x: `the recorder could not be put into the page: ${(err && err.message) || err}` });
}
