/* ============================================================
   THE LAST COMMIT — controller layer.
   Owns the screen state machine (loading → title → playing
   ⇄ paused/settings/controls) and bridges React menus to
   the AshenEngine (Babylon.js). The engine is fully disposed
   when the component unmounts.
   ============================================================ */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AshenEngine } from './game/engine/Engine.js';
import {
  GameTitleScreen,
  GamePauseMenu,
  GameBonfireMenu,
  GameSettings,
  GameControls,
  GameLoading,
  GameError,
  GameVignette,
  GameDeathScreen,
  GameVictoryScreen,
  GameIntroCinema,
  GameTutorialPanel,
} from './game/ui/GameMenus.jsx';
import { GameHUD, GameBossBar, GameBossCard } from './game/ui/GameHUD.jsx';
import {
  MobileControls,
  RotateDevice,
  isTouchDevice,
  usePortrait,
} from './game/ui/MobileControls.jsx';

/* ---- Game-only display fonts (Cinzel + Crimson Pro).
   Kept out of the initial index.html load so the portfolio
   never pays for them; injected exactly once when this
   route mounts. ---- */
const GAME_FONT_HREF =
  'https://fonts.googleapis.com/css2?family=Cinzel:wght@400;600;700&family=Crimson+Pro:ital,wght@0,400;0,500;0,600;1,400&display=swap';

function ensureGameFonts() {
  if (document.querySelector(`link[href="${GAME_FONT_HREF}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = GAME_FONT_HREF;
  document.head.appendChild(link);
}

/* ---- Souls-style prologue (exact lore lines) ---- */
const INTRO_LINES = [
  'This was a great world, once.',
  'Then the sky split — and the Entities came. Without number. Without end.',
  'The dead clawed free of their graves. The living wore the infection like a second skin.',
  "Even the kingdom's lords fell to the corruption — their Great Runes wrenched loose and scattered across the fallen land.",
  'You are the Tarnished — last of the unbound.',
  'Defeat the fallen. Claim their Great Runes. And you shall become the Lord.',
];

const SETTINGS_KEY = 'ashen-realm-settings';

const DEFAULT_SETTINGS = {
  masterVolume: 0.7,
  musicVolume: 0.8,
  sfxVolume: 1,
  ambienceVolume: 0.7,
  uiVolume: 1,
  reverb: 0.5,
  sensitivity: 1.0,
  invertY: false,
  quality: 'high',
  // Auto graphics: the engine lowers render scale, then the quality tier,
  // when the frame rate stays under target. Picking a tier by hand turns
  // it off (the engine reports that back through the 'graphicsSettings'
  // event).
  autoGraphics: true,
};

// Graphics tiers exposed in Settings, cheapest first.
const QUALITY_TIERS = ['low', 'medium', 'high', 'ultra'];

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const m = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
      return {
        ...m,
        masterVolume: clampNum(m.masterVolume, 0, 1, DEFAULT_SETTINGS.masterVolume),
        musicVolume: clampNum(m.musicVolume, 0, 1, DEFAULT_SETTINGS.musicVolume),
        sfxVolume: clampNum(m.sfxVolume, 0, 1, DEFAULT_SETTINGS.sfxVolume),
        ambienceVolume: clampNum(m.ambienceVolume, 0, 1, DEFAULT_SETTINGS.ambienceVolume),
        uiVolume: clampNum(m.uiVolume, 0, 1, DEFAULT_SETTINGS.uiVolume),
        reverb: clampNum(m.reverb, 0, 2, DEFAULT_SETTINGS.reverb),
        sensitivity: clampNum(m.sensitivity, 0.3, 2.5, DEFAULT_SETTINGS.sensitivity),
        invertY: Boolean(m.invertY),
        quality: QUALITY_TIERS.includes(m.quality) ? m.quality : DEFAULT_SETTINGS.quality,
        autoGraphics: m.autoGraphics === undefined ? DEFAULT_SETTINGS.autoGraphics : Boolean(m.autoGraphics),
      };
    }
  } catch (e) { /* corrupted prefs — fall through */ }
  return DEFAULT_SETTINGS;
}

function isWebGLAvailable() {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch (e) {
    return false;
  }
}

/* `onLeave` lets a host app decide where "leave the realm" goes.
   Standalone, it falls back to history.back() when possible. */
const AshenRealm = ({ onLeave }) => {
  const canvasRef = useRef(null);
  const engineRef = useRef(null);
  const screenRef = useRef('loading');
  const wasLockedRef = useRef(false);

  const [screen, setScreen] = useState('loading');
  const [progress, setProgress] = useState(0);
  const [settings, setSettings] = useState(loadSettings);
  const [errorMsg, setErrorMsg] = useState('');
  const [hud, setHud] = useState(null);
  const [invulnerable, setInvulnerable] = useState(false);
  const [toast, setToast] = useState('');
  const [boss, setBoss] = useState(null);
  const [quest, setQuest] = useState(null);
  const [tutorialHint, setTutorialHint] = useState(null);   // interact key label
  const [tutorialMsg, setTutorialMsg] = useState(null);     // open reading panel
  const tutorialMsgRef = useRef(null);
  const toastTimerRef = useRef(null);
  // Boss intro name card — the engine's `bossIntro` event carries no
  // data, so the controller reads the name off getBossState() and
  // holds the card for a few seconds (rendered only while playing).
  const [bossCard, setBossCard] = useState(null);
  const bossCardTimerRef = useRef(null);
  // Last polled HUD/quest snapshots, kept fresh by the 100ms poll so
  // the end screens can show run stats the moment death/victory lands.
  const hudSnapRef = useRef(null);
  const questSnapRef = useRef(null);
  const [deathStats, setDeathStats] = useState(null);
  const [victoryStats, setVictoryStats] = useState(null);
  // which screen to return to after settings/controls
  const [menuReturn, setMenuReturn] = useState('title');
  // bonfire level-up menu snapshot (level / runes / next cost)
  const [bonfireInfo, setBonfireInfo] = useState(null);
  // Touch UI is on for coarse-pointer devices and switches itself on the
  // first real touch, so hybrid laptops stay on desktop until touched.
  const [touchMode, setTouchMode] = useState(isTouchDevice);
  // Landscape is mandatory on touch devices; portrait shows a blocker.
  const portrait = usePortrait();
  const blocked = touchMode && portrait;
  // Synced during render so the engine-init callback (which closes over the
  // first render) can read the live value; the effect below owns the pause.
  const blockedRef = useRef(false);
  blockedRef.current = blocked;
  // Mirrors touchMode for the engine-event handler, whose effect must NOT
  // re-run on a mode change (that would tear down and rebuild the engine).
  const touchModeRef = useRef(isTouchDevice);
  touchModeRef.current = touchMode;

  const setScreenBoth = useCallback((next) => {
    screenRef.current = next;
    setScreen(next);
  }, []);

  /* ---- Lazy-load the game-only fonts on mount ---- */
  useEffect(() => {
    ensureGameFonts();
  }, []);

  /* ---- First touch upgrades a hybrid device to the touch layout ---- */
  useEffect(() => {
    if (touchMode) return undefined;
    const onTouch = () => setTouchMode(true);
    window.addEventListener('touchstart', onTouch, { passive: true, once: true });
    return () => window.removeEventListener('touchstart', onTouch);
  }, [touchMode]);

  /* ---- Portrait freeze: the simulation must not run behind the blocker.
     Only resume if THIS effect paused it and the player is still in the
     world — a pause menu or bonfire menu owns the pause state otherwise. */
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return; // not built yet — init() applies the freeze instead
    if (blocked) {
      engine.pause();
    } else if (screenRef.current === 'playing') {
      engine.resume();
    }
  }, [blocked]);

  /* ---- Document title (standalone: no router to own it) ---- */
  useEffect(() => {
    const prev = document.title;
    document.title = 'THE LAST COMMIT';
    return () => { document.title = prev; };
  }, []);

  /* ---- Engine lifecycle ---- */
  useEffect(() => {
    if (!isWebGLAvailable()) {
      setErrorMsg('WebGL is not available in this browser. The Ashen Realm requires a WebGL-capable browser.');
      setScreenBoth('error');
      return undefined;
    }

    /* Run snapshot for the end screens — reads the refs the HUD poll
       keeps fresh (never engine state directly), so it is valid even
       though the poll stops the instant we leave 'playing'. */
    const runSnapshot = () => ({
      level: hudSnapRef.current?.level ?? 1,
      runes: hudSnapRef.current?.runes ?? 0,
      commits: questSnapRef.current?.collectedCount ?? 0,
      total: questSnapRef.current?.commits?.length ?? 0,
    });

    const handleGameEvent = (name, data) => {
      // Audio bridge first: AudioManager maps engine events to stingers and
      // adaptive-music cues, deduped against the Engine's direct calls.
      engineRef.current?.audio?.handleEvent(name);
      if (name === 'playerDeath') {
        engineRef.current?.input?.releasePointerLock();
        tutorialMsgRef.current = null;
        setTutorialMsg(null);
        setDeathStats(runSnapshot()); // death screen run stats
        setScreenBoth('dead');
      } else if (name === 'bonfireRest') {
        setToast('The flame is kindled — health and estus restored');
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToast(''), 3200);
      } else if (name === 'arenaSealed') {
        setToast('✠ THE ARENA SEALS — DEFEAT THE GUARDIAN TO ESCAPE');
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToast(''), 4500);
      } else if (name === 'checkpointNear') {
        setToast(touchModeRef.current
          ? 'Bonfire — tap KINDLE to set a checkpoint (respawn here)'
          : 'Bonfire — press Y to kindle a checkpoint (respawn here)');
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToast(''), 3600);
      } else if (name === 'checkpointSet') {
        setToast('✠ CHECKPOINT KINDLED — YOU WILL RISE HERE');
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToast(''), 3600);
      } else if (name === 'levelUp') {
        const { level } = data || {};
        setToast(`✠ LEVEL UP — You are now Level ${level} (HP, stamina & attack increased)`);
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToast(''), 4200);
      } else if (name === 'commitCollected') {
        const { commit, count, total } = data || {};
        // Three pickup families share this event: Great Runes (orb_* ids are
        // plain names), Estus Flask Shards (shard_*) and Exploration Relics
        // (relic_*) — the banner has to name the right one.
        const id = commit?.id || '';
        const tag = id.startsWith('shard_')
          ? 'FLASK SHARD'
          : id.startsWith('relic_') ? 'RELIC' : 'GREAT RUNES';
        setToast(`✠ [${tag} ${count}/${total}] ${commit?.name || 'Great Rune'} — ${commit?.perk || ''}`);
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToast(''), 4500);
      } else if (name === 'gateUnsealed') {
        setToast('✠ ALL GREAT RUNES ARE YOURS — THE SANCTUM FOG GATE IS UNSEALED!');
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToast(''), 5500);
      } else if (name === 'tutorialNear') {
        setTutorialHint(data?.key ?? null);
      } else if (name === 'tutorialRead') {
        // The interact key toggles the reading panel
        const next = tutorialMsgRef.current ? null : (data?.text ?? null);
        tutorialMsgRef.current = next;
        setTutorialMsg(next);
      } else if (name === 'bossSlain') {
        const { name: bName, perk } = data || {};
        setToast(`✠ ${bName} SLAIN — ${perk}`);
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToast(''), 5000);
      } else if (name === 'bossIntro') {
        // Boss 3 crossing its trigger radius — cinematic name card.
        const b = data?.name ? data : engineRef.current?.getBossState?.();
        setBossCard({ id: Date.now(), name: b?.name || 'THE HOLLOW SOVEREIGN' });
        if (bossCardTimerRef.current) clearTimeout(bossCardTimerRef.current);
        bossCardTimerRef.current = setTimeout(() => setBossCard(null), 4300);
      } else if (name === 'bonfireMenu') {
        // Sit at the bonfire: open the level-up menu. Set the screen BEFORE
        // releasing pointer lock so the auto-pause handler (which only acts
        // during 'playing') doesn't steal it to 'paused'.
        setBonfireInfo(data);
        setScreenBoth('bonfire');
        engineRef.current?.pause();
        engineRef.current?.input?.releasePointerLock();
      } else if (name === 'graphicsSettings') {
        // The engine changed graphics settings itself: the governor stepped
        // the tier down, or a manual pick switched auto graphics off.
        // Mirror what it actually runs with and say so.
        setSettings((prev) => ({ ...prev, quality: data.quality, autoGraphics: data.autoGraphics }));
        if (data.reason === 'auto') {
          const label = data.quality.charAt(0).toUpperCase() + data.quality.slice(1);
          setToast(`Graphics lowered to ${label} — change in Settings`);
          if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
          toastTimerRef.current = setTimeout(() => setToast(''), 6000);
        }
      } else if (name === 'victory') {
        engineRef.current?.input?.releasePointerLock();
        setVictoryStats(runSnapshot()); // victory screen run stats
        setScreenBoth('victory');
      }
    };

    let cancelled = false; // StrictMode/HMR re-mounts: never touch state late
    const engine = new AshenEngine(canvasRef.current, { onEvent: handleGameEvent });
    engineRef.current = engine;
    if (import.meta.env.DEV) window.__ashen = engine; // dev-only test handle

    engine
      .init((p) => setProgress(p))
      .then(() => {
        if (cancelled) return;
        // Saved settings at start-up: hydrate, so a persisted tier does not
        // count as a fresh manual pick (which would switch auto off).
        engine.updateSettings(loadSettings(), { hydrate: true });
        engine.start();
        // Held upright from the first frame: freeze behind the blocker.
        if (blockedRef.current) engine.pause();
        setScreenBoth('title');
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('[AshenRealm] engine init failed:', err);
        setErrorMsg(err?.message || 'The realm could not be initialized.');
        setScreenBoth('error');
      });

    return () => {
      cancelled = true;
      if (bossCardTimerRef.current) clearTimeout(bossCardTimerRef.current);
      engine.dispose();
      engineRef.current = null;
      if (import.meta.env.DEV) delete window.__ashen;
    };
  }, [setScreenBoth]);

  /* ---- Settings persistence + engine sync ---- */
  useEffect(() => {
    engineRef.current?.updateSettings(settings);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (e) { /* private mode */ }
  }, [settings]);

  /* ---- Resize ---- */
  useEffect(() => {
    const onResize = () => engineRef.current?.onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  /* ---- HUD vitals polling while playing ---- */
  useEffect(() => {
    if (screen !== 'playing') {
      setHud(null);
      setInvulnerable(false);
      // Tutorial hint state is kept: .ash-tutorial-hint only renders
      // while playing, and the engine reconciles it on the next frame.
      return undefined;
    }
    const poll = () => {
      const engine = engineRef.current;
      if (!engine) return;
      const h = engine.getHudState();
      const b = engine.getBossState();
      const q = engine.getQuestState();
      // Keep refs fresh for the death/victory stat snapshots.
      hudSnapRef.current = h;
      questSnapRef.current = q;
      setHud(h);
      setInvulnerable(engine.isPlayerInvulnerable());
      setBoss(b);
      setQuest(q);
    };
    poll();
    const id = setInterval(poll, 100);
    return () => clearInterval(id);
  }, [screen]);

  /* ---- Pointer-lock lost while playing → auto-pause ---- */
  useEffect(() => {
    const onChange = () => {
      const locked = document.pointerLockElement === canvasRef.current;
      if (wasLockedRef.current && !locked && screenRef.current === 'playing') {
        engineRef.current?.pause();
        setScreenBoth('paused');
      }
      wasLockedRef.current = locked;
    };
    document.addEventListener('pointerlockchange', onChange);
    return () => document.removeEventListener('pointerlockchange', onChange);
  }, [setScreenBoth]);

  /* ---- Leave: stop everything, hand control back to the host ---- */
  const leave = useCallback(() => {
    const engine = engineRef.current;
    if (engine) {
      engine.exitToTitle();
      engine.pause();
    }
    if (onLeave) return onLeave();
    // Standalone: first back out of gameplay to the title screen,
    // then leave the page if there is anywhere to go.
    if (screenRef.current !== 'title') {
      setScreenBoth('title');
      return undefined;
    }
    if (window.history.length > 1) window.history.back();
    return undefined;
  }, [onLeave, setScreenBoth]);

  /* ---- Leave from a failed boot: there is no title to return to ---- */
  const leaveError = useCallback(() => {
    if (onLeave) return onLeave();
    if (window.history.length > 1) window.history.back();
    return undefined;
  }, [onLeave]);

  /* ---- Title actions ---- */
  // BEGIN THE PILGRIMAGE plays the prologue first, then startGame runs.
  const beginIntro = useCallback(() => {
    document.activeElement?.blur?.();
    engineRef.current?.audio?.ensure();
    setScreenBoth('intro');
  }, [setScreenBoth]);

  const startGame = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    // Drop focus from the clicked button so Space/Enter
    // can't re-trigger it during gameplay.
    document.activeElement?.blur?.();
    engine.audio.ensure();
    engine.audio.startAmbience();
    if (!engine.enterGame()) return; // world still streaming in
    setScreenBoth('playing');
    // Pointer lock requires a user gesture — this click qualifies. Touch
    // devices have no pointer to capture; the on-screen pad drives input.
    if (!touchMode) engine.input?.requestPointerLock();
  }, [setScreenBoth, touchMode]);

  /* ---- Pause actions ---- */
  const pauseGame = useCallback(() => {
    engineRef.current?.pause();
    engineRef.current?.input?.releasePointerLock();
    tutorialMsgRef.current = null;
    setTutorialMsg(null);
    setScreenBoth('paused');
  }, [setScreenBoth]);

  const resumeGame = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    document.activeElement?.blur?.();
    engine.resume();
    setScreenBoth('playing');
    if (!touchMode) engine.input?.requestPointerLock();
  }, [setScreenBoth, touchMode]);

  /* ---- Bonfire: level-up menu ---- */
  const leaveBonfire = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    document.activeElement?.blur?.();
    engine.resume();
    setScreenBoth('playing');
    if (!touchMode) engine.input?.requestPointerLock();
  }, [setScreenBoth, touchMode]);

  const doLevelUp = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setBonfireInfo(engine.tryLevelUp());
  }, []);

  /* ---- Death: return to the bonfire (checkpoint reset) ---- */
  const respawn = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    document.activeElement?.blur?.();
    setBossCard(null); // a stale intro card must not reappear on respawn
    if (!engine.enterGame()) return; // resets player, camera, and vitals
    setScreenBoth('playing');
    if (!touchMode) engine.input?.requestPointerLock();
  }, [setScreenBoth, touchMode]);

  /* ---- Victory: begin the pilgrimage again ---- */
  const restartGame = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    document.activeElement?.blur?.();
    if (!engine.enterGame({ fresh: true })) return; // New Game: wipe the save
    setScreenBoth('playing');
    if (!touchMode) engine.input?.requestPointerLock();
  }, [setScreenBoth, touchMode]);

  /* ---- Sub-menu navigation ---- */
  const openSettings = useCallback((from) => {
    setMenuReturn(from);
    engineRef.current?.pause();
    setScreenBoth('settings');
  }, [setScreenBoth]);

  const openControls = useCallback((from) => {
    setMenuReturn(from);
    engineRef.current?.pause();
    setScreenBoth('controls');
  }, [setScreenBoth]);

  const closeSubMenu = useCallback(() => {
    // Return to wherever we came from; if we came from gameplay, resume it.
    if (menuReturn === 'playing') {
      resumeGame();
    } else {
      engineRef.current?.pause();
      setScreenBoth(menuReturn);
    }
  }, [menuReturn, resumeGame, setScreenBoth]);

  /* ---- Keyboard: Esc toggles pause during play ---- */
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (screenRef.current === 'playing' && tutorialMsgRef.current) {
          // Close the reading panel first (pause behaviour continues below).
          tutorialMsgRef.current = null;
          setTutorialMsg(null);
        }
        if (screenRef.current === 'playing') {
          // Browser also releases pointer lock; the pointerlockchange
          // handler covers the auto-pause. This covers the edge where
          // the lock was never acquired.
          if (!engineRef.current?.input?.locked) pauseGame();
        } else if (screenRef.current === 'controls' || screenRef.current === 'settings') {
          closeSubMenu();
        } else if (screenRef.current === 'bonfire') {
          leaveBonfire();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pauseGame, closeSubMenu, leaveBonfire]);

  /* ---- Render ---- */
  return (
    <div className={`ash-realm ${touchMode ? 'ash-realm-touch' : ''} ${blocked ? 'ash-realm-blocked' : ''}`}>
      <canvas
        ref={canvasRef}
        className="ash-canvas"
        aria-label="The Ashen Realm — 3D game world"
        onClick={() => {
          // Capture the mouse when playing but unlocked
          if (screenRef.current === 'playing' && !touchMode) {
            engineRef.current?.input?.requestPointerLock();
          }
        }}
      />

      <GameVignette />

      {screen === 'playing' && <GameHUD hud={hud} invulnerable={invulnerable} quest={quest} />}
      {screen === 'playing' && <GameBossBar boss={boss} />}
      {screen === 'playing' && <GameBossCard card={bossCard} />}
      {screen === 'playing' && touchMode && !blocked && engineRef.current?.input && (
        <MobileControls input={engineRef.current.input} onPause={pauseGame} />
      )}

      {toast && screen === 'playing' && (
        <div className="ash-toast" role="status">
          <span className="ash-toast-rune" aria-hidden="true">✦</span>
          {toast}
        </div>
      )}

      {screen === 'loading' && <GameLoading progress={progress} />}
      {screen === 'error' && <GameError message={errorMsg} onLeave={leaveError} />}
      {screen === 'title' && (
        <GameTitleScreen
          onStart={beginIntro}
          onSettings={() => openSettings('title')}
          onControls={() => openControls('title')}
          onLeave={leave}
        />
      )}
      {screen === 'intro' && (
        <GameIntroCinema lines={INTRO_LINES} onDone={startGame} />
      )}
      {screen === 'playing' && !touchMode && (
        <div className="ash-playing-hint" aria-hidden="true">
          <p>CLICK TO CAPTURE THE MOUSE</p>
        </div>
      )}
      {screen === 'playing' && tutorialHint && !tutorialMsg && (
        <div className="ash-tutorial-hint" role="status">
          {touchMode ? 'Tap' : 'Press'}{' '}
          <kbd className="ash-tutorial-key">[{touchMode ? 'USE' : tutorialHint}]</kbd> to read
        </div>
      )}
      {screen === 'playing' && tutorialMsg && (
        <GameTutorialPanel text={tutorialMsg} onClose={() => {
          tutorialMsgRef.current = null;
          setTutorialMsg(null);
        }}
        />
      )}
      {screen === 'paused' && (
        <GamePauseMenu
          onResume={resumeGame}
          onSettings={() => openSettings('paused')}
          onControls={() => openControls('paused')}
          onLeave={leave}
        />
      )}
      {screen === 'bonfire' && (
        <GameBonfireMenu
          info={bonfireInfo}
          onLevelUp={doLevelUp}
          onLeave={leaveBonfire}
        />
      )}
      {screen === 'settings' && (
        <GameSettings settings={settings} onChange={setSettings} onBack={closeSubMenu} />
      )}
      {screen === 'controls' && <GameControls onBack={closeSubMenu} />}
      {screen === 'dead' && <GameDeathScreen onRespawn={respawn} stats={deathStats} />}
      {screen === 'victory' && (
        <GameVictoryScreen onRestart={restartGame} onLeave={leave} stats={victoryStats} />
      )}

      {/* Subtle connection back out of the game */}
      <button
        type="button"
        className="ash-leave-portal"
        onClick={leave}
        aria-label="Leave the game"
        title="Leave the game"
      >
        ← Exit
      </button>

      {/* Last child + highest z-index: covers canvas, HUD and touch pad */}
      {blocked && <RotateDevice />}
    </div>
  );
};

export default AshenRealm;
