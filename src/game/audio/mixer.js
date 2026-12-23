/* ============================================================
   mixer.js — the mix graph for THE LAST COMMIT (agent:ashen-audio).

   Four buses (music / sfx / ambience / ui) with per-bus volume,
   a per-bus duck node (stingers push ambience+sfx down), a
   procedurally generated convolution reverb whose zone IRs
   crossfade without clicking, PannerNode factories for
   one-shots and persistent emitters, AudioListener updates and
   a master limiter + soft-clip so nothing ever clips.

   createMixer(ctx) returns a plain object of methods; it owns
   nothing outside the AudioContext it was given.
   ============================================================ */

import { AUDIO } from './tuning.js';
import { impulseResponse, softClipCurve } from './synth.js';

export function createMixer(ctx) {
  const ZONES = AUDIO.reverb.zones;

  /* ---- Master chain: buses → master → limiter → soft-clip → out ---- */
  const master = ctx.createGain();
  master.gain.value = AUDIO.master.defaultVolume;

  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = AUDIO.limiter.threshold;
  limiter.knee.value = AUDIO.limiter.knee;
  limiter.ratio.value = AUDIO.limiter.ratio;
  limiter.attack.value = AUDIO.limiter.attack;
  limiter.release.value = AUDIO.limiter.release;

  const clip = ctx.createWaveShaper();
  clip.curve = softClipCurve(AUDIO.clip.drive);
  clip.oversample = AUDIO.clip.oversample;

  master.connect(limiter);
  limiter.connect(clip);
  clip.connect(ctx.destination);

  /* ---- Reverb: two convolvers crossfade between zone IRs ----
     Swapping ConvolverNode.buffer while it runs can click, so a zone
     change builds the new IR into the IDLE convolver and equal-power
     crossfades over ~0.5 s. IRs are cached per zone name. */
  const convA = ctx.createConvolver();
  const convB = ctx.createConvolver();
  const wetA = ctx.createGain();
  const wetB = ctx.createGain();
  wetA.gain.value = 0;
  wetB.gain.value = 0;
  convA.connect(wetA);
  convB.connect(wetB);
  wetA.connect(master);
  wetB.connect(master);

  const irCache = new Map();
  let activeIsA = true;
  let currentZone = null;

  function irFor(name) {
    let buf = irCache.get(name);
    if (!buf) {
      buf = impulseResponse(ctx, ZONES[name] || ZONES.open, name.length + 7);
      irCache.set(name, buf);
    }
    return buf;
  }

  function setZone(name, fade = 0.5) {
    if (!ZONES[name]) name = 'open';
    if (name === currentZone) return;
    const z = ZONES[name];
    const t = ctx.currentTime;
    const wet = z.wet * AUDIO.reverb.amount;
    const next = activeIsA ? convB : convA;
    const nextWet = activeIsA ? wetB : wetA;
    const curWet = activeIsA ? wetA : wetB;
    try {
      next.buffer = irFor(name);
    } catch { /* IR build failure → keep the current room */ }
    curWet.gain.cancelScheduledValues(t);
    curWet.gain.setValueAtTime(curWet.gain.value, t);
    curWet.gain.linearRampToValueAtTime(0.0001, t + fade * 0.5);
    nextWet.gain.cancelScheduledValues(t);
    nextWet.gain.setValueAtTime(nextWet.gain.value, t);
    nextWet.gain.linearRampToValueAtTime(Math.max(wet, 0.0001), t + fade);
    activeIsA = !activeIsA;
    currentZone = name;
  }

  function setReverbAmount(v) {
    const z = ZONES[currentZone || 'open'];
    const t = ctx.currentTime;
    const target = Math.max(0.0001, z.wet * v);
    // whichever convolver currently holds the audible crossfade level
    const activeWet = wetA.gain.value > wetB.gain.value ? wetA : wetB;
    activeWet.gain.cancelScheduledValues(t);
    activeWet.gain.setTargetAtTime(target, t, 0.1);
  }

  /* ---- Buses ---- */
  const buses = {};
  const busNames = ['music', 'sfx', 'ambience', 'ui'];
  for (const name of busNames) {
    const input = ctx.createGain();   // voices connect here
    const vol = ctx.createGain();     // settings volume
    const duck = ctx.createGain();    // stinger ducking (multiplicative)
    vol.gain.value = AUDIO.buses[name] ?? 1;
    duck.gain.value = 1;
    input.connect(vol);
    vol.connect(duck);
    duck.connect(master);
    // reverb send per bus
    const send = ctx.createGain();
    send.gain.value = AUDIO.reverb.sends[name] ?? 0.1;
    duck.connect(send);
    send.connect(convA);
    send.connect(convB);
    buses[name] = { input, vol, duck, send };
  }

  function setBusVolume(name, v) {
    const b = buses[name];
    if (!b) return;
    b.vol.gain.setTargetAtTime(Math.max(0, Math.min(2, v)), ctx.currentTime, 0.05);
  }

  /* ---- Ducking: called under every stinger ----
     Ambience gets pushed down hard (the stinger owns the moment),
     SFX a little (combat stays readable), music never (it *is* the
     sting's home bus). Hold briefly, then release smoothly. */
  function duckStinger(hold = AUDIO.duck.hold, release = AUDIO.duck.release) {
    const t = ctx.currentTime;
    for (const [name, amount] of [['ambience', AUDIO.duck.ambience], ['sfx', AUDIO.duck.sfx]]) {
      const g = buses[name].duck.gain;
      const target = 1 - amount;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.linearRampToValueAtTime(target, t + 0.06);
      g.setValueAtTime(target, t + 0.06 + hold);
      g.linearRampToValueAtTime(1, t + 0.06 + hold + release);
    }
  }

  /* ---- Spatialization: panner factories + listener ---- */
  function makePanner(pos, busName, model) {
    const p = ctx.createPanner();
    p.panningModel = model || AUDIO.spatial.oneShotModel;
    p.distanceModel = 'inverse';
    p.refDistance = AUDIO.spatial.refDistance;
    p.rolloffFactor = AUDIO.spatial.rolloff;
    p.maxDistance = AUDIO.spatial.maxDistance;
    setPannerPos(p, pos);
    if (buses[busName]) p.connect(buses[busName].input);
    return p;
  }

  function setPannerPos(p, pos) {
    const x = Number.isFinite(pos?.x) ? pos.x : 0;
    const y = Number.isFinite(pos?.y) ? pos.y : 0;
    const z = Number.isFinite(pos?.z) ? pos.z : 0;
    if (p.positionX) {
      // AudioParam form — smoothed so a moving emitter doesn't zipper
      const t = ctx.currentTime;
      p.positionX.setTargetAtTime(x, t, 0.02);
      p.positionY.setTargetAtTime(y, t, 0.02);
      p.positionZ.setTargetAtTime(z, t, 0.02);
    } else if (p.setPosition) {
      p.setPosition(x, y, z);
    }
  }

  /* The listener follows the camera. `up` is fixed world-up — the
     camera rig never rolls, so forwarding a real up-vector would only
     add noise to the HRTF decode. */
  function setListener(pos, fwd) {
    const L = ctx.listener;
    const t = ctx.currentTime;
    const x = Number.isFinite(pos?.x) ? pos.x : 0;
    const y = Number.isFinite(pos?.y) ? pos.y : 0;
    const z = Number.isFinite(pos?.z) ? pos.z : 0;
    const fx = Number.isFinite(fwd?.x) ? fwd.x : 0;
    const fy = Number.isFinite(fwd?.y) ? fwd.y : 0;
    const fz = Number.isFinite(fwd?.z) ? fwd.z : -1;
    if (L.positionX) {
      L.positionX.setTargetAtTime(x, t, 0.03);
      L.positionY.setTargetAtTime(y, t, 0.03);
      L.positionZ.setTargetAtTime(z, t, 0.03);
      L.forwardX.setTargetAtTime(fx, t, 0.03);
      L.forwardY.setTargetAtTime(fy, t, 0.03);
      L.forwardZ.setTargetAtTime(fz, t, 0.03);
      L.upX.setTargetAtTime(0, t, 0.05);
      L.upY.setTargetAtTime(1, t, 0.05);
      L.upZ.setTargetAtTime(0, t, 0.05);
    } else if (L.setPosition) {
      L.setPosition(x, y, z);
      L.setOrientation(fx, fy, fz, 0, 1, 0);
    }
  }

  function setMasterVolume(v) {
    master.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), ctx.currentTime, 0.05);
  }

  function dispose() {
    const nodes = [master, limiter, clip, convA, convB, wetA, wetB];
    for (const name of busNames) {
      const b = buses[name];
      nodes.push(b.input, b.vol, b.duck, b.send);
    }
    for (const n of nodes) {
      try { n.disconnect(); } catch { /* already gone */ }
    }
    irCache.clear();
  }

  return {
    buses,
    master,
    setBusVolume,
    setMasterVolume,
    setZone,
    setReverbAmount,
    duckStinger,
    makePanner,
    setPannerPos,
    setListener,
    get zone() { return currentZone; },
    dispose,
  };
}
