'''
Entry point. This is deliberately tiny: everything lives in app.py so that it can be compiled, and so that
if a firmware update turns out to be broken the failure is recorded and the board restarts - at which point
boot.py puts the previous version back.
'''
import sys
import time

try:
    import app
except KeyboardInterrupt:
    raise
except Exception as e:
    print("[MAIN] Crashed")
    try:
        sys.print_exception(e)
        with open("crash.log", "w") as f:
            f.write("At %d seconds after boot:\n" % (time.ticks_ms() // 1000))
            sys.print_exception(e, f)
    except:
        pass
    time.sleep(3)
    import machine
    machine.reset()
