# Bank feed with a fake SimpleFIN server (tests/mock-simplefin.js on :8098) and made-up data.
# Run the app with BANK_ALLOW_HTTP=1 so the local fake (plain http) is accepted.
import asyncio, base64, datetime
from playwright.async_api import async_playwright
U = 'http://localhost:8099/'; H = {'X-PayDar': '1'}
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(); pg = await (await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2)).new_page()
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); w = lambda t=500: pg.wait_for_timeout(t)
    await pg.goto(U + 'login.html'); await pg.request.post(U + 'api/auth/setup', headers=H, data={'code': 'TEST', 'name': 'a', 'password': 'test-pass-1'})
    await pg.goto(U); await w(900)
    # a card account and a phone bill due today; one purchase typed in by hand
    await pg.click('nav [data-tab=more]'); await w(); await pg.click('[data-sheet=account]'); await w()
    await pg.fill('#aN', 'Sample Card'); await pg.click('[data-t=credit]'); await w(200); await pg.fill('#aB', '231.50'); await pg.click('#aGo'); await w()
    today = datetime.date.today().isoformat()
    await pg.click('nav [data-tab=bills]'); await w(); await pg.click('#v-bills .top [data-sheet=bill]'); await w()
    await pg.fill('#bN', 'Phone'); await pg.fill('#bA', '65'); await pg.fill('#bD', today); await pg.click('#bGo'); await w()
    await pg.click('.fab'); await w(); await pg.fill('#aAmt', '12.40'); await pg.fill('#aNote', 'Corner Grocery'); await pg.click('#aGo'); await w()
    # connect
    await pg.click('nav [data-tab=more]'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); await pg.click('[data-sheet=bank]'); await w(800)
    tok = base64.b64encode(b'http://localhost:8098/claim/demo').decode()
    await pg.fill('#bkT', tok); await pg.click('#bkGo'); await w(2000)
    sel = await pg.eval_on_selector_all('[data-bk]', 'e=>e.map(s=>s.dataset.bk+"="+s.options[s.selectedIndex].text)')
    print('mapping guesses:', sel)
    await pg.screenshot(path='/tmp/shots/bank-map.png')
    await pg.click('#bkSave'); await w(2000)
    rows = await pg.eval_on_selector_all('.bkrow', 'e=>e.map(r=>r.innerText.replace(/\\n/g," | "))')
    for r in rows: print('  review:', r)
    await pg.screenshot(path='/tmp/shots/bank-review.png')
    await pg.click('#bkAdd'); await w(1000)
    st = await (await pg.request.get(U + 'api/state')).json()
    bt = {x.get('bank'): (x['type'], x.get('note'), x['amt'], x.get('cat'), x.get('bill') is not None) for x in st['tx'] if x.get('bank')}
    for k, v in sorted(bt.items()): print('  saved', k, v)
    phone = next(x for x in st['bills'] if x['name'] == 'Phone')
    ok = (len(rows) == 5 and bt['t5'][3] == 'Gas' and bt['t4'][1] == 'Card payment' and bt.get('t1', (None,))[1] == 'Corner Grocery' and bt['t3'][4] and phone['next'] > today
          and bt['t4'][0] == 'xfer' and 'tp' not in bt and len([x for x in st['tx'] if x.get('note') == 'Corner Grocery']) == 1)
    # second check: nothing new
    await pg.click('nav [data-tab=more]'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); await pg.click('[data-sheet=bank]'); await w(1500)
    await pg.click('#bkSave'); await w(1500); msg = await pg.inner_text('#toastTxt')
    print('second check:', msg); ok = ok and msg == 'Nothing new from your bank'
    print('ok' if ok and not errs else 'WRONG', '| errors', errs); await b.close()
asyncio.run(main())
