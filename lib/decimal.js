export function normalizeDecimalString(value) {
  if (value === null || value === undefined) return "";
  let text = String(value).trim();
  if (!text) return "";

  if (/^-?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(text)) {
    text = expandExponential(text);
  }

  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return text;

  let negative = false;
  if (text.startsWith("-")) {
    negative = true;
    text = text.slice(1);
  }

  const [rawWhole, rawFraction = ""] = text.split(".");
  const whole = rawWhole.replace(/^0+(?=\d)/, "") || "0";
  const fraction = rawFraction.replace(/0+$/, "");
  const normalized = fraction ? `${whole}.${fraction}` : whole;
  if (normalized === "0") return "0";
  return negative ? `-${normalized}` : normalized;
}

function expandExponential(text) {
  const match = text.match(/^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if (!match) return text;

  const [, sign, whole, fraction = "", exponentText] = match;
  const exponent = Number(exponentText);
  if (!Number.isFinite(exponent)) return text;

  const digits = `${whole}${fraction}`;
  const decimalIndex = whole.length + exponent;
  if (decimalIndex <= 0) {
    return `${sign}0.${"0".repeat(Math.abs(decimalIndex))}${digits}`;
  }
  if (decimalIndex >= digits.length) {
    return `${sign}${digits}${"0".repeat(decimalIndex - digits.length)}`;
  }
  return `${sign}${digits.slice(0, decimalIndex)}.${digits.slice(decimalIndex)}`;
}

export function divideDecimals(dividend, divisor, places = 18) {
  const left = parseDecimal(dividend);
  const right = parseDecimal(divisor);
  if (!left || !right || right.unscaled === 0n) return "";

  const negative = left.negative !== right.negative;
  const precision = Math.max(0, Number(places) || 0);
  const leftScale = left.scale;
  const rightScale = right.scale;

  let numerator = left.unscaled;
  let denominator = right.unscaled;

  // (left / right) * 10^precision
  const numeratorShift = rightScale + precision;
  if (numeratorShift >= leftScale) {
    numerator *= 10n ** BigInt(numeratorShift - leftScale);
  } else {
    denominator *= 10n ** BigInt(leftScale - numeratorShift);
  }

  const scaledQuotient = numerator / denominator;
  if (scaledQuotient === 0n) return "0";

  const digits = scaledQuotient.toString().padStart(precision + 1, "0");
  const whole = precision ? digits.slice(0, -precision) : digits;
  const fraction = precision ? digits.slice(-precision).replace(/0+$/, "") : "";
  const result = fraction ? `${whole}.${fraction}` : whole;
  return negative ? `-${result}` : result;
}

function parseDecimal(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && !Number.isFinite(value)) return null;
  const normalized = normalizeDecimalString(value);
  const match = normalized.match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if (!match) return null;

  const [, sign, whole, fraction = ""] = match;
  return {
    negative: sign === "-",
    unscaled: BigInt(`${whole}${fraction}`),
    scale: fraction.length,
  };
}
