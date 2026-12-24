/* ============================================================
   CommitQuest — the core progression loop of THE LAST COMMIT.
   The Entities' power is anchored to six Orbs sunk into the
   land, each held by a corrupted champion in its own sealed
   arena. Slaying a champion reveals its Orb:

     1. Orb of Withering      (Malikor, SW Crypts)       -> +40 Max HP
     2. Orb of Cinders        (Valkyr, SE Megaliths)     -> Blade awakened with spectral flame
     3. Orb of Chains         (Cursed Executioner, NW)   -> +40 Max Stamina & Master Guard
     4. Orb of the Deep Grave (Grave Warden, NE)         -> +30 Max HP & Stamina
     5. Orb of Winter Steel   (Frostbound Colossus, W)   -> +35 Max Stamina
     6. Orb of Ashen Fire     (Infernal Herald, E)       -> +35 Max HP

   Claiming all 6 unanchors the Entities and opens the Sanctum
   Fog Gate — the Tarnished's path to THE HOLLOW SOVEREIGN.

   Perk VALUES live in progression/perks.js; this class owns the
   three per-frame systems that deliver them (see update()):
     • _applyPerks()   — re-states level+orb caps every frame, so
                        Engine's stat passes can never clobber a
                        rune reward, and mutates the CONFIG fields
                        Player/HUD read live (estus, heal, regen).
     • _updateStake()  — the bloodstake: a death banks your runes
                        where you fell; walk back to claim them,
                        die again and they are gone for good.
     • _updateShards() — two Estus Flask Shards hidden past the
                        far-ridge passes (+1 flask charge each).
   ============================================================ */

import {
  MeshBuilder,
  PointLight,
  TransformNode,
  Vector3,
} from '@babylonjs/core';
import { CONFIG, PlayerState } from '../config.js';
import { standardMat, unlitMat, hexToColor3, canvasTexture } from '../core/babylonKit.js';
import { Progress } from './Progress.js';
import {
  ORB_PERKS, FLASK_SHARDS, EXPLORATION_RELICS, BASE, HEAL_PCT, perkTotals, relicTotals,
} from '../progression/perks.js';

/* Bloodstake pickup radius (metres) — slightly wider than the orb
   2.2 so a frantic run-back claims it without pixel hunting. */
const STAKE_PICKUP_R = 2.6;

/** Guardian anchor (or a safe default) so orbs follow the world layout. */
function guardianPos(id, fallback) {
  const g = CONFIG.guardians.find((k) => k.id === id);
  return g ? { x: g.x, z: g.z } : fallback;
}

/** Tileable soft-mist canvas for the sanctum fog gate (procedural only). */
function createMistCanvas() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);
  // Soft blobs drawn 3×3-wrapped so the mist scrolls without seams.
  for (let i = 0; i < 16; i += 1) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const r = 26 + Math.random() * 52;
    const a = 0.10 + Math.random() * 0.16;
    for (const ox of [-256, 0, 256]) {
      for (const oy of [-256, 0, 256]) {
        const grad = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        grad.addColorStop(0, `rgba(255,255,255,${a})`);
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
  }
  return c;
}

export class CommitQuest {
  constructor(scene, colliders, hooks = {}) {
    this.scene = scene;
    this.colliders = colliders;
    this.hooks = hooks; // { onCollect, onGateUnsealed }

    this.commits = [
      {
        id: 'genesis',
        guardian: 'malikor',
        name: 'Orb of Withering',
        perk: ORB_PERKS.genesis.label,
        pos: { ...guardianPos('malikor', { x: -84, z: 58 }), y: 1.1 },
        color: 0xffaa33,
        collected: false,
        guarded: true,
      },
      {
        id: 'refactor',
        guardian: 'valkyr',
        name: 'Orb of Cinders',
        perk: ORB_PERKS.refactor.label,
        pos: { ...guardianPos('valkyr', { x: 84, z: 58 }), y: 1.1 },
        color: 0x38bdf8,
        collected: false,
        guarded: true,
      },
      {
        id: 'merge',
        guardian: 'executioner',
        name: 'Orb of Chains',
        perk: ORB_PERKS.merge.label,
        pos: { ...guardianPos('executioner', { x: -84, z: -62 }), y: 1.1 },
        color: 0x4ade80,
        collected: false,
        guarded: true,
      },
      {
        id: 'hotfix',
        guardian: 'warden',
        name: 'Orb of the Deep Grave',
        perk: ORB_PERKS.hotfix.label,
        pos: { ...guardianPos('warden', { x: 84, z: -62 }), y: 1.1 },
        color: 0xf472b6,
        collected: false,
        guarded: true,
      },
      {
        id: 'rebase',
        guardian: 'colossus',
        name: 'Orb of Winter Steel',
        perk: ORB_PERKS.rebase.label,
        pos: { ...guardianPos('colossus', { x: -176, z: -8 }), y: 1.1 },
        color: 0x93c5fd,
        collected: false,
        guarded: true,
      },
      {
        id: 'rollback',
        guardian: 'herald',
        name: 'Orb of Ashen Fire',
        perk: ORB_PERKS.rollback.label,
        pos: { ...guardianPos('herald', { x: 176, z: -8 }), y: 1.1 },
        color: 0xff7a45,
        collected: false,
        guarded: true,
      },
    ];

    this.relicMeshes = [];
    this._t = 0;
    this.unsealed = false;

    /* ---- Progression state (agent:ashen-prog) ----
       _totals  — rolled-up orb perks (progression/perks.js), rebuilt by
                  _recomputeTotals() on collect and on syncProgress.
       _stakeArmed — re-armed whenever the player LEAVES the dead state,
                  so each death drops exactly one bloodstake. */
    this._totals = perkTotals([]);
    this._stakeArmed = false;
    this._stakeT = 0;
    this._shards = [];   // { id, x, z, group, collected }
    this._relics = [];   // { id, x, z, group, collected } — Exploration Relics
    this._relicBonus = relicTotals([]);
    this._stakeMesh = null;

    // Build the 3 glowing floating runic relics
    this.commits.forEach((c) => {
      const group = new TransformNode(`orb_${c.id}`, scene);
      group.position.set(c.pos.x, c.pos.y, c.pos.z);

      const mat = standardMat(scene, {
        name: `orb_${c.id}_mat`,
        color: 0x111624,
        emissive: c.color,
        emissiveI: 1.4,
        roughness: 0.3,
        metalness: 0.8,
      });
      mat.maxSimultaneousLights = 6;

      // Runic Octahedron crystal
      const crystal = MeshBuilder.CreatePolyhedron(`orbCrystal_${c.id}`, { type: 1, size: 0.55 }, scene);
      crystal.material = mat;
      crystal.convertToFlatShadedMesh(); // faceted rune look
      crystal.scaling.set(0.8, 1.3, 0.8);
      crystal.parent = group;

      // Orbital halo ring (torus already lies flat in XZ, like the flattened
      // Three ring; same 0.85..0.98 band via mid-diameter/thickness)
      const ring = MeshBuilder.CreateTorus(`orbHalo_${c.id}`, {
        diameter: 1.83, thickness: 0.13, tessellation: 24,
      }, scene);
      ring.material = unlitMat(scene, {
        name: `orbHalo_${c.id}_mat`,
        color: c.color,
        alpha: 0.75,
        doubleSided: true,
      });
      ring.parent = group;

      // Light (one per orb — fixed budget, unchanged)
      const light = new PointLight(`orbLight_${c.id}`, new Vector3(0, 0, 0), scene);
      light.diffuse = hexToColor3(c.color);
      light.intensity = 8;
      light.range = 14;
      light.position.y = 0.2;
      light.parent = group;

      // Pedestal (scene-level in the original too — stays visible even while
      // the orb itself is hidden)
      const pedestal = MeshBuilder.CreateCylinder('pedestal', {
        diameterTop: 1.4, diameterBottom: 1.8, height: 0.8, tessellation: 8,
      }, scene);
      pedestal.material = standardMat(scene, {
        name: `pedestal_${c.id}_mat`, color: 0x252a36, roughness: 0.9,
      });
      pedestal.material.maxSimultaneousLights = 6;
      pedestal.position.set(c.pos.x, 0.4, c.pos.z);
      colliders.push({ x: c.pos.x, z: c.pos.z, r: 0.9 });

      // Diegetic sky-beacon: faint vertical shaft above uncollected Great Runes
      // so off-road exploration has a readable sightline without a minimap.
      const beacon = MeshBuilder.CreateCylinder(`orbBeacon_${c.id}`, {
        diameterTop: 0.16, diameterBottom: 0.75, height: 34, tessellation: 10,
      }, scene);
      const beaconMat = unlitMat(scene, {
        name: `orbBeacon_${c.id}_mat`,
        color: c.color,
        alpha: 0.11,
        doubleSided: true,
        fog: false,
      });
      beaconMat.alphaMode = 1; // ALPHA_ADD
      beaconMat.disableDepthWrite = true;
      beacon.material = beaconMat;
      beacon.isPickable = false;
      beacon.position.set(c.pos.x, c.pos.y + 17, c.pos.z);
      beacon.setEnabled(!c.collected);

      // Guarded orbs stay hidden until their guardian falls. setEnabled hides
      // the whole subtree (meshes check isEnabled() up the parent chain); the
      // light is toggled explicitly so Babylon re-syncs mesh light sources.
      group.setEnabled(!c.guarded);
      light.setEnabled(!c.guarded);
      this.relicMeshes.push({ group, crystal, ring, light, beacon, commit: c });
    });

    /* ---- Estus Flask Shards (agent:ashen-prog) — two off-road pickups.
       Same crystal+halo silhouette as an orb but smaller, and NO PointLight
       (the light budget is the six orb flames; emissive + the GlowLayer
       carry the beacon). No collider either: the shard floats at 1.1 m and
       is claimed by walking within 2.4 m, so a rock or gravestone leaning
       on the spot can never make it unreachable. ---- */
    FLASK_SHARDS.forEach((s) => {
      const group = new TransformNode(`shard_${s.id}`, scene);
      group.position.set(s.x, 1.1, s.z);
      const mat = standardMat(scene, {
        name: `shard_${s.id}_mat`,
        color: 0x1a1408,
        emissive: s.color,
        emissiveI: 1.5,
        roughness: 0.3,
        metalness: 0.7,
      });
      mat.maxSimultaneousLights = 6;
      const crystal = MeshBuilder.CreatePolyhedron(`shardCrystal_${s.id}`, { type: 1, size: 0.3 }, scene);
      crystal.material = mat;
      crystal.convertToFlatShadedMesh();
      crystal.scaling.set(0.7, 1.5, 0.7);
      crystal.parent = group;
      const ring = MeshBuilder.CreateTorus(`shardHalo_${s.id}`, {
        diameter: 1.0, thickness: 0.08, tessellation: 20,
      }, scene);
      ring.material = unlitMat(scene, {
        name: `shardHalo_${s.id}_mat`,
        color: s.color,
        alpha: 0.7,
        doubleSided: true,
      });
      ring.parent = group;
      const collected = Progress.hasShard(s.id);
      group.setEnabled(!collected);
      this._shards.push({ ...s, group, crystal, ring, collected });
    });

    /* ---- Exploration Relics — three off-road talismans. Same emissive
       crystal+halo silhouette as a shard (no PointLight: the light budget
       belongs to the six orb flames) and no collider, so a rock leaning on
       the spot can never make one unreachable. ---- */
    EXPLORATION_RELICS.forEach((r) => {
      const group = new TransformNode(`relic_${r.id}`, scene);
      group.position.set(r.x, 1.1, r.z);
      const mat = standardMat(scene, {
        name: `relic_${r.id}_mat`,
        color: 0x10131c,
        emissive: r.color,
        emissiveI: 1.5,
        roughness: 0.3,
        metalness: 0.75,
      });
      mat.maxSimultaneousLights = 6;
      const crystal = MeshBuilder.CreatePolyhedron(`relicCrystal_${r.id}`, { type: 1, size: 0.34 }, scene);
      crystal.material = mat;
      crystal.convertToFlatShadedMesh();
      crystal.scaling.set(0.85, 1.25, 0.85);
      crystal.parent = group;
      const ring = MeshBuilder.CreateTorus(`relicHalo_${r.id}`, {
        diameter: 1.15, thickness: 0.09, tessellation: 20,
      }, scene);
      ring.material = unlitMat(scene, {
        name: `relicHalo_${r.id}_mat`,
        color: r.color,
        alpha: 0.72,
        doubleSided: true,
      });
      ring.parent = group;
      group.setEnabled(!Progress.hasRelic(r.id));
      this._relics.push({ ...r, group, crystal, ring, collected: Progress.hasRelic(r.id) });
    });

    /* ---- Bloodstake marker (agent:ashen-prog) — built hidden; shown and
       repositioned by _syncStakeMesh() whenever Progress.stake exists.
       Emissive-only like the shards (no extra light in the budget). ---- */
    this._stakeMesh = this._buildStakeMesh(scene);
    this._syncStakeMesh();

    // Grand Gothic Ethereal Fog Gate (Archway sealing the final sanctum)
    const gateZ = CONFIG.boss.sanctumGateZ;
    this.fogGateMat = unlitMat(scene, {
      name: 'fogGate',
      color: 0xd8e4f8,
      alpha: 0.38,
      doubleSided: true,
    });
    this.fogGateMat.disableDepthWrite = true;
    // Slowly drifting mist — a tileable swirl canvas scrolled via UVs, so
    // the barrier reads as moving fog instead of a flat alpha sheet.
    this.fogGateMat.diffuseTexture = canvasTexture(createMistCanvas(), { alpha: true });
    this.fogGateMat.diffuseTexture.uScale = 1.7;
    this.fogGateMat.diffuseTexture.vScale = 1.4;
    this.fogGateMesh = MeshBuilder.CreatePlane('fogGate', { width: 16.0, height: 13.0 }, scene);
    this.fogGateMesh.material = this.fogGateMat;
    this.fogGateMesh.position.set(0, 6.5, gateZ);

    // Gate physical barrier collider
    this.gateCollider = { x: 0, z: gateZ, r: 8.5 };
    colliders.push(this.gateCollider);
  }

  get collectedCount() {
    return this.commits.filter((c) => c.collected).length;
  }

  /** Reveal the orb guarded by a fallen guardian, so the player can claim it. */
  revealGuarded(guardianId) {
    const c = this.commits.find((k) => k.guardian === guardianId && k.guarded);
    if (!c) return null;
    c.guarded = false;
    const rm = this.relicMeshes.find((r) => r.commit === c);
    if (rm) {
      rm.group.setEnabled(true);
      rm.light.setEnabled(true);
    }
    return c;
  }

  update(dt, player, vfx, audio) {
    this._t += dt;
    const t = this._t;

    /* ---- Progression systems (agent:ashen-prog) — run FIRST so the
       caps and flask numbers are current before any pick-up below can
       read them. _applyPerks is idempotent and re-states absolute
       values, so it costs one comparison per field in the common
       frame and always wins over Engine's reset/level-up writes. ---- */
    this._applyPerks(player);
    this._updateStake(dt, player, vfx, audio);
    this._updateShards(dt, player, vfx, audio);
    this._updateRelics(dt, player, vfx, audio);

    // Animate floating relics (X/Y rotation terms negate vs Three; Z stays)
    this.relicMeshes.forEach((rm, i) => {
      if (rm.commit.collected || rm.commit.guarded) return;

      rm.group.position.y = rm.commit.pos.y + Math.sin(t * 2.2 + i * 1.5) * 0.18;
      rm.crystal.rotation.y -= dt * 1.4;
      rm.crystal.rotation.x = -(Math.sin(t + i) * 0.15);
      // Torus spins about its Y normal (the Three ring's z-spin was around
      // its own normal axis and invisible on the symmetric ring).
      rm.ring.rotation.y += dt * 0.9;
      rm.ring.rotation.x = -Math.sin(t * 1.8 + i) * 0.2; // flat anchor is 0 for a torus

      // Check player proximity collection
      const dx = player.position.x - rm.commit.pos.x;
      const dz = player.position.z - rm.commit.pos.z;
      const dist = Math.hypot(dx, dz);

      if (dist < 2.2) {
        rm.commit.collected = true;
        Progress.collectOrb(rm.commit.id);   // persist across reload
        rm.group.setEnabled(false); // was scene.remove(rm.group)
        rm.light.setEnabled(false);
        rm.beacon?.setEnabled(false);
        vfx?.spawnShieldSparks(player.position, true);
        audio?.commitPickup();

        /* Apply the rune's perk — permanent caps/flags flow through
           _applyPerks() (re-stated every frame), and the instant
           payload tops the stat the rune raises so the reward lands
           even mid-run. Replacing the old one-shot block that wrote
           magic numbers into health/stamina caps Engine later
           overwrote on the next reset. */
        this._recomputeTotals();
        this._applyPerks(player); // caps, flags AND the flask top-up if the perk deepens it
        const perk = ORB_PERKS[rm.commit.id] || {};
        if (perk.hp) player.health = Math.min(player.maxHealth, player.health + perk.hp);
        if (perk.stamina) player.stamina = Math.min(player.maxStamina, player.stamina + perk.stamina);

        this.hooks.onCollect?.(rm.commit, this.collectedCount, this.commits.length);

        // Check if all orbs are recovered (dynamic — 6 with the expansion)
        if (this.collectedCount === this.commits.length && !this.unsealed) {
          this.unsealed = true;
          this.unsealGate(vfx, audio);
        }
      }
    });

    // Animate Fog Gate shimmering mist — wisps drift sideways and rise
    // (UV scroll on the tileable swirl) while the barrier breathes.
    if (this.fogGateMat.diffuseTexture) {
      this.fogGateMat.diffuseTexture.uOffset = (t * 0.018) % 1;
      this.fogGateMat.diffuseTexture.vOffset = (t * 0.011) % 1;
    }
    if (!this.unsealed) {
      this.fogGateMat.alpha = 0.32 + Math.sin(t * 2.5) * 0.08;
    }
  }

  /* ============================================================
     PERKS — level + orb stat reconciliation (agent:ashen-prog)

     Engine._applyProgressStats() rewrites maxHealth/maxStamina/
     attackBonus from CONFIG + level on every reset() and level-up,
     which used to erase any permanent rune bonus the moment you
     rested. This pass runs AFTER it every frame (quest.update sits
     later in the Engine loop than any stat write) and restates the
     absolute values: level package + orb package from perks.js.

     The CONFIG fields Player reads LIVE every call (estus charges,
     heal amount, stamina regen) are mutated here instead — idempotent
     guarded writes, so Player/HUD/Engine all follow without edits.
     ============================================================ */

  _recomputeTotals() {
    this._totals = perkTotals(this.commits.filter((c) => c.collected).map((c) => c.id));
    this._relicBonus = relicTotals(Progress.relicIds);
  }

  /** Exploration-relic bonus bag — Engine reads it for rune income / kill heals. */
  get relicBonus() { return this._relicBonus; }

  _applyPerks(player) {
    if (!player) return;
    const t = this._totals;
    const lv = Math.max(1, Progress.level) - 1;
    const r = CONFIG.runes;

    // ---- Caps: the Engine's level package + the rune package ----
    const maxHp = BASE.maxHealth + lv * r.healthPerLevel + t.hp;
    if (player.maxHealth !== maxHp) {
      player.maxHealth = maxHp;
      if (player.health > maxHp) player.health = maxHp; // never heal past the new line
    }
    const rel = this._relicBonus;
    const maxSt = BASE.maxStamina + lv * r.staminaPerLevel + t.stamina + rel.stamina;
    if (player.maxStamina !== maxSt) {
      player.maxStamina = maxSt;
      if (player.stamina > maxSt) player.stamina = maxSt;
    }
    const atk = lv * r.attackPerLevel; // flat damage rides the flame blade instead
    if (player.attackBonus !== atk) player.attackBonus = atk;

    // ---- Behaviour flags (Player reads them per swing / per block) ----
    player.hasFlameBlade = t.flameBlade;
    player.hasMasterGuard = t.masterGuard;

    // ---- Live config: flask depth, heal size, breath rate ----
    const charges = BASE.healCharges + t.estus + Progress.shardCount;
    if (CONFIG.player.heal.maxCharges !== charges) {
      const was = CONFIG.player.heal.maxCharges;
      CONFIG.player.heal.maxCharges = charges;
      // A deeper flask hands you the NEW capacity as usable charges —
      // +1 per orb/shard found, and a full-depth reload tops up to the
      // saved depth instead of stranding you at the shipped 3. A New
      // Game wipe clamps the carried count down to the reverted depth.
      player.estusCharges = Math.min(charges, player.estusCharges + Math.max(0, charges - was));
    }
    // Estus scales with the pool it covers (45% — exactly the shipped
    // 45 at the 100 HP baseline), so a level-20 knight's flask still
    // means something against level-scaled damage.
    const healAmt = Math.max(BASE.healAmount, Math.round(player.maxHealth * HEAL_PCT));
    if (CONFIG.player.heal.amount !== healAmt) CONFIG.player.heal.amount = healAmt;
    const regen = Math.round(BASE.staminaRegen * t.regen * rel.regen);
    if (CONFIG.player.staminaRegen !== regen) CONFIG.player.staminaRegen = regen;
  }

  /* ============================================================
     BLOODSTAKE — souls-style rune drop (agent:ashen-prog)

     First frame of the DEAD state: bank every held rune at the death
     spot and zero the purse. Walking back within 2.6 m restores them
     (VFX + jingle); dying AGAIN — even broke — erases the old stake,
     so the recovery run is a one-shot. The stake persists in the save
     and the marker re-appears after any reload or respawn, because
     Progress is the source of truth and the mesh only mirrors it.
     ============================================================ */

  _updateStake(dt, player, vfx, audio) {
    const dead = player.state === PlayerState.DEAD;

    // ---- Drop (once per death; re-armed the frame you are alive again)
    if (dead && !this._stakeArmed) {
      this._stakeArmed = true;
      Progress.setStake(Progress.runes > 0
        ? { x: player.position.x, z: player.position.z, runes: Progress.runes }
        : null);            // a broke death still ERASES the previous stake
      Progress.setRunes(0); // the HUD polls getHudState, no event needed
      this._syncStakeMesh();
    } else if (!dead) {
      this._stakeArmed = false;
    }

    // ---- Recover ----
    const stake = Progress.stake;
    if (stake && !dead) {
      const d = Math.hypot(player.position.x - stake.x, player.position.z - stake.z);
      if (d < STAKE_PICKUP_R) {
        Progress.setRunes(Progress.runes + stake.runes);
        Progress.clearStake();
        this._syncStakeMesh();
        vfx?.spawnShieldSparks(player.position, true);
        audio?.commitPickup(); // same reward jingle as a rune pickup
      }
    }

    // ---- Marker idle: slow bob + spin so it reads from a distance ----
    if (this._stakeMesh && this._stakeMesh.isEnabled()) {
      this._stakeT += dt;
      const st = Progress.stake;
      if (st) this._stakeMesh.position.y = 1.0 + Math.sin(this._stakeT * 2.4) * 0.14;
      const crystal = this._stakeMesh.getChildMeshes()[0];
      if (crystal) crystal.rotation.y -= dt * 1.1;
    }
  }

  /** Mirror Progress.stake into the marker (hidden when there is none). */
  _syncStakeMesh() {
    if (!this._stakeMesh) return;
    const stake = Progress.stake;
    this._stakeMesh.setEnabled(Boolean(stake));
    if (stake) this._stakeMesh.position.set(stake.x, 1.0, stake.z);
  }

  /** Amber crystal + halo — the stake beacon (no PointLight budget). */
  _buildStakeMesh(scene) {
    const group = new TransformNode('bloodstake', scene);
    group.setEnabled(false);
    const mat = standardMat(scene, {
      name: 'bloodstake_mat',
      color: 0x180d04,
      emissive: 0xffa42a,
      emissiveI: 1.6,
      roughness: 0.35,
      metalness: 0.6,
    });
    mat.maxSimultaneousLights = 6;
    const crystal = MeshBuilder.CreatePolyhedron('bloodstakeCrystal', { type: 1, size: 0.34 }, scene);
    crystal.material = mat;
    crystal.convertToFlatShadedMesh();
    crystal.scaling.set(0.7, 1.6, 0.7);
    crystal.parent = group;
    const ring = MeshBuilder.CreateTorus('bloodstakeHalo', {
      diameter: 1.2, thickness: 0.09, tessellation: 20,
    }, scene);
    ring.material = unlitMat(scene, {
      name: 'bloodstakeHalo_mat',
      color: 0xffb84a,
      alpha: 0.75,
      doubleSided: true,
    });
    ring.parent = group;
    return group;
  }

  /* ============================================================
     ESTUS FLASK SHARDS — exploration pickups (agent:ashen-prog)
     Proximity claim like an orb; grants +1 flask charge for the run
     (Progress.shards persists, _applyPerks deepens the flask the
     next frame). Reuses the commitCollected event for the toast —
     count/total ride the SHARD tally so the banner reads 1/2, 2/2.
     ============================================================ */

  _updateShards(dt, player, vfx, audio) {
    const dead = player.state === PlayerState.DEAD;
    for (const s of this._shards) {
      if (s.collected) continue;
      // idle spin — cheap, only unclaimed shards animate
      s.crystal.rotation.y -= dt * 1.6;
      s.ring.rotation.y += dt * 0.8;
      if (dead) continue;
      const d = Math.hypot(player.position.x - s.x, player.position.z - s.z);
      if (d >= 2.4) continue;

      s.collected = true;
      Progress.collectShard(s.id);
      s.group.setEnabled(false);
      this._recomputeTotals();
      this._applyPerks(player); // deepens the flask AND tops the new charge up
      vfx?.spawnShieldSparks(player.position, true);
      audio?.commitPickup();
      this.hooks.onCollect?.(
        { id: s.id, name: s.name, perk: `${s.perk} (${Progress.shardCount}/${FLASK_SHARDS.length})` },
        Progress.shardCount,
        FLASK_SHARDS.length
      );
    }
  }

  /* ============================================================
     EXPLORATION RELICS — off-road talismans. Proximity claim like a
     shard; the bonus bag (stamina / regen / healOnKill / runeMult) is
     re-rolled by _recomputeTotals() and applied by _applyPerks() plus
     the Engine's kill reward. Persisted in Progress.relics.
     ============================================================ */

  _updateRelics(dt, player, vfx, audio) {
    const dead = player.state === PlayerState.DEAD;
    for (const r of this._relics) {
      if (r.collected) continue;
      r.crystal.rotation.y -= dt * 1.3;
      r.ring.rotation.y += dt * 0.7;
      r.ring.rotation.x = -Math.sin(this._t * 1.7 + r.x) * 0.22;
      if (dead) continue;
      const d = Math.hypot(player.position.x - r.x, player.position.z - r.z);
      if (d >= 2.4) continue;

      r.collected = true;
      Progress.collectRelic(r.id);
      r.group.setEnabled(false);
      this._recomputeTotals();
      this._applyPerks(player);
      // Top up the stat the relic raises so the reward lands mid-run.
      if (r.stamina) player.stamina = Math.min(player.maxStamina, player.stamina + r.stamina);
      vfx?.spawnShieldSparks(player.position, true);
      audio?.commitPickup();
      this.hooks.onCollect?.(
        { id: r.id, name: r.name, perk: `${r.perk} (${Progress.relicCount}/${EXPLORATION_RELICS.length})` },
        Progress.relicCount,
        EXPLORATION_RELICS.length
      );
    }
  }

  unsealGate(vfx, audio) {
    // Remove collider
    const idx = this.colliders.indexOf(this.gateCollider);
    if (idx !== -1) this.colliders.splice(idx, 1);

    // Dissipate fog gate
    this.fogGateMesh.isVisible = false;
    vfx?.spawnShockwave(new Vector3(0, 0, CONFIG.boss.sanctumGateZ), 14, 1.2);
    this.hooks.onGateUnsealed?.();
  }

  /** Close the fog gate behind the player when boss fight starts */
  lockSanctumBehindPlayer() {
    this.fogGateMesh.isVisible = true;
    this.fogGateMat.diffuseColor = hexToColor3(0xb8cced);
    this.fogGateMat.alpha = 0.55;
    if (!this.colliders.includes(this.gateCollider)) {
      this.colliders.push(this.gateCollider);
    }
  }

  /** Re-derive every orb's state from the persistent save on load/respawn:
   *  collected orbs stay collected, orbs whose guardian is slain are revealed
   *  (so you can still claim a boss's orb after dying), the rest stay guarded.
   *  Replaces a full reset so a slain guardian's orb doesn't re-hide. */
  syncProgress() {
    let collected = 0;
    this.commits.forEach((c) => {
      const hasOrb = Progress.hasOrb(c.id);
      const guardianDown = c.guardian ? Progress.isDefeated(c.guardian) : false;
      c.collected = hasOrb;
      c.guarded = !hasOrb && !guardianDown;
      if (hasOrb) collected += 1;
    });
    this.relicMeshes.forEach((rm) => {
      rm.group.setEnabled(!rm.commit.guarded);
      rm.light.setEnabled(!rm.commit.guarded);
    });
    if (collected === this.commits.length) {
      this.unsealed = true;
      this.fogGateMesh.isVisible = false;
      const idx = this.colliders.indexOf(this.gateCollider);
      if (idx !== -1) this.colliders.splice(idx, 1);
    } else {
      this.unsealed = false;
      this.fogGateMesh.isVisible = true;
      if (!this.colliders.includes(this.gateCollider)) this.colliders.push(this.gateCollider);
    }

    /* Progression sync (agent:ashen-prog): re-roll the perk totals from
       the just-loaded save and mirror the shard/bloodstake markers.
       Runs on every enterGame — including New Game right after
       Progress.reset() — so a wipe also reverts flask depth, flags and
       breath rate on the next _applyPerks frame, and a reload with a
       stake in the save puts the beacon back on the ground. */
    this._recomputeTotals();
    this._shards.forEach((s) => {
      s.collected = Progress.hasShard(s.id);
      s.group.setEnabled(!s.collected);
    });
    this._relics.forEach((r) => {
      r.collected = Progress.hasRelic(r.id);
      r.group.setEnabled(!r.collected);
    });
    this._syncStakeMesh();
    this._stakeArmed = false; // the respawned knight is alive: next death drops anew
  }

  reset() {
    this.commits.forEach((c) => {
      c.collected = false;
      c.guarded = true;   // every orb goes back under its fallen-again guardian
    });
    this.relicMeshes.forEach((rm) => {
      // Guarded orbs go back into hiding until their guardian falls again.
      rm.group.setEnabled(!rm.commit.guarded);
      rm.light.setEnabled(!rm.commit.guarded);
      rm.beacon?.setEnabled(!rm.commit.collected);
    });
    this.unsealed = false;
    this.fogGateMesh.isVisible = true;
    this.fogGateMat.diffuseColor = hexToColor3(0xd8e4f8);
    this.fogGateMat.alpha = 0.38;
    if (!this.colliders.includes(this.gateCollider)) {
      this.colliders.push(this.gateCollider);
    }
    // Progression state unwinds with the orbs (agent:ashen-prog)
    this._recomputeTotals();
    this._relics.forEach((r) => {
      r.collected = Progress.hasRelic(r.id);
      r.group.setEnabled(!r.collected);
    });
    this._stakeArmed = false;
  }

  dispose() {
    this.relicMeshes.forEach((rm) => {
      rm.group.dispose(false, true); // meshes + materials + textures
    });
    this.relicMeshes = [];
    // Progression meshes (agent:ashen-prog) — same full-dispose rule
    this._shards.forEach((s) => s.group.dispose(false, true));
    this._shards = [];
    this._relics.forEach((r) => r.group.dispose(false, true));
    this._relics = [];
    this._stakeMesh?.dispose(false, true);
    this._stakeMesh = null;
    this.fogGateMesh.dispose(false, true);
  }
}
