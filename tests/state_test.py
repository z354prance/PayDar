# Choosing the state for the tax estimate. Usage: python3 tests/state_test.py /tmp
import asyncio, sys
from playwright.async_api import async_playwright
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp'
U = 'http://localhost:8099/'
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(); pg = await b.new_page(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    w = lambda t=500: pg.wait_for_timeout(t)
    await pg.goto(U + 'login.html'); await pg.request.post(U + 'api/auth/setup', headers={'X-PayDar': '1'}, data={'code': 'TEST', 'name': 't', 'password': 'test-pass-1'})
    await pg.goto(U); await w(900)
    await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('nav [data-tab=debt]:visible'); await pg.wait_for_timeout(400); await pg.click('#v-debt [data-tab=tax]'); await w(800)
    await pg.set_input_files('#stubFile', 'tests/sample-stub.pdf'); await pg.wait_for_selector('#stGo', timeout=20000); await pg.click('#stGo'); await w(1000)
    head = lambda: pg.inner_text('#taxBody .proj')
    print('from stub:', (await head()).replace('\n', ' | '))
    for q, code in [('tex', 'TX'), ('miss', 'MO'), (None, 'auto')]:
      await pg.click('[data-sheet=taxstate]'); await w()
      if q: await pg.fill('#stQ', q); await pg.dispatch_event('#stQ', 'input'); await w(200)
      if q == 'tex': await pg.screenshot(path=f'{OUT}/state-pick.png')
      await pg.click(f'[data-st={code}]'); await w(900); await pg.evaluate("document.getElementById('toast').hidden=true")
      print(code, '->', (await head()).replace('\n', ' | '))
      if code == 'TX': await pg.screenshot(path=f'{OUT}/state-tx.png')
      if code == 'MO': print('   note:', (await pg.inner_text('#taxBody')).split('Change')[1].split('\n')[1][:110])
    print('errors', errs); await b.close()
asyncio.run(main())
