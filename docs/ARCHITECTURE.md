# Skin Analysis Studio: Architecture

## User flow

1. A floating button (bottom left, every page except the analysis page) opens a small menu: scan with camera, upload a photo, or answer questions only.
2. Each option links to `/pages/skin-analysis?start=<camera|upload|quiz>`. The page opens with that mode preselected.
3. On the page: the floating menu opens the page with ?start=camera, which turns the camera on right away. The scan starts by itself once a frontal face is held for about one second, shows a scan line and a percentage, samples six frames and merges them. The result goes straight to a report with the skin type estimate, detected visible signs (redness, shine, texture, uneven tone, darker spots) and products from the store, with no questionnaire.
4. Optional: "Refine my result" asks three quick questions (concerns, goal, budget) and rebuilds the report. People who prefer not to use a photo can choose "Answer questions instead" and answer the full seven questions.

## Files

| File | Role |
| --- | --- |
| `snippets/av-skin-fab.liquid` | Floating button and menu. Native `popover`, no JavaScript. Rendered from `layout/theme.liquid` when `settings.av_skin_fab_enabled` is on and the template is not `page.skin-analysis`. |
| `config/settings_schema.json` (group "AV skin analysis") | Button label, menu texts, page picker, option toggles. |
| `templates/page.skin-analysis.json` | Page template with one `av-skin-analysis` section and five seeded routine steps (face-wash, serum, moisturizer, sunscreen, face-mask collections). |
| `sections/av-skin-analysis.liquid` | Server-rendered heading, accessible shell, and a JSON config block containing the store catalogue for the configured collections. Section settings cover copy, scan options, budget bands, MediaPipe URLs and colors. |
| `assets/av-skin-studio.js` | `<av-skin-studio>` custom element. Views, state, camera, upload, cart. |
| `assets/av-skin-engine.js` | Pure logic with no DOM: questions, skin type estimate, ingredient guide, routine builder, product scoring, money formatting. Imported on page load. |
| `assets/av-skin-vision.js` | Face landmarks, photo quality checks and relative observations. Imported only after the visitor starts a camera or upload scan. |
| `assets/av-skin-studio.css` | Styles for the page. Loaded only on the analysis page. |

## Data flow

```
Section settings + collections  ->  JSON config (Liquid)  ->  <av-skin-studio>
Answers (memory only)           ->  classifySkin()        ->  profile
profile + catalogue             ->  recommend()           ->  routine + picks
picks                           ->  report DOM (textContent only)  ->  /cart/add.js
```

Products are never hard-coded. A routine step is a section block that points to a collection. Only products in that collection can be recommended for that step.

## Performance

* The floating button adds one snippet with inline CSS and no script to every page.
* The studio JavaScript and CSS load on the analysis page only.
* MediaPipe (script, WASM and the face model) is requested only after the visitor opens the camera link, presses "Start face scan" or picks a file. Visitors who answer the questions only never download it.
* Product data is limited to 50 products per routine step and 20 variants per product, with descriptions cut to 400 characters.

## Cart integration

Add to cart posts to `/cart/add.js` with the section ids of any `cart-items-component` so the cart drawer refreshes. When the theme's `@shopify/events` module is available the studio also dispatches `CartLinesUpdateEvent`, the same event the product form uses, so the cart icon and drawer update. If that module cannot be loaded, the item is still added and the status line confirms it.

## Browser support

Needs `popover` for the floating menu (modern browsers; older browsers get a plain link), custom elements, ES modules, `:has()` for styling, and `getUserMedia` over HTTPS for the camera.

## Scan animation and face map

While the camera is on, `drawScanOverlay` in `av-skin-vision.js` draws a face outline, landmark dots, T-zone (dashed) and U-zone outlines and a sweeping scan band on a canvas above the video, in the same cover-fit space. The report shows a face map: the scanned frame with the zone outlines and pulsing markers (oiliness, redness, dryness, possible breakout, darker spot) placed from the per-region measurements. Markers are kept only when they appear in at least half of the six sampled frames. Product cards show the brand (vendor) name from the catalogue.
