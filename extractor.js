// Shared by popup.js. `wal2excelExtract` is injected into the Walmart tab via
// chrome.scripting.executeScript({ func }), so it must stay fully self-contained
// (no references to anything outside its own body). `wal2excelBuildWorkbook` runs
// in the popup and turns the extracted data into an .xlsx workbook.

/* eslint-disable no-unused-vars */
async function wal2excelExtract() {
  const UNAVAILABLE = /UNAVAILABLE|CANCEL|NIL_?PICK|OUT_OF_STOCK|NOT_AVAILABLE/i;
  const urlId = (location.pathname.match(/\/orders\/(\d+)/) || [])[1] || null;

  const titleCase = (s) =>
    String(s || "").replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

  const parseMoney = (s) => {
    if (s == null) return null;
    const neg = /^\s*-|\(.*\)/.test(s);
    const n = parseFloat(String(s).replace(/[^0-9.]/g, ""));
    return isNaN(n) ? null : neg ? -n : n;
  };

  const orderFromNextData = (jsonText) => {
    try {
      const order = JSON.parse(jsonText)?.props?.pageProps?.initialData?.data?.order;
      // Only trust it when it is the order in the URL (it can belong to a previous page).
      return order && (!urlId || String(order.id) === urlId) ? order : null;
    } catch (e) {
      return null;
    }
  };

  // ---- 1. Structured order data that Walmart embeds in the page (most reliable) ----
  async function findOrder() {
    const el = document.getElementById("__NEXT_DATA__");
    const order = el && orderFromNextData(el.textContent);
    if (order || !urlId) return order;
    // Opening an order from the order list switches pages without a reload, so the embedded
    // data is still the previous page's. Re-fetch this order's page to get its own data.
    try {
      const res = await fetch(location.href, { credentials: "include" });
      const html = await res.text();
      const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      return m ? orderFromNextData(m[1]) : null;
    } catch (e) {
      return null;
    }
  }

  function fromOrder(order) {
    const groups = Object.keys(order)
      .filter((k) => /^groups/.test(k) && Array.isArray(order[k]))
      .flatMap((k) => order[k]);

    const items = [];
    const unavailable = [];

    const toRow = (it, fallback, status) => {
      const src = it.productInfo ? it : fallback || it;
      const price = src.priceInfo?.linePrice?.value ?? parseMoney(src.priceInfo?.linePrice?.displayValue);
      const note = (src.priceInfo?.additionalLines || [])
        .map((l) => [l.name, l.value].filter(Boolean).join(" "))
        .join("; ");
      return {
        Product: src.productInfo?.name || "Unknown item",
        Quantity: src.quantity ?? it.quantity ?? 1,
        Price: price ?? 0,
        Status: status,
        Note: note,
      };
    };

    for (const g of groups) {
      const byId = Object.fromEntries((g.items || []).map((i) => [String(i.id), i]));
      const seen = new Set();
      for (const sg of g.subGroups || []) {
        const sgUnavailable = UNAVAILABLE.test(sg.title || "");
        for (const cat of sg.categories || []) {
          const bad = sgUnavailable || UNAVAILABLE.test(cat.type || "");
          const status = bad ? "Unavailable" : titleCase(cat.type === "REGULAR" ? "Shopped" : cat.type);
          for (const ci of cat.items || []) {
            seen.add(String(ci.id));
            (bad ? unavailable : items).push(toRow(ci, byId[String(ci.id)], status));
          }
        }
      }
      // Groups without sub-groups (or items not in any category) are charged as-is.
      for (const it of g.items || []) {
        if (!seen.has(String(it.id))) items.push(toRow(it, null, "Ordered"));
      }
    }

    const pd = order.priceDetails || {};
    const charges = [];
    const add = (type, row, alwaysNegative = false) => {
      if (!row) return;
      const v = row.value ?? parseMoney(row.displayValue);
      if (v == null) return;
      if (v === 0 && !["subtotal", "tax", "total"].includes(type)) return; // e.g. "Free delivery"
      charges.push({ Label: row.label || titleCase(type), Amount: alwaysNegative ? -Math.abs(v) : v, Type: type });
    };
    add("subtotal", pd.subTotal);
    for (const f of pd.fees || []) add("fee", f);
    for (const d of pd.discounts || []) add("discount", d, true);
    add("tax", pd.taxTotal);
    for (const d of pd.donations || []) add("fee", d);
    add("tip", pd.driverTip);
    add("total", pd.grandTotalWithTips || pd.grandTotal);

    return {
      source: "page data",
      order: {
        id: order.id || null,
        displayId: order.displayId || order.id || null,
        date: order.orderDate || null,
        title: order.title || null,
      },
      items,
      unavailable,
      charges,
    };
  }

  // ---- 2. Fallback: scrape the rendered item tiles (no taxes/fees/date) ----
  function fromDom() {
    const items = [];
    const unavailable = [];
    document.querySelectorAll('[data-testid="itemtile-stack"]').forEach((tile) => {
      const name = tile.querySelector('[data-testid="productName"] span')?.textContent.trim();
      const priceText = tile.querySelector('[data-testid="line-price"] span')?.textContent.trim();
      const qtyText = tile.querySelector(".bill-item-quantity")?.textContent.replace(/^\s*Qty/i, "").trim() || "1";
      if (!name || !priceText) return;
      const m = qtyText.match(/^(\d+(?:\.\d+)?)\s*(.*)$/);

      // Items live under section headers like "16 items delivered" / "2 unavailable items".
      let section = "";
      for (let el = tile.parentElement; el && !section; el = el.parentElement) {
        const toggle = el.querySelector(':scope > div > [data-automation-id="items-toggle-link"]');
        if (toggle) section = toggle.parentElement.textContent.trim();
      }
      const label = tile.closest('[data-testid^="category-accordion-"]')?.querySelector('[data-testid="category-label"]')?.textContent.trim();
      const bad = UNAVAILABLE.test(section.replace(/\s+/g, "_"));
      const row = {
        Product: name,
        Quantity: m ? Number(m[1]) : qtyText,
        Price: parseMoney(priceText) ?? 0,
        Status: bad ? "Unavailable" : (label || "").replace(/^\d+\s*/, "") || "Ordered",
        Note: m ? m[2] : "",
      };
      (bad ? unavailable : items).push(row);
    });
    return { source: "page scrape", order: { id: urlId, displayId: urlId, date: null, title: null }, items, unavailable, charges: [] };
  }

  const order = await findOrder();
  const result = order ? fromOrder(order) : fromDom();
  return result.items.length || result.unavailable.length ? result : null;
}

function wal2excelBuildWorkbook(data) {
  const wb = XLSX.utils.book_new();
  const itemCols = ["Product", "Quantity", "Price", "Status", "Note"];
  const o = data.order || {};

  // Items sheet, with a human-readable order summary to the right (columns G:H) so the
  // date, fees, taxes and total are visible without switching tabs.
  const items = XLSX.utils.json_to_sheet(data.items, { header: itemCols });
  const summary = [
    ["Order details", ""],
    ["Order number", o.displayId || ""],
    ["Order date", o.date ? String(o.date).slice(0, 10) : ""],
    ...data.charges.map((c) => [c.Label, c.Amount]),
  ];
  if (data.unavailable.length) summary.push(["Unavailable (not charged)", `${data.unavailable.length} item(s), see Unavailable tab`]);
  if (!data.charges.length) summary.push(["Taxes / fees", "not captured: reload the order page and extract again"]);
  XLSX.utils.sheet_add_aoa(items, summary, { origin: "G1" });
  items["!cols"] = [{ wch: 60 }, { wch: 9 }, { wch: 9 }, { wch: 16 }, { wch: 22 }, { wch: 3 }, { wch: 26 }, { wch: 18 }];
  XLSX.utils.book_append_sheet(wb, items, "Items");

  if (data.unavailable.length) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.unavailable, { header: itemCols }), "Unavailable");
  }

  // Machine-readable order info (used by the Bill Split app).
  const orderRows = [
    { Label: "Order ID", Amount: o.id || "", Type: "info" },
    { Label: "Order number", Amount: o.displayId || "", Type: "info" },
    { Label: "Order date", Amount: o.date || "", Type: "info" },
    { Label: "Title", Amount: o.title || "", Type: "info" },
    { Label: "Extracted from", Amount: data.source, Type: "info" },
    ...data.charges,
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(orderRows, { header: ["Label", "Amount", "Type"] }), "Order");
  return wb;
}

function wal2excelFilename(data) {
  const id = data.order?.id;
  return id ? `Walmart-Order-${id}.xlsx` : "ExtractedData.xlsx";
}
