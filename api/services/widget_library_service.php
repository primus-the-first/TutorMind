<?php
/**
 * Widget Library Service
 *
 * Resolves tm-ref fenced blocks (emitted by the AI when it chooses to reuse a
 * pre-validated widget instead of authoring one from scratch — see the
 * "READY-MADE VISUALS" section injected by buildSystemPrompt() in
 * tutor_service.php) into the full widget block the client renders.
 *
 * Two sources, checked in this order:
 *   1. Lesson files in data/lessons/<key>.json. A lesson becomes a tm-player
 *      block (tm-curve when its "kind" is "curve") with its compact JSON, minus
 *      the fields the browser doesn't need.
 *      Unchecked lessons are only served when the request is from localhost.
 *   2. The widget_library table (graph, steps, code, ...), as before.
 *
 * At most one visual is emitted per reply: a second tm-ref is dropped.
 *
 * Composed the same way resolveImageMarkers() (api/services/image_service.php)
 * is already composed after formatResponse():
 *     resolveWidgetLibraryRefs(formatResponse($answer), $pdo)
 * so the client (assets/js/tm-widgets.js) needs zero changes — by the time HTML
 * reaches the browser, a resolved tm-ref is indistinguishable from a normally
 * authored widget block.
 */

if (!function_exists('tmLessonsAllowUnchecked')) {
    function tmLessonsAllowUnchecked(): bool
    {
        $host = (string) ($_SERVER['HTTP_HOST'] ?? '');
        // Strip the port (localhost:80) before comparing.
        $host = preg_replace('/:\d+$/', '', $host);
        $host = strtolower(trim($host));
        return $host === 'localhost' || $host === '127.0.0.1';
    }
}

if (!function_exists('tmLessonLoad')) {
    /**
     * Load one lesson file by key. Returns ['raw' => ..., 'data' => ...] or
     * null when the key is malformed, the file is missing/broken, or the
     * lesson is unchecked while unchecked lessons are not allowed.
     */
    function tmLessonLoad(string $key, bool $allowUnchecked): ?array
    {
        // The key is the file name, so refuse anything that could escape the
        // lessons folder before touching the filesystem.
        if (!preg_match('/^[a-z0-9-]{3,60}$/', $key)) {
            return null;
        }

        $path = dirname(__DIR__, 2) . '/data/lessons/' . $key . '.json';
        if (!is_file($path)) {
            return null;
        }

        $raw = @file_get_contents($path);
        if ($raw === false) {
            error_log("lessons: could not read '{$key}.json'");
            return null;
        }

        $data = json_decode($raw, true);
        if (json_last_error() !== JSON_ERROR_NONE || !is_array($data)) {
            error_log("lessons: broken JSON in '{$key}.json': " . json_last_error_msg());
            return null;
        }

        if (empty($data['checked']) && !$allowUnchecked) {
            return null;
        }

        return ['raw' => $raw, 'data' => $data];
    }
}

if (!function_exists('tmLessonList')) {
    /**
     * Lesson rows in the shape the prompt/library expects, sorted by key.
     */
    function tmLessonList(bool $allowUnchecked): array
    {
        $dir = dirname(__DIR__, 2) . '/data/lessons';
        if (!is_dir($dir)) {
            return [];
        }

        $files = scandir($dir);
        if ($files === false) {
            return [];
        }

        $rows = [];
        foreach ($files as $file) {
            if (substr($file, -5) !== '.json') {
                continue;
            }
            $key = substr($file, 0, -5);
            $lesson = tmLessonLoad($key, $allowUnchecked);
            if ($lesson === null) {
                continue;
            }
            $data = $lesson['data'];
            $rows[] = [
                'topic_key' => $key,
                'title' => (string) ($data['topic'] ?? $key),
                'kind' => ($data['kind'] ?? '') === 'curve' ? 'curve' : 'lesson',
                // Facts the tutor needs to talk about a chart it can't see
                'tutor' => (string) ($data['tutor'] ?? ''),
                'example' => $data['example'] ?? null,
            ];
        }

        usort($rows, function ($a, $b) {
            return strcmp($a['topic_key'], $b['topic_key']);
        });
        return $rows;
    }
}

if (!function_exists('resolveWidgetLibraryRefs')) {
    function resolveWidgetLibraryRefs(string $html, PDO $pdo): string
    {
        $emitted = false;
        $allowUnchecked = tmLessonsAllowUnchecked();

        // Only the server may produce these two. One written by the model itself
        // would show made-up numbers in a card that looks checked.
        $html = preg_replace('/<pre><code class="language-tm-(?:player|curve)">[\s\S]*?<\/code><\/pre>/', '', $html) ?? $html;

        return preg_replace_callback(
            '/<pre><code class="language-tm-ref">([\s\S]*?)<\/code><\/pre>/',
            function ($matches) use ($pdo, &$emitted, $allowUnchecked) {
                $decoded = json_decode(trim(html_entity_decode($matches[1], ENT_QUOTES, 'UTF-8')), true);
                $key = $decoded['key'] ?? null;
                if (!is_string($key) || $key === '') {
                    // Malformed ref — drop it rather than showing broken JSON to the student.
                    return '';
                }

                // One visual per reply: a second ref is dropped.
                if ($emitted) {
                    return '';
                }

                // Lessons come first; only fall back to the table if there is
                // no allowed lesson for this key.
                $lesson = tmLessonLoad($key, $allowUnchecked);
                if ($lesson !== null) {
                    $payload = $lesson['data'];
                    $block = ($payload['kind'] ?? '') === 'curve' ? 'curve' : 'player';
                    unset($payload['topic'], $payload['checked'], $payload['example'],
                        $payload['tutor'], $payload['source'], $payload['kind']);
                    // Keep cast an object even if its keys ever look list-like.
                    if (isset($payload['cast']) && is_array($payload['cast'])) {
                        $payload['cast'] = (object) $payload['cast'];
                    }
                    $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                    if ($json === false) {
                        error_log("lessons: could not encode '{$key}' for output");
                        return '';
                    }
                    $emitted = true;
                    return '<pre><code class="language-tm-' . $block . '">'
                        . htmlspecialchars($json, ENT_QUOTES, 'UTF-8')
                        . '</code></pre>';
                }

                try {
                    $stmt = $pdo->prepare("SELECT widget_type, payload FROM widget_library WHERE topic_key = ?");
                    $stmt->execute([$key]);
                    $entry = $stmt->fetch(PDO::FETCH_ASSOC);
                } catch (Throwable $e) {
                    // Table missing, DB hiccup, etc. — fail soft, never break the page.
                    error_log("widget_library: lookup failed for '{$key}': " . $e->getMessage());
                    return '';
                }

                if (!$entry) {
                    error_log("widget_library: unknown key '{$key}'");
                    return '';
                }

                try {
                    $pdo->prepare("UPDATE widget_library SET usage_count = usage_count + 1 WHERE topic_key = ?")
                        ->execute([$key]);
                } catch (Throwable $e) {
                    // Non-critical — don't let a failed usage-count bump break resolution.
                    error_log("widget_library: usage_count update failed for '{$key}': " . $e->getMessage());
                }

                $emitted = true;
                $type = htmlspecialchars($entry['widget_type'], ENT_QUOTES, 'UTF-8');
                $payload = htmlspecialchars($entry['payload'], ENT_QUOTES, 'UTF-8');
                return '<pre><code class="language-tm-' . $type . '">' . $payload . '</code></pre>';
            },
            $html
        );
    }
}
