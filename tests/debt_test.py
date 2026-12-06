# Debt planner test with the made-up sample export.
import asyncio, json, sys
from playwright.async_api import async_playwright
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp'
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
    await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); await pg.click('[data-tool=import]'); await w()
    await pg.set_input_files('#iFile', 'tests/sample-neko.csv'); await w(800); await pg.fill('#ib0','600'); await pg.fill('#ib1','75'); await pg.click('#iGo'); await w(1200)
    await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('nav [data-tab=debt]:visible'); await w()
    await pg.click('#v-debt [data-sheet=balances]'); await w()
    await pg.click('#sheetBody details summary'); await pg.fill('#bPaste', 'Sample Card, 1850, 29.99\nCouch Plan, 170, 0\nCar Loan, 8400, 11.5\nNope, 1, 1'); await pg.click('#bApply'); await w()
    print('paste:', await pg.inner_text('#bMsg'))
    await pg.click('#bSave'); await w(1000)
    await pg.click('#v-debt [data-sheet=cushion]'); await w(); await pg.fill('#cuA','300'); await pg.click('#cuGo'); await w(1000)
    await pg.evaluate("document.getElementById('toast').hidden=true")
    await pg.screenshot(path=f'{OUT}/debt1.png'); await pg.screenshot(path=f'{OUT}/debt1full.png', full_page=True)
    print((await pg.inner_text('#debtBody')).replace('\n',' | ')[:900])
    for k in ['apr','small','free']:
      await pg.click(f'[data-strat={k}]'); await w(800)
      print(k, '->', ' / '.join((await pg.inner_text('#debtBody .proj')).split('\n')[:2]), '| order:', [t.split('\n')[1] for t in await pg.eval_on_selector_all('#debtBody .list .row','e=>e.map(x=>x.innerText)')])
    print('errors',errs); await b.close()
asyncio.run(main())
