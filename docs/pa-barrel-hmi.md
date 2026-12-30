# PA Material Flow

The **Material Flow** tile in Monitoring PA opens `/monitoring/pa/barrels`. The English V8.2 panel supports two independent modes. Click **Live** to inspect a physical R8 or **Simulation** to interact with the paired preview. A signed-in user's explicit choice of Simulation is remembered in that tab.

## Live

Open `/monitoring/pa/barrels?mode=live` with a Farmplast account authorized for PA monitoring. Select the equipment, valves, pump, or mixer labels for details and recipes. The display shows PLC commands. Position switches, vacuum and motor feedback require corresponding hardware. This P1 firmware maps outputs to V1–V5 and Pump 1. P2 is unassigned. The original hardware map has no silo register definitions. Missing values stay unknown.

The W5500 uses DHCP, DNS, NTP and outbound HTTPS on TCP 10000. A separate task publishes one 212-byte V8 Snapshot approximately every 400 ms. The control loop copies state into a single overwrite queue. It never waits on the network. Only the local panel can send commands or acknowledge the panel watchdog. No network listener runs on the PLC.

The MSI gateway accepts a provisioned, device-only bearer token on `POST /v1/ingest/pa-r8` and keeps the latest frame in RAM. A separate server read credential protects `GET /v1/read/pa-r8`. The Farmplast PA operator endpoint `GET /api/pa-climate-msi?view=material-flow` verifies the signed-in user and checks the PA allowlist. Browsers receive no device or gateway credentials. Visible tabs poll every 500 ms. A sample expires at 3.5 seconds including the browser round trip. The page clears stale data and stays in Live until the operator changes mode.

## Provisioning the Ethernet build

1. Use a private build directory outside the repository with an independent random 32-byte device key written as 64 lowercase hex characters to `device.key`. Restrict access to this directory, including the application image. Never publish a provisioned image, source staging tree or key to the web client.
2. Run `firmware/pa-r8-ethernet/build.ps1 -Source <original-V8-folder> -PrivateRoot <private-folder>` with PowerShell 7, the original ESP32 Arduino 3.3.12 toolchain and trusted ISRG X1 and X2 roots. This builds the controller only. It performs no serial operations.
3. On the existing MSI host, `telemetry/install-pa-r8.ps1` is the one-time migration from the verified pre-R8 gateway. Stage the reviewed gateway modules and the matching device key in its private directory. The migration checks for active firmware jobs, backs up the old configuration and rolls back on initial health check failure.
4. Use the existing isolated bench procedure for a verified app0-only update. Keep the original bootloader, partition table, local settings and physical HMI firmware. Confirm increasing local RX and ACK counters, output status, Ethernet and server receipt before commissioning.

The passive USB log includes `eth=204` for an accepted report and an increasing `sent` count. Negative codes indicate link down (-1), DHCP pending (-2), time sync pending (-3), connecting (-4), network or TLS failure (-5), Ethernet initialization failure (-6), task allocation failure (-7), or expired sample (-8). Other positive codes are HTTP responses.

## Simulation

The simulation runs locally in this tab and has no connection to plant equipment.

- Select a machine to change its participation and hopper timers or request a single feed.
- Select a mixer body for batch settings or its name for the recipe. Select the central tank to change the source and fill settings.
- Select a silo for its sensor details, bus settings and diagnostics. Select a valve, pump or the crusher for the corresponding control or information window. The firmware determines which controls are enabled for each channel.
- Use the panel keypad or type digits. Enter applies a valid value and Escape closes the current window. The brightness slider accepts dragging.
- **Save locally** commits the draft in the simulated controller. Its validated settings record is kept in session storage for this tab. A reload restores those settings if storage is available. Active commands, output states, open windows and unfinished edits reset on reload.

## Integration

`firmware/pa-hmi-v82/browser.cpp` wraps the original `host/plc/pair.cpp` and uses the panel's own hit targets and touch handler. The build specializes temporary headers for English and removes the language switch. The module imports no external functions. The browser supplies pointer and key events and advances the paired firmware in 50 ms steps while the tab is visible.

| View | Visible rows of the 1280 × 800 framebuffer |
| --- | --- |
| Main diagram | 74–710 |
| Equipment, settings, help and keypad dialogs | 75–724 |
| Service pages with their own tabs and return button | 0–799 |

Pointer coordinates account for the displayed area, scale and margins. Both the web view and the native input layer exclude the two hidden rows of controls.

## Rebuilding

Vite uses the checked-in WebAssembly asset. To regenerate it with Node and Zig 0.13.0, use the original V8.2 package containing `JC8012P4A1_HMI`, `controller/Waveshare_R8`, `host/browser` and `host/plc`.

```sh
node firmware/pa-hmi-v82/build.mjs <v8.2-source-directory> <zig-executable>
node firmware/pa-r8-ethernet/frame-test.mjs <v8.2-source-directory> <zig-executable>
cd client
node --test tests/pa-material-flow*.test.mjs
```

The Inter font license is included in `client/public/pa-hmi-Inter-OFL.txt`.
