'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined) e.append(k.nodeType ? k : String(k));
  return e;
};
const icon = (id) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.innerHTML = `<use href="#${id}"/>`; return s; };

let hp = null;
let features = [];
let diag = {};
const logBuf = [];
const has = (id) => hp && hp.featureIndex.has(id);
const errText = (e) => (e && e.message ? e.message : String(e));

// ---------------- feedback ----------------
function toast(text, kind = 'ok') {
  const t = el('div', { class: `toast ${kind}` }, icon(kind === 'ok' ? 'i-check' : 'i-alert'), el('div', {}, text));
  const box = $('#toasts');
  box.append(t);
  while (box.childElementCount > 3) box.firstChild.remove();
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 250); }, kind === 'ok' ? 2600 : 6000);
}
function status(text, kind = '') { const s = $('#status'); s.textContent = text; s.className = `hint ${kind}`; }
const userErr = (m) => Object.assign(new Error(m), { user: true }); // message is already meant for people
const friendlyError = (e) => {
  if (e && e.user) return e.message;
  const t = errText(e);
  if (/Timeout/.test(t)) return 'The mouse didn’t answer. Move it to wake it up and try again.';
  const code = (t.match(/error (\w+)/) || [])[1] || t;
  return `The mouse refused this change (${code}). If this keeps happening, use Support → Export diagnostics and share the file.`;
};

// Apply a change; if the mouse refuses (or ignores it) while using its saved profile,
// switch to live mode and retry once. verify() returns true when the change took effect.
async function applyLive(label, doSet, verify) {
  diag.errors ||= [];
  const attempt = async () => { await doSet(); return verify(); };
  let ok = false, err = null;
  try { ok = await attempt(); } catch (e) { err = e; }
  if (!ok && memory && memory.mode === 1) {
    diag.errors.push({ label, mode: 'onboard', error: err ? errText(err) : 'ignored (readback unchanged)' });
    if (!confirm(`The mouse only accepts this ${label.startsWith('rate') ? 'polling rate' : 'sensitivity'} change in “Live from this page” mode.\n\n` +
        'In that mode the mouse stops using its saved profile, so your click settings (actuation point, rapid trigger, haptics) are not active ' +
        'until you switch back to “Saved on mouse”.\n\nSwitch to live mode and apply the change?')) {
      throw userErr('Not changed: the mouse is using its saved profile');
    }
    await memory.set(2);
    toast('Switched to “Live from this page”. Use Memory mode → “Saved on mouse” to get your click settings back');
    err = null;
    try { ok = await attempt(); } catch (e) { err = e; }
  }
  if (err || !ok) diag.errors.push({ label, mode: memory ? (memory.mode === 1 ? 'onboard' : 'live') : 'n/a', error: err ? errText(err) : 'ignored (readback unchanged)' });
  if (err) throw err;
  return ok;
}

function logLine(dir, rid, bytes) {
  const line = `${new Date().toISOString().slice(11, 23)} ${dir === 'tx' ? '→' : '←'} ${hex(rid)} ${hexBytes(bytes)}`;
  logBuf.push(line);
  if (logBuf.length > 3000) logBuf.shift(); // kept in memory only; included if you choose Export diagnostics
}

// ---------------- navigation ----------------
function showPage(name) {
  $$('#nav button').forEach((b) => b.classList.toggle('active', b.dataset.page === name));
  $$('.page').forEach((p) => p.classList.toggle('active', p.dataset.page === name));
  if (name === 'clicks') monitorStart(); else monitorStop();
}

// ---------------- connection ----------------
const HID_FILTERS = [{ vendorId: LOGI_VID, usagePage: 0xff00 }, { vendorId: LOGI_VID, usagePage: 0xff43 }];
// Remember which mouse sits behind each receiver/cable (only the name, in this browser), so the
// page can say "Connect PRO X2 SUPERSTRIKE" and reconnect without the browser's device popup.
const KNOWN_KEY = 'logi-web-known-devices';
const devKey = (d) => `${hex(d.vendorId, 4)}:${hex(d.productId, 4)}`;
const knownDevices = () => { try { return JSON.parse(localStorage.getItem(KNOWN_KEY) || '{}'); } catch (_) { return {}; } };
const isReceiver = (d) => /receiver/i.test(d.productName);
const viaText = (d) => (isReceiver(d) ? 'wireless receiver' : 'USB cable');

// Devices this page was already allowed to use, that we know the mouse name for.
async function rememberedDevices() {
  if (!('hid' in navigator) || !navigator.hid.getDevices) return [];
  const known = knownDevices();
  return (await navigator.hid.getDevices()).filter((d) => d.vendorId === LOGI_VID && known[devKey(d)]);
}

async function paintConnectButton() {
  const btn = $('#connectBtn');
  if (!btn || hp) return;
  let ds = [];
  try { ds = await rememberedDevices(); } catch (_) {}
  const k = ds.length ? knownDevices()[devKey(ds[0])] : null;
  btn.textContent = k ? `Connect ${k.name}` : 'Connect mouse';
  $('#chooseOther').classList.toggle('hidden', !k);
}

async function connect(chooseNew = false) {
  if (!('hid' in navigator)) { status('This browser can’t talk to USB devices. Please use Chrome or Edge on a computer.', 'err'); return; }
  const btn = $('#connectBtn');
  try {
    if (hp) await disconnect();
    let devices = chooseNew ? [] : await rememberedDevices();
    if (devices.length) devices = devices.filter((d) => devKey(d) === devKey(devices[0])); // one receiver/mouse
    else devices = await navigator.hid.requestDevice({ filters: HID_FILTERS });
    devices = devices.filter((d) => d.vendorId === LOGI_VID);
    const candidates = devices.map((d) => new Hidpp(d, logLine)).filter((h) => h.supportsHidpp);
    if (!candidates.length) { status('No mouse selected. Click Connect and pick it from the list.', 'err'); return; }
    candidates.sort((a, b) => (b.outIds.has(RID_LONG) ? 1 : 0) - (a.outIds.has(RID_LONG) ? 1 : 0));
    hp = candidates[0];
    const known = knownDevices()[devKey(hp.device)];
    btn.disabled = true; btn.textContent = 'Connecting…';
    status(known ? `Connecting to ${known.name} through the ${viaText(hp.device)}. Move it if it’s asleep.`
      : 'Talking to your mouse. Move it if it’s asleep.');
    await hp.open();
    hp.notificationHandlers.push((d) => logLine('note', 0, d));

    const proto = await hp.detectDeviceIndex(isReceiver(hp.device));
    diag = { protocol: proto, info: {}, panels: {} };
    await loadAll();
    const name = diag.info.name || hp.device.productName;
    try { localStorage.setItem(KNOWN_KEY, JSON.stringify({ ...knownDevices(), [devKey(hp.device)]: { name } })); } catch (_) {}
    $('#landing').classList.add('hidden');
    $('#app').classList.remove('hidden');
    showPage('dpi');
    toast(`Connected to ${name} through the ${viaText(hp.device)}`);
  } catch (e) {
    status(/No HID\+\+/.test(errText(e)) ? 'Found the wireless receiver, but the mouse didn’t answer. Switch it on, move it, and try again.' : `Couldn’t connect: ${errText(e)}`, 'err');
    if (hp) { try { await hp.close(); } catch (_) {} hp = null; }
  } finally {
    btn.disabled = false;
    if (!hp) paintConnectButton(); else btn.textContent = 'Connect mouse';
  }
}

async function disconnect(lost) {
  monitorStop();
  if (hp) { try { await hp.close(); } catch (_) {} }
  hp = null; features = [];
  $('#app').classList.add('hidden');
  $('#landing').classList.remove('hidden');
  status(lost ? 'The mouse was disconnected.' : 'Disconnected.', lost ? 'err' : '');
  paintConnectButton();
}

async function loadAll() {
  features = await hp.enumerateFeatures();
  diag.features = features.map((f) => ({ index: f.index, id: `0x${hex(f.id, 4)}`, name: featureName(f.id), version: f.version, type: f.type }));
  await loadInfo();
  await guarded('Sensitivity', setupDpi);
  await guarded('Polling rate', setupRate);
  await guarded('Memory mode', setupOnboard);
  await guarded('Clicks', setupAnalog);
}

async function guarded(label, fn) {
  try { await fn(); } catch (e) { toast(`${label}: couldn’t read the setting (${errText(e)})`, 'err'); }
}

// ---------------- device info ----------------
async function loadInfo() {
  const info = { product: hp.device.productName, pid: hex(hp.device.productId, 4) };
  try {
    if (has(0x0005)) {
      const len = (await hp.call(0x0005, 0))[0];
      let name = '';
      while (name.length < len) {
        const r = await hp.call(0x0005, 1, [name.length]);
        let chunk = '';
        for (const b of r) { if (!b) break; chunk += String.fromCharCode(b); }
        if (!chunk) break;
        name += chunk.slice(0, len - name.length);
      }
      info.name = name;
      const t = (await hp.call(0x0005, 2))[0];
      info.type = DEVICE_TYPES[t] || `type ${t}`;
    }
  } catch (e) { info.nameError = errText(e); }
  try {
    if (has(0x0003)) {
      const r0 = await hp.call(0x0003, 0);
      info.unitId = hexBytes(r0.slice(1, 5)).replace(/ /g, '');
      info.modelId = hexBytes(r0.slice(7, 13)).replace(/ /g, '');
      info.firmware = [];
      for (let i = 0; i < r0[0]; i++) {
        const r = await hp.call(0x0003, 1, [i]);
        const prefix = String.fromCharCode(r[1], r[2], r[3]).replace(/\0/g, '');
        info.firmware.push(`${FW_TYPES[r[0]] || `type ${r[0]}`}: ${prefix}${hex(r[4])}.${hex(r[5])}.B${hex((r[6] << 8) | r[7], 4)}`);
      }
    }
  } catch (e) { info.fwError = errText(e); }
  diag.info = info;

  const wireless = /receiver/i.test(info.product);
  $('#devName').textContent = info.name || info.product;
  const ct = $('#connType');
  ct.innerHTML = '';
  ct.append(icon(wireless ? 'i-wifi' : 'i-usb'), wireless ? 'Wireless' : 'Wired');
  await refreshBattery();

  const box = $('#advInfo');
  box.innerHTML = '';
  const row = (k, v) => v !== undefined && box.append(el('div', { class: 'k' }, k), el('div', {}, v));
  row('Connected through', `${wireless ? 'Wireless receiver' : 'USB cable'} (${info.product} · PID ${info.pid} · device index 0x${hex(hp.devIdx)})`);
  row('Protocol', `HID++ ${diag.protocol.major}.${diag.protocol.minor}`);
  row('Unit ID', info.unitId);
  row('Model ID', info.modelId);
  if (info.firmware) row('Firmware', el('div', {}, info.firmware.map((f) => el('div', {}, f))));
}

async function refreshBattery() {
  const info = diag.info;
  let pct = null, charging = false;
  try {
    if (has(0x1004)) { const r = await hp.call(0x1004, 1); pct = r[0]; charging = r[2] === 1 || r[2] === 2; }
    else if (has(0x1000)) pct = (await hp.call(0x1000, 0))[0];
  } catch (e) { info.batteryError = errText(e); }
  if (pct === null) { $('#battery').classList.add('hidden'); return; }
  info.battery = `${pct}%${charging ? ' charging' : ''}`;
  $('#battery').classList.remove('hidden');
  $('#batFill').style.width = `${pct}%`;
  $('#batFill').parentElement.classList.toggle('low', pct <= 15);
  $('#batText').textContent = `${pct}%${charging ? ' ⚡' : ''}`;
}


// ---------------- DPI ----------------
// Logitech DPI list: big-endian u16 values; 0xE000|step means "range from previous value to next value in steps".
function parseDpiItems(bytes) {
  const items = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const v = (bytes[i] << 8) | bytes[i + 1];
    if (!v) return { items, done: true };
    items.push(v);
  }
  return { items, done: false };
}
// Ranges can be chained: 100, step 1, 200, step 2, 500 … means 100–200 by 1, then 200–500 by 2, etc.
function buildDpiSpec(items) {
  const list = [], ranges = [];
  for (let i = 0; i < items.length; i++) {
    const v = items[i];
    if (v >> 13 === 7) {
      const step = v & 0x1fff, first = list.pop(), last = items[i + 1];
      if (!step || first === undefined || !last || last >> 13 === 7 || last <= first) return null;
      ranges.push({ min: first, max: last, step });
      list.push(last); // the end of this range may start the next one
      i++;
    } else list.push(v);
  }
  // Drop values that are just range endpoints.
  for (let i = list.length - 1; i >= 0; i--) if (ranges.some((r) => r.min === list[i] || r.max === list[i])) list.splice(i, 1);
  const all = [...list, ...ranges.flatMap((r) => [r.min, r.max])];
  if (all.length < 2 || all.some((v) => v < 50 || v > 100000)) return null;
  return { min: Math.min(...all), max: Math.max(...all), list: list.sort((a, b) => a - b), ranges };
}
function snapDpi(spec, v) {
  v = Math.min(spec.max, Math.max(spec.min, Math.round(v)));
  const cands = [...spec.list];
  for (const r of spec.ranges) {
    if (v >= r.min && v <= r.max) cands.push(r.min + Math.round((v - r.min) / r.step) * r.step);
    else cands.push(r.min, r.max);
  }
  return cands.reduce((best, c) => (Math.abs(c - v) < Math.abs(best - v) ? c : best), cands[0]);
}

// Feature 0x2202 (Extended adjustable DPI), as seen on PRO X2 SUPERSTRIKE:
//   fn5 get(sensor) -> [sensor, X(2), Y(2), defaultX(2), defaultY(2), LOD]
//   fn6 set(sensor, X(2), Y(2), LOD)
async function extDpiDriver() {
  const caps = await hp.call(0x2202, 1, [0]);
  const pages = [];
  const page = async (p) => (pages[p] ||= await hp.call(0x2202, 2, [0, 0, p]));
  let spec = null, skipUsed = null;
  for (const skip of [3, 1, 2]) {
    let bytes = [];
    for (let p = 0; p < 8; p++) {
      bytes = bytes.concat(Array.from((await page(p)).slice(skip)));
      const parsed = parseDpiItems(bytes);
      if (parsed.done) { spec = buildDpiSpec(parsed.items); break; }
    }
    if (spec) { skipUsed = skip; break; }
  }
  diag.panels.dpi = { feature: '0x2202', caps: hexBytes(caps), listPages: pages.filter(Boolean).map(hexBytes), skipUsed };
  if (!spec) spec = { min: 100, max: 44000, list: [], ranges: [{ min: 100, max: 44000, step: 50 }], unconfirmed: true };
  diag.panels.dpi.spec = spec;
  return {
    spec,
    hasLod: true,
    async get() {
      const r = await hp.call(0x2202, 5, [0]);
      return { x: (r[1] << 8) | r[2], y: (r[3] << 8) | r[4], def: (r[5] << 8) | r[6], lod: r[9] };
    },
    async set(x, y, lod) { await hp.call(0x2202, 6, [0, x >> 8, x & 0xff, y >> 8, y & 0xff, lod]); },
  };
}

// Feature 0x2201 (Adjustable DPI), older mice.
async function basicDpiDriver() {
  const rl = await hp.call(0x2201, 1, [0]);
  const spec = buildDpiSpec(parseDpiItems(rl.slice(1)).items);
  diag.panels.dpi = { feature: '0x2201', list: hexBytes(rl), spec };
  if (!spec) throw new Error('Could not read the DPI range');
  return {
    spec,
    hasLod: false,
    async get() { const r = await hp.call(0x2201, 2, [0]); const x = (r[1] << 8) | r[2]; return { x, y: x, def: (r[3] << 8) | r[4] }; },
    async set(x) { await hp.call(0x2201, 3, [0, x >> 8, x & 0xff]); },
  };
}

async function setupDpi() {
  if (!has(0x2202) && !has(0x2201)) return;
  const drv = has(0x2202) ? await extDpiDriver() : await basicDpiDriver();
  const { spec } = drv;
  let state = await drv.get();
  diag.panels.dpi.current = state;

  const slider = $('#dpiSlider'), input = $('#dpiInput');
  const step = spec.ranges.length ? Math.min(...spec.ranges.map((r) => r.step)) : 1;
  Object.assign(slider, { min: spec.min, max: spec.max, step });
  Object.assign(input, { min: spec.min, max: spec.max, step });
  $('#dpiMinLbl').textContent = spec.min.toLocaleString();
  $('#dpiMaxLbl').textContent = spec.max.toLocaleString();

  // Slider is logarithmic-feeling: map 0..1000 so low DPI values get more room.
  const toPos = (v) => Math.round(1000 * Math.log(v / spec.min) / Math.log(spec.max / spec.min));
  const fromPos = (p) => spec.min * Math.pow(spec.max / spec.min, p / 1000);
  Object.assign(slider, { min: 0, max: 1000, step: 1 });
  const paintSlider = (v) => { const p = toPos(v); slider.value = p; slider.style.setProperty('--fill', `${p / 10}%`); };

  const presetsBox = $('#dpiPresets');
  presetsBox.innerHTML = '';
  const presets = [400, 800, 1200, 1600, 2400, 3200, 6400].filter((v) => v >= spec.min && v <= spec.max);
  for (const v of presets) presetsBox.append(el('button', { 'data-v': v, onclick: () => apply(v) }, v.toLocaleString()));

  const show = () => {
    input.value = state.x;
    paintSlider(state.x);
    presetsBox.querySelectorAll('button').forEach((b) => b.classList.toggle('active', +b.dataset.v === state.x));
    renderLod();
  };

  let busy = Promise.resolve();
  const LOD_NAME = { 1: 'Low', 2: 'Medium', 3: 'High' };

  // "Saved on mouse" mode: apply the change to the mouse live straight away (≈10 ms, so it feels
  // instant), then store it in the profile in the background. Quick successive changes share one save.
  let saveTimer = null, savedBase = null; // savedBase = DPI the profile stage held before unsaved changes
  const applySaved = (x, wantLod, quiet) => {
    const prev = state;
    if (savedBase === null) savedBase = prev.x;
    state = { ...state, x, y: x, lod: wantLod };
    diag.panels.dpi.current = state;
    show();
    if (!quiet) toast(wantLod !== prev.lod ? `Lift-off distance set to ${LOD_NAME[wantLod] ?? wantLod}` : `Sensitivity set to ${x.toLocaleString()} DPI`);
    busy = busy.then(() => drv.set(x, x, wantLod).catch(() => { /* the profile save below applies it anyway */ }));
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveToProfile, 350);
    return busy;
  };
  const saveToProfile = () => {
    const base = savedBase, want = { x: state.x, lod: state.lod };
    savedBase = null;
    busy = busy.then(async () => {
      try {
        // The stage that held the old DPI (or the start-up stage) gets the new DPI and becomes the start-up stage.
        await profileWrite('dpi', (b) => {
          let k = b[2];
          if (stageX(b, k) !== base) { const m = [...Array(P_STAGE_COUNT).keys()].find((i) => stageX(b, i) === base); if (m !== undefined) k = m; }
          const o = P_STAGE + 5 * k;
          b[o] = want.x & 0xff; b[o + 1] = want.x >> 8; b[o + 2] = want.x & 0xff; b[o + 3] = want.x >> 8;
          b[2] = k;
          for (let i = 0; i < P_STAGE_COUNT; i++) b[P_STAGE + 5 * i + 4] = want.lod; // lift-off is one setting for every stage
        }, async () => { const g = await drv.get(); return g.x === want.x && g.lod === want.lod; });
      } catch (e) {
        toast(friendlyError(e), 'err');
        try { state = await drv.get(); diag.panels.dpi.current = state; } catch (_) {}
        show();
      }
    });
  };

  const apply = (wantX, wantLod = state.lod, quiet = false) => {
    const x = snapDpi(spec, wantX);
    if (drv.hasLod && profileReady()) return applySaved(x, wantLod, quiet);
    return (busy = busy.then(async () => {
      const prev = state;
      const verify = async () => { state = await drv.get(); return state.x === x && state.lod === wantLod; };
      try {
        await applyLive('dpi', () => drv.set(x, x, wantLod), verify);
        if (state.x !== x) toast(`The mouse stayed at ${state.x} DPI. If this keeps happening, use Support → Export diagnostics and share the file.`, 'err');
        else if (!quiet) toast(wantLod !== prev.lod ? `Lift-off distance set to ${LOD_NAME[state.lod] ?? state.lod}` : `Sensitivity set to ${x.toLocaleString()} DPI`);
        diag.panels.dpi.current = state;
      } catch (e) { toast(friendlyError(e), 'err'); try { state = await drv.get(); } catch (_) {} }
      show();
    }));
  };
  slider.oninput = () => { const v = snapDpi(spec, fromPos(+slider.value)); input.value = v; slider.style.setProperty('--fill', `${slider.value / 10}%`); };
  slider.onchange = () => apply(+input.value);
  input.onchange = () => apply(+input.value);
  input.onkeydown = (e) => { if (e.key === 'Enter') input.blur(); };

  // +/- step through sensible increments; debounce so holding/clicking fast sends one command.
  let pending = null, timer = null;
  const nudge = (dir) => {
    const base = pending ?? state.x;
    const inc = base < 1000 ? 50 : base < 4000 ? 100 : 500;
    pending = snapDpi(spec, base + dir * inc);
    input.value = pending; paintSlider(pending);
    clearTimeout(timer);
    timer = setTimeout(() => { const v = pending; pending = null; apply(v); }, 450);
  };
  $('#dpiMinus').onclick = () => nudge(-1);
  $('#dpiPlus').onclick = () => nudge(1);

  // The SUPERSTRIKE rejects 0 and reports/stores 2 by default, so lift-off is 1 = Low, 2 = Medium, 3 = High.
  const LODS = [['Low', 1], ['Medium', 2], ['High', 3]];
  function renderLod() {
    if (!drv.hasLod || ![1, 2, 3].includes(state.lod)) return;
    $('#lodPanel').classList.remove('hidden');
    const box = $('#lodButtons');
    box.innerHTML = '';
    LODS.forEach(([name, v]) => box.append(el('button', { class: state.lod === v ? 'active' : '', onclick: () => apply(state.x, v) }, name)));
  }
  show();
  if (spec.unconfirmed) toast('Couldn’t read the exact DPI range. Values the mouse doesn’t support will be refused.', 'err');
}

// ---------------- Polling rate ----------------
const RATE_INFO = {
  125: ['8 ms', 'Battery saver', ''], 250: ['4 ms', '', ''], 500: ['2 ms', '', ''],
  1000: ['1 ms', 'Standard. Great for most people', 'rec'], 2000: ['0.5 ms', 'Smoother', ''],
  4000: ['0.25 ms', 'Very smooth, more CPU', 'hot'], 8000: ['0.125 ms', 'Maximum. Needs a fast PC, drains battery', 'hot'],
};
function rateCard(hz, active, onclick) {
  const [ms, desc, tag] = RATE_INFO[hz] || [`${(1000 / hz).toFixed(2)} ms`, '', ''];
  return el('button', { class: `option${active ? ' active' : ''}`, onclick },
    el('span', { class: 'tick' }, icon('i-check')),
    el('span', { class: 'big' }, `${hz.toLocaleString()} Hz`),
    el('span', { class: 'sub' }, `every ${ms}`),
    desc ? el('span', { class: `tag ${tag}` }, desc) : null);
}

let rateHandler = null;
async function setupRate() {
  const box = $('#rateButtons');
  box.innerHTML = '';
  if (has(0x8061)) {
    // 0x8061 keeps a rate per connection type (0 = wired, 1 = LIGHTSPEED wireless). The list (fn1) and
    // current rate (fn2) take that type as a parameter; the mouse announces changes as [type, rateIndex].
    const HZ = [125, 250, 500, 1000, 2000, 4000, 8000];
    const conn = /receiver/i.test(hp.device.productName) ? 1 : 0;
    const featIdx = hp.featureIndex.get(0x8061);
    let r;
    try { r = await hp.call(0x8061, 1, [conn]); } catch (_) { r = await hp.call(0x8061, 1); }
    const be = (r[0] << 8) | r[1], le = (r[1] << 8) | r[0];
    const mask = (be & ~0x7f) && !(le & ~0x7f) ? le : be;
    const readRate = async () => (await hp.call(0x8061, 2, [conn]))[0];
    let cur = await readRate();
    let announced = null;
    hp.notificationHandlers = hp.notificationHandlers.filter((h) => h !== rateHandler); // setupRate can run again
    rateHandler = (d) => {
      if (d[1] === featIdx && d[2] === 0x00 && d[3] === conn) { announced = d[4]; cur = d[4]; render(); }
    };
    hp.notificationHandlers.push(rateHandler);
    diag.panels.rate = { feature: '0x8061', conn, raw: hexBytes(r), mask, cur };
    const render = () => {
      box.innerHTML = '';
      HZ.forEach((hz, i) => {
        if (!(mask & (1 << i))) return;
        box.append(rateCard(hz, cur === i, async () => {
          let saved = false;
          try {
            if (profileReady()) {
              // Saved-on-mouse mode: byte 0 holds the wireless rate, byte 1 the wired rate.
              const was = cur; cur = i; render(); cur = was; // show the choice at once while it saves
              box.classList.add('saving');
              await profileWrite(`rate ${hz}`, (b) => { b[conn === 1 ? 0 : 1] = i; }, async () => {
                const read = await readRate();
                diag.panels.rate.lastCheck = { wanted: i, read, saved: true };
                cur = read;
                return read === i;
              });
              saved = true;
            } else {
              await applyLive(`rate ${hz}`, async () => { announced = null; await hp.call(0x8061, 3, [i]); }, async () => {
                await sleep(60); // give the change announcement time to arrive
                const read = await readRate();
                cur = announced === i ? i : read;
                diag.panels.rate.lastCheck = { wanted: i, read, announced };
                return cur === i;
              });
            }
            cur === i ? toast(`Polling rate set to ${hz.toLocaleString()} Hz${saved ? ' and saved on the mouse' : ''}`)
              : toast(`The mouse stayed at ${HZ[cur]} Hz. If this keeps happening, use Support → Export diagnostics and share the file.`, 'err');
          } catch (e) {
            toast(friendlyError(e), 'err');
            try { cur = await readRate(); } catch (_) {}
          }
          box.classList.remove('saving');
          render();
        }));
      });
    };
    render();
  } else if (has(0x8060)) {
    const mask = (await hp.call(0x8060, 0))[0];
    let cur = (await hp.call(0x8060, 1))[0];
    const render = () => {
      box.innerHTML = '';
      for (let i = 7; i >= 0; i--) {
        if (!(mask & (1 << i))) continue;
        const ms = i + 1, hz = Math.round(1000 / ms);
        box.append(rateCard(hz, cur === ms, async () => {
          try {
            await applyLive(`rate ${hz}`, () => hp.call(0x8060, 2, [ms]), async () => { cur = (await hp.call(0x8060, 1))[0]; return cur === ms; });
            toast(`Polling rate set to ${Math.round(1000 / cur)} Hz`);
          }
          catch (e) { toast(friendlyError(e), 'err'); }
          render();
        }));
      }
    };
    render();
  } else {
    box.append(el('p', { class: 'muted' }, 'This mouse doesn’t let you change the polling rate.'));
  }
}

// ---------------- Memory mode ----------------
let onboardDesc = null;
let memory = null; // { mode: 1 onboard | 2 live, set(mode) }
async function setupOnboard() {
  const box = $('#onboardButtons');
  box.innerHTML = '';
  if (!has(0x8100)) { box.append(el('p', { class: 'muted' }, 'This mouse has no onboard memory.')); return; }
  const d = await hp.call(0x8100, 0);
  onboardDesc = { memoryModel: d[0], profileFormat: d[1], macroFormat: d[2], profileCount: d[3], romProfileCount: d[4],
    buttonCount: d[5], sectorCount: d[6], sectorSize: (d[7] << 8) | d[8], mechanicalLayout: d[9], variousInfo: d[10] };
  let mode = (await hp.call(0x8100, 2))[0];
  diag.panels.onboard = { desc: onboardDesc, mode, sectors: {} };
  memory = {
    get mode() { return mode; },
    async set(m) { await hp.call(0x8100, 1, [m]); mode = (await hp.call(0x8100, 2))[0]; render(); paintClickMode(); return mode; },
  };
  let advOpen = false; // the Live option is an advanced fallback: hidden unless asked for, or unless the mouse is already in that mode
  const OPTIONS = [
    [1, 'i-chip', 'Saved on mouse', 'Recommended. The mouse uses the profile stored inside it, so your setup works on any computer without software. Changes you make here are saved into that profile.'],
    [2, 'i-pulse', 'Live from this page', 'Only if changes don’t stick in Saved mode. This page controls the mouse directly and nothing is saved. Your click settings aren’t active in this mode, and the mouse goes back to its saved profile after it turns off.'],
  ];
  const render = () => {
    box.innerHTML = '';
    const showLive = advOpen || mode === 2;
    for (const [m, ico, title, desc] of OPTIONS) {
      if (m === 2 && !showLive) continue;
      const card = el('button', { class: `option${mode === m ? ' active' : ''}`, onclick: async () => {
        try {
          await memory.set(m);
          toast(mode === 1 ? 'Using the profile saved on the mouse' : 'This page now controls the mouse live');
          if (mode === 1) { // saved profile may restore a different DPI and polling rate
            await guarded('Sensitivity', setupDpi);
            await guarded('Polling rate', setupRate);
            if (analog) await guarded('Clicks', loadAnalog);
          }
        } catch (e) { toast(friendlyError(e), 'err'); }
        render();
      } });
      const ic = icon(ico); ic.setAttribute('class', 'ico');
      card.append(el('span', { class: 'tick' }, icon('i-check')), ic, el('span', { class: 'big', style: 'font-size:17px' }, title), el('span', { class: 'desc' }, desc));
      box.append(card);
    }
    const adv = $('#memoryAdv'); adv.innerHTML = '';
    if (mode === 2) adv.append(el('p', { class: 'footnote' }, 'Your mouse is in live mode right now, so your saved settings and click settings aren’t being used. Choose ', el('b', {}, 'Saved on mouse'), ' to go back.'));
    else adv.append(el('button', { class: 'btn-link', onclick: () => { advOpen = !advOpen; render(); } },
      advOpen ? 'Hide the advanced option' : 'Advanced: control the mouse live without saving'));
  };
  render();
}

// ---------------- Support ----------------
function exportDiag() {
  const data = { ...diag, generated: new Date().toISOString(), userAgent: navigator.userAgent, log: logBuf.slice(-800) };
  const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })),
    download: `logi-diagnostics-${Date.now()}.json` });
  a.click();
  toast('Diagnostics file saved to your Downloads folder');
}

// ---------------- wire up ----------------
// ---------------- Clicks: SUPERSTRIKE analog buttons (actuation, rapid trigger, haptics) ----------------
// Decoded from Onboard Memory Manager snapshots (profile format 8, 255-byte sectors):
//   per analog button b (0 = left, 1 = right), base = 0x26 + 3*b
//     [base]   actuation point   = level * 4          (OMM: levels 1–10, max 40)
//     [base+1] rapid trigger     = level * 4 | enabled (OMM: levels 1–5, max 20)
//     [base+2] click haptics     = level * 4          (OMM: Off, 1–5, max 20)
//   last 2 bytes of the sector: CRC-CCITT (poly 0x1021, init 0xFFFF), big-endian, over the rest.
// 0x1B0C fn0 (capabilities): [?, buttonBitfield, levelResolution, rapidTriggerResolution, hapticsResolution, ?]
// 0x8100 writes follow the standard onboard-profiles sequence: fn6 addr-write, fn7 16-byte chunks, fn8 end.
const AN_BASE = 0x26;

function crcCcitt(bytes) {
  let c = 0xffff;
  for (const x of bytes) { c ^= x << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; }
  return c;
}
const sectorCrcOk = (b) => crcCcitt(b.subarray(0, b.length - 2)) === ((b[b.length - 2] << 8) | b[b.length - 1]);

let analog = null; // { sector, profile, original: Uint8Array, state: [...], max: {...}, writable }

function analogDecode(buf) {
  return [0, 1].map((b) => {
    const o = AN_BASE + 3 * b;
    return { act: buf[o] / 4, rtOn: !!(buf[o + 1] & 1), rt: (buf[o + 1] & 0xfe) / 4, hap: buf[o + 2] / 4 };
  });
}
function analogEncode(buf, state) {
  const out = new Uint8Array(buf);
  state.forEach((s, b) => {
    const o = AN_BASE + 3 * b;
    out[o] = Math.round(s.act * 4);
    out[o + 1] = (Math.round(s.rt * 4) & 0xfe) | (s.rtOn ? 1 : 0);
    out[o + 2] = Math.round(s.hap * 4);
  });
  const crc = crcCcitt(out.subarray(0, out.length - 2));
  out[out.length - 2] = crc >> 8; out[out.length - 1] = crc & 0xff;
  return out;
}

async function activeProfileSector() {
  const c = await hp.call(0x8100, 4);
  let profile = (c[0] << 8) | c[1];
  const dir = await readSectorHex(0x0000);
  // In live (host) mode the mouse reports profile 0: fall back to the profile it uses when
  // back in “Saved on mouse” mode (remembered from earlier, else the first enabled one).
  if (!profile) {
    const remembered = +localStorage.getItem(`logi-web-profile-${diag.info.unitId}`) || 0;
    const enabled = [];
    for (let i = 0; i + 3 < dir.length && enabled.length < onboardDesc.profileCount; i += 4) {
      const s = (dir[i] << 8) | dir[i + 1];
      if (s === 0xffff || s === 0) break;
      if (dir[i + 2]) enabled.push(i / 4 + 1);
    }
    profile = enabled.includes(remembered) ? remembered : enabled[0] || 0;
  } else {
    localStorage.setItem(`logi-web-profile-${diag.info.unitId}`, String(profile));
  }
  const e = (profile - 1) * 4;
  const sector = (dir[e] << 8) | dir[e + 1];
  if (!profile || sector === 0xffff || sector === 0 || sector >= 0x0100) throw new Error(`Can’t find the sector for profile ${profile}`);
  return { profile, sector };
}

// ---------------- Saved profile: DPI, lift-off, polling rate (profile format 8) ----------------
// Decoded from the user's profile and what the mouse reports while using it:
//   [0] wireless polling rate (0x8061 index)   [1] wired polling rate (0x8061 index)
//   [2] start-up DPI stage (0–4)               [3] unknown, left alone
//   [4 + 5k] DPI stage k: X (LE16), Y (LE16), lift-off (1 Low, 2 Medium, 3 High)
const P_STAGE = 4, P_STAGE_COUNT = 5;
const profileReady = () => !!(memory && memory.mode === 1 && onboardDesc && onboardDesc.profileFormat === 8 && onboardDesc.sectorSize === 255);
const backupKeyFor = (sector) => `logi-web-backup-${diag.info.unitId}-${sector}`;
const stageX = (b, k) => b[P_STAGE + 5 * k] | (b[P_STAGE + 5 * k + 1] << 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Refuse to touch a profile whose header doesn’t look like the layout above.
function profileHeaderOk(b) {
  if (b[0] > 6 || b[1] > 6 || b[2] >= P_STAGE_COUNT) return false;
  for (let k = 0; k < P_STAGE_COUNT; k++) {
    const x = stageX(b, k), lod = b[P_STAGE + 5 * k + 4];
    if (x < 50 || x > 50000 || lod < 1 || lod > 3) return false;
  }
  return true;
}

let profileQueue = Promise.resolve();
// Every write to the mouse's profile memory goes through here, one at a time, so two saves can never interleave.
function profileLock(fn) {
  const job = profileQueue.catch(() => {}).then(fn);
  profileQueue = job;
  return job;
}
// Change bytes of the active saved profile: re-read, check, back up once, write, read back,
// reload the profile, then verify() the mouse picked it up. If not, the old profile is put back.
function profileWrite(label, mutate, verify) {
  return profileLock(async () => {
    const { profile, sector } = await activeProfileSector();
    const fresh = await readSectorHex(sector);
    if (!sectorCrcOk(fresh)) throw userErr('The saved profile’s checksum didn’t verify, so nothing was written.');
    if (!profileHeaderOk(fresh)) throw userErr('The saved profile isn’t laid out the way this page expects, so nothing was written.');
    const next = new Uint8Array(fresh);
    mutate(next);
    const crc = crcCcitt(next.subarray(0, next.length - 2));
    next[next.length - 2] = crc >> 8; next[next.length - 1] = crc & 0xff;
    const reload = () => hp.call(0x8100, 3, [profile >> 8, profile & 0xff]).catch(() => {});
    if (!next.some((v, i) => v !== fresh[i])) { await reload(); return { profile, changed: false }; }
    if (!localStorage.getItem(backupKeyFor(sector))) {
      localStorage.setItem(backupKeyFor(sector), JSON.stringify({ time: new Date().toISOString(), sector, data: hexBytes(fresh) }));
    }
    await writeSector(sector, next);
    const check = await readSectorHex(sector);
    const bad = check.findIndex((v, i) => v !== next[i]);
    if (bad >= 0) throw userErr(`Read-back mismatch at byte 0x${hex(bad)}. Use “Restore backup” on the Clicks page.`);
    await reload();
    await sleep(80);
    if (verify && !(await verify())) {
      diag.errors ||= []; diag.errors.push({ label: `profile ${label}`, error: 'mouse did not pick up the saved change', wrote: hexBytes(next.subarray(0, 32)) });
      await writeSector(sector, fresh);
      await reload();
      throw userErr('The mouse didn’t pick up the change, so the profile was put back as it was. If this keeps happening, use Support → Export diagnostics and share the file.');
    }
    if (analog && analog.sector === sector) { analog.original = check; updateAnalogBar(); }
    $('#clickRestore').classList.remove('hidden');
    return { profile, changed: true };
  });
}

async function writeSector(sector, data) {
  const size = onboardDesc.sectorSize;
  await hp.call(0x8100, 6, [sector >> 8, sector & 0xff, 0, 0, size >> 8, size & 0xff], { timeout: 3000 });
  for (let off = 0; off < size; off += 16) {
    const chunk = new Uint8Array(16);
    chunk.set(data.subarray(off, Math.min(off + 16, size)));
    await hp.call(0x8100, 7, Array.from(chunk), { timeout: 3000 });
  }
  await hp.call(0x8100, 8, [], { timeout: 5000 });
}

async function setupAnalog() {
  const nav = $('#nav button[data-page=clicks]');
  nav.classList.add('hidden');
  analog = null;
  if (!has(0x1B0C) || !onboardDesc) return;
  if (onboardDesc.profileFormat !== 8 || onboardDesc.sectorSize !== 255) {
    diag.panels.analog = { skipped: `profile format ${onboardDesc.profileFormat} not decoded yet` };
    return;
  }
  const caps = await hp.call(0x1B0C, 0);
  const max = { act: Math.floor(caps[2] / 4) || 10, rt: Math.floor(caps[3] / 4) || 5, hap: Math.floor(caps[4] / 4) || 5 };
  const buttons = [caps[1] & 1, caps[1] & 2].filter(Boolean).length;
  diag.panels.analog = { caps: hexBytes(caps), max, buttons };
  if (buttons !== 2) { diag.panels.analog.skipped = 'unexpected analog button layout'; return; }
  nav.classList.remove('hidden');
  analog = { max, depth: [0, 0] };
  // Live press depth: the mouse sends 0x1B0C events [leftDepth, rightDepth] on the actuation scale (0–10).
  const idx = hp.featureIndex.get(0x1B0C);
  hp.notificationHandlers.push((d) => {
    if (!analog || d[1] !== idx || d[2] !== 0x00) return;
    analog.depth = [d[3], d[4]];
    paintMeters();
  });
  await loadAnalog();
  if ($('.page.active')?.dataset.page === 'clicks') monitorStart();
}

// Live press depth only flows while "monitoring" is switched on. Onboard Memory Manager does this
// with 0x1B0C fn3 SetMonitoringMode(enable, timeoutSeconds) and keeps renewing it (the mouse
// answered its call with [01, 3C] = on, 60 s). We use a short timeout and renew it only while the
// Clicks page is open, so monitoring ends by itself a few seconds after you leave the page.
const MONITOR_SECONDS = 10;
let monitorTimer = null, monitorOk = null;
async function monitorTick() {
  if (!hp || !analog || document.hidden) return;
  try {
    await hp.call(0x1B0C, 3, [1, MONITOR_SECONDS], { timeout: 1500 });
    monitorOk = true;
  } catch (e) {
    monitorOk = false;
    diag.errors ||= []; diag.errors.push({ label: 'press monitoring', error: errText(e) });
    monitorStop();
  }
  paintMeters();
}
function monitorStart() {
  if (monitorTimer || !hp || !analog) return;
  monitorTick();
  monitorTimer = setInterval(monitorTick, (MONITOR_SECONDS - 3) * 1000);
}
function monitorStop() {
  clearInterval(monitorTimer); monitorTimer = null;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && monitorTimer) monitorTick(); });

function paintMeters() {
  if (!analog || !analog.state) return;
  analog.state.forEach((s, b) => {
    const m = document.getElementById(`meter-${b}`);
    if (!m) return;
    const depth = analog.depth[b] || 0;
    const pct = (v) => `${Math.min(100, (v / analog.max.act) * 100)}%`;
    m.querySelector('.meter-fill').style.width = pct(depth);
    m.querySelector('.meter-mark').style.left = pct(s.act);
    m.classList.toggle('clicked', depth >= s.act && depth > 0);
    m.querySelector('.meter-label').textContent = depth ? `Pressed ${depth} / ${analog.max.act}`
      : monitorOk === false ? 'Live press view isn’t available on this mouse'
      : 'Press the button to see how far it travels';
  });
}

async function loadAnalog() {
  const { profile, sector } = await activeProfileSector();
  const buf = await readSectorHex(sector);
  analog.profile = profile;
  analog.sector = sector;
  analog.original = buf;
  analog.crcOk = sectorCrcOk(buf);
  analog.layoutOk = profileHeaderOk(buf);
  analog.writable = analog.crcOk && analog.layoutOk; // same checks as every other profile write
  analogResetState();
  diag.panels.analog.loaded = { profile, sector: `0x${hex(sector, 4)}`, writable: analog.writable, state: analog.state, repaired: analog.repaired };
  const backup = localStorage.getItem(backupKey());
  $('#clickRestore').classList.toggle('hidden', !backup);
  renderAnalog();
}

// Decode the stored profile into the editor, repairing values outside the mouse's range
// (e.g. saved by an earlier version of this page) so they get fixed on the next save.
function analogResetState() {
  analog.state = analogDecode(analog.original);
  analog.repaired = [];
  analog.state.forEach((s, b) => {
    const side = b === 0 ? 'Left' : 'Right';
    if (s.act < 1 || s.act > analog.max.act) { s.act = Math.min(analog.max.act, Math.max(1, Math.round(s.act))); analog.repaired.push(`${side} actuation`); }
    if (s.rt > analog.max.rt || (s.rtOn && s.rt < 1)) { s.rt = Math.min(analog.max.rt, Math.max(1, Math.round(s.rt))); analog.repaired.push(`${side} rapid trigger`); }
    if (s.hap < 0 || s.hap > analog.max.hap) { s.hap = Math.min(analog.max.hap, Math.max(0, Math.round(s.hap))); analog.repaired.push(`${side} haptics`); }
  });
}

const backupKey = () => backupKeyFor(analog.sector);
const analogDirty = () => analog && analogEncode(analog.original, analog.state).some((v, i) => v !== analog.original[i]);

function settingRow({ title, desc, value, min, max, step = 1, fmt = (v) => v, onInput, toggle }) {
  const val = el('span', { class: 'setting-val' }, fmt(value));
  const slider = el('input', { type: 'range', class: 'slider', min, max, step, value });
  const paint = () => slider.style.setProperty('--fill', `${((slider.value - min) / (max - min)) * 100}%`);
  slider.addEventListener('input', () => { val.textContent = fmt(+slider.value); paint(); onInput(+slider.value); });
  paint();
  const row = el('div', { class: `setting${toggle && !toggle.on ? ' off' : ''}` },
    el('div', { class: 'setting-head' }, el('b', {}, title),
      el('div', { class: 'row', style: 'margin:0;gap:12px' }, toggle ? toggle.el : null, val)),
    el('p', {}, desc), slider,
    el('div', { class: 'slider-scale' }, el('span', {}, fmt(min)), el('span', {}, fmt(max))));
  if (toggle) slider.disabled = !toggle.on;
  return row;
}

function renderAnalog() {
  const box = $('#clickCards');
  box.innerHTML = '';
  const { max } = analog;
  const n1 = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(2));
  ['Left click', 'Right click'].forEach((name, b) => {
    const s = analog.state[b];
    const sw = el('button', { class: `switch${s.rtOn ? ' on' : ''}`, 'aria-label': `Rapid trigger ${name}`,
      onclick: () => { s.rtOn = !s.rtOn; if (s.rtOn && !s.rt) s.rt = 1; renderAnalog(); } });
    box.append(el('div', { class: 'click-card' },
      el('h3', {}, name, el('span', { class: 'btn-badge' }, b === 0 ? 'L' : 'R')),
      el('div', { class: 'meter', id: `meter-${b}`, title: 'Live press depth. The line marks your actuation point.' },
        el('div', { class: 'meter-track' }, el('div', { class: 'meter-fill' }), el('div', { class: 'meter-mark' })),
        el('div', { class: 'meter-label' })),
      settingRow({ title: 'Actuation point', desc: 'How far you press before the click registers.',
        value: s.act, min: 1, max: max.act, fmt: n1, onInput: (v) => { s.act = v; updateAnalogBar(); } }),
      settingRow({ title: 'Rapid trigger', desc: 'Resets the click as soon as you start lifting your finger. Sensitivity sets how little movement is needed.',
        value: s.rt || 1, min: 1, max: max.rt, fmt: n1, toggle: { el: sw, on: s.rtOn }, onInput: (v) => { s.rt = v; updateAnalogBar(); } }),
      settingRow({ title: 'Click haptics', desc: 'Strength of the click feel. Off turns the haptic click off.',
        value: s.hap, min: 0, max: max.hap, fmt: (v) => (v === 0 ? 'Off' : n1(v)), onInput: (v) => { s.hap = v; updateAnalogBar(); } })));
  });
  updateAnalogBar();
}

function updateAnalogBar() {
  paintMeters();
  const dirty = analogDirty();
  $('.save-bar').classList.toggle('dirty', dirty);
  $('#clickSave').disabled = !dirty || !analog.writable;
  $('#clickUndo').disabled = !dirty;
  $('#clickStatus').textContent = !analog.crcOk ? 'Profile checksum didn’t verify, so saving is disabled'
    : !analog.layoutOk ? 'The saved profile isn’t laid out the way this page expects, so saving is disabled'
    : dirty && analog.repaired?.length ? `Out-of-range value fixed (${analog.repaired.join(', ')}). Click Save to store it`
    : dirty ? 'Unsaved changes' : `Saved on profile ${analog.profile}`;
  paintClickMode();
}

function paintClickMode() {
  $('#clickMode').classList.toggle('hidden', !(memory && memory.mode === 2));
}

async function useSavedProfile() {
  const btn = $('#clickModeBtn');
  btn.disabled = true;
  try {
    await memory.set(1);
    toast('Using the profile saved on the mouse, click settings are active again');
    await guarded('Sensitivity', setupDpi);
    await guarded('Polling rate', setupRate);
    if (analog) await guarded('Clicks', loadAnalog);
  } catch (e) { toast(friendlyError(e), 'err'); }
  btn.disabled = false;
  paintClickMode();
}

async function saveAnalog() {
  if (!analog || !analog.writable) return;
  const btn = $('#clickSave');
  btn.disabled = true; btn.textContent = 'Saving…';
  try { await profileLock(async () => {
    // Re-read first so we never overwrite changes made elsewhere since the page loaded.
    const fresh = await readSectorHex(analog.sector);
    if (fresh.some((v, i) => v !== analog.original[i])) {
      analog.original = fresh;
      throw new Error('The profile changed on the mouse since this page read it. Reloaded. Please check your settings and save again.');
    }
    if (!sectorCrcOk(fresh)) throw new Error('Profile checksum didn’t verify; not writing.');
    if (!profileHeaderOk(fresh)) throw new Error('The saved profile isn’t laid out the way this page expects, so nothing was written.');
    if (!localStorage.getItem(backupKey())) localStorage.setItem(backupKey(), JSON.stringify({ time: new Date().toISOString(), sector: analog.sector, data: hexBytes(fresh) }));
    const next = analogEncode(fresh, analog.state);
    await writeSector(analog.sector, next);
    const check = await readSectorHex(analog.sector);
    const bad = check.findIndex((v, i) => v !== next[i]);
    if (bad >= 0) throw new Error(`Read-back mismatch at byte 0x${hex(bad)}. The mouse didn’t store the profile as sent. Use “Restore backup” or Onboard Memory Manager.`);
    try { await hp.call(0x8100, 3, [analog.profile >> 8, analog.profile & 0xff]); } catch (_) { /* reload is best-effort */ }
    analog.original = check;
    analog.state = analogDecode(check);
    analog.repaired = [];
    $('#clickRestore').classList.remove('hidden');
    toast(`Saved to profile ${analog.profile}`);
  }); } catch (e) {
    toast(errText(e), 'err');
    diag.errors ||= []; diag.errors.push({ label: 'analog save', error: errText(e) });
  } finally {
    btn.textContent = 'Save to mouse';
    renderAnalog();
  }
}

async function restoreAnalogBackup() {
  const raw = localStorage.getItem(backupKey());
  if (!raw) return;
  const bk = JSON.parse(raw);
  if (!confirm(`Restore profile ${analog.profile} to how it was on ${new Date(bk.time).toLocaleString()} (before this page first changed it)?`)) return;
  try { await profileLock(async () => {
    const data = Uint8Array.from(bk.data.split(' ').map((x) => parseInt(x, 16)));
    if (data.length !== onboardDesc.sectorSize || !sectorCrcOk(data)) throw new Error('Backup is damaged; not restoring.');
    await writeSector(analog.sector, data);
    const check = await readSectorHex(analog.sector);
    if (check.some((v, i) => v !== data[i])) throw new Error('Read-back mismatch after restore.');
    try { await hp.call(0x8100, 3, [analog.profile >> 8, analog.profile & 0xff]); } catch (_) {}
    localStorage.removeItem(backupKey());
    analog.original = check; analogResetState();
    $('#clickRestore').classList.add('hidden');
    renderAnalog();
  });
    await guarded('Sensitivity', setupDpi);
    await guarded('Polling rate', setupRate);
    toast('Backup restored');
  } catch (e) { toast(errText(e), 'err'); }
}

function analogSetupUi() {
  $('#clickSave').addEventListener('click', saveAnalog);
  $('#clickUndo').addEventListener('click', () => { analogResetState(); renderAnalog(); });
  $('#clickRestore').addEventListener('click', restoreAnalogBackup);
  $('#clickModeBtn').addEventListener('click', useSavedProfile);
}

// Read one profile-memory sector (read-only, 16 bytes at a time).
async function readSectorHex(sector) {
  const size = onboardDesc.sectorSize, buf = new Uint8Array(size);
  for (let off = 0; off < size; off += 16) {
    const o = Math.min(off, size - 16);
    const r = await hp.call(0x8100, 5, [sector >> 8, sector & 0xff, o >> 8, o & 0xff]);
    buf.set(r.slice(0, 16), o);
  }
  return buf;
}

// Use a custom picture if one is saved next to index.html (mouse.png / .webp / .jpg); otherwise keep the drawing.
function loadCustomMouseImage() {
  const tryNext = (names) => {
    if (!names.length) return;
    const probe = new Image();
    probe.onload = () => {
      $$('.mouse-img').forEach((img) => { img.src = probe.src; img.classList.remove('hidden'); });
      $$('.mouse-art').forEach((svg) => svg.classList.add('hidden'));
    };
    probe.onerror = () => tryNext(names.slice(1));
    probe.src = names[0];
  };
  tryNext(['mouse.png', 'mouse.webp', 'mouse.jpg']);
}

window.addEventListener('DOMContentLoaded', () => {
  loadCustomMouseImage();
  analogSetupUi();
  $('#connectBtn').addEventListener('click', () => connect(false));
  $('#chooseOther').addEventListener('click', () => connect(true));
  paintConnectButton();
  $('#disconnectBtn').addEventListener('click', () => disconnect(false));
  $('#exportBtn').addEventListener('click', exportDiag);
  $$('#nav button').forEach((b) => b.addEventListener('click', () => showPage(b.dataset.page)));
  if (!('hid' in navigator)) status('This browser can’t talk to USB devices. Please use Chrome or Edge on a computer.', 'err');
  else {
    navigator.hid.addEventListener('disconnect', (e) => { if (hp && e.device === hp.device) disconnect(true); else paintConnectButton(); });
    navigator.hid.addEventListener('connect', () => paintConnectButton());
  }
  setInterval(() => { if (hp) refreshBattery(); }, 60000);
});

// ---------------- Donate ----------------
// Donation pages. Leave one empty and Donate goes straight to the other;
// leave both empty and the donate line and card are hidden.
const DONATE = {
  international: 'https://ko-fi.com/devprojectkeys', // Ko-fi page: card or PayPal
  india: '',                                   // Razorpay payment page: UPI, cards, net banking
  indiaQr: 'upi-qr.png',                       // used for India only while there is no Razorpay page
};
document.addEventListener('DOMContentLoaded', () => {
  const links = [...document.querySelectorAll('.donate-link')], box = document.getElementById('donateBox');
  const india = DONATE.india || DONATE.indiaQr;
  const both = DONATE.international && india, one = DONATE.international || DONATE.india;
  if (!one && !india) { links.forEach((a) => a.closest('.donate-line, .donate-card')?.remove()); box.remove(); return; }
  if (!both && one) { links.forEach((a) => { a.href = one; }); box.remove(); return; }
  const intl = document.getElementById('donateIntl'), ind = document.getElementById('donateIndia'), qr = document.getElementById('donateQr');
  if (DONATE.international) intl.href = DONATE.international; else intl.remove();
  const showQr = (on) => { qr.hidden = !on; box.classList.toggle('qr-open', on); };
  if (DONATE.india) { ind.href = DONATE.india; qr.remove(); }
  else {
    ind.removeAttribute('target'); ind.querySelector('small').textContent = 'UPI, scan a QR code';
    ind.addEventListener('click', (e) => { e.preventDefault(); showQr(true); });
    qr.querySelector('.donate-back').addEventListener('click', () => showQr(false));
  }
  for (const a of links) a.addEventListener('click', (e) => { e.preventDefault(); if (qr.isConnected) showQr(false); box.showModal(); });
  box.querySelector('.donate-close').addEventListener('click', () => box.close());
  box.addEventListener('click', (e) => { if (e.target === box) box.close(); });          // click outside closes
  box.querySelectorAll('.donate-opt[target]').forEach((a) => a.addEventListener('click', () => box.close()));
});
