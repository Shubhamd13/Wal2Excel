"""Dump Python reference results (billsplit/app.py) as JSON for tests/parity.test.mjs.

Usage: .venv/bin/python tests/parity_fixtures.py [xlsx files...] > fixtures.json
"""

import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "billsplit"))
import app  # noqa: E402

rng = random.Random(1234)
NAMES = ["Alex", "Priya", "Sam", "2", "Zoë", "a.b"]


def rand_shares(people):
    r = rng.random()
    if r < 0.35:
        return None
    if r < 0.7:  # on/off
        return {p: rng.choice([0, 1]) for p in people}
    return {p: rng.choice([0, 1, 2, 3, 0.5, 1.5, 7]) for p in people}


def rand_fixed(people, price):
    if rng.random() < 0.75:
        return None
    return {p: round(rng.uniform(-1, abs(price) + 2), 2) for p in rng.sample(people, rng.randint(1, len(people)))}


def rand_bill(i):
    people = rng.sample(NAMES, rng.randint(1, 4))
    items = []
    for j in range(rng.randint(0, 25)):
        price = round(rng.choice([rng.uniform(0, 30), rng.uniform(-5, 0), 0.01, 0.0, 9.99]), 2)
        items.append({"id": f"i{j}", "name": f"Item {j}", "qty": rng.randint(1, 5), "price": price,
                      "shares": rand_shares(people), "fixed": rand_fixed(people, price),
                      "removed": rng.random() < 0.1})
    extras = []
    for j in range(rng.randint(0, 4)):
        amount = round(rng.choice([rng.uniform(0, 10), -rng.uniform(0, 5), 0.0]), 2)
        extras.append({"id": f"e{j}", "label": f"Extra {j}", "amount": amount,
                       "mode": rng.choice(["proportional", "shares"]),
                       "shares": rand_shares(people), "fixed": rand_fixed(people, amount)})
    return app.normalize_bill({
        "id": f"b{i}", "name": f"Bill {i}", "people": people, "items": items, "extras": extras,
        "paid_by": rng.choice(people + [None]), "settled": rng.random() < 0.2,
    })


def main():
    bills = [rand_bill(i) for i in range(400)]
    store = app.load_store()
    bills += list(store["bills"].values())

    workbooks = []
    for path in sys.argv[1:]:
        parsed = app.parse_workbook(Path(path).read_bytes())
        for it in parsed["items"]:
            it.pop("id")
        workbooks.append({"path": path, "parsed": parsed})

    # Balances over random groups of bills that share people.
    groups = [bills[k:k + 12] for k in range(0, 400, 12)] + [list(store["bills"].values())]

    json.dump({
        "bills": [{"bill": b, "split": app.compute_split(b)} for b in bills],
        "balances": [{"bills": g, "result": app.compute_balances({"bills": {b["id"]: b for b in g}})} for g in groups],
        "workbooks": workbooks,
    }, sys.stdout)


if __name__ == "__main__":
    main()
