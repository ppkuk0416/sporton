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
    const memo = new Map();
    const pending = new Map();
    const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const clock = date => new Date(date).toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    // Freshness compares provider timestamps with "now". Visitors' clocks drift (a PC 30s fast made every
    // live match look stale), so each response tells us the server's time and we keep the difference.
    let clockOffset = 0;
    const localTime = value => { const t = Date.parse(value); return Number.isFinite(t) ? new Date(t + clockOffset).toISOString() : value; };
    function learnClock(url, res, data, started) {
        // API bodies carry generatedAt (response time); same-origin files expose the HTTP Date header.
        // Snapshot bodies' generatedAt is the collection time, so it is not used for them.
        const server = url.startsWith('/') ? Date.parse(res.headers.get('date')) : Date.parse(data?.generatedAt);
        if (!Number.isFinite(server)) return;
        const midpoint = Date.now() - (performance.now() - started) / 2;
        if (Math.abs(midpoint - server) < 365 * 86400000) clockOffset = midpoint - server;
    }
    async function json(url) {
        const started=performance.now();let res;
        try{res=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(10000)});if(!res.ok)throw new Error('HTTP '+res.status);const data=await res.json();learnClock(url,res,data,started);window.SportonDiagnostics?.record(url,performance.now()-started,true,data,res.status);return data;}
        catch(error){window.SportonDiagnostics?.record(url,performance.now()-started,false,null,res?.status);throw error;}
    }
    async function domestic(date) {
        const key = 'kr:' + date;
        const old = memo.get(key);
        if (old && Date.now() - old.at < 4000) return old.feeds;
        if (pending.has(key)) return pending.get(key);
        const promise = (async () => {
            let data, mode = 'poll';
            try {
                data = await json((config.domesticApiBase || '').replace(/\/$/, '') + '/api/domestic?from=' + date + '&to=' + date);
            } catch {
                mode = 'snapshot';
                data = await json('/data/domestic/' + date + '.json');
            }
            if (data?.version !== 1 || data.from !== date || !Array.isArray(data.feeds)) throw new Error('국내 데이터 형식 오류');
            const feeds = C.LEAGUES.filter(l => l.region === 'kr').map(l => {
                const f = data.feeds.find(f => f.leagueId === l.id);
                if (!f || f.state === 'error' || !Array.isArray(f.matches) || !Number.isFinite(Date.parse(f.fetchedAt))) {
                    const previous=old?.feeds.find(f=>f.id===l.id&&f.state!=='error');
                    return previous?{...previous,state:'stale'}:{...l,state:'error',matches:[],mode};
                }
                const fetchedAt = localTime(f.fetchedAt), age = Date.now() - Date.parse(fetchedAt);
                const state = f.state === 'error' ? 'error' : age > (mode === 'snapshot' ? 10 * 60000 : 45000) || f.state === 'stale' ? 'stale' : 'ok';
                return { ...l, state, mode, fetchedAt, matches: f.matches.filter(m => m.leagueId === l.id && m.rawDate === date) };
            });
            memo.set(key, { at: Date.now(), feeds });
            return feeds;
        })().catch(() => {
            const feeds = C.LEAGUES.filter(l => l.region === 'kr').map(l => {
                const previous = old?.feeds.find(f => f.id === l.id && f.state !== 'error');
                return previous ? { ...previous, state: 'stale' } : { ...l, state: 'error', matches: [] };
            });
            return feeds;
        }).finally(() => pending.delete(key));
        pending.set(key, promise);
        return promise;
    }
    async function worldSnapshot(date) {
        const key = 'snapshot-world:' + date;
        const old = memo.get(key);
        if (old && Date.now()-old.at < 4000) return old.data;
        if (pending.has(key)) return pending.get(key);
        const task = json('/data/overseas/' + date + '.json').then(data => {
            if (data.version !== 1 || data.from !== date || !Array.isArray(data.feeds)) throw new Error('ESPN 수집본 형식 오류');
            memo.set(key,{at:Date.now(),data});return data;
        }).finally(()=>pending.delete(key));
        pending.set(key,task);return task;
    }

    async function world(date, sport) {
        const leagues = C.LEAGUES.filter(l => l.region === 'world' && (sport === 'all' || l.sport === sport));
        const key = 'world:' + date + ':' + sport;
        const old = memo.get(key);
        if (old && Date.now() - old.at < 4000) return old.feeds;
        if (pending.has(key)) return pending.get(key);
        const task = (async () => {
            let data, mode = 'poll';
            try {
                data = await json((config.domesticApiBase || '').replace(/\/$/, '') + '/api/overseas?date=' + date + '&sport=' + encodeURIComponent(sport));
            } catch {
                mode = 'snapshot'; data = await worldSnapshot(date);
            }
            if (data?.version !== 1 || data.from !== date || !Array.isArray(data.feeds)) throw new Error('ESPN 데이터 형식 오류');
            const feeds = leagues.map(l => {
                const f = data.feeds.find(f => f.leagueId === l.id);
                const previous = old?.feeds.find(f => f.id === l.id && f.state !== 'error');
                if (!f || !Array.isArray(f.matches) || !Number.isFinite(Date.parse(f.fetchedAt)) || f.state === 'error')
                    return previous ? { ...previous, state: 'stale' } : { ...l, state: 'error', mode, matches: [] };
                const fetchedAt = localTime(f.fetchedAt), age = Date.now() - Date.parse(fetchedAt);
                const state = f.state === 'stale' || age > (mode === 'snapshot' ? 600000 : 45000) ? 'stale' : 'ok';
                const matches = f.matches.filter(m => m.rawDate === date && m.leagueId === l.id).map(m => ({ ...m, homeTeam: KoreanNames.translateTeam(m.homeTeam), awayTeam: KoreanNames.translateTeam(m.awayTeam) }));
                return { ...l, mode, state, fetchedAt, matches };
            });
            memo.set(key, { at: Date.now(), feeds }); return feeds;
        })().catch(() => leagues.map(l => {
            const previous = old?.feeds.find(f => f.id === l.id && f.state !== 'error');
            return previous ? { ...previous, state: 'stale' } : { ...l, state: 'error', matches: [] };
        })).finally(() => pending.delete(key));
        pending.set(key, task); return task;
    }
    const Scores = {
        async load(date, region = 'all', sport = 'all', onProgress) {
            const requests = [];
            if (region !== 'world') requests.push(domestic(date).then(fs => fs.filter(l => sport === 'all' || l.sport === sport)));
            if (region !== 'kr') requests.push(world(date, sport));
            return (await Promise.all(requests.map(async request => { const feeds=await request; onProgress?.(feeds); return feeds; }))).flat();
        },
        // One source on its own: a slow domestic feed must not hold back overseas scores.
        source(target, date, sport = 'all') {
            return target === 'kr' ? domestic(date).then(fs => fs.filter(l => sport === 'all' || l.sport === sport)) : world(date, sport);
        },
        invalidate() { for (const value of memo.values()) value.at = 0; }
    };

    const Center = {
        date: C.kstDate(), region: 'all', status: 'all', query: '', feeds: [], sequence: 0,
        favorites: new Set(), favoriteTeams: new Map(), busy: false, lastDate: '', leagueId: '', activeTeam: '',
        init() {
            try { this.favorites = new Set(JSON.parse(localStorage.getItem('sporton_match_favorites') || '[]')); } catch {}
            try { this.favoriteTeams = new Map(JSON.parse(localStorage.getItem('sporton_favorite_teams') || '[]').filter(x => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1]?.name === 'string')); } catch {}
            const params = new URLSearchParams(location.search);
            let prefs = {}; try { const saved=JSON.parse(localStorage.getItem('sporton_score_preferences') || '{}'); prefs=saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:{}; } catch {}
            if (['kr','world','all'].includes(prefs.region)) this.region = prefs.region;
            const sport = params.get('sport') || prefs.sport;
            if (['all', ...C.LEAGUES.map(l => l.sport)].includes(sport)) app.currentSport = sport;
            document.querySelectorAll('.sport-tab').forEach(b => b.classList.toggle('active', b.dataset.sport === app.currentSport));
            if (C.validDate(params.get('date'))) this.date = params.get('date');
            if (['kr', 'world', 'all'].includes(params.get('region'))) this.region = params.get('region');
            this.query = (params.get('q') || '').slice(0,80);
            if (['all','live','upcoming','finished','favorites','myteams'].includes(params.get('status'))) this.status=params.get('status');
            const initialLeague=C.LEAGUES.find(l=>l.id===params.get('league'));
            if(initialLeague){this.leagueId=initialLeague.id;this.region=initialLeague.region;app.currentSport=initialLeague.sport;}
            else if(params.get('league')===MAJOR){this.leagueId=MAJOR;this.region='world';app.currentSport='soccer';}
            if(this.favoriteTeams.has(params.get('team')))this.activeTeam=params.get('team');
            document.querySelectorAll('.sport-tab').forEach(b=>b.classList.toggle('active',b.dataset.sport===app.currentSport));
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
                <div id="scoreFavoriteTeams" class="score-favorite-teams" aria-label="저장한 관심 팀"></div>
                <div class="score-filter-row">
                    <div class="score-status-tabs" aria-label="경기 상태">
                        <button class="score-chip active" data-status="all">전체</button>
                        <button class="score-chip" data-status="live"><span class="score-live-dot" aria-hidden="true"></span>진행 중</button>
                        <button class="score-chip" data-status="upcoming">예정</button>
                        <button class="score-chip" data-status="finished">종료</button>
                        <button class="score-chip" data-status="favorites">${icons.star}관심 경기</button>
                        <button class="score-chip" data-status="myteams">${icons.heart}내 팀</button>
                    </div>

                </div>
                <details class="score-extra-filters"><summary aria-label="리그·지역 필터">${icons.filter}<span class="score-filter-label">필터</span></summary><div class="score-extra-content">                <div class="score-region-tabs" aria-label="경기 지역">
                    <button class="score-chip" data-region="kr">국내</button>
                    <button class="score-chip" data-region="world">해외</button>
                    <button class="score-chip" data-region="all">전체</button>
                </div>
</div></details>
                <div class="score-results-tools"><span id="scoreResultCount" aria-live="polite"></span><button id="scoreRefresh" class="score-chip" aria-label="경기 새로고침">${icons.refresh}<span class="score-refresh-label">새로고침</span></button></div><div id="scoreActiveFilters" class="score-active-filters" aria-label="적용된 필터" hidden></div>`;
            document.getElementById('scoreDateControls').append(toolbar.querySelector('.score-date-row'));
            document.getElementById('scoreSearch').value = this.query;
            const dateChange = date => this.selectDate(date);
            document.getElementById('scoreDate').addEventListener('change', e => dateChange(e.target.value));
            document.getElementById('scorePrev').addEventListener('click', () => dateChange(C.shiftDate(this.date, -1)));
            document.getElementById('scoreNext').addEventListener('click', () => dateChange(C.shiftDate(this.date, 1)));
            document.getElementById('scoreToday').addEventListener('click', () => dateChange(C.kstDate()));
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
                if (action === 'myteams' || action === 'live') { this.region = 'all'; app.currentSport = 'all'; document.querySelectorAll('.sport-tab').forEach(t => t.classList.toggle('active',t.dataset.sport==='all')); }
                if (app.currentView !== 'home') app.switchView('home');
                this.saveLocation(); this.load();
                if (action === 'date') { const input=document.getElementById('scoreDate'); document.getElementById('scoreDateControls').scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'}); input.focus({preventScroll:true}); try { input.showPicker(); } catch {} }
            }));
            document.addEventListener('visibilitychange', () => { if (!document.hidden && app.currentView === 'home') this.load(); });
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
            this.saveLocation();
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
                chip.dataset.league = id; chip.setAttribute('aria-pressed', String(this.leagueId === id)); chip.classList.toggle('active', this.leagueId === id);
                if (id === MAJOR) chip.append(majorBadge().firstChild);
                chip.append(document.createTextNode(label)); host.append(chip);
            }
            // Scroll the chip row only; scrollIntoView would also move the page vertically.
            const active = host.querySelector('.active');
            if (active) { const a = active.getBoundingClientRect(), h = host.getBoundingClientRect(); if (h.width) host.scrollLeft += a.left - h.left - (h.width - a.width) / 2; }
        },
        selectDate(date) {
            if (!C.validDate(date)) return;
            this.date=date;document.getElementById('scoreDate').value=date;this.saveLocation();this.load();
        },
        renderDates() {
            const host=document.getElementById('scoreDateStrip');
            document.getElementById('scoreDateTitle').textContent=new Intl.DateTimeFormat('ko-KR',{month:'long',day:'numeric',timeZone:'Asia/Seoul'}).format(new Date(this.date+'T12:00:00+09:00'))+' 경기';
            if (host.dataset.selected===this.date) return;
            host.dataset.selected=this.date;host.replaceChildren();
            for (let offset=-3;offset<=3;offset++) {
                const date=C.shiftDate(this.date,offset),button=document.createElement('button');button.type='button';button.dataset.scoreDate=date;
                button.className='score-day'+(date===this.date?' is-selected':'');button.setAttribute('aria-pressed',String(date===this.date));button.setAttribute('aria-label',date+' 경기 선택');
                if(date===C.kstDate())button.setAttribute('aria-current','date');
                const day=document.createElement('span');day.textContent=date===C.kstDate()?'오늘':new Intl.DateTimeFormat('ko-KR',{weekday:'short',timeZone:'Asia/Seoul'}).format(new Date(date+'T12:00:00+09:00'));
                const number=document.createElement('b');number.textContent=String(Number(date.slice(-2)));button.append(day,number);host.append(button);
            }
            const selected=host.querySelector('.is-selected');host.scrollLeft=Math.max(0,selected.offsetLeft-host.offsetLeft-(host.clientWidth-selected.clientWidth)/2);
        },
        saveLocation() {
            const url = new URL(location.href);
            url.searchParams.set('date', this.date); url.searchParams.set('region', this.region);
            url.searchParams.set('sport', app.currentSport);
            for(const [key,value] of [['status',this.status==='all'?'':this.status],['league',this.leagueId],['team',this.activeTeam]]){if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);}
            if (this.query) url.searchParams.set('q', this.query); else url.searchParams.delete('q');
            history.replaceState(history.state, '', url);
            try { localStorage.setItem('sporton_score_preferences', JSON.stringify({region:this.region,sport:app.currentSport})); } catch {}
        },
        clearFilter(key) {
            if(key==='all'){this.date=C.kstDate();this.region='all';this.status='all';this.query='';this.leagueId='';this.activeTeam='';app.currentSport='all';}
            if(key==='date')this.date=C.kstDate();
            if(key==='region'){this.region='all';this.leagueId='';}
            if(key==='sport'){app.currentSport='all';this.leagueId='';}
            if(key==='status'){this.status='all';this.activeTeam='';}
            if(key==='league')this.leagueId='';
            if(key==='team')this.activeTeam='';
            if(key==='query')this.query='';
            document.getElementById('scoreDate').value=this.date;document.getElementById('scoreSearch').value=this.query;
            document.querySelectorAll('.sport-tab').forEach(b=>b.classList.toggle('active',b.dataset.sport===app.currentSport));
            this.saveLocation();this.load();
        },
        showFilters(count) {
            const items=[];
            if(this.region!=='all')items.push(['region',this.region==='kr'?'국내':'해외']);
            if(app.currentSport!=='all')items.push(['sport',ApiService.sportConfig[app.currentSport]?.name||app.currentSport]);
            if(this.leagueId)items.push(['league',leagueName(this.leagueId)]);
            if(this.status!=='all')items.push(['status',({live:'진행 중',upcoming:'예정',finished:'종료',favorites:'관심 경기',myteams:'내 팀'})[this.status]]);
            if(this.activeTeam)items.push(['team',this.favoriteTeams.get(this.activeTeam)?.name||'선택한 팀']);
            if(this.query)items.push(['query','검색: '+this.query]);
            const bar=document.getElementById('scoreActiveFilters');const signature=JSON.stringify(items);
            if(signature!==this.filterSignature){this.filterSignature=signature;bar.replaceChildren();bar.hidden=!items.length;for(const [key,label] of items){const b=document.createElement('button');b.className='score-chip score-filter-token';b.dataset.clearFilter=key;b.textContent=label+' ×';b.setAttribute('aria-label',label+' 필터 해제');b.onclick=()=>this.clearFilter(key);bar.append(b);}if(items.length){const reset=document.createElement('button');reset.className='score-chip';reset.dataset.clearFilter='all';reset.textContent='오늘 전체 경기';reset.onclick=()=>this.clearFilter('all');bar.append(reset);}}
            const result=document.getElementById('scoreResultCount');const text=this.busy?'경기 확인 중':(items.length?'필터 적용 · ':'')+count+'경기';if(result.textContent!==text)result.textContent=text;
            if (!window.SportonAstryx?.sync) {
            const refresh=document.getElementById('scoreRefresh');refresh.disabled=this.busy;refresh.querySelector('.score-refresh-label').textContent=this.busy?'조회 중':'새로고침';refresh.setAttribute('aria-label',this.busy?'경기 조회 중':'경기 새로고침');
            }
        },
        toggleTeam(match, side) {
            const key = C.teamKey(match, side);
            this.favoriteTeams.has(key) ? this.favoriteTeams.delete(key) : this.favoriteTeams.set(key,{name:match[side+'Team'],leagueId:match.leagueId,logoUrl:window.SportonTeamLogos.url(match,side)});
            try { localStorage.setItem('sporton_favorite_teams',JSON.stringify([...this.favoriteTeams])); } catch {}
            this.render();
        },
        preview(date, region, sport, token) {
            const regions=region==='all'?['kr','world']:[region];
            for(const target of regions) {
                const request=target==='world'?worldSnapshot(date):json('/data/domestic/'+date+'.json');
                request.then(data=>{
                    if(token!==this.sequence||data?.version!==1||data.from!==date||!Array.isArray(data.feeds))return;
                    const present=this.lastDate===date?this.feeds:[],ids=new Set(present.filter(f=>f.state!=='error').map(f=>f.id));
                    const previews=C.LEAGUES.filter(l=>l.region===target&&(sport==='all'||l.sport===sport)&&!ids.has(l.id)).flatMap(l=>{
                        const f=data.feeds.find(f=>f.leagueId===l.id);
                        if(!f||f.state==='error'||!Array.isArray(f.matches)||!Number.isFinite(Date.parse(f.fetchedAt)))return [];
                        const matches=f.matches.filter(m=>m.leagueId===l.id&&m.rawDate===date).map(m=>target==='world'?{...m,homeTeam:KoreanNames.translateTeam(m.homeTeam),awayTeam:KoreanNames.translateTeam(m.awayTeam)}:m);
                        return [{...l,mode:'snapshot',state:f.state,fetchedAt:localTime(f.fetchedAt),matches}];
                    });
                    if(previews.length){const added=new Set(previews.map(f=>f.id));this.feeds=[...present.filter(f=>!added.has(f.id)),...previews];this.lastDate=date;this.render();}
                }).catch(()=>{});
            }
        },
        // Region/sport actually fetched: pinned matches outside the filter widen it to everything.
        scope(date, region, sport) {
            const pinLeagues=(window.SportonWatchboard?.getPins?.()||[]).filter(p=>p.rawDate===date).map(p=>C.LEAGUES.find(l=>l.id===p.leagueId)).filter(Boolean);
            const includePins=pinLeagues.some(l=>(region!=='all'&&l.region!==region)||(sport!=='all'&&l.sport!==sport));
            return includePins ? { region: 'all', sport: 'all' } : { region, sport };
        },
        // A failed feed keeps its last good copy (marked stale) instead of blanking the list.
        preserveFeeds(items, date) {
            return items.map(f=>{const previous=this.lastDate===date?this.feeds.find(p=>p.id===f.id&&p.state!=='error'):null;return f.state==='error'&&previous?{...previous,state:'stale'}:f;});
        },
        async load(force = false) {
            const token = ++this.sequence;
            this.lastRequestAt = Date.now();
            this.sourceAt = { kr: this.lastRequestAt, world: this.lastRequestAt };
            if (force) Scores.invalidate();
            this.busy = true; this.render();
            const date = this.date, region = this.region, sport = app.currentSport;
            const preserve=items=>this.preserveFeeds(items,date);
            if(document.getElementById('scoreDate')&&(this.lastDate!==date||!this.feeds.length))this.preview(date,region,sport,token);
            const scope=this.scope(date,region,sport);
            const feeds = await Scores.load(date, scope.region, scope.sport, partial => {
                if (token !== this.sequence) return;
                const ids=new Set(partial.map(f=>f.id));
                this.feeds=[...(this.lastDate===date?this.feeds.filter(f=>!ids.has(f.id)):[]),...preserve(partial)];
                this.lastDate=date;this.render();
            });
            if (token !== this.sequence) return;
            this.feeds = preserve(feeds); this.lastDate = date; this.busy = false; this.render();
        },
        async refreshSource(target) {
            const date = this.date, region = this.region, sport = app.currentSport, token = this.sequence;
            const scope = this.scope(date, region, sport);
            if (this.lastDate !== date || (scope.region !== 'all' && scope.region !== target)) return;
            if (!C.LEAGUES.some(l => l.region === target && (scope.sport === 'all' || l.sport === scope.sport))) return;
            this.sourceBusy ||= {}; this.sourceAt ||= {};
            if (this.sourceBusy[target]) return;
            this.sourceBusy[target] = true; this.sourceAt[target] = Date.now();
            try {
                const feeds = await Scores.source(target, date, scope.sport);
                // A full load or filter change started meanwhile owns the list.
                if (token !== this.sequence || this.date !== date || this.lastDate !== date) return;
                const ids = new Set(feeds.map(f => f.id));
                this.feeds = [...this.feeds.filter(f => !ids.has(f.id)), ...this.preserveFeeds(feeds, date)];
                this.render();
            } catch {} finally { this.sourceBusy[target] = false; }
        },
        render() {
            const container = document.getElementById('homeGamesContainer');
            if (!container || !document.getElementById('scoreDate')) return;
            this.renderDates();
            window.SportonAstryx?.sync?.();
            const feeds = this.lastDate === this.date ? this.feeds.filter(l =>
                (this.region === 'all' || l.region === this.region) &&
                (app.currentSport === 'all' || l.sport === app.currentSport)).map(f => ({...f,state:C.feedState(f)})) : [];
            document.querySelectorAll('.sport-tab').forEach(b=>{const active=b.dataset.sport===app.currentSport;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});
            this.renderLeagueChips();
            document.querySelectorAll('[data-score-nav]').forEach(b => b.classList.toggle('active', app.currentView==='home' && b.dataset.scoreNav === (this.status === 'live' ? 'live' : this.status === 'myteams' ? 'myteams' : 'today')));
            const teamContainer = document.getElementById('scoreFavoriteTeams'); teamContainer.replaceChildren();
            for (const [key, team] of this.favoriteTeams) {
                const observed = this.feeds.flatMap(feed => feed.matches).find(match => [C.teamKey(match,'home'),C.teamKey(match,'away')].includes(key));
                const leagueId = team.leagueId || key.split(':')[0];
                const logoUrl = team.logoUrl || (observed && window.SportonTeamLogos.url(observed,C.teamKey(observed,'home')===key?'home':'away'));
                const b = document.createElement('button');b.className='score-chip score-team-filter';b.append(window.SportonTeamLogos.create({homeTeam:team.name,homeLogoUrl:logoUrl,leagueId,region:C.LEAGUES.find(league=>league.id===leagueId)?.region,homeTeamId:key.slice(leagueId.length+1)},'home'),document.createTextNode(team.name));b.setAttribute('aria-label',team.name+' 경기 보기');
                b.classList.toggle('active',this.activeTeam===key);b.setAttribute('aria-pressed',String(this.activeTeam===key));
                b.addEventListener('click',()=>{this.query='';document.getElementById('scoreSearch').value='';this.activeTeam=key;this.status='myteams';this.region='all';this.leagueId='';app.filterSport('all');this.saveLocation();});teamContainer.append(b);
            }
            document.querySelectorAll('[data-region]').forEach(b => { const active = b.dataset.region === this.region; b.classList.toggle('active', active); b.setAttribute('aria-pressed', String(active)); });
            document.querySelectorAll('[data-status]').forEach(b => { const active = b.dataset.status === this.status; b.classList.toggle('active', active); b.setAttribute('aria-pressed', String(active)); });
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
            const snapshots = feeds.filter(f => f.mode === 'snapshot');
            const notice = document.getElementById('scoreNotice');
            const messages = [];
            if (!navigator.onLine) messages.push('인터넷 연결이 끊겼습니다. 마지막으로 받은 정보를 표시합니다.');
            const retry=document.getElementById('scoreRetry');retry.disabled=this.busy;retry.textContent=this.busy?'조회 중':'새로고침';
            notice.title=issues.map(f=>f.name).join(' · '); notice.hidden = !messages.length; document.getElementById('scoreNoticeText').textContent = messages.join(' ');
            container.setAttribute('aria-busy', String(this.busy));
            const statusEl = document.getElementById('apiStatus');
            if (statusEl) { const healthy = feeds.some(f => f.state === 'ok' || (f.state === 'stale' && settled(f, this.date))); statusEl.classList.toggle('connected', healthy); statusEl.querySelector('.status-text').textContent = this.busy ? '조회 중' : healthy ? '데이터 연결' : '연결 확인'; }
            const sourceStatus = document.getElementById('scoreSourceStatus');
            sourceStatus.textContent = this.busy ? '데이터 확인 중…' : !feeds.length || issues.length === feeds.length ? '데이터 연결 확인 필요' : issues.length ? '일부 공급 연결 지연' : final ? '종료된 경기 결과' : snapshots.length ? '마지막 확인 점수 · 새로고침 필요' : live ? '진행 경기 5초마다 확인' : '10초마다 데이터 확인';
            if (!this.rows) this.rows=new Map();
            if (!this.groups) this.groups=new Map();
            if (!filtered.length) {
                const emptyKey=JSON.stringify([this.busy,feeds.length,issues.length,this.query,this.status,this.favoriteTeams.size]);
                if(this.emptyKey===emptyKey&&container.querySelector('.score-empty'))return;
                this.emptyKey=emptyKey;container.replaceChildren();
                const empty = document.createElement('div'); empty.className = 'score-empty';
                const title = document.createElement('strong');
                title.textContent = this.busy ? '경기를 불러오고 있습니다' : !feeds.length || issues.length === feeds.length ? '경기 데이터를 확인할 수 없습니다' : this.query || this.status !== 'all' ? '조건에 맞는 경기가 없습니다' : '이 날짜에 등록된 경기가 없습니다';
                const text = document.createElement('p');
                text.textContent = this.busy ? '국내·해외 공급 데이터를 확인하고 있어요.' : this.status==='myteams' && !this.favoriteTeams.size ? '경기 상세의 ♡ 버튼으로 관심 팀을 등록해보세요.' : '날짜나 종목을 바꿔보세요. 연결 상태와 마지막 확인 시간도 확인할 수 있습니다.';
                empty.append(title, text);
                if(!document.getElementById('scoreActiveFilters').hidden){const reset=document.createElement('button');reset.className='score-chip';reset.textContent='오늘 전체 경기';reset.onclick=()=>this.clearFilter('all');empty.append(reset);}
                container.append(empty); return;
            }
            this.emptyKey='';
            const sections = C.majorSections(filtered, this.leagueId);
            if (!this.sections) this.sections = new Map();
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
                    const rowNodes = games.map(m => { const key = m.leagueId + ':' + m.id; visibleRows.add(key); const signature = JSON.stringify({ ...m, fetchedAt: undefined, favorite: this.favorites.has(m.id) }); let savedRow = this.rows.get(key); if (!savedRow || savedRow.signature !== signature) { savedRow = { signature, node: this.row(m) }; this.rows.set(key, savedRow); } savedRow.node._match = m; return savedRow.node; });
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
            const row = document.createElement('div'); row.className = 'score-row' + (m.status === 'live' ? ' is-live' : '');
            const star = document.createElement('button'); star.className = 'score-star'; star.innerHTML = icons.star;
            star.setAttribute('aria-label', m.awayTeam + ' 대 ' + m.homeTeam + ' 관심 경기'); star.setAttribute('aria-pressed', String(this.favorites.has(m.id)));
            star.addEventListener('click', () => {
                this.favorites.has(m.id) ? this.favorites.delete(m.id) : this.favorites.add(m.id);
                try { localStorage.setItem('sporton_match_favorites', JSON.stringify([...this.favorites])); } catch {}
                this.render();
            });
            const detail = document.createElement('button'); detail.className = 'score-match-button'; detail.setAttribute('aria-label', '원정 ' + m.awayTeam + ' 대 홈 ' + m.homeTeam + ' 경기 상세');
            const state = document.createElement('span'); state.className = 'score-state state-' + m.status;
            const isLive = m.status === 'live' && m.feedState === 'ok' && m.mode === 'poll';
            state.textContent = m.status === 'live' ? (m.time || C.LABELS.live) : C.LABELS[m.status];
            if (m.status === 'live' && !isLive) { state.classList.add('is-stale'); state.title = '마지막으로 확인한 경기 시간'; }
            const teams = document.createElement('span'); teams.className = 'score-team-pair';
            for (const side of ['away', 'home']) {
                const team = document.createElement('span'); team.className = 'score-team';
                team.append(window.SportonTeamLogos.create(m, side));
                const name = document.createElement('span'); name.textContent = m[side + 'Team'];
                // Rows list the away team first (left, or top on mobile), so the home side is labelled.
                if (side === 'home') { const tag = document.createElement('span'); tag.className = 'score-home-tag'; tag.textContent = '홈'; name.append(tag); }
                team.append(name);
                const value = document.createElement('b'); value.textContent = m[side + 'Score'] == null ? '—' : String(m[side + 'Score']); team.append(value); teams.append(team);
            }
            const source = document.createElement('span'); source.className = 'score-row-meta';
            const league=document.createElement('span');league.className='score-row-league';league.textContent=C.LEAGUES.find(item=>item.id===m.leagueId)?.name||m.league;if(C.isMajor(m))league.append(majorBadge());
            const quality=document.createElement('small');const provider=m.source||(m.region==='kr'?'네이버 스포츠':'ESPN');quality.textContent=FINAL.has(m.status)?provider:m.feedState !== 'ok'?'갱신 지연':m.mode === 'snapshot'?'수집본':provider;source.append(league,quality);
            detail.append(state, teams, source); detail.addEventListener('click', () => app.showGameDetail(row._match || m));
            row.append(star, detail); return row;
        }
    };
    window.SportonScores = Scores;
    window.SportonCenter = Center;
    window.addEventListener('sporton:astryx-ready',()=>{if(document.getElementById('scoreDate')&&!window.SportonAstryx.sync){window.SportonAstryx.mount(Center,C,app);Center.render();}});
    HomeDashboard.fetchAndRender = () => document.getElementById('scoreDate') ? Center.load() : Promise.resolve();
    HomeDashboard.startAutoRefresh = function () {
        this.stopAutoRefresh();
        // Each source keeps its own cadence: live 5s, otherwise 10s, 30s while on the fallback snapshot.
        this.refreshTimer = setInterval(() => {
            if (document.hidden || app.currentView !== 'home' || Center.lastDate !== Center.date) return;
            for (const target of ['kr', 'world']) {
                const feeds = Center.feeds.filter(f => f.region === target);
                const live = feeds.some(f => f.mode === 'poll' && f.matches.some(m => m.status === 'live'));
                const fallback = feeds.length > 0 && feeds.every(f => f.mode === 'snapshot' || f.state === 'error');
                const due = live ? 5000 : fallback ? 30000 : 10000;
                if (Date.now() - (Center.sourceAt?.[target] || Center.lastRequestAt || 0) >= due) Center.refreshSource(target);
            }
        }, 1000);
    };
    // Refresh age labels even while a request is pending or polling is paused.
    setInterval(() => { if (!document.hidden && app.currentView === 'home' && Center.feeds.map(f=>C.feedState(f)).join(',') !== Center.freshnessKey) Center.render(); }, 1000);
    const oldFilter = app.filterSport.bind(app);
    app.filterSport = function (sport) { oldFilter(sport); if (Center.leagueId === MAJOR ? sport !== 'soccer' : Center.leagueId && !C.LEAGUES.some(l=>l.id===Center.leagueId&&(sport==='all'||l.sport===sport))) Center.leagueId=''; Center.saveLocation(); if (this.currentView === 'home') Center.load(); };

    const playerName=name=>window.KoreanNames?.translatePlayer?KoreanNames.translatePlayer(name):name;
    // Provider clocks look like 45'+2'; display them with a typographic prime.
    const minute=clock=>String(clock||'').replace(/'/g,'′');
    function renderSoccerEvents(box,data,m,el){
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
        } else if(m.status!=='upcoming'&&(m.homeScore>0||m.awayScore>0))box.append(el('h3','득점 기록'),el('p','제공처에서 득점자 기록을 아직 받지 못했습니다.'));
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
    function renderLineups(box,data,m,el){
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
    const Detail = {
        match:null, data:null, sequence:0, busy:false, lastRequestAt:0,
        async load() {
            if (!this.match || this.busy) return;
            const token=this.sequence, match=this.match;this.lastRequestAt=Date.now();
            // Official fallback schedules carry scores only; there is no detail record to request.
            if(match.detailAvailable===false){this.data={state:'ok',match,periods:null,events:[],stats:[],players:[],fetchedAt:match.fetchedAt,limited:true};if(app.currentView==='gameDetail')this.render();return;}
            this.busy=true;
            try {
                const data=await json((config.domesticApiBase||'').replace(/\/$/,'')+'/api/detail?league='+encodeURIComponent(match.leagueId)+'&id='+encodeURIComponent(match.providerId||match.id));
                if(token!==this.sequence)return;
                if(data.leagueId!==match.leagueId||!data.match||data.matchId!==String(match.providerId||match.id))throw new Error('Detail identity mismatch');
                if(data.match.region==='world')data.match={...data.match,homeTeam:KoreanNames.translateTeam(data.match.homeTeam),awayTeam:KoreanNames.translateTeam(data.match.awayTeam)};
                this.data={...data,fetchedAt:localTime(data.fetchedAt)};
            } catch {
                if(token!==this.sequence)return;
                this.data=this.data?{...this.data,state:'stale'}:{state:'error',match,periods:null,events:[],stats:[],fetchedAt:match.fetchedAt};
            } finally {if(token===this.sequence){this.busy=false;if(app.currentView==='gameDetail')this.render();}}
        },
        render() {
            const data=this.data||{match:this.match},m=data.match;
            const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
            document.getElementById('gameDetailTitle').textContent=m.awayTeam+' vs '+m.homeTeam;
            document.getElementById('gameDetailMeta').textContent=m.league+' · '+C.LABELS[m.status]+' · 한국 시간';
            const sb=document.getElementById('gameDetailScoreboard');sb.hidden=false;sb.replaceChildren();
            for(const side of ['away','home']) {
                const team=el('div',null,'gd-team');team.append(window.SportonTeamLogos.create(m,side),el('span',m[side+'Team'],'gd-team-name'),el('span',side==='home'?'홈':'원정','gd-team-side'+(side==='home'?' is-home':'')));
                const scorers=m.sport==='soccer'?(data.goals||[]).filter(g=>g.side===side):[];
                if(scorers.length){const list=el('ul',null,'gd-scorers');list.setAttribute('aria-label',m[side+'Team']+' 득점');for(const g of scorers)list.append(el('li',playerName(g.player||'선수 미상')+' '+minute(g.clock)+(g.penalty?' (PK)':g.ownGoal?' (자책)':'')));team.append(list);}
                const follow=el('button',Center.favoriteTeams.has(C.teamKey(m,side))?'♥ 관심 팀':'♡ 관심 팀','score-follow');
                follow.setAttribute('aria-label',m[side+'Team']+' 관심 팀');follow.setAttribute('aria-pressed',String(Center.favoriteTeams.has(C.teamKey(m,side))));
                follow.addEventListener('click',()=>{Center.toggleTeam(m,side);this.render();});team.append(follow);sb.append(team);
                if(side==='away')sb.append(el('div',(m.awayScore??'—')+' : '+(m.homeScore??'—'),'gd-score'));
            }
            const body=document.getElementById('gameDetailBody');body.replaceChildren();const box=el('div',null,'score-detail');body.append(box);
            const actions=el('div',null,'score-detail-actions');const refresh=el('button',this.busy?'조회 중':'기록 새로고침','score-follow');refresh.disabled=this.busy;refresh.onclick=()=>this.load();actions.append(refresh);
            if(C.safeUrl(m.sourceUrl)){const a=el('a','제공처 경기 페이지 ↗');a.href=m.sourceUrl;a.target='_blank';a.rel='noopener noreferrer';actions.append(a);}box.append(actions);
            box.append(el('p',m.time||C.LABELS[m.status]));
            const state=C.feedState({...data,mode:'poll',matches:[m]});this.renderedState=state;
            if(data.limited)box.append(el('p',(m.source||'공식 일정')+' 자료로 표시 중입니다. 기본 일정과 점수만 제공되며, 득점·선수 기록은 네이버 스포츠 연결이 복구되면 표시됩니다.','score-warning'));
            if(m.venue||m.round)box.append(el('p',[m.round&&m.round+'라운드',m.venue].filter(Boolean).join(' · ')));
            box.append(el('p','제공: '+(m.source||(m.region==='kr'?'네이버 스포츠':'ESPN'))+' · 마지막 수집 '+(data.fetchedAt?clock(data.fetchedAt):'확인 중')+' · '+(FINAL.has(m.status)?'최종 결과':(m.status==='live'?'5초':'10초')+'마다 확인')));
            if(state!=='ok'&&this.data&&!FINAL.has(m.status))box.append(el('p','연결이 지연되어 마지막 기록을 표시합니다. 아래 점수는 현재 점수와 다를 수 있습니다.','score-warning'));
            if(!this.data)box.append(el('p','상세 기록을 불러오고 있습니다.'));
            if(data.periods){
                box.append(el('h3',m.sport==='baseball'?'이닝별 점수':m.sport==='volleyball'?'세트별 점수':'구간별 점수'));
                const wrap=el('div',null,'score-detail-table'),table=el('table'),head=el('tr');
                for(const label of ['팀',...data.periods.labels,m.sport==='volleyball'?'획득 세트':'합계'])head.append(el('th',label));table.append(head);
                for(const side of ['away','home']){const tr=el('tr');tr.append(el('th',m[side+'Team']));for(const value of [...data.periods[side],data.periods[side+'Total']])tr.append(el('td',value??'—'));table.append(tr);}wrap.append(table);box.append(wrap);
            }else if(m.sport==='baseball'||m.sport==='basketball'||m.sport==='hockey')box.append(el('p',m.status==='upcoming'?'경기가 시작되면 제공된 구간별 기록을 표시합니다.':'제공처에서 구간별 기록을 받지 못했습니다.'));
            if(m.sport==='soccer'&&this.data)renderSoccerEvents(box,data,m,el);
            let eventSection=null;if(m.sport!=='soccer'&&m.sport!=='basketball'&&data.events?.length){
                eventSection=el('details',null,'score-player-group');eventSection.append(el('summary',m.sport==='soccer'?'경기 주요 장면':'득점 장면'));
                for(const event of data.events||[]){const label={'goal':'⚽ 득점','own-goal':'⚽ 자책골','red':'🟥 퇴장','yellow':'🟨 경고','corner':'코너킥','goal-kick':'골킥','shot':'슈팅','score':'득점'}[event.type]||'기록';eventSection.append(el('p',(event.clock||'')+' '+label+' · '+(event.side?m[event.side+'Team']+' · ':'')+event.text));}
                if(!data.events?.length)eventSection.append(el('p',m.status==='upcoming'?'경기 시작 전입니다.':data.recordAvailable?'현재 제공된 득점·카드 기록이 없습니다.':'제공처에서 상세 기록을 받지 못했습니다.'));
            }
            if(m.sport==='basketball'&&data.players?.length){const leaderStats=[['PTS','득점'],['REB','리바운드'],['AST','어시스트']];const cards=el('div',null,'score-leaders');for(const [key,label] of leaderStats){const leaders={};for(const side of ['away','home']){const rows=data.players.filter(g=>g.side===side).flatMap(g=>{const i=g.columns.findIndex(c=>c===key||c===({PTS:'득점',REB:'리바운드',AST:'어시스트'}[key]));return i<0?[]:g.entries.map(p=>({name:p.name,value:p.values[i]}));}).filter(p=>p.value!==null&&p.value!==''&&Number.isFinite(Number(p.value)));rows.sort((a,b)=>Number(b.value)-Number(a.value));leaders[side]=rows[0];}if(!leaders.away&&!leaders.home)continue;const row=el('div',null,'score-leader-row');for(const side of ['away','label','home']){if(side==='label')row.append(el('strong',label));else{const leader=leaders[side],cell=el('div',null,'score-leader-side');cell.append(el('b',leader?leader.value:'—'),el('span',leader?leader.name:'기록 없음'));row.append(cell);}}cards.append(row);}if(cards.childNodes.length)box.append(el('h3','주요 선수'),cards);}
            if(m.sport==='basketball'&&data.flow?.length>1){const flow=data.flow,points=[];for(const item of flow){const parts=String(item.clock||'').split(':');let seconds=parts.length===2?Number(parts[0])*60+Number(parts[1]):Number(parts[0]);if(!Number.isFinite(seconds)||!Number.isFinite(item.home)||!Number.isFinite(item.away)||!Number.isInteger(item.period)||item.period<1)continue;const length=item.period<=4?720:300,start=item.period<=4?(item.period-1)*720:2880+(item.period-5)*300;if(seconds<0||seconds>length)continue;points.push({time:start+length-seconds,diff:item.away-item.home});}if(points.length>1){const maxPeriod=Math.max(...flow.map(x=>Number(x.period)||1)),duration=maxPeriod<=4?2880:2880+(maxPeriod-4)*300,scale=Math.max(5,...points.map(x=>Math.abs(x.diff))),ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 600 180');svg.setAttribute('role','img');svg.setAttribute('aria-label','경기 시간에 따른 '+m.awayTeam+'의 점수 차');const axis=document.createElementNS(ns,'line');axis.setAttribute('x1','0');axis.setAttribute('x2','600');axis.setAttribute('y1','90');axis.setAttribute('y2','90');axis.setAttribute('class','score-flow-axis');svg.append(axis);const line=document.createElementNS(ns,'polyline');line.setAttribute('points',points.map(p=>Math.min(600,Math.max(0,p.time/duration*600)).toFixed(1)+','+(90-p.diff/scale*75).toFixed(1)).join(' '));line.setAttribute('class','score-flow-line');svg.append(line);const chart=el('div',null,'score-flow');chart.append(el('p',m.awayTeam+' 우세 ↑ · '+m.homeTeam+' 우세 ↓'),svg,el('small','득점 시점의 점수 차 · 제공: ESPN'));box.append(el('h3','경기 흐름'),chart);}}
            if(data.stats?.length){box.append(el('h3','팀 기록 비교'));const compare=el('div',null,'score-stat-comparison');const teamHead=el('div',null,'score-stat-teams');teamHead.append(el('span',m.awayTeam),el('span',m.homeTeam));compare.append(teamHead);for(const stat of data.stats){const row=el('div',null,'score-stat-row'),head=el('div',null,'score-stat-values');head.append(el('strong',stat.away??'—'),el('span',stat.label),el('strong',stat.home??'—'));row.append(head);const a=stat.away===null||stat.away===undefined||String(stat.away).trim()===''?NaN:Number(stat.away),h=stat.home===null||stat.home===undefined||String(stat.home).trim()===''?NaN:Number(stat.home);if(Number.isFinite(a)&&Number.isFinite(h)&&a>=0&&h>=0){const bar=el('div',null,'score-stat-bar'),left=el('span'),right=el('span');const total=a+h;left.style.width=(total?a/total*100:0)+'%';right.style.width=(total?h/total*100:0)+'%';bar.append(left,right);row.append(bar);}compare.append(row);}box.append(compare);}
            if(eventSection)box.append(eventSection);if(m.sport==='soccer'&&data.lineups?.length)renderLineups(box,data,m,el);if(data.players?.length){box.append(el('h3','선수 기록'));for(const group of data.players){if(!['away','home'].includes(group.side)||!Array.isArray(group.columns)||!Array.isArray(group.entries))continue;const details=el('details',null,'score-player-group');details.open=m.sport==='soccer';details.append(el('summary',m[group.side+'Team']+' · '+group.title));const wrap=el('div',null,'score-detail-table'),table=el('table'),head=el('tr');for(const label of ['선수',...group.columns])head.append(el('th',label));table.append(head);for(const entry of group.entries){const tr=el('tr');tr.append(el('th',m.region==='world'?playerName(entry.name):entry.name));for(const value of entry.values||[])tr.append(el('td',value??'—'));table.append(tr);}wrap.append(table);details.append(wrap);box.append(details);}}
            if(data.recordState==='error')box.append(el('p','상세 기록 공급 연결이 지연되고 있습니다.','score-warning'));
        }
    };
    async function restoreDetailRoute(){
        const params=new URLSearchParams(location.search),league=params.get('matchLeague'),id=params.get('match');
        const known=C.LEAGUES.find(l=>l.id===league);
        if(!known||!id||!(known.region==='world'?/^\d{6,14}$/:/^[A-Za-z0-9_-]{8,48}$/).test(id)){app.switchView('home');return;}
        const token=++Detail.sequence;document.getElementById('gameDetailBody').textContent='상세 기록을 확인하고 있습니다.';
        try{const data=await json((config.domesticApiBase||'').replace(/\/$/,'')+'/api/detail?league='+encodeURIComponent(league)+'&id='+encodeURIComponent(id));
            if(token!==Detail.sequence||app.currentView!=='gameDetail')return;
            if(!data.match||data.leagueId!==league||data.matchId!==id)throw Error('Detail identity mismatch');
            if(data.match.region==='world')data.match={...data.match,homeTeam:KoreanNames.translateTeam(data.match.homeTeam),awayTeam:KoreanNames.translateTeam(data.match.awayTeam)};
            Detail.match=data.match;Detail.data={...data,fetchedAt:localTime(data.fetchedAt)};Detail.busy=false;Detail.lastRequestAt=Date.now();app._prevView='home';Detail.render();
        }catch{if(token===Detail.sequence&&app.currentView==='gameDetail'){app.switchView('home');Animations.showToast('상세 기록을 확인하지 못해 경기 목록으로 돌아왔습니다.','info');}}
    }
    const previousSwitchView=app.switchView.bind(app);
    app.switchView=function(view,...args){if(view!=='gameDetail'&&this.currentView==='gameDetail'){try{const url=new URL(location.href);url.searchParams.delete('matchLeague');url.searchParams.delete('match');history.replaceState(history.state,'',url);}catch{}}return previousSwitchView(view,...args);};
    window.addEventListener('popstate',()=>{if(app.currentView==='gameDetail')restoreDetailRoute();});
    window.SportonDetail=Detail;
    app.showGameDetail=function(match){this._prevView=this.currentView;this.switchView('gameDetail');try{const url=new URL(location.href);url.searchParams.set('matchLeague',match.leagueId);url.searchParams.set('match',match.providerId||match.id);history.replaceState(history.state,'',url);}catch{}Detail.sequence++;Detail.match=match;Detail.data=null;Detail.busy=false;Detail.lastRequestAt=0;Detail.render();Detail.load();};
    setInterval(()=>{if(document.hidden||app.currentView!=='gameDetail'||!Detail.match)return;if(Detail.data&&Detail.renderedState!==C.feedState({...Detail.data,mode:'poll',matches:[Detail.data.match]}))Detail.render();if(Detail.busy)return;const status=Detail.data?.match?.status||Detail.match.status;if(Date.now()-Detail.lastRequestAt>=(status==='live'?5000:FINAL.has(status)?60000:10000))Detail.load();},1000);
    document.addEventListener('DOMContentLoaded', () => { Center.init(); const params=new URLSearchParams(location.search);if(params.has('matchLeague')&&params.has('match'))app.switchView('gameDetail');if(app.currentView==='home')Center.load();else if(app.currentView==='gameDetail')restoreDetailRoute(); });
})();
