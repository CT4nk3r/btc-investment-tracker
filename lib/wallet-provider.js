import { normalizeWalletTransactions, WALLET_CHAINS } from "./wallet-transactions.js";

const PAGE_SIZE = 50;
const MAX_PAGES = 5;
const REQUEST_TIMEOUT_MS = 8_000;
const READER_TIMEOUT_MS = 20_000;
const ETHERSCAN_API_URL = "https://api.etherscan.io/v2/api";
const BLOCKSCOUT_PRO_API_URL = "https://api.blockscout.com";
const PUBLIC_READER_URL = "https://r.jina.ai/";

export async function fetchWalletTransactions({
  address,
  chainId,
  startDate,
  endDate,
  fetchImpl = fetch,
}) {
  const chain = WALLET_CHAINS[chainId];
  if (!chain) throw providerError("Unsupported chain.", 400);

  const start = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T23:59:59.999Z`);
  const provider = getProvider();

  const result =
    provider.name === "etherscan"
      ? await fetchEtherscanActivity({ address, chain, start, end, fetchImpl, apiKey: provider.apiKey })
      : await fetchBlockscoutActivity({
          address,
          chain,
          start,
          end,
          fetchImpl,
          baseUrl: provider.baseUrl(chain),
          apiKey: provider.apiKey,
        });

  return {
    transactions: normalizeWalletTransactions({
      address,
      chain,
      normalTransactions: result.normalTransactions,
      tokenTransfers: result.tokenTransfers,
    }),
    meta: {
      provider: result.providerName,
      chain: { id: chain.id, name: chain.name, nativeSymbol: chain.nativeSymbol },
      truncated: result.truncated,
      resultLimit: PAGE_SIZE * MAX_PAGES,
    },
  };
}

function getProvider() {
  const blockscoutApiKey = process.env.BLOCKSCOUT_API_KEY?.trim();
  if (blockscoutApiKey) {
    return {
      name: "blockscout",
      apiKey: blockscoutApiKey,
      baseUrl: (chain) => `${BLOCKSCOUT_PRO_API_URL}/${chain.chainId}/api/v2`,
    };
  }

  const etherscanApiKey = process.env.ETHERSCAN_API_KEY?.trim();
  if (etherscanApiKey) {
    return { name: "etherscan", apiKey: etherscanApiKey };
  }

  return {
    name: "blockscout",
    apiKey: null,
    baseUrl: (chain) => chain.blockscoutApiUrl,
  };
}

async function fetchBlockscoutActivity({ address, chain, start, end, fetchImpl, baseUrl, apiKey }) {
  const authParams = apiKey ? { apikey: apiKey } : {};
  const providerName = apiKey ? "Blockscout API" : "Blockscout";

  const [normalResult, tokenResult] = await Promise.all([
    fetchBlockscoutPages({
      url: `${baseUrl}/addresses/${address}/transactions`,
      start,
      end,
      fetchImpl,
      mapItem: mapBlockscoutTransaction,
      initialParams: authParams,
      providerName,
      apiKeyConfigured: Boolean(apiKey),
    }),
    fetchBlockscoutPages({
      url: `${baseUrl}/addresses/${address}/token-transfers`,
      start,
      end,
      fetchImpl,
      mapItem: mapBlockscoutTokenTransfer,
      initialParams: { ...authParams, type: "ERC-20" },
      providerName,
      apiKeyConfigured: Boolean(apiKey),
    }),
  ]);

  return {
    normalTransactions: normalResult.items,
    tokenTransfers: tokenResult.items,
    truncated: normalResult.truncated || tokenResult.truncated,
    providerName,
  };
}

async function fetchBlockscoutPages({
  url,
  start,
  end,
  fetchImpl,
  mapItem,
  initialParams = {},
  providerName,
  apiKeyConfigured,
}) {
  const items = [];
  let params = initialParams;
  let page = 0;
  let hasMore = false;

  while (page < MAX_PAGES) {
    const response = await fetchJson(url, params, fetchImpl, {
      providerName,
      apiKeyConfigured,
      readerFallback: !apiKeyConfigured,
    });
    const pageItems = Array.isArray(response.items) ? response.items : [];
    let reachedBeforeStart = false;

    for (const item of pageItems) {
      const timestamp = new Date(item.timestamp);
      if (Number.isNaN(timestamp.getTime())) continue;
      if (timestamp < start) {
        reachedBeforeStart = true;
        continue;
      }
      if (timestamp <= end) items.push(mapItem(item));
    }

    const next = response.next_page_params;
    hasMore = Boolean(next);
    page += 1;
    if (!next || reachedBeforeStart) {
      hasMore = false;
      break;
    }
    params = { ...initialParams, ...next };
  }

  return { items, truncated: hasMore };
}

async function fetchEtherscanActivity({ address, chain, start, end, fetchImpl, apiKey }) {
  const [normalResult, tokenResult] = await Promise.all([
    fetchEtherscanPages({
      address,
      chain,
      start,
      end,
      fetchImpl,
      apiKey,
      action: "txlist",
      mapItem: mapEtherscanTransaction,
    }),
    fetchEtherscanPages({
      address,
      chain,
      start,
      end,
      fetchImpl,
      apiKey,
      action: "tokentx",
      mapItem: mapEtherscanTokenTransfer,
    }),
  ]);

  return {
    normalTransactions: normalResult.items,
    tokenTransfers: tokenResult.items,
    truncated: normalResult.truncated || tokenResult.truncated,
    providerName: "Etherscan API",
  };
}

async function fetchEtherscanPages({
  address,
  chain,
  start,
  end,
  fetchImpl,
  apiKey,
  action,
  mapItem,
}) {
  const items = [];
  let page = 1;
  let hasMore = false;
  let reachedBeforeStart = false;

  while (page <= MAX_PAGES) {
    const response = await fetchJson(
      ETHERSCAN_API_URL,
      {
        chainid: chain.chainId,
        module: "account",
        action,
        address,
        startblock: 0,
        endblock: 99999999,
        page,
        offset: PAGE_SIZE,
        sort: "desc",
        apikey: apiKey,
      },
      fetchImpl,
      { providerName: "Etherscan API", apiKeyConfigured: true },
    );

    const pageItems = parseEtherscanResult(response, chain);
    for (const raw of pageItems) {
      const item = mapItem(raw);
      const timestamp = new Date(item.timestamp);
      if (Number.isNaN(timestamp.getTime())) continue;
      if (timestamp < start) {
        reachedBeforeStart = true;
        continue;
      }
      if (timestamp <= end) items.push(item);
    }

    hasMore = pageItems.length === PAGE_SIZE;
    page += 1;
    if (!hasMore || reachedBeforeStart) {
      hasMore = false;
      break;
    }
  }

  return { items, truncated: hasMore };
}

function parseEtherscanResult(response, chain) {
  const result = response?.result;
  if (response?.status === "1" && Array.isArray(result)) return result;
  if (Array.isArray(result) && /no transactions found/i.test(String(response?.message || ""))) {
    return [];
  }

  const detail = typeof result === "string" && result ? result : String(response?.message || "Unknown error");
  if (/rate limit/i.test(detail)) {
    throw providerError("Explorer rate limit reached. Please try again in a moment.", 429);
  }
  if (/invalid api key|missing\/invalid api key/i.test(detail)) {
    throw providerError("Etherscan API key is missing or invalid. Check ETHERSCAN_API_KEY.", 502);
  }
  if (/free api access is not supported/i.test(detail)) {
    throw providerError(
      `The configured Etherscan API key does not include ${chain.name}. Use a paid explorer plan or Blockscout for this chain.`,
      502,
    );
  }
  throw providerError(`Explorer request failed: ${detail}`, 502);
}

async function fetchJson(
  url,
  params,
  fetchImpl,
  { providerName = "Blockscout", apiKeyConfigured = false, readerFallback = false } = {},
) {
  const target = new URL(url);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) target.searchParams.set(key, String(value));
  }

  try {
    return await requestJson(target, fetchImpl, { providerName, apiKeyConfigured });
  } catch (error) {
    if (readerFallback && error.code === "PUBLIC_EXPLORER_BLOCKED") {
      return await requestJsonThroughReader(target, fetchImpl);
    }
    throw error;
  }
}

async function requestJson(target, fetchImpl, { providerName, apiKeyConfigured }) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetchImpl(target, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
      cache: "no-store",
    });
    if (response.status === 429) {
      throw providerError("Explorer rate limit reached. Please try again in a moment.", 429);
    }
    if (!response.ok) {
      const contentType = response.headers?.get?.("content-type") || "";
      const challenged = response.status === 403 && /text\/html/i.test(contentType);
      if (challenged) {
        if (apiKeyConfigured) {
          throw providerError(
            `${providerName} rejected the request. Check your API key and that your plan covers this chain.`,
            502,
          );
        }
        throw publicExplorerBlockedError();
      }
      if (response.status === 401 || response.status === 402) {
        throw providerError(
          apiKeyConfigured
            ? `${providerName} rejected the request. Check your API key and that your plan covers this chain.`
            : "The explorer requires an API key. Configure ETHERSCAN_API_KEY or BLOCKSCOUT_API_KEY.",
          502,
        );
      }
      throw providerError("Explorer request failed. Please try again later.", 502);
    }
    return await response.json();
  } catch (error) {
    if (error.name === "AbortError") {
      throw providerError("Explorer request timed out. Try a shorter date range.", 504);
    }
    if (error.status) throw error;
    throw providerError("Could not reach the explorer provider.", 502);
  } finally {
    clearTimeout(timeout);
  }
}

async function requestJsonThroughReader(target, fetchImpl) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), READER_TIMEOUT_MS);

  try {
    const response = await fetchImpl(`${PUBLIC_READER_URL}${target.href}`, {
      headers: { Accept: "text/plain" },
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) {
      throw publicExplorerBlockedError();
    }
    const text = await response.text();
    const payload = extractReaderJson(text);
    if (!payload) {
      throw publicExplorerBlockedError();
    }
    return payload;
  } catch (error) {
    if (error.name === "AbortError") {
      throw publicExplorerBlockedError();
    }
    if (error.status) throw error;
    throw publicExplorerBlockedError();
  } finally {
    clearTimeout(timeout);
  }
}

function extractReaderJson(text) {
  const marker = "Markdown Content:";
  const markerIndex = text.indexOf(marker);
  const body = (markerIndex >= 0 ? text.slice(markerIndex + marker.length) : text).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;

  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

function publicExplorerBlockedError() {
  return Object.assign(
    providerError(
      "The public Blockscout explorer blocked this server request. Configure ETHERSCAN_API_KEY or BLOCKSCOUT_API_KEY to load wallet activity.",
      502,
    ),
    { code: "PUBLIC_EXPLORER_BLOCKED" },
  );
}

function mapBlockscoutTransaction(transaction) {
  return {
    hash: transaction.hash,
    timestamp: transaction.timestamp,
    blockNumber: transaction.block_number,
    status: transaction.status,
    from: transaction.from?.hash,
    to: transaction.to?.hash,
    value: transaction.value,
    feeWei: transaction.fee?.value,
    input: transaction.raw_input,
    method: transaction.method,
  };
}

function mapBlockscoutTokenTransfer(transfer) {
  return {
    hash: transfer.transaction_hash,
    timestamp: transfer.timestamp,
    blockNumber: transfer.block_number,
    from: transfer.from?.hash,
    to: transfer.to?.hash,
    value: transfer.total?.value,
    decimals: transfer.total?.decimals ?? transfer.token?.decimals,
    symbol: transfer.token?.symbol,
    contractAddress: transfer.token?.address_hash,
    method: transfer.method,
  };
}

function mapEtherscanTransaction(transaction) {
  return {
    hash: transaction.hash,
    timestamp: fromUnixSeconds(transaction.timeStamp),
    blockNumber: transaction.blockNumber,
    status: transaction.isError === "1" || transaction.txreceipt_status === "0" ? "error" : "ok",
    from: transaction.from,
    to: transaction.to,
    value: transaction.value,
    feeWei: multiplyIntegerStrings(transaction.gasUsed, transaction.gasPrice),
    input: transaction.input,
    method: transaction.functionName || transaction.methodId || null,
  };
}

function mapEtherscanTokenTransfer(transfer) {
  return {
    hash: transfer.hash,
    timestamp: fromUnixSeconds(transfer.timeStamp),
    blockNumber: transfer.blockNumber,
    from: transfer.from,
    to: transfer.to,
    value: transfer.value,
    decimals: transfer.tokenDecimal ?? transfer.decimals,
    symbol: transfer.tokenSymbol,
    contractAddress: transfer.contractAddress,
    method: transfer.functionName || null,
  };
}

function fromUnixSeconds(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(seconds * 1000).toISOString();
}

function multiplyIntegerStrings(left, right) {
  const a = String(left ?? "").trim();
  const b = String(right ?? "").trim();
  if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) return null;
  return (BigInt(a) * BigInt(b)).toString();
}

function providerError(message, status) {
  return Object.assign(new Error(message), { status });
}
