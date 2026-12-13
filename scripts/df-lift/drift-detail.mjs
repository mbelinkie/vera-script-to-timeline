// A drift failure says what differs, so a CI-only drift can be read from the log.
export function driftError(file, checkedIn, regenerated) {
  const lines = [];
  if (checkedIn === undefined) lines.push("checked in: missing");
  else if (regenerated === undefined) lines.push("regenerated: none (the file should not exist)");
  else {
    const a = checkedIn.split("\n"), b = regenerated.split("\n");
    for (let i = 0; i < Math.max(a.length, b.length) && lines.length < 5; i++) {
      if (a[i] !== b[i]) lines.push(`line ${i + 1}: checked in ${JSON.stringify(a[i] ?? null)} | regenerated ${JSON.stringify(b[i] ?? null)}`);
    }
  }
  return Error("Generated output drift: " + file + "\n" + lines.join("\n"));
}
