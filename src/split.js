// Pure split logic. All internal math is in paise (integer rupees * 100).
// Public functions take rupee amounts (numbers) and return paise (integers).

export function rupeesToPaise(rupees) {
  // Round at the input boundary only. Everything downstream stays integer.
  return Math.round(Number(rupees) * 100);
}

export function paiseToRupees(paise) {
  return (paise / 100).toFixed(2);
}

// True if no one has a positive share of this item.
function hasNoSharers(item) {
  const shares = item.shares || {};
  return !Object.values(shares).some((q) => Number(q) > 0);
}

// Finds items with no one assigned. Returned so the UI can warn.
export function findUnassignedItems(items) {
  return items
    .map((it, i) => ({ index: i, item: it }))
    .filter(({ item }) => hasNoSharers(item));
}

/**
 * Compute what each person owes.
 *
 * @param {object} bill
 * @param {{id:string,name:string}[]} bill.people
 * @param {string} bill.payerId
 * @param {{name:string, price:number, shares:Object<string,number>}[]} bill.items
 *   price is in rupees. `shares` maps a person id to the number of units they
 *   consumed. Each sharer's cost = price * (their qty / sum of all qtys).
 *   A qty of 1 for everyone equals an even split.
 * @param {number} bill.tax        rupees (added)
 * @param {number} bill.tip        rupees (added)
 * @param {number} bill.discount   rupees (subtracted)
 *
 * @returns {{
 *   totalPaise: number,
 *   perPerson: {id:string, name:string, owedPaise:number, isPayer:boolean}[],
 *   unassignedItems: {index:number, item:object}[]
 * }}
 */
export function computeSplit(bill) {
  const { people, payerId, items, tax = 0, tip = 0, discount = 0 } = bill;

  const taxPaise = rupeesToPaise(tax);
  const tipPaise = rupeesToPaise(tip);
  const discountPaise = rupeesToPaise(discount);

  // Normalise each item's shares into positive-qty entries. Drop items with
  // nobody assigned (they're flagged as unassigned above and excluded from
  // the total).
  const itemsPaise = items
    .map((it) => {
      const entries = Object.entries(it.shares || {})
        .map(([id, qty]) => [id, Number(qty) || 0])
        .filter(([, qty]) => qty > 0);
      return { price: rupeesToPaise(it.price), entries };
    })
    .filter((it) => it.entries.length > 0);

  const itemsTotalPaise = itemsPaise.reduce((s, it) => s + it.price, 0);
  const totalPaise = itemsTotalPaise + taxPaise + tipPaise - discountPaise;

  // Per-person item subtotal as a float in paise. Each sharer's chunk of an
  // item is price * (their qty / total qty) — pro-rata on consumption.
  const subtotal = new Map(people.map((p) => [p.id, 0]));
  for (const it of itemsPaise) {
    const totalQty = it.entries.reduce((s, [, q]) => s + q, 0);
    for (const [sid, qty] of it.entries) {
      const share = (it.price * qty) / totalQty;
      subtotal.set(sid, (subtotal.get(sid) ?? 0) + share);
    }
  }

  // Raw per-person owed in paise (float). Tax/tip/discount scale by subtotal share.
  const feesNet = taxPaise + tipPaise - discountPaise;
  const raw = new Map();
  for (const p of people) {
    const sub = subtotal.get(p.id) ?? 0;
    const feeShare = itemsTotalPaise > 0 ? (sub / itemsTotalPaise) * feesNet : 0;
    raw.set(p.id, sub + feeShare);
  }

  // Round once using largest-remainder so the parts sum exactly to totalPaise.
  const rounded = largestRemainderRound(raw, totalPaise);

  const perPerson = people.map((p) => ({
    id: p.id,
    name: p.name,
    owedPaise: rounded.get(p.id) ?? 0,
    isPayer: p.id === payerId,
  }));

  return {
    totalPaise,
    perPerson,
    unassignedItems: findUnassignedItems(items),
  };
}

// Given a Map<id, floatValue> and an integer target, floor each value,
// then hand out the remaining units to the entries with the largest fractional
// remainder. Guarantees sum of outputs === target.
export function largestRemainderRound(rawMap, target) {
  const entries = [...rawMap.entries()].map(([id, v]) => {
    const floor = Math.floor(v);
    return { id, floor, frac: v - floor };
  });

  let assigned = entries.reduce((s, e) => s + e.floor, 0);
  let remainder = target - assigned;

  // If totals are negative (e.g. discount > bill) or remainder negative, handle both.
  if (remainder > 0) {
    // give +1 to largest fractions
    const order = [...entries].sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < remainder; i++) order[i % order.length].floor += 1;
  } else if (remainder < 0) {
    // take -1 from smallest fractions (closest to their floor)
    const order = [...entries].sort((a, b) => a.frac - b.frac);
    for (let i = 0; i < -remainder; i++) order[i % order.length].floor -= 1;
  }

  return new Map(entries.map((e) => [e.id, e.floor]));
}

// Formatted string for pasting into chat / GPay group.
export function formatSummary(result, people, payerId) {
  const payer = people.find((p) => p.id === payerId);
  const payerName = payer ? payer.name : "Payer";
  const lines = [`Bill total: ₹${paiseToRupees(result.totalPaise)}`, `Paid by: ${payerName}`, ""];
  for (const row of result.perPerson) {
    if (row.id === payerId) continue;
    lines.push(`${row.name}: ₹${paiseToRupees(row.owedPaise)}`);
  }
  return lines.join("\n");
}
