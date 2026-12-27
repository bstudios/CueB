# CueB Gen 2 - version 8 onwards

CueB is a cue light system for theatre. The DSM (deputy stage manager) sends **standby** and **go** cues from a computer to **outstations** around the building - small boxes with a red standby light, a green go light and a button for the operator to acknowledge with.

This is the code for CueB Gen 2. It is a different architecture to [Gen 1](https://github.com/bstudios/CueB/tree/Gen1), and is based on networked outstations which are W5500 EVB Raspberry Pi Pico boards from Wiznet, running MicroPython 1.29.

The code is split into three parts:

- `device` - the code that runs on the Pico outstation, in Micropython
- `server` - an electron app, which serves a web interface and communicates with the outstations
- `client` - a React web interface, which is served by the server

## Contents

**Using it**

- [Downloads](#downloads)
- [Getting started](#getting-started)
- [Operating](#operating)
- [Hotkeys](#hotkeys)
- [A second server, for monitoring and as a spare](#a-second-server-for-monitoring-and-as-a-spare)
- [Outstations](#outstations) - lights, settings, firmware updates, diagnostics
- [Network requirements](#network-requirements)
- [Troubleshooting](#troubleshooting)

**Working on it**

- [How it works: communication with outstations](#how-it-works-communication-with-outstations)
- [Development](#development) - code, tests, simulator, building and releasing
- [Tracking deployed outstations](#tracking-deployed-outstations)

## Downloads

These always download the latest release:

- [Mac (Apple silicon)](https://github.com/bstudios/CueB/releases/latest/download/CueB-mac-apple-silicon.zip)
- [Mac (Intel)](https://github.com/bstudios/CueB/releases/latest/download/CueB-mac-intel.zip)
- [Windows](https://github.com/bstudios/CueB/releases/latest/download/CueB-windows.zip)
- [Linux (.deb)](https://github.com/bstudios/CueB/releases/latest/download/CueB-linux.deb)
- [Outstation firmware](https://github.com/bstudios/CueB/releases/latest/download/cueb-outstation-firmware.zip) - only needed to set up a new outstation over USB

The apps are not signed with an Apple or Microsoft certificate. On a Mac, the first time the app is opened it has to be approved: right click the app and choose Open (or, on recent versions of macOS, try to open it and then use System Settings > Privacy & Security > Open Anyway). Windows shows a "Windows protected your PC" prompt - choose More info, then Run anyway.

## Getting started

1. **Set up the outstations.** A new outstation, or one running firmware older than 8.1.0, needs its firmware installed over USB once - see [device/Readme.md](device/Readme.md). After that, firmware is updated over the network.
2. **Connect everything to the same network.** The outstations need a DHCP server on the network to give them an address. See [Network requirements](#network-requirements).
3. **Start the CueB app** on the DSM's computer. Its window shows the address of the web interface (for example `http://192.168.1.10:8080`). Open that address in a browser - on the same computer, or any other computer or tablet on the network.
4. **Add the outstations** on the Devices page. "Scan Network" lists the outstations it can find; add each with "Add Device", giving its IP address (and its port, if it has been changed from 53001). Once an outstation has been heard from, CueB remembers it by its unique ID and follows it if its IP address later changes.
5. **Name them.** An outstation's name is set on its own settings page (see [Outstations](#outstations)); "Sync Device" in its menu on the Devices page then fetches it.
6. **Operate** from the Operate page.

## Operating

The Operate page has a column for each outstation, and a Master column.

| Button  | What it does                                                                                                   |
| ------- | -------------------------------------------------------------------------------------------------------------- |
| Standby | Flashes the outstation's red light, until the operator presses their button to acknowledge - then it is steady |
| Go      | Lights the outstation's green light. It goes out by itself after 3 seconds (this can be changed, see settings) |
| Reset   | Turns the outstation's lights off                                                                              |
| Preset  | Adds the outstation to, or removes it from, the group that the Master column's buttons act on                  |

- **The buttons do not toggle.** Standby always means standby and Go always means go, so a double press, or two people pressing at once, cannot cancel a cue. Pressing Go again while the green light is on re-fires it (the 3 seconds start again). Use Reset to clear.
- **Master Standby and Go** send that cue to every outstation that has been preset, together. Master Clear empties the preset group.
- **A button shows dots** while its cue is on its way. This is normally too brief to see.
- **"Not delivered"** appears in an outstation's column if it did not confirm a cue within 2 seconds. The cue has been abandoned and will not turn up late - press the button again if it is still wanted.
- **"Device Disconnected"** replaces an outstation's buttons when nothing has been heard from it for 3.5 seconds.
- **"Disconnected from server"** appears across the page, and the buttons are disabled, if the browser loses its connection to the CueB app. What is shown may be out of date until it reconnects, which it does by itself.
- **Panic**: an operator can double press the go button on their outstation to get the DSM's attention. Both of its lights come on and its column shows "Panic Mode" with a Reset button.

## Hotkeys

Every button on the Operate page (Standby, Preset, Go and Reset for each device, and Standby, Clear and Go for the master channel) can be given a key or key combination on the Setup page, so that a keyboard or programmable keypad can be laid out for the DSM. The key is shown on its button.

- A key does exactly what clicking its button does. Holding a key down does not repeat it. A key does nothing while its button is not on screen or is disabled - for example Standby and Go for an outstation that is disconnected or in panic.
- Hotkeys work while the Operate page is open and is the window being typed into - they are not picked up while another program or browser tab is in front. When that is the case, and any hotkeys are set, the Operate page shows a "Hotkeys are not working" warning until it is clicked on.
- Keys are recorded by their position on the keyboard rather than the character they type, so they are unaffected by keyboard layout and caps lock, and the number pad is separate from the number row. F13 to F24 can be used, which suits a programmable keypad as nothing else uses them.
- They are saved on the server (in the `hotkeys` table), so they are the same on every computer used to operate.

Setting them up: on the Setup page, click the button in the table for the cue you want, then press the key or key combination. Escape cancels, and the × beside a key removes it. Giving a button a key that is already in use moves the key to it.

## A second server, for monitoring and as a spare

More than one computer can run the CueB app against the same outstations at the same time. This gives:

- **A second place to watch from** - for example a stage manager following what the DSM is doing.
- **A spare** - if the DSM's computer fails, the second one is already running, already connected and already showing the current state, and can take over at once. There is nothing to switch over.

To set it up, install and start CueB on the second computer and add the same outstations on its Devices page, exactly as on the first.

Good to know:

- Both show the same state. Every change - a cue from either server, an operator's button press, a go light timing out - is sent to both straight away.
- **Both can send cues**; there is no "read only" mode. If the two send different cues to the same outstation at the same moment, the last to arrive wins. For monitoring, simply do not press anything.
- The two do not share settings. Device lists and [hotkeys](#hotkeys) are set up on each, and the master preset group belongs to each browser.
- Each carries its own outstation firmware, so keep both on the same version of CueB - otherwise each will offer to "update" the outstations to its own version.
- Up to 4 servers can be used with an outstation at once.
- Only one copy of the app can run on any one computer. (Any number of browsers can use the same server, which is the simpler way to get a second screen when a spare is not the aim.)

## Outstations

### Status lights

| LED State | Color | Status                                              |
| --------- | ----- | --------------------------------------------------- |
| On        | 🔴    | Connected to network, and has IP                    |
| On        | 🟡    | Received message from server in last 5 seconds      |
| Flashing  | 🔴    | Disconnected from network                           |
| Flashing  | 🟡    | No messages received from server in last 5 seconds  |
| Off       | 🔴    | No network                                          |
| Off       | 🟡    | No messages received from server in last 10 minutes |

### Buttons

| Action                              | What it does                                                    |
| ----------------------------------- | --------------------------------------------------------------- |
| Press standby while it is flashing  | Acknowledges the standby                                        |
| Double press go                     | Panic - asks for the DSM's attention. Double press again to end |
| Hold standby while plugging in      | Starts without the watchdog (for working on it over USB)        |

### Settings

Each outstation has its own web page at its IP address (for example `http://192.168.1.50`), with Information and Settings. Saving settings restarts the outstation.

| Setting                             | Default | Notes                                                                                   |
| ----------------------------------- | ------- | --------------------------------------------------------------------------------------- |
| Device Name                         | cueb    | Shown in CueB after "Sync Device"                                                       |
| OSC Recieve Port                    | 53001   | The UDP port it listens on. "Scan Network" looks on the default, and on any port already used by an outstation in the project |
| Auto turn off green light           | 3       | Seconds before the go light clears itself. 0 leaves it on until Reset                   |
| Watchdog                            | 1       | Restart automatically if it freezes. 0 turns this off                                   |
| Allow network firmware updates      | 1       | 0 makes it refuse firmware updates from a server                                        |

The serial number, and optionally a MAC address, are in a `device.json` file on the outstation - see [device/Readme.md](device/Readme.md). Neither that nor the settings are changed by a firmware update. "Factory Reset" on the settings page puts the settings back to their defaults.

There is no password on an outstation's web page or on the CueB web interface: anyone on the network can use them. Keep the cue light system on a network that only the show's equipment is on.

### Firmware updates over the network

Each version of the server carries the outstation firmware that matches it. When an outstation reports a different version, the Devices page offers to update it (and the Operate page mentions it). Updating takes under a minute per outstation, during which it restarts - so not during a show. An outstation only accepts an update while it is idle.

```mermaid
sequenceDiagram
  participant Server
  participant Outstation
  Server->>Outstation: /cueb/update (httpPort)
  Outstation->>Server: GET /firmware/manifest.json
  loop Each file in the manifest
    Outstation->>Server: GET /firmware/files/...
    Note right of Outstation: Checked against the size and SHA-256 in the manifest
  end
  Note right of Outstation: Restarts. boot.py keeps the old files and swaps in the new ones
  Server->>Outstation: /cueb/ping
  Outstation->>Server: /cueb/status (new firmware version)
  Note right of Outstation: Heard from a server: update confirmed, old files deleted
```

The update is built so that a bad one cannot leave an outstation needing a USB cable:

- Nothing on the outstation is changed until every file has been downloaded and verified.
- The old firmware is kept until the new firmware has started and heard from a server. If it crashes, hangs (the watchdog restarts it) or cannot reach a server within 3 minutes, the old firmware is put back on the next boot and the Devices page shows the update as failed.
- Losing power at any point during the swap, or the roll back, is recovered from on the next boot.
- `boot.py`, which does the swap and the roll back, is never replaced by an update. Neither are `config.json` (settings) or `device.json` (serial number and MAC address of that board).

Anyone on the network who can reach an outstation can ask it to update from their own computer, in the same way that they can already send it cues - there is no authentication. Updates can be refused on an outstation with the "Allow the server to update this device's firmware" setting on its settings page.

The first installation of firmware 8.1.0 or later has to be done over USB, as earlier firmware does not know how to update itself.

### Diagnostics

The menu on each device in the Devices page has:

- **Diagnostics** - how long the outstation has been running, why it last restarted (power on or watchdog), its temperature, the result of its last firmware update, counters (cues applied, repeats, retransmissions, failed sends) and the log of its last crash. The same information is on the outstation's own web page under "Information".
- **Restart** - restarts the outstation.

### Watchdog

An outstation restarts itself if it stops running for 8 seconds, so that it cannot be left frozen with its lights stuck on. If it crashes outright it records the error (shown under Diagnostics) and restarts.

## Network requirements

| What                         | Port                              | Used for                                                              |
| ---------------------------- | --------------------------------- | --------------------------------------------------------------------- |
| Server, UDP                  | 53100                             | Everything the outstations send back. Fixed - CueB will not start if another program has it |
| Server, TCP                  | 8080 (the next free port if taken) | The web interface, and outstations downloading firmware updates. The app's window shows the port in use |
| Outstation, UDP              | 53001 (can be changed)            | Cues and pings from servers                                           |
| Outstation, TCP              | 80                                | Its own web page, and "Sync Device" and "Diagnostics" in CueB         |

- The server computer's firewall must allow the two server ports in. Windows may ask about this the first time CueB runs - allow it, or the outstations will all show as disconnected.
- Outstations get their address by DHCP, and keep restarting until they have one.
- "Scan Network" works within the networks the server computer is directly connected to. Outstations elsewhere can still be added by IP address, as long as the two can reach each other.
- Wired connections are best for the server. Everything is sent directly between the server and each outstation (nothing is broadcast), so Wi-Fi works, but a cue is only as prompt as the link it travels over.
- In normal running each outstation exchanges one small packet with each server, each way, about once a second.

## Troubleshooting

| What you see                                              | What to check                                                                                                                                                         |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Outstation shows "Device Disconnected"                    | Its lights: red flashing means it has no network; amber flashing means it has a network but is not hearing a server. Then its IP address and port on the Devices page, and the server's firewall (UDP 53100) |
| All outstations disconnected, but their web pages open     | The server's firewall is blocking UDP port 53100, or the outstations are running firmware older than 8.1.0                                                             |
| "Scan Network" finds nothing                              | The outstation is on a different network to the server, has had its port changed to one no outstation in the project uses, or is running firmware older than 8.1.0. Add it by IP address instead               |
| "Go not delivered" / "Standby not delivered"              | The outstation did not answer within 2 seconds. If it keeps happening, open its Diagnostics and look at the network between it and the server                          |
| "Disconnected from server" in the browser                 | The CueB app has been closed or its computer is unreachable. The page reconnects by itself                                                                            |
| Hotkeys do nothing                                        | The Operate page must be open and be the window being typed into - a "Hotkeys are not working" warning shows when it is not. Click on the page                        |
| "Update failed" on a device                               | Open its Diagnostics: "Last firmware update" says why. It must be idle (no standby or go showing) to update, and must have "Allow network firmware updates" on        |
| "Firmware update available" will not go away              | Another server on a different version of CueB is also in use - see [A second server](#a-second-server-for-monitoring-and-as-a-spare)                                  |
| "CueB cannot start" naming UDP port 53100                 | Another program is using the port. Close it and start CueB again                                                                                                      |
| Starting CueB a second time just shows the first window   | Intended: only one copy can run on a computer                                                                                                                         |
| An outstation keeps restarting                            | Diagnostics shows why it last restarted and its last crash. Restarting over and over with the red light flashing means it cannot get an address by DHCP            |

## How it works: communication with outstations

Communication between the server and the outstations is OSC over UDP. This is version 2 of the protocol (firmware 8.1.0 onwards) - **the server and the outstation firmware must be updated together**, as it is not compatible with earlier firmware.

The principles are:

- **A cue is applied at most once, and never late.** Every command carries a sequence number, so repeats and stragglers are recognised and ignored. A cue that cannot be delivered within 2 seconds is abandoned and reported to the operator as failed, rather than turning up later.
- **A cue is sent more than once up front.** Rather than waiting to find out that a packet was lost, an unconfirmed cue is repeated 15ms and 40ms after it was first sent, and then on a back-off.
- **Nothing is broadcast**, apart from the single packet the server sends to scan for outstations. An outstation only ever talks to servers that have spoken to it in the last few seconds, so with no server running it is silent.
- **Outstations are recognised by their unique ID**, not their IP address, so they are followed if DHCP gives them a new address.

The server listens on UDP port 53100, and tells the outstations to reply to that port in every message it sends. Outstations listen on port 53001 unless configured otherwise. All numbers are sent as 32 bit integers.

The outstation side is in `device/protocol.py` and the server side is in `server/src/osc.ts`.

### Outstation States

Each individual outstation is responsible for managing its own state. Outstations boot in state 0 and move to state 1 once they are running.

| State Number | State Name             | Red Button LED 🔴 | Green Button LED 🟢 | Remarks                                       |
| ------------ | ---------------------- | ----------------- | ------------------- | --------------------------------------------- |
| 0            | Error                  |                   |                     | Outstation boots in this state                |
| 1            | Ready                  |                   |                     | Outstation is idle                            |
| 2            | Unacknowledged Standby | ⚡                |                     | DSM is waiting for acknowledgement of standby |
| 3            | Acknowledged Standby   | 🔴                |                     | Outstation has acknowledged                   |
| 4            | Unacknowledged Go      |                   | ⚡                  | (not used)                                    |
| 5            | Acknowledged Go        |                   | 🟢                  | Will auto-reset after configured time         |
| 6            | Panic/Vegas            | 🔴                | 🟢                  | User trying to get attention of DSM           |
| 7            | Identify/Flash         | ⚡                | ⚡                  | To identify an outstation                     |

### Messages

| Address          | Direction           | Arguments                                                               |
| ---------------- | ------------------- | ----------------------------------------------------------------------- |
| `/cueb/ping`     | Server → Outstation | `session`, `replyPort`                                                  |
| `/cueb/set`      | Server → Outstation | `session`, `seq`, `state`, `replyPort`                                  |
| `/cueb/ack`      | Server → Outstation | `session`, `bootId`, `version`                                          |
| `/cueb/discover` | Server → Broadcast  | `replyPort`                                                             |
| `/cueb/update`   | Server → Outstation | `httpPort`                                                              |
| `/cueb/reboot`   | Server → Outstation | `session`                                                               |
| `/cueb/status`   | Outstation → Server | `uid`, `bootId`, `version`, `state`, `session`, `seq`, `needAck`, `firmware` |

- `session` is a random number the server picks each time it starts, and `seq` increases with every cue it sends. An outstation applies a `/cueb/set` only if its `seq` is higher than the last one it applied from that session.
- `session` and `seq` in `/cueb/status` are those of the server being replied to, and the last cue from it that the outstation applied. This is how the server knows a cue has landed - it does not rely on the state, as that may already have moved on (a go that has timed out, for example).
- `bootId` is a random number the outstation picks each time it boots, and `version` increases every time its state changes.
- `needAck` is 1 when the outstation's state has changed and the server being told has not yet confirmed that it has seen it.
- `uid` is the unique ID of the board and `firmware` is the firmware version, both as strings.

### Server changes outstation state (a cue)

```mermaid
sequenceDiagram
  participant Client
  participant Server
  participant Outstation
  Client->>Server: User presses button
  loop At 0, 15, 40, 100, 200, 400, 800 and 1600ms, until confirmed
    Server->>Outstation: /cueb/set (session, seq, state)
    Note right of Outstation: Applied the first time only
    Outstation->>Server: /cueb/status (carrying session, seq)
  end
  Note left of Server: Not confirmed after 2 seconds: cue abandoned and shown as failed
```

### Outstation changes own state

If a user presses a button on an outstation (or the go light times out), it tells the server straight away and repeats it until the server acknowledges.

```mermaid
sequenceDiagram
  participant Outstation
  participant Server
  Note right of Outstation: User presses button
  loop At 0, 30, 80, 200 and 500ms, until acknowledged
    Outstation->>Server: /cueb/status (needAck = 1)
    Server->>Outstation: /cueb/ack (session, bootId, version)
  end
  Note right of Outstation: If still not acknowledged, the next ping picks it up
```

### Keeping in step

The server pings each outstation about once a second (every 3 seconds if it is offline), and the outstation always answers with its full status. This one exchange detects outstations going offline (nothing heard for 3.5 seconds), repairs any state that has got out of step, and tells the outstation that a server is there.

```mermaid
sequenceDiagram
  participant Server
  participant Outstation
  Server->>Outstation: /cueb/ping (session, replyPort)
  Outstation->>Server: /cueb/status
```

### More than one server

Several servers, on different computers, can use the same outstations at once - a second operating position, or a spare ready to take over. Each is added to the outstations in the usual way.

An outstation keeps track of every server that has spoken to it in the last 5 seconds (up to 4), by its session number. All of them are told about every change straight away - a button press, the go light timing out, or a cue from one of the other servers - and each is told again until it acknowledges. A repeat of one server's cue is still recognised after a cue from another.

The servers do not talk to each other, so their device lists and hotkeys are set up separately, and if two send different cues to the same outstation at the same moment the last to arrive wins. Only one copy of the server can run on any one computer.

### Finding outstations

"Scan Network" sends one `/cueb/discover` to the broadcast address of each network the server is connected to, on port 53001 and on any other port that an outstation already in the project uses. Every outstation that hears it replies directly to the server with its `/cueb/status`.

## Development

The server runs as an electron app, and serves the client code. The client code is a React app.

The server code is in the `server` directory, and the client code is in the `client` directory.

The key file in the server code is `osc.ts` which handles all the OSC communication with the outstations.

- `server/src/osc.ts` - the conversation with the outstations (cues, pings, discovery, tracking firmware updates)
- `server/src/oscCodec.ts` - encoding and decoding OSC messages
- `server/src/firmware.ts` - serves the outstation firmware
- `server/src/server.ts` - the API used by the web interface (tRPC, over HTTP and a websocket) and the web server
- `server/src/main.ts` - starts everything, as an Electron app
- `server/src/db` - the database (SQLite, through Drizzle): devices and hotkeys. Run `npm run generateMigrations` in `server` after changing the schema
- `client/src/Operate`, `Devices`, `Setup`, `Hotkeys` - the pages of the web interface
- `device` - the outstation firmware, described in [device/Readme.md](device/Readme.md)

### Running from source

1. `npm install` in both `client` and `server`.
2. `npm run build` in `client`, and copy `client/dist` to `server/public` (this is the web interface the app serves).
3. Optionally, `python3 device/build_firmware.py server/firmware` so that the server has firmware to offer outstations.
4. `npm start` in `server`.

To work on the web interface, `npm run dev` in `client` serves it on port 3000 with live reloading; point it at a running server on its Setup page.

### Trying it without hardware

`python3 device/simulator.py` runs the real outstation protocol code on the same computer as the server - add it to the server as a device with the IP address 127.0.0.1. See the top of the file for options.

Run several on different ports (`--port 53002` and so on) for several outstations. The simulator answers cues and pings like a real outstation, but does not take firmware updates and has no web page, so "Sync Device" and "Diagnostics" do not work with it.

### Tests

- `npm test` in the `server` directory tests the server side of the protocol, including an end to end test against the simulated outstation (which needs `python3`).
- `python3 -m unittest discover -s device/tests` tests the outstation side of the protocol and its firmware updates. If a desktop build of MicroPython is available (`micropython` on the PATH, or the `MICROPYTHON` environment variable pointing at one) it also runs that code, including the compiled firmware, on MicroPython itself - which is still not a substitute for trying a real outstation. Those tests are skipped if there is not one. CI runs them on both 1.29, which the outstations run, and 1.22, which they were first built with.

Both run on every pull request (the "Tests" workflow).

### Outstation firmware builds

`python3 device/build_firmware.py <folder>` packages the firmware into a folder with a `manifest.json`. With `--compile` the Python is compiled to MicroPython bytecode (`.mpy`) using `mpy-cross` (`pip install mpy-cross==1.29.0.post2`), which makes the firmware under half the size, quicker to start and lighter on memory. The release workflow does this. The compiled files load on any MicroPython from 1.20 onwards, so they suit outstations on 1.29 and any still on 1.22.

To have the server offer firmware when running it from source, build it into `server/firmware`: `python3 device/build_firmware.py server/firmware`.

### Releasing

1. Create and publish a release on GitHub with a tag of the form `v8.2.0`.
2. The "Build and Release" workflow builds everything with that version number (there is no need to edit the version in any file) and attaches the downloads to the release:
   - `CueB-mac-apple-silicon.zip`, `CueB-mac-intel.zip`, `CueB-windows.zip` and `CueB-linux.deb` - the server app, each including the web interface and the outstation firmware
   - `cueb-outstation-firmware.zip` - the outstation firmware on its own, for installing over USB

The same workflow runs on every pull request and push without publishing anything, and the builds can be downloaded from the workflow run's page.

### Package Dependencies

#### Server Packages

##### Core Framework
- `electron` (v28.2.3) - Desktop application framework
- `electron-forge` - Tool for building and publishing Electron apps
- `vite` - Build tool and development server

##### Communication
- `ws` (v8.16.0) - WebSocket client/server
- `cors` (v2.8.5) - Cross-origin resource sharing middleware
- `portfinder` (v1.0.32) - Port allocation utility

##### Database
- `better-sqlite3` (v9.4.1) - SQLite3 database driver
- `drizzle-orm` (v0.29.3) - TypeScript ORM
- `drizzle-kit` - Database migration tools

##### API Layer
- `@trpc/server` (v11.0.0-next-beta) - End-to-end typesafe API
- `zod` (v3.22.4) - TypeScript-first schema validation

##### Networking
- `ip` (v2.0.1) - IP address utilities

#### Client Packages

##### Core Framework
- `react` (v18.2.0) - UI library
- `react-dom` (v18.2.0) - React DOM renderer
- `react-router-dom` (v6.22.1) - Routing

##### UI Components
- `@mantine/core` (v7.5.3) - UI component library
- `@mantine/dates` - Date/time components
- `@mantine/form` - Form handling
- `@mantine/notifications` - Toast notifications
- `@tabler/icons-react` (v2.47.0) - Icon library

##### Data Management
- `@tanstack/react-query` (v5.21.7) - Data fetching/caching
- `@trpc/client` - tRPC client
- `@trpc/react-query` - React Query integration
- `dayjs` (v1.11.10) - Date manipulation

##### Development Tools
- `typescript` (v5.2.2) - TypeScript compiler
- `eslint` - Code linting
- `vitest` - Tests (server)
- `postcss` - CSS processing
- `vite` (v5.1.0) - Build tool

## Tracking deployed outstations

List of outstations produced is in the wiki: https://github.com/bstudios/CueB/wiki
