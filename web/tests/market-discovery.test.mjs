import assert from 'node:assert/strict';
import test from 'node:test';
import {createMarketDiscovery, quoteWithinDiscoveryWindow} from '../lib/workspace/discovery.mjs';
import {workspaceGET} from '../lib/workspace/router.mjs';

const now = Date.parse('2026-11-17T12:00:00Z');
const as_of = new Date(now).toISOString();
const hour = 60 * 60 * 1000;
const close = hours => new Date(now + hours * hour).toISOString();

test('near-certain YES and NO are suppressed only above 97% and inside 48 hours', () => {
  for (const [midpoint, hours, expected] of [
    [.9701, 47, false], [.0299, 47, false], [.97, 47, true], [.03, 47, true],
    [.99, 48, true], [.01, 48, true], [.99, 49, true], [.40, 1, true], [.40, 0, false],
  ]) assert.equal(quoteWithinDiscoveryWindow(close(hours), midpoint, now), expected, `${midpoint}, ${hours} hours`);
});

test('the workspace exposes a randomized 20-contract sample with exact book prices and shared reads', async () => {
  const metadata = Array.from({length: 38}, (_, i) => ({
    ticker: `KXTEST-EVENT${i}-YES`, event_ticker: `KXTEST-EVENT${i}`, title: `Event ${i}?`,
    yes_sub_title: `Threshold ${i}`, status: 'active', close_time: close(24),
    yes_bid_dollars: '.37', yes_ask_dollars: '.41', yes_bid_size_fp: '100', yes_ask_size_fp: '100',
    volume_24h_fp: '4000', market_type: 'binary',
  }));
  const ticker = i => metadata[i].ticker;
  metadata[0].status = 'paused';
  metadata[1].close_time = close(-1);
  metadata[2].close_time = close(48);
  metadata[5].volume_24h_fp = '30';
  const calls = [];
  let random = 49;
  const getter = async (path, params) => {
    calls.push(path);
    if (path === '/markets') assert.equal(params.mve_filter, 'exclude');
    const data = path === '/markets/trades' ? {trades: metadata.map((row, i) => ({ticker: row.ticker, trade_id: `trade-${i}`, count_fp: '100'}))}
      : path === '/markets' ? {markets: metadata.filter(row => params.tickers.split(',').includes(row.ticker)).concat({...metadata[5],ticker:'UNREQUESTED'})}
      : {orderbooks: params.getAll('tickers').map(t => ({ticker:t, orderbook_fp: {
        yes_dollars: t === ticker(4) ? [] : [[t === ticker(2) || t === ticker(3) ? '.9790' : '.4010', '90.50']],
        no_dollars: [[t === ticker(2) || t === ticker(3) ? '.0200' : t === ticker(7) ? '.4800' : '.5900', t === ticker(6) ? '10' : '71.25']],
      }}))};
    return {as_of, data, source_url: `https://external-api.kalshi.com/trade-api/v2${path}`};
  };
  const discoverMarkets = createMarketDiscovery({getter, now: () => now, random: () => (random = (random * 48271) % 2147483647) / 2147483647});
  const params = new URLSearchParams({category: 'discover'});
  const open = () => workspaceGET('workspace/markets', params, {discoverMarkets});
  const [first] = await Promise.all([open(),open()]);
  const firstCallCount = calls.length;
  const second = await open();
  assert.equal(calls.length, firstCallCount);
  assert.equal(calls.includes('/markets/orderbooks'), true);
  assert.equal(first.markets.length, 20);
  assert.equal(second.markets.length, 20);
  assert.notDeepEqual(first.markets.map(row => row.ticker).sort(), second.markets.map(row => row.ticker).sort());
  for (const row of first.markets.concat(second.markets)) {
    assert.ok(metadata.slice(2).some(market => market.ticker === row.ticker && market.yes_sub_title === row.yes_sub_title));
    assert.ok(![ticker(3), ticker(4),ticker(5),ticker(6),ticker(7)].includes(row.ticker));
    assert.equal(row.yes_bid, row.ticker === ticker(2) ? .979 : .401);
    assert.equal(row.yes_ask, row.ticker === ticker(2) ? .98 : .41);
    assert.equal(row.no_ask, row.ticker === ticker(2) ? .021 : .599);
    assert.equal(row.bid_depth_2c, 90.50);
    assert.equal(row.ask_depth_2c, 71.25);
    assert.equal(row.quote_as_of, as_of);
  }
});

function listedMarket(ticker, extra = {}) {
  return {ticker, event_ticker: ticker.replace(/-[^-]+$/, ''), title: `${ticker} outcome`,
    status: 'active', close_time: close(24), market_type: 'binary',
    yes_bid_dollars: '.40', yes_ask_dollars: '.41', yes_bid_size_fp: '100', yes_ask_size_fp: '100',
    volume_24h_fp: '4000', ...extra};
}

function response(path, data) {
  return {as_of, data, source_url: `https://external-api.kalshi.com/trade-api/v2${path}`};
}

function books(params, change = () => ({})) {
  return {orderbooks: params.getAll('tickers').map(ticker => ({ticker, orderbook_fp: {
    yes_dollars: [['.40', '100']], no_dollars: [['.59', '100']], ...change(ticker),
  }}))};
}

test('multileg metadata is rejected before book reads even when the exchange filter leaks rows', async () => {
  const rows = Array.from({length: 34}, (_, i) => listedMarket(`REGULAR-EVENT${i}-YES`));
  rows[0].mve_collection_ticker = 'COLLECTION';
  rows[1].mve_selected_legs = [{market_ticker: rows[3].ticker, side: 'yes'}];
  rows[2].mve_selected_legs = [];
  const bookTickers = [];
  const getter = async (path, params) => {
    if (path === '/markets/trades') return response(path, {trades: rows.map(row => ({ticker: row.ticker, trade_id: row.ticker, count_fp: '300'}))});
    if (path === '/markets') {
      assert.equal(params.mve_filter, 'exclude');
      assert.ok(params.tickers, 'enough regular tape rows should avoid fallback listing reads');
      return response(path, {markets: rows});
    }
    bookTickers.push(...params.getAll('tickers'));
    return response(path, books(params));
  };
  const result = await createMarketDiscovery({getter, now: () => now, random: () => .5})();
  assert.equal(result.markets.length, 20);
  assert.ok(!bookTickers.includes(rows[0].ticker));
  assert.ok(!bookTickers.includes(rows[1].ticker));
  assert.ok(bookTickers.includes(rows[2].ticker));
});

test('an all-multileg 144-ticker tape recovers liquid regular contracts from bounded real listing pages', async () => {
  const combos = Array.from({length: 144}, (_, i) => listedMarket(`COMBO-EVENT${i}-YES`, {mve_collection_ticker: 'COMPOSITE'}));
  const regular = Array.from({length: 60}, (_, i) => listedMarket(`REGULAR-EVENT${i}-YES`));
  regular[0].volume_24h_fp = '249';
  regular[1].status = 'paused';
  regular[2].close_time = close(-1);
  const pages = [];
  const bookTickers = [];
  const getter = async (path, params) => {
    if (path === '/markets/trades') return response(path, {trades: combos.map(row => ({ticker: row.ticker, trade_id: row.ticker, count_fp: '300'}))});
    if (path === '/markets') {
      assert.equal(params.mve_filter, 'exclude');
      assert.equal(params.status, 'open');
      if (params.tickers) return response(path, {markets: combos.filter(row => params.tickers.split(',').includes(row.ticker))});
      pages.push(params);
      assert.equal(params.limit, '1000');
      return response(path, pages.length === 1 ? {markets: regular.slice(0, 30), cursor: 'page-two'} : {markets: regular.slice(30), cursor: ''});
    }
    bookTickers.push(...params.getAll('tickers'));
    return response(path, books(params, ticker => ticker === regular[3].ticker ? {no_dollars: [['.59', '19']]} :
      ticker === regular[4].ticker ? {yes_dollars: [['.98', '100']], no_dollars: [['.01', '100']]} : {}));
  };
  const result = await createMarketDiscovery({getter, now: () => now, random: () => .5})();
  assert.equal(result.markets.length, 20);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].cursor, undefined);
  assert.equal(pages[1].cursor, 'page-two');
  assert.equal(result.coverage.regular_listing_pages, 2);
  assert.equal(result.coverage.tickers_checked, 144);
  assert.ok(bookTickers.length <= 60);
  assert.ok(bookTickers.every(ticker => ticker.startsWith('REGULAR-')));
  assert.ok(result.markets.every(row => regular.slice(5).some(market => market.ticker === row.ticker)));
  assert.ok(result.markets.every(row => row.sampled_trade_contracts === 0 && row.quote_as_of === as_of));
});

test('fallback listing pagination stops at three pages or a repeated cursor without inventing markets', async t => {
  for (const repeat of [false, true]) await t.test(repeat ? 'repeated cursor' : 'three-page maximum', async () => {
    let listingReads = 0;
    const getter = async (path, params) => {
      if (path === '/markets/trades') return response(path, {trades: []});
      assert.equal(path, '/markets');
      assert.equal(params.mve_filter, 'exclude');
      listingReads++;
      return response(path, {markets: [], cursor: repeat ? 'same-page' : `page-${listingReads}`});
    };
    const result = await createMarketDiscovery({getter, now: () => now})();
    assert.deepEqual(result.markets, []);
    assert.equal(listingReads, repeat ? 2 : 3);
    assert.equal(result.coverage.regular_listing_pages, listingReads);
    assert.equal(result.coverage.regular_listing_truncated, true);
  });
});

test('existing research families receive preference without claiming a forecast or excluding regular evidence-only contracts', async () => {
  const rows = Array.from({length: 40}, (_, i) => listedMarket(`${i < 20 ? 'KXBTC' : 'REGULAR'}-EVENT${i}-YES`));
  const getter = async (path, params) => response(path, path === '/markets/trades' ? {
    trades: rows.map(row => ({ticker: row.ticker, trade_id: row.ticker, count_fp: '300'})),
  } : path === '/markets' ? {markets: rows} : books(params));
  const result = await createMarketDiscovery({getter, now: () => now, random: () => .5})();
  assert.equal(result.markets.length, 20);
  assert.ok(result.markets.every(row => row.research_family === 'crypto'));
  assert.ok(result.markets.every(row => !('probability' in row) && !('forecast' in row)));
  let draw = 0;
  const mixed = await createMarketDiscovery({getter, now: () => now, random: () => ++draw <= 20 ? .999 : .001})();
  assert.equal(mixed.markets.length, 20);
  assert.ok(mixed.markets.some(row => row.research_family === null));
  assert.ok(mixed.markets.some(row => row.research_family === 'crypto'));
  assert.equal(mixed.markets[0].research_family, 'crypto', 'A sampled research family should open first while the remaining regular contracts stay available');
});

test('a sufficient regular listing page stops pagination, deduplicates markets, and keeps book reads capped', async () => {
  const rows = Array.from({length: 100}, (_, i) => listedMarket(`REGULAR-EVENT${i}-YES`));
  let listingReads = 0, bookReads = 0;
  const checked = [];
  const getter = async (path, params) => {
    if (path === '/markets/trades') return response(path, {trades: []});
    if (path === '/markets') {
      listingReads++;
      return response(path, {markets: rows.concat(rows), cursor: 'more-regular-markets'});
    }
    bookReads++;
    checked.push(...params.getAll('tickers'));
    return response(path, books(params));
  };
  const result = await createMarketDiscovery({getter, now: () => now, random: () => .5})();
  assert.equal(listingReads, 1);
  assert.ok(bookReads <= 5 && checked.length <= 60);
  assert.equal(new Set(checked).size, checked.length);
  assert.equal(new Set(result.markets.map(row => row.ticker)).size, 20);
  assert.equal(result.coverage.regular_listing_truncated, true);
});

test('fallback listings cannot turn stale books into current Discover quotes', async () => {
  const rows = Array.from({length: 60}, (_, i) => listedMarket(`REGULAR-EVENT${i}-YES`));
  const getter = async (path, params) => path === '/markets/trades' ? response(path, {trades: []}) :
    path === '/markets' ? response(path, {markets: rows}) :
    {...response(path, books(params)), as_of: new Date(now - 30001).toISOString()};
  const result = await createMarketDiscovery({getter, now: () => now})();
  assert.deepEqual(result.markets, []);
  assert.equal(result.coverage.books_checked, 60);
  assert.equal(result.coverage.regular_listing_pages, 1);
});

test('provider throttling is preserved rather than bypassed with fallback listing reads', async () => {
  const throttled = Object.assign(new Error('Provider cooldown'), {upstream_status: 429, retry_after_seconds: 60});
  let listingReads = 0;
  const getter = async (path, params) => {
    if (path === '/markets/trades') {
      if (params.max_ts) throw throttled;
      return response(path, {trades: [{ticker: 'COMBO-EVENT-YES', trade_id: 'composite', count_fp: '300'}]});
    }
    if (path === '/markets' && !params.tickers) listingReads++;
    return response(path, {markets: [listedMarket('COMBO-EVENT-YES', {mve_collection_ticker: 'COMPOSITE'})]});
  };
  await assert.rejects(createMarketDiscovery({getter, now: () => now})(), error => error === throttled);
  assert.equal(listingReads, 0);
});
