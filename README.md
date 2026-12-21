# Mouse Studio

Change the settings of your Logitech PRO X2 SUPERSTRIKE mouse right in your browser. No G HUB or other software to install.

**Open it:** https://devprojectkeys.github.io/mouse-studio/

## What you can change

- **Sensitivity (DPI)** and **lift-off distance**
- **Polling rate** (up to 8000 Hz)
- **Memory mode**: use the settings saved on the mouse, or let the page control it live
- **Clicks**: actuation point, rapid trigger and click haptics for the analog left and right buttons

## How to use it

1. Close G HUB or Onboard Memory Manager so they don't talk to the mouse at the same time.
2. Plug in the wireless receiver or the USB cable.
3. Open the page in **Chrome** or **Edge** on a computer and click **Connect**. Wireless: pick “USB Receiver”. Cable: pick your mouse.

## Privacy and safety

- Runs entirely in your browser. The page never connects to the internet: a strict Content Security Policy blocks all network requests.
- Only the settings shown on the pages are ever changed. Firmware update, pairing, factory and test functions are blocked in the code (see `PROTECTED_FEATURES` in `features.js`).
- Before changing a saved profile it checks the data, keeps a backup, writes one change at a time and reads the result back to verify it.
- All the code is in this repository: plain HTML, CSS and JavaScript, no build step and no third-party libraries.

## Supported mice

Built and tested with the PRO X2 SUPERSTRIKE (wireless receiver and USB cable). Other Logitech mice may work for the basic settings; the page refuses changes it can't verify.

## Coming next

The plan is one website that can set up lots of different mice, with the same pages and the same safety checks. Every mouse gets tested on the real hardware before it's added, because the wrong command can mess up a mouse's settings.

Mouse Studio is also moving off GitHub Pages to its own website with an easier address. This page will link to it once it's ready.

Want your mouse supported? [Open an issue](https://github.com/DevProjectKeys/mouse-studio/issues) with the mouse name, or email devprojectkey@gmail.com.

## Support the project

Mouse Studio is free and will stay free. Donations on [Ko-fi](https://ko-fi.com/devprojectkeys) pay for the mice I need to buy for testing and for the new website.

## Disclaimer

Mouse Studio is an independent project. It is not affiliated with, endorsed by or supported by Logitech. Logitech, G HUB, PRO X2 and SUPERSTRIKE are trademarks of Logitech, used here only to describe which mice this tool works with.
