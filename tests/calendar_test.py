# Calendar and reports test with the made-up sample export. Usage: python3 tests/calendar_test.py /tmp
import asyncio, sys, datetime
from playwright.async_api import async_playwright
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp'
async def main():
  async with async_playwright() as p:
    b=await p.chromium.launch(); pg=await b.new_page(viewport={'width':390,'height':844},device_scale_factor=2)
    errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    await pg.goto('http://localhost:8099/login.html'); await pg.wait_for_timeout(300)
    # sign in: the test server runs with SETUP_CODE=TEST
    r = await pg.request.post('http://localhost:8099/api/auth/setup', headers={'X-PayDar': '1'}, data={'code': 'TEST', 'name': 'tester', 'password': 'test-pass-1'})
    if not r.ok: await pg.request.post('http://localhost:8099/api/auth/login', headers={'X-PayDar': '1'}, data={'name': 'tester', 'password': 'test-pass-1'})
    await pg.goto('http://localhost:8099/'); await pg.wait_for_timeout(700)
    w=lambda t=400: pg.wait_for_timeout(t)
    await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); await pg.click('[data-tool=import]'); await w()
    await pg.set_input_files('#iFile', 'tests/sample-neko.csv'); await w(800); await pg.fill('#ib0','600'); await pg.click('#iGo'); await w(1200)
    await pg.click('nav [data-tab=bills]'); await w(); await pg.click('#calBtn'); await w()
    pay = await pg.evaluate("S => 0", None)
    days = await pg.eval_on_selector_all('.cd', 'e=>e.filter(x=>x.querySelector(".p")).map(x=>x.dataset.cd)')
    print('paydays shown:', days)
    if days: await pg.click(f'[data-cd="{days[0]}"]'); await w()
    print('selected:', (await pg.inner_text('#bills')).split('\n')[-6:])
    await pg.screenshot(path=f'{OUT}/cal.png')
    await pg.click('nav [data-tab=history]'); await w(); await pg.click('[data-hv=rep]'); await w(); await pg.click('[data-rm="-1"]'); await w()
    print('report:', (await pg.inner_text('#hist')).replace('\n',' | ')[:300])
    await pg.screenshot(path=f'{OUT}/rep.png')
    print('errors', errs); await b.close()
asyncio.run(main())
