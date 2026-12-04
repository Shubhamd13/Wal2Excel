// Checks that the JS port (web/js/split.js, web/js/parse.js) gives exactly the same results as
// the original Python (billsplit/app.py) on random bills, the real store.json, and real exports.
//   node --test tests/parity.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { webcrypto } from "node:crypto";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";

if (!globalThis.crypto) globalThis.crypto = webcrypto; // Node 18

const { computeSplit, computeBalances, normalizeBill, toCents } = await import("../web/js/split.js");
const { parseWorkbook } = await import("../web/js/parse.js");
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// SheetJS is a browser script that defines a global `XLSX`; load it the same way here.
const XLSX = vm.runInNewContext(readFileSync(path.join(ROOT, "libs/xlsx.mini.min.js"), "utf8") + ";XLSX", {});
const PY = existsSync(path.join(ROOT, ".venv/bin/python")) ? path.join(ROOT, ".venv/bin/python") : "python3";

// Real exports are personal data and aren't committed: use whichever are on this machine.
const xlsxFiles = [path.join(ROOT, "ExtractedData.xlsx")].filter(existsSync);
const dl = path.join(os.homedir(), "Downloads");
if (existsSync(dl)) {
  for (const f of readdirSync(dl)) if (/^(Walmart-Order-|ExtractedData).*\.xlsx$/.test(f)) xlsxFiles.push(path.join(dl, f));
}

const fx = JSON.parse(execFileSync(PY, [path.join(ROOT, "tests/parity_fixtures.py"), ...xlsxFiles], { maxBuffer: 1 << 28 }));

// Python dicts and JS objects can order keys differently; compare with sorted keys.
const canon = (v) =>
  Array.isArray(v) ? v.map(canon)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]))
  : v;

test(`computeSplit matches Python on ${fx.bills.length} bills`, () => {
  for (const { bill, split } of fx.bills) {
    const js = computeSplit(normalizeBill(structuredClone(bill)));
    assert.deepEqual(canon(js), canon(split), `bill ${bill.id}`);
  }
});

test(`computeBalances matches Python on ${fx.balances.length} groups`, () => {
  for (const { bills, result } of fx.balances) {
    assert.deepEqual(canon(computeBalances(bills.map((b) => normalizeBill(structuredClone(b))))), canon(result));
  }
});

test(`parseWorkbook matches Python on ${fx.workbooks.length} exports`, () => {
  for (const { path: p, parsed } of fx.workbooks) {
    const js = parseWorkbook(XLSX, readFileSync(p));
    for (const it of js.items) delete it.id;
    // Python items have no `fixed` key at parse time; normalize adds it later.
    for (const it of js.items) delete it.fixed;
    assert.deepEqual(canon(js), canon(parsed), p);
  }
});

test("split parts always add up to the row amount when everyone is included", () => {
  for (const { bill } of fx.bills) {
    const b = normalizeBill(structuredClone(bill));
    const s = computeSplit(b);
    for (const item of b.items.filter((i) => !i.removed)) {
      const sum = Object.values(s.item_shares[item.id]).reduce((a, c) => a + Math.round(c * 100), 0);
      const left = Math.round((s.leftovers[item.id] || 0) * 100);
      assert.equal(sum + left, toCents(item.price), `bill ${b.id} item ${item.id}`);
    }
  }
});
