# Start over clears one budget and leaves others alone. Usage: python3 tests/startover_test.py
import asyncio, json
from playwright.async_api import async_playwright
U = 'http://localhost:8099/'; H = {'X-PayDar': '1'}
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(); pg = await b.new_page(viewport={'width': 390, 'height': 844})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    w = lambda t=600: pg.wait_for_timeout(t)
    await pg.goto(U + 'login.html'); await pg.request.post(U + 'api/auth/setup', headers=H, data={'code': 'TEST', 'name': 'a', 'password': 'test-pass-1'})
    await pg.request.post(U + 'api/users', headers=H, data={'name': 'b', 'password': 'test-pass-2'})
    # give both accounts data
    for who, pw in [('b', 'test-pass-2'), ('a', 'test-pass-1')]:
      await pg.request.post(U + 'api/auth/logout', headers=H); await pg.request.post(U + 'api/auth/login', headers=H, data={'name': who, 'password': pw})
      await pg.goto(U); await w(900)
      await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); await pg.click('[data-tool=import]'); await w()
      await pg.set_input_files('#iFile', 'tests/sample-neko.csv'); await w(800); await pg.fill('#ib0', '600'); await pg.click('#iGo'); await w(1200)
    await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); await pg.click('[data-tool=startover]'); await w()
    print('button disabled before typing:', await pg.is_disabled('#soGo'))
    await pg.fill('#soC', 'delete'); await pg.dispatch_event('#soC', 'input'); await pg.click('#soGo'); await w(1200)
    a = json.loads(await pg.evaluate("fetch('api/state').then(r=>r.text())"))
    print('a after:', {k: len(a[k]) for k in ('tx', 'bills', 'bucket')}, [x['name'] for x in a['accounts']], '| home balance', await pg.evaluate("document.getElementById('bal').textContent"))
    await pg.request.post(U + 'api/auth/logout', headers=H); await pg.request.post(U + 'api/auth/login', headers=H, data={'name': 'b', 'password': 'test-pass-2'})
    bst = json.loads(await (await pg.request.get(U + 'api/state')).text())
    print('b untouched:', len(bst['tx']) > 0)
    print('errors', errs); await b.close()
asyncio.run(main())
