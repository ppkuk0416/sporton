/* SPORTON application shell: view routing, sport selection and toasts.
   Score loading, rendering and detail records live in score-center.js. */
(function (root) {
    'use strict';
    const SPORT_NAMES = { all: '전체', soccer: '축구', basketball: '농구', baseball: '야구', volleyball: '배구', hockey: '하키', football: '미식축구' };
    const VIEWS = ['home', 'gameDetail'];
    const TITLE = 'SPORTON — 국내·해외 스포츠 스코어';

    const Animations = {
        showToast(message, type = 'info', duration = 3200) {
            const container = document.getElementById('toastContainer');
            if (!container) return;
            const toast = document.createElement('div');
            toast.className = 'toast ' + (['success', 'error', 'info'].includes(type) ? type : 'info');
            toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
            toast.textContent = String(message ?? '');
            container.append(toast);
            setTimeout(() => { toast.classList.add('is-leaving'); setTimeout(() => toast.remove(), 240); }, duration);
        }
    };

    // Display names only. League registry and data sources are owned by sports-core.js.
    const ApiService = { sportConfig: Object.fromEntries(Object.entries(SPORT_NAMES).filter(([id]) => id !== 'all').map(([id, name]) => [id, { name }])) };
    const app = {
        currentView: 'home',
        currentSport: 'all',
        // push=false: called for a history move that already happened (popstate/init).
        // restore=true: returning to the list puts it back where the user left it.
        switchView(view, push = true, restore = false) {
            if (!VIEWS.includes(view)) view = 'home';
            const entering = view === 'gameDetail' && this.currentView !== 'gameDetail';
            const leaving = view !== 'gameDetail' && this.currentView === 'gameDetail';
            if (entering) this._listScroll = root.scrollY || 0;
            this.currentView = view;
            document.querySelectorAll('.content-section').forEach(section => section.classList.toggle('active', section.id === (view === 'gameDetail' ? 'gameDetailSection' : 'homeSection')));
            document.body.classList.toggle('view-home', view === 'home');
            document.body.classList.toggle('view-detail', view === 'gameDetail');
            if (view === 'home') document.title = TITLE;
            this.syncNav();
            // Opening a match adds one history entry so the device back button returns to the list.
            if (entering && push) { try { history.pushState({ view: 'gameDetail' }, '', location.href); } catch {} }
            // Leaving a match by the nav or logo drops its history entry too, so the next device
            // back press is not spent on an invisible step. popstate then re-syncs the URL.
            if (leaving && push && history.state?.view === 'gameDetail') { this._returning = true; try { history.back(); } catch { this._returning = false; } }
            // 'instant': page-level smooth scrolling would animate a view switch.
            if (entering) root.scrollTo({ top: 0, behavior: 'instant' });
            if (leaving && restore) { const top = this._listScroll || 0; root.requestAnimationFrame(() => { root.scrollTo({ top, behavior: 'instant' }); root.SportonCenter?.focusOpened(); }); }
        },
        goBack() {
            if (history.state?.view === 'gameDetail') history.back();
            else this.switchView('home', true, true);
        },
        // The navigation highlights the list's status filter; a match view highlights nothing.
        syncNav() {
            const status = root.SportonCenter?.status, current = this.currentView !== 'home' ? '' : ['live', 'myteams'].includes(status) ? status : 'today';
            document.querySelectorAll('[data-score-nav]').forEach(link => {
                const active = link.dataset.scoreNav === current;
                link.classList.toggle('active', active);
                if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
            });
        },
        // score-center.js extends this with loading; tab states are drawn by its render.
        filterSport(sport) { this.currentSport = SPORT_NAMES[sport] ? sport : 'all'; },
        init() {
            document.querySelectorAll('.sport-tab').forEach(tab => tab.addEventListener('click', () => this.filterSport(tab.dataset.sport)));
            document.getElementById('gameDetailBack')?.addEventListener('click', () => this.goBack());
            document.getElementById('logoHome')?.addEventListener('click', () => document.querySelector('[data-score-nav="today"]')?.click());
            // Old links (?view=live, #myteam, PWA shortcuts) become today's status filter before
            // score-center.js reads the URL; no history entry is added.
            const legacy = root.SportonCore?.legacyRoute(location.search, location.hash);
            const search = legacy === null || legacy === undefined ? location.search : (legacy ? '?' + legacy : '');
            try { history.replaceState({ view: 'home' }, '', location.pathname + search); history.scrollRestoration = 'manual'; } catch {}
            this.switchView('home', false);
        }
    };

    root.addEventListener('popstate', event => {
        // The list is already showing (nav/logo left a match); only the URL needs the new filters.
        if (app._returning) { app._returning = false; root.SportonCenter?.saveLocation?.(); return; }
        const params = new URLSearchParams(location.search);
        const detail = event.state?.view === 'gameDetail' && params.has('match') && params.has('matchLeague');
        app.switchView(detail ? 'gameDetail' : 'home', false, !detail);
    });
    // Install prompt (Chromium): offered once, remembered when dismissed. Same storage key as before.
    let installPrompt = null;
    const DISMISSED = 'sporton_pwa_dismissed';
    const installBar = () => document.getElementById('installBar');
    const dismissed = () => { try { return !!localStorage.getItem(DISMISSED); } catch { return false; } };
    root.addEventListener('beforeinstallprompt', event => {
        event.preventDefault(); installPrompt = event;
        if (!dismissed() && installBar()) installBar().hidden = false;
    });
    root.addEventListener('appinstalled', () => { installPrompt = null; if (installBar()) installBar().hidden = true; Animations.showToast('홈 화면에 SPORTON을 추가했습니다.', 'success'); });
    document.addEventListener('DOMContentLoaded', () => {
        document.getElementById('installAccept')?.addEventListener('click', async () => {
            installBar().hidden = true;
            if (!installPrompt) return;
            const prompt = installPrompt; installPrompt = null;
            try { prompt.prompt(); if ((await prompt.userChoice)?.outcome === 'dismissed') localStorage.setItem(DISMISSED, '1'); } catch {}
        });
        document.getElementById('installDismiss')?.addEventListener('click', () => { installBar().hidden = true; try { localStorage.setItem(DISMISSED, '1'); } catch {} });
    });
    document.addEventListener('DOMContentLoaded', () => app.init());
    if ('serviceWorker' in navigator) root.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));

    Object.assign(root, { app, Animations, ApiService });
})(window);
