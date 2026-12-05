# Adding a bill that pays off a loan or a pay-in-parts plan creates the loan with its end date.
# Plans (Klarna, Affirm...) have no APR. A loan that reaches $0 moves to Paid off.
import asyncio, json
from playwright.async_api import async_playwright
U = 'http://localhost:8099/'; H = {'X-PayDar': '1'}

async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(); pg = await b.new_page(viewport={'width': 390, 'height': 844})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    w = lambda t=500: pg.wait_for_timeout(t)
    await pg.goto(U + 'login.html'); await pg.request.post(U + 'api/auth/setup', headers=H, data={'code': 'TEST', 'name': 'a', 'password': 'test-pass-1'})
    await pg.goto(U); await w(900)

    async def add_bill(name, amt, due, pays, owed, apr=None, end=None):
      await pg.click('nav [data-tab=bills]:visible'); await w()
      await pg.click('#v-bills .top [data-sheet=bill]'); await w()
      await pg.fill('#bN', name); await pg.fill('#bA', amt); await pg.fill('#bD', due)
      await pg.click(f'[data-p={pays}]'); await w(200)
      has_apr = await pg.locator('#bR').count()
      await pg.fill('#bO', owed)
      if apr is not None and has_apr: await pg.fill('#bR', apr)
      if end: await pg.fill('#bE', end)
      await pg.click('#bGo'); await w(700)
      return has_apr

    plan_apr = await add_bill('Sample Klarna', '25', '2026-12-10', 'plan', '100')        # 4 payments, end worked out
    loan_apr = await add_bill('Sample Car Loan', '300', '2026-12-15', 'loan', '9000', '6.5', '2029-08-15')

    st = (await (await pg.request.get(U + 'api/state')).json())
    acc = {a['name']: a for a in st['accounts']}; bills = {x['name']: x for x in st['bills']}
    k, c = acc.get('Sample Klarna', {}), acc.get('Sample Car Loan', {})
    print('plan:', {x: k.get(x) for x in ('type', 'plan', 'apr', 'end', 'start', 'min')})
    print('loan:', {x: c.get(x) for x in ('type', 'plan', 'apr', 'end', 'start', 'min')})
    ok = (plan_apr == 0 and loan_apr == 1 and k.get('type') == 'loan' and k.get('plan') and k.get('apr') is None
          and k.get('end') == '2027-03-10' and k.get('start') == 10000
          and c.get('apr') == 6.5 and c.get('end') == '2029-08-15' and c.get('start') == 900000
          and bills['Sample Klarna'].get('debt') == k.get('id') and bills['Sample Klarna'].get('end') == '2027-03-10'
          and bills['Sample Car Loan'].get('debt') == c.get('id'))

    # Accounts list shows the end date and "Pay in parts"
    await pg.click('nav [data-tab=more]:visible'); await w()
    txt = await pg.inner_text('#accts'); print(' '.join(txt.split())[:300])
    ok = ok and 'Pay in parts' in txt and 'ends Mar 2027' in txt and 'ends Aug 2029' in txt

    # pay the plan four times: it moves to Paid off and the bill stops
    for _ in range(4):
      await pg.click('nav [data-tab=bills]:visible'); await w()
      if await pg.locator('[data-bv=all]').count(): await pg.click('[data-bv=all]'); await w(300)
      await pg.click('#bills [data-bill]:has-text("Sample Klarna")'); await w()
      await pg.click('#pGo'); await w(700)
    st = (await (await pg.request.get(U + 'api/state')).json())
    k = next(a for a in st['accounts'] if a['name'] == 'Sample Klarna'); kb = next(x for x in st['bills'] if x['name'] == 'Sample Klarna')
    print('after 4 payments:', k.get('archived'), k.get('paidOff'), 'bill done', kb.get('done'))
    await pg.click('nav [data-tab=more]:visible'); await w()
    po = await pg.inner_text('.paidoff summary')
    ok = ok and k.get('archived') and k.get('paidOff') and kb.get('done') and 'Paid off (1)' in po
    print('ok' if ok and not errs else 'WRONG', '| errors', errs); await b.close()
asyncio.run(main())
