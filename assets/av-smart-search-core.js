/**
 * Pure helpers for the Auroveil smart search: understanding a typed request,
 * reading product names out of a label photo, and ranking catalogue results.
 * Nothing here touches the DOM or the network.
 */

const BANGLA_DIGITS = '০১২৩৪৫৬৭৮৯';

const PRODUCT_TYPES = {
  sunscreen: ['sunscreen', 'sunblock', 'sun screen', 'spf', 'সানস্ক্রিন'],
  serum: ['serum', 'ampoule', 'সিরাম'],
  cleanser: ['cleanser', 'face wash', 'facewash', 'cleansing', 'ফেস ওয়াশ', 'ফেসওয়াশ'],
  moisturizer: ['moisturizer', 'moisturiser', 'moisturizing', 'cream', 'lotion', 'ময়েশ্চারাইজার', 'ক্রিম'],
  toner: ['toner', 'mist', 'টোনার'],
  mask: ['mask', 'মাস্ক'],
  exfoliator: ['scrub', 'exfoliator', 'exfoliant', 'peeling', 'peel'],
  eye: ['eye cream', 'eye serum', 'eye gel'],
  lip: ['lip balm', 'lip', 'লিপ'],
  oil: ['face oil', 'oil cleanser'],
};

const SKIN_TYPES = {
  oily: ['oily', 'oil control', 'greasy', 'তৈলাক্ত'],
  dry: ['dry skin', 'dry', 'dehydrated', 'শুষ্ক'],
  combination: ['combination', 'combo'],
  sensitive: ['sensitive', 'sensitivity', 'সংবেদনশীল'],
  normal: ['normal skin', 'normal'],
};

const CONCERNS = {
  acne: ['acne', 'pimple', 'pimples', 'breakout', 'breakouts', 'blemish', 'ব্রণ', 'ব্রন'],
  dark_spots: ['dark spot', 'dark spots', 'pigmentation', 'hyperpigmentation', 'marks', 'দাগ'],
  pores: ['pore', 'pores', 'blackhead', 'blackheads'],
  dullness: ['dull', 'dullness', 'glow', 'brightening', 'brighten', 'radiance'],
  redness: ['redness', 'red skin', 'irritation', 'soothing', 'calming'],
  aging: ['wrinkle', 'wrinkles', 'anti aging', 'anti-aging', 'fine lines', 'firming'],
  hydration: ['hydrating', 'hydration', 'hydrate', 'moisture'],
};

const FILLER = new Set(['for', 'my', 'a', 'an', 'the', 'and', 'with', 'in', 'on', 'of', 'to', 'me', 'i', 'need', 'want', 'best', 'good', 'skin', 'product', 'products', 'please', 'show']);
const LABEL_NOISE = new Set(['ingredients', 'net', 'wt', 'volume', 'made', 'with', 'for', 'and', 'the', 'use', 'apply', 'face', 'skin', 'daily', 'dermatologist', 'tested', 'paraben', 'free', 'fragrance', 'store', 'cool', 'place', 'expiry', 'mfg', 'exp', 'batch']);

export function normalizeText(text) {
  return String(text || '')
    .replace(/[০-৯]/g, (digit) => String(BANGLA_DIGITS.indexOf(digit)))
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function matchGroups(text, groups) {
  const found = [];
  Object.entries(groups).forEach(([key, words]) => {
    const hit = words.find((word) => text.includes(word));
    if (hit) found.push({ key, words });
  });
  return found;
}

function readMaxPrice(text) {
  const patterns = [
    /(?:under|below|less than|within|upto|up to|max|maximum|budget|cheaper than)\s*(?:৳|tk\.?|taka|bdt)?\s*(\d[\d,]*)/,
    /(?:৳|tk\.?|bdt)\s*(\d[\d,]*)\s*(?:er niche|এর নিচে|or less)?/,
    /(\d[\d,]*)\s*(?:tk|taka|bdt|৳|টাকা)?\s*(?:er niche|এর নিচে|er moddhe|এর মধ্যে|or less|and under)/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return Number(match[1].replace(/,/g, ''));
  }
  return null;
}

/**
 * Turns a free-text request such as "sunscreen for oily skin under 1000"
 * into structured intent. Works for English, Bangla and common Banglish words.
 */
export function parseQuery(input) {
  const text = normalizeText(input);
  const types = matchGroups(text, PRODUCT_TYPES);
  const skins = matchGroups(text, SKIN_TYPES);
  const concerns = matchGroups(text, CONCERNS);
  const maxPrice = readMaxPrice(text);

  const known = [...types, ...skins, ...concerns].flatMap((item) => item.words);
  const leftovers = text
    .replace(/(?:৳|tk\.?|taka|bdt)?\s*\d[\d,]*\s*(?:tk|taka|bdt|৳|টাকা)?/g, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 2 && !FILLER.has(word) && !known.some((term) => term.includes(word)))
    .filter((word) => !/^(under|below|less|than|within|upto|max|maximum|budget|cheaper|niche|moddhe|etc)$/.test(word));

  return {
    text,
    types: types.map((item) => item.key),
    skins: skins.map((item) => item.key),
    concerns: concerns.map((item) => item.key),
    maxPrice,
    keywords: leftovers,
    understood: types.length + skins.length + concerns.length > 0 || maxPrice !== null,
    typeTerms: types.map((item) => item.words[0]),
    skinTerms: skins.map((item) => item.words[0]),
    concernTerms: concerns.map((item) => item.words[0]),
  };
}

/** Search phrases to send to the catalogue, most specific first. */
export function buildQueries(intent) {
  const queries = [];
  const add = (value) => {
    if (value && !queries.includes(value)) queries.push(value);
  };
  intent.typeTerms.forEach((type) => {
    intent.skinTerms.forEach((skin) => add(`${type} ${skin}`));
    intent.concernTerms.forEach((concern) => add(`${type} ${concern}`));
    add(type);
  });
  intent.skinTerms.forEach(add);
  intent.concernTerms.forEach(add);
  intent.keywords.slice(0, 3).forEach(add);
  if (queries.length === 0 && intent.text) add(intent.text);
  return queries.slice(0, 5);
}

function productText(product) {
  const tags = Array.isArray(product.tags) ? product.tags.join(' ') : String(product.tags || '');
  return {
    head: normalizeText(`${product.title} ${product.type || product.product_type || ''} ${product.vendor || ''} ${tags}`),
    body: normalizeText(product.description || ''),
  };
}

function withinOneEdit(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else {
      edits += 1;
      if (edits > 1) return false;
      if (a.length > b.length) i += 1;
      else if (a.length < b.length) j += 1;
      else {
        i += 1;
        j += 1;
      }
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** True when the word is in the text, allowing one typo in longer words. */
export function looseIncludes(text, word) {
  if (text.includes(word)) return true;
  if (word.length < 5) return false;
  return text.split(/[^\p{L}\p{N}]+/u).some((candidate) => candidate.length >= 4 && withinOneEdit(candidate, word));
}

const REASON_LABELS = {
  skins: (key) => `${key} skin`,
  types: (key) => key.replace('_', ' '),
  concerns: (key) => key.replace('_', ' '),
};

/**
 * Ranks and filters catalogue products against a parsed request and says
 * which parts of the request each product matched.
 */
export function rankWithReasons(products, intent) {
  const unique = new Map();
  products.forEach((product) => unique.set(product.id ?? product.handle ?? product.url, product));

  const groups = { types: PRODUCT_TYPES, skins: SKIN_TYPES, concerns: CONCERNS };
  const weights = { types: 5, skins: 3, concerns: 2 };

  return [...unique.values()]
    .filter((product) => product.available !== false)
    .filter((product) => intent.maxPrice === null || Number(product.price) <= intent.maxPrice)
    .map((product) => {
      const { head, body } = productText(product);
      let score = 0;
      const reasons = [];
      Object.keys(groups).forEach((kind) => {
        intent[kind].forEach((key) => {
          const words = groups[kind][key];
          if (words.some((word) => head.includes(word))) {
            score += weights[kind];
            reasons.push(REASON_LABELS[kind](key));
          } else if (words.some((word) => body.includes(word))) {
            score += weights[kind] / 2;
            reasons.push(REASON_LABELS[kind](key));
          }
        });
      });
      intent.keywords.forEach((word) => {
        if (looseIncludes(head, word)) score += 2;
        else if (body.includes(word)) score += 0.5;
      });
      return { product, score, reasons };
    })
    .filter((item) => item.score > 0 || !intent.understood)
    .sort((a, b) => b.score - a.score || Number(a.product.price) - Number(b.product.price));
}

export function rankProducts(products, intent) {
  return rankWithReasons(products, intent).map((item) => item.product);
}

/** Pulls likely brand and product words out of text read from a label photo. */
export function labelTokens(text) {
  const lines = String(text || '')
    .split(/\n+/)
    .map((line) => line.replace(/[^\p{L}\p{N}\s'&-]/gu, ' ').replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 2);

  const phrases = lines
    .filter((line) => line.split(' ').length >= 2 && line.length >= 6 && line.length <= 40)
    .map((line) => line.toLowerCase())
    .slice(0, 4);

  const words = [];
  lines.forEach((line) =>
    line.split(' ').forEach((word) => {
      const lower = word.toLowerCase();
      if (/^\p{L}{4,}$/u.test(word) && !LABEL_NOISE.has(lower) && !words.includes(lower)) words.push(lower);
    })
  );
  words.sort((a, b) => b.length - a.length);
  return { phrases, words: words.slice(0, 8) };
}

/** Ranks products by how many label words appear in their name or brand. */
export function rankByLabel(products, tokens) {
  const unique = new Map();
  products.forEach((product) => unique.set(product.id ?? product.handle ?? product.url, product));
  return [...unique.values()]
    .map((product) => {
      const text = normalizeText(`${product.title} ${product.vendor || ''}`);
      const hits = tokens.words.filter((word) => looseIncludes(text, word)).length;
      const phraseHit = tokens.phrases.some((phrase) => text.includes(phrase)) ? 3 : 0;
      return { product, score: hits + phraseHit };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.product);
}

export function formatMoney(amount, format) {
  const value = Number(amount);
  const grouped = (number, decimals) =>
    number.toFixed(decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ',').replace(/\.0+$/, '');
  return String(format || '৳{{amount}}')
    .replace('{{amount_no_decimals}}', grouped(value, 0))
    .replace('{{amount_with_comma_separator}}', grouped(value, 2).replace('.', ','))
    .replace('{{amount}}', grouped(value, 2));
}
