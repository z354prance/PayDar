# Screenshots at phone, tablet and desktop sizes with the made-up sample. Usage: python3 tests/layout_test.py /tmp
import asyncio, sys
from playwright.async_api import async_playwright
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp'
U = 'http://localhost:8099/'
SIZES = {'phone': (390, 844), 'tablet': (820, 1180), 'desktop': (1440, 900)}
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(); errs = []
    for i, (name, (wd, ht)) in enumerate(SIZES.items()):
      ctx = await b.new_context(viewport={'width': wd, 'height': ht}, device_scale_factor=1 if name == 'desktop' else 2)
      pg = await ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
      w = lambda t=500: pg.wait_for_timeout(t)
      await pg.goto(U + 'login.html'); await w(300)
      r = await pg.request.post(U + 'api/auth/setup', headers={'X-PayDar': '1'}, data={'code': 'TEST', 'name': 'tester', 'password': 'test-pass-1'})
      if not r.ok: await pg.request.post(U + 'api/auth/login', headers={'X-PayDar': '1'}, data={'name': 'tester', 'password': 'test-pass-1'})
      await pg.goto(U); await w(900)
      if i == 0:
        await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); await pg.click('[data-tool=import]'); await w()
        await pg.set_input_files('#iFile', 'tests/sample-neko.csv'); await w(800); await pg.fill('#ib0', '600'); await pg.fill('#ib1', '75'); await pg.click('#iGo'); await w(1200)
        await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('nav [data-tab=debt]:visible'); await w(); await pg.click('#v-debt [data-sheet=balances]'); await w()
        await pg.click('#sheetBody details summary'); await pg.fill('#bPaste', 'Sample Card, 1850, 29.99\nCouch Plan, 170, 0\nCar Loan, 8400, 11.5'); await pg.click('#bApply'); await pg.click('#bSave'); await w(1000)
        for n, a in [('Coffee Spot', '4.85'), ('Corner Grocery', '61.37')]:
          await pg.click('.fab'); await w(); await pg.fill('#aNote', n); await pg.fill('#aAmt', a); await pg.click('#aGo'); await w(500)
      hide = lambda: pg.evaluate("document.getElementById('toast').hidden=true")
      for tab in ['home', 'history', 'more', 'debt', 'settings']:
        await pg.click(f'nav [data-tab={tab}]:visible' if tab != 'settings' else '[data-tab=settings]:visible >> nth=0'); await w(600); await hide()
        await pg.screenshot(path=f'{OUT}/L-{name}-{tab}.png')
      await pg.click('nav [data-tab=home]:visible'); await w(); await pg.click('#calBtn'); await w(); await hide(); await pg.screenshot(path=f'{OUT}/L-{name}-cal.png'); await pg.click('#calBtn'); await w()
      await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('nav [data-tab=debt]:visible')
      await w(800); await hide(); await pg.screenshot(path=f'{OUT}/L-{name}-debt.png')
      await pg.click('.fab'); await w(500); await pg.screenshot(path=f'{OUT}/L-{name}-add.png')
      await ctx.close()
    print('errors', errs); await b.close()
asyncio.run(main())
