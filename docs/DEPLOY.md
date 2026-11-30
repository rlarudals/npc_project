# VARCO EDU 상시 배포 (Render)

사이트 파일과 AI 챗 서버(`serve.py`)를 한 서비스로 올립니다. 외부 패키지는 없습니다(파이썬 표준 라이브러리만 사용).

## 1. GitHub에 올리기
```bash
cd ~/Documents/varco_edu
git add serve.py render.yaml requirements.txt docs/DEPLOY.md
git commit -m "Render 배포 설정"
git push
```
- `.gemini_key`와 백업 파일(`*_pre_*`)은 `.gitignore`에 있어 올라가지 않습니다.

## 2. Render에서 서비스 만들기
1. https://render.com 에 GitHub 계정으로 가입
2. Dashboard → **New → Blueprint** → `rlarudals/npc_project` 저장소 선택
3. `render.yaml`을 읽어 `varco-edu` 웹 서비스가 잡힘
4. `GEMINI_API_KEY` 값을 묻는 칸에 Gemini API 키 입력 → **Apply**
5. 배포가 끝나면 `https://varco-edu-xxxx.onrender.com` 주소가 생김

## 3. 요금제
- `render.yaml`은 `plan: starter`(유료, 잠들지 않음)로 되어 있습니다.
- 무료로 먼저 시험하려면 `plan: free`로 바꾸세요. 무료 서비스는 15분 동안 접속이 없으면 잠들고, 다음 접속 때 깨어나는 데 수십 초가 걸립니다.

## 4. 수정 후 다시 배포
`git push` 하면 Render가 자동으로 다시 배포합니다.

## 5. 확인할 것
- 웹캠 제스처: Render 주소는 HTTPS라 카메라 권한이 동작합니다.
- 홀로그램: 같은 브라우저에서 `https://…onrender.com/hologram.html`을 열어야 사이트와 연결됩니다.
- AI 챗: Gemini 무료 한도·속도 제한은 Google AI Studio에서 확인하세요.
