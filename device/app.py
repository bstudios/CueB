import sys
sys.path.append('libs/')
from machine import Pin,SPI,Timer
import machine
import ubinascii
import network
import rp2
import time
import json
import os
try:
    import asyncio
except ImportError:
    import uasyncio as asyncio
try:
    import socket
except ImportError:
    import usocket as socket
try:
    import select
except ImportError:
    import uselect as select
from uosc.server import handle_osc
from uosc.client import create_message
from aswitch import Pushbutton, Delay_ms

import configStore
import updater
from protocol import Protocol

'''
CONFIG
'''
VERSION = '8.1.0'
# Things that belong to this one board live in device.json, which a firmware update never touches. For example:
#   {"serial": "CUEBGEN2-12", "mac": "0271835c629b"}
# "mac" is optional and is written without colons - leave it out to use the address built in to the chip
def loadDeviceIdentity():
    try:
        with open("device.json") as f:
            identity = json.loads(f.read())
        if (isinstance(identity, dict)):
            return identity
    except:
        pass
    return {}
deviceIdentity = loadDeviceIdentity()
SERIAL = str(deviceIdentity.get("serial", 'CUEBGEN2-?'))
CUSTOMMAC = str(deviceIdentity.get("mac", 'none'))
# Buttons & LEDs - Pinout
BUTTONS = [{
                'pin': 12,
                'name': "OUTSTATION-STANDBY",
            },{
                'pin': 11,
                'name': "OUTSTATION-GO",
            }
        ]
LEDS = [{
                'pin': 13,
                'name': "OUTSTATION-STANDBY",
                'flashFrequency': 250,
            },{
                'pin': 10,
                'name': "OUTSTATION-GO",
                'flashFrequency': 250,
            },
            {
                'pin': 14,
                'name': "AMBER-STATUS",
                'flashFrequency': 500,
            },{
                'pin': 15,
                'name': "RED-STATUS",
                'flashFrequency': 500,
            }
        ]

'''
Program Begins
'''
print("[MAIN] Booting version", VERSION)



def getUniqueId():
    # This is something a bit like the the mac address, the idea is its unique to a particular board
    try:
        return ubinascii.hexlify(machine.unique_id()).decode("utf-8")
    except:
        print("Error getting unique id")
        return 'ERRRR'
deviceUniqueId = getUniqueId()

def getBootId():
    # A random number picked on each boot, so the server can tell that we have restarted
    try:
        return int.from_bytes(os.urandom(4), 'big') & 0x3FFFFFFF
    except:
        return time.ticks_us() & 0x3FFFFFFF

'''
Main State Logic
'''
def translateState(stateInt):
    # Translates the state integer into a human readable string
    if (stateInt == 0):
        return "Error"
    elif (stateInt == 1):
        return "Ready"
    elif (stateInt == 2):
        return "Unacknowledged Standby"
    elif (stateInt == 3):
        return "Acknowledged Standby"
    elif (stateInt == 4):
        return "Unacknowledged Go"
    elif (stateInt == 5):
        return "Acknowledged Go"
    elif (stateInt == 6):
        return "Panic/Vegas"
    elif (stateInt == 7):
        return "Identify/Flash"
    else:
        return "Unknown"


try:
    autoGreenOffTimer = int(configStore.getConfig("mainlogic-autogreenoff"))
except:
    # Just in case it wasn't an int for some reason
    autoGreenOffTimer = 3
# Used to track when the last green light was turned on, because if you send a green twice within the autoGreenOffTimer value it will turn it off too early the second time because the sleep is finished
autoGreenOffLastGreen = 0 
# Automatically turn off the green light after x seconds
async def autoGreenOff():
    await asyncio.sleep_ms(autoGreenOffTimer * 1000)
    if (proto.state == 5 and time.ticks_diff(time.ticks_ms(), autoGreenOffLastGreen) >= (autoGreenOffTimer * 1000)):
        setState(1)

# The socket used for all OSC traffic - created once the network is up
oscSocket = None
oscSendFailures = 0
def oscSend(ip, port, address, *args):
    # Sends an OSC message. This must never raise - a failed send (cable pulled, no route, buffer full) is recovered by the protocol's retransmissions
    if (oscSocket is None):
        return
    try:
        oscSocket.sendto(create_message(address, *args), (ip, port))
    except Exception as e:
        global oscSendFailures
        oscSendFailures += 1
        print("[OSC] Send failed", e)

def applyState(newState):
    # Drives the LEDs for a state. Called by the protocol whenever the state changes, whether the server or this outstation changed it
    global autoGreenOffLastGreen
    print("[STATE] State is now", translateState(newState))
    if (newState == 1):
        LEDOff(getLEDIdByName("OUTSTATION-STANDBY"))
        LEDOff(getLEDIdByName("OUTSTATION-GO"))
    elif (newState == 2):
        LEDFlash(getLEDIdByName("OUTSTATION-STANDBY"))
        LEDOff(getLEDIdByName("OUTSTATION-GO"))
    elif (newState == 3):
        LEDOn(getLEDIdByName("OUTSTATION-STANDBY"))
        LEDOff(getLEDIdByName("OUTSTATION-GO"))
    elif (newState == 4):
        LEDOff(getLEDIdByName("OUTSTATION-STANDBY"))
        LEDFlash(getLEDIdByName("OUTSTATION-GO"))
    elif (newState == 5):
        LEDOff(getLEDIdByName("OUTSTATION-STANDBY"))
        LEDOn(getLEDIdByName("OUTSTATION-GO"))
        if (autoGreenOffTimer > 0):
            autoGreenOffLastGreen = time.ticks_ms()
            asyncio.create_task(autoGreenOff())
    elif (newState == 6):
        LEDOn(getLEDIdByName("OUTSTATION-STANDBY"))
        LEDOn(getLEDIdByName("OUTSTATION-GO"))
    elif (newState == 7):
        LEDFlash(getLEDIdByName("OUTSTATION-STANDBY"))
        LEDFlash(getLEDIdByName("OUTSTATION-GO"))

proto = Protocol(deviceUniqueId, VERSION, getBootId(), oscSend, applyState, time.ticks_ms, time.ticks_diff)

def setState(newState):
    # Change the state from this outstation (button press or timer) - the protocol tells the server
    proto.local_change(newState)


'''
Setup Buttons & LEDs - Interrupts
'''
def buttonPress(data):
    if (str(data) == "OUTSTATION-STANDBY"):
        if (proto.state == 2):
            setState(3)
    elif(str(data) == "OUTSTATION-GO"):
        if (proto.state == 4):
            setState(5)

def buttonRelease(data):
    print("Button release", data)
def buttonLong(data):
    print("Button long", data)
def buttonDoubleClick(data):
    if (str(data) == "OUTSTATION-GO"):
        if (proto.state == 6):
            setState(1)
        elif (proto.state != 0):
            setState(6)
    if (str(data) == "OUTSTATION-STANDBY"):
        if (proto.state == 6):
            setState(1)

# https://github.com/peterhinch/micropython-async/blob/99421dcceefe8f039a1776bb1fc68f87ed085b91/v2/DRIVERS.md
for i in range(len(BUTTONS)):
    BUTTONS[i]['var'] = Pin(BUTTONS[i]['pin'], Pin.IN, Pin.PULL_UP)
    BUTTONS[i]['tracker'] = Pushbutton(pin=BUTTONS[i]['var'],suppress=True)
    BUTTONS[i]['tracker'].press_func(buttonPress, (BUTTONS[i]['name'],))
    BUTTONS[i]['tracker'].double_func(buttonDoubleClick, (BUTTONS[i]['name'],))
    BUTTONS[i]['tracker'].long_func(buttonLong, (BUTTONS[i]['name'],))
    BUTTONS[i]['tracker'].release_func(buttonRelease, (BUTTONS[i]['name'],))
    if (BUTTONS[i]['var'].value() == 1):
        BUTTONS[i]['status'] = True
    else:
        BUTTONS[i]['status'] = False

async def flashLEDRunner(ledid):
    while LEDS[ledid]['flash']:
        if (LEDS[ledid]['status']):
            LEDS[ledid]['status'] = False
            LEDS[ledid]['var'].low()
        else:
            LEDS[ledid]['status'] = True
            LEDS[ledid]['var'].high()
        await asyncio.sleep_ms(LEDS[ledid]['flashFrequency'])

def LEDFlash(ledid):
    if (LEDS[ledid]['flash'] != True):
        LEDS[ledid]['flash'] = True
        asyncio.create_task(flashLEDRunner(ledid))

def LEDOn(ledid):
    LEDS[ledid]['flash'] = False
    LEDS[ledid]['status'] = True
    LEDS[ledid]['var'].high()

def LEDOff(ledid):
    LEDS[ledid]['flash'] = False
    LEDS[ledid]['status'] = False
    LEDS[ledid]['var'].low()

def getLEDIdByName(name):
    for i in range(len(LEDS)):
        if (LEDS[i]['name'] == name):
            return i
    raise Exception("LED not found")

for i in range(len(LEDS)):
    LEDS[i]['var'] = Pin(LEDS[i]['pin'], Pin.OUT)
    LEDS[i]['status'] = False
    LEDS[i]['flash'] = False
    LEDS[i]['var'].low()

'''
Init W5x00 chip
'''
spi=SPI(0,2_000_000, mosi=Pin(19),miso=Pin(16),sck=Pin(18))
nic = network.WIZNET5K(spi,Pin(17),Pin(20)) #spi,cs,reset pin
nic.active(True) 
if (CUSTOMMAC != "none"):
    nic.config(mac=bytes.fromhex(str(CUSTOMMAC)))
    print("Set MAC address to",nic.config("mac").hex())
else:
    print("Used default MAC address from chip",nic.config("mac").hex())

def reboot():
    print("[MAIN] Rebooting")
    machine.reset() # Hard reset equivalent to pulling the power
    #sys.exit() #Soft reset just rebooting the virtual machine

async def rebootAsync():
    LEDOff(getLEDIdByName("OUTSTATION-STANDBY"))
    LEDOff(getLEDIdByName("OUTSTATION-GO"))
    LEDOff(getLEDIdByName("AMBER-STATUS"))
    LEDOff(getLEDIdByName("RED-STATUS"))
    print("[MAIN] Reboot is scheduled")
    await asyncio.sleep(3.0)
    reboot()

LEDFlash(getLEDIdByName("RED-STATUS")) # Red flashing = no network
# Restarting is the normal answer to not getting an address. But while newly installed firmware is on trial a
# restart puts the previous firmware back (see boot.py), and a network that is slow to come up says nothing
# about the firmware - so on trial, keep trying here for a couple of minutes before giving up on it
dhcpAttemptsLeft = 12 if updater.on_trial() else 1
while True:
    try:
        print("[NETWORK] Attempting DHCP connection")
        nic.ifconfig('dhcp')
        break
    except:
        dhcpAttemptsLeft -= 1
        if (dhcpAttemptsLeft <= 0):
            print("[NETWORK] No DHCP, rebooting in 10s")
            time.sleep(10)
            reboot()
        print("[NETWORK] No DHCP, trying again in 10s")
        time.sleep(10)

while not nic.isconnected():
    LEDFlash(getLEDIdByName("RED-STATUS")) # Red flashing = no network
    time.sleep(1)
    print("[NETWORK] Awaiting connection")

deviceIp, deviceSubnetMask, deviceGateway, deviceDnsServer = nic.ifconfig()
deviceRoutingPrefix = (".".join(map(str, [i & m
          for i,m in zip(map(int, deviceIp.split(".")),
                         map(int, deviceSubnetMask.split(".")))])))
deviceBroadcastAddress = (".".join(map(str,[(ioctet | ~moctet) & 0xff for ioctet, moctet in zip(tuple(map(int, deviceIp.split('.'))), tuple(map(int, deviceSubnetMask.split('.'))))])))

print("[NETWORK] Got IP " + str(deviceIp))
LEDOn(getLEDIdByName("RED-STATUS")) # Red on = has network



'''
WebServer
'''

import tinyweb

# Create web server application
app = tinyweb.webserver(request_timeout=3, max_concurrency=1)


# Index page
@app.route('/')
async def route_index(request, response):
    await response.send_file('assets/homepage.html',content_type="text/html",max_age=31536000)

@app.route('/style.css')
async def route_style(request, response):
    await response.send_file('assets/style.css',content_type="text/css",max_age=31536000)

@app.route('/favicon.ico')
async def route_style(request, response):
    # Seems a bit silly, but you have to have one otherwise each pageload makes a request to the homepage because of the catchall
    await response.send_file('assets/favicon.png',content_type="image/png",max_age=31536000)

@app.route('/rebooting')
async def route_reboot(request, response):
    await response.send_file('assets/rebooting.html',content_type="text/html",max_age=31536000)

@app.catchall()
async def route_404(request, response):
    await response.redirect('/')

deviceCpuTemp = machine.ADC(4)
bootTicks = time.ticks_ms()
def getResetCause():
    # Why the board last restarted - useful when working out whether one has been crashing
    try:
        cause = machine.reset_cause()
        if (cause == machine.WDT_RESET):
            return "watchdog"
        elif (cause == machine.PWRON_RESET):
            return "power on"
        return str(cause)
    except:
        return "unknown"
resetCause = getResetCause()
def readCrashLog():
    # main.py writes this if the firmware ever crashes
    try:
        with open("crash.log") as f:
            return f.read(1000)
    except:
        return None
def prepareConfigString():
    tempReading = deviceCpuTemp.read_u16() * (3.3 / 65535)
    temperature = 27 - (tempReading - 0.706)/0.001721
    try:
        # Read these fresh, as a DHCP renewal can change them after boot
        currentIp, currentSubnetMask, currentGateway, currentDnsServer = nic.ifconfig()
    except:
        currentIp, currentSubnetMask, currentGateway, currentDnsServer = deviceIp, deviceSubnetMask, deviceGateway, deviceDnsServer
    rtn = {
        'version': str(VERSION),
        'serial': str(SERIAL),
        'type': 'cueb',
        'uid': deviceUniqueId,
        'stateString': translateState(proto.state),
        'state': proto.state,
        'serverConnected': proto.server_alive(),
        'network': {
            'ip': currentIp,
            'subnetMask': currentSubnetMask,
            'gateway': currentGateway,
            'dnsServer': currentDnsServer,
            'routingPrefix': deviceRoutingPrefix,
            'broadcastAddress': deviceBroadcastAddress
        },
        'cpuTempDegrees': temperature,
        'uptimeSeconds': time.ticks_diff(time.ticks_ms(), bootTicks) // 1000,
        'resetCause': resetCause,
        'lastUpdate': updater.last_result(),
        'lastCrash': readCrashLog(),
        'stats': dict(proto.stats),
        'config': {},
    }
    rtn['stats']['sendFailures'] = oscSendFailures
    rtn['stats']['secondsSinceServerHeard'] = None if proto.last_heard is None else time.ticks_diff(time.ticks_ms(), proto.last_heard) // 1000
    rtn['os'] = str(os.uname())
    configData = configStore.getConfigStructureAndDefaults()
    for key in configData:
        rtn['config'][key] = {'value': configStore.getConfig(key), 'name': configData[key]['name']}
    return rtn

@app.route('/about')
async def route_about(request, response):
    rtn = json.dumps(prepareConfigString())
    page = """\
    <!DOCTYPE html>
      <html>
        <head>
          <meta charset="UTF-8" />
          <link rel="stylesheet" href="/style.css">
          <title>About Device</title>
        </head>
        <body style="text-align: left;">
            <a href="/" class="button" type="button" style="background-color: grey;">&lt; Back</a><br />
            <pre id="json">%s</pre>
            <script>
                document.getElementById("json").textContent = JSON.stringify(JSON.parse(document.getElementById("json").textContent), undefined, 4);
            </script>
        </body>
    </html>        
    """ % rtn
    await response.start_html()
    await response.send(page)

@app.route('/about.json')
async def route_aboutjson(request, response):
    rtn = json.dumps(prepareConfigString())
    response.add_header('Content-Type', 'application/json')
    await response._send_headers()
    await response.send(rtn)

@app.route('/areyouacuebdevice')
async def route_iscueb(request, response):
    await response.start_html()
    await response.send("cueb-outstation")

def urldecode_query(s):
    """Decode urlencoded string (including '+' char).

    Returns decoded string
    """
    s = s.replace('+', ' ')
    arr = s.split('%')
    res = arr[0]
    for it in arr[1:]:
        if len(it) >= 2:
            res += chr(int(it[:2], 16)) + it[2:]
        elif len(it) == 0:
            res += '%'
        else:
            res += it
    return res

@app.route('/config')
async def route_config(request, response):
    changed = False
    if (len(request.query_string.decode()) > 0):
        formData = {}
        pairs = request.query_string.decode().split('&')
        for p in pairs:
            vals = [urldecode_query(x) for x in p.split('=', 1)]
            if len(vals) == 1:
                formData[vals[0]] = ''
            else:
                formData[vals[0]] = vals[1]
        
        print("[WEB] Received formdata", formData)
        for key,value in formData.items():
            if (str(configStore.getConfig(key)) != value):
                print("[WEB] Detected config changed for {0} from {1} to {2}".format(key, str(configStore.getConfig(key)), value))
                configStore.setConfig(str(key),str(value))
                changed = True
    
    if (changed):
        asyncio.create_task(rebootAsync())
        await response.redirect('/rebooting')
    else:
        content = """\
          <!DOCTYPE html>
          <html>
            <head>
              <meta charset="UTF-8" />
              <link rel="stylesheet" href="/style.css">
              <title>Settings</title>
            </head>
            <body>
                <h1>Settings</h1>
                <form method="GET">
                  <label>Device ID</label><br />
                  <input type="text" readonly value="%s" disabled><br />
          """ % str(deviceUniqueId)
        configStructure = configStore.getConfigStructureAndDefaults()
        for key in configStructure:
            content += """\
                <label>%s</label><br />
                <input type="text" name="%s" value="%s" required minlength="1"><br />
                """ % ( configStructure[key]['name'],
                        key,
                        str(configStore.getConfig(key)),
                )

        content += """\
            <br /><br /><input type="submit" value="Save & Reboot" class="button" style="background-color: green;">
                    </form>
                    <br /><br /><a href="/" class="button" type="button" style="background-color: grey;">&lt; Back</a><a href="/factoryReset" class="button" type="button" style="background-color: red;">Factory Reset</a>
                </body>
                </html>
        """
        await response.start_html()
        await response.send(content)

@app.route('/factoryReset')
async def route_reset(request, response):
    configStore.deleteConfig()
    asyncio.create_task(rebootAsync())
    await response.redirect('/rebooting')

app.run(host='0.0.0.0', port=80, loop_forever=False)

'''
OSC

See protocol.py for the message handling, and the Readme for the message reference.
The outstation listens on every address it has, and only ever sends to the server that last spoke to it.
'''

MAX_DGRAM_SIZE = 1472

def oscMessageReceived(timetag, data):
    oscaddr, tags, args, src = data
    srcIp = src[0] if isinstance(src, (tuple, list)) else str(src)
    if (not proto.on_message(oscaddr, args, srcIp)):
        print("[OSC] Ignored message", oscaddr, tags, args, "from", srcIp)

async def oscServer(port):
    global oscSocket
    print("[OSC] Starting UDP server on port", port)
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setblocking(False)
    sock.bind(socket.getaddrinfo("0.0.0.0", port)[0][-1])
    oscSocket = sock

    p = select.poll()
    p.register(sock, select.POLLIN)
    poll = getattr(p, "ipoll", p.poll)

    print("[OSC] Entering polling loop...")
    setState(1)
    while True:
        try:
            for res in poll(1):
                if res[1] & select.POLLIN:
                    buf, addr = sock.recvfrom(MAX_DGRAM_SIZE)
                    handle_osc(buf, addr, dispatch=oscMessageReceived)
                elif res[1] & (select.POLLERR | select.POLLHUP):
                    print("[OSC] Unexpected socket error")
            proto.tick() # Retransmits any state change the server has not yet acknowledged
            await asyncio.sleep(0.0)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            # Nothing that goes wrong with a single packet should be able to stop the outstation
            print("[OSC] Error in polling loop", e)
            await asyncio.sleep_ms(50)

'''
Function to set LEDs based on last connected state
'''
async def isConnectedToAServer():
    secondsWithoutServer = 0
    while True:
        try:
            if (not nic.isconnected()):
                LEDFlash(getLEDIdByName("RED-STATUS"))
            else:
                LEDOn(getLEDIdByName("RED-STATUS"))

            if (proto.server_alive()):
                # Heard from a server in the last 5 seconds
                secondsWithoutServer = 0
                LEDOn(getLEDIdByName("AMBER-STATUS"))
            elif (secondsWithoutServer > 600):
                # After 10 minutes of no messages, just turn the LED off as it's a sort of "sleep" state
                LEDOff(getLEDIdByName("AMBER-STATUS"))
            else:
                secondsWithoutServer += 1
                LEDFlash(getLEDIdByName("AMBER-STATUS"))
        except Exception as e:
            print("[MAIN] Error updating status LEDs", e)
        await asyncio.sleep_ms(1000)

asyncio.create_task(isConnectedToAServer())  

'''
Firmware updates over the network - see updater.py and boot.py
'''
updateInProgress = False
async def runUpdate(serverIp, httpPort):
    global updateInProgress
    newVersion = None
    try:
        print("[UPDATE] Fetching firmware from", serverIp, httpPort)
        LEDFlash(getLEDIdByName("OUTSTATION-STANDBY"))
        LEDFlash(getLEDIdByName("OUTSTATION-GO"))
        newVersion = await updater.stage(serverIp, httpPort, VERSION)
    except Exception as e:
        print("[UPDATE] Failed, staying on", VERSION, "-", e)
        updater.record_failure(None, e)
    if (newVersion is None):
        updateInProgress = False
        applyState(proto.state) # Put the lights back as they were
        return
    print("[UPDATE] Firmware", newVersion, "downloaded and verified - restarting to install it")
    await rebootAsync()

def updateRequested(serverIp, httpPort):
    # Only while idle, so that an update can never interrupt a cue
    global updateInProgress
    if (updateInProgress or proto.state != 1 or configStore.getConfig("update-allow") == "0"):
        print("[UPDATE] Request ignored")
        return
    updateInProgress = True
    asyncio.create_task(runUpdate(serverIp, httpPort))

proto.on_update_request = updateRequested

rebootRequested = False
def rebootRequestedByServer():
    # The server (from the Devices page) has asked for a restart
    global rebootRequested
    if (rebootRequested):
        return
    rebootRequested = True
    print("[MAIN] Restart requested by server")
    asyncio.create_task(rebootAsync())

proto.on_reboot_request = rebootRequestedByServer

# How long newly installed firmware has to hear from a server before it is judged not to work
UPDATE_TRIAL_SECONDS = 180
async def confirmUpdate():
    if (not updater.on_trial()):
        return
    print("[UPDATE] Running newly installed firmware on trial")
    for i in range(UPDATE_TRIAL_SECONDS):
        if (proto.server_alive()):
            updater.confirm()
            print("[UPDATE] New firmware confirmed")
            return
        await asyncio.sleep_ms(1000)
    print("[UPDATE] No server heard from - restarting to put the previous firmware back")
    reboot()

asyncio.create_task(confirmUpdate())

'''
Watchdog

If the main loop ever stops running (a crash, a hang in a driver) the watchdog hard resets the board after 8 seconds, so an outstation cannot be left frozen with its lights stuck.
It cannot be stopped once started, which gets in the way when working on the device over USB: to boot without it, hold the standby button while powering on, or set the watchdog setting to 0.
'''
watchdog = None
standbyButtonHeldAtBoot = BUTTONS[0]['var'].value() == 0
if (configStore.getConfig("mainlogic-watchdog") != "0" and not standbyButtonHeldAtBoot):
    try:
        watchdog = machine.WDT(timeout=8000)
        print("[MAIN] Watchdog enabled")
    except Exception as e:
        print("[MAIN] Could not start watchdog", e)
else:
    print("[MAIN] Watchdog disabled")

async def feedWatchdog():
    while True:
        if (watchdog is not None):
            watchdog.feed()
        await asyncio.sleep_ms(1000)

asyncio.create_task(feedWatchdog())

def handleTaskException(loop, context):
    # An exception escaped from a background task - log it rather than lose it silently
    print("[MAIN] Unhandled exception in task", context.get("message"))
    try:
        sys.print_exception(context["exception"])
    except:
        pass

try:
    asyncio.get_event_loop().set_exception_handler(handleTaskException)
except Exception as e:
    print("[MAIN] Could not set exception handler", e)

'''
    MAIN LOOP
'''

try:
    asyncio.run(oscServer(int(configStore.getConfig("osc-recieveport"))))
    print("[MAIN] Main loop ended unexpectedly")
except KeyboardInterrupt:
    # Stopped from the USB console. If the watchdog is running it will reset the board shortly
    print("[MAIN] Stopped by keyboard interrupt")
    raise
except Exception as e:
    print("[MAIN] Main loop crashed")
    try:
        sys.print_exception(e)
    except:
        pass
# Only reached if the main loop ended or crashed - restart rather than sit dead
time.sleep(2)
reboot()

