<?php
/**
 * AI Provider Service
 * Handles all external AI API calls: Gemini, Groq, DeepSeek, and Imagen.
 */

require_once __DIR__ . '/image_generation.php';
require_once __DIR__ . '/../../includes/usage_quota.php';

// llama-3.3-70b-versatile and llama-3.1-8b-instant were retired by Groq (confirmed
// via GET /openai/v1/models — neither appears in the current catalog, which is why
// this fallback started hard-failing with HTTP 404 "model does not exist"). Replaced
// with openai/gpt-oss-120b/20b, both currently active.
//
// IMPORTANT: the limits below are the account's TOKENS-PER-MINUTE rate limit, NOT
// the model's context window (131072 for both — a much bigger, unrelated number).
// Confirmed via the x-ratelimit-limit-tokens response header on this account's
// on_demand tier: both models are capped at 8000 TPM. An earlier fix here mistakenly
// used the context-window figure, which let the input budget run 10x+ over the real
// limit and immediately started throwing HTTP 413 "Request too large... TPM Limit
// 8000" — verify against the live header (not the model's advertised context
// window) if this account's tier ever changes.
// Groq's account tier caps this app at 8000 TPM (see note above) — the full
// tutor system prompt (~38.5k chars) already exceeds that estimate on its
// own before any chat history is added, dominated by the ~15.4k-char
// "## INTERACTIVE ELEMENTS" widget-authoring section. Trimming chat history
// (below) can never bring a Groq request under budget while that section is
// still in there. Strip it for Groq specifically — a real behavior change
// (Groq responses won't emit tm-* widgets), but a working degraded fallback
// beats a guaranteed HTTP 413 on every single call during a Gemini outage.
// Gemini and DeepSeek keep the full prompt; DeepSeek has a much larger
// context/rate budget so it isn't subject to this same failure.
function stripWidgetSectionForGroq(string $systemPrompt): string {
    $replacement = "## INTERACTIVE ELEMENTS\n\n" .
        "Widgets are unavailable on this fallback provider — ask questions and " .
        "give exercises directly in your prose instead of a fenced tm-* block.\n\n";
    $stripped = preg_replace(
        '/## INTERACTIVE ELEMENTS.*?(?=\n## )/s',
        $replacement,
        $systemPrompt,
        1,
        $count
    );
    if ($count === 0) {
        return $systemPrompt;
    }

    // Several OTHER sections (the construction-work guardrail, the response
    // template, the quality checklist) still mandate ending with a specific
    // tm-* widget by name — they weren't written with this fallback in mind
    // and the section above was their only source for the actual JSON syntax.
    // Left alone, the model would likely try to comply anyway and emit
    // malformed widget JSON, which tm-widgets.js can't parse and silently
    // drops — worse than a clean prose question. An override appended at the
    // very end (where instructions get the most weight) beats trying to hunt
    // down and edit every individual mandate.
    return $stripped . "\n\n---\n\n## FALLBACK PROVIDER OVERRIDE\n\n" .
        "Any instruction above that requires ending your response with a `tm-*` widget " .
        "(tm-task, tm-check, tm-chips, tm-steps, or any other tag) does NOT apply on this " .
        "provider — you were not given their JSON syntax. Ask your engagement question " .
        "directly in plain prose instead, exactly once, and never emit a fenced tm-* block.";
}

function callGroqAPI($chatHistory, $systemPrompt, $apiKey, $model = 'openai/gpt-oss-120b') {
    $systemPrompt = stripWidgetSectionForGroq($systemPrompt);
    $apiUrl = "https://api.groq.com/openai/v1/chat/completions";

    // Token limits per model (input tokens, leave headroom for the 2048-token response
    // within the shared 8000 TPM ceiling — see note above).
    $tokenLimits = [
        'openai/gpt-oss-120b' => 5000,
        'openai/gpt-oss-20b'  => 5000,
    ];
    $maxInputTokens = $tokenLimits[$model] ?? 5000;

    // Build history messages newest-first so we can truncate the oldest
    $historyMessages = [];
    foreach ($chatHistory as $msg) {
        $role = $msg['role'] === 'model' ? 'assistant' : 'user';
        $content = '';
        if (isset($msg['parts'])) {
            foreach ($msg['parts'] as $part) {
                if (isset($part['text'])) $content .= $part['text'] . "\n";
                elseif (isset($part['inline_data'])) $content .= AI_UNSEEN_IMAGE_NOTE . "\n";
            }
        }
        if (!empty(trim($content))) {
            $historyMessages[] = ['role' => $role, 'content' => trim($content)];
        }
    }

    // Estimate tokens (4 chars ≈ 1 token) and trim oldest messages to stay within limit
    $estimateTokens = fn(string $s) => (int)(strlen($s) / 4);
    $usedTokens = $estimateTokens($systemPrompt) + 200; // base overhead
    $keptMessages = [];
    foreach (array_reverse($historyMessages) as $msg) {
        $cost = $estimateTokens($msg['content']) + 10;
        if ($usedTokens + $cost > $maxInputTokens) break;
        $usedTokens += $cost;
        $keptMessages[] = $msg;
    }
    $keptMessages = array_reverse($keptMessages);

    $messages = array_merge(
        [['role' => 'system', 'content' => $systemPrompt]],
        $keptMessages
    );

    $payload = json_encode([
        'model' => $model,
        'messages' => $messages,
        'max_tokens' => 2048,
        'temperature' => 0.7,
        'stream' => false
    ]);

    $ch = curl_init($apiUrl);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $payload,
        CURLOPT_HTTPHEADER => [
            'Content-Type: application/json',
            'Authorization: Bearer ' . $apiKey
        ],
        CURLOPT_TIMEOUT => 90
    ]);

    $attemptStart = microtime(true);
    $response = curl_exec($ch);
    $attemptElapsed = round(microtime(true) - $attemptStart, 2);
    $http_status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $curl_error = curl_error($ch);
    curl_close($ch);

    if ($curl_error) {
        throw new Exception('Groq cURL Error: ' . $curl_error);
    }

    if ($http_status !== 200) {
        $errorData = json_decode($response, true);
        $errorMsg = $errorData['error']['message'] ?? substr($response, 0, 200);

        // If the 120b model exceeded the TPM limit, retry with the smaller 20b model
        if ($http_status === 413 && $model === 'openai/gpt-oss-120b') {
            error_log("Groq 120b TPM limit hit, retrying with openai/gpt-oss-20b");
            return callGroqAPI($chatHistory, $systemPrompt, $apiKey, 'openai/gpt-oss-20b');
        }

        throw new Exception('Groq API Error (HTTP ' . $http_status . '): ' . $errorMsg);
    }

    if ($attemptElapsed > 5) {
        error_log("Groq ({$model}) call succeeded but took {$attemptElapsed}s");
    }

    $data = json_decode($response, true);

    if (isset($data['choices'][0]['message']['content'])) {
        return [
            'candidates' => [
                [
                    'content' => [
                        'parts' => [
                            ['text' => $data['choices'][0]['message']['content']]
                        ]
                    ]
                ]
            ],
            'usedFallback' => 'groq'
        ];
    }

    throw new Exception('Groq returned unexpected response structure.');
}

// The 'deepseek-chat' / 'deepseek-reasoner' aliases this used to call were
// deprecated and started hard-erroring on 2026-07-24 (confirmed against
// DeepSeek's live /api/list-models docs) — this path was silently dead code
// the whole time it went unconfigured. Current model ID is 'deepseek-flash'.
//
// deepseek-flash thinks before it answers and bills that thinking as generated tokens;
// measured on 30 chat replies, 84% of tokens were reasoning, so a reply's wait followed
// how much it thought, not how much it said. $thinking picks how much to allow:
//   'off'  - no reasoning (a direct factual answer needs none)
//   'low'  - reasoning_effort low
//   'high' - the API default; everything that isn't asked for is left as it was
// chooseThinkingMode() picks one per chat turn; other callers keep 'high'.
// What a text-only model (Groq) reads where the student attached an image. Without it
// the image just vanished and the model answered from the surrounding text (a slide
// deck's file name, once) as if it had seen the content.
const AI_UNSEEN_IMAGE_NOTE = "[An image was attached here, but you can't see images. If the student is asking about it, say plainly that you couldn't view it this time and ask them to try again, describe it, or paste its text. Never guess what it shows, from a file name or anything else.]";
// deepseek-flash reads images (it became DeepSeek-V4.1-Flash; its /models entry lists
// image input, checked 2026-10-19). Each one costs ~900 input tokens on every later
// turn too, so only the most recent few are re-sent; older ones get this note.
const DEEPSEEK_MAX_IMAGES = 4;
const AI_EARLIER_IMAGE_NOTE = "[An earlier image was attached here; it isn't included any more. If the student asks about it, ask them to attach it again. Never guess what it showed.]";

// Output budget per DeepSeek call, reasoning included. Prod replies (Pulse, Dec 2026):
// reasoning p90 2.3k / max 4.1k tokens, so 8192 is ~2x the largest real need. A reply
// that hits it while still reasoning is a runaway, not a question that needs more room;
// callDeepSeekAPI() retries those once with thinking off instead of raising the cap.
if (!defined('DEEPSEEK_MAX_TOKENS')) define('DEEPSEEK_MAX_TOKENS', 8192);

function callDeepSeekAPI($chatHistory, $systemPrompt, $apiKey, string $thinking = 'high') {
    $apiUrl = "https://api.deepseek.com/v1/chat/completions";

    $messages = [
        ['role' => 'system', 'content' => $systemPrompt]
    ];

    // Which images to send: the newest DEEPSEEK_MAX_IMAGES, counting back from the end
    $imageKeys = [];
    foreach ($chatHistory as $m => $msg) {
        foreach ($msg['parts'] ?? [] as $p => $part) {
            if (!empty($part['inline_data']['data'])) $imageKeys[] = "$m:$p";
        }
    }
    $sendImages = array_flip(array_slice($imageKeys, -DEEPSEEK_MAX_IMAGES));

    foreach ($chatHistory as $m => $msg) {
        $role = $msg['role'] === 'model' ? 'assistant' : 'user';
        $content = '';
        $images = [];

        foreach ($msg['parts'] ?? [] as $p => $part) {
            if (isset($part['text'])) {
                $content .= $part['text'] . "\n";
            } elseif (isset($part['inline_data'])) {
                if ($role === 'user' && isset($sendImages["$m:$p"])) {
                    $images[] = ['type' => 'image_url', 'image_url' => ['url' => 'data:' . ($part['inline_data']['mime_type'] ?? 'image/jpeg') . ';base64,' . $part['inline_data']['data']]];
                } else {
                    $content .= AI_EARLIER_IMAGE_NOTE . "\n";
                }
            }
        }

        if ($images) {
            // OpenAI-style multi-part content: the text, then the images
            $parts = trim($content) !== '' ? [['type' => 'text', 'text' => trim($content)]] : [];
            $messages[] = ['role' => $role, 'content' => array_merge($parts, $images)];
        } elseif (!empty(trim($content))) {
            $messages[] = ['role' => $role, 'content' => trim($content)];
        }
    }

    $body = [
        'model' => 'deepseek-flash',
        'messages' => $messages,
        'max_tokens' => DEEPSEEK_MAX_TOKENS,
        'temperature' => 0.7, // ignored while thinking is on
        'stream' => false
    ];
    if ($thinking === 'off')     $body['thinking'] = ['type' => 'disabled'];
    elseif ($thinking === 'low') $body['reasoning_effort'] = 'low';
    $payload = json_encode($body);

    $ch = curl_init($apiUrl);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $payload,
        CURLOPT_HTTPHEADER => [
            'Content-Type: application/json',
            'Authorization: Bearer ' . $apiKey
        ],
        CURLOPT_TIMEOUT => 90
    ]);

    $attemptStart = microtime(true);
    $response = curl_exec($ch);
    $attemptElapsed = round(microtime(true) - $attemptStart, 2);
    $http_status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $curl_error = curl_error($ch);
    curl_close($ch);

    if ($curl_error) {
        throw new Exception('DeepSeek cURL Error: ' . $curl_error);
    }

    if ($http_status !== 200) {
        $errorData = json_decode($response, true);
        $errorMsg = $errorData['error']['message'] ?? substr($response, 0, 200);
        throw new Exception('DeepSeek API Error (HTTP ' . $http_status . '): ' . $errorMsg);
    }

    if ($attemptElapsed > 5) {
        error_log("DeepSeek call succeeded but took {$attemptElapsed}s");
    }

    $data = json_decode($response, true);

    // For the chat's timing note: how many tokens the reply took, and how many of them
    // were hidden reasoning (see reportChatTimings() in server_mysql.php).
    $usage = $data['usage'] ?? [];
    if (isset($usage['completion_tokens'])) {
        $GLOBALS['chatAiUsage'] = $usage['completion_tokens'] . ' tokens (' .
            ($usage['completion_tokens_details']['reasoning_tokens'] ?? 0) . ' reasoning) · thinking ' . $thinking;
    }

    // deepseek-flash reasons before answering, and the reasoning counts toward
    // max_tokens — it can spend the whole budget thinking and return "" with
    // finish_reason=length. Throw so the caller falls through to the next provider
    // instead of treating an empty reply as an answer.
    $content = $data['choices'][0]['message']['content'] ?? null;
    if (is_string($content) && trim($content) !== '') {
        return [
            'candidates' => [
                [
                    'content' => [
                        'parts' => [
                            ['text' => $content]
                        ]
                    ]
                ]
            ],
            'usedFallback' => 'deepseek'
        ];
    }

    $finish = $data['choices'][0]['finish_reason'] ?? 'unknown';

    // Spent the whole budget reasoning (finish_reason=length, no answer yet). One retry
    // with thinking off answers in ~3-7s; the next provider (Gemini) took ~28s on top
    // of the ~37s already gone (2026-12-13 23:32 UTC, a 65s reply).
    if ($finish === 'length' && $thinking !== 'off') {
        $spent = $usage['completion_tokens'] ?? '?';
        error_log("DeepSeek ran out reasoning (thinking {$thinking}, {$spent} tokens, {$attemptElapsed}s); retrying with thinking off");
        $retry = callDeepSeekAPI($chatHistory, $systemPrompt, $apiKey, 'off');
        $GLOBALS['chatAiUsage'] = "{$thinking} ran out at {$spent} tokens in {$attemptElapsed}s, retried off · "
            . ($GLOBALS['chatAiUsage'] ?? '');
        return $retry;
    }

    throw new Exception("DeepSeek empty reply (finish_reason {$finish})");
}

/**
 * How much should the tutor think before answering this chat turn? A plain heuristic,
 * not a model call: a classifier would add its own round trip to the wait it is meant
 * to cut. When unsure it errs toward more thinking, since a wrong 'off' costs answer
 * quality and a wrong 'high' only costs seconds.
 *   'off'  - a short, direct factual question, or an acknowledgement
 *   'low'  - an ordinary explanation (the default)
 *   'high' - proofs, derivations, code, maths, comparisons, multi-part questions,
 *            long questions, and the upper Bloom levels (Analyze, Evaluate, Create)
 */
function chooseThinkingMode(string $question, string $learningLevel = 'Understand'): string {
    $q   = trim($question);
    $len = mb_strlen($q);

    if (in_array($learningLevel, ['Analyze', 'Evaluate', 'Create'], true)) return 'high';
    if ($len > 220 || substr_count($q, '?') > 1) return 'high';
    if (preg_match('/```|\bdef \w+\(|\bfunction\s*\w*\(|=>|[=+*\/^]\s*\d|\d\s*[=+*\/^]/', $q)) return 'high';
    if (preg_match('/\b(prove|proof|derive|derivation|walk me through|step[- ]by[- ]step|work through|compare|contrast|analy[sz]e|evaluate|critique|argue|trade-?offs?|debug|bug|error|exception|optimi[sz]e|complexity|essay|rank|implement|solve|calculate)\b/i', $q)) return 'high';

    $wantsExplaining = (bool)preg_match('/\b(explain|teach|show|help|understand|why|how|describe|tell me about|differ\w*|versus|vs)\b/i', $q);

    // "ok", "thanks", "got it" - nothing to reason about.
    if ($len <= 25 && strpos($q, '?') === false && !$wantsExplaining) return 'off';

    // A short question that asks for a fact, not an explanation.
    if ($len <= 70 && !$wantsExplaining
        && preg_match('/^(what\'?s|what is|what are|what was|what were|who|when|where|which|define|name|how many|how much|is|are|does|do)\b/i', $q)) {
        return 'off';
    }

    return 'low';
}

// $timeout / $maxRetries: a fallback caller passes a short timeout and 1 (no 503
// backoff), so a struggling Gemini costs seconds, not a minute, before the next provider.
function callGeminiAPI($payload, $apiKey, int $timeout = 60, int $maxRetries = 5, ?string $model = null) {
    // Rolling alias (confirmed live via GET /v1beta/models) instead of a pinned version:
    // gemini-2.5-flash deprecates 2026-10-16, and pinning just recreates this same
    // migration the next time Google retires whatever's current. Google moves this
    // alias forward on its own schedule instead.
    $model = $model ?? 'gemini-flash-latest';

    $payloadArr = json_decode($payload, true);
    $payloadArr['tools'] = [
        [
            'function_declarations' => [
                [
                    'name' => 'generate_image',
                    'description' => 'Generate an image based on a detailed text prompt. Use this when the user explicitly asks to create, draw, generate, or visualize an image. Do not use for displaying existing images.',
                    'parameters' => [
                        'type' => 'OBJECT',
                        'properties' => [
                            'prompt' => [
                                'type' => 'STRING',
                                'description' => 'A highly detailed, descriptive prompt for the image to generate. Include style, colors, composition, and other visual details.'
                            ],
                            'aspectRatio' => [
                                'type' => 'STRING',
                                'description' => 'Aspect ratio for the image. Options: "1:1", "16:9", "9:16", "4:3", "3:4". Default is "1:1".',
                                'enum' => ['1:1', '16:9', '9:16', '4:3', '3:4']
                            ]
                        ],
                        'required' => ['prompt']
                    ]
                ]
            ]
        ]
    ];
    $payload = json_encode($payloadArr);

    $apiUrl = "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key=" . $apiKey;

    $retries = 0;
    $max_retries = max(1, $maxRetries);
    $delay = 2;
    // Separate, smaller budget for cURL-level failures (timeout, connection
    // reset) — each attempt can itself take up to CURLOPT_TIMEOUT seconds,
    // unlike a 429/503 which fails fast, so this can't share $max_retries
    // without risking the 300s set_time_limit() in server_mysql.php.
    $curl_retries = 0;
    $max_curl_retries = $max_retries > 1 ? 2 : 1;

    while ($retries < $max_retries) {
        if (!function_exists('curl_init')) {
            throw new Exception('PHP cURL extension is not enabled.');
        }

        $ch = curl_init($apiUrl);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $payload,
            CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
            CURLOPT_TIMEOUT => $timeout
        ]);

        $attemptStart = microtime(true);
        $response = curl_exec($ch);
        $attemptElapsed = round(microtime(true) - $attemptStart, 2);
        $http_status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $curl_error = curl_error($ch);
        curl_close($ch);

        if ($curl_error) {
            $curl_retries++;
            if ($curl_retries >= $max_curl_retries) {
                throw new Exception('cURL Error: ' . $curl_error);
            }
            error_log("Gemini: cURL error ({$curl_error}), retrying ({$curl_retries}/{$max_curl_retries})");
            sleep(1);
            continue;
        }

        if ($http_status === 429) {
            // Free-tier rate limit is a hard quota wall for the current window, not a
            // transient blip — retrying with backoff here just burns the time the
            // Groq/DeepSeek fallback chain exists to route around (was observed adding
            // 100+ seconds to a single request). Fail fast instead so the caller falls
            // through immediately.
            throw new Exception('AI service rate limit exceeded. Please try again in a moment.');
        }

        if ($http_status === 503) {
            // 503 is a transient server-side error, unlike 429 — worth a real retry.
            $retries++;

            if ($retries >= $max_retries)
                throw new Exception('AI service is overloaded (HTTP 503). Please try again in a moment.');
            sleep($delay);
            $delay *= 2;
            continue;
        }

        if ($http_status !== 200) {
            throw new Exception('AI service returned an error: HTTP ' . $http_status . ' - ' . substr($response, 0, 200));
        }

        // Gemini has no retry/error to log a success case in this codebase's existing
        // error_log calls, so a slow-but-successful call was previously invisible — this
        // was found the hard way (a 74s request with no fallback/error logged anywhere).
        if ($attemptElapsed > 5) {
            error_log("Gemini call succeeded but took {$attemptElapsed}s");
        }

        $responseData = json_decode($response, true);

        // Gemini sometimes misidentifies code blocks as function call arguments.
        // When this happens it returns MALFORMED_FUNCTION_CALL with no content.
        // Retry once without the tools declaration so a normal text response is returned.
        if (isset($responseData['candidates'][0]['finishReason']) &&
            $responseData['candidates'][0]['finishReason'] === 'MALFORMED_FUNCTION_CALL') {
            error_log("Gemini: MALFORMED_FUNCTION_CALL detected, retrying without tools");
            $payloadArr = json_decode($payload, true);
            unset($payloadArr['tools']);
            $payload = json_encode($payloadArr);
            $retries = $max_retries - 1; // allow exactly one more attempt
            continue;
        }

        if (isset($responseData['candidates'][0]['content']['parts'][0]['functionCall'])) {
            $functionCall = $responseData['candidates'][0]['content']['parts'][0]['functionCall'];
            $functionName = $functionCall['name'];

            if ($functionName === 'generate_image') {
                $functionArgs = $functionCall['args'];
                $imagePrompt = $functionArgs['prompt'];
                $aspectRatio = $functionArgs['aspectRatio'] ?? '1:1';

                error_log("Chat Service: AI requested image generation - " . substr($imagePrompt, 0, 100));

                // Imagen is billed per image: spend the student's daily allowance first. Over the
                // cap this answers inside the chat (no exit), so the reply JSON stays intact.
                $imageQuota = ['allowed' => true];
                if (!empty($_SESSION['user_id']) && function_exists('getDbConnection')) {
                    try {
                        $imageQuota = consumeQuota(getDbConnection(), (int) $_SESSION['user_id'], 'image');
                    } catch (Throwable $quotaError) {
                        error_log('Image quota check failed, allowing: ' . $quotaError->getMessage()); // fail open
                    }
                }
                if (!$imageQuota['allowed']) {
                    error_log("Chat Service: image quota reached for user " . (int) $_SESSION['user_id']);
                    return [
                        'candidates' => [
                            [
                                'content' => [
                                    'parts' => [
                                        [
                                            'text' => "I can't make another image right now: you've reached today's image limit, and it resets at midnight. I can still help with explanations, diagrams described in words, or anything else. What would you like to do next?"
                                        ]
                                    ]
                                ]
                            ]
                        ]
                    ];
                }

                try {
                    // In-process call: this used to go over HTTP to api/image.php using the
                    // request's Host header, which is client-controlled.
                    try {
                        $imageResult = generateImage($imagePrompt, $apiKey, ['aspectRatio' => $aspectRatio]);
                    } catch (Exception $imageError) {
                        error_log("Image Service: Error - " . $imageError->getMessage());
                        $imageResult = [
                            'success' => false,
                            'error' => 'Could not generate the image. Please try again.'
                        ];
                    }

                    if (!empty($imageResult['success'])) {
                        $imageData = $imageResult['imageData'];
                        error_log("Chat Service: Image generation succeeded");

                        return [
                            'candidates' => [
                                [
                                    'content' => [
                                        'parts' => [
                                            [
                                                'text' => "Here is the image I created for you:\n\n![Generated Image]({$imageData})\n\n*Prompt: {$imagePrompt}*"
                                            ]
                                        ]
                                    ]
                                ]
                            ]
                        ];
                    } else {
                        $errorMsg = $imageResult['error'] ?? 'Unknown error from image service';
                        error_log("Chat Service: Image generation failed - " . $errorMsg);

                        return [
                            'candidates' => [
                                [
                                    'content' => [
                                        'parts' => [
                                            [
                                                'text' => "I tried to generate an image but encountered an issue:\n\n**Error:** {$errorMsg}\n\nThis could be due to:\n- Image generation requires billing enabled on Google Cloud\n- API quota limits\n- Content policy restrictions\n\nWould you like me to help you with something else?"
                                            ]
                                        ]
                                    ]
                                ]
                            ]
                        ];
                    }

                } catch (Exception $e) {
                    error_log("Chat Service: Exception calling image service - " . $e->getMessage());

                    return [
                        'candidates' => [
                            [
                                'content' => [
                                    'parts' => [
                                        [
                                            'text' => "I apologize, but I'm unable to generate images at the moment due to a technical issue. I can still help you with text-based tasks, explanations, and problem-solving. What else can I assist you with?"
                                        ]
                                    ]
                                ]
                            ]
                        ]
                    ];
                }
            }
        }

        return $responseData;
    }
}

function generateImageWithImagen($prompt, $apiKey)
{
    $apiUrl = "https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-ultra-generate-001:predict?key=" . $apiKey;

    $payload = json_encode([
        'instances' => [
            ['prompt' => $prompt]
        ],
        'parameters' => [
            'sampleCount' => 1,
            'aspectRatio' => '1:1'
        ]
    ]);

    $ch = curl_init($apiUrl);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $payload,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
        CURLOPT_TIMEOUT => 60
    ]);

    $response = curl_exec($ch);
    $http_status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);

    if ($http_status !== 200) {
        $errorBody = json_decode($response, true);
        $errorMessage = $errorBody['error']['message'] ?? substr($response, 0, 200);

        if ($http_status === 400 && strpos($errorMessage, 'billed users') !== false) {
            throw new Exception("Image generation requires a billed Google Cloud account. Please enable billing for your project.");
        }

        throw new Exception("Imagen API Error (HTTP $http_status): " . $errorMessage);
    }

    $data = json_decode($response, true);

    if (isset($data['predictions'][0]['bytesBase64Encoded'])) {
        $base64 = $data['predictions'][0]['bytesBase64Encoded'];
        $mimeType = $data['predictions'][0]['mimeType'] ?? 'image/png';
        return "data:{$mimeType};base64,{$base64}";
    }

    throw new Exception("No image data found in response.");
}

// ---------------------------------------------------------------------------
// Provider chain — the ONE place that decides who answers and what happens when
// they don't. Chat, group study and quiz each used to carry their own copy of
// "try Gemini, then ... " with its own order and its own idea of failure; a
// change (a retired model, a provider to skip, a breaker) had to be made in
// four places. Callers now say WHAT to ask (a closure per provider holding that
// provider's payload shape) and which task they are; this decides the rest.
// ---------------------------------------------------------------------------

// Order per task. Chat keeps Groq last: its 8000 TPM cap fails on the chat
// prompt almost every time (see stripWidgetSectionForGroq()).
const AI_PROVIDER_ORDER = [
    'chat'  => ['gemini', 'deepseek', 'groq'],
    // DeepSeek first since 2026-10-19: Gemini's free tier kept failing these slowly
    // (503 retries ate 9-70s before the fallback started). Callers pass a thinking level.
    'group' => ['deepseek', 'gemini', 'groq'],
    'quiz'  => ['deepseek', 'gemini', 'groq'],
];

class AiProvidersFailed extends RuntimeException {}

/**
 * Ask the providers for $task in order until one answers acceptably.
 *
 * @param array<string,callable> $calls  provider name => closure returning that
 *        provider's response. A provider with no closure is skipped (caller leaves
 *        out the ones it has no key for). A closure returning null counts as
 *        "nothing from this provider" and moves on, the same as a throw.
 * @param callable|null $accept  response => usable value, or null/false to reject
 *        it (truncated or malformed JSON) and fall through to the next provider.
 * @param string|null $first  provider to try ahead of the task's usual order.
 * @return array{provider:string,response:mixed,value:mixed,trail:string}
 * @throws AiProvidersFailed when none answered; the message lists why, per provider.
 */
function aiComplete(string $task, array $calls, ?callable $accept = null, ?string $first = null): array {
    $order = AI_PROVIDER_ORDER[$task] ?? array_keys($calls);
    if ($first !== null && in_array($first, $order, true)) {
        $order = array_merge([$first], array_diff($order, [$first]));
    }

    $trail = [];
    $errors = [];
    foreach ($order as $provider) {
        if (!isset($calls[$provider])) continue;
        $t0 = microtime(true);
        $note = '';
        try {
            $response = $calls[$provider]();
            if ($response === null) {
                $note = ' empty';
                $errors[] = "$provider: no response";
            } elseif ($accept !== null && (($value = $accept($response)) === null || $value === false)) {
                $note = ' unusable';
                $errors[] = "$provider: unusable reply";
            } else {
                $trail[] = $provider . ' ' . round(microtime(true) - $t0, 1) . 's';
                $trailText = implode(' → ', $trail);
                aiNote($task, $trailText);
                return ['provider' => $provider, 'response' => $response, 'value' => $value ?? $response, 'trail' => $trailText];
            }
        } catch (Throwable $e) {
            $note = ' failed (' . substr(preg_replace('/\s+/', ' ', $e->getMessage()), 0, 90) . ')';
            $errors[] = "$provider: " . $e->getMessage();
            error_log("AI [$task] $provider failed, trying next: " . $e->getMessage());
        }
        $trail[] = $provider . $note . ' ' . round(microtime(true) - $t0, 1) . 's';
    }

    aiNote($task, implode(' → ', $trail) . ' → none');
    throw new AiProvidersFailed('All AI providers failed. ' . implode(' | ', $errors));
}

// Puts the trail on this request's Pulse event ("ai[group]: gemini failed (429…)
// 4.1s → groq 1.2s"), so a slow or failing reply says which provider ate the time.
function aiNote(string $task, string $trail): void {
    if (function_exists('pulse_note')) pulse_note("ai[$task]: $trail");
}
