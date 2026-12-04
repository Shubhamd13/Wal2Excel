# CartSplit user guide

CartSplit splits a shared grocery order item by item, keeps a running tab of who owes whom, and only counts money everyone has agreed to.

This guide walks through CartSplit from three points of view:

* **Alex** creates a household and invites people. Alex is its **owner**.
* **Sam** is invited by Alex and joins as a **member**.
* **Kim** joins later and also starts a separate household of their own.

The names are only examples.

---

## The five ideas you need

| Idea | What it means |
|---|---|
| **Household** | A group that shares bills, such as a flat or a trip. Everyone in it sees every bill. You can belong to several households and switch between them at the top of the screen. |
| **Member** | Someone with a CartSplit account (Google sign-in) in the household. The person who created the household is its **owner**. |
| **Name on bills** | The names you tap on each item: *Alex*, *Sam*, *Jo*. A name doesn't need an account. Each member picks **which name is them**, so CartSplit knows who "you" are. |
| **Approval** | A bill only counts in **Balances** once everyone it charges has tapped **Approve split**. If anyone's amount changes afterwards, everyone is asked again. |
| **Confirmation** | A payment ("Sam paid Alex $20") only counts once the person who received it taps **Confirm**. |

### Who can do what

| | Owner | Member | Name without an account |
|---|:-:|:-:|:-:|
| See and edit every bill in the household | ✓ | ✓ | – |
| Upload bills, add people, record payments | ✓ | ✓ | – |
| Approve bills that charge them | ✓ | ✓ | not needed |
| Confirm payments made to them | ✓ | ✓ | not needed |
| Mark a bill **settled** | only bills they paid for | only bills they paid for | anyone can, for bills this name paid for |
| Invite people | ✓ | ✓ | – |
| Remove other members | ✓ | – | – |
| Create their own households | ✓ | ✓ | – |

---

## Journey 1: Alex sets up a household (owner)

1. **Sign in.** Open CartSplit and tap **Sign in with Google**.
2. **Create the household.** Give it a name ("Maple St flat") and list the people who split bills, separated by commas: `Alex, Sam, Jo`. Not everyone needs an account. Jo might be a partner who never signs in.
3. **Pick your name.** CartSplit asks **Which name is you?** Alex taps *Alex*. You can change this later under **Household → Your name on bills**.
4. **Add a bill.** Export a Walmart order with the Wal2Excel extension, then tap **Upload .xlsx** (or drag the file onto the page). Taxes, fees and the order date come in automatically. Use **+ Blank bill** for anything else.
5. **Split it.** Every item starts out split equally. On each item:
   * tap a name to include or exclude that person;
   * **By count** splits unevenly (3 apples for Alex, 4 for Sam);
   * type an exact amount in someone's **$** box to make them pay exactly that.
6. **Set who paid** at the top of the bill. A bill with no payer can't count, and the list shows it as **Who paid?**
7. **Approve it.** Below the totals, the **Approvals** card shows everyone the bill charges. Alex checks the numbers and taps **Approve split**. The card now says **Waiting for Sam**, and the bill is not in Balances yet.
8. **Invite Sam.** Tap **Household → Create invite link → Copy** and send the link to Sam. It works for 7 days. Anyone in the household can create invite links.

> **Tip (iPhone):** in Safari, tap **Share → Add to Home Screen** to use CartSplit like an app.

---

## Journey 2: Sam joins and approves (invited member)

1. **Open the link.** Sam sees *"Alex invited you to join **Maple St flat** on CartSplit."* and signs in with Google.
2. **Join.** Sam taps **Join household**. **Not now** leaves without joining, and the link still works until it expires.
3. **Pick your name.** Sam taps *Sam*. Names another member already picked aren't offered. If Sam's name isn't listed, they type it under **My name isn't listed**.
4. **See what needs you.** A red number on the **Bills** tab counts bills waiting for Sam's approval. In the bill list, those bills say **Needs your OK**.
5. **Review and approve.** Sam opens the bill. The card says *"You owe Alex $18.03"*. Sam checks the items and their own share, then taps **Approve split**.
   * Everyone has now approved, so the card turns green: **✓ Counted in Balances**.
   * If Sam disagrees, Sam can change the split instead, for example by un-ticking an item that wasn't theirs. That changes the amounts, so Alex is asked to approve again.
6. **Check Balances.** The **Balances** tab shows *"You owe Alex $18.03"* and a **Settle up** list.

---

## Journey 3: paying back

**Sam, who owes money:**

1. In **Balances → Settle up**, Sam taps **Record payment** next to *"You owe Alex"*. The amount is filled in; change it for a partial payment. Add a note such as "Venmo".
2. The payment shows **Waiting for Alex to confirm** and doesn't change any balance yet.

**Alex, who was paid:**

1. A red number appears on the **Balances** tab. Under **Needs you**, Alex sees *"Sam paid you $18.03 · did it arrive?"*
2. Alex taps **Confirm** if the money arrived. If it never did, Alex taps **Didn't get it** to remove it, and Sam still owes the full amount.
3. When everyone is square, CartSplit marks the counted bills and payments **settled** on its own and shows *"Everyone's square 🎉"*.

If Alex records the payment instead ("Sam paid me $18.03"), it counts straight away, because Alex is the one who received it.

---

## Journey 4: a bill changes after it was approved

Say Alex fixes a price after Sam approved.

* If the change **moves money** (anyone's amount, or who paid), every approval on that bill goes stale. The bill leaves Balances, the list shows **Changed: approve again**, and the card spells out what changed, for example *"Sam $20.00 → $25.00"*. Each person taps **Approve the new split**.
* If the change **doesn't move money** (renaming an item, fixing a typo, changing the date), approvals stay as they are.
* Changed your mind about a bill you approved? Tap **Withdraw** on its Approvals card. It stops counting until you approve again.

---

## Journey 5: Kim joins later and starts a household of their own

1. **Kim joins Maple St flat** through an invite link, like Sam did, and picks the name *Jo*.
2. From now on, bills that charge *Jo* need Kim's approval too. A bill that counted before Kim joined goes back to waiting until Kim approves it: until then, nobody had an account to approve for *Jo*.
3. **Kim creates "Kim & Jules"** for a separate set of bills. Either:
   * open the **household switcher** at the top (the box showing "Maple St flat") and choose **+ New household…**, or
   * go to **Household → Your households → + New household**.

   Kim becomes the owner of the new household and can invite Jules. Kim stays a member of Maple St flat, and the switcher moves between the two. Bills, people and balances are separate in each household.

Anyone can create as many households as they like, whether they were invited somewhere or not.

---

## Journey 6: people leave, or are removed

* **Leaving:** **Household → Leave household**. CartSplit first tells you if you still owe or are owed money there, or if bills are still waiting for approval. Your name stays on old bills. You need a new invite link to come back.
* **The owner leaves:** ownership passes to another member automatically.
* **The owner removes someone:** **Household → Members → Remove**. They lose access right away, and any unused invite links are cancelled so an old link can't bring them back.
* **What happens to approvals:** once someone leaves, their name counts as a name without an account, so bills no longer wait for their approval.

---

## Names without accounts

Jo, a child, or a guest can be on bills without ever signing in.

* While **every member has picked their name**, a name nobody picked belongs to no account. Bills don't wait for it, and payments to it count straight away.
* While **some member hasn't picked a name yet**, CartSplit can't know whether *Jo* is them. Bills that charge *Jo* show **Pick your name** or wait. That's why new members are asked "Which name is you?" when they join.

---

## Settling a bill by hand

**Mark settled** removes one bill from Balances, for example when it was paid back outside CartSplit. Only the person who paid for the bill can mark it settled or reopen it, because it's their money being written off. If the payer's name has no account, anyone can.

Usually you won't need it: recording payments settles bills automatically once everyone is square.

---

## Questions

**Why isn't a bill in Balances?**
Open it and look at the **Approvals** card. It's either missing a payer (**Who paid?**), waiting for someone (**Waiting for Sam**), or changed since it was approved (**Changed: approve again**). **Balances** lists them under **Needs you** (waiting for you) and **Waiting for approval** (waiting for others).

**Why is the Approve button greyed out?**
Some money on the bill isn't assigned to anyone, or fixed amounts add up to more than an item's price. The yellow warning above the items says which. Fix that first.

**Why can't I mark a bill settled?**
Only the person who paid for it can. Ask them, or record a payment instead.

**Can I undo a payment I recorded?**
Yes, until it's settled: tap **×** next to it in **Balances → Payments**. The person who recorded a payment, and the two people in it, can remove it. Settled payments stay as history.

**Do invite links expire?**
After 7 days. Create a new one from **Household → Create invite link**.

**Does it work offline?**
Yes. Edits, approvals and payments made offline are saved on your phone and sync when you're back online.

**Who can see my bills?**
Only members of that household. Each household is private to its members.
