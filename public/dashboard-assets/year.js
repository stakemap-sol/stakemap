/* The pages /2026/: the field that finds a validator, the order and the signs of
   the list, the link and the picture to take along. Without this file every
   page is complete, the list then stands in its first order. */
(function () {
    'use strict';
    const $ = (s, root) => (root || document).querySelector(s);
    const all = (s, root) => Array.from((root || document).querySelectorAll(s));
    const ROOT = location.pathname.replace(/^(\/\d{4}\/).*$/, '$1');

    /* ---- the link and the picture ---- */
    function said(button, words) {
        const before = button.dataset.words || button.textContent;
        button.dataset.words = before;
        button.textContent = words;
        clearTimeout(button._t);
        button._t = setTimeout(() => { button.textContent = before; }, 1800);
    }
    all('[data-yr-copy]').forEach(b => b.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(b.dataset.yrCopy); said(b, 'Copied'); }
        catch (e) { window.prompt('The link of this page', b.dataset.yrCopy); }
    }));
    // (a picture from another address would only open: it is fetched and then saved; if that fails it opens)
    all('[data-yr-save]').forEach(a => a.addEventListener('click', async e => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        try {
            const r = await fetch(a.href);
            if (!r.ok) throw new Error(r.status);
            const own = document.createElement('a');
            own.href = URL.createObjectURL(await r.blob());
            own.download = a.getAttribute('download');
            document.body.appendChild(own); own.click(); own.remove();
            setTimeout(() => URL.revokeObjectURL(own.href), 20000);
            said(a, 'Saved');
        } catch (err) { window.open(a.href, '_blank', 'noopener'); }
    }));

    /* ---- the list of all validators ---- */
    const lists = all('.yr-list'), rest = $('[data-yr-rest]');
    let rows = [];      // {tr, name, vote, href, signs, value: [earned, thousand]}
    const number = td => Number((td ? td.textContent : '').replace(/[^\d.]/g, '')) || 0;
    lists.forEach(t => all('tbody tr', t).forEach(tr => {
        const a = $('a[data-yr]', tr);
        if (a) rows.push({ tr, name: a.textContent, low: a.textContent.toLowerCase(), vote: a.dataset.yr, href: a.getAttribute('href'), signs: a.dataset.s.split(' '), value: [0, number(tr.cells[1]), number(tr.cells[2])] });
    }));
    const FIRST = lists[0] ? all('tbody tr', lists[0]).length : 0;
    let sort = 1, sign = null;
    function draw() {
        const shown = rows.filter(r => !sign || r.signs.includes(sign) || (sign === 'tenth' && r.signs.includes('best')));
        shown.sort((a, b) => b.value[sort] - a.value[sort] || b.value[1] - a.value[1]);
        const bodies = lists.map(t => $('tbody', t));
        bodies.forEach(b => { b.textContent = ''; });
        // (a chosen sign shows all of them at once, the whole list begins with the first hundred)
        const cut = sign ? shown.length : FIRST;
        shown.forEach((r, i) => bodies[i < cut || !bodies[1] ? 0 : 1].appendChild(r.tr));
        if (rest) rest.hidden = Boolean(sign);
        const line = $('[data-yr-said]'), b = sign && $('[data-yr-sign="' + sign + '"]');
        if (line) {
            line.hidden = !sign;
            line.textContent = '';
            if (b) {
                line.append(shown.length.toLocaleString('en-US') + ' with this sign: ' + $('b', b).textContent + '. ');
                const back = document.createElement('button'); back.type = 'button'; back.textContent = 'Show all'; back.className = 'yr-back';
                back.addEventListener('click', () => pick(null)); line.append(back);
            }
        }
    }
    function pick(key) {
        sign = sign === key ? null : key;
        all('[data-yr-sign]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.yrSign === sign)));
        draw();
        const at = $('#validators');
        if (sign && at) at.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
    all('[data-yr-sign]').forEach(b => { b.setAttribute('aria-pressed', 'false'); b.addEventListener('click', () => pick(b.dataset.yrSign)); });
    all('[data-yr-sort]').forEach(b => b.addEventListener('click', () => {
        sort = Number(b.dataset.yrSort);
        all('[data-yr-sort]').forEach(x => x.classList.toggle('on', x === b));
        draw();
    }));

    /* ---- the field ---- */
    const form = $('.yr-find'), input = form && $('input', form), hits = form && $('.yr-hits', form);
    if (!form || !rows.length) return;      // on the page of one validator the field leads to the list
    const find = q => {
        q = q.trim().toLowerCase();
        if (!q) return [];
        const rank = r => (r.vote.toLowerCase() === q || r.low === q ? 0 : r.low.startsWith(q) ? 1 : r.low.split(/[^\p{L}\p{N}]+/u).some(w => w.startsWith(q)) ? 2 : r.low.includes(q) ? 3 : q.length > 3 && r.vote.toLowerCase().startsWith(q) ? 4 : 9);
        return rows.map(r => [rank(r), r]).filter(x => x[0] < 9).sort((a, b) => a[0] - b[0] || b[1].value[1] - a[1].value[1]).map(x => x[1]);
    };
    let at = -1;
    function show() {
        const found = find(input.value).slice(0, 8);
        at = -1;
        hits.hidden = !input.value.trim();
        hits.textContent = '';
        found.forEach(r => {
            const li = document.createElement('li'), a = document.createElement('a'), s = document.createElement('span');
            a.href = r.href; a.textContent = r.name;
            s.textContent = r.value[1] ? Math.round(r.value[1]).toLocaleString('en-US') + ' SOL' : '';
            a.appendChild(s); li.appendChild(a); hits.appendChild(li);
        });
        if (!found.length && input.value.trim()) { const li = document.createElement('li'); li.className = 'none'; li.textContent = 'No validator with stake today has this name or key.'; hits.appendChild(li); }
        return found;
    }
    input.addEventListener('input', show);
    input.addEventListener('focus', () => { if (input.value.trim()) show(); });
    input.addEventListener('keydown', e => {
        const links = all('a', hits);
        if (e.key === 'Escape') { hits.hidden = true; return; }
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && links.length) {
            e.preventDefault();
            at = (at + (e.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length;
            links.forEach((a, i) => a.classList.toggle('on', i === at));
        }
    });
    form.addEventListener('submit', e => {
        e.preventDefault();
        const links = all('a', hits), to = links[at] || (show().length ? $('a', hits) : null);
        if (to) location.href = to.href;
    });
    document.addEventListener('click', e => { if (!form.contains(e.target)) hits.hidden = true; });

    // /2026/?q=name, from the field of another page: one of that name opens at once
    const asked = new URLSearchParams(location.search).get('q');
    if (asked) {
        input.value = asked;
        const found = find(asked), q = asked.trim().toLowerCase();
        const same = found.filter(r => r.low === q || r.vote.toLowerCase() === q);
        if (same.length === 1 || found.length === 1) { location.replace((same[0] || found[0]).href); return; }
        show(); input.focus();
        history.replaceState(null, '', ROOT);
    }
})();
