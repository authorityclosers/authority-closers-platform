import asyncio
import json
import sys
from pathlib import Path
from playwright.async_api import async_playwright

OUT = Path(__file__).resolve().parent / 'screenshots'
OUT.mkdir(parents=True, exist_ok=True)

async def main():
    width = int(sys.argv[1])
    receipts = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--renderer-process-limit=1'])
        for theme in ['light', 'dark']:
            for state in ['ready', 'stopped', 'rollout', 'missing']:
                page = await browser.new_page(viewport={'width': width, 'height': 900 if width == 1440 else (780 if width == 360 else 844)}, color_scheme=theme, reduced_motion='reduce', is_mobile=width < 500, has_touch=width < 500)
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                async def route(request):
                    if '/v1/' in request.request.url or not request.request.url.startswith('http://127.0.0.1:31822/'):
                        await request.fulfill(status=200, json={})
                    else:
                        await request.continue_()
                await page.route('**/*', route)
                await page.goto(f'http://127.0.0.1:31822/review-fixture/whatsapp-dispatch/?theme={theme}&state={state}', wait_until='load', timeout=45000)
                await page.get_by_role('combobox').first.wait_for()
                await page.evaluate('document.fonts.ready')
                await page.screenshot(path=str(OUT / f'{width}-{theme}-{state}.png'), full_page=True)
                overflow = await page.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth')
                receipts.append({'width': width, 'theme': theme, 'state': state, 'overflow': overflow, 'errors': errors.copy()})
                if state == 'ready':
                    await page.get_by_role('combobox').first.select_option('LIVE')
                    await page.get_by_text('Allow live sends', exact=True).wait_for()
                    await page.screenshot(path=str(OUT / f'{width}-{theme}-confirm.png'), full_page=True)
                    assert await page.get_by_role('button', name='Save controls').is_disabled()
                    await page.get_by_role('switch', name='Allow live sends').check()
                    assert await page.get_by_role('button', name='Save controls').is_enabled()
                if overflow or errors:
                    raise RuntimeError(f'Browser proof failed: {receipts[-1]}')
                await page.close()
        await browser.close()
    (OUT.parent / f'browser-receipt-{width}.json').write_text(json.dumps(receipts, indent=2))
    print(f'{width}: {len(receipts) + 2} screenshots; zero page errors or horizontal overflow; live confirmation checked')

asyncio.run(main())
