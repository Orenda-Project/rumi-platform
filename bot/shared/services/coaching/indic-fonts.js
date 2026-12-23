/**
 * Fonts for the Indian scripts on the coaching report and commitment card.
 *
 * Both are HTML drawn by Chromium with their fonts embedded (no network, no
 * system fonts at render time). Lexend and Fraunces have no Indian-script
 * glyphs, so a Hindi report would come out as empty boxes. This embeds the
 * Noto Sans font for the teacher's script (only that one) and gives a font
 * stack with the Latin brand font first, so English terms inside a Hindi
 * sentence keep the brand font and the Hindi letters fall through to Noto.
 */

const fs = require('fs');
const path = require('path');
const { resolveProfile } = require('./reflective-questions/language-profiles');

const FONT_DIR = path.join(__dirname, '..', '..', 'fonts');

// Script (as named in the language profiles) → the Noto Sans family that draws it.
const SCRIPT_FONTS = Object.freeze({
  Devanagari: 'NotoSansDevanagari',
  Bengali: 'NotoSansBengali',
  Telugu: 'NotoSansTelugu',
  Tamil: 'NotoSansTamil',
  Kannada: 'NotoSansKannada',
});

const cache = new Map();
function base64(file) {
  if (!cache.has(file)) {
    let data = '';
    try { data = fs.readFileSync(path.join(FONT_DIR, file)).toString('base64'); } catch { data = ''; }
    cache.set(file, data);
  }
  return cache.get(file);
}

/** The Noto family for a language's script, or null for a script the brand fonts already draw. */
function indicFamilyFor(language) {
  if (!language) return null;
  return SCRIPT_FONTS[resolveProfile(language).script] || null;
}

/** @font-face rules for the language's script (regular + bold); '' when it needs none. */
function indicFontFaces(language) {
  const family = indicFamilyFor(language);
  if (!family) return '';
  return [400, 700].map((weight) => {
    const data = base64(`${family}-${weight === 700 ? 'Bold' : 'Regular'}.ttf`);
    return data ? `@font-face{font-family:'${family}';font-weight:${weight};src:url(data:font/ttf;base64,${data}) format('truetype')}` : '';
  }).join('\n');
}

/** A CSS font-family list: the Latin family first, then the script's Noto font, then the generic. */
function fontStack(language, latinFamily, generic = 'sans-serif') {
  const family = indicFamilyFor(language);
  return [`'${latinFamily}'`, family ? `'${family}'` : null, generic].filter(Boolean).join(',');
}

module.exports = { indicFamilyFor, indicFontFaces, fontStack, SCRIPT_FONTS };
