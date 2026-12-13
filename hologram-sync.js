// hologram-sync.js — main page side of the hologram link (sender)
//
// Sends what the 3D viewer shows to hologram.html through BroadcastChannel, so the hologram mirrors it:
// the same meshes (split parts, built-in models, uploaded files), where every part is (assembled /
// exploded / laid out), which parts are hidden, the selected part, colours (stress plate), rotation and zoom.
// Both pages must be open in the SAME browser on the SAME origin (e.g. both on http://localhost:8000).
//
// Messages (channel 'varco-hologram' by default):
//   { type: 'snapshot', seq, attrs, texs, mats, geos, meshes, maxDim, rel, vis }  -> hologram builds this model
//   { type: 'state', seq, rel, vis, sel, dist, wire }  -> per-mesh matrices / visibility / selection (on change)
//   { type: 'attr', seq, id, array }                   -> one vertex attribute changed (stress colours)
//   { type: 'transform', rotation: {x, y, z}, scale }  -> hologram follows rotation / zoom (~30 fps)
//   { type: 'clear' }                                  -> hologram goes empty
//   { type: 'preload' }                                -> a new model is on its way: hologram goes empty
//   { model: '<id>' }                                  -> (fallback) hologram loads its own copy of that model
//   { type: 'request' }  (hologram -> main)            -> main re-sends the current model and its state

export function createHologramSync(channelName = 'varco-hologram', { fps = 30 } = {}) {
  const channel = new BroadcastChannel(channelName);
  let currentModelId = null;
  let snap = null;                 // last snapshot (its arrays are live, so a re-send carries current colours)
  let onRequest = null;
  let lastBroadcast = 0;
  const minGap = 1000 / fps;

  function setModel(id) {
    currentModelId = id; snap = null;
    if (id) channel.postMessage({ model: id });
  }
  // the whole model as the viewer has it; returns false if the browser could not copy it
  function setSnapshot(s) {
    try { channel.postMessage(s); } catch (e) { console.warn('[hologram] snapshot failed', e); return false; }
    snap = s; currentModelId = 'snapshot:' + s.seq;
    return true;
  }
  function send(msg) { if (snap) try { channel.postMessage(msg); } catch (e) {} }

  function preload() {
    currentModelId = null; snap = null;
    channel.postMessage({ type: 'preload' });
  }

  // rotX / rotY in radians (model rotation), zoom = camera distance factor (1 = fitted, <1 = closer)
  function sendTransform(rotX, rotY, zoom = 1) {
    if (!currentModelId) return;
    const now = performance.now();
    if (now - lastBroadcast < minGap) return;
    lastBroadcast = now;
    channel.postMessage({ type: 'transform', rotation: { x: rotX, y: rotY, z: 0 }, scale: zoom });
  }

  function clear() {
    currentModelId = null; snap = null;
    channel.postMessage({ type: 'clear' });
  }

  // hologram.html asks for the current model when it opens after the main page
  channel.onmessage = (e) => {
    if (!e.data || e.data.type !== 'request') return;
    if (snap) { try { channel.postMessage(snap); } catch (err) {} if (onRequest) onRequest(); }
    else if (currentModelId) channel.postMessage({ model: currentModelId });
  };
  // main page closing / reloading: hologram goes empty
  window.addEventListener('pagehide', clear);

  return {
    setModel, setSnapshot, send, preload, sendTransform, clear, channel,
    get modelId() { return currentModelId; },
    get seq() { return snap ? snap.seq : -1; },
    set onRequest(f) { onRequest = f; },
  };
}
