document.addEventListener('DOMContentLoaded', function () {
    // ============================================
    // CONSTANTS AND CONFIGURATION
    // ============================================
    // Dashboard release version, shown in the info line. The wrapper page
    // (src/pages/index.astro) parses this exact
    // line at build time for the JSON-LD softwareVersion: keep the format.
    const DASHBOARD_VERSION = '3.36.0';
    const FALLBACK_JSON_URL = 'https://raw.githubusercontent.com/stakemap-sol/Solana-Stake-Pools-Research/main/stakepool-data/mainnet-beta/820/mainnet-beta-4.json';
    const MANIFEST_URL = 'https://raw.githubusercontent.com/stakemap-sol/Solana-Stake-Pools-Research/main/stakepool-data/mainnet-beta/manifest.json';
    // Phase 3: R2 live data endpoints. The manifest may carry live_data_url and
    // status_url fields; these constants are the fallback when it does not
    // (older manifest, or R2 publishing disabled on the backend).
    const LIVE_DATA_URL_DEFAULT = 'https://data.stakemap.info/v1/mainnet-beta/live.json';
    const STATUS_URL_DEFAULT = 'https://data.stakemap.info/v1/mainnet-beta/status.json';
    // The data API answers on two hosts with the same files. A link that
    // still names the earlier host (an older manifest) is read from the
    // current one.
    const DATA_API_HOST = 'https://data.stakemap.info/';
    const DATA_API_HOST_EARLIER = 'https://data.cryptovik.info/';
    function dataApiUrl(url) {
        return (typeof url === 'string' && url.indexOf(DATA_API_HOST_EARLIER) === 0)
            ? DATA_API_HOST + url.slice(DATA_API_HOST_EARLIER.length)
            : url;
    }
    // Aggressive timeout for the live endpoint only: if R2 hangs, we want to
    // fall back to GitHub quickly instead of waiting the full 30s budget.
    const LIVE_FETCH_TIMEOUT_MS = 8000;
    const MIN_ACTIVE_STAKE = 100_000_000;
    const VALIDATORS_PER_PAGE = 100;
    // (a narrow screen has tall rows, so a list opens with fewer of them there: a
    // hundred would be thirty screens, and what stands under the list out of reach)
    const firstRows = () => (window.innerWidth < 1000 ? 30 : VALIDATORS_PER_PAGE);
    const KEY_VISIBILITY_THRESHOLD = 5;
    const DESC_LINES = 4;
    // A pool card has this many places for key signs: all the keys when they
    // fit, otherwise one place goes to the number of the rest (they are on
    // the pool page).
    const CARD_KEYS_SHOWN = 5;
    const FETCH_TIMEOUT_MS = 30000;
    
    // Wrap fetch with explicit timeout via AbortController. Some user environments
    // (antivirus SSL inspection, corporate firewalls, restrictive ad-blockers) can
    // leave fetch in a pending state indefinitely instead of returning an error,
    // which leaves the dashboard stuck on "Loading data... 0%". A timeout converts
    // those hangs into proper rejections so the error path can run and show users
    // a meaningful message.
    function fetchWithTimeout(url, options, timeoutMs) {
        options = options || {};
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs || FETCH_TIMEOUT_MS);
        return fetch(url, Object.assign({}, options, { signal: controller.signal }))
            .finally(() => clearTimeout(timeoutId));
    }

    // Data files on GitHub raw have a copy on the public data API under the
    // same relative path. When GitHub cannot be reached, the copy is used and
    // the rest of the session asks the copy first.
    const MANIFEST_TIMEOUT_MS = 10000;
    let preferDataMirror = false;
    // The data repo can sit under two owners inside one manifest: files
    // published before its move to the organisation keep the earlier owner
    // in their URLs, newer files carry the new one. Both map to the same
    // path on the data API.
    const DATA_REPO_OWNERS = ['SOFZP', 'stakemap-sol'];
    function dataMirrorUrl(url) {
        if (typeof url !== 'string') return null;
        const githubBase = MANIFEST_URL.replace(/[^/]*$/, '');
        const mirrorBase = LIVE_DATA_URL_DEFAULT.replace(/[^/]*$/, '');
        const bases = [githubBase];
        DATA_REPO_OWNERS.forEach((owner) => {
            const b = githubBase.replace(/^(https:\/\/raw\.githubusercontent\.com\/)[^/]+\//, '$1' + owner + '/');
            if (bases.indexOf(b) === -1) bases.push(b);
        });
        for (let i = 0; i < bases.length; i++) {
            if (url.indexOf(bases[i]) === 0) return mirrorBase + url.slice(bases[i].length);
        }
        return null;
    }
    async function fetchWithMirror(url, options, timeoutMs) {
        const mirror = dataMirrorUrl(url);
        if (!mirror) return fetchWithTimeout(url, options, timeoutMs);
        // (the manifest is asked at the data API first: it keeps a file for one
        // minute, GitHub for five, and the names of all other files stand in it)
        if (preferDataMirror || url === MANIFEST_URL) {
            try {
                const viaMirror = await fetchWithTimeout(mirror, options, timeoutMs);
                if (viaMirror.ok) return viaMirror;
            } catch (_) {
                /* the copy failed too: fall through to GitHub */
            }
            return fetchWithTimeout(url, options, timeoutMs);
        }
        try {
            const resp = await fetchWithTimeout(url, options, timeoutMs);
            if (resp.ok) return resp;
            throw new Error('status ' + resp.status);
        } catch (err) {
            console.warn('[stake-dashboard] GitHub raw unavailable (' + (err && err.message) + '), using the data API copy');
            preferDataMirror = true;
            return fetchWithTimeout(mirror, options, timeoutMs);
        }
    }

    // sessionStorage cache for the small answers of the data pipeline (the
    // manifest); larger ones (the aggregated history, a snapshot) are only
    // parsed. Cache TTL is 90 seconds, which is well below the typical
    // interval at which Block E pre-aggregation runs, so a cached read should
    // always reflect a recent cluster scan.
    //
    // Why sessionStorage and not localStorage: per-tab is appropriate here,
    // we do not want a multi-day-old payload from a tab opened last week to
    // override a fresh load. Browser will also evict on tab close which is
    // exactly the lifetime we want.
    const CACHE_TTL_MS = 90 * 1000;
    const CACHE_PREFIX = 'cv:cache:';
    const CACHE_MAX_CHARS = 500000;

    async function fetchJsonWithCache(url, label, timeoutMs) {
        const cacheKey = CACHE_PREFIX + url;
        // Try cache first.
        try {
            const raw = safeStorage.getItem(cacheKey, 'session');
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && parsed.ts && (Date.now() - parsed.ts) < CACHE_TTL_MS) {
                    console.log('[stake-dashboard] cache hit for ' + (label || url));
                    return parsed.data;
                }
            }
        } catch (_) {
            /* corrupt cache entry, ignore and fall through to network */
        }
        // Cache miss or stale - fetch fresh.
        const resp = await fetchWithMirror(url, { cache: 'default' }, timeoutMs);
        if (!resp.ok) {
            // Surface real status to caller so it can decide on fallback.
            const err = new Error('Fetch failed with status ' + resp.status);
            err.status = resp.status;
            throw err;
        }
        // The text of the answer is parsed once. Only a small answer (the
        // manifest) goes into the cache: the history and a snapshot are
        // megabytes each, never fit the quota of the storage, and making a
        // second copy of their text on every load cost time and memory.
        const text = await resp.text();
        const data = JSON.parse(text);
        if (text.length <= CACHE_MAX_CHARS) {
            safeStorage.setItem(cacheKey, '{"ts":' + Date.now() + ',"data":' + text + '}', 'session');
        }
        return data;
    }
    
    // Safe storage wrapper. Edge with Tracking Prevention enabled and Firefox
    // with strict mode can throw SecurityError on storage access, which would
    // crash the entire init script if uncaught. This wrapper degrades gracefully:
    // reads return null, writes are silently dropped. Theme defaults to "light"
    // and other persisted prefs simply don't persist.
    const safeStorage = {
        getItem(key, type) {
            try {
                const store = type === 'session' ? sessionStorage : localStorage;
                return store.getItem(key);
            } catch (e) {
                console.warn('[stake-dashboard] storage blocked, using default for', key);
                return null;
            }
        },
        setItem(key, value, type) {
            try {
                const store = type === 'session' ? sessionStorage : localStorage;
                store.setItem(key, value);
            } catch (e) {
                if (e && (e.name === 'QuotaExceededError' || e.code === 22)) {
                    // Common case: latest snapshot JSON exceeds the ~5MB
                    // sessionStorage quota. Cache that key is skipped, the
                    // dashboard still works (will fetch fresh next time).
                    console.warn('[stake-dashboard] storage quota exceeded, skip cache for', key);
                }
                /* otherwise silently ignore - storage blocked by browser */
            }
        }
    };
    
    const OTHER_GROUP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/></svg>`;

    // ============================================
    // GLOBAL STATE
    // ============================================
    let latestPoolDefinitions = [];
    let nameRemap = new Map();
    let chartsToRedraw = [];
    // Pools open sorted by category (Viktor); ?sort= in the URL overrides.
    // Total active stake of the epoch on screen (the share of a pool is taken from it).
    let cvNetworkActive = 0;
    let currentSortMode = 'category';
    // (a second click on a measure flips it to smallest first)
    let currentSortAsc = false;
    let categoryOrder = [];
    let allEpochData = [];
    let epochMap = new Map();
    let latestEpochNumber = null;
    
    let validatorsData = [];
    // pool_definitions of the snapshot validatorsData came from. Needed to map
    // by_pool short names onto current group names for search, sort and badges.
    let validatorsPoolDefs = [];
    // script_info of the same snapshot (Jito metadata status for the MEV chip).
    let validatorsScriptInfo = null;
    let filteredValidators = [];
    let validatorsSortMode = 'active-stake';
    let searchQuery = '';
    let validatorsVisibleCount = firstRows();
    let liveRedraw = false;             // the running epoch is drawn again with newer numbers
    let isPoolSearchMode = false;
	let poolSortOrder = [];
    
    let currentPoolGroup = null;
    let poolValidators = [];
    // (the rows of the list on screen, and the list they were counted for)
    let poolRowsVisible = VALIDATORS_PER_PAGE;
    let poolRowsFor = '';
    let poolIndexAsked = false;   // the validators index is on its way for the ages of the list
    let poolDetailSortMode = 'pool-stake';      // or 'part:<key>': by one part of what the pool gives
    let poolPartsCame = null;                   // the list is told when the parts of the pool are there
    let poolPartPick = null;                    // a part of the stake is chosen, wherever that happens: (key) => the shares, the land and the list follow
    let poolDetailSortOrder = 'desc'; // 'desc' = the largest first, 'asc' = the smallest first
    // The validators of a pool: a list of rows or a map of bubbles (the
    // choice is kept), the map on screen, and the active stake of the pool
    // the shares in the tooltips of the bubbles are counted from.
    let poolValidatorsView = safeStorage.getItem('poolValidatorsView') === 'bubbles' ? 'bubbles' : 'list';
    let poolBubblesMap = null;
    let poolBubblesTotal = 0;
    let poolSearchQuery = '';
    let poolEpochRows = [];                     // every validator of the epoch on the page of a pool, with the names of that epoch
    let poolEpochDefs = [];
    let poolHistoryData = null;
    // script_info of the snapshot shown on the pool page (same use as above).
    let poolScriptInfo = null;
    
    const imageCache = new Map();
    const brokenImages = new Set();

    // ============================================
    // HELPERS
    // ============================================
    const formatNumber = (num, digits = 0) => 
        new Intl.NumberFormat('en-US', { 
            minimumFractionDigits: digits, 
            maximumFractionDigits: digits 
        }).format(num);
    
    const lamportsToSol = (lamports) => lamports / 1_000_000_000;
    
    const cleanText = (text) => (text === '<fill>' || !text) ? '' : text;
    
    // Thresholds sit where rounding would print "1000.0K" or "1000":
    // 999,950 becomes "1.0M", 999.5 becomes "1.0K".
    const formatCompact = (num) => {
        if (num >= 999_950) return `${(num/1_000_000).toFixed(1)}M`;
        if (num >= 999.5) return `${(num/1_000).toFixed(1)}K`;
        return num.toFixed(0);
    };
    
    // A SOL amount in two forms for a stat card: the full number, and a short
    // one that narrow screens show instead (441.74M). The tooltip with the
    // full number opens only while the short form is on screen.
    const shortSol = (sol) => sol >= 1e6 ? (sol / 1e6).toFixed(2) + 'M'
        : (sol >= 1e3 ? (sol / 1e3).toFixed(1) + 'K' : formatNumber(sol, 2));
    const numPairHtml = (sol, digits) => '<span class="cv-num-full">' + formatNumber(sol, digits) +
        '</span><span class="cv-num-short">' + shortSol(sol) + '</span>';
    // Stat cards carry the isometric icons of the StakeMap set: one file per
    // meaning, the same in both themes.
    const cardIco = (name, extraClass) => '<img class="cv-ico' + (extraClass ? ' ' + extraClass : '') +
        '" src="/brand/icons/' + name + '.webp" alt="" aria-hidden="true" width="48" height="48" decoding="async">';
    const shortTipAttr = (label, sol) => ' data-cv-tip="' + label + ': ' + formatNumber(sol, 2) +
        ' SOL" data-cv-tip-when="short"';
    // Small cells under the chart of a card: the sign of a measure, its
    // value and a small name. An odd last cell takes the whole row.
    // cells: [{ icon, label, value, tip, zero, cls }]
    function microCellsHtml(cells) {
        return '<div class="cv-cells">' + cells.map(c => '<div class="cv-cell' + (c.zero ? ' is-zero' : '') + '"' +
            (c.tip ? ' data-cv-tip="' + escapeHtml(c.tip) + '"' : '') + '>' + cardIco(c.icon) + '<span class="cv-cell-text"><b' +
            (c.cls ? ' class="' + c.cls + '"' : '') + '>' + c.value + '</b><small>' + c.label + '</small></span></div>').join('') + '</div>';
    }
    // A SOL amount as a card shows it: short from ten thousand SOL (26.67M,
    // 385.4K), whole SOL from a thousand (9,056), two decimals below.
    // exact: the text is the whole amount, so no tooltip has to repeat it.
    function cardSol(sol) {
        if (sol >= 1e4) return { text: shortSol(sol), exact: false };
        if (sol >= 1e3) return { text: formatNumber(sol, 0), exact: false };
        return { text: formatNumber(sol, 2), exact: true };
    }
    // The cell of stake on the move: a short number (the exact amount is in
    // its tooltip), muted when there is none. On a past epoch the tooltip
    // names the epoch.
    function flowCell(icon, label, lamports, epoch) {
        const sol = lamportsToSol(lamports || 0);
        const zero = !(sol >= 0.005);
        const past = epoch !== null && epoch !== undefined;
        const shown = cardSol(sol);
        return { icon, label, zero, value: zero ? '0' : shown.text,
            // (in a card the amount on the move has the colour of its direction;
            // the tiles of a pool-page row draw their own markup and stay plain)
            cls: zero ? '' : (icon === 'activating' ? 'cv-vd-pos' : (icon === 'deactivating' ? 'cv-vd-neg' : '')),
            tip: (past || !shown.exact) ? label + (past ? ' in epoch ' + epoch : '') + ': ' + formatNumber(sol, 2) + ' SOL' : '' };
    }
    // The two head cells of a card: a larger sign, the main number, its name.
    // heads: [{ icon, label, value, tip }]
    function headCellsHtml(heads) {
        return '<div class="cv-heads">' + heads.map(c => '<div class="cv-head"' + (c.tip ? ' data-cv-tip="' + escapeHtml(c.tip) + '"' : '') + '>' +
            cardIco(c.icon) + '<span class="cv-cell-text"><b>' + c.value + '</b><small>' + c.label + '</small></span></div>').join('') + '</div>';
    }
    // A share as text: one decimal from 10%, two below, "<0.01%" for a trace.
    function shareText(pct) {
        if (!(pct > 0)) return '0%';
        if (pct < 0.01) return '&lt;0.01%';
        if (pct >= 99.95) return '100%';
        return (pct >= 10 ? pct.toFixed(1) : pct.toFixed(2)) + '%';
    }
    // One sort bar for every list of the site: a small sign instead of the
    // word "Sort", then the options. The active option of a measure carries
    // a caret, and a second click on it flips the direction.
    // items: [{ attr, icon | lead, label, active, dir (it has a direction), newLine (on a wide screen it starts a line) }]
    function sortBarHtml(items, dir, tail) {
        return '<div class="cv-sort-row" data-cv-scroll="x"><span class="cv-sort-sign" data-cv-tip="Sort"><i class="fas fa-arrow-down-wide-short" aria-hidden="true"></i></span>' +
            items.map(it => (it.newLine ? '<span class="cv-sort-break" aria-hidden="true"></span>' : '') + '<button type="button" class="sort-btn' + (it.active ? ' active' : '') + '"' + (it.attr || '') + '>' +
                (it.lead || '<i class="fas ' + it.icon + '" aria-hidden="true"></i>') + '<span>' + it.label + '</span>' +
                (it.active && it.dir ? '<i class="fas ' + (dir === 'asc' ? 'fa-caret-up' : 'fa-caret-down') + ' sort-arrow" aria-hidden="true"></i>' : '') +
                '</button>').join('') + '</div>' + scrollArrowsHtml('x') + (tail || '');
    }
    // ---------- scroll hints ----------
    // A box that scrolls without a visible scrollbar (data-cv-scroll="x" or
    // "y") says so with small arrows over its faded edges: one at the far
    // edge while content waits there, one at the near edge once the box has
    // moved. A tap on an arrow moves the box by most of its size, or to the
    // very end when little is left after that. The two arrows are the
    // elements that follow the box.
    function scrollArrowsHtml(axis) {
        const icons = axis === 'y' ? ['fa-chevron-down', 'fa-chevron-up'] : ['fa-chevron-right', 'fa-chevron-left'];
        return '<button type="button" class="cv-scroll-arrow cv-scroll-next" tabindex="-1" aria-hidden="true"><i class="fas ' + icons[0] + '"></i></button>' +
            '<button type="button" class="cv-scroll-arrow cv-scroll-prev" tabindex="-1" aria-hidden="true"><i class="fas ' + icons[1] + '"></i></button>';
    }
    function scrollHintSync(box) {
        if (!box) return;
        const y = box.getAttribute('data-cv-scroll') === 'y';
        const size = y ? box.clientHeight : box.clientWidth;
        if (!size) return;
        const pos = y ? box.scrollTop : box.scrollLeft;
        const rest = (y ? box.scrollHeight : box.scrollWidth) - size - pos;
        box.classList.toggle('has-more', rest > 2);
        box.classList.toggle('has-less', pos > 2);
    }
    const scrollHintWatch = ('ResizeObserver' in window) ? new ResizeObserver(entries => entries.forEach(en => scrollHintSync(en.target))) : null;
    const scrollHintSeen = new WeakSet();
    // Call after the box got its content (and again whenever the content changes).
    function scrollHint(box) {
        if (!box) return;
        if (scrollHintWatch && !scrollHintSeen.has(box)) {
            scrollHintSeen.add(box);
            scrollHintWatch.observe(box);
        }
        scrollHintSync(box);
    }
    // (a scroll event does not bubble, but the document sees it on the way down)
    document.addEventListener('scroll', (e) => {
        const box = e.target;
        if (box && box.nodeType === 1 && box.hasAttribute('data-cv-scroll')) scrollHintSync(box);
    }, { capture: true, passive: true });
    document.addEventListener('click', (e) => {
        const arrow = e.target && e.target.closest ? e.target.closest('.cv-scroll-arrow') : null;
        if (!arrow) return;
        let box = arrow.previousElementSibling;
        while (box && !box.hasAttribute('data-cv-scroll')) box = box.previousElementSibling;
        if (!box) return;
        const y = box.getAttribute('data-cv-scroll') === 'y';
        const size = y ? box.clientHeight : box.clientWidth;
        const pos = y ? box.scrollTop : box.scrollLeft;
        const back = arrow.classList.contains('cv-scroll-prev');
        const rest = back ? pos : (y ? box.scrollHeight : box.scrollWidth) - size - pos;
        const step = Math.round(size * 0.6);
        const by = (rest - step < 48 ? rest : step) * (back ? -1 : 1);
        box.scrollBy(y ? { top: by, behavior: 'smooth' } : { left: by, behavior: 'smooth' });
    });
    // On phones the options of a sort bar are one row that scrolls sideways,
    // and the active option stays in sight.
    function sortBarSync(row, showActive) {
        if (!row || !row.clientWidth) return;
        const active = showActive ? row.querySelector('.sort-btn.active') : null;
        if (active && row.scrollWidth > row.clientWidth + 2) {
            const box = row.getBoundingClientRect();
            const a = active.getBoundingClientRect();
            if (a.left < box.left + 4) row.scrollLeft += a.left - box.left - 28;
            else if (a.right > box.right - 4) row.scrollLeft += a.right - box.right + 28;
        }
        scrollHintSync(row);
    }
    const sortBarSeen = new WeakSet();
    const sortBarWatch = ('ResizeObserver' in window)
        ? new ResizeObserver(entries => entries.forEach(en => sortBarSync(en.target.firstElementChild, true))) : null;
    function sortBarRender(bar, items, dir, tail) {
        const was = bar.firstElementChild ? bar.firstElementChild.scrollLeft : 0;
        bar.innerHTML = sortBarHtml(items, dir, tail);
        const row = bar.firstElementChild;
        row.scrollLeft = was;
        if (sortBarWatch && !sortBarSeen.has(bar)) {
            sortBarSeen.add(bar);
            sortBarWatch.observe(bar);
        }
        sortBarSync(row, true);
    }
    // The order of two amounts in a sorted list: largest first or (asc)
    // smallest first. Empty amounts (zero, unknown, or under min) always go
    // to the end, so an ascending list opens with the smallest amounts that
    // exist. Stake on the move passes min = 0.1 SOL, as everywhere on the site.
    function sortCmp(x, y, asc, min) {
        const empty = v => (min ? !(v >= min) : !(v > 0));
        const ex = empty(x);
        const ey = empty(y);
        if (ex !== ey) return ex ? 1 : -1;
        return asc ? x - y : y - x;
    }

    const shortenPubkey = (pubkey) => {
        if (!pubkey) return '';
        if (pubkey.length <= 12) return pubkey;
        return `${pubkey.slice(0, 5)}...${pubkey.slice(-4)}`;
    };
    
    const debounce = (func, timeout = 250) => {
        let timer;
        return (...args) => { 
            clearTimeout(timer); 
            timer = setTimeout(() => func.apply(this, args), timeout); 
        };
    };
    
    // The kind of a staker. (The stake of the founders stands with the large holders.)
    const kindOf = d => (/^(SOLANA_)?FOUNDERS/.test(d.group) ? 'BIG_OLD_LOCK_STAKES' : d.category || 'OTHER');
    // Stakers that are no stake pools: their pages say "Stake from this owner"
    // where the page of a pool says "Stake in this pool".
    const NO_POOLS = new Set(['COINBASE', 'KRAKEN', 'UPBIT', 'OKX', 'BINANCE_STAKING', 'ROBINHOOD', 'BITHUMB', 'COINSPOT', 'GEMINI', 'JUPITER_PERPS', 'FOUNDERS_NINE', 'FOUNDERS_THREE']);
    // How many of a kind: an exchange or a holder need not have a pool.
    const poolsCount = (n, cat) => n + (/^(CEX_POOL|BIG_OLD_LOCK_STAKES|OTHER)$/.test(cat) ? ' staker' : ' pool') + (n === 1 ? '' : 's');
    // The kinds of stakers by name: several of them, and one of them (the same
    // names as on the pages for search, src/lib/edge/kit.mjs).
    const CATEGORY_NAMES = {
        DELEGATION_PROGRAMS: ['Delegation programs', 'Delegation program'],
        PERFORMANCE_POOLS: ['Performance pools', 'Performance pool'],
        COMMUNITY_POOLS: ['Community pools', 'Community pool'],
        PAID_STAKEPOOLS: ['Paid stake pools', 'Paid stake pool'],
        PRIVATE_STAKEPOOLS: ['Private stake pools', 'Private stake pool'],
        CEX_POOL: ['Exchanges', 'Exchange'],
        DEX_POOL: ['DeFi protocols', 'DeFi protocol'],
        MINOR_POOLS: ['Small pools', 'Small pools'],
        OWN_STAKES: ['Self-stake', 'Self-stake'],
        BIG_OLD_LOCK_STAKES: ['Large holders', 'Large holders'],
        OTHER: ['Other', 'Other']
    };
    const categoryName = (key, one) => {
        const known = CATEGORY_NAMES[key || 'OTHER'];
        if (known) return known[one ? 1 : 0];
        const words = String(key).replace(/_/g, ' ').toLowerCase();
        return words.charAt(0).toUpperCase() + words.slice(1);
    };
    // (an owner of several programs or pools gets the plural, an exchange is one however it stakes)
    const categoryOf = g => categoryName(g.category, g.category === 'CEX_POOL' || !cvOwners.has(g.name));
    
    const isValidHttpUrl = (string) => {
        if (!string) return false;
        let url;
        try {
            url = new URL(string);
        } catch (_) {
            return false;
        }
        return url.protocol === "http:" || url.protocol === "https:";
    };

    // ============================================
    // SAFE HTML, STAKE THRESHOLD, VALIDATOR META (v2.3.0)
    // ============================================
    // Strings from the chain (validator name, icon URL, details, website) and
    // from the page URL (search query) are untrusted: anyone can publish
    // validator info and anyone can craft a link. Everything of that kind is
    // escaped before it reaches innerHTML or an attribute.
    const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    const escapeHtml = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, ch => HTML_ESCAPES[ch]);

    // One rule for "this stake counts", shared by pool cards, the network
    // summary, validator pool badges, search and pool pages: active OR
    // activating stake reaches MIN_ACTIVE_STAKE. The aggregator applies the
    // same rule to pool_stats.validator_count, so live and history agree.
    const meetsStakeThreshold = (active, activating) =>
        (active || 0) >= MIN_ACTIVE_STAKE || (activating || 0) >= MIN_ACTIVE_STAKE;

    // A published name counts as a name unless it is just a pubkey.
    const PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
    const hasRealName = (name) => {
        const n = typeof name === 'string' ? name.trim() : '';
        return !!(n && !PUBKEY_RE.test(n));
    };

    // Basis points -> percent label: 500 -> "5%", 450 -> "4.5%", 425 -> "4.25%".
    function formatBpsPercent(bps) {
        if (typeof bps !== 'number' || !isFinite(bps)) return null;
        const pct = bps / 100;
        const text = Number.isInteger(pct) ? String(pct) : pct.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
        return text + '%';
    }

    // Inflation commission in bps: commission_bps (checker 6.1+) first, then the
    // percent field, which may be fractional.
    function metaCommissionBps(meta) {
        if (!meta) return null;
        if (typeof meta.commission_bps === 'number') return meta.commission_bps;
        if (typeof meta.commission === 'number') return Math.round(meta.commission * 100);
        return null;
    }

    // MEV commission in bps plus the reason when it is missing. meta.jito is
    // null when the validator is not in Jito's list or when the Jito API failed
    // with no cache; script_info.jito_metadata.status tells the two apart.
    // A Jito validator without a value has produced no blocks yet this epoch.
    function metaMevInfo(meta, scriptInfo) {
        const jm = scriptInfo && scriptInfo.jito_metadata ? scriptInfo.jito_metadata : null;
        const status = jm ? jm.status : null;
        const jito = meta ? meta.jito : null;
        let bps = null;
        let note = '';
        // (brief: the same reason in the two or three words of a value)
        let brief = '';
        if (!jito) {
            if (status === 'unavailable') { note = 'Jito data unavailable right now'; brief = 'no Jito data'; }
            else if (status === 'ok' || status === 'cached') { note = 'not running Jito'; brief = 'not running Jito'; }
            else { note = 'not running Jito or no Jito data'; brief = 'no Jito data'; }
        } else if (typeof jito.mev_commission_bps === 'number') {
            bps = jito.mev_commission_bps;
        } else {
            note = 'not reported yet, no blocks produced this epoch';
            brief = 'not reported yet';
        }
        let cachedNote = '';
        if (status === 'cached' && jm && typeof jm.cache_age_seconds === 'number') {
            cachedNote = 'Jito data as of ' + Math.max(1, Math.round(jm.cache_age_seconds / 60)) + ' min ago';
        }
        return { bps, note, brief, cachedNote };
    }

    // Client version string from the CLI; "unknown" = not reported at scan time.
    function metaVersion(meta) {
        const v = meta && typeof meta.version === 'string' ? meta.version.trim() : '';
        return v && v.toLowerCase() !== 'unknown' ? v : null;
    }

    // ============================================
    // CLIENT LOGOS (official marks, served from /dashboard-assets/clients/)
    // ============================================
    // Marks sit directly in the chip, no plates. Monochrome marks flip with
    // the theme (invert: 'dark' = inverted on the dark theme, 'light' = on the
    // light theme); colour marks stay as they are. Hybrids and BAM builds show
    // two marks side by side (base + component).
    const CLIENT_ASSET_BASE = '/dashboard-assets/clients/';
    const CLIENT_LOGOS = {
        jito:       { src: 'jito.svg',       shape: 'word', invert: 'light' },
        bam:        { src: 'bam.svg',        invert: 'dark' },
        firedancer: { src: 'firedancer.svg' },
        agave:      { src: 'anza.png',       invert: 'light' },
        harmonic:   { src: 'harmonic.svg',   shape: 'wide', invert: 'dark' },
        rakurai:    { src: 'rakurai.png' },
        raiku:      { src: 'raiku.png',      invert: 'light' },
        syndica:    { src: 'syndica.png' },
        paladin:    { src: 'paladin.png',    invert: 'dark' },
        overclock:  { src: 'overclock.png' }
    };
    // CLI clientId, normalized (lower case, letters and digits) -> display.
    // AgaveBam is shown as "Jito BAM": validators install Jito and connect it
    // to BAM; when the connection drops the CLI reports JitoLabs again.
    const CLIENTS = {
        agave:              { name: 'Agave', logos: ['agave'] },
        agavebam:           { name: 'Jito BAM', logos: ['jito', 'bam'], note: 'Jito client connected to BAM' },
        jitobam:            { name: 'Jito BAM', logos: ['jito', 'bam'], note: 'Jito client connected to BAM' },
        jitolabs:           { name: 'Jito', logos: ['jito'] },
        jito:               { name: 'Jito', logos: ['jito'] },
        harmonicagave:      { name: 'Harmonic Agave', logos: ['harmonic', 'agave'], note: 'Harmonic build on Agave' },
        harmonicfiredancer: { name: 'Harmonic Firedancer', logos: ['harmonic', 'firedancer'], note: 'Harmonic build on Firedancer' },
        firedancer:         { name: 'Firedancer', logos: ['firedancer'] },
        firebam:            { name: 'Firedancer BAM', logos: ['firedancer', 'bam'], note: 'Firedancer connected to BAM' },
        frankendancer:      { name: 'Frankendancer', logos: ['firedancer', 'agave'], note: 'Firedancer + Agave hybrid' },
        rakurai:            { name: 'Rakurai', logos: ['rakurai'] },
        raiku:              { name: 'Raiku', logos: ['raiku'] },
        sig:                { name: 'Sig', logos: ['syndica'], note: 'Sig client by Syndica' },
        paladin:            { name: 'Paladin', logos: ['paladin'] },
        agavepaladin:       { name: 'Paladin', logos: ['paladin'] },
        mithril:            { name: 'Mithril', logos: ['overclock'], note: 'Mithril client by Overclock' }
    };

    // meta.client -> { name, logos, note, kind } or null when the snapshot has
    // no client field. "Unknown" and "Unknown(NNNN)" are one unknown client (the
    // number differs between RPC nodes and is never shown); any other new
    // string is shown as it is, with a generic mark, until it gets a logo.
    function resolveClient(raw) {
        if (typeof raw !== 'string' || !raw.trim()) return null;
        const s = raw.trim();
        if (/^unknown/i.test(s)) return { name: 'Unknown client', logos: [], kind: 'unknown', note: 'The CLI does not recognize this client' };
        const c = CLIENTS[s.toLowerCase().replace(/[^a-z0-9]/g, '')];
        if (c) return { name: c.name, logos: c.logos, note: c.note || '', kind: 'known' };
        return { name: s, logos: [], kind: 'new', note: 'No logo yet' };
    }

    function clientMarksHtml(client) {
        if (client.kind !== 'known') {
            const icon = client.kind === 'unknown' ? 'fa-question' : 'fa-cube';
            return '<span class="cv-client-logos"><span class="cv-client-mark is-generic"><i class="fas ' + icon +
                '" aria-hidden="true"></i></span></span>';
        }
        return '<span class="cv-client-logos">' + client.logos.map(k => {
            const l = CLIENT_LOGOS[k];
            if (!l) return '';
            const cls = 'cv-client-mark' + (l.shape ? ' is-' + l.shape : '') + (l.invert ? ' inv-' + l.invert : '');
            return '<span class="' + cls + '"><img src="' + CLIENT_ASSET_BASE + l.src + '?v=' + DASHBOARD_VERSION +
                '" alt="" loading="lazy" decoding="async"></span>';
        }).join('') + '</span>';
    }

    // ============================================
    // SEARCH HELPERS (validators list and pool page table share them)
    // ============================================
    // Names and keys are Latin, so Cyrillic in a query means the keyboard
    // layout was not switched: each Ukrainian or Russian key maps back to the
    // Latin character on the same key.
    const LAYOUT_CYR = '\u0439\u0446\u0443\u043a\u0435\u043d\u0433\u0448\u0449\u0437\u0445\u0457\u044a' +
        '\u0444\u0456\u044b\u0432\u0430\u043f\u0440\u043e\u043b\u0434\u0436\u0454\u044d' +
        '\u044f\u0447\u0441\u043c\u0438\u0442\u044c\u0431\u044e\u0451\u0491';
    const LAYOUT_LAT = "qwertyuiop[]]assdfghjkl;''zxcvbnm,.``";
    function fixKeyboardLayout(text) {
        if (!/[\u0400-\u04ff]/.test(text)) return text;
        let out = '';
        for (const ch of text) {
            const lower = ch.toLowerCase();
            const i = LAYOUT_CYR.indexOf(lower);
            if (i < 0) { out += ch; continue; }
            out += ch === lower ? LAYOUT_LAT[i] : LAYOUT_LAT[i].toUpperCase();
        }
        return out;
    }

    function splitSearchTerms(query) {
        return fixKeyboardLayout(query || '').toLowerCase().split('+').map(t => t.trim()).filter(t => t.length > 0);
    }

    // Text a validator is matched against: base = name and keys; full adds the
    // client (display name and CLI id), the version and the word "delinquent".
    function validatorSearchText(v) {
        const info = v.info || {};
        const meta = v.meta || {};
        // Former names (validators index, once it has loaded) match as well.
        const former = cvNamesFor(info.vote_pubkey).concat(cvFormerIds(cvIndexByVote ? cvIndexByVote.get(info.vote_pubkey) : null));
        const base = [info.name || '', info.identity_pubkey || '', info.vote_pubkey || ''].concat(former).join(' ').toLowerCase();
        const extra = [];
        const client = resolveClient(meta.client);
        if (client) extra.push(client.name);
        if (typeof meta.client === 'string') extra.push(meta.client);
        if (typeof meta.version === 'string') extra.push(meta.version);
        if (meta.delinquent === true) extra.push('delinquent');
        return { base, full: (base + ' ' + extra.join(' ')).toLowerCase() };
    }

    // One-letter labels of the commission chip: C = commission (inflation
    // rewards), M = MEV commission; B = block revenue commission joins when
    // validators start setting it. Change the letters here only.
    const COMMISSION_LABELS = { inflation: 'C', mev: 'M', block: 'B' };

    // Compact meta line under the validator keys: [delinquent] [I | M] [client].
    // Missing values show "-" with the reason in the tooltip, never "null".
    // Snapshots without metadata (before epoch 1042) show no line at all.
    // The client chip takes the client tile once the pipeline publishes the
    // client name; until then it shows the version alone.
    function buildMetaChipsHtml(meta, scriptInfo) {
        if (!meta) return '';
        const chips = [];
        const delinquent = meta.delinquent === true;
        if (delinquent) {
            chips.push('<span class="cv-chip cv-chip-delinquent" data-cv-tip="Delinquent: not voting at the time of this snapshot">' +
                '<span class="cv-seg"><i class="fas fa-plug-circle-xmark" aria-hidden="true"></i>Delinquent</span></span>');
        }

        const L = COMMISSION_LABELS;
        const cText = formatBpsPercent(metaCommissionBps(meta));
        const mev = metaMevInfo(meta, scriptInfo);
        const mText = formatBpsPercent(mev.bps);
        // Each value answers for itself: its own tooltip names it in full.
        const mevTip = ['MEV commission: ' + (mText || mev.note)];
        if (mev.cachedNote) mevTip.push(mev.cachedNote);
        const seg = (label, text, tip) => '<span class="cv-seg' + (text ? '' : ' is-missing') + '" data-cv-tip="' + escapeHtml(tip.join('\n')) + '">' +
            '<span class="cv-seg-label">' + label + '</span>' + escapeHtml(text || '-') + '</span>';
        chips.push('<span class="cv-chip cv-chip-fees">' +
            seg(L.inflation, cText, ['Commission: ' + (cText || 'not reported')]) + seg(L.mev, mText, mevTip) + '</span>');

        const ver = metaVersion(meta);
        const client = resolveClient(meta.client);
        const namedClient = client && client.kind !== 'unknown';
        if (ver || namedClient || !delinquent) {
            const tip = [client ? client.name + (ver ? ' ' + ver : '') : (ver ? 'Client version ' + ver : 'Client version not reported')];
            if (client && client.note) tip.push(client.note);
            chips.push('<span class="cv-chip cv-chip-client' + (ver || client ? '' : ' is-missing') + '" data-cv-tip="' +
                escapeHtml(tip.join('\n')) + '"><span class="cv-seg">' + (client ? clientMarksHtml(client) : '') +
                (ver || !client ? '<span class="cv-client-ver">' + escapeHtml(ver || '-') + '</span>' : '') + '</span></span>');
        }
        return '<div class="cv-meta">' + chips.join('') + '</div>';
    }

    // Copy controls. Keys show the short form and copy the full key; names get
    // an icon button. Clicks are handled in one capture listener further down.
    const COPY_ICONS = '<i class="fas fa-copy cv-copy-icon" aria-hidden="true"></i>' +
        '<i class="fas fa-check cv-copied-icon" aria-hidden="true"></i>';

    // Tooltips of copy controls are the shared glass tooltip, shown where a
    // pointer can hover (on a touch screen a tap is the copy itself).
    const CV_CAN_HOVER = !!(window.matchMedia && window.matchMedia('(hover: hover)').matches);
    const cvHoverTip = (escapedText) => CV_CAN_HOVER ? ' data-cv-tip="' + escapedText + '"' : '';
    function copyButtonHtml(text, label) {
        const l = escapeHtml(label);
        return '<button type="button" class="cv-copy-btn" data-cv-copy="' + escapeHtml(text) + '"' + cvHoverTip(l) +
            ' aria-label="' + l + '">' + COPY_ICONS + '</button>';
    }

    function keyTokenHtml(label, key) {
        const k = escapeHtml(key);
        return '<button type="button" class="cv-key" data-cv-copy="' + k + '"' + cvHoverTip(k) + ' aria-label="Copy ' +
            escapeHtml(label) + ' key"><span class="cv-key-label">' + escapeHtml(label) + '</span>' +
            '<span class="cv-key-val">' + escapeHtml(shortenPubkey(key)) + '</span>' + COPY_ICONS + '</button>';
    }
    // A key as a round sign: the kind and the whole key are in its tooltip,
    // a click copies the key and says so for a moment.
    // kind: 'Staker', 'Withdrawer', 'Identity', 'Vote account'.
    function keySignHtml(kind, key, glyph) {
        const k = escapeHtml(key);
        return '<button type="button" class="cv-key cv-key-ico" data-cv-copy="' + k + '"' +
            cvHoverTip(escapeHtml(kind + ' key') + '\n' + k + '\nClick to copy') + ' data-cv-copied="' + escapeHtml(kind + ' key copied') + '\n' + k +
            '" aria-label="' + escapeHtml('Copy the ' + kind.toLowerCase() + ' key ') + k + '"><i class="fas ' + glyph + ' cv-key-glyph" aria-hidden="true"></i>' +
            '<i class="fas fa-check cv-copied-icon" aria-hidden="true"></i></button>';
    }
    // The two keys of a validator in a list row: identity, then vote account.
    function validatorKeySignsHtml(identity, vote) {
        if (!identity && !vote) return '';
        return '<span class="cv-key-signs">' + (identity ? keySignHtml('Identity', identity, 'fa-key') : '') +
            (vote ? keySignHtml('Vote account', vote, 'fa-check-to-slot') : '') + '</span>';
    }
    // The keys of a validator on its own page: the sign of a key (a key for
    // the identity, a ballot box for the vote account) and the key itself in
    // one chip. A wide header shows the whole key, a narrow one its short
    // form (compact: always the short form, as in the list of changes); the
    // tooltip names the kind and a click copies, as in the lists.
    function keyChipHtml(kind, label, key, icon, compact) {
        const k = escapeHtml(key);
        return '<button type="button" class="cv-key cv-keychip' + (compact ? ' is-compact' : '') + '" data-cv-copy="' + k + '"' +
            cvHoverTip(escapeHtml(kind + ' key') + '\n' + k + '\nClick to copy') + ' data-cv-copied="' + escapeHtml(kind + ' key copied') + '\n' + k +
            '" aria-label="' + escapeHtml('Copy the ' + kind.toLowerCase() + ' key ') + k + '">' + cardIco(icon, 'cv-keychip-ico') +
            (label ? '<span class="cv-key-label">' + escapeHtml(label) + '</span>' : '') +
            (compact ? '' : '<span class="cv-key-val cv-key-full">' + k + '</span>') +
            '<span class="cv-key-val cv-key-short">' + escapeHtml(shortenPubkey(key)) + '</span>' + COPY_ICONS + '</button>';
    }
    function validatorKeyChipsHtml(identity, vote) {
        return (identity ? keyChipHtml('Identity', 'ID', identity, 'key-identity') : '') +
            (vote ? keyChipHtml('Vote account', 'Vote', vote, 'key-vote') : '');
    }

    // ============================================
    // BLOCK B: LOGO THEME-VARIANT SYSTEM
    // ============================================
    // Looks for {basename}_light.{ext} on light theme and {basename}_dark.{ext}
    // on dark theme, falls back to the default URL when a variant is missing.
    // Only checks the same extension as the default logo (1 HEAD per pool).
    // Results cached in sessionStorage, so a theme switch re-running the scan
    // stays instant after the first pass.
    
    const LOGO_VARIANT_CACHE_KEY = 'logoVariantCache:v1';
    
    // In-memory mirror of sessionStorage for synchronous access during rendering
    let logoVariantCache = (() => {
        try {
            const raw = sessionStorage.getItem(LOGO_VARIANT_CACHE_KEY);
            return raw ? JSON.parse(raw) : {};
        } catch (_) {
            return {};
        }
    })();
    
    function persistLogoVariantCache() {
        try {
            // Persist ONLY positive results (variants confirmed to exist).
            // Negative results stay in memory for the rest of this session
            // (avoids re-probing the same URL on every theme change), but on
            // reload or next tab open we retry from scratch. This is critical
            // because a transient probe failure (CDN rate limit, slow connection,
            // GitHub raw 429) would otherwise be cached forever as "_light does
            // not exist" - making the dashboard show the wrong default logo
            // even after the underlying issue is fixed.
            const positives = {};
            for (const key in logoVariantCache) {
                if (logoVariantCache[key] === true) {
                    positives[key] = true;
                }
            }
            sessionStorage.setItem(LOGO_VARIANT_CACHE_KEY, JSON.stringify(positives));
        } catch (_) {
            // Quota exceeded or storage unavailable - keep in-memory only
        }
    }
    
    // Split URL into base and extension. Returns null if not a valid image URL.
    function splitLogoUrl(url) {
        if (!isValidHttpUrl(url)) return null;
        const match = url.match(/^(.+)\.([a-zA-Z0-9]+)(\?.*)?$/);
        if (!match) return null;
        return { base: match[1], ext: match[2], query: match[3] || '' };
    }
    
    // Build variant URL: replace "xxx.png" with "xxx_light.png" (or _dark)
    function buildVariantUrl(defaultUrl, suffix) {
        const parts = splitLogoUrl(defaultUrl);
        if (!parts) return null;
        return `${parts.base}_${suffix}.${parts.ext}${parts.query}`;
    }
    
    // Probe a URL by attempting to load it as an image. Works without CORS
    // (images are no-cors by default for cross-origin reads) and results are
    // cached by the browser's image cache, so a found variant can be swapped
    // into <img src> instantly without a second network trip.
    //
    // Timeout (5s) protects against a single hung load blocking the entire
    // Promise.all in scanLogoVariants. On timeout we resolve as "not found"
    // for this session - persistLogoVariantCache will not save the negative,
    // so next page load retries.
    function checkImageExists(url) {
        if (!url) return Promise.resolve(false);
        if (Object.prototype.hasOwnProperty.call(logoVariantCache, url)) {
            return Promise.resolve(logoVariantCache[url]);
        }
        return new Promise(resolve => {
            const img = new Image();
            let settled = false;
            const done = (exists) => {
                if (settled) return;
                settled = true;
                logoVariantCache[url] = exists;
                resolve(exists);
            };
            const timer = setTimeout(() => done(false), 5000);
            img.onload = () => { clearTimeout(timer); done(true); };
            img.onerror = () => { clearTimeout(timer); done(false); };
            img.src = url;
        });
    }
    
    // The logos of the registry from the address of the data (imgs_url of the
    // manifest, v3.19.0). Its index.json names every logo with a short checksum
    // and those that are there small as well (WebP, 192 px): no trying of _light
    // and _dark names, a few KB for each logo, and a long life in the cache of
    // the browser, since the address changes with the picture. A manifest or a
    // logo without it goes the way of before.
    const REGISTRY_LOGO = /^https:\/\/raw\.githubusercontent\.com\/stakemap-sol\/Solana-Stake-Pools-Research\/(?:refs\/heads\/)?main\/imgs\/([\w.-]+)\.(\w+)$/;
    let ownLogos = null;                // { base, files, small, side }
    const ownLogoBack = new Map();      // the address of ours -> the one in the registry
    const ownLogoFailed = new Set();
    function ownLogoUrl(url, isDark) {
        const m = ownLogos && REGISTRY_LOGO.exec(url);
        if (!m) return null;
        const stem = [m[1] + (isDark ? '_dark' : '_light'), m[1]].find(x => ownLogos.files[x + '.' + m[2]]);
        if (!stem) return null;
        const file = stem + '.' + m[2];
        const own = ownLogos.base + (ownLogos.small.has(stem) ? ownLogos.side + '/' + stem + '.webp' : file) + '?v=' + ownLogos.files[file];
        if (ownLogoFailed.has(own)) return null;
        ownLogoBack.set(own, url);
        return own;
    }
    function loadOwnLogos(manifest) {
        if (!manifest || typeof manifest.imgs_url !== 'string' || !manifest.imgs_url) return Promise.resolve();
        const base = dataApiUrl(manifest.imgs_url).replace(/\/?$/, '/');
        return fetchJsonWithCache(base + 'index.json', 'logos', 5000).then(d => {
            if (!d || !d.files || !Array.isArray(d.small)) return;
            ownLogos = { base, files: d.files, small: new Set(d.small), side: Number(d.size) || 192 };
            refreshAllPoolLogos(document.body.classList.contains('dark-theme-body'));
        }).catch(err => console.warn('[stake-dashboard] logos come from the registry:', err && err.message));
    }
    // One of ours that does not come: the registry has it.
    document.addEventListener('error', (e) => {
        const img = e.target;
        const src = img && img.tagName === 'IMG' ? img.getAttribute('src') : '';
        if (!src || !ownLogoBack.has(src)) return;
        ownLogoFailed.add(src);
        img.setAttribute('src', ownLogoBack.get(src));
    }, true);

    // Synchronous resolver: returns the variant URL if we already know it exists,
    // otherwise returns the default URL. Used during rendering where we cannot await.
    function resolveLogoUrlSync(defaultUrl, isDark, isoSize) {
        if (!isValidHttpUrl(defaultUrl)) return defaultUrl;
        // A place that has room for the isometric sprite passes its size.
        if (isoSize) {
            const iso = isoLogoUrl(defaultUrl, isDark, isoSize);
            if (iso) return iso;
        }
        const own = ownLogoUrl(defaultUrl, isDark);
        if (own) return own;
        const suffix = isDark ? 'dark' : 'light';
        const variantUrl = buildVariantUrl(defaultUrl, suffix);
        if (!variantUrl) return defaultUrl;
        if (logoVariantCache[variantUrl] === true) return variantUrl;
        return defaultUrl;
    }
    
    // Scan all pool definitions for theme-variant existence. Runs in parallel.
    // After the scan completes, calls onUpdate so renderers can swap img.src.
    function scanLogoVariants(isDark, onUpdate) {
        if (!Array.isArray(latestPoolDefinitions) || latestPoolDefinitions.length === 0) return;
        if (ownLogos) {                 // (every variant is known)
            if (typeof onUpdate === 'function') onUpdate();
            return;
        }
        const suffix = isDark ? 'dark' : 'light';
        
        // Clear negative cache entries before scan so URLs that failed earlier
        // in this session get re-probed. Positive entries stay - a variant
        // that exists at start of session does not disappear mid-session.
        // This pairs with persistLogoVariantCache only saving positives:
        // negatives never persist beyond a tab close, and never persist past
        // a theme switch within a single tab.
        for (const key in logoVariantCache) {
            if (logoVariantCache[key] === false) {
                delete logoVariantCache[key];
            }
        }
        
        // Deduplicate variant URLs across all pool defs
        const variantUrls = new Set();
        latestPoolDefinitions.forEach(def => {
            const url = String(def.image || '').indexOf(window.location.origin) === 0 ? null : buildVariantUrl(def.image, suffix);
            if (url && !(url in logoVariantCache)) {
                variantUrls.add(url);
            }
        });
        
        if (variantUrls.size === 0) {
            // Everything cached already - just refresh DOM
            if (typeof onUpdate === 'function') onUpdate();
            return;
        }
        
        Promise.all(Array.from(variantUrls).map(u => checkImageExists(u)))
            .then(() => {
                persistLogoVariantCache();
                if (typeof onUpdate === 'function') onUpdate();
            });
    }
    
    // Swap src on every rendered pool logo img based on current theme cache.
    // Each logo img must carry data-logo-default with the original URL so we
    // know what to resolve from on subsequent theme switches.
    function refreshAllPoolLogos(isDark) {
        document.querySelectorAll('img[data-logo-default]').forEach(img => {
            const defaultUrl = img.dataset.logoDefault;
            const resolved = resolveLogoUrlSync(defaultUrl, isDark, img.dataset.logoIso);
            // Compare with the attribute: img.src is always absolute, a
            // sprite path is not.
            if (img.getAttribute('src') !== resolved && img.src !== resolved) img.src = resolved;
        });
        document.querySelectorAll('img[data-logo-stem]').forEach(img => {
            const url = isoStemUrl(img.dataset.logoStem, isDark, img.dataset.logoIso);
            if (url && img.getAttribute('src') !== url) img.src = url;
        });
    }

    // ============================================
    // ISOMETRIC POOL SPRITES
    // ============================================
    // The wrapper page lists the sprites it ships in window.CV_ISO_LOGOS
    // ({ base, v, stems }). A sprite is keyed by the stem of the registry
    // image file: imgs/jpool.svg -> jpool.webp. Theme variants follow the
    // flat logos: <stem>_light on the light theme, <stem>_dark on the dark
    // one. Sprites are drawn only where a logo has room (about 36 px and
    // up): the 3D detail is unreadable below that, and there the flat logo
    // stays. A pool without a sprite, or a sprite that fails to load, shows
    // the flat logo with its plate.
    const ISO_LOGOS = (() => {
        const cfg = window.CV_ISO_LOGOS;
        if (!cfg || !cfg.base || !Array.isArray(cfg.stems) || cfg.stems.length === 0) return null;
        return { base: String(cfg.base), v: String(cfg.v || ''), stems: new Set(cfg.stems) };
    })();
    const isoLogoFailed = new Set();

    // Pools whose sign is drawn while the registry still names the plain picture.
    const SIGNS_AHEAD = { IA_SOL: 'iasol', PHASE_YIELD: 'yield', FUSE_SOL: 'fusesol', HYLO_SOL_PLUS: 'hylosol_plus' };
    const signsAhead = defs => {
        (defs || []).forEach(d => {
            const sign = d && SIGNS_AHEAD[d.group];
            if (sign && ISO_LOGOS && ISO_LOGOS.stems.has(sign) && String(d.image || '').indexOf(sign + '.') < 0) d.image = new URL(ISO_LOGOS.base + '256/' + sign + '.webp', window.location.href).href;
        });
        return defs;
    };
    function isoStemUrl(stem, isDark, size) {
        if (!ISO_LOGOS || !size || !stem) return null;
        // (on a tile, that is in a large size, the coin of JupSOL reads better than its pale lines, and
        // the white letters of Bybit better than the grey ones: the deck of its ark is dark)
        const variant = stem + (isDark || ((stem === 'jupsol' || stem === 'bbsol') && Number(size) > 96) ? '_dark' : '_light');
        const pick = ISO_LOGOS.stems.has(variant) ? variant : (ISO_LOGOS.stems.has(stem) ? stem : null);
        if (!pick) return null;
        const path = ISO_LOGOS.base + (Number(size) > 96 ? '256' : '96') + '/' + encodeURIComponent(pick) + '.webp';
        if (isoLogoFailed.has(path)) return null;
        return path + (ISO_LOGOS.v ? '?v=' + ISO_LOGOS.v : '');
    }
    function isoLogoUrl(defaultUrl, isDark, size) {
        if (!ISO_LOGOS || !size) return null;
        const parts = splitLogoUrl(defaultUrl);
        if (!parts) return null;
        let stem = parts.base.substring(parts.base.lastIndexOf('/') + 1);
        try { stem = decodeURIComponent(stem); } catch (_) { /* keep the raw stem */ }
        return isoStemUrl(stem, isDark, size);
    }
    // "Other Stakes" has no image in the registry; its sprite is the one
    // named "other". The image goes in front of the group glyph, which stays
    // in the markup as the fallback.
    function otherIsoImg(size) {
        const url = isoStemUrl('other', document.body.classList.contains('dark-theme-body'), size);
        return url ? '<img src="' + url + '" data-logo-stem="other" data-logo-iso="' + Number(size) + '" alt="">' : '';
    }

    // POOL PLOTS BEGIN
    // A pool's sprite stands on a tile of the map: on its card of the Pools
    // tab, on its card of a validator page and in the header of its own page.
    // Sizes and places are in units of the plot's width; the plot's height
    // is PLOT_BOX_H of its width.
    const PLOT_BOX_H = 0.9;
    // A usual logo takes up to 0.56 of the plot's width and 0.50 of its
    // height. A logo much wider than tall (Jito, Bybit) gets more of the
    // width, up to 0.82, and stands a little higher, so its ends stay on the
    // tile. Returns the width, the height and the bottom line of the drawing.
    function plotSpriteRule(aspect) {
        let w = Math.min(0.82, Math.max(0.56, 0.56 + (aspect - 1.45) * 0.27));
        let h = w / aspect;
        if (h > 0.50) { h = 0.50; w = h * aspect; }
        const bottom = Math.min(0.68, Math.max(0.60, 0.53 + 0.285 * (1 - 0.85 * w)));
        return { w, h, bottom };
    }
    // Sprite files differ in how much empty space surrounds the drawing, so
    // the drawn part is measured once per file and the sprite is placed by it.
    const plotBoxCache = new Map();
    function plotSpriteBox(img) {
        const key = (img.currentSrc || img.src || '').split('?')[0];
        if (plotBoxCache.has(key)) return plotBoxCache.get(key);
        let box = null;
        try {
            const w = img.naturalWidth, h = img.naturalHeight;
            if (w && h) {
                const c = document.createElement('canvas');
                c.width = w; c.height = h;
                const ctx = c.getContext('2d', { willReadFrequently: true });
                ctx.drawImage(img, 0, 0);
                const data = ctx.getImageData(0, 0, w, h).data;
                let x0 = w, y0 = h, x1 = -1, y1 = -1;
                for (let y = 0; y < h; y++) {
                    for (let x = 0; x < w; x++) {
                        if (data[(y * w + x) * 4 + 3] > 12) {
                            if (x < x0) x0 = x;
                            if (x > x1) x1 = x;
                            if (y < y0) y0 = y;
                            if (y > y1) y1 = y;
                        }
                    }
                }
                if (x1 >= x0 && y1 >= y0) box = { w, h, x0, y0, x1: x1 + 1, y1: y1 + 1 };
            }
        } catch (_) {
            box = null;
        }
        plotBoxCache.set(key, box);
        return box;
    }
    const PLOT_SPRITE_PROPS = ['width', 'height', 'left', 'top', 'bottom', 'max-height'];
    function plotPlaceSprite(img) {
        if (!img || !img.complete || !img.naturalWidth) return;
        const plot = img.parentElement;
        if (!plot || !plot.classList.contains('cv-plot')) return;
        // The flat logo standing in for a sprite keeps the plain look.
        const b = (img.getAttribute('src') || '').indexOf('/pool-logos/') === 0 ? plotSpriteBox(img) : null;
        if (!b) {
            PLOT_SPRITE_PROPS.forEach(p => img.style.removeProperty(p));
            return;
        }
        const cw = b.x1 - b.x0, ch = b.y1 - b.y0;
        const rule = plotSpriteRule(cw / ch);
        const s = rule.w / cw;
        // (set as important: the image of a pool page has fixed sizes in its base styles)
        const set = (prop, value) => img.style.setProperty(prop, value, 'important');
        set('width', (b.w * s * 100).toFixed(2) + '%');
        set('height', 'auto');
        set('left', ((0.5 - (b.x0 + cw / 2) * s) * 100).toFixed(2) + '%');
        set('top', ((rule.bottom - b.y1 * s) / PLOT_BOX_H * 100).toFixed(2) + '%');
        set('bottom', 'auto');
        set('max-height', 'none');
    }
    document.addEventListener('load', (e) => {
        const img = e.target;
        if (img && img.tagName === 'IMG' && img.dataset && img.dataset.logoIso && img.parentElement &&
            img.parentElement.classList.contains('cv-plot')) { plotPlaceSprite(img); plotWatch(img.parentElement, img); }
        // (a tile of its own is there: the plain one under it steps aside)
        else if (img && img.classList && img.classList.contains('cv-plot-tile') && img.parentElement) img.parentElement.classList.add('has-tile');
    }, true);

    // The sign floats a little over its land (v3.12.2), only where it is on
    // screen. Its place on the way comes from the clock and from the name of
    // the picture, so a card that is drawn again goes on where it was.
    const FLOAT_S = 5;                  // (seconds, as in cv-float; a sign is up to 1000 thousandths of it ahead)
    // (when nobody has touched the page for a minute the signs rest, and the
    // clock of their way rests with them)
    let floatRest = 0;
    let floatRestFrom = 0;
    function floatSleep(on) {
        const root = document.getElementById('stake-pool-dashboard');
        if (!root || !!floatRestFrom === on) return;
        root.classList.toggle('is-resting', on);
        if (on) { floatRestFrom = performance.now(); return; }
        floatRest += performance.now() - floatRestFrom;
        floatRestFrom = 0;
    }
    // All ways begin at one moment of the clock of the page, each sign a bit
    // further on by its name: whatever is drawn anew or comes back on screen
    // goes on where it would be.
    function floatOn(plots) {
        plots.forEach(plot => plot.classList.add('is-live'));
        plots.forEach(plot => {
            if (!plot.getAnimations) return;
            const from = floatRest - Number(plot.dataset.float) * FLOAT_S;
            plot.getAnimations({ subtree: true }).forEach(way => {
                if (!/^cv-float/.test(way.animationName || '')) return;
                if (floatRestFrom) way.currentTime = floatRestFrom - from; else way.startTime = from;
            });
        });
    }
    const plotWatcher = 'IntersectionObserver' in window ? new IntersectionObserver(list => {
        list.filter(x => !x.isIntersecting).forEach(x => x.target.classList.remove('is-live'));
        floatOn(list.filter(x => x.isIntersecting && !x.target.classList.contains('is-live')).map(x => x.target));
    }, { rootMargin: '40px' }) : null;
    function plotWatch(plot, img) {
        if (!plotWatcher || plot.dataset.float) return false;
        const key = String(img.getAttribute('data-logo-default') || img.getAttribute('src') || '');
        let h = 7;
        for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 1000;
        plot.dataset.float = String(h);
        plotWatcher.observe(plot);
        return true;
    }

    // Plots written anew: a picture from the cache takes its place at once (it
    // may be there before anybody listens), and the signs on screen go on floating.
    function plotsReady(box) {
        const signs = Array.from(box.querySelectorAll('.cv-plot > img[data-logo-iso]'));
        signs.forEach(plotPlaceSprite);
        const seen = signs.filter(img => plotWatch(img.parentElement, img)).map(img => img.parentElement).filter(plot => {
            const r = plot.getBoundingClientRect();
            return r.width && r.bottom > -40 && r.top < window.innerHeight + 40;
        });
        if (seen.length) floatOn(seen);
    }

    // ---------- the tiles of the large pools (v3.10.0) ----------
    // A pool with a drawn land stands on it, in the season of the epoch on
    // the page: public/brand/tiles/pools/<name>/<season>-<width>.webp. A pool
    // without stake stands on the plain tile.
    // The programs of one owner stand on the same land.
    const POOL_TILES = {
        SFDP_STAKE: 'solana-foundation', SF_INCENTIVE: 'solana-foundation', SF_DISCRETIONARY: 'solana-foundation', SOLANA_FOUNDATION: 'solana-foundation',
        MARINADE: 'marinade', MAR_SELECT: 'marinade', BOND_STAKE: 'marinade-bonds', MARINADE_DAO: 'marinade',
        JITO_POOL: 'jito', BINANCE_POOL: 'binance', BINANCE_STAKING: 'binance', BINANCE: 'binance', JUPITER_POOL: 'jupiter', DFDVSOL_POOL: 'defi-development-corp', DYNO_POOL: 'dynosol',
        SANCTUM_POOL: 'sanctum', PHANTOM_POOL: 'phantom', VAULT_POOL: 'vault', JPOOL_POOL: 'jpool', SHINOBI_POOL: 'shinobi', PHASE_POOL: 'phase',
        BLAZESTAKE: 'blazestake', JAG_POOL: 'jagpool', OTHER: 'other-stakes', BIG_CURRENT_LOCKED: 'locked-stakes', BIG_OLD_ONCE_LOCKED: 'locked-stakes',
        DRIFT_POOL: 'drift', BYBIT_POOL: 'bybit', FIREDANCER: 'firedancer', GATE_SOL: 'gate', FORWARD_SOL: 'forward-industries', MEXC_POOL: 'mexc',
        SELF_STAKE: 'self-stake', STKE_POOL: 'sol-strategies', BITGET_POOL: 'bitget', HELIUS_POOL: 'helius',
        COINBASE: 'coinbase', KRAKEN: 'kraken', UPBIT: 'upbit', OKX: 'okx', ROBINHOOD: 'robinhood', BITHUMB: 'bithumb', COINSPOT: 'coinspot', GEMINI: 'gemini',
        JUPITER_PERPS: 'jupiter-perps', FOUNDERS_NINE: 'solana-founders', FOUNDERS_THREE: 'solana-founders', SOLANA_FOUNDERS: 'solana-founders', BACKPACK_POOL: 'backpack', CRYPTO_COM_POOL: 'crypto-com', JAPAN_SOL: 'japan',
        DEFIN_POOL: 'definity', RAIKU_SOL: 'raiku', BONK_POOL: 'bonksol', ID_STAKE: 'node-identity',
        HYLO_SOL: 'hylo', MARGINFI_POOL: 'marginfi', SOLAYER_POOL: 'solayer', SAVE_SOL: 'save', PRISMA_SOL: 'prisma'
    };
    // Eight lands that everybody else shares. A pool keeps its land in every epoch:
    // the choice comes from its name alone (five of them step aside, so that no
    // neighbours on the map look alike).
    const SHARED_LANDS = ['meadow', 'pond', 'grove', 'rocks', 'dunes', 'field', 'orchard', 'hills'];
    const LANDS_ASIDE = { HAUS_SOL: 'pond', DUAL_SOL: 'grove', DIGITAL_SOL: 'rocks', HYLO_SOL_PLUS: 'grove', MONKE_SOL: 'pond' };
    const landOf = group => {
        const own = POOL_TILES[group] || LANDS_ASIDE[group];
        if (own) return own;
        let h = 4542;
        for (const ch of String(group)) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
        return SHARED_LANDS[((h ^ (h >>> 11)) >>> 0) % 8];
    };
    const plotTileUrl = (group, season, width) => '/brand/tiles/pools/' + landOf(group) + '/' + season + '-' + width + '.webp';
    function seasonOf(epoch) {
        const ts = Date.parse((((epochMap && epochMap.get(Number(epoch))) || {}).metadata || {}).timestamp_utc);
        const month = (isFinite(ts) ? new Date(ts) : new Date()).getUTCMonth();
        return ['winter', 'spring', 'summer', 'autumn'][Math.floor(((month + 1) % 12) / 3)];
    }
    // The header of the page of a pool: its tile follows the epoch. A tile of
    // its own stands there large, and a click shows it as large as it is.
    function plotTileSync(group, epoch) {
        const plot = document.getElementById('pool-detail-plot');
        const old = plot && plot.querySelector(':scope > .cv-plot-tile');
        if (!plot) return;
        const html = plotTileHtml(group, epoch, 672);
        plot.dataset.season = seasonOf(epoch);
        plot.classList.toggle('is-large', !!html);
        ['role', 'tabindex', 'aria-label'].forEach((name, i) => { if (html) plot.setAttribute(name, ['button', '0', 'Look at this land from near'][i]); else plot.removeAttribute(name); });
        plot.dataset.tileOf = html ? group : '';
        if (old && html.indexOf('"' + old.getAttribute('src') + '"') > 0) return;
        if (old) old.remove();
        plot.classList.remove('has-tile');
        plot.insertAdjacentHTML('afterbegin', html);
        if (html && !plot.querySelector('.cv-tile-look')) plot.insertAdjacentHTML('beforeend', '<span class="cv-tile-look" aria-hidden="true"><i class="fas fa-expand"></i></span>');
    }
    const TILE_SEASONS = [['winter', 'Winter', 'fa-snowflake'], ['spring', 'Spring', 'fa-seedling'], ['summer', 'Summer', 'fa-sun'], ['autumn', 'Autumn', 'fa-leaf']];
    // The tile as large as it is, without the logo on it, in the season of the epoch.
    let cvLandsPromise = null;
    function plotTileOpen(plot) {
        const group = plot.dataset.tileOf;
        const root = document.getElementById('stake-pool-dashboard');
        if (!group || !root) return;
        const name = ((document.getElementById('pool-detail-name') || {}).textContent || '').trim();
        let box = document.getElementById('cv-tile-view');
        if (!box) {
            box = document.createElement('dialog');
            box.id = 'cv-tile-view';
            box.className = 'cv-tile-view';
            root.appendChild(box);
            box.addEventListener('click', (e) => {
                // (the picture lets the pointer through to the window under it)
                const r = box.getBoundingClientRect();
                const out = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
                if ((e.target === box && out) || e.target.closest('.cv-tile-x')) box.close();
            });
        }
        const now = plot.dataset.season;
        box.dataset.group = group;
        box.setAttribute('aria-label', 'The tile of ' + name);
        box.innerHTML = '<div class="cv-tile-head"><span><b>' + escapeHtml(name) + '</b><small></small></span><button type="button" class="cv-tile-x" aria-label="Close"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>' +
            '<img src="' + plotTileUrl(group, now, 672) + '" width="672" height="504" alt="The tile of ' + escapeHtml(name) + ' on the map of Solana stake"><small class="cv-tile-sign" aria-hidden="true">stakemap.info</small>' +
            '<p class="cv-tile-story"></p>';
        if (box.showModal) box.showModal(); else box.setAttribute('open', '');
        // What the picture tells: public/lands.json, read when somebody looks.
        if (!cvLandsPromise) cvLandsPromise = cvFetchJsonState('/lands.json?v=' + DASHBOARD_VERSION).then(r => (r.state === 'ok' && r.data ? r.data.lands : null)).catch(() => null).then(d => { if (!d) cvLandsPromise = null; return d; });
        cvLandsPromise.then(lands => {
            const land = lands && lands[landOf(group)];
            if (!land || box.dataset.group !== group) return;
            box.querySelector('.cv-tile-head small').textContent = land.title;
            box.querySelector('.cv-tile-story').innerHTML = escapeHtml(land.text) + (isValidHttpUrl(land.link) ? ' <a href="' + escapeHtml(land.link) + '" target="_blank" rel="noopener">Read more<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>' : '');
        });
    }
    document.addEventListener('click', (e) => {
        const plot = e.target && e.target.closest ? e.target.closest('#pool-detail-plot.is-large') : null;
        if (plot) plotTileOpen(plot);
    });
    document.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target && e.target.id === 'pool-detail-plot' && e.target.classList.contains('is-large')) { e.preventDefault(); plotTileOpen(e.target); }
    });
    window.addEventListener('popstate', () => { const box = document.getElementById('cv-tile-view'); if (box && box.open) box.close(); });
    // sol: the stake of the whole pool in that epoch, looked up when it is not given.
    function plotTileHtml(group, epoch, width, sol, season) {
        if (!group) return '';
        if (sol === undefined) {
            // (the land of an owner goes by the stake of all its parts)
            sol = cvMembers(group).reduce((a, name) => a + ((((cvHistoric && cvHistoric.byPool && cvHistoric.byPool[name]) || []).find(p => Number(p.epoch) === Number(epoch)) || {}).value || 0), 0);
        }
        return sol > 0 ? '<img class="cv-plot-tile" src="' + plotTileUrl(group, season || seasonOf(epoch), width) + '" alt="" loading="lazy" decoding="async">' : '';
    }

    // A sprite that fails to load gives its place back to the flat logo.
    document.addEventListener('error', (e) => {
        const img = e.target;
        if (!ISO_LOGOS || !img || img.tagName !== 'IMG' || !img.dataset || !img.dataset.logoIso) return;
        const src = img.getAttribute('src') || '';
        if (src.indexOf(ISO_LOGOS.base) !== 0) return;
        isoLogoFailed.add(src.split('?')[0]);
        // The sprite of a group without an image: the glyph behind it shows.
        if (img.dataset.logoStem) { img.remove(); return; }
        img.dataset.isoFallback = '1';
        if (img.dataset.logoDefault) {
            img.setAttribute('src', resolveLogoUrlSync(img.dataset.logoDefault,
                document.body.classList.contains('dark-theme-body'), img.dataset.logoIso));
        }
    }, true);

    // ============================================
    // IMAGE / LOGO HELPERS
    // ============================================
    function getInitials(name, fallbackKey = '') {
        if (name && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(name)) {
            // Letters and digits only, by whole characters: a sign or an
            // emoji in a name is not an initial (and half of an emoji is a
            // broken glyph).
            const words = String(name).split(/\s+/)
                .map(w => Array.from(w).filter(ch => /[\p{L}\p{N}]/u.test(ch))).filter(w => w.length > 0);
            if (words.length > 1) return (words[0][0] + words[1][0]).toUpperCase();
            if (words.length === 1) return words[0].slice(0, 2).join('').toUpperCase();
            // (a name of signs alone: the key speaks for it, when there is one)
            if (!fallbackKey) return Array.from(String(name).trim()).slice(0, 2).join('') || '??';
            name = '';
        }
        const key = name || fallbackKey;
        return key ? key.substring(0, 2).toUpperCase() : '??';
    }
    
    function createFallbackImage(validatorName, fallbackKey) {
        return `<div class="validator-image fallback">${escapeHtml(getInitials(validatorName, fallbackKey))}</div>`;
    }
    
    window.handleValidatorImage = function(img, validatorName, fallbackKey) {
        if (!img || typeof img !== 'object') return;
        
        const imageUrl = img.src;
        const wrapper = img.parentNode;
        
        if (brokenImages.has(imageUrl)) {
            if (wrapper) {
                wrapper.innerHTML = createFallbackImage(validatorName, fallbackKey);
            }
            return;
        }
        
        if (imageCache.has(imageUrl)) {
            if (!imageCache.get(imageUrl) && wrapper) {
                wrapper.innerHTML = createFallbackImage(validatorName, fallbackKey);
            }
            return;
        }
        
        const testImg = new Image();
        
        testImg.onload = () => {
            imageCache.set(imageUrl, true);
        };
        
        testImg.onerror = () => {
            imageCache.set(imageUrl, false);
            brokenImages.add(imageUrl);
            if (wrapper) {
                wrapper.innerHTML = createFallbackImage(validatorName, fallbackKey);
            }
        };
        
        testImg.src = imageUrl;
    };

    // Avatar load errors are handled here instead of inline onerror attributes,
    // so validator names never travel through inline JavaScript.
    document.addEventListener('error', (e) => {
        const img = e.target;
        if (!img || img.tagName !== 'IMG' || !img.classList.contains('validator-image')) return;
        if (img.dataset.fbKey === undefined) return;
        window.handleValidatorImage(img, img.dataset.fbName || '', img.dataset.fbKey || '');
    }, true);
    // (the avatar inside a bubble of a pool map: the initials take its place)
    document.addEventListener('error', (e) => {
        const img = e.target;
        if (!img || img.tagName !== 'IMG' || !img.classList.contains('cv-pbub-img')) return;
        brokenImages.add(img.src);
        const face = img.parentNode;
        if (face) face.innerHTML = '<span class="cv-bub-initials">' + escapeHtml(img.dataset.fb || '') + '</span>';
    }, true);
    // (the small round logo of the search, of the tooltips and of a validator
    // without stake: the same)
    document.addEventListener('error', (e) => {
        const img = e.target;
        if (!img || img.tagName !== 'IMG' || img.dataset.mini === undefined) return;
        brokenImages.add(img.getAttribute('src'));
        const logo = img.closest('.cv-vd-mini');
        if (logo) logo.outerHTML = '<span class="cv-flow-logo is-initials">' + escapeHtml(img.dataset.mini) + '</span>';
        else if (img.parentNode) img.parentNode.textContent = img.dataset.mini;
    }, true);

    // ============================================
    // VALIDATOR HELPERS
    // ============================================
	function filterValidators() {
		// (words that name a pool are no filter for the names of validators, but a validator called the same stays in the list)
		const words = cvRk && cvRk.bySearch ? splitSearchTerms(searchQuery) : [];
		if (words.length) filteredValidators = [...validatorsData]; else filterByWords();
		if (cvRk) { rkCount(); filteredValidators = filteredValidators.filter(v => cvRk.by.get(v.info.vote_pubkey) > 0 || words.some(w => validatorSearchText(v).base.includes(w))); }
	}
	function filterByWords() {
		const searchTerms = splitSearchTerms(searchQuery);
		if (searchTerms.length === 0) {
			filteredValidators = [...validatorsData];
			return;
		}
		const poolKeys = latestPoolDefinitions.map(def => (def.group || '').toLowerCase()).filter(Boolean);
		const isPoolTerm = term => term.length >= 3 && poolKeys.some(key => key.startsWith(term));

		// Every term names a pool ("pool1+pool2"): keep validators present in
		// all of them (or whose name or key holds the term), as before.
		if (searchTerms.every(isPoolTerm)) {
			filteredValidators = validatorsData.filter(v => {
				const text = validatorSearchText(v);
				const groups = getResolvedGroups(v, validatorsPoolDefs);
				return searchTerms.every(term => text.base.includes(term) || groups.some(pool =>
					pool.name.toLowerCase().startsWith(term) &&
					meetsStakeThreshold(pool.active_lamports, pool.activating_lamports)));
			});
			return;
		}
		// Otherwise every term is a lookup and "+" joins them: any match is
		// enough, so "name1+name2+key3" works as a watchlist. Lookups cover the
		// name, keys, client, version and the word "delinquent".
		filteredValidators = validatorsData.filter(v => {
			const text = validatorSearchText(v).full;
			return searchTerms.some(term => text.includes(term));
		});
	}
    
	function sortValidators() {
		// Helper function to get stake for a specific pool
		const getStakeForPool = (validator, poolName) => {
			const pool = getResolvedGroups(validator, validatorsPoolDefs)
				.find(p => p.name === poolName);
			return pool ? (pool.active_lamports + pool.activating_lamports) : 0;
		};
	
		const active = v => v.totals?.total_active_lamports || 0;
		const byActive = (a, b) => active(b) - active(a);
		const asc = validatorsSortAsc;
		switch (validatorsSortMode) {
			case 'active-stake':
				filteredValidators.sort((a, b) => sortCmp(active(a), active(b), asc));
				break;
			case 'activating':
				filteredValidators.sort((a, b) => sortCmp(a.totals?.total_activating_lamports || 0, b.totals?.total_activating_lamports || 0, asc, MIN_ACTIVE_STAKE) || byActive(a, b));
				break;
			case 'deactivating':
				filteredValidators.sort((a, b) => sortCmp(a.totals?.total_deactivating_lamports || 0, b.totals?.total_deactivating_lamports || 0, asc, MIN_ACTIVE_STAKE) || byActive(a, b));
				break;
			case 'age':
				// Oldest vote accounts first; a second click flips the order. Unknown ages stay at the end.
				filteredValidators.sort((a, b) => {
					const x = cvListAge(a);
					const y = cvListAge(b);
					return sortCmp(x ? x.value + 1 : 0, y ? y.value + 1 : 0, asc) || byActive(a, b);
				});
				break;
			case 'from': {
				const by = v => (cvRk ? cvRk.by.get(v.info.vote_pubkey) || 0 : 0);
				filteredValidators.sort((a, b) => sortCmp(by(a), by(b), asc) || byActive(a, b));
				break;
			}
			case 'pool-specific':
				if (poolSortOrder.length > 0) {
					filteredValidators.sort((a, b) => {
						for (const poolName of poolSortOrder) {
							const stakeA = getStakeForPool(a, poolName);
							const stakeB = getStakeForPool(b, poolName);
							if (stakeA !== stakeB) {
								return stakeB - stakeA;
							}
						}
						// Fallback to total active stake if all pool stakes are equal
						return (b.totals?.total_active_lamports || 0) - (a.totals?.total_active_lamports || 0);
					});
				}
				break;
		}
	}
    
    // Over the list: how many validators share the stake of the network, or,
    // with words in the search, what the found ones have together.
    function updateValidatorStats(isStale = false, epochNum = null) {
        const box = document.getElementById('validators-stats-summary');
        if (!box) return;
        const of = v => (v.totals || {}).total_active_lamports || 0;
        const inEpoch = isStale && epochNum ? ' in epoch ' + epochNum : '';
        const all = validatorsData.slice().sort((a, b) => of(b) - of(a));
        const sum = all.reduce((a, v) => a + of(v), 0);
        const tile = (icon, value, label, tip) => '<div class="validators-stat-card"' + (tip ? ' data-cv-tip="' + escapeHtml(tip) + '"' : '') + '>' + cardIco(icon) +
            '<div class="stat-info"><div class="stat-value">' + value + '</div><div class="stat-label">' + label + '</div></div></div>';
        if (cvRk) {
            const list = filteredValidators.map(v => cvRk.by.get(v.info.vote_pubkey) || 0).filter(x => x > 0).sort((a, b) => b - a);
            const have = list.reduce((a, x) => a + x, 0);
            const first = filteredValidators.find(v => cvRk.by.get(v.info.vote_pubkey) === list[0]);
            box.innerHTML = tile('people', formatNumber(list.length, 0), (list.length === 1 ? 'validator has' : 'validators have') + ' it' + inEpoch) +
                tile('active-stake', numPairHtml(lamportsToSol(have), 0), escapeHtml(rkWords()), escapeHtml(rkWords()) + inEpoch + ': ' + formatNumber(lamportsToSol(have), 0) + ' SOL') +
                tile('share', list.length ? cvTlShort(list[Math.floor(list.length / 2)]) : '0', 'the one in the middle') +
                tile('peak-stake', list.length ? cvTlShort(list[0]) : '0', first ? escapeHtml(landName(first)) + ', the most' : 'the most');
            return;
        }
        if (searchQuery) {
            const found = filteredValidators;
            const total = k => found.reduce((a, v) => a + ((v.totals || {})[k] || 0), 0);
            const flow = (k, label, icon) => tile(icon, numPairHtml(lamportsToSol(total(k)), 0), label, label + inEpoch + ': ' + formatNumber(lamportsToSol(total(k)), 2) + ' SOL');
            const mine = total('total_active_lamports');
            box.innerHTML = tile('people', formatNumber(found.length, 0), 'found of ' + formatNumber(all.length, 0)) +
                tile('active-stake', numPairHtml(lamportsToSol(mine), 0), 'Active stake, ' + landPct(mine, sum) + ' of all', 'Active stake' + inEpoch + ': ' + formatNumber(lamportsToSol(mine), 2) + ' SOL') +
                flow('total_activating_lamports', 'Activating', 'activating') + flow('total_deactivating_lamports', 'Deactivating', 'deactivating');
            return;
        }
        // Since Alpenglow a block becomes final with the votes of 60% of the stake:
        // whoever holds more than 40% together can stop the network.
        const stop = landHolders(all, of, sum, 0.4);
        box.innerHTML = tile('people', formatNumber(all.length, 0), 'validators with stake' + inEpoch) +
            tile('share', formatNumber(stop, 0), 'hold 40% of all stake', 'The ' + stop + ' largest validators together have more than 40% of the stake. Without them no block becomes final, so the more of them there are, the better.') +
            tile('active-stake', formatNumber(landHolders(all, of, sum, 0.5), 0), 'hold half of it') +
            tile('peak-stake', landPct(all.length ? of(all[0]) : 0, sum), 'of all stake is with the largest', all.length ? landName(all[0]) + ', ' + cvTlShort(of(all[0])) + ' SOL' : '');
    }

    // ============================================
    // POOL TOOLTIP HELPERS
    // ============================================
    // The width a tooltip may use: the width of the page as it is laid out.
    // (A phone browser reports a wider window when anything on the page
    // reaches past its right edge; a tooltip placed by that number leaves
    // the screen.)
    function cvWindowWidth() {
        const page = document.documentElement.clientWidth;
        return page > 0 ? Math.min(page, window.innerWidth) : window.innerWidth;
    }
    // A chart tooltip is centred on its point and stays inside its chart:
    // at an end of the line half of it would hang out of the block - on a
    // phone out of the page, which makes the page wider than the window.
    // x: the point, width: the width of the chart, both in the pixels of the chart.
    function cvChartTipLeft(tooltip, x, width) {
        const half = (tooltip.offsetWidth || 120) / 2 + 2;
        return width > 2 * half ? Math.max(half, Math.min(width - half, x)) : width / 2;
    }
    // A tooltip that follows the pointer inside a block starts at the
    // pointer and ends inside the window: near the right edge it moves left.
    // x: the pointer, counted from the left edge of the block.
    function cvPointerTipLeft(tooltip, box, x) {
        const left = box.getBoundingClientRect().left;
        return Math.max(8 - left, Math.min(x, cvWindowWidth() - 8 - left - tooltip.offsetWidth));
    }
	window.showPoolTooltip = function(element) {
		const existingTooltip = document.getElementById('dynamic-pool-tooltip');
		if (existingTooltip) {
			existingTooltip.remove();
		}
	
		const tooltip = document.createElement('div');
		tooltip.id = 'dynamic-pool-tooltip';
		tooltip.className = 'pool-tooltip';
		tooltip.innerHTML = element.querySelector('.pool-tooltip-content').innerHTML.replace(/ data-cv-src="/g, ' src="');
		document.body.appendChild(tooltip);
	
		const rect = element.getBoundingClientRect();
		const tooltipRect = tooltip.getBoundingClientRect();
		const PADDING = 10;
	
		let top = rect.top - tooltipRect.height - 12;
		let left = rect.left + (rect.width / 2) - (tooltipRect.width / 2);
	
		if (left < PADDING) left = PADDING;
		if (left + tooltipRect.width > cvWindowWidth() - PADDING) {
			left = cvWindowWidth() - tooltipRect.width - PADDING;
		}
		if (top < PADDING) top = rect.bottom + 12;
	
		tooltip.style.top = `${top}px`;
		tooltip.style.left = `${left}px`;
		tooltip.classList.add('visible');
	};
	
	window.hidePoolTooltip = function() {
		const tooltip = document.getElementById('dynamic-pool-tooltip');
		if (tooltip) {
			tooltip.classList.remove('visible');
			setTimeout(() => {
				tooltip.remove();
			}, 200);
		}
	};

    // Tooltips for elements with data-cv-tip (lines separated by newlines).
    // Same glass look and element id as the pool badge tooltips, so the
    // existing scroll handler hides both kinds.
    let cvTipTarget = null;
    // (the longest value kept in one piece; a number followed by its unit)
    const CV_TIP_VALUE_MAX = 32;
    const CV_TIP_UNIT = /(\d) (?=(?:SOL|epochs?|ep|validators?|accounts?)\b)/g;
    const CV_TIP_KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
    function showCvTip(el) {
        let text = el.getAttribute('data-cv-tip');
        if (!text) return;
        // A key chip that shows the whole key does not repeat it in its tooltip.
        if (el.classList.contains('cv-keychip')) {
            const full = el.querySelector('.cv-key-full');
            const key = el.getAttribute('data-cv-copy');
            if (full && key && getComputedStyle(full).display !== 'none') text = text.split('\n').filter(line => line !== key).join('\n');
        }
        const when = el.getAttribute('data-cv-tip-when');
        if (when === 'short') {
            const shortForm = el.querySelector('.cv-num-short');
            if (!shortForm || getComputedStyle(shortForm).display === 'none') return;
        }
        // "clipped": the text of the element does not fit and ends with an ellipsis.
        if (when === 'clipped' && el.scrollWidth <= el.clientWidth + 1) return;
        const old = document.getElementById('dynamic-pool-tooltip');
        if (old) old.remove();
        const tip = document.createElement('div');
        tip.id = 'dynamic-pool-tooltip';
        tip.className = 'pool-tooltip cv-tip';
        text.split('\n').forEach((line, i) => {
            const row = document.createElement('div');
            row.className = i === 0 ? 'cv-tip-line cv-tip-first' : 'cv-tip-line';
            // A line never breaks inside a value: "Label: value" breaks
            // after the colon and a short value stays in one piece; in any
            // other line a unit stays with its number.
            const cut = line.indexOf(': ');
            const value = cut > 0 ? line.slice(cut + 2) : '';
            if (value && value.length <= CV_TIP_VALUE_MAX) {
                row.appendChild(document.createTextNode(line.slice(0, cut + 2)));
                const v = document.createElement('span');
                v.className = 'cv-tip-val';
                v.textContent = value;
                row.appendChild(v);
            } else if (CV_TIP_KEY.test(line)) {
                // A key is one piece: one line where the tooltip has the room,
                // two equal halves where it has not.
                const half = Math.ceil(line.length / 2);
                row.classList.add('cv-tip-key');
                [line.slice(0, half), line.slice(half)].forEach((part) => {
                    const s = document.createElement('span');
                    s.textContent = part;
                    row.appendChild(s);
                });
            } else {
                row.textContent = line.replace(CV_TIP_UNIT, '$1\u00a0');
            }
            tip.appendChild(row);
        });
        document.body.appendChild(tip);
        const rect = el.getBoundingClientRect();
        const tr = tip.getBoundingClientRect();
        const PAD = 10;
        let top = rect.top - tr.height - 10;
        let left = rect.left + rect.width / 2 - tr.width / 2;
        if (left < PAD) left = PAD;
        if (left + tr.width > cvWindowWidth() - PAD) left = cvWindowWidth() - tr.width - PAD;
        // Tooltips of the bar under the header open below the bar, so they
        // never cover the header.
        const bar = el.closest ? el.closest('#cv-subheader') : null;
        if (bar) top = bar.getBoundingClientRect().bottom + 6;
        else if (top < PAD) top = rect.bottom + 10;
        tip.style.top = top + 'px';
        tip.style.left = left + 'px';
        tip.classList.add('visible');
    }
    // ============================================
    // STICKY SUB-HEADER (every dashboard view)
    // ============================================
    // Always-visible bar right under the site header: what is on screen
    // (Pools, Validators, Docs, or a pool with its logo) and epoch steps
    // (older, newer, latest) wherever an epoch applies. It lives in the page
    // flow after the header (sticky, like the staleness banner), so it never
    // covers content; only its up button scrolls the page.
    let subheaderEl = null;
    let subheaderEpochSelect = null;
    let subheaderImgObserver = null;
    const SUBHEADER_TABS = {
        pools: { title: 'Pools', icon: 'fa-layer-group', kit: ['nav-pools'], epochSelectId: 'epoch-select' },
        validators: { title: 'Validators', icon: 'fa-users', kit: ['building-day', 'building-night'], epochSelectId: 'epoch-select' },
        timeline: { title: 'Timeline', icon: 'fa-timeline', kit: ['nav-timeline'], epochSelectId: null },
        docs: { title: 'Docs', icon: 'fa-book', kit: ['nav-docs'], epochSelectId: null }
    };
    // The pieces of the map kit that stand for the tabs (the same ones as on
    // the navigation bar). A piece with two files has a day and a night look.
    const KIT_BASE = '/brand/decor/';
    // They stand in the season of the epoch on the page, like the lands of the
    // pools (v3.12.3); before the data is there it is the season of today.
    const kitImg = (name, attrs) => '<img src="' + KIT_BASE + (document.documentElement.dataset.cvSeason || 'winter') + '/' + name + '.webp" data-kit="' + name + '"' + (attrs || '') + ' alt="">';
    function siteSeason(epoch) {
        const season = seasonOf(epoch);
        if (document.documentElement.dataset.cvSeason === season) return;
        document.documentElement.dataset.cvSeason = season;
        if (window.cvKit) window.cvKit();
    }
    function kitLogoHtml(files) {
        const img = (name, cls) => kitImg(name, cls ? ' class="' + cls + '"' : '');
        return '<span class="cv-flow-logo is-kit">' +
            (files.length > 1 ? img(files[0], 'cv-only-light') + img(files[1], 'cv-only-dark') : img(files[0], '')) + '</span>';
    }

    // Sticky offset: under the site header, and under the staleness banner
    // while it is shown (the banner sits between the header and the bar).
    function subheaderPlace() {
        if (!subheaderEl) return;
        const header = document.querySelector('header');
        let top = header ? Math.max(0, Math.round(header.getBoundingClientRect().bottom)) : 0;
        const banner = document.getElementById('cv-staleness-banner');
        if (banner && banner.style.display !== 'none') top += Math.round(banner.getBoundingClientRect().height);
        subheaderEl.style.top = top + 'px';
        // Everything the page scrolls to (the tab bar, a table) stops below
        // the sticky layers: the header, the banner and this bar.
        document.documentElement.style.setProperty('--cv-sticky-offset',
            (top + Math.round(subheaderEl.getBoundingClientRect().height) + 12) + 'px');
        // Side margins follow the site header: its logo on the left, its buttons on the right.
        const headerInner = header ? (header.querySelector('.header-inner') || header.firstElementChild) : null;
        const barInner = subheaderEl.querySelector('.cv-subheader-inner');
        if (headerInner && barInner) {
            const hr = headerInner.getBoundingClientRect();
            const hs = getComputedStyle(headerInner);
            const br = subheaderEl.getBoundingClientRect();
            if (hr.width > 0 && br.width > 0) {
                barInner.style.maxWidth = 'none';
                barInner.style.paddingLeft = Math.max(8, Math.round(hr.left + (parseFloat(hs.paddingLeft) || 0) - br.left)) + 'px';
                barInner.style.paddingRight = Math.max(8, Math.round(br.right - hr.right + (parseFloat(hs.paddingRight) || 0))) + 'px';
                const nav = subheaderEl.querySelector('.cv-sub-nav');
                if (nav) { nav.style.paddingLeft = barInner.style.paddingLeft; nav.style.paddingRight = barInner.style.paddingRight; }
            }
        }
    }

    // Tooltips of the bar are the shared glass tooltip (data-cv-tip), never
    // the browser's own. A button gets one only where a pointer can hover:
    // on a touch screen a tap is the action itself.
    const SUBHEADER_HOVER = !!(window.matchMedia && window.matchMedia('(hover: hover)').matches);
    function subheaderTip(el, text, always) {
        if (!el) return;
        el.removeAttribute('title');
        if (text && (always || SUBHEADER_HOVER)) el.setAttribute('data-cv-tip', text);
        else el.removeAttribute('data-cv-tip');
    }

    // ---------- on this page (v3.28.0) ----------
    // One line of sections under the bar, the same wherever a page has more
    // than one: a click goes there, and the line shows where one is. A
    // section is an element with data-nav, its value is the word of the line.
    // Brings something under the bar. A short way is a slide, a long one a
    // step; what is drawn on the way moves the place, so it is taken again
    // until it is right or the visitor moves himself.
    function cvGo(el) {
        const off = () => el.getBoundingClientRect().top - parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--cv-sticky-offset') || '80');
        const slide = !calmMotion() && Math.abs(off()) < 2.5 * window.innerHeight;
        el.scrollIntoView({ block: 'start', behavior: slide ? 'smooth' : 'auto' });
        const signs = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
        let left = 5;
        const stop = () => { left = 0; signs.forEach(n => window.removeEventListener(n, stop)); };
        setTimeout(() => signs.forEach(n => window.addEventListener(n, stop, { passive: true })), 0);
        let was = window.scrollY;
        const again = () => {
            if (left <= 0) return;
            if (Math.abs(window.scrollY - was) > 2 && slide && left > 1) { was = window.scrollY; setTimeout(again, 120); return; }    // (still sliding)
            was = window.scrollY;
            left -= 1;
            if (Math.abs(off()) > 4) el.scrollIntoView({ block: 'start', behavior: 'auto' });
            if (left > 0) setTimeout(again, 180); else stop();
        };
        setTimeout(again, slide ? 160 : 60);
    }
    // The place an address leads to at the first load: lines that arrive later above it
    // push it down, so it is brought back until the visitor moves or six seconds are over.
    function cvHold(el) {
        if (!el || !('ResizeObserver' in window)) return;
        const off = () => el.getBoundingClientRect().top - (parseFloat(getComputedStyle(el).scrollMarginTop) || 0) - (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0);
        const signs = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
        const watch = new ResizeObserver(() => { if (Math.abs(off()) > 4) el.scrollIntoView({ block: 'start', behavior: 'instant' }); });
        const stop = () => { watch.disconnect(); signs.forEach(n => window.removeEventListener(n, stop)); };
        ['stake-pool-dashboard', 'cv-subheader'].map(id => document.getElementById(id)).filter(Boolean).forEach(x => watch.observe(x));
        signs.forEach(n => window.addEventListener(n, stop, { passive: true }));
        setTimeout(stop, 6000);
    }
    const navName = words => words.replace(/ (stake pools|pools|protocols|programs)$/i, '');
    let cvNavList = [];
    let cvNavAsked = null;
    let cvNavTimer = 0;
    let cvNavFrame = 0;
    function cvNavSync() {
        if (!subheaderEl) return;
        let nav = subheaderEl.querySelector('.cv-sub-nav');
        if (!nav) {
            nav = document.createElement('nav');
            nav.className = 'cv-sub-nav';
            nav.hidden = true;
            nav.setAttribute('aria-label', 'On this page');
            subheaderEl.appendChild(nav);
            nav.addEventListener('click', (e) => {
                const b = e.target.closest('button[data-to]');
                const el = b && cvNavList[Number(b.getAttribute('data-to'))];
                if (!el) return;
                cvNavAsked = el;
                cvGo(el);
                const block = el.getAttribute('data-block');
                if (block) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + '#' + block);
            });
        }
        const list = Array.from(document.querySelectorAll('#stake-pool-dashboard [data-nav]')).filter(el => el.offsetParent && el.offsetHeight > 0);
        cvNavList = list.length > 1 ? list : [];
        const words = cvNavList.map(el => el.getAttribute('data-nav'));
        if (nav.dataset.words !== words.join('|')) {
            nav.dataset.words = words.join('|');
            nav.innerHTML = words.map((w, i) => '<button type="button" data-to="' + i + '">' + escapeHtml(w) + '</button>').join('');
            nav.hidden = !words.length;
            nav.scrollLeft = 0;
            subheaderPlace();
        }
        cvNavMark();
    }
    function cvNavMark() {
        const nav = subheaderEl && subheaderEl.querySelector('.cv-sub-nav');
        if (!nav || !cvNavList.length) return;
        const line = subheaderEl.getBoundingClientRect().bottom + 40;
        let on = -1;
        // (sections side by side: the one that was asked for, else the first of them)
        let top = -1e9;
        cvNavList.forEach((el, i) => { const y = el.getBoundingClientRect().top; if (y <= line && (y > top + 6 || (Math.abs(y - top) <= 6 && el === cvNavAsked))) { on = i; top = y; } });
        // (at the end of the page the last section is meant, however short it is)
        if (window.scrollY > 40 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) on = cvNavList.length - 1;
        if (nav.dataset.on === String(on)) return;
        nav.dataset.on = String(on);
        Array.from(nav.children).forEach((b, i) => { b.classList.toggle('is-on', i === on); if (i === on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
        const b = nav.children[on];
        if (b && nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: b.offsetLeft - nav.offsetLeft - (nav.clientWidth - b.offsetWidth) / 2, behavior: calmMotion() ? 'auto' : 'smooth' });
        else if (on < 0) nav.scrollLeft = 0;
    }
    const cvNavSoon = () => { clearTimeout(cvNavTimer); cvNavTimer = setTimeout(cvNavSync, 80); };
    function cvNavInit() {
        window.addEventListener('scroll', () => { if (!cvNavFrame) cvNavFrame = requestAnimationFrame(() => { cvNavFrame = 0; cvNavMark(); }); }, { passive: true });
        // (a section that comes or goes changes the height of its page)
        if (!('ResizeObserver' in window)) return;
        const watch = new ResizeObserver(cvNavSoon);
        ['validator-detail-view', 'pool-detail-view', 'groups-grid-container', 'tab-content-docs', 'tab-content-timeline', 'validators-table-container'].forEach(id => { const el = document.getElementById(id); if (el) watch.observe(el); });
    }

    // How long ago a snapshot was taken, in words.
    function subheaderAgoText(iso) {
        const t = Date.parse(iso);
        if (!isFinite(t)) return '';
        const min = Math.max(0, Math.round((Date.now() - t) / 60000));
        if (min < 1) return 'updated just now';
        if (min < 60) return 'updated ' + min + ' min ago';
        return 'updated ' + Math.floor(min / 60) + ' h ' + (min % 60) + ' min ago';
    }

    function subheaderSyncEpoch() {
        if (!subheaderEl) return;
        const box = subheaderEl.querySelector('.cv-subheader-epochs');
        const sel = subheaderEpochSelect;
        if (!sel || !sel.options.length) { box.hidden = true; return; }
        box.hidden = false;
        const num = box.querySelector('.cv-ep-num');
        const epoch = Number(sel.value);
        box.querySelector('.cv-ep-val').textContent = isFinite(epoch) ? String(epoch) : sel.value;
        if (isFinite(epoch)) siteSeason(epoch);
        // Green for the latest epoch, yellow for a historical one.
        const isLatest = epoch === Number(latestEpochNumber);
        num.classList.toggle('is-latest', isLatest);
        num.classList.toggle('is-past', !isLatest);
        box.querySelector('[data-ep="older"]').disabled = sel.selectedIndex >= sel.options.length - 1;
        box.querySelector('[data-ep="newer"]').disabled = sel.selectedIndex <= 0;
        box.querySelector('[data-ep="latest"]').disabled = sel.selectedIndex <= 0;
        // The picker over the number mirrors the view's own epoch selector.
        const pick = box.querySelector('.cv-ep-select');
        if (pick.__cvFor !== sel || pick.options.length !== sel.options.length ||
            (pick.options.length && pick.options[0].value !== sel.options[0].value)) {
            pick.innerHTML = sel.innerHTML;
            pick.__cvFor = sel;
        }
        pick.value = sel.value;
        // Latest epoch: how far it is and how fresh the data is. Any other
        // epoch: a "past epoch" mark. The exact snapshot time is in the tooltip.
        const meta = box.querySelector('.cv-ep-meta');
        const entry = epochMap.get(epoch);
        const md = entry && entry.metadata ? entry.metadata : null;
        const pct = md && md.epoch_completed_percent !== undefined && md.epoch_completed_percent !== null &&
            isFinite(Number(md.epoch_completed_percent)) ? Number(md.epoch_completed_percent) : null;
        let snap = '';
        if (md && md.timestamp_utc && isFinite(Date.parse(md.timestamp_utc))) {
            try {
                const f = formatLocalSnapshot(md.timestamp_utc);
                snap = f.dt + ' ' + f.tzShort;
            } catch (_) {
                snap = '';
            }
        }
        if (isLatest) {
            const ago = md && md.timestamp_utc ? subheaderAgoText(md.timestamp_utc) : '';
            meta.innerHTML = (pct !== null ? '<span class="cv-ep-pct">' + Math.floor(pct) + '%</span>' : '') +
                (ago ? '<span class="cv-ep-ago">' + (pct !== null ? ' &middot; ' : '') + ago + '</span>' : '');
            subheaderTip(meta, 'Epoch ' + epoch + (pct !== null ? ' is ' + pct.toFixed(2) + '% complete' : '') +
                (snap ? '\nData snapshot: ' + snap : ''), true);
            subheaderTip(num, 'Latest epoch\nClick to choose another epoch');
        } else {
            meta.innerHTML = '<span class="cv-ep-past">past epoch</span>';
            subheaderTip(meta, 'Epoch ' + epoch + ', a past epoch' +
                (pct !== null ? '\nSnapshot taken at ' + pct.toFixed(2) + '% of the epoch' : '') +
                (snap ? '\n' + snap : ''), true);
            subheaderTip(num, 'Past epoch\nClick to choose another epoch');
        }
        meta.hidden = !meta.innerHTML;
    }

    function subheaderBindSelect(sel) {
        if (!sel || sel.__cvSubheaderBound) return;
        sel.__cvSubheaderBound = true;
        sel.addEventListener('change', () => { if (sel === subheaderEpochSelect) subheaderSyncEpoch(); });
        // Options are rebuilt on first load and on every pool page.
        new MutationObserver(() => { if (sel === subheaderEpochSelect) subheaderSyncEpoch(); })
            .observe(sel, { childList: true });
    }

    function subheaderEnsure() {
        if (subheaderEl) return subheaderEl;
        // Its empty place stands in the page from the first paint (index.astro).
        const placed = document.getElementById('cv-subheader');
        subheaderEl = placed || document.createElement('div');
        subheaderEl.id = 'cv-subheader';
        subheaderEl.className = 'cv-subheader';
        subheaderEl.innerHTML = '<div class="cv-subheader-inner">' +
            '<a class="cv-sub-crumb" hidden><span class="cv-sub-crumb-logo"></span><span class="cv-sub-crumb-title"></span></a>' +
            '<span class="cv-sub-sep" hidden aria-hidden="true"><i class="fas fa-chevron-right"></i></span>' +
            '<a class="cv-sub-owner" data-cv-nav hidden><span class="cv-sub-owner-logo"></span><span class="cv-sub-owner-title"></span></a>' +
            '<span class="cv-sub-sep is-owner" hidden aria-hidden="true"><i class="fas fa-chevron-right"></i></span>' +
            '<span class="cv-subheader-logo"></span>' +
            '<span class="cv-subheader-text"><span class="cv-subheader-kind"></span><span class="cv-subheader-title"></span></span>' +
            '<span class="cv-subheader-epochs" hidden>' +
            '<button type="button" class="cv-ep-btn" data-ep="older" aria-label="Previous epoch"><i class="fas fa-chevron-left" aria-hidden="true"></i></button>' +
            '<span class="cv-ep-num"><span class="cv-ep-val"></span><i class="fas fa-caret-down cv-ep-caret" aria-hidden="true"></i>' +
            '<select class="cv-ep-select" aria-label="Choose an epoch"></select></span>' +
            '<button type="button" class="cv-ep-btn" data-ep="newer" aria-label="Next epoch"><i class="fas fa-chevron-right" aria-hidden="true"></i></button>' +
            '<button type="button" class="cv-ep-btn" data-ep="latest" aria-label="Latest epoch"><i class="fas fa-angles-right" aria-hidden="true"></i></button>' +
            '<span class="cv-ep-meta" hidden></span>' +
            '</span>' +
            '<button type="button" class="cv-ep-btn cv-subheader-top" aria-label="Back to the top"><i class="fas fa-arrow-up" aria-hidden="true"></i></button></div>';
        subheaderTip(subheaderEl.querySelector('[data-ep="older"]'), 'Previous epoch');
        subheaderTip(subheaderEl.querySelector('[data-ep="newer"]'), 'Next epoch');
        subheaderTip(subheaderEl.querySelector('[data-ep="latest"]'), 'Latest epoch');
        subheaderTip(subheaderEl.querySelector('.cv-subheader-top'), 'Back to the top');
        subheaderEl.querySelector('.cv-subheader-top').addEventListener('click', () => {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        // Epoch steps drive the view's own epoch selector (options run from
        // the newest epoch to the oldest), so all loading logic stays there.
        subheaderEl.querySelectorAll('.cv-subheader-epochs .cv-ep-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const sel = subheaderEpochSelect;
                if (!sel || btn.disabled || !sel.options.length) return;
                const step = btn.getAttribute('data-ep');
                const i = step === 'latest' ? 0 : sel.selectedIndex + (step === 'older' ? 1 : -1);
                if (i < 0 || i >= sel.options.length || i === sel.selectedIndex) return;
                sel.selectedIndex = i;
                sel.dispatchEvent(new Event('change'));
                subheaderSyncEpoch();
            });
        });
        // The epoch number is a picker: any epoch of the view in one click.
        const pick = subheaderEl.querySelector('.cv-ep-select');
        // The tooltip gives way to the open list.
        pick.addEventListener('mousedown', () => {
            cvTipTarget = null;
            if (window.hidePoolTooltip) window.hidePoolTooltip();
        });
        pick.addEventListener('change', () => {
            const sel = subheaderEpochSelect;
            if (!sel || sel.value === pick.value) return;
            sel.value = pick.value;
            sel.dispatchEvent(new Event('change'));
            subheaderSyncEpoch();
        });
        // The way back from a pool or a validator page to its list: a link
        // (a new tab, "copy link address") that a plain click turns into the
        // in-page route. The hidden breadcrumb still owns that route: the
        // main view, the tab, and a scroll to the tab bar.
        subheaderEl.querySelector('.cv-sub-crumb').addEventListener('click', (e) => {
            if (!cvPlainClick(e)) return;
            e.preventDefault();
            const crumb = document.getElementById('breadcrumb-section');
            if (!crumb) return;
            crumb.dataset.tab = e.currentTarget.getAttribute('data-tab') || 'pools';
            crumb.click();
        });
        // "updated N min ago" keeps counting while the page stays open.
        setInterval(() => { if (subheaderEpochSelect) subheaderSyncEpoch(); }, 30000);
        const anchor = document.getElementById('cv-staleness-banner') || document.querySelector('header');
        if (placed) { /* it stands where it belongs */ }
        else if (anchor && anchor.parentNode) anchor.insertAdjacentElement('afterend', subheaderEl);
        else document.body.insertBefore(subheaderEl, document.body.firstChild);
        window.addEventListener('resize', subheaderPlace);
        requestAnimationFrame(subheaderPlace);
        return subheaderEl;
    }

    // kind: "Pool" or "Validator" on their pages (empty for tabs), title,
    // logoHtml: a logo circle, syncImg: an on-page logo whose resolved src the
    // bar mirrors (light/dark variants are resolved there), epochSelect: the
    // view's epoch <select>, or null for no epoch steps.
    // owner: on the page of a program the way back to its owner, { href, title, logo }.
    function subheaderSet(kind, title, logoHtml, syncImg, epochSelect, owner) {
        const el = subheaderEnsure();
        const up = el.querySelector('.cv-sub-owner');
        up.hidden = !owner;
        el.querySelector('.cv-sub-sep.is-owner').hidden = !owner;
        el.classList.toggle('has-owner', !!owner);
        if (owner) {
            up.setAttribute('href', owner.href);
            up.setAttribute('aria-label', 'Back to ' + owner.title);
            subheaderTip(up, 'Back to ' + owner.title);
            up.querySelector('.cv-sub-owner-logo').innerHTML = owner.logo;
            up.querySelector('.cv-sub-owner-title').textContent = owner.title;
        }
        // On a pool or a validator page the bar starts with the way back to
        // the list (its kit piece and name), so the small label is not needed.
        const crumbTab = kind === 'Pool' || kind === 'Owner' ? 'pools' : (kind === 'Validator' ? 'validators' : null);
        const crumb = el.querySelector('.cv-sub-crumb');
        const sep = el.querySelector('.cv-sub-sep');
        crumb.hidden = !crumbTab;
        sep.hidden = !crumbTab;
        if (crumbTab) {
            const t = SUBHEADER_TABS[crumbTab];
            crumb.setAttribute('data-tab', crumbTab);
            crumb.setAttribute('href', tabHref(crumbTab));
            subheaderTip(crumb, 'Back to ' + t.title);
            crumb.setAttribute('aria-label', 'Back to ' + t.title);
            crumb.querySelector('.cv-sub-crumb-logo').innerHTML = kitLogoHtml(t.kit);
            crumb.querySelector('.cv-sub-crumb-title').textContent = t.title;
        }
        const kindEl = el.querySelector('.cv-subheader-kind');
        kindEl.textContent = kind || '';
        kindEl.hidden = !kind || !!crumbTab;
        el.querySelector('.cv-subheader-title').textContent = title;
        el.querySelector('.cv-subheader-logo').innerHTML = logoHtml || '';
        if (subheaderImgObserver) { subheaderImgObserver.disconnect(); subheaderImgObserver = null; }
        if (syncImg) {
            const copy = () => {
                const img = el.querySelector('.cv-subheader-logo img');
                if (!img || !syncImg.getAttribute('src')) return;
                // The small circle keeps the flat logo, also when the image
                // it follows shows the isometric sprite.
                const flat = syncImg.dataset.logoDefault
                    ? resolveLogoUrlSync(syncImg.dataset.logoDefault, document.body.classList.contains('dark-theme-body'))
                    : syncImg.src;
                // data-logo-default puts this image into the theme-variant
                // refresh, so it also gets the _light / _dark flat logo.
                if (syncImg.dataset.logoDefault) img.dataset.logoDefault = syncImg.dataset.logoDefault;
                if (img.src !== flat) img.src = flat;
            };
            copy();
            subheaderImgObserver = new MutationObserver(copy);
            subheaderImgObserver.observe(syncImg, { attributes: true, attributeFilter: ['src'] });
        }
        subheaderEpochSelect = epochSelect || null;
        subheaderBindSelect(subheaderEpochSelect);
        subheaderSyncEpoch();
        subheaderPlace();
        cvNavSoon();
        cvYearLine();
    }

    // ---------- the year as a picture (v3.12.7) ----------
    // year_url of the manifest: the pages /2026/ have their numbers. Until
    // YEAR_LINE.last a line above the page leads to them: from the lists to
    // all validators, from a validator or a pool to its own year. On the lists
    // it can be closed for good.
    const YEAR_LINE = { year: 2026, last: Date.UTC(2027, 0, 20), key: 'cvYearLine' };
    let cvYearUrl = null;
    let cvYearSeq = 0;
    const cvYearFiles = new Map();          // file -> a promise of what is in it, null when there is none
    function cvSetYearUrl(manifest) {
        cvYearUrl = manifest && typeof manifest.year_url === 'string' && manifest.year_url && Date.now() < YEAR_LINE.last ? dataApiUrl(manifest.year_url).replace(/\/?$/, '/') : null;
        cvYearLine();
    }
    function cvYearFile(name) {
        if (!cvYearFiles.has(name)) {
            cvYearFiles.set(name, cvFetchJsonState(cvYearUrl + YEAR_LINE.year + name + '.json').then(r => (r.state === 'ok' ? r.data : null))
                .catch(() => { cvYearFiles.delete(name); return null; }));
        }
        return cvYearFiles.get(name);
    }
    // -> { href, html } of the line for the page that is open, or null
    async function cvYearWords() {
        const q = new URLSearchParams(window.location.search);
        const year = '<b>' + YEAR_LINE.year + '</b>';
        const whole = v => formatNumber(v, 0) + ' SOL';
        const root = '/' + YEAR_LINE.year + '/';
        if (q.get('validator')) {
            const m = cvVd;
            const x = m && await cvYearFile('/' + m.vote);
            if (!x || !x.active_now) return null;
            return { href: root + m.vote + '/', html: escapeHtml(m.displayName) + ' in ' + year + (x.earned >= 1 ? ': its stakers earned <strong>' + whole(x.earned) + '</strong>' : ''), go: 'See the year' };
        }
        const group = q.get('pool');
        const tab = q.get('tab');
        if (!group && tab && tab !== 'validators' && tab !== 'pools') return null;
        if (!group && safeStorage.getItem(YEAR_LINE.key) === String(YEAR_LINE.year)) return null;
        // (the small file of the year: the sums and the pools, without the long lists)
        const n = await cvYearFile('-short');
        if (!n) return group ? null : { href: root, html: year + ' on Solana, validator by validator', go: 'Find your validator', close: true };
        if (!group) return { href: root, html: year + ' on Solana: ' + (n.kept > 0 ? 'stake' : 'stakers') + ' earned <strong>' + formatNumber((n.earned + (n.kept || 0)) / 1e6, 1) + 'M SOL</strong>', go: '<span class="cv-year-long">What did your validator bring?</span><span class="cv-year-brief">Find your validator</span>', close: true };
        const at = Object.fromEntries((n.pools_fields || []).map((f, i) => [f, i]));
        const p = (n.pools || []).find(r => r[at.group] === group);
        const def = p && latestPoolDefinitions.find(d => d.group === group);
        if (!def) return null;
        return { href: root + 'pools/' + group + '/', html: escapeHtml(cleanText(def.long_name) || def.short_name || group) + ' in ' + year + (p[at.earned] >= 1 ? ': its holders earned <strong>' + whole(p[at.earned]) + '</strong>' : ''), go: 'See the year' };
    }
    async function cvYearLine() {
        const box = document.getElementById('cv-year');
        if (!box) return;
        const seq = ++cvYearSeq;
        const words = cvYearUrl ? await cvYearWords().catch(() => null) : null;
        if (seq !== cvYearSeq) return;
        box.hidden = !words;
        box.innerHTML = !words ? '' : '<a href="' + escapeHtml(words.href) + '"><img src="/brand/decor/year-strip.webp" alt="" width="188" height="46" decoding="async">' +
            '<span class="cv-year-text">' + words.html + '</span><span class="cv-year-go">' + words.go + '<i class="fas fa-chevron-right" aria-hidden="true"></i></span></a>' +
            (words.close ? '<button type="button" aria-label="Close this line"><i class="fas fa-xmark" aria-hidden="true"></i></button>' : '');
        const close = box.querySelector('button');
        if (close) close.addEventListener('click', () => { safeStorage.setItem(YEAR_LINE.key, String(YEAR_LINE.year)); cvYearLine(); });
    }

    function subheaderShowTab(tab) {
        const poolView = document.getElementById('pool-detail-view');
        if (poolView && poolView.style.display !== 'none') return; // the pool page owns the bar
        const validatorView = document.getElementById('validator-detail-view');
        if (validatorView && validatorView.style.display !== 'none') return; // so does the validator page
        const t = SUBHEADER_TABS[tab] || SUBHEADER_TABS.pools;
        subheaderSet('', t.title, t.kit ? kitLogoHtml(t.kit)
                : '<span class="cv-flow-logo is-icon"><i class="fas ' + t.icon + '" aria-hidden="true"></i></span>',
            null, t.epochSelectId ? document.getElementById(t.epochSelectId) : null);
    }

    function subheaderShowCurrentTab() {
        const active = document.querySelector('.sp-tab-link.active');
        subheaderShowTab(active ? active.getAttribute('data-tab') : 'pools');
    }

    function poolSubheaderSet(poolDef) {
        if (!poolDef) return;
        const owner = cvOwners.get(cvOwnerByGroup.get(poolDef.group));
        const name = owner ? cvPartLabel(poolDef.group) : cleanText(poolDef.long_name) || poolDef.short_name || poolDef.group;
        subheaderSet(cvOwners.has(poolDef.group) ? 'Owner' : 'Pool', name, poolLogoMiniHtml(poolDef.group, poolDef),
            document.getElementById('pool-detail-image'), document.getElementById('pool-epoch-select'),
            owner ? { href: poolHref(owner.key, (document.getElementById('pool-epoch-select') || {}).value || undefined), title: owner.name, logo: poolLogoMiniHtml(owner.key, cvOwnerDef(owner)) } : null);
    }

    // Tooltip on the activating / deactivating numbers of a validator row:
    // which pools the stake moves in, with their logos. Built on demand from
    // the row's data, in the same glass box as the other tooltips.
    function poolLogoMiniHtml(groupName, def) {
        const raw = def && def.image ? String(def.image) : '';
        if (raw && isValidHttpUrl(raw)) {
            let url = raw;
            try {
                while (url.includes('%')) {
                    const decoded = decodeURIComponent(url);
                    if (decoded === url) break;
                    url = decoded;
                }
            } catch (_) {
                url = raw;
            }
            const isDark = document.body.classList.contains('dark-theme-body');
            // Wrapper pattern (REFERENCE 6): the span is the circle, the logo
            // sits inside it with object-fit: contain and pixel padding - a
            // logo is never cropped into a circle.
            return '<span class="cv-flow-logo"><img src="' + escapeHtml(resolveLogoUrlSync(url, isDark)) + '" alt=""></span>';
        }
        if (/^other(_stakes)?$/i.test(String(groupName))) {
            return '<span class="cv-flow-logo is-other">' + OTHER_GROUP_SVG + '</span>';
        }
        return '<span class="cv-flow-logo is-initials">' + escapeHtml(getInitials(groupName)) + '</span>';
    }

    function positionTip(el, tip) {
        const rect = el.getBoundingClientRect();
        const tr = tip.getBoundingClientRect();
        const PAD = 10;
        let top = rect.top - tr.height - 10;
        let left = rect.left + rect.width / 2 - tr.width / 2;
        if (left < PAD) left = PAD;
        if (left + tr.width > cvWindowWidth() - PAD) left = cvWindowWidth() - tr.width - PAD;
        if (top < PAD) top = rect.bottom + 10;
        tip.style.top = top + 'px';
        tip.style.left = left + 'px';
    }

    function showFlowTip(el) {
        const up = el.getAttribute('data-cv-flow') !== 'deactivating';
        const vote = el.getAttribute('data-vote') || '';
        const v = validatorsData.find(x => x.info && x.info.vote_pubkey === vote);
        if (!v) return;
        if (el.getAttribute('data-cv-flow') === 'active') { showListStakeTip(el, v); return; }
        const field = up ? 'activating_lamports' : 'deactivating_lamports';
        const groups = getResolvedGroups(v, validatorsPoolDefs)
            .filter(g => (g[field] || 0) >= MIN_ACTIVE_STAKE)
            .sort((a, b) => (b[field] || 0) - (a[field] || 0));
        if (!groups.length) return;
        const LIMIT = 12;
        const icon = up ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down';
        let html = '<div class="pool-tooltip-title">' + (up ? 'Activating' : 'Deactivating') + ' by pool</div>' + cvListEpochLine();
        groups.slice(0, LIMIT).forEach(g => {
            const def = latestPoolDefinitions.find(d => d.group === g.name);
            const label = String(g.name).toLowerCase() === 'other' ? 'Other stake' : (cleanText(def && def.long_name) || g.name);
            html += '<div class="cv-flow-row">' + poolLogoMiniHtml(g.name, def) +
                '<span class="cv-flow-name">' + escapeHtml(label) + '</span>' +
                '<span class="cv-flow-val ' + (up ? 'is-up' : 'is-down') + '"><i class="fas ' + icon + '" aria-hidden="true"></i>' +
                formatCompact(lamportsToSol(g[field])) + '</span></div>';
        });
        if (groups.length > LIMIT) html += '<div class="cv-flow-more">and ' + (groups.length - LIMIT) + ' more</div>';
        const old = document.getElementById('dynamic-pool-tooltip');
        if (old) old.remove();
        const tip = document.createElement('div');
        tip.id = 'dynamic-pool-tooltip';
        tip.className = 'pool-tooltip cv-flow-tip';
        tip.innerHTML = html;
        document.body.appendChild(tip);
        positionTip(el, tip);
        tip.classList.add('visible');
    }

    // A row of a pool page shows who else stakes with the validator: up to
    // five places (five small logos, or four and "+N"), largest first.
    const POOL_ROW_OTHERS = 5;
    function poolRowOthers(v) {
        return (v.groups || [])
            .filter(g => cvMembers(currentPoolGroup).indexOf(g.name) < 0 && meetsStakeThreshold(g.active_lamports, g.activating_lamports))
            .sort((x, y) => (y.active_lamports - x.active_lamports) || (y.activating_lamports - x.activating_lamports));
    }
    // Tooltip of one of those logos (the staker and its amounts) or of "+N"
    // (the stakers that did not get a place).
    function showAlsoTip(el) {
        const box = el.closest('[data-vote]');
        const vote = box ? box.getAttribute('data-vote') : '';
        const v = poolValidators.find(x => x.info && x.info.vote_pubkey === vote);
        if (!v) return;
        const others = poolRowOthers(v);
        const total = (v.totals && v.totals.total_active_lamports) || 0;
        const named = g => { const def = cvSourceDef(g.name); return { name: g.name, def, title: cvSourceTitle(g.name, def) }; };
        const share = g => (total > 0 && g.active_lamports > 0) ? shareText(g.active_lamports / total * 100) : '';
        const sel = document.getElementById('pool-epoch-select');
        const epochLine = (sel && sel.value && Number(sel.value) !== Number(latestEpochNumber))
            ? '<div class="pool-tooltip-epoch">Epoch ' + escapeHtml(String(sel.value)) + '</div>' : '';
        const exact = lamports => formatNumber(lamportsToSol(lamports || 0), 2) + ' SOL';
        const which = el.getAttribute('data-cv-also');
        if (which === 'more') {
            const rest = others.slice(POOL_ROW_OTHERS - 1);
            if (!rest.length) return;
            const LIMIT = 12;
            cvShowTipHtml(el, '<div class="pool-tooltip-title">Also staked by</div>' + epochLine + rest.slice(0, LIMIT).map(g => {
                const n = named(g);
                return cvTipRow(cvSourceLogoMini(n), n.title, formatCompact(lamportsToSol(g.active_lamports)) + ' SOL' +
                    (share(g) ? '<span class="cv-tip-dim">' + share(g) + '</span>' : ''));
            }).join('') + (rest.length > LIMIT ? '<div class="cv-flow-more">and ' + (rest.length - LIMIT) + ' more</div>' : ''));
            return;
        }
        const g = others[Number(which)];
        if (!g) return;
        const n = named(g);
        cvShowTipHtml(el, '<div class="pool-tooltip-title cv-tip-pool">' + cvSourceLogoMini(n) + '<span>' + escapeHtml(n.title) + '</span></div>' + epochLine +
            cvTipRow(cvTipIco('active-stake'), 'Active stake', exact(g.active_lamports)) +
            (share(g) ? cvTipRow(cvTipIco('share'), 'Share of validator', share(g)) : '') +
            ((g.activating_lamports || 0) >= MIN_ACTIVE_STAKE ? cvTipRow(cvTipIco('activating'), 'Activating', '+' + exact(g.activating_lamports), 'is-up') : '') +
            ((g.deactivating_lamports || 0) >= MIN_ACTIVE_STAKE ? cvTipRow(cvTipIco('deactivating'), 'Deactivating', '-' + exact(g.deactivating_lamports), 'is-down') : ''));
    }

    document.addEventListener('mouseover', (e) => {
        const el = e.target && e.target.closest ? e.target.closest('[data-cv-tip],[data-cv-flow],[data-cv-vdtip],[data-cv-rich],[data-cv-also],[data-cv-pbub],[data-cv-summit]') : null;
        if (!el || el === cvTipTarget) return;
        // On a touch screen a tap on a link or a button is its action: its
        // plain tooltip stays closed (it would be left on screen after the tap).
        if (!CV_CAN_HOVER && el.hasAttribute('data-cv-tip') && el.matches('a, button')) return;
        // (in the narrow table of stakers the name opens the details of its
        // row, not the page of the staker: its "Opens the page" tooltip stays closed)
        if (el.matches('a.cv-vd-src-name') && CV_NARROW_TABLE && CV_NARROW_TABLE.matches) return;
        cvTipTarget = el;
        if (cvPinnedTip && cvPinnedTip.__card === el) return;
        if (el.hasAttribute('data-cv-rich')) showCvRichTip(el);
        else if (el.hasAttribute('data-cv-pbub')) showPoolBubTip(el);
        else if (el.hasAttribute('data-cv-summit')) showSummitTip(el);
        else if (el.hasAttribute('data-cv-also')) showAlsoTip(el);
        else if (el.hasAttribute('data-cv-vdtip')) showCvVdTip(el);
        else if (el.hasAttribute('data-cv-flow')) showFlowTip(el);
        else showCvTip(el);
    });
    document.addEventListener('mouseout', (e) => {
        if (!cvTipTarget) return;
        const from = e.target && e.target.closest ? e.target.closest('[data-cv-tip],[data-cv-flow],[data-cv-vdtip],[data-cv-rich],[data-cv-also],[data-cv-pbub],[data-cv-summit]') : null;
        if (from !== cvTipTarget) return;
        if (e.relatedTarget && cvTipTarget.contains(e.relatedTarget)) return;
        cvTipTarget = null;
        window.hidePoolTooltip();
    });
    window.addEventListener('scroll', () => { cvTipTarget = null; }, { passive: true });

    // Copy-on-click for [data-cv-copy]. Capture phase + stopPropagation keeps
    // the click away from row handlers (the row will open the validator view).
    function legacyCopy(text) {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            return ok;
        } catch (_) {
            return false;
        }
    }
    function copyText(text) {
        if (navigator.clipboard && window.isSecureContext) {
            return navigator.clipboard.writeText(text).then(() => true, () => legacyCopy(text));
        }
        return Promise.resolve(legacyCopy(text));
    }
    document.addEventListener('click', (e) => {
        const el = e.target && e.target.closest ? e.target.closest('[data-cv-copy]') : null;
        if (!el) return;
        e.preventDefault();
        e.stopPropagation();
        copyText(el.hasAttribute('data-block-link') ? cvBlockUrl(el) : (el.getAttribute('data-cv-copy') || '')).then((ok) => {
            el.classList.remove('is-copied', 'is-copy-failed');
            void el.offsetWidth;
            el.classList.add(ok ? 'is-copied' : 'is-copy-failed');
            clearTimeout(el._cvCopyTimer);
            // A control with data-cv-copied says what was copied in the tooltip for a moment.
            const said = ok ? el.getAttribute('data-cv-copied') : '';
            let note = null;
            if (said) {
                const was = el.getAttribute('data-cv-tip');
                el.setAttribute('data-cv-tip', said);
                showCvTip(el);
                note = document.getElementById('dynamic-pool-tooltip');
                if (was === null) el.removeAttribute('data-cv-tip'); else el.setAttribute('data-cv-tip', was);
            }
            el._cvCopyTimer = setTimeout(() => {
                el.classList.remove('is-copied', 'is-copy-failed');
                // (the note closes itself only: a tooltip opened since - the
                // pointer went on to another element - is not its to close)
                if (note && note.isConnected && note.id === 'dynamic-pool-tooltip' && window.hidePoolTooltip) { cvTipTarget = null; window.hidePoolTooltip(); }
            }, 1400);
        });
    }, true);

    // ============================================
    // POOL BADGE HTML BUILDERS
    // ============================================
    // The ring of a pool bubble: green = activating, red = deactivating,
    // split = both at once (share = the activating part, %), dashed = the
    // whole stake is arriving (activating only) or leaving (all the active
    // stake is deactivating). Amounts under 0.1 SOL do not count.
    function poolBadgeRing(pActive, pAct, pDeact) {
        const activatingOnly = pActive < MIN_ACTIVE_STAKE && pAct >= MIN_ACTIVE_STAKE;
        const hasAct = pAct >= MIN_ACTIVE_STAKE;
        const hasDeact = pDeact >= MIN_ACTIVE_STAKE;
        let cls = '';
        if (activatingOnly) cls = ' is-activating-only';
        else if (hasAct && hasDeact) cls = ' is-activating is-deactivating';
        else if (hasAct) cls = ' is-activating';
        else if (hasDeact && pDeact >= pActive) cls = ' is-exiting';
        else if (hasDeact) cls = ' is-deactivating';
        return { cls, activatingOnly, share: (hasAct && hasDeact) ? Math.round(Math.min(92, Math.max(8, pAct / (pAct + pDeact) * 100))) : null };
    }
    function createPoolBadgeHtml(pool, validatorId, poolDef, isStale, epochNum) {
        const poolImage = poolDef?.image || '';
        let imageUrl = poolImage;
		if (imageUrl) {
			try {
				// Keep decoding until it's clean or no changes are made
				while (imageUrl.includes('%')) {
					const newUrl = decodeURIComponent(imageUrl);
					if (newUrl === imageUrl) break;
					imageUrl = newUrl;
				}
			} catch (e) {
				console.warn('Failed to decode image URL:', poolImage, e);
				imageUrl = poolImage; // Use original if decoding fails
			}
		}
        
        const poolTitle = escapeHtml(cleanText(poolDef?.long_name) || pool.name);
        
		let badgeContentHtml = '';
		if (imageUrl) {
			// Block B: theme-variant resolution for pool badge in validators table
			const isDarkBadge = document.body.classList.contains('dark-theme-body');
			const resolvedBadge = resolveLogoUrlSync(imageUrl, isDarkBadge);
			badgeContentHtml = `<img class="pool-badge-image" src="${resolvedBadge}" data-logo-default="${imageUrl}" alt="${poolTitle}">`;
		} else if (pool.name.toLowerCase() === 'other') { // Changed this line
			badgeContentHtml = OTHER_GROUP_SVG;
		} else {
			badgeContentHtml = `<span class="pool-badge-initials">${getInitials(pool.name)}</span>`;
		}

        const tooltipId = `pool-tooltip-${validatorId}-${pool.name.replace(/\s+/g, '-')}`;
        const epochNote = isStale ? ` (epoch ${epochNum})` : '';
        // Stake movement rings (D7 + Viktor 26.09): green = activating, red =
        // deactivating, split = both at once, dashed = the whole relationship
        // is arriving (activating only, label "+amount") or leaving (all
        // active stake deactivating, label in red). Same 0.1 SOL threshold.
        const pActive = pool.active_lamports || 0;
        const pAct = pool.activating_lamports || 0;
        const ring = poolBadgeRing(pActive, pAct, pool.deactivating_lamports || 0);
        const movementClass = ring.cls;
        const movementStyle = ring.share === null ? '' : ' style="--act-share:' + ring.share + '%"';
        const activeStakeFormatted = ring.activatingOnly
            ? '+' + formatCompact(lamportsToSol(pAct))
            : formatCompact(lamportsToSol(pActive));
        
		return `
			<div class="pool-badge-wrapper${movementClass}"${movementStyle}
				 onmouseenter="window.showPoolTooltip(this)"
				 onmouseleave="window.hidePoolTooltip()">
				<div class="pool-badge">
					${badgeContentHtml}
				</div>
				<div class="pool-badge-stake">${activeStakeFormatted}</div>
		
				<div class="pool-tooltip-content" style="display: none;">
					<div class="pool-tooltip-title">${poolTitle}</div>
					${isStale ? `<div class="pool-tooltip-epoch">Epoch ${epochNum}</div>` : ''}
					<div class="pool-tooltip-stats-container">
						<div class="pool-tooltip-stat active">
							<span class="label">${cvTipIco('active-stake', true)}Active</span>
							<span class="value">${formatNumber(lamportsToSol(pool.active_lamports), 2)} SOL</span>
						</div>
						${pool.activating_lamports > 0 ? `
						<div class="pool-tooltip-stat activating">
							<span class="label">${cvTipIco('activating', true)}Activating</span>
							<span class="value">${formatNumber(lamportsToSol(pool.activating_lamports), 2)} SOL</span>
						</div>` : ''}
						${pool.deactivating_lamports > 0 ? `
						<div class="pool-tooltip-stat deactivating">
							<span class="label">${cvTipIco('deactivating', true)}Deactivating</span>
							<span class="value">${formatNumber(lamportsToSol(pool.deactivating_lamports), 2)} SOL</span>
						</div>` : ''}
						${pool.count > 0 ? `
						<div class="pool-tooltip-stat accounts">
							<span class="label">${cvTipIco('stake-accounts', true)}Stake accounts</span>
							<span class="value">${formatNumber(pool.count)}</span>
						</div>` : ''}
					</div>
				</div>
			</div>
		`;
    }

    // ============================================
    // VALIDATORS LIST RENDERING
    // ============================================
	function renderValidatorsListItems() {
		const listContainer = document.getElementById('validators-list-items-container');
		if (!listContainer) return;
	
		let html = '';
		const validatorsToRender = filteredValidators.slice(0, validatorsVisibleCount);
	
		const inactiveHtml = cvInactiveMatchesHtml();
		if (validatorsToRender.length === 0) {
			listContainer.innerHTML = (inactiveHtml
				? '<div class="validators-no-results cv-no-active"><p>No active validator matches in this epoch.</p></div>'
				: '<div class="validators-no-results"><i class="fas fa-search"></i><p>No validators found matching your search criteria.</p></div>') + inactiveHtml;
			cvFillInactiveChips();
			return;
		}
	
		const isStaleView = document.getElementById('epoch-stale-pill')?.style.display !== 'none';
		const selectedEpochValue = document.getElementById('epoch-select')?.value;
	
		validatorsToRender.forEach((validator, index) => {
			const rank = index + 1;
			const votePubkey = validator.info?.vote_pubkey || '';
			const identityPubkey = validator.info?.identity_pubkey || '';
			const validatorId = votePubkey.replace(/[^a-zA-Z0-9]/g, '') || `validator-${index}`;
	
			// Only http(s) icon URLs are used; anything else falls back to initials.
			const rawImageUrl = validator.info?.icon_url || '';
			const imageUrl = isValidHttpUrl(rawImageUrl) ? rawImageUrl : '';
	
			const rawName = (validator.info?.name || '').trim();
			const realName = hasRealName(rawName);
			const validatorName = realName ? rawName : shortenPubkey(rawName || votePubkey);
			const nameHtml = escapeHtml(validatorName);
			const vHref = escapeHtml(validatorHref(votePubkey, isStaleView ? selectedEpochValue : null));
			const nameHit = cvNameHit(votePubkey, rawName, !isStaleView);
	
			// Pool badges (D7): a relationship counts when active OR activating
			// stake reaches the threshold; activating-only ones go last.
			const pools = getResolvedGroups(validator, validatorsPoolDefs)
				.filter(p => meetsStakeThreshold(p.active_lamports, p.activating_lamports))
				.sort((a, b) => (b.active_lamports - a.active_lamports) || (b.activating_lamports - a.activating_lamports));
	
			const poolsHtml = pools.map(pool => {
				const poolDef = latestPoolDefinitions.find(d => d.group === pool.name);
				return createPoolBadgeHtml(pool, validatorId, poolDef, isStaleView, selectedEpochValue);
			}).join('');
	
			const isDelinquent = !!(validator.meta && validator.meta.delinquent === true);
			// The stake on the move stands under the total stake, in a line of its own.
			const flowChip = (kind, lamports) => lamports > 0
				? '<div class="stake-stat ' + kind + '" data-cv-flow="' + kind + '" data-vote="' + escapeHtml(votePubkey) + '">' + cardIco(kind) +
				  '<span class="value">' + formatCompact(lamportsToSol(lamports)) + '</span></div>'
				: '';
			const flowsHtml = flowChip('activating', validator.totals?.total_activating_lamports || 0) +
				flowChip('deactivating', validator.totals?.total_deactivating_lamports || 0);
			const avatarHtml = imageUrl
				? `<img class="validator-image" src="${escapeHtml(imageUrl)}" alt="${nameHtml}" loading="lazy"
						data-fb-name="${nameHtml}" data-fb-key="${escapeHtml(identityPubkey)}">`
				: createFallbackImage(validatorName, identityPubkey);
	
			html += `
				<div class="validator-item${isDelinquent ? ' is-delinquent' : ''}">
					<div class="validator-main-info">
						<div class="validator-rank">#${rank}</div>
						<a class="cv-vlink cv-vlink-avatar" data-cv-nav href="${vHref}" tabindex="-1" aria-hidden="true"><div class="validator-image-wrapper">${avatarHtml}</div></a>
						<div class="validator-info">
							<div class="validator-name cv-name-line">
								<a class="cv-name-text cv-vlink" data-cv-nav href="${vHref}" data-cv-tip="${nameHtml}" data-cv-tip-when="clipped"><span class="cv-name-run">${nameHtml}${CV_GO_SVG}</span></a>
								${realName ? copyButtonHtml(rawName, 'Copy name') : ''}
							</div>
							${isStaleView ? cvGoneBadgeHtml(votePubkey) : ''}${nameHit ? `<div class="cv-formerly">${nameHit.label} <b>${escapeHtml(nameHit.name)}</b></div>` : ''}
						</div>
						<div class="cv-chipline">${validatorKeySignsHtml(identityPubkey, votePubkey)}${cvListMetaHtml(validator)}</div>
						${rkPartsRow(validator)}
					</div>
					<div class="validator-stake-stats">
						${cvRk ? rkCellHtml(votePubkey) : ''}<div class="stake-stat active" data-cv-flow="active" data-vote="${escapeHtml(votePubkey)}">
							${cardIco('active-stake')}
							<span class="value">${formatCompact(lamportsToSol(validator.totals?.total_active_lamports || 0))}</span>
						</div>
						${flowsHtml ? '<div class="stake-flows">' + flowsHtml + '</div>' : ''}
					</div>
					<div class="validator-pools">${poolsHtml}</div>
				</div>
			`;
		});
	
		if (filteredValidators.length > validatorsVisibleCount) {
			html += `
				<div class="validators-load-more-container">
					<button class="validators-load-more-btn" onclick="window.handleShowMoreValidators()">
						<i class="fas fa-plus-circle"></i> 
						Show More (${filteredValidators.length - validatorsVisibleCount} remaining)
					</button>
				</div>
			`;
		}
	
		listContainer.innerHTML = html + inactiveHtml;
		cvFillInactiveChips();
	
		// Images that failed before the error listener could see them.
		listContainer.querySelectorAll('img.validator-image').forEach(img => {
			if (img.complete && img.naturalHeight === 0) {
				window.handleValidatorImage(img, img.dataset.fbName || '', img.dataset.fbKey || '');
			}
		});
	}

    // ============================================
    // VALIDATORS TAB ENTRY POINT
    // ============================================
	function populateValidatorsTab(isStale = false, epochNum = null) {
		const container = document.getElementById('validators-table-container');
		if (!container) return;
		
		container.innerHTML = `
			<div class="validators-search-container ${searchQuery ? 'has-value' : ''}">
				<i class="fas fa-search validators-search-icon"></i>
				<input type="text" 
					   class="validators-search-input" 
					   placeholder='Search name, key, client, pool or "vault gauges", join several with +' 
					   value="${escapeHtml(searchQuery)}" 
					   oninput="window.handleValidatorSearch(this.value)">
				<button class="validators-search-clear" onclick="window.clearValidatorSearch()">
					<i class="fas fa-times"></i>
				</button>
			</div>
			<div id="validators-stats-summary"></div>
			<div class="cv-sortbar" id="validators-sort-bar"></div>
			<div class="cv-rk" id="validators-rk"></div>
			<div id="validators-list-items-container"></div>
		`;
		
		updateSortButtons(isStale, epochNum);
		updateValidatorStats(isStale, epochNum);
		renderValidatorsListItems();
	}
    function updateSortButtons(isStale = false, epochNum = null) {
        const sortBar = document.getElementById('validators-sort-bar');
        if (!sortBar) return;

        const pastEpochBadge = isStale ? `
        <span class="validators-sort-badge">
            <i class="fas fa-hourglass-half"></i> Past Epoch: ${epochNum}
        </span>` : '';

        // Ages come from the snapshot (epoch 1043 and later) or, for older epochs, from the validators index.
        validatorsListEpoch = Number((document.getElementById('epoch-select') || {}).value);
        validatorsHasAge = validatorsData.some(v => v.meta && typeof v.meta.validator_age === 'number') || !!cvIndexByVote;
        if (isStale) cvEnsureIndexForList();
        const item = (mode, icon, label, dir) => ({ attr: ' onclick="window.changeValidatorSort(\'' + mode + '\')"', icon, label,
            active: validatorsSortMode === mode, dir });
        const items = [item('active-stake', 'fa-coins', 'Stake', true),
            { attr: ' data-rk-open="1" aria-expanded="' + cvRkOpen + '"', icon: 'fa-layer-group', label: 'Stake from', active: validatorsSortMode === 'from', dir: false },
            item('activating', 'fa-arrow-trend-up', 'Activating', true),
            item('deactivating', 'fa-arrow-trend-down', 'Deactivating', true), item('age', 'fa-hourglass-half', 'Age', true)];
        // A search for pools brings its own order: the validators with the most stake from those pools go first.
        if (isPoolSearchMode && poolSortOrder.length > 0) {
            const isDarkSortBtn = document.body.classList.contains('dark-theme-body');
            const poolIconsHtml = poolSortOrder.map(poolName => {
                const poolDef = latestPoolDefinitions.find(d => d.group === poolName);
                if (poolDef && poolDef.image) {
                    const resolvedSortBtn = resolveLogoUrlSync(poolDef.image, isDarkSortBtn);
                    return `<img src="${resolvedSortBtn}" data-logo-default="${poolDef.image}" class="sort-pool-icon" alt="" data-cv-tip="${escapeHtml(poolName)}">`;
                }
                return `<span class="sort-pool-icon-initials" data-cv-tip="${escapeHtml(poolName)}">${getInitials(poolName)}</span>`;
            }).join('');
            items.push(item('pool-specific', 'fa-layer-group', 'Pools (beta)' + poolIconsHtml, false));
        }
        sortBarRender(sortBar, items, validatorsSortAsc ? 'asc' : 'desc', pastEpochBadge);
        rkRender();
    }
    // ============================================================
    // TOPS BY THE KIND OF STAKE (v3.29.0): the list of validators by what they
    // have from one pool, or by one part of it: the gauges of The Vault, the
    // matching of JPool, the public goods of JagPool. The stake of a pool is
    // the one of the chain; its parts are those of the file of the program,
    // for a finished epoch of the file of that epoch.
    // /?tab=validators&from=VAULT_POOL&part=gauges
    // ============================================================
    let cvRk = null;                // { group, part, epoch, key, d, parts, past, by, bySearch }: d = the file with the parts, by = vote -> lamports, bySearch = the words in the search field name it
    let cvRkOpen = false;           // the pools to choose from are unfolded
    let cvRkAll = false;            // ... all of them
    const RK_FIRST = ['SFDP_STAKE', 'JITO_POOL', 'VAULT_POOL', 'JPOOL_POOL', 'JAG_POOL', 'BLAZESTAKE', 'MARINADE', 'MAR_SELECT', 'PHASE_POOL', 'DYNO_POOL', 'SHINOBI_POOL', 'FIREDANCER', 'STKE_POOL', 'DEFIN_POOL', 'STAR_POOL', 'LAYER33_POOL'];
    const rkFiles = new Map();
    const rkEpoch = () => Number((document.getElementById('epoch-select') || {}).value) || Number(latestEpochNumber);
    function rkLoad(group, epoch) {
        const key = PW_FILES[group];
        if (!key || !cvProgramsUrl) return Promise.resolve(null);
        if (epoch === Number(latestEpochNumber)) return cvLoadProgram(key);
        const at = key + '/' + epoch;
        if (!rkFiles.has(at)) rkFiles.set(at, cvFetchJsonState(cvProgramsUrl + at + '.json').then(x => (x.state === 'ok' && x.data && x.data.validators ? x.data : null)).catch(() => null).then(d => { if (!d) rkFiles.delete(at); return d; }));
        return rkFiles.get(at);
    }
    const rkParts = d => ((d && d.parts_total) || []).filter(x => x.lamports > 0);
    const rkTitle = group => rmTitle(cvSourceTitle(group, cvSourceDef(group)));
    const rkPart = () => (cvRk && cvRk.part ? rkParts(cvRk.d).find(x => x.key === cvRk.part) || null : null);
    const rkWords = () => (rkPart() ? rkPart().label + ', ' + rkTitle(cvRk.group) : 'Stake from ' + rkTitle(cvRk.group));
    // What every validator has of it in the epoch on the page.
    function rkCount() {
        const epoch = rkEpoch();
        if (cvRk.epoch !== epoch) {
            const key = PW_FILES[cvRk.group];
            const mine = cvRk = { group: cvRk.group, part: cvRk.part, bySearch: cvRk.bySearch, epoch, key, d: null, parts: [], by: new Map(), wait: true };
            Promise.all([rkLoad(mine.group, epoch), key && cvProgramsUrl ? cvLoadParts(key) : null]).then(([d, past]) => {
                if (cvRk !== mine) return;
                mine.d = d;
                mine.parts = rkParts(d);
                mine.past = past;
                mine.wait = false;
                if (mine.part && !rkParts(d).some(x => x.key === mine.part)) mine.part = '';     // (this epoch does not know the part)
                rkAgain();
            });
        }
        const part = cvRk.part;
        cvRk.by = new Map(validatorsData.map(v => {
            const vote = v.info.vote_pubkey;
            if (part) return [vote, cvRk.d ? paShare(cvRk.d.validators[vote] || {}, part) : 0];
            const g = getResolvedGroups(v, validatorsPoolDefs).find(x => x.name === cvRk.group);
            // (stake that only begins to come counts as well, with nothing active yet)
            return [vote, g && meetsStakeThreshold(g.active_lamports, g.activating_lamports) ? Math.max(1, g.active_lamports || 0) : 0];
        }));
    }
    function rkAgain() {
        const stale = document.getElementById('epoch-stale-pill')?.style.display !== 'none';
        const epoch = document.getElementById('epoch-select')?.value;
        filterValidators();
        sortValidators();
        updateValidatorStats(stale, epoch);
        renderValidatorsListItems();
        updateSortButtons(stale, epoch);
        setUrlState({ tab: 'validators', epoch: Number(epoch) === Number(latestEpochNumber) ? 'latest' : epoch, search: searchQuery || null });
    }
    function rkSet(group, part) {
        // (words that name a pool have done their work once a button is pressed)
        if ((cvRk && cvRk.bySearch) || rkGuess(searchQuery).length) {
            searchQuery = '';
            const input = document.querySelector('.validators-search-input');
            if (input) { input.value = ''; const box = input.closest('.validators-search-container'); if (box) box.classList.remove('has-value'); }
        }
        cvRk = !group ? null : cvRk && cvRk.group === group ? { ...cvRk, part: part || '', bySearch: false } : { group, part: part || '', epoch: null, d: null, parts: [], by: new Map() };
        cvRkOpen = false;
        validatorsSortMode = group ? 'from' : 'active-stake';
        validatorsSortAsc = false;
        validatorsVisibleCount = firstRows();
        rkAgain();
    }
    // Words in the search field that name a pool or a part of its stake: "vault",
    // "vault gauges", "jpool matching". The names stand here, so no file is needed to find them.
    // (in the order of the files, which gives every part its colour)
    const RK_NAMES = {
        SFDP_STAKE: { matching: 'Matching', residual: 'Residual' }, JITO_POOL: { share: 'Equal share', directed: 'Directed stake' },
        VAULT_POOL: { directed: 'Directed stake', leaders: 'Direct stake leaders', performance: 'Elite performance', gauges: 'Gauges' },
        JPOOL_POOL: { community_good: 'Community Good', performance: 'Performance', matching: 'Direct stake matching', direct: 'Direct stake' },
        JAG_POOL: { performance: 'Performance', goods: 'Public goods', partners: 'Partners', directed: 'Directed stake and snapshot providers' },
        BLAZESTAKE: { verified: 'Verified Validators', custom: 'Chosen by holders', rest: 'Gauge votes and the equal part' }
    };
    const cvPartMark = (group, part) => cvMark(group, { sign: cvPartSign(PW_FILES[group], part), cls: 'p' + (Math.max(0, Object.keys(RK_NAMES[group] || {}).indexOf(part)) % 4) });
    const rkTokens = text => String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !/^(the|and|stake|pool|pools|solana|program|validator|validators)$/.test(w));
    function rkGuess(text) {
        const words = rkTokens(text);
        if (!words.length || /\+/.test(text) || !cvProgramsUrl) return [];
        const has = (list, w) => list.some(x => x.startsWith(w) || (w.length > 4 && w.endsWith('s') && x.startsWith(w.slice(0, -1))));      // (gauges, gauge)
        const out = [];
        RK_FIRST.concat(latestPoolDefinitions.map(d => d.group)).filter((g, i, a) => g && a.indexOf(g) === i).forEach(group => {
            const def = cvSourceDef(group);
            const own = rkTokens(rkTitle(group) + ' ' + group + ' ' + ((def && def.long_name) || ''));
            if (words.every(w => has(own, w))) out.push({ group, part: '', label: rkTitle(group) });
            Object.entries(RK_NAMES[group] || {}).forEach(([part, name]) => {
                const its = rkTokens(name);
                if (words.some(w => has(its, w)) && words.every(w => has(its, w) || has(own, w))) out.push({ group, part, label: name + ', ' + rkTitle(group), both: words.some(w => !has(its, w)) });
            });
        });
        return out;
    }
    // (one pool and one part of it, both named: chosen at once)
    const rkTyped = text => { const list = rkGuess(text).filter(x => x.both); return list.length === 1 ? list[0] : null; };
    // What a row has of each part of the chosen pool.
    const rkPartsRow = v => { const parts = cvRk && cvRk.d ? pwListParts(cvRk) : []; return parts.length > 1 ? cvPartsHtml(parts, v, cvRk.part) : ''; };
    // (in a row: what the list is sorted by stands first)
    function rkCellHtml(vote) {
        const of = cvRk.by.get(vote) || 0;
        return '<div class="stake-stat is-from" data-cv-tip="' + escapeHtml(rkWords() + ': ' + formatNumber(lamportsToSol(of), 0) + ' SOL') + '">' + cvSourceLogoMini(cvTlSource(cvRk.group), 96) + '<span class="value">' + formatCompact(lamportsToSol(of)) + '</span></div>';
    }
    // The pools to choose from: the programs that give stake first, then every other one by its stake.
    function rkGroups() {
        const sums = new Map();
        validatorsData.forEach(v => getResolvedGroups(v, validatorsPoolDefs).forEach(g => { if (meetsStakeThreshold(g.active_lamports, 0)) { const x = sums.get(g.name) || [0, 0]; sums.set(g.name, [x[0] + g.active_lamports, x[1] + 1]); } }));
        const at = g => { const i = RK_FIRST.indexOf(g); return i < 0 ? 99 : i; };
        return Array.from(sums, ([group, [lamports, n]]) => ({ group, lamports, n })).filter(x => !isRest(x.group)).sort((a, b) => at(a.group) - at(b.group) || b.lamports - a.lamports);
    }
    function rkRender() {
        const box = document.getElementById('validators-rk');
        if (!box) return;
        const chip = (attr, on, inner) => '<button type="button" class="cv-rk-chip' + (on ? ' is-on' : '') + '" ' + attr + ' aria-pressed="' + on + '">' + inner + '</button>';
        const pools = () => {
            const list = rkGroups();
            const own = list.filter(x => RK_FIRST.indexOf(x.group) >= 0);
            const shown = cvRkAll || own.length < 4 ? list : own;
            return '<div class="cv-rk-pools" role="group" aria-label="Choose a pool">' + shown.map(x => chip('data-rk-group="' + escapeHtml(x.group) + '" data-cv-tip="' + escapeHtml(cvTlShort(x.lamports) + ' SOL, ' + formatNumber(x.n, 0) + (x.n === 1 ? ' validator' : ' validators')) + '"', !!cvRk && cvRk.group === x.group, cvSourceLogoMini(cvTlSource(x.group), 96) + '<span>' + escapeHtml(rkTitle(x.group)) + '</span>')).join('') +
                (list.length > own.length && own.length >= 4 ? '<button type="button" class="cv-rk-chip is-more" data-rk-all="1">' + (cvRkAll ? 'Show less' : 'All ' + list.length + ' pools and holders') + '</button>' : '') + '</div>';
        };
        const parts = cvRk && cvRk.d ? pwListParts(cvRk) : [];
        const guess = cvRk || cvRkOpen ? [] : rkGuess(searchQuery).slice(0, 8);
        const one = rkPart();
        const how = cvRk ? ((cvHow[PW_FILES[cvRk.group]] || {}).parts || {})[cvRk.part] : null;
        box.innerHTML = (cvRk && !cvRkOpen ? '<div class="cv-rk-now">' + '<button type="button" class="cv-rk-chip is-pool" data-rk-open="1" aria-label="Choose another pool">' + cvSourceLogoMini(cvTlSource(cvRk.group), 96) + '<span>' + escapeHtml(rkTitle(cvRk.group)) + '</span><i class="fas fa-chevron-down" aria-hidden="true"></i></button>' +
            (parts.length > 1 ? '<span class="cv-rk-parts" role="group" aria-label="Which part of its stake">' + chip('data-rk-part=""', !cvRk.part, 'All of it') + parts.map(x => chip('data-rk-part="' + escapeHtml(x.key) + '"', cvRk.part === x.key, x.mark + escapeHtml(x.label))).join('') + '</span>' : '') +
            '<button type="button" class="cv-rk-x" data-rk-clear="1" aria-label="Back to all validators"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>' +
            '<p class="cv-rk-say">' + (one ? (how && how.what ? escapeHtml(how.what) + ' ' : '') + (PW_FILES[cvRk.group] === 'jito' || one.kind === 'chain' ? 'By the chain in epoch ' : 'By the targets of epoch ') + cvRk.d.epoch + '. ' : cvRk.wait ? '' : 'Active stake on the chain' + (parts.length > 1 ? ', choose a part of it above' : '') + '. ') +
            '<a data-cv-nav href="' + escapeHtml(poolHref(cvRk.group, rkEpoch()) + (one ? '&part=' + encodeURIComponent(one.key) : '')) + '">' + escapeHtml(rkTitle(cvRk.group)) + ', the whole page</a></p>' : '') + (cvRkOpen ? pools() : '') +
            (guess.length ? '<div class="cv-rk-pools"><span class="cv-rk-lead">Stake from</span>' + guess.map(x => chip('data-rk-group="' + escapeHtml(x.group) + '" data-rk-of="' + escapeHtml(x.part) + '"', false, (x.part ? cvPartMark(x.group, x.part) : cvSourceLogoMini(cvTlSource(x.group), 96)) + '<span>' + escapeHtml(x.label) + '</span>')).join('') + '</div>' : '');
        if (cvRk && cvRk.part && !Object.keys(cvHow).length) cvLoadHow().then(() => { if (Object.keys(cvHow).length) rkRender(); });
    }
    document.addEventListener('click', (e) => {
        const b = e.target && e.target.closest ? e.target.closest('[data-rk-open],[data-rk-group],[data-rk-part],[data-rk-clear],[data-rk-all]') : null;
        if (!b) return;
        const find = b.hasAttribute('data-rk-part') ? '[data-rk-part="' + b.getAttribute('data-rk-part') + '"]' : '';
        if (b.hasAttribute('data-rk-open')) { cvRkOpen = !cvRkOpen; updateSortButtons(document.getElementById('epoch-stale-pill')?.style.display !== 'none', document.getElementById('epoch-select')?.value); const first = cvRkOpen && document.querySelector('.cv-rk-pools button'); if (first && e.detail === 0) first.focus(); }
        else if (b.hasAttribute('data-rk-all')) { cvRkAll = !cvRkAll; rkRender(); }
        else if (b.hasAttribute('data-rk-clear')) rkSet('');
        else if (b.hasAttribute('data-rk-group')) rkSet(b.getAttribute('data-rk-group'), b.getAttribute('data-rk-of') || '');
        else rkSet(cvRk.group, b.getAttribute('data-rk-part'));
        const back = find && document.querySelector(find);
        if (back) back.focus({ preventScroll: true });
    });
    
	function initValidatorsData(validators, isStale, epochNum, poolDefs, scriptInfo) {
		validatorsData = validators || [];
		validatorsPoolDefs = poolDefs || latestPoolDefinitions;
		validatorsScriptInfo = scriptInfo || null;
		if (!liveRedraw) validatorsVisibleCount = firstRows();
		filterValidators();
        sortValidators();
		populateValidatorsTab(isStale, epochNum);
	}

    // ============================================
    // VALIDATORS GLOBAL EVENT HANDLERS
    // ============================================
    window.handleShowMoreValidators = function() {
        validatorsVisibleCount += VALIDATORS_PER_PAGE;
        renderValidatorsListItems();
    };
    
    function analyzeSearchQuery(value) {
        const poolNamesMap = new Map();
        latestPoolDefinitions.forEach(def => {
            if (def.group) poolNamesMap.set(def.group.toLowerCase(), def.group);
        });

        const searchTerms = splitSearchTerms(value);
        
        isPoolSearchMode = false;
        poolSortOrder = [];
        
        if (searchTerms.length > 0) {
            const matchedPools = [];
            const allTermsArePools = searchTerms.every(term => {
                if (term.length < 3) return false;
                
                const exactMatch = poolNamesMap.get(term);
                if (exactMatch) {
                    if (!matchedPools.includes(exactMatch)) matchedPools.push(exactMatch);
                    return true;
                }
                
                const partialMatches = Array.from(poolNamesMap.keys()).filter(poolKey => poolKey.startsWith(term));
                if (partialMatches.length === 1) {
                    const matchedPool = poolNamesMap.get(partialMatches[0]);
                    if (!matchedPools.includes(matchedPool)) matchedPools.push(matchedPool);
                    return true;
                }
                
                return false;
            });
            
            if (allTermsArePools) {
                isPoolSearchMode = true;
                poolSortOrder = matchedPools;
                if (validatorsSortMode !== 'pool-specific') {
                    validatorsSortMode = 'pool-specific';
                    validatorsSortAsc = false;
                }
            }
        }
        
        // One pool, or one part of its stake: the same choice as with the button "Stake from".
        const named = isPoolSearchMode && poolSortOrder.length === 1 ? { group: poolSortOrder[0], part: '' } : (isPoolSearchMode ? null : rkTyped(value));
        if (named) {
            isPoolSearchMode = false;
            poolSortOrder = [];
            if (!cvRk || cvRk.group !== named.group || (named.part && cvRk.part !== named.part)) cvRk = { group: named.group, part: named.part, epoch: null, d: null, parts: [], by: new Map() };
            cvRk.bySearch = true;
            validatorsSortMode = 'from';
            validatorsSortAsc = false;
        } else if (cvRk && (cvRk.bySearch || isPoolSearchMode)) {
            cvRk = null;
            if (validatorsSortMode === 'from') validatorsSortMode = 'active-stake';
        }
        if (!isPoolSearchMode && validatorsSortMode === 'pool-specific') {
            validatorsSortMode = 'active-stake';
        }
    }
    
	// Debounced version to avoid re-rendering on every keystroke
	const debouncedSearch = debounce((value) => {
        searchQuery = value;
        
        analyzeSearchQuery(value);
        
        const container = document.querySelector('.validators-search-container');
        if (container) {
            container.classList.toggle('has-value', value.length > 0);
        }
        
        validatorsVisibleCount = firstRows();
        
        updateSortButtons(
            document.getElementById('epoch-stale-pill')?.style.display !== 'none', 
            document.getElementById('epoch-select')?.value
        );
        filterValidators();
        sortValidators();
        updateValidatorStats(
            document.getElementById('epoch-stale-pill')?.style.display !== 'none', 
            document.getElementById('epoch-select')?.value
        );
        renderValidatorsListItems();
        
        const epochSel = document.getElementById('epoch-select');
        let epochForUrl = null;
        if (epochSel && epochSel.value) {
            epochForUrl = (Number(epochSel.value) === Number(latestEpochNumber)) ? 'latest' : epochSel.value;
        }
        setUrlState({ 
            tab: 'validators', 
            epoch: epochForUrl,
            search: searchQuery || null
        });
    }, 300);
	
	window.handleValidatorSearch = function(value) {
		cvEnsureIndexForSearch(value);
		debouncedSearch(value);
	};
    
    window.clearValidatorSearch = function() {
        searchQuery = '';
        const input = document.querySelector('.validators-search-input');
        if (input) input.value = '';
        window.handleValidatorSearch('');
    };
    
    window.changeValidatorSort = function(mode) {
        // A second click on a measure flips its direction.
        validatorsSortAsc = (mode === validatorsSortMode && mode !== 'pool-specific') ? !validatorsSortAsc : false;
        if (mode === 'age' && !cvIndexData) cvEnsureIndexForList();
        validatorsSortMode = mode;
        cvRkOpen = false;
        sortValidators();

        updateValidatorStats(
            document.getElementById('epoch-stale-pill')?.style.display !== 'none', 
            document.getElementById('epoch-select')?.value
        );
        renderValidatorsListItems();
        updateSortButtons(
            document.getElementById('epoch-stale-pill')?.style.display !== 'none',
            document.getElementById('epoch-select')?.value
        );
    };

    // ============================================
    // CHART FUNCTIONS
    // ============================================
    // Under the chart of a card: the first epoch, the highest, the last one.
    function cardRange(data, format) {
        const last = data[data.length - 1];
        const top = data.reduce((a, d) => (d.value > a.value ? d : a), data[0]);
        const cell = (d, word) => '<span><small>' + word + d.epoch + '</small><span class="value">' + format(d.value) + '</span></span>';
        return '<div class="chart-range-labels is-two">' + cell(data[0], '') + (top !== data[0] && top !== last && top.value > Math.max(data[0].value, last.value) * 1.02 ? cell(top, 'highest, ') : '') + cell(last, '') + '</div>';
    }
    // A hill stands on its ground: a stake that falls to nothing reaches the
    // foot, one that loses a few percent stays above the middle.
    const hillFloor = (min, max) => Math.max(0, 2 * min - max);
    // A small chart shows at least one percent of the amount: a few SOL among
    // millions are no cliff, and what stays within a thousandth is a flat line.
    const scaleFlat = (min, max) => max - min <= max * 1e-3;
    const scaleFrom = (min, max) => (scaleFlat(min, max) ? min : Math.min(min, max * 0.99));
    // The small chart of a card: opts.hill = the pool whose land it is,
    // opts.layers = the parts it is made of (hillLayers).
    function renderInteractiveChart(container, data, title = 'Active Stake', highlightEpoch = null, opts = null) {
        if (!container || !data || data.length === 0) {
            if (container) container.style.display = 'none';
            return;
        }

        container.style.display = 'block';
        const hill = (opts || {}).hill;
        const formatValue = cvFormatSol;
        const tipText = (p) => `${new Intl.NumberFormat('en-US').format(p.value)} SOL`;

        // What this container shows. While it is out of sight (no width) a
        // single observer waits and draws the latest plan once it appears.
        container.__cvPlan = { data, title, highlightEpoch, opts };
        const width = container.clientWidth;
        if (width === 0) {
            if (!container.__cvWait && 'ResizeObserver' in window) {
                const ro = new ResizeObserver((entries) => {
                    if (!(entries[0] && entries[0].contentRect.width > 0)) return;
                    ro.disconnect();
                    container.__cvWait = null;
                    const plan = container.__cvPlan;
                    if (plan) renderInteractiveChart(container, plan.data, plan.title, plan.highlightEpoch, plan.opts);
                });
                container.__cvWait = ro;
                ro.observe(container);
            }
            return;
        }
        container.__cvDrawnWidth = width;

        // (the card of a pool: a line under the chart with two rows, where an
        // owner has its parts, so all cards of a row are of one height)
        const card = !!(opts || {}).card;
        const layers = (opts || {}).layers || null;
        const height = card ? (layers ? 76 : 84) : 60;
        const PADDING = 5;
        // Positions of the points on the chart.
        const toPoints = () => {
            const values = data.map(d => d.value);
            const maxVal = Math.max(...values);
            const least = scaleFrom(Math.min(...values), maxVal);
            const flat = scaleFlat(least, maxVal);
            const minVal = hill ? hillFloor(least, maxVal) : least;
            const range = maxVal - minVal === 0 ? 1 : maxVal - minVal;
            return data.map((d, i) => ({
                x: (i / (data.length - 1 || 1)) * width,
                y: height - PADDING - (flat ? 0.6 : (d.value - minVal) / range) * (height - 2 * PADDING),
                epoch: d.epoch, value: d.value
            }));
        };

        if (data.length === 1) {
            // A single point: a dot on a baseline.
            const pointX = width / 2;
            const pointY = height / 2;
            container.innerHTML = `
                ${title ? `<div class="chart-title">${title}</div>` : ''}
                <div class="chart-tooltip"></div>
                <svg viewBox="0 0 ${width} ${height}" style="overflow: visible; cursor: pointer;">
                    <line class="chart-baseline" x1="0" y1="${pointY}" x2="${width}" y2="${pointY}"></line>
                    ${highlightEpoch !== null ? `<line class="selected-epoch-line" x1="${pointX}" x2="${pointX}" y1="0" y2="${height}"></line>` : ''}
                    ${highlightEpoch !== null ? `<circle class="selected-epoch-dot" cx="${pointX}" cy="${pointY}" r="4.5"></circle>`: ''}
                    <line class="tracker-line-svg" x1="${pointX}" x2="${pointX}" y1="0" y2="${height}"></line>
                    <circle class="tracker-dot-svg" r="4.5" cx="${pointX}" cy="${pointY}"></circle>
                </svg>
                <div class="chart-range-labels">
                    <span>${data[0].epoch}: <span class="value">${formatValue(data[0].value)}</span></span>
                    <span>First epoch for this pool</span>
                </div>`;

            const tooltip = container.querySelector('.chart-tooltip');
            container.addEventListener('mouseenter', () => {
                tooltip.style.opacity = '1';
            });
            container.addEventListener('mouseleave', () => {
                tooltip.style.opacity = '0';
            });
            tooltip.style.left = `${pointX}px`;
            tooltip.style.top = `${pointY}px`;
            tooltip.innerHTML = `<span class="epoch">Epoch ${data[0].epoch}:</span> ${tipText({ epoch: data[0].epoch, value: data[0].value })}`;
        } else {
            const points = toPoints();

            let marker = null;
            if (highlightEpoch !== null) {
                let idx = data.findIndex(d => Number(d.epoch) === Number(highlightEpoch));
                if (idx === -1) {
                    let best = 0, bestDiff = Infinity;
                    data.forEach((d, i) => {
                        const diff = Math.abs(Number(d.epoch) - Number(highlightEpoch));
                        if (diff < bestDiff) {
                            bestDiff = diff;
                            best = i;
                        }
                    });
                    idx = best;
                }
                marker = points[idx];
            }

            const pathLineData = points.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' L ');
            const pathFillData = `M ${points[0].x.toFixed(2)},${height} L ${pathLineData} L ${points[points.length - 1].x.toFixed(2)},${height} Z`;
            const edge = d => `${d.epoch}: <span class="value">${formatValue(d.value)}</span>`;

            container.innerHTML = `
                ${title ? `<div class="chart-title">${title}</div>` : ''}
                <div class="chart-tooltip" style="display: none;"></div>
                <svg viewBox="0 0 ${width} ${height}" style="overflow: visible; cursor: pointer;">
                    <defs>
                        <linearGradient id="sparkline-gradient" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stop-color="var(--sparkline-gradient-start)" />
                            <stop offset="100%" stop-color="var(--sparkline-gradient-end)" />
                        </linearGradient>
                    </defs>
                    <path d="${pathFillData}" class="chart-path-fill" />
                    <path d="M ${pathLineData}" class="chart-path-line" />
                    ${marker ? `<line class="selected-epoch-line" x1="${marker.x}" x2="${marker.x}" y1="0" y2="${height}"></line>` : ''}
                    ${marker ? `<circle class="selected-epoch-dot" cx="${marker.x}" cy="${marker.y}" r="4.5"></circle>`: ''}
                    <line class="tracker-line-svg" x1="-999" x2="-999" y1="0" y2="${height}"></line>
                    <circle class="tracker-dot-svg" cx="-999" cy="-999" r="4.5"></circle>
                </svg>
                ${card ? (layers ? '' : cardRange(data, formatValue)) : `<div class="chart-range-labels">
                    <span>${edge(data[0])}</span>
                    <span>${edge(data[data.length - 1])}</span>
                </div>`}`;

            if (marker) {
                const badge = document.createElement('div');
                badge.className = 'selected-epoch-badge';
                badge.innerHTML = `<span class="ep">Epoch ${marker.epoch}</span><span class="sub">selected</span>`;
                badge.style.visibility = 'hidden';
                container.appendChild(badge);

                const badgeHeight = badge.offsetHeight;
                const titleEl = container.querySelector('.chart-title');
                const titleHeight = titleEl ? titleEl.offsetHeight + 4 : 4;

                let topPosition;
                const offsetAbove = 7;
                const offsetBelow = 38;

                if (marker.y < height / 2) {
                    topPosition = titleHeight + marker.y + offsetBelow;
                } else {
                    topPosition = titleHeight + marker.y - badgeHeight - offsetAbove;
                }

                badge.style.top = `${topPosition}px`;

                const chartCenter = width / 2;
                const maxOffset = 12;
                const distanceFromCenter = marker.x - chartCenter;
                const offsetRatio = distanceFromCenter / chartCenter;
                const finalOffset = -offsetRatio * maxOffset;
                // The badge stands over its epoch, a little toward the middle,
                // and never reaches out of the chart at either edge.
                const half = badge.offsetWidth / 2;
                const centre = Math.min(Math.max(marker.x + finalOffset, half), Math.max(half, width - half));
                badge.style.left = `${centre.toFixed(2)}px`;

                badge.style.visibility = 'visible';
            }

            container.classList.remove('is-hill');
            const box = container.querySelector('svg');
            box.style.height = height + 'px';
            if (hill && !cvPlain) landMini(container, points, width, height, hill, layers);

            container.querySelectorAll('.chart-path-line').forEach((line) => {
                const length = line.getTotalLength();
                line.style.strokeDasharray = length;
                line.style.strokeDashoffset = length;
            });
        }

        // Hover and click.
        const svg = container.querySelector('svg');
        if (!svg) return;

        const points = toPoints();
        const tooltip = container.querySelector('.chart-tooltip');
        const trackerLine = container.querySelector('.tracker-line-svg');
        const trackerDots = container.querySelectorAll('.tracker-dot-svg');
        const nearest = (clientX) => {
            const rect = svg.getBoundingClientRect();
            const mouseX = clientX - rect.left;
            let closestIndex = 0, minDistance = Infinity;
            points.forEach((p, i) => {
                const d = Math.abs(p.x - mouseX);
                if (d < minDistance) {
                    minDistance = d;
                    closestIndex = i;
                }
            });
            return points[closestIndex];
        };

        svg.addEventListener('mousemove', (e) => {
            const point = nearest(e.clientX);
            if (point) {
                tooltip.style.display = '';
                tooltip.innerHTML = `<span class="epoch">Epoch ${point.epoch}:</span> ${tipText(point)}`;
                // (inside the chart: see cvChartTipLeft)
                tooltip.style.left = `${cvChartTipLeft(tooltip, point.x, width)}px`;
                tooltip.style.top = `${point.y}px`;
                trackerLine.setAttribute('x1', point.x);
                trackerLine.setAttribute('x2', point.x);
                trackerDots[0].setAttribute('cx', point.x);
                trackerDots[0].setAttribute('cy', point.y);
            }
        });

        // The tracker and the tooltip belong to the chart itself: over the
        // title or the labels of the block they stay out of sight.
        if (data.length > 1) {
            svg.addEventListener('mouseleave', () => {
                tooltip.style.display = 'none';
                trackerLine.setAttribute('x1', -999);
                trackerLine.setAttribute('x2', -999);
                trackerDots.forEach((dot) => { dot.setAttribute('cx', -999); dot.setAttribute('cy', -999); });
            });
        }

        svg.addEventListener('click', (e) => {
            const point = nearest(e.clientX);
            if (point) {
                const epochSelect = document.getElementById('epoch-select');
                if (epochSelect && epochSelect.value !== String(point.epoch)) {
                    epochSelect.value = point.epoch;
                    epochSelect.dispatchEvent(new Event('change'));
                }
            }
        });
    }

    // ============================================
    // URL STATE
    // ============================================
    function getUrlState() {
        const sp = new URLSearchParams(window.location.search);
        return { 
            tab: sp.get('tab') || null, 
            sort: sp.get('sort') || null, 
            epoch: sp.get('epoch') || null,
            validator: sp.get('validator') || null,
        	search: sp.get('search') || null 
        };
    }
    
    // Defaults stay out of the address: a plain visit keeps the bare URL,
    // a parameter shows up only when the visitor changes something.
    const URL_DEFAULTS = { tab: 'pools', sort: 'category', epoch: 'latest' };
    function setUrlState({tab, sort, epoch, search}) {
        const url = new URL(window.location);
        const put = (key, value) => {
            if (value && value !== URL_DEFAULTS[key]) url.searchParams.set(key, value);
            else url.searchParams.delete(key);
        };
        put('tab', tab);
        put('sort', sort);
        put('epoch', epoch);
        put('search', search);
        put('from', tab === 'validators' && cvRk ? cvRk.group : null);
        if (!url.searchParams.get('pool')) put('part', tab === 'validators' && cvRk ? cvRk.part : null);     // (on the page of a pool it is a part of that pool)
        history.replaceState(null, '', url);
    }

    // ============================================
    // THEME HANDLING
    // ============================================
    function applyTheme(theme) {
        const isDark = theme === 'dark';

        document.querySelectorAll('.sofzp-dashboard-section').forEach(c => 
            isDark ? c.classList.add('dark-theme') : c.classList.remove('dark-theme')
        );
        
        isDark ? document.body.classList.add('dark-theme-body') : document.body.classList.remove('dark-theme-body');

        // Sync with site-wide theme system: data-theme attribute on <html>
        // is what the Astro Layout and CSS variables read. Setting it here
        // keeps the site Header toggle and the dashboard breadcrumb toggle
        // in lockstep, regardless of which one the user clicks.
        document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');

        const breadcrumbToggle = document.getElementById('theme-toggle-breadcrumb');
        if (breadcrumbToggle) breadcrumbToggle.checked = isDark;
        
        // Block B: refresh pool logos for the new theme.
        // Two-pass strategy: first sync refresh uses current cache (instant fallback
        // to defaults for any URL we do not yet know about). Then an async scan
        // populates the cache for this theme and triggers another refresh when
        // results arrive, swapping in _light/_dark variants that do exist.
        refreshAllPoolLogos(isDark);
        scanLogoVariants(isDark, () => refreshAllPoolLogos(isDark));
        mapPaint();
        // (the lands are pictures: day and night are painted)
        landsPaint();
    }

    // ============================================
    // DATA HELPERS
    // ============================================
    function formatLocalSnapshot(iso) {
        const d = new Date(iso);
        const dt = new Intl.DateTimeFormat('en-GB', { 
            dateStyle: 'medium', 
            timeStyle: 'short' 
        }).format(d);
        const tzShort = new Intl.DateTimeFormat('en-GB', { timeZoneName: 'short' })
            .formatToParts(d)
            .find(p => p.type === 'timeZoneName')?.value 
            || Intl.DateTimeFormat().resolvedOptions().timeZone;
        return { dt, tzShort };
    }
    
    // ============================================
    // GROUP RESOLUTION
    // ============================================
    // A registry row is identified by its public_key. The short_name is the
    // label a given snapshot used, and the group is a view that the current
    // registry defines. Snapshots keep per-key numbers in aggregations.by_pool
    // (keyed by short_name), so a later regrouping - splitting one group into
    // two, or merging two into one - can be applied to the whole history
    // without re-scanning the cluster.
    //
    // canonicalKeyGroup: public_key -> group name from the latest snapshot's
    // pool_definitions, which mirror the current stakepools_list.csv.
    let canonicalKeyGroup = new Map();

    // Bumped whenever canonicalKeyGroup or nameRemap changes. The per-snapshot
    // short_name cache below stores this number alongside its map and rebuilds
    // when it no longer matches, because the same pool_definitions array is
    // resolved again after nameRemap is populated later in the init path.
    let resolutionVersion = 0;

    function invalidateGroupResolution() {
        resolutionVersion++;
    }

    function buildCanonicalKeyGroup(latestDefs) {
        canonicalKeyGroup = new Map();
        (latestDefs || []).forEach(def => {
            if (def && def.public_key && def.group) {
                canonicalKeyGroup.set(def.public_key, def.group);
            }
        });
        invalidateGroupResolution();
    }

    // Resolve one historical pool definition to its current group name.
    // Falls back to nameRemap, then to the definition's own group, for keys
    // that are no longer present in the registry.
    function canonicalGroupForDef(def) {
        if (!def) return null;
        if (def.public_key && canonicalKeyGroup.has(def.public_key)) {
            return canonicalKeyGroup.get(def.public_key);
        }
        if (def.group && nameRemap.has(def.group)) {
            return nameRemap.get(def.group);
        }
        return def.group || null;
    }

    // Per-snapshot map short_name -> current group name. Cached on the
    // pool_definitions array itself, so it is built once per snapshot rather
    // than once per validator.
    const shortNameGroupCache = new WeakMap();

    function getShortNameGroupMap(snapshotDefs) {
        if (!Array.isArray(snapshotDefs)) return new Map();

        const cached = shortNameGroupCache.get(snapshotDefs);
        if (cached && cached.version === resolutionVersion) return cached.map;

        const map = new Map();
        snapshotDefs.forEach(def => {
            if (!def || !def.short_name) return;
            const group = canonicalGroupForDef(def);
            if (group) map.set(def.short_name, group);
        });
        shortNameGroupCache.set(snapshotDefs, { version: resolutionVersion, map });
        return map;
    }

    // Return one validator's stake grouped by current group names.
    // Real snapshots carry aggregations.by_pool, which is what makes
    // retroactive regrouping possible. Pseudo-snapshots built from
    // aggregated-history.json carry only by_group, and those names are already
    // canonical, so that path keeps the previous behaviour.
    // ---------- stake that was taken out of a pool (v3.31.0) ----------
    // Whoever gives the token of a pool back can take stake instead of SOL. It
    // counts with the pool until it is gone, and stands apart there: one hatched
    // sign in the rows, in the tips, on the land and in the line under its title.
    const OUT_SIGN = '<i class="cv-out-sign" aria-hidden="true"></i>';
    const isOut = lamports => (lamports || 0) >= MIN_ACTIVE_STAKE;
    const outTag = (lamports, tip) => (isOut(lamports) ? '<span class="cv-out"' + (tip ? ' data-cv-tip="' + escapeHtml(tip) + '"' : '') + '>' + OUT_SIGN + formatCompact(lamportsToSol(lamports)) + '<em> taken out</em></span>' : '');
    // What comes of it: gone with the epoch, or nobody has told it to leave.
    function outWords(out, stay, past) {
        const go = Math.max(0, out - (stay || 0));
        const sol = v => formatNumber(lamportsToSol(v), lamportsToSol(v) < 10 ? 1 : 0) + ' SOL';
        if (!isOut(stay)) return past ? 'left with that epoch' : 'leaves with this epoch';
        if (!isOut(go)) return past ? 'had no order to leave yet' : 'has no order to leave yet';
        return past ? sol(go) + ' left with that epoch, ' + sol(stay) + ' had no order to leave yet' : sol(go) + ' leave with this epoch, ' + sol(stay) + ' have no order to leave yet';
    }
    // (a token has holders; where there is none, the owners took their stake back: the same rows for which the moves say so)
    const outNoToken = name => /^(MARINADE|MAR_SELECT|BOND_STAKE|LIDO_POOL)$/.test(name) || NO_POOLS.has(name) || (cvOwners.has(name) && cvMembers(name).every(outNoToken));
    const outBy = name => (outNoToken(name) ? 'taken back by its owners' : 'taken out by holders');
    const outHead = name => outBy(name).replace(/^./, c => c.toUpperCase());
    const outWhy = name => (outNoToken(name) ? 'The keys of this stake are with its owners again. It counts here until it is gone.' : 'Whoever gives the token of a pool back can take stake instead of SOL. It counts with the pool until it is gone.');
    const outTipRow = (name, out, stay, past) => (isOut(out) ? cvTipRow(OUT_SIGN, outHead(name), formatNumber(lamportsToSol(out), 2) + ' SOL') + '<div class="cv-tip-note">' + outWords(out, stay, past).replace(/^./, c => c.toUpperCase()) + '</div>' : '');
    function getResolvedGroups(validator, snapshotDefs) {
        const aggs = validator && validator.aggregations;
        if (!aggs) return [];

        if (!Array.isArray(aggs.by_pool) || aggs.by_pool.length === 0) {
            return (aggs.by_group || [])
                .filter(g => g && g.name)
                .map(g => ({
                    name: nameRemap.get(g.name) || g.name,
                    active_lamports: g.active_lamports || 0,
                    activating_lamports: g.activating_lamports || 0,
                    deactivating_lamports: g.deactivating_lamports || 0,
                    taken_out_lamports: g.taken_out_lamports || 0,
                    taken_out_staying_lamports: g.taken_out_staying_lamports || 0,
                    count: g.count || 0
                }));
        }

        const shortToGroup = getShortNameGroupMap(snapshotDefs);
        const byGroup = new Map();

        aggs.by_pool.forEach(entry => {
            if (!entry || !entry.name) return;

            const group = shortToGroup.get(entry.name) || nameRemap.get(entry.name) || entry.name;
            let acc = byGroup.get(group);
            if (!acc) {
                acc = {
                    name: group,
                    active_lamports: 0,
                    activating_lamports: 0,
                    deactivating_lamports: 0,
                    taken_out_lamports: 0,
                    taken_out_staying_lamports: 0,
                    count: 0
                };
                byGroup.set(group, acc);
            }
            acc.active_lamports += entry.active_lamports || 0;
            acc.activating_lamports += entry.activating_lamports || 0;
            acc.deactivating_lamports += entry.deactivating_lamports || 0;
            acc.taken_out_lamports += entry.taken_out_lamports || 0;
            acc.taken_out_staying_lamports += entry.taken_out_staying_lamports || 0;
            acc.count += entry.count || 0;
        });

        return Array.from(byGroup.values());
    }

    function createNameRemap(latestPoolDefs, allEpochData) {
        const keyToCanonicalGroup = new Map();
        (latestPoolDefs || []).forEach(def => {
            if (def.public_key && def.group) {
                keyToCanonicalGroup.set(def.public_key, def.group);
            }
        });

        // Group names that still exist in the current registry. A rename means
        // the old name is gone, so remapping it is safe. A split means the old
        // name is still in use by the keys that stayed behind, and remapping it
        // would erase their entire history into the new group. Splits are
        // handled by getResolvedGroups through by_pool, not here.
        const liveGroupNames = new Set(keyToCanonicalGroup.values());

        const oldNameToCanonical = new Map();
        (allEpochData || []).forEach(epochData => {
            (epochData.pool_definitions || []).forEach(def => {
                if (def.public_key && def.group) {
                    const canonicalName = keyToCanonicalGroup.get(def.public_key);
                    if (canonicalName && canonicalName !== def.group && !liveGroupNames.has(def.group)) {
                        oldNameToCanonical.set(def.group, canonicalName);
                    }
                }
            });
        });
        return oldNameToCanonical;
    }

    // ============================================
    // SUMMARY BLOCK
    // ============================================
    // What the tooltip of the mountain tells ("View from the top"): the
    // epoch on screen, how many validators - counted from the largest one
    // down - hold more than 40% and more than a half of its active
    // stake, the highest total on record and the first one of the history.
    // (Since Alpenglow 40% is the share that can stop the network, before it
    // was a third: the fewer validators hold it, the less the stake is spread.)
    let cvSummit = null;
    function cvSummitFacts(data, totalLamports, series, isPast) {
        const real = !data.__aggregated && Array.isArray(data.validators);
        const stakes = real ? data.validators.map(v => (v && v.totals && v.totals.total_active_lamports) || 0)
            .filter(x => x > 0).sort((a, b) => b - a) : [];
        const holders = (part) => {
            let sum = 0;
            for (let i = 0; i < stakes.length; i++) {
                sum += stakes[i];
                if (sum > totalLamports * part) return i + 1;
            }
            return 0;
        };
        const has = Array.isArray(series) && series.length > 1;
        return {
            epoch: data.metadata ? data.metadata.epoch : null,
            isPast: !!isPast,
            total: lamportsToSol(totalLamports),
            stop: totalLamports > 0 ? holders(0.4) : 0,
            half: totalLamports > 0 ? holders(1 / 2) : 0,
            high: has ? series.reduce((a, p) => (p.value > a.value ? p : a), series[0]) : null,
            first: has ? series.reduce((a, p) => (Number(p.epoch) < Number(a.epoch) ? p : a), series[0]) : null
        };
    }
    function showSummitTip(el) {
        const s = cvSummit;
        if (!s) return;
        const count = n => formatNumber(n) + (n === 1 ? ' validator' : ' validators');
        let html = '<div class="pool-tooltip-title cv-tip-pool">' + kitImg('alpine-tile', ' class="cv-tip-ico cv-tip-summit" aria-hidden="true"') +
            '<span>View from the top</span></div>' +
            (s.isPast && s.epoch !== null ? '<div class="pool-tooltip-epoch">Epoch ' + escapeHtml(String(s.epoch)) + '</div>' : '');
        if (s.stop > 0) {
            html += cvTipRow(cvTipIco('stake-rank'), '40% of the stake', count(s.stop)) +
                cvTipRow(cvTipIco('validators'), 'Half of the stake', count(s.half));
        }
        if (s.high) html += cvTipRow(cvTipIco('peak-stake'), 'Peak in epoch ' + escapeHtml(String(s.high.epoch)), shortSol(s.high.value) + ' SOL');
        if (s.first && Number(s.first.epoch) !== Number(s.epoch)) {
            const climb = s.total - s.first.value;
            html += cvTipRow(cvTipIco('change'), 'Since epoch ' + escapeHtml(String(s.first.epoch)),
                (climb >= 0 ? '+' : '-') + shortSol(Math.abs(climb)) + ' SOL');
        }
        if (s.stop > 0) html += '<div class="cv-flow-more">Validators are counted from the largest one down.</div>';
        cvShowTipHtml(el, html);
    }
    function populateSummaryBlock(data, historicStakeData, highlightEpoch, isStale = false) {
        const { metadata, validators } = data;
        let totalStake = 0, activatingStake = 0, deactivatingStake = 0, activeValidatorsCount = 0;
        
        validators.forEach(v => {
            if (v && v.totals) {
                totalStake += v.totals.total_active_lamports || 0;
                activatingStake += v.totals.total_activating_lamports || 0;
                deactivatingStake += v.totals.total_deactivating_lamports || 0;
                if (meetsStakeThreshold(v.totals.total_active_lamports, v.totals.total_activating_lamports)) {
                    activeValidatorsCount++;
                }
            }
        });
        
        cvNetworkActive = totalStake;
        cvSummit = cvSummitFacts(data, totalStake, historicStakeData, isStale);
        const epochNote = isStale ? `<span class="epoch-inline-note">in epoch ${metadata.epoch}</span>` : '';
        // Two charts side by side: the total active stake, and the number of
        // validators or the stake in motion (the switch is that chart's title).
        const net2 = historicStakeData ? cvNetSeries() : [];
        const summaryChartHtml = historicStakeData ?
            '<div class="cv-main-land"><div class="cv-ly-box" id="cv-main-land"></div></div>' : '';
        
        const cardValue = (lamports) => numPairHtml(lamportsToSol(lamports), 2);
        const cardTip = (label, lamports) => shortTipAttr(label, lamportsToSol(lamports));
        document.getElementById('summary-container').innerHTML = `
            <div class="sp-summary-card total-stake-card">
                <span class="title"><span class="cv-hero-mark" data-cv-summit="1">${kitImg('alpine-tile', ' class="cv-hero-tile" width="320" height="263" decoding="async" draggable="false"')}</span>Solana Mainnet Stake</span>
                ${summaryChartHtml}
                <div class="total-stake-grid">
                    <div class="total-stake-item"${cardTip('Total active stake', totalStake)}>
                        ${cardIco('active-stake')}
                        <div class="stake-info">
                            <span class="value">${cardValue(totalStake)}</span>
                            <span class="label">Total Active Stake${epochNote}</span>
                        </div>
                    </div>
                    <div class="total-stake-item"${cardTip('Activating', activatingStake)}>
                        ${cardIco('activating')}
                        <div class="stake-info">
                            <span class="value">${cardValue(activatingStake)}</span>
                            <span class="label">Activating${epochNote}</span>
                        </div>
                    </div>
                    <div class="total-stake-item"${cardTip('Deactivating', deactivatingStake)}>
                        ${cardIco('deactivating')}
                        <div class="stake-info">
                            <span class="value">${cardValue(deactivatingStake)}</span>
                            <span class="label">Deactivating${epochNote}</span>
                        </div>
                    </div>
                    <div class="total-stake-item">
                        ${cardIco('validators')}
                        <div class="stake-info">
                            <span class="value">${validators.length}</span>
                            <span class="label">Validators${epochNote}</span>
                        </div>
                    </div>
                </div>
                <div class="cv-idle" id="cv-idle" hidden></div>
            </div>`;
            
        cvIdleShow(metadata.epoch);
        if (historicStakeData) cvMainLand(net2, highlightEpoch);
    }

    // ---------- main page: the land of all stake (v3.17.0) ----------
    // One picture for the whole network: its stake since the first epoch, or
    // the number of validators, or the stake in motion.
    const MAIN_LAND = [['stake', 'All stake'], ['validators', 'Validators'], ['flow', 'In motion']];
    let mainLand = null;
    let mainLandMode = 'stake';
    function cvMainLand(points, highlightEpoch) {
        const box = document.getElementById('cv-main-land');
        mainLand = { points, highlightEpoch, width: box ? box.clientWidth : 0 };
        if (!box) return;
        const whole = v => formatNumber(Math.round(v), 0);
        const mode = mainLandMode;
        const all = new Map((cvHistoric ? cvHistoric.overall : []).map(p => [Number(p.epoch), p.value * 1e9]));
        const epochs = points.map(p => ({ epoch: p.epoch, ts: p.ts, active: mode === 'validators' ? p.validators : (all.get(p.epoch) || 0), stake: all.get(p.epoch) || 0, activating: p.value * 1e9, deactivating: p.down * 1e9, validators: p.validators }));
        epochs.forEach(e => { e.groups = [{ name: 'SOLANA', active: e.active }]; });
        const m = { epochs, poolColors: new Map([['SOLANA', mode === 'validators' ? '#6f62b5' : '#0f8f83']]), titleOf: () => 'Solana', selectedEpoch: highlightEpoch === null ? null : Number(highlightEpoch) };
        const pick = epoch => { const sel = document.getElementById('epoch-select'); if (sel && Array.from(sel.options).some(o => Number(o.value) === epoch)) { sel.value = String(epoch); sel.dispatchEvent(new Event('change')); } };
        const switcher = '<div class="cv-vd-toggle cv-vd-toggle-sm" id="cv-main-land-mode" role="group" aria-label="What the land shows">' + MAIN_LAND.map(x => '<button type="button" data-land="' + x[0] + '"' + (x[0] === mode ? ' class="active"' : '') + ' aria-pressed="' + (x[0] === mode) + '">' + x[1] + '</button>').join('') + '</div>';
        cvRenderLayers(box, m, { seed: 'mainnet', onEpoch: pick, bars: mode === 'flow' ? landMoves : null, floor: 0.42, air: 50, height: w => (w < 600 ? 150 : 178), fmt: mode === 'validators' ? whole : cvTlShort, amount: mode === 'validators' ? v => whole(v) + ' validators' : null, strips: (e0, n, by) => [
            mode === 'validators' ? { quiet: true, name: 'Stake', fmt: cvTlShort, v: by.map(e => (e ? e.stake : null)) } : { quiet: true, name: 'Validators', fmt: whole, v: by.map(e => (e ? e.validators : null)) },
            { quiet: true, ...landMoves(n, by) }
        ] });
        if (!document.getElementById('cv-main-land-mode')) box.insertAdjacentHTML('beforebegin', '<div class="cv-main-tools">' + switcher + '<span class="cv-vd-toggle cv-vd-toggle-sm cv-look" data-cv-look role="group" aria-label="Look of the charts">' + lookHtml() + '</span></div>');
        else document.getElementById('cv-main-land-mode').outerHTML = switcher;
    }
    document.addEventListener('click', (e) => {
        const b = e.target.closest ? e.target.closest('#cv-main-land-mode button') : null;
        if (!b || !mainLand) return;
        mainLandMode = b.getAttribute('data-land');
        cvMainLand(mainLand.points, mainLand.highlightEpoch);
    });
    window.addEventListener('resize', debounce(() => { const box = document.getElementById('cv-main-land'); if (mainLand && box && box.offsetParent && box.clientWidth !== mainLand.width) cvMainLand(mainLand.points, mainLand.highlightEpoch); }, 180));

    // Per epoch: the number of validators, and the stake activating and
    // deactivating across the network. A light epoch entry carries the
    // figures in __net; a full snapshot is summed here.
    function cvNetSeries() {
        const out = [];
        (allEpochData || []).forEach((d) => {
            if (!d || !d.metadata) return;
            let act = 0, deact = 0, count = 0;
            if (d.__net) {
                act = d.__net.activating; deact = d.__net.deactivating; count = d.__net.validators;
            } else {
                (d.validators || []).forEach((v) => {
                    if (!v || !v.totals) return;
                    act += v.totals.total_activating_lamports || 0;
                    deact += v.totals.total_deactivating_lamports || 0;
                    count++;
                });
            }
            out.push({ epoch: Number(d.metadata.epoch), ts: d.metadata.timestamp_utc, value: lamportsToSol(act), down: lamportsToSol(deact), validators: count });
        });
        return out.sort((a, b) => a.epoch - b.epoch);
    }

    // ============================================
    // POOL DATA AGGREGATION
    // ============================================
    // OWNERS (v3.15.0): one owner, several programs with stake accounts of
    // their own - the Foundation, Marinade. WHO gives the stake is one card,
    // one row, one plot and one page; WHAT FOR are the parts inside, each with
    // its own page and history. The list comes with the live data (entities);
    // this copy holds when it does not. A program that is the only one of its
    // owner with stake in an epoch stands alone, as any other pool does.
    const OWNERS_KNOWN = [
        { key: 'SOLANA_FOUNDATION', name: 'Solana Foundation', image: 'https://raw.githubusercontent.com/stakemap-sol/Solana-Stake-Pools-Research/refs/heads/main/imgs/solana.svg', url: 'https://solana.org', category: 'DELEGATION_PROGRAMS',
            description: 'The non-profit behind the Solana network. It gives its stake to validators in three ways: by the rules of its delegation program, as incentive stake from a second wallet, and at its own discretion',
            groups: [{ group: 'SFDP_STAKE', label: 'Delegation Program' }, { group: 'SF_INCENTIVE', label: 'Incentive Stake' }, { group: 'SF_DISCRETIONARY', label: 'Discretionary Stake' }] },
        { key: 'MARINADE_DAO', name: 'Marinade', image: 'https://raw.githubusercontent.com/stakemap-sol/Solana-Stake-Pools-Research/refs/heads/main/imgs/marinade.png', url: 'https://marinade.finance', category: 'PAID_STAKEPOOLS',
            description: 'Liquid and native staking on Solana. Marinade gives stake in two ways: by auction to validators that post a bond, and to the chosen set of Marinade Select',
            groups: [{ group: 'MARINADE', label: 'Marinade' }, { group: 'MAR_SELECT', label: 'Select' }] }
    ];
    let cvOwners = new Map();               // key -> owner
    let cvOwnerByGroup = new Map();         // group of the registry -> key of its owner
    function cvSetOwners(list) {
        const good = (Array.isArray(list) && list.length ? list : OWNERS_KNOWN).filter(o => o && o.key && o.name && Array.isArray(o.groups) && o.groups.length > 1);
        // (a part with the name of its owner would read as the whole of it)
        const label = (o, p) => (p.label === o.name ? { MARINADE: 'Auction' }[p.group] || 'Main part' : p.label);
        cvOwners = new Map(good.map(o => [o.key, { ...o, groups: o.groups.map(p => ({ ...p, label: label(o, p) })), category: kindOf({ group: o.key, category: o.category }) }]));
        cvOwnerByGroup = new Map();
        good.forEach(o => o.groups.forEach(p => cvOwnerByGroup.set(p.group, o.key)));
    }
    cvSetOwners(null);
    // The groups behind a name: the programs of an owner, or the group itself.
    const cvMembers = name => (cvOwners.has(name) ? cvOwners.get(name).groups.map(p => p.group) : [name]);
    let cvProofs = {};                  // group -> [{ label, url }], the pages that name its keys
    const cvOwnerDef = o => ({ group: o.key, short_name: o.key, long_name: o.name, image: o.image || '', url: o.url || '', category: o.category || 'OTHER', description: o.description || '', type: '' });
    // The definition of a group of the registry or of an owner, null for an unknown name.
    const cvDefOf = name => (cvOwners.has(name) ? cvOwnerDef(cvOwners.get(name)) : (latestPoolDefinitions.find(d => d.group === name) || null));
    // The short name of a program next to its owner: "Delegation Program".
    // A program keeps its colour everywhere: its place in the list of the owner.
    const OWNER_COLORS = ['var(--header-color)', '#63c2b3', '#e2a63b', '#8a6fd1'];
    // (its colour is a shade of the colour of its owner, the same on the land, in the bars and in the rows)
    const cvPartColor = name => STAKER_COLORS[name] || OWNER_COLORS[cvPartNo(name)];
    const cvPartPaint = name => '--c:' + cvPartColor(name);
    const cvPartNo = name => { const o = cvOwners.get(cvOwnerByGroup.get(name)); return o ? o.groups.findIndex(p => p.group === name) % 4 : 0; };
    // The parts of an owner are programs or pools where they choose validators by
    // rules of their own; an exchange, or a holder without a name, has parts.
    const cvPartWord = key => (/^(DELEGATION_PROGRAMS|PAID_STAKEPOOLS)$/.test((cvOwners.get(key) || {}).category || '') ? 'programs' : 'parts');
    const isRest = name => name === 'OTHER';
    const cvFolds = name => cvOwnerByGroup.get(name);
    const cvPartLabel = name => { const o = cvOwners.get(cvOwnerByGroup.get(name)); return o ? (o.groups.find(p => p.group === name) || {}).label || name : name; };
    // "Stake in this pool", "Stake from this owner": the words of the page that is open.
    const cvByOwner = () => cvOwners.has(currentPoolGroup) || NO_POOLS.has(currentPoolGroup);
    const cvHere = words => (cvByOwner() ? words.replace(/\bin this pool\b/i, 'from this owner').replace(/\bby this pool\b/i, 'by this owner') : words);
    // What a validator has from a group, or from all programs of an owner together.
    function cvPickGroup(groups, name) {
        if (!cvOwners.has(name)) return groups.find(g => g.name === name);
        const own = groups.filter(g => cvOwnerByGroup.get(g.name) === name);
        return own.length ? own.reduce((a, g) => { ['active_lamports', 'activating_lamports', 'deactivating_lamports', 'taken_out_lamports', 'taken_out_staying_lamports', 'count'].forEach(k => { a[k] += g[k] || 0; }); return a; },
            { name, active_lamports: 0, activating_lamports: 0, deactivating_lamports: 0, taken_out_lamports: 0, taken_out_staying_lamports: 0, count: 0, parts: own }) : undefined;
    }
    // The programs of one owner in a list of pools become one entry, as long as
    // two of them hold stake. A validator with stake from two programs counts once.
    function foldOwners(list) {
        const done = new Set();
        const out = [];
        list.forEach(g => {
            const key = cvOwnerByGroup.get(g.name);
            const parts = key ? list.filter(x => cvOwnerByGroup.get(x.name) === key).sort((a, b) => b.total_active_lamports - a.total_active_lamports) : [];
            if (parts.length < 2) { out.push(g); return; }
            if (done.has(key)) return;
            done.add(key);
            const o = cvOwners.get(key);
            const sum = k => parts.reduce((a, x) => a + (x[k] || 0), 0);
            const votes = new Set();
            parts.forEach(x => (x.votes || new Set()).forEach(v => votes.add(v)));
            out.push({ name: key, parts, category: o.category || parts[0].category, definition: cvOwnerDef(o), total_active_lamports: sum('total_active_lamports'), total_activating_lamports: sum('total_activating_lamports'),
                total_deactivating_lamports: sum('total_deactivating_lamports'), total_validator_count: votes.size || sum('total_validator_count'), active_validator_count: votes.size || sum('active_validator_count'),
                staker_keys: Array.from(new Set([].concat(...parts.map(x => x.staker_keys || [])))), withdrawer_keys: Array.from(new Set([].concat(...parts.map(x => x.withdrawer_keys || [])))) });
        });
        return out;
    }
    // The series of an owner: the sum of its programs, epoch by epoch.
    function ownerSeries(of) {
        const kept = new Map();
        return name => {
            if (!cvOwners.has(name)) return of(name);
            if (!kept.has(name)) {
                const by = new Map();
                cvMembers(name).forEach(g => (of(g) || []).forEach(d => by.set(Number(d.epoch), (by.get(Number(d.epoch)) || 0) + d.value)));
                kept.set(name, by.size ? Array.from(by, ([epoch, value]) => ({ epoch, value })).sort((a, b) => a.epoch - b.epoch) : null);
            }
            return kept.get(name);
        };
    }
    // The parts of an owner as one bar in full colours (each is a fact of the
    // chain). A click on a part shows that one alone in the same card, "All"
    // brings the owner back; the name of the card leads to its page.
    const ownerPick = new Map();        // owner -> the part a visitor looks at
    const ownerPicked = g => (g && g.parts ? g.parts.find(x => x.name === ownerPick.get(g.name)) || null : null);
    function ownerPartsHtml(parts, epoch, cls, picked) {
        const sum = parts.reduce((a, x) => a + x.total_active_lamports, 0) || 1;
        const off = x => (picked && picked !== x.name ? ' class="is-off"' : '');
        return '<div class="cv-ow' + (cls ? ' ' + cls : '') + '"><div class="cv-ow-bar" aria-hidden="true">' + parts.map(x => '<i data-ow-part="' + escapeHtml(x.name) + '"' + off(x) + ' style="flex-grow:' + Math.max(4, Math.round(x.total_active_lamports / sum * 1000)) + ';' + cvPartPaint(x.name) + '"></i>').join('') + '</div>' +
            '<div class="cv-ow-keys' + (picked ? ' has-pick' : '') + '" role="group" aria-label="Show one part alone">' +
            parts.map(x => '<button type="button" data-ow-part="' + escapeHtml(x.name) + '" aria-pressed="' + (picked === x.name) + '" style="' + cvPartPaint(x.name) + '" data-cv-tip="' + escapeHtml(cvPartLabel(x.name) + (picked === x.name ? '\nClick for all of them' : '')) + '">' + cvMark(x.name, { paint: cvPartPaint(x.name) }) + '<small>' + escapeHtml(cvPartLabel(x.name).replace(/ (Program|Stake)$/, '')) + '</small><b>' + shortSol(lamportsToSol(x.total_active_lamports)) + '</b></button>').join('') + '</div></div>';
    }

    // A pool that says what its stake is for shows it on its card the same way
    // (v3.34.0): the parts of its target, each one leads to the page of the pool
    // with that part chosen. The files are small and come after the cards.
    const cardParts = new Map();        // key of a program -> its parts.json, null when there is none
    function poolPartsHtml(group, epoch, cls) {
        const key = PW_FILES[group];
        if (!key || !cvProgramsUrl) return '';
        if (!cardParts.has(key)) {
            cvPartsFile(key).then(d => {
                cardParts.set(key, d);
                document.querySelectorAll('.cv-ow-wait[data-of="' + group + '"]').forEach(x => { x.outerHTML = poolPartsHtml(group, Number(x.dataset.epoch), cls); });
            });
            return '<span class="cv-ow-wait" hidden data-of="' + escapeHtml(group) + '" data-epoch="' + epoch + '"></span>';
        }
        const d = cardParts.get(key);
        const last = d ? d.epochs[d.epochs.length - 1] : 0;
        const j = d ? d.epochs.indexOf(epoch > last && epoch - last <= PG_LAG ? last : epoch) : -1;
        const list = j < 0 ? [] : d.parts.map((p, i) => ({ key: p.key, label: p.label, short: (PART_SHORT[key] || {})[p.key] || cvShortPart(p.label), l: p.lamports[j] || 0, n: p.validators[j] || 0, real: key === 'jito' || p.kind === 'chain', color: PW_COLORS[i % 4] })).filter(p => p.l >= MIN_ACTIVE_STAKE);
        if (list.length < 2) return '';
        const sum = list.reduce((a, p) => a + p.l, 0);
        return '<div class="cv-ow is-parts' + (cls ? ' ' + cls : '') + '"><div class="cv-ow-bar" aria-hidden="true">' + list.map(p => '<i' + (p.real ? '' : ' class="is-aim"') + ' style="flex-grow:' + Math.max(4, Math.round(p.l / sum * 1000)) + ';--c:' + p.color + '"></i>').join('') + '</div><div class="cv-ow-keys">' +
            list.map(p => '<a data-cv-nav href="' + escapeHtml(poolHref(group, epoch) + '&part=' + encodeURIComponent(p.key)) + '" data-cv-tip="' + escapeHtml(p.label + '\n' + (p.real ? 'Epoch ' : 'Target of epoch ') + d.epochs[j] + ': ' + formatNumber(lamportsToSol(p.l), 0) + ' SOL' + (p.n ? ' on ' + formatNumber(p.n, 0) + (p.n === 1 ? ' validator' : ' validators') : '')) + '">' + cvPartMark(group, p.key) + '<small>' + escapeHtml(p.short) + '</small><b>' + cvPart3(p.l) + '</b></a>').join('') + '</div></div>';
    }
    // (three digits are enough where four amounts share one line: 496K, 1.29M)
    const cvPart3 = lamports => { const v = lamportsToSol(lamports); return v >= 1e6 ? formatNumber(v / 1e6, 2) + 'M' : v >= 1e4 ? formatNumber(v / 1e3, 0) + 'K' : v >= 1e3 ? formatNumber(v / 1e3, 1) + 'K' : formatNumber(v, 0); };

    // poolDefs supplies category and key metadata for the rendered cards.
    // snapshotDefs supplies the short_name to public_key link for the snapshot
    // these validators came from, and defaults to poolDefs when both are the
    // same set. The main dashboard render passes latestPoolDefinitions as
    // poolDefs, so it must pass the snapshot's own definitions separately.
    function aggregatePoolData(validators, poolDefs, snapshotDefs) {
        const resolveDefs = snapshotDefs || poolDefs;
        const aggregatedGroups = {};
        const definitionsMap = {};
        const poolsByGroup = {};

        (poolDefs || []).forEach(def => {
            if (!definitionsMap[def.group]) definitionsMap[def.group] = def;
            if (!poolsByGroup[def.group]) poolsByGroup[def.group] = [];
            poolsByGroup[def.group].push(def);
        });

        (validators || []).forEach(validator => {
            const resolved = getResolvedGroups(validator, resolveDefs);
            if (resolved.length === 0) return;

            resolved.forEach(group => {
                const groupName = group.name;

                if (!aggregatedGroups[groupName]) {
                    const def = definitionsMap[groupName] || {};
                    const category = kindOf(def);
                    aggregatedGroups[groupName] = {
                        name: groupName,
                        category,
                        total_active_lamports: 0,
                        total_activating_lamports: 0,
                        total_deactivating_lamports: 0,
                        total_validator_count: 0,
                        active_validator_count: 0,
                        definition: def,
                        staker_keys: [],
                        withdrawer_keys: []
                    };
                }
                
                const g = aggregatedGroups[groupName];
                g.total_active_lamports += group.active_lamports || 0;
                g.total_activating_lamports += group.activating_lamports || 0;
                g.total_deactivating_lamports += group.deactivating_lamports || 0;
                g.total_validator_count++;
                if (meetsStakeThreshold(group.active_lamports, group.activating_lamports)) {
                    g.active_validator_count++;
                    // (for the programs of an owner: which validators, to count each once)
                    if (cvOwnerByGroup.has(groupName) && validator.info && validator.info.vote_pubkey) (g.votes = g.votes || new Set()).add(validator.info.vote_pubkey);
                }
            });
        });

        for (const groupName in aggregatedGroups) {
            if (poolsByGroup[groupName]) {
                poolsByGroup[groupName].forEach(pool => {
                    if (pool.type === 'S' && pool.public_key) {
                        aggregatedGroups[groupName].staker_keys.push(pool.public_key);
                    }
                    if (pool.type === 'W' && pool.public_key) {
                        aggregatedGroups[groupName].withdrawer_keys.push(pool.public_key);
                    }
                });
            }
        }
        
        return aggregatedGroups;
    }

    // The card of a pool on the Pools tab, top to bottom: the plot and the
    // name (a real link to the pool page), two head cells, the chart of the
    // active stake, four small cells, one line of the description (it opens
    // in place) and a row with the site of the pool and its keys.
    function poolCardHtml(g, sparklineData, highlightEpoch, isStale = false, selEpoch = null, owner = null, layers = null) {
        const title = cleanText(g.definition.long_name) || g.name;
        const displayTitle = g.name === 'OTHER' ? 'Other Stakes' : title;
        const epoch = isStale ? Number(selEpoch) : Number(latestEpochNumber);
        const inEpoch = isStale ? ' in epoch ' + selEpoch : '';
        const pastEpoch = isStale ? selEpoch : null;
        const sol = lamportsToSol(g.total_active_lamports);
        const solShown = cardSol(sol);

        const hasChart = !!sparklineData && sparklineData.length >= 1;
        const chartContainerId = `chart-container-${g.name.replace(/\s+/g, '-')}-${Math.random().toString(36).slice(2,7)}`;
        if (hasChart) chartsToRedraw.push({ id: chartContainerId, data: sparklineData, title: '', highlightEpoch, lazy: true, opts: { hill: g.name, card: true, layers } });

        // The sprite stands on a plot (see POOL PLOTS); at that size the
        // larger sprite file is needed. data-logo-default lets a theme switch
        // swap the flat logo that stands in when there is no sprite.
        const isDarkTheme = document.body.classList.contains('dark-theme-body');
        const logoHtml = (isRest(g.name) || !g.definition.image)
            ? `<div class="card-header-logo card-header-logo-svg cv-plot" data-season="${seasonOf(epoch)}">${isRest(g.name) ? plotTileHtml(g.name, epoch, 256, lamportsToSol(g.total_active_lamports)) + otherIsoImg(256) : ''}${OTHER_GROUP_SVG}</div>`
            : `<div class="card-header-logo cv-plot" data-season="${seasonOf(epoch)}">${plotTileHtml(g.name, epoch, 256, lamportsToSol(g.total_active_lamports))}<img src="${resolveLogoUrlSync(g.definition.image, isDarkTheme, 256)}" data-logo-default="${g.definition.image}" data-logo-iso="256" alt="" loading="lazy" decoding="async"></div>`;

        // Change of the active stake since the epoch before (the history of the pool has it).
        const before = hasChart ? sparklineData.find(d => Number(d.epoch) === epoch - 1) : null;
        const delta = before ? g.total_active_lamports - Math.round(before.value * 1e9) : null;
        const change = delta === null ? null : cvSignedSol(delta);
        const share = cvNetworkActive > 0 ? g.total_active_lamports / cvNetworkActive * 100 : null;
        const cells = [
            flowCell('activating', 'Activating', g.total_activating_lamports, pastEpoch),
            flowCell('deactivating', 'Deactivating', g.total_deactivating_lamports, pastEpoch),
            { icon: 'change', label: 'Change vs ' + (epoch - 1), value: change ? change.text : '-', cls: change ? change.cls : '',
                zero: !change || change.text === '0',
                tip: change ? 'Active stake against epoch ' + (epoch - 1) + ': ' + (delta > 0 ? '+' : '') + formatNumber(lamportsToSol(delta), 2) + ' SOL'
                    : 'No stake from this pool in epoch ' + (epoch - 1) },
            { icon: 'share', label: 'Share of stake', value: share === null ? '-' : shareText(share), zero: !(share > 0),
                tip: 'Share of all the active stake on Solana' + inEpoch }
        ];

        let descText = cleanText(g.definition.description);
        if (g.name === 'OTHER' && !descText) {
            descText = 'Aggregate of all stakes that do not match any defined pool or stakeholder category. ' +
                      'This includes validators that are not captured by other groups rules or keys.';
        }
        const url = cleanText(g.definition.url);
        let host = '';
        if (isValidHttpUrl(url)) {
            try { host = new URL(url).hostname.replace(/^www\./, ''); } catch (_) { host = ''; }
        }
        // Keys: one round sign each (the kind and the key are in its tooltip, a
        // click copies the key); a long list ends with the number of the rest.
        const keys = ['OTHER', 'SELF_STAKE', 'ID_STAKE'].includes(g.name) ? []
            : g.staker_keys.map(k => [k, 'Staker']).concat(g.withdrawer_keys.map(k => [k, 'Withdrawer']));
        const keySign = ([k, kind]) => keySignHtml(kind, k, 'fa-key');
        const poolLink = escapeHtml(poolHref(g.name, epoch));
        const keysShown = keys.length > CARD_KEYS_SHOWN ? CARD_KEYS_SHOWN - 1 : keys.length;
        const keysHtml = keys.length
            ? '<span class="cv-pc-keys">' + keys.slice(0, keysShown).map(keySign).join('') +
              (keys.length > keysShown ? '<a class="cv-pc-more" data-cv-nav href="' + poolLink + '" data-cv-tip="' +
                  escapeHtml((keys.length - keysShown) + ' more keys on the page of the pool') + '">+' + (keys.length - keysShown) + '</a>' : '') + '</span>'
            : '';
        const aboutHtml = (descText || host || keysHtml)
            ? '<div class="cv-pc-about">' +
              (descText ? '<div class="cv-pc-desc" role="button" tabindex="0" aria-expanded="false"><p>' + descText +
                  '</p><i class="fas fa-chevron-down" aria-hidden="true"></i></div>' : '') +
              ((host || keysHtml) ? '<div class="cv-pc-foot">' +
                  (host ? '<a class="cv-pc-site" href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(host) +
                      '<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>' : '') + keysHtml + '</div>' : '') +
              '</div>'
            : '';

        return `
            <div class="sp-block sp-group-card sp-pool-card" data-pool-group="${g.name}"${owner || g.parts ? ` data-owner="${(owner || g).name}"` : ''}>
                <div class="card-header" style="cursor: pointer;">
                    <a class="cv-card-link" data-cv-nav href="${poolLink}">${logoHtml}<span class="pool-name">${cvLinkLabelHtml(displayTitle)}</span></a>
                </div>
                <div class="card-body">
                    <div class="card-main-content">
                        ${headCellsHtml([
                            { icon: 'active-stake', label: 'Active stake', value: sol > 0 ? solShown.text : '0',
                                tip: (isStale || !solShown.exact) ? 'Active stake' + inEpoch + ': ' + formatNumber(sol, 2) + ' SOL' : '' },
                            { icon: 'people', label: 'Active validators', value: formatNumber(g.active_validator_count),
                                tip: 'Validators with ' + lamportsToSol(MIN_ACTIVE_STAKE) + ' SOL or more of active or activating stake from this pool' + inEpoch }
                        ])}
                        ${hasChart ? `<div class="interactive-chart-container" id="${chartContainerId}"></div>` : ''}
                        ${owner || g.parts ? ownerPartsHtml((owner || g).parts, epoch, '', owner ? g.name : '') : poolPartsHtml(g.name, epoch)}
                        ${microCellsHtml(cells)}
                    </div>
                    ${aboutHtml}
                </div>
            </div>`;
    }

    function orderedCategories(groupsArr, baseOrder) {
        const seen = new Set();
        const order = [];
        
        (baseOrder || []).forEach(cat => {
            if (cat && cat !== 'OTHER' && !seen.has(cat)) { 
                seen.add(cat); 
                order.push(cat); 
            }
        });
        
        const catsInData = Array.from(new Set(groupsArr.map(g => g.category || 'OTHER')));
        catsInData.forEach(cat => {
            if (cat && cat !== 'OTHER' && !seen.has(cat)) { 
                seen.add(cat); 
                order.push(cat); 
            }
        });
        
        if (catsInData.includes('OTHER')) order.push('OTHER');
        
        return order;
    }
    
    // ============================================
    // THE LIST OF POOLS (v3.3.0): cards that page, small tiles, a table
    // ============================================
    // The list has to hold hundreds of pools and stay short. Cards stand in
    // rows that page sideways (a deck); a pool under SMALL_POOL_SOL is a small
    // tile; a pool of the registry without stake in the epoch waits behind
    // one line at the end. The same list as a table is one click away and the
    // choice is kept.
    const POOLS_VIEWS = ['cards', 'table', 'map'];
    // (an address can ask for a view: /?view=map)
    const poolsViewAsked = new URLSearchParams(window.location.search).get('view');
    let poolsView = [poolsViewAsked, safeStorage.getItem('poolsView')].find(v => POOLS_VIEWS.indexOf(v) >= 0) || 'cards';
    const SMALL_POOL_SOL = 1000;
    const DECK_ROWS = 2;            // rows of a page when the cards are sorted by a measure
    let poolsLast = null;           // what the list on screen was made of
    let poolsEmptyOpen = false;     // the pools without stake are unfolded
    const ownersOpen = new Set();   // owners whose programs are unfolded in the table
    const poolsTilesOpen = new Set();   // places whose tiles are all shown

    const poolTitle = g => (g.name === 'OTHER' ? 'Other Stakes' : (cleanText((g.definition || {}).long_name) || g.name));
    const isSmallPool = g => g.name !== 'OTHER' && g.total_active_lamports + g.total_activating_lamports < SMALL_POOL_SOL * 1e9;
    // (a pool without a picture shows the letters of its name)
    const poolLogoMini = (g, size) => (!isRest(g.name) && !isValidHttpUrl((g.definition || {}).image)
        ? '<span class="cv-flow-logo is-initials">' + escapeHtml(getInitials(poolTitle(g), g.name)) + '</span>'
        : cvSourceLogoMini({ name: g.name, def: g.definition || {}, title: poolTitle(g) }, size || 96));
    const POOL_MEASURES = {
        stake: g => g.total_active_lamports,
        validators: g => g.active_validator_count,
        activating: g => g.total_activating_lamports,
        deactivating: g => g.total_deactivating_lamports,
        change: g => g.delta
    };
    // Change of the active stake against the epoch before, null when the
    // history has no such epoch for the pool.
    function poolDelta(g, series, epoch) {
        const before = series ? series.find(d => Number(d.epoch) === epoch - 1) : null;
        return before ? g.total_active_lamports - Math.round(before.value * 1e9) : null;
    }
    function sortPools(list, mode, asc) {
        const byStake = (a, b) => b.total_active_lamports - a.total_active_lamports;
        if (mode === 'name') {
            return list.sort((a, b) => poolTitle(a).localeCompare(poolTitle(b), 'en', { sensitivity: 'base' }) * (asc ? -1 : 1));
        }
        const of = POOL_MEASURES[mode] || POOL_MEASURES.stake;
        if (mode === 'change') {
            // (a pool without a number to compare with goes to the end)
            return list.sort((a, b) => ((of(a) === null) - (of(b) === null)) || ((of(b) - of(a)) * (asc ? -1 : 1)) || byStake(a, b));
        }
        const min = (mode === 'activating' || mode === 'deactivating') ? MIN_ACTIVE_STAKE : 0;
        return list.sort((a, b) => sortCmp(of(a), of(b), asc, min) || byStake(a, b));
    }

    // A deck: cards side by side in a box that scrolls sideways and stops at
    // a card. When there are more cards than fit, the edge of the next one
    // stays in sight with an arrow on it, the row moves a little when it is
    // seen for the first time, and the line under it opens all cards at once.
    // The pager stands in the header of the same section.
    const pagerHtml = (cls) => '<span class="cv-pager' + (cls ? ' ' + cls : '') + '" hidden>' +
        '<button type="button" class="cv-pager-btn is-first" aria-label="Back to the first pools" hidden><i class="fas fa-angles-left" aria-hidden="true"></i></button>' +
        '<button type="button" class="cv-pager-btn is-prev" aria-label="Previous pools"><i class="fas fa-chevron-left" aria-hidden="true"></i></button>' +
        '<span class="cv-pager-pos" aria-live="polite"></span>' +
        '<button type="button" class="cv-pager-btn is-next" aria-label="Next pools"><i class="fas fa-chevron-right" aria-hidden="true"></i></button></span>';
    const poolsDecksOpen = new Set();      // keys of the rows that show all their cards
    const deckEdgeHtml = (dir) => '<button type="button" class="cv-deck-edge is-' + dir + '" data-deck-go="' + dir + '" tabindex="-1" aria-hidden="true" hidden>' +
        '<i class="fas fa-chevron-' + (dir === 'prev' ? 'left' : 'right') + '"></i></button>';
    // total: all cards of the row; more: they do not fit side by side.
    const deckHtml = (inner, key, label, total, more) => {
        const open = more && poolsDecksOpen.has(key);
        return '<div class="cv-deck' + (open ? ' is-open' : (more ? ' is-more' : '')) + '" role="group" aria-label="' + escapeHtml(label) + '"><div class="cv-deck-track" data-deck="' +
            escapeHtml(key) + '">' + inner + '</div>' + (more && !open ? deckEdgeHtml('prev') + deckEdgeHtml('next') : '') + '</div>' +
            (more ? '<button type="button" class="cv-more-line cv-deck-all" data-deck-open="' + escapeHtml(key) + '" aria-expanded="' + (open ? 'true' : 'false') + '">' +
                (open ? 'Show less' : 'Show all ' + poolsCount(total, key)) + '<i class="fas fa-chevron-' + (open ? 'up' : 'down') + '" aria-hidden="true"></i></button>' : '');
    };
    function deckState(track) {
        const items = track.children;
        if (!items.length || !track.clientWidth || track.parentNode.classList.contains('is-open')) return null;
        const step = items.length > 1 ? items[1].offsetLeft - items[0].offsetLeft : track.clientWidth;
        const gap = step - items[0].offsetWidth;
        const per = Math.max(1, Math.round((track.clientWidth - 2 * parseFloat(getComputedStyle(track).paddingLeft || 0) + gap) / step));
        const first = Math.min(items.length - 1, Math.max(0, Math.round(track.scrollLeft / step)));
        const left = track.scrollWidth - track.clientWidth - track.scrollLeft;
        return { items, step, per, first, last: Math.min(items.length, first + per) - 1, prev: track.scrollLeft > 4, next: left > 4 };
    }
    function deckSync(track) {
        const box = track.closest('[data-deck-box]');
        const s = deckState(track);
        if (!box || !s) return;
        const pages = s.items[0].classList.contains('cv-deck-page');
        const from = pages ? Number(s.items[s.first].dataset.from) : s.first + 1;
        const to = pages ? Number(s.items[s.last].dataset.to) : s.last + 1;
        const total = pages ? Number(s.items[s.items.length - 1].dataset.to) : s.items.length;
        box.querySelectorAll('.cv-pager').forEach(p => {
            p.hidden = !(s.prev || s.next);
            const text = (from === to ? String(from) : from + '-' + to) + ' of ' + total;
            const pos = p.querySelector('.cv-pager-pos');
            if (pos.textContent !== text) pos.textContent = text;
            p.querySelector('.is-first').hidden = s.first <= s.per + 1;     // (from the third page on: one page back is the arrow)
            p.querySelector('.is-prev').disabled = !s.prev;
            p.querySelector('.is-next').disabled = !s.next;
        });
        box.classList.toggle('has-pager', s.prev || s.next);
        const deck = track.parentNode;
        deck.classList.toggle('has-prev', s.prev);
        deck.classList.toggle('has-next', s.next);
        deck.querySelectorAll('.cv-deck-edge').forEach(b => { b.hidden = b.classList.contains('is-prev') ? !s.prev : !s.next; });
    }
    const calmMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    function deckGo(track, back) {
        const s = deckState(track);
        if (!s) return;
        deckLearned = true;
        track.scrollBy({ left: (back ? -1 : 1) * s.per * s.step, behavior: calmMotion() ? 'auto' : 'smooth' });
    }
    const deckFirst = track => track.scrollTo({ left: 0, behavior: calmMotion() ? 'auto' : 'smooth' });
    // The small move of a row that is seen for the first time: until the
    // visitor has paged a row once, then he knows.
    let deckLearned = false;
    const deckNudged = new Set();
    const deckSeen = ('IntersectionObserver' in window) ? new IntersectionObserver(entries => entries.forEach(en => {
        if (!en.isIntersecting) return;
        const track = en.target;
        deckSeen.unobserve(track);
        const key = track.dataset.deck;
        if (deckLearned || deckNudged.has(key) || calmMotion() || track.scrollLeft > 4 || !track.parentNode.classList.contains('has-next') || !track.animate) return;
        deckNudged.add(key);
        Array.from(track.children).forEach(el => el.animate([
            { transform: 'translateX(0)' }, { transform: 'translateX(-34px)', offset: 0.42 }, { transform: 'translateX(5px)', offset: 0.8 }, { transform: 'translateX(0)' }
        ], { duration: 950, delay: 350, easing: 'ease-in-out' }));
    }), { threshold: 0.6 }) : null;
    const decksIn = root => Array.from((root || document).querySelectorAll('.cv-deck-track'));
    const deckQueue = new Set();
    function deckSyncSoon(track) {
        if (deckQueue.has(track)) return;
        deckQueue.add(track);
        requestAnimationFrame(() => { deckQueue.delete(track); deckSync(track); });
    }
    // (a scroll event does not bubble, but the document sees it on the way down)
    document.addEventListener('scroll', (e) => {
        if (e.target && e.target.nodeType === 1 && e.target.classList.contains('cv-deck-track')) deckSyncSoon(e.target);
    }, { capture: true, passive: true });
    document.addEventListener('click', (e) => {
        const at = sel => (e.target && e.target.closest ? e.target.closest(sel) : null);
        const edge = at('.cv-deck-edge');
        if (edge) { deckGo(edge.parentNode.querySelector('.cv-deck-track'), edge.dataset.deckGo === 'prev'); return; }
        const btn = at('.cv-pager-btn');
        if (!btn) return;
        const box = btn.closest('[data-deck-box]');
        const track = box ? box.querySelector('.cv-deck-track') : null;
        if (!track) return;
        if (btn.classList.contains('is-first')) deckFirst(track); else deckGo(track, btn.classList.contains('is-prev'));
        // A page of two rows is taller than a phone or a small screen: after
        // the pager under it the new page starts at its top.
        if (btn.closest('.cv-pager').classList.contains('is-foot') && box.getBoundingClientRect().top < 0) {
            box.scrollIntoView({ behavior: calmMotion() ? 'auto' : 'smooth', block: 'start' });
        }
    });
    // A click on a card that only shows its edge brings the card in (the
    // keyboard, detail 0, opens the card it stands on).
    document.addEventListener('click', (e) => {
        if (e.detail === 0) return;
        const track = e.target && e.target.closest ? e.target.closest('.cv-deck.is-more > .cv-deck-track') : null;
        const item = track ? Array.from(track.children).find(el => el.contains(e.target)) : null;
        if (!item || !cvPlainClick(e)) return;
        const s = deckState(track);
        const i = s ? Array.prototype.indexOf.call(s.items, item) : -1;
        if (i < 0 || (i >= s.first && i <= s.last)) return;
        e.preventDefault();
        e.stopPropagation();
        deckGo(track, i < s.first);
    }, true);

    // A small pool: its logo, name and stake in one line, a link to its page.
    function poolTileHtml(g, epoch) {
        const sol = lamportsToSol(g.total_active_lamports);
        const up = (g.total_activating_lamports || 0) >= MIN_ACTIVE_STAKE;
        const down = (g.total_deactivating_lamports || 0) >= MIN_ACTIVE_STAKE;
        const n = g.active_validator_count;
        return '<a class="cv-tile" data-cv-nav href="' + escapeHtml(poolHref(g.name, epoch)) + '">' + poolLogoMini(g) +
            '<span class="cv-tile-text"><b>' + escapeHtml(poolTitle(g)) + '</b><small>' + cardSol(sol).text + ' SOL' +
            '<span class="cv-tile-n">, ' + formatNumber(n) + (n === 1 ? ' validator' : ' validators') + '</span>' +
            (up ? ' <i class="fas fa-arrow-trend-up cv-vd-pos" aria-label="Stake is activating"></i>' : '') +
            (down ? ' <i class="fas fa-arrow-trend-down cv-vd-neg" aria-label="Stake is deactivating"></i>' : '') + '</small></span></a>';
    }
    // A pool of the registry without stake in the epoch.
    function poolEmptyTileHtml(g, series, epoch) {
        const held = (series || []).filter(d => d.value > 0);
        const before = held.filter(d => Number(d.epoch) < epoch).pop();
        const after = held.find(d => Number(d.epoch) > epoch);
        const note = before ? 'Stake until epoch ' + before.epoch : (after ? 'Stake from epoch ' + after.epoch : 'No stake since epoch ' + DATASET_FIRST_EPOCH);
        const at = before ? before.epoch : (after ? after.epoch : null);
        return '<a class="cv-tile is-empty" data-cv-nav href="' + escapeHtml(poolHref(g.name, at === null ? latestEpochNumber : at)) + '">' + poolLogoMini(g) +
            '<span class="cv-tile-text"><b>' + escapeHtml(poolTitle(g)) + '</b><small>' + note + '</small></span></a>';
    }
    // Two full rows of tiles (three on a small screen), then "Show more".
    function tilesHtml(tiles, key, title, width) {
        if (!tiles.length) return '';
        const across = Math.max(2, Math.floor((width - 18) / 224));
        const limit = across * (across > 3 ? 2 : 3);
        const open = poolsTilesOpen.has(key) || tiles.length <= limit + 1;
        const shown = open ? tiles : tiles.slice(0, limit);
        return '<div class="cv-tiles-box">' + (title ? '<div class="cv-tiles-title">' + title + '</div>' : '') +
            '<div class="cv-tiles">' + shown.join('') + '</div>' +
            (open ? '' : '<button type="button" class="cv-more-line" data-tiles-open="' + escapeHtml(key) + '">Show ' + (tiles.length - limit) +
                ' more<i class="fas fa-chevron-down" aria-hidden="true"></i></button>') + '</div>';
    }

    // Keeps the rows where they are when only the numbers change (another
    // epoch, a change of the theme): the place of every deck by its key.
    const deckPlaces = root => new Map(decksIn(root).map(t => [t.dataset.deck, t.scrollLeft]));
    function deckRestore(root, places) {
        decksIn(root).forEach(t => {
            const x = places ? places.get(t.dataset.deck) : 0;
            if (x) { t.style.scrollBehavior = 'auto'; t.scrollLeft = x; t.style.scrollBehavior = ''; }
            deckSync(t);
            if (deckSeen && t.parentNode.classList.contains('is-more')) deckSeen.observe(t);
        });
    }
    // Columns of a page of cards: as many as fit the list, up to three.
    const poolsColumns = (width) => Math.max(1, Math.min(3, Math.floor((width + 25) / (330 + 25))));

    let poolsCard = null;               // one card of the list again, by the name of its owner
    function poolsCardsHtml(p, columns, width) {
        const card = g => { const x = ownerPicked(g); return poolCardHtml(x || g, p.series((x || g).name), p.highlightEpoch, p.isStale, p.selEpoch, x ? g : null, g.parts ? hillLayers((x ? [x] : g.parts).map(y => y.name), p.series) : null); };
        poolsCard = name => { const g = p.list.find(x => x.name === name); return g ? card(g) : ''; };
        const small = p.list.filter(isSmallPool);
        const big = p.list.filter(g => !isSmallPool(g));
        const smallTitle = 'Small pools <span>under ' + formatNumber(SMALL_POOL_SOL) + ' SOL</span>';
        if (p.mode !== 'category') {
            const per = columns > 1 ? columns * DECK_ROWS : 1;
            let inner = '';
            if (per === 1) inner = big.map(card).join('');
            else for (let i = 0; i < big.length; i += per) {
                inner += '<div class="cv-deck-page" data-from="' + (i + 1) + '" data-to="' + Math.min(big.length, i + per) + '">' + big.slice(i, i + per).map(card).join('') + '</div>';
            }
            const head = '<div class="cv-list-head"><span class="cv-list-count">' + big.length + (big.length === 1 ? ' pool' : ' pools') + '</span>' + pagerHtml() + '</div>';
            return '<div class="cv-list" data-deck-box>' + head + deckHtml(inner, 'measure', 'Pools', big.length, big.length > per) + (per > 1 ? pagerHtml('is-foot') : '') + '</div>' +
                (small.length ? '<div class="category-section cv-cat cv-cat-tiles">' + tilesHtml(small.map(g => poolTileHtml(g, p.epoch)), 'small', smallTitle, width) + '</div>' : '');
        }
        let html = '';
        p.categories.forEach(cat => {
            const cards = big.filter(g => (g.category || 'OTHER') === cat);
            const tiles = small.filter(g => (g.category || 'OTHER') === cat);
            const n = cards.length + tiles.length;
            if (!n) return;
            const title = categoryName(cat);
            const size = cards.length ? ' cv-cat-n' + Math.min(3, cards.length) : ' cv-cat-tiles';
            html += '<div class="category-section cv-cat' + size + '" data-deck-box data-cat="' + escapeHtml(cat) + '" data-nav="' + escapeHtml(navName(categoryName(cat))) + '">' +
                '<div class="category-header"><div class="title">' + escapeHtml(title) + '</div><div class="cv-cat-tools">' +
                (cat === 'OTHER' && n === 1 ? '' : '<div class="meta">' + poolsCount(n, cat) + '</div>') + (cards.length > 1 ? pagerHtml() : '') + '</div></div>' +
                (cards.length ? deckHtml(cards.map(card).join(''), cat, title, cards.length, cards.length > columns) : '') +
                tilesHtml(tiles.map(g => poolTileHtml(g, p.epoch)), cat, cards.length ? smallTitle : '', cards.length && cards.length < columns ? width * cards.length / columns : width) + '</div>';
        });
        return '<div class="cv-cats">' + html + '</div>';
    }

    // The same list as a table. The classes are those of the stakers table of
    // a validator, so both tables behave alike on a phone (the names stand
    // still, the numbers scroll sideways).
    function poolsTableHtml(p) {
        const E = p.epoch;
        const mode = p.mode;
        const head = (key, label, cls, tip, short) => {
            const on = mode === key;
            return '<button type="button" class="cv-st-h' + (cls ? ' ' + cls : '') + (short ? ' has-short' : '') + (on ? ' is-sorted' : '') + '" data-pools-sort="' + key + '"' +
                (tip ? ' data-cv-tip="' + tip + '"' : '') + (short ? ' aria-label="' + label + '"' : '') + '><span class="cv-st-hl">' + label + '</span>' +
                (short ? '<span class="cv-st-hs">' + short + '</span>' : '') + ' <i class="fas ' +
                (on ? (currentSortAsc !== (key === 'name') ? 'fa-caret-up' : 'fa-caret-down') : 'fa-sort') + '" aria-hidden="true"></i></button>';
        };
        const NONE = '<span class="cv-st-none" role="img" aria-label="none"></span>';
        const stake = lamports => {
            const sol = lamportsToSol(lamports);
            return '<span class="cv-st-c" data-label="Active stake, SOL">' + (sol >= 0.005
                ? '<span class="cv-st-full">' + formatNumber(sol, sol >= 1000 ? 0 : 2) + '</span><span class="cv-st-short">' + cardSol(sol).text + '</span>'
                : '<span class="cv-vd-muted">0</span>') + '</span>';
        };
        const flow = (label, lamports, up) => {
            const sol = lamportsToSol(lamports || 0);
            return '<span class="cv-st-c cv-st-flow" data-label="' + label + '">' + ((lamports || 0) >= MIN_ACTIVE_STAKE
                ? '<span class="' + (up ? 'cv-vd-pos' : 'cv-vd-neg') + '"><i class="fas ' + (up ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down') + '" aria-hidden="true"></i> ' +
                  (formatCompact(sol) === '0' ? '&lt;1' : formatCompact(sol)) + '</span>' : NONE) + '</span>';
        };
        const change = delta => {
            const d = delta === null || delta === undefined ? null : cvSignedSol(delta);
            return '<span class="cv-st-c" data-label="Change vs epoch ' + (E - 1) + '">' +
                (!d ? '<span class="cv-vd-muted">-</span>' : (d.text === '0' ? NONE : '<span class="' + d.cls + '">' + d.text + '</span>')) + '</span>';
        };
        // The bar compares the pools with each other: the largest one fills it.
        // (stake without a known owner is no pool and has no bar)
        const top = Math.max(1, ...p.list.filter(g => !isRest(g.name)).map(g => g.total_active_lamports));
        const share = g => {
            const lamports = g.total_active_lamports;
            const pct = cvNetworkActive > 0 ? lamports / cvNetworkActive * 100 : 0;
            return '<span class="cv-st-c cv-st-share" data-label="Share of stake">' + (isRest(g.name) ? '' : '<span class="cv-st-bar">' +
                (lamports > 0 ? '<i style="width:' + Math.max(1.5, lamports / top * 100).toFixed(1) + '%;background:' + landColor(g.name) + '"></i>' : '') + '</span>') + '<span class="cv-st-pct">' +
                (pct > 0 ? shareText(pct) : NONE) + '</span></span>';
        };
        const row = (g, part) => {
            const href = escapeHtml(poolHref(g.name, E));
            const title = part === undefined ? poolTitle(g) : cvPartLabel(g.name);
            const open = g.parts && ownersOpen.has(g.name);
            // (the programs of an owner unfold under its row)
            const fold = g.parts ? '<button type="button" class="cv-ow-fold" data-owner-fold="' + escapeHtml(g.name) + '" aria-expanded="' + (open ? 'true' : 'false') + '">' + g.parts.length + ' ' + cvPartWord(g.name) + '<i class="fas fa-chevron-' + (open ? 'up' : 'down') + '" aria-hidden="true"></i></button>' : '';
            return '<div class="cv-st-row' + (part === undefined ? '' : ' is-part" style="' + cvPartPaint(g.name)) + '"><span class="cv-st-c cv-st-source"><a class="cv-st-logo" data-cv-nav href="' + href + '" tabindex="-1" aria-hidden="true">' +
                poolLogoMini(g) + '</a><span class="cv-vd-src-text"><a class="cv-vd-src-name" data-cv-nav href="' + href + '">' + cvLinkLabelHtml(title) + '</a>' +
                (mode === 'category' || part !== undefined ? '' : '<span class="cv-vd-src-cat">' + escapeHtml(categoryOf(g)) + '</span>') + fold + '</span></span>' +
                stake(g.total_active_lamports) + share(g) +
                '<span class="cv-st-c" data-label="Validators">' + (g.active_validator_count ? formatNumber(g.active_validator_count) : NONE) + '</span>' +
                flow('Activating', g.total_activating_lamports, true) + flow('Deactivating', g.total_deactivating_lamports, false) + change(g.delta) +
                '<span class="cv-st-c cv-st-trend" data-label="Stake over time">' + cvMiniSpark(p.series(g.name), E) + '</span></div>' + (open ? g.parts.map(x => row(x, true)).join('') : '');
        };
        // Small pools fold into one line at the end of their part of the table.
        const part = (list, key) => {
            const small = list.filter(isSmallPool);
            const open = poolsTilesOpen.has('table:' + key) || small.length < 3;
            return list.filter(g => open || !isSmallPool(g)).map(g => row(g)).join('') + (open ? ''
                : '<button type="button" class="cv-st-fold" data-tiles-open="' + escapeHtml('table:' + key) + '">' + small.length + ' small pools under ' +
                  formatNumber(SMALL_POOL_SOL) + ' SOL<i class="fas fa-chevron-down" aria-hidden="true"></i></button>');
        };
        let rows = '';
        if (mode === 'category') {
            p.categories.forEach(cat => {
                const list = p.list.filter(g => (g.category || 'OTHER') === cat);
                if (!list.length) return;
                const sum = list.reduce((a, g) => a + g.total_active_lamports, 0);
                rows += '<div class="cv-st-group" data-nav="' + escapeHtml(navName(categoryName(cat))) + '"><span>' + escapeHtml(categoryName(cat)) + '</span><span class="cv-st-group-meta">' + poolsCount(list.length, cat) + ', ' + cardSol(lamportsToSol(sum)).text + ' SOL, ' +
                    shareText(cvNetworkActive > 0 ? sum / cvNetworkActive * 100 : 0) + '</span></div>' + part(list, cat);
            });
        } else {
            rows = part(p.list, 'all');
        }
        return '<div class="cv-st-wrap cv-pools-table"><div class="cv-st" data-cv-scroll="x"><div class="cv-st-row cv-st-head">' +
            head('name', 'Pool', 'cv-st-source') + head('stake', 'Active, SOL', '', '', 'Stake') +
            '<div class="cv-st-h" data-cv-tip="Share of all the active stake on Solana. The bar is relative to the largest pool"><span class="cv-st-hl">Share</span></div>' +
            head('validators', 'Validators', '', '', cardIco('people')) + head('activating', 'Activating', '', '', cardIco('activating')) +
            head('deactivating', 'Deactivating', '', '', cardIco('deactivating')) +
            head('change', 'vs ' + (E - 1), '', 'Change of the active stake against epoch ' + (E - 1)) +
            '<div class="cv-st-h cv-st-trend has-short"><span class="cv-st-hl">Stake over time</span><span class="cv-st-hs"><i class="fas fa-chart-line" aria-hidden="true"></i></span></div></div>' +
            rows + '</div>' + scrollArrowsHtml('x') + '</div>';
    }

    // ---------- the map (v3.30.0): a third view of the same list ----------
    // Islands are categories, lands are pools: the more stake, the larger the
    // land. The map is laid out from the list itself, so a pool that comes,
    // grows or leaves finds its place without a new picture: an island is
    // packed from its largest land outwards, a coast is drawn around it, then
    // the islands take their places around the largest one. The sea, the ground,
    // the trees and the boats are painted (public/brand/map), in the season of the
    // epoch on the page: nobody chooses it, it changes with the year. On a narrow
    // screen the same islands stand below each other, and a tap brings one of them near.
    const MAP_STEP = 12;            // one step of the grid of the lands, in units of the map
    const MAP_COAST = 24;           // from a land to the water
    const MAP_NARROW = 880;         // below this width one island is open at a time
    const MAP_CELL = 10;            // the raster on which islands look for their places
    const MAP_TALL = 640;           // units from side to side of the map of a narrow screen
    let mapNow = null;              // { plan, season, narrow, p, things } of the map on the page
    let mapIsle = new URLSearchParams(window.location.search).get('isle') || null;     // a narrow screen: the category whose island is open
    const mapPlans = new Map();
    const mapSide = sol => Math.max(4, Math.min(17, Math.round(15 * Math.pow(sol / 3e7, 0.36))));
    // The name on a land: without the words that every pool has.
    const mapName = g => (poolTitle(g).replace(/ \(genesis\)$|^Old big (?=once)/g, '').replace(/^once/, 'Once').replace(/^Solana Foundation (?=\S)/, '').replace(/ (liquid staking|stake ?pool|staked sol|wrapped sol|staked|delegation program|delegation pool|performance pool|discretionary stake|stake|pool)$/i, '') || poolTitle(g));
    // The lands of one island, the largest in the middle: s = side in steps, x and y = middle of its top face.
    function mapPack(sides, wide, gap = 3) {
        const put = [];
        sides.forEach(s => {
            const reach = 6 + Math.ceil(Math.sqrt(put.reduce((a, t) => a + (t.s + gap) * (t.s + gap), 0)) * 0.95 + s);
            let best = null;
            for (let i = -reach; i <= reach && put.length; i++) for (let j = -reach; j <= reach; j++) {
                const ci = i + s / 2, cj = j + s / 2;
                const cost = Math.pow((ci - cj) / 2 / wide, 2) + Math.pow((ci + cj) / 4, 2);
                if (best && cost >= best.cost) continue;
                if (put.every(t => i >= t.i + t.s + gap || t.i >= i + s + gap || j >= t.j + t.s + gap || t.j >= j + s + gap)) best = { i, j, cost };
            }
            put.push({ s, i: best ? best.i : -Math.round(s / 2), j: best ? best.j : -Math.round(s / 2) });
        });
        return put.map(t => ({ w: t.s * MAP_STEP, x: (t.i - t.j) * MAP_STEP / 2, y: (t.i + t.j + t.s) * MAP_STEP / 4 }));
    }
    // How far a point is from the lands of an island (soft where two meet), with bays.
    function mapField(lands, seed) {
        const soft = 10;
        const near = lands.map(t => [t.x, t.y, t.w / 2, t.w / 4]);
        return (x, y) => {
            let sum = 0;
            for (const [tx, ty, a, b] of near) {
                const px = Math.abs(x - tx), py = Math.abs(y - ty);
                if (px > a + 100 || py > b + 100) continue;
                // (the distance to the edge of a rhombus, less than 0 inside)
                const h = Math.max(-1, Math.min(1, ((a - 2 * px) * a - (b - 2 * py) * b) / (a * a + b * b)));
                const d = Math.hypot(px - 0.5 * a * (1 - h), py - 0.5 * b * (1 + h)) * Math.sign(px * b + py * a - a * b);
                sum += Math.exp(-d / soft);
            }
            return (sum > 0 ? -soft * Math.log(sum) : 200) - 2.6 * (Math.sin(x / 27 + seed) + Math.sin(y / 15 + seed * 2.1) + Math.sin((x - y) / 39 + seed * 3.7));
        };
    }
    // The line where a field has a value: closed rings of points (marching squares).
    function mapRings(grid, level) {
        const { v, nx, ny, x0, y0, step } = grid;
        const at = (i, j) => v[j * nx + i];
        const next = new Map();      // (a point is known by the side of the grid it lies on)
        const cut = (i, j, k, l) => { const a = at(i, j), b = at(k, l), t = (level - a) / (b - a); return [x0 + (i + (k - i) * t) * step, y0 + (j + (l - j) * t) * step, (j * nx + i) * 2 + (l > j ? 1 : 0)]; };
        for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
            const a = at(i, j) < level, b = at(i + 1, j) < level, c = at(i + 1, j + 1) < level, d = at(i, j + 1) < level;
            const n = (a ? 8 : 0) + (b ? 4 : 0) + (c ? 2 : 0) + (d ? 1 : 0);
            if (!n || n === 15) continue;
            const T = () => cut(i, j, i + 1, j), R = () => cut(i + 1, j, i + 1, j + 1), B = () => cut(i, j + 1, i + 1, j + 1), L = () => cut(i, j, i, j + 1);
            const lines = { 1: [[B, L]], 2: [[R, B]], 3: [[R, L]], 4: [[T, R]], 5: [[T, L], [B, R]], 6: [[T, B]], 7: [[T, L]], 8: [[L, T]], 9: [[B, T]], 10: [[L, B], [R, T]], 11: [[R, T]], 12: [[L, R]], 13: [[B, R]], 14: [[L, B]] }[n];
            lines.forEach(([p, q]) => { const s = p(); next.set(s[2], [s, q()[2]]); });
        }
        const rings = [];
        while (next.size) {
            const ring = [];
            let k = next.keys().next().value;
            while (next.has(k)) { const [s, e] = next.get(k); next.delete(k); ring.push([s[0], s[1]]); k = e; }
            if (ring.length > 8) rings.push(ring);
        }
        return rings;
    }
    // The whole map: islands = [{ cat, sum, lands: [{ g, w, x, y }], rings }], w and h = its size.
    // one: a single island for a narrow screen, this many px wide.
    // What stands on the sign of an island, and half of its width in units of the map, which is w wide
    // (the letters keep 11 px where the map gets small, so a sign grows against it there).
    const mapSignWords = (cat, tall) => (cat === 'IDLE' ? (tall ? 'No validator' : 'Without a validator') : (cat === 'OTHER' ? (tall ? 'No known owner' : 'Stake without a known owner')
        : (tall ? categoryName(cat).replace(/ (programs|pools|protocols)$| stake pools$/, '') : categoryName(cat))));
    const mapSignPx = tall => Math.max(11, Math.min(15, tall * 0.019));      // (as in the css)
    const mapSignHalf = (isle, w, tall) => ((mapSignWords(isle.cat, tall) + cardSol(lamportsToSol(isle.sum)).text).length * 0.56 + (isle.ships ? 4.4 : 2.8)) * (tall ? 0.518 * mapSignPx(tall) * w / tall : 0.0063 * w) + 4;
    const mapSignHigh = (w, tall) => (mapSignPx(tall) * 1.96 + 1.5) * w / tall + 3;
    // Ships at anchor (v3.33.0): SOL in stake accounts that no validator has. One ship stands for five million SOL.
    const FLEET_SOL = 5e6;
    const mapShips = idle => (idle ? Math.max(1, Math.min(14, Math.round(lamportsToSol(idle.lamports) / FLEET_SOL))) : 0);
    // The places of n ships around the middle, row behind row.
    function mapFleet(n) {
        const wide = n > 9 ? 4 : (n > 4 ? 3 : 2);
        const rows = Math.ceil(n / wide);
        return Array.from({ length: n }, (_, i) => {
            const row = Math.floor(i / wide), here = Math.min(wide, n - row * wide);
            return [(i % wide - (here - 1) / 2) * 50 + (here === wide ? (row % 2 ? 13 : -13) : 0), (row - (rows - 1) / 2) * 31];
        });
    }
    // one: a single island, this many px wide. tall: the map of a narrow screen, this many px wide.
    function mapPlan(groups, one, fleet, tall) {
        const sizes = G => G.list.map(g => { const s = mapSide(lamportsToSol(g.total_active_lamports)); return one ? Math.round(5 + s * 0.62) : s; });
        const mark = groups.map(G => G.cat + ':' + G.list.map(g => g.name + mapSide(lamportsToSol(g.total_active_lamports))).join()).join('|') + (one ? Math.round(one / 12) : '') + (fleet ? '|' + fleet : '') + (tall ? '|t' + Math.round(tall / 12) : '');
        if (mapPlans.has(mark)) return mapPlans.get(mark);
        // (a finger needs a land of 46 px: the more lands, the taller the island)
        const n1 = one ? groups[0].list.length : 0;
        const shape = n1 > 30 ? 0.42 : (n1 > 16 ? 0.55 : (n1 > 7 ? 0.7 : 1));
        const isles = groups.map((G, n) => {
            const lands = mapPack(sizes(G), one ? shape : (tall && G.list.length > 30 ? 1.5 : 1.25), one ? (n1 > 7 ? 5 : 4) : 3).map((t, i) => ({ ...t, name: G.list[i].name }));
            const field = mapField(lands, n * 1.7 + 0.6);
            const edge = one ? 56 : 90;
            const box = [Math.min(...lands.map(t => t.x - t.w / 2)) - edge, Math.min(...lands.map(t => t.y - t.w / 4)) - 90, Math.max(...lands.map(t => t.x + t.w / 2)) + edge, Math.max(...lands.map(t => t.y + t.w / 4)) + 90];
            const step = 7;
            const grid = { step, x0: box[0], y0: box[1], nx: Math.ceil((box[2] - box[0]) / step) + 1, ny: Math.ceil((box[3] - box[1]) / step) + 1 };
            grid.v = new Float32Array(grid.nx * grid.ny);
            for (let j = 0; j < grid.ny; j++) for (let i = 0; i < grid.nx; i++) grid.v[j * grid.nx + i] = field(box[0] + i * step, box[1] + j * step);
            // The name of the island stands over its northern coast.
            const top = lands.reduce((a, t) => (t.y - t.w / 4 < a.y - a.w / 4 ? t : a));
            const sign = [top.x, Math.max(top.y - top.w / 4 - 30, Math.min(...lands.map(t => t.y - t.w * 0.42)) - 6)];
            const cells = [];
            const room = MAP_COAST + (one ? 22 : (tall ? 20 : 44));
            const sum = G.list.reduce((a, g) => a + g.total_active_lamports, 0);
            const half = tall ? mapSignHalf({ cat: G.cat, sum }, MAP_TALL, tall) : (G.cat === 'OTHER' ? 166 : 116);
            const high = tall ? mapSignHigh(MAP_TALL, tall) : 34;
            for (let y = Math.floor(box[1] / MAP_CELL); y <= box[3] / MAP_CELL; y++) for (let x = Math.floor(box[0] / MAP_CELL); x <= box[2] / MAP_CELL; x++) {
                const X = (x + 0.5) * MAP_CELL, Y = (y + 0.5) * MAP_CELL;
                if (field(X, Y) < room || (!one && Math.abs(X - sign[0]) < half && Y > sign[1] - high && Y < sign[1])) cells.push([x, y]);
            }
            return { cat: G.cat, lands, grid, sign, cells, sum };
        });
        // (the roadstead has no land: ships, a line of floats around them and a sign)
        if (fleet) {
            const ships = mapFleet(fleet);
            const rx = Math.max(...ships.map(s => Math.abs(s[0]))) + 42, ry = Math.max(...ships.map(s => Math.abs(s[1]))) + 36;
            const sign = [0, -ry - 6];
            const half = tall ? mapSignHalf({ cat: 'IDLE', sum: fleet * FLEET_SOL * 1e9, ships }, MAP_TALL, tall) : 154;
            const high = tall ? mapSignHigh(MAP_TALL, tall) : 36;
            const cells = [];
            for (let y = Math.floor((sign[1] - high - 2) / MAP_CELL); y <= (ry + 20) / MAP_CELL; y++) for (let x = -Math.ceil(Math.max(rx + 20, half + 6) / MAP_CELL); x <= Math.max(rx + 20, half + 6) / MAP_CELL; x++) {
                const X = (x + 0.5) * MAP_CELL, Y = (y + 0.5) * MAP_CELL;
                if (Math.pow(X / (rx + 16), 2) + Math.pow(Y / (ry + 14), 2) < 1 || (Math.abs(X) < half && Y > sign[1] - high && Y < sign[1])) cells.push([x, y]);
            }
            isles.push({ cat: 'IDLE', lands: [], ships, rx, ry, sign, cells, sum: fleet * FLEET_SOL * 1e9 });
        }
        // The islands, the largest first, each one as near to the middle as it can. The ships come last, so no island moves for them.
        const taken = new Set();
        const cellKey = (x, y) => x * 4096 + y;
        const spots = [];
        for (let y = -90; y <= 90 && !tall; y += 2) for (let x = -90; x <= 90; x += 2) spots.push([x, y, Math.pow(x / 1.7, 2) + y * y]);
        spots.sort((a, b) => a[2] - b[2]);
        // (a narrow screen: in the order of the list, each one as high as it can, from the left and from the right in turn)
        if (tall) isles.forEach((isle, n) => {
            const xs = isle.cells.map(c => c[0]), ys = isle.cells.map(c => c[1]);
            const left = Math.min(...xs), wide = Math.max(...xs) - left + 1, top = Math.min(...ys), across = Math.floor(MAP_TALL / MAP_CELL);
            const slack = Math.max(0, across - wide), row = Array.from({ length: slack + 1 }, (_, i) => (n % 2 ? slack - i : i));
            for (let y = 0; !isle.placed; y++) for (const x of row) {
                if (!isle.cells.every(c => !taken.has(cellKey(c[0] - left + x + 2048, c[1] - top + y + 2048)))) continue;
                // (alone in its row it stands a little off the side)
                isle.dx = (x - left) * MAP_CELL; isle.dy = (y - top) * MAP_CELL; isle.placed = true;
                isle.cells.forEach(c => taken.add(cellKey(c[0] - left + x + 2048, c[1] - top + y + 2048)));
                break;
            }
        });
        else isles.slice().sort((a, b) => (a.ships ? 1 : 0) - (b.ships ? 1 : 0) || b.cells.length - a.cells.length).forEach(isle => {
            const cx = Math.round(isle.cells.reduce((a, c) => a + c[0], 0) / isle.cells.length), cy = Math.round(isle.cells.reduce((a, c) => a + c[1], 0) / isle.cells.length);
            const spot = spots.find(([x, y]) => isle.cells.every(c => !taken.has(cellKey(c[0] - cx + x + 2048, c[1] - cy + y + 2048)))) || [0, 0];
            isle.dx = (spot[0] - cx) * MAP_CELL;
            isle.dy = (spot[1] - cy) * MAP_CELL;
            isle.cells.forEach(c => taken.add(cellKey(c[0] - cx + spot[0] + 2048, c[1] - cy + spot[1] + 2048)));
        });
        const all = isles.flatMap(i => i.cells.map(c => [c[0] * MAP_CELL + i.dx, c[1] * MAP_CELL + i.dy]));
        // (one island: water above and below for what floats there)
        if (one) { const top = Math.min(...all.map(c => c[1])), low = Math.max(...all.map(c => c[1])), mid = all[0][0]; all.push([mid, top - 26], [mid, low + 64]); }
        const x0 = tall ? 0 : Math.min(...all.map(c => c[0])) - 6, y0 = Math.min(...all.map(c => c[1])) - 6;
        const w = tall ? MAP_TALL : Math.max(...all.map(c => c[0])) - x0 + MAP_CELL + 6, h = Math.max(...all.map(c => c[1])) - y0 + MAP_CELL + 6;
        const water = mapWater(isles, x0, y0, w, h);
        isles.forEach(i => {
            i.dx -= x0; i.dy -= y0;
            i.lands.forEach(t => { t.x += i.dx; t.y += i.dy; });
            const half = mapSignHalf(i, w, tall);
            i.sign = [Math.max(half, Math.min(w - half, i.sign[0] + i.dx)), one ? -99 : i.sign[1] + i.dy];
            if (i.ships) { i.rings = []; i.groves = []; i.cells = null; return; }
            i.grid.x0 += i.dx; i.grid.y0 += i.dy;
            i.rings = [21, 10, 0, -8].map(d => mapRings(i.grid, MAP_COAST + d));
            i.cells = i.grid = null;
            i.mid = i.lands.reduce((a, t) => a + t.y, 0) / i.lands.length;
            i.groves = mapGroves(i, 7 + i.lands.length * 13);
        });
        const plan = { isles, w: Math.round(w), h: Math.round(h), water, tall };
        mapHarbour(plan);
        if (mapPlans.size > 12) mapPlans.clear();
        mapPlans.set(mark, plan);
        return plan;
    }
    // Trees and rocks on the free ground of an island: along its coast, away from
    // the lands. Tall ones stand at the back, low ones at the front.
    function mapGroves(isle, seed) {
        const r = landRandom('isle' + seed);
        const out = [];
        isle.rings[3].forEach(ring => {
            for (let i = Math.floor(r() * 4); i < ring.length; i += 2 + Math.floor(r() * 4)) {
                const [x, y] = ring[i];
                const back = y < isle.mid;
                const w = back ? 24 + r() * 14 : 17 + r() * 9;
                // (the lands lie over the picture: a crown must not end under one)
                const free = isle.lands.every(t => Math.abs(x - t.x) / (t.w / 2 + w * 0.42) + Math.abs(y - t.y) / (t.w / 4 + 7) > 1 && Math.abs(x - t.x) / (t.w / 2 + w * 0.3) + Math.abs(y - w * 0.75 - t.y) / (t.w / 4 + 5) > 1);
                if (r() < (back ? 0.72 : 0.4) && free && out.every(o => Math.hypot(o.x - x, (o.y - y) * 1.6) > (o.w + w) * 0.3) && Math.abs(x - isle.sign[0]) + Math.max(0, y - isle.sign[1]) * 3 > 70)
                    out.push({ x, y: y + 3, w, kind: back ? (r() < 0.5 ? 0 : (r() < 0.6 ? 2 : 1)) : (r() < 0.62 ? 3 : 1) });
            }
        });
        return out;
    }
    // How far every point of the water is from the coasts, in cells: boats and all the rest look for their places on it.
    function mapWater(isles, x0, y0, w, h) {
        const nx = Math.ceil(w / MAP_CELL), ny = Math.ceil(h / MAP_CELL);
        const d = new Float32Array(nx * ny).fill(99);
        isles.forEach(i => i.cells.forEach(c => {
            const x = Math.round((c[0] * MAP_CELL + i.dx - x0) / MAP_CELL), y = Math.round((c[1] * MAP_CELL + i.dy - y0) / MAP_CELL);
            if (x >= 0 && y >= 0 && x < nx && y < ny) d[y * nx + x] = 0;
        }));
        const near = (k, x, y, dx, dy, by) => { if (x + dx >= 0 && x + dx < nx && y + dy >= 0 && y + dy < ny) d[k] = Math.min(d[k], d[k + dy * nx + dx] + by); };
        for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const k = y * nx + x; near(k, x, y, -1, 0, 1); near(k, x, y, 0, -1, 1); near(k, x, y, -1, -1, 1.4); near(k, x, y, 1, -1, 1.4); }
        for (let y = ny - 1; y >= 0; y--) for (let x = nx - 1; x >= 0; x--) { const k = y * nx + x; near(k, x, y, 1, 0, 1); near(k, x, y, 0, 1, 1); near(k, x, y, 1, 1, 1.4); near(k, x, y, -1, 1, 1.4); }
        return { nx, ny, d };
    }
    // Piers where a coast looks to the south-east, lighthouses on the outer capes of the map.
    function mapHarbour(plan) {
        plan.piers = [];
        plan.lights = [];
        plan.isles.forEach(isle => {
            if (isle.ships) return;
            const ring = isle.rings[2].slice().sort((a, b) => b.length - a.length)[0];
            if (!ring) return;
            const free = (x, y, w) => isle.lands.every(t => Math.abs(x - t.x) / (t.w / 2 + w) + Math.abs(y - t.y) / (t.w / 4 + w * 0.5) > 1);
            const east = ring.filter(([x, y]) => y > isle.mid && x < plan.w - 60 && y < plan.h - 50).sort((a, b) => (b[0] * 0.55 + b[1]) - (a[0] * 0.55 + a[1]))[0];
            if (east && isle.lands.length > 2) plan.piers.push({ x: east[0] + 13, y: east[1] + 19, w: 46 });
            const cape = ring.filter(([, y]) => y < isle.mid + 14).sort((a, b) => Math.abs(b[0] - plan.w / 2) - Math.abs(a[0] - plan.w / 2))[0];
            if (cape && isle.lands.length > 3) {
                const x = cape[0] + (cape[0] < plan.w / 2 ? 15 : -15);
                if (free(x, cape[1], 14)) plan.lights.push({ x, y: cape[1] + 6, w: 50, far: Math.abs(x - plan.w / 2) });
            }
        });
        plan.lights = plan.lights.sort((a, b) => b.far - a.far).slice(0, 2);
        plan.isles.forEach(isle => { isle.groves = isle.groves.filter(t => plan.lights.concat(plan.piers).every(o => Math.hypot(o.x - t.x, o.y - t.y) > 34)); });
    }
    // The colours around the painted sea and ground: what lies there until the
    // pictures have come, the shallow water, the side of an island and its beach.
    const MAP_SKIN = {      // sea, shallow water, side of the island, its beach, its ground
        winter: ['#2f80a8', '#a9e6f4', '#4d7489', '#dfeaf2', '#f4f8fc'],
        spring: ['#2592a0', '#9deae6', '#7b6a4c', '#f3e2b4', '#b4cc62'],
        summer: ['#12919b', '#8fecea', '#86693f', '#f6dfa3', '#6f9f3a'],
        autumn: ['#1d6f95', '#92d8de', '#7a5736', '#eccf94', '#cfa648']
    };
    const MAP_ART = '/brand/map/';
    const MAP_CELLS = { boatL: 6, boatR: 7, fisher: 8, buoy: 9, cloudA: 10, cloudB: 11, cloudC: 12, gulls: 13, own1: 14, own2: 15 };     // places on the sheet of a season (trees 0 to 2, rocks 3, lighthouse 4, pier 5)
    const MAP_SHEET = 176;          // a cell of the sheet, four in a row
    const mapArt = new Map();
    // A picture of the map, or null while it is on its way (then the map is painted again).
    function mapPicture(name) {
        if (!mapArt.has(name)) {
            const img = new Image();
            mapArt.set(name, img);
            img.decoding = 'async';
            img.onload = () => { img.isThere = true; requestAnimationFrame(mapPaint); };
            img.src = MAP_ART + name + '.webp';
        }
        const img = mapArt.get(name);
        return img.isThere ? img : null;
    }
    function mapPaint() {
        const map = document.querySelector('#groups-grid-container .cv-map');
        const canvas = map && map.querySelector('canvas');
        if (!canvas || !mapNow || !mapNow.plan || !map.clientWidth) return;
        const { plan, season, things } = mapNow;
        const dark = document.body.classList.contains('dark-theme-body');
        const k = Math.min(2, window.devicePixelRatio || 1) * map.clientWidth / plan.w;
        canvas.width = Math.round(plan.w * k);
        canvas.height = Math.round(plan.h * k);
        const c = canvas.getContext('2d');
        c.scale(k, k);
        const [sea, shallow, side, beach, ground] = MAP_SKIN[season];
        const [seaArt, groundArt, sheet] = ['sea-', 'ground-', 'set-'].map(x => mapPicture(x + season));
        // (a texture lies still on the map, whatever its size on the screen)
        const texture = (img, size) => { const t = c.createPattern(img, 'repeat'); if (t.setTransform) t.setTransform(new DOMMatrix().scale(size / img.width)); return t; };
        c.fillStyle = seaArt ? texture(seaArt, 430) : sea;
        c.fillRect(0, 0, plan.w, plan.h);
        const deep = c.createRadialGradient(plan.w * 0.46, plan.h * 0.42, plan.h * 0.2, plan.w * 0.5, plan.h * 0.5, plan.w * 0.72);
        deep.addColorStop(0, 'rgba(120,230,240,.16)');
        deep.addColorStop(1, 'rgba(4,40,74,.30)');
        c.fillStyle = deep;
        c.fillRect(0, 0, plan.w, plan.h);
        const trace = (rings, dy) => {
            c.beginPath();
            rings.forEach(r => {
                const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + dy];
                const m0 = mid(r[r.length - 1], r[0]);
                c.moveTo(m0[0], m0[1]);
                r.forEach((p, i) => { const m = mid(p, r[(i + 1) % r.length]); c.quadraticCurveTo(p[0], p[1] + dy, m[0], m[1]); });
                c.closePath();
            });
        };
        const lawn = groundArt && texture(groundArt, 250);
        plan.isles.forEach(isle => {
            if (isle.ships) {       // (still water, and a line of floats around it)
                c.beginPath(); c.ellipse(isle.dx, isle.dy + 9, isle.rx, isle.ry, 0, 0, 7);
                c.globalAlpha = 0.2; c.fillStyle = shallow; c.fill();
                c.globalAlpha = 0.9; c.strokeStyle = '#fff'; c.lineWidth = 3; c.lineCap = 'round'; c.setLineDash([0.1, 11]); c.stroke();
                c.setLineDash([]); c.lineCap = 'butt'; c.globalAlpha = 1;
                return;
            }
            const [far, near, coast, inner] = isle.rings;
            c.globalAlpha = 0.26; c.fillStyle = shallow; trace(far, 7); c.fill();
            c.globalAlpha = 0.5; trace(near, 6); c.fill();
            c.globalAlpha = 0.8; c.strokeStyle = '#fff'; c.lineWidth = 1.8; trace(near, 6); c.stroke();
            c.globalAlpha = 0.4; c.lineWidth = 1.2; trace(far, 8); c.stroke();
            c.globalAlpha = 1;
            c.fillStyle = shadeOf(side, -22); trace(coast, 11); c.fill();
            c.fillStyle = side; trace(coast, 8); c.fill();
            c.fillStyle = shadeOf(side, 18); trace(coast, 4); c.fill();
            c.fillStyle = beach; trace(coast, 0); c.fill();
            c.fillStyle = ground; trace(inner, 0); c.fill();
            if (lawn) { c.fillStyle = lawn; c.fill(); }
            c.globalAlpha = 0.16; c.strokeStyle = season === 'winter' ? '#5f86a6' : '#27420f'; c.lineWidth = 3; c.stroke(); c.globalAlpha = 1;
        });
        const draw = (cell, x, y, w) => c.drawImage(sheet, cell % 4 * MAP_SHEET, Math.floor(cell / 4) * MAP_SHEET, MAP_SHEET, MAP_SHEET, x - w / 2, y - w * 0.985, w, w);
        const shade = (x, y, rx, ry, a) => { c.globalAlpha = a; c.fillStyle = '#07283a'; c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, 7); c.fill(); c.globalAlpha = 1; };
        if (sheet) {
            // (what floats leaves a shade on the water, what flies a small one far below it)
            things.forEach(t => { if (t.kind !== 'cloud' && t.kind !== 'gulls') shade(t.x, t.y + t.size * (t.flies ? 0.62 : 0.36), t.size * (t.flies ? 0.2 : 0.36), t.size * (t.flies ? 0.06 : 0.11), t.flies ? 0.2 : 0.24); });
            plan.isles.forEach(i => (i.ships || []).forEach(([x, y]) => shade(i.dx + x, i.dy + y + 17, 18, 5.5, 0.26)));
            plan.isles.flatMap(i => i.groves.map(t => ({ ...t, cell: t.kind }))).concat(plan.piers.map(t => ({ ...t, cell: 5, pier: true })), plan.lights.map(t => ({ ...t, cell: 4 }))).sort((a, b) => a.y - b.y).forEach(t => {
                if (!t.pier) shade(t.x + t.w * 0.08, t.y - 1, t.w * 0.4, t.w * 0.12, 0.17);
                draw(t.cell, t.x, t.y, t.w);
            });
            things.filter(t => t.still).forEach(t => draw(t.cell, t.x, t.y + t.size / 2, t.size));
        }
        if (dark) {
            // The night: one blue veil over everything that is painted, then the moon on the water and the lamps.
            // (moonlight: everything keeps its shape and turns blue)
            c.globalCompositeOperation = 'multiply';
            c.fillStyle = '#4f78bb';
            c.fillRect(0, 0, plan.w, plan.h);
            c.globalCompositeOperation = 'source-over';
            c.fillStyle = 'rgba(6,18,50,.26)';
            c.fillRect(0, 0, plan.w, plan.h);
            const glow = (x, y, r, color, a) => { const g = c.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, color + a + ')'); g.addColorStop(1, color + '0)'); c.fillStyle = g; c.fillRect(x - r, y - r, 2 * r, 2 * r); };
            glow(plan.w * 0.8, 0, plan.w * 0.42, 'rgba(180,214,255,', 0.26);
            plan.isles.filter(isle => !isle.ships).forEach(isle => { c.globalAlpha = 0.5; c.strokeStyle = '#9fd4f2'; c.lineWidth = 1.4; trace(isle.rings[1], 6); c.stroke(); c.globalAlpha = 0.1; c.fillStyle = '#cfe6ff'; trace(isle.rings[3], 0); c.fill(); c.globalAlpha = 1; });
            if (sheet) {
                plan.lights.forEach(t => {
                    const y = t.y - t.w * 0.8;
                    const to = t.x < plan.w / 2 ? -1 : 1;
                    const beam = c.createLinearGradient(t.x, y, t.x + to * 230, y + 26);
                    beam.addColorStop(0, 'rgba(255,226,150,.5)');
                    beam.addColorStop(1, 'rgba(255,226,150,0)');
                    c.fillStyle = beam;
                    c.beginPath(); c.moveTo(t.x, y - 2); c.lineTo(t.x + to * 230, y - 16); c.lineTo(t.x + to * 230, y + 62); c.lineTo(t.x, y + 2); c.closePath(); c.fill();
                    glow(t.x, y, 40, 'rgba(255,214,120,', 0.85);
                });
                things.filter(t => t.kind === 'buoy').forEach(t => glow(t.x, t.y - t.size * 0.34, 22, 'rgba(255,214,120,', 0.8));
            }
        }
    }
    const shadeOf = (hex, by) => '#' + [1, 3, 5].map(i => Math.max(0, Math.min(255, parseInt(hex.slice(i, i + 2), 16) + by)).toString(16).padStart(2, '0')).join('');
    // ---------- what floats and flies (v3.30.0) ----------
    // Boats, floes and clouds are for the eye. The rest can be tapped: each one
    // tells a true thing about the stake of the epoch on the page. Which of them
    // are there, and where, changes with every epoch.
    const MAP_LIFE = {      // of the season: [cell of the sheet, size, how many, lies still in the picture]
        winter: [['own1', 62, 2, true], ['own2', 58, 3, true]],
        spring: [['own1', 44, 4, true], ['own2', 50, 1, false]],
        summer: [['own1', 52, 2, false], ['own2', 42, 3, true]],
        autumn: [['own1', 44, 4, true], ['own2', 50, 1, false]]
    };
    const MAP_EGGS = ['ufo', 'whale', 'treasure', 'sea-monster', 'tentacles', 'pirate-ship', 'submarine', 'bottle', 'duck', 'balloon'];
    const MAP_EGG_OF = { winter: 'snowman-floe', spring: 'paper-boat', summer: 'flamingo', autumn: 'ghost-ship' };
    const EGG_FLIES = ['ufo', 'balloon'];
    // The easter eggs of an epoch: seven of them, and the one of the season.
    function mapEggs(epoch, season) {
        const r = landRandom('eggs' + epoch);
        const left = MAP_EGGS.slice();
        const out = [];
        while (out.length < 7) out.push(left.splice(Math.floor(r() * left.length), 1)[0]);
        out.splice(3, 0, MAP_EGG_OF[season]);
        return out;
    }
    // Everything on the water with its place, the largest free room first. one: the category of the only island on the map.
    function mapThings(plan, epoch, season, one) {
        const { nx, d } = plan.water;
        const { tall } = plan;
        const k = one ? plan.w / 520 : (tall ? plan.w / tall * Math.max(0.66, Math.min(0.96, tall / 850)) : 1);           // (on a phone the things keep their size for the eye)
        const r = landRandom('water' + epoch + (one || '') + (tall ? 'tall' : ''));
        const put = [];
        const place = (size, about) => {
            let best = null;
            for (let n = 0; n < (tall ? 320 : 90); n++) {
                const x = size * 0.6 + r() * (plan.w - size * 1.2), y = size * 0.6 + r() * (plan.h - size * 1.2);
                if (d[Math.floor(y / MAP_CELL) * nx + Math.floor(x / MAP_CELL)] * MAP_CELL < size * (one ? 0.3 : (tall ? 0.4 : (about.kind === 'cloud' || about.kind === 'gulls' ? 0.64 : 0.46)))) continue;     // (what drifts needs more room)
                // (a sign is wider than its island where the map is small)
                if (!one && plan.isles.some(i => Math.abs(x - i.sign[0]) < (tall ? mapSignHalf(i, plan.w, tall) : (i.cat === 'OTHER' ? 186 : (i.ships ? 172 : 148))) + size * 0.4 && y > i.sign[1] - (tall ? mapSignHigh(plan.w, tall) : 42) - size * 0.4 && y < i.sign[1] + size * 0.4)) continue;
                const room = Math.min(300, ...put.map(o => Math.hypot(x - o.x, (y - o.y) * 1.25) - (o.size + size) / 2));
                if (room > 12 && (!best || room > best.room)) best = { x, y, room };
            }
            if (best) put.push({ x: best.x, y: best.y, size, t: r(), ...about });
            return !!best;
        };
        const eggs = mapEggs(epoch, season);
        const mine = one ? eggs.filter((_, i) => i % 4 === one.length % 4) : eggs;
        mine.forEach(id => place((id === 'balloon' || id === 'ufo' ? 66 : 62) * k, { kind: 'egg', id, flies: EGG_FLIES.indexOf(id) >= 0 }));
        if (!one) {
            place(58 * k, { kind: 'boat', cell: MAP_CELLS.boatL });
            place(56 * k, { kind: 'boat', cell: MAP_CELLS.fisher });
            place(84 * k, { kind: 'cloud', cell: MAP_CELLS.cloudA, flies: true });
        }
        if (!one && !tall) {
            place(50, { kind: 'boat', cell: MAP_CELLS.boatR });
            place(96, { kind: 'cloud', cell: MAP_CELLS.cloudC, flies: true });
        }
        MAP_LIFE[season].forEach(([cell, size, n, still]) => { for (let i = 0; i < (one || tall ? 1 : n); i++) place(size * k * (0.86 + r() * 0.3), { kind: still ? 'own' : 'boat', cell: MAP_CELLS[cell], still }); });
        if (!one) place(34 * k, { kind: 'buoy', cell: MAP_CELLS.buoy, still: true });
        if (!one && !tall) {
            place(32, { kind: 'buoy', cell: MAP_CELLS.buoy, still: true });
            place(46, { kind: 'gulls', cell: MAP_CELLS.gulls, flies: true });
            place(40, { kind: 'gulls', cell: MAP_CELLS.gulls, flies: true });
        }
        return put;
    }
    const mapArtUrl = (id, dark) => 'url(' + MAP_ART + 'eggs/' + id + '-' + (dark ? 'night' : 'day') + '.webp)';
    const mapEggHtml = (id, place, t) => '<button type="button" class="cv-map-egg' + (EGG_FLIES.indexOf(id) >= 0 ? ' flies' : '') + '" data-egg="' + id + '" aria-label="' + EGG_NAMES[id] + '" style="' + place + ';--t:' + (-6 * t).toFixed(2) + 's;--day:' + mapArtUrl(id) + ';--night:' + mapArtUrl(id, true) + '"></button>';
    function mapLifeHtml() {
        const { plan, things } = mapNow;
        const at = t => 'left:' + (t.x / plan.w * 100).toFixed(3) + '%;top:' + (t.y / plan.h * 100).toFixed(3) + '%;--w:' + (t.size / plan.w * 100).toFixed(3) + 'cqw';
        return things.filter(t => !t.still).map(t => (t.kind === 'egg' ? mapEggHtml(t.id, at(t), t.t)
            : '<i class="cv-map-thing is-' + t.kind + '" style="' + at(t) + ';--x:' + (t.cell % 4) + ';--y:' + Math.floor(t.cell / 4) + ';--t:' + (-9 * t.t).toFixed(2) + 's"></i>')).join('');
    }
    // What an easter egg says. Every number is of the epoch on the page.
    const EGG_NAMES = { ufo: 'Somebody unknown', whale: 'The whale', anchor: 'At anchor', treasure: 'A chest with a date', 'sea-monster': 'Many heads, one body', tentacles: 'Many arms', 'pirate-ship': 'Keeps all of it',
        submarine: 'Under water', bottle: 'A letter', duck: 'Just a duck', balloon: 'From up here', 'snowman-floe': 'A winter guest', 'paper-boat': 'A spring guest', flamingo: 'A summer guest', 'ghost-ship': 'A ghost ship' };
    function eggWords(id) {
        const { p } = mapNow;
        const S = lamports => '<strong>' + cardSol(lamportsToSol(lamports)).text + ' SOL</strong>';
        const all = p.list.reduce((a, g) => a + g.total_active_lamports, 0);
        const share = x => { const v = x / all * 100; return formatNumber(v, v < 10 ? 1 : 0) + '%'; };
        const N = (n, one, many) => formatNumber(n, 0) + ' ' + (n === 1 ? one : many);
        const named = p.list.filter(g => g.name !== 'OTHER');
        const page = (name, words) => '<a class="cv-tip-go" data-cv-nav href="' + escapeHtml(poolHref(name, p.epoch)) + '">' + words + CV_GO_SVG + '</a>';
        const way = (href, words) => '<a class="cv-tip-go" href="' + href + '">' + words + CV_GO_SVG + '</a>';
        const rows = validatorsData.filter(v => v.totals && v.totals.total_active_lamports > 0);
        const stake = v => v.totals.total_active_lamports;
        const sum = list => list.reduce((a, v) => a + stake(v), 0);
        switch (id) {
            case 'ufo': { const o = p.list.find(g => g.name === 'OTHER'); return o ? [S(o.total_active_lamports) + ' lies on this map without a name, ' + share(o.total_active_lamports) + ' of all stake. Nobody has said yet whose it is.', page('OTHER', 'Look at it')] : ['All stake on this map has a name.', '']; }
            case 'whale': { const g = named.slice().sort((a, b) => b.total_active_lamports - a.total_active_lamports)[0]; return ['The largest staker with a name is ' + escapeHtml(poolTitle(g)) + ': ' + S(g.total_active_lamports) + ', ' + share(g.total_active_lamports) + ' of all stake.', page(g.name, 'Look at it')]; }
            case 'anchor': { const x = mapNow.idle; return [S(x.lamports) + ' lies in ' + N(x.accounts, 'stake account', 'stake accounts') + ' without a validator. It earns nothing and votes for nobody.' + (x.never ? ' ' + S(x.never.lamports) + ' of it has never been given to a validator.' : ''), way('/wallet/', 'Is some of it yours?')]; }
            case 'treasure': return ['Locked stake opens on a day that is written on the chain.', way('/unlocks/', 'The calendar')];
            case 'sea-monster': { const list = rows.slice().sort((a, b) => stake(b) - stake(a)), n = landHolders(list, stake, sum(list), 0.4); return ['The ' + N(n, 'largest validator holds', 'largest validators hold') + ' 40% of all stake. Together they could stop the network.', way('/?tab=validators', 'See who they are')]; }
            case 'tentacles': { const list = named.filter(g => g.category === 'CEX_POOL'); const x = list.reduce((a, g) => a + g.total_active_lamports, 0); return [N(list.length, 'exchange holds ', 'exchanges hold ') + S(x) + ', ' + share(x) + ' of all stake.', '<button type="button" class="cv-tip-go" data-map-cat="CEX_POOL">All of them' + CV_GO_SVG + '</button>']; }
            case 'pirate-ship': { const list = rows.filter(v => v.meta && metaCommissionBps(v.meta) === 10000); return [list.length ? N(list.length, 'validator keeps', 'validators keep') + ' the whole inflation reward, their commission is 100%. ' + S(sum(list)) + ' is staked with ' + (list.length === 1 ? 'it' : 'them') + '.' : 'No validator keeps the whole inflation reward in this epoch.', way('/?tab=validators', 'All validators')]; }
            case 'submarine': { const list = rows.filter(v => v.meta && v.meta.delinquent === true); return [list.length ? N(list.length, 'validator with ', 'validators with ') + S(sum(list)) + (list.length === 1 ? ' is' : ' are') + ' under water: ' + (list.length === 1 ? 'it does' : 'they do') + ' not vote.' : 'All validators with stake are voting. Nobody is under water.', way('/?tab=validators&search=delinquent', 'Look for them')]; }
            case 'bottle': return ['Somebody is missing on this map? The list of names is open, anybody can add one.', '<a class="cv-tip-go" href="https://github.com/stakemap-sol/Solana-Stake-Pools-Research" target="_blank" rel="noopener">The list' + CV_GO_SVG + '</a>'];
            case 'balloon': return ['From up here you see all of it: ' + S(all) + ' with ' + N(rows.length, 'validator', 'validators') + ' in epoch ' + p.epoch + '.', ''];
            case 'ghost-ship': return [N(p.empty.length, 'pool of our list holds', 'pools of our list hold') + ' no stake in this epoch.', ''];
            case 'snowman-floe': return ['It came with the first snow and melts on 1 March.', ''];
            case 'paper-boat': return ['Folded in March. It floats until the first of June.', ''];
            case 'flamingo': return ['It is summer on this map until the first of September.', ''];
            default: return ['It has no stake, no commission and no opinion.', ''];
        }
    }
    // Which of them this visitor has found in this epoch: a small count, kept in the browser only.
    function eggFound(id) {
        const all = mapEggs(mapNow.p.epoch, mapNow.season);
        let kept = {};
        try { kept = JSON.parse(safeStorage.getItem('mapEggs') || '{}') || {}; } catch (_) { kept = {}; }
        if (kept.epoch !== mapNow.p.epoch || !Array.isArray(kept.ids)) kept = { epoch: mapNow.p.epoch, ids: [] };
        const fresh = kept.ids.indexOf(id) < 0;
        if (fresh) kept.ids.push(id);
        safeStorage.setItem('mapEggs', JSON.stringify(kept));
        const n = all.filter(x => kept.ids.indexOf(x) >= 0).length;
        return { fresh, n, of: all.length };
    }
    function showEggTip(el) {
        const id = el.getAttribute('data-egg');
        const [text, go] = eggWords(id);
        const found = id === 'anchor' ? null : eggFound(id);
        const done = found && found.n >= found.of;
        const foot = !found ? '<small>Every ship stands for ' + formatNumber(FLEET_SOL / 1e6, 0) + 'M SOL</small>'
            : '<small><i class="dots" aria-hidden="true">' + Array.from({ length: found.of }, (_, i) => '<i' + (i < found.n ? ' class="on"' : '') + '></i>').join('') + '</i>' +
                (done ? 'All ' + found.of + ' found. Others come with the next epoch.' : 'Found ' + found.n + ' of ' + found.of + ' in this epoch') + '</small>' +
                (done ? '<a class="cv-egg-share" target="_blank" rel="noopener" href="https://x.com/intent/post?' + escapeHtml(new URLSearchParams({ text: 'I found all ' + found.of + ' things hidden on the map of Solana stake. They move with every epoch.\n', url: 'https://stakemap.info/?view=map' }).toString()) + '">Share it on X</a>' : '');
        const pic = id === 'anchor' ? 'cargo-ship' : id;
        cvShowTipHtml(el, '<div class="cv-egg-tip"><span class="pic" aria-hidden="true" style="--day:' + mapArtUrl(pic) + ';--night:' + mapArtUrl(pic, true) + '"></span><b>' + EGG_NAMES[id] + '</b><p>' + text + '</p>' + go + foot + '</div>');
        if (found && found.fresh) mapBurst(el, done);
        // (the day of the next large lock is in a file of its own)
        if (id === 'treasure' && cvProgramsUrl) cvFetchJsonState(cvProgramsUrl.replace(/programs\/$/, '') + 'unlocks.json').then(r => {
            const day = ((r.state === 'ok' && r.data && r.data.days) || []).find(x => x.lamports >= 1e14);
            const box = cvPinnedTip && cvPinnedTip.__card === el && cvPinnedTip.querySelector('.cv-egg-tip p');
            if (day && box) { box.innerHTML = 'The next large lock opens on ' + new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(day.date + 'T00:00:00Z')) + ': <strong>' + cardSol(lamportsToSol(day.lamports)).text + ' SOL</strong> in ' + formatNumber(day.accounts, 0) + (day.accounts === 1 ? ' account.' : ' accounts.'); positionTip(el, cvPinnedTip); }
        }).catch(() => {});
    }
    // Something is found: snow, petals, sparks or leaves fly off it, as the season
    // has them. The last one of an epoch lets them fall over the whole map.
    function mapBurst(el, all) {
        const map = el.closest('.cv-map');
        if (!map || calmMotion()) return;
        const box = document.createElement('span');
        box.className = 'cv-burst' + (all ? ' is-all' : '');
        box.setAttribute('aria-hidden', 'true');
        const r = Math.random, put = (n, css) => Array.from({ length: n }, (_, i) => '<i style="' + css(i) + '"></i>').join('');
        const at = el.getBoundingClientRect(), of = map.getBoundingClientRect();
        box.style.left = (at.left + at.width / 2 - of.left) + 'px';
        box.style.top = (at.top + at.height / 2 - of.top) + 'px';
        box.innerHTML = put(18, i => { const a = (i + r() * 0.7) / 18 * 2 * Math.PI, d = 46 + r() * 62; return '--x:' + Math.round(Math.cos(a) * d) + 'px;--y:' + Math.round(Math.sin(a) * d * 0.8 + 22) + 'px;--r:' + Math.round(r() * 420 - 210) + 'deg;--s:' + Math.round(11 + r() * 11) + 'px;--d:' + (r() * 0.16).toFixed(2) + 's'; });
        map.appendChild(box);
        setTimeout(() => box.remove(), 2100);
        if (!all) return;
        // (only where the visitor looks: a map on a phone is taller than the screen)
        const top = Math.max(0, -of.top), low = Math.min(of.height, window.innerHeight - of.top);
        const rain = box.cloneNode(false);
        rain.style.left = '0px';
        rain.style.top = top + 'px';
        rain.className = 'cv-burst is-rain';
        rain.innerHTML = put(Math.round(Math.min(90, of.width / 11)), () => '--l:' + (r() * 100).toFixed(1) + '%;--x:' + Math.round(r() * 90 - 45) + 'px;--y:' + Math.round(low - top + 30) + 'px;--r:' + Math.round(r() * 720 - 360) + 'deg;--s:' + Math.round(10 + r() * 14) + 'px;--d:' + (r() * 1.5).toFixed(2) + 's');
        map.appendChild(rain);
        setTimeout(() => rain.remove(), 5400);
    }
    // ---------- the map in the page ----------
    const mapCatName = cat => (cat === 'OTHER' ? 'Without a known owner' : categoryName(cat));
    // The ships as one button: width and height of the roadstead in units of the map, w = its width on the page.
    const mapShipsHtml = (ships, rx, ry) => ships.map(([x, y], i) => '<i style="left:' + ((x + rx) / (2 * rx) * 100).toFixed(2) + '%;top:' + ((y + ry) / (2 * ry) * 100).toFixed(2) + '%;--t:' + (-1.7 * ((i * 5) % 7)).toFixed(1) + 's"></i>').join('');
    function poolsMapHtml(p, width) {
        const dark = document.body.classList.contains('dark-theme-body');
        const season = seasonOf(p.epoch);
        const groups = p.categories.concat(p.categories.indexOf('OTHER') < 0 ? ['OTHER'] : []).map(cat => ({ cat, list: p.list.filter(g => (g.category || 'OTHER') === cat).sort((a, b) => b.total_active_lamports - a.total_active_lamports) })).filter(G => G.list.length)
            .map(G => ({ ...G, sum: G.list.reduce((a, g) => a + g.total_active_lamports, 0) }));
        const narrow = width < MAP_NARROW;
        const only = narrow && mapIsle ? groups.find(G => G.cat === mapIsle) : null;
        const idle = cvIdleOf(p.epoch);
        const tall = narrow && !only ? Math.round(width) : 0;
        const plan = mapPlan(only ? [only] : groups, only ? width : 0, only ? 0 : mapShips(idle), tall);
        mapNow = { plan, season, narrow, p, width, idle, one: only ? only.cat : '', things: mapThings(plan, p.epoch, season, only ? only.cat : '') };
        const by = new Map(p.list.map(g => [g.name, g]));
        const x = v => (v / plan.w * 100).toFixed(3) + '%';
        const y = v => (v / plan.h * 100).toFixed(3) + '%';
        const land = (t) => {
            const g = by.get(t.name);
            const sum = cardSol(lamportsToSol(g.total_active_lamports)).text;
            const n = g.active_validator_count;
            const small = tall && t.w * tall / plan.w < 72;       // (px of a land on a phone)
            const px = small && !/^(JUPITER|BYBIT)_POOL$/.test(g.name) ? 96 : 256;      // (these two have a better form in the large size)
            const img = g.name === 'OTHER' ? otherIsoImg(px)
                : '<img src="' + escapeHtml(resolveLogoUrlSync((g.definition || {}).image || '', dark, px)) + '" data-logo-default="' + escapeHtml((g.definition || {}).image || '') + '" data-logo-iso="' + px + '" alt="" loading="lazy" decoding="async">';
            const box = 'data-at="' + [t.x, t.y, t.w].join(' ') + '" style="left:' + x(t.x - t.w / 2) + ';top:' + y(t.y - 0.5325 * t.w) + ';z-index:' + Math.round(t.y + 1) + ';--w:' + (t.w / plan.w * 100).toFixed(3) + 'cqw"';
            if (tall) return '<span class="cv-map-plot cv-plot' + (t.w < 66 ? ' is-small' : '') + '" ' + box + '>' + plotTileHtml(g.name, p.epoch, small ? 128 : 256, lamportsToSol(g.total_active_lamports), season) + img + '</span>';
            // (the middle of the top face stands at 0.5325 of the width of a land below its top)
            return '<a class="cv-map-plot cv-plot' + (t.w < 66 ? ' is-small' : '') + '" data-cv-nav href="' + escapeHtml(poolHref(g.name, p.epoch)) + '" ' + box +
                ' data-cv-tip="' + escapeHtml(poolTitle(g) + '\n' + sum + ' SOL, ' + formatNumber(n) + (n === 1 ? ' validator' : ' validators')) + '" aria-label="' + escapeHtml(poolTitle(g) + ', ' + sum + ' SOL') + '">' + plotTileHtml(g.name, p.epoch, t.w > 160 ? 480 : 256, lamportsToSol(g.total_active_lamports), season) + img +
                '</a>';
        };
        // (the names lie over all lands; the sign of the island says it for the stake without a known owner)
        const label = t => (tall || (!only && t.w < 58) || t.name === 'OTHER' ? '' : '<span class="cv-map-name" data-at="' + [t.x, t.y, t.w].join(' ') + '" style="left:' + x(t.x) + ';top:' + y(t.y + 0.2595 * t.w) + '"><b>' + escapeHtml(mapName(by.get(t.name))) + '</b><small>' + cardSol(lamportsToSol(by.get(t.name).total_active_lamports)).text + '</small></span>');
        // (a narrow screen: the coast of an island is the edge of a button, and its sign is one too)
        const near = isle => {
            const ring = isle.rings[0].slice().sort((a, b) => b.length - a.length)[0], xs = ring.map(q => q[0]), ys = ring.map(q => q[1]);
            const [l, t, r, b] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
            const every = Math.max(1, Math.floor(ring.length / 36));
            return '<button type="button" class="cv-map-near" tabindex="-1" aria-hidden="true" data-map-isle="' + escapeHtml(isle.cat) + '" style="left:' + x(l) + ';top:' + y(t) + ';width:' + x(r - l) + ';height:' + y(b - t) + ';clip-path:polygon(' +
                ring.filter((_, i) => i % every === 0).map(q => ((q[0] - l) / (r - l) * 100).toFixed(1) + '% ' + ((q[1] - t) / (b - t) * 100).toFixed(1) + '%').join(',') + ')"></button>';
        };
        const sign = isle => (tall ? near(isle) : '') + '<button type="button" class="cv-map-sign' + (isle.cat === 'OTHER' ? ' is-other' : '') + '" data-map-' + (tall ? 'isle' : 'cat') + '="' + escapeHtml(isle.cat) + '" data-at="' + isle.sign.join(' ') + '" style="left:' + x(isle.sign[0]) + ';top:' + y(isle.sign[1]) + '">' +
            escapeHtml(mapSignWords(isle.cat, tall)) + ' <b>' + cardSol(lamportsToSol(isle.sum)).text + '</b></button>';
        const fleet = isle => '<button type="button" class="cv-map-fleet" data-egg="anchor" aria-label="' + mapSignWords('IDLE') + ', ' + cardSol(lamportsToSol(idle.lamports)).text + ' SOL" style="left:' + x(isle.dx) + ';top:' + y(isle.dy) + ';--w:' + (2 * isle.rx / plan.w * 100).toFixed(3) + 'cqw;aspect-ratio:' + isle.rx + ' / ' + isle.ry + '"><span class="cv-ships" style="--s:' + (46 / isle.rx / 2 * 100).toFixed(2) + '%">' + mapShipsHtml(isle.ships, isle.rx, isle.ry) + '</span></button>' +
            '<button type="button" class="cv-map-sign is-idle" data-egg="anchor" tabindex="-1" data-at="' + isle.sign.join(' ') + '" style="left:' + x(isle.sign[0]) + ';top:' + y(isle.sign[1]) + '"><i class="fas fa-anchor" aria-hidden="true"></i>' + mapSignWords('IDLE', tall) + ' <b>' + cardSol(lamportsToSol(idle.lamports)).text + '</b></button>';
        const html = plan.isles.map(isle => isle.ships ? fleet(isle) : isle.lands.slice().sort((a, b) => a.y - b.y).map(land).join('') + isle.lands.map(label).join('') + (only ? '' : sign(isle))).join('');
        const n = only ? only.list.length : 0;
        return '<div class="cv-map-box' + (only ? ' is-one' : '') + '">' + (only ? '<div class="cv-isle-head"><button type="button" class="back" data-map-isle="" aria-label="Back to all islands"><i class="fas fa-arrow-left" aria-hidden="true"></i></button><span><b>' + escapeHtml(mapCatName(only.cat)) + '</b><small>' + cardSol(lamportsToSol(only.sum)).text + ' SOL' + (n > 1 ? ', ' + n + ' lands' : '') + '</small></span></div>' : '') +
            '<div class="cv-map-scroll" data-cv-scroll="x"><div class="cv-map' + (tall ? ' is-tall' : '') + '" data-season="' + season + '" style="aspect-ratio:' + plan.w + ' / ' + plan.h + ';--sheet:url(' + MAP_ART + 'set-' + season + '.webp)"><canvas aria-hidden="true"></canvas><div class="cv-map-life">' + mapLifeHtml() + '</div>' + html + '</div></div></div>' +
            '<p class="cv-map-note">' + (only ? 'The more stake, the larger the land. A tap opens its page. <button type="button" class="cv-map-link" data-map-cat="' + escapeHtml(only.cat) + '">The same as cards</button>' : (tall ? 'Islands are categories, lands are pools: the more stake, the larger the land. Tap an island to come near. ' : 'Islands are categories, lands are pools: the more stake, the larger the land. A sign opens the whole category. ') + (idle ? 'The ships at anchor are SOL that no validator has. ' : '') + 'What swims and flies between them can be tapped as well, and is somewhere else in the next epoch.') + '</p>';
    }
    // A narrow screen: one island opens over all of them, with an address of its own, so the way back of the browser works.
    let mapIslesTop = null;         // where the visitor stood among the islands
    function mapIsleOpen(cat) {
        const url = new URL(window.location);
        if (cat) { mapIslesTop = window.scrollY; url.searchParams.set('isle', cat); window.history.pushState({ isle: true }, '', url); }
        else if (window.history.state && window.history.state.isle) { window.history.back(); return; }
        else { url.searchParams.delete('isle'); window.history.replaceState(window.history.state, '', url); }
        mapIsleShow(cat);
    }
    function mapIsleShow(cat) {
        mapIsle = cat || null;
        rerenderPools();
        const box = document.querySelector('#groups-grid-container .cv-map-box');
        if (!box) return;
        if (!cat && mapIslesTop !== null) window.scrollTo({ top: mapIslesTop, behavior: 'instant' });
        else { const top = box.getBoundingClientRect().top; if (top < 104 || top > 200) window.scrollBy({ top: top - 112, left: 0, behavior: 'instant' }); }
        const focus = cat ? box.querySelector('.cv-isle-head .back') : null;
        if (focus) focus.focus({ preventScroll: true });
    }

    // The names stand under their lands where there is room. A name moves
    // around its land before it touches a sign, a name or the land of somebody
    // else, then it gives up its amount, then it stays away (the tooltip has
    // it). Counted in the units of the map, the largest lands first.
    const mapInk = new Map();       // picture -> the part of it that is not empty, 0 to 1
    function mapInkOf(img) {
        const src = img.currentSrc || img.src;
        if (!mapInk.has(src) && img.complete && img.naturalWidth) {
            const n = 32;
            let box = [n, n, 0, 0];
            try {
                const c = Object.assign(document.createElement('canvas'), { width: n, height: n }).getContext('2d', { willReadFrequently: true });
                c.drawImage(img, 0, 0, n, n);
                const a = c.getImageData(0, 0, n, n).data;
                for (let i = 0; i < n * n; i++) if (a[i * 4 + 3] > 60) box = [Math.min(box[0], i % n), Math.min(box[1], Math.floor(i / n)), Math.max(box[2], i % n + 1), Math.max(box[3], Math.floor(i / n) + 1)];
            } catch (_) { box = [n, n, 0, 0]; }     // (a picture of another address cannot be read: all of it counts)
            mapInk.set(src, box[2] ? box.map(v => v / n) : [0, 0, 1, 1]);
        }
        return mapInk.get(src) || [0.04, 0.04, 0.96, 0.96];
    }
    function mapNamesPlace() {
        const map = document.querySelector('#groups-grid-container .cv-map');
        if (!map || !map.clientWidth || !mapNow || !mapNow.plan) return;
        const W = mapNow.plan.w, H = mapNow.plan.h;
        const unit = W / map.clientWidth;
        const corner = map.getBoundingClientRect();
        const names = new Map(Array.from(map.querySelectorAll('.cv-map-name')).map(el => [el.getAttribute('data-at'), el]));
        const waiting = [];
        const lands = Array.from(map.querySelectorAll('.cv-map-plot')).map(el => {
            const at = el.getAttribute('data-at');
            const [cx, cy, w] = at.split(' ').map(Number);
            const img = el.querySelector(':scope > img:not(.cv-plot-tile)');
            let logo = [cx - w * 0.3, cy - w * 0.36, cx + w * 0.3, cy + w * 0.12];
            if (img) {
                if (!img.complete) waiting.push(img);
                const r = img.getBoundingClientRect(), ink = mapInkOf(img);
                logo = [r.left - corner.left + r.width * ink[0], r.top - corner.top + r.height * ink[1], r.left - corner.left + r.width * ink[2], r.top - corner.top + r.height * ink[3]].map(v => v * unit);
            }
            return { cx, cy, w, name: names.get(at), logo };
        }).sort((a, b) => b.w - a.w);
        const signs = Array.from(map.querySelectorAll('.cv-map-sign')).map(el => {
            const [cx, bottom] = el.getAttribute('data-at').split(' ').map(Number);
            const half = el.offsetWidth * unit / 2;
            return [cx - half, bottom - el.offsetHeight * unit, cx + half, bottom];
        }).concat((mapNow.things || []).filter(t => t.kind === 'egg' || t.kind === 'boat').map(t => [t.x - t.size * 0.42, t.y - t.size * 0.42, t.x + t.size * 0.42, t.y + t.size * 0.42]));
        const put = [];
        lands.forEach(p => {
            if (!p.name) return;
            p.name.classList.remove('is-short', 'is-away');
            const top = p.cy + 0.2595 * p.w;
            for (const short of [false, true]) {
                p.name.classList.toggle('is-short', short);
                const half = p.name.offsetWidth * unit / 2;
                const tall = p.name.offsetHeight * unit;
                const reach = p.w / 2 + half;
                const near = lands.filter(o => Math.abs(o.cx - p.cx) < reach + half + o.w && Math.abs(o.cy - p.cy) < p.w + o.w);
                const solid = near.map(o => o.logo).concat(signs, put);
                let best = null;
                for (let dy = -0.35 * p.w; dy <= 0.13 * p.w; dy += 0.04 * p.w) for (let dx = -reach; dx <= reach; dx += 5) {
                    const far = Math.hypot(dx, 2 * dy) / p.w * 0.12;
                    if (best && far >= best.rank) continue;
                    const box = [p.cx + dx - half, top + dy, p.cx + dx + half, top + dy + tall];
                    if (box[0] < 4 || box[2] > W - 4 || box[3] > H - 4) continue;
                    // The part of the name that lies on a sign or on another name, and how much of it stands on the land of somebody else.
                    const on = solid.reduce((a, o) => a + Math.max(0, Math.min(box[2], o[2]) - Math.max(box[0], o[0])) * Math.max(0, Math.min(box[3], o[3]) - Math.max(box[1], o[1])), 0) / (2 * half * tall);
                    if (on > 0.05 || put.some(o => Math.min(box[2], o[2]) - Math.max(box[0], o[0]) > 1 && Math.min(box[3], o[3]) - Math.max(box[1], o[1]) > 1)) continue;
                    let away = 0;
                    for (const fx of [0.06, 0.28, 0.5, 0.72, 0.94]) for (const fy of [0.2, 0.8]) {
                        const x = box[0] + 2 * half * fx, y = box[1] + tall * fy;
                        if (near.some(o => o !== p && Math.abs(x - o.cx) / (o.w / 2) + Math.abs(y - o.cy) / (o.w / 4) < 0.94)) away += 0.1;
                    }
                    const rank = far + on + away * 0.7;
                    if (away <= 0.4 && (!best || rank < best.rank)) best = { dx, dy, rank, box };
                }
                if (!best) continue;
                p.name.style.marginLeft = (best.dx / W * 100).toFixed(3) + 'cqw';
                p.name.style.marginTop = (best.dy / W * 100).toFixed(3) + 'cqw';
                put.push(best.box);
                return;
            }
            p.name.classList.add('is-away');
        });
        // (signs that are still on their way: once more when they are there)
        if (waiting.length) Promise.all(waiting.map(img => new Promise(done => ['load', 'error'].forEach(e => img.addEventListener(e, done, { once: true }))))).then(() => { if (map.isConnected) mapNamesPlace(); });
    }

    function poolsEmptyHtml(p) {
        if (!p.empty.length) return '';
        const n = p.empty.length;
        return '<div class="cv-empty-pools"><button type="button" class="cv-more-line" data-empty-toggle="1" aria-expanded="' + (poolsEmptyOpen ? 'true' : 'false') + '">' +
            n + (n === 1 ? ' pool' : ' pools') + (p.isStale ? ' without stake in epoch ' + p.epoch : ' without stake now') +
            '<i class="fas fa-chevron-' + (poolsEmptyOpen ? 'up' : 'down') + '" aria-hidden="true"></i></button>' +
            (poolsEmptyOpen ? '<div class="cv-tiles">' + p.empty.map(g => poolEmptyTileHtml(g, p.series(g.name), p.epoch)).join('') + '</div>' : '') + '</div>';
    }

    function populateGroupsBlock(
        aggregatedData,
        historicDataByPool,
        sortMode = 'stake',
        categoryOrderInput = [],
        highlightEpoch = null,
        isStale = false,
        selEpoch = null
    ) {
        const container = document.getElementById('groups-grid-container');
        if (!container) return;
        poolsLast = { aggregatedData, historicDataByPool, categoryOrderInput, highlightEpoch, isStale, selEpoch };
        chartsToRedraw = [];
        poolsViewSync();

        // (a pool with less than 0.1 SOL on every validator holds nothing: the
        // rule of every count of the site)
        const list = foldOwners(Object.values(aggregatedData || {}).filter(g => g.active_validator_count > 0 || (g.total_deactivating_lamports || 0) >= MIN_ACTIVE_STAKE));
        if (!list.length) {
            container.innerHTML = '<p style="text-align: center;">No pool data available to display.</p>';
            return;
        }
        const epoch = Number(isStale ? selEpoch : latestEpochNumber);
        const series = ownerSeries(name => (historicDataByPool ? historicDataByPool[name] : null) || null);
        list.forEach(g => { g.delta = poolDelta(g, series(g.name), epoch); (g.parts || []).forEach(x => { x.delta = poolDelta(x, series(x.name), epoch); }); });
        const mode = (sortMode === 'name' || POOL_MEASURES[sortMode]) ? sortMode : 'category';
        sortPools(list, mode === 'category' ? 'stake' : mode, mode === 'category' ? false : currentSortAsc);
        // Pools the registry knows that hold nothing in this epoch.
        const held = new Set([].concat(...list.map(g => [g.name].concat((g.parts || []).map(x => x.name)))));
        const empty = [];
        latestPoolDefinitions.forEach(def => {
            if (!def.group || def.group === 'OTHER' || held.has(def.group)) return;
            held.add(def.group);
            empty.push({ name: def.group, definition: def, category: kindOf(def) });
        });
        const p = { list, empty, series, epoch, mode, isStale, selEpoch, highlightEpoch, categories: orderedCategories(list, categoryOrderInput) };
        const places = deckPlaces(container);
        const width = container.clientWidth || 1150;
        const columns = poolsColumns(width);
        container.dataset.columns = String(columns);
        const slid = (container.querySelector('.cv-map-scroll') || {}).scrollLeft;
        container.innerHTML = (poolsView === 'table' ? poolsTableHtml(p) : (poolsView === 'map' ? poolsMapHtml(p, width) : poolsCardsHtml(p, columns, width))) + poolsEmptyHtml(p);
        if (slid && container.querySelector('.cv-map-scroll')) container.querySelector('.cv-map-scroll').scrollLeft = slid;
        plotsReady(container);
        findHeroDraw(list, epoch);
        mapPaint();
        mapNamesPlace();
        deckRestore(container, places);
        scrollHint(container.querySelector('.cv-pools-table .cv-st'));
        markShortDescriptions(container);
        if (poolsWatch && !container.__cvWatched) {
            container.__cvWatched = true;
            poolsWatch.observe(container);
        }
    }
    // Draws the list again from what it shows (another view, another order, a
    // fold): the epoch and the data stay the same. top: the rows start at
    // their first card (after a new order).
    function rerenderPools(top) {
        const last = poolsLast;
        const container = document.getElementById('groups-grid-container');
        if (!last || !container) return;
        if (top) decksIn(container).forEach(t => t.removeAttribute('data-deck'));
        populateGroupsBlock(last.aggregatedData, last.historicDataByPool, currentSortMode, last.categoryOrderInput, last.highlightEpoch, last.isStale, last.selEpoch);
        requestAnimationFrame(() => drawAllChartsNow());
    }
    function poolsViewSync() {
        const bar = document.getElementById('sorting-bar');
        if (bar) bar.classList.toggle('is-off', poolsView === 'map');       // (a map has no order)
        document.querySelectorAll('#pools-view-toggle button').forEach(b => {
            const on = b.getAttribute('data-view') === poolsView;
            b.classList.toggle('active', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
    }
    function setPoolsView(next) {
        if (POOLS_VIEWS.indexOf(next) < 0 || next === poolsView) return;
        poolsView = next;
        safeStorage.setItem('poolsView', poolsView);
        const url = new URL(window.location);
        if (next === 'map') url.searchParams.set('view', 'map'); else { url.searchParams.delete('view'); url.searchParams.delete('isle'); mapIsle = null; }
        window.history.replaceState(window.history.state, '', url);
        rerenderPools();
    }
    // A new order of the list (sort bar or a header of the table). A second
    // click on a measure flips its direction.
    function setPoolsSort(mode) {
        if (mode === currentSortMode) {
            if (mode === 'category') return;
            currentSortAsc = !currentSortAsc;
        } else {
            currentSortMode = mode;
            currentSortAsc = false;
        }
        setActiveSortButton(currentSortMode);
        const sel = document.getElementById('epoch-select');
        const epoch = sel && Number(sel.value) !== Number(latestEpochNumber) ? sel.value : 'latest';
        setUrlState({ tab: 'pools', sort: currentSortMode, epoch, search: searchQuery || null });
        rerenderPools(true);
    }
    // Another number of columns makes other pages; any change of the width
    // moves the pagers.
    const poolsWatch = ('ResizeObserver' in window) ? new ResizeObserver(entries => entries.forEach(en => {
        const box = en.target;
        const width = box.clientWidth;
        if (!width) return;
        if (poolsView === 'cards' && String(poolsColumns(width)) !== box.dataset.columns) rerenderPools();
        else decksIn(box).forEach(deckSync);
    })) : null;
    document.addEventListener('click', (e) => {
        const at = sel => (e.target && e.target.closest ? e.target.closest(sel) : null);
        // (among the stakers of a validator: one part of an owner alone)
        const part = at('.cv-src-card[data-owner] [data-ow-part]');
        if (part) {
            const owner = part.closest('[data-owner]').dataset.owner;
            const name = part.dataset.owPart;
            if (name && ownerPick.get(owner) !== name) ownerPick.set(owner, name); else ownerPick.delete(owner);
            cvVdRerenderPools();
            const same = document.querySelector('.cv-src-card[data-owner="' + owner + '"] button[data-ow-part="' + (ownerPick.get(owner) || '') + '"]');
            if (same) same.focus({ preventScroll: true });
            return;
        }
        const fold = at('[data-owner-fold]');
        if (fold) {
            const key = fold.getAttribute('data-owner-fold');
            if (ownersOpen.has(key)) ownersOpen.delete(key); else ownersOpen.add(key);
            const home = fold.closest('#cv-vd-sources-body') ? '#cv-vd-sources-body' : '#groups-grid-container';
            if (home === '#cv-vd-sources-body') cvVdRerenderPools(); else rerenderPools();
            const again = document.querySelector(home + ' [data-owner-fold="' + key + '"]');
            if (again) again.focus({ preventScroll: true });
            return;
        }
        const view = at('#pools-view-toggle button[data-view]');
        if (view) {
            setPoolsView(view.getAttribute('data-view'));
            return;
        }
        // (a narrow screen: the island of a category opens, or gives its place back to all of them)
        const isle = at('#groups-grid-container [data-map-isle]');
        if (isle) { mapIsleOpen(isle.getAttribute('data-map-isle')); return; }
        // (something on the water)
        const egg = at('#groups-grid-container [data-egg]');
        if (egg) { cvVdPinTip(egg); return; }
        // The sign of an island: its category as cards, all of them.
        const sign = at('#groups-grid-container [data-map-cat], #cv-pinned-tip [data-map-cat]');
        if (sign) {
            const cat = sign.getAttribute('data-map-cat');
            cvVdUnpinTip();
            poolsDecksOpen.add(cat);
            if (currentSortMode !== 'category') setPoolsSort('category');
            setPoolsView('cards');
            const box = document.querySelector('#groups-grid-container [data-cat="' + cat + '"]');
            if (box) box.scrollIntoView({ block: 'start', behavior: calmMotion() ? 'auto' : 'smooth' });
            return;
        }
        const th = at('[data-pools-sort]');
        if (th) { setPoolsSort(th.getAttribute('data-pools-sort')); return; }
        const all = at('#groups-grid-container [data-deck-open]');
        if (all) {
            const key = all.getAttribute('data-deck-open');
            const box = all.closest('[data-deck-box]');
            const close = poolsDecksOpen.has(key);
            if (close) poolsDecksOpen.delete(key); else poolsDecksOpen.add(key);
            const cat = box ? box.dataset.cat : '';
            rerenderPools();
            // (after folding, the row comes back into sight)
            const now = close ? document.querySelector('#groups-grid-container ' + (cat ? '[data-cat="' + cat + '"]' : '.cv-list')) : null;
            if (now && now.getBoundingClientRect().top < 60) now.scrollIntoView({ block: 'start' });
            return;
        }
        const more = at('#groups-grid-container [data-tiles-open]');
        if (more) { poolsTilesOpen.add(more.getAttribute('data-tiles-open')); rerenderPools(); return; }
        if (at('#groups-grid-container [data-empty-toggle]')) { poolsEmptyOpen = !poolsEmptyOpen; rerenderPools(); }
    });

    // ============================================
    // FIND (v3.3.0): one field for every pool and every validator
    // ============================================
    // Pools: the whole registry, also without stake now, by name, token, a
    // former name or a key. Validators: by name, vote account or identity;
    // the index (validators that left, former names) loads on the first use
    // of the field, and so does the list of all stake pools of the chain: a
    // pool without a page here leads to its one validator, or to its account
    // in an explorer. A result is a real link; the arrows move through the
    // results, Enter opens one, "/" puts the cursor into the field.
    const FIND_SHOWN = 6;
    const POOL_NAMES = window.CV_POOL_NAMES || {};    // group -> token, short and former names (built from the texts of the pages)
    let findActive = -1;
    let findQuery = '';
    const findNorm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
    // How well a text answers: 5 it is the text, 4 starts it, 3 starts one of
    // its words, 2 stands inside it, 1 every word of the query is there, 0 no.
    function findRate(text, q) {
        if (!text) return 0;
        if (text === q) return 5;
        if (text.startsWith(q)) return 4;
        if ((' ' + text.replace(/[^a-z0-9.\u00c0-\uffff]+/g, ' ')).includes(' ' + q)) return 3;
        if (text.includes(q)) return 2;
        const words = q.split(' ');
        return words.length > 1 && words.every(w => text.includes(w)) ? 1 : 0;
    }
    const findRateKey = (key, q) => (q.length < 4 || !key ? 0 : (key.toLowerCase() === q ? 5 : (key.toLowerCase().startsWith(q) ? 4 : (q.length >= 6 && key.toLowerCase().includes(q) ? 2 : 0))));
    function findPools(q) {
        const last = poolsLast ? poolsLast.aggregatedData || {} : {};
        const last2 = { ...last };
        const groups = new Map();
        latestPoolDefinitions.forEach(d => {
            if (!d.group || d.group === 'OTHER') return;
            if (!groups.has(d.group)) groups.set(d.group, { name: d.group, definition: d, category: kindOf(d), texts: new Set(), keys: [] });
            const g = groups.get(d.group);
            [d.long_name, d.short_name].forEach(t => { if (cleanText(t)) g.texts.add(findNorm(cleanText(t).replace(/_/g, ' '))); });
            if (d.public_key) g.keys.push(d.public_key);
        });
        // (the name and the token on the chain, the address of the token)
        (cvPoolsFile || []).forEach(p => {
            const g = p.group ? groups.get(p.group) : null;
            if (!g) return;
            [p.name, p.symbol].forEach(t => { if (cleanText(t)) g.texts.add(findNorm(cleanText(t))); });
            g.keys.push(p.pool, p.authority, p.mint);
        });
        const hits = [];
        foldOwners(Object.values(last)).filter(g => g.parts).forEach(g => { last2[g.name] = g; groups.set(g.name, { name: g.name, definition: g.definition, category: g.category, texts: new Set(), keys: [] }); });
        groups.forEach(g => {
            const names = [cleanText(g.definition.long_name) || g.name].concat(POOL_NAMES[g.name] || []);
            let rate = 0;
            names.forEach(n => { rate = Math.max(rate, findRate(findNorm(n), q)); });
            // (the short names of the registry are a second choice: JITO_POOL)
            g.texts.forEach(t => { rate = Math.max(rate, findRate(t, q) - 0.5); });
            g.keys.forEach(k => { rate = Math.max(rate, findRateKey(k, q)); });
            if (rate <= 0) return;
            // (an owner comes before its programs)
            if (cvOwners.has(g.name)) rate += 2;
            const now = last2[g.name];
            hits.push({ g, rate, stake: now ? now.total_active_lamports : 0, count: now ? now.active_validator_count : 0, token: (POOL_NAMES[g.name] || [])[0] || '' });
        });
        return hits.sort((a, b) => (b.rate - a.rate) || (b.stake - a.stake));
    }
    // Every stake pool of the chain with 1 SOL or more, dead ones too, with the
    // name and the token its maker gave it (app/pools.json, next to the light
    // files). Here: those without a page of their own.
    let cvPoolsFile = null;
    let cvPoolsPromise = null;
    let poolsFileUrl = '';
    function loadPoolsFile() {
        if (!poolsFileUrl) return Promise.resolve(null);
        if (!cvPoolsPromise) {
            cvPoolsPromise = cvFetchJsonState(poolsFileUrl).then(r => {
                if (r.state === 'ok' && r.data && Array.isArray(r.data.pools)) cvPoolsFile = r.data.pools.filter(p => p && p.pool);
                return cvPoolsFile;
            }).catch(err => {
                console.warn('[stake-dashboard] list of all pools unavailable:', err && err.message);
                cvPoolsPromise = null;
                return null;
            });
        }
        return cvPoolsPromise;
    }
    function findMorePools(q) {
        const known = new Set(latestPoolDefinitions.map(d => d.group));
        const hits = [];
        (cvPoolsFile || []).forEach(p => {
            if (p.group && known.has(p.group)) return;
            const name = cleanText(p.name).trim();
            const token = cleanText(p.symbol).trim();
            const rate = Math.max(findRate(findNorm(name), q), findRate(findNorm(token), q), findRateKey(p.pool, q), findRateKey(p.mint, q), findRateKey(p.authority, q));
            if (rate > 0) hits.push({ p, name, token, rate });
        });
        return hits.sort((a, b) => (b.rate - a.rate) || ((b.p.active || 0) - (a.p.active || 0)) || ((b.p.lamports || 0) - (a.p.lamports || 0)));
    }
    const findFormerId = (row, q) => cvFormerIds(row).find(k => findRateKey(k, q) > 0) || '';
    function findValidators(q) {
        const live = cvLiveSnapshot();
        const hits = [];
        const seen = new Set();
        const index = cvIndexData ? new Map(cvIndexData.validators.map(r => [r.vote, r])) : null;
        (live ? live.validators : []).forEach(v => {
            const i = v.info || {};
            seen.add(i.vote_pubkey);
            const r = index ? index.get(i.vote_pubkey) : null;
            let rate = Math.max(hasRealName(i.name) ? findRate(findNorm(i.name), q) : 0, findRateKey(i.vote_pubkey, q), findRateKey(i.identity_pubkey, q));
            let former = '';
            ((r && r.aliases) || []).forEach(a => {
                const x = findRate(findNorm(a), q) - 0.5;
                if (x > rate && findNorm(a) !== findNorm(i.name)) { rate = x; former = a; }
            });
            const oldId = rate > 0 ? '' : findFormerId(r, q);
            if (oldId) rate = findRateKey(oldId, q) - 0.5;
            if (rate > 0) hits.push({ vote: i.vote_pubkey, identity: i.identity_pubkey, name: i.name, icon: i.icon_url, rate, former, oldId, stake: (v.totals || {}).total_active_lamports || 0 });
        });
        if (index) index.forEach((r, vote) => {
            if (seen.has(vote)) return;
            let rate = Math.max(hasRealName(r.name) ? findRate(findNorm(r.name), q) : 0, findRateKey(vote, q), findRateKey(r.identity, q));
            let former = '';
            (r.aliases || []).forEach(a => { const x = findRate(findNorm(a), q) - 0.5; if (x > rate) { rate = x; former = a; } });
            const oldId = rate > 0 ? '' : findFormerId(r, q);
            if (oldId) rate = findRateKey(oldId, q) - 0.5;
            // (one that left stands under those that hold stake now)
            if (rate > 0) hits.push({ vote, identity: r.identity, name: r.name, icon: r.icon_url || '', rate: rate - 0.75, former, oldId, stake: 0, gone: r.last_epoch });
        });
        return hits.sort((a, b) => (b.rate - a.rate) || (b.stake - a.stake) || ((b.gone || 0) - (a.gone || 0)));
    }
    // ---------- answers (v3.36.0) ----------
    // Questions that have a page of their own. say = the question itself, on a line of the
    // results and as a hint under the field; words = what somebody may type for it.
    const FIND_PAGES = [
        { href: '/wallet/', icon: 'wallet', say: 'Where is my SOL staked?', note: 'With whom, what it earned there, what lies idle. The address stays in your browser', words: 'wallet my sol stake staked address account mine idle lies checker' },
        { href: '/yields/', icon: 'seedling', say: 'What does staking SOL really pay?', note: 'Every validator and every pool token, measured on the chain', words: 'yield yields apy apr reward rewards earn earned earns pay pays rate rates best return compare token tokens lst commission commissions mev fee fees' },
        { href: '/unlocks/', icon: 'lock-open', say: 'Which locked stake opens next?', note: 'Day by day until 2028, with the validators', words: 'unlock unlocks unlocked locked lock lockup vesting opens calendar schedule' },
        { href: '/2026/', icon: 'mountain-sun', say: 'What did my validator bring in 2026?', note: 'Every validator and every pool, with a picture to share', words: '2026 year review recap annual' },
        { href: '/delegation-programs/', icon: 'hand-holding-dollar', say: 'Who gives stake to validators?', note: 'All programs, what each of them asks for and how to apply', words: 'delegation delegations program programs give gives get stake apply grant grants criteria rules requirements more sfdp' },
        { href: '/epochs/', icon: 'hourglass-half', say: 'How long is an epoch now?', note: 'Measured over the last ten, and what every epoch changed', words: 'epoch epochs long length ends start hours duration time' },
        { href: '/?view=map', icon: 'map-location-dot', say: 'What is hidden on the map?', note: 'Eight things on the water, other ones in every epoch', words: 'map island islands hidden easter egg eggs' },
        { href: '/?tab=timeline', icon: 'timeline', say: 'What moved in the last epoch?', note: 'Every large move of stake, with the reason where it is known', words: 'timeline moved moves move changes changed last news history what' },
        { href: '/api/', icon: 'code', say: 'Is there open data for my own tool?', note: 'Every number of StakeMap as a file, free', words: 'api data json csv file files download open tool developer' }
    ];
    // A program that gives stake: the place of its rules on the page of all programs.
    const FIND_RULES = { SOLANA_FOUNDATION: 'sfdp', SFDP_STAKE: 'sfdp', JITO_POOL: 'jito', JPOOL_POOL: 'jpool', VAULT_POOL: 'the-vault', JAG_POOL: 'jagpool', BLAZESTAKE: 'blazestake', MARINADE_DAO: 'marinade', MARINADE: 'marinade', MAR_SELECT: 'marinade-select',
        PHASE_POOL: 'phase', SHINOBI_POOL: 'shinobi', DYNO_POOL: 'dynosol', FIREDANCER: 'firedancer', STKE_POOL: 'sol-strategies', DEFINITY_POOL: 'definity', STAR_POOL: 'starpool', LAYER33: 'layer33' };
    // (words of a question that name nothing)
    const FIND_ASK = /\b(how|to|do|does|did|can|i|a|an|is|are|the|my|me|get|gets|have|has|who|whom|where|what|which|when|why|with|from|for|of|in|on|at|and|or|by|most|top|largest|biggest|best|list|want|need|show|find|more)\b/g;
    // What a question asks for: { top, items }: top = it is answered by these, else they stand under the pools.
    function findAnswers(q) {
        const names = q.replace(/[?!.,]+/g, ' ').replace(FIND_ASK, ' ').replace(/\s+/g, ' ').trim();
        const line = (href, logo, name, note, value, sub) => ({ href, logo, name: escapeHtml(name), note: escapeHtml(note), value: value || '<i class="fas fa-arrow-right" aria-hidden="true"></i>', sub: sub || '' });
        const items = [];
        const guess = names ? rkGuess(names) : [];
        const parts = guess.filter(x => x.part).sort((a, b) => Number(b.both) - Number(a.both)).filter((x, i, all) => !all[0].both || x.both).slice(0, 2);
        const who = /\b(who|has|have|most|top|largest|biggest|list|validators)\b/.test(q) && !/\b(how|get|apply|earn)\b/.test(q);
        parts.forEach(x => {
            const name = RK_NAMES[x.group][x.part], pool = rkTitle(x.group), key = PW_FILES[x.group];
            const how = ((cvHow[key] || {}).parts || {})[x.part] || {};
            const d = cardParts.get(key), p = d ? d.parts.find(y => y.key === x.part) : null, j = d ? d.epochs.length - 1 : 0;
            const of = pgLow(name) + ' of ' + pool;
            const pair = [line(poolHref(x.group) + '&part=' + encodeURIComponent(x.part) + '#shares', cvPartMark(x.group, x.part), 'How to get ' + of, how.what || 'What it is for, and what a validator does for it'),
                line('/?tab=validators&from=' + encodeURIComponent(x.group) + '&part=' + encodeURIComponent(x.part), cvPartMark(x.group, x.part), 'Who has ' + of, 'All of its validators, the largest first', p && p.lamports[j] > 0 ? cvPart3(p.lamports[j]) + ' SOL' : '', p && p.validators[j] ? formatNumber(p.validators[j], 0) + (p.validators[j] === 1 ? ' validator' : ' validators') : '')];
            items.push(...(who ? pair.reverse() : pair));
        });
        // (a page answers when every word of the question that is long enough is one of its words)
        const words = q.replace(/[?!.,]+/g, ' ').split(' ').filter(w => w.length > 2 && !/^(how|the|does|did|can|are|with|from|for|and|who|which|where|when|why|has|have)$/.test(w));
        const pages = !words.length || parts.length ? [] : FIND_PAGES.map(p => { const own = p.words.split(' '); return { p, n: words.filter(w => own.some(o => o === w || (w.length > 3 && o.startsWith(w)))).length }; }).filter(x => x.n === words.length)
            .sort((a, b) => b.p.words.split(' ').indexOf(words[0]) * -1 - a.p.words.split(' ').indexOf(words[0]) * -1).slice(0, 2);
        pages.forEach(({ p }) => items.push(line(p.href, '<span class="cv-flow-logo is-initials"><i class="fas fa-' + p.icon + '" aria-hidden="true"></i></span>', p.say, p.note)));
        const top = items.length > 0;
        // (only the pool is named: the way to its stake stands under it)
        if (!top) guess.filter(x => !x.part && FIND_RULES[x.group]).slice(0, 1).forEach(x => items.push(line('/delegation-programs/#' + FIND_RULES[x.group], cvMark(x.group, { sign: 'seedling' }), 'How to get stake from ' + rkTitle(x.group), 'What it asks for, how it chooses and where to apply')));
        return { top, items };
    }
    // Three questions under the field, other ones on every visit.
    let findHints = [];
    function findHintsDraw(turn) {
        const box = document.getElementById('cv-hero-hints');
        if (!box || !latestPoolDefinitions.length) return;
        if (!findHints.length || turn) {
            const has = g => !!cvDefOf(g);
            const all = FIND_PAGES.map(p => ({ href: p.href, lead: '<i class="fas fa-' + p.icon + '" aria-hidden="true"></i>', say: p.say })).concat([
                ['JPOOL_POOL', 'matching', 'How to get JPool matching?'], ['VAULT_POOL', 'leaders', 'How to become a leader of The Vault?'], ['JITO_POOL', 'share', 'How to get a seat in the Jito pool?'], ['JAG_POOL', 'goods', 'How to get stake for public goods?']
            ].filter(x => has(x[0])).map(([g, p, say]) => ({ href: poolHref(g) + '&part=' + p + '#shares', lead: cvPartMark(g, p), say })), [
                ['VAULT_POOL', 'gauges', 'Who has the most Vault gauges?']
            ].filter(x => has(x[0])).map(([g, p, say]) => ({ href: '/?tab=validators&from=' + g + '&part=' + p, lead: cvPartMark(g, p), say })), [
                ['SOLANA_FOUNDATION', 'Where does the Solana Foundation stake?'], ['KRAKEN', 'Who runs the stake of Kraken?'], ['SOLANA_FOUNDERS', 'What came out of the genesis of Solana?'], ['BINANCE', 'Where is the SOL of Binance staked?'], ['FIREDANCER', 'Who gets stake from Firedancer?']
            ].filter(x => has(x[0])).map(([g, say]) => ({ href: poolHref(g), lead: cvSourceLogoMini(cvTlSource(g), 96), say })));
            const was = new Set(findHints.map(h => h.href));
            const free = all.filter(h => !was.has(h.href));
            for (let i = free.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [free[i], free[k]] = [free[k], free[i]]; }
            findHints = free.slice(0, 3);
        }
        box.innerHTML = findHints.map(h => '<a class="cv-hint"' + (/^\/(\?|$)/.test(h.href) ? ' data-cv-nav' : '') + ' href="' + escapeHtml(h.href) + '">' + h.lead + '<span>' + escapeHtml(h.say) + '</span></a>').join('') +
            '<button type="button" class="cv-hint is-turn" data-hint-turn aria-label="Other questions" data-cv-tip="Other questions"><i class="fas fa-shuffle" aria-hidden="true"></i></button>';
    }
    // The strip of sea behind the field: two lands of the map, other ones on every
    // visit, in the season of the epoch on the page.
    let heroLands = [];
    function findHeroDraw(list, epoch) {
        const hero = document.getElementById('cv-hero');
        if (!hero) return;
        const season = seasonOf(epoch);
        hero.dataset.season = season;
        if (!heroLands.length) {
            const good = list.filter(g => POOL_TILES[g.name] && g.total_active_lamports > 1e14 && g.definition && g.definition.image).map(g => g.name);
            for (let i = good.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [good[i], good[k]] = [good[k], good[i]]; }
            heroLands = good.slice(0, 2);
        }
        const dark = document.body.classList.contains('dark-theme-body');
        hero.querySelectorAll('.cv-hero-land').forEach((a, i) => {
            const def = heroLands[i] && cvDefOf(heroLands[i]);
            if (!def) return;
            const g = list.find(x => x.name === heroLands[i]);
            a.href = poolHref(heroLands[i], epoch);
            a.setAttribute('aria-label', cleanText(def.long_name) || heroLands[i]);
            a.innerHTML = '<span class="cv-plot" data-season="' + season + '">' + plotTileHtml(heroLands[i], epoch, 256, lamportsToSol(g ? g.total_active_lamports : 1e15), season) + '<img src="' + escapeHtml(resolveLogoUrlSync(def.image, dark, 256)) + '" data-logo-default="' + escapeHtml(def.image) + '" data-logo-iso="256" alt=""></span>';
        });
        plotsReady(hero);
        findHintsDraw();
    }
    // Everywhere else the field comes in a window of its own, from the sign in the header or with "/".
    function findOpen() {
        const box = document.getElementById('cv-find'), input = document.getElementById('cv-find-input');
        if (!box || !input) return;
        const home = document.getElementById('cv-hero');
        if (home && home.offsetParent) {
            const r = home.getBoundingClientRect();
            if (r.top < 0) window.scrollTo({ top: 0, behavior: calmMotion() ? 'auto' : 'smooth' });
            input.focus({ preventScroll: true });
            input.select();
            return;
        }
        let win = document.getElementById('cv-find-win');
        if (!win) {
            win = document.createElement('dialog');
            win.id = 'cv-find-win';
            win.className = 'cv-find-win';
            win.setAttribute('aria-label', 'Search');
            document.getElementById('stake-pool-dashboard').appendChild(win);
            win.addEventListener('click', e => { if (e.target === win) win.close(); });
            win.addEventListener('close', () => { findClear(); const place = document.querySelector('#cv-hero .cv-hero-place'); place.append(box, document.getElementById('cv-hero-hints')); });
        }
        win.append(box, document.getElementById('cv-hero-hints'));
        findHintsDraw();
        if (win.showModal) win.showModal(); else win.setAttribute('open', '');
        input.focus();
    }
    // The part of a name that answers the query, marked.
    function findMark(text, q) {
        const at = String(text).toLowerCase().indexOf(q);
        return at < 0 ? escapeHtml(text) : escapeHtml(text.slice(0, at)) + '<mark>' + escapeHtml(text.slice(at, at + q.length)) + '</mark>' + escapeHtml(text.slice(at + q.length));
    }
    // again: the call that comes back with the files of the first use.
    function findRender(again) {
        const panel = document.getElementById('cv-find-panel');
        const input = document.getElementById('cv-find-input');
        const box = document.getElementById('cv-find');
        if (!panel || !input || !box) return;
        const q = findNorm(input.value);
        findQuery = q;
        box.classList.toggle('has-value', input.value.length > 0);
        findActive = -1;
        input.removeAttribute('aria-activedescendant');
        if (q.length < 2) { findClose(); return; }
        const sel = document.getElementById('epoch-select');
        const epoch = sel ? sel.value : null;
        const pools = findPools(q);
        const more = findMorePools(q);
        const validators = findValidators(q);
        const complete = !!cvIndexData && (!!cvPoolsFile || !poolsFileUrl);
        const answers = findAnswers(q);
        if (!Object.keys(cvHow).length && again !== true) cvLoadHow().then(() => { if (findQuery === q && !panel.hidden && Object.keys(cvHow).length) findRender(complete || undefined); });
        let n = 0;
        const item = (href, logo, name, note, value, sub, cls) => '<a class="cv-find-item' + (cls ? ' ' + cls : '') + '" role="option" aria-selected="false" id="cv-find-' + (n++) +
            '" ' + (href.startsWith('https://') ? 'target="_blank" rel="noopener"' : /^\/(\?|$)/.test(href) ? 'data-cv-nav' : '') + ' tabindex="-1" href="' + escapeHtml(href) + '">' + logo +
            '<span class="cv-find-text"><b>' + name + '</b><small>' + note + '</small></span>' +
            '<span class="cv-find-num">' + value + (sub ? '<small>' + sub + '</small>' : '') + '</span></a>';
        const answerHtml = () => answers.items.map(a => item(a.href, a.logo, a.name, a.note, a.value, a.sub, 'is-answer')).join('');
        let html = answers.top ? answerHtml() : '';
        if (pools.length) {
            html += '<div class="cv-find-group">Pools<span>' + pools.length + '</span></div>' + pools.slice(0, FIND_SHOWN).map(h => {
                const title = cleanText(h.g.definition.long_name) || h.g.name;
                const token = h.token && findNorm(h.token) !== findNorm(title) ? findMark(h.token, q) + ', ' : '';
                return item(poolHref(h.g.name, h.stake > 0 ? epoch : null), poolLogoMini(h.g), findMark(title, q), token + escapeHtml(categoryOf(h.g)),
                    h.stake > 0 ? cardSol(lamportsToSol(h.stake)).text + ' SOL' : 'No stake', h.stake > 0 ? h.count + (h.count === 1 ? ' validator' : ' validators') : 'now', h.stake > 0 ? '' : 'is-gone');
            }).join('');
        }
        if (!answers.top) html += answerHtml();
        if (validators.length) {
            html += '<div class="cv-find-group">Validators<span>' + validators.length + '</span></div>' + validators.slice(0, FIND_SHOWN).map(h => {
                const real = hasRealName(h.name);
                const name = real ? h.name.trim() : shortenPubkey(h.vote);
                const icon = isValidHttpUrl(h.icon) ? h.icon : '';
                const note = h.former ? 'Formerly ' + findMark(h.former, q) : h.oldId ? 'Earlier identity ' + escapeHtml(shortenPubkey(h.oldId)) : (findRateKey(h.identity, q) && !findRateKey(h.vote, q) ? 'Identity ' + escapeHtml(shortenPubkey(h.identity)) : escapeHtml(shortenPubkey(h.vote)));
                return item(validatorHref(h.vote, h.gone ? null : epoch), cvMiniLogoHtml(icon, name, h.identity), findMark(name, q), note,
                    h.gone ? 'No stake' : cardSol(lamportsToSol(h.stake)).text + ' SOL', h.gone ? 'since epoch ' + (h.gone + 1) : '', h.gone ? 'is-gone' : '');
            }).join('');
            if (validators.length > FIND_SHOWN) {
                html += '<button type="button" class="cv-find-all" data-find-all="1" id="cv-find-' + (n++) + '" role="option" aria-selected="false" tabindex="-1">All ' + validators.length +
                    ' in the Validators List<i class="fas fa-arrow-right" aria-hidden="true"></i></button>';
            }
        }
        if (more.length) {
            const live = cvLiveSnapshot();
            const past = !!epoch && Number(epoch) !== Number(latestEpochNumber);   // (their amounts are those of now)
            const nameOf = vote => {
                const v = live ? live.validators.find(x => x.info && x.info.vote_pubkey === vote) : null;
                return v && hasRealName(v.info.name) ? v.info.name.trim() : shortenPubkey(vote);
            };
            html += '<div class="cv-find-group">More pools of Solana<span>' + more.length + '</span></div>' + more.slice(0, FIND_SHOWN).map(h => {
                const p = h.p;
                const title = h.name || h.token || shortenPubkey(p.pool);
                const token = h.token && findNorm(h.token) !== findNorm(title) ? findMark(h.token, q) + ', ' : '';
                const who = p.vote ? 'stakes with ' + escapeHtml(nameOf(p.vote)) : (p.validators > 1 ? p.validators + ' validators' : 'no validator');
                return item(p.vote ? validatorHref(p.vote, epoch) : 'https://solscan.io/account/' + encodeURIComponent(p.pool),
                    '<span class="cv-flow-logo is-initials">' + escapeHtml(getInitials(h.token || h.name, p.pool)) + '</span>', findMark(title, q),
                    token + who, p.active > 0 ? cardSol(lamportsToSol(p.active)).text + ' SOL' : 'No stake',
                    p.vote ? (past ? 'now' : '1 validator') : 'Solscan <i class="fas fa-external-link-alt" aria-hidden="true"></i>', p.active > 0 ? '' : 'is-gone');
            }).join('');
        }
        // (every address can be a wallet: its stake stands on a page of its own, and the address goes there behind the # sign)
        const wallet = cvWalletsUrl && WALLET_KEY.test(input.value.trim()) ? '<div class="cv-find-group">Wallet</div><a class="cv-find-item" role="option" aria-selected="false" id="cv-find-' + (n++) + '" tabindex="-1" href="/wallet/#' + escapeHtml(input.value.trim()) +
            '"><span class="cv-flow-logo is-initials"><i class="fas fa-wallet" aria-hidden="true"></i></span><span class="cv-find-text"><b>Where this wallet stakes</b><small>Its validators, what they earned for it, what lies idle</small></span><span class="cv-find-num"><i class="fas fa-arrow-right" aria-hidden="true"></i></span></a>' : '';
        if (wallet) html += wallet;
        if (!html) {
            html = '<div class="cv-find-none">' + (complete || again === true ? 'No pool or validator with this name, token or key' : 'Looking further...') + '</div>';
        }
        panel.innerHTML = html;
        panel.hidden = false;
        input.setAttribute('aria-expanded', 'true');
        panel.scrollTop = 0;
        if (!complete && again !== true) Promise.all([loadValidatorsIndex(), loadPoolsFile()]).then(() => { if (findQuery === q && !panel.hidden) findRender(true); });
    }
    function findClose() {
        const panel = document.getElementById('cv-find-panel');
        const input = document.getElementById('cv-find-input');
        if (panel) { panel.hidden = true; panel.innerHTML = ''; }
        if (input) { input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
        findActive = -1;
    }
    function findClear() {
        const input = document.getElementById('cv-find-input');
        if (!input) return;
        input.value = '';
        findQuery = '';
        const box = document.getElementById('cv-find');
        if (box) box.classList.remove('has-value');
        findClose();
    }
    function findMove(by) {
        const panel = document.getElementById('cv-find-panel');
        const items = panel ? Array.from(panel.querySelectorAll('[role="option"]')) : [];
        if (!items.length) return;
        findActive = findActive < 0 && by < 0 ? items.length - 1 : (findActive + by + items.length) % items.length;
        items.forEach((el, i) => {
            el.classList.toggle('is-active', i === findActive);
            el.setAttribute('aria-selected', i === findActive ? 'true' : 'false');
        });
        const el = items[findActive];
        el.scrollIntoView({ block: 'nearest' });
        document.getElementById('cv-find-input').setAttribute('aria-activedescendant', el.id);
    }
    // All validators that answer: the same words in the list of validators.
    function findAll() {
        const words = document.getElementById('cv-find-input').value.trim();
        findClear();
        activateTab('validators', { scroll: true });
        const field = document.querySelector('#validators-table-container .validators-search-input');
        if (field) field.value = words;
        window.handleValidatorSearch(words);
    }
    (() => {
        const box = document.getElementById('cv-find');
        const input = document.getElementById('cv-find-input');
        if (!box || !input) return;
        let timer = null;
        // (the narrow field of a phone holds a shorter hint)
        const narrow = window.matchMedia('(max-width: 560px)');
        const hint = () => { input.placeholder = narrow.matches ? 'Pool, validator, wallet' : 'A pool, a validator, a wallet or a question'; };
        hint();
        if (narrow.addEventListener) narrow.addEventListener('change', hint);
        input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(findRender, 60); });
        input.addEventListener('focus', () => {
            if (latestPoolDefinitions.length) { loadValidatorsIndex(); loadPoolsFile(); }
            if (findNorm(input.value).length >= 2) findRender();
        });
        input.addEventListener('keydown', (e) => {
            const panel = document.getElementById('cv-find-panel');
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (panel.hidden) findRender(); else findMove(e.key === 'ArrowDown' ? 1 : -1);
            } else if (e.key === 'Enter') {
                clearTimeout(timer);
                if (panel.hidden || findNorm(input.value) !== findQuery) findRender();
                const items = panel.querySelectorAll('[role="option"]');
                const el = items[Math.max(0, findActive)];
                if (el) { e.preventDefault(); el.click(); }
            } else if (e.key === 'Escape') {
                if (!panel.hidden) { e.preventDefault(); findClose(); } else { findClear(); input.blur(); }
            }
        });
        box.addEventListener('click', (e) => {
            if (e.target.closest('.cv-find-clear')) { findClear(); input.focus(); return; }
            if (e.target.closest('[data-find-all]')) { findAll(); return; }
            // (a click with a modifier key opens a new tab and the results stay)
            if (e.target.closest('a.cv-find-item[data-cv-nav]') && cvPlainClick(e)) {
                const win = document.getElementById('cv-find-win');
                findClear();
                input.blur();
                if (win && win.open) win.close();
            }
        });
        // (the window goes with the page that was chosen in it)
        document.addEventListener('click', (e) => {
            const win = document.getElementById('cv-find-win');
            if (e.target.closest('[data-hint-turn]')) { findHintsDraw(true); const again = document.querySelector('[data-hint-turn]'); if (again) again.focus({ preventScroll: true }); return; }
            if (win && win.open && e.target.closest('#cv-find-win a') && cvPlainClick(e)) win.close();
            const sign = e.target.closest('#find-open');
            if (sign && cvPlainClick(e)) { e.preventDefault(); findOpen(); }
        });
        if (window.location.hash === '#find') { window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search); setTimeout(findOpen, 400); }
        document.addEventListener('pointerdown', (e) => { if (!box.contains(e.target)) findClose(); }, true);
        box.addEventListener('focusout', (e) => { if (e.relatedTarget && !box.contains(e.relatedTarget)) findClose(); });
        document.addEventListener('keydown', (e) => {
            if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
            const t = e.target;
            if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))) return;
            e.preventDefault();
            findOpen();
        });
    })();

    // A description that fits its one line needs no way to open: one pass
    // reads every card, a second one marks them (no layout in between).
    function markShortDescriptions(root) {
        const items = Array.from((root || document).querySelectorAll('.cv-pc-desc'));
        const fits = items.map(d => { const p = d.firstElementChild; return !!p && p.clientWidth > 0 && p.scrollHeight <= p.clientHeight + 1; });
        items.forEach((d, i) => { if (!d.classList.contains('is-open')) d.classList.toggle('is-short', fits[i]); });
    }

    // ============================================
    // DESCRIPTION COLLAPSE / EXPAND
    // ============================================
    function initDescriptionCollapsers(root = document) {
        root.querySelectorAll('.pool-details .desc-wrap').forEach(wrap => {
            const text = wrap.querySelector('.desc-text');
            if (!text) return;

            const lines = parseInt(getComputedStyle(wrap).getPropertyValue('--desc-lines')) || 4;

            wrap.classList.add('no-clamp');
            const fullH = Math.ceil(text.getBoundingClientRect().height);
            const lh = parseFloat(getComputedStyle(text).lineHeight) || 20;
            const maxH = Math.ceil(lh * lines);
            wrap.classList.remove('no-clamp');

            const needToggle = fullH > maxH + 1;

            if (needToggle) {
                wrap.classList.add('collapsed');
                wrap.dataset.collapsible = '1';
                wrap.setAttribute('aria-expanded', 'false');
            } else {
                wrap.classList.remove('collapsed');
                wrap.removeAttribute('data-collapsible');
                wrap.setAttribute('aria-expanded', 'true');
            }
        });
    }

    // ============================================
    // INFO NOTES
    // ============================================
    function renderInfoNotes(minStakeSol, isStale, selEpoch, latestEpoch) {
        // The notes that stood here have moved: the counting rule is in the
        // Documentation, the version is in the footer, and the bar under the
        // header marks a past epoch. The hidden pill still carries that state.
        document.getElementById('info-notes-container').innerHTML = '';

        const pill = document.getElementById('epoch-stale-pill');
        if (pill) pill.style.display = isStale ? 'inline-flex' : 'none';
    }

    // ============================================
    // PHASE 3: LIVE DATA STALENESS BANNER
    // ============================================
    // Driven by the watcher-owned status.json on the R2 data domain. The file
    // carries expected_interval_seconds, so backend cadence changes never
    // require a frontend redeploy. Thresholds: silent under 3x the expected
    // interval (never before 30 min), yellow up to 12x (never before 2 h),
    // red above that or when consecutive_failures >= 3. The floors keep a
    // fast live cadence from making the banner nervous: stake moves at epoch
    // boundaries, so a short delay changes nothing for the reader. Data is always shown regardless; the banner
    // only annotates it. If the status endpoint itself is unreachable, the
    // banner stays hidden - it must never block or degrade the dashboard.
    // Visual debug override: append ?status_debug=yellow|red|ok to the URL.
    const STATUS_POLL_MS = 120 * 1000;
    const STALE_YELLOW_FLOOR_S = 30 * 60;
    const STALE_RED_FLOOR_S = 2 * 60 * 60;

    function formatStatusAge(seconds) {
        if (!isFinite(seconds)) return 'a long time';
        if (seconds < 90 * 60) return Math.round(seconds / 60) + ' min';
        return (Math.round(seconds / 360) / 10) + ' h';
    }

    function renderStalenessBanner(severity, ageSeconds, lastSuccessIso, forced) {
        let el = document.getElementById('cv-staleness-banner');
        if (severity === 'ok') {
            if (el) el.style.display = 'none';
            return;
        }
        if (!el) {
            el = document.createElement('div');
            el.id = 'cv-staleness-banner';
            // Pinned placement: right below the site header and OUTSIDE the
            // tab containers, so the banner is visible on every dashboard tab
            // and survives tab switches. Sticky keeps it at the viewport top
            // when scrolled - the page auto-scrolls to the active tab on
            // load, so a banner buried inside the tab content would simply
            // never be seen without scrolling back up.
            const siteHeader = document.querySelector('header');
            if (siteHeader && siteHeader.parentNode) {
                siteHeader.insertAdjacentElement('afterend', el);
            } else {
                const anchor = document.getElementById('summary-container');
                if (!anchor || !anchor.parentNode) return;
                anchor.parentNode.insertBefore(el, anchor);
            }
        }
        const isYellow = severity === 'yellow';
        // Sit right BELOW the site header, not over it. The header itself is
        // sticky, so its current bottom edge equals its on-screen height and
        // is stable while scrolling; if the header were static and already
        // scrolled away, the offset clamps to 0 and the banner takes the
        // viewport top. Re-measured on every render (every status poll), so
        // window resizes self-correct within two minutes.
        let bannerTopOffset = 0;
        const siteHeaderForOffset = document.querySelector('header');
        if (siteHeaderForOffset) {
            bannerTopOffset = Math.max(0, Math.round(siteHeaderForOffset.getBoundingClientRect().bottom));
        }
        el.style.cssText = 'display:block;position:sticky;top:' + bannerTopOffset + 'px;z-index:60;margin:0;' +
            'padding:10px 16px;font-size:14px;line-height:1.45;font-weight:500;text-align:center;' +
            'backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);' +
            (isYellow
                ? 'background:rgba(245,158,11,0.16);border-bottom:1px solid rgba(245,158,11,0.5);color:var(--cv-warn);'
                : 'background:rgba(239,68,68,0.16);border-bottom:1px solid rgba(239,68,68,0.55);color:var(--cv-out);');
        let lastSeen = '';
        if (lastSuccessIso) {
            const t = Date.parse(lastSuccessIso);
            lastSeen = isNaN(t) ? lastSuccessIso : new Date(t).toUTCString();
        }
        el.textContent = isYellow
            ? 'Live data is updating with a delay: last successful check ' + formatStatusAge(ageSeconds) + ' ago. Historical epochs are unaffected.'
            : 'Live data is currently unavailable (RPC provider issues). Showing the last known snapshot' + (lastSeen ? ' from ' + lastSeen : '') + '. Historical epochs are unaffected.';
        if (forced) el.textContent += ' [test view: status_debug is set in the address]';
    }

    let firstStatus = null;     // the first answer of the status file: the loader of the light files reads it too
    async function checkDataStaleness(statusUrl) {
        try {
            const asked = fetchWithTimeout(statusUrl, { cache: 'no-store' }, 8000).then(resp => {
                if (!resp.ok) throw new Error('status endpoint returned ' + resp.status);
                return resp.json();
            });
            if (!firstStatus) firstStatus = asked.catch(() => null);
            const st = await asked;
            const interval = (st && st.expected_interval_seconds > 0) ? st.expected_interval_seconds : 9000;
            const lastTs = (st && st.last_success_utc) ? Date.parse(st.last_success_utc) : NaN;
            const fails = (st && typeof st.consecutive_failures === 'number') ? st.consecutive_failures : 0;
            const age = isNaN(lastTs) ? Infinity : Math.max(0, (Date.now() - lastTs) / 1000);
            let severity = 'ok';
            if (age > Math.max(interval * 12, STALE_RED_FLOOR_S) || fails >= 3) severity = 'red';
            else if (age > Math.max(interval * 3, STALE_YELLOW_FLOOR_S)) severity = 'yellow';
            const dbg = new URLSearchParams(window.location.search).get('status_debug');
            if (dbg === 'yellow' || dbg === 'red' || dbg === 'ok') severity = dbg;
            renderStalenessBanner(severity, age, st && st.last_success_utc, dbg === severity);
            subheaderPlace();
        } catch (_) {
            /* status endpoint unreachable: stay silent, never block the dashboard */
        }
    }

    // ---------- an open page stays fresh (v3.12.2) ----------
    // The server writes the live file every five minutes. A page on screen asks
    // for it when its own copy is older than that, and at once when somebody
    // comes back to the tab; then the open view is drawn again in its place.
    // When an epoch has ended, a page that was away loads itself again (its
    // history has one epoch more), a page in use says so and waits for a click.
    const LIVE_FRESH_MS = 5.5 * 60 * 1000;
    const LIVE_ASK_MS = 60 * 1000;
    const LIVE_AWAY_MS = 10 * 60 * 1000;
    let liveFileUrl = null;
    let liveAskedAt = 0;
    let liveBusy = false;
    let lastSeenAt = Date.now();        // when the page was last on screen
    let lastTouchAt = Date.now();       // when somebody last did something on it
    const liveTime = snap => Date.parse(((snap || {}).metadata || {}).timestamp_utc);
    async function cvFreshen(away) {
        const mine = epochMap && epochMap.get(Number(latestEpochNumber));
        if (!liveFileUrl || liveBusy || !mine || mine.__aggregated) return;
        if (Date.now() - liveTime(mine) < LIVE_FRESH_MS || Date.now() - liveAskedAt < LIVE_ASK_MS) return;
        // (somebody who saves data gets fresh numbers when he comes back, not while he reads)
        if (!away && navigator.connection && navigator.connection.saveData) return;
        liveBusy = true;
        liveAskedAt = Date.now();
        try {
            const resp = await fetchWithTimeout(liveFileUrl, { cache: 'no-cache' }, LIVE_FETCH_TIMEOUT_MS);
            const live = resp.ok ? await resp.json() : null;
            if (!live || !live.metadata || !Array.isArray(live.validators) || !live.validators.length || !Array.isArray(live.pool_definitions) || !(liveTime(live) > liveTime(mine))) return;
            const E = Number(live.metadata.epoch);
            const turned = E !== Number(latestEpochNumber);
            // (a page opened in the minutes between the two files waits for the ended epoch)
            if (turned || (!epochMap.has(E - 1) && safeStorage.getItem(EPOCH_TURNED_KEY, 'session') !== String(E))) {
                if (await cvHistoryReady(E)) cvEpochTurned(E, away, turned);
                if (turned) return;
            }
            if (!away) await cvQuietMoment();
            cvApplyLive(live);
        } catch (_) {
            /* the next minute asks again */
        } finally {
            liveBusy = false;
        }
    }
    // Nobody is scrolling, pointing or typing, and no window is open. (A
    // pointer left on something with a note, or a marked piece of text,
    // counts for one minute.)
    function cvQuietMoment() {
        const from = Date.now();
        return new Promise(resolve => {
            const look = () => {
                const typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
                const busy = Date.now() - lastTouchAt < (typing ? 6000 : 1500) ||
                    document.querySelector('#stake-pool-dashboard dialog[open], .cv-subheader dialog[open]') ||
                    ((cvTipTarget || !(window.getSelection() || { isCollapsed: true }).isCollapsed) && Date.now() - from < 60000);
                if (!busy) resolve(); else setTimeout(look, 700);
            };
            look();
        });
    }
    function cvApplyLive(live) {
        const E = Number(live.metadata.epoch);
        if (E !== Number(latestEpochNumber)) return;
        const defs = live.pool_definitions;
        const other = latestPoolDefinitions.find(d => d.group === 'OTHER');
        if (other && !defs.some(d => d.group === 'OTHER')) defs.push(other);
        latestPoolDefinitions = signsAhead(defs);
        buildCanonicalKeyGroup(defs);
        invalidateGroupResolution();
        epochMap.set(E, live);
        const at = allEpochData.findIndex(d => d.metadata && Number(d.metadata.epoch) === E);
        if (at >= 0) allEpochData[at] = live;
        // The last point of every chart.
        const put = (rows, value) => {
            const last = rows.find(p => Number(p.epoch) === E);
            if (last) last.value = value; else rows.push({ epoch: E, value });
        };
        if (cvHistoric) {
            put(cvHistoric.overall, lamportsToSol(live.validators.reduce((s, v) => s + (v && v.totals ? (v.totals.total_active_lamports || 0) : 0), 0)));
            const now = aggregatePoolData(live.validators, defs);
            Object.keys(now).forEach(g => put(cvHistoric.byPool[g] || (cvHistoric.byPool[g] = []), lamportsToSol(now[g].total_active_lamports)));
            Object.keys(cvHistoric.byPool).forEach(g => { if (!now[g]) cvHistoric.byPool[g] = cvHistoric.byPool[g].filter(p => Number(p.epoch) !== E); });
        }
        // The open view shows the running epoch: it is drawn again. The main
        // view behind a page of a pool or a validator is drawn on the way back.
        const again = id => {
            const sel = document.getElementById(id);
            if (!sel || Number(sel.value) !== E) return;
            liveRedraw = true;
            sel.dispatchEvent(new Event('change'));
            liveRedraw = false;
            drawChartsOnScreen();
        };
        const held = document.activeElement;
        const behind = () => { if (mainRenderedEpoch === E) mainRenderedEpoch = -1; };
        if (cvVd) {
            behind();
            const open = cvVd;
            const row = cvFindLiveRow(open.vote);
            if (open.selectedEpoch === E && row && open.historyState !== 'loading') {
                loadValidatorShard(open.vote).then(shardRes => {
                    if (cvVd !== open) return;
                    cvVd = cvBuildModel(open.vote, row, shardRes.state === 'ok' ? shardRes : { state: open.historyState, data: null }, null);
                    cvVdRender();
                });
            }
        } else if (currentPoolGroup) {
            behind();
            again('pool-epoch-select');
        } else {
            again('epoch-select');
        }
        // (the link that had the focus of the keyboard has it again)
        if (held && !held.isConnected && held.getAttribute('href')) {
            const same = document.querySelector('#stake-pool-dashboard a[href="' + CSS.escape(held.getAttribute('href')) + '"]');
            if (same) same.focus({ preventScroll: true });
        }
        subheaderSyncEpoch();
        document.dispatchEvent(new CustomEvent('stakemap:fresh', { detail: { epoch: E, ts: live.metadata.timestamp_utc } }));
    }
    // The live file turns first. The history with the epoch that has ended, and
    // the manifest that names it, follow some minutes later: a page waits for
    // both, so the new epoch never stands next to a gap.
    const EPOCH_TURNED_KEY = 'stakemap:epoch-turned';
    async function cvHistoryReady(epoch) {
        const resp = await fetchWithMirror(MANIFEST_URL, { cache: 'no-cache' }, MANIFEST_TIMEOUT_MS);
        if (!resp.ok) return false;
        const text = await resp.text();
        const named = /history-(\d+)/.exec(JSON.parse(text).history_app_url || '');
        if (named && Number(named[1]) < epoch - 1) return false;
        // (the page that loads again reads this manifest, not an older copy)
        safeStorage.setItem(CACHE_PREFIX + MANIFEST_URL, '{"ts":' + Date.now() + ',"data":' + text + '}', 'session');
        return true;
    }
    function cvEpochTurned(epoch, away, turned) {
        const reload = () => { safeStorage.setItem(EPOCH_TURNED_KEY, String(epoch), 'session'); window.location.reload(); };
        if (away && safeStorage.getItem(EPOCH_TURNED_KEY, 'session') !== String(epoch)) { reload(); return; }
        if (document.getElementById('cv-epoch-turned')) return;
        const note = document.createElement('div');
        note.id = 'cv-epoch-turned';
        note.className = 'cv-epoch-turned';
        note.setAttribute('role', 'status');
        note.innerHTML = '<button type="button"><i class="fas fa-rotate" aria-hidden="true"></i>Epoch ' +
            (turned ? epoch + ' has begun' : (epoch - 1) + ' is complete') + ', show it</button>';
        note.firstChild.addEventListener('click', reload);
        document.getElementById('stake-pool-dashboard').appendChild(note);
    }
    function initFreshness() {
        ['pointerdown', 'pointermove', 'wheel', 'touchmove', 'keydown', 'scroll'].forEach(n => window.addEventListener(n, () => { lastTouchAt = Date.now(); floatSleep(false); }, { passive: true }));
        const back = () => {
            if (document.hidden) return;
            const away = Date.now() - lastSeenAt > LIVE_AWAY_MS;
            lastSeenAt = Date.now();
            if (Date.now() - lastTouchAt > 60 * 1000) floatSleep(true);
            subheaderSyncEpoch();
            cvFreshen(away);
        };
        document.addEventListener('visibilitychange', () => { if (document.hidden) lastSeenAt = Date.now(); else back(); });
        window.addEventListener('pageshow', (e) => { if (e.persisted) back(); });
        window.addEventListener('focus', back);
        window.addEventListener('online', back);
        // (a computer that slept: its timers stood still, the clock did not)
        setInterval(back, 20 * 1000);
    }

    let stalenessMonitorStarted = false;
    function initStalenessMonitor(manifest) {
        if (stalenessMonitorStarted) return;
        stalenessMonitorStarted = true;
        const statusUrl = dataApiUrl((manifest && manifest.status_url) || STATUS_URL_DEFAULT);
        checkDataStaleness(statusUrl);
        setInterval(function () { checkDataStaleness(statusUrl); }, STATUS_POLL_MS);
        initFreshness();
    }

    // ============================================
    // DATA LOADING
    // ============================================
    function updateLoaderProgress(percentage, text = "Loading data...") {
        const progressText = document.getElementById('loader-progress-text');
        const loaderText = document.querySelector('#sofzp-loader-overlay .loader-text');

        if (progressText) {
            progressText.textContent = `${Math.round(percentage)}%`;
        }
        if (loaderText) {
            const currentText = loaderText.childNodes[0]?.nodeValue || '';
            if (currentText.trim() !== text) {
                loaderText.childNodes[0].nodeValue = text + " ";
            }
        }
    }

    // ============================================
    // BLOCK E PHASE 3: AGGREGATED HISTORY SUPPORT
    // ============================================
    // Frontend reads stakepool-data/{cluster}/aggregated-history.json instead of
    // 130+ per-epoch files. Aggregated entries are converted to pseudo-snapshots
    // matching the {metadata, validators[], pool_definitions[]} shape so the rest
    // of the dashboard works unchanged. Full per-epoch JSON is lazy-loaded only
    // when user opens an old epoch on a pool detail page (validators table needs
    // real per-validator data).
    
    // In-session cache for lazy-loaded full epoch snapshots. Keyed by epoch number.
    // Saves bandwidth when user switches between previously-visited epochs.
    const fullEpochCache = new Map();
    // Only a few full past snapshots stay in memory (each is several MB of
    // JSON and far more once parsed). The one unused for the longest gives
    // its place back to the light entry built from the aggregated history
    // and is loaded again when somebody opens that epoch.
    const FULL_EPOCHS_KEPT = 3;
    const pseudoEpochStash = new Map();
    function trimFullEpochCache(justLoaded) {
        if (fullEpochCache.size <= FULL_EPOCHS_KEPT) return;
        // Never the epoch that was just loaded, nor one a view has selected.
        const keep = new Set([justLoaded]);
        ['epoch-select', 'pool-epoch-select', 'validator-epoch-select'].forEach((id) => {
            const sel = document.getElementById(id);
            if (sel && sel.value !== '') keep.add(Number(sel.value));
        });
        for (const epoch of Array.from(fullEpochCache.keys())) {
            if (fullEpochCache.size <= FULL_EPOCHS_KEPT) break;
            if (keep.has(epoch)) continue;
            fullEpochCache.delete(epoch);
            const pseudo = pseudoEpochStash.get(epoch);
            if (!pseudo) continue;
            epochMap.set(epoch, pseudo);
            const i = allEpochData.findIndex(d => d.metadata && d.metadata.epoch === epoch);
            if (i >= 0) allEpochData[i] = pseudo;
        }
    }
    
    // Convert one aggregated entry into a pseudo-snapshot matching the shape the
    // rest of the dashboard expects. Three independent invariants are preserved:
    //   1. Sum of validators[].totals.total_active_lamports == totals.active_lamports
    //   2. Sum of validators[].aggregations.by_group[name] == pool_stats[name]
    //   3. Number of validators[] entries with aggregations.by_group[name] == pool_stats[name].validator_count
    // Achieved by emitting one "totals carrier" validator with the epoch totals
    // and N pseudo-validators per pool group (each carrying 1/N of the pool's stake).
    const NO_TOTALS = { total_active_lamports: 0, total_activating_lamports: 0, total_deactivating_lamports: 0 };
    function synthesizeSnapshot(epochEntry) {
        const totals = epochEntry.totals || { active_lamports: 0, validator_count: 0 };
        const poolStats = epochEntry.pool_stats || {};
        const validators = [];
        
        // (1) Single "totals carrier" - feeds overallHistoricStake.
        // Has totals.total_active_lamports = epoch total, no by_group entries.
        validators.push({
            __pseudo: 'totals_carrier',
            totals: {
                total_active_lamports: totals.active_lamports || 0,
                total_activating_lamports: 0,
                total_deactivating_lamports: 0
            },
            aggregations: { by_group: [] }
        });
        
        // (2) Per-pool pseudo-validators. For each pool with N validators,
        // emit N entries each carrying 1/N of the pool's stake. Their totals
        // are zero so they don't affect overallHistoricStake.
        for (const groupName in poolStats) {
            const stats = poolStats[groupName];
            const n = Math.max(1, stats.validator_count | 0);
            const activeShare = Math.floor((stats.active_lamports || 0) / n);
            const activatingShare = Math.floor((stats.activating_lamports || 0) / n);
            const deactivatingShare = Math.floor((stats.deactivating_lamports || 0) / n);
            
            // One object fills all the n places of the pool: the entries are
            // equal and only read, and a full history would hold about a
            // million of them otherwise.
            const carrier = {
                __pseudo: 'pool_carrier',
                __pool_group: groupName,
                totals: NO_TOTALS,
                aggregations: {
                    by_group: [{
                        name: groupName,
                        active_lamports: activeShare,
                        activating_lamports: activatingShare,
                        deactivating_lamports: deactivatingShare,
                        taken_out_lamports: Math.floor((stats.taken_out_lamports || 0) / n)
                    }]
                }
            };
            for (let i = 0; i < n; i++) validators.push(carrier);
        }
        
        return {
            __aggregated: true,
            // Network figures of the epoch for the second chart of the main page.
            __net: {
                activating: Object.keys(poolStats).reduce((s, k) => s + (poolStats[k].activating_lamports || 0), 0),
                deactivating: Object.keys(poolStats).reduce((s, k) => s + (poolStats[k].deactivating_lamports || 0), 0),
                validators: totals.validator_count || 0
            },
            __snapshot_source_url: epochEntry.snapshot_source_url || '',
            __corrections_url: epochEntry.corrections_url || '',
            metadata: {
                epoch: epochEntry.epoch,
                timestamp_utc: epochEntry.snapshot_timestamp_utc,
                epoch_completed_percent: epochEntry.epoch_completed_percent,
                cluster_name: 'mainnet-beta'
            },
            pool_definitions: epochEntry.pool_definitions || [],
            validators: validators
        };
    }
    
    // ---------- the past of registry rows that were found late ----------
    // Some stake was recorded under another row before its own row joined the
    // registry. The data repository keeps the corrected past of such a row
    // in history-corrections/<ROW>.json. The aggregated history and the files
    // of the validators are built with it, the published snapshots stay as
    // they were recorded. So when the history names a row for an epoch and
    // the snapshot of that epoch does not know it, the stake of the row is
    // moved out of its old place here, before any view reads the snapshot.
    // An entry of the history can also point to one file with every
    // correction of its epoch (corrections_url).
    const CORRECTIONS_BASE_URL = MANIFEST_URL.replace(/stakepool-data\/.*$/, 'history-corrections/');
    const CORRECTIONS_TIMEOUT_MS = 15000;
    const correctionFiles = new Map();
    function loadCorrectionFile(url) {
        if (!correctionFiles.has(url)) {
            correctionFiles.set(url, fetchWithTimeout(url, { cache: 'default' }, CORRECTIONS_TIMEOUT_MS)
                .then((r) => {
                    if (!r.ok) throw new Error('status ' + r.status);
                    return r.json();
                })
                .catch((err) => {
                    // The next epoch asks again; this one is shown as it was recorded.
                    console.warn('[stake-dashboard] correction not loaded: ' + url + ' (' + (err && err.message) + ')');
                    correctionFiles.delete(url);
                    return null;
                }));
        }
        return correctionFiles.get(url);
    }
    // Moves the stake of one row inside a snapshot. byVote: vote account ->
    // [active, activating, deactivating, stake accounts].
    function moveStakeToRow(snapshot, row, from, after, byVote) {
        const defs = snapshot.pool_definitions;
        const at = defs.findIndex((d) => d.short_name === after);
        defs.splice(at < 0 ? defs.length : at + 1, 0, row);
        snapshot.validators.forEach((v) => {
            const move = v && v.info ? byVote[v.info.vote_pubkey] : null;
            const pools = v && v.aggregations ? v.aggregations.by_pool : null;
            if (!move || !Array.isArray(pools)) return;
            const source = pools.find((p) => p && p.name === from);
            // A move that does not fit what was recorded is left out.
            if (!source || source.active_lamports < move[0] || source.activating_lamports < move[1] ||
                source.deactivating_lamports < move[2] || source.count < move[3]) return;
            source.active_lamports -= move[0];
            source.activating_lamports -= move[1];
            source.deactivating_lamports -= move[2];
            source.count -= move[3];
            if (!source.count) pools.splice(pools.indexOf(source), 1);
            pools.push({
                name: row.short_name,
                count: move[3],
                active_lamports: move[0],
                activating_lamports: move[1],
                deactivating_lamports: move[2],
                authority_keys: row.public_key ? [row.public_key] : []
            });
            // The sums by group were made before the move; views count them from by_pool.
            delete v.aggregations.by_group;
        });
    }
    async function correctSnapshot(snapshot, epoch, historyEntry) {
        if (!snapshot || !Array.isArray(snapshot.pool_definitions) || !Array.isArray(snapshot.validators)) return;
        // (the small snapshots of the light path are written corrected)
        if (/\/app\/epochs\//.test(historyEntry.__snapshot_source_url || '')) return;
        const known = new Set(snapshot.pool_definitions.map((d) => d && d.short_name));
        const missing = (historyEntry.pool_definitions || []).filter((d) => d && d.short_name && !known.has(d.short_name));
        if (!missing.length) return;
        let parts;
        if (historyEntry.__corrections_url) {
            const all = await loadCorrectionFile(historyEntry.__corrections_url);
            parts = ((all && all.rows) || []).map((p) => ({ row: p.row, from: p.from, after: p.after, byVote: p.stake }));
        } else {
            const files = await Promise.all(missing.map((d) =>
                loadCorrectionFile(CORRECTIONS_BASE_URL + encodeURIComponent(d.short_name) + '.json')));
            parts = files.filter(Boolean).map((f) => ({ row: f.row, from: f.from, after: f.after, byVote: (f.epochs || {})[String(epoch)] }));
        }
        parts.forEach((p) => {
            if (p.row && p.byVote && !known.has(p.row.short_name)) moveStakeToRow(snapshot, p.row, p.from, p.after, p.byVote);
        });
    }

    // Lazy-load the full per-epoch snapshot for a given epoch. Used when user
    // opens an old epoch on a pool detail page - the validators table needs real
    // per-validator stake data which pseudo-snapshots cannot provide.
    // Returns the full snapshot or null on failure.
    async function loadEpochFull(epoch) {
        // Check in-session cache first
        if (fullEpochCache.has(epoch)) {
            // A hit moves the epoch to the "recently used" end.
            const hit = fullEpochCache.get(epoch);
            fullEpochCache.delete(epoch);
            fullEpochCache.set(epoch, hit);
            return hit;
        }
        
        // Get source URL from epochMap pseudo-entry
        const epochData = epochMap.get(epoch);
        if (!epochData) {
            console.error(`No epoch entry found for ${epoch}`);
            return null;
        }
        
        // If already a full snapshot (not pseudo), return as-is
        if (!epochData.__aggregated) {
            return epochData;
        }
        
        const sourceUrl = epochData.__snapshot_source_url;
        if (!sourceUrl) {
            console.error(`No snapshot_source_url for epoch ${epoch}`);
            return null;
        }
        
        try {
            console.log('[stake-dashboard] Loading full snapshot for epoch ' + epoch);
            const response = await fetchWithMirror(sourceUrl, { cache: "default" });
            if (!response.ok) {
                throw new Error(`Failed to load full snapshot: ${response.status}`);
            }
            const fullData = await response.json();
            await correctSnapshot(fullData, epoch, epochData);
            fullEpochCache.set(epoch, fullData);
            pseudoEpochStash.set(epoch, epochData);
            // Also replace pseudo entry in epochMap so future reads hit full data
            epochMap.set(epoch, fullData);
            // Update allEpochData index too
            const idx = allEpochData.findIndex(d => d.metadata && d.metadata.epoch === epoch);
            if (idx >= 0) allEpochData[idx] = fullData;
            trimFullEpochCache(epoch);
            return fullData;
        } catch (err) {
            console.error(`Lazy load failed for epoch ${epoch}:`, err);
            return null;
        }
    }
    
    // Show/hide a small loader overlay for lazy snapshot loads.
    // Targets the pool detail content area to avoid covering the whole page.
    // (several loads can run at once - a newer choice while an older one is
    // still loading - so the loader counts them and leaves with the last)
    let epochLoaderDepth = 0;
    function showEpochLoader(message = 'Loading epoch data...') {
        epochLoaderDepth++;
        let loader = document.getElementById('pool-epoch-loader');
        if (!loader) {
            loader = document.createElement('div');
            loader.id = 'pool-epoch-loader';
            loader.className = 'pool-epoch-loader';
            loader.innerHTML = `
                <div class="pool-epoch-loader-inner">
                    <i class="fas fa-spinner fa-spin"></i>
                    <span class="pool-epoch-loader-text"></span>
                </div>
            `;
            document.body.appendChild(loader);
        }
        loader.querySelector('.pool-epoch-loader-text').textContent = message;
        loader.style.display = 'flex';
    }
    
    function hideEpochLoader() {
        epochLoaderDepth = Math.max(0, epochLoaderDepth - 1);
        if (epochLoaderDepth > 0) return;
        const loader = document.getElementById('pool-epoch-loader');
        if (loader) loader.style.display = 'none';
    }
    
    // Phase 3: the latest snapshot is served from the R2 live endpoint first
    // (fresher, off-git, updated every published run), with a silent fallback
    // to the GitHub file from the manifest. ANY live failure - network error,
    // timeout, non-200, malformed body - falls back; only a failure of BOTH
    // sources propagates to the caller.
    async function fetchLatestSnapshot(manifest) {
        const liveUrl = dataApiUrl(manifest.live_data_url || LIVE_DATA_URL_DEFAULT);
        validatorsBaseUrl = liveUrl.replace(/[^/]*$/, 'validators/');
        const githubUrl = manifest.latest_data_url;
        try {
            const live = await fetchJsonWithCache(liveUrl, 'live', LIVE_FETCH_TIMEOUT_MS);
            if (live && live.metadata && Array.isArray(live.validators) && live.validators.length > 0) {
                console.log('[stake-dashboard] latest snapshot source: R2 live');
                return live;
            }
            console.warn('[stake-dashboard] live.json looks malformed, falling back to GitHub');
        } catch (liveErr) {
            console.warn('[stake-dashboard] live.json unavailable, falling back to GitHub:', liveErr && liveErr.message);
        }
        const fromGithub = await fetchJsonWithCache(githubUrl, 'latest');
        console.log('[stake-dashboard] latest snapshot source: GitHub');
        return fromGithub;
    }

    // ---------- the light files (v3.3.0) ----------
    // For this page the server also writes the live snapshot with only the
    // fields the page reads (live_app_url), the history of all groups in
    // columns (history_app_url; its name changes with its content, so a
    // browser keeps it for good) and every past epoch as a small corrected
    // snapshot (the column "snapshots"). Together about 0.4 MB instead of
    // 3 MB, and no pretend snapshots have to be made on every visit. When
    // the manifest has no such addresses or one of the two files cannot be
    // read, the documented files are taken as before.
    const LIGHT_BEHIND_MAX_MS = 20 * 60 * 1000;
    let appHistory = null;
    function lightEpoch(h, i, defsByGroup) {
        const epoch = h.epochs[i];
        const at = (g, key) => ((h.groups[g][key] || [])[i] || 0);
        const names = Object.keys(h.groups);
        const sum = key => names.reduce((s, g) => s + at(g, key), 0);
        let validators = null;
        let defs = null;
        return {
            __aggregated: true,
            __net: { activating: sum('activating'), deactivating: sum('deactivating'), validators: h.validators[i] || 0 },
            __snapshot_source_url: (h.snapshots || [])[i] || '',
            __corrections_url: '',
            metadata: { epoch, timestamp_utc: h.ts[i], epoch_completed_percent: (h.completed || [])[i], cluster_name: 'mainnet-beta' },
            // Made only when something asks for them (the numbers of an epoch
            // whose snapshot cannot be loaded, the epochs of a pool page).
            get pool_definitions() {
                if (!defs) {
                    defs = [];
                    defsByGroup.forEach((rows, g) => {
                        const range = (h.defined || {})[g];
                        if (range ? (epoch >= range[0] && epoch <= range[1]) : (h.groups[g] && at(g, 'active') > 0)) defs.push(...rows);
                    });
                }
                return defs;
            },
            get validators() {
                if (!validators) {
                    const stats = {};
                    names.forEach(g => {
                        const row = { active_lamports: at(g, 'active'), activating_lamports: at(g, 'activating'), deactivating_lamports: at(g, 'deactivating'), taken_out_lamports: at(g, 'taken_out'), validator_count: at(g, 'validators') };
                        if (row.active_lamports || row.activating_lamports || row.deactivating_lamports || row.validator_count) stats[g] = row;
                    });
                    validators = synthesizeSnapshot({ epoch, totals: { active_lamports: h.total_active[i], validator_count: h.validators[i] }, pool_stats: stats }).validators;
                }
                return validators;
            }
        };
    }
    // The past of one group from the columns: only the epochs in which it held something.
    function appSeries(h, group) {
        const c = h.groups[group];
        const out = [];
        if (c) h.epochs.forEach((epoch, i) => {
            const row = { epoch, active_lamports: c.active[i] || 0, activating_lamports: (c.activating || [])[i] || 0,
                deactivating_lamports: (c.deactivating || [])[i] || 0, taken_out_lamports: (c.taken_out || [])[i] || 0, validator_count: (c.validators || [])[i] || 0 };
            if (row.active_lamports || row.activating_lamports || row.deactivating_lamports || row.validator_count) out.push(row);
        });
        return out;
    }
    async function tryFetchFromApp(manifest, logos) {
        if (!manifest.live_app_url || !manifest.history_app_url) return null;
        poolsFileUrl = dataApiUrl(manifest.live_app_url).replace(/[^/]*$/, 'pools.json');
        updateLoaderProgress(15, 'Loading stake data...');
        const [h, latestData, status] = await Promise.all([
            fetchJsonWithCache(dataApiUrl(manifest.history_app_url), 'history (columns)'),
            fetchJsonWithCache(dataApiUrl(manifest.live_app_url), 'live (light)', LIVE_FETCH_TIMEOUT_MS),
            Promise.race([firstStatus, new Promise(resolve => setTimeout(resolve, 4000, null))]),
            Promise.race([logos, new Promise(resolve => setTimeout(resolve, 1500))]),
            Promise.race([cvIdleLoad(), new Promise(resolve => setTimeout(resolve, 1500))])
        ]);
        const n = h && Array.isArray(h.epochs) ? h.epochs.length : 0;
        const whole = n > 0 && h.groups && Array.isArray(h.ts) && h.ts.length === n && Array.isArray(h.total_active) && h.total_active.length === n &&
            Array.isArray(h.validators) && h.validators.length === n && Object.keys(h.groups).every(g => Array.isArray(h.groups[g].active) && h.groups[g].active.length === n);
        if (!whole || !latestData || !latestData.metadata || !Array.isArray(latestData.validators) || !latestData.validators.length) {
            throw new Error('a light file has another shape');
        }
        // The light copy is made after the documented file and can stop alone.
        const behind = Date.parse((status || {}).last_success_utc) - Date.parse(latestData.metadata.timestamp_utc);
        if (behind > LIGHT_BEHIND_MAX_MS) throw new Error('the light copy is ' + Math.round(behind / 60000) + ' minutes behind');
        updateLoaderProgress(75, 'Building the page...');
        validatorsBaseUrl = dataApiUrl(manifest.live_data_url || LIVE_DATA_URL_DEFAULT).replace(/[^/]*$/, 'validators/');
        buildCanonicalKeyGroup(latestData.pool_definitions);
        const defsByGroup = new Map();
        (latestData.pool_definitions || []).forEach(d => {
            if (!defsByGroup.has(d.group)) defsByGroup.set(d.group, []);
            defsByGroup.get(d.group).push(d);
        });
        const latest = latestData.metadata.epoch;
        const past = h.epochs.map((e, i) => i).filter(i => h.epochs[i] !== latest);
        const combined = past.map(i => lightEpoch(h, i, defsByGroup));
        combined.push(latestData);
        combined.sort((a, b) => a.metadata.epoch - b.metadata.epoch);

        const overall = past.map(i => ({ epoch: h.epochs[i], value: lamportsToSol(h.total_active[i]) }));
        overall.push({ epoch: latest, value: lamportsToSol(latestData.validators.reduce((s, v) => s + (v && v.totals ? (v.totals.total_active_lamports || 0) : 0), 0)) });
        overall.sort((a, b) => a.epoch - b.epoch);
        const byPool = {};
        Object.keys(h.groups).forEach(g => {
            const rows = appSeries(h, g).filter(r => r.epoch !== latest).map(r => ({ epoch: r.epoch, value: lamportsToSol(r.active_lamports) }));
            if (rows.length) byPool[g] = rows;
        });
        const now = aggregatePoolData(latestData.validators, latestData.pool_definitions);
        for (const g in now) {
            if (!byPool[g]) byPool[g] = [];
            byPool[g].push({ epoch: latest, value: lamportsToSol(now[g].total_active_lamports) });
            byPool[g].sort((a, b) => a.epoch - b.epoch);
        }
        appHistory = { h, index: new Map(h.epochs.map((e, i) => [e, i])), latest };
        liveFileUrl = dataApiUrl(manifest.live_app_url);
        allEpochData = combined;
        epochMap = new Map(combined.map(d => [d.metadata.epoch, d]));
        latestEpochNumber = Math.max(...epochMap.keys());
        updateLoaderProgress(100, 'Done');
        return { latestData: epochMap.get(latestEpochNumber), historicData: { overall, byPool }, epochs: Array.from(epochMap.keys()).sort((a, b) => a - b) };
    }

    // Try to load via aggregated-history.json. Returns the {latestData, historicData, epochs}
    // shape on success, or null if aggregated path is unavailable (caller falls back to old path).
    async function tryFetchFromAggregated(manifest) {
        const aggregatedUrl = manifest.aggregated_history_url;
        const latestUrl = manifest.latest_data_url;
        
        if (!aggregatedUrl || !latestUrl) {
            return null; // Old manifest - caller falls back to historic_data_urls
        }
        
        updateLoaderProgress(10, "Loading aggregated history...");
        
        console.log('[stake-dashboard] Loading aggregated history and latest snapshot in parallel');
        // Load aggregated and latest in parallel. Both go through the
        // sessionStorage cache so re-entering the dashboard from the site
        // within the cache TTL renders nearly instantly.
        let aggregated, latestData;
        try {
            const [aggResult, latestResult] = await Promise.all([
                fetchJsonWithCache(aggregatedUrl, 'aggregated'),
                fetchLatestSnapshot(manifest)
            ]);
            aggregated = aggResult;
            latestData = latestResult;
        } catch (err) {
            // Aggregated history fetch failure is recoverable - caller
            // falls back to historic_data_urls. Latest fetch failure is not
            // recoverable, but caller's outer try/catch handles it.
            if (err && err.message && err.message.indexOf('aggregated') >= 0) {
                console.warn('Aggregated history fetch failed, will fall back to per-epoch URLs');
                return null;
            }
            throw err;
        }
        
        updateLoaderProgress(50, "Processing aggregated data...");
        
        if (!aggregated.epochs || !Array.isArray(aggregated.epochs)) {
            console.warn('Aggregated history has invalid structure, falling back');
            return null;
        }
        
        updateLoaderProgress(75, "Building dashboard...");
        
        // Convert each aggregated entry to pseudo-snapshot
        const pseudoSnapshots = aggregated.epochs.map(synthesizeSnapshot);
        
        // Combine with the latest full snapshot. If the latest epoch is already
        // present in aggregated (recently finalized), prefer the full snapshot.
        const latestEpoch = latestData.metadata.epoch;
        const combined = pseudoSnapshots.filter(p => p.metadata.epoch !== latestEpoch);
        combined.push(latestData);
        combined.sort((a, b) => a.metadata.epoch - b.metadata.epoch);
        
        const epochMapLocal = new Map(combined.map(d => [d.metadata.epoch, d]));
        const epochs = Array.from(epochMapLocal.keys()).sort((a, b) => a - b);
        const latest = epochs[epochs.length - 1];

        // The historic series is built before latestPoolDefinitions is assigned
        // further down the init path, so the canonical key map has to be seeded
        // here or every past epoch would be aggregated with raw group names.
        buildCanonicalKeyGroup(latestData.pool_definitions);
        
        // Build historic series. aggregatePoolData and the .totals reduction
        // both work correctly on pseudo-snapshots by design.
        const historicDataByPool = {};
        const overallHistoricStake = [];
        
        combined.forEach(data => {
            const epoch = data.metadata.epoch;
            const totalEpochStake = data.validators.reduce((sum, v) =>
                sum + (v && v.totals ? (v.totals.total_active_lamports || 0) : 0), 0);
            overallHistoricStake.push({
                epoch,
                value: lamportsToSol(totalEpochStake)
            });
            
            const aggregatedForEpoch = aggregatePoolData(data.validators, data.pool_definitions);
            for (const groupName in aggregatedForEpoch) {
                if (!historicDataByPool[groupName]) {
                    historicDataByPool[groupName] = [];
                }
                historicDataByPool[groupName].push({
                    epoch,
                    value: lamportsToSol(aggregatedForEpoch[groupName].total_active_lamports)
                });
            }
        });
        
        allEpochData = combined;
        epochMap = epochMapLocal;
        latestEpochNumber = latest;
        
        updateLoaderProgress(100, "Done");
        
        return {
            latestData: epochMap.get(latestEpochNumber),
            historicData: {
                overall: overallHistoricStake,
                byPool: historicDataByPool
            },
            epochs
        };
    }
    
    async function fetchAllFromManifest() {
        try {
            console.log('[stake-dashboard] Fetching manifest from: ' + MANIFEST_URL);
            const manifest = await fetchJsonWithCache(MANIFEST_URL, 'manifest', MANIFEST_TIMEOUT_MS);
            cvSetEventsUrl(manifest);
            cvSetProgramsUrl(manifest);
            cvSetCardsUrl(manifest);
            cvSetAlertsUrl(manifest);
            cvSetYieldsUrl(manifest);
            cvSetYearUrl(manifest);
            const logos = Promise.all([loadOwnLogos(manifest), cvLoadHeadline(manifest)]);

            // Phase 3: start the staleness monitor as soon as the manifest is
            // known (it may carry a custom status_url).
            initStalenessMonitor(manifest);

            try {
                const light = await tryFetchFromApp(manifest, logos);
                if (light) return light;
            } catch (appErr) {
                appHistory = null;
                console.warn('[stake-dashboard] light files not used, taking the documented ones:', appErr && appErr.message);
            }

            // Block E Phase 3: try aggregated path first. Returns null if manifest
            // doesn't have aggregated_history_url (legacy) or fetch failed - then
            // we fall through to the legacy historic_data_urls path below.
            try {
                const aggregatedResult = await tryFetchFromAggregated(manifest);
                if (aggregatedResult) {
                    return aggregatedResult;
                }
            } catch (aggErr) {
                console.warn('Aggregated path errored, falling back to legacy:', aggErr);
            }

            const urls = manifest.historic_data_urls || [];
            if (urls.length === 0) {
                throw new Error('No historic data URLs found in manifest.');
            }

            let loadedCount = 0;
            const totalToLoad = urls.length;
            updateLoaderProgress(0);

            const fetches = urls.map(url =>
                fetchWithTimeout(url, { cache: "default" })
                .then(res => {
                    if (!res.ok) return null;
                    loadedCount++;
                    updateLoaderProgress((loadedCount / totalToLoad) * 100);
                    return res.json();
                })
                .catch(() => null)
            );

            const results = await Promise.allSettled(fetches);
            updateLoaderProgress(100, "Processing data...");

            const valid = results
                .filter(r => r.status === 'fulfilled' && r.value)
                .map(r => r.value)
                .sort((a, b) => a.metadata.epoch - b.metadata.epoch);
                
            if (valid.length === 0) {
                throw new Error('No valid historic data could be fetched from manifest URLs.');
            }

            const epochMapLocal = new Map(valid.map(d => [d.metadata.epoch, d]));
            const epochs = Array.from(epochMapLocal.keys()).sort((a, b) => a - b);
            const latest = epochs[epochs.length - 1];

            // Same reason as in the aggregated path: seed the canonical key map
            // from the newest snapshot before aggregating any past epoch.
            buildCanonicalKeyGroup((epochMapLocal.get(latest) || {}).pool_definitions);

            const historicDataByPool = {};
            const overallHistoricStake = [];
            
            valid.forEach(data => {
                const epoch = data.metadata.epoch;
                const totalEpochStake = data.validators.reduce((sum, v) => 
                    sum + (v && v.totals ? (v.totals.total_active_lamports || 0) : 0), 0
                );
                overallHistoricStake.push({ 
                    epoch, 
                    value: lamportsToSol(totalEpochStake) 
                });
                
                const aggregatedForEpoch = aggregatePoolData(data.validators, data.pool_definitions);
                for (const groupName in aggregatedForEpoch) {
                    if (!historicDataByPool[groupName]) {
                        historicDataByPool[groupName] = [];
                    }
                    historicDataByPool[groupName].push({ 
                        epoch, 
                        value: lamportsToSol(aggregatedForEpoch[groupName].total_active_lamports) 
                    });
                }
            });

            allEpochData = valid;
            epochMap = epochMapLocal;
            latestEpochNumber = latest;

            return { 
                latestData: epochMap.get(latestEpochNumber), 
                historicData: { 
                    overall: overallHistoricStake, 
                    byPool: historicDataByPool 
                }, 
                epochs 
            };
        } catch (error) {
            console.error("Critical error fetching manifest data, falling back:", error);
            
            // Even on the catastrophic fallback path the staleness monitor is
            // useful: a red banner over epoch-820 data is exactly the honest
            // picture. Defaults are used since the manifest is unavailable.
            initStalenessMonitor(null);

            try {
                console.log('[stake-dashboard] Trying fallback URL: ' + FALLBACK_JSON_URL);
                const response = await fetchWithTimeout(FALLBACK_JSON_URL, { cache: "default" });
                if (!response.ok) {
                    throw new Error(`Fallback fetch failed: ${response.status}`);
                }
                const latestData = await response.json();
                
                allEpochData = [latestData];
                epochMap = new Map([[latestData.metadata.epoch, latestData]]);
                latestEpochNumber = latestData.metadata.epoch;

                buildCanonicalKeyGroup(latestData.pool_definitions);

                const totalEpochStake = latestData.validators.reduce((sum, v) => 
                    sum + (v && v.totals ? (v.totals.total_active_lamports || 0) : 0), 0
                );
                const overallHistoricStake = [{ 
                    epoch: latestData.metadata.epoch, 
                    value: lamportsToSol(totalEpochStake) 
                }];
                
                const aggregatedForEpoch = aggregatePoolData(latestData.validators, latestData.pool_definitions);
                const historicDataByPool = {};
                for (const groupName in aggregatedForEpoch) {
                    historicDataByPool[groupName] = [{ 
                        epoch: latestData.metadata.epoch, 
                        value: lamportsToSol(aggregatedForEpoch[groupName].total_active_lamports) 
                    }];
                }
                
                return { 
                    latestData, 
                    historicData: { 
                        overall: overallHistoricStake, 
                        byPool: historicDataByPool 
                    }, 
                    epochs: [latestData.metadata.epoch] 
                };
            } catch (fallbackError) {
                console.error("Fallback fetch also failed:", fallbackError);
                return null;
            }
        }
    }

    // ============================================
    // TAB SWITCHING
    // ============================================
    function buildCategoryOrderFrom(defs) {
        const ord = [];
        const seen = new Set();
        (defs || []).forEach(def => {
            if (def.category && !seen.has(def.category)) { 
                seen.add(def.category); 
                ord.push(def.category); 
            }
        });
        return ord.filter(c => c !== 'OTHER');
    }
    
    // The sort bar of the Pools tab (its default state is also in the page markup).
    function setActiveSortButton(mode) {
        const bar = document.getElementById('sorting-bar');
        if (!bar) return;
        const item = (key, icon, label) => ({ attr: ' data-sort="' + key + '"', icon, label, active: mode === key, dir: key !== 'category' });
        sortBarRender(bar, [item('category', 'fa-folder-tree', 'Category'), item('stake', 'fa-coins', 'Stake'),
            item('validators', 'fa-user-check', 'Validators'), item('activating', 'fa-arrow-trend-up', 'Activating'),
            item('deactivating', 'fa-arrow-trend-down', 'Deactivating'), item('change', 'fa-arrows-up-down', 'Change')], currentSortAsc ? 'asc' : 'desc');
    }
    
    // Maps tab id to its label as shown in breadcrumbs.
    const tabToBreadcrumb = {
        'pools': 'Pools',
        'validators': 'Validators', 
        'timeline': 'Timeline',
        'docs': 'Documentation'
    };
    
	function activateTab(targetTab, opts) {
		requestAnimationFrame(() => subheaderShowTab(targetTab));
		document.querySelectorAll('.sp-tab-link').forEach(item => {
			item.classList.remove('active');
			item.removeAttribute('aria-current');
		});
		document.querySelectorAll('.sp-tab-content').forEach(item => 
			item.classList.remove('active')
		);
		
		const link = document.querySelector(`.sp-tab-link[data-tab="${targetTab}"]`);
		const content = document.getElementById(`tab-content-${targetTab}`);
		
		if (link && content) { 
			link.classList.add('active'); 
			link.setAttribute('aria-current', 'page');
			content.classList.add('active'); 
		}
		
		// A card rendered while its tab is hidden has no size, so the check of
		// one-line descriptions runs again when the Pools tab comes on screen.
		if (targetTab === 'pools') {
			// Use rAF so the browser has applied the display change before measuring
			requestAnimationFrame(() => {
				const poolsContainer = document.getElementById('groups-grid-container');
				if (poolsContainer) markShortDescriptions(poolsContainer);
			});
		}
		
		const breadcrumbSection = document.getElementById('breadcrumb-section');
		if (breadcrumbSection) {
			breadcrumbSection.textContent = tabToBreadcrumb[targetTab] || 'Pools';
			breadcrumbSection.dataset.tab = targetTab;
		}
		
		if (targetTab !== 'validators' && searchQuery) {
			window.clearValidatorSearch();
		}
		
		const epochSel = document.getElementById('epoch-select');
		let epochForUrl = null;
		if (epochSel && epochSel.value) {
			epochForUrl = (Number(epochSel.value) === Number(latestEpochNumber)) ? 'latest' : epochSel.value;
		}
	
		setUrlState({ 
			tab: targetTab, 
			sort: targetTab === 'pools' ? currentSortMode : null, 
			epoch: epochForUrl,
        	search: searchQuery || null 
		});
		
		if (targetTab === 'timeline') requestAnimationFrame(cvNetTimeline);
		if (targetTab === 'pools') {
			requestAnimationFrame(() => drawAllChartsNow());
			setTimeout(drawAllChartsNow, 0);
		}
		
        const tabsNav = document.querySelector('.sp-tabs-nav');
        if (tabsNav && opts && opts.scroll) {
            tabsNav.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
	}

    // ============================================
    // ============================================
    // Draws the charts of the main view that need it: a new chart, or one
    // whose width has changed. A resize that keeps the width (a phone hiding
    // its address bar), a second call in a row and a chart that is out of
    // sight and already waiting draw nothing.
    function drawAllChartsNow() {
        chartsToRedraw.forEach(chart => {
            const container = document.getElementById(chart.id);
            if (!container) return;
            const width = container.clientWidth;
            if (width > 0 ? width === container.__cvDrawnWidth : !!container.__cvWait) return;
            if (chart.lazy && nearWatch && !container.__cvNear) {
                container.__cvChartEntry = chart;
                nearWatch.observe(container);
                return;
            }
            renderInteractiveChart(container, chart.data, chart.title, chart.highlightEpoch ?? null, chart.opts || null);
        });
    }
    // (a view that is drawn again in its place has the charts on screen at once)
    function drawChartsOnScreen() {
        chartsToRedraw.forEach(chart => {
            const box = document.getElementById(chart.id);
            const r = box && !box.__cvDrawnWidth && box.getBoundingClientRect();
            if (r && r.width && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth) box.__cvNear = true;
        });
        drawAllChartsNow();
    }
    // The chart of a pool card is drawn when the card comes near the screen,
    // also sideways in a row that pages: most cards of a long list never do.
    const nearWatch = ('IntersectionObserver' in window) ? new IntersectionObserver((entries) => entries.forEach((en) => {
        if (!en.isIntersecting) return;
        const box = en.target;
        const chart = box.__cvChartEntry;
        nearWatch.unobserve(box);
        box.__cvNear = true;
        box.__cvChartEntry = null;
        if (chart) renderInteractiveChart(box, chart.data, chart.title, chart.highlightEpoch ?? null, chart.opts || null);
    }), { rootMargin: '300px 0px', scrollMargin: '0px 400px' }) : null;
    
    const redrawAllChartsDebounced = debounce(drawAllChartsNow, 200);

    // ============================================
    // ============================================
    
    // Block E Phase 3: async wrapper that ensures full snapshot data is loaded
    // before switching the main dashboard view to a historic epoch. Pseudo
    // snapshots from aggregated-history.json are sufficient for building
    // historic series (sparklines, charts) but lack the per-validator detail
    // that the main view (pool cards, validators list, top stats) requires.
    // For latest epoch this is a no-op since latest is always full.
    // A choice of epoch can overtake the loading of an earlier one: only the
    // latest choice is drawn when its data is there (an answer that arrives
    // for an older choice is kept in the cache and not drawn).
    let mainEpochSeq = 0;
    async function switchToEpochWithLazyLoad(epochNum, historicData) {
        const numKey = Number(epochNum);
        const seq = ++mainEpochSeq;
        const entry = epochMap.get(numKey);
        if (entry && entry.__aggregated) {
            showEpochLoader(`Loading epoch ${numKey}...`);
            try {
                await loadEpochFull(numKey);
            } finally {
                hideEpochLoader();
            }
        }
        if (seq !== mainEpochSeq) return;
        switchToEpoch(epochNum, historicData);
    }

    function switchToEpoch(epochNum, historicData) {
        const data = epochMap.get(Number(epochNum));
        if (!data) return;
        mainRenderedEpoch = Number(epochNum);

        categoryOrder = buildCategoryOrderFrom(latestPoolDefinitions);

        chartsToRedraw = [];
        const isStale = Number(epochNum) !== Number(latestEpochNumber);
        const highlightEpoch = isStale ? Number(epochNum) : null;

        populateSummaryBlock(data, historicData ? historicData.overall : null, highlightEpoch, isStale);

        const minStakeSol = lamportsToSol(MIN_ACTIVE_STAKE);
        renderInfoNotes(minStakeSol, isStale, epochNum, latestEpochNumber);

        analyzeSearchQuery(searchQuery);
        initValidatorsData(data.validators, isStale, epochNum, data.pool_definitions, data.script_info);
        requestAnimationFrame(subheaderShowCurrentTab);

        const aggregatedPools = aggregatePoolData(data.validators, latestPoolDefinitions, data.pool_definitions);
        populateGroupsBlock(
            aggregatedPools, 
            historicData ? historicData.byPool : null, 
            currentSortMode, 
            categoryOrder, 
            highlightEpoch, 
            isStale, 
            epochNum
        );

        requestAnimationFrame(() => drawAllChartsNow());
        setTimeout(drawAllChartsNow, 0);
    }

    // ============================================
    // VALIDATOR PAGE (v2.4.0): ?validator=<vote>
    // ============================================
    // One validator across every pool it ever had. History comes from the
    // per-validator file on R2 (finalized epochs only); the current epoch
    // comes from the live snapshot already in memory. Past epochs never load
    // the full snapshots, so stepping through epochs is instant.
    const VALIDATOR_FILE_TIMEOUT_MS = 15000;
    const META_FIRST_EPOCH = 1042;      // commission, version, delinquency are recorded from here
    const CREDITS_FIRST_EPOCH = 1044;   // vote credits per epoch are recorded from here
    const DATASET_FIRST_EPOCH = 820;
    let validatorsBaseUrl = LIVE_DATA_URL_DEFAULT.replace(/[^/]*$/, 'validators/');
    // Epoch the main view was last rendered for: returning to it re-renders
    // only when the URL asks for a different epoch.
    let mainRenderedEpoch = null;
    // The pool page and the main view live inside main(); it registers them here.
    let cvShowPool = null;
    let cvShowMain = null;
    let cvMainScrollY = null;
    let cvVd = null;        // model of the open validator page
    let cvVdSeq = 0;        // drops answers that arrive for a page already left
    // The stakers block opens as a table; cards and bubbles are one click away and the choice is kept.
    const CV_VIEWS = ['table', 'cards', 'bubbles'];
    let cvSourcesView = CV_VIEWS.indexOf(safeStorage.getItem('validatorSourcesView')) >= 0 ? safeStorage.getItem('validatorSourcesView') : 'table';
    let cvSort = { key: 'active', dir: 'desc' };   // one order for the table and the cards
    let cvShowPastPools = safeStorage.getItem('validatorShowPastPools') === '1';
    let cvPoolFilter = null;    // pool picked in the donut (or CV_THIN_KEY for the pools under 1%)
    let cvCardOrder = null;     // { names, epoch }: the order the cards keep while only the epoch changes
    let cvBarKey = null;        // sort button lit in the bar right now (none while kept cards match no order)
    let cvIndexByVote = null;   // vote -> row of the validators index
    let validatorsListEpoch = NaN;   // epoch of the validators list on screen
    let cvNowNameMap = null;    // vote -> current name (validators index)
    let cvAuxChart = safeStorage.getItem('validatorAuxChart') === 'rank' ? 'rank' : 'accounts';
    let cvIndexData = null;     // the validators index once it has loaded
    let cvAliasMap = null;      // vote -> former names
    let validatorsSortAsc = false;
    let validatorsHasAge = false;
    let cvChartSeq = 0;
    let cvIndexPromise = null;
    let cvLiveRanks = null;
    let cvLiveRanksFor = null;
    const cvShardCache = new Map();

    function cvFetchJsonState(url) {
        return fetchWithTimeout(url, {}, VALIDATOR_FILE_TIMEOUT_MS).then(res => {
            if (res.status === 404) return { state: 'missing', data: null };
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.json().then(data => ({ state: 'ok', data }));
        });
    }
    // One history file per validator. The files opened last stay in memory
    // (a session can visit hundreds of validators); an older one is loaded
    // again on the next visit. A failed download is not kept.
    const SHARDS_KEPT = 16;
    function loadValidatorShard(vote) {
        if (cvShardCache.has(vote)) {
            const hit = cvShardCache.get(vote);
            cvShardCache.delete(vote);
            cvShardCache.set(vote, hit);
            return hit;
        }
        const p = cvFetchJsonState(validatorsBaseUrl + encodeURIComponent(vote) + '.json').catch(err => {
            console.warn('[stake-dashboard] validator history unavailable:', err && err.message);
            cvShardCache.delete(vote);
            return { state: 'error', data: null };
        });
        cvShardCache.set(vote, p);
        while (cvShardCache.size > SHARDS_KEPT) cvShardCache.delete(cvShardCache.keys().next().value);
        return p;
    }
    // Every validator seen since epoch 820 (active or gone). Loaded on demand.
    function loadValidatorsIndex() {
        if (!cvIndexPromise) {
            cvIndexPromise = cvFetchJsonState(validatorsBaseUrl + 'index.json')
                .then(r => {
                    const data = (r.state === 'ok' && r.data && Array.isArray(r.data.validators)) ? r.data : null;
                    if (data) {
                        cvIndexData = data;
                        cvAliasMap = new Map();
                        cvNowNameMap = new Map();
                        cvIndexByVote = new Map();
                        data.validators.forEach(row => {
                            cvIndexByVote.set(row.vote, row);
                            cvNowNameMap.set(row.vote, String(row.name || '').trim());
                            if (Array.isArray(row.aliases) && row.aliases.length) cvAliasMap.set(row.vote, row.aliases);
                        });
                    }
                    return data;
                })
                .catch(err => {
                    console.warn('[stake-dashboard] validators index unavailable:', err && err.message);
                    cvIndexPromise = null;
                    return null;
                });
        }
        return cvIndexPromise;
    }
    function cvLiveSnapshot() {
        const snap = epochMap.get(Number(latestEpochNumber));
        return snap && !snap.__aggregated && Array.isArray(snap.validators) ? snap : null;
    }
    function cvFindLiveRow(key) {
        const snap = cvLiveSnapshot();
        if (!snap) return null;
        return snap.validators.find(v => v.info && (v.info.vote_pubkey === key || v.info.identity_pubkey === key)) || null;
    }
    // Rank by active stake in the live snapshot (1 = largest), the same
    // measure as stake_rank in the history files.
    function cvLiveRank(vote) {
        const snap = cvLiveSnapshot();
        if (!snap) return null;
        if (cvLiveRanksFor !== snap) {
            cvLiveRanks = new Map();
            snap.validators.slice()
                .sort((a, b) => ((b.totals && b.totals.total_active_lamports) || 0) - ((a.totals && a.totals.total_active_lamports) || 0))
                .forEach((v, i) => { if (v.info) cvLiveRanks.set(v.info.vote_pubkey, i + 1); });
            cvLiveRanksFor = snap;
        }
        return cvLiveRanks.get(vote) || null;
    }
    // Compact meta of a history file -> the shape of validators[].meta, so
    // the same chips render for the live epoch and for past epochs.
    function cvMetaFromShard(m) {
        if (!m) return null;
        return {
            commission: m.commission,
            commission_bps: m.commission_bps,
            version: m.version,
            client: m.client,
            delinquent: m.delinquent,
            epoch_credits: typeof m.credits === 'number' ? m.credits : null,
            jito: m.jito ? {
                mev_commission_bps: typeof m.mev_bps === 'number' ? m.mev_bps : null,
                priority_fee_commission_bps: typeof m.pf_bps === 'number' ? m.pf_bps : null,
                running_jito: true,
                running_bam: m.bam === true
            } : null
        };
    }
    function cvBuildModel(vote, liveRow, shardRes, indexRow) {
        const shard = shardRes && shardRes.state === 'ok' ? shardRes.data : null;
        const snap = cvLiveSnapshot();
        const info = liveRow ? (liveRow.info || {}) : Object.assign({}, cvFindLoadedInfo(vote));
        // (one without stake keeps the logo, the site and the words of its last epoch)
        if (!liveRow && shard) ['icon_url', 'website', 'details'].forEach(k => { if (shard[k]) info[k] = shard[k]; });
        const epochs = [];
        if (shard && Array.isArray(shard.epochs)) {
            shard.epochs.forEach(e => {
                if (!e || typeof e.epoch !== 'number') return;
                const groups = Object.keys(e.groups || {}).map(name => {
                    const g = e.groups[name] || [];
                    // (a fourth number, when the history files carry it, is the
                    // number of stake accounts of the staker in that epoch)
                    return { name: nameRemap.get(name) || name, active: g[0] || 0, activating: g[1] || 0,
                        deactivating: g[2] || 0, count: typeof g[3] === 'number' ? g[3] : null, out: g[4] || 0, stay: g[5] || 0 };
                });
                epochs.push({
                    epoch: e.epoch, ts: e.ts || null, active: e.active || 0, activating: e.activating || 0,
                    deactivating: e.deactivating || 0, accounts: typeof e.accounts === 'number' ? e.accounts : null,
                    rank: typeof e.stake_rank === 'number' ? e.stake_rank : null, groups,
                    meta: cvMetaFromShard(e.meta), scriptInfo: { jito_metadata: { status: 'ok' } }, isLive: false
                });
            });
        }
        if (liveRow && snap) {
            const liveEpoch = Number(latestEpochNumber);
            const t = liveRow.totals || {};
            const liveEntry = {
                epoch: liveEpoch, ts: snap.metadata ? snap.metadata.timestamp_utc : null,
                active: t.total_active_lamports || 0, activating: t.total_activating_lamports || 0,
                deactivating: t.total_deactivating_lamports || 0,
                accounts: typeof t.total_stake_accounts === 'number' ? t.total_stake_accounts : null,
                rank: cvLiveRank(vote),
                groups: getResolvedGroups(liveRow, snap.pool_definitions).map(g => ({
                    name: g.name, active: g.active_lamports, activating: g.activating_lamports,
                    deactivating: g.deactivating_lamports, count: g.count || 0, out: g.taken_out_lamports || 0, stay: g.taken_out_staying_lamports || 0
                })),
                meta: liveRow.meta || null, scriptInfo: snap.script_info || null, isLive: true
            };
            const at = epochs.findIndex(e => e.epoch === liveEpoch);
            if (at >= 0) epochs[at] = liveEntry; else epochs.push(liveEntry);
        }
        epochs.sort((a, b) => a.epoch - b.epoch);
        // One colour per staker; those without a colour of their own get one in
        // the order they first appear in the history (by name inside an epoch):
        // later epochs only add.
        const poolColors = new Map();
        let free = 0;
        epochs.forEach(e => e.groups.slice().sort((a, b) => (a.name < b.name ? -1 : (a.name > b.name ? 1 : 0))).forEach(g => {
            if (g.name === 'OTHER' || poolColors.has(g.name) || !(g.active > 0 || g.activating > 0)) return;
            poolColors.set(g.name, STAKER_COLORS[g.name] || cvPaletteColor(free++));
        }));
        const rawName = String((liveRow ? info.name : (shard ? shard.name : (indexRow ? indexRow.name : ''))) || '').trim();
        const realName = hasRealName(rawName);
        const identity = String((liveRow ? info.identity_pubkey : (shard ? shard.identity : (indexRow ? indexRow.identity : ''))) || '');
        // Vote account age: the registry value travels in the live row, in the
        // history file and in the index; the first one present is the base.
        let age = null;
        const reg = snap && snap.script_info ? snap.script_info.validator_age_registry : null;
        const ageSrc = [liveRow ? liveRow.meta : null, shard, indexRow].find(s => s && typeof s.validator_age === 'number');
        if (ageSrc) {
            age = { value: ageSrc.validator_age, epoch: Number(ageSrc.validator_age_epoch),
                isMin: ageSrc.validator_age_is_min === true };
        }
        return {
            vote, identity, rawName, realName, nameFromHistory: !!(liveRow && info.name_from_history),
            displayName: realName ? rawName : shortenPubkey(rawName || vote),
            iconUrl: isValidHttpUrl(info.icon_url) ? info.icon_url : '',
            website: isValidHttpUrl(info.website) ? info.website : '',
            details: cleanText(info.details || '').trim(),
            nameChanges: shard && Array.isArray(shard.name_changes) ? shard.name_changes : [],
            identityChanges: shard && Array.isArray(shard.identity_changes) ? shard.identity_changes : [],
            isActive: !!liveRow,
            epochs,
            poolColors,
            lastEpoch: epochs.length ? epochs[epochs.length - 1].epoch : null,
            historyState: shard ? 'ok' : (shardRes ? shardRes.state : 'loading'),
            age,
            ageUnavailable: !age && !!liveRow && !!reg && reg.status !== 'ok',
            selectedEpoch: null
        };
    }
    // Did the validator vote in this finalized epoch? Credits where the files
    // have them (1044+), the delinquency flag for 1042-1043, presence with
    // stake before that.
    function cvVotedIn(entry) {
        if (entry.epoch >= CREDITS_FIRST_EPOCH && entry.meta && typeof entry.meta.epoch_credits === 'number') {
            return entry.meta.epoch_credits > 0;
        }
        if (entry.epoch >= META_FIRST_EPOCH && entry.meta) return entry.meta.delinquent === false;
        return true;
    }
    // Vote account age as of an epoch of the page: { value, isMin } or null.
    // Current epoch: registry value + 1 once the validator has credits in it.
    // Past epoch: the registry value minus the voted epochs after it.
    function cvAgeAt(m, entry) {
        if (!m.age || !entry || !isFinite(m.age.epoch)) return null;
        let value = m.age.value;
        if (entry.isLive) {
            if (entry.meta && entry.meta.epoch_credits > 0) value += 1;
        } else if (entry.epoch < m.age.epoch) {
            m.epochs.forEach(e => {
                if (!e.isLive && e.epoch > entry.epoch && e.epoch <= m.age.epoch && cvVotedIn(e)) value -= 1;
            });
        }
        return { value: Math.max(0, value), isMin: m.age.isMin };
    }
    function cvAgeNow(m) {
        if (!m.age || !m.epochs.length) return null;
        return cvAgeAt(m, m.epochs[m.epochs.length - 1]);
    }
    function cvAgeText(a) {
        return a ? (a.isMin ? '\u2265 ' : '') + formatNumber(a.value) : '';
    }

    // ---------- navigation ----------
    // A navigation writes the URL first and then renders what the URL says,
    // so Back and Forward (popstate) reuse the same renderer without adding
    // history entries.
    function validatorHref(vote, epoch) {
        const p = new URLSearchParams();
        p.set('validator', vote);
        const n = Number(epoch);
        if (epoch !== null && epoch !== undefined && epoch !== '' && isFinite(n) && n !== Number(latestEpochNumber)) {
            p.set('epoch', String(n));
        }
        return window.location.pathname + '?' + p.toString();
    }
    function poolHref(group, epoch, vote) {
        const p = new URLSearchParams();
        p.set('pool', group);
        const n = Number(epoch);
        if (isFinite(n) && n !== Number(latestEpochNumber)) p.set('epoch', String(n));
        if (vote) p.set('find', vote);
        return window.location.pathname + '?' + p.toString();
    }
    function cvRememberMainScroll() {
        const main = document.getElementById('main-dashboard-view');
        if (main && main.style.display !== 'none') cvMainScrollY = window.scrollY;
    }
    function cvRenderRoute(fresh) {
        // (a tooltip kept open by a click - a card, a bubble, a row - belongs
        // to the view that is being left)
        cvVdUnpinTip();
        const p = new URLSearchParams(window.location.search);
        const v = p.get('validator');
        if (v) { showValidatorDetail(v, fresh); return; }
        hideValidatorDetail();
        const pool = p.get('pool');
        if (pool && cvShowPool) { cvShowPool(pool, { history: true, fresh }); return; }
        if (cvShowMain) cvShowMain({ history: true });
        // (the island that is open on a narrow map stands in the address)
        if (poolsView === 'map' && (p.get('isle') || null) !== mapIsle) mapIsleShow(p.get('isle'));
    }
    function cvNavigate(href) {
        cvRememberMainScroll();
        window.history.pushState({}, '', href);
        cvRenderRoute(true);
    }
    // Links marked data-cv-nav are real links (new tab, copy link) that a
    // plain left click turns into an in-page navigation.
    document.addEventListener('click', (e) => {
        const a = e.target && e.target.closest ? e.target.closest('a[data-cv-nav]') : null;
        if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        const href = a.getAttribute('href');
        if (!href) return;
        e.preventDefault();
        if (window.hidePoolTooltip) window.hidePoolTooltip();
        cvNavigate(href);
    });
    // A click the page handles itself: the main button without a modifier
    // key. Any other click on a link is left to the browser (a new tab, a
    // new window, a download).
    function cvPlainClick(e) {
        return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
    }
    // The address of a tab of the main view with the epoch on screen: what
    // the browser opens for a tab link or for the way back in the bar.
    function tabHref(tab) {
        const p = new URLSearchParams();
        if (tab && tab !== URL_DEFAULTS.tab) p.set('tab', tab);
        if (tab === 'pools' && currentSortMode && currentSortMode !== URL_DEFAULTS.sort) p.set('sort', currentSortMode);
        const epoch = new URLSearchParams(window.location.search).get('epoch');
        if (epoch && epoch !== URL_DEFAULTS.epoch) p.set('epoch', epoch);
        const q = p.toString();
        return window.location.pathname + (q ? '?' + q : '');
    }
    // That address follows the epoch and the sort order, so a link gets it
    // at the moment the pointer or the focus comes to it.
    ['pointerover', 'pointerdown', 'focusin'].forEach((type) => {
        document.addEventListener(type, (e) => {
            const a = e.target && e.target.closest ? e.target.closest('a.sp-tab-link[data-tab], a.cv-sub-crumb[data-tab]') : null;
            if (!a) return;
            const href = tabHref(a.getAttribute('data-tab'));
            if (a.getAttribute('href') !== href) a.setAttribute('href', href);
        }, true);
    });

    // ---------- charts ----------
    function cvFormatSol(v) {
        if (v >= 1_000_000) return (v / 1_000_000).toFixed(2) + 'M';
        if (v >= 1_000) return (v / 1_000).toFixed(1) + 'K';
        return v.toFixed(v > 0 && v < 1 ? 2 : 0);
    }
    function cvEpochDate(ts) {
        if (!ts) return '';
        const d = new Date(ts);
        if (isNaN(d.getTime())) return '';
        return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' }).format(d);
    }
    // Chart over epochs. x follows the epoch number, so an epoch missing from
    // the history shows as a break in the line instead of a silent jump.
    // points: [{ epoch, ts, value }] ascending. opts: { height, grid,
    // zeroBreak, highlightEpoch, onPick, hill (the staker whose land it is) }.
    // Under it stand the smallest and the largest value with their epochs.
    function cvRenderEpochChart(container, points, opts) {
        if (!container) return;
        opts = opts || {};
        container.__cvChart = { points, opts };
        if (!points || points.length === 0) {
            container.innerHTML = '<div class="chart-no-data">No data</div>';
            return;
        }
        const width = container.clientWidth;
        if (width === 0) {
            if ('ResizeObserver' in window && !container.__cvChartRo) {
                const ro = new ResizeObserver(entries => {
                    if (entries[0] && entries[0].contentRect.width > 0) {
                        ro.disconnect();
                        container.__cvChartRo = null;
                        const c = container.__cvChart;
                        if (c) cvRenderEpochChart(container, c.points, c.opts);
                    }
                });
                container.__cvChartRo = ro;
                ro.observe(container);
            }
            return;
        }
        const H = opts.height || 90;
        const PAD = opts.grid ? 13 : 5;
        const fmt = cvFormatSol;
        const id = 'cv-chart-' + (++cvChartSeq);
        const e0 = points[0].epoch;
        const e1 = points[points.length - 1].epoch;
        const xOf = ep => (e1 === e0 ? width / 2 : ((ep - e0) / (e1 - e0)) * width);
        // Runs of consecutive epochs; a missing epoch starts a new run. With
        // zeroBreak the epochs without stake form runs of their own (drawn grey).
        const isZero = p => !!opts.zeroBreak && !(p.value >= lamportsToSol(MIN_ACTIVE_STAKE));
        const runs = [];
        points.forEach((p, i) => {
            if (i === 0 || p.epoch - points[i - 1].epoch > 1 || isZero(p) !== isZero(points[i - 1])) runs.push([]);
            runs[runs.length - 1].push(p);
        });
        const xy = (p, y) => xOf(p.epoch).toFixed(2) + ',' + y.toFixed(2);
        const linePath = run => 'M ' + run.map(p => xy(p, yUp(p))).join(' L ');
        const fillPath = run => 'M ' + xOf(run[0].epoch).toFixed(2) + ',' + H + ' L ' +
            run.map(p => xy(p, yUp(p))).join(' L ') + ' L ' + xOf(run[run.length - 1].epoch).toFixed(2) + ',' + H + ' Z';
        // Light horizontal grid: the top and bottom lines carry the largest
        // and the smallest value on the chart.
        const gridLine = (y, label) => '<line class="cv-grid-line" x1="0" x2="' + width + '" y1="' + y.toFixed(1) + '" y2="' + y.toFixed(1) + '"></line>' +
            '<text class="cv-grid-label" x="6" y="' + (y - 3).toFixed(1) + '">' + escapeHtml(label) + '</text>' +
            '<text class="cv-grid-label" x="' + (width - 6) + '" y="' + (y - 3).toFixed(1) + '" text-anchor="end">' + escapeHtml(label) + '</text>';
        const epochBtn = ep => '<button type="button" class="cv-chart-ep" data-cv-epoch="' + ep + '" data-cv-stay="1" data-cv-tip="Open epoch ' + ep + '">' + ep + '</button>';
        const stat = (label, valueText, ep) => '<span>' + label + ': <span class="value">' + valueText + '</span> ' + epochBtn(ep) + '</span>';
        const maxBy = (get) => points.reduce((a, p) => (get(p) > get(a) ? p : a), points[0]);
        let grid = '';
        let body = '';
        const vals = points.map(p => p.value);
        const maxV = Math.max.apply(null, vals);
        const least = scaleFrom(Math.min.apply(null, vals), maxV);
        const flat = scaleFlat(least, maxV);
        const minV = opts.hill && !flat ? hillFloor(least, maxV) : least;
        const frac = v => (flat ? 0.5 : (v - minV) / (maxV - minV));
        const yUp = p => H - PAD - frac(p.value) * (H - 2 * PAD);
        const defs = '<defs><linearGradient id="' + id + '-fill" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" stop-color="var(--sparkline-gradient-start)"/><stop offset="100%" stop-color="var(--sparkline-gradient-end)"/>' +
            '</linearGradient></defs>';
        if (opts.grid) {
            grid = flat ? gridLine(H / 2, fmt(minV))
                : gridLine(PAD, fmt(maxV)) + gridLine(H / 2, fmt((minV + maxV) / 2)) + gridLine(H - PAD, fmt(minV));
        }
        const held = points.some(p => !isZero(p)) ? points.filter(p => !isZero(p)) : points;
        const lowest = held.reduce((a, p) => (p.value < a.value ? p : a), held[0]);
        const highest = points.reduce((a, p) => (p.value > a.value ? p : a), points[0]);
        const stats = stat('Min', fmt(lowest.value), lowest.epoch) + stat('Max', fmt(highest.value), highest.epoch);
        runs.forEach(run => {
            if (isZero(run[0])) {
                if (run.length > 1) {
                    body += '<line class="cv-zero-run" x1="' + xOf(run[0].epoch).toFixed(2) + '" x2="' + xOf(run[run.length - 1].epoch).toFixed(2) +
                        '" y1="' + yUp(run[0]).toFixed(2) + '" y2="' + yUp(run[0]).toFixed(2) + '"></line>';
                }
                return;
            }
            if (run.length > 1) {
                body += '<path d="' + fillPath(run) + '" class="chart-path-fill" style="fill:url(#' + id + '-fill);"/>' +
                    '<path d="' + linePath(run) + '" class="chart-path-line"/>';
            } else {
                body += '<circle class="cv-chart-point" cx="' + xOf(run[0].epoch).toFixed(2) + '" cy="' + yUp(run[0]).toFixed(2) + '" r="2.5"/>';
            }
        });
        // Marker of the selected epoch (not on the last point: the line ends there anyway).
        const hi = opts.highlightEpoch;
        const marker = (hi !== null && hi !== undefined && Number(hi) !== e1)
            ? points.find(p => p.epoch === Number(hi)) || null : null;
        let marks = '';
        if (marker) {
            const mx = xOf(marker.epoch).toFixed(2);
            marks = '<line class="selected-epoch-line" x1="' + mx + '" x2="' + mx + '" y1="0" y2="' + H + '"></line>' +
                '<circle class="selected-epoch-dot" cx="' + mx + '" cy="' + yUp(marker).toFixed(2) + '" r="4.5"></circle>';
        }
        marks += '<line class="tracker-line-svg" x1="-999" x2="-999" y1="0" y2="' + H + '"></line>' +
            '<circle class="tracker-dot-svg" cx="-999" cy="-999" r="4.5"></circle>';
        container.style.display = 'block';
        container.innerHTML = '<div class="chart-tooltip"></div>' +
            '<svg viewBox="0 0 ' + width + ' ' + H + '" preserveAspectRatio="none" style="height:' + H + 'px;overflow:visible;' +
            (opts.onPick ? 'cursor:pointer;' : '') + '">' + defs + grid + body + marks + '</svg>' +
            (opts.stats === false ? '' : '<div class="chart-range-labels cv-chart-stats">' + stats + '</div>');
        container.classList.remove('is-hill');
        if (opts.hill && !cvPlain) landMini(container, points.map(p => ({ x: xOf(p.epoch), y: yUp(p), epoch: p.epoch, none: isZero(p) })), width, H, opts.hill, opts.layers);
        const svg = container.querySelector('svg');
        const tooltip = container.querySelector('.chart-tooltip');
        const line = svg.querySelector('.tracker-line-svg');
        const dot = svg.querySelector('.tracker-dot-svg');
        const nearest = (clientX) => {
            const rect = svg.getBoundingClientRect();
            const x = ((clientX - rect.left) / (rect.width || 1)) * width;
            let best = points[0];
            let bestD = Infinity;
            points.forEach(p => {
                const d = Math.abs(xOf(p.epoch) - x);
                if (d < bestD) { bestD = d; best = p; }
            });
            return best;
        };
        const show = (clientX) => {
            const p = nearest(clientX);
            const px = xOf(p.epoch);
            line.setAttribute('x1', px); line.setAttribute('x2', px);
            dot.setAttribute('cx', px); dot.setAttribute('cy', yUp(p));
            const date = cvEpochDate(p.ts);
            const head = '<span class="epoch">Epoch ' + p.epoch + '</span>' + (date ? ' <span class="cv-tip-date">' + escapeHtml(date) + '</span>' : '');
            tooltip.innerHTML = head + ': ' + formatNumber(p.value, p.value < 1000 ? 2 : 0) + ' SOL';
            const half = (tooltip.offsetWidth || 120) / 2 + 4;
            tooltip.style.left = Math.max(half, Math.min(width - half, px)) + 'px';
            tooltip.style.top = Math.max(8, yUp(p)) + 'px';
            tooltip.style.opacity = '1';
            line.style.opacity = '1';
            dot.style.opacity = '1';
        };
        const hide = () => {
            tooltip.style.opacity = '';
            tooltip.innerHTML = '';
            line.style.opacity = '';
            dot.style.opacity = '';
            line.setAttribute('x1', -999); line.setAttribute('x2', -999);
            dot.setAttribute('cx', -999);
        };
        svg.addEventListener('mousemove', e => show(e.clientX));
        svg.addEventListener('mouseleave', hide);
        svg.addEventListener('touchstart', e => { if (e.touches[0]) show(e.touches[0].clientX); }, { passive: true });
        svg.addEventListener('touchmove', e => { if (e.touches[0]) show(e.touches[0].clientX); }, { passive: true });
        if (opts.onPick) svg.addEventListener('click', e => opts.onPick(nearest(e.clientX).epoch));
    }
    function cvRedrawCharts() {
        const view = document.getElementById('validator-detail-view');
        if (!view || view.style.display === 'none') return;
        view.querySelectorAll('.interactive-chart-container').forEach(c => {
            if (c.__cvChart) cvRenderEpochChart(c, c.__cvChart.points, c.__cvChart.opts);
        });
        if (cvVd && cvVd.historyState === 'ok') cvVdLand(cvVd);
    }
    window.addEventListener('resize', debounce(cvRedrawCharts, 200));

    // ---------- view ----------
    function hideValidatorDetail() {
        cvVdSeq++;
        cvVd = null;
        const view = document.getElementById('validator-detail-view');
        if (view) view.style.display = 'none';
        const root = document.getElementById('stake-pool-dashboard');
        if (root) root.classList.remove('cv-is-notfound');
    }
    function cvVdShowView() {
        const main = document.getElementById('main-dashboard-view');
        const pool = document.getElementById('pool-detail-view');
        const view = document.getElementById('validator-detail-view');
        if (main) main.style.display = 'none';
        if (pool) pool.style.display = 'none';
        if (view) view.style.display = 'block';
        currentPoolGroup = null;
        const section = document.getElementById('breadcrumb-section');
        if (section) { section.textContent = 'Validators'; section.dataset.tab = 'validators'; }
        const sep = document.querySelector('.breadcrumb-detail-sep');
        const cur = document.getElementById('breadcrumb-current');
        if (sep) sep.style.display = 'inline';
        if (cur) cur.style.display = 'inline';
    }
    // Loading, not found and unavailable states replace the page blocks.
    function cvVdMessage(kind, key) {
        const view = document.getElementById('validator-detail-view');
        const box = document.getElementById('cv-vd-message');
        if (!view || !box) return;
        // ("not found" is a state of the whole page: its backdrop belongs to the root)
        const root = document.getElementById('stake-pool-dashboard');
        if (root) root.classList.toggle('cv-is-notfound', kind === 'notfound');
        if (!kind) { view.removeAttribute('data-state'); box.innerHTML = ''; return; }
        view.setAttribute('data-state', 'message');
        const back = '<a class="cv-vd-back" href="' + escapeHtml(window.location.pathname + '?tab=validators') +
            '" data-cv-main="1"><i class="fas fa-arrow-left" aria-hidden="true"></i>Validators list</a>';
        let title = 'Loading...';
        if (kind === 'loading') {
            box.innerHTML = '<div class="cv-vd-msg"><div class="cv-vd-spinner"></div><p>Loading validator...</p></div>';
        } else if (kind === 'notfound') {
            title = 'Not found';
            box.innerHTML = '<div class="cv-vd-msg is-plots"><div class="cv-vd-msg-card"><h2>Validator not found</h2>' +
                '<p>No validator with this vote account or identity key appears in the data since epoch ' + DATASET_FIRST_EPOCH + '.</p>' +
                '<p class="cv-vd-msg-key">' + escapeHtml(key || '') + '</p>' + back + '</div></div>';
        } else {
            title = 'Unavailable';
            box.innerHTML = '<div class="cv-vd-msg"><h2>Validator data is unavailable right now</h2>' +
                '<p>The history files did not respond. Please try again in a minute.</p>' + back + '</div>';
        }
        const cur = document.getElementById('breadcrumb-current');
        if (cur) cur.textContent = kind === 'loading' ? '' : title;
        subheaderSet('Validator', title, '<span class="cv-flow-logo is-icon"><i class="fas fa-user" aria-hidden="true"></i></span>', null, null);
    }
    function cvVdEpochFromUrl() {
        const raw = new URLSearchParams(window.location.search).get('epoch');
        const n = Number(raw);
        return raw !== null && raw !== '' && isFinite(n) ? n : null;
    }
    // The epoch is written only when it differs from the validator's own
    // latest epoch, so a plain ?validator=<vote> link always opens the newest data.
    function cvVdWriteUrl() {
        const m = cvVd;
        if (!m) return;
        const p = new URLSearchParams();
        p.set('validator', m.vote);
        if (m.selectedEpoch !== null && m.selectedEpoch !== m.lastEpoch) p.set('epoch', String(m.selectedEpoch));
        // (the address of a block keeps its anchor as long as the rest of the address stays)
        const query = '?' + p.toString();
        window.history.replaceState({}, '', window.location.pathname + query + (query === window.location.search ? window.location.hash : ''));
    }
    async function showValidatorDetail(key, fresh) {
        const seq = ++cvVdSeq;
        cvVd = null;
        cvTl = { filter: 'all', pick: null, shown: TL_FIRST };
        cvCardOrder = null;
        cvPoolFilter = null;
        cvVdShowView();
        if (fresh) window.scrollTo({ top: 0 });
        const liveRow = cvFindLiveRow(key);
        const wanted = cvVdEpochFromUrl();
        let vote = liveRow ? liveRow.info.vote_pubkey : key;
        let indexRow = null;
        let indexLoaded = false;
        if (liveRow) {
            // An identity key in the link is replaced with the vote account.
            if (vote !== key) window.history.replaceState({}, '', validatorHref(vote, wanted));
            if (wanted === null || wanted === Number(latestEpochNumber)) {
                // Header and the current epoch render at once; the history
                // joins when its file arrives.
                cvVd = cvBuildModel(vote, liveRow, null, null);
                cvVdRender();
            } else {
                cvVdMessage('loading');
            }
        } else {
            cvVdMessage('loading');
            const index = await loadValidatorsIndex();
            if (seq !== cvVdSeq) return;
            indexLoaded = !!index;
            indexRow = index ? (index.validators.find(r => r.vote === key || r.identity === key) || index.validators.find(r => cvFormerIds(r).includes(key)) || null) : null;
            if (indexLoaded && !indexRow) { cvVdMessage('notfound', key); return; }
            if (indexRow && indexRow.vote !== key) {
                vote = indexRow.vote;
                window.history.replaceState({}, '', validatorHref(vote, wanted));
            }
        }
        const shardRes = await loadValidatorShard(vote);
        if (seq !== cvVdSeq) return;
        if (shardRes.state === 'ok') {
            cvVd = cvBuildModel(vote, liveRow, shardRes, indexRow);
            cvVdRender();
            return;
        }
        if (!liveRow) {
            cvVdMessage(!indexLoaded && shardRes.state === 'missing' ? 'notfound' : 'unavailable', key);
            return;
        }
        // In the live data but without a history file: a validator new in this
        // epoch, or a failed download. The index tells the two apart.
        let state = 'error';
        const index = await loadValidatorsIndex();
        if (seq !== cvVdSeq) return;
        if (index && !index.validators.some(r => r.vote === vote)) state = 'new';
        cvVd = cvBuildModel(vote, liveRow, { state, data: null }, null);
        cvVdRender();
    }
    function cvVdRender() {
        const m = cvVd;
        if (!m) return;
        cvVdMessage(null);
        const sel = document.getElementById('validator-epoch-select');
        const list = m.epochs.map(e => e.epoch).sort((a, b) => b - a);
        sel.innerHTML = list.map(e => '<option value="' + e + '">Epoch ' + e +
            (e === Number(latestEpochNumber) ? ' (latest)' : '') + '</option>').join('');
        const wanted = cvVdEpochFromUrl();
        m.selectedEpoch = (wanted !== null && list.includes(wanted)) ? wanted : (list.length ? list[0] : null);
        if (m.selectedEpoch !== null) sel.value = String(m.selectedEpoch);
        cvVdWriteUrl();
        cvVdRenderStatic(m, sel);
        cvVdRenderEpoch();
    }
    // The name in the page header is a copy control of the same kind as the
    // ID and Vote keys next to it: it copies the validator's name, or the
    // full vote account when the validator has no name.
    function cvVdSetName(shown, realName, vote) {
        const h = document.getElementById('cv-vd-name');
        if (!h) return;
        const value = realName || vote || shown;
        h.removeAttribute('title');
        h.style.setProperty('--len', String(Math.max(6, ...String(shown).split(/\s+/).map(w => Array.from(w).length))));
        h.innerHTML = '<button type="button" class="cv-key cv-key-name" data-cv-copy="' + escapeHtml(value) + '"' +
            (realName ? '' : cvHoverTip(escapeHtml(value))) + ' aria-label="' + (realName ? 'Copy name' : 'Copy vote account') +
            '"><span class="cv-key-name-text">' + escapeHtml(shown) + '</span>' + COPY_ICONS + '</button>';
        const slot = document.getElementById('cv-vd-name-copy');
        if (slot) slot.innerHTML = '';
    }
    function cvVdMiniAvatarHtml(m) {
        if (m.iconUrl && !brokenImages.has(m.iconUrl)) {
            return '<span class="cv-flow-logo cv-vd-mini"><img src="' + escapeHtml(m.iconUrl) + '" alt=""></span>';
        }
        return '<span class="cv-flow-logo is-initials">' + escapeHtml(getInitials(m.displayName, m.identity)) + '</span>';
    }
    // Parts that do not depend on the selected epoch: who the validator is now.
    function cvVdRenderStatic(m, sel) {
        const $ = id => document.getElementById(id);
        $('cv-vd-avatar').innerHTML = cvVdAvatarHtml(m);
        cvVdSetName(m.displayName, m.realName ? m.rawName : '', m.vote);
        let status = '';
        if (!m.isActive && m.lastEpoch !== null) {
            status = '<span class="cv-vd-badge is-inactive" data-cv-tip="Last seen with stake in epoch ' + m.lastEpoch + '">' +
                '<i class="fas fa-power-off" aria-hidden="true"></i>Inactive since epoch ' + (m.lastEpoch + 1) + '</span>';
        } else if (m.historyState === 'new') {
            status = '<span class="cv-vd-badge is-new" data-cv-tip="First seen in the current epoch">' +
                '<i class="fas fa-seedling" aria-hidden="true"></i>New validator</span>';
        }
        $('cv-vd-status').innerHTML = status;
        $('cv-vd-keys').innerHTML = validatorKeyChipsHtml(m.identity, m.vote);
        cvVdSetProfile(m.website, m.details);
        const cur = $('breadcrumb-current');
        if (cur) cur.textContent = m.displayName;
        subheaderSet('Validator', m.displayName, cvVdMiniAvatarHtml(m), null, sel);
        const barImg = document.querySelector('#cv-subheader .cv-subheader-logo img');
        if (barImg) {
            barImg.addEventListener('error', () => {
                const slot = document.querySelector('#cv-subheader .cv-subheader-logo');
                // (an image replaced since then must not overwrite the newer logo)
                if (slot && cvVd === m && barImg.isConnected) {
                    slot.innerHTML = '<span class="cv-flow-logo is-initials">' + escapeHtml(getInitials(m.displayName, m.identity)) + '</span>';
                }
            });
        }
        const small = ' <small class="cv-vd-of">' + escapeHtml(m.displayName) + '</small>';
        $('cv-vd-sources-title').innerHTML = 'Stakers' + small;
        $('cv-vd-land-title').innerHTML = 'Stake over time' + small;
        $('cv-vd-changes-title').innerHTML = 'Timeline' + small;
        $('validator-detail-view').classList.toggle('is-inactive', !m.isActive);
    }
    // Value of a name_changes / identity_changes list as of an epoch.
    function cvValueAt(changes, field, epoch) {
        let val = null;
        changes.slice().sort((a, b) => a.epoch - b.epoch).forEach(c => {
            if (c && typeof c.epoch === 'number' && c.epoch <= epoch) val = c[field];
        });
        return val;
    }
    function cvVdSelectEpoch(epoch, push) {
        const sel = document.getElementById('validator-epoch-select');
        if (!sel || !cvVd || Number(sel.value) === Number(epoch)) return;
        if (!Array.from(sel.options).some(o => Number(o.value) === Number(epoch))) return;
        // A jump (an epoch pill, a change-log entry) keeps the epoch it left as
        // a Back target; stepping and chart clicks replace the entry.
        if (push === true) window.history.pushState({}, '', window.location.href);
        sel.value = String(epoch);
        sel.dispatchEvent(new Event('change'));
    }
    // Everything that follows the selected epoch.
    function cvVdRenderEpoch() {
        const m = cvVd;
        if (!m) return;
        const $ = id => document.getElementById(id);
        const E = m.selectedEpoch;
        const idx = m.epochs.findIndex(e => e.epoch === E);
        const entry = idx >= 0 ? m.epochs[idx] : null;
        const isPast = E !== Number(latestEpochNumber);
        const view = $('validator-detail-view');
        view.classList.toggle('is-past-epoch', isPast);
        view.classList.toggle('cv-vd-delinquent', !!(entry && entry.meta && entry.meta.delinquent === true));
        $('cv-vd-stale-pill').style.display = isPast ? 'flex' : 'none';
        let info = '<span class="epoch-number">Epoch ' + E + '</span>' + (isPast
            ? '<span class="past-epoch-badge"><i class="fas fa-history"></i> past</span>'
            : '<span class="current-epoch-badge"><i class="fas fa-check-circle"></i> current</span>');
        if (entry && entry.ts) {
            const f = formatLocalSnapshot(entry.ts);
            info += '<span class="epoch-separator">&bull;</span><span class="snapshot-info"><span class="snapshot-label">Snapshot:</span>' +
                '<span class="snapshot-value">' + escapeHtml(f.dt + ' ' + f.tzShort) + '</span></span>';
        }
        $('cv-vd-epoch-info').innerHTML = info;
        // A full snapshot of the selected epoch, when one is in memory (the
        // visitor came from that epoch, or asked for it), adds what the
        // history files lack: stake accounts per pool and the profile of then.
        const loadedRow = entry && !entry.isLive ? cvLoadedRowAt(m.vote, E) : null;
        if (loadedRow && entry.groups.some(g => g.count === null)) {
            const snap = epochMap.get(Number(E));
            const counts = new Map(getResolvedGroups(loadedRow, snap.pool_definitions).map(g => [g.name, g.count || 0]));
            entry.groups.forEach(g => { if (g.count === null && counts.has(g.name)) g.count = counts.get(g.name); });
        }
        // The page shows the validator as it was in the selected epoch (as the
        // lists of that epoch do); grey notes say what it is called now.
        const thenInfo = loadedRow ? (loadedRow.info || {}) : null;
        const nameThenRaw = (entry && E !== m.lastEpoch) ? cvValueAt(m.nameChanges, 'name', E) : null;
        const nameThen = nameThenRaw === null ? null : String(nameThenRaw || '').trim();
        const nameDiffers = nameThen !== null && nameThen !== m.rawName;
        const shownRaw = nameDiffers ? nameThen : m.rawName;
        const shownName = hasRealName(shownRaw) ? shownRaw : shortenPubkey(shownRaw || m.vote);
        const idThen = (entry && E !== m.lastEpoch) ? cvValueAt(m.identityChanges, 'identity', E) : null;
        const idDiffers = !!idThen && idThen !== m.identity;
        const shownIdentity = idDiffers ? idThen : m.identity;
        const iconThen = thenInfo && isValidHttpUrl(thenInfo.icon_url) ? thenInfo.icon_url : '';
        const shownIcon = (E !== m.lastEpoch && iconThen) ? iconThen : m.iconUrl;
        const avatarHtml = cvAvatarHtml(shownIcon, shownName, shownIdentity);
        const useThen = E !== m.lastEpoch && !!thenInfo;
        cvVdSetProfile(useThen ? (isValidHttpUrl(thenInfo.website) ? thenInfo.website : '') : m.website,
            useThen ? cleanText(thenInfo.details || '').trim() : m.details);
        cvAlertsButton();
        m.shownName = shownName;
        m.avatarHtml = avatarHtml;
        m.shownIcon = shownIcon;
        m.shownIdentity = shownIdentity;
        cvVdSetName(shownName, hasRealName(shownRaw) ? shownRaw : '', m.vote);
        // A yellow pill marks a name of the past: the one of the epoch on the
        // page, or the last one of a validator that publishes none now.
        const namePill = $('cv-vd-namepill');
        if (namePill) {
            namePill.innerHTML = nameDiffers
                ? '<span class="cv-vd-asof" data-cv-tip="The name of this validator in epoch ' + E + '"><i class="fas fa-hourglass-half" aria-hidden="true"></i>name in epoch ' + E + '</span>'
                : (m.nameFromHistory && E === m.lastEpoch
                    ? '<span class="cv-vd-asof" data-cv-tip="This validator publishes no name now. This is the last one it had."><i class="fas fa-hourglass-half" aria-hidden="true"></i>last known name</span>'
                    : '');
        }
        $('cv-vd-keys').innerHTML = validatorKeyChipsHtml(shownIdentity, m.vote);
        $('cv-vd-avatar').innerHTML = avatarHtml;
        const crumb = $('breadcrumb-current');
        if (crumb) crumb.textContent = shownName;
        const barTitle = document.querySelector('#cv-subheader .cv-subheader-title');
        if (barTitle) barTitle.textContent = shownName;
        const barLogo = document.querySelector('#cv-subheader .cv-subheader-logo');
        if (barLogo) {
            const initials = '<span class="cv-flow-logo is-initials">' + escapeHtml(getInitials(shownName, shownIdentity)) + '</span>';
            barLogo.innerHTML = (shownIcon && !brokenImages.has(shownIcon))
                ? '<span class="cv-flow-logo cv-vd-mini"><img src="' + escapeHtml(shownIcon) + '" alt=""></span>' : initials;
            const barImg = barLogo.querySelector('img');
            if (barImg) barImg.addEventListener('error', () => { barLogo.innerHTML = initials; });
        }
        const notes = [];
        if (nameDiffers) {
            notes.push('<span class="cv-vd-then-item is-now"><i class="fas fa-arrow-right" aria-hidden="true"></i>' +
                (m.isActive ? 'Now: ' : 'Later: ') + '<b>' + escapeHtml(m.displayName) + '</b></span>');
        }
        if (idDiffers) {
            notes.push('<span class="cv-vd-then-item is-now"><i class="fas fa-arrow-right" aria-hidden="true"></i>Identity ' +
                (m.isActive ? 'now' : 'later') + ': ' + keyTokenHtml('ID', m.identity) + '</span>');
        }
        $('cv-vd-then').innerHTML = notes.join('');
        let chips = '';
        // The age of the vote account is a chip too, as in the lists (the
        // card below keeps its details).
        const ageThen = cvAgeAt(m, entry);
        const ageChip = ageThen
            ? '<span class="cv-chip cv-chip-age" data-cv-tip="' + escapeHtml('Vote account age' + (isPast ? ' in epoch ' + E : '') + ': ' +
              cvAgeText(ageThen) + ' epochs with votes') + '"><span class="cv-seg"><i class="fas fa-hourglass-half" aria-hidden="true"></i>' +
              escapeHtml(cvAgeText(ageThen)) + ' ep</span></span>'
            : '';
        if (entry && entry.meta) {
            const metaHtml = buildMetaChipsHtml(entry.meta, entry.scriptInfo);
            chips = (isPast ? '<span class="cv-vd-asof"><i class="fas fa-hourglass-half" aria-hidden="true"></i>In epoch ' + E + '</span>' : '') +
                (ageChip ? metaHtml.replace(/<\/div>$/, ageChip + '</div>') : metaHtml);
        } else if (entry && E < META_FIRST_EPOCH) {
            chips = '<span class="cv-vd-nodata">Commission and client data start at epoch ' + META_FIRST_EPOCH + '</span>';
        }
        $('cv-vd-chips').innerHTML = chips;
        // Metric cards; the details of each open in a tooltip (hover) that a click pins.
        const note = isPast ? ' in epoch ' + E : '';
        const card = (icon, cls, valueHtml, label, tipKind, extraAttr) =>
            '<div class="pool-metric-card"' + (tipKind ? ' data-cv-vdtip="' + tipKind + '"' : '') + (extraAttr || '') + '>' +
            cardIco(icon, 'cv-ico-metric') + '<div class="pool-metric-info">' +
            '<span class="pool-metric-value' + (cls === 'activating' ? ' positive' : (cls === 'deactivating' ? ' negative' : (cls === 'none' ? ' is-zero' : ''))) + '">' +
            valueHtml + '</span><span class="pool-metric-label">' + escapeHtml(label) + '</span></div></div>';
        let ageHtml = '-';
        const ageNow = cvAgeNow(m);
        if (ageThen) {
            ageHtml = escapeHtml(cvAgeText(ageThen));
            if (ageNow && E !== m.lastEpoch) {
                ageHtml += '<small class="cv-vd-now"> / ' + escapeHtml(cvAgeText(ageNow)) + (m.isActive ? ' now' : ' at the end') + '</small>';
            }
        }
        const sol = '<small class="cv-vd-unit"> SOL</small>';
        // An amount of a million SOL or more is shown in whole SOL, so the
        // larger number fits its card; the exact amount stays in the tooltip.
        const cardSol = (lamports) => {
            const v = lamportsToSol(lamports);
            return numPairHtml(v, v >= 1e6 ? 0 : 2);
        };
        const activeSol = lamportsToSol(entry ? entry.active : 0);
        const activeTip = activeSol >= 1e6
            ? ' data-cv-tip="Active stake: ' + formatNumber(activeSol, 2) + ' SOL"'
            : shortTipAttr('Active stake', activeSol);
        $('cv-vd-metrics').innerHTML = !entry ? '' : (
            card('active-stake', '', cardSol(entry.active) + sol, 'Active Stake', null, activeTip) +
            card('stake-rank', '', entry.rank ? '#' + formatNumber(entry.rank) : '-', 'Stake Rank', 'rank') +
            card('stake-accounts', '', entry.accounts !== null ? formatNumber(entry.accounts) : '-', 'Stake Accounts', 'accounts') +
            card('vote-account-age', '', ageHtml, 'Vote Account Age', 'age') +
            card('activating', entry.activating > 0 ? 'activating' : 'none', (entry.activating > 0 ? '+' + cardSol(entry.activating) : '0') + sol, 'Activating', 'activating') +
            card('deactivating', entry.deactivating > 0 ? 'deactivating' : 'none', (entry.deactivating > 0 ? '-' + cardSol(entry.deactivating) : '0') + sol, 'Deactivating', 'deactivating'));
        const small = ' <small class="cv-vd-of">' + escapeHtml(shownName) + '</small>';
        $('cv-vd-land-title').innerHTML = 'Stake over time' + small;
        $('cv-vd-changes-title').innerHTML = 'Timeline' + small;
        cvVdUnpinTip();
        cvRichTips.clear();
        cvVdRenderSources(m, entry, idx);
        cvVdRenderChanges(m);
        if (m.historyState === 'ok') cvOpenBlock(document.getElementById('validator-detail-view'));
        cvVdRenderLastMove(m, E);
        cvVdRenderPrograms(m, E);
    }
    function cvHistoryStateText(m) {
        if (m.historyState === 'loading') return 'Loading history...';
        if (m.historyState === 'new') return 'History appears after the current epoch is finalized';
        return 'History temporarily unavailable';
    }

    // Dashed grid lines with their values on the charts of a validator page:
    // one switch for the whole site, off by default. The settings panel is
    // to flip it; until then the key can be set by hand.
    const CV_GRID_LINES = safeStorage.getItem('cvGridLines') === '1';

    // ---------- pools of the validator ----------
    function cvSourceDef(name) {
        return cvDefOf(name) ||
            { group: name, short_name: name, long_name: '', category: 'OTHER', image: '', url: '' };
    }
    function cvSourceTitle(name, def) {
        return name === 'OTHER' ? 'Other Stakes' : (cleanText(def.long_name) || def.short_name || name);
    }
    // Logo circle of a source for the table (wrapper pattern, theme variants).
    function cvSourceLogoMini(g, isoSize) {
        if (g.name !== 'OTHER' && isValidHttpUrl(g.def.image)) {
            const isDark = document.body.classList.contains('dark-theme-body');
            return '<span class="cv-flow-logo"><img src="' + escapeHtml(resolveLogoUrlSync(g.def.image, isDark, isoSize)) +
                '" data-logo-default="' + escapeHtml(g.def.image) + '"' +
                (isoSize ? ' data-logo-iso="' + Number(isoSize) + '"' : '') + ' alt=""></span>';
        }
        if (g.name === 'OTHER' && isoSize) {
            const sprite = otherIsoImg(isoSize);
            if (sprite) return '<span class="cv-flow-logo is-other">' + sprite + OTHER_GROUP_SVG + '</span>';
        }
        return poolLogoMiniHtml(g.name, null);
    }
    // THE MARK OF A PART (v3.34.0): the logo of its pool on the colour that the part
    // has in the bars, with a small sign of what this stake is for. A program with a
    // logo of its own needs no sign. paint = the colour, or cls = p0 to p3.
    const PART_SIGNS = {
        sfdp: { matching: 'clone', residual: 'equals' }, vault: { directed: 'hand-pointer', leaders: 'trophy', performance: 'gauge-high', gauges: 'check-to-slot' },
        jpool: { community_good: 'seedling', performance: 'gauge-high', matching: 'clone', direct: 'hand-pointer' }, jag: { performance: 'gauge-high', goods: 'seedling', partners: 'handshake', directed: 'hand-pointer' },
        blaze: { verified: 'certificate', custom: 'hand-pointer', rest: 'check-to-slot' }, jito: { share: 'equals', directed: 'hand-pointer', leaving: 'right-from-bracket' }, marinade: { auction: 'gavel' }, shinobi: { seat: 'chair' }
    };
    const cvPartSign = (program, key) => (PART_SIGNS[program] || {})[key] || 'chart-pie';
    function cvMark(group, { sign = '', paint = '', cls = '' } = {}) {
        const def = cvSourceDef(group);
        const img = isRest(group) ? otherIsoImg(96) || OTHER_GROUP_SVG : (isValidHttpUrl(def.image) ? '<img src="' + escapeHtml(resolveLogoUrlSync(def.image, document.body.classList.contains('dark-theme-body'), 96)) + '" data-logo-default="' + escapeHtml(def.image) + '" data-logo-iso="96" alt="">' : '');
        return '<span class="cv-mark' + (cls ? ' ' + cls : '') + (img ? '' : ' is-bare') + '"' + (paint ? ' style="' + paint + '"' : '') + ' aria-hidden="true">' + img + (sign ? '<i class="fas fa-' + sign + '"></i>' : '') + '</span>';
    }
    // A list that shows a part of itself says so, with the way back next to it.
    // attr = what the button does, more = a link beside it.
    const cvOnlyHtml = (lead, words, attr, more) => '<div class="cv-only"><span class="cv-only-now">' + lead + '<span><small>Only</small> <b>' + words + '</b></span><button type="button" ' + attr + '><i class="fas fa-xmark" aria-hidden="true"></i>Show all</button></span>' + (more || '') + '</div>';
    const cvOnlySource = (name, attr, more) => { const x = cvTlSource(name); return cvOnlyHtml(cvSourceLogoMini(x, 96), escapeHtml(x.title), attr, more); };
    // How many rows of the stakers block (pools, programs, known holders, the rest): "1 entry", "5 entries".
    const cvEntries = n => n + (n === 1 ? ' entry' : ' entries');
    function cvSignedSol(lamports) {
        const sol = lamportsToSol(lamports);
        const text = formatCompact(Math.abs(sol));
        if (text === '0') return { text: '0', cls: '' };
        // (a change against the epoch before is history: its colours are the
        // quiet ones wherever it stands - the bright green and red belong to
        // the stake that moves now)
        return sol > 0 ? { text: '+' + text, cls: 'cv-vd-pos is-soft' } : { text: '-' + text, cls: 'cv-vd-neg is-soft' };
    }
    function cvVdRenderSources(m, entry, idx) {
        const body = document.getElementById('cv-vd-sources-body');
        const bar = document.getElementById('cv-vd-sortbar');
        const scopeBox = document.getElementById('cv-vd-scope');
        document.querySelectorAll('#cv-vd-view-toggle button').forEach(b =>
            b.classList.toggle('active', b.getAttribute('data-view') === cvSourcesView));
        if (!body) return;
        if (cvBubblesMap) {
            if (cvBubblesWatch) cvBubblesWatch.unobserve(cvBubblesMap);
            if (cvBubblesSeen) cvBubblesSeen.unobserve(cvBubblesMap);
            cvBubblesMap = null;
        }
        // (a tooltip kept open by a click on something of this block goes with it)
        if (cvPinnedTip && cvPinnedTip.__card && body.contains(cvPinnedTip.__card)) cvVdUnpinTip();
        if (!entry) {
            body.innerHTML = '';
            if (bar) bar.innerHTML = '';
            if (scopeBox) scopeBox.innerHTML = '';
            return;
        }
        const E = entry.epoch;
        const isPast = E !== Number(latestEpochNumber);
        const src = cvEntrySources(m, entry);
        const prev = idx > 0 && m.epochs[idx - 1].epoch === E - 1 ? m.epochs[idx - 1] : null;
        [].concat(...src.shown.map(g => [g].concat(g.parts || []))).forEach(g => {
            g.delta = prev ? g.active - cvHeldIn(prev, g.name) : null;
            g.share = entry.active > 0 ? (g.active / entry.active) * 100 : 0;
            g.plan = g.parts ? null : cvPlanOf(m, g.name, E, g.active);
        });
        const past = m.historyState === 'ok' ? cvPastPools(m, entry, src.shown) : [];
        past.forEach(p => {
            const before = prev ? prev.groups.find(x => x.name === p.name) : null;
            p.delta = prev ? -(before ? before.active : 0) : null;
        });
        const thin = cvThinPools(entry, src.shown);
        if (cvPoolFilter === CV_THIN_KEY ? !thin.length : (cvPoolFilter && !src.shown.some(g => g.name === cvPoolFilter))) cvPoolFilter = null;
        // Which pools to show: those of this epoch, or every pool that ever
        // held stake with this validator.
        if (scopeBox) {
            scopeBox.innerHTML = past.length
                ? '<div class="cv-vd-toggle" role="group" aria-label="Which stakers to show"><button type="button" data-scope="epoch"' +
                  (cvShowPastPools ? '' : ' class="active"') + '>In this epoch<span class="cv-vd-count">' + src.shown.length + '</span></button>' +
                  '<button type="button" data-scope="all"' + (cvShowPastPools ? ' class="active"' : '') +
                  ' data-cv-tip="Adds the stakers that held stake with this validator in other epochs">All epochs<span class="cv-vd-count">' +
                  (src.shown.length + past.length) + '</span></button></div>'
                : '';
        }
        const isTable = cvSourcesView === 'table';
        const sortKey = cvSort.key;
        const sortDir = cvSort.dir;
        const minSol = lamportsToSol(MIN_ACTIVE_STAKE);
        const smallHtml = src.small.length
            ? '<div class="cv-vd-small"><span' + cvRich('<div class="pool-tooltip-title">Below ' + minSol + ' SOL</div>' + src.small.map(g =>
                cvTipRow(cvSourceLogoMini(g), g.title, formatNumber(lamportsToSol(g.active + g.activating), 4) + ' SOL')).join('')) + '>+' +
              src.small.length + ' below ' + minSol + ' SOL</span></div>'
            : '';
        const sortBar = (key, dir, note) => {
            cvBarKey = key;
            if (!bar) return;
            const item = (k, icon, label) => ({ attr: ' data-src-sort="' + k + '"', icon, label, active: key === k, dir: k !== 'category' });
            sortBarRender(bar, [item('category', 'fa-folder-tree', 'Category'), item('active', 'fa-coins', 'Stake'),
                item('activating', 'fa-arrow-trend-up', 'Activating'), item('deactivating', 'fa-arrow-trend-down', 'Deactivating'),
                item('change', 'fa-arrows-up-down', 'Change vs ' + (E - 1))], dir, note);
        };
        if (src.shown.length === 0 && !(cvShowPastPools && past.length)) {
            sortBar(sortKey, sortDir);
            body.innerHTML = '<div class="chart-no-data">No stake of ' + minSol + ' SOL or more in this epoch</div>' + smallHtml;
            return;
        }
        const thinNames = new Set(thin.map(g => g.name));
        const list = !cvPoolFilter ? src.shown
            : src.shown.filter(g => (cvPoolFilter === CV_THIN_KEY ? thinNames.has(g.name) : g.name === cvPoolFilter));
        const pastList = (cvShowPastPools && !cvPoolFilter) ? past : [];
        const filterHtml = cvPoolFilter
            ? (cvPoolFilter === CV_THIN_KEY ? cvOnlyHtml('', 'the ' + cvEntries(list.length) + ' under 1%', 'data-cv-pool-clear="1"') : cvOnlySource(list[0].name, 'data-cv-pool-clear="1"'))
            : '';
        const countsNote = (isPast && list.some(g => g.count === null))
            ? '<p class="cv-vd-note">Stake accounts per staker are not in the history files. <button type="button" class="cv-vd-linkbtn" id="cv-vd-load-counts">Load them for epoch ' +
              E + '</button> (the full data of the epoch, a few seconds).</p>'
            : '';
        const epochNote = isPast ? '<span class="epoch-inline-note">in epoch ' + E + '</span>' : '';
        const pct = g => shareText(g.share);
        const href = g => escapeHtml(poolHref(g.name, E, m.vote));
        const goTip = g => escapeHtml(isPast
            ? 'Opens the ' + g.title + ' page for epoch ' + E + ' with this validator selected. A past epoch takes a moment to load.'
            : 'Opens the ' + g.title + ' page with this validator selected');
        const sortedBy = (arr, key, dir) => arr.slice().sort((a, b) => {
            const x = cvSourceValue(a, key);
            const y = cvSourceValue(b, key);
            // (stake on the move: the stakers with none stay at the end in both directions)
            if (key === 'activating' || key === 'deactivating') return sortCmp(x, y, dir === 'asc', MIN_ACTIVE_STAKE) || (b.active - a.active);
            const c = x < y ? -1 : (x > y ? 1 : 0);
            return (dir === 'asc' ? c : -c) || (b.active - a.active);
        });
        const byActive = arr => arr.slice().sort((a, b) => (b.active - a.active) || (b.activating - a.activating));
        const cats = orderedCategories(list.concat(pastList), categoryOrder.length ? categoryOrder : buildCategoryOrderFrom(latestPoolDefinitions));
        const freshOrder = (key, dir) => (key === 'category'
            ? cats.reduce((acc, cat) => acc.concat(byActive(list.filter(g => g.category === cat))), [])
            : sortedBy(list, key, dir));
        // Status of a pool that holds no stake here in the selected epoch.
        const pastStatus = p => '<span class="cv-vd-past-badge">' + (p.before !== null ? 'No stake since epoch ' + (p.before + 1) : 'Stake from epoch ' + p.after) +
            '</span><button type="button" class="cv-chart-ep" data-cv-stay="1" data-cv-epoch="' + (p.before !== null ? p.before : p.after) + '" data-cv-tip="' +
            (p.before !== null ? 'Open epoch ' + p.before + ': the latest epoch with stake from this staker' : 'Open epoch ' + p.after + ': the first epoch with stake from this staker') +
            '">' + (p.before !== null ? p.before : p.after) + '</button>';
        const series = name => (m.historyState === 'ok' ? cvSourceSeries(m, name) : []);
        const seriesFull = name => (m.historyState === 'ok' ? cvSourceSeries(m, name, true) : []);
        const corner = g => '<a class="cv-corner" data-cv-nav href="' + href(g) + '" aria-label="' + escapeHtml('Open the ' + g.title + ' page') +
            '"><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>';
        // The details of a staker as a tooltip: a bubble opens it, and so does
        // a row of the table on a phone (where the table keeps fewer columns).
        const exact = lamports => formatNumber(lamportsToSol(lamports), 2) + ' SOL';
        // "New" and "leaving": the whole stake of a staker arrives or
        // leaves in the epoch. Every view marks it with the same dashed
        // green or red sign (the ring of a badge in the lists, the outline
        // of a bubble, the edge of a card and of a table row) and a word.
        const stateOf = g => {
            if (g.past) return '';
            const ring = poolBadgeRing(g.active, g.activating, g.deactivating);
            return ring.activatingOnly ? 'new' : (ring.cls === ' is-exiting' ? 'leaving' : '');
        };
        const STATE_NOTE = { 'new': 'All of its stake is activating', leaving: 'All of its stake is deactivating' };
        const stateTag = g => {
            const s = stateOf(g);
            return s ? '<span class="cv-state is-' + s + '" data-cv-tip="' + STATE_NOTE[s] + '">' + s + '</span>' : '';
        };
        const tipState = g => {
            const s = stateOf(g);
            return s ? '<div class="cv-tip-state"><span class="cv-state is-' + s + '">' + s + '</span>' + STATE_NOTE[s] + '</div>' : '';
        };
        const tipHead = g => '<div class="pool-tooltip-title cv-tip-pool">' + cvSourceLogoMini(g) + '<span>' + escapeHtml(g.title) + '</span></div>' +
            (isPast ? '<div class="pool-tooltip-epoch">Epoch ' + E + '</div>' : '') + tipState(g);
        const tipLink = g => '<a class="cv-tip-go" data-cv-nav href="' + href(g) + '">Open its page' + CV_GO_SVG + '</a>';
        // (the change against the epoch before is history: its colour is
        // quieter than the colour of the stake that moves now)
        const tipChange = delta => (delta ? cvTipRow(cvTipIco('change'), 'Change vs epoch ' + (E - 1), cvSignedSol(delta).text + ' SOL',
            (delta > 0 ? 'is-up' : 'is-down') + ' is-soft') : '');
        const outOf = g => outTag(g.out, isOut(g.out) ? outHead(g.name) + ': ' + outWords(g.out, g.stay, isPast) : '');
        const tipDetails = g => cvTipRow(cvTipIco('active-stake'), 'Active stake', exact(g.active)) + outTipRow(g.name, g.out, g.stay, isPast) +
            cvTipRow(cvTipIco('share'), 'Share of validator', pct(g)) +
            (g.activating > 0 ? cvTipRow(cvTipIco('activating'), 'Activating', '+' + exact(g.activating), 'is-up') : '') +
            (g.deactivating > 0 ? cvTipRow(cvTipIco('deactivating'), 'Deactivating', '-' + exact(g.deactivating), 'is-down') : '') +
            (g.count ? cvTipRow(cvTipIco('stake-accounts'), 'Stake accounts', formatNumber(g.count)) : '') + tipChange(g.delta) +
            (g.parts || []).map(x => cvTipRow(cvSourceLogoMini(x), cvPartLabel(x.name), exact(x.active))).join('') +
            (g.plan ? '<div class="cv-tip-plan">By its target of epoch ' + g.plan.epoch + '</div>' + g.plan.parts.map(x => cvTipRow('<i class="cv-tip-dot' + (x.way ? ' is-' + x.way : '') + '" style="--c:' + x.color + '"></i>', escapeHtml(rmFirst(x.label)), (x.way ? (x.way === 'in' ? '+' : '-') : '') + exact(x.lamports), x.way ? (x.way === 'in' ? 'is-up' : 'is-down') : '')).join('') : '');
        if (cvSourcesView === 'bubbles') {
            // Bubbles: every staker of the epoch as a bubble sized by its
            // stake, packed around the largest one. A bubble takes the colour
            // of stake on the move, and a click keeps its details open.
            // Stakers without stake in the epoch stand apart, small and grey.
            // This view has no sort bar.
            cvBarKey = null;
            if (bar) bar.innerHTML = '';
            const isDark = document.body.classList.contains('dark-theme-body');
            const weight = g => g.active + g.activating;
            const top = Math.max(1, ...list.map(weight));
            // How strongly the stake of a bubble moves, 0..1: against the
            // largest movement among the bubbles, or against a quarter of a
            // percent of the stake of the validator when all of them move
            // less than that (so a movement of a few SOL never looks strong).
            // The root keeps a small movement visible next to a large one.
            const moveOf = g => (g.activating || 0) + (g.deactivating || 0);
            const topMove = Math.max(entry.active * 0.0025, ...list.map(moveOf));
            const strength = g => (topMove > 0 ? Math.min(1, Math.sqrt(moveOf(g) / topMove)) : 0);
            // The size of a bubble, 0..1 (relative to the largest staker of
            // this validator): mostly the root of its part of the largest
            // one, partly its order of magnitude - so 17M, 50K and 2 SOL are
            // three different sizes, and the smallest is still easy to tap.
            const span = top > MIN_ACTIVE_STAKE ? Math.log(top / MIN_ACTIVE_STAKE) : 0;
            const sizeOf = g => {
                const w = weight(g);
                if (!(w > 0)) return 0;
                const order = span > 0 ? Math.max(0, Math.min(1, Math.log(Math.max(w, MIN_ACTIVE_STAKE) / MIN_ACTIVE_STAKE) / span)) : 1;
                return 0.65 * Math.sqrt(w / top) + 0.35 * order;
            };
            const face = (g, big) => {
                const iso = big ? 256 : 96;
                if (g.name === 'OTHER') return (otherIsoImg(iso) || '') + OTHER_GROUP_SVG;
                if (isValidHttpUrl(g.def.image)) {
                    return '<img src="' + escapeHtml(resolveLogoUrlSync(g.def.image, isDark, iso)) + '" data-logo-default="' +
                        escapeHtml(g.def.image) + '" data-logo-iso="' + iso + '" alt="">';
                }
                return '<span class="cv-bub-initials">' + escapeHtml(getInitials(g.name)) + '</span>';
            };
            const STATE = { ' is-activating-only': ' is-new', ' is-activating is-deactivating': ' is-both', ' is-activating': ' is-up',
                ' is-exiting': ' is-exit', ' is-deactivating': ' is-down' };
            const bubble = (g, i) => {
                const t = sizeOf(g);
                const ring = poolBadgeRing(g.active, g.activating, g.deactivating);
                const tip = cvRich(tipHead(g) + tipDetails(g) + tipLink(g));
                const up = (g.activating || 0) >= MIN_ACTIVE_STAKE;
                const down = (g.deactivating || 0) >= MIN_ACTIVE_STAKE;
                // (an owner: the programs as arcs of the rim)
                let turn = 0;
                const arcs = g.parts ? g.parts.map(x => [cvPartPaint(x.name).slice(4), x.active / (g.active || 1)]) : (g.plan && g.plan.parts.length > 1 ? g.plan.parts.filter(x => x.way !== 'in').map(x => [x.color, x.lamports / Math.max(1, g.plan.gap < 0 ? g.plan.goal - g.plan.gap : g.plan.goal)]) : null);
                const rim = arcs ? ';--ring:conic-gradient(' + arcs.map(x => { const a = turn; turn += x[1] * 100; return x[0] + ' ' + a.toFixed(2) + '% ' + turn.toFixed(2) + '%'; }).join(',') + ')' : '';
                return '<button type="button" class="cv-bub' + (STATE[ring.cls] || '') + (rim ? ' has-rim' : '') + '" data-cv-pin="1" data-t="' + t.toFixed(4) + '" style="--i:' + i + rim +
                    (STATE[ring.cls] ? ';--mv:' + strength(g).toFixed(3) : '') +
                    (ring.share === null ? '' : ';--act:' + ring.share + '%') + '"' + tip + ' aria-label="' + escapeHtml(g.title) + '">' +
                    '<span class="cv-bub-face">' + face(g, t > 0.4) + '</span>' +
                    '<span class="cv-bub-val">' + (ring.activatingOnly ? '+' + formatCompact(lamportsToSol(g.activating)) : formatCompact(lamportsToSol(g.active))) + '</span>' +
                    (up ? '<span class="cv-bub-flow is-up"><i class="fas fa-arrow-trend-up" aria-hidden="true"></i></span>' : '') +
                    (down ? '<span class="cv-bub-flow is-down"><i class="fas fa-arrow-trend-down" aria-hidden="true"></i></span>' : '') +
                    '</button>';
            };
            const pastBubble = g => '<button type="button" class="cv-bub-past" data-cv-pin="1"' + cvRich(tipHead(g) + '<div class="cv-flow-more">' +
                (g.before !== null ? 'No stake since epoch ' + (g.before + 1) : 'Stake from epoch ' + g.after) + '</div>' + tipLink(g)) +
                ' aria-label="' + escapeHtml(g.title) + '"><span class="cv-bub-face">' + face(g, false) + '</span></button>';
            // The totals of the epoch; a click opens the split by staker, like the cards at the top of the page.
            const amount = (lamports, sign) => (lamports > 0 ? sign + numPairHtml(lamportsToSol(lamports), 2) : '0') + '<small> SOL</small>';
            const chip = (kind, icon, label, valueHtml, cls) => '<button type="button" class="cv-bubble-chip' + (cls ? ' ' + cls : '') + '" data-cv-vdtip="' + kind + '">' +
                cardIco(icon) + '<span>' + label + '</span><b>' + valueHtml + '</b></button>';
            const current = byActive(list);
            // The panel holds everything but the bubbles with stake: the
            // totals, the stakers without stake in the epoch and the note
            // about the smallest ones (on a phone its parts stand around
            // the map: the totals above it, the rest under it).
            body.innerHTML = filterHtml + '<div class="cv-bwrap"><div class="cv-binfo"><div class="cv-bubble-chips">' +
                chip('stake', 'active-stake', 'Total stake', amount(entry.active, '')) +
                chip('activating', 'activating', 'Activating', amount(entry.activating, '+'), entry.activating > 0 ? 'is-up' : '') +
                chip('deactivating', 'deactivating', 'Deactivating', amount(entry.deactivating, '-'), entry.deactivating > 0 ? 'is-down' : '') +
                '</div>' +
                (pastList.length ? '<div class="cv-bpast"><div class="cv-bpast-head"><span>No stake in epoch ' + E + '</span><small>' +
                    cvEntries(pastList.length) + ' from other epochs</small></div><div class="cv-bpast-row">' + pastList.map(pastBubble).join('') + '</div></div>' : '') +
                smallHtml + '</div>' +
                (current.length ? '<div class="cv-bmap">' + current.map(bubble).join('') + '</div>'
                    : '<p class="cv-vd-note cv-bmap-empty">No stake of ' + minSol + ' SOL or more in this epoch</p>') +
                '</div>';
            const map = body.querySelector('.cv-bmap');
            if (map) {
                cvBubblesLayout(map);
                cvBubblesMap = map;
                if (cvBubblesWatch) cvBubblesWatch.observe(map);
                if (cvBubblesSeen) cvBubblesSeen.observe(map);
            }
            return;
        }
        if (isTable) {
            sortBar(sortKey, sortDir);
            const hasCounts = list.some(g => g.count !== null);
            // A column header sorts by its column. short: what a phone shows in
            // its place (a shorter word or the sign of the measure); the
            // columns marked cv-st-x are left out on a phone.
            const head = (key, label, cls, tip, short) => '<button type="button" class="cv-st-h' + (cls ? ' ' + cls : '') + (short ? ' has-short' : '') +
                (sortKey === key ? ' is-sorted' : '') + '" data-src-sort="' + key + '"' + (tip ? ' data-cv-tip="' + tip + '"' : '') +
                (short ? ' aria-label="' + label + '"' : '') + '><span class="cv-st-hl">' + label + '</span>' +
                (short ? '<span class="cv-st-hs">' + short + '</span>' : '') + ' <i class="fas ' +
                (sortKey === key ? (sortDir === 'asc' ? 'fa-caret-up' : 'fa-caret-down') : 'fa-sort') + '" aria-hidden="true"></i></button>';
            // The stake of a row: the whole number, and the short one a phone shows.
            // (no active stake - the stake of a new staker is all activating -
            // is a quiet "0": here zero is the fact)
            const stakeCell = lamports => {
                const sol = lamportsToSol(lamports);
                return '<span class="cv-st-c" data-label="Active stake, SOL">' + (sol >= 0.005
                    ? '<span class="cv-st-full">' + formatNumber(sol, 2) + '</span><span class="cv-st-short">' + cardSol(sol).text + '</span>'
                    : '<span class="cv-vd-muted">0</span>') + '</span>';
            };
            // A tap on a row opens its details on a phone (see cvPinTarget).
            const rowTip = html => ' data-cv-rowtip="' + cvRichId(html) + '"';
            // What a cell of the table says: a number is a value; a small
            // dot stands where there is nothing - no stake on the move (none,
            // or less than the 0.1 SOL every count of the page starts from),
            // no change, any number of a staker without stake in the epoch -
            // so a column shows only what is there; a quiet "0" is a zero
            // that is the fact; "-" means the data has no value.
            const NO_FLOW = '<span class="cv-st-none" role="img" aria-label="none"></span>';
            const NO_DATA = '<span class="cv-vd-muted">-</span>';
            // The stake on the move of a row. A wide table shows the arrow of
            // the direction; on a phone the arrow is the header of the column,
            // and the number carries its sign and drops the decimal from a
            // hundred thousand, so it fits (an amount that would round to
            // zero reads "<1").
            const flowShort = sol => {
                const part = (v, unit) => (v >= 99.95 ? v.toFixed(0) : v.toFixed(1)) + unit;
                if (sol >= 999500) return part(sol / 1e6, 'M');
                if (sol >= 999.5) return part(sol / 1e3, 'K');
                const whole = sol.toFixed(0);
                return whole === '0' ? '&lt;1' : whole;
            };
            const flow = (lamports, up) => {
                if (!((lamports || 0) >= MIN_ACTIVE_STAKE)) return NO_FLOW;
                const sol = lamportsToSol(lamports);
                const text = formatCompact(sol);
                return '<span class="' + (up ? 'cv-vd-pos' : 'cv-vd-neg') + '"><i class="fas ' + (up ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down') +
                    '" aria-hidden="true"></i> <span class="cv-st-full">' + (text === '0' ? '&lt;1' : text) + '</span><span class="cv-st-short">' +
                    '<span class="cv-st-sign">' + (up ? '+' : '-') + '</span>' + flowShort(sol) + '</span></span>';
            };
            const flowCell = (label, lamports, up) => '<span class="cv-st-c cv-st-flow" data-label="' + label + '">' + flow(lamports, up) + '</span>';
            const none = (label, cls) => '<span class="cv-st-c' + (cls ? ' ' + cls : '') + '" data-label="' + label + '">' + NO_FLOW + '</span>';
            const changeCell = d => '<span class="cv-st-c cv-st-x" data-label="Change vs epoch ' + (E - 1) + '">' +
                (!d ? NO_DATA : (d.text === '0' ? NO_FLOW : '<span class="' + d.cls + '">' + d.text + '</span>')) + '</span>';
            // (the bar has the colour of the layer on the land above)
            const shareCell = (share, text, parts, color) => '<span class="cv-st-c cv-st-share cv-st-x" data-label="Share of validator"><span class="cv-st-bar' + (parts ? ' has-parts' : '') + '">' +
                (parts ? parts.map(x => '<i style="width:' + Math.max(1, x.share).toFixed(1) + '%;' + cvPartPaint(x.name) + '"></i>').join('')
                    : (share > 0 ? '<i style="width:' + Math.max(1, Math.min(100, share)).toFixed(1) + '%' + (color ? ';background:' + color : '') + '"></i>' : '')) + '</span><span class="cv-st-pct">' +
                (share > 0 ? text : NO_FLOW) + '</span></span>';
            // The pool name is the only link of a row; the arrow next to it says so.
            // (the programs of an owner unfold under its row)
            const rowHtml = (g, part) => {
                const d = g.delta === null ? null : cvSignedSol(g.delta);
                const state = stateOf(g);
                const inside = typeof part === 'string';
                const open = (g.parts || g.plan) && ownersOpen.has(g.name);
                const cat = (inside ? '' : '<span class="cv-vd-src-cat">' + escapeHtml(categoryOf(g)) + '</span>') +
                    (g.parts || g.plan ? '<button type="button" class="cv-ow-fold" data-owner-fold="' + escapeHtml(g.name) + '" aria-expanded="' + (open ? 'true' : 'false') + '">' + (g.parts ? g.parts.length + ' ' + cvPartWord(g.name) : g.plan.parts.length + ' parts') + '<i class="fas fa-chevron-' + (open ? 'up' : 'down') + '" aria-hidden="true"></i></button>' : '');
                return '<div class="cv-st-row' + (state ? ' is-' + state : '') + (inside ? ' is-part" style="' + cvPartPaint(g.name) : '') + '"' + rowTip(tipHead(g) + tipDetails(g) + tipLink(g)) + '>' +
                    '<span class="cv-st-c cv-st-source"><a class="cv-st-logo" data-cv-nav href="' + href(g) + '" tabindex="-1" aria-hidden="true">' +
                    cvSourceLogoMini(g, 96) + '</a><span class="cv-vd-src-text"><a class="cv-vd-src-name" data-cv-nav href="' +
                    href(g) + '" data-cv-tip="' + goTip(g) + '">' + cvLinkLabelHtml(inside ? cvPartLabel(g.name) : g.title) + '</a>' +
                    (state || g.parts || g.plan || isOut(g.out) ? '<span class="cv-vd-src-sub">' + cat + stateTag(g) + outOf(g) + '</span>' : cat) + '</span></span>' +
                    stakeCell(g.active) + shareCell(g.share, pct(g), g.parts, cvPoolColor(m, g.name)) +
                    (hasCounts ? '<span class="cv-st-c cv-st-x" data-label="Stake accounts">' + (g.count !== null ? formatNumber(g.count) : NO_DATA) + '</span>' : '') +
                    flowCell('Activating', g.activating, true) + flowCell('Deactivating', g.deactivating, false) + changeCell(d) +
                    '<span class="cv-st-c cv-st-trend" data-label="Stake over time">' + cvMiniSpark(seriesFull(g.name), E) + '</span>' + corner(g) + '</div>' +
                    (open && g.parts ? g.parts.map(x => rowHtml(x, 'part')).join('') : '') + (open && g.plan ? planRowHtml(g) : '');
            };
            // (what the stake of one staker is made of: one line with a bar, not rows of their own)
            const planRowHtml = g => '<div class="cv-st-row is-plan"><div class="cv-plan">' + planPartsHtml(g.plan) + '</div></div>';
            const pastRowHtml = p => {
                const d = p.delta === null ? null : cvSignedSol(p.delta);
                return '<div class="cv-st-row is-past"' + rowTip(tipHead(p) + '<div class="cv-flow-more">' +
                    (p.before !== null ? 'No stake since epoch ' + (p.before + 1) : 'Stake from epoch ' + p.after) + '</div>' + tipChange(p.delta) + tipLink(p)) + '>' +
                    '<span class="cv-st-c cv-st-source">' + cvSourceLogoMini(p, 96) + '<span class="cv-vd-src-text"><span class="cv-vd-src-name">' +
                    escapeHtml(p.title) + '</span><span class="cv-vd-src-cat">' + escapeHtml(categoryOf(p)) + '</span><span class="cv-vd-past-line">' +
                    pastStatus(p) + '</span></span></span>' + none('Active stake, SOL') + shareCell(0, '') +
                    (hasCounts ? none('Stake accounts', 'cv-st-x') : '') + flowCell('Activating', 0, true) + flowCell('Deactivating', 0, false) + changeCell(d) +
                    '<span class="cv-st-c cv-st-trend" data-label="Stake over time">' + cvMiniSpark(seriesFull(p.name), E) + '</span></div>';
            };
            // The validator's totals of the epoch: always the first row.
            const prevTotal = m.historyState === 'ok' ? m.epochs.find(e => e.epoch === E - 1) : null;
            const totalDelta = prevTotal ? cvSignedSol(entry.active - prevTotal.active) : null;
            const totalSeries = m.historyState === 'ok'
                ? m.epochs.map(e => ({ epoch: e.epoch, ts: e.ts, value: lamportsToSol(e.active) })) : [];
            const totalRow = '<div class="cv-st-row cv-st-total"' + rowTip('<div class="pool-tooltip-title">Total stake</div>' +
                (isPast ? '<div class="pool-tooltip-epoch">Epoch ' + E + '</div>' : '') + cvTipRow(cvTipIco('active-stake'), 'Active stake', exact(entry.active)) +
                cvTipRow(cvTipIco('people'), 'Stakers', String(src.shown.length)) +
                (entry.activating > 0 ? cvTipRow(cvTipIco('activating'), 'Activating', '+' + exact(entry.activating), 'is-up') : '') +
                (entry.deactivating > 0 ? cvTipRow(cvTipIco('deactivating'), 'Deactivating', '-' + exact(entry.deactivating), 'is-down') : '') +
                (entry.accounts !== null && entry.accounts !== undefined ? cvTipRow(cvTipIco('stake-accounts'), 'Stake accounts', formatNumber(entry.accounts)) : '') +
                (prevTotal ? tipChange(entry.active - prevTotal.active) : '')) + '>' +
                '<span class="cv-st-c cv-st-source"><span class="cv-st-total-ico">' + kitImg('alpine-tile', ' class="cv-total-tile" width="320" height="263" loading="lazy" decoding="async"') +
                '</span><span class="cv-vd-src-text">' +
                '<span class="cv-vd-src-name">Total stake</span><span class="cv-vd-src-cat">' + cvEntries(src.shown.length) + '</span></span></span>' +
                stakeCell(entry.active) +
                '<span class="cv-st-c cv-st-share cv-st-x" data-label="Share of validator"><span class="cv-st-bar"><i style="width:100%"></i></span>' +
                '<span class="cv-st-pct">100%</span></span>' +
                (hasCounts ? '<span class="cv-st-c cv-st-x" data-label="Stake accounts">' + (entry.accounts !== null ? formatNumber(entry.accounts) : NO_DATA) + '</span>' : '') +
                flowCell('Activating', entry.activating, true) + flowCell('Deactivating', entry.deactivating, false) + changeCell(totalDelta) +
                '<span class="cv-st-c cv-st-trend" data-label="Stake over time">' + cvMiniSpark(totalSeries, E) + '</span></div>';
            const pastHead = pastList.length
                ? '<div class="cv-st-group cv-st-group-past"><span>No stake in epoch ' + E + '</span><span class="cv-st-group-meta">' +
                  cvEntries(pastList.length) + ' from other epochs</span></div>'
                : '';
            let rows = '';
            if (sortKey === 'category') {
                cats.forEach(cat => {
                    const inCat = byActive(list.filter(g => g.category === cat));
                    const pastCat = pastList.filter(p => p.category === cat);
                    if (!inCat.length && !pastCat.length) return;
                    const share = inCat.reduce((a, g) => a + g.share, 0);
                    rows += '<div class="cv-st-group"><span>' + escapeHtml(categoryName(cat)) + '</span><span class="cv-st-group-meta">' +
                        (inCat.length ? cvEntries(inCat.length) + ', ' +
                            shareText(share) + ' of stake' : 'no stake in this epoch') +
                        '</span></div>' + inCat.map(g => rowHtml(g)).join('') + pastCat.map(pastRowHtml).join('');
                });
            } else {
                rows = sortedBy(list, sortKey, sortDir).map(g => rowHtml(g)).join('') + pastHead + pastList.map(pastRowHtml).join('');
            }
            // (on a narrow screen the table scrolls sideways: a new order keeps the place it was scrolled to)
            const wasTable = body.querySelector('.cv-st');
            const wasLeft = wasTable ? wasTable.scrollLeft : 0;
            body.innerHTML = filterHtml + '<div class="cv-st-wrap"><div class="cv-st' + (hasCounts ? '' : ' no-counts') + '" data-cv-scroll="x"><div class="cv-st-row cv-st-head">' +
                head('name', 'Staker', 'cv-st-source') + head('active', 'Active, SOL', '', '', 'Stake') + head('active', 'Share', 'cv-st-x') +
                (hasCounts ? head('accounts', 'Accounts', 'cv-st-x') : '') + head('activating', 'Activating', '', '', cardIco('activating')) +
                head('deactivating', 'Deactivating', '', '', cardIco('deactivating')) +
                head('change', 'vs ' + (E - 1), 'cv-st-x', 'Change of the active stake against epoch ' + (E - 1)) +
                '<div class="cv-st-h cv-st-trend has-short"><span class="cv-st-hl">Stake over time</span><span class="cv-st-hs"><i class="fas fa-chart-line" aria-hidden="true"></i></span></div></div>' +
                totalRow + rows + '</div>' + scrollArrowsHtml('x') + '</div>' +
                '<p class="cv-st-hint"><i class="fas fa-hand-pointer" aria-hidden="true"></i>Tap a row for details</p>' + smallHtml + countsNote;
            const table = body.querySelector('.cv-st');
            if (wasLeft) table.scrollLeft = wasLeft;
            scrollHint(table);
            return;
        }
        // Cards keep their places when only the epoch changes, so a card
        // watched across epochs does not jump; a click on a sort button
        // (or any other change of the view) sorts them again.
        const freshAll = (key, dir) => (key === 'category'
            ? cats.reduce((acc, cat) => acc.concat(byActive(list.filter(g => g.category === cat)), pastList.filter(p => p.category === cat)), [])
            : sortedBy(list, key, dir).concat(pastList)).map(g => g.name);
        const fresh = freshAll(sortKey, sortDir);
        if (!cvCardOrder) cvCardOrder = { names: fresh.slice(), epoch: E };
        const pos = new Map(cvCardOrder.names.map((n, i) => [n, i]));
        fresh.forEach(n => { if (!pos.has(n)) { pos.set(n, pos.size); cvCardOrder.names.push(n); } });
        const ordered = list.concat(pastList).sort((a, b) => pos.get(a.name) - pos.get(b.name));
        const names = ordered.map(g => g.name);
        const same = (a, b) => a.length === b.length && a.every((n, i) => n === b[i]);
        let barKey = same(names, fresh) ? sortKey : null;
        let barDir = sortDir;
        if (barKey === null) {
            ['category', 'active', 'activating', 'deactivating', 'change'].forEach(k => ['desc', 'asc'].forEach(d => {
                if (barKey === null && same(names, freshAll(k, d))) { barKey = k; barDir = d; }
            }));
        }
        sortBar(barKey, barDir, barKey === null
            ? '<span class="cv-vd-kept" data-cv-tip="The cards stay where they were so you can follow one across epochs. A sort button puts them in order again.">Card order kept from epoch ' +
              cvCardOrder.epoch + '</span>' : '');
        const charts = [];
        const logoHtml = g => ((g.name === 'OTHER' || !isValidHttpUrl(g.def.image))
            ? '<div class="card-header-logo card-header-logo-svg cv-plot" data-season="' + seasonOf(E) + '">' + (g.name === 'OTHER' ? plotTileHtml(g.name, E, 256) + otherIsoImg(256) + OTHER_GROUP_SVG
                : '<span class="cv-src-initials">' + escapeHtml(getInitials(g.title)) + '</span>') + '</div>'
            : '<div class="card-header-logo cv-plot" data-season="' + seasonOf(E) + '">' + plotTileHtml(g.name, E, 256) + '<img src="' + escapeHtml(resolveLogoUrlSync(g.def.image,
                document.body.classList.contains('dark-theme-body'), 256)) + '" data-logo-default="' + escapeHtml(g.def.image) + '" data-logo-iso="256" alt=""></div>');
        // (split: the parts of the stake stand under the chart in place of its smallest and largest value)
        const chartHtml = (name, split, layers) => {
            if (m.historyState !== 'ok') return '';
            const id = 'cv-src-chart-' + (++cvChartSeq);
            charts.push({ id, points: series(name), group: name, split: !!split, layers: layers || null });
            return '<div class="interactive-chart-container" id="' + id + '"></div>';
        };
        // Head cells: the stake of this staker here and its share of the validator.
        const heads = g => {
            const sol = lamportsToSol(g.active);
            const shown = cardSol(sol);
            return headCellsHtml([
                { icon: 'active-stake', label: isOut(g.out) ? outTag(g.out) : 'Active stake', value: sol > 0 ? shown.text : '0',
                    tip: (isPast || !shown.exact || isOut(g.out)) ? 'Active stake' + (isPast ? ' in epoch ' + E : '') + ': ' + formatNumber(sol, 2) + ' SOL' +
                        (isOut(g.out) ? '\nOf it ' + outBy(g.name) + ': ' + formatNumber(lamportsToSol(g.out), 2) + ' SOL, ' + outWords(g.out, g.stay, isPast) : '') : '' },
                { icon: 'share', label: 'Share of validator', value: g.past ? '0%' : pct(g), tip: isPast ? 'Share of the validator stake in epoch ' + E : '' }
            ]);
        };
        // The largest stake of a staker here over the history, with its epoch
        // (a shorter label where the cell shares its row with another one).
        const peakCell = (value, epoch, alone) => ({ icon: 'peak-stake', label: epoch === null ? 'Peak stake' : (alone ? 'Peak, epoch ' : 'Peak in ') + epoch,
            value: epoch === null ? '-' : formatCompact(value), zero: epoch === null,
            tip: epoch === null ? '' : 'Largest stake from this staker here: ' + formatNumber(value, 2) + ' SOL in epoch ' + epoch });
        // Under the chart: the stake on the move, the change since the epoch
        // before, then the number of stake accounts - or, where the history
        // has no count for the epoch, the peak of this staker here.
        const cells = g => {
            const d = g.delta === null ? null : cvSignedSol(g.delta);
            const out = [flowCell('activating', 'Activating', g.activating, isPast ? E : null),
                flowCell('deactivating', 'Deactivating', g.deactivating, isPast ? E : null),
                { icon: 'change', label: 'Change vs ' + (E - 1), value: d ? d.text : '-', cls: d ? d.cls : '', zero: !d || d.text === '0',
                    tip: d ? 'Active stake against epoch ' + (E - 1) + ': ' + (g.delta > 0 ? '+' : '') + formatNumber(lamportsToSol(g.delta), 2) + ' SOL' : '' }];
            if (g.count !== null) {
                out.push({ icon: 'stake-accounts', label: 'Stake accounts', value: formatNumber(g.count) });
            } else {
                const top = seriesFull(g.name).reduce((a, p) => (p.value > a.value ? p : a), { value: 0, epoch: null });
                out.push(peakCell(top.value, top.epoch));
            }
            return out;
        };
        const cardHtml = (whole) => { const x = ownerPicked(whole); const g = x || whole; return '<div class="sp-block sp-group-card cv-src-card' + (stateOf(g) ? ' is-' + stateOf(g) : '') + '"' + (whole.parts ? ' data-owner="' + escapeHtml(whole.name) + '"' : '') + '><div class="card-header"><a class="cv-src-link" data-cv-nav href="' + href(g) +
            '" data-cv-tip="' + goTip(g) + '">' + logoHtml(g) + '<span class="pool-name">' + cvLinkLabelHtml(g.title) + '</span></a>' + stateTag(g) + corner(g) + '</div>' +
            '<div class="card-body"><div class="card-main-content">' + heads(g) + chartHtml(g.name, whole.parts || g.plan, whole.parts ? hillLayers((x ? [x] : whole.parts).map(y => y.name), series) : null) + (whole.parts ? ownerPartsHtml(whole.parts.map(y => ({ name: y.name, total_active_lamports: y.active })), E, '', x ? x.name : '') : '') + (g.plan && !whole.parts ? planPartsHtml(g.plan, true) : '') + microCellsHtml(cells(g)) + '</div></div></div>'; };
        const pastCardHtml = p => '<div class="sp-block sp-group-card cv-src-card is-past"><div class="card-header"><div class="cv-src-link">' +
            logoHtml(p) + '<span class="pool-name">' + escapeHtml(p.title) + '</span></div></div>' +
            '<div class="card-body"><div class="card-main-content"><div class="cv-vd-past-line">' + pastStatus(p) + '</div>' + heads(p) +
            chartHtml(p.name) + microCellsHtml([peakCell(lamportsToSol(p.peak), p.peakEpoch, true)]) + '</div></div></div>';
        const anyCard = g => (g.past ? pastCardHtml(g) : cardHtml(g));
        let html = '';
        if (sortKey === 'category') {
            html = '<div class="cv-cat-flow">';
            cats.forEach(cat => {
                const inCat = ordered.filter(g => g.category === cat);
                const n = inCat.length;
                if (!n) return;
                html += '<div class="category-section cv-cat-n' + Math.min(n, 3) + '"><div class="category-header"><div class="title">' + escapeHtml(categoryName(cat)) +
                    '</div><div class="meta">' + cvEntries(n) + '</div></div><div class="sp-groups-grid">' +
                    inCat.map(anyCard).join('') + '</div></div>';
            });
            html += '</div>';
        } else {
            html = '<div class="sp-groups-grid cv-vd-flat-grid">' + ordered.map(anyCard).join('') + '</div>';
        }
        body.innerHTML = filterHtml + html + smallHtml + countsNote;
        plotsReady(body);
        charts.forEach(c => cvRenderEpochChart(document.getElementById(c.id), c.points,
            { height: c.split ? 70 : 76, grid: CV_GRID_LINES, zeroBreak: true, highlightEpoch: E, onPick: cvVdSelectEpoch, hill: c.group, layers: c.layers, stats: !c.split }));
    }

    // ---------- shared pieces of the page ----------
    // Profile fields of a validator that left: the newest full snapshot in
    // memory that still has it (a visitor who came from an old epoch has one).
    function cvFindLoadedInfo(vote) {
        const epochs = Array.from(epochMap.keys()).sort((a, b) => Number(b) - Number(a));
        for (const ep of epochs) {
            const snap = epochMap.get(ep);
            if (!snap || snap.__aggregated || !Array.isArray(snap.validators)) continue;
            const row = snap.validators.find(v => v.info && v.info.vote_pubkey === vote);
            if (row) return row.info;
        }
        return null;
    }
    function cvVdAvatarHtml(m) {
        return (m.iconUrl && !brokenImages.has(m.iconUrl))
            ? '<img class="validator-image" src="' + escapeHtml(m.iconUrl) + '" alt="" data-fb-name="' +
              escapeHtml(m.displayName) + '" data-fb-key="' + escapeHtml(m.identity) + '">'
            : createFallbackImage(m.displayName, m.identity);
    }
    // Pools of one epoch: shown (reach the 0.1 SOL threshold) and small.
    // The programs of one owner stand as one staker while two of them hold
    // stake here; what each of them gives stays inside (parts).
    function cvFoldSources(list) {
        const done = new Set();
        const out = [];
        list.forEach(g => {
            const key = cvFolds(g.name);
            const parts = key ? list.filter(x => cvFolds(x.name) === key).sort((a, b) => b.active - a.active) : [];
            if (parts.length < 2) { out.push(g); return; }
            if (done.has(key)) return;
            done.add(key);
            const def = cvOwnerDef(cvOwners.get(key));
            const sum = k => parts.reduce((a, x) => a + (x[k] || 0), 0);
            out.push({ name: key, parts, def, title: cvOwners.get(key).name, category: def.category || 'OTHER', active: sum('active'), activating: sum('activating'), deactivating: sum('deactivating'), out: sum('out'), stay: sum('stay'),
                count: parts.some(x => x.count === null) ? null : sum('count') });
        });
        return out;
    }
    // The stake a group, or an owner with all its programs, had in an epoch.
    const cvHeldIn = (e, name) => { const of = cvMembers(name); return e.groups.reduce((a, x) => a + (of.indexOf(x.name) >= 0 ? x.active : 0), 0); };
    function cvEntrySources(m, entry) {
        const all = entry.groups.map(g => {
            const def = cvSourceDef(g.name);
            return { name: g.name, active: g.active, activating: g.activating, deactivating: g.deactivating,
                count: g.count, out: g.out || 0, stay: g.stay || 0, def, title: cvSourceTitle(g.name, def), category: kindOf(def) };
        });
        return {
            all,
            shown: cvFoldSources(all.filter(g => meetsStakeThreshold(g.active, g.activating))),
            small: all.filter(g => !meetsStakeThreshold(g.active, g.activating) &&
                (g.active > 0 || g.activating > 0 || g.deactivating > 0)).sort((a, b) => b.active - a.active)
        };
    }
    // History of one pool in this validator. It starts where the pool
    // enters the system (as its chart on the main page does), not at the
    // validator's first epoch: before that the pool did not exist here.
    function cvSourceSeries(m, name, full) {
        const of = cvMembers(name);
        const first = full ? m.epochs[0]
            : m.epochs.find(e => e.groups.some(s => of.indexOf(s.name) >= 0 && (s.active > 0 || s.activating > 0)));
        if (!first) return [];
        return m.epochs.filter(e => e.epoch >= first.epoch).map(e => ({ epoch: e.epoch, ts: e.ts, value: lamportsToSol(cvHeldIn(e, name)) }));
    }
    // Small static line for a table row; a missing epoch breaks the line.
    function cvMiniSpark(points, markEpoch) {
        if (!points || points.length < 2) return '';
        const W = 120;
        const H = 28;
        const P = 3;
        const e0 = points[0].epoch;
        const e1 = points[points.length - 1].epoch;
        const vals = points.map(p => p.value);
        const hi = Math.max.apply(null, vals);
        const lo = scaleFrom(Math.min.apply(null, vals), hi);
        const even = hi > 0 && scaleFlat(lo, hi);
        const span = (hi - lo) || 1;
        const x = p => ((p.epoch - e0) / ((e1 - e0) || 1)) * W;
        const y = p => H - P - (even ? 0.6 : (p.value - lo) / span) * (H - 2 * P);
        // Epochs with stake draw the line; epochs without it a grey dashed one.
        let held = '';
        let idle = '';
        points.forEach((p, i) => {
            const prev = i > 0 ? points[i - 1] : null;
            const zero = !(p.value > 0);
            const joined = !!prev && p.epoch - prev.epoch === 1 && !(prev.value > 0) === zero;
            const cmd = (joined ? 'L' : 'M') + x(p).toFixed(1) + ',' + y(p).toFixed(1) + ' ';
            if (zero) idle += cmd; else held += cmd;
        });
        const mark = (markEpoch !== undefined && markEpoch !== null && Number(markEpoch) !== e1)
            ? points.find(p => p.epoch === Number(markEpoch)) : null;
        return '<svg class="cv-mini-spark" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' +
            (idle ? '<path class="cv-mini-idle" d="' + idle + '"/>' : '') + (held ? '<path d="' + held + '"/>' : '') +
            (mark ? '<path class="cv-mini-mark" d="M' + x(mark).toFixed(1) + ',' + y(mark).toFixed(1) + ' h0.01"/>' : '') + '</svg>';
    }
    function cvSourceValue(g, key) {
        if (key === 'name') return g.title.toLowerCase();
        if (key === 'activating') return g.activating;
        if (key === 'deactivating') return g.deactivating;
        if (key === 'accounts') return g.count === null ? -1 : g.count;
        if (key === 'change') return g.delta === null ? 0 : g.delta;
        return g.active;
    }
    function cvVdRerenderPools() {
        const m = cvVd;
        if (!m) return;
        const idx = m.epochs.findIndex(e => e.epoch === m.selectedEpoch);
        const entry = idx >= 0 ? m.epochs[idx] : null;
        cvRichTips.clear();
        cvVdRenderSources(m, entry, idx);
    }

    // ---------- colours ----------
    // Colours of the stakers: the same staker has the same colour on the page
    // of every validator, near to the colour of its logo and apart from the
    // others it meets most often. A staker without a colour of its own takes
    // the next free one of the palette, in the order the stakers first appear
    // (see poolColors in cvBuildModel), so a colour never changes with the epoch.
    const STAKER_COLORS = {
        SFDP_STAKE: '#9945FF', SF_INCENTIVE: '#6D5DF6', SF_DISCRETIONARY: '#C58CFF', JITO_POOL: '#14C99B',
        MARINADE: '#0E9AA7', MAR_SELECT: '#6CCFD6', BLAZESTAKE: '#22B8FF', VAULT_POOL: '#FF6A1F', JPOOL_POOL: '#F7C81E',
        PHASE_POOL: '#5B8CFF', STKE_POOL: '#FF5C8A', JAG_POOL: '#C98A1B', DYNO_POOL: '#8C5A3C', SHINOBI_POOL: '#D64545',
        DEFIN_POOL: '#E055C8', FIREDANCER: '#7BC043', DOUBLEZERO: '#4A5FA5', EDGEVANA: '#1F5FBF', SELF_STAKE: '#9A8F3C', BOND_STAKE: '#6B8E9F',
        BINANCE_POOL: '#F0B90B', JUPITER_POOL: '#8BC34A', BIG_CURRENT_LOCKED: '#5D7183', BIG_OLD_ONCE_LOCKED: '#A9B7C2', DFDVSOL_POOL: '#D97757', SANCTUM_POOL: '#FF5A5A',
        PHANTOM_POOL: '#AB9FF2', BYBIT_POOL: '#F79A3E', HELIUS_POOL: '#FF7A45', MEXC_POOL: '#3355CC', BITGET_POOL: '#3FD0D8',
        COINBASE: '#0052FF', KRAKEN: '#5741D9', UPBIT: '#2456B8', OKX: '#4B5563', BINANCE_STAKING: '#C99700', BITHUMB: '#F47521', GEMINI: '#00B8D4', ROBINHOOD: '#7FB800', COINSPOT: '#F2A900', JUPITER_PERPS: '#5FA777', FOUNDERS_NINE: '#C9A227', FOUNDERS_THREE: '#E6CB73', OTHER: '#8A94A6',
        // (the smaller ones: the main colour of the logo)
        DRIFT_POOL: '#5FA4DB', GATE_SOL: '#3078DB', FORWARD_SOL: '#4D5663', HYLO_SOL: '#6C7A89', AXIOM_SOL: '#224199', BULK_SOL: '#5B6B7A', PRISMA_SOL: '#2C5CCA', RAKURAI_SOL: '#3095DB', RAIKU_SOL: '#7B6FD6',
        SAVE_SOL: '#DB6730', SFSOL_LST: '#254A94', THETA_SOL: '#926E48', CORVUS_SOL: '#5A5F73', BONK_POOL: '#DBC530', BACKPACK_POOL: '#DB3E3A', CRYPTO_COM_POOL: '#1F3C88', JAPAN_SOL: '#D23B4B',
        HANABI_POOL: '#2FB79C', LANTERN_POOL: '#D8B630', SHARK_POOL: '#2CB3A8', SOLAYER_POOL: '#1F8C7A', STARKE_POOL: '#26AF9D', STAR_POOL: '#D62F6B', STRONGHOLD_POOL: '#A9C22F', ZIPPY_STAKE: '#2BB2C1', ADRA_POOL: '#2CA7C8',
        DAO_POOL: '#DBAA30', EVERSOL_STAKE: '#304EDB', LAINE_POOL: '#6D7785', LAYER33_POOL: '#4A4F5A', LIDO_POOL: '#30B1DB', MANGO_SOL: '#DBAE30', MARGINFI_POOL: '#B4C24A', PICO_POOL: '#D9A72C', SOCEAN_POOL: '#DB4775',
        ID_STAKE: '#C98F2B', MINOR_POOL: '#9AA3AF', ALAMEDA_MAIN: '#7A8794', ALAMEDA_PLUS: '#98A3AD'
    };
    const CV_PALETTE = ['#FF8A4C', '#2FA37C', '#EC5F8A', '#8BC34A', '#B07AA1', '#5AA9A1', '#A3714F', '#7C6CF2', '#C2B23A', '#F28E9C',
        '#86BCB6', '#D9534F', '#6C8EF5', '#D4A6C8', '#9C755F', '#A3A948'];
    function cvPaletteColor(i) {
        if (i < CV_PALETTE.length) return CV_PALETTE[i];
        return 'hsl(' + Math.round((i * 137.508) % 360) + ', 62%, ' + (i % 2 ? 58 : 46) + '%)';
    }
    function cvPoolColor(m, name) {
        if (name === 'OTHER') return '#8A94A6';
        return (m.poolColors && m.poolColors.get(name)) || '#B8C0CC';
    }

    // ---------- tooltips of the metric cards ----------
    // The sign of a measure in a tooltip row: an icon of the set. later: the
    // markup waits hidden in the page (the tooltip of a pool in the
    // validators list is written with its row), so the image gets its address
    // only when the tooltip opens - a hidden image would load all the same.
    function cvTipIco(name, later) {
        return '<img class="cv-tip-ico" ' + (later ? 'data-cv-src' : 'src') + '="/brand/icons/' + name +
            '.webp" alt="" aria-hidden="true" width="48" height="48" decoding="async">';
    }
    function cvTipRow(logoHtml, name, valueHtml, cls) {
        return '<div class="cv-flow-row">' + (logoHtml || '') + '<span class="cv-flow-name">' + escapeHtml(name) + '</span>' +
            '<span class="cv-flow-val' + (cls ? ' ' + cls : '') + '">' + valueHtml + '</span></div>';
    }
    function showCvVdTip(el) {
        const m = cvVd;
        if (!m) return;
        if (cvPinnedTip && cvPinnedTip.__card === el) return;
        const kind = el.getAttribute('data-cv-vdtip');
        const entry = m.epochs.find(e => e.epoch === m.selectedEpoch);
        if (!entry) return;
        const E = entry.epoch;
        const isPast = E !== Number(latestEpochNumber);
        const inEpoch = isPast ? ' in epoch ' + E : '';
        const title = text => '<div class="pool-tooltip-title">' + escapeHtml(text) + '</div>';
        const more = text => '<div class="cv-flow-more">' + escapeHtml(text) + '</div>';
        const LIMIT = 12;
        let html = '';
        if (kind === 'activating' || kind === 'deactivating') {
            const up = kind === 'activating';
            const rows = cvEntrySources(m, entry).all.filter(g => g[kind] >= MIN_ACTIVE_STAKE).sort((a, b) => b[kind] - a[kind]);
            html = title((up ? 'Activating' : 'Deactivating') + ' by staker' + inEpoch);
            if (!rows.length) html += more('Nothing above ' + lamportsToSol(MIN_ACTIVE_STAKE) + ' SOL');
            rows.slice(0, LIMIT).forEach(g => {
                html += cvTipRow(cvSourceLogoMini(g), g.title, '<i class="fas ' + (up ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down') +
                    '" aria-hidden="true"></i>' + formatCompact(lamportsToSol(g[kind])), up ? 'is-up' : 'is-down');
            });
            if (rows.length > LIMIT) html += more('and ' + (rows.length - LIMIT) + ' more');
        } else if (kind === 'stake') {
            const rows = cvEntrySources(m, entry).shown.slice().sort((a, b) => b.active - a.active);
            html = title('Active stake by staker' + inEpoch);
            if (!rows.length) html += more('Nothing above ' + lamportsToSol(MIN_ACTIVE_STAKE) + ' SOL');
            rows.slice(0, LIMIT).forEach(g => {
                const share = entry.active > 0 ? g.active / entry.active * 100 : 0;
                html += cvTipRow(cvSourceLogoMini(g), g.title, formatCompact(lamportsToSol(g.active)) + '<span class="cv-tip-dim">' +
                    shareText(share) + '</span>');
            });
            if (rows.length > LIMIT) html += more('and ' + (rows.length - LIMIT) + ' more');
        } else if (kind === 'accounts') {
            const rows = cvEntrySources(m, entry).all.filter(g => g.count !== null && g.count > 0).sort((a, b) => b.count - a.count);
            html = title('Stake accounts by staker' + inEpoch);
            if (!rows.length) html += more('Counts per staker are recorded for the current epoch only');
            rows.slice(0, LIMIT).forEach(g => { html += cvTipRow(cvSourceLogoMini(g), g.title, formatNumber(g.count)); });
            if (rows.length > LIMIT) html += more('and ' + (rows.length - LIMIT) + ' more');
        } else if (kind === 'age') {
            const then = cvAgeAt(m, entry);
            const now = cvAgeNow(m);
            html = title('Vote account age');
            if (!then) {
                html += more(m.ageUnavailable ? 'Age unavailable right now' : 'No age data for this vote account');
            } else {
                if (E !== m.lastEpoch && now) {
                    html += cvTipRow('', 'In epoch ' + E, escapeHtml(cvAgeText(then)) + ' epochs') +
                        cvTipRow('', m.isActive ? 'Now' : 'In its last epoch', escapeHtml(cvAgeText(now)) + ' epochs');
                } else {
                    html += cvTipRow('', 'Epochs with votes', escapeHtml(cvAgeText(then)));
                }
                html += more('Counts the epochs in which this vote account voted');
            }
        } else if (kind === 'rank') {
            html = title('Stake rank' + inEpoch);
            html += cvTipRow('', 'By active stake', entry.rank ? '#' + formatNumber(entry.rank) : '-');
            const live = cvLiveSnapshot();
            if (entry.isLive && live) html += cvTipRow('', 'Validators in this epoch', formatNumber(live.validators.length));
            const ranked = m.epochs.filter(e => e.rank);
            if (m.historyState === 'ok' && ranked.length > 1) {
                const best = ranked.reduce((a, e) => (e.rank < a.rank ? e : a), ranked[0]);
                const worst = ranked.reduce((a, e) => (e.rank > a.rank ? e : a), ranked[0]);
                html += cvTipRow('', 'Best, epoch ' + best.epoch, '#' + formatNumber(best.rank)) +
                    cvTipRow('', 'Lowest, epoch ' + worst.epoch, '#' + formatNumber(worst.rank));
            }
        } else {
            return;
        }
        const who = m.shownName || m.displayName;
        cvShowTipHtml(el, '<div class="cv-tip-who">' + cvMiniLogoHtml(m.shownIcon, who, m.shownIdentity) + '<span>' + escapeHtml(who) + '</span></div>' + html);
    }

    // ---------- search: former names and inactive validators ----------
    // The validators index (former names, validators that left) loads the
    // first time someone searches; the list then filters again with it.
    function cvEnsureIndexForSearch(query) {
        if (!query || cvIndexData) return;
        loadValidatorsIndex().then(index => {
            if (!index || !searchQuery) return;
            const stalePill = document.getElementById('epoch-stale-pill');
            const epochSel = document.getElementById('epoch-select');
            const isStale = !!stalePill && stalePill.style.display !== 'none';
            const epoch = epochSel ? epochSel.value : null;
            filterValidators();
            sortValidators();
            updateValidatorStats(isStale, epoch);
            renderValidatorsListItems();
        });
    }
    // Validators that match the search but hold no stake now: listed under
    // the results, marked inactive, each a link to its page.
    function cvInactiveMatchesHtml() {
        if (!searchQuery || !cvIndexData || isPoolSearchMode) return '';
        const terms = splitSearchTerms(searchQuery).filter(t => t.length >= 2);
        if (!terms.length) return '';
        const shown = new Set(validatorsData.map(v => (v.info ? v.info.vote_pubkey : '')));
        const live = cvLiveSnapshot();
        const liveVotes = new Set(live ? live.validators.map(v => (v.info ? v.info.vote_pubkey : '')) : []);
        const hits = cvIndexData.validators.filter(r => {
            if (shown.has(r.vote) || liveVotes.has(r.vote)) return false;
            const text = [r.name || '', r.vote || '', r.identity || ''].concat(r.aliases || [], cvFormerIds(r)).join(' ').toLowerCase();
            return terms.some(t => text.includes(t));
        }).sort((a, b) => (b.last_epoch - a.last_epoch) || ((b.active_lamports || 0) - (a.active_lamports || 0)));
        if (!hits.length) return '';
        const LIMIT = 20;
        const rows = hits.slice(0, LIMIT).map(r => {
            const raw = String(r.name || '').trim();
            const name = hasRealName(raw) ? raw : shortenPubkey(raw || r.vote);
            const hit = cvNameHit(r.vote, raw, true);
            const href = escapeHtml(validatorHref(r.vote, null));
            const info = cvFindLoadedInfo(r.vote);
            const icon = [(info || {}).icon_url, r.icon_url].find(u => isValidHttpUrl(u) && !brokenImages.has(u)) || '';
            const initials = escapeHtml(getInitials(name, r.identity));
            return '<div class="cv-inactive-row">' +
                '<a class="cv-inactive-avatar" data-cv-nav href="' + href + '" tabindex="-1" aria-hidden="true">' +
                (icon ? '<img src="' + escapeHtml(icon) + '" data-mini="' + initials + '" alt="">' : initials) + '</a>' +
                '<div class="cv-inactive-main"><a class="cv-inactive-name cv-vlink" data-cv-nav href="' + href + '">' + escapeHtml(name) +
                CV_GO_SVG + '</a>' +
                (hit ? '<span class="cv-formerly">' + hit.label + ' <b>' + escapeHtml(hit.name) + '</b></span>' : '') +
                '<div class="cv-chipline">' + validatorKeySignsHtml(r.identity, r.vote) +
                '<div class="cv-inactive-chips"' + (r.last_epoch >= META_FIRST_EPOCH ? ' data-vote="' + escapeHtml(r.vote) + '"' : '') + '></div></div></div>' +
                '<span class="cv-inactive-meta">Inactive since epoch ' + (r.last_epoch + 1) + '</span>' +
                (r.active_lamports > 0 ? '<span class="cv-inactive-stake">' + (r.active_lamports >= 5e8 ? formatCompact(lamportsToSol(r.active_lamports)) : '&lt;1') + ' SOL in epoch ' + r.last_epoch + '</span>' : '') + '</div>';
        }).join('');
        return '<div class="cv-inactive-block"><div class="cv-inactive-head"><i class="fas fa-power-off" aria-hidden="true"></i>Inactive validators (' +
            hits.length + ')<span>no stake in the current epoch; each page keeps the history</span></div>' + rows +
            (hits.length > LIMIT ? '<div class="cv-inactive-more">and ' + (hits.length - LIMIT) + ' more: add letters to narrow the search</div>' : '') + '</div>';
    }
    // Vote account age of a list row: registry value + 1 once it has credits
    // in the epoch of the snapshot.
    function cvListAge(v, atEpoch) {
        const meta = v ? v.meta : null;
        if (meta && typeof meta.validator_age === 'number') {
            return { value: meta.validator_age + (meta.epoch_credits > 0 ? 1 : 0), isMin: meta.validator_age_is_min === true };
        }
        // Snapshots before epoch 1043 carry no age: estimate it from the
        // registry value in the validators index, minus the epochs since.
        const row = (cvIndexByVote && v && v.info) ? cvIndexByVote.get(v.info.vote_pubkey) : null;
        // (atEpoch: the epoch of a pool page; the validators list has its own)
        const at = atEpoch === undefined ? validatorsListEpoch : Number(atEpoch);
        if (!row || typeof row.validator_age !== 'number' || !isFinite(at)) return null;
        const since = Math.max(0, Number(row.validator_age_epoch) - at);
        return { value: Math.max(0, row.validator_age - since), isMin: row.validator_age_is_min === true, approx: true };
    }
    // The age chip joins the meta chips of a row in the Age sort mode of a
    // list (the validators list and the list of a pool page). a: cvListAge().
    function cvWithAgeChip(html, a) {
        const tip = !a ? 'No age data for this vote account'
            : (a.approx ? 'Estimated age in this epoch: the current age minus the epochs since. Exact for a validator that voted in every one of them.'
                : 'Vote account age: ' + cvAgeText(a) + ' epochs with votes');
        // (the wrapper is a line of its own under the chips and the keys:
        // every row of the Age order has the same two lines)
        const chip = '<span class="cv-age-line"><span class="cv-chip cv-chip-age' + (a ? '' : ' is-missing') + '" data-cv-tip="' + escapeHtml(tip) +
            '"><span class="cv-seg"><i class="fas fa-hourglass-half" aria-hidden="true"></i>' +
            (a ? (a.approx ? '~' : '') + escapeHtml(cvAgeText(a)) + ' ep' : '-') + '</span></span></span>';
        return html ? html.replace(/<\/div>$/, chip + '</div>') : '<div class="cv-meta">' + chip + '</div>';
    }
    // Meta chips of a row of the validators list.
    function cvListMetaHtml(v) {
        const html = buildMetaChipsHtml(v.meta, validatorsScriptInfo);
        if (validatorsSortMode !== 'age' || !validatorsHasAge) return html;
        return cvWithAgeChip(html, cvListAge(v));
    }

    // ---------- round 3 helpers ----------
    // The validator's row in the full snapshot of an epoch, when that
    // snapshot is in memory.
    function cvLoadedRowAt(vote, epoch) {
        const snap = epochMap.get(Number(epoch));
        if (!snap || snap.__aggregated || !Array.isArray(snap.validators)) return null;
        return snap.validators.find(v => v.info && v.info.vote_pubkey === vote) || null;
    }
    // Website button and description of the header (the current ones, or
    // those of the selected epoch when its full snapshot is in memory).
    function cvVdSetProfile(website, detailsText) {
        const site = document.getElementById('cv-vd-website');
        if (site) {
            if (website) {
                site.href = website;
                site.classList.remove('pool-official-link-hidden');
            } else {
                site.removeAttribute('href');
                site.classList.add('pool-official-link-hidden');
            }
        }
        const details = document.getElementById('cv-vd-details');
        if (!details || details.__cvText === detailsText) return;
        details.__cvText = detailsText;
        details.innerHTML = detailsText
            ? '<div class="pool-details"><div class="desc-wrap" style="--desc-lines:3" role="button" tabindex="0"><p class="desc-text">' +
              escapeHtml(detailsText) + '</p></div></div>'
            : '';
        if (detailsText) initDescriptionCollapsers(details);
    }
    function cvAvatarHtml(iconUrl, name, key) {
        return (iconUrl && !brokenImages.has(iconUrl))
            ? '<img class="validator-image" src="' + escapeHtml(iconUrl) + '" alt="" data-fb-name="' + escapeHtml(name) +
              '" data-fb-key="' + escapeHtml(key || '') + '">'
            : createFallbackImage(name, key || '');
    }
    // Pools that hold no stake with this validator in the selected epoch but
    // did in another one. before = the latest earlier epoch with stake,
    // after = the first later one.
    function cvPastPools(m, entry, shown) {
        const present = new Set([].concat(...shown.map(g => [g.name].concat((g.parts || []).map(x => x.name)))));
        const acc = new Map();
        m.epochs.forEach(e => e.groups.forEach(g => {
            if (present.has(g.name) || !meetsStakeThreshold(g.active, g.activating)) return;
            let a = acc.get(g.name);
            if (!a) {
                const def = cvSourceDef(g.name);
                a = { name: g.name, def, title: cvSourceTitle(g.name, def), category: kindOf(def), past: true,
                    active: 0, activating: 0, deactivating: 0, count: null, before: null, after: null, peak: 0, peakEpoch: e.epoch };
                acc.set(g.name, a);
            }
            if (e.epoch < entry.epoch) a.before = e.epoch;
            else if (e.epoch > entry.epoch && a.after === null) a.after = e.epoch;
            if (g.active > a.peak) { a.peak = g.active; a.peakEpoch = e.epoch; }
        }));
        return Array.from(acc.values()).sort((a, b) => b.peak - a.peak);
    }
    // A click on a metric card or on a bubble pins its tooltip: it stays,
    // becomes solid and selectable, until a click elsewhere, a scroll or
    // Escape. The element it belongs to is marked while it is open.
    let cvPinnedTip = null;
    function cvVdUnpinTip() {
        if (cvPinnedTip) {
            if (cvPinnedTip.__card) cvPinnedTip.__card.classList.remove('is-picked');
            cvPinnedTip.remove();
        }
        cvPinnedTip = null;
    }
    // What a click pins a tooltip to: a metric card, a bubble, or - on a
    // phone, where the Stakers table keeps fewer columns - a row of that
    // table (not its links and buttons).
    const CV_NARROW_TABLE = window.matchMedia ? window.matchMedia('(max-width: 768px)') : null;
    function cvPinTarget(t) {
        if (!t || !t.closest) return null;
        const card = t.closest('[data-cv-vdtip], [data-cv-pin], [data-cv-pbub], [data-egg]');
        if (card) return card;
        const row = t.closest('.cv-st-row[data-cv-rowtip]');
        if (!row || !CV_NARROW_TABLE || !CV_NARROW_TABLE.matches) return null;
        // (the name and the logo of a staker open the details too: a finger
        // goes for the name first, and the details hold the link to the page
        // of the staker; the other links and buttons of a row keep their own action)
        const control = t.closest('a, button');
        return (!control || control.matches('a.cv-vd-src-name, a.cv-st-logo')) ? row : null;
    }
    function cvVdPinTip(card) {
        const same = cvPinnedTip && cvPinnedTip.__card === card;
        cvVdUnpinTip();
        if (same) return;
        if (card.hasAttribute('data-cv-rich')) showCvRichTip(card);
        else if (card.hasAttribute('data-cv-pbub')) showPoolBubTip(card);
        else if (card.hasAttribute('data-egg')) showEggTip(card);
        else if (card.hasAttribute('data-cv-rowtip')) cvShowTipHtml(card, cvRichTips.get(card.getAttribute('data-cv-rowtip')) || '');
        else showCvVdTip(card);
        const tip = document.getElementById('dynamic-pool-tooltip');
        if (!tip) return;
        tip.id = 'cv-pinned-tip';
        tip.classList.add('is-pinned');
        // (the pinned form is taller - it shows its link - so it takes its
        // place again and stays clear of the element it belongs to)
        positionTip(card, tip);
        tip.__card = card;
        card.classList.add('is-picked');
        cvPinnedTip = tip;
    }
    // ---------- bubbles of the stakers block ----------
    // Lays the bubbles of a map out. Sizes follow the room there is; places
    // come from packing: the largest bubble stands in the middle and every
    // next one takes the free place nearest to it, searched along a spiral
    // that is wider than tall on a wide screen. No physics: the places are
    // computed once per width (the order in the markup is largest first).
    function cvBubblesLayout(map) {
        const W = map.clientWidth;
        if (!W) return;
        map.__cvW = W;
        const bubs = Array.from(map.querySelectorAll('.cv-bub'));
        if (!bubs.length) { map.style.height = ''; return; }
        const wide = W >= 780;
        const mid = !wide && W >= 560;
        // (data-fit: a map that may hold a hundred bubbles - the validators
        // of a pool. Its largest diameter follows the room there is, so the
        // map stays about a screen tall: the bubbles get half of the area of
        // a box as wide as the map and as tall as that screen.)
        const fit = map.hasAttribute('data-fit');
        // (crowd: a map of more than a hundred bubbles - a visitor asked for
        // more. Its small bubbles get less room and its large ones keep
        // theirs, so the sizes still tell the amounts apart: the smallest
        // diameter goes from 34 px at a hundred bubbles to 18 px at five
        // hundred, and the largest one is allowed to stay 40 px further away.)
        const crowd = fit ? Math.max(0, Math.min(1, (bubs.length - 100) / 400)) : 0;
        const dMin = fit ? Math.round(34 - 16 * crowd) : 46;
        let dMax = wide ? 190 : (mid ? 156 : Math.max(100, Math.min(136, Math.round(W * 0.42))));
        if (fit) {
            const ts = bubs.map(el => Number(el.getAttribute('data-t') || 0));
            const room = W * Math.min(wide ? 0.58 * W : (mid ? 0.95 * W : 2.1 * W), 760) * 0.5;
            const area = d => ts.reduce((sum, t) => { const x = dMin + (d - dMin) * t; return sum + x * x; }, 0) * Math.PI / 4;
            const dFloor = dMin + 14 + 40 * crowd;
            while (dMax > dFloor && area(dMax) > room) dMax *= 0.95;
            dMax = Math.round(dMax);
        }
        const PAD = fit && bubs.length > 40 ? (crowd > 0.5 ? 4 : 5) : (wide || mid ? 10 : 7);
        const ratio = wide ? 1.85 : (mid ? 1.45 : 0.92);
        const half = W / 2;
        const placed = [];
        let fitFrom = 0;
        bubs.forEach((el, i) => {
            const r = Math.round(dMin + (dMax - dMin) * Number(el.getAttribute('data-t') || 0)) / 2;
            let x = 0;
            let y = 0;
            if (i > 0 && fit) {
                // (a map that fits its room holds many small bubbles: the
                // search goes along a tight spiral - turns 8 px apart, a look
                // every 8 px of the way - and starts a little inside the place
                // of the bubble before, where the free room begins)
                let rad = Math.max(2, fitFrom - 70);
                let ang = i * 2.399963;
                for (let s = 0; s < 26000; s++) {
                    const turn = 8 / rad;
                    ang += turn;
                    rad += 8 * turn / 6.2832;
                    const px = Math.cos(ang) * rad * ratio;
                    const py = Math.sin(ang) * rad;
                    if (Math.abs(px) + r > half) continue;
                    let free = true;
                    for (let k = 0; k < placed.length; k++) {
                        const p = placed[k];
                        const min = p.r + r + PAD;
                        if ((p.x - px) * (p.x - px) + (p.y - py) * (p.y - py) < min * min) { free = false; break; }
                    }
                    if (free) { x = px; y = py; fitFrom = rad; break; }
                }
            } else if (i > 0) {
                const a0 = i * 2.399963; // (the golden angle: every bubble starts its search in a direction of its own)
                for (let s = 1; s < 9000; s++) {
                    const rad = s * 0.75;
                    const px = Math.cos(a0 + s * 0.21) * rad * ratio;
                    const py = Math.sin(a0 + s * 0.21) * rad;
                    if (Math.abs(px) + r > half) continue;
                    let free = true;
                    for (let k = 0; k < placed.length; k++) {
                        const p = placed[k];
                        const min = p.r + r + PAD;
                        if ((p.x - px) * (p.x - px) + (p.y - py) * (p.y - py) < min * min) { free = false; break; }
                    }
                    if (free) { x = px; y = py; break; }
                }
            }
            placed.push({ x, y, r });
        });
        // Then the bubbles draw together: each one creeps towards the middle
        // (or slides along a neighbour) while it touches nothing.
        const freeAt = (i, px, py) => {
            const r = placed[i].r;
            if (Math.abs(px) + r > half) return false;
            for (let k = 0; k < placed.length; k++) {
                if (k === i) continue;
                const p = placed[k];
                const min = p.r + r + PAD;
                if ((p.x - px) * (p.x - px) + (p.y - py) * (p.y - py) < min * min) return false;
            }
            return true;
        };
        const order = placed.map((p, i) => i).slice(1).sort((a, b) =>
            Math.hypot(placed[a].x / ratio, placed[a].y) - Math.hypot(placed[b].x / ratio, placed[b].y));
        for (let pass = 0; pass < 140; pass++) {
            let moved = false;
            for (let n = 0; n < order.length; n++) {
                const i = order[n];
                const p = placed[i];
                const gx = p.x / (ratio * ratio);
                const len = Math.hypot(gx, p.y);
                if (len < 0.5) continue;
                const sx = -gx / len * 1.5;
                const sy = -p.y / len * 1.5;
                if (freeAt(i, p.x + sx, p.y + sy)) { p.x += sx; p.y += sy; moved = true; }
                else if (Math.abs(sy) > 0.2 && freeAt(i, p.x, p.y + sy)) { p.y += sy; moved = true; }
                else if (Math.abs(sx) > 0.2 && freeAt(i, p.x + sx, p.y)) { p.x += sx; moved = true; }
            }
            if (!moved) break;
        }
        if (fit) {
            // A map that fits its room settles once more: every bubble sinks
            // towards the middle row while it has room, stepping sideways
            // around a neighbour - the many small bubbles of a pool stand
            // close, and the map is no taller than it has to be. (Every step
            // brings a bubble nearer to the middle row, so this ends.)
            const byRow = placed.map((p, i) => i).sort((a, b) => Math.abs(placed[a].y) - Math.abs(placed[b].y));
            for (let pass = 0; pass < 260; pass++) {
                let moved = false;
                for (let n = 0; n < byRow.length; n++) {
                    const i = byRow[n];
                    const p = placed[i];
                    if (i === 0 || Math.abs(p.y) < 1.5) continue;
                    const sy = p.y > 0 ? -1.5 : 1.5;
                    const sx = p.x > 0 ? -1.5 : 1.5;
                    if (freeAt(i, p.x, p.y + sy)) { p.y += sy; moved = true; }
                    else if (freeAt(i, p.x + sx, p.y + sy)) { p.x += sx; p.y += sy; moved = true; }
                    else if (freeAt(i, p.x - sx, p.y + sy)) { p.x -= sx; p.y += sy; moved = true; }
                }
                if (!moved) break;
            }
        }
        let top = Infinity;
        let bottom = -Infinity;
        let left = Infinity;
        let right = -Infinity;
        placed.forEach(p => {
            top = Math.min(top, p.y - p.r); bottom = Math.max(bottom, p.y + p.r);
            left = Math.min(left, p.x - p.r); right = Math.max(right, p.x + p.r);
        });
        const EDGE = 16;
        const shift = -(left + right) / 2; // (the cluster stands in the middle of the map)
        map.style.height = Math.ceil(bottom - top + 2 * EDGE) + 'px';
        bubs.forEach((el, i) => {
            const p = placed[i];
            el.style.setProperty('--d', (p.r * 2) + 'px');
            el.style.left = (half + p.x + shift - p.r).toFixed(1) + 'px';
            el.style.top = (p.y - p.r - top + EDGE).toFixed(1) + 'px';
            el.classList.toggle('is-small', p.r * 2 < 84);
            el.classList.toggle('is-tiny', p.r * 2 < 30);
        });
    }
    // ---------- bubbles of a pool page ----------
    // The validators of a pool as bubbles of the same glass: a bubble is a
    // validator (its avatar inside), sized by the stake of this pool with it
    // (the root of its part of the largest one, so areas follow amounts and
    // a large allocation stands out; a small part is the order of magnitude,
    // which keeps the smallest stake easy to tap), tinted by the stake on
    // the move as strongly as it moves (against the largest movement on the
    // map, or a quarter of a percent of the stake of the pool when every
    // movement is smaller), with a dashed rim when the whole stake arrives
    // or leaves. list: the validators to show, the largest first.
    const CV_BUB_STATE = { ' is-activating-only': ' is-new', ' is-activating is-deactivating': ' is-both', ' is-activating': ' is-up',
        ' is-exiting': ' is-exit', ' is-deactivating': ' is-down' };
    let poolBubBy = null;                   // one part of the stake is chosen: the sizes stand for it
    let poolBubParts = [];
    const cvPoolBubWeight = v => (poolBubBy ? poolBubBy(v) : (v.poolStake.active_lamports || 0) + (v.poolStake.activating_lamports || 0));
    function cvPoolBubblesHtml(list) {
        const moveOf = v => (v.poolStake.activating_lamports || 0) + (v.poolStake.deactivating_lamports || 0);
        const top = list.reduce((a, v) => Math.max(a, cvPoolBubWeight(v)), 1);
        const topMove = list.reduce((a, v) => Math.max(a, moveOf(v)), poolBubblesTotal * 0.0025);
        const strength = v => (topMove > 0 ? Math.min(1, Math.sqrt(moveOf(v) / topMove)) : 0);
        const span = top > MIN_ACTIVE_STAKE ? Math.log(top / MIN_ACTIVE_STAKE) : 0;
        const sizeOf = v => {
            const w = cvPoolBubWeight(v);
            if (!(w > 0)) return 0;
            const order = span > 0 ? Math.max(0, Math.min(1, Math.log(Math.max(w, MIN_ACTIVE_STAKE) / MIN_ACTIVE_STAKE) / span)) : 1;
            return 0.85 * Math.sqrt(w / top) + 0.15 * order;
        };
        return list.map((v, i) => {
            const ps = v.poolStake;
            const ring = poolBubBy ? { cls: '', share: null, activatingOnly: false } : poolBadgeRing(ps.active_lamports || 0, ps.activating_lamports || 0, ps.deactivating_lamports || 0);
            const state = CV_BUB_STATE[ring.cls] || '';
            const raw = cleanText(v.info.name).trim();
            const name = hasRealName(raw) ? raw : shortenPubkey(raw || v.info.vote_pubkey);
            const icon = (isValidHttpUrl(v.info.icon_url) && !brokenImages.has(v.info.icon_url)) ? v.info.icon_url : '';
            const initials = escapeHtml(getInitials(name, v.info.identity_pubkey || ''));
            // (--i times the entrance: a long map does not make its last bubbles
            // wait; --f is the phase of the sway, one of eight, so neighbours move apart)
            return '<button type="button" class="cv-bub cv-pbub' + state + '" data-cv-pbub="' + escapeHtml(v.info.vote_pubkey || '') +
                '" data-t="' + sizeOf(v).toFixed(4) + '" style="--i:' + Math.min(i, 36) + ';--f:' + (i % 8) + (state ? ';--mv:' + strength(v).toFixed(3) : '') +
                (ring.share === null ? '' : ';--act:' + ring.share + '%') + '" aria-label="' + escapeHtml(name) + '">' +
                '<span class="cv-bub-face">' + (icon
                    ? '<img class="cv-pbub-img" src="' + escapeHtml(icon) + '" alt="" loading="lazy" decoding="async" data-fb="' + initials + '">'
                    : '<span class="cv-bub-initials">' + initials + '</span>') + '</span>' +
                '<span class="cv-bub-val">' + (ring.activatingOnly ? '+' + formatCompact(lamportsToSol(ps.activating_lamports || 0))
                    : formatCompact(lamportsToSol(poolBubBy ? poolBubBy(v) : ps.active_lamports || 0))) + '</span>' +
                ((ps.activating_lamports || 0) >= MIN_ACTIVE_STAKE ? '<span class="cv-bub-flow is-up"><i class="fas fa-arrow-trend-up" aria-hidden="true"></i></span>' : '') +
                ((ps.deactivating_lamports || 0) >= MIN_ACTIVE_STAKE ? '<span class="cv-bub-flow is-down"><i class="fas fa-arrow-trend-down" aria-hidden="true"></i></span>' : '') +
                '</button>';
        }).join('');
    }
    // The details of a bubble of a pool map, built when they open: the
    // validator, the stake of this pool with it and its share of the pool,
    // the stake on the move, the total stake of the validator. A click keeps
    // them open, with the link to the page of the validator.
    function showPoolBubTip(el) {
        const vote = el.getAttribute('data-cv-pbub');
        const v = poolValidators.find(x => x.info && x.info.vote_pubkey === vote) || poolEpochRows.find(x => x.info && x.info.vote_pubkey === vote);
        if (!v) return;
        const ps = v.poolStake || {};
        const raw = cleanText(v.info.name).trim();
        const name = hasRealName(raw) ? raw : shortenPubkey(raw || vote);
        const icon = isValidHttpUrl(v.info.icon_url) ? v.info.icon_url : '';
        const sel = document.getElementById('pool-epoch-select');
        const past = (sel && sel.value && Number(sel.value) !== Number(latestEpochNumber)) ? sel.value : null;
        const exact = lamports => (lamportsToSol(lamports || 0) >= 0.005 ? formatNumber(lamportsToSol(lamports), 2) : '0') + ' SOL';
        const ring = poolBadgeRing(ps.active_lamports || 0, ps.activating_lamports || 0, ps.deactivating_lamports || 0);
        const state = ring.activatingOnly ? 'new' : (ring.cls === ' is-exiting' ? 'leaving' : '');
        const share = (poolBubblesTotal > 0 && ps.active_lamports > 0) ? shareText(ps.active_lamports / poolBubblesTotal * 100) : '';
        // What a pool looks at when it chooses a validator: the two
        // commissions (the letters are those of the chips of the lists) and
        // the age of the vote account.
        const letter = ch => '<span class="cv-flow-logo is-initials cv-tip-letter">' + ch + '</span>';
        let feeRows = '';
        if (v.meta) {
            const cText = formatBpsPercent(metaCommissionBps(v.meta));
            const mev = metaMevInfo(v.meta, poolScriptInfo);
            const mText = formatBpsPercent(mev.bps);
            feeRows = cvTipRow(letter(COMMISSION_LABELS.inflation), 'Commission', escapeHtml(cText || 'not reported'), cText ? '' : 'is-none') +
                cvTipRow(letter(COMMISSION_LABELS.mev), 'MEV commission', escapeHtml(mText || mev.brief), mText ? '' : 'is-none');
        }
        const age = cvListAge(v, sel && sel.value ? Number(sel.value) : Number(latestEpochNumber));
        const poolLogo = cvSourceLogoMini({ name: currentPoolGroup, def: cvSourceDef(currentPoolGroup) });
        cvShowTipHtml(el, '<div class="pool-tooltip-title cv-tip-pool">' + cvMiniLogoHtml(icon, name, v.info.identity_pubkey) + '<span>' + escapeHtml(name) + '</span></div>' +
            (past ? '<div class="pool-tooltip-epoch">Epoch ' + escapeHtml(String(past)) + '</div>' : '') +
            (state ? '<div class="cv-tip-state"><span class="cv-state is-' + state + '">' + state + '</span>All pool stake here is ' +
                (state === 'new' ? 'activating' : 'deactivating') + '</div>' : '') +
            cvTipRow(poolLogo, cvHere('Stake in this pool'), exact(ps.active_lamports)) + outTipRow(currentPoolGroup, ps.taken_out_lamports, ps.taken_out_staying_lamports, past) +
            poolBubParts.filter(p => p.of(v) >= PART_MIN).map(p => cvTipRow(p.mark, escapeHtml(p.label), formatNumber(lamportsToSol(p.of(v)), 0) + ' SOL')).join('') +
            (share ? cvTipRow(cvTipIco('share'), 'Share of the pool', share) : '') +
            ((ps.activating_lamports || 0) >= MIN_ACTIVE_STAKE ? cvTipRow(cvTipIco('activating'), 'Activating', '+' + exact(ps.activating_lamports), 'is-up') : '') +
            ((ps.deactivating_lamports || 0) >= MIN_ACTIVE_STAKE ? cvTipRow(cvTipIco('deactivating'), 'Deactivating', '-' + exact(ps.deactivating_lamports), 'is-down') : '') +
            cvTipRow(cvTipIco('active-stake'), 'Total stake', exact(v.totals && v.totals.total_active_lamports)) +
            feeRows + (age ? cvTipRow(cvTipIco('vote-account-age'), 'Vote account age',
                (age.approx ? '~' : '') + escapeHtml(cvAgeText(age)) + (age.value === 1 ? ' epoch' : ' epochs')) : '') +
            '<a class="cv-tip-go" data-cv-nav href="' + escapeHtml(validatorHref(vote, sel ? sel.value : null)) + '">Open its page' + CV_GO_SVG + '</a>');
    }
    let cvBubblesMap = null;
    // The most bubbles a map sways with. Every swaying bubble is moved in
    // every frame: a hundred keep a slow phone at sixty frames a second, two
    // hundred do not (measured on the stand with the processor slowed four times).
    const CV_BUBBLES_SWAY = 120;
    // A map out of sight does not sway: an endless animation is work for the
    // device also when nobody looks at it.
    const cvBubblesSeen = ('IntersectionObserver' in window) ? new IntersectionObserver(entries => entries.forEach(en => {
        en.target.classList.toggle('is-away', !en.isIntersecting);
    }), { rootMargin: '150px 0px' }) : null;
    const cvBubblesWatch = ('ResizeObserver' in window) ? new ResizeObserver(entries => entries.forEach(en => {
        const map = en.target;
        if (map.isConnected && Math.abs((map.__cvW || 0) - map.clientWidth) > 3) cvBubblesLayout(map);
    })) : null;
    // Identity keys a validator had before (the index knows them).
    const cvFormerIds = row => (row && Array.isArray(row.former_identities) ? row.former_identities.filter(k => typeof k === 'string') : []);
    // Names a validator can be found by: former names and, on a past epoch
    // where the list shows the old name, the current one.
    function cvNamesFor(vote) {
        if (!cvAliasMap) return [];
        const names = (cvAliasMap.get(vote) || []).slice();
        const now = cvNowNameMap ? cvNowNameMap.get(vote) : '';
        if (now) names.push(now);
        return names;
    }
    // The other name that made a validator match the search, with its label:
    // "now" for the current name, "formerly" (latest epoch) or "also known
    // as" (a past epoch, where the other name may be an earlier or a later one).
    function cvNameHit(vote, shownName, forceFormerly) {
        if (!cvAliasMap) return null;
        const cur = String(shownName || '').trim().toLowerCase();
        const latest = forceFormerly === true || cvListIsLatest();
        if (!latest) {
            // A past epoch shows the name of then: add the name of today.
            const now = cvNowNameMap ? cvNowNameMap.get(vote) : '';
            if (now && hasRealName(now) && now.toLowerCase() !== cur) {
                return { label: cvLiveVoteSet().has(vote) ? 'now' : 'later', name: now };
            }
        }
        if (!searchQuery) return null;
        const terms = splitSearchTerms(searchQuery);
        const hits = n => {
            const low = String(n || '').toLowerCase();
            return low !== cur && terms.some(t => low.includes(t) && !cur.includes(t));
        };
        const aliases = cvAliasMap.get(vote) || [];
        for (let i = aliases.length - 1; i >= 0; i--) {
            if (hits(aliases[i])) return { label: latest ? 'formerly' : 'also known as', name: aliases[i] };
        }
        return null;
    }
    function cvListIsLatest() {
        const sel = document.getElementById('epoch-select');
        return !sel || Number(sel.value) === Number(latestEpochNumber);
    }
    // Last known commission and client of the inactive validators in the
    // search results (their history files; recorded from epoch 1042).
    function cvFillInactiveChips() {
        document.querySelectorAll('.cv-inactive-chips[data-vote]').forEach(box => {
            const vote = box.getAttribute('data-vote');
            box.removeAttribute('data-vote');
            loadValidatorShard(vote).then(res => {
                if (res.state !== 'ok' || !res.data || !Array.isArray(res.data.epochs) || !box.isConnected) return;
                const last = res.data.epochs[res.data.epochs.length - 1];
                if (!last || !last.meta) return;
                box.innerHTML = '<span class="cv-vd-asof"><i class="fas fa-hourglass-half" aria-hidden="true"></i>In epoch ' + last.epoch + '</span>' +
                    buildMetaChipsHtml(cvMetaFromShard(last.meta), { jito_metadata: { status: 'ok' } });
            });
        });
    }

    // ---------- round 4 helpers ----------
    // Arrow shown next to a name that opens another page of the dashboard
    // (a validator page, a pool page): on hover, always on touch screens.
    const CV_GO_SVG = '<svg class="cv-go" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8h10M8.5 3.5L13 8l-4.5 4.5"/></svg>';
    const CV_THIN_KEY = '__under1__';
    // Link text with the arrow glued to the last word, so the arrow never
    // wraps to a line of its own.
    function cvLinkLabelHtml(title) {
        const words = String(title || '').trim().split(/\s+/);
        const last = words.pop() || '';
        // (one long word may break, or it would run out of its box)
        return (words.length ? escapeHtml(words.join(' ')) + ' ' : '') + (last.length > 11 ? escapeHtml(last) + CV_GO_SVG : '<span class="cv-nw">' + escapeHtml(last) + CV_GO_SVG + '</span>');
    }
    // Pools under 1% of the validator's stake (merged in the donut when the
    // validator has more than six pools).
    function cvThinPools(entry, shown) {
        if (!entry || !(entry.active > 0) || shown.length <= 6) return [];
        return shown.filter(g => g.active / entry.active < 0.01);
    }
    // Tooltips with markup (pool logos, rows): the HTML waits in a map and the
    // element carries only its id.
    const cvRichTips = new Map();
    let cvRichSeq = 0;
    function cvRichId(html) {
        const id = 'r' + (++cvRichSeq);
        cvRichTips.set(id, html);
        return id;
    }
    function cvRich(html) {
        return ' data-cv-rich="' + cvRichId(html) + '"';
    }
    function cvShowTipHtml(el, html) {
        const old = document.getElementById('dynamic-pool-tooltip');
        if (old) old.remove();
        const tip = document.createElement('div');
        tip.id = 'dynamic-pool-tooltip';
        tip.className = 'pool-tooltip cv-flow-tip';
        tip.innerHTML = html;
        document.body.appendChild(tip);
        positionTip(el, tip);
        tip.classList.add('visible');
    }
    function showCvRichTip(el) {
        const html = cvRichTips.get(el.getAttribute('data-cv-rich'));
        if (html) cvShowTipHtml(el, html);
    }
    function cvMiniLogoHtml(iconUrl, name, key) {
        // (some validators write a sentence where the address of the logo belongs)
        return (iconUrl && /^(https?:)?\//.test(iconUrl) && !brokenImages.has(iconUrl))
            ? '<span class="cv-flow-logo cv-vd-mini"><img src="' + escapeHtml(iconUrl) + '" data-mini="' + escapeHtml(getInitials(name, key || '')) + '" alt=""></span>'
            : '<span class="cv-flow-logo is-initials">' + escapeHtml(getInitials(name, key || '')) + '</span>';
    }
    // ---------- validators list: tooltips, inactive mark, age on old epochs ----------
    function cvListEpochLine() {
        const pill = document.getElementById('epoch-stale-pill');
        const sel = document.getElementById('epoch-select');
        return (pill && pill.style.display !== 'none' && sel)
            ? '<div class="pool-tooltip-epoch">Epoch ' + escapeHtml(String(sel.value)) + '</div>' : '';
    }
    // Tooltip of the active stake in a list row: the exact amount and the
    // number of stake accounts (the row itself shows a rounded number).
    function showListStakeTip(el, v) {
        const t = v.totals || {};
        cvShowTipHtml(el, '<div class="pool-tooltip-title">Active stake</div>' + cvListEpochLine() +
            cvTipRow(cvTipIco('active-stake'), 'Total', formatNumber(lamportsToSol(t.total_active_lamports || 0), 2) + ' SOL') +
            (typeof t.total_stake_accounts === 'number' ? cvTipRow(cvTipIco('stake-accounts'), 'Stake accounts', formatNumber(t.total_stake_accounts)) : ''));
    }
    let cvLiveVotes = null;
    let cvLiveVotesFor = null;
    function cvLiveVoteSet() {
        const snap = cvLiveSnapshot();
        if (cvLiveVotesFor !== snap) {
            cvLiveVotes = new Set(snap ? snap.validators.map(v => (v.info ? v.info.vote_pubkey : '')) : []);
            cvLiveVotesFor = snap;
        }
        return cvLiveVotes;
    }
    // On a past epoch: a mark on the validators that hold no stake now.
    function cvGoneBadgeHtml(vote) {
        if (!cvLiveSnapshot() || cvLiveVoteSet().has(vote)) return '';
        const row = cvIndexByVote ? cvIndexByVote.get(vote) : null;
        return '<div class="cv-gone-line"><span class="cv-gone-badge" data-cv-tip="This validator holds no stake in the current epoch">' +
            '<i class="fas fa-power-off" aria-hidden="true"></i>Inactive ' + (row ? 'since epoch ' + (row.last_epoch + 1) : 'now') + '</span></div>';
    }
    function cvRerenderList() {
        const pill = document.getElementById('epoch-stale-pill');
        const sel = document.getElementById('epoch-select');
        const isStale = !!pill && pill.style.display !== 'none';
        const epoch = sel ? sel.value : null;
        updateSortButtons(isStale, epoch);
        filterValidators();
        sortValidators();
        updateValidatorStats(isStale, epoch);
        renderValidatorsListItems();
    }
    // The validators index adds to a list of a past epoch what its snapshot
    // lacks: who is inactive now, and ages before epoch 1043.
    let cvIndexAsked = false;
    function cvEnsureIndexForList() {
        if (cvIndexData || cvIndexAsked) return;
        cvIndexAsked = true;
        loadValidatorsIndex().then(index => {
            cvIndexAsked = false;
            if (index) cvRerenderList();
        });
    }

    // ---------- changes ----------
    function cvMevState(meta) {
        if (!meta) return null;
        if (!meta.jito) return 'not running Jito';
        return typeof meta.jito.mev_commission_bps === 'number' ? formatBpsPercent(meta.jito.mev_commission_bps) : null;
    }
    // Name, identity, commission, client and version: what the operator changed.
    function cvSetupChanges(m) {
        const ORDER = { Name: 0, Identity: 1, Commission: 2, 'MEV commission': 3, Client: 4, Version: 5 };
        const arrow = '<i class="fas fa-arrow-right cv-vd-arrow" aria-hidden="true"></i>';
        const rows = [];
        const add = (epoch, kind, fromHtml, toHtml) => rows.push({ epoch, kind, html: fromHtml + arrow + toHtml });
        const nameHtml = n => {
            const t = String(n || '').trim();
            return hasRealName(t) ? '<b>' + escapeHtml(t) + '</b>' : '<span class="cv-vd-muted">no name</span>';
        };
        const names = m.nameChanges.slice().sort((a, b) => a.epoch - b.epoch);
        names.forEach((c, i) => { if (i > 0) add(c.epoch, 'Name', nameHtml(names[i - 1].name), nameHtml(c.name)); });
        const ids = m.identityChanges.slice().sort((a, b) => a.epoch - b.epoch);
        const idChip = key => keyChipHtml('Identity', '', key, 'key-identity', true);
        ids.forEach((c, i) => { if (i > 0) add(c.epoch, 'Identity', idChip(ids[i - 1].identity), idChip(c.identity)); });
        // The current epoch is not in the history file yet: compare the live
        // name and identity with the last recorded ones.
        const live = m.epochs.length && m.epochs[m.epochs.length - 1].isLive ? m.epochs[m.epochs.length - 1] : null;
        if (live && names.length && String(names[names.length - 1].name || '').trim() !== m.rawName) {
            add(live.epoch, 'Name', nameHtml(names[names.length - 1].name), nameHtml(m.rawName));
        }
        if (live && ids.length && ids[ids.length - 1].identity !== m.identity && m.identity) {
            add(live.epoch, 'Identity', idChip(ids[ids.length - 1].identity), idChip(m.identity));
        }
        let prev = null;
        m.epochs.forEach(e => {
            if (!e.meta) return;
            if (prev) {
                const text = v => '<span>' + escapeHtml(v) + '</span>';
                const c0 = formatBpsPercent(metaCommissionBps(prev.meta));
                const c1 = formatBpsPercent(metaCommissionBps(e.meta));
                if (c0 && c1 && c0 !== c1) add(e.epoch, 'Commission', text(c0), text(c1));
                const m0 = cvMevState(prev.meta);
                const m1 = cvMevState(e.meta);
                if (m0 && m1 && m0 !== m1) add(e.epoch, 'MEV commission', text(m0), text(m1));
                const k0 = typeof prev.meta.client === 'string' ? resolveClient(prev.meta.client) : null;
                const k1 = typeof e.meta.client === 'string' ? resolveClient(e.meta.client) : null;
                if (k0 && k1 && k0.name !== k1.name) add(e.epoch, 'Client', text(k0.name), text(k1.name));
                const v0 = metaVersion(prev.meta);
                const v1 = metaVersion(e.meta);
                if (v0 && v1 && v0 !== v1) add(e.epoch, 'Version', text(v0), text(v1));
            }
            prev = e;
        });
        rows.sort((a, b) => (b.epoch - a.epoch) || (ORDER[a.kind] - ORDER[b.kind]));
        const at = new Map(m.epochs.map(e => [e.epoch, e.ts]));
        rows.forEach(r => { r.ts = at.get(r.epoch) || null; });
        return rows;
    }

    // ---------- the timeline of a validator ----------
    // A move: the stake of one staker changed enough to matter.
    //   here    from this amount on a staker counts as being with the validator:
    //           0.1% of the largest stake the validator ever had, 10 to 100 SOL
    //   change  more than 10% of what the staker had, and more than 1% of the
    //           validator (never less than `here`, never more than 1,000 SOL)
    // The epoch of a move is the one in which the stake was ordered to move:
    // the active amount changes with the epoch after it. `until` is the last
    // epoch of a move that took several in a row. `began`: the validator appeared
    // after the record did, so nobody was there before its first epoch; `gone`: it
    // is not in the current epoch any more, so its record ends with nobody left.
    // Pure: epochs in, moves out.
    const MOVE_HERE_MIN = 10e9;
    const MOVE_HERE_MAX = 100e9;
    const MOVE_CHANGE_MAX = 1000e9;
    function cvStakeMoves(epochs, gone, began) {
        const past = epochs.filter(e => e && Array.isArray(e.groups));
        if (past.length < 1) return [];
        const e0 = past[0].epoch - (began ? 1 : 0);
        const n = past[past.length - 1].epoch - e0 + 1 + (gone ? 1 : 0);
        const total = new Float64Array(n);     // (an epoch without the validator = no stake)
        const known = new Array(n).fill(null);
        const rows = new Map();
        past.forEach(e => {
            const i = e.epoch - e0;
            known[i] = e;
            total[i] = e.active;
            e.groups.forEach(g => {
                let r = rows.get(g.name);
                if (!r) rows.set(g.name, r = { act: new Float64Array(n), coming: new Float64Array(n), going: new Float64Array(n) });
                r.act[i] += g.active || 0;
                r.coming[i] += g.activating || 0;
                r.going[i] += g.deactivating || 0;
            });
        });
        const here = Math.min(MOVE_HERE_MAX, Math.max(MOVE_HERE_MIN, total.reduce((a, b) => Math.max(a, b), 0) * 0.001));
        const steps = Array.from({ length: n }, () => []);
        rows.forEach((r, name) => {
            const a = r.act;
            // A hole of one or two epochs with about the same stake on both
            // sides is a gap in the record or a redelegation, not a move.
            for (let i = 1; i < n - 1; i++) {
                if (!(a[i - 1] >= here && a[i] < 0.9 * a[i - 1])) continue;
                for (let w = 1; w <= 2 && i + w < n; w++) {
                    if (Math.abs(a[i + w] - a[i - 1]) > 0.1 * a[i - 1]) continue;
                    for (let k = 0; k < w; k++) a[i + k] = a[i - 1];
                    break;
                }
            }
            let isHere = a[0] >= here;
            let was = isHere;
            for (let i = 1; i < n; i++) {
                const b = a[i - 1];
                const c = a[i];
                let type = null;
                if (!isHere && c >= here) { type = was ? 'back' : 'came'; isHere = true; was = true; }
                else if (isHere && c < here / 2) { type = 'left'; isHere = false; }
                else if (isHere && Math.abs(c - b) > 0.1 * b &&
                    Math.abs(c - b) > Math.min(MOVE_CHANGE_MAX, Math.max(here, 0.01 * Math.max(total[i - 1], total[i])))) type = c > b ? 'more' : 'less';
                if (type) steps[i].push({ type, name, before: b, after: c, up: c > b, ordered: c > b ? r.coming[i - 1] : r.going[i - 1] });
            }
        });
        const moves = [];
        const open = new Map();     // staker -> its last move, still open for the next epoch
        steps.forEach((list, i) => {
            // Stake that changed hands without being unstaked: one staker has
            // less, another one more by the same amount, nothing was ordered.
            const free = list.filter(s => s.ordered < 0.5 * Math.abs(s.after - s.before));
            free.filter(s => !s.up).forEach(d => {
                const x = d.before - d.after;
                const u = free.find(s => s.up && !s.used && Math.abs((s.after - s.before) - x) <= 0.05 * x);
                if (!u) return;
                d.used = u.used = true;
                moves.push({ type: 'passed', name: d.name, to: u.name, epoch: e0 + i - 1, until: e0 + i - 1, change: x,
                    before: d.before, after: d.after, toBefore: u.before, toAfter: u.after, up: null });
                open.delete(d.name);
                open.delete(u.name);
            });
            list.forEach(s => {
                if (s.used) return;
                const last = open.get(s.name);
                if (last && last.up === s.up && last.until === e0 + i - 2) {
                    last.until = e0 + i - 1;
                    last.after = s.after;
                    last.change = Math.abs(last.after - last.before);
                    if (s.type === 'left') last.type = 'left';
                    return;
                }
                const mv = { type: s.type, name: s.name, epoch: e0 + i - 1, until: e0 + i - 1, before: s.before, after: s.after,
                    change: Math.abs(s.after - s.before), up: s.up };
                moves.push(mv);
                open.set(s.name, mv);
            });
        });
        // What was ordered in the current epoch is still on its way.
        const now = known[n - 1];
        if (now && now.isLive) rows.forEach((r, name) => {
            const a = r.act[n - 1];
            const limit = Math.max(0.1 * a, Math.min(MOVE_CHANGE_MAX, Math.max(here, 0.01 * total[n - 1])));
            [[r.coming[n - 1], true], [r.going[n - 1], false]].forEach(([x, up]) => {
                if (!(x > limit)) return;
                const after = Math.max(0, up ? a + x : a - x);
                const type = up ? (a >= here ? 'more' : (r.act.some(v => v >= here) ? 'back' : 'came')) : (after < here / 2 ? 'left' : 'less');
                moves.push({ type, name, epoch: now.epoch, until: now.epoch, before: a, after, change: x, up, now: true });
            });
        });
        const at = new Map(past.map(e => [e.epoch, e]));
        moves.forEach(mv => { mv.ts = (at.get(mv.until) || at.get(mv.epoch) || {}).ts || null; });
        return moves.sort((a, b) => (b.until - a.until) || (b.change - a.change));
    }

    const TL_WORDS = { came: 'came', back: 'came back', left: 'left', more: 'added', less: 'took back', passed: 'changed hands, stayed active' };
    const TL_NOW = { came: 'is coming', back: 'is coming back', left: 'is leaving', more: 'is adding', less: 'is taking back' };
    // (stake whose lockup has ended counts with the once locked ones from then on: nobody has moved it)
    const isUnlocked = (a, b) => [a, b].sort().join() === 'BIG_CURRENT_LOCKED,BIG_OLD_ONCE_LOCKED';
    const TL_FILTERS = [
        ['all', 'All', () => true],
        ['came', 'Came', r => r.move && (r.move.type === 'came' || r.move.type === 'back')],
        ['left', 'Left', r => r.move && r.move.type === 'left'],
        ['setup', 'Setup', r => !r.move]
    ];
    const TL_SETUP_ICONS = { Name: 'fa-signature', Identity: 'fa-key', Commission: 'fa-percent', 'MEV commission': 'fa-percent', Client: 'fa-microchip', Version: 'fa-code-branch' };
    const TL_FIRST = 12;
    let cvTl = { filter: 'all', pick: null, shown: TL_FIRST };
    // The moves and the setup changes of a validator in one list, newest first.
    // It is worked out once per model: the epoch on screen does not change it.
    function cvTlRows(m) {
        if (m.timeline) return m.timeline;
        const latest = Number(latestEpochNumber);
        const moves = cvStakeMoves(m.epochs, !m.isActive && m.lastEpoch !== null && m.lastEpoch < latest, m.epochs.length > 0 && m.epochs[0].epoch > DATASET_FIRST_EPOCH);
        // (the epoch before the first one of a validator is not in its own file)
        moves.forEach(mv => { if (!mv.ts) mv.ts = ((epochMap.get(mv.until) || {}).metadata || {}).timestamp_utc || null; });
        const rows = moves.map(mv => ({ epoch: mv.until, ts: mv.ts, move: mv }))
            .concat(cvSetupChanges(m).map(c => ({ epoch: c.epoch, ts: c.ts, setup: c })));
        // (a new version is routine: it stands under Setup, not among the moves of stake)
        rows.forEach(r => { r.quiet = !!r.setup && (r.setup.kind === 'Version' || r.setup.kind === 'Client'); });
        rows.sort((a, b) => (b.epoch - a.epoch) || ((b.move ? b.move.change : 0) - (a.move ? a.move.change : 0)));
        m.timeline = rows;
        return rows;
    }
    function cvTlSource(name) {
        const def = cvSourceDef(name);
        return { name, def, title: cvSourceTitle(name, def) };
    }
    function cvTlMonth(ts) {
        const d = new Date(ts || NaN);
        return isNaN(d.getTime()) ? null : { key: d.getFullYear() * 12 + d.getMonth(),
            text: new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(d) };
    }
    function cvTlDay(ts) {
        const d = new Date(ts || NaN);
        return isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(d);
    }
    const cvTlSol = lamports => {
        const sol = lamportsToSol(lamports);
        return '<span class="cv-num-full">' + formatNumber(sol, sol < 1000 ? 2 : 0) + '</span><span class="cv-num-short">' + shortSol(sol) + '</span>';
    };
    const cvTlShort = lamports => { const sol = lamportsToSol(lamports); return sol < 0.005 ? '0' : (sol < 1000 ? formatNumber(sol, sol < 10 ? 1 : 0).replace(/\.0$/, '') : shortSol(sol)); };
    function cvTlMoveHtml(m, r, i) {
        const mv = r.move;
        const g = cvTlSource(mv.name);
        const to = mv.to ? cvTlSource(mv.to) : null;
        const tone = mv.type === 'passed' ? 'is-same' : (mv.up ? 'is-in' : 'is-out');
        const freed = mv.type === 'passed' && isUnlocked(mv.name, mv.to);
        const icon = freed ? 'fa-lock-open' : mv.type === 'passed' ? 'fa-right-left' : (mv.up ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down');
        const link = x => '<a class="cv-tl-name" data-cv-nav href="' + escapeHtml(poolHref(x.name, null, m.vote)) + '">' + cvLinkLabelHtml(x.title) + '</a>';
        const why = cvWhyOf(m.vote, mv);
        const when = mv.until > mv.epoch ? 'Epochs ' + mv.epoch + '-' + mv.until : 'Epoch ' + mv.epoch;
        return '<div class="cv-tl-row ' + tone + (mv.now ? ' is-now' : '') + '" data-tl-epoch="' + mv.until + '" data-tl-name="' + escapeHtml(mv.name) + '">' +
            '<span class="cv-tl-dot"><i class="fas ' + icon + '" aria-hidden="true"></i></span>' +
            '<span class="cv-tl-date">' + (mv.now ? 'now' : escapeHtml(cvTlDay(r.ts))) + '</span>' +
            '<span class="cv-tl-logo">' + cvSourceLogoMini(g, 96) + '</span>' +
            '<span class="cv-tl-what">' + link(g) + (to ? '<i class="fas fa-arrow-right cv-vd-arrow" aria-hidden="true"></i>' + link(to) : '') +
            '<small>' + escapeHtml(freed ? 'its lockup ended, it stayed active' : isTaken(why) && mv.type === 'less' ? 'less' : (mv.now ? TL_NOW : TL_WORDS)[mv.type]) + (mv.now ? '' : '<span class="cv-tl-on">' + escapeHtml(cvTlDay(r.ts)) + '</span>') + cvWhyHtml(why) + '</small></span>' +
            '<span class="cv-tl-sum">' + (mv.up === null ? '' : (mv.up ? '+' : '-')) + cvTlSol(mv.change) + '<small> SOL</small></span>' +
            '<span class="cv-tl-then">' + cvTlShort(mv.before) + '<i class="fas fa-arrow-right" aria-hidden="true"></i>' + cvTlShort(mv.after) + '</span>' +
            '<button type="button" class="cv-vd-change-epoch" data-cv-epoch="' + mv.until + '" data-cv-tip="Open epoch ' + mv.until + '">' + when + '</button></div>';
    }
    function cvTlSetupHtml(r) {
        const c = r.setup;
        return '<div class="cv-tl-row is-setup" data-tl-epoch="' + c.epoch + '"><span class="cv-tl-dot"><i class="fas ' + (TL_SETUP_ICONS[c.kind] || 'fa-gear') +
            '" aria-hidden="true"></i></span><span class="cv-tl-date">' + escapeHtml(cvTlDay(r.ts)) + '</span><span class="cv-tl-what"><b>' + c.kind + '</b><span class="cv-vd-change-text">' + c.html +
            '</span></span><button type="button" class="cv-vd-change-epoch" data-cv-epoch="' + c.epoch + '" data-cv-tip="Open epoch ' + c.epoch + '">Epoch ' + c.epoch + '</button></div>';
    }
    // The land of a validator: under it what came and left in every epoch, and
    // its stake accounts or its place among all validators.
    function cvVdLand(m) {
        const rank = cvAuxChart === 'rank';
        const button = (key, text) => '<button type="button" data-aux="' + key + '"' + ((key === 'rank') === rank ? ' class="active"' : '') + ' aria-pressed="' + ((key === 'rank') === rank) + '">' + text + '</button>';
        document.getElementById('cv-tl-chart-block').style.display = m.epochs.length > 2 ? '' : 'none';
        cvRenderLayers(document.getElementById('cv-tl-chart'), m, { pick: cvTl.pick, onEpoch: cvVdSelectEpoch, seed: m.vote, outNote: true, strips: (e0, n, by) => [
            landMoves(n, by),
            { name: rank ? 'Place by stake' : 'Stake accounts', title: rank ? 'Place by stake' : 'Stake accounts', invert: rank, fmt: v => (rank ? '#' : '') + formatNumber(v, 0),
                tools: '<span class="cv-vd-toggle cv-vd-toggle-sm" id="cv-vd-aux-toggle" role="group" aria-label="What the thin chart shows">' + button('accounts', 'Accounts') + button('rank', 'Place') + '</span>',
                v: by.map(e => (e ? (rank ? e.rank || null : e.accounts) : null)) }
        ] });
    }
    // (apart: what holders have taken out, a part of what left)
    const landOut = e => (!e ? 0 : e.out !== undefined ? e.out : (e.groups || []).reduce((a, g) => a + (g.out || 0), 0));
    const landMoves = (n, by, name) => ({ title: 'Came and left', apartName: name ? outHead(name) : 'Taken out', fmt: cvTlShort, v: by.map(e => (e ? e.activating || 0 : 0)), down: by.map(e => (e ? e.deactivating || 0 : 0)), apart: by.map(landOut) });
    // How much of the stake of the page holders have taken out, and what comes of
    // it: the line under the title of the land, with the sign that hatches it there.
    let poolOutNow = { out: 0, stay: 0 };
    function cvPoolOut(epochs, epoch) {
        const box = document.getElementById('pool-out');
        if (!box) return;
        const { out, stay } = poolOutNow;
        const past = Number(epoch) !== Number(latestEpochNumber);
        const active = (epochs.find(e => e.epoch === Number(epoch)) || {}).active || 0;
        const now = isOut(out) && (out >= 1e12 || out >= active * 0.001);
        const seen = epochs.some(e => e.out >= 1e13 || (e.out >= 1e12 && e.out >= e.active * 0.01));
        box.hidden = !now && !seen;
        const name = currentPoolGroup;
        box.innerHTML = '<span data-cv-tip="' + outWhy(name) + '">' + OUT_SIGN + (now
            ? '<b>' + formatNumber(lamportsToSol(out), 0) + ' SOL</b> of this stake ' + (past ? 'had been ' : 'was ') + outBy(name) + (stay === null ? '' : (isOut(stay) && isOut(out - stay) ? ': ' : ' and ') + outWords(out, stay, past)) + '.'
            : outHead(name) + ', gone with the next epoch') + '</span>';
    }
    // The land of a pool, of an owner (a layer for each of its programs).
    let poolLand = null;
    function cvPoolLand(group, rows, epoch) {
        const box = document.getElementById('pool-land');
        const block = document.getElementById('pool-land-block');
        if (!box || !block) return;
        const members = cvMembers(group);
        const series = members.map(name => { const at = new Map(((cvHistoric && cvHistoric.byPool && cvHistoric.byPool[name]) || []).map(d => [Number(d.epoch), d.value * 1e9])); return { name, at }; });
        const colors = new Map(members.map((name, i) => [name, STAKER_COLORS[name] || cvPaletteColor(i)]));
        const epochs = rows.map(r => ({ epoch: Number(r.epoch), ts: ((epochMap.get(Number(r.epoch)) || {}).metadata || {}).timestamp_utc || null,
            active: r.active_lamports || 0, activating: r.activating_lamports || 0, deactivating: r.deactivating_lamports || 0, out: r.taken_out_lamports || 0, validators: r.validator_count,
            groups: members.length > 1 ? series.map(x => ({ name: x.name, active: x.at.get(Number(r.epoch)) || 0 })).filter(g => g.active > 0) : [{ name: group, active: r.active_lamports || 0, out: r.taken_out_lamports || 0 }] })).sort((a, b) => a.epoch - b.epoch);
        poolLand = { group, pick: poolLand && poolLand.group === group ? poolLand.pick : null, m: { epochs, poolColors: colors, titleOf: members.length > 1 ? cvPartLabel : (name => cvTlSource(name).title), selectedEpoch: epoch } };
        block.style.display = epochs.length > 2 ? '' : 'none';
        cvPoolOut(epochs, epoch);
        cvPoolLandDraw();
    }
    function cvPoolLandDraw() {
        if (!poolLand) return;
        cvRenderLayers(document.getElementById('pool-land'), poolLand.m, { pick: poolLand.pick, seed: poolLand.group, onEpoch: cvPoolSelectEpoch, strips: (e0, n, by) => [
            landMoves(n, by, poolLand.group),
            { name: 'Validators', title: 'Validators', fmt: v => formatNumber(v, 0), v: by.map(e => (e && e.validators !== null && e.validators !== undefined ? e.validators : null)) }
        ] });
    }
    function cvPoolSelectEpoch(epoch) {
        const sel = document.getElementById('pool-epoch-select');
        if (!sel || Number(sel.value) === Number(epoch) || !Array.from(sel.options).some(o => Number(o.value) === Number(epoch))) return;
        sel.value = String(epoch);
        sel.dispatchEvent(new Event('change'));
    }
    window.addEventListener('resize', debounce(() => { const box = document.getElementById('pool-land'); if (poolLand && box && box.offsetParent && box.__cvW && box.__cvW !== box.clientWidth) cvPoolLandDraw(); pwPastDraw(true); }, 200));
    function cvVdRenderChanges(m) {
        const body = document.getElementById('cv-vd-changes-body');
        const chart = document.getElementById('cv-tl-chart');
        const tools = document.getElementById('cv-tl-filter');
        if (!body) return;
        if (m.historyState !== 'ok') {
            if (chart) {
                chart.style.display = 'block';
                chart.__cvLand = null;
                chart.innerHTML = '<div class="cv-land-wait' + (m.historyState === 'loading' ? ' is-loading' : '') + '">' + escapeHtml(cvHistoryStateText(m)) + '</div>';
            }
            if (tools) tools.innerHTML = '';
            body.innerHTML = '<div class="chart-no-data">' + escapeHtml(cvHistoryStateText(m)) + '</div>';
            return;
        }
        cvVdLand(m);
        const chosen = cvTl.pick ? cvMembers(cvTl.pick) : null;
        const all = cvTlRows(m).filter(r => !chosen || (r.move && (chosen.indexOf(r.move.name) >= 0 || chosen.indexOf(r.move.to) >= 0)));
        const test = key => TL_FILTERS.find(f => f[0] === key)[2];
        const inFilter = key => all.filter(r => test(key)(r) && (key !== 'all' || !r.quiet));
        if (cvTl.filter !== 'all' && !inFilter(cvTl.filter).length) cvTl.filter = 'all';
        if (tools) {
            tools.innerHTML = TL_FILTERS.map(f => [f, inFilter(f[0]).length]).filter(x => x[1] > 0 || x[0][0] === 'all').map(x =>
                '<button type="button" data-tl-filter="' + x[0][0] + '"' + (cvTl.filter === x[0][0] ? ' class="active"' : '') + ' aria-pressed="' + (cvTl.filter === x[0][0]) + '">' +
                x[0][1] + '<span class="cv-vd-count">' + x[1] + '</span></button>').join('');
        }
        const rows = inFilter(cvTl.filter);
        const visible = rows.slice(0, cvTl.shown);
        const firstEpoch = m.epochs.length ? m.epochs[0].epoch : DATASET_FIRST_EPOCH;
        const foot = '<p class="cv-vd-changes-foot">' + (cvTl.filter === 'setup'
            ? 'Name and identity are tracked since epoch ' + firstEpoch + '; commission, client and version since epoch ' + Math.max(META_FIRST_EPOCH, firstEpoch) + '.'
            : 'Moves of stake since epoch ' + firstEpoch + ', the small ones left out. The date is the day the new amount became active.') + '</p>';
        const picked = cvTl.pick ? cvOnlySource(cvTl.pick, 'data-tl-pick=""') : '';
        if (!rows.length) {
            body.innerHTML = picked + '<div class="cv-vd-changes-empty">No changes recorded.</div>' + foot;
            return;
        }
        // The stake at the end of every month stands in the heading of the
        // month: that of the validator, or of the one staker that is shown.
        const ends = new Map();
        const held = e => (cvTl.pick ? cvHeldIn(e, cvTl.pick) : e.active);
        m.epochs.forEach(e => { const k = cvTlMonth(e.ts); if (k) ends.set(k.key, held(e)); });
        let month = null;
        let html = '';
        visible.forEach((r, i) => {
            const k = r.move && r.move.now ? { key: 'now', text: 'On the way' } : cvTlMonth(r.ts);
            if (k && k.key !== month) {
                month = k.key;
                html += '<div class="cv-tl-month"><b>' + k.text + '</b><span>' + (month === 'now' ? 'active from epoch ' + (Number(latestEpochNumber) + 1)
                    : (ends.has(month) ? cvTlShort(ends.get(month)) + ' SOL' : '')) + '</span></div>';
            }
            html += r.move ? cvTlMoveHtml(m, r, i) : cvTlSetupHtml(r);
        });
        body.innerHTML = picked + '<div class="cv-tl-list">' + html + '</div>' +
            (rows.length > visible.length ? '<button type="button" class="cv-vd-more" id="cv-vd-changes-more">Show ' +
                (rows.length - visible.length > 40 ? '40 more' : 'the other ' + (rows.length - visible.length)) + '</button>' : '') + foot;
    }

    // The newest move up to the epoch on screen stands in the head of the page
    // and leads to the timeline; stake that is on its way comes first.
    function cvVdRenderLastMove(m, E) {
        const box = document.getElementById('cv-vd-lastmove');
        if (!box) return;
        const r = m.historyState === 'ok' ? cvTlRows(m).find(x => x.move && x.move.until <= E && (!x.move.now || E === m.lastEpoch)) : null;
        // While the record is on its way the line keeps its place, so the charts do not jump.
        const waits = m.historyState === 'loading';
        box.style.display = r || waits ? '' : 'none';
        if (!r) { box.innerHTML = waits ? '<div class="cv-lastmove is-waiting" aria-hidden="true"></div>' : ''; return; }
        const mv = r.move;
        const g = cvTlSource(mv.name);
        const sum = '<b class="' + (mv.up === null ? '' : (mv.up ? 'cv-vd-pos' : 'cv-vd-neg')) + '">' + (mv.up === null ? '' : (mv.up ? '+' : '-')) + shortSol(lamportsToSol(mv.change)) + ' SOL</b>';
        const why = cvWhyOf(m.vote, mv);
        box.innerHTML = '<button type="button" class="cv-lastmove" data-tl-go="1">' + cvSourceLogoMini(g, 96) + '<span class="cv-lastmove-text">' + sum + '<span>' + escapeHtml(g.title) + ' ' +
            escapeHtml((mv.now ? TL_NOW : TL_WORDS)[mv.type]) + '</span><small>' + (mv.now ? 'active from epoch ' + (mv.epoch + 1) : escapeHtml(cvEpochDate(r.ts))) + '</small>' +
            (why ? '<small class="cv-lastmove-why">' + escapeHtml(why) + '</small>' : '') + '</span>' +
            '<span class="cv-lastmove-go">Timeline<i class="fas fa-arrow-down" aria-hidden="true"></i></span></button>';
    }

    // ---------- the stake of a validator, layer by layer ----------
    // One band per staker over the whole record, in the colour it has in the
    // donut; the name stands in the band where it is thickest. A click on a
    // name keeps only the moves of that staker in the list below, a click on
    // the chart opens the epoch, as on every other chart of the page.
    const LAYERS_MAX = 9;
    function cvLayersData(m) {
        if (m.layers) return m.layers;
        const e0 = m.epochs[0].epoch;
        const n = m.epochs[m.epochs.length - 1].epoch - e0 + 1;
        const groups = new Map();
        m.epochs.forEach(e => e.groups.forEach(g => groups.set(g.name, (groups.get(g.name) || 0) + g.active)));
        // The programs of one owner are one layer, as in the list of the stakers
        // (the page of the owner itself shows them apart).
        const owners = new Map();
        if (!m.titleOf) groups.forEach((sum, name) => { const o = cvFolds(name); if (o) owners.set(o, (owners.get(o) || 0) + 1); });
        const unit = name => (owners.get(cvFolds(name)) > 1 ? cvFolds(name) : name);
        const sums = new Map();
        const color = new Map();
        Array.from(groups.keys()).sort((a, b) => groups.get(b) - groups.get(a)).forEach(name => {
            const u = unit(name);
            sums.set(u, (sums.get(u) || 0) + groups.get(name));
            if (!color.has(u)) color.set(u, cvPoolColor(m, name));
        });
        // A name of its own for who gave most over the whole time or gives a part now.
        const whole = Array.from(sums.values()).reduce((a, b) => a + b, 0) || 1;
        const now = new Map();
        const end = m.epochs[m.epochs.length - 1];
        end.groups.forEach(g => now.set(unit(g.name), (now.get(unit(g.name)) || 0) + g.active));
        const part = k => Math.max(sums.get(k) / whole, (now.get(k) || 0) / (end.active || Infinity));
        const known = Array.from(sums.keys()).filter(k => k !== 'OTHER').sort((a, b) => part(b) - part(a));
        const named = known.filter((k, i) => i < LAYERS_MAX && (m.titleOf || part(k) > 0.004)).sort((a, b) => sums.get(b) - sums.get(a));
        const few = new Set(known.filter(k => named.indexOf(k) < 0));
        const list = named.map(name => ({ name, color: color.get(name), v: new Float64Array(n) }));
        if (sums.has('OTHER')) list.push({ name: 'OTHER', color: cvPoolColor(m, 'OTHER'), v: new Float64Array(n) });
        if (few.size) list.push({ name: null, color: '#B8C0CC', v: new Float64Array(n) });
        const place = new Map(list.map((l, i) => [l.name, i]));
        const by = new Array(n).fill(null);
        m.epochs.forEach(e => {
            by[e.epoch - e0] = e;
            e.groups.forEach(g => { const u = unit(g.name); const at = place.has(u) ? place.get(u) : place.get(null); if (at === undefined) return; list[at].v[e.epoch - e0] += g.active; if (g.out) (list[at].out = list[at].out || new Float64Array(n))[e.epoch - e0] += g.out; });
        });
        m.layers = { e0, n, list, by };
        return m.layers;
    }
    // ---------- stake is land (v3.17.0) ----------
    // The stake of a page over time is painted as a piece of land. Its height is
    // the amount, its layers of soil are the stakers, and what lies on top (snow,
    // blossom, grass, leaves) is the season of the epoch. Without stake there is
    // water. The picture is a canvas; the shapes for the pointer lie over it.
    const CV_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const LAND_AIR = 58;            // room over the highest point for the wood, the flag and a number
    const LAND_TREE = 12;           // a tree is small: the wood is far away, the line of the stake comes first
    const LAND_SEA = 9;             // the water at the foot of the land
    const LAND_INK = '#06262c';
    const LAND_SKIN = { winter: ['#f3f8fb', '#b7d0de'], spring: ['#a5d477', '#68a663'], summer: ['#74bb63', '#3d8656'], autumn: ['#e3b15f', '#b17f47'] };
    const LAND_PLANTS = {           // [x, y, width, height] on the sheet, two pixels for one
        winter: { pine: [0, 0, 100, 141], tree: [104, 0, 92, 120], bush: [200, 0, 54, 51], shrub: [258, 0, 46, 39], stone: [308, 0, 70, 49], special: [382, 0, 72, 93] },
        spring: { pine: [0, 145, 100, 141], tree: [104, 145, 92, 120], bush: [200, 145, 54, 51], shrub: [258, 145, 46, 39], stone: [308, 145, 70, 49], special: [382, 145, 72, 59] },
        summer: { pine: [0, 290, 100, 141], tree: [104, 290, 92, 120], bush: [200, 290, 54, 51], shrub: [258, 290, 46, 39], stone: [308, 290, 70, 49], special: [382, 290, 100, 69] },
        autumn: { pine: [0, 435, 100, 141], tree: [104, 435, 92, 120], bush: [200, 435, 54, 51], shrub: [258, 435, 46, 39], stone: [308, 435, 70, 49], special: [382, 435, 84, 52] },
        flag: [486, 0, 31, 58]
    };
    // Two looks for the same history: the land, or plain areas and lines. The
    // choice of a visitor is kept, and every chart of the page follows at once.
    const LOOK_KEY = 'cv-look';
    let cvPlain = false;
    try { cvPlain = localStorage.getItem(LOOK_KEY) === 'plain'; } catch (_) {}
    const lookHtml = () => [[false, 'fa-mountain-sun', 'The charts as land'], [true, 'fa-chart-area', 'The charts as plain areas']].map(([plain, icon, words]) =>
        '<button type="button" data-look="' + (plain ? 'plain' : 'land') + '"' + (plain === cvPlain ? ' class="active"' : '') + ' aria-pressed="' + (plain === cvPlain) + '" aria-label="' + words + '" data-cv-tip="' + words + '"><i class="fas ' + icon + '" aria-hidden="true"></i></button>').join('');
    const lookButtons = () => document.querySelectorAll('[data-cv-look]').forEach(el => { el.innerHTML = lookHtml(); });
    document.addEventListener('click', e => {
        const b = e.target.closest ? e.target.closest('[data-look]') : null;
        if (!b || (b.dataset.look === 'plain') === cvPlain) return;
        cvPlain = b.dataset.look === 'plain';
        try { localStorage.setItem(LOOK_KEY, cvPlain ? 'plain' : 'land'); } catch (_) {}
        const at = b.closest('[data-cv-look]');
        lookButtons();
        const same = at && at.querySelector('.active');
        if (same) same.focus({ preventScroll: true });
        if (mainLand) cvMainLand(mainLand.points, mainLand.highlightEpoch);
        cvPoolLandDraw();
        pwPastDraw();
        if (document.querySelector('#cv-net-layers .cv-ly-plot')) cvNetDraw();
        document.querySelectorAll('.interactive-chart-container').forEach(c => { if (c.__cvPlan && c.__cvDrawnWidth) renderInteractiveChart(c, c.__cvPlan.data, c.__cvPlan.title, c.__cvPlan.highlightEpoch, c.__cvPlan.opts); });
        cvRedrawCharts();
    });
    let landSheet = null;
    function landPlants() {
        if (!landSheet) {
            landSheet = new Image();
            landSheet.onload = landsPaint;
            landSheet.src = '/brand/land/plants.webp?v=' + DASHBOARD_VERSION;
        }
        return landSheet.complete && landSheet.naturalWidth ? landSheet : null;
    }
    // Every land of the page again: the plants have arrived, the theme has changed.
    function landsPaint() {
        document.querySelectorAll('.cv-ly-box').forEach(b => landPaint(b));
        document.querySelectorAll('.is-hill').forEach(landMiniPaint);
    }
    const landShown = new Set();
    // A picture that is out of sight (its page or its tab is closed) is drawn
    // when it appears, with what it should show by then.
    function landLater(box, draw) {
        if (box.clientWidth) { box.__cvLater = null; return false; }
        const waits = !!box.__cvLater;
        box.__cvLater = draw;
        if (!waits && 'ResizeObserver' in window) {
            const ro = new ResizeObserver(list => {
                if (!(list[0] && list[0].contentRect.width > 0)) return;
                ro.disconnect();
                const go = box.__cvLater;
                box.__cvLater = null;
                if (go) go();
            });
            ro.observe(box);
        }
        return true;
    }
    // The same key grows the same wood.
    function landRandom(key) {
        let h = 2166136261;
        for (const ch of String(key)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
        return () => {
            h = (h + 0x6D2B79F5) | 0;
            let t = Math.imul(h ^ (h >>> 15), 1 | h);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }
    // A value along the picture, one number per pixel: an epoch is a flat piece,
    // and a short slope leads to the next one.
    function landLine(v, W) {
        const n = v.length;
        const step = n > 1 ? W / (n - 1) : W;
        const slope = Math.min(step, 18);
        const out = new Float64Array(Math.ceil(W) + 1);
        for (let x = 0; x < out.length; x++) {
            const i = Math.max(0, Math.min(n - 2, Math.floor(Math.min(W, x) / step)));
            let t = Math.max(0, Math.min(1, (x - i * step - (step - slope) / 2) / slope));
            if (slope < step) t = t * t * (3 - 2 * t);
            out[x] = v[i] + ((n > 1 ? v[i + 1] : v[i]) - v[i]) * t;
        }
        return out;
    }
    // One piece per season, from the first pixel to the last one.
    function landSeasons(when, each) {
        for (let from = 0; from < when.length - 1;) {
            let to = from;
            while (to < when.length - 1 && when[to] === when[from]) to++;
            each(from, to, when[from]);
            from = to;
        }
    }
    function landPaint(box) {
        const L = box && box.__cvLand;
        const cv = L && box.querySelector('canvas.cv-land');
        if (!cv) return;
        const { W, H, lines, crown, when, seed, free, sea, air } = L;
        const dark = document.body.classList.contains('dark-theme-body');
        const k = Math.min(2, window.devicePixelRatio || 1);
        const N = crown.length;
        const foot = H - sea;
        const sheet = landPlants();
        const paper = () => {
            const el = document.createElement('canvas');
            el.width = Math.round(W * k);
            el.height = Math.round(H * k);
            const c = el.getContext('2d');
            c.scale(k, k);
            return c;
        };
        const band = (c, up, dn, from, to) => {
            c.beginPath();
            for (let x = from; x <= to; x++) c.lineTo(x, foot - up[x]);
            for (let x = to; x >= from; x--) c.lineTo(x, foot - dn[x]);
            c.closePath();
            c.fill();
        };
        // What lies on the land is as thick as the ground is flat.
        // (thinner over several layers, or it would read as one more of them)
        const skinHigh = lines.length > 1 ? 3.6 : 4.6;
        const cover = new Float64Array(N);
        for (let x = 0; x < N; x++) {
            const fall = Math.abs(crown[Math.min(N - 1, x + 2)] - crown[Math.max(0, x - 2)]) / 4;
            cover[x] = crown[x] > 0.4 ? (skinHigh + 0.6 * Math.sin(x / 7.3) + 0.4 * Math.sin(x / 2.9)) / (1 + fall * 1.1) * Math.min(1, crown[x] / 8) : 0;
        }
        const thick = cover.map((v, x) => (cover[Math.max(0, x - 2)] + cover[Math.max(0, x - 1)] + v + cover[Math.min(N - 1, x + 1)] + cover[Math.min(N - 1, x + 2)]) / 5);
        const top = crown.map((u, x) => u + thick[x]);
        // The soil: one layer per staker, a light seam between two of them.
        const g = paper();
        const under = crown.map(u => (u > 0.4 ? -sea : 0));
        lines.forEach((l, at) => { g.fillStyle = l.color; band(g, l.hi, at ? l.lo : under, 0, N - 1); });
        const soil = landRandom(seed + ':soil');
        if (lines.length === 1) {
            // One staker alone: the soil has veins, or it would be a wall of paint.
            for (let j = 1; j < 6; j++) {
                const part = 1 - j * 0.17;
                const a = soil() * 6;
                const b = 60 + soil() * 60;
                const vein = crown.map((u, x) => Math.max(0, Math.min(u - 9, u * part + Math.min(1, u / 60) * (4 * Math.sin(x / b + a) + 2 * Math.sin(x / 29 + a * 2)))));
                g.fillStyle = 'rgba(0,0,0,.07)';
                band(g, vein, vein.map(u => Math.max(0, u - 3)), 0, N - 1);
                g.fillStyle = 'rgba(0,0,0,' + (0.026 * j).toFixed(3) + ')';
                band(g, vein, under, 0, N - 1);
            }
        }
        g.strokeStyle = 'rgba(255,255,255,.5)';
        g.lineWidth = 1;
        lines.slice(0, -1).forEach(l => {
            g.beginPath();
            l.hi.forEach((u, x) => { if (u - l.lo[x] > 0.4 && crown[x] - u > 0.4) g.lineTo(x, foot - u); else g.moveTo(x, foot - u); });
            g.stroke();
        });
        // Stones in the soil.
        for (let j = Math.round(W * H / 2400); j > 0; j--) {
            const x = Math.floor(soil() * N);
            const y = soil() * (crown[x] - 9);
            const size = 0.8 + soil() * 2.1;
            const light = soil() > 0.55;
            const turn = soil() * 3;
            if (y < 5 || lines.some(l => Math.abs(l.hi[x] - y) < 4)) continue;
            g.fillStyle = light ? 'rgba(255,255,255,.2)' : 'rgba(4,20,30,.16)';
            g.beginPath();
            g.ellipse(x, foot - y, size * 1.35, size, turn, 0, 7);
            g.fill();
        }
        // Deeper is darker.
        g.globalCompositeOperation = 'source-atop';
        const deep = g.createLinearGradient(0, air, 0, H);
        deep.addColorStop(0, 'rgba(8,22,38,0)');
        deep.addColorStop(1, 'rgba(8,22,38,.3)');
        g.fillStyle = deep;
        g.fillRect(0, 0, W, H);
        g.globalCompositeOperation = 'source-over';
        // The snow, the grass and the leaves lie on the uppermost layer, and one
        // season runs into the next one.
        const skin = tone => {
            const way = g.createLinearGradient(0, 0, W, 0);
            landSeasons(when, (from, to, season) => {
                const soft = Math.min(16, (to - from) / 2.2);
                way.addColorStop(Math.min(1, (from + (from ? soft : 0)) / W), LAND_SKIN[season][tone]);
                way.addColorStop(Math.min(1, Math.max(0, (to - (to < N - 1 ? soft : 0)) / W)), LAND_SKIN[season][tone]);
            });
            return way;
        };
        g.fillStyle = skin(0);
        band(g, top, crown, 0, N - 1);
        g.fillStyle = skin(1);
        band(g, crown.map((u, x) => u + thick[x] * 0.36), crown.map((u, x) => Math.max(0, u - Math.min(1.2, thick[x] * 0.3) - 0.4 * Math.sin(x / 3.1))), 0, N - 1);
        g.strokeStyle = LAND_INK;
        g.lineWidth = 1.4;
        g.lineJoin = 'round';
        g.beginPath();
        top.forEach((u, x) => { if (u > 1.5 || top[x - 1] > 1.5 || top[x + 1] > 1.5) g.lineTo(x, foot - u); else g.moveTo(x, foot - u); });
        g.stroke();
        // The wood: small groves, seen from far away, on the flat pieces of the land.
        const c = paper();
        const put = (q, x, w, sink) => {
            const h = w * q[3] / q[2];
            c.drawImage(sheet, q[0], q[1], q[2], q[3], x - w / 2, foot - top[Math.round(x)] - h + sink, w, h);
        };
        if (sheet) {
            const r = landRandom(seed);
            const taken = [];
            const most = Math.max(2, Math.round(W / 130));
            for (let tries = 0, count = 0; tries < 400 && count < most; tries++) {
                const trees = 2 + Math.floor(r() * 5);
                const wide = trees * LAND_TREE * 0.62;
                const at = 8 + r() * (N - 16);
                const from = Math.round(at - wide / 2);
                const to = Math.round(at + wide / 2);
                if (from < 6 || to > N - 7 || taken.some(t => Math.abs(at - t) < W / most * 0.55) || free.some(f => to + 6 > f[0] && from - 6 < f[1])) continue;
                let lo = Infinity;
                let hi = -Infinity;
                for (let x = from; x <= to; x++) { lo = Math.min(lo, crown[x]); hi = Math.max(hi, crown[x]); }
                if (hi - lo > 5 || lo < 12 || foot - hi - LAND_TREE * 1.7 < 1) continue;
                taken.push(at);
                count++;
                // (the tallest stand in the middle, a bush closes the row)
                const row = [];
                for (let j = 0; j < trees; j++) {
                    const mid = 1 - Math.abs((j + 0.5) / trees - 0.5) * 1.1;
                    row.push({ x: from + (j + 0.5 + (r() - 0.5) * 0.5) * wide / trees, w: LAND_TREE * (0.62 + 0.5 * mid) * (0.86 + r() * 0.28), kind: r() < 0.58 ? 'pine' : 'tree' });
                }
                row.sort((a, b) => b.w - a.w).forEach(t => put(LAND_PLANTS[when[Math.round(t.x)]][t.kind], t.x, t.w, 3));
                [from - 3, to + 3].forEach(x => { if (r() < 0.6 && x > 4 && x < N - 5) put(LAND_PLANTS[when[x]][r() < 0.5 ? 'bush' : 'shrub'], x, LAND_TREE * 0.62, 3); });
            }
            // (the air between us and the wood)
            c.globalCompositeOperation = 'source-atop';
            c.fillStyle = dark ? 'rgba(20,48,54,.3)' : 'rgba(214,236,238,.18)';
            c.fillRect(0, 0, W, H);
            c.globalCompositeOperation = 'source-over';
        }
        c.drawImage(g.canvas, 0, 0, W, H);
        if (dark) {
            c.globalCompositeOperation = 'source-atop';
            c.fillStyle = 'rgba(8,18,34,.22)';
            c.fillRect(0, 0, W, H);
            c.globalCompositeOperation = 'source-over';
        }
        if (L.peak !== null) {
            // The flag of the highest point: white with a dark edge, so it is seen on the sky of both themes.
            const x = Math.round(L.peak);
            const y = foot - top[x] + 2;
            const way = x > W - 22 ? -1 : 1;
            c.lineCap = c.lineJoin = 'round';
            c.beginPath();
            c.moveTo(x, y);
            c.lineTo(x, y - 25);
            c.strokeStyle = LAND_INK;
            c.lineWidth = 4;
            c.stroke();
            c.strokeStyle = '#d9a55c';
            c.lineWidth = 1.8;
            c.stroke();
            c.beginPath();
            c.moveTo(x, y - 25);
            c.bezierCurveTo(x + way * 5, y - 28, x + way * 10, y - 22, x + way * 16, y - 25);
            c.lineTo(x + way * 16, y - 14.5);
            c.bezierCurveTo(x + way * 10, y - 11.5, x + way * 5, y - 17.5, x, y - 14.5);
            c.closePath();
            c.fillStyle = '#fff';
            c.fill();
            c.strokeStyle = LAND_INK;
            c.lineWidth = 1.5;
            c.stroke();
        }
        // The water in front of everything, and stars at night.
        const wave = x => foot + 0.8 * Math.sin(x / 9);
        if (sea) {
        c.fillStyle = dark ? '#0f6470' : '#56ced8';
        c.beginPath();
        c.moveTo(0, H);
        for (let x = 0; x < N; x += 2) c.lineTo(x, wave(x));
        c.lineTo(W, wave(W));
        c.lineTo(W, H);
        c.fill();
        c.strokeStyle = dark ? 'rgba(190,240,245,.45)' : 'rgba(255,255,255,.9)';
        c.lineWidth = 1.2;
        c.beginPath();
        for (let x = 0; x < N; x += 2) c.lineTo(x, wave(x));
        c.stroke();
        }
        if (dark) {
            const sky = landRandom(seed + ':sky');
            c.globalCompositeOperation = 'destination-over';
            for (let j = Math.round(W / 24); j > 0; j--) {
                c.fillStyle = 'rgba(255,255,255,' + (0.18 + sky() * 0.42).toFixed(2) + ')';
                c.beginPath();
                c.arc(sky() * W, sky() * H * 0.72, 0.5 + sky() * 0.8, 0, 7);
                c.fill();
            }
        }
        cv.width = c.canvas.width;
        cv.height = c.canvas.height;
        cv.getContext('2d').drawImage(c.canvas, 0, 0);
    }
    // The seasons by name, under the land.
    function landAxisHtml(when, W, timeAt, plain) {
        let out = '';
        let year = '';
        const sign = plain ? 8 : 26;    // (the picture of the season and its gap)
        landSeasons(when, (from, to, season) => {
            const w = to - from;
            const d = new Date(Date.parse(timeAt(from + (from ? 1 : 0))));
            if (isNaN(d.getTime()) || w < 14) return;
            const y = String(d.getUTCFullYear());
            const month = CV_MONTHS[d.getUTCMonth()];
            const long = month + (y !== year && W >= 600 ? ' ' + y : '');
            const text = w > sign + long.length * 7.4 ? long : (w > sign + month.length * 7.4 ? month : '');
            if (text === long) year = y;
            out += '<span style="left:' + (from / W * 100).toFixed(2) + '%" data-season="' + season + '">' + (plain ? '' : '<i class="fas ' + TILE_SEASONS.find(x => x[0] === season)[2] + '" aria-hidden="true"></i>') + text + '</span>';
        });
        return '<div class="cv-land-axis" aria-hidden="true">' + out + '</div>';
    }
    // Thin charts under the land, on the same way of time. A strip is
    // { key, title, tools, fmt, v: [numbers or null], invert } or, with `down`,
    // what came (up) and what left (down) in every epoch.
    const STRIP_H = 40;
    const landMost = list => { let i = 0; list.forEach((v, j) => { if (v > list[i]) i = j; }); return i; };
    // (the height of a bar goes by the square root: the small moves stay in sight)
    function landBars(s, W, H, X) {
        const n = s.v.length;
        const most = Math.max(...s.v, ...s.down) || 1;
        const w = Math.max(1, Math.min(9, W / n - 0.8));
        const mid = H / 2;
        const bars = (list, up) => list.map((v, i) => {
            if (!(v > 0)) return '';
            const h = Math.max(1, Math.sqrt(v / most) * (mid - 1)).toFixed(1);
            return 'M' + Math.max(0, Math.min(W - w, X(i) - w / 2)).toFixed(1) + ',' + mid + 'v' + (up ? '-' : '') + h + 'h' + w.toFixed(1) + 'v' + (up ? '' : '-') + h + 'z';
        }).join('');
        // (what holders took out is the outer end of what left)
        const apart = !s.apart ? '' : s.apart.map((v, i) => {
            const o = Math.min(v || 0, s.down[i] || 0);
            if (!(o > 0)) return '';
            const all = Math.max(1, Math.sqrt(s.down[i] / most) * (mid - 1));
            const own = Math.sqrt((s.down[i] - o) / most) * (mid - 1);
            return all - own < 0.5 ? '' : 'M' + Math.max(0, Math.min(W - w, X(i) - w / 2)).toFixed(1) + ',' + (mid + own).toFixed(1) + 'v' + (all - own).toFixed(1) + 'h' + w.toFixed(1) + 'v-' + (all - own).toFixed(1) + 'z';
        }).join('');
        return '<path class="is-in" d="' + bars(s.v, true) + '"/><path class="is-out" d="' + bars(s.down, false) + '"/>' + (apart ? '<path class="is-apart" d="' + apart + '"/>' : '') + '<line class="cv-strip-zero" x1="0" x2="' + W + '" y1="' + mid + '" y2="' + mid + '"/>';
    }
    function landStripsHtml(strips, W, n, e0) {
        const X = i => (n > 1 ? i / (n - 1) * W : W / 2);
        return strips.map((s, at) => {
            if (s.quiet) return '';
            let d = '';
            let note = '';
            if (s.down) {
                d = landBars(s, W, STRIP_H, X);
                const u = landMost(s.v);
                const o = landMost(s.down);
                note = (W < 600 ? '' : 'The largest: ') + (s.v[u] > 0 ? '<b class="is-in">+' + s.fmt(s.v[u]) + '</b> in ' + (e0 + u) : '') + (s.v[u] > 0 && s.down[o] > 0 ? ', ' : '') + (s.down[o] > 0 ? '<b class="is-out">-' + s.fmt(s.down[o]) + '</b> in ' + (e0 + o) : '');
                if (!(s.v[u] > 0) && !(s.down[o] > 0)) return '';
            } else {
                const known = s.v.map((v, i) => [v, i]).filter(x => x[0] !== null && x[0] !== undefined);
                if (known.length < 2) return '';
                const hi = known.reduce((a, b) => (b[0] > a[0] ? b : a));
                const lo = known.reduce((a, b) => (b[0] < a[0] ? b : a));
                if (hi[0] === lo[0]) return '';
                const span = hi[0] - lo[0];
                const Y = v => { const t = (v - lo[0]) / span; return (3 + (s.invert ? t : 1 - t) * (STRIP_H - 6)).toFixed(1); };
                let line = '';
                let before = -2;
                known.forEach(([v, i]) => { line += (i === before + 1 ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(v); before = i; });
                d = '<path class="cv-strip-line" d="' + line + '"/>';
                const last = known[known.length - 1];
                const best = s.invert ? lo : hi;
                note = '<b>' + s.fmt(last[0]) + '</b>' + (last[1] === n - 1 ? ' now' : '') + (best[0] !== last[0] ? ', ' + (s.invert ? 'best ' : 'most ') + s.fmt(best[0]) + ' in ' + (e0 + best[1]) : '');
            }
            return '<div class="cv-strip" data-strip="' + at + '"><div class="cv-strip-head">' + (s.tools && W < 600 ? '' : '<span>' + s.title + '</span>') + (s.tools || '') + '<small>' + note + '</small></div>' +
                '<svg viewBox="0 0 ' + W + ' ' + STRIP_H + '" height="' + STRIP_H + '" preserveAspectRatio="none" aria-hidden="true">' + d + '<line class="tracker-line-svg" x1="-999" x2="-999" y1="0" y2="' + STRIP_H + '"></line></svg></div>';
        }).join('');
    }
    // opts: { pick: the staker shown alone, onEpoch: what a click on the chart does, seed, strips,
    // height, air, fmt, amount, floor: for one layer only, the part of the height
    // that the lowest value has, the land is cut there and stands on no water }
    function cvRenderLayers(box, m, opts) {
        if (!box) return;
        opts = opts || {};
        const pick = opts.pick;
        const pickAttr = opts.pickAttr || 'data-tl-pick';
        const many = m.epochs.length > 2 && m.epochs.some(e => e.active > 0);
        box.style.display = many ? 'block' : 'none';
        if (!many) { box.innerHTML = ''; box.__cvLand = null; return; }
        const W = box.clientWidth;
        box.__cvW = W;
        if (landLater(box, () => cvRenderLayers(box, m, opts))) return;
        const H = opts.height ? opts.height(W) : (W < 600 ? 238 : 330);
        const plain = cvPlain && !opts.bars;
        const air = plain ? 40 : opts.air || LAND_AIR;
        const sea = opts.floor || plain ? 0 : LAND_SEA;
        const fmt = opts.fmt || cvTlShort;
        const { e0, n, list, by } = cvLayersData(m);
        // One staker chosen: its band alone, on a scale of its own.
        const lone = pick ? list.find(l => l.name === pick) || null : null;
        const drawn = lone ? [lone] : list;
        const sums = new Float64Array(n);
        drawn.forEach(l => l.v.forEach((v, i) => { sums[i] += v; }));
        const max = Math.max(...sums) || 1;
        const tall = H - air - sea;
        const foot = H - sea;
        const least = opts.floor ? Math.min(...sums.filter(v => v > 0)) : 0;
        const rise = v => (opts.floor ? (v > 0 ? (opts.floor + (1 - opts.floor) * (v - least) / ((max - least) || 1)) * tall : 0) : v / max * tall);
        const X = i => (n > 1 ? i / (n - 1) * W : W / 2);
        const epochAt = x => Math.max(0, Math.min(n - 1, Math.round(Math.min(W, x) / W * (n - 1))));
        const lines = [];
        let base = new Float64Array(Math.ceil(W) + 1);
        drawn.forEach(l => {
            const lo = base;
            const own = landLine(l.v, W);
            base = lo.map((u, x) => u + rise(own[x]));
            lines.push({ color: l.color, lo, hi: base });
        });
        const crown = base;
        const last = crown.length - 1;
        let paths = '';
        let tags = '';
        let outs = '';
        const every = Math.max(2, Math.min(6, Math.round(W / (n - 1))));
        drawn.forEach((l, at) => {
            const k = list.indexOf(l);
            const { lo, hi } = lines[at];
            let up = '';
            let down = '';
            for (let x = 0; x < last + every; x += every) {
                const p = Math.min(last, x);
                const px = Math.min(W, p).toFixed(0);
                up += (x ? 'L' : 'M') + px + ',' + (foot - hi[p]).toFixed(1);
                down = 'L' + px + ',' + (foot - lo[p]).toFixed(1) + down;
            }
            paths += '<path class="cv-ly" data-ly="' + k + '" d="' + up + down + 'Z"' + (plain ? ' style="fill:' + (drawn.length > 1 ? l.color : 'url(#' + box.id + '-soft)') + '"' : '') + '/>';
            // (what holders have taken out is the hatched top of the band, where it can be seen)
            if (l.out) {
                const off = landLine(l.out, W);
                let edge = '';
                let back = '';
                const close = () => { if (edge) outs += 'M' + edge.slice(1) + back + 'Z'; edge = ''; back = ''; };
                for (let x = 0; x <= last; x++) {
                    const h = opts.floor ? 0 : rise(off[x]);
                    if (h < 0.7) { close(); continue; }
                    edge += 'L' + x + ',' + (foot - hi[x]).toFixed(1);
                    back = 'L' + x + ',' + (foot - Math.max(lo[x], hi[x] - h)).toFixed(1) + back;
                }
                close();
            }
            // (in the plain look the last layer carries the line of the whole)
            if (plain && at === drawn.length - 1) paths = (drawn.length > 1 ? '' : '<defs><linearGradient id="' + box.id + '-soft" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + l.color + '" stop-opacity=".5"/><stop offset="1" stop-color="' + l.color + '" stop-opacity=".08"/></linearGradient></defs>') +
                paths + '<path class="cv-ly-top" d="' + up + '"' + (drawn.length > 1 ? '' : ' style="stroke:' + l.color + '"') + '/>';
            if (!l.name || drawn.length < 2) return;
            // The place of the name: the window of its width in which the band is thickest.
            const title = cvLayerTitle(m, l.name);
            const room = width => {
                const w = Math.max(1, Math.ceil(width));
                let best = null;
                for (let x = 0; x + w < hi.length; x += 3) {
                    let a = -Infinity;
                    let b = Infinity;
                    for (let j = x; j <= x + w; j += 3) { if (lo[j] > a) a = lo[j]; if (hi[j] < b) b = hi[j]; }
                    const score = (b - a) * (1 + 0.2 * x / hi.length);
                    if (b - a > 0 && (!best || score > best.score)) best = { score, h: b - a, x: x + w / 2, y: foot - (a + b) / 2 };
                }
                return best;
            };
            const full = room(opts.words ? 30 + title.length * 7.4 : 40 + title.length * 6.9);
            const small = opts.words || (full && full.h >= 23) ? null : room(22);
            const spot = full && full.h >= 23 ? full : (small && small.h >= 17 ? small : null);
            if (spot) {
                tags += '<button type="button" class="cv-ly-tag' + (spot === full ? '' : ' is-small') + '" ' + pickAttr + '="' + escapeHtml(l.name) + '" data-ly="' + k +
                    '" style="left:' + (spot.x / W * 100).toFixed(2) + '%;top:' + spot.y.toFixed(1) + 'px"' + (spot === full ? '' : ' data-cv-tip="' + escapeHtml(title) + '"') +
                    ' aria-label="Only ' + escapeHtml(title) + '">' + (opts.words ? '' : cvSourceLogoMini(cvTlSource(l.name), 96)) + (spot === full ? '<span>' + escapeHtml(title) + '</span>' : '') + '</button>';
            }
        });
        // The seasons go by the date of the epochs.
        const E = m.selectedEpoch;
        const time = i => { for (let j = i; j >= 0; j--) if (by[j] && by[j].ts) return by[j].ts; return (by.find(e => e && e.ts) || {}).ts || null; };
        const season = by.map((e, i) => { const t = Date.parse(time(i)); return TILE_SEASONS[Math.floor(((new Date(isFinite(t) ? t : Date.now()).getUTCMonth() + 1) % 12) / 3)][0]; });
        const when = Array.from(crown, (u, x) => season[epochAt(x)]);
        // The highest point has a flag with its number, the last epoch a number.
        let top = 0;
        sums.forEach((v, i) => { if (v > sums[top]) top = i; });
        const day = i => { const t = time(i); return t ? ', ' + cvEpochDate(t) : ''; };
        const amount = i => (opts.amount ? opts.amount(sums[i]) : formatNumber(lamportsToSol(sums[i]), 0) + ' SOL') + ' in epoch ' + (e0 + i) + day(i);
        const high = i => foot - rise(sums[i]);
        // (near the right edge the number of the peak stands on the other side of its flag)
        const flip = X(top) + 81 > W - 58;
        const peak = sums[top] > sums[n - 1] * 1.02 && (X(top) < W - 96 || (W - X(top) > 20 && high(n - 1) - high(top) > 20));
        // (a land that is cut at its foot says how much the lowest point is)
        let low = '';
        if (opts.floor) {
            let i = 0;
            sums.forEach((v, j) => { if (v > 0 && !(sums[i] > 0 && sums[i] <= v)) i = j; });
            const x = Math.max(34, Math.min(W - 34, X(i)));
            low = '<span class="cv-land-no is-low" style="left:' + x.toFixed(1) + 'px;top:' + (high(i) + 12).toFixed(1) + 'px" data-cv-tip="' + escapeHtml('The least: ' + amount(i)) + '">' + fmt(sums[i]) + '</span>';
        }
        const numbers = (peak ? '<span class="cv-land-no" style="' + (flip ? 'right:' + (W - X(top) + 10).toFixed(1) : 'left:' + (Math.max(10, X(top)) + 21).toFixed(1)) + 'px;top:' + (high(top) - 36).toFixed(1) + 'px" data-cv-tip="' + escapeHtml('The most: ' + amount(top)) + '">' + fmt(sums[top]) + '</span>' : '') +
            (sums[n - 1] > 0 ? '<span class="cv-land-no" style="right:4px;top:' + Math.max(2, high(n - 1) - 36).toFixed(1) + 'px" data-cv-tip="' + escapeHtml(amount(n - 1)) + '">' + fmt(sums[n - 1]) + '</span>' : '') + low;
        const chosen = E !== null && E >= e0 && E < e0 + n - 1;
        const mark = chosen ? '<line class="selected-epoch-line" x1="' + X(E - e0).toFixed(1) + '" x2="' + X(E - e0).toFixed(1) + '" y1="0" y2="' + H + '"></line>' : '';
        const legend = box.querySelector('.cv-ly-legend');
        const slid = legend ? legend.scrollLeft : 0;
        // (it rises from left to right once, not at every new number)
        const fresh = !landShown.has(box.id + opts.seed);
        landShown.add(box.id + opts.seed);
        const strips = ((!lone || opts.words) && opts.strips ? opts.strips(e0, n, by) : []).filter(Boolean);
        box.__cvFmt = fmt;
        box.__cvLayers = m;
        box.__cvLayersLone = lone;
        box.__cvLayersPick = opts.onEpoch;
        box.__cvStrips = strips;
        box.__cvLand = { W, H, sea, air, lines, crown, when, seed: opts.seed || 'land', peak: peak ? Math.max(10, Math.round(X(top))) : null,
            free: [[W - 62, W + 9]].concat(peak ? [flip ? [X(top) - 68, X(top) + 14] : [X(top) - 16, X(top) + 68]] : []) };
        const pin = chosen ? '<span class="cv-land-ep" style="left:' + Math.max(34, Math.min(W - 34, X(E - e0))).toFixed(1) + 'px">Epoch ' + E + '</span>' : '';
        if (opts.bars) {
            // (stake in motion: bars in the place of the land)
            paths = landBars(opts.bars(n, by), W, H, X);
            box.__cvLand = null;
        }
        if (plain) {
            box.__cvLand = null;
            paths += [peak ? top : -1, n - 1].filter(i => i >= 0 && sums[i] > 0).map(i => '<circle class="cv-ly-dot" cx="' + Math.max(4, Math.min(W - 4, X(i))).toFixed(1) + '" cy="' + high(i).toFixed(1) + '" r="3.5"' + (drawn.length > 1 ? '' : ' style="fill:' + drawn[0].color + '"') + '/>').join('');
        }
        if (outs && !opts.bars) paths += '<defs><pattern id="' + box.id + '-out" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect class="cv-out-a" width="5" height="5"/><rect class="cv-out-b" width="2.4" height="5"/></pattern></defs><path class="cv-ly-out" d="' + outs + '" fill="url(#' + box.id + '-out)"/>';
        // (what a pool counts and the chain does not show is hatched, as in its bar)
        const hatch = opts.hatch ? '<i class="cv-ly-hatch" aria-hidden="true" style="clip-path:polygon(0 100%,' + Array.from({ length: Math.ceil(crown.length / every) + 1 }, (_, j) => Math.min(last, j * every)).map(x => (Math.min(W, x) / W * 100).toFixed(2) + '% ' + ((foot - crown[x]) / H * 100).toFixed(2) + '%').join(',') + ',100% 100%)"></i>' : '';
        const told = outs && opts.outNote ? '<p class="cv-out-line" data-cv-tip="Whoever gives the token of a pool back can take stake instead of SOL. It counts with the pool until it is gone.">' + OUT_SIGN + 'Taken out of its pool, gone with the next epoch</p>' : '';
        box.innerHTML = (opts.words ? '' : cvLayersLegendHtml(list, E !== null && E >= e0 && E < e0 + n ? E - e0 : n - 1, lone, m)) + told + '<div class="cv-ly-plot' + (fresh ? ' is-new' : '') + (opts.bars ? ' is-bars' : '') + (plain ? ' is-plain' : '') + '" style="height:' + H + 'px">' + (opts.bars || plain ? '' : '<canvas class="cv-land" aria-hidden="true"></canvas>') +
            '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">' + paths + mark +
            '<line class="tracker-line-svg" x1="-999" x2="-999" y1="0" y2="' + H + '"></line></svg>' + hatch + (opts.bars ? '' : tags + numbers) + pin + '<div class="pool-tooltip cv-flow-tip cv-ly-tip" aria-hidden="true"></div></div>' +
            landAxisHtml(when, W, x => time(epochAt(x)), plain) + landStripsHtml(strips, W, n, e0);
        if (slid) box.querySelector('.cv-ly-legend').scrollLeft = slid;
        landPaint(box);
        cvLayersWire(box);
    }
    const cvLayerTitle = (m, name) => (m.titleOf ? m.titleOf(name) : cvTlSource(name).title);
    // ---------- who holds the stake: one bar (v3.18.0) ----------
    // The stake of a pool or of an owner by validator, the largest first; those
    // that would be thinner than a hair stand together at the end. The names of
    // the largest under it are ways to their pages. A search lights up who is found.
    const landVotes = v => (v.info || {}).vote_pubkey;
    const landName = v => { const raw = cleanText((v.info || {}).name || '').trim(); return hasRealName(raw) ? raw : shortenPubkey(raw || landVotes(v)); };
    // How many of the largest ones hold this part of a stake.
    function landHolders(list, stake, sum, part) {
        let n = 0;
        for (let s = 0; n < list.length && s < sum * part; n++) s += stake(list[n]);
        return n;
    }
    const landColor = group => (group === 'OTHER' ? '#8A94A6' : STAKER_COLORS[cvOwners.has(group) ? cvOwners.get(group).groups[0].group : group] || cvPaletteColor(0));
    const landPct = (lamports, sum) => { const x = sum > 0 ? lamports / sum * 100 : 0; return (x > 0 && x < 0.1 ? '<0.1' : formatNumber(x, x < 10 ? 1 : 0)) + '%'; };
    // part: one part of the stake that is chosen (see cvPartsHtml), or null for all of it.
    function cvPoolSpread(group, epoch, validators, query, part) {
        const box = document.getElementById('pool-spread');
        if (!box) return;
        const stake = v => (part ? part.of(v) : (v.poolStake || {}).active_lamports || 0);
        const list = (validators || []).filter(v => stake(v) >= (part ? 1 : MIN_ACTIVE_STAKE)).sort((a, b) => stake(b) - stake(a));
        const sum = list.reduce((a, v) => a + stake(v), 0);
        box.style.display = sum > 0 && list.length > 1 ? '' : 'none';
        box.__cvSpread = [group, epoch, validators, query, part];
        if (!(sum > 0) || list.length < 2 || landLater(box, () => cvPoolSpread(...box.__cvSpread))) return;
        const W = box.clientWidth;
        box.__cvSpreadWidth = W;
        const terms = query ? splitSearchTerms(query) : [];
        const on = v => !terms.length || terms.some(t => validatorSearchText(v).full.includes(t));
        let n = 0;
        while (n < list.length && n < 60 && stake(list[n]) / sum * W >= 5) n++;
        if (list.length - n === 1) n = list.length;
        const shown = list.slice(0, n);
        const rest = list.slice(n);
        const left = rest.reduce((a, v) => a + stake(v), 0);
        const way = v => ' data-cv-nav href="' + escapeHtml(validatorHref(landVotes(v), epoch)) + '"';
        const tip = (v, i) => escapeHtml('#' + (i + 1) + ' ' + landName(v) + '\n' + cvTlShort(stake(v)) + ' SOL, ' + landPct(stake(v), sum) + ' of this stake');
        const restOn = terms.length ? rest.filter(on).length : 0;
        const bar = shown.map((v, i) => '<a' + way(v) + ' tabindex="-1" data-cv-tip="' + tip(v, i) + '"' + (on(v) ? '' : ' class="is-off"') + ' style="flex-grow:' + Math.max(1, Math.round(stake(v) / sum * 10000)) + ';--a:' + Math.max(0.62, 1 - i * 0.045).toFixed(3) + '"></a>').join('') +
            (rest.length ? '<i class="is-rest' + (terms.length && !restOn ? ' is-off' : '') + '" data-cv-tip="' + escapeHtml(formatNumber(rest.length, 0) + ' more validators\n' + cvTlShort(left) + ' SOL, ' + landPct(left, sum) + ' of this stake') + '" style="flex-grow:' + Math.round(left / sum * 10000) + '"></i>' : '');
        const even = stake(list[0]) < sum / list.length * 1.6;
        const names = even ? [] : list.slice(0, W < 600 ? 3 : 5).filter(v => stake(v) >= sum / list.length * 1.6);
        let facts = '';
        if (terms.length) {
            const found = list.filter(on);
            const s = found.reduce((a, v) => a + stake(v), 0);
            facts = found.length ? '<b>' + formatNumber(found.length, 0) + '</b> of ' + formatNumber(list.length, 0) + ' found, together <b>' + cvTlShort(s) + ' SOL</b>, ' + landPct(s, sum) + ' of this stake' : 'No validator matches these words';
        } else if (part && list.length <= 3) {
            facts = '<b>' + escapeHtml(part.label) + '.</b> ' + formatNumber(list.length, 0) + ' validators have it.';
        } else if (list.length > 3) {
            const count = part ? list.length : validators.filter(v => v.poolStake && meetsStakeThreshold(v.poolStake.active_lamports, v.poolStake.activating_lamports)).length;
            // (a validator with stake from two programs of an owner counts once)
            const twice = part || !cvOwners.has(group) ? 0 : validators.filter(v => ((v.poolStake || {}).parts || []).filter(g => meetsStakeThreshold(g.active_lamports, g.activating_lamports)).length > 1).length;
            facts = (part ? '<b>' + escapeHtml(part.label) + '.</b> ' : '') + (even ? 'All get about the same. ' : '') + 'Half of ' + (part ? 'it' : 'the stake') + ' is with <b>' + formatNumber(landHolders(list, stake, sum, 0.5), 0) + '</b> of ' + formatNumber(count, 0) + ' validators.' +
                (twice ? ' ' + formatNumber(twice, 0) + (twice === 1 ? ' has' : ' have') + ' stake from more than one of its ' + cvPartWord(group) + '.' : '');
        }
        box.innerHTML = '<div class="cv-ow cv-sp" style="' + (part && part.paint ? part.paint : '--c:' + (part ? PW_COLORS[Number((/p(\d)/.exec(part.cls) || [0, 0])[1])] : landColor(group))) + '"><div class="cv-ow-bar">' + bar + '</div>' +
            (names.length ? '<div class="cv-ow-keys">' + names.map(v => '<a' + way(v) + '>' + cvMiniLogoHtml(isValidHttpUrl((v.info || {}).icon_url) ? v.info.icon_url : '', landName(v), landVotes(v)) + escapeHtml(landName(v)) + ' <b>' + landPct(stake(v), sum) + '</b></a>').join('') + '</div>' : '') +
            (facts ? '<p class="cv-sp-facts">' + facts + '</p>' : '') + '</div>';
    }
    window.addEventListener('resize', debounce(() => {
        const box = document.getElementById('pool-spread');
        if (box && box.offsetParent && box.__cvSpread && box.clientWidth !== box.__cvSpreadWidth) cvPoolSpread(...box.__cvSpread);
    }, 220));
    // ---------- the small chart of a card: a hill of the same land (v3.17.0) ----------
    // The line of the chart stays what it was (from the lowest to the highest
    // value), under it lies the soil of the pool with a light edge. At this size
    // the seasons would read as one more thing to understand, so they stay away.
    // The parts of an owner, epoch by epoch, for the hill of its card: the band
    // of a part is as thick as its share of the stake in that epoch.
    const hillLayers = (names, series) => names.map(name => ({ name, color: cvPartColor(name), at: new Map((series(name) || []).map(d => [Number(d.epoch), d.value])) }));
    function landMini(container, points, W, H, group, layers) {
        const svg = container.querySelector('svg');
        if (!svg || points.length < 2) return;
        container.classList.add('is-hill');
        container.__cvHill = { points, W, H, group, layers };
        const cv = document.createElement('canvas');
        cv.className = 'cv-hill';
        cv.setAttribute('aria-hidden', 'true');
        svg.before(cv);
        landMiniPaint(container);
    }
    function landMiniPaint(container) {
        const cv = container.querySelector('canvas.cv-hill');
        if (!cv || !container.__cvHill) return;
        const { points, W, H, group, layers } = container.__cvHill;
        const k = Math.min(2, window.devicePixelRatio || 1);
        const top = 8;
        cv.width = Math.round(W * k);
        cv.height = Math.round((H + top) * k);
        cv.style.height = (H + top) + 'px';
        const c = cv.getContext('2d');
        c.scale(k, k);
        c.translate(0, top);
        const N = Math.ceil(W) + 1;
        const y = new Float64Array(N);
        const dry = new Array(N);   // (an epoch without stake is water)
        let j = 0;
        for (let x = 0; x < N; x++) {
            while (j < points.length - 2 && points[j + 1].x < x) j++;
            const a = points[j];
            const b = points[j + 1];
            const t = Math.max(0, Math.min(1, (x - a.x) / ((b.x - a.x) || 1)));
            y[x] = a.y + (b.y - a.y) * t;
            dry[x] = a.none && b.none ? 'sea' : 'land';
        }
        // The ground line of every band, from the bottom up.
        const bands = layers && layers.length > 1 ? (() => {
            const parts = points.map(p => { const v = layers.map(l => l.at.get(Number(p.epoch)) || 0); const sum = v.reduce((a, x) => a + x, 0) || 1; let run = 0; return v.map(x => (run += x) / sum); });
            const rows = layers.map(() => new Float64Array(N));
            let i = 0;
            for (let x = 0; x < N; x++) {
                while (i < points.length - 2 && points[i + 1].x < x) i++;
                const t = Math.max(0, Math.min(1, (x - points[i].x) / ((points[i + 1].x - points[i].x) || 1)));
                layers.forEach((l, k) => { rows[k][x] = H - (H - y[x]) * (parts[i][k] + (parts[i + 1][k] - parts[i][k]) * t); });
            }
            return rows;
        })() : null;
        const shape = (up, down, from, to) => {
            c.beginPath();
            for (let x = from; x <= to; x++) c.lineTo(x, up(x));
            for (let x = to; x >= from; x--) c.lineTo(x, down(x));
            c.fill();
        };
        const night = document.body.classList.contains('dark-theme-body');
        const deep = c.createLinearGradient(0, 0, 0, H);
        deep.addColorStop(0, 'rgba(255,255,255,.1)');
        deep.addColorStop(0.35, 'rgba(8,22,38,.04)');
        deep.addColorStop(1, 'rgba(8,22,38,.36)');
        c.lineJoin = 'round';
        landSeasons(dry, (from, to, name) => {
            if (name === 'sea') {
                c.fillStyle = night ? '#1c6f86' : '#7fd8e2';
                shape(() => H - 4, () => H, from, to);
                return;
            }
            if (bands) {
                layers.forEach((l, k) => { c.fillStyle = l.color; shape(x => bands[k][x], x => (k ? bands[k - 1][x] : H), from, to); });
            } else {
                c.fillStyle = landColor(group);
                shape(x => y[x], () => H, from, to);
            }
            c.fillStyle = deep;
            shape(x => y[x], () => H, from, to);
            c.beginPath();
            for (let x = from; x <= to; x++) c.lineTo(x, y[x] + 0.6);
            c.strokeStyle = night ? 'rgba(255,255,255,.5)' : 'rgba(255,255,255,.75)';
            c.lineWidth = 1.6;
            c.stroke();
        });
    }
    // Who is who, above the layers: the ring of a logo has the colour of its
    // band. The largest first, by the epoch on the page, then what has no name;
    // those without stake in that epoch stand at the end, paler. A click keeps
    // one staker alone, in the layers and in the list of moves; a second click
    // brings all back.
    function cvLayersLegendHtml(list, at, lone, m) {
        const known = l => (l.name === null ? 2 : (l.name === 'OTHER' ? 1 : 0));
        const items = list.map((l, k) => ({ l, k, v: l.v[at] >= MIN_ACTIVE_STAKE ? l.v[at] : 0 }))
            .sort((a, b) => ((b.v > 0) - (a.v > 0)) || (known(a.l) - known(b.l)) || (b.v - a.v) || (a.k - b.k));
        if (list.length < 2) return '';
        const sum = items.reduce((a, x) => a + x.v, 0) || 1;
        return '<div class="cv-ly-legend' + (lone ? ' has-pick' : '') + '" role="group" aria-label="Stakers: choose one to see it alone">' + items.map(x => {
            const gone = x.v > 0 ? '' : ' is-gone';
            const share = x.v / sum * 100;
            const value = '<b>' + cvTlShort(x.v) + '</b>' + (x.v > 0 ? '<small>' + (share < 1 ? '<1' : formatNumber(share, 0)) + '%</small>' : '');
            if (!x.l.name) return '<span class="cv-ly-chip is-few' + gone + '" data-ly-chip="' + x.k + '" style="--c:' + x.l.color + '"><i></i><span>Smaller ones</span>' + value + '</span>';
            const g = cvTlSource(x.l.name);
            const on = lone === x.l;
            return '<button type="button" class="cv-ly-chip' + (on ? ' is-on' : '') + gone + '" data-tl-pick="' + escapeHtml(x.l.name) + '" data-ly-chip="' + x.k + '" aria-pressed="' + on + '" style="--c:' + x.l.color + '">' +
                cvSourceLogoMini(g, 96) + '<span>' + escapeHtml(cvLayerTitle(m, x.l.name)) + '</span>' + value + (on ? '<i class="fas fa-xmark" aria-hidden="true"></i>' : '') + '</button>';
        }).join('') + '</div>';
    }
    // The epoch under the pointer: a line and the stakers of that epoch. A row of
    // the list shows its epoch and its staker the same way, without the tooltip.
    function cvLayersAt(box, i, layer, quiet) {
        const m = box.__cvLayers;
        const plot = box.querySelector('.cv-ly-plot');
        if (!m || !plot) return;
        const lines = box.querySelectorAll('.tracker-line-svg');
        const cursor = x => lines.forEach(l => { l.setAttribute('x1', x); l.setAttribute('x2', x); l.style.opacity = x < 0 ? '' : '1'; });
        const tip = plot.querySelector('.cv-ly-tip');
        const { e0, n, list, by } = m.layers;
        box.classList.toggle('has-hover', layer !== null && layer !== undefined && i !== null);
        plot.querySelectorAll('.cv-ly').forEach(p => p.classList.toggle('is-hover', Number(p.getAttribute('data-ly')) === layer));
        box.querySelectorAll('.cv-ly-chip').forEach(c => c.classList.toggle('is-lit', Number(c.getAttribute('data-ly-chip')) === layer));
        if (i === null) {
            cursor(-999);
            tip.classList.remove('visible');
            return;
        }
        const W = plot.clientWidth;
        const x = n > 1 ? i / (n - 1) * W : W / 2;
        cursor(x);
        if (quiet) return;
        const e = by[i];
        const date = e ? cvEpochDate(e.ts) : '';
        const lone = box.__cvLayersLone;
        if (e && e.gap) {
            tip.innerHTML = '<div class="pool-tooltip-title">Epoch ' + (e0 + i) + '</div><div class="cv-flow-more">No record of this epoch</div>';
            tip.classList.add('visible');
            return;
        }
        const rows = list.map((l, k) => ({ l, k, v: l.v[i] })).filter(r => (!lone || r.l === lone) && r.v >= MIN_ACTIVE_STAKE).sort((a, b) => b.v - a.v);
        tip.innerHTML = '<div class="pool-tooltip-title">Epoch ' + (e0 + i) + (date ? '<span class="cv-tip-dim">' + escapeHtml(date) + '</span>' : '') +
            (lone ? '' : '<b class="cv-ly-total">' + (box.__cvFmt || cvTlShort)(e ? e.active : 0) + '</b>') + '</div>' +
            (list.length < 2 ? '' : rows.length ? rows.slice(0, 8).map(r => '<div class="cv-flow-row' + (r.k === layer ? ' is-on' : '') + '">' + (!r.l.name ? '<i class="cv-ly-key" style="background:' + r.l.color + '"></i>' : (m.markOf || (name => cvMark(name, { paint: '--c:' + r.l.color })))(r.l.name)) + '<span class="cv-flow-name">' +
                escapeHtml(r.l.name ? cvLayerTitle(m, r.l.name) : 'Smaller ones') + '</span><span class="cv-flow-val">' + cvTlShort(r.v) + (m.noteOf ? '<span class="cv-tip-dim">' + m.noteOf(r.l.name, i) + '</span>' : '') + '</span></div>').join('') +
                (rows.length > 8 ? '<div class="cv-flow-more">and ' + (rows.length - 8) + ' more</div>' : '') : '<div class="cv-flow-more">No stake</div>') + landStripRows(box.__cvStrips, i);
        tip.classList.add('visible');
        const w = tip.offsetWidth;
        tip.style.left = Math.round(Math.max(0, Math.min(W - w, x + 16 + w > W ? x - 16 - w : x + 16))) + 'px';
    }
    // What the strips say about the epoch under the pointer.
    function landStripRows(strips, i) {
        const row = (name, value, cls) => '<div class="cv-flow-row cv-strip-row"><span class="cv-flow-name">' + name + '</span><span class="cv-flow-val' + (cls ? ' ' + cls : '') + '">' + value + '</span></div>';
        return (strips || []).map(s => (s.down
            ? (s.v[i] > 0 ? row('Came', '+' + s.fmt(s.v[i]), 'is-in') : '') + (s.down[i] > 0 ? row('Left', '-' + s.fmt(s.down[i]), 'is-out') : '') + (s.apart && isOut(s.apart[i]) ? row(OUT_SIGN + s.apartName, s.fmt(s.apart[i])) : '')
            : (s.v[i] === null || s.v[i] === undefined ? '' : row(s.name, s.fmt(s.v[i]))))).join('');
    }
    function cvLayersWire(box) {
        const plot = box.querySelector('.cv-ly-plot');
        const at = (ev) => {
            const r = plot.getBoundingClientRect();
            const n = box.__cvLayers.layers.n;
            return Math.max(0, Math.min(n - 1, Math.round((ev.clientX - r.left) / (r.width || 1) * (n - 1))));
        };
        plot.addEventListener('pointermove', ev => {
            const on = ev.target.closest ? ev.target.closest('[data-ly]') : null;
            cvLayersAt(box, at(ev), on ? Number(on.getAttribute('data-ly')) : null);
        });
        plot.addEventListener('pointerleave', () => cvLayersAt(box, null));
        box.querySelectorAll('.cv-strip > svg').forEach(strip => {
            strip.addEventListener('pointermove', ev => cvLayersAt(box, at(ev), null));
            strip.addEventListener('pointerleave', () => cvLayersAt(box, null));
            strip.addEventListener('click', ev => { const e = box.__cvLayers.layers.by[at(ev)]; if (e && box.__cvLayersPick) box.__cvLayersPick(e.epoch); });
        });
        // A name of the legend under the pointer lights its band.
        const legend = box.querySelector('.cv-ly-legend');
        const light = k => {
            box.classList.toggle('has-hover', k !== null && !box.__cvLayersLone);
            plot.querySelectorAll('.cv-ly').forEach(p => p.classList.toggle('is-hover', Number(p.getAttribute('data-ly')) === k));
        };
        if (legend) legend.addEventListener('pointerover', ev => {
            const chip = ev.pointerType === 'mouse' && ev.target.closest ? ev.target.closest('[data-ly-chip]') : null;
            light(chip ? Number(chip.getAttribute('data-ly-chip')) : null);
        });
        if (legend) legend.addEventListener('pointerleave', () => light(null));
        plot.addEventListener('click', ev => {
            if (ev.target.closest('.cv-ly-tag')) return;
            const m = box.__cvLayers;
            const e = m.layers.by[at(ev)];
            if (e && box.__cvLayersPick) box.__cvLayersPick(e.epoch);
        });
    }

    // ---------- a block of a page has an address: /?validator=...#timeline ----------
    // The button next to the heading copies it. A page opened with such an
    // address shows that block; the blocks above it arrive one after another,
    // so its place is taken again for a moment, until the visitor moves.
    function cvBlockUrl(el) {
        const key = el.getAttribute('data-block-link');
        return window.location.origin + window.location.pathname + window.location.search + (key ? '#' + key : '');
    }
    // (older addresses of blocks that are parts of the roadmap)
    const BLOCK_NOW = { programs: 'roadmap', reach: 'roadmap', calculator: 'roadmap' };
    let cvBlockWanted = /^#[a-z-]{3,24}$/.test(window.location.hash) ? window.location.hash.slice(1) : '';
    function cvOpenBlock(view) {
        const block = view && cvBlockWanted ? view.querySelector('[data-block="' + cvBlockWanted + '"]') || view.querySelector('[data-block="' + (BLOCK_NOW[cvBlockWanted] || cvBlockWanted) + '"]') : null;
        if (!block || !block.offsetParent) return;
        cvBlockWanted = block.getAttribute('data-block');
        window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + '#' + cvBlockWanted);
        cvBlockWanted = '';
        let left = 14;
        const signs = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
        const stop = () => { left = 0; signs.forEach(n => window.removeEventListener(n, stop)); };
        signs.forEach(n => window.addEventListener(n, stop, { passive: true }));
        const take = () => {
            if (left <= 0) return;
            left -= 1;
            block.scrollIntoView({ block: 'start', behavior: 'auto' });
            if (left > 0) setTimeout(take, 150); else stop();
        };
        take();
    }
    // (a link to another block of the page that is open)
    window.addEventListener('hashchange', () => {
        if (!/^#[a-z-]{3,24}$/.test(window.location.hash)) return;
        cvBlockWanted = window.location.hash.slice(1);
        ['validator-detail-view', 'pool-detail-view'].forEach(id => { const view = document.getElementById(id); if (view && view.offsetParent) cvOpenBlock(view); });
    });

    // ============================================================
    // MOVES OF STAKE (v3.5.0): who came to a pool and who left it,
    // and the largest moves of the network, epoch by epoch. The
    // files are written by the server once per epoch with the rule
    // of cvStakeMoves; the manifest names their folder (events_url),
    // without it the blocks and the tab stay away.
    // ============================================================
    let cvEventsUrl = null;
    let cvHistoric = null;                  // { overall, byPool }: the series behind the charts of the pools
    const cvMovesCache = new Map();
    function cvSetEventsUrl(manifest) {
        cvEventsUrl = manifest && typeof manifest.events_url === 'string' && manifest.events_url ? dataApiUrl(manifest.events_url).replace(/\/?$/, '/') : null;
        const tab = document.querySelector('.sp-tab-link[data-tab="timeline"]');
        if (tab) tab.hidden = !cvEventsUrl;
        const nav = document.querySelector('.sp-tabs-nav');
        if (nav) nav.classList.toggle('has-four', !!cvEventsUrl);
    }
    // name: "latest" or "by-group/<GROUP>". Resolves to { names, moves } or null.
    function cvLoadMoves(name) {
        if (!cvEventsUrl) return Promise.resolve(null);
        if (!cvMovesCache.has(name)) {
            const p = cvFetchJsonState(cvEventsUrl + name + '.json').then(r => {
                const d = r.data;
                if (r.state !== 'ok' || !d || !Array.isArray(d.fields) || !Array.isArray(d.events)) return null;
                const at = {};
                d.fields.forEach((f, i) => { at[f] = i; });
                const moves = d.events.map(e => ({ epoch: e[at.epoch], until: e[at.until] || e[at.epoch], vote: e[at.vote], type: e[at.type], before: e[at.before] || 0,
                    after: e[at.after] || 0, other: at.other === undefined ? null : e[at.other], group: at.group === undefined ? d.group : e[at.group],
                    why: (at.why === undefined ? null : e[at.why]) || null }));
                return { names: d.names || {}, moves };
            }).catch(err => {
                console.warn('[stake-dashboard] moves unavailable:', err && err.message);
                cvMovesCache.delete(name);
                return null;
            });
            cvMovesCache.set(name, p);
        }
        return cvMovesCache.get(name);
    }
    // ---------- why a move happened (v3.13.0) ----------
    // The record of the program behind the stake says it; where it does not,
    // there is no word. Counted together, a reason leaves out the epoch it names.
    const cvWhyKey = w => String(w || '').replace(/ \(epoch \d+\)/g, '').replace(/^(meets the rules again), before that: .*$/, '$1');
    const cvWhyHtml = w => (w ? '<span class="cv-tl-why">' + escapeHtml(w) + '</span>' : '');
    // (what holders took out is not a decision of the pool: it did not "take back")
    const isTaken = w => /^taken (out|back) by /.test(w || '');
    // The reason of a move on the page of a validator: its file names the stakers by group.
    function cvWhyOf(vote, mv) {
        const slot = cvProgramsCache.get(vote);
        const list = slot && slot.why && !mv.now ? slot.why[mv.name] : null;
        const hit = Array.isArray(list) ? list.find(w => w[1] === mv.until && w[2] === mv.type) || list.find(w => w[1] === mv.until) : null;
        return hit ? hit[3] || null : null;
    }
    // The moves of a pool or of the network by reason, the largest sum first.
    function cvWhySums(list, net) {
        const by = new Map();
        list.forEach(mv => {
            if (mv.type === 'passed') return;
            const up = mv.after > mv.before;
            const why = mv.why ? cvWhyKey(mv.why) : '';
            const k = [up ? 'in' : 'out', net ? mv.group : '', why].join('|');
            if (!by.has(k)) by.set(k, { k, up, why, group: mv.group, votes: new Set(), sum: 0 });
            const x = by.get(k);
            x.votes.add(mv.vote);
            x.sum += mv.after - mv.before;
        });
        return Array.from(by.values()).sort((a, b) => Math.abs(b.sum) - Math.abs(a.sum));
    }
    const WY_ROWS = 5;
    const WY_LAST = 10;                     // epochs of the short view
    const cvWhyTest = (k, net) => mv => mv.type !== 'passed' && k === [mv.after > mv.before ? 'in' : 'out', net ? mv.group : '', mv.why ? cvWhyKey(mv.why) : ''].join('|');
    // Two columns: why stake left and why it came. A row is a filter for the list below.
    function cvWhyBlockHtml(data, st, net) {
        const told = data.moves.filter(mv => mv.why);
        if (told.length < 6) return '';
        const first = told.reduce((a, mv) => Math.min(a, mv.until), Infinity);
        const last = data.moves.reduce((a, mv) => Math.max(a, mv.until), 0);
        const short = Math.max(first, last - WY_LAST + 1);
        const both = !net && short > first + 2;
        if (both && st.span === undefined) st.span = told.filter(mv => mv.until >= short).length >= 3 ? 'last' : 'all';
        const from = both && st.span !== 'all' ? short : first;
        // (in the network only the programs that give reasons are counted)
        const known = new Set(told.map(mv => mv.group));
        const sums = cvWhySums(data.moves.filter(mv => mv.until >= from && known.has(mv.group)), net);
        // (a phone starts with three)
        const few = window.matchMedia('(max-width: 700px)').matches ? 3 : WY_ROWS;
        const col = up => {
            const named = sums.filter(x => x.up === up && x.why);
            if (!named.length) return '';
            const rows = net ? named : sums.filter(x => x.up === up);
            const all = rows.reduce((a, x) => a + x.sum, 0);
            const top = Math.max.apply(null, rows.map(x => Math.abs(x.sum)));
            const open = st.whyAll === (up ? 'in' : 'out');
            const list = (open ? named : named.slice(0, few)).concat(rows.filter(x => !x.why));
            return '<section class="' + (up ? 'is-in' : 'is-out') + '"><h4>' + (up ? 'Why stake came' : 'Why stake left') + '<b>' + cvSignedShort(all) + '</b></h4>' + list.map(x =>
                '<button type="button" class="cv-wy-row' + (x.why ? '' : ' is-mute') + '" data-wy="' + escapeHtml(x.k) + '" aria-pressed="' + (st.why === x.k) + '">' + (net ? cvSourceLogoMini(cvTlSource(x.group), 96) : '') +
                '<span class="t">' + escapeHtml(x.why ? x.why.charAt(0).toUpperCase() + x.why.slice(1) : 'No reason recorded') + '</span><span class="n">' + formatNumber(x.votes.size, 0) + (x.votes.size === 1 ? ' validator' : ' validators') + '</span>' +
                '<b>' + (x.sum < 0 ? '-' : '+') + cvTlShort(Math.abs(x.sum)) + '</b><i aria-hidden="true"><i style="width:' + Math.max(1.5, Math.abs(x.sum) / top * 100).toFixed(1) + '%"></i></i></button>').join('') +
                (named.length > few ? '<button type="button" class="cv-vd-linkbtn" data-wy-all="' + (open ? '' : (up ? 'in' : 'out')) + '">' + (open ? 'Show less' : (named.length - few === 1 ? 'One more reason' : (named.length - few) + ' more reasons')) + '</button>' : '') + '</section>';
        };
        const cols = col(false) + col(true);
        const span = both ? '<div class="cv-vd-toggle" role="group" aria-label="From when the reasons are counted">' + [['last', 'Last ' + WY_LAST + ' epochs'], ['all', 'Since epoch ' + first]].map(x =>
            '<button type="button" data-wy-span="' + x[0] + '" class="' + (st.span === x[0] ? 'active' : '') + '" aria-pressed="' + (st.span === x[0]) + '">' + x[1] + '</button>').join('') + '</div>' : '';
        return cols ? '<div class="cv-wy">' + span + '<div class="cv-wy-cols">' + cols + '</div></div>' : '';
    }
    function cvWhyPickedHtml(k) {
        const [way, group, why] = k.split('|');
        return cvOnlyHtml(group ? cvSourceLogoMini(cvTlSource(group), 96) : '', (group ? escapeHtml(cvTlSource(group).title) + ', ' : '') + (way === 'in' ? 'more' : 'less') + ' stake: ' + escapeHtml(why || 'no reason in the record'), 'data-wy=""');
    }
    // The reasons of one epoch under its heading, when a part of its rows is folded.
    function cvWhyChips(rows, st, net) {
        if (st.why || rows.length <= MV_ROWS + 1) return '';
        const list = cvWhySums(rows, net).filter(x => x.why && x.votes.size > 1).sort((a, b) => b.votes.size - a.votes.size).slice(0, 4);
        return list.length ? '<div class="cv-wy-chips">' + list.map(x => '<button type="button" class="' + (x.up ? 'is-in' : 'is-out') + '" data-wy="' + escapeHtml(x.k) + '"><b>' + x.votes.size + '</b>' +
            (net ? escapeHtml(cvTlSource(x.group).title) + ': ' : '') + escapeHtml(x.why) + '</button>').join('') + '</div>' : '';
    }

    // On the page of a pool the row is about the validator, so the words are its own.
    const MV_WORDS = { came: 'joined', back: 'joined again', left: 'left', more: 'got more', less: 'got less' };
    const cvMoveKind = mv => (mv.type === 'passed' ? 'passed' : (mv.type === 'came' || mv.type === 'back' ? 'came' : mv.type));
    const cvSnapshotDate = epoch => { const d = epochMap && epochMap.get(Number(epoch)); return d && d.metadata ? cvEpochDate(d.metadata.timestamp_utc) : ''; };
    // "18 left, 2 came": the counts of an epoch in words, the largest group first.
    function cvMoveCounts(list, net) {
        const n = { came: 0, left: 0, more: 0, less: 0, passed: 0 };
        list.forEach(mv => { n[cvMoveKind(mv)]++; });
        const words = net ? { came: 'came', left: 'left', more: 'added', less: 'took back', passed: 'changed hands' }
            : { came: 'joined', left: 'left', more: 'got more', less: 'got less', passed: 'changed hands' };
        return Object.keys(n).filter(k => n[k] > 0).sort((a, b) => n[b] - n[a]).map(k => n[k] + ' ' + words[k]).join(', ');
    }
    const cvMoveNet = list => list.reduce((s, mv) => s + (mv.after - mv.before), 0);
    const cvSignedShort = lamports => (lamports > 0 ? '+' : (lamports < 0 ? '-' : '')) + shortSol(Math.abs(lamportsToSol(lamports))) + ' SOL';
    function cvMoveRowHtml(mv, names, net) {
        const info = cvFindLoadedInfo(mv.vote) || {};
        const raw = String(info.name || names[mv.vote] || '').trim();
        const name = hasRealName(raw) ? raw : shortenPubkey(mv.vote);
        const up = mv.after > mv.before;
        const passed = mv.type === 'passed';
        const freed = passed && isUnlocked(mv.group, mv.other);
        const tone = passed ? 'is-same' : (up ? 'is-in' : 'is-out');
        const avatar = cvMiniLogoHtml(info.icon_url, name, info.identity_pubkey || mv.vote);
        const validator = '<a class="cv-tl-name" data-cv-nav href="' + escapeHtml(validatorHref(mv.vote)) + '">' + cvLinkLabelHtml(name) + '</a>';
        let what;
        if (net) {
            const g = cvTlSource(mv.group);
            what = '<a class="cv-tl-name" data-cv-nav href="' + escapeHtml(poolHref(mv.group, null, mv.vote)) + '">' + cvLinkLabelHtml(g.title) + '</a><small>' +
                (freed ? 'its lockup ended at ' : passed ? 'changed hands at ' : (mv.type === 'less' ? (isTaken(mv.why) ? 'less with ' : 'took back from ') : (mv.type === 'left' ? 'left ' : (mv.type === 'back' ? 'came back to ' : (mv.type === 'came' ? 'came to ' : 'added to '))))) +
                '<a class="cv-mv-at" data-cv-nav href="' + escapeHtml(validatorHref(mv.vote)) + '">' + escapeHtml(name) + '</a>' + cvWhyHtml(mv.why) + '</small>';
        } else {
            what = validator + '<small>' + (freed ? 'the lockup ended, it stayed active' : passed ? 'changed hands, ' + (up ? 'was ' : 'now ') + escapeHtml(mv.other ? cvTlSource(mv.other).title : 'another owner') : MV_WORDS[mv.type] + cvWhyHtml(mv.why)) + '</small>';
        }
        return '<div class="cv-tl-row is-mv ' + tone + '"><span class="cv-tl-dot"><i class="fas ' + (freed ? 'fa-lock-open' : passed ? 'fa-right-left' : (up ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down')) + '" aria-hidden="true"></i></span>' +
            '<span class="cv-tl-logo' + (net ? ' is-pair' : '') + '">' + (net ? cvSourceLogoMini(cvTlSource(mv.group), 96) : '') + '<span class="cv-mv-face" data-initials="' + escapeHtml(getInitials(name, mv.vote)) + '">' + avatar + '</span></span><span class="cv-tl-what">' + what + '</span>' +
            '<span class="cv-tl-sum">' + (passed ? '' : (up ? '+' : '-')) + cvTlSol(Math.abs(mv.after - mv.before)) + '<small> SOL</small></span>' +
            '<span class="cv-tl-then">' + cvTlShort(mv.before) + '<i class="fas fa-arrow-right" aria-hidden="true"></i>' + cvTlShort(mv.after) + '</span></div>';
    }
    // The list of a pool or of the network. st: { filter, pick, epochs, open }.
    const MV_ROWS = 6;
    function cvMovesListHtml(data, st, net) {
        const fits = st.why ? cvWhyTest(st.why, net) : null;
        const chosen = st.pick ? cvMembers(st.pick) : null;
        const list = data.moves.filter(mv => (!chosen || chosen.indexOf(mv.group) >= 0) && (!fits || fits(mv)) && (st.filter === 'all' || cvMoveKind(mv) === st.filter));
        const by = new Map();
        list.forEach(mv => { if (!by.has(mv.until)) by.set(mv.until, []); by.get(mv.until).push(mv); });
        const epochs = Array.from(by.keys()).sort((a, b) => b - a);
        const picked = st.pick ? cvOnlySource(st.pick, 'data-tl-pick=""', '<a class="cv-vd-linkbtn" data-cv-nav href="' + escapeHtml(poolHref(st.pick)) + '">Open its page</a>') : (st.why ? cvWhyPickedHtml(st.why) : '');
        if (!epochs.length) return picked + '<div class="cv-vd-changes-empty">No moves recorded.</div>';
        return picked + '<div class="cv-tl-list">' + epochs.slice(0, st.epochs).map(e => {
            const rows = by.get(e).sort((a, b) => Math.abs(b.after - b.before) - Math.abs(a.after - a.before));
            const whole = st.open.has(e) || rows.length <= MV_ROWS + 1;
            const sum = cvMoveNet(rows.filter(mv => mv.type !== 'passed' || !net));
            const date = cvSnapshotDate(e);
            return '<div class="cv-tl-month cv-mv-epoch"><b>Epoch ' + e + '</b>' + (date ? '<small>' + escapeHtml(date) + '</small>' : '') + '<span>' + cvMoveCounts(rows, net) + '</span><b class="cv-mv-net ' +
                (sum > 0 ? 'cv-vd-pos' : (sum < 0 ? 'cv-vd-neg' : '')) + '">' + cvSignedShort(sum) + '</b></div>' + cvWhyChips(rows, st, net) +
                (whole ? rows : rows.slice(0, MV_ROWS)).map(mv => cvMoveRowHtml(mv, data.names, net)).join('') +
                (whole ? '' : '<button type="button" class="cv-mv-rest" data-mv-open="' + e + '">and ' + (rows.length - MV_ROWS) + ' more in this epoch</button>');
        }).join('') + '</div>' + (epochs.length > st.epochs ? '<button type="button" class="cv-vd-more" data-mv-more="1">Show earlier epochs</button>' : '');
    }
    function cvMovesFilterHtml(data, st, net) {
        const chosen = st.pick ? cvMembers(st.pick) : null;
        const list = data.moves.filter(mv => !chosen || chosen.indexOf(mv.group) >= 0);
        const n = k => (k === 'all' ? list.length : list.filter(mv => cvMoveKind(mv) === k).length);
        return [['all', 'All'], ['came', net ? 'Came' : 'Joined'], ['left', 'Left']].filter(f => f[0] === 'all' || n(f[0]) > 0).map(f => '<button type="button" data-tl-filter="' + f[0] + '"' + (st.filter === f[0] ? ' class="active"' : '') +
            ' aria-pressed="' + (st.filter === f[0]) + '">' + f[1] + '<span class="cv-vd-count">' + formatNumber(n(f[0])) + '</span></button>').join('');
    }
    // One click handler for both lists; true = the state changed.
    function cvMovesClick(t, st) {
        const f = t.closest('[data-tl-filter]');
        const p = t.closest('[data-tl-pick]');
        const o = t.closest('[data-mv-open]');
        const w = t.closest('[data-wy]');
        const span = t.closest('[data-wy-span]');
        const more = t.closest('[data-wy-all]');
        if (f) { st.filter = f.getAttribute('data-tl-filter'); st.why = null; st.epochs = st.first; st.open.clear(); }
        else if (p) { const v = p.getAttribute('data-tl-pick'); st.pick = v && v !== st.pick ? v : null; st.why = null; st.filter = 'all'; st.epochs = st.first; st.open.clear(); }
        else if (w) { const v = w.getAttribute('data-wy'); st.why = v && v !== st.why ? v : null; st.pick = null; st.filter = 'all'; st.epochs = st.first; st.open.clear(); }
        else if (span) { st.span = span.getAttribute('data-wy-span'); st.why = null; }
        else if (more) st.whyAll = more.getAttribute('data-wy-all');
        else if (o) st.open.add(Number(o.getAttribute('data-mv-open')));
        else if (t.closest('[data-mv-more]')) st.epochs += 10;
        else return false;
        return true;
    }
    const cvMovesState = first => ({ filter: 'all', pick: null, why: null, whyAll: '', epochs: first, first, open: new Set() });

    // ---------- the page of a pool ----------
    let cvPoolMoves = null;                 // { group, data, st }
    function cvPoolMovesRender() {
        const P = cvPoolMoves;
        const block = document.getElementById('pool-timeline');
        if (!P || !P.data || !block) return;
        document.getElementById('pool-tl-filter').innerHTML = cvMovesFilterHtml(P.data, P.st, P.net);
        document.getElementById('pool-tl-body').innerHTML = cvWhyBlockHtml(P.data, P.st, P.net) + cvMovesListHtml(P.data, P.st, P.net) +
            '<p class="cv-vd-changes-foot">Moves since epoch ' + DATASET_FIRST_EPOCH + ', the small ones left out. An epoch is the one in which the stake was ordered to move; the new amount is active from the next one.</p>';
    }
    function cvPoolTimeline(group) {
        const block = document.getElementById('pool-timeline');
        const line = document.getElementById('pool-lastmove');
        if (!block || !line) return;
        if (cvPoolMoves && cvPoolMoves.group === group && cvPoolMoves.data) return;
        block.style.display = 'none';
        line.innerHTML = '';
        // (an owner: the moves of all its programs, each row names the program)
        cvPoolMoves = { group, data: null, net: cvOwners.has(group), st: cvMovesState(4) };
        if (isRest(group)) return;
        const mine = cvPoolMoves;
        Promise.all(cvMembers(group).map(g => cvLoadMoves('by-group/' + encodeURIComponent(g)))).then(files => {
            const good = files.filter(Boolean);
            const data = !mine.net ? good[0] : { names: Object.assign({}, ...good.map(d => d.names)), moves: [].concat(...good.map(d => d.moves)) };
            if (cvPoolMoves !== mine || !data || !data.moves.length) return;
            mine.data = data;
            block.style.display = '';
            cvPoolMovesRender();
            cvOpenBlock(document.getElementById('pool-detail-view'));
            const last = data.moves.reduce((a, mv) => Math.max(a, mv.until), 0);
            const rows = data.moves.filter(mv => mv.until === last);
            const net = cvMoveNet(rows);
            const main = cvWhySums(rows, false).filter(x => x.why).sort((a, b) => b.votes.size - a.votes.size)[0];
            const why = main && main.votes.size > 1 && main.votes.size >= rows.length / 2 ? main.votes.size + ' of ' + rows.length + ': ' + main.why : (rows.length === 1 && rows[0].why ? rows[0].why : '');
            line.innerHTML = '<button type="button" class="cv-lastmove" data-mv-go="1"><span class="cv-lastmove-ico">' + cardIco(net < 0 ? 'deactivating' : 'activating') + '</span><span class="cv-lastmove-text"><b class="' + (net > 0 ? 'cv-vd-pos' : (net < 0 ? 'cv-vd-neg' : '')) +
                '">' + cvSignedShort(net) + '</b><span>' + cvMoveCounts(rows, false) + '</span><small>epoch ' + last + (cvSnapshotDate(last) ? ', ' + escapeHtml(cvSnapshotDate(last)) : '') +
                '</small>' + (why ? '<small class="cv-lastmove-why">' + escapeHtml(why) + '</small>' : '') + '</span><span class="cv-lastmove-go">Timeline<i class="fas fa-arrow-down" aria-hidden="true"></i></span></button>';
        });
    }

    // ---------- the tab of the network ----------
    // The largest holders (the locked stakes, two exchanges) have names in the
    // record from epoch 832 on: before it the sum grew by names, not by stake.
    const NET_NAMED_FROM = 832;
    let cvNetModelMemo = null;
    const cvNetSt = cvMovesState(3);
    // All stake that has a name, in the shape the chart of layers reads.
    function cvNetModel() {
        if (!cvHistoric || !cvHistoric.byPool) return null;
        if (cvNetModelMemo && cvNetModelMemo.src === cvHistoric) return cvNetModelMemo;
        const by = new Map();
        const sums = [];
        Object.keys(cvHistoric.byPool).forEach(name => {
            if (isRest(name)) return;
            let sum = 0;
            cvHistoric.byPool[name].forEach(p => {
                const epoch = Number(p.epoch);
                if (epoch < NET_NAMED_FROM) return;
                if (!by.has(epoch)) by.set(epoch, { epoch, ts: ((epochMap.get(epoch) || {}).metadata || {}).timestamp_utc || null, active: 0, groups: [] });
                const e = by.get(epoch);
                e.active += p.value * 1e9;
                e.groups.push({ name, active: p.value * 1e9 });
                sum += p.value;
            });
            sums.push([name, sum]);
        });
        let free = 0;
        const poolColors = new Map(sums.sort((a, b) => b[1] - a[1]).map(x => [x[0], STAKER_COLORS[x[0]] || cvPaletteColor(free++)]));
        cvNetModelMemo = { src: cvHistoric, epochs: Array.from(by.values()).sort((a, b) => a.epoch - b.epoch), poolColors, selectedEpoch: null };
        return cvNetModelMemo;
    }
    function cvNetDraw() {
        const m = cvNetModel();
        const box = document.getElementById('cv-net-layers');
        if (m && m.epochs.length && box) cvRenderLayers(box, m, { pick: cvNetSt.pick, onEpoch: null, seed: 'solana', strips: (e0, n) => {
            // (these two count the whole network, also the stake without a name)
            const all = new Map(cvNetSeries().map(p => [p.epoch, p]));
            const of = Array.from({ length: n }, (x, i) => all.get(e0 + i));
            return [{ title: 'All stake on Solana: what came and what left', fmt: cvTlShort, v: of.map(p => (p ? p.value * 1e9 : 0)), down: of.map(p => (p ? p.down * 1e9 : 0)) },
                { name: 'Validators', title: 'Validators of Solana', fmt: v => formatNumber(v, 0), v: of.map(p => (p ? p.validators : null)) }];
        } });
    }
    function cvNetTimeline() {
        const body = document.getElementById('cv-net-moves');
        if (!body || !cvEventsUrl) return;
        cvStory();
        cvNetDraw();
        if (!body.innerHTML) body.innerHTML = '<div class="chart-no-data">Loading the latest moves...</div>';
        cvLoadMoves('latest').then(data => {
            if (!data) { body.innerHTML = '<div class="chart-no-data">The latest moves are unavailable right now</div>'; return; }
            document.getElementById('cv-net-filter').innerHTML = cvMovesFilterHtml(data, cvNetSt, true);
            body.innerHTML = cvWhyBlockHtml(data, cvNetSt, true) + cvMovesListHtml(data, cvNetSt, true) + '<p class="cv-vd-changes-foot">The last ten epochs, moves of 1,000 SOL and more. Older ones stand on the pages of the pools and of the validators.' +
                (data.moves.some(mv => mv.why) ? ' Reasons come from the records of the programs that publish them, and what holders took out is read from the chain.' : '') + '</p>';
        });
    }
    // ---------- the story of an epoch (v3.21.0) ----------
    // digest_url of the manifest: what happened in every epoch and in the last
    // seven days, as a title and sentences. The newest title stands under the
    // stake of the whole network, the story over the list of the Timeline.
    let cvDigestUrl = null;
    const cvStories = {};                   // latest, week -> what is in the file
    let cvStoryPick = 'latest';
    let cvStoryAll = false;
    // "Epoch 1125: the Foundation takes ..." -> ["Epoch 1125", "The Foundation takes ..."]
    const cvStoryTitle = t => { const i = String(t || '').indexOf(': '); return i < 0 ? ['', String(t || '')] : [t.slice(0, i), t.charAt(i + 2).toUpperCase() + t.slice(i + 3)]; };
    function cvLoadHeadline(manifest) {
        cvDigestUrl = manifest && typeof manifest.digest_url === 'string' && manifest.digest_url ? dataApiUrl(manifest.digest_url).replace(/\/?$/, '/') : null;
        const line = document.getElementById('cv-main-story');
        if (!cvDigestUrl || !line) return Promise.resolve();
        return fetchJsonWithCache(cvDigestUrl + 'index.json', 'stories', 5000).then(d => {
            const newest = d && Array.isArray(d.epochs) ? d.epochs[0] : null;
            if (!newest || !newest.title) return;
            const [when, what] = cvStoryTitle(newest.title);
            line.innerHTML = '<i class="fas fa-bolt" aria-hidden="true"></i><span><b>' + escapeHtml(when) + '</b> ' + escapeHtml(what) + '</span><em>What changed<i class="fas fa-arrow-right" aria-hidden="true"></i></em>';
            line.hidden = false;
        }).catch(() => { /* the page goes without it */ });
    }
    function cvStory() {
        const box = document.getElementById('cv-net-story');
        if (!box || !cvDigestUrl) return;
        const draw = () => {
            const d = cvStories[cvStoryPick];
            if (!d) return;
            const [when, what] = cvStoryTitle(d.title);
            const text = (Array.isArray(d.text) ? d.text : []).filter(Boolean);
            const button = (key, label) => '<button type="button" data-story="' + key + '" class="' + (key === cvStoryPick ? 'active' : '') + '" aria-pressed="' + (key === cvStoryPick) + '">' + label + '</button>';
            box.innerHTML = '<div class="cv-di-top"><span><i class="fas fa-bolt" aria-hidden="true"></i>' + escapeHtml(when) + (d.ended && cvStoryPick === 'latest' ? ' <small>ended ' + escapeHtml(cvEpochDate(d.ended)) + '</small>' : '') + '</span>' +
                (cvStories.week && cvStories.latest ? '<div class="cv-vd-toggle cv-vd-toggle-sm" role="group" aria-label="The epoch or the week">' + button('latest', 'Epoch') + button('week', 'Week') + '</div>' : '') + '</div>' +
                '<h3>' + escapeHtml(what) + '</h3><ul>' + text.slice(0, cvStoryAll ? text.length : 3).map(t => '<li>' + escapeHtml(t) + '</li>').join('') + '</ul>' +
                '<div class="cv-di-foot">' + (text.length > 3 && !cvStoryAll ? '<button type="button" class="cv-al-more" data-story-all="1">The whole story<i class="fas fa-chevron-down" aria-hidden="true"></i></button>' : '') +
                '<a href="/epochs/' + (cvStoryPick === 'latest' && Number(d.epoch) > 0 ? Number(d.epoch) + '/' : '') + '"><i class="fas fa-book-open" aria-hidden="true"></i>' + (cvStoryPick === 'latest' ? 'All its moves' : 'Every epoch') + '</a>' +
                '<a href="' + escapeHtml(cvDigestUrl + 'epochs.xml') + '" target="_blank" rel="noopener"><i class="fas fa-rss" aria-hidden="true"></i>Every epoch as a feed</a></div>';
            box.hidden = false;
        };
        if (cvStories.latest || cvStories.week) { draw(); return; }
        Promise.all(['latest', 'week'].map(k => cvFetchJsonState(cvDigestUrl + k + '.json').then(r => { if (r.state === 'ok' && r.data && r.data.title) cvStories[k] = r.data; }).catch(() => null))).then(() => {
            if (!cvStories.latest && cvStories.week) cvStoryPick = 'week';
            draw();
        });
    }
    document.addEventListener('click', (e) => {
        const t = e.target;
        if (!t || !t.closest) return;
        const line = t.closest('#cv-main-story');
        if (line && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
            e.preventDefault();
            const tab = document.querySelector('.sp-tab-link[data-tab="timeline"]');
            if (!tab) return;
            tab.click();
            document.querySelector('.sp-tabs-nav').scrollIntoView({ block: 'start', behavior: 'auto' });
            return;
        }
        const pick = t.closest('#cv-net-story [data-story], #cv-net-story [data-story-all]');
        if (!pick) return;
        if (pick.hasAttribute('data-story')) cvStoryPick = pick.getAttribute('data-story'); else cvStoryAll = true;
        cvStory();
    });

    function cvMovesInit() {
        const go = el => { if (el) el.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
        const pool = document.getElementById('pool-detail-view');
        if (pool) pool.addEventListener('click', (e) => {
            if (!e.target.closest || !cvPoolMoves) return;
            if (e.target.closest('[data-mv-go]')) { go(document.getElementById('pool-timeline')); return; }
            if (e.target.closest('#pool-timeline') && cvMovesClick(e.target, cvPoolMoves.st)) cvPoolMovesRender();
        });
        const tab = document.getElementById('tab-content-timeline');
        if (tab) tab.addEventListener('click', (e) => { if (e.target.closest && cvMovesClick(e.target, cvNetSt)) cvNetTimeline(); });
        document.addEventListener('error', (e) => {
            const face = e.target && e.target.tagName === 'IMG' && e.target.closest ? e.target.closest('.cv-mv-face') : null;
            if (face) face.innerHTML = '<span class="cv-flow-logo is-initials">' + escapeHtml(face.getAttribute('data-initials')) + '</span>';
        }, true);
        window.addEventListener('resize', debounce(() => { if (tab && tab.classList.contains('active') && tab.offsetParent) cvNetDraw(); }, 200));
    }

    // ============================================================
    // PROGRAMS (v3.7.0): by which rules a validator gets its stake
    // and what comes next: its place for the seats of the Jito pool,
    // the client version the Foundation asks for, what each program
    // checks. One small file per validator, written by the server
    // once per epoch. What a program means to give is called its target
    // everywhere, what lies on the chain is called stake.
    // ============================================================
    let cvProgramsUrl = null;
    let cvVersions = [];                    // the client versions the Foundation asks for, epoch by epoch
    let cvVersionsPromise = null;
    const cvProgramsCache = new Map();      // vote -> { state, programs }
    let cvHow = {};                         // how every kind of stake is given (/programs-how.json)
    let cvHowPromise = null;
    function cvLoadHow() {
        if (!cvHowPromise) {
            cvHowPromise = fetch('/programs-how.json?v=' + DASHBOARD_VERSION).then(r => (r.ok ? r.json() : null))
                .then(d => { if (d && d.programs) { cvHow = d.programs; cvHow.ways = d.ways; } else cvHowPromise = null; }).catch(() => { cvHowPromise = null; });
        }
        return cvHowPromise;
    }
    // These eight publish what they look for and not what they decided: who is in
    // comes from the chain, and next to it stands how a validator does against
    // the rules that can be measured (basis = "rules").
    const PG_RULES = ['select', 'phase', 'stke', 'dyno', 'firedancer', 'definity', 'star', 'layer33'];
    const PG_ORDER = ['jito', 'sfdp', 'marinade', 'vault', 'jpool', 'jag', 'blaze', 'shinobi'].concat(PG_RULES);
    const PG_LAG = 3;                       // a record this many epochs old still speaks for today
    const PG_GOOD = ['Bonus', 'Approved', 'Has a seat', 'In the plan', 'Community Good slot', 'Performance slot', 'Direct Stake slot', 'Staked', 'Joining', 'Verified', 'Chosen by holders', 'In the pool'];
    const pgLabel = s => ({ 'In the plan': 'In the pool', 'Not in the plan': 'Leaves the pool' }[s] || s);
    const PG_SOFT = ['Baseline', 'Direct stake only', 'Leaving', 'In the set'];
    const PG_ISSUES = {
        ineligible_version: 'client version below the minimum',
        high_third_party_stake: 'more stake of others than the program allows',
        ineligibile_testnet_history: 'too few good epochs on testnet',
        ineligible_testnet_history: 'too few good epochs on testnet',
        high_skip_rate: 'too many skipped blocks',
        high_company_concentration: 'too much stake with one hosting company',
        high_data_center_concentration: 'too much stake in one data center',
        high_commission: 'commission above the limit',
        high_mev_commission: 'MEV commission above the limit',
        history_commission: 'commission above the limit in the past',
        superminority: 'one of the largest validators',
        performance: 'performance below the limit',
        other: 'by another rule of the pool'
    };
    const PG_MOVES = {
        deposit: 'stake above the equal share goes back',
        up: 'filled up to the equal share',
        directed_up: 'more directed stake',
        directed_down: 'less directed stake'
    };
    // ---------- a picture for every link (v3.16.0) ----------
    // After every epoch the server draws a picture for each validator with
    // stake and for each staker; cards_url of the manifest names the folder,
    // index.json in it says whose pictures there are. A link to a page is
    // shown with it wherever links are shown. Without cards_url: no button.
    let cvCardsUrl = null;
    let cvCardsPromise = null;
    function cvSetCardsUrl(manifest) {
        cvCardsUrl = manifest && typeof manifest.cards_url === 'string' && manifest.cards_url ? dataApiUrl(manifest.cards_url).replace(/\/?$/, '/') : null;
        document.querySelectorAll('#stake-pool-dashboard .cv-share-btn[data-share]').forEach(b => { b.hidden = !cvCardsUrl; });
    }
    // What is shared: the name, the address of the app and of the page for search, the picture.
    function cvShareOf(kind, cards) {
        const pool = kind === 'pool';
        const id = pool ? currentPoolGroup : (cvVd && cvVd.vote);
        if (!id) return null;
        const name = ((document.getElementById(pool ? 'pool-detail-name' : 'cv-vd-name') || {}).textContent || '').trim();
        const slug = pool ? (cards && cards.groups && cards.groups[id]) || null : (cards && Array.isArray(cards.validators) && cards.validators.indexOf(id) >= 0 ? id : null);
        const home = 'https://stakemap.info/';
        return {
            name,
            link: home + '?' + new URLSearchParams(pool ? { pool: id } : { validator: id }).toString(),
            page: slug ? home + (pool ? 'stakers/' : 'validators/') + slug + '/' : null,
            image: slug ? cvCardsUrl + (pool ? 'stakers/' : 'validators/') + slug + '.jpg' : null,
            badge: slug ? '/badge/' + slug : null,
            epoch: cards && cards.epoch,
            text: pool ? 'Where ' + name + ' stakes on Solana' : 'Who stakes with ' + name + ' on Solana'
        };
    }
    function cvShareHtml(x) {
        const copy = (icon, label, what) => '<button type="button" data-cv-copy="' + escapeHtml(what) + '"><i class="fas ' + icon + '" aria-hidden="true"></i><span>' + label + '</span><span class="is-done"><i class="fas fa-check" aria-hidden="true"></i> Copied</span></button>';
        const post = 'https://x.com/intent/post?' + new URLSearchParams({ text: x.text, url: x.link }).toString();
        // (a small sign for their own site, made by /badge/ on this address: name, stake, pools and programs, the land)
        const embed = x.badge ? '<a href="' + x.page + '"><img src="https://stakemap.info' + x.badge + '.svg" alt="' + escapeHtml(x.name) + ' on StakeMap" width="350" height="60"></a>' : '';
        const night = document.body.classList.contains('dark-theme-body');
        return '<div class="cv-share-head"><b>Share ' + escapeHtml(x.name) + '</b><button type="button" class="cv-share-x" aria-label="Close"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>' +
            (x.image ? '<figure><img src="' + escapeHtml(x.image + '?e=' + x.epoch) + '" width="1200" height="630" alt="' + escapeHtml(x.name) + ' on StakeMap"><figcaption>Links to this page show this picture, updated every epoch.</figcaption></figure>' : '') +
            '<div class="cv-share-row"><a href="' + escapeHtml(post) + '" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg><span>Post</span></a>' +
            copy('fa-link', 'Copy link', x.link) +
            (x.image ? '<button type="button" data-share-save="' + escapeHtml(x.image + '?e=' + x.epoch) + '"><i class="fas fa-download" aria-hidden="true"></i><span>Picture</span></button>' : '') + '</div>' +
            (embed ? '<div class="cv-share-badge"><p>A badge for your website, updated every epoch.</p>' +
                '<img src="' + escapeHtml(x.badge + (night ? '-dark' : '-light') + '.svg') + '" width="350" height="60" alt="' + escapeHtml(x.name) + ' on StakeMap" onerror="this.parentNode.remove()">' +
                '<div class="cv-share-row">' + copy('fa-code', 'Copy the code', embed) + '</div></div>' : '');
    }
    function cvShareOpen(kind) {
        if (!cvCardsUrl) return;
        if (!cvCardsPromise) cvCardsPromise = cvFetchJsonState(cvCardsUrl + 'index.json').then(r => (r.state === 'ok' ? r.data : null)).catch(() => null).then(d => { if (!d) cvCardsPromise = null; return d; });
        cvCardsPromise.then(cards => {
            const x = cvShareOf(kind, cards);
            const root = document.getElementById('stake-pool-dashboard');
            if (!x || !root) return;
            let box = document.getElementById('cv-share');
            if (!box) {
                box = document.createElement('dialog');
                box.id = 'cv-share';
                box.className = 'cv-share';
                root.appendChild(box);
                box.addEventListener('click', (e) => {
                    const save = e.target.closest('[data-share-save]');
                    if (e.target === box || e.target.closest('.cv-share-x')) { box.close(); return; }
                    if (save) cvShareSave(save);
                });
            }
            box.setAttribute('aria-label', 'Share ' + x.name);
            box.innerHTML = cvShareHtml(x);
            box.__name = x.name;
            if (box.showModal) { if (!box.open) box.showModal(); } else box.setAttribute('open', '');
        });
    }
    // The picture as a file; when the browser does not allow it, it opens in a tab.
    function cvShareSave(button) {
        const url = button.getAttribute('data-share-save');
        const name = 'stakemap-' + (((document.getElementById('cv-share') || {}).__name || 'picture').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'picture') + '.jpg';
        fetch(url).then(r => { if (!r.ok) throw new Error(String(r.status)); return r.blob(); }).then(blob => {
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = name;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        }).catch(() => window.open(url, '_blank', 'noopener'));
    }
    document.addEventListener('click', (e) => {
        const b = e.target && e.target.closest ? e.target.closest('.cv-share-btn[data-share]') : null;
        if (b) cvShareOpen(b.getAttribute('data-share'));
    });
    // (the page behind it changes: what was to be shared is not there any more)
    window.addEventListener('popstate', () => { const box = document.getElementById('cv-share'); if (box && box.open) box.close(); });

    // ---------- stake alerts (v3.20.0) ----------
    // alerts_url of the manifest: every validator with stake has a feed there,
    // <vote>.xml for bots, e-mail and readers, and the same as <vote>.json for
    // this window. The bell counts what is open and puts stake at risk.
    let cvAlertsUrl = null;
    let cvTelegramUrl = null;               // telegram_url of the manifest, only while the bot is on
    const cvAlertsCache = new Map();        // vote -> { at, list }, asked again after ten minutes
    const alShown = () => (window.innerWidth < 700 ? 3 : 5);     // (so the ways to get them stay in sight)
    const AL_SIGNS = { good: 'fa-arrow-up', bad: 'fa-arrow-down', warning: 'fa-exclamation', info: 'fa-info' };
    const alLink = (url, text) => '<a href="' + url + '" target="_blank" rel="noopener">' + text + '<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>';
    // Where an operator reads: the words, and the line to copy.
    const AL_WAYS = [
        ['discord', 'Discord', () => 'Add a feed bot to your server, for example ' + alLink('https://monitorss.xyz', 'MonitoRSS') + ', and give it this address:', u => u],
        ['telegram', 'Telegram', () => 'Give this address to a feed bot, in your own chat or in a group:', u => u],
        ['slack', 'Slack', () => 'Add ' + alLink('https://slack.com/help/articles/218688467-Add-RSS-feeds-to-Slack', 'the RSS app of Slack') + ' and send this line in the channel:', u => '/feed subscribe ' + u],
        ['mail', 'E-mail', () => 'Give this address to a service that sends feeds by e-mail, for example ' + alLink('https://blogtrottr.com', 'Blogtrottr') + ' or ' + alLink('https://feedrabbit.com', 'Feedrabbit') + ':', u => u],
        ['reader', 'Feed reader', u => 'Add this address to your reader. For your own code there is the same feed as ' + alLink(u.replace(/\.xml$/, '.json'), 'JSON') + ':', u => u]
    ];
    function cvSetAlertsUrl(manifest) {
        cvAlertsUrl = manifest && typeof manifest.alerts_url === 'string' && manifest.alerts_url ? dataApiUrl(manifest.alerts_url).replace(/\/?$/, '/') : null;
        cvTelegramUrl = manifest && /^https:\/\/t\.me\/\w{5,40}$/.test(manifest.telegram_url || '') ? manifest.telegram_url : null;
    }
    // The alerts of a validator: what is open first, then the newest. null = they did not come.
    function cvAlertsOf(vote) {
        const hit = cvAlertsCache.get(vote);
        if (hit && Date.now() - hit.at < 600000) return hit.list;
        const rank = a => (a.open ? (a.level === 'warning' || a.level === 'bad' ? 0 : 1) : 2);
        const list = cvFetchJsonState(cvAlertsUrl + encodeURIComponent(vote) + '.json').then(r => (r.state === 'ok' && r.data && Array.isArray(r.data.alerts) ? r.data.alerts : [])
            .filter(a => a && a.title).sort((a, b) => rank(a) - rank(b) || String(b.published).localeCompare(String(a.published))))
            .catch(() => { cvAlertsCache.delete(vote); return null; });
        cvAlertsCache.set(vote, { at: Date.now(), list });
        return list;
    }
    function cvAlertsButton() {
        const b = document.getElementById('cv-vd-alerts');
        const m = cvVd;
        if (!b) return;
        b.hidden = !(cvAlertsUrl && m && m.epochs.some(e => e.isLive && e.active > 0));
        const count = n => {
            b.classList.toggle('has-open', n > 0);
            b.querySelector('.n').textContent = n > 0 ? String(n) : '';
            b.setAttribute('aria-label', n > 0 ? 'Stake alerts, ' + n + ' open' : 'Stake alerts');
        };
        if (b.dataset.vote !== (m ? m.vote : '')) { b.dataset.vote = m ? m.vote : ''; count(0); }
        if (b.hidden) return;
        cvAlertsOf(m.vote).then(list => { if (cvVd && cvVd.vote === m.vote) count((list || []).filter(a => a.open && (a.level === 'warning' || a.level === 'bad')).length); });
        // (a link that ends with #alerts opens the window)
        if (cvBlockWanted === 'alerts') { cvBlockWanted = ''; cvAlertsOpen(); }
    }
    function cvAlertHtml(a) {
        const level = AL_SIGNS[a.level] ? a.level : 'info';
        const sign = '<i class="fas ' + AL_SIGNS[level] + '" aria-hidden="true"></i>';
        return '<li class="is-' + level + (a.open ? ' is-open' : '') + '"><span class="cv-al-sign' + (a.group ? '' : ' is-bare') + '">' + (a.group ? cvSourceLogoMini(cvTlSource(a.group), 96) : '') + sign + '</span>' +
            '<div><b>' + escapeHtml(a.title) + '</b><p>' + escapeHtml(a.text || '') + '</p><small>' + (a.open ? '<em>' + (a.kind === 'move' ? 'on its way' : 'open') + '</em>' : '') + escapeHtml(cvEpochDate(a.published)) + '</small></div></li>';
    }
    function cvAlertsHtml(x) {
        const way = AL_WAYS.find(w => w[0] === x.way) || AL_WAYS[0];
        const feed = cvAlertsUrl + x.vote + '.xml';
        const list = x.list || [];
        const line = way[3](feed);
        const shown = alShown();
        return '<div class="cv-share-head"><b>Stake alerts for ' + escapeHtml(x.name) + '</b><button type="button" class="cv-share-x" aria-label="Close"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>' +
            '<p class="cv-al-lead">What is coming, what is leaving and what puts stake at risk, up to a day before it takes effect. Free, no account needed, updated every hour.</p>' +
            (list.length ? '<ul class="cv-al-list">' + list.slice(0, x.all ? list.length : shown).map(cvAlertHtml).join('') + '</ul>' +
                (list.length > shown && !x.all ? '<button type="button" class="cv-al-more" data-al-all="1">All ' + list.length + ' alerts<i class="fas fa-chevron-down" aria-hidden="true"></i></button>' : '')
                : '<p class="cv-al-none">' + (x.list === null ? 'The latest alerts could not be loaded, but the feed itself works.' : 'Nothing yet. Stake that comes or leaves will show up here.') + '</p>') +
            '<div class="cv-al-get"><b>Get them in the app you use</b><div class="cv-al-ways" role="group" aria-label="Where to get the alerts">' +
            AL_WAYS.map(w => '<button type="button" data-al-way="' + w[0] + '" aria-pressed="' + (w === way) + '">' + w[1] + '</button>').join('') + '</div>' +
            (way[0] === 'telegram' && cvTelegramUrl ? '<p>The StakeMap bot sends them to your own chat or to a group:</p><div class="cv-al-bot"><a href="' + cvTelegramUrl + '?start=' + encodeURIComponent(x.vote) + '" target="_blank" rel="noopener"><i class="fas fa-paper-plane" aria-hidden="true"></i>To my chat</a><a class="is-second" href="' + cvTelegramUrl + '?startgroup=' + encodeURIComponent(x.vote) + '" target="_blank" rel="noopener">To a group</a></div></div>' :
            '<p>' + way[2](feed) + '</p><div class="cv-al-line"><code>' + escapeHtml(line) + '</code><button type="button" data-cv-copy="' + escapeHtml(line) + '"><i class="fas fa-copy" aria-hidden="true"></i><span>Copy</span><span class="is-done"><i class="fas fa-check" aria-hidden="true"></i> Copied</span></button></div></div>');
    }
    function cvAlertsOpen() {
        const m = cvVd;
        const root = document.getElementById('stake-pool-dashboard');
        if (!cvAlertsUrl || !m || !root) return;
        let way = null;
        try { way = localStorage.getItem('cv-al-way'); } catch (_) { /* storage off */ }
        const x = { vote: m.vote, name: m.shownName || m.rawName || shortenPubkey(m.vote), way, all: false, list: [] };
        cvAlertsOf(m.vote).then(list => {
            if (!cvVd || cvVd.vote !== m.vote) return;
            x.list = list;
            let box = document.getElementById('cv-alerts');
            if (!box) {
                box = document.createElement('dialog');
                box.id = 'cv-alerts';
                box.className = 'cv-share cv-al';
                root.appendChild(box);
                box.addEventListener('click', (e) => {
                    if (e.target === box || e.target.closest('.cv-share-x')) { box.close(); return; }
                    const w = e.target.closest('[data-al-way]');
                    if (!w && !e.target.closest('[data-al-all]')) return;
                    if (w) {
                        box.__x.way = w.getAttribute('data-al-way');
                        try { localStorage.setItem('cv-al-way', box.__x.way); } catch (_) { /* storage off */ }
                    } else box.__x.all = true;
                    const top = box.scrollTop;
                    box.innerHTML = cvAlertsHtml(box.__x);
                    box.scrollTop = top;
                    const next = w ? box.querySelector('[data-al-way="' + box.__x.way + '"]') : box.querySelector('.cv-al-list li:nth-child(' + (alShown() + 1) + ')');
                    if (next) { if (!w) next.tabIndex = -1; next.focus({ preventScroll: true }); }
                });
            }
            box.__x = x;
            box.setAttribute('aria-label', 'Stake alerts for ' + x.name);
            box.innerHTML = cvAlertsHtml(x);
            if (box.showModal) { if (!box.open) box.showModal(); } else box.setAttribute('open', '');
            box.scrollTop = 0;
        });
    }
    document.addEventListener('click', (e) => {
        if (e.target && e.target.closest && e.target.closest('#cv-vd-alerts')) cvAlertsOpen();
    });
    window.addEventListener('popstate', () => { const box = document.getElementById('cv-alerts'); if (box && box.open) box.close(); });

    // ---------- what a staker earned (v3.21.0) ----------
    // yields_url of the manifest: the measured rewards of every validator and
    // of the token of every pool, new after every epoch. latest.json holds all
    // validators in one table, by-validator/<vote>.json every epoch of one,
    // network.json the middle of the network, pools.json the tokens.
    let cvYieldsUrl = null;
    const cvYieldFiles = new Map();         // file -> a promise of what is in it, null when it did not come
    const YI_SPAN = 30;                     // epochs behind a rate
    const YI_YEAR = 365.25 * 86400;
    const YI_STEADY = 1065;                 // (since Alpenglow the reward of an epoch is shared by the stake of now)
    function cvSetYieldsUrl(manifest) {
        cvYieldsUrl = manifest && typeof manifest.yields_url === 'string' && manifest.yields_url ? dataApiUrl(manifest.yields_url).replace(/\/?$/, '/') : null;
        cvWalletsUrl = manifest && typeof manifest.wallets_url === 'string' && manifest.wallets_url ? dataApiUrl(manifest.wallets_url).replace(/\/?$/, '/') : null;
        cvIdleLoad();
    }
    // ---------- wallets (v3.32.0) ----------
    // Who stakes is looked up on a page of its own, /wallet/: the address goes
    // behind the # sign and stays in the browser. Here stands how many wallets
    // stake with a validator (wallets/validators.json, new once per epoch).
    let cvWalletsUrl = null;
    let cvWalletRows = null;                // a promise of vote -> [wallets, from 1 SOL on]
    const WALLET_KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
    function cvWalletsOf(vote) {
        if (!cvWalletsUrl) return Promise.resolve(null);
        if (!cvWalletRows) cvWalletRows = cvFetchJsonState(cvWalletsUrl + 'validators.json').then(r => {
            if (r.state !== 'ok' || !r.data || !Array.isArray(r.data.fields)) throw new Error('no wallets');
            const at = Object.fromEntries(r.data.fields.map((f, i) => [f, i]));
            return new Map(r.data.validators.map(x => [x[at.vote], [x[at.wallets], x[at.wallets_from_1_sol]]]));
        }).catch(() => { cvWalletRows = null; return null; });
        return cvWalletRows.then(rows => (rows && rows.get(vote)) || null);
    }
    // ---------- SOL without a validator (v3.33.0) ----------
    // SOL in stake accounts that no validator has: never given to one, or taken
    // back and left there. It is no stake and belongs to no pool, so the page
    // says it next to the stake: a line in the head, ships at anchor on the map,
    // the rest on /wallet/. Counted once per epoch since epoch 1127
    // (wallets/index.json, "idle"); an older epoch has no number and shows nothing.
    const cvIdleKnown = new Map();          // epoch -> { lamports, accounts, wallets, never, ... }
    let cvIdleAsked = null;
    function cvIdleLoad() {
        if (!cvWalletsUrl) return Promise.resolve();
        if (!cvIdleAsked) cvIdleAsked = cvFetchJsonState(cvWalletsUrl + 'index.json').then(r => {
            const d = (r.state === 'ok' && r.data) || {};
            (Array.isArray(d.epochs) ? d.epochs : []).concat(d.now || []).forEach(x => { if (x && x.idle && x.idle.lamports > 0) cvIdleKnown.set(Number(x.epoch), x.idle); });
            // (it came after the page was drawn)
            if (!cvIdleKnown.size || mainRenderedEpoch === null) return;
            cvIdleShow(mainRenderedEpoch);
            if (poolsView === 'map') rerenderPools();
        }).catch(() => { cvIdleAsked = null; });
        return cvIdleAsked;
    }
    // (the running epoch takes the last count until it has its own)
    function cvIdleOf(epoch) {
        const E = Number(epoch);
        const at = cvIdleKnown.has(E) ? E : (E === Number(latestEpochNumber) ? Math.max(-1, ...cvIdleKnown.keys()) : -1);
        return at > E - 4 && at > 0 ? { ...cvIdleKnown.get(at), epoch: at } : null;
    }
    function cvIdleShow(epoch) {
        const box = document.getElementById('cv-idle');
        if (!box) return;
        const x = cvIdleOf(epoch);
        box.hidden = !x;
        if (!x) { box.innerHTML = ''; return; }
        const S = lamports => cardSol(lamportsToSol(lamports)).text + ' SOL';
        const past = Number(epoch) !== Number(latestEpochNumber);
        const parts = x.never ? [S(x.never.lamports) + ' never given to a validator', S(Math.max(0, x.lamports - x.never.lamports)) + ' taken back and left there'] : [];
        const tip = ['Without a validator, epoch ' + x.epoch, formatNumber(lamportsToSol(x.lamports), 0) + ' SOL'].concat(parts, formatNumber(x.accounts, 0) + ' stake accounts of ' + formatNumber(x.wallets, 0) + ' wallets');
        box.innerHTML = '<i class="ship" aria-hidden="true"></i><p data-cv-tip="' + escapeHtml(tip.join('\n')) + '">Another <b>' + S(x.lamports) + '</b> ' + (past ? 'lay' : 'lies') + ' in stake accounts without a validator and ' + (past ? 'earned' : 'earns') + ' nothing.</p>' +
            '<a href="/wallet/">Is some of it yours?<i class="fas fa-arrow-right" aria-hidden="true"></i></a>';
    }
    function yiFile(name) {
        if (!cvYieldsUrl) return Promise.resolve(null);
        if (!cvYieldFiles.has(name)) {
            cvYieldFiles.set(name, cvFetchJsonState(cvYieldsUrl + name).then(r => (r.state === 'ok' && r.data ? r.data : null))
                .catch(() => { cvYieldFiles.delete(name); return null; }));
        }
        return cvYieldFiles.get(name);
    }
    const yiPct = (v, d) => formatNumber(v, d === undefined ? 2 : d) + '%';
    const yiSol = v => formatNumber(v, 2);
    const yiBps = v => formatNumber(v / 100, v % 100 ? 2 : 0) + '%';
    // A rate that staking cannot explain (a gift to a pool, a wrong first price) is no rate.
    const yiReal = (rate, middle) => typeof rate === 'number' && rate >= 0 && rate <= middle * 2.2;
    // Percent a year over the epochs up to i: inflation grows on itself, MEV and shared fees lie beside the stake.
    function yiRate(y, seconds, i) {
        let grow = 1;
        let side = 0;
        let time = 0;
        let seen = 0;
        for (let k = Math.max(0, i - YI_SPAN + 1); k <= i; k++) {
            if (typeof y.inflation[k] !== 'number' || !seconds[k]) continue;
            const steady = y.first_epoch + k >= YI_STEADY && y.stake[k - 1] > 0 && y.stake[k] > 0 ? y.stake[k] / y.stake[k - 1] : 1;
            grow *= 1 + y.inflation[k] * steady / 1e9;
            side += ((y.mev[k] || 0) + (y.fees[k] || 0)) * steady / 1e9;
            time += seconds[k];
            seen++;
        }
        if (seen < 10) return null;
        const per = YI_YEAR / time;
        return (Math.pow(grow, per) - 1 + side * per) * 100;
    }
    // The commission in force in an epoch, from the list of its changes.
    const yiThen = (list, epoch) => (list || []).reduce((a, x) => (x[0] <= epoch ? x[1] : a), null);
    const yiTile = (icon, big, unit, what, note, place) => '<div class="cv-yi-tile"><i class="fas ' + icon + '" aria-hidden="true"></i><div><b>' + big + (unit ? ' <small>' + unit + '</small>' : '') + '</b><span>' + what + '</span>' +
        (note ? '<p>' + note + '</p>' : '') + (place ? '<div class="cv-yi-place" style="--at:' + (100 - (place[0] - 1) / Math.max(1, place[1] - 1) * 100).toFixed(1) + '%"><i></i></div><p>Place <b>' + formatNumber(place[0], 0) + '</b> of ' + formatNumber(place[1], 0) + '</p>' : '') + '</div></div>';
    const yiSince = epoch => { const t = yiTime(epoch); return t ? new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(t) : 'epoch ' + epoch; };
    // (the end of an epoch, as everywhere on the site)
    const yiTime = epoch => { const i = appHistory ? appHistory.index.get(epoch) : undefined; const t = i === undefined ? null : new Date(appHistory.h.ts[i]); return t && !isNaN(t) ? t : null; };

    function cvVdRenderYield(m, E) {
        const block = document.getElementById('cv-vd-yield');
        if (!block) return;
        const live = E === Number(latestEpochNumber) && m.isActive && !!cvYieldsUrl;
        if (!live) { block.style.display = 'none'; return; }
        if (block.dataset.vote === m.vote && block.style.display !== 'none') return;
        if (block.dataset.vote !== m.vote) block.style.display = 'none';
        Promise.all([yiFile('network.json'), yiFile('by-validator/' + encodeURIComponent(m.vote) + '.json')]).then(([net, y]) => {
            if (!cvVd || cvVd.vote !== m.vote || cvVd.selectedEpoch !== Number(latestEpochNumber)) return;
            const v = y && y.now;                       // (null = no stake any more)
            if (!v || !net || !Array.isArray(y.inflation) || (v.commission >= 100 && !v.raises)) return;     // (one that serves only its owner has no rate for others)
            const mid = { median: v['median' + YI_SPAN] };
            const tiles = [];
            if (yiReal(v['year' + YI_SPAN], mid.median)) {
                tiles.push(yiTile('fa-seedling', yiPct(v['year' + YI_SPAN]), 'a year', 'at the pace of the last ' + YI_SPAN + ' epochs' + (v['mev' + YI_SPAN] >= 0.005 ? ', ' + yiPct(v['mev' + YI_SPAN]) + ' of it MEV' : ''),
                    'The median validator: ' + yiPct(mid.median), v.place ? [v.place, v.ranked] : null));
            }
            const since = yiSince(y.first_epoch);
            if (v.thousand) {
                tiles.push(yiTile('fa-coins', yiSol(v.thousand), 'SOL', 'today, from 1,000 SOL staked here in ' + since,
                    'With the median validator: ' + yiSol(v.thousand_median) + ' SOL', v.place_all ? [v.place_all, v.ranked_all] : null));
            }
            const now = [v.commission, v.mev_commission];
            const top = [v.commission_max, v.mev_commission_max];
            const first = Math.min((y.commission[0] || [v.epoch])[0], (y.mev_commission[0] || [v.epoch])[0]);
            const same = top[0] === now[0] && (top[1] === now[1] || top[1] === null) && !v.raises && (y.commission || []).length < 2 && (y.mev_commission || []).length < 2;
            const count = v.epoch - first + 1;
            if (typeof now[0] === 'number') {
                tiles.push(yiTile('fa-hand-holding-dollar', formatNumber(now[0], 0) + '%' + (typeof now[1] === 'number' ? '<i class="cv-yi-and">and</i>' + yiBps(now[1]) : ''), '', typeof now[1] === 'number' ? 'commission and MEV commission' : 'commission',
                    same ? 'The same in each of the ' + formatNumber(count, 0) + ' epochs since ' + yiSince(first)
                        : 'The highest since ' + yiSince(first) + ': ' + formatNumber(top[0], 0) + '%' + (typeof top[1] === 'number' ? ' and ' + yiBps(top[1]) : '') + (v.raises ? ', raised ' + (v.raises === 1 ? 'once' : formatNumber(v.raises, 0) + ' times') : '')));
            }
            if (!tiles.length) return;
            block.dataset.vote = m.vote;
            block.style.display = '';
            document.getElementById('cv-vd-yield-body').innerHTML = '<div class="cv-yi-tiles">' + tiles.join('') + '</div><div class="cv-yi-chart"></div>' +
                '<p class="cv-yi-note">Measured on the chain by epoch ' + v.epoch + ': rewards and MEV as they arrive in the stake accounts, after every commission. Past rates are no promise. <a href="/yields/?compare=' + encodeURIComponent(m.vote) + '">Compare it with others</a></p>' + (cvWalletsUrl ? '<p class="cv-yi-wallets"><i class="fas fa-wallet" aria-hidden="true"></i><span></span> <a href="/wallet/">Look up where a wallet stakes and what it earned</a></p>' : '');
            // (a number from a hundred wallets on: a young validator is not measured by a crowd)
            cvWalletsOf(m.vote).then(x => {
                const el = block.querySelector('.cv-yi-wallets span');
                if (x && x[0] >= 100 && el && block.dataset.vote === m.vote) el.innerHTML = '<b>' + formatNumber(x[0], 0) + ' wallets</b> stake with ' + escapeHtml(m.displayName) + (x[1] ? ', ' + formatNumber(x[1], 0) + ' of them with 1 SOL or more' : '') + '.';
            });
            yiChart(block.querySelector('.cv-yi-chart'), y, net, m.displayName);
            cvOpenBlock(document.getElementById('validator-detail-view'));
        });
    }

    // The rate over time: this validator, the middle of the network, and the band up to where the best tenth begins.
    function yiChart(box, y, net, name) {
        const F = net.fields;
        const col = k => net.epochs.map(r => r[F.indexOf(k)]);
        const epochs = col('epoch');
        const at = i => y.first_epoch - epochs[0] + i;
        const seconds = y.inflation.map((_, i) => col('seconds')[at(i)]);
        const flat = k => ({ first_epoch: 0, inflation: col(k), mev: [], fees: [], stake: [] });
        const [middle, best] = [flat('median'), flat('best_tenth')].map(z => epochs.map((_, i) => yiRate(z, col('seconds'), i)));
        const pts = y.inflation.map((g, i) => ({ epoch: y.first_epoch + i, v: typeof g === 'number' ? yiRate(y, seconds, i) : null, m: middle[at(i)], b: best[at(i)] })).filter(p => typeof p.m === 'number');
        if (pts.filter(p => p.v !== null).length < 12) { box.hidden = true; return; }
        box.hidden = false;
        box.__yi = [y, net, name];
        const W = box.clientWidth;
        if (!box.__yiRo && 'ResizeObserver' in window) {
            box.__yiRo = new ResizeObserver(() => { if (box.clientWidth && box.clientWidth !== box.__yiW) yiChart(box, ...box.__yi); });
            box.__yiRo.observe(box);
        }
        if (!W) return;
        box.__yiW = W;
        const H = W < 520 ? 132 : 158;
        const vals = pts.flatMap(p => [p.v, p.m, p.b]).filter(x => typeof x === 'number');
        const lo = Math.min(...vals);
        const hi = Math.max(...vals);
        const pad = 14;
        const X = i => i / Math.max(1, pts.length - 1) * W;
        const Y = v => H - pad - (v - lo) / (hi - lo || 1) * (H - 2 * pad);
        const line = k => { let on = false; return pts.map((p, i) => { if (p[k] === null || p[k] === undefined) { on = false; return ''; } const s = (on ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p[k]).toFixed(1); on = true; return s; }).join(''); };
        const band = 'M' + pts.map((p, i) => X(i).toFixed(1) + ' ' + Y(p.b).toFixed(1)).join('L') + 'L' + pts.map((p, i) => X(pts.length - 1 - i).toFixed(1) + ' ' + Y(pts[pts.length - 1 - i].m).toFixed(1)).join('L') + 'Z';
        const months = [];
        let free = -99;
        pts.forEach((p, i) => {
            const t = yiTime(p.epoch);
            const before = i ? yiTime(pts[i - 1].epoch) : null;
            if (!t || !before || t.getUTCMonth() === before.getUTCMonth() || t.getUTCMonth() % 3 !== 2 || X(i) < free || X(i) > W - 34) return;
            months.push('<span style="left:' + (X(i) / W * 100).toFixed(2) + '%">' + CV_MONTHS[t.getUTCMonth()] + (W > 520 && (!months.length || t.getUTCMonth() === 2) ? ' ' + t.getUTCFullYear() : '') + '</span>');
            free = X(i) + 64;
        });
        const last = pts[pts.length - 1];
        box.innerHTML = '<div class="cv-yi-keys"><span class="is-v"><i></i>' + escapeHtml(name) + '</span><span class="is-m"><i></i>the median validator</span><span class="is-b"><i></i>up to where the best tenth begins</span></div>' +
            '<div class="cv-yi-plot" tabindex="0" role="img" aria-label="The rate a year, epoch ' + pts[0].epoch + ' to ' + last.epoch + ': ' + escapeHtml(name) + ' ' + (last.v === null ? 'none' : yiPct(last.v, 1)) + ', the median validator ' + yiPct(last.m, 1) + '">' +
            '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" aria-hidden="true"><path class="b" d="' + band + '"/><path class="m" d="' + line('m') + '"/><path class="v" d="' + line('v') + '"/><line class="x" x1="-9" x2="-9" y1="0" y2="' + H + '"/><circle class="o" cx="-9" cy="-9" r="4.5"/></svg>' +
            '<em style="top:2px">' + yiPct(hi, 1) + '</em><em style="bottom:2px">' + yiPct(lo, 1) + '</em><div class="pool-tooltip cv-yi-tip"></div></div><div class="cv-yi-axis">' + months.join('') + '</div>';
        const plot = box.querySelector('.cv-yi-plot');
        const tip = box.querySelector('.cv-yi-tip');
        const show = i => {
            const p = pts[i];
            const t = yiTime(p.epoch);
            const c = [yiThen(y.commission, p.epoch), yiThen(y.mev_commission, p.epoch)];
            const rowHtml = (k, label, v) => '<div class="cv-yi-row"><i class="' + k + '"></i><span>' + label + '</span><b>' + v + '</b></div>';
            tip.innerHTML = '<div class="pool-tooltip-title">Epoch ' + p.epoch + (t ? ' <small>' + escapeHtml(cvEpochDate(t.toISOString())) + '</small>' : '') + '</div>' +
                rowHtml('v', escapeHtml(name), p.v === null ? 'no stake' : yiPct(p.v, 1)) + rowHtml('m', 'The median validator', yiPct(p.m, 1)) + rowHtml('b', 'Best tenth from', yiPct(p.b, 1)) +
                (c[0] === null ? '' : rowHtml('', 'Commission', formatNumber(c[0], 0) + '%' + (typeof c[1] === 'number' ? ', MEV ' + yiBps(c[1]) : ''))) + '<small>a year, by the ' + YI_SPAN + ' epochs before</small>';
            const x = X(i);
            plot.querySelector('.x').setAttribute('x1', x);
            plot.querySelector('.x').setAttribute('x2', x);
            const o = plot.querySelector('.o');
            o.setAttribute('cx', p.v === null ? -9 : x);
            o.setAttribute('cy', p.v === null ? -9 : Y(p.v));
            tip.classList.add('visible');
            plot.classList.add('is-on');
            tip.style.left = Math.max(4, Math.min(W - tip.offsetWidth - 4, x > W / 2 ? x - tip.offsetWidth - 14 : x + 14)) + 'px';
            plot.__i = i;
        };
        const hide = () => { tip.classList.remove('visible'); plot.classList.remove('is-on'); };
        const near = e => { const r = plot.getBoundingClientRect(); return Math.max(0, Math.min(pts.length - 1, Math.round((e.clientX - r.left) / r.width * (pts.length - 1)))); };
        plot.addEventListener('pointermove', e => show(near(e)));
        plot.addEventListener('pointerdown', e => show(near(e)));
        plot.addEventListener('pointerleave', hide);
        plot.addEventListener('blur', hide);
        plot.addEventListener('keydown', e => {
            const step = { ArrowLeft: -1, ArrowRight: 1, Home: -9999, End: 9999 }[e.key];
            if (!step) return;
            e.preventDefault();
            show(Math.max(0, Math.min(pts.length - 1, (plot.__i === undefined ? pts.length - 1 : plot.__i) + step)));
        });
    }

    // (a token without a sign on the chain goes by the name of its pool)
    const yiToken = p => cleanText(p.symbol || '').trim() || cleanText(p.name || '').trim() || cleanText((cvDefOf(p.group) || {}).long_name || p.group);
    // The token of a pool: what its holder earned, and where it stands among the others.
    function cvPoolYield(group, E) {
        const block = document.getElementById('pool-yield');
        if (!block) return;
        const members = cvMembers(group);
        const live = E === Number(latestEpochNumber) && !!cvYieldsUrl;
        if (!live) { block.style.display = 'none'; return; }
        if (block.dataset.group === group && block.style.display !== 'none') return;
        if (block.dataset.group !== group) block.style.display = 'none';
        yiFile('pools.json').then(d => (!d || d.median30 ? [d, d && { network: { [YI_SPAN]: { median: d.median30 } }, thousand_median: d.thousand_median }] : yiFile('latest.json').then(all => [d, all]))).then(([d, all]) => {
            if (currentPoolGroup !== group || !d || !Array.isArray(d.pools) || !all) return;
            const p = d.pools.find(x => members.includes(x.group));
            const mid = ((all.network || {})[YI_SPAN] || {}).median;
            if (!p || !mid || !(p.price > 0)) return;
            const good = d.pools.filter(x => yiReal(x['year' + YI_SPAN], mid) && x.sol >= (d.ranked_from || 0));
            const long = d.pools.filter(x => x.thousand && x.sol >= (d.ranked_from || 0));
            const place = (list, key) => { const s = list.slice().sort((a, b) => b[key] - a[key]); const i = s.findIndex(x => x.group === p.group); return i < 0 ? null : [i + 1, s.length]; };
            const token = yiToken(p);
            const since = yiSince(d.first_epoch);
            const tiles = [];
            if (yiReal(p['year' + YI_SPAN], mid)) tiles.push(yiTile('fa-seedling', yiPct(p['year' + YI_SPAN]), 'a year', 'at the pace of the last ' + YI_SPAN + ' epochs', 'The median validator: ' + yiPct(mid), place(good, 'year' + YI_SPAN)));
            if (p.thousand) tiles.push(yiTile('fa-coins', yiSol(p.thousand), 'SOL', 'today, from 1,000 SOL that went into ' + escapeHtml(token) + ' in ' + since, 'With the median validator: ' + yiSol(all.thousand_median) + ' SOL', place(long, 'thousand')));
            const out = [p.stake_withdraw_fee, p.sol_withdraw_fee].filter(x => typeof x === 'number');
            tiles.push(yiTile('fa-scale-balanced', formatNumber(p.price, 4), 'SOL', 'is one ' + escapeHtml(token) + ' in epoch ' + p.epoch,
                (typeof p.fee === 'number' ? 'The pool keeps ' + yiPct(p.fee, p.fee % 1 ? 2 : 0) + ' of the rewards. ' : '') + (out.length ? (Math.max(...out) > 0 ? 'Leaving it costs ' + yiPct(Math.min(...out), 1) + (Math.max(...out) > Math.min(...out) + 0.049 ? ' to ' + yiPct(Math.max(...out), 1) : '') : 'Leaving it costs nothing') + '.' : '')));
            block.dataset.group = group;
            block.style.display = '';
            document.getElementById('pool-yield-title').textContent = 'What a holder of ' + token + ' earned';
            document.getElementById('pool-yield-body').innerHTML = '<div class="cv-yi-tiles">' + tiles.join('') + '</div>' + (p.thousand && long.length > 5 ? '<div class="cv-yi-row-head"><b>1,000 SOL of ' + since + ' in every token</b><small>before a fee for leaving</small></div><div class="cv-yi-swarm"></div>' : '') +
                '<p class="cv-yi-note">Measured by the price of the token in the account of the pool, epoch ' + d.first_epoch + ' to ' + p.epoch + '. Past rates are no promise. <a href="/yields/?compare=' + encodeURIComponent(p.group) + '">Compare it with others</a></p>';
            const box = block.querySelector('.cv-yi-swarm');
            if (box) yiSwarm(box, long, p.group, all.thousand_median);
            cvOpenBlock(document.getElementById('pool-detail-view'));
        });
    }
    // Every token as its sign on one slope of SOL, the best at the top on the right
    // (v3.34.0). Signs that would lie on each other stand in rows. A stretch without
    // any token is folded, a break in the slope marks the place.
    function yiSwarm(box, list, mine, middle) {
        const W = box.clientWidth;
        if (!box.__yiRo && 'ResizeObserver' in window) {
            box.__yiRo = new ResizeObserver(() => { if (box.clientWidth && box.clientWidth !== box.__yiW) yiSwarm(box, list, mine, middle); });
            box.__yiRo.observe(box);
        }
        if (!W) return;
        box.__yiW = W;
        const R = W < 520 ? 28 : 36;
        const s = list.slice().sort((a, b) => a.thousand - b.thousand);
        const stops = s.map(p => p.thousand).concat(middle).sort((a, b) => a - b);
        const lo = stops[0], hi = stops[stops.length - 1];
        const FOLD = 26;
        const folds = stops.slice(1).map((v, i) => [stops[i], v]).filter(([a, b]) => (b - a) / (hi - lo || 1) > 0.09 && (b - a) / (hi - lo || 1) * W > R * 1.7);
        // (on both sides of a break a piece of the line stays as it is)
        const scale = (W - R - 12 - folds.length * (FOLD + R * 1.1)) / Math.max(1e-9, hi - lo - folds.reduce((a, [x, y]) => a + y - x, 0));
        const X = v => R / 2 + 6 + (v - lo) * scale + folds.reduce((a, [x, y]) => a + (v >= y ? FOLD + R * 1.1 - (y - x) * scale : (v > x ? (v - x) / (y - x) * (FOLD + R * 1.1) - (v - x) * scale : 0)), 0);
        const RISE = W < 520 ? 22 : 38;
        const ground = x => 12 + Math.pow(Math.max(0, x) / W, 1.5) * RISE;
        const rows = [];
        const spots = s.map(p => {
            const x = X(p.thousand);
            let r = rows.findIndex(end => x - end >= R + 2);
            if (r < 0) { r = rows.length; rows.push(0); }
            rows[r] = x;
            return { p, x, r };
        });
        const H = Math.round(Math.max(...spots.map(o => ground(o.x) + (o.r + 1) * (R + 2)))) + 12;
        const line = Array.from({ length: 25 }, (_, i) => { const x = W * i / 24; return x.toFixed(1) + ',' + (H - ground(x) - Math.sin(i * 1.7) * 1.4).toFixed(1); });
        const cut = folds.map(([a]) => { const x = X(a) + R * 0.55; const y = H - ground(x + FOLD / 2); return '<path class="cut" d="M' + (x + 4) + ',' + (y - 9) + 'l6,9-6,9 6,9V' + (H + 2) + 'h12V' + (y + 18) + 'l-6-9 6-9-6-9z"/>'; }).join('');
        box.innerHTML = '<div class="cv-yi-line" style="height:' + H + 'px"><svg width="' + W + '" height="' + H + '" aria-hidden="true"><path class="land" d="M0,' + H + 'L' + line.join('L') + 'L' + W + ',' + H + 'z"/><path class="skin" d="M' + line.join('L') + '"/>' + cut + '</svg>' +
            '<span class="mid" style="left:' + X(middle).toFixed(1) + 'px;bottom:' + ground(X(middle)).toFixed(1) + 'px"><i class="fas fa-flag" aria-hidden="true"></i></span>' + spots.map(({ p, x, r }) => {
            const def = cvDefOf(p.group);
            return '<a class="cv-yi-dot' + (p.group === mine ? ' is-on' : '') + '" data-cv-nav href="' + escapeHtml(poolHref(p.group)) + '" style="left:' + (x - R / 2).toFixed(1) + 'px;bottom:' + (ground(x) + r * (R + 2)).toFixed(1) + 'px;width:' + R + 'px;height:' + R + 'px" aria-label="' +
                escapeHtml(yiToken(p) + ', ' + yiSol(p.thousand) + ' SOL') + '" data-cv-tip="' + escapeHtml(yiToken(p) + '\n' + yiSol(p.thousand) + ' SOL from 1,000 SOL') + '">' + cvSourceLogoMini({ name: p.group, def: def || { image: '' } }, 96) + '</a>';
        }).join('') + '</div><div class="cv-yi-ends"><span>' + yiSol(lo) + '</span><span class="mid" style="left:' + X(middle).toFixed(1) + 'px">' + (W < 520 ? 'median' : 'the median validator, ' + yiSol(middle)) + '</span><span>' + yiSol(hi) + ' SOL</span></div>';
    }

    function cvSetProgramsUrl(manifest) {
        const named = manifest && typeof manifest.programs_url === 'string' ? manifest.programs_url : '';
        // (the files of the programs lie next to the ones of the moves)
        cvProgramsUrl = named ? dataApiUrl(named).replace(/\/?$/, '/') : (cvEventsUrl ? cvEventsUrl.replace(/events\/$/, 'programs/') : null);
        cvOffersUrl = manifest && typeof manifest.offers_url === 'string' && manifest.offers_url ? dataApiUrl(manifest.offers_url) : null;
    }
    function cvLoadPrograms(vote) {
        if (!cvProgramsUrl) return null;
        if (!cvProgramsCache.has(vote)) {
            const slot = { state: 'loading', programs: null };
            cvProgramsCache.set(vote, slot);
            if (!cvVersionsPromise) {
                cvVersionsPromise = cvFetchJsonState(cvProgramsUrl + 'sfdp/versions.json').then(r => {
                    if (r.state === 'ok' && r.data && Array.isArray(r.data.epochs)) cvVersions = r.data.epochs;
                    else cvVersionsPromise = null;
                }).catch(() => { cvVersionsPromise = null; });
            }
            Promise.all([cvFetchJsonState(cvProgramsUrl + 'by-validator/' + encodeURIComponent(vote) + '.json'), cvVersionsPromise, cvLoadHow()]).then(([r]) => {
                const ok = r.state === 'ok' && r.data && r.data.programs && typeof r.data.programs === 'object';
                slot.state = ok ? 'ok' : 'none';
                slot.programs = ok ? r.data.programs : null;
                slot.why = ok && r.data.why && typeof r.data.why === 'object' ? r.data.why : null;
                slot.testnet = ok && r.data.testnet && typeof r.data.testnet === 'object' ? r.data.testnet : null;
                slot.reach = ok && Array.isArray(r.data.reach) ? r.data.reach.filter(x => x && x.lamports > 0 && x.text && Array.isArray(x.needs)) : [];
                if (r.state === 'error') cvProgramsCache.delete(vote);
            }).catch(() => {
                slot.state = 'none';
                cvProgramsCache.delete(vote);
            }).then(() => {
                if (!cvVd || cvVd.vote !== vote || cvVd.selectedEpoch === null) return;
                cvVdRenderPrograms(cvVd, cvVd.selectedEpoch);
                // (the same file says why its stakers moved)
                if (slot.why && cvVd.historyState === 'ok') { cvVdRenderChanges(cvVd); cvVdRenderLastMove(cvVd, cvVd.selectedEpoch); }
            });
        }
        return cvProgramsCache.get(vote);
    }
    // When a coming moment falls (1130.5 = the middle of epoch 1130), by the pace of the last five epochs.
    function cvEpochPace() {
        const now = Number(latestEpochNumber);
        const end = n => Date.parse((((epochMap && epochMap.get(n)) || {}).metadata || {}).timestamp_utc);
        const step = (end(now - 1) - end(now - 6)) / 5;
        return step > 12 * 36e5 && step < 96 * 36e5 ? step : 0;
    }
    function cvEpochWhen(at) {
        const now = Number(latestEpochNumber);
        const md = ((epochMap && epochMap.get(now)) || {}).metadata;
        const step = cvEpochPace();
        const t = md && step ? Date.parse(md.timestamp_utc) + (at - now - Number(md.epoch_completed_percent) / 100) * step : NaN;
        return isFinite(t) ? new Date(t) : null;
    }
    const cvAbout = at => {
        const d = cvEpochWhen(at);
        return d ? ', about ' + new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(d) : '';
    };
    // 4.5.0-rc.1 < 4.5.0 < 4.5.2
    function cvVersionBelow(a, b) {
        const read = v => { const i = String(v).indexOf('-'); return { n: (i < 0 ? String(v) : String(v).slice(0, i)).split('.').map(Number), pre: i < 0 ? '' : String(v).slice(i + 1) }; };
        const x = read(a), y = read(b);
        for (let i = 0; i < Math.max(x.n.length, y.n.length); i++) {
            const d = (x.n[i] || 0) - (y.n[i] || 0);
            if (d) return d < 0;
        }
        if (!x.pre || !y.pre) return !!x.pre && !y.pre;
        return x.pre.localeCompare(y.pre, undefined, { numeric: true }) < 0;
    }
    // The client version the Foundation asks for: the first coming epoch whose
    // rule the running version does not meet, else the next change of the rule.
    function cvVersionAhead(version) {
        const major = parseInt(version, 10);
        if (!isFinite(major)) return null;
        const [key, client] = major >= 20 ? ['firedancer_min', 'Firedancer'] : (major === 0 ? ['frankendancer_min', 'Frankendancer'] : ['agave_min', 'Agave']);
        const now = Number(latestEpochNumber);
        const rows = cvVersions.filter(r => r && r.epoch >= now && r[key]).sort((a, b) => a.epoch - b.epoch);
        if (!rows.length) return null;
        const allowed = r => /^\d/.test(r[key]);
        const miss = rows.find(r => !allowed(r) || cvVersionBelow(version, r[key]));
        const row = miss || rows.find(r => r[key] !== rows[0][key]) || rows[0];
        return { ok: !miss, now: row.epoch <= now, epoch: row.epoch, client, min: allowed(row) ? row[key] : null, version };
    }

    // ---------- what is expected ----------
    // Lamports from what lies there now to what the program means to give;
    // 0 when both are about the same (2 percent, 100 SOL).
    const pgGap = (now, next) => (Math.abs(next - now) > Math.max(0.02 * Math.max(now, next), 1e11) ? next - now : 0);
    // The epoch in which a target took its present size, and the part that made it.
    function pgPlanTurn(list) {
        const goal = list.length ? list[list.length - 1].target || 0 : 0;
        const far = r => Math.abs((r.target || 0) - goal) > 0.2 * Math.max(r.target || 0, goal);
        let i = list.length - 2;
        while (i >= 0 && !far(list[i])) i -= 1;
        if (i < 0) return null;
        const was = list[i], is = list[i + 1];
        const of = (r, key) => ((r.parts || []).find(p => p.key === key) || {}).lamports || 0;
        const part = (was.parts || []).concat(is.parts || []).map(p => ({ key: p.key, label: p.label, was: of(was, p.key), is: of(is, p.key) }))
            .sort((a, b) => Math.abs(b.is - b.was) - Math.abs(a.is - a.was))[0];
        const whole = Math.abs((is.target || 0) - (was.target || 0));
        return { epoch: is.epoch, was: was.target || 0, is: is.target || 0, part: part && Math.abs(part.is - part.was) > 0.5 * whole ? part : null };
    }
    // One line of a card: how much more or less, and why.
    const pgExpectHtml = x => '<div class="cv-pg-expect ' + (x.delta < 0 ? 'is-down' : 'is-up') + (x.cond ? ' is-cond' : '') + '"><i class="fas ' + (x.delta < 0 ? 'fa-arrow-trend-down' : 'fa-arrow-trend-up') + '" aria-hidden="true"></i>' +
        '<p><b>' + (x.delta < 0 ? '-' : '+') + pgSol(Math.abs(x.delta)) + '</b> ' + (x.cond ? x.cond : 'expected') + '<small>' + x.why + '.</small></p></div>';

    // ---------- the pieces of a card ----------
    const pgSol = lamports => shortSol(lamportsToSol(lamports)) + ' SOL';
    const pgWord = s => (/^[A-Z0-9_]+$/.test(s) ? s.toLowerCase().replace(/_/g, ' ') : s);
    // (a proper name of two words, "Frontier Score", keeps its capital)
    const pgLow = s => (/^[A-Z][a-z]/.test(s) && !/^[A-Z][a-z]+ [A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
    const pgIssue = i => PG_ISSUES[i.key] || pgLow(pgWord(String(i.label || i.key).replace(/^No slot: /, '')));
    const pgIssues = list => (list || []).map(pgIssue).join(', ');
    const pgMark = ok => '<i class="fas ' + (ok ? 'fa-check' : 'fa-xmark') + '" aria-hidden="true"></i>';
    // Shares by the count of a pool are hatched, shares that lie on the chain
    // as accounts of their own are full.
    function pgParts(parts, plan) {
        const list = (parts || []).filter(p => p.lamports > 0);
        if (list.length < 2) return '';
        const cls = (p, i) => 'p' + (i % 4) + (p.kind === 'chain' ? ' is-real' : '');
        return '<div class="cv-pg-parts' + (plan ? ' is-plan' : '') + '"><div class="cv-pg-bar" aria-hidden="true">' +
            list.map((p, i) => '<i class="' + cls(p, i) + '" style="flex-grow:' + Math.round(lamportsToSol(p.lamports)) + '"></i>').join('') + '</div><div class="cv-pg-keys">' +
            list.map((p, i) => '<span><i class="' + cls(p, i) + '" aria-hidden="true"></i>' + escapeHtml(p.label) + ' <b>' + shortSol(lamportsToSol(p.lamports)) + '</b></span>').join('') + '</div></div>';
    }
    // (an offer of 0.0155 SOL and a bond of 7 SOL, each with the digits it needs)
    const pgNum = v => String(Number(Number(v).toFixed(Math.abs(v) < 0.1 ? 4 : (Math.abs(v) < 10 ? 3 : 2))));
    const pgCheckNum = (v, unit) => (v === null || v === undefined ? 'not set' : unit === 'yes' ? (Number(v) ? 'yes' : 'no') : unit === 'SOL' && Math.abs(Number(v)) < 1000 ? pgNum(v) + ' SOL' : unit === 'SOL' ? shortSol(Number(v)).replace(/\.0+(?=[MK]|$)/, '') + ' SOL'
            : unit === 'version' ? escapeHtml(String(v)) : formatNumber(Number(v), Number(v) % 1 ? 2 : 0) + (unit === '%' ? '%' : ''));
    const pgDots = list => '<span class="cv-pg-dots" aria-hidden="true">' + list.map(c => '<i class="' + (c.ok ? 'ok' : 'no') + '"></i>').join('') + '</span>';
    const pgMet = list => list.filter(c => c.ok).length + ' of ' + list.length + ' rules met';
    // A rule that moves by itself (the stake of others, a hosting company, a
    // data center, skipped blocks) and has less than a tenth of room left.
    const PG_MOVING = ['third_party_stake', 'company', 'data_center', 'skip_rate', 'other_stake'];
    const pgNear = c => c.ok && PG_MOVING.indexOf(c.key) >= 0 && Number(c.limit) > 0 && Number(c.value) >= 0.9 * Number(c.limit);
    // The place of a validator at every choice of the pool, the coming one last.
    function pgPlaces(list, next) {
        const by = new Map();
        list.forEach(e => { if (e.epoch % 10 !== 0) by.set(Math.floor(e.epoch / 10) * 10, e.rank || null); });
        const rows = Array.from(by, ([epoch, rank]) => ({ epoch, rank })).filter(x => x.rank || by.size > 1).slice(-6);
        if (next && next.place) rows.push({ epoch: next.epoch, rank: next.place, next: true });
        if (rows.filter(x => x.rank).length < 2) return '';
        return '<div class="cv-pg-places"><small>Its place in every selection, by epoch</small><div>' + rows.map((x, i) => {
            const was = i ? rows[i - 1].rank : null;
            const way = x.rank && was && x.rank !== was ? (x.rank < was ? ' is-up' : ' is-down') : '';
            return '<span class="' + (x.next ? 'is-next' : '') + way + '"><b>' + (x.rank || '-') + '</b><small>' + x.epoch + '</small></span>';
        }).join('') + '</div></div>';
    }
    // The selections after the next one, if everybody stays as he is.
    function pgLater(a) {
        const list = (a.later || []).filter(x => Array.isArray(x) && x.length > 1);
        if (!list.length) return '';
        const epochs = list.map(x => x[0]);
        const said = epochs.length > 1 ? epochs.slice(0, -1).join(', ') + ' and ' + epochs[epochs.length - 1] : String(epochs[0]);
        if (list.every(x => !x[1])) return '<small class="cv-pg-later">If nothing changes, it does not pass in ' + said + ' either.</small>';
        return '<small class="cv-pg-later">After that, if nobody changes anything: ' + list.map(x => (x[1] ? 'place <b' + (x[1] <= a.seats ? '' : ' class="no"') + '>' + x[1] + '</b>' : '<b class="no">no place</b>') + ' in ' + x[0]).join(', ') + '.</small>';
    }
    // The verdicts of a program, epoch by epoch, as one strip.
    function pgStrip(runs) {
        if (!runs || !runs.length) return '';
        const from = runs[0][0];
        const span = runs[runs.length - 1][1] - from + 1;
        if (span < 10) return '';
        const sum = {};
        let all = 0;
        runs.forEach(([a, b, w]) => { sum[w] = (sum[w] || 0) + b - a + 1; all += b - a + 1; });
        const cls = w => (PG_GOOD.indexOf(w) >= 0 ? 'good' : (PG_SOFT.indexOf(w) >= 0 ? 'soft' : 'none'));
        const top = Object.keys(sum).filter(w => cls(w) === 'good').sort((a, b) => sum[b] - sum[a])[0];
        const text = (top ? pgWord(pgLabel(top)) + ' in ' + formatNumber(sum[top], 0) + ' of ' + formatNumber(all, 0) + ' epochs' : 'Out in all ' + formatNumber(all, 0) + ' epochs') + ' since ' + from;
        return '<div class="cv-pg-strip"><svg viewBox="0 0 ' + span + ' 10" preserveAspectRatio="none" aria-hidden="true">' +
            runs.map(([a, b, w]) => '<rect class="' + cls(w) + '" x="' + (a - from) + '" y="0" width="' + (b - a + 1) + '" height="10"/>').join('') + '</svg><small>' + escapeHtml(text) + '</small></div>';
    }
    // ---------- the testnet node (v3.18.0) ----------
    // The program of the Foundation asks for a good node on testnet as well:
    // so many good epochs of the last ten, or the stake on mainnet goes back.
    // outlook = null when all is well; "risk" = enough good epochs today and too
    // few by the day of `stops` when nothing is done before the day of `before`;
    // "below" = too few already, `back` = when there are enough again. The epochs
    // of testnet have numbers of their own, so every moment is said as a day.
    // A new minimum concerns most members at once and leaves them days: until
    // three days before the last moment it is a note, then a warning.
    const pgDay = ts => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(new Date(ts > 1e12 ? ts : ts * 1000));
    const pgAt = x => (x && x.ts ? (Math.abs(x.ts * 1000 - Date.now()) > 432e5 ? 'about ' : '') + pgDay(x.ts) : '');
    const pgCalm = o => !!(o && o.level === 'risk' && o.before && o.before.ts * 1000 - Date.now() > 3 * 864e5);
    function pgTestnet(t) {
        // (exempt: the program counts this member by hand, there is nothing to say)
        if (!t || t.exempt || !(t.of > 0) || !(t.needed > 0) || typeof t.good !== 'number') return null;
        const o = t.outlook || null;
        const ok = !o;
        const calm = ok || pgCalm(o);
        const label = o && o.label ? ' ' + escapeHtml(o.label) + '.' : '';
        const count = '<b>' + t.good + ' of the last ' + t.of + ' epochs on testnet</b> were good, ' + t.needed + ' are needed.';
        let text = count;
        let head = '';
        if (ok) text += t.good === t.needed ? ' None of the next ones may be missed.' : (t.version ? ' Its node there runs ' + escapeHtml(t.version) + '.' : '');
        else if (o.level === 'risk') {
            const last = pgAt(o.before);
            text += label + (last ? ' An update before ' + last + ' keeps the stake' : ' An update keeps the stake') + (o.stops ? ', without it the program gives nothing from epoch ' + o.stops.epoch + ' on (' + pgAt(o.stops) + ')' : '') + '.';
            head = '<b>' + (t.version && o.key === 'version' ? 'Testnet node runs ' + escapeHtml(t.version) : 'Testnet node') + '</b>, ' + (last ? 'to be updated before ' + last : 'an update is needed');
        } else {
            text += label + (o.back ? ' In order from the next epoch on, it has ' + t.needed + ' again ' + pgAt(o.back) + ', for epoch ' + o.back.epoch + ' on mainnet.' : '');
            head = '<b>Testnet: ' + t.good + ' of ' + t.of + ' good epochs</b>, the Foundation asks for ' + t.needed;
        }
        const cells = (t.words || []).slice(-t.of).map(([epoch, word]) => '<i class="' + (PG_GOOD.indexOf(word) >= 0 || PG_SOFT.indexOf(word) >= 0 ? 'ok' : 'no') + '" data-cv-tip="' + escapeHtml('Testnet epoch ' + epoch + ': ' + (/^none$/i.test(word) ? 'not counted' : pgWord(word))) + '"></i>').join('');
        return { ok, calm, level: o ? o.level : '', outlook: o, head, say: text.replace(/<[^>]+>/g, '').replace(/&#39;/g, "'").replace(/&amp;/g, '&'),
            html: '<div class="cv-pg-rule cv-pg-testnet ' + (ok ? 'is-ok' : (calm ? 'is-soon' : 'is-no')) + '">' + (calm && !ok ? '<i class="fas fa-clock" aria-hidden="true"></i>' : pgMark(ok)) + '<div><p>' + text + '</p>' + (cells ? '<span class="cv-pg-ten" role="img" aria-label="' + t.good + ' of ' + t.of + ' testnet epochs were good">' + cells + '</span>' : '') + '</div></div>' };
    }

    // Every card: pill = [good | bad | mute, words], sum = [stake now, its plan in words], next = what comes, ahead = the line for the head of the page.
    // Rules a program has announced and measures already: `coming` of a record
    // holds the ones a validator would not meet today, with the day they begin.
    const pgFrom = day => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(day + 'T00:00:00Z'));
    const PG_COMING = {
        metrics: (c, epoch) => ['metrics in every hour of an epoch', c.reported === 0 ? 'It sent none in epoch ' + epoch : 'They were missing for ' + formatNumber(Number(c.value), 0) + ' hours of epoch ' + epoch, 'no metrics'],
        votes: (c, epoch) => [formatNumber(Number(c.limit), 0) + '% voting performance', 'It had ' + formatNumber(Number(c.value), Number(c.value) % 1 ? 1 : 0) + '% in epoch ' + epoch, 'votes below ' + formatNumber(Number(c.limit), 0) + '%']
    };
    const pgMetricsHint = (r, c) => (c.key === 'metrics' && c.reported === 0 && r.client ? (/fire|franken/i.test(r.client) ? ' Firedancer sends them when its telemetry is on.' : (/agave|jito|rakurai|raiku/i.test(r.client) ? ' Agave sends them when SOLANA_METRICS_CONFIG is set.' : '')) : '');
    const pgComing = (rec, c) => (PG_COMING[c.key] ? PG_COMING[c.key](c, rec.epoch) : [pgLow(String(c.label || c.key)), 'It does not meet this rule by epoch ' + rec.epoch, pgLow(String(c.label || c.key))]);
    // What a bond of each size carries in the auction of Marinade: a stair of bonds.
    function pgStairs(rec) {
        const L = (rec.ladder || []).filter(x => Array.isArray(x) && x[1] > 0);
        if (L.length < 2) return '';
        const top = Math.max.apply(null, L.map(x => x[1]));
        return '<div class="cv-pg-stairs"><small>How much stake each bond would have covered in the auction of epoch ' + rec.epoch + '</small><div>' + L.map(([bond, stake, cost]) =>
            '<span style="--h:' + (stake / top).toFixed(3) + '"><b>' + shortSol(lamportsToSol(stake)).replace(/\.0(?=[MK])/, '') + '</b><i></i><em>' + pgNum(bond) + ' SOL</em><small>' + pgNum(cost) + '</small></span>').join('') +
            '</div><small>Below each bond: what this stake would have cost, in SOL per epoch.</small></div>';
    }
    const PG_CARDS = {
        jito: (r) => {
            const rec = r.rec;
            const seat = rec.state === 'in';
            const directed = (rec.parts || []).some(p => p.key === 'directed' && p.lamports > 0);
            const out = { pill: seat ? ['good', 'Seat ' + rec.rank + ' of ' + rec.of] : ['mute', 'No seat'],
                plan: seat && rec.target > 0 ? (directed ? 'directed stake ' : 'equal share ') + shortSol(lamportsToSol(rec.target)) : '', next: '', ahead: null };
            const a = r.live ? rec.ahead : null;
            const move = (rec.moves || []).slice().sort((x, y) => Math.abs(y.lamports) - Math.abs(x.lamports))[0];
            if (move) out.move = '<b class="' + (move.lamports > 0 ? 'cv-vd-pos">+' : 'cv-vd-neg">-') + pgSol(Math.abs(move.lamports)) + '</b> in epoch ' + rec.epoch + ': ' +
                escapeHtml(PG_MOVES[move.key] || pgWord(move.label || ''));
            if (!a) { if (!seat && (rec.issues || []).length) out.why = pgIssues(rec.issues); return out; }
            const epoch = a.epoch || (Math.floor(rec.epoch / 10) + 1) * 10;
            const when = 'Next selection in epoch ' + epoch + cvAbout(epoch + 0.5) + '.';
            if (!a.place) {
                out.why = pgIssues(a.issues && a.issues.length ? a.issues : rec.issues);
                out.next = '<p>' + when + ' By the data of epoch ' + rec.epoch + ' it does not pass.</p>';
                if (seat) out.ahead = { ok: false, text: '<b>Does not pass</b> the next selection of the Jito pool' };
                if (seat && !directed && r.now > 1e11) out.expect = { delta: -r.now, why: 'From epoch ' + epoch + cvAbout(epoch + 0.5) + ', its equal share goes back step by step' };
                out.places = pgPlaces(r.prog.epochs, null) + pgLater(a);
                return out;
            }
            const ok = a.place <= a.seats;
            const short = a.place - a.seats;
            const score = rec.score || {};
            const mev = a.mev_commission === undefined ? score.mev_commission : a.mev_commission;
            out.next = '<div class="cv-pg-ladder ' + (ok ? 'is-ok' : 'is-no') + '" style="--seats:' + (a.seats / Math.max(a.of, a.seats) * 100).toFixed(2) + '%;--at:' + ((a.place - 0.5) / Math.max(a.of, a.seats) * 100).toFixed(2) + '%">' +
                '<div class="cv-pg-rail" aria-hidden="true"><i></i></div><div class="cv-pg-rail-text"><span>1</span><span class="seats">' + a.seats + ' seats</span><span>' + a.of + '</span></div></div>' +
                '<p><b>Place ' + a.place + ' of ' + a.of + '.</b> ' + when + ' By the data of epoch ' + rec.epoch + ' it ' +
                (ok ? (seat ? 'keeps its seat' : 'gets a seat') : 'is ' + short + (short === 1 ? ' place' : ' places') + ' short of a seat') + '.</p>' +
                '<small>Ranked by commission (' + formatNumber(a.commission === undefined ? score.commission : a.commission, 0) + '%), MEV commission (' + formatNumber(mev || 0, (mev || 0) % 1 ? 2 : 0) + '%) and age (' +
                formatNumber(score.age || 0, 0) + ' epochs)</small>';
            out.ahead = { ok, text: '<b>Place ' + a.place + ' of ' + a.of + '</b>' + (ok ? ' for ' + a.seats + ' Jito seats' : ', the Jito pool takes ' + a.seats) };
            out.places = pgPlaces(r.prog.epochs, { epoch, place: a.place }) + pgLater(a);
            // Fewer seats share the same pool: the equal share of the coming choice.
            const share = a.share || (seat && !directed && rec.target > 0 && rec.of > 0 ? rec.target * rec.of / a.seats : 0);
            const from = 'From epoch ' + epoch + cvAbout(epoch + 0.5) + ', ';
            if (!ok && seat && !directed && r.now > 1e11) out.expect = { delta: -r.now, why: from + 'its equal share goes back step by step, the last places first' };
            else if (ok && share && !directed && pgGap(r.now, share)) out.expect = { delta: share - r.now, why: from + a.seats + ' seats share the pool: about ' + pgSol(share) + ' each, step by step' };
            return out;
        },
        sfdp: (r) => {
            const rec = r.rec;
            const none = !(rec.target > 0);
            const out = { pill: [none ? 'bad' : 'good', rec.label], plan: none ? '' : 'target ' + shortSol(lamportsToSol(rec.target)), parts: pgParts(rec.parts, true), next: '', ahead: null };
            if (none || (rec.issues || []).length) out.why = (none ? 'Nothing for epoch ' : 'Epoch ') + rec.epoch + ((rec.issues || []).length ? ': ' + pgIssues(rec.issues) : '');
            const v = r.live && r.version ? cvVersionAhead(r.version) : null;
            if (r.live && r.now > 1e11 && v && !v.ok && !none) {
                out.expect = { delta: -r.now, cond: v.now ? 'while it runs ' + escapeHtml(v.version) : 'if it still runs ' + escapeHtml(v.version) + ' in epoch ' + v.epoch,
                    why: 'Below the minimum the program gives nothing for the epoch, and comes back after the update' };
            } else if (r.live && pgGap(r.now, rec.target || 0)) {
                out.expect = { delta: (rec.target || 0) - r.now, say: none ? 'the target of epoch ' + rec.epoch + ' is zero' + ((rec.issues || []).length ? ': ' + pgIssues(rec.issues) : '') : '', why: none ? 'The target of epoch ' + rec.epoch + ' is zero' + ((rec.issues || []).length ? ': ' + pgIssues(rec.issues) : '')
                    : 'The target of epoch ' + rec.epoch + ' is ' + pgSol(rec.target) + '. The program moves its stake step by step' };
            }
            if (v) {
                const rule = v.min ? v.client + ' ' + escapeHtml(v.min) : 'another client than ' + v.client;
                out.next = '<p class="cv-pg-rule ' + (v.ok ? 'is-ok' : 'is-no') + '">' + pgMark(v.ok) + '<span>' + (v.now ? 'The program asks for <b>' + rule + '</b>' + (v.min ? ' or newer' : '') + '.'
                    : 'From epoch ' + v.epoch + cvAbout(v.epoch) + ', the program asks for <b>' + rule + '</b>' + (v.min ? ' or newer' : '') + '.') + ' This validator runs ' + escapeHtml(v.version) + '.</span></p>';
                const from = v.now ? '' : ' from epoch ' + v.epoch;
                out.ahead = { ok: v.ok, text: v.ok ? '<b>Ready for ' + rule + '</b>' + (v.now ? '' : ', the Foundation asks for it' + from)
                    : '<b>Runs ' + escapeHtml(v.version) + '</b>, the Foundation asks for ' + (v.min ? escapeHtml(v.min) : rule) + from };
            }
            // The node on testnet: a line of its own, and a second one in the head when it is in danger.
            const tn = r.live ? pgTestnet(r.testnet) : null;
            if (tn) {
                out.next += tn.html;
                if (!tn.ok) {
                    out.also = { ok: false, soon: tn.calm, text: tn.head };
                    const from = (tn.outlook.stops || {}).epoch;
                    if (!none && !tn.calm && r.now > 1e11 && !(out.expect && out.expect.cond)) {
                        if (tn.level === 'below') out.expect = { delta: -r.now, why: (from ? 'From epoch ' + from + ' on the' : 'The') + ' program gives nothing: fewer than ' + r.testnet.needed + ' good epochs on testnet' };
                        else out.expect = { delta: -r.now, cond: 'if its testnet node is not updated' + (tn.outlook.before ? ' before ' + pgAt(tn.outlook.before) : ''), why: (from ? 'From epoch ' + from + ' on the' : 'The') + ' program would give nothing, and it comes back after ' + r.testnet.needed + ' good epochs there' };
                    }
                }
            }
            // Rules that begin on a day to come and would not be met today.
            const coming = r.live && Array.isArray(rec.coming) ? rec.coming.filter(c => c && c.from) : [];
            if (coming.length) {
                out.next += coming.map(c => { const [what, now] = pgComing(rec, c); return '<p class="cv-pg-rule is-no">' + pgMark(false) + '<span><b>From ' + pgFrom(c.from) + '</b> the program asks for ' + escapeHtml(what) + '. ' + escapeHtml(now) + '.' + pgMetricsHint(r, c).replace('SOLANA_METRICS_CONFIG', '<code>$&</code>') + '</span></p>'; }).join('');
                if (!none) out.also = [].concat(out.also || [], { ok: false, soon: true, text: '<b>' + escapeHtml(coming.map(c => pgComing(rec, c)[2]).join(', ').replace(/^./, x => x.toUpperCase())) + '</b>, the Foundation counts it from ' + pgFrom(coming[0].from) });
            }
            // What an outage costs: the rule counts the skipped blocks of five epochs.
            const skip = r.live ? (rec.checks || []).find(c => c.key === 'skip_rate') : null;
            const hours = skip && skip.ok ? (Number(skip.limit) - Number(skip.value || 0)) / 100 * 5 * cvEpochPace() / 36e5 : 0;
            if (r.offline) out.next += '<p class="cv-pg-rule is-no">' + pgMark(false) + '<span><b>It is offline now.</b>' + (hours >= 1 ? ' About ' + formatNumber(hours, 0) + ' hours within five epochs are too many for the program.' : '') + '</span></p>';
            else if (hours >= 1) out.next += '<p class="cv-pg-rule is-ok">' + pgMark(true) + '<span>Room for about <b>' + formatNumber(hours, 0) + (Math.round(hours) === 1 ? ' hour' : ' hours') + ' offline</b> within five epochs: it skipped ' +
                formatNumber(Number(skip.value || 0), Number(skip.value || 0) % 1 ? 2 : 0) + '% of its blocks, ' + formatNumber(Number(skip.limit), 0) + '% are allowed.</span></p>';
            return out;
        },
        // An auction in every epoch: the best offers to stakers get stake first,
        // each up to what its bond covers, what it asks for and a share of the pool.
        marinade: (r) => {
            const rec = r.rec;
            const won = rec.target > 0;
            const held = ' in the auction of epoch ' + rec.epoch;
            const sol = lamports => pgSol(lamports).replace(/\.0(?=[MK])/, '');
            // (what blocks bring on average with such a stake, next to what it costs: nobody publishes it for one validator)
            const block = Number(r.prog.block) || 0;
            const brings = lamports => (block > 0 ? ' With this stake the blocks of a validator bring about ' + pgNum(lamportsToSol(lamports) / 1000 * block) + ' SOL an epoch on average.' : '');
            const out = { pill: [won ? 'good' : 'mute', rec.label], plan: won ? 'won ' + sol(rec.target).replace(' SOL', '') : '', next: '', ahead: null };
            const place = rec.place ? 'Place ' + rec.place + ' of ' + rec.of + ' by its offer to stakers' : '';
            const w = !won && rec.needs && rec.needs.stake > 0 ? rec.needs : null;
            if (won) {
                out.next = '<p>' + (place ? '<b>' + place + '</b>' + held + '.' : '') + ({ bond: ' Its bond of <b>' + pgNum(rec.bond) + ' SOL</b> carries no more.', wish: ' It asks for no more stake.', share: ' One validator can get no more of the pool.', price: ' It was the last one that got stake.' }[rec.limit] || '') +
                    (rec.pays > 0 ? ' It pays ' + pgNum(rec.pays) + ' SOL an epoch for every 1,000 SOL, out of the bond.' : '') + '</p>' + (rec.limit === 'bond' ? pgStairs(rec) : '');
            } else if (w) {
                const asks = [];
                if (!(rec.bond >= w.bond)) asks.push('a bond of <b>' + pgNum(w.bond) + ' SOL</b>' + (rec.bond > 0 ? ' (it has ' + pgNum(rec.bond) + ')' : ''));
                if (!(rec.bid >= w.bid)) asks.push('a bid of <b>' + pgNum(w.bid) + ' SOL</b>' + (asks.length ? '' : ' an epoch for every 1,000 SOL') + (rec.bid > 0 ? ' (it has ' + pgNum(rec.bid) + ')' : ''));
                if (asks.length) {
                    const all = asks.join(' and ');
                    const first = all.charAt(0).toUpperCase() + all.slice(1);
                    out.say = first + ' would have won <b>' + sol(w.stake) + '</b>' + held;
                    out.next = '<p>' + (place ? '<b>' + place + '.</b> ' : '') + first + ' would have won <b>' + sol(w.stake) + '</b>' + held + ', for about ' + pgNum(w.cost) + ' SOL an epoch out of the bond.' + brings(w.stake) + '</p>' + pgStairs(rec);
                } else out.why = pgIssues(rec.issues);
            } else out.why = pgIssues(rec.issues);
            const gap = r.live ? pgGap(r.now, rec.target || 0) : 0;
            if (gap) {
                const turn = rec.queue && rec.queue.epochs > 0 ? ', half of this within about ' + (rec.queue.epochs === 1 ? 'one epoch' : formatNumber(rec.queue.epochs, 0) + ' epochs') : '';
                out.expect = { delta: gap, say: 'it won ' + (won ? sol(rec.target) : 'nothing') + held + (won || !(rec.issues || []).length ? '' : ': ' + pgIssues(rec.issues)) + (rec.queue && rec.queue.epochs > 0 ? '. Half of it moves within about ' + (rec.queue.epochs === 1 ? 'one epoch' : formatNumber(rec.queue.epochs, 0) + ' epochs') : ''),
                    why: 'It won ' + (won ? sol(rec.target) : 'nothing') + held + (won || !(rec.issues || []).length ? '' : ': ' + pgIssues(rec.issues)) + '. The pool moves its stake step by step' + turn };
            }
            return out;
        },
        vault: r => pgPlanCard(r, r.rec.state === 'in' ? 'good' : 'mute', ', without a date'),
        jpool: (r) => {
            const rec = r.rec;
            const out = pgPlanCard(r, / slot$/.test(rec.label) && rec.state === 'in' && !/^No /.test(rec.label) ? 'good' : 'mute', '');
            if (rec.rank) out.next = '<p><b>Place ' + rec.rank + '</b> for ' + rec.of + ' ' + escapeHtml(rec.rank_in || '') + ' slots, by the data of epoch ' + rec.epoch + '.</p>';
            return out;
        },
        jag: r => pgPlanCard(r, r.rec.state === 'in' ? 'good' : 'mute', ''),
        blaze: r => pgPlanCard(r, r.rec.label === 'Not eligible at the moment' ? 'bad' : (PG_GOOD.indexOf(r.rec.label) >= 0 ? 'good' : 'mute'), ''),
        // Forty seats by one score, with rules about places and hosting around it.
        shinobi: (r) => {
            const rec = r.rec;
            const plan = rec.target || 0;
            const last = (rec.checks || []).find(c => c.key === 'last_seat');
            const others = (rec.issues || []).filter(i => i.key !== 'below' || !last);
            const out = { pill: [rec.label === 'Leaving' ? 'bad' : (rec.state === 'in' ? 'good' : 'mute'), rec.state === 'in' ? rec.label : 'No seat'], plan: plan > 0 ? 'target ' + shortSol(lamportsToSol(plan)) : '', next: '', ahead: null, why: pgIssues(others) };
            const say = rec.rank && last ? '<b>Place ' + rec.rank + ' of ' + rec.of + '</b> by its ' + escapeHtml(rec.rank_in || 'score') + ': ' + formatNumber(Number(last.value), 2) + ' points, the last seat has ' + formatNumber(Number(last.limit), 2) + '.' : '';
            if (say) {
                // (a rail of points: the best on the left, like the places of the Jito pool)
                const at = v => Math.min(100, Math.max(0, 100 - Number(v)));
                out.next = '<div class="cv-pg-ladder is-points ' + (last.ok ? 'is-ok' : 'is-no') + '" style="--seats:' + at(last.limit).toFixed(2) + '%;--at:' + at(last.value).toFixed(2) + '%"><div class="cv-pg-rail" aria-hidden="true"><i></i></div>' +
                    '<div class="cv-pg-rail-text"><span>100</span><span class="seats">last seat ' + formatNumber(Number(last.limit), 2) + '</span><span>0</span></div></div><p>' + say + '</p>';
                if (!out.why && rec.state !== 'in') out.say = say;
            }
            const gap = r.live ? pgGap(r.now, plan) : 0;
            if (gap) {
                out.expect = { delta: gap, say: rec.label === 'Leaving' ? 'it lost its seat in epoch ' + rec.epoch + (out.why ? ': ' + out.why : '') : (rec.label === 'Joining' ? 'it has a seat since epoch ' + rec.epoch : ''),
                    why: (rec.label === 'Leaving' ? 'It lost its seat in epoch ' + rec.epoch + (out.why ? ': ' + out.why : '') : (rec.label === 'Joining' ? 'It has a seat since epoch ' + rec.epoch : 'The target of epoch ' + rec.epoch + ' is ' + pgSol(plan))) + '. The pool moves its stake step by step' };
                if (rec.label === 'Leaving') out.why = '';
            }
            return out;
        }
    };
    // The part of a program that asks for blocks of one's own: BAM and Harmonic
    // build the blocks elsewhere.
    const PG_BUILDERS = { AgaveBam: 'BAM', FireBam: 'BAM', FiredancerBam: 'BAM', HarmonicAgave: 'Harmonic', HarmonicFiredancer: 'Harmonic' };
    function pgBuilder(r, key) {
        const h = ((cvHow[r.key] || {}).parts || {})[key];
        return h && Array.isArray(h.not_clients) && h.not_clients.indexOf(r.client) >= 0 ? PG_BUILDERS[r.client] || r.client : '';
    }
    function pgClientWhy(r, key) {
        const builder = pgBuilder(r, key);
        return builder ? '. ' + escapeHtml(cvHow[r.key].parts[key].not_clients_since) + ', and this one runs ' + escapeHtml(builder) : '';
    }
    // A pool that publishes a target for every validator, in parts. A part of
    // the kind "chain" is what lies there above the target.
    function pgPlanCard(r, tone, when) {
        const rec = r.rec;
        const plan = rec.target || 0;
        const real = (rec.parts || []).filter(p => p.kind === 'chain').reduce((a, p) => a + p.lamports, 0);
        const out = { pill: [tone, rec.label], plan: plan > 0 || r.now >= 1e10 ? 'target ' + shortSol(lamportsToSol(plan)) : '', parts: pgParts(rec.parts, true), ahead: null, next: '', why: pgIssues(rec.issues) };
        const gap = r.live ? pgGap(r.now, plan + real) : 0;
        if (gap) {
            const turn = pgPlanTurn(r.prog.epochs);
            const cause = turn && (turn.is - turn.was) * gap > 0 ? turn : null;
            const part = cause && cause.part;
            out.expect = { delta: gap, say: cause && part ? pgLow(part.label) + (part.is > 0 ? ' went from ' + (part.was > 0 ? shortSol(lamportsToSol(part.was)) : '0') + ' to ' + shortSol(lamportsToSol(part.is)) : ' fell from ' + shortSol(lamportsToSol(part.was)) + ' to 0') + ' in epoch ' + cause.epoch + pgClientWhy(r, part.key)
                : (gap < 0 ? 'back to the target of epoch ' + rec.epoch : 'on its way to the target of epoch ' + rec.epoch),
                why: (cause ? 'In epoch ' + cause.epoch + ' its target went from ' + shortSol(lamportsToSol(cause.was)) + ' to ' + pgSol(cause.is) +
                (part ? ': ' + escapeHtml(pgLow(part.label)) + ' ' + (part.is > 0 ? 'from ' + (part.was > 0 ? shortSol(lamportsToSol(part.was)) : '0') + ' to ' + shortSol(lamportsToSol(part.is)) : 'fell from ' + shortSol(lamportsToSol(part.was)) + ' to 0' + pgClientWhy(r, part.key)) : '')
                : 'The target of epoch ' + rec.epoch + ' is ' + pgSol(plan)) + '. The pool moves its stake step by step' + when };
        }
        return out;
    }
    // How many rules keep a validator out.
    const pgShort = x => (x.r.rec.checks || []).filter(c => !c.ok).length || (x.r.rec.issues || []).length || 9;
    // What the stake of a staker is made of, by the record of its program in
    // that epoch: the parts of the target, then what is on its way or leaves.
    const pgShade = (group, n) => 'color-mix(in srgb, ' + landColor(group) + ' ' + [100, 66, 42, 26][Math.min(3, n)] + '%, var(--card-bg))';
    function cvPlanOf(m, group, E, now) {
        const slot = cvProgramsCache.get(m.vote);
        const key = slot && slot.programs ? PG_ORDER.find(k => slot.programs[k] && slot.programs[k].group === group) : null;
        if (!key) return null;
        const list = slot.programs[key].epochs || [];
        const last = list[list.length - 1];
        const rec = E === Number(latestEpochNumber) ? (last && last.epoch >= E - PG_LAG ? last : null) : list.find(x => x.epoch === E);
        if (!rec) return null;
        const parts = (rec.parts || []).filter(p => p.lamports >= 1e9 && p.key !== 'leaving').map((p, n) => ({ key: p.key, label: p.label, lamports: p.lamports, color: pgShade(group, n) }));
        const goal = Math.max(rec.target || 0, parts.reduce((a, p) => a + p.lamports, 0));
        const gap = pgGap(now, goal);
        if (!parts.length || (parts.length < 2 && !gap)) return null;
        if (gap) parts.push({ label: gap > 0 ? 'on its way' : 'leaves', lamports: Math.abs(gap), way: gap > 0 ? 'in' : 'out', color: gap > 0 ? '#2fae5b' : '#dc3545' });
        return { parts, goal, gap, epoch: rec.epoch, group, key };
    }
    // One bar: the parts of a target in the shades of its pool, what is still on its way lies hatched over their end, what leaves stands behind them.
    function planBarHtml(plan, cls) {
        const whole = Math.max(1, plan.gap < 0 ? plan.goal - plan.gap : plan.goal);
        return '<span class="' + (cls || 'cv-rm-bar') + '" aria-hidden="true">' + plan.parts.map(x => (x.way === 'in' ? '<i class="in" style="width:' + (x.lamports / whole * 100).toFixed(2) + '%"></i>'
            : '<i' + (x.way ? ' class="out"' : '') + ' style="flex-grow:' + Math.max(1, Math.round(x.lamports / whole * 1000)) + ';--c:' + x.color + '"></i>')).join('') + '</span>';
    }
    // (in a card the names are short: they stand in one line)
    const PLAN_SHORT = { 'Direct stake matching': 'Matching', 'Direct stake leaders': 'Leaders', 'Directed stake': 'Directed', 'Elite performance': 'Elite', 'Direct stake': 'Direct', 'Community Good': 'Community', 'Verified Validators': 'Verified', 'Chosen by holders': 'Chosen', 'Gauge votes and the equal part': 'Gauges', 'Won in the auction': 'Auction', 'Directed stake and snapshot providers': 'Directed' };
    const planPartsHtml = (plan, short) => '<div class="cv-ow is-plan">' + planBarHtml(plan, 'cv-ow-bar cv-rm-bar') + '<div class="cv-ow-keys">' + plan.parts.map(x => '<span' + (x.way ? ' class="is-' + x.way + '"' : '') + '>' + cvMark(plan.group, { sign: x.way ? (x.way === 'in' ? 'arrow-down' : 'arrow-up') : cvPartSign(plan.key, x.key), paint: '--c:' + x.color }) + '<small>' + escapeHtml(short ? PLAN_SHORT[x.label] || x.label : x.label) + '</small><b>' +
        (x.way ? (x.way === 'in' ? '+' : '-') : '') + cvTlShort(x.lamports) + '</b></span>').join('') + '</div></div>';
    // The programs that say something about a validator in an epoch.
    function cvProgramRows(m, E) {
        const slot = cvLoadPrograms(m.vote);
        if (!slot || !slot.programs) return [];
        const live = E === Number(latestEpochNumber);
        const entry = m.epochs.find(e => e.epoch === E);
        const row = live ? cvFindLiveRow(m.vote) : null;
        return PG_ORDER.map(key => {
            const prog = slot.programs[key];
            const list = prog && Array.isArray(prog.epochs) ? prog.epochs : [];
            const last = list[list.length - 1];
            const rec = live ? (last && last.epoch >= E - PG_LAG ? last : null) : list.find(x => x.epoch === E);
            if (!rec) return null;
            const g = entry && entry.groups.find(x => x.name === prog.group);
            const now = live ? (g ? g.active : 0) : (rec.actual || 0);
            const r = { key, prog, rec, live, now, moving: live && g ? (g.activating || 0) - (g.deactivating || 0) : 0, version: row && row.meta ? row.meta.version : null, client: row && row.meta ? row.meta.client : null, programs: slot.programs, testnet: live && key === 'sfdp' ? slot.testnet : null, offline: !!(row && row.meta && row.meta.delinquent) };
            const byRules = prog.basis === 'rules';
            const card = byRules ? pgRulesCard(r) : PG_CARDS[key](r);
            // No stake and none planned: one line with the reason instead of a card.
            // (a pool keeps 1 SOL with everybody it once staked with)
            const out = byRules ? !(rec.state === 'in' && (now >= 1e9 || r.moving > 0)) : (rec.state !== 'in' || (key !== 'sfdp' && !(rec.target > 0))) && !(now >= 1e10) && !card.expect && !card.ahead;
            return out && !card.why && !card.say ? null : { r, card, out, src: cvTlSource(prog.group) };
        }).filter(Boolean).sort((a, b) => Number(a.out) - Number(b.out) || (a.out ? Number(!!b.card.ask) - Number(!!a.card.ask) || pgShort(a) - pgShort(b) || rmTypical(b.r.key) - rmTypical(a.r.key) : (b.r.rec.state === 'in') - (a.r.rec.state === 'in') || b.r.now - a.r.now));
    }
    const pgOffer = key => (((cvOffers || {})[key] || {}).offers || [])[0] || null;
    // A program that publishes its rules only. ask = the validator meets every
    // rule that can be measured, so it may ask; it has no right to the stake.
    function pgRulesCard(r) {
        const rec = r.rec;
        const rules = (rec.checks || []).filter(c => !c.soft);
        const miss = (rec.issues || []).length;
        const label = String(rec.label || '');
        const out = { pill: [label === 'Leaving' ? 'bad' : (rec.state === 'in' ? 'good' : 'mute'), label], plan: '', next: '', ahead: null, say: escapeHtml(label), why: pgIssues(rec.issues) };
        if (rec.state === 'in') {
            const day = cvEpochWhen(rec.since);
            out.next = rec.since ? '<p>In the pool since ' + (rec.since > 820 ? '<b>epoch ' + rec.since + '</b>' + (day ? ', ' + new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(day) : '') : 'before July 2025') + '.</p>' : '';
            if (r.live && Math.abs(r.moving) >= 1e11) out.expect = { delta: r.moving, say: r.moving > 0 ? 'on its way, it counts from the next epoch on' : 'it leaves with the end of this epoch', why: (r.moving > 0 ? 'It is on its way and counts' : 'It is on its way out and leaves') + ' from epoch ' + (Number(latestEpochNumber) + 1) + ' on' };
        } else if (rules.length && label !== 'Left the pool') {
            const soft = (rec.checks || []).some(c => c.soft && !c.ok);
            out.ask = !miss && !soft && isValidHttpUrl(r.prog.apply);
            out.pill[1] = miss ? 'Misses ' + miss + ' of ' + rules.length + (rules.length === 1 ? ' rule' : ' rules') : (out.ask ? 'Can ask' : (soft ? 'Above its advice' : 'Meets its rules'));
        } else out.pill[1] = label.replace(/^For members .*$/, 'For members').replace(/^Meets the rules .*$/, 'Meets its rules');
        return out;
    }
    // What a program gives a validator as a rule, in lamports: the equal share, or what the one in the middle holds.
    const rmTypical = key => { const o = ((cvOffers || {})[key] || {}).offers || []; const x = PG_RULES.indexOf(key) >= 0 ? o[0] : key === 'jito' ? o.find(y => y.key === 'share') : key === 'sfdp' ? o.find(y => y.key === 'residual') : null; return (x && (x.each || x.middle)) || 0; };
    // ============================================================
    // THE ROADMAP (v3.28.0): one block of the page of a validator for all
    // programs. What comes and what would bring more as one way of terraces;
    // then every program as a tile that opens its past, the parts of its stake
    // with the ways to them, its rules and a calculator.
    // ============================================================
    let cvRm = { vote: '', open: '', more: false, part: '', step: null, path: null };     // the program that is open, whether the ones without stake here are unfolded, the part of it and the step of the way that are told
    const RM_ANY = 4e15;                    // no date: at the end of the list
    const rmAt = at => { const d = cvEpochWhen(at); return d ? d.getTime() : 9e14 + at; };
    const rmTitle = title => String(title || '').replace(/ (Delegation (Program|Pool)|Stake ?Pool|Performance Pool|Staked SOL|Stake|Pool)$/i, '').replace(/^Vault$/, 'The Vault');
    const rmFirst = s => s.charAt(0).toUpperCase() + s.slice(1);
    // The moments of one program: { at, epoch, day, tone, title, text, sol, now };
    // cond = the stake that goes when nothing is done, kind = the rule it is about.
    function rmMoments({ r, card, src }) {
        const out = [];
        if (!r.live) return out;
        const rec = r.rec;
        const gives = r.now > 1e11 && rec.target > 0;
        const push = o => out.push({ key: r.key, src, at: 0, epoch: 0, day: '', tone: 'ok', text: '', sol: 0, now: r.now, ...o });
        let lost = false;
        if (r.key === 'sfdp') {
            if (r.offline) push({ tone: 'no', day: 'Now', title: 'It is offline', text: 'The program counts the blocks that are skipped within five epochs.' });
            const v = r.version ? cvVersionAhead(r.version) : null;
            if (v && !(v.ok && v.now)) {
                const rule = v.min ? v.client + ' ' + v.min : 'another client than ' + v.client;
                const days = v.now ? 0 : (rmAt(v.epoch) - Date.now()) / 864e5;
                lost = !v.ok && gives;
                push({ at: v.now ? 1 : rmAt(v.epoch), epoch: v.now ? 0 : v.epoch, day: v.now ? 'Now' : '', tone: v.ok ? 'ok' : (days > 3 ? 'soon' : 'no'),
                    title: v.ok ? rmFirst(rule) + (v.min ? ' or newer' : '') : (v.min ? 'Update to ' : 'Change to ') + rule,
                    text: v.ok ? 'The Foundation asks for it from epoch ' + v.epoch + ' on. This validator runs ' + v.version + '.'
                        : 'It runs ' + v.version + '. ' + (v.now ? 'Below the minimum the program gives nothing, the stake comes back after the update.' : 'From epoch ' + v.epoch + ' on the program gives nothing below the minimum.'),
                    sol: lost ? -r.now : 0, cond: true, kind: v.ok ? '' : 'version' });
            }
            const tn = pgTestnet(r.testnet);
            if (tn && !tn.ok) {
                const o = tn.outlook;
                push({ at: o.before && o.before.ts ? o.before.ts * 1000 : 1, day: o.before && o.before.ts ? pgDay(o.before.ts) : 'Now', tone: tn.calm ? 'soon' : 'no', title: tn.level === 'risk' ? 'Update the testnet node' : 'More good epochs on testnet',
                    text: tn.say, sol: gives && !tn.calm && !lost ? -r.now : 0, cond: true, kind: 'testnet' });
                lost = lost || (gives && !tn.calm);
            }
            (Array.isArray(rec.coming) ? rec.coming : []).filter(c => c && c.from).forEach(c => {
                const [what, now] = pgComing(rec, c);
                push({ at: Date.parse(c.from + 'T12:00:00Z'), day: new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(c.from + 'T12:00:00Z')), tone: 'soon', title: rmFirst(what),
                    text: 'The Foundation counts it from then on. ' + now + '.' + pgMetricsHint(r, c) });
            });
        }
        if (r.key === 'jito' && rec.ahead) {
            const a = rec.ahead;
            const seat = rec.state === 'in';
            const epoch = a.epoch || (Math.floor(rec.epoch / 10) + 1) * 10;
            const ok = a.place > 0 && a.place <= a.seats;
            const short = a.place - a.seats;
            if (a.place || seat) push({ at: rmAt(epoch + 0.5), epoch, tone: ok ? 'ok' : (seat ? 'no' : 'mute'), title: 'Selection for ' + (a.seats || 250) + ' seats',
                text: a.place ? 'Place ' + a.place + ' of ' + a.of + ' by the data of epoch ' + rec.epoch + ': ' + (ok ? (seat ? 'it keeps its seat' : 'it gets a seat') : short + (short === 1 ? ' place' : ' places') + ' short of a seat') + '.'
                    : 'By the data of epoch ' + rec.epoch + ' it does not pass: ' + pgIssues(a.issues && a.issues.length ? a.issues : rec.issues) + '.',
                sol: card.expect ? card.expect.delta : 0 });
        } else if (card.expect && !card.expect.cond && !lost) {
            const d = card.expect.delta;
            // (a loss of a few percent is no alarm)
            push({ at: 2, day: 'Next epochs', tone: d < 0 ? (-d > 0.05 * r.now ? 'no' : 'mute') : 'ok', title: rmTitle(src.title), text: rmFirst(card.expect.say || 'on its way to the target of epoch ' + rec.epoch) + '.', sol: d });
        }
        return out;
    }
    // What a program would give for one change or two: `reach` in the file of
    // the validator, with everybody else as they are. net = what its stake
    // brings an epoch less what it costs, where it has a price.
    function rmReach(m, E) {
        const slot = cvLoadPrograms(m.vote);
        const list = (E === Number(latestEpochNumber) && slot && slot.reach ? slot.reach : []).filter(x => x.epoch >= E - PG_LAG);
        const worth = x => !(typeof x.net === 'number' && x.net <= 0.005);
        return list.map(x => ({ ...x, worth: worth(x) })).sort((a, b) => Number(b.worth) - Number(a.worth) || b.lamports - a.lamports);
    }
    const rmSol = l => cvTlShort(l).replace(/\.0(?=[MK])/, '') + ' SOL';
    // (the last sentence of `text`, what the stake brings the validator itself and what it costs, in fewer words)
    const rmShort = s => s.replace(/ To the validator itself this stake is worth about ([\d.,]+) SOL an epoch.*$/, (all, n) => (Number(n) >= 0.01 ? ' For the validator that is about ' + n + ' SOL an epoch.' : ''))
        .replace(/, for ([\d.,]+) SOL an epoch\.( The Foundation would add [\d,]+ SOL to match it\.)? It would bring the validator about ([\d.,]+) SOL an epoch.*$/, (all, cost, more, brings) => '.' + (more || '') + ' It costs ' + cost + ' SOL an epoch and brings the validator about ' + (Math.abs(brings - cost) < 0.005 ? 'as much' : brings) + '.');
    // (what is asked for, in the few words that fit under a step)
    const RM_NEEDS = { bond: n => 'a bond of ' + pgNum(n.limit) + ' SOL', bid: () => 'a bid', bam: n => 'BAM in ' + n.limit + ' of 10 epochs', mev_commission: n => 'MEV commission ' + n.limit + '%', commission: n => 'commission ' + n.limit + '%', directed: n => formatNumber(n.limit, 0) + ' SOL directed to it', version: n => 'client ' + n.limit };
    const rmNeeds = list => (list.length ? rmFirst(list.map(n => (RM_NEEDS[n.key] && n.limit !== undefined && n.limit !== null ? RM_NEEDS[n.key](n) : pgLow(String(n.label || n.key).split(',')[0]))).join(', ')) : 'Nothing to change');
    function rmChances(m, E) {
        const row = cvFindLiveRow(m.vote);
        const runs = row && row.meta ? row.meta.version : null;
        const list = rmReach(m, E).map(x => {
            const s = cvTlSource(x.group);
            const one = x.needs.length === 1 ? x.needs[0] : null;
            if (one && one.key === 'version' && runs && one.limit && !cvVersionBelow(runs, String(one.limit)) && one.value && cvVersionBelow(String(one.value), String(one.limit))) return { key: x.program, src: s, at: 2, day: 'Next epochs', tone: 'ok', title: 'Runs ' + runs + ' now', sol: 0, word: 'done',
                text: 'By the data of epoch ' + x.epoch + ' it ran ' + one.value + ', and ' + rmTitle(s.title).replace(/^Solana Foundation$/, 'the Foundation') + ' asks for ' + one.limit + '. The new version counts from the next epoch of the program on.' };
            const at = x.text.indexOf(': ');
            const keeps = Math.min(x.lamports, Math.max(0, x.keeps || 0));
            return { key: x.program, src: s && s.title ? s : { title: x.name, group: x.group, def: {} }, at: RM_ANY + (x.worth ? 0 : 2), day: 'Any time', tone: x.worth ? 'more' : 'mute', title: at > 0 ? x.text.slice(0, at) : x.text,
                text: at > 0 ? rmShort(rmFirst(x.text.slice(at + 2))) + (keeps >= 1e11 ? ' ' + rmSol(keeps) + ' of it lie here today and would stay.' : '') : '', sol: x.lamports, keeps, ahead: true, kind: one ? one.key : '', short: rmNeeds(x.needs) };
        });
        // The best way for a staker, when it brings more than his own SOL.
        const slot = cvProgramsCache.get(m.vote);
        if (cvOffers && m.isActive && slot && slot.programs) {
            const w = caWays(caState(m), 1000).filter(y => !y.need && y.pool >= 1 && PG_ORDER.indexOf(y.key) >= 0)[0];
            if (w) list.push({ key: w.key, src: cvTlSource(w.group), at: RM_ANY + 1, day: 'Any time', tone: 'more', title: 'Stakers who come through ' + rmTitle(cvTlSource(w.group).title), short: 'Stakers through ' + rmTitle(cvTlSource(w.group).title), sol: 0, word: 'x' + formatNumber(w.sum / 1000, 1),
                text: '1,000 SOL of a staker become ' + formatNumber(w.sum, 0) + ': the pool adds ' + formatNumber(w.pool, 0) + (w.found >= 1 ? ', the Foundation ' + formatNumber(w.found, 0) : '') + '.' });
        }
        return list;
    }
    // Programs whose measured rules it all meets: it may ask there, the team decides. No amount, because nobody has promised one.
    function rmAsks(rows) {
        const asks = rows.filter(x => x.out && x.card.ask);
        if (!asks.length) return [];
        const names = asks.map(x => rmTitle(x.src.title));
        return [{ key: asks.length === 1 ? asks[0].r.key : 'more', src: asks[0].src, at: RM_ANY + 1.5, day: 'Any time', tone: 'more', sol: 0, word: 'can ask', title: 'Ask at ' + (asks.length === 1 ? names[0] : asks.length + ' more programs'),
            text: (asks.length === 1 ? 'It meets every rule there' : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] + ': it meets every rule') + ' that can be measured, the team decides.' }];
    }
    // ---------- the way ahead (v3.35.0) ----------
    // The stake of now is land. Every step that is known stands on a terrace of its
    // own: what the programs make of it by their rules and dates, what goes when
    // nothing is done in time, and what this validator can add. The words of one
    // step at a time stand under it.
    function rmPathSteps(list, total) {
        const adds = i => i.ahead && i.sol > 0 && i.tone !== 'mute';
        const sure = i => !i.ahead && !i.cond && i.sol !== 0;
        const dated = list.filter(i => !adds(i) && i.at < RM_ANY), more = list.filter(adds), other = list.filter(i => !adds(i) && i.at >= RM_ANY);
        let land = total;
        const steps = [{ flag: 'now', label: 'Now', to: total, land: total }];
        dated.forEach(i => {
            const from = land;
            if (sure(i)) land = Math.max(0, land + i.sol);
            steps.push({ i, kind: sure(i) ? (i.sol < 0 ? 'down' : 'up') : i.sol < 0 ? 'risk' : i.tone === 'ok' ? 'ok' : i.tone === 'mute' ? 'mute' : 'task', from, to: land, land });
        });
        if (dated.some(sure)) steps.push({ flag: 'expected', label: 'Expected', to: land, land });
        let top = land;
        more.forEach(i => { const from = top; top += i.sol - Math.min(i.sol, i.keeps || 0); steps.push({ i, kind: 'add', from, to: top, land }); });
        other.forEach(i => steps.push({ i, kind: i.tone === 'mute' ? 'mute' : 'more', from: top, to: top, land }));
        if (more.length) steps.push({ flag: 'possible', label: 'Within reach', to: top, land });
        return steps;
    }
    const rmPathAmount = s => (s.i.sol ? (s.i.sol > 0 ? '+' : '-') + rmSol(Math.abs(s.i.sol)).replace(' SOL', '') : s.i.word || '');
    const RM_PATH_SIGNS = { ok: 'fa-check', task: 'fa-clock', risk: 'fa-exclamation', mute: 'fa-minus' };
    function rmPathDraw() {
        const box = document.getElementById('cv-rm-path');
        const P = cvRm.path;
        if (!box || !P || !box.clientWidth) return;
        const W = box.clientWidth;
        const { steps } = P;
        box.__cvW = W;
        const least = s => (s.flag ? (W < 600 ? 88 : 112) : (W < 600 ? 92 : 108));
        const grow = Math.min(90, Math.max(0, W - steps.reduce((a, s) => a + least(s), 0)) / steps.length);
        let x = 0;
        steps.forEach(s => { s.w = least(s) + grow; s.x = x; x += s.w; });
        const full = Math.max(W, Math.round(x));
        const H = 208, TOP = 86, BASE = 30;
        const levels = steps.flatMap(s => [s.to, s.land].concat(s.kind === 'risk' ? Math.max(0, s.to + s.i.sol) : []));
        const hi = Math.max(...levels), lo = Math.min(...levels);
        // (a small change stays a small step)
        const span = Math.max(hi - lo, hi * 0.16, 1);
        const Y = v => H - BASE - (v - lo) / span * (H - TOP - BASE) - (hi - lo < span ? (1 - (hi - lo) / span) * 24 : 0);
        const r = n => n.toFixed(1);
        const walk = (from, of, end) => {
            let y = Y(of(from[0])), d = r(from[0].x) + ',' + r(y);
            from.slice(1).forEach(s => { const to = Y(of(s)); if (Math.abs(to - y) > 0.4) { d += 'L' + r(s.x - 8) + ',' + r(y) + 'C' + r(s.x) + ',' + r(y) + ' ' + r(s.x) + ',' + r(to) + ' ' + r(s.x + 8) + ',' + r(to); y = to; } });
            return d + 'L' + r(end) + ',' + r(y);
        };
        const land = walk(steps, s => s.land, full);
        const first = steps.findIndex(s => s.kind === 'add');
        const reach = first < 0 ? '' : walk(steps.slice(first), s => s.to, full);
        const piece = (s, a, b, cls) => { const y = Y(Math.max(a, b)), h = Y(Math.min(a, b)) - y; return h < 1 ? '' : '<rect class="' + cls + '" x="' + r(s.x + 8) + '" y="' + r(y) + '" width="' + r(s.w - 8) + '" height="' + r(h) + '" rx="3"/>'; };
        const svg = '<svg width="' + full + '" height="' + H + '" aria-hidden="true"><defs><pattern id="cv-path-aim" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="3" height="7"/></pattern>' +
            '<pattern id="cv-path-gone" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="3.500" height="7"/></pattern></defs>' +
            (reach ? '<path class="reach" d="M' + r(steps[first].x) + ',' + r(Y(steps[first].land)) + 'L' + reach + 'V' + r(Y(steps[steps.length - 1].land)) + 'z"/><path class="reach-top" d="M' + reach + '"/>' : '') +
            '<path class="land" d="M0,' + H + 'L' + land + 'V' + H + 'z"/><path class="skin" d="M' + land + '"/>' +
            steps.map(s => (s.kind === 'down' ? piece(s, s.from, s.to, 'gone') : s.kind === 'up' ? piece(s, s.from, s.to, 'came') : s.kind === 'risk' ? piece(s, s.land, Math.max(0, s.land + s.i.sol), 'gone') : s.kind === 'add' ? piece(s, s.from, s.to, 'plus') : '')).join('') + '</svg>';
        const at = s => 'left:' + r(s.x) + 'px;width:' + r(s.w) + 'px;--g:' + r(H - Y(Math.max(s.to, s.land, s.kind === 'down' ? s.from : 0))) + 'px';
        const scroll = box.firstElementChild ? box.firstElementChild.scrollLeft : 0;
        box.innerHTML = '<div class="cv-path-track"><div class="cv-path-in" style="width:' + full + 'px;--h:' + H + 'px" data-season="' + P.season + '">' + svg + steps.map((s, n) => {
            if (s.flag) return '<span class="cv-path-flag is-' + s.flag + '" style="' + at(s) + '"><i class="fas fa-flag" aria-hidden="true"></i><span><small>' + s.label + '</small><b>' + rmSol(s.to).replace(' SOL', '') + '</b></span></span>';
            const amount = rmPathAmount(s), sign = RM_PATH_SIGNS[s.kind];
            return '<button type="button" class="cv-path-step is-' + s.kind + '" data-path="' + n + '" aria-pressed="' + (cvRm.step === n) + '" style="' + at(s) + '"><span class="n">' + (sign ? '<i class="fas ' + sign + '" aria-hidden="true"></i>' : '') + amount + '</span>' + cvSourceLogoMini(s.i.src, 96) +
                '<span class="cap"><small>' + escapeHtml(s.i.day || cvTlDay(s.i.at)) + '</small><b>' + escapeHtml(s.i.short || s.i.title) + '</b></span></button>';
        }).join('') + '</div></div>';
        const track = box.firstElementChild;
        track.scrollLeft = scroll;
        track.classList.toggle('is-long', full > W + 1);
        rmPathShow();
    }
    // (the chosen step comes into sight inside of its track, the page stays where it is)
    function rmPathShow() {
        const track = document.querySelector('#cv-rm-path .cv-path-track');
        const s = cvRm.path && cvRm.path.steps[cvRm.step];
        if (!track || !s || track.scrollWidth <= track.clientWidth + 1) return;
        if (s.x < track.scrollLeft + 20 || s.x + s.w > track.scrollLeft + track.clientWidth - 20) track.scrollLeft = Math.max(0, s.x - (track.clientWidth - s.w) / 2);
    }
    function rmPathSay() {
        const box = document.getElementById('cv-rm-say');
        const P = cvRm.path;
        const s = P && P.steps[cvRm.step];
        if (!box) return;
        if (!s || !s.i) { box.innerHTML = ''; return; }
        const i = s.i;
        const tour = P.steps.map((x, n) => (x.i ? n : -1)).filter(n => n >= 0);
        const at = tour.indexOf(cvRm.step);
        const day = i.day || cvTlDay(i.at);
        const to = i.cond && i.sol < 0 ? 'at stake' : i.sol && !i.ahead ? cvTlShort(i.now) + ' <i class="fas fa-arrow-right" aria-hidden="true"></i> ' + cvTlShort(Math.max(0, i.now + i.sol)) : '';
        const amount = rmPathAmount(s);
        box.innerHTML = '<div class="cv-path-say is-' + s.kind + '">' + cvSourceLogoMini(i.src, 96) + '<div class="t"><h4>' + escapeHtml(i.title) + '</h4><small>' + escapeHtml(day) + (i.epoch ? ', epoch ' + i.epoch : '') + '</small><p>' + escapeHtml(i.text) + '</p></div>' +
            '<div class="n">' + (amount ? '<b>' + amount + (i.sol ? '<small> SOL</small>' : '') + '</b>' : '') + (to ? '<span>' + to + '</span>' : '') +
            '<button type="button" data-pg-go="' + escapeHtml(i.key) + '">' + (i.key === 'more' ? 'See them' : escapeHtml(rmTitle(i.src.title))) + '<i class="fas fa-chevron-down" aria-hidden="true"></i></button></div>' +
            (tour.length > 1 ? '<div class="go" role="group" aria-label="The steps one by one"><button type="button" data-path-go="-1"' + (at ? '' : ' disabled') + ' aria-label="The step before"><i class="fas fa-chevron-left" aria-hidden="true"></i></button><span>' + (at + 1) + ' of ' + tour.length + '</span><button type="button" data-path-go="1"' + (at < tour.length - 1 ? '' : ' disabled') + ' aria-label="The next step"><i class="fas fa-chevron-right" aria-hidden="true"></i></button></div>' : '') + '</div>';
    }
    function rmPathPick(n) {
        if (!cvRm.path || !cvRm.path.steps[n] || !cvRm.path.steps[n].i) return;
        cvRm.step = n;
        document.querySelectorAll('#cv-rm-path [data-path]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.getAttribute('data-path')) === n)));
        rmPathSay();
        rmPathShow();
    }
    // What is told first: what may be lost, then what is to be done, then what can be added.
    const rmPathFirst = steps => ['risk', 'task', 'down', 'add', 'more', 'up', 'mute', 'ok'].map(k => steps.findIndex(s => s.kind === k)).find(n => n >= 0);
    // The bar of a tile: a program without parts, or with one, is one piece.
    function rmBarHtml(m, E, r) {
        const plan = cvPlanOf(m, r.prog.group, E, r.now);
        if (plan) return planBarHtml(plan);
        const goal = Math.max(r.now, r.rec.target || 0);
        return goal >= 1e10 ? planBarHtml({ goal, gap: 0, parts: [{ lamports: goal, color: landColor(r.prog.group) }] }) : '';
    }
    function rmTileHtml({ r, card, out, src }, m, E) {
        const open = cvRm.open === r.key;
        const goal = card.expect && !card.expect.cond ? Math.max(0, r.now + card.expect.delta) : null;
        const tone = card.ask ? 'ask' : card.pill[0] === 'good' ? 'ok' : (card.pill[0] === 'bad' ? 'no' : 'mute');
        const gives = out ? rmTypical(r.key) : 0;
        return '<button type="button" class="cv-rm-tile is-' + tone + (out ? ' is-out' : '') + (open ? ' is-open' : '') + '" data-rm="' + r.key + '" aria-expanded="' + open + '">' + cvSourceLogoMini(src, 96) +
            '<span class="t"><b>' + escapeHtml(rmTitle(src.title)) + '</b><small>' + escapeHtml(pgLabel(card.pill[1])) + '</small></span>' +
            '<span class="n">' + (out ? (gives >= 1e9 ? '<b>~' + cvTlShort(gives) + '</b><small>typical</small>' : '') : '<b>' + (r.now >= 1e8 ? cvTlShort(r.now) : '0') + '</b>') + (goal === null || out ? '' : '<small class="' + (goal < r.now ? 'cv-vd-neg' : 'cv-vd-pos') + '"><i class="fas fa-arrow-right" aria-hidden="true"></i>' + cvTlShort(goal) + '</small>') + '</span>' +
            '<i class="fas fa-chevron-down" aria-hidden="true"></i>' + (out ? '' : rmBarHtml(m, E, r)) + '</button>';
    }
    // ---------- a program that is open (v3.35.0) ----------
    // Its past as one line over the whole width, then the parts of its stake side by
    // side (what lies here, beside the average of all) with the words of the chosen
    // one under them, then the rules with their limits.
    const rmPartsOf = r => Object.keys((cvHow[r.key] || {}).parts || {}).filter(key => key !== 'leaving' || (r.rec.parts || []).some(p => p.key === key && p.lamports > 0));
    const rmPartHas = (r, key) => ((r.rec.parts || []).find(p => p.key === key) || {}).lamports || 0;
    // (first the part that this validator could still get)
    const rmPartNow = r => { const keys = rmPartsOf(r); return keys.includes(cvRm.part) ? cvRm.part : keys.find(k => !rmPartHas(r, k) && cvHow[r.key].parts[k].how) || keys.slice().sort((a, b) => rmPartHas(r, b) - rmPartHas(r, a))[0]; };
    function rmPartCards(r) {
        const how = cvHow[r.key];
        const keys = rmPartsOf(r);
        if (!keys.length) return '';
        const group = r.prog.group;
        const order = Object.keys(RK_NAMES[group] || how.parts);
        const told = (r.rec.parts || []).length || r.now >= 1e10;
        const now = rmPartNow(r);
        const cards = keys.map(key => {
            const got = rmPartHas(r, key);
            return '<button type="button" class="cv-part' + (got > 0 ? ' is-have' : '') + '" data-part="' + escapeHtml(key) + '" aria-pressed="' + (key === now) + '">' + cvMark(group, { sign: cvPartSign(r.key, key), cls: 'p' + (Math.max(0, order.indexOf(key)) % 4) }) + '<span class="t"><b>' + escapeHtml(how.parts[key].label) + '</b>' +
                (told ? '<em>' + (got > 0 ? pgSol(got) : 'none here now') + '</em>' : '') + '</span><span class="all" data-part-all="' + r.key + '|' + escapeHtml(key) + '|' + got + '"></span></button>';
        }).join('');
        return '<section class="cv-parts"><h5>' + (keys.length > 1 ? 'What its stake is for' : 'How to get it') + '</h5>' + (how.first ? '<p class="first"><i class="fas fa-key" aria-hidden="true"></i><span>' + escapeHtml(how.first) + '</span></p>' : '') +
            '<div class="cv-part-row" role="group" aria-label="The parts of its stake">' + cards + '</div><div class="cv-part-say" id="cv-part-say" aria-live="polite">' + rmPartSay(r, now) + '</div></section>';
    }
    // What the chosen part is for, how to get it, and what is to know about this validator.
    function rmPartSay(r, key) {
        const h = cvHow[r.key].parts[key];
        const got = rmPartHas(r, key);
        const line = (icon, words, cls) => '<p' + (cls ? ' class="' + cls + '"' : '') + '><i class="fas ' + icon + '" aria-hidden="true"></i><span>' + words + '</span></p>';
        const notes = [];
        // Matching stake: how much more the stake of others would bring.
        if (r.live && h.ratio && h.cap) {
            const room = h.cap * 1e9 - got;
            if (got > 0 && room > 1e12) notes.push(line('fa-arrow-up-right-dots', '<b>' + pgSol(room / h.ratio) + '</b> more from others would bring <b>' + pgSol(room) + '</b> more.', 'is-note'));
            else if (got > 0) notes.push(line('fa-check', 'This validator has the whole amount.', 'is-note'));
        }
        const builder = r.live ? pgBuilder(r, key) : '';
        if (builder) {
            const jito = r.programs && r.programs.jito && r.programs.jito.epochs ? r.programs.jito.epochs[r.programs.jito.epochs.length - 1] : null;
            notes.push(line('fa-exclamation', 'This validator runs ' + escapeHtml(builder) + ', which builds the blocks for it.' + (builder === 'BAM' && jito && jito.state === 'in' && jito.target > 0
                ? ' The Jito pool asks for BAM: without it the seat there would go, ' + pgSol(jito.target) + ' today.' : ''), 'is-note is-no'));
        }
        return line('fa-layer-group', escapeHtml(h.what)) + (h.how ? line('fa-seedling', escapeHtml(h.how) + (isValidHttpUrl(h.link) ? ' <a href="' + escapeHtml(h.link) + '" target="_blank" rel="noopener noreferrer">More about it<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>' : '')) : '') + notes.join('');
    }
    // How a part lies with everybody: the average of its validators in the last epoch of the file.
    function rmPartAll(el) {
        const [key, part, got] = (el.getAttribute('data-part-all') || '').split('|');
        if (!Object.values(PW_FILES).includes(key) || el.innerHTML) return;
        cvPartsFile(key).then(d => {
            const p = d && d.parts.find(x => x.key === part);
            const j = d ? d.epochs.length - 1 : -1;
            if (!p || !(p.lamports[j] > 0) || !(p.validators[j] > 0)) return;
            const mean = p.lamports[j] / p.validators[j];
            const top = Math.max(Number(got), mean) * 1.12;
            el.innerHTML = '<span class="bar" aria-hidden="true"><i style="width:' + (Number(got) / top * 100).toFixed(1) + '%"></i><u style="left:' + (mean / top * 100).toFixed(1) + '%"></u></span><small>' + formatNumber(p.validators[j], 0) + (p.validators[j] === 1 ? ' validator, ' : ' validators, ') + pgSol(mean) + (p.validators[j] === 1 ? '' : ' on average') + '</small>';
        });
    }
    // The rules with what is measured: a line shows how near the limit is.
    function rmChecksHtml(checks, words) {
        if (!checks.length) return '';
        const must = checks.filter(c => !c.soft);
        return '<section class="cv-rules"><h5>' + words + '<span>' + pgDots(must) + pgMet(must) + '</span></h5><ul>' + checks.slice().sort((a, b) => Number(a.ok) - Number(b.ok) || Number(pgNear(b)) - Number(pgNear(a))).map(c => {
            const near = c.ok ? pgNear(c) : c.soft;
            const part = c.unit !== 'yes' && c.unit !== 'version' && Number(c.limit) > 0 && c.value !== null && c.value !== undefined ? Math.max(0, Math.min(1, Number(c.value) / Number(c.limit))) : null;
            return '<li class="' + (near ? 'near' : c.ok ? 'ok' : 'no') + '">' + pgMark(c.ok) + '<span>' + escapeHtml(c.label) + (c.ok && near ? '<em>close to the limit</em>' : '') + '</span><b>' + pgCheckNum(c.value, c.unit) + '</b><small>' +
                (c.unit === 'yes' ? 'asked for' : (c.soft ? 'better ' : '') + (c.rule === 'min' ? 'min ' : 'max ') + pgCheckNum(c.limit, c.unit)) + '</small>' + (part === null ? '' : '<u aria-hidden="true"><i style="width:' + (part * 100).toFixed(0) + '%"></i></u>') + '</li>';
        }).join('') + '</ul></section>';
    }
    function rmPanelHtml(x, m, E) {
        const { r, card, src } = x;
        const rules = r.prog.basis === 'rules';
        const o = rules ? pgOffer(r.key) : null;
        const others = o && o.could_ask > 1 ? formatNumber(o.could_ask - 1, 0) + ' others outside of it' : '';
        const why = card.expect ? '' : rules && card.ask ? '<p class="cv-pg-why is-ask">It meets every rule here that can be measured, so it can ask for stake' + (others ? ', like ' + others : '') + '. The team decides.</p>'
            : card.why ? '<p class="cv-pg-why">' + escapeHtml(rmFirst(card.why)) + '</p>' : (card.say && !card.next && !rules ? '<p>' + card.say + '</p>' : '');
        const facts = [card.expect ? pgExpectHtml(card.expect) : '', why, card.next ? '<div class="cv-pg-next">' + card.next + '</div>' : '', rules ? '' : card.places || '', !rules && card.move ? '<p class="cv-pg-move">' + card.move + '</p>' : '', rmWorthHtml(r, m)].filter(Boolean);
        const how = cvHow[r.key] || {};
        const link = (url, words) => (isValidHttpUrl(url) ? '<a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + words + '<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>' : '');
        const read = /^\d{4}-\d\d-\d\d$/.test(how.checked || '') && !rules ? '<small>read on ' + new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(how.checked + 'T00:00:00Z')) + '</small>' : '';
        const links = rules ? (r.prog.apply ? link(r.prog.apply, r.rec.state !== 'in' ? 'Where to ask' : 'The rules in their words') : '') + (r.prog.source !== r.prog.apply ? link(r.prog.source, 'The rules in their words') : '') : link(how.link, 'The rules in their words') + read;
        const calc = !rules && r.live ? rmCalcHtml(r.key, m) : '';
        return '<section class="cv-rm-panel" data-pg="' + r.key + '" aria-label="' + escapeHtml(src.title) + '">' + pgStrip(r.prog.timeline) + (facts.length ? '<div class="cv-rm-facts">' + facts.map(f => '<div>' + f + '</div>').join('') + '</div>' : '') +
            (rules ? (o && o.how ? '<section class="cv-parts"><h5>How it chooses</h5><p>' + escapeHtml(o.how) + '</p>' + (Array.isArray(o.asks_too) && o.asks_too.length && r.prog.apply ? '<ul class="cv-rm-asks" aria-label="What else it asks for">' + o.asks_too.map(a => '<li>' + escapeHtml(a) + '</li>').join('') + '</ul>' : '') + '</section>' : '') : rmPartCards(r)) +
            rmChecksHtml(r.rec.checks || [], rules ? 'Rules that can be measured' : 'The rules') + (calc ? '<div class="cv-rm-side">' + calc + '</div>' : '') +
            '<footer><a class="cv-pg-to" data-cv-nav href="' + escapeHtml(poolHref(r.prog.group, E, m.vote)) + '">' + escapeHtml(src.title) + ', its validators and its timeline</a>' + links + '</footer></section>';
    }
    // What the stake of a program is worth to the validator itself: its blocks and its commissions, by the averages of the network.
    function rmWorthHtml(r, m) {
        const row = r.live && cvIncome ? cvFindLiveRow(m.vote) : null;
        const bps = row ? metaCommissionBps(row.meta) : null;
        const n = lamportsToSol(r.now) / (cvIncome ? cvIncome.per : 1);
        if (bps === null || n < 0.1) return '';
        const blocks = n * cvIncome.block;
        const own = n * (cvIncome.inflation * bps + (cvIncome.mev || 0) * (metaMevInfo(row.meta, null).bps || 0)) / 1e4;
        const pays = r.key === 'marinade' && r.rec.pays > 0 ? r.rec.pays * lamportsToSol(r.now) / 1000 : 0;
        return '<p class="cv-rm-worth"><i class="fas fa-coins" aria-hidden="true"></i><span>To the validator this stake is worth about <b>' + pgNum(blocks + own) + ' SOL</b> an epoch' + (own >= 0.005 ? ': ' + pgNum(blocks) + ' from blocks and ' + pgNum(own) + ' from its commission' : ', from its blocks') +
            (pays >= 0.005 ? '. The auction takes ' + pgNum(pays) + ' of it' : '') + '.<small>By the averages of the network in epoch ' + cvIncome.epoch + '.</small></span></p>';
    }
    // ---------- the calculators inside a program ----------
    // What a new staker brings through this program, and for The Vault the
    // choice between its largest part and the seat in the pool of Jito.
    const RM_WAYS = { sfdp: 'native', jpool: 'jpool', vault: 'vault', blaze: 'blaze' };
    const RM_THROUGH = { native: 'from a wallet', jpool: 'through JPool', vault: 'through The Vault', blaze: 'through BlazeStake' };
    function rmWayHtml(key, m) {
        const x = Math.max(1, Math.min(1e6, Number(cvCa.sol) || 1));
        const st = caState(m);
        const w = caWays(st, x).find(y => y.key === key);
        if (!w) return '';
        const bit = (cls, n) => (n >= 0.5 ? '<i class="' + cls + '" style="flex-grow:' + Math.max(1, Math.round(n / w.sum * 1000)) + '"></i>' : '');
        const said = [['p0', w.own, 'of the staker'], ['p1', w.pool, 'the pool adds'], ['p3', w.found, 'the Foundation adds']].filter((r, i) => !i || r[1] >= 0.5);
        return '<div class="n"><b>' + formatNumber(w.sum, 0) + ' SOL</b><span>x' + formatNumber(w.sum / x, w.sum / x < 10 ? 1 : 0) + '</span></div><div class="bar" aria-hidden="true">' + bit('p0', w.own) + bit('p1', w.pool) + bit('p3', w.found) + '</div>' +
            '<p class="parts">' + said.map(r => '<span><i class="' + r[0] + '" aria-hidden="true"></i><b>' + caSol(r[1]) + '</b> ' + r[2] + '</span>').join('') + '</p>' +
            (w.need ? '<p>It asks for ' + escapeHtml(w.need) + '.</p>' : '') +
            (w.note ? '<p>' + escapeHtml(w.note) + (w.step ? ' <button type="button" class="cv-vd-linkbtn" data-ca-set="' + w.step + '">Try ' + caSol(w.step) + '</button>' : '') + '</p>' : '') +
            (st.sfdp ? '' : '<p>The Foundation adds nothing here: the validator gets no stake from its program now.</p>');
    }
    function rmCalcHtml(key, m) {
        const way = RM_WAYS[key];
        if (!way || !cvOffers || !cvHow.ways || !m.isActive) return '';
        const result = rmWayHtml(way, m);
        if (!result) return '';
        const T = cvHow.ways[way] || {};
        const link = isValidHttpUrl(T.link) ? ' <a href="' + escapeHtml(T.link) + '" target="_blank" rel="noopener noreferrer">More about it<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>' : '';
        return '<div class="cv-ca cv-rm-calc" data-way="' + way + '"><h5>A staker brings <label><input type="number" id="cv-ca-sol" min="1" max="1000000" step="1" inputmode="numeric" value="' + cvCa.sol + '" aria-label="SOL of the staker"> SOL</label> ' + RM_THROUGH[way] + '</h5>' +
            '<div class="cv-rm-out">' + result + '</div><small>' + escapeHtml(String(T.how || '').replace('{name}', m.displayName)) + (T.cost ? ' ' + escapeHtml(T.cost) : '') + link + '</small></div>' +
            (key === 'vault' ? rmDuelHtml(caDuelHtml(caState(m))) : '');
    }
    // (the choice of The Vault: one line until somebody asks)
    const rmDuelHtml = html => { const T = (cvHow.ways || {}).duel; return html && T ? '<details class="cv-rm-duel"><summary>' + cvSourceLogoMini(cvTlSource('JITO_POOL'), 96) + cvSourceLogoMini(cvTlSource('VAULT_POOL'), 96) + '<b>' + escapeHtml(T.label) + '</b><i class="fas fa-chevron-down" aria-hidden="true"></i></summary><div class="cv-ca" id="cv-ca-duel">' + html + '</div></details>' : ''; };
    function cvRmInit() {
        const block = document.getElementById('cv-vd-roadmap');
        if (!block) return;
        const out = () => { const calc = block.querySelector('.cv-rm-calc'); if (calc && cvVd) calc.querySelector('.cv-rm-out').innerHTML = rmWayHtml(calc.getAttribute('data-way'), cvVd); };
        block.addEventListener('input', (e) => {
            if (e.target.id === 'cv-ca-sol') { if (Number(e.target.value) >= 1) { cvCa.sol = Math.min(1e6, Math.round(Number(e.target.value))); out(); } }
            else if (e.target.id === 'cv-ca-crowd' && cvVd) {
                cvCa.crowd = Number(e.target.value);
                // (the slider in the hand stays, everything around it is drawn again)
                const box = document.getElementById('cv-ca-duel');
                const fresh = document.createElement('div');
                fresh.innerHTML = caDuelHtml(caState(cvVd));
                e.target.style.setProperty('--at', fresh.querySelector('#cv-ca-crowd').style.getPropertyValue('--at'));
                box.querySelector('output').textContent = fresh.querySelector('output').textContent;
                box.querySelectorAll('.cv-ca-side,.say').forEach((el, i) => { el.innerHTML = fresh.querySelectorAll('.cv-ca-side,.say')[i].innerHTML; });
            }
        });
        block.addEventListener('click', (e) => {
            const set = e.target.closest('[data-ca-set]');
            if (set) { cvCa.sol = Math.max(1, Math.min(1e6, Math.round(Number(set.getAttribute('data-ca-set'))) || 1)); const field = document.getElementById('cv-ca-sol'); if (field) field.value = cvCa.sol; out(); return; }
            const part = e.target.closest('[data-part]');
            if (part) {
                const row = (document.getElementById('cv-rm-tiles').__rows || []).find(x => x.r.key === cvRm.open);
                cvRm.part = part.getAttribute('data-part');
                part.parentNode.querySelectorAll('[data-part]').forEach(b => b.setAttribute('aria-pressed', String(b === part)));
                if (row) document.getElementById('cv-part-say').innerHTML = rmPartSay(row.r, cvRm.part);
                return;
            }
            const step = e.target.closest('[data-path]');
            if (step) { rmPathPick(Number(step.getAttribute('data-path'))); return; }
            const go = e.target.closest('[data-path-go]');
            if (go) {
                const way = Number(go.getAttribute('data-path-go'));
                let n = cvRm.step + way;
                while (cvRm.path.steps[n] && !cvRm.path.steps[n].i) n += way;
                rmPathPick(n);
                const again = block.querySelector('[data-path-go="' + way + '"]:not(:disabled)') || block.querySelector('[data-path-go]:not(:disabled)');
                if (again) again.focus({ preventScroll: true });
                return;
            }
            if (e.target.closest('[data-rm-more]')) { const was = e.target.closest('[data-rm-more]').getAttribute('aria-expanded') === 'true'; cvRm.more = !was; rmOpen(was ? '' : cvRm.open, false); const line = block.querySelector('[data-rm-more]'); if (line) line.focus({ preventScroll: true }); return; }
            const tile = e.target.closest('[data-rm]');
            if (tile) { const key = tile.getAttribute('data-rm'); rmOpen(cvRm.open === key ? '' : key, false); }
        });
    }
    // Opens a program under its tile; from a line of the list or of the head of the page it is brought into sight.
    function rmOpen(key, go) {
        if (key !== cvRm.open) cvRm.part = '';
        if (key === 'more') { cvRm.more = true; cvRm.open = ''; } else cvRm.open = key;
        const grid = document.getElementById('cv-rm-tiles');
        const rows = grid && grid.__rows;
        if (!rows || !cvVd) return;
        grid.innerHTML = rmTilesHtml(rows, cvVd, cvVd.selectedEpoch);
        rmLive(grid);
        const tile = grid.querySelector(key === 'more' ? '[data-rm-more]' : '[data-rm="' + key + '"]');
        if (!go) { const back = tile || grid.querySelector('[data-rm]'); if (back && key) back.focus({ preventScroll: true }); return; }
        const to = tile || document.getElementById('cv-vd-roadmap');
        cvGo(to);
    }
    const rmLive = box => box.querySelectorAll('[data-part-all]').forEach(rmPartAll);
    function rmTilesHtml(rows, m, E) {
        const grid = list => '<div class="cv-rm-tiles"' + (list.length % 4 && list.length % 3 !== 1 ? ' style="--wide:300px"' : '') + '>' + list.map(x => rmTileHtml(x, m, E) + (cvRm.open === x.r.key ? rmPanelHtml(x, m, E) : '')).join('') + '</div>';
        const own = rows.filter(x => !x.out), more = rows.filter(x => x.out);
        const asks = more.filter(x => x.card.ask).length;
        const open = cvRm.more || !own.length || more.some(x => x.r.key === cvRm.open);
        return (own.length ? grid(own) : '') + (!more.length ? '' : (own.length ? '<button type="button" class="cv-rm-more" data-rm-more="1" aria-expanded="' + open + '"><span class="logos" aria-hidden="true">' + more.map(x => cvSourceLogoMini(x.src, 96)).join('') + '</span><b>' + more.length + (more.length === 1 ? ' more program' : ' more programs') + '</b>' +
            (asks ? '<em>' + asks + ' to ask at</em>' : '') + '<i class="fas fa-chevron-' + (open ? 'up' : 'down') + '" aria-hidden="true"></i></button>' : '') + (open ? grid(more) : ''));
    }
    function cvVdRenderPrograms(m, E) {
        const block = document.getElementById('cv-vd-roadmap');
        const line = document.getElementById('cv-vd-ahead');
        if (!block || !line) return;
        if (cvRm.vote !== m.vote) cvRm = { vote: m.vote, open: '', more: false, part: '', step: null, path: null };
        const rows = cvProgramRows(m, E);
        cvVdRenderYield(m, E);
        const live = E === Number(latestEpochNumber);
        // (what a staker brings: the offers of the pools come in a file of their own)
        if (live && m.isActive && rows.length && cvOffersUrl && !cvOffers) Promise.all([cvLoadOffers(), cvLoadHow()]).then(([o]) => { if (o && cvVd && cvVd.vote === m.vote && cvVd.selectedEpoch !== null) cvVdRenderPrograms(cvVd, cvVd.selectedEpoch); });
        const moments = rows.flatMap(rmMoments);
        const chances = rmChances(m, E).concat(live && m.isActive ? rmAsks(rows) : []);
        block.style.display = rows.length || chances.length ? '' : 'none';
        document.getElementById('cv-vd-roadmap-title').textContent = live ? 'Roadmap' : 'Programs';
        document.getElementById('cv-vd-roadmap-lead').innerHTML = '<span class="cv-when' + (live ? '' : ' is-past') + '">' + (live ? 'now, epoch ' : 'in epoch ') + E + '</span><span class="words">' + (live ? 'what comes for its stake, and what would bring more' : '') + '</span>';
        const entry = m.epochs.find(e => e.epoch === E);
        const total = entry ? entry.active : 0;
        const sure = rows.filter(x => live && x.card.expect && !x.card.expect.cond);
        const reach = rmReach(m, E).filter(x => x.worth).reduce((a, x) => a + x.lamports - Math.min(x.lamports, Math.max(0, x.keeps || 0)), 0);
        // (a warning and the way back are one line)
        const twice = new Set();
        moments.forEach(i => {
            const c = i.kind && !i.sol ? chances.find(x => x.ahead && x.key === i.key && x.kind === i.kind) : null;
            if (c) { twice.add(c); i.sol = c.sol; i.keeps = c.keeps; i.ahead = true; }
        });
        const list = moments.concat(chances.filter(c => !twice.has(c))).sort((a, b) => a.at - b.at || (a.at >= RM_ANY ? b.sol - a.sol : a.sol - b.sol));
        // (the same step stays told when the file of the programs comes once more)
        const told = cvRm.path && cvRm.step !== null ? cvRm.path.steps[cvRm.step] : null;
        cvRm.path = live && total > 0 && list.length ? { steps: rmPathSteps(list, total), season: seasonOf(E) } : null;
        cvRm.step = !cvRm.path ? null : told ? cvRm.path.steps.findIndex(s => s.i && s.i.title === told.i.title && s.i.key === told.i.key) : -1;
        if (cvRm.step === -1) cvRm.step = rmPathFirst(cvRm.path.steps);
        const body = document.getElementById('cv-vd-roadmap-body');
        body.innerHTML = (cvRm.path ? '<div class="cv-path" id="cv-rm-path"></div><div id="cv-rm-say" aria-live="polite"></div>' : '') +
            (rows.length ? (cvRm.path && rows.some(x => !x.out) ? '<h4 class="cv-rm-h">Its programs</h4>' : '') + '<div id="cv-rm-tiles"></div>' : '');
        if (cvRm.path) {
            rmPathSay();
            rmPathDraw();
            if (!body.__cvRo && 'ResizeObserver' in window) {
                body.__cvRo = new ResizeObserver(() => { const box = document.getElementById('cv-rm-path'); if (box && box.clientWidth && box.clientWidth !== box.__cvW) rmPathDraw(); });
                body.__cvRo.observe(body);
            }
        }
        const grid = document.getElementById('cv-rm-tiles');
        if (grid) {
            grid.__rows = rows;
            if (cvRm.open && !rows.some(x => x.r.key === cvRm.open)) cvRm.open = '';
            grid.innerHTML = rmTilesHtml(rows, m, E);
            rmLive(grid);
        }
        // The lines in the head of the page: what needs attention, what is
        // within reach, what is in order. A loss of a twentieth of all its
        // stake is told there as well.
        const losses = sure.filter(x => -x.card.expect.delta > 0.05 * total && !(x.card.ahead && !x.card.ahead.ok)).map(x => ({ r: x.r, src: x.src,
            card: { ahead: { ok: false, text: '<b>-' + pgSol(-x.card.expect.delta) + '</b> expected from ' + escapeHtml(x.src.title) } } }));
        const also = rows.flatMap(x => [].concat(x.card.also || []).map(a => ({ r: x.r, src: x.src, card: { ahead: a } })));
        const rank = a => (a.ok ? 2 : (a.soon ? 1 : 0));
        const ahead = rows.filter(x => !x.out && x.card.ahead).concat(also, losses).sort((a, b) => rank(a.card.ahead) - rank(b.card.ahead));
        const said = ahead.map(({ r, card, src }) => '<button type="button" class="cv-ahead ' + (card.ahead.ok ? 'is-ok' : (card.ahead.soon ? 'is-soon' : 'is-no')) + '" data-pg-go="' + r.key + '">' + cvSourceLogoMini(src, 96) +
            '<span>' + card.ahead.text + '</span>' + (card.ahead.soon ? '<i class="fas fa-clock" aria-hidden="true"></i>' : pgMark(card.ahead.ok)) + '<span class="cv-sr-only">' + (card.ahead.ok ? 'in order' : (card.ahead.soon ? 'to be done in time' : 'needs attention')) + '</span></button>');
        const near = rmReach(m, E).filter(x => x.worth);
        if (reach >= 1e12) {
            const one = near.length === 1 && near[0].needs.length === 1 ? near[0].text.split(/ \(now | ?: /)[0] : '';
            const calm = ahead.findIndex(x => x.card.ahead.ok || x.card.ahead.soon);
            said.splice(calm < 0 ? said.length : calm, 0, '<button type="button" class="cv-ahead is-reach" data-pg-go="' + (near.length === 1 ? escapeHtml(near[0].program) : '') + '">' + cvSourceLogoMini(cvTlSource(near[0].group), 96) + '<span><b>+' + rmSol(reach) + ' within reach</b>' +
                (one ? ': ' + escapeHtml(pgLow(one)) : (near.length > 1 ? ' from ' + near.length + ' programs' : '')) + '</span><i class="fas fa-arrow-up-right-dots" aria-hidden="true"></i></button>');
        }
        line.style.display = said.length ? '' : 'none';
        line.innerHTML = said.join('');
        if (rows.length) cvOpenBlock(document.getElementById('validator-detail-view'));
    }

    // ---------- the page of a program: what comes next for everybody in it ----------
    // The Jito pool: who gets one of the seats of the next choice. The program
    // of the Foundation: who runs the client version it asks for next. Marinade:
    // the offers of the newest auction, with the price as the line.
    const cvProgramFiles = new Map();
    const latestValidatorRows = () => { const s = cvLiveSnapshot(); return s && Array.isArray(s.validators) ? s.validators : []; };
    const PA_FILES = { JITO_POOL: 'jito', SFDP_STAKE: 'sfdp', MARINADE: 'marinade' };
    let cvPa = null;                        // { group, view, words, model }
    function cvLoadProgram(key) {
        if (!cvProgramsUrl) return Promise.resolve(null);
        if (!cvProgramFiles.has(key)) {
            const p = Promise.all([cvFetchJsonState(cvProgramsUrl + key + '/latest.json'), key === 'sfdp' && !cvVersions.length
                ? cvFetchJsonState(cvProgramsUrl + 'sfdp/versions.json').then(r => { if (r.state === 'ok' && r.data && Array.isArray(r.data.epochs)) cvVersions = r.data.epochs; }).catch(() => {}) : null,
                key === 'sfdp' ? cvFetchJsonState(cvProgramsUrl + 'sfdp/testnet.json').then(r => (r.state === 'ok' && r.data && r.data.validators ? r.data : null)).catch(() => null) : null])
                .then(([r, , testnet]) => (r.state === 'ok' && r.data && r.data.validators ? (testnet ? { ...r.data, testnet } : r.data) : null)).catch(() => null)
                .then(d => { if (!d) cvProgramFiles.delete(key); return d; });
            cvProgramFiles.set(key, p);
        }
        return cvProgramFiles.get(key);
    }
    // Who could get stake of a program with one change or two (programs/reach.json,
    // the same numbers as on the pages of the validators), the smallest change first.
    let cvReachAll = null;
    const loadReachAll = () => {
        if (!cvReachAll) cvReachAll = cvFetchJsonState(cvProgramsUrl + 'reach.json').then(r => (r.state === 'ok' && r.data && Array.isArray(r.data.rows) && Array.isArray(r.data.fields) ? r.data : null)).catch(() => null).then(d => { if (!d) cvReachAll = null; return d; });
        return cvReachAll;
    };
    const RE_NEEDS = { bam: 'BAM', mev_commission: 'MEV commission', commission: 'commission', bond: 'bond', bid: 'bid', version: 'client version', testnet: 'testnet node', company: 'hosting company', skip_rate: 'skipped blocks', directed: 'directed stake' };
    const RE_ONLY = { bam: 'need only BAM', mev_commission: 'only a lower MEV commission', commission: 'only a lower commission', bond: 'need only a bond', bid: 'only a higher bid', version: 'need only a newer client', testnet: 'only good epochs on testnet', none: 'nothing at all' };
    function paReach(file, key) {
        const P = file && file.programs && file.programs[key];
        if (!P) return null;
        const at = Object.fromEntries(file.fields.map((f, i) => [f, i]));
        const rows = file.rows.filter(r => r[at.program] === key).map(r => ({ vote: r[at.vote], ok: true, out: true, reach: true, stake: r[at.lamports], n: r[at.needs].length,
            why: r[at.needs].length ? r[at.needs].map(k => ({ key: k, text: RE_NEEDS[k] || pgLow(String(k).replace(/_/g, ' ')) })) : [{ key: 'none', text: 'nothing to change' }] })).sort((x, y) => x.n - y.n || y.stake - x.stake);
        if (!rows.length) return null;
        const most = Math.max.apply(null, rows.map(r => r.n));
        const only = new Map();
        rows.filter(r => r.n < 2).forEach(r => only.set(r.why[0].key, (only.get(r.why[0].key) || 0) + 1));
        const top = Array.from(only).sort((x, y) => y[1] - x[1]).filter(x => x[1] > 2 && RE_ONLY[x[0]]).slice(0, 2);
        return { rows, epoch: P.epoch, text: '<b>Within reach:</b> ' + formatNumber(rows.length, 0) + (rows.length === 1 ? ' validator' : ' validators') + ' could get stake here with ' + (most < 2 ? 'one change' : most === 2 ? 'one change or two' : 'one to three changes') + (top.length ? ': ' + top.map(x => formatNumber(x[1], 0) + ' ' + RE_ONLY[x[0]]).join(', ') : '') + '.' };
    }
    // Those a program leaves out, with its reasons: who holds something of it first.
    function paOut(d, test, own) {
        return Object.keys(d.validators).map(vote => ({ vote, v: d.validators[vote] })).filter(x => test(x.v)).map(({ vote, v }) => ({ vote, ok: false, out: true, seat: own(v), stake: v.actual || 0,
            why: ((v.ahead && v.ahead.issues && v.ahead.issues.length ? v.ahead.issues : v.issues) || []).map(i => ({ key: i.key, text: pgIssue(i) })) }))
            .sort((x, y) => (y.seat - x.seat) || (y.stake - x.stake));
    }
    const paShare = (v, key) => ((v.parts || []).find(p => p.key === key) || {}).lamports || 0;
    // Every program in one shape: a rail with a line on it, a sentence, rows with a verdict.
    const PA_MODELS = {
        jito: (d) => {
            const a = d.ahead;
            if (!a || !a.seats) return null;
            const list = Object.keys(d.validators).map(vote => ({ vote, v: d.validators[vote] })).filter(x => x.v.ahead && x.v.ahead.place)
                .sort((x, y) => x.v.ahead.place - y.v.ahead.place);
            if (list.length < 10) return null;
            const rows = list.map(({ vote, v }) => ({ vote, no: v.ahead.place, ok: v.ahead.place <= a.seats, stake: v.actual || 0, move: v.rank ? v.rank - v.ahead.place : null,
                note: formatNumber(v.ahead.commission || 0, 0) + '% / ' + formatNumber(v.ahead.mev_commission || 0, (v.ahead.mev_commission || 0) % 1 ? 2 : 0) + '%', extra: formatNumber((v.score || {}).age || 0, 0) }));
            const lose = Object.keys(d.validators).map(k => d.validators[k]).filter(v => v.state === 'in' && !(v.ahead && v.ahead.ok));
            const sum = lose.reduce((s, v) => s + paShare(v, 'share'), 0);
            const last = a.last_seat || {};
            const out = paOut(d, v => !(v.ahead && v.ahead.place), v => v.state === 'in');
            const before = d.seats && d.seats !== a.seats ? 'The last selection had ' + d.seats + ' seats. ' : '';
            // What the last seat asks for in the selections after this one.
            const rate = s => formatNumber((s || {}).commission || 0, 0) + '% / ' + formatNumber((s || {}).mev_commission || 0, ((s || {}).mev_commission || 0) % 1 ? 1 : 0) + '%';
            const steps = [{ epoch: a.epoch, last_seat: last }].concat((a.later || []).filter(x => x && x.last_seat));
            const later = steps.length < 2 || last.commission === undefined ? '' : '<div class="cv-pa-later"><b>The last seat, commission / MEV commission, if nobody changes anything</b><div>' + steps.map((x, i) =>
                '<span' + (i ? '' : ' class="is-next"') + '><b>' + rate(x.last_seat) + '</b><small>epoch ' + x.epoch + escapeHtml(cvAbout(x.epoch + 0.5).replace(', about ', ', ')) + '</small></span>').join('') + '</div></div>';
            return { rows, out, later, outHead: ['Do not pass', 'What keeps it out', 'Stake from the pool, SOL'], seats: a.seats, all: list.length, title: 'The next selection', lead: 'epoch ' + a.epoch + cvAbout(a.epoch + 0.5) + ', by the data of epoch ' + (a.made_after_epoch || d.epoch),
                rail: [a.seats + ' seats', formatNumber(list.length, 0)],
                text: '<b>' + formatNumber(list.length, 0) + ' validators pass the rules, ' + a.seats + ' get a seat.</b> ' + before + (lose.length ? formatNumber(lose.length, 0) + ' of the ' + formatNumber(d.passed || lose.length, 0) + ' that have one today would be without it, with ' + pgSol(sum) + ' of equal shares. ' : '') +
                    (last.commission !== undefined ? 'The last seat goes to ' + formatNumber(last.commission, 0) + '% commission and ' + formatNumber(last.mev_commission || 0, (last.mev_commission || 0) % 1 ? 2 : 0) + '% MEV commission.' : ''),
                small: 'Ranked by commission, then MEV commission, then age of the vote account. The arrow compares with the last selection, in epoch ' + (d.chosen_in_epoch || a.epoch - 10) + '. Places move until the selection is made.',
                heads: ['Place', 'Validator', 'Commission / MEV', 'Age, epochs', 'Stake, SOL'], yes: 'a seat', no: 'no seat', line: a.seats + ' seats', outside: 'Outside', from: '1',
                strip: { ok: false, text: '<b>' + a.seats + ' seats</b> from epoch ' + a.epoch + ', ' + formatNumber(list.length, 0) + ' validators pass the rules' } };
        },
        marinade: (d) => {
            const list = Object.keys(d.validators).map(vote => ({ vote, v: d.validators[vote] })).filter(x => x.v.place).sort((x, y) => x.v.place - y.v.place);
            if (list.length < 10 || !(d.price > 0)) return null;
            const sol = lamports => pgSol(lamports).replace(/\.0(?=[MK])/, '');
            const rows = list.map(({ vote, v }) => ({ vote, no: v.place, ok: v.label !== 'Outbid', stake: v.target || 0, note: pgNum(v.offer), extra: pgNum(v.bond || 0) }));
            const seats = rows.filter(r => r.ok).length;
            const won = list.filter(x => x.v.target > 0);
            const small = list.filter(x => x.v.label === 'Bond too small');
            const out = small.map(({ vote, v }) => ({ vote, ok: false, out: true, stake: v.actual || 0, why: [{ key: 'bond', text: 'bond of ' + pgNum(v.bond || 0) + ' SOL' + (v.needs && v.needs.stake > 0 ? ', with ' + pgNum(v.needs.bond) + ' SOL it would have won ' + sol(v.needs.stake) : '') }] }))
                .sort((x, y) => (d.validators[y.vote].needs || { stake: 0 }).stake - (d.validators[x.vote].needs || { stake: 0 }).stake);
            const again = d.rebuilt && d.rebuilt.validators > 0 && d.rebuilt.equal === d.rebuilt.validators ? ' StakeMap ran it again from its published inputs and got the same result for all ' + formatNumber(d.rebuilt.validators, 0) + ' validators.' : '';
            const sum = won.reduce((a, x) => a + x.v.target, 0);
            return { rows, out, outHead: ['Bond too small', 'What was missing', 'Stake today, SOL'], seats, all: rows.length, title: 'The auction', lead: 'epoch ' + d.epoch,
                rail: [seats + ' offered enough', formatNumber(rows.length, 0)],
                text: '<b>' + formatNumber(won.length, 0) + ' validators won ' + sol(sum) + '.</b> The best offers get stake first, and the last one that won left its stakers ' + pgNum(d.price) + ' SOL an epoch for every 1,000 SOL.' +
                    (small.length ? ' ' + formatNumber(small.length, 0) + ' more offered enough with too small a bond.' : ''),
                small: 'An offer is what a validator leaves to its stakers: inflation and MEV after its commissions, what it shares of its blocks, and its bid.' + again,
                heads: ['Place', 'Validator', 'Offer, SOL', 'Bond, SOL', 'Won, SOL'], yes: 'offered enough', no: 'outbid', line: 'Price ' + pgNum(d.price) + ' SOL', outside: 'Outbid', from: '1',
                strip: { ok: false, text: '<b>Auction of epoch ' + d.epoch + '</b>: ' + formatNumber(won.length, 0) + ' validators won ' + sol(sum) } };
        },
        sfdp: (d) => {
            const live = new Map(latestValidatorRows().map(v => [v.info.vote_pubkey, v]));
            const rows = Object.keys(d.validators).map(vote => {
                const v = d.validators[vote];
                const row = live.get(vote);
                const version = row && row.meta && row.meta.version;
                if (v.state !== 'in' || !(v.target > 0) || !version) return null;
                const now = (getResolvedGroups(row, cvLiveSnapshot().pool_definitions).find(g => g.name === d.group) || {}).active_lamports || 0;
                const a = cvVersionAhead(version);
                return a && { vote, ok: a.ok, a, stake: Math.min(v.actual || 0, now), note: version, extra: a.min ? 'min ' + a.min : 'not allowed' };
            }).filter(Boolean);
            const old = rows.filter(r => !r.ok).sort((x, y) => y.stake - x.stake);
            const next = old.length ? old[0].a : (rows.find(r => r.a.client === 'Agave' && !r.a.now) || {}).a;
            if (!rows.length || !next) return null;
            const good = rows.filter(r => r.ok).sort((x, y) => y.stake - x.stake);
            const sum = old.reduce((s, r) => s + r.stake, 0);
            const list = good.concat(old).map((r, i) => ({ ...r, no: i + 1 }));
            const when = next.now ? 'now' : 'epoch ' + next.epoch + cvAbout(next.epoch);
            const out = paOut(d, v => v.state === 'in' && !(v.target > 0), () => false);
            const test = paTestnet(d, live);
            const soon = paComing(d, live);
            return { rows: list, out, test, soon, outHead: ['Got nothing in ' + d.epoch, 'Why', 'Stake, SOL'], seats: good.length, all: rows.length, title: 'The next client version', lead: when,
                rail: [formatNumber(good.length, 0) + ' ready', formatNumber(rows.length, 0)],
                text: '<b>' + (next.now ? 'The program asks for ' : 'From epoch ' + next.epoch + ' the program asks for ') + next.client + ' ' + escapeHtml(next.min || '') + ' or newer.</b> ' +
                    (old.length ? formatNumber(old.length, 0) + ' of its ' + formatNumber(rows.length, 0) + ' validators run an older client and hold ' + pgSol(sum) + ' of its stake.' : 'All ' + formatNumber(rows.length, 0) + ' of its validators are ready.'),
                small: 'A validator below the minimum gets nothing from the program for that epoch. The versions shown here are live.',
                heads: ['', 'Validator', 'Runs', 'Asked for', 'Stake, SOL'], yes: 'ready', no: 'older client', line: formatNumber(good.length, 0) + ' ready', outside: 'Older client', from: '', first: 'no',
                strip: { ok: !old.length && !(test && test.risk), text: '<b>' + next.client + ' ' + escapeHtml(next.min || '') + '</b> ' + (next.now ? 'asked for now' : 'from epoch ' + next.epoch) + ', ' + (old.length ? formatNumber(old.length, 0) + (old.length === 1 ? ' validator runs' : ' validators run') + ' an older one' : 'all are ready') +
                    (test && test.risk ? '; testnet nodes put ' + formatNumber(test.risk, 0) + (test.risk === 1 ? ' member' : ' members') + ' at risk' : (test && test.soon ? '; ' + formatNumber(test.soon, 0) + ' testnet nodes to update' + (test.first ? ', the first before ' + test.first : '') : '')) } };
        }
    };
    // The members that would not meet the rules which begin on a day to come.
    function paComing(d, live) {
        const C = d.coming;
        if (!C || !C.from || !Array.isArray(C.rules)) return null;
        const rows = Object.keys(d.validators).filter(k => d.validators[k].state === 'in' && (d.validators[k].coming || []).length).map(vote => {
            const v = d.validators[vote];
            const row = live.get(vote);
            const now = row ? (getResolvedGroups(row, cvLiveSnapshot().pool_definitions).find(g => g.name === d.group) || {}).active_lamports || 0 : v.actual || 0;
            return { vote, ok: false, out: true, stake: now, why: v.coming.map(c => ({ key: c.key, text: c.key === 'metrics' ? (c.reported === 0 ? 'no metrics' : formatNumber(Number(c.value), 0) + ' hours without metrics') : c.key === 'votes' ? formatNumber(Number(c.value), Number(c.value) % 1 ? 1 : 0) + '% voting performance' : pgLow(String(c.label || c.key)) })) };
        }).sort((a, b) => b.stake - a.stake);
        const f = C.failing || {};
        return { rows, label: 'From ' + pgFrom(C.from).replace(/^(\d+ \w{3})\w*$/, '$1'), text: '<b>From ' + pgFrom(C.from) + '</b> the program asks for metrics in every hour of an epoch and, from 25,000 SOL of stake on, for 95% voting performance. ' +
            (rows.length ? formatNumber(rows.length, 0) + (rows.length === 1 ? ' member' : ' members') + (f.with_stake > 0 ? ', ' + (f.with_stake < rows.length ? formatNumber(f.with_stake, 0) + ' of them ' : '') + 'with ' + pgSol(f.lamports) + ' of its stake,' : '') + ' would not pass by the data of epoch ' + d.epoch + '.' : 'Every member would pass by the data of epoch ' + d.epoch + '.') };
    }
    // The members with too few good epochs on testnet, and those who will have
    // too few when they do not update their node there.
    function paTestnet(d, live) {
        const T = d.testnet;
        if (!T || !T.validators || !(T.needed > 0)) return null;
        const member = k => d.validators[k] && d.validators[k].state === 'in';
        const rows = Object.keys(T.validators).filter(k => member(k) && T.validators[k].outlook).map(vote => {
            const t = T.validators[vote];
            const o = t.outlook;
            const row = live.get(vote);
            const now = row ? (getResolvedGroups(row, cvLiveSnapshot().pool_definitions).find(g => g.name === d.group) || {}).active_lamports || 0 : d.validators[vote].actual || 0;
            const why = [{ key: 'count', text: t.good + ' of ' + T.of + ' good epochs' }];
            if (o.label) why.push({ key: o.key || 'cause', text: pgLow(o.label) });
            if (o.level === 'risk' && o.before) why.push({ key: 'before', text: 'update before ' + pgAt(o.before) });
            else if (o.back) why.push({ key: 'back', text: 'enough again ' + pgAt(o.back) });
            return { vote, ok: false, out: true, below: o.level === 'below', stake: now, why };
        }).sort((a, b) => (b.stake > 1e10) - (a.stake > 1e10) || b.below - a.below || b.stake - a.stake);
        const all = Object.keys(T.validators).filter(member).length;
        const say = (x, one, many) => (x && x.validators ? formatNumber(x.validators, 0) + ' ' + (x.validators === 1 ? one : many) + ' ' + pgSol(x.lamports) + ' of its stake go back. ' : '');
        const first = rows.map(r => T.validators[r.vote].outlook).filter(o => o.level === 'risk' && o.before).sort((a, b) => a.before.ts - b.before.ts)[0];
        const by = word => (first ? word + pgAt(first.before) : '');
        const text = say(T.below, 'member has fewer, and', 'members have fewer, and') + say(T.risk, 'member has to update its node there' + by(' before ') + ', or', 'members have to update their nodes there' + by(', the first ones before ') + ', or');
        // (those who have days left are told apart from those who have not)
        const late = rows.filter(r => r.stake > 1e10 && T.validators[r.vote].outlook.level === 'risk' && !pgCalm(T.validators[r.vote].outlook)).length;
        return { rows, all, risk: ((T.below || {}).validators || 0) + late, soon: Math.max(0, ((T.risk || {}).validators || 0) - late), first: first ? pgAt(first.before) : '',
            text: '<b>Testnet nodes:</b> the program asks for ' + T.needed + ' good epochs of the last ' + T.of + ' there as well. ' + (text || 'All ' + formatNumber(all, 0) + ' members have them.') };
    }
    function cvPoolAhead(group, epoch) {
        const block = document.getElementById('pool-ahead');
        const line = document.getElementById('pool-ahead-line');
        if (!block || !line) return;
        const key = PA_FILES[group];
        const hide = () => { block.style.display = 'none'; line.style.display = 'none'; line.innerHTML = ''; };
        // The locked stake: the day when the next part of it opens, and the way to the calendar.
        if (group === 'BIG_CURRENT_LOCKED' && epoch === Number(latestEpochNumber) && cvProgramsUrl) {
            if (cvPa && cvPa.unlock) return;
            hide();
            const own = cvPa = { group, unlock: true };
            cvFetchJsonState(cvProgramsUrl.replace(/programs\/$/, '') + 'unlocks.json').then(r => {
                const days = (r.state === 'ok' && r.data && Array.isArray(r.data.days) ? r.data.days : []).filter(d => d.date >= new Date().toISOString().slice(0, 10));
                if (cvPa !== own || !days.length) return;
                const sol = l => pgSol(l).replace(/\.0(?=[MK])/, '');
                line.innerHTML = '<a class="cv-ahead is-note" href="/unlocks/"><span class="cv-lastmove-ico"><i class="fas fa-calendar-day" aria-hidden="true"></i></span><span><b>' + pgFrom(days[0].date) + ' ' + days[0].date.slice(0, 4) + '</b>: the lockup of ' + sol(days[0].lamports) + ' ends, ' +
                    sol(days.reduce((a, d) => a + d.lamports, 0)) + ' in all are still locked</span><span class="cv-lastmove-go">The calendar<i class="fas fa-arrow-right" aria-hidden="true"></i></span></a>';
                line.style.display = '';
            });
            return;
        }
        if (!key || epoch !== Number(latestEpochNumber)) { hide(); cvPa = null; return; }
        const lineHtml = m => '<button type="button" class="cv-ahead ' + (m.strip.ok ? 'is-ok' : 'is-note') + '" data-pa-go="1"><span class="cv-lastmove-ico">' + cardIco('vote-account-age') + '</span><span>' + m.strip.text +
            '</span><span class="cv-lastmove-go">' + escapeHtml(m.title) + '<i class="fas fa-arrow-down" aria-hidden="true"></i></span></button>';
        if (cvPa && cvPa.group === group && cvPa.model) {
            // (newer numbers of the same epoch: the choice of the visitor stays)
            const model = liveRedraw ? PA_MODELS[key](cvPa.d) : null;
            if (model) { cvPa.model = model; line.innerHTML = lineHtml(model); cvPoolAheadRender(); }
            return;
        }
        hide();
        const mine = cvPa = { group, key, view: 'line', words: '', reason: '', d: null, model: null };
        cvLoadProgram(key).then(d => {
            if (cvPa !== mine || !d) return;
            mine.d = d;
            mine.model = PA_MODELS[key](d);
            if (!mine.model) return;
            if (mine.model.first) mine.view = mine.model.rows.some(r => !r.ok) ? 'no' : 'all';
            block.style.display = '';
            line.style.display = '';
            line.innerHTML = lineHtml(mine.model);
            cvPoolAheadRender();
            cvOpenBlock(document.getElementById('pool-detail-view'));
            loadReachAll().then(file => {
                mine.reach = paReach(file, key);
                if (cvPa === mine && mine.reach) cvPoolAheadRender();
            });
            if (d.rules_url) cvFetchJsonState(cvProgramsUrl + key + '/' + d.rules_url).then(r => {
                if (cvPa !== mine || r.state !== 'ok') return;
                mine.rules = r.data;
                cvPoolAheadRender();
            }).catch(() => {});
        });
    }
    function cvPoolAheadRender() {
        const p = cvPa, M = p && p.model;
        if (!M) return;
        const names = new Map(latestValidatorRows().map(v => [v.info.vote_pubkey, v.info]));
        const info = vote => names.get(vote) || {};
        const label = vote => { const i = info(vote); return hasRealName(i.name) ? i.name.trim() : shortenPubkey(vote); };
        const words = p.words.trim().toLowerCase();
        const out = M.out || [];
        const test = (M.test && M.test.rows) || [];
        const soon = (M.soon && M.soon.rows) || [];
        const near = (p.reach && p.reach.rows) || [];
        const found = words ? M.rows.concat(out.filter(r => !M.rows.some(x => x.vote === r.vote))).filter(r => label(r.vote).toLowerCase().indexOf(words) >= 0 || r.vote.toLowerCase().indexOf(words) === 0 || String(info(r.vote).identity_pubkey || '').toLowerCase().indexOf(words) === 0) : null;
        const no = M.rows.filter(r => !r.ok);
        const list = found || (p.view === 'all' ? M.rows : (p.view === 'no' ? no : (p.view === 'test' ? test : p.view === 'soon' ? soon : p.view === 'reach' ? near.filter(r => !p.reason || r.why.some(w => w.key === p.reason)) : p.view === 'out' ? out.filter(r => !p.reason || r.why.some(w => w.key === p.reason)) : M.rows.slice(Math.max(0, M.seats - 6), M.seats + 6))));
        document.getElementById('pool-ahead-title').innerHTML = escapeHtml(M.title) + ' <small class="cv-pg-lead is-kept">' + escapeHtml(M.lead) + '</small>';
        const views = (M.first ? ['no', 'all'] : ['line', 'no', 'all']).concat(out.length ? ['out'] : [], test.length ? ['test'] : [], soon.length ? ['soon'] : [], near.length ? ['reach'] : []);
        const names4 = { line: ['At the line', 0], test: ['Testnet', test.length], soon: [M.soon ? M.soon.label : '', soon.length], reach: ['Within reach', near.length], no: [M.outside, no.length], all: ['All', M.rows.length], out: [M.outHead ? M.outHead[0] : '', out.length] };
        const body = document.getElementById('pool-ahead-body');
        const html = '<div class="cv-pa-top"><div class="cv-pg-ladder is-ok is-wide' + (M.seats / M.all > 0.84 ? ' is-tight' : '') + '" style="--seats:' + (M.seats / M.all * 100).toFixed(2) + '%"><div class="cv-pg-rail" aria-hidden="true"></div>' +
            '<div class="cv-pg-rail-text"><span>' + M.from + '</span><span class="seats">' + escapeHtml(M.rail[0]) + '</span><span>' + escapeHtml(M.rail[1]) + '</span></div></div>' +
            '<p>' + M.text + '</p><small>' + escapeHtml(M.small) + '</small>' + (M.test ? '<p>' + M.test.text + '</p>' : '') + (M.soon ? '<p>' + M.soon.text + '</p>' : '') + (p.reach ? '<p>' + p.reach.text + '</p>' : '') + (M.later || '') + '</div>' +
            '<div class="cv-pa-tools"><label class="cv-pa-find"><i class="fas fa-search" aria-hidden="true"></i><input type="search" id="pool-ahead-find" placeholder="Find a validator" aria-label="Find a validator in this list" value="' + escapeHtml(p.words) + '"></label>' +
            '<div class="cv-vd-toggle" role="group" aria-label="What the list shows">' + views.map(k => '<button type="button" data-pa-view="' + k + '" class="' + (!found && p.view === k ? 'active' : '') + '">' + escapeHtml(names4[k][0]) +
                (k === 'line' ? '' : ' <span class="cv-tl-count">' + names4[k][1] + '</span>') + '</button>').join('') + '</div></div>';
        const who = r => '<span class="who">' + cvMiniLogoHtml(isValidHttpUrl(info(r.vote).icon_url) ? info(r.vote).icon_url : '', label(r.vote), info(r.vote).identity_pubkey || r.vote) + '<b>' + escapeHtml(label(r.vote)) + '</b></span>';
        const amount = r => '<span class="n s">' + (r.stake >= 1e8 ? shortSol(lamportsToSol(r.stake)) : '0') + '</span>';
        const step = r => (r.move === undefined ? '' : (r.move === null ? '<small class="new">new</small>' : (r.move ? '<small class="' + (r.move > 0 ? 'up' : 'down') + '"><i class="fas fa-caret-' + (r.move > 0 ? 'up' : 'down') + '" aria-hidden="true"></i>' + Math.abs(r.move) + '</small>' : '')));
        const whyRow = r => '<a class="cv-pa-row is-why' + (r.reach ? ' is-reach' : '') + '" data-cv-nav href="' + escapeHtml(validatorHref(r.vote)) + '">' + who(r) + '<span class="why">' + (r.seat ? '<em class="seat">has a seat today</em>' : '') +
            (r.why.length ? r.why.map(w => '<em>' + escapeHtml(w.text) + '</em>').join('') : '<em>no reason given</em>') + '</span>' + amount(r) + '</a>';
        const row = r => (r.out ? whyRow(r) : '<a class="cv-pa-row ' + (r.ok ? 'is-ok' : 'is-no') + '" data-cv-nav href="' + escapeHtml(validatorHref(r.vote)) + '"><span class="no">' + (M.heads[0] ? r.no + step(r) : pgMark(r.ok)) + '</span>' + who(r) +
            '<span class="n" data-h="' + escapeHtml(M.heads[2]) + '">' + escapeHtml(r.note) + '</span><span class="n x" data-h="' + escapeHtml(M.heads[3]) + '">' + escapeHtml(r.extra) + '</span>' +
            amount(r) + '<span class="cv-sr-only">' + (r.ok ? M.yes : M.no) + '</span></a>');
        let mark = false;
        const rows = list.map((r, i) => {
            const cut = !found && !mark && !r.out && !r.ok && i > 0 && list[i - 1].ok ? '<div class="cv-pa-cut"><span>' + escapeHtml(M.line) + '</span></div>' : '';
            if (cut) mark = true;
            return cut + row(r);
        }).join('');
        const onlyOut = list.length > 0 && list.every(r => r.out);
        // The reasons with their counts: one chosen keeps those it holds back.
        const reasons = new Map();
        (p.view === 'reach' ? near : out).forEach(r => r.why.forEach(w => reasons.set(w.key, { text: w.text, n: (reasons.get(w.key) || { n: 0 }).n + 1 })));
        const filter = !found && (p.view === 'out' || p.view === 'reach') && reasons.size > 1 ? '<div class="cv-pa-reasons" role="group" aria-label="Show one reason">' + Array.from(reasons, ([key, x]) => ({ key, ...x })).sort((a, b) => b.n - a.n).map(x =>
            '<button type="button" data-pa-reason="' + escapeHtml(x.key) + '" class="' + (p.reason === x.key ? 'active' : '') + '" aria-pressed="' + (p.reason === x.key) + '">' + escapeHtml(x.text) + ' <b>' + x.n + '</b></button>').join('') + '</div>' : '';
        const head = onlyOut ? '<div class="cv-pa-row is-why is-head" aria-hidden="true"><span class="who">Validator</span><span class="why">' + escapeHtml(p.view === 'reach' && !found ? 'What it takes' : M.outHead[1]) + '</span><span class="n s">' + escapeHtml(p.view === 'reach' && !found ? 'It would bring, SOL' : M.outHead[2]) + '</span></div>'
            : '<div class="cv-pa-row is-head" aria-hidden="true"><span class="no">' + escapeHtml(M.heads[0]) + '</span><span class="who">' + escapeHtml(M.heads[1]) + '</span><span class="n">' + escapeHtml(M.heads[2]) + '</span><span class="n x">' + escapeHtml(M.heads[3]) + '</span><span class="n s">' + escapeHtml(M.heads[4]) + '</span></div>';
        const listHtml = '<div class="cv-pa-list' + (M.heads[0] ? '' : ' is-plain') + '">' + filter + head + (rows || '<p class="cv-pa-none">Not in this list. The page of the validator says why.</p>') + '</div>';
        const typing = document.activeElement && document.activeElement.id === 'pool-ahead-find';
        if (typing) {
            // (while somebody types only the list changes, the field keeps its cursor)
            body.querySelector('.cv-pa-list').outerHTML = listHtml;
            body.querySelectorAll('[data-pa-view]').forEach(b => b.classList.toggle('active', !found && b.getAttribute('data-pa-view') === p.view));
            return;
        }
        const rulesOpen = !!body.querySelector('.cv-pa-rules[open]');
        body.innerHTML = html + listHtml + paRulesHtml(p.rules, rulesOpen);
    }
    // ---------- the rules of a pool and how they changed (v3.13.0) ----------
    // Read from the settings of the pool on the chain: every rule with its value
    // of today, the values it had before and the transaction that changed it.
    const paRuleValue = (v, unit, past) => (v === null || v === undefined ? 'not set' : formatNumber(Number(v), Number(v) % 1 ? 2 : 0).replace(/(\.\d*?)0+$/, '$1') +
        (/^%/.test(unit || '') ? (past ? '%' : unit) : (unit === 'SOL' ? ' SOL' : (unit === 'epochs' ? (Number(v) === 1 ? ' epoch' : ' epochs') : ''))));
    const paRuleDay = (t, year) => new Intl.DateTimeFormat('en-GB', year ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' }).format(new Date(t));
    function paRulesHtml(R, open) {
        if (!R || !Array.isArray(R.now) || !Array.isArray(R.changes) || !R.changes.length) return '';
        const by = new Map();
        R.changes.forEach(c => (c.changes || []).forEach(x => { if (!by.has(x.key)) by.set(x.key, []); by.get(x.key).push({ ...x, time: c.time, tx: c.tx, proposal: c.proposal }); }));
        by.forEach(list => list.sort((a, b) => Date.parse(b.time) - Date.parse(a.time)));
        const at = k => (by.has(k) ? Date.parse(by.get(k)[0].time) : 0);
        const link = (c, year) => '<a href="https://solscan.io/tx/' + encodeURIComponent(c.tx) + '" target="_blank" rel="noopener noreferrer" data-cv-tip="The transaction that changed it' + (c.proposal ? ', ' + escapeHtml(c.proposal) : '') + '">' + paRuleDay(c.time, year) + '</a>';
        const rows = R.now.slice().sort((a, b) => at(b.key) - at(a.key)).map(r => {
            const list = by.get(r.key) || [];
            // (the value before a change, with the time it held)
            const past = list.map((c, i) => {
                const older = list[i + 1];
                // (the first day of a rule stands in the line above it already)
                if (c.from === null || c.from === undefined) return i ? '' : '<span>new since ' + link(c, true) + '</span>';
                return '<span><b>' + escapeHtml(paRuleValue(c.from, r.unit, true)) + '</b> ' + (older ? 'from ' + link(older, false) + ' to ' : 'until ') + link(c, true) + '</span>';
            }).join('');
            return '<li' + (list.length ? '' : ' class="is-same"') + '><span class="t">' + escapeHtml(r.label) + '</span><b class="v">' + escapeHtml(paRuleValue(r.value, r.unit)) + '</b><span class="p">' + (past || 'no change seen') + '</span></li>';
        }).join('');
        const newest = R.changes.slice().sort((a, b) => Date.parse(b.time) - Date.parse(a.time))[0];
        const main = (newest.changes || []).find(x => x.from !== null && x.from !== undefined) || (newest.changes || [])[0];
        const unit = main ? (R.now.find(r => r.key === main.key) || {}).unit : '';
        return '<details class="cv-pa-rules"' + (open ? ' open' : '') + '><summary><i class="fas fa-scale-balanced" aria-hidden="true"></i><span><b>The rules of the pool and how they changed</b><small>' + (main ? 'Last on ' + paRuleDay(newest.time, true) + ': ' + escapeHtml(pgLow(main.label)) + ' ' +
            (main.from === null || main.from === undefined ? '' : 'from ' + escapeHtml(paRuleValue(main.from, unit)) + ' ') + 'to ' + escapeHtml(paRuleValue(main.to, unit)) : '') + '</small></span><i class="fas fa-chevron-down" aria-hidden="true"></i></summary>' +
            '<div class="cv-pa-rules-body"><div class="is-head" aria-hidden="true"><span class="t">Rule</span><b class="v">Now</b><span class="p">Before</span></div><ul>' + rows + '</ul><small>Read from the settings of the pool on chain, <a href="https://solscan.io/account/' + encodeURIComponent(R.account || '') + '" target="_blank" rel="noopener noreferrer">their account</a>.</small></div></details>';
    }

    // ---------- what the stake of a pool is for (v3.12.0) ----------
    // The shares of a pool by reason, by its own count. A pointer over a share
    // lights it up, a click keeps it alone: who gets it, how much, and how a
    // validator gets it.
    const PW_FILES = { SFDP_STAKE: 'sfdp', JITO_POOL: 'jito', VAULT_POOL: 'vault', JPOOL_POOL: 'jpool', JAG_POOL: 'jag', BLAZESTAKE: 'blaze' };
    const PW_COLORS = ['var(--header-color)', '#63c2b3', '#e2a63b', '#8a6fd1'];     // (.p0 to .p3 in the stylesheet)
    let cvPw = null;                        // { group, epoch, key, d, parts, past, part }
    // (in the rows of a list the whole name of a part has no room)
    const PART_SHORT = {
        vault: { directed: 'Directed', leaders: 'Leaders', performance: 'Elite' }, jpool: { matching: 'Matching', community_good: 'Community', direct: 'Direct' },
        jag: { goods: 'Goods', directed: 'Directed' }, blaze: { custom: 'Holders', verified: 'Verified', rest: 'Gauges' }, jito: { share: 'Equal share', directed: 'Directed', leaving: 'Leaving' }
    };
    const cvShortPart = label => String(label || '').replace(/ (program|stake|staking|positions)$/i, '');
    // A share keeps its colour in every epoch, in the bar, on the land and in the rows: the order of the file over time.
    // (the pool of Jito counts nothing ahead: its shares are the stake that lies on the chain)
    const pwPlace = (w, p, i) => { const order = w.past ? w.past.parts.map(x => x.key) : []; const at = order.indexOf(p.key); return at < 0 ? order.length + i : at; };
    const pwReal = (w, p) => w.key === 'jito' || p.kind === 'chain';
    const pwCls = (w, p, i) => 'p' + (pwPlace(w, p, i) % 4) + (pwReal(w, p) ? ' is-real' : '');
    // The parts of a pool in one shape for a list of validators: of(vote) = what a validator has of it, in lamports.
    const pwListParts = w => (w && w.d ? w.parts : []).map((p, i) => ({ key: p.key, label: p.label, mark: cvMark(w.group, { sign: cvPartSign(w.key, p.key), cls: pwCls(w, p, i) }), short: (PART_SHORT[w.key] || {})[p.key] || cvShortPart(p.label), cls: pwCls(w, p, i),
        words: pwReal(w, p) ? '' : ', target of epoch ' + w.d.epoch, of: v => paShare(w.d.validators[v.info.vote_pubkey] || {}, p.key) }));
    const PART_MIN = 5e8;                   // (in the line of a row less than half a SOL is no part of a stake; the list of a part holds everybody who has it)
    // What a stake consists of, in one row of a list: a bar with a colour for every
    // part, and under it the amounts, each part in the same column in all rows.
    function cvPartsHtml(parts, v, on) {
        const list = parts.map((p, i) => ({ p, i, x: p.of(v) })).filter(r => r.x >= PART_MIN);
        if (!list.length) return '';
        const off = p => (on && p.key !== on ? ' is-off' : '');
        const paint = p => (p.paint ? ';' + p.paint : '');
        const amount = lamports => { const sol = lamportsToSol(lamports); return sol < 1e4 ? formatNumber(sol, 0) : cardSol(sol).text; };
        return '<div class="cv-vparts" style="--n:' + parts.length + '"><span class="bar" aria-hidden="true">' +
            list.map(r => '<i class="' + r.p.cls + off(r.p) + '" style="flex-grow:' + Math.max(1, Math.round(lamportsToSol(r.x))) + paint(r.p) + '"></i>').join('') + '</span>' +
            list.map(r => '<span class="it' + off(r.p) + '" style="grid-column:' + (r.i + 1) + '" data-cv-tip="' + escapeHtml(r.p.label + r.p.words + ': ' + formatNumber(lamportsToSol(r.x), 0) + ' SOL') + '">' + r.p.mark + '<b>' + amount(r.x) + '</b><small>' + escapeHtml(r.p.short) + '</small></span>').join('') + '</div>';
    }
    function cvPoolShares(group, epoch) {
        const block = document.getElementById('pool-why');
        if (!block) return;
        // (the programs of an owner are its tabs at the top)
        if (cvOwners.has(group)) { cvPw = null; pwPastDraw(); document.getElementById('pool-why-one').innerHTML = ''; block.style.display = 'none'; return; }
        const key = PW_FILES[group];
        const live = epoch === Number(latestEpochNumber);
        if (!key || !cvProgramsUrl) { cvPw = null; block.style.display = 'none'; return; }
        if (cvPw && cvPw.group === group && cvPw.epoch === epoch && cvPw.d) return;
        const mine = { group, epoch, key, d: null, part: poolDetailSortMode.startsWith('part:') ? poolDetailSortMode.slice(5) : '' };
        cvPw = mine;
        cvLoadParts(key).then(past => { mine.past = past; if (cvPw === mine && mine.d) { cvPoolSharesRender(); if (poolPartsCame) poolPartsCame(); } });
        // (a finished epoch has a file of its own; where there is none the block stays away)
        const file = live ? cvLoadProgram(key) : cvFetchJsonState(cvProgramsUrl + key + '/' + epoch + '.json').then(r => (r.state === 'ok' && r.data && r.data.validators ? r.data : null)).catch(() => null);
        Promise.all([file, cvLoadHow()]).then(([d]) => {
            if (cvPw !== mine) return;
            const parts = ((d && d.parts_total) || []).filter(p => p.lamports > 0);
            if (parts.length < 2) { block.style.display = 'none'; if (poolPartsCame) poolPartsCame(); return; }
            mine.d = d;
            mine.parts = parts;
            if (!parts.some(p => p.key === mine.part)) mine.part = '';     // (this epoch does not know the part)
            block.style.display = '';
            cvPoolSharesRender();
            if (poolPartsCame) poolPartsCame();
            cvOpenBlock(document.getElementById('pool-detail-view'));
        });
    }
    function cvPoolSharesRender() {
        const w = cvPw;
        if (!w || !w.d) return;
        const sum = w.parts.reduce((a, p) => a + p.lamports, 0);
        const how = (cvHow[w.key] || {}).parts || {};
        const share = p => p.lamports / sum * 100;
        const pct = p => formatNumber(share(p), share(p) < 10 ? 1 : 0) + '%';
        const lies = w.key === 'jito';
        const cls = (p, i) => pwCls(w, p, i);
        const mark = (p, i) => cvMark(w.group, { sign: cvPartSign(w.key, p.key), cls: cls(p, i) });
        const people = n => formatNumber(n, 0) + (n === 1 ? ' validator' : ' validators');
        document.getElementById('pool-why-title').innerHTML = 'What the stake is for <small class="cv-pg-lead is-kept">' + (lies ? 'epoch ' : 'targets of epoch ') + w.d.epoch + '</small>';
        const bar = w.parts.map((p, i) => '<button type="button" class="' + cls(p, i) + '" data-pw="' + escapeHtml(p.key) + '" style="flex-grow:' + Math.max(1, Math.round(share(p) * 10)) + '" aria-pressed="' + (w.part === p.key) + '" aria-label="' +
            escapeHtml(p.label + ', ' + pgSol(p.lamports) + ', ' + pct(p)) + '"></button>').join('');
        const keys = w.parts.map((p, i) => '<button type="button" class="cv-pw-key" data-pw="' + escapeHtml(p.key) + '" aria-pressed="' + (w.part === p.key) + '">' + mark(p, i) + '<span>' + escapeHtml(p.label) +
            '<small>' + (p.validators ? people(p.validators) : '') + '</small></span><b>' + pgSol(p.lamports) + '<small>' + pct(p) + '</small></b></button>').join('');
        const real = w.parts.some(p => p.kind === 'chain');
        let one = '<p class="cv-pw-hint">Choose a share to see how it is given and who gets it.</p>';
        const at = w.parts.findIndex(p => p.key === w.part);
        if (at >= 0) {
            const p = w.parts[at];
            const h = how[p.key];
            one = '<div class="cv-pw-one"><div class="cv-pw-head">' + mark(p, at) + '<b>' + escapeHtml(p.label) + '</b><span>' + pgSol(p.lamports) + (p.validators ? ' on ' + people(p.validators) : '') + '</span><span class="go"><button type="button" class="is-main" data-pw-list>Who gets it<i class="fas fa-arrow-down" aria-hidden="true"></i></button><button type="button" data-pw-clear><i class="fas fa-xmark" aria-hidden="true"></i>Show all shares</button></span></div>' +
                (h ? '<p>' + escapeHtml(h.what) + (h.how ? ' ' + escapeHtml(h.how) : '') + (isValidHttpUrl(h.link || cvHow[w.key].link) ? ' <a href="' + escapeHtml(h.link || cvHow[w.key].link) + '" target="_blank" rel="noopener noreferrer">The rules<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>' : '') + '</p>' : '') + '</div>';
        }
        document.getElementById('pool-why-body').innerHTML = '<div class="cv-pw"><div class="cv-pw-bar" role="group" aria-label="The shares of the pool">' + bar + '</div><div class="cv-pw-keys">' + keys + '</div></div>';
        document.getElementById('pool-why-one').innerHTML = '<div class="cv-pw' + (at >= 0 ? ' has-one' : '') + '">' + one +
            '<small class="cv-pw-note">' + (lies ? 'The stake on chain, sorted by the reason it is there.' : 'Hatched: targets set by the program. On chain the stake is not divided into these shares; it follows the targets step by step.' +
            (real ? ' Full colour: what the chain shows on top of them.' : '')) + '</small></div>';
        pwPastDraw();
        cvPoolSharesLight('');
    }
    // ---------- the shares of a pool over time (v3.19.0) ----------
    // The chart of every page once more, a layer for every share: what a pool
    // gave its stake for in every epoch that its program tells about. A share
    // that is chosen stands alone, with the number of its validators under it.
    const pwPast = new Map();               // key of a program -> promise of its parts.json
    function cvPartsFile(key) {
        if (!pwPast.has(key)) pwPast.set(key, cvFetchJsonState(cvProgramsUrl + key + '/parts.json').then(r => (r.state === 'ok' && r.data && (r.data.parts || []).length > 1 && (r.data.epochs || []).length ? r.data : null))
            .catch(() => { pwPast.delete(key); return null; }));
        return pwPast.get(key);
    }
    // (three epochs are a way, one or two are not)
    const cvLoadParts = key => cvPartsFile(key).then(d => (d && d.epochs.length > 2 ? d : null));
    function pwPastDraw(resized) {
        const box = document.getElementById('pool-why-land');
        const head = document.getElementById('pool-why-past-head');
        const w = cvPw;
        if (!box || !head || (resized && (!box.offsetParent || !box.__cvW || box.__cvW === box.clientWidth))) return;
        const d = w && w.d ? w.past : null;
        box.parentElement.hidden = !d;
        if (!d) { box.innerHTML = ''; return; }
        const theme = getComputedStyle(box);
        const color = i => { const own = /^var\((.+)\)$/.exec(PW_COLORS[i % 4]); return own ? theme.getPropertyValue(own[1]).trim() || '#0f8f83' : PW_COLORS[i % 4]; };
        const e0 = d.epochs[0];
        const n = d.epochs[d.epochs.length - 1] - e0 + 1;
        const list = d.parts.map((p, i) => ({ name: p.key, color: color(i), v: new Float64Array(n) }));
        const by = new Array(n).fill(null);
        const people = d.parts.map(() => new Array(n).fill(null));
        d.epochs.forEach((e, j) => {
            by[e - e0] = { epoch: e, ts: ((epochMap.get(e) || {}).metadata || {}).timestamp_utc || null, active: d.parts.reduce((a, p) => a + (p.lamports[j] || 0), 0), groups: [] };
            d.parts.forEach((p, i) => { list[i].v[e - e0] = p.lamports[j] || 0; people[i][e - e0] = p.lamports[j] > 0 ? p.validators[j] : null; });
        });
        // (an epoch that the program did not record: the land goes on, the words say it)
        for (let i = 1; i < n; i++) if (!by[i]) {
            by[i] = { epoch: e0 + i, ts: ((epochMap.get(e0 + i) || {}).metadata || {}).timestamp_utc || null, active: by[i - 1].active, groups: [], gap: true };
            list.forEach(l => { l.v[i] = l.v[i - 1]; });
        }
        const at = d.parts.findIndex(p => p.key === w.part);
        const lies = w.key === 'jito';
        head.innerHTML = '<b>' + (at < 0 ? 'How the shares changed' : escapeHtml(d.parts[at].label) + ' over time') + '</b><small>' + (lies ? '' : 'targets, ') + 'epoch ' + e0 + ' to ' + (e0 + n - 1) + '</small>';
        cvRenderLayers(box, { epochs: by.filter(Boolean), layers: { e0, n, list, by }, selectedEpoch: w.epoch, titleOf: key => (d.parts.find(p => p.key === key) || {}).label || key, markOf: key => cvMark(w.group, { sign: cvPartSign(w.key, key), cls: 'p' + (d.parts.findIndex(p => p.key === key) % 4) }),
            noteOf: (key, i) => { const x = people[d.parts.findIndex(p => p.key === key)][i]; return x ? ' on ' + formatNumber(x, 0) : ''; } }, {
            words: true, pick: at < 0 ? null : w.part, pickAttr: 'data-pw', seed: 'shares-' + w.key, onEpoch: cvPoolSelectEpoch, hatch: !lies && !(at >= 0 && d.parts[at].kind === 'chain'), air: 44, height: width => (width < 600 ? 170 : 200),
            strips: () => (at < 0 ? [] : [{ name: 'Validators', title: 'Validators', fmt: v => formatNumber(v, 0), v: people[at] }])
        });
    }
    // ---------- an owner and its programs (v3.29.0) ----------
    // They stand in one row of tabs at the very top of each of their pages, so
    // the way to a program and the way back are the same row in the same place.
    let cvOp = null;                        // { group, order }: the programs of the owner on the page, the largest first
    // sums: group -> [active stake, validators] in the epoch on the page
    function cvFamily(group, epoch, sums) {
        const box = document.getElementById('pool-family');
        const key = cvOwners.has(group) ? group : cvOwnerByGroup.get(group);
        const o = cvOwners.get(key);
        cvOp = null;
        if (!box) return;
        box.hidden = !o;
        if (!o) { box.innerHTML = ''; return; }
        const of = name => (sums.get(name) || [0, 0]);
        const parts = o.groups.map(p => ({ ...p, sol: of(p.group)[0] }));
        const all = parts.reduce((a, p) => a + p.sol, 0);
        const live = parts.filter(p => p.sol >= MIN_ACTIVE_STAKE).sort((a, b) => b.sol - a.sol);
        if (group === key && live.length > 1) cvOp = { group, order: live.map(p => p.group) };
        const pct = p => { const x = p.sol / all * 100; return x > 0 && x < 0.1 ? '<0.1%' : formatNumber(x, x < 10 ? 1 : 0) + '%'; };
        const tab = (name, label, words) => '<a class="cv-fam-tab' + (name === group ? ' is-on' : '') + '" data-cv-nav href="' + escapeHtml(poolHref(name, epoch)) + '"' + (name === group ? ' aria-current="page"' : '') + '>' +
            cvSourceLogoMini({ name, def: cvSourceDef(name) }, 96) + '<span><b>' + escapeHtml(label) + '</b><small>' + words + '</small></span></a>';
        box.setAttribute('aria-label', o.name + ' and its ' + cvPartWord(key));
        box.style.setProperty('--n', o.groups.length + 1);
        box.classList.toggle('is-odd', o.groups.length % 2 === 0);
        box.innerHTML = tab(key, o.name, '<span class="cv-fam-wide">' + (parts.length === 2 ? 'both ' : 'all ' + parts.length + ' ') + cvPartWord(key) + (all > 0 ? ', ' : '') + '</span>' + (all > 0 ? pgSol(all) : '')) +
            parts.map(p => tab(p.group, p.label || p.group, p.sol >= MIN_ACTIVE_STAKE ? pgSol(p.sol) + ', ' + pct(p) : 'no stake in epoch ' + epoch)).join('');
        // (the way back in the line under the header keeps the epoch as well)
        const up = subheaderEl && subheaderEl.querySelector('.cv-sub-owner');
        if (up && !up.hidden) up.setAttribute('href', poolHref(key, epoch));
    }

    // The share under the pointer, or the chosen one, stays bright.
    function cvPoolSharesLight(key) {
        const on = key || (cvPw && cvPw.part) || '';
        document.querySelectorAll('#pool-why-body [data-pw]').forEach(b => b.classList.toggle('is-off', !!on && b.getAttribute('data-pw') !== on));
        // (and its layer in the way of the shares)
        const land = document.getElementById('pool-why-land');
        const parts = key && land && cvPw && cvPw.past && !cvPw.part ? cvPw.past.parts.map(p => p.key) : null;
        if (land) {
            land.classList.toggle('has-hover', !!parts && parts.indexOf(key) >= 0);
            land.querySelectorAll('.cv-ly').forEach(l => l.classList.toggle('is-hover', !!parts && Number(l.getAttribute('data-ly')) === parts.indexOf(key)));
        }
    }
    function cvPoolSharesInit() {
        const block = document.getElementById('pool-why');
        if (!block) return;
        block.addEventListener('click', (e) => {
            const b = e.target.closest('[data-pw],[data-pw-clear],[data-pw-list]');
            if (!b || !cvPw) return;
            if (b.hasAttribute('data-pw-list')) {
                document.querySelector('#pool-detail-view .pool-validators-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
                return;
            }
            const k = b.getAttribute('data-pw') || '';
            const focus = b.hasAttribute('data-pw') ? (b.classList.contains('cv-pw-key') ? '.cv-pw-key' : '.cv-pw-bar button') + '[data-pw="' + b.getAttribute('data-pw') + '"]' : '';
            // (the share, its land and the order of the list below are one choice)
            if (poolPartPick) poolPartPick(cvPw.part === k ? '' : k);
            const back = focus && block.querySelector(focus);
            if (back) back.focus({ preventScroll: true });
        });
        const over = (e) => {
            const b = e.target.closest('[data-pw]');
            cvPoolSharesLight(b ? b.getAttribute('data-pw') : '');
        };
        block.addEventListener('pointerover', (e) => { if (e.pointerType !== 'touch') over(e); });
        block.addEventListener('pointerleave', () => cvPoolSharesLight(''));
        block.addEventListener('focusin', over);
        block.addEventListener('focusout', () => cvPoolSharesLight(''));
    }

    // ============================================================
    // STAKE CALCULATOR (v3.14.0): what new stake brings to a validator, way
    // by way. A staker who comes through a pool brings more than his own SOL:
    // the pool matches it or opens a share, and the program of the Foundation
    // adds half of everything that comes from others. The numbers are those
    // of the programs themselves (offers.json, once per epoch).
    // ============================================================
    let cvOffersUrl = null;                 // the manifest names the file; without it there is no calculator
    let cvOffers = null;                    // program -> { epoch, asks, slots, offers }
    let cvIncome = null;                    // { epoch, per, inflation, mev, block }: what 1,000 SOL of stake bring in an epoch, in SOL, the average of the network
    let cvOffersPromise = null;
    const CA_CROWD_MAX = 60;
    let cvCa = { sol: 1000, crowd: 0 };     // SOL of the staker; validators that share the elite part of The Vault
    function cvLoadOffers() {
        if (!cvOffersUrl) return Promise.resolve(null);
        if (!cvOffersPromise) {
            cvOffersPromise = cvFetchJsonState(cvOffersUrl).then(r => {
                cvOffers = r.state === 'ok' && r.data && r.data.programs ? r.data.programs : null;
                cvIncome = (cvOffers && r.data.income && r.data.income.per > 0 && r.data.income) || null;
                if (!cvOffers) cvOffersPromise = null;
                return cvOffers;
            }).catch(() => { cvOffersPromise = null; return null; });
        }
        return cvOffersPromise;
    }
    const caOffer = (key, part) => (((cvOffers || {})[key] || {}).offers || []).find(o => o.key === part) || null;
    const caAsk = (key, ask) => (((cvOffers || {})[key] || {}).asks || []).find(o => o.key === ask) || null;
    const caSlot = (key, part) => (((cvOffers || {})[key] || {}).slots || []).find(o => o.key === part) || null;
    const caSol = n => formatNumber(n, n < 10 ? 1 : 0) + ' SOL';
    // What a validator has of every program today, in SOL.
    function caState(m) {
        const slot = cvProgramsCache.get(m.vote);
        const P = (slot && slot.programs) || {};
        const last = key => {
            const list = (P[key] && P[key].epochs) || [];
            const r = list[list.length - 1];
            return r && r.epoch >= Number(latestEpochNumber) - PG_LAG ? r : null;
        };
        const part = (r, key) => paShare(r, key) / 1e9;
        const check = (r, key) => (r.checks || []).find(c => c.key === key) || null;
        const row = cvFindLiveRow(m.vote);
        const total = row ? (row.totals.total_active_lamports || 0) / 1e9 : 0;
        const s = last('sfdp'), j = last('jpool'), v = last('vault'), b = last('blaze'), t = last('jito');
        const others = s && check(s, 'third_party_stake');
        const bond = j && check(j, 'bond');
        const health = j && check(j, 'bond_health');
        return {
            total,
            sfdp: s && s.target > 0 ? { others: others ? Number(others.value) : Math.max(0, total - (s.actual || 0) / 1e9), matching: part(s, 'matching') } : null,
            jpool: { direct: j ? part(j, 'direct') : 0, matching: j ? part(j, 'matching') : 0, slot: !!j && / slot$/.test(j.label || '') && !/^No /.test(j.label), bond: !!bond && bond.ok, health: health ? Number(health.value) : null },
            vault: { known: !!v && v.state === 'in', approved: v && typeof v.approved === 'boolean' ? v.approved : null, directed: v ? part(v, 'directed') : 0, leader: !!v && part(v, 'leaders') > 0, elite: v ? part(v, 'performance') : 0 },
            blaze: { known: !!b && b.state === 'in' && b.label !== 'Not eligible at the moment' },
            jito: t ? { seat: t.state === 'in', ahead: t.ahead || null, share: part(t, 'share') } : null
        };
    }
    // Half a SOL for every SOL of others, up to the cap of the program.
    function caMatch(st, y) {
        const o = caOffer('sfdp', 'matching');
        if (!st.sfdp || !o || !(o.rate > 0)) return 0;
        const cap = o.cap ? o.cap / 1e9 : Infinity;
        const limit = Number((caAsk('sfdp', 'third_party_stake') || {}).limit) || Infinity;
        const of = n => (n > limit ? 0 : Math.min(cap, n * o.rate));
        // (what it matches already counts, the stake of others is known a little less exactly)
        return Math.max(0, Math.min(cap - (st.sfdp.matching || 0), of(st.sfdp.others + y) - of(st.sfdp.others)));
    }
    // Every way a staker can take, with what each one adds on top of his SOL.
    function caWays(st, x) {
        const ways = [];
        const add = (key, group, pool, more) => ways.push({ key, group, own: x, pool, found: caMatch(st, x + pool), need: '', note: '', ...more });
        add('native', '', 0, {});
        const jm = caOffer('jpool', 'matching');
        if (jm && jm.basis > 0) {
            // The matching stake of JPool is one sum, shared by all direct stake:
            // more direct stake, a lower rate for everybody.
            const j = st.jpool;
            const sum = jm.total / 1e9;
            const rate = sum / (jm.basis / 1e9 + x);
            const whole = ((cvOffers.jpool.offers || []).reduce((a, o) => a + (o.total || 0), 0) / 1e9) * 0.05;
            const enough = (j.direct + x) * 1e9 >= (jm.entry || 0);
            const plus = enough ? Math.max(0, Math.min(whole, (j.direct + x) * rate) - j.matching) : 0;
            const free = caSlot('jpool', 'direct');
            const open = free && free.seats > free.taken ? formatNumber(free.seats - free.taken, 0) + ' of ' + formatNumber(free.seats, 0) + ' for direct stake are free' : '';
            const need = j.slot && j.bond && j.health !== null && j.health < 50 ? 'a healthy bond, this one stands at ' + formatNumber(j.health, 0) + '%'
                : (j.slot && j.bond ? '' : (j.slot ? 'a bond' : (j.bond ? 'a slot' : 'a bond and a slot')) + (!j.slot && open ? ', ' + open : ''));
            add('jpool', 'JPOOL_POOL', plus, { need, note: enough ? '' : 'The pool matches from ' + caSol((jm.entry || 0) / 1e9) + ' of direct stake on.', rate });
        }
        const vl = caOffer('vault', 'leaders');
        if (vl && vl.each > 0) {
            const v = st.vault;
            const entry = (vl.entry || 0) / 1e9;
            const each = vl.each / 1e9;
            const no = v.approved === false || (!v.leader && v.approved === null && v.directed > entry * 1.02);
            const step = Math.ceil(entry - v.directed + 1);
            const plus = v.leader || no ? 0 : (v.directed + x > entry ? each : 0);
            add('vault', 'VAULT_POOL', plus, {
                need: v.leader ? '' : (v.known && !no ? '' : 'an approval of the pool'),
                note: v.leader ? 'It is among the ' + formatNumber(vl.validators, 0) + ' direct stake leaders already: ' + caSol(v.directed) + ', the last one has ' + caSol(entry) + '.'
                    : (no || plus ? '' : 'From ' + caSol(step) + ' on it would join the direct stake leaders and get ' + caSol(each) + '.'),
                step: !no && !v.leader && !plus ? step : 0
            });
        }
        const bc = caOffer('blaze', 'custom');
        if (bc && bc.rate > 0) add('blaze', 'BLAZESTAKE', Math.max(0, x * (bc.rate - 1)), { need: st.blaze.known ? '' : 'a place in its set', rate: bc.rate });
        ways.forEach(w => { w.sum = w.own + w.pool + w.found; });
        // (what works today comes first, what asks for one more step after it)
        return ways.sort((a, b) => Number(!!a.need) - Number(!!b.need) || b.sum - a.sum || (a.key === 'native' ? 1 : -1));
    }
    // The seat in the Jito pool asks for BAM, the largest part of The Vault for
    // blocks of one's own: one validator can have only one of the two.
    function caDuelHtml(st) {
        const e = caOffer('vault', 'performance');
        const share = caOffer('jito', 'share');
        const T = (cvHow.ways || {}).duel;
        if (!e || !(e.total > 0) || !share || !T || !(st.vault.known || st.vault.elite > 0) || !st.jito) return '';
        const a = st.jito.ahead;
        const next = share.next && share.next.each ? share.next.each / 1e9 : 0;
        const seat = (a && a.ok && a.share ? a.share / 1e9 : 0) || (a && a.ok && next) || (st.jito.seat && !a ? st.jito.share : 0) || next || share.each / 1e9;
        const total = e.total / 1e9;
        const now = e.validators || 1;
        const min = now + (st.vault.elite > 0 ? 0 : 1);
        const n = Math.max(min, Math.min(CA_CROWD_MAX, cvCa.crowd || min));
        const elite = total / n;
        const even = Math.floor(total / seat);
        const top = Math.max(seat, total / min);
        const row = (group, label, sol, cls, sub) => '<div class="cv-ca-side"><span class="who">' + cvSourceLogoMini(cvTlSource(group), 96) + '<span><b>' + label + '</b><small>' + sub + '</small></span></span><b class="sum">' + formatNumber(sol, 0) + ' SOL</b>' +
            '<div class="bar" aria-hidden="true"><i class="' + cls + '" style="width:' + Math.max(1, Math.min(100, sol / top * 100)).toFixed(2) + '%"></i></div></div>';
        const at = v => ((Math.min(CA_CROWD_MAX, Math.max(min, v)) - min) / (CA_CROWD_MAX - min) * 100).toFixed(2);
        const mark = (v, words, cls) => (v >= min && v <= CA_CROWD_MAX ? '<span class="' + cls + '" style="left:' + at(v) + '%"><b>' + v + '</b> ' + words + '</span>' : '');
        const better = elite > seat;
        return '<section class="cv-ca-duel"><h5>' + escapeHtml(T.label) + '</h5><p>' + escapeHtml(T.what) + '</p>' +
            row('JITO_POOL', 'A seat in the Jito pool', seat, 'p1', a && !a.ok ? 'by the numbers of today it would not have one' : (share.next && share.next.epoch ? 'from epoch ' + share.next.epoch : 'today')) +
            row('VAULT_POOL', 'Elite performance of The Vault', elite, 'p0', formatNumber(total, 0) + ' SOL for ' + n + ' validators') +
            '<div class="cv-ca-slide"><label for="cv-ca-crowd">Validators that share elite performance</label><output>' + n + '</output><input type="range" id="cv-ca-crowd" min="' + min + '" max="' + CA_CROWD_MAX + '" step="1" value="' + n + '" style="--at:' + at(n) + '%">' +
            '<div class="cv-ca-marks" aria-hidden="true">' + mark(even, 'both are equal', 'even') + '</div></div>' +
            '<p class="say"><b>' + (better ? 'With ' + n + ' validators elite performance brings ' + caSol(elite - seat) + ' more than the seat.' : 'With ' + n + ' validators the seat brings ' + caSol(seat - elite) + ' more.') + '</b> ' +
            formatNumber(now, 0) + (now === 1 ? ' validator shares' : ' validators share') + ' it in epoch ' + (cvOffers.vault.epoch || '') + '. From ' + (even + 1) + ' validators on, the seat is worth more.</p><small>' + escapeHtml(T.not_counted || '') + '</small></section>';
    }
    function cvPoolAheadInit() {
        cvPoolSharesInit();
        cvRmInit();
        const block = document.getElementById('pool-ahead');
        const page = document.getElementById('pool-detail-view');
        if (!block || !page) return;
        page.addEventListener('click', (e) => {
            const go = e.target.closest('[data-pa-go]');
            if (go) { block.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); return; }
            const v = e.target.closest('[data-pa-view]');
            if (v && cvPa) { cvPa.view = v.getAttribute('data-pa-view'); cvPa.words = ''; cvPa.reason = ''; cvPoolAheadRender(); return; }
            const why = e.target.closest('[data-pa-reason]');
            if (why && cvPa) { const k = why.getAttribute('data-pa-reason'); cvPa.reason = cvPa.reason === k ? '' : k; cvPoolAheadRender(); }
        });
        block.addEventListener('input', debounce((e) => { if (cvPa && e.target.id === 'pool-ahead-find') { cvPa.words = e.target.value; cvPoolAheadRender(); } }, 80));
    }

    // ---------- wiring (called once from main) ----------
    function cvVdInit() {
        const view = document.getElementById('validator-detail-view');
        const sel = document.getElementById('validator-epoch-select');
        if (!view || !sel) return;
        sel.addEventListener('change', () => {
            if (!cvVd) return;
            cvVd.selectedEpoch = Number(sel.value);
            cvVdWriteUrl();
            cvVdRenderEpoch();
        });
        view.addEventListener('click', (e) => {
            const t = e.target;
            const auxBtn = t.closest('#cv-vd-aux-toggle button[data-aux]');
            if (auxBtn) {
                cvAuxChart = auxBtn.getAttribute('data-aux') === 'rank' ? 'rank' : 'accounts';
                safeStorage.setItem('validatorAuxChart', cvAuxChart);
                if (cvVd) cvVdRenderEpoch();
                return;
            }
            const viewBtn = t.closest('#cv-vd-view-toggle button[data-view]');
            if (viewBtn) {
                cvSourcesView = CV_VIEWS.indexOf(viewBtn.getAttribute('data-view')) >= 0 ? viewBtn.getAttribute('data-view') : 'table';
                safeStorage.setItem('validatorSourcesView', cvSourcesView);
                cvCardOrder = null;
                cvVdRerenderPools();
                return;
            }
            const sortEl = t.closest('[data-src-sort]');
            if (sortEl) {
                // One order for the table and the cards; a second click flips it.
                const key = sortEl.getAttribute('data-src-sort');
                // (a click on a button that is not lit, as when the cards kept an
                // older order, sorts again without flipping)
                if (cvSort.key === key && key !== 'category' && cvBarKey === key) cvSort.dir = cvSort.dir === 'desc' ? 'asc' : 'desc';
                else if (cvSort.key !== key) cvSort = { key, dir: key === 'name' ? 'asc' : 'desc' };
                cvCardOrder = null;
                cvVdRerenderPools();
                return;
            }
            const epochBtn = t.closest('[data-cv-epoch]');
            if (epochBtn) {
                e.preventDefault();
                cvVdSelectEpoch(Number(epochBtn.getAttribute('data-cv-epoch')), true);
                if (!epochBtn.hasAttribute('data-cv-stay')) window.scrollTo({ top: 0, behavior: 'smooth' });
                return;
            }
            // A slice or a legend row of the donut narrows the pools below to
            // that pool, the way the pool page donut narrows its table.
            const poolPick = t.closest('[data-cv-pool]');
            if (poolPick) {
                const name = poolPick.getAttribute('data-cv-pool');
                cvPoolFilter = cvPoolFilter === name ? null : name;
                cvCardOrder = null;
                if (window.hidePoolTooltip) window.hidePoolTooltip();
                cvVdRerenderPools();
                return;
            }
            if (t.closest('[data-cv-pool-clear]')) {
                cvPoolFilter = null;
                cvCardOrder = null;
                cvVdRerenderPools();
                return;
            }
            const scopeBtn = t.closest('#cv-vd-scope button[data-scope]');
            if (scopeBtn) {
                cvShowPastPools = scopeBtn.getAttribute('data-scope') === 'all';
                cvCardOrder = null;
                safeStorage.setItem('validatorShowPastPools', cvShowPastPools ? '1' : '0');
                cvVdRerenderPools();
                return;
            }
            const loadBtn = t.closest('#cv-vd-load-counts');
            if (loadBtn) {
                // Stake accounts per pool of a past epoch live only in its full snapshot.
                const epoch = cvVd ? cvVd.selectedEpoch : null;
                if (epoch === null) return;
                loadBtn.disabled = true;
                loadBtn.textContent = 'Loading...';
                loadEpochFull(Number(epoch)).then(full => {
                    if (!cvVd || cvVd.selectedEpoch !== epoch) return;
                    if (full) {
                        cvVdRenderEpoch();
                    } else {
                        loadBtn.disabled = false;
                        loadBtn.textContent = 'Could not load, try again';
                    }
                });
                return;
            }
            const pgGo = t.closest('[data-pg-go]');
            if (pgGo) { rmOpen(pgGo.getAttribute('data-pg-go'), true); return; }
            if (t.closest('[data-tl-go]')) {
                const block = view.querySelector('[data-block="timeline"]');
                if (block) block.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
                return;
            }
            const tlBtn = t.closest('#cv-vd-changes-more, [data-tl-filter], [data-tl-pick]');
            if (tlBtn) {
                if (tlBtn.hasAttribute('data-tl-filter')) { cvTl.filter = tlBtn.getAttribute('data-tl-filter'); cvTl.shown = TL_FIRST; }
                else if (tlBtn.hasAttribute('data-tl-pick')) { const p = tlBtn.getAttribute('data-tl-pick'); cvTl.pick = p && p !== cvTl.pick ? p : null; cvTl.shown = TL_FIRST; }
                else cvTl.shown += 40;
                if (cvVd) cvVdRenderChanges(cvVd);
                return;
            }
            const mainLink = t.closest('a[data-cv-main]');
            if (mainLink) {
                if (!cvPlainClick(e)) return;
                e.preventDefault();
                const section = document.getElementById('breadcrumb-section');
                if (section) section.click();
                return;
            }
            const card = cvPinTarget(t);
            if (card) {
                // (a link inside what is pinned - the name of a staker in the
                // table on a phone - does not navigate on a plain tap; a new
                // tab or a new window is still the link's own)
                const link = t.closest('a[href]');
                if (link && card.contains(link)) {
                    if (!cvPlainClick(e)) return;
                    e.preventDefault();
                }
                cvVdPinTip(card);
                return;
            }
            const wrap = t.closest('.desc-wrap');
            if (wrap && wrap.dataset.collapsible === '1') {
                const collapsed = wrap.classList.toggle('collapsed');
                wrap.setAttribute('aria-expanded', String(!collapsed));
            }
        });
        view.addEventListener('keydown', (e) => {
            if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('desc-wrap') &&
                e.target.dataset.collapsible === '1') {
                e.preventDefault();
                const collapsed = e.target.classList.toggle('collapsed');
                e.target.setAttribute('aria-expanded', String(!collapsed));
            }
        });
        // A pinned tooltip leaves on a click elsewhere, a scroll or Escape.
        document.addEventListener('click', (e) => {
            if (!cvPinnedTip || !e.target.closest) return;
            if (e.target.closest('#cv-pinned-tip') || cvPinTarget(e.target)) return;
            cvVdUnpinTip();
        });
        window.addEventListener('scroll', cvVdUnpinTip, { passive: true });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') cvVdUnpinTip(); });
        const tlBody = document.getElementById('cv-vd-changes-body');
        const tlChart = document.getElementById('cv-tl-chart');
        if (tlBody && tlChart) {
            let lit = null;
            tlBody.addEventListener('pointerover', (e) => {
                const row = e.pointerType === 'mouse' && e.target.closest ? e.target.closest('.cv-tl-row') : null;
                if (row === lit || !tlChart.__cvLayers || !tlChart.__cvLayers.layers) return;
                lit = row;
                const L = tlChart.__cvLayers.layers;
                const k = row && row.hasAttribute('data-tl-name') ? L.list.findIndex(l => l.name === row.getAttribute('data-tl-name')) : -1;
                cvLayersAt(tlChart, row ? Math.min(L.n - 1, Number(row.getAttribute('data-tl-epoch')) + 1 - L.e0) : null, k >= 0 ? k : null, true);
            });
            tlBody.addEventListener('pointerleave', () => { lit = null; if (tlChart.__cvLayers && tlChart.__cvLayers.layers) cvLayersAt(tlChart, null); });
        }
        // A pool page opened from here arrives with ?find=<vote>; once the
        // visitor edits the pool search, the parameter no longer describes
        // the page and leaves the URL.
        const dropFind = () => {
            const p = new URLSearchParams(window.location.search);
            if (!p.has('find')) return;
            p.delete('find');
            window.history.replaceState({}, '', window.location.pathname + (p.toString() ? '?' + p.toString() : ''));
        };
        const poolSearch = document.getElementById('pool-validators-search');
        const poolClear = document.getElementById('pool-validators-search-clear');
        if (poolSearch) poolSearch.addEventListener('input', dropFind);
        if (poolClear) poolClear.addEventListener('click', dropFind);
    }

    // ============================================
    // ============================================
    async function main() {
        // A reload or a return from another site starts at the top: the page
        // is rebuilt from data, so an offset restored by the browser would
        // land on another place. The browser's own restoring is switched
        // off while the page loads and comes back for Back and Forward
        // inside the app.
        try {
            if ('scrollRestoration' in window.history) {
                window.history.scrollRestoration = 'manual';
                const restoreAuto = () => setTimeout(() => {
                    try { window.history.scrollRestoration = 'auto'; } catch (_) { /* ignore */ }
                }, 1500);
                if (document.readyState === 'complete') restoreAuto();
                else window.addEventListener('load', restoreAuto, { once: true });
            }
        } catch (_) { /* older browsers */ }
        const loader = document.getElementById('sofzp-loader-overlay');
        document.getElementById('stake-pool-dashboard').classList.add('is-loading');

        document.getElementById('summary-container').innerHTML = 
            '<div class="sp-summary-card total-stake-card"><div class="skeleton skeleton-text-small" style="width: 30%;"></div><div class="skeleton skeleton-text" style="height: 100px;"></div></div>';
        
        document.getElementById('groups-grid-container').innerHTML = '<div class="sp-groups-grid">' +
            Array(3).fill('<div class="sp-block sp-group-card"><div class="card-header"><div class="skeleton skeleton-img"></div><div style="flex:1;"><div class="skeleton skeleton-text"></div></div></div><div class="card-body"><div class="card-stats"><div class="stat-item"><div class="skeleton skeleton-text-small"></div><div class="skeleton skeleton-text"></div></div><div class="stat-item"><div class="skeleton skeleton-text-small"></div><div class="skeleton skeleton-text"></div></div></div></div></div>').join('') + '</div>';
        
        // (without a choice of his own a visitor gets the theme of his system, which the head of the page has set already)
        applyTheme(safeStorage.getItem('siteTheme') || safeStorage.getItem('dashboardTheme') || document.documentElement.getAttribute('data-theme') || 'light');

        const urlState = getUrlState();
		if (urlState.search) {
			searchQuery = urlState.search;
		}
        const rkAsked = new URLSearchParams(window.location.search);
        if (urlState.tab === 'validators' && /^[A-Z0-9_]{2,40}$/.test(rkAsked.get('from') || '')) {
            cvRk = { group: rkAsked.get('from'), part: rkAsked.get('part') || '', epoch: null, d: null, parts: [], by: new Map() };
            validatorsSortMode = 'from';
        }
        if (urlState.sort && ['stake', 'validators', 'activating', 'deactivating', 'change', 'name', 'category'].includes(urlState.sort)) {
            currentSortMode = urlState.sort;
        }

        const fetched = await fetchAllFromManifest();

        if (!fetched || !fetched.latestData) {
            console.error('[stake-dashboard] Failed to load data from any source.');
            document.getElementById('stake-pool-dashboard').innerHTML = 
                '<div style="text-align:center; padding: 40px 20px; color: #fff; max-width: 600px; margin: 0 auto;">' +
                  '<h3 style="color:#ff6b6b; margin-bottom: 16px;">Could not load StakeMap data</h3>' +
                  '<p style="color:#ccc; line-height: 1.6; margin-bottom: 16px;">' +
                    'The browser could not reach the data servers (<code style="background:#333;padding:2px 6px;border-radius:3px;">raw.githubusercontent.com</code> and ' +
                    '<code style="background:#333;padding:2px 6px;border-radius:3px;">data.stakemap.info</code>) ' +
                    'in time. This usually happens when:' +
                  '</p>' +
                  '<ul style="color:#ccc; text-align: left; line-height: 1.8; max-width: 500px; margin: 0 auto;">' +
                    '<li>Security software is inspecting HTTPS traffic</li>' +
                    '<li>A corporate firewall or DNS filter blocks these hosts</li>' +
                    '<li>An ad-blocker or privacy extension has overly broad rules</li>' +
                    '<li>The internet connection is unstable or very slow</li>' +
                    '<li>ISP-level filtering (rare)</li>' +
                  '</ul>' +
                  '<p style="color:#ccc; margin-top: 20px;">' +
                    'Try a different browser or network, or pause the security software for a moment. ' +
                    '<br>You can also <a href="javascript:location.reload()" style="color:#4a90ff;">refresh</a> the page.' +
                  '</p>' +
                '</div>';
            if (loader) loader.classList.add('hidden');
            return;
        }

        latestPoolDefinitions = signsAhead(fetched.latestData.pool_definitions || []);
        if (fetched.latestData.entities) cvSetOwners(fetched.latestData.entities);
        cvProofs = fetched.latestData.proofs || {};
        // (a program that has the bare name of its owner in the registry says which one it is)
        latestPoolDefinitions.forEach(d => { const o = cvOwners.get(cvFolds(d.group)); if (o && cleanText(d.long_name) === o.name) d.long_name = o.name + (/\)$/.test(o.name) ? ', ' : ' ') + cvPartLabel(d.group).replace(/^[A-Z](?=[a-z]+ [a-z])/, c => c.toLowerCase()); });
        
        // Bug 8: "OTHER" is an aggregate of uncategorized stakes, not a real pool
        // from stakepools_list.csv. Add a synthetic definition so it can be opened
        // like any other pool (with validators, charts, dynamics), even though its
        // data repo entry does not exist.
        if (!latestPoolDefinitions.find(p => p.group === 'OTHER')) {
            latestPoolDefinitions.push({
                group: 'OTHER',
                short_name: 'Other Stakes',
                long_name: 'Other Stakes',
                category: 'OTHER',
                description: 'Aggregate of all stakes that do not match any defined pool or stakeholder category. This includes validators that are not captured by other groups rules or keys.',
                image: '',
                url: '',
                type: '',
                public_key: ''
            });
        }
        
        // (an address that asks for the top of a pool nobody knows shows everybody)
        if (cvRk && !latestPoolDefinitions.some(d => d.group === cvRk.group)) { cvRk = null; validatorsSortMode = 'active-stake'; }
        buildCanonicalKeyGroup(latestPoolDefinitions);
        nameRemap = appHistory ? new Map(Object.entries(appHistory.h.name_remap || {})) : createNameRemap(latestPoolDefinitions, allEpochData);
        invalidateGroupResolution();
        
        // Block B: scan logo variants for the initial theme now that pool defs
        // are loaded. applyTheme() at page init ran before data was available,
        // so the variant cache was empty then. Rendering functions will place
        // default URLs as img.src; once the scan finishes, refreshAllPoolLogos
        // swaps in any _light/_dark variants that actually exist on GitHub.
        const initialIsDark = document.body.classList.contains('dark-theme-body');
        scanLogoVariants(initialIsDark, () => refreshAllPoolLogos(initialIsDark));

        const historicByPool = fetched.historicData.byPool;
        cvHistoric = fetched.historicData;
        for (const [oldName, newName] of nameRemap.entries()) {
            if (historicByPool[oldName]) {
                if (!historicByPool[newName]) {
                    historicByPool[newName] = [];
                }
                historicByPool[newName].push(...historicByPool[oldName]);
                historicByPool[newName].sort((a, b) => a.epoch - b.epoch);
                delete historicByPool[oldName];
            }
        }

        const epochSelect = document.getElementById('epoch-select');
        const epochs = fetched.epochs.slice().sort((a, b) => b - a);
        epochSelect.innerHTML = epochs.map(e => 
            `<option value="${e}">${e}${e === latestEpochNumber ? ' (latest)' : ''}</option>`
        ).join('');
        
        let initialEpoch;
        if (urlState.epoch === 'latest') {
            initialEpoch = latestEpochNumber;
        } else if (!urlState.validator && urlState.epoch && epochMap.has(Number(urlState.epoch))) {
            initialEpoch = Number(urlState.epoch);
        } else {
            initialEpoch = latestEpochNumber;
        }
        epochSelect.value = initialEpoch;

        const initialTab = urlState.tab && ['pools', 'validators', 'docs'].concat(cvEventsUrl ? ['timeline'] : []).includes(urlState.tab) 
            ? urlState.tab 
            : 'pools';
        
        setActiveSortButton(currentSortMode);
        activateTab(initialTab);
        switchToEpochWithLazyLoad(initialEpoch, fetched.historicData);

        if (loader) {
            loader.classList.add('hidden');
        }
        document.getElementById('stake-pool-dashboard').classList.remove('is-loading');
        // A plain visit starts at the top. A link that names another tab (or a
        // reload on that tab) starts at the tab bar, where its content begins.
        if (!urlState.validator && !new URLSearchParams(window.location.search).get('pool')) {
            // (an address that asks for the map or the table leads there)
            if (initialTab === 'pools' && POOLS_VIEWS.indexOf(poolsViewAsked) < 0) {
                window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
            } else {
                requestAnimationFrame(() => requestAnimationFrame(() => {
                    if (initialTab === 'pools') { cvHold(document.getElementById('pools-tools')); return; }
                    const tabsNavAtLoad = document.querySelector('.sp-tabs-nav');
                    if (tabsNavAtLoad) tabsNavAtLoad.scrollIntoView({ behavior: 'instant', block: 'start' });
                }));
            }
        }

        // ============================================
        // EVENT LISTENERS
        // ============================================
        document.getElementById('sorting-bar').addEventListener('click', (e) => {
            const btn = e.target.closest('.sort-btn');
            if (!btn) return;
            
            const mode = btn.getAttribute('data-sort');
            if (!mode) return;
            setPoolsSort(mode);
        });

        epochSelect.addEventListener('change', () => {
            const selectedEpoch = epochSelect.value;
            const epochForUrl = (Number(selectedEpoch) === Number(latestEpochNumber)) ? 'latest' : selectedEpoch;
            setUrlState({ 
                tab: document.querySelector('.sp-tab-link.active')?.getAttribute('data-tab') || 'pools', 
                sort: currentSortMode, 
                epoch: epochForUrl,
        		search: searchQuery || null 
            });
            switchToEpochWithLazyLoad(selectedEpoch, fetched.historicData);
        });
        
        // The tabs are links: a plain click switches the tab in place, a
        // click with a modifier key is left to the browser (a new tab).
        document.querySelectorAll('.sp-tab-link').forEach(link => {
            link.addEventListener('click', (e) => {
                if (!cvPlainClick(e)) return;
                e.preventDefault();
                const targetTab = e.currentTarget.getAttribute('data-tab');
                activateTab(targetTab, { scroll: true });
            });
        });

        const grid = document.getElementById('groups-grid-container');
        
        grid.addEventListener('click', (event) => {
            // The one-line description opens and closes in place.
            const desc = event.target.closest('.cv-pc-desc');
            if (desc && !desc.classList.contains('is-short')) {
                const open = desc.classList.toggle('is-open');
                desc.setAttribute('aria-expanded', String(open));
            }
        });
        
        grid.addEventListener('keydown', (e) => {
            if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('cv-pc-desc') &&
                !e.target.classList.contains('is-short')) {
                e.preventDefault();
                const open = e.target.classList.toggle('is-open');
                e.target.setAttribute('aria-expanded', String(open));
            }
        });

        const breadcrumbThemeToggle = document.getElementById('theme-toggle-breadcrumb');
        if (breadcrumbThemeToggle) {
            breadcrumbThemeToggle.addEventListener('change', (e) => {
                const newTheme = e.target.checked ? 'dark' : 'light';
                // Write to site-wide key first; keep legacy key in sync so
                // any old code paths still work and a downgrade is harmless.
                safeStorage.setItem('siteTheme', newTheme);
                safeStorage.setItem('dashboardTheme', newTheme);
                applyTheme(newTheme);
            });
        }

        // Watch for theme changes triggered outside this script (e.g. site
        // Header toggle setting data-theme on <html>). Same-tab storage events
        // do not fire, so MutationObserver is the reliable signal here.
        const themeObserver = new MutationObserver(() => {
            const externalTheme = document.documentElement.getAttribute('data-theme') || 'light';
            const currentlyDark = document.body.classList.contains('dark-theme-body');
            const externalIsDark = externalTheme === 'dark';
            if (externalIsDark !== currentlyDark) {
                applyTheme(externalTheme);
            }
        });
        themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme'],
        });

        // After a resize the one-line descriptions are checked again, when the width of the grid has changed.
        let descGridWidth = 0;
        const refreshDescCollapsers = debounce(() => {
            const root = document.getElementById('groups-grid-container');
            if (!root || !root.clientWidth || root.clientWidth === descGridWidth) return;
            descGridWidth = root.clientWidth;
            markShortDescriptions(root);
        }, 200);
        
        // ============================================
        // ============================================
        
        async function showPoolDetail(poolGroup, opts) {
            // opts.history: the URL is already written (Back, Forward, a link), nothing is pushed.
            const viaHistory = !!(opts && opts.history);
            if (!viaHistory) cvRememberMainScroll();
            hideValidatorDetail();
            currentPoolGroup = poolGroup;
            
            document.getElementById('main-dashboard-view').style.display = 'none';
            document.getElementById('pool-detail-view').style.display = 'block';
            
            const detailSep = document.querySelector('.breadcrumb-detail-sep');
            const breadcrumbCurrent = document.getElementById('breadcrumb-current');
            if (detailSep) detailSep.style.display = 'inline';
            if (breadcrumbCurrent) breadcrumbCurrent.style.display = 'inline';
            
            const breadcrumbSection = document.getElementById('breadcrumb-section');
            if (breadcrumbSection) {
                breadcrumbSection.textContent = 'Pools';
                breadcrumbSection.dataset.tab = 'pools';
            }
            
            const poolDef = cvDefOf(poolGroup);
            if (!poolDef) {
                console.error('Pool not found:', poolGroup);
                showMainDashboard();
                return;
            }
            
            if (breadcrumbCurrent) breadcrumbCurrent.textContent = poolDef.long_name || poolDef.short_name;
            
            const poolImage = document.getElementById('pool-detail-image');
            const poolImageContainer = poolImage?.parentElement;
            if (isValidHttpUrl(poolDef.image)) {
                // Block B: resolve logo for current theme (uses cache if known).
                const isDarkTheme = document.body.classList.contains('dark-theme-body');
                poolImage.dataset.logoIso = '256';
                poolImage.src = resolveLogoUrlSync(poolDef.image, isDarkTheme, 256);
                poolImage.dataset.logoDefault = poolDef.image;
                poolImage.alt = poolDef.long_name || poolDef.short_name;
                poolImage.style.display = '';
                // Remove any previously injected SVG fallback
                const existingSvg = poolImageContainer?.querySelector('.pool-detail-svg-fallback');
                if (existingSvg) existingSvg.remove();
                poolImageContainer?.querySelectorAll(':scope > img[data-logo-stem]').forEach(n => n.remove());
            } else {
                // Bug 8: OTHER (and any pool without image) - show SVG fallback in the
                // same slot so layout stays consistent.
                poolImage.style.display = 'none';
                poolImage.removeAttribute('src');
                if (poolImageContainer) {
                    let svgWrap = poolImageContainer.querySelector('.pool-detail-svg-fallback');
                    if (!svgWrap) {
                        svgWrap = document.createElement('div');
                        svgWrap.className = 'pool-detail-image pool-detail-svg-fallback';
                        poolImageContainer.insertBefore(svgWrap, poolImage);
                    }
                    // "Other Stakes" has a sprite of its own: it stands on the
                    // plot next to the glyph, which stays as the fallback.
                    poolImageContainer.querySelectorAll(':scope > img[data-logo-stem]').forEach(n => n.remove());
                    svgWrap.innerHTML = OTHER_GROUP_SVG;
                    if (isRest(poolGroup)) svgWrap.insertAdjacentHTML('beforebegin', otherIsoImg(256));
                }
            }
            
            document.getElementById('pool-detail-name').textContent = poolDef.long_name || poolDef.short_name;
            poolSubheaderSet(poolDef);
            cvPoolTimeline(poolGroup);
            const about = document.getElementById('pool-detail-description');
            about.textContent = cleanText(poolDef.description);
            // Where the name of this staker can be looked up: proofs of the live data.
            const proofs = cvMembers(poolGroup).flatMap(g => cvProofs[g] || []).filter(x => x && x.label && isValidHttpUrl(x.url));
            if (proofs.length) about.insertAdjacentHTML('beforeend', '<span class="cv-proofs"><b>See for yourself</b>' + proofs.map(x => '<a href="' + escapeHtml(x.url) + '" target="_blank" rel="noopener">' +
                escapeHtml(x.label) + '<i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>').join('') + '</span>');
            
            // Categories
            const categoriesContainer = document.getElementById('pool-detail-categories');
            categoriesContainer.innerHTML = '';
            if (poolDef.category) {
                const categories = kindOf(poolDef).split(',').map(c => c.trim());
                categories.forEach(cat => {
                    const tag = document.createElement('span');
                    tag.className = 'pool-category-tag';
                    tag.textContent = categoryName(cat, cat === 'CEX_POOL' || !cvOwners.has(poolGroup));
                    categoriesContainer.appendChild(tag);
                });
            }
            
            const poolLink = document.getElementById('pool-detail-url');
            if (poolDef.url) {
                poolLink.href = poolDef.url;
                poolLink.classList.remove('pool-official-link-hidden');
                poolLink.style.display = '';
                poolLink.innerHTML = '<i class="fas fa-external-link-alt"></i> Learn More';
            } else {
                // Use class with !important to override mobile display:inline-flex!important rule
                poolLink.classList.add('pool-official-link-hidden');
            }
            
            const poolEpochSelect = document.getElementById('pool-epoch-select');
            if (poolEpochSelect && epochMap && epochMap.size > 0) {
                poolEpochSelect.innerHTML = '';
                
                
                const allEpochs = Array.from(epochMap.keys()).sort((a, b) => Number(b) - Number(a));
                
                // Bug 8 additional: OTHER is a synthetic aggregate, not in pool_definitions.
                // It's present in every epoch as validator.aggregations.by_group entry,
                // so we skip the pool_definitions filter and use all epochs directly.
                let epochs;
                if (isRest(poolGroup)) {
                    epochs = allEpochs;
                } else {
                    const poolAvailableEpochs = allEpochs.filter(epoch => {
                        const epochData = epochMap.get(epoch);
                        if (!epochData || !epochData.pool_definitions) return false;
                        // Resolve each historical definition to its current group,
                        // so a pool keeps its epochs after a rename or a split.
                        return epochData.pool_definitions.some(def => cvMembers(poolGroup).indexOf(canonicalGroupForDef(def)) >= 0);
                    });
                    
                    epochs = poolAvailableEpochs.length > 0 ? poolAvailableEpochs : allEpochs;
                }
                
                epochs.forEach(epoch => {
                    const option = document.createElement('option');
                    option.value = epoch;
                    option.textContent = epoch === latestEpochNumber ? `Epoch ${epoch} (latest)` : `Epoch ${epoch}`;
                    poolEpochSelect.appendChild(option);
                });
                
                const urlParams = new URLSearchParams(window.location.search);
                const epochParam = urlParams.get('epoch');
                if (epochParam && epochs.includes(Number(epochParam))) {
                    poolEpochSelect.value = epochParam;
                } else if (epochs.includes(latestEpochNumber)) {
                    poolEpochSelect.value = latestEpochNumber;
                } else {
                    poolEpochSelect.value = epochs[0];
                }
                
                poolEpochSelect.onchange = async function() {
                    const newEpoch = this.value;
                    const params = new URLSearchParams(window.location.search);
                    if (Number(newEpoch) === Number(latestEpochNumber)) params.delete('epoch');
                    else params.set('epoch', newEpoch);
                    const newUrl = window.location.pathname + '?' + params.toString();
                    window.history.replaceState({}, '', newUrl);
                    
                    const mainEpochSelect = document.getElementById('epoch-select');
                    if (mainEpochSelect) {
                        mainEpochSelect.value = newEpoch;
                    }
                    
                    // Block E Phase 3: lazy-load full snapshot if this epoch entry is pseudo.
                    // Validators table needs real per-validator data which pseudo cannot provide.
                    const epochNum = Number(newEpoch);
                    const entry = epochMap.get(epochNum);
                    if (entry && entry.__aggregated) {
                        showEpochLoader(`Loading epoch ${epochNum}...`);
                        try {
                            await loadEpochFull(epochNum);
                        } finally {
                            hideEpochLoader();
                        }
                    }
                    // (a newer choice, or leaving the page, overtakes a load in flight)
                    if (this.value !== newEpoch || currentPoolGroup !== poolGroup) return;
                    
                    keepPoolBlockInPlace(() => updatePoolMetrics(poolGroup));
                };
            }
            
            const params = new URLSearchParams(window.location.search);
            params.set('pool', poolGroup);
            
            if (poolEpochSelect && poolEpochSelect.value) {
                const selectedEpoch = poolEpochSelect.value;
                if (Number(selectedEpoch) === Number(latestEpochNumber)) params.delete('epoch');
                else params.set('epoch', selectedEpoch);
            }
            params.delete('validator');
            // (one part of the stake: the address of a page names it, the one of the list of validators has its own)
            if (!viaHistory || params.get('from')) params.delete('part');
            params.delete('from');
            const askedPart = params.get('part');
            if (askedPart) { poolDetailSortMode = 'part:' + askedPart; poolDetailSortOrder = 'desc'; }
            else if (/^part:/.test(poolDetailSortMode)) { poolDetailSortMode = 'pool-stake'; poolDetailSortOrder = 'desc'; }
            // Opened from a validator page (?find=<vote>): the table starts filtered to that validator.
            const findVote = params.get('find');
            if (findVote !== null) {
                poolSearchQuery = findVote;
                const findInput = document.getElementById('pool-validators-search');
                if (findInput) findInput.value = findVote;
            }
            const newUrl = `${window.location.pathname}?${params.toString()}`;
            if (viaHistory) window.history.replaceState({}, '', newUrl);
            else window.history.pushState({}, '', newUrl);
            
            // Block E Phase 3: if user opened a non-latest epoch directly via URL,
            // lazy-load its full snapshot so the validators table renders correctly.
            const initialEpoch = poolEpochSelect && poolEpochSelect.value
                ? Number(poolEpochSelect.value)
                : latestEpochNumber;
            const initialEntry = epochMap && epochMap.get(initialEpoch);
            if (initialEntry && initialEntry.__aggregated) {
                showEpochLoader(`Loading epoch ${initialEpoch}...`);
                try {
                    await loadEpochFull(initialEpoch);
                } finally {
                    hideEpochLoader();
                }
            }
            
            updatePoolMetrics(poolGroup);
            
            if (!viaHistory || (opts && opts.fresh)) {
                const tableSection = findVote !== null ? document.querySelector('.pool-validators-section') : null;
                if (tableSection) tableSection.scrollIntoView({ block: 'start' });
                else window.scrollTo({ top: 0, behavior: 'smooth' });
            }
        }
        
        // The validators of a pool keep their place on screen when the page
        // is drawn again for another epoch. The cards above them change
        // their height (a past epoch adds a line to each), and the rows and
        // the bubbles are new elements, so a browser has nothing to hold on
        // to. The list (or the map) is held only when a visitor is at it or
        // below its top; higher on the page nothing is touched.
        function keepPoolBlockInPlace(redraw) {
            const block = document.getElementById('pool-validators-table');
            const before = block ? block.getBoundingClientRect().top : null;
            redraw();
            if (before === null || before > window.innerHeight * 0.6) return;
            const settle = () => {
                if (!block.isConnected) return;
                const now = block.getBoundingClientRect().top;
                // (at once: the page scrolls smoothly by default, and a glide here would be the jump itself)
                if (Math.abs(now - before) >= 1) window.scrollBy({ top: now - before, left: 0, behavior: 'instant' });
            };
            settle();
            requestAnimationFrame(() => requestAnimationFrame(settle));
        }

        function showMainDashboard(opts) {
            const viaHistory = !!(opts && opts.history);
            currentPoolGroup = null;
            hideValidatorDetail();
            
            document.getElementById('main-dashboard-view').style.display = 'block';
            document.getElementById('pool-detail-view').style.display = 'none';
            subheaderShowCurrentTab();
            
            const detailSep = document.querySelector('.breadcrumb-detail-sep');
            const breadcrumbCurrent = document.getElementById('breadcrumb-current');
            if (detailSep) detailSep.style.display = 'none';
            if (breadcrumbCurrent) {
                breadcrumbCurrent.style.display = 'none';
                breadcrumbCurrent.textContent = '';
            }
            
            document.getElementById('main-dashboard-view').style.display = 'flex';
            document.getElementById('main-dashboard-view').style.flexDirection = 'column';
            document.getElementById('main-dashboard-view').style.gap = '20px';
            
            const params = new URLSearchParams(window.location.search);
            const epochParam = params.get('epoch');
            const mainEpochSelect = document.getElementById('epoch-select');
            
            // An address without an epoch means the latest one. (The pool
            // page steps its own epochs and only sets the selector of the
            // main view: a main view drawn for a past epoch must not stay on
            // screen under a bar that says "latest".)
            const epochValue = (!epochParam || epochParam === 'latest') ? latestEpochNumber : epochParam;
            if (mainEpochSelect && epochMap.has(Number(epochValue))) {
                mainEpochSelect.value = epochValue;
                // Re-render only when the epoch differs from the one on screen,
                // so the validators list keeps its place. (Before the first
                // drawing of the main view there is nothing to compare with:
                // an address that names an epoch asks for it, a plain one waits.)
                const drawn = mainRenderedEpoch !== null || !!epochParam;
                if (drawn && Number(mainRenderedEpoch) !== Number(epochValue)) {
                    liveRedraw = mainRenderedEpoch === -1;      // (only its numbers are older)
                    mainEpochSelect.dispatchEvent(new Event('change'));
                    liveRedraw = false;
                }
            }
            
            if (params.get('pool')) params.delete('part');
            params.delete('pool');
            params.delete('validator');
            params.delete('find');
            const newUrl = params.toString() ? `${window.location.pathname}?${params.toString()}` : window.location.pathname;
            if (viaHistory) window.history.replaceState({}, '', newUrl);
            else window.history.pushState({}, '', newUrl);
            const activeTabLink = document.querySelector('.sp-tab-link.active');
            const activeTab = activeTabLink ? activeTabLink.getAttribute('data-tab') : 'pools';
            const crumbSection = document.getElementById('breadcrumb-section');
            // After Back or Forward the crumb follows the open tab; a click on a crumb sets its own tab right after.
            if (crumbSection && viaHistory) {
                crumbSection.textContent = tabToBreadcrumb[activeTab] || 'Pools';
                crumbSection.dataset.tab = activeTab;
            }
            requestAnimationFrame(drawAllChartsNow);
            if (viaHistory && cvMainScrollY !== null) {
                const y = cvMainScrollY;
                requestAnimationFrame(() => window.scrollTo(0, y));
            }
            cvMainScrollY = null;
        }
        
        let poolListMissing = null;   // the epoch whose list of validators could not be loaded
        function updatePoolMetrics(poolGroup) {
            console.log('=== Updating pool metrics for:', poolGroup);
            
            const poolEpochSelect = document.getElementById('pool-epoch-select');
            const mainEpochSelect = document.getElementById('epoch-select');
            
            let currentEpochNumber;
            if (poolEpochSelect && poolEpochSelect.value) {
                currentEpochNumber = poolEpochSelect.value;
            } else if (mainEpochSelect && mainEpochSelect.value) {
                currentEpochNumber = mainEpochSelect.value;
            } else {
                currentEpochNumber = latestEpochNumber;
            }
            
            cvPoolAhead(poolGroup, Number(currentEpochNumber));
            cvPoolShares(poolGroup, Number(currentEpochNumber));
            cvPoolYield(poolGroup, Number(currentEpochNumber));
            plotTileSync(poolGroup, Number(currentEpochNumber));
            console.log('Requested epoch:', currentEpochNumber);
            console.log('Latest epoch number:', latestEpochNumber);
            
            let currentEpochData = null;
            
            if (epochMap) {
                const numKey = Number(currentEpochNumber);
                const strKey = String(currentEpochNumber);
                
                if (epochMap.has(numKey)) {
                    const rawData = epochMap.get(numKey);
                    currentEpochData = rawData;
                    console.log('Found data in epochMap with numeric key:', numKey);
                } else if (epochMap.has(strKey)) {
                    const rawData = epochMap.get(strKey);
                    currentEpochData = rawData;
                    console.log('Found data in epochMap with string key:', strKey);
                } else {
                    console.log('Data not found in epochMap. Keys available:', Array.from(epochMap.keys()).slice(0, 10));
                }
            }
            
            if (!currentEpochData) {
                if (allEpochData && allEpochData.length > 0) {
                    currentEpochData = allEpochData.find(e => e && e.metadata && String(e.metadata.epoch) === String(currentEpochNumber));
                    if (currentEpochData) {
                        console.log('Found data in allEpochData for epoch:', currentEpochNumber);
                    }
                }
            }
            
            if (!currentEpochData) {
                console.error('No data found for epoch:', currentEpochNumber);
                console.log('epochMap available:', epochMap ? 'yes' : 'no');
                console.log('epochMap size:', epochMap ? epochMap.size : 0);
                if (epochMap && epochMap.size > 0) {
                    console.log('Available epochs in epochMap:', Array.from(epochMap.keys()).slice(0, 10));
                }
                console.log('allEpochData length:', allEpochData ? allEpochData.length : 0);
                return;
            }
            
            const epochInfo = document.getElementById('pool-epoch-info');
            const metadata = currentEpochData.metadata || (currentEpochData.data && currentEpochData.data.metadata) || {};
            
            if (epochInfo && metadata) {
                const epochValueEl = document.getElementById('pool-epoch-value');
                const pastBadgeEl = document.getElementById('pool-past-epoch-badge');
                const currentBadgeEl = document.getElementById('pool-current-epoch-badge');
                const epochProgressEl = document.getElementById('pool-epoch-progress');
                const timestampEl = document.getElementById('pool-timestamp-value');
                const stalePill = document.getElementById('pool-epoch-stale-pill');
                
                const currentNum = Number(currentEpochNumber);
                const latestNum = Number(latestEpochNumber);
                const isLatest = currentNum === latestNum;
                
                console.log('Badge logic - currentEpoch:', currentEpochNumber, '(', typeof currentEpochNumber, ') =', currentNum);
                console.log('Badge logic - latestEpoch:', latestEpochNumber, '(', typeof latestEpochNumber, ') =', latestNum);
                console.log('Badge logic - isLatest:', isLatest);
                
                if (epochValueEl) {
                    epochValueEl.textContent = currentEpochNumber;
                    epochValueEl.style.color = isLatest ? 'var(--header-color)' : 'var(--text-color)';
                }
                
                if (isLatest) {
                    if (currentBadgeEl) currentBadgeEl.style.display = 'inline-flex';
                    if (pastBadgeEl) pastBadgeEl.style.display = 'none';
                    if (stalePill) stalePill.style.display = 'none';
                } else {
                    if (currentBadgeEl) currentBadgeEl.style.display = 'none';
                    if (pastBadgeEl) pastBadgeEl.style.display = 'inline-flex';
                    if (stalePill) stalePill.style.display = 'flex';
                }
                
                if (epochProgressEl && metadata.epoch_completed_percent !== undefined) {
                    const completedPercent = metadata.epoch_completed_percent || 0;
                    epochProgressEl.textContent = `(${completedPercent.toFixed(2)}%)`;
                }
                
                if (timestampEl) {
                    const timestamp = metadata.timestamp_utc || metadata.timestamp;
                    if (timestamp) {
                        const date = new Date(timestamp);
                        const formatted = date.toLocaleString('en-US', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                            timeZone: 'UTC'
                        }) + ' UTC';
                        timestampEl.textContent = formatted;
                    }
                }
            }
            
            const validators = currentEpochData.validators || (currentEpochData.data && currentEpochData.data.validators) || [];
            
            if (validators.length === 0) {
                console.error('No validators found in epoch data');
                return;
            }
            
            console.log('Found validators count:', validators.length);
            
            const currentEpochDefs = currentEpochData.pool_definitions ||
                (currentEpochData.data && currentEpochData.data.pool_definitions) || [];
            
            let poolStats = {
                active_lamports: 0,
                activating_lamports: 0,
                deactivating_lamports: 0,
                taken_out_lamports: 0,
                taken_out_staying_lamports: 0,
                validator_count: 0
            };
            
            const poolValidatorsList = [];
            const familySums = new Map();
            poolEpochRows = validators;
            poolEpochDefs = currentEpochDefs;
            let debugFoundGroups = new Set();
            poolScriptInfo = currentEpochData.script_info ||
                (currentEpochData.data && currentEpochData.data.script_info) || null;
            
            validators.forEach(validator => {
                const resolvedGroups = getResolvedGroups(validator, currentEpochDefs);
                if (resolvedGroups.length === 0) return;

                resolvedGroups.forEach(g => {
                    debugFoundGroups.add(g.name);
                    if (!meetsStakeThreshold(g.active_lamports, 0)) return;
                    const x = familySums.get(g.name) || [0, 0];
                    familySums.set(g.name, [x[0] + g.active_lamports, x[1] + 1]);
                });

                const groupData = cvPickGroup(resolvedGroups, poolGroup);
                
                if (groupData && meetsStakeThreshold(groupData.active_lamports, groupData.activating_lamports)) {
                    poolStats.active_lamports += groupData.active_lamports || 0;
                    poolStats.activating_lamports += groupData.activating_lamports || 0;
                    poolStats.deactivating_lamports += groupData.deactivating_lamports || 0;
                    poolStats.taken_out_lamports += groupData.taken_out_lamports || 0;
                    poolStats.taken_out_staying_lamports += groupData.taken_out_staying_lamports || 0;
                    poolStats.validator_count++;
                    
                    // (an epoch whose snapshot could not be loaded has its
                    // totals from the history, but no list of validators)
                    if (validator.info) poolValidatorsList.push({
                        info: validator.info,
                        totals: validator.totals,
                        meta: validator.meta || null,
                        poolStake: groupData,
                        groups: resolvedGroups
                    });
                }
            });
            
            console.log('Looking for pool:', poolGroup);
            console.log('Found unique groups in data:', Array.from(debugFoundGroups).slice(0, 10), '...');
            console.log('Calculated pool stats:', poolStats);
            console.log('Found validators in pool:', poolStats.validator_count);
            
            const activeSol = lamportsToSol(poolStats.active_lamports);
            const activatingSol = lamportsToSol(poolStats.activating_lamports);
            const deactivatingSol = lamportsToSol(poolStats.deactivating_lamports);
            
            // Narrow screens show a short number (1.67M SOL); the exact one
            // is in the card's tooltip while the short form is on screen.
            const setPoolMetric = (id, label, sol, sign) => {
                const el = document.getElementById(id);
                if (!el) return;
                el.innerHTML = (sol > 0 || !sign)
                    ? sign + '<span class="cv-num-full">' + formatNumber(sol) + '</span><span class="cv-num-short">' + shortSol(sol) + '</span><small class="cv-unit"> SOL</small>'
                    : '0<small class="cv-unit"> SOL</small>';
                // (nothing on the move: a quiet "0", not a green or a red one)
                el.classList.toggle('is-zero', !!sign && !(sol > 0));
                const cardEl = el.closest('.pool-metric-card');
                if (cardEl) {
                    cardEl.setAttribute('data-cv-tip', label + ': ' + formatNumber(sol, 2) + ' SOL');
                    cardEl.setAttribute('data-cv-tip-when', 'short');
                }
            };
            setPoolMetric('pool-metric-stake', 'Active stake', activeSol, '');
            document.getElementById('pool-metric-validators').textContent = poolStats.validator_count;
            setPoolMetric('pool-metric-activating', 'Activating', activatingSol, '+');
            setPoolMetric('pool-metric-deactivating', 'Deactivating', deactivatingSol, '-');
            // (the history has only the sum, what came of it stands in the snapshot of the epoch)
            poolOutNow = { out: poolStats.taken_out_lamports, stay: currentEpochData.__aggregated ? null : poolStats.taken_out_staying_lamports };
            
            poolValidators = poolValidatorsList;
            cvFamily(poolGroup, Number(currentEpochNumber), familySums);
            // (an address that names a part nobody knows shows all of it)
            if (/^part:/.test(poolDetailSortMode) && !poolPart() && !(cvPw && cvPw.group === poolGroup && !cvPw.d)) { poolDetailSortMode = 'pool-stake'; poolDetailSortOrder = 'desc'; poolPartAddress(); }
            poolListMissing = currentEpochData.__aggregated && poolStats.validator_count > 0 ? Number((currentEpochData.metadata || {}).epoch) : null;
            
            // Authority keys
            updatePoolAuthorityKeys(poolGroup);
            
            sortPoolValidators();
            renderPoolValidatorsTable();
            
            updatePoolCharts(poolGroup, poolValidatorsList);
        }
        
        document.addEventListener('click', (e) => {
            if (!(e.target && e.target.closest && e.target.closest('[data-pool-retry]'))) return;
            const sel = document.getElementById('pool-epoch-select');
            if (sel) sel.dispatchEvent(new Event('change'));
        });
        function updatePoolAuthorityKeys(poolGroup) {
            const container = document.getElementById('pool-authority-list');
            container.innerHTML = '';
            
            const relatedPools = latestPoolDefinitions.filter(p => cvMembers(poolGroup).indexOf(p.group) >= 0);
            
            const stakerKeys = new Set();
            const withdrawerKeys = new Set();
            const lockupKeys = new Set();       // (type U: the key that kept a lockup which is over)
            
            relatedPools.forEach(pool => {
                if (pool.public_key && pool.public_key !== 'YOUR_NODE_WITHDRAW_AUTHORITY' && 
                    pool.public_key !== 'YOUR_NODE_IDENTITY' && pool.public_key !== 'other_stake_account_keys') {
                    if (pool.type === 'S') {
                        stakerKeys.add(pool.public_key);
                    } else if (pool.type === 'W') {
                        withdrawerKeys.add(pool.public_key);
                    } else if (pool.type === 'U') lockupKeys.add(pool.public_key);
                }
            });
            
            const totalKeys = stakerKeys.size + withdrawerKeys.size + lockupKeys.size;
            
            // Bug 9 part 2: if many keys, wrap them in collapsible container
            // (same behavior as main page pool cards for consistency)
            // A key is a chip (the sign, the kind, the key: a click copies
            // it, as the keys of a validator do) and a small link that opens
            // its stake accounts in Solscan.
            const renderKeyItem = (key, type) => {
                const keyItem = document.createElement('div');
                keyItem.className = 'authority-key-item cv-authkey';
                keyItem.innerHTML = keyChipHtml(type, type, key, 'key-identity') +
                    '<a class="cv-key-link" href="https://solscan.io/account/' + encodeURIComponent(key) + '#stakeAccounts" target="_blank" rel="noopener"' +
                    cvHoverTip('Open in Solscan') + ' aria-label="' + escapeHtml('Open the ' + type.toLowerCase() + ' key in Solscan') +
                    '"><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></a>';
                return keyItem;
            };
            
            if (totalKeys > KEY_VISIBILITY_THRESHOLD) {
                // Toggle button + collapsible list
                const toggleBtn = document.createElement('button');
                toggleBtn.className = 'pool-keys-toggle authority-keys-toggle';
                toggleBtn.dataset.keyCount = String(totalKeys);
                toggleBtn.innerHTML = `
                    <span class="toggle-text">Show ${totalKeys} Keys</span>
                    <i class="fas fa-chevron-down toggle-icon"></i>
                `;
                container.appendChild(toggleBtn);
                
                const keysList = document.createElement('div');
                keysList.className = 'pool-keys-list authority-keys-collapsible';
                withdrawerKeys.forEach(key => keysList.appendChild(renderKeyItem(key, 'Withdrawer')));
                stakerKeys.forEach(key => keysList.appendChild(renderKeyItem(key, 'Staker')));
                lockupKeys.forEach(key => keysList.appendChild(renderKeyItem(key, 'Lockup')));
                container.appendChild(keysList);
                
                toggleBtn.addEventListener('click', () => {
                    toggleBtn.classList.toggle('active');
                    keysList.classList.toggle('expanded');
                    const textSpan = toggleBtn.querySelector('.toggle-text');
                    textSpan.textContent = toggleBtn.classList.contains('active')
                        ? 'Hide Keys'
                        : `Show ${totalKeys} Keys`;
                });
            } else {
                // Few keys - render them directly (original behavior)
                withdrawerKeys.forEach(key => container.appendChild(renderKeyItem(key, 'Withdrawer')));
                stakerKeys.forEach(key => container.appendChild(renderKeyItem(key, 'Staker')));
                lockupKeys.forEach(key => container.appendChild(renderKeyItem(key, 'Lockup')));
            }
        }
        
        // ========================================
        // POOL CHARTS
        // ========================================
        
        // The land of the pool and its plots, for the epoch on the page.
        function updatePoolCharts(poolGroup, currentValidators) {
            const poolEpochSelect = document.getElementById('pool-epoch-select');
            const currentEpoch = poolEpochSelect ? Number(poolEpochSelect.value) : latestEpochNumber;
            cvPoolLand(poolGroup, collectPoolHistoryData(poolGroup), currentEpoch);
            poolSpreadNow();
        }

        function collectPoolHistoryData(poolGroup) {
            const history = [];
            
            if (!epochMap || epochMap.size === 0) {
                console.warn('No epoch data available for charts');
                return history;
            }
            
            // (the columns of the light history already hold every past epoch)
            if (appHistory) {
                if (cvOwners.has(poolGroup)) {
                    // (a validator with stake from two programs counts once: the history
                    // carries that number for every epoch, an older file does not)
                    const by = new Map();
                    const counts = ((appHistory.h.entities || {})[poolGroup] || {}).validators || [];
                    const place = new Map(appHistory.h.epochs.map((e, i) => [e, i]));
                    cvMembers(poolGroup).forEach(name => appSeries(appHistory.h, name).forEach(row => {
                        const a = by.get(row.epoch) || { epoch: row.epoch, active_lamports: 0, activating_lamports: 0, deactivating_lamports: 0, taken_out_lamports: 0, validator_count: counts[place.get(row.epoch)] || null };
                        ['active_lamports', 'activating_lamports', 'deactivating_lamports', 'taken_out_lamports'].forEach(k => { a[k] += row[k] || 0; });
                        by.set(row.epoch, a);
                    }));
                    by.forEach(row => { if (row.epoch !== appHistory.latest && row.active_lamports > 0) history.push(row); });
                } else appSeries(appHistory.h, poolGroup).forEach(row => {
                    if (row.epoch !== appHistory.latest && (row.validator_count > 0 || row.active_lamports > 0)) history.push(row);
                });
            }
            const sortedEpochs = Array.from(epochMap.keys()).sort((a, b) => Number(a) - Number(b));
            
            sortedEpochs.forEach(epochNum => {
                // A past epoch always counts from the history, also while its
                // full snapshot is open: the line of a chart stays the same
                // whichever epoch is selected.
                if (appHistory && Number(epochNum) !== appHistory.latest) return;
                const epochData = pseudoEpochStash.get(epochNum) || epochMap.get(epochNum);
                if (!epochData) return;
                
                const validators = epochData.validators || (epochData.data && epochData.data.validators) || [];
                const epochDefs = epochData.pool_definitions ||
                    (epochData.data && epochData.data.pool_definitions) || [];
                
                let poolStats = {
                    epoch: Number(epochNum),
                    active_lamports: 0,
                    activating_lamports: 0,
                    deactivating_lamports: 0,
                    taken_out_lamports: 0,
                    validator_count: 0
                };
                
                validators.forEach(validator => {
                    const groupData = cvPickGroup(getResolvedGroups(validator, epochDefs), poolGroup);
                    
                    if (groupData && meetsStakeThreshold(groupData.active_lamports, groupData.activating_lamports)) {
                        poolStats.active_lamports += groupData.active_lamports || 0;
                        poolStats.activating_lamports += groupData.activating_lamports || 0;
                        poolStats.deactivating_lamports += groupData.deactivating_lamports || 0;
                        poolStats.taken_out_lamports += groupData.taken_out_lamports || 0;
                        poolStats.validator_count++;
                    }
                });
                
                if (poolStats.validator_count > 0 || poolStats.active_lamports > 0) {
                    history.push(poolStats);
                }
            });
            
            return history;
        }
        
        // The epoch the ages of the page are counted at.
        function poolAgeEpoch() {
            const value = (document.getElementById('pool-epoch-select') || {}).value;
            return value ? Number(value) : Number(latestEpochNumber);
        }
        // Snapshots before epoch 1043 carry no ages: the validators index
        // has them. It is asked for once, and the list is put in order again
        // when it arrives (the details of a bubble read it when they open).
        function ensureIndexForPoolAges() {
            if (cvIndexData || poolIndexAsked) return;
            if (!poolValidators.some(v => !(v.meta && typeof v.meta.validator_age === 'number'))) return;
            poolIndexAsked = true;
            loadValidatorsIndex().then(index => {
                poolIndexAsked = false;
                if (!index || !currentPoolGroup || poolValidatorsView !== 'list' || poolDetailSortMode !== 'age') return;
                sortPoolValidators();
                renderPoolValidatorsTable();
            });
        }

        // The parts of the stake on the page: the shares of a pool, the programs of an owner.
        // One of them can be chosen (the gauges of The Vault): the list goes by it and
        // holds only the validators that have it. The choice is one for the whole page
        // and stands in its address: /?pool=VAULT_POOL&part=gauges
        const poolParts = () => {
            if (cvPw && cvPw.d && cvPw.group === currentPoolGroup) return pwListParts(cvPw);
            if (cvOp && cvOp.group === currentPoolGroup) return cvOp.order.map(name => ({ key: name, label: cvPartLabel(name), short: cvShortPart(cvPartLabel(name)), cls: 'is-real', paint: cvPartPaint(name), mark: cvMark(name, { paint: cvPartPaint(name) }), words: '',
                of: v => (((v.poolStake || {}).parts || []).find(g => g.name === name) || {}).active_lamports || 0 }));
            return [];
        };
        const poolPart = () => (/^part:/.test(poolDetailSortMode) ? poolParts().find(x => 'part:' + x.key === poolDetailSortMode) || null : null);
        const poolSpreadNow = () => cvPoolSpread(currentPoolGroup, poolAgeEpoch(), poolValidators.concat(poolPartExtras()), poolSearchQuery, poolPart());
        function poolPartAddress() {
            const params = new URLSearchParams(window.location.search);
            const part = /^part:/.test(poolDetailSortMode) ? poolDetailSortMode.slice(5) : '';
            if ((params.get('part') || '') === part) return;
            if (part) params.set('part', part); else params.delete('part');
            window.history.replaceState({}, '', window.location.pathname + '?' + params.toString());
        }
        poolPartsCame = () => {
            if (/^part:/.test(poolDetailSortMode) && !poolPart()) { poolDetailSortMode = 'pool-stake'; poolDetailSortOrder = 'desc'; poolPartAddress(); }
            sortPoolValidators();
            renderPoolValidatorsTable();
            poolSpreadNow();
        };
        poolPartPick = key => {
            poolDetailSortMode = key ? 'part:' + key : 'pool-stake';
            poolDetailSortOrder = 'desc';
            if (cvPw) { cvPw.part = key; if (cvPw.d) cvPoolSharesRender(); }
            poolPartAddress();
            sortPoolValidators();
            renderPoolValidatorsTable();
            poolSpreadNow();
        };
        // (a target of a validator that has no stake of the pool on the chain yet is in the list of its part as well)
        function poolPartExtras() {
            const part = poolPart();
            if (!part || !cvPw || !cvPw.d || cvPw.group !== currentPoolGroup) return [];
            const here = new Set(poolValidators.map(v => v.info.vote_pubkey));
            return poolEpochRows.filter(v => v.info && !here.has(v.info.vote_pubkey) && part.of(v) > 0)
                .map(v => ({ info: v.info, totals: v.totals, meta: v.meta || null, poolStake: { active_lamports: 0, activating_lamports: 0, deactivating_lamports: 0 }, groups: getResolvedGroups(v, poolEpochDefs) }));
        }

        function sortPoolValidators() {
            const asc = poolDetailSortOrder === 'asc';
            const amount = {
                'pool-stake': v => v.poolStake.active_lamports || 0,
                'total-stake': v => v.totals.total_active_lamports || 0,
                activating: v => v.poolStake.activating_lamports || 0,
                deactivating: v => v.poolStake.deactivating_lamports || 0
            }[/^part:/.test(poolDetailSortMode) ? 'pool-stake' : poolDetailSortMode] || null;     // (a part: the list is put in its order when it is read)
            const min = (poolDetailSortMode === 'activating' || poolDetailSortMode === 'deactivating') ? MIN_ACTIVE_STAKE : 0;
            // Age: oldest vote accounts first, a second click flips the
            // order, unknown ages stay at the end (as in the validators list).
            const byAge = poolDetailSortMode === 'age';
            const ages = new Map();
            if (byAge) {
                const at = poolAgeEpoch();
                poolValidators.forEach(v => { const a = cvListAge(v, at); ages.set(v, a ? a.value + 1 : 0); });
                ensureIndexForPoolAges();
            }
            poolValidators.sort((a, b) => {
                if (byAge) return sortCmp(ages.get(a), ages.get(b), asc) || ((b.poolStake.active_lamports || 0) - (a.poolStake.active_lamports || 0));
                if (amount) return sortCmp(amount(a), amount(b), asc, min);
                if (poolDetailSortMode !== 'name') return 0;
                const nameA = (a.info.name || a.info.vote_pubkey || '').toLowerCase();
                const nameB = (b.info.name || b.info.vote_pubkey || '').toLowerCase();
                const result = nameA.localeCompare(nameB);
                return asc ? -result : result;
            });
        }
        
        function getFilteredPoolValidators() {
            const terms = splitSearchTerms(poolSearchQuery);
            const part = poolPart();
            const list = part ? poolValidators.concat(poolPartExtras()).filter(v => part.of(v) > 0).sort((a, b) => sortCmp(part.of(a), part.of(b), poolDetailSortOrder === 'asc')) : poolValidators;
            if (terms.length === 0) return list;
            // Same matcher as the validators list: name, keys, client, version,
            // "delinquent"; terms joined by "+" are alternatives.
            return list.filter(v => {
                const text = validatorSearchText(v).full;
                return terms.some(term => text.includes(term));
            });
        }
        
        function updatePoolValidatorsInfoNotes() {
            // The notes that stood here are gone, like on the main page: the
            // counting rule is in the Documentation and the bar under the
            // header marks a past epoch.
            const container = document.getElementById('pool-validators-info-notes');
            if (container) container.innerHTML = '';
        }
        
        function updatePoolValidatorsStats() {
            const container = document.getElementById('pool-validators-stats-summary');
            if (!container || !currentPoolGroup) return;
            
            const poolDef = cvDefOf(currentPoolGroup);
            const poolImage = poolDef?.image || '';
            const poolLongName = poolDef ? (poolDef.long_name || poolDef.short_name || currentPoolGroup) : currentPoolGroup;
            
            const filteredValidators = getFilteredPoolValidators();
            const totalCount = poolValidators.length;
            const visibleCount = filteredValidators.length;
            
            const poolEpochSelect = document.getElementById('pool-epoch-select');
            const currentEpoch = poolEpochSelect ? poolEpochSelect.value : latestEpochNumber;
            const isStale = Number(currentEpoch) !== Number(latestEpochNumber);
            const epochNote = isStale ? `<span class="epoch-inline-note">in epoch ${currentEpoch}</span>` : '';
            
            const totalPoolStake = filteredValidators.reduce((sum, v) => 
                sum + (v?.poolStake?.active_lamports || 0), 0);
            const totalActivatingStake = filteredValidators.reduce((sum, v) => 
                sum + (v?.poolStake?.activating_lamports || 0), 0);
            const totalDeactivatingStake = filteredValidators.reduce((sum, v) => 
                sum + (v?.poolStake?.deactivating_lamports || 0), 0);
            
            // Block B: resolve logo for current theme (stat card variant)
            const isDarkStatCard = document.body.classList.contains('dark-theme-body');
            const resolvedStatImage = resolveLogoUrlSync(poolImage, isDarkStatCard, 96);
            const poolIconHtml = isValidHttpUrl(poolImage) ? 
                `<img src="${resolvedStatImage}" data-logo-default="${poolImage}" data-logo-iso="96" alt="${poolLongName}">` :
                `<i class="fas fa-users"></i>`;
            
            const isFiltered = poolSearchQuery && visibleCount < totalCount;
            // On the map every bubble is in sight at once, so the card says
            // how many validators are drawn while the map holds fewer of them
            // (the list is read from the top and needs no such note). The
            // note stands after the label, or under it where the card is narrow.
            const onMapText = (poolValidatorsView === 'bubbles' && visibleCount > poolRowsVisible)
                ? '<span class="cv-stat-onmap">' + poolRowsVisible + ' on<span class="cv-stat-the"> the</span> map</span>' : '';
            const forCountText = isFiltered ? ` \u00b7 ${visibleCount} shown` : '';
            
            // The cards do not repeat the pool's name; their tooltips say it,
            // with the pool's logo, on a line of its own.
            const poolTip = (lead) => cvRich('<div class="cv-tip-lead">' + lead + '</div><div class="pool-tooltip-title cv-tip-pool">' +
                cvMiniLogoHtml(isValidHttpUrl(poolImage) ? resolveLogoUrlSync(poolImage, isDarkStatCard) : '', poolLongName, currentPoolGroup) +
                '<span>' + escapeHtml(poolLongName) + '</span></div>');
            container.innerHTML = `
                <div class="pool-validators-stat-card"${poolTip('Validators with stake from')}>
                    <div class="stat-icon">${poolIconHtml}</div>
                    <div class="stat-info">
                        <div class="stat-value">${visibleCount}</div>
                        <div class="stat-label${onMapText ? ' cv-stat-parts' : ''}"><span class="cv-stat-what">Validators${poolSearchQuery ? ` <span class="cv-stat-of">(of ${totalCount})</span>` : ''}</span>${onMapText} ${epochNote}</div>
                    </div>
                </div>
                <div class="pool-validators-stat-card"${poolTip('Active stake on these validators from')}>
                    <div class="stat-icon stat-icon-plain">${cardIco('active-stake')}</div>
                    <div class="stat-info">
                        <div class="stat-value"${shortTipAttr(cvByOwner() ? 'Its stake' : 'Pool stake', lamportsToSol(totalPoolStake))}>${numPairHtml(lamportsToSol(totalPoolStake), 1)}</div>
                        <div class="stat-label">${cvByOwner() ? 'Its stake' : 'Pool stake'}${forCountText} ${epochNote}</div>
                    </div>
                </div>
                <div class="pool-validators-stat-card">
                    <div class="stat-icon stat-icon-plain">${cardIco('activating')}</div>
                    <div class="stat-info">
                        <div class="stat-value"${shortTipAttr('Activating', lamportsToSol(totalActivatingStake))}>${numPairHtml(lamportsToSol(totalActivatingStake), 1)}</div>
                        <div class="stat-label">Activating${forCountText} ${epochNote}</div>
                    </div>
                </div>
                <div class="pool-validators-stat-card">
                    <div class="stat-icon stat-icon-plain">${cardIco('deactivating')}</div>
                    <div class="stat-info">
                        <div class="stat-value"${shortTipAttr('Deactivating', lamportsToSol(totalDeactivatingStake))}>${numPairHtml(lamportsToSol(totalDeactivatingStake), 1)}</div>
                        <div class="stat-label">Deactivating${forCountText} ${epochNote}</div>
                    </div>
                </div>
            `;
        }
        
        function updatePoolValidatorsSortBar() {
            const sortBar = document.getElementById('pool-validators-sort-bar');
            if (!sortBar || !currentPoolGroup) return;
            const poolDef = cvDefOf(currentPoolGroup);
            const poolImage = poolDef?.image || '';
            
            const poolEpochSelect = document.getElementById('pool-epoch-select');
            const currentEpoch = poolEpochSelect ? poolEpochSelect.value : latestEpochNumber;
            const isStale = Number(currentEpoch) !== Number(latestEpochNumber);
            
            const pastEpochBadge = isStale ? `
                <span class="pool-validators-sort-badge">
                    <i class="fas fa-hourglass-half"></i> Past Epoch: ${currentEpoch}
                </span>
            ` : '';
            
            // Block B: resolve logo for current theme (sort button variant)
            const isDarkSortBar = document.body.classList.contains('dark-theme-body');
            const resolvedSortImage = resolveLogoUrlSync(poolImage, isDarkSortBar);
            const poolIconHtml = isValidHttpUrl(poolImage) ? 
                `<img src="${resolvedSortImage}" data-logo-default="${poolImage}" class="pool-icon" alt="">` : 
                `<i class="fas fa-layer-group" aria-hidden="true"></i>`;
            
            const item = (key, lead, label) => ({ attr: ' data-sort="' + key + '"', lead, label, active: poolDetailSortMode === key, dir: true });
            const fa = name => '<i class="fas ' + name + '" aria-hidden="true"></i>';
            // The stake in this pool goes first: it is what the page is about.
            const parts = poolParts().length > 1 ? poolParts().map(x => item('part:' + x.key, x.mark, escapeHtml(x.label))) : [];
            // (the map of bubbles has no order to choose, only the part that the sizes stand for)
            if (poolValidatorsView === 'bubbles') {
                if (parts.length) sortBarRender(sortBar, [item('pool-stake', poolIconHtml, cvHere('Stake in this pool')), ...parts].map(x => ({ ...x, dir: false })), 'desc', '');
                else sortBar.innerHTML = '';
            } else sortBarRender(sortBar, [item('pool-stake', poolIconHtml, cvHere('Stake in this pool')), ...parts, { ...item('total-stake', fa('fa-database'), 'Total stake'), newLine: parts.length > 2 },
                item('activating', fa('fa-arrow-trend-up'), 'Activating'), item('deactivating', fa('fa-arrow-trend-down'), 'Deactivating'),
                item('age', fa('fa-hourglass-half'), 'Age'), item('name', fa('fa-arrow-down-a-z'), 'Name')],
                poolDetailSortOrder, pastEpochBadge);
            
            sortBar.querySelectorAll('.sort-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const sortKey = btn.dataset.sort;
                    if (poolDetailSortMode === sortKey) {
                        if (poolValidatorsView === 'bubbles') return;
                        poolDetailSortOrder = poolDetailSortOrder === 'desc' ? 'asc' : 'desc';
                    } else if (/^part:/.test(sortKey) || /^part:/.test(poolDetailSortMode)) {
                        poolPartPick(/^part:/.test(sortKey) ? sortKey.slice(5) : '');
                        if (/^part:/.test(sortKey) || sortKey === 'pool-stake') return;
                        poolDetailSortMode = sortKey;
                    } else {
                        poolDetailSortMode = sortKey;
                        poolDetailSortOrder = 'desc';
                    }
                    sortPoolValidators();
                    updatePoolValidatorsSortBar();
                    renderPoolValidatorsTable();
                });
            });
        }
        
        function renderPoolValidatorsTable() {
            // Rank of every validator by its stake in this pool (kept when the table is filtered).
            const poolRankByVote = new Map();
            const part = poolPart();
            const allParts = poolParts();
            poolValidators.concat(poolPartExtras())
                .sort((a, b) => (part ? part.of(b) - part.of(a) : (b.poolStake?.active_lamports || 0) - (a.poolStake?.active_lamports || 0)))
                .forEach((v, i) => { if (v.info) poolRankByVote.set(v.info.vote_pubkey, i + 1); });
            const container = document.getElementById('pool-validators-table');
            if (!container) return;
            // (a map of bubbles that is about to be replaced: its tooltip
            // kept open by a click goes with it, and so does its watch)
            if (cvPinnedTip && cvPinnedTip.__card && container.contains(cvPinnedTip.__card)) cvVdUnpinTip();
            if (poolBubblesMap) {
                if (cvBubblesWatch) cvBubblesWatch.unobserve(poolBubblesMap);
                if (cvBubblesSeen) cvBubblesSeen.unobserve(poolBubblesMap);
                poolBubblesMap = null;
            }
            document.querySelectorAll('#pool-validators-view-toggle button').forEach(b =>
                b.classList.toggle('active', b.getAttribute('data-view') === poolValidatorsView));
            
            // A long pool opens with its first hundred validators (thirty in
            // the list on a narrow screen) and "Show More" adds the next hundred, in
            // the list and on the map alike.
            // Another pool, search, order or view starts from the top; another
            // epoch keeps the number on screen, and with it the place on the page.
            const listKey = [currentPoolGroup, poolSearchQuery, poolDetailSortMode, poolDetailSortOrder, poolValidatorsView].join('|');
            if (listKey !== poolRowsFor) {
                poolRowsFor = listKey;
                poolRowsVisible = poolValidatorsView === 'bubbles' ? VALIDATORS_PER_PAGE : firstRows();
            }

            updatePoolValidatorsInfoNotes();
            updatePoolValidatorsStats();
            updatePoolValidatorsSortBar();
            
            const searchContainer = document.getElementById('pool-validators-search-container');
            if (searchContainer) {
                if (poolSearchQuery) {
                    searchContainer.classList.add('has-value');
                } else {
                    searchContainer.classList.remove('has-value');
                }
            }
            
            const displayValidators = getFilteredPoolValidators();
            
            if (displayValidators.length === 0) {
                container.innerHTML = '<div style="text-align: center; padding: 40px; color: var(--secondary-text-color);">' + (poolListMissing !== null
                    ? 'The validators of epoch ' + poolListMissing + ' could not be loaded. <button type="button" class="cv-vd-linkbtn" data-pool-retry="1">Try again</button>'
                    : 'No validators found') + '</div>';
                return;
            }
            
            // A row is a line of tiles: who the validator is, its total stake
            // with the small logos of its other stakers, and three tiles of
            // this pool (the arrows carry the small logo of the pool, so the
            // stake on the move reads as the stake of this pool).
            const poolDef = cvDefOf(currentPoolGroup);
            const epochValue = (document.getElementById('pool-epoch-select') || {}).value;
            const pastEpoch = (epochValue && Number(epochValue) !== Number(latestEpochNumber)) ? epochValue : null;
            const moreHtml = () => displayValidators.length > poolRowsVisible
                ? '<div class="validators-load-more-container"><button type="button" class="validators-load-more-btn" id="pool-rows-more">' +
                  '<i class="fas fa-plus-circle" aria-hidden="true"></i> Show More (' + (displayValidators.length - poolRowsVisible) + ' remaining)</button></div>'
                : '';
            if (poolValidatorsView === 'bubbles') {
                // The map: the validators of the page as bubbles, the largest
                // first (the engine puts the first bubble in the middle).
                poolBubblesTotal = poolValidators.reduce((a, v) => a + (v.poolStake.active_lamports || 0), 0);
                poolBubBy = part ? part.of : null;
                poolBubParts = allParts.length > 1 ? allParts : [];
                const shown = displayValidators.slice().sort((a, b) => cvPoolBubWeight(b) - cvPoolBubWeight(a)).slice(0, poolRowsVisible);
                // (a map of more than forty bubbles arrives quickly; up to
                // CV_BUBBLES_SWAY bubbles sway, a larger map stands still)
                container.innerHTML = '<div class="cv-bmap cv-pbmap' + (shown.length > CV_BUBBLES_SWAY ? ' is-many' : (shown.length > 40 ? ' is-crowd' : '')) + '" data-fit="1">' +
                    cvPoolBubblesHtml(shown) + '</div>' + moreHtml();
                const map = container.querySelector('.cv-bmap');
                cvBubblesLayout(map);
                // (the details of a bubble say the age: an old epoch reads it from the validators index)
                if (!cvIndexData && shown.some(v => !(v.meta && typeof v.meta.validator_age === 'number'))) loadValidatorsIndex();
                poolBubblesMap = map;
                if (cvBubblesWatch) cvBubblesWatch.observe(map);
                if (cvBubblesSeen) cvBubblesSeen.observe(map);
                container.onclick = (e) => {
                    const t = e.target;
                    if (!t || !t.closest) return;
                    if (t.closest('#pool-rows-more')) {
                        poolRowsVisible += VALIDATORS_PER_PAGE;
                        renderPoolValidatorsTable();
                        return;
                    }
                    const bub = t.closest('[data-cv-pbub]');
                    if (bub) cvVdPinTip(bub);
                };
                return;
            }
            const vrowIco = name => cardIco(name);
            const poolLogoOf = { name: currentPoolGroup, def: poolDef || cvSourceDef(currentPoolGroup) };
            const poolSign = '<span class="cv-vrow-sign">' + cvSourceLogoMini(poolLogoOf, 96) + '</span>';
            const poolMark = '<span class="cv-vrow-mark">' + cvSourceLogoMini(poolLogoOf) + '</span>';
            const flowSign = name => '<span class="cv-vrow-flowsign is-' + name + '">' + poolMark + cardIco(name) + '</span>';
            // The tiles of the pool show no name: the tooltip of each one
            // names its measure and gives the whole amount.
            const tileTip = (label, lamports) => {
                const sol = lamportsToSol(lamports || 0);
                return label + (pastEpoch ? ' in epoch ' + pastEpoch : '') + ': ' + (sol >= 0.005 ? formatNumber(sol, 2) : '0') + ' SOL';
            };
            const onlyHere = isRest(currentPoolGroup) ? 'No pools or programs' : cvHere('Only staked by this pool');
            const cellHtml = (cls, sign, c) => '<div class="' + cls + (c.zero ? ' is-zero' : '') + '"' +
                (c.tip ? ' data-cv-tip="' + escapeHtml(c.tip) + '"' : '') + '>' + sign +
                '<span class="cv-cell-text"><b' + (c.cls ? ' class="' + c.cls + '"' : '') + '>' + c.value + '</b><small>' + c.label + '</small></span></div>';
            // Up to five places for the other stakers: five logos, or four
            // and "+N". Their tooltips are built on demand (showAlsoTip).
            const othersHtml = (validator) => {
                const others = poolRowOthers(validator);
                if (others.length === 0) return '<div class="cv-vrow-others is-none"><small>' + onlyHere + '</small></div>';
                const shown = others.length > POOL_ROW_OTHERS ? POOL_ROW_OTHERS - 1 : others.length;
                return '<div class="cv-vrow-others"><small>Also staked by</small><span class="cv-vrow-logos" data-vote="' +
                    escapeHtml(validator.info.vote_pubkey || '') + '">' +
                    others.slice(0, shown).map((g, i) => '<span class="cv-vrow-other" data-cv-also="' + i + '">' +
                        cvSourceLogoMini({ name: g.name, def: cvSourceDef(g.name) }) + '</span>').join('') +
                    (others.length > shown ? '<span class="cv-vrow-more" data-cv-also="more">+' + (others.length - shown) + '</span>' : '') +
                    '</span></div>';
            };

            // What the stake of a row consists of, where a validator can have more than one part of it.
            const several = allParts.length > 1 && (cvOwners.has(currentPoolGroup) || poolValidators.filter(v => allParts.filter(p => p.of(v) >= PART_MIN).length > 1).length > poolValidators.length / 10);
            const partsLine = v => (several ? cvPartsHtml(allParts, v, part && part.key) : '');
            const ageEpoch = poolAgeEpoch();
            const rowHtml = (validator) => {
                const rawName = cleanText(validator.info.name).trim();
                const realName = hasRealName(rawName);
                const name = realName ? rawName : shortenPubkey(rawName || validator.info.vote_pubkey);
                const nameHtml = escapeHtml(name);
                const vHref = escapeHtml(validatorHref(validator.info.vote_pubkey, epochValue));

                // Avatar
                const rawImageUrl = validator.info?.icon_url || '';
                const imageUrl = isValidHttpUrl(rawImageUrl) ? rawImageUrl : '';
                const identityPubkey = validator.info?.identity_pubkey || '';
                const votePubkey = validator.info?.vote_pubkey || '';
                const isKnownBroken = brokenImages.has(imageUrl);
                const isDelinquent = !!(validator.meta && validator.meta.delinquent === true);
                // "New" and "leaving": all the stake of this pool with the
                // validator arrives or leaves (the dashed outline and the
                // word of the other views; the word stands at the end of
                // the name line, the corner of the tile of the validator,
                // so the chips and the keys keep their places).
                const ring = poolBadgeRing(validator.poolStake.active_lamports || 0, validator.poolStake.activating_lamports || 0,
                    validator.poolStake.deactivating_lamports || 0);
                const state = ring.activatingOnly ? 'new' : (ring.cls === ' is-exiting' ? 'leaving' : '');
                const stateHtml = state ? '<span class="cv-state is-' + state + '" data-cv-tip="All pool stake here is ' +
                    (state === 'new' ? 'activating' : 'deactivating') + '">' + state + '</span>' : '';
                const chipsHtml = buildMetaChipsHtml(validator.meta, poolScriptInfo);
                const metaHtml = poolDetailSortMode === 'age' ? cvWithAgeChip(chipsHtml, cvListAge(validator, ageEpoch)) : chipsHtml;

                const avatarHtml = (imageUrl && !isKnownBroken) ?
                    `<div class="validator-image-wrapper">
                        <img class="validator-image" src="${escapeHtml(imageUrl)}" alt="${nameHtml}" loading="lazy"
                            data-fb-name="${nameHtml}" data-fb-key="${escapeHtml(identityPubkey)}">
                    </div>` :
                    `<div class="validator-image-wrapper">
                        ${createFallbackImage(name, identityPubkey)}
                    </div>`;

                const total = flowCell('active-stake', 'Total stake', validator.totals.total_active_lamports, pastEpoch);
                const inPool = flowCell('', part ? escapeHtml(part.short) : cvHere('In this pool'), part ? part.of(validator) : validator.poolStake.active_lamports, pastEpoch);
                inPool.tip = tileTip(cvHere('Stake in this pool'), validator.poolStake.active_lamports) +
                    (part ? '\n' + part.label + part.words + ': ' + formatNumber(lamportsToSol(part.of(validator)), 0) + ' SOL' : '');
                const outHere = !part && isOut(validator.poolStake.taken_out_lamports);
                if (outHere) {
                    // (the sign of the line above the list, the words stand in the tip)
                    inPool.label = '<span class="cv-out">' + OUT_SIGN + formatCompact(lamportsToSol(validator.poolStake.taken_out_lamports)) + '</span>';
                    inPool.tip += '\nOf it ' + outBy(currentPoolGroup) + ': ' + formatNumber(lamportsToSol(validator.poolStake.taken_out_lamports), 2) + ' SOL, ' + outWords(validator.poolStake.taken_out_lamports, validator.poolStake.taken_out_staying_lamports, pastEpoch);
                }
                const partsRow = partsLine(validator);
                const activating = flowCell('activating', 'Activating', validator.poolStake.activating_lamports, pastEpoch);
                const deactivating = flowCell('deactivating', 'Deactivating', validator.poolStake.deactivating_lamports, pastEpoch);
                // (a tile of a row is narrow: from a hundred SOL on without the decimals, the tip has them)
                [activating, deactivating].forEach(c => { if (/^\d{3}\.\d+$/.test(c.value)) c.value = Number(c.value).toFixed(0); });
                activating.tip = tileTip(cvHere('Activating in this pool'), validator.poolStake.activating_lamports);
                deactivating.tip = tileTip(cvHere('Deactivating in this pool'), validator.poolStake.deactivating_lamports);

                return `
                    <div class="cv-vrow${isDelinquent ? ' is-delinquent' : ''}${state ? ' is-' + state : ''}">
                        <div class="cv-vrow-who">
                            <span class="pv-rank" data-cv-tip="${part ? 'Place by ' + escapeHtml(part.label) + ', of ' + displayValidators.length : cvHere('Rank by stake in this pool') + ', of ' + poolValidators.length}">#${poolRankByVote.get(validator.info.vote_pubkey) || '-'}</span>
                            <a class="cv-vlink cv-vlink-avatar" data-cv-nav href="${vHref}" tabindex="-1" aria-hidden="true">${avatarHtml}</a>
                            <div class="cv-vrow-name cv-name-line">
                                <a class="cv-name-text cv-vlink" data-cv-nav href="${vHref}" data-cv-tip="${nameHtml}" data-cv-tip-when="clipped">${cvLinkLabelHtml(name)}</a>
                                ${realName ? copyButtonHtml(rawName, 'Copy name') : ''}${stateHtml}
                            </div>
                            <div class="cv-vrow-sub cv-chipline">${metaHtml}${validatorKeySignsHtml(identityPubkey, votePubkey)}</div>
                        </div>
                        <div class="cv-vrow-cells${partsRow ? ' has-parts' : ''}">
                            <div class="cv-vrow-total">${cellHtml('cv-head', vrowIco('active-stake'), total)}${othersHtml(validator)}</div>
                            ${cellHtml('cv-head cv-vrow-in' + (outHere ? ' has-out' : ''), poolSign, inPool)}
                            ${cellHtml('cv-cell cv-vrow-flow', flowSign('activating'), activating)}
                            ${cellHtml('cv-cell cv-vrow-flow', flowSign('deactivating'), deactivating)}
                            ${partsRow}
                        </div>
                    </div>
                `;
            };

            const rowsHtml = (from, to) => displayValidators.slice(from, to).map(rowHtml).join('');
            // Images that failed before the error listener could see them.
            const checkImages = () => container.querySelectorAll('img.validator-image').forEach(img => {
                if (img.complete && img.naturalHeight === 0) {
                    window.handleValidatorImage(img, img.dataset.fbName || '', img.dataset.fbKey || '');
                }
            });
            container.innerHTML = '<div class="cv-vrows' + (part ? ' has-part' : '') + '">' + rowsHtml(0, poolRowsVisible) + '</div>' + moreHtml();
            checkImages();
            container.onclick = (e) => {
                const btn = e.target && e.target.closest ? e.target.closest('#pool-rows-more') : null;
                if (!btn) return;
                const from = poolRowsVisible;
                poolRowsVisible += VALIDATORS_PER_PAGE;
                btn.parentElement.remove();
                container.querySelector('.cv-vrows').insertAdjacentHTML('beforeend', rowsHtml(from, poolRowsVisible));
                container.insertAdjacentHTML('beforeend', moreHtml());
                checkImages();
            };
        }
        
        const breadcrumbHome = document.getElementById('breadcrumb-home');
        if (breadcrumbHome) {
            breadcrumbHome.addEventListener('click', (e) => {
                e.preventDefault();
                showMainDashboard();
                activateTab('pools');
            });
        }
        
        const breadcrumbSection = document.getElementById('breadcrumb-section');
        if (breadcrumbSection) {
            breadcrumbSection.addEventListener('click', (e) => {
                e.preventDefault();
                showMainDashboard();
                const tab = breadcrumbSection.dataset.tab || 'pools';
                activateTab(tab);
                const tabsNav = document.querySelector('.sp-tabs-nav');
                if (tabsNav) {
                    tabsNav.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
            });
        }
        
        // The switch of the view: a list of rows or a map of bubbles.
        const poolViewToggle = document.getElementById('pool-validators-view-toggle');
        if (poolViewToggle) {
            poolViewToggle.addEventListener('click', (e) => {
                const btn = e.target && e.target.closest ? e.target.closest('button[data-view]') : null;
                if (!btn) return;
                const view = btn.getAttribute('data-view') === 'bubbles' ? 'bubbles' : 'list';
                if (view === poolValidatorsView) return;
                poolValidatorsView = view;
                safeStorage.setItem('poolValidatorsView', view);
                renderPoolValidatorsTable();
            });
        }

        const poolSearchInput = document.getElementById('pool-validators-search');
        if (poolSearchInput) {
            poolSearchInput.addEventListener('input', debounce((e) => {
                poolSearchQuery = e.target.value;
                renderPoolValidatorsTable();
                poolSpreadNow();
            }, 250));
        }
        
        const poolSearchClear = document.getElementById('pool-validators-search-clear');
        if (poolSearchClear) {
            poolSearchClear.addEventListener('click', () => {
                poolSearchQuery = '';
                const input = document.getElementById('pool-validators-search');
                if (input) input.value = '';
                renderPoolValidatorsTable();
                poolSpreadNow();
            });
        }
        
        // Bug 9 fix: duplicate pool-keys-toggle and desc-wrap logic was cancelling itself
        // (toggle called twice on capture+bubble phases). Keeping toggle/desc logic only
        // in the first grid listener above.
        grid.addEventListener('click', (event) => {
            const poolCard = event.target.closest('.sp-pool-card');
            const cardHeader = event.target.closest('.card-header');
            const part = event.target.closest('[data-ow-part]');
            if (part && poolCard && poolCard.dataset.owner && poolsCard) {
                // (the same card with the numbers of one part, or of the whole again)
                const owner = poolCard.dataset.owner;
                const name = part.dataset.owPart;
                if (name && ownerPick.get(owner) !== name) ownerPick.set(owner, name); else ownerPick.delete(owner);
                const html = poolsCard(owner);
                if (!html) return;
                const box = document.createElement('div');
                box.innerHTML = html;
                const fresh = box.firstElementChild;
                const chart = fresh.querySelector('.interactive-chart-container');
                if (chart) chart.__cvNear = true;
                poolCard.replaceWith(fresh);
                plotsReady(fresh);
                drawAllChartsNow();
                const same = fresh.querySelector('button[data-ow-part="' + (ownerPick.get(owner) || '') + '"]');
                if (same) same.focus({ preventScroll: true });
                return;
            }
            
            if (poolCard && cardHeader && !event.target.closest('button') && !event.target.closest('a')) {
                const poolGroup = poolCard.dataset.poolGroup;
                if (poolGroup) {
                    event.preventDefault();
                    showPoolDetail(poolGroup);
                    return;
                }
            }
        }, true);
        
        
        // Bug 9 fix: removed document-level desc-wrap click handler.
        // The desc-wrap toggle is already handled by the grid-level listener above,
        // so duplicating it at document level caused the toggle to fire multiple times
        // and eat the user's click. Description collapse is fully handled upstream.
        
        const urlParams = new URLSearchParams(window.location.search);
        const poolParam = urlParams.get('pool');
        cvShowPool = showPoolDetail;
        cvShowMain = showMainDashboard;
        cvMovesInit();
        cvPoolAheadInit();
        cvVdInit();
        lookButtons();
        if (searchQuery) cvEnsureIndexForSearch(searchQuery);
        if (urlState.validator) {
            // activateTab() above rewrote the epoch parameter: restore the link as it came.
            window.history.replaceState({}, '', validatorHref(urlState.validator, urlState.epoch));
            cvRenderRoute(true);
        } else if (poolParam) {
            setTimeout(() => {
                showPoolDetail(poolParam, { history: true, fresh: true });
            }, 100);
        }
        
        window.addEventListener('popstate', function() {
            cvRenderRoute(false);
        });
        
        
        window.addEventListener('resize', refreshDescCollapsers);
        window.addEventListener('resize', debounce(() => {
            // (a map that becomes narrow or wide lays itself out anew)
            const width = (document.getElementById('groups-grid-container') || {}).clientWidth;
            if (poolsView === 'map' && mapNow && width && (width < MAP_NARROW !== mapNow.narrow || (mapNow.narrow && Math.abs(width - mapNow.width) > 12))) rerenderPools();
            else { mapPaint(); mapNamesPlace(); }
            cvNavSync();
        }, 150));
        cvNavInit();
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(mapNamesPlace);     // (widths of the real font)
        window.addEventListener('resize', redrawAllChartsDebounced);
        window.addEventListener('scroll', window.hidePoolTooltip, { passive: true });
    }

    main().catch(err => {
        console.error('[stake-dashboard] main() crashed:', err);
        const dash = document.getElementById('stake-pool-dashboard');
        if (dash) {
            dash.innerHTML = '<div style="text-align:center; padding: 40px 20px; color: #fff; max-width: 600px; margin: 0 auto;">' +
                '<h3 style="color:#ff6b6b; margin-bottom: 16px;">StakeMap could not start</h3>' +
                '<p style="color:#ccc; line-height: 1.6;">Something went wrong while loading the page:</p>' +
                '<pre style="background:#222;color:#f88;padding:12px;border-radius:6px;text-align:left;overflow:auto;font-size:12px;">' +
                  (err && err.message ? err.message : String(err)) +
                '</pre>' +
                '<p style="color:#ccc;"><a href="javascript:location.reload()" style="color:#4a90ff;">Refresh page</a> or open browser console (F12) for details.</p>' +
                '</div>';
        }
        const loader = document.getElementById('sofzp-loader-overlay');
        if (loader) loader.classList.add('hidden');
    });
});