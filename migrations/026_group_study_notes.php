<?php
/**
 * Migration 026: notes, how sure, and the lost nudge in group study.
 *
 * - group_session_participants.note: one short key the student picked
 *   ('locked', 'gotit', 'lost', 'cooked', 'brb'); the client owns the labels.
 *   note_at is when they set it: a note only counts for 20 minutes, and
 *   leaving clears both.
 * - group_round_answers.sure: how sure they were as they locked in
 *   (0 guessing, 1 pretty sure, 2 betting lunch, or NULL). Only the person
 *   who answered ever gets it back.
 * - group_sessions.lost_nudged_at: when Q last asked the teacher to rephrase
 *   after someone said they were lost; at most once every 5 minutes.
 *
 * Run once per environment: php migrations/026_group_study_notes.php
 */

// CLI only: these files run schema/maintenance work and must never answer a web request.
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }


require_once __DIR__ . '/../includes/db_mysql.php';

try {
    $pdo = getDbConnection();

    $pdo->exec("
        ALTER TABLE group_session_participants
        ADD COLUMN IF NOT EXISTS note VARCHAR(12) NULL DEFAULT NULL COMMENT 'Picked note key, lives for 20 minutes',
        ADD COLUMN IF NOT EXISTS note_at DATETIME NULL DEFAULT NULL COMMENT 'When the note was set; see migration 026'
    ");

    $pdo->exec("
        ALTER TABLE group_round_answers
        ADD COLUMN IF NOT EXISTS sure TINYINT NULL DEFAULT NULL COMMENT 'How sure they were: 0 guessing, 1 pretty sure, 2 betting lunch'
    ");

    $pdo->exec("
        ALTER TABLE group_sessions
        ADD COLUMN IF NOT EXISTS lost_nudged_at DATETIME NULL DEFAULT NULL COMMENT 'Last lost-nudge from Q; see migration 026'
    ");

    $missing = [];
    foreach ([
        ['group_session_participants', 'note'],
        ['group_session_participants', 'note_at'],
        ['group_round_answers', 'sure'],
        ['group_sessions', 'lost_nudged_at'],
    ] as [$table, $col]) {
        if (!$pdo->query("SHOW COLUMNS FROM {$table} LIKE '{$col}'")->fetch()) $missing[] = "{$table}.{$col}";
    }
    if ($missing) {
        echo "❌ Migration 026 failed: missing " . implode(', ', $missing) . "\n";
        exit(1);
    }
    echo "✅ Migration 026 complete: group study notes, how sure, lost nudge.\n";
} catch (PDOException $e) {
    echo "❌ Migration 026 failed: " . $e->getMessage() . "\n";
    exit(1);
}
