'use strict';
/*
 * V리그 (남·여) schedule and results from TheSportsDB's documented JSON API, used only when
 * the primary Naver feed fails. KOVO's own API and WKBL's site disallow automated access in
 * robots.txt, so neither is read; TheSportsDB has no WKBL.
 *
 * Off unless SPORTSDB_KEY is set: the provider allows its free key for development and
 * testing, and a paid plan for a published service. The key is part of the request URL, so
 * never log or return that URL.
 *
 * It has no volleyball livescore. A match past its start time without a result is reported
 * as 'unknown', never as finished or 0:0.
 */
const core = require('../sports-core.js');

const SOURCE = 'TheSportsDB';
const LEAGUES = { kovo: '5757', wkovo: '5756' };
// TheSportsDB team ID → the ID and name Naver published for the same club in October 2026.
const TEAMS = {
    kovo: {
        154025: ['1008', 'OK저축은행'], 154026: ['1005', '현대캐피탈'], 154027: ['1002', '삼성화재'], 154028: ['1001', '대한항공'],
        154029: ['1009', '우리카드'], 154030: ['1006', '한국전력'], 154031: ['1004', 'KB손해보험']
    },
    wkovo: {
        154032: ['2003', '정관장'], 154033: ['2002', '한국도로공사'], 154034: ['2005', 'GS칼텍스'], 154035: ['2006', 'IBK기업은행'],
        154036: ['2004', '흥국생명'], 154037: ['2001', '현대건설'], 154038: ['2008', 'SOOP'],
        // Result rows label the women's Daejeon club with the men's 삼성화재 ID. The women's league
        // has no 삼성화재, and each such row has a 정관장 schedule row for the same fixture.
        154027: ['2003', '정관장']
    }
};
const CACHE_MS = 5 * 60000;
const cache = new Map(), pending = new Map();

const apiKey = () => /^[A-Za-z0-9]{1,64}$/.test(process.env.SPORTSDB_KEY || '') ? process.env.SPORTSDB_KEY : '';
const enabled = leagueId => Object.hasOwn(LEAGUES, leagueId) && !!apiKey();
const setCount = value => /^[0-3]$/.test(String(value ?? '')) ? Number(value) : null;

function status(row, start, now) {
    const code = String(row.strStatus || '').toUpperCase(), home = setCount(row.intHomeScore), away = setCount(row.intAwayScore);
    if (code === 'PST' || code === 'POST' || row.strPostponed === 'yes') return 'postponed';
    if (code === 'CANC') return 'cancelled';
    // A finished match has exactly one side on three sets.
    if (code === 'FT' && home !== null && away !== null && (home === 3) !== (away === 3)) return 'finished';
    return start > now && (code === '' || code === 'NS') ? 'upcoming' : 'unknown';
}

function normalize(payload, league, now = Date.now()) {
    // An empty day is {"events":null}; anything else without a list is a changed format.
    if (!payload || !Object.hasOwn(payload, 'events') || payload.events !== null && !Array.isArray(payload.events)) throw Error('TheSportsDB 응답 형식 오류');
    const matches = new Map();
    for (const row of payload.events || []) {
        const teams = TEAMS[league.id], home = teams[row?.idHomeTeam], away = teams[row?.idAwayTeam];
        const stamp = String(row?.strTimestamp || '');
        if (String(row?.idLeague) !== LEAGUES[league.id] || !home || !away || home[0] === away[0] || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(stamp)) continue;
        const start = Date.parse(stamp + 'Z');
        if (!Number.isFinite(start)) continue;
        const rawDate = core.kstDate(start), state = status(row, start, now), scored = state === 'finished';
        // The schedule and the result of one match are separate rows with different event IDs,
        // so the ID is built from the fixture and stays the same once the result arrives.
        const providerId = [league.id, rawDate, home[0], away[0]].join('-'), old = matches.get(providerId);
        const rank = { unknown: 0, upcoming: 1, postponed: 2, cancelled: 2, finished: 3 };
        if (old && rank[old.status] >= rank[state]) continue;
        matches.set(providerId, {
            id: 'thesportsdb:' + providerId, providerId, source: SOURCE,
            leagueId: league.id, league: league.name, sport: league.sport, region: 'kr',
            homeTeam: home[1], awayTeam: away[1], homeTeamId: home[0], awayTeamId: away[0],
            homeScore: scored ? setCount(row.intHomeScore) : null, awayScore: scored ? setCount(row.intAwayScore) : null,
            homeLogoUrl: '', awayLogoUrl: '', status: state, time: core.LABELS[state],
            rawDate, isoDate: new Date(start + 9 * 3600000).toISOString().slice(0, 19) + '+09:00', detailAvailable: false,
            sourceUrl: 'https://www.thesportsdb.com/league/' + LEAGUES[league.id]
        });
    }
    return [...matches.values()].sort((a, b) => a.isoDate.localeCompare(b.isoDate));
}

function day(leagueId, date, fetcher) {
    const key = leagueId + ':' + date, old = cache.get(key);
    if (old && Date.now() - old.at < CACHE_MS) return old.value;
    if (pending.has(key)) return pending.get(key);
    const task = (async () => {
        const res = await fetcher('https://www.thesportsdb.com/api/v1/json/' + apiKey() + '/eventsday.php?d=' + date + '&l=' + LEAGUES[leagueId], { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(9000) });
        if (!res.ok) throw Error('official ' + res.status);
        const value = await res.json();
        cache.set(key, { at: Date.now(), value });
        if (cache.size > 32) cache.delete(cache.keys().next().value);
        return value;
    })().finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
}

async function collect(leagueId, from, to, fetcher = fetch) {
    if (!enabled(leagueId)) throw Error('TheSportsDB is not configured');
    const league = core.LEAGUES.find(l => l.id === leagueId), dates = [];
    // The provider files matches by UTC day; V리그 starts 13:30-19:30 KST, the same UTC day.
    for (let date = from; date <= to; date = core.shiftDate(date, 1)) dates.push(date);
    const pages = await Promise.all(dates.map(date => day(leagueId, date, fetcher)));
    return pages.flatMap(page => normalize(page, league)).filter(m => m.rawDate >= from && m.rawDate <= to);
}

module.exports = { SOURCE, TEAMS, enabled, normalize, collect };
