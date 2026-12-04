import assert from 'node:assert/strict';
import { mount, unmount } from '../web/assets/js/pages/intelligent-maintenance.js';

function element() {
  return {children: [], listeners: {}, style: {}, disabled: false, textContent: '',
    append(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, handler, options) {
      this.listeners[name] = handler;
      options?.signal?.addEventListener('abort', () => { delete this.listeners[name]; });
    },
    querySelectorAll(tag) {
      return this.children.flatMap(child => [...(child.tag === tag ? [child] : []), ...child.querySelectorAll(tag)]);
    },
  };
}
const elements = new Map(['status', 'history', 'toggle', 'refresh', 'previous', 'next'].map(name => ['#maintenance-' + name, element()]));
const get = name => elements.get('#maintenance-' + name);
globalThis.document = {createElement(tag) { const node = element(); node.tag = tag; return node; }};
let tick, cleared = false, enabled = true, fail = false;
const requests = [];
const record = {id: 'a'.repeat(32), feature: '<unsafe>', status: 'completed', created_at: 1,
  incident: '<script>value</script>', session_id: 'test', summary: 'fixed', files: ['module.py'], can_rollback: true};
globalThis.window = {
  confirm: () => true,
  setInterval(handler) { tick = handler; return 1; },
  clearInterval() { cleared = true; },
  async fetch(url, options) {
    requests.push({url, options});
    if (fail) return {ok: false, async json() { return {ok: false, error: 'conflict'}; }};
    if (options.method === 'POST') {
      assert.equal(options.headers['X-Workbench-Action'], 'intelligent-maintenance');
      if (url.endsWith('/settings')) enabled = JSON.parse(options.body).enabled;
      if (url.endsWith('/rollback')) { record.status = 'rolled_back'; record.can_rollback = false; }
    }
    return {ok: true, async json() { return {ok: true, enabled, items: [record], has_more: false}; }};
  },
};
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
await mount({querySelector: selector => elements.get(selector)});
assert.match(get('toggle').textContent, /暂停/);
assert.match(get('history').children[0].children[0].textContent, /<unsafe>/);
assert.equal(get('next').disabled, true);
get('toggle').listeners.click();
await settle();
assert.equal(enabled, false);
assert.match(get('toggle').textContent, /开启/);
get('history').querySelectorAll('button')[0].listeners.click();
await settle();
assert.equal(record.status, 'rolled_back');
assert.equal(get('history').querySelectorAll('button')[0].disabled, true);
fail = true;
for (let i = 0; i < 3; i++) { tick(); await settle(); }
assert.match(get('status').textContent, /conflict/);
assert.match(get('status').textContent, /暂停/);
const before = requests.length;
tick(); await settle();
assert.equal(requests.length, before);
fail = false;
get('refresh').listeners.click(); await settle();
assert.match(get('status').textContent, /1 条/);
const lastSignal = requests.at(-1).options.signal;
unmount();
assert.equal(cleared, true);
assert.equal(lastSignal.aborted, true);
assert.equal(get('toggle').listeners.click, undefined);
console.log('intelligent maintenance UI tests passed');
