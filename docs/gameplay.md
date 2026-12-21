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

1. **Malikor, The Corrupted Vanguard** — Western Crypts, Spiked War-Mace, 260 HP.
   Grants +40 HP.
2. **Valkyr, The Ashen Weaver** — Eastern Megaliths, Twin Scythes, 280 HP.
   Grants the Sapphire Flame Blade. Teleports beside prey at range.
3. **The Final Commit, Lord of the Cathedral** — Zweihänder, 420 HP, two
   deterministic phases (flaming blade and eyes, faster, spin attack at 50% HP).

Defeating bosses 1 and 2 unseals the Cathedral Fog Gate. Boss 3 is tethered to
`z <= -28` and the shimmering fog gate seals the entrance once the fight begins.

## The Commit Quest (Great Runes)

Lost Commits are scattered across the realm; collecting them powers you up and
progressively unseals the boss fog gate. The sixth — **Orb of Ashen Fire**
(Infernal Herald) — grants +35 Max HP. When every Great Rune is yours, the
Sanctum fog gate opens.

## Combat

- **3-hit combo (left click)** — slash R→L, back-slash L→R, lunging power thrust.
  Candidates are distance-sorted; light attacks hit only the single closest
  target in the strike cone.
- **Guard & parry (right click)** — hold to block (85% damage deflection, stamina
  drain, metallic clang and sparks); tap within 0.22s of impact to parry (100%
  negation, golden chime, attacker staggers for 1.8s).
- **Dodge roll (`Shift` / `C`)** — i-frames for 0.26s, plus a 0.35s post-hit grace.
- **Jump (`Space`)** — real vertical velocity (8.5 m/s) with gravity; attack
  mid-air for a plunge.
- **Heavy leaping slam (`Q` / middle click)**.
- **Lock-on (`Tab`)** with orbit camera and over-the-shoulder framing.

## Rest & progression

- **Bonfires** restore health and Estus on proximity; press `Y` nearby to kindle
  a checkpoint (respawn point).
- Sitting opens the level-up menu; runes are spent to raise level (HP, stamina,
  and attack all increase).
- Settings persist in `ashen-realm-settings`; progress in
  `ashen-realm-progress-v1`.

## Look & feel

Runtime procedural stone textures, midnight sky (`0x0c1424`), silver moonlight
(intensity 3.2), warm braziers, fog density `0.007`. Synthesized audio only:
drone ambience, swings, hits, roars — no audio files.
