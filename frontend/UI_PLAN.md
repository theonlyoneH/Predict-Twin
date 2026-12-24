# UI polish plan (branch `ui-polish`)

Visual and motion pass only, `frontend/` only. Baseline: `main` at 02e10e2, 1440 and 390 px, light and dark.

Method: impeccable critique + audit and improve-animations, run in one context (no sub-agents). The two views were
therefore not independent. Design review came from the screenshots, measurements from the running app.

## Baseline facts

| Check | Result |
|---|---|
| Type check, 88 unit tests, build | pass |
| Fleet page, 5 twins | main thread 100 % busy, 42 fps |
| Machine > Overview | scrolls sideways: 33 px at 1440, 50 px at 390 |
| Machine > Sensors | `NaN` SVG errors in the console until data arrives |
| Muted text, light theme | 3.4 to 4.3 : 1 (AA needs 4.5) |
| Reduced motion | ignored by every 3D scene; partly handled in CSS |

## P0: wrong, broken or misleading

| # | Issue | Files | Fix |
|---|---|---|---|
| 1 | An untrained machine with an old score still counts and shows as Healthy (sidebar, switcher, table, gauge) | Shell, FleetPage, OverviewTab | One `machineState`: untrained = "Learning", own look, no health number |
| 2 | Offline machine: Overview shows the last score as if it were current | OverviewTab | Keep the value, dim it and label it as the last one |
| 3 | Fleet page saturates the CPU: every card renders at screen rate, on or off screen, and each reading re-renders the whole app | Twin3D, FleetPage, useData, App | Cards draw at 30 fps and only when visible; memoised cards; a stable fleet summary for shell and pages |
| 4 | Sideways scroll on Overview | styles, chart components | Clip chart tooltips, wrap the chart toolbar |
| 5 | 3D pulses, spins and blinks ignore reduced motion | models, generated, Twin3D | Static critical state, no spin or pulse |

## P1: weak hierarchy, inconsistent or hard to read

| # | Issue | Files | Fix |
|---|---|---|---|
| 6 | The twin starts below four equal cards; state is a small badge | OverviewTab, MachineTwin | State line, then twin, then one figures strip, then charts |
| 7 | Part inspector floats beside the stage | MachineTwin | One panel; selected part linked by colour on stage and in inspector |
| 8 | Fault injection uses the critical red and sits with the real parts | SimSwitches | Hatched, dashed "Simulation" zone with neutral buttons |
| 9 | Green, amber, red and orange used as chart series colours | styles, MachineTwin | New series palette without state hues (validated for colour blindness); neutral driver bars |
| 10 | "0 Critical" is red on a healthy plant | FleetPage | Zero counts are neutral |
| 11 | Muted text below AA; warning and critical text colours used raw on Pi lab | styles, PiLabPage | New `--muted`; text tokens |
| 12 | Sidebar health numbers do not line up | styles | Fixed-width, right-aligned column |
| 13 | Fleet twins cropped at the top; stage cropped on phones; two M1 labels overlap | Twin3D | Aim at the model centre, fit narrow stages, move labels |
| 14 | Sensors: 24 h range is titled "last 288 s" | SensorChart, SensorsTab | Title names the range |
| 15 | Alerts table needs sideways scrolling on a phone | styles, Alerts | Stacked rows on small screens |
| 16 | Pi lab: about 60 inline styles, cards inside cards, no phone layout | PiLabPage | Shared classes, flat figures, breakpoints |

## P2: polish

Focus trap and focus return in the confirm dialog; folder emoji in the OPC UA browser becomes an icon; one chart theme
file; login brand; unified radii, focus ring and skeletons.

## Motion audit

| Severity | Where | Finding | Fix |
|---|---|---|---|
| High | 3D scenes | No reduced-motion handling | Static state |
| Medium | Health gauge, bars, plant strip | 400 to 600 ms, weak `ease`, animate `width` | 280 ms strong ease-out, `transform` |
| Medium | Toasts, dialog, menu | Vanish on close; keyframe entry | Transitions with a faster exit |
| Medium | Reset view | Camera jumps | Short eased move, interruptible |
| Low | Buttons | No press feedback | `scale(.97)`, 140 ms |

Added on purpose: part inspector change, tab and wizard step entry, one state-change cue, one fleet stagger on first
load. Not added: number count-up (would show values that were never measured), chart redraw animation, page
transitions, hover lift on cards.

Motion tokens: `--ease-out: cubic-bezier(.23,1,.32,1)`, 140 ms press, 180 ms small, 240 ms panels, 280 ms gauge.
