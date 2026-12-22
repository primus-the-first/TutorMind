<?php
/**
 * Detects the tutor's unanswered closing question.
 *
 * Shared by the start page (SSR), the history action (sidebar dots) and the
 * chat page itself. Everything here fails soft: a malformed row or query must
 * never break the chat page.
 */

if (!function_exists('tmExtractOpenQuestion')) {
    /**
     * Return the closing question of a model reply, or null.
     *
     * The reply must END with a plain paragraph that ends in "?" (the same rule
     * decorateYourTurn() uses in the browser), or with a tm-task card, whose
     * question counts as it stands. Other fenced blocks, lists, headings, quotes
     * and tables as the last block are not questions.
     */
    function tmExtractOpenQuestion(string $modelText): ?string
    {
        $text = (string) $modelText;
        // Strip a UTF-8 BOM if the model or database supplied one.
        $text = preg_replace('/^\xEF\xBB\xBF/', '', $text);
        $text = preg_replace('/^\s*\[\[correct\]\]\s*/i', '', $text, 1);
        $text = str_replace(["\r\n", "\r"], "\n", $text);
        $text = trim($text);
        if ($text === '') {
            return null;
        }

        $lines = explode("\n", $text);
        $lineCount = count($lines);

        $isFenceOpen = static function (string $line): ?array {
            if (preg_match('/^ {0,3}(`{3,}|~{3,})/', $line, $m)) {
                return [$m[1][0], strlen($m[1])];
            }
            return null;
        };
        $isHeading = static function (string $line): bool {
            return (bool) preg_match('/^ {0,3}#{1,6}(?:[ \t]+|$)/', $line);
        };
        $isQuote = static function (string $line): bool {
            return (bool) preg_match('/^ {0,3}>/', $line);
        };
        $isListStart = static function (string $line): bool {
            return (bool) preg_match('/^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/', $line);
        };
        $isThematicBreak = static function (string $line): bool {
            return (bool) preg_match('/^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/', $line);
        };
        $isTableDelimiter = static function (string $line): bool {
            if (strpos($line, '|') === false) {
                return false;
            }
            return (bool) preg_match('/^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/', $line);
        };
        $isTableStart = static function (int $i) use ($lines, $lineCount, $isTableDelimiter): bool {
            return $i + 1 < $lineCount
                && strpos($lines[$i], '|') !== false
                && $isTableDelimiter($lines[$i + 1]);
        };

        $blocks = [];
        $i = 0;
        while ($i < $lineCount) {
            $line = $lines[$i];
            if (trim($line) === '') {
                $i++;
                continue;
            }

            // Fenced code block (including the tm-* widgets).
            $fence = $isFenceOpen($line);
            if ($fence !== null) {
                [$fenceChar, $fenceLen] = $fence;
                $info = trim(substr(ltrim($line), $fenceLen));
                $i++;
                $bodyStart = $i;
                $bodyEnd = $lineCount;
                $closing = '/^ {0,3}' . preg_quote($fenceChar, '/') . '{' . $fenceLen . ',}[ \t]*$/';
                while ($i < $lineCount) {
                    if (preg_match($closing, $lines[$i])) {
                        $bodyEnd = $i;
                        $i++;
                        break;
                    }
                    $i++;
                }
                $blocks[] = $info === 'tm-task'
                    ? ['type' => 'task', 'text' => implode("\n", array_slice($lines, $bodyStart, $bodyEnd - $bodyStart))]
                    : ['type' => 'fence', 'text' => ''];
                continue;
            }

            if ($isHeading($line)) {
                $i++;
                $blocks[] = ['type' => 'heading', 'text' => ''];
                continue;
            }

            if ($isThematicBreak($line)) {
                $i++;
                $blocks[] = ['type' => 'other', 'text' => ''];
                continue;
            }

            if ($isQuote($line)) {
                // A quote continues through following non-blank lines.
                $i++;
                while ($i < $lineCount && trim($lines[$i]) !== '') {
                    $i++;
                }
                $blocks[] = ['type' => 'quote', 'text' => ''];
                continue;
            }

            if ($isTableStart($i)) {
                $i += 2;
                while ($i < $lineCount && trim($lines[$i]) !== '' && strpos($lines[$i], '|') !== false) {
                    $i++;
                }
                $blocks[] = ['type' => 'table', 'text' => ''];
                continue;
            }

            if ($isListStart($line)) {
                $i++;
                while ($i < $lineCount) {
                    if (trim($lines[$i]) === '') {
                        $j = $i;
                        while ($j < $lineCount && trim($lines[$j]) === '') {
                            $j++;
                        }
                        if ($j >= $lineCount) {
                            $i = $j;
                            break;
                        }
                        $next = $lines[$j];
                        $indent = strlen($next) - strlen(ltrim($next, " \t"));
                        if ($isListStart($next) || $indent >= 2 || strpos($next, "\t") === 0) {
                            $i = $j;
                            continue;
                        }
                        break;
                    }
                    // Unindented block markers end the list (except another item).
                    $current = $lines[$i];
                    $indent = strlen($current) - strlen(ltrim($current, " \t"));
                    if ($indent < 2 && !$isListStart($current)
                        && ($isFenceOpen($current) !== null || $isHeading($current)
                            || $isQuote($current) || $isThematicBreak($current))) {
                        break;
                    }
                    $i++;
                }
                $blocks[] = ['type' => 'list', 'text' => ''];
                continue;
            }

            // Plain paragraph: run until a blank line or an interrupting block.
            $paragraphLines = [$line];
            $i++;
            while ($i < $lineCount && trim($lines[$i]) !== '') {
                $current = $lines[$i];
                if ($isFenceOpen($current) !== null || $isHeading($current)
                    || $isQuote($current) || $isThematicBreak($current)
                    || $isListStart($current) || $isTableStart($i)) {
                    break;
                }
                $paragraphLines[] = $current;
                $i++;
            }
            $blocks[] = ['type' => 'paragraph', 'text' => implode("\n", $paragraphLines)];
        }

        if (!$blocks) {
            return null;
        }
        $last = $blocks[count($blocks) - 1];
        $isTask = $last['type'] === 'task';
        if ($isTask) {
            $task = json_decode($last['text'], true);
            $plain = is_array($task) && is_string($task['q'] ?? null) ? $task['q'] : '';
        } elseif ($last['type'] === 'paragraph') {
            $plain = $last['text'];
        } else {
            return null;
        }

        // Remove control chars we use for placeholders, then protect inline code
        // and math spans so markdown cleanup never touches their contents.
        $plain = str_replace("\x1A", '', $plain);
        $protected = [];
        $token = static function (string $value) use (&$protected): string {
            $key = "\x1A" . count($protected) . "\x1A";
            $protected[$key] = $value;
            return $key;
        };

        // Inline code: keep the content, drop the backtick ticks.
        $plain = preg_replace_callback('/`+([^`]*)`+/u', static function ($m) use ($token) {
            return $token($m[1]);
        }, $plain);

        // Math: keep the delimiters untouched for MathJax.
        $plain = preg_replace_callback(
            '/\$\$[\s\S]*?\$\$|\\\\\[[\s\S]*?\\\\\]|\\\\\([\s\S]*?\\\\\)|\$[^$]+?\$/u',
            static function ($m) use ($token) {
                return $token($m[0]);
            },
            $plain
        );

        // Links and images: keep the visible label.
        $plain = preg_replace('/!?\[([^\]]*)\]\([^)]*\)/u', '$1', $plain);
        $plain = preg_replace('/!?\[([^\]]*)\]\[[^\]]*\]/u', '$1', $plain);

        // Emphasis / strikethrough markers.
        $plain = preg_replace('/\*\*\*(.+?)\*\*\*/us', '$1', $plain);
        $plain = preg_replace('/\*\*(.+?)\*\*/us', '$1', $plain);
        $plain = preg_replace('/\*(.+?)\*/us', '$1', $plain);
        $plain = preg_replace('/___(.+?)___/us', '$1', $plain);
        $plain = preg_replace('/__(.+?)__/us', '$1', $plain);
        $plain = preg_replace('/\b_(.+?)_\b/us', '$1', $plain);
        $plain = preg_replace('/~~(.+?)~~/us', '$1', $plain);

        // Markdown backslash escapes for punctuation.
        $plain = preg_replace('/\\\\([\\\\`*_{}\[\]()#+\-.!>])/', '$1', $plain);

        // Collapse paragraph line breaks and runs of whitespace while spans are
        // still placeholders, so math spacing is preserved.
        $plain = preg_replace('/\s+/u', ' ', $plain);
        $plain = trim($plain);

        // Restore protected spans (code first, then math; placeholders are unique).
        if ($protected) {
            $plain = strtr($plain, $protected);
        }
        $plain = trim($plain);

        if ($plain === '' || (!$isTask && substr($plain, -1) !== '?')) {
            return null;
        }

        $length = function_exists('mb_strlen') ? mb_strlen($plain, 'UTF-8') : strlen($plain);
        if ($length > ($isTask ? 240 : 180)) {
            $sentences = preg_split('/(?<=[.!?])\s+/u', $plain, -1, PREG_SPLIT_NO_EMPTY);
            if (!$sentences) {
                return null;
            }
            $plain = trim((string) end($sentences));
            if ($plain === '' || substr($plain, -1) !== '?') {
                return null;
            }
            $length = function_exists('mb_strlen') ? mb_strlen($plain, 'UTF-8') : strlen($plain);
            if ($length > 180) {
                return null;
            }
        }

        return $plain;
    }
}

if (!function_exists('tmOpenQuestionTextFromContent')) {
    /**
     * Pull the text out of a stored message content JSON array.
     */
    function tmOpenQuestionTextFromContent($content): string
    {
        $data = json_decode((string) $content, true);
        if (!is_array($data)) {
            return '';
        }
        $parts = (isset($data['text']) || isset($data['inline_data'])) ? [$data] : array_values($data);
        $texts = [];
        foreach ($parts as $part) {
            if (is_array($part) && isset($part['text']) && is_string($part['text'])) {
                $texts[] = $part['text'];
            }
        }
        return implode("\n\n", $texts);
    }
}

if (!function_exists('tmIsSilentWidgetEcho')) {
    /**
     * The four silent widget echo shapes posted by tm-widgets.js.
     */
    function tmIsSilentWidgetEcho(string $text): bool
    {
        $text = trim($text);
        if ($text === '') {
            return false;
        }
        return (bool) (
            preg_match('/^For the check "([\s\S]+?)", I chose "[\s\S]+" — the correct answer\.$/u', $text)
            || preg_match('/^For the question "([\s\S]+?)", I chose "([\s\S]+)"\.$/u', $text)
            || preg_match('/^For the task "([\s\S]+?)", I answered: ([\s\S]+)$/us', $text)
            || preg_match('/^For the exercise "([\s\S]+?)", ([\s\S]+)$/us', $text)
        );
    }
}

if (!function_exists('tmOpenQuestionMessageIsRealStudent')) {
    /**
     * True when a stored user message is a real student turn rather than a
     * silent widget echo (or empty). Malformed/truncated content counts as real
     * so a potentially answered chat is never marked open by mistake.
     */
    function tmOpenQuestionMessageIsRealStudent($content): bool
    {
        $data = json_decode((string) $content, true);
        if (!is_array($data)) {
            return true;
        }
        $parts = (isset($data['text']) || isset($data['inline_data'])) ? [$data] : array_values($data);
        foreach ($parts as $part) {
            if (!is_array($part)) {
                return true;
            }
            if (!empty($part['inline_data'])) {
                return true;
            }
            if (isset($part['text']) && is_string($part['text'])) {
                $text = trim($part['text']);
                if ($text !== '' && !tmIsSilentWidgetEcho($text)) {
                    return true;
                }
                continue;
            }
            // An unknown non-empty part (file, image, etc.) is a real turn.
            if (!empty($part)) {
                return true;
            }
        }
        return false;
    }
}

if (!function_exists('tmOpenQuestionAgo')) {
    /**
     * Human wording from an age already computed in SQL seconds.
     */
    function tmOpenQuestionAgo($seconds): string
    {
        $seconds = max(0, (int) $seconds);
        if ($seconds < 60) {
            return 'just now';
        }
        if ($seconds < 3600) {
            $minutes = intdiv($seconds, 60);
            return $minutes . ($minutes === 1 ? ' minute ago' : ' minutes ago');
        }
        if ($seconds < 86400) {
            $hours = intdiv($seconds, 3600);
            return $hours . ($hours === 1 ? ' hour ago' : ' hours ago');
        }
        if ($seconds < 172800) {
            return 'yesterday';
        }
        $days = intdiv($seconds, 86400);
        return $days . ($days === 1 ? ' day ago' : ' days ago');
    }
}

if (!function_exists('tmOpenQuestions')) {
    /**
     * Chats whose latest model message ends in an unanswered question.
     *
     * Most recently asked first. Only the 15 most recent conversations updated in
     * the last 14 days are considered, across at most three queries.
     *
     * Age and order come from the question's own message, not the conversation:
     * renaming a chat touches conversations.updated_at, which would claim the
     * student "left this open just now".
     *
     * @return array<int, array{id:int,title:string,question:string,ago:string}>
     */
    function tmOpenQuestions(PDO $pdo, int $userId, int $limit = 3): array
    {
        $limit = max(0, min(15, $limit));
        if ($limit === 0) {
            return [];
        }

        try {
            // 1. Recent conversations.
            $stmt = $pdo->prepare(
                "SELECT id, title
                 FROM conversations
                 WHERE user_id = ? AND updated_at >= (NOW() - INTERVAL 14 DAY)
                 ORDER BY updated_at DESC, id DESC
                 LIMIT 15"
            );
            $stmt->execute([$userId]);
            $conversations = $stmt->fetchAll(PDO::FETCH_ASSOC);
            if (!$conversations) {
                return [];
            }

            $ids = [];
            foreach ($conversations as $conversation) {
                $ids[] = (int) $conversation['id'];
            }
            $placeholders = implode(',', array_fill(0, count($ids), '?'));

            // 2. Latest model message per conversation, with its age computed in SQL
            // (PHP and MySQL time zones differ here).
            $stmt = $pdo->prepare(
                "SELECT m.conversation_id, m.id, m.content, TIMESTAMPDIFF(SECOND, m.created_at, NOW()) AS age_seconds
                 FROM messages m
                 INNER JOIN (
                     SELECT conversation_id, MAX(id) AS last_model_id
                     FROM messages
                     WHERE conversation_id IN ($placeholders) AND role = 'model'
                     GROUP BY conversation_id
                 ) lm ON lm.last_model_id = m.id"
            );
            $stmt->execute($ids);
            $lastModels = [];
            foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
                $lastModels[(int) $row['conversation_id']] = [
                    'id' => (int) $row['id'],
                    'content' => $row['content'],
                    'age' => (int) $row['age_seconds'],
                ];
            }
            if (!$lastModels) {
                return [];
            }

            // 3. User messages after that model reply. User content can carry
            // base64 uploads, so only its first 2000 chars are read.
            $stmt = $pdo->prepare(
                "SELECT m.conversation_id, LEFT(m.content, 2000) AS content
                 FROM messages m
                 INNER JOIN (
                     SELECT conversation_id, MAX(id) AS last_model_id
                     FROM messages
                     WHERE conversation_id IN ($placeholders) AND role = 'model'
                     GROUP BY conversation_id
                 ) lm ON lm.conversation_id = m.conversation_id
                 WHERE m.role = 'user' AND m.id > lm.last_model_id"
            );
            $stmt->execute($ids);
            $answered = [];
            foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
                $cid = (int) $row['conversation_id'];
                if (isset($answered[$cid])) {
                    continue;
                }
                if (tmOpenQuestionMessageIsRealStudent($row['content'])) {
                    $answered[$cid] = true;
                }
            }

            $open = [];
            foreach ($conversations as $conversation) {
                $cid = (int) $conversation['id'];
                if (isset($answered[$cid]) || !isset($lastModels[$cid])) {
                    continue;
                }
                $modelText = tmOpenQuestionTextFromContent($lastModels[$cid]['content']);
                $question = tmExtractOpenQuestion($modelText);
                if ($question === null) {
                    continue;
                }
                $open[] = [
                    'id' => $cid,
                    'title' => (string) $conversation['title'],
                    'question' => $question,
                    'ago' => tmOpenQuestionAgo($lastModels[$cid]['age']),
                ];
            }
            usort($open, static fn($a, $b) => [$lastModels[$a['id']]['age'], -$a['id']] <=> [$lastModels[$b['id']]['age'], -$b['id']]);
            return array_slice($open, 0, $limit);
        } catch (Throwable $e) {
            error_log('[open_question] ' . $e->getMessage());
            return [];
        }
    }
}
