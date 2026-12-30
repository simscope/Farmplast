# PA Material Flow

The **Material Flow** tile in Monitoring PA opens `/monitoring/pa/barrels`. The Simulation label identifies an interactive English HMI V8.2 with the controller model from the V8.2 preview. There is no physical PLC connection. Commands, settings and alarms are local to the simulation.

## Using the screen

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
cd client
node --test tests/pa-material-flow*.test.mjs
```

The Inter font license is included in `client/public/pa-hmi-Inter-OFL.txt`.
