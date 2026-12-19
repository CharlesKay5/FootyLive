'use strict';

/**
 * Slur filter for chat messages and usernames.
 *
 * Matching is done on whole words (after undoing common letter substitutions), not on
 * raw substrings: the old substring check starred out innocent messages such as
 * "two goals" ("t-WOG-oals") or anything mentioning "jewel".
 */

const BANNED = require('./bannedWords');

const SUBSTITUTIONS = { 3: 'e', 4: 'a', '@': 'a', 5: 's', 7: 't', 8: 'b', 9: 'g', 0: 'o', 2: 'z', $: 's' };

/** Spellings of a word with substitutions undone ("1" may stand for "l" or "i"). */
function variants(word) {
    const base = [...word.toLowerCase()].map(ch => SUBSTITUTIONS[ch] || ch).join('');
    const forms = base.includes('1') ? [base.replace(/1/g, 'i'), base.replace(/1/g, 'l')] : [base];
    return forms.map(f => f.replace(/[^a-z]/g, ''));
}

const bannedPhrases = BANNED.map(entry => entry.toLowerCase().split(/[\s-]+/).filter(Boolean));
const bannedSingle = new Set(bannedPhrases.filter(p => p.length === 1).map(p => p[0]));
const bannedMulti = bannedPhrases.filter(p => p.length > 1).map(p => p.join(''));

function isBannedWord(word) {
    return variants(word).some(v => v && bannedSingle.has(v));
}

/** True when the text contains a banned word, phrase, or a spaced-out banned word. */
function containsProfanity(text) {
    const words = String(text).split(/\s+/).filter(Boolean);
    if (words.some(isBannedWord)) return true;

    // Multi-word phrases ("half caste") and letter-spaced evasion ("f a g"): check every
    // run of up to 4 adjacent words joined together.
    for (let i = 0; i < words.length; i++) {
        let joined = '';
        for (let j = i; j < Math.min(words.length, i + 4); j++) {
            joined += variants(words[j])[0];
            if (j > i && (bannedSingle.has(joined) || bannedMulti.includes(joined))) return true;
        }
    }
    return false;
}

/** Replace banned words with asterisks; if the offence spans words, mask the whole text. */
function maskProfanity(text) {
    const str = String(text);
    if (!containsProfanity(str)) return str;
    const masked = str.split(/(\s+)/).map(part => (isBannedWord(part) ? '*'.repeat(part.length) : part)).join('');
    return containsProfanity(masked) ? '*'.repeat(str.length) : masked;
}

module.exports = { containsProfanity, maskProfanity };
