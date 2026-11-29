/**
 * Auroveil skin analysis engine.
 *
 * Pure logic with no DOM access: questionnaire definition, skin type estimate,
 * ingredient guidance, routine builder and product matching. Every result is
 * derived from the person's answers and from tags, titles and descriptions of
 * products that really exist in the store.
 */

export const SKIN_TYPES = ['Normal', 'Dry', 'Oily', 'Combination', 'Sensitive'];

export const DISCLAIMER =
  'This tool provides general skincare guidance based on your questionnaire and experimental image observations. It is not a medical diagnosis or substitute for professional dermatological advice.';

/**
 * Questionnaire. Option ids are stable keys used by the scoring rules below.
 * The budget question is filled in at runtime from the section settings.
 */
export const QUESTIONS = [
  {
    id: 'feel',
    type: 'single',
    required: true,
    title: 'How does your skin feel 30 to 60 minutes after washing, with nothing applied?',
    options: [
      { id: 'tight', label: 'Tight, rough or flaky' },
      { id: 'comfortable', label: 'Comfortable and balanced' },
      { id: 'oily', label: 'Slightly oily or shiny all over' },
      { id: 'mixed', label: 'Tight on the cheeks, oily on the forehead and nose' },
      { id: 'irritated', label: 'Itchy, stinging or red' },
    ],
  },
  {
    id: 'daytime',
    type: 'single',
    required: true,
    title: 'By late afternoon, how does your bare skin usually look?',
    options: [
      { id: 'shiny_all', label: 'Shiny across most of my face' },
      { id: 'shiny_tzone', label: 'Shiny only on the forehead, nose and chin' },
      { id: 'dull_flaky', label: 'Dull, dry patches or flaking' },
      { id: 'even', label: 'Even, neither shiny nor dry' },
      { id: 'blotchy', label: 'Red or blotchy in places' },
    ],
  },
  {
    id: 'concerns',
    type: 'multi',
    required: false,
    max: 4,
    title: 'Which concerns bother you most?',
    hint: 'Choose up to 4, or skip this question.',
    options: [
      { id: 'acne', label: 'Acne and breakouts' },
      { id: 'pores', label: 'Visible pores or blackheads' },
      { id: 'dark_spots', label: 'Dark spots or marks' },
      { id: 'uneven_tone', label: 'Uneven skin tone' },
      { id: 'dullness', label: 'Dullness' },
      { id: 'redness', label: 'Redness' },
      { id: 'fine_lines', label: 'Fine lines' },
      { id: 'dehydration', label: 'Dehydrated, thirsty skin' },
      { id: 'dryness', label: 'Dryness or flaking' },
      { id: 'oiliness', label: 'Excess oil' },
    ],
  },
  {
    id: 'sensitivity',
    type: 'single',
    required: false,
    title: 'How does your skin react to new products?',
    hint: 'You can skip this question.',
    options: [
      { id: 'rarely', label: 'Rarely or never reacts' },
      { id: 'sometimes', label: 'Sometimes stings or turns pink' },
      { id: 'often', label: 'Reacts often, even to gentle products' },
      { id: 'unsure', label: 'I am not sure' },
    ],
  },
  {
    id: 'goal',
    type: 'single',
    required: true,
    title: 'What is your main skin goal right now?',
    options: [
      { id: 'clear', label: 'Clearer skin' },
      { id: 'hydrate', label: 'More hydration' },
      { id: 'glow', label: 'A brighter, more even look' },
      { id: 'oil_control', label: 'Less shine and oil' },
      { id: 'soothe', label: 'Calmer, more comfortable skin' },
      { id: 'anti_aging', label: 'Smoother, firmer-looking skin' },
      { id: 'protect', label: 'Daily sun protection' },
      { id: 'simple', label: 'A simple routine I can keep up' },
    ],
  },
  {
    id: 'routine',
    type: 'single',
    required: false,
    title: 'What does your current routine look like?',
    hint: 'You can skip this question.',
    options: [
      { id: 'none', label: 'I do not have one yet' },
      { id: 'basic', label: 'Cleanser, sometimes a moisturizer' },
      { id: 'regular', label: 'Cleanser, moisturizer and sunscreen' },
      { id: 'advanced', label: 'Four or more steps, including serums' },
    ],
  },
  {
    id: 'budget',
    type: 'single',
    required: false,
    title: 'What budget feels comfortable for a full routine?',
    hint: 'You can skip this question.',
    options: [],
  },
];

const GOAL_LABELS = Object.fromEntries(QUESTIONS.find((q) => q.id === 'goal').options.map((o) => [o.id, o.label]));
const CONCERN_LABELS = Object.fromEntries(QUESTIONS.find((q) => q.id === 'concerns').options.map((o) => [o.id, o.label]));

export function goalLabel(id) {
  return GOAL_LABELS[id] || '';
}

export function concernLabel(id) {
  return CONCERN_LABELS[id] || '';
}

/** Builds the budget question options from the configured bands. */
export function withBudgetOptions(questions, budget) {
  return questions.map((question) => {
    if (question.id !== 'budget') return question;
    return {
      ...question,
      options: [
        { id: 'low', label: `Up to ${budget.lowMaxFormatted}` },
        { id: 'mid', label: `${budget.lowMaxFormatted} to ${budget.midMaxFormatted}` },
        { id: 'high', label: `More than ${budget.midMaxFormatted}` },
        { id: 'any', label: 'No limit, show the best match' },
      ],
    };
  });
}

/* ------------------------------------------------------------------ */
/* Skin type estimate                                                  */
/* ------------------------------------------------------------------ */

const FEEL_SCORES = {
  tight: { Dry: 3 },
  comfortable: { Normal: 3 },
  oily: { Oily: 3 },
  mixed: { Combination: 3 },
  irritated: { Sensitive: 3, Dry: 1 },
};

const DAYTIME_SCORES = {
  shiny_all: { Oily: 2 },
  shiny_tzone: { Combination: 2 },
  dull_flaky: { Dry: 2 },
  even: { Normal: 2 },
  blotchy: { Sensitive: 2 },
};

const SENSITIVITY_SCORES = {
  often: { Sensitive: 3 },
  sometimes: { Sensitive: 1 },
};

const CONCERN_TYPE_SCORES = {
  oiliness: { Oily: 1 },
  dryness: { Dry: 1 },
  dehydration: { Dry: 0.5 },
  redness: { Sensitive: 1 },
};

const BASE_TYPES = ['Normal', 'Dry', 'Oily', 'Combination'];

function addScores(target, scores) {
  if (!scores) return;
  for (const [type, value] of Object.entries(scores)) target[type] += value;
}

/**
 * Estimates the skin type from the answers.
 *
 * Image observations are optional and can shift the result by one point at
 * most, so they never override what the person reported.
 */
export const BLOT_OPTIONS = [
  { id: 'all_over', label: 'Oil on forehead, nose and cheeks' },
  { id: 'forehead_nose', label: 'Oil only on forehead and nose' },
  { id: 'little', label: 'Little or no oil anywhere' },
];

const BLOT_SCORES = {
  all_over: { Oily: 3 },
  forehead_nose: { Combination: 3 },
  little: { Dry: 2, Normal: 1 },
};

export function classifySkin(answers, observations = null) {
  if (!answers.feel && !answers.daytime && !answers.blot && observations && observations.usable) {
    return classifyFromPhoto(observations);
  }
  const scores = Object.fromEntries(SKIN_TYPES.map((type) => [type, 0]));

  addScores(scores, FEEL_SCORES[answers.feel]);
  addScores(scores, DAYTIME_SCORES[answers.daytime]);
  addScores(scores, BLOT_SCORES[answers.blot]);
  addScores(scores, SENSITIVITY_SCORES[answers.sensitivity]);
  for (const concern of answers.concerns || []) addScores(scores, CONCERN_TYPE_SCORES[concern]);

  const imageNotes = [];
  if (observations && observations.usable) {
    const { tZoneShine, cheekShine, texture, redness } = observations;
    if (tZoneShine === 'higher' && cheekShine === 'higher') {
      scores.Oily += 1;
      imageNotes.push('The photo showed shine across the face, which fits oily skin.');
    } else if (tZoneShine === 'higher' && cheekShine !== 'higher') {
      scores.Combination += 1;
      imageNotes.push('The photo showed shine mainly on the forehead and nose, which fits combination skin.');
    } else if (tZoneShine === 'lower' && texture === 'rougher') {
      scores.Dry += 0.5;
      imageNotes.push('The photo showed little shine and a rougher surface, which can fit dry skin.');
    }
    if (redness === 'higher') {
      scores.Sensitive += 0.5;
      imageNotes.push('The photo showed some redness on the cheeks. Lighting strongly affects this reading.');
    }
  }

  const feelBias = FEEL_SCORES[answers.feel] || {};
  const ranked = BASE_TYPES.map((type) => ({ type, score: scores[type] + (feelBias[type] ? 0.01 : 0) })).sort(
    (a, b) => b.score - a.score
  );
  const baseType = ranked[0].score > 0 ? ranked[0].type : 'Normal';
  const margin = ranked[0].score - ranked[1].score;
  const isSensitive = scores.Sensitive >= 3;
  const skinType = isSensitive ? 'Sensitive' : baseType;

  const reasons = [];
  const feelType = Object.keys(FEEL_SCORES[answers.feel] || {})[0];
  const dayType = Object.keys(DAYTIME_SCORES[answers.daytime] || {})[0];
  if (feelType && dayType && feelType === dayType) {
    reasons.push('Your answers about washing and daytime appearance point the same way.');
  } else if (feelType && dayType) {
    reasons.push('Your answers about washing and daytime appearance point in slightly different directions.');
  }
  if (answers.blot) reasons.push('Your blotting paper test was counted, which is more direct than a photo.');
  if (isSensitive) reasons.push('You described reactions or discomfort that suggest sensitive skin.');
  reasons.push(...imageNotes);

  let confidence = margin >= 4 ? 'High' : margin >= 2 ? 'Medium' : 'Low';
  if (isSensitive && confidence === 'High') confidence = 'Medium';

  return {
    skinType,
    baseType,
    isSensitive,
    confidence,
    reasons,
    scores,
    limitations: [
      'This is an estimate from what you told us. It is not a clinical assessment.',
      'Skin changes with season, climate, hormones, stress and the products you use.',
      'Photo observations are experimental and depend heavily on lighting and camera quality.',
    ],
  };
}

/**
 * Estimate from the photo observations alone, used when the person scanned
 * their face and did not answer the washing and daytime questions.
 *
 * A single photo cannot show skin type reliably, so confidence never goes
 * above Medium and the result is labelled as a photo-only estimate. Sensitive
 * skin cannot be judged from a photo and is only reported from answers.
 */
export function classifyFromPhoto(observations) {
  const scores = Object.fromEntries(SKIN_TYPES.map((type) => [type, 0]));
  const { tZoneShine, cheekShine, texture, redness } = observations;
  const reasons = [];

  if (tZoneShine === 'higher' && cheekShine === 'higher') {
    scores.Oily += 3;
    reasons.push('Your photo showed noticeable shine across the face, which fits oily skin.');
  } else if (tZoneShine === 'higher') {
    scores.Combination += 3;
    reasons.push('Your photo showed shine mainly on the forehead and nose, which fits combination skin.');
  } else if (tZoneShine === 'lower' && cheekShine === 'lower') {
    scores.Dry += texture === 'rougher' ? 3 : 1.5;
    scores.Normal += texture === 'rougher' ? 0 : 1.5;
    reasons.push(
      texture === 'rougher'
        ? 'Your photo showed little shine and a rougher surface, which can fit dry skin.'
        : 'Your photo showed little shine, which fits normal or dry skin.'
    );
  } else {
    scores.Normal += 2;
    reasons.push('Your photo showed a typical amount of shine, which fits normal skin.');
  }
  if (texture === 'rougher' && scores.Dry === 0) {
    scores.Dry += 1;
    reasons.push('The cheeks looked slightly rough, so we leaned a little towards dry.');
  }
  if (redness === 'higher') {
    reasons.push('Some redness showed on the cheeks. Lighting affects this a lot, so we suggest gentle products.');
  }

  const ranked = BASE_TYPES.map((type) => ({ type, score: scores[type] })).sort((a, b) => b.score - a.score);
  const baseType = ranked[0].type;
  const margin = ranked[0].score - ranked[1].score;

  return {
    skinType: baseType,
    baseType,
    isSensitive: false,
    confidence: margin >= 2 ? 'Medium' : 'Low',
    reasons,
    scores,
    photoOnly: true,
    limitations: [
      'This estimate comes from your photo only. A photo cannot reliably show skin type, so please treat it as a starting point.',
      'Lighting, camera quality, makeup and filters change the result. Answer a few questions to make it more accurate.',
      'Sensitive skin cannot be judged from a photo.',
    ],
  };
}

/* ------------------------------------------------------------------ */
/* Ingredient guidance and tips                                        */
/* ------------------------------------------------------------------ */

const ING = {
  ceramides: { name: 'Ceramides', keys: ['ceramide'], why: 'Help support the skin barrier and reduce moisture loss.' },
  hyaluronic: {
    name: 'Hyaluronic acid',
    keys: ['hyaluronic', 'hyaluronate'],
    why: 'A lightweight humectant that draws water into the surface of the skin.',
  },
  glycerin: { name: 'Glycerin', keys: ['glycerin', 'glycerine'], why: 'A gentle humectant found in many moisturizers.' },
  squalane: { name: 'Squalane', keys: ['squalane'], why: 'A light emollient that softens without feeling heavy.' },
  niacinamide: {
    name: 'Niacinamide',
    keys: ['niacinamide'],
    why: 'Often used to support the look of pores, uneven tone and oil balance.',
  },
  salicylic: {
    name: 'Salicylic acid (BHA)',
    keys: ['salicylic', 'bha'],
    why: 'An oil-soluble exfoliant often used for clogged pores and breakouts. Start slowly.',
  },
  azelaic: {
    name: 'Azelaic acid',
    keys: ['azelaic'],
    why: 'Commonly used for breakouts, redness and marks.',
  },
  vitaminC: {
    name: 'Vitamin C',
    keys: ['vitamin c', 'ascorb'],
    why: 'An antioxidant often used in the morning for brightness and uneven tone.',
  },
  arbutin: { name: 'Alpha arbutin', keys: ['arbutin'], why: 'Often used to fade the look of dark marks.' },
  gentleAha: {
    name: 'Gentle AHA (lactic or mandelic acid)',
    keys: ['lactic', 'mandelic', 'glycolic', 'aha'],
    why: 'Mild exfoliation that can improve dullness and rough texture.',
  },
  centella: {
    name: 'Centella asiatica',
    keys: ['centella', 'cica', 'madecassoside'],
    why: 'A soothing ingredient commonly used for redness and irritation-prone skin.',
  },
  panthenol: { name: 'Panthenol (vitamin B5)', keys: ['panthenol'], why: 'Soothes and supports comfort and hydration.' },
  allantoin: { name: 'Allantoin', keys: ['allantoin'], why: 'A gentle soothing ingredient.' },
  retinoid: {
    name: 'Retinol or bakuchiol',
    keys: ['retinol', 'retinal', 'bakuchiol'],
    why: 'Used at night for fine lines and texture. Begin two or three nights a week. Ask a professional first if you are pregnant or breastfeeding.',
  },
  peptides: { name: 'Peptides', keys: ['peptide'], why: 'Used in moisturizers and serums for smoother-looking skin.' },
  zinc: { name: 'Zinc PCA', keys: ['zinc'], why: 'Often found in products for oil-prone skin.' },
  spf: {
    name: 'Broad-spectrum SPF 30 or higher',
    keys: ['spf', 'sunscreen', 'broad spectrum'],
    why: 'Daily sun protection is the most important step for tone, marks and lines.',
  },
};

const TYPE_INGREDIENTS = {
  Normal: ['hyaluronic', 'vitaminC', 'spf'],
  Dry: ['ceramides', 'hyaluronic', 'glycerin', 'squalane'],
  Oily: ['niacinamide', 'salicylic', 'zinc'],
  Combination: ['niacinamide', 'hyaluronic', 'salicylic'],
  Sensitive: ['centella', 'panthenol', 'ceramides', 'allantoin'],
};

const CONCERN_INGREDIENTS = {
  acne: ['salicylic', 'niacinamide', 'azelaic'],
  pores: ['salicylic', 'niacinamide'],
  dark_spots: ['vitaminC', 'niacinamide', 'arbutin', 'azelaic'],
  uneven_tone: ['vitaminC', 'niacinamide', 'arbutin'],
  dullness: ['vitaminC', 'gentleAha'],
  redness: ['centella', 'azelaic', 'panthenol'],
  fine_lines: ['retinoid', 'peptides', 'vitaminC'],
  dehydration: ['hyaluronic', 'glycerin', 'panthenol'],
  dryness: ['ceramides', 'squalane'],
  oiliness: ['niacinamide', 'zinc'],
};

const GOAL_INGREDIENTS = {
  clear: ['salicylic', 'niacinamide'],
  hydrate: ['hyaluronic', 'glycerin', 'ceramides'],
  glow: ['vitaminC', 'niacinamide'],
  oil_control: ['niacinamide', 'zinc'],
  soothe: ['centella', 'panthenol'],
  anti_aging: ['retinoid', 'peptides', 'vitaminC'],
  protect: ['spf'],
  simple: [],
};

export function ingredientGuide(profile) {
  const ordered = [];
  const push = (keys, source) => {
    for (const key of keys || []) {
      if (!ordered.some((item) => item.key === key)) ordered.push({ key, source });
    }
  };
  push(GOAL_INGREDIENTS[profile.goal], 'goal');
  for (const concern of profile.concerns || []) push(CONCERN_INGREDIENTS[concern], 'concern');
  push(TYPE_INGREDIENTS[profile.skinType], 'type');
  if (profile.skinType !== 'Sensitive' && !ordered.some((item) => item.key === 'spf')) push(['spf'], 'type');

  const sourceText = { goal: 'your goal', concern: 'your concerns', type: 'your skin type' };
  return ordered.slice(0, 8).map(({ key, source }) => ({
    key,
    name: ING[key].name,
    keywords: ING[key].keys,
    why: ING[key].why,
    basedOn: sourceText[source],
  }));
}

export function buildTips(profile) {
  const tips = [
    'Patch test every new product on a small area for 24 hours before using it on your whole face.',
    'Introduce one new product at a time and wait one to two weeks before adding another.',
    'Apply sunscreen every morning and reapply every two hours when you are outdoors.',
    'Keep exfoliation to once or twice a week at most. Stop if your skin stings or feels tight.',
  ];
  if (profile.skinType === 'Oily' || profile.baseType === 'Oily') {
    tips.push('Do not skip moisturizer. Skin that is missing water can produce even more oil. A gel texture works well.');
  }
  if (profile.skinType === 'Dry' || profile.baseType === 'Dry') {
    tips.push('Apply moisturizer while your skin is still slightly damp to lock in water.');
  }
  if (profile.skinType === 'Combination') {
    tips.push('You can use a lighter texture on the forehead and nose and a richer one on the cheeks.');
  }
  if (profile.isSensitive) {
    tips.push('Choose fragrance-free formulas and avoid layering several active ingredients in the same routine.');
  }
  if ((profile.concerns || []).includes('acne')) {
    tips.push('Avoid picking at breakouts. If acne is painful, scarring or lasts for months, see a dermatologist.');
  }
  tips.push('If you notice persistent redness, a changing mole, or anything that worries you, see a doctor or dermatologist.');
  return tips;
}

/* ------------------------------------------------------------------ */
/* Routine                                                             */
/* ------------------------------------------------------------------ */

export const STEP_LABELS = {
  cleanser: 'Cleanser',
  toner: 'Toner',
  essence: 'Essence',
  serum: 'Serum',
  eye: 'Eye care',
  moisturizer: 'Moisturizer',
  sunscreen: 'Sunscreen',
  mask: 'Face mask',
};

const CORE_STEPS = ['cleanser', 'serum', 'moisturizer', 'sunscreen'];

function routineLevel(profile) {
  if (profile.goal === 'simple' || profile.routine === 'none' || profile.routine === 'basic') return 'simple';
  if (profile.routine === 'advanced') return 'full';
  return 'standard';
}

function stepGuidance(step, profile) {
  const type = profile.skinType;
  const base = profile.baseType;
  switch (step) {
    case 'cleanser':
      if (type === 'Dry' || type === 'Sensitive') return 'Choose a creamy or gel-to-foam, fragrance-free cleanser that does not leave your skin tight.';
      if (type === 'Oily' || type === 'Combination') return 'Choose a gel or light foaming cleanser that rinses clean. Avoid harsh scrubs.';
      return 'Choose a gentle gel or foam cleanser and wash with lukewarm water.';
    case 'toner':
      return 'Pick an alcohol-free, hydrating toner. Pat it in with clean hands.';
    case 'essence':
      return 'A watery essence adds a light layer of hydration before serum.';
    case 'serum':
      if (profile.goal === 'hydrate' || (profile.concerns || []).includes('dehydration')) return 'Look for a hydrating serum with hyaluronic acid or glycerin.';
      if (profile.goal === 'glow' || (profile.concerns || []).some((c) => ['dark_spots', 'uneven_tone', 'dullness'].includes(c))) return 'Look for a brightening serum with vitamin C or niacinamide. Vitamin C works best in the morning.';
      if (profile.goal === 'clear' || (profile.concerns || []).some((c) => ['acne', 'pores'].includes(c))) return 'Look for a serum with niacinamide or salicylic acid, and introduce it slowly.';
      if (profile.goal === 'soothe' || profile.isSensitive) return 'Look for a calming serum with centella, panthenol or ceramides.';
      if (profile.goal === 'anti_aging') return 'Look for peptides or a gentle retinoid. Use retinoids at night only.';
      return 'Choose a serum that matches your main goal.';
    case 'eye':
      return 'Dab a small amount around the orbital bone with your ring finger.';
    case 'moisturizer':
      if (type === 'Dry' || type === 'Sensitive') return 'Choose a richer cream with ceramides or glycerin to support the skin barrier.';
      if (base === 'Oily') return 'Choose a lightweight gel moisturizer that does not feel greasy.';
      if (type === 'Combination') return 'Choose a light gel-cream that suits both oily and dry areas.';
      return 'Choose a light to medium moisturizer that keeps skin comfortable all day.';
    case 'sunscreen':
      return 'Use broad-spectrum SPF 30 or higher. Apply two finger-lengths for the face and neck, and reapply outdoors.';
    case 'mask':
      return 'Use once or twice a week after cleansing, following the product directions.';
    default:
      return '';
  }
}

/**
 * Builds the AM and PM routine as lists of step ids. Optional steps such as
 * toner or mask only appear when the store has products for them.
 */
export function buildRoutine(profile, availableSteps) {
  const level = routineLevel(profile);
  const has = (step) => availableSteps.includes(step);
  const am = ['cleanser'];
  const pm = ['cleanser'];
  const weekly = [];

  if (level === 'full') {
    if (has('toner')) {
      am.push('toner');
      pm.push('toner');
    }
    if (has('essence')) {
      am.push('essence');
      pm.push('essence');
    }
  }
  if (level !== 'simple') {
    am.push('serum');
    pm.push('serum');
  }
  if (level === 'full' && has('eye')) {
    am.push('eye');
    pm.push('eye');
  }
  am.push('moisturizer', 'sunscreen');
  pm.push('moisturizer');
  if (level === 'full' && has('mask')) weekly.push('mask');

  const decorate = (step) => ({ step, label: STEP_LABELS[step], guidance: stepGuidance(step, profile) });
  return { level, am: am.map(decorate), pm: pm.map(decorate), weekly: weekly.map(decorate) };
}

/* ------------------------------------------------------------------ */
/* Product matching                                                    */
/* ------------------------------------------------------------------ */

const TYPE_TAGS = {
  Normal: ['normal skin', 'normal skin type', 'normal to dry skin', 'normal to oily skin'],
  Dry: ['dry skin', 'dry skin type', 'very dry skin', 'extra dry skin', 'normal to dry skin'],
  Oily: ['oily skin', 'oily skin type', 'normal to oily skin', 'oil control', 'acne-prone', 'acne prone', 'oil free', 'oil-free'],
  Combination: ['combination skin', 'combination skin type', 'normal to oily skin', 'oil free', 'oil-free'],
  Sensitive: ['sensitive skin', 'sensitive skin type', 'hypoallergenic'],
};

/** Bare words accepted only with an explicit "skin:" prefix, for example "skin:oily". */
const PREFIXED_TYPE = { normal: 'Normal', dry: 'Dry', oily: 'Oily', combination: 'Combination', sensitive: 'Sensitive' };

const EXCLUDED_KEYWORDS = ['baby', 'babies', 'infant', 'toddler', 'kids', 'children'];

const ALL_TYPE_TAGS = ['all skin type', 'all skin types', 'all skin'];
const FRAGRANCE_FREE_TAGS = ['fragrance free', 'fragrance-free', 'unscented'];

const CONCERN_KEYWORDS = {
  acne: ['acne', 'blemish', 'breakout', 'salicylic'],
  pores: ['pore', 'blackhead', 'salicylic'],
  dark_spots: ['dark spot', 'hyperpigment', 'brightening', 'arbutin'],
  uneven_tone: ['even tone', 'uneven', 'brightening', 'brighten'],
  dullness: ['dullness', 'radiance', 'glow', 'brightening'],
  redness: ['redness', 'soothing', 'calming', 'cica', 'centella'],
  fine_lines: ['fine line', 'wrinkle', 'anti-aging', 'anti aging', 'firming', 'retinol', 'collagen'],
  dehydration: ['dehydrat', 'hydrating', 'hydration', 'hyaluronic'],
  dryness: ['dry skin', 'dryness', 'moisturizing', 'nourishing'],
  oiliness: ['oil control', 'oil-free', 'oil free', 'mattifying', 'oily skin'],
};

const GOAL_KEYWORDS = {
  clear: ['acne', 'blemish', 'clarifying'],
  hydrate: ['hydrating', 'hydration', 'moisturizing'],
  glow: ['brightening', 'radiance', 'glow'],
  oil_control: ['oil control', 'oil-free', 'mattifying'],
  soothe: ['soothing', 'calming', 'gentle'],
  anti_aging: ['anti-aging', 'anti aging', 'firming', 'collagen'],
  protect: ['spf', 'sunscreen', 'broad spectrum'],
  simple: [],
};

function normalizeTag(tag) {
  return String(tag || '')
    .toLowerCase()
    .replace(/^(skin|concern|goal)\s*:\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function productIndex(product) {
  const tags = (product.tags || []).map((raw) => ({
    raw,
    norm: normalizeTag(raw),
    skinPrefixed: /^skin\s*:/i.test(String(raw)),
  }));
  const haystack = [product.title, product.type, product.vendor, ...(product.tags || []), product.description]
    .join(' ')
    .toLowerCase();
  return { tags, haystack };
}

/** Products made for babies or children are never suggested in an adult routine. */
export function isExcluded(product) {
  const text = [product.title, product.type, ...(product.tags || [])].join(' ').toLowerCase();
  return EXCLUDED_KEYWORDS.some((word) => new RegExp(`\\b${word}\\b`).test(text));
}

function includesAny(haystack, keys) {
  return keys.find((key) => haystack.includes(key));
}

function tagMatchesType(tag, type) {
  if (TYPE_TAGS[type].includes(tag.norm)) return true;
  return tag.skinPrefixed && PREFIXED_TYPE[tag.norm] === type;
}

function skinTypeSignal(tags, profile) {
  const direct = tags.find((tag) => tagMatchesType(tag, profile.skinType));
  if (direct) return { match: direct.raw };
  if (profile.isSensitive) {
    const base = tags.find((tag) => tagMatchesType(tag, profile.baseType));
    if (base) return { match: base.raw };
  }
  if (tags.some((tag) => ALL_TYPE_TAGS.includes(tag.norm))) return { all: true };
  const explicit = Object.keys(TYPE_TAGS).some((type) => tags.some((tag) => tagMatchesType(tag, type) && tag.norm !== 'oil free' && tag.norm !== 'oil-free'));
  return explicit ? { mismatch: true } : {};
}

/**
 * Scores one product against the profile. Returns the score and the reasons
 * behind it, each of which refers to something found on the product itself.
 */
export function scoreProduct(product, profile, ingredients, budgetCap) {
  const { tags, haystack } = productIndex(product);
  const reasons = [];
  let score = 0;

  const signal = skinTypeSignal(tags, profile);
  if (signal.match) {
    score += 3.5;
    reasons.push(`Tagged "${signal.match}", which fits your ${profile.isSensitive && !/sensitive/i.test(signal.match) ? profile.baseType.toLowerCase() : profile.skinType.toLowerCase()} skin`);
  } else if (signal.all) {
    score += 1.5;
    reasons.push('Tagged as suitable for all skin types');
  } else if (signal.mismatch) {
    score -= 2;
  }

  if (profile.isSensitive && tags.some((tag) => FRAGRANCE_FREE_TAGS.includes(tag.norm))) {
    score += 2;
    reasons.push('Fragrance free, which suits sensitive skin');
  }

  let concernHits = 0;
  for (const concern of profile.concerns || []) {
    const hit = includesAny(haystack, CONCERN_KEYWORDS[concern] || []);
    if (hit && concernHits < 3) {
      concernHits += 1;
      score += 2;
      reasons.push(`Mentions "${hit}", related to ${concernLabelLower(concern)}`);
    }
  }

  const goalHit = includesAny(haystack, GOAL_KEYWORDS[profile.goal] || []);
  if (goalHit) {
    score += 1.5;
    reasons.push(`Mentions "${goalHit}", which fits your goal`);
  }

  let ingredientHits = 0;
  for (const ingredient of ingredients) {
    const hit = includesAny(haystack, ingredient.keywords);
    if (hit && ingredientHits < 3) {
      ingredientHits += 1;
      score += 1;
      reasons.push(`Lists ${ingredient.name.toLowerCase()} in its title, tags or description`);
    }
  }

  const harsh = /\b(scrub|exfoliat\w*)\b/.test(`${product.title} ${product.type}`.toLowerCase());
  if (harsh && (profile.isSensitive || profile.skinType === 'Dry')) score -= 2;
  else if (harsh) score -= 0.5;
  if (profile.isSensitive && haystack.includes('gentle')) score += 1;

  let budgetNote = '';
  if (budgetCap) {
    if (product.price <= budgetCap) {
      score += 1;
      budgetNote = 'Within your budget guide for this step';
    } else {
      score -= Math.min(2, (product.price - budgetCap) / budgetCap);
      budgetNote = 'Above your budget guide for this step';
    }
  }

  if (!product.available) score -= 5;

  return { score, reasons, budgetNote };
}

function concernLabelLower(concern) {
  return concernLabel(concern).toLowerCase();
}

function uniqueReasons(reasons) {
  return [...new Set(reasons)];
}

/**
 * Chooses products for every routine step.
 *
 * @param {object} input
 * @param {Array} input.steps - [{ step, products: [] }] built from the store catalogue
 * @param {object} input.profile
 * @param {object} input.budget - { low, mid } maximums in minor units plus formatter
 * @param {number} input.perStep
 */
export function recommend({ steps, profile, budget, perStep = 2 }) {
  const byStep = Object.fromEntries(steps.map((entry) => [entry.step, entry.products.filter((product) => !isExcluded(product))]));
  const routine = buildRoutine(profile, Object.keys(byStep).filter((step) => byStep[step].length > 0));
  const ingredients = ingredientGuide(profile);

  const allSteps = [...routine.am, ...routine.pm, ...routine.weekly];
  const uniqueSteps = [...new Set(allSteps.map((entry) => entry.step))];
  const budgetMax = profile.budget === 'low' ? budget.lowMax : profile.budget === 'mid' ? budget.midMax : 0;
  const budgetCap = budgetMax ? Math.round(budgetMax / Math.max(uniqueSteps.length, 1)) : 0;

  const picks = {};
  for (const step of uniqueSteps) {
    const eligible = byStep[step] || [];
    const inStock = eligible.filter((product) => product.available);
    const pool = inStock.length > 0 ? inStock : eligible;
    const scored = pool
      .map((product) => ({ product, ...scoreProduct(product, profile, ingredients, budgetCap) }))
      .sort((a, b) => b.score - a.score || a.product.price - b.product.price || a.product.title.localeCompare(b.product.title));

    picks[step] = scored.slice(0, perStep).map((entry, index) => {
      const reasons = uniqueReasons(entry.reasons);
      const generic = reasons.length === 0;
      return {
        step,
        product: entry.product,
        rank: index === 0 ? 'best' : 'alternative',
        reasons,
        budgetNote: entry.budgetNote,
        explanation: generic
          ? `Available in our ${STEP_LABELS[step].toLowerCase()} range. None of its tags or description matched your answers, so check the ingredient list before buying.`
          : `${reasons.join('. ')}.`,
      };
    });
  }

  const best = uniqueSteps
    .map((step) => (picks[step][0] ? picks[step][0].product : null))
    .filter(Boolean);
  const uniqueBest = [...new Map(best.map((product) => [product.id, product])).values()];
  const total = uniqueBest.reduce((sum, product) => sum + product.price, 0);

  return {
    routine,
    ingredients,
    picks,
    stepsWithoutProducts: uniqueSteps.filter((step) => (byStep[step] || []).length === 0),
    total,
    budgetCap,
  };
}

export function formatMoney(cents, format) {
  const value = Number(cents) / 100;
  const group = (number, separator) => number.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
  const whole = Math.round(value);
  const fixed = value.toFixed(2);
  const pattern = /\{\{\s*(\w+)\s*\}\}/;
  const match = String(format || '{{amount}}').match(pattern);
  const kind = match ? match[1] : 'amount';
  let formatted;
  switch (kind) {
    case 'amount_no_decimals':
      formatted = group(String(whole), ',');
      break;
    case 'amount_with_comma_separator':
      formatted = group(fixed.split('.')[0], '.') + ',' + fixed.split('.')[1];
      break;
    case 'amount_no_decimals_with_comma_separator':
      formatted = group(String(whole), '.');
      break;
    case 'amount_with_apostrophe_separator':
      formatted = group(fixed.split('.')[0], "'") + '.' + fixed.split('.')[1];
      break;
    default:
      formatted = group(fixed.split('.')[0], ',') + '.' + fixed.split('.')[1];
  }
  return String(format || '{{amount}}').replace(pattern, formatted);
}
