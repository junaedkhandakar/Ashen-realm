# Integration notes — wave 1 (swarm) wiring still owed

Cross-agent hooks that no single agent owns. Owner column = who wires it.
Nothing here is a bug; these are deliberate hand-offs.

## From the audio agent (landed: `feat(audio): synthesized sound design layer`)

### `src/game/engine/Engine.js` — owner: ME (after `ashen-gfx` finishes) — DONE ✅
1. ✅ In `Engine.update(dt)`, inside `mode === 'playing'` near the end (after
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
     bossPhase: this._audioBossPhase(),   // derived — Engine has no `guardian` field
   });
   ```
   Powers listener pose, auto-footsteps, reverb-zone switching, music heat.
2. ✅ `updateSettings(patch)` → `this.audio.applySettings(this.settings)`.
3. ✅ `pause()` / `resume()` → `this.audio.setPaused(true|false)`.
4. ✅ `enterGame()` → `this.audio.setGameplayActive(true)`; return-to-title → `false`.
5. ✅ Boss `onPhase2` / `onPhaseTransition` hooks → `this.audio.bossPhase(2)`
   alongside the existing `roar()`.
6. ✅ Pass `{ pos: ... }` on swing/hit/parry/clash hooks so combat is spatial
   (also granted per-husk `{ pos }` on windup/strike in `_spawnHusks`).
7. ✅ `onGateUnsealed` → add `this.audio.gateStinger()`.

### `src/AshenRealm.jsx` — DONE ✅
- `handleGameEvent` starts with `engineRef.current?.audio?.handleEvent(name)`.
- `DEFAULT_SETTINGS` gained `musicVolume/sfxVolume/ambienceVolume/uiVolume/reverb`
  (persisted with the rest of the settings object).

### `src/game/ui/GameMenus.jsx` — owner: wave-2 UI agent
`GameSettings` needs range rows mirroring the Master Volume row for
`musicVolume`, `sfxVolume`, `ambienceVolume`, `uiVolume`, `reverb`
(same `set(key, value)` helper). No click-sound wiring needed — AudioManager
listens to `document` clicks itself.

### `src/game/engine/SceneBuilder.js` — owner: ME (with the Engine.js pass) — DONE ✅
Expose `world.audioEmitters = [{id, x, y, z, kind}]` so AudioManager can drop its
duplicated default brazier coordinates (`_registerDefaultEmitters`). ✅
Emitted: `br_${i}` per road brazier, `ab_${guardianId}_${k}` per arena corner
brazier, `foggate` at the sanctum gate — all pushed via `Engine._syncAudioEmitters()`
(`addEmitter` replaces by id, so it's idempotent across scene rebuilds).

## From `ashen-combat` — owner: ME (final Engine/Player pass, after `ashen-gfx` releases `Engine.js`)

Verified already wired by Engine's existing hooks (grep `audio.` in Engine.js):
`swing` (spatial `{pos}`), `hit`/`heavyHit`, `bladeClash`, `playerHurt`, `block`,
`parry`, `jump`, `dodge`, `heal`, plus every boss `onStrike`/`shockwave`. ✅

Still owed — ALL DONE ✅ (wired by me in the post-graphics Engine/Player pass):
1. ✅ **Riposte/backstab** — `Player._sampleSwing` now reports the landing
   opening (`critKind`, captured only when `validateCritical` passes at contact)
   as the 3rd argument of `hooks.onHitEnemy(heavy, landed, critKind)`; Engine
   plays `audio.backstab({pos})` when the bank has it, else `audio.riposte({pos})`,
   with 0.14 s hit-stop, 0.55 shake and heavy impact VFX — and skips the generic
   hit/clash pair so the critical gets its own beat.
2. ✅ **Backstab** — distinct one-shot requested from the audio agent (session
   follow-up in flight); Engine's call is `?.`-safe either way.
3. ✅ **Guard break** — `Player.takeDamage` guard-break branch emits
   `hooks.onGuardBreak(position)`; Engine implements it with
   `audio.guardBreak({pos})` (falls back to `audio.block({pos})` until the sound
   lands) + 0.4 shake + shield sparks.
4. ✅ **Charge commit** — verified: `Player._startAttack` fires
   `hooks.onSwing(heavySwing)` where `heavySwing = isHeavy || isPlunge || crit`
   (Player.js), and Engine maps it to `audio.swing(heavy, { pos })` — the
   sound already exists.
5. ✅ `Engine.isPlayerInvulnerable()` now reads the LIVE dodge def
   (`p._dodgeDef?.iframes`), so the backstep's 0.18s window (moves.js
   `DODGE.backstep`) is no longer over-reported as 0.26s.

Docs: `GameMenus.jsx` controls list updated with R / Shift tap-vs-hold /
Q-charge / backstab / riposte rows — DONE ✅

## From `ashen-ai` — owner: ME (Engine/Player pass, after `ashen-gfx` releases `Engine.js`)

Everything else is already satisfied: `onSlashVfx`, `onShockwave`, `onRoar`,
`onTeleport`, `onPhase2`/`onPhaseTransition` all exist in Engine and are called
with `?.()`. ✅

Still owed:
1. ✅ **`hooks.onCast?.()`** — implemented in `Engine._spawnHusks`: each husk
   gets its own hook copy closing over itself, so windup/strike now carry
   `{ pos: husk.position }` (spatial), and hexer variants get
   `onCast → vfx.spawnCastFlash(husk.position)` — a violet flare + spark lift
   at the caster's chest (VfxSystem dedicated `_psCast` pool).
2. **Bolt hit feedback** — `Player.takeDamage` already plays `playerHurt`;
   `boltImpact({ pos })` requested from the audio agent (follow-up in flight),
   Engine wiring to follow when it lands.
3. AI difficulty tuning lives in `CONFIG.ai.huskDefaults` + `ai/archetypes.js`
   — revisit after a playtest, not before.

## From `ashen-ui` — owner: ME (Engine pass) — DONE ✅
1. ✅ **`levelUp` now emitted** — `Engine.tryLevelUp()` fires
   `hooks.onEvent('levelUp', { level: Progress.level })` only when a level was
   actually gained (controller toast + audio stinger both light up).
2. **`bossIntro` is emitted with no data** — the card reads the name from
   `getBossState()`; passing the name in the event payload would be cleaner but
   is optional. NOT DONE (cosmetic).
3. Parry/riposte moment emphasis + per-kill confirmations were skipped: they
   need engine-side events. Optional polish — only if a cheap hook appears.
