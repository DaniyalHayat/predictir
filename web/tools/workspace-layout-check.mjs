import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';

const playwright = process.env.PREDICTIR_PLAYWRIGHT_DIR
  ? createRequire(join(process.env.PREDICTIR_PLAYWRIGHT_DIR, 'package.json'))('playwright')
  : await import('playwright');
const base = new URL(process.env.PREDICTIR_LAYOUT_ORIGIN || 'http://127.0.0.1:3017');
assert(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), 'Fixture checks require a local app');
const browser = await playwright.chromium.launch({channel: process.env.PREDICTIR_CANARY_BROWSER || undefined});
const ticker = 'KXFIXTURE-RESIZE-YES';
let title = 'Synthetic layout stress contract: ' + 'a long settlement condition and supporting qualifier, '.repeat(16);
const errors = [];
try {
  const context = await browser.newContext({viewport: {width: 1366, height: 768}});
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url()), now = new Date().toISOString();
    const market = {ticker, title, series: 'KXFIXTURE', event_ticker: 'KXFIXTURE-RESIZE', category: 'science', status: 'open',
      close_time: new Date(Date.now() + 86400000).toISOString(), volume_24h: 1000, yes_bid: .49, yes_ask: .51,
      quote_as_of: now, rules_primary: 'Synthetic fixture only. YES settles if the described event occurs.'};
    const book = {ticker, as_of: now, metrics: {book_bid: .49, book_ask: .51},
      raw: {orderbook_fp: {yes_dollars: [['0.49', '100']], no_dollars: [['0.49', '100']]}}};
    let value = {};
    if (url.pathname === '/api/session') value = {kind: 'guest', guest: {id: 'layout-fixture', created_at: now, last_active_at: now,
      expires_at: new Date(Date.now() + 21600000).toISOString()}};
    else if (url.pathname === '/api/workspace/markets') value = {markets: [market], category: 'discover', as_of: now};
    else if (url.pathname === '/api/workspace/context') value = {market, fees: {coefficient: .07}};
    else if (url.pathname === '/api/book') value = book;
    else if (url.pathname === '/api/workspace/research') value = {ticker, market, as_of: now, sources: [], drivers: [],
      decision: {side: 'PASS', reasons: ['Synthetic fixture has no independent forecast.']}, forecast: {probability: null}};
    else if (url.pathname === '/api/workspace/history') value = {ticker, rows: [], as_of: now};
    else if (url.pathname === '/api/stream') return route.fulfill({contentType: 'text/event-stream', body: `data: ${JSON.stringify({...book, kind: 'quote'})}\n\n`});
    await route.fulfill({json: value});
  });
  await page.goto(base.href);
  await page.getByTestId('selected-title').waitFor();
  await page.getByRole('button', {name: 'Paper trade', exact: true}).click();
  await page.getByRole('button', {name: 'Record paper buy', exact: true}).waitFor();
  const panel = page.getByRole('tabpanel');
  const geometry = await page.evaluate(() => ({title: document.querySelector('[data-testid="selected-title"]').getBoundingClientRect().height,
    row: document.querySelector('.market-row').getBoundingClientRect().height,
    body: document.getElementById('contract-tabpanel').getBoundingClientRect().height}));
  assert(geometry.title < 90, 'Long title must stay bounded');
  assert(geometry.row < 270, 'Long title must not consume the catalog');
  assert(geometry.body >= 220, 'Paper and analysis need usable space below the summary');
  const buy = await page.getByRole('button', {name: 'Record paper buy', exact: true}).boundingBox();
  const content = await panel.boundingBox();
  assert(buy.y >= content.y && buy.y + buy.height <= content.y + content.height, 'The manual paper buy must be visible without hunting below the form');
  const controls = await page.evaluate(() => ({side: document.querySelector('.paper-entry-form .segmented').getBoundingClientRect(),
    quantity: document.querySelector('.paper-entry-form input[name="quantity"]').getBoundingClientRect()}));
  assert(controls.side.right <= controls.quantity.left, 'Side controls must not overlap the quantity input');
  if (process.env.PREDICTIR_LAYOUT_SCREENSHOT) await page.screenshot({path: process.env.PREDICTIR_LAYOUT_SCREENSHOT});
  const splitter = page.getByRole('separator', {name: 'Market list width'});
  const initial = Number(await splitter.getAttribute('aria-valuenow'));
  const box = await splitter.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 70, box.y + box.height / 2, {steps: 6});
  await page.mouse.up();
  assert(Number(await splitter.getAttribute('aria-valuenow')) >= initial + 60, 'Pointer drag must resize the catalog');
  await splitter.focus();
  await page.keyboard.press('Home');
  assert.equal(await splitter.getAttribute('aria-valuenow'), '240');
  await page.keyboard.press('ArrowRight');
  assert.equal(await splitter.getAttribute('aria-valuenow'), '250');
  await page.reload();
  await page.getByTestId('selected-title').waitFor();
  await page.waitForFunction(() => document.querySelector('[aria-label="Market list width"]')?.getAttribute('aria-valuenow') === '250');
  const summary = page.getByRole('separator', {name: 'Contract summary height'});
  await summary.focus();
  const before = Number(await summary.getAttribute('aria-valuenow'));
  await page.keyboard.press('ArrowUp');
  assert.equal(Number(await summary.getAttribute('aria-valuenow')), before - 10);
  await page.keyboard.press('Home');
  assert.equal(await summary.getAttribute('aria-valuenow'), '140');
  assert(await panel.evaluate(node => node.clientHeight) >= geometry.body, 'Shrinking summary must give content more room');
  await page.getByRole('tab', {name: 'Execution lab', exact: true}).click();
  await page.locator('.execution-lab').waitFor();
  await page.setViewportSize({width: 1440, height: 900});
  await splitter.press('End');
  const closedMaximum = Number(await splitter.getAttribute('aria-valuemax'));
  await page.getByRole('button', {name: 'Ask why about this contract', exact: true}).click();
  await page.locator('.assistant-panel').waitFor();
  await page.waitForFunction(maximum => Number(document.querySelector('[aria-label="Market list width"]').getAttribute('aria-valuemax')) < maximum, closedMaximum);
  await splitter.press('End');
  assert(await page.locator('#contract-content').evaluate(node => node.getBoundingClientRect().width) >= 428, 'The open assistant must leave the contract its reserved width');
  await page.keyboard.press('Escape');
  await page.locator('.assistant-panel').waitFor({state: 'detached'});
  await page.waitForFunction(maximum => Number(document.querySelector('[aria-label="Market list width"]').getAttribute('aria-valuemax')) === maximum, closedMaximum);
  await splitter.press('End');
  assert.equal(Number(await splitter.getAttribute('aria-valuenow')), closedMaximum, 'Closing the assistant must restore available catalog width');
  await page.setViewportSize({width: 1366, height: 768});
  const overlayMaximum = Number(await splitter.getAttribute('aria-valuemax'));
  await page.getByRole('button', {name: 'Ask why about this contract', exact: true}).click();
  await page.locator('.assistant-panel').waitFor();
  assert.equal(Number(await splitter.getAttribute('aria-valuemax')), overlayMaximum, 'An overlaid assistant must not consume layout width');
  await page.keyboard.press('Escape');
  for (const viewport of [{width: 1024, height: 768}, {width: 1920, height: 1080}, {width: 683, height: 384}]) {
    await page.setViewportSize(viewport);
    if (viewport.width <= 760) await page.locator('.market-select').first().click();
    await page.getByRole('tab', {name: 'Execution lab', exact: true}).scrollIntoViewIfNeeded();
    const state = await page.evaluate(() => ({overflow: document.documentElement.scrollWidth > innerWidth + 1,
      tabs: document.querySelector('.contract-tabs').getBoundingClientRect(), body: document.getElementById('contract-tabpanel').getBoundingClientRect()}));
    assert(!state.overflow, `No page overflow at ${viewport.width}`);
    assert(state.tabs.top >= 0 && state.tabs.bottom <= viewport.height, `Tabs stay reachable at ${viewport.width}`);
    assert(state.body.height >= 75, `Content stays usable at ${viewport.width}`);
  }
  await summary.focus();
  await page.keyboard.press('End');
  let rendered = await page.locator('#contract-summary').evaluate(node => node.getBoundingClientRect().height);
  assert(Math.abs(Number(await summary.getAttribute('aria-valuenow')) - rendered) <= 1, 'Reported summary size must match its mobile CSS limit');
  const mobileMaximum = Number(await summary.getAttribute('aria-valuemax'));
  await page.setViewportSize({width: 683, height: 500});
  await page.waitForFunction(previous => Number(document.querySelector('[aria-label="Contract summary height"]').getAttribute('aria-valuemax')) > previous, mobileMaximum);
  await summary.press('End');
  rendered = await page.locator('#contract-summary').evaluate(node => node.getBoundingClientRect().height);
  assert(Math.abs(Number(await summary.getAttribute('aria-valuenow')) - rendered) <= 1, 'Resize bounds must update when only viewport height changes');
  await page.setViewportSize({width: 1024, height: 768});
  await splitter.press('End');
  title = 'Will the final recorded decision include every stated condition and qualifier before the scheduled publication deadline?';
  assert(title.length < 130);
  await page.reload();
  await page.getByTestId('selected-title').waitFor();
  assert(await page.getByTestId('selected-title').evaluate(node => node.scrollHeight > node.clientHeight + 1), 'The short-title case must actually be clamped');
  await page.getByText('Read full contract title', {exact: true}).click();
  assert.equal(await page.locator('.full-contract-title p').textContent(), title, 'A clamped title below 130 characters must remain fully readable');
  assert.deepEqual(errors, [], 'Browser must have no runtime errors');
  console.log(JSON.stringify({status: 'passed', checks: ['full titles at every length', 'visible nonoverlapping paper controls', 'pointer resize', 'keyboard bounds', 'saved dimensions', 'responsive summary limits', 'execution view', 'desktop and zoom layouts'], geometry}));
} finally { await browser.close(); }
