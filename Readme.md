# CueB Gen 2 - version 8 onwards

This is the code for the CueB Gen 2. It is a different architecture to [Gen 1](https://github.com/bstudios/CueB/tree/Gen1), and is based on networked outstations which are W5500 EVB Raspberry Pi Pico boards from Wiznet.

The code is split into three parts:

- `device` - the code that runs on the Pico outstation, in Micropython
- `server` - an electron app, which serves a web interface and communicates with the outstations
- `client` - a React web interface, which is served by the server

## Communication with Outstations

Communication between the server and the outstations is OSC over UDP. This is version 2 of the protocol (firmware 8.1.0 onwards) - **the server and the outstation firmware must be updated together**, as it is not compatible with earlier firmware.

The principles are:

- **A cue is applied at most once, and never late.** Every command carries a sequence number, so repeats and stragglers are recognised and ignored. A cue that cannot be delivered within 2 seconds is abandoned and reported to the operator as failed, rather than turning up later.
- **A cue is sent more than once up front.** Rather than waiting to find out that a packet was lost, an unconfirmed cue is repeated 15ms and 40ms after it was first sent, and then on a back-off.
- **Nothing is broadcast**, apart from the single packet the server sends to scan for outstations. An outstation only ever talks to the server that last spoke to it, so with no server running it is silent.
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
| `/cueb/ack`      | Server → Outstation | `bootId`, `version`                                                     |
| `/cueb/discover` | Server → Broadcast  | `replyPort`                                                             |
| `/cueb/status`   | Outstation → Server | `uid`, `bootId`, `version`, `state`, `session`, `seq`, `needAck`, `firmware` |

- `session` is a random number the server picks each time it starts, and `seq` increases with every cue it sends. An outstation applies a `/cueb/set` only if the session is different to the last one it applied, or the `seq` is higher.
- `session` and `seq` in `/cueb/status` are those of the last cue the outstation applied. This is how the server knows a cue has landed - it does not rely on the state, as that may already have moved on (a go that has timed out, for example).
- `bootId` is a random number the outstation picks each time it boots, and `version` increases every time its state changes.
- `needAck` is 1 when the outstation has changed state by itself and has not yet been told that the server has seen it.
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
    Server->>Outstation: /cueb/ack (bootId, version)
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

### Finding outstations

"Scan Network" sends one `/cueb/discover` to the broadcast address of each network the server is connected to (on port 53001). Every outstation that hears it replies directly to the server with its `/cueb/status`.

### Trying it without hardware

`python3 device/simulator.py` runs the real outstation protocol code on the same computer as the server - add it to the server as a device with the IP address 127.0.0.1. See the top of the file for options.

### Outstation status lights

| LED State | Color | Status                                              |
| --------- | ----- | --------------------------------------------------- |
| On        | 🔴    | Connected to network, and has IP                    |
| On        | 🟡    | Received message from server in last 5 seconds      |
| Flashing  | 🔴    | Disconnected from network                           |
| Flashing  | 🟡    | No messages received from server in last 5 seconds  |
| Off       | 🔴    | No network                                          |
| Off       | 🟡    | No messages received from server in last 10 minutes |

## Client / Server code

The server runs as an electron app, and serves the client code. The client code is a React app.

The server code is in the `server` directory, and the client code is in the `client` directory.

The key file in the server code is `osc.ts` which handles all the OSC communication with the outstations.

### Tests

- `npm test` in the `server` directory tests the server side of the protocol, including an end to end test against the simulated outstation (which needs `python3`).
- `python3 -m unittest discover -s device/tests` tests the outstation side of the protocol.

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
- `postcss` - CSS processing
- `vite` (v5.1.0) - Build tool

### Updating

- Bump package.json version for client & server
- Commit to gen2 branch and push
- Create and publish a new release
- (Github action will add files to release)


## Tracking deployed outstations

List of outstations produced is in the wiki: https://github.com/bstudios/CueB/wiki
