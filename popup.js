const statusEl = document.getElementById("status");
const setStatus = (msg, isError = false) => {
  statusEl.textContent = msg;
  statusEl.className = isError ? "error" : "";
};

document.getElementById("extract").addEventListener("click", async () => {
  setStatus("Extracting…");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error("No active tab found.");

    // Run only in the top frame so we get exactly one result (and one download).
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: wal2excelExtract,
    });
    const data = injection?.result;
    if (!data) throw new Error("No order items found. Open a Walmart order details page and try again.");

    const wb = wal2excelBuildWorkbook(data);
    const bytes = XLSX.write(wb, { bookType: "xlsx", type: "array" });
    const url = URL.createObjectURL(
      new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
    );
    await chrome.downloads.download({ url, filename: wal2excelFilename(data), conflictAction: "overwrite" });

    const total = data.charges.find((c) => c.Type === "total");
    setStatus(
      `Saved ${data.items.length} items` +
        (data.unavailable.length ? ` (${data.unavailable.length} unavailable left out)` : "") +
        (total ? ` · total $${total.Amount.toFixed(2)}` : "") +
        (data.source === "page scrape" ? " · taxes/fees/date not captured (reload the order page and try again)" : "")
    );
  } catch (e) {
    console.error(e);
    setStatus(e.message || String(e), true);
  }
});
