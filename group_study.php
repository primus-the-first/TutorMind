<?php
// Group study — a study chat room with an AI facilitator ("Q").
// Design system page (tm-tokens + tm-ds, like login/register) + group-study.css.
// Behaviour: assets/js/group-study.js · API: api/group_study.php
header("Cache-Control: no-cache, no-store, must-revalidate, max-age=0");
header("Pragma: no-cache");
header("Expires: 0");

require_once 'includes/check_auth.php';

$firstName = !empty($_SESSION['first_name']) ? $_SESSION['first_name'] : ($_SESSION['username'] ?? 'there');
$v = fn($f) => filemtime($f);
?>
<!DOCTYPE html>
<html lang="en" class="no-js">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
    <title>Group study — TutorMind</title>
    <link rel="icon" type="image/svg+xml" href="assets/favicon-new.svg">
    <link rel="icon" type="image/png" href="assets/icons/icon-512.png">
    <link rel="apple-touch-icon" href="assets/icons/icon-512.png">

    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Funnel+Display:wght@600;700&family=Outfit:wght@400;500;600&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="assets/css/tm-tokens.css?v=<?= $v('assets/css/tm-tokens.css') ?>">
    <link rel="stylesheet" href="assets/css/tm-ds.css?v=<?= $v('assets/css/tm-ds.css') ?>">
    <link rel="stylesheet" href="assets/css/group-study.css?v=<?= $v('assets/css/group-study.css') ?>">
<?php if (is_file(__DIR__ . '/assets/css/group-wrap.css')): ?>
    <link rel="stylesheet" href="assets/css/group-wrap.css?v=<?= $v('assets/css/group-wrap.css') ?>">
<?php endif; ?>
</head>
<body class="ds-page gs-page">
    <script>
        // Same theme key and fallbacks as the rest of the app
        (function () {
            var theme = null;
            try { theme = localStorage.getItem('tutormind-theme') || (localStorage.getItem('darkMode') === 'enabled' ? 'dark' : null); } catch (e) {}
            if (theme === 'dark') document.body.classList.add('dark-mode');
        })();
    </script>

    <?php $appNavCurrent = 'group'; include __DIR__ . '/includes/app_nav.php'; ?>

    <!-- ================= Lobby ================= -->
    <main id="gsLobby" class="gs-lobby">
        <div class="gs-lobby__intro">
            <span class="ds-kicker">Hi, <?= htmlspecialchars($firstName) ?></span>
            <h1 class="ds-h2">Teach it to <span class="ds-accent">each other.</span></h1>
            <p class="ds-lede">One of you explains, the room talks it through, and Q points at gaps. It'll ask the quiet ones what they think, and it never just hands you the answer.</p>
        </div>

        <div class="gs-lobby__cards">
            <section class="gs-card" id="gsCreateCard" aria-labelledby="gsCreateTitle">
                <div class="gs-card__head">
                    <span class="gs-card__icon" aria-hidden="true"><svg class="ds-i"><use href="#i-plus"/></svg></span>
                    <div class="gs-card__text">
                        <h2 class="gs-card__title" id="gsCreateTitle">Start a room</h2>
                        <span class="gs-card__desc">Pick a topic. You teach first, everyone else joins with a code.</span>
                    </div>
                </div>
                <form class="gs-card__form" id="gsCreateForm" novalidate>
                    <div class="ds-field">
                        <label for="gsTopicInput" class="ds-label">Topic</label>
                        <input type="text" id="gsTopicInput" class="ds-input" placeholder="e.g. Photosynthesis, binary search" maxlength="255" autocomplete="off">
                    </div>
                    <button type="submit" id="gsCreateBtn" class="ds-btn ds-btn--primary ds-btn--block">Open the room <svg class="ds-i ds-i-arrow"><use href="#i-arrow"/></svg></button>
                </form>
            </section>

            <section class="gs-card" id="gsJoinCard" aria-labelledby="gsJoinTitle">
                <div class="gs-card__head">
                    <span class="gs-card__icon" aria-hidden="true"><svg class="ds-i"><use href="#i-users"/></svg></span>
                    <div class="gs-card__text">
                        <h2 class="gs-card__title" id="gsJoinTitle">Join a room</h2>
                        <span class="gs-card__desc">Enter the 6-character code someone shared with you.</span>
                    </div>
                </div>
                <form class="gs-card__form" id="gsJoinForm" novalidate>
                    <div class="ds-field">
                        <label for="gsJoinCodeInput" class="ds-label">Join code</label>
                        <input type="text" id="gsJoinCodeInput" class="ds-input gs-code-input" placeholder="AB2XQ9" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false">
                    </div>
                    <button type="submit" id="gsJoinBtn" class="ds-btn ds-btn--secondary ds-btn--block">Join</button>
                </form>
            </section>
        </div>
        <div class="ds-alert" id="gsLobbyError" role="alert" hidden><svg class="ds-i"><use href="#i-alert"/></svg><span></span></div>

        <section id="gsRejoin" class="gs-rejoin" hidden aria-labelledby="gsRejoinTitle">
            <h2 id="gsRejoinTitle" class="gs-section-title">Your study rooms</h2>
            <p class="gs-section-sub">Rooms you're in from the last few hours.</p>
            <ul id="gsRejoinList" class="gs-rooms"></ul>
        </section>

        <section id="gsHistory" class="gs-history" hidden aria-labelledby="gsHistoryTitle">
            <h2 id="gsHistoryTitle" class="gs-section-title">Past rooms</h2>
            <p class="gs-section-sub">Read back what your group worked through.</p>
            <ul id="gsHistoryList" class="gs-history__list"></ul>
        </section>
    </main>

    <!-- ================= Room ================= -->
    <div id="gsRoom" class="gs-room" hidden>
        <header class="gs-top" id="gsTop">
            <div class="gs-bar">
                <button type="button" class="gs-ic" id="gsLeaveBtn" aria-label="Leave the room" title="Leave the room"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
                <div class="gs-bar__t">
                    <h1 id="gsTopic" class="gs-bar__title"></h1>
                    <p id="gsSubWide" class="gs-bar__sub gs-only-w"></p>
                    <p id="gsSubNarrow" class="gs-bar__sub gs-only-n"></p>
                </div>
                <span class="gs-timer" id="gsFocus" hidden>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
                    <span class="gs-timer__time" id="gsFocusTime" role="timer" aria-label="Focus session time left"></span>
                    <button type="button" class="gs-timer__stop" id="gsFocusStop" aria-label="Stop the focus session" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
                </span>
                <button type="button" class="gs-btn gs-btn--sec gs-start" id="gsRoundBtn" aria-label="Start a huddle round: everyone answers, then it reveals" hidden>
                    <svg viewBox="0 0 40 34" class="gs-mark" aria-hidden="true"><path d="M6 30C6 19 13 11 20 11s14 8 14 19" stroke-width="5"/><circle cx="20" cy="4.5" r="4" fill="currentColor" stroke="none"/></svg>
                    <span class="gs-only-w">Huddle round</span><span class="gs-only-n">Huddle</span>
                </button>
                <button type="button" class="gs-ic" id="gsMoreBtn" aria-label="Room options" aria-haspopup="dialog" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.4"/></svg></button>
            </div>
            <!-- The room's bridge: a stone for every huddle round the room settles together -->
            <div class="gs-bridge" id="gsBridge"></div>
            <div class="gs-choose" id="gsChoose" hidden><span>Who’s teaching next? Tap a face.</span><button type="button" class="gs-btn gs-btn--tert gs-btn--sm" id="gsChooseNo">Cancel</button></div>
        </header>

        <div class="gs-confirm" id="gsEndConfirm" role="alertdialog" aria-labelledby="gsEndConfirmText" hidden>
            <span id="gsEndConfirmText">End the session for everyone?</span>
            <button type="button" class="gs-btn gs-btn--pri gs-btn--sm" id="gsEndYes">End it</button>
            <button type="button" class="gs-btn gs-btn--tert gs-btn--sm" id="gsEndNo">Keep going</button>
        </div>

        <div class="gs-main" id="gsMain">
            <!-- The talk -->
            <div class="gs-chat" id="gsChat">
                <div class="gs-transcript" id="gsTranscript" tabindex="-1" role="log" aria-live="polite" aria-label="Room messages"><div class="gs-col gs-log" id="gsLog"></div></div>
                <div class="gs-foot" id="gsFoot">
                    <div class="gs-col">
                        <div class="gs-live" id="gsLive" hidden><span id="gsLiveText"></span><button type="button" class="gs-btn gs-btn--pri gs-btn--sm" id="gsLiveBtn">Answer</button></div>
                        <p class="gs-status" id="gsStatus" aria-live="polite"></p>
                        <div class="gs-cmp" id="gsCmp">
                            <p class="gs-cmp__a" id="gsAsked" hidden><b>Q asked you.</b> Say what you think. A wrong guess is fine, the room will help.</p>
                            <form class="gs-cmp__form" id="gsComposer" novalidate>
                                <label for="gsInput" class="ds-visually-hidden">Message</label>
                                <textarea id="gsInput" class="gs-cmp__input" rows="1" maxlength="2000" placeholder="Message the room"></textarea>
                                <button type="button" class="gs-cmp__ic" id="gsMicBtn" aria-label="Voice typing" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></button>
                                <button type="submit" class="gs-cmp__ic gs-cmp__send" id="gsSendBtn" aria-label="Send"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 3L10 14M21 3l-7 18-4-7-7-4z"/></svg></button>
                            </form>
                        </div>
                        <p class="gs-hint" id="gsHint" aria-live="polite"></p>
                        <div class="gs-ended" id="gsEnded" hidden>
                            <p>This session has ended. Nice work, everyone.</p>
                            <div class="gs-ended__actions">
                                <button type="button" class="gs-btn gs-btn--pri gs-btn--sm" id="gsSeeEnding" hidden>See the ending</button>
                                <button type="button" class="gs-btn gs-btn--sec gs-btn--sm" id="gsBackToLobby">Back to group study</button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Waiting for a friend -->
            <section class="gs-wait" id="gsWait" hidden aria-labelledby="gsWaitTitle">
                <h2 id="gsWaitTitle">Save your friends a seat</h2>
                <p>Send them this code. The room opens as soon as one of them joins.</p>
                <div class="gs-wait__code" id="gsInviteCode" aria-label="Join code"></div>
                <div class="gs-wait__row">
                    <button type="button" class="gs-btn gs-btn--pri" id="gsCopyCode"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg><span>Copy the code</span></button>
                    <button type="button" class="gs-btn gs-btn--tert" id="gsCopyLink"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg><span>Copy an invite link</span></button>
                </div>
            </section>

            <!-- A round takes the middle -->
            <section class="gs-roundview" id="gsRoundView" tabindex="-1" hidden></section>
        </div>

        <p class="ds-visually-hidden" id="gsSay" aria-live="polite"></p>
        <div class="gs-menu" id="gsMenu" role="dialog" aria-label="Room options" hidden></div>
        <div class="gs-pop" id="gsPop" role="dialog" aria-label="Seat details" hidden></div>
        <div class="gs-peoplepop" id="gsPeoplePop" tabindex="-1" role="dialog" aria-label="People in the room" hidden></div>
    </div>

    <script src="assets/js/tm-csrf.js?v=<?= $v('assets/js/tm-csrf.js') ?>"></script>
    <script src="assets/js/tm-ds.js?v=<?= $v('assets/js/tm-ds.js') ?>"></script>
<?php if (is_file(__DIR__ . '/assets/js/group-wrap.js')): ?>
    <script src="assets/js/group-wrap.js?v=<?= $v('assets/js/group-wrap.js') ?>"></script>
<?php endif; ?>
    <script src="assets/js/group-study.js?v=<?= $v('assets/js/group-study.js') ?>"></script>
</body>
</html>
