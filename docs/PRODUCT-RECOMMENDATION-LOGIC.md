# Skin Analysis Studio: Product Recommendation Logic

## 1. Skin type estimate

Points are added to Normal, Dry, Oily, Combination and Sensitive from the answers.

| Source | Points |
| --- | --- |
| Feel after washing | Tight: Dry 3. Comfortable: Normal 3. Oily: Oily 3. Mixed: Combination 3. Irritated: Sensitive 3, Dry 1 |
| Late afternoon look | Shiny all over: Oily 2. T-zone only: Combination 2. Dull or flaky: Dry 2. Even: Normal 2. Blotchy: Sensitive 2 |
| Reaction to products | Often: Sensitive 3. Sometimes: Sensitive 1 |
| Concerns | Oiliness: Oily 1. Dryness: Dry 1. Dehydration: Dry 0.5. Redness: Sensitive 1 |
| Photo (only when usable) | Shine across the face: Oily 1. Shine on forehead and nose only: Combination 1. Little shine plus rough texture: Dry 0.5. Higher cheek redness: Sensitive 0.5 |

* The base type is the highest of Normal, Dry, Oily and Combination. The first answer breaks ties.
* The result is **Sensitive** when the Sensitive score reaches 3. The base type is still kept and used for matching.
* **Confidence label:** High when the top base type leads the second by 4 or more points, Medium for 2 or more, otherwise Low. Sensitive results are capped at Medium. No percentage is shown because none would be meaningful.

### Photo-only estimate (default flow)

When the person scans their face and does not answer the washing and daytime questions, the type comes from the photo observations alone:

| Observation | Result |
| --- | --- |
| Noticeable shine on forehead, nose and cheeks | Oily |
| Noticeable shine on forehead and nose only | Combination |
| Little shine and a rougher surface on the cheeks | Dry |
| Little shine, normal surface | Normal or Dry, leaning Normal |
| Typical shine | Normal |

Confidence is Medium at most (Low when the top two types are close). Sensitive skin is never reported from a photo, only from answers. Cheek redness only adds a note that gentle products are a good idea. A single photo cannot reliably show skin type, so the report says this and offers "Refine my result" (concerns, goal, budget) to improve the match.

## 2. Ingredients to explore

A fixed knowledge table links goals, concerns and skin types to ingredient families with a short plain-language reason. The list is ordered goal, concerns, skin type, capped at eight, and always says what it is based on. It is general education, not a prescription.

## 3. Routine

* **Simple** (goal "simple routine", or no or basic current routine): morning cleanser, moisturizer, sunscreen. Evening cleanser, moisturizer.
* **Standard**: adds a serum morning and evening.
* **Full** (advanced current routine): adds toner, essence and eye care when the store has products for those steps, plus a weekly mask.

Steps without any product in the store are left out (optional steps) or shown as "No matching product in our store yet" (core steps).

## 4. Product scoring

Candidates for a step are the products in that step's collection. Baby and children's products are removed. In-stock products are used when any exist.

| Signal | Points |
| --- | --- |
| Tag names the person's skin type (`dry skin`, `Normal to Oily Skin`, `skin:oily`, and similar) | +3.5 |
| Tag says "all skin type" | +1.5 |
| Tag names a different skin type and not the person's | -2 |
| Sensitive skin and a fragrance free tag | +2 |
| Sensitive skin and "gentle" in the text | +1 |
| Each concern keyword found in title, type, vendor, tags or description (max 3) | +2 |
| Goal keyword found | +1.5 |
| Each recommended ingredient found (max 3) | +1 |
| Scrub or exfoliant for dry or sensitive skin | -2 (other skin types -0.5) |
| Within the per-step budget guide | +1 |
| Above the budget guide | -(price over guide / guide), at most -2 |
| Sold out | -5 |

Ties are broken by lower price, then title. The top product is labelled "Best match" and the rest "Also consider".

**Per-step budget guide** = the chosen budget band maximum divided by the number of routine steps. "No limit" turns it off.

## 5. Explanations

Each recommendation lists only reasons found on the product record, for example `Tagged "Normal to Oily Skin", which fits your combination skin` or `Mentions "niacinamide", related to acne`. When nothing matched, the card says so and asks the person to check the ingredient list. No scores, ratings or efficacy claims are invented.

## 6. Totals

"Best matches total" adds the lowest variant price of each unique best match. It is compared with the selected budget band and phrased as within or above it.

## Tagging convention (optional)

Existing tags work. For finer control add: `skin:dry`, `skin:oily`, `skin:combination`, `skin:normal`, `skin:sensitive`, `Fragrance Free`, and ingredient tags such as `Niacinamide` or `Ceramides`.

## Visible signs from the scan

The scan samples six frames and reports a concern only when it appears in at least half of them. The signs are heuristics on the cheeks and forehead, not a medical detection, and the thresholds are not validated: possible breakouts (share of redder blocks), redness (cheek colour shift), darker spots (share of darker blocks), uneven tone (spread of brightness), excess shine, dry rough areas and visible texture. Up to four of these become the concerns used for product scoring unless the visitor answered the concerns question, which then takes priority. Detecting specific conditions such as acne type, wrinkles or pigmentation reliably needs a trained model or a paid skin analysis API, which this free build does not use.

## Improving accuracy

The free in-browser measurements are heuristics. Open image classifiers for dry, normal and oily skin exist (for example a ViT model on Hugging Face reports about 65% accuracy on its own test set, against 33% by chance), but they are trained on small public datasets, are heavy to run in a phone browser and still make many mistakes. The most reliable free signal is the person's own report, so the report asks for a one-tap confirmation of the skin type. A paid, dermatologist-validated skin analysis API would need a server-side proxy to keep the key private and would send the photo to a third party, which changes the privacy promise on the page.
