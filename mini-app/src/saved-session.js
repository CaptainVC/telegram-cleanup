export const storageKey = "telegram-cleanup-encrypted-session";
const version = 1;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const additionalData = encoder.encode("telegram-cleanup:session:v1");
export const minimumPasswordLength = 20;

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes));
}

function decode(text) {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

async function deriveKey(password, salt) {
  const material = await crypto.subtle.importKey(
    "raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 600_000, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export function readSavedSession() {
  try {
    return localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

export async function encryptSession(password, data) {
  if (password.length < minimumPasswordLength) throw new Error("Short unlock password");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData }, key, encoder.encode(JSON.stringify(data)),
  );
  return JSON.stringify({
    version, salt: encode(salt), iv: encode(iv), ciphertext: encode(new Uint8Array(ciphertext)),
  });
}

export async function unlockSession(password, record) {
  if (record.length > 8192) throw new Error("Invalid saved sign-in");
  const stored = JSON.parse(record);
  if (stored?.version !== version) throw new Error("Invalid saved sign-in version");
  const salt = decode(stored.salt);
  const iv = decode(stored.iv);
  if (salt.length !== 16 || iv.length !== 12) throw new Error("Invalid saved sign-in");

  const key = await deriveKey(password, salt);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData }, key, decode(stored.ciphertext),
  );
  const data = JSON.parse(decoder.decode(plaintext));
  if (!Number.isInteger(data.apiId) || data.apiId < 1 || data.apiId > 2147483647 ||
      !/^[a-f\d]{32}$/i.test(data.apiHash) || typeof data.session !== "string" || !data.session) {
    throw new Error("Invalid saved sign-in");
  }
  return data;
}

export function storeSavedSession(record) {
  localStorage.setItem(storageKey, record);
}

export function forgetSavedSession() {
  localStorage.removeItem(storageKey);
}
