import { expect, test } from "vitest"
import { labelOf } from "./where.ts"

test("a browser is called as its person would call it", () => {
  const mac =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)"
  expect(labelOf(`${mac} Version/27.0 Safari/605.1.15`)).toBe("Safari on Mac")
  // An iPad says that it is a Mac, and has a screen to touch.
  expect(labelOf(`${mac} Version/27.0 Safari/605.1.15`, 5)).toBe("Safari on iPad")
  expect(labelOf(`${mac} Chrome/152.0.0.0 Safari/537.36`)).toBe("Chrome on Mac")
  expect(labelOf(`${mac} Chrome/152.0.0.0 Safari/537.36 Edg/152.0`)).toBe("Edge on Mac")
  expect(
    labelOf(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/152.0 Mobile/15E148 Safari/604.1",
    ),
  ).toBe("Chrome on iPhone")
  expect(labelOf("Mozilla/5.0 (X11; Linux x86_64; rv:153.0) Gecko/20100101 Firefox/153.0")).toBe(
    "Firefox on Linux",
  )
  expect(labelOf("something new")).toBe("A browser")
})
