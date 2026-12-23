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

## From `ashen-combat` — owner: ME (final Engine/Player pass, after `ashen-gfx` releases `Engine.js`)

Verified already wired by Engine's existing hooks (grep `audio.` in Engine.js):
`swing` (spatial `{pos}`), `hit`/`heavyHit`, `bladeClash`, `playerHurt`, `block`,
`parry`, `jump`, `dodge`, `heal`, plus every boss `onStrike`/`shockwave`. ✅

Still owed:
1. **Riposte** — play `this.audio.riposte({ pos })` where a crit lands
   (Player `_sampleSwing`, `anyCrit && _critKind === 'riposte'`). Engine's
   `onHitEnemy` does not receive the crit kind today — pass it through the hook
   or call from the Player side via a new hook.
2. **Backstab** — same site with `_critKind === 'backstab'` (AudioManager has no
   distinct backstab sound; use `riposte()` or ask the audio agent for a variant).
3. **Guard break** — Player.js `takeDamage` guard-break branch (`stamina <= 0`).
   AudioManager has no `guardBreak()` yet → wave-2 ask; interim mapping:
   `this.audio.block({ pos })` + a heavier `shockwave` is too much, prefer a new
   one-shot.
4. **Charge commit** — verify `onSwing(heavy=true)` fires on heavy release; if it
   does, the sound already exists.
5. `Engine.isPlayerInvulnerable()` reads `CONFIG.dodge` (0.26s) and therefore
   over-reports **backstep** i-frames (0.18s) by ~0.08s — HUD-only, harmless,
   fix if convenient.

Docs: `GameMenus.jsx` controls list updated with R / Shift tap-vs-hold /
Q-charge / backstab / riposte rows — DONE ✅

## From `ashen-ai` — owner: ME (Engine/Player pass, after `ashen-gfx` releases `Engine.js`)

Everything else is already satisfied: `onSlashVfx`, `onShockwave`, `onRoar`,
`onTeleport`, `onPhase2`/`onPhaseTransition` all exist in Engine and are called
with `?.()`. ✅

Still owed:
1. **`hooks.onCast?.()`** — the hexer husk's cast hook has no Engine
   implementation (currently a silent no-op). Add it: suggestion
   `this.audio.huskWindup({ pos })` on windup and a violet flash from
   `VfxSystem` if cheap. Hexer spawns: `(-44,-46)`, `(-36,64)`, `(34,-18)`,
   `(-10,-70)`, `(-19,11)`.
2. **Bolt hit feedback** — `Player.takeDamage` already plays `playerHurt`; a
   dedicated `boltImpact({ pos })` one-shot can wait for a wave-2 audio ask.
3. AI difficulty tuning lives in `CONFIG.ai.huskDefaults` + `ai/archetypes.js`
   — revisit after a playtest, not before.

## From `ashen-ui` — owner: ME (Engine pass)
1. **`levelUp` is never emitted by Engine** (controller handler + toast exist;
   the HUD uses the bonfire menu's own `info.level` rise as confirmation).
   Either emit `this.onEvent('levelUp', { level })` from the bonfire level-up
   path, or delete the dead handler — prefer emitting it (the toast reads well).
2. **`bossIntro` is emitted with no data** — the card reads the name from
   `getBossState()`; passing the name in the event payload would be cleaner but
   is optional.
3. Parry/riposte moment emphasis + per-kill confirmations were skipped: they
   need engine-side events. Optional polish — only if a cheap hook appears.
