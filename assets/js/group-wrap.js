/**
 * Group study - the ending (group-wrap.js).
 *
 * window.GsWrap.open(opts) shows the room's wrap-up as a full-screen,
 * four-card story: the session's numbers, the line that clicked, the round
 * that split the room, and one thing just for you. The room controller
 * (group-study.js) opens it when a live room ends and feeds it the recap
 * as it settles through update(). Cards are plain DOM built from text
 * nodes, never markup injection; the card picture is drawn
 * on a canvas here, with initials only, never names.
 */
(function () {
    'use strict';

    var NS = 'http://www.w3.org/2000/svg';
    var W = 1080;
    var H = 1920;
    var PAD = 90;
    var CW = W - PAD * 2;
    var DISPLAY = '"Funnel Display", "Outfit", system-ui, sans-serif';
    var BODY = '"Outfit", system-ui, -apple-system, "Segoe UI", sans-serif';
    var current = null;

    // ---------------------------------------------------------------- Small helpers
    function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }

    function svg(viewBox, pathData) {
        var s = document.createElementNS(NS, 'svg');
        s.setAttribute('viewBox', viewBox);
        s.setAttribute('aria-hidden', 'true');
        if (pathData) {
            var p = document.createElementNS(NS, 'path');
            p.setAttribute('d', pathData);
            s.appendChild(p);
        }
        return s;
    }

    function clearNode(node) {
        while (node.firstChild) node.removeChild(node.firstChild);
    }

    function focusEl(node) {
        if (!node || !node.focus) return;
        try { node.focus({ preventScroll: true }); } catch (e) { node.focus(); }
    }

    function textVal(v) { return v == null ? '' : String(v); }

    function intVal(v, fallback) {
        var n = Number(v);
        return isFinite(n) ? Math.max(0, Math.floor(n)) : fallback;
    }

    function numberWord(n) {
        var words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
            'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
        if (n >= 0 && n <= 20) return words[n];
        return String(n);
    }

    function capFirst(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

    // The topic joins the sentence in lower case only when it is one plain
    // capitalised word, never an acronym or a proper multi-word title.
    function topicWord(topic) {
        var t = textVal(topic).trim();
        return /^[A-Z][a-z]+$/.test(t) ? t.toLowerCase() : t;
    }

    function firstNameOf(name) {
        var s = textVal(name).trim();
        return s ? s.split(/\s+/)[0] : '';
    }

    function initialOf(person) {
        var i = person && person.initial != null ? textVal(person.initial).trim() : '';
        if (i) return i.slice(0, 1);
        var n = person ? textVal(person.name).trim() : '';
        return n ? n.charAt(0).toUpperCase() : '?';
    }

    function shapeOf(person, fallback) {
        var n = person ? Number(person.shape) : NaN;
        if (!isFinite(n) || n < 0 || n > 6) return fallback == null ? 0 : fallback;
        return Math.floor(n);
    }

    function wrapNumbers(wrap, peopleList) {
        var w = wrap || {};
        return {
            minutes: Math.max(1, intVal(w.minutes, 1)),
            people: w.people == null ? (peopleList ? peopleList.length : 0) : intVal(w.people, 0),
            turns: intVal(w.turns, 0),
            rounds: intVal(w.rounds, 0),
            built: intVal(w.built, 0)
        };
    }

    function overviewHeading(topic, minutes) {
        var word = topicWord(topic);
        var mins = minutes === 1 ? '1 minute' : minutes + ' minutes';
        return word ? mins + ' of ' + word : mins + ' together';
    }

    // One honest sentence: never calls the bridge finished when built is 0,
    // and gets every singular and plural right.
    function sentenceFor(nums) {
        var parts = [];
        if (nums.people > 0) parts.push(numberWord(nums.people) + ' of you');
        if (nums.turns > 0) parts.push(numberWord(nums.turns) + (nums.turns === 1 ? ' turn teaching' : ' turns teaching'));
        if (nums.built > 0) parts.push(nums.built === 1 ? 'a whole bridge built' : numberWord(nums.built) + ' bridges built');
        else if (nums.rounds > 0) parts.push(numberWord(nums.rounds) + (nums.rounds === 1 ? ' round talked through' : ' rounds talked through'));
        if (!parts.length) return 'A short session to remember.';
        parts[0] = capFirst(parts[0]);
        if (parts.length === 1) {
            return nums.people > 0 ? parts[0] + ' talking it through.' : parts[0] + '.';
        }
        if (parts.length === 2) return parts[0] + ' and ' + parts[1] + '.';
        return parts[0] + ', ' + parts[1] + ', and ' + parts[2] + '.';
    }

    function headingFitClass(len) {
        if (len <= 26) return '';
        if (len <= 42) return ' gw-h2--sm';
        if (len <= 70) return ' gw-h2--md';
        if (len <= 120) return ' gw-h2--lg';
        return ' gw-h2--xl';
    }

    function quoteFitClass(len) {
        if (len <= 24) return '';
        if (len <= 48) return ' gw-q--md';
        if (len <= 90) return ' gw-q--sm';
        return ' gw-q--xs';
    }

    function missedQuestion(m) {
        if (typeof m === 'string') return m.trim();
        return m && typeof m.question === 'string' ? m.question.trim() : '';
    }

    function practisePrompt(topic, question) {
        var t = textVal(topic).trim() || 'this topic';
        return 'I just finished a group study session on ' + t + '. Can you quiz me on this without giving me the answer: "' + textVal(question).trim() + '"';
    }

    function topicSlug(topic) {
        var s = textVal(topic).trim().toLowerCase();
        try { s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''); } catch (e) {}
        s = s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
        return s || 'session';
    }

    // The server already orders the split; keep the right one first and cap
    // the card at three blocks so every option stays readable.
    function splitOptions(split) {
        var list = (split && Array.isArray(split.options)) ? split.options : [];
        var arr = [];
        list.forEach(function (o, i) {
            if (!o || typeof o.text !== 'string') return;
            arr.push({ text: o.text, count: Math.max(0, intVal(o.count, 0)), correct: !!o.correct, _i: i });
        });
        arr.sort(function (a, b) {
            if (a.correct !== b.correct) return a.correct ? -1 : 1;
            if (a.count !== b.count) return b.count - a.count;
            return a._i - b._i;
        });
        return arr.slice(0, 3);
    }

    function personFor(people, userId) {
        var list = Array.isArray(people) ? people : [];
        for (var i = 0; i < list.length; i++) {
            if (String(list[i].user_id) === String(userId)) return list[i];
        }
        return { user_id: userId, name: '', initial: '?', shape: 1 };
    }

    // ---------------------------------------------------------------- Open the ending
    function open(opts) {
        opts = opts || {};
        if (current) current.close();

        var data = {
            topic: textVal(opts.topic),
            wrap: opts.wrap || {},
            recap: opts.recap || null,
            pending: !!opts.pending,
            missed: Array.isArray(opts.missed) ? opts.missed.slice() : [],
            people: Array.isArray(opts.people) ? opts.people.slice() : [],
            onPractise: typeof opts.onPractise === 'function' ? opts.onPractise : null,
            onClose: typeof opts.onClose === 'function' ? opts.onClose : null
        };

        var index = 0;
        var cards = [];
        var closed = false;
        var saving = false;
        var errNode = null;
        var lastFocus = document.activeElement;
        var prevBodyOverflow = document.body.style.overflow;
        var prevHtmlOverflow = document.documentElement.style.overflow;
        document.body.style.overflow = 'hidden';
        document.documentElement.style.overflow = 'hidden';

        var root = el('div', 'gw');
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-label', 'Session wrap-up');

        function missedQuestions() {
            var out = [];
            data.missed.forEach(function (m) {
                var q = missedQuestion(m);
                if (q) out.push(q);
            });
            return out;
        }

        function yourNext() {
            var r = data.recap;
            var next = r && !r.skipped ? textVal(r.next).trim() : '';
            if (next) return next;
            var mq = missedQuestions();
            return mq.length ? mq[0] : '';
        }

        function showYou() {
            if (data.pending) return true;
            var r = data.recap;
            if (r && !r.skipped && (textVal(r.mine).trim() || textVal(r.next).trim())) return true;
            return missedQuestions().length > 0;
        }

        function cardList() {
            var list = [{ type: 'overview', slot: 0 }];
            var line = data.wrap && data.wrap.line;
            if (line && textVal(line.text).trim()) list.push({ type: 'line', slot: 1 });
            var split = data.wrap && data.wrap.split;
            if (split && textVal(split.question).trim() && splitOptions(split).length) list.push({ type: 'split', slot: 2 });
            if (showYou()) list.push({ type: 'you', slot: 3 });
            return list;
        }

        // ---------------------------------------------------------- Card bodies
        function renderOverviewBody(body) {
            var nums = wrapNumbers(data.wrap, data.people);
            var arcs = el('div', 'gw-arcs');
            arcs.setAttribute('role', 'img');
            arcs.setAttribute('aria-label', 'Everyone on the bridge');
            var s = svg('0 0 340 150', '');
            var path = document.createElementNS(NS, 'path');
            path.setAttribute('d', 'M14 142Q170 -22 326 142');
            path.setAttribute('fill', 'none');
            path.setAttribute('stroke', 'var(--primary)');
            path.setAttribute('stroke-width', '16');
            // Five stones and four joints, whatever size the arch is drawn at
            path.setAttribute('pathLength', '100');
            path.setAttribute('stroke-dasharray', '18 2.5');
            s.appendChild(path);
            arcs.appendChild(s);

            var ppl = data.people || [];
            var overflow = ppl.length > 7;
            var shown = overflow ? ppl.slice(0, 6) : ppl.slice();
            var extra = overflow ? ppl.length - shown.length : 0;
            var slots = shown.length + (extra > 0 ? 1 : 0);
            for (var k = 0; k < slots; k++) {
                var t = slots > 1 ? 0.12 + 0.76 * k / (slots - 1) : 0.5;
                var face = el('i', 'gw-face');
                face.setAttribute('aria-hidden', 'true');
                face.style.left = (4 + 92 * t) + '%';
                face.style.top = (37 + 100 * Math.pow(2 * t - 1, 2) * 0.52) + '%';
                if (k < shown.length) {
                    var person = shown[k];
                    var av = el('span', 'gs-avatar gs-av--' + shapeOf(person) + ' gw-av', initialOf(person));
                    av.setAttribute('aria-hidden', 'true');
                    face.appendChild(av);
                } else {
                    var more = el('span', 'gs-avatar gw-av gw-more', '+' + extra);
                    more.setAttribute('aria-hidden', 'true');
                    face.appendChild(more);
                }
                arcs.appendChild(face);
            }
            body.appendChild(arcs);

            var heading = overviewHeading(data.topic, nums.minutes);
            body.appendChild(el('h2', headingFitClass(heading.length).trim(), heading));
            body.appendChild(el('p', '', sentenceFor(nums)));
        }

        function renderLineBody(body) {
            var line = data.wrap.line || {};
            var text = textVal(line.text).trim();
            body.className = 'gw-b' + quoteFitClass(text.length);
            body.appendChild(el('p', '', 'What made it click'));
            body.appendChild(el('blockquote', '', text));

            var person = personFor(data.people, line.user_id);
            var by = el('div', 'gw-by');
            var av = el('span', 'gs-avatar gs-av--' + shapeOf(person, 1) + ' gw-av', initialOf(person));
            av.setAttribute('aria-hidden', 'true');
            by.appendChild(av);
            by.appendChild(el('span', '', firstNameOf(person.name) || 'Someone'));

            var sticker = el('span', 'gw-st');
            sticker.appendChild(svg('0 0 24 24', 'M12 3v4M12 17v4M3 12h4M17 12h4M6.3 6.3l2.8 2.8M14.9 14.9l2.8 2.8M6.3 17.7l2.8-2.8M14.9 9.1l2.8-2.8'));
            sticker.appendChild(document.createTextNode('Clicked'));
            sticker.appendChild(el('b', '', String(Math.max(1, intVal(line.clicked, 1)))));
            by.appendChild(sticker);
            body.appendChild(by);
        }

        function renderSplitBody(body) {
            var split = data.wrap.split || {};
            body.appendChild(el('h2', '', 'The one that split the room'));
            body.appendChild(el('p', '', textVal(split.question).trim()));

            var opts = splitOptions(split);
            var sp = el('div', 'gw-sp');
            opts.forEach(function (o) {
                var block = el('div', o.correct ? 'is-right' : '');
                block.style.flex = Math.max(1, o.count) + ' 1 0';
                block.appendChild(el('b', '', String(o.count)));
                block.appendChild(el('span', '', o.text));
                sp.appendChild(block);
            });
            body.appendChild(sp);

            var explanation = textVal(split.explanation).trim();
            if (explanation) body.appendChild(el('p', '', explanation));
        }

        function renderYouBody(body) {
            body.appendChild(el('h2', '', 'This one’s just for you'));
            var r = data.recap;
            var mine = r && !r.skipped ? textVal(r.mine).trim() : '';
            var next = r && !r.skipped ? textVal(r.next).trim() : '';
            if (data.pending) {
                body.appendChild(el('p', 'gw-wait', 'Q is still writing yours…'));
            } else {
                if (mine) body.appendChild(el('p', '', mine));
                if (next) body.appendChild(el('p', 'gw-tq', 'Try this without looking: ' + next));
            }

            var mq = missedQuestions();
            if (!mine && mq.length) {
                body.appendChild(el('p', '', mq.length === 1 ? 'One question to try again:' : 'Questions to try again:'));
                var ul = el('ul', 'gw-missed');
                mq.forEach(function (q) { ul.appendChild(el('li', '', q)); });
                body.appendChild(ul);
            }
        }

        // ---------------------------------------------------------- Buttons and card shell
        function doClose() {
            if (closed) return;
            closed = true;
            if (current === api) current = null;
            document.removeEventListener('keydown', onKey, false);
            if (root.parentNode) root.parentNode.removeChild(root);
            document.body.style.overflow = prevBodyOverflow;
            document.documentElement.style.overflow = prevHtmlOverflow;
            if (lastFocus && lastFocus.focus && document.contains(lastFocus)) focusEl(lastFocus);
            if (data.onClose) {
                try { data.onClose(); } catch (e) {}
            }
        }

        function onSave(type, btn) {
            if (saving) return;
            saving = true;
            if (btn) btn.disabled = true;
            if (errNode) errNode.textContent = '';
            drawPicture(cardSlot(type), data).then(function (blob) {
                return shareOrDownload(blob, data.topic);
            }).catch(function (err) {
                if (errNode) errNode.textContent = "Couldn't save the picture.";
            }).then(function () {
                saving = false;
                if (btn && btn.isConnected) btn.disabled = false;
            });
        }

        function cardSlot(type) {
            if (type === 'line') return 1;
            if (type === 'split') return 2;
            if (type === 'you') return 3;
            return 0;
        }

        function buildFooter(wf, type, isLast) {
            if (type === 'you') {
                var done = el('button', 'gw-btn gw-btn--done', 'Done');
                done.type = 'button';
                done.addEventListener('click', function (e) { e.stopPropagation(); doClose(); });
                wf.appendChild(done);
                var question = yourNext();
                if (question) {
                    var practiseBtn = el('button', 'gw-btn gw-btn--go', 'Practise it in chat');
                    practiseBtn.type = 'button';
                    practiseBtn.addEventListener('click', function (e) {
                        e.stopPropagation();
                        var prompt = practisePrompt(data.topic, yourNext());
                        doClose();
                        if (data.onPractise) {
                            try { data.onPractise(prompt); } catch (err) {}
                        }
                    });
                    wf.appendChild(practiseBtn);
                }
                return;
            }
            var save = el('button', 'gw-btn gw-btn--ghost', 'Save as a picture');
            save.type = 'button';
            save.addEventListener('click', function (e) { e.stopPropagation(); onSave(type, save); });
            wf.appendChild(save);

            var nextBtn = el('button', 'gw-btn gw-btn--next', isLast ? 'Done' : 'Next');
            nextBtn.type = 'button';
            nextBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                if (isLast) doClose(); else go(index + 1);
            });
            wf.appendChild(nextBtn);
        }

        // Everything update() can change on screen: which cards exist, and the
        // words on the last one when that is the card being read.
        function signature() {
            var list = cardList();
            var here = list[Math.min(index, list.length - 1)];
            return JSON.stringify([
                list.map(function (c) { return c.type; }),
                here.type === 'you' ? [data.pending, data.recap, data.missed] : null
            ]);
        }

        // Redraw in place: no entrance animation, and focus stays where it was.
        function refresh() {
            var active = document.activeElement;
            var inside = root.contains(active);
            var pick = '';
            if (inside) {
                ['gw-x', 'gw-btn--ghost', 'gw-btn--next', 'gw-btn--done', 'gw-btn--go'].forEach(function (c) {
                    if (active.classList.contains(c)) pick = '.' + c;
                });
            }
            render(false);
            var card = root.querySelector('.gw-card');
            card.classList.add('is-still');
            if (inside) focusEl((pick && root.querySelector(pick)) || card);
        }

        function render(shouldFocus) {
            cards = cardList();
            if (index > cards.length - 1) index = cards.length - 1;
            if (index < 0) index = 0;
            var info = cards[index];
            clearNode(root);

            var card = el('section', 'gw-card gw-card--' + info.slot);
            card.tabIndex = -1;
            card.setAttribute('aria-label', 'Session wrap-up, card ' + (index + 1) + ' of ' + cards.length);

            var ps = el('div', 'gw-ps');
            ps.setAttribute('aria-hidden', 'true');
            for (var i = 0; i < cards.length; i++) ps.appendChild(el('i', i <= index ? 'is-on' : ''));
            card.appendChild(ps);

            var x = el('button', 'gw-btn-reset gw-x');
            x.type = 'button';
            x.setAttribute('aria-label', 'Close');
            x.appendChild(svg('0 0 24 24', 'M6 6l12 12M18 6L6 18'));
            x.addEventListener('click', function (e) { e.stopPropagation(); doClose(); });
            card.appendChild(x);

            var body = el('div', 'gw-b');
            if (info.type === 'overview') renderOverviewBody(body);
            else if (info.type === 'line') renderLineBody(body);
            else if (info.type === 'split') renderSplitBody(body);
            else renderYouBody(body);
            card.appendChild(body);

            errNode = el('p', 'gw-err');
            errNode.setAttribute('role', 'alert');
            card.appendChild(errNode);

            var wf = el('div', 'gw-wf');
            buildFooter(wf, info.type, index === cards.length - 1);
            card.appendChild(wf);

            root.appendChild(card);
            if (shouldFocus) focusEl(card);
        }

        function go(n) {
            var max = cards.length - 1;
            if (n < 0) n = 0;
            if (n > max) n = max;
            if (n === index) return;
            index = n;
            render(true);
        }

        function onKey(e) {
            if (closed) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                doClose();
                return;
            }
            if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.altKey && !e.ctrlKey && !e.metaKey) {
                e.preventDefault();
                go(index + (e.key === 'ArrowRight' ? 1 : -1));
                return;
            }
            if (e.key === 'Tab') {
                var nodes = root.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])');
                var list = [];
                for (var i = 0; i < nodes.length; i++) {
                    if (nodes[i].getClientRects().length) list.push(nodes[i]);
                }
                if (!list.length) { e.preventDefault(); focusEl(root.querySelector('.gw-card')); return; }
                var first = list[0], last = list[list.length - 1];
                var active = document.activeElement;
                var insideIndex = list.indexOf(active);
                if (e.shiftKey) {
                    if (insideIndex <= 0) { e.preventDefault(); focusEl(last); }
                } else if (insideIndex === -1 || active === last) {
                    e.preventDefault();
                    focusEl(first);
                }
            }
        }

        root.addEventListener('click', function (e) {
            if (e.target.closest && e.target.closest('button, a, input, textarea, select')) return;
            var card = root.querySelector('.gw-card');
            if (!card || !card.contains(e.target)) return;
            var r = card.getBoundingClientRect();
            go(index + (e.clientX - r.left < r.width * 0.3 ? -1 : 1));
        });

        document.body.appendChild(root);
        document.addEventListener('keydown', onKey, false);
        render(true);

        var api = {
            update: function (patch) {
                if (closed) return;
                patch = patch || {};
                var before = signature();
                if (Object.prototype.hasOwnProperty.call(patch, 'recap')) data.recap = patch.recap || null;
                if (Object.prototype.hasOwnProperty.call(patch, 'pending')) data.pending = !!patch.pending;
                if (Object.prototype.hasOwnProperty.call(patch, 'missed')) data.missed = Array.isArray(patch.missed) ? patch.missed.slice() : [];
                if (signature() !== before) refresh();
            },
            close: function () { doClose(); }
        };
        current = api;
        return api;
    }

    // ---------------------------------------------------------------- Canvas helpers
    function cssVar(name, fallback) {
        try {
            var v = getComputedStyle(document.body).getPropertyValue(name).trim();
            return v || fallback;
        } catch (e) { return fallback; }
    }

    function getPalette() {
        var dark = document.body.classList.contains('dark-mode');
        return {
            dark: dark,
            primary: cssVar('--primary', '#7C3AED'),
            primaryLight: cssVar('--primary-light', '#A78BFA'),
            primaryDark: cssVar('--primary-dark', '#5B21B6'),
            surface: cssVar('--ds-surface', dark ? '#1F1A2E' : '#ffffff'),
            ink: cssVar('--ds-ink', dark ? '#EDE9F7' : '#1F2937'),
            accent: cssVar('--ds-accent-ink', dark ? '#A78BFA' : '#7C3AED'),
            stageRaised: dark ? '#2f2749' : cssVar('--ds-stage-raised', '#EDE9FE')
        };
    }

    // Same shapes as the avatar classes in group-study.css / the mockup.
    function shapeStyle(shape, p) {
        var pInk = p.dark ? '#EDE9F7' : '#1F2937';
        var pInkT = p.dark ? '#1F2937' : '#ffffff';
        switch (shape) {
            case 1: return { bg: pInk, fg: pInkT, r: [0.5, 0.5, 0.22, 0.22] };
            case 2: return { bg: '#DDD6FE', fg: p.primaryDark, r: [0.5, 0.16, 0.5, 0.16] };
            case 3: return { bg: p.surface, fg: p.accent, r: [0.28, 0.28, 0.28, 0.28], ring: p.primary };
            case 4: return { bg: p.primaryLight, fg: '#1F2937', r: [0.22, 0.22, 0.5, 0.5] };
            case 5: return { bg: p.primaryDark, fg: '#ffffff', r: [0.16, 0.5, 0.16, 0.5] };
            case 6: return { bg: pInk, fg: pInkT, r: [0.22, 0.22, 0.22, 0.22] };
            default: return { bg: p.primary, fg: '#ffffff', r: [0.5, 0.5, 0.5, 0.5] };
        }
    }

    function quadLength(x0, y0, x1, y1, x2, y2) {
        var len = 0, px = x0, py = y0;
        for (var i = 1; i <= 100; i++) {
            var t = i / 100, u = 1 - t;
            var x = u * u * x0 + 2 * u * t * x1 + t * t * x2;
            var y = u * u * y0 + 2 * u * t * y1 + t * t * y2;
            len += Math.sqrt((x - px) * (x - px) + (y - py) * (y - py));
            px = x; py = y;
        }
        return len;
    }

    function roundedPath(ctx, x, y, w, h, radii) {
        var tl = radii[0], tr = radii[1], br = radii[2], bl = radii[3];
        if (tl >= w / 2 && tr >= w / 2 && br >= w / 2 && bl >= w / 2) {
            ctx.beginPath();
            ctx.arc(x + w / 2, y + h / 2, Math.min(w, h) / 2, 0, Math.PI * 2);
            return;
        }
        ctx.beginPath();
        ctx.moveTo(x + tl, y);
        ctx.lineTo(x + w - tr, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + tr);
        ctx.lineTo(x + w, y + h - br);
        ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
        ctx.lineTo(x + bl, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - bl);
        ctx.lineTo(x, y + tl);
        ctx.quadraticCurveTo(x, y, x + tl, y);
        ctx.closePath();
    }

    function drawAvatar(ctx, cx, cy, size, person, p) {
        var st = shapeStyle(shapeOf(person, 1), p);
        var x = cx - size / 2, y = cy - size / 2;
        var radii = st.r.map(function (v) { return Math.min(size / 2, v * size); });
        roundedPath(ctx, x, y, size, size, radii);
        ctx.fillStyle = st.bg;
        ctx.fill();
        if (st.ring) {
            ctx.save();
            ctx.lineWidth = Math.max(4, Math.round(size * 0.058));
            ctx.strokeStyle = st.ring;
            roundedPath(ctx, x, y, size, size, radii);
            ctx.stroke();
            ctx.restore();
        }
        ctx.fillStyle = st.fg;
        ctx.font = '700 ' + Math.round(size * 0.42) + 'px ' + DISPLAY;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(initialOf(person), cx, cy + size * 0.02);
    }

    function drawMoreBadge(ctx, cx, cy, size, label, p) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
        ctx.fillStyle = p.surface;
        ctx.fill();
        ctx.globalAlpha = 0.25;
        ctx.lineWidth = Math.max(3, Math.round(size * 0.035));
        ctx.strokeStyle = p.ink;
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = p.accent;
        ctx.font = '700 ' + Math.round(size * 0.32) + 'px ' + DISPLAY;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, cx, cy + size * 0.02);
    }

    function wrapLines(ctx, text, maxWidth) {
        var words = textVal(text).replace(/\s+/g, ' ').trim().split(' ');
        if (!words.length || (words.length === 1 && !words[0])) return [];
        var lines = [];
        var line = '';
        function flush() { if (line) { lines.push(line); line = ''; } }
        words.forEach(function (w) {
            var test = line ? line + ' ' + w : w;
            if (ctx.measureText(test).width <= maxWidth) { line = test; return; }
            if (line) flush();
            if (ctx.measureText(w).width <= maxWidth) { line = w; return; }
            var chunk = '';
            for (var i = 0; i < w.length; i++) {
                var c = w.charAt(i);
                if (chunk && ctx.measureText(chunk + c).width > maxWidth) { lines.push(chunk); chunk = c; }
                else chunk += c;
            }
            line = chunk;
        });
        flush();
        return lines;
    }

    function measureLayout(ctx, text, size, weight, family, lineHeight, maxWidth) {
        ctx.font = weight + ' ' + size + 'px ' + family;
        var lines = wrapLines(ctx, text, maxWidth);
        return { size: size, lines: lines, height: Math.max(1, lines.length) * size * lineHeight };
    }

    // Largest size whose wrapped lines fit the box, so nothing is cut off.
    function fitText(ctx, text, o) {
        var minSize = o.minSize || 20, maxSize = o.maxSize || 100;
        var lineHeight = o.lineHeight || 1.2, weight = o.weight || 700, family = o.family || BODY;
        var best = null, lo = minSize, hi = maxSize;
        while (lo <= hi) {
            var mid = Math.floor((lo + hi) / 2);
            var lay = measureLayout(ctx, text, mid, weight, family, lineHeight, o.maxWidth);
            if (lay.height <= o.maxHeight) { best = lay; lo = mid + 1; }
            else hi = mid - 1;
        }
        // If even the preferred minimum is too tall, keep stepping down so
        // the picture never clips a very long word or question.
        if (!best) {
            for (var s = minSize - 2; s >= 8; s -= 2) {
                var small = measureLayout(ctx, text, s, weight, family, lineHeight, o.maxWidth);
                if (small.height <= o.maxHeight) { best = small; break; }
            }
        }
        if (!best) best = measureLayout(ctx, text, 8, weight, family, lineHeight, o.maxWidth);
        best.weight = weight;
        best.family = family;
        best.lineHeight = lineHeight;
        return best;
    }

    function drawLayout(ctx, layout, x, y, color) {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = color;
        ctx.font = layout.weight + ' ' + layout.size + 'px ' + layout.family;
        var step = layout.size * layout.lineHeight;
        for (var i = 0; i < layout.lines.length; i++) ctx.fillText(layout.lines[i], x, y + i * step);
        return layout.lines.length * step;
    }

    function drawBrand(ctx, color) {
        var s = 1.55;
        var x = PAD;
        var top = H - 174;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 5.2 * s;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x + 6 * s, top + 30 * s);
        ctx.bezierCurveTo(x + 6 * s, top + 19 * s, x + 13 * s, top + 11 * s, x + 20 * s, top + 11 * s);
        ctx.bezierCurveTo(x + 27 * s, top + 11 * s, x + 34 * s, top + 19 * s, x + 34 * s, top + 30 * s);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x + 20 * s, top + 4.5 * s, 4 * s, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        ctx.fillStyle = color;
        ctx.font = '500 34px ' + BODY;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('tutormind.app', x + 40 * s + 18, top + 19 * s);
    }

    function drawClickedSticker(ctx, x, cy, count, p) {
        var label = 'Clicked ' + count;
        ctx.font = '700 38px ' + DISPLAY;
        var textW = ctx.measureText(label).width;
        var iconW = 42, gap = 16, padX = 32;
        var w = padX * 2 + iconW + gap + textW;
        var h = 84;
        ctx.save();
        ctx.translate(x + w / 2, cy);
        ctx.rotate(-4 * Math.PI / 180);
        ctx.save();
        ctx.shadowColor = 'rgba(31, 41, 55, 0.32)';
        ctx.shadowBlur = 16;
        ctx.shadowOffsetY = 5;
        roundedPath(ctx, -w / 2 - 8, -h / 2 - 8, w + 16, h + 16, [26, 26, 26, 26]);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.restore();
        roundedPath(ctx, -w / 2, -h / 2, w, h, [20, 20, 20, 20]);
        ctx.fillStyle = '#F59E0B';
        ctx.fill();
        var ix = -w / 2 + padX + iconW / 2, iy = 0;
        ctx.strokeStyle = '#1F2937';
        ctx.lineWidth = 5.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (var i = 0; i < 8; i++) {
            var a = i * Math.PI / 4;
            ctx.moveTo(ix + Math.cos(a) * 9, iy + Math.sin(a) * 9);
            ctx.lineTo(ix + Math.cos(a) * 20, iy + Math.sin(a) * 20);
        }
        ctx.stroke();
        ctx.fillStyle = '#1F2937';
        ctx.font = '700 38px ' + DISPLAY;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, -w / 2 + padX + iconW + gap, 1);
        ctx.restore();
    }

    // ---------------------------------------------------------------- Draw one card
    function drawCard(ctx, slot, data) {
        var p = getPalette();
        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = slot === 0 ? p.stageRaised : slot === 1 ? '#7C3AED' : '#F59E0B';
        ctx.fillRect(0, 0, W, H);

        if (slot === 0) drawPictureOverview(ctx, data, p);
        else if (slot === 1) drawPictureLine(ctx, data, p);
        else if (slot === 2) drawPictureSplit(ctx, data, p);
    }

    function drawPictureOverview(ctx, data, p) {
        var fg = p.ink;
        var nums = wrapNumbers(data.wrap, data.people);
        var heading = overviewHeading(data.topic, nums.minutes);
        var sentence = sentenceFor(nums);
        var scale = CW / 340;
        var archH = 150 * scale;
        var hLayout = fitText(ctx, heading, { maxSize: 112, minSize: 44, weight: 700, family: DISPLAY, maxWidth: CW, maxHeight: 520, lineHeight: 1.04 });
        var sLayout = fitText(ctx, sentence, { maxSize: 46, minSize: 28, weight: 400, family: BODY, maxWidth: CW, maxHeight: 300, lineHeight: 1.42 });
        var gap1 = 120, gap2 = 46;
        var total = archH + gap1 + hLayout.height + gap2 + sLayout.height;
        var top = Math.max(120, 120 + (1600 - total) / 2);

        ctx.save();
        ctx.strokeStyle = p.primary;
        ctx.lineWidth = 16 * scale;
        // Canvas has no pathLength, so the five stones are cut from the real length
        var archLen = quadLength(14, 142, 170, -22, 326, 142) * scale;
        ctx.setLineDash([archLen * 0.18, archLen * 0.025]);
        ctx.beginPath();
        ctx.moveTo(PAD + 14 * scale, top + 142 * scale);
        ctx.quadraticCurveTo(PAD + 170 * scale, top - 22 * scale, PAD + 326 * scale, top + 142 * scale);
        ctx.stroke();
        ctx.restore();

        var ppl = data.people || [];
        var overflow = ppl.length > 7;
        var shown = overflow ? ppl.slice(0, 6) : ppl.slice();
        var extra = overflow ? ppl.length - shown.length : 0;
        var slots = shown.length + (extra > 0 ? 1 : 0);
        var faceSize = 112;
        for (var k = 0; k < slots; k++) {
            var t = slots > 1 ? 0.12 + 0.76 * k / (slots - 1) : 0.5;
            var leftPct = 4 + 92 * t;
            var topPct = 37 + 100 * Math.pow(2 * t - 1, 2) * 0.52;
            var cx = PAD + (leftPct / 100) * CW;
            var cy = top + (topPct / 100) * archH - faceSize / 2;
            if (k < shown.length) drawAvatar(ctx, cx, cy, faceSize, shown[k], p);
            else drawMoreBadge(ctx, cx, cy, faceSize, '+' + extra, p);
        }

        var y = top + archH + gap1;
        drawLayout(ctx, hLayout, PAD, y, fg);
        y += hLayout.height + gap2;
        drawLayout(ctx, sLayout, PAD, y, fg);
        drawBrand(ctx, fg);
    }

    function drawPictureLine(ctx, data, p) {
        var fg = '#ffffff';
        var line = (data.wrap && data.wrap.line) || {};
        var quote = textVal(line.text).trim();
        var person = personFor(data.people, line.user_id);
        var kLayout = measureLayout(ctx, 'What made it click', 44, 400, BODY, 1.2, CW);
        kLayout.weight = 400; kLayout.family = BODY; kLayout.lineHeight = 1.2;
        var qLayout = fitText(ctx, quote, { maxSize: 152, minSize: 56, weight: 700, family: DISPLAY, maxWidth: CW, maxHeight: 850, lineHeight: 0.98 });
        var gapK = 46, gapBy = 56, rowH = 108;
        var total = kLayout.height + gapK + qLayout.height + gapBy + rowH;
        var top = Math.max(120, 120 + (1600 - total) / 2);

        drawLayout(ctx, kLayout, PAD, top, fg);
        var y = top + kLayout.height + gapK;
        drawLayout(ctx, qLayout, PAD, y, fg);
        y += qLayout.height + gapBy;
        var rowCy = y + rowH / 2;
        drawAvatar(ctx, PAD + 54, rowCy, 108, person, p);
        drawClickedSticker(ctx, PAD + 108 + 40, rowCy, Math.max(1, intVal(line.clicked, 1)), p);
        drawBrand(ctx, fg);
    }

    function drawPictureSplit(ctx, data, p) {
        var fg = '#1F2937';
        var split = (data.wrap && data.wrap.split) || {};
        var opts = splitOptions(split);
        var hLayout = fitText(ctx, 'The one that split the room', { maxSize: 112, minSize: 50, weight: 700, family: DISPLAY, maxWidth: CW, maxHeight: 380, lineHeight: 1.04 });
        var qLayout = fitText(ctx, textVal(split.question).trim(), { maxSize: 48, minSize: 30, weight: 400, family: BODY, maxWidth: CW, maxHeight: 280, lineHeight: 1.42 });
        var expText = textVal(split.explanation).trim();
        var eLayout = expText
            ? fitText(ctx, expText, { maxSize: 42, minSize: 26, weight: 400, family: BODY, maxWidth: CW, maxHeight: 300, lineHeight: 1.42 })
            : { lines: [], height: 0, size: 26, weight: 400, family: BODY, lineHeight: 1.42 };

        var gap = 18;
        var blockPad = 24;
        var countH = 112;
        var sumFlex = 0;
        opts.forEach(function (o) { sumFlex += Math.max(1, o.count); });
        var availW = CW - gap * (opts.length - 1);
        var widths = opts.map(function (o) {
            return availW * Math.max(1, o.count) / (sumFlex || 1);
        });
        // Mirror the screen's readable minimum for a small third option.
        var minCol = opts.length >= 3 ? 220 : 0;
        var fixed = [];
        for (var passW = 0; passW < opts.length; passW++) {
            var short = -1;
            for (var wi = 0; wi < widths.length; wi++) {
                if (!fixed[wi] && widths[wi] < minCol) { short = wi; break; }
            }
            if (short < 0) break;
            fixed[short] = true;
            widths[short] = minCol;
            var freeW = availW, freeSum = 0;
            for (var wj = 0; wj < widths.length; wj++) {
                if (fixed[wj]) freeW -= widths[wj];
                else freeSum += Math.max(1, opts[wj].count);
            }
            for (var wk = 0; wk < widths.length; wk++) {
                if (!fixed[wk]) widths[wk] = freeSum ? freeW * Math.max(1, opts[wk].count) / freeSum : freeW / widths.length;
            }
        }
        var blockH = 330;
        var blockLayouts = [];
        for (var pass = 0; pass < 4; pass++) {
            var maxLabelH = Math.max(60, blockH - blockPad * 2 - countH - 12);
            var grew = false;
            blockLayouts = opts.map(function (o, i) {
                var innerW = Math.max(40, widths[i] - blockPad * 2);
                var lLayout = fitText(ctx, o.text, { maxSize: 34, minSize: 17, weight: 500, family: BODY, maxWidth: innerW, maxHeight: maxLabelH, lineHeight: 1.25 });
                var needed = blockPad * 2 + countH + 12 + lLayout.height;
                if (needed > blockH) { blockH = needed; grew = true; }
                return { lLayout: lLayout };
            });
            if (!grew) break;
        }

        var gapHQ = 40, gapQB = 42, gapBE = 46;
        var total = hLayout.height + gapHQ + qLayout.height + gapQB + blockH + (eLayout.lines.length ? gapBE + eLayout.height : 0);
        var top = Math.max(120, 120 + (1600 - total) / 2);
        var y = top;
        drawLayout(ctx, hLayout, PAD, y, fg);
        y += hLayout.height + gapHQ;
        drawLayout(ctx, qLayout, PAD, y, fg);
        y += qLayout.height + gapQB;

        var x = PAD;
        for (var i = 0; i < opts.length; i++) {
            var o = opts[i], bw = widths[i], bl = blockLayouts[i];
            if (o.correct) {
                roundedPath(ctx, x, y, bw, blockH, [24, 24, 24, 24]);
                ctx.fillStyle = '#1F2937';
                ctx.fill();
            } else {
                ctx.save();
                ctx.lineWidth = 7;
                ctx.strokeStyle = '#1F2937';
                roundedPath(ctx, x + 3.5, y + 3.5, Math.max(1, bw - 7), Math.max(1, blockH - 7), [21, 21, 21, 21]);
                ctx.stroke();
                ctx.restore();
            }
            var blockFg = o.correct ? '#ffffff' : '#1F2937';
            var countText = String(o.count);
            ctx.font = '700 ' + countH + 'px ' + DISPLAY;
            var cw = ctx.measureText(countText).width;
            var cSize = cw > bw - blockPad * 2 ? Math.floor(countH * (bw - blockPad * 2) / cw) : countH;
            ctx.fillStyle = blockFg;
            ctx.font = '700 ' + cSize + 'px ' + DISPLAY;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.fillText(countText, x + blockPad, y + blockPad);
            drawLayout(ctx, bl.lLayout, x + blockPad, y + blockPad + countH + 12, blockFg);
            x += bw + gap;
        }
        y += blockH;
        if (eLayout.lines.length) {
            y += gapBE;
            drawLayout(ctx, eLayout, PAD, y, fg);
        }
        drawBrand(ctx, fg);
    }

    function prepareFonts() {
        if (!document.fonts) return Promise.resolve();
        var loads = [];
        try {
            loads.push(document.fonts.load('700 100px "Funnel Display"'));
            loads.push(document.fonts.load('400 32px "Outfit"'));
            loads.push(document.fonts.load('500 32px "Outfit"'));
            loads.push(document.fonts.load('600 32px "Outfit"'));
        } catch (e) {}
        return document.fonts.ready.then(function () {
            return Promise.all(loads).catch(function () {});
        }).catch(function () {});
    }

    function drawPicture(slot, data) {
        return prepareFonts().then(function () {
            var canvas = document.createElement('canvas');
            canvas.width = W;
            canvas.height = H;
            var ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('canvas unavailable');
            drawCard(ctx, slot, data);
            return new Promise(function (resolve, reject) {
                try {
                    canvas.toBlob(function (blob) {
                        if (blob) resolve(blob);
                        else reject(new Error('no image'));
                    }, 'image/png');
                } catch (e) { reject(e); }
            });
        });
    }

    function downloadBlob(blob, filename) {
        return new Promise(function (resolve, reject) {
            try {
                var url = URL.createObjectURL(blob);
                var a = document.createElement('a');
                a.href = url;
                a.download = filename;
                a.rel = 'noopener';
                a.style.position = 'fixed';
                a.style.left = '-9999px';
                document.body.appendChild(a);
                a.click();
                setTimeout(function () {
                    if (a.parentNode) a.parentNode.removeChild(a);
                    URL.revokeObjectURL(url);
                }, 1500);
                resolve();
            } catch (e) { reject(e); }
        });
    }

    function shareOrDownload(blob, topic) {
        var filename = 'tutormind-' + topicSlug(topic) + '.png';
        var file = null;
        try { file = new File([blob], filename, { type: 'image/png' }); } catch (e) {}
        if (file && navigator.share && navigator.canShare) {
            var can = false;
            try { can = navigator.canShare({ files: [file] }); } catch (e) { can = false; }
            if (can) {
                try {
                    var p = navigator.share({ files: [file] });
                    return Promise.resolve(p).catch(function (err) {
                        if (err && err.name === 'AbortError') return;
                        return downloadBlob(blob, filename);
                    });
                } catch (err) {
                    return downloadBlob(blob, filename);
                }
            }
        }
        return downloadBlob(blob, filename);
    }

    window.GsWrap = { open: open };
})();
