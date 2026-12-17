import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { hasClerkEnv, hasDatabaseEnv } from "@/lib/env";
import { buildExportArtifact } from "@/lib/export";
import { listAllLedgerRowsForExport } from "@/lib/ledger-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const gate = await requireLedgerRuntime();
    if (gate) return gate;

    const { userId } = await auth();
    const url = new URL(request?.url || "http://localhost/api/ledger/export");
    const format = String(url.searchParams.get("format") || "json").toLowerCase();
    if (format !== "csv" && format !== "json") {
      return NextResponse.json(
        { error: "Unsupported export format. Use format=csv or format=json." },
        { status: 400 },
      );
    }

    const result = await listAllLedgerRowsForExport(userId);
    const artifact = buildExportArtifact({
      rows: result.rows,
      expectedRowCount: result.totalCount,
      exportedAt: new Date().toISOString(),
      metadata: {
        exportFormat: format,
        sourceRowCount: result.totalCount,
        batchesFetched: result.pages,
      },
    });

    const duplicateCount = result.duplicateCount + artifact.meta.duplicateCount;
    const complete =
      artifact.meta.complete &&
      duplicateCount === 0 &&
      artifact.meta.recordCount === result.totalCount;

    if (!complete) {
      return NextResponse.json(
        {
          error: `Incomplete transaction export: exported ${artifact.meta.recordCount} of ${result.totalCount} eligible records.`,
          recordCount: artifact.meta.recordCount,
          expectedRowCount: result.totalCount,
          duplicateCount,
          complete: false,
        },
        { status: 500 },
      );
    }

    const body = format === "csv" ? artifact.csv : artifact.json;
    const checksum = await sha256Hex(body);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const extension = format === "csv" ? "csv" : "json";
    const contentType = format === "csv" ? "text/csv;charset=utf-8" : "application/json;charset=utf-8";

    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="btc-investment-tracker-${dateStamp}.${extension}"`,
        "Cache-Control": "no-store",
        "X-Export-Record-Count": String(artifact.meta.recordCount),
        "X-Export-Expected-Count": String(result.totalCount),
        "X-Export-Complete": "true",
        "X-Export-Duplicate-Count": String(duplicateCount),
        "X-Export-Checksum": checksum,
        "X-Export-Format": format,
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: error.message || "Could not export ledger",
        details: error.details,
      },
      { status: error.status || 500 },
    );
  }
}

async function requireLedgerRuntime() {
  if (!hasClerkEnv() || !hasDatabaseEnv()) {
    return NextResponse.json(
      { error: "Public release is not configured yet. Add Clerk and Neon environment variables." },
      { status: 503 },
    );
  }

  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return null;
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
