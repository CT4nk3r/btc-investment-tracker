import { ASSETS } from "./ledger.js";

export const WALLET_CHAINS = {
  ethereum: {
    id: "ethereum",
    chainId: 1,
    name: "Ethereum",
    nativeSymbol: "ETH",
    explorerUrl: "https://etherscan.io",
    blockscoutApiUrl: "https://eth.blockscout.com/api/v2",
  },
  polygon: {
    id: "polygon",
    chainId: 137,
    name: "Polygon",
    nativeSymbol: "POL",
    explorerUrl: "https://polygonscan.com",
    blockscoutApiUrl: "https://polygon.blockscout.com/api/v2",
  },
  base: {
    id: "base",
    chainId: 8453,
    name: "Base",
    nativeSymbol: "ETH",
    explorerUrl: "https://basescan.org",
    blockscoutApiUrl: "https://base.blockscout.com/api/v2",
  },
  arbitrum: {
    id: "arbitrum",
    chainId: 42161,
    name: "Arbitrum One",
    nativeSymbol: "ETH",
    explorerUrl: "https://arbiscan.io",
    blockscoutApiUrl: "https://arbitrum.blockscout.com/api/v2",
  },
};

export function isEvmAddress(value) {
  return /^0x[a-fA-F0-9]{40}$/.test(String(value || "").trim());
}

const KNOWN_TOKEN_CONTRACTS = {
  ethereum: {
    "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": "USDC",
    "0xdac17f958d2ee523a2206206994597c13d831ec7": "USDT",
    "0x6b175474e89094c44da98b954eedeac495271d0f": "DAI",
    "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599": "WBTC",
  },
  polygon: {
    "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359": "USDC",
    "0x2791bca1f2de4661ed88a30c99a7a9449aa84174": "USDC",
    "0xc2132d05d31c914a87c6611c10748aeb04b58e8f": "USDT",
    "0x8f3cf7ad23cd3cadbd9735aff958023239c6a063": "DAI",
    "0x1bfd67037b42cf73acf2047067bd4f2c47d9bfd6": "WBTC",
  },
  base: {
    "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": "USDC",
  },
  arbitrum: {
    "0xaf88d065e77c8cc2239327c5edb3a432268e5831": "USDC",
    "0xff970a61a04b1ca14834a43f5de4533ebddb5cc8": "USDC",
    "0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f": "WBTC",
  },
};

const KNOWN_SYMBOL_CONTRACTS = Object.fromEntries(
  Object.entries(KNOWN_TOKEN_CONTRACTS).map(([chainId, contracts]) => {
    const bySymbol = {};
    for (const [contract, symbol] of Object.entries(contracts)) {
      if (!bySymbol[symbol]) bySymbol[symbol] = [];
      bySymbol[symbol].push(contract);
    }
    return [chainId, bySymbol];
  }),
);

export function walletTransactionToLedgerRows(transaction, chainId) {
  if (transaction.status === "failed" || !transaction.timestamp || !transaction.hash) return [];

  const chain = WALLET_CHAINS[chainId];
  if (!chain) return [];

  const rawSentAssets = Array.isArray(transaction.sentAssets) ? transaction.sentAssets : [];
  const rawReceivedAssets = Array.isArray(transaction.receivedAssets) ? transaction.receivedAssets : [];
  const sentAssets = importableAssets(rawSentAssets, chainId);
  const receivedAssets = importableAssets(rawReceivedAssets, chainId);
  const twoSided = rawSentAssets.length > 0 && rawReceivedAssets.length > 0;
  const partialUnsupportedSwap =
    twoSided && (!sentAssets.length || !receivedAssets.length);
  const effectiveFlows = partialUnsupportedSwap
    ? { sentAssets: [], receivedAssets: [] }
    : netSameAssetFlows(sentAssets, receivedAssets);
  const ledgerSentAssets = effectiveFlows.sentAssets;
  const ledgerReceivedAssets = effectiveFlows.receivedAssets;
  const base = {
    date: transaction.timestamp.slice(0, 10),
    raw: transaction.summary,
    note: `Imported from ${chain.name} wallet activity (${transaction.hash})`,
    createdAt: transaction.timestamp,
    sourceMetadata: {
      sourceType: "wallet_import",
      chainId,
      chainName: chain.name,
      walletAddress: transaction.walletAddress || null,
      transactionHash: transaction.hash,
      explorerUrl: transaction.explorerUrl,
      blockNumber: transaction.blockNumber,
      status: transaction.status,
      counterparty: transaction.counterparty,
      method: transaction.method,
      fee: transaction.fee,
      sentAssets: transaction.sentAssets,
      receivedAssets: transaction.receivedAssets,
    },
  };
  const rows = [];

  if (
    !partialUnsupportedSwap &&
    ledgerSentAssets.length === 1 &&
    ledgerReceivedAssets.length === 1 &&
    ledgerSentAssets[0].symbol !== ledgerReceivedAssets[0].symbol
  ) {
    rows.push({
      ...base,
      id: walletLedgerId(chainId, transaction.hash, "trade"),
      buyAmount: Number(ledgerReceivedAssets[0].amount),
      buyAsset: ledgerReceivedAssets[0].symbol,
      sellAmount: Number(ledgerSentAssets[0].amount),
      sellAsset: ledgerSentAssets[0].symbol,
    });
  } else {
    ledgerSentAssets.forEach((asset, index) => {
      rows.push({
        ...base,
        id: walletLedgerId(chainId, transaction.hash, `sent-${index}`),
        buyAmount: Number(asset.amount),
        buyAsset: "EXTERNAL_WALLET",
        sellAmount: Number(asset.amount),
        sellAsset: asset.symbol,
      });
    });
    ledgerReceivedAssets.forEach((asset, index) => {
      rows.push({
        ...base,
        id: walletLedgerId(chainId, transaction.hash, `received-${index}`),
        buyAmount: Number(asset.amount),
        buyAsset: asset.symbol,
        sellAmount: Number(asset.amount),
        sellAsset: "EXTERNAL_WALLET",
      });
    });
  }

  const fee = transaction.fee;
  if (fee && ASSETS.includes(fee.symbol) && Number(fee.amount) > 0) {
    rows.push({
      ...base,
      id: walletLedgerId(chainId, transaction.hash, "fee"),
      raw: `Network fee for ${transaction.summary}`,
      buyAmount: Number(fee.amount),
      buyAsset: "NETWORK_FEE",
      sellAmount: Number(fee.amount),
      sellAsset: fee.symbol,
    });
  }

  return rows;
}

function importableAssets(assets = [], chainId) {
  const chainContracts = KNOWN_TOKEN_CONTRACTS[chainId] || {};
  const chainSymbolContracts = KNOWN_SYMBOL_CONTRACTS[chainId] || {};
  const result = [];
  for (const asset of assets) {
    if (!(Number(asset.amount) > 0)) continue;
    const contract = String(asset.contractAddress || "").toLowerCase();
    let symbol = String(asset.symbol || "");
    if (contract && chainContracts[contract]) {
      symbol = chainContracts[contract];
    } else if (contract && chainSymbolContracts[symbol] && !chainSymbolContracts[symbol].includes(contract)) {
      // Spoofed token reusing a supported ticker from an unknown contract address.
      continue;
    }
    if (!ASSETS.includes(symbol)) continue;
    result.push({ ...asset, symbol });
  }
  return result;
}

function netSameAssetFlows(sentAssets, receivedAssets) {
  if (sentAssets.length !== 1 || receivedAssets.length !== 1) {
    return { sentAssets, receivedAssets };
  }
  if (sentAssets[0].symbol !== receivedAssets[0].symbol) {
    return { sentAssets, receivedAssets };
  }

  const diff = subtractDecimalStrings(receivedAssets[0].amount, sentAssets[0].amount);
  if (!diff) return { sentAssets: [], receivedAssets: [] };
  if (diff.startsWith("-")) {
    return {
      sentAssets: [{ ...sentAssets[0], amount: diff.slice(1) }],
      receivedAssets: [],
    };
  }
  return {
    sentAssets: [],
    receivedAssets: [{ ...receivedAssets[0], amount: diff }],
  };
}

function subtractDecimalStrings(a, b) {
  const places = Math.max(decimalPlaces(a), decimalPlaces(b));
  const diff = toScaledBigInt(a, places) - toScaledBigInt(b, places);
  if (diff === 0n) return "";
  const abs = diff < 0n ? -diff : diff;
  const formatted = formatUnits(String(abs), places);
  return diff < 0n ? `-${formatted}` : formatted;
}

function walletLedgerId(chainId, hash, suffix) {
  return `wallet:${chainId}:${String(hash).toLowerCase()}:${suffix}`;
}

export function normalizeWalletTransactions({
  address,
  chain,
  normalTransactions = [],
  tokenTransfers = [],
}) {
  const wallet = address.toLowerCase();
  const byHash = new Map();

  for (const transaction of normalTransactions) {
    if (!transaction.hash) continue;
    byHash.set(transaction.hash, createTransaction(transaction, chain));
  }

  for (const transfer of tokenTransfers) {
    if (!transfer.hash) continue;
    if (!byHash.has(transfer.hash)) {
      byHash.set(transfer.hash, createTransaction(transfer, chain));
    }
    const transaction = byHash.get(transfer.hash);
    addFlow(transaction, wallet, {
      from: transfer.from,
      to: transfer.to,
      value: transfer.value,
      decimals: transfer.decimals,
      symbol: transfer.symbol || "TOKEN",
      contractAddress: transfer.contractAddress || null,
    });
  }

  for (const raw of normalTransactions) {
    const transaction = byHash.get(raw.hash);
    if (!transaction || !hasPositiveValue(raw.value)) continue;
    addFlow(transaction, wallet, {
      from: raw.from,
      to: raw.to,
      value: raw.value,
      decimals: 18,
      symbol: chain.nativeSymbol,
      contractAddress: null,
    });
  }

  return [...byHash.values()]
    .map((transaction) => finalizeTransaction(transaction, wallet))
    .filter((transaction) => transaction.timestamp)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

function createTransaction(raw, chain) {
  return {
    hash: raw.hash,
    timestamp: normalizeTimestamp(raw.timestamp),
    blockNumber: Number(raw.blockNumber) || null,
    status: raw.status === "error" || raw.status === "0" ? "failed" : "success",
    from: raw.from || null,
    to: raw.to || null,
    method: raw.method || null,
    input: raw.input || null,
    fee: raw.feeWei && hasPositiveValue(raw.feeWei)
      ? {
          amount: formatUnits(raw.feeWei, 18),
          symbol: chain.nativeSymbol,
        }
      : null,
    explorerUrl: `${chain.explorerUrl}/tx/${raw.hash}`,
    sentAssets: [],
    receivedAssets: [],
  };
}

function addFlow(transaction, wallet, asset) {
  const from = String(asset.from || "").toLowerCase();
  const to = String(asset.to || "").toLowerCase();
  if (from !== wallet && to !== wallet) return;

  const flow = {
    amount: formatUnits(asset.value, asset.decimals),
    symbol: asset.symbol,
    contractAddress: asset.contractAddress,
  };
  if (!hasPositiveValue(flow.amount)) return;

  if (from === wallet && to !== wallet) mergeAsset(transaction.sentAssets, flow);
  if (to === wallet && from !== wallet) mergeAsset(transaction.receivedAssets, flow);
}

function mergeAsset(assets, next) {
  const existing = assets.find(
    (asset) =>
      asset.symbol === next.symbol &&
      String(asset.contractAddress || "").toLowerCase() ===
        String(next.contractAddress || "").toLowerCase(),
  );
  if (!existing) {
    assets.push(next);
    return;
  }

  existing.amount = addDecimalStrings(existing.amount, next.amount);
}

function finalizeTransaction(transaction, wallet) {
  const from = String(transaction.from || "").toLowerCase();
  const to = String(transaction.to || "").toLowerCase();
  const hasSent = transaction.sentAssets.length > 0;
  const hasReceived = transaction.receivedAssets.length > 0;
  const method = cleanMethod(transaction.method);
  const hasInput = transaction.input && transaction.input !== "0x";

  let type = "unknown";
  let summary = "Undecoded transaction";

  if (hasSent && hasReceived) {
    type = "swap";
    summary = `Swapped ${formatAssetList(transaction.sentAssets)} for ${formatAssetList(transaction.receivedAssets)}`;
  } else if (hasSent || hasReceived) {
    type = "transfer";
    summary = hasSent
      ? `Sent ${formatAssetList(transaction.sentAssets)}`
      : `Received ${formatAssetList(transaction.receivedAssets)}`;
  } else if (method || hasInput) {
    type = "contract_interaction";
    summary = method ? `Contract interaction: ${method}` : "Undecoded contract interaction";
  }

  const counterparty =
    from === wallet
      ? transaction.to
      : to === wallet
        ? transaction.from
        : transaction.to || transaction.from;

  return {
    ...transaction,
    walletAddress: wallet,
    fee: from === wallet ? transaction.fee : null,
    type,
    summary,
    counterparty: counterparty || null,
  };
}

function cleanMethod(method) {
  const value = String(method || "").trim();
  if (!value) return null;
  return value.replace(/\(.*/, "");
}

function formatAssetList(assets) {
  return assets.map((asset) => `${asset.amount} ${asset.symbol}`).join(" + ");
}

function normalizeTimestamp(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function formatUnits(value, decimals = 18) {
  const raw = String(value ?? "0").trim();
  if (!/^\d+$/.test(raw)) return "0";

  const places = Math.max(0, Number(decimals) || 0);
  const padded = raw.padStart(places + 1, "0");
  const whole = places ? padded.slice(0, -places) : padded;
  const fraction = places ? padded.slice(-places).replace(/0+$/, "") : "";
  return fraction ? `${whole}.${fraction}` : whole;
}

function addDecimalStrings(a, b) {
  const places = Math.max(decimalPlaces(a), decimalPlaces(b));
  const left = toScaledBigInt(a, places);
  const right = toScaledBigInt(b, places);
  return formatUnits(String(left + right), places);
}

function decimalPlaces(value) {
  return String(value).split(".")[1]?.length || 0;
}

function toScaledBigInt(value, places) {
  const [whole, fraction = ""] = String(value).split(".");
  return BigInt(`${whole}${fraction.padEnd(places, "0")}`);
}

function hasPositiveValue(value) {
  return /^\d*\.?\d+$/.test(String(value || "")) && Number(value) > 0;
}
