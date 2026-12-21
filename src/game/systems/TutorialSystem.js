/* ============================================================
   TutorialSystem — in-world souls-style message runes.
   A flat pale-gold emissive disc marks each CONFIG.tutorial
   message along the pilgrim path. Standing near one prompts
   the interact key ("Press [F] to read"); pressing it emits
   the text for the React reading panel. Every message is
   re-readable, collider-free and blocks nothing.
   ============================================================ */

import { MeshBuilder, TransformNode } from '@babylonjs/core';
import { CONFIG } from '../config.js';
import { unlitMat } from '../core/babylonKit.js';

export class TutorialSystem {
  /**
   * @param {object} hooks  { onNear(msg|null), onRead(msg) }
   */
  constructor(scene, hooks = {}) {
    this.scene = scene;
    this.hooks = hooks; // { onNear, onRead }
    this.messages = CONFIG.tutorial.messages.map((m, i) => ({ ...m, index: i }));
    this._t = 0;
    this.active = null;   // message whose hint is currently showing

    /* Shared material: the pulse mutates ONE material (cheap) */
    this._mat = unlitMat(scene, {
      name: 'tutorialRune',
      color: 0xd9b96a, // pale gold
      alpha: 0.75,
      doubleSided: true,
    });
    this._mat.disableDepthWrite = true;

    /* Shared source meshes — the rest are clones (shared geometry+material) */
    this._geoDisc = MeshBuilder.CreateDisc('runeDisc', { radius: 0.45, tessellation: 22 }, scene);
    this._geoRing = MeshBuilder.CreateTorus('runeRing', {
      diameter: 1.12, thickness: 0.08, tessellation: 22,
    }, scene);

    this._discs = [];
    for (const msg of this.messages) {
      const group = new TransformNode(`tutorialRune${msg.index}`, scene);
      group.position.set(msg.x, 0.02, msg.z);
      const disc = msg.index === 0
        ? this._geoDisc
        : this._geoDisc.clone('runeDisc');
      disc.material = this._mat;
      disc.rotation.x = Math.PI / 2; // flat on the ground (was -PI/2 in Three)
      disc.parent = group;
      const ring = msg.index === 0
        ? this._geoRing
        : this._geoRing.clone('runeRing');
      ring.material = this._mat;
      // Babylon tori already lie flat in the XZ plane (the Three ring needed
      // rotation.x = -PI/2 to sit on the ground).
      ring.parent = group;
      this._discs.push(group);
    }
  }

  /** Pulse the runes and detect the nearest message within hint range. */
  update(dt, player) {
    this._t += dt;
    this._mat.alpha = 0.55 + Math.sin(this._t * 2.4) * 0.2;

    let nearest = null;
    let best = CONFIG.tutorial.hintRadius;
    for (const msg of this.messages) {
      const d = Math.hypot(player.position.x - msg.x, player.position.z - msg.z);
      if (d < best) {
        best = d;
        nearest = msg;
      }
    }
    if (nearest !== this.active) {
      this.active = nearest;
      this.hooks.onNear?.(nearest);
    }
  }

  /** The player pressed the interact key — read the active message. */
  interact() {
    if (this.active) this.hooks.onRead?.(this.active);
  }

  /** World reset (enterGame): hide any hint, keep the runes. */
  reset() {
    if (this.active) {
      this.active = null;
      this.hooks.onNear?.(null);
    }
  }

  dispose() {
    for (const d of this._discs) d.dispose(); // was scene.remove(d)
    this._discs = [];
    this._geoDisc.dispose();
    this._geoRing.dispose();
    this._mat.dispose();
  }
}
