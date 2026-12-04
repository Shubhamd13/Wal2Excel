// Build the "split" workbook in the browser (replaces the Flask /export.xlsx route).
// Uses the global XLSX from vendor/xlsx.mini.min.js.

const MONEY = '"$"#,##0.00';

function formatMoney(ws, firstCol) {
  const range = XLSX.utils.decode_range(ws["!ref"]);
  for (let r = 1; r <= range.e.r; r++) {
    for (let c = firstCol; c <= range.e.c; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell && cell.t === "n") cell.z = MONEY;
    }
  }
}

export function downloadSplitWorkbook(bill, split) {
  const people = bill.people;
  const rows = [["Product", "Qty", "Price", ...people]];
  for (const item of bill.items) {
    if (item.removed) continue;
    const shares = split.item_shares[item.id] || {};
    rows.push([item.name, item.qty, item.price, ...people.map((p) => shares[p] || 0)]);
  }
  for (const ex of bill.extras) {
    if (!ex.amount) continue;
    const shares = split.extra_shares[ex.id] || {};
    rows.push([ex.label, null, ex.amount, ...people.map((p) => shares[p] || 0)]);
  }
  const items = XLSX.utils.aoa_to_sheet(rows);
  formatMoney(items, 2);
  items["!cols"] = [{ wch: 60 }, { wch: 6 }, { wch: 10 }, ...people.map(() => ({ wch: 12 }))];

  const summaryRows = [["Person", "Items", "Tax & fees", "Total", `Owes ${bill.paid_by || ""}`.trim()]];
  for (const pp of split.per_person) summaryRows.push([pp.name, pp.subtotal, pp.extras, pp.total, pp.owes]);
  summaryRows.push([], ["Bill total", null, null, split.grand_total]);
  const summary = XLSX.utils.aoa_to_sheet(summaryRows);
  formatMoney(summary, 1);
  summary["!cols"] = [{ wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 14 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, items, "Items");
  XLSX.utils.book_append_sheet(wb, summary, "Summary");
  const safe = String(bill.name || "").replace(/[^A-Za-z0-9 _.-]/g, "").trim() || "bill";
  XLSX.writeFile(wb, `${safe} - split.xlsx`);
}
