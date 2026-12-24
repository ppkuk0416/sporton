/* SPORTON score center. Runs after app.js and before DOMContentLoaded. */
(function () {
    'use strict';
    const C = window.SportonCore;
    const config = window.SPORTON_CONFIG || {};
    const icon = path => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+path+'</svg>';
    const icons = {
        previous: icon('<path d="m14 6-6 6 6 6"/>'),
        next: icon('<path d="m10 6 6 6-6 6"/>'),
        search: icon('<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>'),
        filter: icon('<path d="M4 7h9m4 0h3M4 17h3m4 0h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
        refresh: icon('<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 6.1A8 8 0 0 1 19.7 12M4.3 12A8 8 0 0 0 17.9 17.9"/>'),
        heart: icon('<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/>'),
        star: icon('<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z"/>'),
        calendar: icon('<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 11h18"/>'),
        trophy: icon('<path d="M8 4h8v5a4 4 0 0 1-8 0V4Zm0 2H5a3 3 0 0 0 3 4m8-4h3a3 3 0 0 1-3 4m-4 3v4m-4 3h8m-6 0 .5-3h3l.5 3"/>')
    };
    const MAJOR = C.MAJOR_LEAGUE;
    const leagueName = id => id === MAJOR ? '주요 리그' : C.LEAGUES.find(l => l.id === id)?.name || id;
    function majorBadge() {
        const badge = document.createElement('span'); badge.className = 'score-major-badge'; badge.innerHTML = icons.trophy;
        const label = document.createElement('span'); label.textContent = '주요'; badge.append(label); return badge;
    }
    // A final result does not change, so an old fetch time is not a freshness problem for it.
    const FINAL = new Set(['finished', 'cancelled', 'postponed']);
    const settled = (feed, date) => feed.matches?.length ? feed.matches.every(m => FINAL.has(m.status)) : date < C.kstDate();
    const DAY_MS = 86400000, MEMO_MS = 4000;
    const apiBase = (config.domesticApiBase || '').replace(/\/$/, '');
    const memo = new Map(), pending = new Map();
    const matchKey = m => m.leagueId + ':' + m.id;
    const provider = m => m.source || (m.region === 'kr' ? '네이버 스포츠' : 'ESPN');
    // Feeds keep the provider's English; overseas teams and live clocks are shown in Korean.
    const localized = m => m.region === 'world' ? { ...m, homeTeam: KoreanNames.translateTeam(m.homeTeam), awayTeam: KoreanNames.translateTeam(m.awayTeam), time: C.koreanClock(m.time, m.sport) } : m;
    const el = (tag, text, cls) => { const node = document.createElement(tag); if (text != null) node.textContent = text; if (cls) node.className = cls; return node; };
    const clock = date => new Date(date).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const dayLabel = (date, options) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', ...options }).format(new Date(date));
    // Freshness compares provider timestamps with "now". Visitors' clocks drift (a PC 30s fast made every
    // live match look stale), so each response tells us the server's time and we keep the difference.
    let clockOffset = 0, apiClock = false;
    const localTime = value => { const t = Date.parse(value); return Number.isFinite(t) ? new Date(t + clockOffset).toISOString() : value; };
    function learnClock(url, res, data, started) {
        // API bodies carry generatedAt (response time). Same-origin files only expose the HTTP Date
        // header, which a CDN may have cached, so it is used until the API has answered once.
        const sameOrigin = url.startsWith('/');
        if (sameOrigin && apiClock) return;
        const server = Date.parse(sameOrigin ? res.headers.get('date') : data?.generatedAt);
        const offset = Date.now() - (performance.now() - started) / 2 - server;
        if (!Number.isFinite(offset) || Math.abs(offset) > 365 * DAY_MS) return;
        clockOffset = offset; apiClock ||= !sameOrigin;
    }
    async function json(url) {
        const started = performance.now(); let res;
        try {
            res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            learnClock(url, res, data, started);
            window.SportonDiagnostics?.record(url, performance.now() - started, true, data, res.status);
            return data;
        } catch (error) {
            window.SportonDiagnostics?.record(url, performance.now() - started, false, null, res?.status);
            throw error;
        }
    }
    // Remembers a result for a few seconds and shares one request between concurrent callers.
    function once(key, task) {
        const old = memo.get(key);
        if (old && Date.now() - old.at < MEMO_MS) return Promise.resolve(old.value);
        if (!pending.has(key)) pending.set(key, task(old?.value).finally(() => pending.delete(key)));
        return pending.get(key);
    }
    async function scoreFile(url, date) {
        const data = await json(url);
        if (data?.version !== 1 || data.from !== date || !Array.isArray(data.feeds)) throw new Error('점수 데이터 형식 오류');
        return data;
    }
    const snapshot = (target, date) => once('snapshot:' + target + ':' + date, async () => {
        const value = await scoreFile('/data/' + (target === 'kr' ? 'domestic' : 'overseas') + '/' + date + '.json', date);
        memo.set('snapshot:' + target + ':' + date, { at: Date.now(), value });
        return value;
    });
    // One league out of a response, or null when the provider had nothing usable for it.
    function readFeed(league, data, date, mode) {
        const feed = data.feeds.find(f => f.leagueId === league.id);
        if (!feed || feed.state === 'error' || !Array.isArray(feed.matches) || !Number.isFinite(Date.parse(feed.fetchedAt))) return null;
        const fetchedAt = localTime(feed.fetchedAt), maxAge = mode === 'snapshot' ? 600000 : 45000;
        return { ...league, mode, fetchedAt, state: feed.state === 'stale' || Date.now() - Date.parse(fetchedAt) > maxAge ? 'stale' : 'ok',
            matches: feed.matches.filter(m => m.leagueId === league.id && m.rawDate === date).map(localized) };
    }
    const Scores = {
        // One region: live API first, collected snapshot second, last good copy (marked stale) third.
        async source(target, date, sport = 'all') {
            const wanted = l => sport === 'all' || l.sport === sport;
            // The domestic API has no sport filter, so its response is shared by every sport tab.
            const leagues = C.LEAGUES.filter(l => l.region === target && (target === 'kr' || wanted(l)));
            const key = target + ':' + date + ':' + (target === 'kr' ? 'all' : sport);
            const feeds = await once(key, async previous => {
                let data = { feeds: [] }, mode = 'poll';
                try { data = await scoreFile(apiBase + (target === 'kr' ? '/api/domestic?from=' + date + '&to=' + date : '/api/overseas?date=' + date + '&sport=' + encodeURIComponent(sport)), date); }
                catch { mode = 'snapshot'; try { data = await snapshot(target, date); } catch {} }
                const value = leagues.map(l => {
                    const last = previous?.find(f => f.id === l.id && f.state !== 'error');
                    return readFeed(l, data, date, mode) || (last ? { ...last, state: 'stale' } : { ...l, mode, state: 'error', matches: [] });
                });
                memo.set(key, { at: Date.now(), value });
                return value;
            });
            return feeds.filter(wanted);
        },
        async load(date, region, sport, onProgress) {
            const targets = region === 'all' ? ['kr', 'world'] : [region];
            return (await Promise.all(targets.map(async target => { const feeds = await this.source(target, date, sport); onProgress(feeds); return feeds; }))).flat();
        },
        invalidate() { for (const entry of memo.values()) entry.at = 0; }
    };

    const setPressed = (button, active) => { button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active)); };
    // Scrolls a horizontal strip only; scrollIntoView would also move the page vertically.
    function centerIn(host, item) {
        const a = item?.getBoundingClientRect(), h = host.getBoundingClientRect();
        if (a && h.width) host.scrollLeft += a.left - h.left - (h.width - a.width) / 2;
    }

    // Polling replaces changed rows. Keyboard focus moves to the same control of the new row, once
    // the watchboard has added its pin button (it wraps render, hence the microtask).
    function keepRowFocus(container) {
        const focused = document.activeElement, row = focused?.closest?.('.score-row');
        if (!row || !container.contains(row)) return;
        const key = matchKey(row._match), control = '.' + focused.classList[0];
        queueMicrotask(() => { if (!focused.isConnected) Center.rows.get(key)?.node.querySelector(control)?.focus({ preventScroll: true }); });
    }

    const Center = {
        date: C.kstDate(), today: C.kstDate(), region: 'all', status: 'all', query: '', feeds: [], sequence: 0,
        favorites: new Set(), favoriteTeams: new Map(), busy: false, lastDate: '', leagueId: '', activeTeam: '',
        rows: new Map(), groups: new Map(), sections: new Map(), sourceAt: {}, sourceBusy: {},
        init() {
            try { this.favorites = new Set(JSON.parse(localStorage.getItem('sporton_match_favorites') || '[]')); } catch {}
            try { this.favoriteTeams = new Map(JSON.parse(localStorage.getItem('sporton_favorite_teams') || '[]').filter(x => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1]?.name === 'string')); } catch {}
            const params = new URLSearchParams(location.search);
            let prefs = {}; try { const saved=JSON.parse(localStorage.getItem('sporton_score_preferences') || '{}'); prefs=saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:{}; } catch {}
            if (['kr','world','all'].includes(prefs.region)) this.region = prefs.region;
            const sport = params.get('sport') || prefs.sport;
            if (['all', ...C.LEAGUES.map(l => l.sport)].includes(sport)) app.currentSport = sport;
            if (C.validDate(params.get('date'))) this.date = params.get('date');
            if (['kr', 'world', 'all'].includes(params.get('region'))) this.region = params.get('region');
            this.query = (params.get('q') || '').slice(0,80);
            if (['all','live','upcoming','finished','favorites','myteams'].includes(params.get('status'))) this.status=params.get('status');
            const initialLeague=C.LEAGUES.find(l=>l.id===params.get('league'));
            if(initialLeague){this.leagueId=initialLeague.id;this.region=initialLeague.region;app.currentSport=initialLeague.sport;}
            else if(params.get('league')===MAJOR){this.leagueId=MAJOR;this.region='world';app.currentSport='soccer';}
            if(this.favoriteTeams.has(params.get('team')))this.activeTeam=params.get('team');
            const toolbar = document.getElementById('scoreToolbar');
            if (!toolbar) return;
            toolbar.innerHTML = `
                <div class="score-date-row">
                    <button class="score-icon-button" id="scorePrev" aria-label="전날 경기">${icons.previous}</button>
                    <label class="score-date-label">${icons.calendar}<input type="date" id="scoreDate" aria-label="경기 날짜 선택" value="${this.date}"></label>
                    <button class="score-icon-button" id="scoreNext" aria-label="다음날 경기">${icons.next}</button>
                    <button class="score-chip" id="scoreToday">오늘</button>
                    <span class="score-timezone" title="모든 경기 시간은 한국 시간">KST</span>
                </div>
                <label class="score-search">${icons.search}<input type="search" id="scoreSearch" placeholder="팀 또는 리그 검색" aria-label="팀 또는 리그 검색" maxlength="80"></label>
                <div id="scoreFavoriteTeams" class="score-favorite-teams" role="group" aria-label="저장한 관심 팀"></div>
                <div class="score-filter-row">
                    <div class="score-status-tabs" role="group" aria-label="경기 상태">
                        <button class="score-chip active" data-status="all">전체</button>
                        <button class="score-chip" data-status="live"><span class="score-live-dot" aria-hidden="true"></span>진행 중</button>
                        <button class="score-chip" data-status="upcoming">예정</button>
                        <button class="score-chip" data-status="finished">종료</button>
                        <button class="score-chip" data-status="favorites">${icons.star}관심 경기</button>
                        <button class="score-chip" data-status="myteams">${icons.heart}내 팀</button>
                    </div>
                </div>
                <details class="score-extra-filters">
                    <summary aria-label="리그·지역 필터">${icons.filter}<span class="score-filter-label">필터</span></summary>
                    <div class="score-extra-content"><div class="score-region-tabs" role="group" aria-label="경기 지역">
                        <button class="score-chip" data-region="kr">국내</button>
                        <button class="score-chip" data-region="world">해외</button>
                        <button class="score-chip" data-region="all">전체</button>
                    </div></div>
                </details>
                <div class="score-results-tools"><span id="scoreResultCount" aria-live="polite"></span><button id="scoreRefresh" class="score-chip" aria-label="경기 새로고침">${icons.refresh}<span class="score-refresh-label">새로고침</span></button></div>
                <div id="scoreActiveFilters" class="score-active-filters" role="group" aria-label="적용된 필터" hidden></div>`;
            document.getElementById('scoreDateControls').append(toolbar.querySelector('.score-date-row'));
            document.getElementById('scoreSearch').value = this.query;
            document.getElementById('scoreDate').addEventListener('change', e => this.selectDate(e.target.value));
            document.getElementById('scorePrev').addEventListener('click', () => this.selectDate(C.shiftDate(this.date, -1)));
            document.getElementById('scoreNext').addEventListener('click', () => this.selectDate(C.shiftDate(this.date, 1)));
            document.getElementById('scoreToday').addEventListener('click', () => this.selectDate(C.kstDate()));
            toolbar.querySelectorAll('[data-region]').forEach(b => b.addEventListener('click', () => {
                this.region = b.dataset.region; this.leagueId = ''; this.activeTeam = ''; this.saveLocation(); this.load();
            }));
            document.getElementById('scoreLeagueChips')?.addEventListener('click', event => {
                const chip = event.target.closest('[data-league]'); if (chip) this.selectLeague(chip.dataset.league);
            });
            toolbar.querySelectorAll('[data-status]').forEach(b => b.addEventListener('click', () => {
                this.status = b.dataset.status; if(this.status!=='myteams')this.activeTeam=''; this.saveLocation(); this.render();
            }));
            document.getElementById('scoreSearch').addEventListener('input', e => { this.query = e.target.value; this.render(); this.saveLocation(); });
            document.getElementById('scoreDateStrip').addEventListener('click', event => { const button=event.target.closest('[data-score-date]');if(button)this.selectDate(button.dataset.scoreDate); });
            document.getElementById('scoreRetry').addEventListener('click', () => this.load(true));
            document.getElementById('scoreRefresh').addEventListener('click', () => this.load(true));
            document.querySelectorAll('[data-score-nav]').forEach(b => b.addEventListener('click', () => {
                const action = b.dataset.scoreNav;
                this.date = C.kstDate(); document.getElementById('scoreDate').value = this.date;
                this.status = action === 'live' ? 'live' : action === 'myteams' ? 'myteams' : 'all';
                this.leagueId = ''; this.activeTeam = ''; this.query = ''; document.getElementById('scoreSearch').value = '';
                if (action === 'myteams' || action === 'live') { this.region = 'all'; app.currentSport = 'all'; }
                if (app.currentView !== 'home') app.switchView('home'); else this.load();
                this.saveLocation();
                if (action === 'date') { const input=document.getElementById('scoreDate'); document.getElementById('scoreDateControls').scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'}); input.focus({preventScroll:true}); try { input.showPicker(); } catch {} }
            }));
            document.addEventListener('visibilitychange', () => {
                if (document.hidden || app.currentView !== 'home') return;
                // A tab left open overnight on "today" comes back to the new today.
                if (this.date === this.today && this.today !== C.kstDate()) this.selectDate(C.kstDate()); else this.load();
            });
            window.addEventListener('online', () => this.load(true));
            window.addEventListener('offline', () => this.render());
            window.SportonAstryx?.mount(this,C,app);
            this.render();
        },
        // One entry point for chips, the Astryx selector and filter tokens.
        // '' keeps the selected sport; 'major' is the European top-league group.
        selectLeague(id) {
            const league = C.LEAGUES.find(l => l.id === id);
            this.activeTeam = '';
            if (id === MAJOR) { this.leagueId = MAJOR; this.region = 'world'; app.filterSport('soccer'); }
            else if (league) { this.leagueId = league.id; this.region = league.region; app.filterSport(league.sport); }
            else { this.leagueId = ''; this.region = 'all'; app.filterSport(app.currentSport); }
        },
        renderLeagueChips() {
            const host = document.getElementById('scoreLeagueChips'); if (!host) return;
            const sport = app.currentSport;
            const ids = sport === 'all' ? [MAJOR, ...C.MAJOR_LEAGUE_IDS, 'kbo', 'kleague', 'kbl', 'nba', 'mlb']
                : C.LEAGUES.filter(l => l.sport === sport).map(l => l.id).sort((a, b) => C.MAJOR_LEAGUE_IDS.includes(b) - C.MAJOR_LEAGUE_IDS.includes(a));
            if (sport === 'soccer') ids.unshift(MAJOR);
            const items = [['', sport === 'all' ? '전체' : '전체 ' + (ApiService.sportConfig[sport]?.name || '')], ...ids.map(id => [id, leagueName(id)])];
            const key = JSON.stringify([items, this.leagueId]);
            if (host.dataset.key === key) return;
            host.dataset.key = key; host.replaceChildren();
            for (const [id, label] of items) {
                const chip = document.createElement('button'); chip.type = 'button'; chip.className = 'score-chip score-league-chip' + (id === MAJOR ? ' is-major-group' : '');
                chip.dataset.league = id; setPressed(chip, this.leagueId === id);
                if (id === MAJOR) chip.append(majorBadge().firstChild);
                chip.append(document.createTextNode(label)); host.append(chip);
            }
            centerIn(host, host.querySelector('.active'));
        },
        renderFavoriteTeams() {
            const host = document.getElementById('scoreFavoriteTeams'), seen = this.feeds.flatMap(f => f.matches);
            const teams = [...this.favoriteTeams].map(([key, team]) => {
                const leagueId = team.leagueId || key.split(':')[0], match = !team.logoUrl && seen.find(m => [C.teamKey(m, 'home'), C.teamKey(m, 'away')].includes(key));
                return { key, name: team.name, leagueId, logoUrl: team.logoUrl || (match ? window.SportonTeamLogos.url(match, C.teamKey(match, 'home') === key ? 'home' : 'away') : '') };
            });
            const signature = JSON.stringify([teams, this.activeTeam]);
            if (host.dataset.key === signature) return;
            host.dataset.key = signature; host.replaceChildren();
            for (const { key, name, leagueId, logoUrl } of teams) {
                const chip = el('button', null, 'score-chip score-team-filter'); chip.type = 'button';
                chip.append(window.SportonTeamLogos.create({ homeTeam: name, homeLogoUrl: logoUrl, leagueId, region: C.LEAGUES.find(l => l.id === leagueId)?.region, homeTeamId: key.slice(leagueId.length + 1) }, 'home'), name);
                chip.setAttribute('aria-label', name + ' 경기 보기'); setPressed(chip, this.activeTeam === key);
                chip.addEventListener('click', () => { this.query = ''; document.getElementById('scoreSearch').value = ''; this.activeTeam = key; this.status = 'myteams'; this.region = 'all'; this.leagueId = ''; app.filterSport('all'); });
                host.append(chip);
            }
        },
        selectDate(date) {
            if (!C.validDate(date)) return;
            this.date=date;document.getElementById('scoreDate').value=date;this.saveLocation();this.load();
        },
        renderDates() {
            const host = document.getElementById('scoreDateStrip'), today = C.kstDate(), key = this.date + '|' + today;
            this.today = today;
            if (host.dataset.key === key) return;
            host.dataset.key = key; host.replaceChildren();
            document.getElementById('scoreDateTitle').textContent = dayLabel(this.date + 'T12:00:00+09:00', { month: 'long', day: 'numeric' }) + ' 경기';
            for (let offset = -3; offset <= 3; offset++) {
                const date = C.shiftDate(this.date, offset), noon = date + 'T12:00:00+09:00', selected = date === this.date;
                const button = el('button', null, 'score-day' + (selected ? ' is-selected' : ''));
                button.type = 'button'; button.dataset.scoreDate = date;
                button.setAttribute('aria-pressed', String(selected));
                button.setAttribute('aria-label', dayLabel(noon, { month: 'long', day: 'numeric', weekday: 'long' }) + (date === today ? ' 오늘' : ''));
                if (date === today) button.setAttribute('aria-current', 'date');
                button.append(el('span', date === today ? '오늘' : dayLabel(noon, { weekday: 'short' })), el('b', String(Number(date.slice(-2)))));
                host.append(button);
            }
            centerIn(host, host.querySelector('.is-selected'));
        },
        saveLocation() {
            const url = new URL(location.href);
            url.searchParams.set('date', this.date); url.searchParams.set('region', this.region);
            url.searchParams.set('sport', app.currentSport);
            for(const [key,value] of [['status',this.status==='all'?'':this.status],['league',this.leagueId],['team',this.activeTeam]]){if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);}
            if (this.query) url.searchParams.set('q', this.query); else url.searchParams.delete('q');
            history.replaceState(history.state, '', url);
            // A league shortcut implies its region and sport; those are not the visitor's own preference.
            if (!this.leagueId) try { localStorage.setItem('sporton_score_preferences', JSON.stringify({region:this.region,sport:app.currentSport})); } catch {}
        },
        clearFilter(key) {
            if (key === 'all') this.date = C.kstDate();
            if (key === 'all' || key === 'scope') { this.region = 'all'; app.currentSport = 'all'; this.leagueId = ''; this.activeTeam = ''; }
            if (key === 'region' || key === 'league') { this.region = 'all'; this.leagueId = ''; }
            if (key === 'sport') app.currentSport = 'all';
            if (key === 'all' || key === 'status') { this.status = 'all'; this.activeTeam = ''; }
            if (key === 'team') this.activeTeam = '';
            if (key === 'all' || key === 'query') this.query = '';
            document.getElementById('scoreDate').value = this.date; document.getElementById('scoreSearch').value = this.query;
            this.saveLocation(); this.load();
        },
        showFilters(count) {
            const items = [];
            // The league token stands for its region and sport too, so clearing it leaves nothing hidden behind.
            if (this.leagueId) items.push(['league', leagueName(this.leagueId)]);
            else if (this.region !== 'all') items.push(['region', this.region === 'kr' ? '국내' : '해외']);
            if (!this.leagueId && app.currentSport !== 'all') items.push(['sport', ApiService.sportConfig[app.currentSport]?.name || app.currentSport]);
            if (this.status !== 'all') items.push(['status', { live: '진행 중', upcoming: '예정', finished: '종료', favorites: '관심 경기', myteams: '내 팀' }[this.status]]);
            if (this.activeTeam) items.push(['team', this.favoriteTeams.get(this.activeTeam)?.name || '선택한 팀']);
            if (this.query) items.push(['query', '검색: ' + this.query]);
            const bar = document.getElementById('scoreActiveFilters'), signature = JSON.stringify(items);
            if (signature !== this.filterSignature) {
                this.filterSignature = signature; bar.hidden = !items.length; bar.replaceChildren();
                for (const [key, label] of items) {
                    const token = el('button', label + ' ×', 'score-chip score-filter-token');
                    token.type = 'button'; token.dataset.clearFilter = key; token.setAttribute('aria-label', label + ' 필터 해제');
                    token.onclick = () => this.clearFilter(key); bar.append(token);
                }
                if (items.length) bar.append(this.resetButton());
            }
            const result = document.getElementById('scoreResultCount'), text = this.busy && !count ? '경기 확인 중' : (items.length ? '필터 적용 · ' : '') + count + '경기';
            if (result.textContent !== text) result.textContent = text;
            if (window.SportonAstryx?.sync) return;
            const refresh = document.getElementById('scoreRefresh');
            refresh.disabled = this.busy; refresh.querySelector('.score-refresh-label').textContent = this.busy ? '조회 중' : '새로고침';
            refresh.setAttribute('aria-label', this.busy ? '경기 조회 중' : '경기 새로고침');
        },
        resetButton() {
            const reset = el('button', '오늘 전체 경기', 'score-chip');
            reset.type = 'button'; reset.dataset.clearFilter = 'all'; reset.onclick = () => this.clearFilter('all');
            return reset;
        },
        toggleTeam(match, side) {
            const key = C.teamKey(match, side);
            this.favoriteTeams.has(key) ? this.favoriteTeams.delete(key) : this.favoriteTeams.set(key,{name:match[side+'Team'],leagueId:match.leagueId,logoUrl:window.SportonTeamLogos.url(match,side)});
            try { localStorage.setItem('sporton_favorite_teams',JSON.stringify([...this.favoriteTeams])); } catch {}
            this.render();
        },
        // First paint from the collected files while the live API answers.
        preview(date, region, sport, token) {
            for (const target of region === 'all' ? ['kr', 'world'] : [region]) snapshot(target, date).then(data => {
                if (token !== this.sequence) return;
                const present = this.lastDate === date ? this.feeds.filter(f => f.state !== 'error') : [], ids = new Set(present.map(f => f.id));
                const previews = C.LEAGUES.filter(l => l.region === target && (sport === 'all' || l.sport === sport) && !ids.has(l.id)).map(l => readFeed(l, data, date, 'snapshot')).filter(Boolean);
                if (previews.length) this.merge(date, previews);
            }).catch(() => {});
        },
        // Region/sport actually fetched: pinned matches outside the filter widen it to everything.
        scope(date, region, sport) {
            const pinLeagues=(window.SportonWatchboard?.getPins?.()||[]).filter(p=>p.rawDate===date).map(p=>C.LEAGUES.find(l=>l.id===p.leagueId)).filter(Boolean);
            const includePins=pinLeagues.some(l=>(region!=='all'&&l.region!==region)||(sport!=='all'&&l.sport!==sport));
            return includePins ? { region: 'all', sport: 'all' } : { region, sport };
        },
        // Replaces the given leagues; a failed one keeps its last good copy, marked stale.
        merge(date, feeds) {
            const current = this.lastDate === date ? this.feeds : [], ids = new Set(feeds.map(f => f.id));
            this.feeds = [...current.filter(f => !ids.has(f.id)), ...feeds.map(f => {
                const previous = f.state === 'error' && current.find(p => p.id === f.id && p.state !== 'error');
                return previous ? { ...previous, state: 'stale' } : f;
            })];
            this.lastDate = date; this.render();
        },
        async load(force = false) {
            const token = ++this.sequence, now = Date.now(), date = this.date, region = this.region, sport = app.currentSport;
            this.sourceAt = { kr: now, world: now };
            if (force) Scores.invalidate();
            this.busy = true; this.render();
            if (this.lastDate !== date || !this.feeds.length) this.preview(date, region, sport, token);
            const scope = this.scope(date, region, sport);
            const feeds = await Scores.load(date, scope.region, scope.sport, partial => { if (token === this.sequence) this.merge(date, partial); });
            if (token !== this.sequence) return;
            // Drop leagues outside the new scope.
            const ids = new Set(feeds.map(f => f.id)); this.feeds = this.feeds.filter(f => ids.has(f.id));
            this.busy = false; this.render();
        },
        async refreshSource(target) {
            const date = this.date, token = this.sequence, scope = this.scope(date, this.region, app.currentSport);
            if (this.sourceBusy[target] || (scope.region !== 'all' && scope.region !== target)) return;
            if (!C.LEAGUES.some(l => l.region === target && (scope.sport === 'all' || l.sport === scope.sport))) return;
            this.sourceBusy[target] = true; this.sourceAt[target] = Date.now();
            try {
                const feeds = await Scores.source(target, date, scope.sport);
                // A full load or filter change started meanwhile owns the list.
                if (token === this.sequence) this.merge(date, feeds);
            } finally { this.sourceBusy[target] = false; }
        },
        // Each source keeps its own cadence: live 5s, otherwise 10s, 30s while on the fallback snapshot.
        refreshDue() {
            if (this.lastDate !== this.date) return;
            for (const target of ['kr', 'world']) {
                const feeds = this.feeds.filter(f => f.region === target);
                const live = feeds.some(f => f.mode === 'poll' && f.matches.some(m => m.status === 'live'));
                const fallback = feeds.length > 0 && feeds.every(f => f.mode === 'snapshot' || f.state === 'error');
                if (Date.now() - (this.sourceAt[target] || 0) >= (live ? 5000 : fallback ? 30000 : 10000)) this.refreshSource(target);
            }
        },
        render() {
            const container = document.getElementById('homeGamesContainer');
            if (!container || !document.getElementById('scoreDate')) return;
            keepRowFocus(container);
            this.renderDates();
            window.SportonAstryx?.sync?.();
            const feeds = this.lastDate === this.date ? this.feeds.filter(l =>
                (this.region === 'all' || l.region === this.region) &&
                (app.currentSport === 'all' || l.sport === app.currentSport)).map(f => ({...f,state:C.feedState(f)})) : [];
            document.querySelectorAll('.sport-tab').forEach(b => setPressed(b, b.dataset.sport === app.currentSport));
            document.querySelectorAll('[data-region]').forEach(b => setPressed(b, b.dataset.region === this.region));
            document.querySelectorAll('[data-status]').forEach(b => setPressed(b, b.dataset.status === this.status));
            this.renderLeagueChips();
            this.renderFavoriteTeams();
            app.syncNav();
            const matches = feeds.flatMap(f => f.matches.map(m => ({ ...m, feedState: f.state, mode: f.mode, fetchedAt: f.fetchedAt })));
            const filtered = C.filterMatches(matches, { date: this.date, region: this.region, sport: app.currentSport, status: this.status, query: this.query, favorites: this.favorites, favoriteTeams:new Set(this.favoriteTeams.keys()),leagueId:this.leagueId,team:this.activeTeam });
            this.showFilters(filtered.length);
            this.freshnessKey = this.feeds.map(f=>C.feedState(f)).join(',');
            const live = matches.filter(m => m.status === 'live' && m.feedState === 'ok' && m.mode === 'poll').length;
            document.getElementById('scoreTotal').textContent = matches.length;
            document.getElementById('scoreLive').textContent = live;
            document.getElementById('scoreUpcoming').textContent = matches.filter(m => m.status === 'upcoming').length;
            const issues = feeds.filter(f => f.state === 'error' || (f.state === 'stale' && !settled(f, this.date)));
            const final = feeds.length > 0 && feeds.every(f => f.state !== 'error' && settled(f, this.date));
            const snapshots = feeds.some(f => f.mode === 'snapshot');
            const retry = document.getElementById('scoreRetry');
            document.getElementById('scoreNotice').hidden = navigator.onLine;
            retry.disabled = this.busy; retry.textContent = this.busy ? '조회 중' : '새로고침';
            container.setAttribute('aria-busy', String(this.busy));
            const healthy = feeds.some(f => f.state === 'ok' || (f.state === 'stale' && settled(f, this.date))), status = document.getElementById('apiStatus');
            status.classList.toggle('connected', healthy);
            status.querySelector('.status-text').textContent = healthy ? '데이터 연결' : this.busy ? '조회 중' : '연결 확인';
            const unavailable = !feeds.length || issues.length === feeds.length;
            document.getElementById('scoreSourceStatus').textContent = this.busy ? '데이터 확인 중…' : unavailable ? '데이터 연결 확인 필요' : issues.length ? '일부 공급 연결 지연' : final ? '종료된 경기 결과' : snapshots ? '마지막 확인 점수 · 새로고침 필요' : live ? '진행 경기 5초마다 확인' : '10초마다 데이터 확인';
            if (!filtered.length) {
                const emptyKey = JSON.stringify([this.busy, unavailable, this.query, this.status, this.favoriteTeams.size, this.filterSignature]);
                if (this.emptyKey === emptyKey && container.querySelector('.score-empty')) return;
                this.emptyKey = emptyKey;
                const empty = el('div', null, 'score-empty');
                empty.append(el('strong', this.busy ? '경기를 불러오고 있습니다' : unavailable ? '경기 데이터를 확인할 수 없습니다' : this.query || this.status !== 'all' ? '조건에 맞는 경기가 없습니다' : '이 날짜에 등록된 경기가 없습니다'),
                    el('p', this.busy ? '국내·해외 공급 데이터를 확인하고 있어요.' : unavailable ? '점수 제공처가 응답하지 않습니다. 잠시 뒤 새로고침하거나 다른 종목을 확인해 주세요.' : this.status === 'myteams' && !this.favoriteTeams.size ? '경기 상세의 ‘관심 팀’ 버튼으로 팀을 등록하면 여기에 모아 보여드립니다.' : '다른 날짜나 종목을 선택해 보세요.'));
                if (!document.getElementById('scoreActiveFilters').hidden) empty.append(this.resetButton());
                container.replaceChildren(empty); return;
            }
            this.emptyKey = '';
            const sections = C.majorSections(filtered, this.leagueId);
            const visibleSections = [], visibleRows = new Set(), visibleGroups = new Set();
            for (const part of sections) {
                let section = this.sections.get(part.id);
                if (!section) {
                    const node = document.createElement('section'); node.className = 'score-section' + (part.id === 'major' ? ' is-major' : '');
                    const heading = document.createElement('h2'); heading.className = 'score-section-heading';
                    const body = document.createElement('div'); body.className = 'score-section-body';
                    node.append(heading, body); section = { node, heading, body }; this.sections.set(part.id, section);
                }
                section.heading.hidden = !part.title;
                section.heading.replaceChildren(...(part.id === 'major' ? [Object.assign(document.createElement('span'), { className: 'score-section-icon', innerHTML: icons.trophy })] : []), document.createTextNode(part.title), Object.assign(document.createElement('small'), { textContent: part.matches.length + '경기' }));
                if (part.title) section.node.setAttribute('aria-label', part.title + ' ' + part.matches.length + '경기'); else section.node.removeAttribute('aria-label');
                const groupNodes = [];
                for (const slot of C.groupByStartTime(part.matches)) {
                    const id = part.id + ':' + slot.key, games = slot.matches;
                    visibleGroups.add(id);
                    let saved = this.groups.get(id);
                    if (!saved) {
                        const group = document.createElement('section'); group.className = 'score-league score-time-group'; group.dataset.startsAt = slot.startsAt === null ? 'unknown' : String(slot.startsAt);
                        const header = document.createElement('div'); header.className = 'score-league-heading';
                        const name = document.createElement('h3'); name.textContent = slot.startsAt === null ? '시간 미정' : clock(slot.startsAt).slice(0, 5);
                        const meta = document.createElement('span'), list = document.createElement('div'); list.className = 'score-time-matches'; header.append(name, meta); group.append(header, list);
                        saved = { group, header, meta, list }; this.groups.set(id, saved);
                    }
                    const { group, meta, list } = saved; meta.textContent = games.length + '경기';
                    const rowNodes = games.map(m => {
                        const key = matchKey(m), signature = JSON.stringify({ ...m, fetchedAt: undefined, favorite: this.favorites.has(m.id) });
                        visibleRows.add(key);
                        let row = this.rows.get(key);
                        if (row?.signature !== signature) { row = { signature, node: this.row(m) }; this.rows.set(key, row); }
                        row.node._match = m; return row.node;
                    });
                    if (rowNodes.length !== list.children.length || rowNodes.some((node, i) => list.children[i] !== node)) list.replaceChildren(...rowNodes);
                    groupNodes.push(group);
                }
                if (groupNodes.length !== section.body.children.length || groupNodes.some((node, i) => section.body.children[i] !== node)) section.body.replaceChildren(...groupNodes);
                visibleSections.push(section.node);
            }
            if (visibleSections.length !== container.children.length || visibleSections.some((node, i) => container.children[i] !== node)) container.replaceChildren(...visibleSections);
            for (const key of this.rows.keys()) if (!visibleRows.has(key)) this.rows.delete(key);
            for (const id of this.groups.keys()) if (!visibleGroups.has(id)) this.groups.delete(id);
        },
        row(m) {
            const live = m.status === 'live', fresh = m.feedState === 'ok' && m.mode === 'poll', final = FINAL.has(m.status);
            const row = el('div', null, 'score-row' + (live ? ' is-live' : ''));
            const star = el('button', null, 'score-star'); star.type = 'button'; star.innerHTML = icons.star;
            star.setAttribute('aria-label', m.awayTeam + ' 대 ' + m.homeTeam + ' 관심 경기'); star.setAttribute('aria-pressed', String(this.favorites.has(m.id)));
            star.addEventListener('click', () => {
                if (!this.favorites.delete(m.id)) this.favorites.add(m.id);
                try { localStorage.setItem('sporton_match_favorites', JSON.stringify([...this.favorites])); } catch {}
                this.render();
            });
            const detail = el('button', null, 'score-match-button'); detail.type = 'button';
            const state = el('span', live ? m.time || C.LABELS.live : C.LABELS[m.status], 'score-state state-' + m.status);
            if (live && !fresh) { state.classList.add('is-stale'); state.title = '마지막으로 확인한 경기 시간'; }
            const teams = el('span', null, 'score-team-pair');
            for (const side of ['away', 'home']) {
                const team = el('span', null, 'score-team'), name = el('span', m[side + 'Team']);
                // Rows list the away team first (left, or top on mobile), so the home side is labelled.
                if (side === 'home') name.append(el('span', '홈', 'score-home-tag'));
                team.append(window.SportonTeamLogos.create(m, side), name, el('b', m[side + 'Score'] ?? '—'));
                teams.append(team);
            }
            const source = el('span', null, 'score-row-meta'), league = el('span', leagueName(m.leagueId), 'score-row-league');
            if (C.isMajor(m)) league.append(majorBadge());
            source.append(league, el('small', final || fresh ? provider(m) : m.feedState !== 'ok' ? '갱신 지연' : '수집본'));
            const score = m.homeScore == null ? '' : ', ' + m.awayScore + ' 대 ' + m.homeScore;
            detail.setAttribute('aria-label', '원정 ' + m.awayTeam + ' 대 홈 ' + m.homeTeam + score + ', ' + state.textContent + ', 경기 상세');
            detail.append(state, teams, source); detail.addEventListener('click', () => app.showGameDetail(row._match));
            row.append(star, detail); return row;
        },
        // Back in the list, the match that was open has focus again.
        focusOpened() { if (Detail.match) this.rows.get(matchKey(Detail.match))?.node.querySelector('.score-match-button').focus({ preventScroll: true }); }
    };
    window.SportonCenter = Center;
    window.addEventListener('sporton:astryx-ready', () => { if (document.getElementById('scoreDate') && !window.SportonAstryx.sync) { window.SportonAstryx.mount(Center, C, app); Center.render(); } });
    // One clock for the list: poll what is due, and relabel feeds whose age has expired meanwhile.
    setInterval(() => {
        if (document.hidden || app.currentView !== 'home') return;
        Center.refreshDue();
        if (Center.feeds.map(f => C.feedState(f)).join(',') !== Center.freshnessKey) Center.render();
    }, 1000);
    const filterSport = app.filterSport.bind(app);
    app.filterSport = function (sport) {
        filterSport(sport);
        const league = C.LEAGUES.find(l => l.id === Center.leagueId);
        if (Center.leagueId === MAJOR ? this.currentSport !== 'soccer' : league && this.currentSport !== 'all' && league.sport !== this.currentSport) Center.leagueId = '';
        Center.saveLocation(); if (this.currentView === 'home') Center.load();
    };

    const playerName=name=>KoreanNames.translatePlayer(name);
    // Provider clocks look like 45'+2'; display them with a typographic prime.
    const minute=clock=>String(clock||'').replace(/'/g,'′');
    function renderSoccerEvents(box,data,m){
        const info=data.info;if(info){const parts=[info.venue&&(info.venue+(info.city?' ('+info.city+')':'')),info.attendance&&'관중 '+info.attendance.toLocaleString('ko-KR')+'명',info.referee&&'주심 '+playerName(info.referee)].filter(Boolean);if(parts.length)box.append(el('p',parts.join(' · '),'gd-info'));}
        const goals=data.goals||[];
        if(goals.length){
            box.append(el('h3','득점 기록'));const list=el('ol',null,'gd-goals');
            for(const g of goals){const li=el('li',null,'gd-goal');const head=el('div',null,'gd-goal-head');head.append(el('span',minute(g.clock),'gd-clock'),el('strong',playerName(g.player||'선수 미상')),el('span',g.side?m[g.side+'Team']:'','gd-goal-team'));li.append(head);
                const facts=[['유형',g.method],['상황',g.situation],['도움',g.assist&&playerName(g.assist)]].filter(([,v])=>v);
                if(facts.length){const dl=el('dl',null,'gd-goal-facts');for(const [k,v] of facts)dl.append(el('dt',k),el('dd',v));li.append(dl);}
                list.append(li);}
            box.append(list);
            if(data.goalsVerified===false)box.append(el('p','제공처의 득점 기록 수가 현재 점수와 일치하지 않습니다. 일부 득점이 아직 반영되지 않았을 수 있습니다.','score-warning'));
        } else if(m.status!=='upcoming'&&(m.homeScore>0||m.awayScore>0)&&!(data.events||[]).some(e=>e.type==='goal'||e.type==='own-goal'))box.append(el('h3','득점 기록'),el('p','제공처에서 득점자 기록을 아직 받지 못했습니다.'));
        const events=data.events||[];if(m.status==='upcoming'){box.append(el('h3','경기 타임라인'),el('p','경기 시작 전입니다.'));return;}
        box.append(el('h3','경기 타임라인'));
        if(!events.length){box.append(el('p',data.recordAvailable?'현재 제공된 득점·카드·교체 기록이 없습니다.':'제공처에서 상세 기록을 받지 못했습니다.'));return;}
        const head=el('div',null,'gd-timeline-teams');head.append(el('span',m.awayTeam),el('span',m.homeTeam));
        const list=el('ol',null,'gd-timeline');
        const label={goal:'득점','own-goal':'자책골',yellow:'경고',red:'퇴장',sub:'교체','penalty-miss':'PK 실축'};
        for(const e of events){
            const li=el('li',null,'gd-event gd-event-'+e.type),cells={away:el('div',null,'gd-event-side'),home:el('div',null,'gd-event-side')};
            const target=cells[e.side]||cells.away;const mark=el('span',null,'gd-mark gd-mark-'+e.type);mark.setAttribute('aria-hidden','true');if(e.type==='goal'||e.type==='own-goal')mark.textContent='⚽';
            const text=el('span',null,'gd-event-text');
            if(e.type==='sub'){text.append(el('span','↑ '+playerName(e.player||'선수 미상'),'gd-sub-in'),el('span','↓ '+playerName(e.playerOut||'선수 미상')+(e.injury?' (부상)':''),'gd-sub-out'));}
            else text.append(el('strong',playerName(e.player||e.text||'기록')),e.type==='goal'&&e.assist?el('small','도움 '+playerName(e.assist)):'',e.type==='own-goal'?el('small','자책골'):e.method==='페널티킥'?el('small','페널티킥'):'');
            const sr=el('span',label[e.type]+' · ','gd-sr');target.append(sr,mark,text);
            li.append(cells.away,el('span',minute(e.clock),'gd-clock'),cells.home);list.append(li);
        }
        box.append(head,list);
    }
    function renderLineups(box,data,m){
        const subs=(data.events||[]).filter(e=>e.type==='sub'),cards=(data.events||[]).filter(e=>e.type==='yellow'||e.type==='red'),goals=data.goals||[];
        box.append(el('h3','라인업'));const grid=el('div',null,'gd-lineups');
        for(const side of ['away','home']){
            const team=data.lineups.find(l=>l.side===side);const col=el('section',null,'gd-lineup');col.setAttribute('aria-label',m[side+'Team']+' 라인업');
            const title=el('div',null,'gd-lineup-title');title.append(el('strong',m[side+'Team']),team?.formation?el('span',team.formation,'gd-formation'):'');col.append(title);
            if(!team){col.append(el('p','제공된 라인업이 없습니다.'));grid.append(col);continue;}
            const row=(p,inPlay)=>{const li=el('li',null,'gd-player');li.append(el('span',p.jersey??'',"gd-jersey"),el('span',playerName(p.name),'gd-player-name'),el('span',p.position??'','gd-position'));
                const marks=el('span',null,'gd-player-marks');const n=goals.filter(g=>g.side===side&&!g.ownGoal&&g.player===p.name).length;if(n)marks.append(el('span','⚽'+(n>1?'×'+n:''),'gd-player-goal'));
                for(const c of cards.filter(c=>c.side===side&&c.player===p.name)){const s=el('span',null,'gd-mark gd-mark-'+c.type);s.setAttribute('aria-label',c.type==='red'?'퇴장':'경고');marks.append(s);}
                const sub=inPlay?subs.find(s=>s.side===side&&s.player===p.name):subs.find(s=>s.side===side&&s.playerOut===p.name);
                if(sub)marks.append(el('span',(inPlay?'↑':'↓')+minute(sub.clock),inPlay?'gd-sub-in':'gd-sub-out'));
                li.append(marks);return li;};
            const starters=el('ol',null,'gd-player-list');for(const p of team.starters)starters.append(row(p,false));col.append(el('h4','선발'),starters);
            const used=team.bench.filter(p=>p.subbedIn),rest=team.bench.filter(p=>!p.subbedIn);
            if(used.length){const list=el('ol',null,'gd-player-list');for(const p of used)list.append(row(p,true));col.append(el('h4','교체 투입'),list);}
            if(rest.length)col.append(el('p','대기: '+rest.map(p=>playerName(p.name)).join(', '),'gd-bench'));
            grid.append(col);
        }
        box.append(grid);
    }
    const table = (caption, columns, rows) => {
        const wrap = el('div', null, 'score-detail-table'), node = el('table'), head = el('tr'), body = el('tbody');
        wrap.tabIndex = 0; wrap.setAttribute('role', 'region'); wrap.setAttribute('aria-label', caption);
        for (const label of columns) { const th = el('th', label); th.scope = 'col'; head.append(th); }
        for (const [name, ...values] of rows) { const tr = el('tr'), th = el('th', name); th.scope = 'row'; tr.append(th, ...values.map(value => el('td', value ?? '—'))); body.append(tr); }
        const thead = el('thead'); thead.append(head); node.append(thead, body); wrap.append(node); return wrap;
    };
    const numeric = value => value == null || String(value).trim() === '' ? NaN : Number(value);
    function renderPeriods(box, data, m) {
        const side = name => [m[name + 'Team'], ...data.periods[name], data.periods[name + 'Total']];
        const title = m.sport === 'baseball' ? '이닝별 점수' : m.sport === 'volleyball' ? '세트별 점수' : '구간별 점수';
        box.append(el('h3', title), table(title, ['팀', ...data.periods.labels, m.sport === 'volleyball' ? '획득 세트' : '합계'], [side('away'), side('home')]));
    }
    function renderLeaders(box, data) {
        const cards = el('div', null, 'score-leaders');
        for (const [key, label] of [['PTS', '득점'], ['REB', '리바운드'], ['AST', '어시스트']]) {
            const leader = side => data.players.filter(g => g.side === side).flatMap(g => {
                const column = g.columns.findIndex(c => c === key || c === label);
                return column < 0 ? [] : g.entries.map(p => ({ name: p.name, value: p.values[column] }));
            }).filter(p => Number.isFinite(numeric(p.value))).sort((a, b) => b.value - a.value)[0];
            const cell = found => { const node = el('div', null, 'score-leader-side'); node.append(el('b', found?.value ?? '—'), el('span', found ? playerName(found.name) : '기록 없음')); return node; };
            const away = leader('away'), home = leader('home'), row = el('div', null, 'score-leader-row');
            if (!away && !home) continue;
            row.append(cell(away), el('strong', label), cell(home)); cards.append(row);
        }
        if (cards.childNodes.length) box.append(el('h3', '주요 선수'), cards);
    }
    // Score margin over game time. Provider clocks count down within each period.
    function renderFlow(box, data, m) {
        const points = [];
        for (const item of data.flow) {
            const parts = String(item.clock || '').split(':').map(Number), left = parts.length === 2 ? parts[0] * 60 + parts[1] : parts[0];
            if (![left, item.home, item.away].every(Number.isFinite) || !Number.isInteger(item.period) || item.period < 1) continue;
            const length = item.period <= 4 ? 720 : 300, start = item.period <= 4 ? (item.period - 1) * 720 : 2880 + (item.period - 5) * 300;
            if (left >= 0 && left <= length) points.push({ time: start + length - left, diff: item.away - item.home, period: item.period });
        }
        if (points.length < 2) return;
        const duration = 2880 + Math.max(0, Math.max(...points.map(p => p.period)) - 4) * 300, scale = Math.max(5, ...points.map(p => Math.abs(p.diff)));
        const shape = (tag, attributes) => { const node = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value); return node; };
        const svg = shape('svg', { viewBox: '0 0 600 180', role: 'img', 'aria-label': '경기 시간에 따른 ' + m.awayTeam + '의 점수 차' });
        svg.append(shape('line', { x1: 0, x2: 600, y1: 90, y2: 90, class: 'score-flow-axis' }),
            shape('polyline', { class: 'score-flow-line', points: points.map(p => (p.time / duration * 600).toFixed(1) + ',' + (90 - p.diff / scale * 75).toFixed(1)).join(' ') }));
        const chart = el('div', null, 'score-flow');
        chart.append(el('p', m.awayTeam + ' 우세 ↑ · ' + m.homeTeam + ' 우세 ↓'), svg, el('small', '득점 시점의 점수 차 · 제공: ESPN'));
        box.append(el('h3', '경기 흐름'), chart);
    }
    function renderStats(box, data, m) {
        const compare = el('div', null, 'score-stat-comparison'), teams = el('div', null, 'score-stat-teams');
        teams.append(el('span', m.awayTeam), el('span', m.homeTeam)); compare.append(teams);
        for (const stat of data.stats) {
            const row = el('div', null, 'score-stat-row'), head = el('div', null, 'score-stat-values'), away = numeric(stat.away), home = numeric(stat.home);
            head.append(el('strong', stat.away ?? '—'), el('span', stat.label), el('strong', stat.home ?? '—')); row.append(head);
            if (away >= 0 && home >= 0) {
                const bar = el('div', null, 'score-stat-bar');
                for (const value of [away, home]) { const part = el('span'); part.style.width = (away + home ? value / (away + home) * 100 : 0) + '%'; bar.append(part); }
                row.append(bar);
            }
            compare.append(row);
        }
        box.append(el('h3', '팀 기록 비교'), compare);
    }
    function renderPlayers(box, data, m) {
        box.append(el('h3', '선수 기록'));
        for (const group of data.players) {
            if (!['away', 'home'].includes(group.side) || !Array.isArray(group.columns) || !Array.isArray(group.entries)) continue;
            const title = m[group.side + 'Team'] + ' · ' + group.title, details = el('details', null, 'score-player-group');
            details.open = m.sport === 'soccer';
            details.append(el('summary', title), table(title, ['선수', ...group.columns], group.entries.map(p => [m.region === 'world' ? playerName(p.name) : p.name, ...(p.values || [])])));
            box.append(details);
        }
    }
    function renderScoreboard(data, m) {
        const board = document.getElementById('gameDetailScoreboard'), sides = {};
        for (const side of ['away', 'home']) {
            const home = side === 'home', name = m[side + 'Team'], team = sides[side] = el('div', null, 'gd-team');
            team.append(window.SportonTeamLogos.create(m, side), el('span', name, 'gd-team-name'), el('span', home ? '홈' : '원정', 'gd-team-side' + (home ? ' is-home' : '')));
            const scorers = m.sport === 'soccer' ? (data.goals || []).filter(g => g.side === side) : [];
            if (scorers.length) {
                const list = el('ul', null, 'gd-scorers'); list.setAttribute('aria-label', name + ' 득점');
                list.append(...scorers.map(g => el('li', playerName(g.player || '선수 미상') + ' ' + minute(g.clock) + (g.penalty ? ' (PK)' : g.ownGoal ? ' (자책)' : ''))));
                team.append(list);
            }
            const following = Center.favoriteTeams.has(C.teamKey(m, side)), follow = el('button', null, 'score-follow');
            follow.type = 'button'; follow.dataset.focusKey = 'follow-' + side; follow.innerHTML = icons.heart; follow.append('관심 팀');
            follow.setAttribute('aria-label', name + ' 관심 팀'); follow.setAttribute('aria-pressed', String(following));
            follow.addEventListener('click', () => { Center.toggleTeam(m, side); Detail.render(); });
            team.append(follow);
        }
        const middle = el('div', null, 'gd-middle'), upcoming = m.status === 'upcoming' && Number.isFinite(Date.parse(m.isoDate));
        // Before kick-off the start time is the useful number; there is no score yet.
        middle.append(el('div', upcoming ? clock(m.isoDate).slice(0, 5) : (m.awayScore ?? '—') + ' : ' + (m.homeScore ?? '—'), 'gd-score'),
            el('div', m.status === 'live' ? m.time || C.LABELS.live : upcoming ? '시작 예정' : C.LABELS[m.status], 'gd-state state-' + m.status));
        board.hidden = false; board.replaceChildren(sides.away, middle, sides.home);
    }

    async function fetchDetail(leagueId, id) {
        const data = await json(apiBase + '/api/detail?league=' + encodeURIComponent(leagueId) + '&id=' + encodeURIComponent(id));
        if (data.leagueId !== leagueId || !data.match || data.matchId !== id) throw new Error('Detail identity mismatch');
        return { ...data, match: localized(data.match), fetchedAt: localTime(data.fetchedAt) };
    }
    const Detail = {
        match: null, data: null, sequence: 0, busy: false, lastRequestAt: 0, shown: '',
        open(match, data = null) {
            Object.assign(this, { match, data, busy: false, lastRequestAt: data ? Date.now() : 0 }); this.sequence++;
            this.render();
            // Announce the new view and start keyboard users at its heading.
            document.getElementById('gameDetailTitle').focus({ preventScroll: true });
        },
        async load() {
            if (!this.match || this.busy) return;
            const token = this.sequence, match = this.match; this.lastRequestAt = Date.now();
            // Official fallback schedules carry scores only; there is no detail record to request.
            if (match.detailAvailable === false) { this.data = { state: 'ok', match, fetchedAt: match.fetchedAt, limited: true }; this.render(); return; }
            this.busy = true;
            try {
                const data = await fetchDetail(match.leagueId, String(match.providerId || match.id));
                if (token === this.sequence) this.data = data;
            } catch {
                if (token === this.sequence) this.data = this.data ? { ...this.data, state: 'stale' } : { state: 'error', match, fetchedAt: match.fetchedAt };
            }
            if (token !== this.sequence) return;
            this.busy = false; if (app.currentView === 'gameDetail') this.render();
        },
        poll() {
            if (!this.match) return;
            if (this.data && this.renderedState !== this.freshness()) this.render();
            const status = (this.data?.match || this.match).status;
            if (Date.now() - this.lastRequestAt >= (status === 'live' ? 5000 : FINAL.has(status) ? 60000 : 10000)) this.load();
        },
        freshness() { return C.feedState({ ...this.data, mode: 'poll', matches: [this.data?.match || this.match] }); },
        render() {
            const data = this.data || { match: this.match }, m = data.match, final = FINAL.has(m.status), key = matchKey(m);
            const kickoff = Number.isFinite(Date.parse(m.isoDate)) ? dayLabel(m.isoDate, { month: 'long', day: 'numeric', weekday: 'short' }) + ' ' + clock(m.isoDate).slice(0, 5) + ' (한국 시간)' : '시작 시간 미정';
            const score = m.homeScore == null ? ' vs ' : ' ' + m.awayScore + ':' + m.homeScore + ' ';
            const body = document.getElementById('gameDetailBody'), restore = this.shown === key ? keepPlace(document.getElementById('gameDetailSection')) : () => {};
            this.shown = key; this.renderedState = this.freshness();
            document.title = m.awayTeam + score + m.homeTeam + ' | SPORTON';
            document.getElementById('gameDetailTitle').textContent = m.awayTeam + ' vs ' + m.homeTeam;
            document.getElementById('gameDetailMeta').textContent = [leagueName(m.leagueId), m.round && m.round + '라운드', kickoff, m.venue].filter(Boolean).join(' · ');
            renderScoreboard(data, m);
            const box = el('div', null, 'score-detail'), actions = el('div', null, 'score-detail-actions'), refresh = el('button', '기록 새로고침', 'score-follow');
            refresh.type = 'button'; refresh.dataset.focusKey = 'refresh';
            refresh.onclick = () => { refresh.setAttribute('aria-disabled', 'true'); refresh.textContent = '조회 중'; this.load(); };
            actions.append(refresh);
            if (C.safeUrl(m.sourceUrl)) { const a = el('a', '제공처 경기 페이지 ↗'); a.href = m.sourceUrl; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.dataset.focusKey = 'source'; actions.append(a); }
            box.append(actions, el('p', '제공: ' + provider(m) + ' · 마지막 수집 ' + (data.fetchedAt ? clock(data.fetchedAt) : '확인 중') + ' · ' + (final ? '최종 결과' : (m.status === 'live' ? '5초' : '10초') + '마다 확인')));
            if (data.limited) box.append(el('p', provider(m) + ' 자료로 표시 중입니다. 기본 일정과 점수만 제공되며, 득점·선수 기록은 네이버 스포츠 연결이 복구되면 표시됩니다.', 'score-warning'));
            if (!this.data) box.append(el('p', '상세 기록을 불러오고 있습니다.'));
            else {
                if (this.renderedState !== 'ok' && !final) box.append(el('p', '연결이 지연되어 마지막 기록을 표시합니다. 현재 점수와 다를 수 있습니다.', 'score-warning'));
                if (data.periods) renderPeriods(box, data, m);
                else if (['baseball', 'basketball', 'hockey'].includes(m.sport) && !data.limited) box.append(el('p', m.status === 'upcoming' ? '경기가 시작되면 제공된 구간별 기록을 표시합니다.' : '제공처에서 구간별 기록을 받지 못했습니다.'));
                if (m.sport === 'soccer' && !data.limited) renderSoccerEvents(box, data, m);
                if (m.sport === 'basketball' && data.players?.length) renderLeaders(box, data);
                if (m.sport === 'basketball' && data.flow?.length > 1) renderFlow(box, data, m);
                if (data.stats?.length) renderStats(box, data, m);
                if (!['soccer', 'basketball'].includes(m.sport) && data.events?.length) {
                    const events = el('details', null, 'score-player-group'); events.append(el('summary', '득점 장면'));
                    for (const event of data.events) events.append(el('p', [event.clock, event.side && m[event.side + 'Team'], event.text].filter(Boolean).join(' · ')));
                    box.append(events);
                }
                if (m.sport === 'soccer' && data.lineups?.length) renderLineups(box, data, m);
                if (data.players?.length) renderPlayers(box, data, m);
                if (data.recordState === 'error') box.append(el('p', '상세 기록 공급 연결이 지연되고 있습니다.', 'score-warning'));
            }
            body.replaceChildren(box); restore();
        }
    };
    // A poll rebuilds the records. Keep what the reader opened, scrolled or focused.
    function keepPlace(section) {
        const label = d => d.querySelector('summary').textContent, opened = new Map([...section.querySelectorAll('details')].map(d => [label(d), d.open]));
        const scrolled = [...section.querySelectorAll('.score-detail-table')].map(n => n.scrollLeft), active = document.activeElement;
        const focusKey = active?.dataset?.focusKey, summary = active?.tagName === 'SUMMARY' && section.contains(active) ? active.textContent : '';
        return () => {
            for (const d of section.querySelectorAll('details')) if (opened.has(label(d))) d.open = opened.get(label(d));
            section.querySelectorAll('.score-detail-table').forEach((n, i) => { n.scrollLeft = scrolled[i] || 0; });
            const target = focusKey ? section.querySelector('[data-focus-key="' + focusKey + '"]') : summary && [...section.querySelectorAll('summary')].find(n => n.textContent === summary);
            if (target) target.focus({ preventScroll: true });
        };
    }
    async function restoreDetailRoute() {
        const params = new URLSearchParams(location.search), league = params.get('matchLeague'), id = params.get('match');
        if (!C.validMatchId(league, id)) { app.switchView('home'); return; }
        const token = ++Detail.sequence; Detail.match = null;
        document.getElementById('gameDetailTitle').textContent = '경기 상세'; document.getElementById('gameDetailMeta').textContent = '';
        document.getElementById('gameDetailScoreboard').hidden = true;
        document.getElementById('gameDetailBody').textContent = '상세 기록을 확인하고 있습니다.';
        const current = () => token === Detail.sequence && app.currentView === 'gameDetail';
        try { const data = await fetchDetail(league, id); if (current()) Detail.open(data.match, data); }
        catch { if (current()) { app.switchView('home'); Animations.showToast('상세 기록을 확인하지 못해 경기 목록으로 돌아왔습니다.'); } }
    }
    const setMatchParams = match => {
        const url = new URL(location.href);
        for (const [key, value] of [['matchLeague', match?.leagueId], ['match', match && (match.providerId || match.id)]]) if (value) url.searchParams.set(key, value); else url.searchParams.delete(key);
        history.replaceState(history.state, '', url);
    };
    const switchView = app.switchView.bind(app);
    app.switchView = function (view, ...args) {
        const leaving = view !== 'gameDetail' && this.currentView === 'gameDetail';
        if (leaving) setMatchParams(null);
        switchView(view, ...args);
        if (leaving) Center.load();
    };
    app.showGameDetail = function (match) { this.switchView('gameDetail'); setMatchParams(match); Detail.open(match); Detail.load(); };
    window.addEventListener('popstate', () => { if (app.currentView === 'gameDetail') restoreDetailRoute(); });
    setInterval(() => { if (!document.hidden && app.currentView === 'gameDetail') Detail.poll(); }, 1000);
    document.addEventListener('DOMContentLoaded', () => {
        Center.init();
        const params = new URLSearchParams(location.search);
        if (params.has('matchLeague') && params.has('match')) { app.switchView('gameDetail'); restoreDetailRoute(); } else Center.load();
    });
})();
