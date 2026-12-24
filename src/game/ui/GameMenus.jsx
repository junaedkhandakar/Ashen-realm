/* ============================================================
   THE LAST COMMIT — React UI layer.
   Menus (title / pause / settings / controls), loading
   and error states. The 3D scene renders beneath them.
   Entrances are framer-motion; every one collapses to a
   no-op under prefers-reduced-motion (see `enter` below).
   ============================================================ */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';

/* ---------- Shared bits ---------- */

/* Build framer-motion enter props once a component has resolved its
   reduced-motion preference. `reduce` → `initial: false`, which makes
   framer render straight at the animate values (no transition at all),
   so content is never hidden behind an animation the user asked us
   to skip. Call inside the component; safe inside .map() loops. */
const enter = (reduce, delay = 0, y = 14) =>
  reduce
    ? { initial: false }
    : {
        initial: { opacity: 0, y },
        animate: { opacity: 1, y: 0 },
        transition: { duration: 0.45, delay, ease: 'easeOut' },
      };

function GameButton({ children, onClick, primary = false, delay = 0, ...rest }) {
  const reduce = useReducedMotion();
  // motion.button keeps the exact <button> DOM (type, disabled, aria…)
  // so focus behaviour and the existing .ash-btn CSS are untouched.
  return (
    <motion.button
      type="button"
      className={`ash-btn ${primary ? 'ash-btn-primary' : ''}`}
      onClick={onClick}
      {...enter(reduce, delay, 16)}
      whileHover={reduce ? undefined : { y: -1 }}
      whileTap={reduce ? undefined : { scale: 0.985 }}
      {...rest}
    >
      {children}
    </motion.button>
  );
}

function GameLogo({ delay = 0 }) {
  const reduce = useReducedMotion();
  return (
    <motion.div className="ash-logo" {...enter(reduce, delay, -12)}>
      <span className="ash-logo-rune" aria-hidden="true">✠</span>
      <h1 className="ash-logo-title">THE LAST COMMIT</h1>
      <p className="ash-logo-sub">A SOULSLIKE OF THE FALLEN KINGDOM</p>
    </motion.div>
  );
}

/* ---------- Loading ---------- */

export function GameLoading({ progress = 0 }) {
  const reduce = useReducedMotion();
  const pct = Math.round(progress * 100);
  // Engine.init reports fixed stage thresholds (0.1 → 1.0); mirror them
  // with flavour copy so the bar reads as a journey, not a download.
  const stage =
    progress < 0.35 ? 'KINDLING THE EMBER'
    : progress < 0.65 ? 'RAISING THE FALLEN'
    : progress < 0.85 ? 'SHARPENING STEEL'
    : progress < 1 ? 'UNSEALING THE GATE'
    : 'OPENING THE WAY';
  return (
    <div className="ash-screen ash-screen-loading" role="status" aria-live="polite">
      <GameLogo delay={0.05} />
      <div className="ash-loading-bar" aria-hidden="true">
        <div className="ash-loading-fill" style={{ width: `${pct}%` }} />
      </div>
      <p className="ash-loading-text">ENTERING THE ASHEN REALM… {pct}%</p>
      <motion.p className="ash-loading-stage" {...enter(reduce, 0.15, 6)}>
        {stage}…
      </motion.p>
    </div>
  );
}

/* ---------- Error ---------- */

export function GameError({ message, onLeave }) {
  const reduce = useReducedMotion();
  return (
    <div className="ash-screen" role="alert">
      <GameLogo delay={0.05} />
      <motion.div className="ash-panel" {...enter(reduce, 0.2)}>
        <h2 className="ash-panel-title">THE REALM FADES</h2>
        <p className="ash-panel-text">
          {message || 'WebGL is unavailable in this browser, and the realm cannot be rendered.'}
        </p>
        <GameButton primary delay={0.4} onClick={onLeave}>LEAVE THE REALM</GameButton>
      </motion.div>
    </div>
  );
}

/* ---------- Title ---------- */

/* Drifting ember field behind the title — fixed config (no Math.random
   in render) so SSR/HMR never mismatches; sizes in px, timings in s.
   Hidden entirely by the CSS reduced-motion query. */
const TITLE_EMBERS = [
  { left: '7%', size: 5, dur: 12, delay: 0 },
  { left: '16%', size: 3, dur: 15, delay: 3.5 },
  { left: '27%', size: 4, dur: 11, delay: 7 },
  { left: '38%', size: 3, dur: 16, delay: 1.5 },
  { left: '52%', size: 5, dur: 13, delay: 5 },
  { left: '63%', size: 3, dur: 17, delay: 9 },
  { left: '74%', size: 4, dur: 12, delay: 2.5 },
  { left: '85%', size: 3, dur: 15, delay: 6.5 },
  { left: '93%', size: 5, dur: 14, delay: 10 },
];

export function GameTitleScreen({ onStart, onSettings, onControls, onLeave }) {
  const reduce = useReducedMotion();
  return (
    <div className="ash-screen ash-screen-title">
      <div className="ash-embers" aria-hidden="true">
        {TITLE_EMBERS.map((e, i) => (
          <span
            key={i}
            className="ash-ember"
            style={{
              left: e.left,
              width: e.size,
              height: e.size,
              animationDuration: `${e.dur}s`,
              animationDelay: `${e.delay}s`,
            }}
          />
        ))}
      </div>
      <GameLogo delay={0.1} />
      <div className="ash-menu">
        <GameButton primary delay={0.45} onClick={onStart}>BEGIN THE PILGRIMAGE</GameButton>
        <GameButton delay={0.55} onClick={onSettings}>SETTINGS</GameButton>
        <GameButton delay={0.65} onClick={onControls}>CONTROLS</GameButton>
        <GameButton delay={0.75} onClick={onLeave}>LEAVE THE REALM</GameButton>
      </div>
      <motion.p className="ash-title-hint" {...enter(reduce, 0.95, 10)}>
        The sky split, and the Entities came.
        <br />
        You are the Tarnished — defeat the fallen. Claim their Great Runes. Become the Lord.
      </motion.p>
    </div>
  );
}

/* ---------- Pause ---------- */

export function GamePauseMenu({ onResume, onSettings, onControls, onLeave, onRestart }) {
  const reduce = useReducedMotion();
  return (
    <div className="ash-screen ash-screen-dim">
      <motion.div className="ash-panel" {...enter(reduce, 0.05, 18)}>
        <h2 className="ash-panel-title">PAUSED</h2>
        <div className="ash-menu">
          <GameButton primary delay={0.18} onClick={onResume}>RESUME</GameButton>
          {onRestart && <GameButton delay={0.24} onClick={onRestart}>RESTART FROM BONFIRE</GameButton>}
          <GameButton delay={0.3} onClick={onSettings}>SETTINGS</GameButton>
          <GameButton delay={0.36} onClick={onControls}>CONTROLS</GameButton>
          <GameButton delay={0.42} onClick={onLeave}>ABANDON THE REALM</GameButton>
        </div>
      </motion.div>
    </div>
  );
}

/* ---------- Bonfire (rest + level up) ---------- */

export function GameBonfireMenu({ info, onLevelUp, onLeave }) {
  const reduce = useReducedMotion();
  const level = info?.level ?? 1;
  const runes = info?.runes ?? 0;
  const cost = info?.levelCost ?? 0;
  const canLevel = runes >= cost;

  /* Level-up pulse: the controller refreshes `info` after every
     successful tryLevelUp(), so a rising level is the confirmation
     (the engine's `levelUp` event is not emitted today). */
  const [levelBump, setLevelBump] = useState(false);
  const prevLevelRef = useRef(level);
  useEffect(() => {
    if (level > prevLevelRef.current) {
      setLevelBump(true);
      const id = setTimeout(() => setLevelBump(false), 1300);
      prevLevelRef.current = level;
      return () => clearTimeout(id);
    }
    prevLevelRef.current = level;
    return undefined;
  }, [level]);

  return (
    <div className="ash-screen ash-screen-dim" role="dialog" aria-label="Bonfire — rest and level up">
      <motion.div className="ash-panel" {...enter(reduce, 0.05, 18)}>
        <h2 className="ash-panel-title">BONFIRE</h2>
        <p className="ash-bonfire-sub">You rest at the flame. The dead are content — for now.</p>

        <motion.div className="ash-bonfire-stats" {...enter(reduce, 0.16, 10)}>
          <div className={`ash-bonfire-row ${levelBump ? 'ash-bonfire-levelup' : ''}`}>
            <span>Level</span>
            <strong>{level}</strong>
          </div>
          <div className="ash-bonfire-row">
            <span>Runes held</span>
            <strong>✦ {runes}</strong>
          </div>
          <div className="ash-bonfire-row">
            <span>Runes to level up</span>
            <strong>{cost}</strong>
          </div>
          {info && (
            <p className="ash-bonfire-gains">
              Next level grants +{info.healthPerLevel} HP, +{info.staminaPerLevel} stamina, +{info.attackPerLevel} attack.
            </p>
          )}
        </motion.div>

        <div className="ash-menu">
          <GameButton primary delay={0.34} onClick={onLevelUp} disabled={!canLevel}>
            {canLevel ? `LEVEL UP — ${cost} RUNES` : `NOT ENOUGH RUNES (${runes} / ${cost})`}
          </GameButton>
          <GameButton delay={0.4} onClick={onLeave}>LEAVE THE FLAME</GameButton>
        </div>
      </motion.div>
    </div>
  );
}

/* ---------- Settings ---------- */

export function GameSettings({ settings, onChange, onBack }) {
  const reduce = useReducedMotion();
  const set = (key, value) => onChange({ ...settings, [key]: value });
  return (
    <div className="ash-screen ash-screen-dim">
      <motion.div className="ash-panel ash-panel-wide" {...enter(reduce, 0.03, 18)}>
        <h2 className="ash-panel-title">SETTINGS</h2>

        <motion.label className="ash-setting" {...enter(reduce, 0.14, 10)}>
          <span>Master Volume</span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={settings.masterVolume}
            onChange={(e) => set('masterVolume', Number(e.target.value))}
            aria-label="Master volume"
          />
          <em>{Math.round(settings.masterVolume * 100)}%</em>
        </motion.label>

        {/* Per-bus mix — every value reaches AudioManager via
            engine.updateSettings → applySettings (see docs/INTEGRATION.md). */}
        {[
          ['musicVolume', 'Music'],
          ['sfxVolume', 'Sound Effects'],
          ['ambienceVolume', 'Ambience'],
          ['uiVolume', 'Interface'],
          ['reverb', 'Reverb'],
        ].map(([key, label], i) => (
          <motion.label className="ash-setting" key={key} {...enter(reduce, 0.19 + i * 0.045, 10)}>
            <span>{label}</span>
            <input
              type="range"
              min="0"
              max={key === 'reverb' ? '2' : '1'}
              step="0.01"
              value={settings[key]}
              onChange={(e) => set(key, Number(e.target.value))}
              aria-label={label}
            />
            <em>{Math.round(settings[key] * 100)}%</em>
          </motion.label>
        ))}

        <motion.label className="ash-setting" {...enter(reduce, 0.44, 10)}>
          <span>Camera Sensitivity</span>
          <input
            type="range"
            min="0.3"
            max="2.5"
            step="0.05"
            value={settings.sensitivity}
            onChange={(e) => set('sensitivity', Number(e.target.value))}
            aria-label="Camera sensitivity"
          />
          <em>{settings.sensitivity.toFixed(2)}×</em>
        </motion.label>

        <motion.label className="ash-setting ash-setting-row" {...enter(reduce, 0.49, 10)}>
          <span>Invert Y Axis</span>
          <input
            type="checkbox"
            checked={settings.invertY}
            onChange={(e) => set('invertY', e.target.checked)}
            aria-label="Invert Y axis"
          />
        </motion.label>

        <motion.div className="ash-setting ash-setting-row" {...enter(reduce, 0.54, 10)}>
          <span>Quality</span>
          <div className="ash-segmented" role="radiogroup" aria-label="Quality">
            {['low', 'medium', 'high', 'ultra'].map((q) => (
              <button
                key={q}
                type="button"
                role="radio"
                aria-checked={settings.quality === q}
                className={`ash-seg ${settings.quality === q ? 'ash-seg-active' : ''}`}
                onClick={() => set('quality', q)}
              >
                {q.charAt(0).toUpperCase() + q.slice(1)}
              </button>
            ))}
          </div>
        </motion.div>

        <motion.label className="ash-setting ash-setting-row" {...enter(reduce, 0.58, 10)}>
          <span>Auto Graphics</span>
          <input
            type="checkbox"
            checked={settings.autoGraphics !== false}
            onChange={(e) => set('autoGraphics', e.target.checked)}
            aria-label="Auto graphics"
          />
        </motion.label>

        <p className="ash-setting-note">
          Ultra is desktop-only — it raises resolution, shadow detail and
          atmosphere density. On a phone, Low or Medium keeps the frame rate up.
          Auto Graphics lowers the render resolution, then the quality tier,
          when the frame rate stays under target; picking a tier by hand turns
          it off.
        </p>

        <GameButton primary delay={0.62} onClick={onBack}>BACK</GameButton>
      </motion.div>
    </div>
  );
}

/* ---------- Controls ---------- */

export function GameControls({ onBack }) {
  const reduce = useReducedMotion();
  const rows = [
    ['W A S D', 'Move / Strafe (when locked-on)'],
    ['Mouse', 'Look around (drag or capture cursor)'],
    ['Space', 'Jump (press attack in air for plunge attack)'],
    ['Shift (tap) / C', 'Dodge roll — invulnerability frames (no direction = backstep)'],
    ['Shift (hold)', 'Sprint (drains stamina; emptying the bar exhausts you)'],
    ['Left Click', 'Light Attack (3-hit combo chain)'],
    ['Left Click (behind foe)', 'Backstab — critical hit, massive damage'],
    ['Left Click (after parry)', 'Riposte — critical hit on a staggered foe'],
    ['Right Click (Hold)', 'Shield Block / Guard (frontal arc only — flanks hit you)'],
    ['Right Click (Tap on hit)', 'Shield Parry (deflects & staggers attacker!)'],
    ['Q / MMB (tap)', 'Heavy Leaping Attack / Slam'],
    ['Q / MMB (hold)', 'Charge Heavy — waits at the top, up to +75% damage (dodge to feint)'],
    ['Shift + Q', 'Weapon Art — Ashen Lunge (cleaves & breaks shields)'],
    ['Tab', 'Toggle Lock-On targeting'],
    ['R', 'Realign the camera behind you'],
    ['E', 'Heal with Estus Flask'],
    ['Y', 'Kindle a checkpoint bonfire (sets your respawn)'],
    ['H', 'Summon / dismiss the horse (Elden Ring style)'],
    ['F', 'Read a pilgrim message (glowing rune marker)'],
    ['Esc', 'Pause menu / release mouse'],
  ];
  return (
    <div className="ash-screen ash-screen-dim">
      <motion.div className="ash-panel ash-panel-wide" {...enter(reduce, 0.03, 18)}>
        <h2 className="ash-panel-title">CONTROLS</h2>
        <div className="ash-controls-list">
          {rows.map(([key, action], i) => (
            <motion.div
              key={key}
              className="ash-control-row"
              {...enter(reduce, 0.14 + Math.min(i, 12) * 0.035, 8)}
            >
              <kbd className="ash-key">{key}</kbd>
              <span>{action}</span>
            </motion.div>
          ))}
        </div>
        <GameButton primary delay={0.66} onClick={onBack}>BACK</GameButton>
      </motion.div>
    </div>
  );
}

/* ---------- Intro cinematic (souls-style prologue) ---------- */

export function GameIntroCinema({ lines, onDone }) {
  const [index, setIndex] = useState(0);
  const [beat, setBeat] = useState(false);
  const doneRef = useRef(false);
  const skipRef = useRef(null);
  const reduceMotion = useReducedMotion();

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone?.();
  }, [onDone]);

  // Skip is focusable on mount; no focus trap.
  useEffect(() => {
    skipRef.current?.focus();
  }, []);

  // Advance ~3.2s per line, then a 1s title beat before gameplay.
  useEffect(() => {
    if (doneRef.current) return undefined;
    if (index >= lines.length) {
      const beatId = setTimeout(() => setBeat(true), 120);
      const endId = setTimeout(finish, 1000);
      return () => {
        clearTimeout(beatId);
        clearTimeout(endId);
      };
    }
    const id = setTimeout(() => setIndex((i) => i + 1), 3200);
    return () => clearTimeout(id);
  }, [index, lines.length, finish]);

  // Keyboard skip: Esc / Space / Enter
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' || e.code === 'Space' || e.key === 'Enter') {
        e.preventDefault();
        finish();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [finish]);

  const line = index < lines.length ? lines[index] : null;
  const fadeDur = reduceMotion ? 0 : 1.1;

  return (
    <div className="ash-intro" role="dialog" aria-label="Prologue — the story of the Ashen Realm">
      <div className="ash-intro-lines" aria-live="polite">
        <AnimatePresence mode="wait">
          {line && (
            <motion.p
              key={index}
              className="ash-intro-line"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: fadeDur, ease: 'easeInOut' }}
            >
              {line}
            </motion.p>
          )}
        </AnimatePresence>
        {beat && <h1 className="ash-intro-title">THE LAST COMMIT</h1>}
      </div>
      <button
        ref={skipRef}
        type="button"
        className="ash-intro-skip"
        onClick={finish}
        aria-label="Skip the intro cinematic"
      >
        SKIP ▸
      </button>
    </div>
  );
}

/* ---------- In-world pilgrim message (souls-style reading panel) ---------- */

export function GameTutorialPanel({ text, onClose }) {
  // Close on unmount-safe Esc; the game keeps running behind this panel.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="ash-tutorial-wrap">
      <div className="ash-tutorial-panel" role="dialog" aria-label="Pilgrim message">
        <span className="ash-tutorial-rune" aria-hidden="true">✠</span>
        <p className="ash-tutorial-text">{text}</p>
      </div>
    </div>
  );
}

/* ---------- Death / Victory (souls-style end screens) ---------- */

/* Small stat block shared by both end screens — the controller
   snapshots the last polled HUD/quest state at the moment the
   `playerDeath` / `victory` event lands. */
function EndStats({ stats, className }) {
  if (!stats) return null;
  return (
    <dl className={className} role="status">
      <div>
        <dt>LEVEL</dt>
        <dd>{stats.level ?? 1}</dd>
      </div>
      <div>
        <dt>RUNES HELD</dt>
        <dd>✦ {stats.runes ?? 0}</dd>
      </div>
      <div>
        <dt>GREAT RUNES</dt>
        <dd>{stats.commits ?? 0}/{stats.total ?? 0}</dd>
      </div>
    </dl>
  );
}

export function GameDeathScreen({ onRespawn, stats = null }) {
  const reduce = useReducedMotion();
  // The YOU DIED type keeps its slow CSS zoom/blur (the signature
  // moment); the stats and button arrive after it has landed.
  return (
    <div className="ash-screen ash-screen-you-died" role="alert">
      <h1 className="ash-you-died">YOU DIED</h1>
      {stats && (
        <motion.div {...enter(reduce, 1.5, 12)}>
          <EndStats stats={stats} className="ash-death-stats" />
        </motion.div>
      )}
      {onRespawn && (
        <GameButton primary delay={1.9} onClick={onRespawn}>RETURN TO THE BONFIRE</GameButton>
      )}
    </div>
  );
}

export function GameVictoryScreen({ onRestart, onLeave, stats = null }) {
  const [showSecret, setShowSecret] = useState(false);
  const reduce = useReducedMotion();

  useEffect(() => {
    const id = setTimeout(() => setShowSecret(true), 2800);
    return () => clearTimeout(id);
  }, []);

  return (
    <div className="ash-screen ash-screen-victory">
      <motion.h1 className="ash-victory-title" {...enter(reduce, 0.1, 16)}>
        THE SOVEREIGN IS UNMADE
      </motion.h1>
      <motion.p className="ash-victory-text" {...enter(reduce, 0.8, 12)}>
        The four Orbs are ash. The Entities fade. The world breathes free.
      </motion.p>
      {stats && (
        <motion.div {...enter(reduce, 1.4, 10)}>
          <EndStats stats={stats} className="ash-victory-stats" />
        </motion.div>
      )}
      {showSecret && (
        <div className="ash-victory-secret" role="note">
          <p>
            Beneath the broken crown, a message waits for the Tarnished:
          </p>
          <p className="ash-victory-secret-line">
            &ldquo;Built with React, Vite, and too much coffee.&rdquo;
          </p>
          <p className="ash-victory-secret-sign">— Junaed</p>
        </div>
      )}
      <div className="ash-menu ash-menu-row">
        {onRestart && <GameButton primary delay={1.0} onClick={onRestart}>BEGIN AGAIN</GameButton>}
        {onLeave && <GameButton delay={1.15} onClick={onLeave}>RETURN TO THE PORTFOLIO</GameButton>}
      </div>
    </div>
  );
}

/* ---------- Vignette overlay (always present during play) ---------- */

export function GameVignette() {
  return <div className="ash-vignette" aria-hidden="true" />;
}
