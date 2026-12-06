# Overdue bills ask "Did you pay?" Paid before you last set your balance → recorded without moving money again.
import asyncio, datetime
from playwright.async_api import async_playwright
U = 'http://localhost:8099/'; H = {'X-PayDar': '1'}
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(); pg = await (await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2)).new_page()
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); w = lambda t=500: pg.wait_for_timeout(t)
    await pg.goto(U + 'login.html'); await pg.request.post(U + 'api/auth/setup', headers=H, data={'code': 'TEST', 'name': 'a', 'password': 'test-pass-1'})
    await pg.goto(U); await w(900)
    ago = lambda n: (datetime.date.today() - datetime.timedelta(days=n)).isoformat()
    for n, a, d in [('Rent', '900', ago(3)), ('Phone', '65', ago(1))]:
      await pg.click('nav [data-tab=home]'); await w(); await pg.click('#billsHd [data-sheet=bill]'); await w()
      await pg.fill('#bN', n); await pg.fill('#bA', a); await pg.fill('#bD', d); await pg.click('#bGo'); await w()
    await pg.click('nav [data-tab=home]'); await w()
    await pg.click('.chk'); await w(); await pg.fill('#fbA', '1500'); await pg.click('#fbGo'); await w(800)
    asks = await pg.eval_on_selector_all('#ask .ask', 'e=>e.map(x=>x.innerText.replace(/\\n/g," | "))'); print('asks:', asks)
    print('safe before:', await pg.inner_text('#safe'), '|', await pg.inner_text('#safeSub'))
    await pg.evaluate("document.getElementById('toast').hidden=true"); await pg.screenshot(path='/tmp/shots/ask.png')
    await pg.click('#ask .ask:has-text("Rent") [data-ask=resolve]'); await w(); await pg.click('#rsBefore'); await w(800)
    await pg.click('#ask .ask:has-text("Phone") [data-ask=resolve]'); await w(); await pg.click('#rsNot'); await w(800)
    st = await (await pg.request.get(U + 'api/state')).json()
    rent = next(x for x in st['bills'] if x['name'] == 'Rent')
    print('rent next', rent['next'], 'history', rent.get('history'), '| tx count', len(st['tx']), '| balance', await pg.inner_text('#bal'), '| asks left', await pg.locator('#ask .ask').count())
    print('safe after:', await pg.inner_text('#safe'))
    ok = rent['next'] > ago(0) and rent['history'][0].get('counted') and len(st['tx']) == 0 and await pg.inner_text('#bal') == '$1,500.00' and await pg.locator('#ask .ask').count() == 0
    print('ok' if ok and not errs else 'WRONG', '| errors', errs); await b.close()
asyncio.run(main())
