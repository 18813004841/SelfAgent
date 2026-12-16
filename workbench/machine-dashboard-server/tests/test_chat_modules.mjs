import {test} from "node:test";
import assert from "node:assert/strict";
import {createChatController} from "../web/assets/js/shared/chat-controller.js";
import {createChatView} from "../web/assets/js/shared/chat-view.js";
import {chatJson, chatStream} from "../web/assets/js/shared/chat-http.js";
import {createPageScope} from "../web/assets/js/shared/page-scope.js";

test("pending sends are isolated by session, with no replay on failure", async () => {
  const gate = Promise.withResolvers();
  const calls = [], errors = [];
  const controller = createChatController({
    async send({message}, key) {
      calls.push([key, message]);
      if (key === "a") return gate.promise;
      if (key === "b") throw Error("failed");
      return false;
    },
    onError: (error, key) => errors.push([key, error.message]),
  });
  const draft = {message: "hello"};
  const first = controller.submit(draft, "a");
  assert.equal(await controller.submit(draft, "a"), false);
  assert.equal(await controller.submit(draft, "b"), false);
  assert.equal(await controller.submit(draft, "c"), false);
  assert.deepEqual(calls, [["a", "hello"], ["b", "hello"], ["c", "hello"]]);
  assert.deepEqual(errors, [["b", "failed"]]);
  assert.ok(controller.busy("a") && !controller.busy("b"));
  gate.resolve();
  assert.equal(await first, true);
  controller.dispose();
  assert.equal(await controller.submit(draft, "a"), false);
});

test("polls do not overlap, obsolete snapshots are ignored and scope abort stops watches", async () => {
  const timers = new Set();
  globalThis.window = {
    setInterval(fn) { timers.add(fn); return fn; },
    clearInterval(fn) { timers.delete(fn); },
  };
  const scope = createPageScope();
  const controller = createChatController({scope});
  const events = [], gate = Promise.withResolvers();
  let reads = 0;
  const old = controller.watch("task", {
    read: () => { reads++; return gate.promise; },
    apply: value => events.push(value),
  });
  await [...timers][0]();
  assert.equal(reads, 1);
  await controller.watch("task", {read: () => "new", apply: value => { events.push(value); return false; }});
  gate.resolve("stale");
  await old;
  assert.deepEqual(events, ["new"]);
  assert.equal(timers.size, 0);
  await controller.watch("list", {read: () => { throw Error("offline"); }, fail: () => true});
  assert.equal(timers.size, 1);
  scope.dispose();
  assert.equal(timers.size, 0);
});

test("network deadline cancels one request without disposing the page", async () => {
  const scope = createPageScope();
  let requests = 0;
  globalThis.window = {fetch: (_, {signal}) => {
    requests++;
    return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  }};
  await assert.rejects(chatJson(scope, "/message", {message:"test"}, {timeout:5}), /超时/);
  assert.equal(requests, 1);
  assert.equal(scope.signal.aborted, false);
  window.fetch = async () => Response.json({ok:false, error:"busy"});
  await assert.rejects(chatJson(scope, "/message"), /busy/);
  window.fetch = async () => Response.json({ok:true});
  assert.ok((await chatJson(scope, "/status")).ok);
  scope.dispose();
});

test("NDJSON handles split UTF-8, CRLF, final unterminated lines and premature EOF", async () => {
  const scope = createPageScope();
  const stream = text => new Response(new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(text)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }));
  globalThis.window = {fetch: () => stream('{"text":"检查"}\r\n\n{"text":"完成"}')};
  const events = [];
  await chatStream(scope, "/stream", {}, ({text}) => {
    events.push(text);
    return text !== "完成";
  });
  assert.deepEqual(events, ["检查", "完成"]);
  window.fetch = () => stream('{"text":"进度"}\n');
  await assert.rejects(chatStream(scope, "/stream", {}, () => true), /连接中断/);
  scope.dispose();
});

test("history follows the end and keeps earlier bubbles while the reader scrolls up", () => {
  globalThis.document = {createElement: () => ({})};
  const log = {scrollTop:0, scrollHeight:300, clientHeight:100, replaceChildren(...nodes) { this.nodes = nodes; }};
  const view = createChatView({log});
  const first = {role: "user", text: "提问"};
  view.render([first]);
  assert.equal(log.scrollTop, 300);
  log.scrollTop = 50;
  const original = log.nodes[0];
  view.render([first, {role:"assistant", text:"答复"}]);
  assert.equal(log.scrollTop, 50);
  assert.equal(log.nodes[0], original);
});
