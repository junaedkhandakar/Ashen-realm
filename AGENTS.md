# AGENTS.md — working on Ashen Realm (THE LAST COMMIT)

Guide for AI agents (and humans) working in this repository.

## What this is

A standalone 3D soulslike: React 19 + Vite 8 + Babylon.js 9. It was extracted from
the portfolio repo (`junaedkhandakar.github.io`, route `/ashen-realm`) — that route
has been removed there; this repo is now the only copy.

## Commands

```bash
npm run dev       # dev server (http://localhost:5173)
npm run build     # production build — run this before declaring a change done
npm run preview   # serve dist/
```

There is no test suite yet (`vitest` is not installed). If you add tests, add
`vitest` + a `test` script to `package.json`.

## Layer map (bottom-up; each layer only imports layers below it)

1. **Assets — `public/models/`**
   GLB/GLTF characters and weapons (`knight_sword`, `zombie`, `orc`, `horse`,
   `imp_animated`, `skeleton_rogue`, `skeleton_warrior`, `giant`, `demon`,
   `weapons/*`). Always referenced as absolute `/models/...` URLs.
   ⚠️ Never delete a GLB without checking `src/game/config.js` and the
   `loadGlbActor`/`loadGlbProp` call sites — but note every load has a
   procedural fallback, so a missing asset degrades instead of crashing.

2. **Code — `src/game/` (no React allowed)**
   - `config.js` — ALL tunables + state enums (`PlayerState`, `EnemyState`,
     `BossState`). Change balance here, never inline in a system.
   - `core/` — `InputManager` (pointer lock, edge-buffered actions),
     `AudioManager` (fully synthesized Web Audio), `babylonKit.js`
     (material/texture helpers — prefer these over raw Babylon materials).
   - `engine/` — `Engine.js` (renderer, rAF loop, hit-stop, modes, dispose) and
     `SceneBuilder.js` (procedural world).
   - `entities/` — `Player`, `Husk` AI, `Horse`, `Boss`, `BossMalikor`,
     `BossValkyr`, procedural `*Model.js` rigs, `GlbActor.js` GLB loader.
   - `systems/` — `CameraRig`, `CombatSystem`, `Bonfire`, `CommitQuest`,
     `Progress`, `VfxSystem`, `AtmosphereSystem`, `TutorialSystem`, `terrain`,
     `collision`.

3. **View — `src/game/ui/`**
   `GameMenus.jsx` (title/pause/settings/controls/loading/error/death/victory/
   intro/tutorial) and `GameHUD.jsx` (vitals, quest tracker, boss bar).
   Props in, callbacks out — never import the engine from here.

### Cross-cutting packages (added by the swarm pass)
- `src/game/ai/` — perception, squad/attack-token tactics, archetypes,
  telegraphs, boss toolkit. Used by `entities/Husk*.js` and `Boss*.js`.
- `src/game/combat/` — `moves.js` (all combat tuning tables), `feel.js`
  (impact/FOV event bus → camera), `criticals.js` (riposte/backstab openings).
- `src/game/audio/` — synthesized SFX bank, 4-bus mixer, adaptive music,
  spatial emitters. Public surface is `engine.audio.*` (facade in
  `core/AudioManager.js`).
- `src/game/graphics/` — `graphicsConfig.js` (low/medium/high tier profiles,
  read via `getGraphicsProfile()`), `envSky.js` (procedural environment map).

Shared tuning still lives in `config.js`; area-specific tuning lives in the
area's own package (`combat/moves.js`, `audio/tuning.js`,
`graphics/graphicsConfig.js`, `ai/archetypes.js`). Cross-agent hand-offs are
tracked in `docs/INTEGRATION.md` — check it before wiring anything new.

4. **Controller — `src/AshenRealm.jsx`**
   Owns the screen state machine and the bridge to `AshenEngine`. Adds/removes
   listeners, loads the game fonts, persists settings.

5. **Shell — `src/App.jsx`, `src/main.jsx`, `src/ErrorBoundary.jsx`,
   `src/index.css`, `index.html`, `vite.config.js`, `package.json`**

## Engine contract (what the controller may call)

`init(onProgress)`, `start()`, `pause()`, `resume()`, `enterGame({fresh})`,
`exitToTitle()`, `dispose()`, `onResize()`, `updateSettings(s)`,
`getHudState()`, `getBossState()`, `getQuestState()`, `isPlayerInvulnerable()`,
`tryLevelUp()`, plus `engine.input.{request,release}PointerLock`,
`engine.input.locked`, `engine.audio.{ensure,startAmbience}`.

Engine → controller events (`onEvent`): `playerDeath`, `bonfireRest`,
`arenaSealed`, `checkpointNear`, `checkpointSet`, `levelUp`, `commitCollected`,
`gateUnsealed`, `tutorialNear`, `tutorialRead`, `bossSlain`, `bonfireMenu`,
`victory`. Adding a new event means handling it in the controller AND emitting it
from the engine.

## Invariants / gotchas

- `Engine.update` branches on `mode` (`'title'` orbit vs `'playing'` sim) — keep
  both paths alive when touching the loop.
- `Player._animate` early-returns per state, and `model.rotation.x` is shared by
  dodge-roll, hit-flinch, attack poses and death — always reset it when leaving a
  state.
- `Boss._spinOffset` must survive `_syncModel` (which resets `rotation.y` to
  facing).
- Husk/Boss materials are forced `transparent: true` at construction so they can
  fade on death.
- Combat is single-target: `CombatSystem` sorts candidates by distance and hits
  only the closest one in the cone — do not "fix" this into multi-hit.
- Boss arena tether: Boss 3 never leaves `z <= -28`; the fog gate seals on aggro.
- Pointer lock: gameplay actions only buffer while locked, and the click that
  acquires the lock must never also attack.
- StrictMode double-mounts the controller — `engine.init()` guards with a
  `cancelled` flag; keep that pattern for any new async work.
- Rendering-layer ports go through `src/game/core/babylonKit.js` (see
  `docs/babylon-port-conventions.md`): game math (`atan2` facing, distances,
  velocities) stays unchanged.

## Style

- Existing comments are dense and explanatory — match that tone; keep the
  `/* ---- Section ---- */` banners.
- No new runtime dependencies without asking (Babylon, React, framer-motion are
  the only runtime deps).
- Commit per coherent change, imperative mood, lowercase type prefix:
  `feat:`, `fix:`, `chore:`, `docs:`.
