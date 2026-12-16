/** Stable seed selection shared by all four authoring properties. */
function positiveInteger(name: string, text: string): number {
  const value = Number(text);
  if (!/^[1-9][0-9]*$/.test(text) || !Number.isSafeInteger(value) || value > 0xffffffff) {
    throw new Error(`${name} must be an integer in 1..4294967295`);
  }
  return value;
}

export function propertySeeds(defaultRuns = 100): number[] {
  const single = process.env.VERA_PROPERTY_SEED;
  const runs = process.env.VERA_PROPERTY_RUNS;
  const count = runs === undefined ? defaultRuns : positiveInteger("VERA_PROPERTY_RUNS", runs);
  if (single !== undefined) return [positiveInteger("VERA_PROPERTY_SEED", single)];
  return Array.from({ length: count }, (_, index) => index + 1);
}

export function propertyCase(property: string, seed: number, size: number, run: () => void): void {
  try {
    run();
  } catch (error) {
    throw new Error(`${property}: seed=${seed} rows=${size}; steps=[]; reproduce with VERA_PROPERTY_SEED=${seed}`, { cause: error });
  }
}

// A long local run must finish every requested case, rather than time-budgeting
// away the larger seeds. Default CI retains a much smaller per-test budget.
export function propertyTimeout(defaultMs = 30_000): number {
  return process.env.VERA_PROPERTY_RUNS === undefined ? defaultMs : 2_000_000_000;
}
