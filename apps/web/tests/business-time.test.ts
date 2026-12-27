import assert from "node:assert/strict";
import test from "node:test";
import { beijingDate, beijingTime } from "../src/lib/business-time.ts";

test("业务时间跨周及跨年按北京时间展示，审计时间保留秒", () => {
  assert.equal(beijingTime("2026-12-27T16:00:01Z"), "2026-12-28 00:00");
  assert.equal(beijingTime("2026-12-31T15:59:59Z", true), "2026-12-31 23:59:59");
  assert.equal(beijingDate("2026-12-31T16:00:00Z"), "2027-01-01");
  assert.equal(beijingTime("2027-01-01T00:00:00+08:00", true), "2027-01-01 00:00:00");
});
