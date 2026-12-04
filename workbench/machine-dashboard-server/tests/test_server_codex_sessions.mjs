import assert from 'node:assert/strict';
import { mount, unmount } from '../web/assets/js/pages/server-codex.js';

function element() {
  return {
    style: {}, getBoundingClientRect() { return {left: 180, right: 220, top: 100, bottom: 128, width: 260, height: 110}; },
    contains(target) { return target === this; },
    showPopover() { this.popoverOpen = true; }, hidePopover() { this.popoverOpen = false; },
    textContent: '', value: '', hidden: true, disabled: false, children: [], dataset: {},
    classList: { toggle() {} }, setAttribute() {}, focus() {}, select() {},
    replaceChildren(...children) { this.children = children; },
    append(...children) {
      for (const child of children) {
        if (child.parentElement) child.parentElement.children = child.parentElement.children.filter(item => item !== child);
        child.parentElement = this;
        this.children.push(child);
      }
    },
    before() {},
    querySelectorAll() { return this.children.flatMap(row => row.children.filter(child => child.className === 'session-item')); },
  };
}
const elements = new Map();
const ids = ['actions', 'list', 'title', 'status', 'messages', 'new', 'rename', 'delete',
  'name-form', 'name', 'name-cancel', 'delete-confirm', 'delete-submit', 'delete-cancel', 'form', 'input'];
for (const id of ids) elements.set('#server-codex-' + id, element());
const get = id => elements.get('#server-codex-' + id);
const save = element(), send = element();
get('name-form').querySelector = () => save;
get('form').querySelector = () => send;
let tick, cleared = false, failRename = false, failDelete = false, pendingRead;
let deferRead = false;
let sessions = [{id: 'one', title: 'Original', messages: [{role: 'user', text: 'Request', progress: [{type: 'item.started', text: '命令：check', status: 'in_progress'}]}], running: true}];
const requests = [];
const listeners = {};
const listen = (name, callback, options) => {
  listeners[name] = callback;
  options?.signal?.addEventListener('abort', () => { delete listeners[name]; });
};
globalThis.document = { createElement: element, addEventListener: listen };
globalThis.window = {
  innerWidth: 800, innerHeight: 600, addEventListener: listen,
  setInterval: callback => (tick = callback, 1),
  clearInterval: () => { cleared = true; },
  fetch: async (url, options) => {
    requests.push([url, options]);
    const suffix = url.replace('/api/server-maintenance/codex/sessions', '');
    let data = {ok: true}, status = 200;
    if (suffix.endsWith('/rename')) {
      if (failRename) { status = 500; data = {ok: false, error: 'rename failed'}; }
      else { sessions[0].title = JSON.parse(options.body).title; data.title = sessions[0].title; }
    } else if (suffix.endsWith('/delete')) {
      if (failDelete) { status = 409; data = {ok: false, error: 'delete failed'}; }
      else sessions = [];
    } else if (suffix) {
      if (deferRead) await new Promise(resolve => { pendingRead = resolve; });
      data.session = structuredClone(sessions[0]);
    } else data.sessions = structuredClone(sessions);
    return {ok: status === 200, json: async () => data};
  },
};
const flush = () => new Promise(resolve => setImmediate(resolve));
const submit = () => get('name-form').onsubmit({preventDefault() {}});
await mount({querySelector: selector => elements.get(selector)});
assert.equal(get('actions').parentElement, get('list').children[0]);
assert.match(get('messages').children[1].children[1].textContent, /命令：check/);
assert.equal(get('rename').disabled, false);
assert.equal(get('delete').disabled, true);

// A slow background poll must not disable the rename entry.
deferRead = true;
tick();
await flush();
assert.equal(get('rename').disabled, false);
get('rename').onclick();
assert.equal(get('name-form').hidden, false);
assert.equal(get('name-form').parentElement, get('list').children[0]);
assert.equal(get('actions').hidden, true);
get('name').value = 'Renamed';
await submit();
assert.equal(get('title').textContent, 'Renamed');
assert.equal(get('list').children[0].children[0].textContent, 'Renamed');
pendingRead();
await flush();
deferRead = false;

get('rename').onclick();
get('name').value = 'Discarded';
listeners.keydown({key: 'Escape', preventDefault() {}});
assert.equal(get('name-form').hidden, true);
assert.equal(get('actions').hidden, false);
assert.equal(get('title').textContent, 'Renamed');
get('rename').onclick();
await get('list').children[0].children[0].onclick();
assert.equal(get('name-form').hidden, true);

failRename = true;
get('rename').onclick();
get('name').value = 'Failed title';
await submit();
assert.equal(get('status').textContent, 'rename failed');
assert.equal(save.disabled, false);
assert.equal(get('name-form').hidden, false);
get('name-cancel').onclick();
assert.equal(get('title').textContent, 'Renamed');

sessions[0].running = false;
tick();
await flush();
assert.equal(get('delete').disabled, false);
get('delete').onclick();
assert.equal(get('delete-confirm').hidden, false);
assert.equal(get('delete-confirm').popoverOpen, true);
assert.equal(get('delete-confirm').style.left, '228px');
assert.equal(get('delete-confirm').style.top, '100px');
window.innerWidth = 360;
window.innerHeight = 180;
listeners.resize();
assert.equal(get('delete-confirm').style.left, '8px');
assert.equal(get('delete-confirm').style.top, '62px');
window.innerWidth = 800;
window.innerHeight = 600;
listeners.resize();
assert.equal(get('delete-confirm').style.left, '228px');
listeners.keydown({key: 'Escape', preventDefault() {}});
assert.equal(get('delete-confirm').hidden, true);
get('delete').onclick();
listeners.pointerdown({target: element()});
assert.equal(get('delete-confirm').hidden, true);
get('delete').onclick();
assert.equal(requests.some(([url]) => url.endsWith('/delete')), false);
get('delete-cancel').onclick();
assert.equal(get('delete-confirm').hidden, true);
get('delete').onclick();
failDelete = true;
await get('delete-submit').onclick();
assert.equal(get('status').textContent, 'delete failed');
assert.equal(get('delete-submit').disabled, false);
assert.equal(get('delete-confirm').hidden, false);
failDelete = false;
await get('delete-submit').onclick();
assert.equal(get('list').children.length, 0);
assert.equal(get('messages').children.length, 0);
assert.equal(get('rename').disabled, true);
assert.equal(get('delete').disabled, true);
assert.equal(send.disabled, true);
assert.equal(get('new').disabled, false);
assert.match(get('status').textContent, /新建会话/);
unmount();
assert.equal(cleared, true);
assert.deepEqual(Object.keys(listeners), []);
console.log('Session controls, slow polling, failure recovery, delete confirmation and empty state: passed');
