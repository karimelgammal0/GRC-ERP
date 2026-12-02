# اختبار دخان بالمتصفح (يدوي/قبل النشر): بيفتح كل صفحة في السايد بار ويفشل لو ظهر pageerror أو «not defined».
# التشغيل:  PORT=3911 DATABASE_URL= PGLITE_MEMORY=1 node server/index.js &   ثم   python3 tests/ui-smoke.py
import re, sys
from playwright.sync_api import sync_playwright
B = 'http://localhost:3911'
nav = open('public/js/app.js', encoding='utf-8').read()
pages = []
for g in re.finditer(r"\{ id: '([a-z-]+)', ico: [^,]+, title: '[^']+'(?:, direct: true)?, items: \[(.*?)\]\s*\},?\n", nav, re.S):
    pages += [f'{g.group(1)}/{p}' for p in re.findall(r"\['([a-z0-9-]+)', '[^']+'", g.group(2))]
bad = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    c = b.new_context(viewport={'width': 1280, 'height': 800})
    c.request.post(B + '/api/login', data={'username': 'admin', 'password': 'admin123'})
    c.request.post(B + '/api/change-password', data={'old_password': 'admin123', 'new_password': 'Admin#12345'})
    c.request.post(B + '/api/login', data={'username': 'admin', 'password': 'Admin#12345'})
    pg = c.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    for path in pages:
        errs.clear(); pg.goto(f'{B}/#/{path}'); pg.wait_for_timeout(1200)
        txt = pg.inner_text('body')
        if errs or 'not defined' in txt or 'is not a function' in txt: bad.append((path, errs[:1]))
    b.close()
print(f'{len(pages)} صفحة، المعطوب: {bad}')
sys.exit(1 if bad else 0)
