/* ============================================================
   THE LAST COMMIT — central gameplay configuration
   Every tunable value lives here. Entities and systems read
   from this module; nothing hardcodes gameplay numbers.
   ============================================================ */

export const CONFIG = {
  /* ---- World ---- */
  arena: {
    radius: 340,         // expanded kingdom: far hunting grounds + outer belt + six arenas
    wallRadius: 344,     // crumbling outer perimeter wall
    sealRadius: 10.8,    // guardian arenas seal the player inside at this radius
    fogColor: 0x0e1526,  // cool midnight mist (atmospheric, not pitch black)
    fogDensity: 0.0062,  // clear sightlines across the bigger courtyard
    skyColor: 0x0c1222,  // deep midnight sapphire
  },

  /* ---- Terrain structure — the world floor stays FLAT (movement is y=0);
     cliffs are walls and chokepoints, not climbable heights. Each line drops
     rock formations from (x1,z1) to (x2,z2); `gapAt` (0..1) leaves a
     walkable pass mid-line, null makes it solid. The builder runs BEFORE
     prop scatter, so fires/props/tufts keep clear automatically. ---- */
  terrain: {
    cliffLines: [
      // 4 radial ridges dividing the belt between the six arenas (pass mid-line)
      { x1: 110, z1: 32, x2: 194, z2: 56, count: 8, gapAt: 0.5 },    // E-NE
      { x1: -110, z1: 32, x2: -194, z2: 56, count: 8, gapAt: 0.5 },  // W-NW
      { x1: -108, z1: -38, x2: -193, z2: -68, count: 8, gapAt: 0.5 },// NW
      { x1: 110, z1: -34, x2: 196, z2: -60, count: 8, gapAt: 0.5 },  // NE
      // south flanks framing the outer rise (solid — the spawn sits inside)
      { x1: -42, z1: 168, x2: -84, z2: 216, count: 6, gapAt: null },
      { x1: 42, z1: 168, x2: 84, z2: 216, count: 6, gapAt: null },
      // sanctum precinct — walls the throne walk inside the sealed gate
      { x1: 42, z1: -116, x2: 62, z2: -170, count: 6, gapAt: null },
      { x1: -42, z1: -116, x2: -62, z2: -170, count: 6, gapAt: null },
      // Far-hunting-grounds ridges (map expansion, r 240→340): four long
      // walls subdividing the outer ring into hunting valleys, each with a
      // mid-line pass so the belt stays traversable on foot and on horseback.
      { x1: 236, z1: 96, x2: 300, z2: 210, count: 8, gapAt: 0.5 },    // far SE
      { x1: -236, z1: 96, x2: -300, z2: 210, count: 8, gapAt: 0.5 },  // far SW
      { x1: -96, z1: -236, x2: 200, z2: -296, count: 9, gapAt: 0.5 }, // far N
    ],
    rock: { radius: [4.6, 6.4], height: [6, 12] },

    /* FLAT WORLD — heightfield relief is disabled: every height amplitude
       below is 0, so terrainHeight() returns 0 everywhere and the floor is a
       flat plane (movement is y=0, matching the structure note above). Cliffs
       remain walls/chokepoints via the cliffLines rock formations + colliders
       — never climbable heights. Set any amplitude > 0 to reintroduce that
       relief layer (the ground re-displaces and all scatter re-seats on load,
       since SceneBuilder re-runs terrainHeight for both). */
    relief: {
      hillAmp: 0,          // rolling-hill crest height (m) — 0 = flat floor
      hillFreq: 0.026,     // spatial frequency of the broad swell (~240m)
      detailFreq: 0.072,   // tighter cross-swell (~87m)
      ridgeHeight: 0,      // cliffLines ridge crest (m) — 0 = no mountains
      ridgeWidth: 7,       // gaussian sigma of the ridge flanks (m)
      passSigma: 0.045,    // along-line sigma of the walkable pass dip
      bowlStart: 206,      // radius where a perimeter skirt would begin (m)
      bowlEnd: 248,        // radius of the peak skirt at the wall line (m)
      bowlHeight: 0,       // perimeter skirt height (m) — 0 = none
      bowlFade: 340,       // relief decays back to ~0 by this radius
      /* Corridor flattening — `{ core, r }`: everything INSIDE `core` is
         pinned to exactly 0 (the flat yard/plaza/arena/road quads sit
         there, millimetre z-ordering and all), then full relief blends
         back in between `core` and `r`. Inert while every amplitude above
         is 0 (floor is already flat); it only acts once relief is enabled. */
      flatten: {
        spawn: { core: 19, r: 30 },     // rise yard quad (r 17)
        plaza: { core: 19.5, r: 33 },   // rune plaza disc (r 18)
        sanctum: { core: 42, r: 56 },   // throne precinct + fog gate
        arena: { core: 12.5, r: 24 },   // guardian floor disc (r 11.6)
        road: { core: 6.5, r: 15 },     // mud quads (half-width 4.25)
      },
    },
  },

  /* ---- World dressing (procedural overgrowth + arena regalia) ---- */
  world: {
    grassTufts: 2600,        // overgrown tufts pushing up through the flagstones
    grassClusterCount: 180,  // tufts clump naturally around this many cluster centers

    /* Layout anchors (metres) — south is +z, north is -z */
    spawn: { x: 0, z: 150 },  // tutorial yard where the player rises
    plaza: { x: 0, z: 0 },    // central rune plaza (road hub)
    roadHalfWidth: 4.25,      // mud road half-width (8.5m wide spine + spurs)
    spawnYardRadius: 17,      // churned-earth yard disc around the spawn
    roadLengthNorth: 112,     // spine runs from the plaza north to the fog gate

    /* Tuft exclusion zones (metres) — road, spawn, plaza and arenas stay bare */
    tuftRoadHalfWidth: 5.5,  // central pilgrim road corridor
    tuftSpurHalfWidth: 9.25, // quadrant spur roads (road half-width + 5m clear)
    tuftSpawnRadius: 18,     // player spawn (0, 150) + main bonfire
    tuftPlazaRadius: 15,     // the rune plaza reads as cut stone
    tuftGuardianRadius: 9,   // each arena keeps a clear fighting circle
    tuftBonfireRadius: 3.5,  // no grass choking a checkpoint fire
    tuftBrazierRadius: 1.7,  // road brazier bases stay clean
    tuftScatterRadius: 330,  // tufts stay inside the perimeter wall

    /* Low-poly dark-fantasy prop scatter (F2) — all counts are CONFIG-driven */
    props: {
      gibbetCages: 4,
      skullTotems: 6,
      gravestones: 40,
      thornThickets: 25,
      runestones: 8,
      brokenStatues: 6,
      cairns: 10,
      puddles: 20,
      bonePiles: 8,
      deadTrees: 26,
      rubble: 100,
      flagstonePatches: 7,
      spawnClear: 20,      // nothing spawns within this of the rise point
      roadClear: 6,        // keep props off every road centreline
      guardianClear: 10,   // guardian centres + checkpoint fires stay clear
      colliderClear: 0.95, // minimum gap between a prop and any collider
      scatterRadius: 330,  // prop scatter stays inside the perimeter wall
    },

    /* Guardian-arena regalia — everything here sits INSIDE the seal clamp
       (sealRadius - 0.4 = 10.4m), and no collider may reach past it or the
       player gets shoved into the barrier every frame. */
    arenaBrazierRadius: 9,     // corner braziers (post + bowl)
    arenaBrazierCollider: 0.7, // 9 + 0.7 + player 0.55 = 10.25 < 10.4
    arenaBrazierLights: 1,     // real point lights per arena (flames on the rest)
    arenaFloorEmissive: 0.5,   // cracked-earth vein glow
    arenaDebrisCount: 7,       // scattered weapons / bones per arena
    arenaDebrisMinRadius: 7,   // debris ring keeps the inner circle playable
    arenaDebrisMaxRadius: 10,
  },

  /* ---- Player: The Last Developer ---- */
  player: {
    maxHealth: 100,
    maxStamina: 100,
    walkSpeed: 5.4,
    sprintSpeed: 8.2,
    sprintStaminaDrain: 14,   // per second
    staminaRegen: 26,         // per second (outside restricted states)
    staminaRegenDelay: 0.55,    // seconds after spending before regen resumes
    radius: 0.55,             // collision radius
    eyeHeight: 1.65,
    camDistance: 4.4,
    camPitchMin: -0.32,
    camPitchMax: 0.95,
    camSensitivity: 0.0026,

    lightAttack: {
      damage: 16,
      stamina: 14,
      startup: 0.16,
      active: 0.10,
      recovery: 0.34,
      range: 2.5,
      arc: 1.15,          // radians, half-angle of the swing cone
      knockback: 3.2,
    },
    heavyAttack: {
      damage: 34,
      stamina: 30,
      startup: 0.42,
      active: 0.14,
      recovery: 0.55,
      range: 2.8,
      arc: 0.95,
      knockback: 6.5,
      maxTargets: 2, // cleave: was gated on damage>=35, but heavy is 34
    },
    dodge: {
      stamina: 18,
      duration: 0.42,
      iframes: 0.26,      // invulnerability window (seconds, from dodge start)
      speed: 9.5,
    },
    /* ==== PROGRESSION (agent:ashen-prog) ====
       maxCharges/amount are the BASELINE: CommitQuest._applyPerks()
       deepens maxCharges per Great Rune flask upgrade + Estus Shard
       found, and rewrites amount to 45% of the live max HP (exactly
       45 at the 100 HP start) — Player reads both live every call.
       startup/recovery are untouched on purpose: with the gulp
       applying at 0.55 s, a sip trades against the stalker's 0.4 s
       windup, the hexer's 0.95 s cast and the boss heal-punish AI —
       readable risk, never a free heal. */
    heal: {
      maxCharges: 3,
      amount: 45,
      startup: 0.55,
      recovery: 0.65,
    },
    hitInvuln: 0.35,      // post-hit grace so you can't be stun-locked
  },

  /* ---- Ordinary enemy: Hollow Husk ----
     ==== PROGRESSION (agent:ashen-prog) ====
     HP tuned against combat/moves.js: the level-1 3-hit chain deals
     18+24+34 = 76, so a grunt at 80 survives a bare combo with 4 HP
     and dies to the follow-up poke (was 90 → four-plus hits, spongy
     for the tutorial zone); the Cinders flame blade (×1.5 → 114)
     turns that into a clean one-combo kill, which is the point of the
     first Great Rune. Damage stays 12: with a 0.62 s telegraph it is
     the textbook attack the early game teaches you to read. ---- */
  husk: {
    maxHealth: 80,           // souls-like grunt: one full light combo + a poke
    miniBossMaxHealth: 260,  // arena guardian mini-bosses
    walkSpeed: 2.6,
    chaseSpeed: 3.4,
    attackRange: 2.1,
    aggroRange: 13,
    barRange: 45,          // HP bars hide beyond this — across the map they
                           // only advertise husks the player can't even see
    attackDamage: 12,
    windup: 0.62,         // telegraph duration (seconds)
    active: 0.12,
    recover: 0.7,
    cooldown: 0.9,
    radius: 0.55,
    knockbackResist: 0.5,
    maxAttackers: 3,        // concurrent swing budget (scales up on big aggro pulls)
    /* Scattered grunt spawns — 19 pilgrim-road husks of the 49 total
       (==== PROGRESSION (agent:ashen-prog) pass ====):
         EARLY  — the pilgrim spine teaches 1v1 first: two lone plain
                  husks at (3, 96) and (−5, 68), ~30 m apart so the
                  second never joins the first lesson; the plaza's
                  first contact is melee-only (the hexer moved out).
         MID    — side clusters mix archetypes (brutes + stalkers in
                  hamlet/gallows, hexers parked at the graveyard NW,
                  hamlet SW, roadside NE and north-road flanks), the
                  plaza ruins hold plain husks only.
         LATE   — the north road to the sanctum gate becomes a gauntlet:
                  hexer + stalker, then a second brute joining the gate
                  sentry (packs read as pressure, attack tokens keep
                  swings turn-based).
         BELT/FAR — warband trios unchanged (brute/stalker/husk).
       Every point sits >13m from a guardian arena center, >18m from
       the player spawn (0, 150), >10m from the main bonfire (0, 146)
       and every checkpoint fire (g.z + 14), ≥6m from any other spawn
       and ≥0.95m from every SceneBuilder / CommitQuest / Bonfire
       collider — so resting or respawning never lands the player
       inside a husk's 13m aggro (scripted worst case is actually
       15.3m: (-13,-100) to the sanctum-approach fire). Verified by
       script (verify-progression.mjs). */
    spawns: [
      /* Graveyard cluster — north-west (mid) */
      { x: -56, z: -30, type: 'stalker' },
      { x: -44, z: -46, type: 'hexer' }, /* ==== AI (agent:ashen-ai): ranged warden retag ==== */
      { x: -66, z: -18, type: 'stalker' },
      /* Gallows cluster — south-east (mid) */
      { x: 58, z: 34, type: 'brute' },
      { x: 46, z: 46 },
      { x: 66, z: 14, type: 'stalker' },
      /* Hamlet cluster — south-west (mid) */
      { x: -50, z: 52, type: 'brute' },
      { x: -66, z: 32 },
      { x: -36, z: 64, type: 'hexer' }, /* ==== AI (agent:ashen-ai): ranged warden retag ==== */
      /* Pilgrim spine, SOUTH road — early teaching pair (agent:ashen-prog):
         lone plain husks, 21 m apart, first fights of the run */
      { x: 3, z: 96 },
      { x: -5, z: 68 },
      /* Roadside pair — north-east spur */
      { x: 26, z: -8, type: 'stalker' },
      { x: 34, z: -18, type: 'hexer' }, /* ==== AI (agent:ashen-ai): ranged warden retag ==== */
      /* Pilgrim spine, north road — late gauntlet toward the sanctum
         (agent:ashen-prog: hexer + stalker hold, gate sentry doubled) */
      { x: -10, z: -70, type: 'hexer' }, /* ==== AI (agent:ashen-ai): ranged warden retag ==== */
      { x: 9, z: -84, type: 'stalker' },
      /* Rune-plaza ruins — first plaza contact stays melee-only:
         the old hexer here retagged plain (agent:ashen-prog) so the
         hub teaches the 3-hit chain before anything shoots back */
      { x: -19, z: 11 },
      { x: 14, z: -6 },
      /* Great-gate sentry — now a pair of brutes (agent:ashen-prog) */
      { x: -13, z: -100, type: 'brute' },
      { x: -20, z: -92, type: 'brute' },
      /* Outer-belt camps (map expansion) — pass sentries + belt patrols.
         Every point sits on a cliff-line pass or clear belt: >68m from any
         guardian centre, >6m from every other spawn, outside all rock
         colliders (the ridges' gaps were sized walkable). */
      { x: 150, z: 44, type: 'brute' },
      { x: 157, z: 40, type: 'stalker' },
      { x: -150, z: 44, type: 'stalker' },
      { x: -157, z: 49, type: 'brute' },
      { x: -149, z: -53, type: 'stalker' },
      { x: -155, z: -49, type: 'husk' },
      { x: 151, z: -47, type: 'stalker' },
      { x: 157, z: -51, type: 'husk' },
      { x: -149, z: -4, type: 'stalker' },
      { x: 149, z: -4, type: 'brute' },
      { x: -162, z: 76, type: 'husk' },
      { x: 162, z: 76, type: 'stalker' },
      { x: -118, z: -96, type: 'stalker' },
      { x: 118, z: -96, type: 'brute' },
      /* Far hunting-grounds camps (map expansion, r 240→340) — warband
         patrols and beast-lairs deep in the outer ring. Each sits >68m from
         any guardian centre, >6m from other spawns, on a cliff pass or clear
         valley floor (the far ridges' gaps were sized walkable). */
      { x: 262, z: 148, type: 'brute' },
      { x: 274, z: 160, type: 'stalker' },
      { x: 254, z: 166, type: 'husk' },
      { x: -262, z: 148, type: 'brute' },
      { x: -274, z: 160, type: 'stalker' },
      { x: -254, z: 166, type: 'husk' },
      { x: 30, z: -262, type: 'brute' },
      { x: 44, z: -272, type: 'stalker' },
      { x: 16, z: -278, type: 'husk' },
      { x: 128, z: 258, type: 'stalker' },
      { x: -132, z: 262, type: 'brute' },
      { x: -124, z: 248, type: 'stalker' },
      { x: 190, z: -224, type: 'brute' },
      { x: 204, z: -232, type: 'stalker' },
      { x: -196, z: -228, type: 'husk' },
      { x: -208, z: -216, type: 'brute' },
    ],
  },

  /* ---- Enemy variants — the Husk body/brain with a different GLB, stats
     and AI profile. A spawn point's `type` selects the variant. Stats
     overlay CONFIG.husk (anything omitted keeps the husk default). The `ai`
     block feeds the behaviour layer (spacing/feints/positioning). ---- */
  enemyTypes: {
    brute: {
      model: '/models/orc.glb',
      clips: { idle: ['Idle'], walk: ['Walk'], run: ['Run'], attack: ['Punch'], hit: ['HitReact'], death: ['Death'] },
      height: 2.05,           // loadGlbActor targetHeight
      name: 'Orc Brute',
      tint: { hue: 0.08, sat: 0.17, light: 0.34 },  // dark iron-green hide
      emissive: 0x140d06,
      stats: {
        /* ==== PROGRESSION (agent:ashen-prog) ==== 240 → 220: the brute is
           a poise/DPS-check wall (0.8 s windup, 22 dmg, 0.85 resist) and it
           must OUT-LAST the player's trading window: at level 1 the 3-hit
           chain is 18+24+34 = 76, so 240 soaked 3.2 full combos against a
           knight who only has 100 HP to trade — the fight dragged past the
           point where reads matter. 220 trims that to 2.9 combos (and 1.9
           once the Cinders blade ×1.5 lands), while it stays the tankiest
           grunt on the road. */
        maxHealth: 220, walkSpeed: 2.2, chaseSpeed: 3.1, attackRange: 2.6,
        attackDamage: 22, windup: 0.8, active: 0.14, recover: 0.85,
        cooldown: 1.1, radius: 0.7, knockbackResist: 0.85,
      },
      ai: { aggression: 0.5, preferredRange: 3.4, feint: 0.05, dodge: 0.1, rollPunish: 0.5, whiffPunish: 0.4, flanker: false, healPunish: 0.7 },
    },
    stalker: {
      model: '/models/zombie.glb',   // ember-red recolour of the husk rig
      clips: { idle: ['ZombieIdle'], walk: ['ZombieWalk'], run: ['ZombieRun'], attack: ['ZombieBite'], hit: ['ZombieWalk'], death: ['ZombieCrawl'] },
      height: 1.5,
      name: 'Cinder Stalker',
      tint: { hue: 0.02, sat: 0.34, light: 0.42 },  // ember-red rot
      emissive: 0x2a0a04,
      stats: {
        maxHealth: 70, walkSpeed: 3.1, chaseSpeed: 4.7, attackRange: 1.9,
        attackDamage: 14, windup: 0.4, active: 0.1, recover: 0.5,
        cooldown: 0.6, radius: 0.5, knockbackResist: 0.25,
      },
      ai: { aggression: 0.95, preferredRange: 2.2, feint: 0.2, dodge: 0.3, rollPunish: 0.7, whiffPunish: 0.65, flanker: true, healPunish: 1.0 },
    },
  },

  /* ---- Boss: THE HOLLOW SOVEREIGN (final) ---- */
  boss: {
    name: 'THE HOLLOW SOVEREIGN',
    spawn: { x: 0, z: -146 },   // throne dais in the northern sanctum
    sanctumGateZ: -112,         // fog gate that seals the sanctum (leash line)
    triggerRadius: 22,      // player approaching the inner sanctum starts intro
    maxHealth: 420,
    walkSpeed: 2.4,
    chaseSpeed: 3.3,
    phase2HealthFactor: 0.5,   // deterministic phase transition at 50%
    phase2SpeedMult: 1.35,
    attackRange: 3.2,
    aggroRange: 30,
    radius: 1.05,
    attacks: {
      swipe:  { damage: 18, windup: 0.7,  active: 0.14, recover: 0.8,  range: 3.4, arc: 1.25 },
      thrust: { damage: 24, windup: 0.55, active: 0.12, recover: 0.7,  range: 3.8, arc: 0.5 },
      slam:   { damage: 30, windup: 1.0,  active: 0.16, recover: 1.1,  range: 3.6, arc: 1.6 },
      // phase 2 addition
      spin:   { damage: 22, windup: 0.8,  active: 0.3,  recover: 0.9,  range: 3.8, arc: Math.PI },
    },
    introDuration: 2.6,     // cinematic before fight begins
  },

  /* ---- Outer-belt champions — Boss engine, arena-tethered (they never
     read the Sovereign's sanctum Z-gate; containment is a radial leash of
     arenaTether metres around their own spawn + the arena seal ring). ---- */
  bossColossus: {
    name: 'THE FROSTBOUND COLOSSUS',
    maxHealth: 540,
    walkSpeed: 1.9,
    chaseSpeed: 2.7,
    phase2HealthFactor: 0.45,
    phase2SpeedMult: 1.25,
    attackRange: 4.0,
    aggroRange: 30,
    radius: 1.35,
    attacks: {
      swipe:  { damage: 26, windup: 0.85, active: 0.16, recover: 0.9,  range: 4.3, arc: 1.45 },
      thrust: { damage: 32, windup: 0.6,  active: 0.12, recover: 0.8,  range: 4.8, arc: 0.6 },
      slam:   { damage: 40, windup: 1.15, active: 0.18, recover: 1.25, range: 4.5, arc: 1.9 },
      spin:   { damage: 30, windup: 0.9,  active: 0.3,  recover: 1.0,  range: 4.8, arc: Math.PI },
    },
    introDuration: 2.4,
    tetherMode: 'arena',
    arenaTether: 15,
    phase1Color: 0x7db8ff,   // frost glow replaces the Sovereign's ember red
    phase2Color: 0xa8dcff,
    phase1Eye: 0xcfe8ff,
    phase2Eye: 0xe8f4ff,
    glbKey: 'colossus',
  },
  bossHerald: {
    name: 'INFERNAL HERALD',
    maxHealth: 470,
    walkSpeed: 2.7,
    chaseSpeed: 3.8,
    phase2HealthFactor: 0.5,
    phase2SpeedMult: 1.45,
    attackRange: 3.4,
    aggroRange: 30,
    radius: 1.1,
    attacks: {
      swipe:  { damage: 22, windup: 0.55, active: 0.14, recover: 0.6,  range: 3.6, arc: 1.3 },
      thrust: { damage: 30, windup: 0.45, active: 0.1,  recover: 0.55, range: 4.0, arc: 0.5 },
      slam:   { damage: 34, windup: 0.85, active: 0.16, recover: 0.95, range: 3.8, arc: 1.6 },
      spin:   { damage: 26, windup: 0.7,  active: 0.28, recover: 0.75, range: 4.0, arc: Math.PI },
    },
    introDuration: 2.2,
    tetherMode: 'arena',
    arenaTether: 15,
    glbKey: 'herald',
  },

  /* ---- Guardians — 6 corrupted champions in a ring layout, each
     seals its arena and guards one of the six Orbs that anchor the
     Entities' power to the land. The Orb only reveals itself once its
     guardian falls. Seals, checkpoints (g.z + 14), orbs and arenas are
     all derived from this list. ---- */
  guardians: [
    { id: 'malikor', title: 'MALIKOR, THE CORRUPTED VANGUARD', x: -84, z: 58, color: 0x7c3aed, orb: 'genesis', reward: 'The Orb of Withering is revealed' },
    { id: 'valkyr', title: 'VALKYR, THE ASHEN WEAVER', x: 84, z: 58, color: 0x06b6d4, orb: 'refactor', reward: 'The Orb of Cinders is revealed' },
    { id: 'executioner', title: 'CURSED EXECUTIONER', bossName: 'Cursed Executioner', x: -84, z: -62, color: 0xf59e0b, orb: 'merge', reward: 'The Orb of Chains is revealed' },
    { id: 'warden', title: 'GRAVE WARDEN', bossName: 'Grave Warden', x: 84, z: -62, color: 0x22c55e, orb: 'hotfix', reward: 'The Orb of the Deep Grave is revealed' },
    // Outer-belt guardians (map expansion) — full Boss-class champions.
    { id: 'colossus', title: 'THE FROSTBOUND COLOSSUS', bossName: 'Frostbound Colossus', x: -176, z: -8, color: 0x93c5fd, orb: 'rebase', reward: 'The Orb of Winter Steel is revealed' },
    { id: 'herald', title: 'INFERNAL HERALD', bossName: 'Infernal Herald', x: 176, z: -8, color: 0xef4444, orb: 'rollback', reward: 'The Orb of Ashen Fire is revealed' },
  ],

  /* ---- Bonfire ---- */
  bonfire: {
    position: { x: 0, z: 146 },  // the rise — tutorial yard bonfire
    healAmount: 100,        // full restore
    lightIntensity: 16,    // spawn checkpoint glow (was 45 — a 10x-brazier
                           // pool 4m from spawn blew out to white and read as
                           // the player hovering; flames still glow via
                           // emissive/GlowLayer, this only tunes the floor pool)
    lightDistance: 26,
  },

  /* ---- Scattered wayfire bonfires (extra rest/save points) ----
     Each is a checkpoint-style fire spread across the pilgrim road and the
     outer belt — rest (Y) to open the level-up menu and set the respawn.
     Guardian arena fires are separate (see CONFIG.guardians). Positions are
     also read by SceneBuilder so grass tufts never grow through them. */
  bonfires: [
    { x: 0, z: 112 },     // south road — spawn -> plaza
    { x: 0, z: 44 },      // plaza south approach
    { x: -44, z: 6 },     // plaza west spur
    { x: 44, z: 6 },      // plaza east spur
    { x: 0, z: -44 },     // north road
    { x: 0, z: -108 },    // sanctum approach
    { x: -130, z: -34 },  // outer belt west (colossus side)
    { x: 130, z: -34 },   // outer belt east (herald side)
    /* Far hunting-grounds wayfires (map expansion, r 240→340) — rest points
       anchoring each outer valley so the deep belt is traversable without a
       long backtrack to the inner road. */
    { x: 258, z: 120 },   // far south-east valley
    { x: -258, z: 120 },  // far south-west valley
    { x: 6, z: -254 },    // far north approach
  ],

  /* ---- Horse / mount (Elden Ring "Torrent" style) ----
     Press H: summon the steed beneath you (mount). Press H again: dismount
     and it vanishes. No follower — it exists only while summoned.
     ==== PROGRESSION (agent:ashen-prog) ==== mount RULES live in
     Horse.js (cooldown, combat states, empty stamina, sealed guardian
     rings, the sanctum) — this block only tunes the ride itself. */
  horse: {
    /* 15.5 → 16.5 m/s: ~2× the 8.2 sprint. The steed is the answer to
       the 400–500 m hops between the inner road and the outer belt
       valleys (far bonfires at ±258/±254), and it outruns even the
       stalker's 4.7 chase speed so mounting mid-aggro is a real escape. */
    gallopSpeed: 16.5,  // mounted travel speed (player sprint is 8.2)
    summonCooldown: 1.2, // seconds — no H-mashing; also gates the escape use
    height: 1.9,         // normalize the rigged GLB to this height (m)
    yawOffset: 0,        // rotate the model so its head faces travel (-Z) — tune
    mountHeight: 0.74,   // rider origin height: seated hips (0.48 above the
                         // origin) land on the back UNDER the rider (~1.26 m),
                         // not the withers peak at +0.5 — that was 1.0 and
                         // floated the knight ~0.24 m above the saddle.
    seatZ: 0.20,         // slide the rider ahead along travel to sit just
                         // behind the withers (+0.5), on the flat of the back
    idleRange: [0, 54],  // breathe/sway loop — the sway naturally repeats at
                         // frame 52-54, so this loop has ~zero seam
    walkRange: [82, 142],// clean stride segment — tune if the pop shows
    gallopTimeScale: 1.5,// stride loops faster to match the 16.5 m/s gallop
                         // (feet shouldn't slide at the raised top speed)
    camLift: 0.8,        // look target rides up to frame horse + taller seat
    camDist: 2.6,        // pull back so the whole steed reads in frame
    // procedural fallback look (used ONLY if /models/horse.glb fails to load)
    color: 0x8a6744,
    emissive: 0x0c0906,
    mane: 0x3a2a1a,
  },

  /* ---- Runes + leveling (souls currency) ----
     Runes drop from every kill, bank to the save, and are spent at a
     bonfire to gain a level. Each level raises max HP, max stamina and
     attack above the CONFIG.player baseline (see Engine._applyProgressStats).
     ==== PROGRESSION (agent:ashen-prog) ==== curve retuned for the new
     combat/AI pass: the first ten levels now cost 60/105/150/…/420
     (was 120/210/…/840) so a rookie finds their first 4–5 levels inside
     the opening hour instead of grinding the plaza, while the +45/level
     step still steepens — level 20→21 runs 915, level 30→31 1,365, so
     mid/late levels keep their souls-like weight. Income went up with
     it: husks 14 → 16 (≈10% faster early levels), wardens 150 → 180
     and guardians 340 → 440 so a boss kill still buys 1–2 levels at the
     point in the curve where you fight it (levels 5→7 run 240/285). */
  runes: {
    perHusk: 16,         // grunt husk kill (was 14)
    perWarden: 180,      // mini-boss orb-warden (executioner / warden)
    perGuardian: 440,    // guardian boss (malikor / valkyr / colossus / herald)
    perSovereign: 1200,  // the final boss
    levelBase: 60,       // runes to advance from level 1 -> 2 (was 120)
    levelStep: 45,       // extra cost per level after that (was 90)
    healthPerLevel: 24,  // max-HP gain per level above 1
    staminaPerLevel: 14, // max-stamina gain per level above 1
    attackPerLevel: 5,   // attack-power gain per level above 1
  },

  /* ---- Rendering / performance ---- */
  render: {
    pixelRatioCap: 1.6,
    pixelRatioCapLow: 1.0,
    pixelRatioCapUltra: 2.0,   // 'ultra' tier only — desktop GPUs
    fogFarProps: 330,

    /* ---- Culling / distance gating (graphics performance pass) ----
       The map is ~680 m across but fog (exp2, density 0.0062) swallows
       everything past ~200 m: at d = 150 the fog term is exp(-(0.0062·150)²)
       ≈ 0.42, at 220 m ≈ 0.16. So anything past these radii is either
       invisible or a sub-pixel smudge — safe to stop simulating/drawing.

       entityCullDistance  — beyond this an idle husk/boss is hidden, its
                             animation groups are stopped and update() is
                             skipped entirely (the AI resumes from IDLE
                             untouched, so nothing gameplay-visible changes).
       fireActiveDistance  — beyond this a bonfire/checkpoint stops its
                             particle system + flame animation and disables
                             its PointLight (light slots are expensive).
       shadowCasterDistance — GLB actors past this never enter the cascade
                             render list.
       propChunkSize       — edge of the square cells the instanced prop
                             fields are split into, so off-screen cells are
                             frustum-culled as whole batches instead of
                             always-drawn instance lists. */
    entityCullDistance: 190,
    fireActiveDistance: 75,
    shadowCasterDistance: 90,
    propChunkSize: 60,

    /* ---- Adaptive quality (graphics/adaptiveQuality.js) ----
       Target frame rate the governor defends; the render-scale band it may
       move inside before it gives up and steps the tier down. */
    adaptive: {
      targetFps: 50,
      minRenderScale: 0.7,   // lowest render scale the governor will use
      maxRenderScale: 1.0,
      windowSeconds: 2,      // rolling FPS window
      stepDownSeconds: 5,    // scale bottomed out + still slow → drop a tier
      warmupSeconds: 8,      // no automatic changes while shaders compile
    },
    /* Post-processing (DefaultRenderingPipeline). All knobs live here. */
    post: {
      enabled: true,
      bloom: true,
      bloomThreshold: 0.55,   // luminance gate — only emissives bloom
      bloomWeight: 0.55,
      bloomKernel: 64,
      bloomScale: 0.5,
      fxaa: true,
      sharpen: true,
      sharpenAmount: 0.28,
      grain: true,
      grainIntensity: 0.12,   // subtle film grain, dark-fantasy grit
      vignette: true,
      vignetteWeight: 1.05,
      vignetteCameraFov: 0.52,
      glow: true,
      glowIntensity: 0.55,    // GlowLayer — runes, eyes, bonfires, barrier
      glowBlurMag: 24,
      /* Cinematic grade — ACES exposure/contrast (were hardcoded 1.45/1.18)
         plus split-tone color curves: cold moonlit shadows against warm
         ember highlights. Every knob lives here so tuning needs no rebuild. */
      exposure: 1.45,
      contrast: 1.18,
      curves: true,           // split-tone grade below
      shadowsHue: 228,        // degrees — cold blue shadow tint
      shadowsSat: 14,         // 0..100 saturation of that tint
      highlightsHue: 38,      // warm bonfire / ember highlight tint
      highlightsSat: 12,
      vignetteColor: 0x06080f, // frame tint — near-black navy, not pure black
      /* Subtle modern sheen (medium+ quality — the whole pipeline drops
         on 'low'). Babylon's defaults are loud; these stay restrained. */
      chroma: true,
      chromaAmount: 5,        // edge chromatic aberration (default 30 = way too much)
      anamorphic: true,
      anamorphicWeight: 8,    // horizontal highlight streaks on fires/moon
    },
    shadows: {
      enabled: true,
      cascades: 4,
      mapSize: 2048,          // per-cascade resolution
      depthBias: 0.0015,
      normalBias: 0.02,
      stabilization: true,    // reduce cascade shimmer while moving
      /* Distance beyond which no shadow is drawn. The default is
         camera.maxZ (1000) — every cascade then spans a huge slice of the
         map and the near ones get almost no texels. 70 m keeps the cascade
         splits tight around the fight. */
      maxDistance: 70,
      /* Cascade refresh rate: 1 = every frame, 2 = every other frame.
         A half-rate cascade is invisible on a slow-moving moonlit scene and
         halves the shadow-pass draw calls. */
      refreshRate: 1,
    },
  },

  /* ---- Global atmosphere: drifting ash & cinders (AtmosphereSystem) ---- */
  atmosphere: {
    motes: 240,             // ambient particles alive around the player
    fallSpeed: 0.5,         // m/s downward drift
    wind: 0.3,              // m/s lateral sway
    boxRadius: 44,          // half-extent of the mote field around the player
    height: 16,             // field height (m) — the player walks under it
    minSize: 0.03,
    maxSize: 0.09,
    reducedMotionFactor: 0.35, // drift power + count scale under prefers-reduced-motion
  },

  /* ---- Lock-on targeting ---- */
  lockOn: {
    maxRange: 38,             // auto-drop beyond this (world units)
    selectCone: 0.35,         // dot-product cone for "in front" when picking
    switchScore: 0.35,        // screen-center bias for tab-switching
    softness: 0.6,            // camera over-shoulder framing weight (0..1)
    reticleColor: '#f59e0b',  // souls-style amber lock dot
  },

  /* ---- AI tuning (souls-like feel) ---- */
  ai: {
    huskGroupAggro: 14,       // radius a alerted husk pulls its neighbours into
    huskAttackTokens: 3,      // max husks that may swing at the player at once
    // Per-variant profiles (enemyTypes[].ai) overlay these defaults:
    huskDefaults: {
      aggression: 0.75,       // 0..1 — scales recovery cooldowns (fast = relentless)
      preferredRange: 2.7,    // footsies ring held while waiting for an attack token
      feint: 0.06,            // chance a windup is a fake-out that bails halfway
      dodge: 0.12,            // chance to sidestep the swing line when the player commits
      rollPunish: 0.4,        // chance to read a dodge and time the strike to its end
      whiffPunish: 0.5,       // chance to speed-swing while the player is mid-attack
      healPunish: 0.5,        // chance to rush the estus sip (never a free heal)
      flanker: false,         // circle to the player's BACK while tokenless
      flankDepth: 2.2,        // metres behind the player a flanker aims for
    },
    /* Level-driven threat scaling (formulas: threatMults() at file end).
       The player gains +24 HP / +5 attack per level while enemies used to
       stay flat — by LV15 that meant one-shot 90 HP husks eating 12-damage
       bites off a 436 HP pool. Enemy max-HP scales at spawn and on every
       bonfire respawn; ALL enemy damage scales at the Player.takeDamage
       funnel; bosses use the gentler curve so fights stretch instead of
       turning into sponges.
       ==== PROGRESSION (agent:ashen-prog) ==== both curves trimmed
       (hp 0.16 → 0.14, dmg 0.22 → 0.18) because the level curve above
       just got ~2× cheaper: players now arrive at each zone HIGHER level,
       and untrimmed per-level scaling would quietly raise that zone's
       difficulty as a side effect of leveling faster. Trimming keeps
       "difficulty per place" constant while "power per level" stays as
       designed. Damage also had headroom: at 0.22 the squad-token AI,
       hexer chip and boss heal-punish stack into unavoidable chip, and
       estus now heals a percentage of a pool that grows per level. */
    threat: {
      hpPerLevel: 0.14,     // grunt/mini-boss max-HP multiplier per level above 1
      bossHpPerLevel: 0.10, // boss max-HP multiplier per level above 1
      dmgPerLevel: 0.18,    // incoming-damage multiplier per level above 1
      maxMult: 5,           // hard cap on every curve
    },
    huskFlankArc: 0.9,        // radians of arc husks try to spread around player
    bossPunishDelay: 0.28,    // sec a boss waits to punish a whiffed/heal action
    bossHealAggro: true,      // bosses get aggressive when the player estus-heals
    bossBackstepChance: 0.35, // chance to backstep out of a stale pressure chain
    guardianAdapt: 0.5,       // 0..1 how much spacing adapts to player aggression
  },

  /* ---- HUD / misc ---- */
  hud: {
    bossBarName: 'THE HOLLOW SOVEREIGN',
  },

  /* ---- In-world tutorial messages (souls-style rune markers).
     Placed along the pilgrim path from the rise yard (0, 150) toward
     the road. Discs are flat, emissive, collider-free and re-readable. ---- */
  tutorial: {
    interactKey: 'KeyF',     // verified unused in InputManager (F was free)
    keyLabel: 'F',
    hintRadius: 2.6,        // metres — show the "press [F]" prompt
    messages: [
      {
        x: 2.0, z: 147.4,   // beside the rise bonfire
        text: 'Seek the flame. Kindle it with Y — it remembers where you fall.',
      },
      {
        x: -1.7, z: 145.4,
        text: 'WASD carries you. Sprint when your breath allows.',
      },
      {
        x: 1.7, z: 143.4,
        text: 'Roll with C or Shift — brief are the frames of mercy.',
      },
      {
        x: -1.7, z: 141.4,
        text: 'Left click chains three strikes. Q leaps with ruin.',
      },
      {
        x: 1.7, z: 139.4,
        text: 'Hold right click to guard. Tap as steel lands — a parry staggers even the mightiest.',
      },
      {
        x: -1.7, z: 137.4,
        text: 'E drinks the flask. It mends what ails you — but sip in a face, and the face bites back.',
      },
      {
        x: 1.7, z: 135.4,
        text: 'Tab binds your gaze to a foe.',
      },
      {
        x: -1.7, z: 133.4,
        // ==== PROGRESSION (agent:ashen-prog) ==== the steed was a hidden
        // mechanic — one marker teaches the H contract and the cooldown,
        // placed at the yard exit where the road ahead first opens up.
        text: 'H calls the spectral steed. It will not carry you into a sealed arena, nor an empty breath.',
      },
      {
        x: 0, z: 131.2,      // yard exit, facing the road north
        text: 'Six Orbs lie in the six corners, each guarded by a corrupted champion. Take them. Then take the crown.',
      },
    ],
  },
};

/* Player state machine — explicit, exhaustive. */
export const PlayerState = Object.freeze({
  IDLE: 'idle',
  MOVING: 'moving',
  ATTACKING: 'attacking',
  DODGING: 'dodging',
  JUMPING: 'jumping',
  GUARD_BREAK: 'guard_break',
  HIT: 'hit',
  HEALING: 'healing',
  DEAD: 'dead',
});

export const EnemyState = Object.freeze({
  IDLE: 'idle',
  CHASE: 'chase',
  WINDUP: 'windup',
  STRIKE: 'strike',
  RECOVER: 'recover',
  COOLDOWN: 'cooldown',
  HIT: 'hit',
  DEAD: 'dead',
});

export const BossState = Object.freeze({
  INTRO: 'intro',
  IDLE: 'idle',
  CHASE: 'chase',
  WINDUP: 'windup',
  STRIKE: 'strike',
  RECOVER: 'recover',
  COOLDOWN: 'cooldown',
  HIT: 'hit',
  PHASE_TRANSITION: 'phase_transition',
  DEAD: 'dead',
});

/* Enemy threat scaling vs player level — numbers live in CONFIG.ai.threat.
   HP applies at spawn and every bonfire respawn (so leveling up then
   resting re-reads the current level); damage applies in Player.takeDamage,
   the single funnel every enemy attack passes through. */
export function threatMults(level = 1) {
  const t = CONFIG.ai.threat;
  const lv = Math.max(1, level) - 1;
  const cap = (m) => Math.min(t.maxMult, 1 + lv * m);
  return { hp: cap(t.hpPerLevel), bossHp: cap(t.bossHpPerLevel), dmg: cap(t.dmgPerLevel) };
}
