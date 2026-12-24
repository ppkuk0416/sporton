'use strict';
const core = require('../sports-core.js');
const {inspectFeed}=require('./team-data.cjs');
const official=require('./official.cjs');
const sportsdb=require('./thesportsdb.cjs');
const domestic = core.LEAGUES.filter(l => l.source === 'naver');
const inflight = new Map();
const cache = new Map();
function sourceUrl(league, from, to) {
    const url = new URL('https://api-gw.sports.naver.com/schedule/games');
    url.search = new URLSearchParams({ fields: 'basic', sectionId: league.section, categoryId: league.id, fromDate: from, toDate: to, size: '100' }).toString();
    return url;
}
// A short, non-sensitive reason so Actions logs show why a provider failed.
function failureCode(error) {
    const m = String(error?.message || ''), http = m.match(/(?:upstream|official) (\d{3})/);
    if (http) return 'upstream-' + http[1];
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
    if (/형식|JSON|Invalid|제한/.test(m)) return 'invalid-payload';
    return error?.name === 'TypeError' ? 'network' : 'source-error';
}
// The secondary source for a league, or null when it has none (or none is configured).
function fallbackFor(leagueId) {
    if (official.OFFICIAL_LEAGUES.includes(leagueId)) return { source: official.SOURCES[leagueId], code: 'official', collect: official.collectOfficial };
    return sportsdb.enabled(leagueId) ? { source: sportsdb.SOURCE, code: 'thesportsdb', collect: sportsdb.collect } : null;
}
async function collect(from, to, fetcher = fetch) {
    if (!core.validDate(from) || !core.validDate(to) || to < from || (Date.parse(to) - Date.parse(from)) > 7 * 86400000) throw new Error('Invalid date range (max 8 days)');
    const feeds = await Promise.all(domestic.map(async league => {
        const fetchedAt = new Date().toISOString();
        try {
            const res = await fetcher(sourceUrl(league, from, to), {
                headers: { Accept: 'application/json', Referer: 'https://m.sports.naver.com/' },
                signal: AbortSignal.timeout(9000)
            });
            if (!res.ok) throw new Error('upstream ' + res.status);
            const data = await res.json();
            const matches = core.normalizeNaver(data, league);
            if (Number(data.result.gameTotalCount) > data.result.games.length) throw new Error('응답 경기 수 제한 초과');
            const feed = { leagueId: league.id, name: league.name, state: 'ok', fetchedAt, matches };
            if(inspectFeed(feed,from,to).length)throw Error('Invalid domestic team or match data');
            return feed;
        } catch (error) {
            const errorCode = failureCode(error);
            // KBL and K League use the league's own schedule, V리그 uses TheSportsDB; the feed names that source.
            const fallback = fallbackFor(league.id);
            if (fallback) {
                const at = new Date().toISOString();
                try {
                    const feed = { leagueId: league.id, name: league.name, state: 'ok', fetchedAt: at, matches: await fallback.collect(league.id, from, to, fetcher), source: fallback.source, fallback: { from: '네이버 스포츠', errorCode } };
                    if (!inspectFeed(feed, from, to).length) return feed;
                    return { leagueId: league.id, name: league.name, state: 'error', fetchedAt, matches: [], error: '데이터 공급 연결 실패', errorCodes: [errorCode, fallback.code + '-invalid-payload'] };
                } catch (fallbackError) {
                    return { leagueId: league.id, name: league.name, state: 'error', fetchedAt, matches: [], error: '데이터 공급 연결 실패', errorCodes: [errorCode, fallback.code + '-' + failureCode(fallbackError)] };
                }
            }
            return { leagueId: league.id, name: league.name, state: 'error', fetchedAt, matches: [], error: '데이터 공급 연결 실패', errorCodes: [errorCode] };
        }
    }));
    return { version: 1, source: '네이버 스포츠', generatedAt: new Date().toISOString(), from, to, feeds };
}
async function getScores(from, to) {
    const key = from + ':' + to;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < 4000) return cached.value;
    if (inflight.has(key)) return inflight.get(key);
    const promise = collect(from, to).then(value => {
        // Keep the last good league payload for brief outages; timestamps remain original.
        if (cached) value.feeds = value.feeds.map(feed => {
            const old = cached.value.feeds.find(f => f.leagueId === feed.leagueId && ['ok', 'stale'].includes(f.state));
            return feed.state === 'error' && old && Date.now() - Date.parse(old.fetchedAt) < 15 * 60000
                ? { ...old, state: 'stale', error: feed.error } : feed;
        });
        cache.set(key, { at: Date.now(), value });
        if (cache.size > 32) cache.delete(cache.keys().next().value);
        return value;
    }).finally(() => inflight.delete(key));
    inflight.set(key, promise);
    return promise;
}
module.exports = { collect, getScores, sourceUrl };
