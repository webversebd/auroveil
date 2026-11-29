/**
 * Auroveil Skin Analysis Studio.
 *
 * <av-skin-studio> renders the face scan flow: a live camera scan with an
 * animated overlay, a report with the skin type estimate, a face map of the
 * signs found and products from the store catalogue, plus three optional
 * questions to refine the result. Nothing is uploaded or stored: results live
 * in memory on this page and the scanned frame is cleared when the visitor
 * starts over, retakes the scan or leaves.
 */

const DETECT_INTERVAL_MS = 200;
const SCAN_SAMPLES = 5;
const READY_TICKS = 2;
const COMPLETE_PAUSE_MS = 500;
const EASE_STEP = 3;
const SVG_NS = 'http://www.w3.org/2000/svg';
const SIGN_LABELS = {
  oiliness: 'Oiliness',
  redness: 'Redness',
  dryness: 'Dryness',
  acne: 'Possible breakout',
  dark_spots: 'Darker spot',
};
const SIGN_HINTS = {
  oiliness: 'Shine that suggests excess oil.',
  redness: 'Skin that looks redder than the area around it.',
  dryness: 'Matte, rough-looking skin.',
  acne: 'A small red spot.',
  dark_spots: 'A spot darker than the skin around it.',
};
const LEVEL_LABELS = { 1: 'Mild', 2: 'Moderate', 3: 'Strong' };
const REGION_LABELS = { forehead: 'Forehead', nose: 'Nose', leftCheek: 'Right cheek', rightCheek: 'Left cheek', chin: 'Chin' };
const TYPE_ANSWERS = {
  Oily: { feel: 'oily', daytime: 'shiny_all' },
  Combination: { feel: 'mixed', daytime: 'shiny_tzone' },
  Dry: { feel: 'tight', daytime: 'dull_flaky' },
  Normal: { feel: 'comfortable', daytime: 'even' },
};
const BAND_LEVEL = { lower: 0, smoother: 0, typical: 1, higher: 2, rougher: 2 };
const REFINE_IDS = ['concerns', 'goal', 'budget'];

function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') element.className = value;
    else if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (value === true) element.setAttribute(key, '');
    else element.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return element;
}

class AvSkinStudio extends HTMLElement {
  #abort = new AbortController();
  #config = null;
  #engine = null;
  #vision = null;
  #questions = [];
  #state = null;
  #stream = null;
  #landmarker = null;
  #detectTimer = 0;
  #liveIssues = [];
  #readyTicks = 0;
  #tick = 0;
  #landmarks = null;
  #snapshot = null;
  #overlayFrame = 0;
  #samples = [];
  #scanning = false;
  #easeTimer = 0;
  #shown = 0;
  #target = 0;
  #refs = {};

  get #activeQuestions() {
    return this.#questions.filter((question) => REFINE_IDS.includes(question.id));
  }

  async connectedCallback() {
    const configNode = this.querySelector('script[data-config]');
    if (!configNode || this.#config) return;
    this.#config = JSON.parse(configNode.textContent);
    this.#config.steps = this.#mergeSteps(this.#config.steps);
    this.#refs.stage = this.querySelector('[data-stage]');
    this.#refs.live = this.querySelector('[data-live]');

    this.#state = this.#initialState();
    const startCamera = new URLSearchParams(window.location.search).get('start') === 'camera';

    const { signal } = this.#abort;
    window.addEventListener('pagehide', () => {
      this.#releaseDevices();
      this.#discardSnapshot();
    }, { signal });
    document.addEventListener('visibilitychange', () => document.hidden && this.#handleHidden(), { signal });

    try {
      this.#engine = await import(this.#config.engineSrc);
      this.#questions = this.#engine.withBudgetOptions(this.#engine.QUESTIONS, this.#config.budget);
    } catch (error) {
      this.#renderFatal();
      return;
    }
    if (startCamera) this.#state.view = 'photo';
    this.#render();
    if (startCamera) this.#startCamera();
  }

  disconnectedCallback() {
    this.#abort.abort();
    this.#releaseDevices();
    this.#discardSnapshot();
  }

  /** Combines blocks that use the same step and removes duplicate products. */
  #mergeSteps(steps) {
    const merged = new Map();
    for (const entry of steps) {
      const bucket = merged.get(entry.step) || new Map();
      for (const product of entry.products) bucket.set(product.id, product);
      merged.set(entry.step, bucket);
    }
    return [...merged].map(([step, products]) => ({ step, products: [...products.values()] }));
  }

  #initialState() {
    return {
      view: 'welcome',
      qIndex: 0,
      answers: { concerns: [] },
      photo: { status: 'idle', issues: [], message: '' },
      observations: null,
      report: null,
      refined: false,
    };
  }

  /* ---------------------------------------------------------------- */
  /* Rendering helpers                                                  */
  /* ---------------------------------------------------------------- */

  #announce(message) {
    if (this.#refs.live) this.#refs.live.textContent = message;
  }

  #mount(view, focusSelector = '[data-focus]') {
    this.#refs.stage.replaceChildren(view);
    const target = view.querySelector(focusSelector);
    if (target) {
      target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: false });
    }
  }

  #render() {
    const { view } = this.#state;
    if (view !== 'photo') this.#releaseDevices();
    const views = {
      welcome: () => this.#viewWelcome(),
      photo: () => this.#viewPhoto(),
      quiz: () => this.#viewQuestion(),
      loading: () => this.#viewLoading(),
      report: () => this.#viewReport(),
    };
    this.#mount(views[view]());
  }

  #renderFatal() {
    this.#refs.stage.replaceChildren(
      h(
        'div',
        { class: 'av-skin__panel', role: 'alert' },
        h('p', {}, 'The skin analysis could not start. Please refresh the page and try again.')
      )
    );
  }

  #progress() {
    const total = this.#activeQuestions.length;
    const current = this.#state.qIndex + 1;
    return h(
      'div',
      { class: 'av-skin__progress' },
      h('p', { class: 'av-skin__progress-label' }, `Question ${current} of ${total}`),
      h(
        'div',
        {
          class: 'av-skin__bar',
          role: 'progressbar',
          'aria-valuemin': '0',
          'aria-valuemax': String(total),
          'aria-valuenow': String(current),
          'aria-label': 'Progress',
        },
        h('span', { class: 'av-skin__bar-fill', style: `width:${(current / total) * 100}%` })
      )
    );
  }

  #disclaimer() {
    return h('p', { class: 'av-skin__disclaimer' }, this.#engine.DISCLAIMER);
  }

  /* ---------------------------------------------------------------- */
  /* Welcome                                                            */
  /* ---------------------------------------------------------------- */

  #viewWelcome() {
    const start = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--primary', 'data-start': '' }, 'Start face scan');
    start.addEventListener('click', () => {
      this.#state.qIndex = 0;
      this.#state.view = 'photo';
      this.#state.photo = { status: 'idle', issues: [], message: '' };
      this.#render();
      this.#startCamera();
    });

    return h(
      'div',
      { class: 'av-skin__panel' },
      h('h2', { class: 'av-skin__title', 'data-focus': '' }, 'Scan your face, get your routine'),
      h('p', { class: 'av-skin__lede' }, 'We scan your face with your camera on this device, estimate your skin type and suggest products from our store. It takes under a minute.'),
      h(
        'ul',
        { class: 'av-skin__privacy' },
        h('li', {}, 'Your camera feed never leaves your device. Nothing is uploaded or stored.'),
        h('li', {}, 'The camera switches off as soon as the scan ends or you leave this step.'),
        h('li', {}, 'We do not estimate age, gender, ethnicity, identity or health conditions.')
      ),
      h('div', { class: 'av-skin__actions' }, start),
      this.#disclaimer()
    );
  }

  /* ---------------------------------------------------------------- */
  /* Photo step                                                         */
  /* ---------------------------------------------------------------- */

  #viewPhoto() {
    const { photo } = this.#state;
    const body = h('div', { class: 'av-skin__panel' });
    body.append(h('h2', { class: 'av-skin__title', 'data-focus': '' }, 'Face scan'));

    const back = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--ghost' }, 'Back');
    back.addEventListener('click', () => {
      this.#state.view = 'welcome';
      this.#render();
    });

    if (photo.status === 'loading') {
      body.append(
        h('p', { class: 'av-skin__status', role: 'status' }, h('span', { class: 'av-skin__spinner', 'aria-hidden': 'true' }), 'Starting the camera and loading the on-device face detector…')
      );
      return body;
    }

    if (photo.status === 'live') {
      this.#refs.video = h('video', { class: 'av-skin__video', playsinline: true, muted: true, autoplay: true, 'aria-label': 'Camera preview' });
      this.#refs.video.srcObject = this.#stream;
      this.#refs.hint = h('p', { class: 'av-skin__hint', role: 'status' }, 'Looking for your face…');
      this.#refs.percent = h('span', { class: 'av-skin__percent', 'aria-hidden': 'true' }, '0%');
      this.#refs.overlay = h('canvas', { class: 'av-skin__overlay', 'aria-hidden': 'true' });
      this.#refs.wrap = h(
        'div',
        { class: 'av-skin__video-wrap' },
        this.#refs.video,
        this.#refs.overlay,
        this.#refs.hint,
        this.#refs.percent
      );
      body.append(
        this.#refs.wrap,
        h('p', { class: 'av-skin__muted av-skin__scan-note' }, 'Face the camera in even light, without filters or heavy makeup. The scan starts by itself.'),
        h('div', { class: 'av-skin__actions' }, back)
      );
      return body;
    }

    if (photo.status === 'error') {
      const retry = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--secondary' }, 'Try again');
      retry.addEventListener('click', () => this.#resetPhoto());
      const issues = photo.issues.map((code) => this.#vision?.ISSUE_MESSAGES[code]).filter(Boolean);
      body.append(
        h(
          'div',
          { class: 'av-skin__error', role: 'alert' },
          h('p', {}, photo.message || 'The photo could not be used.'),
          issues.length ? h('ul', {}, issues.map((text) => h('li', {}, text))) : null
        ),
        h('div', { class: 'av-skin__actions' }, back, retry)
      );
      return body;
    }

    const start = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--primary' }, 'Start face scan');
    start.addEventListener('click', () => this.#startCamera());
    body.append(
      h('p', { class: 'av-skin__lede' }, 'Your browser will ask for camera access. The video stays on this device and the camera switches off when the scan ends or you leave.'),
      h('div', { class: 'av-skin__actions' }, back, start)
    );
    return body;
  }

  #resetPhoto() {
    this.#releaseDevices();
    this.#discardSnapshot();
    this.#state.photo = { status: 'idle', issues: [], message: '' };
    this.#state.observations = null;
    this.#render();
    this.#startCamera();
  }

  async #loadVision() {
    if (!this.#vision) this.#vision = await import(this.#config.visionSrc);
    return this.#vision;
  }

  async #createLandmarker() {
    const vision = await this.#loadVision();
    return vision.loadLandmarker({
      bundleUrl: this.#config.mediapipe.bundle,
      wasmUrl: this.#config.mediapipe.wasm,
      modelUrl: this.#config.mediapipe.model,
    });
  }

  #failPhoto(error) {
    this.#releaseDevices();
    const name = error && error.name;
    let message = 'Something went wrong while preparing the scan. Please try again.';
    if (name === 'NotAllowedError' || name === 'SecurityError') message = 'Camera access was blocked. Allow the camera for this site in your browser settings and try again.';
    else if (name === 'NotFoundError' || name === 'OverconstrainedError') message = 'No camera was found on this device. Open this page on a phone or a computer with a camera.';
    else if (name === 'NotReadableError') message = 'The camera is in use by another app. Close it and try again.';
    else if (name === 'Insecure') message = 'The camera needs a secure (HTTPS) connection, which is not available here.';
    else if (name === 'LoadError') message = 'The on-device face detector could not be loaded. Check your connection and try again.';
    this.#state.photo = { status: 'error', issues: [], message };
    this.#render();
  }

  async #startCamera() {
    this.#state.photo = { status: 'loading', issues: [], message: '' };
    this.#render();
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        const insecure = new Error('Insecure');
        insecure.name = 'Insecure';
        throw insecure;
      }
      this.#stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 960 } },
        audio: false,
      });
      try {
        this.#landmarker = await this.#createLandmarker();
      } catch (loadError) {
        loadError.name = 'LoadError';
        throw loadError;
      }
      this.#state.photo = { status: 'live', issues: [], message: '' };
      this.#render();
      await this.#refs.video.play().catch(() => {});
      this.#overlayFrame = window.requestAnimationFrame(() => this.#drawOverlay());
      this.#detectTimer = window.setInterval(() => this.#detectLive(), DETECT_INTERVAL_MS);
    } catch (error) {
      this.#failPhoto(error);
    }
  }

  #detectLive() {
    const video = this.#refs.video;
    if (!video || !this.#landmarker || video.readyState < 2) return;
    let result;
    try {
      result = this.#landmarker.detectForVideo(video, performance.now());
    } catch (error) {
      return;
    }
    this.#landmarks = result.faceLandmarks?.length === 1 ? result.faceLandmarks[0] : null;
    if (this.#shown >= 100) return;
    this.#liveIssues = this.#vision.assessGeometry(result);
    this.#tick += 1;
    const ready = this.#liveIssues.length === 0;
    const hint = this.#refs.hint;

    if (!this.#scanning) {
      this.#readyTicks = ready ? this.#readyTicks + 1 : 0;
      if (hint) hint.textContent = ready ? 'Hold still' : this.#vision.ISSUE_MESSAGES[this.#liveIssues[0]];
      if (this.#readyTicks >= READY_TICKS) this.#beginScan();
      return;
    }

    if (!ready) {
      if (hint) hint.textContent = this.#vision.ISSUE_MESSAGES[this.#liveIssues[0]];
      return;
    }
    if (hint) hint.textContent = 'Scanning, hold still';
    const canvas = this.#vision.toAnalysisCanvas(video, video.videoWidth, video.videoHeight);
    const observations = this.#vision.analyzeCanvas(canvas, result);
    if (observations.usable) {
      this.#samples.push(observations);
      this.#keepSnapshot(canvas);
      this.#target = Math.min(100, Math.round((this.#samples.length / SCAN_SAMPLES) * 100));
    } else {
      this.#vision.discardCanvas(canvas);
    }
  }

  #keepSnapshot(canvas) {
    this.#discardSnapshot();
    this.#snapshot = canvas;
  }

  #discardSnapshot() {
    if (this.#snapshot) this.#vision.discardCanvas(this.#snapshot);
    this.#snapshot = null;
  }

  #drawOverlay() {
    const canvas = this.#refs.overlay;
    const video = this.#refs.video;
    if (!canvas || !video || !this.#stream) return;
    this.#vision.drawScanOverlay(
      canvas,
      this.#landmarks,
      { width: video.videoWidth || 1, height: video.videoHeight || 1 },
      { progress: this.#shown / 100, time: performance.now(), scanning: this.#scanning }
    );
    this.#overlayFrame = window.requestAnimationFrame(() => this.#drawOverlay());
  }

  #beginScan() {
    this.#scanning = true;
    this.#discardSnapshot();
    this.#samples = [];
    this.#shown = 0;
    this.#target = 0;
    this.#refs.wrap?.classList.add('av-skin__video-wrap--scanning');
    window.clearInterval(this.#easeTimer);
    this.#easeTimer = window.setInterval(() => this.#easeProgress(), 40);
  }

  #easeProgress() {
    if (this.#shown < this.#target) this.#shown = Math.min(this.#target, this.#shown + EASE_STEP);
    if (this.#refs.percent) this.#refs.percent.textContent = `${this.#shown}%`;
    this.#announceProgress();
    if (this.#shown >= 100) {
      window.clearInterval(this.#easeTimer);
      this.#easeTimer = 0;
      if (this.#refs.hint) this.#refs.hint.textContent = 'Scan complete';
      window.setTimeout(() => this.#state.view === 'photo' && this.#finishScan(), COMPLETE_PAUSE_MS);
    }
  }

  #announceProgress() {
    if (this.#shown > 0 && this.#shown % 25 === 0) this.#announce(`Scanning ${this.#shown} percent`);
  }

  #finishScan() {
    const observations = this.#vision.mergeObservations(this.#samples);
    this.#releaseDevices();
    if (!observations) {
      this.#state.photo = { status: 'error', issues: [], message: 'The scan could not read your skin. Try again in even light.' };
      this.#render();
      return;
    }
    this.#state.observations = observations;
    this.#state.photo = { status: 'idle', issues: [], message: '' };
    this.#startReport(false);
  }

  #releaseDevices() {
    window.clearInterval(this.#detectTimer);
    window.clearInterval(this.#easeTimer);
    window.cancelAnimationFrame(this.#overlayFrame);
    this.#detectTimer = 0;
    this.#easeTimer = 0;
    this.#scanning = false;
    this.#readyTicks = 0;
    this.#tick = 0;
    this.#landmarks = null;
    if (this.#stream) {
      this.#stream.getTracks().forEach((track) => track.stop());
      this.#stream = null;
    }
    if (this.#refs.video) this.#refs.video.srcObject = null;
    if (this.#landmarker) {
      this.#landmarker.close?.();
      this.#landmarker = null;
    }
  }

  #handleHidden() {
    if (this.#state?.view === 'photo' && this.#state.photo.status === 'live') {
      this.#releaseDevices();
      this.#state.photo = { status: 'idle', issues: [], message: '' };
      this.#render();
    }
  }

  /* ---------------------------------------------------------------- */
  /* Questionnaire                                                      */
  /* ---------------------------------------------------------------- */

  #viewQuestion() {
    const question = this.#activeQuestions[this.#state.qIndex];
    const isLast = this.#state.qIndex === this.#activeQuestions.length - 1;
    const isMulti = question.type === 'multi';
    const current = this.#state.answers[question.id];

    const next = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--primary' });
    const syncNext = () => {
      const answered = isMulti ? this.#state.answers[question.id].length > 0 : Boolean(this.#state.answers[question.id]);
      next.disabled = question.required && !answered;
      next.textContent = isLast ? 'See my results' : answered || question.required ? 'Next' : 'Skip';
    };
    next.addEventListener('click', () => this.#advance());

    const optionNodes = question.options.map((option) => {
      const input = h('input', { type: isMulti ? 'checkbox' : 'radio', name: `av-skin-${question.id}`, value: option.id, checked: isMulti ? current.includes(option.id) : current === option.id });
      input.addEventListener('change', () => {
        if (isMulti) {
          const list = this.#state.answers[question.id];
          if (input.checked) list.push(option.id);
          else list.splice(list.indexOf(option.id), 1);
          fieldset.querySelectorAll('input:not(:checked)').forEach((box) => (box.disabled = list.length >= question.max));
        } else {
          this.#state.answers[question.id] = option.id;
        }
        syncNext();
      });
      return h('label', { class: 'av-skin__choice av-skin__choice--compact' }, input, h('span', { class: 'av-skin__choice-body' }, h('strong', {}, option.label)));
    });

    const fieldset = h(
      'fieldset',
      { class: 'av-skin__fieldset' },
      h('legend', { class: 'av-skin__legend av-skin__legend--question', 'data-focus': '' }, question.title),
      question.hint ? h('p', { class: 'av-skin__hint-text' }, question.hint) : null,
      h('div', { class: 'av-skin__choices' }, optionNodes)
    );
    if (isMulti && current.length >= question.max) fieldset.querySelectorAll('input:not(:checked)').forEach((box) => (box.disabled = true));

    const back = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--ghost' }, 'Back');
    back.addEventListener('click', () => this.#retreat());
    syncNext();

    return h('div', { class: 'av-skin__panel' }, this.#progress(), fieldset, h('div', { class: 'av-skin__actions' }, back, next), this.#disclaimer());
  }

  #advance() {
    if (this.#state.qIndex < this.#activeQuestions.length - 1) {
      this.#state.qIndex += 1;
      this.#render();
      return;
    }
    this.#state.refined = true;
    this.#startReport();
  }

  #startReport(animate = true) {
    if (!animate) {
      this.#buildReport();
      return;
    }
    this.#state.view = 'loading';
    this.#shown = 0;
    this.#render();
    window.clearInterval(this.#easeTimer);
    this.#easeTimer = window.setInterval(() => {
      this.#shown = Math.min(100, this.#shown + 4);
      if (this.#refs.percent) this.#refs.percent.textContent = `${this.#shown}%`;
      if (this.#refs.bar) this.#refs.bar.style.width = `${this.#shown}%`;
      if (this.#shown >= 100) {
        window.clearInterval(this.#easeTimer);
        this.#easeTimer = 0;
        this.#buildReport();
      }
    }, 40);
  }

  #retreat() {
    if (this.#state.qIndex > 0) {
      this.#state.qIndex -= 1;
    } else {
      this.#state.view = 'report';
    }
    this.#render();
  }

  #viewLoading() {
    this.#refs.percent = h('span', { class: 'av-skin__percent-text' }, '0%');
    this.#refs.bar = h('span', { class: 'av-skin__bar-fill' });
    return h(
      'div',
      { class: 'av-skin__panel av-skin__panel--center' },
      h('h2', { class: 'av-skin__title', 'data-focus': '' }, 'Analyzing your skin'),
      h('p', { class: 'av-skin__status', role: 'status' }, 'Matching what we found with products in our store…'),
      h('div', { class: 'av-skin__bar', 'aria-hidden': 'true' }, this.#refs.bar),
      this.#refs.percent
    );
  }

  /* ---------------------------------------------------------------- */
  /* Report                                                             */
  /* ---------------------------------------------------------------- */

  #buildReport() {
    const { answers, observations } = this.#state;
    const classification = this.#engine.classifySkin(answers, observations);
    const profile = {
      skinType: classification.skinType,
      baseType: classification.baseType,
      isSensitive: classification.isSensitive,
      concerns: answers.concerns.length ? answers.concerns : observations?.concerns || [],
      goal: answers.goal,
      routine: answers.routine || '',
      budget: answers.budget || 'any',
    };
    const recommendation = this.#engine.recommend({
      steps: this.#config.steps,
      profile,
      budget: this.#config.budget,
      perStep: this.#config.options.perStep,
    });
    this.#state.report = { classification, profile, recommendation, tips: this.#engine.buildTips(profile) };
    this.#state.view = 'report';
    this.#render();
    this.#announce('Your skin analysis report is ready.');
  }

  #money(cents) {
    return this.#engine.formatMoney(cents, this.#config.moneyFormat);
  }

  #viewReport() {
    const { classification, profile, recommendation, tips } = this.#state.report;
    const { routine, ingredients, picks, stepsWithoutProducts, total } = recommendation;
    const engine = this.#engine;

    const root = h('div', { class: 'av-skin__report' });

    let refineBlock = null;
    if (!this.#state.refined) {
      const refine = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--secondary av-skin__btn--small' }, 'Refine my result');
      refine.addEventListener('click', () => {
        this.#state.qIndex = 0;
        this.#state.view = 'quiz';
        this.#render();
      });
      refineBlock = h('div', { class: 'av-skin__refine' }, h('p', {}, 'Want a more accurate result? Answer three quick questions about your concerns, goal and budget.'), refine);
    }

    root.append(
      this.#faceMap(classification),
      h(
        'section',
        { class: 'av-skin__card av-skin__card--hero' },
        h('p', { class: 'av-skin__eyebrow' }, 'Your skin profile'),
        h('h2', { class: 'av-skin__title', 'data-focus': '' }, `${classification.skinType} skin`),
        classification.isSensitive ? h('p', { class: 'av-skin__lede' }, `Leaning ${classification.baseType.toLowerCase()} underneath, with sensitivity.`) : null,
        h('p', { class: 'av-skin__confidence' }, h('strong', {}, 'Confidence: '), `${classification.confidence}. `, 'This is a label based on how consistent your answers are, not a measured score.'),
        h('ul', { class: 'av-skin__list' }, classification.reasons.map((reason) => h('li', {}, reason))),
        this.#signalTiles(),
        this.#typeConfirm(classification),
        refineBlock,
        h('details', { class: 'av-skin__details' }, h('summary', {}, 'Limitations of this estimate'), h('ul', { class: 'av-skin__list' }, classification.limitations.map((line) => h('li', {}, line))))
      ),
      this.#disclaimer(),
      h(
        'section',
        { class: 'av-skin__card' },
        h('h3', { class: 'av-skin__heading' }, 'Concerns and goal'),
        h(
          'div',
          { class: 'av-skin__chips' },
          profile.concerns.length ? profile.concerns.map((id) => h('span', { class: 'av-skin__chip' }, engine.concernLabel(id))) : h('span', { class: 'av-skin__muted' }, 'No specific concerns selected'),
          profile.goal ? h('span', { class: 'av-skin__chip av-skin__chip--goal' }, `Goal: ${engine.goalLabel(profile.goal)}`) : null
        )
      ),
      h(
        'section',
        { class: 'av-skin__card' },
        h('h3', { class: 'av-skin__heading' }, 'Ingredients to explore'),
        h(
          'div',
          { class: 'av-skin__grid av-skin__grid--ingredients' },
          ingredients.map((item) => h('div', { class: 'av-skin__ingredient' }, h('strong', {}, item.name), h('p', {}, item.why), h('span', { class: 'av-skin__muted' }, `Based on ${item.basedOn}`)))
        )
      ),
      this.#routineSection(routine, picks),
      this.#productsSection(recommendation, stepsWithoutProducts, total),
      h('section', { class: 'av-skin__card' }, h('h3', { class: 'av-skin__heading' }, 'Skincare tips'), h('ul', { class: 'av-skin__list' }, tips.map((tip) => h('li', {}, tip)))),
      this.#reportActions()
    );
    return root;
  }

  #signalTiles() {
    const observations = this.#state.observations;
    if (!observations) return null;
    const tile = (label, value, level) =>
      h(
        'div',
        { class: 'av-skin__tile' },
        h('span', { class: 'av-skin__tile-label' }, label),
        h('strong', {}, value),
        h('span', { class: `av-skin__meter av-skin__meter--l${level}`, 'aria-hidden': 'true' }, h('i', {}), h('i', {}), h('i', {}))
      );
    const oil = Math.max(BAND_LEVEL[observations.tZoneShine], BAND_LEVEL[observations.cheekShine]);
    const texture = BAND_LEVEL[observations.texture];
    const redLevel = observations.redness === 'higher' ? 2 : 0;
    return h(
      'div',
      { class: 'av-skin__tiles' },
      tile('Shine / oil', ['Low', 'Medium', 'High'][oil], oil),
      tile('Texture', ['Smooth', 'Even', 'Rough'][texture], texture),
      tile('Redness', ['Low', 'Some', 'Noticeable'][redLevel], redLevel)
    );
  }

  #typeConfirm(classification) {
    const chosen = Object.entries(TYPE_ANSWERS).find(([, answers]) => answers.feel === this.#state.answers.feel)?.[0];
    const chips = Object.keys(TYPE_ANSWERS).map((type) => {
      const chip = h('button', { type: 'button', class: `av-skin__pick${chosen === type ? ' is-selected' : ''}`, 'aria-pressed': String(chosen === type) }, type);
      chip.addEventListener('click', () => {
        if (chosen === type) return;
        Object.assign(this.#state.answers, TYPE_ANSWERS[type]);
        this.#buildReport();
      });
      return chip;
    });
    const blotChips = this.#engine.BLOT_OPTIONS.map(({ id, label }) => {
      const selected = this.#state.answers.blot === id;
      const chip = h('button', { type: 'button', class: `av-skin__pick${selected ? ' is-selected' : ''}`, 'aria-pressed': String(selected) }, label);
      chip.addEventListener('click', () => {
        this.#state.answers.blot = selected ? undefined : id;
        this.#buildReport();
      });
      return chip;
    });
    return h(
      'div',
      { class: 'av-skin__confirm' },
      h('p', {}, chosen ? 'You confirmed your skin type. Tap another to change it.' : `Does ${classification.skinType.toLowerCase()} match how your skin feels? Tap your type to make the result more accurate.`),
      h('div', { class: 'av-skin__picks' }, chips),
      h('p', {}, 'Optional blotting test: one hour after washing, press a tissue on your face. Where did it pick up oil?'),
      h('div', { class: 'av-skin__picks' }, blotChips)
    );
  }

  #faceMap(classification) {
    const observations = this.#state.observations;
    if (!this.#snapshot || !observations?.regions) return null;
    const { regions, markers = [] } = observations;

    const zone = (name, dashed) => {
      const region = regions[name];
      if (!region) return null;
      const rect = document.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('x', region.x);
      rect.setAttribute('y', region.y);
      rect.setAttribute('width', region.w);
      rect.setAttribute('height', region.h);
      rect.setAttribute('rx', Math.min(region.w, region.h) / 2);
      rect.setAttribute('class', dashed ? 'av-skin__zone av-skin__zone--t' : 'av-skin__zone');
      return rect;
    };
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 1 1');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'av-skin__zones');
    svg.setAttribute('aria-hidden', 'true');
    ['forehead', 'nose'].forEach((name) => svg.append(zone(name, true) || ''));
    ['leftCheek', 'rightCheek', 'chin'].forEach((name) => svg.append(zone(name, false) || ''));

    const image = this.#vision.cloneCanvas(this.#snapshot);
    image.setAttribute('class', 'av-skin__facemap-img');
    image.setAttribute('role', 'img');
    image.setAttribute('aria-label', 'Your photo with the areas the scan marked');

    const pins = markers.map((marker, index) => {
      const isArea = marker.w > 0;
      const style = [`left:${(marker.x * 100).toFixed(1)}%`, `top:${(marker.y * 100).toFixed(1)}%`, `animation-delay:${index * 140}ms`];
      if (isArea) style.push(`width:${(marker.w * 100).toFixed(1)}%`, `height:${(marker.h * 100).toFixed(1)}%`);
      return h(
        'span',
        { class: `av-skin__marker av-skin__marker--${marker.type} ${isArea ? 'av-skin__marker--area' : 'av-skin__marker--spot'} av-skin__marker--l${marker.level || 1}`, style: style.join(';'), 'aria-hidden': 'true' },
        h('i', { class: 'av-skin__pin' }, String(index + 1))
      );
    });

    const findings = markers.length
      ? markers.map((marker, index) =>
          h(
            'li',
            { class: 'av-skin__finding' },
            h('span', { class: `av-skin__swatch av-skin__swatch--${marker.type}`, 'aria-hidden': 'true' }, String(index + 1)),
            h(
              'span',
              { class: 'av-skin__finding-text' },
              h('strong', {}, `${REGION_LABELS[marker.region]}: ${SIGN_LABELS[marker.type]}`),
              h('span', { class: 'av-skin__muted' }, `${LEVEL_LABELS[marker.level || 1]}. ${SIGN_HINTS[marker.type]}`)
            )
          )
        )
      : [h('li', { class: 'av-skin__finding' }, 'No clear signs were marked in this scan.')];

    return h(
      'section',
      { class: 'av-skin__card av-skin__facemap' },
      h('h3', { class: 'av-skin__heading' }, 'Where we noticed signs on your face'),
      h('div', { class: 'av-skin__facemap-stage' }, image, svg, pins, h('p', { class: 'av-skin__facemap-type' }, h('span', {}, 'Your skin type'), classification.skinType)),
      h(
        'ul',
        { class: 'av-skin__legend-list' },
        h('li', { class: 'av-skin__legend-item' }, h('span', { class: 'av-skin__swatch av-skin__swatch--tzone', 'aria-hidden': 'true' }), 'T-zone (dashed)'),
        h('li', { class: 'av-skin__legend-item' }, h('span', { class: 'av-skin__swatch av-skin__swatch--uzone', 'aria-hidden': 'true' }), 'U-zone (solid)')
      ),
      h('ol', { class: 'av-skin__findings' }, findings),
      h('p', { class: 'av-skin__muted' }, 'Experimental. Markers show where the scan noticed a sign from colour and brightness, not a diagnosis. Your photo stays on this page only and is deleted when you start over, retake or leave.')
    );
  }

  #routineSection(routine, picks) {
    const column = (title, steps) =>
      h(
        'div',
        { class: 'av-skin__routine-col' },
        h('h4', {}, title),
        h(
          'ol',
          { class: 'av-skin__steps' },
          steps.map((item) => {
            const pick = picks[item.step] && picks[item.step][0];
            return h(
              'li',
              {},
              h('strong', {}, item.label),
              h('span', { class: 'av-skin__step-text' }, item.guidance),
              pick ? h('a', { class: 'av-skin__step-product', href: pick.product.url }, pick.product.title) : h('span', { class: 'av-skin__muted' }, 'No matching product in our store yet')
            );
          })
        )
      );
    return h(
      'section',
      { class: 'av-skin__card' },
      h('h3', { class: 'av-skin__heading' }, 'Your suggested routine'),
      h('div', { class: 'av-skin__routine' }, column('Morning', routine.am), column('Evening', routine.pm)),
      routine.weekly.length ? h('p', { class: 'av-skin__muted' }, `Once or twice a week: ${routine.weekly.map((item) => `${item.label.toLowerCase()}. ${item.guidance}`).join(' ')}`) : null
    );
  }

  #productsSection(recommendation, stepsWithoutProducts, total) {
    const { picks } = recommendation;
    const section = h('section', { class: 'av-skin__card' }, h('h3', { class: 'av-skin__heading' }, 'Recommended products'));
    const cards = [];
    for (const [step, list] of Object.entries(picks)) {
      for (const pick of list) cards.push(this.#productCard(pick, step));
    }
    if (cards.length) {
      section.append(h('div', { class: 'av-skin__grid av-skin__grid--products' }, cards));
    } else {
      section.append(h('p', {}, 'We could not find matching products in the store right now.'));
    }
    if (stepsWithoutProducts.length) {
      section.append(h('p', { class: 'av-skin__muted' }, `We do not stock products for: ${stepsWithoutProducts.map((step) => this.#engine.STEP_LABELS[step].toLowerCase()).join(', ')}.`));
    }

    const bestItems = this.#bestPicks();
    if (bestItems.length && this.#config.options.showRoutineAdd) {
      const status = h('p', { class: 'av-skin__cart-status', role: 'status' });
      const button = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--primary' }, 'Add best matches to cart');
      button.addEventListener('click', () => this.#addToCart(bestItems, button, status));
      const budgetLine = this.#budgetSummary(total);
      section.append(h('div', { class: 'av-skin__summary' }, h('p', {}, h('strong', {}, `Best matches total: ${this.#money(total)}`), ' (lowest priced options)'), budgetLine ? h('p', { class: 'av-skin__muted' }, budgetLine) : null, button, status));
    }
    return section;
  }

  #budgetSummary(total) {
    const { budget } = this.#state.answers;
    const { lowMax, midMax, lowMaxFormatted, midMaxFormatted } = this.#config.budget;
    if (budget === 'low') return total <= lowMax ? `Within your budget of up to ${lowMaxFormatted}.` : `Above your budget of ${lowMaxFormatted}. Start with the cleanser, moisturizer and sunscreen.`;
    if (budget === 'mid') return total <= midMax ? `Within your budget of up to ${midMaxFormatted}.` : `Above your budget of ${midMaxFormatted}. Start with the essential steps.`;
    return '';
  }

  #bestPicks() {
    const seen = new Set();
    const items = [];
    for (const list of Object.values(this.#state.report.recommendation.picks)) {
      const best = list[0];
      if (!best || seen.has(best.product.id)) continue;
      seen.add(best.product.id);
      const variant = best.product.variants.find((item) => item.available);
      if (variant) items.push({ id: variant.id, quantity: 1 });
    }
    return items;
  }

  #productCard(pick, step) {
    const { product } = pick;
    const { showCompare, showAdd } = this.#config.options;
    let variant = product.variants.find((item) => item.available) || product.variants[0];

    const price = h('span', { class: 'av-skin__price' });
    const compare = h('s', { class: 'av-skin__compare' });
    const paint = () => {
      price.textContent = variant.priceFormatted;
      const hasCompare = showCompare && variant.compareAt > variant.price;
      compare.textContent = hasCompare ? variant.compareFormatted : '';
      compare.hidden = !hasCompare;
    };
    paint();

    const media = product.image
      ? h('img', { src: product.image, srcset: `${product.image} 480w, ${product.image2x} 800w`, sizes: '(min-width: 750px) 25vw, 80vw', alt: product.imageAlt || product.title, width: '480', height: '480', loading: 'lazy', class: 'av-skin__img' })
      : h('div', { class: 'av-skin__img av-skin__img--empty', 'aria-hidden': 'true' });

    const status = h('p', { class: 'av-skin__cart-status', role: 'status' });
    const buttons = [];
    if (showAdd) {
      const add = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--primary av-skin__btn--small', disabled: !variant.available }, variant.available ? 'Add to cart' : 'Sold out');
      add.addEventListener('click', () => this.#addToCart([{ id: variant.id, quantity: 1 }], add, status));
      buttons.push(add);
    }
    buttons.push(h('a', { class: 'av-skin__btn av-skin__btn--secondary av-skin__btn--small', href: product.url }, 'View product'));

    let select = null;
    if (product.variants.length > 1) {
      select = h('select', { class: 'av-skin__select', 'aria-label': `Option for ${product.title}` }, product.variants.map((item) => h('option', { value: item.id, selected: item.id === variant.id, disabled: !item.available }, item.available ? item.title : `${item.title} (sold out)`)));
      select.addEventListener('change', () => {
        variant = product.variants.find((item) => String(item.id) === select.value);
        paint();
        const addButton = buttons[0];
        if (showAdd && addButton) {
          addButton.disabled = !variant.available;
          addButton.textContent = variant.available ? 'Add to cart' : 'Sold out';
        }
      });
    }

    return h(
      'article',
      { class: 'av-skin__product' },
      h('a', { class: 'av-skin__media', href: product.url, tabindex: '-1', 'aria-hidden': 'true' }, media),
      h(
        'div',
        { class: 'av-skin__product-body' },
        h('p', { class: 'av-skin__tag' }, `${this.#engine.STEP_LABELS[step]} · ${pick.rank === 'best' ? 'Best match' : 'Also consider'}`),
        product.vendor ? h('p', { class: 'av-skin__brand' }, product.vendor) : null,
        h('h4', { class: 'av-skin__product-title' }, h('a', { href: product.url }, product.title)),
        h('p', { class: 'av-skin__prices' }, price, ' ', compare),
        h('p', { class: 'av-skin__why' }, h('strong', {}, 'Why this: '), pick.explanation),
        pick.budgetNote ? h('p', { class: 'av-skin__muted' }, pick.budgetNote) : null,
        select,
        h('div', { class: 'av-skin__actions av-skin__actions--tight' }, buttons),
        status
      )
    );
  }

  #reportActions() {
    const restart = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--secondary' }, 'Start over');
    restart.addEventListener('click', () => this.#reset(false));
    const retake = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--secondary' }, 'Retake the scan');
    retake.addEventListener('click', () => {
      this.#state.view = 'photo';
      this.#state.report = null;
      this.#resetPhoto();
    });
    const wipe = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--ghost' }, 'Delete my data');
    wipe.addEventListener('click', () => this.#reset(true));
    return h('div', { class: 'av-skin__actions av-skin__actions--report' }, retake, restart, wipe, h('p', { class: 'av-skin__muted' }, 'Nothing was uploaded or saved. Deleting clears your answers and results from this page.'));
  }

  #reset(announce) {
    this.#releaseDevices();
    this.#discardSnapshot();
    this.#state = this.#initialState();
    this.#render();
    if (announce) this.#announce('All of your data on this page has been deleted.');
  }

  /* ---------------------------------------------------------------- */
  /* Cart                                                               */
  /* ---------------------------------------------------------------- */

  async #addToCart(items, button, status) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    status.textContent = '';
    const events = await import('@shopify/events').catch(() => null);
    const sections = [...document.querySelectorAll('cart-items-component')].map((node) => node.dataset.sectionId).filter(Boolean);

    let deferred = null;
    if (events?.CartLinesUpdateEvent) {
      deferred = events.CartLinesUpdateEvent.createPromise();
      deferred.promise.catch(() => {});
      this.dispatchEvent(
        new events.CartLinesUpdateEvent({
          action: 'add',
          context: 'product',
          lines: items.map((item) => ({ merchandiseId: String(item.id), quantity: item.quantity })),
          promise: deferred.promise,
        })
      );
    }

    try {
      const response = await fetch(this.#config.urls.cartAdd, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ items, sections: sections.join(',') }),
      });
      const data = await response.json();
      if (!response.ok || data.status) throw new Error(data.description || data.message || 'Add to cart failed');

      const cart = await fetch(this.#config.urls.cartJson, { headers: { Accept: 'application/json' } }).then((result) => result.json());
      deferred?.resolve({
        cart: events.CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
        detail: {
          items: cart.items,
          source: 'av-skin-studio',
          sourceId: 'av-skin-studio',
          itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
          sections: data.sections,
          didError: false,
        },
      });
      status.textContent = 'Added to your cart.';
      this.#announce('Added to your cart.');
    } catch (error) {
      deferred?.reject(error);
      status.textContent = error.message || 'Could not add to cart. Please try again.';
    } finally {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

if (!customElements.get('av-skin-studio')) customElements.define('av-skin-studio', AvSkinStudio);
