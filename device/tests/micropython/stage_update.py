# Run by test_on_micropython.py, under MicroPython, from inside a folder laid out like a Pico's file system:
# downloads a firmware update as the outstation would, while timing how long the rest of the event loop is held up
import sys
import time
sys.path.insert(0, "")
import asyncio
import updater

ticks = []


async def rest_of_the_outstation():
    while True:
        ticks.append(time.ticks_ms())
        await asyncio.sleep_ms(5)


async def main():
    other = asyncio.create_task(rest_of_the_outstation())
    started = time.ticks_ms()
    try:
        print("STAGED", await updater.stage(sys.argv[1], int(sys.argv[2]), sys.argv[3]))
    except Exception as error:
        print("REFUSED", type(error).__name__, error)
    print("TOOK", time.ticks_diff(time.ticks_ms(), started))
    print("STALL", max([time.ticks_diff(b, a) for a, b in zip(ticks, ticks[1:])] or [0]))
    other.cancel()

asyncio.run(main())
