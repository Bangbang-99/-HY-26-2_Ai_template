/**
 * Node-only application smoke checks with a deliberately small DOM adapter.
 * These exercise the shipped module and JSON files, not browser layout,
 * accessibility behavior, native controls, or rendering.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { timeToSeconds, formatTime } from '../dist/planner.mjs';

const decode = value => String(value).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&#10;/g, '\n');
function attributes(raw) {
  const result = {};
  for (const match of raw.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) result[match[1]] = decode(match[2] ?? match[3] ?? match[4] ?? '');
  return result;
}

class ElementStub {
  constructor(tag, attrs = {}, document = null) {
    this.tagName = tag.toUpperCase();
    this.attributes = { ...attrs };
    this.ownerDocument = document;
    this.id = attrs.id || '';
    this.dataset = {};
    for (const [key, value] of Object.entries(attrs)) if (key.startsWith('data-')) this.dataset[key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
    this.value = attrs.value ?? '';
    this.hidden = Object.hasOwn(attrs, 'hidden');
    this.open = Object.hasOwn(attrs, 'open');
    this.events = new Map();
    this._html = '';
    this._text = '';
    this.dynamicChildren = [];
    const classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
    this.classList = { toggle(name, force = !classes.has(name)) { if (force) classes.add(name); else classes.delete(name); return force; }, contains: name => classes.has(name) };
  }
  set innerHTML(html) {
    this._html = String(html);
    this._text = this._html.replace(/<[^>]+>/g, '');
    if (this.ownerDocument) {
      for (const child of this.dynamicChildren) if (child.id) this.ownerDocument.ids.delete(child.id);
      this.dynamicChildren = this.ownerDocument.scan(this._html, false);
    }
  }
  get innerHTML() { return this._html; }
  set textContent(value) { this._text = String(value); this._html = ''; }
  get textContent() { return this._text; }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'href') this.href = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(type, listener) { if (!this.events.has(type)) this.events.set(type, []); this.events.get(type).push(listener); }
  fire(type, target = this, extra = {}) {
    const event = { type, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
    for (const listener of this.events.get(type) || []) listener(event);
    return event;
  }
  closest(selector) {
    const attr = /^\[([\w-]+)\]$/.exec(selector);
    return attr && Object.hasOwn(this.attributes, attr[1]) ? this : null;
  }
  showModal() { this.open = true; }
  close() { this.open = false; }
  getBoundingClientRect() { return { left: 0, right: 500, top: 0, bottom: 600 }; }
}

class DocumentStub {
  constructor(html) { this.ids = new Map(); this.nodes = this.scan(html, true); this.noticeParagraph = new ElementStub('p'); }
  scan(html) {
    const nodes = [];
    for (const match of html.matchAll(/<([A-Za-z][\w-]*)(\s[^>]*|)>/g)) {
      const attrs = attributes(match[2]);
      const node = new ElementStub(match[1], attrs, this);
      if (node.tagName === 'SELECT') {
        const body = html.slice(match.index + match[0].length).split('</select>')[0];
        const options = [...body.matchAll(/<option([^>]*)>([^<]*)/g)];
        const option = options.find(m => /\bselected\b/.test(m[1])) || options[0];
        if (option) node.value = attributes(option[1]).value ?? decode(option[2]);
      }
      if (node.id) this.ids.set(node.id, node);
      nodes.push(node);
    }
    return nodes;
  }
  querySelector(selector) {
    if (selector === '#plan-notice p') return this.noticeParagraph;
    if (/^#[\w-]+$/.test(selector)) return this.ids.get(selector.slice(1)) ?? null;
    throw new Error(`DOM smoke adapter does not implement selector ${selector}`);
  }
  querySelectorAll(selector) {
    if (selector === '[data-icon]') return this.nodes.filter(node => Object.hasOwn(node.dataset, 'icon'));
    if (selector === '.view' || selector === '.nav-link') return this.nodes.filter(node => node.classList.contains(selector.slice(1)));
    if (selector === '.timetable-tabs button') return this.nodes.filter(node => node.tagName === 'BUTTON' && Object.hasOwn(node.dataset, 'line'));
    throw new Error(`DOM smoke adapter does not implement selector ${selector}`);
  }
}

function routeBlock(html, id) { return html.match(new RegExp(`<article class="route-card ([^"]+)" data-route="${id}"[\\s\\S]*?<\\/article>`))?.[0]; }
function departuresInTable(html) { return [...html.matchAll(/<tr><td>([^<]+)/g)].map(match => decode(match[1])); }
const settle = () => new Promise(resolve => setImmediate(resolve));

test('Node DOM smoke: actual data initialization, filtering, timetable views, and manual schedule workflow', async t => {
  const doc = new DocumentStub(await readFile(new URL('../dist/index.html', import.meta.url), 'utf8'));
  const byId = id => doc.querySelector('#' + id);
  const errors = [];
  const storage = new Map();
  const pendingFetches = [];
  const original = Object.fromEntries(['document', 'window', 'location', 'localStorage', 'fetch', 'setTimeout', 'clearTimeout'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const originalError = console.error;
  const windowStub = new ElementStub('window');
  windowStub.scrollTo = () => {};
  const locationStub = { hash: '' };
  Object.assign(globalThis, {
    document: doc,
    window: windowStub,
    location: locationStub,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
    fetch(url) {
      assert.equal(url.protocol, 'file:', 'Smoke fetch reads shipped JSON only, never the network');
      const pending = readFile(fileURLToPath(url), 'utf8').then(body => ({ ok: true, json: async () => JSON.parse(body) }));
      pendingFetches.push(pending);
      return pending;
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  console.error = (...args) => errors.push(args);
  try {
    await import(new URL(`../dist/app.mjs?node-dom-smoke=${Date.now()}`, import.meta.url));
    await Promise.all(pendingFetches);
    await settle();
    await settle();

    await t.test('initializes from all four shipped JSON files without a fatal error', () => {
      assert.equal(pendingFetches.length, 4);
      assert.deepEqual(errors, []);
      assert.doesNotMatch(byId('route-results').innerHTML, /fatal-error/);
      assert.equal(byId('route-count').textContent, '3개 경로');
      assert.equal((byId('route-results').innerHTML.match(/<article class="route-card /g) || []).length, 3);
      assert.equal((byId('source-cards').innerHTML.match(/<article class="source-card"/g) || []).length, 6);
      assert.equal((byId('bus-route-chips').innerHTML.match(/class="bus-route-chip"/g) || []).length, 10);
    });

    await t.test('opens results after valid submission and keeps the chosen conditions when returning', () => {
      assert.equal(byId('view-plan').hidden, false);
      assert.equal(byId('view-results').hidden, true);
      byId('travel-date').value = '2026-11-16';
      byId('travel-date').fire('change');
      byId('ready-time').value = '17:15';
      byId('deadline').value = '16:00';
      byId('plan-form').fire('submit');
      assert.equal(locationStub.hash, '');
      assert.equal(byId('form-error').hidden, false);
      byId('deadline').value = '';
      byId('plan-form').fire('submit');
      assert.equal(locationStub.hash, '#results');
      windowStub.fire('hashchange');
      assert.equal(byId('view-plan').hidden, true);
      assert.equal(byId('view-results').hidden, false);
      assert.match(byId('query-summary').textContent, /17:15/);
      locationStub.hash = byId('edit-departure').getAttribute('href');
      windowStub.fire('hashchange');
      assert.equal(byId('view-plan').hidden, false);
      assert.equal(byId('view-results').hidden, true);
      assert.equal(byId('ready-time').value, '17:15');
    });

    await t.test('destination selection groups different endpoints and narrows route cards', () => {
      byId('travel-date').value = '2026-11-16';
      byId('travel-date').fire('change');
      byId('ready-time').value = '16:00';
      byId('plan-form').fire('submit');
      assert.match(byId('query-summary').textContent, /2026\.11\.16.*16:00.*평일/);
      byId('destination').value = 'terminal';
      byId('destination').fire('change');
      assert.equal(byId('route-count').textContent, '2개 경로');
      assert.equal(routeBlock(byId('route-results').innerHTML, '1'), undefined);
      assert.ok(routeBlock(byId('route-results').innerHTML, '2'));
      assert.ok(routeBlock(byId('route-results').innerHTML, '3'));
      byId('destination').value = 'konkuk';
      byId('destination').fire('change');
      assert.equal(byId('route-count').textContent, '1개 경로');
      assert.ok(routeBlock(byId('route-results').innerHTML, '1'));
      byId('destination').value = 'all';
      byId('destination').fire('change');
      assert.equal(byId('route-count').textContent, '3개 경로');
    });

    await t.test('timetable line/day/time filters display the actual source rows', async () => {
      const rail = JSON.parse(await readFile(new URL('../dist/data/rail.json', import.meta.url), 'utf8'));
      locationStub.hash = '#timetable';
      windowStub.fire('hashchange');
      assert.equal(byId('view-timetable').hidden, false);
      assert.equal(byId('view-plan').hidden, true);
      const expected = key => rail.segments[key].weekday.filter(row => row.departureSeconds >= timeToSeconds(byId('table-after').value)).map(row => formatTime(row.departureSeconds));
      byId('table-day').value = 'weekday';
      byId('table-after').value = '16:00';
      byId('table-after').fire('change');
      assert.deepEqual(departuresInTable(byId('timetable-body').innerHTML), expected('suin').slice(0, 14));
      byId('more-trains').fire('click');
      assert.deepEqual(departuresInTable(byId('timetable-body').innerHTML), expected('suin').slice(0, 34));
      const tabs = doc.querySelectorAll('.timetable-tabs button');
      tabs.find(tab => tab.dataset.line === 'line4').fire('click');
      byId('table-after').value = '16:30';
      byId('table-after').fire('change');
      assert.deepEqual(departuresInTable(byId('timetable-body').innerHTML), expected('line4').slice(0, 14));
      assert.match(byId('timetable-meta').innerHTML, /한대앞.*동작/);
      tabs.find(tab => tab.dataset.line === 'line9').fire('click');
      assert.match(byId('timetable-body').innerHTML, /확인 필요/);
      assert.match(byId('timetable-footnote').textContent, /고속터미널 도착 시각은 확인되지 않아/);
      locationStub.hash = '#plan';
      windowStub.fire('hashchange');
    });

    const openEditor = id => byId('route-results').fire('click', new ElementStub('button', { 'data-edit': id }));
    const saveEditor = () => byId('schedule-form').fire('submit');
    await t.test('calculates all three routes with no manual inputs and distinguishes missed service', () => {
      const results = () => byId('route-results').innerHTML;
      for (const id of ['1', '2', '3']) assert.match(routeBlock(results(), id), /route-card complete/);
      assert.match(routeBlock(results(), '3'), /환승 약 25분 가정/);
      byId('ready-time').value = '20:50';
      byId('ready-time').fire('change');
      for (const id of ['1', '2']) assert.match(routeBlock(results(), id), /시간표상 연결편 없음/);
      assert.match(routeBlock(results(), '3'), /route-card complete/);
      byId('ready-time').value = '16:00';
      byId('ready-time').fire('change');
    });

    await t.test('shows reference schedules and can prefill Seoul defaults', () => {
      const html = byId('route-results').innerHTML;
      assert.match(routeBlock(html, '1'), /충주공용버스터미널에 도착합니다/);
      assert.match(routeBlock(html, '2'), /참고표의 갱신일/);
      openEditor('3');
      assert.equal(byId('load-coach-reference').hidden, false);
      byId('close-dialog').fire('click');
      byId('travel-date').value = '2026-12-01';
      byId('travel-date').fire('change');
      openEditor('3');
      assert.equal(byId('load-coach-reference').hidden, false);
      byId('load-coach-reference').fire('click');
      assert.match(byId('coach-trips').value, /22:30, 24:20/);
      assert.equal(storage.has('erica-homebound-v1'), false);
      byId('close-dialog').fire('click');
      byId('travel-date').value = '2026-11-16';
      byId('travel-date').fire('change');
    });

    await t.test('loads the three Ansan Konkuk trips into the editor without saving them', () => {
      openEditor('1');
      assert.equal(byId('load-coach-reference').hidden, false);
      byId('load-coach-reference').fire('click');
      assert.equal(byId('coach-trips').value, '08:45, 10:25\n13:00, 14:40\n18:10, 19:50');
      assert.equal(storage.has('erica-homebound-v1'), false);
      byId('close-dialog').fire('click');
      openEditor('2');
      assert.match(byId('connector-reference').innerHTML, /수원역환승센터 5번 승강장/);
      assert.match(byId('connector-reference').innerHTML, /22:11/);
      assert.equal(byId('connector-minutes').value, '');
      byId('close-dialog').fire('click');
    });

    await t.test('manual coach input validates, calculates, escapes source text, and saves only that date', () => {
      openEditor('1');
      assert.equal(byId('schedule-dialog').open, true);
      assert.match(byId('dialog-description').textContent, /2026\.11\.16/);
      assert.equal(byId('connector-minutes'), null);
      byId('coach-trips').value = '20:00, 19:00';
      saveEditor();
      assert.equal(byId('schedule-error').hidden, false);
      assert.equal(byId('schedule-dialog').open, true);
      assert.match(byId('schedule-error').textContent, /도착 시각은 출발 이후/);
      // Synthetic test input is submitted to the adapter only, never shipped.
      byId('coach-trips').value = '20:00, 22:00';
      byId('coach-source').value = '시험용 <script>alert(1)</script>';
      saveEditor();
      assert.equal(byId('schedule-dialog').open, false);
      const block = routeBlock(byId('route-results').innerHTML, '1');
      assert.match(block, /route-card complete/);
      assert.match(block, /22:00/);
      assert.match(block, /충주 건국대 도착지/);
      assert.match(block, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
      assert.doesNotMatch(block, /<script>/);
      const saved = JSON.parse(storage.get('erica-homebound-v1'));
      assert.equal(Object.keys(saved).length, 1);
      assert.ok(saved['2026-11-16:1']);
      byId('travel-date').value = '2026-11-17';
      byId('travel-date').fire('change');
      assert.match(routeBlock(byId('route-results').innerHTML, '1'), /route-card complete/);
      byId('travel-date').value = '2026-11-16';
      byId('travel-date').fire('change');
      assert.match(routeBlock(byId('route-results').innerHTML, '1'), /route-card complete/);
    });

    await t.test('uses the default transfer estimate until overridden and restores it when cleared', () => {
      openEditor('2');
      assert.ok(byId('connector-minutes'));
      assert.equal(byId('connector-minutes').value, '');
      byId('coach-trips').value = '20:00, 22:00';
      saveEditor();
      assert.match(routeBlock(byId('route-results').innerHTML, '2'), /route-card complete/);
      openEditor('2');
      byId('connector-minutes').value = '40';
      saveEditor();
      assert.match(routeBlock(byId('route-results').innerHTML, '2'), /route-card complete/);
      byId('deadline').value = '21:30';
      byId('deadline').fire('change');
      assert.match(routeBlock(byId('route-results').innerHTML, '2'), /도착 희망 시각 초과/);
      byId('deadline').value = '22:00';
      byId('deadline').fire('change');
      assert.match(routeBlock(byId('route-results').innerHTML, '2'), /도착 희망 시각 충족/);
      openEditor('2');
      byId('clear-schedule').fire('click');
      assert.equal(byId('schedule-dialog').open, false);
      assert.match(routeBlock(byId('route-results').innerHTML, '2'), /route-card complete/);
      assert.match(routeBlock(byId('route-results').innerHTML, '2'), /환승 약 30분 가정/);
      assert.equal(JSON.parse(storage.get('erica-homebound-v1'))['2026-11-16:2'], undefined);
      assert.deepEqual(errors, []);
    });
  } finally {
    console.error = originalError;
    for (const [name, descriptor] of Object.entries(original)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});
