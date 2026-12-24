# Gameplay — THE LAST COMMIT

Lore, bosses, mechanics, and progression. Tunable numbers live in
`src/game/config.js`; this document is the human-readable overview.

## Prologue

> This was a great world, once.
> Then the sky split — and the Entities came. Without number. Without end.
> The dead clawed free of their graves. The living wore the infection like a second skin.
> Even the kingdom's lords fell to the corruption — their Great Runes wrenched loose and scattered across the fallen land.
> You are the Tarnished — last of the unbound.
> Defeat the fallen. Claim their Great Runes. And you shall become the Lord.

## Bosses

Six corrupted champions hold the Great Runes, plus the Sovereign at the end:

1. **Malikor, The Corrupted Vanguard** — SW Crypts, Spiked War-Mace, 260 HP.
   Orb of Withering → **+40 Max HP**.
2. **Valkyr, The Ashen Weaver** — SE Megaliths, Twin Scythes, 280 HP.
   Orb of Cinders → **Blade awakened (×1.5 damage)**. Teleports beside prey at range.
3. **Cursed Executioner** — NW, arena mini-boss. Orb of Chains →
   **+40 Max Stamina & Master Guard** (0.32 s parry window, 92% block absorb).
4. **Grave Warden** — NE, arena mini-boss. Orb of the Deep Grave →
   **+30 Max HP & Stamina**.
5. **The Frostbound Colossus** — outer belt W, 540 HP. Orb of Winter Steel →
   **+35 Max Stamina & Estus Flask +1**.
6. **Infernal Herald** — outer belt E, 470 HP. Orb of Ashen Fire →
   **+35 Max HP & Stamina Regen +15%**.
7. **THE HOLLOW SOVEREIGN** (final) — northern sanctum, 420 HP, two
   deterministic phases (phase 2 at 50% HP: +35% speed, spin attack).

**All six orbs** unseal the Sanctum Fog Gate — not just the first two
champions. The Sovereign is tethered to `z <= sanctumGateZ - 4`
(`z <= -116`); the fog gate seals the entrance once the fight begins.

## The Commit Quest (Great Runes)

Lost Commits are scattered across the realm; each is held by a guardian and
revealed only when its guardian falls. Collecting one applies a **permanent**
perk (values in `src/game/progression/perks.js`): stat bonuses are re-stated
every frame from `level package + orb package`, so resting, respawning or
leveling up can never erase a rune reward. When every Great Rune is yours,
the Sanctum fog gate opens.

| Orb | Guardian | Perk |
|---|---|---|
| Withering | Malikor | +40 Max HP |
| Cinders | Valkyr | Blade awakened — ×1.5 damage |
| Chains | Cursed Executioner | +40 Max Stamina & Master Guard |
| Deep Grave | Grave Warden | +30 Max HP & Stamina |
| Winter Steel | Frostbound Colossus | +35 Max Stamina & Estus +1 |
| Ashen Fire | Infernal Herald | +35 Max HP & Stamina Regen +15% |

## Death & the bloodstake (death-loss)

Dying **banks every held rune where you fell** — the purse empties and an
amber bloodstake marker appears at the death spot (persisted in the save).
Walk back within 2.6 m to reclaim them. Dying again — even with an empty
purse — **erases the old stake**: recovery is a one-shot run back, exactly
like a souls game. The marker survives reloads and respawns.

## Estus & exploration

- The flask starts with **3 charges** and heals **45% of max HP** (45 at the
  100 HP baseline), so it never falls off as the health pool grows.
- Each flask upgrade deepens it permanently: **Rebase** (+1) and **two hidden
  Estus Flask Shards** in the far-ridge passes — one north past the ridge gap
  at `(52, -270)`, one outer-side of the SE ridge at `(292, 140)` — each +1
  for the run. Shards persist in `ashen-realm-progress-v1`.
- A sip takes 0.55 s: healing in a guardian's face is punished (bosses aggro
  on estus), never free.
- **Exploration Relics** — three off-road talismans persisted in
  `Progress.relics`: Poise Talisman `(-116, 72)` (+25 max stamina, +20% stamina
  regen), Ashen Ring `(118, -76)` (+15 HP per kill), Rune-Seeker Charm
  `(-148, -158)` (+25% runes). Uncollected Great Runes also throw a faint
  sky-beacon so off-road exploration has a sightline without a minimap.

## Checkpoints

Every rest point is a short walk from its fight (verified worst case: the
Sovereign, 38 m / 7 s from the sanctum-approach fire; every guardian arena
checkpoint sits 14 m from the ring):

- Main bonfire at the rise `(0, 146)` — spawn.
- Wayfires: south road `(0, 112)`, plaza south `(0, 44)`, plaza west
  `(-44, 6)`, plaza east `(44, 6)`, north road `(0, -44)`, sanctum approach
  `(0, -108)`, belt west `(-130, -34)`, belt east `(130, -34)`, far valleys
  `(258, 120)`, `(-258, 120)`, far north `(6, -254)`.
- Each guardian arena lights a checkpoint fire at `g.z + 14` — outside the
  10.8 m seal ring, so you respawn outside the fight.
- 19 pilgrim-road husks are spaced >13 m from any arena, >18 m from spawn
  and >10 m from every fire — resting never drops you into aggro.

## Combat

- **3-hit combo (left click)** — slash R→L, back-slash L→R, lunging power thrust.
  Candidates are distance-sorted; light attacks hit only the single closest
  target in the strike cone.
- **Guard & parry (right click)** — hold to block (85% damage deflection, stamina
  drain, metallic clang and sparks); the window is measured from the shield
  **press** (0.22s, widened to 0.32s by Master Guard) — tap within it to parry
  (100% negation, golden chime, attacker staggers ~1.5s).
- **Dodge roll (`Shift` / `C`)** — i-frames for 0.26s, plus a 0.35s post-hit grace.
- **Jump (`Space`)** — real vertical velocity (8.2 m/s) with gravity; attack
  mid-air for a plunge.
- **Heavy leaping slam (`Q` / middle click)**.
- **Weapon Art — Ashen Lunge (`Shift + Q`)** — a long flame sweep that cleaves
  up to 3 foes and breaks a shielded brute's guard.
- **Shielded brutes** deflect frontal light hits while they are poised (chasing
  or cooling down) — break through with a heavy, a Weapon Art, a backstab, or
  by flanking.
- **Delayed heavies** — roughly one husk swing in four holds its windup longer
  and hits 20% harder, so a telegraph's length is part of the read.
- **Lock-on (`Tab`)** with orbit camera and over-the-shoulder framing; the
  reticle turns red and spins faster while a riposte/backstab opening is live.

### Touch controls

On a phone or tablet the same actions appear as an on-screen pad: a left
analog stick for movement, a drag on the right side for the camera, and
buttons for attack, roll, guard (hold), heavy (hold to charge), weapon art,
jump, sprint (hold), heal, lock-on, interact, kindle and mount. Every button
feeds the same input buffer and hold-state the keyboard uses, so timing,
parry windows, charge holds and guard breaks behave identically.

## Rest & progression

- **Bonfires** restore health and Estus on proximity; press `Y` nearby to kindle
  a checkpoint (respawn point).
- Sitting opens the level-up menu; runes are spent to raise level (HP +24,
  stamina +14, attack +5 per level).
- **Level curve** (retuned for the new combat pass): `60 + (level-1) × 45` —
  the first ten levels cost 2,160 runes total (≈135 husk kills at 16 runes,
  or 5 guardian kills at 440), while level 20→21 runs 915 and level 30→31
  1,365, so early levels arrive fast and late levels keep their weight.
  Income: husk 16, orb-warden 180, guardian 440, Sovereign 1,200.
- **Enemy threat scales with your level** (HP ×1.14/level, damage ×1.18/level,
  capped ×5) — trimmed from the old 0.16/0.22 so leveling faster no longer
  silently raises a zone's difficulty. Boss HP uses the gentler ×1.10.
- **The horse** (`H`): summons the spectral steed beneath you — 16.5 m/s
  gallop (sprint is 8.2). It refuses to be called mid-swing, mid-stagger,
  mid-sip or dead, with an empty breath bar, inside a sealed guardian ring,
  or past the sanctum fog gate; attacking or healing from the saddle
  dismounts it, and a refused call costs a 1.2 s cooldown. The steed is the
  way across the outer belt — the far valleys are 400–500 m hops.
- Settings persist in `ashen-realm-settings`; progress in
  `ashen-realm-progress-v1` (orbs, level, runes, bloodstake, flask shards).

## Look & feel

Runtime procedural stone textures, midnight sky (`0x0c1424`), silver moonlight
(intensity 3.2), warm braziers, fog density `0.007`. Synthesized audio only:
drone ambience, swings, hits, roars — no audio files.
