/**
 * Pricing configuration.
 *
 * Values are read from env at boot and validated here so a missing or
 * malformed value fails fast (process refuses to start) rather than
 * surfacing as NaN/undefined to a customer at request time.
 */

const parsePositiveNumber = (raw, name) => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`${name} must be a positive number (got: ${raw})`);
  }
  return n;
};

const smsSenderAmount = parsePositiveNumber(
  process.env.SMS_SENDER_FEE,
  'SMS_SENDER_FEE'
);

const smsSenderCurrency = String(
  process.env.SMS_SENDER_FEE_CURRENCY || 'KES'
).toUpperCase();

module.exports = {
  smsSender: {
    amount: smsSenderAmount,
    currency: smsSenderCurrency,
  },
};