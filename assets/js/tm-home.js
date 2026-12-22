/**
 * TutorMind homepage — direction A "The freeze".
 *   - Ask boxes store the typed question for onboarding (tm_home_question).
 *   - Picked questions fill the closing ask box and scroll there.
 *   - The pinned freeze scene, ported from the approved mockup with its
 *     tuned beat table and geometry.
 */
(function () {
  'use strict';

  /* ---------- Ask boxes ---------- */
  function initAskForms() {
    document.querySelectorAll('form[data-home-ask]').forEach(function (form) {
      var input = form.querySelector('input[name="q"]') || form.querySelector('input');
      if (!input) return;
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var text = input.value.trim();
        if (!text) { input.focus(); return; }
        try { sessionStorage.setItem('tm_home_question', text.slice(0, 500)); } catch (err) { /* storage blocked: continue */ }
        window.location.href = form.getAttribute('action') || 'register';
      });
    });
  }

  /* ---------- Picked questions fill the closing ask box ---------- */
  function initQuestionPicks() {
    var closingInput = document.getElementById('closing-q');
    var closingSection = document.getElementById('ask');
    if (!closingInput) return;
    document.querySelectorAll('.hm-asks [data-fill]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        closingInput.value = btn.getAttribute('data-fill') || '';
        closingInput.focus({ preventScroll: true });
        if (!closingSection) return;
        var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        closingSection.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
      });
    });
  }

  /* ---------- The freeze: pinned scroll scene ---------- */
  function initFreeze() {
    var stage = document.getElementById('how');
    if (!stage) return;
    var svg = stage.querySelector('.hm-sea');
    var sky = stage.querySelector('.hm-sky');
    var talk = stage.querySelector('.hm-talk');
    var col = stage.querySelector('.hm-lines');
    var note = stage.querySelector('.hm-note');
    if (!svg || !sky || !talk || !col || !note) return;

    var water = svg.querySelector('.hm-w');
    var molsGroup = svg.querySelector('.hm-mols');
    var bondsGroup = svg.querySelector('.hm-bonds');
    var was = svg.querySelector('.hm-was');
    var lines = [].slice.call(stage.querySelectorAll('.hm-lines > div'));

    // The tall pinned layout applies only once the script is running.
    document.documentElement.classList.add('hm-scroll');

    var NS = 'http://www.w3.org/2000/svg';
    function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
    function range(v, a, b) { return clamp((v - a) / (b - a), 0, 1); }
    function smooth(t) { return t * t * (3 - 2 * t); }

    // When each line lands, as a share of the scroll. The freeze runs under
    // "a bottle in the freezer".
    var AT = [0, .12, .27, .39, .56, .68, .83];
    var FREEZE = [.42, .66];
    var RISE = [.70, .90];

    // Ice: a honeycomb (each molecule holds three neighbours, with a hole in
    // the middle). Water: the same molecules, packed.
    var ice = [], s3 = Math.sqrt(3);
    for (var q = -5; q <= 5; q++) {
      for (var r = -5; r <= 5; r++) {
        var cx = s3 * (q + r / 2), cy = 1.5 * r;
        [[0, 1], [0, -1]].forEach(function (o) {
          var x = cx, y = cy + o[1] * 1;
          if (Math.hypot(x * .92, y) < 4.75) ice.push({ x: x, y: y });
        });
      }
    }
    ice = ice.filter(function (p, i) {
      return !ice.slice(0, i).some(function (k) {
        return Math.hypot(k.x - p.x, k.y - p.y) < .1;
      });
    });

    var N = ice.length, seed = 7;
    function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    var tri = [];
    for (var a = -8; a <= 8; a++) {
      for (var b = -8; b <= 8; b++) {
        tri.push({ x: (a + b / 2) * .8, y: b * s3 / 2 * .8 });
      }
    }
    tri.sort(function (p, k) {
      return Math.hypot(p.x * .92, p.y) - Math.hypot(k.x * .92, k.y);
    });
    tri = tri.slice(0, N);

    // Pair each packed spot with the nearest free lattice spot, outermost
    // first, so nothing crosses the whole cluster.
    var free = ice.slice();
    tri.slice().reverse().forEach(function (p) {
      var k = 1.6, best = 0, bd = 1e9;
      free.forEach(function (f, i) {
        var d = Math.hypot(f.x - p.x * k, f.y - p.y * k);
        if (d < bd) { bd = d; best = i; }
      });
      p.t = free.splice(best, 1)[0];
    });
    // Then swap pairs while that shortens the trip, so the cluster opens
    // evenly instead of clumping.
    var d2 = function (p, t) {
      return Math.pow(t.x - p.x * 1.45, 2) + Math.pow(t.y - p.y * 1.45, 2);
    };
    for (var it = 0, ch = true; ch && it < 60; it++) {
      ch = false;
      for (var ii = 0; ii < N; ii++) {
        for (var jj = ii + 1; jj < N; jj++) {
          var A = tri[ii], B = tri[jj];
          if (d2(A, B.t) + d2(B, A.t) < d2(A, A.t) + d2(B, B.t) - 1e-6) {
            var tt = A.t;
            A.t = B.t;
            B.t = tt;
            ch = true;
          }
        }
      }
    }
    tri.forEach(function (p) {
      p.x += (rnd() - .5) * .2;
      p.y += (rnd() - .5) * .2;
      p.ph = rnd() * 6.28;
    });

    var mols = tri.map(function (p) {
      var c = document.createElementNS(NS, 'circle');
      c.setAttribute('class', 'hm-mol');
      molsGroup.appendChild(c);
      p.el = c;
      return p;
    });
    var bonds = [];
    mols.forEach(function (p, i) {
      mols.slice(i + 1).forEach(function (k) {
        if (Math.hypot(p.t.x - k.t.x, p.t.y - k.t.y) < 1.05) {
          var l = document.createElementNS(NS, 'line');
          l.setAttribute('class', 'hm-bond');
          bondsGroup.appendChild(l);
          bonds.push([p, k, l]);
        }
      });
    });

    var W, H, mob, S, CX, SURF, offs = [];
    var reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    var reduced = reducedQuery.matches;
    var lastP = -1;
    var dirty = true;

    function layout() {
      // Read every layout value before writing any.
      W = svg.clientWidth;
      H = svg.clientHeight;
      mob = W <= 760;
      S = mob ? Math.min(W / 18, H / 26) : Math.min(W / 25, H / 16.5);
      CX = mob ? W / 2 : W * .72;
      SURF = mob ? H * .17 : H * .36;
      offs = lines.map(function (l) { return l.offsetTop + l.offsetHeight / 2; });

      water.setAttribute('y', SURF);
      sky.style.top = SURF + 'px';
      sky.style.fontSize = Math.min(W * (mob ? .185 : .15), SURF * .72) + 'px';
      talk.style.top = mob ? '' : SURF + 'px';
      was.setAttribute('cx', CX);
      was.setAttribute('r', S * 3.75);
      lastP = -1;
      dirty = true;
    }

    function cy0() {
      return mob ? SURF + H * .17 : SURF + (H - SURF) * .52;
    }

    function draw(p, time) {
      var f = smooth(range(p, FREEZE[0], FREEZE[1]));
      var up = smooth(range(p, RISE[0], RISE[1]));
      var wob = reduced ? 0 : (1 - f) * .07;

      // Dotted ring marks the water's original size.
      was.setAttribute('cy', cy0());
      was.style.opacity = range(p, FREEZE[0] - .04, FREEZE[0] + .02) *
        (1 - range(p, RISE[0], RISE[0] + .06)) * .7;

      var top = 4.9 * S;
      var yDeep = cy0();
      var yFloat = SURF + top * .36;
      var cy = yDeep + (yFloat - yDeep) * up;

      mols.forEach(function (m) {
        var x = m.x + (m.t.x - m.x) * f + Math.sin(time / 900 + m.ph) * wob;
        var y = m.y + (m.t.y - m.y) * f + Math.cos(time / 1100 + m.ph * 2) * wob;
        m.px = CX + (mob ? W * .235 * up : 0) + x * S;
        m.py = cy + y * S;
        m.el.setAttribute('cx', m.px);
        m.el.setAttribute('cy', m.py);
        m.el.setAttribute('r', S * .3);
      });

      var bo = range(f, .7, 1);
      bonds.forEach(function (b) {
        b[2].style.opacity = bo * .75;
        if (bo) {
          b[2].setAttribute('x1', b[0].px);
          b[2].setAttribute('y1', b[0].py);
          b[2].setAttribute('x2', b[1].px);
          b[2].setAttribute('y2', b[1].py);
        }
      });

      // Conversation moves up one line at a time.
      var i = 0;
      while (i < AT.length - 1 && p >= AT[i + 1]) i++;
      var k = i < AT.length - 1 ? smooth(range(p, AT[i + 1] - .045, AT[i + 1] + .015)) : 0;
      var y = offs[i] + ((offs[i + 1] || offs[i]) - offs[i]) * k;
      col.style.transform = 'translate3d(0,' + (-y) + 'px,0)';
      lines.forEach(function (l, j) {
        var on = j === 0 ? 1 : range(p, AT[j] - .03, AT[j] + .015);
        var age = clamp((y - offs[j]) / (mob ? 135 : 270), 0, 1);
        l.style.opacity = on * (1 - age);
      });

      note.style.opacity = range(p, .88, .94);

      // "huh?" turns into "ohhh."
      var o = range(p, .82, .86);
      sky.children[0].style.opacity = 1 - range(p, .78, .82);
      sky.children[1].style.opacity = o;
      sky.children[1].style.transform = 'translateY(' + (1 - o) * 12 + 'px)';
    }

    layout();

    // Relayout when the drawing's own box changes. It is sized in svh, so a phone
    // hiding its address bar leaves it alone, while a rotated phone or a desktop
    // window dragged shorter does not. Font load can change line heights too.
    function onResize() {
      if (svg.clientWidth !== W || svg.clientHeight !== H) layout();
    }
    window.addEventListener('resize', onResize, { passive: true });
    if (document.fonts) {
      if (document.fonts.ready && document.fonts.ready.then) document.fonts.ready.then(layout);
      if (document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', layout);
    }
    if (reducedQuery.addEventListener) {
      reducedQuery.addEventListener('change', function (e) {
        reduced = e.matches;
        dirty = true;
      });
    }

    // Frame loop: runs only while the stage is on screen and the tab is visible.
    var inView = false;
    var rafId = 0;

    function syncLoop() {
      var active = inView && !document.hidden;
      if (active && !rafId) rafId = requestAnimationFrame(frame);
      if (!active && rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    }

    function frame(now) {
      rafId = 0;
      if (!inView || document.hidden) return;

      // Read scroll position first, then draw only if something moved or the
      // water is still jiggling.
      var rect = stage.getBoundingClientRect();
      // The pinned part is H tall (100svh), which innerHeight is not on phones.
      var span = rect.height - H;
      var p = span > 0 ? clamp(-rect.top / span, 0, 1) : 0;
      var jiggle = !reduced && p < FREEZE[1];
      if (dirty || jiggle || Math.abs(p - lastP) > .00005) {
        lastP = p;
        dirty = false;
        draw(p, now);
      }
      rafId = requestAnimationFrame(frame);
    }

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        inView = entries[entries.length - 1].isIntersecting;
        if (inView) dirty = true;
        syncLoop();
      }).observe(stage);
    } else {
      inView = true;
      syncLoop();
    }
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) dirty = true;
      syncLoop();
    });
  }

  /* ---------- Browser chrome follows the theme ---------- */
  function initThemeColor() {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    function sync() {
      var canvas = getComputedStyle(document.body).getPropertyValue('--ds-canvas').trim();
      if (canvas) meta.setAttribute('content', canvas);
    }
    sync();
    new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  function boot() {
    initThemeColor();
    initAskForms();
    initQuestionPicks();
    initFreeze();
  }

  // Loaded at the end of <body>, so everything it needs is already there. Waiting
  // for DOMContentLoaded would also mean waiting for three.js.
  boot();
})();
