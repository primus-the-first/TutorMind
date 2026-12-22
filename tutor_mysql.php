<?php
// Force HTTPS redirect
// if (!isset($_SERVER['HTTPS']) || $_SERVER['HTTPS'] !== 'on') {
//     if (!headers_sent()) {
//         header("Location: https://" . $_SERVER['HTTP_HOST'] . $_SERVER['REQUEST_URI'], true, 301);
//         exit();
//     }
// }

// Prevent caching - especially important for mobile browsers
header("Cache-Control: no-cache, no-store, must-revalidate, max-age=0");
header("Pragma: no-cache");
header("Expires: 0");

require_once 'includes/check_auth.php'; // Secure this page
require_once 'includes/db_mysql.php';
require_once 'includes/webpush_config.php';
require_once 'includes/illustrations.php';
// Reply markers ([[correct]] → hidden flag) and the shared markdown formatter
require_once __DIR__ . '/api/services/response_formatter.php';
// Unanswered closing questions (start page + history dots)
require_once __DIR__ . '/api/services/open_question.php';

try {
    $vapidPublicKey = getWebPushConfig()['vapid_public_key'];
} catch (Exception $e) {
    $vapidPublicKey = null;
}

$user_email = 'email@example.com';
$displayName = isset($_SESSION['first_name']) && !empty($_SESSION['first_name']) ? $_SESSION['first_name'] : (isset($_SESSION['username']) ? $_SESSION['username'] : 'User');
$username = isset($_SESSION['username']) ? $_SESSION['username'] : 'User';
$user_id = isset($_SESSION['user_id']) ? $_SESSION['user_id'] : null;
$user_program = null;
$setup_needed = false;

// Initialize Database Connection Globally
try {
    $pdo = getDbConnection();
} catch (Exception $e) {
    die("Database connection failed: " . htmlspecialchars($e->getMessage()));
}

// Fetch user data
if ($user_id) {
    try {
        // Fetch email and dark_mode first (guaranteed to exist)
        $stmt = $pdo->prepare("SELECT email, dark_mode FROM users WHERE id = ?");
        $stmt->execute([$user_id]);
        $user = $stmt->fetch(PDO::FETCH_ASSOC);
        $user_dark_mode = false;
        if ($user) {
            $user_email = $user['email'];
            $user_dark_mode = (bool)($user['dark_mode'] ?? false);
        }

        // Try to fetch program (might not exist yet if migration wasn't run)
        try {
            $stmt = $pdo->prepare("SELECT field_of_study, education_level, knowledge_level FROM users WHERE id = ?");
            $stmt->execute([$user_id]);
            $prog = $stmt->fetch(PDO::FETCH_ASSOC);
            if ($prog) {
                $user_program       = $prog['field_of_study'];
                $user_education     = $prog['education_level'] ?? null;
                $user_knowledge_lvl = $prog['knowledge_level'] ?? null;
            }
        } catch (Exception $e) {
            // Profile columns might be missing on older installs
            error_log("Profile fetch error (column might be missing): " . $e->getMessage());
        }

        // Whether they've already chosen a reminder channel (the in-chat reminder ask skips them)
        try {
            $stmt = $pdo->prepare("SELECT notifications_enabled, email_reminders FROM users WHERE id = ?");
            $stmt->execute([$user_id]);
            $rem = $stmt->fetch(PDO::FETCH_ASSOC);
            $user_reminders_on = $rem && ($rem['notifications_enabled'] || $rem['email_reminders']);
        } catch (Exception $e) {
            error_log("Reminder settings fetch error (column might be missing): " . $e->getMessage());
        }

        // Setup is needed when onboarding was never finished, or when fields added
        // after the user's original onboarding (e.g. interests) are still empty
        try {
            $stmt = $pdo->prepare("SELECT onboarding_completed, interests FROM users WHERE id = ?");
            $stmt->execute([$user_id]);
            $setup = $stmt->fetch(PDO::FETCH_ASSOC);
            if ($setup) {
                $saved_interests = json_decode($setup['interests'] ?? '', true);
                $setup_needed = !$setup['onboarding_completed']
                    || !is_array($saved_interests) || count($saved_interests) === 0;
            }
        } catch (Exception $e) {
            error_log("Setup status fetch error (column might be missing): " . $e->getMessage());
        }

    } catch (Exception $e) {
        error_log("Tutor page user fetch error: " . $e->getMessage());
    }
}

// Default prompts (will be updated by AI via JS)
$selectedPrompts = [
    'explain' => "Explain a complex topic simply.",
    'write' => "Write a creative story or email.",
    'build' => "Help me build a project plan.",
    'research' => "Research a topic in depth."
];

// --- Server-Side Rendering of Chat Messages ---
$ssr_messages_html = '';
$ssr_chat_active = false;
$ssr_contact_state = [];
$ssr_conversation_title = 'TutorMind';
// tm-check questions already answered correctly (from the silent widget echo
// tm-widgets.js posts) — the echo bubble itself is skipped below, and this list
// tells the frontend to re-render those widgets in their locked/solved state.
$ssr_solved_checks = [];
// Same idea for tm-chips (question => chosen option) and tm-task (question =>
// submitted answer) — these need the actual value, not just presence, so they're
// associative rather than a plain list like $ssr_solved_checks.
$ssr_solved_chips = [];
$ssr_solved_tasks = [];
// tm-order / tm-cloze / tm-path / tm-code share one echo shape
// ('For the exercise "Q", <what they did>') — question => that detail.
$ssr_solved_exercises = [];

if (isset($_GET['conversation_id'])) {
    $convo_id = $_GET['conversation_id'];
    try {
        require_once 'vendor/autoload.php'; // Needed for Parsedown
        require_once __DIR__ . '/api/services/widget_library_service.php';
        
        // Verify ownership
        $stmt = $pdo->prepare("SELECT title, context_data FROM conversations WHERE id = ? AND user_id = ?");
        $stmt->execute([$convo_id, $user_id]);
        $convo = $stmt->fetch(PDO::FETCH_ASSOC);

        if ($convo) {
            $ssr_chat_active = true;
            $ssr_conversation_title = $convo['title'];

            // Three-Contact state for the header progress chip
            $ssr_ctx = json_decode($convo['context_data'] ?? '{}', true) ?: [];
            $ssr_contact_state = $ssr_ctx['contactState'] ?? [];
            
            // Fetch messages (limit 50 for initial load to be fast)
            $stmt = $pdo->prepare("SELECT id, role, content, is_edited FROM messages WHERE conversation_id = ? ORDER BY created_at ASC");
            $stmt->execute([$convo_id]);
            $messages = $stmt->fetchAll(PDO::FETCH_ASSOC);
            
            // Find the last user message id for edit button
            $lastUserMsgId = null;
            foreach (array_reverse($messages) as $m) {
                if ($m['role'] === 'user') {
                    $lastUserMsgId = $m['id'];
                    break;
                }
            }
            
            $Parsedown = new Parsedown();
            $Parsedown->setBreaksEnabled(true);

            // The tutor's arch mark, same SVG as tutorMarkSVG() in tutor_mysql.js
            // (tm-chat.css §15 draws it; history marks render static).
            $tutor_mark_svg = '<svg class="tm-mark" viewBox="0 0 40 40" aria-hidden="true" focusable="false">'
                . '<path class="arch" d="M6 30 C 6 20, 14 12, 20 12 C 26 12, 34 20, 34 30"/>'
                . '<circle class="base" cx="6" cy="30" r="2.5"/>'
                . '<circle class="base" cx="34" cy="30" r="2.5"/>'
                . '<circle class="apex" cx="20" cy="8" r="3.4"/>'
                . '<path class="key" d="M16.5 5 H23.5 L22 12 H18 Z"/>'
                . '</svg>';

            foreach ($messages as $msg) {
                $role = $msg['role']; // 'user' or 'model' (ai)
                $roleClass = ($role === 'user') ? 'user' : 'ai';
                $parts = json_decode($msg['content'], true);

                // Silent widget echo (see tm-widgets.js buildCheck/buildChips/buildTask
                // and their extractSolved*() counterparts in tutor_mysql.js) — record
                // which question it answered, skip rendering the message itself since
                // the widget already shows the answer.
                if ($role === 'user' && is_array($parts)) {
                    foreach ($parts as $part) {
                        if (!isset($part['text'])) continue;
                        $text = trim($part['text']);
                        if (preg_match('/^For the check "([\s\S]+?)", I chose "[\s\S]+" — the correct answer\.$/u', $text, $echoMatch)) {
                            $ssr_solved_checks[] = $echoMatch[1];
                            continue 2;
                        }
                        if (preg_match('/^For the question "([\s\S]+?)", I chose "([\s\S]+)"\.$/u', $text, $echoMatch)) {
                            $ssr_solved_chips[$echoMatch[1]] = $echoMatch[2];
                            continue 2;
                        }
                        if (preg_match('/^For the task "([\s\S]+?)", I answered: ([\s\S]+)$/us', $text, $echoMatch)) {
                            // Without the note about a drawn guess (see extractSolvedTaskAnswer())
                            $ssr_solved_tasks[$echoMatch[1]] = preg_replace('/\n\n\[On the chart I guessed [^\]\n]*\]$/', '', $echoMatch[2]);
                            continue 2;
                        }
                        if (preg_match('/^For the exercise "([\s\S]+?)", ([\s\S]+)$/us', $text, $echoMatch)) {
                            $ssr_solved_exercises[$echoMatch[1]] = $echoMatch[2];
                            continue 2;
                        }
                    }
                }

                $messageContentHtml = '';
                $isCorrect = false;
                
                // Handle parts (text/images)
                // For user messages, file context is stored as text starting with
                // "Context from uploaded file '...':â€ — show a pill instead of the full text
                $attachmentPillsHtml = '';
                $questionHtml = '';
                
                if (is_array($parts)) {
                    foreach ($parts as $part) {
                        if (isset($part['text'])) {
                            if ($role === 'user' && strpos($part['text'], "Context from uploaded file '") === 0) {
                                // Extract filename from the context prefix
                                if (preg_match("/Context from uploaded file '([^']+)':/", $part['text'], $matches)) {
                                    $filename = htmlspecialchars($matches[1]);
                                } else {
                                    $filename = 'Document';
                                }
                                $attachmentPillsHtml .= '<div class="message-attachment-pill"><i class="fas fa-file-alt"></i> ' . $filename . '</div>';
                            } else {
                                // Normal text (user question or AI response). A model reply may
                                // start with [[correct]]; strip it and keep only the hidden flag
                                // (the reply formatter does the same for live/cached HTML).
                                $partText = $part['text'];
                                $html = $Parsedown->text(tmStripCorrectMarker($partText));
                                if ($role !== 'user') {
                                    // Fill in ready-made visuals, as get_conversation does
                                    $html = resolveWidgetLibraryRefs(tmApplyReplyMarkers($partText, $html), $pdo);
                                    if (preg_match('/^\s*\[\[correct\]\]/i', $partText)) {
                                        $isCorrect = true;
                                    }
                                }
                                $questionHtml .= $html;
                            }
                        }
                        if (isset($part['inline_data'])) {
                            $attachmentPillsHtml .= '<div class="message-attachment-pill"><i class="fas fa-image"></i> Image attached</div>';
                        }
                    }
                }
                
                // Show attachment pills first, then the actual message
                if (!empty($attachmentPillsHtml)) {
                    $messageContentHtml .= '<div class="message-attachments-grid">' . $attachmentPillsHtml . '</div>';
                }
                $messageContentHtml .= $questionHtml;

                // Edited badge
                $editedBadge = '';
                if ($msg['is_edited']) {
                    $editedBadge = '<span class="edited-badge">(edited)</span>';
                }

                // Edit button (only on last user message)
                $editButton = '';
                if ($role === 'user' && $msg['id'] == $lastUserMsgId) {
                    $editButton = '
                    <div class="message-actions">
                        <button class="edit-msg-btn" title="Edit message">
                            <i class="fas fa-pencil-alt"></i>
                        </button>
                    </div>';
                }
                
                // Tutor turns carry the arch mark; student turns carry no avatar.
                $avatarHtml = '';
                if ($roleClass === 'ai') {
                    $avatarHtml = '<div class="message-avatar' . ($isCorrect ? ' is-correct' : '') . '">' . $tutor_mark_svg . '</div>';
                }

                $ssr_messages_html .= '
                <div class="message ' . $roleClass . '" data-message-id="' . $msg['id'] . '">
                    ' . $avatarHtml . '
                    <div class="message-content">
                        ' . $messageContentHtml . $editedBadge . '
                    </div>' . $editButton . '
                </div>';
            }
        }
    } catch (Exception $e) {
        error_log("SSR Error: " . $e->getMessage());
    }
}

// --- Server-Side Rendering of Chat History ---
$ssr_history_html = '';
$history = [];
$open_questions = [];
$awaiting_ids = [];
$start_mode = 'fresh';
$open_main = null;
$open_others = [];
$ssr_chat_awaiting = false;
try {
    $stmt = $pdo->prepare("SELECT id, title, progress, context_data FROM conversations WHERE user_id = ? ORDER BY updated_at DESC");
    $stmt->execute([$user_id]);
    $history = $stmt->fetchAll(PDO::FETCH_ASSOC);

    // Open questions: unanswered closing question of a recent chat. Used by the
    // start page (open mode) and by the amber dot in the history list.
    $open_questions = $user_id ? tmOpenQuestions($pdo, (int) $user_id) : [];
    foreach ($open_questions as $openRow) {
        $awaiting_ids[(int) $openRow['id']] = true;
    }
    $start_mode = (!$ssr_chat_active && !empty($open_questions)) ? 'open' : 'fresh';
    $open_main = $open_questions[0] ?? null;
    $open_others = array_slice($open_questions, 1, 2);
    $ssr_chat_awaiting = $ssr_chat_active && isset($convo_id) && isset($awaiting_ids[(int) $convo_id]);

    foreach ($history as $convo) {
        $convoId = (int) $convo['id'];
        $convoTitle = (string) $convo['title'];
        $isActive = isset($convo_id) && (int) $convo_id === $convoId;
        $isAwaiting = isset($awaiting_ids[$convoId]);
        $titleArg = json_encode($convoTitle, JSON_HEX_TAG | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_HEX_AMP);
        $ssr_history_html .= '
        <div class="history-item">
            <a href="chat/' . $convoId . '" class="history-link' . ($isActive ? ' active' : '') . '" title="' . htmlspecialchars($convoTitle) . '" data-conversation-id="' . $convoId . '"' . ($isActive ? ' aria-current="page"' : '') . ' onclick="event.preventDefault(); loadConversation(' . $convoId . ');">
                <span class="tm-history-title">' . htmlspecialchars($convoTitle) . '</span>'
                . ($isAwaiting ? '<span class="tm-wait-dot" title="Waiting for your answer"><span class="sr-only">Waiting for your answer</span></span>' : '') . '
            </a>
            <button type="button" class="edit-btn" title="Rename" aria-label="Rename ' . htmlspecialchars($convoTitle) . '" onclick="event.stopPropagation(); enableRename(this.parentNode, ' . $convoId . ', ' . $titleArg . ')"><i class="fas fa-pencil-alt" aria-hidden="true"></i></button>
            <button type="button" class="delete-btn" title="Delete" aria-label="Delete ' . htmlspecialchars($convoTitle) . '" onclick="event.stopPropagation(); deleteConversation(' . $convoId . ')"><i class="fas fa-trash-alt" aria-hidden="true"></i></button>
        </div>';
    }
} catch (Exception $e) {
    error_log("SSR History Error: " . $e->getMessage());
}
?>
<?php
// Quick-start goals: one list for the home-screen row and the "+" panel.
// Keys match data-goal / the prompt templates in tutor_mysql.js.
$tm_goals = [
    'homework_help' => ['Homework help',   '<path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z"/><path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3M9 7h6"/>'],
    'test_prep'     => ['Test prep',       '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>'],
    'explore'       => ['Explore a topic', '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>'],
    'practice'      => ['Practice',        '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'],
];
function tm_goal_icon($paths) {
    return '<svg class="tm-goal-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' . $paths . '</svg>';
}
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
    <meta name="theme-color" content="#7b3ff2">
    <meta http-equiv="Cache-Control" content="no-cache, no-store, must-revalidate">
    <meta http-equiv="Pragma" content="no-cache">
    <meta http-equiv="Expires" content="0">
    <title>TutorMind Chat | TutorMind</title>
    <link rel="icon" type="image/svg+xml" href="assets/favicon-new.svg">
    <link rel="icon" type="image/png" href="assets/icons/icon-512.png">
    <link rel="apple-touch-icon" href="assets/icons/icon-512.png">
    <link rel="manifest" href="manifest.json">
    <base href="<?= rtrim(dirname($_SERVER['SCRIPT_NAME']), '/\\') ?>/">
    <!-- Fonts and Icons -->
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700&family=Source+Sans+Pro:wght@400;600;700&family=Funnel+Display:wght@400;600;700&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css">
    
    <!-- MathJax Configuration -->
    <script>
        // "$9.60 a loaf, not $3.00" is money, but MathJax reads it as a formula. A "$"
        // before a digit only opens maths when the next "$" can close it: nothing but
        // the formula right before it and no digit right after. Other ones are wrapped
        // so MathJax skips them. Runs before every typeset, so old chats are covered too.
        function tmGuardMoney(root) {
            var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            var nodes = [];
            while (walker.nextNode()) {
                if (/\$\d/.test(walker.currentNode.data)
                    && !walker.currentNode.parentElement.closest('pre, code, script, style, textarea, svg, mjx-container, .no-mathjax')) {
                    nodes.push(walker.currentNode);
                }
            }
            nodes.forEach(function (node) {
                // MathJax reads on across line breaks, so look past them for the closing "$"
                var after = '';
                for (var n = node.nextSibling; n && (n.nodeType === 3 || n.nodeName === 'BR'); n = n.nextSibling) {
                    after += n.nodeType === 3 ? n.data : '\n';
                }
                var text = node.data;
                var all = text + after;
                var money = [];
                for (var i = 0; i < text.length; i++) {
                    if (all[i] !== '$') continue;
                    if (all[i + 1] === '$') {               // $$ display maths $$
                        var shut = all.indexOf('$$', i + 2);
                        i = shut < 0 ? i + 1 : shut + 1;
                        continue;
                    }
                    if (all[i - 1] === '\\') continue;      // already escaped
                    var next = all.indexOf('$', i + 1);
                    var closes = next > 0 && /\S/.test(all[next - 1]) && !/\d/.test(all[next + 1] || '');
                    if (/\d/.test(all[i + 1] || '') && !closes) money.push(i);
                    else if (next > 0) i = next;            // a formula: carry on after it
                }
                for (var k = money.length - 1; k >= 0; k--) {
                    var tail = node.splitText(money[k]);
                    tail.splitText(1);
                    var span = document.createElement('span');
                    span.className = 'no-mathjax';
                    tail.replaceWith(span);
                    span.appendChild(tail);
                }
            });
        }
        MathJax = {
            tex: {
                inlineMath: [['$', '$'], ['\\(', '\\)']],
                displayMath: [['$$', '$$'], ['\\[', '\\]']],
                processEscapes: true,
                processEnvironments: true
            },
            options: {
                ignoreHtmlClass: 'no-mathjax',
                processHtmlClass: 'tex2jax_process',
                renderActions: {
                    // 5: before MathJax looks for formulas (10)
                    money: [5, function (doc) {
                        (doc.options.elements || [document.body]).forEach(function (el) {
                            if (el && el.nodeType === 1) tmGuardMoney(el);
                        });
                    }, function () {}]
                }
            }
        };
    </script>

    <script id="MathJax-script" async src="https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-chtml.js"></script>
    
    <!-- Highlight.js for Syntax Highlighting (colours: tm-chat.css code blocks, not a hljs theme) -->
    <script defer src="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js"></script>

    <!-- Custom Styles -->
    <!-- Design-system tokens only (the chat uses none of tm-ds.css's components) -->
    <link rel="stylesheet" href="assets/css/tm-tokens.css?v=<?= filemtime('assets/css/tm-tokens.css') ?>">
    <link rel="stylesheet" href="assets/css/ui-overhaul.css?v=<?= filemtime('assets/css/ui-overhaul.css') ?>">
    <link rel="stylesheet" href="assets/css/tm-widgets.css?v=<?= filemtime('assets/css/tm-widgets.css') ?>">
    <link rel="stylesheet" href="assets/css/tm-player.css?v=<?= filemtime('assets/css/tm-player.css') ?>">
    <link rel="stylesheet" href="assets/css/tm-curve.css?v=<?= filemtime('assets/css/tm-curve.css') ?>">
    <link rel="stylesheet" href="assets/css/mobile.css?v=<?= filemtime('assets/css/mobile.css') ?>">
    <link rel="stylesheet" href="assets/css/logo.css?v=<?= filemtime('assets/css/logo.css') ?>">
    <link rel="stylesheet" href="assets/css/settings.css?v=<?= filemtime('assets/css/settings.css') ?>" media="print" onload="this.media='all'">
    <noscript><link rel="stylesheet" href="assets/css/settings.css?v=<?= filemtime('assets/css/settings.css') ?>"></noscript>
    <link rel="stylesheet" href="assets/css/tm-loader.css?v=<?= filemtime('assets/css/tm-loader.css') ?>">
    <link rel="stylesheet" href="assets/css/tm-tips.css?v=<?= filemtime('assets/css/tm-tips.css') ?>">
    <link rel="stylesheet" href="assets/css/tm-tour.css?v=<?= filemtime('assets/css/tm-tour.css') ?>">
    <!-- Chat on the design system — must stay the LAST stylesheet -->
    <link rel="stylesheet" href="assets/css/tm-chat.css?v=<?= filemtime('assets/css/tm-chat.css') ?>">
    <script src="assets/js/tm-csrf.js?v=<?= filemtime('assets/js/tm-csrf.js') ?>"></script>
    <script src="assets/js/tm-loader.js?v=<?= filemtime('assets/js/tm-loader.js') ?>"></script>
</head>
<body class="flex h-screen <?= $ssr_chat_active ? '' : 'chat-empty' ?> <?= $ssr_chat_awaiting ? 'tm-awaiting' : '' ?> <?= $user_dark_mode ? 'dark-mode' : '' ?>" data-start="<?= htmlspecialchars($start_mode) ?>"<?= $open_main ? ' data-open-conversation="' . (int) $open_main['id'] . '"' : '' ?>>
    <!-- Unified Theme Script -->
    <script>
        (function() {
            const isDark = localStorage.getItem('tutormind-theme') === 'dark' || localStorage.getItem('darkMode') === 'enabled' || localStorage.getItem('theme') === 'dark';
            // Only add the class if it's not already there from SSR
            if (isDark && !document.body.classList.contains('dark-mode')) {
                document.body.classList.add('dark-mode');
            }
        })();
    </script>

    <!-- Boot loader: shown for at least 2 full animation cycles, extended to
         cover real page-load time if that takes longer, on both desktop and
         mobile (same overlay, no separate mobile path needed). -->
    <script>
        (function() {
            var bootStart = Date.now();
            if (typeof TmLoader === 'undefined') return;
            TmLoader.showFullscreen('Loading TutorMind…');
            window.addEventListener('load', function() {
                var minDuration = 2 * TmLoader.FULL_CYCLE_MS;
                var remaining = Math.max(0, minDuration - (Date.now() - bootStart));
                setTimeout(function() { TmLoader.hide(); }, remaining);
            });
        })();
    </script>

    <!-- Sidebar (Desktop Only) -->
    <aside id="sidebar" class="sidebar desktop-only">
        <div class="sidebar-top-row" style="display: flex; align-items: center; padding: 1rem 0.75rem; gap: 0.5rem;">
            <button id="menu-toggle" class="menu-toggle">
                <i class="fas fa-bars"></i>
            </button>
            <a href="index" class="app-logo" style="margin-bottom: 0; padding: 0;">
                <img src="assets/logo-bridge.svg" alt="TutorMind" class="w-8 h-8"> 
                <span class="app-logo-text">TutorMind</span>
            </a>
        </div>
        
        <div class="sidebar-header">
            <button id="newChatBtn" class="new-chat-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg> <span>New chat</span>
            </button>
        </div>

        <h3 class="sidebar-section-title">Your chats</h3>
        
        <nav id="chat-history-container" class="chat-history">
            <?php if (empty($history)): ?>
        <div class="history-empty">
            <div class="history-empty-ill" aria-hidden="true"><?= render_illustration('empty-states/chat-history-empty') ?></div>
            <p class="history-empty-title">No conversations yet</p>
            <p class="history-empty-sub">Start a new chat to begin learning!</p>
        </div>
        <?php else: ?>
        <?= $ssr_history_html ?>
        <?php endif; ?>
        </nav>

        <p class="tm-wait-key"<?= empty($awaiting_ids) ? ' hidden' : '' ?>><i aria-hidden="true"></i>Waiting for your answer</p>
        
        <!-- User Profile Section -->
        <div id="user-account-dropdown" class="user-profile">
            <button id="user-account-trigger" class="user-info-button">
                <div class="user-avatar">
                    <?php if (isset($_SESSION['avatar_url']) && !empty($_SESSION['avatar_url'])): ?>
                        <img src="<?= htmlspecialchars($_SESSION['avatar_url']) ?>" alt="User Avatar" style="width: 100%; height: 100%; border-radius: 50%; object-fit: cover;" onerror="this.onerror=null; this.outerHTML='<?= htmlspecialchars(strtoupper(substr($displayName, 0, 1))) ?>';">
                    <?php else: ?>
                        <?= htmlspecialchars(strtoupper(substr($displayName, 0, 1))) ?>
                    <?php endif; ?>
                </div>
                <div class="user-details">
                    <h4><?= htmlspecialchars($displayName) ?></h4>
                    <p><?= htmlspecialchars($user_email) ?></p>
                </div>
                <i id="user-account-chevron" class="fas fa-chevron-up"></i>
            </button>
            
            <div id="user-account-menu" class="user-menu hidden">
                 <div class="user-menu-header">
                    <div class="user-avatar">
                        <?= htmlspecialchars(strtoupper(substr($displayName, 0, 1))) ?>
                    </div>
                    <div class="user-details">
                        <h4><?= htmlspecialchars($displayName) ?></h4>
                        <p><?= htmlspecialchars($user_email) ?></p>
                    </div>
                </div>
                <nav class="user-menu-nav">
                    <a href="dashboard.php"><i class="fas fa-chart-line"></i> Dashboard</a>
                    <a href="group_study.php"><i class="fas fa-users"></i> Group Study</a>
                    <a href="#" id="open-personalization-btn"><i class="fas fa-user-edit"></i> Personalization</a>
                    <a href="#" id="open-settings-btn"><i class="fas fa-cog"></i> Settings</a>
                    <a href="#" id="open-feedback-btn"><i class="fas fa-comment-dots"></i> Send Feedback</a>
                    <a href="help"><i class="fas fa-question-circle"></i> Help</a>
                    <a href="<?= rtrim(dirname($_SERVER['SCRIPT_NAME']), '/\\') ?>/auth_mysql?action=logout" class="logout-btn"><i class="fas fa-sign-out-alt"></i> Log out</a>
                    <div class="dark-mode-toggle">
                        <span><i class="fas fa-moon"></i> Dark Mode</span>
                        <label for="darkModeToggle" class="toggle-switch">
                            <input type="checkbox" id="darkModeToggle" class="sr-only">
                            <div class="slider"></div>
                        </label>
                    </div>
                </nav>
            </div>
        </div>
    </aside>


    <!-- Main Chat Area -->
    <div class="main-chat-wrapper">
        <?php include __DIR__ . '/includes/chat_backdrop.php'; ?>
        <?php
            $csA = !empty($ssr_contact_state['analogy']);
            $csB = !empty($ssr_contact_state['build']);
            $csP = !empty($ssr_contact_state['predict']);
            $csMade = (int)$csA + (int)$csB + (int)$csP;
            if (!$csA) {
                $chipLabel = 'Next: connect it';
                $chipNext = 'Next: connect it.';
            } elseif (!$csB) {
                $chipLabel = 'Next: build with it';
                $chipNext = 'Next: build with it.';
            } elseif (!$csP) {
                $chipLabel = 'Next: make a prediction';
                $chipNext = 'Next: make a prediction.';
            } else {
                $chipLabel = 'All three done';
                $chipNext = '';
            }
            $chipTip = $csMade === 3
                ? 'All three contacts made: you connected this to something you knew, built with it, and predicted with it. That combination is what moves an idea into long-term memory.'
                : 'Ideas stick after three kinds of contact: connecting them to something you know, building with them, and predicting with them. ' . $chipNext;
        ?>
        <header class="main-chat-header">
            <h2 id="conversation-title" class="conversation-title" style="<?= $ssr_chat_active ? 'display:block' : 'display:none' ?>;"><?= htmlspecialchars($ssr_conversation_title) ?></h2>

            <div class="tm-contact-chip<?= $csMade === 3 ? ' tm-complete' : '' ?>"
                 id="contactChip"
                 style="<?= $ssr_chat_active ? '' : 'display:none' ?>"
                 tabindex="0"
                 role="img"
                 aria-label="Learning progress: <?= htmlspecialchars($chipLabel) ?>"
                 data-tip-help="three-dots"
                 data-tip="<?= htmlspecialchars($chipTip) ?>">
                <svg class="tm-contact-arch" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
                    <path class="tm-arch-track" d="M6 30 C 6 20, 14 12, 20 12 C 26 12, 34 20, 34 30"/>
                    <path class="tm-arch-seg tm-arch-l<?= ($csA && $csB) ? ' tm-lit' : '' ?>" pathLength="100" d="M6 30 C 6 20, 14 12, 20 12"/>
                    <path class="tm-arch-seg tm-arch-r<?= ($csB && $csP) ? ' tm-lit' : '' ?>" pathLength="100" d="M20 12 C 26 12, 34 20, 34 30"/>
                    <circle class="tm-contact-dot<?= $csA ? ' tm-filled' : '' ?>" data-contact="analogy" cx="6" cy="30" r="2.8"/>
                    <circle class="tm-contact-dot<?= $csB ? ' tm-filled' : '' ?>" data-contact="build" cx="20" cy="8" r="3.4"/>
                    <circle class="tm-contact-dot<?= $csP ? ' tm-filled' : '' ?>" data-contact="predict" cx="34" cy="30" r="2.8"/>
                </svg>
                <span class="tm-contact-label" id="contactChipLabel"><?= htmlspecialchars($chipLabel) ?></span>
            </div>
            <div class="pomodoro-widget" id="pomodoroWidget">
                <button type="button" class="pomodoro-trigger-btn" id="pomodoroTrigger"
                        data-tip="Study timer. When it runs out you get one quick question on what you covered, to help it stick."
                        data-tip-help="recall-quiz">
                    <i class="fas fa-clock" aria-hidden="true"></i>
                    <span class="sr-only">Study timer,</span>
                    <span class="pomodoro-time-display" id="pomodoroDisplay">25:00</span>
                </button>
                <div class="pomodoro-panel hidden" id="pomodoroPanel">
                    <div class="pomodoro-panel-header">
                        <span class="pomodoro-panel-title"><i class="fas fa-hourglass-half"></i> Study Timer</span>
                        <button type="button" class="pomodoro-panel-close" id="pomodoroClose" aria-label="Close timer"><i class="fas fa-times"></i></button>
                    </div>
                    <div class="pomodoro-ring-wrap">
                        <svg class="pomodoro-ring" viewBox="0 0 100 100" aria-hidden="true">
                            <circle class="pomodoro-ring-bg"   cx="50" cy="50" r="42"/>
                            <circle class="pomodoro-ring-fill" id="pomodoroRingFill" cx="50" cy="50" r="42"/>
                        </svg>
                        <div class="pomodoro-ring-text" id="pomodoroRingText">25:00</div>
                    </div>
                    <div class="pomodoro-controls">
                        <button type="button" class="pomo-ctrl-btn" id="pomodoroStartBtn" title="Start"><i class="fas fa-play"></i></button>
                        <button type="button" class="pomo-ctrl-btn" id="pomodoroPauseBtn" title="Pause" style="display:none"><i class="fas fa-pause"></i></button>
                        <button type="button" class="pomo-ctrl-btn pomo-reset-btn" id="pomodoroResetBtn" title="Reset"><i class="fas fa-undo"></i></button>
                    </div>
                    <div class="pomodoro-settings">
                        <div class="pomo-setting-row">
                            <label for="pomodoroDuration">Duration</label>
                            <select id="pomodoroDuration">
                                <option value="15">15 min</option>
                                <option value="25" selected>25 min</option>
                                <option value="45">45 min</option>
                                <option value="60">60 min</option>
                            </select>
                        </div>
                        <div class="pomo-setting-row">
                            <label for="pomodoroQuizMode">Quiz Mode</label>
                            <select id="pomodoroQuizMode"
                                    data-tip="How the question at the end is asked: pick an answer (Gentle), give a short answer (Standard) or explain it yourself (Challenge)."
                                    data-tip-help="recall-quiz">
                                <option value="off">Off</option>
                                <option value="gentle">Gentle</option>
                                <option value="standard" selected>Standard</option>
                                <option value="challenge">Challenge</option>
                            </select>
                        </div>
                    </div>
                </div>
            </div>
        </header>

        <main id="chat-container" class="chat-content">
            <div id="welcome-screen" class="welcome-section" style="<?= $ssr_chat_active ? 'display:none' : 'display:flex' ?>">
                <?php if ($open_main): ?>
                <section class="tm-start tm-start-open">
                    <div class="tm-start-lead">
                        <svg class="tm-start-mark tm-mark-open" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
                            <path class="tm-mark-arch" d="M6 30 C 6 22, 10.5 15.5, 15.5 13 M24.5 13 C 29.5 15.5, 34 22, 34 30"/>
                            <circle class="tm-mark-base" cx="6" cy="30" r="2.5"/>
                            <circle class="tm-mark-base" cx="34" cy="30" r="2.5"/>
                            <path class="tm-mark-key" d="M15.8 4 H24.2 L22.4 12.5 H17.6 Z"/>
                        </svg>
                        <p class="tm-where">You left this open <?= htmlspecialchars($open_main['ago']) ?> in <button type="button" class="tm-open-chat-link" onclick="loadConversation(<?= (int) $open_main['id'] ?>)"><?= htmlspecialchars($open_main['title']) ?></button></p>
                        <h1<?= mb_strlen($open_main['question']) > 110 ? ' class="is-long"' : '' ?>><?= htmlspecialchars($open_main['question']) ?></h1>
                    </div>
                </section>
                <?php endif; ?>
                <section class="tm-start tm-start-fresh">
                    <div class="tm-start-lead">
                        <svg class="tm-start-mark" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
                            <path class="tm-mark-arch" d="M6 30 C 6 20, 14 12, 20 12 C 26 12, 34 20, 34 30"/>
                            <circle class="tm-mark-base" cx="6" cy="30" r="2.5"/>
                            <circle class="tm-mark-base" cx="34" cy="30" r="2.5"/>
                            <circle class="tm-mark-dot" cx="20" cy="8" r="3.4"/>
                        </svg>
                        <h1>What are you stuck on, <?= htmlspecialchars($displayName) ?>?</h1>
                    </div>
                </section>
            </div>
            <!-- Chat messages will be appended here -->
            <?= $ssr_messages_html ?>
            <script>window.__ssrSolvedChecks = <?= json_encode($ssr_solved_checks, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) ?>;</script>
            <script>window.__ssrSolvedChips = <?= json_encode((object)$ssr_solved_chips, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) ?>;</script>
            <script>window.__ssrSolvedTasks = <?= json_encode((object)$ssr_solved_tasks, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) ?>;</script>
            <script>window.__ssrSolvedExercises = <?= json_encode((object)$ssr_solved_exercises, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) ?>;</script>
        </main>

        <footer class="input-bar-area">
            <form id="tutorForm" class="unified-input-container">
                <input type="hidden" id="conversation_id" name="conversation_id" value="<?= isset($_GET['conversation_id']) ? htmlspecialchars($_GET['conversation_id']) : '' ?>">
                <input type="file" id="file-attachment" name="attachment[]" class="hidden-input" multiple>
                
                <!-- Learning Level now lives only in Settings; this hidden select just
                     keeps form submission + the settings.js sync working. -->
                <select id="learningLevel" name="learningLevel" class="hidden-input" aria-hidden="true">
                    <option value="Remember">Remember</option>
                    <option value="Understand" selected>Understand</option>
                    <option value="Apply">Apply</option>
                    <option value="Analyze">Analyze</option>
                    <option value="Evaluate">Evaluate</option>
                    <option value="Create">Create</option>
                </select>

                <!-- Combined Input Bar -->
                <div class="combined-input-bar">
                    <!-- Preview Area (Inside the bar now) -->
                    <div id="attachment-preview-area"></div>

                    <!-- Combined "+" panel: add files, or a quick-start goal -->
                    <div class="panel-backdrop" id="panelBackdrop"></div>
                    <div class="attach-panel" id="attachPanel" role="menu">
                        <button type="button" class="panel-row" id="addFilesRow" role="menuitem">
                            <i class="fas fa-paperclip" aria-hidden="true"></i> Add photos &amp; files
                        </button>
                        <div class="panel-divider"></div>
                        <div class="panel-section-label">Quick start</div>
                        <div class="goal-grid">
                            <?php foreach ($tm_goals as $goal => [$goalLabel, $goalIcon]): ?>
                            <button type="button" class="panel-row goal-row" data-goal="<?= $goal ?>" role="menuitem">
                                <?= tm_goal_icon($goalIcon) ?> <?= $goalLabel ?>
                            </button>
                            <?php endforeach; ?>
                        </div>
                    </div>

                    <!-- Input row: + | flowing text | mic / voice mode ⇄ send -->
                    <div class="input-pill-row" id="inputPillRow">
                        <button type="button" id="attachTrigger" class="icon-btn attach-trigger" aria-label="Add files or a quick start" aria-haspopup="true" aria-expanded="false"
                                data-tip="Add notes, slides, PDFs or images to learn from, or pick a quick start."
                                data-tip-help="uploads">
                            <i class="fas fa-plus" aria-hidden="true"></i>
                        </button>

                        <textarea id="question" name="question" class="main-text-input" placeholder="<?= ($ssr_chat_active ? $ssr_chat_awaiting : $start_mode === 'open') ? 'Have a guess' : 'Type or paste it' ?>" rows="1" style="resize: none; overflow-y: hidden;"></textarea>

                        <div class="trailing-actions">
                            <span class="voice-cluster">
                                <button type="button" class="icon-btn voice-mode-trigger-btn" aria-label="Voice mode" id="voice-mode-trigger"
                                        data-tip="Voice mode: talk with your tutor out loud, and hear the answers."
                                        data-tip-help="voice-mode">
                                    <svg class="default-voice-icon" width="18" height="14" viewBox="0 0 18 14" fill="currentColor" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
                                        <rect x="0"  y="4" width="2" height="6"  rx="1"/>
                                        <rect x="4"  y="1" width="2" height="12" rx="1"/>
                                        <rect x="8"  y="3" width="2" height="8"  rx="1"/>
                                        <rect x="12" y="0" width="2" height="14" rx="1"/>
                                        <rect x="16" y="4" width="2" height="6"  rx="1"/>
                                    </svg>
                                    <i class="fas fa-microphone mobile-voice-icon" style="display:none"></i>
                                </button>
                            </span>
                            <button type="submit" id="ai-submit-btn" class="icon-btn submit-circle-btn" title="Send message" aria-label="Send message">
                                <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="6 11 12 5 18 11"/></svg>
                            </button>
                        </div>
                    </div>
                </div>
            </form>

            <!-- Start-page extras sit under the composer, inside the same centred column -->
            <div class="tm-start-extra tm-start-extra-open">
                <button type="button" class="tm-ask-alt" id="tmAskOtherBtn">Ask about something else</button>
                <?php if (!empty($open_others)): ?>
                <section class="tm-more" aria-labelledby="tmMoreHeading">
                    <h2 id="tmMoreHeading">Also waiting for you</h2>
                    <ul>
                        <?php foreach ($open_others as $oq): ?>
                        <li>
                            <button type="button" onclick="loadConversation(<?= (int) $oq['id'] ?>)">
                                <b><?= htmlspecialchars($oq['question']) ?></b>
                                <span><?= htmlspecialchars($oq['title']) ?></span>
                            </button>
                        </li>
                        <?php endforeach; ?>
                    </ul>
                </section>
                <?php endif; ?>
                <?php if ($setup_needed): ?>
                <a href="onboarding" class="setup-link">
                    Finish your learning profile
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                </a>
                <?php endif; ?>
            </div>

            <div class="tm-start-extra tm-start-extra-fresh">
                <div class="tm-goals" role="group" aria-label="Quick start">
                    <?php foreach ($tm_goals as $goal => [$goalLabel, $goalIcon]): ?>
                    <button type="button" class="tm-quickstart" data-quick-goal="<?= $goal ?>"><?= $goalLabel ?></button>
                    <?php endforeach; ?>
                </div>
                <?php if (!empty($history)): ?>
                <p class="tm-carry-line">Or <button type="button" class="tm-carry-on" onclick="loadConversation(<?= (int) $history[0]['id'] ?>)">carry on with <?= htmlspecialchars($history[0]['title']) ?></button></p>
                <?php endif; ?>
                <?php if ($setup_needed): ?>
                <a href="onboarding" class="setup-link">
                    Finish your learning profile
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
                </a>
                <?php endif; ?>
            </div>
        </footer>
        <script>
            // Reuse the "+" panel's goal handler (tutor_mysql.js) instead of a second copy of it
            document.querySelectorAll('[data-quick-goal]').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    var row = document.querySelector('.attach-panel .goal-row[data-goal="' + btn.getAttribute('data-quick-goal') + '"]');
                    if (row) row.click();
                });
            });
        </script>
        
    </div>

    <!-- Phone navigation: its own row under the chat, so it never covers the message box -->
    <nav class="tm-phone-nav" aria-label="Main navigation">
        <button type="button" id="mobileNewChatBtn">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
            <span>New</span>
        </button>
        <button type="button" id="mobileMenuBtn" aria-haspopup="dialog">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 3"/></svg>
            <span>History</span>
        </button>
        <button type="button" id="mobileSettingsBtn" aria-haspopup="dialog">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>
            <span>Settings</span>
        </button>
        <button type="button" id="mobileProfileBtn" aria-haspopup="dialog">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/></svg>
            <span>Profile</span>
        </button>
    </nav>

    <!-- Voice mode — styled in tm-chat.css §12, driven by VoiceModeManager in
         tutor_mysql.js. The centrepiece is the logo's own bridge arch (logo-bridge.svg
         scaled 5x); data-state on the overlay picks what it acts out. -->
    <div id="voice-mode-overlay" class="tm-voice hidden" role="dialog" aria-modal="true" aria-label="Voice mode" data-state="idle">
        <header class="tm-voice__bar">
            <span class="tm-voice__brand">Voice mode</span>
            <div class="tm-voice__speed" id="voice-mode-speed-ctrl" role="group" aria-label="Voice speed">
                <button type="button" class="tm-voice__speed-btn" data-value="0.85" aria-pressed="false" title="Slower voice (0.85x)">0.85×</button>
                <button type="button" class="tm-voice__speed-btn is-active" data-value="1.0" aria-pressed="true" title="Normal voice (1.0x)">1×</button>
                <button type="button" class="tm-voice__speed-btn" data-value="1.2" aria-pressed="false" title="Faster voice (1.2x)">1.2×</button>
            </div>
            <button type="button" class="tm-voice__end" id="voice-mode-close">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
                End
            </button>
        </header>

        <div class="tm-voice__main">
            <button type="button" class="tm-voice__orb" id="voice-mode-circle" aria-label="Start talking">
                <svg viewBox="0 0 200 180" aria-hidden="true">
                    <defs>
                        <linearGradient id="tm-voice-gradient" x1="30" y1="0" x2="170" y2="0" gradientUnits="userSpaceOnUse">
                            <stop offset="0%" stop-color="#5E2EBF"/>
                            <stop offset="100%" stop-color="#9D6BF5"/>
                        </linearGradient>
                    </defs>
                    <g class="tm-voice__echoes">
                        <path class="tm-voice__echo" d="M30 150 C 30 100, 70 60, 100 60 C 130 60, 170 100, 170 150"/>
                        <path class="tm-voice__echo" d="M30 150 C 30 100, 70 60, 100 60 C 130 60, 170 100, 170 150"/>
                        <path class="tm-voice__echo" d="M30 150 C 30 100, 70 60, 100 60 C 130 60, 170 100, 170 150"/>
                    </g>
                    <g class="tm-voice__bars">
                        <rect x="66" y="96" width="8" height="46" rx="4"/>
                        <rect x="81" y="96" width="8" height="46" rx="4"/>
                        <rect x="96" y="96" width="8" height="46" rx="4"/>
                        <rect x="111" y="96" width="8" height="46" rx="4"/>
                        <rect x="126" y="96" width="8" height="46" rx="4"/>
                    </g>
                    <path class="tm-voice__arch" pathLength="100" d="M30 150 C 30 100, 70 60, 100 60 C 130 60, 170 100, 170 150"/>
                    <circle class="tm-voice__base" cx="30" cy="150" r="9"/>
                    <circle class="tm-voice__base" cx="170" cy="150" r="9"/>
                    <circle class="tm-voice__dot" cx="100" cy="36" r="12"/>
                    <circle class="tm-voice__orbit" r="10"/>
                </svg>
            </button>
            <p class="tm-voice__status" id="voice-mode-status" aria-live="polite">Tap the bridge to talk</p>
            <p class="tm-voice__live" id="voice-mode-live"></p>

            <div class="tm-voice__confirm hidden" id="voice-mode-confirm" role="region" aria-label="Heard message">
                <div class="tm-voice__confirm-row">
                    <input type="text" class="tm-voice__input" id="voice-mode-input" aria-label="Heard message, edit before sending">
                    <button type="button" class="tm-voice__send-btn" id="voice-mode-send-btn">Send now</button>
                </div>
                <div class="tm-voice__countdown" id="voice-mode-countdown" aria-hidden="true">
                    <div class="tm-voice__countdown-bar" id="voice-mode-countdown-bar"></div>
                </div>
                <p class="tm-voice__countdown-text" id="voice-mode-countdown-text">Sending in 2.5s… tap to edit</p>
            </div>
        </div>

        <section class="tm-voice__transcript" id="voice-mode-transcript" aria-label="This conversation"></section>

        <footer class="tm-voice__foot">Tap the bridge to pause or interrupt<span class="tm-voice__keys">. Press <kbd>Esc</kbd> to end.</span></footer>
    </div>

    <!-- Toast for copy feedback -->
    <div id="copy-toast" class="copy-toast" style="display:none;">Copied to clipboard</div>

    <!-- ================================================================ -->
    <!-- Active Recall Quiz Modal                                          -->
    <!-- ================================================================ -->
    <!-- Styled in tm-chat.css §11; driven by QuizManager in tutor_mysql.js -->
    <div id="recall-modal" class="tm-recall hidden" role="dialog" aria-modal="true" aria-labelledby="recallModalTitle" aria-describedby="recallQuizModeLabel">
        <div class="tm-recall__card" tabindex="-1">
            <header class="tm-recall__head">
                <span class="tm-recall__mark" aria-hidden="true"></span>
                <div>
                    <h2 id="recallModalTitle" class="tm-recall__title">Let's see what stuck</h2>
                    <p id="recallQuizModeLabel" class="tm-recall__mode">Standard recall</p>
                </div>
            </header>

            <div id="recallQuestionPhase" class="tm-recall__phase">
                <div id="recallLoading" class="tm-recall__loading" role="status">
                    <span class="tm-recall__orbit" aria-hidden="true"></span><!-- TmLoader Orbit Dot, filled by QuizManager -->
                    <span>Reading back over your session…</span>
                </div>
                <p id="recallQuestionText" class="tm-recall__question hidden"></p>
                <div id="recallOptions" class="tm-recall__options hidden" role="group" aria-labelledby="recallQuestionText"></div>
                <div id="recallAnswerArea" class="tm-recall__answer hidden">
                    <label for="recallAnswerInput" class="tm-recall__hint">Say it in your own words — pulling it back from memory is the exercise, not getting it word-perfect.</label>
                    <textarea id="recallAnswerInput" class="tm-recall__input" placeholder="Type what you remember…" rows="4"></textarea>
                </div>
                <div class="tm-recall__actions">
                    <button type="button" class="tm-dialog-btn tm-dialog-btn-cancel" id="recallSkipBtn">Not now</button>
                    <button type="button" class="tm-dialog-btn tm-dialog-btn-confirm" id="recallSubmitBtn" disabled>Check my answer</button>
                </div>
            </div>

            <div id="recallResultPhase" class="tm-recall__phase hidden">
                <div class="tm-recall__meter" id="recallScoreBadge">
                    <svg viewBox="0 0 120 72" aria-hidden="true">
                        <path class="tm-recall__meter-track" pathLength="100" d="M12 64 C 12 36, 36 16, 60 16 C 84 16, 108 36, 108 64"/>
                        <path class="tm-recall__meter-fill" id="recallMeterFill" pathLength="100" d="M12 64 C 12 36, 36 16, 60 16 C 84 16, 108 36, 108 64"/>
                        <circle class="tm-recall__meter-stone" cx="60" cy="8" r="5"/>
                    </svg>
                    <span class="tm-recall__score" id="recallScoreValue">0%</span>
                </div>
                <p class="tm-recall__verdict" id="recallVerdict"></p>
                <p id="recallFeedback" class="tm-recall__feedback"></p>
                <section class="tm-recall__covered">
                    <h3>What you covered</h3>
                    <p id="recallContextSnippet"></p>
                </section>
                <div class="tm-recall__actions">
                    <button type="button" class="tm-dialog-btn tm-dialog-btn-confirm tm-recall__done" id="recallDoneBtn">Back to studying</button>
                </div>
            </div>
        </div>
    </div>

    <!-- User profile for JS features (quiz, timer) -->
    <script>
        window.TutorMindUser = {
            id:             <?= json_encode($user_id) ?>,
            knowledgeLevel: <?= json_encode($user_knowledge_lvl ?? null) ?>,
            educationLevel: <?= json_encode($user_education    ?? null) ?>,
            fieldOfStudy:   <?= json_encode($user_program      ?? null) ?>,
            remindersOn:    <?= json_encode(!empty($user_reminders_on)) ?>
        };
        window.TutorMindPushConfig = { vapidPublicKey: <?= json_encode($vapidPublicKey) ?> };
    </script>

    <!-- GSAP Animation Library -->
    <script src="https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.4/gsap.min.js"></script>
    
    <!-- Custom Dialog System (replaces native alert/confirm) -->
    <script src="assets/js/tm-dialog.js?v=<?= filemtime('assets/js/tm-dialog.js') ?>"></script>

    <!-- Main application scripts -->
    <script src="assets/js/push-notifications.js?v=<?= filemtime('assets/js/push-notifications.js') ?>"></script>
    <script src="assets/js/reminder-prompt.js?v=<?= filemtime('assets/js/reminder-prompt.js') ?>"></script>
    <script src="assets/js/settings.js?v=<?= filemtime('assets/js/settings.js') ?>"></script>
    <script src="assets/js/session-context.js?v=<?= filemtime('assets/js/session-context.js') ?>"></script>
    <script src="assets/js/quick-start.js?v=<?= filemtime('assets/js/quick-start.js') ?>"></script>
    <script src="assets/js/tm-tips.js?v=<?= filemtime('assets/js/tm-tips.js') ?>"></script>
    <script src="assets/js/tm-tour.js?v=<?= filemtime('assets/js/tm-tour.js') ?>"></script>
    <script src="assets/js/tm-player.js?v=<?= filemtime('assets/js/tm-player.js') ?>"></script>
    <script src="assets/js/tm-curve.js?v=<?= filemtime('assets/js/tm-curve.js') ?>"></script>
    <script src="assets/js/tm-widgets.js?v=<?= filemtime('assets/js/tm-widgets.js') ?>"></script>
    <script src="assets/js/tutor_mysql.js?v=<?= filemtime('assets/js/tutor_mysql.js') ?>"></script>
    <script src="assets/js/review-handoff.js?v=<?= filemtime('assets/js/review-handoff.js') ?>"></script>

    <!-- Initialize Highlight.js -->
    <script>
        if (typeof hljs !== 'undefined') {
            hljs.highlightAll();
        }
    </script>
    
    <!-- Enhanced Chat Interface (New!) -->
    <script src="assets/js/chat-interface.js?v=<?= filemtime('assets/js/chat-interface.js') ?>"></script>

    <!-- Mobile Navigation Layer (Icons popup) -->
    <div id="mobile-sidebar-overlay" class="sidebar-overlay hidden mobile-only"></div>

    <!-- History Tray (Mobile Only) -->
    <div id="mobile-history-tray" class="mobile-history-tray mobile-only" role="dialog" aria-label="Your chats">
        <div class="history-tray-header">
            <h3>Your chats</h3>
            <button type="button" id="closeHistoryTray" aria-label="Close"><i class="fas fa-times" aria-hidden="true"></i></button>
        </div>
        <div class="history-tray-content">
            <?php if (empty($history)): ?>
        <div class="history-empty">
            <div class="history-empty-ill" aria-hidden="true"><?= render_illustration('empty-states/chat-history-empty') ?></div>
            <p class="history-empty-title">No conversations yet</p>
            <p class="history-empty-sub">Start a new chat to begin learning!</p>
        </div>
        <?php else: ?>
        <?= $ssr_history_html ?>
        <?php endif; ?>
        </div>
        <p class="tm-wait-key"<?= empty($awaiting_ids) ? ' hidden' : '' ?>><i aria-hidden="true"></i>Waiting for your answer</p>
        <button type="button" class="tray-account" id="trayAccountBtn">
            <span class="tray-account-avatar" aria-hidden="true"><?= htmlspecialchars(strtoupper(substr($displayName, 0, 1))) ?></span>
            <span class="tray-account-name"><?= htmlspecialchars($displayName) ?></span>
            <i class="fas fa-chevron-right" aria-hidden="true"></i>
        </button>
    </div>

    <!-- Mobile Profile Sheet -->
    <div id="mobile-profile-sheet" class="mobile-profile-sheet mobile-only" role="dialog" aria-label="Your account">
        <div class="profile-sheet-handle"></div>
        <div class="profile-sheet-header">
            <div class="profile-sheet-avatar">
                <?php if (isset($_SESSION['avatar_url']) && !empty($_SESSION['avatar_url'])): ?>
                    <img src="<?= htmlspecialchars($_SESSION['avatar_url']) ?>" alt="Avatar" onerror="this.onerror=null; this.outerHTML='<?= htmlspecialchars(strtoupper(substr($displayName, 0, 1))) ?>';">
                <?php else: ?>
                    <?= htmlspecialchars(strtoupper(substr($displayName, 0, 1))) ?>
                <?php endif; ?>
            </div>
            <div class="profile-sheet-info">
                <h3><?= htmlspecialchars($displayName) ?></h3>
                <p><?= htmlspecialchars($user_email) ?></p>
            </div>
            <button type="button" id="closeProfileSheet" class="profile-sheet-close" aria-label="Close">
                <i class="fas fa-times" aria-hidden="true"></i>
            </button>
        </div>
        <nav class="profile-sheet-nav">
            <a href="dashboard.php" class="profile-sheet-item">
                <i class="fas fa-chart-line"></i><span>Dashboard</span>
                <i class="fas fa-chevron-right profile-sheet-chevron"></i>
            </a>
            <a href="group_study.php" class="profile-sheet-item">
                <i class="fas fa-users"></i><span>Group Study</span>
                <i class="fas fa-chevron-right profile-sheet-chevron"></i>
            </a>
            <button type="button" class="profile-sheet-item" id="profileSheetSettings">
                <i class="fas fa-cog"></i><span>Settings</span>
                <i class="fas fa-chevron-right profile-sheet-chevron"></i>
            </button>
            <a href="help" class="profile-sheet-item">
                <i class="fas fa-question-circle"></i><span>Help</span>
                <i class="fas fa-chevron-right profile-sheet-chevron"></i>
            </a>
            <div class="profile-sheet-item profile-sheet-toggle-row">
                <i class="fas fa-moon"></i><span>Dark Mode</span>
                <label for="profileSheetDarkMode" class="toggle-switch" style="margin-left:auto;">
                    <input type="checkbox" id="profileSheetDarkMode" class="sr-only"
                           <?= ($user_dark_mode ?? false) ? 'checked' : '' ?>>
                    <div class="slider"></div>
                </label>
            </div>
            <a href="<?= rtrim(dirname($_SERVER['SCRIPT_NAME']), '/\\') ?>/auth_mysql?action=logout"
               class="profile-sheet-item profile-sheet-logout">
                <i class="fas fa-sign-out-alt"></i><span>Log out</span>
            </a>
        </nav>
    </div>
</body>
</html>

