import { describe, expect, it } from "vitest";
import { dbRowToExportRow } from "../lib/db.js";
import {
  buildExportArtifact,
  buildExportRecord,
  classifyTransactionType,
  collectAllPages,
} from "../lib/export.js";
import { parseCsv, parseJsonRows } from "../lib/ledger.js";

function makeRows(count) {
  const templates = [
    (index) => ({
      id: `buy-${index}`,
      date: "2025-01-15",
      buyAmount: "0.123456789012",
      buyAsset: "BTC",
      sellAmount: "4821.123456789012",
      sellAsset: "EUR",
      note: `purchase ${index}`,
      raw: `Bought 0.123456789012 BTC for 4821.123456789012 EUR`,
      createdAt: `2025-01-15T10:${String(index % 60).padStart(2, "0")}:00.000Z`,
      sourceMetadata: {},
    }),
    (index) => ({
      id: `sell-${index}`,
      date: "2025-02-20",
      buyAmount: "2500",
      buyAsset: "EUR",
      sellAmount: "0.031415926535",
      sellAsset: "BTC",
      note: `sale ${index}`,
      raw: `Sold 0.031415926535 BTC for 2500 EUR`,
      createdAt: `2025-02-20T11:${String(index % 60).padStart(2, "0")}:00.000Z`,
      sourceMetadata: {},
    }),
    (index) => ({
      id: `swap-${index}`,
      date: "2025-03-10",
      buyAmount: "0.00164219",
      buyAsset: "WBTC",
      sellAmount: "1.5",
      sellAsset: "USDC",
      note: `swap ${index}`,
      raw: "Swapped 1.5 USDC for 0.00164219 WBTC",
      createdAt: `2025-03-10T12:${String(index % 60).padStart(2, "0")}:00.000Z`,
      sourceMetadata: {
        sourceType: "wallet_import",
        type: "swap",
        chainId: "polygon",
        transactionHash: `0x${index.toString(16).padStart(64, "0")}`,
        explorerUrl: `https://polygonscan.com/tx/0x${index.toString(16)}`,
        walletAddress: "0x1111111111111111111111111111111111111111",
        blockNumber: 100000 + index,
        counterparty: "0x2222222222222222222222222222222222222222",
        method: "swap",
        status: "success",
        fee: { amount: "0.001", symbol: "POL" },
        sentAssets: [{ amount: "1.5", symbol: "USDC" }],
        receivedAssets: [{ amount: "0.00164219", symbol: "WBTC" }],
      },
    }),
    (index) => ({
      id: `deposit-${index}`,
      date: "2025-04-05",
      buyAmount: "0.05",
      buyAsset: "BTC",
      sellAmount: "0.05",
      sellAsset: "EXTERNAL_WALLET",
      note: `deposit ${index}`,
      raw: "Received 0.05 BTC",
      createdAt: `2025-04-05T13:${String(index % 60).padStart(2, "0")}:00.000Z`,
      sourceMetadata: { sourceType: "wallet_import", chainId: "ethereum" },
    }),
    (index) => ({
      id: `withdraw-${index}`,
      date: "2025-05-06",
      buyAmount: "0.04",
      buyAsset: "EXTERNAL_WALLET",
      sellAmount: "0.04",
      sellAsset: "ETH",
      note: `withdrawal ${index}`,
      raw: "Sent 0.04 ETH",
      createdAt: `2025-05-06T14:${String(index % 60).padStart(2, "0")}:00.000Z`,
      sourceMetadata: { sourceType: "wallet_import", chainId: "ethereum" },
    }),
    (index) => ({
      id: `fee-${index}`,
      date: "2025-06-07",
      buyAmount: "0.00021",
      buyAsset: "NETWORK_FEE",
      sellAmount: "0.00021",
      sellAsset: "ETH",
      note: `network fee ${index}`,
      raw: "Network fee for swap",
      createdAt: `2025-06-07T15:${String(index % 60).padStart(2, "0")}:00.000Z`,
      sourceMetadata: {
        sourceType: "wallet_import",
        chainId: "ethereum",
        fee: { amount: "0.00021", symbol: "ETH" },
      },
    }),
  ];

  return Array.from({ length: count }, (_, index) => templates[index % templates.length](index));
}

describe("complete ledger export", () => {
  it("exports more than 100 records to matching CSV and JSON without duplicates", () => {
    const rows = makeRows(1_250);
    const artifact = buildExportArtifact({
      rows,
      expectedRowCount: 1_250,
      exportedAt: "2026-12-17T00:00:00.000Z",
      ratesUpdatedAt: "2026-12-16T00:00:00.000Z",
    });

    expect(artifact.meta).toMatchObject({
      recordCount: 1_250,
      expectedRowCount: 1_250,
      complete: true,
      duplicateCount: 0,
    });
    expect(artifact.backup.rowCount).toBe(1_250);
    expect(artifact.backup.complete).toBe(true);
    expect(artifact.backup.rows).toHaveLength(1_250);

    const jsonRows = parseJsonRows(artifact.json);
    const csvRows = parseCsv(artifact.csv);
    expect(jsonRows).toHaveLength(1_250);
    expect(csvRows).toHaveLength(1_250);

    const jsonIds = jsonRows.map((row) => row.id);
    const csvIds = csvRows.map((row) => row.id);
    expect(new Set(jsonIds).size).toBe(1_250);
    expect(new Set(csvIds).size).toBe(1_250);
    expect(csvIds.sort()).toEqual(jsonIds.sort());
  });

  it("preserves precision, transaction types, fees, wallet addresses, and blockchain metadata", () => {
    const rows = makeRows(12);
    const artifact = buildExportArtifact({ rows, expectedRowCount: rows.length });
    const jsonRows = parseJsonRows(artifact.json);
    const csvRows = parseCsv(artifact.csv);

    const purchase = jsonRows.find((row) => row.id === "buy-0");
    expect(purchase.buyAmount).toBe("0.123456789012");
    expect(purchase.sellAmount).toBe("4821.123456789012");
    expect(purchase.transactionType).toBe("purchase");

    const swap = jsonRows.find((row) => row.id === "swap-2");
    expect(swap.transactionType).toBe("swap");
    expect(swap.sourceMetadata).toMatchObject({
      chainId: "polygon",
      transactionHash: `0x${(2).toString(16).padStart(64, "0")}`,
      walletAddress: "0x1111111111111111111111111111111111111111",
      blockNumber: 100002,
      fee: { amount: "0.001", symbol: "POL" },
    });

    const csvSwap = csvRows.find((row) => row.id === "swap-2");
    expect(csvSwap.buy_amount).toBe("0.00164219");
    expect(csvSwap.sell_amount).toBe("1.5");
    expect(csvSwap.transaction_type).toBe("swap");
    expect(csvSwap.chain).toBe("polygon");
    expect(csvSwap.wallet_address).toBe("0x1111111111111111111111111111111111111111");
    expect(JSON.parse(csvSwap.fee_json)).toEqual({ amount: "0.001", symbol: "POL" });
    expect(JSON.parse(csvSwap.source_metadata)).toMatchObject({ sourceType: "wallet_import" });

    const csvPurchase = csvRows.find((row) => row.id === "buy-0");
    expect(csvPurchase.buy_amount).toBe("0.123456789012");
    expect(csvPurchase.sell_amount).toBe("4821.123456789012");
  });

  it("includes every supported transaction type without filtering", () => {
    const types = [
      classifyTransactionType({ buyAsset: "BTC", sellAsset: "EUR" }),
      classifyTransactionType({ buyAsset: "EUR", sellAsset: "BTC" }),
      classifyTransactionType({ buyAsset: "WBTC", sellAsset: "USDC" }),
      classifyTransactionType({ buyAsset: "EXTERNAL_WALLET", sellAsset: "ETH" }),
      classifyTransactionType({ buyAsset: "BTC", sellAsset: "EXTERNAL_WALLET" }),
      classifyTransactionType({ buyAsset: "NETWORK_FEE", sellAsset: "ETH" }),
    ];
    expect(types).toEqual([
      "purchase",
      "sale",
      "swap",
      "withdrawal",
      "deposit",
      "network_fee",
    ]);

    const rows = makeRows(6);
    const artifact = buildExportArtifact({ rows, expectedRowCount: rows.length });
    expect(new Set(artifact.backup.rows.map((row) => row.transactionType))).toEqual(
      new Set(["purchase", "sale", "swap", "deposit", "withdrawal", "network_fee"]),
    );
  });

  it("reports incomplete exports when the retrieved count does not match the expected count", () => {
    const artifact = buildExportArtifact({
      rows: makeRows(125),
      expectedRowCount: 130,
    });
    expect(artifact.meta.complete).toBe(false);
    expect(artifact.meta.recordCount).toBe(125);
    expect(artifact.meta.expectedRowCount).toBe(130);
    expect(artifact.backup.complete).toBe(false);
  });

  it("keeps numeric JSON values as numbers while preserving string decimals exactly", () => {
    const numericArtifact = buildExportArtifact({
      rows: [
        {
          id: "numeric-row",
          date: "2026-01-01",
          buyAmount: 100,
          buyAsset: "USDC",
          sellAmount: 89.5,
          sellAsset: "EUR",
          note: "",
          raw: "",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    expect(numericArtifact.backup.rows[0].buyAmount).toBe(100);
    expect(numericArtifact.backup.rows[0].sellAmount).toBe(89.5);
    expect(parseCsv(numericArtifact.csv)[0]).toMatchObject({
      buy_amount: "100",
      sell_amount: "89.5",
    });
  });

  it("preserves exact database numeric text during export conversion", () => {
    const row = dbRowToExportRow({
      id: "row-1",
      trade_date: new Date("2026-06-05T00:00:00.000Z"),
      raw: "Bought BTC",
      buy_amount: "0.123456789012",
      buy_asset: "BTC",
      sell_amount: "12345678901234.123456789012",
      sell_asset: "EUR",
      note: "exact",
      source_metadata: { sourceType: "wallet_import" },
      created_at: new Date("2026-06-05T12:00:00.000Z"),
    });

    expect(row.buyAmount).toBe("0.123456789012");
    expect(row.sellAmount).toBe("12345678901234.123456789012");
    expect(row.sourceMetadata).toEqual({ sourceType: "wallet_import" });
    expect(buildExportRecord(row).buyAmount).toBe("0.123456789012");
  });
});

describe("automatic pagination for exports", () => {
  const rows = makeRows(1_250);

  function pageFetcher({ corruptDuplicate = false, declaredTotal = rows.length } = {}) {
    return async ({ cursor }) => {
      const start = cursor ? Number(cursor.replace("offset:", "")) : 0;
      const end = Math.min(start + 100, rows.length);
      const pageRows = rows.slice(start, end).map((row) => ({ ...row }));
      if (corruptDuplicate && start > 0) pageRows[0] = { ...rows[0] };
      const next = end < rows.length ? `offset:${end}` : null;
      return {
        rows: pageRows,
        totalCount: declaredTotal,
        hasMore: Boolean(next),
        nextCursor: next,
      };
    };
  }

  it("retrieves every page until exhaustion with no missing or duplicated records", async () => {
    const result = await collectAllPages(pageFetcher(), { pageSize: 100 });
    expect(result.recordCount).toBe(1_250);
    expect(result.expectedRowCount).toBe(1_250);
    expect(result.duplicateCount).toBe(0);
    expect(result.complete).toBe(true);
    expect(result.pagesFetched).toBe(13);
    expect(new Set(result.rows.map((row) => row.id)).size).toBe(1_250);
  });

  it("flags duplicate records across pages as incomplete", async () => {
    const result = await collectAllPages(
      pageFetcher({ corruptDuplicate: true }),
      { pageSize: 100 },
    );
    expect(result.duplicateCount).toBe(12);
    expect(result.complete).toBe(false);
    expect(result.recordCount).toBe(1_238);
  });

  it("flags a missing record as incomplete", async () => {
    const result = await collectAllPages(
      pageFetcher({ declaredTotal: 1_251 }),
      { pageSize: 100 },
    );
    expect(result.complete).toBe(false);
    expect(result.recordCount).toBe(1_250);
    expect(result.expectedRowCount).toBe(1_251);
  });

  it("aborts if a pagination cursor does not advance", async () => {
    await expect(
      collectAllPages(async () => ({
        rows: [{ id: "one" }],
        totalCount: 2,
        hasMore: true,
        nextCursor: "stuck",
      })),
    ).rejects.toThrow(/cursor did not advance/i);
  });

  it("aborts instead of silently truncating when more pages are reported without a cursor", async () => {
    await expect(
      collectAllPages(async () => ({
        rows: [{ id: "one" }],
        totalCount: 2,
        hasMore: true,
        nextCursor: null,
      })),
    ).rejects.toThrow(/did not return a cursor/i);
  });
});
