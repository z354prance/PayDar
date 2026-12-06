# Tax estimator test: made-up stub, no Neko import. Usage: python3 tests/tax_test.py - tests/sample-stub.pdf /tmp
import asyncio, sys
from playwright.async_api import async_playwright
CSV, PDF, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
async def main():
  async with async_playwright() as p:
    b=await p.chromium.launch(); pg=await b.new_page(viewport={'width':390,'height':844},device_scale_factor=2)
    errs=[]; pg.on('pageerror',lambda e:errs.append(str(e))); pg.on('console',lambda m: m.type=='error' and errs.append(m.text))
    await pg.goto('http://localhost:8099/login.html'); await pg.wait_for_timeout(300)
    # sign in: the test server runs with SETUP_CODE=TEST
    r = await pg.request.post('http://localhost:8099/api/auth/setup', headers={'X-PayDar': '1'}, data={'code': 'TEST', 'name': 'tester', 'password': 'test-pass-1'})
    if not r.ok: await pg.request.post('http://localhost:8099/api/auth/login', headers={'X-PayDar': '1'}, data={'name': 'tester', 'password': 'test-pass-1'})
    await pg.goto('http://localhost:8099/'); await pg.wait_for_timeout(700)
    w=lambda t=400: pg.wait_for_timeout(t)
    if CSV != '-':
      await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); await pg.click('[data-tool=import]'); await w()
      await pg.set_input_files('#iFile', CSV); await w(800); await pg.fill('#ib0','317.12'); await pg.click('#iGo'); await w(1200)
    await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('nav [data-tab=debt]:visible'); await pg.wait_for_timeout(400); await pg.click('#v-debt [data-tab=tax]'); await w(800)
    await pg.screenshot(path=f'{OUT}/t0.png')
    await pg.set_input_files('#stubFile', PDF); await pg.wait_for_selector('#stGo', timeout=20000); await w()
    await pg.screenshot(path=f'{OUT}/t1.png')
    await pg.click('#stGo'); await w(1000); await pg.evaluate("document.getElementById('toast').hidden=true")
    await pg.screenshot(path=f'{OUT}/t2.png'); await pg.screenshot(path=f'{OUT}/t2full.png', full_page=True)
    print((await pg.inner_text('#taxBody')).replace('\n',' | ')[:1200])
    await pg.click('#rulesBtn'); await w(4000); print('rules:', await pg.inner_text('#rulesMsg'))
    print('errors',errs); await b.close()
asyncio.run(main())
