export interface ByteRange {
  start: number;
  end: number;
}

export function parseByteRange(header: string | undefined, size: number): ByteRange | null {
  if (!header) return null;
  if (!/^bytes=\d*-\d*(?:,\d*-\d*)*$/.test(header)) return null;

  const [unit, rangeList] = header.split("=");
  if (unit !== "bytes" || rangeList.includes(",")) return null;
  const match = /^(\d*)-(\d*)$/.exec(rangeList);
  if (!match) return null;

  const startText = match[1];
  const endText = match[2];
  let start: number;
  let end: number;

  if (startText === "") {
    if (!endText) return null;
    const suffixLength = Number(endText);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0 || !Number.isSafeInteger(size) || size < 0) return null;
    if (size === 0) return null;
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(startText);
    end = endText === "" ? size - 1 : Number(endText);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) return null;
    end = Math.min(end, size - 1);
  }
  return { start, end };
}
