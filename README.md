# Walmart → Excel Chrome Extension

Download a Walmart order straight into an Excel file, with no copy-and-paste needed. Then split the bill with your household in **CartSplit**, the included web app (hosted free on Firebase).

---

## Installation (Developer Mode)

1. **Clone this repository**

   ```bash
   git clone https://github.com/<your-username>/walmart-to-excel.git
   cd walmart-to-excel
   ```

2. **Open Chrome’s Extensions page**

   ```
   chrome://extensions/
   ```

3. **Enable Developer mode**

   Toggle the **Developer mode** switch in the top‑right corner.

4. **Load the extension**

   * Click **Load unpacked**.  
   * Select the folder you just cloned (`walmart-to-excel/`).

Chrome will add the extension immediately. Pin it to your toolbar for quick access.

---

## Usage

1. Open an order's details page on walmart.com (Account → Purchase history → an order).
2. Click the extension icon, then **Extract and Download**. You get `Walmart-Order-<id>.xlsx` with three sheets:
   * **Items**: what you were actually charged for (Product, Quantity, Price, Status, Note). The order summary (date, fees, taxes, total) is shown on the right.
   * **Unavailable**: out-of-stock or cancelled items, which were not charged.
   * **Order**: order number, date, subtotal, fees, taxes, tip and total.

---

## CartSplit web app (Firebase)

CartSplit is the hosted version of Bill Split: sign in with Google, upload the `.xlsx` the extension downloaded, and split it with your household. Everyone in the household sees the same bills, and edits show up live. A bill only counts in Balances once everyone it charges approves its split, and a payment once the person paid confirms it.

**Using CartSplit:** see the [user guide](docs/USER-GUIDE.md), which walks through it as the household owner, an invited member, and someone who joins later and starts their own household. It runs on Firebase's free Spark plan: a static site on Firebase Hosting, Google sign-in through Firebase Auth, and Firestore for storage. There is no server, and all split math runs in the browser.

| Part | Files |
|---|---|
| Page and styles | `web/index.html`, `web/style.css` |
| App entry: sign-in, invites, which household is open | `web/js/app.js` |
| Shared state and DOM helpers | `web/js/core.js` |
| Bill list and editor, saving | `web/js/bill-view.js` |
| Balances, payments, "which name is you" | `web/js/balances.js` |
| Who has to approve a bill or confirm a payment | `web/js/approval.js` |
| Household dialog | `web/js/household.js` |
| Tabs, phone layout, install prompts | `web/js/layout.js` |
| Import (the Excel library loads only on import/export) | `web/js/import.js` |
| Split math (ported from `app.py`, integer cents) | `web/js/split.js` |
| `.xlsx` import and export (SheetJS) | `web/js/parse.js`, `web/js/export.js` |
| Auth and Firestore | `web/js/db.js` |
| Security rules | `firestore.rules` |
| Tests | `tests/parity.test.mjs` (JS vs. the Python on random and real bills), `tests/balances.test.mjs` (payments), `tests/approval.test.mjs` (approvals, confirmations), `tests/rules.test.mjs` |

**Data:** `groups/{id}` is a household (members, default people, and which bill name each member picked as theirs). `groups/{id}/bills/{billId}` holds one bill, in the same shape as `store.json`, plus `approvals: {uid: {sig, at}}`. `sig` records who paid and what everyone else owes; an approval counts only while the bill still matches it, so any change to someone's amount or the payer asks everyone again. Each member writes only their own approval, and saving a bill never touches them. `groups/{id}/payments/{id}` records money paid back; it counts once the person paid confirms it (`confirmed_by`), until everyone is square. `groups/{id}/invites/{code}` holds invite links, which expire after 7 days. Only members can read or write a household. Someone joins only by opening an invite link, which shows the household name and who sent it, and then confirming. The household's creator is its **owner**: the owner can remove members, which also cancels any invite links that haven't been used. If the owner leaves, ownership passes to another member. Anyone signed in can create more households, including members who joined someone else's.

### Develop locally (emulators, nothing touches the real project)

Needs Node 20+ and Java 11+. If your system Node is older (e.g. Ubuntu's apt Node 18), install Node 22 with [nvm](https://github.com/nvm-sh/nvm). It installs into your home folder, so `npm i -g` works without sudo:

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
# open a new terminal, then:
nvm install 22
npm i -g firebase-tools
```

```bash
npm install
npm test               # split math (parity with billsplit/app.py), payments, approvals
npm run test:rules     # Firestore security rules
npm run dev            # http://127.0.0.1:5000 (emulator UI at :4000)
```

On `localhost` the app uses the Auth and Firestore emulators (project `demo-cartsplit`), and sign-in uses fake accounts.

**Personal data:** order exports (`Walmart-Order-*.xlsx`, `ExtractedData*.xlsx`), saved Walmart pages and `billsplit/data/` hold real names, addresses and order numbers. They're gitignored; keep it that way. The parity test uses whichever exports are on your machine and skips them when there are none.

### First deploy

1. With Node 20+ (see above), install the CLI and log in: `npm i -g firebase-tools && firebase login`
2. Create the project. The ID must be unique, so if it's taken try `cartsplit-<something>`:
   `firebase projects:create cartsplit --display-name CartSplit`
3. In the [Firebase console](https://console.firebase.google.com/), for that project:
   * **Authentication → Get started → Sign-in method → Google → Enable**
   * **Firestore Database → Create database → Standard edition**, in production mode. The location is permanent; `nam5` (US) is a good default.
4. Point this folder at the project: `firebase use --add` (choose it, and set the alias to `default`). This writes `.firebaserc`, which is gitignored because project IDs often contain a name.
5. `npm run deploy` deploys the site and security rules to `https://<project-id>.web.app`.
6. Open the site, sign in, and create your household. Use **Household → Import old store.json** to bring over bills from the local app, then **Create invite link** and send it to the people you split with.

The web config is served by Hosting at `/__/firebase/init.json`, so no keys are committed.

---

## Bill Split web app (localhost, legacy)

This will be removed once everything has moved to CartSplit.

A small local site that reads the files the extension downloads and helps you split the bill.

```bash
./run.sh        # → http://127.0.0.1:5050
```

The first run creates a `.venv/` with Flask and openpyxl, so it works no matter which conda or pyenv Python is active. On Ubuntu, if the venv can't be created, run `sudo apt install python3-venv`.

* **Import**: click **Import from Downloads** (scans `~/Downloads` for `Walmart-Order-*.xlsx` / `ExtractedData*.xlsx` and skips orders already imported), use **Upload .xlsx**, or drag and drop the file onto the page. Taxes, fees and the order date come in automatically, and the bill total is checked against what Walmart charged.
* **Splitting an item**: every item starts out split equally. On each row you can:
  * click a person's name to include or exclude them;
  * use **By count** to split unevenly, e.g. 3 apples for you and 4 for Sam (any ratio: 1 and 2 means ⅓ and ⅔);
  * type an exact amount in someone's **$** box (e.g. Sam pays $1.00). The rest is split between the others by their shares. The amount stays fixed until you edit it or click × to remove it;
  * use **Equal** to reset the row.

  Clicking a name in the column header toggles that person for every item shown (use the filter box to narrow the list first).
* **Tax, fees and discounts**: each charge has the same controls. *Items' cost* splits it in proportion to what each person's items cost (good for tax). *Shares* splits it by the row's own shares. Use negative amounts for discounts.
* **Removed items**: × moves an item to the **Removed items** list (with Undo). From there you can restore it or delete it for good. Items Walmart marked unavailable start out in that list.
* **Totals**: each table has a per-person total row, and a **Totals** table at the end shows each person's items, tax & fees, total and what they owe.
* **Paid by / Settled**: pick who paid. The **Balances** tab nets out every unsettled bill and tells you who pays whom.
* **Export split .xlsx**: downloads a per-item and per-person breakdown.

Options (environment variables): `PORT` (default 5050), `BILLSPLIT_IMPORT_DIR` (default `~/Downloads`), `BILLSPLIT_DATA_DIR` (default `billsplit/data`).

---

## Architecture

```mermaid
flowchart LR
  subgraph Chrome["Chrome"]
    WP["Walmart order page<br/>(walmart.com/orders/&lt;id&gt;)"]
    subgraph EXT["Wal2Excel extension"]
      POP["popup.html / popup.js"]
      EXJS["extractor.js<br/>wal2excelExtract()"]
      XLSXLIB["libs/xlsx.mini.min.js<br/>(SheetJS)"]
    end
    UI["Bill Split UI<br/>billsplit/static (HTML/CSS/JS)"]
  end

  DL[("~/Downloads<br/>Walmart-Order-&lt;id&gt;.xlsx")]

  subgraph SRV["Local Flask server (127.0.0.1:5050)"]
    API["billsplit/app.py<br/>REST API + split math"]
    STORE[("billsplit/data/store.json")]
  end

  POP -- "chrome.scripting<br/>executeScript" --> EXJS
  EXJS -- "reads __NEXT_DATA__ JSON<br/>(falls back to DOM)" --> WP
  EXJS -- "items, unavailable,<br/>charges, order info" --> POP
  POP -- "build workbook" --> XLSXLIB
  POP -- "chrome.downloads" --> DL
  UI -- "fetch /api/*" --> API
  API -- "Import from Downloads" --> DL
  UI -- "upload / drag & drop" --> API
  API -- "read / atomic write" --> STORE
```

| Part | Files | Role |
|---|---|---|
| Extension | `manifest.json`, `popup.*`, `extractor.js`, `libs/` | Extracts an order from the open Walmart tab and saves it as `.xlsx`. |
| Server | `billsplit/app.py` | Parses `.xlsx` exports, stores bills, and computes every split (all money math is in integer cents, and leftover pennies are distributed so shares add up exactly). |
| Web UI | `billsplit/static/` | Vanilla JS single page: edit the bill locally, send it to the server, show the computed split. |
| Storage | `billsplit/data/store.json` | One JSON file (see [Storage](#storage)). |

## Data flow

```mermaid
sequenceDiagram
  autonumber
  actor U as You
  participant W as Walmart order page
  participant E as Extension
  participant D as ~/Downloads
  participant B as Bill Split UI
  participant S as Flask app.py
  participant F as store.json

  U->>E: Click "Extract and Download"
  E->>W: Run wal2excelExtract() in the tab
  alt embedded order data matches the URL
    W-->>E: __NEXT_DATA__ order JSON
  else data is from a previous page (in-app navigation)
    E->>W: fetch(location.href) and parse its __NEXT_DATA__
  else no order data
    E->>W: scrape item tiles from the DOM (no taxes/fees)
  end
  E->>D: Walmart-Order-{id}.xlsx (Items, Unavailable, Order)

  U->>B: Import from Downloads / upload
  B->>S: POST /api/import-downloads or /api/bills
  S->>D: read .xlsx (skip if same file hash or order id)
  S->>F: save new bill
  S-->>B: bill + computed split

  loop every edit (toggle, count, fixed $, price, ...)
    B->>B: update local bill and redraw
    B->>S: PUT /api/bills/{id} (whole editable bill)
    S->>S: normalize_bill() and compute_split()
    S->>F: atomic write
    S-->>B: split only (per-item shares, per-person totals)
  end

  U->>B: Balances tab
  B->>S: GET /api/balances
  S-->>B: net per person + who pays whom
```

## Storage

There is no database server. Everything lives in one JSON file, `billsplit/data/store.json`. It is read on every request and written atomically (temp file + rename) on every change, behind a lock. For one person or one household on one machine, that is simpler than a database and easy to back up or inspect. Moving to SQLite would make sense if several people edit at once or the history grows large.

```text
store.json
├── people: ["Alex", "Sam"]            # default people for new bills
└── bills: { <bill id>: Bill }

Bill
├── id, name, date, created_at, settled, paid_by
├── source, hash, order_id                    # used to skip re-imports
├── walmart: { order_number, subtotal, total } # used for the "matches Walmart total" check
├── people: ["Alex", "Sam"]
├── items: [Item]
└── extras: [Extra]                            # tax, fees, tip, discounts

Item                                           Extra
├── id, name, qty, note, price                 ├── id, label, amount
├── shares: null | {person: count}             ├── mode: "proportional" | "shares"
├── ratio: bool   (UI: show count boxes)       ├── shares / ratio / fixed  (same as Item)
├── fixed: null | {person: dollars}
└── removed: bool, removed_reason
```

How one row is split (`split_row` in `app.py`): people with a **fixed** amount pay exactly that. The remainder is divided between everyone else in proportion to their **shares**, where `null` means everyone equally. *Items' cost* charges use each person's item subtotal as the weights. Any remainder nobody covers, or any excess when fixed amounts are more than the price, is flagged in the UI.

### API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/state` | Bill list, default people, import folder |
| PUT | `/api/people` | Set default people |
| POST | `/api/bills` | Upload an `.xlsx` (multipart `file`) |
| POST | `/api/import-downloads` | Import new exports from the import folder |
| POST | `/api/bills/blank` | Create an empty bill |
| GET | `/api/bills/<id>` | Bill + computed split |
| PUT | `/api/bills/<id>` | Save the bill's editable fields, returns the new split |
| DELETE | `/api/bills/<id>` | Delete a bill |
| GET | `/api/bills/<id>/export.xlsx` | Download the split as Excel |
| GET | `/api/balances` | Net balances and settle-up transfers across unsettled bills |

---

## Contributing

Pull requests are welcome! Fork the repo, create a feature branch, and open a PR when ready.

---

## License

MIT – see [`LICENSE`](LICENSE) for details.  
*Not affiliated with Walmart Inc.*
