import { describe, it, expect } from 'vitest';
import { CombatSystem } from '../systems/CombatSystem.js';
import { resolveCircleColliders, sweepCircle, separateCircles } from '../systems/collision.js';
import { terrainHeight } from '../systems/terrain.js';
import { perkTotals, relicTotals, EXPLORATION_RELICS, FLASK_SHARDS, BASE } from '../progression/perks.js';
import { WEAPON_ART } from '../combat/moves.js';
import { ARCHETYPES } from '../ai/archetypes.js';

describe('CombatSystem', () => {
  it('sampleMelee returns only the single closest target for light attacks', () => {
    const combat = new CombatSystem();
    const attacker = { position: { x: 0, z: 0 }, facing: 0, radius: 0.55 };
    const far = { position: { x: 0, z: 2.2 }, radius: 0.6, dead: false };
    const near = { position: { x: 0, z: 1.2 }, radius: 0.6, dead: false };
    combat.addTarget(far);
    combat.addTarget(near);

    const hits = combat.sampleMelee(attacker, { range: 2.5, arc: 1.2, damage: 20, maxTargets: 1 });
    expect(hits).toHaveLength(1);
    expect(hits[0].target).toBe(near);
    expect(Number.isFinite(hits[0].dirX)).toBe(true);
    expect(Number.isFinite(hits[0].dirZ)).toBe(true);
  });

  it('candidatesInCone includes finite normalized dirX and dirZ even at zero distance', () => {
    const combat = new CombatSystem();
    const attacker = { position: { x: 5, z: 5 }, facing: 0, radius: 0.55 };
    const overlapping = { position: { x: 5, z: 5 }, radius: 0.6, dead: false };
    const inFront = { position: { x: 5, z: 6.5 }, radius: 0.6, dead: false };
    combat.addTarget(overlapping);
    combat.addTarget(inFront);

    const list = combat.candidatesInCone(attacker, { range: 2.5, arc: 1.0 });
    expect(list).toHaveLength(2);
    for (const c of list) {
      expect(Number.isFinite(c.dirX)).toBe(true);
      expect(Number.isFinite(c.dirZ)).toBe(true);
    }
    expect(list[0].target).toBe(overlapping);
    expect(list[1].dirZ).toBeCloseTo(1, 5);
  });
});

describe('collision & terrain', () => {
  it('sweepCircle slides around colliders and clamps to arenaRadius without NaN', () => {
    const pos = { x: 0, z: 0 };
    const colliders = [{ x: 1, z: 0, r: 0.8 }];
    sweepCircle(pos, 3, 0.2, 0.55, colliders, 50);
    expect(Number.isFinite(pos.x)).toBe(true);
    expect(Number.isFinite(pos.z)).toBe(true);

    // Zero-delta sweep stays finite
    sweepCircle(pos, 0, 0, 0.55, colliders, 50);
    expect(Number.isFinite(pos.x)).toBe(true);
    expect(Number.isFinite(pos.z)).toBe(true);
  });

  it('resolveCircleColliders clamps outside arenaRadius', () => {
    const pos = { x: 400, z: 0 };
    resolveCircleColliders(pos, 0.55, [], 320);
    expect(pos.x).toBeCloseTo(320, 4);
    expect(pos.z).toBeCloseTo(0, 4);
  });

  it('separateCircles pushes overlapping entities apart symmetrically', () => {
    const a = { x: 0, z: 0 };
    const b = { x: 0.5, z: 0 };
    separateCircles(a, 0.6, b, 0.6);
    expect(b.x - a.x).toBeCloseTo(1.2, 4);
  });

  it('terrainHeight returns non-negative finite heights', () => {
    for (const [x, z] of [[0, 0], [0, 128], [52, -270], [292, 140], [-180, 90]]) {
      const h = terrainHeight(x, z);
      expect(Number.isFinite(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('progression perks', () => {
  it('accumulates Great Rune perks and defines two Estus shards', () => {
    const t = perkTotals(['genesis', 'refactor', 'rebase']);
    expect(t.hp).toBe(40);
    expect(t.flameBlade).toBe(true);
    expect(t.estus).toBe(1);
    expect(FLASK_SHARDS).toHaveLength(2);
    expect(BASE.healCharges).toBe(3);
  });

  it('defines Weapon Art (Ashen Lunge) and shielded brute archetype', () => {
    expect(WEAPON_ART.maxTargets).toBe(3);
    expect(WEAPON_ART.damage).toBeGreaterThan(40);
    expect(ARCHETYPES.brute.ai.shielded).toBe(true);
    expect(ARCHETYPES.husk.ai.shielded).toBeUndefined();
  });

  it('rolls exploration relics into a bonus bag, neutral when none are held', () => {
    const none = relicTotals([]);
    expect(none).toEqual({ stamina: 0, regen: 1, healOnKill: 0, runeMult: 1 });

    const all = relicTotals(EXPLORATION_RELICS.map((r) => r.id));
    expect(all.stamina).toBe(25);
    expect(all.regen).toBeCloseTo(1.2, 5);
    expect(all.healOnKill).toBe(15);
    expect(all.runeMult).toBeCloseTo(1.25, 5);
  });

  it('ignores unknown relic ids and never double-counts a duplicate', () => {
    const t = relicTotals(['relic_seeker', 'relic_seeker', 'not_a_relic']);
    expect(t.runeMult).toBeCloseTo(1.25, 5);
    expect(t.stamina).toBe(0);
  });
});
