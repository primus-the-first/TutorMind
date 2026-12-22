/**
 * TutorMind guess-the-curve card
 *
 * The student draws their guess on a chart and only then sees the real line.
 * Each topic is a saved file in data/lessons/ (kind "curve"). Text from the
 * data is always written with textContent, never HTML.
 * Exposes window.TMCurve.build(data) -> section.tm-widget.tmp.tmc, or null when
 * the data is malformed. Needs tm-player.js first (shared DOM helpers).
 */
(function () {
    'use strict';

    var dom = window.TMPlayer && window.TMPlayer.dom;
    if (!dom) return;
    var h = dom.h;
    var s = dom.s;
    var clr = dom.clr;
    var clamp = dom.clamp;

    var N = 120;            // columns in the student's line
    var KEY_STEP = N / 12;  // how far one left/right key press moves
    var HEIGHT = 300;
    var REVEAL_MS = 1400;

    function isNum(v) {
        return typeof v === 'number' && isFinite(v);
    }

    function isText(v) {
        return typeof v === 'string' && v.trim() !== '';
    }

    function pointsOk(list, min) {
        return Array.isArray(list) && list.length >= min && list.every(function (p, i) {
            return Array.isArray(p) && isNum(p[0]) && isNum(p[1]) && (i === 0 || p[0] > list[i - 1][0]);
        });
    }

    function usable(d) {
        return !!(d && typeof d === 'object' && isText(d.title) && isText(d.sub) && isText(d.after) && isText(d.note)
            && d.x && isNum(d.x.min) && isNum(d.x.max) && d.x.max > d.x.min
            && Array.isArray(d.x.ticks) && d.x.ticks.every(isNum) && isText(d.x.label) && isText(d.x.read)
            && d.y && isNum(d.y.max) && d.y.max > 0 && Array.isArray(d.y.ticks) && d.y.ticks.every(isNum)
            && isText(d.y.label) && isNum(d.y.round) && d.y.round > 0 && isNum(d.y.step)
            && pointsOk(d.given, 1) && pointsOk(d.real, 2)
            && d.given[d.given.length - 1][0] < d.x.max
            && d.check && isNum(d.check.x) && isNum(d.check.near) && isText(d.check.off) && isText(d.check.close));
    }

    function lerp(points, x) {
        for (var i = 1; i < points.length; i++) {
            if (x <= points[i][0]) {
                var a = points[i - 1];
                var b = points[i];
                return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]);
            }
        }
        return points[points.length - 1][1];
    }

    function pathOf(points) {
        return points.map(function (p, i) {
            return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1);
        }).join('');
    }

    function createCurve(D) {
        var startAt = D.given[D.given.length - 1];
        var x0 = startAt[0];
        var X = D.x;
        var Y = D.y;

        var guess = [startAt[1]];   // guess[i] = height at column i; it ends where the pen has got to
        var cur = 0;                // the column the pen sits on
        var stage = 'draw';         // draw -> reveal -> done
        var run = 0;                // bumping it stops a running reveal
        var box = null;             // the current scale, set by draw()
        var svg = null;
        var pen = null;
        var width = 0;
        var numbers = null;
        var observer = null;
        var inPage = false;

        var root = h('section', {
            class: 'tm-widget tm-enter tmp tmc no-mathjax',   // "$100 a day, plus $1" is not a formula
            'data-tm-kind': 'curve',
            'data-tm-visual': '',
            'aria-label': D.about || D.title
        });
        var sub = h('p', { class: 'tmc-sub', text: D.sub });
        var host = h('div', { class: 'tmc-plot' });
        var say = h('p', { class: 'tmc-say', role: 'status', hidden: true });
        var note = h('p', { class: 'tmp-note', text: D.note, hidden: true });
        var showBtn = h('button', { type: 'button', class: 'tmp-btn', text: 'Show what happens', disabled: true, onclick: reveal });
        var againBtn = h('button', { type: 'button', class: 'tmp-btn tmp-btn2', text: 'Start over', disabled: true, onclick: reset });
        var numsBtn = h('button', { type: 'button', class: 'tmc-link', text: 'See the numbers', 'aria-expanded': 'false', hidden: true, onclick: toggleNumbers });
        var row = h('div', { class: 'tmp-row' }, [showBtn, againBtn, numsBtn]);

        root.appendChild(h('div', { class: 'tmp-plhead' }, [h('h3', { class: 'tmp-title', text: D.title })]));
        [sub, host, say, row, note].forEach(function (el) { root.appendChild(el); });

        // ---- Values and words ----

        function withUnit(v, decimals) {
            return (Y.before || '') + (decimals == null ? String(v) : v.toFixed(decimals)) + (Y.after || '');
        }
        function fmt(v) {
            return withUnit(v, Y.decimals || 0);
        }
        function real(x) {
            return lerp(D.real, x);
        }
        function xAt(i) {
            return x0 + (X.max - x0) * i / N;
        }
        function mine(x) {
            var i = clamp((x - x0) / (X.max - x0) * N, 0, N);
            var a = Math.floor(i);
            var b = Math.min(N, a + 1);
            return guess[a] + (guess[b] - guess[a]) * (i - a);
        }
        // A hand-drawn line isn't exact, so its values are read out rounded
        function mineText(x) {
            return fmt(Math.round(mine(x) / Y.round) * Y.round);
        }
        function nameOf(point) {
            return point[2] || X.read.replace('{x}', String(point[0]));
        }
        function readPoints() {
            if (!Array.isArray(D.rows)) return D.real;
            return D.rows.map(function (x) { return [x, real(x)]; });
        }

        // ---- The student's line ----

        function end() {
            return guess.length - 1;
        }

        // Put column i at height v and join it to where the hand was before, so a
        // fast drag leaves no gaps.
        function put(i, v, from) {
            i = clamp(i, 1, N);
            v = clamp(v, 0, Y.max);
            if (from == null || from > end()) from = Math.min(end(), i);
            if (i > end() && from < end()) from = end();
            var a = guess[from];
            var gap = Math.abs(i - from);
            var dir = i > from ? 1 : -1;
            for (var k = 1; k < gap; k++) {
                var j = from + dir * k;
                if (j > 0) guess[j] = a + (v - a) * k / gap;
            }
            guess[i] = v;
            cur = i;
            // Letting go a hair before the edge still counts as finished
            if (end() >= N - 3) {
                while (end() < N) guess.push(guess[end()]);
            }
            paint();
        }

        function paint() {
            if (!box) return;
            svg.querySelector('.tmc-guess').setAttribute('d', pathOf(guess.map(function (v, i) {
                return [box.x(xAt(i)), box.y(v)];
            })));
            if (stage !== 'draw') return;
            showBtn.disabled = end() < N;
            againBtn.disabled = end() === 0;
            svg.querySelector('.tmc-here').style.opacity = end() > 8 ? 0 : 1;
            pen.style.left = box.x(xAt(cur)) + 'px';
            pen.style.top = box.y(guess[cur]) + 'px';
            pen.setAttribute('aria-valuenow', String(Math.round(guess[cur] * 100) / 100));
            pen.setAttribute('aria-valuetext', X.label + ' ' + Math.round(xAt(cur) * 10) / 10 + ': ' + mineText(xAt(cur)));
        }

        // ---- Chart ----

        function axes() {
            Y.ticks.forEach(function (v) {
                svg.appendChild(s('line', { class: 'tmc-grid', x1: box.l - 8, x2: box.r, y1: box.y(v), y2: box.y(v) }));
                svg.appendChild(s('text', { class: 'tmc-num', x: box.l - 16, y: box.y(v) + 4, 'text-anchor': 'end' }, withUnit(v)));
            });
            X.ticks.forEach(function (v) {
                svg.appendChild(s('text', { class: 'tmc-num', x: box.x(v), y: box.b + 18, 'text-anchor': 'middle' }, String(v)));
            });
            svg.appendChild(s('text', { x: (box.l + box.r) / 2, y: box.b + 37, 'text-anchor': 'middle' }, X.label));
            svg.appendChild(s('text', { x: 2, y: 14 }, Y.label));
        }

        function dot(point, parent) {
            parent.appendChild(s('circle', { class: 'tmc-dot', cx: box.x(point[0]), cy: box.y(point[1]), r: 4.5 }));
        }

        function draw() {
            var w = host.clientWidth;
            if (!w) return;
            width = w;
            var hadPen = !!pen && document.activeElement === pen;
            clr(host);
            pen = null;
            box = { l: 52, r: w - 14, t: 32, b: HEIGHT - 44 };
            box.x = function (v) { return box.l + (box.r - box.l) * (v - X.min) / (X.max - X.min); };
            box.y = function (v) { return box.b - (box.b - box.t) * v / Y.max; };
            svg = s('svg', {
                height: HEIGHT,
                viewBox: '0 0 ' + w + ' ' + HEIGHT,
                role: 'img',
                'aria-label': stage === 'draw' ? 'Chart to draw your guess on' : 'Your guess beside the real line'
            });

            if (stage === 'draw') {
                svg.appendChild(s('rect', { class: 'tmc-zone', x: box.x(x0), y: box.t, width: box.r - box.x(x0), height: box.b - box.t }));
            } else {
                var outline = guess.map(function (v, i) { return [box.x(xAt(i)), box.y(v)]; });
                D.real.slice().reverse().forEach(function (p) { outline.push([box.x(p[0]), box.y(p[1])]); });
                svg.appendChild(s('path', { class: 'tmc-gap', d: pathOf(outline) + 'Z' }));
            }
            axes();
            if (stage === 'draw') {
                svg.appendChild(s('text', {
                    class: 'tmc-here',
                    x: (box.x(x0) + box.r) / 2,
                    y: (box.t + box.b) / 2 - 26,
                    'text-anchor': 'middle'
                }, 'Draw your guess here'));
            }
            if (D.given.length > 1) {
                svg.appendChild(s('path', {
                    class: 'tmc-line tmc-real',
                    d: pathOf(D.given.map(function (p) { return [box.x(p[0]), box.y(p[1])]; }))
                }));
            }
            svg.appendChild(s('path', { class: 'tmc-line tmc-guess' }));
            svg.appendChild(s('g', { class: 'tmc-answer' }));
            D.given.forEach(function (p, i) {
                if (D.dots || i === D.given.length - 1) dot(p, svg);
            });
            host.appendChild(svg);

            if (stage === 'done') {
                drawReal(X.max);
                marks();
                readout();
            }
            if (stage === 'draw') {
                pen = h('button', {
                    type: 'button',
                    class: 'tmc-pen',
                    role: 'slider',
                    'aria-label': 'Your guess. Left and right move along, up and down change the height.',
                    'aria-orientation': 'vertical',
                    'aria-valuemin': '0',
                    'aria-valuemax': String(Y.max)
                });
                host.appendChild(pen);
                listen(pen, true);
                listen(svg, false);
                pen.addEventListener('keydown', onKey);
                if (hadPen) pen.focus({ preventScroll: true });
            }
            paint();
        }

        function drawReal(x) {
            var g = svg.querySelector('.tmc-answer');
            clr(g);
            var pts = D.real.filter(function (p) { return p[0] <= x; }).map(function (p) { return [box.x(p[0]), box.y(p[1])]; });
            if (x < X.max) pts.push([box.x(x), box.y(real(x))]);
            g.appendChild(s('path', { class: 'tmc-line tmc-real', d: pathOf(pts) }));
            if (D.dots) {
                D.real.forEach(function (p) {
                    if (p[0] <= x) dot(p, g);
                });
            }
        }

        // Both values at the compared point, each label on the free side of its line
        function marks() {
            var at = D.check.x;
            var px = box.x(at);
            var yGuess = box.y(mine(at));
            var yReal = box.y(real(at));
            var guessOnTop = yGuess <= yReal;
            var near = (X.max - X.min) / 20;
            function falls(f) {
                return f(Math.min(X.max, at + near)) < f(Math.max(x0, at - near));
            }
            svg.appendChild(s('line', { class: 'tmc-ref', x1: px, x2: px, y1: yGuess, y2: yReal }));
            [
                { text: 'Your guess, ' + mineText(at), y: yGuess, top: guessOnTop, falls: falls(mine), cls: 'tmc-mark-guess' },
                { text: 'Real, ' + fmt(real(at)), y: yReal, top: !guessOnTop, falls: falls(real), cls: 'tmc-mark-real' }
            ].forEach(function (m) {
                svg.appendChild(s('circle', { class: 'tmc-mark ' + m.cls, cx: px, cy: m.y, r: 6 }));
                var t = s('text', { class: 'tmc-key', y: clamp(m.y + (m.top ? -12 : 24), 18, box.b - 6), 'text-anchor': 'middle' }, m.text);
                svg.appendChild(t);
                var half = t.getComputedTextLength() / 2;
                // Above a falling line the right is free, below it the left; a rising line is the mirror
                t.setAttribute('x', clamp(px + (m.falls === m.top ? 1 : -1) * (half - 6), box.l + half + 4, box.r - half + 6));
            });
        }

        // Hover readout, snapped to points that really exist in the data
        function readout() {
            var pts = readPoints();
            var tip = h('div', { class: 'tmc-tip', hidden: true });
            var line = s('line', { class: 'tmc-hair', y1: box.t, y2: box.b, visibility: 'hidden' });
            svg.appendChild(line);
            host.appendChild(tip);
            svg.addEventListener('pointermove', function (e) {
                var px = e.clientX - svg.getBoundingClientRect().left;
                var p = pts.reduce(function (best, q) {
                    return Math.abs(box.x(q[0]) - px) < Math.abs(box.x(best[0]) - px) ? q : best;
                });
                var x = box.x(p[0]);
                line.setAttribute('x1', x);
                line.setAttribute('x2', x);
                line.setAttribute('visibility', 'visible');
                clr(tip);
                tip.appendChild(h('div', { text: nameOf(p) }));
                [['tmc-key-guess', mineText(p[0]), 'your guess'], ['tmc-key-real', fmt(p[1]), 'real']].forEach(function (r) {
                    tip.appendChild(h('div', {}, [
                        h('i', { class: r[0], 'aria-hidden': 'true' }),
                        h('b', { text: r[1] }),
                        document.createTextNode(' ' + r[2])
                    ]));
                });
                tip.hidden = false;
                var w = tip.offsetWidth;
                tip.style.left = clamp(x + 12 + w > host.clientWidth ? x - w - 12 : x + 12, 0, Math.max(0, host.clientWidth - w)) + 'px';
            });
            svg.addEventListener('pointerleave', function () {
                tip.hidden = true;
                line.setAttribute('visibility', 'hidden');
            });
        }

        // ---- Drawing by hand and by keyboard ----

        function listen(el, isPen) {
            var mode = '';      // '' | 'wait' (a finger that may be scrolling) | 'draw'
            var from = null;
            var sx = 0;
            var sy = 0;
            function at(e) {
                var r = svg.getBoundingClientRect();
                return [
                    clamp(Math.round((e.clientX - r.left - box.x(x0)) / (box.r - box.x(x0)) * N), 1, N),
                    (box.b - (e.clientY - r.top)) / (box.b - box.t) * Y.max
                ];
            }
            function drawTo(e) {
                var p = at(e);
                put(p[0], p[1], from);
                from = p[0];
            }
            el.addEventListener('pointerdown', function (e) {
                if (e.button) return;
                sx = e.clientX;
                sy = e.clientY;
                from = isPen ? cur : null;
                mode = isPen || e.pointerType === 'mouse' ? 'draw' : 'wait';
                el.setPointerCapture(e.pointerId);
                if (mode === 'draw' && !isPen) drawTo(e);
            });
            el.addEventListener('pointermove', function (e) {
                if (!mode) return;
                var dx = Math.abs(e.clientX - sx);
                var dy = Math.abs(e.clientY - sy);
                // A finger on the chart only draws once it moves sideways, so the chat still scrolls
                if (mode === 'wait') {
                    if (dx < 6 || dx < dy) return;
                    mode = 'draw';
                }
                if (isPen && from === cur && dx + dy < 3) return;
                drawTo(e);
            });
            el.addEventListener('pointerup', function (e) {
                if (mode === 'wait') drawTo(e);
                mode = '';
            });
            el.addEventListener('pointercancel', function () {
                mode = '';
            });
        }

        function onKey(e) {
            if (!/^Arrow(Left|Right|Up|Down)$/.test(e.key)) return;
            e.preventDefault();
            var i;
            if (e.key === 'ArrowRight') {
                var to = Math.min(N, cur + KEY_STEP);
                if (to > end()) {
                    put(to, guess[end()], end());
                } else {
                    cur = to;
                    paint();
                }
            } else if (e.key === 'ArrowLeft') {
                cur = Math.max(0, cur - KEY_STEP);
                paint();
            } else if (cur > 0) {
                // Bend the line to the new height, from the stop before to the stop after
                var a = Math.max(0, cur - KEY_STEP);
                var z = Math.min(end(), cur + KEY_STEP);
                var v = clamp(guess[cur] + (e.key === 'ArrowUp' ? 1 : -1) * Y.step, 0, Y.max);
                var va = guess[a];
                var vz = guess[z];
                for (i = a + 1; i < cur; i++) guess[i] = va + (v - va) * (i - a) / (cur - a);
                for (i = cur + 1; i < z; i++) guess[i] = v + (vz - v) * (i - cur) / (z - cur);
                guess[cur] = v;
                paint();
            }
        }

        // ---- Reveal, numbers, start over ----

        function reveal() {
            if (stage !== 'draw' || end() < N) return;
            stage = 'reveal';
            var mineRun = ++run;
            showBtn.hidden = true;
            againBtn.disabled = true;
            sub.textContent = D.after;
            draw();
            if (dom.reducedMotion()) {
                finish();
                return;
            }
            var t0 = performance.now();
            requestAnimationFrame(function step(now) {
                if (mineRun !== run || !root.isConnected) return;
                var p = clamp((now - t0) / REVEAL_MS, 0, 1);
                if (p === 1) {
                    finish();
                    return;
                }
                drawReal(x0 + (X.max - x0) * p);
                requestAnimationFrame(step);
            });
        }

        function finish() {
            run++;
            stage = 'done';
            var at = D.check.x;
            var g = mineText(at);
            var r = fmt(real(at));
            var close = Math.abs(mine(at) - real(at)) <= D.check.near;
            say.textContent = (close ? D.check.close : D.check.off).replace('{guess}', g).replace('{real}', r);
            say.hidden = false;
            note.hidden = false;
            numsBtn.hidden = false;
            againBtn.disabled = false;
            // tm-widgets.js sends this along with the answer, so the tutor can start from the guess
            root.setAttribute('data-tmc-told', 'On the chart I guessed ' + g + '. It showed ' + r + '.');
            root.setAttribute('data-tmc-done', '');
            draw();
        }

        function toggleNumbers() {
            var open = !numbers;
            if (numbers) {
                numbers.remove();
                numbers = null;
            } else {
                var line = function (cells, tag) {
                    return h('tr', {}, cells.map(function (c) {
                        return h(tag, tag === 'th' ? { scope: 'col', text: c } : { text: c });
                    }));
                };
                numbers = h('table', { class: 'tmc-table' }, [
                    h('thead', {}, [line([X.label, 'Your guess', 'Real'], 'th')]),
                    h('tbody', {}, readPoints().map(function (p) {
                        return line([nameOf(p), mineText(p[0]), fmt(p[1])], 'td');
                    }))
                ]);
                row.after(numbers);
            }
            numsBtn.textContent = open ? 'Hide the numbers' : 'See the numbers';
            numsBtn.setAttribute('aria-expanded', String(open));
        }

        function reset() {
            run++;
            stage = 'draw';
            guess = [startAt[1]];
            cur = 0;
            if (numbers) toggleNumbers();
            say.hidden = true;
            note.hidden = true;
            numsBtn.hidden = true;
            showBtn.hidden = false;
            sub.textContent = D.sub;
            root.removeAttribute('data-tmc-done');
            root.removeAttribute('data-tmc-told');
            draw();
            if (pen) pen.focus({ preventScroll: true });
        }

        if (typeof ResizeObserver === 'function') {
            observer = new ResizeObserver(function () {
                if (!root.isConnected) {
                    if (inPage) {
                        run++;
                        observer.disconnect();
                    }
                    return;
                }
                inPage = true;
                if (!host.clientWidth || host.clientWidth === width) return;
                // Turning the phone mid-reveal: go straight to the finished chart
                if (stage === 'reveal') finish();
                else draw();
            });
            observer.observe(host);
        }
        return root;
    }

    window.TMCurve = {
        build: function (data) {
            return usable(data) ? createCurve(data) : null;
        }
    };
})();
