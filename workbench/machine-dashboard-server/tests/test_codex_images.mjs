import assert from "node:assert/strict";
import { configureAttachmentLimits, imageComposer } from "../web/assets/js/shared/codex-images.js";

function element() {
  return {
    value: "", children: [], setAttribute() {}, append(...nodes) { this.children = nodes; },
    focus() { this.focused = true; },
    classList: {toggle() {}, remove() {}},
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
picker.files = Array.from({length: 20}, (_, i) => ({type:"image/png", url:String(i)}));
picker.onchange();
assert.equal(input.required, false);
assert.equal(composer.read().images.length, 20);
assert.ok(composer.read().message);
input.onpaste({clipboardData:{files:[{type:"image/jpeg", url:"overflow"}]}, preventDefault() {}});
assert.equal(composer.read(), null);
assert.match(tray.children[20].title, /20 张/);
tray.children[20].onclick();
tray.children[0].onclick();
input.onpaste({clipboardData:{files:[{type:"image/jpeg", url:"paste"}]}, preventDefault() {}});
assert.equal(composer.read().images[0], "1");
assert.equal(composer.read().images.at(-1), "paste");
composer.select("a");
assert.equal(composer.read().images.length, 20);
composer.select("b");
assert.equal(composer.read().images.length, 0);
assert.ok(input.required);
composer.select("a");
assert.equal(composer.read().images.at(-1), "paste");
composer.disabled(true);
assert.ok(picker.disabled && tray.children.every(button => button.disabled));
composer.select("b");
composer.forget("a");
composer.select("a");
assert.equal(composer.read().images.length, 0);

const box = element();
box.form = element();
const textComposer = imageComposer(box, {textOnly: true});
const [filesTray] = box.controls;
function drop(files, items = []) {
  let prevented = false;
  box.form.ondrop({dataTransfer: {files, items, types: ["Files"]}, preventDefault() { prevented = true; }});
  assert.ok(prevented);
}
const textFile = text => ({
  name: "日志.txt", size: Buffer.byteLength(text), type: "text/plain",
  url: "data:text/plain;base64," + Buffer.from(text).toString("base64"),
});
const report = textFile("测试通过");
textComposer.disabled(true);
drop([report]);
assert.deepEqual(textComposer.read().files, []);
textComposer.disabled(false);
drop([], [{kind: "file", webkitGetAsEntry: () => ({isDirectory: true})}]);
assert.equal(textComposer.read(), null);
assert.match(filesTray.children[0].title, /文件夹/);
filesTray.children[0].onclick();
drop([report, {name: "photo.JPG", type: "", size: 3, url: "data:;base64,/9j/"}]);
assert.deepEqual(textComposer.read().images, ["data:image/jpeg;base64,/9j/"]);
assert.deepEqual(textComposer.read().files, [{name: report.name, data: report.url.split(",")[1]}]);
drop([{name: "binary", size: 1, url: "data:application/octet-stream;base64,/w=="}]);
assert.equal(textComposer.read(), null);
assert.match(filesTray.children[2].title, /UTF-8/);
filesTray.children[2].onclick();
assert.equal(textComposer.read().files.length, 1);
drop([textFile("😀".repeat(120000))]);
assert.equal(textComposer.read(), null);
assert.match(filesTray.children[2].title, /12 万/);
filesTray.children[0].onclick();
assert.ok(textComposer.read());
textComposer.clear();
assert.equal(textComposer.read().message, "");

configureAttachmentLimits({image_mib: 2, max_images: 1, max_files: 3, max_text_chars: 2});
const custom = element();
const local = imageComposer(custom, {textOnly: true});
local.setAgentLimits({image_mib: 1, max_images: 3, max_files: 1});
const [list, add, choose] = custom.controls;
assert.match(add.title, /每张最多 1 MiB/);
const picture = {name: "a.png", type: "image/png", url: "data:image/png;base64,dGVzdA==", size: 1024 * 1024};
choose.files = [{...picture, size: picture.size + 1}, picture, picture, textFile("中😀"), textFile("x")];
choose.onchange();
assert.equal(local.read(), null);
assert.match(list.children[0].title, /1 MiB/);
assert.match(list.children[2].title, /1 张/);
assert.match(list.children[4].title, /1 个/);
for (const index of [4, 2, 0]) list.children[index].onclick();
assert.equal(local.read().images.length, 1);
assert.equal(local.read().files.length, 1);
local.clear();
choose.files = [textFile("中😀文")];
choose.onchange();
assert.equal(local.read(), null);
assert.match(list.children[0].title, /2.*字符/);

// Clipboard images with a Windows BMP/DIB MIME are normalized to PNG before upload.
const originalCreateElement = document.createElement;
const originalCreateImageBitmap = globalThis.createImageBitmap;
const originalFileReader = globalThis.FileReader;
document.createElement = tag => tag === "canvas" ? {
  width: 0, height: 0,
  getContext() { return {drawImage() {}}; },
  toBlob(callback) { callback(new Blob(["png"], {type: "image/png"})); },
} : originalCreateElement(tag);
globalThis.createImageBitmap = async () => ({width: 1, height: 1, close() {}});
globalThis.FileReader = class {
  readAsDataURL(file) {
    this.result = file.url || "data:image/png;base64,Y29udmVydGVk";
    this.onloadend();
  }
};
const clipboardInput = element();
const clipboardComposer = imageComposer(clipboardInput);
clipboardComposer.select("clipboard");
const pasteResult = clipboardInput.onpaste({
  clipboardData: {files: [{name: "Screenshot", type: "image/bmp", size: 3}]},
  preventDefault() {},
});
assert.ok(pasteResult instanceof Promise);
await pasteResult;
assert.deepEqual(clipboardComposer.read().images, ["data:image/png;base64,Y29udmVydGVk"]);
document.createElement = originalCreateElement;
globalThis.createImageBitmap = originalCreateImageBitmap;
globalThis.FileReader = originalFileReader;

configureAttachmentLimits(null);
const unavailable = element();
const disabled = imageComposer(unavailable);
unavailable.value = "文字";
unavailable.onpaste({clipboardData:{files:[picture]}, preventDefault() {}});
assert.equal(disabled.read(), null);
assert.match(unavailable.controls[0].children[0].title, /配置无效/);
disabled.clear();
assert.equal(disabled.read().message, "文字");
configureAttachmentLimits();
