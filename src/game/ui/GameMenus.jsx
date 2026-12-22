/* ============================================================
   THE LAST COMMIT — React UI layer.
   Menus (title / pause / settings / controls), loading
   and error states. The 3D scene renders beneath them.
   ============================================================ */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';

/* ---------- Shared bits ---------- */

function GameButton({ children, onClick, primary = false, ...rest }) {
  return (
    <button
      type="button"
      className={`ash-btn ${primary ? 'ash-btn-primary' : ''}`}
      onClick={onClick}
      {...rest}
    >
      {children}
    </button>
  );
}

function GameLogo() {
  return (
    <div className="ash-logo">
      <span className="ash-logo-rune" aria-hidden="true">✠</span>
      <h1 className="ash-logo-title">THE LAST COMMIT</h1>
      <p className="ash-logo-sub">A SOULSLIKE OF THE FALLEN KINGDOM</p>
    </div>
  );
}

/* ---------- Loading ---------- */

export function GameLoading({ progress = 0 }) {
  const pct = Math.round(progress * 100);
  return (
    <div className="ash-screen ash-screen-loading" role="status" aria-live="polite">
      <GameLogo />
      <div className="ash-loading-bar" aria-hidden="true">
        <div className="ash-loading-fill" style={{ width: `${pct}%` }} />
      </div>
      <p className="ash-loading-text">ENTERING THE ASHEN REALM… {pct}%</p>
    </div>
  );
}

/* ---------- Error ---------- */

export function GameError({ message, onLeave }) {
  return (
    <div className="ash-screen" role="alert">
      <GameLogo />
      <div className="ash-panel">
        <h2 className="ash-panel-title">THE REALM FADES</h2>
        <p className="ash-panel-text">
          {message || 'WebGL is unavailable in this browser, and the realm cannot be rendered.'}
        </p>
        <GameButton primary onClick={onLeave}>LEAVE THE REALM</GameButton>
      </div>
    </div>
  );
}

/* ---------- Title ---------- */

export function GameTitleScreen({ onStart, onSettings, onControls, onLeave }) {
  return (
    <div className="ash-screen">
      <GameLogo />
      <div className="ash-menu">
        <GameButton primary onClick={onStart}>BEGIN THE PILGRIMAGE</GameButton>
        <GameButton onClick={onSettings}>SETTINGS</GameButton>
        <GameButton onClick={onControls}>CONTROLS</GameButton>
        <GameButton onClick={onLeave}>LEAVE THE REALM</GameButton>
      </div>
      <p className="ash-title-hint">
        The sky split, and the Entities came.
        <br />
        You are the Tarnished — defeat the fallen. Claim their Great Runes. Become the Lord.
      </p>
    </div>
  );
}

/* ---------- Pause ---------- */

export function GamePauseMenu({ onResume, onSettings, onControls, onLeave, onRestart }) {
  return (
    <div className="ash-screen ash-screen-dim">
      <div className="ash-panel">
        <h2 className="ash-panel-title">PAUSED</h2>
        <div className="ash-menu">
          <GameButton primary onClick={onResume}>RESUME</GameButton>
          {onRestart && <GameButton onClick={onRestart}>RESTART FROM BONFIRE</GameButton>}
          <GameButton onClick={onSettings}>SETTINGS</GameButton>
          <GameButton onClick={onControls}>CONTROLS</GameButton>
          <GameButton onClick={onLeave}>ABANDON THE REALM</GameButton>
        </div>
      </div>
    </div>
  );
}

/* ---------- Bonfire (rest + level up) ---------- */

export function GameBonfireMenu({ info, onLevelUp, onLeave }) {
  const level = info?.level ?? 1;
  const runes = info?.runes ?? 0;
  const cost = info?.levelCost ?? 0;
  const canLevel = runes >= cost;

  return (
    <div className="ash-screen ash-screen-dim" role="dialog" aria-label="Bonfire — rest and level up">
      <div className="ash-panel">
        <h2 className="ash-panel-title">BONFIRE</h2>
        <p className="ash-bonfire-sub">You rest at the flame. The dead are content — for now.</p>

        <div className="ash-bonfire-stats">
          <div className="ash-bonfire-row">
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
        </div>

        <div className="ash-menu">
          <GameButton primary onClick={onLevelUp} disabled={!canLevel}>
            {canLevel ? `LEVEL UP — ${cost} RUNES` : `NOT ENOUGH RUNES (${runes} / ${cost})`}
          </GameButton>
          <GameButton onClick={onLeave}>LEAVE THE FLAME</GameButton>
        </div>
      </div>
    </div>
  );
}

/* ---------- Settings ---------- */

export function GameSettings({ settings, onChange, onBack }) {
  const set = (key, value) => onChange({ ...settings, [key]: value });
  return (
    <div className="ash-screen ash-screen-dim">
      <div className="ash-panel ash-panel-wide">
        <h2 className="ash-panel-title">SETTINGS</h2>

        <label className="ash-setting">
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
        </label>

        {/* Per-bus mix — every value reaches AudioManager via
            engine.updateSettings → applySettings (see docs/INTEGRATION.md). */}
        {[
          ['musicVolume', 'Music'],
          ['sfxVolume', 'Sound Effects'],
          ['ambienceVolume', 'Ambience'],
          ['uiVolume', 'Interface'],
          ['reverb', 'Reverb'],
        ].map(([key, label]) => (
          <label className="ash-setting" key={key}>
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
          </label>
        ))}

        <label className="ash-setting">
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
        </label>

        <label className="ash-setting ash-setting-row">
          <span>Invert Y Axis</span>
          <input
            type="checkbox"
            checked={settings.invertY}
            onChange={(e) => set('invertY', e.target.checked)}
            aria-label="Invert Y axis"
          />
        </label>

        <div className="ash-setting ash-setting-row">
          <span>Quality</span>
          <div className="ash-segmented" role="radiogroup" aria-label="Quality">
            {['low', 'medium', 'high'].map((q) => (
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
        </div>

        <GameButton primary onClick={onBack}>BACK</GameButton>
      </div>
    </div>
  );
}

/* ---------- Controls ---------- */

export function GameControls({ onBack }) {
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
      <div className="ash-panel ash-panel-wide">
        <h2 className="ash-panel-title">CONTROLS</h2>
        <div className="ash-controls-list">
          {rows.map(([key, action]) => (
            <div key={key} className="ash-control-row">
              <kbd className="ash-key">{key}</kbd>
              <span>{action}</span>
            </div>
          ))}
        </div>
        <GameButton primary onClick={onBack}>BACK</GameButton>
      </div>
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

export function GameDeathScreen({ onRespawn }) {
  return (
    <div className="ash-screen ash-screen-you-died" role="alert">
      <h1 className="ash-you-died">YOU DIED</h1>
      {onRespawn && (
        <GameButton primary onClick={onRespawn}>RETURN TO THE BONFIRE</GameButton>
      )}
    </div>
  );
}

export function GameVictoryScreen({ onRestart, onLeave }) {
  const [showSecret, setShowSecret] = useState(false);

  useEffect(() => {
    const id = setTimeout(() => setShowSecret(true), 2800);
    return () => clearTimeout(id);
  }, []);

  return (
    <div className="ash-screen ash-screen-victory">
      <h1 className="ash-victory-title">THE SOVEREIGN IS UNMADE</h1>
      <p className="ash-victory-text">
        The four Orbs are ash. The Entities fade. The world breathes free.
      </p>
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
        {onRestart && <GameButton primary onClick={onRestart}>BEGIN AGAIN</GameButton>}
        {onLeave && <GameButton onClick={onLeave}>RETURN TO THE PORTFOLIO</GameButton>}
      </div>
    </div>
  );
}

/* ---------- Vignette overlay (always present during play) ---------- */

export function GameVignette() {
  return <div className="ash-vignette" aria-hidden="true" />;
}
