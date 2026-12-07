# VARCO EDU 로컬 서버
#  - 캐시를 끄고 띄웁니다 (항상 최신 index.html / 영상이 나오도록)
#  - /api/chat : AI Chats 를 Gemini API 에 연결합니다 (API 키는 브라우저로 보내지 않고 여기서만 씀)
#
# 사용법
#   1) 이 폴더에 .gemini_key 파일을 만들고 API 키 한 줄만 넣기   (또는 환경변수 GEMINI_API_KEY)
#   2) 이 폴더에서  python3 serve.py   →  http://localhost:8000
#   모델을 바꾸려면: GEMINI_MODEL=gemini-3.8-flash python3 serve.py
import http.server, socketserver, sys, os, json, re, ssl, urllib.request, urllib.error

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
HERE = os.path.dirname(os.path.abspath(__file__))
MODEL = os.environ.get('GEMINI_MODEL', 'gemini-3.6-flash')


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
확인된 사실 (답할 때 이 내용과 다르게 말하지 마. 여기에 없는 구체적인 수치·위치·방향·부품은 지어내지 말고, 모르면 일반적인 원리로만 설명해):
{facts}
이 모델의 구조, 각 부분의 역할, 원리, 실제로 쓰이는 곳, 시험에 나올 만한 포인트를 설명해 줘. 건물 모델이면 부품 대신 공간 구성과 구조, 도면 읽는 법으로 설명해.
모델의 모양을 바꿔 달라는 요청에는, 화면 오른쪽 '형태 수정' 칸이나 3D 스튜디오에서 할 수 있다고 안내해.
PROMPT 줄은 쓰지 마.""",
}


def ask_gemini(body):
    key = api_key()
    if not key:
        return 503, {'error': 'no_key', 'text': 'Gemini API 키가 없어요. varco_edu 폴더에 .gemini_key 파일을 만들고 키를 넣은 뒤 serve.py를 다시 실행해 주세요.'}
    stage = body.get('stage') if body.get('stage') in STAGE else 'create'
    m = body.get('model') or {}
    sys_text = SYSTEM + '\n' + STAGE[stage].format(name=m.get('name') or '-', field=m.get('field') or '-',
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
    req = {'systemInstruction': {'parts': [{'text': sys_text}]}, 'contents': contents}
    url = 'https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent' % MODEL
    r = urllib.request.Request(url, data=json.dumps(req).encode('utf-8'), method='POST',
                               headers={'Content-Type': 'application/json', 'x-goog-api-key': key})
    data, last = None, None
    try:
        for ctx in ssl_contexts():
            try:
                with urllib.request.urlopen(r, timeout=90, context=ctx) as res:
                    data = json.loads(res.read().decode('utf-8'))
                break
            except urllib.error.HTTPError:
                raise
            except Exception as e:          # certificate problems: try the next bundle
                last = e
                if 'CERTIFICATE' not in str(e).upper() and 'SSL' not in str(e).upper():
                    break
        if data is None:
            raise last or RuntimeError('no response')
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'replace')[:400]
        print('[gemini] HTTP', e.code, detail)
        msg = 'API 키가 올바르지 않거나 권한이 없어요.' if e.code in (400, 401, 403) and 'key' in detail.lower() else \
              '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' if e.code == 429 else \
              'Gemini 응답에 문제가 생겼어요. (HTTP %d)' % e.code
        return 502, {'error': 'gemini_http', 'text': msg}
    except Exception as e:
        print('[gemini] error', repr(e))
        why = 'SSL 인증서 문제' if 'CERTIFICATE' in str(e).upper() else type(e).__name__
        return 502, {'error': 'gemini_conn', 'text': 'Gemini에 연결하지 못했어요. (' + why + ': ' + str(e)[:120] + ')'}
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
    if prompt and stage == 'create':
        out['prompt'] = prompt
    return 200, out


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
        print('AI Chats:', ('Gemini ' + MODEL + ' 연결됨') if api_key() else '키 없음 (.gemini_key 파일을 만들어 주세요)')
        httpd.serve_forever()
