# 구현 — 핵심 기능과 코드

VARCO EDU는 정적 웹 페이지(`index.html`, Three.js)와 Python 로컬 서버(`serve.py`)로 구성됩니다. 이 장에서는 플랫폼의 핵심 기능 다섯 가지를 지탱하는 코드만 골라 설명합니다. 이 장은 갈라쇼 시점의 구현을 다룹니다. VARCO 3D와 VARCO LLM API는 이번 프로젝트 기간에 제공받지 못했습니다. 3D 모델은 VARCO 3D로 생성한 GLB를 사전에 확보해 불러오고, 대화 기능은 Gemini로 구현했습니다. 뷰어와 전환 흐름, 데이터 구조는 API 연동 여부와 무관하게 동작하며, 연동 시 모델을 받아 오는 경로만 바뀝니다.

## 1. 2D 자료에서 3D 모델로 넘어가는 전환 흐름

도면 카드를 누르면 변환 로딩 화면을 거쳐 3D 뷰어가 열립니다. 로딩은 최소 7초를 보여주되 실제 GLB 로드가 끝나기 전에는 96%에서 멈추게 했습니다. 시간만 따르면 파일이 늦게 올 때 100% 뒤에 빈 화면이 나오고, 로드만 따르면 로컬에서는 변환 과정이 한순간에 지나가기 때문입니다.

```js
const my = ++token;                     // 로딩 중 다른 모델을 누르면 이전 로드 결과를 버림
new GLTFLoader().load(m.glb, (gltf) => {
  if (my !== token) return;
  fixBlankMaterials(gltf.scene, metalEnv); placeModel(gltf.scene);   // 2절 참고
  finishLoading(() => loading.classList.remove('show'));
});
// 로딩 진행률: 시간에 따라 96%까지, 로드 완료와 최소 시간을 모두 채워야 100%
let p = Math.min(.96, 1 - Math.pow(1 - Math.min(1, t), 2.2)) * 100;
if (lReady && t >= 1) p = 100;
```

`token`은 모델을 열 때마다 1씩 늘어나며, 로드 완료 시점의 값이 다르면 더 늦게 누른 모델이 있다는 뜻이므로 그 결과를 버립니다. 로딩 화면에는 모델 이름, 단계 문구(분석 → 추출 → 메시 → 질감 → 완성), 회전하는 점 구름을 표시합니다.

## 2. Three.js 3D 뷰어와 카메라 자동 맞춤

GLB는 Three.js의 `GLTFLoader`로 불러옵니다. 회전·확대는 OrbitControls 대신 모델을 감싼 그룹(`pivot`)을 직접 돌리는 방식으로 구현했습니다. 같은 회전 값을 마우스, 손 제스처, 홀로그램 화면 동기화가 함께 쓰기 때문입니다.

가장 시간이 많이 든 문제는 모델마다 크기가 제각각이라는 점이었습니다. 플랜지 커플링은 최대 길이가 0.64, 철근 콘크리트 보는 1.0으로 차이가 납니다. 카메라 거리를 고정하면 어떤 모델은 화면을 벗어나고 어떤 모델은 점처럼 작아졌습니다. 또 VARCO에서 내보낸 플랜지 커플링 GLB에는 부품보다 열 배 가까이 큰 두께 0의 배경 평면(`Plane001`, 4.52 × 6.20 × 0)이 함께 들어 있어 바운딩 박스를 오염시켰고, 텍스처 없는 `fallback Material` 때문에 모델이 거의 검게 보였습니다.

```js
function fixBlankMaterials(root, metalEnv) {
  root.updateMatrixWorld(true);
  const meshes = [], drop = [];
  root.traverse((o) => { if (o.isMesh) meshes.push(o); });
  for (const o of meshes) {                      // 두께가 0인 메시 = 배경 평면
    const s = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
    if (s.x < 1e-4 || s.y < 1e-4 || s.z < 1e-4) drop.push(o); }
  if (drop.length < meshes.length) drop.forEach((o) => o.parent.remove(o)); // 전부 평면이면 지우지 않음
  // 텍스처 없는 fallback 재질만 금속 재질로 교체 (텍스처가 있는 보 모델은 그대로)
}
const placeModel = (model) => {                  // 반드시 평면 제거 '후'에 측정
  const box = new THREE.Box3().setFromObject(model);
  model.position.sub(box.getCenter(new THREE.Vector3()));   // 원점 중심으로 이동
  const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z);
  baseDist = (maxDim / 2) / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * 1.6;
  camera.near = baseDist / 100; camera.far = baseDist * 100;  // 클리핑 범위도 크기에 비례
  camera.updateProjectionMatrix();
};
```

`fixBlankMaterials`는 각 메시의 크기를 재서 한 축이라도 0에 가까운 메시를 장면에서 뺍니다. 순서가 중요해서, 평면을 지운 다음에 `placeModel`이 바운딩 박스를 잽니다. `placeModel`은 모델을 원점으로 옮기고, 가장 긴 변이 시야각 안에 여유 있게 들어오도록 카메라 거리를 계산하며, `near`와 `far`도 같은 거리에서 비율로 정해 작은 모델과 큰 모델 모두 잘리지 않게 합니다. 이후 추가된 건축 GLB 4개도 같은 재질 문제를 갖고 있었지만, 이 처리가 그대로 적용되어 정상 크기와 재질로 표시되었습니다.

## 3. 제스처 조작과 화면 동기화

뷰어는 마우스 외에 웹캠 손 제스처로도 조작할 수 있고, 별도 창의 홀로그램 화면(`hologram.html`)이 같은 모델을 같은 각도로 보여줍니다. 손 인식은 MediaPipe Hand Landmarker가 Web Worker 안에서 수행해 3D 렌더링을 막지 않게 했습니다.

이 절의 핵심은 세 입력이 하나의 회전 상태를 공유한다는 점입니다. 뷰어에는 목표값 `target`과 현재값 `view`(각각 rotX·rotY·zoom) 한 쌍만 있습니다. 마우스 드래그와 손 제스처는 모두 `target`에 값을 쓰고(손 제스처의 좌우 회전 속도만은 렌더 루프에서 `target`과 `view`에 함께 더해집니다), 렌더 루프가 `view`를 `target` 쪽으로 이징한 뒤 `pivot`에 적용하며, 그 `view`를 그대로 홀로그램에 보냅니다. 입력마다 상태를 따로 두면 입력을 바꾸는 순간 모델이 다른 각도로 튀고, 홀로그램에 어느 상태를 보낼지 정하는 조정 코드가 필요해집니다. 한 상태만 두면 부드럽게 만드는 처리는 한 곳에서만 일어나고, 홀로그램은 화면에 보이는 결과값만 받으면 됩니다. 두 입력이 동시에 쓰지 않도록, 제스처를 켜면 마우스 드래그와 휠은 무시합니다.

```js
// hand-gesture.js — 손 모양: 손목(0)~손끝 거리 ÷ 손바닥 길이(0→9) > 1.45 면 '편 손가락'
const palm = Math.hypot(lm[9].x - lm[0].x, lm[9].y - lm[0].y);
straight[name] = Math.hypot(lm[i].x - lm[0].x, lm[i].y - lm[0].y) / palm > FINGER_STRAIGHT;
if (raw !== pose && now - poseSince >= POSE_STABLE_MS) pose = raw;  // 150ms 유지돼야 반영
if (pose === 'point') {                         // 검지만 폄: 회전
  spinRate = (offsetX - Math.sign(offsetX) * SPIN_DEAD_ZONE) * SPIN_GAIN;  // 검지 끝(8) 좌우 → 회전 속도
  const smoothY = yHistory.reduce((s, v) => s + v, 0) / yHistory.length; // 손바닥 중심(9) 높이, 5프레임 평균
  target.rotX = clampRotX(tiltOffset * ROT_X_RANGE);                     // 높이 → 기울기
}
zooming = pose === 'open' ? 1 : pose === 'fist' ? -1 : 0;   // 편 손: 확대, 주먹: 축소
// index.html — 마우스도 같은 target 에 쓰고, 렌더 루프가 하나의 view 로 합친다
target.rotY += (e.clientX - drag.x) * DRAG_SPEED;
view.rotY += (target.rotY - view.rotY) * k;  pivot.rotation.set(view.rotX, view.rotY, 0);
holo.sendTransform(view.rotX, view.rotY, view.zoom);   // BroadcastChannel, 최대 30fps
```

손 모양은 손목(0번)에서 각 손끝까지의 거리를 손바닥 길이로 나눠 판정하므로 카메라와의 거리와 무관합니다. 검지만 펴면 회전, 손을 다 펴면 확대, 주먹을 쥐면 축소이며, 새 모양이 150ms 이상 유지될 때만 바뀌어 동작이 깜빡이지 않습니다. 회전은 검지 끝의 좌우 위치를 조이스틱처럼 회전 속도로 쓰고(가운데 근처는 정지), 기울기는 손바닥 중심 높이를 최근 5프레임 평균한 값으로 정한 뒤 렌더 루프에서 한 번 더 이징해 떨림을 줄입니다. 홀로그램 동기화는 메인 화면이 기준입니다. 메인은 `BroadcastChannel`로 열린 모델의 식별자와 회전·확대 값을 보내고, 홀로그램은 받은 값을 따라가며 1.5초간 신호가 없으면 스스로 천천히 회전합니다. 홀로그램 창이 나중에 열리면 `request`를 보내 현재 모델을 다시 받습니다.

## 4. AI 학습 대화 기능

AI Chats에서 브라우저는 자체 서버의 `/api/chat`만 호출하고, 서버가 LLM을 호출합니다. API 키를 브라우저에 두면 페이지 소스만 열어도 노출되므로, 키는 서버만 읽는 `.gemini_key` 파일에 두고 서버는 점(.)으로 시작하는 파일 요청을 막습니다. 같은 질문이라도 보고 있는 모델에 따라 답이 달라야 하므로, 프런트엔드가 현재 모델의 이름·분야·과목·설명을 요청에 실어 보내고 서버가 이를 시스템 프롬프트에 넣습니다.

```js
const body = { stage: ctx.stage, message: text, history: ctx.history.slice(-12), stream: true };
if (ctx.stage === 'model') body.model = modelInfo(ctx.modelId, ctx.modelName); // 이름·분야·과목·설명
const hit = modelQA()?.find(x => x[0] === q);   // 추천 질문은 서버 없이 미리 작성한 답으로
if (hit) { await typeOut(addMsg('ai', ''), hit[1]); return; }
```
```python
sys_text = SYSTEM + STAGE[stage].format(name=m.get('name'), field=m.get('field'),
                                        sub=m.get('sub'), desc=m.get('desc'))   # serve.py
```

추천 질문 두 개는 모델마다 미리 작성한 답을 갖고 있어, 네트워크와 무관하게 즉시 같은 답이 나옵니다. 시연에서 가장 많이 누를 질문이 네트워크 상태에 따라 비거나 늦지 않게 하려는 선택입니다. 그 밖의 자유 질문은 서버를 거쳐 Gemini로 가고, 답은 스트리밍으로 받아 글자가 쓰이듯 표시합니다. 자유 질문이 실패하면 오류 안내 문구를 표시합니다. 또 프런트엔드는 `/api/chat`의 입출력 형식만 알고 제공자를 모르지만, 서버 안의 요청 생성·호출·응답 해석 코드는 Gemini 형식에 맞춰 작성되어 있어 제공자를 바꾸려면 이 세 부분을 함께 고쳐야 합니다.

## 5. 모델 데이터 구조

```js
window.VARCO_MODELS = {
  arch: [{                                   // 분야 = 묶음 키 (mech / arch)
    id: 'hp-shell', name: 'HP 쉘', en: 'HP Shell', sub: '쉘 구조',
    real: true,                              // false면 '준비 중' (GLB 없음)
    glb:  'models/arch-hp-shell.glb',
    plan: 'images/arch-hp-shell-plan.png',   // 변환 전: 메인 카드
    img:  'images/arch-hp-shell-render.png', // 변환 후: 3D 스튜디오 선반 썸네일
    qa: [['어떤 구조물이고 어디에 쓰이는지 알려줘', '…'], ['시험에 나오는 포인트를 알려줘', '…']]
  }, /* … */ ]
};
```

모델 하나는 이 객체 하나로 기술되고, 카드·로딩·뷰어·선반·채팅이 모두 이 데이터를 읽습니다. 메인 카드는 변환 전 자료인 도면(`plan`)을, 3D 스튜디오 선반은 변환 후 모습인 렌더(`img`)를 써서 화면 위치가 변환 전후를 나타냅니다. GLB가 없는 모델은 `real: false`로 두어 도면 카드는 그대로 보여주고 진입만 막으며, 건축 모델 4개는 GLB를 받은 뒤 `real`과 `glb` 두 값만 바꿔 바로 동작했습니다.
