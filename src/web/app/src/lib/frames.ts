// The recording of a phone's screen as it comes (src/core/qa/stream.ts writes it): before each picture its length, whether
// it is a key picture, and its time.
export interface Frame { at: number; key: boolean; data: Uint8Array }
const HEAD = 13;

/** Takes the whole pictures out of what has arrived, and keeps the rest for the next piece. */
export function reader(): (piece: Uint8Array) => Frame[] {
  let rest = new Uint8Array(0);
  return (piece) => {
    const all = new Uint8Array(rest.length + piece.length), out: Frame[] = [];
    all.set(rest); all.set(piece, rest.length);
    const view = new DataView(all.buffer);
    let pos = 0;
    while (pos + HEAD <= all.length && pos + HEAD + view.getUint32(pos) <= all.length) {
      const end = pos + HEAD + view.getUint32(pos);
      out.push({ at: view.getFloat64(pos + 5), key: view.getUint8(pos + 4) === 1, data: all.slice(pos + HEAD, end) });
      pos = end;
    }
    rest = all.slice(pos);
    return out;
  };
}

/** What a decoder is told about the pictures: three numbers at the start of their description. */
export function codecOf(key: Uint8Array): string | undefined {
  for (let i = 0; i + 6 < key.length; i++) if (key[i] === 0 && key[i + 1] === 0 && key[i + 2] === 1 && (key[i + 3]! & 31) === 7) return `avc1.${[...key.slice(i + 4, i + 7)].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  return undefined;
}
