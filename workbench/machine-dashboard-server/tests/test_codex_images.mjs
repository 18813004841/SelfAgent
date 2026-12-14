import assert from "node:assert/strict";
import { imageComposer } from "../web/assets/js/shared/codex-images.js";

function element() {
  return {
    value: "", setAttribute() {}, append() {},
    before(...nodes) { this.controls = nodes; },
    replaceChildren(...nodes) { this.children = nodes; },
  };
}
globalThis.document = {createElement: element};
globalThis.FileReader = class {
  readAsDataURL(file) { this.result = file.url; this.onloadend(); }
};
const input = element();
input.required = true;
const composer = imageComposer(input);
const [tray, , picker] = input.controls;
composer.select("a");
assert.ok(picker.multiple);
picker.files = Array.from({length: 25}, (_, i) => ({type:"image/png", url:String(i)}));
picker.onchange();
assert.equal(input.required, false);
assert.equal(composer.read().images.length, 25);
assert.ok(composer.read().message);
tray.children[0].onclick();
input.onpaste({clipboardData:{files:[{type:"image/jpeg", url:"paste"}]}, preventDefault() {}});
assert.equal(composer.read().images[0], "1");
assert.equal(composer.read().images.at(-1), "paste");
composer.select("a");
assert.equal(composer.read().images.length, 25);
composer.select("b");
assert.equal(composer.read().images.length, 0);
assert.ok(input.required);
