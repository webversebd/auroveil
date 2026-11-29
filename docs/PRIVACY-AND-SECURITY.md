# Skin Analysis Studio: Privacy and Security

## What stays on the device

* Camera frames and uploaded photos are drawn to an off-screen canvas and summarized. Intermediate frames are cleared right away.
* One scanned frame is kept in page memory only, so the report can show the face map with the marked areas. It is never uploaded, saved to storage or sent anywhere, and it is cleared on Start over, Delete my data, Retake the scan, when the visitor switches to the questions, and when the page is closed or hidden.
* Photos are never sent to Auroveil, Shopify or any server. There are no uploads, no image URLs and no stored files.
* Questionnaire answers and the report live in JavaScript memory on the page. Nothing is written to cookies, localStorage, sessionStorage or the cart. Closing or reloading the page clears them.
* The only network requests the tool makes are: the theme's own assets, the MediaPipe script, WASM and model files (only after a scan starts), and `/cart/add.js` and `/cart.js` when the visitor adds products.

## Camera handling

* The camera starts only after the visitor presses a camera link or "Start face scan". The browser camera permission prompt is the consent step.
* Tracks are stopped when the scan ends, the step changes, the visitor retakes or skips, the tab is hidden, the page is hidden or closed, and when the component is removed.
* Permission errors, missing cameras, cameras in use and insecure pages each show a plain explanation and an alternative (upload or questions).

## Consent and controls

* The welcome screen lists the privacy rules, and the browser asks for permission before the camera starts.
* Every optional question can be skipped, and the photo can be skipped.
* "Retake the scan", "Start over" and "Delete my data" are on the report. Delete clears all answers and results and returns to the first screen.

## What the tool does not do

* No age, gender, ethnicity, identity, skin tone or health condition inference. Photo observations are relative (one region compared with the same face) and limited to shine, surface texture and cheek redness.
* No medical claims. The fixed disclaimer is shown on the first screen, on every question and in the report: "This tool provides general skincare guidance based on your questionnaire and experimental image observations. It is not a medical diagnosis or substitute for professional dermatological advice."
* The tool is for adults. It does not try to detect minors.

## Security

* All dynamic text (product titles, tags, labels) is inserted with `textContent` and DOM APIs. There is no `innerHTML` with store or user data.
* Section JSON is written with Liquid's `json` filter, which escapes HTML-significant characters.
* Product links and images come from Shopify objects.
* No secrets, keys or third-party accounts are involved.
* The three MediaPipe URLs are theme settings. Only trusted staff can change them. Point them to self-hosted files if you want zero third-party requests.
* If a Content Security Policy is added to the store later, allow `cdn.jsdelivr.net` and `storage.googleapis.com` (or self-host), and `wasm-unsafe-eval` for the face detector.
