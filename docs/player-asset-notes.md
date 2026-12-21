# Player Knight Asset — Wiring Notes

## Asset
`public/models/knight_sword.glb` — KayKit Adventurers `Knight.glb` (CC0, kaylousberg.com).
Fully animated: 76 clips, same KayKit rig as the skeleton bosses (`handslot.l/r`).
Loaded by `Player.js _loadGlb()` (URL already matches; no load-path change needed).

## Clip remap (Player.js `clips:` — current map targets old UAL names, remap to these)
| state | old keywords | new keywords |
|---|---|---|
| idle | Idle_Sword/Idle_Neutral/Idle | `['Idle']` |
| walk | Walk | `['Walking_A']` |
| run / sprint | Run | `['Running_A']` |
| attack | Sword_Slash/Punch* | `['1H_Melee_Attack_Slice_Diagonal']` |
| attack2 | Punch_Left | `['1H_Melee_Attack_Stab']` |
| heavy | Kick_Right | `['1H_Melee_Attack_Chop']` |
| dodge | Roll | `['Dodge_Forward']` |
| jump | Roll | `['Jump_Full_Short']` |
| hit | HitRecieve* | `['Hit_A', 'Hit_B']` |
| guard | Idle | `['Blocking']` |
| heal | Interact/PickUp | `['Interact', 'PickUp']` (unchanged) |
| death | Death | `['Death_A']` |

## Prop meshes (GLB ships ALL equipment as full-size meshes; glTF has no visibility)
Hide at load (`m.isVisible = false` in Babylon), keep `1H_Sword` + `Knight_*` + `Knight_Helmet` + `Knight_Cape`:
- `1H_Sword_Offhand`, `2H_Sword`, `Badge_Shield`, `Rectangle_Shield`, `Round_Shield`, `Spike_Shield`
- Verify which hand `1H_Sword` hangs from (`handslot.r` expected); if offhand looks right, could keep it later.

## yawOffset
Old code had `yawOffset: 0` (comment was for the never-loaded rig). KayKit rigs needed
`Math.PI` for the bosses — **verify facing visually in browser** (walk toward a known
direction) and set 0 or PI accordingly. targetHeight 1.8 stays.

## Origin
Sourced from the cached pack `%TEMP%\bossassets\kaykit\adventures\KayKit-Character-Pack-Adventures-1.0-main`
(CC0 — see pack License_Standa… file; credit "Kay Lousberg" optional but appreciated,
already credited in README/credits UI if such a screen exists).
