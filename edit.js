// Finds the numbers in a save file and changes only those, leaving every other byte as it was.
export const COINISH = /coin|gold|gem|money|cash|diamond|credit|currenc|balance|buck|token|wallet/i;

const latin = (b, from, to) => { let s = ''; for (let i = from; i < to; i++) s += String.fromCharCode(b[i]); return s; };
const uint = (b, at, n) => { let v = 0n; for (let i = 0; i < n; i++) v = (v << 8n) | BigInt(b[at + i]); return v; };
const bytes = (v, n) => Array.from({ length: n }, (_, i) => Number((v >> BigInt(8 * (n - 1 - i))) & 0xffn));
const join = parts => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

export function open(buf) {
  if (latin(buf, 0, Math.min(8, buf.length)) === 'bplist00') return binaryPlist(buf);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); }
  catch { throw new Error('This file is scrambled or in a format I cannot read, so editing it would break it.'); }
  if (text.includes('\0')) throw new Error('This is a binary format I cannot read (for example a database).');
  return textSave(text);
}

// JSON, XML plist and "name=value" files.
function textSave(text) {
  const found = [];
  const add = (re, kind) => {
    for (const m of text.matchAll(re)) {
      const [start, end] = m.indices[2];
      if (!found.some(f => start < f.end && end > f.start)) found.push({ name: m[1], value: m[2], start, end, kind });
    }
  };
  const num = '(-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)';
  add(new RegExp(`<key>([^<]*)</key>\\s*<(?:integer|real|string)>${num}</`, 'dg'), 'plist');
  add(new RegExp(`"((?:[^"\\\\\\n]|\\\\.)*)"\\s*:\\s*"?${num}(?=["\\s,}\\]]|$)`, 'dg'), 'json');
  add(new RegExp(`^[ \\t]*([A-Za-z_][\\w .-]*?)[ \\t]*[=:][ \\t]*${num}[ \\t\\r]*$`, 'dgm'), 'line');
  found.sort((a, b) => a.start - b.start);
  return {
    fields: found,
    save(changes) { // Map of field index -> new number as text
      let out = text;
      for (const i of [...changes.keys()].sort((a, b) => b - a)) out = out.slice(0, found[i].start) + changes.get(i) + out.slice(found[i].end);
      return new TextEncoder().encode(out);
    },
  };
}

// Apple's binary plist: objects, then a table of where each one starts, then a 32-byte trailer.
function binaryPlist(buf) {
  const t = buf.length - 32;
  const offSize = buf[t + 6], refSize = buf[t + 7];
  const count = Number(uint(buf, t + 8, 8)), top = uint(buf, t + 16, 8), table = Number(uint(buf, t + 24, 8));
  const offs = Array.from({ length: count }, (_, i) => Number(uint(buf, table + i * offSize, offSize)));
  const order = [...offs.keys()].sort((a, b) => offs[a] - offs[b]);
  const end = [];
  order.forEach((id, k) => { end[id] = k + 1 < count ? offs[order[k + 1]] : table; });

  const head = id => { // type, length and where the contents start
    let at = offs[id];
    const type = buf[at] >> 4; let len = buf[at] & 15; at++;
    if (len === 15 && type >= 4) { const n = 1 << (buf[at] & 15); len = Number(uint(buf, at + 1, n)); at += 1 + n; }
    return { type, len, at };
  };
  const str = id => {
    const { type, len, at } = head(id);
    if (type === 5) return latin(buf, at, at + len);
    if (type === 6) return Array.from({ length: len }, (_, i) => String.fromCharCode((buf[at + 2 * i] << 8) | buf[at + 2 * i + 1])).join('');
    return null;
  };
  const number = id => {
    const { type, len, at } = head(id);
    if (type === 1) { const n = 1 << len; let v = uint(buf, at, n); if (n >= 8) v = BigInt.asIntN(n * 8, v); return { type, value: String(v) }; }
    if (type === 2) { const d = new DataView(buf.buffer, buf.byteOffset + at); return { type, value: String(len === 2 ? d.getFloat32(0) : d.getFloat64(0)) }; }
    const s = str(id);
    return s !== null && /^-?\d+(\.\d+)?$/.test(s) ? { type: 5, value: s } : null;
  };

  const found = [], seen = new Set();
  const walk = (id, name) => {
    const { type, len, at } = head(id);
    const ref = i => Number(uint(buf, at + i * refSize, refSize));
    const n = number(id);
    if (n) { if (name) found.push({ name, value: n.value, id, type: n.type }); return; }
    if (seen.has(id)) return;
    seen.add(id);
    if (type === 13) for (let i = 0; i < len; i++) walk(ref(len + i), str(ref(i)));
    if (type === 10) for (let i = 0; i < len; i++) walk(ref(i), name && `${name} ${i + 1}`);
  };
  walk(Number(top), '');

  const encode = (type, value) => {
    if (type === 1) { const v = BigInt(value.split('.')[0]); const n = v < 0n || v > 0xffffffffn ? 8 : v > 0xffffn ? 4 : v > 0xffn ? 2 : 1; return [0x10 | Math.log2(n), ...bytes(BigInt.asUintN(64, v), n)]; }
    if (type === 2) { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, Number(value)); return [0x23, ...b]; }
    const head = value.length < 15 ? [0x50 | value.length] : [0x5f, 0x10, value.length];
    return [...head, ...new TextEncoder().encode(value)];
  };

  return {
    // The same stored number can be used under several names; they change together.
    fields: found,
    save(changes) {
      const replaced = new Map([...changes].map(([i, v]) => [found[i].id, encode(found[i].type, v)]));
      const parts = [buf.subarray(0, 8)], newOffs = [];
      let at = 8;
      for (const id of order) {
        const obj = replaced.get(id) ?? buf.subarray(offs[id], end[id]);
        newOffs[id] = at; at += obj.length; parts.push(obj);
      }
      const size = at > 0xffffff ? 4 : at > 0xffff ? 3 : at > 0xff ? 2 : 1;
      parts.push(newOffs.flatMap(o => bytes(BigInt(o), size)));
      parts.push([0, 0, 0, 0, 0, 0, size, refSize, ...bytes(BigInt(count), 8), ...bytes(top, 8), ...bytes(BigInt(at), 8)]);
      return join(parts);
    },
  };
}
