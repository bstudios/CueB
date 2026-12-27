
> Some notes here sourced from [Workshopshed](https://community.element14.com/members-area/personalblogs/b/andy-clark-s-blog/posts/vscode-and-micropython-for-the-pi-pico)

## Installing the firmware

Press and hold the BOOTSEL button on the Wiznet W5500-EVB-Pico, then plug into the USB port of your computer. The device will appear as a USB drive. Copy the [firmware file](https://micropython.org/download/W5500_EVB_PICO/) to the USB drive. The device will reboot and the firmware will be installed. If you then un-plug and replug the Pico Pi it reverts to programming mode.

## Installing the CueB code for the first time

This only needs doing once for each Pico - after that, new versions are installed over the network from the server's Devices page.

1. Download `cueb-outstation-firmware.zip` from the [latest release](https://github.com/bstudios/CueB/releases/latest) and unzip it. (When working on the code, use the files in this folder instead.)
2. Copy everything in it onto the Pico using [Thonny](https://thonny.org/), keeping the folders. `manifest.json` is not needed on the Pico.
3. Create a file called `device.json` on the Pico with the serial number of that outstation, for example `{"serial": "CUEBGEN2-12"}`. To override the MAC address add `"mac"`, written without colons: `{"serial": "CUEBGEN2-12", "mac": "0271835c629b"}`.
4. Unplug it and plug it back in.

`device.json` and `config.json` (the settings made on the outstation's web page) belong to that one board, and are never touched by an update.

## Libraries

Libraries are in the libs folder. You can copy them to the Pico using Thonny

- [tinyweb](https://github.com/belyalov/tinyweb)
- [uosc](https://github.com/SpotlightKid/micropython-osc)
- [asyncio](https://github.com/peterhinch/micropython-async)

## Files

- `boot.py` - installs a downloaded firmware update when the board starts, and puts the previous firmware back if the update did not work. Never replaced by an update, so change it rarely
- `main.py` - starts `app.py`, and records the error and restarts if it crashes
- `app.py` - hardware, web interface and the main loop
- `updater.py` - downloads and verifies firmware updates
- `build_firmware.py` - packages (and optionally compiles) the firmware; runs on a computer
- `protocol.py` - the conversation with the server. It has no hardware dependencies, so it is also what the tests and simulator run
- `configStore.py` - settings
- `simulator.py` and `tests/` - only used on a computer, they do not need copying to the Pico

## Watchdog

The outstation restarts itself if its main loop stops running for 8 seconds, so that it cannot be left frozen with its lights stuck on. Once started the watchdog cannot be stopped, which means the board will also restart 8 seconds after you interrupt the program from Thonny.

To boot without the watchdog while working on a device, hold the standby button while plugging it in, or set the watchdog setting to 0 on the device's settings page.
