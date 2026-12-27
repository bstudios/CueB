
> Some notes here sourced from [Workshopshed](https://community.element14.com/members-area/personalblogs/b/andy-clark-s-blog/posts/vscode-and-micropython-for-the-pi-pico)

## Installing the firmware

Press and hold the BOOTSEL button on the Wiznet W5500-EVB-Pico, then plug into the USB port of your computer. The device will appear as a USB drive. Copy the [firmware file](https://micropython.org/download/W5500_EVB_PICO/) to the USB drive. The device will reboot and the firmware will be installed. If you then un-plug and replug the Pico Pi it reverts to programming mode.

## Installing Thonny

You sadly have to install Thonny 

Next, copy the entire directory and subdirectory onto the pico using Thonny, and the code will then run on next reboot. 

## Libraries

Libraries are in the libs folder. You can copy them to the Pico using Thonny

- [tinyweb](https://github.com/belyalov/tinyweb)
- [uosc](https://github.com/SpotlightKid/micropython-osc)
- [asyncio](https://github.com/peterhinch/micropython-async)

## Files

- `main.py` - hardware, web interface and the main loop
- `protocol.py` - the conversation with the server. It has no hardware dependencies, so it is also what the tests and simulator run
- `configStore.py` - settings
- `simulator.py` and `tests/` - only used on a computer, they do not need copying to the Pico

## Watchdog

The outstation restarts itself if its main loop stops running for 8 seconds, so that it cannot be left frozen with its lights stuck on. Once started the watchdog cannot be stopped, which means the board will also restart 8 seconds after you interrupt the program from Thonny.

To boot without the watchdog while working on a device, hold the standby button while plugging it in, or set the watchdog setting to 0 on the device's settings page.
