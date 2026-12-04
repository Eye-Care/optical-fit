/* Optical Fit — Phase 3A customer rules.
 * Pure functions only: no DOM, no database, no translations. customers.js imports
 * them in the browser and the Phase 3A test script imports them in Node, so the
 * approved rules are proven outside the UI as well. */

export const NAME_MIN = 2;
export const NAME_MAX = 80;
export const PHONE_MIN = 6;
export const PHONE_MAX = 20;
export const ADDRESS_MAX = 300;
export const NOTES_MAX = 1000;
export const EARLIEST_YEAR = 1900;

/* At least one Unicode letter: Arabic, Latin, Greek, Cyrillic and every other
   script pass; digits-only or punctuation-only names do not (Rev 3 §2.2). */
const LETTER = /\p{L}/u;
/* Digits plus the formatting characters the spec allows. */
const PHONE_CHARS = /^[0-9+\-() ]+$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function codePointLength(value) {
  return [...String(value ?? "")].length;
}

export function collapseSpaces(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

export function preserveLines(value) {
  return String(value ?? "").replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();
}

/* Exact digits after removing formatting only. No country-prefix handling, no
   suffix matching — `+966 55 123 4567` and `0551234567` are different numbers. */
export function phoneDigits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

export function customerReference(id) {
  const numeric = Number(id);
  if (!Number.isSafeInteger(numeric) || numeric < 0) return "";
  return `C-${String(numeric).padStart(5, "0")}`;
}

export function todayIso(now = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function isValidIsoDate(value) {
  const match = ISO_DATE.exec(String(value ?? ""));
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

export function normalizeEmail(value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return "";
  const at = trimmed.lastIndexOf("@");
  if (at <= 0) return trimmed;
  return `${trimmed.slice(0, at)}@${trimmed.slice(at + 1).toLowerCase()}`;
}

/**
 * Normalises a form payload or a stored record into the approved customer shape.
 * Missing values stay empty strings (never zero, never undefined); identity
 * fields are preserved only when the caller passes them in.
 */
export function normalizeCustomer(input = {}, { keepIdentity = true } = {}) {
  const customer = {
    name: collapseSpaces(input.name),
    phone: collapseSpaces(input.phone),
    phoneAlt: collapseSpaces(input.phoneAlt),
    email: normalizeEmail(input.email),
    address: preserveLines(input.address),
    dateOfBirth: collapseSpaces(input.dateOfBirth),
    notes: preserveLines(input.notes),
    archivedAt: input.archivedAt ?? null
  };
  if (keepIdentity && input.id !== undefined && input.id !== null) {
    customer.id = input.id;
    customer.reference = String(input.reference ?? "") || customerReference(input.id);
    customer.createdAt = input.createdAt ?? null;
    customer.updatedAt = input.updatedAt ?? null;
  }
  return customer;
}

/**
 * The hard blocks from Rev 3 §10.2. Returns field flags, never messages, so the
 * UI can translate them and the tests can assert on them.
 */
export function validateCustomer(customer, { now = new Date() } = {}) {
  const errors = {};

  const name = String(customer?.name ?? "");
  if (codePointLength(name) < NAME_MIN || codePointLength(name) > NAME_MAX || !LETTER.test(name)) {
    errors.name = true;
  }

  const phone = String(customer?.phone ?? "");
  if (phone.length < PHONE_MIN || phone.length > PHONE_MAX || !PHONE_CHARS.test(phone)) {
    errors.phone = true;
  }

  const phoneAlt = String(customer?.phoneAlt ?? "");
  if (phoneAlt && (phoneAlt.length < PHONE_MIN || phoneAlt.length > PHONE_MAX || !PHONE_CHARS.test(phoneAlt))) {
    errors.phoneAlt = true;
  }

  const email = String(customer?.email ?? "");
  if (email) {
    const parts = email.split("@");
    const local = parts[0] ?? "";
    const domain = parts[1] ?? "";
    if (parts.length !== 2 || !local || /\s/.test(email) || !domain.includes(".")
      || domain.startsWith(".") || domain.endsWith(".")) {
      errors.email = true;
    }
  }

  const dateOfBirth = String(customer?.dateOfBirth ?? "");
  if (dateOfBirth) {
    if (!isValidIsoDate(dateOfBirth)) errors.dateOfBirth = true;
    else if (Number(dateOfBirth.slice(0, 4)) < EARLIEST_YEAR) errors.dateOfBirth = true;
    else if (dateOfBirth > todayIso(now)) errors.dateOfBirth = true;
  }

  if (String(customer?.address ?? "").length > ADDRESS_MAX) errors.address = true;
  if (String(customer?.notes ?? "").length > NOTES_MAX) errors.notes = true;

  return { valid: Object.keys(errors).length === 0, errors };
}

/* Hard duplicate: exact normalised digits on the primary phone (Rev 3 §2.3). */
export function findPhoneDuplicate(customers, phone, excludeId = null) {
  const digits = phoneDigits(phone);
  if (!digits) return null;
  return (customers || []).find(customer =>
    String(customer?.id) !== String(excludeId)
    && phoneDigits(customer?.phone) === digits
  ) || null;
}

/* Soft duplicate: same name and date of birth, or same email. Never blocks. */
export function findSoftDuplicate(customers, customer, excludeId = null) {
  const name = collapseSpaces(customer?.name).toLowerCase();
  const dateOfBirth = String(customer?.dateOfBirth ?? "");
  const email = String(customer?.email ?? "").toLowerCase();
  if (!name && !email) return null;
  return (customers || []).find(other => {
    if (String(other?.id) === String(excludeId)) return false;
    if (email && String(other?.email ?? "").toLowerCase() === email) return true;
    return Boolean(dateOfBirth)
      && String(other?.dateOfBirth ?? "") === dateOfBirth
      && collapseSpaces(other?.name).toLowerCase() === name;
  }) || null;
}

export function countActiveCustomers(customers) {
  return (customers || []).filter(customer => !customer?.archivedAt).length;
}

/* Customer records created before Phase 3A (or by hand) may miss fields; reading
   never rewrites them, it only fills the view. */
export function normalizeStoredCustomer(record = {}) {
  return {
    ...record,
    reference: String(record.reference ?? "") || customerReference(record.id),
    name: String(record.name ?? ""),
    phone: String(record.phone ?? ""),
    phoneAlt: String(record.phoneAlt ?? ""),
    email: String(record.email ?? ""),
    address: String(record.address ?? ""),
    dateOfBirth: String(record.dateOfBirth ?? ""),
    notes: String(record.notes ?? ""),
    archivedAt: record.archivedAt ?? null
  };
}
