# Backup and restore into another account, with the made-up sample. Usage: python3 tests/restore_test.py /tmp
import asyncio, json, sys
from playwright.async_api import async_playwright
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp'
U = 'http://localhost:8099/'; H = {'X-PayDar': '1'}
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(); pg = await b.new_page(viewport={'width': 390, 'height': 844})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    w = lambda t=600: pg.wait_for_timeout(t)
    await pg.goto(U + 'login.html'); await pg.request.post(U + 'api/auth/setup', headers=H, data={'code': 'TEST', 'name': 'a', 'password': 'test-pass-1'})
    await pg.goto(U); await w(900)
    await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); await pg.click('[data-tool=import]'); await w()
    await pg.set_input_files('#iFile', 'tests/sample-neko.csv'); await w(800); await pg.fill('#ib0', '600'); await pg.click('#iGo'); await w(1200)
    backup = await (await pg.request.get(U + 'api/export')).text(); open(f'{OUT}/backup.json', 'w').write(backup)
    want = json.loads(backup)
    await pg.request.post(U + 'api/users', headers=H, data={'name': 'b', 'password': 'test-pass-2'})
    await pg.request.post(U + 'api/auth/logout', headers=H); await pg.request.post(U + 'api/auth/login', headers=H, data={'name': 'b', 'password': 'test-pass-2'})
    await pg.goto(U); await w(900)
    await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); await pg.click('[data-tool=restore]'); await w()
    await pg.set_input_files('#rsFile', f'{OUT}/backup.json'); await w(); await pg.click('#rsGo'); await w(1200)
    got = json.loads(await pg.evaluate("fetch('api/state').then(r=>r.text())"))
    same = all(len(got[k]) == len(want[k]) for k in ('tx', 'bills', 'accounts'))
    print('restored', {k: len(got[k]) for k in ('tx', 'bills', 'accounts')}, 'matches backup:', same, '| balance', await pg.evaluate("document.getElementById('bal').textContent"))
    print('errors', errs); await b.close()
asyncio.run(main())
