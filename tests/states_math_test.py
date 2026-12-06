# State tax math against hand-worked figures for the made-up stub ($35,600 taxable wages, 2026).
import asyncio, sys
from playwright.async_api import async_playwright
U = 'http://localhost:8099/'
EXPECT = {  # state tax owed, worked by hand
  'GA': (35600 - 15000) * .0499,                                   # flat 4.99%, $15,000 deduction
  'CO': (35600 - 16100) * .044,                                    # federal standard deduction
  'UT': 35600 * .0445 - (966 - (35600 - 18626) * .013),            # credit that phases down
  'CT': 10000 * .02 + (35600 - (15000 - 5600) - 10000) * .045,      # exemption shrinks $1 per $1 over $30k
  'SC': 30000 * .0199 + (35600 - 15000 - 30000) * .0521 if 35600 - 15000 > 30000 else (35600 - 15000) * .0199,
  'CA': 11079 * .01 + (26264 - 11079) * .02 + (35600 - 5540 - 26264) * .04 - 153,
  'KS': 23000 * .052 + (35600 - 12765 - 23000) * .0558 if 35600 - 12765 > 23000 else (35600 - 12765) * .052,
  'TX': 0,
}
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch(); pg = await b.new_page(viewport={'width': 390, 'height': 844})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.goto(U + 'login.html'); await pg.request.post(U + 'api/auth/setup', headers={'X-PayDar': '1'}, data={'code': 'TEST', 'name': 't', 'password': 'test-pass-1'})
    await pg.goto(U); await pg.wait_for_timeout(900)
    await pg.click('nav [data-tab=more]'); await pg.wait_for_timeout(400); await pg.click('nav [data-tab=debt]:visible'); await pg.wait_for_timeout(400); await pg.click('#v-debt [data-tab=tax]'); await pg.wait_for_timeout(800)
    await pg.set_input_files('#stubFile', 'tests/sample-stub.pdf'); await pg.wait_for_selector('#stGo', timeout=20000); await pg.click('#stGo'); await pg.wait_for_timeout(900)
    bad = 0
    for code, want in EXPECT.items():
      await pg.click('[data-sheet=taxstate]'); await pg.wait_for_timeout(300); await pg.click(f'[data-st={code}]'); await pg.wait_for_timeout(700)
      # state tax = state withholding on the stub's projection ($1,750) minus the refund shown
      parts = (await pg.inner_text('#taxBody .proj')).split('\n')
      amt = parts[-1].strip()
      val = float(amt.split('$')[1].split(' ')[0].replace(',', '')) if '$' in amt else 0
      got = round((1750 - val if 'back' in amt else 1750 + val) * 100)
      ok = got is not None and abs(got / 100 - want) < 0.6
      bad += not ok
      print(f"{code}: app ${got/100:,.2f} vs hand ${want:,.2f} {'ok' if ok else 'MISMATCH'}")
    print('mismatches', bad, 'errors', errs); await b.close()
asyncio.run(main())
