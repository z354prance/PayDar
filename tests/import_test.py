import asyncio, json, sys
from playwright.async_api import async_playwright
CSV=sys.argv[1]; OUT=sys.argv[2] if len(sys.argv)>2 else '/tmp'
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
    await pg.set_input_files('#iFile', CSV); await w(800)
    await pg.screenshot(path=f'{OUT}/n1.png')
    await pg.fill('#ib0','812.40'); await pg.fill('#ib1','0')
    await pg.click('#iGo'); await w(1500)
    await pg.evaluate("document.getElementById('toast').hidden=true")
    await pg.screenshot(path=f'{OUT}/n2.png')
    await pg.click('nav [data-tab=home]'); await w(); await pg.screenshot(path=f'{OUT}/n3.png')
    await pg.click('nav [data-tab=bills]'); await w(); await pg.screenshot(path=f'{OUT}/n4.png')
    st=json.loads(await pg.evaluate("fetch('api/state').then(r=>r.text())"))
    print('tx',len(st['tx']),'bills',len([x for x in st['bills'] if x['kind']=='bill']),'income',[(x['name'],x['freq'],x['next'],x['paycheck'],x['amt']) for x in st['bills'] if x['kind']=='income'])
    print('accounts',len(st['accounts']),[(a['name'],a['type']) for a in st['accounts']][:4])
    print('cats',[c['name'] for c in st['cats']])
    print('401k', [(x['name'],x.get('end'),x['next']) for x in st['bills'] if '401k' in x['name']])
    print('home', await pg.inner_text('#safe'), '|', await pg.inner_text('#bal'))
    await pg.click('nav [data-tab=more]:visible'); await w(); await pg.click('#v-more [data-tab=settings]'); await w(); await pg.click('[data-tool=import]'); await w(); await pg.set_input_files('#iFile', CSV); await w(800)
    print('reimport:', (await pg.inner_text('[data-o=hist]')).replace('\n',' / '))
    print('errors',errs); await b.close()
asyncio.run(main())
