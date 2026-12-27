# CueB outstation firmware

The code that runs on an outstation: a Wiznet W5500-EVB-Pico running MicroPython 1.29.0. How outstations are used, their lights and settings, and how they talk to the server are described in the [main Readme](../Readme.md).

> Some notes here sourced from [Workshopshed](https://community.element14.com/members-area/personalblogs/b/andy-clark-s-blog/posts/vscode-and-micropython-for-the-pi-pico)

## Installing MicroPython

Outstations run MicroPython 1.29.0. The file for the board is in this folder: `W5500_EVB_PICO-20260824-v1.29.0.uf2` (from the [MicroPython downloads for this board](https://micropython.org/download/W5500_EVB_PICO/)).

Press and hold the BOOTSEL button on the Wiznet W5500-EVB-Pico, then plug it into the USB port of your computer. It appears as a USB drive. Copy the `.uf2` file onto the drive; the board restarts by itself with MicroPython installed.

MicroPython itself cannot be updated over the network - only the CueB code that runs on it can. A board that already has an older MicroPython (earlier outstations were built with 1.22.2) is updated in the same way. Its files are normally kept, but have the CueB code and its `device.json` to hand in case they need copying on again.

Boards do not all have to be on the same MicroPython. The compiled CueB firmware loads on any release from 1.20 onwards, and is tested on both 1.22 and 1.29 - so a board still on 1.22.2 takes network updates like the rest, and can have MicroPython updated whenever it is next opened up.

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

## Working on the firmware

- `python3 -m unittest discover -s device/tests` runs the tests of the protocol and the updater on a computer. With a desktop build of MicroPython and `mpy-cross` installed it also runs them on MicroPython itself (`tests/test_on_micropython.py`).
- `python3 device/simulator.py` runs the protocol on a computer as a pretend outstation, for trying the server.
- `python3 device/build_firmware.py <folder> --compile` builds what a release contains (see the main Readme).
- Copy changed `.py` files to a Pico with Thonny to try them. If the Pico was set up from a release it holds compiled `.mpy` files: delete the matching `.mpy` when copying a `.py`, or MicroPython's choice between the two may not be the one you expect.
- A change to `boot.py` cannot be sent out as a network update. Everything else can.

### Moving to a newer MicroPython

1. Put the new `.uf2` in this folder in place of the old one, and try it on one board on the bench: cues, the web page, and a network update.
2. Change the version in `build_firmware.py` (`MICROPYTHON_VERSION` and `MPY_CROSS_PACKAGE`), and in `.github/workflows/test.yml` and `build.yml`.
3. The tests then run the outstation code on that release (and still on 1.22, the oldest in use).

Compiled firmware is in the ".mpy version 6" format, which has been the same since MicroPython 1.20. If a future MicroPython changes it, boards on the old and the new would need different builds: the manifest records the format and an outstation refuses an update it cannot load (rather than installing it and rolling back), so nothing breaks, but those boards would need MicroPython updating over USB before they could take further updates.

## Per-board files

These are created on each Pico and are never replaced by an update:

| File                 | What it holds                                                                   |
| -------------------- | ------------------------------------------------------------------------------- |
| `device.json`        | Serial number and, optionally, MAC address                                      |
| `config.json`        | Settings made on the outstation's web page                                      |
| `crash.log`          | The error from the last crash, if there has been one                            |
| `update-result.json` | Whether the last firmware update worked                                         |
| `update.json`, `update/`, `backup/` | Present only while an update is part way through                 |

## Watchdog

The outstation restarts itself if its main loop stops running for 8 seconds, so that it cannot be left frozen with its lights stuck on. Once started the watchdog cannot be stopped, which means the board will also restart 8 seconds after you interrupt the program from Thonny.

To boot without the watchdog while working on a device, hold the standby button while plugging it in, or set the watchdog setting to 0 on the device's settings page.
