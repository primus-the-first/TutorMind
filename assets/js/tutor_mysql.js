const DEBUG = false; // Set to true during development to enable verbose logging

// ============================================================
// PomodoroManager — countdown timer with quiz trigger on complete
// ============================================================
class PomodoroManager {
    constructor() {
        this.duration  = 25 * 60; // seconds
        this.remaining = this.duration;
        this.timer     = null;
        this.running   = false;
        this.mode      = 'standard'; // off | gentle | standard | challenge
        this.onComplete = null;      // callback(mode) fired when timer hits 0
    }

    start() {
        if (this.running) return;
        this.running = true;
        this.timer   = setInterval(() => this._tick(), 1000);
        document.getElementById('pomodoroTrigger')?.classList.add('pomo-running');
    }

    pause() {
        clearInterval(this.timer);
        this.running = false;
        document.getElementById('pomodoroTrigger')?.classList.remove('pomo-running');
    }

    reset() {
        this.pause();
        this.remaining = this.duration;
        this._updateUI();
    }

    setDuration(minutes) {
        this.duration = minutes * 60;
        this.reset();
    }

    setMode(mode) { this.mode = mode; }

    _tick() {
        if (this.remaining > 0) {
            this.remaining--;
            this._updateUI();
        }
        if (this.remaining <= 0) {
            this.pause();
            this._notifyComplete();
        }
    }

    _notifyComplete() {
        if (this.mode !== 'off' && typeof this.onComplete === 'function') {
            this.onComplete(this.mode);
        }
        // Save session to server (fire-and-forget)
        const convId = document.getElementById('conversation_id')?.value;
        fetch('api/quiz.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                action: 'save_session',
                conversation_id:  convId ? parseInt(convId) : null,
                duration_minutes: Math.round(this.duration / 60),
                mode: this.mode,
            })
        }).catch(() => {}); // silent fail
    }

    _updateUI() {
        const mins    = String(Math.floor(this.remaining / 60)).padStart(2, '0');
        const secs    = String(this.remaining % 60).padStart(2, '0');
        const timeStr = `${mins}:${secs}`;
        const display = document.getElementById('pomodoroDisplay');
        const ringTxt = document.getElementById('pomodoroRingText');
        if (display) display.textContent = timeStr;
        if (ringTxt) ringTxt.textContent = timeStr;

        // SVG ring: circumference ≈ 263.9 (r=42)
        const ring = document.getElementById('pomodoroRingFill');
        if (ring) {
            const circumference = 2 * Math.PI * 42;
            ring.style.strokeDashoffset = circumference * (1 - this.remaining / this.duration);
        }
    }

    init() {
        const trigger      = document.getElementById('pomodoroTrigger');
        const panel        = document.getElementById('pomodoroPanel');
        const closeBtn     = document.getElementById('pomodoroClose');
        const startBtn     = document.getElementById('pomodoroStartBtn');
        const pauseBtn     = document.getElementById('pomodoroPauseBtn');
        const resetBtn     = document.getElementById('pomodoroResetBtn');
        const durationSel  = document.getElementById('pomodoroDuration');
        const modeSel      = document.getElementById('pomodoroQuizMode');

        // Initialise ring dasharray
        const ring = document.getElementById('pomodoroRingFill');
        if (ring) ring.style.strokeDasharray = String(2 * Math.PI * 42);

        this._updateUI();

        trigger?.addEventListener('click', (e) => {
            e.stopPropagation();
            panel?.classList.toggle('hidden');
        });
        closeBtn?.addEventListener('click', () => panel?.classList.add('hidden'));

        // Close panel when clicking outside
        document.addEventListener('click', (e) => {
            if (panel && !panel.classList.contains('hidden') &&
                !panel.contains(e.target) && !trigger?.contains(e.target)) {
                panel.classList.add('hidden');
            }
        });

        startBtn?.addEventListener('click', () => {
            this.start();
            startBtn.style.display = 'none';
            if (pauseBtn) pauseBtn.style.display = '';
        });

        pauseBtn?.addEventListener('click', () => {
            this.pause();
            if (startBtn) startBtn.style.display = '';
            pauseBtn.style.display = 'none';
        });

        resetBtn?.addEventListener('click', () => {
            this.reset();
            if (startBtn) startBtn.style.display = '';
            if (pauseBtn) pauseBtn.style.display = 'none';
        });

        durationSel?.addEventListener('change', () => {
            this.setDuration(parseInt(durationSel.value, 10));
        });

        modeSel?.addEventListener('change', () => {
            this.setMode(modeSel.value);
        });
    }
}

// ============================================================
// QuizManager — fetch question from API, display modal, grade
// Markup: #recall-modal in tutor_mysql.php. Styles: tm-chat.css §11.
// ============================================================
const RECALL_MODE_LABELS = {
    gentle:    'Gentle recall: pick the answer',
    standard:  'Standard recall: a short answer',
    challenge: 'Challenge: explain it in your own words'
};
const RECALL_SUBMIT_LABEL = 'Check my answer';

class QuizManager {
    constructor() {
        this.quizId       = null;
        this.questionType = null;
        this.selectedOpt  = null;
        this.returnFocus  = null;
    }

    async start(mode) {
        const convId = document.getElementById('conversation_id')?.value;
        if (!convId) return; // no active conversation, skip quietly

        this._showModal(mode);
        this._blurMessages();

        try {
            const resp = await fetch('api/quiz.php', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'generate', conversation_id: parseInt(convId), mode })
            });
            const data = await resp.json();

            if (!data.success) {
                this._hideModal();
                if (data.not_ready) {
                    const missing = data.missing ?? [];
                    const contactLabels = { analogy: 'connect it to something familiar', build: 'try building an example', predict: 'make a prediction' };
                    const nudge = missing.length
                        ? `Keep going — ${contactLabels[missing[0]] || 'engage a bit more'} before we test recall!`
                        : 'Keep going — a little more engagement before we test recall!';
                    window.showCopyToast(nudge, 'info');
                } else if (!data.skip) {
                    // A hard failure (DB/AI error), not just "not enough context yet" —
                    // previously this closed the modal with zero explanation.
                    window.showCopyToast("Couldn't prepare a recall question this time.", 'error');
                }
                return;
            }

            this.quizId       = data.quiz_id;
            this.questionType = data.question_type;
            this._displayQuestion(data);
        } catch (err) {
            if (DEBUG) console.error('QuizManager.start error:', err);
            window.showCopyToast("Couldn't prepare a recall question this time.", 'error');
            this._hideModal();
        }
    }

    _showModal(mode) {
        const el = (id) => document.getElementById(id);
        const modal = el('recall-modal');
        if (!modal) return;

        el('recallQuizModeLabel').textContent = RECALL_MODE_LABELS[mode] || RECALL_MODE_LABELS.standard;
        el('recallQuestionPhase').classList.remove('hidden');
        el('recallResultPhase').classList.add('hidden');
        el('recallLoading').classList.remove('hidden');
        el('recallQuestionText').classList.add('hidden');
        el('recallOptions').classList.add('hidden');
        el('recallAnswerArea').classList.add('hidden');

        // The branded Orbit Dot, not an icon-font spinner
        const orbit = modal.querySelector('.tm-recall__orbit');
        if (orbit && !orbit.firstChild && typeof TmLoader !== 'undefined') orbit.innerHTML = TmLoader.inlineHTML();

        // Every quiz starts from a clean submit button (a previous grade used to
        // leave it disabled, or as a bare spinner with no label)
        const submitBtn = el('recallSubmitBtn');
        submitBtn.disabled = true;
        submitBtn.textContent = RECALL_SUBMIT_LABEL;

        this.selectedOpt = null;
        this.returnFocus = document.activeElement;
        modal.classList.remove('hidden');
        modal.querySelector('.tm-recall__card')?.focus({ preventScroll: true });
    }

    _displayQuestion(data) {
        const el = (id) => document.getElementById(id);

        el('recallLoading').classList.add('hidden');
        const qt = el('recallQuestionText');
        qt.textContent = data.question;
        qt.classList.remove('hidden');

        if (data.question_type === 'recognition' && Array.isArray(data.options)) {
            const container = el('recallOptions');
            container.innerHTML = '';
            data.options.forEach((opt, i) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'tm-recall__opt';
                btn.setAttribute('aria-pressed', 'false');
                const key = document.createElement('span');
                key.className = 'tm-recall__key';
                key.setAttribute('aria-hidden', 'true');
                key.textContent = String.fromCharCode(65 + i);
                const text = document.createElement('span');
                text.textContent = opt;
                btn.append(key, text);
                btn.addEventListener('click', () => {
                    container.querySelectorAll('.tm-recall__opt').forEach(b => b.setAttribute('aria-pressed', 'false'));
                    btn.setAttribute('aria-pressed', 'true');
                    this.selectedOpt = opt;
                    el('recallSubmitBtn').disabled = false;
                });
                container.appendChild(btn);
            });
            container.classList.remove('hidden');
        } else {
            const input = el('recallAnswerInput');
            input.value = '';
            el('recallAnswerArea').classList.remove('hidden');
            // Desktop: straight into the box. Phones: no keyboard over the question.
            if (window.matchMedia('(pointer: fine)').matches) input.focus({ preventScroll: true });
        }
    }

    async _submitAnswer() {
        const el        = (id) => document.getElementById(id);
        const submitBtn = el('recallSubmitBtn');
        if (submitBtn.disabled) return;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Checking…';

        const answer = this.questionType === 'recognition'
            ? this.selectedOpt ?? ''
            : (el('recallAnswerInput')?.value ?? '');

        try {
            const resp = await fetch('api/quiz.php', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'grade', quiz_id: this.quizId, user_answer: answer })
            });
            const data = await resp.json();
            if (!data.success) throw new Error(data.error || 'Grade failed');
            this._showResult(data);
        } catch (err) {
            if (DEBUG) console.error('QuizManager._submitAnswer error:', err);
            // Keep their answer on screen so they can try again (this used to
            // close the modal without a word, losing what they'd written)
            submitBtn.disabled = false;
            submitBtn.textContent = RECALL_SUBMIT_LABEL;
            window.showCopyToast("Couldn't check that answer — try again in a moment.", 'error');
        }
    }

    _showResult(data) {
        const el = (id) => document.getElementById(id);

        el('recallQuestionPhase').classList.add('hidden');
        el('recallResultPhase').classList.remove('hidden');

        const pct = Math.max(0, Math.min(100, Math.round((data.score ?? 0) * 100)));
        el('recallVerdict').textContent = pct >= 75 ? 'Strong recall' : pct >= 40 ? 'Partly there' : 'Worth another pass';
        el('recallFeedback').textContent = data.feedback ?? '';
        el('recallContextSnippet').textContent = data.context_snippet ?? '';

        // Draw the arch to the score (Bridge Draw); the keystone lands for strong recall
        const meter = el('recallScoreBadge');
        const fill  = el('recallMeterFill');
        const value = el('recallScoreValue');
        meter.classList.remove('is-strong');
        fill.style.transition = 'none';
        fill.style.strokeDashoffset = '100';
        void fill.getBoundingClientRect();          // commit the empty arch before animating
        fill.style.transition = '';
        requestAnimationFrame(() => {
            fill.style.strokeDashoffset = String(100 - pct);
            meter.classList.toggle('is-strong', pct >= 75);
        });
        meter.setAttribute('role', 'img');
        meter.setAttribute('aria-label', `Recall score: ${pct}%`);

        // Count the number up alongside the arch
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (reduce) {
            value.textContent = `${pct}%`;
        } else {
            const start = performance.now() + 150, dur = 1100;
            const ease = (t) => 1 - Math.pow(1 - t, 3);
            const tick = (now) => {
                const t = Math.min(1, Math.max(0, (now - start) / dur));
                value.textContent = `${Math.round(ease(t) * pct)}%`;
                if (t < 1) requestAnimationFrame(tick);
            };
            value.textContent = '0%';
            requestAnimationFrame(tick);
        }

        this._unblurMessages();
        el('recallDoneBtn')?.focus({ preventScroll: true });
    }

    _hideModal() {
        const modal = document.getElementById('recall-modal');
        if (!modal || modal.classList.contains('hidden')) return;
        modal.classList.add('hidden');
        this._unblurMessages();
        if (this.returnFocus && document.contains(this.returnFocus)) this.returnFocus.focus({ preventScroll: true });
        this.returnFocus = null;
    }

    _blurMessages() {
        document.querySelectorAll('.message.ai .message-content').forEach(el => el.classList.add('recall-blurred'));
    }

    _unblurMessages() {
        document.querySelectorAll('.message.ai .message-content').forEach(el => el.classList.remove('recall-blurred'));
    }

    init() {
        const el = (id) => document.getElementById(id);
        el('recallSkipBtn')?.addEventListener('click',  () => this._hideModal());
        el('recallDoneBtn')?.addEventListener('click',  () => this._hideModal());
        el('recallSubmitBtn')?.addEventListener('click', () => this._submitAnswer());

        // Bound once here (it used to be re-added on every question)
        const input = el('recallAnswerInput');
        input?.addEventListener('input', () => {
            el('recallSubmitBtn').disabled = input.value.trim().length < 4;
        });
        // Ctrl/Cmd+Enter sends a written answer
        input?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this._submitAnswer(); }
        });

        // Esc puts the quiz away; Tab stays inside it
        el('recall-modal')?.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { e.preventDefault(); this._hideModal(); return; }
            if (e.key !== 'Tab') return;
            const card = el('recall-modal').querySelector('.tm-recall__card');
            const items = [...card.querySelectorAll('button, textarea')]
                .filter(b => !b.disabled && b.getClientRects().length);
            if (!items.length) return;
            const first = items[0], last = items[items.length - 1];
            if (e.shiftKey && (document.activeElement === first || document.activeElement === card)) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        });
    }
}

document.addEventListener('DOMContentLoaded', async () => {
    const tutorForm = document.getElementById('tutorForm');
    const questionInput = document.getElementById('question');
    // The input pill shows mic/voice-mode when empty, a send button once
    // there's text. Visibility is set as inline display here (the stylesheet
    // carries no `display` rules for these two controls). Setting
    // questionInput.value programmatically doesn't fire 'input', so every such
    // call site — mic dictation, quick-start, suggestion pills, clearing after
    // send — calls this directly. Function declaration: hoisted, callable from
    // anywhere in this scope.
    function syncPillHasText() {
        const row = document.getElementById('inputPillRow');
        if (!row || !questionInput) return;
        const hasText = questionInput.value.trim().length > 0;
        row.classList.toggle('has-text', hasText);
        const voiceCluster = row.querySelector('.voice-cluster');
        const submitBtn = document.getElementById('ai-submit-btn');
        if (voiceCluster) voiceCluster.style.display = hasText ? 'none' : 'flex';
        if (submitBtn) submitBtn.style.display = hasText ? 'flex' : 'none';
        // Last, because swapping the buttons changes the width the text wraps in.
        resizeQuestionInput();
    }

    // Grow the box to fit its text; past 200px it scrolls instead.
    function resizeQuestionInput() {
        questionInput.style.height = 'auto';
        const height = questionInput.scrollHeight;
        if (height) questionInput.style.height = `${height}px`;
        questionInput.style.overflowY = height > 200 ? 'auto' : 'hidden';
    }
    // Set by a widget's silent auto-reply (e.g. tm-check's continue-the-lesson
    // ping) so the submit handler skips the redundant visible user bubble.
    let silentNextSubmit = false;
    // Start page state: 'open' (a question is waiting) or 'fresh' (nothing open).
    let startMode = document.body.dataset.start === 'open' ? 'open' : 'fresh';
    let openModeLoadPromise = null;
    let openModeSubmitPending = false;
    // Declared up here: syncOpenQuestion() already runs while the page's own messages
    // are being set up, long before the function that uses this timer is reached.
    let historyDotRefreshTimer = null;

    // Flip the start page between the "where you left off" view and the fresh
    // view, keeping the composer placeholder and amber edge in step.
    function setStartMode(mode) {
        startMode = mode === 'open' ? 'open' : 'fresh';
        document.body.dataset.start = startMode;
        const empty = document.body.classList.contains('chat-empty');
        if (empty) {
            document.body.classList.toggle('tm-awaiting', startMode === 'open');
        }
        if (questionInput) {
            const awaiting = empty ? startMode === 'open' : document.body.classList.contains('tm-awaiting');
            questionInput.placeholder = awaiting ? 'Have a guess' : 'Type or paste it';
        }
    }

    function openQuestionConversationId() {
        return document.body.dataset.openConversation || '';
    }

    function isOpenStart() {
        return document.body.classList.contains('chat-empty')
            && startMode === 'open'
            && !conversationIdInput.value;
    }

    // Put the open start page back exactly as it was after a chat failed to load.
    // Never touches the composer: whatever the student typed stays there.
    function restoreStartAfterFailedOpen() {
        if (window.TMWidgets) window.TMWidgets.dismiss();
        document.body.classList.add('chat-empty');
        document.body.classList.remove('tm-loading-chat', 'tm-thinking', 'tm-encoded');
        if (welcomeScreen) {
            welcomeScreen.style.display = 'flex';
            if (welcomeScreen.parentElement !== chatMessages) {
                chatMessages.innerHTML = '';
                chatMessages.appendChild(welcomeScreen);
            }
        }
        if (conversationIdInput) conversationIdInput.value = '';
        if (conversationTitleEl) {
            conversationTitleEl.textContent = 'TutorMind';
            conversationTitleEl.style.display = 'none';
        }
        const chip = document.getElementById('contactChip');
        if (chip) chip.style.display = 'none';
        setStartMode('open');
        highlightActiveConversation(null);
        history.replaceState({}, '', `${getBasePath()}/chat`);
    }

    // In open mode, the first message answers the waiting question inside its
    // own chat: load that conversation before sending, and only once it is on
    // screen let the normal send go ahead.
    async function ensureOpenConversationLoaded() {
        if (!isOpenStart()) return true;
        const id = openQuestionConversationId();
        if (!id) return true;
        if (openModeLoadPromise) return openModeLoadPromise;
        openModeLoadPromise = (async () => {
            const ok = await loadConversation(id);
            if (ok) {
                setStartMode('fresh');
            } else {
                restoreStartAfterFailedOpen();
            }
            return ok;
        })().finally(() => { openModeLoadPromise = null; });
        return openModeLoadPromise;
    }

    // A dashboard handoff always starts a fresh chat; review-handoff.js (loaded
    // after this script) reads the same key just after us and removes it.
    try {
        if (sessionStorage.getItem('tm_review_prompt')) setStartMode('fresh');
    } catch (e) { /* storage blocked */ }
    // tm-check questions already answered correctly earlier in the current
    // conversation (rebuilt from history on load) so re-rendering the widget
    // shows the locked/solved state instead of resetting it. See finalizeMessage().
    let solvedCheckQuestions = new Set();
    // Matches the exact echo text tm-widgets.js sends for a correct tm-check tap
    // (assets/js/tm-widgets.js buildCheck()) — used to recover which question it
    // was for, and to recognize+hide that echo when replaying history.
    function extractSolvedCheckQuestion(text) {
        if (!text) return null;
        const m = /^For the check "([\s\S]+?)", I chose "[\s\S]+" — the correct answer\.$/.exec(text.trim());
        return m ? m[1] : null;
    }
    // tm-chips questions already answered earlier in the conversation (question ->
    // chosen option text), mirroring solvedCheckQuestions above but keyed by the
    // actual pick since chips have no single "correct" answer to fall back on.
    let solvedChipChoices = new Map();
    // Matches the exact echo text tm-widgets.js sends for a tm-chips pick
    // (assets/js/tm-widgets.js buildChips()).
    function extractSolvedChipChoice(text) {
        if (!text) return null;
        const m = /^For the question "([\s\S]+?)", I chose "([\s\S]+)"\.$/.exec(text.trim());
        return m ? { question: m[1], choice: m[2] } : null;
    }
    // tm-task answers already submitted earlier in the conversation (question ->
    // the freeform answer text), same idea as solvedCheckQuestions/solvedChipChoices.
    let solvedTaskAnswers = new Map();
    // Matches the exact echo text tm-widgets.js sends for a tm-task submission
    // (assets/js/tm-widgets.js buildTask()). The answer is NOT quote-wrapped (it may
    // contain quotes itself), so it's everything after "I answered: " to the end —
    // the /s flag lets "." match newlines so multi-line answers aren't truncated.
    function extractSolvedTaskAnswer(text) {
        if (!text) return null;
        const m = /^For the task "([\s\S]+?)", I answered: ([\s\S]+)$/s.exec(text.trim());
        // The note tm-widgets.js adds about a drawn guess is for the tutor, not part of the answer
        return m ? { question: m[1], answer: m[2].replace(/\n\n\[On the chart I guessed [^\]\n]*\]$/, '') } : null;
    }
    // tm-order / tm-cloze / tm-path / tm-code completions (question -> what the
    // student did). One shared echo shape, sent by tm-widgets.js answered().
    let solvedExercises = new Map();
    function extractSolvedExercise(text) {
        if (!text) return null;
        const m = /^For the exercise "([\s\S]+?)", ([\s\S]+)$/s.exec(text.trim());
        return m ? { question: m[1], detail: m[2] } : null;
    }
    function isSilentWidgetEcho(text) {
        return !!(extractSolvedCheckQuestion(text) || extractSolvedChipChoice(text)
            || extractSolvedTaskAnswer(text) || extractSolvedExercise(text));
    }
    // Code block header labels: the fence tag as a person would say it. Declared
    // up here, not beside addCopyButtonsToCodeBlocks(): hydrateMessages() runs
    // during setup below, and a const read before its line throws (TDZ) —
    // which aborts the rest of setup (rename, etc.).
    const CODE_LANGUAGE_NAMES = {
        js: 'JavaScript', javascript: 'JavaScript', jsx: 'JSX', ts: 'TypeScript', typescript: 'TypeScript',
        tsx: 'TSX', py: 'Python', python: 'Python', java: 'Java', c: 'C', cpp: 'C++', 'c++': 'C++',
        cs: 'C#', csharp: 'C#', go: 'Go', rust: 'Rust', rs: 'Rust', rb: 'Ruby', ruby: 'Ruby', php: 'PHP',
        swift: 'Swift', kotlin: 'Kotlin', kt: 'Kotlin', r: 'R', sql: 'SQL', html: 'HTML', xml: 'XML',
        css: 'CSS', scss: 'SCSS', json: 'JSON', yaml: 'YAML', yml: 'YAML', md: 'Markdown', markdown: 'Markdown',
        sh: 'Shell', bash: 'Bash', shell: 'Shell', zsh: 'Shell', powershell: 'PowerShell', ps1: 'PowerShell',
        matlab: 'MATLAB', latex: 'LaTeX', tex: 'LaTeX', dart: 'Dart', scala: 'Scala', lua: 'Lua',
        haskell: 'Haskell', text: 'Text', plaintext: 'Text', txt: 'Text'
    };
    // Monoline copy/check marks in the widget icon style (round caps, one weight)
    const CODE_COPY_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5"/><path d="M15.5 8.5V6.5A2.5 2.5 0 0 0 13 4H6.5A2.5 2.5 0 0 0 4 6.5V13a2.5 2.5 0 0 0 2.5 2.5h2"/></svg>';
    const CODE_COPIED_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 13l5 5L20 6"/></svg>';
    const chatMessages = document.getElementById('chat-container');
    const conversationIdInput = document.getElementById('conversation_id');
    const submitBtn = document.getElementById('ai-submit-btn');
    const fileInput = document.getElementById('file-attachment');
    const attachmentPreviewArea = document.getElementById('attachment-preview-area');
    const newChatBtn = document.getElementById('newChatBtn');
    const chatHistoryContainer = document.getElementById('chat-history-container');

    // --- Opening chats fast ---
    // The server answers get_conversation in ~2 ms; the wait is the network (a fresh
    // HTTPS connection to the host measured 3-4 s, a warm one ~0.35 s). So a chat's data
    // is fetched when the pointer rests on it in the list, and kept for this visit.
    // Staying correct needs one rule, not a hook on every way a chat can change: a chat
    // only changes while it's open, so leaving it (another chat or a new one) forgets it,
    // as do rename, delete and five minutes' age.
    const convoCache = new Map(); // String(id) -> { at, promise }
    const CONVO_CACHE_MS = 5 * 60 * 1000;
    let convoLoadSeq = 0;         // the latest open request; an older answer arriving late is dropped

    function forgetConversation(id) {
        if (id) convoCache.delete(String(id));
    }

    function fetchConversation(id) {
        const key = String(id);
        const hit = convoCache.get(key);
        if (hit && Date.now() - hit.at < CONVO_CACHE_MS) return hit.promise;
        const promise = (async () => {
            const response = await fetch(`${getBasePath()}/includes/server_mysql.php?action=get_conversation&id=${encodeURIComponent(key)}`, {
                method: 'GET',
                credentials: 'include',
                headers: { 'Accept': 'application/json' }
            });
            const text = await response.text();
            let result;
            try {
                result = JSON.parse(text);
            } catch (e) {
                console.error('Failed to parse JSON:', response.status, text.substring(0, 300));
                throw new Error(response.ok ? 'Invalid server response' : `Server error: ${response.status}`);
            }
            if (!response.ok || !result.success) {
                throw new Error(`Server error: ${response.status} - ${result.error || result.debug || response.statusText}`);
            }
            return result;
        })();
        convoCache.set(key, { at: Date.now(), promise });
        promise.catch(() => convoCache.delete(key)); // never keep a failure
        return promise;
    }

    // Preload a chat when the pointer rests on it (or a finger touches it) in either list
    let convoHoverTimer = null;
    const historyLinkFrom = (target) => target && target.closest ? target.closest('.history-item a[data-conversation-id]') : null;
    const preloadConversation = (link) => {
        const id = link.dataset.conversationId;
        if (id && String(id) !== String(conversationIdInput.value)) fetchConversation(id).catch(() => {});
    };
    document.addEventListener('pointerover', (e) => {
        const link = historyLinkFrom(e.target);
        if (!link) return;
        clearTimeout(convoHoverTimer);
        convoHoverTimer = setTimeout(() => preloadConversation(link), 120);
    });
    document.addEventListener('pointerout', (e) => {
        if (historyLinkFrom(e.target)) clearTimeout(convoHoverTimer);
    });
    document.addEventListener('touchstart', (e) => {
        const link = historyLinkFrom(e.target);
        if (link) preloadConversation(link);
    }, { passive: true });
    const menuToggle = document.getElementById('menu-toggle');
    const sidebar = document.getElementById('sidebar');
    const userAccountTrigger = document.getElementById('user-account-trigger');
    const userAccountMenu = document.getElementById('user-account-menu');
    const userAccountChevron = document.getElementById('user-account-chevron');
    const darkModeToggle = document.getElementById('darkModeToggle');
    const welcomeScreen = document.getElementById('welcome-screen');
    const conversationTitleEl = document.getElementById('conversation-title');

    // --- Apply legibility from localStorage immediately (before settings load) ---
    const savedLegibility = localStorage.getItem('legibility');
    if (savedLegibility) {
        const scale = parseInt(savedLegibility) / 100;
        document.documentElement.style.setProperty('--legibility-scale', scale);
        document.documentElement.style.setProperty('--legibility-line-height', `${1.5 + (scale - 1) * 0.4}`);
    }

    // --- Settings Manager ---
    window.settingsManager = new SettingsManager();
    window.settingsManager.init();

    // Load settings in the background. Don't await: everything below (every
    // button, the composer, send) used to wait on this request, so the chat
    // ignored clicks for as long as it took (~1s+). What it applies is cosmetic
    // and already server-rendered where it matters (dark mode), and open()
    // shows its own loader if Settings is opened before this lands.
    window.settingsManager.loadSettings({ quiet: true });

    // --- Load chat history on page load ---
    // --- Load chat history on page load ---
    // Check if history is already SSR rendered
    if (chatHistoryContainer.children.length === 0) {
        loadChatHistory();
    }

    // --- Smart Scroll System ---
    // Tracks whether user has manually scrolled up, preventing auto-scroll from fighting them
    let userHasScrolledUp = false;
    const SCROLL_THRESHOLD = 100; // pixels from bottom to consider "at bottom"

    // Create scroll-to-bottom button
    const scrollToBottomBtn = document.createElement('button');
    scrollToBottomBtn.className = 'scroll-to-bottom-btn';
    scrollToBottomBtn.innerHTML = '<i class="fas fa-arrow-down"></i>';
    scrollToBottomBtn.title = 'Scroll to bottom';
    scrollToBottomBtn.style.display = 'none';
    chatMessages.parentElement.appendChild(scrollToBottomBtn);

    scrollToBottomBtn.addEventListener('click', () => {
        userHasScrolledUp = false;
        releaseScrollHold();
        chatMessages.scrollTo({ top: chatMessages.scrollHeight, behavior: 'smooth' });
        scrollToBottomBtn.classList.remove('visible');
        setTimeout(() => { scrollToBottomBtn.style.display = 'none'; }, 200);
    });

    // Show or hide the scroll-to-bottom button from where the view is now
    function syncScrollButton() {
        const distanceFromBottom = chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight;
        if (distanceFromBottom > SCROLL_THRESHOLD) {
            userHasScrolledUp = true;
            scrollToBottomBtn.style.display = 'flex';
            requestAnimationFrame(() => scrollToBottomBtn.classList.add('visible'));
        } else {
            userHasScrolledUp = false;
            scrollToBottomBtn.classList.remove('visible');
            setTimeout(() => { scrollToBottomBtn.style.display = 'none'; }, 200);
        }
    }

    // Detect user scroll
    chatMessages.addEventListener('scroll', syncScrollButton);

    // While a fresh reply types out the view stays where the student is reading:
    // following the text down the page would carry them past the explanation
    // before they've read it (and past the question that is about to open).
    // scrollHoldEl is that reply; the hold ends with the student's next message,
    // or when they tap scroll-to-bottom. Only the reply's own wrapper counts, so a
    // chat switch (which removes it) drops the hold by itself.
    let scrollHoldEl = null;

    function releaseScrollHold() {
        if (!scrollHoldEl) return;
        scrollHoldEl.style.minHeight = '';
        scrollHoldEl = null;
    }

    // Park the view on the question that was just asked, with room under it for the
    // reply to grow into, and hold there. A reply with no question above it (the
    // answer to a widget) just holds where the view is.
    function holdForReply(replyEl) {
        releaseScrollHold();
        scrollHoldEl = replyEl;
        // The "thinking" row is still in the page here (it's removed in the send
        // flow's finally block); hide it now so the measurements below are final.
        const thinking = document.getElementById('typing-indicator');
        if (thinking) thinking.style.display = 'none';
        let prev = replyEl.previousElementSibling;
        if (prev === thinking) prev = prev.previousElementSibling;
        if (!prev || !prev.classList.contains('user')) return;
        replyEl.style.minHeight = chatMessages.clientHeight + 'px';
        const anchor = prev.offsetHeight < chatMessages.clientHeight * 0.4 ? prev : replyEl;
        const top = chatMessages.scrollTop + anchor.getBoundingClientRect().top - chatMessages.getBoundingClientRect().top - 16;
        chatMessages.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }

    // Smart scroll function - only scrolls if user hasn't scrolled up
    function smartScrollToBottom(force) {
        if (scrollHoldEl && !scrollHoldEl.isConnected) scrollHoldEl = null;
        if (scrollHoldEl && !force) return;
        if (force || !userHasScrolledUp) {
            chatMessages.scrollTo({ top: chatMessages.scrollHeight, behavior: 'smooth' });
        }
    }

    // --- Initial State ---
    // If there's an active conversation ID (from URL/PHP), load it.
    if (conversationIdInput.value) {
        // Check if messages are already SSR rendered
        const existingMessages = chatMessages.querySelectorAll('.message');
        if (existingMessages.length > 0) {
            // Hydrate existing messages (attach listeners)
            if (DEBUG) console.log('Hydrating SSR messages...');
            hydrateMessages();
            // Scroll to bottom instantly on initial load (no animation)
            chatMessages.scrollTop = chatMessages.scrollHeight;
        } else {
            loadConversation(conversationIdInput.value);
        }
    } else {
        // If there's no active conversation, show the welcome screen and hide title.
        welcomeScreen.style.display = 'flex';
        document.body.classList.add('chat-empty');
        document.body.classList.remove('tm-encoded', 'tm-thinking', 'tm-loading-chat');
        if (conversationTitleEl) conversationTitleEl.style.display = 'none';
    }
    setStartMode(startMode);
    updateWaitKeyDisplay();

    // --- Dark Mode Logic ---
    // Note: Dark mode is now managed by the SettingsManager and loaded from the database.
    // The toggle in the user menu will update both the UI and the database.

    // Listen for dark mode toggle changes in the main UI
    if (darkModeToggle) {
        // The page may already be dark (server-rendered or from localStorage) before
        // settings load and set this; start the switch in the same position.
        darkModeToggle.checked = document.body.classList.contains('dark-mode');
        darkModeToggle.addEventListener('change', async () => {
            const isDark = darkModeToggle.checked;
            document.body.classList.toggle('dark-mode', isDark);
            localStorage.setItem('tutormind-theme', isDark ? 'dark' : 'light');

            // (Icon removed)

            // Update TutorMindChat instance state if it exists
            if (window.chatApp) {
                window.chatApp.darkMode = isDark;
            }

            // Save to database via settings manager
            if (window.settingsManager) {
                await window.settingsManager.debouncedSave({ dark_mode: isDark });
            }
        });
    }

    // --- Helper function to get base path for fetch URLs ---
    function getBasePath() {
        const baseTag = document.querySelector('base');
        if (baseTag && baseTag.href) {
            const baseUrl = new URL(baseTag.href);
            return baseUrl.pathname.replace(/\/$/, '');
        }
        // Fallback: calculate from pathname
        const pathParts = window.location.pathname.split('/');
        if (pathParts[pathParts.length - 1].includes('.') || 
            pathParts[pathParts.length - 1] === 'chat' ||
            /^\d+$/.test(pathParts[pathParts.length - 1])) {
            pathParts.pop();
        }
        if (pathParts[pathParts.length - 1] === 'chat') {
            pathParts.pop();
        }
        return pathParts.join('/');
    }


    // The tutor's arch mark, shared by live replies, the typing indicator and
    // (mirrored in tutor_mysql.php) the server-rendered history markup.
    // CSS in tm-chat.css §15 turns these parts into the drawing / landed /
    // correct states.
    function tutorMarkSVG() {
        return '<svg class="tm-mark" viewBox="0 0 40 40" aria-hidden="true" focusable="false">'
            + '<path class="arch" d="M6 30 C 6 20, 14 12, 20 12 C 26 12, 34 20, 34 30"/>'
            + '<circle class="base" cx="6" cy="30" r="2.5"/>'
            + '<circle class="base" cx="34" cy="30" r="2.5"/>'
            + '<circle class="apex" cx="20" cy="8" r="3.4"/>'
            + '<path class="key" d="M16.5 5 H23.5 L22 12 H18 Z"/>'
            + '</svg>';
    }

    // --- Function to add a message to the chat window ---
    function addMessage(sender, messageHtml, animate = false, messageId = null, isEdited = false, onTyped = null) {
        const messageWrapper = document.createElement('div');
        messageWrapper.classList.add('message', sender); // 'message ai' or 'message user'
        if (messageId) messageWrapper.setAttribute('data-message-id', messageId);

        // Tutor turns carry the arch mark beside the reply (above it on phones).
        // Student turns carry no avatar. A live reply's mark lands once as the
        // reply starts typing; history marks render static.
        if (sender === 'ai') {
            const avatar = document.createElement('div');
            avatar.classList.add('message-avatar');
            if (animate) {
                avatar.classList.add('is-landed');
                messageWrapper.classList.add('tm-live');
            }
            avatar.innerHTML = tutorMarkSVG();
            messageWrapper.appendChild(avatar);
        }

        const messageBubble = document.createElement('div');
        messageBubble.classList.add('message-content');

        messageWrapper.appendChild(messageBubble);
        chatMessages.appendChild(messageWrapper);

        if (sender === 'user') {
            releaseScrollHold();
            syncOpenQuestion();
        }
        if (animate && sender === 'ai') holdForReply(messageWrapper);

        if (animate && sender === 'ai') {
            // Pull interactive widget blocks out first so their raw JSON never
            // types into view; type the prose, then drop the widgets into place.
            const extracted = window.TMWidgets
                ? window.TMWidgets.extract(messageHtml)
                : { html: messageHtml, specs: [] };
            typeWriter(messageBubble, extracted.html, 10, () => {
                // Callback after typing finishes
                if (window.TMWidgets) window.TMWidgets.fill(messageBubble, extracted.specs);
                finalizeMessage(messageBubble);
                // A fresh question lifts into focus (history renders never do)
                if (window.TMWidgets) window.TMWidgets.focusFresh(messageBubble);
                if (onTyped) onTyped();
            });
        } else {
            // Instant render for user messages or history
            messageBubble.innerHTML = messageHtml;
            if (isEdited) {
                messageBubble.insertAdjacentHTML('beforeend', '<span class="edited-badge">(edited)</span>');
            }
            finalizeMessage(messageBubble);
        }

        // Scroll to the bottom (respects user scroll position)
        smartScrollToBottom();

        return messageWrapper;
    }

    // --- Function to hydrate SSR messages ---
    function hydrateMessages() {
        // tutor_mysql.php's SSR pass skips rendering silent widget echoes as bubbles
        // (matching the client-side behavior) and hands us the solved questions here.
        solvedCheckQuestions = new Set(Array.isArray(window.__ssrSolvedChecks) ? window.__ssrSolvedChecks : []);
        solvedChipChoices = new Map(Object.entries(window.__ssrSolvedChips || {}));
        solvedTaskAnswers = new Map(Object.entries(window.__ssrSolvedTasks || {}));
        solvedExercises = new Map(Object.entries(window.__ssrSolvedExercises || {}));
        const bubbles = chatMessages.querySelectorAll('.message-content');
        bubbles.forEach(bubble => {
            const wrapper = bubble.closest('.message');
            const isAi = wrapper.classList.contains('ai');
            const isUser = wrapper.classList.contains('user');

            // For user messages, store original HTML for cancel-edit
            if (isUser) {
                wrapper._originalHtml = bubble.innerHTML;
            }

            // For AI messages, ensure footer buttons exist
            if (isAi && !bubble.querySelector('.message-footer')) {
                const footer = document.createElement('div');
                footer.className = 'message-footer';
                footer.innerHTML = `
                    <button class="read-aloud-btn" title="Read aloud">
                        <i class="fas fa-volume-up"></i>
                    </button>
                    <button class="copy-btn" title="Copy response">
                        <i class="fas fa-copy"></i>
                    </button>
                    <div class="feedback-btns">
                        <button class="feedback-btn feedback-positive" title="Good response" data-rating="positive">
                            <i class="fas fa-thumbs-up"></i>
                        </button>
                        <button class="feedback-btn feedback-negative" title="Bad response" data-rating="negative">
                            <i class="fas fa-thumbs-down"></i>
                        </button>
                    </div>
                `;
                bubble.appendChild(footer);
            }

            finalizeMessage(bubble);
        });
        if (window.TMWidgets && window.TMWidgets.syncResume) window.TMWidgets.syncResume(chatMessages);
    }

    // --- Helper to finalize message (highlighting, mathjax, etc) ---
    function finalizeMessage(messageBubble) {
        // Swap interactive tm-* blocks into widgets BEFORE code highlighting,
        // so they never get treated as (or wrapped like) plain code blocks.
        if (window.TMWidgets) {
            window.TMWidgets.render(messageBubble, {
                solvedChecks: solvedCheckQuestions,
                solvedChips: solvedChipChoices,
                solvedTasks: solvedTaskAnswers,
                solvedExercises: solvedExercises
            });
            if (window.TMWidgets.syncResume) window.TMWidgets.syncResume(chatMessages);
        }

        // Tutor turns: the keystone key idea, the closing "your turn" question,
        // and the closed-arch mark on a right answer. All idempotent — finalize
        // runs more than once for a bubble (typing, reveal, hydration).
        const wrapper = messageBubble.closest('.message');
        if (wrapper && wrapper.classList.contains('ai')) {
            decorateKeyIdeas(messageBubble);
            decorateYourTurn(messageBubble);
            syncCorrectMark(wrapper, messageBubble);
        }

        // Add copy buttons to code blocks and trigger syntax highlighting
        addCopyButtonsToCodeBlocks(messageBubble);

        // Scroll to the bottom (respects user scroll position)
        smartScrollToBottom();

        // Force MathJax to re-render the new content
        if (window.MathJax) {
            // MathJax v3
            if (MathJax.typesetPromise) {
                MathJax.typesetPromise([messageBubble]).then(() => {
                    // Scroll again after math rendering might have changed height
                    smartScrollToBottom();
                }).catch((err) => {
                    console.error('MathJax typeset failed:', err);
                });
            }
            // MathJax v2 fallback
            else if (MathJax.Hub && MathJax.Hub.Queue) {
                MathJax.Hub.Queue(["Typeset", MathJax.Hub, messageBubble]);
            }
        }

        // Open/answered question state + the dotted rung to the composer
        syncOpenQuestion();
    }

    // Plain text of a reply for copy / read-aloud: drops the footer buttons, the
    // player lesson card, the "Your turn" label and a question card's own title
    // and buttons (its question and choices stay), and keeps "Key idea:" as a
    // spoken/copied prefix.
    function replyPlainText(messageBubble) {
        const clone = messageBubble.cloneNode(true);
        clone.querySelectorAll('.message-footer, .tm-yourturn-label, .tm-keyidea > svg, [data-tm-kind="player"], [data-tm-kind="curve"], .tm-widget-kind, .tm-widget-lift, .tm-widget-review, .tm-check-btn').forEach(function (el) { el.remove(); });
        clone.querySelectorAll('.tm-keyidea-label').forEach(function (el) { el.textContent = 'Key idea: '; });
        return clone.textContent.trim();
    }

    // --- Tutor presence: key idea, your turn, right-answer arch ---

    // A reply may open with a blockquote that starts with **Key idea:** —
    // Parsedown renders "<p><strong>Key idea:</strong> …". Turn it into the
    // keystone card. Idempotent: a bubble already converted is left alone.
    function decorateKeyIdeas(bubble) {
        bubble.querySelectorAll('blockquote').forEach(function (bq) {
            if (bq.classList.contains('tm-keyidea')) return;
            if (!/^\s*Key idea\s*:/i.test(bq.textContent)) return;

            let inner = bq.innerHTML;
            const before = inner;
            // Leading "<p><strong>Key idea:</strong>" (the usual shape)
            inner = inner.replace(/^(\s*<p>)?\s*<strong>\s*Key idea\s*:\s*<\/strong>\s*/i, '$1');
            // Plain-text variant, in case the model omitted the bold
            if (inner === before) inner = inner.replace(/^(\s*<p>)?\s*Key idea\s*:\s*/i, '$1');
            if (inner === before) return;
            // A line break the model put right after the label would otherwise
            // leave a blank line at the top of the callout.
            inner = inner.replace(/^(\s*<p>)\s*(?:<br\s*\/?>\s*)?/i, '$1');

            bq.innerHTML = '<svg viewBox="0 0 22 22" aria-hidden="true" focusable="false"><path d="M4 3 H18 L15 19 H7 Z"/></svg>'
                + '<div class="tm-keyidea-body">'
                + '<div class="tm-keyidea-label">Key idea</div>'
                + '<div class="tm-keyidea-text">' + inner + '</div>'
                + '</div>';
            bq.classList.add('tm-keyidea');
        });
    }

    // The reply's closing question: if the last top-level <p> ends in "?" and
    // nothing but the footer follows it, lift it into the "Your turn" block.
    // A reply that ends with a widget is left alone — the widget is the ask.
    function decorateYourTurn(bubble) {
        let last = bubble.lastElementChild;
        while (last && (last.classList.contains('message-footer') || last.tagName === 'SCRIPT')) {
            last = last.previousElementSibling;
        }
        if (!last) return;
        if (last.classList.contains('tm-widget') || last.classList.contains('tm-focus-ghost')
            || (last.querySelector && last.querySelector('.tm-widget, .tm-focus-ghost'))) {
            // A closing task card is the question. Keep hold of the card itself:
            // it leaves the bubble while it is lifted.
            const task = last.matches('.tm-widget[data-tm-kind="task"]') ? last
                : last.querySelector('.tm-widget[data-tm-kind="task"]:last-child');
            if (task) bubble.tmOpenTask = task;
            return;
        }
        if (last.tagName !== 'P') return;
        if (last.classList.contains('tm-yourturn')) return; // already decorated
        if (!last.textContent.trim().endsWith('?')) return;

        const label = document.createElement('span');
        label.className = 'tm-yourturn-label';
        label.textContent = 'Your turn';
        last.insertBefore(label, last.firstChild);
        last.classList.add('tm-yourturn');
    }

    // A `[[correct]]` marker was stripped server-side into a hidden flag; a right
    // answer closes the arch beside this reply with the green keystone.
    function syncCorrectMark(wrapper, bubble) {
        const avatar = wrapper.querySelector('.message-avatar');
        if (!avatar) return;
        if (!bubble.querySelector('.tm-correct-flag')) return;
        avatar.classList.add('is-correct');
        // The drop animates once for a live reply; history renders it static.
        if (wrapper.classList.contains('tm-live')) avatar.classList.add('is-correct-live');
    }

    // Only the question in the last tutor turn (with no student message after
    // it) is open. Earlier ones become "You answered". Body class drives the
    // composer's amber edge.
    function refreshHistoryDotsSoon() {
        clearTimeout(historyDotRefreshTimer);
        historyDotRefreshTimer = setTimeout(() => { loadChatHistory(false); }, 700);
    }

    function syncOpenQuestion() {
        if (document.body.classList.contains('chat-empty')) return;
        const messages = Array.prototype.slice.call(chatMessages.querySelectorAll('.message'));
        const aiMessages = messages.filter(function (m) { return m.classList.contains('ai'); });
        const lastAi = aiMessages.length ? aiMessages[aiMessages.length - 1] : null;
        let openQuestion = null;
        let openTask = false;
        if (lastAi) {
            const lastIndex = messages.lastIndexOf(lastAi);
            const userAfter = messages.slice(lastIndex + 1).some(function (m) {
                return m.classList.contains('user');
            });
            if (!userAfter) {
                const questions = lastAi.querySelectorAll('.tm-yourturn');
                openQuestion = questions.length ? questions[questions.length - 1] : null;
                const task = lastAi.querySelector('.message-content')?.tmOpenTask;
                openTask = !!task && !task.classList.contains('tm-solved');
            }
        }

        chatMessages.querySelectorAll('.tm-yourturn').forEach(function (q) {
            const isOpen = q === openQuestion;
            q.classList.toggle('is-answered', !isOpen);
        });

        const awaiting = !!openQuestion || openTask;
        const changed = document.body.classList.contains('tm-awaiting') !== awaiting;
        document.body.classList.toggle('tm-awaiting', awaiting);
        if (questionInput) {
            questionInput.placeholder = awaiting ? 'Have a guess' : 'Type or paste it';
        }
        if (awaiting) {
            if (changed) refreshHistoryDotsSoon();
        } else if (messages.length && messages[messages.length - 1].classList.contains('user')
                   && !document.body.classList.contains('tm-loading-chat')) {
            dropWaitDot();
        }
    }

    // Just answered: drop this chat's dot now. The server only knows once the
    // message is saved, so asking it here would bring the dot straight back.
    function dropWaitDot() {
        document.querySelectorAll(`a[data-conversation-id="${CSS.escape(conversationIdInput.value || '')}"] .tm-wait-dot`)
            .forEach(dot => dot.remove());
        updateWaitKeyDisplay();
    }

    // --- Three-Contact progress chip in the header ---
    // Reflects which of the three learning contacts (analogy / build / predict)
    // the server has detected in this conversation.
    function updateContactChip(state) {
        const chip = document.getElementById('contactChip');
        if (!chip) return;
        if (document.body.classList.contains('chat-empty')) {
            chip.style.display = 'none';
            return;
        }
        chip.style.display = '';
        state = state || {};

        let made = 0;
        ['analogy', 'build', 'predict'].forEach(name => {
            const dot = chip.querySelector('.tm-contact-dot[data-contact="' + name + '"]');
            if (!dot) return;
            if (state[name]) { dot.classList.add('tm-filled'); made++; }
            else { dot.classList.remove('tm-filled'); }
        });
        document.body.classList.toggle('tm-encoded', made === 3);

        const archL = chip.querySelector('.tm-arch-l');
        const archR = chip.querySelector('.tm-arch-r');
        if (archL) archL.classList.toggle('tm-lit', !!(state.analogy && state.build));
        if (archR) archR.classList.toggle('tm-lit', !!(state.build && state.predict));

        let chipLabel;
        let nextTip;
        if (!state.analogy) {
            chipLabel = 'Next: connect it';
            nextTip = 'Next: connect it.';
        } else if (!state.build) {
            chipLabel = 'Next: build with it';
            nextTip = 'Next: build with it.';
        } else if (!state.predict) {
            chipLabel = 'Next: make a prediction';
            nextTip = 'Next: make a prediction.';
        } else {
            chipLabel = 'All three done';
            nextTip = '';
        }

        chip.classList.toggle('tm-complete', made === 3);
        chip.setAttribute('aria-label', 'Learning progress: ' + chipLabel);

        const label = document.getElementById('contactChipLabel');
        if (label) label.textContent = chipLabel;

        // Tooltip text (tm-tips.js reads data-tip each time it opens); same wording as the SSR markup
        chip.dataset.tip = made === 3
            ? 'All three contacts made: you connected this to something you knew, built with it, and predicted with it. That combination is what moves an idea into long-term memory.'
            : 'Ideas stick after three kinds of contact: connecting them to something you know, building with them, and predicting with them. ' + nextTip;
    }

    // Interactive widgets live in assets/js/tm-widgets.js (window.TMWidgets).
    // Wire its reply/reveal hooks into this page's chat pipeline.
    if (window.TMWidgets) {
        window.TMWidgets.init({
            onReply: function (text, opts) {
                if (!text) return;
                silentNextSubmit = !!(opts && opts.silent);
                // A card answered in place adds no student bubble, so check here.
                const wasAwaiting = document.body.classList.contains('tm-awaiting');
                syncOpenQuestion();
                if (wasAwaiting && !document.body.classList.contains('tm-awaiting')) dropWaitDot();
                questionInput.value = text;
                syncPillHasText();
                tutorForm.requestSubmit(submitBtn);
            },
            onReveal: function (el) { finalizeMessage(el); }
        });
    }
    // A widget answered in focus waits in its modal for the tutor's reply; this
    // flies it back into the chat first, so the reply types in beneath it.
    function settleWidgetFocus() {
        return window.TMWidgets ? window.TMWidgets.settle() : Promise.resolve();
    }

    // --- Handle edit submission (two-phase: update DB, then regenerate AI response) ---
    async function handleEditSubmit(msgWrapper, messageId, newContent, conversationId) {
        const messageBubble = msgWrapper.querySelector('.message-content');
        const fetchUrl = getBasePath() + '/includes/server_mysql.php';

        // Disable buttons while processing
        const saveBtn = msgWrapper.querySelector('.edit-save-btn');
        const cancelBtn = msgWrapper.querySelector('.edit-cancel-btn');
        if (saveBtn) { saveBtn.disabled = true; saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving...'; }
        if (cancelBtn) cancelBtn.disabled = true;

        try {
            // Phase 1: Update the message and delete the old AI response
            const editFormData = new FormData();
            editFormData.append('message_id', messageId);
            editFormData.append('new_content', newContent);
            editFormData.append('conversation_id', conversationId);

            const editResponse = await fetch(`${fetchUrl}?action=edit_message`, {
                method: 'POST',
                body: editFormData
            });

            const editResult = await editResponse.json();
            if (!editResult.success) {
                throw new Error(editResult.error || 'Failed to edit message.');
            }

            // Phase 1 success — update the user message bubble
            const escapedContent = newContent.replace(/</g, '&lt;').replace(/>/g, '&gt;');
            messageBubble.innerHTML = escapedContent + '<span class="edited-badge">(edited)</span>';
            msgWrapper._originalHtml = messageBubble.innerHTML;

            // Remove the old AI response (the next sibling .message.ai)
            const nextMsg = msgWrapper.nextElementSibling;
            if (nextMsg && nextMsg.classList.contains('ai')) {
                nextMsg.remove();
            }

            // Phase 2: Resubmit through normal chat flow for AI regeneration
            showTypingIndicator(true);
            submitBtn.disabled = true;
            questionInput.disabled = true;

            const resubmitFormData = new FormData();
            resubmitFormData.append('question', newContent);
            resubmitFormData.append('conversation_id', conversationId);
            resubmitFormData.append('resubmit_after_edit', '1');

            // Add CSRF token if present
            const csrfInput = document.querySelector('input[name="csrf_token"]');
            if (csrfInput) resubmitFormData.append('csrf_token', csrfInput.value);

            const aiResponse = await fetch(fetchUrl, {
                method: 'POST',
                body: resubmitFormData
            });

            if (aiResponse.status === 429) {
                showCopyToast('⏳ Slow down! Wait a moment before sending again.', 'warning');
                submitBtn.disabled = false;
                questionInput.disabled = false;
                questionInput.focus();
                showTypingIndicator(false);
                return;
            }
            // Don't throw on a non-ok status before reading the body: the server sends a
            // proper {success:false, error:'<safe message>'} JSON body for expected failures
            // too (401 session expired, 413 file too large, etc.), not just for 200s — and
            // that message is more useful to the student than a generic "HTTP error" bubble.
            const contentType = aiResponse.headers.get('content-type');
            if (!contentType || !contentType.includes('application/json')) {
                throw new Error('Server returned an unexpected response. Please try again.');
            }

            const aiResult = await aiResponse.json();

            if (aiResult.progress) {
                outlineEstablished = true;
            }

            if (aiResult.success) {
                const messageContent = `
                    ${aiResult.answer}
                    <div class="message-footer">
                        <button class="read-aloud-btn" title="Read aloud">
                            <i class="fas fa-volume-up"></i>
                        </button>
                        <button class="copy-btn" title="Copy response">
                            <i class="fas fa-copy"></i>
                        </button>
                        <div class="feedback-btns">
                            <button class="feedback-btn feedback-positive" title="Good response" data-rating="positive">
                                <i class="fas fa-thumbs-up"></i>
                            </button>
                            <button class="feedback-btn feedback-negative" title="Bad response" data-rating="negative">
                                <i class="fas fa-thumbs-down"></i>
                            </button>
                        </div>
                    </div>
                `;
                addMessage('ai', messageContent, true);
                updateContactChip(aiResult.contactState);
            } else {
                addMessage('ai', `<div class="error-message"><i class="fas fa-exclamation-circle"></i><span>${aiResult.error || 'An unknown error occurred.'}</span></div>`);
            }

            // Update edit buttons
            updateEditButtons();

        } catch (error) {
            console.error('Edit error:', error);
            // Restore original on failure
            if (msgWrapper._originalHtml) {
                messageBubble.innerHTML = msgWrapper._originalHtml;
            }
            const actionsDiv = msgWrapper.querySelector('.message-actions');
            if (actionsDiv) actionsDiv.style.display = '';
            addMessage('ai', `<div class="error-message"><i class="fas fa-exclamation-circle"></i><span>Edit failed. Please try again.</span></div>`);
        } finally {
            showTypingIndicator(false);
            submitBtn.disabled = false;
            questionInput.disabled = false;
            questionInput.focus();
        }
    }

    // --- Helper: Add edit button to the last user message ---
    function updateEditButtons() {
        // Remove all existing edit buttons
        chatMessages.querySelectorAll('.message-actions').forEach(a => a.remove());
        // Find the last user message
        const userMsgs = chatMessages.querySelectorAll('.message.user');
        if (userMsgs.length === 0) return;
        const lastUserMsg = userMsgs[userMsgs.length - 1];
        // Don't add if already in edit mode
        if (lastUserMsg.querySelector('.message-edit-area')) return;
        const actionsDiv = document.createElement('div');
        actionsDiv.className = 'message-actions';
        actionsDiv.innerHTML = '<button class="edit-msg-btn" title="Edit message"><i class="fas fa-pencil-alt"></i></button>';
        lastUserMsg.appendChild(actionsDiv);
    }

    // --- Event Delegation for Chat Buttons ---
    // This replaces attachMessageEventListeners and works for all current and future buttons
    chatMessages.addEventListener('click', (e) => {
        // --- Edit button handler ---
        const editBtn = e.target.closest('.edit-msg-btn');
        if (editBtn) {
            e.preventDefault();
            const msgWrapper = editBtn.closest('.message.user');
            if (!msgWrapper) return;
            const messageId = msgWrapper.getAttribute('data-message-id');
            const messageBubble = msgWrapper.querySelector('.message-content');
            if (!messageBubble || msgWrapper.querySelector('.message-edit-area')) return;

            // Extract plain text from the message (skip attachment pills and edited badge)
            let originalText = '';
            messageBubble.childNodes.forEach(node => {
                if (node.nodeType === Node.TEXT_NODE) {
                    originalText += node.textContent;
                } else if (node.nodeType === Node.ELEMENT_NODE) {
                    if (!node.classList.contains('message-attachments-grid') &&
                        !node.classList.contains('message-attachment-pill') &&
                        !node.classList.contains('edited-badge') &&
                        !node.classList.contains('message-footer')) {
                        // Could be a <p> tag from markdown rendering
                        originalText += node.textContent;
                    }
                }
            });
            originalText = originalText.trim();

            // Save original HTML for cancel
            msgWrapper._originalHtml = messageBubble.innerHTML;

            // Hide edit button
            const actionsDiv = msgWrapper.querySelector('.message-actions');
            if (actionsDiv) actionsDiv.style.display = 'none';

            // Replace content with edit area
            messageBubble.innerHTML = `
                <div class="message-edit-area">
                    <textarea class="edit-textarea" rows="3">${originalText.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</textarea>
                    <div class="edit-actions">
                        <button class="edit-cancel-btn" type="button">Cancel</button>
                        <button class="edit-save-btn" type="button">
                            <i class="fas fa-paper-plane"></i> Save & Submit
                        </button>
                    </div>
                </div>
            `;

            // Focus the textarea and put cursor at end
            const textarea = messageBubble.querySelector('.edit-textarea');
            textarea.focus();
            textarea.setSelectionRange(textarea.value.length, textarea.value.length);

            // Auto-resize textarea
            textarea.style.height = 'auto';
            textarea.style.height = textarea.scrollHeight + 'px';
            textarea.addEventListener('input', () => {
                textarea.style.height = 'auto';
                textarea.style.height = textarea.scrollHeight + 'px';
            });

            return;
        }

        // --- Edit cancel handler ---
        const cancelBtn = e.target.closest('.edit-cancel-btn');
        if (cancelBtn) {
            e.preventDefault();
            const msgWrapper = cancelBtn.closest('.message.user');
            if (!msgWrapper) return;
            const messageBubble = msgWrapper.querySelector('.message-content');
            // Restore original
            const originalHtml = msgWrapper._originalHtml;
            if (originalHtml) {
                messageBubble.innerHTML = originalHtml;
            } else {
                // Fallback: reload conversation
                const convoId = conversationIdInput.value;
                if (convoId) loadConversation(convoId);
                return;
            }
            // Show edit button again
            const actionsDiv = msgWrapper.querySelector('.message-actions');
            if (actionsDiv) actionsDiv.style.display = '';
            return;
        }

        // --- Edit save handler ---
        const saveBtn = e.target.closest('.edit-save-btn');
        if (saveBtn) {
            e.preventDefault();
            const msgWrapper = saveBtn.closest('.message.user');
            if (!msgWrapper) return;
            const messageId = msgWrapper.getAttribute('data-message-id');
            const textarea = msgWrapper.querySelector('.edit-textarea');
            const newContent = textarea ? textarea.value.trim() : '';
            if (!newContent) return;

            const conversationId = conversationIdInput.value;
            if (!conversationId || !messageId) return;

            // Execute the edit
            handleEditSubmit(msgWrapper, messageId, newContent, conversationId);
            return;
        }

        const readAloudBtn = e.target.closest('.read-aloud-btn');
        if (readAloudBtn) {
            handleReadAloud(readAloudBtn);
            return;
        }

        const copyBtn = e.target.closest('.copy-btn');
        if (copyBtn) {
            handleCopyClick(copyBtn);
            return;
        }
        
        const feedbackBtn = e.target.closest('.feedback-btn');
        if (feedbackBtn) {
            handleFeedbackClick(feedbackBtn);
            return;
        }
    });

    // --- Handle Read Aloud button click ---
    function handleReadAloud(button) {
        const messageBubble = button.closest('.message-content');
        if (!messageBubble) return;
        
        // Plain text, without the footer buttons or the "Your turn" label
        const text = replyPlainText(messageBubble);
        
        if (text && window.VoiceManager) {
            // Update button to show it's playing
            button.innerHTML = '<i class="fas fa-stop"></i>';
            button.title = 'Stop reading';
            
            // Speak the text
            window.VoiceManager.speak(text).then(() => {
                // Reset button when done
                button.innerHTML = '<i class="fas fa-volume-up"></i>';
                button.title = 'Read aloud';
            }).catch(() => {
                button.innerHTML = '<i class="fas fa-volume-up"></i>';
                button.title = 'Read aloud';
            });
        }
    }

    // --- Text Selection Clarification Popup ---
    let selectionPopup = null;
    let selectedTextForClarification = '';
    let quoteReference = null; // The visual quote element above input
    
    // Create the popup element once
    function createSelectionPopup() {
        if (selectionPopup) return;
        selectionPopup = document.createElement('div');
        selectionPopup.className = 'selection-popup';
        selectionPopup.innerHTML = `
            <button class="selection-popup-btn" title="Quote and reference this text">
                <i class="fas fa-quote-left"></i> Quote & Ask
            </button>
        `;
        selectionPopup.style.display = 'none';
        document.body.appendChild(selectionPopup);
        
        // Handle quote button click
        selectionPopup.querySelector('.selection-popup-btn').addEventListener('click', () => {
            if (!selectedTextForClarification) return;
            
            // Save the text before hiding (hideSelectionPopup clears selectedTextForClarification)
            const textToQuote = selectedTextForClarification;
            
            hideSelectionPopup();
            showQuoteReference(textToQuote);
            
            // Clear selection and focus input
            window.getSelection().removeAllRanges();
            questionInput.focus();
        });
    }
    
    // Show the quoted text as a reference above the input
    function showQuoteReference(text) {
        // Remove existing quote if any
        hideQuoteReference();
        
        // Truncate long quotes for display
        const displayText = text.length > 150 ? text.substring(0, 150) + '...' : text;
        
        quoteReference = document.createElement('div');
        quoteReference.className = 'quote-reference';
        quoteReference.innerHTML = `
            <div class="quote-reference-content">
                <i class="fas fa-quote-left quote-icon"></i>
                <span class="quote-text">${displayText}</span>
                <button class="quote-remove" title="Remove quote">
                    <i class="fas fa-times"></i>
                </button>
            </div>
        `;
        
        // Store full text as data attribute for sending
        quoteReference.dataset.fullQuote = text;
        
        // Insert above the form (tutorForm is defined at module scope)
        tutorForm.parentElement.insertBefore(quoteReference, tutorForm);
        
        // Handle remove button
        quoteReference.querySelector('.quote-remove').addEventListener('click', hideQuoteReference);
    }
    
    function hideQuoteReference() {
        if (quoteReference) {
            quoteReference.remove();
            quoteReference = null;
        }
    }
    
    // Expose for use in form submission
    window.getQuoteReference = function() {
        if (quoteReference) {
            return quoteReference.dataset.fullQuote;
        }
        return null;
    };
    
    window.clearQuoteReference = hideQuoteReference;
    
    function showSelectionPopup(x, y) {
        if (!selectionPopup) createSelectionPopup();
        
        // Position popup near selection
        const popupWidth = 140;
        const popupHeight = 40;
        
        // Keep popup within viewport
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;
        
        let posX = x - popupWidth / 2;
        let posY = y - popupHeight - 10; // Above selection
        
        // Clamp to viewport
        posX = Math.max(10, Math.min(posX, viewportWidth - popupWidth - 10));
        if (posY < 10) posY = y + 25; // Below selection if no room above
        
        selectionPopup.style.left = posX + 'px';
        selectionPopup.style.top = posY + 'px';
        selectionPopup.style.display = 'block';
    }
    
    function hideSelectionPopup() {
        if (selectionPopup) {
            selectionPopup.style.display = 'none';
        }
        selectedTextForClarification = '';
    }
    
    // Listen for text selection in AI messages
    document.addEventListener('mouseup', (e) => {
        // Ignore if clicking the popup itself
        if (selectionPopup && selectionPopup.contains(e.target)) return;
        
        const selection = window.getSelection();
        const selectedText = selection.toString().trim();
        
        // Check if selection is within an AI message bubble
        if (selectedText.length > 3 && selectedText.length < 500) {
            const anchorNode = selection.anchorNode;
            const focusNode = selection.focusNode;
            
            // Find if selection is within a message bubble
            const bubble = anchorNode?.parentElement?.closest('.message.ai .message-content') 
                        || focusNode?.parentElement?.closest('.message.ai .message-content');
            
            if (bubble) {
                selectedTextForClarification = selectedText;
                
                // Get selection position
                const range = selection.getRangeAt(0);
                const rect = range.getBoundingClientRect();
                
                showSelectionPopup(rect.left + rect.width / 2, rect.top);
                return;
            }
        }
        
        // Hide popup if no valid selection
        hideSelectionPopup();
    });
    
    // Hide popup when clicking elsewhere
    document.addEventListener('mousedown', (e) => {
        if (selectionPopup && !selectionPopup.contains(e.target)) {
            // Small delay to allow selection to complete
            setTimeout(() => {
                const selection = window.getSelection();
                if (!selection.toString().trim()) {
                    hideSelectionPopup();
                }
            }, 10);
        }
    });

    // --- Voice Speed Preference (0.85, 1.0, 1.2) ---
    function getVoiceRate() {
        try {
            const saved = localStorage.getItem('tm_voice_rate');
            if (saved !== null) {
                const parsed = parseFloat(saved);
                if (parsed === 0.85 || parsed === 1.0 || parsed === 1.2) {
                    return parsed;
                }
            }
        } catch (e) {}
        return 1.0;
    }

    function setVoiceRate(rate) {
        const validRate = (rate === 0.85 || rate === 1.2) ? rate : 1.0;
        try {
            localStorage.setItem('tm_voice_rate', validRate.toString());
        } catch (e) {}
        window.dispatchEvent(new CustomEvent('tm_voice_rate_changed', { detail: { rate: validRate } }));
        return validRate;
    }
    window.getVoiceRate = getVoiceRate;
    window.setVoiceRate = setVoiceRate;

    // --- Voice Input/Output Manager ---
    const VoiceManager = {
        recognition: null,
        isListening: false,
        hadResult: false,
        autoReadEnabled: localStorage.getItem('autoReadEnabled') === 'true',
        currentAudio: null,
        
        init() {
            // Check for Speech Recognition support
            const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
            
            if (SpeechRecognition) {
                this.recognition = new SpeechRecognition();
                this.recognition.continuous = true; // Keep listening until manually stopped
                this.recognition.interimResults = true;
                this.recognition.lang = 'en-US';
                this.recognition.maxAlternatives = 1;
                
                this.recognition.onresult = (event) => {
                    if (DEBUG) console.log('Speech result received:', event);
                    let finalTranscript = '';
                    let interimTranscript = '';
                    for (let i = 0; i < event.results.length; i++) {
                        if (event.results[i].isFinal) {
                            finalTranscript += event.results[i][0].transcript;
                        } else {
                            interimTranscript += event.results[i][0].transcript;
                        }
                    }
                    const transcript = (finalTranscript + interimTranscript).trim();
                    if (DEBUG) console.log('Transcript:', transcript);
                    if (transcript) {
                        this.hadResult = true;
                        questionInput.value = transcript;
                        syncPillHasText();
                    }
                };
                
                this.recognition.onstart = () => {
                    if (DEBUG) console.log('Speech recognition started');
                    this.isListening = true;
                    this.hadResult = false;
                    this.hadError = false;
                    this.updateMicButton();
                };

                this.recognition.onend = () => {
                    if (DEBUG) console.log('Speech recognition ended');
                    this.isListening = false;
                    this.updateMicButton();
                    // An error (mic blocked, network, no-speech) already told the student what
                    // happened; "didn't catch that" on top of it would be wrong or a duplicate.
                    if (!this.hadResult && !this.hadError) {
                        this.showInlineNoSpeech();
                    }
                };

                this.recognition.onerror = (event) => {
                    if (DEBUG) console.error('Speech recognition error:', event.error, event);
                    this.hadError = true;
                    this.isListening = false;
                    this.updateMicButton();
                    
                    if (event.error === 'not-allowed') {
                        showCopyToast('Microphone access denied. Please enable it in your browser settings.', 'error');
                    } else if (event.error === 'no-speech') {
                        if (!this.hadResult) {
                            this.showInlineNoSpeech();
                        }
                    } else if (event.error === 'network') {
                        showCopyToast('Network error. Speech recognition needs an internet connection.', 'error');
                    }
                };
                
                if (DEBUG) console.log('Speech recognition initialized successfully');
            } else {
                console.warn('Speech Recognition API not supported in this browser');
            }
            
            // Set up mic button
            const voiceBtn = document.querySelector('.voice-btn');
            if (voiceBtn) {
                // FORCE SHOW button for debugging
                voiceBtn.style.display = 'flex'; 
                
                voiceBtn.addEventListener('click', () => {
                    if (!this.recognition) {
                        showCopyToast('Voice input not supported in this browser. Try Chrome or Edge.', 'error');
                        return;
                    }
                    this.toggleListening();
                });
            }
        },
        
        toggleListening() {
            if (!this.recognition) return;
            
            if (this.isListening) {
                this.recognition.stop();
            } else {
                // Stop any playing audio first
                this.stopAudio();
                this.recognition.start();
            }
        },
        
        updateMicButton() {
            const voiceBtn = document.querySelector('.voice-btn');
            if (!voiceBtn) return;
            
            if (this.isListening) {
                voiceBtn.classList.add('recording');
                voiceBtn.innerHTML = '<i class="fas fa-microphone-slash"></i> <span>Stop</span>';
                voiceBtn.title = 'Stop listening';
            } else {
                voiceBtn.classList.remove('recording');
                voiceBtn.innerHTML = '<i class="fas fa-microphone-lines"></i> <span>Voice</span>';
                voiceBtn.title = 'Voice input';
            }
        },

        showInlineNoSpeech() {
            showCopyToast("Didn't catch that. Try again.", 'info');
            if (questionInput && !questionInput.value.trim()) {
                const oldPlaceholder = questionInput.placeholder;
                questionInput.placeholder = "Didn't catch that. Try again.";
                setTimeout(() => {
                    if (questionInput && questionInput.placeholder === "Didn't catch that. Try again.") {
                        questionInput.placeholder = oldPlaceholder;
                    }
                }, 3000);
            }
        },
        
        async speak(text) {
            if (!text || text.trim().length === 0) return;
            
            // Stop any current audio
            this.stopAudio();
            
            try {
                // Try ElevenLabs TTS first
                const response = await fetch('api/tts.php', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ text })
                });
                
                const data = await response.json();
                
                if (data.success && data.audio) {
                    // Play ElevenLabs audio
                    const audioBlob = this.base64ToBlob(data.audio, data.contentType);
                    const audioUrl = URL.createObjectURL(audioBlob);
                    this.currentAudio = new Audio(audioUrl);
                    this.currentAudio.playbackRate = getVoiceRate();
                    this.currentAudio.play();
                } else if (data.fallback) {
                    // Fallback to browser TTS
                    this.browserSpeak(data.text || text);
                }
            } catch (error) {
                console.error('TTS error:', error);
                // Fallback to browser TTS
                this.browserSpeak(text);
            }
        },
        
        browserSpeak(text) {
            if (!window.speechSynthesis) return;
            
            window.speechSynthesis.cancel();
            
            const utterance = new SpeechSynthesisUtterance(text);
            utterance.rate = getVoiceRate();
            utterance.pitch = 1.0;
            
            // Try to use a better voice if available
            const voices = window.speechSynthesis.getVoices();
            const preferredVoice = voices.find(v => 
                v.name.includes('Google') || 
                v.name.includes('Microsoft') || 
                v.name.includes('Samantha')
            );
            if (preferredVoice) utterance.voice = preferredVoice;
            
            window.speechSynthesis.speak(utterance);
        },
        
        stopAudio() {
            if (this.currentAudio) {
                this.currentAudio.pause();
                this.currentAudio = null;
            }
            if (window.speechSynthesis) {
                window.speechSynthesis.cancel();
            }
        },
        
        base64ToBlob(base64, contentType) {
            const byteCharacters = atob(base64);
            const byteArrays = [];
            
            for (let offset = 0; offset < byteCharacters.length; offset += 512) {
                const slice = byteCharacters.slice(offset, offset + 512);
                const byteNumbers = new Array(slice.length);
                for (let i = 0; i < slice.length; i++) {
                    byteNumbers[i] = slice.charCodeAt(i);
                }
                const byteArray = new Uint8Array(byteNumbers);
                byteArrays.push(byteArray);
            }
            
            return new Blob(byteArrays, { type: contentType });
        },
        
        toggleAutoRead() {
            this.autoReadEnabled = !this.autoReadEnabled;
            localStorage.setItem('autoReadEnabled', this.autoReadEnabled);
            return this.autoReadEnabled;
        }
    };
    
    // Initialize voice manager
    VoiceManager.init();
    
    // Expose for use in other parts of the app
    window.VoiceManager = VoiceManager;

    // --- Voice Mode Manager (ChatGPT-style full conversation mode) ---
    // Markup: #voice-mode-overlay in tutor_mysql.php; styles: tm-chat.css §12.
    // setState() writes the overlay's data-state, which picks what the arch acts out.
    const VOICE_STATES = {
        idle:       { status: 'Tap the bridge to talk', label: 'Start talking' },
        listening:  { status: 'Listening…',             label: 'Stop listening' },
        processing: { status: 'Thinking…',              label: 'Thinking' },
        speaking:   { status: 'Speaking…',              label: 'Interrupt and talk' }
    };
    const VoiceModeManager = {
        state: 'idle', // idle | listening | processing | speaking
        overlay: null,
        circle: null,
        statusEl: null,
        liveEl: null,
        confirmEl: null,
        inputEl: null,
        sendBtn: null,
        countdownBar: null,
        countdownEl: null,
        countdownText: null,
        speedCtrl: null,
        transcriptEl: null,
        recognition: null,
        currentTranscript: '',
        conversationHistory: [],
        isActive: false,
        silenceTimeout: null,
        graceTimer: null,
        isGracePeriodActive: false,
        returnFocus: null,

        init() {
            this.overlay = document.getElementById('voice-mode-overlay');
            this.circle = document.getElementById('voice-mode-circle');
            this.statusEl = document.getElementById('voice-mode-status');
            this.liveEl = document.getElementById('voice-mode-live');
            this.confirmEl = document.getElementById('voice-mode-confirm');
            this.inputEl = document.getElementById('voice-mode-input');
            this.sendBtn = document.getElementById('voice-mode-send-btn');
            this.countdownBar = document.getElementById('voice-mode-countdown-bar');
            this.countdownEl = document.getElementById('voice-mode-countdown');
            this.countdownText = document.getElementById('voice-mode-countdown-text');
            this.speedCtrl = document.getElementById('voice-mode-speed-ctrl');
            this.transcriptEl = document.getElementById('voice-mode-transcript');
            
            // Set up trigger button
            const triggerBtn = document.getElementById('voice-mode-trigger');
            if (triggerBtn) {
                triggerBtn.addEventListener('click', () => this.open());
            }
            
            // Set up close button
            const closeBtn = document.getElementById('voice-mode-close');
            if (closeBtn) {
                closeBtn.addEventListener('click', () => this.close());
            }
            
            // Escape ends voice mode; Tab stays on visible controls
            document.addEventListener('keydown', (e) => {
                if (!this.isActive) return;
                if (e.key === 'Escape') { this.close(); return; }
                if (e.key === 'Tab') {
                    const focusable = Array.from(this.overlay.querySelectorAll('button:not([disabled]), input:not([disabled])'))
                        .filter(el => el.offsetParent !== null || el.getClientRects().length > 0);
                    if (focusable.length === 0) return;
                    const i = focusable.indexOf(document.activeElement);
                    e.preventDefault();
                    focusable[(i + (e.shiftKey ? focusable.length - 1 : 1)) % focusable.length].focus();
                }
            });
            
            // Click on circle to toggle listening or interrupt confirmation
            if (this.circle) {
                this.circle.addEventListener('click', () => {
                    if (this.isGracePeriodActive || (this.confirmEl && !this.confirmEl.classList.contains('hidden'))) {
                        this.hideConfirmation();
                        this.startListening();
                    } else if (this.state === 'idle') {
                        this.startListening();
                    } else if (this.state === 'listening') {
                        this.stopListening();
                    } else if (this.state === 'speaking') {
                        // Stop speaking and go to listening
                        VoiceManager.stopAudio();
                        this.startListening();
                    }
                });
            }

            // Editable heard-text confirmation interactions
            if (this.inputEl) {
                ['focus', 'pointerdown', 'touchstart', 'keydown', 'input'].forEach(evt => {
                    this.inputEl.addEventListener(evt, () => this.cancelAutoSend());
                });
                this.inputEl.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        this.sendConfirmedInput();
                    }
                });
            }
            if (this.sendBtn) {
                this.sendBtn.addEventListener('click', () => this.sendConfirmedInput());
            }

            // Voice mode speed buttons
            if (this.speedCtrl) {
                this.speedCtrl.addEventListener('click', (e) => {
                    const btn = e.target.closest('.tm-voice__speed-btn');
                    if (!btn) return;
                    const rate = parseFloat(btn.dataset.value);
                    setVoiceRate(rate);
                    this.syncVoiceRateButtons();
                });
            }
            window.addEventListener('tm_voice_rate_changed', () => {
                this.syncVoiceRateButtons();
            });
            
            // Set up speech recognition
            this.setupRecognition();
        },

        syncVoiceRateButtons() {
            if (!this.speedCtrl) return;
            const currentRate = getVoiceRate();
            this.speedCtrl.querySelectorAll('.tm-voice__speed-btn').forEach(btn => {
                const val = parseFloat(btn.dataset.value);
                const isActive = Math.abs(val - currentRate) < 0.01;
                btn.classList.toggle('is-active', isActive);
                btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
            });
        },
        
        setupRecognition() {
            const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
            if (!SpeechRecognition) {
                console.warn('Speech Recognition not supported');
                return;
            }
            
            this.recognition = new SpeechRecognition();
            this.recognition.continuous = true;
            this.recognition.interimResults = true;
            this.recognition.lang = 'en-US';
            
            this.recognition.onresult = (event) => {
                let interimTranscript = '';
                let finalTranscript = '';
                
                for (let i = 0; i < event.results.length; i++) {
                    const transcript = event.results[i][0].transcript;
                    if (event.results[i].isFinal) {
                        finalTranscript += transcript;
                    } else {
                        interimTranscript += transcript;
                    }
                }
                
                // Show what's being heard as a live caption under the status
                this.currentTranscript = (finalTranscript + interimTranscript).trim();
                if (this.liveEl) this.liveEl.textContent = this.currentTranscript;
                
                // Reset silence detection on any speech
                this.resetSilenceTimeout();
            };
            
            this.recognition.onstart = () => {
                console.log('Voice Mode: Recognition started');
                this.setState('listening');
                this.resetSilenceTimeout();
            };
            
            this.recognition.onend = () => {
                console.log('Voice Mode: Recognition ended');
                if (this.state === 'listening' && this.isActive) {
                    if (this.currentTranscript && this.currentTranscript.trim()) {
                        this.showConfirmation(this.currentTranscript.trim());
                    } else if (this.silenceTimeout) {
                        // Silence timeout is pending
                    } else {
                        this.showNoSpeechFeedback();
                    }
                }
            };
            
            this.recognition.onerror = (event) => {
                console.error('Voice Mode: Recognition error:', event.error);
                if (event.error === 'no-speech') {
                    if (!this.currentTranscript || !this.currentTranscript.trim()) {
                        this.showNoSpeechFeedback();
                    }
                } else if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
                    this.clearGraceTimer();
                    this.hideConfirmation();
                    this.setState('idle');
                    this.statusEl.textContent = 'Microphone blocked';
                    this.setLive('Allow microphone access for this site (the icon in the address bar), then tap the bridge.');
                } else if (event.error === 'audio-capture') {
                    this.clearGraceTimer();
                    this.hideConfirmation();
                    this.setState('idle');
                    this.statusEl.textContent = 'No microphone found';
                    this.setLive('Plug in or enable a microphone, then tap the bridge.');
                }
            };
        },
        
        resetSilenceTimeout() {
            if (this.silenceTimeout) {
                clearTimeout(this.silenceTimeout);
                this.silenceTimeout = null;
            }
            if (this.state !== 'listening') return;
            // After 1.5 seconds of silence after speech, show confirmation for the heard text
            this.silenceTimeout = setTimeout(() => {
                if (this.currentTranscript && this.currentTranscript.trim() && this.state === 'listening') {
                    this.showConfirmation(this.currentTranscript.trim());
                }
            }, 1500);
        },

        showConfirmation(text) {
            if (!this.isActive) return;
            this.stopListening();
            this.setState('idle');
            this.clearGraceTimer();

            if (this.inputEl) {
                this.inputEl.value = text;
            }
            if (this.confirmEl) {
                this.confirmEl.classList.remove('hidden');
            }
            if (this.liveEl) {
                this.liveEl.classList.add('hidden');
            }

            // Reset countdown bar animation
            if (this.countdownBar) {
                this.countdownBar.style.animation = 'none';
                void this.countdownBar.offsetHeight;
                this.countdownBar.style.animation = '';
            }
            if (this.countdownEl) {
                this.countdownEl.classList.remove('paused');
            }
            if (this.countdownText) {
                this.countdownText.textContent = 'Sending in 2.5s… tap to edit';
            }
            if (this.statusEl) {
                this.statusEl.textContent = 'Sending in 2.5s… tap to edit';
            }

            this.isGracePeriodActive = true;
            this.graceTimer = setTimeout(() => {
                if (this.isGracePeriodActive && this.isActive) {
                    this.sendConfirmedInput();
                }
            }, 2500);
        },

        cancelAutoSend() {
            if (!this.isGracePeriodActive) return;
            this.isGracePeriodActive = false;
            this.clearGraceTimer();

            if (this.countdownBar) {
                this.countdownBar.style.animation = 'none';
            }
            if (this.countdownEl) {
                this.countdownEl.classList.add('paused');
            }
            if (this.countdownText) {
                this.countdownText.textContent = 'Auto-send paused. Press Enter or Send now.';
            }
            if (this.statusEl) {
                this.statusEl.textContent = 'Auto-send paused. Edit and press Send now.';
            }
        },

        sendConfirmedInput() {
            this.clearGraceTimer();
            const text = (this.inputEl ? this.inputEl.value : this.currentTranscript).trim();
            this.hideConfirmation();
            if (!text) {
                this.showNoSpeechFeedback();
                return;
            }
            this.processInput(text);
        },

        hideConfirmation() {
            this.isGracePeriodActive = false;
            this.clearGraceTimer();
            if (this.confirmEl) {
                this.confirmEl.classList.add('hidden');
            }
            if (this.liveEl) {
                this.liveEl.classList.remove('hidden');
            }
        },

        clearGraceTimer() {
            if (this.graceTimer) {
                clearTimeout(this.graceTimer);
                this.graceTimer = null;
            }
        },

        showNoSpeechFeedback() {
            if (!this.isActive) return;
            this.stopListening();
            this.hideConfirmation();
            this.setState('idle');
            if (this.statusEl) {
                this.statusEl.textContent = "Didn't catch that. Try again.";
            }
            if (this.liveEl) {
                this.liveEl.textContent = '';
            }
        },
        
        handleFinalTranscript(text) {
            console.log('Voice Mode: Final transcript:', text);
        },
        
        setLive(text) {
            if (this.liveEl) this.liveEl.textContent = text || '';
        },

        open() {
            if (!this.overlay) return;

            this.isActive = true;
            this.returnFocus = document.activeElement;
            this.overlay.classList.remove('hidden');
            this.conversationHistory = [];
            this.transcriptEl.innerHTML = '';
            this.setLive('');
            this.hideConfirmation();
            this.syncVoiceRateButtons();
            this.setState('idle');
            this.circle?.focus({ preventScroll: true });

            // Auto-start listening once the arch has drawn itself in
            setTimeout(() => {
                if (this.isActive) {
                    this.startListening();
                }
            }, 700);
        },

        close() {
            if (!this.overlay) return;

            this.isActive = false;
            this.overlay.classList.add('hidden');
            this.hideConfirmation();
            this.stopListening();
            VoiceManager.stopAudio();
            if (window.speechSynthesis) window.speechSynthesis.cancel();
            this.setState('idle');
            this.currentTranscript = '';

            if (this.silenceTimeout) {
                clearTimeout(this.silenceTimeout);
            }
            if (this.returnFocus && document.contains(this.returnFocus)) this.returnFocus.focus({ preventScroll: true });
            this.returnFocus = null;
        },

        startListening() {
            if (!this.recognition) {
                this.setState('idle');
                this.statusEl.textContent = 'Voice isn’t available here';
                this.setLive('Voice mode needs Chrome or Edge on a computer, or Chrome on Android.');
                return;
            }

            this.hideConfirmation();
            this.currentTranscript = '';
            this.setLive('');
            
            try {
                this.recognition.start();
            } catch (e) {
                // Already started - ignore
            }
        },
        
        stopListening() {
            if (this.recognition) {
                try {
                    this.recognition.stop();
                } catch (e) {
                    // Already stopped - ignore
                }
            }
            
            if (this.silenceTimeout) {
                clearTimeout(this.silenceTimeout);
            }
        },
        
        setState(newState) {
            this.state = newState;
            const s = VOICE_STATES[newState] || VOICE_STATES.idle;
            if (this.overlay) this.overlay.dataset.state = newState;   // the arch acts it out (tm-chat.css §12)
            if (this.circle) this.circle.setAttribute('aria-label', s.label);
            if (this.statusEl) this.statusEl.textContent = s.status;
        },
        
        async processInput(textOverride) {
            const userMessage = (textOverride || this.currentTranscript || '').trim();
            this.currentTranscript = '';
            if (!userMessage) {
                this.showNoSpeechFeedback();
                return;
            }
            
            // Stop listening during processing
            this.stopListening();
            this.hideConfirmation();
            this.setState('processing');
            this.setLive('');
            
            // Add user message to transcript
            this.addTranscriptMessage(userMessage, 'user');
            
            try {
                // On the open start page, send inside the waiting chat just
                // like the composer does.
                if (isOpenStart()) {
                    const loaded = await ensureOpenConversationLoaded();
                    if (!loaded) {
                        this.setState('idle');
                        this.statusEl.textContent = 'That didn’t go through';
                        this.addTranscriptMessage('That message didn’t send. Please try again.', 'note');
                        setTimeout(() => { if (this.isActive) this.startListening(); }, 2000);
                        return;
                    }
                }
                // Build form data like the main form
                const formData = new FormData();
                // Base64-encode to match server_mysql.php's base64_decode($_POST['question'], true) —
                // same WAF-safe encoding used by the main text form (see the btoa(...) call below).
                formData.append('question', btoa(Array.from(new TextEncoder().encode(userMessage), b => String.fromCharCode(b)).join('')));
                formData.append('learningLevel', document.getElementById('learningLevel')?.value || 'Understand');
                
                const conversationId = document.getElementById('conversation_id')?.value;
                if (conversationId) {
                    formData.append('conversation_id', conversationId);
                }
                
                // Submit to server
                const fetchUrl = getBasePath() + '/includes/server_mysql.php';
                const response = await fetch(fetchUrl, {
                    method: 'POST',
                    body: formData
                });
                
                const result = await response.json();
                
                if (result.success) {
                    // Plain text to speak. Code blocks and widgets come out first:
                    // textContent would otherwise hand the voice raw code and the
                    // widgets' JSON specs to read aloud.
                    const tempDiv = document.createElement('div');
                    tempDiv.innerHTML = result.answer;
                    const hasExercise = !!tempDiv.querySelector('pre code[class*="language-tm-"]');
                    const hasCode = [...tempDiv.querySelectorAll('pre code')].some(c => !/language-tm-/.test(c.className));
                    tempDiv.querySelectorAll('pre').forEach(pre => pre.remove());
                    const plainText = (tempDiv.textContent || '').replace(/\s+/g, ' ').trim();
                    
                    // Update conversation ID if new
                    if (result.conversation_id) {
                        const convInput = document.getElementById('conversation_id');
                        if (convInput) convInput.value = result.conversation_id;
                    }
                    
                    // Add AI response to transcript
                    this.addTranscriptMessage(plainText.substring(0, 280) + (plainText.length > 280 ? '…' : ''), 'ai');
                    if (hasExercise) this.addTranscriptMessage('There’s an exercise waiting for you in the chat.', 'note');
                    else if (hasCode) this.addTranscriptMessage('The code from this answer is in the chat.', 'note');
                    
                    // Add to main chat (so it's not lost)
                    addMessage('user', userMessage);
                    const messageContent = `
                        ${result.answer}
                        <div class="message-footer">
                            <button class="read-aloud-btn" title="Read aloud">
                                <i class="fas fa-volume-up"></i>
                            </button>
                            <button class="copy-btn" title="Copy response">
                                <i class="fas fa-copy"></i>
                            </button>
                        </div>
                    `;
                    addMessage('ai', messageContent, false);
                    
                    // Ensure chat layout resets from centered/empty state
                    document.body.classList.remove('chat-empty');
                    if (welcomeScreen) welcomeScreen.style.display = 'none';
                    if (conversationTitleEl) conversationTitleEl.style.display = 'block';
                    
                    // Speak the response
                    await this.speakResponse(plainText);
                } else {
                    this.setState('idle');
                    this.statusEl.textContent = 'That didn’t go through';
                    this.addTranscriptMessage(result.error || 'Something went wrong — say it again in a moment.', 'note');
                    setTimeout(() => { if (this.isActive) this.startListening(); }, 2000);
                }
            } catch (error) {
                console.error('Voice Mode: Fetch error:', error);
                this.setState('idle');
                this.statusEl.textContent = 'Couldn’t reach TutorMind';
                this.setLive('Check your connection — listening again in a moment.');
                setTimeout(() => { if (this.isActive) this.startListening(); }, 2000);
            }
        },
        
        async speakResponse(text) {
            this.setState('speaking');
            
            try {
                // Try ElevenLabs first via existing API
                const response = await fetch(getBasePath() + '/api/tts.php', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ text })
                });
                
                const data = await response.json();
                
                if (data.success && data.audio) {
                    // Play ElevenLabs audio
                    const audioBlob = VoiceManager.base64ToBlob(data.audio, data.contentType);
                    const audioUrl = URL.createObjectURL(audioBlob);
                    const audio = new Audio(audioUrl);
                    audio.playbackRate = getVoiceRate();

                    await new Promise((resolve) => {
                        audio.onended = resolve;
                        audio.onerror = resolve;
                        // play() can reject (e.g. mobile autoplay policy) without firing
                        // onerror, which would hang this promise forever — resolve on
                        // that rejection too and fall through to the browser voice.
                        audio.play().catch(resolve);
                    });
                } else {
                    // Browser TTS fallback — log why ElevenLabs wasn't used so a
                    // production-only failure (e.g. cURL/TLS issue on shared hosting)
                    // is diagnosable from the browser console instead of server logs.
                    console.warn('Voice Mode: ElevenLabs unavailable, using browser TTS.', data.message, data.debug);
                    await this.browserSpeak(text);
                }
            } catch (error) {
                console.error('Voice Mode: TTS error:', error);
                await this.browserSpeak(text);
            }
            
            // After speaking, return to listening
            if (this.isActive) {
                this.startListening();
            }
        },
        
        browserSpeak(text) {
            return new Promise((resolve) => {
                if (!window.speechSynthesis) {
                    resolve();
                    return;
                }
                
                window.speechSynthesis.cancel();
                
                const utterance = new SpeechSynthesisUtterance(text);
                utterance.rate = getVoiceRate();
                utterance.pitch = 1.0;
                utterance.onend = resolve;
                utterance.onerror = resolve;
                
                // Try to use a better voice
                const voices = window.speechSynthesis.getVoices();
                const preferredVoice = voices.find(v => 
                    v.name.includes('Google') || 
                    v.name.includes('Microsoft') || 
                    v.name.includes('Samantha')
                );
                if (preferredVoice) utterance.voice = preferredVoice;
                
                window.speechSynthesis.speak(utterance);
            });
        },
        
        addTranscriptMessage(text, sender) {   // sender: user | ai | note
            const msg = document.createElement('p');
            msg.className = `tm-voice__turn ${sender}`;
            msg.textContent = text;
            this.transcriptEl.appendChild(msg);
            this.transcriptEl.scrollTop = this.transcriptEl.scrollHeight;
        }
    };
    
    // Initialize Voice Mode
    VoiceModeManager.init();
    window.VoiceModeManager = VoiceModeManager;


    // --- Typewriter Effect Function (DOM-based) ---
    function typeWriter(element, html, speed, callback) {
        // 1. Parse the HTML into a virtual DOM
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = html;

        const queue = [];

        // 2. Traverse and build an action queue
        function traverse(node) {
            if (node.nodeType === Node.TEXT_NODE) {
                const text = node.textContent;
                for (let char of text) {
                    queue.push({ type: 'text', content: char });
                }
            } else if (node.nodeType === Node.ELEMENT_NODE) {
                const tagName = node.tagName.toLowerCase();
                const attributes = {};
                for (let attr of node.attributes) {
                    attributes[attr.name] = attr.value;
                }
                queue.push({ type: 'open', tagName, attributes });

                for (let child of node.childNodes) {
                    traverse(child);
                }

                queue.push({ type: 'close' });
            }
        }

        for (let child of tempDiv.childNodes) {
            traverse(child);
        }

        // 3. Process the queue to animate
        let currentParent = element;
        const parentStack = [element];

        function processQueue() {
            const chunkSize = 4; // Characters per tick
            let processed = 0;

            while (queue.length > 0) {
                const item = queue[0]; // Peek

                if (item.type === 'open') {
                    queue.shift();
                    const el = document.createElement(item.tagName);
                    for (let [key, val] of Object.entries(item.attributes)) {
                        el.setAttribute(key, val);
                    }
                    currentParent.appendChild(el);
                    currentParent = el;
                    parentStack.push(el);
                    // Opening tags are instant, don't count as processed chars
                } else if (item.type === 'close') {
                    queue.shift();
                    parentStack.pop();
                    currentParent = parentStack[parentStack.length - 1];
                    // Closing tags are instant
                } else if (item.type === 'text') {
                    if (processed >= chunkSize) break; // Stop if chunk full
                    queue.shift();

                    if (currentParent.lastChild && currentParent.lastChild.nodeType === Node.TEXT_NODE) {
                        currentParent.lastChild.nodeValue += item.content;
                    } else {
                        currentParent.appendChild(document.createTextNode(item.content));
                    }
                    processed++;
                }
            }

            // Follow the text down unless a reply is being held in place; then just
            // keep the scroll-to-bottom button honest as the page grows.
            if (scrollHoldEl) syncScrollButton(); else smartScrollToBottom();

            if (queue.length > 0) {
                setTimeout(processQueue, speed);
            } else {
                if (callback) callback();
            }
        }

        processQueue();
    }

    // --- Function to add copy buttons to code blocks ---
    // (CODE_LANGUAGE_NAMES / CODE_COPY_ICON live near the top of this file:
    // SSR hydration calls this long before this point is reached.)
    function addCopyButtonsToCodeBlocks(container) {
        // Widgets own their <pre>s (tm-cloze's blanks are live buttons that
        // highlight.js would flatten to text) — leave them alone.
        const notInWidget = el => !el.closest('.tm-widget');
        const codeBlocks = Array.from(container.querySelectorAll('pre code')).filter(notInWidget);

        // Apply syntax highlighting
        if (codeBlocks.length > 0 && window.hljs) {
            codeBlocks.forEach(block => {
                if (!block.dataset.highlighted) {
                    hljs.highlightElement(block);
                }
            });
        }

        // Wrap pre elements in code-block structure with header
        Array.from(container.querySelectorAll('pre')).filter(notInWidget).forEach(pre => {
            // Don't process if already wrapped
            if (pre.parentElement?.classList.contains('code-block')) return;

            // Detect language from code element class
            const codeEl = pre.querySelector('code');
            let language = 'Code';
            if (codeEl) {
                const langClass = Array.from(codeEl.classList).find(c => c.startsWith('language-'));
                if (langClass) {
                    const tag = langClass.replace('language-', '').toLowerCase();
                    language = CODE_LANGUAGE_NAMES[tag] || (tag.charAt(0).toUpperCase() + tag.slice(1));
                }
            }

            // Create wrapper structure
            const wrapper = document.createElement('div');
            wrapper.className = 'code-block';

            // Create header with language and copy button
            const header = document.createElement('div');
            header.className = 'code-header';

            const langSpan = document.createElement('span');
            langSpan.className = 'code-language';
            langSpan.textContent = language;

            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'copy-code-btn';
            copyBtn.innerHTML = CODE_COPY_ICON + '<span>Copy</span>';
            copyBtn.addEventListener('click', () => {
                const code = pre.querySelector('code') || pre;
                const text = code.textContent;

                navigator.clipboard.writeText(text).then(() => {
                    copyBtn.innerHTML = CODE_COPIED_ICON + '<span>Copied</span>';
                    copyBtn.classList.add('copied');
                    setTimeout(() => {
                        copyBtn.innerHTML = CODE_COPY_ICON + '<span>Copy</span>';
                        copyBtn.classList.remove('copied');
                    }, 2000);
                }).catch(() => {
                    copyBtn.innerHTML = '<span>Couldn’t copy</span>';
                    setTimeout(() => {
                        copyBtn.innerHTML = CODE_COPY_ICON + '<span>Copy</span>';
                    }, 2000);
                });
            });

            header.appendChild(langSpan);
            header.appendChild(copyBtn);

            // Wrap the pre element
            pre.parentNode.insertBefore(wrapper, pre);
            wrapper.appendChild(header);
            wrapper.appendChild(pre);
        });
    }

    // --- Text-to-Speech Functionality ---
    // Current audio element for stopping playback
    let currentTTSAudio = null;

    async function handleReadAloud(button) {
        const messageBubble = button.closest('.message-content');
        // Plain text, without the footer buttons or the "Your turn" label
        const textToRead = replyPlainText(messageBubble);

        // If currently speaking, stop
        if (button.dataset.speaking === 'true') {
            stopTTS();
            button.dataset.speaking = 'false';
            button.innerHTML = '<i class="fas fa-volume-up"></i>';
            return;
        }

        // Stop any current speech and reset other buttons
        stopTTS();
        document.querySelectorAll('.read-aloud-btn[data-speaking="true"]').forEach(btn => {
            btn.dataset.speaking = 'false';
            btn.innerHTML = '<i class="fas fa-volume-up"></i>';
        });

        // Set speaking state
        button.dataset.speaking = 'true';
        button.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';

        try {
            // Try ElevenLabs TTS first
            const response = await fetch('api/tts.php', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text: textToRead })
            });

            const data = await response.json();

            if (data.success && data.audio) {
                // Play ElevenLabs audio
                const audioBlob = base64ToBlob(data.audio, data.contentType);
                const audioUrl = URL.createObjectURL(audioBlob);
                currentTTSAudio = new Audio(audioUrl);
                currentTTSAudio.playbackRate = getVoiceRate();

                currentTTSAudio.onplay = () => {
                    button.innerHTML = '<i class="fas fa-stop-circle"></i>';
                };
                currentTTSAudio.onended = () => {
                    button.dataset.speaking = 'false';
                    button.innerHTML = '<i class="fas fa-volume-up"></i>';
                    currentTTSAudio = null;
                };
                currentTTSAudio.onerror = () => {
                    // Fallback to browser TTS on error
                    browserSpeak(textToRead, button);
                };

                currentTTSAudio.play();
            } else if (data.fallback) {
                // Use browser TTS fallback
                browserSpeak(data.text || textToRead, button);
            } else {
                throw new Error('TTS failed');
            }
        } catch (error) {
            console.error('TTS error:', error);
            // Fallback to browser TTS
            browserSpeak(textToRead, button);
        }
    }

    function browserSpeak(text, button) {
        if (!window.speechSynthesis) {
            button.dataset.speaking = 'false';
            button.innerHTML = '<i class="fas fa-volume-up"></i>';
            return;
        }

        window.speechSynthesis.cancel();

        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate = getVoiceRate();
        utterance.pitch = 1.0;

        // Try to use a better voice if available
        const voices = window.speechSynthesis.getVoices();
        const preferredVoice = voices.find(v =>
            v.name.includes('Google') ||
            v.name.includes('Microsoft') ||
            v.name.includes('Samantha')
        );
        if (preferredVoice) utterance.voice = preferredVoice;

        utterance.onstart = () => {
            button.innerHTML = '<i class="fas fa-stop-circle"></i>';
        };
        utterance.onend = () => {
            button.dataset.speaking = 'false';
            button.innerHTML = '<i class="fas fa-volume-up"></i>';
        };

        window.speechSynthesis.speak(utterance);
    }

    function stopTTS() {
        if (currentTTSAudio) {
            currentTTSAudio.pause();
            currentTTSAudio = null;
        }
        if (window.speechSynthesis) {
            window.speechSynthesis.cancel();
        }
    }

    function base64ToBlob(base64, contentType) {
        const byteCharacters = atob(base64);
        const byteNumbers = new Array(byteCharacters.length);
        for (let i = 0; i < byteCharacters.length; i++) {
            byteNumbers[i] = byteCharacters.charCodeAt(i);
        }
        const byteArray = new Uint8Array(byteNumbers);
        return new Blob([byteArray], { type: contentType });
    }

    // --- Copy-to-Clipboard Functionality ---
    function handleCopyClick(button) {
        const messageBubble = button.closest('.message-content');
        if (!messageBubble) return;
        // Plain text, without the footer buttons or the "Your turn" label
        const textToCopy = replyPlainText(messageBubble);

        if (!textToCopy) return;

        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(textToCopy).then(() => {
                showCopyToast('Copied to clipboard', 'success');
            }).catch(() => {
                fallbackCopyText(textToCopy);
            });
        } else {
            fallbackCopyText(textToCopy);
        }
    }

    function fallbackCopyText(text) {
        const ta = document.createElement('textarea');
        ta.value = text;
        // Avoid visual jump
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        try {
            const ok = document.execCommand('copy');
            if (ok) showCopyToast('Copied to clipboard', 'success');
            else showCopyToast('Could not copy', 'error');
        } catch (err) {
            showCopyToast('Could not copy', 'error');
        }
        document.body.removeChild(ta);
    }

    // There's only one #copy-toast element, so concurrent calls used to just
    // clobber each other (the second message silently replaced the first before
    // it was ever read). Queue them instead — each gets its own full display window.
    const toastQueue = [];
    let toastShowing = false;

    function showCopyToast(msg, type = 'info') {
        toastQueue.push({ msg, type });
        processToastQueue();
    }
    // Exposed globally so QuizManager (a top-level class, outside this
    // DOMContentLoaded closure) can also show toasts.
    window.showCopyToast = showCopyToast;

    function processToastQueue() {
        if (toastShowing || toastQueue.length === 0) return;
        const toast = document.getElementById('copy-toast');
        if (!toast) { toastQueue.length = 0; return; }

        const { msg, type } = toastQueue.shift();
        toastShowing = true;

        toast.classList.remove('toast-success', 'toast-error', 'toast-warning', 'toast-info');
        toast.classList.add(`toast-${type}`);
        toast.textContent = msg;
        toast.style.display = 'block';
        toast.style.opacity = '1';
        clearTimeout(toast._hideTimer);
        toast._hideTimer = setTimeout(() => {
            toast.style.transition = 'opacity 250ms ease-out';
            toast.style.opacity = '0';
            setTimeout(() => {
                toast.style.display = 'none';
                toast.style.transition = '';
                toast.classList.remove('toast-success', 'toast-error', 'toast-warning', 'toast-info');
                toastShowing = false;
                processToastQueue();
            }, 280);
        }, 2600);
    }

    // --- Feedback Button Handler ---
    async function handleFeedbackClick(button) {
        const rating = button.dataset.rating; // 'positive' or 'negative'
        const messageWrapper = button.closest('.message');
        const feedbackBtns = button.closest('.feedback-btns');

        // Get message index (position in chat)
        const allMessages = Array.from(chatMessages.querySelectorAll('.message.ai'));
        const messageIndex = allMessages.indexOf(messageWrapper);
        
        // Check if already rated
        if (feedbackBtns.classList.contains('rated')) {
            showCopyToast('Already rated', 'info');
            return;
        }
        
        // Visual feedback immediately
        button.classList.add('selected');
        feedbackBtns.classList.add('rated');
        
        // Show comment modal for negative feedback
        let comment = null;
        if (rating === 'negative') {
            comment = await showFeedbackModal();
        }
        
        // Submit to server
        try {
            const formData = new FormData();
            formData.append('action', 'submit_feedback');
            formData.append('type', 'message_rating');
            formData.append('rating', rating);
            formData.append('conversation_id', conversationIdInput.value || '');
            formData.append('message_index', messageIndex);
            if (comment) {
                formData.append('comment', comment);
            }
            
            const fetchUrl = getBasePath() + '/includes/server_mysql.php';
            const response = await fetch(fetchUrl, {
                method: 'POST',
                body: formData
            });
            
            const result = await response.json();
            if (result.success) {
                showCopyToast(rating === 'positive' ? 'Thanks for the feedback!' : 'Feedback recorded', 'success');
            } else {
                console.error('Feedback error:', result.error);
                // Revert visual state
                button.classList.remove('selected');
                feedbackBtns.classList.remove('rated');
            }
        } catch (error) {
            console.error('Feedback submission failed:', error);
            button.classList.remove('selected');
            feedbackBtns.classList.remove('rated');
        }
    }
    
    // --- Feedback Comment Modal ---
    function showFeedbackModal() {
        return new Promise((resolve) => {
            // Create modal
            const modal = document.createElement('div');
            modal.className = 'feedback-modal-overlay';
            modal.innerHTML = `
                <div class="feedback-modal">
                    <h3>What went wrong?</h3>
                    <p>Your feedback helps us improve TutorMind.</p>
                    <textarea id="feedback-comment" placeholder="Tell us what could be better..." rows="4"></textarea>
                    <div class="feedback-modal-actions">
                        <button class="feedback-modal-skip">Skip</button>
                        <button class="feedback-modal-submit">Submit</button>
                    </div>
                </div>
            `;
            document.body.appendChild(modal);
            
            // Focus textarea
            setTimeout(() => modal.querySelector('textarea').focus(), 100);
            
            // Handle actions
            modal.querySelector('.feedback-modal-skip').addEventListener('click', () => {
                document.body.removeChild(modal);
                resolve(null);
            });
            
            modal.querySelector('.feedback-modal-submit').addEventListener('click', () => {
                const comment = modal.querySelector('textarea').value.trim();
                document.body.removeChild(modal);
                resolve(comment || null);
            });
            
            // Close on overlay click
            modal.addEventListener('click', (e) => {
                if (e.target === modal) {
                    document.body.removeChild(modal);
                    resolve(null);
                }
            });
        });
    }

    // --- Function to show/hide the typing indicator ---
    let typingStageTimer = null;

    // Whether outline/milestone generation (generateLearningOutline() in tutor_service.php)
    // has already happened for this conversation, so the typing-indicator stage text only
    // claims "building your lesson outline" while that's actually likely true. Seeded from
    // conversation_id: tutor_mysql.php:556 only pre-fills it server-side when resuming an
    // existing conversation, which necessarily already has an outline. Flipped for good the
    // first time a response actually carries progress/milestone data (see the two spots
    // below that set it to true) — after that every reply in this page session is a
    // follow-up, never another outline build.
    let outlineEstablished = !!conversationIdInput.value;

    function showTypingIndicator(show) {
        document.body.classList.toggle('tm-thinking', !!show);
        let indicator = document.getElementById('typing-indicator');
        if (show) {
            if (!indicator) {
                const indicatorWrapper = document.createElement('div');
                indicatorWrapper.id = 'typing-indicator';
                indicatorWrapper.classList.add('message', 'ai');
                indicatorWrapper.innerHTML = `
                    <div class="message-avatar is-drawing">${tutorMarkSVG()}</div>
                    <div class="message-content">
                        <div class="tm-typing-loader" role="status" aria-live="polite" aria-label="TutorMind is thinking">
                            <span class="tm-typing-stage"></span>
                        </div>
                    </div>
                `;
                chatMessages.appendChild(indicatorWrapper);
                smartScrollToBottom();

                // A reply that's still going after a few seconds on the very first exchange
                // of a conversation is almost always the one synchronous path that calls out
                // to Gemini for a full lesson outline — surface that once the plain spinner
                // alone would start to feel stuck. Once an outline already exists, a slow
                // reply is just a slow reply: say so honestly rather than reusing outline
                // language that would no longer be true. Stays silent for fast replies either way.
                const stageEl = indicatorWrapper.querySelector('.tm-typing-stage');
                const stages = outlineEstablished
                    ? ['Still thinking it through…', 'Considering your answer…']
                    : ['Still working on it…', 'Putting together your lesson outline…', 'Structuring the milestones…', 'Almost there…'];
                const cadence = (typeof TmLoader !== 'undefined' && TmLoader.FULL_CYCLE_MS) || 2200;
                let stageIndex = -1;
                typingStageTimer = window.setInterval(() => {
                    stageIndex++;
                    if (stageIndex >= stages.length) {
                        window.clearInterval(typingStageTimer);
                        typingStageTimer = null;
                        return;
                    }
                    stageEl.textContent = stages[stageIndex];
                    stageEl.classList.remove('tm-typing-stage-in');
                    void stageEl.offsetWidth; // restart the fade-in animation
                    stageEl.classList.add('tm-typing-stage-in');
                }, cadence);
            }
        } else {
            if (indicator) {
                indicator.remove();
            }
            if (typingStageTimer) {
                window.clearInterval(typingStageTimer);
                typingStageTimer = null;
            }
        }
    }

    // --- File Attachment Manager ---
    class FileAttachmentManager {
        constructor(fileInput, previewArea, maxFiles = 10) {
            this.fileInput = fileInput;
            this.previewArea = previewArea;
            this.maxFiles = maxFiles;
            this.files = []; // Store File objects here

            this.init();
        }

        init() {
            // Handle file selection via input
            this.fileInput.addEventListener('change', (e) => {
                this.handleFiles(Array.from(e.target.files));
                // Do NOT clear the input here, as it wipes out the files we just set in updateFileInput()
                // The input's files are managed by updateFileInput() which is called by handleFiles()
            });
        }

        handleFiles(newFiles) {
            const totalFiles = this.files.length + newFiles.length;
            if (totalFiles > this.maxFiles) {
                showCopyToast(`Maximum ${this.maxFiles} files allowed per message.`, 'warning');
                return;
            }

            // Add new files to our array
            this.files = [...this.files, ...newFiles];
            this.updatePreview();
            this.updateFileInput();
        }

        removeFile(index) {
            this.files.splice(index, 1);
            this.updatePreview();
            this.updateFileInput();
        }

        clear() {
            this.files = [];
            this.updatePreview();
            this.updateFileInput();
        }

        updateFileInput() {
            // Create a new DataTransfer object to update the file input's files property
            const dataTransfer = new DataTransfer();
            this.files.forEach(file => dataTransfer.items.add(file));
            this.fileInput.files = dataTransfer.files;
        }

        updatePreview() {
            this.previewArea.innerHTML = '';

            if (this.files.length === 0) {
                this.previewArea.classList.remove('has-files');
                return;
            }
            this.previewArea.classList.add('has-files');

            const list = document.createElement('div');
            list.className = 'attachment-preview-list';

            this.files.forEach((file, index) => {
                const card = document.createElement('div');
                card.className = 'attachment-card';

                // Thumbnail
                const thumbnail = document.createElement('div');
                thumbnail.className = 'attachment-thumbnail';

                if (file.type.startsWith('image/')) {
                    const img = document.createElement('img');
                    img.src = URL.createObjectURL(file);
                    img.onload = () => URL.revokeObjectURL(img.src); // Free memory
                    thumbnail.appendChild(img);
                } else {
                    const icon = document.createElement('i');
                    icon.className = this.getFileIcon(file.type);
                    thumbnail.appendChild(icon);
                }

                // Info (Filename)
                const info = document.createElement('div');
                info.className = 'attachment-info';
                info.textContent = file.name;
                info.title = file.name;

                // Remove Button
                const removeBtn = document.createElement('button');
                removeBtn.className = 'remove-attachment-btn';
                removeBtn.innerHTML = '<i class="fas fa-times"></i>';
                removeBtn.title = 'Remove file';
                removeBtn.onclick = (e) => {
                    e.preventDefault(); // Prevent form submit
                    this.removeFile(index);
                };

                card.appendChild(thumbnail);
                card.appendChild(info);
                card.appendChild(removeBtn);
                list.appendChild(card);
            });

            this.previewArea.appendChild(list);
        }

        getFileIcon(mimeType) {
            if (mimeType.includes('pdf')) return 'fas fa-file-pdf';
            if (mimeType.includes('word') || mimeType.includes('document')) return 'fas fa-file-word';
            if (mimeType.includes('presentation') || mimeType.includes('powerpoint')) return 'fas fa-file-powerpoint';
            if (mimeType.includes('text')) return 'fas fa-file-alt';
            return 'fas fa-file';
        }
    }

    // Initialize the manager
    const attachmentManager = new FileAttachmentManager(fileInput, attachmentPreviewArea);

    // --- Enter Key Handler (Fix for file upload issue) ---
    // Explicitly handle Enter key to ensure form submission works correctly with files
    questionInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            // Trigger the same submit handler
            tutorForm.requestSubmit(submitBtn);
        }
    });

    // --- Handle form submission ---
    tutorForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        let question = questionInput.value.trim();
        if (!question && attachmentManager.files.length === 0) return;

        // Open start page: the first message answers the waiting question in
        // its own chat. Load that chat first, keeping the typed text and files
        // untouched; the re-submit then runs the normal flow below.
        // The pending check comes first: once loading starts the page no longer counts
        // as the open start page, so a second Enter would otherwise send right away.
        if (openModeSubmitPending) return;
        if (isOpenStart()) {
            openModeSubmitPending = true;
            let ok = false;
            try {
                ok = await ensureOpenConversationLoaded();
            } finally {
                openModeSubmitPending = false;
            }
            if (!ok) return;
            // Restore the text in case anything touched it while loading.
            if (!questionInput.value.trim()) {
                questionInput.value = question;
                syncPillHasText();
            }
            tutorForm.requestSubmit(submitBtn);
            return;
        }

        // Reset scroll flag when user sends message - they want to see the response
        userHasScrolledUp = false;
        scrollToBottomBtn.style.display = 'none';

        // --- Quote Reference Integration ---
        // If there's a quoted reference, prepend it to the question
        const quoteText = window.getQuoteReference ? window.getQuoteReference() : null;
        if (quoteText) {
            question = `Regarding this passage: "${quoteText}"\n\n${question || 'Please explain this in simpler terms.'}`;
            if (window.clearQuoteReference) window.clearQuoteReference();
        }

        // --- Session Context Integration ---
        // Extract context from the user's message
        if (window.sessionContextManager) {
            window.sessionContextManager.extractContextFromMessage(question);
            window.sessionContextManager.incrementMessageCount();
        }

        // --- The Fix: Capture FormData and explicitly add files ---
        // Using FormData(tutorForm) may not reliably pick up files set via DataTransfer.
        // We explicitly add files from the attachment manager to guarantee they're included.
        const formData = new FormData(tutorForm);
        
        // Override the question field with the potentially modified question (with quote)
        // Base64-encode to prevent WAF (Imunify360) from sanitizing code snippets in the message
        formData.set('question', btoa(Array.from(new TextEncoder().encode(question), b => String.fromCharCode(b)).join('')));
        // Remove any potentially empty/stale attachment entries from native serialization
        formData.delete('attachment[]');
        
        // Explicitly add files from the manager
        attachmentManager.files.forEach(file => {
            formData.append('attachment[]', file);
        });

        // Add session context to the request
        if (window.sessionContextManager) {
            const sessionContext = window.sessionContextManager.getSystemPromptContext();
            if (sessionContext.goal) {
                formData.append('session_goal', sessionContext.goal);
            }
            if (Object.keys(sessionContext.context).length > 0) {
                formData.append('session_context', JSON.stringify(sessionContext.context));
            }
        }

        // --- Build and display the user's message ---
        let userMessageHtml = '';
        // If files are attached, create a small display for them.
        if (attachmentManager.files.length > 0) {
            userMessageHtml += `<div class="message-attachments-grid">`;
            attachmentManager.files.forEach(file => {
                const iconClass = attachmentManager.getFileIcon(file.type);
                userMessageHtml += `
                    <div class="message-attachment-pill">
                        <i class="${iconClass}"></i>
                        <span class="attachment-pill-name">${file.name}</span>
                    </div>
                `;
            });
            userMessageHtml += `</div>`;
        }
        const escapedQuestion = question.replace(/</g, "&lt;").replace(/>/g, "&gt;");
        // A silent widget auto-reply (its content is already shown in the widget
        // itself) skips the redundant chat bubble but still posts to the server below.
        const isSilent = silentNextSubmit;
        silentNextSubmit = false;
        const userMsgWrapper = isSilent ? null : addMessage('user', userMessageHtml + escapedQuestion);

        // Store original HTML for cancel-edit fallback
        const userMsgBubble = userMsgWrapper ? userMsgWrapper.querySelector('.message-content') : null;
        if (userMsgBubble) userMsgWrapper._originalHtml = userMsgBubble.innerHTML;

        // Hide welcome screen on first message and show title
        if (welcomeScreen) welcomeScreen.style.display = 'none';
        document.body.classList.remove('chat-empty');
        if (conversationTitleEl) conversationTitleEl.style.display = 'block';

        // Hide Quick Start overlay if visible
        const quickStartOverlay = document.getElementById('quick-start-overlay');
        if (quickStartOverlay && !quickStartOverlay.classList.contains('hidden')) {
            quickStartOverlay.classList.add('hidden');
        }

        // Clear inputs immediately for better UX
        questionInput.value = '';
        syncPillHasText();
        attachmentManager.clear(); // Clear the manager state and UI

        try {
            // Disable form and show typing indicator
            submitBtn.disabled = true;
            questionInput.disabled = true;
            if (window.TMWidgets && window.TMWidgets.syncResume) window.TMWidgets.syncResume(chatMessages);
            showTypingIndicator(true);
            // Use getBasePath helper for consistent URL construction
            const fetchUrl = getBasePath() + '/includes/server_mysql.php';
            if (DEBUG) console.log('Fetching from:', fetchUrl);
            const response = await fetch(fetchUrl, {
                method: 'POST',
                body: formData
            });

            if (response.status === 429) {
                await settleWidgetFocus();
                showTypingIndicator(false);
                submitBtn.disabled = false;
                questionInput.disabled = false;
                questionInput.focus();
                showCopyToast('⏳ Slow down! Wait a moment before sending again.', 'warning');
                return;
            }
            // Don't throw on a non-ok status before reading the body: the server sends a
            // proper {success:false, error:'<safe message>'} JSON body for expected failures
            // too (401 session expired, 413 file too large, etc.), not just for 200s — and
            // that message is more useful to the student than a generic "HTTP error" bubble.
            // Check if response is actually JSON before parsing
            const contentType = response.headers.get('content-type');
            if (!contentType || !contentType.includes('application/json')) {
                const text = await response.text();
                console.error('Expected JSON but got:', text.substring(0, 200));
                throw new Error('Server returned an unexpected response. Please try again.');
            }

            const result = await response.json();
            await settleWidgetFocus();

            if (result.success) {
                // Add the AI message with a "Read Aloud" button
                const messageContent = `
                    ${result.answer}
                    <div class="message-footer">
                        <button class="read-aloud-btn" title="Read aloud">
                            <i class="fas fa-volume-up"></i>
                        </button>
                        <button class="copy-btn" title="Copy response">
                            <i class="fas fa-copy"></i>
                        </button>
                        <div class="feedback-btns">
                            <button class="feedback-btn feedback-positive" title="Good response" data-rating="positive">
                                <i class="fas fa-thumbs-up"></i>
                            </button>
                            <button class="feedback-btn feedback-negative" title="Bad response" data-rating="negative">
                                <i class="fas fa-thumbs-down"></i>
                            </button>
                        </div>
                    </div>
                `;
                // The reminder ask waits until the reply has finished typing
                addMessage('ai', messageContent, true, null, false, () => {
                    if (window.TmReminderPrompt) window.TmReminderPrompt.onReply(chatMessages);
                });
                updateContactChip(result.contactState);

                // Event listeners are now attached in finalizeMessage after typing is complete

                // Handle conversation ID and title updates
                if (result.conversation_id) {
                    conversationIdInput.value = result.conversation_id;

                    // Set user message ID on the user message wrapper
                    if (result.user_message_id && userMsgWrapper) {
                        userMsgWrapper.setAttribute('data-message-id', result.user_message_id);
                        updateEditButtons();
                    }

                    // Update URL if we aren't already on this conversation's page
                    if (!window.location.href.includes(`chat/${result.conversation_id}`)) {
                        const baseUrl = getBasePath();
                        history.pushState({}, '', `${baseUrl}/chat/${result.conversation_id}`);
                    }

                    // A new chat is listed under its placeholder name right away; the
                    // real title is fetched separately so the answer never waited on it.
                    if (result.needs_title) {
                        await loadChatHistory();
                        highlightActiveConversation(result.conversation_id);
                        requestConversationTitle(result.conversation_id);
                    } else {
                        // Not a new chat, just highlight if needed
                        const existingLink = chatHistoryContainer.querySelector(`[data-conversation-id="${result.conversation_id}"]`);
                        if (!existingLink) {
                            await loadChatHistory();
                            highlightActiveConversation(result.conversation_id);
                        }
                    }
                    maybeDetectInterests(result.conversation_id, question);
                }

                // A progress block only ever comes back once an outline/milestones exist
                // server-side — proof (not a guess) that the next typing indicator should
                // say "considering your answer", not "building your lesson outline".
                if (result.progress) {
                    outlineEstablished = true;
                }

                // Update session context with server-side progress data (hybrid progress with milestones).
                // Deliberately no toast here: naming a milestone's title exposes internal curriculum
                // planning the student was never meant to see (the same reason widget machinery is
                // never named in prose), and "complete" implies a certainty this keyword-overlap
                // heuristic doesn't back up. The header progress dots (updated below) are the only
                // signal shown — abstract, doesn't overclaim, doesn't leak the outline structure.
                if (result.progress && window.sessionContextManager) {
                    window.sessionContextManager.updateFromServerProgress(result.progress);
                    if (DEBUG) console.log('Progress updated:', result.progress.percentage + '%',
                        `(${result.progress.milestonesCompleted}/${result.progress.milestonesTotal} milestones)`);
                }
            } else {
                addMessage('ai', `<div class="error-message"><i class="fas fa-exclamation-circle"></i><span>${result.error || 'Something went wrong. Please try again.'}</span></div>`);
            }
        } catch (error) {
            if (DEBUG) console.error('Fetch Error:', error);
            await settleWidgetFocus();
            addMessage('ai', `<div class="error-message"><i class="fas fa-exclamation-circle"></i><span>Sorry, I couldn't connect to the server. Please try again.</span></div>`);
        } finally {
            showTypingIndicator(false);
            submitBtn.disabled = false;
            questionInput.disabled = false;
            questionInput.focus();
        }
    });



    // --- Handle "New Chat" button ---
    newChatBtn.addEventListener('click', () => {
        convoLoadSeq++;                                  // a chat still loading must not draw over this
        forgetConversation(conversationIdInput.value);   // the chat being left may have changed
        // Update URL to /chat
        const baseUrl = getBasePath();
        history.pushState({}, '', `${baseUrl}/chat`);
        if (window.TMWidgets) window.TMWidgets.dismiss();

        // Clear old messages and show the welcome screen
        chatMessages.innerHTML = '';
        chatMessages.appendChild(welcomeScreen);
        welcomeScreen.style.display = 'flex';
        conversationIdInput.value = '';
        outlineEstablished = false;  // a fresh chat: its first reply may build the lesson outline
        solvedCheckQuestions = new Set();
        solvedChipChoices = new Map();
        solvedTaskAnswers = new Map();
        solvedExercises = new Map();
        highlightActiveConversation(null);

        // Reset conversation title to default and hide it
        if (conversationTitleEl) {
            conversationTitleEl.textContent = 'TutorMind';
            conversationTitleEl.style.display = 'none';
        }
        document.body.classList.add('chat-empty');
        document.body.classList.remove('tm-encoded', 'tm-thinking', 'tm-loading-chat');
        const newChatChip = document.getElementById('contactChip');
        if (newChatChip) newChatChip.style.display = 'none';
        setStartMode('fresh');
        updateWaitKeyDisplay();

        // Clear session context
        if (window.sessionContextManager) {
            window.sessionContextManager.clear();
        }
    });

    // Initialize
    loadPersonalizedSuggestions();

    // --- Functions ---

    // Names a new chat in the background (action=generate_title) and swaps the
    // placeholder in the header and sidebar once it arrives. Failure is harmless:
    // the chat just keeps its placeholder name.
    async function requestConversationTitle(conversationId) {
        try {
            const formData = new FormData();
            formData.append('action', 'generate_title');
            formData.append('id', conversationId);
            const response = await fetch(getBasePath() + '/includes/server_mysql.php', { method: 'POST', body: formData });
            const data = await response.json();
            if (!data.success || !data.title) return;
            if (conversationTitleEl && String(conversationIdInput.value) === String(conversationId)) {
                conversationTitleEl.textContent = data.title;
            }
            await loadChatHistory();
            if (String(conversationIdInput.value) === String(conversationId)) highlightActiveConversation(conversationId);
        } catch (e) {
            if (DEBUG) console.log('Title request failed:', e);
        }
    }

    // When a student says they like or play something, ask the server to note it as a
    // suggestion they can accept in Settings. The server re-checks and rate-limits; this
    // gate (same idea as interests_cue_in_text() in includes/interests.php) only keeps
    // the request from firing on every message. Silent either way.
    const INTEREST_CUE = /\b(i\s+(really\s+|just\s+|actually\s+)?(love|like|enjoy|play|watch|listen\s+to|follow|collect|draw|cook|bake|code|build|stan)|i'?m\s+(really\s+)?(into|obsessed\s+with|a\s+(big\s+)?fan\s+of|addicted\s+to)|my\s+(favou?rite|hobby|hobbies)|fan\s+of|into\s+\w+|obsessed\s+with|after\s+school\s+i)\b/i;
    function maybeDetectInterests(conversationId, userText) {
        if (!conversationId || !userText || userText.length < 12 || !INTEREST_CUE.test(userText)) return;
        const formData = new FormData();
        formData.append('action', 'detect_interests');
        formData.append('id', conversationId);
        fetch(getBasePath() + '/includes/server_mysql.php', { method: 'POST', body: formData }).catch(() => {});
    }

    async function loadPersonalizedSuggestions() {
        // Only load if we are on the welcome screen
        const welcomeScreen = document.getElementById('welcome-screen');
        if (!welcomeScreen || welcomeScreen.style.display === 'none') return;

        try {
            const fetchUrl = getBasePath() + '/includes/server_mysql.php';
            const response = await fetch(`${fetchUrl}?action=generate_suggestions`);
            const data = await response.json();

            if (data.success && data.suggestions) {
                const pills = document.querySelectorAll('.suggestion-pill');

                // Update pills based on the returned keys
                pills.forEach(pill => {
                    const iconText = pill.querySelector('.pill-icon').nextSibling.textContent.trim().toLowerCase();
                    let key = '';

                    if (iconText.includes('explain')) key = 'explain';
                    else if (iconText.includes('write')) key = 'write';
                    else if (iconText.includes('build')) key = 'build';
                    else if (iconText.includes('research')) key = 'research';

                    if (key && data.suggestions[key]) {
                        pill.dataset.prompt = data.suggestions[key];
                        // Optional: Add a subtle animation to show update
                        pill.style.opacity = '0.5';
                        setTimeout(() => pill.style.opacity = '1', 300);
                    }
                });
            }
        } catch (error) {
            console.error('Failed to load suggestions:', error);
        }
    }

    // --- Function to load chat history from server ---
    function buildHistoryItem(convo) {
        const historyItem = document.createElement('div');
        historyItem.className = 'history-item';

        const link = document.createElement('a');
        link.href = `chat/${convo.id}`;
        link.className = 'history-link';
        link.title = convo.title;
        link.dataset.conversationId = convo.id;
        link.addEventListener('click', (e) => {
            e.preventDefault();
            loadConversation(convo.id);
        });

        const titleSpan = document.createElement('span');
        titleSpan.className = 'tm-history-title';
        titleSpan.textContent = convo.title;
        link.appendChild(titleSpan);

        if (convo.awaiting) {
            const dot = document.createElement('span');
            dot.className = 'tm-wait-dot';
            dot.title = 'Waiting for your answer';
            const sr = document.createElement('span');
            sr.className = 'sr-only';
            sr.textContent = 'Waiting for your answer';
            dot.appendChild(sr);
            link.appendChild(dot);
        }

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'edit-btn';
        editBtn.title = 'Rename';
        editBtn.setAttribute('aria-label', 'Rename ' + convo.title);
        editBtn.innerHTML = '<i class="fas fa-pencil-alt" aria-hidden="true"></i>';
        editBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            enableRename(historyItem, convo.id, convo.title);
        });

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'delete-btn';
        deleteBtn.title = 'Delete';
        deleteBtn.setAttribute('aria-label', 'Delete ' + convo.title);
        deleteBtn.innerHTML = '<i class="fas fa-trash-alt" aria-hidden="true"></i>';
        deleteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            deleteConversation(convo.id, historyItem);
        });

        historyItem.appendChild(link);
        historyItem.appendChild(editBtn);
        historyItem.appendChild(deleteBtn);
        return historyItem;
    }

    function buildHistoryEmpty() {
        const empty = document.createElement('div');
        empty.className = 'history-empty';
        const title = document.createElement('p');
        title.className = 'history-empty-title';
        title.textContent = 'No conversations yet';
        const sub = document.createElement('p');
        sub.className = 'history-empty-sub';
        sub.textContent = 'Start a new chat to begin learning!';
        empty.appendChild(title);
        empty.appendChild(sub);
        return empty;
    }

    function updateWaitKeyDisplay() {
        document.querySelectorAll('.tm-wait-key').forEach(key => {
            const scope = key.closest('#mobile-history-tray') || key.closest('#sidebar') || key.parentElement;
            if (!scope) return;
            key.hidden = !scope.querySelector('.tm-wait-dot');
        });
    }

    async function loadChatHistory(showSkeleton = true) {
        const trayContent = document.querySelector('.history-tray-content');
        // A quiet refresh never interrupts a rename, and keeps the list if it fails
        const quiet = !showSkeleton;
        const renaming = () => !!document.querySelector('.tm-rename-input');
        if (quiet && renaming()) return;
        // Show skeleton loader while fetching (sidebar only; the tray keeps its list)
        if (showSkeleton && chatHistoryContainer) {
            chatHistoryContainer.innerHTML = `
                <div class="history-skeleton">
                    <div class="history-skeleton-item"></div>
                    <div class="history-skeleton-item"></div>
                    <div class="history-skeleton-item"></div>
                    <div class="history-skeleton-item"></div>
                </div>`;
        }
        try {
            const fetchUrl = getBasePath() + '/includes/server_mysql.php';
            const response = await fetch(`${fetchUrl}?action=history`);
            const result = await response.json();
            if (quiet && renaming()) return;

            if (result.success && Array.isArray(result.history)) {
                if (chatHistoryContainer) {
                    chatHistoryContainer.innerHTML = '';
                    result.history.forEach(convo => chatHistoryContainer.appendChild(buildHistoryItem(convo)));
                    if (!result.history.length) chatHistoryContainer.appendChild(buildHistoryEmpty());
                }
                if (trayContent) {
                    trayContent.innerHTML = '';
                    result.history.forEach(convo => trayContent.appendChild(buildHistoryItem(convo)));
                    if (!result.history.length) trayContent.appendChild(buildHistoryEmpty());
                }
            } else {
                if (chatHistoryContainer && !quiet) chatHistoryContainer.innerHTML = '';
            }
        } catch (error) {
            if (chatHistoryContainer && !quiet) chatHistoryContainer.innerHTML = '';
            if (DEBUG) console.error('Error loading chat history:', error);
        } finally {
            highlightActiveConversation(conversationIdInput.value || null);
            updateWaitKeyDisplay();
        }
    }

    // --- Function to load a specific conversation ---
    async function loadConversation(id) {
        if (window.TMWidgets) window.TMWidgets.dismiss(); // a question in focus belongs to the old chat
        const seq = ++convoLoadSeq;
        // The chat being left may have changed while open: its remembered copy is stale
        const leaving = conversationIdInput.value;
        if (leaving && String(leaving) !== String(id)) forgetConversation(leaving);

        // Update URL to /chat/{id}
        history.pushState({}, '', `${getBasePath()}/chat/${id}`);

        // Answer the click at once: the chat is marked, titled and shown as loading before
        // the network replies (it used to leave the old chat on screen until then)
        highlightActiveConversation(id);
        const listLink = document.querySelector(`#chat-history-container a[data-conversation-id="${CSS.escape(String(id))}"]`);
        if (conversationTitleEl && listLink) {
            const titleText = listLink.querySelector('.tm-history-title');
            conversationTitleEl.textContent = titleText ? titleText.textContent : listLink.textContent;
            conversationTitleEl.style.display = 'block';
        }
        welcomeScreen.style.display = 'none';
        document.body.classList.remove('chat-empty');
        conversationIdInput.value = id;
        outlineEstablished = true;   // an existing chat: its next reply is a follow-up, not an outline build
        // The dotted bridge under the header runs while the chat loads (tm-chat.css section 14),
        // so the thread itself stays empty; screen readers still get the status
        chatMessages.innerHTML = '<div class="chat-loading" role="status" aria-live="polite"><span class="sr-only">Loading chat…</span></div>';
        document.body.classList.add('tm-loading-chat');

        try {
            const result = await fetchConversation(id);
            if (seq !== convoLoadSeq) return false; // another chat (or a new one) was opened meanwhile

            if (result.success) {
                // Hide welcome screen and clear any existing messages
                // Hide welcome screen and clear any existing messages
                welcomeScreen.style.display = 'none';
                document.body.classList.remove('chat-empty');
                chatMessages.innerHTML = '';
                conversationIdInput.value = id;
                if (!result.conversation.contactState) {
                    document.body.classList.remove('tm-encoded');
                }
                updateContactChip(result.conversation.contactState);
                // Find last user message index for edit button.
                // Silent tm-check/tm-chips/tm-task echoes are excluded (they are
                // filtered out during the render loop below) so lastUserIndex reflects
                // the last *visible* user bubble, keeping the edit button correct.
                let lastUserIndex = -1;
                result.conversation.chat_history.forEach((item, i) => {
                    if (item.role !== 'user') return;
                    const parts = Array.isArray(item.parts) ? item.parts : [item.parts];
                    const text = parts.map(p => (p && p.text) ? p.text : '').join('');
                    if (isSilentWidgetEcho(text)) return; // silent echo — skip
                    lastUserIndex = i;
                });

                // Rebuild which tm-check/tm-chips/tm-task questions were already
                // answered, from the silent echo messages tm-widgets.js posts.
                solvedCheckQuestions = new Set();
                solvedChipChoices = new Map();
                solvedTaskAnswers = new Map();
                solvedExercises = new Map();
                result.conversation.chat_history.forEach((item) => {
                    if (item.role !== 'user') return;
                    const parts = Array.isArray(item.parts) ? item.parts : [item.parts];
                    parts.forEach((part) => {
                        if (!part || !part.text) return;
                        const q = extractSolvedCheckQuestion(part.text);
                        if (q) { solvedCheckQuestions.add(q); return; }
                        const chip = extractSolvedChipChoice(part.text);
                        if (chip) { solvedChipChoices.set(chip.question, chip.choice); return; }
                        const task = extractSolvedTaskAnswer(part.text);
                        if (task) { solvedTaskAnswers.set(task.question, task.answer); return; }
                        const exercise = extractSolvedExercise(part.text);
                        if (exercise) { solvedExercises.set(exercise.question, exercise.detail); }
                    });
                });

                result.conversation.chat_history.forEach((item, index) => {
                    // The user's message in history includes file context, which we don't want to re-display.
                    // We'll just show the question part.
                    if (item.role === 'user') {
                        let userMessageHtml = '';
                        let userQuestion = '';

                        // Check if parts is an array (new format) or object (old format/single text)
                        const parts = Array.isArray(item.parts) ? item.parts : [item.parts];

                        // Build attachment pills container
                        const attachmentPills = [];

                        parts.forEach(part => {
                            if (part.inline_data) {
                                // Check if the data was stripped for performance
                                if (part.inline_data._removed || !part.inline_data.data) {
                                    // Show a lightweight placeholder pill instead of the full image
                                    attachmentPills.push(`
                                        <div class="message-attachment-pill">
                                            <i class="fas fa-image"></i>
                                            <span class="attachment-pill-name">Image Attached</span>
                                        </div>
                                    `);
                                } else {
                                    // Full image data available - show thumbnail
                                    const mimeType = part.inline_data.mime_type;
                                    const base64Data = part.inline_data.data;
                                    attachmentPills.push(`
                                        <div class="history-image-container" style="width: 100px; height: 100px; border-radius: 8px; overflow: hidden; border: 1px solid var(--border);">
                                            <img src="data:${mimeType};base64,${base64Data}" style="width: 100%; height: 100%; object-fit: cover;" alt="Attached Image">
                                        </div>
                                    `);
                                }
                            } else if (part.text) {
                                if (part.text.startsWith("Context from uploaded file")) {
                                    // Document attachment - show pill ONLY, hide the context
                                    const match = part.text.match(/Context from uploaded file '([^']+)':/);
                                    const filename = match ? match[1] : "Document";
                                    attachmentPills.push(`
                                        <div class="message-attachment-pill">
                                            <i class="fas fa-file-alt"></i>
                                            <span class="attachment-pill-name">${filename}</span>
                                        </div>
                                    `);
                                    // DO NOT add this to userQuestion - it's context, not the question
                                } else {
                                    // This is the actual user question
                                    userQuestion += part.text;
                                }
                            }
                        });

                        // A silent widget echo (see extractSolvedCheckQuestion /
                        // extractSolvedChipChoice / extractSolvedTaskAnswer) is already
                        // reflected in the widget itself — skip the duplicate bubble.
                        if (isSilentWidgetEcho(userQuestion)) {
                            return;
                        }

                        // Assemble the final message HTML
                        if (attachmentPills.length > 0) {
                            userMessageHtml += '<div class="message-attachments-grid">';
                            userMessageHtml += attachmentPills.join('');
                            userMessageHtml += '</div>';
                        }

                        // Add the user's question (escaped for safety)
                        // Determine if this is the last user message (for edit button)
                        const isLastUser = index === lastUserIndex;
                        const msgWrapper = addMessage(
                            'user',
                            userMessageHtml + userQuestion.replace(/</g, "&lt;").replace(/>/g, "&gt;"),
                            false,
                            item.message_id || null,
                            item.is_edited || false
                        );
                        // Store original HTML for cancel-edit
                        const bubble = msgWrapper.querySelector('.message-content');
                        if (bubble) msgWrapper._originalHtml = bubble.innerHTML;
                    } else {
                        // Add the AI message with a "Read Aloud" button when loading from history
                        const messageContent = `
                            ${item.parts[0].text}
                            <div class="message-footer">
                                    <button class="read-aloud-btn" title="Read aloud">
                                        <i class="fas fa-volume-up"></i>
                                    </button>
                                    <button class="copy-btn" title="Copy response">
                                        <i class="fas fa-copy"></i>
                                    </button>
                            </div>
                        `;
                        addMessage('ai', messageContent, false, item.message_id || null);
                        // Attach event listener to the new button
                        const newButton = chatMessages.lastElementChild.querySelector('.read-aloud-btn');
                        if (newButton) newButton.addEventListener('click', handleReadAloud);
                        const newCopyButton = chatMessages.lastElementChild.querySelector('.copy-btn');
                        if (newCopyButton) newCopyButton.addEventListener('click', handleCopyClick);
                    }
                });
                // Add edit buttons after all messages are loaded
                updateEditButtons();
                if (window.TMWidgets && window.TMWidgets.syncResume) window.TMWidgets.syncResume(chatMessages);
                highlightActiveConversation(id);

                // Update the conversation title in the header and show it
                if (conversationTitleEl && result.conversation.title) {
                    conversationTitleEl.textContent = result.conversation.title;
                    conversationTitleEl.style.display = 'block';
                }
                return true;
            }
            throw new Error('Conversation could not be loaded');
        } catch (error) {
            if (seq !== convoLoadSeq) return false; // the student has moved on; this failure isn't theirs to see
            console.error('Error loading conversation:', error);
            chatMessages.innerHTML = '';
            const failed = document.createElement('div');
            failed.className = 'chat-load-failed';
            failed.setAttribute('role', 'alert');
            failed.style.cssText = 'display:flex; flex-direction:column; align-items:center; gap:0.75rem; padding:3rem 0; color:var(--text-secondary);';
            failed.innerHTML = '<p>This chat didn’t load.</p>';
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'retry-load-btn';
            retry.textContent = 'Try again';
            retry.addEventListener('click', () => {
                if (isOpenStart()) {
                    ensureOpenConversationLoaded();
                } else {
                    loadConversation(id);
                }
            });
            failed.appendChild(retry);
            chatMessages.appendChild(failed);
            showCopyToast('Could not load this conversation. Please try again.', 'error');
            return false;
        } finally {
            // A newer load owns the indicator now; only the latest one switches it off
            if (seq === convoLoadSeq) document.body.classList.remove('tm-loading-chat');
        }
    }

    // --- Function to delete a conversation ---
    // The screen changes first and the server catches up: the item leaves the list and an
    // open chat gives way to a new one the moment the student confirms. It used to wait for
    // the delete, then rebuild the whole list behind a skeleton; and the open-chat check
    // compared the input's string value to a numeric id with ===, so it never matched and
    // the deleted chat stayed on screen. If the server refuses, the list is reloaded so the
    // chat comes back rather than vanishing only on this screen.
    async function deleteConversation(id, historyItem) {
        const confirmed = await TmDialog.confirm({
            title: 'Delete this chat?',
            message: 'This conversation will be permanently removed. This action cannot be undone.',
            confirmLabel: 'Delete',
            cancelLabel: 'Keep it',
            destructive: true
        });
        if (!confirmed) return;

        forgetConversation(id);
        if (String(conversationIdInput.value) === String(id)) {
            newChatBtn.click(); // the open chat was deleted: go straight to a new one
        }
        // Every list showing it: the sidebar and the mobile history tray (server-rendered,
        // so nothing else would ever take it out of there)
        historyItem?.remove();
        document.querySelectorAll(`[data-conversation-id="${CSS.escape(String(id))}"]`)
            .forEach(el => (el.closest('.history-item') || el).remove());
        highlightActiveConversation(conversationIdInput.value || null);
        updateWaitKeyDisplay();

        try {
            const fetchUrl = getBasePath() + '/includes/server_mysql.php';
            // A state change, so POST (the id stays in the query string; tm-csrf.js adds the token)
            const response = await fetch(`${fetchUrl}?action=delete_conversation&id=${encodeURIComponent(id)}`, { method: 'POST' });
            const result = await response.json();
            if (!result.success) throw new Error(result.error || 'delete refused');
        } catch (error) {
            console.error('Error deleting conversation:', error);
            showCopyToast('Could not delete the conversation. Please try again.', 'error');
            loadChatHistory(); // put it back in the list
        }
    }

    // --- Function to enable renaming a conversation ---
    function enableRename(historyItem, id, currentTitle) {
        if (!historyItem) return;
        const link = historyItem.querySelector('a');
        if (!link) return;
        const buttons = historyItem.querySelectorAll('button');
        const titleSpan = link.querySelector('.tm-history-title');
        const setTitle = (text) => {
            if (titleSpan) titleSpan.textContent = text;
            else link.textContent = text;
            link.title = text; // Update tooltip as well
        };

        // Hide link and buttons
        link.style.display = 'none';
        buttons.forEach(btn => btn.style.display = 'none');

        const input = document.createElement('input');
        input.type = 'text';
        input.value = currentTitle;
        input.className = 'tm-rename-input';
        input.setAttribute('aria-label', 'Chat title');

        const finishEditing = async () => {
            const newTitle = input.value.trim();

            // Restore UI
            link.style.display = '';
            buttons.forEach(btn => btn.style.display = '');
            input.remove();

            if (newTitle && newTitle !== currentTitle) {
                setTitle(newTitle); // Optimistic update

                // Send update to server
                try {
                    const formData = new FormData();
                    formData.append('action', 'rename_conversation');
                    formData.append('id', id);
                    formData.append('title', newTitle);

                    const fetchUrl = getBasePath() + '/includes/server_mysql.php';
                    const response = await fetch(fetchUrl, {
                        method: 'POST',
                        body: formData
                    });
                    const result = await response.json();
                    forgetConversation(id); // its remembered copy carries the old title
                    if (!result.success) {
                        await TmDialog.alert({ title: 'Rename Failed', message: 'Error renaming conversation: ' + result.error, type: 'alert' });
                        setTitle(currentTitle);
                    }
                } catch (error) {
                    console.error('Rename failed:', error);
                    await TmDialog.alert({ title: 'Connection Error', message: 'Could not connect to the server to rename.', type: 'warning' });
                    setTitle(currentTitle);
                }
            }
        };

        input.addEventListener('blur', finishEditing);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                input.blur(); // Trigger the blur event to save
            } else if (e.key === 'Escape') {
                input.removeEventListener('blur', finishEditing); // Prevent saving on escape
                input.blur();
            }
        });

        historyItem.prepend(input);
        input.focus();
        input.select();
    }

    // --- Function to highlight the active chat in the sidebar and tray ---
    function highlightActiveConversation(id) {
        const allLinks = document.querySelectorAll('.history-item a[data-conversation-id]');
        allLinks.forEach(link => {
            link.classList.remove('active');
            link.removeAttribute('aria-current');
        });
        if (id) {
            allLinks.forEach(link => {
                if (String(link.dataset.conversationId) === String(id)) {
                    link.classList.add('active');
                    link.setAttribute('aria-current', 'page');
                }
            });
        }
    }

    // --- Expose functions to global scope for SSR onclick handlers ---
    window.loadConversation = loadConversation;
    window.deleteConversation = deleteConversation;
    window.enableRename = enableRename;

    // --- Sidebar Toggle (Desktop & Mobile) ---
    const mobileMenuToggle = document.getElementById('mobile-menu-toggle');

    if (sidebar) {
        const overlay = document.getElementById('sidebar-overlay') || document.getElementById('mobile-sidebar-overlay');

        // Restore state from localStorage on load (Desktop only)
        if (!window.isMobile || !window.isMobile()) {
            const isCollapsed = localStorage.getItem('sidebarCollapsed') === 'true';
            if (isCollapsed) {
                sidebar.classList.add('collapsed');
                document.body.classList.add('sidebar-collapsed');
            }
        }

        // Internal Sidebar Toggle (Desktop: Collapse, Mobile: Close)
        if (menuToggle) {
            menuToggle.addEventListener('click', () => {
                if (!window.isMobile || !window.isMobile()) {
                    // Desktop: Toggle collapse
                    sidebar.classList.toggle('collapsed');
                    document.body.classList.toggle('sidebar-collapsed');
                    localStorage.setItem('sidebarCollapsed', sidebar.classList.contains('collapsed'));
                } else {
                    // Mobile: Close sidebar
                    sidebar.classList.remove('open');
                    if (overlay) overlay.classList.add('hidden');
                }
            });
        }

        // Header Toggle (Mobile Only: Open)
        if (mobileMenuToggle) {
            mobileMenuToggle.addEventListener('click', () => {
                sidebar.classList.add('open');
                if (overlay) overlay.classList.remove('hidden');
            });
        }

        if (overlay) {
            overlay.addEventListener('click', () => {
                sidebar.classList.remove('open');
                overlay.classList.add('hidden');
            });
        }

        // Handle resize to reset states if needed
        window.addEventListener('resize', () => {
            if (!window.isMobile || !window.isMobile()) {
                sidebar.classList.remove('open');
                if (overlay) overlay.classList.add('hidden');
                // Restore collapsed state
                const isCollapsed = localStorage.getItem('sidebarCollapsed') === 'true';
                sidebar.classList.toggle('collapsed', isCollapsed);
                document.body.classList.toggle('sidebar-collapsed', isCollapsed);
            } else {
                sidebar.classList.remove('collapsed');
                document.body.classList.remove('sidebar-collapsed');
            }
        });
    }

    // --- User Account Dropdown Logic ---
    if (userAccountTrigger && userAccountMenu) {
        userAccountTrigger.addEventListener('click', (e) => {
            e.stopPropagation(); // Prevent the document click listener from closing it immediately
            const isHidden = userAccountMenu.classList.toggle('hidden');
            if (userAccountChevron) {
                userAccountChevron.classList.toggle('rotate-180', !isHidden);
            }
        });

        // Close dropdown if clicking outside
        document.addEventListener('click', (e) => {
            const dropdown = document.getElementById('user-account-dropdown');
            if (dropdown && !dropdown.contains(e.target)) {
                userAccountMenu.classList.add('hidden');
            }
        });
    }

    // --- Open start page: "Ask about something else" switches to fresh ---
    const askOtherBtn = document.getElementById('tmAskOtherBtn');
    if (askOtherBtn) {
        askOtherBtn.addEventListener('click', () => {
            setStartMode('fresh');
            if (questionInput) questionInput.focus();
        });
    }

    // --- Suggestion Pill Click Logic ---
    document.querySelectorAll('.suggestion-card, .suggestion-pill').forEach(btn => {
        btn.addEventListener('click', () => {
            const promptText = btn.dataset.prompt;
            questionInput.value = promptText;
            syncPillHasText();
            questionInput.focus();
        });
        // Add keyboard accessibility
        btn.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                btn.click();
            }
        });
    });


    // --- Settings Modal Trigger ---
    const openSettingsBtn = document.getElementById('open-settings-btn');
    if (openSettingsBtn) {
        openSettingsBtn.addEventListener('click', (e) => {
            e.preventDefault();
            // The settingsManager is created and attached to the window by settings.js
            if (window.settingsManager) {
                window.settingsManager.open();
            }
        });
    }

    // --- Personalization shortcut: opens Settings on the Personalization tab
    // (learning profile + how the tutor teaches) ---
    const openPersonalizationBtn = document.getElementById('open-personalization-btn');
    if (openPersonalizationBtn) {
        openPersonalizationBtn.addEventListener('click', (e) => {
            e.preventDefault();
            if (window.settingsManager) {
                window.settingsManager.open();
                window.settingsManager.switchTab('personalization');
            }
        });
    }

    // --- General Feedback Modal Trigger ---
    const openFeedbackBtn = document.getElementById('open-feedback-btn');
    if (openFeedbackBtn) {
        openFeedbackBtn.addEventListener('click', (e) => {
            e.preventDefault();
            showGeneralFeedbackModal();
        });
    }
    // The help page's "Still stuck?" button lands on chat#feedback
    if (location.hash === '#feedback') {
        history.replaceState(null, '', location.pathname + location.search);
        showGeneralFeedbackModal();
    }
    // Guided tour (tm-tour.js). The help page's "Take the tour" lands on chat#tour;
    // otherwise it runs once for someone new, and its three-dots stop runs once on
    // a later visit if they took the tour before having a conversation.
    if (window.TmTour) {
        if (location.hash === '#tour') {
            history.replaceState(null, '', location.pathname + location.search);
            window.TmTour.startWhenReady('chat');
        } else if (!window.TmTour.startIfNew('chat')) {
            window.TmTour.startIfNew('dots');
        }
    }

    // --- General Feedback Modal ---
    async function showGeneralFeedbackModal() {
        const modal = document.createElement('div');
        modal.className = 'feedback-modal-overlay';
        modal.innerHTML = `
            <div class="feedback-modal general-feedback-modal">
                <h3><i class="fas fa-comment-dots"></i> Send Feedback</h3>
                <p>Help us improve TutorMind! Share your thoughts, suggestions, or report issues.</p>
                
                <div class="feedback-category-select">
                    <label>Category</label>
                    <select id="general-feedback-category">
                        <option value="suggestion">💡 Suggestion</option>
                        <option value="bug">🐛 Bug Report</option>
                        <option value="feature">✨ Feature Request</option>
                        <option value="other">📝 Other</option>
                    </select>
                </div>
                
                <div class="feedback-rating-select">
                    <label>How would you rate your experience?</label>
                    <div class="rating-options">
                        <button type="button" class="rating-option" data-rating="positive" title="Great">😊</button>
                        <button type="button" class="rating-option" data-rating="neutral" title="Okay">😐</button>
                        <button type="button" class="rating-option" data-rating="negative" title="Needs improvement">😞</button>
                    </div>
                </div>
                
                <textarea id="general-feedback-comment" placeholder="Tell us more..." rows="4"></textarea>
                
                <div class="feedback-modal-actions">
                    <button class="feedback-modal-skip">Cancel</button>
                    <button class="feedback-modal-submit">Send Feedback</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
        
        // Handle rating selection
        let selectedRating = 'neutral';
        modal.querySelectorAll('.rating-option').forEach(btn => {
            btn.addEventListener('click', () => {
                modal.querySelectorAll('.rating-option').forEach(b => b.classList.remove('selected'));
                btn.classList.add('selected');
                selectedRating = btn.dataset.rating;
            });
        });
        
        // Focus textarea
        setTimeout(() => modal.querySelector('textarea').focus(), 100);
        
        // Handle cancel
        modal.querySelector('.feedback-modal-skip').addEventListener('click', () => {
            document.body.removeChild(modal);
        });
        
        // Handle submit
        modal.querySelector('.feedback-modal-submit').addEventListener('click', async () => {
            const category = modal.querySelector('#general-feedback-category').value;
            const comment = modal.querySelector('#general-feedback-comment').value.trim();
            
            if (!comment) {
                modal.querySelector('textarea').focus();
                modal.querySelector('textarea').placeholder = 'Please enter your feedback...';
                return;
            }
            
            // Submit to server
            try {
                const formData = new FormData();
                formData.append('action', 'submit_feedback');
                formData.append('type', 'general');
                formData.append('rating', selectedRating);
                formData.append('comment', comment);
                formData.append('category', category);
                formData.append('page_url', window.location.href);
                
                const fetchUrl = getBasePath() + '/includes/server_mysql.php';
                const response = await fetch(fetchUrl, {
                    method: 'POST',
                    body: formData
                });
                
                const result = await response.json();
                document.body.removeChild(modal);
                
                if (result.success) {
                    showCopyToast('Thank you for your feedback!', 'success');
                } else {
                    showCopyToast('Could not submit feedback', 'error');
                }
            } catch (error) {
                console.error('Feedback submission failed:', error);
                document.body.removeChild(modal);
                showCopyToast('Could not submit feedback', 'error');
            }
        });
        
        // Close on overlay click
        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                document.body.removeChild(modal);
            }
        });
    }

    // --- Combined "+" panel: add files, or a quick-start goal ---
    const attachTrigger = document.getElementById('attachTrigger');
    const attachPanel = document.getElementById('attachPanel');
    const panelBackdrop = document.getElementById('panelBackdrop');
    const addFilesRow = document.getElementById('addFilesRow');

    if (attachTrigger && attachPanel) {
        const openPanel = () => {
            attachPanel.classList.add('open');
            if (panelBackdrop) panelBackdrop.classList.add('open');
            attachTrigger.setAttribute('aria-expanded', 'true');
        };
        const closePanel = () => {
            attachPanel.classList.remove('open');
            if (panelBackdrop) panelBackdrop.classList.remove('open');
            attachTrigger.setAttribute('aria-expanded', 'false');
        };

        attachTrigger.addEventListener('click', (e) => {
            e.stopPropagation();
            attachPanel.classList.contains('open') ? closePanel() : openPanel();
        });
        if (panelBackdrop) panelBackdrop.addEventListener('click', closePanel);
        document.addEventListener('click', (e) => {
            if (!attachPanel.contains(e.target) && e.target !== attachTrigger) closePanel();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') closePanel();
        });

        // "Add photos & files" — same trigger the old attach button used
        if (addFilesRow) {
            addFilesRow.addEventListener('click', () => {
                closePanel();
                document.getElementById('file-attachment')?.click();
            });
        }

        // Quick-start goals
        const goalRows = attachPanel.querySelectorAll('.goal-row');

        // Prompt templates for each goal
        const promptTemplates = {
            homework_help: "Help me with my homework on ",
            test_prep: "I have a test coming up on ",
            explore: "I want to learn more about ",
            practice: "Give me practice problems on "
        };

        goalRows.forEach(item => {
            item.addEventListener('click', () => {
                const goal = item.dataset.goal;
                // A quick start always starts a fresh chat, never the waiting one
                setStartMode('fresh');

                // Set the session goal using SessionContextManager. With no chat
                // open (home screen), only remember the goal — the first message
                // creates the conversation, so an unused quick start doesn't leave
                // an empty chat behind. Mid-conversation, keep starting a session.
                if (window.sessionContextManager) {
                    if (!conversationIdInput.value) {
                        window.sessionContextManager.startPending(goal);
                    } else {
                        window.sessionContextManager.create(goal).then(session => {
                            if (session.id) {
                                conversationIdInput.value = session.id;
                            }
                        });
                    }
                }

                // Insert prompt template into input
                const template = promptTemplates[goal] || '';
                questionInput.value = template;
                syncPillHasText();

                closePanel();

                // Focus the input and place cursor at the end
                questionInput.focus();
                questionInput.setSelectionRange(template.length, template.length);
            });
        });
    }

    // Swap mic/voice-mode for the send button the moment there's text — mirrors
    // the reviewed mockup. Setting questionInput.value programmatically (mic
    // dictation, quick-start, suggestion pills, clearing after send) doesn't
    // fire a native 'input' event, so each of those call sites also calls this
    // directly. Function declaration, so it's callable from anywhere above it
    // in this scope too — see syncPillHasText() calls elsewhere in this file.
    if (questionInput) questionInput.addEventListener('input', syncPillHasText);
    syncPillHasText();

    // Onboarding (and the home page) hands over the first question the learner
    // picked. Prefill it, never auto-send, in a fresh chat.
    try {
        const firstPrompt = sessionStorage.getItem('tm_first_prompt');
        const homePrompt = sessionStorage.getItem('tm_home_question');
        sessionStorage.removeItem('tm_first_prompt');
        sessionStorage.removeItem('tm_home_question');
        const incomingPrompt = firstPrompt || homePrompt;
        if (incomingPrompt) {
            setStartMode('fresh');
            if (questionInput && !conversationIdInput.value) {
                questionInput.value = incomingPrompt;
                syncPillHasText();
                questionInput.focus();
                questionInput.setSelectionRange(incomingPrompt.length, incomingPrompt.length);
            }
        }
    } catch (e) { /* storage blocked — chat just opens empty */ }

    // --------------------------------------------------------
    // Pomodoro Timer + Active Recall Quiz
    // --------------------------------------------------------
    const pomodoro = new PomodoroManager();
    const quiz     = new QuizManager();

    pomodoro.onComplete = (mode) => quiz.start(mode);

    pomodoro.init();
    quiz.init();

    // Expose globally for debugging
    window.pomodoroManager = pomodoro;
    window.quizManager     = quiz;
});