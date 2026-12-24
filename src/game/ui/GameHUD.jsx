/* ============================================================
   GameHUD — dark gothic Souls vitals overlay, quest tracker,
   boss bar and boss intro card. Pure presentational: props in,
   no engine imports (the controller polls getHudState /
   getBossState / getQuestState and passes snapshots down).

     • Health bar with a damage "ghost" trail — the red-white
       lag behind a fresh hit, before the fill catches up
     • Stamina bar, estus diamonds + count (dry state when empty)
     • Low-HP screen-edge veil (pulsing) + per-hit screen flash
       derived purely from health deltas between 100ms polls
     • Level / runes / next-cost readout with a floating
       "+N ✦" pickup ticker on positive rune deltas
     • Guard-break emphasis while the player is staggered
     • Great Rune quest tracker (top-right) — coloured pips at
       a glance, "SANCTUM UNSEALED" line when all are held
     • Boss bar: name, ghost trail, PHASE I/II indicator
     • Boss intro name card — driven by the controller's
       `bossIntro` event (engine emits it without data; the
       controller reads the name off getBossState)
   ============================================================ */

import React, { useEffect, useRef, useState } from 'react';

const clampPct = (n) => Math.max(0, Math.min(100, n));

/* ---- Damage "ghost" trail ----
   The visible fill snaps straight to the new percentage, while a
   slower trailing layer holds the old value for a beat (~260ms)
   and then drains toward it via a CSS transition — the classic
   Souls health-bar lag. Healing snaps the ghost up immediately;
   it hides behind the fill anyway, so direction never matters
   visually. Used by both the vitals bar and the boss bar. */
function useGhostBar(pct) {
  const [ghost, setGhost] = useState(pct);
  const ghostRef = useRef(pct);

  useEffect(() => {
    if (pct >= ghostRef.current) {
      // Heal / refill: jump instantly (covered by the fill layer).
      ghostRef.current = pct;
      setGhost(pct);
      return undefined;
    }
    // Damage: hold the old value, then let the CSS transition drain it.
    const id = setTimeout(() => {
      ghostRef.current = pct;
      setGhost(pct);
    }, 260);
    return () => clearTimeout(id);
  }, [pct]);

  return ghost;
}

/* ---------- Great Rune quest tracker (top-right) ---------- */

function QuestTracker({ quest }) {
  if (!quest || !quest.commits?.length) return null;
  const total = quest.commits.length;
  const { collectedCount = 0, unsealed = false, commits } = quest;

  return (
    <div
      className="ash-quest"
      role="status"
      aria-label={`Great Runes ${collectedCount} of ${total}${unsealed ? ' — sanctum unsealed' : ''}`}
    >
      <div className="ash-quest-head">
        <span className="ash-quest-title">GREAT RUNES</span>
        <span className="ash-quest-count">{collectedCount}/{total}</span>
      </div>
      <div className="ash-quest-pips" aria-hidden="true">
        {commits.map((c) => (
          <span
            key={c.id}
            className={`ash-quest-pip ${c.collected ? 'ash-quest-pip-on' : ''}`}
            /* --pip carries the rune's own colour from CommitQuest so a
               glance tells you WHICH runes you hold, not just how many. */
            style={c.collected ? { '--pip': c.color || '#7d92c4' } : undefined}
            title={c.collected ? c.name : 'Uncollected'}
          />
        ))}
      </div>
      {unsealed && <div className="ash-quest-unsealed">✠ SANCTUM UNSEALED</div>}
    </div>
  );
}

/* ---------- Vitals (health / stamina / estus / runes) ---------- */

export function GameHUD({ hud, invulnerable = false, quest = null }) {
  /* Hooks run unconditionally — `hud` flips null for a frame when the
     screen state changes, and an early return above them would break
     the rules of hooks. Derived percentages degrade to 0 instead. */
  const hpPct = hud ? clampPct((hud.health / hud.maxHealth) * 100) : 0;
  const stPct = hud ? clampPct((hud.stamina / hud.maxStamina) * 100) : 0;
  const hpGhost = useGhostBar(hpPct);

  const [hitFlash, setHitFlash] = useState(0); // re-keyed per hit → CSS replay
  const [runeGains, setRuneGains] = useState([]); // [{id, amount}] floating +N
  const prevHpRef = useRef(0);
  const prevRunesRef = useRef(0);
  const gainSeqRef = useRef(0);
  const gainTimersRef = useRef([]);

  // Pending ticker timeouts die with the HUD (leaving play mid-fade).
  useEffect(() => () => {
    gainTimersRef.current.forEach(clearTimeout);
    gainTimersRef.current = [];
  }, []);

  /* ---- Hit flash: a health drop between 100ms polls punches a
     screen-edge red flash. Re-keying remounts the element so the
     one-shot CSS animation replays on every hit. ---- */
  useEffect(() => {
    if (!hud) return;
    if (hud.health < prevHpRef.current) setHitFlash((n) => n + 1);
    prevHpRef.current = hud.health;
  }, [hud]);

  /* ---- Rune pickup ticker: positive deltas only. Level-ups spend
     runes and stay silent — like the real thing. ---- */
  useEffect(() => {
    if (!hud) return;
    const prev = prevRunesRef.current;
    prevRunesRef.current = hud.runes;
    if (hud.runes <= prev) return;
    const id = gainSeqRef.current + 1;
    gainSeqRef.current = id;
    setRuneGains((list) => [...list, { id, amount: hud.runes - prev }]);
    const t = setTimeout(() => {
      setRuneGains((list) => list.filter((g) => g.id !== id));
      gainTimersRef.current = gainTimersRef.current.filter((x) => x !== t);
    }, 1700); // matches ash-rune-rise duration in the CSS
    gainTimersRef.current.push(t);
  }, [hud]);

  if (!hud) return null;

  const lowHp = hpPct > 0 && hpPct <= 25;
  const dry = hud.estus <= 0;

  return (
    <>
      <div
        className={`ash-hud ${invulnerable ? 'ash-hud-iframes' : ''} ${lowHp ? 'ash-hud-lowhp' : ''}`}
      >
        {/* ---- Screen-edge feedback layers (pointer-events: none is
             inherited from .ash-hud) ---- */}
        <div
          key={hitFlash}
          className="ash-damage-flash"
          aria-hidden="true"
          style={hitFlash === 0 ? { display: 'none' } : undefined}
        />
        <div
          className={`ash-hp-critical-veil ${lowHp ? 'ash-veil-active' : ''}`}
          aria-hidden="true"
        />

        <div className="ash-hud-vitals" role="status" aria-label="Player vitals">
          {/* Staggers above the bars (bottom-anchored box → existing
              rows never shift) while the guard is broken. */}
          {hud.state === 'guard_break' && (
            <div className="ash-guard-broken" role="alert">GUARD BROKEN</div>
          )}

          <div
            className="ash-bar ash-bar-health"
            aria-label={`Health ${Math.round(hud.health)} of ${hud.maxHealth}`}
          >
            {/* Ghost sits under the fill: red/white trail drains after a hit */}
            <div className="ash-bar-ghost" style={{ width: `${hpGhost}%` }} />
            <div className="ash-bar-fill ash-fill-health" style={{ width: `${hpPct}%` }} />
          </div>

          <div
            className="ash-bar ash-bar-stamina"
            aria-label={`Stamina ${Math.round(hud.stamina)} of ${hud.maxStamina}`}
          >
            <div className="ash-bar-fill ash-fill-stamina" style={{ width: `${stPct}%` }} />
          </div>

          <div
            className={`ash-estus ${dry ? 'ash-estus-dry' : ''}`}
            aria-label={`Estus charges ${hud.estus} of ${hud.maxEstus}`}
          >
            {Array.from({ length: hud.maxEstus }).map((_, i) => (
              <span
                key={i}
                className={`ash-estus-charge ${i < hud.estus ? 'ash-estus-full' : ''}`}
                aria-hidden="true"
              />
            ))}
            <span className="ash-estus-count" aria-hidden="true">
              {hud.estus}/{hud.maxEstus}
            </span>
          </div>

          <div
            className="ash-runes"
            role="status"
            aria-label={`Level ${hud.level ?? 1}, ${hud.runes ?? 0} runes`}
          >
            {/* Floating +N pickups rise above the readout on kills */}
            <span className="ash-rune-gains" aria-hidden="true">
              {runeGains.map((g) => (
                <span key={g.id} className="ash-rune-gain">+{g.amount} ✦</span>
              ))}
            </span>
            <span className="ash-runes-level">LV {hud.level ?? 1}</span>
            <span className="ash-runes-count" aria-hidden="true">✦ {hud.runes ?? 0}</span>
            <span className="ash-runes-cost">next {hud.levelCost ?? 0}</span>
          </div>
        </div>
      </div>

      <QuestTracker quest={quest} />
    </>
  );
}

/* ---------- Boss health bar ---------- */

export function GameBossBar({ boss }) {
  // Hook first — the null return below must not skip it.
  const pct = boss && boss.active ? clampPct((boss.health / boss.maxHealth) * 100) : 0;
  const ghost = useGhostBar(pct);

  if (!boss || !boss.active) return null;
  const phase = boss.phase ?? 1;
  // Phase-2 threshold comes from the boss's own config (0.5 for most,
  // 0.45 for the Colossus) so the tick never promises a turn that is late.
  const phase2Pct = clampPct((boss.phase2At ?? 0.5) * 100);

  return (
    <div className="ash-boss-bar" role="status" aria-label={`${boss.name} — phase ${phase}`}>
      <div className="ash-boss-name">{boss.name}</div>
      <div className="ash-boss-track">
        <div className="ash-boss-ghost" style={{ width: `${ghost}%` }} />
        <div
          className={`ash-boss-fill ${phase >= 2 ? 'ash-boss-phase2' : ''}`}
          style={{ width: `${pct}%` }}
        />
        <span
          aria-hidden="true"
          className="ash-boss-phase-tick"
          style={{ left: `${phase2Pct}%` }}
        />
      </div>
      <div className="ash-boss-meta" aria-hidden="true">
        <span className={`ash-boss-phase ${phase >= 2 ? 'ash-boss-phase-hot' : ''}`}>
          PHASE {phase >= 2 ? 'II' : 'I'}
        </span>
        <span className="ash-boss-phase-rule" />
      </div>
    </div>
  );
}

/* ---------- Boss intro name card ----------
   Rendered by the controller for ~4s when the engine fires the
   `bossIntro` event (Boss 3 crossing its trigger radius). The key
   forces a fresh mount per boss so the CSS animation replays. */

export function GameBossCard({ card }) {
  if (!card) return null;
  return (
    <div key={card.id} className="ash-boss-card" role="status" aria-label={`${card.name} approaches`}>
      <h2 className="ash-boss-card-name">{card.name}</h2>
      <span className="ash-boss-card-rule" aria-hidden="true" />
    </div>
  );
}
