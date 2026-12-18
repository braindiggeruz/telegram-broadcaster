// Bounded OLE2/BIFF8 reader for tabular values only. Never open external links,
// macros, objects or cached formula results. Reject unsupported layouts atomically.
export function readXls(input: ArrayBuffer) {
  const fail = (): never => {
    throw Error("Нужен незашифрованный Excel 97–2003 без формул или XLSX/CSV");
  };
  const data = new Uint8Array(input),
    view = new DataView(input);
  const u = (o: number) => view.getUint32(o, true);
  if (
    input.byteLength < 512 ||
    input.byteLength > 5242880 ||
    u(0) !== 0xe011cfd0 ||
    u(4) !== 0xe11ab1a1 ||
    u(44) > 109
  )
    fail();
  const size = 2 ** view.getUint16(30, true);
  if (![512, 4096].includes(size) || view.getUint16(32, true) !== 6) fail();
  const sector = (i: number) => {
    if ((i + 2) * size > data.length) fail();
    return data.subarray((i + 1) * size, (i + 2) * size);
  };
  function ints(b: Uint8Array) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return Array.from({ length: b.length / 4 }, (_, i) =>
      v.getUint32(4 * i, true)
    );
  }
  const fat = Array.from({ length: u(44) }, (_, i) =>
    ints(sector(u(76 + 4 * i)))
  ).flat();
  function chain(first: number, table = fat, mini?: Uint8Array) {
    const seen = new Set<number>(),
      chunks: Uint8Array[] = [];
    let total = 0;
    for (let i = first; i !== 0xfffffffe; i = table[i]) {
      if (i >= table.length || seen.has(i)) fail();
      seen.add(i);
      const part = mini ? mini.subarray(i * 64, i * 64 + 64) : sector(i);
      total += part.length;
      if (!part.length || total > data.length) fail();
      chunks.push(part);
    }
    const result = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      result.set(c, at);
      at += c.length;
    }
    return result;
  }
  const dir = chain(u(48)),
    dv = new DataView(dir.buffer),
    utf = new TextDecoder("utf-16le");
  let book: Uint8Array | undefined;
  for (let off = 128; off + 128 <= dir.length; off += 128) {
    if (
      dir[off + 66] !== 2 ||
      !/^Workbook\0/i.test(utf.decode(dir.subarray(off, off + 64)))
    )
      continue;
    const length = dv.getUint32(off + 120, true),
      start = dv.getUint32(off + 116, true);
    const body =
      length >= 4096
        ? chain(start)
        : chain(start, ints(chain(u(60))), chain(dv.getUint32(116, true)));
    if (length > body.length) fail();
    book = body.subarray(0, length);
    break;
  }
  if (!book) return fail();
  const b = book,
    v = new DataView(b.buffer, 0, b.length),
    word = (o: number) => v.getUint16(o, true),
    long = (o: number) => v.getUint32(o, true);
  const strings: string[] = [],
    sheets: { name: string; rows: string[][] }[] = [];
  const decode = (o: number, len: number, wide: boolean) =>
    wide
      ? utf.decode(b.subarray(o, o + 2 * len))
      : String.fromCharCode(...b.subarray(o, o + len));
  const rk = (at: number) => {
    const bits = long(at),
      buf = new DataView(new ArrayBuffer(8));
    buf.setUint32(4, bits & ~3, true);
    return String(
      (bits & 2 ? bits >> 2 : buf.getFloat64(0, true)) / (bits & 1 ? 100 : 1)
    );
  };
  let current: string[][] | undefined,
    total = 0;
  function put(r: number, c: number, value: string) {
    if (
      !current ||
      r > 10000 ||
      c >= 64 ||
      ++total > 640064 ||
      value.length > 2000
    )
      return fail();
    const row = (current[r] ??= []);
    while (row.length <= c) row.push("");
    row[c] = value;
  }
  if (word(0) !== 0x809 || word(4) !== 0x600) fail();
  for (let p = 0; p + 4 <= b.length; ) {
    const type = word(p),
      o = p + 4;
    let end = o + word(p + 2);
    if (end > b.length) fail();
    if (type === 0x2f || type === 6 || type === 0x205 || type === 0x204) fail();
    if (type === 0xfc) {
      const count = long(o + 4);
      if (count > 300000) fail();
      let pos = o + 8;
      const more = () => {
        if (word(end) !== 0x3c || !word(end + 2)) fail();
        pos = end + 4;
        end = pos + word(end + 2);
        if (end > b.length) fail();
      };
      for (let j = 0; j < count; j++) {
        if (pos === end) more();
        const len = word(pos),
          flags = b[pos + 2];
        pos += 3;
        if (flags & ~1 || len > 2000 || pos > end) fail();
        let wide = !!(flags & 1),
          s = "";
        while (s.length < len) {
          if (pos === end) {
            more();
            wide = !!(b[pos++] & 1);
          }
          const n = Math.min(
            len - s.length,
            Math.floor((end - pos) / (wide ? 2 : 1))
          );
          if (n <= 0) fail();
          s += decode(pos, n, wide);
          pos += n * (wide ? 2 : 1);
        }
        strings.push(s);
      }
    } else if (type === 0x809 && word(o + 2) === 0x10) {
      current = [];
      if (sheets.length >= 32) fail();
      sheets.push({ name: `Лист ${sheets.length + 1}`, rows: current });
    } else if (type === 10) current = undefined;
    else if (current && [0xfd, 0x203, 0x27e, 0xbd].includes(type)) {
      const r = word(o),
        c = word(o + 2);
      if (type === 0xbd) {
        for (let x = o + 4, i = c; x + 6 <= end - 2; x += 6, i++)
          put(r, i, rk(x + 2));
      } else
        put(
          r,
          c,
          type === 0xfd
            ? (strings[long(o + 6)] ?? fail())
            : type === 0x203
              ? String(v.getFloat64(o + 6, true))
              : rk(o + 6)
        );
    }
    p = end;
  }
  return sheets
    .map(s => ({ ...s, rows: s.rows.filter(Boolean) }))
    .filter(s => s.rows.length);
}
