# Babylon.js Port Conventions (THE LAST COMMIT)

Repo root: `D:\junaedkhandakar.github.io`. Stack: `@babylonjs/core` + `@babylonjs/loaders` v9.
This is a **rendering-layer port only** — zero gameplay, AI, coordinate, or CONFIG changes.

## Reference files (already ported — study their style first)
- `src/game/core/babylonKit.js` — helpers: `standardMat`, `unlitMat`, `canvasTexture`,
  `hexToColor3`, `color3ToHex`, `setEmissive`, `getEmissiveHex`, `color4FromHex`.
- `src/game/entities/GlbActor.js` — full GLB actor on Babylon (`SceneLoader.ImportMeshAsync`,
  AnimationGroups crossfade, THREE-style material compat facade).

## 1. Imports
Named imports from `'@babylonjs/core'`. Kit helpers via the relative path to
`src/game/core/babylonKit.js`. Alias Babylon's `Engine`/`Scene` when the file has
its own name clash (e.g. `import { Engine as BabylonEngine, Scene } from '@babylonjs/core'`).

## 2. Handedness & rotations (CRITICAL)
Babylon is **left-handed**. World positions (x, y, z) map 1:1 with the old Three world.
All game math (`atan2` facing, distances, velocities) stays UNCHANGED.
**Rotation rule: X and Y rotations negate vs the Three code; Z rotations stay unchanged.**
- `model.rotation.y = this.facing` → `model.rotation.y = -this.facing`
- `rotation.y = -facing + Math.PI/2` (y-part) → `rotation.y = facing - Math.PI/2`... more precisely: flip the SIGN of every `.x`/`.y` rotation term, keep `.z` terms as written.
- Flat-on-ground discs/planes: old `rotation.x = -Math.PI/2` → new `rotation.x = Math.PI/2`.

## 3. Hierarchy
- `new THREE.Group()` → `new TransformNode(name, scene)`.
- Nodes are created into the scene via the `scene` constructor param — there is no
  `scene.add(...)`. "Remove" = `node.dispose()`. `geometry.dispose() + material.dispose()`
  → `mesh.dispose()` (covers both).
- `TransformNode.prototype.traverse(fn)` and `.getObjectByName(name)` are patched in babylonKit — they work like Three's. `.children` array exists; `.getChildren()` too.

## 4. Geometry (MeshBuilder — signature `CreateBox(name, options, scene)`)
| Three | Babylon |
|---|---|
| `BoxGeometry(w,h,d)` | `CreateBox({width:w, height:h, depth:d})` |
| `CylinderGeometry(rt,rb,h,s)` | `CreateCylinder({diameterTop:rt*2, diameterBottom:rb*2, height:h, tessellation:s})` |
| `ConeGeometry(r,h,s)` | `CreateCylinder({diameterTop:0, diameterBottom:r*2, height:h, tessellation:s})` |
| `SphereGeometry(r,s)` | `CreateSphere({diameter:r*2, segments:s})` |
| `PlaneGeometry(w,h)` | `CreatePlane({width:w, height:h})` |
| `CircleGeometry(r,s)` | `CreateDisc({radius:r, tessellation:s})` |
| `TorusGeometry(r,t,s)` | `CreateTorus({diameter:r*2, thickness:t, tessellation:s})` |
| `CapsuleGeometry(r,l)` | `CreateCapsule({radius:r, height:l})` |
| `OctahedronGeometry` | `CreatePolyhedron({type:1})` |

Babylon primitives are smooth-shaded: call `mesh.convertToFlatShadedMesh()` on
cylinders/cones/spheres/discs where the low-poly faceted look matters.

## 5. Materials
- `MeshStandardMaterial{...}` → `standardMat(scene, {color, roughness, metalness, emissive, emissiveI, texture, emissiveTexture, alpha, doubleSided})`.
- `MeshBasicMaterial{...}` → `unlitMat(scene, {color, alpha})` (unlit by default).
- Emissive writes: `m.emissive.setHex(hex); m.emissiveIntensity = i` → `setEmissive(m, hex, i)`;
  reads → `getEmissiveHex(m)`. (GLB materials are exempt — the GlbActor compat facade
  keeps `m.emissive.setHex()` / `m.emissiveIntensity` / `m.opacity` / `m.transparent`
  working; leave GLB-facing material code as-is.)
- `transparent:true, opacity:o` → `{alpha:o}` / `m.alpha = o` (auto alpha-blends < 1).
- `depthWrite:false` → `m.disableDepthWrite = true`.
- `blending: AdditiveBlending` → `m.alphaMode = BabylonEngine.ALPHA_ADD`.
- `side: DoubleSide` → `backFaceCulling = false` (or `doubleSided:true` kit option).
- **Every material: `m.maxSimultaneousLights = 6`** (Babylon caps shader lights; scene has ~30).

## 6. Vector3
Babylon `Vector3`: `.x/.y/.z`, `.set()`, `.copyFrom()`, `.addInPlace()`, `.scaleInPlace()`,
static `Vector3.Lerp(a,b,t)`. **No** instance `.lerp()`, `.multiplyScalar()`, `.addVectors()`.
`Math.hypot(dx,dz)` on plain fields is unchanged.

## 7. Textures (procedural only — project rule)
Painted `<canvas>` → `canvasTexture(canvas, {uRepeat, vRepeat, alpha})` from the kit
(replaces `new THREE.CanvasTexture(canvas)` + `repeat.set(a,b)` + `wrapS/wrapT = RepeatWrapping`).

## 8. Particles & sprites
- `THREE.Points` bursts → `ParticleSystem(name, capacity, scene)`: tiny canvas texture
  (or `ParticleSystem.CreateDefaultTexture(16)`), `color1/color2`, `minSize/maxSize`,
  `minEmitBox/maxEmitBox`, `emitRate`, `targetStopDuration`, `blendMode = BLENDMODE_ADD`,
  `.start()` / `.stop()`. Dispose on teardown.
- `THREE.Sprite` → `SpriteManager(name, texture, capacity, {width,height}, scene)` + `Sprite`.

## 9. Raycasting
`raycaster.intersectObjects(...)` → `scene.pickWithRay(new Ray(origin, dir, length), pred)`
→ `pickedMesh` / `pickedPoint`.

## 10. Lights & shadows
- `HemisphereLight(sky, ground, i)` → `HemisphericLight(name, new Vector3(0,1,0), scene)`
  with `.diffuse`, `.groundColor`, `.intensity`.
- `DirectionalLight(c, i)` → `DirectionalLight(name, dirVec, scene)`, `.diffuse`, `.intensity`.
- `PointLight(c, i, dist, decay)` → `PointLight(name, pos, scene)`, `.diffuse`, `.intensity = i`,
  `.range = dist` (default falloff ≈ decay 2). Parent lights to nodes to make them follow.
- `AmbientLight(c, i)` → `scene.ambientColor = hexToColor3(c).scale(i)` (no light object).
- Keep the fixed budget: exactly 30 lights, intensities per CONFIG.
- Shadows (SceneBuilder only): `new ShadowGenerator(2048, moonLight)`,
  `usePercentageCloserFiltering = true`, `filteringQuality = ShadowGenerator.QUALITY_HIGH`,
  `addShadowCaster(mesh)` for meshes that had `castShadow = true`;
  `mesh.receiveShadows = true` where `receiveShadow` was true. GLB characters never cast.

## 11. Tone mapping / render
ACES = `scene.imageProcessingConfiguration.toneMappingEnabled = true; .toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES; .exposure = 1.45`.
Resize → `engine.resize()`. Render → `scene.render()`.

## Rules of engagement
- Preserve ALL export names, class names, constructor signatures, method names, public
  fields, and the exact returned object shapes — other files import them.
- Keep original comments (update only Three-specific wording).
- Do **NOT** run `npm` / `vite` builds (other files are still Three.js until every
  agent finishes). Optional parse check: `npx esbuild "path/to/file.js" --outfile=NUL`.
- GLB loading goes through the already-ported `GlbActor.js` — call sites unchanged.
