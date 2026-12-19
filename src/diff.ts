/** A small unified diff of two texts, enough for a preview before an edit is applied. */
export function unifiedDiff(a: string, b: string, name: string, context = 3): string {
  const x = a.split("\n");
  const y = b.split("\n");
  const t = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  const at = (i: number, j: number): number => (t[i] as number[])[j] as number;
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      (t[i] as number[])[j] = x[i] === y[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const ops: { k: " " | "-" | "+"; s: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      ops.push({ k: " ", s: x[i++] as string });
      j++;
    } else if (j < y.length && (i === x.length || at(i, j + 1) > at(i + 1, j)))
      ops.push({ k: "+", s: y[j++] as string });
    else ops.push({ k: "-", s: x[i++] as string });
  }
  const changed = ops.map((o, idx) => (o.k === " " ? -1 : idx)).filter((n) => n >= 0);
  if (changed.length === 0) return "";
  const keep = new Set<number>();
  for (const c of changed)
    for (let d = -context; d <= context; d++) if (c + d >= 0 && c + d < ops.length) keep.add(c + d);
  const out = [`--- a/${name}`, `+++ b/${name}`];
  let last = -2;
  for (const idx of [...keep].sort((p, q) => p - q)) {
    if (idx !== last + 1) out.push("@@");
    const o = ops[idx] as { k: string; s: string };
    out.push(o.k + o.s);
    last = idx;
  }
  return out.join("\n");
}
