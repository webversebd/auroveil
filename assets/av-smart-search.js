const MAX_IMAGE_SIDE = 1200;
const MAX_RESULTS = 8;
const MAX_FILE_BYTES = 12 * 1024 * 1024;

function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  Object.entries(props).forEach(([key, value]) => {
    if (value === null || value === undefined || value === false) return;
    if (key === 'class') element.className = value;
    else if (key === 'onclick') element.addEventListener('click', value);
    else element.setAttribute(key, value === true ? '' : value);
  });
  children.flat().forEach((child) => {
    if (child === null || child === undefined || child === false) return;
    element.append(child.nodeType ? child : document.createTextNode(child));
  });
  return element;
}

/**
 * Adds smart text search and label photo search to the header search modal.
 * Photos are read in the browser and are never uploaded.
 */
class AvSmartSearch extends HTMLElement {
  #form = null;
  #input = null;
  #panel = null;
  #labels = {};
  #run = 0;
  #objectUrl = null;
  #armed = false;
  #core = null;
  #ready = null;

  connectedCallback() {
    this.#form = this.closest('form');
    this.#input = this.#form?.querySelector('.search-input');
    this.#panel = this.#form?.querySelector('[data-av-smart-panel]');
    if (!this.#input || !this.#panel) return;
    this.#labels = JSON.parse(this.dataset.labels || '{}');
    this.#ready = import(this.dataset.coreSrc).then((module) => {
      this.#core = module;
    });
    this.#ready.catch(() => {});

    this.querySelector('[data-av-smart-ask]')?.addEventListener('click', () => this.#askText());
    this.querySelector('[data-av-smart-photo]')?.addEventListener('click', () => this.querySelector('input[type="file"]').click());
    this.querySelector('input[type="file"]')?.addEventListener('change', (event) => this.#readPhoto(event.target));
    this.#input.addEventListener('input', () => this.#close());
    this.closest('dialog-component')?.addEventListener('close', () => this.#disarm(), true);
    this.#form.addEventListener('av-smart:close', () => this.#close());
  }

  disconnectedCallback() {
    this.#revokePhoto();
  }

  /** Runs smart search on Enter once the header AI icon has armed it. Returns true when handled. */
  handleEnter(event) {
    if (!this.#armed || event.target !== this.#input) return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.#askText();
    return true;
  }

  /** Opens the search modal from the header icons. */
  activate(mode) {
    if (mode === 'photo') {
      this.querySelector('input[type="file"]')?.click();
      return;
    }
    this.#armed = true;
    this.#showSuggestions();
    window.setTimeout(() => this.#input.focus(), 50);
  }

  async #showSuggestions() {
    const run = ++this.#run;
    const chips = (this.#labels.suggestions || []).map((text) =>
      h('li', {}, h('button', { type: 'button', class: 'av-smart__chip', onclick: () => this.#askSuggestion(text) }, text))
    );
    const intro = h('div', { class: 'av-smart__understood' }, h('p', {}, this.#labels.ask_hint), h('p', {}, this.#labels.try_asking), h('ul', { class: 'av-smart__chips' }, chips));
    this.#open(intro);

    try {
      await this.#ready;
      const url = new URL('/collections/all', window.location.origin);
      url.searchParams.set('view', 'av-json');
      url.searchParams.set('sort_by', 'best-selling');
      const response = await fetch(url);
      if (!response.ok) return;
      const { products = [] } = await response.json();
      if (run !== this.#run || products.length === 0) return;
      this.#open(intro, h('p', { class: 'av-smart__popular' }, this.#labels.popular), this.#results(products.filter((product) => product.available).slice(0, 4), ''));
    } catch {
      // The suggestion chips above stay visible when the feed is unavailable.
    }
  }

  #askSuggestion(text) {
    this.#input.value = text;
    this.#askText();
  }

  #disarm() {
    this.#armed = false;
    this.#close();
  }

  #close() {
    this.#run += 1;
    this.#revokePhoto();
    this.#panel.replaceChildren();
    this.#panel.hidden = true;
    this.#form.classList.remove('av-smart--on');
  }

  #revokePhoto() {
    if (this.#objectUrl) URL.revokeObjectURL(this.#objectUrl);
    this.#objectUrl = null;
  }

  #open(...content) {
    this.#panel.replaceChildren(...content.flat().filter(Boolean));
    this.#panel.hidden = false;
    this.#form.classList.add('av-smart--on');
  }

  #status(message, { busy = false, extra = [] } = {}) {
    return h('div', { class: 'av-smart__status', role: 'status', 'aria-busy': String(busy) }, h('p', {}, message), extra);
  }

  async #askText() {
    const text = this.#input.value.trim();
    if (!text) {
      this.#open(this.#status(this.#labels.empty));
      this.#input.focus();
      return;
    }
    const run = ++this.#run;
    this.#open(this.#status(this.#labels.thinking, { busy: true }));

    try {
      await this.#ready;
      const intent = this.#core.parseQuery(text);
      const products = await this.#fetchProducts(this.#core.buildQueries(intent));
      if (run !== this.#run) return;
      const ranked = this.#core.rankWithReasons(products, intent).slice(0, MAX_RESULTS);
      this.#open(this.#understood(intent), this.#results(ranked.map((item) => item.product), text, ranked[0]?.reasons));
    } catch {
      if (run === this.#run) this.#open(this.#status(this.#labels.error));
    }
  }

  #understood(intent) {
    const chips = [
      ...intent.typeTerms,
      ...intent.skinTerms.map((term) => `${term} ${this.#labels.skin}`),
      ...intent.concernTerms,
      intent.maxPrice !== null ? `${this.#labels.under} ${this.#core.formatMoney(intent.maxPrice, this.dataset.moneyFormat)}` : null,
    ].filter(Boolean);
    if (chips.length === 0) return null;
    return h(
      'div',
      { class: 'av-smart__understood' },
      h('p', {}, this.#labels.understood),
      h('ul', { class: 'av-smart__chips' }, chips.map((chip) => h('li', {}, chip)))
    );
  }

  async #readPhoto(fileInput) {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/') || file.size > MAX_FILE_BYTES) {
      this.#open(this.#status(this.#labels.bad_photo));
      return;
    }

    const run = ++this.#run;
    this.#revokePhoto();
    this.#objectUrl = URL.createObjectURL(file);
    const preview = h('img', { class: 'av-smart__photo', src: this.#objectUrl, alt: '' });
    this.#open(this.#status(this.#labels.reading, { busy: true, extra: preview }));

    try {
      await this.#ready;
      const text = await this.#recognize(file);
      if (run !== this.#run) return;
      const tokens = this.#core.labelTokens(text);
      if (tokens.words.length === 0) {
        this.#open(this.#status(this.#labels.no_text, { extra: preview }));
        return;
      }
      const queries = [...tokens.phrases.slice(0, 2), ...tokens.words.slice(0, 3)];
      const products = await this.#fetchProducts(queries);
      if (run !== this.#run) return;
      const matches = this.#core.rankByLabel(products, tokens).slice(0, 3);
      const similar = matches[0]?.type ? await this.#similarProducts(matches[0]) : [];
      if (run !== this.#run) return;
      this.#open(
        h('div', { class: 'av-smart__understood' }, preview, h('p', {}, this.#labels.read_words), h('ul', { class: 'av-smart__chips' }, tokens.words.slice(0, 5).map((word) => h('li', {}, word)))),
        this.#results(matches, tokens.words.slice(0, 3).join(' '), [this.#labels.best_match]),
        similar.length ? h('div', { class: 'av-smart__more' }, h('p', {}, this.#labels.similar), this.#results(similar, matches[0].type)) : null
      );
    } catch {
      if (run === this.#run) this.#open(this.#status(this.#labels.error, { extra: preview }));
    }
  }

  async #similarProducts(match) {
    try {
      const products = await this.#fetchProducts([match.type]);
      return products.filter((product) => product.id !== match.id && product.type === match.type).slice(0, 4);
    } catch {
      return [];
    }
  }

  async #recognize(file) {
    const canvas = await this.#toCanvas(file);
    if ('TextDetector' in window) {
      try {
        const blocks = await new window.TextDetector().detect(canvas);
        const text = blocks.map((block) => block.rawValue).join('\n');
        if (text.trim()) return text;
      } catch {
        // Fall through to the OCR library below.
      }
    }
    const module = await import(/* @vite-ignore */ this.dataset.ocrSrc);
    const createWorker = module.createWorker || module.default?.createWorker;
    const worker = await createWorker('eng');
    try {
      const { data } = await worker.recognize(canvas);
      return data.text;
    } finally {
      await worker.terminate();
    }
  }

  async #toCanvas(file) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d');
    context.filter = 'grayscale(1) contrast(1.4)';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    return canvas;
  }

  async #fetchProducts(queries) {
    const batches = await Promise.all(
      queries.map(async (query) => {
        const url = new URL(this.dataset.searchUrl, window.location.origin);
        url.searchParams.set('view', 'av-json');
        url.searchParams.set('type', 'product');
        url.searchParams.set('q', query);
        url.searchParams.set('options[prefix]', 'last');
        url.searchParams.set('options[unavailable_products]', 'hide');
        const response = await fetch(url);
        if (!response.ok) throw new Error('search failed');
        const data = await response.json();
        return data.products || [];
      })
    );
    return batches.flat();
  }

  #results(products, query, reasons = []) {
    if (products.length === 0) {
      return this.#status(this.#labels.none, {
        extra: h('a', { class: 'av-smart__link', href: this.#searchUrl(query) }, this.#labels.view_all),
      });
    }
    const cards = products.map((product, index) => {
      const image = product.image;
      const compare = Number(product.compare_at_price) > Number(product.price) ? this.#core.formatMoney(product.compare_at_price, this.dataset.moneyFormat) : null;
      return h(
        'li',
        { class: `av-smart__item${index === 0 && reasons.length ? ' av-smart__item--best' : ''}` },
        index === 0 && reasons.length
          ? h('span', { class: 'av-smart__badge' }, this.#labels.best_match, reasons.filter((reason) => reason !== this.#labels.best_match).length ? ` · ${reasons.filter((reason) => reason !== this.#labels.best_match).join(', ')}` : '')
          : null,
        h(
          'a',
          { class: 'av-smart__card', href: product.url },
          image ? h('img', { src: image, alt: '', loading: 'lazy', width: '96', height: '96' }) : h('span', { class: 'av-smart__noimg' }),
          h(
            'span',
            { class: 'av-smart__info' },
            product.vendor ? h('span', { class: 'av-smart__vendor' }, product.vendor) : null,
            h('span', { class: 'av-smart__title' }, product.title),
            h('span', { class: 'av-smart__price' }, this.#core.formatMoney(product.price, this.dataset.moneyFormat), compare ? h('s', {}, compare) : null)
          )
        )
      );
    });
    return h(
      'div',
      { class: 'av-smart__results' },
      h('ul', { class: 'av-smart__list' }, cards),
      query ? h('a', { class: 'av-smart__link', href: this.#searchUrl(query) }, this.#labels.view_all) : null
    );
  }

  #searchUrl(query) {
    const url = new URL(this.dataset.searchUrl, window.location.origin);
    url.searchParams.set('q', query);
    return url.pathname + url.search;
  }
}

document.addEventListener('click', (event) => {
  const trigger = event.target.closest('[data-av-smart-open]');
  const smart = document.querySelector('av-smart-search');
  const modal = document.querySelector('#search-modal');
  if (!trigger || !smart || !modal) return;
  modal.showDialog?.();
  smart.activate(trigger.dataset.avSmartOpen);
});

window.addEventListener(
  'keydown',
  (event) => {
    if (event.key === 'Enter') document.querySelector('av-smart-search')?.handleEnter?.(event);
  },
  true
);

if (!customElements.get('av-smart-search')) customElements.define('av-smart-search', AvSmartSearch);
