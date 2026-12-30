# PA Material Flow

The PA overview and breadcrumb use **Material Flow**. Existing links to `/monitoring/pa/barrels` still work. The page contains the English V8.2 process diagram, with the Farmplast site navigation around it.

## Display

`firmware/pa-hmi-v82/render.cpp` uses the panel's native `Screen::englishCaptions` and `Screen::workBoard` from the JC8012P4A1_HMI V8.2 source package. The 1280×637 canvas displays rows 74 through 710 of the 1280×800 framebuffer. The page fits the diagram to the available area while preserving the panel proportions.

The WebAssembly module exports only memory and a render function. It has no imports, timers, touch handlers, PLC transport or controller simulator. The web app supplies four whole percentages, a silo alarm mask and three mixer feedback values from the existing PA snapshot adapter. Unknown levels use -1. Mixer values represent unknown (0), stopped (1), running (2) and fault (3). A fault takes precedence over motion feedback.

The PA cabinet currently has no telemetry source in `plant.js`. The panel shows its native English disconnected view. Stale data and test snapshots clear previous readings. Missing settings, pump pressures, machine states and tank levels remain unavailable.

## Rebuilding the display module

The checked-in module is sufficient for a normal Vite build. To regenerate it from the original V8.2 package, use Zig 0.13.0 and Node from the repository root. The source directory contains `JC8012P4A1_HMI` and `host/browser`.

```sh
node firmware/pa-hmi-v82/build.mjs <v8.2-source-directory> <zig-executable>
cd client
node --test tests/pa-material-flow*.test.mjs
```

The build specializes temporary copies of the headers for English and removes the footer. The pixel reference comes from the original V8.2 `host/plc/pair.wasm` preview. After initialization, advance 25 steps, select English at (895, 37), confirm at (970, 664), advance 30 steps, disconnect the simulated link and advance 90 steps. The build and tests compare the SHA-256 of the visible RGB565 bytes with that reference.

The embedded Inter font license is included in `client/public/pa-hmi-Inter-OFL.txt`.
