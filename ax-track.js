/* ax-track — הקלטות גולשים ונתוני מפות החום של אתר הסוכנות. המערכת שניב בנה לאתר bride.
   נטען רק בדף הבית בדומיין החי (ראו את סוף index.html), מתעורר אחרי window.load, לא מוסיף דבר לדף
   ונכשל בשקט. מה שמקלידים מוסתר כאן בדפדפן (maskAllInputs), ולא נשלח.
   הנתונים נשמרים ב-AXIS CRM ומוצגים ב-crm.axisdigital.co.il/site-panel/panel.html */
(function () {
  'use strict';
  try {
    if (window.axTrack) return;
    var me = document.currentScript;
    var API = (me && me.dataset.api) || 'https://crm.axisdigital.co.il/api/recordings';
    var RRWEB = 'vendor/rrweb.min.js';
    var BEAT_MS = 45000;       // דופק נוכחות
    var FLUSH_MS = 10000;      // שליחת חלק מההקלטה
    var MAX_REC_MS = 1200000;  // עוצרים אחרי 20 דקות
    var MAX_SEQ = 150;         // כמו התקרה בשרת
    var MAX_BUF = 150;         // מעל זה שולחים מיד, כדי שכל חלק ייכנס ל-sendBeacon
    var IDLE_MS = 1800000;     // חזרה אחרי חצי שעה = ביקור חדש

    var store = function (kind) {
      return {
        get: function (k) { try { return window[kind].getItem(k); } catch (e) { return null; } },
        set: function (k, v) { try { window[kind].setItem(k, v); } catch (e) {} }
      };
    };
    var SS = store('sessionStorage'), LS = store('localStorage');
    var rnd = function (n) { var s = ''; while (s.length < n) s += Math.random().toString(36).slice(2); return s.slice(0, n); };
    var num = function (v) { v = parseInt(v, 10); return v > 0 ? v : 0; };

    /* ── מי הגולש ומה הביקור ── */
    var vid = LS.get('ax_vid');
    if (!vid) { vid = rnd(10); LS.set('ax_vid', vid); }
    var visits = num(LS.get('ax_visits')), sid = SS.get('ax_sid');
    if (!sid || Date.now() - num(SS.get('ax_last')) > IDLE_MS) {
      sid = Date.now().toString(36) + rnd(10);
      SS.set('ax_sid', sid); SS.set('ax_seq', '0'); SS.set('ax_rec', ''); SS.set('ax_lead', '');
      LS.set('ax_visits', String(++visits));
    }
    if (!visits) visits = 1;

    var utm = '';
    try {
      var q = new URLSearchParams(location.search);
      utm = ['source', 'medium', 'campaign', 'content'].map(function (k) { var v = q.get('utm_' + k); return v ? k + '=' + v.replace(/\|/g, ' ').slice(0, 60) : ''; })
        .filter(Boolean).join('|').slice(0, 200);
    } catch (e) {}
    var ref = document.referrer && document.referrer.indexOf(location.origin) !== 0 ? document.referrer.slice(0, 300) : '';
    var dev = innerWidth < 768 ? 'mobile' : innerWidth < 1024 ? 'tablet' : 'desktop';

    /* ── נתוני המפות: איפה לחצו ועד איפה ראו ── */
    var root = document.documentElement, maxY = 0, clicks = [];
    var docH = function () { return Math.max(root.scrollHeight, innerHeight); };
    var seen = function () { maxY = Math.max(maxY, Math.min(docH(), Math.round(scrollY + innerHeight))); };
    addEventListener('scroll', seen, { passive: true });
    document.addEventListener('click', function (e) {
      // לחיצה מהמקלדת מגיעה בלי מיקום
      if (e.isTrusted && (e.clientX || e.clientY) && clicks.length < 100) clicks.push([Math.round(e.clientX + scrollX), Math.round(e.clientY + scrollY)]);
    }, true);

    /* ── שליחה. text/plain, בלי בקשת OPTIONS מקדימה ── */
    function send(path, body, leaving) {
      var s = JSON.stringify(body);
      // rrweb כותב כתובות מלאות, גם בקישורים. מה שאחרי ה-? (מזהה הקליק של המודעה) לא נשמר
      if (path === '/rec' && location.search.length > 1) s = s.split(location.search).join('');
      var small = s.length < 20000 || new Blob([s]).size < 60000;
      if (leaving && small && navigator.sendBeacon && navigator.sendBeacon(API + path, new Blob([s], { type: 'text/plain' }))) return Promise.resolve(null);
      return fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: s, keepalive: !!leaving && small, credentials: 'omit' });
    }

    /* ── דופק: פותח את הביקור ומעדכן אותו ── */
    var asked = false, timer = null;
    function beat(leaving) {
      try {
        seen(); SS.set('ax_last', String(Date.now()));
        var mine = clicks; clicks = [];
        send('/beat', { sid: sid, vid: vid, visits: visits, page: location.pathname, ref: ref, utm: utm, dev: dev,
          w: root.clientWidth, h: innerHeight, docH: docH(), maxY: maxY, clicks: mine, lead: SS.get('ax_lead') === '1' }, leaving)
          .then(function (r) { return r && r.status === 200 ? r.json() : null; })
          .then(function (d) {
            if (!d || asked) return;
            asked = true;
            if (d.rec) load();
          })
          .catch(function () { clicks = mine.concat(clicks).slice(0, 100); });
      } catch (e) {}
    }
    function on() { if (!timer) { beat(); timer = setInterval(beat, BEAT_MS); } }
    function off() { clearInterval(timer); timer = null; flush(true); beat(true); }

    /* ── ההקלטה (rrweb, מתארח אצלנו) ── */
    var buf = [], stop = null, recT0 = 0, flushTimer = null;
    function flush(leaving) {
      try {
        if (!buf.length) return;
        var seq = num(SS.get('ax_seq'));
        if (seq > MAX_SEQ) { end(); buf = []; return; }
        SS.set('ax_seq', String(seq + 1));
        var body = { sid: sid, vid: vid, seq: seq, dur: Date.now() - recT0, events: buf };
        buf = [];
        send('/rec', body, leaving).catch(function () {
          // רשת שנפלה לרגע: ניסיון אחד נוסף. בלי החלק הראשון אי אפשר לנגן
          setTimeout(function () { send('/rec', body).catch(function () {}); }, 4000);
        });
      } catch (e) {}
    }
    function end() { try { if (stop) stop(); } catch (e) {} stop = null; clearInterval(flushTimer); }
    function load() {
      if (num(SS.get('ax_seq')) > MAX_SEQ) return;
      var s = document.createElement('script');
      s.src = RRWEB; s.async = true;
      s.onload = function () { try { record(); } catch (e) {} };
      document.head.appendChild(s);
    }
    function record() {
      recT0 = Date.now();
      stop = window.rrweb.record({
        emit: function (e) { buf.push(e); if (buf.length >= MAX_BUF) flush(false); },
        maskAllInputs: true, maskTextClass: 'ax-mask', blockClass: 'ax-block',
        sampling: { mousemove: 100, scroll: 100, input: 'last' },
        recordCanvas: false, collectFonts: false
      });
      setTimeout(function () { flush(false); }, 800);   // הצילום המלא של הדף הוא הכבד ביותר, יוצא ראשון
      flushTimer = setInterval(function () { flush(false); }, FLUSH_MS);
      setTimeout(function () { flush(false); end(); }, MAX_REC_MS);
    }

    /* השאירו פרטים: נקרא מהשאלון אחרי שהפרטים נשמרו */
    window.axTrack = { lead: function () { SS.set('ax_lead', '1'); beat(); } };

    function go() {
      setTimeout(function () {
        if (!document.hidden) on();
        document.addEventListener('visibilitychange', function () { if (document.hidden) off(); else on(); });
        addEventListener('pagehide', function () { if (timer) off(); });
      }, 1000);
    }
    if (document.readyState === 'complete') go(); else addEventListener('load', go, { once: true });
  } catch (e) { /* לעולם לא שוברים את הדף */ }
})();
