# Sign-in, people, separate budgets, balance correction. Server: SETUP_CODE=TEST, empty DATA_DIR.
import asyncio, sys
from playwright.async_api import async_playwright
OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp'
U = 'http://localhost:8099/'
async def main():
  async with async_playwright() as p:
    b = await p.chromium.launch()
    ctx = await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2); pg = await ctx.new_page()
    errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    w=lambda t=500: pg.wait_for_timeout(t)
    await pg.goto(U); await w(1200); print('no session ->', pg.url.split('/')[-1])
    await pg.screenshot(path=f'{OUT}/a-setup.png')
    await pg.fill('#sCode','wrong'); await pg.fill('#sName','Jerry'); await pg.fill('#sPass','hunter222'); await pg.click('#sGo'); await w()
    print('bad code:', await pg.inner_text('#sErr'))
    await pg.fill('#sCode','test'); await pg.click('#sGo'); await w(1500); print('after setup ->', pg.url.split('/')[-1] or 'app')
    # balance correction from Home
    await pg.click('.duo [data-sheet=fixbal]'); await w(); await pg.fill('#fbA','1234.56'); await pg.click('#fbGo'); await w(900)
    print('balance now:', await pg.inner_text('#bal'))
    # add a person
    await pg.click('nav [data-tab=more]'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); await pg.screenshot(path=f'{OUT}/a-settings.png', full_page=True)
    await pg.click('[data-sheet=people]'); await w(800); await pg.fill('#nuN','Sam'); await pg.fill('#nuP','sampass12'); await pg.click('#nuGo'); await w(800)
    print('people:', (await pg.inner_text('#sheetBody')).split('\n')[2:8])
    await pg.screenshot(path=f'{OUT}/a-people.png')
    await pg.click('#sheetX'); await w()
    await pg.click('[data-sheet=signout]'); await w(1200); print('signed out ->', pg.url.split('/')[-1])
    await pg.screenshot(path=f'{OUT}/a-login.png')
    await pg.fill('#lName','sam'); await pg.fill('#lPass','nope-nope'); await pg.click('#lGo'); await w(); print('wrong pw:', await pg.inner_text('#lErr'))
    await pg.fill('#lPass','sampass12'); await pg.click('#lGo'); await w(1500)
    print('sam sees balance:', await pg.inner_text('#bal'), '| people row for sam?', await pg.is_visible('[data-sheet=people]'))
    await pg.click('nav [data-tab=more]'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); print('sam admin tools:', await pg.locator('[data-sheet=people]').count())
    print('errors', errs); await b.close()
asyncio.run(main())
