/**
 * Group study: room controller (group_study.php, api/group_study.php).
 *
 * A study chat room: everyone can talk, one person teaches at a time, and Q
 * (the AI facilitator) replies to the teacher, to whoever it called on, and
 * to @Q mentions. The server decides when Q speaks and who it calls on; this
 * file renders the room and keeps it in sync.
 *
 * The room stands on the logo's bridge: whoever teaches has the top seat, and
 * every huddle round the room settles lays a stone in the arch below them.
 * A round takes over the middle of the screen; the chat waits underneath.
 *
 * No WebSockets (see migration 015): polls every 3s while the tab is
 * visible, backs off on errors, and pauses when hidden. Because of that,
 * everything here patches nodes instead of rebuilding them, so faces glide,
 * a pick survives the next poll and the keyboard focus stays put.
 * Identity is by user id from the poll ("me"), never by display name.
 */
(function () {
    'use strict';

    var API = 'api/group_study.php';
    var POLL_MS = 3000;
    var ROOM_KEY = 'tm-group-room';
    var MAX_SEATS = 7;
    var NARROW = 680; // same breakpoint as group-study.css

    var state = {
        sessionId: null,
        lastId: 0,
        room: null,          // last poll response
        timer: null,
        fails: 0,
        pollSeq: 0,          // polls can overlap: an older answer never repaints over a newer one
        shownSeq: 0,
        sending: false,
        writing: false,      // a huddle round question is being written
        typingPingAt: 0,
        pickers: [],         // hand-off pickers, re-evaluated every poll
        sendError: '',
        view: null,          // the round on screen { id, phase: open | fly | settled | again }, null = the chat
        openSeen: null,      // the open round that already took the screen once
        busy: false,         // locking in or revealing
        unread: 0,
        flyTimer: null,
        picks: {},           // round id -> option picked but not locked in yet
        sures: {},           // round id -> how sure, until it's locked in
        laid: null,          // stones drawn so far, counted over all bridges
        landing: false,      // a new stone is dropping in
        whole: false,        // the bridge was just finished: show it full for a moment
        landTimer: null,
        choosing: false,     // the bridge is picking who teaches next
        myNote: undefined,   // my note while the server hasn't confirmed it
        tray: null,          // message whose sticker tray is open
        slap: '',            // the sticker I just added
        focusEndsAt: 0,      // local clock time the shared focus timer runs out
        focusTick: null,
        timerAskAt: 0,       // last time this client asked the server to fire the timer
        recapFor: null,      // room id whose recap is loaded (or loading)
        recapTimer: null,
        wrapAuto: false,     // the room ended while I was in it: the ending opens by itself
        wrapData: null,
        wrapOpen: null
    };

    var $ = function (id) { return document.getElementById(id); };
    var els = {
        lobby: $('gsLobby'), room: $('gsRoom'),
        lobbyError: $('gsLobbyError'), rejoin: $('gsRejoin'), rejoinList: $('gsRejoinList'),
        history: $('gsHistory'), historyList: $('gsHistoryList'),
        createForm: $('gsCreateForm'), topicInput: $('gsTopicInput'), createBtn: $('gsCreateBtn'),
        joinForm: $('gsJoinForm'),
        codeInput: $('gsJoinCodeInput'), joinBtn: $('gsJoinBtn'),
        topic: $('gsTopic'), subWide: $('gsSubWide'), subNarrow: $('gsSubNarrow'),
        leaveBtn: $('gsLeaveBtn'), roundBtn: $('gsRoundBtn'), moreBtn: $('gsMoreBtn'),
        focus: $('gsFocus'), focusTime: $('gsFocusTime'), focusStop: $('gsFocusStop'),
        bridge: $('gsBridge'), choose: $('gsChoose'), chooseNo: $('gsChooseNo'),
        endConfirm: $('gsEndConfirm'), endYes: $('gsEndYes'), endNo: $('gsEndNo'),
        chat: $('gsChat'), transcript: $('gsTranscript'), log: $('gsLog'),
        live: $('gsLive'), liveText: $('gsLiveText'), liveBtn: $('gsLiveBtn'),
        status: $('gsStatus'), cmp: $('gsCmp'), asked: $('gsAsked'),
        composer: $('gsComposer'), input: $('gsInput'), sendBtn: $('gsSendBtn'), micBtn: $('gsMicBtn'),
        hint: $('gsHint'), ended: $('gsEnded'), seeEnding: $('gsSeeEnding'), backToLobby: $('gsBackToLobby'),
        wait: $('gsWait'), inviteCode: $('gsInviteCode'), copyCode: $('gsCopyCode'), copyLink: $('gsCopyLink'),
        roundView: $('gsRoundView'), menu: $('gsMenu'), pop: $('gsPop'), people: $('gsPeoplePop'), say: $('gsSay')
    };

    // ---------------------------------------------------------------- Words and marks
    // What the room calls a round. The server's GS_ROUND_NAME (Q's lines) matches.
    var ROUND_NAME = 'Huddle round';
    var LETTERS = ['A', 'B', 'C', 'D'];
    // The only place the app speaks slang: these are the student's words, not ours.
    // The server stores the keys (GS_NOTES).
    var NOTES = [['locked', 'locked in'], ['gotit', 'got it now'], ['lost', 'lost ngl'], ['cooked', 'cooked'], ['brb', 'brb']];
    var NOTE_TEXT = {};
    NOTES.forEach(function (n) { NOTE_TEXT[n[0]] = n[1]; });
    // Stickers are feedback on a message, never a score for the person
    var STICKERS = [
        { kind: 'clicked', label: 'Clicked', icon: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6.3 6.3l2.8 2.8M14.9 14.9l2.8 2.8M6.3 17.7l2.8-2.8M14.9 9.1l2.8-2.8"/>' },
        { kind: 'wait', label: 'Wait what', icon: '<path d="M8.5 9a3.6 3.6 0 1 1 5 3.4c-1 .5-1.5 1.2-1.5 2.2v.6M12 19.5h.01"/>' },
        { kind: 'same', label: 'Same', icon: '<path d="M3 17a9 9 0 0 1 18 0M8 17a4 4 0 0 1 8 0"/>' },
        { kind: 'cheer', label: 'You got this', icon: '<path d="M5 20C5 13 8 9.5 12 9.5s7 3.5 7 10.5M12 4.5h.01"/>' }
    ];
    var SURE = ['Guessing', 'Pretty sure', 'Betting lunch'];
    // Said back to you alone after the reveal: [you were right, you weren't]
    var SURE_SAYS = [
        ['It was a guess, and it landed. Check you can say why.', 'You said you were guessing. Now you don’t have to.'],
        ['You were pretty sure, and you were right.', 'Pretty sure, but not this time.'],
        ['You bet lunch and you get to keep it.', 'There goes your lunch. You’ll remember this one, though.']
    ];
    var ICON = {
        lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
        check: '<path d="M4 13l5 5L20 6"/>',
        pass: '<path d="M4 12h15M13 6l6 6-6 6"/>',
        end: '<rect x="5" y="5" width="14" height="14" rx="3"/>',
        people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 5a3.5 3.5 0 0 1 0 6.6M18 14.2a6.5 6.5 0 0 1 3.5 5.8"/>',
        stick: '<path d="M20 12.5V7a3 3 0 0 0-3-3H7a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h5.5zM12.5 20v-4.5a3 3 0 0 1 3-3H20"/>'
    };
    var Q_MARK = '<svg viewBox="0 0 40 36" aria-hidden="true"><path d="M6 31C6 20 13 12 20 12s14 8 14 19" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"/><circle cx="20" cy="6" r="4.2" fill="var(--cta)"/></svg>';
    function icon(paths, cls) {
        return '<svg class="' + (cls || 'gs-ico') + '" viewBox="0 0 24 24" aria-hidden="true">' + paths + '</svg>';
    }
    function reducedMotion() { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }

    // ---------------------------------------------------------------- API
    function api(action, data) {
        return fetch(API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
            body: JSON.stringify(Object.assign({ action: action }, data || {}))
        }).then(function (r) {
            return r.json().catch(function () { throw new Error('bad response'); }).then(function (j) {
                j.httpStatus = r.status;
                return j;
            });
        });
    }

    function firstName(name) { return String(name || '').trim().split(/\s+/)[0]; }
    function storage(fn) { try { return fn(); } catch (e) { return null; } }

    // ---------------------------------------------------------------- Lobby
    function lobbyError(msg) {
        els.lobbyError.querySelector('span').textContent = msg || '';
        els.lobbyError.hidden = !msg;
    }

    els.createForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var topic = els.topicInput.value.trim();
        if (!topic) { lobbyError('Give the room a topic first.'); els.topicInput.focus(); return; }
        lobbyError('');
        els.createBtn.disabled = true;
        api('create', { topic: topic }).then(function (res) {
            els.createBtn.disabled = false;
            if (!res.success) { lobbyError(res.error || 'Could not open a room.'); return; }
            enterRoom(res.session_id);
        }).catch(function () {
            els.createBtn.disabled = false;
            lobbyError('Couldn’t reach TutorMind. Check your connection and try again.');
        });
    });

    els.codeInput.addEventListener('input', function () {
        els.codeInput.value = els.codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    });
    els.joinForm.addEventListener('submit', function (e) {
        e.preventDefault();
        joinByCode(els.codeInput.value.trim());
    });

    function joinByCode(code) {
        if (!/^[A-Z0-9]{6}$/.test(code)) { lobbyError('Join codes are 6 letters and numbers.'); return; }
        lobbyError('');
        els.joinBtn.disabled = true;
        api('join', { join_code: code }).then(function (res) {
            els.joinBtn.disabled = false;
            if (!res.success) { lobbyError(res.error || 'Could not join that room.'); return; }
            enterRoom(res.session_id);
        }).catch(function () {
            els.joinBtn.disabled = false;
            lobbyError('Couldn’t reach TutorMind. Check your connection and try again.');
        });
    }

    function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }

    // "Here now" only counts other people: you're on the lobby, not in the room
    function roomStatus(r) {
        var others = r.members.filter(function (m) { return !m.me; });
        var here = others.filter(function (m) { return m.online; }).length;
        if (here) return { live: true, text: here === 1 ? '1 here now' : here + ' here now' };
        if (r.status === 'waiting' && others.length === 0) return { live: false, text: 'Waiting for people' };
        var min = Math.round(r.idle_seconds / 60);
        if (min < 1) return { live: false, text: 'Active just now' };
        if (min < 60) return { live: false, text: 'Quiet for ' + min + ' min' };
        var h = Math.round(min / 60);
        return { live: false, text: 'Quiet for ' + h + (h === 1 ? ' hour' : ' hours') };
    }

    function roomCard(r) {
        var li = el('li', 'gs-roomcard');
        var st = roomStatus(r);

        var top = el('div', 'gs-roomcard__top');
        top.appendChild(el('span', 'gs-roomcard__status' + (st.live ? ' is-live' : ''), st.text));
        var n = r.members.length;
        top.appendChild(el('span', 'gs-roomcard__count', n === 1 ? '1 person' : n + ' people'));
        li.appendChild(top);

        li.appendChild(el('h3', 'gs-roomcard__topic', r.topic));
        li.appendChild(el('p', 'gs-roomcard__meta', (r.is_host ? 'Your room' : 'Joined') + ' · code ' + r.join_code));

        var foot = el('div', 'gs-roomcard__foot');
        var stack = el('span', 'gs-stack');
        stack.setAttribute('aria-label', r.members.map(function (m) { return m.me ? 'you' : m.name; }).join(', '));
        r.members.slice(0, 4).forEach(function (m, i) {
            var a = el('span', 'gs-avatar gs-stack__item' + (m.online && !m.me ? ' is-here' : ''), (m.name || '?').charAt(0).toUpperCase());
            a.setAttribute('aria-hidden', 'true');
            a.style.zIndex = String(5 - i); // earlier on top, so each presence dot isn't covered by the next disc
            stack.appendChild(a);
        });
        if (n > 4) {
            var more = el('span', 'gs-avatar gs-stack__item gs-stack__more', '+' + (n - 4));
            more.setAttribute('aria-hidden', 'true');
            stack.appendChild(more);
        }
        foot.appendChild(stack);

        var btn = el('button', 'ds-btn ds-btn--tertiary ds-btn--sm', r.i_left ? 'Rejoin' : 'Continue');
        btn.type = 'button';
        btn.setAttribute('aria-label', (r.i_left ? 'Rejoin ' : 'Continue ') + r.topic);
        btn.insertAdjacentHTML('beforeend', ' <svg class="ds-i ds-i-arrow" aria-hidden="true"><use href="#i-arrow"/></svg>');
        btn.addEventListener('click', function () {
            btn.disabled = true;
            api('open', { session_id: r.session_id }).then(function (res2) {
                if (res2.success) enterRoom(r.session_id);
                else { btn.disabled = false; lobbyError(res2.error); loadRejoin(); }
            }).catch(function () {
                btn.disabled = false;
                lobbyError('Couldn’t reach TutorMind. Check your connection and try again.');
            });
        });
        foot.appendChild(btn);
        li.appendChild(foot);
        return li;
    }

    // Server sends "seconds ago" (PHP/MySQL clocks disagree on timezone); the browser dates it
    function endedWhen(secondsAgo) {
        var then = new Date(Date.now() - secondsAgo * 1000);
        var today = new Date(); today.setHours(0, 0, 0, 0);
        var days = Math.round((today - new Date(then.getFullYear(), then.getMonth(), then.getDate())) / 864e5);
        if (days <= 0) return 'Today';
        if (days === 1) return 'Yesterday';
        if (days < 7) return days + ' days ago';
        return then.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    }

    function loadHistory() {
        api('history').then(function (res) {
            var rooms = (res.success && res.rooms) || [];
            els.historyList.innerHTML = '';
            rooms.forEach(function (r) {
                var li = el('li', 'gs-history__item');
                var text = el('div', 'gs-history__text');
                text.appendChild(el('span', 'gs-history__topic', r.topic));
                text.appendChild(el('span', 'gs-history__meta', endedWhen(r.ended_seconds_ago) + ' · '
                    + (r.people === 1 ? '1 person' : r.people + ' people') + ' · '
                    + (r.said === 1 ? '1 message' : r.said + ' messages')));
                li.appendChild(text);
                var btn = el('button', 'ds-btn ds-btn--tertiary ds-btn--sm', 'Read back');
                btn.type = 'button';
                btn.setAttribute('aria-label', 'Read back ' + r.topic);
                btn.addEventListener('click', function () { enterRoom(r.session_id); });
                li.appendChild(btn);
                els.historyList.appendChild(li);
            });
            els.history.hidden = rooms.length === 0;
        }).catch(function () {});
    }

    function loadRejoin() {
        loadHistory();
        api('mine').then(function (res) {
            var rooms = (res.success && res.rooms) || [];
            els.rejoinList.innerHTML = '';
            rooms.forEach(function (r) { els.rejoinList.appendChild(roomCard(r)); });
            els.rejoin.hidden = rooms.length === 0;
        }).catch(function () {});
    }

    // Keep the room cards current while the lobby is on screen
    // (a room can end or fill up while you're looking at it)
    setInterval(function () {
        if (!els.lobby.hidden && !document.hidden) loadRejoin();
    }, 20000);

    function showLobby(message) {
        stopPolling();
        stopVoice();
        stopFocusTick();
        resetRoom();
        state.sessionId = null;
        storage(function () { sessionStorage.removeItem(ROOM_KEY); });
        els.room.hidden = true;
        els.lobby.hidden = false;
        document.title = 'Group study — TutorMind';
        els.topicInput.value = '';
        els.codeInput.value = '';
        lobbyError(message || '');
        loadRejoin();
    }

    // ---------------------------------------------------------------- Room
    // Everything one room leaves behind, so the next one starts clean
    function resetRoom() {
        clearTimeout(state.recapTimer);
        clearTimeout(state.landTimer);
        stopFlight();
        if (state.wrapOpen) { var w = state.wrapOpen; state.wrapOpen = null; w.close(); }
        Object.assign(state, {
            lastId: 0, more: false, room: null, pickers: [], sendError: '', view: null, openSeen: null,
            busy: false, writing: false, unread: 0, picks: {}, sures: {}, laid: null, landing: false, whole: false,
            choosing: false, myNote: undefined, tray: null, slap: '', focusEndsAt: 0, recapFor: null,
            wrapAuto: false, wrapData: null, shownSeq: state.pollSeq
        });
        els.log.innerHTML = '';
        els.bridge.innerHTML = '';
        els.roundView.innerHTML = '';
        els.roundView.dataset.sig = '';
        els.say.textContent = '';
        els.endConfirm.hidden = true;
        els.seeEnding.hidden = true;
        closeLayers();
    }

    function enterRoom(sessionId) {
        resetRoom();
        state.sessionId = sessionId;
        storage(function () { sessionStorage.setItem(ROOM_KEY, String(sessionId)); });
        els.input.value = '';
        autosize();
        els.lobby.hidden = true;
        els.room.hidden = false;
        startPolling();
    }

    function startPolling() {
        stopPolling();
        state.fails = 0;
        poll();
    }
    function stopPolling() {
        clearTimeout(state.timer);
        state.timer = null;
    }
    function schedule() {
        clearTimeout(state.timer);
        if (!state.sessionId || document.hidden) return;
        // An ended room stops polling once its whole transcript is in (poll pages 200 at a time)
        if (state.room && state.room.status === 'completed' && !state.more) return;
        var delay = state.more ? 0 : state.fails ? Math.min(30000, POLL_MS * Math.pow(2, state.fails)) : POLL_MS;
        state.timer = setTimeout(poll, delay);
    }

    function poll() {
        var sid = state.sessionId;
        if (!sid) return;
        var seq = ++state.pollSeq;
        api('poll', { session_id: sid, since_id: state.lastId }).then(function (res) {
            if (sid !== state.sessionId || seq <= state.shownSeq) return;
            if (!res.success) {
                if ([403, 404, 410].indexOf(res.httpStatus) !== -1) { showLobby(res.error); return; }
                throw new Error(res.error);
            }
            state.shownSeq = seq;
            state.fails = 0;
            state.more = (res.messages || []).length >= 200;
            render(res);
        }).catch(function (err) {
            if (sid !== state.sessionId) return;
            if (window.console && err && err.name !== 'TypeError' && err.message !== 'bad response') console.warn(err);
            state.fails++;
            renderStatus();
        }).then(function () { if (sid === state.sessionId) schedule(); });
    }
    function pollNow(sid) {
        if (sid && state.sessionId !== sid) return;
        stopPolling();
        poll();
    }
    // I changed something on screen before the server knows: polls already on their
    // way still carry the old value, so let them pass by
    function ignoreOlderPolls() { state.shownSeq = state.pollSeq; }

    document.addEventListener('visibilitychange', function () {
        if (!document.hidden && state.sessionId) pollNow();
    });

    // Who's who in this poll
    function roomInfo(res) {
        var people = res.participants || [];
        var byId = {};
        people.forEach(function (p, i) {
            // Same shape for the same person on every screen; you're always the purple disc
            p.shape = p.user_id === res.me ? 0 : (i % 6) + 1;
            byId[p.user_id] = p;
        });
        if (state.myNote !== undefined && byId[res.me]) byId[res.me].note = state.myNote;
        var active = res.status === 'active';
        var open = (res.rounds || []).filter(function (r) { return r.status === 'open'; })[0] || null;
        var teacher = byId[res.teacher_user_id];
        return {
            me: res.me, people: people, byId: byId, active: active, open: active ? open : null,
            waiting: res.status === 'waiting', ended: res.status === 'completed',
            teacher: active && teacher && !teacher.left ? teacher : null,
            isHost: res.me === res.host_user_id,
            mayPass: active && !open && (res.me === res.teacher_user_id || res.me === res.host_user_id)
        };
    }
    function roundById(res, id) { return (res.rounds || []).filter(function (r) { return r.id === id; })[0] || null; }
    function nameOf(info, uid) { return uid === info.me ? 'You' : info.byId[uid] ? firstName(info.byId[uid].display_name) : 'Someone'; }
    function roundKind(r) { return r.source === 'timer' ? 'Recall round' : ROUND_NAME; }
    function hereCount(info, r) {
        return Math.max(info.people.filter(function (p) { return !p.left && p.online; }).length, r.locked.length);
    }

    function render(res) {
        // Decide "stick to the bottom" before anything changes the layout
        var t = els.transcript;
        var wasAtBottom = els.chat.hidden || !els.log.childElementCount || t.scrollHeight - t.scrollTop - t.clientHeight < 80;
        var wasAskedMe = !els.asked.hidden;
        var first = !state.room;
        var wasActive = !first && state.room.status === 'active';
        state.room = res;
        var info = roomInfo(res);

        document.title = res.topic + ' — Group study';
        els.topic.textContent = res.topic;
        els.topic.title = res.topic;
        els.inviteCode.textContent = res.join_code;
        if (wasActive && info.ended) { state.wrapAuto = true; closeLayers(); }
        if (info.ended) state.view = state.view && state.view.phase === 'again' ? state.view : null;
        if (!info.mayPass) state.choosing = false;
        if (info.ended || !info.isHost) els.endConfirm.hidden = true;

        var sent = false;
        (res.messages || []).forEach(function (m) {
            if (!appendMessage(m, res, info)) return;
            if (m.type === 'student' && m.user_id === info.me) sent = true;
            else if (!first && m.type !== 'system' && !m.round_id && state.view) state.unread++;
        });
        (res.messages || []).forEach(function (m) { if (m.id > state.lastId) state.lastId = m.id; });

        moveRound(res, info);
        state.pickers.forEach(function (p) { p.update(res); });
        markMessages(res, info);
        renderRoundCards(res, info);
        renderStickers(res);
        renderFocus(res);
        renderBridge(res, info);
        renderTop(res, info);

        // Composer / ended
        var askedMe = info.active && !!res.open_ask && res.open_ask.user_id === info.me;
        els.asked.hidden = !askedMe;
        els.cmp.classList.toggle('is-ask', askedMe);
        els.input.placeholder = askedMe ? 'I think…' : 'Message the room';
        els.cmp.hidden = info.ended;
        els.hint.hidden = info.ended;
        els.ended.hidden = !info.ended;
        setComposerEnabled(info.active && !state.sending);
        if (info.ended) { stopVoice(); storage(function () { sessionStorage.removeItem(ROOM_KEY); }); }

        renderMiddle();
        // Once the whole transcript is in, so the recap stays the last thing in it
        if (info.ended && !state.more && state.recapFor !== state.sessionId) loadRecap(state.sessionId, 0);

        // The callout/ended panel can shrink the transcript after new messages
        // landed, so scroll last. When Q has just asked me, show its whole question.
        var asking = askedMe && !wasAskedMe && t.querySelector('.gs-msg.is-asking-me');
        if (asking && !els.chat.hidden && wasAtBottom) asking.scrollIntoView({ block: 'nearest' });
        else if (wasAtBottom || sent) t.scrollTop = t.scrollHeight;
    }

    // The chat, a round, or the waiting room: one of them has the middle
    function renderMiddle() {
        var res = state.room;
        if (!res) return;
        var info = roomInfo(res);
        var hadFocus = els.chat.contains(document.activeElement);
        var wasHidden = els.chat.hidden;
        els.wait.hidden = !info.waiting;
        els.chat.hidden = info.waiting || !!state.view;
        els.roundView.hidden = !state.view;
        if (state.view) {
            drawRoundView(res, info);
            // A round opened while they were typing: the draft stays, the keyboard follows the round
            if (hadFocus) els.roundView.focus({ preventScroll: true });
        } else {
            els.roundView.innerHTML = '';
            els.roundView.dataset.sig = '';
        }
        els.live.hidden = !info.open;
        if (info.open) {
            els.liveText.textContent = roundKind(info.open) + ' is open. ' + info.open.locked.length + ' of ' + hereCount(info, info.open) + ' locked in.';
            els.liveBtn.textContent = info.open.my_choice === null ? 'Answer' : 'Watch';
        }
        if (wasHidden && !els.chat.hidden) els.transcript.scrollTop = els.transcript.scrollHeight;
        renderStatus();
    }
    function showChat() {
        stopFlight();
        state.view = null;
        state.unread = 0;
        renderMiddle();
        redrawBridge();
        els.transcript.focus({ preventScroll: true });
    }
    els.liveBtn.addEventListener('click', function () { if (state.room) openRoundView(roomInfo(state.room).open); });

    function renderTop(res, info) {
        var b = res.bridge, wide;
        if (info.waiting) wide = 'You teach first. The room opens when a friend joins.';
        else if (info.ended) wide = 'Session ended';
        else if (!b) wide = '';
        else {
            // While the faces are still flying, the stone hasn't landed yet
            var left = b.per_bridge - (state.laid === null ? b.stones : state.laid % b.per_bridge);
            wide = (left === 1 ? 'One more round finishes ' : left + ' more rounds finish ') + (b.built ? 'the next bridge, ' + b.built + ' built already' : 'the bridge');
        }
        els.subWide.textContent = wide;
        els.subNarrow.textContent = info.waiting ? 'Waiting for a friend' : info.ended ? 'Session ended'
            : !info.teacher ? 'Nobody is teaching' : info.teacher.user_id === info.me ? 'You’re teaching' : firstName(info.teacher.display_name) + ' is teaching';
        // One round at a time, and not while the last one is still on screen
        els.roundBtn.hidden = !info.active || !info.isHost || !!info.open || (!!state.view && state.view.phase !== 'again');
        els.roundBtn.disabled = state.writing;
        els.roundBtn.querySelector('.gs-only-w').textContent = state.writing ? 'Writing one…' : ROUND_NAME;
        els.roundBtn.querySelector('.gs-only-n').textContent = state.writing ? 'Writing…' : 'Huddle';
        els.choose.hidden = !state.choosing;
    }

    function renderStatus() {
        var res = state.room;
        var error = state.fails >= 2 ? 'Reconnecting…' : state.sendError;
        els.status.textContent = error;
        els.status.dataset.tone = !error ? '' : state.fails >= 2 ? 'warn' : 'bad';
        if (state.view && res) drawRoundView(res, roomInfo(res));
        if (!res || res.status !== 'active') return;
        var t = (res.typing || []).map(firstName);
        var live = [];
        if (res.q_thinking) live.push('Q is thinking…');
        if (t.length === 1) live.push(t[0] + ' is typing…');
        else if (t.length === 2) live.push(t[0] + ' and ' + t[1] + ' are typing…');
        else if (t.length > 2) live.push(t.length + ' people are typing…');
        var text = live.join(' ');
        if (els.hint.dataset.text === text) return;
        els.hint.dataset.text = text;
        els.hint.textContent = text;
        if (!text) els.hint.innerHTML = 'Q answers the teacher. Write <b>@Q</b> to ask it yourself.';
    }
    function fail(res, fallback) {
        state.sendError = (res && res.error) || fallback || 'That didn’t go through.';
        renderStatus();
    }
    var OFFLINE = 'Couldn’t reach TutorMind. Try again.';

    // ---------------------------------------------------------------- Messages
    function avatar(p, size) {
        var a = el('span', 'gs-avatar gs-av--' + (p ? p.shape : 6), p ? firstName(p.display_name).charAt(0).toUpperCase() : '?');
        a.setAttribute('aria-hidden', 'true');
        if (size) a.style.setProperty('--s', size + 'px');
        return a;
    }
    function qAvatar() {
        var a = el('span', 'gs-avatar gs-avatar--q');
        a.setAttribute('aria-hidden', 'true');
        a.innerHTML = Q_MARK;
        return a;
    }

    // Plain text with **bold**, *italic* and line breaks — built as nodes, never innerHTML
    function richText(container, text) {
        String(text).split(/\n{2,}/).forEach(function (para) {
            var p = document.createElement('p');
            para.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/).forEach(function (bit) {
                if (!bit) return;
                if (/^\*\*[^*]+\*\*$/.test(bit)) {
                    var b = document.createElement('strong'); b.textContent = bit.slice(2, -2); p.appendChild(b);
                } else if (/^\*[^*\s][^*]*\*$/.test(bit)) {
                    var em = document.createElement('em'); em.textContent = bit.slice(1, -1); p.appendChild(em);
                } else {
                    bit.split('\n').forEach(function (line, j) {
                        if (j) p.appendChild(document.createElement('br'));
                        p.appendChild(document.createTextNode(line));
                    });
                }
            });
            container.appendChild(p);
        });
    }

    var HANDOFF_RE = /(?:```[ \t]*(?:tm-chips|json)?[ \t]*\r?\n|(?:^|\n)[ \t]*tm-chips[ \t]*\r?\n)?[ \t]*(\{[^{}]*"options"[^{}]*\})[ \t]*\r?\n?(?:```)?\s*$/;

    function appendMessage(m, res, info) {
        if (els.log.querySelector('[data-id="' + m.id + '"]')) return false;
        var prev = els.log.lastElementChild;
        var row = el('div');
        row.dataset.id = m.id;

        if (m.type === 'system') {
            row.className = 'gs-msg gs-msg--system';
            row.textContent = m.content;
        } else if (m.type === 'ai' && m.round_id) {
            // The question and options sit in the text for Q's own context; the room gets a card
            row.className = 'gs-msg has-round';
            var holder = el('div', 'gs-msg__body');
            var card = el('section', 'gs-round');
            card.dataset.roundId = m.round_id;
            holder.appendChild(card);
            row.appendChild(holder);
        } else {
            var isQ = m.type === 'ai';
            var mine = !isQ && m.user_id === info.me;
            row.className = 'gs-msg' + (isQ ? ' gs-msg--q' : mine ? ' gs-msg--me' : '');
            // One person going on in the same turn shares the face and name above
            row.dataset.by = isQ ? 'q' + m.id : m.user_id + ':' + m.turn_id;
            var goesOn = prev && prev.dataset.by === row.dataset.by;
            row.classList.toggle('is-cont', !!goesOn);
            if (!mine && !goesOn) {
                var face = isQ ? qAvatar() : avatar(info.byId[m.user_id] || { shape: 6, display_name: m.sender });
                if (!isQ) face.dataset.uid = m.user_id;
                row.appendChild(face);
            }

            var body = el('div', 'gs-msg__body');
            if (!mine && !goesOn) {
                var head = el('div', 'gs-msg__head');
                head.appendChild(el('span', 'gs-msg__name', isQ ? 'Q' : firstName(m.sender)));
                if (isQ && m.addressed_user_id) {
                    var tag = el('span', 'gs-msg__asked');
                    tag.dataset.userId = m.addressed_user_id;
                    head.appendChild(tag);
                }
                if (isQ) head.appendChild(speakButton(m.content));
                body.appendChild(head);
            }
            var bubble = el('div', 'gs-msg__bubble');
            // Tolerant on purpose: rows stored before the server normalised the
            // block can still have it unfenced or labelled ```json.
            var fence = isQ ? m.content.match(HANDOFF_RE) : null;
            richText(bubble, fence ? m.content.replace(fence[0], '').trim() : m.content);
            body.appendChild(bubble);
            if (fence) {
                var picker = handoffPicker(fence[1], m);
                if (picker) body.appendChild(picker);
            }
            row.appendChild(body);
            if (!mine) row.appendChild(stickButton(m.id));
        }
        els.log.appendChild(row);
        return true;
    }

    // "asked you" / "asked Ben", the open question's highlight, and the teacher's amber dot
    function markMessages(res, info) {
        els.log.querySelectorAll('.gs-msg__asked').forEach(function (tag) {
            var uid = Number(tag.dataset.userId);
            tag.textContent = 'asked ' + (uid === info.me ? 'you' : nameOf(info, uid));
            var row = tag.closest('.gs-msg');
            var open = info.active && res.open_ask && res.open_ask.message_id === Number(row.dataset.id);
            row.classList.toggle('is-asking-me', !!open && uid === info.me);
        });
        els.log.querySelectorAll('.gs-avatar[data-uid]').forEach(function (a) {
            a.classList.toggle('is-teacher', !!info.teacher && info.teacher.user_id === Number(a.dataset.uid));
        });
    }

    // ---------------------------------------------------------------- Stickers
    function stickerNode(s, count, on, still) {
        var b = el('button', 'gs-st gs-st--' + s.kind);
        b.type = 'button';
        b.innerHTML = icon(s.icon, 'gs-st__i');
        b.appendChild(document.createTextNode(s.label));
        if (count > 1) b.appendChild(el('b', null, count));
        b.setAttribute('aria-label', s.label + (count ? ', ' + count + (on ? ', including you' : '') : ''));
        b.setAttribute('aria-pressed', String(!!on));
        b.disabled = still;
        b.dataset.key = (count ? 'on-' : 'tray-') + s.kind;
        return b;
    }
    function stickButton(id) {
        var b = el('button', 'gs-stick');
        b.type = 'button';
        b.innerHTML = icon(ICON.stick);
        b.setAttribute('aria-label', 'Stick a reaction on this');
        b.setAttribute('aria-expanded', 'false');
        b.addEventListener('click', function (e) {
            e.stopPropagation();
            var open = state.tray !== id;
            closeLayers();
            state.tray = open ? id : null;
            renderStickers(state.room);
            var tray = open && els.log.querySelector('.gs-tray');
            if (tray) { tray.scrollIntoView({ block: 'nearest' }); tray.querySelector('button').focus({ preventScroll: true }); }
        });
        return b;
    }
    // Only a message whose stickers changed is touched
    function renderStickers(res) {
        var all = (res && res.reactions) || {};
        var ended = !!res && res.status === 'completed';
        els.log.querySelectorAll('.gs-msg[data-by]').forEach(function (row) {
            var id = Number(row.dataset.id);
            var counts = all[id] || {};
            var own = row.classList.contains('gs-msg--me');
            var picking = state.tray === id && !own && !ended;
            var btn = row.querySelector('.gs-stick');
            if (btn) { btn.hidden = ended; btn.setAttribute('aria-expanded', String(picking)); }
            var sig = JSON.stringify([counts, ended, picking]);
            if (row.dataset.sig === sig || (!row.dataset.sig && !picking && !Object.keys(counts).length)) return;
            row.dataset.sig = sig;
            var body = row.querySelector('.gs-msg__body');
            var key = body.contains(document.activeElement) ? document.activeElement.dataset.key : null;
            body.querySelectorAll('.gs-sk, .gs-tray').forEach(function (n) { n.remove(); });
            var sk = el('div', 'gs-sk');
            STICKERS.forEach(function (s) {
                var c = counts[s.kind];
                if (!c || !c[0]) return;
                var b = stickerNode(s, c[0], c[1], own || ended);
                if (state.slap === id + s.kind) { b.classList.add('gs-slap'); state.slap = ''; }
                b.addEventListener('click', function () { react(id, s.kind); });
                sk.appendChild(b);
            });
            if (sk.childElementCount) body.appendChild(sk);
            if (picking) {
                var tray = el('div', 'gs-tray');
                tray.setAttribute('role', 'group');
                tray.setAttribute('aria-label', 'Stickers');
                STICKERS.forEach(function (s) {
                    var b = stickerNode(s, 0, counts[s.kind] && counts[s.kind][1], false);
                    b.addEventListener('click', function () { state.tray = null; react(id, s.kind); if (btn) btn.focus({ preventScroll: true }); });
                    tray.appendChild(b);
                });
                body.appendChild(tray);
            }
            var again = key && body.querySelector('[data-key="' + key + '"]');
            if (again) again.focus({ preventScroll: true });
        });
    }
    // On screen at once; the next poll has the last word
    function react(messageId, kind) {
        var sid = state.sessionId, res = state.room;
        var all = res.reactions && !Array.isArray(res.reactions) ? res.reactions : (res.reactions = {});
        var counts = all[messageId] = Object.assign({}, all[messageId]);
        var c = counts[kind] || [0, false];
        counts[kind] = [Math.max(0, c[0] + (c[1] ? -1 : 1)), !c[1]];
        state.slap = c[1] ? '' : messageId + kind;
        state.sendError = '';
        ignoreOlderPolls();
        var t = els.transcript, atBottom = t.scrollHeight - t.scrollTop - t.clientHeight < 80;
        renderStickers(res);
        if (atBottom) t.scrollTop = t.scrollHeight;
        api('react', { session_id: sid, message_id: messageId, kind: kind }).then(function (r) {
            if (!r.success) fail(r);
        }).catch(function () { fail(null, OFFLINE); }).then(function () { pollNow(sid); });
    }

    // ---------------------------------------------------------------- Rounds
    // What the poll did to the round on screen: opened, revealed, or gone
    function moveRound(res, info) {
        if (info.open && info.open.id !== state.openSeen) {
            state.openSeen = info.open.id;
            stopFlight();
            state.view = { id: info.open.id, phase: 'open' };
            state.unread = 0;
            state.sendError = '';
            closeLayers();
            els.say.textContent = roundKind(info.open) + ' is open. ' + info.open.question;
            return;
        }
        if (!state.view || state.view.phase !== 'open') return;
        var r = roundById(res, state.view.id);
        if (!r || !info.active) state.view = null;
        else if (r.status === 'revealed') startReveal(r, info);
    }
    function openRoundView(r) {
        if (!r) return;
        stopFlight();
        state.view = { id: r.id, phase: r.status === 'open' ? 'open' : 'again' };
        state.sendError = '';
        renderMiddle();
        renderBridge(state.room, roomInfo(state.room));
        els.roundView.focus({ preventScroll: true });
    }
    function votesOf(r) {
        var votes = r.options.map(function () { return []; });
        (r.answers || []).forEach(function (a) { if (votes[a.choice]) votes[a.choice].push(a.user_id); });
        return votes;
    }
    function resultLine(r) {
        var total = (r.answers || []).length;
        var right = (votesOf(r)[r.correct] || []).length;
        return !total ? 'Nobody answered this one.' : right === total ? (total === 1 ? 'Got it.' : 'Everyone got it.')
            : right ? right + ' of ' + total + ' got it.' : 'Nobody got this one.';
    }

    // Faces leave the bridge and land on what they picked; the answer shows a beat later
    function startReveal(r, info) {
        var view = state.view = { id: r.id, phase: 'fly' };
        var base = els.room.getBoundingClientRect();
        var from = {};
        (r.answers || []).forEach(function (a) {
            var seat = els.bridge.querySelector('[data-seat="' + a.user_id + '"] .gs-avatar') || els.bridge.querySelector('[data-seat="more"] .gs-avatar');
            if (seat) from[a.user_id] = seat.getBoundingClientRect();
        });
        if (reducedMotion() || els.room.hidden || document.hidden) { settle(view); return; }
        renderMiddle();
        var n = 0;
        els.roundView.querySelectorAll('.gs-vs .gs-avatar').forEach(function (to) {
            var a = from[to.dataset.uid];
            if (!a) return;
            var b = to.getBoundingClientRect();
            var c = to.cloneNode(true);
            c.classList.add('gs-fly');
            c.style.setProperty('--s', b.width + 'px');
            c.style.left = b.left - base.left + 'px';
            c.style.top = b.top - base.top + 'px';
            c.style.transform = 'translate(' + (a.left + a.width / 2 - b.left - b.width / 2) + 'px,' + (a.top + a.height / 2 - b.top - b.height / 2) + 'px) scale(' + a.width / b.width + ')';
            c.style.transitionDelay = (n++ * 110) + 'ms';
            to.style.visibility = 'hidden';
            els.room.appendChild(c);
            c.getBoundingClientRect(); // start from the seat, or there's nothing to animate
            c.style.transform = 'none';
        });
        state.flyTimer = setTimeout(function () { settle(view); }, 1500 + n * 110);
    }
    function settle(view) {
        stopFlight();
        if (state.view !== view || !state.room) return;
        view.phase = 'settled';
        var res = state.room, info = roomInfo(res);
        var r = roundById(res, view.id);
        renderMiddle();
        renderBridge(res, info);
        renderTop(res, info);
        els.say.textContent = resultLine(r) + ' The answer is ' + r.options[r.correct] + '.';
    }
    function stopFlight() {
        clearTimeout(state.flyTimer);
        els.room.querySelectorAll('.gs-fly').forEach(function (n) { n.remove(); });
        els.roundView.querySelectorAll('.gs-vs .gs-avatar').forEach(function (n) { n.style.visibility = ''; });
    }

    function button(cls, text, key, onClick) {
        var b = el('button', 'gs-btn ' + cls, text);
        b.type = 'button';
        if (key) b.dataset.key = key;
        b.addEventListener('click', onClick);
        return b;
    }

    // Redraws only when something in it changed, so a pick or the keyboard
    // focus isn't wiped by the 3-second poll
    function drawRoundView(res, info) {
        var view = state.view, r = roundById(res, view.id), box = els.roundView;
        if (!r) return;
        var open = view.phase === 'open';
        var here = hereCount(info, r);
        var error = open ? (state.fails >= 2 ? 'Reconnecting…' : state.sendError) : '';
        var sig = JSON.stringify([view.id, view.phase, open && [r.locked.length, r.my_choice, state.picks[r.id], state.sures[r.id], here, info.isHost, state.busy, state.unread, error]]);
        if (box.dataset.sig === sig) return;
        var same = box.dataset.round === String(r.id);
        var scroll = same && box.firstChild ? box.firstChild.scrollTop : 0;
        var key = box.contains(document.activeElement) ? document.activeElement.dataset.key : null;
        box.dataset.sig = sig;
        box.dataset.round = r.id;
        box.innerHTML = '';
        box.setAttribute('aria-label', roundKind(r) + (open ? '' : ' answers'));

        var mid = el('div', 'gs-rb'), midCol = el('div', 'gs-col');
        var foot = el('div', 'gs-rf'), footCol = el('div', 'gs-col');
        mid.appendChild(midCol);
        foot.appendChild(footCol);
        var kind = el('p', 'gs-rk', roundKind(r));
        midCol.appendChild(kind);
        midCol.appendChild(el('h2', null, r.question));
        var ops = el('div', 'gs-ops');
        midCol.appendChild(ops);
        if (open) drawOpen(r, info, here, error, kind, ops, footCol);
        else drawAnswers(r, info, view, ops, midCol, footCol);
        box.appendChild(mid);
        box.appendChild(foot);
        mid.scrollTop = scroll;
        var again = key && box.querySelector('[data-key="' + key + '"]:not(:disabled)');
        if (again) again.focus({ preventScroll: true });
        else if (key) box.focus({ preventScroll: true });
    }

    function drawOpen(r, info, here, error, kind, ops, foot) {
        var mine = r.my_choice, locked = mine !== null;
        var pick = locked ? mine : state.picks[r.id];
        var picked = pick != null;
        // Recall is from memory: no peeking at the chat until you've locked in
        if (r.source !== 'timer' || locked) kind.appendChild(button('gs-btn--tert gs-btn--sm', 'See the chat' + (state.unread ? ' (' + state.unread + ')' : ''), 'chat', showChat));
        ops.setAttribute('role', 'group');
        ops.setAttribute('aria-label', 'Answers');
        r.options.forEach(function (text, i) {
            var on = pick === i;
            var b = el('button', 'gs-op' + (on ? ' is-on' : '') + (locked && !on ? ' is-dim' : ''));
            b.type = 'button';
            b.dataset.key = 'op' + i;
            b.setAttribute('aria-pressed', String(on));
            b.disabled = locked || state.busy;
            b.appendChild(el('b', null, LETTERS[i]));
            b.appendChild(el('span', 'gs-op__text', text));
            b.addEventListener('click', function () { state.picks[r.id] = i; state.sendError = ''; renderStatus(); });
            ops.appendChild(b);
        });
        var left = here - r.locked.length;
        if (error || !picked || locked) {
            var p = el('p', error ? 'gs-rf__bad' : '', error || (locked ? (left > 0 ? 'You’re locked in. Waiting for ' + left + ' more.' : 'Everyone’s in.')
                : r.source === 'timer' ? 'From memory. The chat stays hidden until you lock in.' : 'Pick one. Nobody sees it until everyone’s in.'));
            if (error) p.setAttribute('role', 'alert');
            foot.appendChild(p);
        }
        if (picked && !locked) {
            var cf = el('div', 'gs-cf');
            cf.setAttribute('role', 'group');
            cf.setAttribute('aria-label', 'How sure are you? Only you see this.');
            cf.appendChild(el('span', null, 'How sure?'));
            SURE.forEach(function (label, i) {
                var b = el('button', null, label);
                b.type = 'button';
                b.dataset.key = 'sure' + i;
                b.disabled = state.busy;
                b.setAttribute('aria-pressed', String(state.sures[r.id] === i));
                b.addEventListener('click', function () { state.sures[r.id] = state.sures[r.id] === i ? null : i; renderStatus(); });
                cf.appendChild(b);
            });
            foot.appendChild(cf);
        }
        if (info.isHost && r.locked.length) {
            var rev = button('gs-btn--tert', 'Reveal now', 'reveal', function () { roundAction('round_reveal', { round_id: r.id }); });
            rev.disabled = state.busy;
            foot.appendChild(rev);
        }
        if (!locked) {
            var lock = button('gs-btn--cta', null, 'lock', function () {
                var data = { round_id: r.id, choice: state.picks[r.id] };
                if (state.sures[r.id] != null) data.sure = state.sures[r.id];
                roundAction('round_answer', data);
            });
            lock.innerHTML = icon(ICON.lock);
            lock.appendChild(document.createTextNode('Lock in'));
            lock.disabled = !picked || state.busy;
            foot.appendChild(lock);
        }
    }

    function drawAnswers(r, info, view, ops, mid, foot) {
        var votes = votesOf(r);
        var shown = view.phase !== 'fly';
        r.options.forEach(function (text, i) {
            var isRight = i === r.correct;
            var row = el('div', 'gs-op is-res' + (shown && isRight ? ' is-right' : '') + (shown && !isRight && !votes[i].length ? ' is-dim' : ''));
            row.appendChild(el('b', null, LETTERS[i]));
            row.appendChild(el('span', 'gs-op__text', text));
            var who = el('span', 'gs-vs');
            who.setAttribute('role', 'img');
            who.setAttribute('aria-label', votes[i].map(function (u) { return nameOf(info, u); }).join(', ') || 'Nobody');
            votes[i].forEach(function (uid) {
                var a = avatar(info.byId[uid]);
                a.dataset.uid = uid;
                a.title = nameOf(info, uid);
                who.appendChild(a);
            });
            row.appendChild(who);
            if (shown && isRight) row.insertAdjacentHTML('beforeend', '<svg class="gs-ck" viewBox="0 0 24 24" role="img" aria-label="Right answer">' + ICON.check + '</svg>');
            ops.appendChild(row);
        });
        var say = 'Everyone’s in. Here’s who picked what.';
        if (shown) {
            var why = el('div', 'gs-why');
            why.appendChild(el('b', null, resultLine(r)));
            if (r.my_sure != null && r.my_choice !== null) {
                var own = el('p', 'gs-own', SURE_SAYS[r.my_sure][r.my_choice === r.correct ? 0 : 1] + ' ');
                own.appendChild(el('span', null, 'Only you see this.'));
                why.appendChild(own);
            }
            if (r.explanation) why.appendChild(el('p', null, r.explanation));
            mid.appendChild(why);
            var b = state.room.bridge;
            say = view.phase === 'again' ? 'You settled this one together earlier.'
                : b && b.built && !b.stones ? 'That finishes the bridge.' : 'That lays another stone in your bridge.';
        }
        foot.appendChild(el('p', null, say));
        if (shown) foot.appendChild(button('gs-btn--pri', view.phase === 'again' ? 'Back to the chat' : 'Talk it through', 'close', showChat));
    }

    function roundAction(action, data) {
        var sid = state.sessionId;
        state.busy = true;
        state.sendError = '';
        renderStatus();
        api(action, Object.assign({ session_id: sid }, data)).then(function (res) {
            if (state.sessionId === sid && !res.success) state.sendError = res.error || 'That didn’t go through.';
        }).catch(function () {
            if (state.sessionId === sid) state.sendError = OFFLINE;
        }).then(function () {
            if (state.sessionId !== sid) return;
            // Stay "busy" until the poll shows it, so Lock in doesn't flash back
            if (state.sendError) { state.busy = false; renderStatus(); pollNow(sid); return; }
            stopPolling();
            poll();
            setTimeout(function () { if (state.sessionId === sid) { state.busy = false; renderStatus(); } }, 500);
        });
    }

    // In the transcript a round is one quiet line you can go back to
    function renderRoundCards(res, info) {
        els.log.querySelectorAll('[data-round-id]').forEach(function (card) {
            var r = roundById(res, Number(card.dataset.roundId));
            if (!r) return;
            var open = r.status === 'open';
            var sig = JSON.stringify([open, open && [r.locked.length, r.my_choice, hereCount(info, r)], info.ended]);
            if (card.dataset.sig === sig) return;
            card.dataset.sig = sig;
            var hadFocus = card.contains(document.activeElement);
            card.innerHTML = '';
            card.setAttribute('aria-label', roundKind(r));
            var txt = el('div', 'gs-round__txt');
            txt.appendChild(el('p', 'gs-round__head', open ? roundKind(r) + ' is open. ' + r.locked.length + ' of ' + hereCount(info, r) + ' locked in.' : roundKind(r) + ': ' + resultLine(r).replace(/^[EN]/, function (c) { return c.toLowerCase(); })));
            txt.appendChild(el('p', 'gs-round__q', r.question));
            card.appendChild(txt);
            if (open && info.ended) return; // the room closed on it: nothing left to answer
            var go = button('gs-btn--tert gs-btn--sm', !open ? 'See the answers' : r.my_choice === null ? 'Answer' : 'Watch', null, function () { openRoundView(roundById(state.room, r.id)); });
            card.appendChild(go);
            if (hadFocus) go.focus({ preventScroll: true });
        });
    }

    els.roundBtn.addEventListener('click', function () {
        var sid = state.sessionId;
        state.writing = true;
        state.sendError = '';
        renderTop(state.room, roomInfo(state.room));
        setTimeout(function () { pollNow(sid); }, 400); // shows "Q is thinking"
        api('round_start', { session_id: sid, source: 'host' }).then(function (res) {
            if (state.sessionId === sid && !res.success) fail(res, 'Couldn’t start a round.');
        }).catch(function () {
            if (state.sessionId === sid) fail(null, OFFLINE);
        }).then(function () {
            if (state.sessionId !== sid) return;
            state.writing = false;
            pollNow(sid);
        });
    });

    // ---------------------------------------------------------------- The bridge
    // The arch is y = rise * (2t - 1)^2 with t from 0 to 1 across it, so a seat's
    // place is one number. The teacher sits at t = .5, under the amber dot.
    function seatList(info) {
        var people = info.people.filter(function (p) { return !p.left; });
        if (info.ended && !people.length) people = info.people;
        var first = function (p) { return info.teacher && p.user_id === info.teacher.user_id ? 0 : p.user_id === info.me ? 1 : p.online ? 2 : 3; };
        if (people.length <= MAX_SEATS) return { seats: people, more: [] };
        var order = people.map(function (p, i) { return [first(p), i, p]; }).sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
        var kept = order.slice(0, MAX_SEATS - 1).map(function (o) { return o[2]; });
        return { seats: people.filter(function (p) { return kept.indexOf(p) !== -1; }), more: people.filter(function (p) { return kept.indexOf(p) === -1; }) };
    }

    function renderBridge(res, info) {
        var box = els.bridge, w = box.clientWidth;
        if (!w) return;
        var narrow = els.room.clientWidth <= NARROW;
        var list = seatList(info), items = [], top = info.waiting ? info.byId[info.me] : info.teacher;
        if (top) items.push({ id: String(top.user_id), p: top, t: 0.5, top: true });
        var rest = info.waiting ? ['e0', 'e1', 'e2', 'e3'].map(function (id) { return { id: id, empty: true }; })
            : list.seats.filter(function (p) { return p !== top; }).map(function (p) { return { id: String(p.user_id), p: p }; });
        if (list.more.length && !info.waiting) rest.push({ id: 'more', more: list.more });

        var wide = Math.ceil(rest.length / 2) > 2;
        var g = narrow ? { W: Math.min(w - 44, wide ? 350 : 310), y: 76, rise: 24, big: 46, sm: 36, gap: 56, th: 9 }
            : { W: Math.min(w - 80, wide ? 720 : 540), y: 88, rise: wide ? 56 : 48, big: 62, sm: 46, gap: 112, th: 12 };
        var x0 = (w - g.W) / 2;
        var L = Math.ceil(rest.length / 2);
        var gap = Math.min(g.gap, (g.W / 2 - g.sm / 2) / Math.max(L, 1));
        rest.forEach(function (s, k) {
            s.t = top ? (k < L ? 0.5 - gap * (L - k) / g.W : 0.5 + gap * (k - L + 1) / g.W)
                : 0.5 + gap * (k - (rest.length - 1) / 2) / g.W; // nobody teaching: everyone side by side
        });
        items = items.concat(rest);

        if (!box.querySelector('.gs-arc')) {
            box.innerHTML = '<svg class="gs-arc" height="10" role="img"><path class="gs-tr" pathLength="100"/><path class="gs-fl" pathLength="100"/><path class="gs-new" pathLength="100"/></svg><span class="gs-dot"></span>';
        }
        var arc = box.querySelector('.gs-arc'), o = g.th / 2;
        arc.setAttribute('width', w);
        var d = 'M' + x0 + ' ' + (g.y + g.rise + o) + 'Q' + w / 2 + ' ' + (g.y - g.rise + o) + ' ' + (x0 + g.W) + ' ' + (g.y + g.rise + o);
        arc.querySelectorAll('path').forEach(function (p) { p.setAttribute('d', d); });
        renderStones(res.bridge, arc);

        var dot = box.querySelector('.gs-dot');
        dot.hidden = !top;
        dot.style.left = w / 2 + 'px';
        dot.style.top = (g.y - g.big - (narrow ? 10 : 13)) + 'px';

        var keep = {};
        items.forEach(function (s) {
            keep[s.id] = true;
            var node = box.querySelector('[data-seat="' + s.id + '"]') || addSeat(s);
            var size = s.top ? g.big : g.sm;
            node.style.left = x0 + g.W * s.t + 'px';
            node.style.top = (g.y + g.rise * Math.pow(2 * s.t - 1, 2) - (s.top ? 0 : narrow ? 2 : 4)) + 'px';
            node.querySelector('.gs-avatar').style.setProperty('--s', size + 'px');
            // The arch falls away under a seat that's off centre: push its name clear of the stones
            var drop = s.top ? 0 : (narrow ? 3 : 4) + Math.abs(4 * g.rise * (2 * s.t - 1) / g.W) * (narrow ? 17 : 22);
            if (!s.empty) { node.querySelector('.gs-nm').style.marginTop = drop + 'px'; patchSeat(node, s, res, info, narrow, items.length); }
        });
        box.querySelectorAll('[data-seat]').forEach(function (n) { if (!keep[n.dataset.seat]) n.remove(); });
        box.classList.toggle('is-choosing', state.choosing);
    }

    function addSeat(s) {
        var node = el(s.empty ? 'span' : 'button', 'gs-seat' + (s.empty ? ' is-empty' : s.more ? ' is-more' : ''));
        node.dataset.seat = s.id;
        var face = s.p ? avatar(s.p) : el('span', 'gs-avatar ' + (s.empty ? 'gs-av--empty' : 'gs-av--more'));
        face.setAttribute('aria-hidden', 'true');
        node.appendChild(face);
        if (!s.empty) {
            node.type = 'button';
            node.appendChild(el('span', 'gs-nm'));
            node.appendChild(el('span', 'gs-x'));
            node.addEventListener('click', function (e) { e.stopPropagation(); seatClick(node); });
        }
        els.bridge.appendChild(node);
        return node;
    }

    function patchSeat(node, s, res, info, narrow, count) {
        var nm = node.querySelector('.gs-nm'), x = node.querySelector('.gs-x');
        if (s.more) {
            node.querySelector('.gs-avatar').textContent = '+' + s.more.length;
            nm.textContent = 'more';
            node.setAttribute('aria-label', s.more.length + ' more people. Show everyone.');
            return;
        }
        var p = s.p, me = p.user_id === info.me, name = nameOf(info, p.user_id);
        var teaching = s.top && !info.waiting;
        var away = !p.online && !me && !info.ended;
        var view = state.view;
        var shown = view && (view.phase === 'fly' || view.phase === 'settled') ? roundById(res, view.id) : null;
        var flown = !!shown && (shown.answers || []).some(function (a) { return a.user_id === p.user_id; });
        var locked = !!info.open && info.open.locked.indexOf(p.user_id) !== -1;
        var typing = info.active && !me && !info.open && (res.typing || []).indexOf(p.display_name) !== -1;
        var note = info.active && !teaching && !info.open && !shown ? NOTE_TEXT[p.note] : '';
        node.className = 'gs-seat' + (teaching ? ' is-teaching' : '') + (away ? ' is-away' : '') + (flown ? ' is-gone' : '')
            + (info.active && !info.open && !shown && res.open_ask && res.open_ask.user_id === p.user_id ? ' is-asked' : '');
        nm.textContent = name + (narrow ? '' : teaching ? (me ? '’re teaching' : ' is teaching') : away ? ', away' : '');

        var extra = locked ? 'lock' : typing ? 'typing' : note ? 'n:' + (narrow && count > 5 && !me ? '…' : note)
            : me && info.active && !teaching && !info.open && !shown ? 'add' : '';
        if (x.dataset.k !== extra) {
            x.dataset.k = extra;
            x.innerHTML = '';
            var b = extra === 'lock' ? el('span', 'gs-bd') : extra === 'typing' ? el('span', 'gs-ty') : extra ? el('span', 'gs-nt' + (extra === 'add' ? ' is-add' : ''), extra === 'add' ? '+' : extra.slice(2)) : null;
            if (extra === 'lock') b.innerHTML = icon(ICON.lock);
            if (extra === 'typing') b.innerHTML = '<i></i><i></i><i></i>';
            if (b) x.appendChild(b);
        }
        node.setAttribute('aria-label', name + (teaching ? ', teaching' : '') + (away ? ', away' : '') + (locked ? ', locked in' : '')
            + (typing ? ', typing' : '') + (note ? ', note: ' + note : extra === 'add' ? '. Add a note.' : ''));
    }

    // Stones are counted over every bridge the room has built. A round that settles
    // while you're here drops its stone in amber first; one that was already there just is.
    function renderStones(b, arc) {
        arc.style.visibility = b || state.room.status === 'waiting' ? '' : 'hidden';
        var per = b ? b.per_bridge : 5;
        var total = b ? b.built * per + b.stones : 0;
        if (state.laid === null) state.laid = total;
        var flying = state.view && state.view.phase === 'fly';
        if (total > state.laid && !flying && !state.landing) {
            state.landing = true;
            state.landTimer = setTimeout(function () {
                state.landing = false;
                // The fifth stone: let them look at a whole bridge before the next one starts
                state.laid = total;
                state.whole = total % per === 0;
                redrawBridge();
                if (state.whole) state.landTimer = setTimeout(function () { state.whole = false; redrawBridge(); }, 4000);
            }, reducedMotion() ? 1200 : 2600);
        }
        var stones = state.whole ? per : state.laid % per;
        var gap = 2.5, seg = (100 - gap * (per - 1)) / per;
        var dash = [];
        // The last gap is a long one that hides the rest. (Ending on a third value would
        // make it a dash instead, and the bridge would always look finished.)
        for (var i = 0; i < stones; i++) dash.push(seg, i === stones - 1 ? 200 : gap);
        arc.querySelector('.gs-fl').style.strokeDasharray = stones ? dash.join(' ') : '0 200';
        var fresh = arc.querySelector('.gs-new');
        fresh.style.strokeDasharray = '0 ' + stones * (seg + gap) + ' ' + seg + ' 200';
        fresh.classList.toggle('gs-go', state.landing);
        var laid = stones + (state.landing ? 1 : 0);
        arc.setAttribute('aria-label', laid + ' of ' + per + ' stones laid in the room’s bridge' + (b && b.built ? ', ' + b.built + ' built already' : ''));
    }
    function redrawBridge() {
        if (!state.room || els.room.hidden) return;
        var info = roomInfo(state.room);
        renderBridge(state.room, info);
        renderTop(state.room, info);
    }
    if (window.ResizeObserver) new ResizeObserver(redrawBridge).observe(els.room);
    else window.addEventListener('resize', redrawBridge);

    // ---------------------------------------------------------------- Seat, menu, people
    var opener = null; // where the keyboard goes back to
    function closeLayers(refocus) {
        var hadOne = !els.menu.hidden || !els.pop.hidden || !els.people.hidden || state.tray !== null;
        els.menu.hidden = els.pop.hidden = els.people.hidden = true;
        els.moreBtn.setAttribute('aria-expanded', 'false');
        if (state.tray !== null) {
            var btn = els.log.querySelector('.gs-stick[aria-expanded="true"]');
            state.tray = null;
            if (state.room) renderStickers(state.room);
            if (refocus && btn) btn.focus({ preventScroll: true });
        } else if (hadOne && refocus && opener && document.contains(opener)) opener.focus({ preventScroll: true });
        return hadOne;
    }
    function openLayer(layer, from) {
        opener = from;
        layer.hidden = false;
        var f = layer.querySelector('button:not(:disabled)');
        if (f) f.focus({ preventScroll: true });
    }

    function seatClick(node) {
        var info = roomInfo(state.room);
        if (node.dataset.seat === 'more') { showPeople(node); return; }
        var p = info.byId[node.dataset.seat];
        if (!p) return;
        var me = p.user_id === info.me, teaching = !!info.teacher && info.teacher.user_id === p.user_id;
        if (state.choosing) {
            if (!teaching && (p.online || me)) passTurn(p.user_id);
            return;
        }
        var again = !els.pop.hidden && opener === node;
        closeLayers();
        if (again) return;

        var pop = els.pop;
        pop.innerHTML = '';
        pop.setAttribute('aria-label', me ? 'You' : p.display_name);
        var text = el('p');
        text.appendChild(el('b', null, me ? 'You' : p.display_name));
        var where = info.waiting || info.ended ? '' : teaching ? (me ? 'You’re teaching right now' : 'Teaching right now') : p.online || me ? 'Here now' : 'Away for a few minutes';
        if (where && !me && !teaching && NOTE_TEXT[p.note]) where += '. Their note says “' + NOTE_TEXT[p.note] + '”.';
        text.appendChild(document.createTextNode(where));
        pop.appendChild(text);
        if (me && info.active && !teaching && !info.open) {
            var nts = el('div', 'gs-nts');
            nts.setAttribute('role', 'group');
            nts.setAttribute('aria-label', 'Your note');
            NOTES.forEach(function (n) {
                var b = el('button', null, n[1]);
                b.type = 'button';
                b.setAttribute('aria-pressed', String(p.note === n[0]));
                b.addEventListener('click', function () { setNote(p.note === n[0] ? null : n[0]); });
                nts.appendChild(b);
            });
            pop.appendChild(nts);
        }
        if (info.mayPass && !teaching && (p.online || me)) {
            pop.appendChild(button(me ? 'gs-btn--tert' : 'gs-btn--pri', me ? 'Take the turn' : 'Hand ' + firstName(p.display_name) + ' the turn', null, function () { passTurn(p.user_id); }));
        }
        var a = els.room.getBoundingClientRect(), r = node.getBoundingClientRect();
        openLayer(pop, node);
        pop.style.left = Math.max(8, Math.min(a.width - pop.offsetWidth - 8, r.left - a.left + r.width / 2 - pop.offsetWidth / 2)) + 'px';
        pop.style.top = (r.top - a.top + 92) + 'px';
    }

    function setNote(key) {
        var sid = state.sessionId, info = roomInfo(state.room), before = info.byId[info.me].note;
        closeLayers(true);
        state.myNote = key;
        state.sendError = '';
        ignoreOlderPolls();
        redrawBridge();
        renderStatus();
        var done = function (ok, res) {
            if (state.sessionId !== sid || state.myNote !== key) return;
            state.myNote = undefined;
            roomInfo(state.room).byId[info.me].note = ok ? key : before;
            if (!ok) fail(res, OFFLINE);
            redrawBridge();
            pollNow(sid);
        };
        api('note', { session_id: sid, note: key }).then(function (res) { done(res.success, res); }).catch(function () { done(false); });
    }

    function menuItem(iconPaths, label, onClick) {
        var b = el('button', 'gs-menu__it');
        b.type = 'button';
        b.innerHTML = icon(iconPaths);
        b.appendChild(document.createTextNode(label));
        b.addEventListener('click', onClick);
        return b;
    }
    els.moreBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var wasOpen = !els.menu.hidden;
        closeLayers();
        if (wasOpen || !state.room) return;
        var info = roomInfo(state.room), m = els.menu, g, row;
        m.innerHTML = '';
        if (!info.ended) {
            g = el('div', 'gs-menu__g');
            g.appendChild(el('p', null, 'Friends join with this code'));
            g.appendChild(el('div', 'gs-code', state.room.join_code));
            row = el('div', 'gs-menu__row');
            row.appendChild(button('gs-btn--tert gs-btn--sm', 'Copy code', null, function () { copy(state.room.join_code, this, 'Copied'); }));
            row.appendChild(button('gs-btn--tert gs-btn--sm', 'Copy invite link', null, function () { copy(inviteLink(), this, 'Link copied'); }));
            g.appendChild(row);
            m.appendChild(g);
        }
        if (info.active && info.isHost && !info.open && !state.room.focus) {
            g = el('div', 'gs-menu__g');
            var p = el('p');
            p.appendChild(el('b', null, 'Study quietly together.'));
            p.appendChild(document.createTextNode(' When time’s up, everyone answers one question from memory.'));
            g.appendChild(p);
            row = el('div', 'gs-menu__row');
            [10, 15, 25].forEach(function (min) {
                row.appendChild(button('gs-btn--tert gs-btn--sm', min + ' min', null, function () { startFocus(min); }));
            });
            g.appendChild(row);
            m.appendChild(g);
        }
        m.appendChild(menuItem(ICON.people, 'People in the room', function () { closeLayers(); showPeople(els.moreBtn); }));
        if (info.mayPass && info.people.filter(function (x) { return !x.left; }).length > 1) {
            m.appendChild(menuItem(ICON.pass, 'Pass the turn', function () { closeLayers(true); state.choosing = true; redrawBridge(); }));
        }
        if (info.isHost && !info.ended) {
            m.appendChild(menuItem(ICON.end, 'End the session for everyone', function () { closeLayers(); els.endConfirm.hidden = false; els.endYes.focus(); }));
        }
        els.moreBtn.setAttribute('aria-expanded', 'true');
        openLayer(m, els.moreBtn);
    });
    els.chooseNo.addEventListener('click', function () { state.choosing = false; redrawBridge(); els.moreBtn.focus(); });

    function showPeople(from) {
        var info = roomInfo(state.room), box = els.people;
        closeLayers();
        box.innerHTML = '';
        box.appendChild(el('h2', null, 'People in the room'));
        info.people.slice().sort(function (a, b) { return (a.left - b.left) || (b.online - a.online); }).forEach(function (p) {
            var me = p.user_id === info.me, teaching = !!info.teacher && info.teacher.user_id === p.user_id;
            var row = el('div', 'gs-pli' + (p.left ? ' is-left' : ''));
            row.appendChild(avatar(p));
            var txt = el('div', 'gs-pli__txt');
            txt.appendChild(el('span', 'gs-pli__name', p.display_name + (me ? ' (you)' : '')));
            var how = p.left ? 'Left' : info.ended ? '' : teaching ? 'Teaching' : p.online || me ? 'Here' : 'Away';
            if (how) txt.appendChild(el('span', 'gs-pli__state', how));
            row.appendChild(txt);
            if (info.active && !teaching && NOTE_TEXT[p.note]) row.appendChild(el('span', 'gs-pli__note', NOTE_TEXT[p.note]));
            if (info.mayPass && !teaching && !p.left && (p.online || me)) {
                var hand = button('gs-btn--tert gs-btn--sm', me ? 'Take turn' : 'Give turn', null, function () { passTurn(p.user_id); });
                hand.setAttribute('aria-label', me ? 'Take the turn' : 'Hand ' + p.display_name + ' the turn');
                row.appendChild(hand);
            }
            box.appendChild(row);
        });
        openLayer(box, from);
        if (!box.contains(document.activeElement)) box.focus({ preventScroll: true });
    }

    document.addEventListener('click', function (e) {
        // A tap can redraw the button it hit, so a target that's gone was inside
        if (!document.contains(e.target) || e.target.closest('.gs-menu, .gs-pop, .gs-peoplepop, .gs-tray')) return;
        closeLayers();
    });
    document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape' || els.room.hidden || state.wrapOpen) return;
        if (closeLayers(true)) return;
        if (state.choosing) { state.choosing = false; redrawBridge(); }
        els.endConfirm.hidden = true;
    });

    // ---------------------------------------------------------------- Focus timer
    function renderFocus(res) {
        var f = res.status === 'active' ? res.focus : null;
        els.focus.hidden = !f;
        els.focusStop.hidden = !f || res.me !== res.host_user_id;
        if (!f) { stopFocusTick(); return; }
        // Re-sync from the server every poll (it owns the clock; seconds_left avoids timezone mix-ups)
        state.focusEndsAt = Date.now() + f.seconds_left * 1000;
        if (!state.focusTick) state.focusTick = setInterval(tickFocus, 1000);
        tickFocus();
    }
    function tickFocus() {
        var left = Math.max(0, Math.round((state.focusEndsAt - Date.now()) / 1000));
        els.focusTime.textContent = left > 0 ? Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') : 'Time’s up';
        els.focus.classList.toggle('is-due', left <= 0);
        // Due: ask the server to fire it. Every client may ask; one claims it.
        if (left <= 0 && Date.now() - state.timerAskAt > 8000 && state.sessionId) {
            state.timerAskAt = Date.now();
            var sid = state.sessionId;
            api('round_start', { session_id: sid, source: 'timer' }).catch(function () {}).then(function () { pollNow(sid); });
        }
    }
    function stopFocusTick() {
        clearInterval(state.focusTick);
        state.focusTick = null;
    }
    function startFocus(minutes) {
        var sid = state.sessionId;
        closeLayers(true);
        api('focus_start', { session_id: sid, minutes: minutes }).then(function (res) {
            if (!res.success) fail(res);
        }).catch(function () { fail(null, OFFLINE); }).then(function () { pollNow(sid); });
    }
    els.focusStop.addEventListener('click', function () {
        var sid = state.sessionId;
        api('focus_stop', { session_id: sid }).catch(function () {}).then(function () { pollNow(sid); });
    });

    // The facilitator's "who's teaching next" block → buttons only the current
    // teacher (or host) can use, and only while that turn is still open.
    function handoffPicker(json, msg) {
        var spec;
        try { spec = JSON.parse(json); } catch (e) { return null; }
        if (!spec || !Array.isArray(spec.options)) return null;

        var box = document.createElement('div');
        box.className = 'gs-handoff';
        var q = document.createElement('p');
        q.className = 'gs-handoff__q';
        q.textContent = spec.q || 'Who’s teaching next?';
        var row = document.createElement('div');
        row.className = 'gs-handoff__options';
        var note = document.createElement('p');
        note.className = 'gs-handoff__note';
        box.appendChild(q); box.appendChild(row); box.appendChild(note);

        var buttons = spec.options.map(function (name) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'ds-chip';
            b.textContent = firstName(name);
            b.dataset.name = name;
            b.addEventListener('click', function () {
                var p = (state.room.participants || []).filter(function (x) { return x.display_name === name && !x.left; })[0];
                if (!p) return;
                buttons.forEach(function (x) { x.disabled = true; });
                b.setAttribute('aria-pressed', 'true');
                passTurn(p.user_id);
            });
            row.appendChild(b);
            return b;
        });

        state.pickers.push({
            update: function (res) {
                var current = res.status === 'active' && msg.turn_id !== null && msg.turn_id === res.turn_id;
                var mayPick = current && (res.me === res.teacher_user_id || res.me === res.host_user_id);
                var teacher = (res.participants || []).filter(function (p) { return p.user_id === res.teacher_user_id; })[0];
                buttons.forEach(function (b) {
                    var p = (res.participants || []).filter(function (x) { return x.display_name === b.dataset.name; })[0];
                    b.disabled = !mayPick || !p || p.left;
                });
                box.classList.toggle('is-done', !current);
                note.textContent = !current ? 'Turn passed.'
                    : mayPick ? 'Pick who explains next.'
                    : (teacher ? firstName(teacher.display_name) : 'The teacher') + ' is picking who teaches next.';
            }
        });
        return box;
    }

    // ---------------------------------------------------------------- Sending
    function setComposerEnabled(on) {
        els.input.disabled = !on && !state.sending;
        els.sendBtn.disabled = !on;
    }

    els.composer.addEventListener('submit', function (e) {
        e.preventDefault();
        send();
    });
    els.input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    });
    els.input.addEventListener('input', function () {
        autosize();
        if (state.sendError) { state.sendError = ''; renderStatus(); }
        var now = Date.now();
        if (state.sessionId && els.input.value.trim() && now - state.typingPingAt > 2500) {
            state.typingPingAt = now;
            api('typing', { session_id: state.sessionId }).catch(function () {});
        }
    });
    function autosize() {
        els.input.style.height = 'auto';
        els.input.style.height = Math.min(els.input.scrollHeight, 160) + 'px';
    }

    function send() {
        var text = els.input.value.trim();
        var sid = state.sessionId;
        if (!text || !sid || state.sending) return;
        if (listening) stopVoice();
        state.sending = true;
        state.sendError = '';
        setComposerEnabled(false);
        api('send', { session_id: sid, message: text }).then(function (res) {
            if (!res.success) throw new Error(res.error || 'Your message didn’t send.');
            // Only now is it safe to clear: the server has it
            if (els.input.value.trim() === text) els.input.value = '';
            autosize();
            state.typingPingAt = 0;
            if (res.q_replies) askQ(sid, res.message_id);
        }).catch(function (err) {
            state.sendError = err && err.message && err.message !== 'Failed to fetch' && err.message !== 'bad response'
                ? err.message : 'Couldn’t send. Check your connection. Your message is still in the box.';
        }).then(function () {
            state.sending = false;
            setComposerEnabled(state.room && state.room.status === 'active');
            els.input.focus();
            stopPolling(); poll();
        });
    }

    // The slow half: Q's reply. The room shows "Q is thinking" from the server.
    function askQ(sid, messageId) {
        setTimeout(function () { if (state.sessionId === sid) { stopPolling(); poll(); } }, 400);
        api('reply', { session_id: sid, message_id: messageId }).then(function (res) {
            if (!res.success && state.sessionId === sid) { state.sendError = res.error || 'Q couldn’t reply just now.'; renderStatus(); }
        }).catch(function () {}).then(function () {
            if (state.sessionId === sid) { stopPolling(); poll(); }
        });
    }

    // ---------------------------------------------------------------- Turn, end, leave
    function passTurn(userId) {
        var sid = state.sessionId;
        state.choosing = false;
        state.sendError = '';
        closeLayers();
        redrawBridge();
        api('pass_turn', { session_id: sid, next_user_id: userId }).then(function (res) {
            if (!res.success) fail(res);
        }).catch(function () { fail(null, OFFLINE); }).then(function () { pollNow(sid); });
    }

    els.endNo.addEventListener('click', function () { els.endConfirm.hidden = true; els.moreBtn.focus(); });
    els.endYes.addEventListener('click', function () {
        var sid = state.sessionId;
        els.endConfirm.hidden = true;
        api('end', { session_id: sid }).then(function (res) {
            if (!res.success) fail(res);
        }).catch(function () { fail(null, OFFLINE); }).then(function () { pollNow(sid); });
    });

    els.leaveBtn.addEventListener('click', function () {
        var sid = state.sessionId;
        showLobby();
        if (sid) api('leave', { session_id: sid }).catch(function () {}).then(loadRejoin);
    });
    els.backToLobby.addEventListener('click', function () { showLobby(); });

    // ---------------------------------------------------------------- Recap
    // Q's closing card. The first member to open the ended room writes it (the
    // server claims that atomically); everyone else waits on `pending`.
    var RECAP_WAIT_MS = 5000;
    var RECAP_WAIT_TRIES = 24; // ~2 minutes: longer than the server's AI lease

    function recapRow() {
        var row = els.log.querySelector('.gs-msg--recap');
        if (!row) {
            row = el('div', 'gs-msg gs-msg--q gs-msg--recap');
            row.appendChild(qAvatar());
            var body = el('div', 'gs-msg__body');
            var head = el('div', 'gs-msg__head');
            head.appendChild(el('span', 'gs-msg__name', 'Q'));
            body.appendChild(head);
            body.appendChild(el('section', 'gs-round gs-recap'));
            row.appendChild(body);
            els.log.appendChild(row);
        }
        return row.querySelector('.gs-recap');
    }

    function loadRecap(sid, tries) {
        state.recapFor = sid;
        clearTimeout(state.recapTimer);
        var card = recapRow();
        if (!card.childElementCount) card.appendChild(el('p', 'gs-recap__wait', 'Q is writing the room’s recap…'));
        var stick = function () { els.transcript.scrollTop = els.transcript.scrollHeight; };
        stick();
        // Whoever writes the recap waits for Q. The ending's numbers don't need Q, so a
        // second ask (answered "pending" straight away) fetches those meanwhile.
        if (!tries && state.wrapAuto) setTimeout(function () {
            if (state.sessionId === sid && !state.wrapData) api('recap', { session_id: sid }).then(function (res) { if (state.sessionId === sid && res.success && !state.wrapData) gotWrap(res); }).catch(function () {});
        }, 700);
        api('recap', { session_id: sid }).then(function (res) {
            if (state.sessionId !== sid) return;
            if (!res.success) throw new Error(res.error);
            gotWrap(res);
            if (res.pending && tries < RECAP_WAIT_TRIES) {
                state.recapTimer = setTimeout(function () { loadRecap(sid, tries + 1); }, RECAP_WAIT_MS);
                return;
            }
            renderRecap(card, res);
            stick();
        }).catch(function (err) {
            if (state.sessionId !== sid) return;
            // The ending shouldn't promise a line that isn't coming
            if (state.wrapData) gotWrap({ wrap: state.wrapData.wrap, recap: { skipped: true }, pending: false, missed: state.wrapData.missed });
            card.innerHTML = '';
            card.appendChild(el('p', 'gs-recap__wait', (err && err.message) || 'Q couldn’t write the recap just now.'));
            card.appendChild(button('gs-btn--sec gs-btn--sm', 'Try again', null, function () { card.innerHTML = ''; loadRecap(sid, 0); }));
        });
    }

    // ---------------------------------------------------------------- The ending (group-wrap.js)
    function gotWrap(res) {
        if (!res.wrap || !window.GsWrap) return;
        state.wrapData = res;
        els.seeEnding.hidden = false;
        if (state.wrapOpen) state.wrapOpen.update({ recap: res.recap, pending: !!res.pending, missed: res.missed || [] });
        else if (state.wrapAuto) openWrap();
        state.wrapAuto = false;
    }
    function openWrap() {
        var d = state.wrapData, info = roomInfo(state.room);
        if (!d || state.wrapOpen) return;
        state.wrapOpen = window.GsWrap.open({
            topic: state.room.topic, wrap: d.wrap, recap: d.recap, pending: !!d.pending, missed: d.missed || [],
            people: info.people.map(function (p) {
                return { user_id: p.user_id, name: p.user_id === info.me ? 'You' : firstName(p.display_name), initial: firstName(p.display_name).charAt(0).toUpperCase(), shape: p.shape };
            }),
            onPractise: toChat,
            onClose: function () { state.wrapOpen = null; }
        });
    }
    els.seeEnding.addEventListener('click', openWrap);

    // Same hand-off the dashboard uses: review-handoff.js prefills a fresh chat
    // with the prompt (never sends it), so the student asks for themselves.
    function toChat(prompt) {
        storage(function () { sessionStorage.setItem('tm_review_prompt', JSON.stringify({ conversationId: null, prompt: prompt })); });
        location.href = 'chat';
    }

    function renderRecap(card, res) {
        var r = res.recap || { skipped: true };
        var missed = res.missed || [];
        var topic = state.room ? state.room.topic : '';
        card.innerHTML = '';
        // Nothing to sum up and nothing missed: the "session ended" panel says enough
        if (r.skipped && !missed.length) { card.closest('.gs-msg--recap').remove(); return; }

        card.appendChild(el('h2', 'gs-recap__kind', 'Recap'));
        card.setAttribute('aria-label', 'Recap');

        function section(title, node, cls) {
            var part = el('div', 'gs-recap__part' + (cls ? ' ' + cls : ''));
            part.appendChild(el('h3', 'gs-recap__title', title));
            part.appendChild(node);
            card.appendChild(part);
        }
        if (!r.skipped) {
            if (r.covered && r.covered.length) {
                var ul = el('ul', 'gs-recap__list');
                r.covered.forEach(function (c) { ul.appendChild(el('li', null, c)); });
                section('What the room worked through', ul);
            }
            if (r.stuck) section('Where it got stuck', el('p', 'gs-recap__text', r.stuck));
            if (r.mine) section('For you', el('p', 'gs-recap__text', r.mine), 'is-you');
            if (r.next) section('Before next time', el('p', 'gs-recap__q', r.next));
        }
        if (missed.length) {
            var list = el('ul', 'gs-recap__missed');
            missed.forEach(function (m) {
                var li = el('li', 'gs-recap__miss');
                li.appendChild(el('span', 'gs-recap__text', m.question));
                var btn = button('gs-btn--sec gs-btn--sm', 'Try again', null, function () {
                    toChat('In my group study session on ' + topic + ' I got this one wrong: "' + m.question + '" Ask me it again so I can have another go.');
                });
                li.appendChild(btn);
                list.appendChild(li);
            });
            section(missed.length === 1 ? 'The round you missed' : 'Rounds you missed', list);
        }

        var foot = el('div', 'gs-recap__foot');
        foot.appendChild(el('span', 'gs-recap__hint', missed.length ? 'These also wait for you on your dashboard.' : 'Keep going on your own with the tutor.'));
        var go = button('gs-btn--pri gs-btn--sm', 'Keep going in chat', null, function () {
            toChat('I just finished a group study session on ' + topic + '.'
                + (r.stuck ? ' This is where we got stuck: ' + r.stuck : '')
                + ' Can you help me work through it?');
        });
        var actions = el('div', 'gs-recap__actions');
        actions.appendChild(go);
        foot.appendChild(actions);
        card.appendChild(foot);
    }

    // ---------------------------------------------------------------- Invite
    function copy(text, btn, done) {
        var label = btn.querySelector('span') || btn;
        var original = label.textContent;
        var finish = function () { label.textContent = done; setTimeout(function () { label.textContent = original; }, 1500); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(finish).catch(function () {});
    }
    function inviteLink() {
        return location.origin + location.pathname.replace(/\.php$/, '') + '?code=' + (state.room ? state.room.join_code : '');
    }
    els.copyCode.addEventListener('click', function () { copy(state.room.join_code, els.copyCode, 'Copied'); });
    els.copyLink.addEventListener('click', function () { copy(inviteLink(), els.copyLink, 'Link copied'); });

    // ---------------------------------------------------------------- Voice (read aloud + voice typing)
    var audio = null, speakingBtn = null;
    function speakButton(content) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'gs-msg__speak';
        b.setAttribute('aria-label', 'Read aloud');
        b.innerHTML = '<svg class="ds-i"><use href="#i-volume"/></svg>';
        var text = content.replace(HANDOFF_RE, '').replace(/```[\s\S]*?```/g, '').replace(/\*/g, '').trim();
        b.addEventListener('click', function () { speak(text, b); });
        return b;
    }
    function setSpeaking(btn, on) {
        if (!btn) return;
        btn.setAttribute('aria-label', on ? 'Stop reading' : 'Read aloud');
        btn.querySelector('use').setAttribute('href', on ? '#i-stop' : '#i-volume');
    }
    function stopSpeaking() {
        if (audio) { audio.pause(); audio = null; }
        if (window.speechSynthesis) window.speechSynthesis.cancel();
        setSpeaking(speakingBtn, false);
        speakingBtn = null;
    }
    function speak(text, btn) {
        if (speakingBtn === btn) { stopSpeaking(); return; }
        stopSpeaking();
        speakingBtn = btn;
        setSpeaking(btn, true);
        fetch('api/tts.php', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: text }) })
            .then(function (r) { return r.json(); })
            .then(function (d) {
                if (speakingBtn !== btn) return;
                if (!d.success || !d.audio) throw new Error('no audio');
                var bytes = Uint8Array.from(atob(d.audio), function (c) { return c.charCodeAt(0); });
                audio = new Audio(URL.createObjectURL(new Blob([bytes], { type: d.contentType || 'audio/mpeg' })));
                audio.onended = stopSpeaking;
                return audio.play();
            })
            .catch(function () {
                if (speakingBtn !== btn || !window.speechSynthesis) { if (speakingBtn === btn) stopSpeaking(); return; }
                var u = new SpeechSynthesisUtterance(text);
                u.onend = u.onerror = stopSpeaking;
                window.speechSynthesis.speak(u);
            });
    }

    var Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    var recognition = null, listening = false, baseText = '';
    if (Recognition) {
        recognition = new Recognition();
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = document.documentElement.lang === 'en' ? 'en-US' : (navigator.language || 'en-US');
        recognition.onstart = function () {
            listening = true;
            baseText = els.input.value ? els.input.value.trim() + ' ' : '';
            els.micBtn.setAttribute('aria-pressed', 'true');
        };
        recognition.onresult = function (e) {
            var said = '';
            for (var i = 0; i < e.results.length; i++) said += e.results[i][0].transcript;
            els.input.value = baseText + said;
            autosize();
        };
        recognition.onend = recognition.onerror = function () {
            listening = false;
            els.micBtn.setAttribute('aria-pressed', 'false');
        };
    } else {
        els.micBtn.hidden = true;
    }
    function stopVoice() {
        stopSpeaking();
        if (listening && recognition) { try { recognition.stop(); } catch (e) {} }
    }
    els.micBtn.addEventListener('click', function () {
        if (!recognition) return;
        if (listening) recognition.stop();
        else { try { recognition.start(); } catch (e) {} }
    });

    // ---------------------------------------------------------------- Boot
    var params = new URLSearchParams(location.search);
    var inviteCode = (params.get('code') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    var savedRoom = Number(storage(function () { return sessionStorage.getItem(ROOM_KEY); })) || 0;
    if (inviteCode) {
        history.replaceState(null, '', location.pathname);
        els.codeInput.value = inviteCode;
        joinByCode(inviteCode);
    } else if (savedRoom) {
        enterRoom(savedRoom); // a refresh drops you back in the same room
    } else {
        loadRejoin();
    }
})();
