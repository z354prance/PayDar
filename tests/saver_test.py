# Saver's Credit (2026) and Saver's Match (2027) from 401(k) contributions on made-up stubs.
import asyncio, sys
from playwright.async_api import async_playwright
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp'
U = 'http://localhost:8099/'
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(); pg = await b.new_page(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    w = lambda t=600: pg.wait_for_timeout(t)
    await pg.goto(U + 'login.html'); await pg.request.post(U + 'api/auth/setup', headers={'X-PayDar': '1'}, data={'code': 'TEST', 'name': 't', 'password': 'test-pass-1'})
    await pg.goto(U); await w(900)
    await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('[data-tool=tax]'); await w(800)
    for f in ['tests/sample-stub.pdf', 'tests/sample-stub-2027.pdf']:
      await pg.set_input_files('#stubFile', f); await pg.wait_for_selector('#stGo', timeout=20000); await pg.click('#stGo'); await w(1000)
    await pg.evaluate("document.getElementById('toast').hidden=true")
    body = await pg.inner_text('#taxBody'); print('2027 inputs:', [l for l in body.split('\n') if 'checks' in l or 'so far' in l or 'Projected' in l]); print('2027:', [l for l in body.split('\n') if 'Saver' in l or 'back' in l or 'owed' in l][:5])
    await pg.screenshot(path=f'{OUT}/saver-2027.png', full_page=True)
    await pg.click('[data-ty="2026"]'); await w(800)
    body = await pg.inner_text('#taxBody'); print('2026:', [l for l in body.split('\n') if 'Saver' in l or 'back' in l or 'owed' in l][:5])
    await pg.screenshot(path=f'{OUT}/saver-2026.png', full_page=True)
    # turn it off (e.g. full-time student)
    await pg.click('[data-sheet=taxadj]'); await w(); await pg.click('#txS'); await pg.click('#txGo'); await w(900)
    print('off:', (await pg.inner_text('#taxBody .proj')).replace('\n', ' | '))
    print('errors', errs); await b.close()
asyncio.run(main())
