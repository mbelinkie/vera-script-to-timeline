export type ByteSelection =
  | { kind: "full"; length: number }
  | { kind: "partial"; start: number; end: number; length: number }
  | { kind: "unsatisfiable" };

/** One inclusive HTTP byte range. Multiple ranges are deliberately unsupported. */
export function selectPreviewBytes(size: number, header: string | null): ByteSelection {
  if (!Number.isSafeInteger(size) || size < 0) throw new RangeError("Invalid preview size");
  if (header === null) return { kind: "full", length: size };
  const invalid = { kind: "unsatisfiable" } as const;
  if (size === 0 || header.length > 128) return invalid;
  const match = /^bytes=(\d*)-(\d*)$/iu.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return invalid;
  const last = BigInt(size - 1);
  let start: bigint;
  let end: bigint;
  if (!match[1]) {
    const suffix = BigInt(match[2]!);
    if (!suffix) return invalid;
    start = suffix > last + 1n ? 0n : last + 1n - suffix;
    end = last;
  } else {
    start = BigInt(match[1]);
    end = match[2] ? BigInt(match[2]) : last;
    if (start > last || end < start) return invalid;
    if (end > last) end = last;
  }
  return { kind: "partial", start: Number(start), end: Number(end), length: Number(end - start + 1n) };
}
