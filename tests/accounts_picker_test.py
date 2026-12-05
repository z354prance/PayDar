# The account choices when adding: spending (checking, cash, cards) vs money in (checking, savings, cash).
import asyncio
from playwright.async_api import async_playwright
U = 'http://localhost:8099/'; H = {'X-PayDar': '1'}
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(); pg = await b.new_page(viewport={'width': 390, 'height': 844})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    w = lambda t=500: pg.wait_for_timeout(t)
    await pg.goto(U + 'login.html'); await pg.request.post(U + 'api/auth/setup', headers=H, data={'code': 'TEST', 'name': 'a', 'password': 'test-pass-1'})
    await pg.goto(U); await w(900)
    await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); await pg.click('[data-tool=import]'); await w()
    await pg.set_input_files('#iFile', 'tests/sample-neko.csv'); await w(800); await pg.fill('#ib0', '600'); await pg.click('#iGo'); await w(1200)
    await pg.click('.fab'); await w()
    spent = await pg.eval_on_selector_all('#sheetBody [data-a]', 'e=>e.map(x=>x.textContent)')
    await pg.click('[data-m=inc]'); await w()
    into = await pg.eval_on_selector_all('#sheetBody [data-a]', 'e=>e.map(x=>x.textContent)')
    print('Spent, paid with:', spent, '| Got money, into:', into)
    ok = 'Sample Card' in spent and 'Sample Card' not in into and 'Savings' in into and 'Savings' not in spent and not any('Loan' in a or 'Plan' in a for a in spent + into)
    print('ok' if ok else 'WRONG', '| errors', errs); await b.close()
asyncio.run(main())
