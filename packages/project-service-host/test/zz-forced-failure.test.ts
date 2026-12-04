import { expect, test } from "vitest";

test("forced failure to prove the required check fails (#1119, throwaway)", () => {
  expect(1).toBe(2);
});
