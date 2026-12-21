/* ============================================================
   GameHUD — classic dark gothic Souls vitals overlay & boss bar.
   Clean, minimal, un-cluttered:
     • Health bar (gold gradient)
     • Stamina bar (green gradient)
     • Estus charges (amber diamonds)
     • Top-center cinematic Boss health bar with phase-2 color shift
   ============================================================ */

import React from 'react';

export function GameHUD({ hud, invulnerable = false }) {
  if (!hud) return null;

  const hpPct = Math.max(0, Math.min(100, (hud.health / hud.maxHealth) * 100));
  const stPct = Math.max(0, Math.min(100, (hud.stamina / hud.maxStamina) * 100));

  return (
    <div className={`ash-hud ${invulnerable ? 'ash-hud-iframes' : ''}`}>
      <div className="ash-hud-vitals" role="status" aria-label="Player vitals">
        <div className="ash-bar ash-bar-health" aria-label={`Health ${Math.round(hud.health)} of ${hud.maxHealth}`}>
          <div className="ash-bar-fill ash-fill-health" style={{ width: `${hpPct}%` }} />
        </div>
        <div className="ash-bar ash-bar-stamina" aria-label={`Stamina ${Math.round(hud.stamina)} of ${hud.maxStamina}`}>
          <div className="ash-bar-fill ash-fill-stamina" style={{ width: `${stPct}%` }} />
        </div>
        <div className="ash-estus" aria-label={`Estus charges ${hud.estus} of ${hud.maxEstus}`}>
          {Array.from({ length: hud.maxEstus }).map((_, i) => (
            <span
              key={i}
              className={`ash-estus-charge ${i < hud.estus ? 'ash-estus-full' : ''}`}
              aria-hidden="true"
            />
          ))}
        </div>
        <div className="ash-runes" role="status" aria-label={`Level ${hud.level ?? 1}, ${hud.runes ?? 0} runes`}>
          <span className="ash-runes-level">LV {hud.level ?? 1}</span>
          <span className="ash-runes-count" aria-hidden="true">✦ {hud.runes ?? 0}</span>
          <span className="ash-runes-cost">next {hud.levelCost ?? 0}</span>
        </div>
      </div>
    </div>
  );
}

/* ---------- Boss health bar ---------- */

export function GameBossBar({ boss }) {
  if (!boss || !boss.active) return null;
  const pct = Math.max(0, Math.min(100, (boss.health / boss.maxHealth) * 100));
  return (
    <div className="ash-boss-bar" role="status" aria-label={`${boss.name} — phase ${boss.phase}`}>
      <div className="ash-boss-name">{boss.name}</div>
      <div className="ash-boss-track">
        <div
          className={`ash-boss-fill ${boss.phase === 2 ? 'ash-boss-phase2' : ''}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
