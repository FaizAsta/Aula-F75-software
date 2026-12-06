'use strict';

/*
 * A stand-in for the page's global object with a WebHID of its own: a HIDDevice class (the thing hid-tap.js patches), navigator.hid with
 * requestDevice and plug events, and a document whose listeners the test can fire. Unlike fake-hid.js (which stands in for the whole
 * keyboard), this one is only the browser side, so the tap can be tested on it directly.
 */

class FakeHIDDevice {
  constructor(spec = {}) {
    this.vendorId = spec.vendorId ?? 0x3554;
    this.productId = spec.productId ?? 0xfa09;
    this.productName = spec.productName ?? 'AULA F75';
    this.collections = spec.collections ?? [{ usagePage: 0xff02, usage: 0x02, inputReports: [{ reportId: 0x13, items: [{ reportSize: 8, reportCount: 19 }] }], outputReports: [{ reportId: 0x13, items: [{ reportSize: 8, reportCount: 19 }] }], featureReports: [] }];
    this.opened = false;
    this.sent = []; // [kind, reportId, Uint8Array]
    this.feature = spec.feature || [];
    this.failSend = false;
    this._l = new Set();
    this.opens = 0;
    this.closes = 0;
  }
  addEventListener(type, fn) {
    if (type === 'inputreport') this._l.add(fn);
  }
  removeEventListener(type, fn) {
    if (type === 'inputreport') this._l.delete(fn);
  }
  async open() {
    if (this.opened) throw new DOMException('The device is already open.', 'InvalidStateError');
    this.opened = true;
    this.opens++;
  }
  async close() {
    this.opened = false;
    this.closes++;
  }
  async sendReport(id, data) {
    if (!this.opened || this.failSend) throw new DOMException('Failed to write the report.', 'NotAllowedError');
    this.sent.push(['out', id, Uint8Array.from(new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength))]);
  }
  async sendFeatureReport(id, data) {
    if (!this.opened) throw new DOMException('Failed to write the report.', 'NotAllowedError');
    this.sent.push(['feature', id, Uint8Array.from(new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength))]);
  }
  async receiveFeatureReport(id) {
    if (!this.opened) throw new DOMException('Failed to receive the report.', 'NotAllowedError');
    return new DataView(Uint8Array.from(this.feature).buffer);
  }
  /** The keyboard says something. */
  say(id, bytes) {
    for (const fn of [...this._l]) fn({ type: 'inputreport', reportId: id, data: new DataView(Uint8Array.from(bytes).buffer) });
  }
}

function makeRoot({ devices = [] } = {}) {
  class HIDDevice extends FakeHIDDevice {} // its own class, so patching one root's prototype never touches another's
  const hidListeners = {};
  const docListeners = {};
  const root = {
    HIDDevice,
    performance: { now: () => Date.now() },
    navigator: {
      hid: {
        devices,
        requestResult: devices,
        async getDevices() {
          return this.devices;
        },
        async requestDevice() {
          return this.requestResult;
        },
        addEventListener(type, fn) {
          (hidListeners[type] ||= new Set()).add(fn);
        },
        removeEventListener(type, fn) {
          (hidListeners[type] || new Set()).delete(fn);
        },
      },
    },
    document: {
      addEventListener(type, fn) {
        (docListeners[type] ||= new Set()).add(fn);
      },
      removeEventListener(type, fn) {
        (docListeners[type] || new Set()).delete(fn);
      },
    },
    fireHid: (type, e) => [...(hidListeners[type] || [])].forEach((fn) => fn(e)),
    fireDoc: (type, e) => [...(docListeners[type] || [])].forEach((fn) => fn(e)),
    docListenerCount: () => Object.values(docListeners).reduce((n, s) => n + s.size, 0),
    hidListenerCount: () => Object.values(hidListeners).reduce((n, s) => n + s.size, 0),
  };
  return root;
}

module.exports = { FakeHIDDevice, makeRoot };
