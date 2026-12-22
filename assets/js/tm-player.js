/**
 * TutorMind Lesson Player
 *
 * Renders a JSON lesson (cast, links, steps, end question) as a step-by-step
 * visual card. Lesson text is always written with textContent, never HTML.
 * Exposes window.TMPlayer.build(data) -> section.tm-widget.tmp, or null when
 * the lesson data is malformed.
 */
(function () {
    'use strict';

    var SVG_NS = 'http://www.w3.org/2000/svg';

    function h(tag, attrs, children) {
        var node = document.createElement(tag);
        var a = attrs || {};
        Object.keys(a).forEach(function (key) {
            var value = a[key];
            if (key === 'text') {
                node.textContent = value;
            } else if (key.slice(0, 2) === 'on' && typeof value === 'function') {
                node.addEventListener(key.slice(2), value);
            } else if (value === true) {
                node.setAttribute(key, '');
            } else if (value !== false && value != null) {
                node.setAttribute(key, value);
            }
        });
        (children || []).forEach(function (child) {
            if (child) node.appendChild(child);
        });
        return node;
    }

    function s(tag, attrs, text) {
        var node = document.createElementNS(SVG_NS, tag);
        var a = attrs || {};
        Object.keys(a).forEach(function (key) {
            var value = a[key];
            if (value !== false && value != null) node.setAttribute(key, value);
        });
        if (text != null) node.textContent = text;
        return node;
    }

    function clr(node) {
        while (node.firstChild) node.removeChild(node.firstChild);
    }

    function clamp(value, lo, hi) {
        return Math.max(lo, Math.min(hi, value));
    }

    // Keep a label centred inside the SVG even when it is wider than the stage.
    function clampSpan(value, fullWidth, width, margin) {
        var half = fullWidth / 2 + (margin || 0);
        var lo = Math.min(half, width / 2);
        var hi = Math.max(width - half, width / 2);
        return clamp(value, lo, hi);
    }

    function ease(z) {
        return z * z * (3 - 2 * z);
    }

    function pairKey(a, b) {
        return a < b ? a + '|' + b : b + '|' + a;
    }

    function reducedMotion() {
        return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    function textWidth(node) {
        if (!node || typeof node.getComputedTextLength !== 'function') return 0;
        try {
            return node.getComputedTextLength();
        } catch (e) {
            return 0;
        }
    }

    // ---- Shared isometric pieces, drawn around the middle of their base ----

    var ART = (function () {
        function iso(p) {
            return ((p[0] - p[1]) * 0.866).toFixed(1) + ' ' + ((p[0] + p[1]) * 0.5 - p[2]).toFixed(1);
        }
        function face(g, cls, pts) {
            g.appendChild(s('path', { class: cls, d: 'M' + pts.map(iso).join('L') + 'Z' }));
        }
        function box(g, x, y, z, a, c, e) {
            var X = x + a, Y = y + c, Z = z + e;
            face(g, 'tmp-f2', [[x, Y, z], [X, Y, z], [X, Y, Z], [x, Y, Z]]);
            face(g, 'tmp-f3', [[X, y, z], [X, Y, z], [X, Y, Z], [X, y, Z]]);
            face(g, 'tmp-f1', [[x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z]]);
        }
        return {
            laptop: function (g) {
                box(g, -23, -13, 0, 46, 32, 3);
                face(g, 'tmp-f3', [[-19, -7, 3], [19, -7, 3], [19, 7, 3], [-19, 7, 3]]);
                face(g, 'tmp-f1', [[-23, -13, 3], [23, -13, 3], [23, -20, 36], [-23, -20, 36]]);
                face(g, 'tmp-f2', [[-19, -13.6, 6], [19, -13.6, 6], [19, -19.4, 33], [-19, -19.4, 33]]);
            },
            servers: function (g, n) {
                for (var q = 0; q < n; q++) {
                    box(g, -18, -18, q * 14, 36, 36, 11);
                    var a = iso([-11, 18, q * 14 + 5.5]).split(' ');
                    var c = iso([-5, 18, q * 14 + 5.5]).split(' ');
                    [a, c].forEach(function (p) {
                        g.appendChild(s('circle', { class: 'tmp-led', cx: p[0], cy: p[1], r: 1.7 }));
                    });
                }
            },
            finder: function (g) {
                box(g, -20, -20, 0, 40, 40, 14);
                g.appendChild(s('circle', { class: 'tmp-f1 tmp-thick', cx: -2, cy: -32, r: 10 }));
                g.appendChild(s('path', { class: 'tmp-thick', d: 'M5 -25L13 -17' }));
            },
            site: function (g) {
                box(g, -17, -17, 0, 34, 34, 44);
                face(g, 'tmp-f1', [[-12, 17, 10], [12, 17, 10], [12, 17, 38], [-12, 17, 38]]);
                face(g, 'tmp-fill', [[-12, 17, 32], [12, 17, 32], [12, 17, 38], [-12, 17, 38]]);
            }
        };
    })();

    // ---- Validation: keep broken lesson JSON out of the DOM ----

    function own(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
    }

    function isObj(v) {
        return !!v && typeof v === 'object' && !Array.isArray(v);
    }

    function isNum(v) {
        return typeof v === 'number' && isFinite(v);
    }

    function isId(id, cast) {
        return typeof id === 'string' && own(cast, id);
    }

    function normPoint(value) {
        if (!Array.isArray(value) || value.length < 2) return null;
        if (!isNum(value[0]) || !isNum(value[1])) return null;
        if (value[0] < 0 || value[0] > 1 || value[1] < 0 || value[1] > 1) return null;
        return [value[0], value[1]];
    }

    function normSub(raw) {
        if (raw === undefined) return [];
        if (typeof raw === 'string') return raw;
        if (!Array.isArray(raw)) return null;
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var entry = raw[i];
            if (!Array.isArray(entry) || entry.length < 2) return null;
            if (!isNum(entry[0]) || typeof entry[1] !== 'string') return null;
            out.push([entry[0], entry[1]]);
        }
        return out;
    }

    function normCast(rawCast) {
        if (!isObj(rawCast)) return null;
        var ids = Object.keys(rawCast);
        if (!ids.length) return null;
        var cast = Object.create(null);
        for (var i = 0; i < ids.length; i++) {
            var id = ids[i];
            var raw = rawCast[id];
            if (!isObj(raw)) return null;
            if (typeof raw.name !== 'string' || !raw.name.trim()) return null;
            var art = raw.art;
            if (typeof art !== 'string' || !own(ART, art)) return null;
            var size = 0;
            if (art === 'servers') {
                if (!isNum(raw.size) || raw.size < 1 || raw.size > 12) return null;
                size = Math.floor(raw.size);
            }
            if (!Array.isArray(raw.short) || raw.short.length < 1 || raw.short.length > 2) return null;
            var short = [];
            for (var j = 0; j < raw.short.length; j++) {
                if (typeof raw.short[j] !== 'string') return null;
                short.push(raw.short[j]);
            }
            var sub = normSub(raw.sub);
            if (sub === null) return null;
            if (!isObj(raw.at)) return null;
            var wide = normPoint(raw.at.wide);
            var phone = normPoint(raw.at.phone);
            if (!wide || !phone) return null;
            cast[id] = {
                name: raw.name,
                short: short,
                art: art,
                size: size,
                sub: sub,
                at: { wide: wide, phone: phone }
            };
        }
        return { ids: ids, cast: cast };
    }

    function normLinks(raw, cast) {
        if (raw === undefined) return [];
        if (!Array.isArray(raw)) return null;
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var pair = raw[i];
            if (!Array.isArray(pair) || pair.length < 2) return null;
            if (!isId(pair[0], cast) || !isId(pair[1], cast)) return null;
            out.push([pair[0], pair[1]]);
        }
        return out;
    }

    function normSend(raw, cast) {
        if (raw === undefined) return [];
        if (!Array.isArray(raw)) return null;
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var msg = raw[i];
            if (!Array.isArray(msg) || msg.length < 3) return null;
            if (!isId(msg[0], cast) || !isId(msg[1], cast)) return null;
            if (typeof msg[2] !== 'string') return null;
            out.push([msg[0], msg[1], msg[2]]);
        }
        return out;
    }

    function normAsk(raw, cast) {
        if (!isObj(raw)) return null;
        if (typeof raw.text !== 'string') return null;
        var ask = { text: raw.text };
        var hasTap = false;
        var hasOptions = false;

        if (raw.tap !== undefined && raw.tap !== null) {
            var t = raw.tap;
            if (!isObj(t)) return null;
            if (!isId(t.from, cast) || !isId(t.right, cast) || t.from === t.right) return null;
            if (!isObj(t.wrong)) return null;
            var wrong = Object.create(null);
            var keys = Object.keys(t.wrong);
            for (var i = 0; i < keys.length; i++) {
                var key = keys[i];
                if (key !== 'other' && !isId(key, cast)) return null;
                if (typeof t.wrong[key] !== 'string') return null;
                wrong[key] = t.wrong[key];
            }
            ask.tap = { from: t.from, right: t.right, wrong: wrong };
            hasTap = true;
        }

        if (raw.options !== undefined && raw.options !== null) {
            if (!Array.isArray(raw.options) || !raw.options.length) return null;
            var options = [];
            var rightCount = 0;
            for (var j = 0; j < raw.options.length; j++) {
                var opt = raw.options[j];
                if (!isObj(opt) || typeof opt.text !== 'string' || !opt.text.trim()) return null;
                var right = opt.right === true;
                var hint = '';
                if (right) {
                    rightCount++;
                } else {
                    if (typeof opt.hint !== 'string') return null;
                    hint = opt.hint;
                }
                options.push({ text: opt.text, right: right, hint: hint });
            }
            if (rightCount !== 1) return null;
            ask.options = options;
            hasOptions = true;
        }

        if (!hasTap && !hasOptions) return null;
        return ask;
    }

    function normStep(raw, cast) {
        if (!isObj(raw)) return null;
        if (typeof raw.say !== 'string') return null;
        var step = { say: raw.say, send: [] };

        if (raw.look !== undefined) {
            if (!Array.isArray(raw.look) || !raw.look.length) return null;
            var look = [];
            for (var i = 0; i < raw.look.length; i++) {
                if (!isId(raw.look[i], cast)) return null;
                look.push(raw.look[i]);
            }
            step.look = look;
        }

        var send = normSend(raw.send, cast);
        if (send === null) return null;
        step.send = send;

        if (raw.ask !== undefined && raw.ask !== null) {
            var ask = normAsk(raw.ask, cast);
            if (!ask) return null;
            step.ask = ask;
        }
        return step;
    }

    function normEnd(raw, cast) {
        if (!isObj(raw)) return null;
        if (typeof raw.text !== 'string') return null;
        if (!Array.isArray(raw.options) || !raw.options.length) return null;
        var options = [];
        var rightCount = 0;
        for (var i = 0; i < raw.options.length; i++) {
            var opt = raw.options[i];
            if (!isObj(opt)) return null;
            if (typeof opt.text !== 'string' || typeof opt.say !== 'string') return null;
            var right = opt.right === true;
            if (right) rightCount++;
            options.push({ text: opt.text, say: opt.say, right: right });
        }
        if (rightCount !== 1) return null;

        var label = '';
        var divider = '';
        if (raw.label !== undefined) {
            if (typeof raw.label !== 'string') return null;
            label = raw.label;
        }
        if (raw.divider !== undefined) {
            if (typeof raw.divider !== 'string') return null;
            divider = raw.divider;
        }
        var step = null;
        if (raw.step !== undefined && raw.step !== null) {
            step = normStep(raw.step, cast);
            if (!step) return null;
        }
        return {
            text: raw.text,
            options: options,
            label: label,
            divider: divider,
            step: step
        };
    }

    function normalizeLesson(data) {
        if (!isObj(data)) return null;
        if (typeof data.title !== 'string') return null;
        var castInfo = normCast(data.cast);
        if (!castInfo) return null;
        if (!Array.isArray(data.steps) || !data.steps.length) return null;

        var baseSteps = [];
        for (var i = 0; i < data.steps.length; i++) {
            var step = normStep(data.steps[i], castInfo.cast);
            if (!step) return null;
            baseSteps.push(step);
        }
        var links = normLinks(data.links, castInfo.cast);
        if (links === null) return null;

        var end = null;
        if (data.end !== undefined && data.end !== null) {
            end = normEnd(data.end, castInfo.cast);
            if (!end) return null;
        }
        var extra = end && end.step ? end.step : null;
        var steps = extra ? baseSteps.concat([extra]) : baseSteps;

        return {
            title: data.title,
            about: typeof data.about === 'string' ? data.about : '',
            note: typeof data.note === 'string' ? data.note : '',
            cast: castInfo.cast,
            ids: castInfo.ids,
            links: links,
            steps: steps,
            count: baseSteps.length,
            hasExtra: !!extra,
            end: end,
            after: end ? end.label : '',
            later: end ? end.divider : ''
        };
    }

    function subText(sub, threshold) {
        if (typeof sub === 'string') return sub;
        var text = '';
        for (var i = 0; i < sub.length; i++) {
            if (sub[i][0] <= threshold) text = sub[i][1];
        }
        return text;
    }

    // ---- Player ----

    function createPlayer(P) {
        var root = h('section', {
            class: 'tm-widget tm-enter tmp no-mathjax',
            'data-tm-kind': 'player',
            'data-tm-visual': '',
            'aria-label': P.title
        });
        var host = h('div', { class: 'tmp-stagebox' });
        var cap = h('p', { class: 'tmp-capt', role: 'status' });
        var ch = h('div', { class: 'tmp-opts tmp-step-opts', hidden: true });
        var pos = h('span', { class: 'tmp-pos' });

        var state = {
            step: 0,
            view: 'map',
            ok: {},
            bad: null,
            run: 0,
            cam: null,
            arrived: true,
            width: 0,
            extra: null,
            endSolved: false,
            painted: false,
            inPage: false,
            dead: false,
            observer: null
        };

        function open() {
            var st = P.steps[state.step];
            return !!(st && st.ask && !state.ok[state.step]);
        }

        function makeTab(value, label) {
            var btn = h('button', {
                type: 'button',
                text: label,
                'aria-pressed': 'false',
                'data-v': value
            });
            btn.addEventListener('click', function () {
                if (btn.disabled) return;
                state.view = value;
                state.run++;
                state.arrived = true;
                paint();
            });
            return btn;
        }

        var tabs = h('div', { class: 'tmp-seg', role: 'group', 'aria-label': 'View' });
        tabs.appendChild(makeTab('map', 'Map'));
        tabs.appendChild(makeTab('time', 'Timeline'));

        var title = h('h3', { class: 'tmp-title', text: P.title });
        var head = h('div', { class: 'tmp-plhead' }, [title, tabs]);

        var back = h('button', { type: 'button', class: 'tmp-btn tmp-btn2', text: 'Back' });
        var next = h('button', { type: 'button', class: 'tmp-btn', text: 'Next' });
        back.addEventListener('click', function () {
            if (state.step <= 0) return;
            state.step--;
            enter();
        });
        next.addEventListener('click', function () {
            if (state.step >= P.steps.length - 1) return;
            state.step++;
            enter();
        });

        var row = h('div', { class: 'tmp-row' }, [back, next, pos]);
        var note = h('p', { class: 'tmp-note', text: P.note });

        root.appendChild(head);
        root.appendChild(host);
        root.appendChild(cap);
        root.appendChild(ch);
        root.appendChild(row);
        root.appendChild(note);

        function teardown() {
            if (state.dead) return;
            state.dead = true;
            state.run++;
            if (state.observer) {
                state.observer.disconnect();
                state.observer = null;
            }
        }

        function paint(go) {
            var active = P.steps[state.step];
            var tapOpen = !!open() && !!(active && active.ask && active.ask.tap);
            Array.prototype.forEach.call(tabs.children, function (tab) {
                var v = tab.getAttribute('data-v');
                tab.setAttribute('aria-pressed', String(v === state.view));
                tab.disabled = v === 'time' && tapOpen;
            });
            var w = host.clientWidth;
            if (!w) return;
            state.width = w;
            state.painted = true;
            root.setAttribute('data-tmp-size', w > 470 ? 'wide' : 'narrow');
            if (state.view === 'map') map(w, go);
            else time(w, go);
        }

        function solve() {
            if (!open()) return;
            state.ok[state.step] = true;
            // The last base step hands over to the end question, not to an ask step.
            if (state.step < P.count - 1) state.step++;
            enter();
            var target = next.hidden ? back : next;
            if (target && !target.disabled) target.focus({ preventScroll: true });
        }

        function finish() {
            if (state.extra || !P.end) return;
            var E = P.end;
            var opts = h('div', { class: 'tmp-opts' });
            var say = h('p', { class: 'tmp-say', role: 'status', hidden: true });

            E.options.forEach(function (option) {
                var btn = h('button', { type: 'button', class: 'tmp-opt', text: option.text });
                btn.addEventListener('click', function () {
                    var good = option.right === true;
                    btn.className = 'tmp-opt ' + (good ? 'tmp-ok' : 'tmp-no');
                    btn.disabled = true;
                    say.hidden = false;
                    say.textContent = option.say;
                    if (!good) return;
                    Array.prototype.forEach.call(opts.children, function (child) {
                        child.disabled = true;
                    });
                    state.endSolved = true;
                    if (P.hasExtra) {
                        state.step = P.count;
                        state.view = 'map';
                        enter();
                    }
                });
                opts.appendChild(btn);
            });

            state.extra = h('div', { class: 'tmp-ask tmp-in' }, [
                h('strong', { class: 'tmp-q', text: E.text }),
                opts,
                say
            ]);
            root.appendChild(state.extra);
        }

        function enter() {
            var st = P.steps[state.step];
            if (!st) return;
            var q = st.ask;
            var isOpen = open();
            state.bad = null;
            cap.textContent = isOpen && q ? q.text : st.say;

            clr(ch);
            var showOptions = !!(isOpen && q && q.options && q.options.length);
            ch.hidden = !showOptions;
            if (showOptions) {
                q.options.forEach(function (option) {
                    var btn = h('button', { type: 'button', class: 'tmp-opt', text: option.text });
                    btn.addEventListener('click', function () {
                        if (option.right) {
                            solve();
                            return;
                        }
                        btn.className = 'tmp-opt tmp-no';
                        btn.disabled = true;
                        cap.textContent = option.hint || '';
                    });
                    ch.appendChild(btn);
                });
            }

            if (isOpen && q && q.tap) state.view = 'map';
            back.disabled = state.step <= 0;
            next.disabled = isOpen;
            next.hidden = !(state.step < P.count - 1 ||
                (state.step === P.count - 1 && P.hasExtra && state.endSolved));
            pos.textContent = state.step < P.count
                ? 'Step ' + (state.step + 1) + ' of ' + P.count
                : P.after;

            state.arrived = reducedMotion();
            paint(true);
            if (state.step === P.count - 1 && !state.extra) finish();
        }

        // ---- Map: pieces grow with the camera, the words keep their size ----

        function map(w, go) {
            var H = w > 470 ? 350 : 390;
            var layout = w > 470 ? 'wide' : 'phone';
            var st = P.steps[state.step];
            var had = host.contains(document.activeElement);
            var tap = open() && st.ask ? st.ask.tap : null;
            clr(host);

            var svg = s('svg', {
                height: H,
                viewBox: '0 0 ' + w + ' ' + H,
                role: 'group',
                'aria-label': P.about || P.title
            });
            var at = Object.create(null);
            var lines = Object.create(null);
            var nodes = Object.create(null);
            var used = Object.create(null);

            P.ids.forEach(function (id) {
                var a = P.cast[id].at[layout];
                at[id] = [a[0] * w, a[1] * H];
            });
            (st.send || []).forEach(function (msg) {
                used[pairKey(msg[0], msg[1])] = true;
            });
            P.links.forEach(function (link) {
                var el = s('line', {
                    class: 'tmp-pw' + (used[pairKey(link[0], link[1])] ? ' tmp-on' : '')
                });
                lines[pairKey(link[0], link[1])] = { a: link[0], b: link[1], el: el };
                svg.appendChild(el);
            });

            P.ids.slice().sort(function (a, b) {
                return at[a][1] - at[b][1];
            }).forEach(function (id) {
                var c = P.cast[id];
                var focus = !st.look || st.look.indexOf(id) >= 0;
                var can = !!(tap && id !== tap.from);
                var g = s('g', {
                    class: 'tmp-pn' + (focus ? '' : ' tmp-dim') +
                        (can ? ' tmp-tap' : '') + (state.bad === id ? ' tmp-nope' : '')
                });
                var art = s('g', { class: 'tmp-art' });
                art.appendChild(s('ellipse', { class: 'tmp-ring', cx: 0, cy: 2, rx: 40, ry: 24 }));
                ART[c.art](art, c.size);
                g.appendChild(art);

                var t = s('text', { class: 'tmp-k tmp-halo', 'text-anchor': 'middle' }, c.name);
                var sub = s('text', { class: 'tmp-halo tmp-sub', 'text-anchor': 'middle' }, '');
                g.appendChild(t);
                g.appendChild(sub);
                nodes[id] = { g: g, art: art, t: t, sub: sub, focus: focus, tw: 0 };

                if (can) {
                    g.setAttribute('tabindex', '0');
                    g.setAttribute('role', 'button');
                    g.setAttribute('aria-label', c.name);
                    var act = function () {
                        var cur = P.steps[state.step];
                        if (!open() || !cur || !cur.ask || !cur.ask.tap) return;
                        var curTap = cur.ask.tap;
                        if (id === curTap.right) {
                            solve();
                            return;
                        }
                        state.bad = id;
                        var wrong = curTap.wrong || {};
                        cap.textContent = wrong[id] || wrong.other || '';
                        paint();
                        var nope = host.querySelector('.tmp-nope');
                        if (nope) nope.focus({ preventScroll: true });
                    };
                    g.addEventListener('click', act);
                    g.addEventListener('keydown', function (e) {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            act();
                        }
                    });
                }
                svg.appendChild(g);
            });
            host.appendChild(svg);

            function subs(arrived) {
                P.ids.forEach(function (id) {
                    var N = nodes[id];
                    var x = P.cast[id].sub;
                    N.sub.textContent = subText(x, arrived ? state.step : state.step - 1);
                    N.tw = Math.max(textWidth(N.t), textWidth(N.sub)) / 2 + 3;
                });
            }

            var chip = null;
            var dot = null;
            function px(p, c) {
                return [(p[0] - c.x) * c.k + w / 2, (p[1] - c.y) * c.k + H / 2];
            }

            function put(c) {
                state.cam = c;
                Object.keys(lines).forEach(function (q) {
                    var line = lines[q];
                    var A = px(at[line.a], c);
                    var B = px(at[line.b], c);
                    line.el.setAttribute('x1', A[0]);
                    line.el.setAttribute('y1', A[1]);
                    line.el.setAttribute('x2', B[0]);
                    line.el.setAttribute('y2', B[1]);
                });
                P.ids.forEach(function (id) {
                    var N = nodes[id];
                    var p = px(at[id], c);
                    var x = N.focus ? clampSpan(p[0], N.tw * 2, w, 0) : p[0];
                    var y = p[1] + 22 * c.k + 18;
                    N.art.setAttribute('transform',
                        'translate(' + p[0] + ' ' + p[1] + ') scale(' + c.k + ')');
                    N.t.setAttribute('x', x);
                    N.t.setAttribute('y', y);
                    N.sub.setAttribute('x', x);
                    N.sub.setAttribute('y', y + 17);
                    var hide = !N.focus && c.k > 1.04;
                    N.t.style.opacity = hide ? '0' : '';
                    N.sub.style.opacity = hide ? '0' : '';
                });
            }

            // Aim at the pieces this step is about, capped at a comfortable zoom.
            function aim() {
                var all = { x: w / 2, y: H / 2, k: 1 };
                if (!st.look) return all;
                var X = st.look.map(function (id) { return at[id][0]; });
                var Y = st.look.map(function (id) { return at[id][1]; });
                var x0 = Math.min.apply(null, X);
                var x1 = Math.max.apply(null, X);
                var y0 = Math.min.apply(null, Y);
                var y1 = Math.max.apply(null, Y);
                var K = Math.min((w - 130) / ((x1 - x0) || 1),
                    (H - 170) / ((y1 - y0) || 1), w > 470 ? 1.7 : 1.5);
                if (K < 1.05) return all;
                return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 - 4 / K, k: K };
            }

            function label(m, z) {
                if (!chip) {
                    chip = s('g', { class: 'tmp-chip' });
                    chip.appendChild(s('rect', { rx: 8, height: 30 }));
                    chip.appendChild(s('text', { 'text-anchor': 'middle', y: 20 }));
                    svg.appendChild(chip);
                }
                var T = chip.lastChild;
                if (T.textContent !== m[2]) T.textContent = m[2];
                var tw = textWidth(T) + 22;
                var A = px(at[m[0]], state.cam);
                var B = px(at[m[1]], state.cam);
                var x = clampSpan(A[0] + (B[0] - A[0]) * z, tw, w, 2);
                var y = A[1] + (B[1] - A[1]) * z - 15;
                chip.firstChild.setAttribute('width', tw);
                chip.firstChild.setAttribute('x', -tw / 2);
                chip.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
            }

            var to = aim();
            var msgs = st.send || [];
            var mine = ++state.run;

            function rest() {
                state.arrived = true;
                put(to);
                subs(true);
                if (dot) {
                    dot.remove();
                    dot = null;
                }
                if (msgs.length) label(msgs[msgs.length - 1], 0.5);
            }

            if (!go || reducedMotion()) {
                rest();
                if (had && !host.contains(document.activeElement) && !tap) {
                    next.focus({ preventScroll: true });
                }
                return;
            }

            var from = state.cam || { x: w / 2, y: H / 2, k: 1 };
            subs(false);
            put(from);
            var t0 = performance.now();
            var MOVE = 600;
            var SEND = 1150;

            (function tick(now) {
                if (mine !== state.run || !svg.isConnected || !root.isConnected) {
                    if (!root.isConnected) teardown();
                    return;
                }
                var t = Math.max(0, now - t0);
                var z = ease(Math.min(1, t / MOVE));
                put({
                    x: from.x + (to.x - from.x) * z,
                    y: from.y + (to.y - from.y) * z,
                    k: from.k + (to.k - from.k) * z
                });

                var q = (t - MOVE) / SEND;
                if (q >= msgs.length) {
                    rest();
                    return;
                }
                if (q >= 0) {
                    var m = msgs[Math.floor(q)];
                    var e = ease(Math.min(1, (q % 1) * 1.15));
                    var A = px(at[m[0]], state.cam);
                    var B = px(at[m[1]], state.cam);
                    if (!dot) {
                        dot = s('circle', { class: 'tmp-dot', r: 7 });
                        svg.appendChild(dot);
                    }
                    label(m, e * 0.5);
                    dot.setAttribute('cx', A[0] + (B[0] - A[0]) * e);
                    dot.setAttribute('cy', A[1] + (B[1] - A[1]) * e);
                    svg.appendChild(dot);
                }
                requestAnimationFrame(tick);
            })(t0);
        }

        // ---- Timeline: the same messages, top to bottom ----

        function time(w, go) {
            state.run++;
            state.arrived = true;
            clr(host);

            var all = [];
            P.steps.forEach(function (st, n) {
                (st.send || []).forEach(function (m) {
                    all.push([n, m]);
                });
            });
            var small = w <= 470;
            var gap = 31;
            var top = 50;
            var seen = state.step >= P.count;
            var brk = 30;
            var visibleCount = all.filter(function (r) {
                return seen || r[0] < P.count;
            }).length;
            var H = top + visibleCount * gap + 10 + (seen ? brk : 0);
            var svg = s('svg', {
                height: H,
                viewBox: '0 0 ' + w + ' ' + H,
                role: 'group',
                'aria-label': (P.about || P.title) + ', as a timeline'
            });
            var pad = small ? 22 : 42;
            var X = Object.create(null);

            P.ids.forEach(function (id, q) {
                X[id] = P.ids.length > 1
                    ? pad + (w - 2 * pad) * q / (P.ids.length - 1)
                    : w / 2;
                svg.appendChild(s('line', {
                    class: 'tmp-lane',
                    x1: X[id],
                    x2: X[id],
                    y1: top - 8,
                    y2: H
                }));
                P.cast[id].short.forEach(function (line, r, arr) {
                    svg.appendChild(s('text', {
                        class: 'tmp-k tmp-tl-label' + (small ? ' tmp-tl-small' : ''),
                        'text-anchor': 'middle',
                        x: X[id],
                        y: (arr.length > 1 ? 14 : 28) + r * 14
                    }, line));
                });
            });
            host.appendChild(svg);
            // A long name on an outer lane would run off the card: keep it inside.
            Array.prototype.forEach.call(svg.querySelectorAll('.tmp-tl-label'), function (el) {
                el.setAttribute('x', clampSpan(Number(el.getAttribute('x')), textWidth(el), w, 3));
            });

            var animate = go && !reducedMotion();
            all.forEach(function (r, q) {
                if (r[0] > state.step) return;
                if (r[0] === P.count && q > 0 && all[q - 1][0] < P.count && P.later) {
                    svg.appendChild(s('text', {
                        class: 'tmp-k tmp-halo tmp-later',
                        'text-anchor': 'middle',
                        x: w / 2,
                        y: top + q * gap + 17
                    }, P.later));
                }
                var m = r[1];
                var now = r[0] === state.step;
                var late = r[0] >= P.count;
                var y = top + q * gap + 22 + (late ? brk : 0);
                var a = X[m[0]];
                var c = X[m[1]];
                var d = c > a ? 1 : -1;
                var g = s('g', {
                    class: 'tmp-msg' + (now ? ' tmp-now' : '') + (now && animate ? ' tmp-in' : '')
                });
                g.appendChild(s('path', {
                    d: 'M' + a + ' ' + y + 'H' + (c - d * 2) +
                        'M' + (c - d * 8) + ' ' + (y - 5) + 'L' + (c - d * 2) + ' ' + y +
                        'L' + (c - d * 8) + ' ' + (y + 5)
                }));
                var t = s('text', {
                    class: 'tmp-halo tmp-msg-text',
                    'text-anchor': 'middle',
                    y: y - 7
                }, m[2]);
                g.appendChild(t);
                svg.appendChild(g);
                var tw = textWidth(t) / 2 + 4;
                t.setAttribute('x', clampSpan((a + c) / 2, tw * 2, w, 0));
            });
        }

        if (typeof ResizeObserver === 'function') {
            state.observer = new ResizeObserver(function () {
                if (state.dead) return;
                if (!root.isConnected) {
                    if (state.inPage) teardown();
                    return;
                }
                state.inPage = true;
                var w = host.clientWidth;
                if (!w) return;
                if (w !== state.width) {
                    state.run++;
                    state.arrived = true;
                    state.cam = null;
                    paint(!state.painted);
                }
            });
            state.observer.observe(host);
        }

        enter();
        return root;
    }

    window.TMPlayer = {
        build: function (data) {
            var lesson = normalizeLesson(data);
            return lesson ? createPlayer(lesson) : null;
        },
        // Shared with tm-curve.js
        dom: { h: h, s: s, clr: clr, clamp: clamp, reducedMotion: reducedMotion }
    };
})();
