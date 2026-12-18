'use strict';
// Known HID++ 2.0 feature IDs (from public reverse-engineering work: Solaar, libratbag, logiops).
const FEATURE_NAMES = {
  0x0000: 'Root', 0x0001: 'Feature set', 0x0002: 'Feature info', 0x0003: 'Device FW version',
  0x0004: 'Device unit ID', 0x0005: 'Device name & type', 0x0006: 'Device groups', 0x0007: 'Device friendly name',
  0x0008: 'Keep alive', 0x0020: 'Config change', 0x0021: 'Crypto ID', 0x0030: 'Target software',
  0x0080: 'Wireless signal strength', 0x00C0: 'DFU control (legacy)', 0x00C1: 'DFU control (signed)',
  0x00C2: 'DFU control', 0x00C3: 'DFU control (secure)', 0x00D0: 'DFU',
  0x1000: 'Battery status', 0x1001: 'Battery voltage', 0x1004: 'Unified battery', 0x1010: 'Charging control',
  0x1300: 'LED control', 0x1500: 'Force pairing', 0x1800: 'Generic test', 0x1801: 'Manufacturing mode',
  0x1802: 'Device reset', 0x1803: 'GPIO access', 0x1805: 'OOB state', 0x1806: 'Configurable device properties',
  0x1814: 'Change host', 0x1815: 'Hosts info', 0x1817: 'Lightspeed pairing', 0x1830: 'Power modes',
  0x1861: 'Battery levels calibration', 0x1890: 'RF test', 0x1891: 'RF test (BLE)', 0x18A1: 'LED test',
  0x1982: 'Backlight', 0x1983: 'Backlight', 0x1990: 'Illumination light',
  0x1A00: 'Presenter control', 0x1A20: 'Ambient light sensor',
  0x1B00: 'Reprog controls', 0x1B01: 'Reprog controls v2', 0x1B02: 'Reprog controls v2.2',
  0x1B03: 'Reprog controls v3', 0x1B04: 'Reprog controls v4 (buttons)', 0x1B10: 'Control list',
  0x1B0C: 'Analog buttons (actuation, rapid trigger, haptics)',
  0x1BC0: 'Report HID usage', 0x1C00: 'Persistent remappable action', 0x1D4B: 'Wireless device status',
  0x1DF0: 'Remaining pairings', 0x1E00: 'Enable hidden features', 0x1E02: 'Manage deactivatable features',
  0x1E22: 'SPI direct access', 0x1EB0: 'TDE access', 0x1F1F: 'Firmware properties', 0x1F20: 'ADC measurement',
  0x2001: 'Swap buttons', 0x2005: 'Button swap cancel', 0x2006: 'Pointer axes orientation',
  0x2100: 'Vertical scrolling', 0x2110: 'Smart shift', 0x2111: 'Smart shift enhanced',
  0x2120: 'Hi-res scrolling', 0x2121: 'Hi-res wheel', 0x2130: 'Ratchet wheel', 0x2150: 'Thumbwheel',
  0x2200: 'Mouse pointer', 0x2201: 'Adjustable DPI', 0x2202: 'Extended adjustable DPI', 0x2205: 'Pointer speed',
  0x2230: 'Angle snapping', 0x2240: 'Surface tuning', 0x2250: 'XY stats', 0x2251: 'Wheel stats',
  0x2400: 'Hybrid tracking', 0x40A0: 'Fn inversion', 0x40A2: 'Fn inversion (default)', 0x40A3: 'Fn inversion (hot key)',
  0x4100: 'Encryption', 0x4220: 'Lock key state', 0x4520: 'Keyboard layout', 0x4521: 'Disable keys',
  0x4522: 'Disable keys by usage', 0x4530: 'Dual platform', 0x4531: 'Multi-platform', 0x4540: 'Keyboard layout 2',
  0x4600: 'Crown', 0x8010: 'G-keys', 0x8020: 'M-keys', 0x8030: 'MR (macro record)', 0x8040: 'Brightness control',
  0x8060: 'Adjustable report rate', 0x8061: 'Extended adjustable report rate', 0x8070: 'Color LED effects',
  0x8071: 'RGB effects', 0x8080: 'Per-key lighting', 0x8081: 'Per-key lighting v2', 0x8090: 'Mode status',
  0x8100: 'Onboard profiles', 0x8110: 'Mouse button spy', 0x8111: 'Latency monitoring',
  0x8120: 'Gaming attachments', 0x8123: 'Force feedback',
};

// SAFETY BLOCKLIST — Mouse Studio will never send any command to these features.
//
// Every Logitech device exposes a list of "features". Most are ordinary settings
// (DPI, polling rate, profiles). The ones below are factory and service tools
// (firmware update, factory test modes, pairing control, raw memory access) that a
// settings app has no reason to touch. They are listed here so the app can refuse
// them, including from the Advanced "raw command" box, and mark them as blocked
// in the Diagnostics table. Nothing in this app ever calls them.
const PROTECTED_FEATURES = new Set([
  0x00C0, 0x00C1, 0x00C2, 0x00C3, 0x00D0, // firmware update (DFU) modes
  0x1500, 0x1817,                         // pairing control (could unpair the receiver)
  0x1801,                                 // factory manufacturing mode
  0x1802,                                 // device reset
  0x1803, 0x1E22,                         // low-level hardware access (GPIO pins, SPI flash)
  0x1806,                                 // factory device properties (serial number, name)
  0x1890, 0x1891, 0x18A1,                 // production-line radio and LED test modes
  0x1E00, 0x1E02, 0x1EB0,                 // engineering-only features and raw memory access
]);

const DEVICE_TYPES = ['Keyboard', 'Remote control', 'Numpad', 'Mouse', 'Trackpad', 'Trackball', 'Presenter',
  'Receiver', 'Headset', 'Webcam', 'Steering wheel', 'Joystick', 'Gamepad', 'Dock', 'Speaker', 'Microphone',
  'Illumination light', 'Programmable controller', 'Car sim pedals', 'Adapter'];

const FW_TYPES = ['Main application', 'Bootloader', 'Hardware', 'Touchpad', 'Optical sensor', 'Softdevice',
  'RF companion', 'Factory application', 'RGB custom effect', 'Motor drive'];

function featureName(id) { return FEATURE_NAMES[id] || 'Unknown / undocumented'; }

function featureFlags(type) {
  const f = [];
  if (type & 0x80) f.push('obsolete');
  if (type & 0x40) f.push('hidden');
  if (type & 0x20) f.push('engineering');
  if (type & 0x10) f.push('manuf-deactivatable');
  if (type & 0x08) f.push('compliance-deactivatable');
  return f.join(', ');
}
