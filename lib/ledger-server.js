import { dbRowToExportRow, dbRowToLedgerRow, getSql } from "@/lib/db";
import { normalizeImportedRow, sortRows } from "@/lib/ledger";

const DEFAULT_PAGE_SIZE = 500;
const MAX_PAGE_SIZE = 1000;
const MAX_PAGES = 100_000;

let schemaReady = null;

export async function ensureLedgerSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      const sql = getSql();
      await sql`
        create table if not exists ledger_entries (
          id text not null,
          user_id text not null,
          trade_date date not null,
          raw text not null default '',
          buy_amount numeric(28, 12) not null check (buy_amount > 0),
          buy_asset text not null,
          sell_amount numeric(28, 12) not null check (sell_amount > 0),
          sell_asset text not null,
          note text not null default '',
          source_metadata jsonb not null default '{}'::jsonb,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now(),
          primary key (user_id, id)
        )
      `;
      await sql`
        alter table ledger_entries
        add column if not exists source_metadata jsonb not null default '{}'::jsonb
      `;
      await sql`
        create index if not exists ledger_entries_user_date_idx
        on ledger_entries (user_id, trade_date desc, created_at desc)
      `;
    })();
  }

  return schemaReady;
}

export async function listLedgerRows(userId) {
  await ensureLedgerSchema();
  const sql = getSql();
  const rows = await sql`
    select id, trade_date, raw, buy_amount, buy_asset, sell_amount, sell_asset, note, source_metadata, created_at
    from ledger_entries
    where user_id = ${userId}
    order by trade_date desc, created_at desc, id desc
  `;

  return rows.map(dbRowToLedgerRow);
}

export async function listLedgerRowsPage(
  userId,
  { limit = DEFAULT_PAGE_SIZE, cursor = null, forExport = false } = {},
) {
  await ensureLedgerSchema();
  const sql = getSql();
  const pageSize = normalizePageSize(limit);
  const activeCursor = normalizeCursor(cursor);

  const countRows = await sql`
    select count(*)::int as total_count
    from ledger_entries
    where user_id = ${userId}
  `;
  const totalCount = Number(countRows[0]?.total_count || 0);

  let rows;
  if (forExport && activeCursor) {
    rows = await sql`
      select
        id,
        trade_date::text as trade_date,
        raw,
        buy_amount::text as buy_amount,
        buy_asset,
        sell_amount::text as sell_amount,
        sell_asset,
        note,
        source_metadata,
        created_at,
        created_at::text as cursor_created_at,
        trade_date::text as cursor_trade_date
      from ledger_entries
      where user_id = ${userId}
        and (
          trade_date < ${activeCursor.date}::date
          or (trade_date = ${activeCursor.date}::date and created_at < ${activeCursor.createdAt}::timestamptz)
          or (
            trade_date = ${activeCursor.date}::date
            and created_at = ${activeCursor.createdAt}::timestamptz
            and id < ${activeCursor.id}
          )
        )
      order by trade_date desc, created_at desc, id desc
      limit ${pageSize}
    `;
  } else if (forExport) {
    rows = await sql`
      select
        id,
        trade_date::text as trade_date,
        raw,
        buy_amount::text as buy_amount,
        buy_asset,
        sell_amount::text as sell_amount,
        sell_asset,
        note,
        source_metadata,
        created_at,
        created_at::text as cursor_created_at,
        trade_date::text as cursor_trade_date
      from ledger_entries
      where user_id = ${userId}
      order by trade_date desc, created_at desc, id desc
      limit ${pageSize}
    `;
  } else if (activeCursor) {
    rows = await sql`
      select
        id,
        trade_date,
        raw,
        buy_amount,
        buy_asset,
        sell_amount,
        sell_asset,
        note,
        source_metadata,
        created_at,
        created_at::text as cursor_created_at,
        trade_date::text as cursor_trade_date
      from ledger_entries
      where user_id = ${userId}
        and (
          trade_date < ${activeCursor.date}::date
          or (trade_date = ${activeCursor.date}::date and created_at < ${activeCursor.createdAt}::timestamptz)
          or (
            trade_date = ${activeCursor.date}::date
            and created_at = ${activeCursor.createdAt}::timestamptz
            and id < ${activeCursor.id}
          )
        )
      order by trade_date desc, created_at desc, id desc
      limit ${pageSize}
    `;
  } else {
    rows = await sql`
      select
        id,
        trade_date,
        raw,
        buy_amount,
        buy_asset,
        sell_amount,
        sell_asset,
        note,
        source_metadata,
        created_at,
        created_at::text as cursor_created_at,
        trade_date::text as cursor_trade_date
      from ledger_entries
      where user_id = ${userId}
      order by trade_date desc, created_at desc, id desc
      limit ${pageSize}
    `;
  }

  const mappedRows = rows.map(forExport ? dbRowToExportRow : dbRowToLedgerRow);
  const fetchedAfter = (activeCursor?.fetched || 0) + rows.length;
  const hasMore = rows.length === pageSize && fetchedAfter < totalCount;
  const last = rows.at(-1);
  const nextCursor =
    hasMore && last
      ? encodeLedgerCursor({
          date: last.cursor_trade_date || last.trade_date,
          createdAt: last.cursor_created_at || String(last.created_at),
          id: last.id,
          fetched: fetchedAfter,
        })
      : null;

  return {
    rows: mappedRows,
    totalCount,
    rowCount: mappedRows.length,
    hasMore,
    nextCursor,
  };
}

export async function listAllLedgerRowsForExport(userId, { batchSize = DEFAULT_PAGE_SIZE } = {}) {
  const pageSize = normalizePageSize(batchSize);
  let lastFailure = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const rows = [];
    const seen = new Set();
    let duplicateCount = 0;
    let expectedTotal = null;
    let totalChanged = false;
    let cursor = null;
    let pages = 0;

    while (pages < MAX_PAGES) {
      const page = await listLedgerRowsPage(userId, {
        limit: pageSize,
        cursor,
        forExport: true,
      });
      pages += 1;

      if (expectedTotal === null) {
        expectedTotal = page.totalCount;
      } else if (expectedTotal !== page.totalCount) {
        totalChanged = true;
      }

      for (const row of page.rows) {
        if (seen.has(row.id)) {
          duplicateCount += 1;
          continue;
        }
        seen.add(row.id);
        rows.push(row);
      }

      if (!page.hasMore || !page.nextCursor) break;
      if (page.nextCursor === cursor) {
        throw exportError("Ledger pagination cursor did not advance; export aborted.", 500);
      }
      cursor = page.nextCursor;
    }

    const totalCount = expectedTotal ?? rows.length;
    const complete =
      !totalChanged && duplicateCount === 0 && rows.length === totalCount && pages < MAX_PAGES;

    if (complete) {
      return {
        rows: sortRows(rows),
        totalCount,
        rowCount: rows.length,
        duplicateCount,
        pages,
      };
    }

    lastFailure = {
      rows: rows.length,
      totalCount,
      duplicateCount,
      totalChanged,
      pages,
    };
  }

  const error = exportError(
    `Incomplete ledger export: retrieved ${lastFailure.rows} of ${lastFailure.totalCount} eligible records` +
      (lastFailure.duplicateCount ? ` with ${lastFailure.duplicateCount} duplicate records` : "") +
      ".",
    500,
  );
  error.details = lastFailure;
  throw error;
}

export function encodeLedgerCursor(cursor) {
  const payload = {
    date: String(cursor.date || ""),
    createdAt: String(cursor.createdAt || ""),
    id: String(cursor.id || ""),
    fetched: Number(cursor.fetched) || 0,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeLedgerCursor(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(value), "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object" || !parsed.date || !parsed.createdAt || !parsed.id) {
      throw new Error("missing cursor fields");
    }
    return {
      date: String(parsed.date),
      createdAt: String(parsed.createdAt),
      id: String(parsed.id),
      fetched: Number(parsed.fetched) || 0,
    };
  } catch {
    throw exportError("Invalid ledger pagination cursor.", 400);
  }
}

function normalizeCursor(cursor) {
  if (!cursor) return null;
  if (typeof cursor === "string") return decodeLedgerCursor(cursor);
  return cursor;
}

function normalizePageSize(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return DEFAULT_PAGE_SIZE;
  return Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(numeric)));
}

function exportError(message, status) {
  return Object.assign(new Error(message), { status });
}

export async function insertLedgerRow(userId, input) {
  await ensureLedgerSchema();
  const result = normalizeImportedRow(input);
  if (!result.row) {
    const error = new Error(result.error);
    error.status = 400;
    throw error;
  }

  const row = result.row;
  const sql = getSql();
  const inserted = await sql`
    insert into ledger_entries (
      id,
      user_id,
      trade_date,
      raw,
      buy_amount,
      buy_asset,
      sell_amount,
      sell_asset,
      note,
      source_metadata,
      created_at,
      updated_at
    )
    values (
      ${row.id},
      ${userId},
      ${row.date},
      ${row.raw},
      ${row.buyAmount},
      ${row.buyAsset},
      ${row.sellAmount},
      ${row.sellAsset},
      ${row.note},
      ${JSON.stringify(row.sourceMetadata)},
      ${row.createdAt},
      now()
    )
    on conflict (user_id, id) do update set
      trade_date = excluded.trade_date,
      raw = excluded.raw,
      buy_amount = excluded.buy_amount,
      buy_asset = excluded.buy_asset,
      sell_amount = excluded.sell_amount,
      sell_asset = excluded.sell_asset,
      note = excluded.note,
      source_metadata = excluded.source_metadata,
      updated_at = now()
    returning id, trade_date, raw, buy_amount, buy_asset, sell_amount, sell_asset, note, source_metadata, created_at
  `;

  return dbRowToLedgerRow(inserted[0]);
}

export async function deleteLedgerRow(userId, id) {
  await ensureLedgerSchema();
  const sql = getSql();
  await sql`
    delete from ledger_entries
    where user_id = ${userId} and id = ${id}
  `;
}

export async function updateLedgerRow(userId, id, input) {
  await ensureLedgerSchema();
  const result = normalizeImportedRow({
    ...input,
    id,
    createdAt: input.createdAt || new Date().toISOString(),
  });
  if (!result.row) {
    const error = new Error(result.error);
    error.status = 400;
    throw error;
  }

  const row = result.row;
  const sql = getSql();
  const updated = await sql`
    update ledger_entries
    set
      trade_date = ${row.date},
      raw = ${row.raw},
      buy_amount = ${row.buyAmount},
      buy_asset = ${row.buyAsset},
      sell_amount = ${row.sellAmount},
      sell_asset = ${row.sellAsset},
      note = ${row.note},
      source_metadata = ${JSON.stringify(row.sourceMetadata)},
      updated_at = now()
    where user_id = ${userId} and id = ${id}
    returning id, trade_date, raw, buy_amount, buy_asset, sell_amount, sell_asset, note, source_metadata, created_at
  `;

  if (!updated[0]) {
    const error = new Error("Ledger row not found");
    error.status = 404;
    throw error;
  }

  return dbRowToLedgerRow(updated[0]);
}

export async function importLedgerRows(userId, rows, mode) {
  await ensureLedgerSchema();
  const normalizedRows = rows.map((row, index) => {
    const result = normalizeImportedRow(row, index + 1);
    if (!result.row) {
      const error = new Error(`Row ${index + 1}: ${result.error}`);
      error.status = 400;
      throw error;
    }
    return result.row;
  });

  const sql = getSql();
  const queries = [];
  let existingIds = new Set();

  if (mode === "replace") {
    queries.push(sql`delete from ledger_entries where user_id = ${userId}`);
  } else if (normalizedRows.length) {
    const candidateIds = new Set(normalizedRows.map((row) => row.id));
    existingIds = new Set(
      (await listLedgerRows(userId))
        .map((row) => row.id)
        .filter((id) => candidateIds.has(id)),
    );
  }

  for (const row of normalizedRows) {
    queries.push(sql`
      insert into ledger_entries (
        id,
        user_id,
        trade_date,
        raw,
        buy_amount,
        buy_asset,
        sell_amount,
        sell_asset,
        note,
        source_metadata,
        created_at,
        updated_at
      )
      values (
        ${row.id},
        ${userId},
        ${row.date},
        ${row.raw},
        ${row.buyAmount},
        ${row.buyAsset},
        ${row.sellAmount},
        ${row.sellAsset},
        ${row.note},
        ${JSON.stringify(row.sourceMetadata)},
        ${row.createdAt},
        now()
      )
      on conflict (user_id, id) do update set
        source_metadata = case
          when ledger_entries.source_metadata = '{}'::jsonb and excluded.source_metadata <> '{}'::jsonb
            then excluded.source_metadata
          else ledger_entries.source_metadata
        end,
        updated_at = case
          when ledger_entries.source_metadata = '{}'::jsonb and excluded.source_metadata <> '{}'::jsonb
            then now()
          else ledger_entries.updated_at
        end
    `);
  }

  if (queries.length) {
    await sql.transaction(queries, { isolationMode: "Serializable" });
  }

  return {
    rows: sortRows(await listLedgerRows(userId)),
    importedCount: normalizedRows.filter((row) => !existingIds.has(row.id)).length,
    skippedDuplicateCount: normalizedRows.filter((row) => existingIds.has(row.id)).length,
  };
}
