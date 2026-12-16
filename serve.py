# VARCO EDU 로컬 서버
#  - 캐시를 끄고 띄웁니다 (항상 최신 index.html / 영상이 나오도록)
#  - /api/chat : AI Chats 를 Gemini API 에 연결합니다 (API 키는 브라우저로 보내지 않고 여기서만 씀)
#
# 사용법
#   1) 이 폴더에 .gemini_key 파일을 만들고 API 키 한 줄만 넣기   (또는 환경변수 GEMINI_API_KEY)
#   2) 이 폴더에서  python3 serve.py   →  http://localhost:8000
#   모델을 바꾸려면: GEMINI_MODEL=gemini-3.8-flash python3 serve.py
#   답변 속도: 기본은 '생각'을 최소로(minimal) 해서 빠르게 답합니다. 더 깊게: GEMINI_THINKING=low (또는 medium)
import http.server, socketserver, sys, os, json, re, ssl, socket, time, urllib.request, urllib.error
import mimetypes
# old Pythons / macOS do not know these types; the browser refuses scripts sent as octet-stream
for _ext, _type in (('.js', 'text/javascript'), ('.mjs', 'text/javascript'), ('.cjs', 'text/javascript'),
                    ('.wasm', 'application/wasm'), ('.glb', 'model/gltf-binary'), ('.task', 'application/octet-stream')):
    mimetypes.add_type(_type, _ext)

# Connect over IPv4 first. On networks where IPv6 is listed but does not actually work, Python waits out the
# whole timeout on the IPv6 address before trying IPv4 - that alone made every answer take minutes.
_getaddrinfo = socket.getaddrinfo
def _getaddrinfo_v4_first(*a, **kw):
    return sorted(_getaddrinfo(*a, **kw), key=lambda r: r[0] != socket.AF_INET)
socket.getaddrinfo = _getaddrinfo_v4_first

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else int(os.environ.get('PORT', '8000'))   # Render sets PORT
HERE = os.path.dirname(os.path.abspath(__file__))
# fastest free-tier model by default; set GEMINI_MODEL to use another one
MODEL = os.environ.get('GEMINI_MODEL', 'gemini-flash-lite-latest')
FALLBACK = 'gemini-flash-latest'      # tried once if the first model times out or is busy
# Gemini 3 Flash models think before answering (default 'medium'), which made answers slow.
# 'minimal' skips most of it; a model that does not accept 'minimal' is retried with 'low'.
THINKING = os.environ.get('GEMINI_THINKING', 'minimal').strip().lower()
_thinking_ok = {}   # model -> thinking level that worked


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
추천은 반드시 아래 'VARCO EDU에 준비된 모델' 목록 안에서만 골라. 목록에 없는 대상(예: 내연기관, 엔진, 터빈, 교량 등)은 절대 추천하지 마.
사용자가 목록에 없는 것을 원하면, 지금은 준비된 모델이 아니라고 짧게 말하고 목록 중 가장 가까운 것을 대신 추천해.
전공이 목록에 없는 분야면, 지금은 기계·건축 모델만 준비돼 있다고 안내해.
VARCO EDU에 준비된 모델:
{catalog}
추천할 모델이 정해지면 답의 맨 마지막 줄에 아래 형식으로 딱 한 줄 적어. 설명은 목록의 문장을 그대로 복사해.
PROMPT: <목록에 있는 문장 그대로>
추천할 모델이 아직 없으면 PROMPT 줄은 쓰지 마.""",
    'model': """지금 사용자는 3D 모델을 보면서 공부하고 있어. 모델 정보:
이름: {name}
분야: {field}
과목: {sub}
설명: {desc}
확인된 사실 (답할 때 이 내용과 다르게 말하지 마. 여기에 없는 구체적인 수치·위치·방향·부품은 지어내지 말고, 모르면 일반적인 원리로만 설명해):
{facts}
이 모델의 구조, 각 부분의 역할, 원리, 실제로 쓰이는 곳, 시험에 나올 만한 포인트를 설명해 줘. 건물 모델이면 부품 대신 공간 구성과 구조, 도면 읽는 법으로 설명해.
모델의 모양을 바꿔 달라는 요청에는, 화면 오른쪽 '형태 수정' 칸이나 3D 스튜디오에서 할 수 있다고 안내해.
PROMPT 줄은 쓰지 마.""",
}



# the prepared models (same as MAJOR_IDEAS in the site). The chat may only recommend these.
CATALOG = [
    ('기계', '플랜지 커플링', '플랜지 커플링: 두 축의 플랜지를 맞대고 볼트로 조여 회전을 전달하는 축이음',
     ['플랜지커플링', '플렌지커플링', '플랜지', '플렌지', 'flange']),
    ('기계', '벤투리 관', '벤투리 관: 목에서 좁아졌다 다시 넓어지며 두 압력 탭의 차압으로 유량을 재는 관',
     ['벤투리관', '벤추리관', '벤츄리관', '벤투리', '벤추리', '벤츄리', 'venturi']),
    ('기계', '웜 기어 감속기', '웜 기어 감속기: 웜이 한 바퀴 돌 때 웜 휠이 한 이씩 돌아가는 직각 감속 구조',
     ['웜기어감속기', '웜기어', '웜감속기', 'worm']),
    ('기계', '유성 기어 감속기', '유성 기어 감속기: 태양 기어 둘레를 유성 기어가 돌며 링 기어 안에서 감속하는 구조',
     ['유성기어감속기', '유성기어', '유성감속기', '유성치차', 'planetary']),
    ('기계', '응력 분포', '응력 분포: 가운데 구멍 주변에 응력이 몰리는 평판, 힘의 크기에 따라 색으로 확인',
     ['응력분포', '응력집중', 'stress']),
    ('건축', '단독주택 1층 평면', '단독주택 1층 평면: 평면도 한 장을 3D로 세워 방 구성과 동선을 보는 모델',
     ['단독주택', '주택1층', '1층평면']),
    ('건축', '공원 건물', '공원 건물: 정원을 낀 단층 요양시설(추정)의 배치와 생활실·공용 동선을 보는 모델',
     ['공원건물', '공원']),
    ('건축', '중정형 단지', '중정형 단지: 기존 건물을 증축한 학교 캠퍼스(추정)의 교실 동과 중정을 보는 모델',
     ['중정형단지', '중정', '단지', '캠퍼스']),
]
CATALOG_TEXT = '\n'.join('- [%s] %s' % (f, t) for f, _, t, _ in CATALOG)


def catalog_prompt(p):
    """Map the model's PROMPT line to a prepared model's exact text; None if it isn't one of ours."""
    if not p:
        return None
    q = re.sub(r'[\s\-_·.,:]', '', p.lower())
    best, n = None, 0
    for _, _, text, words in CATALOG:
        for w in words:
            if len(w) > n and w in q:
                best, n = text, len(w)
    return best


NO_KEY = 'Gemini API 키가 없어요. varco_edu 폴더에 .gemini_key 파일을 만들고 키를 넣은 뒤 serve.py를 다시 실행해 주세요.'


def build_request(body):
    stage = body.get('stage') if body.get('stage') in STAGE else 'create'
    m = body.get('model') or {}
    sys_text = SYSTEM + '\n' + STAGE[stage].format(catalog=CATALOG_TEXT, name=m.get('name') or '-', field=m.get('field') or '-',
                                                  sub=m.get('sub') or '-', desc=m.get('desc') or '-',
                                                  facts='\n'.join('- ' + str(f) for f in (m.get('facts') or [])[:40]) or '- (없음)')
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
    return stage, {'systemInstruction': {'parts': [{'text': sys_text}]}, 'contents': contents}


def open_gemini(req, stream):
    """Main model, then the fallback; if Google says both are busy (429/500/503/504, usually a short
    overload on Google's side), wait a moment and go round again. Up to 3 rounds (~6 s of waiting)."""
    models = [MODEL] if FALLBACK == MODEL else [MODEL, FALLBACK]
    last = None
    for rnd, wait in enumerate((0, 1.5, 4)):
        if wait:
            print('[gemini] busy, retrying in', wait, 's', flush=True)
            time.sleep(wait)
        for m in models:
            try:
                return open_model(m, req, stream)
            except urllib.error.HTTPError as e:
                if e.code not in (429, 500, 503, 504):
                    raise
                print('[gemini]', m, 'HTTP', e.code, flush=True)
                last = e
            except Exception as e:
                print('[gemini]', m, repr(e)[:80], flush=True)
                last = e
    raise last


def open_model(model, req, stream):
    """POST to Gemini (streaming SSE or one JSON answer). Returns the open response.
    Tries thinking 'minimal' first; if the model refuses that level, retries with 'low', then without."""
    key = api_key()
    method = 'streamGenerateContent?alt=sse' if stream else 'generateContent'
    url = 'https://generativelanguage.googleapis.com/v1beta/models/%s:%s' % (model, method)
    levels = [_thinking_ok[model]] if model in _thinking_ok else [THINKING, 'low', None]
    last = None
    for level in dict.fromkeys(levels):
        q = dict(req)
        if level:
            q['generationConfig'] = {'thinkingConfig': {'thinkingLevel': level}}
        r = urllib.request.Request(url, data=json.dumps(q).encode('utf-8'), method='POST',
                                   headers={'Content-Type': 'application/json', 'x-goog-api-key': key})
        try:
            res = urlopen_any(r)
            _thinking_ok[model] = level
            return res
        except urllib.error.HTTPError as e:
            detail = e.read().decode('utf-8', 'replace')[:400]
            if e.code == 400 and 'think' in detail.lower():     # this model does not take that level
                print('[gemini] thinking level', level, 'refused, trying the next one')
                last = e
                continue
            e.detail = detail
            raise
    raise last


def urlopen_any(r):
    last = None
    for ctx in ssl_contexts():
        try:
            return urllib.request.urlopen(r, timeout=45, context=ctx)
        except urllib.error.HTTPError:
            raise
        except Exception as e:          # certificate problems: try the next bundle
            last = e
            if 'CERTIFICATE' not in str(e).upper() and 'SSL' not in str(e).upper():
                break
    raise last or RuntimeError('no response')


def error_text(e):
    if isinstance(e, urllib.error.HTTPError):
        detail = getattr(e, 'detail', '') or ''
        print('[gemini] HTTP', e.code, detail, flush=True)
        return 'API 키가 올바르지 않거나 권한이 없어요.' if e.code in (400, 401, 403) and 'key' in detail.lower() else \
               '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' if e.code == 429 else \
               'Gemini 응답에 문제가 생겼어요. (HTTP %d)' % e.code
    print('[gemini] error', repr(e), flush=True)
    why = 'SSL 인증서 문제' if 'CERTIFICATE' in str(e).upper() else type(e).__name__
    return 'Gemini에 연결하지 못했어요. (' + why + ': ' + str(e)[:120] + ')'


def ask_gemini(body):
    if not api_key():
        return 503, {'error': 'no_key', 'text': NO_KEY}
    stage, req = build_request(body)
    try:
        with open_gemini(req, False) as res:
            data = json.loads(res.read().decode('utf-8'))
    except Exception as e:
        return 502, {'error': 'gemini', 'text': error_text(e)}
    cands = data.get('candidates') or []
    text = ''.join(p.get('text', '') for c in cands[:1] for p in (c.get('content') or {}).get('parts') or [] if not p.get('thought'))
    text = text.strip() or '답변을 만들지 못했어요. 다시 물어봐 주세요.'
    prompt = None
    mm = re.search(r'^\s*PROMPT\s*[:：]\s*(.+)\s*$', text, re.M)
    if mm:
        prompt = mm.group(1).strip()
        text = (text[:mm.start()] + text[mm.end():]).strip()
    text = re.sub(r'\*\*(.+?)\*\*', r'\1', text)
    text = re.sub(r'^#+\s*', '', text, flags=re.M)
    out = {'text': text}
    prompt = catalog_prompt(prompt) if stage == 'create' else None
    if prompt:
        out['prompt'] = prompt
    return 200, out


def looks_cut(text):
    """True when an answer stops mid-sentence (no closing punctuation or Korean sentence ending)."""
    body = re.sub(r'^\s*PROMPT\s*[:：].*$', '', text, flags=re.M).rstrip()
    if not body:
        return False
    return not re.search(r'[.!?。…~)\]"\'”’」』:]$|[요다죠까네음함군요]$', body)


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = dict(http.server.SimpleHTTPRequestHandler.extensions_map,
                          **{'.js': 'text/javascript', '.mjs': 'text/javascript', '.cjs': 'text/javascript',
                             '.wasm': 'application/wasm', '.glb': 'model/gltf-binary'})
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
            self.stream_chat(body)
            return
        code, out = ask_gemini(body)
        raw = json.dumps(out, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


    # answer as Gemini writes it (Server-Sent Events): {"d": piece} ... {"done": true, "prompt": ...}
    def stream_chat(self, body):
        def send(o):
            self.wfile.write(('data: ' + json.dumps(o, ensure_ascii=False) + '\n\n').encode('utf-8'))
            self.wfile.flush()
        if not api_key():
            send_err = {'error': NO_KEY}
            self.send_response(200); self.send_header('Content-Type', 'text/event-stream; charset=utf-8'); self.end_headers()
            send(send_err); send({'done': True}); return
        stage, req = build_request(body)
        t0 = time.time()
        try:
            res = open_gemini(req, True)
            print('[gemini] 연결 %.1f초' % (time.time() - t0), flush=True)
        except Exception as e:
            self.send_response(200); self.send_header('Content-Type', 'text/event-stream; charset=utf-8'); self.end_headers()
            send({'error': error_text(e)}); send({'done': True}); return
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.send_header('X-Accel-Buffering', 'no')
        self.end_headers()
        full, line, held = '', '', False   # the PROMPT: line (create stage) is kept out of the visible text
        def feed(piece):
            nonlocal line
            out = ''
            for ch in piece:
                line += ch
                if ch == '\n':
                    if not re.match(r'^\s*PROMPT\s*[:：]', line):
                        out += line
                    line = ''
            # the unfinished line is shown unless it could still turn into "PROMPT:"
            head = line.lstrip()
            maybe = (len(head) < 7 and 'PROMPT:'.startswith(head.upper())) or re.match(r'^PROMPT\s*[:：]?', head, re.I)
            if head and not maybe:
                out += line; line = ''
            return out
        finish = ['']
        def pump(r):
            nonlocal full
            with r:
                for raw in r:
                    s = raw.decode('utf-8', 'replace').strip()
                    if not s.startswith('data:'):
                        continue
                    try:
                        d = json.loads(s[5:])
                    except Exception:
                        continue
                    for c in (d.get('candidates') or [])[:1]:
                        if c.get('finishReason'):
                            finish[0] = c['finishReason']
                        for p in (c.get('content') or {}).get('parts') or []:
                            if p.get('thought') or not p.get('text'):
                                continue
                            full += p['text']
                            vis = feed(p['text'])
                            if vis:
                                send({'d': vis})
        try:
            pump(res)
            # the light model sometimes stops mid-sentence: ask it once to carry on from where it stopped
            if looks_cut(full):
                print('[gemini] 답이 끊겨서 이어 쓰기 (finishReason=%s, %d자)' % (finish[0] or '-', len(full)), flush=True)
                more = dict(req)
                more['contents'] = req['contents'] + [
                    {'role': 'model', 'parts': [{'text': full}]},
                    {'role': 'user', 'parts': [{'text': '방금 답이 중간에 끊겼어. 끊긴 바로 다음 글자부터 이어서 끝까지 써 줘. 앞에 쓴 내용은 반복하지 말고, 인사나 사과 없이 바로 이어 써.'}]}]
                try:
                    pump(open_gemini(more, True))
                except Exception as e:
                    print('[gemini] 이어 쓰기 실패', repr(e)[:100], flush=True)
            if line and not re.match(r'^\s*PROMPT\s*[:：]', line):
                send({'d': line})
            print('[gemini] 답변 끝 %.1f초 (%d자, finishReason=%s)' % (time.time() - t0, len(full), finish[0] or '-'), flush=True)
            mm = re.search(r'^\s*PROMPT\s*[:：]\s*(.+)\s*$', full, re.M)
            send({'done': True, 'prompt': catalog_prompt(mm.group(1).strip()) if (mm and stage == 'create') else None})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            try:
                send({'error': error_text(e)}); send({'done': True})
            except Exception:
                pass


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        # The browser closed the connection while a file / answer was still being sent
        # (page refreshed, tab closed, model switched mid-download). Harmless: no traceback.
        err = sys.exc_info()[1]
        if isinstance(err, (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)):
            return
        super().handle_error(request, client_address)


if __name__ == '__main__':
    with Server(('', PORT), Handler) as httpd:
        print(f'Serving on http://localhost:{PORT}  (cache off)')
        print('AI Chats:', ('Gemini ' + MODEL + ' 연결됨 · 생각 ' + THINKING + ' · 스트리밍') if api_key() else '키 없음 (.gemini_key 파일을 만들어 주세요)', flush=True)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print('\n서버를 껐어요.')
