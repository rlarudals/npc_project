# VARCO EDU 로컬 서버
#  - 캐시를 끄고 띄웁니다 (항상 최신 index.html / 영상이 나오도록)
#  - /api/chat : AI Chats 를 Gemini API 에 연결합니다 (API 키는 브라우저로 보내지 않고 여기서만 씀)
#
# 사용법
#   1) 이 폴더에 .gemini_key 파일을 만들고 API 키 한 줄만 넣기   (또는 환경변수 GEMINI_API_KEY)
#   2) 이 폴더에서  python3 serve.py   →  http://localhost:8000
#   모델을 바꾸려면: GEMINI_MODEL=gemini-3.6-flash python3 serve.py
import http.server, socketserver, sys, os, json, re, ssl, time, queue, threading, urllib.request, urllib.error

# port: command-line argument, else the PORT a hosting service gives (Render, Railway ...), else 8000
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else int(os.environ.get('PORT', '8000'))
HERE = os.path.dirname(os.path.abspath(__file__))
MODEL = os.environ.get('GEMINI_MODEL', 'gemini-flash-lite-latest')   # 가장 빨리 답한 모델
# 기본 모델이 붐비면(503 등) 차례로 시도할 예비 모델. 쉼표로 구분, 비우면 예비 없음
FALLBACK_MODELS = [m.strip() for m in os.environ.get('GEMINI_FALLBACK', 'gemini-3.6-flash,gemini-flash-latest').split(',') if m.strip()]
RETRY_WAITS = ()                 # 재시도 대신 다른 모델에 동시에 요청(아래 HEDGE_AFTER)
HEDGE_AFTER = float(os.environ.get('GEMINI_HEDGE', '2.5'))   # 첫 글자가 이 시간(초) 안에 안 오면 다음 모델에도 동시에 요청
BUSY_CODES = (429, 500, 502, 503, 504)
READ_TIMEOUT = float(os.environ.get('GEMINI_TIMEOUT', '12'))   # 이 시간 동안 아무 응답이 없으면 다음 모델로
COOLDOWN = 300                    # 붐비거나 응답 없던 모델은 5분 동안 뒤로 미룸
_busy_until = {}                  # model -> time it may be tried first again
_last_good = None                 # model that answered last time


def ssl_contexts():
    # python.org builds on macOS often ship without root certificates
    # (CERTIFICATE_VERIFY_FAILED). Try the default, then certifi, then the macOS system bundle.
    yield ssl.create_default_context()
    try:
        import certifi
        yield ssl.create_default_context(cafile=certifi.where())
    except Exception:
        pass
    for p in ('/etc/ssl/cert.pem', '/usr/local/etc/openssl/cert.pem', '/opt/homebrew/etc/openssl@3/cert.pem'):
        if os.path.exists(p):
            yield ssl.create_default_context(cafile=p)


def api_key():
    k = os.environ.get('GEMINI_API_KEY', '').strip()
    if k:
        return k
    p = os.path.join(HERE, '.gemini_key')
    if os.path.exists(p):
        with open(p, encoding='utf-8') as f:
            return f.read().strip()
    return ''


SYSTEM = """너는 VARCO EDU의 AI 학습 도우미야. VARCO EDU는 대학생이 전공 개념을 3D 모델로 만들고 보면서 공부하는 플랫폼이야.
항상 한국어로, 친절하고 쉽게 답해. 3D나 CAD에 익숙하지 않은 대학생이 읽는다고 생각해.
마크다운 기호(**, #, 표)는 쓰지 말고 평범한 문장과 '1. 2. 3.' 정도의 번호만 써.
특별히 길게 설명해 달라는 말이 없으면 4~6문장 안으로 짧게 답해.
"""

STAGE = {
    'create': """지금 사용자는 '이미지 스튜디오'에서 무엇을 3D로 만들지 고민하고 있어.
전공과 배우는 내용을 듣고, 3D로 보면 이해가 쉬워지는 대상을 추천해 줘.
추천할 대상이 정해지면 답의 맨 마지막 줄에 3D 생성 입력창에 바로 넣을 설명을 아래 형식으로 딱 한 줄 적어.
PROMPT: <대상 이름>: <꼭 보여야 할 부품과 구조, 단면이나 분해가 필요하면 그 내용>
추천할 대상이 아직 없으면 PROMPT 줄은 쓰지 마.""",
    'model': """지금 사용자는 3D 모델을 보면서 공부하고 있어. 모델 정보:
이름: {name}
분야: {field}
과목: {sub}
설명: {desc}
이 모델의 구조, 각 부품의 역할, 작동 원리, 실제로 쓰이는 곳, 시험에 나올 만한 포인트를 설명해 줘.
모델의 모양을 바꿔 달라는 요청에는, 화면 오른쪽 '형태 수정' 칸이나 3D 스튜디오에서 할 수 있다고 안내해.
PROMPT 줄은 쓰지 마.""",
}


THINKING = os.environ.get('GEMINI_THINKING', 'low')   # low = 빠른 답 (minimal / low / medium / high)
NO_KEY = 'Gemini API 키가 없어요. 서버 환경변수 GEMINI_API_KEY를 설정하거나, varco_edu 폴더에 .gemini_key 파일을 만들고 키를 넣은 뒤 serve.py를 다시 실행해 주세요.'


def build_request(body):
    stage = body.get('stage') if body.get('stage') in STAGE else 'create'
    m = body.get('model') or {}
    sys_text = SYSTEM + '\n' + STAGE[stage].format(name=m.get('name') or '-', field=m.get('field') or '-',
                                                  sub=m.get('sub') or '-', desc=m.get('desc') or '-')
    # history -> alternating user / model turns, starting with the user
    contents = []
    for h in body.get('history') or []:
        role = 'user' if h.get('who') == 'me' else 'model'
        t = (h.get('text') or '').strip()
        if not t or (not contents and role == 'model'):
            continue
        if contents and contents[-1]['role'] == role:
            contents[-1]['parts'][0]['text'] += '\n' + t
        else:
            contents.append({'role': role, 'parts': [{'text': t}]})
    parts = [{'text': (body.get('message') or '').strip() or '이 이미지를 봐 줘.'}]
    img = body.get('image')
    if img and img.get('data') and str(img.get('mime', '')).startswith('image/'):
        parts.append({'inlineData': {'mimeType': img['mime'], 'data': img['data']}})
    if contents and contents[-1]['role'] == 'user':
        contents[-1]['parts'].extend(parts)
    else:
        contents.append({'role': 'user', 'parts': parts})
    req = {'systemInstruction': {'parts': [{'text': sys_text}]}, 'contents': contents}
    if THINKING:
        req['generationConfig'] = {'thinkingConfig': {'thinkingLevel': THINKING}}
    return stage, req


def model_order():
    """Last model that answered goes first; models that were busy recently go last."""
    base = [MODEL] + [m for m in FALLBACK_MODELS if m != MODEL]
    if _last_good in base:
        base.remove(_last_good); base.insert(0, _last_good)
    now = time.time()
    return [m for m in base if _busy_until.get(m, 0) <= now] + [m for m in base if _busy_until.get(m, 0) > now]


def mark(model, ok):
    global _last_good
    if ok:
        _last_good = model; _busy_until.pop(model, None)
    else:
        _busy_until[model] = time.time() + COOLDOWN
        if _last_good == model: _last_good = None


def open_gemini(req, stream, models=None):
    """Busy model (503 etc.): wait and retry, then move on to the fallback models in turn."""
    models = models or model_order()
    last = None
    for mi, model in enumerate(models):
        for attempt in range(len(RETRY_WAITS) + 1):
            try:
                return open_gemini_model(model, req, stream)
            except urllib.error.HTTPError as e:
                if e.code in BUSY_CODES or last is None:
                    last = e         # 예비 모델의 404 대신 '붐빔' 오류를 끝까지 보고
                if e.code in BUSY_CODES and attempt < len(RETRY_WAITS):
                    print('[gemini] %s HTTP %d, %.1f초 후 다시 시도' % (model, e.code, RETRY_WAITS[attempt]))
                    time.sleep(RETRY_WAITS[attempt]); continue
                if e.code in BUSY_CODES or (mi and e.code in (400, 404)):
                    break            # 이 모델은 포기하고 다음 예비 모델로
                raise
    raise last


def open_gemini_model(model, req, stream):
    """POST to Gemini, trying the certificate bundles in turn. Retries once without the thinking
    setting if the model refuses it. Returns an open response."""
    key = api_key()
    url = 'https://generativelanguage.googleapis.com/v1beta/models/%s:%s' % (
        model, 'streamGenerateContent?alt=sse' if stream else 'generateContent')
    for attempt in (0, 1):
        r = urllib.request.Request(url, data=json.dumps(req).encode('utf-8'), method='POST',
                                   headers={'Content-Type': 'application/json', 'x-goog-api-key': key})
        last = None
        for ctx in ssl_contexts():
            try:
                return urllib.request.urlopen(r, timeout=READ_TIMEOUT, context=ctx)
            except urllib.error.HTTPError as e:
                if e.code == 400 and attempt == 0 and 'generationConfig' in req:
                    detail = e.read().decode('utf-8', 'replace')
                    if 'think' in detail.lower():
                        print('[gemini] thinking level not accepted, retrying without it')
                        req = dict(req); req.pop('generationConfig', None)
                        break
                    raise urllib.error.HTTPError(e.url, e.code, detail, e.headers, None)
                raise
            except Exception as e:
                last = e
                if 'CERTIFICATE' not in str(e).upper() and 'SSL' not in str(e).upper():
                    raise
        else:
            raise last or RuntimeError('no response')
    raise RuntimeError('no response')


def explain_error(e):
    if isinstance(e, urllib.error.HTTPError):
        try:
            detail = e.read().decode('utf-8', 'replace')[:400]
        except Exception:
            detail = str(e.msg)
        print('[gemini] HTTP', e.code, detail)
        if e.code in (400, 401, 403) and 'key' in detail.lower():
            return 'API 키가 올바르지 않거나 권한이 없어요.'
        if e.code == 429:
            return '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.'
        if e.code in (500, 502, 503, 504):
            return '지금 Gemini 서버가 붐벼서 답을 받지 못했어요. 잠시 후 다시 물어봐 주세요.'
        return 'Gemini 응답에 문제가 생겼어요. (HTTP %d)' % e.code
    print('[gemini] error', repr(e))
    if isinstance(e, TimeoutError) or 'timed out' in str(e):
        return '지금 Gemini 응답이 너무 늦어요. 잠시 후 다시 물어봐 주세요.'
    why = 'SSL 인증서 문제' if 'CERTIFICATE' in str(e).upper() else type(e).__name__
    return 'Gemini에 연결하지 못했어요. (' + why + ': ' + str(e)[:120] + ')'


def clean(text):
    text = re.sub(r'\*\*(.+?)\*\*', r'\1', text)
    return re.sub(r'^#+\s*', '', text, flags=re.M)


def ask_gemini(body):
    if not api_key():
        return 503, {'error': 'no_key', 'text': NO_KEY}
    stage, req = build_request(body)
    try:
        with open_gemini(req, False) as res:
            data = json.loads(res.read().decode('utf-8'))
    except Exception as e:
        return 502, {'error': 'gemini', 'text': explain_error(e)}
    cands = data.get('candidates') or []
    text = ''.join(p.get('text', '') for c in cands[:1] for p in (c.get('content') or {}).get('parts') or [] if not p.get('thought'))
    text = text.strip() or '답변을 만들지 못했어요. 다시 물어봐 주세요.'
    prompt = None
    mm = re.search(r'^\s*PROMPT\s*[:：]\s*(.+)\s*$', text, re.M)
    if mm:
        prompt = mm.group(1).strip()
        text = (text[:mm.start()] + text[mm.end():]).strip()
    out = {'text': clean(text)}
    if prompt and stage == 'create':
        out['prompt'] = prompt
    return 200, out


def stream_gemini(body, send):
    """Streams the answer as server-sent events: {"d": text} pieces, then {"done": true, "prompt": ...}.
    The PROMPT: line (create stage) is held back from the text and sent once at the end."""
    if not api_key():
        send({'error': NO_KEY}); return
    stage, req = build_request(body)
    models = model_order()
    q = queue.Queue()
    stops = {}                         # model -> Event: set once another model won

    def run(model):
        stop = threading.Event(); stops[model] = stop
        try:
            res = open_gemini(req, True, [model])
            prompt = read_stream(res, stage, lambda o: stop.is_set() or q.put((model, 'd', o)), stop)
            q.put((model, 'done', prompt))
        except Exception as e:
            q.put((model, 'err', e))

    launched, failed, winner, last_err = 0, 0, None, None

    def launch():
        nonlocal launched
        m = models[launched]; launched += 1
        print('[gemini] 모델 %s 요청' % m)
        threading.Thread(target=run, args=(m,), daemon=True).start()

    launch()
    next_at = time.time() + HEDGE_AFTER
    while True:
        can_hedge = winner is None and launched < len(models)
        try:
            model, kind, val = q.get(timeout=max(0.05, next_at - time.time()) if can_hedge else READ_TIMEOUT * 2)
        except queue.Empty:
            if can_hedge:              # first words are late: ask the next model too, keep the first one running
                print('[gemini] 첫 응답이 늦어 %s 에도 동시에 요청' % models[launched])
                launch(); next_at = time.time() + HEDGE_AFTER
                continue
            for e in stops.values(): e.set()
            send({'error': '지금 Gemini 응답이 너무 늦어요. 잠시 후 다시 물어봐 주세요.'}); return
        if winner and model != winner:
            continue                   # a slower model: ignore it
        if kind == 'd':
            if winner is None:         # first model to write wins; the others stop reading
                winner = model
                for m, e in stops.items():
                    if m != model: e.set()
                if model != MODEL: print('[gemini] %s 가 먼저 답함' % model)
            send(val)
        elif kind == 'done':
            mark(model, True)
            send({'done': True, 'prompt': val}); return
        else:
            mark(model, False); failed += 1; last_err = val
            print('[gemini] %s 실패 (%s), 5분간 뒤로 미룸' % (model, type(val).__name__))
            if winner == model:
                send({'error': explain_error(val)}); return
            if failed >= len(models):
                send({'error': explain_error(last_err)}); return
            if failed >= launched and launched < len(models):
                launch(); next_at = time.time() + HEDGE_AFTER


def read_stream(res, stage, send, stop=None):
    """Reads Gemini's SSE stream, sends {"d": text} pieces, returns the PROMPT: line (or None)."""
    line = ''          # text of the line being written, not yet sent
    prompt = None

    def held(l):       # might this line still turn out to be "PROMPT: ..."?
        t = l.lstrip().upper()
        return t and ('PROMPT'.startswith(t) or t.startswith('PROMPT'))

    def feed(piece):
        nonlocal line, prompt
        out = ''
        for ch in piece:
            line += ch
            if ch == '\n':
                m = re.match(r'^\s*PROMPT\s*[:：]\s*(.+?)\s*$', line, re.I)
                if m and stage == 'create':
                    prompt = m.group(1)
                elif m:
                    pass
                else:
                    out += line
                line = ''
        if line and not held(line):
            out += line; line = ''
        return out
    with res:
        for raw in res:
            if stop is not None and stop.is_set():
                return None            # another model answered first
            raw = raw.decode('utf-8', 'replace').strip()
            if not raw.startswith('data:'):
                continue
            try:
                ev = json.loads(raw[5:].strip())
            except Exception:
                continue
            for c in (ev.get('candidates') or [])[:1]:
                for p in (c.get('content') or {}).get('parts') or []:
                    if p.get('thought') or not p.get('text'):
                        continue
                    out = feed(p['text'])
                    if out:
                        send({'d': out})
    if line:
        m = re.match(r'^\s*PROMPT\s*[:：]\s*(.+?)\s*$', line, re.I)
        if m:
            if stage == 'create':
                prompt = m.group(1)
        else:
            send({'d': line})
    return prompt


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=HERE, **kw)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, must-revalidate')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

    def do_GET(self):
        # never hand out hidden files (.gemini_key, .git ...)
        if any(seg.startswith('.') for seg in self.path.split('?')[0].split('/') if seg):
            self.send_error(404)
            return
        super().do_GET()

    def do_POST(self):
        if self.path.split('?')[0] != '/api/chat':
            self.send_error(404)
            return
        try:
            n = int(self.headers.get('Content-Length') or 0)
            body = json.loads(self.rfile.read(n).decode('utf-8') or '{}') if n < 15_000_000 else {}
        except Exception:
            body = {}
        if body.get('stream'):
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
            self.send_header('X-Accel-Buffering', 'no')
            self.end_headers()

            def send(obj):
                try:
                    self.wfile.write(('data: ' + json.dumps(obj, ensure_ascii=False) + '\n\n').encode('utf-8'))
                    self.wfile.flush()
                except Exception:
                    pass
            stream_gemini(body, send)
            self.close_connection = True
            return
        code, out = ask_gemini(body)
        raw = json.dumps(out, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == '__main__':
    with Server(('', PORT), Handler) as httpd:
        print(f'Serving on http://localhost:{PORT}  (cache off)')
        print('AI Chats:', ('Gemini ' + MODEL + ' (thinking ' + (THINKING or 'default') + ') 연결됨') if api_key() else '키 없음 (.gemini_key 파일을 만들어 주세요)')
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print('\n서버를 종료했어요.')
