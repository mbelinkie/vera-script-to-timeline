/**
 * DF-13 (#1137): the bundled Inter for /next/. Browsers load one face per font file, so each face of the
 * locked collection (design/fidelity/fonts/Inter.ttc, Inter 4.001) is served on its own, cut from the
 * collection with every table copied unchanged. The Inter Display faces are not served: the designs use Inter.
 */
export type InterFace = { name: string; index: number; weight: number; style: "normal" | "italic" };

const weights: [string, number, number, number][] = [
  // name stem, weight, upright index, italic index in Inter.ttc
  ["Thin", 100, 4, 5], ["ExtraLight", 200, 8, 9], ["Light", 300, 6, 7], ["Regular", 400, 0, 3],
  ["Medium", 500, 10, 11], ["SemiBold", 600, 12, 13], ["Bold", 700, 14, 15], ["ExtraBold", 800, 16, 17],
  ["Black", 900, 1, 2],
];

export const INTER_FACES: readonly InterFace[] = Object.freeze(weights.flatMap(([stem, weight, upright, italic]) => [
  { name: `Inter-${stem}`, index: upright, weight, style: "normal" as const },
  { name: stem === "Regular" ? "Inter-Italic" : `Inter-${stem}Italic`, index: italic, weight, style: "italic" as const },
]));

/** One face of a TrueType/OpenType collection as a standalone font file. */
export function ttcFace(collection: Uint8Array, index: number): Uint8Array<ArrayBuffer> {
  const view = new DataView(collection.buffer, collection.byteOffset, collection.byteLength);
  const tag = (at: number) => String.fromCharCode(...collection.subarray(at, at + 4));
  if (collection.length < 16 || tag(0) !== "ttcf") throw new Error("not a font collection");
  if (!Number.isInteger(index) || index < 0 || index >= view.getUint32(8)) throw new Error(`the collection has no face ${index}`);
  const start = view.getUint32(12 + 4 * index);
  const count = view.getUint16(start + 4);
  const records = Array.from({ length: count }, (_, table) => {
    const at = start + 12 + 16 * table;
    return { at, tag: tag(at), offset: view.getUint32(at + 8), length: view.getUint32(at + 12) };
  });
  const padded = (length: number) => (length + 3) & ~3;
  const font = new Uint8Array(records.reduce((size, record) => size + padded(record.length), 12 + 16 * count));
  const out = new DataView(font.buffer);
  font.set(collection.subarray(start, start + 12), 0);
  let cursor = 12 + 16 * count;
  let head = -1;
  for (const [table, record] of records.entries()) {
    if (record.offset + record.length > collection.length) throw new Error(`table ${record.tag} is outside the collection`);
    font.set(collection.subarray(record.at, record.at + 8), 12 + 16 * table); // tag and checksum
    out.setUint32(12 + 16 * table + 8, cursor);
    out.setUint32(12 + 16 * table + 12, record.length);
    font.set(collection.subarray(record.offset, record.offset + record.length), cursor);
    if (record.tag === "head") head = cursor;
    cursor += padded(record.length);
  }
  // head.checkSumAdjustment covers the whole file, so it is recomputed for the standalone font.
  if (head >= 0) {
    out.setUint32(head + 8, 0);
    let sum = 0;
    for (let at = 0; at < font.length; at += 4) sum = (sum + out.getUint32(at)) >>> 0;
    out.setUint32(head + 8, (0xb1b0afba - sum) >>> 0);
  }
  return font;
}

/** Lazily share the immutable bundled collection and only its public faces for the process lifetime. */
export function createInterFaceCache(
  readCollection: () => Promise<Uint8Array>,
  cut: typeof ttcFace = ttcFace,
): (index: number) => Promise<Uint8Array<ArrayBuffer>> {
  let collection: Promise<Uint8Array> | undefined;
  const faces = new Map<number, Uint8Array<ArrayBuffer>>();
  return async (index) => {
    if (!INTER_FACES.some((face) => face.index === index)) throw new Error("unknown Inter face");
    const existing = faces.get(index);
    if (existing) return existing;
    collection ??= Promise.resolve().then(readCollection).catch((error: unknown) => {
      collection = undefined;
      throw error;
    });
    const bytes = await collection;
    // Concurrent requests may have cut this face while awaiting the shared read.
    const raced = faces.get(index);
    if (raced) return raced;
    const font = cut(bytes, index);
    faces.set(index, font);
    return font;
  };
}
