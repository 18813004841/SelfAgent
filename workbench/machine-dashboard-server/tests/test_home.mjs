import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("普通功能区的后端百晓生在新标签页直接打开", () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const zone = html.match(/<section\b[^>]*data-zone="user"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(zone, "缺少普通功能区");
  const links = [...zone.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)]
    .filter(([, , content]) => content.includes("后端百晓生"));
  assert.equal(links.length, 1);
  const attrs = links[0][1];
  assert.match(attrs, /\bhref="http:\/\/10\.0\.19\.57:81\/"/);
  assert.match(attrs, /\btarget="_blank"/);
  assert.doesNotMatch(attrs, /\bdata-page\b/);
});
