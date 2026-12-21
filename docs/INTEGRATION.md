# Integration notes — wave 1 (swarm) wiring still owed

Cross-agent hooks that no single agent owns. Owner column = who wires it.
Nothing here is a bug; these are deliberate hand-offs.

## From the audio agent (landed: `feat(audio): synthesized sound design layer`)

### `src/game/engine/Engine.js` — owner: ME (after `ashen-gfx` finishes)
1. In `Engine.update(dt)`, inside `mode === 'playing'` near the end (after
   `engagedHusks` / `nearbyCount`):
   ```js
   this.audio.update(dt, {
     camPos: this.camera.position,
     camFwd: this.camera.getForwardRay().direction,
     playerPos: this.player.position,
     hp: this.player.health,
     maxHp: this.player.maxHealth,
     engaged: engagedHusks.length,
     mounted: this.player.mounted,
     bossPhase: this.guardian?.phase ?? 1,
   });
   ```
   Powers listener pose, auto-footsteps, reverb-zone switching, music heat.
2. `updateSettings(patch)` → replace `this.audio.setVolume(masterVolume)` with
   `this.audio.applySettings(this.settings)`.
3. `pause()` / `resume()` → `this.audio.setPaused(true|false)`.
4. `enterGame()` → `this.audio.setGameplayActive(true)`; return-to-title → `false`.
5. Boss `onPhase2` / `onPhaseTransition` hooks → `this.audio.bossPhase(2)`
   alongside the existing `roar()`.
6. Pass `{ pos: ... }` on swing/hit/parry/clash hooks so combat is spatial.
7. `onGateUnsealed` → add `this.audio.gateStinger()`.

### `src/AshenRealm.jsx` — DONE ✅
- `handleGameEvent` starts with `engineRef.current?.audio?.handleEvent(name)`.
- `DEFAULT_SETTINGS` gained `musicVolume/sfxVolume/ambienceVolume/uiVolume/reverb`
  (persisted with the rest of the settings object).

### `src/game/ui/GameMenus.jsx` — owner: wave-2 UI agent
`GameSettings` needs range rows mirroring the Master Volume row for
`musicVolume`, `sfxVolume`, `ambienceVolume`, `uiVolume`, `reverb`
(same `set(key, value)` helper). No click-sound wiring needed — AudioManager
listens to `document` clicks itself.

### `src/game/engine/SceneBuilder.js` — owner: ME (with the Engine.js pass)
Expose `world.audioEmitters = [{id, x, y, z, kind}]` so AudioManager can drop its
duplicated default brazier coordinates (`_registerDefaultEmitters`).

## From `ashen-combat` — owner: ME
*(fill in when the agent reports its needed hooks)*

## From `ashen-ai` — owner: ME
*(fill in when the agent reports its needed hooks)*
