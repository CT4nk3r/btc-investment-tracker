import { describe, expect, it } from "vitest";
import { calculateLots, summarizeLotBasis } from "../lib/cost-basis.js";

function row(id, date, buyAmount, buyAsset, sellAmount, sellAsset) {
  return {
    id,
    date,
    buyAmount,
    buyAsset,
    sellAmount,
    sellAsset,
    createdAt: `${date}T12:00:00.000Z`,
  };
}

describe("cost basis", () => {
  it("shows the consideration asset when EUR ancestry is unknown", () => {
    const rows = [
      row("receive-usdc", "2026-06-01", 100, "USDC", 100, "EXTERNAL_WALLET"),
      row("buy-wbtc", "2026-06-02", 0.00164219, "WBTC", 100, "USDC"),
    ];

    const lots = calculateLots(rows);
    expect(summarizeLotBasis(lots.pools.WBTC)).toEqual({ USDC: 100 });
    expect(lots.pools.WBTC[0].costEur).toBeUndefined();
  });

  it("preserves EUR basis through stablecoin and WBTC swaps", () => {
    const rows = [
      row("buy-usdc", "2026-06-01", 100, "USDC", 90, "EUR"),
      row("buy-wbtc", "2026-06-02", 0.00164219, "WBTC", 100, "USDC"),
    ];

    const lots = calculateLots(rows);
    expect(lots.pools.WBTC[0].costEur).toBe(90);
    expect(summarizeLotBasis(lots.pools.WBTC)).toEqual({ EUR: 90 });
  });

  it("preserves EUR basis through EURC and USDC conversions", () => {
    const rows = [
      row("buy-eurc", "2026-05-01", 100, "EURC", 100, "EUR"),
      row("buy-usdc", "2026-05-01", 115, "USDC", 100, "EURC"),
      row("buy-wbtc", "2026-06-02", 0.00164219, "WBTC", 100, "USDC"),
    ];

    const lots = calculateLots(rows);
    expect(lots.pools.WBTC[0].costEur).toBeCloseTo(86.9565217391);
    expect(summarizeLotBasis(lots.pools.WBTC)).toEqual({ EUR: expect.any(Number) });
  });

  it("keeps genuinely unknown external deposits unknown", () => {
    const lots = calculateLots([
      row("receive-usdc", "2026-06-01", 100, "USDC", 100, "EXTERNAL_WALLET"),
    ]);

    expect(summarizeLotBasis(lots.pools.USDC)).toEqual({});
  });

  it("does not leak external-wallet transfer basis into later deposits", () => {
    const lots = calculateLots([
      row("send-usdc", "2026-06-01", 40, "EXTERNAL_WALLET", 40, "USDC"),
      row("receive-usdc", "2026-06-02", 25, "USDC", 25, "EXTERNAL_WALLET"),
      row("buy-wbtc", "2026-06-03", 0.001, "WBTC", 25, "USDC"),
    ]);

    expect(summarizeLotBasis(lots.pools.USDC)).toEqual({});
    expect(summarizeLotBasis(lots.pools.WBTC)).toEqual({ USDC: 25 });
    expect(lots.pools.EXTERNAL_WALLET).toBeUndefined();
  });
});
