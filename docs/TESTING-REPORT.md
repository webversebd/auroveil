# Skin Analysis Studio: Testing Report

Date: 2026-11-29. Tests ran in the build environment, not in a live browser.

## Automated checks (passed)

| Suite | Result |
| --- | --- |
| Engine logic against a fixture built from the real Auroveil catalogue (face wash, moisturizer, sunscreen, serum, face mask), including photo-only estimates | 35 of 35 passed |
| UI flow in jsdom, questions path: 7 questions, optional skip, max 4 concerns, configured budget labels, loading, report, product cards, add to cart request, add best matches, delete my data | 31 of 31 passed |
| UI flow in jsdom, scan path (vision module mocked): upload, straight to report with no questionnaire, photo-based skin type, products, Refine with 3 questions | 12 of 12 passed |
| Photo analysis with synthetic frames: no face, two faces, small face, turned head, too dark, blurry, valid face, output contains no identity fields | 9 of 9 passed |
| Section Liquid rendered with mock blocks: JSON config parses, products and variants present | Passed |
| Shopify Theme Check on the whole theme | No offenses in new or changed files. 9 older offenses in other files were already present |
| JavaScript syntax check of all three modules | Passed |
| No "Endless Beauty", no Bangla text in new files | Passed |

What the engine tests cover: classification for each skin type, conflicting answers lowering confidence, image observations not overriding answers, baby products excluded, sold-out products skipped, dry/oily/sensitive matching, serum choice by concern, explanations only citing text present on the product, simple and advanced routines, missing steps not invented, budget lowering the total, ingredient guide cap, exact disclaimer text and money formats.

## Not tested here (do this after deployment)

The build environment cannot reach the MediaPipe CDN, has no camera and no real browser. Please check on real devices:

1. Floating button: visible on home, collection, product and cart pages; not on the analysis page; does not overlap the WhatsApp button or the mobile bottom bar; menu opens, closes with Escape and outside tap.
2. Camera scan on Chrome (Android), Safari (iPhone) and desktop Chrome: permission prompt, live hint text, automatic scan with percentage and scan line, camera light turns off after the scan and after Back or Skip.
3. Permission denied path shows the message and lets you continue.
4. Upload scan with a good photo, a dark photo, a photo with two faces and a photo without a face.
5. Questions only path end to end, in a slow network (throttled) and with the model URL blocked.
6. Add to cart for a single variant, a multi-variant product and "Add best matches": cart drawer and cart count update.
7. Keyboard only run through the whole flow, and a screen reader pass on the questions and report.
8. Theme editor: section loads, blocks add and reorder, settings change the page.
9. Page speed: homepage and product page should show no new scripts, only the floating button snippet.

## Known gaps

* Face region positions use landmark-based boxes, and thresholds for shine, texture and redness are heuristic. Expect uneven results across cameras and lighting. This is why the weight is kept so low.
* The real catalogue has few products for some steps (serum 3, face mask 1, sunscreen 4, toner 0), so alternatives per step are limited.

Latest run: engine 35, UI 30, upload flow 14, camera scan flow 8 (auto start, percentage, face map markers, brand on cards), vision 11. The overlay drawing and real landmark positions were not checked in a real browser.
