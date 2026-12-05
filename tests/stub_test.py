# Pay stub attached to paychecks. Usage: python3 tests/stub_test.py /tmp
import asyncio, sys, json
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
    # 1) attach to the recorded 10/16 paycheck
    await pg.click('nav [data-tab=history]'); await w(); await pg.fill('#q','Paycheck'); await pg.dispatch_event('#q','input'); await w()
    rows = await pg.query_selector_all('#hist .row')
    for r in rows:
      if 'Oct 16' in await r.inner_text(): await r.click(); break
    await w(); await pg.set_input_files('#eStub', 'tests/sample-stub.pdf'); await pg.wait_for_selector('#stGo', timeout=20000); await w()
    await pg.screenshot(path=f'{OUT}/stub-tx.png')
    print('tx sheet:', (await pg.inner_text('#sheetBody')).split('\n')[:6])
    await pg.click('#stGo'); await w(1000)
    st=json.loads(await pg.evaluate("fetch('api/state').then(r=>r.text())"))
    t=[x for x in st['tx'] if x.get('stub')]; print('tx with stub:', [(x['date'],x['amt']) for x in t], 'paycheck amt:', [x['amt'] for x in st['bills'] if x['name']=='Paycheck'])
    # 2) mark the next paycheck received with a stub (dates won't match: warning, record off)
    await pg.click('nav [data-tab=bills]'); await w(); await pg.click('[data-bv=all]'); await w(); await pg.click('#bills .row:has-text("Paycheck")'); await w()
    await pg.set_input_files('#pStub', 'tests/sample-stub.pdf'); await pg.wait_for_selector('#stGo', timeout=20000); await w()
    await pg.screenshot(path=f'{OUT}/stub-bill.png')
    print('bill sheet:', (await pg.inner_text('#sheetBody')).split('\n')[:4], 'record on?', await pg.get_attribute('[data-so=record]','aria-checked'))
    print('errors', errs); await b.close()
asyncio.run(main())
