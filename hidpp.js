'use strict';
// Minimal HID++ 2.0 transport over WebHID.
// Report 0x10 = short (6 data bytes), 0x11 = long (19 data bytes), 0x12 = very long.
// Data layout (WebHID strips the report id): [deviceIndex, featureIndex, (function<<4)|swId, params...]

const LOGI_VID = 0x046d;
const RID_SHORT = 0x10, RID_LONG = 0x11, RID_VLONG = 0x12;
const LEN = { [RID_SHORT]: 6, [RID_LONG]: 19, [RID_VLONG]: 63 };

const HIDPP20_ERRORS = { 0: 'NoError', 1: 'Unknown', 2: 'InvalidArgument', 3: 'OutOfRange', 4: 'HWError',
  5: 'LogitechInternal', 6: 'InvalidFeatureIndex', 7: 'InvalidFunctionID', 8: 'Busy', 9: 'Unsupported' };
const HIDPP10_ERRORS = { 1: 'InvalidSubID', 2: 'InvalidAddress', 3: 'InvalidValue', 4: 'ConnectFail',
  5: 'TooManyDevices', 6: 'AlreadyExists', 7: 'Busy', 8: 'UnknownDevice', 9: 'ResourceError',
  10: 'RequestUnavailable', 11: 'InvalidParamValue', 12: 'WrongPinCode' };

const hex = (n, w = 2) => n.toString(16).toUpperCase().padStart(w, '0');
const hexBytes = (arr) => Array.from(arr, (b) => hex(b)).join(' ');
const parseHexBytes = (s) => (s.trim() ? s.trim().split(/[\s,]+/).map((x) => {
  const v = parseInt(x.replace(/^0x/i, ''), 16);
  if (Number.isNaN(v) || v < 0 || v > 255) throw new Error(`Bad byte "${x}"`);
  return v;
}) : []);

class HidppError extends Error {
  constructor(msg, code) { super(msg); this.code = code; }
}

class Hidpp {
  constructor(device, log) {
    this.device = device;
    this.log = log || (() => {});
    this.devIdx = 0xff;
    this.swId = 1;
    this.pending = [];
    this.featureIndex = new Map(); // featureId -> index
    this.notificationHandlers = [];
    this.queue = Promise.resolve();
    this._onReport = this._onReport.bind(this);
    const outIds = new Set();
    for (const c of device.collections) for (const r of c.outputReports || []) outIds.add(r.reportId);
    this.outIds = outIds;
  }

  get supportsHidpp() { return this.outIds.has(RID_LONG) || this.outIds.has(RID_SHORT); }

  async open() {
    if (!this.device.opened) await this.device.open();
    this.device.addEventListener('inputreport', this._onReport);
  }

  async close() {
    this.device.removeEventListener('inputreport', this._onReport);
    for (const p of this.pending) { clearTimeout(p.timer); p.reject(new Error('Device closed')); }
    this.pending = [];
    if (this.device.opened) await this.device.close();
  }

  _nextSwId() { this.swId = (this.swId % 15) + 1; return this.swId; } // 1..15 (0 = device notifications)

  _onReport(e) {
    if (!LEN[e.reportId]) return;
    const d = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength).slice();
    this.log('rx', e.reportId, d);
    const [dev, feat, fsw] = d;
    if (feat === 0xff) { // HID++ 2.0 error: [dev, FF, featIdx, fsw, code]
      const p = this._find(dev, d[2], d[3]);
      if (p) this._settle(p, null, new HidppError(
        `HID++ 2.0 error ${HIDPP20_ERRORS[d[4]] || hex(d[4])} (feature idx 0x${hex(d[2])}, fn ${d[3] >> 4})`, d[4]));
      return;
    }
    if (feat === 0x8f) { // HID++ 1.0 error: [dev, 8F, subId, addr, code]
      const p = this._find(dev, d[2], d[3]);
      if (p) this._settle(p, null, new HidppError(`HID++ 1.0 error ${HIDPP10_ERRORS[d[4]] || hex(d[4])}`, d[4]));
      return;
    }
    const p = this._find(dev, feat, fsw);
    if (p) this._settle(p, d.slice(3));
    else for (const h of this.notificationHandlers) h(d);
  }

  _find(dev, feat, fsw) { return this.pending.find((p) => p.dev === dev && p.feat === feat && p.fsw === fsw); }

  _settle(p, data, err) {
    clearTimeout(p.timer);
    const i = this.pending.indexOf(p);
    if (i >= 0) this.pending.splice(i, 1);
    err ? p.reject(err) : p.resolve(data);
  }

  // Low-level request; serialized so replies never interleave.
  request(featIdx, fn, params = [], opts = {}) {
    // Safety: refuse any command to a factory/service feature (see PROTECTED_FEATURES in features.js).
    // Every command the app sends goes through here, so this is the single place it is enforced.
    if (featIdx && typeof PROTECTED_FEATURES !== 'undefined') {
      for (const id of PROTECTED_FEATURES) {
        if (this.featureIndex.get(id) === featIdx) {
          return Promise.reject(new Error(`Blocked: feature 0x${hex(id, 4)} is a protected factory/service feature`));
        }
      }
    }
    const run = () => this._request(featIdx, fn, params, opts);
    const r = this.queue.then(run, run);
    this.queue = r.catch(() => {});
    return r;
  }

  _request(featIdx, fn, params, { timeout = 1500, devIdx = this.devIdx } = {}) {
    let rid = this.outIds.has(RID_LONG) ? RID_LONG : RID_SHORT;
    if (params.length > LEN[rid] - 3) {
      if (this.outIds.has(RID_VLONG) && params.length <= LEN[RID_VLONG] - 3) rid = RID_VLONG;
      else return Promise.reject(new Error(`Too many params (${params.length})`));
    }
    const fsw = ((fn & 0x0f) << 4) | this._nextSwId();
    const buf = new Uint8Array(LEN[rid]);
    buf[0] = devIdx; buf[1] = featIdx; buf[2] = fsw; buf.set(params, 3);
    return new Promise((resolve, reject) => {
      const p = { dev: devIdx, feat: featIdx, fsw, resolve, reject };
      p.timer = setTimeout(() => this._settle(p, null, new Error(`Timeout (feature idx 0x${hex(featIdx)}, fn ${fn})`)), timeout);
      this.pending.push(p);
      this.log('tx', rid, buf);
      this.device.sendReport(rid, buf).catch((err) => this._settle(p, null, err));
    });
  }

  async ping(devIdx) {
    const r = await this.request(0x00, 0x1, [0, 0, 0x5a], { devIdx, timeout: 1000 });
    return { major: r[0], minor: r[1] };
  }

  // Wired mouse answers at 0xFF; through a receiver the mouse is at 1..6 and the receiver (HID++ 1.0) at 0xFF.
  async detectDeviceIndex(preferReceiverSlots) {
    const order = preferReceiverSlots ? [1, 2, 3, 4, 5, 6, 0xff] : [0xff, 1, 2, 3, 4, 5, 6];
    for (const idx of order) {
      try {
        const v = await this.ping(idx);
        if (v.major >= 2) { this.devIdx = idx; return { idx, ...v }; }
      } catch (_) { /* try next */ }
    }
    throw new Error('No HID++ 2.0 device answered. Is the mouse switched on / awake? Move it and retry.');
  }

  async getFeatureIndex(featureId) {
    if (featureId === 0x0000) return 0;
    if (this.featureIndex.has(featureId)) return this.featureIndex.get(featureId);
    const r = await this.request(0x00, 0x0, [featureId >> 8, featureId & 0xff]);
    const idx = r[0] || null;
    if (idx) this.featureIndex.set(featureId, idx);
    return idx;
  }

  async enumerateFeatures() {
    const fs = await this.getFeatureIndex(0x0001);
    if (!fs) throw new Error('Device has no Feature Set (0x0001) feature');
    const count = (await this.request(fs, 0x0))[0];
    const list = [{ index: 0, id: 0x0000, type: 0, version: 0 }];
    for (let i = 1; i <= count; i++) {
      const r = await this.request(fs, 0x1, [i]);
      const id = (r[0] << 8) | r[1];
      list.push({ index: i, id, type: r[2], version: r[3] });
      this.featureIndex.set(id, i);
    }
    return list;
  }

  async call(featureId, fn, params = [], opts) {
    const idx = await this.getFeatureIndex(featureId);
    if (!idx && featureId !== 0) throw new Error(`Feature 0x${hex(featureId, 4)} not supported`);
    return this.request(idx, fn, params, opts);
  }
}
