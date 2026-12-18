// Some columns are big numbers (Postgres bigint). JSON can't hold those by default,
// so the API sends them as text, e.g. "account_number": "2".
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function (this: bigint) {
  return this.toString();
};
