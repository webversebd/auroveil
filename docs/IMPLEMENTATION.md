# Skin Analysis Studio: Implementation and Deployment

## What was built

A floating "Skin analysis" button that leads to a skin analysis page. The visitor scans their face with the camera, the scan is analyzed on the device, and the report with a skin type estimate, a face map of the signs found and products from the Auroveil catalogue appears straight away. Three optional questions refine the result.

All of it is free to run. There are no paid AI APIs, servers or databases.

## Free dependencies

* MediaPipe Tasks Vision (Apache 2.0): `vision_bundle.mjs` and WASM from jsDelivr, face model from Google Cloud Storage. Loaded only after a scan is started. The three URLs are section settings, so they can be pointed at self-hosted copies.
* Everything else is plain Liquid, CSS and JavaScript in the theme.

## Deploy

Work was done on the GitHub-connected theme (`auroveil/main`, synced from the `main` branch of `webversebd/auroveil`). Two unpublished backup themes exist: a copy of the live theme and a copy of `auroveil/main` made before this work.

1. Pushing to `main` updates the `auroveil/main` theme. The live theme is not touched.
2. Preview `auroveil/main` from Online Store > Themes > Customize.
3. Publish only after the checks below pass.

## Manual admin steps

1. **Create the page.** Online Store > Pages > Add page. Title "Skin Analysis", handle `skin-analysis`, theme template `page.skin-analysis`, visible. Leave the content empty.
2. **Select the page** in Theme settings > AV skin analysis > "Skin analysis page". If left empty the button links to `/pages/skin-analysis`.
3. **Check the routine step collections** in the page's section (Customize > Skin Analysis page). Defaults are Face Wash, Serum, Moisturizer, Sunscreen and Face Mask. Add steps for Toner, Essence or Eye care when those collections have products.
4. **Set budget bands** in the section: "Low budget up to" and "Medium budget up to" (default 1500 and 3500 in store currency).
5. **Tag products** for better recommendations (see PRODUCT-RECOMMENDATION-LOGIC.md). Existing tags such as `dry skin`, `oily skin`, `all skin type`, `Normal to Oily Skin`, `Sensitive Skin` and `Fragrance Free` already work.
6. **Test on a phone and a desktop over HTTPS** (see TESTING-REPORT.md for the manual checklist).

## Theme editor settings

* Theme settings > AV skin analysis: show or hide the button, page, labels, menu options.
* Page section: heading, introduction, start label, MediaPipe URLs, budget bands, products per step, price and cart options, colors, radius, padding, routine step blocks.

The questionnaire wording and the fixed disclaimer live in `assets/av-skin-engine.js` and are intentionally not editable in the theme editor.

## Known limitations

* **Photo observations are experimental.** Shine, texture and redness are rough relative measurements. They depend on lighting, camera quality and filters, use heuristic thresholds that have not been validated clinically, and carry very low weight (at most one point in the skin type score).
* **The estimate is not a diagnosis.** It uses two required questions plus optional ones. Confidence is a label (Low, Medium, High) based on how consistent the answers are.
* **Product matching depends on product data.** Products without skin type tags or descriptive text fall back to a generic suggestion that says so. Better tags give better results.
* **Mixed collections.** If a collection contains products that do not belong to its step (a moisturizer in the sunscreen collection), they can be recommended for that step. Baby and children's products are excluded automatically.
* **Camera needs HTTPS** and a browser permission. There is no upload or questions-only fallback, so visitors without a working camera cannot use the scan.
* **First scan downloads the face model** (a few megabytes) from a CDN. Offline visitors can still use the questions.
* **Not tested in a real browser or against the real CDN from the build environment.** The scan path must be checked on a device after deployment.
* **Questionnaire copy is in English only.**
* The tool does not check age. The welcome screen states the privacy rules and the browser asks for camera permission.
