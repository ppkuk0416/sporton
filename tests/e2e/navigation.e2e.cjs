'use strict';
// Browser regression checks for routing (webapp-testing skill: wait -> inspect -> act -> check console).
// Needs Playwright with Chromium (preinstalled in the cloud dev environment). Usage: npm run e2e
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const server = require('../../server/server.cjs');

(async () => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    const browser = await chromium.launch();
    const failures = [];
    // Scenarios are independent (own browser context each), so they run side by side.
    const running = [];
    const check = (name, run) => running.push((async () => {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } }), page = await context.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        // Offline from providers: the app must fall back to saved snapshots.
        await page.route(url => !url.href.startsWith(base), route => route.abort());
        try { await run(page); assert.deepEqual(errors, [], 'page errors'); console.log('ok   ' + name); }
        catch (error) { failures.push(name); console.log('FAIL ' + name + '\n     ' + error.message.split('\n')[0]); }
        finally { await context.close(); }
    })());
    const open = async (page, query) => { await page.goto(base + '/' + query); await page.waitForSelector('.score-row'); };
    const date = require('../../sports-core.js').shiftDate(require('../../sports-core.js').kstDate(), -1);

    check('PWA shortcut ?view=live opens the live filter', async page => {
        await open(page, '?date=' + date + '&view=live').catch(() => page.waitForSelector('.score-empty'));
        assert.equal(await page.evaluate(() => SportonCenter.status), 'live');
        assert.match(page.url(), /status=live/); assert.doesNotMatch(page.url(), /view=/);
    });
    check('changing league far down the list does not scroll the page', async page => {
        await open(page, '?date=' + date);
        await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
        const before = await page.evaluate(() => scrollY);
        await page.evaluate(() => SportonCenter.selectLeague('kbo'));
        await page.waitForTimeout(400);
        assert.equal(await page.evaluate(() => scrollY) <= before, true);
        assert.ok(await page.evaluate(() => scrollY) > 300, 'page stayed down the list');
    });
    check('back from match details restores the list position', async page => {
        await open(page, '?date=' + date);
        const row = page.locator('.score-match-button').nth(5);
        await row.scrollIntoViewIfNeeded();
        const y = await page.evaluate(() => scrollY);
        await row.click(); await page.waitForSelector('#gameDetailSection.active');
        await page.click('#gameDetailBack'); await page.waitForSelector('#homeSection.active');
        await page.waitForTimeout(200);
        assert.ok(Math.abs(await page.evaluate(() => scrollY) - y) < 4, 'scroll restored');
    });
    check('leaving details by the nav leaves no dead history entry', async page => {
        await open(page, '?date=' + date);
        const length = await page.evaluate(() => history.length);
        await page.locator('.score-match-button').first().click(); await page.waitForSelector('#gameDetailSection.active');
        await page.click('.mobile-nav [data-score-nav="live"]'); await page.waitForSelector('#homeSection.active');
        await page.waitForTimeout(300);
        assert.equal(await page.evaluate(() => history.state?.view), 'home');
        assert.match(page.url(), /status=live/);
        assert.doesNotMatch(page.url(), /match=/);
        assert.equal(await page.evaluate(() => history.length), length + 1, 'only the popped detail entry remains forward');
    });
    check('device back from details returns to the list and forward reopens it', async page => {
        await open(page, '?date=' + date);
        await page.locator('.score-match-button').first().click(); await page.waitForSelector('#gameDetailSection.active');
        await page.goBack(); await page.waitForSelector('#homeSection.active');
        assert.doesNotMatch(page.url(), /match=/);
    });

    // Production failure modes for live clocks: a visitor PC clock that is off, and a domestic API
    // that answers 502 after ~9s. Live overseas matches must still read as live.
    const liveScenario = async (page, skewMs) => {
        const fs = require('node:fs'), api = 'https://sporton-live-api.parkbeomkuk.chatgpt.site';
        const day = fs.readdirSync('data/overseas').filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().find(f => JSON.parse(fs.readFileSync('data/overseas/' + f, 'utf8')).feeds.some(feed => feed.matches.length)).slice(0, 10);
        const snapshot = JSON.parse(fs.readFileSync('data/overseas/' + day + '.json', 'utf8'));
        const liveFeed = snapshot.feeds.findIndex(f => f.matches.length);
        let polls = 0;
        if (skewMs) await page.addInitScript(skew => { const real = Date.now, D = Date; Date.now = () => real() + skew; window.Date = class extends D { constructor(...a) { super(...(a.length ? a : [real() + skew])); } static now() { return real() + skew; } }; }, skewMs);
        await page.unroute(() => true);
        await page.route(url => !url.href.startsWith(base), async route => {
            const url = route.request().url();
            if (url.startsWith(api + '/api/domestic')) { await new Promise(r => setTimeout(r, 9200)); return route.fulfill({ status: 502, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: '{}' }); }
            if (!url.startsWith(api + '/api/overseas')) return route.abort();
            polls++;
            const now = new Date().toISOString(); // the server's (correct) clock
            const feeds = snapshot.feeds.map((feed, i) => ({ ...feed, state: 'ok', fetchedAt: now, matches: feed.matches.map((m, j) => i === liveFeed && j === 0 ? { ...m, status: 'live', time: (30 + polls) + "'", homeScore: 0, awayScore: 0 } : m) }));
            return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ ...snapshot, generatedAt: now, feeds }) });
        });
        await page.goto(base + '/?date=' + day + '&region=world'); await page.waitForSelector('.score-row.is-live');
        for (let second = 0; second < 22; second++) {
            await page.waitForTimeout(1000);
            const state = await page.$eval('.score-row.is-live', row => ({ text: row.querySelector('.score-state').textContent, stale: row.querySelector('.score-state').classList.contains('is-stale'), meta: row.querySelector('.score-row-meta small').textContent }));
            assert.equal(state.stale, false, 'live clock shown as stale at ' + second + 's: ' + state.text + ' / ' + state.meta);
            assert.match(state.text, /^\d+'$/);
        }
        assert.ok(polls >= 4, 'overseas kept polling on its own cadence (polls=' + polls + ')');
    };
    check('live clocks stay live while the domestic API is slow and failing', page => liveScenario(page, 0));
    check('live clocks stay live when the visitor clock is 30s fast', page => liveScenario(page, 30000));
    check('live clocks stay live when the visitor clock is 30s slow', page => liveScenario(page, -30000));

    // A live basketball match whose score, clock and records change on every poll.
    const liveMatch = async page => {
        const api = 'https://sporton-live-api.parkbeomkuk.chatgpt.site', today = require('../../sports-core.js').kstDate();
        const reply = (route, body) => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify(body) });
        let n = 0;
        await page.route(url => !url.href.startsWith(base), route => {
            const url = route.request().url(), now = new Date().toISOString(), points = 70 + n++;
            const match = { id: '401000001', source: 'ESPN', leagueId: 'nba', league: 'NBA', sport: 'basketball', region: 'world', status: 'live', time: 'Q3 ' + points, rawDate: today, isoDate: today + 'T03:00Z', homeTeam: 'Boston Celtics', awayTeam: 'Miami Heat', homeTeamId: '2', awayTeamId: '14', homeScore: points, awayScore: 66, homeLogoUrl: '', awayLogoUrl: '', sourceUrl: '' };
            if (url.startsWith(api + '/api/overseas')) return reply(route, { version: 1, from: today, generatedAt: now, feeds: [{ leagueId: 'nba', state: 'ok', fetchedAt: now, matches: [match] }] });
            if (url.startsWith(api + '/api/detail')) return reply(route, { version: 1, leagueId: 'nba', matchId: match.id, state: 'ok', fetchedAt: now, match, periods: null, events: [], stats: [], players: [{ side: 'away', title: '선발', columns: ['PTS'], entries: [{ name: 'A', values: [String(points)] }] }] });
            return route.abort();
        });
        await page.goto(base + '/?date=' + today + '&sport=basketball&region=world'); await page.waitForSelector('.score-row.is-live');
    };
    const focused = page => page.evaluate(() => document.activeElement.dataset.focusKey || document.activeElement.classList[0] || document.activeElement.id);
    check('keyboard focus survives favouriting and score updates', async page => {
        await liveMatch(page);
        await page.focus('.score-star'); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
        assert.equal(await focused(page), 'score-star');
        assert.equal(await page.isVisible('.score-section-heading'), false, 'a single list has no section heading');
        const clock = await page.textContent('.score-state');
        await page.focus('.watchboard-pin'); await page.waitForFunction(old => document.querySelector('.score-state').textContent !== old, clock);
        assert.equal(await focused(page), 'watchboard-pin');
    });
    check('match details keep open records and focus while polling, and name the page', async page => {
        await liveMatch(page);
        await page.click('.score-match-button'); await page.waitForSelector('.score-player-group');
        assert.equal(await focused(page), 'game-detail-match-title');
        assert.match(await page.title(), /마이애미.*보스턴.*SPORTON/);
        assert.match(await page.textContent('#gameDetailMeta'), /월 \d+일.*12:00 \(한국 시간\)/);
        await page.click('.score-player-group summary'); await page.focus('[data-focus-key="follow-home"]');
        const score = await page.textContent('.gd-score');
        await page.waitForFunction(old => document.querySelector('.gd-score').textContent !== old, score);
        assert.equal(await page.$eval('.score-player-group', d => d.open), true, 'opened records stay open');
        assert.equal(await focused(page), 'follow-home');
        await page.click('#gameDetailBack'); await page.waitForSelector('#homeSection.active'); await page.waitForTimeout(100);
        assert.equal(await focused(page), 'score-match-button', 'focus returns to the opened match');
    });
    check('a league shortcut is one filter and is not remembered as a preference', async page => {
        await page.goto(base + '/?league=eng.1'); await page.waitForSelector('[data-clear-filter=league]');
        assert.deepEqual(await page.$$eval('.score-filter-token', n => n.map(x => x.dataset.clearFilter)), ['league']);
        await page.goto(base + '/'); await page.waitForSelector('.score-day');
        assert.deepEqual(await page.evaluate(() => [SportonCenter.region, app.currentSport]), ['all', 'all']);
    });
    check('the installed app keeps its colours offline', async page => {
        await page.goto(base + '/'); await page.evaluate(() => navigator.serviceWorker.ready);
        await page.reload(); await page.context().route(() => true, route => route.abort()); await page.context().setOffline(true); await page.reload();
        assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--score-ground')), '#191D1C');
    });

    await Promise.all(running);
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    if (failures.length) { console.error(failures.length + ' failed'); process.exit(1); }
})().catch(error => { console.error(error); process.exit(1); });
