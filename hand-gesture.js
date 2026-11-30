// hand-gesture.js — webcam hand control for a 3D model (MediaPipe Hand Landmarker)
//
// Same logic as VARCO EDU index.html. One hand, only what a 2D webcam detects reliably:
//   POINT (index finger only):
//     fingertip left/right of centre -> continuous spin (joystick: further = faster, centre = stop)
//     hand (palm centre) up/down     -> absolute tilt (position = angle, about +-60 deg)
//   OPEN hand (all fingers) -> zoom in gradually while held, rotation frozen
//   FIST                    -> zoom out gradually while held, rotation frozen
//   no hand -> zoom stays where it is
//
// Hand tracking runs in a Web Worker so MediaPipe never blocks 3D rendering. If the worker
// can't start, it falls back to the main thread. Needs a secure context (localhost or https)
// for the webcam, and internet for the MediaPipe CDN + model file.
//
// Usage (see example.html):
//   import { createHandGesture } from './hand-gesture.js';
//   const gesture = createHandGesture({ video, overlay, target, view, clampRotX, clampZoom, onStatus });
//   await gesture.start();   // asks for the camera the first time
//   gesture.stop();          // pauses tracking (camera stays open for a quick restart)
//   // in your render loop:
//   if (gesture.spinRate) { const d = gesture.spinRate * dt; target.rotY += d; view.rotY += d; }
//   view.rotX += (target.rotX - view.rotX) * (1 - Math.pow(1 - gesture.TILT_EASE, dt * 60));
//
// target / view: { rotX, rotY, zoom } objects you own. The module writes target.rotX (tilt),
// target.rotY (= view.rotY while pointing) and target.zoom (camera distance factor, 1 = fitted).

// ---------------- Tuning ----------------
const MP_VERSION = '0.10.14';
const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
const HAND_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const MP_OPTIONS = { numHands: 1, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.4 };

// Left/right: joystick-style continuous spin
const SPIN_DEAD_ZONE = 0.05;      // finger within this of the centre -> no spin
const SPIN_GAIN = 0.04 * 60;      // rad/sec per unit of offset beyond the dead zone (= 0.04 per frame at 60fps)
// Up/down: absolute tilt over the ROT_AREA band, from the palm centre (landmark 9)
const ROT_AREA_MIN = 0.25;        // hand at face level   (0.25) -> full tilt up (top of model)
const ROT_AREA_MAX = 0.65;        // hand at waist level  (0.65) -> full tilt down; level at 0.45
const TILT_EASE = 0.3;            // tilt smoothing (use it in your render loop)
const TILT_DEAD_ZONE = 0.08;      // ignore small moves around level (fraction of the tilt band)
const Y_HISTORY_MAX = 5;          // average hand height over this many camera frames
const ROT_X_RANGE = Math.PI * 0.67; // vertical: about +-60 deg
const ROT_Y_DIR = 1;              // set to -1 to reverse left/right
const ROT_X_DIR = 1;              // 1: hand up -> top of model shows. Set -1 if it feels reversed
// TILT_ANCHOR = true: use the height where the finger first appears as 'level'
// (moving TILT_SPAN up/down from there reaches +-60 deg) instead of the fixed band.
const TILT_ANCHOR = false;
const TILT_SPAN = 0.25;
// Zoom while open hand / fist is held
const ZOOM_SPEED = 0.45;          // model scale change per second
const ZOOM_SCALE_MIN = 0.5;
const ZOOM_SCALE_MAX = 2.5;
// Pose detection: fingertip-to-wrist distance in palm lengths (scale invariant)
const FINGER_STRAIGHT = 1.45;     // above this = straight finger
const POSE_STABLE_MS = 150;       // a new pose must hold this long before it takes effect
const IDLE_MS = 2000;             // no hand this long -> isControlling() turns false (resume auto-rotate)
const WORKER_INIT_TIMEOUT_MS = 20000;
// Webcam request: ideal values only. High-resolution cameras (many Arducam models) would otherwise
// deliver large frames that slow MediaPipe down and make hand tracking stutter.
const CAM_WIDTH = 1280, CAM_HEIGHT = 720, CAM_FPS = 30;

const FINGER_TIPS = { index: 8, middle: 12, ring: 16, pinky: 20 };
const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],         // thumb
  [0, 5], [5, 6], [6, 7], [7, 8],         // index
  [0, 9], [9, 10], [10, 11], [11, 12],    // middle
  [0, 13], [13, 14], [14, 15], [15, 16],  // ring
  [0, 17], [17, 18], [18, 19], [19, 20],  // pinky
  [5, 9], [9, 13], [13, 17],              // palm
];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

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
      try { lm = await HandLandmarker.createFromOptions(fileset, opts('GPU')); }
      catch (gpuErr) { lm = await HandLandmarker.createFromOptions(fileset, opts('CPU')); }
      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({ type: 'error', message: String((err && err.message) || err) });
    }
  } else if (d.type === 'frame') {
    let landmarks = [];
    try { if (lm) landmarks = lm.detectForVideo(d.bitmap, d.ts).landmarks; } catch (err) {}
    d.bitmap.close();
    self.postMessage({ type: 'result', landmarks });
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
 * @param {(s:{pose:string, hands:number, spinRate:number, zooming:number, running:boolean})=>void} [o.onStatus]
 */
export function createHandGesture({ video, overlay = null, target, view, clampRotX = (x) => x, clampZoom = (z) => z, onStatus = () => {} }) {
  const ctx = overlay ? overlay.getContext('2d') : null;

  let landmarker = null;     // main-thread fallback
  let handWorker = null;     // worker, once ready
  let workerBusy = false;    // one frame in flight at a time; newer camera frames are skipped meanwhile
  let camStream = null;
  let running = false;
  let detectRaf = null, lastVideoTime = -1;
  let startToken = 0;

  // state
  let spinRate = 0;          // rad/sec, apply every rendered frame
  let zooming = 0;           // +1 in, -1 out, 0 none
  let lastZoomT = 0;
  let tiltNeutralY = null;
  let yHistory = [];
  let pose = '', poseCandidate = '', poseSince = 0;
  let handCount = 0;
  let lastHandsAt = -Infinity;

  function status() { onStatus({ pose, hands: handCount, spinRate, zooming, running }); }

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

  //   'point' = index straight, middle/ring/pinky curled -> rotate
  //   'open'  = index, middle, ring straight             -> zoom in
  //   'fist'  = all four curled                          -> zoom out
  //   'other' = anything in between                      -> nothing
  function classifyPose(lm) {
    const w = lm[0];
    const palm = Math.hypot(lm[9].x - w.x, lm[9].y - w.y) || 1e-6;
    const straight = {};
    for (const [name, i] of Object.entries(FINGER_TIPS)) {
      straight[name] = Math.hypot(lm[i].x - w.x, lm[i].y - w.y) / palm > FINGER_STRAIGHT;
    }
    const count = straight.index + straight.middle + straight.ring + straight.pinky;
    if (count === 0) return 'fist';
    if (straight.index && !straight.middle && !straight.ring) return 'point';
    if (straight.index && straight.middle && straight.ring) return 'open';
    return 'other';
  }

  function resetHandState() {
    zooming = 0; lastZoomT = 0; tiltNeutralY = null; spinRate = 0; yHistory = [];
    pose = ''; poseCandidate = ''; handCount = 0;
  }

  // hands: array of 21-landmark arrays in normalized camera-image coords (x right, y down, not mirrored)
  function onHandResults(hands) {
    const n = hands ? hands.length : 0;
    handCount = n;
    drawHandSkeletons(hands);
    const now = performance.now();
    if (n === 0) { resetHandState(); status(); return; }   // keep zoom where it is
    lastHandsAt = now;
    const h = hands[0];

    // debounce: switch pose only after the new one has held for POSE_STABLE_MS
    const raw = classifyPose(h);
    if (raw !== poseCandidate) { poseCandidate = raw; poseSince = now; }
    if (raw !== pose && now - poseSince >= POSE_STABLE_MS) pose = raw;

    // ---- Rotate: POINT only. Open hand / fist freeze rotation. ----
    spinRate = 0;
    if (pose === 'point') {
      const tip = h[8];
      const area = (v) => clamp((v - ROT_AREA_MIN) / (ROT_AREA_MAX - ROT_AREA_MIN), 0, 1);
      const offsetX = (1 - tip.x) - 0.5;          // camera image is not mirrored; + = user's right
      if (Math.abs(offsetX) > SPIN_DEAD_ZONE) {
        spinRate = (offsetX - Math.sign(offsetX) * SPIN_DEAD_ZONE) * SPIN_GAIN * ROT_Y_DIR;
      }
      const palmC = h[9];
      yHistory.push(palmC.y);
      if (yHistory.length > Y_HISTORY_MAX) yHistory.shift();
      const smoothY = yHistory.reduce((s, v) => s + v, 0) / yHistory.length;
      if (tiltNeutralY === null) tiltNeutralY = smoothY;
      const ny = TILT_ANCHOR ? clamp(0.5 + (smoothY - tiltNeutralY) / (2 * TILT_SPAN), 0, 1) : area(smoothY);
      let tiltOffset = 0.5 - ny;                  // + = hand up
      tiltOffset = Math.abs(tiltOffset) < TILT_DEAD_ZONE ? 0
        : Math.sign(tiltOffset) * (Math.abs(tiltOffset) - TILT_DEAD_ZONE) / (0.5 - TILT_DEAD_ZONE) * 0.5;
      target.rotY = view.rotY;                    // spin is added in your render loop
      target.rotX = clampRotX(tiltOffset * ROT_X_RANGE * ROT_X_DIR);
    }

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
          w.onmessage = (ev) => {
            if (ev.data.type !== 'result') return;
            workerBusy = false;
            if (running) onHandResults(ev.data.landmarks);
          };
          resolve(w);
        } else if (d.type === 'error') {
          clearTimeout(timer); w.terminate(); reject(new Error(d.message));
        }
      };
      w.postMessage({ type: 'init', base: MP_BASE, model: HAND_MODEL_URL, options: MP_OPTIONS });
    });
  }

  async function ensureLandmarker() {
    if (handWorker || landmarker) return;
    try { handWorker = await startHandWorker(); return; } catch (err) { /* fall back to main thread */ }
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

  function detectLoop() {
    detectRaf = requestAnimationFrame(detectLoop);
    if (video.readyState < 2 || video.currentTime === lastVideoTime) return; // only new camera frames
    if (handWorker) {
      if (workerBusy) return;                     // previous frame still processing: skip, never queue
      lastVideoTime = video.currentTime;
      workerBusy = true;
      const ts = performance.now();
      createImageBitmap(video).then((bitmap) => {
        handWorker.postMessage({ type: 'frame', bitmap, ts }, [bitmap]);
      }).catch(() => { workerBusy = false; });
    } else if (landmarker) {
      lastVideoTime = video.currentTime;
      onHandResults(landmarker.detectForVideo(video, performance.now()).landmarks);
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
    get pose() { return pose; },
    get running() { return running; },
    /** true while a hand was seen within the last 2 s (pause auto-rotate meanwhile) */
    isControlling() { return running && performance.now() - lastHandsAt < IDLE_MS; },
    TILT_EASE,
  };
}
