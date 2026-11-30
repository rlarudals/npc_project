// hologram-sync.js — main page side of the hologram link (sender)
//
// Sends the open model and its live rotation / zoom to hologram.html through BroadcastChannel.
// Both pages must be open in the SAME browser on the SAME origin (e.g. both on http://localhost:8000).
//
// Messages (channel 'varco-hologram' by default):
//   { model: '<id>' }                                   -> hologram loads that model
//   { type: 'transform', rotation: {x, y, z}, scale }   -> hologram follows rotation / zoom (~30 fps)
//   { type: 'clear' }                                   -> hologram goes empty
//   { type: 'preload', model }                          -> hologram goes empty and loads that model in the background
//   { type: 'request' }  (hologram -> main)             -> main re-sends the current model
//
// Usage:
//   import { createHologramSync } from './hologram-sync.js';
//   const holo = createHologramSync();
//   holo.setModel('gear');                         // when a model opens in the viewer
//   holo.sendTransform(view.rotX, view.rotY, view.zoom); // every rendered frame (throttled inside)
//   holo.clear();                                   // when the viewer closes / back to home

export function createHologramSync(channelName = 'varco-hologram', { fps = 30 } = {}) {
  const channel = new BroadcastChannel(channelName);
  let currentModelId = null;
  let lastBroadcast = 0;
  const minGap = 1000 / fps;

  function setModel(id) {
    currentModelId = id;
    if (id) channel.postMessage({ model: id });
  }

  // a model is being generated on the main page: hologram goes empty and quietly loads the file,
  // so that setModel() later (when the model appears) shows it at the same moment
  function preload(id) {
    currentModelId = null;
    channel.postMessage({ type: 'preload', model: id || null });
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
    currentModelId = null;            // a hologram 'request' now gets no model
    channel.postMessage({ type: 'clear' });
  }

  // hologram.html asks for the current model when it opens after the main page
  channel.onmessage = (e) => {
    if (e.data && e.data.type === 'request' && currentModelId) channel.postMessage({ model: currentModelId });
  };
  // main page closing / reloading: hologram goes empty
  window.addEventListener('pagehide', clear);

  return { setModel, preload, sendTransform, clear, get modelId() { return currentModelId; }, channel };
}
