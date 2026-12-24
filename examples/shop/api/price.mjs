/** The price of a basket in cents, after a discount given in percent. */
export function total(items, discountPercent = 0) {
  const sum = items.reduce((cents, item) => cents + item.cents * item.count, 0);
  return sum - discountPercent;
}
