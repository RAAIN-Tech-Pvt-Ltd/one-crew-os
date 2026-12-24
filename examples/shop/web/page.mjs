const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** The basket as a page. */
export function page({ basket, cents }) {
  const rows = basket.map((item) => `<li>${item.count} x ${escape(item.name)}</li>`).join('');
  return `<!doctype html><html lang="en"><title>Shop</title><h1>Your basket</h1><ul>${rows}</ul><p>${(cents / 100).toFixed(2)}</p></html>`;
}
