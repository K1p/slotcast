import assert from "node:assert/strict";
import { test } from "node:test";
import { planChunks } from "../src/client.js";

const MB = 1024 * 1024;
test("куски загрузки по правилам TikTok", () => {
  for (const size of [1, 4.9 * MB, 5.3 * MB, 64 * MB]) assert.deepEqual(planChunks(Math.round(size)), { chunk: Math.round(size), count: 1 });
  const big = Math.round(95.5 * MB);
  const { chunk, count } = planChunks(big);
  assert.equal(chunk, 10 * MB);
  assert.equal(count, 9);
  assert.ok(big - chunk * (count - 1) <= 128 * MB); // последний кусок
  assert.ok(count >= 1);
});
