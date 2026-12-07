import { describe, expect, test } from "bun:test";
import { extendedSession } from "../venues/yahoo.ts";

/**
 * A one-day chart with a pre-market bar, a regular bar and a post-market bar.
 * `regular` is 14:30-21:00 UTC, pre is 09:00-14:30, post is 21:00-01:00.
 */
function chart() {
  const pre = { start: 1_800_000_000, end: 1_800_019_800 };
  const regular = { start: 1_800_019_800, end: 1_800_043_200 };
  const post = { start: 1_800_043_200, end: 1_800_057_600 };
  return {
    meta: {
      regularMarketPrice: 345.87,
      regularMarketTime: 1_800_040_000,
      currentTradingPeriod: { pre, regular, post },
    },
    timestamp: [pre.start + 60, regular.start + 60, post.start + 600],
    indicators: { quote: [{ close: [345.63, 345.87, 345.5] }] },
  } as never;
}

describe("extended-hours sessions", () => {
  test("inside the pre-market window the pre print is reported", () => {
    const session = extendedSession(chart(), (1_800_000_000 + 300) * 1000);
    expect(session?.session).toBe("pre");
    expect(session?.price).toBe(345.63);
  });

  test("inside the post-market window the post print is reported", () => {
    const session = extendedSession(chart(), (1_800_043_200 + 900) * 1000);
    expect(session?.session).toBe("post");
    expect(session?.price).toBe(345.5);
  });

  test("the post print is measured from the regular price", () => {
    const session = extendedSession(chart(), (1_800_043_200 + 900) * 1000);
    expect(session!.change).toBeCloseTo(345.5 - 345.87, 6);
    expect(session!.changePercent).toBeCloseTo(((345.5 - 345.87) / 345.87) * 100, 4);
  });

  test("outside both windows nothing is reported, so no stale print wears a live label", () => {
    // The weekend: neither window contains the clock, even though the bars are still in the chart.
    expect(extendedSession(chart(), (1_800_070_000) * 1000)).toBeNull();
  });

  test("a chart with no trading periods reports nothing", () => {
    expect(extendedSession({ meta: {}, timestamp: [1], indicators: { quote: [{ close: [1] }] } } as never)).toBeNull();
  });
});
