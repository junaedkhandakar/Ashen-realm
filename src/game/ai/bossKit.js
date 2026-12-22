/* ============================================================
   AI — Boss kit (memory, combo strings, hesitation, telegraphs,
   new champion movesets). Owned by agent:ashen-ai.

   Shared brain-tissue for Boss.js / BossMalikor.js / BossValkyr.js:

     • BossMemory  — edge-detected reads of the PLAYER (heal start,
                    roll windows, swing commits) plus the boss's own
                    pressure state (how many hits it has eaten since
                    it last landed one). Feeds heal-punish, roll-punish,
                    whiff-punish and the "desync backstep" that stops
                    a player from stun-locking a boss into a wall.
     • Chain rules — strings cap at 3 attacks, a landed string forces
                    a 0.6–1.1s breather, and a boss never starts a
                    NEW string while the player is still reeling from
                    the last hit (souls bosses commit, then reset —
                    they don't true-combo the player to death).
     • Hesitation — variable windups: a fraction of swings hold
                    their tracking after 0.6×base windup and fire
                    late, desyncing dodge timing from muscle memory.
     • Telegraphs  — one call paints the right ground decal per
                    attack kind (wedge / lunge strip / quake circle).
     • BOSS_MOVESETS — extra attacks merged OVER the config attack
                    tables for the three Boss.js champions (config
                    stays authoritative for what it already defines;
                    these only ADD keys: lunge / sweep / quake).

   Every boss file keeps owning its own state machine — this module
   never touches states, only informs decisions.
   ============================================================ */

import { PlayerState } from '../config.js';

/* ---- Anti-chain tuning (read by all three boss files) ---- */
export const CHAIN_RULES = {
  maxString: 3,          // attacks per combo string, hard cap
  breatherMin: 0.6,      // forced pause after a string that LANDED
  breatherMax: 1.1,
  desyncHits: 3,         // player lands this many hits → backstep out
  noStringOnPlayerHit: true, // while player is in HIT stagger, extend, don't restart
};

/**
 * Boss memory of the player. One instance per boss; update() once
 * per frame BEFORE the state machine reads it.
 */
export class BossMemory {
  constructor() {
    this.reset();
  }

  reset() {
    this.prev = PlayerState.IDLE;
    this.healT = Infinity;   // seconds since the estus sip STARTED
    this.rollT = Infinity;   // seconds since the dodge began
    this.attackT = Infinity; // seconds since the player's swing began
    this.healing = false;
    this.rolling = false;
    this.attacking = false;
    this.hitsOnUs = 0;       // player hits since WE last landed a hit
    this.ourChain = 0;       // hits we've landed in the current string
    this.sinceOurHit = Infinity;
  }

  update(dt, player) {
    const s = player.state;
    const was = this.prev;

    if (s === PlayerState.HEALING) {
      this.healing = true;
      this.healT = was === PlayerState.HEALING ? this.healT + dt : 0;
    } else {
      this.healing = false;
      this.healT = Math.min(this.healT + dt, 999);
    }

    if (s === PlayerState.DODGING) {
      this.rolling = true;
      this.rollT = was === PlayerState.DODGING ? this.rollT + dt : 0;
    } else {
      this.rolling = false;
      this.rollT = Math.min(this.rollT + dt, 999);
    }

    if (s === PlayerState.ATTACKING) {
      this.attacking = true;
      this.attackT = was === PlayerState.ATTACKING ? this.attackT + dt : 0;
    } else {
      this.attacking = false;
      this.attackT = Math.min(this.attackT + dt, 999);
    }

    this.sinceOurHit += dt;
    this.prev = s;
  }

  /** The player is mid-sip inside punish range → never a free heal. */
  healPunish(dist, range) {
    return this.healing && this.healT < 1.4 && dist < range;
  }

  /**
   * The dodge is ending: i-frames are gone in ~0.1s and the recovery
   * is the opening. Only inside punish range (a roll 8m away is not
   * an invitation).
   */
  rollPunish(dist, range) {
    return this.rolling && this.rollT > 0.24 && this.rollT < 0.55 && dist < range;
  }

  /** Player committed to a swing — whiff window after the apex. */
  whiffPunish(dist, range) {
    return this.attacking && this.attackT > 0.22 && dist < range;
  }

  /** Called from takeDamage: the player is winning the exchange. */
  noteHitOnUs() {
    this.hitsOnUs += 1;
    this.ourChain = 0;
  }

  /** Called when the boss's own strike lands: resets player pressure. */
  noteLanded() {
    this.hitsOnUs = 0;
    this.ourChain += 1;
    this.sinceOurHit = 0;
  }

  /** Desync trigger — three unanswered hits = disengage and reset neutral. */
  wantsDesync() {
    return this.hitsOnUs >= CHAIN_RULES.desyncHits;
  }

  /** String may continue only while it hasn't hit the hard cap. */
  canExtendString() {
    return this.ourChain < CHAIN_RULES.maxString;
  }

  /** Forced breather after a landed string (anti-true-combo). */
  breather() {
    return CHAIN_RULES.breatherMin
      + Math.random() * (CHAIN_RULES.breatherMax - CHAIN_RULES.breatherMin);
  }
}

/**
 * Variable-windup hold ("hesitation"): a fraction of swings keep
 * their windup but arrive LATE — tracking has already frozen at
 * 0.6×base, so the boss visibly pauses mid-telegraph then snaps
 * the swing through. Returns 0 for a normal swing.
 */
export function hesitationDelay(base, phase, rng = Math.random()) {
  const chance = phase === 2 ? 0.4 : 0.25;
  if (rng >= chance) return 0;
  return base * (0.3 + ((rng * 7919) % 1) * 0.45); // deterministic per-draw jitter
}

/**
 * Ground telegraph dispatcher: picks the right decal shape for the
 * attack kind and paints it at the boss's feet. Call every windup
 * frame with p = stateT / totalWindup; hide() on RECOVER.
 *   kind: 'quake' | 'lunge' | 'thrust' | undefined(wedge)
 */
export function showBossTelegraph(tg, boss, atk, p, pulse = 0) {
  if (!tg || !atk) return;
  const x = boss.position.x;
  const z = boss.position.z;
  const facing = boss.facing;
  if (atk.kind === 'quake') {
    tg.showCircle(x, z, atk.range, p, pulse);          // radial eruption
  } else if (atk.kind === 'lunge' || atk.kind === 'thrust') {
    tg.showStrip(x, z, facing, atk.range, 1.7, p, pulse); // travel lane
  } else {
    tg.showWedge(x, z, facing, atk.range, (atk.arc ?? 1.2) * 0.5, p, pulse); // swing arc
  }
}

/* ============================================================
   Champion movesets — ADDITIVE attack keys for Boss.js.
   Boss.js merges: this.cfg.attacks = { ...cfg.attacks, ...(BOSS_MOVESETS[glbKey] || {}) }
   so config's swipe/thrust/slam/spin stay untouched and these new
   kinds ride the existing strike/hit/vfx hooks:

     kind 'lunge'  → forward burst during active; clip attackStab
     kind 'sweep'  → wide horizontal arc (arc ≈ 2.4 rad); clip attackSwipe
     kind 'quake'  → no travel: radial shockwave ring via onShockwave;
                     clip attackSlam, telegraph circle
   ============================================================ */
const LUNGE = (o) => ({ kind: 'lunge', clip: 'attackStab', ...o });
const SWEEP = (o) => ({ kind: 'sweep', clip: 'attackSwipe', ...o });
const QUAKE = (o) => ({ kind: 'quake', clip: 'attackSlam', ...o });

export const BOSS_MOVESETS = {
  /* THE HOLLOW SOVEREIGN — slow, huge, reads the player's spacing.
     Phase 2 unlocks quake; lunge/sweep exist from phase 1 so the
     neutral game has a gap-closer and a wide punish. */
  sovereign: {
    lunge: LUNGE({
      damage: 26, windup: 0.78, active: 0.18, recover: 0.85,
      range: 4.8, arc: 0.6, lungeSpeed: 11,
    }),
    sweep: SWEEP({
      damage: 22, windup: 0.66, active: 0.3, recover: 0.78,
      range: 4.4, arc: 2.4,
    }),
    quake: QUAKE({
      damage: 34, windup: 1.2, active: 0.18, recover: 1.25,
      range: 6.4, arc: Math.PI, shock: 6.4, phase: 2,
    }),
  },

  /* THE FROSTBOUND COLOSSUS — enormous reach; its lunge is a
     shuddering charge that closes a frozen arena fast. */
  colossus: {
    lunge: LUNGE({
      damage: 34, windup: 0.85, active: 0.2, recover: 0.95,
      range: 5.6, arc: 0.7, lungeSpeed: 10,
    }),
    sweep: SWEEP({
      damage: 30, windup: 0.78, active: 0.32, recover: 0.9,
      range: 5.2, arc: 2.5,
    }),
    quake: QUAKE({
      damage: 46, windup: 1.35, active: 0.2, recover: 1.4,
      range: 7.4, arc: Math.PI, shock: 7.4, phase: 2,
    }),
  },

  /* INFERNAL HERALD — the aggressive one: short windups, the lunge
     is nearly a teleport-thrust, quake is an ash eruption. */
  herald: {
    lunge: LUNGE({
      damage: 32, windup: 0.6, active: 0.16, recover: 0.7,
      range: 5.0, arc: 0.55, lungeSpeed: 14,
    }),
    sweep: SWEEP({
      damage: 26, windup: 0.55, active: 0.26, recover: 0.66,
      range: 4.6, arc: 2.6,
    }),
    quake: QUAKE({
      damage: 40, windup: 1.0, active: 0.18, recover: 1.1,
      range: 6.6, arc: Math.PI, shock: 6.6, phase: 2,
    }),
  },
};
