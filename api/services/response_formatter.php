<?php
/**
 * Response Formatter Service
 * Converts raw AI markdown text to safe HTML, with LaTeX and code block protection.
 */

if (!function_exists('tmStripCorrectMarker')) {
    /**
     * Remove a leading `[[correct]]` line (the model's right-answer marker).
     * The stored message keeps the marker; every rendered path strips it.
     */
    function tmStripCorrectMarker($text)
    {
        return preg_replace('/^\s*\[\[correct\]\]\s*/i', '', (string) $text, 1);
    }
}

if (!function_exists('tmApplyReplyMarkers')) {
    /**
     * If the raw text started with `[[correct]]`, prepend a hidden flag to the
     * produced HTML so the client can close the tutor's arch with a keystone.
     * The flag is empty and hidden, so copy / read-aloud never see it.
     *
     * @param string $text The raw text (before tmStripCorrectMarker())
     * @param string $html The rendered HTML
     */
    function tmApplyReplyMarkers($text, $html)
    {
        if (preg_match('/^\s*\[\[correct\]\]/i', (string) $text)) {
            return '<span class="tm-correct-flag" hidden></span>' . $html;
        }
        return $html;
    }
}

if (!function_exists('formatResponse')) {
    function formatResponse($text)
    {
        $protections = [];
        $counter = 0;

        $rawText = (string) $text;
        // A leading [[correct]] line never reaches the student (it becomes the
        // hidden flag prepended to the HTML at the end).
        $text = tmStripCorrectMarker($rawText);

        // The model must not be able to forge a placeholder (e.g. put XPROTECTX0XPROTECTX in a link
        // URL) and have protected content restored into an attribute.
        $text = str_replace('XPROTECTX', '', $text);

        // IMPORTANT: Protect code blocks FIRST, before LaTeX or inline code
        // This prevents ${variables} in code from being caught by LaTeX $ protection
        // Regex notes:
        //   [ \t]* after language: tolerates trailing spaces Gemini sometimes adds
        //   \r?    before \n:      handles Windows-style CRLF line endings
        $text = preg_replace_callback(
            '/```([\w+\-#.]*)[ \t]*\r?\n([\s\S]*?)```/s',
            function ($matches) use (&$protections, &$counter) {
                $placeholder = 'XPROTECTX' . $counter . 'XPROTECTX';
                $language = $matches[1]; // Language identifier (optional)
                $codeContent = $matches[2]; // The actual code
                $protections[$placeholder] = [
                    'type' => 'codeblock',
                    'language' => $language,
                    'content' => $codeContent
                ];
                $counter++;
                return $placeholder;
            },
            $text
        );

        // Protect inline code (`) - before LaTeX
        $text = preg_replace_callback(
            '/`([^`]+)`/s',
            function ($matches) use (&$protections, &$counter) {
                $placeholder = 'XPROTECTX' . $counter . 'XPROTECTX';
                // Store the inner content of the code block
                $protections[$placeholder] = ['type' => 'code', 'content' => $matches[1]];
                $counter++;
                return $placeholder;
            },
            $text
        );

        // Protect [FETCH_IMAGE:] markers AFTER code protection so markers inside
        // code blocks are already opaque placeholders and won't match here.
        $text = preg_replace_callback(
            '/\[FETCH_IMAGE:\s*([^\]]+)\]/i',
            function ($matches) use (&$protections, &$counter) {
                $placeholder = 'XPROTECTX' . $counter . 'XPROTECTX';
                $protections[$placeholder] = ['type' => 'fetch_image', 'content' => trim($matches[1])];
                $counter++;
                return $placeholder;
            },
            $text
        );

        // Protect LaTeX expressions LAST (after all code is protected).
        // "$5 or **$10**" is money, not a formula: a "$" before a digit is skipped when the
        // next "$" follows a space or stands before a digit (same rule as tmGuardMoney()
        // in tutor_mysql.php), so the Markdown between two prices still works.
        $text = preg_replace_callback(
            '/\$\$([\s\S]*?)\$\$|\\\\\[([\s\S]*?)\\\\\]|\\\\\((.*?)\\\\\)|\$(?!\d[^$]*(?:\s\$|\$\d))([^$]+?)\$/',
            function ($matches) use (&$protections, &$counter) {
                $placeholder = 'XPROTECTX' . $counter . 'XPROTECTX';
                // Store the original content, which includes the delimiters
                $protections[$placeholder] = ['type' => 'latex', 'content' => $matches[0]];
                $counter++;
                return $placeholder;
            },
            $text
        );

        // Process with Parsedown (requires composer vendor; falls back to nl2br if unavailable)
        if (class_exists('Parsedown')) {
            $Parsedown = new Parsedown();
            $Parsedown->setBreaksEnabled(true);
            // Safe mode escapes raw HTML from the model and blocks javascript:/data: link URLs.
            // The result is cached in messages.content_html and set via innerHTML, so it must be inert.
            $Parsedown->setSafeMode(true);
            $html = $Parsedown->text($text);
        } else {
            $html = nl2br(htmlspecialchars($text, ENT_QUOTES, 'UTF-8'));
        }

        // Restore protected content
        foreach ($protections as $placeholder => $protection) {
            if ($protection['type'] === 'latex') {
                // Escape before restoring: Parsedown never saw this text, so "$<img onerror=...>$" would
                // otherwise go out as live HTML. MathJax reads text nodes, so &lt; &gt; &amp; decode back
                // to the real characters (a < b, & in pmatrix) before it typesets. Quotes too, in case
                // the placeholder ended up inside an attribute (e.g. a link URL).
                $html = str_replace($placeholder, htmlspecialchars($protection['content'], ENT_QUOTES, 'UTF-8'), $html);
            } elseif ($protection['type'] === 'codeblock') {
                // Restore code blocks with proper HTML
                // NOTE: class goes on <code>, not <pre>, so hljs/addCopyButtonsToCodeBlocks can read it
                $codeContent = htmlspecialchars($protection['content'], ENT_QUOTES, 'UTF-8');
                $language = !empty($protection['language']) ? ' class="language-' . htmlspecialchars($protection['language']) . '"' : '';
                $codeBlockHtml = '<pre><code' . $language . '>' . $codeContent . '</code></pre>';
                $html = str_replace($placeholder, $codeBlockHtml, $html);
            } elseif ($protection['type'] === 'code') {
                $codeContent = htmlspecialchars($protection['content'], ENT_QUOTES, 'UTF-8');
                $html = str_replace($placeholder, '<code>' . $codeContent . '</code>', $html);
            } elseif ($protection['type'] === 'fetch_image') {
                // Restore as raw marker — resolveImageMarkers() in image_service.php handles the fetch
                // Only < > " are neutralised (not & or '): resolveImageMarkers() escapes the query itself
                // when it builds the <img>, and a marker it can't resolve stays as text, never as markup.
                $safeMarker = strtr($protection['content'], ['<' => '&lt;', '>' => '&gt;', '"' => '&quot;']);
                $html = str_replace($placeholder, '[FETCH_IMAGE: ' . $safeMarker . ']', $html);
            }
        }

        // Final cleanup: remove <p> tags from around display math
        $html = preg_replace('/<p>(\s*)(\$\$.*?\$\$)(\s*)<\/p>/s', '$2', $html);
        $html = preg_replace('/<p>(\s*)(\\\\\[.*?\\\\\])(\s*)<\/p>/s', '$2', $html);
        // Remove <p> wrappers Parsedown adds around block-level <pre> elements
        // (browsers auto-correct <p><pre> but leave dangling empty <p> tags and extra spacing)
        $html = preg_replace('/<p>\s*(<pre[\s>])/s', '$1', $html);
        $html = preg_replace('/(<\/pre>)\s*<\/p>/s', '$1', $html);

        // Keep the right-answer state: a hidden flag on the reply's HTML.
        $html = tmApplyReplyMarkers($rawText, $html);

        return $html;
    }
}
