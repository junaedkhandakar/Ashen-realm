# THE LAST COMMIT — Ashen Realm

A complete 3D soulslike action game, extracted from the portfolio easter egg at
`/ashen-realm` into its own standalone app.

Defeat the fallen. Claim their Great Runes. Become the Lord.

## Run it

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # production bundle → dist/
npm run preview   # serve the production build
```

Requirements: a WebGL-capable browser. All audio is synthesized with the Web Audio
API — there are no audio files.

## Deploy to GitHub Pages

`.github/workflows/deploy.yml` runs tests, builds `dist/`, and publishes it to
GitHub Pages on every push to `main` (and on manual dispatch).

One-time setup: **Settings → Pages → Build and deployment → Source: GitHub
Actions**. No secrets are needed — the workflow uses the built-in
`GITHUB_TOKEN` with `pages: write` and `id-token: write`.

The site is served from `https://<owner>.github.io/<repo>/`, so the workflow
build sets Vite's `base` to `/<repo>/` from `GITHUB_REPOSITORY`
(`vite.config.js`), and model URLs are resolved against that base at load time
(`src/game/entities/GlbActor.js`). Local builds stay rooted at `/`.

## Controls

| Input | Action |
| --- | --- |
| `W A S D` / arrows | Move |
| Mouse | Camera (click the canvas to capture the pointer) |
| Left click | Light attack (3-hit combo chain) |
| Left click behind a foe | **Backstab** critical |
| Left click after a parry | **Riposte** critical |
| Right click (hold) | Guard — frontal arc; tap on impact to **Parry** |
| `Shift` tap / `C` | Dodge roll (i-frames); no direction held = backstep |
| `Shift` hold | Sprint (stamina drain; emptying the bar exhausts you) |
| `Q` / middle click (tap) | Heavy leaping slam |
| `Q` / middle click (hold) | **Charge heavy** — waits at the top, up to +75% damage (dodge to feint) |
| `Shift + Q` | **Weapon Art — Ashen Lunge** (cleaves up to 3 foes, breaks shields) |
| `Space` | Jump / airborne plunge attack |
| `Tab` | Lock-on |
| `R` | Realign camera behind you |
| `E` | Interact (bonfire, lore) |
| `Y` | Kindle a nearby checkpoint |
| `Esc` | Pause |

### Touch (phones / tablets)

Touch devices get an on-screen pad automatically; a hybrid laptop switches to
it on its first touch. **Landscape only** — holding a phone or tablet upright
shows a "rotate your device" screen and the simulation pauses until you turn
it sideways.

| Input | Action |
| --- | --- |
| Left stick | Move (analog) |
| Drag the right side | Camera |
| `ATTACK` | Light attack (3-hit combo chain) |
| `ROLL` | Dodge roll / backstep |
| `GUARD` (hold) | Guard — tap on impact to parry |
| `HEAVY` (hold) | Heavy slam / charge heavy |
| `ART` | Weapon Art — Ashen Lunge |
| `JUMP` | Jump / airborne plunge attack |
| `SPRINT` (hold) | Sprint |
| `HEAL` | Drink Estus |
| `LOCK` / `USE` / `KINDLE` / `HORSE` | Lock-on, interact, kindle checkpoint, mount |
| `PAUSE` | Pause |

## Graphics

Settings → Graphics Quality offers four tiers:

| Tier | What it does |
| --- | --- |
| `Low` | No post-processing, glow, shadows or atmosphere; 1× resolution. Built for weak GPUs. |
| `Medium` | Full ACES grade, bloom, FXAA, grain and 3×1024 shadows. No SSAO or godrays. |
| `High` (default) | Everything: SSAO2, volumetric moon godrays, 4×2048 cascaded shadows, 4× MSAA. |
| `Ultra` | High plus 2× resolution, 4096 cascades, wider bloom and denser atmosphere. Desktop GPUs only. |

All tuning lives in `src/game/graphics/graphicsConfig.js` (per-tier overrides)
and `src/game/config.js` (`CONFIG.render` — the shared baseline).

## Structure

Layers, bottom-up — each one only depends on the layers below it:

```
public/models/          # 1. ASSETS  — GLB characters, weapons, textures
src/game/               # 2. CODE    — the simulation, no React
├── config.js           #    every tunable value + state enums
├── core/               #    InputManager, AudioManager, babylonKit helpers
├── engine/             #    Engine (rAF loop, modes, dispose), SceneBuilder (world)
├── entities/           #    Player, Husk AI, Horse, bosses, models, GLB loader
├── systems/            #    CameraRig, CombatSystem, Bonfire, CommitQuest, VFX, terrain…
└── ui/                 # 3. VIEW    — React menus + HUD (pure presentational)
src/AshenRealm.jsx      # 4. CONTROLLER — screen state machine, engine bridge
src/App.jsx             # 5. SHELL   — React root, error boundary, styles, Vite config
```

- **Assets** are served from `public/models/**` and referenced with absolute
  `/models/...` URLs (Vite serves `public/` at the site root). Every GLB load has
  a procedural fallback, so the game still boots if an asset is missing.
- **Code** has zero React imports. Babylon.js is imported directly from
  `@babylonjs/core`.
- **View** (`src/game/ui/`) reads props only — it never touches the engine.
- **Controller** (`src/AshenRealm.jsx`) owns the screen state machine:
  `loading → title → intro → playing ⇄ paused / settings / controls / bonfire`,
  plus `dead` and `victory`. It disposes the engine on unmount. Pass `onLeave`
  to control where "Leave the Realm" goes; standalone it backs out to the title
  screen and then `history.back()`.

## Persistence

| Key | Contents |
| --- | --- |
| `ashen-realm-settings` | volume, sensitivity, invertY, quality |
| `ashen-realm-progress-v1` | level, runes, Great Runes, checkpoints, quest state |

## Docs

- `docs/gameplay.md` — bosses, mechanics, quest progression
- `docs/babylon-port-conventions.md` — rendering-layer port rules
- `docs/player-asset-notes.md` — character/weapon asset notes
