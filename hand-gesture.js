// hand-gesture.js — webcam hand control for a 3D model (MediaPipe Hand Landmarker)
//
// Same logic as VARCO EDU index.html. One hand. Poses follow the gesture guide:
//   ZOOM      OPEN hand (index, middle, ring straight) -> zoom in while held
//             FIST                                     -> zoom out while held
//   ROTATION  index finger pointing to the user's LEFT / RIGHT -> spin that way while held
//   TILT      index finger pointing UP / DOWN                  -> tilt that way while held (about +-60 deg)
//   TWO       index + middle straight, ring + pinky curled:
//               spread apart (V)  -> 'two-open'   (VARCO: load up while held)
//               held together     -> 'two-close'  (VARCO: load down while held)
//   no hand / other shape -> everything stays where it is
//
// Finger states come from MediaPipe's 3D world landmarks (metres, camera-aligned): a finger is straight
// when its joints line up and curled when they bend. Measured in 3D, so a finger pointing down, up or
// sideways is judged the same (a 2D tip-to-wrist distance called a down-pointing hand a fist).
// The pointing direction is the index finger as seen in the camera image, with hysteresis at 45 deg.
//
// Hand tracking runs in a Web Worker so MediaPipe never blocks 3D rendering. If the worker
// can't start, it falls back to the main thread. Needs a secure context (localhost or https)
// for the webcam, and internet for the MediaPipe CDN + model file.
//
// Usage:
//   import { createHandGesture } from './hand-gesture.js';
//   const gesture = createHandGesture({ video, overlay, target, view, clampRotX, clampZoom, onStatus });
//   gesture.pose === 'two-open' / 'two-close' -> raise / lower a value in your render loop
//   await gesture.start();   // asks for the camera the first time
//   gesture.stop();          // pauses tracking (camera stays open for a quick restart)
//   // in your render loop:
//   if (gesture.spinRate) { const d = gesture.spinRate * dt; target.rotY += d; view.rotY += d; }
//   if (gesture.tiltRate) target.rotX = clampRotX(target.rotX + gesture.tiltRate * dt);
//   view.rotX += (target.rotX - view.rotX) * (1 - Math.pow(1 - gesture.TILT_EASE, dt * 60));
//
// target / view: { rotX, rotY, zoom } objects you own. The module writes target.rotY (= view.rotY while
// spinning) and target.zoom (camera distance factor, 1 = fitted).

// ---------------- Tuning ----------------
const MP_VERSION = '0.10.14';
// MediaPipe is kept in the project (vendor/) so hand tracking works without internet. Absolute URL:
// the worker is a blob and cannot resolve relative paths.
const MP_BASE = new URL('vendor/mediapipe', document.baseURI).href;
const HAND_MODEL_REMOTE = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
// the hand model: vendor/hand_landmarker.task if it is in the project (offline), otherwise from Google
const HAND_MODEL_LOCAL = new URL('vendor/hand_landmarker.task', document.baseURI).href;
let HAND_MODEL_URL = HAND_MODEL_REMOTE;
const handModelReady = fetch(HAND_MODEL_LOCAL, { method: 'HEAD' })
  .then((r) => { if (r.ok) HAND_MODEL_URL = HAND_MODEL_LOCAL; }).catch(() => {});
// a little lower than MediaPipe's defaults (0.5) so a hand in dim light or at an angle is still found
const MP_OPTIONS = { numHands: 1, minHandDetectionConfidence: 0.35, minHandPresenceConfidence: 0.4, minTrackingConfidence: 0.35 };
// pose voting: the pose is the most common one over the last VOTE_MS (one odd frame never counts)
const VOTE_MS = 250;
// a hand lost for a moment (blur, dark frame) keeps its pose this long before everything stops
const LOST_GRACE_MS = 300;
// dark room: frames are brightened before tracking (gain from the average brightness, up to DARK_MAX_GAIN)
const DARK_TARGET = 115, DARK_MAX_GAIN = 2.6;

// Rotation / tilt while the index finger points left/right/up/down (rad/sec, eased in)
const SPIN_SPEED = 1.3;           // spin speed while pointing sideways
const TILT_SPEED = 0.9;           // tilt speed while pointing up / down
const RATE_RAMP_S = 0.25;         // reach full speed over this long (no jerk when a pose starts)
const TILT_EASE = 0.3;            // tilt smoothing (use it in your render loop)
const ROT_Y_DIR = 1;              // set to -1 to reverse left/right
const ROT_X_DIR = 1;              // 1: pointing up -> top of model tilts toward you. Set -1 if it feels reversed
// Pointing direction (3D index finger MCP -> tip)
const DIR_SWITCH = 1.35;          // to switch sideways <-> up/down the other axis must win by this ratio
const DIR_TOWARD_CAMERA_2D = 0.45; // index (MCP -> tip) shorter than this x palm length in the image: pointing at the camera
// Zoom while open hand / fist is held
const ZOOM_SPEED = 0.45;          // model scale change per second
const ZOOM_SCALE_MIN = 0.5;
const ZOOM_SCALE_MAX = 2.5;
// Finger state from the 3D joint angles (sum of the bends at the PIP and DIP joints, degrees)
const STRAIGHT_DEG = 60;          // bent less than this = straight
const CURLED_DEG = 75;            // bent more than this = curled (between = unsure)
// ...and from how far the tip reaches: MCP-to-tip distance / finger length (1 = fully straight).
// Works even when MediaPipe's joint angles are noisy (hand turned, back of the hand to the camera).
const EXT_STRAIGHT = 0.82;        // reach above this = straight
const EXT_CURLED = 0.7;           // reach below this = curled
// Fallback in the camera image: the index alone is this many times longer than middle / ring -> pointing
const POINT_2D_RATIO = 1.4;
// Two fingers (index + middle): angle between them in 3D, with hysteresis
const TWO_OPEN_DEG = 18;          // wider than this -> V (spread)
const TWO_CLOSE_DEG = 10;         // narrower than this -> together
const POSE_STABLE_MS = 150;       // a new pose must hold this long before it takes effect
const ZOOM_STABLE_MS = 300;       // open hand / fist (zoom) must hold longer: passing shapes while pointing must not zoom
const ZOOM_AFTER_POINT_MS = 500;  // ...and longer still right after pointing (turning the hand to point elsewhere)
// open hand (zoom in) also needs middle and ring to look long in the image, compared with the index
const OPEN_2D_RATIO = 0.65;
const IDLE_MS = 2000;             // no hand this long -> isControlling() turns false (resume auto-rotate)
const WORKER_INIT_TIMEOUT_MS = 20000;
// Where MediaPipe runs inside the worker. CPU by default: on an old Mac the GPU is already busy drawing the
// 3D model (and the hologram window), and sharing it made hand tracking stall. Open the site once with
// ?hand=gpu or ?hand=cpu to switch (remembered in this browser).
const HAND_DELEGATE = (() => {
  try {
    const q = new URLSearchParams(location.search).get('hand');
    if (q === 'gpu' || q === 'cpu') localStorage.setItem('varco-hand', q);
    return (localStorage.getItem('varco-hand') || 'cpu').toUpperCase();
  } catch (e) { return 'CPU'; }
})();
// Webcam request: ideal values only. High-resolution cameras (many Arducam models) would otherwise
// deliver large frames that slow MediaPipe down and make hand tracking stutter.
// Low-spec mode (old iMac): open the site once with ?lite to turn it on, ?lite=0 to turn it off.
// Remembered in localStorage, so the hologram window and later visits use it too.
function liteMode() {
  try {
    const q = new URLSearchParams(location.search);
    if (q.has('lite')) { const on = q.get('lite') !== '0'; if (on) localStorage.setItem('varco-lite', '1'); else localStorage.removeItem('varco-lite'); return on; }
    return localStorage.getItem('varco-lite') === '1';
  } catch (e) { return false; }
}
const LITE = liteMode();
// lite: smaller camera frames and at most ~15 hand detections per second (MediaPipe is the heaviest part)
const CAM_WIDTH = 640, CAM_HEIGHT = 480, CAM_FPS = 30;   // hand tracking only needs a small picture (old iMac: big frames were slow)
// lite: the worker gets small frames (MediaPipe shrinks them to ~224 px anyway, so it does not lose accuracy,
// but copying a full camera frame every time is slow on an old Mac). The worker runs as fast as it can
// (one frame at a time, off the main thread). Only the slow main-thread fallback is throttled.
// frames go to the tracker at the camera's own size (640x480): smaller frames lost accuracy for a hand far from the camera
const DETECT_MIN_MS = 66;          // main-thread fallback only

const FINGERS = { index: [5, 6, 7, 8], middle: [9, 10, 11, 12], ring: [13, 14, 15, 16], pinky: [17, 18, 19, 20] };
const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],         // thumb
  [0, 5], [5, 6], [6, 7], [7, 8],         // index
  [0, 9], [9, 10], [10, 11], [11, 12],    // middle
  [0, 13], [13, 14], [14, 15], [15, 16],  // ring
  [0, 17], [17, 18], [18, 19], [19, 20],  // pinky
  [5, 9], [9, 13], [13, 17],              // palm
];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sub = (a, b) => [a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0)];
const len = (v) => Math.hypot(v[0], v[1], v[2]);
const dist = (a, b) => len(sub(a, b));
function angleDeg(u, v) {
  const d = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / ((len(u) * len(v)) || 1e-9);
  return Math.acos(clamp(d, -1, 1)) * 180 / Math.PI;
}
// Classic worker + the CommonJS bundle, because MediaPipe's WASM loader needs importScripts,
// which module workers don't allow.
const HAND_WORKER_SRC = `
self.module = { exports: {} }; self.exports = self.module.exports;
let lm = null;
self.onmessage = async (e) => {
  const d = e.data;
  if (d.type === 'init') {
    try {
      importScripts(d.base + '/vision_bundle.cjs');
      const { FilesetResolver, HandLandmarker } = self.module.exports;
      const fileset = await FilesetResolver.forVisionTasks(d.base + '/wasm');
      const opts = (delegate) => Object.assign({ baseOptions: { modelAssetPath: d.model, delegate }, runningMode: 'VIDEO' }, d.options);
      const first = d.delegate === 'GPU' ? 'GPU' : 'CPU', second = first === 'GPU' ? 'CPU' : 'GPU';
      let used = first;
      try { lm = await HandLandmarker.createFromOptions(fileset, opts(first)); }
      catch (err1) { lm = await HandLandmarker.createFromOptions(fileset, opts(second)); used = second; }
      self.postMessage({ type: 'ready', delegate: used });
    } catch (err) {
      self.postMessage({ type: 'error', message: String((err && err.message) || err) });
    }
  } else if (d.type === 'frame') {
    let landmarks = [], world = [];
    const t0 = performance.now();
    try { if (lm) { const r = lm.detectForVideo(d.bitmap, d.ts); landmarks = r.landmarks; world = r.worldLandmarks || []; } } catch (err) {}
    d.bitmap.close();
    self.postMessage({ type: 'result', landmarks, world, ms: performance.now() - t0 });
  }
};`;

/**
 * @param {object} o
 * @param {HTMLVideoElement} o.video     webcam preview (<video muted playsinline autoplay>)
 * @param {HTMLCanvasElement} [o.overlay] canvas on top of the video for the hand skeleton
 * @param {{rotX:number, rotY:number, zoom:number}} o.target  where the model should go
 * @param {{rotX:number, rotY:number, zoom:number}} o.view    where the model is now
 * @param {(x:number)=>number} [o.clampRotX]
 * @param {(z:number)=>number} [o.clampZoom]
 * @param {(s:{pose:string, hands:number, spinRate:number, tiltRate:number, zooming:number, running:boolean})=>void} [o.onStatus]
 */
export function createHandGesture({ video, overlay = null, target, view, clampRotX = (x) => x, clampZoom = (z) => z, onStatus = () => {} }) {
  const ctx = overlay ? overlay.getContext('2d') : null;

  let landmarker = null;     // main-thread fallback
  let handWorker = null;     // worker, once ready
  let workerBusy = false;    // one frame in flight at a time; newer camera frames are skipped meanwhile
  let camStream = null;
  let running = false;
  let detectRaf = null, lastVideoTime = -1, lastDetectAt = 0;
  let startToken = 0;

  // state
  let spinRate = 0;          // rad/sec, apply every rendered frame
  let tiltRate = 0;          // rad/sec, apply every rendered frame
  let zooming = 0;           // +1 in, -1 out, 0 none
  let lastZoomT = 0;
  let rateSince = 0;         // when the current spin / tilt pose started (ramp)
  let pointDir = '';         // last pointing direction (hysteresis)
  let twoState = '';         // last two-finger state (hysteresis)
  let pose = '', poseCandidate = '', poseSince = 0;
  let handCount = 0;
  let lastPointAt = -Infinity;   // last time the raw pose was pointing
  let lastHandsAt = -Infinity;

  function status() { onStatus({ pose, hands: handCount, spinRate, tiltRate, zooming, running }); }

  function drawHandSkeletons(hands) {
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = overlay.offsetWidth, h = overlay.offsetHeight;
    if (overlay.width !== Math.round(w * dpr)) { overlay.width = Math.round(w * dpr); overlay.height = Math.round(h * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!hands) return;
    for (const lm of hands) {
      ctx.strokeStyle = 'rgba(246, 244, 244, 0.8)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (const [i, j] of HAND_CONNECTIONS) {
        ctx.moveTo(lm[i].x * w, lm[i].y * h);
        ctx.lineTo(lm[j].x * w, lm[j].y * h);
      }
      ctx.stroke();
      ctx.fillStyle = '#FF7517';
      for (const p of lm) { ctx.beginPath(); ctx.arc(p.x * w, p.y * h, 2, 0, 2 * Math.PI); ctx.fill(); }
    }
  }

  // Poses (checked in this order):
  //   'fist'                      index, middle, ring, pinky all curled
  //   'open'                      index, middle, ring straight
  //   'two-open' / 'two-close'    index + middle straight (ring, pinky not): spread (V) / held together
  //   'point-left/right/up/down'  index straight, middle / ring / pinky not straight; by the finger direction
  //   'point-fwd'                 index pointing at the camera (no action)
  //   'other'                     anything else (no action)
  // wl: world landmarks (metres) or, if missing, image landmarks with the x axis scaled to the image aspect.
  function fingerBend(wl, [m, p, d, t]) {
    return angleDeg(sub(wl[p], wl[m]), sub(wl[d], wl[p])) + angleDeg(sub(wl[d], wl[p]), sub(wl[t], wl[d]));
  }
  function fingerReach(pts, [m, p, d, t]) {
    const L = dist(pts[m], pts[p]) + dist(pts[p], pts[d]) + dist(pts[d], pts[t]);
    return dist(pts[m], pts[t]) / (L || 1e-9);
  }
  // pointing direction from the index finger as it appears in the camera image (MCP -> tip)
  function pointPose(pts, wl) {
    const vx = pts[8].x - pts[5].x, vy = pts[8].y - pts[5].y;
    const palm = Math.hypot(pts[9].x - pts[0].x, pts[9].y - pts[0].y) || 1e-6;
    const v3 = wl ? sub(wl[8], wl[5]) : null, depth = v3 ? Math.abs(v3[2]) / (len(v3) || 1e-9) : 0;
    // at the camera: short in the image, or mostly depth in 3D while not long in the image
    if (Math.hypot(vx, vy) / palm < DIR_TOWARD_CAMERA_2D || (depth > 0.8 && Math.hypot(vx, vy) / palm < 0.75)) { pointDir = ''; return 'point-fwd'; }
    let horiz = Math.abs(vx) > Math.abs(vy);
    if (pointDir === 'h') horiz = !(Math.abs(vy) > Math.abs(vx) * DIR_SWITCH);   // stay sideways until up/down clearly wins
    else if (pointDir === 'v') horiz = Math.abs(vx) > Math.abs(vy) * DIR_SWITCH;
    pointDir = horiz ? 'h' : 'v';
    // camera image is not mirrored: +x in the image = the user's LEFT; +y = down
    if (horiz) return vx < 0 ? 'point-right' : 'point-left';
    return vy < 0 ? 'point-up' : 'point-down';
  }
  function classifyPose(wl, img) {
    const bend = {}, straight = {}, curled = {}, reach = {};
    for (const [name, idx] of Object.entries(FINGERS)) {
      bend[name] = fingerBend(wl, idx);
      reach[name] = fingerReach(wl, idx);
      straight[name] = bend[name] < STRAIGHT_DEG || reach[name] > EXT_STRAIGHT;
      curled[name] = bend[name] > CURLED_DEG && reach[name] < EXT_STRAIGHT || reach[name] < EXT_CURLED;
      if (straight[name] && curled[name]) straight[name] = reach[name] > EXT_STRAIGHT;   // reach decides a tie
    }
    if (window.varcoGestureDebug) console.log('[gesture]', Object.keys(FINGERS).map((f) => f + ' ' + Math.round(bend[f]) + '° ' + reach[f].toFixed(2)).join(' | '));
    const others = ['middle', 'ring', 'pinky'];
    // the camera image: the index clearly the only long finger -> it is pointing, never a fist or an open hand
    // (pointing sideways or down, the 3D angles of the index are often guessed as bent)
    const L2 = img ? (a, b) => Math.hypot(img[a].x - img[b].x, img[a].y - img[b].y) : null;
    const pointing2D = !!img && L2(5, 8) > Math.max(L2(9, 12), L2(13, 16)) * POINT_2D_RATIO;
    if (pointing2D) return pointPose(img, wl);   // the image wins: 3D often misreads curled fingers as straight when pointing sideways
    if (curled.index && others.every((f) => !straight[f]) && others.filter((f) => curled[f]).length >= 2) return 'fist';
    if (straight.index && straight.middle && straight.ring) {
      // open hand only if middle and ring also look long in the image (a pointing hand's curled fingers
      // can be read as straight in 3D for a moment)
      if (!img || Math.min(L2(9, 12), L2(13, 16)) > L2(5, 8) * OPEN_2D_RATIO) return 'open';
      pointDir = ''; return 'other';
    }
    if (straight.index && straight.middle && !straight.ring && !straight.pinky) {
      const ang = angleDeg(sub(wl[8], wl[5]), sub(wl[12], wl[9]));
      let open = ang > (TWO_OPEN_DEG + TWO_CLOSE_DEG) / 2;
      if (twoState === 'open') open = ang > TWO_CLOSE_DEG;            // stay V until clearly together
      else if (twoState === 'close') open = ang > TWO_OPEN_DEG;       // stay together until clearly V
      twoState = open ? 'open' : 'close';
      return open ? 'two-open' : 'two-close';
    }
    twoState = '';
    if (straight.index && others.every((f) => !straight[f])) return pointPose(img || wl, wl);
    // 2D fallback: the index clearly the only long finger in the image (e.g. pointing down, back of the hand
    // to the camera, where the 3D joints of the curled fingers are guessed badly)
    if (pointing2D) return pointPose(img, wl);
    pointDir = '';
    return 'other';
  }
  let world = false;   // classify had real world landmarks this frame

  // most common pose over the last VOTE_MS
  const votes = [];
  function vote(p, now) {
    votes.push({ p, t: now });
    while (votes.length && now - votes[0].t > VOTE_MS) votes.shift();
    const c = {}; let best = p, bestN = 0;
    for (const v of votes) { c[v.p] = (c[v.p] || 0) + 1; if (c[v.p] > bestN || (c[v.p] === bestN && v.p === p)) { best = v.p; bestN = c[v.p]; } }
    return best;
  }
  // dark room: measure the average brightness twice a second on a tiny copy, and brighten frames to match
  let gain = 1, lastLumaAt = 0, lumaCv = null, frameCv = null;
  function measureLight(now) {
    if (now - lastLumaAt < 500) return;
    lastLumaAt = now;
    try {
      if (!lumaCv) { lumaCv = document.createElement('canvas'); lumaCv.width = 32; lumaCv.height = 24; }
      const c = lumaCv.getContext('2d', { willReadFrequently: true });
      c.drawImage(video, 0, 0, 32, 24);
      const d = c.getImageData(0, 0, 32, 24).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const mean = sum / (d.length / 4);
      const want = clamp(DARK_TARGET / Math.max(mean, 8), 1, DARK_MAX_GAIN);
      gain += (want - gain) * 0.5;
    } catch (e) { gain = 1; }
  }
  // the frame to track: the video itself, or a brightened copy when the room is dark
  function trackFrame() {
    measureLight(performance.now());
    if (gain < 1.12) return video;
    const w = video.videoWidth || 640, h = video.videoHeight || 480;
    if (!frameCv) frameCv = document.createElement('canvas');
    if (frameCv.width !== w || frameCv.height !== h) { frameCv.width = w; frameCv.height = h; }
    const c = frameCv.getContext('2d');
    c.filter = 'brightness(' + gain.toFixed(2) + ') contrast(1.12)';
    c.drawImage(video, 0, 0, w, h);
    return frameCv;
  }
  function resetHandState() {
    zooming = 0; lastZoomT = 0; spinRate = 0; tiltRate = 0; pointDir = '';
    twoState = '';
    pose = ''; poseCandidate = ''; handCount = 0;
  }

  // hands: array of 21-landmark arrays in normalized camera-image coords (x right, y down, not mirrored)
  // worlds: the same hands in metres (MediaPipe world landmarks), may be missing
  function onHandResults(hands, worlds) {
    const n = hands ? hands.length : 0;
    handCount = n;
    drawHandSkeletons(hands);
    const now = performance.now();
    if (n === 0) {
      if (now - lastHandsAt < LOST_GRACE_MS) { handCount = 1; status(); return; }   // a frame or two without the hand: keep going
      resetHandState(); votes.length = 0; status(); return;           // keep zoom where it is
    }
    lastHandsAt = now;
    const h = hands[0];
    world = !!(worlds && worlds[0] && worlds[0].length === 21);
    const aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9;
    const wl = world ? worlds[0] : h.map((p) => ({ x: p.x * aspect, y: p.y, z: (p.z || 0) * aspect }));

    // debounce: switch pose only after the new one has held for POSE_STABLE_MS
    const img = h.map((p) => ({ x: p.x * aspect, y: p.y }));
    const raw = vote(classifyPose(wl, img), now);
    if (raw !== poseCandidate) { poseCandidate = raw; poseSince = now; }
    if (raw.startsWith('point')) lastPointAt = now;
    const zoomPose = raw === 'open' || raw === 'fist';
    const need = !zoomPose ? POSE_STABLE_MS : (now - lastPointAt < ZOOM_AFTER_POINT_MS + ZOOM_STABLE_MS ? ZOOM_AFTER_POINT_MS : ZOOM_STABLE_MS);
    if (raw !== pose && now - poseSince >= need) { pose = raw; rateSince = now; }

    // ---- Rotation / tilt: index pointing sideways / up / down, eased in ----
    const ramp = clamp((now - rateSince) / 1000 / RATE_RAMP_S, 0, 1);
    spinRate = pose === 'point-right' ? SPIN_SPEED * ROT_Y_DIR * ramp : pose === 'point-left' ? -SPIN_SPEED * ROT_Y_DIR * ramp : 0;
    tiltRate = pose === 'point-up' ? TILT_SPEED * ROT_X_DIR * ramp : pose === 'point-down' ? -TILT_SPEED * ROT_X_DIR * ramp : 0;
    if (spinRate) target.rotY = view.rotY;        // spin is added in your render loop

    // ---- Zoom: OPEN -> in, FIST -> out, gradual while held ----
    zooming = pose === 'open' ? 1 : pose === 'fist' ? -1 : 0;
    const dt = lastZoomT ? Math.min((now - lastZoomT) / 1000, 0.2) : 0;
    lastZoomT = now;
    if (zooming) {
      const scale = clamp(1 / target.zoom + zooming * ZOOM_SPEED * dt, ZOOM_SCALE_MIN, ZOOM_SCALE_MAX);
      target.zoom = clampZoom(1 / scale);         // target.zoom is camera distance (= 1 / scale)
    }
    status();
  }

  function startHandWorker() {
    return new Promise((resolve, reject) => {
      let w;
      try { w = new Worker(URL.createObjectURL(new Blob([HAND_WORKER_SRC], { type: 'text/javascript' }))); }
      catch (err) { reject(err); return; }
      const timer = setTimeout(() => { w.terminate(); reject(new Error('hand worker init timeout')); }, WORKER_INIT_TIMEOUT_MS);
      w.onerror = (ev) => { clearTimeout(timer); w.terminate(); reject(new Error(ev.message || 'hand worker error')); };
      w.onmessage = (e) => {
        const d = e.data;
        if (d.type === 'ready') {
          clearTimeout(timer);
          console.info('[gesture] 손 인식 엔진:', d.delegate, '(바꾸려면 주소 뒤에 ?hand=gpu 또는 ?hand=cpu)');
          w.onmessage = (ev) => {
            if (ev.data.type !== 'result') return;
            workerBusy = false;
            stat(ev.data.ms);
            if (running) { onHandResults(ev.data.landmarks, ev.data.world); tryDetect(); }   // next frame right away
          };
          resolve(w);
        } else if (d.type === 'error') {
          clearTimeout(timer); w.terminate(); reject(new Error(d.message));
        }
      };
      w.postMessage({ type: 'init', base: MP_BASE, model: HAND_MODEL_URL, options: MP_OPTIONS, delegate: HAND_DELEGATE });
    });
  }

  async function ensureLandmarker() {
    if (handWorker || landmarker) return;
    await handModelReady;                         // local model file first (offline), else Google
    try { handWorker = await startHandWorker(); console.info('[gesture] 손 인식: 워커 (빠름)'); return; }
    catch (err) { console.warn('[gesture] 손 인식 워커 실패 → 메인 스레드로 (느림). serve.py가 최신인지 확인:', err && err.message); }
    const { FilesetResolver, HandLandmarker } = await import(`${MP_BASE}/vision_bundle.mjs`);
    const fileset = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
    const opts = (delegate) => ({ baseOptions: { modelAssetPath: HAND_MODEL_URL, delegate }, runningMode: 'VIDEO', ...MP_OPTIONS });
    try { landmarker = await HandLandmarker.createFromOptions(fileset, opts('GPU')); }
    catch { landmarker = await HandLandmarker.createFromOptions(fileset, opts('CPU')); }
  }

  // Prefer the USB camera plugged into the Mac over the built-in webcam.
  // Found by label, never by a stored deviceId (that changes with the USB port or cleared site data).
  //   1st: label contains "arducam"   2nd: label contains "usb"
  //   3rd: any other camera that is not the built-in one (FaceTime / Built-in), an iPhone or a virtual camera
  const BUILT_IN = /facetime|built-?in|integrated|내장|iphone|continuity|virtual|obs/i;
  function pickUsbCamera(devices) {
    const cams = devices.filter((d) => d.kind === 'videoinput' && d.label);
    return cams.find((d) => /arducam/i.test(d.label))
      || cams.find((d) => /usb/i.test(d.label) && !BUILT_IN.test(d.label))
      || cams.find((d) => !BUILT_IN.test(d.label))
      || null;
  }

  async function startCamera() {
    if (camStream) return;
    const size = { width: { ideal: CAM_WIDTH }, height: { ideal: CAM_HEIGHT }, frameRate: { ideal: CAM_FPS } };
    const open = (extra) => navigator.mediaDevices.getUserMedia({ video: Object.assign({}, size, extra), audio: false });
    const stopAll = (s) => { if (s) s.getTracks().forEach((t) => t.stop()); };
    const list = async () => { try { return await navigator.mediaDevices.enumerateDevices(); } catch (err) { return []; } };

    // labels are only filled in after camera permission; if they are empty, open the default camera once to get it
    let stream = null;
    let devices = await list();
    if (!devices.some((d) => d.kind === 'videoinput' && d.label)) {
      stream = await open({});
      devices = await list();
    }

    const usb = pickUsbCamera(devices);
    const currentId = stream ? (stream.getVideoTracks()[0]?.getSettings?.().deviceId || '') : '';
    if (usb && usb.deviceId !== currentId) {
      stopAll(stream); stream = null;              // release the first camera before opening the USB one
      try {
        stream = await open({ deviceId: { exact: usb.deviceId } });
      } catch (err) {
        console.warn('[gesture] USB 카메라를 열 수 없어 기본 카메라를 씁니다:', err);
      }
    } else if (!usb) {
      console.warn('[gesture] USB 카메라를 찾지 못해 기본 카메라를 씁니다. 연결된 카메라:',
        devices.filter((d) => d.kind === 'videoinput').map((d) => d.label || '(이름 없음)'));
    }
    if (!stream) stream = await open({});

    // report which camera is actually in use
    const track = stream.getVideoTracks()[0];
    const st = track && track.getSettings ? track.getSettings() : {};
    console.log('[gesture] 사용 중인 카메라:', (track && track.label) || '(이름 없음)',
      st.width && st.height ? `${st.width}x${st.height}@${Math.round(st.frameRate || 0)}fps` : '');

    camStream = stream;
    video.srcObject = camStream;
    await video.play();
  }

  // speed log every 5 s (console): how many detections per second and how long each took
  let statN = 0, statMs = 0, statT = 0;
  function stat(ms) {
    const now = performance.now();
    if (!statT) statT = now;
    statN++; statMs += ms || 0;
    if (now - statT > 5000) {
      console.info('[gesture] 초당 ' + (statN * 1000 / (now - statT)).toFixed(1) + '번 인식, 한 번에 ' + Math.round(statMs / statN) + 'ms, 밝기 보정 x' + gain.toFixed(2));
      statN = 0; statMs = 0; statT = now;
    }
  }
  function detectLoop() {
    detectRaf = requestAnimationFrame(detectLoop);
    tryDetect();
  }
  function tryDetect() {
    if (!running) return;
    if (video.readyState < 2 || video.currentTime === lastVideoTime) return; // only new camera frames
    if (handWorker) {
      if (workerBusy) return;                     // previous frame still processing: skip, never queue
      lastVideoTime = video.currentTime;
      lastDetectAt = performance.now();
      workerBusy = true;
      const ts = performance.now();
      createImageBitmap(trackFrame()).then((bitmap) => {
        handWorker.postMessage({ type: 'frame', bitmap, ts }, [bitmap]);
      }).catch(() => { workerBusy = false; });
    } else if (landmarker) {
      if (DETECT_MIN_MS && performance.now() - lastDetectAt < DETECT_MIN_MS) return;   // lite: main thread is busy drawing too
      lastVideoTime = video.currentTime;
      lastDetectAt = performance.now();
      const t0 = performance.now();
      const r = landmarker.detectForVideo(trackFrame(), performance.now());
      stat(performance.now() - t0);
      onHandResults(r.landmarks, r.worldLandmarks);
    }
  }

  /** Start camera + tracking. Rejects if the camera is denied or MediaPipe can't load. */
  async function start() {
    const my = ++startToken;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera API unavailable (open via localhost or https)');
    await Promise.all([startCamera(), ensureLandmarker()]);
    if (video.paused) video.play().catch(() => {});
    if (my !== startToken) return;                // stop() was called meanwhile
    running = true;
    if (detectRaf === null) detectRaf = requestAnimationFrame(detectLoop);
    status();
  }

  /** Pause tracking. The webcam stays open so start() again is instant. */
  function stop() {
    startToken++;
    running = false;
    if (detectRaf !== null) { cancelAnimationFrame(detectRaf); detectRaf = null; }
    resetHandState();
    drawHandSkeletons(null);
    status();
  }

  /** stop() + close the webcam and the worker. */
  function destroy() {
    stop();
    camStream?.getTracks().forEach((t) => t.stop());
    camStream = null;
    video.srcObject = null;
    handWorker?.terminate();
    handWorker = null;
  }

  return {
    start, stop, destroy,
    onHandResults,                               // feed synthetic landmarks for testing
    get spinRate() { return spinRate; },
    get tiltRate() { return tiltRate; },
    get pose() { return pose; },
    get running() { return running; },
    /** true while a hand was seen within the last 2 s (pause auto-rotate meanwhile) */
    isControlling() { return running && performance.now() - lastHandsAt < IDLE_MS; },
    TILT_EASE,
  };
}
