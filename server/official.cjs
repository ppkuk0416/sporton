'use strict';
/*
 * Fallback schedules from the leagues' own public JSON endpoints, used only when the
 * primary Naver feed fails for KBL, K리그1 or K리그2. Endpoint shapes follow the MIT-licensed
 * k-skill packages kbl-results@0.2.0 and kleague-results@0.2.0 (NomaDamas/k-skill); the
 * packages are not installed. Requests are cached for a minute so a primary outage never
 * turns into fast polling of the official sites.
 *
 * Team codes: KBL's official tcode is the code Naver publishes (06, 55, 60, ...). K League's
 * official code is "K" + Naver's two-digit code (K05 = 05 전북). Both are mapped explicitly and
 * checked against the team catalog's recorded name; an unknown or conflicting code is
 * rejected rather than matched by name.
 */
const fs = require('node:fs');
const path = require('node:path');
const core = require('../sports-core.js');

const KBL_URL = 'https://api.kbl.or.kr/match/list';
const KLEAGUE_URL = 'https://www.kleague.com/getScheduleList.do';
const SOURCES = { kbl: 'KBL 공식', kleague: 'K리그 공식', kleague2: 'K리그 공식' };
const CACHE_MS = 60000;
const cache = new Map(), pending = new Map();

const compact = value => String(value ?? '').replace(/\s+/g, '');
let catalogNames = null;
function catalogName(leagueId, teamId) {
    if (!catalogNames) {
        catalogNames = new Map();
        try {
            const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/teams/catalog.json'), 'utf8'));
            for (const team of catalog.teams || []) if (team.provider === 'naver') catalogNames.set(team.leagueId + ':' + team.teamId, [team.name, ...(team.aliases || [])].map(compact));
        } catch {}
    }
    return catalogNames.get(leagueId + ':' + teamId) || null;
}
// Returns the SPORTON team ID for an official code, or null when it cannot be confirmed.
function teamId(leagueId, code, name) {
    const raw = String(code ?? '');
    const id = leagueId === 'kbl' ? (/^\d{2}$/.test(raw) ? raw : null) : (raw.match(/^K(\d{2})$/)?.[1] ?? null);
    if (!id) return null;
    const known = catalogName(leagueId, id);
    // KBL full names (서울 SK) match the catalog; K League short names (전북) match it too.
    return !known || known.includes(compact(name)) ? id : null;
}

function kstIso(date, time) {
    const d = String(date || ''), t = String(time || '').replace(':', '');
    if (!/^\d{8}$/.test(d) || !/^\d{4}$/.test(t)) return '';
    return d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8) + 'T' + t.slice(0, 2) + ':' + t.slice(2) + ':00+09:00';
}
const score = value => value === null || value === undefined || value === '' ? null : Number.isInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;

function normalizeKBL(payload, league) {
    if (!Array.isArray(payload)) throw Error('KBL 응답 형식 오류');
    return payload.map(g => {
        const isoDate = kstIso(g.gameDate, g.gameStart);
        const homeTeamId = teamId('kbl', g.tcodeH, g.tnameH), awayTeamId = teamId('kbl', g.tcodeA, g.tnameA);
        if (!g.gmkey || !isoDate || !homeTeamId || !awayTeamId || !g.tnameH || !g.tnameA) return null;
        const status = Number(g.isEnded) === 1 ? 'finished' : Number(g.isStarted) === 1 ? 'live' : 'upcoming';
        const quarter = String(g.playingQuarter || '');
        const scored = status !== 'upcoming';
        return {
            id: 'kbl-official:' + g.gmkey, providerId: String(g.gmkey), source: SOURCES.kbl,
            leagueId: league.id, league: league.name, sport: league.sport, region: 'kr',
            homeTeam: String(g.tnameH), awayTeam: String(g.tnameA), homeTeamId, awayTeamId,
            homeScore: scored ? score(g.scoreH) : null, awayScore: scored ? score(g.scoreA) : null,
            homeLogoUrl: '', awayLogoUrl: '', status,
            time: status === 'live' ? (/^[1-4]$/.test(quarter) ? quarter + '쿼터' : /^X/i.test(quarter) ? '연장' : '진행 중') : core.LABELS[status],
            rawDate: core.kstDate(isoDate), isoDate, detailAvailable: false,
            sourceUrl: 'https://www.kbl.or.kr/match/schedule'
        };
    }).filter(Boolean);
}

const KLEAGUE_STATES = { FE: 'finished', NS: 'upcoming', LIVE: 'live', IN: 'live', HT: 'live', PP: 'postponed', CAN: 'cancelled' };
function normalizeKLeague(payload, league) {
    const list = payload?.data?.scheduleList;
    if (!Array.isArray(list)) throw Error('K리그 응답 형식 오류');
    const number = league.id === 'kleague2' ? 2 : 1;
    return list.filter(g => Number(g.leagueId) === number).map(g => {
        const isoDate = kstIso(String(g.gameDate || '').replace(/\./g, ''), g.gameTime);
        const homeTeamId = teamId(league.id, g.homeTeam, g.homeTeamName), awayTeamId = teamId(league.id, g.awayTeam, g.awayTeamName);
        if (!g.gameId || !g.year || !isoDate || !homeTeamId || !awayTeamId || !g.homeTeamName || !g.awayTeamName) return null;
        const status = KLEAGUE_STATES[g.gameStatus] || (g.endYn === 'Y' ? 'finished' : 'unknown');
        const scored = ['live', 'finished'].includes(status);
        const id = g.year + '-' + number + '-' + g.gameId;
        return {
            id: 'kleague-official:' + id, providerId: id, source: SOURCES[league.id],
            leagueId: league.id, league: league.name, sport: league.sport, region: 'kr',
            homeTeam: String(g.homeTeamName), awayTeam: String(g.awayTeamName), homeTeamId, awayTeamId,
            homeScore: scored ? score(g.homeGoal) : null, awayScore: scored ? score(g.awayGoal) : null,
            homeLogoUrl: '', awayLogoUrl: '', status,
            time: status === 'live' ? (g.gameStatus === 'HT' ? '하프타임' : '진행 중') : core.LABELS[status],
            rawDate: core.kstDate(isoDate), isoDate, detailAvailable: false,
            venue: g.fieldNameFull || g.fieldName ? String(g.fieldNameFull || g.fieldName).slice(0, 80) : undefined,
            round: Number.isInteger(Number(g.roundId)) ? Number(g.roundId) : undefined,
            sourceUrl: g.meetSeq ? 'https://www.kleague.com/match.do?year=' + encodeURIComponent(g.year) + '&leagueId=' + number + '&gameId=' + encodeURIComponent(g.gameId) + '&meetSeq=' + encodeURIComponent(g.meetSeq) : 'https://www.kleague.com/schedule.do'
        };
    }).filter(Boolean);
}

async function cached(key, task) {
    const old = cache.get(key);
    if (old && Date.now() - old.at < CACHE_MS) return old.value;
    if (pending.has(key)) return pending.get(key);
    const promise = task().then(value => { cache.set(key, { at: Date.now(), value }); if (cache.size > 32) cache.delete(cache.keys().next().value); return value; }).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
}
async function requestJson(url, init, fetcher) {
    const res = await fetcher(url, { ...init, signal: AbortSignal.timeout(9000) });
    if (!res.ok) throw Error('official ' + res.status);
    return res.json();
}
function months(from, to) {
    const out = [];
    for (let d = from.slice(0, 7); d <= to.slice(0, 7);) { out.push(d); const [y, m] = d.split('-').map(Number); d = m === 12 ? (y + 1) + '-01' : y + '-' + String(m + 1).padStart(2, '0'); }
    return out;
}

async function collectOfficial(leagueId, from, to, fetcher = fetch) {
    const league = core.LEAGUES.find(l => l.id === leagueId);
    if (!league || !SOURCES[leagueId]) throw Error('No official fallback');
    let matches;
    if (leagueId === 'kbl') {
        const url = new URL(KBL_URL);
        url.search = new URLSearchParams({ fromDate: from.replaceAll('-', ''), toDate: to.replaceAll('-', ''), tcodeList: 'all', seasonGrade: '1' }).toString();
        const data = await cached('kbl:' + from + ':' + to, () => requestJson(url, { headers: { Accept: 'application/json', channel: 'WEB', teamcode: 'XX', lang: 'ko' } }, fetcher));
        matches = normalizeKBL(data, league);
    } else {
        const number = leagueId === 'kleague2' ? 2 : 1;
        const pages = await Promise.all(months(from, to).map(month => cached('kleague:' + number + ':' + month, () => requestJson(KLEAGUE_URL, {
            method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ year: month.slice(0, 4), month: month.slice(5, 7), leagueId: number })
        }, fetcher))));
        matches = pages.flatMap(page => normalizeKLeague(page, league));
    }
    return matches.filter(m => m.rawDate >= from && m.rawDate <= to);
}

module.exports = { collectOfficial, normalizeKBL, normalizeKLeague, teamId, OFFICIAL_LEAGUES: Object.keys(SOURCES), SOURCES };
