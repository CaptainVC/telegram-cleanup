import { MemoryStorage, TelegramClient } from "@mtcute/web";
import { scanChats } from "./scan.js";
import { forgetSavedSession, minimumPasswordLength, readSavedSession, saveSession, unlockSession } from "./saved-session.js";

const element = (id) => document.getElementById(id);
const credentials = element("credentials");
const prompt = element("prompt");
const unlock = element("unlock");
const protect = element("protect");
const remember = element("remember");
const lockButton = element("lock");
const forgetButton = element("forget");
const answer = element("answer");
const status = element("status");
const results = element("results");
const scanButton = element("scan");
const signOutButton = element("sign-out");
const review = element("review");
const matches = element("matches");
const reviewButton = element("review-selected");
const confirmDialog = element("confirm");
const selectionLimit = 10;

let client;
let auth;
let activeRecord;
let candidates = [];
let confirmedCandidates = [];
let busy = false;

function setBusy(value) {
  busy = value;
  for (const form of [credentials, prompt, unlock, protect]) {
    for (const control of form.elements) control.disabled = value;
  }
  scanButton.disabled = value;
  signOutButton.disabled = value;
  lockButton.disabled = value;
  forgetButton.disabled = value;
  for (const checkbox of matches.querySelectorAll("input")) checkbox.disabled = value;
  updateSelection();
}

function showPrompt(step, text) {
  auth.step = step;
  const isPassword = step === "password";
  answer.type = isPassword ? "password" : "text";
  answer.inputMode = isPassword || auth.codeUsesText ? "text" : "numeric";
  answer.autocomplete = isPassword ? "off" : "one-time-code";
  element("prompt-label").textContent = isPassword ? "Telegram two-step verification password" : "Telegram login code";
  credentials.hidden = true;
  prompt.hidden = false;
  prompt.reset();
  status.textContent = text;
}

async function clearClient() {
  const current = client;
  client = undefined;
  auth = undefined;
  activeRecord = undefined;
  credentials.reset();
  prompt.reset();
  unlock.reset();
  protect.reset();
  if (current) await current.destroy().catch(() => {});
}

async function resetSignIn(text) {
  try {
    await clearClient();
  } finally {
    showSignedOut(text);
  }
}

function showSignedOut(text) {
  candidates = [];
  confirmedCandidates = [];
  matches.replaceChildren();
  results.replaceChildren();
  results.hidden = true;
  review.hidden = true;
  prompt.hidden = true;
  const hasSavedSignIn = readSavedSession() !== null;
  credentials.hidden = hasSavedSignIn;
  element("saved-sign-in").hidden = !hasSavedSignIn;
  element("forget-sign-in").open = false;
  element("sign-in-title").textContent = hasSavedSignIn ? "Unlock your saved sign-in" : "Connect your account";
  element("sign-in-description").textContent = hasSavedSignIn
    ? "Use the separate unlock password you saved in Bitwarden."
    : "Sign-in goes directly from this device to Telegram.";
  element("sign-in").hidden = false;
  element("cleanup").hidden = true;
  status.textContent = text;
}

function createClient(apiId, apiHash) {
  return new TelegramClient({
    apiId, apiHash, storage: new MemoryStorage(), disableUpdates: true, logLevel: 0,
    initConnectionOptions: { deviceModel: "Telegram Cleanup Mini App" },
  });
}

function showConnected() {
  element("sign-in").hidden = true;
  element("cleanup").hidden = false;
  remember.hidden = Boolean(activeRecord) || !globalThis.crypto?.subtle;
  remember.open = false;
  lockButton.hidden = !activeRecord;
  status.textContent = "Connected. Tap Scan chats when you’re ready.";
}

function describeError(error, message) {
  const flood = /^FLOOD(?:_PREMIUM)?_WAIT_(\d+)$/.exec(String(error?.text));
  return flood ? "Telegram asked you to wait " + flood[1] + " seconds before trying again." : message;
}

credentials.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;

  const apiId = Number(element("api-id").value);
  const apiHash = element("api-hash").value.trim();
  const phone = element("phone").value.replace(/[\s()-]/g, "");
  if (!Number.isSafeInteger(apiId) || apiId < 1 || apiId > 2147483647 || !/^\+[1-9]\d{6,14}$/.test(phone)) {
    status.textContent = "Check the API ID and enter your phone number with its country code.";
    return;
  }

  setBusy(true);
  status.textContent = "Requesting a login code from Telegram…";
  try {
    client = createClient(apiId, apiHash);
    auth = { phone };
    credentials.reset();
    const sentCode = await client.sendCode({ phone });
    if (!sentCode.phoneCodeHash) {
      await resetSignIn("This app needs an existing Telegram account that can receive a standard login code.");
      return;
    }
    if (["email", "email_required", "firebase"].includes(sentCode.type)) {
      await resetSignIn("Telegram requested a sign-in method this app can’t complete. Check your login settings in the official Telegram app.");
      return;
    }
    auth.codeHash = sentCode.phoneCodeHash;
    auth.codeUsesText = ["sms_word", "sms_phrase"].includes(sentCode.type);
    showPrompt("code", "If the code arrives in a Telegram message, minimize this Mini App to read it, then reopen the minimized app.");
  } catch (error) {
    if (error?.text === "SESSION_PASSWORD_NEEDED" && auth) {
      showPrompt("password", "Enter your Telegram two-step verification password.");
    } else {
      await resetSignIn(describeError(error, "Couldn’t request a code. Check your app credentials and phone number, then try again."));
    }
  } finally {
    setBusy(false);
    if (!prompt.hidden) answer.focus();
  }
});

prompt.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || !auth || !client) return;

  const step = auth.step;
  const value = answer.value;
  prompt.reset();
  setBusy(true);
  status.textContent = "Signing in…";
  try {
    if (step === "code") {
      await client.signIn({ phone: auth.phone, phoneCodeHash: auth.codeHash, phoneCode: value.trim() });
    } else {
      await client.checkPassword(value);
    }
    auth = undefined;
    showConnected();
  } catch (error) {
    if (error?.text === "SESSION_PASSWORD_NEEDED") {
      showPrompt("password", "Enter your Telegram two-step verification password.");
    } else if (error?.text === "PHONE_CODE_INVALID" || error?.text === "PASSWORD_HASH_INVALID") {
      status.textContent = step === "code" ? "That code didn’t match. Try again." : "That password didn’t match. Try again.";
    } else {
      await resetSignIn(describeError(error, "Sign-in could not finish. Request a new code if yours expired."));
    }
  } finally {
    setBusy(false);
    if (!prompt.hidden && !element("sign-in").hidden) answer.focus();
  }
});

element("cancel-login").addEventListener("click", async () => {
  setBusy(true);
  try {
    await resetSignIn("Sign-in cancelled.");
  } finally {
    setBusy(false);
  }
});

protect.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || !client || activeRecord) return;
  const password = element("new-password").value;
  protect.reset();
  if (password.length < minimumPasswordLength) {
    status.textContent = "Use a randomly generated Bitwarden password with at least 20 characters.";
    return;
  }

  setBusy(true);
  status.textContent = "Encrypting your sign-in…";
  try {
    const { id: apiId, hash: apiHash } = await client.getApiCredentials();
    const session = await client.exportSession();
    await saveSession(password, { apiId, apiHash, session });
    activeRecord = readSavedSession();
    showConnected();
    status.textContent = "Encrypted sign-in saved in this browser.";
  } catch {
    status.textContent = "Couldn’t save the sign-in on this device. You can still scan now.";
  } finally {
    setBusy(false);
  }
});

unlock.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || client) return;
  const password = element("unlock-password").value;
  const record = readSavedSession();
  unlock.reset();
  if (!record) {
    showSignedOut("The saved sign-in is no longer available. Connect your account again.");
    return;
  }

  setBusy(true);
  status.textContent = "Unlocking your sign-in…";
  try {
    const { apiId, apiHash, session } = await unlockSession(password, record);
    client = createClient(apiId, apiHash);
    await client.importSession(session);
    await client.getMe();
    activeRecord = record;
    showConnected();
  } catch (error) {
    const decrypted = Boolean(client);
    await clearClient();
    const expired = ["AUTH_KEY_UNREGISTERED", "AUTH_KEY_DUPLICATED", "SESSION_REVOKED", "SESSION_EXPIRED"].includes(error?.text);
    const message = expired
      ? "Telegram no longer accepts this session. Remove the saved sign-in below to connect again."
      : describeError(error, decrypted
        ? "Couldn’t verify this session with Telegram. Try again."
        : "Couldn’t unlock. Check your Bitwarden password.");
    showSignedOut(message);
  } finally {
    setBusy(false);
  }
});

forgetButton.addEventListener("click", () => {
  if (busy) return;
  try {
    forgetSavedSession();
    showSignedOut("Saved sign-in removed from this browser.");
  } catch {
    status.textContent = "Couldn’t remove the saved sign-in. Try again or clear this site’s data.";
  }
});

lockButton.addEventListener("click", async () => {
  if (busy || !activeRecord) return;
  setBusy(true);
  try {
    await resetSignIn("Locked.");
  } finally {
    setBusy(false);
  }
});

function selectedChats() {
  return Array.from(matches.querySelectorAll("input:checked"), (input) => candidates[Number(input.value)]);
}

function updateSelection() {
  const count = selectedChats().length;
  reviewButton.disabled = busy || count === 0 || count > selectionLimit;
  reviewButton.textContent = count === 0 ? "Review selected chats" : "Review " + count + " selected";
}

function renderMatches() {
  matches.replaceChildren();
  for (const [index, chat] of candidates.entries()) {
    const item = document.createElement("li");
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = index;
    const details = document.createElement("span");
    const title = document.createElement("bdi");
    title.textContent = chat.label;
    const reasons = document.createElement("small");
    reasons.textContent = chat.score + "/100 · " + chat.reasons.join(", ");
    details.append(title, reasons);
    label.append(checkbox, details);
    item.append(label);
    matches.append(item);
  }
  element("match-count").textContent = candidates.length + (candidates.length === 1 ? " match" : " matches");
  review.hidden = candidates.length === 0;
  updateSelection();
}

matches.addEventListener("change", (event) => {
  if (selectedChats().length > selectionLimit) {
    event.target.checked = false;
    status.textContent = "Choose up to " + selectionLimit + " chats at a time.";
  } else {
    status.textContent = "";
  }
  updateSelection();
});

scanButton.addEventListener("click", async () => {
  if (busy || !client) return;
  setBusy(true);
  results.replaceChildren();
  results.hidden = true;
  review.hidden = true;
  status.textContent = "Scanning up to 2,000 dialogs…";
  try {
    candidates = await scanChats(client);
    renderMatches();
    status.textContent = candidates.length ? "" : "No matches in the chats scanned.";
  } catch (error) {
    candidates = [];
    matches.replaceChildren();
    status.textContent = describeError(error, "The scan failed. Try again or sign out and reconnect.");
  } finally {
    setBusy(false);
  }
});

function appendListItem(list, text) {
  const row = document.createElement("li");
  const label = document.createElement("bdi");
  label.textContent = text;
  row.append(label);
  list.append(row);
}

reviewButton.addEventListener("click", () => {
  confirmedCandidates = selectedChats();
  const list = element("confirmation-list");
  list.replaceChildren();
  for (const chat of confirmedCandidates) appendListItem(list, chat.label);
  confirmDialog.returnValue = "cancel";
  confirmDialog.showModal();
});

confirmDialog.addEventListener("close", async () => {
  const batch = confirmedCandidates;
  confirmedCandidates = [];
  element("confirmation-list").replaceChildren();
  if (confirmDialog.returnValue !== "leave" || busy || !client || batch.length === 0) return;

  setBusy(true);
  results.replaceChildren();
  results.hidden = false;
  let left = 0;
  try {
    for (const [index, chat] of batch.entries()) {
      status.textContent = "Leaving chats (" + (index + 1) + "/" + batch.length + ")…";
      try {
        await client.leaveChat(chat.id);
        candidates = candidates.filter((candidate) => candidate.id !== chat.id);
        left++;
        appendListItem(results, "Left " + chat.label);
      } catch (error) {
        appendListItem(results, "Couldn’t confirm leaving " + chat.label + ". " + describeError(error, "Scan again before retrying."));
        if (!["USER_CREATOR", "CHAT_ADMIN_REQUIRED"].includes(error?.text)) break;
      }
      if (index + 1 < batch.length) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    renderMatches();
    status.textContent = "Left " + left + " of " + batch.length + " selected chats.";
  } finally {
    setBusy(false);
  }
});

signOutButton.addEventListener("click", async () => {
  if (busy || !client) return;
  setBusy(true);
  let message = "Signed out.";
  const record = activeRecord;
  try {
    await client.logOut();
  } catch {
    message = "Signed out on this device. Revoke this session under Telegram Settings → Devices if it is still listed.";
  } finally {
    try {
      if (record && readSavedSession() === record) {
        try {
          forgetSavedSession();
        } catch {
          message += " The encrypted sign-in could not be removed. Clear this site’s data to delete it.";
        }
      }
      await resetSignIn(message);
    } finally {
      setBusy(false);
    }
  }
});

showSignedOut("");

window.addEventListener("pagehide", () => {
  void clearClient();
  showSignedOut("");
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) window.location.reload();
});
