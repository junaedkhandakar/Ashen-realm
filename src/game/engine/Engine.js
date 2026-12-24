/* ============================================================
   AshenEngine — owns the Babylon engine, the rAF loop, the
   world, input and audio. React drives screens; the engine
   drives the simulation. The loop always renders (so menus
   sit over a living scene) but only simulates when unpaused.
   ============================================================ */

import {
  CascadedShadowGenerator,
  DefaultRenderingPipeline,
  Engine as BabylonEngine,
  FreeCamera,
  GlowLayer,
  ImageProcessingConfiguration,
  Mesh,
  MeshBuilder,
  SSAO2RenderingPipeline,
  Vector3,
  VolumetricLightScatteringPostProcess,
} from '@babylonjs/core';
import { buildWorld } from './SceneBuilder.js';
import { unlitMat, color4FromHex } from '../core/babylonKit.js';
import { getGraphicsProfile, profileExposure } from '../graphics/graphicsConfig.js';
import { AdaptiveQuality } from '../graphics/adaptiveQuality.js';
import { onGlbActorLoaded } from '../entities/GlbActor.js';
import { setMaxAnisotropy } from '../core/babylonKit.js';
import { InputManager } from '../core/InputManager.js';
import { AudioManager } from '../core/AudioManager.js';
import { Player } from '../entities/Player.js';
import { Husk } from '../entities/Husk.js';
import { Horse } from '../entities/Horse.js';
import { Boss } from '../entities/Boss.js';
import { BossMalikor } from '../entities/BossMalikor.js';
import { BossValkyr } from '../entities/BossValkyr.js';
import { CameraRig } from '../systems/CameraRig.js';
import { CombatSystem } from '../systems/CombatSystem.js';
import { Bonfire } from '../systems/Bonfire.js';
import { VfxSystem } from '../systems/VfxSystem.js';
import { CommitQuest } from '../systems/CommitQuest.js';
import { Progress } from '../systems/Progress.js';
import { TutorialSystem } from '../systems/TutorialSystem.js';
import { AtmosphereSystem } from '../systems/AtmosphereSystem.js';
import { separateCircles } from '../systems/collision.js';
import { findCriticalOpening } from '../combat/criticals.js';
import { CONFIG, PlayerState, EnemyState, BossState } from '../config.js';

export class AshenEngine {
  constructor(canvas, hooks = {}) {
    this.canvas = canvas;
    this.hooks = hooks; // { onEvent(name, data) }
    this.settings = {
      masterVolume: 0.7,
      sensitivity: 1.0,
      invertY: false,
      quality: 'high',
      autoGraphics: true,
    };

    /* ---- Adaptive quality governor (graphics/adaptiveQuality.js) ----
       Pure state machine: the loop feeds it frame deltas, it answers with
       "change the render scale" / "drop a tier", and this class applies it.
       A manual tier pick switches it off (see updateSettings). */
    this._adaptive = new AdaptiveQuality({
      ...CONFIG.render.adaptive,
      tier: this.settings.quality,
    });
    this._adaptive.enabled = this.settings.autoGraphics !== false;
    // Tier the governor stepped to on its own. React echoes the new
    // settings back through updateSettings(); this lets that echo be told
    // apart from the player picking a tier by hand.
    this._autoTier = null;
    this._unsubActorLoaded = null;

    this.engine = null;
    this.scene = null;
    this.camera = null;
    this.world = null;
    this.input = null;
    this.audio = new AudioManager();

    this.started = false;   // loop running
    this.paused = false;    // simulation frozen (menus)
    this.mode = 'title';    // 'title' | 'playing'

    this.player = null;
    this.cameraRig = null;
    this.combat = null;
    this.bonfire = null;
    this.vfx = null;
    this.quest = null;
    this.lockTarget = null;
    this._playerHooks = null;
    this._huskHooks = null;
    this.husks = [];
    this.boss = null;
    this.boss1 = null;
    this.boss2 = null;
    this.boss3 = null;
    this.boss4 = null;   // THE FROSTBOUND COLOSSUS (west outer belt)
    this.boss5 = null;   // INFERNAL HERALD (east outer belt)
    this._bossStarted = false;
    this._hitStopT = 0;

    // Graphics stack owned by _applyGraphics() / _updateRimLight(). All of
    // it is torn down in BOTH _applyGraphics() (quality toggle rebuild) and
    // dispose() — stale refs from a previous scene are nulled, never reused.
    this._graphicsProfile = null;
    this._ssao = null;          // SSAO2RenderingPipeline (high tier only)
    this._godrays = null;       // VolumetricLightScatteringPostProcess
    this._rimLight = null;      // camera-relative 'fill' DirectionalLight
    this.atmosphere = null;     // AtmosphereSystem — tier-synced by _syncAtmosphere()
    // Scratch vectors for the per-frame rim update — render() must not allocate.
    this._rimLocalAxis = new Vector3(0, 0, 1);      // camera-local look axis
    this._rimForward = new Vector3(0, 0, 1);        // camera local +Z (world fwd)
    this._rimDirection = new Vector3(0, -0.35, 0);  // light travel: down + away

    /* ---- Hot-loop scratch (update() must not allocate) ---- */
    this._camForward = new Vector3(0, 0, 1);        // camera forward for audio
    this._introTarget = new Vector3(0, 2.2, 0);     // boss-intro camera target
    this._titleTarget = new Vector3(0, 1.6, 0);     // title-orbit camera target
    this._engagedScratch = [];                      // non-idle husks, nearest first
    this._idleScratch = [];                         // idle husks (group aggro)
    this._byPlayerDistance = (a, b) => {
      const p = this.player.position;
      const da = (a.position.x - p.x) ** 2 + (a.position.z - p.z) ** 2;
      const db = (b.position.x - p.x) ** 2 + (b.position.z - p.z) ** 2;
      return da - db;
    };
    this._shadowSweepT = 0;
    this._lightSig = '';
    this._refreezeFrames = 0;

    this._raf = 0;
    this._lastT = 0;
    this._disposed = false;

    // Slow cinematic orbit for the title backdrop
    this._orbitT = 0;
  }

  /** Async init with progress callback (0..1) for the loading screen. */
  async init(onProgress = () => {}) {
    const yieldPaint = (ms = 40) => new Promise((r) => setTimeout(r, ms));

    onProgress(0.1);
    await yieldPaint();
    // dispose() may have run while we were awaiting (StrictMode double-mount
    // or an HMR re-mount). Bail here instead of building a second world into
    // a dead engine — that orphan pass is what left duplicate characters in
    // the live scene.
    if (this._disposed) return;

    /* ---- Engine creation options (graphics performance pass) ----
       preserveDrawingBuffer:false — nothing reads the canvas back (no
         screenshots/toDataURL), and true forces an extra full-frame copy
         every frame on some drivers.
       stencil:false — no effect in the stack uses the stencil buffer
         (no highlight/outline layer, no stencil shadows).
       powerPreference:'high-performance' — on a dual-GPU laptop this asks
         for the discrete GPU instead of the iGPU.
       antialias — the canvas MSAA is decided once, here: FXAA/MSAA in the
         post pipeline already covers medium and above, so only the tiers
         that render without the pipeline pay for canvas AA. */
    const tier = this.settings.quality;
    this.engine = new BabylonEngine(this.canvas, tier === 'high' || tier === 'ultra', {
      preserveDrawingBuffer: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    // ANGLE/D3D reports only 12 vertex uniform buffers, and the glTF loader
    // bumps EVERY scene material to the full 30-light count once any GLB
    // finishes loading — a 30-light shader blows past that budget and the
    // effect compile fails (black scene). WebGPU reports this cap automatically;
    // on WebGL we report it ourselves so PrepareDefinesForLights clamps every
    // shader to 12 - 4 (non-light buffers) = 8 lights, the nearest of which
    // are the ones actually bound per mesh.
    const caps = this.engine.getCaps();
    if (caps.maxUniformBuffersPerShaderStage == null) caps.maxUniformBuffersPerShaderStage = 12;
    this._applyQuality();
    onProgress(0.35);
    await yieldPaint();
    // dispose() may have run while we were awaiting (StrictMode double-mount
    // or an HMR re-mount). Bail here instead of building a second world into
    // a dead engine — that orphan pass is what left duplicate characters in
    // the live scene.
    if (this._disposed) return;

    this.world = buildWorld(this.engine);
    this.scene = this.world.scene;
    // ==== AUDIO WIRING ==== push the world's brazier/fog-gate emitter
    // coordinates over AudioManager's defaults (no-op until the first
    // gesture creates the EmitterField — enterGame re-runs it).
    this._syncAudioEmitters();
    // ACES filmic tone mapping (was renderer.toneMapping = ACESFilmicToneMapping,
    // toneMappingExposure = 1.45)
    const ip = this.scene.imageProcessingConfiguration;
    ip.toneMappingEnabled = true;
    ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    ip.exposure = CONFIG.render.post.exposure ?? 1.45;
    onProgress(0.65);
    await yieldPaint();
    // dispose() may have run while we were awaiting (StrictMode double-mount
    // or an HMR re-mount). Bail here instead of building a second world into
    // a dead engine — that orphan pass is what left duplicate characters in
    // the live scene.
    if (this._disposed) return;

    this.camera = new FreeCamera('cam', new Vector3(10, 5, 10), this.scene);
    this.camera.fov = 58 * Math.PI / 180;
    this.camera.minZ = 0.1;
    this.camera.maxZ = 1000;  // camera reaches ~345 from origin (map r340 +
                              // rig ~4.4); 345 + farthest shell (stars r540) =
                              // 885 < 1000, so sky dome/stars/perimeter never
                              // clip from anywhere on the expanded map
    this.camera.setTarget(new Vector3(0, 1, 0));   // FreeCamera has no lookAt (TargetCamera API)
    // Pointer-move picking: the scene has no per-move pick handlers, and
    // every mesh in it is already isPickable=false, so the implicit pick
    // pass on each mouse move only walked the mesh list to find nothing.
    this.scene.skipPointerMovePicking = true;
    this.scene.skipPointerDownPicking = true;
    this.scene.skipPointerUpPicking = true;
    onProgress(0.85);
    await yieldPaint();
    // dispose() may have run while we were awaiting (StrictMode double-mount
    // or an HMR re-mount). Bail here instead of building a second world into
    // a dead engine — that orphan pass is what left duplicate characters in
    // the live scene.
    if (this._disposed) return;

    this.input = new InputManager(this.canvas);
    this.vfx = new VfxSystem(this.scene);
    this.bonfire = new Bonfire(this.scene, this.world.colliders);
    // Checkpoint fires — like Elden Ring's Sites of Grace. Guardian-arena
    // fires sit OUTSIDE each sealed ring; wayfire bonfires are scattered
    // across the pilgrim road and outer belt for travel. Press Y to rest
    // (heal + open the level-up menu) and set the respawn.
    this.checkpoints = [
      ...CONFIG.guardians.map((g) =>
        new Bonfire(this.scene, this.world.colliders, {
          position: { x: g.x, z: g.z + 14 },
          checkpoint: true,
        })
      ),
      ...CONFIG.bonfires.map((b) =>
        new Bonfire(this.scene, this.world.colliders, {
          position: { x: b.x, z: b.z },
          checkpoint: true,
        })
      ),
    ];
    this._activeCheckpoint = null;
    // The knight's steed — follows as a companion; press R to mount for
    // fast travel between the scattered bonfires.
    this.horse = new Horse(this.scene, this.world.colliders, {
      x: CONFIG.world.spawn.x,
      z: CONFIG.world.spawn.z + 3,
    });
    // Guardian arena seals — arcane barriers that trap the player inside
    // an arena until its guardian falls.
    this._arenaSeals = CONFIG.guardians.map((g) => ({ g, sealed: false, barrier: null }));
    this.quest = new CommitQuest(this.scene, this.world.colliders, {
      onCollect: (commit, count, total) => {
        this.hooks.onEvent?.('commitCollected', { commit, count, total });
      },
      onGateUnsealed: () => {
        this.audio.bonfire();
        this.audio.gateStinger();   // ==== AUDIO WIRING ==== (deduped vs handleEvent)
        this.cameraRig?.shake(0.5);
        this.hooks.onEvent?.('gateUnsealed');
      },
    });
    this.combat = new CombatSystem();
    // In-world pilgrim messages (souls-style runes) in the spawn yard
    this.tutorial = new TutorialSystem(this.scene, {
      onNear: (msg) => {
        this.hooks.onEvent?.('tutorialNear', msg ? { key: CONFIG.tutorial.keyLabel } : null);
      },
      onRead: (msg) => {
        this.hooks.onEvent?.('tutorialRead', { text: msg.text });
      },
    });
    // Global drifting ash & cinders are created by _syncAtmosphere() at the
    // end of _applyGraphics() — one creation path that always matches the
    // active quality tier (0 particles on 'low').
    this._playerHooks = {
      /* ==== AUDIO WIRING ==== combat one-shots carry { pos } so every
         exchange spatializes at the fighters instead of the listener.
         The same hooks spawn the impact VFX (sparks at the blade point). */
      onSwing: (heavy) => this.audio.swing(heavy, { pos: this.player?.position }),
      onHitEnemy: (heavy, landed, critKind) => {
        const pos = this.player?.position;
        if (critKind) {
          // ==== INTEGRATION: criticals get their own beat ====
          // A backstab/riposte replaces the generic clash entirely — one
          // brutal crunch, extra trauma and a longer freeze. `backstab` is
          // guarded until the sound bank ships it; riposte is the fallback.
          if (critKind === 'backstab' && typeof this.audio.backstab === 'function') {
            this.audio.backstab({ pos });
          } else {
            this.audio.riposte({ pos });
          }
          this.cameraRig?.shake(0.55);
          this._hitStopT = 0.14;
          const p = this.player;
          if (p) {
            const hitPos = {
              x: p.position.x + Math.sin(p.facing) * 1.3,
              y: p.position.y + 1.15,
              z: p.position.z + Math.cos(p.facing) * 1.3,
            };
            this.vfx?.spawnImpact(hitPos, true);
            this.vfx?.spawnSlamDecal(hitPos, 2.2);
          }
          return;
        }
        if (heavy) this.audio.heavyHit({ pos });
        else this.audio.hit({ pos });
        this.audio.bladeClash({ pos });
        this.cameraRig?.shake(heavy ? 0.35 : 0.16);
        this._hitStopT = heavy ? 0.09 : 0.05;
        // Impact sparks where the swing lands (Player only reports "landed",
        // so reach from the swing plane exactly like onSlashVfx does).
        const p = this.player;
        if (p) {
          const hitPos = {
            x: p.position.x + Math.sin(p.facing) * 1.3,
            y: p.position.y + 1.15,
            z: p.position.z + Math.cos(p.facing) * 1.3,
          };
          this.vfx?.spawnImpact(hitPos, heavy);
          if (heavy) {
            // The Weapon Art sweeps a wider, hotter footprint than a slam.
            const isArt = p.attackKind === 'art';
            this.vfx?.spawnSlamDecal(
              { x: hitPos.x, y: p.position.y, z: hitPos.z },
              isArt ? 2.8 : 2.0
            );
          }
        }
      },
      /* ==== INTEGRATION: guard break — shield crushed, stance lost ==== */
      onGuardBreak: (pos) => {
        if (typeof this.audio.guardBreak === 'function') this.audio.guardBreak({ pos });
        else this.audio.block({ pos });   // interim until the sound bank lands
        this.cameraRig?.shake(0.4);
        this.vfx?.spawnShieldSparks(pos, false);
      },
      onHurt: () => {
        this.audio.playerHurt({ pos: this.player?.position });
        this.cameraRig?.shake(0.3);
        this._hitStopT = 0.06;
      },
      onBlock: (pos) => {
        this.audio.block({ pos });
        this.vfx?.spawnShieldSparks(pos, false);
      },
      onParry: (pos) => {
        this.audio.parry({ pos });
        this.vfx?.spawnShieldSparks(pos, true);
        this.cameraRig?.shake(0.45);
        this._hitStopT = 0.12;
      },
      onJump: () => {
        this.audio.jump();
      },
      onDodge: () => this.audio.dodge(),
      onRollDust: (pos) => this.vfx?.spawnDustPuff(pos, 10),
      onSlashVfx: (pos, facing, kind) => this.vfx?.spawnSlashArc(pos, facing, kind),
      onHeal: () => this.audio.heal(),
      onDeath: () => {
        this.audio.deathStinger();
        this.hooks.onEvent?.('playerDeath');
      },
    };
    this.player = new Player(this.scene, this.world.colliders, this._playerHooks, {
      x: CONFIG.world.spawn.x,
      z: CONFIG.world.spawn.z,
      facing: Math.PI,
    });
    this.cameraRig = new CameraRig(this.camera, this.input, this.world.obstacles);

    this._huskHooks = {
      onWindup: () => this.audio.huskWindup(),
      onStrike: () => this.audio.swing(false),
      // ==== AUDIO WIRING ==== Husk passes itself to onDeath: spatial die
      // sound + the death-dissolve ash burst (VfxSystem.spawnDeathAsh).
      onDeath: (h) => {
        this.audio.enemyDie({ pos: h?.position });
        this.vfx?.spawnDeathAsh(h?.position);
        this._awardRunes(CONFIG.runes.perHusk);
        this._onKill();
      },
    };
    this._spawnHusks();

    // BOSS 1: MALIKOR, THE CORRUPTED VANGUARD (Western Crypts)
    this._boss1Hooks = {
      onRoar: () => this.audio.roar(),
      onPhase2: () => {
        this.audio.roar();
        this.audio.bossPhase(2);   // ==== AUDIO WIRING ==== phase-2 score sting
        this.cameraRig?.shake(0.5);
        this._hitStopT = 0.12;
      },
      onStrike: () => this.audio.swing(true, { pos: this.boss1?.position }),
      onShockwave: (pos) => {
        this.vfx?.spawnShockwave(pos, 7.5, 0.5);
        this.audio.shockwave({ pos });
        this.cameraRig?.shake(0.45);
      },
      onDeath: (e) => {
        this.audio.victoryStinger();
        this.vfx?.spawnDeathAsh(e?.position ?? this.boss1?.position);
        this.cameraRig?.shake(0.45);
        this._awardRunes(CONFIG.runes.perGuardian);
        this._onKill();
        this._revealOrb('malikor', 'MALIKOR, THE CORRUPTED VANGUARD', 'The Orb of Withering is revealed');
      },
    };
    this.boss1 = new BossMalikor(this.scene, this.world.colliders, this._boss1Hooks);
    this.combat.addTarget(this.boss1);

    // BOSS 2: VALKYR, THE ASHEN WEAVER (Eastern Megaliths)
    this._boss2Hooks = {
      onRoar: () => this.audio.roar(),
      onPhase2: () => {
        this.audio.roar();
        this.audio.bossPhase(2);   // ==== AUDIO WIRING ==== phase-2 score sting
        this.cameraRig?.shake(0.55);
        this._hitStopT = 0.12;
      },
      onStrike: () => this.audio.swing(false, { pos: this.boss2?.position }),
      onTeleport: () => this.audio.dodge(),
      onDeath: (e) => {
        this.audio.victoryStinger();
        this.vfx?.spawnDeathAsh(e?.position ?? this.boss2?.position);
        this.cameraRig?.shake(0.45);
        this._awardRunes(CONFIG.runes.perGuardian);
        this._onKill();
        this._revealOrb('valkyr', 'VALKYR, THE ASHEN WEAVER', 'The Orb of Cinders is revealed');
      },
    };
    this.boss2 = new BossValkyr(this.scene, this.world.colliders, this._boss2Hooks);
    this.combat.addTarget(this.boss2);

    // BOSS 3: THE HOLLOW SOVEREIGN (Northern Sanctum)
    this._bossHooks = {
      onRoar: () => this.audio.roar(),
      onPhaseTransition: () => {
        this.audio.roar();
        this.audio.bossPhase(2);   // ==== AUDIO WIRING ==== phase-2 score sting
        this.cameraRig?.shake(0.65);
        this._hitStopT = 0.14;
      },
      onStrike: () => this.audio.swing(true, { pos: this.boss?.position }),
      onSlashVfx: (pos, facing, kind, p2) => this.vfx?.spawnSlashArc(pos, facing, kind, p2),
      onShockwave: (pos) => {
        this.vfx?.spawnShockwave(pos, 8.5, 0.6);
        this.audio.shockwave({ pos });
        this.cameraRig?.shake(0.55);
      },
      onDeath: (e) => {
        this.audio.victoryStinger();
        this.vfx?.spawnDeathAsh(e?.position ?? this.boss?.position);
        Progress.markDefeated('sovereign');   // final boss stays unmade
        this._awardRunes(CONFIG.runes.perSovereign);
        this._onKill();
        this.hooks.onEvent?.('victory');
      },
    };
    this.boss = new Boss(this.scene, this.world.colliders, CONFIG.boss.spawn, this._bossHooks);
    this.boss3 = this.boss;
    this.combat.addTarget(this.boss3);

    // BOSS 4: THE FROSTBOUND COLOSSUS (west outer belt) — Boss engine on a
    // radial arena tether (CONFIG.bossColossus: tetherMode 'arena').
    const colG = CONFIG.guardians.find((g) => g.id === 'colossus');
    this._boss4Hooks = {
      onRoar: () => this.audio.roar(),
      onPhaseTransition: () => {
        this.audio.roar();
        this.audio.bossPhase(2);   // ==== AUDIO WIRING ==== phase-2 score sting
        this.cameraRig?.shake(0.65);
        this._hitStopT = 0.14;
      },
      onStrike: () => this.audio.swing(true, { pos: this.boss4?.position }),
      onSlashVfx: (pos, facing, kind, p2) => this.vfx?.spawnSlashArc(pos, facing, kind, p2),
      onShockwave: (pos) => {
        this.vfx?.spawnShockwave(pos, 8.5, 0.6);
        this.audio.shockwave({ pos });
        this.cameraRig?.shake(0.55);
      },
      onDeath: (e) => {
        this.audio.victoryStinger();
        this.vfx?.spawnDeathAsh(e?.position ?? this.boss4?.position);
        this.cameraRig?.shake(0.45);
        this._awardRunes(CONFIG.runes.perGuardian);
        this._onKill();
        this._revealOrb('colossus', colG.title, colG.reward);
      },
    };
    this.boss4 = new Boss(this.scene, this.world.colliders, { x: colG.x, z: colG.z }, this._boss4Hooks, { stats: CONFIG.bossColossus });
    this.combat.addTarget(this.boss4);

    // BOSS 5: INFERNAL HERALD (east outer belt)
    const herG = CONFIG.guardians.find((g) => g.id === 'herald');
    this._boss5Hooks = {
      onRoar: () => this.audio.roar(),
      onPhaseTransition: () => {
        this.audio.roar();
        this.audio.bossPhase(2);   // ==== AUDIO WIRING ==== phase-2 score sting
        this.cameraRig?.shake(0.65);
        this._hitStopT = 0.14;
      },
      onStrike: () => this.audio.swing(true, { pos: this.boss5?.position }),
      onSlashVfx: (pos, facing, kind, p2) => this.vfx?.spawnSlashArc(pos, facing, kind, p2),
      onShockwave: (pos) => {
        this.vfx?.spawnShockwave(pos, 8.5, 0.6);
        this.audio.shockwave({ pos });
        this.cameraRig?.shake(0.55);
      },
      onDeath: (e) => {
        this.audio.victoryStinger();
        this.vfx?.spawnDeathAsh(e?.position ?? this.boss5?.position);
        this.cameraRig?.shake(0.45);
        this._awardRunes(CONFIG.runes.perGuardian);
        this._onKill();
        this._revealOrb('herald', herG.title, herG.reward);
      },
    };
    this.boss5 = new Boss(this.scene, this.world.colliders, { x: herG.x, z: herG.z }, this._boss5Hooks, { stats: CONFIG.bossHerald });
    this.combat.addTarget(this.boss5);

    this._resize();
    this._applyGraphics(); // tiered post stack + glow + shadows + SSAO/godrays + atmosphere
    // A GLB actor that finished loading swaps its procedural body for the
    // rigged one — its meshes must enter the cascade render list then, not
    // through a per-frame poll of every character root.
    this._unsubActorLoaded = onGlbActorLoaded(() => {
      if (this._csm) this._ensureShadowCasters();
    });
    onProgress(1);
    await yieldPaint();
    // dispose() may have run while we were awaiting (StrictMode double-mount
    // or an HMR re-mount). Bail here instead of building a second world into
    // a dead engine — that orphan pass is what left duplicate characters in
    // the live scene.
    if (this._disposed) return;
  }

  _applyQuality() {
    if (!this.engine) return;
    this._applyResolution();
    // A quality change also rebuilds the post pipeline + shadows (low drops both).
    if (this.scene) this._applyGraphics();
  }

  /** Resolution only — the tier's pixel-ratio cap × the governor's render
   *  scale. Never touches the render stack, so the governor can call it
   *  every time it moves the scale. */
  _applyResolution() {
    if (!this.engine) return;
    // The tier owns its own resolution cap (low = 1.0, high = 1.6, ultra = 2.0).
    const cap = getGraphicsProfile(this.settings.quality).pixelRatioCap;
    // The governor may render BELOW that cap (render scale 0.7..1.0) when
    // the frame rate needs it; a disabled governor always renders at the cap.
    const scale = this._adaptive?.enabled ? this._adaptive.renderScale : 1;
    // setHardwareScalingLevel is the inverse of Three's setPixelRatio
    const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
    this.engine.setHardwareScalingLevel(1 / Math.max(0.1, Math.min(dpr, cap) * scale));
  }

  /* ---- Graphics polish: tiered post stack, glow, cascaded moon shadows ----
     Driven by graphics/graphicsConfig.js: getGraphicsProfile(quality)
     merges the tier over CONFIG.render.post / CONFIG.render.shadows so the
     config stays the single tuning baseline:

       'low'    raw scene — no post, no glow, no shadows, no atmosphere,
                no rim light (weak-iGPU mode),
       'medium' ACES grade + bloom + FXAA + grain/vignette + soft shadows,
                but skips the two expensive passes (SSAO prepass, godray RTT),
       'high'   everything, in attach order: SSAO2 → moon godrays →
                DefaultRenderingPipeline. */

  _applyGraphics() {
    const scene = this.scene;
    if (!scene) return;

    // Teardown first — quality toggles rebuild in place. Stale refs from a
    // previous scene are disposed defensively (a disposed scene's objects
    // can throw on teardown).
    this._teardownGraphics();

    const profile = getGraphicsProfile(this.settings.quality);
    this._graphicsProfile = profile;
    const post = profile.post;

    /* ---- Anisotropy is a per-texture upload setting, so the tier has to
       re-apply it to the textures that already exist (the world is built
       before the tier is known). A grazing-angle ground plane issues one
       tap per anisotropy level — on an iGPU this is worth more than most
       post passes. */
    setMaxAnisotropy(profile.anisotropy);
    for (const tex of scene.textures) {
      if (tex && 'anisotropicFilteringLevel' in tex) {
        tex.anisotropicFilteringLevel = Math.min(tex.anisotropicFilteringLevel || 1, profile.anisotropy);
      }
    }

    // The light/shadow set changes with the tier, so frozen materials must
    // be thawed before the rebuild and re-frozen after it (see _freezeStatics).
    this._unfreezeStatics();

    /* Post-processes execute in ATTACH order, so creation order IS the
       render order: SSAO2 attaches its cameras from its constructor, the
       godray VLS attaches its own PostProcess next, and every
       DefaultRenderingPipeline setter rebuilds (detach + reattach) which
       pushes it to the END of camera._postProcesses. Net chain:
         SSAO contact darkening → moon godray scatter → ACES grade/bloom/
         FXAA/grain (the ACES pass also cancels the VLS scene ×1.1 boost,
         see profileExposure). */
    if (profile.ssao && this.camera) this._createSsao(profile.ssao);
    if (profile.godrays && post.enabled && this.camera) this._createGodrays(profile.godrays);
    if (post.enabled && this.camera) this._createPostPipeline(profile);

    if (profile.glow.enabled) {
      const glow = new GlowLayer('glow', scene, { blurKernelSize: profile.glow.blurKernelSize });
      glow.intensity = profile.glow.intensity;
      this._glow = glow;
    }

    // ---- Cascaded moon shadows (tier map size / cascade count / PCF) ----
    const sh = profile.shadows;
    if (sh.enabled) {
      const moon = scene.getLightByName('moon');
      if (moon && moon.direction) {
        const csm = new CascadedShadowGenerator(sh.mapSize, moon);
        csm.numCascades = sh.cascades;
        csm.autoCalcDepthBounds = true; // tight cascades around the action
        csm.lambda = 0.85;
        // shadows.stabilization existed in CONFIG but was never applied, so the
        // cascades re-fit on every camera rotation and the ground shadows
        // shimmered with each mouse movement. Babylon's texel-snap fixes that.
        csm.stabilizeCascades = sh.stabilization !== false;
        csm.depthBias = sh.depthBias;
        csm.normalBias = sh.normalBias;
        csm.usePercentageCloserFiltering = true;
        csm.filteringQuality = sh.filteringQuality ?? 1;
        // The displaced heightfield ground is named 'ground' (the old flat
        // disc auto-named itself 'disc0' — the lookup silently missed after
        // the terrain rebuild and the whole map stopped catching moon
        // shadows, which is what made characters read as floating).
        const ground = scene.getMeshByName('ground');
        if (ground) ground.receiveShadows = true;
        // Tier knobs: cascade cut-off distance and how often the shadow
        // atlas is redrawn (medium redraws every other frame — a moonlit
        // scene is far too slow to show the lag).
        if (sh.maxDistance) csm.shadowMaxZ = sh.maxDistance;
        const map = csm.getShadowMap?.();
        if (map && sh.refreshRate) map.refreshRate = sh.refreshRate;
        if (sh.refreshRate > 1) {
          try { csm.autoCalcDepthBoundsRefreshRate = sh.refreshRate; } catch { /* depth reducer not built yet */ }
        }
        this._csm = csm;
        this._shadowSweepT = 0;
        this._ensureShadowCasters();
      }
    }

    // Camera-relative rim: repurpose the existing 'fill' directional light
    // (no new slot in the 8-light budget) — refreshed every frame in
    // render() via _updateRimLight().
    this._rimLight = profile.rimLight ? scene.getLightByName('fill') : null;

    // Ambient particle ambience follows the tier (0 on 'low').
    this._syncAtmosphere();

    // Blob-shadow discs are redundant transparent draws while the cascades
    // are on; freeze last, once every light and effect exists.
    this._syncBlobShadows();
    this._freezeStatics();
  }

  /** Thaw every material the world build handed over (before a rebuild). */
  _unfreezeStatics() {
    const mats = this.world?.staticMaterials;
    if (!mats) return;
    for (let i = 0; i < mats.length; i += 1) {
      const m = mats[i];
      if (m && m.isFrozen) m.unfreeze();
    }
  }

  /* ---- Material freezing (graphics performance pass) ----
     A frozen material skips its per-mesh uniform updates, which is most of
     the CPU cost of drawing the static world. What it also skips is the
     readiness check: isReadyForSubMesh returns early once the submesh has
     a previously-ready effect. So if a light is enabled/disabled at
     runtime (CommitQuest toggles its orb lights), the defines are marked
     dirty but a frozen material never rebuilds them — it would keep the
     OLD light set. _watchLightSet() thaws every static material for a few
     frames whenever the enabled-light set changes, so the rebuild happens
     and nothing renders with a stale set.

     Everything else is safe: the scene resets its cached material once
     per camera render, so each material is rebound at least once per pass
     (fog density, light intensity and camera uniforms all reach it), and
     the world build never changes the light SET otherwise — fires are
     distance-gated by intensity, not by setEnabled(). */
  _freezeStatics() {
    const mats = this.world?.staticMaterials;
    if (!mats) return;
    for (let i = 0; i < mats.length; i += 1) {
      const m = mats[i];
      if (m && !m.isFrozen) m.freeze();
    }
  }

  /** Cheap per-frame signature of which lights are enabled. */
  _lightSignature() {
    const lights = this.scene?.lights;
    if (!lights) return '';
    let sig = '';
    for (let i = 0; i < lights.length; i += 1) {
      sig += lights[i].isEnabled() ? '1' : '0';
    }
    return sig;
  }

  /** Thaw static materials for a few frames after the light set changed,
   *  so their shader defines rebuild against the new set, then re-freeze. */
  _watchLightSet() {
    const sig = this._lightSignature();
    if (sig !== this._lightSig) {
      this._lightSig = sig;
      this._unfreezeStatics();
      this._refreezeFrames = 4;
    } else if (this._refreezeFrames > 0) {
      this._refreezeFrames -= 1;
      if (this._refreezeFrames === 0) this._freezeStatics();
    }
  }

  /** Hide the redundant blob-shadow discs while cascades are on. */
  _syncBlobShadows() {
    const csmOn = Boolean(this._csm);
    const apply = (e) => {
      if (!e || !e.shadow) return;
      e.blobShadowEnabled = !csmOn;
      e.shadow.isVisible = e.blobShadowEnabled;
    };
    apply(this.player);
    apply(this.horse);
    for (const h of this.husks ?? []) apply(h);
    for (const b of [this.boss, this.boss1, this.boss2, this.boss4, this.boss5]) apply(b);
  }

  /** Dispose every post-process/graphics object _applyGraphics may have
   *  built. Shared with dispose() so there is exactly one teardown path. */
  _teardownGraphics() {
    if (this._pipeline) { try { this._pipeline.dispose(); } catch { /* stale */ } this._pipeline = null; }
    if (this._glow) { try { this._glow.dispose(); } catch { /* stale */ } this._glow = null; }
    if (this._csm) { try { this._csm.dispose(); } catch { /* stale */ } this._csm = null; }
    // SSAO2 holds RTTs + a prepass; dispose(false) keeps the scene's
    // geometry-buffer renderer alive for whoever else may use it.
    if (this._ssao) { try { this._ssao.dispose(false); } catch { /* stale */ } this._ssao = null; }
    // VLS.dispose(camera) detaches the PP and drops its occlusion RTT.
    if (this._godrays) { try { this._godrays.dispose(this.camera); } catch { /* stale */ } this._godrays = null; }
    this._rimLight = null;
  }

  /** SSAO2 — half-res ambient-occlusion prepass (high tier only). Contact
   *  darkening in creases/corners; the noise hides the 0.5 ratio. */
  _createSsao(cfg) {
    if (!SSAO2RenderingPipeline.IsSupported) return;   // hardware guard
    try {
      const ssao = new SSAO2RenderingPipeline('ssao', this.scene, {
        ssaoRatio: cfg.ssaoRatio,
        blurRatio: cfg.blurRatio,
      }, [this.camera]);
      ssao.totalStrength = cfg.totalStrength;
      ssao.radius = cfg.radius;
      ssao.samples = cfg.samples;
      ssao.epsilon = cfg.epsilon;
      ssao.base = cfg.base;
      ssao.maxZ = cfg.maxZ;
      ssao.bilateralSamples = cfg.bilateralSamples;
      this._ssao = ssao;
    } catch (err) {
      // A failed prepass must never take the game down with it.
      console.warn('[gfx] SSAO disabled:', err);
      this._ssao = null;
    }
  }

  /** Volumetric moon godrays (high tier only). The VLS renders a quarter
   *  -res occlusion RTT every frame (bright moon disc + black world), then
   *  radially smears it toward the moon and composites: the composite
   *  shader re-adds the scene at ×1.1, so pipeline exposure is divided by
   *  that factor in profileExposure — no double brightness. */
  _createGodrays(cfg) {
    const scene = this.scene;
    const moon = scene.getMeshByName('moon');
    if (!moon) return;
    try {
      const vls = new VolumetricLightScatteringPostProcess('godrays', {
        postProcessRatio: 1,      // composite runs at full resolution
        passRatio: cfg.passRatio, // occlusion RTT at 40% — rays are low-freq
      }, this.camera, moon, cfg.samples);
      vls.exposure = cfg.exposure;
      vls.weight = cfg.weight;
      vls.decay = cfg.decay;
      vls.density = cfg.density;
      // Sky elements must not occlude the rays — they ARE the sky (and the
      // halo sprites would punch black holes through the streaks).
      const excluded = [];
      const names = ['skyDome', 'stars', 'faintStars', 'moonGlow', 'moonHalo2'];
      for (let i = 0; i < names.length; i += 1) {
        const m = scene.getMeshByName(names[i]);
        if (m) excluded.push(m);
      }
      vls.excludedMeshes = excluded;
      this._godrays = vls;
    } catch (err) {
      console.warn('[gfx] godrays disabled:', err);
      this._godrays = null;
    }
  }

  /** DefaultRenderingPipeline: ACES grade + selective bloom + FXAA +
   *  grain/vignette + (medium+) chroma/anamorphic edge treatments. */
  _createPostPipeline(profile) {
    const scene = this.scene;
    const post = profile.post;
    const pipeline = new DefaultRenderingPipeline('post', true, scene, [this.camera]);
    // MSAA resolves geometric edges; FXAA cleans what is left (specular
    // shimmer, thin emissive lines). Both together read as a clean frame
    // without the shimmer FXAA alone leaves on thin geometry.
    pipeline.samples = profile.msaa ?? 1;
    pipeline.fxaaEnabled = post.fxaa;
    if (post.bloom) {
      pipeline.bloomEnabled = true;
      pipeline.bloomThreshold = post.bloomThreshold;
      pipeline.bloomWeight = post.bloomWeight;
      pipeline.bloomKernel = post.bloomKernel;
      pipeline.bloomScale = post.bloomScale;
    }
    if (post.sharpen) {
      pipeline.sharpenEnabled = true;
      pipeline.sharpen.amount = post.sharpenAmount;
      pipeline.sharpen.edgeAmount = 0.16;
    }
    if (post.grain) {
      pipeline.grainEnabled = true;
      pipeline.grain.intensity = post.grainIntensity;
      // Per-frame grain flicker is exactly the kind of motion
      // prefers-reduced-motion asks us to calm — freeze it there.
      const reduced = typeof window !== 'undefined'
        && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      pipeline.grain.animated = !reduced;
    }
    if (post.vignette) {
      pipeline.vignetteEnabled = true;
      pipeline.vignetteWeight = post.vignetteWeight;
      pipeline.vignetteCameraFov = post.vignetteCameraFov;
    }
    if (post.chroma) {
      pipeline.chromaticAberrationEnabled = true;
      pipeline.chromaticAberration.aberrationAmount = post.chromaAmount;
    }
    if (post.anamorphic) {
      // NB: unlike grain/sharpen, Babylon flattens the anamorphic knobs
      // directly onto the pipeline (there is no `.anamorphicFlare` object).
      pipeline.anamorphicFlareEnabled = true;
      pipeline.anamorphicFlareWeight = post.anamorphicWeight;
    }
    // The pipeline owns image processing when active — carry over the
    // scene's ACES grade and apply the CONFIG cinematic split-tone
    // (cold moonlit shadows, warm ember highlights). profileExposure()
    // pre-divides by the godray composite's scene ×1.1 boost so the final
    // brightness matches the config exposure exactly.
    const ip = pipeline.imageProcessing;
    ip.toneMappingEnabled = true;
    ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    ip.exposure = profileExposure(profile);
    ip.contrast = post.contrast ?? 1.18;
    if (post.curves) {
      const cc = ip.colorCurves;
      cc.shadowsHue = post.shadowsHue;
      cc.shadowsSaturation = post.shadowsSat;
      cc.highlightsHue = post.highlightsHue;
      cc.highlightsSaturation = post.highlightsSat;
    }
    if (post.vignetteColor != null) {
      ip.vignetteColor = color4FromHex(post.vignetteColor, 0);
    }
    this._pipeline = pipeline;
  }

  /** Ambient particle field follows the quality tier. Rebuilt ONLY when the
   *  tier counts actually change, so a settings tick doesn't churn GPU
   *  resources; disposed entirely on 'low' (embers: 0, mist: 0). */
  _syncAtmosphere() {
    const tier = this._graphicsProfile?.atmosphere;
    if (!tier || !this.scene || this._disposed) return;
    const key = `${tier.embers}:${tier.mist}`;
    if (this.atmosphere) {
      if (this.atmosphere.tierKey === key) return;
      this.atmosphere.dispose();
      this.atmosphere = null;
    }
    if (tier.embers > 0) {
      this.atmosphere = new AtmosphereSystem(this.scene, () => this.player?.position, tier);
    }
  }

  /** Camera-relative rim light: the 'fill' directional always travels AWAY
   *  from the view direction, i.e. it comes from behind the camera and
   *  skims every silhouette — the classic edge light that separates the
   *  knight (and each enemy) from the dark background. Mutates the light's
   *  direction Vector3 in place: zero allocations in the render loop. */
  _updateRimLight() {
    const light = this._rimLight;
    const cam = this.camera;
    if (!light || !cam) return;
    cam.getDirectionToRef(this._rimLocalAxis, this._rimForward);
    const d = this._rimDirection;
    d.set(-this._rimForward.x, -0.35, -this._rimForward.z);
    d.normalize();
    light.direction.copyFrom(d);
  }

  /** Characters cast shadows as their GLBs land (models swap in async).
   *  Only real Meshes enter the shadow renderList — a TransformNode there
   *  crashes ObjectRenderer.dispose (no getMaterialForRenderPass).
   *
   *  This used to run EVERY frame and walk every character root's child
   *  meshes. It now runs at world build and whenever a GLB actor finishes
   *  loading (onGlbActorLoaded), plus a slow safety sweep. */
  _ensureShadowCasters() {
    const csm = this._csm;
    if (!csm) return;
    const roots = this._casterRoots();
    for (const r of roots) {
      if (!r || typeof r.getChildMeshes !== 'function') continue;
      for (const m of r.getChildMeshes()) {
        // Flag per-GENERATOR, not globally: _applyGraphics() rebuilds the CSM
        // (quality/settings), and a boolean flag made the new generator skip
        // every already-tagged mesh — empty render list, zero character
        // shadows, everyone "floating".
        if (m._inCsm === csm) continue;
        m._inCsm = csm;
        csm.addShadowCaster(m);
      }
    }
  }

  /** Reused scratch list of every character root that can cast shadows. */
  _casterRoots() {
    const roots = this._casterRootList ?? (this._casterRootList = []);
    roots.length = 0;
    if (this.player?.model) roots.push(this.player.model);
    for (const h of this.husks ?? []) if (h.model) roots.push(h.model);
    for (const b of [this.boss, this.boss1, this.boss2, this.boss4, this.boss5]) if (b?.model) roots.push(b.model);
    return roots;
  }

  /** Distance-gate the cascade render list: a caster past shadowCasterDistance
   *  can never land inside a cascade, so keeping it in the list only costs
   *  the per-cascade culling walk. */
  _pruneShadowCasters() {
    const csm = this._csm;
    const map = csm?.getShadowMap?.();
    const list = map?.renderList;
    if (!list || !list.length) return;
    const px = this.player?.position?.x ?? 0;
    const pz = this.player?.position?.z ?? 0;
    const maxD = Math.min(
      CONFIG.render.shadowCasterDistance,
      this._graphicsProfile?.shadows?.maxDistance ?? CONFIG.render.shadowCasterDistance
    );
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const m = list[i];
      const p = m.getAbsolutePosition?.();
      if (!p) continue;
      const dx = p.x - px;
      const dz = p.z - pz;
      if (dx * dx + dz * dz > maxD * maxD) {
        csm.removeShadowCaster(m, false);
        // Clear the per-generator tag so the next sweep may re-admit it.
        m._inCsm = null;
      }
    }
  }

  _resize() {
    if (!this.engine || !this.camera) return;
    // Babylon reads the canvas size and derives the projection itself
    this.engine.resize();
  }

  start() {
    if (this.started) return;
    this.started = true;
    this._lastT = performance.now();
    const loop = (t) => {
      if (this._disposed) return;
      this._raf = requestAnimationFrame(loop);
      const rawDt = (t - this._lastT) / 1000;
      const dt = Math.min(rawDt, 0.05); // clamp hitches
      this._lastT = t;
      let sampled = false;
      if (this._hitStopT > 0) {
        // Brief impact freeze on landed hits
        this._hitStopT -= dt;
      } else if (!this.paused) {
        this.update(dt);
        sampled = true;
      }
      this.render();
      this._runAdaptive(rawDt, sampled);
    };
    this._raf = requestAnimationFrame(loop);
  }

  /* ---- Adaptive quality: feed the governor and apply what it decides ----
     Only frames that actually simulated gameplay are sampled: a paused menu
     over a frozen sim (or a hit-stop) is not a measurement of GPU load. */
  _runAdaptive(rawDt, sampled) {
    const gov = this._adaptive;
    if (!gov || !this.engine) return;
    const decision = gov.update(rawDt, sampled);
    if (!decision) return;
    if (decision.tierChanged) {
      // One-way step-down. The 'graphicsSettings' event lets React persist
      // the tier actually in use and show the toast.
      this._autoTier = decision.tier;
      this.settings.quality = decision.tier;
      this._emitGraphicsSettings('auto');
      this._applyQuality();
      this._adaptive.reset(true);
      return;
    }
    // Render-scale move inside the tier's band — no rebuild, just a resize.
    this._applyResolution();
  }

  /** Tell the UI the engine changed graphics settings on its own (the
   *  governor stepped a tier down, or a manual pick switched it off). */
  _emitGraphicsSettings(reason) {
    this.hooks.onEvent?.('graphicsSettings', {
      quality: this.settings.quality,
      autoGraphics: this.settings.autoGraphics !== false,
      reason,
    });
  }

  pause() {
    this.paused = true;
    // Don't let mouse deltas accumulate behind a menu
    this.input?.clearDeltas();
    this.audio.setPaused(true);   // ==== AUDIO WIRING ==== music fade + ambience duck
  }

  resume() {
    this.paused = false;
    this._lastT = performance.now();
    this.audio.setPaused(false);  // ==== AUDIO WIRING ====
  }

  /** ==== AUDIO WIRING ====
   *  SceneBuilder exposes world.audioEmitters (road braziers, arena corner
   *  braziers, the sanctum fog gate) — the authoritative coordinates that
   *  replace AudioManager's hand-copied defaults. Idempotent (addEmitter
   *  replaces by id) and safe to call before the AudioContext exists:
   *  EmitterField is created lazily on the first gesture, so enterGame()
   *  re-runs it after ensure(). */
  _syncAudioEmitters() {
    const list = this.world?.audioEmitters;
    if (!list) return;
    for (let i = 0; i < list.length; i += 1) {
      const e = list[i];
      this.audio.addEmitter(e.id, e);
    }
  }

  /** A guardian falls: reveal the Commit orb it was sworn to protect.
   *  The kill is persisted so the guardian stays dead across death/reload. */
  _revealOrb(guardian, name, reward) {
    Progress.markDefeated(guardian);
    const commit = this.quest?.revealGuarded(guardian);
    this.audio?.commitPickup?.();
    this.hooks.onEvent?.('bossSlain', { name, perk: reward });
    return commit;
  }

  /* ---- Guardian arena seals + checkpoint fires ---- */

  _guardianOf(id) {
    if (id === 'malikor') return this.boss1 ?? null;
    if (id === 'valkyr') return this.boss2 ?? null;
    if (id === 'colossus') return this.boss4 ?? null;
    if (id === 'herald') return this.boss5 ?? null;
    const g = CONFIG.guardians.find((k) => k.id === id);
    if (!g?.bossName || !this.husks) return null;
    return this.husks.find((h) => h.isMiniBoss && h.name === g.bossName) ?? null;
  }

  _resetArenaSeals() {
    if (!this._arenaSeals) return;
    for (const s of this._arenaSeals) {
      s.sealed = false;
      if (s.barrier) {
        s.barrier.dispose();
        s.barrier = null;
      }
    }
  }

  /** Trap the player inside an active guardian's arena until it falls. */
  _updateArenaSeals(dt) {
    if (!this._arenaSeals) return;
    const t = performance.now() * 0.001;
    const R = CONFIG.arena.sealRadius;
    for (const s of this._arenaSeals) {
      const guardian = this._guardianOf(s.g.id);
      const alive = Boolean(guardian) && !guardian.dead;
      const dx = this.player.position.x - s.g.x;
      const dz = this.player.position.z - s.g.z;
      const d = Math.hypot(dx, dz);

      if (s.sealed) {
        if (!alive) {
          // Guardian fell — the arcane barrier dissolves.
          s.sealed = false;
          if (s.barrier) {
            s.barrier.dispose();
            s.barrier = null;
          }
          continue;
        }
        // Keep the player locked inside the fighting ground.
        if (d > R - 0.4) {
          const k = (R - 0.4) / (d || 1);
          this.player.position.x = s.g.x + dx * k;
          this.player.position.z = s.g.z + dz * k;
          this.cameraRig?.shake(0.05);
        }
        // ...and every OTHER enemy out — the arena's own guardian is the
        // only thing besides the player allowed inside the barrier.
        if (this.husks) {
          const outR = R + 0.6;
          for (const h of this.husks) {
            if (h.dead || h === guardian) continue;
            const hx = h.position.x - s.g.x;
            const hz = h.position.z - s.g.z;
            const hd = Math.hypot(hx, hz);
            if (hd < outR) {
              const k = outR / (hd || 1);
              h.position.x = s.g.x + hx * k;
              h.position.z = s.g.z + hz * k;
            }
          }
        }
        if (s.barrier) {
          s.barrier.material.alpha =
            0.16 + Math.sin(t * 5 + s.g.x) * 0.05 + Math.sin(t * 13) * 0.03;
        }
      } else if (alive && d < R) {
        // Entering an active guardian's arena seals every exit.
        s.sealed = true;
        // ...and wakes the champion: Boss-base guardians (Colossus/Herald)
        // gate their whole engage/chase state machine on `started`.
        guardian.started = true;
        const mat = unlitMat(this.scene, {
          color: s.g.color,
          alpha: 0.18,
          doubleSided: true,
        });
        mat.alphaMode = BabylonEngine.ALPHA_ADD;  // was AdditiveBlending
        mat.disableDepthWrite = true;             // was depthWrite:false
        mat.fogEnabled = false;                   // was fog:false
        mat.maxSimultaneousLights = 6;
        s.barrier = MeshBuilder.CreateCylinder(`seal_${s.g.id}`, {
          diameter: R * 2,
          height: 6.0,
          tessellation: 48,
          cap: Mesh.NO_CAP,
          sideOrientation: Mesh.DOUBLESIDE,
        }, this.scene);
        s.barrier.material = mat;
        s.barrier.position.set(s.g.x, 3.0, s.g.z);
        this.hooks.onEvent?.('arenaSealed', { name: s.g.title });
      }
    }
  }

  /** Souls rest rule: resting at any fire resurrects the rank and file and
     teleports the living back to their vigils. Fallen guardians/mini-bosses
     STAY dead — their orbs are one-time quest rewards. Returns the number
     of actually-revived husks. */
  _respawnEnemies() {
    let revived = 0;
    for (const husk of this.husks) {
      if (husk.isMiniBoss && husk.dead) continue;
      if (husk.dead) revived += 1;
      husk.reset();
    }
    return revived;
  }

  /** Checkpoint fires: animate, hint the player, and honour the Y press. */
  _updateCheckpoints(dt) {
    if (!this.checkpoints?.length) return;
    let near = null;
    const gate = CONFIG.render.fireActiveDistance;
    const px = this.player.position.x;
    const pz = this.player.position.z;
    for (const cp of this.checkpoints) {
      const d = Math.hypot(px - cp.position.x, pz - cp.position.z);
      // Distance gate: a fire the player cannot see stops its particles,
      // flame animation and light flicker (Bonfire.setDormant). The rest
      // hint / Y-press logic below is unchanged.
      cp.setDormant?.(d > gate);
      cp.update(dt);
      if (d < 3.4) near = cp;
    }
    if (near) {
      if (this._activeCheckpoint !== near) {
        this._activeCheckpoint = near;
        this.hooks.onEvent?.('checkpointNear');
      }
      if (this.input?.consumeCheckpoint()) {
        // Stand just outside the fire, facing the arena ahead.
        this.player.respawnPoint = {
          x: near.position.x,
          z: near.position.z + 2.0,
          facing: Math.PI,
        };
        this.audio.bonfire();
        near.surge();
        this.player.fullRestore();   // resting at ANY fire = full heal + estus
        this._respawnEnemies();
        this.hooks.onEvent?.('bonfireMenu', this._bonfireInfo());
        this.hooks.onEvent?.('checkpointSet');
      }
    } else {
      this._activeCheckpoint = null;
      this.input?.consumeCheckpoint(); // flush stray presses
    }
  }

  /** Enter the playable world (from the title screen).
   *  init() is async, so an impatient click can land before the world is
   *  built. Returning false (instead of throwing on a null player) keeps the
   *  React error boundary from dumping the player back to the portfolio home. */
  /** Enter the playable world. Progress (slain guardians, collected orbs,
   *  runes) persists across death/reload by default — souls rule: bosses you
   *  killed stay dead, only grunts rise again. Pass { fresh: true } for a
   *  New Game, which wipes the save. */
  enterGame(options = {}) {
    if (!this.player) return false;
    if (options.fresh) Progress.reset();
    this.mode = 'playing';
    this.audio.setGameplayActive(true);   // ==== AUDIO WIRING ==== music layer up
    this._syncAudioEmitters();            // ==== AUDIO WIRING ==== (ctx exists now)
    this.paused = false;
    this._lastT = performance.now();
    this.lockTarget = null;
    this.vfx?.clearAll();
    if (this.input) {
      this.input.clearDeltas();
      this.input._buffered.length = 0;
    }
    this.player.reset();
    this._applyProgressStats();   // re-apply level bonuses on top of the reset
    this.player.dismount();       // never spawn mounted
    this.horse?.reset();          // steed is unsummoned until called (H)
    this.cameraRig.reset(this.player.position, this.player.facing);
    // Grunts rise again; slain orb-wardens stay dead.
    for (const husk of this.husks) {
      if (husk._guardianId && Progress.isDefeated(husk._guardianId)) this._defeatOnLoad(husk);
      else husk.reset();
    }
    // Arena barriers drop when the world resets
    this._resetArenaSeals();
    // Slain guardians stay dead; the rest return to their vigils.
    this._restoreBoss(this.boss1, 'malikor');
    this._restoreBoss(this.boss2, 'valkyr');
    this._restoreBoss(this.boss3, 'sovereign');
    this._restoreBoss(this.boss4, 'colossus');
    this._restoreBoss(this.boss5, 'herald');
    if (this.quest) this.quest.syncProgress();
    if (this.tutorial) this.tutorial.reset();
    // Fresh start: drop any stale lock-on so the reticle can't linger at a
    // dead target's position after a respawn/restart.
    this.lockTarget = null;
    this.vfx?.setLockOnTarget(null);
    this._bossStarted = false;
    return true;
  }

  /** Bring a guardian back only if the player has not already slain it. */
  _restoreBoss(boss, id) {
    if (!boss) return;
    if (Progress.isDefeated(id)) this._defeatOnLoad(boss);
    else boss.reset();
  }

  /** Drop a boss/mini-boss straight into its dead state (no revive, no
   *  re-fired victory) so an already-slain guardian loads as gone. The
   *  per-frame dead branch then keeps its model faded and its AI off. */
  _defeatOnLoad(entity) {
    entity.reset();
    entity.dead = true;
    entity.health = 0;
    entity.started = false;
    entity._victoryFired = true;   // never re-fire victory / orb reveal
    entity._deathT = 999;          // skip the death animation — already gone
  }

  /* ===================== RUNES + LEVELING ===================== */

  /** Bank runes on a kill — the souls currency that funds level-ups. The HUD
      polls getHudState(), so the counter updates without a per-kill toast. */
  _awardRunes(amount) {
    if (!amount) return;
    // Exploration Relic: Rune-Seeker Charm scales every kill's income.
    const mult = this.quest?.relicBonus?.runeMult ?? 1;
    Progress.addRunes(Math.round(amount * mult));
    this.hooks.onEvent?.('runes', { total: Progress.runes });
  }

  /** Exploration Relic: Ashen Ring heals on every kill (any foe, boss included). */
  _onKill() {
    const p = this.player;
    const heal = this.quest?.relicBonus?.healOnKill ?? 0;
    // A kill landed by the knight's own swing can never coincide with their
    // death, but a boss-phase script could — never heal a corpse.
    if (!p || p.state === PlayerState.DEAD || heal <= 0) return;
    p.health = Math.min(p.maxHealth, p.health + heal);
  }

  /** Rune cost to advance from the current level to the next. */
  _levelCost() {
    const r = CONFIG.runes;
    const lv = Math.max(1, Progress.level);
    return r.levelBase + (lv - 1) * r.levelStep;
  }

  /** Single source of truth for level -> player stats. Runs after every
      reset() (spawn / respawn / restart) so earned level bonuses are always
      reflected, and again on level-up to apply the new package. */
  _applyProgressStats() {
    const p = this.player;
    if (!p) return;
    const r = CONFIG.runes;
    const lv = Math.max(1, Progress.level) - 1;   // levels above the start
    p.maxHealth = CONFIG.player.maxHealth + lv * r.healthPerLevel;
    p.maxStamina = CONFIG.player.maxStamina + lv * r.staminaPerLevel;
    p.attackBonus = lv * r.attackPerLevel;
    // fresh spawn/respawn tops up to the (possibly raised) caps
    p.health = p.maxHealth;
    p.stamina = p.maxStamina;
  }

  /** Spend runes to gain a level (the bonfire menu calls this via
      tryLevelUp()). One level per click; the menu handles feedback. */
  _tryLevelUp() {
    const cost = this._levelCost();
    if (Progress.runes < cost) return false;
    Progress.setRunes(Progress.runes - cost);
    Progress.addLevel();
    this._applyProgressStats();   // apply the new stat package (tops to full)
    return true;
  }

  /** Snapshot the bonfire level-up menu reads/writes. */
  _bonfireInfo() {
    const r = CONFIG.runes;
    return {
      level: Progress.level,
      runes: Progress.runes,
      levelCost: this._levelCost(),
      healthPerLevel: r.healthPerLevel,
      staminaPerLevel: r.staminaPerLevel,
      attackPerLevel: r.attackPerLevel,
    };
  }

  /** Public: spend runes on one level (called from the bonfire menu).
      Returns the refreshed snapshot so the menu re-renders in place.
      ==== INTEGRATION: emit `levelUp` only when a level was actually
      gained — the controller toast and the audio stinger both listen
      for this event (it was previously never emitted). ==== */
  tryLevelUp() {
    const gained = this._tryLevelUp();
    if (gained) {
      this.hooks.onEvent?.('levelUp', { level: Progress.level });
    }
    return this._bonfireInfo();
  }

  /* ===================== MOUNT ===================== */

  /** H: summon the steed beneath you (mount) or dismount and vanish it. */
  _toggleMount() {
    const p = this.player;
    if (!p || !this.horse) return;
    if (p.mounted) {
      p.dismount();
      this.horse.despawn();
      this.vfx?.spawnDustPuff(p.position, 10);
    } else {
      this.horse.summon(p.position, p.facing);
      p.mount();
      this.vfx?.spawnDustPuff(p.position, 14);
    }
  }

  /** Back to the title-screen orbit. */
  exitToTitle() {
    this.mode = 'title';
    this.audio.setGameplayActive(false);   // ==== AUDIO WIRING ==== back to title bed
    this.lockTarget = null;
    this.vfx?.clearAll();
    this.input?.releasePointerLock();
    this.input?.clearDeltas();
  }

  toggleLockOn() {
    if (this.lockTarget) {
      this.lockTarget = null;
      this.vfx?.setLockOnTarget(null);
      this.audio.lockOn(false);
      return;
    }
    const list = this._sortedLockCandidates();
    if (list.length) this._setLockTarget(list[0]);
  }

  /** Mouse-wheel target cycling while locked (souls-style swap). */
  cycleLockOn(dir = 1) {
    if (!this.lockTarget) return;
    const list = this._sortedLockCandidates();
    if (list.length < 2) return;
    const i = list.indexOf(this.lockTarget);
    const next = list[(i + dir + list.length) % list.length];
    if (next) this._setLockTarget(next);
  }

  _setLockTarget(c) {
    this.lockTarget = c;
    this.vfx?.setLockOnTarget(c);
    this.audio.lockOn(true);
  }

  // Souls-style tab targeting: score candidates by how centered they are
  // on the camera (cone dot) with a light distance penalty, instead of
  // raw nearest — an enemy off-screen loses to one you are facing. The
  // sorted list also drives wheel-cycling so swap order stays intuitive.
  _sortedLockCandidates() {
    const cfg = CONFIG.lockOn;
    const pool = [];
    if (this.boss && !this.boss.dead && this.boss.state !== 'intro') pool.push(this.boss);
    // Arena guardians are lockable too — the pool used to hold only the
    // Sovereign and the husks, so Malikor/Valkyr could never be targeted.
    for (const b of [this.boss1, this.boss2, this.boss4, this.boss5]) {
      if (b && !b.dead && b.state !== 'intro') pool.push(b);
    }
    for (const h of this.husks) if (!h.dead) pool.push(h);
    // Camera forward on the XZ plane (normalized)
    const fwd = this.camera
      ? this.camera.getDirection(Vector3.Forward())
      : new Vector3(0, 0, 1);
    const fl = Math.hypot(fwd.x, fwd.z) || 1;
    const fx = fwd.x / fl;
    const fz = fwd.z / fl;
    const scored = [];
    for (const c of pool) {
      const dx = c.position.x - this.player.position.x;
      const dz = c.position.z - this.player.position.z;
      const d = Math.hypot(dx, dz);
      if (d > cfg.maxRange) continue;
      const inv = 1 / (d || 1);
      const dot = dx * inv * fx + dz * inv * fz;
      // Cone filter, forgiving up close (blind-side picks still work in a scrum)
      if (dot < cfg.selectCone && d > 6) continue;
      scored.push({ c, score: dot * 2.5 - d * 0.02 });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.map((s) => s.c);
  }

  _spawnHusks() {
    const G = (id) => CONFIG.guardians.find((g) => g.id === id);
    const exe = G('executioner');
    const warden = G('warden');
    // Scattered grunt husks (positions live in CONFIG.husk.spawns) +
    // 2 guardian mini-bosses (each reveals a Commit orb on death)
    const spots = [
      ...CONFIG.husk.spawns.map((s) => ({ x: s.x, z: s.z, options: { variant: s.type || 'husk' } })),
      {
        x: exe.x,
        z: exe.z,
        guardian: exe.id,
        bossName: exe.title,
        reward: exe.reward,
        options: { isMiniBoss: true, name: exe.bossName, tint: exe.color },
      },
      {
        x: warden.x,
        z: warden.z,
        guardian: warden.id,
        bossName: warden.title,
        reward: warden.reward,
        options: { isMiniBoss: true, name: warden.bossName, tint: warden.color },
      },
    ];
    this.husks = spots.map((s) => {
      // Per-husk hook copy (docs/INTEGRATION.md → ashen-ai onCast + combat
      // spatial audio): the shared _huskHooks object can't know WHICH husk
      // fired, so each instance gets its own hooks and closes over itself —
      // windup/strike then carry { pos } and hexers get a cast flash.
      // Built once at spawn; zero per-frame cost.
      const hooks = { ...this._huskHooks };
      if (s.guardian) {
        // ==== AUDIO WIRING ==== (same spatial die + death-ash as grunts)
        hooks.onDeath = (h) => {
          this.audio.enemyDie({ pos: h?.position });
          this.vfx?.spawnDeathAsh(h?.position);
          this._awardRunes(CONFIG.runes.perWarden);
          this._onKill();
          this._revealOrb(s.guardian, s.bossName, s.reward);
        };
      }
      const husk = new Husk(this.scene, this.world.colliders, s, hooks, s.options);
      // Assigned after construction (Husk keeps the same object reference),
      // so the closure can read husk.position at fire time.
      hooks.onWindup = () => this.audio.huskWindup({ pos: husk.position });
      hooks.onStrike = () => this.audio.swing(false, { pos: husk.position });
      hooks.onGuardDeflect = (pos) => {
        this.audio.block({ pos });
        this.vfx?.spawnShieldSparks(pos, false);
      };
      if (s.options?.variant === 'hexer') {
        // ==== AUDIO/VFX WIRING ==== hexer bolt release: violet flare so the
        // cast reads at pack distance (ashen-ai `onCast` was a silent no-op).
        hooks.onCast = () => this.vfx?.spawnCastFlash(husk.position);
        hooks.onBoltImpact = (pos) => {
          this.audio.boltImpact?.({ pos });
          this.vfx?.spawnImpact(pos, false);
        };
      }
      husk._guardianId = s.guardian || null;   // persistent-slay bookkeeping
      return husk;
    });
    for (const husk of this.husks) this.combat.addTarget(husk);
  }

  /** Ambient world animation + gameplay or title orbit. */
  update(dt) {
    // Second arg = player position: drives the per-zone fog-density lerp
    // (thicker toward the northern sanctum, deeper haze on the outer belt).
    // Null on 'low' — graphicsConfig.zoneFog is off there, so the scene
    // keeps the plain CONFIG baseline density.
    this.world.updateAmbience(dt,
      this._graphicsProfile?.zoneFog ? this.player?.position : null);
    this.atmosphere?.update();

    if (this.mode === 'playing' && this.player && this.cameraRig) {
      // Lock-On toggle input (Tab) + wheel target cycling
      if (this.input?.consumeLockOn()) {
        this.toggleLockOn();
      }

      // Mount toggle (H) — resolve before player.update so this frame's
      // movement/animation already reflects the new mounted state.
      if (this.input?.consumeMount()) {
        this._toggleMount();
      }
      if (this.horse) this.horse.mounted = this.player.mounted;
      const cyc = this.input?.consumeCycle?.() || 0;
      if (cyc) this.cycleLockOn(cyc > 0 ? 1 : -1);

      // Check lock-on target validity (distance / death)
      if (this.lockTarget) {
        const d = Math.hypot(
          this.lockTarget.position.x - this.player.position.x,
          this.lockTarget.position.z - this.player.position.z
        );
        if (this.lockTarget.dead || d > CONFIG.lockOn.maxRange) {
          this.toggleLockOn();
        } else {
          const opening = findCriticalOpening(this.player, this.combat);
          const critKind = opening && opening.target === this.lockTarget ? opening.kind : null;
          this.vfx?.setLockOnTarget(this.lockTarget, critKind);
        }
      } else {
        this.vfx?.setLockOnTarget(null);
      }

      // Update simulation
      // Attack tokens: only the closest few husks may commit to a swing —
      // the rest circle and wait for an opening (souls-like mob packs).
      // Big aggro pulls unlock extra tokens, up to CONFIG.husk.maxAttackers.
      const engagedHusks = this._engagedScratch;
      engagedHusks.length = 0;
      for (let i = 0; i < this.husks.length; i += 1) {
        const h = this.husks[i];
        if (!h.dead && h.state !== EnemyState.IDLE) engagedHusks.push(h);
      }
      // Same nearest-first order as before; the comparator is built once
      // (constructor) so this sort allocates no closure per frame.
      engagedHusks.sort(this._byPlayerDistance);
      let nearbyCount = 0;
      for (const h of engagedHusks) {
        const d = Math.hypot(h.position.x - this.player.position.x, h.position.z - this.player.position.z);
        if (d < 8) nearbyCount += 1;
      }
      // Husks already committed to a swing (windup/strike/recover) hold their
      // token for the whole animation — subtract them so a fresh attacker
      // can't start a second swing on top of an in-flight one. Mini-bosses
      // draw from the same pool: an attacking mini counts as in-flight too.
      let inFlight = 0;
      for (const h of engagedHusks) {
        if (h.state === EnemyState.WINDUP
          || h.state === EnemyState.STRIKE
          || h.state === EnemyState.RECOVER) inFlight += 1;
      }
      let tokens = Math.max(
        0,
        Math.min(CONFIG.husk.maxAttackers, CONFIG.ai.huskAttackTokens + Math.floor(nearbyCount / 4)) - inFlight
      );
      for (const h of engagedHusks) {
        // Husks already mid-swing keep their turn; the leftover budget goes
        // to whoever is still waiting. Mini-bosses share that budget but
        // still get the opening swing when nothing else is in-flight.
        if (h.state === EnemyState.WINDUP
          || h.state === EnemyState.STRIKE || h.state === EnemyState.RECOVER) {
          h.attackToken = true;
          continue;
        }
        // COOLDOWN / HIT husks can't commit this frame (they're recovering
        // or reeling) but are sorted first by distance. Let them hold a token
        // WITHOUT consuming budget — otherwise the closest husk hogs a token
        // it can't use, and the husk that's actually ready never gets to swing.
        if (h.state === EnemyState.COOLDOWN || h.state === EnemyState.HIT) {
          h.attackToken = h.isMiniBoss ? (tokens > 0 || inFlight === 0) : tokens > 0;
          continue;
        }
        h.attackToken = h.isMiniBoss ? (tokens > 0 || inFlight === 0) : tokens > 0;
        if (tokens > 0) tokens -= 1;
      }
      this.player.update(dt, this.input, this.cameraRig.yaw, this.combat, this.lockTarget);
      // Sync the steed AFTER the rider so it reads THIS frame's position
      // (incl. jump height) — keeps the seat gap constant during leaps
      // instead of the horse lagging a frame behind the knight.
      if (this.horse) this.horse.update(dt, this.player);
      /* ---- Husks: distance gate, then simulate ----
         An IDLE husk past entityCullDistance is deep inside the fog (see
         CONFIG.render.entityCullDistance): it is hidden, its clips are
         stopped and update() is skipped entirely. Only IDLE husks are
         gated — anything engaged or dying keeps simulating exactly as
         before, so perception, leashes and death fades are untouched. */
      const cullD = CONFIG.render.entityCullDistance;
      const cullD2 = cullD * cullD;
      const ppx = this.player.position.x;
      const ppz = this.player.position.z;
      for (let i = 0; i < this.husks.length; i += 1) {
        const husk = this.husks[i];
        if (!husk.dead && husk.state === EnemyState.IDLE) {
          const hx = husk.position.x - ppx;
          const hz = husk.position.z - ppz;
          if (hx * hx + hz * hz > cullD2) {
            this._setEntityCulled(husk, true);
            continue;
          }
        }
        this._setEntityCulled(husk, false);
        husk.update(dt, this.player, CONFIG.player.radius);
      }
      // Group aggro: one alerted husk pulls its neighbours off their vigils
      // (souls packs wake together, not one at a time). The outer loop walks
      // the engaged husks already gathered above and the inner loop a
      // per-frame idle list, so only pairs that can actually be in range
      // are tested.
      if (CONFIG.ai.huskGroupAggro > 0) {
        const gr2 = CONFIG.ai.huskGroupAggro * CONFIG.ai.huskGroupAggro;
        const idle = this._idleScratch;
        idle.length = 0;
        for (let i = 0; i < this.husks.length; i += 1) {
          const n = this.husks[i];
          if (!n.dead && n.state === EnemyState.IDLE && !n.isMiniBoss) idle.push(n);
        }
        for (let i = 0; i < engagedHusks.length; i += 1) {
          const h = engagedHusks[i];
          if (h.isMiniBoss) continue;
          const hx = h.position.x;
          const hz = h.position.z;
          for (let j = 0; j < idle.length; j += 1) {
            const n = idle[j];
            if (n._alertT !== null) continue;   // already waking
            const ndx = n.position.x - hx;
            const ndz = n.position.z - hz;
            if (ndx * ndx + ndz * ndz < gr2) n.alert();
          }
        }
      }
      // Bosses get aggressive when the player estus-heals nearby — healing
      // in a guardian's face is punished, never free. Guardians measure the
      // range from their ARENA CENTRE (the vigil is the ring, not the boss),
      // so a heal out on the road can't start the fight — only one inside
      // the ring can.
      if (CONFIG.ai.bossHealAggro && this.player.state === PlayerState.HEALING) {
        for (const b of [this.boss, this.boss1, this.boss2, this.boss4, this.boss5]) {
          if (!b || b.dead || !b.position || b.state === 'intro') continue;
          const isGuardian = b !== this.boss;
          const cx = isGuardian ? b.spawn.x : b.position.x;
          const cz = isGuardian ? b.spawn.z : b.position.z;
          const range = isGuardian ? CONFIG.arena.sealRadius : CONFIG.arena.sealRadius + 2;
          const bd = Math.hypot(cx - this.player.position.x, cz - this.player.position.z);
          if (bd < range && typeof b.wake === 'function') b.wake();
        }
      }
      // Shadow casters: GLB actors are swept in when they finish loading
      // (onGlbActorLoaded); this slow sweep only prunes casters that walked
      // out of cascade range and re-admits the ones that came back.
      if (this._csm) {
        this._shadowSweepT += dt;
        if (this._shadowSweepT >= 0.75) {
          this._shadowSweepT = 0;
          this._pruneShadowCasters();
          this._ensureShadowCasters();
        }
      }
      // Husk ↔ husk body separation. The squared-distance test skips the
      // call for every pair that is not touching — the same result as
      // separateCircles' own early-out, without the function call.
      const sepMin = CONFIG.husk.radius * 2;
      const sepMin2 = sepMin * sepMin;
      for (let i = 0; i < this.husks.length; i += 1) {
        const a = this.husks[i].position;
        for (let j = i + 1; j < this.husks.length; j += 1) {
          const b = this.husks[j].position;
          const sdx = b.x - a.x;
          const sdz = b.z - a.z;
          if (sdx * sdx + sdz * sdz >= sepMin2) continue;
          separateCircles(a, CONFIG.husk.radius, b, CONFIG.husk.radius);
        }
      }
      // Bonfire: ambient animation + proximity rest
      if (this.bonfire) {
        this.bonfire.update(dt);
        const near = this.bonfire.isNear(this.player.position);
        if (near) {
          if (this.bonfire.tryRest(this.player)) {
            this.audio.bonfire();
            this._respawnEnemies(); // souls rule: the rest revives the rank and file
            this.hooks.onEvent?.('bonfireMenu', this._bonfireInfo());
          }
        } else {
          this.bonfire.playerLeft();
        }
      }

      // Update Commit Quest progression
      this.quest?.update(dt, this.player, this.vfx, this.audio);

      // Guardian arena seals (trap until guardian falls) + checkpoint fires
      this._updateArenaSeals(dt);
      this._updateCheckpoints(dt);

      // Pilgrim message runes: proximity hint + interact key
      if (this.tutorial) {
        this.tutorial.update(dt, this.player);
        // Always consume the press (flushes stray taps); only a living
        // Tarnished opens the reading panel.
        const wantsRead = this.input?.consumeInteract();
        if (wantsRead && !this.player.dead) {
          this.tutorial.interact();
        }
      }

      // BOSS 1: MALIKOR (Western Crypts)
      if (this.boss1 && !this._gateBoss(this.boss1)) {
        this.boss1.update(dt, this.player, CONFIG.player.radius);
      }

      // BOSS 2: VALKYR (Eastern Megaliths)
      if (this.boss2 && !this._gateBoss(this.boss2)) {
        this.boss2.update(dt, this.player, CONFIG.player.radius);
      }

      // BOSS 4/5: outer-belt champions (west / east)
      if (this.boss4 && !this._gateBoss(this.boss4)) {
        this.boss4.update(dt, this.player, CONFIG.player.radius);
      }
      if (this.boss5 && !this._gateBoss(this.boss5)) {
        this.boss5.update(dt, this.player, CONFIG.player.radius);
      }

      // BOSS 3: THE HOLLOW SOVEREIGN (Northern Sanctum)
      if (this.boss && !this._gateBoss(this.boss)) {
        this.boss.update(dt, this.player, CONFIG.player.radius);
        if (this.boss.dead) {
          for (const husk of this.husks) husk.calm();
        }
        if (!this._bossStarted && !this.boss.dead) {
          const bdx = this.player.position.x - this.boss.position.x;
          const bdz = this.player.position.z - this.boss.position.z;
          if (Math.hypot(bdx, bdz) < CONFIG.boss.triggerRadius) {
            this._bossStarted = true;
            this.boss.started = true; // unlocks the Sovereign's engage/chase
            this.boss.startIntro();
            this.quest?.lockSanctumBehindPlayer();
            this.hooks.onEvent?.('bossIntro', { name: this.boss?.name || 'THE HOLLOW SOVEREIGN' });
          }
        }
      }

      // Visual effects (slash arcs, dust puffs, shockwaves, reticle)
      this.vfx?.update(dt);

      /* ==== AUDIO WIRING ==== */
      // Per-frame listener pose, auto-footsteps, reverb-zone switching,
      // low-HP tension and music heat (powers AudioManager.update).
      // Camera forward comes from a scratch vector — getForwardRay()
      // allocated a Ray every frame.
      if (this.camera) this.camera.getDirectionToRef(this._rimLocalAxis, this._camForward);
      this.audio.update(dt, {
        camPos: this.camera.position,
        camFwd: this._camForward,
        playerPos: this.player.position,
        hp: this.player.health,
        maxHp: this.player.maxHealth,
        engaged: engagedHusks.length,
        mounted: this.player.mounted,
        bossPhase: this._audioBossPhase(),
      });

      // Camera: cinematic dolly during the boss intro,
      // third-person follow / lock-on framing otherwise
      if (this.boss && this.boss.state === 'intro') {
        const t = this.boss.stateT;
        const a = 0.8 + t * 0.22;
        const r = 9.5 - t * 1.1;
        this.camera.position.set(
          this.boss.position.x + Math.sin(a) * r,
          2.6 + t * 0.25,
          this.boss.position.z + Math.cos(a) * r
        );
        this.camera.setTarget(this._introTarget.set(this.boss.position.x, 2.2, this.boss.position.z));
      } else {
        this.cameraRig.update(dt, this.player.position, this.settings, this.lockTarget,
          this.player.mounted ? CONFIG.horse.camLift : 0,
          this.player.mounted ? CONFIG.horse.camDist : 0);
      }
      return;
    }

    // Title backdrop: slow orbit around the rune circle
    this._orbitT += dt * 0.07;
    const r = 18;
    this.camera.position.set(
      Math.cos(this._orbitT) * r,
      7.0 + Math.sin(this._orbitT * 0.6) * 1.5,
      Math.sin(this._orbitT) * r
    );
    this.camera.setTarget(this._titleTarget);
  }

  /** ==== AUDIO WIRING ====
   *  Phase input for AudioManager.update()'s change-detected phase-2 layer.
   *  The hand-off spec wrote `this.guardian?.phase ?? 1`, but Engine never
   *  had a `guardian` field — a constant 1 would fight the one-shot
   *  bossPhase(2) hooks and drag the score back to phase 1 every frame.
   *  Derive it instead from whichever guardian is engaged (same predicate
   *  as getBossState) and it self-clears when the fight ends. */
  _audioBossPhase() {
    const list = [this.boss3, this.boss1, this.boss2, this.boss4, this.boss5];
    for (let i = 0; i < list.length; i += 1) {
      const b = list[i];
      if (b && !b.dead && b.state !== 'idle' && b.state !== 'dead') return b.phase ?? 1;
    }
    return 1;
  }

  render() {
    if (this.engine && this.scene && this.camera) {
      this._updateRimLight();   // camera-relative rim (zero-alloc) before draw
      this._watchLightSet();    // thaw static mats when a light toggled
      this.scene.render();
    }
  }

  /** Distance gate for a dormant champion (graphics performance pass).
   *  A boss that has not started fighting and stands past
   *  entityCullDistance is inside the fog: hide it, stop its clips and
   *  skip update(). The moment it wakes (started / non-idle / the player
   *  is near) it simulates exactly as before, and the intro trigger below
   *  is tested against the un-gated distance. Returns true when gated. */
  _gateBoss(b) {
    if (b.dead || b.started) { this._setEntityCulled(b, false); return false; }
    const st = b.state;
    if (st !== 'idle' && st !== EnemyState.IDLE && st !== BossState.IDLE && st !== BossState.INTRO) {
      this._setEntityCulled(b, false);
      return false;
    }
    const dx = b.position.x - this.player.position.x;
    const dz = b.position.z - this.player.position.z;
    const cull = CONFIG.render.entityCullDistance;
    if (dx * dx + dz * dz > cull * cull) {
      this._setEntityCulled(b, true);
      return true;
    }
    this._setEntityCulled(b, false);
    return false;
  }

  /** Hide/show an entity's body and stop/resume its clips. Idempotent —
   *  only the transitions do any work. */
  _setEntityCulled(e, culled) {
    // Treat "never gated" as not-culled: the first un-gated frame must not
    // re-enable a corpse that finished its death fade.
    const was = e._culled === true;
    if (was === culled) return;
    e._culled = culled;
    if (culled) {
      e.model?.setEnabled(false);
      if (e.glb) for (const g of e.glb.animationGroups) g.pause();
      if (e.shadow) e.shadow.isVisible = false;
    } else {
      e.model?.setEnabled(true);
      if (e.glb) for (const g of e.glb.animationGroups) {
        if (g === e.glb._current) g.play(e.glb._once ? false : true);
      }
      if (e.shadow) e.shadow.isVisible = e.blobShadowEnabled !== false;
    }
  }

  /* ---- Settings ----
     Volume / sensitivity / invertY must never touch the render stack: the
     audit found every slider tick tearing down and rebuilding the whole
     post pipeline. Only a real quality (or auto-graphics) change rebuilds.

     @param {object} patch
     @param {object} [opts]
       hydrate — the persisted settings being applied at start-up. A
       persisted tier is the player's saved state, not a fresh choice, so
       it must NOT switch the governor off. */
  updateSettings(patch = {}, opts = {}) {
    const prevQuality = this.settings.quality;
    const prevAuto = this.settings.autoGraphics;
    Object.assign(this.settings, patch);
    this.audio.applySettings(this.settings);   // ==== AUDIO WIRING ==== buses + reverb

    const qualityChanged = this.settings.quality !== prevQuality;
    const autoChanged = this.settings.autoGraphics !== prevAuto;

    if (autoChanged) {
      if (this.settings.autoGraphics === false) this._adaptive.disable();
      else {
        this._adaptive.enabled = true;
        this._adaptive.tier = this.settings.quality;
        this._adaptive.renderScale = this._adaptive.cfg.maxRenderScale;
        this._adaptive.reset(true);
      }
    }

    if (qualityChanged) {
      if (opts.hydrate) {
        // Saved tier at start-up: adopt it, keep auto graphics as saved.
        this._adaptive.tier = this.settings.quality;
        this._applyQuality();
        return;
      }
      // Picking a tier BY HAND switches the governor off: it must never
      // override an explicit choice. (The echo of the governor's own
      // step-down arrives with quality === _autoTier and is not a choice.)
      if (this._autoTier !== null && this.settings.quality === this._autoTier
        && this.settings.autoGraphics !== false) {
        this._autoTier = null;
      } else {
        this._autoTier = null;
        if (this._adaptive.enabled) {
          this._adaptive.disable();
          this.settings.autoGraphics = false;
          this._emitGraphicsSettings('manual');
        }
      }
      this._adaptive.tier = this.settings.quality;
      this._applyQuality();
      return;
    }

    // Auto-graphics toggled on its own: the tier is unchanged, so only the
    // resolution cap / render scale moves — no rebuild.
    if (autoChanged) this._applyResolution();
  }

  onResize() {
    this._resize();
  }

  /** Vitals snapshot for the React HUD (polled at ~10 Hz). */
  getHudState() {
    if (!this.player) return null;
    const p = this.player;
    return {
      health: p.health,
      maxHealth: p.maxHealth,
      stamina: p.stamina,
      maxStamina: p.maxStamina,
      estus: p.estusCharges,
      maxEstus: CONFIG.player.heal.maxCharges,
      state: p.state,
      runes: Progress.runes,
      level: Progress.level,
      levelCost: this._levelCost(),
    };
  }

  /** Quest state snapshot for the React HUD */
  getQuestState() {
    if (!this.quest) return null;
    return {
      commits: this.quest.commits.map((c) => ({
        id: c.id,
        name: c.name,
        perk: c.perk,
        collected: c.collected,
        color: c.color,
      })),
      collectedCount: this.quest.collectedCount,
      unsealed: this.quest.unsealed,
    };
  }

  /** Boss bar snapshot for the React HUD (shows whichever of the 3 bosses is engaged) */
  getBossState() {
    const candidates = [this.boss3, this.boss1, this.boss2, this.boss4, this.boss5];
    // Engaged = every living boss state except the vigil (idle) — recover,
    // cooldown, hit, phase_transition, teleport, backstep… used to blink
    // the bar off in the middle of a fight.
    const engaged = candidates.find(
      (b) => b && !b.dead && b.state !== 'idle' && b.state !== 'dead'
    );
    if (!engaged) return null;
    return {
      name: engaged.name,
      health: engaged.health,
      maxHealth: engaged.maxHealth,
      phase: engaged.phase,
      // Where phase 2 actually triggers for THIS boss — the Sovereign and
      // Herald turn at 50%, the Colossus at 45%. The HUD draws its phase
      // tick from this instead of assuming 50%.
      phase2At: engaged.cfg?.phase2HealthFactor ?? 0.5,
      active: true,
    };
  }

  /** Whether the player is currently invulnerable (dodge i-frames / grace).
   *  INTEGRATION item 5: reads the LIVE dodge def — the backstep shares
   *  PlayerState.DODGING but only grants 0.18 s (moves.js DODGE.backstep),
   *  so the old CONFIG.player.dodge.iframes (0.26 s roll window) over-
   *  reported backstep i-frames by ~0.08 s to anything asking here. */
  isPlayerInvulnerable() {
    if (!this.player) return false;
    const p = this.player;
    const iframes = p._dodgeDef?.iframes ?? CONFIG.player.dodge.iframes;
    return (
      p.state === PlayerState.DODGING && p.stateT < iframes
    ) || p.hitInvulnT > 0;
  }

  dispose() {
    this._disposed = true;
    cancelAnimationFrame(this._raf);
    if (this._unsubActorLoaded) {
      this._unsubActorLoaded();
      this._unsubActorLoaded = null;
    }
    // Graphics stack owns RTTs bound to this scene — tear down before it
    // (post pipeline, glow, cascades, SSAO prepass, godray occlusion RTT).
    this._teardownGraphics();
    this._graphicsProfile = null;
    if (this.input) this.input.dispose();
    if (this.audio) this.audio.dispose();
    if (this.vfx) this.vfx.dispose();
    if (this.quest) this.quest.dispose();
    if (this.tutorial) this.tutorial.dispose();
    if (this.atmosphere) { this.atmosphere.dispose(); this.atmosphere = null; }
    for (const husk of this.husks) husk.dispose();
    this.husks = [];
    if (this.boss1) this.boss1.dispose();
    if (this.boss2) this.boss2.dispose();
    if (this.boss4) this.boss4.dispose();
    if (this.boss5) this.boss5.dispose();
    if (this.boss3) this.boss3.dispose();
    this.boss1 = null;
    this.boss2 = null;
    this.boss3 = null;
    this.boss4 = null;
    this.boss5 = null;
    this.boss = null;
    if (this.scene) {
      // Frees every mesh/geometry/material held by the scene
      this.scene.dispose();
    }
    if (this.engine) this.engine.dispose();
  }
}
