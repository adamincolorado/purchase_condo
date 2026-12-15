import { test, expect } from "@playwright/test";
import { addressLine } from "../../src/lib/ui/format";

test("addressLine formats units the way listings write them", () => {
  const a = (unit: string | null) => addressLine({ line: "3310 Marrowstone Ln", unit });
  expect(a(null)).toBe("3310 Marrowstone Ln");
  expect(a("Unit B")).toBe("3310 Marrowstone Ln, Unit B");
  expect(a("Apt 3")).toBe("3310 Marrowstone Ln, Apt 3");
  expect(a("Unit 2B")).toBe("3310 Marrowstone Ln, Unit 2B");
  expect(a("#204")).toBe("3310 Marrowstone Ln #204");
  expect(a("204")).toBe("3310 Marrowstone Ln #204");
  expect(a("B")).toBe("3310 Marrowstone Ln #B");
  expect(a("  ")).toBe("3310 Marrowstone Ln");
});
