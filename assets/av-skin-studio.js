/**
 * Auroveil Skin Analysis Studio.
 *
 * <av-skin-studio> renders a multi-step flow: optional camera or
 * photo scan, a seven question questionnaire and a report with products from
 * the store catalogue. Nothing is uploaded or stored: all answers live in
 * memory on this page and the optional photo is discarded right after it is
 * analyzed on the device.
 */

const MODES = ['camera', 'upload', 'quiz'];
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const DETECT_INTERVAL_MS = 250;
const SAMPLE_EVERY_TICKS = 2;
const SCAN_SAMPLES = 6;
const READY_TICKS = 4;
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
const SCAN_STEPS = ['Mapping your face', 'Reading oil balance', 'Checking redness and dryness', 'Looking for spots and marks'];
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
    return this.#state.refine ? this.#questions.filter((question) => REFINE_IDS.includes(question.id)) : this.#questions;
  }

  async connectedCallback() {
    const configNode = this.querySelector('script[data-config]');
    if (!configNode || this.#config) return;
    this.#config = JSON.parse(configNode.textContent);
    this.#config.steps = this.#mergeSteps(this.#config.steps);
    this.#refs.stage = this.querySelector('[data-stage]');
    this.#refs.live = this.querySelector('[data-live]');

    this.#state = this.#initialState();
    const start = new URLSearchParams(window.location.search).get('start');
    const startMode = MODES.includes(start) ? start : null;
    if (startMode) this.#state.mode = startMode;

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
    if (startMode === 'quiz') {
      this.#state.view = 'quiz';
    } else if (startMode) {
      this.#state.view = 'photo';
    }
    this.#render();
    if (startMode === 'camera') this.#startCamera();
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
      mode: 'camera',
      qIndex: 0,
      answers: { concerns: [] },
      photo: { status: 'idle', issues: [], message: '' },
      observations: null,
      report: null,
      refine: false,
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
    const options = [
      { id: 'camera', label: 'Start face scan', primary: true },
      { id: 'upload', label: 'Upload a photo', primary: false },
      { id: 'quiz', label: 'Answer questions instead', primary: false },
    ].filter((option) => this.#config.modes.includes(option.id));

    const buttons = options.map((option) => {
      const button = h(
        'button',
        { type: 'button', class: `av-skin__btn ${option.primary ? 'av-skin__btn--primary' : 'av-skin__btn--secondary'}`, 'data-mode': option.id },
        option.label
      );
      button.addEventListener('click', () => {
        this.#state.mode = option.id;
        this.#state.refine = false;
        this.#state.qIndex = 0;
        this.#state.view = option.id === 'quiz' ? 'quiz' : 'photo';
        this.#state.photo = { status: 'idle', issues: [], message: '' };
        this.#render();
        if (option.id === 'camera') this.#startCamera();
      });
      return button;
    });

    return h(
      'div',
      { class: 'av-skin__panel' },
      h('h2', { class: 'av-skin__title', 'data-focus': '' }, 'Scan your face, get your routine'),
      h('p', { class: 'av-skin__lede' }, 'We look at one photo on your device, estimate your skin type and suggest products from our store. It takes about a minute.'),
      h(
        'ul',
        { class: 'av-skin__privacy' },
        h('li', {}, 'Photos never leave your device. Nothing is uploaded or stored.'),
        h('li', {}, 'The camera switches off as soon as you capture a photo or leave this step.'),
        h('li', {}, 'We do not estimate age, gender, ethnicity, identity or health conditions.')
      ),
      h('div', { class: 'av-skin__actions' }, buttons),
      this.#disclaimer()
    );
  }

  /* ---------------------------------------------------------------- */
  /* Photo step                                                         */
  /* ---------------------------------------------------------------- */

  #viewPhoto() {
    const { mode, photo } = this.#state;
    const body = h('div', { class: 'av-skin__panel' });
    body.append(h('h2', { class: 'av-skin__title', 'data-focus': '' }, mode === 'camera' ? 'Scan with your camera' : 'Upload a photo'));

    const skip = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--ghost' }, 'Answer questions instead');
    skip.addEventListener('click', () => this.#continueWithoutPhoto());
    const back = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--ghost' }, 'Back');
    back.addEventListener('click', () => {
      this.#state.view = 'welcome';
      this.#render();
    });

    if (photo.status === 'loading') {
      body.append(
        h('p', { class: 'av-skin__status', role: 'status' }, h('span', { class: 'av-skin__spinner', 'aria-hidden': 'true' }), mode === 'camera' ? 'Starting the camera and loading the on-device face detector…' : 'Analyzing your photo on this device…')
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
        this.#refs.percent
      );
      this.#refs.steps = h('ul', { class: 'av-skin__scan-steps' }, SCAN_STEPS.map((label) => h('li', {}, label)));
      body.append(
        h('p', { class: 'av-skin__lede' }, 'Face the camera in even light, without filters or heavy makeup. The scan starts by itself.'),
        this.#refs.wrap,
        this.#refs.hint,
        this.#refs.steps,
        h('div', { class: 'av-skin__actions' }, back, skip)
      );
      return body;
    }

    if (photo.status === 'error') {
      const retry = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--secondary' }, mode === 'camera' ? 'Try again' : 'Choose another photo');
      retry.addEventListener('click', () => this.#resetPhoto());
      const issues = photo.issues.map((code) => this.#vision?.ISSUE_MESSAGES[code]).filter(Boolean);
      body.append(
        h(
          'div',
          { class: 'av-skin__error', role: 'alert' },
          h('p', {}, photo.message || 'The photo could not be used.'),
          issues.length ? h('ul', {}, issues.map((text) => h('li', {}, text))) : null
        ),
        h('div', { class: 'av-skin__actions' }, back, retry, skip)
      );
      return body;
    }

    if (mode === 'camera') {
      const start = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--primary' }, 'Start face scan');
      start.addEventListener('click', () => this.#startCamera());
      body.append(
        h('p', { class: 'av-skin__lede' }, 'Your browser will ask for camera access. The video stays on this device and the camera switches off when the scan ends or you leave.'),
        h('div', { class: 'av-skin__actions' }, back, skip, start)
      );
    } else {
      const input = h('input', { type: 'file', accept: 'image/*', class: 'av-skin__file', id: 'av-skin-file' });
      input.addEventListener('change', () => input.files?.[0] && this.#analyzeUpload(input.files[0]));
      body.append(
        h('p', { class: 'av-skin__lede' }, 'Choose a clear photo of your face looking at the camera in daylight, with no filters. It is read in your browser and never uploaded.'),
        h('label', { class: 'av-skin__upload', for: 'av-skin-file' }, h('span', {}, 'Choose a photo'), input),
        h('div', { class: 'av-skin__actions' }, back, skip)
      );
    }
    return body;
  }

  #continueWithoutPhoto() {
    this.#discardSnapshot();
    this.#state.mode = 'quiz';
    this.#state.observations = null;
    this.#state.view = 'quiz';
    this.#state.qIndex = 0;
    this.#render();
  }

  #resetPhoto() {
    this.#releaseDevices();
    this.#discardSnapshot();
    this.#state.photo = { status: 'idle', issues: [], message: '' };
    this.#state.observations = null;
    this.#render();
    if (this.#state.mode === 'camera') this.#startCamera();
  }

  async #loadVision() {
    if (!this.#vision) this.#vision = await import(this.#config.visionSrc);
    return this.#vision;
  }

  async #createLandmarker(mode) {
    const vision = await this.#loadVision();
    return vision.loadLandmarker({
      bundleUrl: this.#config.mediapipe.bundle,
      wasmUrl: this.#config.mediapipe.wasm,
      modelUrl: this.#config.mediapipe.model,
      mode,
    });
  }

  #failPhoto(error) {
    this.#releaseDevices();
    const name = error && error.name;
    let message = 'Something went wrong while preparing the scan. You can try again or continue with the questions only.';
    if (name === 'NotAllowedError' || name === 'SecurityError') message = 'Camera access was blocked. Allow the camera in your browser settings, or upload a photo or continue with the questions instead.';
    else if (name === 'NotFoundError' || name === 'OverconstrainedError') message = 'No camera was found on this device. You can upload a photo or continue with the questions.';
    else if (name === 'NotReadableError') message = 'The camera is in use by another app. Close it and try again.';
    else if (name === 'Insecure') message = 'The camera needs a secure (HTTPS) connection, which is not available here. You can upload a photo or continue with the questions.';
    else if (name === 'LoadError') message = 'The on-device face detector could not be loaded. Check your connection, or continue with the questions only.';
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
        this.#landmarker = await this.#createLandmarker('video');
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
    this.#liveIssues = this.#vision.assessGeometry(result);
    this.#tick += 1;
    const ready = this.#liveIssues.length === 0;
    const hint = this.#refs.hint;

    if (!this.#scanning) {
      this.#readyTicks = ready ? this.#readyTicks + 1 : 0;
      if (hint) hint.textContent = ready ? 'Hold still…' : this.#vision.ISSUE_MESSAGES[this.#liveIssues[0]];
      if (this.#readyTicks >= READY_TICKS) this.#beginScan();
      return;
    }

    if (!ready) {
      if (hint) hint.textContent = this.#vision.ISSUE_MESSAGES[this.#liveIssues[0]];
      return;
    }
    if (hint) hint.textContent = 'Scanning your skin… hold still.';
    if (this.#tick % SAMPLE_EVERY_TICKS !== 0) return;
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
    if (this.#shown < this.#target) this.#shown = Math.min(this.#target, this.#shown + 2);
    if (this.#refs.percent) this.#refs.percent.textContent = `${this.#shown}%`;
    this.#refs.steps?.querySelectorAll('li').forEach((item, index) => {
      const threshold = (index / SCAN_STEPS.length) * 100;
      item.classList.toggle('is-done', this.#shown >= threshold + 100 / SCAN_STEPS.length - 1);
      item.classList.toggle('is-active', this.#shown >= threshold && this.#shown < threshold + 100 / SCAN_STEPS.length - 1);
    });
    this.#announceProgress();
    if (this.#shown >= 100) this.#finishScan();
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

  async #analyzeUpload(file) {
    if (!file.type.startsWith('image/') || file.size > MAX_UPLOAD_BYTES) {
      this.#state.photo = { status: 'error', issues: [], message: 'Please choose an image file smaller than 20 MB.' };
      this.#render();
      return;
    }
    this.#state.photo = { status: 'loading', issues: [], message: '' };
    this.#render();
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
      try {
        this.#landmarker = await this.#createLandmarker('image');
      } catch (loadError) {
        loadError.name = 'LoadError';
        throw loadError;
      }
      const canvas = this.#vision.toAnalysisCanvas(bitmap, bitmap.width, bitmap.height);
      const result = this.#landmarker.detect(canvas);
      this.#finishAnalysis(canvas, result);
    } catch (error) {
      this.#failPhoto(error);
    } finally {
      bitmap?.close?.();
    }
  }

  #finishAnalysis(canvas, result) {
    const observations = this.#vision.analyzeCanvas(canvas, result);
    this.#releaseDevices();
    if (!observations.usable) {
      this.#vision.discardCanvas(canvas);
      this.#state.photo = { status: 'error', issues: observations.issues, message: 'This photo is not clear enough for the experimental scan.' };
    } else {
      this.#state.observations = observations;
      this.#keepSnapshot(canvas);
      this.#state.photo = { status: 'idle', issues: [], message: '' };
      this.#startReport();
      return;
    }
    this.#render();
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
    if (this.#state.refine) this.#state.refined = true;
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
      this.#state.view = this.#state.refine ? 'report' : 'welcome';
      this.#state.refine = false;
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
    const observationLines = this.#state.observations ? this.#vision.describeObservations(this.#state.observations) : [];

    const root = h('div', { class: 'av-skin__report' });

    let refineBlock = null;
    if (classification.photoOnly && !this.#state.refined) {
      const refine = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--secondary av-skin__btn--small' }, 'Refine my result');
      refine.addEventListener('click', () => {
        this.#state.refine = true;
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
        observationLines.length
          ? h('div', { class: 'av-skin__observations' }, h('h3', {}, 'Photo observations (experimental)'), h('ul', { class: 'av-skin__list' }, observationLines.map((line) => h('li', {}, line))))
          : null,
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
      this.#state.refine = false;
      this.#state.mode = this.#state.mode === 'quiz' ? this.#config.modes.find((mode) => mode !== 'quiz') || 'quiz' : this.#state.mode;
      this.#state.report = null;
      this.#resetPhoto();
    });
    const wipe = h('button', { type: 'button', class: 'av-skin__btn av-skin__btn--ghost' }, 'Delete my data');
    wipe.addEventListener('click', () => this.#reset(true));
    const canScan = this.#config.modes.some((mode) => mode !== 'quiz');
    return h('div', { class: 'av-skin__actions av-skin__actions--report' }, canScan ? retake : null, restart, wipe, h('p', { class: 'av-skin__muted' }, 'Nothing was uploaded or saved. Deleting clears your answers and results from this page.'));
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
