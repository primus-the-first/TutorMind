#!/usr/bin/env node
'use strict';
/**
 * Checks every lesson file in data/lessons/ (see
 * DESIGN-IS-2026-12-22/06-spec-lesson-player.md, "The lesson file"). A file
 * with "kind": "curve" is a line to guess (tm-curve.js); without a kind it is a
 * step-by-step lesson (tm-player.js).
 *
 * No dependencies. Exits 1 with readable messages when any lesson is broken;
 * an unchecked lesson is only a warning because it is still served on
 * localhost until a person verifies its facts.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LESSONS_DIR = path.join(ROOT, 'data', 'lessons');
const KEY_RE = /^[a-z0-9-]{3,60}$/;
const ART = ['laptop', 'finder', 'servers', 'site'];

const LIMIT_MESSAGE = 22;
const LIMIT_SAY = 190;
const LIMIT_OPTION = 34;
const LIMIT_NAME = 16;
const LIMIT_SHORT = 10;
const LIMIT_TITLE = 34;
const LIMIT_CURVE_TITLE = 46;
const LIMIT_CURVE_LINE = 130;
const LIMIT_CURVE_RESULT = 90;

const errors = [];
const warnings = [];

function len(value) {
    return Array.from(String(value)).length;
}

function isString(value) {
    return typeof value === 'string';
}

function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim() !== '';
}

function isNumber(value) {
    return typeof value === 'number' && isFinite(value);
}

function fail(file, message) {
    errors.push(file + ': ' + message);
}

function checkLength(file, where, value, limit) {
    if (isString(value) && len(value) > limit) {
        fail(file, where + ' is ' + len(value) + ' characters (limit ' + limit + '): "' + value + '"');
    }
}

function checkStep(file, castIds, links, step, where) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) {
        fail(file, where + ' must be an object');
        return;
    }

    if (!isString(step.say)) {
        fail(file, where + '.say is required');
    } else {
        if (!isNonEmptyString(step.say)) fail(file, where + '.say must not be empty');
        checkLength(file, where + '.say', step.say, LIMIT_SAY);
    }

    if (step.look !== undefined) {
        if (!Array.isArray(step.look)) {
            fail(file, where + '.look must be an array');
        } else {
            step.look.forEach(function (id, i) {
                if (!castIds.has(id)) fail(file, where + '.look[' + i + '] uses unknown id "' + id + '"');
            });
        }
    }

    if (step.send !== undefined) {
        if (!Array.isArray(step.send)) {
            fail(file, where + '.send must be an array');
        } else {
            step.send.forEach(function (msg, i) {
                const at = where + '.send[' + i + ']';
                if (!Array.isArray(msg) || msg.length !== 3) {
                    fail(file, at + ' must be [from, to, text]');
                    return;
                }
                const from = msg[0];
                const to = msg[1];
                const text = msg[2];
                if (!castIds.has(from)) fail(file, at + ' uses unknown from id "' + from + '"');
                if (!castIds.has(to)) fail(file, at + ' uses unknown to id "' + to + '"');
                if (castIds.has(from) && castIds.has(to)) {
                    const linked = links.has(from < to ? from + '|' + to : to + '|' + from);
                    if (!linked) fail(file, at + ' sends between "' + from + '" and "' + to + '" with no link');
                }
                if (!isString(text)) {
                    fail(file, at + ' text is required');
                } else {
                    if (!isNonEmptyString(text)) fail(file, at + ' text must not be empty');
                    checkLength(file, at + ' text', text, LIMIT_MESSAGE);
                }
            });
        }
    }

    if (step.ask !== undefined) {
        checkAsk(file, castIds, step.ask, where + '.ask');
    }
}

function checkAsk(file, castIds, ask, where) {
    if (!ask || typeof ask !== 'object' || Array.isArray(ask)) {
        fail(file, where + ' must be an object');
        return;
    }

    if (!isString(ask.text)) {
        fail(file, where + '.text is required');
    } else {
        if (!isNonEmptyString(ask.text)) fail(file, where + '.text must not be empty');
        checkLength(file, where + '.text', ask.text, LIMIT_SAY);
    }

    const hasTap = ask.tap !== undefined;
    const hasOptions = ask.options !== undefined;
    if (hasTap === hasOptions) {
        fail(file, where + ' must have exactly one of "tap" or "options"');
        return;
    }

    if (hasTap) {
        const tap = ask.tap;
        if (!tap || typeof tap !== 'object' || Array.isArray(tap)) {
            fail(file, where + '.tap must be an object');
            return;
        }
        if (!castIds.has(tap.from)) fail(file, where + '.tap.from uses unknown id "' + tap.from + '"');
        if (!castIds.has(tap.right)) fail(file, where + '.tap.right uses unknown id "' + tap.right + '"');
        if (!tap.wrong || typeof tap.wrong !== 'object' || Array.isArray(tap.wrong)) {
            fail(file, where + '.tap.wrong must be an object');
            return;
        }
        const hasOther = Object.prototype.hasOwnProperty.call(tap.wrong, 'other');
        Object.keys(tap.wrong).forEach(function (id) {
            if (id === 'other') {
                if (!isNonEmptyString(tap.wrong[id])) fail(file, where + '.tap.wrong.other must not be empty');
                return;
            }
            if (!castIds.has(id)) {
                fail(file, where + '.tap.wrong uses unknown id "' + id + '"');
            } else if (id === tap.right) {
                fail(file, where + '.tap.wrong must not give a wrong text for the right id "' + id + '"');
            }
            if (!isNonEmptyString(tap.wrong[id])) fail(file, where + '.tap.wrong["' + id + '"] must not be empty');
        });
        if (!hasOther) {
            castIds.forEach(function (id) {
                if (id === tap.right) return;
                if (!hasOwn(tap.wrong, id) || !isNonEmptyString(tap.wrong[id])) {
                    fail(file, where + '.tap.wrong needs a wrong text for "' + id + '" or an "other" entry');
                }
            });
        }
    } else {
        checkOptions(file, ask.options, where + '.options', 'hint');
    }
}

function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
}

function checkOptions(file, options, where, otherField) {
    if (!Array.isArray(options) || options.length === 0) {
        fail(file, where + ' must be a non-empty array');
        return;
    }
    let rightCount = 0;
    options.forEach(function (opt, i) {
        const at = where + '[' + i + ']';
        if (!opt || typeof opt !== 'object' || Array.isArray(opt)) {
            fail(file, at + ' must be an object');
            return;
        }
        if (!isString(opt.text)) {
            fail(file, at + '.text is required');
        } else {
            if (!isNonEmptyString(opt.text)) fail(file, at + '.text must not be empty');
            checkLength(file, at + '.text', opt.text, LIMIT_OPTION);
        }
        if (opt.right === true) {
            rightCount++;
        } else if (opt.right !== undefined && opt.right !== false) {
            fail(file, at + '.right must be true when present');
        } else if (!isNonEmptyString(opt[otherField])) {
            fail(file, at + ' needs a "' + otherField + '" for a wrong option');
        }
    });
    if (rightCount !== 1) {
        fail(file, where + ' must have exactly one right option (found ' + rightCount + ')');
    }
}

// Points must rise in x and stay inside the axes. Returns true when usable.
function checkPoints(file, where, points, least, data) {
    if (!Array.isArray(points) || points.length < least) {
        fail(file, where + ' must be an array of at least ' + least + ' point(s)');
        return false;
    }
    let ok = true;
    points.forEach(function (p, i) {
        const at = where + '[' + i + ']';
        if (!Array.isArray(p) || !isNumber(p[0]) || !isNumber(p[1]) || p.length > 3 || (p.length === 3 && !isNonEmptyString(p[2]))) {
            fail(file, at + ' must be [x, y] or [x, y, "readout name"]');
            ok = false;
            return;
        }
        if (p[0] < data.x.min || p[0] > data.x.max) fail(file, at + ' x is outside the axis: ' + p[0]);
        if (p[1] < 0 || p[1] > data.y.max) fail(file, at + ' y is outside the axis: ' + p[1]);
        if (i > 0 && Array.isArray(points[i - 1]) && p[0] <= points[i - 1][0]) fail(file, at + ' x must be larger than the point before it');
    });
    return ok;
}

function checkCurve(file, data) {
    ['tutor', 'source', 'sub', 'after'].forEach(function (field) {
        if (data[field] !== undefined && !isNonEmptyString(data[field])) fail(file, '"' + field + '" must be a non-empty string');
    });
    ['sub', 'after', 'note'].forEach(function (field) {
        checkLength(file, '"' + field + '"', data[field], LIMIT_CURVE_LINE);
    });

    const x = data.x || {};
    const y = data.y || {};
    if (!isNumber(x.min) || !isNumber(x.max) || x.max <= x.min) fail(file, 'x needs numbers "min" and "max", with max above min');
    if (!isNonEmptyString(x.label)) fail(file, 'x.label must be a non-empty string');
    if (!isString(x.read) || !x.read.includes('{x}')) fail(file, 'x.read must hold {x}');
    if (!isNumber(y.max) || y.max <= 0) fail(file, 'y.max must be a number above 0');
    if (!isNonEmptyString(y.label)) fail(file, 'y.label must be a non-empty string');
    if (!Number.isInteger(y.decimals) || y.decimals < 0) fail(file, 'y.decimals must be a whole number');
    ['round', 'step'].forEach(function (field) {
        if (!isNumber(y[field]) || y[field] <= 0) fail(file, 'y.' + field + ' must be a number above 0');
    });
    ['before', 'after'].forEach(function (field) {
        if (y[field] !== undefined && !isString(y[field])) fail(file, 'y.' + field + ' must be a string');
    });
    [['x', x, x.min], ['y', y, 0]].forEach(function (axis) {
        const ticks = axis[1].ticks;
        if (!Array.isArray(ticks) || ticks.length < 2 || !ticks.every(isNumber)) {
            fail(file, axis[0] + '.ticks must be at least two numbers');
        } else if (ticks.some(function (t) { return t < axis[2] || t > axis[1].max; })) {
            fail(file, axis[0] + '.ticks must stay inside the axis');
        }
    });
    if (typeof data.dots !== 'boolean') fail(file, '"dots" must be true (measured) or false (worked out)');
    if (!isNumber(x.min) || !isNumber(x.max) || !isNumber(y.max)) return;

    const givenOk = checkPoints(file, 'given', data.given, 1, data);
    const realOk = checkPoints(file, 'real', data.real, 2, data);
    if (!givenOk || !realOk) return;
    const start = data.given[data.given.length - 1];
    const first = data.real[0];
    const last = data.real[data.real.length - 1];
    if (first[0] !== start[0] || first[1] !== start[1]) fail(file, 'real must start at the last given point [' + start[0] + ', ' + start[1] + ']');
    if (last[0] !== x.max) fail(file, 'real must end at x.max (' + x.max + '), it ends at ' + last[0]);

    const inside = function (v) { return isNumber(v) && v >= first[0] && v <= last[0]; };
    if (data.rows !== undefined && (!Array.isArray(data.rows) || data.rows.length < 2 || !data.rows.every(inside))) {
        fail(file, '"rows" must be x values inside the real line');
    }
    const check = data.check;
    if (!check || typeof check !== 'object' || Array.isArray(check)) {
        fail(file, '"check" must be an object');
    } else {
        if (!inside(check.x) || check.x === first[0]) fail(file, 'check.x must be inside the real line, after its start');
        if (!isNumber(check.near) || check.near <= 0) fail(file, 'check.near must be a number above 0');
        if (!isString(check.off) || !check.off.includes('{guess}') || !check.off.includes('{real}')) fail(file, 'check.off must hold {guess} and {real}');
        if (!isString(check.close) || !check.close.includes('{real}')) fail(file, 'check.close must hold {real}');
        checkLength(file, 'check.off', check.off, LIMIT_CURVE_RESULT);
        checkLength(file, 'check.close', check.close, LIMIT_CURVE_RESULT);
    }

    // An axis that stops just above the line's highest point gives the answer away
    const top = Math.max.apply(null, data.real.slice(1).map(function (p) { return p[1]; }));
    if (top > start[1] && top >= y.max * 0.85) {
        warnings.push(file + ': the real line reaches ' + top + ' on an axis that ends at ' + y.max + '; leave more room above it, or the chart hints at the answer');
    }
}

function checkLesson(file, data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        fail(file, 'top level must be a JSON object');
        return;
    }

    if (data.kind !== undefined && data.kind !== 'curve') {
        fail(file, '"kind" must be "curve" or left out (got ' + JSON.stringify(data.kind) + ')');
        return;
    }
    const isCurve = data.kind === 'curve';
    const required = ['key', 'topic', 'checked', 'example', 'title', 'about', 'note'].concat(isCurve
        ? ['tutor', 'source', 'sub', 'after', 'x', 'y', 'given', 'real', 'check']
        : ['cast', 'links', 'steps', 'end']);
    required.forEach(function (field) {
        if (data[field] === undefined) fail(file, 'missing required field "' + field + '"');
    });

    const expectedKey = file.replace(/\.json$/, '');
    if (!isString(data.key)) {
        if (data.key !== undefined) fail(file, '"key" must be a string');
    } else {
        if (data.key !== expectedKey) fail(file, '"key" is "' + data.key + '" but the file name is "' + expectedKey + '"');
        if (!KEY_RE.test(data.key)) fail(file, '"key" must match ' + KEY_RE);
    }
    if (!isString(data.topic)) {
        if (data.topic !== undefined) fail(file, '"topic" must be a string');
    } else if (!isNonEmptyString(data.topic)) {
        fail(file, '"topic" must not be empty');
    }
    if (data.checked !== undefined) {
        if (!isString(data.checked)) {
            fail(file, '"checked" must be a string');
        } else if (data.checked.trim() === '') {
            warnings.push(file + ': unchecked lesson ("checked" is empty); only offered on localhost');
        }
    }
    if (data.title !== undefined) {
        if (!isNonEmptyString(data.title)) {
            fail(file, '"title" must be a non-empty string');
        } else {
            checkLength(file, '"title"', data.title, isCurve ? LIMIT_CURVE_TITLE : LIMIT_TITLE);
        }
    }
    ['about', 'note'].forEach(function (field) {
        if (data[field] !== undefined && !isNonEmptyString(data[field])) {
            fail(file, '"' + field + '" must be a non-empty string');
        }
    });

    if (data.example !== undefined) {
        const ex = data.example;
        if (!ex || typeof ex !== 'object' || Array.isArray(ex)) {
            fail(file, '"example" must be an object');
        } else {
            ['student', 'lead', 'ask'].forEach(function (field) {
                if (!isNonEmptyString(ex[field])) fail(file, '"example.' + field + '" must be a non-empty string');
            });
        }
    }

    if (isCurve) {
        checkCurve(file, data);
        return;
    }

    const castIds = new Set();
    if (data.cast !== undefined) {
        if (!data.cast || typeof data.cast !== 'object' || Array.isArray(data.cast)) {
            fail(file, '"cast" must be an object');
        } else {
            Object.keys(data.cast).forEach(function (id) {
                castIds.add(id);
                const c = data.cast[id];
                const at = 'cast.' + id;
                if (!c || typeof c !== 'object' || Array.isArray(c)) {
                    fail(file, at + ' must be an object');
                    return;
                }
                if (!isNonEmptyString(c.name)) {
                    fail(file, at + '.name must be a non-empty string');
                } else {
                    checkLength(file, at + '.name', c.name, LIMIT_NAME);
                }
                if (!Array.isArray(c.short) || c.short.length < 1 || c.short.length > 2) {
                    fail(file, at + '.short must be an array of one or two lines');
                } else {
                    c.short.forEach(function (line, i) {
                        if (!isNonEmptyString(line)) {
                            fail(file, at + '.short[' + i + '] must be a non-empty string');
                        } else {
                            checkLength(file, at + '.short[' + i + ']', line, LIMIT_SHORT);
                        }
                    });
                }
                if (!ART.includes(c.art)) {
                    fail(file, at + '.art must be one of ' + ART.join(', ') + ' (got ' + JSON.stringify(c.art) + ')');
                }
                if (c.art === 'servers') {
                    if (!Number.isInteger(c.size) || c.size < 1) {
                        fail(file, at + '.size must be a positive integer for servers');
                    }
                } else if (c.size !== undefined) {
                    fail(file, at + '.size is only allowed for servers');
                }
                if (!c.at || typeof c.at !== 'object' || Array.isArray(c.at)) {
                    fail(file, at + '.at must be an object with wide and phone positions');
                } else {
                    ['wide', 'phone'].forEach(function (view) {
                        const pos = c.at[view];
                        if (!Array.isArray(pos) || pos.length !== 2 || !isNumber(pos[0]) || !isNumber(pos[1])) {
                            fail(file, at + '.at.' + view + ' must be [x, y]');
                        } else {
                            if (pos[0] < 0.05 || pos[0] > 0.95 || pos[1] < 0.05 || pos[1] > 0.95) {
                                fail(file, at + '.at.' + view + ' must be within 0.05 and 0.95 (got [' + pos[0] + ', ' + pos[1] + '])');
                            }
                        }
                    });
                }
                if (c.sub !== undefined) {
                    if (!Array.isArray(c.sub)) {
                        fail(file, at + '.sub must be an array of [fromStep, text]');
                    } else {
                        let prev = -1;
                        c.sub.forEach(function (entry, i) {
                            const subAt = at + '.sub[' + i + ']';
                            if (!Array.isArray(entry) || entry.length !== 2 || !Number.isInteger(entry[0]) || entry[0] < 0 || !isString(entry[1])) {
                                fail(file, subAt + ' must be [fromStep, text] with a non-negative whole step');
                                return;
                            }
                            if (entry[0] <= prev) {
                                fail(file, subAt + ' fromStep must ascend (got ' + entry[0] + ' after ' + prev + ')');
                            }
                            prev = entry[0];
                        });
                    }
                }
            });
        }
    }

    const links = new Set();
    if (data.links !== undefined) {
        if (!Array.isArray(data.links)) {
            fail(file, '"links" must be an array of [from, to] pairs');
        } else {
            data.links.forEach(function (pair, i) {
                const at = 'links[' + i + ']';
                if (!Array.isArray(pair) || pair.length !== 2) {
                    fail(file, at + ' must be [from, to]');
                    return;
                }
                if (!castIds.has(pair[0])) fail(file, at + ' uses unknown id "' + pair[0] + '"');
                if (!castIds.has(pair[1])) fail(file, at + ' uses unknown id "' + pair[1] + '"');
                if (castIds.has(pair[0]) && castIds.has(pair[1])) {
                    links.add(pair[0] < pair[1] ? pair[0] + '|' + pair[1] : pair[1] + '|' + pair[0]);
                }
            });
        }
    }

    if (data.steps !== undefined) {
        if (!Array.isArray(data.steps) || data.steps.length === 0) {
            fail(file, '"steps" must be a non-empty array');
        } else {
            data.steps.forEach(function (step, i) {
                checkStep(file, castIds, links, step, 'steps[' + i + ']');
            });
        }
    }

    if (data.end !== undefined) {
        const end = data.end;
        if (!end || typeof end !== 'object' || Array.isArray(end)) {
            fail(file, '"end" must be an object');
        } else {
            if (!isString(end.text)) {
                fail(file, 'end.text is required');
            } else {
                if (!isNonEmptyString(end.text)) fail(file, 'end.text must not be empty');
                checkLength(file, 'end.text', end.text, LIMIT_SAY);
            }
            checkOptions(file, end.options, 'end.options', 'say');
            if (!isNonEmptyString(end.label)) fail(file, 'end.label must be a non-empty string');
            if (!isNonEmptyString(end.divider)) fail(file, 'end.divider must be a non-empty string');
            if (end.step === undefined) {
                fail(file, 'end.step is required');
            } else {
                checkStep(file, castIds, links, end.step, 'end.step');
            }
        }
    }
}

function main() {
    if (!fs.existsSync(LESSONS_DIR) || !fs.statSync(LESSONS_DIR).isDirectory()) {
        console.error('Lesson check failed: folder not found: ' + LESSONS_DIR);
        process.exit(1);
    }

    const files = fs.readdirSync(LESSONS_DIR).filter(function (name) {
        return name.endsWith('.json');
    }).sort();

    if (files.length === 0) {
        console.error('Lesson check failed: no .json files in ' + LESSONS_DIR);
        process.exit(1);
    }

    files.forEach(function (file) {
        const full = path.join(LESSONS_DIR, file);
        const base = file.replace(/\.json$/, '');
        if (!KEY_RE.test(base)) {
            fail(file, 'file name must match ' + KEY_RE);
        }
        let data;
        try {
            data = JSON.parse(fs.readFileSync(full, 'utf8'));
        } catch (err) {
            fail(file, 'could not parse JSON: ' + err.message);
            return;
        }
        checkLesson(file, data);
    });

    warnings.forEach(function (w) {
        console.warn('warning: ' + w);
    });
    if (errors.length > 0) {
        errors.forEach(function (e) {
            console.error('error: ' + e);
        });
        console.error('Lesson check failed: ' + errors.length + ' error(s) in ' + files.length + ' file(s).');
        process.exit(1);
    }
    console.log('Lesson check passed: ' + files.length + ' file(s), ' + warnings.length + ' warning(s).');
}

main();
