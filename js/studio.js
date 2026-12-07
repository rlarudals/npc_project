import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
// models are Draco-compressed (small files, same shapes); the decoder comes from the same CDN as three.js
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.152.0/examples/jsm/libs/draco/gltf/');
const gltfLoader = new GLTFLoader();
gltfLoader.setDRACOLoader(dracoLoader);
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createHologramSync } from '../hologram-sync.js';
import { createHandGesture } from '../hand-gesture.js';

const studio = document.getElementById('studio');
const container = document.getElementById('viewer');
const loading = document.getElementById('loading');
const lImg = loading.querySelector('img'), lName = loading.querySelector('.lname');
const lStat = loading.querySelector('.lstat'), lBar = loading.querySelector('.lbar'), lFill = lBar.querySelector('i');
const autoBtn = document.getElementById('autoRotate');

// hologram: hologram.html (same origin) follows the open model, its rotation and zoom over BroadcastChannel 'varco-hologram'
const holo = createHologramSync();
let currentGlb = null;
let currentId = '', currentCtx = 'edit';   // what the viewer shows, for the back button
// ---- source drawing next to the 3D model ----
const drawBtn = document.getElementById('drawBtn');
function planOf(m) {
  if (m.plan) return m.plan;
  for (const k in (window.VARCO_MODELS || {})) { const f = window.VARCO_MODELS[k].find((x) => x.id === m.id); if (f) return f.plan; }
  return '';
}
function setDrawing(m) {
  const src = m && !m.uploaded ? planOf(m) : '';
  studio.classList.toggle('has-drawing', !!src);
  drawBtn.hidden = !src;
  if (src) { document.getElementById('drawImg').src = src; document.getElementById('drawName').textContent = m.name || ''; }
}
const toggleDrawing = (on) => {
  studio.classList.toggle('drawing-on', on);
  drawBtn.classList.toggle('on', on); drawBtn.setAttribute('aria-pressed', String(on));
};
drawBtn.addEventListener('click', () => toggleDrawing(!studio.classList.contains('drawing-on')));
document.getElementById('drawX').addEventListener('click', () => toggleDrawing(false));
let stressMesh = null;                      // the plate mesh while the stress model is open
const SS_DEFAULT = { type: 'force', force: 3, pressure: 10, dir: 'x', show: true };
const ss = Object.assign({}, SS_DEFAULT);
const ssEl = (id) => document.getElementById(id);
const SS_NOTE = {
  x: '판의 길이 방향(X)으로 양끝을 잡아당기는 힘입니다.',
  z: '판의 폭 방향(Z)으로 잡아당기는 힘입니다. 폭이 길이보다 짧아 같은 힘에서 응력은 작아집니다.',
  y: '판을 위아래(Y)로 누르는 힘입니다. 구멍 주변에 응력이 거의 모이지 않습니다.',
};
let ssTags = null, ssPeakAt = { max: null, min: null };
function applyStress() {
  if (!stressMesh) return;
  const { L, W, T, R } = PLATE, g = stressMesh.geometry, xz = g.userData.xz, col = g.attributes.color;
  // far-field stress s0 (MPa = N/mm²) from the force over the cross-section it acts on, or the pressure directly
  const area = ss.dir === 'x' ? W * T : ss.dir === 'z' ? L * T : L * W - Math.PI * R * R;
  const s0 = ss.type === 'pressure' ? ss.pressure : ss.force * 1000 / area;
  let hi = -1, lo = Infinity, hiI = 0, loI = 0;
  for (let i = 0; i < col.count; i++) {
    const x = xz[i * 2], z = xz[i * 2 + 1];
    const v = ss.dir === 'y' ? s0 : kirschVM(Math.hypot(x, z), ss.dir === 'x' ? Math.atan2(z, x) : Math.atan2(x, z), R, s0);
    if (ss.show) { const c = jet(v / 100); col.setXYZ(i, c[0], c[1], c[2]); } else col.setXYZ(i, 0.78, 0.8, 0.83);
    if (g.attributes.normal.getY(i) > 0.5) { if (v > hi) { hi = v; hiI = i; } if (v < lo) { lo = v; loI = i; } }
  }
  col.needsUpdate = true;
  sendStress(s0);
  const at = (i) => new THREE.Vector3(g.attributes.position.getX(i), g.attributes.position.getY(i), g.attributes.position.getZ(i));
  ssPeakAt = ss.show && ss.dir !== 'y' ? { max: at(hiI), min: at(loI) } : { max: null, min: null };
  // panel text
  const isF = ss.type === 'force', val = isF ? ss.force : ss.pressure;
  ssEl('ssVal').innerHTML = val.toFixed(1) + '<small>' + (isF ? 'kN' : 'MPa') + '</small>';
  ssEl('ssNote').textContent = SS_NOTE[ss.dir];
  ssEl('ssPeak').innerHTML = ss.dir === 'y'
    ? '판 전체가 고르게 <em>' + s0.toFixed(2) + ' MPa</em>를 받습니다.'
    : '최대 <em>' + hi.toFixed(1) + ' MPa</em> · 구멍 가장자리<br>평균 응력 ' + s0.toFixed(1) + ' MPa의 ' + (hi / s0).toFixed(1) + '배 (무한 평판 근사)';
}
// the hologram window recolours its copy of the plate (models/mech-stress-plate.glb) from these values
let lastStress = null;
function sendStress(s0) {
  lastStress = { type: 'stress', dir: ss.dir, s0, show: ss.show };
  try { holo.channel.postMessage(lastStress); } catch (e) {}
}
try {   // a hologram window opened later asks for the current model; send the load settings with it
  holo.channel.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'request' && stressMesh && lastStress) setTimeout(() => { try { holo.channel.postMessage(lastStress); } catch (err) {} }, 300);
  });
} catch (e) {}
function setStressInputs() {
  const isF = ss.type === 'force', r = ssEl('ssMag');
  r.min = isF ? 0.1 : 0.5; r.max = isF ? 10 : 30; r.step = isF ? 0.1 : 0.5; r.value = isF ? ss.force : ss.pressure;
  ssEl('ssMagLabel').textContent = isF ? 'Force Magnitude' : 'Pressure';
  ssEl('ssLo').textContent = isF ? '0.1 kN' : '0.5 MPa'; ssEl('ssHi').textContent = isF ? '10.0 kN' : '30.0 MPa';
  for (const b of ssEl('ssType').children) b.classList.toggle('on', b.dataset.v === ss.type);
  for (const b of ssEl('ssDir').children) b.classList.toggle('on', b.dataset.v === ss.dir);
  ssEl('ssShow').classList.toggle('on', ss.show);
}
function setStress(mesh) {
  stressMesh = mesh; studio.classList.toggle('has-stress', !!mesh);
  if (ssTags) { ssTags.forEach((e) => e.remove()); ssTags = null; }
  if (!mesh) return;
  Object.assign(ss, SS_DEFAULT); setStressInputs(); applyStress();
}
ssEl('ssMag').addEventListener('input', (e) => { ss[ss.type === 'force' ? 'force' : 'pressure'] = +e.target.value; applyStress(); });
ssEl('ssType').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; ss.type = b.dataset.v; setStressInputs(); applyStress(); });
ssEl('ssDir').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; ss.dir = b.dataset.v; setStressInputs(); applyStress(); });
ssEl('ssShow').addEventListener('click', () => { ss.show = !ss.show; setStressInputs(); applyStress(); });
ssEl('ssReset').addEventListener('click', () => { Object.assign(ss, SS_DEFAULT); setStressInputs(); applyStress(); });
(() => {
});
// Max / Min tags follow the model on screen
function tickStress(camera, container) {
  // hidden until the model has fully appeared (no tags over the point cloud)
  if (!stressMesh || !ssPeakAt.max || (v && v.reveal) || loading.classList.contains('show')) { if (ssTags) ssTags.forEach((e) => { e.style.display = 'none'; }); return; }
  if (!ssTags) ssTags = ['max', 'min'].map((k) => { const e = document.createElement('div'); e.className = 'ss-tag ' + k; e.textContent = k === 'max' ? 'Max' : 'Min'; container.appendChild(e); return e; });
  const w = container.clientWidth, h = container.clientHeight;
  ['max', 'min'].forEach((k, i) => {
    const p = stressMesh.localToWorld(ssPeakAt[k].clone()).project(camera);
    const e = ssTags[i]; e.style.display = p.z < 1 ? '' : 'none';
    e.style.left = ((p.x + 1) / 2 * w) + 'px'; e.style.top = ((1 - p.y) / 2 * h) + 'px';
  });
}
let parts = [], partSel = null, partIso = false;
const spGrid = document.getElementById('spGrid'), stParts = document.getElementById('stParts');
const pVis = (p) => p.objs[0].visible;
const pShow = (p, on) => p.objs.forEach((o) => { o.visible = on; });
function paintParts() {
  spGrid.innerHTML = '';
  spGrid.classList.toggle('long', parts.some((p) => p.name.length > 9));
  for (const p of parts) {
    const row = document.createElement('div'); row.className = 'sp-row' + (p === partSel ? ' sel' : '');
    const lb = document.createElement('span'); lb.textContent = p.name; lb.title = p.name + ' 선택';
    lb.addEventListener('click', () => selectPart(p === partSel ? null : p));
    const sw = document.createElement('button'); sw.type = 'button'; sw.className = 'sp-sw' + (pVis(p) ? ' on' : '');
    sw.setAttribute('aria-label', p.name + (pVis(p) ? ' 숨기기' : ' 보이기'));
    sw.addEventListener('click', () => { pShow(p, !pVis(p)); partIso = false; paintParts(); });
    row.append(lb, sw); spGrid.appendChild(row);
  }
  document.getElementById('spIso').classList.toggle('on', partIso);
}
let partRule = null, partView = 'assembled', partAxis = new THREE.Vector3(0, 1, 0), partM3 = new THREE.Matrix3();
// ---- selected part: orange outline on the model + a callout box with a leader line ----
let pcall = null, pcallPts = [];
function partInfo(p) {
  pcallPts = [];
  if (!p) return;
  if (!pcall) {
    pcall = document.createElement('div'); pcall.className = 'pcall';
    pcall.innerHTML = '<svg><polyline/><circle r="4"/></svg><div class="pc-box"></div>';
  }
  const base = p.name.replace(/\d+$/, ''), side = p.name.slice(base.length), info = (partRule && partRule.info) || {}, own = info[p.name], d = own || info[base];
  const sides = (partRule && partRule.sides) || { 1: ' (위쪽)', 2: ' (아래쪽)' }, where = own ? '' : (sides[side] || '');
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  pcall.querySelector('.pc-box').innerHTML = '<p><b>COMPONENT INFORMATION</b> | ' + esc(p.name) + (d ? ' · ' + esc(d.ko + where) : '') + '</p>'
    + (d ? '<p><b>OVERVIEW</b> | ' + esc(d.role) + '</p><p><b>CONNECTION</b> | ' + esc(d.link) + '</p>' : '');
  // up to ~400 vertices of the part: each frame the one furthest up-right on screen anchors the leader line
  for (const o of p.objs) {
    const g = o.geometry, pa = g.attributes.position, ix = g.index, n = ix ? ix.count : pa.count, step = Math.max(1, Math.floor(n * p.objs.length / 400));
    for (let k = 0; k < n; k += step) pcallPts.push({ o, v: new THREE.Vector3().fromBufferAttribute(pa, ix ? ix.getX(k) : k) });
  }
}
const _pc = new THREE.Vector3(), _pcBox = new THREE.Box3();
function tickCallout(camera, container) {
  const on = partSel && pcall && pcallPts.length && pVis(partSel) && !(v && v.reveal) && !loading.classList.contains('show');
  if (!on) { if (pcall) pcall.style.display = 'none'; return; }
  if (pcall.parentNode !== container) container.appendChild(pcall);
  pcall.style.display = '';
  const w = container.clientWidth, h = container.clientHeight;
  let ax = 0, ay = 0, best = -Infinity;
  for (const s of pcallPts) {
    _pc.copy(s.v).applyMatrix4(s.o.matrixWorld).project(camera);
    if (_pc.z > 1) continue;
    const x = (_pc.x + 1) / 2 * w, y = (1 - _pc.y) / 2 * h, sc = x - y;
    if (sc > best) { best = sc; ax = x; ay = y; }
  }
  const box = pcall.querySelector('.pc-box'), bw = box.offsetWidth, bh = box.offsetHeight;
  // keep clear of the parts card on the right
  const cr = container.getBoundingClientRect(), pr = stParts.getBoundingClientRect();
  const maxR = pr.width ? Math.min(w, pr.left - cr.left) - 20 : w - 20;
  // sit above the whole model (its screen-space top), so the box doesn't cover it
  let top = ay;
  if (v && v.model) {
    _pcBox.setFromObject(v.model);
    for (let i = 0; i < 8; i++) {
      _pc.set(i & 1 ? _pcBox.max.x : _pcBox.min.x, i & 2 ? _pcBox.max.y : _pcBox.min.y, i & 4 ? _pcBox.max.z : _pcBox.min.z).project(camera);
      top = Math.min(top, (1 - _pc.y) / 2 * h);
    }
  }
  let right = true, bx = ax + 60, by = Math.max(16, Math.min(ay - 70 - bh, top - 20 - bh));
  if (bx + bw > maxR) { right = false; bx = Math.max(16, ax - 60 - bw); }
  box.style.left = bx + 'px'; box.style.top = by + 'px';
  const ex = right ? bx : bx + bw, ey = by + bh * 0.7, kx = ax + (right ? 1 : -1) * Math.min(28, Math.abs(ex - ax) * 0.5);
  pcall.querySelector('polyline').setAttribute('points', ax + ',' + ay + ' ' + ax + ',' + (ey + Math.abs(kx - ax)) + ' ' + kx + ',' + ey + ' ' + ex + ',' + ey);
  const c = pcall.querySelector('circle'); c.setAttribute('cx', ax); c.setAttribute('cy', ay);
}
// outline: the whole scene is drawn black into a mask (depth only), then the selected part white on top with
// the depth test, so only its visible pixels are white. A full-screen pass then tints those pixels a see-through
// orange and paints solid orange where the mask is empty but a neighbour pixel is not (a ring around them).
function makeOutline(renderer) {
  const rt = new THREE.WebGLRenderTarget(2, 2), sz = new THREE.Vector2();
  const maskMat = new THREE.MeshBasicMaterial({ color: 0xffffff }), hideMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
  const mat = new THREE.ShaderMaterial({
    uniforms: { tMask: { value: rt.texture }, px: { value: new THREE.Vector2() }, col: { value: new THREE.Vector3(1, 0x75 / 255, 0x17 / 255) /* raw sRGB: written straight to the screen */ } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D tMask; uniform vec2 px; uniform vec3 col; varying vec2 vUv;\n'
      + 'void main(){ float m = texture2D(tMask, vUv).r, mx = 0.0;\n'
      + ' for (int i = -3; i <= 3; i++) for (int j = -3; j <= 3; j++) { if (i*i + j*j > 10) continue; mx = max(mx, texture2D(tMask, vUv + vec2(float(i), float(j)) * px).r); }\n'
      + ' gl_FragColor = vec4(col, max(mx * (1.0 - m), m * 0.22)); }',
    transparent: true, depthTest: false, depthWrite: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat), qs = new THREE.Scene(), qc = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  quad.frustumCulled = false; qs.add(quad);
  return {
    render(scene, camera, objs) {
      renderer.getDrawingBufferSize(sz);
      if (rt.width !== sz.x || rt.height !== sz.y) rt.setSize(sz.x, sz.y);
      const pr = renderer.getPixelRatio(); mat.uniforms.px.value.set(0.85 * pr / sz.x, 0.85 * pr / sz.y);
      objs.forEach((o) => o.layers.enable(5));
      const cc = renderer.getClearColor(new THREE.Color()), ca = renderer.getClearAlpha(), ac = renderer.autoClear;
      renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.autoClear = false;
      scene.overrideMaterial = hideMat; renderer.render(scene, camera);                       // everything: depth only
      camera.layers.set(5); scene.overrideMaterial = maskMat; renderer.render(scene, camera); // selected part, depth-tested
      renderer.setRenderTarget(null); scene.overrideMaterial = null; camera.layers.set(0);
      objs.forEach((o) => o.layers.disable(5));
      renderer.setClearColor(cc, ca); renderer.autoClear = false; renderer.render(qs, qc); renderer.autoClear = ac;
    },
    dispose() { rt.dispose(); mat.dispose(); maskMat.dispose(); hideMat.dispose(); quad.geometry.dispose(); },
  };
}
// After the parts exist: remember where each object rests, how to turn a model-root offset into its
// parent's space, and each part's box in model-root space (all offsets below are in that space).
function finishParts(root, list, rule) {
  root.updateMatrixWorld(true);
  const rootInv = root.matrixWorld.clone().invert();
  for (const p of list) {
    p.box = new THREE.Box3();
    p.items = p.objs.map((o) => {
      o.material = o.material.clone();
      const rel = rootInv.clone().multiply(o.parent.matrixWorld);
      // box of the triangles this part really uses (split parts share one vertex buffer)
      const g = o.geometry, pa = g.attributes.position, ix = g.index, lb = new THREE.Box3(), v3 = new THREE.Vector3();
      if (ix) for (let k = 0; k < ix.count; k++) lb.expandByPoint(v3.fromBufferAttribute(pa, ix.getX(k)));
      else { if (!g.boundingBox) g.computeBoundingBox(); lb.copy(g.boundingBox); }
      const box = lb.applyMatrix4(rootInv.clone().multiply(o.matrixWorld));
      p.box.union(box);
      return { obj: o, base: o.position.clone(), box, off: new THREE.Vector3(), inv: new THREE.Matrix3().setFromMatrix4(rel).invert() };
    });
  }
  // explode axis in model-root space (for split meshes: the mesh's own z axis, with its scale)
  const m3 = new THREE.Matrix3().setFromMatrix4(rootInv.clone().multiply(list[0].objs[0].matrixWorld));
  partAxis = rule.axis === 'x' ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1).applyMatrix3(m3);
  partM3 = m3;
  return list;
}
// Gather whole meshes of a multi-mesh GLB into named groups (by node name)
function groupParts(root, rule) {
  const byName = new Map(); root.traverse((o) => { if (o.isMesh) byName.set(o.name, o); });
  for (const n of rule.drop || []) { const o = byName.get(n); if (o && o.parent) o.parent.remove(o); }
  const out = [];
  for (const name of rule.order) {
    const objs = (rule.groups[name] || []).map((n) => byName.get(n)).filter(Boolean);
    if (objs.length) out.push({ name, objs });
  }
  return out;
}
// assembled / exploded / laid out: every part slides to an offset, eased in the render loop
function setPartView(mode) {
  partView = mode;
  for (const b of document.getElementById('spViews').children) b.classList.toggle('on', b.dataset.v === mode);
  if (!parts.length || !partRule) return;
  const items = parts.flatMap((p) => p.items);
  items.forEach((it) => it.off.set(0, 0, 0));
  const fileView = partRule.fileView || 'assembled';       // the arrangement the file itself is in
  // where each object sits when assembled (offset from the file, model-root space)
  const asm = (it) => (fileView === 'exploded' && partRule.assemble ? new THREE.Vector3((partRule.assemble[it.obj.name] || 0) * (partRule.unit || 1), 0, 0) : new THREE.Vector3());
  if (mode === 'assembled') items.forEach((it) => it.off.copy(asm(it)));
  if (mode === 'exploded' && fileView !== 'exploded') {
    for (const p of parts) {
      const base = p.name.replace(/\d+$/, ''), side = p.name.slice(base.length);
      // explode[name] (signed, own entry) wins over explode[base] (side 2 goes the other way); {x, y, z} slides along the mesh's own axes
      const e = partRule.explode[p.name] ?? ((partRule.explode[base] || 0) * (side === '2' ? -1 : 1));
      const d = typeof e === 'object' ? new THREE.Vector3(e.x || 0, e.y || 0, e.z || 0).applyMatrix3(partM3) : partAxis.clone().multiplyScalar(e);
      p.items.forEach((it) => it.off.copy(d));
    }
  }
  if (mode === 'laid') {
    // one row per list in rule.rows (objects of a part kept next to each other), rows side by side along z,
    // everything resting on the same floor (y)
    const all0 = new THREE.Box3(); items.forEach((it) => all0.union(it.box));
    const span = all0.getSize(new THREE.Vector3()), GAP = Math.max(span.x, span.z) * 0.04, floor = all0.min.y;
    const rows = partRule.rows.map((r) => r.map((n) => parts.find((p) => p.name === n)).filter(Boolean).flatMap((p) => p.items));
    const sz = (it) => it.box.getSize(new THREE.Vector3());
    const rowW = rows.map((r) => r.reduce((a, it) => a + sz(it).x, 0) + GAP * Math.max(0, r.length - 1));
    const rowD = rows.map((r) => Math.max(...r.map((it) => sz(it).z)));
    const totalD = rowD.reduce((a, b) => a + b, 0) + GAP * (rows.length - 1), mid = all0.getCenter(new THREE.Vector3());
    let z = mid.z - totalD / 2;
    rows.forEach((r, ri) => {
      let x = mid.x - rowW[ri] / 2;
      for (const it of r) {
        const s = sz(it), c = it.box.getCenter(new THREE.Vector3());
        it.off.set(x + s.x / 2 - c.x, floor - it.box.min.y, z + rowD[ri] / 2 - c.z);
        x += s.x + GAP;
      }
      z += rowD[ri] + GAP;
    });
  }
  // zoom so the new arrangement fits, compared with the arrangement the camera was framed on (the file)
  const all = new THREE.Box3(), orig = new THREE.Box3();
  for (const it of items) { orig.union(it.box); all.union(it.box.clone().translate(it.off)); }
  const so = orig.getSize(new THREE.Vector3()), sa = all.getSize(new THREE.Vector3());
  if (v) v.distGoal = v.baseDist0 * Math.max(0.85, Math.max(sa.x, sa.y, sa.z) / Math.max(so.x, so.y, so.z));
}
document.getElementById('spViews').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setPartView(b.dataset.v); });
for (const t of document.querySelectorAll('.st-parts .sp-title')) {
  t.setAttribute('role', 'button'); t.tabIndex = 0; t.setAttribute('aria-expanded', 'true'); t.title = '접기 / 펼치기';
  const flip = () => { const c = t.closest('.st-parts').classList.toggle('collapsed'); t.setAttribute('aria-expanded', String(!c)); };
  t.addEventListener('click', flip);
  t.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
}
window.varcoParts = () => ({ parts, partView, setPartView });
// the parts of a model as plain sentences, for the AI tutor
window.varcoPartFacts = (id) => {
  const r = PART_RULES[id];
  if (!r || !r.info) return [];
  return Object.entries(r.info).map(([k, d]) => '부품 ' + k + ' (' + d.ko + '): ' + d.role + ' 연결: ' + d.link);
};
function tickParts(k) {
  for (const p of parts) for (const it of p.items) it.obj.position.lerp(it.off.clone().applyMatrix3(it.inv).add(it.base), k);
}
function selectPart(p) {
  partSel = p; partInfo(p);
  for (const q of parts) for (const o of q.objs) { o.material.emissive.setHex(0x000000); o.material.emissiveIntensity = 1; }
  paintParts();
}
function setParts(list, rule) {
  parts = list || []; partSel = null; partIso = false; partRule = rule || null;
  partView = (rule && rule.fileView) || 'assembled';
  for (const b of document.getElementById('spViews').children) b.classList.toggle('on', b.dataset.v === partView);
  partInfo(null);
  studio.classList.toggle('has-parts', parts.length > 0);
  paintParts();
}
document.getElementById('spShow').addEventListener('click', () => { parts.forEach((p) => pShow(p, true)); partIso = false; paintParts(); });
document.getElementById('spHide').addEventListener('click', () => { parts.forEach((p) => pShow(p, false)); partIso = false; paintParts(); });
document.getElementById('spIso').addEventListener('click', () => {
  if (partIso) { parts.forEach((p) => pShow(p, true)); partIso = false; paintParts(); return; }   // second click: back to all
  if (!partSel) { if (window.varcoToast) window.varcoToast('부품 이름이나 모델의 부품을 먼저 눌러 골라 주세요.'); return; }
  parts.forEach((p) => pShow(p, p === partSel)); partIso = true; paintParts();
});


// view state (same model as the gesture kit): the model turns on a pivot, zoom = camera distance factor (1 = fitted)
const ROT_X_LIMIT = Math.PI, ZOOM_MIN = 0.35, ZOOM_MAX = 3.0;
const EASE = 0.3, AUTO_ROTATE_SPEED = 0.5, DRAG_SPEED = 0.008;
const view = { rotX: 0, rotY: 0, zoom: 1, panX: 0, panY: 0 };
const target = { rotX: 0, rotY: 0, zoom: 1, panX: 0, panY: 0 };
const clampZoom = (z) => THREE.MathUtils.clamp(z, ZOOM_MIN, ZOOM_MAX);
const clampRotX = (x) => THREE.MathUtils.clamp(x, -ROT_X_LIMIT, ROT_X_LIMIT);
const wrapA = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const START_VIEW = { rotX: 0.32, rotY: -0.5 };

// hand gesture (MediaPipe): index finger = spin/tilt, open hand = zoom in, fist = zoom out
const gestureBtn = document.getElementById('gestureBtn');
const camBox = document.getElementById('camBox'), camStatus = document.getElementById('camStatus');
// on-screen label for what the hand is doing: 회전 / 위 / 아래 / 확대 / 축소 (+ hint for unknown shapes)
const POSE_KO = { open: '확대', fist: '축소', other: '손 모양을 바꿔주세요' };
const TILT_LABEL = 0.12;   // rad: pointing finger raised / lowered past this = 위 / 아래
function poseLabel(pose) {
  if (pose !== 'point') return POSE_KO[pose] || '손 인식됨';
  if (target.rotX > TILT_LABEL) return '위';
  if (target.rotX < -TILT_LABEL) return '아래';
  return '회전';
}
const gesture = createHandGesture({
  video: document.getElementById('camVideo'),
  overlay: document.getElementById('handCanvas'),
  target, view, clampRotX, clampZoom,
  onStatus: (s) => {
    if (!s.running) { camStatus.textContent = '카메라 준비 중…'; return; }
    camStatus.textContent = s.hands ? poseLabel(s.pose) : '손을 화면에 보여주세요';
  },
});
let gestureOn = false;
async function setGesture(on) {
  gestureOn = on;
  gestureBtn.classList.toggle('on', on);
  gestureBtn.setAttribute('aria-pressed', String(on));
  camBox.hidden = !on;
  studio.classList.toggle('cam-on', on);
  if (!on) { gesture.stop(); return; }
  camStatus.textContent = '카메라 준비 중…';
  try { await gesture.start(); }
  catch (err) {
    console.warn('Gesture unavailable:', err);
    setGesture(false);
    if (window.varcoToast) window.varcoToast('카메라를 켤 수 없어요. 카메라 권한과 localhost 주소를 확인해주세요.');
  }
}
gestureBtn.addEventListener('click', () => setGesture(!gestureOn));

// axis gizmo: shows the model's axes as seen from the camera; click an axis to look straight along it
const gizmo = document.getElementById('gizmo');
const GZ = {};
gizmo.querySelectorAll('[data-ax]').forEach(el => { (GZ[el.dataset.ax] = GZ[el.dataset.ax] || []).push(el); });
const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
const AXIS_VIEW = { x: [0, -Math.PI / 2], nx: [0, Math.PI / 2], y: [Math.PI / 2, null], ny: [-Math.PI / 2, null], z: [0, 0], nz: [0, Math.PI] };
const snapAxis = (ax) => {
  const [rx, ry] = AXIS_VIEW[ax];
  setAuto(false);
  target.rotX = rx;
  if (ry !== null) target.rotY = view.rotY + wrapA(ry - view.rotY);
  else target.rotY = view.rotY + wrapA(0 - view.rotY);
};
// drag the gizmo = turn the model (like dragging the model itself); a click on a ball = look along that axis
let gzDrag = null;
gizmo.addEventListener('pointerdown', (e) => {
  if (!v) return;
  e.preventDefault(); e.stopPropagation();
  const dot = e.target.closest('.dot');
  gzDrag = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, ax: dot ? dot.dataset.ax : null };
  gizmo.setPointerCapture(e.pointerId); gizmo.classList.add('dragging');
});
gizmo.addEventListener('pointermove', (e) => {
  if (!gzDrag) return;
  target.rotY += (e.clientX - gzDrag.x) * DRAG_SPEED * 1.6;
  target.rotX = clampRotX(target.rotX + (e.clientY - gzDrag.y) * DRAG_SPEED * 1.6);
  gzDrag.x = e.clientX; gzDrag.y = e.clientY;
});
const gzUp = (e) => {
  if (!gzDrag) return;
  const moved = Math.hypot(e.clientX - gzDrag.x0, e.clientY - gzDrag.y0);
  if (moved < 4 && gzDrag.ax && e.type === 'pointerup') snapAxis(gzDrag.ax);
  gzDrag = null; gizmo.classList.remove('dragging');
};
gizmo.addEventListener('pointerup', gzUp); gizmo.addEventListener('pointercancel', gzUp);
const _q = new THREE.Quaternion(), _v = new THREE.Vector3();
function updateGizmo(pivot, camera) {
  const R = 30;
  _q.copy(camera.quaternion).invert().multiply(pivot.quaternion);
  for (const k of ['x', 'y', 'z']) {
    _v.copy(AXES[k]).applyQuaternion(_q);
    const sx = _v.x * R, sy = -_v.y * R, front = _v.z;
    for (const el of GZ[k] || []) {
      if (el.classList.contains('ax')) {
        el.style.width = Math.hypot(sx, sy) + 'px';
        el.style.transform = 'rotate(' + Math.atan2(sy, sx) + 'rad)';
        el.style.zIndex = front > 0 ? 3 : 1;
      } else { el.style.transform = 'translate(' + sx + 'px,' + sy + 'px)'; el.style.zIndex = front > 0 ? 4 : 2; }
    }
    for (const el of GZ['n' + k] || []) { el.style.transform = 'translate(' + (-sx) + 'px,' + (-sy) + 'px)'; el.style.zIndex = front > 0 ? 2 : 4; }
  }
}

let v = null;          // live viewer state
let token = 0;         // cancels a load that finishes after the studio was closed
let autoRotate = false;

function setAuto(on) {
  autoRotate = on;
  autoBtn.classList.toggle('on', on);
  autoBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  const sa = document.getElementById('spAuto'); if (sa) sa.checked = on;
}
autoBtn.addEventListener('click', () => setAuto(!autoRotate));


// staged "generating 3D" sequence: always runs for at least LOAD_MIN ms, then waits for the real GLB
const LOAD_MIN = 6500;
const LSTAGES = [
  ['ANALYZING', '이미지를 분석하고 있어요'],
  ['EXTRACTING', '형상과 구조를 추출하고 있어요'],
  ['MESHING', '3D 메시를 생성하고 있어요'],
  ['TEXTURING', '재질과 질감을 입히고 있어요'],
  ['FINALIZING', '3D 모델을 완성하고 있어요'],
];
const lPct = loading.querySelector('.lpct');
let lRaf = 0, lStart = 0, lReady = false, lDone = null, lStage = -1;
function lSetStage(i) {
  if (i === lStage) return; lStage = i;
  loading.dataset.stage = String(i + 1);
  lStat.textContent = (loading._stages || LSTAGES)[i][1];
  if (loading._stages) { lStat.classList.remove('lin'); void lStat.offsetWidth; lStat.classList.add('lin'); }
}
function lTick() {
  const t = (performance.now() - lStart) / loadMin;
  // eases toward 96% over LOAD_MIN; the last few percent only fill once the model is really loaded
  let p = Math.min(.96, 1 - Math.pow(1 - Math.min(1, t), 2.2) * 1) * 100;
  if (lReady && t >= 1) p = 100;
  lFill.style.width = p.toFixed(1) + '%';
  lPct.textContent = Math.round(p) + '%';
  const nS = (loading._stages || LSTAGES).length;
  lSetStage(Math.min(nS - 1, Math.floor(Math.min(1, t) * nS * 0.9999)));   // stage text follows the progress, evenly
  lP = Math.min(1, t) * 100;   // the point cloud follows time, so every phase gets its moment
  if (p >= 100) { lRaf = 0; setTimeout(() => { if (lDone) { const f = lDone; lDone = null; f(); } }, 450); return; }
  lRaf = requestAnimationFrame(lTick);
}
let loadMin = LOAD_MIN;
// ---- a slowly turning cloud of orange points while the model is made ----
let lP = 0, fxRaf = 0, fxPts = [], fxT0 = 0;
const lCanvas = loading.querySelector('.lfx'), lctx = lCanvas.getContext('2d');
(function fxBuild() {
  for (let i = 0; i < 1800; i++) {
    // even spread over a ball, a little denser toward the shell
    const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, q = Math.sqrt(1 - u * u), r = Math.pow(Math.random(), 0.35);
    fxPts.push({ x: Math.cos(a) * q * r, y: u * r, z: Math.sin(a) * q * r, s: 0.8 + Math.random() * 0.9, ph: Math.random() * 6.28 });
  }
})();
function fxFrame(now) {
  if (!loading.classList.contains('show')) { fxRaf = 0; return; }
  const dpr = Math.min(2, window.devicePixelRatio || 1), W = lCanvas.clientWidth, H = lCanvas.clientHeight;
  if (lCanvas.width !== Math.round(W * dpr)) { lCanvas.width = Math.round(W * dpr); lCanvas.height = Math.round(H * dpr); }
  const ctx = lctx; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  const t = (now - fxT0) / 1000;
  const R = Math.min(W, H) * 0.4, cx = W / 2, cy = H / 2;
  const ry = t * 0.35, rx = 0.32;                            // slow spin, slight tilt
  const cyr = Math.cos(ry), syr = Math.sin(ry), cxr = Math.cos(rx), sxr = Math.sin(rx);
  for (const q of fxPts) {
    const x1 = q.x * cyr - q.z * syr, z1 = q.x * syr + q.z * cyr;
    const y2 = q.y * cxr - z1 * sxr, z2 = q.y * sxr + z1 * cxr;
    const f = 2.6 / (2.6 + z2);
    const a = (0.25 + 0.75 * (1 - (z2 + 1) / 2)) * (0.75 + 0.25 * Math.sin(t * 1.6 + q.ph));
    ctx.fillStyle = 'rgba(255,' + (140 + ((1 - z2) * 25) | 0) + ',70,' + a.toFixed(3) + ')';
    const s = q.s * f;
    ctx.fillRect(cx + x1 * f * R - s / 2, cy + y2 * f * R - s / 2, s, s);
  }
  fxRaf = requestAnimationFrame(fxFrame);
}
function fxStart() {
  fxT0 = performance.now();
  cancelAnimationFrame(fxRaf); fxRaf = requestAnimationFrame(fxFrame);
}
function showLoading(m) {
  loading.classList.remove('error');
  loadMin = (m.minLoad ? m.minLoad + 1000 : LOAD_MIN);   // every load runs a second longer
  loading._stages = m.lstages || null; loading.classList.toggle('lec', !!m.lstages);   // lecture PDF: a line under the bar says what is happening
  fxStart();
  // the loading screen always shows the English model name
  const enOf = (id) => { for (const k in (window.VARCO_MODELS || {})) { const f = window.VARCO_MODELS[k].find(x => x.id === id); if (f && f.en) return f.en; } return ''; };
  lName.textContent = m.en || enOf(m.id || m.modelId) || m.name;
  lStage = -1; lReady = false; lDone = null; lSetStage(0);
  lFill.style.width = '0'; lPct.textContent = '0%';
  loading.classList.add('show');
  cancelAnimationFrame(lRaf); lStart = performance.now(); lRaf = requestAnimationFrame(lTick);
}
function stopLoading() { cancelAnimationFrame(lRaf); lRaf = 0; lDone = null; lReady = false; }
function finishLoading(fn) { lReady = true; lDone = fn; if (!lRaf) lRaf = requestAnimationFrame(lTick); }

// ---- stress concentration plate: built here instead of loading a GLB ----
// Plate 100 x 40 x 5 mm with a Ø16 hole. The top and bottom faces are a polar grid around the hole,
// packed tight near the edge, so the stress colours blend smoothly where they change fastest.
const PLATE = { L: 100, W: 40, T: 5, R: 8 };
function makeStressPlate() {
  const { L, W, T, R } = PLATE, hx = L / 2, hz = W / 2, NT = 192, NR = 56, NY = 4;
  const cAng = Math.atan2(hz, hx);
  let th = []; for (let i = 0; i < NT; i++) th.push(i / NT * Math.PI * 2);
  th = th.concat([cAng, Math.PI - cAng, Math.PI + cAng, Math.PI * 2 - cAng]).sort((a, b) => a - b)
    .filter((t, i, a) => i === 0 || t - a[i - 1] > 1e-4);
  const edge = (t) => { const c = Math.cos(t), s = Math.sin(t), k = Math.min(hx / Math.abs(c || 1e-9), hz / Math.abs(s || 1e-9)); return [c * k, s * k]; };
  const P = [], N = [], XZ = [], I = [];
  const vert = (x, y, z, nx, ny, nz) => { P.push(x, y, z); N.push(nx, ny, nz); XZ.push(x, z); return P.length / 3 - 1; };
  const n = th.length;
  for (const [y, ny] of [[T / 2, 1], [-T / 2, -1]]) {          // top and bottom faces
    const base = P.length / 3;
    for (let j = 0; j < n; j++) {
      const [ex, ez] = edge(th[j]), hx0 = R * Math.cos(th[j]), hz0 = R * Math.sin(th[j]);
      for (let i = 0; i <= NR; i++) { const f = Math.pow(i / NR, 1.7); vert(hx0 + (ex - hx0) * f, y, hz0 + (ez - hz0) * f, 0, ny, 0); }
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < NR; i++) {
      const a = base + j * (NR + 1) + i, b = base + ((j + 1) % n) * (NR + 1) + i;
      I.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const wall = (pts, normal) => {                               // vertical strip through the thickness
    const base = P.length / 3;
    for (const [x, z, nx, nz] of pts.map((q, k) => [q[0], q[1], ...normal(q, k)]))
      for (let r = 0; r <= NY; r++) vert(x, -T / 2 + T * r / NY, z, nx, 0, nz);
    for (let k = 0; k + 1 < pts.length; k++) for (let r = 0; r < NY; r++) {
      const a = base + k * (NY + 1) + r, b = a + NY + 1; I.push(a, b, a + 1, a + 1, b, b + 1);
    }
  };
  const ring = th.concat([th[0] + Math.PI * 2]);
  wall(ring.map((t) => [R * Math.cos(t), R * Math.sin(t)]), (q) => [-q[0] / R, -q[1] / R]);   // the hole
  for (let j = 0; j < n; j++) {                                  // outer sides, flat shaded per segment
    const a = edge(th[j]), b = edge(th[(j + 1) % n]);
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz) || 1;
    wall([a, b], () => [dz / len, -dx / len]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(P.length).fill(1), 3));
  g.setIndex(I);
  g.userData.xz = new Float32Array(XZ);
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.05, side: THREE.DoubleSide }));
  mesh.name = 'Plate';
  const group = new THREE.Group(); group.add(mesh); return group;
}
const PROCEDURAL = { 'stress-plate': makeStressPlate };

// Von Mises stress around a circular hole in a plate under uniaxial tension s0 (Kirsch solution, plane stress).
// theta is measured from the load axis; the peak, 3·s0, sits on the hole edge at 90° to the load.
function kirschVM(r, theta, a, s0) {
  r = Math.max(r, a);
  const a2 = a * a / (r * r), a4 = a2 * a2, c = Math.cos(2 * theta), s = Math.sin(2 * theta);
  const srr = s0 / 2 * (1 - a2) + s0 / 2 * (1 - 4 * a2 + 3 * a4) * c;
  const stt = s0 / 2 * (1 + a2) - s0 / 2 * (1 + 3 * a4) * c;
  const trt = -s0 / 2 * (1 + 2 * a2 - 3 * a4) * s;
  return Math.sqrt(srr * srr - srr * stt + stt * stt + 3 * trt * trt);
}
const jet = (v) => { v = Math.min(1, Math.max(0, v)); const f = (c) => Math.min(1, Math.max(0, 1.5 - Math.abs(4 * v - c))); return [f(3), f(2), f(1)]; };

// ---- component visibility: split a merged GLB mesh into named parts ----
// VARCO exports each model as one merged mesh, but parts that don't touch are separate islands of
// triangles. Islands are found by welding equal positions, then each island is named by a per-model rule.
const PART_RULES = {
  // 재료역학 1장: von Mises failure locus in principal-stress space (sigma1 = x, sigma2 = y, sigma3 = z; Sy = 50)
  'vm-locus': {
    order: ['Failure Cylinder', 'Hydrostatic Axis', 'Principal Axes', 'Plane σ₃ = 0', 'Plane σ₁ = 0', 'Plane σ₂ = 0', 'Yield Points'],
    groups: {
      'Failure Cylinder': ['Cylinder', 'Rim1', 'Rim2'], 'Hydrostatic Axis': ['AxisSh'], 'Principal Axes': ['AxisS1', 'AxisS2', 'AxisS3'],
      'Plane σ₃ = 0': ['PlaneS3', 'EllipseS3'], 'Plane σ₁ = 0': ['PlaneS1', 'EllipseS1'], 'Plane σ₂ = 0': ['PlaneS2', 'EllipseS2'], 'Yield Points': ['YieldPoints'],
    },
    explode: { 'Plane σ₃ = 0': { z: 60 }, 'Plane σ₁ = 0': { x: 60 }, 'Plane σ₂ = 0': { y: 60 } },
    rows: [['Failure Cylinder', 'Hydrostatic Axis', 'Principal Axes', 'Yield Points'], ['Plane σ₁ = 0', 'Plane σ₂ = 0', 'Plane σ₃ = 0']],
    info: {
      'Failure Cylinder': { ko: '파손 원통', role: '변형에너지 이론의 파손 궤적입니다. 반지름 √(2/3)·Sy ≈ 0.816 Sy이고, 응력 점이 원통 안에 있으면 안전, 면에 닿으면 항복입니다.', link: '정수압 축을 중심축으로 하며, 세 좌표평면과 만나는 곳에 파손 타원이 생깁니다. (Fig. 1.1)' },
      'Hydrostatic Axis': { ko: '정수압 축 (σ₁ = σ₂ = σ₃)', role: '세 주응력이 같은 정수압 상태를 잇는 축입니다. 이 방향으로는 형상 변화 없이 부피만 바뀌므로 항복하지 않습니다.', link: '원통의 중심축이며, (1, 1, 1) 방향으로 세 주응력 축과 같은 각(54.7°)을 이룹니다.' },
      'Principal Axes': { ko: '주응력 축 σ₁, σ₂, σ₃', role: '주응력 공간의 좌표축입니다. 정수압 축 방향에서 보면 120° 간격으로 보입니다. (Fig. 1.1 a)', link: 'σ₁ = x, σ₂ = y(위), σ₃ = z 방향이며, 원점에서 정수압 축과 만납니다.' },
      'Plane σ₃ = 0': { ko: 'σ₃ = 0 평면과 파손 타원', role: '평면 응력 상태입니다. 원통을 자른 단면이 타원 σ₁² − σ₁σ₂ + σ₂² = Sy²이 됩니다. (Fig. 1.1 c)', link: '정수압 축과 35.3°로 만나며, 측면도에서는 선으로 보입니다. 꼭짓점은 (Sy, Sy, 0)입니다.' },
      'Plane σ₁ = 0': { ko: 'σ₁ = 0 평면과 파손 타원', role: 'σ₁이 0인 평면 응력 상태의 파손 타원입니다.', link: '원통과 만나는 타원이며, σ₃ = 0 타원과 같은 모양을 120° 돌린 것입니다.' },
      'Plane σ₂ = 0': { ko: 'σ₂ = 0 평면과 파손 타원', role: 'σ₂가 0인 평면 응력 상태의 파손 타원입니다.', link: '원통과 만나는 타원이며, σ₃ = 0 타원과 같은 모양을 120° 돌린 것입니다.' },
      'Yield Points': { ko: '단축 항복점 (±Sy)', role: '단축 인장·압축 시험에서 항복하는 점 (±Sy, 0, 0) 등 여섯 개입니다.', link: '모두 원통 면 위에 있어, 정면도에서 원 위의 점으로 보입니다.' },
    },
  },
  // 재료역학 1장: stepped power shaft (mm, axis = x, keyway on top)
  'stepped-shaft': {
    order: ['Shaft', 'Key'],
    groups: { 'Shaft': ['ShaftA', 'ShaftB', 'ShaftKeyed', 'KeywayEnds'], 'Key': ['Key'] },
    explode: { 'Key': { y: 22 } },
    rows: [['Shaft'], ['Key']],
    info: {
      'Shaft': { ko: '단차축 (SM45C)', role: '지름 25-38-45-30-25 mm로 단이 진 길이 200 mm의 축입니다. 단은 베어링과 풀리의 축방향 위치를 잡고, 단차부에는 R1 필렛을 줍니다.', link: '지름 30 mm 풀리 장착부(x = 130 ~ 160 mm)에 폭 8, 깊이 4 mm 키홈이 있으며, 그 중앙이 단면 A-A입니다. (Fig. 1.3)' },
      'Key': { ko: '평행키 8 × 7 × 30', role: '풀리와 축 사이에서 토크 T = 300 N·m를 전달합니다. 키의 옆면이 전단과 압축을 받습니다.', link: '축의 키홈(깊이 4)에 끼워져 3 mm가 위로 나오고, 그 부분이 풀리 보스의 키홈에 들어갑니다.' },
    },
  },
  // the "ball bearing" GLB is a planetary gear reducer, exported exploded along x as 26 separate meshes.
  // Groups follow the shapes in the file (sizes and positions along the shaft axis).
  'planetary-gearbox': {
    axis: 'x', fileView: 'exploded',
    // assembled: x shift of each object from where the file puts it. The gear stage goes inside the front of
    // the housing (carrier, then ring gear with sun, planets and pins in its plane), the output shaft, bearing
    // and flange in front of it, the input bearing and shaft behind the end cover. Housing, its flanges and
    // the end cover are already assembled in the file.
    assemble: {
      Cylinder008: 0.879, Cylinder006: 1.518, Cylinder014: 1.411, Cylinder007: 1.3175, Cylinder016: 1.3175, Cylinder017: 1.3175,
      Cylinder018: 1.199, Cylinder019: 1.199, Cylinder020: 1.199, Cylinder021: 1.055, Cylinder022: 1.055, Cylinder023: 1.055,
      Cylinder009: 0.938, Cylinder010: 0.888, Cylinder012: -0.389, Cylinder013: -0.581,
      Cylinder004: 1.391, Cylinder005: 1.380, Cylinder002: 2.076, Cylinder003: 1.565,
    },
    drop: ['Cylinder015'],   // a loose spare gear set apart in the file: taken out of the model
    order: ['Housing', 'Housing Flange', 'End Cover', 'Ring Gear', 'Planet Gears', 'Sun Gear', 'Carrier', 'Planet Pins', 'Input Shaft', 'Output Shaft', 'Output Flange', 'Bearings'],
    groups: {
      'Housing': ['Cylinder011'], 'Housing Flange': ['NGon001', 'NGon002', 'NGon004'], 'End Cover': ['NGon003'],
      'Ring Gear': ['Cylinder006'], 'Planet Gears': ['Cylinder007', 'Cylinder016', 'Cylinder017'], 'Sun Gear': ['Cylinder014'],
      'Carrier': ['Cylinder008'], 'Planet Pins': ['Cylinder018', 'Cylinder019', 'Cylinder020', 'Cylinder021', 'Cylinder022', 'Cylinder023'],
      'Input Shaft': ['Cylinder009', 'Cylinder013'], 'Output Shaft': ['Cylinder004', 'Cylinder005'], 'Output Flange': ['Cylinder003'],
      'Bearings': ['Cylinder002', 'Cylinder010', 'Cylinder012'],
    },
    rows: [['Housing', 'Housing Flange', 'End Cover'], ['Ring Gear', 'Carrier', 'Planet Gears', 'Sun Gear'], ['Output Flange', 'Output Shaft', 'Planet Pins', 'Bearings', 'Input Shaft']],
    info: {
      'Housing': { ko: '하우징', role: '감속기 전체를 감싸는 몸체입니다. 내부 기어와 베어링을 정렬해 붙잡고, 반력을 받아 설치면으로 넘깁니다.', link: '양 끝과 가운데에 하우징 플랜지가 둘러지고, 뒤쪽은 엔드 커버로 닫힙니다.' },
      'Housing Flange': { ko: '하우징 플랜지', role: '하우징 둘레의 링으로, 볼트 구멍이 난 귀를 통해 감속기를 장비에 고정합니다.', link: '하우징 바깥에 둘러지고, 앞쪽 플랜지는 링 기어 쪽과 맞닿습니다.' },
      'End Cover': { ko: '엔드 커버', role: '하우징 뒤쪽을 막는 덮개입니다. 이물질을 막고 뒤쪽 베어링을 받쳐 줍니다.', link: '하우징 뒤 끝에 붙고, 가운데로 입력축 끝이 지나갑니다.' },
      'Ring Gear': { ko: '링 기어', role: '안쪽에 톱니가 난 큰 기어입니다. 보통 하우징에 고정되어, 유성 기어가 그 안쪽을 따라 구르게 합니다.', link: '유성 기어와 안쪽에서 맞물리고, 하우징 앞쪽에 고정됩니다.' },
      'Planet Gears': { ko: '유성 기어', role: '태양 기어와 링 기어 사이에서 돌면서 스스로 자전하고, 동시에 태양 기어 둘레를 공전합니다. 여러 개가 토크를 나눠 받습니다.', link: '안쪽은 태양 기어, 바깥은 링 기어와 맞물리고, 각각 유성 핀으로 캐리어에 걸립니다.' },
      'Sun Gear': { ko: '태양 기어', role: '가운데에 있는 작은 기어로, 입력 회전을 받아 유성 기어들을 돌립니다.', link: '입력축과 같은 축 위에 있고, 둘레의 유성 기어들과 맞물립니다.' },
      'Carrier': { ko: '캐리어', role: '유성 기어들의 공전을 모아 하나의 느린 회전으로 바꾸는 판입니다. 감속된 출력이 여기서 나옵니다.', link: '유성 핀으로 유성 기어를 붙잡고, 출력축과 이어집니다.' },
      'Planet Pins': { ko: '유성 핀', role: '유성 기어의 회전 중심이 되는 짧은 축과 그 베어링입니다.', link: '유성 기어 가운데를 지나 캐리어에 꽂힙니다.' },
      'Input Shaft': { ko: '입력축', role: '모터 쪽 회전을 받아 태양 기어로 전달하는 축입니다.', link: '뒤쪽은 하우징 안 베어링에, 앞쪽은 태양 기어 쪽으로 이어집니다.' },
      'Output Shaft': { ko: '출력축', role: '캐리어의 느리고 큰 토크를 밖으로 꺼내는 축입니다.', link: '캐리어와 이어지고, 출력 베어링을 지나 출력 플랜지에 연결됩니다.' },
      'Output Flange': { ko: '출력 플랜지', role: '감속된 회전을 장비에 넘기는 원판입니다. 볼트 구멍으로 구동할 부품을 붙입니다.', link: '출력축 끝에 붙습니다.' },
      'Bearings': { ko: '베어링', role: '회전하는 축을 하우징에 받쳐 마찰을 줄이고 축이 흔들리지 않게 잡아 줍니다.', link: '입력축과 출력축이 하우징·커버를 지나는 자리에 끼워집니다.' },
    },
  },
  // flange coupling (mesh units, axis = z). The two flange discs and the hub are each one merged piece in
  // the GLB, so they are cut at the mating face (z = -3.6) into side 1 (top) and side 2 (bottom).
  // Bolts pass through both flanges with a hex nut, a washer and a protruding bolt end on each face.
  // worm gear reducer: one mesh of 38 separate pieces (exterior only: the worm and wheel are not modelled
  // inside the housing). Mesh axes: up = -x, output shaft along +z, input shaft along -y.
  'worm-gear': {
    order: ['Housing', 'Base', 'Top Plate', 'Top Cover', 'Cover Bolts', 'Output Cover', 'Output Bolts', 'Output Shaft', 'Input Bearing Housing', 'Input Cover', 'Input Bolts', 'Input Shaft'],
    cutZ: 1e9,
    explode: {
      'Base': { x: 20 }, 'Top Plate': { x: -12 }, 'Top Cover': { x: -24 }, 'Cover Bolts': { x: -36 },
      'Output Cover': { z: 16 }, 'Output Bolts': { z: 28 }, 'Output Shaft': { z: 44 },
      'Input Bearing Housing': { y: -10 }, 'Input Cover': { y: -22 }, 'Input Bolts': { y: -32 }, 'Input Shaft': { y: -46 },
    },
    rows: [['Base', 'Housing'], ['Top Plate', 'Top Cover', 'Cover Bolts'], ['Output Cover', 'Output Bolts', 'Output Shaft'], ['Input Bearing Housing', 'Input Cover', 'Input Bolts', 'Input Shaft']],
    info: {
      'Housing': { ko: '하우징', role: '웜과 웜 휠을 감싸는 몸체입니다. 두 축의 베어링 자리를 정확한 거리와 직각으로 붙잡고, 안에 윤활유를 담습니다. 바깥 벽에 붙은 얇은 리브가 벽이 휘거나 떨리지 않게 잡아 줍니다.', link: '아래는 베이스, 위는 상판·덮개, 옆면에는 입력 쪽과 출력 쪽 커버가 붙습니다.' },
      'Base': { ko: '베이스', role: '감속기를 바닥이나 기계에 볼트로 고정하는 받침판입니다. 네 귀퉁이 구멍에 고정 볼트가 들어갑니다.', link: '하우징 아래에 붙습니다.' },
      'Top Plate': { ko: '상판', role: '하우징 위쪽 개구부를 받치는 판입니다. 덮개와 하우징 사이를 막아 줍니다.', link: '하우징 위에 놓이고, 그 위에 덮개가 올라갑니다.' },
      'Top Cover': { ko: '점검 덮개', role: '하우징 위를 막는 덮개입니다. 열면 안쪽 기어를 점검하거나 윤활유를 넣을 수 있습니다.', link: '상판 위에 놓이고 덮개 볼트로 고정됩니다.' },
      'Cover Bolts': { ko: '덮개 볼트', role: '점검 덮개를 하우징에 고정하는 볼트입니다.', link: '덮개 가장자리 구멍을 지나 하우징에 체결됩니다.' },
      'Output Cover': { ko: '출력 쪽 커버', role: '출력축 베어링을 덮고 받쳐 주는 둥근 커버입니다. 윤활유가 새지 않게 막습니다.', link: '하우징 옆면에 볼트로 붙고, 가운데로 출력축이 나옵니다.' },
      'Output Bolts': { ko: '출력 쪽 커버 볼트', role: '출력 쪽 커버를 하우징에 고정하는 볼트입니다.', link: '커버 둘레 구멍을 지나 하우징에 체결됩니다.' },
      'Output Shaft': { ko: '출력축 (웜 휠 축)', role: '하우징 안의 웜 휠과 함께 도는 축으로, 감속된 느린 회전과 큰 토크를 내보냅니다. 키로 상대 부품과 맞물립니다.', link: '출력 쪽 커버 가운데로 나오고, 입력축과 직각을 이룹니다.' },
      'Input Bearing Housing': { ko: '입력 베어링 하우징', role: '입력축(웜 축)의 베어링을 받쳐 축의 위치를 잡아 주는 부분입니다.', link: '하우징 옆면과 입력 쪽 커버 사이에 있습니다.' },
      'Input Cover': { ko: '입력 쪽 커버', role: '입력축 베어링을 덮는 둥근 커버입니다.', link: '입력 베어링 하우징에 볼트로 붙고, 가운데로 입력축이 나옵니다.' },
      'Input Bolts': { ko: '입력 쪽 커버 볼트', role: '입력 쪽 커버를 고정하는 볼트입니다.', link: '커버 둘레 구멍을 지나 체결됩니다.' },
      'Input Shaft': { ko: '입력축 (웜 축)', role: '모터의 빠른 회전을 받는 축입니다. 하우징 안에서 웜이 되어 웜 휠을 돌립니다. 키로 모터 쪽과 맞물립니다.', link: '입력 쪽 커버 가운데로 나오고, 출력축과 직각으로 엇갈립니다.' },
    },
    name: (s, c) => {
      const big = Math.max(s.x, s.y, s.z);
      if (s.y > 90) return 'Base';
      if (s.x > 70) return 'Housing';
      if (s.x < 5 && s.y > 55) return 'Top Plate';
      if (c.x < -47 && s.y > 40) return 'Top Cover';
      if (c.x < -45 && big < 5) return 'Cover Bolts';
      if (c.z > 0 && Math.min(s.x, s.y) > 45) return 'Output Cover';
      if (c.z > 11 && Math.min(s.x, s.y) < 12) return 'Output Shaft';
      if (c.z > 5 && c.z < 12 && big < 7) return 'Output Bolts';
      if (c.y < -47 && s.y > 10) return 'Input Shaft';
      if (c.y < -40 && Math.min(s.x, s.z) > 30) return 'Input Cover';
      if (c.y < -42 && big < 7) return 'Input Bolts';
      if (c.y < -20 && c.y > -40 && (s.x > 30 || big < 9)) return 'Input Bearing Housing';
      return 'Housing';                                  // housing shell and the ribs on its walls
    },
  },
  // venturi: one mesh of 5 separate pieces, axis along the mesh z (inlet at small z, throat near z 42-50)
  'venturi': {
    order: ['Tube', 'Flange1', 'Flange2', 'Tap1', 'Tap2'],
    cutZ: 58,
    explode: { Flange1: -16, Flange2: 16, Tap1: { x: 28 }, Tap2: { x: 28 } },
    rows: [['Flange1', 'Tube', 'Flange2'], ['Tap1', 'Tap2']],
    sides: { 1: ' (입구 쪽)', 2: ' (출구 쪽)' },
    info: {
      Tube: { ko: '벤투리 관 본체', role: '관이 점점 좁아지는 수축부, 가장 좁은 목, 다시 완만하게 넓어지는 확산부로 이루어집니다. 단면적이 줄어드는 만큼 유속이 빨라지고(연속 방정식 A₁V₁ = A₂V₂), 빨라진 만큼 압력이 떨어집니다(베르누이 관계).', link: '양 끝에 플랜지가 붙고, 목과 그 앞쪽 벽에 압력 탭이 뚫려 있습니다.' },
      Flange: { ko: '플랜지', role: '벤투리 관을 앞뒤 배관에 볼트로 연결하는 원판입니다. 관이 배관과 같은 축 위에 오도록 맞춰 줍니다.', link: '관 본체 끝에 붙고, 배관 쪽 플랜지와 면을 맞대 볼트로 조입니다.' },
      Tap1: { ko: '상류 압력 탭', role: '목보다 앞쪽, 단면이 넓고 유속이 느린 곳의 압력(p₁)을 재는 구멍입니다.', link: '관 벽을 뚫고 나와 차압계의 한쪽에 연결됩니다.' },
      Tap2: { ko: '목 압력 탭', role: '가장 좁은 목에서 낮아진 압력(p₂)을 재는 구멍입니다. 두 탭의 차압 Δp = p₁ − p₂로 유량 Q = A₂·√(2Δp / ρ(1 − (A₂/A₁)²))를 구합니다.', link: '목 부분의 관 벽을 뚫고 나와 차압계의 다른 쪽에 연결됩니다.' },
    },
    name: (size, c, top) => {
      if (size.z > 50) return 'Tube';
      if (Math.max(size.x, size.y) > 60 && size.z < 5) return top ? 'Flange2' : 'Flange1';
      return c.z < 42 ? 'Tap1' : 'Tap2';
    },
  },
  'flange-gear-coupling': {
    order: ['Flange1', 'Flange2', 'Shaft1', 'Shaft2', 'Bolt1', 'Bolt2', 'Nut1', 'Nut2', 'Washer1', 'Washer2'],
    cutZ: -3.6,
    // exploded view: how far each part slides along the shaft axis (mesh units; side 1 up, side 2 down)
    explode: { Flange: 6, Shaft: 14, Washer: 10, Nut: 13, Bolt: 17 },
    // laid-out view: one row per side
    rows: [['Flange1', 'Shaft1', 'Nut1', 'Washer1', 'Bolt1'], ['Flange2', 'Shaft2', 'Nut2', 'Washer2', 'Bolt2']],
    info: {
      Flange: { ko: '플랜지', role: '축 끝에 끼워지는 원판입니다. 맞은편 플랜지와 면을 맞대고 볼트로 조여, 토크를 볼트 원을 따라 반대쪽으로 넘깁니다.', link: '안쪽은 허브와 한 몸이고, 바깥 볼트 구멍 6개로 맞은편 플랜지와 체결됩니다.' },
      Shaft: { ko: '허브', role: '축이 끼워지는 부분입니다. 보어의 키홈에 키가 물려 축과 함께 회전합니다.', link: '안쪽은 키로 축에, 바깥은 플랜지에 이어집니다. 축 → 키 → 허브 → 플랜지 순으로 힘이 넘어갑니다.' },
      Bolt: { ko: '볼트', role: '두 플랜지의 구멍을 관통하는 체결 부재입니다. 당겨지는 힘보다 끊어지는 방향의 전단력을 받아 토크를 전달합니다.', link: '양쪽 끝이 너트로 고정되고, 몸통은 두 플랜지를 함께 꿰뚫습니다.' },
      Nut: { ko: '너트', role: '볼트를 조여 두 플랜지를 밀착시킵니다. 조임이 약하면 플랜지 사이가 벌어져 볼트에 무리가 갑니다.', link: '볼트 끝에 체결되고, 와셔를 사이에 두고 플랜지 면을 누릅니다.' },
      Washer: { ko: '와셔', role: '너트의 조임 힘을 넓은 면적으로 퍼뜨려 플랜지 면의 손상과 풀림을 줄입니다.', link: '너트와 플랜지 면 사이에 끼워집니다.' },
    },
    name: (size, c, top) => {
      const d = Math.max(size.x, size.y);
      if (d > 30) return 'Flange*';                    // * = split per triangle at the mating face
      if (d > 15) return 'Shaft*';
      const side = top ? '1' : '2';
      if (size.z < 0.3) return 'Washer' + side;
      if (d > 3.2) return 'Nut' + side;
      return 'Bolt' + side;
    },
  },
};
function splitParts(root, rule) {
  let src = null;
  root.traverse((o) => { if (o.isMesh && o.geometry.index && (!src || o.geometry.attributes.position.count > src.geometry.attributes.position.count)) src = o; });
  if (!src) return [];
  const g = src.geometry, pos = g.attributes.position, idx = g.index.array, n = pos.count;
  // weld: vertices at the same position count as one
  const weld = new Int32Array(n), seen = new Map();
  for (let i = 0; i < n; i++) {
    const k = Math.round(pos.getX(i) * 1000) + ',' + Math.round(pos.getY(i) * 1000) + ',' + Math.round(pos.getZ(i) * 1000);
    let w = seen.get(k); if (w === undefined) { w = seen.size; seen.set(k, w); } weld[i] = w;
  }
  const parent = new Int32Array(seen.size); for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  for (let t = 0; t < idx.length; t += 3) { join(weld[idx[t]], weld[idx[t + 1]]); join(weld[idx[t]], weld[idx[t + 2]]); }
  // bounding box of every island
  const box = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(weld[i]); let b = box.get(r);
    if (!b) { b = new THREE.Box3(); box.set(r, b); }
    b.expandByPoint(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)));
  }
  const label = new Map();
  for (const [r, b] of box) { const c = b.getCenter(new THREE.Vector3()); label.set(r, rule.name(b.getSize(new THREE.Vector3()), c, c.z > (rule.cutZ ?? 0))); }
  // one mesh per part name, sharing the vertex buffers (only the triangle list differs).
  // A merged piece marked '*' is cut at the plane z = cutZ: triangles crossing the plane are clipped
  // into two pieces (otherwise long thin triangles poke out of the cut as spikes).
  const tris = new Map(), cut = new Map();          // cut: name -> { p: [...xyz], n: [...xyz] } extra triangles
  const nrm = g.attributes.normal;
  const P = (i) => [pos.getX(i), pos.getY(i), pos.getZ(i)], N = (i) => nrm ? [nrm.getX(i), nrm.getY(i), nrm.getZ(i)] : [0, 0, 1];
  const lerp = (a, b, s) => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s];
  const clipSide = (vs, keepTop) => {                // Sutherland–Hodgman against the plane, one side
    const out = [], inside = (v) => keepTop ? v.p[2] >= rule.cutZ : v.p[2] <= rule.cutZ;
    for (let k = 0; k < vs.length; k++) {
      const a = vs[k], b = vs[(k + 1) % vs.length], ia = inside(a), ib = inside(b);
      if (ia) out.push(a);
      if (ia !== ib) { const s = (rule.cutZ - a.p[2]) / (b.p[2] - a.p[2]); out.push({ p: lerp(a.p, b.p, s), n: lerp(a.n, b.n, s) }); }
    }
    return out;
  };
  const addCut = (name, poly) => {
    let c = cut.get(name); if (!c) { c = { p: [], n: [] }; cut.set(name, c); }
    for (let k = 1; k + 1 < poly.length; k++) for (const v of [poly[0], poly[k], poly[k + 1]]) { c.p.push(...v.p); c.n.push(...v.n); }
  };
  for (let t = 0; t < idx.length; t += 3) {
    let name = label.get(find(weld[idx[t]]));
    if (name.endsWith('*')) {
      const base = name.slice(0, -1), z = [pos.getZ(idx[t]), pos.getZ(idx[t + 1]), pos.getZ(idx[t + 2])];
      const up = z.filter((v) => v > rule.cutZ).length;
      if (up === 3) name = base + '1';
      else if (up === 0) name = base + '2';
      else {                                       // crosses the cut: keep each side's piece
        const vs = [0, 1, 2].map((k) => ({ p: P(idx[t + k]), n: N(idx[t + k]) }));
        addCut(base + '1', clipSide(vs, true)); addCut(base + '2', clipSide(vs, false));
        continue;
      }
    }
    let a = tris.get(name); if (!a) { a = []; tris.set(name, a); } a.push(idx[t], idx[t + 1], idx[t + 2]);
  }
  const parts = [];
  const names = new Set([...tris.keys(), ...cut.keys()]);
  for (const name of rule.order.concat([...names].filter((k) => !rule.order.includes(k)))) {
    const list = tris.get(name) || [], extra = cut.get(name);
    if (!list.length && !extra) continue;
    const pg = new THREE.BufferGeometry();
    if (!extra) {
      for (const k in g.attributes) pg.setAttribute(k, g.attributes[k]);
      pg.setIndex(list);
    } else {                                       // cut piece: plain triangle list with the clipped triangles added
      const np = new Float32Array(list.length * 3 + extra.p.length), nn = new Float32Array(np.length);
      for (let k = 0; k < list.length; k++) { const i = list[k]; np.set(P(i), k * 3); nn.set(N(i), k * 3); }
      np.set(extra.p, list.length * 3); nn.set(extra.n, list.length * 3);
      pg.setAttribute('position', new THREE.BufferAttribute(np, 3));
      pg.setAttribute('normal', new THREE.BufferAttribute(nn, 3));
    }
    const mesh = new THREE.Mesh(pg, src.material.clone());
    mesh.name = name; mesh.position.copy(src.position); mesh.quaternion.copy(src.quaternion); mesh.scale.copy(src.scale);
    src.parent.add(mesh);
    parts.push({ name, objs: [mesh] });
  }
  src.parent.remove(src); src.material.dispose();
  return parts;
}

function disposeObject(obj) {
  obj.traverse(o => {
    if (o.geometry) o.geometry.dispose();
    const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
    mats.forEach(mat => {
      for (const k in mat) { const val = mat[k]; if (val && val.isTexture) val.dispose(); }
      mat.dispose();
    });
  });
}

// Clean-up for exported GLBs (same rules as hologram.html):
// drop flat helper planes that blow up the bounding box, and give untextured pure-black
// "fallback" materials a neutral machined-metal finish so they show on the black background.
function fixBlankMaterials(root, metalEnv) {
  // 1) drop zero-thickness meshes (flat backdrop planes) BEFORE anything measures the bounding box
  root.updateMatrixWorld(true);
  const meshes = [], drop = [];
  root.traverse((o) => { if (o.isMesh) meshes.push(o); });
  for (const o of meshes) {
    const s = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
    if (s.x < 1e-4 || s.y < 1e-4 || s.z < 1e-4) drop.push(o);
  }
  if (drop.length < meshes.length) drop.forEach((o) => { o.parent.remove(o); o.geometry.dispose(); });
  // 2) empty "fallback" materials (no texture, near-black) become machined metal; textured ones are left alone
  const isEmpty = (mat) => !mat || /fallback/i.test(mat.name || '') ||
    (!mat.map && mat.color && Math.max(mat.color.r, mat.color.g, mat.color.b) < 0x22 / 255);
  root.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    if (!mats.some(isEmpty)) return;
    // double-sided: VARCO shells/surfaces are single sheets and would vanish when seen from behind
    const metal = () => new THREE.MeshStandardMaterial({ color: 0xB9BFC6, roughness: 0.30, metalness: 0.88, envMap: metalEnv || null, envMapIntensity: 1.0, side: THREE.DoubleSide });
    o.material = Array.isArray(o.material) ? mats.map((mt) => isEmpty(mt) ? metal() : mt) : metal();
  });
  return root;
}

// where a model is opened decides what is around it:
//  'make' = 이미지 스튜디오 result (no 형태 수정, offers "3D 스튜디오에서 수정하기"), 'edit' = 3D 스튜디오
let nextCtx = 'edit';
// ---- reveal: a wireframe draws itself bottom → top, the solid model follows, then the wireframe fades ----
const _panR = new THREE.Vector3(), _panU = new THREE.Vector3();
// reveal: a cloud of points drifts in and settles onto the model's surface, a faint wireframe draws itself,
// then the solid model fills in bottom → top and the points and wireframe fade away
// points fade in on the surface, then the solid model fades in over them while the points fade out
const REVEAL = { ptsIn: 0.25, solidAt: 0.7, solid: 1.8, ptsOut: 0.8 };   // seconds; points gather a little longer, then the model fills in
const REVEAL_END = REVEAL.solidAt + REVEAL.solid + 0.05;
const PT_COUNT = 16000;
function prepReveal(model, maxDim) {
  const r = { t: 0, h: maxDim * 0.9, wires: [], mats: [], wirePlane: new THREE.Plane(new THREE.Vector3(0, -1, 0), 0), solidPlane: new THREE.Plane(new THREE.Vector3(0, -1, 0), 0) };
  const wireMat = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0, depthWrite: false, clippingPlanes: [r.wirePlane] });
  r.wireMat = wireMat; r.y0 = 0; r.step = (t) => revealStep(r, t, r.y0);
  const seen = new Set(), meshes = [];
  model.traverse((o) => {
    if (!o.isMesh || o.userData.revealWire) return;
    meshes.push(o);
    for (const mt of [].concat(o.material)) if (mt && !seen.has(mt)) { seen.add(mt); r.mats.push({ mt, tr: mt.transparent, op: mt.opacity, dw: mt.depthWrite }); mt.transparent = true; mt.opacity = 0; mt.needsUpdate = true; }
  });
  // point cloud: random vertices of the model, in the model's own space
  model.updateMatrixWorld(true);
  const inv = model.matrixWorld.clone().invert(), tot = meshes.reduce((a, o) => a + o.geometry.attributes.position.count, 0);
  const tgt = new Float32Array(PT_COUNT * 3), v3 = new THREE.Vector3();
  let n = 0;
  for (const o of meshes) {
    const pa = o.geometry.attributes.position, k = Math.max(1, Math.round(PT_COUNT * pa.count / Math.max(1, tot))), rel = inv.clone().multiply(o.matrixWorld);
    for (let i = 0; i < k && n < PT_COUNT; i++, n++) { v3.fromBufferAttribute(pa, (Math.random() * pa.count) | 0).applyMatrix4(rel); tgt.set([v3.x, v3.y, v3.z], n * 3); }
  }
  const box = new THREE.Box3(); for (let i = 0; i < n; i++) box.expandByPoint(v3.fromArray(tgt, i * 3));
  const ctr = box.getCenter(new THREE.Vector3()), rad = box.getSize(new THREE.Vector3()).length() / 2 || 1;
  // start: a soft, slightly tall cloud around the centre (gaussian), each point with its own delay
  const start = new Float32Array(n * 3), delay = new Float32Array(n);
  const g = () => { let s = 0; for (let i = 0; i < 4; i++) s += Math.random(); return (s - 2) / 2; };
  for (let i = 0; i < n; i++) {
    start[i * 3] = tgt[i * 3]; start[i * 3 + 1] = tgt[i * 3 + 1]; start[i * 3 + 2] = tgt[i * 3 + 2];
    delay[i] = Math.random() * 0.45;
  }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(start.slice(), 3));
  const pm = new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false });
  const pts = new THREE.Points(geo, pm); pts.raycast = () => {}; pts.userData.revealWire = true; pts.frustumCulled = false;
  model.add(pts);
  Object.assign(r, { pts, start, tgt: tgt.subarray(0, n * 3), delay, n });
  r.step(0);
  return r;
}
function tickReveal(r, dt, pivot) {
  r.y0 = pivot.position.y;
  if (loading.classList.contains('show') || performance.now() < revealHold) { r.step(0); return; }   // wait until the loading screen is gone
  if (lecNotice) {   // lecture PDF: once the bar is done, say what was made, then let the model appear
    if (window.varcoToast) window.varcoToast(lecNotice, 2000);
    lecNotice = null; revealHold = performance.now() + 1500; r.step(0); return;
  }
  if (!r.holoSent) { r.holoSent = true; if (v && v.holoId) holo.setModel(v.holoId); }
  r.t += dt; r.step(r.t);
  if (r.t > REVEAL_END) {                                           // done: back to plain materials
    for (const w of r.wires) w.removeFromParent();
    r.wireMat.dispose();
    r.pts.removeFromParent(); r.pts.geometry.dispose(); r.pts.material.dispose();
    for (const m of r.mats) { m.mt.transparent = m.tr; m.mt.opacity = m.op; m.mt.depthWrite = m.dw; m.mt.needsUpdate = true; }
    if (v && v.reveal === r) { v.reveal = null; playInfo(); }
  }
}
// learning info: after the model is in, the lines appear one by one and the overview types itself out
let infoRun = 0;
function playInfo() {
  const run = ++infoRun, sv = studio.querySelector('.sv.on');
  if (!sv) { studio.classList.remove('info-wait'); return; }
  const steps = [];
  for (const el of sv.children) {
    if (el.tagName === 'OL') for (const li of el.children) steps.push(li); else steps.push(el);
  }
  // hide every line instantly (no fade-out flash), then let the panel show
  steps.forEach((el) => {
    el.style.transition = 'none'; el.classList.add('ia', 'off');
    if (el.tagName === 'P' || el.tagName === 'LI') { el.dataset.full = el.dataset.full || el.textContent; el.textContent = ''; }
  });
  void sv.offsetHeight; steps.forEach((el) => { el.style.transition = ''; });
  studio.classList.remove('info-wait');
  const wait = (ms) => new Promise((res) => setTimeout(res, ms));
  (async () => {
    await wait(350);
    for (const el of steps) {
      if (run !== infoRun) return;
      if (el.tagName === 'P' || el.tagName === 'LI') {          // overview and learning points: typed out
        const full = el.dataset.full || (el.dataset.full = el.textContent);
        el.textContent = ''; el.classList.remove('off'); el.classList.add('typing');
        for (let i = 1; i <= full.length; i++) { if (run !== infoRun) { el.textContent = full; return; } el.textContent = full.slice(0, i); await wait(18); }
        el.classList.remove('typing'); await wait(el.tagName === 'LI' ? 120 : 200);
      } else { el.classList.remove('off'); await wait(el.tagName === 'LI' ? 260 : 220); }
    }
  })();
}
function holdInfo() {                    // a new model is coming: keep the info hidden until it has appeared
  infoRun++;
  studio.classList.add('info-wait');
  studio.querySelectorAll('.sv [data-full]').forEach((p) => { p.textContent = p.dataset.full; p.classList.remove('typing'); });
}
// planes keep y <= constant (world space, measured from the model's centre)
const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
const easeOut = (x) => { x = Math.min(1, Math.max(0, x)); return 1 - Math.pow(1 - x, 3); };
function revealStep(r, t, y0) {
  const lo = y0 - r.h / 2 - r.h * 0.05, span = r.h * 1.1;
  // points on the surface first, then the solid model fades in over them
  const s = smooth((t - REVEAL.solidAt) / REVEAL.solid);
  for (const m of r.mats) m.mt.opacity = m.op * s;
  if (r.pts) r.pts.material.opacity = 0.75 * smooth(t / REVEAL.ptsIn) * (1 - smooth((t - REVEAL.solidAt) / REVEAL.ptsOut));
}
function open(m) {
  const ctx = nextCtx; nextCtx = 'edit';
  holdInfo();
  setParts(null); setStress(null); setDrawing(m);
  currentId = m.uploaded ? '' : (m.id || ''); currentCtx = ctx;
  close(true);
  studio.classList.remove('empty');
  setMode('3d');
  rememberModel(m); resetPanel(); renderShelf(m); renderLecTray(m); syncInfoName(m);
  // 'make' (이미지 스튜디오 result) and 'study' (opened from the main page) both show the learning info, no 형태 수정
  studio.classList.toggle('ctx-make', ctx === 'make' || ctx === 'study');
  if (ctx === 'make') { closePanel(); markNav('assets'); }
  if (ctx === 'study') { closePanel(); markNav(null); }
  if (window.VarcoChat && window.VarcoChat.setStage) window.VarcoChat.setStage('model', { id: m.id || m.name, name: m.name });
  const my = ++token;
  setAuto(false);
  if (!m.make && !m.quiet) showLoading(m); else { stopLoading(); loading.classList.remove('show', 'error'); }
  studio.classList.add('open');

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, container.clientWidth / container.clientHeight, 0.01, 10000);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.localClippingEnabled = true;                // used by the wireframe → solid reveal
  container.appendChild(renderer.domElement);
  // reflections for the metal fallback material only (scene.environment stays empty so textured models look the same)
  const pmrem = new THREE.PMREMGenerator(renderer);
  const metalEnv = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();

  scene.add(new THREE.AmbientLight(0xffffff, 0.6));
  const key = new THREE.DirectionalLight(0xffffff, 1.0);
  key.position.set(5, 8, 5);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xffffff, 0.3);
  fill.position.set(-3, -2, -5);
  scene.add(fill);

  const pivot = new THREE.Group();   // the model turns on this, around its own centre
  scene.add(pivot);
  const camDir = new THREE.Vector3(0, 0.15, 1).normalize();
  let baseDist = 5;
  Object.assign(view, { rotX: START_VIEW.rotX, rotY: START_VIEW.rotY, zoom: 1, panX: 0, panY: 0 });
  Object.assign(target, view);

  const onResize = () => {
    requestAnimationFrame(() => {
      if (!v || v.renderer !== renderer) return;
      const w = container.clientWidth, h = container.clientHeight;
      if (!w || !h) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
  };
  window.addEventListener('resize', onResize);
  const ro = (window.ResizeObserver ? new ResizeObserver(onResize) : null); if (ro) ro.observe(container);

  const ray = new THREE.Raycaster();
  // mouse / trackpad: drag = rotate, right-drag / shift-drag = move the model sideways, wheel = zoom,
  // double-click = back to the centre (all ignored while the hand gesture is in charge)
  const cvs = renderer.domElement;
  let drag = null;
  let press = null;
  // grab the model = turn it; grab the empty space around it = slide it (right / middle / shift-drag always slide)
  const hitsModel = (e) => {
    if (!v || !v.model) return false;
    const r = cvs.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    return ray.intersectObject(v.model, true).some((h) => h.object.visible);
  };
  const onDown = (e) => {
    press = { x: e.clientX, y: e.clientY }; if (gestureOn) return;
    const pan = e.button === 2 || e.button === 1 || e.shiftKey || !hitsModel(e);
    drag = { x: e.clientX, y: e.clientY, pan };
    cvs.style.cursor = pan ? 'move' : 'grabbing';
    cvs.setPointerCapture(e.pointerId);
  };
  const onMove = (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (drag.pan) {                                      // screen pixels → world units at the model's distance
      const h = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * baseDist * view.zoom / Math.max(1, cvs.clientHeight);
      target.panX += dx * h; target.panY -= dy * h;
      const lim = baseDist * 0.9;                        // keep it on screen
      target.panX = THREE.MathUtils.clamp(target.panX, -lim, lim); target.panY = THREE.MathUtils.clamp(target.panY, -lim * 0.6, lim * 0.6);
    } else {
      target.rotY += dx * DRAG_SPEED;
      target.rotX = clampRotX(target.rotX + dy * DRAG_SPEED);
    }
    drag.x = e.clientX; drag.y = e.clientY;
  };
  cvs.addEventListener('contextmenu', (e) => e.preventDefault());
  cvs.addEventListener('dblclick', () => { target.panX = 0; target.panY = 0; });
  const onUp = (e) => {
    drag = null; cvs.style.cursor = '';
    if (!press || !parts.length || !e || e.type !== 'pointerup') { press = null; return; }
    const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y); press = null;
    if (moved > 5) return;                                   // that was a drag (rotate), not a click
    const r = cvs.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObjects(parts.filter(pVis).flatMap((p) => p.objs), false)[0];
    selectPart(hit ? parts.find((p) => p.objs.includes(hit.object)) : null);
  };
  const onWheel = (e) => { e.preventDefault(); if (!gestureOn) target.zoom = clampZoom(target.zoom * Math.exp(e.deltaY * (e.ctrlKey ? 0.03 : 0.0015))); };
  cvs.addEventListener('pointerdown', onDown); cvs.addEventListener('pointermove', onMove);
  cvs.addEventListener('pointerup', onUp); cvs.addEventListener('pointercancel', onUp);
  cvs.addEventListener('wheel', onWheel, { passive: false });

  const clock = new THREE.Clock();
  const outline = makeOutline(renderer);
  v = { scene, camera, renderer, pivot, onResize, ro, raf: 0, model: null, metalEnv, outline };
  const loop = () => {
    v.raf = requestAnimationFrame(loop);
    const dt = Math.min(clock.getDelta(), 0.1);
    const controlling = gestureOn ? gesture.isControlling() : !!drag;
    if (autoRotate && !controlling) target.rotY += AUTO_ROTATE_SPEED * dt;
    const spin = gestureOn ? gesture.spinRate : 0;            // joystick spin, applied directly
    if (spin) { const d = spin * dt; target.rotY += d; view.rotY += d; }
    const k = 1 - Math.pow(1 - EASE, dt * 60);
    const kTilt = 1 - Math.pow(1 - gesture.TILT_EASE, dt * 60);
    view.rotX += (target.rotX - view.rotX) * kTilt;
    view.rotY += (target.rotY - view.rotY) * k;
    view.zoom += (target.zoom - view.zoom) * k;
    view.panX += (target.panX - view.panX) * k; view.panY += (target.panY - view.panY) * k;
    if (v.distGoal) baseDist += (v.distGoal - baseDist) * k * 0.6;   // exploded / laid-out views need more room
    if (parts.length) tickParts(k * 0.5);
    pivot.rotation.set(view.rotX, view.rotY, 0);
    camera.position.copy(camDir).multiplyScalar(baseDist * view.zoom);
    camera.lookAt(0, 0, 0);
    // sideways move: slide the model in the screen plane (it still turns around its own centre)
    pivot.position.set(0, 0, 0).addScaledVector(_panR.setFromMatrixColumn(camera.matrixWorld, 0), view.panX).addScaledVector(_panU.setFromMatrixColumn(camera.matrixWorld, 1), view.panY);
    if (v.reveal) tickReveal(v.reveal, dt, pivot);
    renderer.render(scene, camera);
    if (partSel && pVis(partSel) && !v.reveal) outline.render(scene, camera, partSel.objs);
    updateGizmo(pivot, camera);
    tickStress(camera, container);
    tickCallout(camera, container);
    if (v.model) holo.sendTransform(view.rotX, view.rotY, view.zoom);   // hologram follows (~30 fps)
  };
  loop();

  const placeModel = (model) => {

    // centre the model on the origin so the pivot (and auto-rotate) turns it in place
    let box = new THREE.Box3().setFromObject(model);
    model.position.sub(box.getCenter(new THREE.Vector3()));
    pivot.add(model);
    v.model = model;

    // fit the camera from the bounding box (never a fixed distance)
    const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    baseDist = (maxDim / 2) / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * 1.6;
    camera.near = baseDist / 100; camera.far = baseDist * 100;
    camera.updateProjectionMatrix();
    v.baseDist0 = baseDist; v.distGoal = null;
    v.reveal = prepReveal(model, maxDim);                // points first, then the solid model

    currentGlb = m.glb || ('shape:' + (m.id || ''));
    currentName = m.name || '';
    // hologram: load quietly now, show when the model appears here (tickReveal), so both appear together
    v.holoId = m.holo || (!m.uploaded && m.id) || null;
    holo.preload(v.holoId);
  };
  if (m.make) { placeModel(m.make()); return; }       // a basic shape built right here
  const proc = !m.uploaded && PROCEDURAL[m.id];
  if (proc) {                                          // built in code (stress plate): same loading sequence, no file
    const model = proc();
    placeModel(model);
    setStress(model.children[0]);
    if (m.quiet) loading.classList.remove('show');
    else finishLoading(() => { if (my === token) loading.classList.remove('show'); });
    return;
  }
  gltfLoader.load(m.glb, (gltf) => {
    const model = gltf.scene;
    if (my !== token || !v) { disposeObject(model); return; }
    fixBlankMaterials(model, metalEnv);
    const rule = !m.uploaded && PART_RULES[m.id];
    const found = rule ? finishParts(model, rule.groups ? groupParts(model, rule) : splitParts(model, rule), rule) : [];
    placeModel(model);
    setParts(found, rule);
    if (m.quiet) loading.classList.remove('show');
    else finishLoading(() => { if (my === token) loading.classList.remove('show'); });
  }, (xhr) => {
    if (my !== token) return;
    // progress is shown by the staged sequence
  }, (err) => {
    if (my !== token) return;
    console.error(err);
    stopLoading();
    loading.classList.add('error');
    lStat.innerHTML = location.protocol === 'file:'
      ? '모델 파일을 불러오지 못했습니다.<br>index.html을 로컬 서버(예: VS Code Live Server)로 열어주세요.'
      : (m.uploaded ? '이 파일을 열 수 없어요.<br>GLB 파일인지 확인해주세요.' : '모델 파일을 불러오지 못했습니다.<br>' + m.glb + ' 경로를 확인해주세요.');
  });
}

function close(silent) {
  token++;
  if (v) {
    cancelAnimationFrame(v.raf);
    window.removeEventListener('resize', v.onResize);
    if (v.ro) v.ro.disconnect();
    if (v.model) disposeObject(v.model);
    if (v.metalEnv) v.metalEnv.dispose();
    if (v.outline) v.outline.dispose();
    if (pcall) pcall.style.display = 'none';
    v.renderer.dispose();
    v.renderer.forceContextLoss();
    v.renderer.domElement.remove();
    v = null;
  }
  setAuto(false);
  stopLoading();
  setParts(null); setStress(null);
  if (gestureOn) setGesture(false);
  if (silent === true) return;
  loading.classList.remove('show', 'error');
  studio.classList.remove('open', 'empty');
  if (currentGlb) { currentGlb = null; holo.clear(); }
}

// studio modes: '3d' (viewer) / 'image' (image studio)
// studio modes: 'image' (이미지 스튜디오: upload, files, make) / 'models' (3D 스튜디오: models made so far) / '3d' (viewer)
function setMode(mode) {
  if (mode === 'image' && studio.dataset.mode !== 'image') resetImageStudio();
  studio.dataset.mode = mode;
  studio.classList.remove('ctx-make');
  markNav(mode === 'image' ? 'assets' : 'create');
  if (mode === 'image') renderImages();
  if (mode === 'models') renderShelf(null);
  if (mode !== '3d' && window.VarcoChat && window.VarcoChat.setStage) window.VarcoChat.setStage('create');
  closePanel(); if (typeof closeLib === 'function') closeLib();
  // 3D 스튜디오 = editing: the 형태 수정 panel is always there (locked until a model is open)
  if (mode === '3d' || mode === 'models') { showPanel('tool'); shapeText.disabled = mode !== '3d';
    shapeText.placeholder = mode === '3d' ? '모델을 어떻게 바꿀지 적어 주세요 (예: 톱니 수를 늘려 줘, 볼트를 더 굵게, 플랜지를 얇게)' : '먼저 왼쪽에서 수정할 3D 모델을 골라 주세요.'; }
}
function openStudioView(mode) {
  close(true);
  loading.classList.remove('show', 'error');
  studio.querySelectorAll('.sv').forEach(el => el.classList.remove('on'));
  studio.classList.add('open');
  studio.dataset.mode = '';
  setMode(mode);
}
// 3D 스튜디오 list: every model opened in this visit
const made = [];
function rememberModel(m) {
  if (m.make) return;
  const key = m.uploaded ? m.glb : (m.name + '|' + (m.id || ''));
  if (made.some(x => x.key === key)) return;      // keep the shelf order steady
  made.unshift({ key, m });
}
function renderModels() {
  const grid = document.getElementById('mdGrid');
  grid.innerHTML = '';
  // models made in this visit first, then the prepared ones
  const list = made.map(x => x.m);
  for (const k in (window.VARCO_MODELS || {})) for (const pm of window.VARCO_MODELS[k]) if (pm.real && !list.some(x => x.id === pm.id && x.name === pm.name)) list.push(pm);
  const FIELD = { mech: 'MECHANICAL', arch: 'ARCHITECTURE', med: 'PRE-MEDICINE' };
  const fieldOf = (m) => { if (m.uploaded) return 'MY FILE'; for (const k in (window.VARCO_MODELS || {})) if (window.VARCO_MODELS[k].some(x => x.id === m.id)) return FIELD[k] || k.toUpperCase(); return '3D MODEL'; };
  document.getElementById('mdCount').textContent = list.length;
  for (const m of list) {
    const c = document.createElement('button'); c.type = 'button'; c.className = 'md-card'; c.title = m.name;
    const th = document.createElement('div'); th.className = 'md-thumb';
    if (m.img) { const im = document.createElement('img'); im.src = m.img; im.alt = ''; th.appendChild(im); }
    else th.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/></svg>';
    const go = document.createElement('em'); go.textContent = '수정하기'; th.appendChild(go);
    const info = document.createElement('div'); info.className = 'md-info';
    const tag = document.createElement('span'); tag.className = 'md-tag'; tag.textContent = fieldOf(m);
    const nm = document.createElement('b'); nm.className = 'md-name'; nm.textContent = m.name;
    const ds = document.createElement('span'); ds.className = 'md-desc'; ds.textContent = m.sub || (m.uploaded ? '내 컴퓨터에서 불러온 모델' : '');
    info.append(tag, nm, ds);
    c.append(th, info);
    c.addEventListener('click', () => {
      if (m.uploaded) showCustomInfo('MY FILE', m.name, '내 컴퓨터에서 불러온 3D 모델이에요. 이 창에서만 보이고 어디로도 전송되지 않아요.');
      else studio.querySelectorAll('.sv').forEach(el => el.classList.toggle('on', el.dataset.for === m.id));
      open(Object.assign({}, m, { minLoad: 1200 }));
    });
    grid.appendChild(c);
  }
  // a way to make a new one, last in the grid
  const nw = document.createElement('button'); nw.type = 'button'; nw.className = 'md-new';
  nw.innerHTML = '<i>+</i>새 3D 모델 만들기';
  nw.addEventListener('click', () => { openStudioView('image'); setGallery(null); imPromptText.focus(); });
  grid.appendChild(nw);
}
// ---- 3D 스튜디오 shelf: the models to work on, at the bottom of the stage ----
function shelfList() {
  // new models (made or uploaded in this visit) first, then the prepared ones in a fixed order
  const prepared = [];
  for (const k in (window.VARCO_MODELS || {})) for (const pm of window.VARCO_MODELS[k]) if (pm.real) prepared.push(pm);
  const isPrepared = (m) => prepared.some(p => p.id === m.id && p.name === m.name);
  return made.map(x => x.m).filter(m => !isPrepared(m)).concat(prepared);
}
let shelfCur = null;
function openOnStage(m, quiet) {
  if (m.uploaded) showCustomInfo('MY FILE', m.name, '내 컴퓨터에서 불러온 3D 모델이에요. 이 창에서만 보이고 어디로도 전송되지 않아요.');
  else studio.querySelectorAll('.sv').forEach(el => el.classList.toggle('on', el.dataset.for === m.id));
  open(Object.assign({}, m, { quiet: !!quiet }));
}
function openLatest() {
  const list = shelfList();
  if (!list.length) { openStudioView('image'); setGallery(null); return; }
  openOnStage(list[0], true);
}
const SHELF_MAX = 6;
const sameModel = (a, b) => !!a && !!b && (a.uploaded || b.uploaded ? a.glb === b.glb : (a.name === b.name && a.id === b.id));
function renderShelf(cur) {
  const sh = document.getElementById('stShelf'); sh.innerHTML = '';
  shelfCur = cur;
  const all = shelfList();
  let shown = all.slice(0, SHELF_MAX);
  if (cur && !shown.some(m => sameModel(m, cur))) { const hit = all.find(m => sameModel(m, cur)); if (hit) shown = [hit].concat(shown.slice(0, SHELF_MAX - 1)); }
  for (const m of shown) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'sh-item'; b.title = m.name;
    const same = cur && (m.uploaded ? m.glb === cur.glb : (m.name === cur.name && m.id === cur.id));
    if (same) b.classList.add('on');
    if (m.img) { const im = document.createElement('img'); im.src = m.img; im.alt = ''; b.appendChild(im); }
    else b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/></svg>';
    b.addEventListener('click', () => { if (!b.classList.contains('on')) openOnStage(m, true); });
    sh.appendChild(b);
  }
  const lib = document.createElement('button'); lib.type = 'button'; lib.className = 'sh-all'; lib.title = '내 3D 모델 전체 보기';
  lib.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></svg><span>전체 ' + all.length + '</span>';
  lib.addEventListener('click', openLib);
  sh.appendChild(lib);
  const sep = document.createElement('i'); sep.className = 'sh-sep'; sh.appendChild(sep);
  const nw = document.createElement('button'); nw.type = 'button'; nw.className = 'sh-new';
  nw.innerHTML = '<span>+</span>새 모델';
  nw.addEventListener('click', () => { openStudioView('image'); setGallery(null); imPromptText.focus(); });
  sh.appendChild(nw);
  ['pointerdown', 'pointermove', 'wheel'].forEach(ev => sh.addEventListener(ev, e => e.stopPropagation()));
}

let lastPrompt = '';

// ---- 모든 3D 모델: search + 전공 filter, for when the shelf is not enough ----
const FIELD_KO = { mech: '기계', arch: '건축', med: '의예' };
function fieldKey(m) {
  if (m.uploaded) return 'mine';
  for (const k in (window.VARCO_MODELS || {})) if (window.VARCO_MODELS[k].some(x => x.id === m.id)) return k;
  return 'mine';
}
const fieldLabel = (k) => FIELD_KO[k] || (k === 'mine' ? '내 파일' : k);
const mdLib = document.getElementById('mdLib'), mlQuery = document.getElementById('mlQuery');
let mlField = 'all';
function renderLib() {
  const all = shelfList();
  document.getElementById('mlCount').textContent = all.length;
  const keys = [...new Set(all.map(fieldKey))];
  const chips = document.getElementById('mlChips'); chips.innerHTML = '';
  for (const k of ['all'].concat(keys)) {
    const c = document.createElement('button'); c.type = 'button'; c.textContent = k === 'all' ? '전체' : fieldLabel(k);
    c.classList.toggle('on', k === mlField);
    c.addEventListener('click', () => { mlField = k; renderLib(); });
    chips.appendChild(c);
  }
  const q = mlQuery.value.trim().toLowerCase();
  const list = all.filter(m => (mlField === 'all' || fieldKey(m) === mlField) && (!q || (m.name + ' ' + (m.sub || '')).toLowerCase().includes(q)));
  const grid = document.getElementById('mlGrid'); grid.innerHTML = '';
  if (!list.length) { grid.innerHTML = '<p class="ml-none">찾는 모델이 없어요.</p>'; return; }
  for (const m of list) {
    const c = document.createElement('button'); c.type = 'button'; c.className = 'ml-item' + (sameModel(m, shelfCur) ? ' on' : ''); c.title = m.name;
    const th = document.createElement('div'); th.className = 'ml-thumb';
    if (m.img) { const im = document.createElement('img'); im.src = m.img; im.alt = ''; im.loading = 'lazy'; th.appendChild(im); }
    else th.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/></svg>';
    const nm = document.createElement('b'); nm.textContent = m.name;
    const tg = document.createElement('span'); tg.textContent = fieldLabel(fieldKey(m)) + (m.sub ? ' · ' + m.sub : '');
    c.append(th, nm, tg);
    c.addEventListener('click', () => { closeLib(); if (!sameModel(m, shelfCur)) openOnStage(m, true); });
    grid.appendChild(c);
  }
}
function openLib() { mlField = 'all'; mlQuery.value = ''; renderLib(); mdLib.classList.add('open'); mdLib.setAttribute('aria-hidden', 'false'); setTimeout(() => mlQuery.focus(), 60); }
function closeLib() { mdLib.classList.remove('open'); mdLib.setAttribute('aria-hidden', 'true'); }
mlQuery.addEventListener('input', renderLib);
document.getElementById('mlClose').addEventListener('click', closeLib);
mdLib.addEventListener('click', (e) => { if (e.target === mdLib) closeLib(); });
mdLib.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') closeLib(); });
['pointerdown', 'pointermove', 'wheel'].forEach(ev => mdLib.addEventListener(ev, e => e.stopPropagation()));

// left menu: 만들기 / 내 에셋 / 튜토리얼
studio.querySelectorAll('.sbtn[data-nav]').forEach(b => b.addEventListener('click', () => {
  const k = b.dataset.nav;
  if (k === 'create') { openStudioView('models'); return; }
  if (k === 'assets') { openStudioView('image'); setGallery(null); imPromptText.focus(); return; }
  if (k === 'tutorial' && window.VarcoTutorial) window.VarcoTutorial.open();
}));
function markNav(k) { studio.querySelectorAll('.sbtn[data-nav]').forEach(b => b.classList.toggle('on', b.dataset.nav === k)); }


// ---- image studio: prompt and/or reference image -> 3D ----
const imBody = document.getElementById('imBody'), imFile = document.getElementById('imFile');
const imPrompt = document.getElementById('imPrompt'), imPromptText = document.getElementById('imPromptText');
const imAttach = document.getElementById('imAttach'), imGo = imPrompt.querySelector('.im-go');
const uploads = [];          // this visit only (nothing is sent anywhere)
let imTab = 'recent', imSel = null;
const samples = () => {
  const out = [];
  for (const k in (window.VARCO_MODELS || {})) for (const m of window.VARCO_MODELS[k]) if (m.real) out.push({ name: m.name, url: m.plan || m.img, modelId: m.id });
  return out;
};
function syncComposer() {
  imAttach.hidden = !imSel;
  if (imSel) { imAttach.querySelector('img').src = imSel.url; imAttach.querySelector('span').textContent = imSel.name; }
  imGo.disabled = !imSel && !imPromptText.value.trim();
}
function pick(it) { imSel = it; syncComposer(); renderImages(); imPromptText.focus(); }
// 최근 파일 / 전체 파일 / 휴지통: a file gallery (no composer). Clicking a prepared model opens it;
// clicking an upload takes it to the 만들기 composer as the reference image.
function setGallery(tab) {
  if (tab) imTab = tab;
  stImage.classList.toggle('gallery', !!tab);
  if (tab) stImage.classList.remove('start');
  studio.querySelectorAll('.im-tabs button').forEach(b => b.classList.toggle('on', !!tab && b.dataset.tab === tab));
  renderImages();
}
function renderImages() {
  imBody.innerHTML = '';
  if (!stImage.classList.contains('gallery')) return;
  if (imTab === 'trash') { imBody.innerHTML = '<p class="im-none">휴지통이 비어 있어요.</p>'; return; }
  const list = uploads.concat(samples());
  const upBtn = (big) => { const u = document.createElement('button'); u.type = 'button'; u.className = 'im-upload' + (big ? ' big' : '');
    u.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.8"/><path d="M5 20l9-9 7 7"/></svg><b>이미지, 사진 또는 도안 업로드</b>';
    u.addEventListener('click', () => { uploadTarget = 'gallery'; imFile.click(); }); return u; };
  if (imTab === 'home') {
    const home = document.createElement('div'); home.className = 'im-home im-start';
    const p = document.createElement('p'); p.textContent = '최근 3D 모델이 없습니다';
    const b = document.createElement('button'); b.type = 'button';
    b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/></svg>첫 3D 모델 만들기';
    b.addEventListener('click', () => { setGallery(null); imPromptText.focus(); });
    home.append(p, b); imBody.append(home); return;
  }      // 이미지 스튜디오 first screen: just the upload icon
  const g = document.createElement('div'); g.className = 'im-grid';
  for (const it of list) {
    const c = document.createElement('button'); c.type = 'button'; c.className = 'im-card'; c.title = it.name;
    const im = document.createElement('img'); im.src = it.url; im.alt = it.name;
    c.append(im);
    c.addEventListener('click', () => {
      if (it.modelId) { generate('', it); return; }
      setGallery(null); pick(it);
    });
    g.appendChild(c);
  }
  imBody.append(g);
}
function resetImageStudio() {
  imTab = 'recent'; imSel = null;
  stImage.classList.remove('gallery');
  studio.querySelectorAll('.im-tabs button').forEach(b => b.classList.remove('on'));
  imPromptText.value = ''; imPromptText.style.height = 'auto';
  syncComposer();
}
// ---- gala demo: recognise the prepared model pictures, so attaching one makes that model ----
// Each picture is compared with the reference copies in images/ref/ (tiny 24×24 colour thumbnails);
// the file name is checked first. Anything else keeps the old behaviour.
const GALA_REFS = [
  { id: 'flange-gear-coupling', words: /flange|coupling|플랜지|커플링/i },
  { id: 'planetary-gearbox', words: /planet|유성/i },
  { id: 'stress-plate', words: /stress|plate|응력/i },
  { id: 'venturi', words: /venturi|벤투리/i },
  { id: 'worm-gear', words: /worm|웜/i },
  { id: 'house-1f', words: /arch|house|plan|평면|주택|건축/i },
];
const FP = 24;
// fingerprint = the object itself: find where the picture is not background, crop a square around it,
// shrink to 24×24 colour. Different framing, size, file type or a lighter background no longer matter.
async function fingerprint(url) {
  const img = new Image(); img.src = url; await img.decode();
  const W = 256, c0 = document.createElement('canvas'); c0.width = c0.height = W;
  const x0 = c0.getContext('2d', { willReadFrequently: true });
  const k = W / Math.max(img.naturalWidth, img.naturalHeight), dw = img.naturalWidth * k, dh = img.naturalHeight * k;
  x0.fillStyle = '#000'; x0.fillRect(0, 0, W, W); x0.drawImage(img, (W - dw) / 2, (W - dh) / 2, dw, dh);
  const d0 = x0.getImageData(0, 0, W, W).data;
  // background = the colour of the corners
  const bg = [0, 0, 0]; const corners = [[2, 2], [W - 3, 2], [2, W - 3], [W - 3, W - 3]];
  for (const [cx, cy] of corners) { const i = (cy * W + cx) * 4; bg[0] += d0[i] / 4; bg[1] += d0[i + 1] / 4; bg[2] += d0[i + 2] / 4; }
  let x1 = W, y1 = W, x2 = -1, y2 = -1;
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    if (Math.abs(d0[i] - bg[0]) + Math.abs(d0[i + 1] - bg[1]) + Math.abs(d0[i + 2] - bg[2]) > 60) { if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; }
  }
  if (x2 < 0) { x1 = 0; y1 = 0; x2 = W - 1; y2 = W - 1; }
  const s = Math.max(x2 - x1, y2 - y1) * 1.08 + 2, cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
  // each of the 24×24 cells keeps the strongest difference from the background inside it (not the average),
  // so thin pencil-like lines of a white drawing still leave a clear print
  const out = new Float32Array(FP * FP * 3), ox = cx - s / 2, oy = cy - s / 2;
  for (let y = 0; y < W; y++) {
    const v = Math.floor((y - oy) / s * FP); if (v < 0 || v >= FP) continue;
    for (let x = 0; x < W; x++) {
      const u = Math.floor((x - ox) / s * FP); if (u < 0 || u >= FP) continue;
      const i = (y * W + x) * 4, j = (v * FP + u) * 3;
      for (let ch = 0; ch < 3; ch++) { const dv = Math.abs(d0[i + ch] - bg[ch]) / 255; if (dv > out[j + ch]) out[j + ch] = dv; }
    }
  }
  return out;
}
let galaPrints = null;
function galaRefs() {
  if (!galaPrints) galaPrints = Promise.all(GALA_REFS.map(async (r) => ({ id: r.id, fp: await fingerprint('images/ref/ref-' + r.id + '.png').catch(() => null) })));
  return galaPrints;
}
async function identifyImage(it) {
  const byName = GALA_REFS.find((r) => r.words.test(it.name || ''));
  try {
    const [fp, refs] = await Promise.all([fingerprint(it.url), galaRefs()]);
    const scored = refs.filter((r) => r.fp).map((r) => { let s = 0; for (let i = 0; i < fp.length; i++) s += Math.abs(fp[i] - r.fp[i]); return { id: r.id, d: s / fp.length }; }).sort((a, b) => a.d - b.d);
    it.match = scored;
    if (scored.length && scored[0].d < 0.09 && (!scored[1] || scored[0].d < scored[1].d * 0.8)) { it.modelId = scored[0].id; return it; }
    if (!byName && scored.length && scored[0].d < 0.16) { it.modelId = scored[0].id; return it; }   // closest of the five
  } catch (e) { /* not a readable picture: fall back to the name */ }
  if (byName) it.modelId = byName.id;
  return it;
}
window.varcoIdentify = (url, name) => identifyImage({ url, name: name || '' });   // for checking at the venue
let uploadTarget = null;     // 'gallery' when the 이미지 스튜디오 upload box asked for the file
function addFiles(files, toGallery) {
  const model = [...files].find(f => /\.(glb|gltf)$/i.test(f.name));
  if (model) { openModelFile(model); return; }            // a 3D file needs no generating: open it
  const pdf = [...files].find(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (pdf) { addLecturePdf(pdf, toGallery); return; }
  const imgs = [...files].filter(f => f.type.startsWith('image/'));
  if (!imgs.length) return;
  const mk = (f) => { const it = { name: f.name, url: URL.createObjectURL(f) }; it.ready = identifyImage(it); return it; };
  if (toGallery) { for (const f of imgs) uploads.unshift(mk(f)); setGallery('recent'); return; }
  stImage.classList.remove('start');
  for (const f of imgs) uploads.unshift(mk(f));
  setGallery(null);
  pick(uploads[0]);
}
// a lecture PDF: recognised by the marker in its document info (title) or, failing that, by its file name
async function identifyPdf(it, f) {
  try {
    const buf = new Uint8Array(await f.arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    for (const k in LECTURES) if (LECTURES[k].mark.test(s)) { it.lecture = k; return it; }
  } catch (e) { /* unreadable: fall back to the name */ }
  for (const k in LECTURES) if (LECTURES[k].words.test(f.name)) { it.lecture = k; return it; }
  return it;
}
function addLecturePdf(f, toGallery) {
  const it = { name: f.name, url: LECTURES.ch1.cover, pdf: true };
  it.ready = identifyPdf(it, f);
  uploads.unshift(it);
  if (toGallery) { setGallery('recent'); return; }
  stImage.classList.remove('start');
  setGallery(null);
  pick(it);
}
let lecActive = null, lecNotice = null, revealHold = 0, peekT = 0;
// the info panel's MODEL line follows the name the model was opened under (e.g. the lecture's 구멍이 있는 인장판)
function syncInfoName(m) {
  const sv = m && studio.querySelector('.sv[data-for="' + m.id + '"]'); if (!sv) return;
  const dd = sv.querySelectorAll('dd')[1]; if (!dd) return;
  if (!dd.dataset.orig) dd.dataset.orig = dd.textContent;
  dd.textContent = m.infoName || dd.dataset.orig;
}
function renderLecTray(cur) {
  let tray = document.getElementById('lecTray');
  if (!tray) { tray = document.createElement('div'); tray.id = 'lecTray'; tray.className = 'lec-tray'; document.getElementById('stShelf').parentNode.appendChild(tray);
    ['pointerdown', 'pointermove', 'wheel'].forEach(ev => tray.addEventListener(ev, e => e.stopPropagation())); }
  const inLec = lecActive && cur && lecActive.list.some(m => m.name === cur.name && m.id === cur.id);
  if (!inLec) { lecActive = null; tray.classList.remove('on'); studio.classList.remove('lec-on'); const pk = document.getElementById('lecPeek'); if (pk) pk.classList.remove('on'); return; }
  const L = LECTURES[lecActive.key];
  tray.innerHTML = '';
  let peek = document.getElementById('lecPeek');
  if (!peek) { peek = document.createElement('div'); peek.id = 'lecPeek'; peek.className = 'lt-peek'; peek.innerHTML = '<img alt="">'; tray.parentNode.appendChild(peek); }
  lecActive.list.forEach((m, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'lt-item'; b.title = m.name;
    if (m.name === cur.name && m.id === cur.id) b.classList.add('on');
    if (lecActive.pop) { b.classList.add('pop'); b.style.animationDelay = (0.25 + i * 0.16) + 's'; }
    b.innerHTML = '<img alt=""><small></small><span></span>';
    b.querySelector('img').src = m.img; b.querySelector('small').textContent = m.sub || ''; b.querySelector('span').textContent = m.name;
    b.addEventListener('click', () => { if (b.classList.contains('on')) return; nextCtx = 'make'; openOnStage(m, true); });   // quiet: no loading bar, the point reveal still plays
    // hover: the 2D drawing pops up larger above the card
    // grows out of the card's own thumbnail after a short hover, slides across when moving to the next card
    b.addEventListener('mouseenter', () => {
      clearTimeout(peekT);
      peekT = setTimeout(() => {
        const wasOn = peek.classList.contains('on');
        peek.querySelector('img').src = m.img;
        const r = b.getBoundingClientRect(), pr = peek.parentNode.getBoundingClientRect(), w = 440;
        const left = Math.max(12, Math.min(pr.width - w - 12, r.left - pr.left + r.width / 2 - w / 2));
        if (!wasOn) peek.style.transition = 'none';
        peek.style.left = left + 'px';
        peek.style.bottom = (pr.bottom - r.top + 10) + 'px';
        peek.style.transformOrigin = (r.left - pr.left + r.width / 2 - left) + 'px calc(100% + ' + (r.height / 2 + 10) + 'px)';
        if (!wasOn) { void peek.offsetWidth; peek.style.transition = ''; }
        peek.classList.add('on');
      }, peek.classList.contains('on') ? 0 : 140);
    });
    b.addEventListener('mouseleave', () => { clearTimeout(peekT); peekT = setTimeout(() => peek.classList.remove('on'), 60); });
    tray.appendChild(b);
  });
  lecActive.pop = false;
  tray.classList.add('on'); studio.classList.add('lec-on');
}
// all the 3D models of a lecture note at once: they line up on the shelf, the first one opens
function openLecture(key) {
  const L = LECTURES[key], list = L.models();
  for (const m of list.slice().reverse()) { const k = m.name + '|' + m.id; if (!made.some(x => x.key === k)) made.unshift({ key: k, m }); }
  lecActive = { key, list, pop: true };
  studio.querySelectorAll('.sv').forEach(el => el.classList.toggle('on', el.dataset.for === list[0].id));
  nextCtx = 'make';
  // a second longer than a normal load, with a status line under the bar
  open(Object.assign({}, list[0], { minLoad: LOAD_MIN, lstages: [
    ['', 'PDF에서 도면을 찾고 있어요'], ['', '투상도와 치수를 읽고 있어요'], ['', '단면과 형상을 맞춰 보고 있어요'],
    ['', '3D 모델을 만들고 있어요'] ] }));
  lecNotice = '도면 ' + list.length + '개를 찾았어요. 아래에서 하나씩 살펴보세요.';
}
document.getElementById('imAdd').addEventListener('click', () => { uploadTarget = null; imFile.click(); });
document.getElementById('imAttachX').addEventListener('click', () => pick(null));
imFile.addEventListener('change', () => { addFiles(imFile.files, uploadTarget === 'gallery'); uploadTarget = null; imFile.value = ''; });
studio.querySelectorAll('.im-tabs button').forEach(b => b.addEventListener('click', () => {
  setGallery(b.dataset.tab);
}));
imPrompt.querySelectorAll('.im-seg button').forEach(b => b.addEventListener('click', () => {
  imPrompt.querySelectorAll('.im-seg button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
}));
imPromptText.addEventListener('input', () => { imPromptText.style.height = 'auto'; imPromptText.style.height = Math.min(180, imPromptText.scrollHeight) + 'px'; syncComposer(); });
imPromptText.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) { e.preventDefault(); imPrompt.requestSubmit(); } });
const stImage = studio.querySelector('.st-image');
['dragenter', 'dragover'].forEach(ev => stImage.addEventListener(ev, e => { e.preventDefault(); imPrompt.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => stImage.addEventListener(ev, e => { e.preventDefault(); if (ev === 'drop' || !stImage.contains(e.relatedTarget)) imPrompt.classList.remove('drag'); }));
stImage.addEventListener('drop', e => { if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files, stImage.classList.contains('gallery')); });

// "generate" (prototype: shows the closest sample model; the loading screen uses the reference image if there is one)
const BEAM_WORDS = /건축|구조|보\b|콘크리트|철근|beam|concrete|rebar|architect/i;
// The VARCO 3D API is not connected yet: a text-only prompt can't be turned into a model, so it just says so.
// With a picked image (a sample file or an upload) the model opens as before.
const PROMPT_ONLY_READY = false;
function generate(prompt, att) {
  att = att || null;
  const preset = !att && window.VarcoChat && window.VarcoChat.presetFor ? window.VarcoChat.presetFor(prompt) : null;
  if (att && att.pdf) {
    if (att.lecture) { lastPrompt = prompt || ''; openLecture(att.lecture); return; }
    if (window.varcoToast) window.varcoToast('이 PDF에서는 아직 3D로 만들 도면을 찾지 못했어요.'); return false;
  }
  if (!att && !preset && !PROMPT_ONLY_READY) { if (window.varcoToast) window.varcoToast('프롬프트만으로 만드는 기능은 현재 준비 중입니다.'); return false; }
  const id = preset || (att && att.modelId) || 'flange-gear-coupling';
  let m = null;
  for (const k in window.VARCO_MODELS) { const f = window.VARCO_MODELS[k].find(x => x.id === id); if (f) m = f; }
  if (!m) return;
  studio.querySelectorAll('.sv').forEach(el => el.classList.toggle('on', el.dataset.for === id));
  nextCtx = 'make'; lastPrompt = prompt || '';
  open(att ? Object.assign({}, m, { img: att.url, name: att.modelId ? m.name : att.name.replace(/\.[^.]+$/, '') }) : m);
}
if (window.VarcoChat) {
  // chat -> composer: a prompt written with the helper, or a picture sent in the chat
  let typing = 0;
  window.VarcoChat.usePrompt = (p, animate) => {
    if (studio.dataset.mode !== 'image') openStudioView('image');
    setGallery(null); const my = ++typing;
    const put = (s) => { imPromptText.value = s; imPromptText.dispatchEvent(new Event('input')); };
    if (!animate) { put(p); imPromptText.focus(); return; }
    put(''); imPromptText.focus(); let i = 0;
    const step = () => { if (my !== typing) return; i = Math.min(p.length, i + 1); put(p.slice(0, i)); if (i < p.length) setTimeout(step, 28); };
    step();
  };
  window.VarcoChat.useImage = (att) => { const it = { name: att.name, url: att.url }; it.ready = identifyImage(it); uploads.unshift(it); if (studio.dataset.mode !== 'image') openStudioView('image');
    setGallery(null); pick(it); };
}
const imTry = document.getElementById('imTry');
if (imTry) for (const k in (window.VARCO_MODELS || {})) for (const m of window.VARCO_MODELS[k]) if (m.real) {
  const b = document.createElement('button'); b.type = 'button';
  const im = document.createElement('img'); im.src = m.img; im.alt = ''; const sp = document.createElement('span'); sp.textContent = m.name;
  b.append(im, sp);
  b.addEventListener('click', () => { studio.querySelectorAll('.sv').forEach(el => el.classList.toggle('on', el.dataset.for === m.id)); open(m); });
  imTry.appendChild(b);
}
imPrompt.addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = imPromptText.value.trim();
  if (!q && !imSel) { imPromptText.focus(); return; }
  if (imSel && imSel.ready) await imSel.ready;  // wait for the picture to be recognised (a few ms)
  if (generate(q, imSel) === false) return;     // not available yet: keep what was typed
  imPromptText.value = ''; imPromptText.style.height = 'auto'; imSel = null; syncComposer();
});
syncComposer();

// "무료로 시작하기": the studio with nothing loaded yet
function openEmpty() { openStudioView('image'); setGallery(null); }
// 3D 스튜디오 with nothing made yet: "첫 3D 모델 만들기" goes to the 이미지 스튜디오 composer

document.getElementById('heroStart').addEventListener('click', (e) => { e.preventDefault(); openEmpty(); });
// "첫 에셋 만들기": back to the page, at the majors to pick a model
// ---- 3D studio start screen: open a GLB, start from a basic shape, or a sample model ----
const SHAPE_MAT = () => new THREE.MeshStandardMaterial({ color: 0xbfc3c9, metalness: 0.35, roughness: 0.42 });
function gearGeometry(teeth = 14) {
  const sh = new THREE.Shape(), rO = 1, rI = 0.8, n = teeth * 4;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2, r = (i % 4 === 1 || i % 4 === 2) ? rO : rI;
    const x = Math.cos(a) * r, y = Math.sin(a) * r;
    if (i === 0) sh.moveTo(x, y); else sh.lineTo(x, y);
  }
  const hole = new THREE.Path(); hole.absarc(0, 0, 0.28, 0, Math.PI * 2, true); sh.holes.push(hole);
  const g = new THREE.ExtrudeGeometry(sh, { depth: 0.35, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 2 });
  g.center(); return g;
}
const SHAPES = {
  box:      { name: '정육면체', desc: '모서리 길이가 같은 정육면체예요.', geo: () => new THREE.BoxGeometry(1.4, 1.4, 1.4) },
  cylinder: { name: '원기둥', desc: '축 부품, 샤프트, 기둥의 기본 형태예요.', geo: () => new THREE.CylinderGeometry(0.7, 0.7, 1.6, 64) },
  sphere:   { name: '구', desc: '베어링 볼, 관절 같은 둥근 형태의 기본이에요.', geo: () => new THREE.SphereGeometry(0.9, 64, 32) },
  cone:     { name: '원뿔', desc: '테이퍼, 노즐 같은 형태의 기본이에요.', geo: () => new THREE.ConeGeometry(0.8, 1.6, 64) },
  torus:    { name: '토러스', desc: 'O-링, 개스킷 같은 고리 형태예요.', geo: () => new THREE.TorusGeometry(0.75, 0.26, 32, 96) },
  gear:     { name: '기어', desc: '이 14개짜리 평기어예요. 회전시켜 이의 모양을 살펴보세요.', geo: () => gearGeometry(14) },
};
function showCustomInfo(field, name, desc) {
  studio.querySelectorAll('.sv').forEach(el => el.classList.toggle('on', el.dataset.for === 'custom'));
  document.getElementById('cvField').textContent = field;
  document.getElementById('cvName').textContent = name;
  document.getElementById('cvDesc').textContent = desc;
}
(studio.querySelectorAll('.s3-prim')||[]).forEach(b => b.addEventListener('click', () => {
  const k = b.dataset.prim, sp = SHAPES[k];
  showCustomInfo('BASIC SHAPE', sp.name, sp.desc);
  open({ id: k, name: sp.name, make: () => { const g = new THREE.Group(); g.add(new THREE.Mesh(sp.geo(), SHAPE_MAT())); return g; } });
}));
function openModelFile(f) {
  if (!f) return;
  if (!/\.(glb|gltf)$/i.test(f.name)) { if (window.varcoToast) window.varcoToast('GLB 파일만 열 수 있어요.'); return; }
  showCustomInfo('MY FILE', f.name.replace(/\.[^.]+$/, ''), '내 컴퓨터에서 불러온 3D 모델이에요. 이 창에서만 보이고 어디로도 전송되지 않아요.');
  nextCtx = 'make';
  open({ id: 'custom', name: f.name.replace(/\.[^.]+$/, ''), glb: URL.createObjectURL(f), uploaded: true, minLoad: 1500 });
}
const s3Samples = document.getElementById('s3Samples');
if (s3Samples) for (const k in (window.VARCO_MODELS || {})) for (const m of window.VARCO_MODELS[k]) if (m.real) {
  const c = document.createElement('button'); c.type = 'button'; c.className = 's3-sample';
  const im = document.createElement('img'); im.src = m.img; im.alt = ''; const sp = document.createElement('span'); sp.textContent = m.name;
  c.append(im, sp);
  c.addEventListener('click', () => { studio.querySelectorAll('.sv').forEach(el => el.classList.toggle('on', el.dataset.for === m.id)); open(m); });
  s3Samples.appendChild(c);
}

// ---- viewer side panel: Tool (형태 수정) / View / Option ----
const stPanel = document.getElementById('stPanel');
const vtabBtns = [...studio.querySelectorAll('.st-vtabs button[data-p]')];
const layersBtn = document.getElementById('stLayers');
const needModel = () => { if (window.varcoToast) window.varcoToast('3D 모델을 열면 사용할 수 있어요.'); };
function closePanel() { stPanel.classList.remove('open'); studio.classList.remove('panel-open'); vtabBtns.forEach(b => b.classList.remove('on')); layersBtn.classList.remove('on'); }
function showPanel(p) {
  closePanel();
  const btn = p === 'layers' ? layersBtn : vtabBtns.find(b => b.dataset.p === p);
  if (btn) btn.classList.add('on');
  stPanel.classList.add('open'); studio.classList.add('panel-open');
  stPanel.querySelectorAll('.sp').forEach(s => { s.hidden = s.dataset.p !== p; });
}
function togglePanel(btn, p) {
  if (studio.dataset.mode !== '3d' || !v) { needModel(); return; }
  const was = btn.classList.contains('on'); closePanel(); if (was) { showPanel('tool'); return; }
  btn.classList.add('on'); stPanel.classList.add('open'); studio.classList.add('panel-open');
  stPanel.querySelectorAll('.sp').forEach(s => { s.hidden = s.dataset.p !== p; });
  if (p === 'layers') renderLayers();
}
vtabBtns.forEach(b => b.addEventListener('click', () => togglePanel(b, b.dataset.p)));
layersBtn.addEventListener('click', () => togglePanel(layersBtn, 'layers'));
function renderLayers() { const lm = document.getElementById('lyModel'); if (v && v.model) lm.checked = v.model.visible; }
['keydown', 'pointerdown', 'pointermove', 'wheel'].forEach(ev => stPanel.addEventListener(ev, e => e.stopPropagation()));
const shapeForm = document.getElementById('shapeForm'), shapeText = document.getElementById('shapeText'), shapeGo = shapeForm.querySelector('.sp-go');
shapeText.addEventListener('input', () => { shapeGo.disabled = !shapeText.value.trim(); });
shapeText.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) { e.preventDefault(); shapeForm.requestSubmit(); } });
shapeForm.addEventListener('submit', (e) => { e.preventDefault(); if (!shapeText.value.trim()) return;
  if (window.varcoToast) window.varcoToast('모델 수정 기능은 현재 준비 중입니다.'); });
stPanel.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => act('view', b.dataset.view)));
const spAuto = document.getElementById('spAuto'), spWire = document.getElementById('spWire'), spAxes = document.getElementById('spAxes');
spAuto.addEventListener('change', () => setAuto(spAuto.checked));
function setWire(on) { if (v && v.model) v.model.traverse(o => { if (o.isMesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach(mt => { if (mt) mt.wireframe = on; }); }); }
spWire.addEventListener('change', () => setWire(spWire.checked));
spAxes.addEventListener('change', () => { gizmo.style.visibility = spAxes.checked ? '' : 'hidden'; });
const lyModel = document.getElementById('lyModel'), lyInfo = document.getElementById('lyInfo');
lyModel.addEventListener('change', () => { if (v && v.model) v.model.visible = lyModel.checked; });
lyInfo.addEventListener('change', () => { studio.querySelector('.st-info').style.visibility = lyInfo.checked ? '' : 'hidden'; });
const BGS = { black: '', gray: '#5a5d63', white: '#f2f2f2' };
stPanel.querySelectorAll('[data-bg]').forEach(b => b.addEventListener('click', () => {
  stPanel.querySelectorAll('[data-bg]').forEach(x => x.classList.toggle('on', x === b));
  studio.querySelector('.st-main').style.background = BGS[b.dataset.bg];
  studio.classList.toggle('bg-light', b.dataset.bg === 'white');
}));
function resetPanel() {
  shapeText.value = ''; shapeGo.disabled = true; spWire.checked = false; spAxes.checked = true; gizmo.style.visibility = '';
  lyModel.checked = true; lyInfo.checked = true; studio.querySelector('.st-info').style.visibility = '';
  stPanel.querySelectorAll('[data-bg]').forEach(x => x.classList.toggle('on', x.dataset.bg === 'black'));
  studio.querySelector('.st-main').style.background = ''; studio.classList.remove('bg-light');
}
// 내보내기: download the open model's file
let currentName = '';
document.getElementById('stExport').addEventListener('click', () => {
  if (studio.dataset.mode !== '3d' || !currentGlb || currentGlb.startsWith('shape:')) { needModel(); return; }
  const a = document.createElement('a'); a.href = currentGlb; a.download = (currentName || 'model').replace(/[\\/:*?"<>|]/g, '') + '.glb';
  document.body.appendChild(a); a.click(); a.remove();
});

// viewer actions the chat can ask for
function act(kind, arg) {
  if (kind === 'auto') { setAuto(!!arg); return; }
  if (kind === 'view' && AXIS_VIEW[arg]) {
    const [rx, ry] = AXIS_VIEW[arg];
    setAuto(false);
    target.rotX = rx;
    target.rotY = view.rotY + wrapA((ry === null ? 0 : ry) - view.rotY);
  }
}
// the main page (MAJOR cards) opens a model to study it
window.VarcoViewer = { open: (m) => { nextCtx = 'study'; open(m); }, close, openEmpty, setMode, act,
  openView: (mode) => openStudioView(mode),
  reopen: (m, ctx) => { nextCtx = ctx || 'edit'; open(Object.assign({}, m, { quiet: true })); },
  current: () => ({ id: currentId, ctx: currentCtx }) };
window.varcoCloseLib = () => closeLib();
// lock the page behind the studio while it is open
let pageY = null;   // where the page was when the studio opened, so closing it (or Back) lands there again
new MutationObserver(() => {
  const on = studio.classList.contains('open');
  const was = document.documentElement.classList.contains('studio-lock');
  if (on && !was) pageY = window.scrollY;
  document.documentElement.classList.toggle('studio-lock', on);
  if (!on && was) window.varcoStudioClosedAt = Date.now();
  if (!on && was && pageY !== null) { const y = pageY; pageY = null; requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'instant' })); }
  if (on) { studio.scrollTop = 0; window.scrollTo(window.scrollX, window.scrollY); }
}).observe(studio, { attributes: true, attributeFilter: ['class'] });

// ?view=10 / ?view=11 open the studio directly
const viewParam = new URLSearchParams(location.search).get('view'), modelParam = new URLSearchParams(location.search).get('model');
if (viewParam === '10' || viewParam === '11' || modelParam) {
  const id = modelParam || 'flange-gear-coupling';
  studio.querySelectorAll('.sv').forEach(el => el.classList.toggle('on', el.dataset.for === id));
  for (const k in window.VARCO_MODELS) { const m = window.VARCO_MODELS[k].find(x => x.id === id); if (m) open(m); }
}
