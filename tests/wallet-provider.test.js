import { afterEach, describe, expect, it } from "vitest";
import { fetchWalletTransactions } from "../lib/wallet-provider.js";

const wallet = "0x89dfcc60005c97611A0177d0e9AA19abEC0af5E8";
const originalEnv = {
  BLOCKSCOUT_API_KEY: process.env.BLOCKSCOUT_API_KEY,
  ETHERSCAN_API_KEY: process.env.ETHERSCAN_API_KEY,
};

afterEach(() => {
  restoreEnv("BLOCKSCOUT_API_KEY", originalEnv.BLOCKSCOUT_API_KEY);
  restoreEnv("ETHERSCAN_API_KEY", originalEnv.ETHERSCAN_API_KEY);
});

describe("wallet provider", () => {
  it("loads and normalizes activity through Etherscan V2 when configured", async () => {
    process.env.ETHERSCAN_API_KEY = "test-key";
    delete process.env.BLOCKSCOUT_API_KEY;
    const requested = [];

    const fetchImpl = async (url) => {
      const parsed = new URL(url);
      requested.push(parsed);
      if (parsed.searchParams.get("action") === "txlist") {
        return jsonResponse({
          status: "1",
          message: "OK",
          result: [
            {
              hash: "0xswap",
              timeStamp: "1780315200",
              blockNumber: "123",
              from: wallet,
              to: "0x2222222222222222222222222222222222222222",
              value: "0",
              gasUsed: "21000",
              gasPrice: "2000000000",
              isError: "0",
              txreceipt_status: "1",
              input: "0x1234",
              functionName: "swap()",
              methodId: "0x1234",
            },
          ],
        });
      }
      return jsonResponse({
        status: "1",
        message: "OK",
        result: [
          {
            hash: "0xswap",
            timeStamp: "1780315200",
            blockNumber: "123",
            from: wallet,
            to: "0x2222222222222222222222222222222222222222",
            value: "20000000",
            tokenDecimal: "6",
            tokenSymbol: "USDC",
            contractAddress: "0xaaaa",
            functionName: "transfer(address,uint256)",
          },
        ],
      });
    };

    const result = await fetchWalletTransactions({
      address: wallet,
      chainId: "base",
      startDate: "2026-06-01",
      endDate: "2026-06-30",
      fetchImpl,
    });

    expect(requested).toHaveLength(2);
    for (const url of requested) {
      expect(url.origin + url.pathname).toBe("https://api.etherscan.io/v2/api");
      expect(url.searchParams.get("chainid")).toBe("8453");
      expect(url.searchParams.get("address")).toBe(wallet);
      expect(url.searchParams.get("apikey")).toBe("test-key");
    }
    expect(result.meta.provider).toBe("Etherscan API");
    expect(result.transactions[0]).toMatchObject({
      type: "transfer",
      summary: "Sent 20 USDC",
      fee: { amount: "0.000042", symbol: "ETH" },
      sentAssets: [{ amount: "20", symbol: "USDC", contractAddress: "0xaaaa" }],
    });
  });

  it("uses the Blockscout API with an API key when configured", async () => {
    process.env.BLOCKSCOUT_API_KEY = "proapi_test";
    delete process.env.ETHERSCAN_API_KEY;
    const requested = [];

    const fetchImpl = async (url) => {
      requested.push(new URL(url));
      return jsonResponse({ items: [], next_page_params: null });
    };

    const result = await fetchWalletTransactions({
      address: wallet,
      chainId: "arbitrum",
      startDate: "2026-06-01",
      endDate: "2026-06-30",
      fetchImpl,
    });

    expect(requested).toHaveLength(2);
    for (const url of requested) {
      expect(url.origin + url.pathname).toContain("/42161/api/v2/addresses/");
      expect(url.searchParams.get("apikey")).toBe("proapi_test");
    }
    expect(result.meta.provider).toBe("Blockscout API");
  });

  it("falls back to the public reader when Blockscout returns a Cloudflare challenge", async () => {
    delete process.env.BLOCKSCOUT_API_KEY;
    delete process.env.ETHERSCAN_API_KEY;
    const requested = [];

    const fetchImpl = async (url) => {
      const target = String(url);
      requested.push(target);
      if (target.startsWith("https://r.jina.ai/")) {
        const isTokenTransfers = target.includes("/token-transfers");
        const payload = isTokenTransfers
          ? { items: [], next_page_params: null }
          : {
              items: [
                {
                  hash: "0xfallback",
                  timestamp: "2026-06-03T12:00:00.000Z",
                  block_number: 123,
                  status: "ok",
                  from: { hash: wallet },
                  to: { hash: "0x2222222222222222222222222222222222222222" },
                  value: "1000000000000000",
                  fee: { value: "21000000000000" },
                  raw_input: "0x",
                  method: null,
                },
              ],
              next_page_params: null,
            };
        return new Response(
          `Title:\n\nURL Source: ${target}\n\nMarkdown Content:\n${JSON.stringify(payload)}`,
          { status: 200, headers: { "content-type": "text/plain" } },
        );
      }
      return new Response("<!DOCTYPE html><title>Just a moment...</title>", {
        status: 403,
        headers: { "content-type": "text/html; charset=UTF-8" },
      });
    };

    const result = await fetchWalletTransactions({
      address: wallet,
      chainId: "polygon",
      startDate: "2026-06-01",
      endDate: "2026-06-30",
      fetchImpl,
    });

    expect(requested.filter((url) => url.startsWith("https://r.jina.ai/"))).toHaveLength(2);
    expect(result.transactions[0]).toMatchObject({
      hash: "0xfallback",
      type: "transfer",
      summary: "Sent 0.001 POL",
    });
  });

  it("explains how to recover when the public fallback also fails", async () => {
    delete process.env.BLOCKSCOUT_API_KEY;
    delete process.env.ETHERSCAN_API_KEY;

    const fetchImpl = async (url) =>
      String(url).startsWith("https://r.jina.ai/")
        ? new Response("upstream error", { status: 503 })
        : new Response("<!DOCTYPE html><title>Just a moment...</title>", {
            status: 403,
            headers: { "content-type": "text/html; charset=UTF-8" },
          });

    await expect(
      fetchWalletTransactions({
        address: wallet,
        chainId: "polygon",
        startDate: "2026-06-01",
        endDate: "2026-06-30",
        fetchImpl,
      }),
    ).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining("BLOCKSCOUT_API_KEY"),
    });
  });

  it("reports paid-plan chain restrictions from Etherscan clearly", async () => {
    process.env.ETHERSCAN_API_KEY = "test-key";
    delete process.env.BLOCKSCOUT_API_KEY;

    const fetchImpl = async () =>
      jsonResponse({
        status: "0",
        message: "NOTOK",
        result:
          "Free API access is not supported for this chain. Please upgrade your api plan for full chain coverage.",
      });

    await expect(
      fetchWalletTransactions({
        address: wallet,
        chainId: "base",
        startDate: "2026-06-01",
        endDate: "2026-06-30",
        fetchImpl,
      }),
    ).rejects.toThrow("does not include Base");
  });
});

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
