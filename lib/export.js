import { BACKUP_SCHEMA_VERSION, FIAT, csvCell, sortRows } from "./ledger.js";
import { divideDecimals, normalizeDecimalString } from "./decimal.js";

export const DEFAULT_EXPORT_PAGE_SIZE = 500;
export const MAX_EXPORT_PAGES = 100_000;

export function classifyTransactionType(row) {
  const metadata = sourceMetadata(row);
  if (metadata.transactionType) return String(metadata.transactionType);
  if (metadata.type === "swap") return "swap";
  if (row.buyAsset === "NETWORK_FEE" || metadata.type === "fee" || metadata.type === "network_fee") {
    return "network_fee";
  }
  if (row.buyAsset === "EXTERNAL_WALLET") return "withdrawal";
  if (row.sellAsset === "EXTERNAL_WALLET") return "deposit";
  if (metadata.type === "transfer") return "transfer";
  if (metadata.type === "contract_interaction") return "contract_interaction";

  if (row.buyAsset && row.sellAsset) {
    const buyIsFiat = FIAT.includes(row.buyAsset);
    const sellIsFiat = FIAT.includes(row.sellAsset);
    if (!buyIsFiat && sellIsFiat) return "purchase";
    if (buyIsFiat && !sellIsFiat) return "sale";
    if (!buyIsFiat && !sellIsFiat) return "swap";
  }

  return "trade";
}

export function buildExportRecord(row) {
  const metadata = sourceMetadata(row);
  const legacyWallet = parseLegacyWalletId(row.id);
  return {
    id: row.id,
    date: row.date,
    transactionType: classifyTransactionType(row),
    buyAmount: exportNumberValue(row.buyAmount),
    buyAsset: row.buyAsset,
    sellAmount: exportNumberValue(row.sellAmount),
    sellAsset: row.sellAsset,
    unitPrice: divideDecimals(row.sellAmount, row.buyAmount),
    note: row.note || "",
    raw: row.raw || "",
    createdAt: row.createdAt,
    sourceMetadata: metadata,
    sourceType:
      metadata.sourceType || (legacyWallet ? "wallet_import" : "manual_or_file_import"),
    chain: metadata.chainId || metadata.chain || legacyWallet?.chainId || "",
    transactionHash: metadata.transactionHash || legacyWallet?.transactionHash || "",
    explorerUrl: metadata.explorerUrl || "",
    walletAddress: metadata.walletAddress || "",
    blockNumber: metadata.blockNumber ?? "",
    counterparty: metadata.counterparty || "",
    method: metadata.method || "",
    transactionStatus: metadata.status || "",
    fee: metadata.fee || null,
    sentAssets: metadata.sentAssets || [],
    receivedAssets: metadata.receivedAssets || [],
  };
}

export function buildExportArtifact({
  rows = [],
  expectedRowCount = rows.length,
  exportedAt = new Date().toISOString(),
  ratesUpdatedAt = null,
  metadata = {},
}) {
  const sortedRows = sortRows(rows);
  const records = sortedRows.map(buildExportRecord);
  const duplicateIds = findDuplicateIds(records);
  const numericExpected = Number(expectedRowCount);
  const expected = Number.isFinite(numericExpected) && numericExpected >= 0
    ? numericExpected
    : records.length;
  const complete = duplicateIds.length === 0 && records.length === expected;

  const backup = {
    app: "btc-investment-tracker",
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportVersion: 1,
    exportedAt,
    rowCount: records.length,
    expectedRowCount: expected,
    complete,
    duplicateIdCount: duplicateIds.length,
    ratesUpdatedAt,
    ...metadata,
    rows: records,
  };

  return {
    backup,
    json: JSON.stringify(backup, null, 2),
    csv: buildLedgerCsvFromRecords(records),
    meta: {
      recordCount: records.length,
      expectedRowCount: expected,
      complete,
      duplicateCount: duplicateIds.length,
      duplicateIds: duplicateIds.slice(0, 10),
    },
  };
}

export function buildLedgerCsv(rows = []) {
  return buildLedgerCsvFromRecords(buildExportArtifact({ rows }).backup.rows);
}

export function buildLedgerCsvFromRecords(records) {
  const headers = [
    "id",
    "date",
    "buy_amount",
    "buy_asset",
    "sell_amount",
    "sell_asset",
    "unit_price",
    "note",
    "raw",
    "created_at",
    "source_metadata",
    "transaction_type",
    "source_type",
    "chain",
    "transaction_hash",
    "explorer_url",
    "wallet_address",
    "block_number",
    "counterparty",
    "method",
    "transaction_status",
    "fee_json",
    "sent_assets_json",
    "received_assets_json",
  ];

  const body = records.map((record) => {
    const values = [
      record.id,
      record.date,
      csvDecimal(record.buyAmount),
      record.buyAsset,
      csvDecimal(record.sellAmount),
      record.sellAsset,
      record.unitPrice,
      record.note,
      record.raw,
      record.createdAt,
      JSON.stringify(record.sourceMetadata || {}),
      record.transactionType,
      record.sourceType,
      record.chain,
      record.transactionHash,
      record.explorerUrl,
      record.walletAddress,
      record.blockNumber,
      record.counterparty,
      record.method,
      record.transactionStatus,
      JSON.stringify(record.fee ?? null),
      JSON.stringify(record.sentAssets || []),
      JSON.stringify(record.receivedAssets || []),
    ];
    return values.map(csvCell).join(",");
  });

  return [headers.join(","), ...body].join("\n");
}

export async function collectAllPages(
  fetchPage,
  { pageSize = DEFAULT_EXPORT_PAGE_SIZE, maxPages = MAX_EXPORT_PAGES } = {},
) {
  const rowsById = new Map();
  let duplicateCount = 0;
  let expectedRowCount = null;
  let totalChanged = false;
  let cursor = null;
  let pageNumber = 1;
  let pagesFetched = 0;
  let hasMore = false;
  let truncated = false;
  let previousCursor = null;

  while (pagesFetched < maxPages) {
    const page = (await fetchPage({ cursor, limit: pageSize, page: pageNumber })) || {};
    const pageRows = Array.isArray(page.rows) ? page.rows : [];
    const declaredTotal = readDeclaredTotal(page);

    if (declaredTotal !== null) {
      if (expectedRowCount === null) {
        expectedRowCount = declaredTotal;
      } else if (expectedRowCount !== declaredTotal) {
        totalChanged = true;
      }
    }

    for (const row of pageRows) {
      const id = row?.id;
      if (!id) continue;
      if (rowsById.has(id)) {
        duplicateCount += 1;
        continue;
      }
      rowsById.set(id, row);
    }

    pagesFetched += 1;
    const nextCursor = page.nextCursor ?? page.next_cursor ?? null;
    hasMore = Boolean(page.hasMore ?? page.has_more ?? (nextCursor ? true : false));
    if (hasMore && !nextCursor) {
      throw new Error(
        "Ledger pagination indicated more records but did not return a cursor; export aborted to avoid truncation.",
      );
    }
    if (!hasMore || !nextCursor) {
      hasMore = false;
      break;
    }
    if (nextCursor === previousCursor || nextCursor === cursor) {
      throw new Error("Ledger pagination cursor did not advance; export aborted to avoid duplicates.");
    }
    previousCursor = cursor;
    cursor = nextCursor;
    pageNumber += 1;

    if (pagesFetched >= maxPages) {
      truncated = true;
    }
  }

  const rows = [...rowsById.values()];
  const expected = expectedRowCount ?? rows.length;
  const complete =
    !truncated && !totalChanged && duplicateCount === 0 && rows.length === expected;

  return {
    rows,
    recordCount: rows.length,
    expectedRowCount: expected,
    duplicateCount,
    totalChanged,
    truncated,
    complete,
    pagesFetched,
  };
}

export function findDuplicateIds(records) {
  const seen = new Set();
  const duplicates = new Set();
  for (const record of records) {
    if (!record?.id) continue;
    if (seen.has(record.id)) duplicates.add(record.id);
    seen.add(record.id);
  }
  return [...duplicates];
}

function sourceMetadata(row) {
  const value = row?.sourceMetadata ?? row?.source_metadata;
  if (!value) return {};
  if (typeof value === "object" && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return typeof parsed === "object" && parsed && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseLegacyWalletId(id) {
  const match = String(id || "").match(/^wallet:([^:]+):(0x[a-f0-9]+):(.+)$/i);
  if (!match) return null;
  return { chainId: match[1], transactionHash: match[2] };
}

function exportNumberValue(value) {
  if (typeof value === "string") return normalizeDecimalString(value);
  return value;
}

function csvDecimal(value) {
  if (typeof value === "string" || typeof value === "number") {
    return normalizeDecimalString(value);
  }
  return value;
}

function readDeclaredTotal(page) {
  for (const key of ["totalCount", "total_count"]) {
    if (page[key] !== undefined && page[key] !== null && page[key] !== "") {
      const value = Number(page[key]);
      if (Number.isFinite(value) && value >= 0) return value;
    }
  }
  return null;
}
