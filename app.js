/* J.Newtrition sign-offs. This file is public and holds no client information: everything on the screen comes from the
   sign-offs bot, after signing in on this device. No libraries, no tracking. The only thing it saves here is the sign-in. */
'use strict';
(function () {
  if (window.top !== window.self) { document.documentElement.replaceChildren(); return; } // never inside another page

  const API = String((window.SIGNOFFS || {}).api || '');
  const STORE = 'jn-signoffs';
  const UNDO_MS = 58000;    // the bot lets a tap be taken back for 60 seconds
  const FINISH_MS = 66000;  // and picks it up after 65
  const BATCH_MS = 20000;   // answers given in a row go out together
  const LOCK_MS = 500;      // a tap meant for one card never lands on the next
  const SLOW_MS = 12000;    // an answer that isn't saved by then says so
  const AGAIN_MS = 8000;    // no reply by then: the same request goes out again, next to the first
  const GIVE_UP_MS = 45000; // and after this it counts as failed
  const TZ = 'America/Chicago';
  const NUMBERS = ['ONBOARD', 'CHANGE'];
  const LAB = { kcal: 'Calories', protein: 'Protein', goal: 'Goal weight' };
  const UNIT = { kcal: 'a day', protein: 'grams a day', goal: 'lbs' };
  const STEP = { kcal: 50, protein: 5, goal: 1 };
  const LIMIT = { kcal: [800, 6000], protein: [30, 400], goal: [80, 500] };
  const KIND = { ONBOARD: 'New client', CHANGE: 'Calorie change', FOOD: 'Meal plan', SUPP: 'Supplement', LABS: 'New labs', 'RED FLAG': 'Red flag' };
  const ICON = { ONBOARD: 'list', CHANGE: 'scale', FOOD: 'plate', SUPP: 'supp', LABS: 'labs', 'RED FLAG': 'flag' };

  const $ = id => document.getElementById(id);
  const app = $('app'), dlg = $('dlg');

  const S = {
    key: null, saved: true, note: '',
    list: null, mode: '', clients: null, clientsAt: 0, find: '',
    tab: 'you',       // you | all
    bare: false,      // nothing drawn yet but "Getting your list"
    cur: '',          // the card he's on
    on: null,         // the card drawn on the screen, { rq, sig, of (the answer it had), name, asks }: the only one his buttons answer
    picked: false,    // he opened it himself (so a refresh doesn't move him off it)
    ed: {},           // his changes so far, by card
    out: {},          // answers on their way to the bot, by card
    taking: {},       // answers being taken back, by card: { id, name, stuck }
    mine: {},         // answers given on this screen: { rq: { id, a, name, at } }, to tell him how they turned out
    lost: {},         // answers that didn't go out because the coach sent a newer card, by the older one
    older: {},        // what he had changed on the cards a newer one replaced (their S.ed, the newest first), by that newer one
    names: [],        // everybody on the lists, to tell two people with the same first name apart
    left: [],         // how things on their way ended when the page got switched off, in words
    down: 0,          // since when his finger is on the screen
    toast: null,      // the message above the buttons: { text (or how it reads 'here' on card go, 'away' from it, or with that card 'gone'), tone, rq + id (offers Undo),
                      // go (offers Go to it), show (gone after so many ms), must (but he has to have seen it), next (the one it's in front of) }
    bar: '', barUntil: 0, // what that message's button does, and until when a tap on it doesn't count
    err: '', want: '', stale: false,
    room: {},         // the height the tags above the numbers have had, on one card: { rq, w, h }
    skew: 0, loadedAt: 0, lockUntil: 0, born: Date.now(), slow: false
  };
  let epoch = 0;      // goes up with every answer or undo; a list asked for before that is thrown away
  let finishT = 0, tickT = 0, looks = 0, fails = 0, loading = null;

  // -------------------------------------------------------------------------------------------------- small helpers

  /** Builds an element. Text only ever goes in as text, never as HTML. */
  function h(tag, props) {
    const el = document.createElement(tag), p = props || {};
    Object.keys(p).forEach(k => {
      const v = p[k];
      if (v === null || v === undefined || (v === false && !/^aria-/.test(k))) return;
      if (k === 'on') Object.keys(v).forEach(n => el.addEventListener(n, v[n]));
      else if (k === 'class') el.className = v;
      else if (k === 'value' || k === 'disabled') el[k] = v;
      else el.setAttribute(k, v === true && !/^aria-/.test(k) ? '' : String(v));
    });
    for (let i = 2; i < arguments.length; i++) put(el, arguments[i]);
    return el;
  }
  function put(el, kid) {
    if (Array.isArray(kid)) kid.forEach(k => put(el, k));
    else if (kid !== null && kid !== undefined && kid !== false && kid !== '') el.append(kid);
  }
  /** A picture only: style.css draws it, and it says nothing to a screen reader. */
  const pic = cls => h('i', { class: cls, 'aria-hidden': 'true' });
  const ico = x => pic('ico i-' + (ICON[x.type] || 'list'));
  const btn = (text, fn, cls, more) => h('button', Object.assign({ type: 'button', class: cls || '', on: { click: fn } }, more || {}), text);

  const naps = new Set();
  /** Waits, but not longer than it has to: coming back online or back to the page ends it early. */
  const sleep = ms => new Promise(r => { const up = () => { clearTimeout(t); naps.delete(up); r(); }, t = setTimeout(up, ms); naps.add(up); });
  const hurry = () => Array.from(naps).forEach(up => up());
  const has = x => x !== null && x !== undefined && x !== '';
  const F = n => Number(n).toLocaleString('en-US', { maximumFractionDigits: 1 });
  const first = s => String(s || '').split(' ')[0];
  /** What he calls a client in a message: the first name, or all of what the card says when somebody else on the lists has that first name too. */
  const nick = name => (S.names.some(x => x !== name && first(x) === first(name)) ? name : first(name));
  /** "… about Avery T.." ends on one period. */
  const neat = s => s.replace(/\.\.(?= |$)/g, '.');
  const now = () => Date.now() + S.skew;
  const fmt = (ms, o) => new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: TZ }, o)).format(new Date(ms));
  const clock = ms => fmt(ms, { hour: 'numeric', minute: '2-digit' }).replace(/\s?([AP])M/, (m, a) => (a === 'A' ? ' am' : ' pm'));
  function ymd(ms) {
    const p = {};
    new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms)).forEach(x => { p[x.type] = x.value; });
    return p.year + '-' + p.month + '-' + p.day;
  }
  const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const addDays = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
  const isDay = s => /^\d{4}-\d\d-\d\d$/.test(String(s || ''));
  const dayText = d => (isDay(d) ? new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(d + 'T12:00:00Z')) : '');
  function when(ms) {
    const n = days(ymd(ms), ymd(now()));
    return n <= 0 ? 'today ' + clock(ms) : n === 1 ? 'yesterday ' + clock(ms) : n < 7 ? fmt(ms, { weekday: 'short' }) + ' ' + clock(ms) : fmt(ms, { month: 'short', day: 'numeric' });
  }
  const today = () => (S.list && S.list.today) || ymd(now());
  const say = text => { $('say').textContent = text; };
  /** New words in the same place. Swapping the text itself while a finger or the mouse is down on it makes Safari drop that tap. */
  const reword = (el, text) => { const t = el.firstChild; if (el.textContent === text) return; if (t && t === el.lastChild && t.nodeType === 3) t.nodeValue = text; else el.textContent = text; };
  /** Only a normal web link, and only ever opened in its own tab. */
  function link(url, text, host) {
    let u = null;
    try { u = new URL(String(url || '')); } catch (e) { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return h('a', { href: u.href, target: '_blank', rel: 'noopener noreferrer' }, text + (host ? ' (' + u.hostname.replace(/^www\./, '') + ')' : ''));
  }
  function newId() {
    const a = new Uint8Array(12);
    crypto.getRandomValues(a);
    return Array.from(a, b => b.toString(16).padStart(2, '0')).join('');
  }
  function device() {
    const u = navigator.userAgent;
    const kind = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1) ? 'iPad' : /Android/.test(u) ? 'Android' : /Macintosh/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows' : 'Browser';
    return kind + (navigator.standalone || window.matchMedia('(display-mode: standalone)').matches ? ' home screen' : '');
  }

  // -------------------------------------------------------------------------------------------------- the sign-in key

  function remember(key) {
    S.key = key;
    S.saved = true;
    try { localStorage.setItem(STORE, JSON.stringify({ t: key })); S.saved = !!localStorage.getItem(STORE); } catch (e) { S.saved = false; }
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) { /* not on this browser */ }
  }
  function recall() {
    try { const x = JSON.parse(localStorage.getItem(STORE) || 'null'); return x && /^[0-9a-f]{64}$/.test(x.t) ? x.t : null; } catch (e) { return null; }
  }
  /** Nothing typed, nothing on its way: an answer that hasn't got through is dropped for good. */
  function blank() {
    Object.keys(S.out).forEach(rq => { S.out[rq].dead = true; });
    Object.assign(S, { ed: {}, out: {}, taking: {}, mine: {}, lost: {}, older: {}, left: [], toast: null, cur: '' });
    epoch++;
  }
  function forget(note) {
    const out = unsent(false, true), back = untaken(false, true);
    if (note && out) note += ' ' + out + (several(out) ? ', so answer those again after that.' : ', so answer again after that.');
    if (note && back) note += ' ' + back + ', so check ' + (several(back) ? 'those' : 'that one') + ' after that.';
    try { localStorage.removeItem(STORE); } catch (e) { /* nothing saved */ }
    clearTimeout(finishT);
    blank();
    Object.assign(S, { key: null, note: note || '', names: [], list: null, clients: null, clientsAt: 0, on: null, picked: false, err: '', tab: 'you', find: '' });
    if (dlg.open) dlg.close();
    draw();
  }

  // -------------------------------------------------------------------------------------------------- talking to the bot

  /**
   * Does this one still go out when he closes the page right after his tap? Yes for an answer, an undo and signing out, the first time it's
   * sent. Never for the rest, and never more than three at a time: a request like that holds its line when it hangs, also after the page
   * gave up on it, and a browser can have as few as six lines, so they'd block everything after them.
   */
  const kept = {};
  let busyLines = 0;
  function keep(q) {
    if (q.a === 'out') return true;
    if ((q.a !== 'tap' && q.a !== 'undo') || busyLines > 2 || kept[q.a + q.id]) return false;
    return (kept[q.a + q.id] = true);
  }
  async function post(body, ms) {
    const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), ms || GIVE_UP_MS), on = keep(body);
    let hangs = false;
    if (on) busyLines++;
    try {
      const res = await fetch(API, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, credentials: 'omit', cache: 'no-store',
        referrerPolicy: 'no-referrer', redirect: 'follow', keepalive: on, signal: ctrl.signal });
      const r = await res.json();
      if (!r || typeof r !== 'object') throw new Error('not an answer');
      return r;
    } catch (e) { hangs = !!e && e.name === 'AbortError'; throw e; } finally { clearTimeout(t); if (on && !hangs) busyLines--; }
  }
  /**
   * One try. When a phone changes networks a request can hang without ever failing, and he has only a minute to take an answer
   * back. So after AGAIN_MS the same one goes out again next to it, and the first reply counts. stop: not any more.
   */
  function reach(body, stop) {
    if (['list', 'clients', 'tap', 'undo'].indexOf(body.a) < 0) return post(body); // signing in counts tries, and finish may take its time
    return new Promise((ok, no) => {
      let open = 1;
      const lost = e => { clearTimeout(t); if (!--open) no(e); };
      const t = setTimeout(() => { if (stop && stop()) return; open++; post(body, GIVE_UP_MS - AGAIN_MS).then(ok, lost); }, AGAIN_MS);
      post(body).then(r => { clearTimeout(t); ok(r); }, lost);
    });
  }
  /** One request, tried again when the connection or Google hiccups. Every request is safe to repeat (an answer carries its own id). stop: no more tries. */
  async function call(q, tries, stop) {
    const key = S.key, body = Object.assign({}, q, key ? { t: key } : {});
    let r = null;
    for (let i = 0; i < (tries || 3); i++) {
      if (i) await sleep(i === 1 ? 900 : 2500);
      if (stop && stop()) return { ok: false, e: 'stopped' };
      try { r = await reach(body, stop); } catch (e) { r = null; }
      if (r && r.e !== 'error') break;
    }
    if (!r) return { ok: false, e: 'net', msg: navigator.onLine === false ? "You're offline." : "Couldn't reach the bot." };
    if (r.now) S.skew = r.now - Date.now();
    if (r.e === 'signed_out' && key && key === S.key) { forget('This device was signed out. Sign in again to keep going.'); return { ok: false, e: 'gone' }; }
    return r;
  }

  /** Gets the list again. kind: 'list' or 'finish' (which first lets the bot send what's past its minute). */
  function load(kind, more) {
    if (loading) return loading.then(() => (kind === 'finish' || more ? load(kind, more) : null));
    const mine = epoch;
    loading = (async () => {
      const r = await call(Object.assign({ a: kind || 'list' }, more || {}), kind === 'finish' ? 1 : 3);
      if (!S.key || r.e === 'gone') return null;
      if (!r.ok) {
        if (r.e === 'off') { switchedOff(r); return null; }
        S.err = r.msg || 'Something went wrong.';
        fails++;
        if (!S.list) draw(); else { plan(); redraw(); }
        return null;
      }
      S.err = '';
      fails = 0;
      if (mine !== epoch) { setTimeout(() => load(), 1500); return null; } // he answered something meanwhile: this one is out of date
      setList(r);
      if (r.later) S.later = Date.now(); else if (kind === 'finish') S.later = 0;
      plan();
      return r;
    })().finally(() => { loading = null; });
    return loading;
  }

  async function loadClients(force) {
    if (!force && S.clients && Date.now() - S.clientsAt < 5 * 60000) return;
    const r = await call({ a: 'clients' });
    if (!S.key || r.e === 'gone') return;
    if (r.ok) { S.clients = r; S.clientsAt = Date.now(); S.cerr = ''; } else S.cerr = r.msg || 'Something went wrong.';
    if (S.tab === 'all') redraw();
  }
  /** The page is switched off (the DESK row). text: how something that was on its way ended. */
  function switchedOff(r, text) {
    if (text) S.left.push(text);
    Object.assign(S, { list: null, err: 'off', offMsg: r.msg || '', toast: owed(S.toast) });
    hurry(); // whatever is still on its way hears it too
    draw();
  }

  // -------------------------------------------------------------------------------------------------- the list

  const items = () => (S.list ? S.list.items : []), done = () => (S.list ? S.list.done : []);
  const yours = () => items().filter(x => x.group === 'you');
  const card = rq => items().concat(done()).find(x => x.rq === rq) || null;
  /** Has his answer, on its way or out, and isn't back on anybody's list. */
  const answered = it => !!(it.decided && (it.decided.waiting || !it.group));

  /** Where he finds a card now. */
  const where = it => (answered(it) ? 'under Done today' : { talk: 'under Talking', coach: 'under Waiting on the coach' }[it.group] || 'in your list');
  /** His numbers didn't go in the app, or wouldn't come out of it again. */
  const trouble = it => { const a = (it.decided || {}).app || {}; return ['failed', 'slipped', 'stuck', 'left'].indexOf(a.state) >= 0 || !!a.then; };

  /** Is this still the card that was drawn, with the answer it had then? */
  const drawn = (it, on) => it.sig === on.sig && (it.decided ? it.decided.id === on.of || (it.decided.taps || []).indexOf(on.of) >= 0 : !on.of);

  /** The card that replaced this one: the coach sent a newer one for the same client. */
  const newer = rq => items().concat(done()).find(x => (x.old || []).indexOf(rq) >= 0) || null;

  /** The messages he still has to tick off, or hasn't had the time to read. rq (one or more): he's dealing with that card now, so the ones about it are done with. */
  function owed(t, rq) {
    if (!t) return null;
    t.next = owed(t.next, rq);
    const seen = t.show && (!t.must || (t.till && !t.boxed && Date.now() > t.till - t.show + 2500)); // on the screen long enough to read it
    const on = [t.about, t.go, ((t.go && goal(t)) || {}).rq]; // also when it's about a card this one has replaced
    if (seen || t.rq || t.off || [].concat(rq || []).some(x => x && on.indexOf(x) >= 0)) return t.next;
    if (t.show) t.till = 0; // it gets its full time when it comes back
    return t;
  }
  /** A new message. The ones he still has to tick off stay behind it and come back after. */
  function tell(t, rq) {
    t.next = owed(S.toast, rq);
    S.toast = t;
  }
  const hush = () => { S.toast = (S.toast && S.toast.next) || null; };
  /** The card a message is about, by now, and whether he's on it: 'here', 'away', or 'gone' when it isn't on the lists any more. */
  const goal = t => card(t.go) || newer(t.go);
  const spot = t => { const to = t.go && goal(t); return !to ? 'gone' : S.tab === 'you' && S.cur === to.rq ? 'here' : 'away'; };
  const wording = t => neat(typeof t.text === 'function' ? t.text(spot(t)) : t.text);
  /** The message, for a screen reader. */
  const speak = more => say(wording(S.toast) + neat(more || ''));

  function setList(r) {
    if (S.mode && S.mode !== r.mode) { // the practice round is over, or starts: nothing from the other one carries over
      Object.assign(S, { list: null, ed: {}, mine: {}, lost: {}, older: {}, toast: null, cur: '', picked: false, clients: null, clientsAt: 0 });
      if (S.tab === 'all') setTimeout(() => loadClients(), 0);
    }
    S.mode = r.mode;
    const keep = card(S.cur);
    S.list = { mode: r.mode, today: r.today, quiet: r.quiet || 0, sets: !!r.sets, items: r.items || [], done: r.done || [], went: r.went || [] };
    S.names = Array.from(new Set(items().concat(done()).map(x => x.name)));
    S.left = [];
    Object.keys(S.out).forEach(rq => shelve(rq, S.out[rq].d));
    S.loadedAt = Date.now();
    const words = carry();
    Object.keys(S.older).forEach(rq => { const x = card(rq); if (!x || (answered(x) && !x.decided.waiting)) delete S.older[rq]; });
    if (S.want) {
      const rq = S.want, x = card(rq) || newer(rq);
      S.want = '';
      if (x) { S.tab = 'you'; S.cur = x.rq; S.picked = true; if (x.rq !== rq) replaced(x); } else tell({ text: rq + " isn't waiting any more.", show: 7000 });
    }
    let it = card(S.cur);
    if (keep && !it && newer(keep.rq)) {
      it = newer(keep.rq);
      S.cur = it.rq;
      S.picked = true;
      replaced(it, words[it.rq]);
    } else if (keep && it && keep.rq === it.rq && !S.mine[it.rq] && answered(it) && (!answered(keep) || (keep.decided.id !== it.decided.id && (it.decided.taps || []).indexOf(keep.decided.id) < 0))) {
      tell({ text: elsewhere(it), show: 9000 });
    }
    if (!it || (!S.picked && (it.group !== 'you' || answered(it)))) settle();
    outcomes();
    redraw();
  }
  /** The coach sent a newer card for the one he was on. words: what he had typed that came along. */
  function replaced(it, words) {
    const came = !words ? '' : words.length > 1 ? 'What you typed is still there.' : { note: 'Your note came along.', draft: 'The note you started came along.', talk: 'Your question is still in the box.', no: 'Your reason is still in the box.' }[words[0]];
    tell({ go: it.rq, about: it.rq, show: 9000, must: true, text: at => it.coach + ' sent a newer card for ' + nick(it.name) + (at === 'here' ? ', and this is it.' : '.') + had(goal({ go: it.rq })) + (came ? ' ' + came : '') }, it.rq);
  }
  /** He answered it somewhere else than on this page. */
  function elsewhere(it) {
    const v = (it.decided || {}).via;
    return nick(it.name) + ' was just answered ' + (v === 'slack' ? 'in Slack' : v === 'sheet' ? 'in the sheet' : v === 'auto' ? 'by the bot' : 'on another device') + '.';
  }
  /**
   * What he typed on a card that was replaced goes along to the newer one (which words those are: the answer, by newer card). What he had
   * changed doesn't, that one has its own numbers. It's kept in S.older, so the newer card can say what it was.
   */
  function carry() {
    const came = {};
    Array.from(new Set(Object.keys(S.ed).concat(Object.keys(S.older)))).forEach(rq => {
      const to = !card(rq) && !S.out[rq] && newer(rq), a = S.ed[rq];
      if (!to || answered(to)) return;
      const b = pen(to), words = a ? ['note', 'draft', 'talk', 'no'].filter(k => a[k] && !b[k]) : [];
      words.forEach(k => { b[k] = a[k]; });
      if (words.length) came[to.rq] = (came[to.rq] || []).concat(words);
      S.older[to.rq] = (a ? [a] : []).concat(S.older[rq] || [], S.older[to.rq] || []); // the thing itself: his cursor can still be in one of its boxes
      delete S.ed[rq];
      delete S.older[rq];
    });
    return came;
  }
  /** What he had changed on the card this one replaced, as long as this one says something else and he hasn't touched it: "had 1,725 cal and left out Creatine". */
  function older(it) {
    const all = S.older[it.rq];
    if (!all || answered(it) || NUMBERS.indexOf(it.type) < 0) return '';
    const e = edit(it), v = {}, gone = [], out = [];
    Object.keys(LAB).forEach(k => {
      const o = all.find(x => has(x.v[k]) && x.v[k] !== x.was.v[k]);
      if (o && o.v[k] !== e.v[k] && e.v[k] === e.was.v[k]) v[k] = o.v[k];
    });
    all.forEach(o => o.left.forEach(x => { if (o.was.left.indexOf(x) < 0 && e.left.indexOf(x) < 0 && gone.indexOf(x) < 0 && (it.ask.supps || []).indexOf(x) >= 0) gone.push(x); }));
    if (has(v.kcal) || has(v.protein)) out.push('had ' + numbersText({ kcal: v.kcal, protein: v.protein }));
    if (has(v.goal)) out.push('had a goal of ' + F(v.goal) + ' lbs');
    if (gone.length) out.push('left out ' + listOf(gone));
    const o = it.type === 'CHANGE' && all.find(x => isDay(x.start) && x.start !== x.was.start), from = o && (o.start < today() ? today() : o.start);
    if (from && from !== e.start && e.start === e.was.start) out.push('had it start ' + (from === today() ? 'today' : dayText(from)));
    return listOf(out);
  }
  const had = it => { const x = it && older(it); return x ? ' On the older one you ' + x + '.' : ''; };
  /** One card the way a newer list has it, or the one that replaced it. The rest stays: that list can be from before his other answers were saved. */
  function place(r, rq) {
    const n = (r.items || []).concat(r.done || []).find(y => (y.old || []).indexOf(rq) >= 0);
    ['items', 'done'].forEach(k => {
      const x = (r[k] || []).find(y => y.rq === rq);
      S.list[k] = S.list[k].filter(y => y.rq !== rq);
      if (x) S.list[k].unshift(x);
    });
    if (n && !card(n.rq)) S.list[(r.items || []).indexOf(n) >= 0 ? 'items' : 'done'].push(n);
    carry();
  }
  /** A list that came back with an answer or an undo. moved: he did something else meanwhile, so it only counts for this card. */
  function took(r, rq, moved) {
    if (!moved || !S.list) { setList(r); return; }
    place(r, rq);
    if (S.cur && !card(S.cur)) settle();
    setTimeout(() => load(), 50);
  }
  /** Shows a card as answered before the bot's list has caught up. */
  function shelve(rq, d) {
    const i = S.list.items.findIndex(x => x.rq === rq), j = S.list.done.findIndex(x => x.rq === rq);
    const it = i >= 0 ? S.list.items.splice(i, 1)[0] : j >= 0 ? S.list.done.splice(j, 1)[0] : null;
    if (it) S.list.done.unshift(Object.assign({}, it, { decided: d }));
  }
  /** The first card that needs him, or none. */
  function settle() { const y = yours()[0]; S.cur = y ? y.rq : ''; S.picked = false; }

  /** Tells him how his last answers turned out, once each. */
  function outcomes() {
    const news = [], msgs = [], app = x => (x.decided || {}).app || {}, warn = x => msgs.push(Object.assign({ tone: 'warn' }, x));
    Object.keys(S.mine).forEach(rq => {
      const m = S.mine[rq], it = card(rq), d = it && it.decided, mine = d && (d.taps || []).indexOf(m.id) >= 0, who = nick(m.name), e = S.ed[rq], to = it ? null : newer(rq);
      if (S.out[rq] || S.taking[rq] || (d && (d.waiting || (mine && !d.sent)))) return; // not out yet
      delete S.mine[rq];
      if (mine) { // the next time he opens it, it starts from there. After a question his numbers and his note wait for the answer
        news.push(it);
        if (e && d.a === 'approve') delete S.ed[rq]; else if (e) e[d.a] = '';
      } else if (it && it.group && (it.group === 'you' || !d || d.at < m.at)) warn({ go: rq, text: who + ' is back ' + where(it) + ". Your answer didn't go out." });
      else if (it && d) msgs.push({ show: 9000, must: true, about: rq, text: elsewhere(it) + ' That one counts.' });
      else if (!it && S.list.went.indexOf(m.id) >= 0) { // it did go out, on a card that isn't there any more
        if (to && !answered(to)) msgs.push({ show: 9000, must: true, go: to.rq, about: to.rq, text: at => to.coach + (m.a === 'talk' ? ' got your question about ' : ' has your answer on ') + who + ' and sent a newer card' + (at === 'here' ? ', and this is it.' : '.') });
      } else if (!it && now() - m.at < 6 * 86400000) { // the bot remembers for a week which ones did
        S.lost[rq] = true;
        const no = 'Your answer on ' + who + " didn't go out. ";
        if (to && answered(to)) msgs.push({ show: 9000, must: true, about: to.rq, text: 'Your answer on ' + who + "'s older card didn't go out. The newer one counts." });
        else if (to) warn({ go: to.rq, about: to.rq, text: at => no + to.coach + ' sent a newer card' + (at === 'here' ? ', and this is it.' : at === 'away' ? ', so answer that one.' : '.') });
        else if (ymd(m.at) === today() || now() - m.at < 10 * 60000) warn({ text: no + "The card isn't there any more." }); // a card from before today is off the list anyway
      }
    });
    const odd = news.filter(trouble), bad = odd[0], names = Array.from(new Set(odd.map(x => nick(x.name))));
    if (odd.length > 1) warn({ text: (names.length > 1 ? listOf(names) + " need a look. They're" : names[0] + " needs a look. It's") + ' red in your lists.' });
    else if (bad) {
      const who = nick(bad.name), a = app(bad);
      warn({ text: ['failed', 'slipped'].indexOf(a.state) >= 0 ? "The app didn't take " + who + "'s numbers, so " + bad.coach + ' was asked to set them.' : bad.coach + ' has your answer on ' + who + '. ' + stays(a.then || a, bad.coach) + '.' });
    }
    // Good news never covers an undo he can still use, or a message he hasn't read or ticked off yet. The lists have it too
    const t = S.toast, first = t && (t.rq ? !!card(t.rq) && undoable(card(t.rq)) : !t.show || t.must);
    if (!msgs.length && news.length && !first) {
      const x = news[0], a = app(x), who = nick(x.name);
      tell({ tone: 'ok', show: 6000, text: news.length > 1 ? news.length + ' answers went out.' : x.decided.a !== 'approve' ? x.coach + (x.decided.a === 'talk' ? ' has your question about ' : ' has your answer on ') + who + '.'
        : a.state !== 'set' ? x.coach + ' knows about ' + who + '.' : who + "'s numbers " + (a.half ? 'went to the app. The bot double-checks them tomorrow.' : 'are in the app.') + (a.goalLeft ? ' ' + x.coach + ' adds the goal weight.' : '') });
    }
    msgs.sort((x, y) => (x.show ? 0 : 1) - (y.show ? 0 : 1)).forEach(x => tell(x, x.about)); // the ones he has to tick off in front
    if (msgs.length) speak();
  }

  /** When the next answer is past its minute, asks the bot to send it. The bot also does it by itself within 5 minutes. */
  function plan() {
    clearTimeout(finishT);
    if (!S.key || !S.list) return;
    const at = done().filter(x => x.decided && x.decided.waiting && !S.out[x.rq] && !S.taking[x.rq]).map(x => x.decided.at);
    if (!at.length) { looks = 0; return; }
    if (S.later) { // another run had it, or the page is on an older version: the bot's own round picks it up
      if (looks++ < 10) finishT = setTimeout(() => load(), 45000);
      return;
    }
    const due = Math.min(Math.min.apply(null, at) + FINISH_MS + BATCH_MS, Math.max.apply(null, at) + FINISH_MS);
    finishT = setTimeout(() => load('finish'), Math.max(1500, due - now()) + Math.min(fails, 4) * 15000);
  }

  // -------------------------------------------------------------------------------------------------- what's on a card

  /**
   * What he has changed on a card so far. Starts from the coach's numbers, or his own answer when he's changing one (was).
   * One object per card for as long as the page is open. When the card or his answer on it changes, what he set himself stays and the
   * rest follows. While an answer is on its way, the card shows that answer, and what he had is kept for when he takes it back.
   */
  function edit(it) {
    const old = S.ed[it.rq], of = it.decided ? it.decided.id : '', was = begin(it);
    if (it.decided && it.decided.waiting) return Object.assign(nothing(), begin(it), { goalOpen: was.goal, was: was });
    if (old && old.sig === it.sig && old.of === of && old.day === today()) return old;
    const e = old || (S.ed[it.rq] = nothing());
    Object.keys(LAB).forEach(k => { if (e.v[k] === e.was.v[k]) e.v[k] = was.v[k]; });
    if (e.start === e.was.start || e.start < today()) e.start = was.start < today() ? today() : was.start;
    e.left = JSON.stringify(e.left) === JSON.stringify(e.was.left) ? was.left.slice() : e.left.filter(x => (it.ask.supps || []).indexOf(x) >= 0);
    return Object.assign(e, { sig: it.sig, of: of, day: today(), goalOpen: e.goalOpen || was.goal, was: was });
  }
  const nothing = () => ({ v: {}, start: '', left: [], goalOpen: false, note: '', draft: '', talk: '', no: '', was: { v: {}, start: '', left: [] } }); // draft: a note he hasn't saved
  /** The same object, also while an answer is on its way: for words he typed. */
  const pen = it => S.ed[it.rq] || (it.decided && it.decided.waiting ? (S.ed[it.rq] = nothing()) : edit(it));
  /** A card as it starts. goal: his answer has a goal weight the coach didn't ask about, so that box is open. */
  function begin(it) {
    const b = base(it), d = it.decided && it.decided.a === 'approve' ? it.decided : null, v = {};
    Object.keys(LAB).forEach(k => { v[k] = d && has(d[k]) ? d[k] : b[k]; });
    return { v: v, start: (d && d.start) || startOf(it), left: d && d.supps ? (it.ask.supps || []).filter(x => d.supps.indexOf(x) < 0) : [], goal: !!d && has(d.goal) && !has(it.ask.goal) };
  }
  /** The coach's number, or today's when the card doesn't ask about it. */
  function base(it) {
    const o = {}, n = it.now || {};
    Object.keys(LAB).forEach(k => { o[k] = has(it.ask[k]) ? it.ask[k] : it.missing.indexOf(LAB[k]) >= 0 ? null : has(n[k]) ? n[k] : null; });
    return o;
  }
  const startOf = it => (isDay(it.ask.start) && it.ask.start > today() ? it.ask.start : today());
  const moved = e => JSON.stringify([e.v, e.start, e.left]) !== JSON.stringify([e.was.v, e.was.start, e.was.left]);
  const dirty = it => { const e = it && S.ed[it.rq]; return !!e && (moved(e) || !!e.note); };
  /** Has he changed or typed anything on this card? */
  const begun = it => { const e = it && S.ed[it.rq]; return !!e && (moved(e) || !!(e.note || e.draft || e.talk || e.no)); };

  /** The number boxes on this card: { k, must }. */
  function boxes(it) {
    if (NUMBERS.indexOf(it.type) < 0) return [];
    const e = edit(it), off = it.ask.off || {}, out = [];
    Object.keys(LAB).forEach(k => {
      if (off[k]) return;
      const miss = it.missing.indexOf(LAB[k]) >= 0;
      if (it.type === 'CHANGE' && k === 'goal' && !has(it.ask.goal) && !miss && !e.goalOpen) return;
      out.push({ k: k, must: it.type === 'ONBOARD' || miss || has(it.ask[k]) });
    });
    // A card about the goal weight only
    return it.word === 'Goal weight' ? out.filter(b => b.k === 'goal' || has(it.ask[b.k])) : out;
  }
  const typed = (it, k) => { const m = (it.read || []).map(x => x.match(/^(Calories|Protein|Goal weight|Start) \((.*)\)$/)).find(x => x && x[1] === k); return m && !/^(missing$|needed for )/.test(m[2]) ? m[2] : ''; };

  /** The checks that move with the numbers: [tone, text]. */
  function live(it, e) {
    const f = it.facts || {}, off = it.ask.off || {}, shown = boxes(it).map(b => b.k), v = e.v, out = [];
    const kcal = off.kcal ? null : v.kcal, protein = off.protein ? null : v.protein;
    if (off.kcal && off.protein) out.push(['info', it.ask.photo ? 'Picture tracking, no number targets' : 'No calorie or protein targets']);
    if (shown.indexOf('kcal') >= 0 && has(kcal)) {
      if (kcal < 1000) out.push(['bad', 'Under 1,000 calories']);
      if (kcal > 4000) out.push(['bad', 'Over 4,000 calories']);
      if (!f.rest) out.push(['warn', "Resting burn can't be checked"]);
      else if (kcal >= f.rest) out.push(['ok', 'Above resting burn (' + F(f.rest) + ')']);
      else out.push([S.list.quiet && has(f.lb) && f.lb >= S.list.quiet ? 'info' : 'bad', 'Below resting burn (' + F(f.rest) + ')']);
    }
    if (shown.indexOf('protein') >= 0 && has(protein)) {
      if (has(kcal) && kcal > 0) { const p = Math.round(protein * 400 / kcal); out.push(p < 30 ? ['warn', 'Protein only ' + p + '%'] : ['ok', 'Protein ' + p + '%']); }
      if (protein < 60) out.push(['warn', 'Under 60 g protein']);
      if (protein > 300) out.push(['warn', 'Over 300 g protein']);
    }
    if (shown.indexOf('goal') >= 0 && has(v.goal)) {
      if (has(f.minGoal) && v.goal < f.minGoal) out.push(['bad', 'Goal is under the healthy range (' + F(f.minGoal) + ' lbs and up)']);
      else if (has(f.lb) && v.goal > f.lb + 0.5) out.push(['info', "Goal is above today's weight"]);
      else if (has(f.minGoal) && has(f.lb)) out.push(['ok', 'Goal is in the healthy range']);
    }
    if (answered(it) && !moved(e)) return out; // he's only looking
    if (!answered(it) && (it.old || []).some(rq => S.lost[rq])) out.push(['warn', "Your answer on the older card didn't go out"]);
    const before = older(it);
    if (before) out.push(['warn', 'On the older card you ' + before]);
    if (NUMBERS.indexOf(it.type) < 0) return out;
    const n = it.now || {}, sets = k => shown.indexOf(k) >= 0 && has(v[k]) && (has(it.ask[k]) || it.missing.indexOf(LAB[k]) >= 0 || v[k] !== n[k]);
    // Numbers he approved for a later day, and what this does to them
    (it.ahead || []).forEach(a => {
      const has_ = Object.keys(LAB).filter(k => has(a[k])), hit = has_.filter(k => sets(k) && v[k] !== a[k]), rest = has_.filter(k => !sets(k)), sooner = e.start <= a.start;
      if (!hit.length && !rest.length) return;
      out.push([hit.length && sooner ? 'warn' : 'info', 'You approved ' + numbersText(a) + ' from ' + dayText(a.start) + '. '
        + (!hit.length ? 'That still starts then.' : !sooner ? 'That counts until this starts.' : hit.length === has_.length ? 'This replaces it.' : 'This replaces the ' + listOf(hit.map(k => LAB[k].toLowerCase())) + '.')]);
    });
    // The app had something else than what he approved. Calories or protein from here go in together with his own other number
    const both = S.list.sets && !off.kcal && !off.protein && !/cycling/i.test(it.ask.kind || '') && (sets('kcal') || sets('protein'));
    if (it.odd) ['kcal', 'protein'].filter(k => has(it.odd[k]) && has(n[k])).forEach(k => {
      const u = k === 'kcal' ? ' cal' : ' g protein';
      out.push(['warn', 'The app had ' + F(it.odd[k]) + u + ' (' + when(it.odd.at) + '), not the ' + F(n[k]) + ' you approved.' + (both && !sets(k) ? ' Approving this puts yours back' + (e.start > today() ? ' on ' + dayText(e.start) : '') + '.' : '')]);
    });
    return out;
  }
  /** Why a card has a red dot, in a few words, or nothing. */
  function flag(it) {
    if (it.flag) return 'Red flag';
    const c = (it.checks || []).filter(x => x.s === 'bad').map(x => x.t).concat(live(it, edit(it)).filter(x => x[0] === 'bad').map(x => x[1]))[0];
    return c ? c.replace(/( \(|: ).*$/, '') : '';
  }
  const flagged = it => !!flag(it);

  /** The big button's words, or null while a box is empty. */
  function approveText(it, e) {
    const d = it.decided && it.decided.a === 'approve' && !it.decided.waiting ? it.decided : null;
    if (it.type === 'LABS') return "Got it, I'll review them";
    if (it.type === 'RED FLAG') return 'Got it, carry on'; // what the coach is told
    if (it.type === 'FOOD') return 'Approve the meal plan';
    if (it.type === 'SUPP') return 'Approve';
    const b = boxes(it), v = {}, off = it.ask.off || {};
    if (it.type === 'CHANGE' && e.odd) return null;
    if (b.some(x => (x.must && !has(e.v[x.k])) || (has(e.v[x.k]) && (e.v[x.k] < LIMIT[x.k][0] || e.v[x.k] > LIMIT[x.k][1])))) return null;
    b.forEach(x => { v[x.k] = e.v[x.k]; });
    const from = base(it), parts = [];
    if (has(v.kcal)) parts.push(F(v.kcal) + (has(v.protein) ? '' : ' cal'));
    if (has(v.protein)) parts.push(F(v.protein) + ' g' + (has(v.kcal) ? '' : ' protein'));
    let s = parts.join(' / ');
    if (has(v.goal) && (!s || v.goal !== from.goal)) s += (s ? ', ' : '') + 'goal ' + F(v.goal) + (s ? '' : ' lbs');
    if (!s) return off.kcal && off.protein && !b.length ? (d ? 'Approve again' : 'Approve, no number targets') : null;
    if (off.kcal && off.protein) return 'Approve, ' + s;
    if (it.type === 'CHANGE' && e.start > today()) s += ' from ' + (days(today(), e.start) < 7 ? dayText(e.start).split(',')[0] : dayText(e.start).split(', ')[1]);
    return (d ? 'Change to ' : 'Approve ') + s;
  }
  const numbersText = (d, off) => {
    const a = [];
    if (has(d.kcal)) a.push(F(d.kcal) + (has(d.protein) ? '' : ' cal'));
    if (has(d.protein)) a.push(F(d.protein) + ' g' + (has(d.kcal) ? '' : ' protein'));
    let s = a.join(' / ');
    if (!s && off && off.kcal) s = 'No number targets';
    if (has(d.goal)) s += (s ? ', ' : '') + 'goal ' + F(d.goal);
    return s;
  };

  /** The app after numbers of his were meant to come out of it again (a: state stuck or left), in words. */
  function stays(a, coach) {
    const to = a.to ? numbersText(a.to) : '';
    if (a.state === 'left') return "This client isn't on a coach's list any more, so the bot left the app alone" + (a.shows ? '. It shows ' + F(a.shows) + ' cal' : '');
    if (a.hand) return 'Somebody changed the app by hand (' + F(a.hand) + ' cal), so the bot left it alone' + (to ? '. ' + coach + ' was asked to make it ' + to : '');
    if (a.was) return numbersText(a.was) + ' is still in the app' + (to ? '. ' + coach + ' was asked to change it back to ' + to : ', and ' + coach + ' knows');
    return coach + (to ? ' was asked to make sure the app has ' + to : ' was asked to check the app');
  }
  /** How an answered card stands: [tone, text]. */
  function standing(it) {
    const d = it.decided || {}, a = d.app || {}, o = S.out[it.rq], coach = it.coach;
    const n = NUMBERS.indexOf(it.type) >= 0 ? numbersText(d, d.off || it.ask.off) : '';
    const what = d.a === 'approve' ? n || (it.type === 'LABS' ? 'On your list' : it.type === 'RED FLAG' ? 'Seen' : 'Approved') : d.a === 'talk' ? 'You asked ' + coach : d.a === 'hold' ? 'On hold' : 'Sent back to ' + coach;
    if (S.taking[it.rq]) return ['', what + '. Taking it back'];
    if (o) return o.stuck ? ['bad', what + '. Not sent yet'] : ['', what + '. Saving'];
    if (d.waiting) return ['', what];
    const by = d.via === 'slack' ? ' in Slack' : d.via === 'sheet' ? ' in the sheet' : d.via === 'auto' ? ', automatic' : '', yes = d.a === 'approve';
    if (d.sent === false) return ['', what + by + '. Going out now'];
    // What an earlier OK put in the app, after a later no, a question, or an OK for the goal weight only
    if (a.state === 'stuck' || a.state === 'left') return ['bad', what + by + '. ' + stays(a, coach)];
    if (a.state === 'back') return [yes ? 'ok' : 'talk', what + by + '. The app is back to ' + (numbersText(a) || 'the old numbers') + (a.half ? ', double-checked tomorrow' : '')];
    if (!yes) return ['talk', what + by + (a.state === 'dropped' ? '. It never went in the app' : '')];
    if (!n) return ['ok', what + by];
    const goal = a.goalLeft && has(d.goal), nums = goal ? numbersText({ kcal: d.kcal, protein: d.protein }) : n, then = goal ? '. ' + coach + ' adds the goal, ' + F(d.goal) + ' lbs' : '';
    const other = ['kcal', 'protein'].some(k => has(d[k]) && has(a[k]) && a[k] !== d[k]), old = a.then ? '. ' + stays(a.then, coach) : '';
    if (a.state === 'set') return ['ok', nums + (other ? '. With your newer answer the app has ' + numbersText({ kcal: a.kcal, protein: a.protein }) : a.half ? '. Sent to the app, double-checked tomorrow' : ', in the app') + then];
    if (a.state === 'pending') return [old ? 'bad' : 'ok', nums + ', goes in ' + dayText(a.day) + then + old];
    if (a.state === 'newer' || a.state === 'dropped') return [old ? 'bad' : 'ok', n + ". You've approved newer numbers since, so those count" + old];
    if (a.state === 'failed') return ['bad', n + ". The app didn't take it, so " + coach + ' was asked'];
    if (a.state === 'slipped') return ['bad', n + ". It didn't stick in the app, so " + coach + ' was asked'];
    return [old ? 'bad' : 'ok', n + ({ coach: ', in the app', writing: ', going in now' }[a.state] || ', ' + coach + ' sets it' + (a.why ? ' (' + a.why + ')' : '')) + old];
  }
  /** all: every name, also when there are more than two. */
  function notYet(names, what, all) {
    const who = Array.from(new Set(names.map(nick)));
    return (names.length > 2 && !all ? names.length + ' answers' : listOf(who)) + (who.length > 1 || (names.length > 2 && !all) ? " aren't " : " isn't ") + what + ' yet';
  }
  /** "Avery isn't sent yet", while an answer is only on this page. '' when the bot has them all. stuck: only the ones that aren't getting through. */
  function unsent(stuck, all) {
    const a = Object.keys(S.out).filter(rq => !S.taking[rq] && (!stuck || S.out[rq].stuck)).map(rq => S.out[rq].name);
    return a.length ? notYet(a, 'sent', all) : '';
  }
  /** The same for what he's taking back: until the bot hears it, that answer still goes out. */
  function untaken(stuck, all) {
    const a = Object.keys(S.taking).map(rq => S.taking[rq]).filter(x => !stuck || x.stuck).map(x => x.name);
    return a.length ? notYet(a, 'taken back', all) : '';
  }
  const several = text => / aren't /.test(text);
  const left = d => Math.max(0, UNDO_MS - (now() - d.at));
  const countdown = d => { const s = Math.ceil(left(d) / 1000); return s > 0 ? 'Goes out in 0:' + String(Math.min(59, s)).padStart(2, '0') : 'Going out now'; };

  // -------------------------------------------------------------------------------------------------- answering

  /**
   * His answer, on the card he gave it on: the one on the screen, or the one a box was opened for (on). If that card isn't what
   * the bot has any more, nothing is sent and he gets to see it as it is now.
   */
  function decide(kind, text, on) {
    const from = on || S.on;
    if (!from || S.out[from.rq] || S.taking[from.rq] || (!on && performance.now() < S.lockUntil)) return;
    if (!S.list) { // the page was switched off while his box was open
      jot(from, kind, text);
      S.left.push((kind === 'talk' ? 'Your question about ' : 'Your answer on ') + nick(from.name) + " wasn't sent." + (text ? " It's still in the box once the page is back on." : ''));
      draw();
      return;
    }
    const it = card(from.rq);
    if (!it || !drawn(it, from) || (it.decided && it.decided.waiting)) { changed(from, kind, text); return; }
    const e = edit(it), nums = kind === 'approve' && NUMBERS.indexOf(it.type) >= 0;
    if (kind === 'approve' && !approveText(it, e)) return;
    const q = { a: 'tap', rq: it.rq, id: newId(), sig: it.sig, d: kind, note: kind === 'approve' ? e.note : text || '' };
    if (it.decided) q.change = 1;
    const d = { id: q.id, a: kind, kcal: null, protein: null, goal: null, start: '', supps: null, note: q.note, at: now(), by: 'Josh', via: 'page', waiting: true };
    if (nums) {
      boxes(it).forEach(b => { if (has(e.v[b.k])) q[b.k] = d[b.k] = e.v[b.k]; });
      if (it.type === 'CHANGE') q.start = d.start = e.start < today() ? today() : e.start;
      if (it.type === 'ONBOARD') q.supps = d.supps = (it.ask.supps || []).filter(x => e.left.indexOf(x) < 0);
    }
    const line = items().filter(x => x.group === 'you').map(x => x.rq), i = line.indexOf(it.rq), who = nick(it.name), loose = kind === 'approve' && e.draft && e.draft !== e.note;
    epoch++;
    const o = S.out[it.rq] = { q: q, d: d, name: it.name, was: it };
    setTimeout(() => { if (S.out[it.rq] === o && !o.stuck) { o.stuck = true; redraw(); } }, SLOW_MS);
    S.mine[it.rq] = { id: q.id, a: kind, name: it.name, at: now() };
    shelve(it.rq, d);
    const nxt = line.slice(i + 1).concat(line.slice(0, Math.max(0, i))).find(rq => (card(rq) || {}).group === 'you' && !S.out[rq] && rq !== it.rq);
    S.cur = nxt || '';
    S.picked = false;
    tell({ own: true, rq: it.rq, id: q.id, text: { approve: it.type === 'LABS' ? who + ': got it.' : it.type === 'RED FLAG' ? who + ': ' + it.coach + ' carries on.' : who + ' approved' + (loose ? ", without the note you didn't save." : '.'), talk: it.coach + ' gets your question about ' + who + '.', no: who + ' goes back to ' + it.coach + '.' }[kind] }, it.rq);
    speak(nxt ? ' Next, ' + card(nxt).name + '.' : '');
    draw();
    window.scrollTo(0, 0);
    send(it.rq);
  }
  /** The card he was answering has moved on. Nothing goes out; he sees the card as it is now, and why. */
  function changed(on, kind, text) {
    const who = nick(on.name), it = card(on.rq), next = it ? null : newer(on.rq), show = it || next;
    if (show) { S.cur = show.rq; S.picked = true; if (text) pen(show)[kind] = text; } else settle();
    tell({ own: true, about: show ? show.rq : '', tone: 'warn', text: 'Nothing was sent. ' + (next ? next.coach + ' sent a newer card for ' + who + ', and this is it.' + had(next) : !it ? who + "'s card isn't there any more." : answered(it) ? elsewhere(it) : who + "'s card just changed, so have another look.")
      + (text && show ? ' What you typed is still in the box.' : '') }, [on.rq, show ? show.rq : '']);
    speak();
    draw(true);
    window.scrollTo(0, 0);
  }

  async function send(rq) {
    const o = S.out[rq], at = epoch;
    if (!o) return;
    const r = await call(o.q, 3, () => o.dead);
    if (S.out[rq] !== o || o.dead) return; // taken back, or signed out
    if (r.e === 'net') { // it keeps trying while the page is open; the same id never counts twice
      o.stuck = true;
      redraw();
      await sleep(8000);
      return send(rq);
    }
    const later = at !== epoch;
    epoch++;
    delete S.out[rq];
    if (r.off) {
      delete S.mine[rq];
      switchedOff(r, 'Your answer on ' + nick(o.name) + (r.ok ? ' is saved. It goes out by itself.' : " didn't get there, so answer that one in Slack."));
      return;
    }
    if (r.ok) {
      o.d.at = r.sent ? 0 : r.at || o.d.at; // sent: it went out while this page couldn't reach the bot, so there's no minute left
      if (r.sent && S.toast && S.toast.rq === rq) hush();
      S.later = 0;
      looks = 0;
      plan();
      redraw();
      return;
    }
    delete S.mine[rq];
    if (r.list) took(r.list, rq, later);
    else if (S.list) { // not saved: put the card back the way it was
      place({}, rq);
      (o.was.decided && !o.was.group ? S.list.done : S.list.items).unshift(o.was);
    }
    const back = card(rq), next = back ? null : newer(rq);
    if (o.q.d !== 'approve' && o.q.note && (back || next)) pen(back || next)[o.q.d] = o.q.note;
    const to = next && !answered(next) ? next.rq : back && !answered(back) ? rq : '';
    tell({ tone: 'bad', text: nick(o.name) + ": that didn't go through. " + (r.msg || ''), go: to, about: to }, to);
    if (!S.cur) { if (to) { S.cur = to; S.picked = true; } else settle(); }
    speak();
    redraw();
  }

  /**
   * Takes an answer back. The bot hears it right away, even about an answer that's still on its way: it then never takes that one.
   * It keeps trying while there's no connection. He isn't pulled away from a card he has moved on to.
   */
  async function undo(rq, id) {
    if (S.taking[rq]) return;
    const o = S.out[rq], it = card(rq), his = it && !S.ed[rq] ? it.decided : null, name = (o || it || {}).name, who = nick(name), here = S.on ? S.on.rq : '', all = S.taking;
    if (o) o.dead = true; // no more tries
    all[rq] = { id: id, name: name };
    draw(true);
    let r = null, at = 0;
    const notYet = why => { all[rq].stuck = true; tell({ tone: 'bad', off: true, text: why + ', so ' + who + " isn't taken back yet. Keep this page open." }); redraw(); };
    const slow = setTimeout(() => { if (S.taking === all && all[rq] && !all[rq].stuck) notYet('No reply from the bot yet'); }, SLOW_MS);
    for (let i = 0; ; i++) {
      at = epoch;
      r = await call({ a: 'undo', rq: rq, id: id });
      if (S.taking !== all || r.e === 'gone') { clearTimeout(slow); return; } // signed out, or a fresh practice round
      if (r.e !== 'net' && (r.e !== 'error' || i > 3)) break;
      notYet(r.e === 'net' ? 'No connection' : "The bot isn't answering");
      await sleep(6000);
    }
    clearTimeout(slow);
    const later = at !== epoch, stay = S.tab !== 'you' || (S.on ? S.on.rq : '') !== here || busy() || !!(S.on && S.on.rq !== rq && begun(card(S.on.rq)));
    epoch++;
    delete all[rq];
    if (S.out[rq] === o) delete S.out[rq];
    if (r.ok || r.off) delete S.mine[rq];
    if (r.off) { switchedOff(r, 'Your answer on ' + who + (r.e === 'late' ? ' already went out.' : ' is taken back. Nothing went out.')); return; } // no answer of his there: it never arrived
    if (r.ok || r.list) took(r.ok ? r : r.list, rq, later); else load();
    const back = card(rq), next = back ? null : newer(rq), to = back || next; // next: the coach sent a newer card in that minute
    if (r.ok) {
      if (back && his) comeBack(back, his);
      if (next && his) { comeBack(Object.assign({}, it, { decided: null }), his); carry(); }
      if (to && !stay && (back || !answered(next))) { S.cur = to.rq; S.picked = true; }
      const gone = 'Your answer on ' + who + ' is taken back. Nothing went out. ';
      tell({ go: to ? to.rq : '', show: stay || !back ? 10000 : 5000, must: !back, text: back ? (answered(back) ? 'Your change for ' + who + ' is taken back.' : who + ' is back ' + where(back) + '.') + ' Nothing went out.'
        : !next ? gone + "The card isn't there any more." : answered(next) ? gone + 'The one on the newer card counts.'
          : at => gone + next.coach + ' sent a newer card' + (at === 'here' ? ', and this is it.' : at === 'away' ? ', so answer that one.' : '.') + had(goal({ go: next.rq })) }, to ? to.rq : rq);
    } else if (r.e === 'late') tell({ tone: 'warn', text: 'Your answer on ' + who + ' already went out.' + (next ? ' ' + next.coach + ' has sent a newer card since.' : back ? ' You can still change it ' + where(back) + '.' : '') });
    else tell({ tone: 'bad', rq: rq, id: id, text: "Couldn't take " + who + ' back. ' + (r.msg || '') });
    speak();
    plan();
    redraw();
  }

  /** An answer from before this page was opened, taken back: the card has what he answered, for him to change. */
  function comeBack(it, d) {
    const e = pen(it);
    if (d.a !== 'approve') { e[d.a] = d.note || ''; return; }
    Object.keys(LAB).forEach(k => { if (has(d[k])) e.v[k] = d[k]; });
    if (d.start && d.start >= today()) e.start = d.start;
    if (d.supps) e.left = (it.ask.supps || []).filter(x => d.supps.indexOf(x) < 0);
    if (has(d.goal) && !has(it.ask.goal)) e.goalOpen = true;
    e.note = d.note || '';
  }

  // -------------------------------------------------------------------------------------------------- the note box

  /** o: box (what it's for, or no box), text, keep (every letter), done (the button), cancel (Cancel: closing it any other way isn't one), go (the button's words), sub */
  function ask(title, o) {
    const ta = o.box ? h('textarea', { id: 'dlg-x', rows: '4', maxlength: '500', placeholder: o.box, 'aria-labelledby': 'dlg-t' }) : null;
    if (ta) { ta.value = o.text || ''; if (o.keep) ta.addEventListener('input', () => o.keep(ta.value)); }
    const close = () => dlg.close();
    dlg.replaceChildren(h('h2', { id: 'dlg-t' }, title), o.sub ? h('p', { class: 'sub' }, o.sub) : '', ta || '',
      h('div', { class: 'two' }, btn('Cancel', () => { close(); if (o.cancel) o.cancel(); }), btn(o.go, () => { const x = ta ? ta.value.replace(/\s+/g, ' ').trim() : ''; close(); o.done(x); }, 'go')));
    dlg.showModal();
    if (ta) ta.focus({ preventScroll: true });
  }
  /** Keeps words he typed about a card: on that card, the newer one that replaced it, or for when the page is back on. */
  function jot(on, kind, x) { const to = card(on.rq) || newer(on.rq), e = to ? pen(to) : S.ed[on.rq]; if (e) e[kind] = x; }
  /** Talk first or Not approved: the box names the client and stays with that card, whatever happens on the page behind it. What he typed is kept if he closes it. */
  function askAbout(kind) {
    const on = S.on, it = on && card(on.rq);
    if (!on || performance.now() < S.lockUntil) return;
    if (!it || it.sig !== on.sig) { changed(on, kind, ''); return; }
    const e = edit(it), who = nick(it.name), talk = kind === 'talk';
    ask(talk ? 'What do you want to ask ' + it.coach + ' about ' + who + '?' : 'Why not, for ' + who + '? ' + it.coach + ' sees this.', { box: !talk ? 'Optional' : it.type === 'ONBOARD' ? 'What did you base the activity level on?' : 'Your question',
      text: e[kind], keep: x => jot(on, kind, x), go: talk ? 'Send in Slack' : 'Send back', done: x => decide(kind, x, on) });
  }
  /** A note only goes along once he has saved it. What he typed before a tap beside the box stays on the card as not saved yet. */
  function askNote(it) {
    const e = S.ed[it.rq] || edit(it), put = o => { Object.keys(o).forEach(k => jot(it, k, o[k])); draw(true); };
    ask('Note for ' + it.coach + ' about ' + nick(it.name), { box: 'Goes along with your approval', text: e.draft || e.note, go: 'Save note',
      keep: x => { jot(it, 'draft', x); S.stale = true; }, cancel: () => put({ draft: '' }), done: x => put({ note: x, draft: '' }) });
  }

  // -------------------------------------------------------------------------------------------------- drawing

  const typing = () => { const a = document.activeElement; return !!(S.key && a && app.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName)); };
  /** He's typing, has a box open or his finger is on the screen: nothing moves until he's done. */
  const finger = () => S.down > 0 && Date.now() - S.down < 10000;
  const busy = () => dlg.open || typing() || finger();
  /** Draws again, or as soon as he's done with what he's doing. */
  function redraw() {
    if (!busy() || S.bare) { draw(true); return; }
    S.stale = true;
    paint();
    if (typing() && !dlg.open && !S.down) around();
  }
  /** While his cursor is in a box: the messages and the lists keep up. That box and everything above it stay as they are. */
  function around() {
    const act = app.querySelector('.act'), lists = app.querySelector('.lists'), g = app.querySelector('.groups'), all = S.tab === 'all';
    if (!act || !lists || !S.list) return;
    const was = act.querySelector('.toast'), t = toastView(true);
    if (was) was.remove();
    if (t) act.prepend(t);
    lift();
    lists.replaceWith(all ? h('div', { class: 'lists' }, foot()) : listsView(S.on && card(S.on.rq)));
    if (all && g && S.clients) g.replaceWith(groups(found()));
  }
  const catchUp = () => setTimeout(() => { if (S.stale) redraw(); }, 300); // after the tap that ended it has landed

  /** On a phone the keyboard covers the bottom of the page, or pushes these buttons up over the number he's typing. So while he types one, only Approve shows,
   *  right on top of the keyboard, with the message above it when something's wrong. It never covers the row he's typing in, and nothing else on the page moves. */
  let liftT = 0, riseT = 0, wasUp = false;
  const view = window.visualViewport; // what the keyboard leaves of the page
  const keys = () => !!view && view.scale <= 1.05 && document.documentElement.clientHeight - view.height >= 120; // the keyboard is up. Not innerHeight: near the end of the page an iPhone shrinks that one too
  const board = () => keys() && typing() && !dlg.open && !!document.activeElement.closest('.step'); // he types a number, and the keyboard is up
  function lift() {
    const m = $('main'), bar = m && m.closest('.act'), a = document.activeElement;
    if (!bar) return;
    const was = bar.style.transform;
    bar.style.transform = bar.style.clipPath = '';
    if (!board()) return;
    const top = el => el.getBoundingClientRect().top, end = el => el.getBoundingClientRect().bottom;
    const air = 7, up = end(m) + air + window.scrollY - view.pageTop - view.height; // in the page's own measure: with a keyboard up, Safari and Chrome count from different corners
    const from = [bar.querySelector('.toast.bad, .toast.warn'), m].find(x => x && top(x) - air - up >= end(a.closest('.num')));
    bar.style.clipPath = from ? 'inset(' + (top(from) - air - top(bar)) + 'px 0 ' + (end(bar) - end(m) - air) + 'px)' : 'inset(100%)'; // a phone on its side: no room for it
    if (from) bar.style.transform = 'translateY(' + -up + 'px)';
    if (from && !was) S.lockUntil = Math.max(S.lockUntil, performance.now() + 300); // it just came up there: a tap meant for what was under it doesn't count
  }
  /** Again, once things have stopped moving. Not right away: leaving the box comes before the tap that made him leave it, and that tap may be on this button. */
  const liftIn = ms => { clearTimeout(liftT); liftT = setTimeout(() => (finger() ? liftIn(ms) : lift()), ms); };
  /** The page or the keyboard is moving: out of sight until that's over. */
  function duck() {
    const bar = app.querySelector('.act');
    if (bar) { bar.style.transform = ''; bar.style.clipPath = board() ? 'inset(100%)' : ''; }
    if (typing()) liftIn(150);
    if (riseT) rise();
  }
  /** The keyboard just closed: an iPhone can leave these buttons painted where they stood, halfway up the screen, until something on the page moves. So something does. */
  function shut() {
    const was = wasUp, bar = app.querySelector('.act');
    wasUp = keys();
    if (!was || wasUp || !bar) return;
    bar.style.bottom = '1px';
    requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.bottom = ''; }));
  }
  /** Signing in: his photo sits on top, so a phone's keyboard can come up right over the box. The page slides up until the button shows too, as far as the box he's in allows.
   *  Only once the phone is done with its own sliding, or the two add up. */
  function rise() {
    clearTimeout(riseT);
    riseT = 0;
    const form = app.querySelector('.gate form'), a = document.activeElement;
    if (!form || !form.contains(a)) return;
    riseT = setTimeout(() => {
      riseT = 0;
      if (finger()) { rise(); return; }
      if (!keys() || document.activeElement !== a) return;
      const slid = window.scrollY - view.pageTop, by = Math.min(form.getBoundingClientRect().bottom + 12 + slid - view.height, a.getBoundingClientRect().top - 40 + slid); // in the page's own measure, like above
      if (by > 1) window.scrollBy(0, by);
    }, 400);
  }
  function draw(still) {
    S.stale = false;
    if (S.list && S.tab === 'you' && !card(S.cur)) settle(); // never "All clear" while something waits
    const y = window.scrollY, it = S.key && S.list && S.tab === 'you' ? card(S.cur) : null, was = S.on;
    S.on = it ? { rq: it.rq, sig: it.sig, of: it.decided ? it.decided.id : '', name: it.name, asks: JSON.stringify([it.ask, it.missing, it.said ? it.said.at : 0]) } : null;
    if (it && was && was.rq === it.rq && was.asks !== S.on.asks && !answered(it) && !(S.toast && S.toast.about === it.rq)) { // the coach did something while he was on it
      edit(it);
      tell({ text: nick(it.name) + "'s card just changed" + (dirty(it) ? ', so check the numbers again.' : '.'), show: 9000 });
    }
    if (it && (!was || was.rq !== it.rq || was.sig !== it.sig)) S.lockUntil = performance.now() + LOCK_MS; // a different card under his finger
    S.bare = !!S.key && !S.list; // then there's nothing to keep still for him
    app.className = 'app' + (S.key ? (S.tab === 'all' ? ' all' : '') : ' door');
    const parts = S.key ? (S.list ? (S.tab === 'all' ? allView() : youView(!still)) : waitView()) : doorView();
    app.replaceChildren();
    put(app, parts);
    document.title = S.key && yours().length ? '(' + yours().length + ') Sign-offs' : 'Sign-offs';
    paint();
    if (still) window.scrollTo(0, y);
    const strip = app.querySelector('.names'), on = strip && strip.querySelector('[aria-current=true]');
    if (on) strip.scrollLeft = on.offsetLeft - (strip.clientWidth - on.offsetWidth) / 2;
    clearInterval(tickT);
    if (S.key && S.list) tickT = setInterval(tick, 1000);
  }
  /** Countdown, and messages that have had their time. */
  function tick() {
    if (S.stale && !busy()) { redraw(); return; }
    if (S.toast && S.toast.till && Date.now() > S.toast.till && !(S.toast.must && S.toast.boxed)) { hush(); redraw(); return; }
    let gone = false;
    app.querySelectorAll('[data-left]').forEach(el => {
      const it = card(el.dataset.left);
      if (!it || !it.decided || !it.decided.waiting) return;
      reword(el, countdown(it.decided));
      if (left(it.decided) <= 0 && el.dataset.open) gone = true;
    });
    if (S.toast && S.toast.rq && !S.out[S.toast.rq] && !S.taking[S.toast.rq]) { const it = card(S.toast.rq); if (!it || !it.decided || left(it.decided) <= 0) { hush(); gone = true; } }
    if (gone) redraw();
  }

  function topBar() {
    const n = yours().length;
    const tab = (id, text) => btn(text, () => { if (S.tab === id) return; S.tab = id; S.find = ''; if (id === 'you' && !card(S.cur)) settle(); draw(); window.scrollTo(0, 0); if (id === 'all') loadClients(); }, '', { 'aria-pressed': S.tab === id });
    return h('header', { class: 'bar' }, pic('mk'), h('h1', null, n ? [h('em', null, n), ' waiting'] : 'Sign-offs'), h('div', { class: 'tabs', role: 'group', 'aria-label': 'Show' }, tab('you', 'Waiting'), tab('all', 'All clients')));
  }
  const practice = () => (S.list && S.list.mode === 'TEST' ? h('div', { class: 'practice' }, h('span', null, h('b', null, 'Practice round.'), " Made-up clients, and nothing gets sent."), btn('Start over', () => { blank(); load('list', { fresh: 1 }); })) : null);

  /** "Avery", "Avery T." when there are two Averys, "Avery T. (supplement)" when both cards are hers. */
  function tag(x, all) {
    const same = all.filter(o => o !== x && first(o.name) === first(x.name));
    return !same.length ? first(x.name) : x.name + (same.some(o => o.name === x.name) ? ' (' + (KIND[x.type] || x.word).toLowerCase() + ')' : '');
  }
  function youView(slide) {
    const y = yours(), it = card(S.cur), out = [topBar(), practice()];
    if (it && y.indexOf(it) < 0) out.push(btn(y.length ? '‹ Back to ' + y.length + ' waiting' : '‹ Back', () => { if (!it.decided || !it.decided.waiting) delete S.ed[it.rq]; settle(); draw(); window.scrollTo(0, 0); }, 'backto'));
    else if (y.length > 1) {
      out.push(h('nav', { class: 'names', 'aria-label': 'Waiting on you' }, y.map(x => btn([flagged(x) ? h('i', { class: 'd', title: 'Has a flag' }) : '', tag(x, y)], () => go(x.rq), '', { 'aria-current': x.rq === S.cur }))));
    }
    out.push(it ? cardView(it, slide) : clearView());
    out.push(listsView(it));
    out.push(actView(it));
    return out;
  }
  /** To another card. What he still has to tick off comes along, unless it's about that card. An answer to his own tap doesn't: he has just read it. */
  function go(rq) {
    const t = S.toast;
    Object.assign(S, { cur: rq, picked: true, tab: 'you' });
    if (!card(rq)) settle();
    if (t && !t.rq) S.toast = owed(t.own ? t.next : t, rq);
    draw();
    window.scrollTo(0, 0);
  }

  function clearView() {
    const n = done().length, rest = items().length, stuck = unsent(true), back = Object.keys(S.taking).length;
    if (back || unsent()) return h('section', { class: 'clear' }, h('h2', { class: 'plain' }, stuck ? 'Not sent yet' : back ? 'Taking it back' : 'Saving'),
      h('p', null, stuck ? "Keep this page open. It sends by itself once it gets through." : 'One moment.'));
    return h('section', { class: 'clear yay' }, pic('pic'), h('h2', null, 'All ', h('em', null, 'clear')),
      h('p', null, (n ? n + ' done today. ' : '') + (rest ? 'Nothing is waiting on you. ' : '') + (S.list.mode === 'TEST' ? 'That was the practice round.' : 'Slack pings you when the next one lands.')));
  }

  function cardView(it, slide) {
    const e = edit(it), f = it.facts || {}, d = it.decided, away = NUMBERS.indexOf(it.type) >= 0;
    const kind = it.type === 'CHANGE' && it.word === 'Goal weight' ? 'Goal weight change' : it.type === 'CHANGE' && /diet break|cycling/i.test(it.ask.kind) ? it.ask.kind : KIND[it.type] || it.word;
    const words = [];
    (it.words || []).filter(w => w.l !== 'On master list').forEach(w => words.push(h('p', { class: 'note' + (/^Client (said|asked)$/.test(w.l) ? ' quote' : '') }, w.l ? h('b', null, w.l + ' ') : '', w.t)));
    const facts = [], chips = [];
    (it.checks || []).forEach(c => { if (c.s === 'bad' || c.s === 'warn') chips.push([c.s, c.t]); else if (c.s === 'wait') chips.push(['info', c.t]); else facts.push([c.s, c.t]); });
    if (it.type === 'ONBOARD' && f.app && it.now && !has(it.now.kcal)) chips.push(['warn', 'Already in the app: ' + numbersText(f.app)]);
    if (it.late && !d) chips.push(['warn', 'Waiting ' + it.age + ' work days']);
    if (d && !answered(it) && trouble(it)) chips.push(['bad', stays(d.app.then || d.app, it.coach)]); // he asked something after numbers that are in the app
    const loose = e.draft && e.draft !== e.note;
    const other = (it.read || []).filter(x => !/^(Calories|Protein|Goal weight|Start)\b/.test(x)).map(x => x.replace(/ \(missing\)$/, ' left blank'));
    const links = [link(it.fm, 'Open in FitMetrics'), link(it.link, 'Open the card in Slack')].filter(Boolean);
    const el = h('article', { class: 'card' + (slide ? ' in' : '') + (it.type === 'RED FLAG' ? ' alert' : ''), 'data-rq': it.rq },
      ico(it),
      h('p', { class: 'kind' }, kind),
      h('h2', null, it.name),
      h('p', { class: 'sub' }, h('span', { class: 'from' }, 'From ' + it.coach + ', ' + when(it.at)), f.who ? h('br') : '', f.who || ''),
      it.flag && it.type !== 'RED FLAG' ? h('p', { class: 'flag' }, h('b', null, 'Red flag: '), it.flag) : '',
      d && (d.a === 'talk' || it.group === 'talk') && d.note && !d.waiting ? h('p', { class: 'said mine' }, h('b', null, 'You asked: '), d.note) : '',
      it.said ? h('p', { class: 'said quote' }, h('b', null, it.said.by + ' answered: '), it.said.text) : '',
      d && answered(it) ? h('p', { class: 'said mine' }, h('b', null, 'Your answer: '), standing(it)[1], d.at ? ', ' + when(d.at) : '', d.note && d.a !== 'talk' ? h('span', { class: 'q' }, '“' + d.note + '”') : '') : '',
      it.group === 'coach' ? h('p', { class: 'said' }, it.matchWhy || 'The bot asked ' + it.coach + ' for the ' + listOf(it.missing.map(x => x.toLowerCase())) + (it.askedAt ? ' ' + when(it.askedAt) : '') + '. If you already know, fill it in yourself.') : '',
      it.ask.text ? h('p', { class: 'what' }, it.ask.text) : '',
      it.plan ? h('p', { class: 'plan' }, link(it.plan, 'Open the meal plan', true) || '') : '',
      h('div', { class: 'chips', id: 'chips', 'data-fixed': JSON.stringify(chips) }),
      boxes(it).map(b => numberRow(it, e, b)),
      it.type === 'CHANGE' ? startRow(it, e) : '',
      it.type === 'CHANGE' && !(it.ask.off || {}).goal && !boxes(it).some(b => b.k === 'goal') ? btn('Change the goal weight too' + (it.now && has(it.now.goal) ? ' (' + F(it.now.goal) + ' lbs)' : ''), () => { e.goalOpen = true; draw(true); }, 'add') : '',
      away && f.ref ? h('p', { class: 'sub gap' }, 'The formula would say ' + F(f.ref.kcal) + ' cal, ' + F(f.ref.protein) + ' g') : '',
      it.type === 'ONBOARD' ? suppRow(it, e) : '',
      trend(f.avg),
      words,
      facts.length || other.length ? h('ul', { class: 'facts' }, facts.map(x => h('li', { class: x[0] }, x[1])), other.map(x => h('li', null, x))) : '',
      e.note ? h('p', { class: 'note' }, h('b', null, 'Your note '), e.note) : '',
      loose ? h('p', { class: 'note' }, h('b', null, 'Not saved yet '), e.draft) : '',
      it.state !== 'match' && it.type !== 'LABS' && it.type !== 'RED FLAG' ? btn(loose ? 'Finish your note' : e.note ? 'Edit your note' : 'Add a note for ' + it.coach, () => askNote(it), 'add') : '',
      links.length ? h('p', { class: 'links' }, links) : '');
    if (d && d.waiting) el.querySelectorAll('input, button').forEach(x => { x.disabled = true; }); // on its way: take it back to change it
    return el;
  }
  const listOf = a => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);

  function numberRow(it, e, b) {
    const k = b.k, id = 'v-' + k, clean = x => String(x).replace(k === 'goal' ? /[^\d.]/g : /\D/g, '');
    const input = h('input', { id: id, type: 'text', inputmode: k === 'goal' ? 'decimal' : 'numeric', autocomplete: 'off', enterkeyhint: 'done', placeholder: '–', 'aria-describedby': 's-' + k });
    let fresh = true, last = '', mouse = false;
    const show = () => { fresh = true; last = has(e.v[k]) ? String(e.v[k]) : ''; input.value = last && F(e.v[k]); };
    const set = n => { e.v[k] = n; paint(); };
    show();
    // Safari drops the cursor inside the old number after a tap, so 1500 typed over 1450 came out as 1415. The first digit after a tap
    // (or after + and −) starts the number over. A second tap puts the cursor where he wants it.
    input.addEventListener('focus', () => { show(); input.value = last; input.select(); });
    input.addEventListener('pointerdown', ev => { mouse = ev.pointerType === 'mouse'; if (document.activeElement === input) fresh = false; });
    input.addEventListener('click', () => { if (fresh && mouse) input.select(); }); // on an iPhone this would keep Safari from moving the box out from under the keyboard
    input.addEventListener('input', ev => {
      if (ev.data && !clean(ev.data)) { input.value = last; if (fresh) input.select(); return; } // a letter changes nothing
      let s = clean(fresh && ev.data ? ev.data : input.value);
      if (k === 'goal') s = s.replace(/^(\d*)\.?(\d?).*$/, (m, a, c) => a + (/\./.test(m) ? '.' + c : ''));
      if (s.split('.')[0].length > (k === 'kcal' ? 4 : 3)) s = last; // nor does a digit too many
      fresh = false;
      last = s;
      if (s !== input.value) input.value = s;
      set(s && isFinite(Number(s)) && Number(s) > 0 ? Number(s) : null);
    });
    input.addEventListener('keydown', ev => { if (ev.key === 'Enter') input.blur(); else if (/^(Arrow|Home|End)/.test(ev.key)) fresh = false; });
    input.addEventListener('blur', () => { show(); paint(); catchUp(); });
    const step = dir => { const n = has(e.v[k]) ? e.v[k] : has((it.now || {})[k]) ? it.now[k] : k === 'kcal' ? 1500 : k === 'protein' ? 120 : 150; set(has(e.v[k]) ? Math.min(LIMIT[k][1], Math.max(LIMIT[k][0], Math.round((n + dir * STEP[k]) * 10) / 10)) : n); show(); };
    const pm = (dir, text, word) => { const x = h('button', { type: 'button', 'aria-label': LAB[k] + ' ' + word + ' ' + STEP[k] }, text); held(x, () => step(dir)); return x; };
    return h('div', { class: 'num', 'data-k': k }, h('label', { for: id }, LAB[k], h('small', { id: 's-' + k })), h('div', { class: 'step' }, pm(-1, '−', 'down'), input, pm(1, '+', 'up')));
  }
  /** One step per tap, and it keeps going while held. A scroll that starts on the button changes nothing. */
  function held(x, fn) {
    let t = 0, ran = false;
    const stop = () => { clearTimeout(t); t = 0; };
    const again = () => { if (!x.isConnected || !S.down || document.visibilityState !== 'visible') return; ran = true; fn(); t = setTimeout(again, 95); };
    x.addEventListener('pointerdown', ev => { if (ev.button) return; ran = false; stop(); t = setTimeout(again, 430); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(n => x.addEventListener(n, stop));
    x.addEventListener('contextmenu', ev => ev.preventDefault());
    x.addEventListener('click', () => { stop(); if (ran) { ran = false; return; } fn(); });
  }
  function startRow(it, e) {
    const end = addDays(today(), 180), input = h('input', { id: 'v-start', type: 'date', min: today(), max: end });
    const read = () => { const v = input.value; e.odd = !isDay(v) || v < today() || v > end; if (!e.odd) e.start = v; paint(); };
    input.value = e.start < today() ? today() : e.start;
    e.odd = false;
    input.addEventListener('input', read);
    input.addEventListener('change', read);
    // Typed on a keyboard, a date passes through odd ones on the way (the year 0002), so it's only put right when he leaves the box
    input.addEventListener('blur', () => { if (!isDay(input.value) || input.value < today()) input.value = today(); read(); catchUp(); });
    return h('div', { class: 'num', 'data-k': 'start' }, h('label', { for: 'v-start' }, 'Starts', h('small', { id: 's-start' })), h('div', { class: 'date' }, input));
  }
  function suppRow(it, e) {
    const all = it.ask.supps || [];
    if (!all.length) return null;
    return h('div', { class: 'supps' }, h('p', null, h('b', null, 'Supplements' + (it.ask.def ? ': Default' + (all.length > 6 ? ' + ' + (all.length - 6) + ' more' : '') : '')), h('small', null, ' Tap one to leave it out')),
      h('div', { class: 'pick' }, all.map(x => btn(x, () => { const i = e.left.indexOf(x); if (i < 0) e.left.push(x); else e.left.splice(i, 1); draw(true); }, '', { 'aria-pressed': e.left.indexOf(x) < 0 }))));
  }
  /** Her weekly averages, from the first week with a weigh-in on. A week without one is null. */
  function trend(avg) {
    const pts = (avg || []).map((v, i) => [i, v]).filter(p => has(p[1]));
    if (pts.length < 2) return null;
    const from = pts[0][0], to = pts[pts.length - 1][0], n = to - from, none = n + 1 - pts.length, since = avg.length - 1 - to;
    const lo = Math.min.apply(null, pts.map(p => p[1])) - 0.6, hi = Math.max.apply(null, pts.map(p => p[1])) + 0.6;
    const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
    const at = pts.map(p => [(8 + (p[0] - from) * 284 / n).toFixed(1), (7 + (hi - p[1]) * 44 / (hi - lo)).toFixed(1)]);
    const add = (tag, k, v, cls) => { const x = document.createElementNS(NS, tag); x.setAttribute(k, v); if (cls) x.setAttribute('class', cls); svg.append(x); };
    const dots = a => a.map(p => 'M' + p.join(' ') + 'h.01').join(''); // a line with no length and round ends: stays a circle however wide the picture gets
    svg.setAttribute('viewBox', '0 0 300 58');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    add('polyline', 'points', at.map(p => p.join(',')).join(' '));
    add('path', 'd', dots(at.slice(0, -1)), 'dot');
    add('path', 'd', dots(at.slice(0, -1)), 'hole');
    add('path', 'd', dots(at.slice(-1)), 'end');
    return h('div', { class: 'trend' }, h('span', { 'aria-hidden': 'true' }, F(pts[0][1])), svg, h('span', { class: 'z', 'aria-hidden': 'true' }, F(pts[pts.length - 1][1]), h('small', null, ' lbs')), h('p', null, [
      'Weekly averages, ' + (n + 1) + ' weeks' + (none ? ' (' + none + ' without a weigh-in)' : '') + ': ' + F(pts[0][1]) + ' to ' + F(pts[pts.length - 1][1]) + ' lbs.',
      pts.length > 3 && 'The last 3: ' + pts.slice(-3).map(p => F(p[1])).join(', ') + '.',
      since && (since === 1 ? 'No weigh-ins last week.' : 'No weigh-ins in the ' + since + ' weeks after that.'),
    ].filter(Boolean).map((x, i) => [i ? ' ' : '', h('span', null, x)]))); // each sentence stays in one piece where it fits
  }

  /** The message above the buttons. boxed: his cursor is in a box, where a phone's keyboard can hide it, so its time starts again after that. */
  function toastView(boxed) {
    const t = S.toast, a = t && (t.off || (t.own && !t.rq)) ? [] : Object.keys(S.out).filter(rq => S.out[rq].stuck && !S.taking[rq]); // an answer that's only on this page comes before anything else but why his tap did nothing
    if (t && t.show && !a.length && (!t.till || t.boxed)) { t.till = Date.now() + t.show; t.boxed = !!boxed; }
    // When its button starts to mean something else and it wasn't him who did that, taps on it don't count for half a second
    const text = t ? wording(t) : '', away = !!t && spot(t) === 'away', to = away ? goal(t).rq : '';
    const does = a.length ? (a.length === 1 ? 'undo ' + a[0] : '') : !t || t.off ? '' : t.rq ? 'undo ' + t.rq : away ? 'go ' + to : t.show ? '' : 'ok ' + text;
    if (does && does !== S.bar && (a.length || !t.own)) S.barUntil = performance.now() + LOCK_MS;
    S.bar = does;
    const tap = fn => () => { if (performance.now() >= S.barUntil) fn(); };
    if (a.length) return h('div', { class: 'toast bad' }, h('span', null, unsent(true) + '. Keep this page open.'), a.length === 1 ? btn('Undo', tap(() => undo(a[0], S.out[a[0]].q.id))) : '');
    if (!t) return null;
    const it = t.rq ? card(t.rq) : null, taking = !!(t.rq && S.taking[t.rq]);
    return h('div', { class: 'toast ' + (t.tone || '') }, h('span', null, text, taking ? '' : S.out[t.rq] ? [' ', h('small', null, 'Saving')] : it && it.decided && it.decided.waiting ? [' ', h('small', { 'data-left': t.rq }, countdown(it.decided))] : ''),
      t.rq ? btn(taking ? 'Taking it back' : 'Undo', tap(() => undo(t.rq, t.id)), '', { disabled: taking }) : away ? btn('Go to it', tap(() => go(to))) : t.show || t.off ? '' : btn('OK', tap(() => { hush(); draw(true); })));
  }
  /** Can he still take this one back? */
  const undoable = x => !!(x.decided && x.decided.waiting && !S.taking[x.rq] && (S.out[x.rq] || left(x.decided) > 0));
  function actView(it) {
    const act = h('footer', { class: 'act' }, toastView());
    if (!it || S.tab !== 'you' || it.state === 'match' || S.out[it.rq] || S.taking[it.rq] || (it.decided && it.decided.waiting)) {
      if (it && undoable(it) && !(S.toast && S.toast.rq === it.rq) && !(S.out[it.rq] || {}).stuck) act.append(h('div', { class: 'two one' }, btn('Undo', () => undo(it.rq, it.decided.id))));
      return act;
    }
    const soft = it.type === 'LABS' || it.type === 'RED FLAG';
    act.append(btn('', () => decide('approve'), 'main', { id: 'main' }), h('div', { class: 'two' + (soft ? ' one' : '') }, btn('Talk first', () => askAbout('talk')), soft ? '' : btn('Not approved', () => askAbout('no'))));
    return act;
  }

  /** Everything that isn't the card in front of him. */
  function listsView(it) {
    const you = yours(), talk = items().filter(x => x.group === 'talk'), coach = items().filter(x => x.group === 'coach'), d = done();
    const small = x => h('small', null, KIND[x.type] || x.word);
    const row = (x, tone, text, more) => h('li', { 'aria-current': x.rq === S.cur && it === x ? 'true' : null }, btn([ico(x), h('b', null, x.name, small(x)), h('span', { class: tone }, text)], () => go(x.rq), 'row'), more || '');
    const open = (x, tone, text) => (trouble(x) ? row(x, 'bad', standing(x)[1]) : row(x, tone, text)); // still open, but the app needs a look
    const group = (title, rows, cls) => (rows.length ? h('section', { class: cls || '' }, h('h3', null, title), h('ul', { class: 'log' }, rows)) : '');
    return h('div', { class: 'lists' },
      group('Waiting on you', you.map(x => open(x, flag(x) ? 'bad' : '', x.type === 'RED FLAG' ? when(x.at) : flag(x) || when(x.at))), 'wide'),
      group('Talking', talk.map(x => open(x, 'talk', 'Waiting on ' + x.coach))),
      group('Waiting on the coach', coach.map(x => open(x, 'talk', x.state === 'match' ? 'Which client?' : 'Missing ' + listOf(x.missing.map(m => m.toLowerCase()))))),
      group('Done today', d.map(x => {
        const s = standing(x), w = x.decided && x.decided.waiting, can = undoable(x), clockOn = w && !S.out[x.rq] && !S.taking[x.rq];
        return row(x, s[0], [s[1], clockOn ? [h('br'), h('small', { 'data-left': x.rq, 'data-open': can ? '1' : null }, countdown(x.decided))] : ''],
          S.taking[x.rq] ? btn('Taking it back', null, 'side', { disabled: true }) : can ? btn('Undo', () => undo(x.rq, x.decided.id), 'side') : w ? '' : btn('Change', () => go(x.rq), 'side'));
      }), 'did'),
      foot());
  }
  /** What signing out does to what's still on its way. */
  const lost = (out, back) => (out ? out + ', and ' + (several(out) ? 'those' : 'that') + ' would be lost. ' : '') + (back ? back + ', so ' + (several(back) ? 'those answers' : 'that answer') + ' would still go out. ' : '');
  function foot() {
    const old = S.err && S.err !== 'off';
    return h('p', { class: 'foot' + (old ? ' bad' : '') }, h('span', null, old ? S.err + ' Showing what it had at ' + clock(S.loadedAt + S.skew) + '.' : 'Updated ' + clock(S.loadedAt + S.skew)),
      btn('Refresh', ev => { ev.currentTarget.textContent = 'Refreshing'; if (S.tab === 'all') loadClients(true); load(); }),
      btn('Sign out', () => ask('Sign out on this device?', { sub: lost(unsent(false, true), untaken(false, true)) + "You'll need your passphrase to get back in.", go: 'Sign out', done: () => { call({ a: 'out' }, 1); forget(); } })));
  }

  function allView() {
    const r = S.clients, out = [topBar(), practice()];
    if (!r) { out.push(h('p', { class: 'load' }, S.cerr || 'Getting your clients…', S.cerr ? btn('Try again', () => { S.cerr = ''; draw(true); loadClients(true); }, 'again') : '')); return out; }
    if (!r.clients.length) { out.push(h('p', { class: 'load' }, 'Nothing here yet. Coach clients show up after the check that runs at 11 tonight.'), h('div', { class: 'lists' }, foot()), h('footer', { class: 'act' }, toastView())); return out; }
    const ok = r.clients.filter(c => c.s === 'ok').length, bad = r.clients.filter(c => c.s === 'bad').length;
    out.push(h('p', { class: 'sub lead' }, "What you signed off, and whether the app agrees. " + (r.checked ? 'Checked ' + when(r.checked) + '.' : 'The first check runs tonight.')));
    out.push(h('p', { class: 'tally' }, h('span', { class: 'ok' }, h('b', null, ok), ok === 1 ? ' matches' : ' match'), bad ? h('span', { class: 'bad' }, h('b', null, bad), bad === 1 ? " doesn't" : " don't") : '', r.clients.length - ok - bad ? h('span', null, h('b', null, r.clients.length - ok - bad), ' with nothing to compare') : ''));
    if (r.clients.length > 8) {
      const box = h('input', { type: 'search', id: 'find', placeholder: 'Find a client', 'aria-label': 'Find a client', autocomplete: 'off', enterkeyhint: 'search' });
      box.value = S.find;
      box.addEventListener('input', () => { S.find = box.value; const list = app.querySelector('.groups'); if (list) list.replaceWith(groups(found())); });
      out.push(box);
    }
    out.push(groups(found()));
    out.push(h('div', { class: 'lists' }, foot()));
    out.push(h('footer', { class: 'act' }, toastView()));
    return out;
  }
  const found = () => S.clients.clients.filter(c => c.name.toLowerCase().indexOf(S.find.trim().toLowerCase()) >= 0);
  function groups(rows) {
    const by = {};
    rows.forEach(c => { (by[c.coach || 'No coach'] = by[c.coach || 'No coach'] || []).push(c); });
    const tone = { bad: 'bad', warn: 'talk', ok: 'ok', none: '' };
    return h('div', { class: 'groups' }, rows.length ? Object.keys(by).sort().map(k => h('section', null, h('h3', null, k === 'No coach' ? k : k + "'s clients"),
      h('ul', { class: 'log' }, by[k].map(c => h('li', null, h('div', { class: 'row' }, h('b', null, c.name), h('span', null, numbersText(c, c.off) ? [numbersText(c, c.off), h('br')] : '', h('small', { class: tone[c.s] || '' }, c.t),
        c.next ? [h('br'), h('small', null, 'Next: ' + numbersText(c.next) + ' from ' + dayText(c.next.start))] : '')), c.waiting && card(c.waiting) ? btn('New card', () => go(c.waiting), 'side') : ''))))) : h('p', { class: 'load' }, 'Nobody by that name.'));
  }

  function waitView() {
    if (S.err === 'off') return [h('section', { class: 'clear alone' }, h('h2', { class: 'plain' }, 'Switched off'), h('p', null, S.offMsg || ''), S.left.concat(unsent() ? unsent(false, true) + '.' : [], untaken() ? untaken(false, true) + '.' : []).map(x => h('p', null, x)), btn('Try again', () => { S.err = ''; draw(); load(); }, 'again'))];
    if (S.err) return [h('section', { class: 'clear alone' }, h('h2', { class: 'plain' }, "Can't get in touch"), h('p', null, S.err + ' Replying ok in the Slack thread still works.'), btn('Try again', () => { S.err = ''; draw(); load(); }, 'again'))];
    return [h('p', { class: 'load' }, S.slow ? 'Google is waking up. One more moment…' : 'Getting your list…')];
  }

  /** The door: sign in, or set the passphrase the first time. */
  function doorView() {
    const setup = S.door === 'setup', msg = h('p', { class: 'err', role: 'alert' });
    if (S.note) msg.textContent = S.note;
    const user = h('input', { type: 'text', name: 'username', autocomplete: 'username', value: 'josh', readonly: true, tabindex: '-1', 'aria-hidden': 'true', class: 'sr' });
    const code = h('input', { id: 'd-code', type: 'text', autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: 'false', maxlength: 20, placeholder: 'XXXX-XXXX-XXXX' });
    const pass = h('input', { id: 'd-pass', name: 'password', type: 'password', autocomplete: setup ? 'new-password' : 'current-password', maxlength: 200, enterkeyhint: 'go' });
    const eye = btn('Show', () => { const on = pass.type === 'password'; pass.type = on ? 'text' : 'password'; eye.textContent = on ? 'Hide' : 'Show'; pass.focus(); }, 'eye', { 'aria-controls': 'd-pass' });
    const goBtn = h('button', { type: 'submit', class: 'main' }, setup ? 'Save it and open the page' : 'Sign in');
    const form = h('form', { novalidate: true, action: '#', method: 'post' }, user,
      setup ? [h('label', { for: 'd-code' }, 'Setup code', h('small', null, 'From running deskSetup. Good for 30 minutes.')), code] : '',
      h('label', { for: 'd-pass' }, setup ? 'Pick a passphrase' : 'Passphrase', setup ? h('small', null, 'At least 12 characters. A short sentence works well.') : ''), h('div', { class: 'pass' }, pass, eye), msg, goBtn);
    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      if (goBtn.disabled) return;
      const p = pass.value;
      if (setup && !code.value.trim()) { msg.textContent = 'Type the setup code first.'; code.focus(); return; }
      if (!p.trim() || (setup && p.trim().length < 12)) { msg.textContent = setup ? 'The passphrase needs at least 12 characters.' : 'Type your passphrase.'; pass.focus(); return; }
      goBtn.disabled = true;
      goBtn.textContent = setup ? 'Saving' : 'Signing in';
      msg.textContent = '';
      const r = await call(setup ? { a: 'setup', code: code.value, pass: p, dev: device() } : { a: 'signin', pass: p, dev: device() }, setup ? 1 : 2);
      if (r.ok && /^[0-9a-f]{64}$/.test(r.t || '')) {
        S.door = '';
        S.note = '';
        remember(r.t);
        const up = keys(), top = () => { if (keys()) return; view.removeEventListener('resize', top); window.scrollTo(0, 0); }; // the page slid up for the keyboard: his list starts at the top
        if (up) view.addEventListener('resize', top);
        draw();
        start();
        return;
      }
      goBtn.disabled = false;
      goBtn.textContent = setup ? 'Save it and open the page' : 'Sign in';
      msg.textContent = r.msg || 'Something went wrong. Try again.';
      pass.select();
      rise();
    });
    return [h('section', { class: 'gate' + (setup ? ' setup' : '') }, pic('lg'), pic('hero'), h('h1', null, 'Sign-offs'), h('p', { class: 'sub' }, setup ? 'Set your passphrase. This signs out every other device.' : 'It stays signed in after this. On a phone, Slack, Safari and the home screen each ask once.'), form,
      btn(setup ? '‹ Back to signing in' : 'First time here, or forgot it?', () => { S.door = setup ? '' : 'setup'; S.note = ''; draw(); }, 'add'))];
  }

  /** The parts that move while he changes numbers. */
  function paint() {
    const on = S.on, it = on && card(on.rq), box = $('chips'), m = $('main');
    if (!on || !box) return;
    if (!it || !drawn(it, on)) { if (m) { m.disabled = false; reword(m, 'This card changed. See it'); } return; } // drawn as soon as he's done typing
    const e = edit(it), from = base(it), n = it.now || {}, k = typing() ? document.activeElement.id.slice(2) : '';
    const half = !!LIMIT[k] && !(e.v[k] >= LIMIT[k][0] && e.v[k] <= LIMIT[k][1]); // 2, 20, 200 on the way to 2000: a number he's still typing isn't judged
    if (!half) tags(box, on.rq, live(it, e).concat(JSON.parse(box.dataset.fixed || '[]')).sort((a, b) => rank(a[0]) - rank(b[0])).map(c => h('span', { class: 'chip ' + c[0] }, c[1])));
    boxes(it).forEach(b => {
      const row = app.querySelector('.num[data-k=' + b.k + ']'), s = $('s-' + b.k);
      if (!row) return;
      const v = e.v[b.k], asked = has(it.ask[b.k]), changed = has(from[b.k]) ? v !== from[b.k] : false;
      row.classList.toggle('new', changed);
      s.className = changed ? 'was' : !has(v) && b.must ? 'need' : '';
      reword(s, !has(v) && it.missing.indexOf(LAB[b.k]) >= 0 ? (typed(it, LAB[b.k]) ? it.coach + ' typed ' + typed(it, LAB[b.k]) : it.coach + ' left it out')
        : changed ? (asked ? it.coach + ' sent ' + F(from[b.k]) : 'now ' + F(from[b.k]))
        : has(n[b.k]) ? (n[b.k] === v ? 'no change' : 'now ' + F(n[b.k])) : UNIT[b.k]);
    });
    const st = $('s-start');
    if (st) {
      const want = startOf(it), k = days(today(), e.start), moved = e.start !== want;
      reword(st, e.odd ? 'Pick a day in the next 6 months' : moved ? it.coach + ' asked for ' + (want === today() ? 'today' : dayText(want)) : typed(it, 'Start') ? it.coach + ' typed ' + typed(it, 'Start') : k <= 0 ? 'today' : k === 1 ? 'tomorrow' : 'in ' + k + ' days');
      st.className = e.odd ? 'need' : moved ? 'was' : '';
      st.closest('.num').classList.toggle('new', moved);
    }
    const chip = app.querySelector('.names [aria-current=true]'), dot = chip && chip.querySelector('.d');
    if (chip && !half && flagged(it) !== !!dot) { if (dot) dot.remove(); else chip.prepend(h('i', { class: 'd', title: 'Has a flag' })); }
    if (m) {
      const text = approveText(it, e), same = it.decided && !it.group && it.decided.a === 'approve' && !dirty(it) && !e.odd;
      m.disabled = !text || same;
      reword(m, same ? 'Nothing changed yet' : text || (boxes(it).some(b => b.must && !has(e.v[b.k])) ? 'Fill in the empty box' : e.odd ? 'Check the start date' : 'Check the numbers'));
    }
  }
  const rank = t => ({ bad: 0, warn: 1, info: 2, ok: 3 }[t]);
  /** The tags above the numbers can take a line more or less as he changes a number. The numbers don't move for that, or his next tap on + lands on another one:
   *  the tags keep the room they had on this card, and when they need more, the page slides up behind them. */
  function tags(box, rq, all) {
    const below = box.nextElementSibling, y = () => (below ? below.getBoundingClientRect().top : 0), was = box.dataset.drawn ? y() : null;
    box.style.minHeight = '';
    box.replaceChildren.apply(box, all);
    if (S.room.rq !== rq || S.room.w !== box.clientWidth) S.room = { rq: rq, w: box.clientWidth, h: 0 };
    S.room.h = Math.max(S.room.h, box.offsetHeight);
    box.style.minHeight = S.room.h + 'px';
    box.classList.toggle('none', !S.room.h); // never had one on this card
    box.dataset.drawn = '1';
    if (was !== null && Math.abs(y() - was) >= 1) window.scrollBy(0, y() - was);
  }

  // -------------------------------------------------------------------------------------------------- starting up

  function fromLink() {
    const m = location.hash.match(/^#(RQ-\d{1,6})$/);
    if (m) S.want = m[1];
    if (location.hash) history.replaceState(null, '', location.pathname);
    return !!m;
  }
  async function start() {
    S.slow = false;
    const t = setTimeout(() => { S.slow = true; if (S.key && !S.list && !S.err) draw(); }, 5000);
    await load();
    clearTimeout(t);
  }
  /** Back on screen: catch up. After a few hours, start fresh so an updated page is picked up. */
  function wake() {
    S.down = 0;
    if (document.visibilityState !== 'visible' || !S.key) return;
    hurry();
    if (S.toast && S.toast.till) { S.toast.till = 0; redraw(); } // one from right before he left gets its full time again
    const unread = t => !!t && (!t.show || t.must || unread(t.next)), waits = it => !!it && !answered(it);
    const mid = [S.out, S.taking, S.mine].some(o => Object.keys(o).length) || dlg.open || unread(S.toast) || Object.keys(S.older).some(rq => waits(card(rq))) || Object.keys(S.lost).some(rq => waits(newer(rq)))
      || Object.keys(S.ed).some(rq => { const it = card(rq), e = S.ed[rq]; return it && (e.talk || e.no || e.draft || (!answered(it) && dirty(it))); });
    if (!mid && Date.now() - S.born > 6 * 3600000) { location.reload(); return; }
    if (Date.now() - S.loadedAt > 20000 || S.err) { S.later = 0; looks = 0; const over = done().some(x => x.decided && x.decided.waiting && now() - x.decided.at > FINISH_MS); load(over ? 'finish' : 'list'); } else plan();
  }

  if (!API) { app.replaceChildren(h('p', { class: 'load' }, "This page isn't connected to the bot yet.")); return; }
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('pageshow', ev => { if (ev.persisted) wake(); });
  window.addEventListener('online', wake);
  window.addEventListener('blur', () => { S.down = 0; });
  window.addEventListener('pointerdown', () => { S.down = Date.now(); }, true);
  ['pointerup', 'pointercancel', 'click'].forEach(n => window.addEventListener(n, () => { S.down = 0; if (S.stale) catchUp(); }, true)); // click too: tap a box with its text selected and an iPhone never says the finger left
  window.addEventListener('beforeunload', ev => { if (unsent(true) || untaken(true)) { ev.preventDefault(); ev.returnValue = ''; } });
  window.addEventListener('hashchange', () => { if (fromLink() && S.key) load(); });
  window.addEventListener('scroll', duck, { passive: true });
  window.addEventListener('resize', () => { const c = app.querySelector('.chips'); if (c && S.room.w !== c.clientWidth) c.style.minHeight = ''; }); // a new width: the tags wrap differently, so they let go of the room they held
  if (view) ['resize', 'scroll'].forEach(n => view.addEventListener(n, duck));
  if (view) view.addEventListener('resize', () => { shut(); rise(); });
  app.addEventListener('focusin', () => { liftIn(150); rise(); });
  app.addEventListener('focusout', () => liftIn(60));
  dlg.addEventListener('close', () => { if (S.stale) catchUp(); });
  dlg.addEventListener('click', ev => { if (ev.target === dlg) dlg.close(); });
  setInterval(() => { if (document.visibilityState === 'visible' && S.key && S.list && Date.now() - S.loadedAt > 120000) load(); }, 30000);
  fromLink();
  S.key = recall();
  draw();
  if (S.key) start();
})();
