import { MemoryStorage, TelegramClient } from "@mtcute/web";
import { scanChats } from "./scan.js";
import { clearsHistoryOnly, deleteForMe } from "./delete-history.js";
import { scanScope } from "./scope.js";
import {
  encryptSession, forgetSavedSession, minimumPasswordLength, readSavedSession, storageKey,
  storeSavedSession, unlockSession,
} from "./saved-session.js";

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
const instrument = element("instrument");
const drawScope = scanScope(element("scope"));
const scanMeter = element("scan-meter");
const signOutButton = element("sign-out");
const review = element("review");
const scanResults = element("scan-results");
const scanViews = element("scan-views");
const showMatches = element("show-matches");
const showInactive = element("show-inactive");
const showUnavailable = element("show-unavailable");
const viewDescription = element("view-description");
const activityDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const matches = element("matches");
const unavailableList = element("unavailable-chats");
const selectDeletions = element("select-deletions");
const reviewDeletions = element("review-deletions");
const selectAll = element("select-all");
const reviewButton = element("review-selected");
const confirmDialog = element("confirm");
const confirmAction = element("confirm-action");
const deletionDenied = new Set([
  "CHANNEL_INVALID", "CHANNEL_PRIVATE", "CHANNEL_PARICIPANT_MISSING", "CHANNEL_PARTICIPANT_MISSING",
  "CHANNEL_TOO_BIG", "CHAT_ADMIN_REQUIRED", "CHAT_ID_INVALID", "PEER_ID_INVALID", "USER_ID_INVALID",
  "USER_NOT_PARTICIPANT", "USER_BANNED_IN_CHANNEL", "MESSAGE_ID_INVALID", "MSG_ID_INVALID",
]);

let client;
let auth;
let activeRecord;
let candidates = [];
let unavailable = [];
let inactiveDirect = [];
let view = "matches";
let confirmation;
let visibleUnavailable = [];
let busy = false;
let revision = 0;
let hiddenSince;
let lockTimer;
const backgroundLockMs = 60_000;

function setBusy(value) {
  busy = value;
  for (const form of [credentials, prompt, unlock, protect]) {
    for (const control of form.elements) control.disabled = value;
  }
  scanButton.disabled = value;
  showMatches.disabled = value;
  showInactive.disabled = value;
  showUnavailable.disabled = value;
  signOutButton.disabled = value;
  lockButton.disabled = value;
  forgetButton.disabled = value;
  for (const list of [matches, unavailableList]) {
    for (const checkbox of list.querySelectorAll("input")) checkbox.disabled = value;
  }
  updateSelection();
  updateDeletionSelection();
}

function showScanState(state, label, checked) {
  instrument.dataset.state = state;
  element("scope-state").textContent = label;
  element("scan-counter").textContent = String(checked).padStart(3, "0");
  element("scan-label").textContent = state === "scanning" ? "Scanning…" :
    state === "complete" || state === "partial" ? "Scan again" : "Scan chats";
  if (state === "scanning") scanMeter.removeAttribute("value");
  else scanMeter.value = state === "complete" ? 1 : 0;
  drawScope(state);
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
  revision++;
  clearTimeout(lockTimer);
  hiddenSince = undefined;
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
  const closed = clearClient();
  showSignedOut(text);
  await closed;
}

function showSignedOut(text) {
  candidates = [];
  confirmation = undefined;
  visibleUnavailable = [];
  if (confirmDialog.open) confirmDialog.close("cancel");
  element("confirmation-list").replaceChildren();
  unavailable = [];
  inactiveDirect = [];
  view = "matches";
  scanResults.hidden = true;
  scanButton.hidden = true;
  instrument.hidden = true;
  showScanState("idle", "Standby", 0);
  matches.replaceChildren();
  unavailableList.replaceChildren();
  element("unavailable").hidden = true;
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
  scanButton.hidden = false;
  instrument.hidden = false;
  remember.hidden = Boolean(activeRecord) || !globalThis.crypto?.subtle;
  remember.open = false;
  lockButton.hidden = !activeRecord;
  status.textContent = "Connected.";
  if (document.hidden) startBackgroundTimer();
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
  const number = element("phone").value.replace(/[\s()-]/g, "");
  const code = element("country-code").value.trim().replace(/^\+/, "");
  const nationalNumber = code === "91" && /^0\d{10}$/.test(number) ? number.slice(1) : number;
  const internationalNumber = number.startsWith("+");
  const phone = internationalNumber ? number : "+" + code + nationalNumber;
  if (!Number.isSafeInteger(apiId) || apiId < 1 || apiId > 2147483647) {
    status.textContent = "Enter a valid Telegram API ID.";
    return;
  }
  if ((!internationalNumber && !/^[1-9]\d{0,2}$/.test(code)) || !/^\+[1-9]\d{6,14}$/.test(phone)) {
    status.textContent = "Check the country code and phone number.";
    return;
  }

  setBusy(true);
  status.textContent = "Requesting a login code from Telegram…";
  const attempt = revision;
  try {
    client = createClient(apiId, apiHash);
    auth = { phone };
    credentials.reset();
    const sentCode = await client.sendCode({ phone });
    if (attempt !== revision) return;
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
    if (attempt !== revision) return;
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
  const attempt = revision;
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
    if (attempt !== revision) return;
    auth = undefined;
    showConnected();
  } catch (error) {
    if (attempt !== revision) return;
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
  const current = client;
  try {
    const { id: apiId, hash: apiHash } = await current.getApiCredentials();
    const session = await current.exportSession();
    const record = await encryptSession(password, { apiId, apiHash, session });
    if (client !== current) return;
    if (readSavedSession() !== null) {
      status.textContent = "Another tab already saved a sign-in. Lock or close this tab before using it.";
      return;
    }
    storeSavedSession(record);
    activeRecord = record;
    showConnected();
    status.textContent = "Encrypted sign-in saved in this browser.";
  } catch {
    if (client === current) {
      status.textContent = "Couldn’t save the sign-in on this device. You can still scan now.";
    }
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
  const attempt = revision;
  try {
    const { apiId, apiHash, session } = await unlockSession(password, record);
    if (attempt !== revision) return;
    if (readSavedSession() !== record) {
      showSignedOut("The saved sign-in changed in another tab.");
      return;
    }
    const current = createClient(apiId, apiHash);
    client = current;
    await current.importSession(session);
    if (client !== current) return;
    await current.getMe();
    if (client !== current) return;
    if (readSavedSession() !== record) {
      await resetSignIn("The saved sign-in changed in another tab.");
      return;
    }
    activeRecord = record;
    showConnected();
  } catch (error) {
    if (attempt !== revision) return;
    const decrypted = Boolean(client);
    const expired = ["AUTH_KEY_UNREGISTERED", "AUTH_KEY_DUPLICATED", "SESSION_REVOKED", "SESSION_EXPIRED"].includes(error?.text);
    const message = expired
      ? "Telegram no longer accepts this session. Remove the saved sign-in below to connect again."
      : describeError(error, decrypted
        ? "Couldn’t verify this session with Telegram. Try again."
        : "Couldn’t unlock. Check your Bitwarden password.");
    await resetSignIn(message);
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
  reviewButton.disabled = busy || count === 0;
  const visibleCount = matches.querySelectorAll("input").length;
  selectAll.disabled = busy || visibleCount === 0;
  selectAll.textContent = count > 0 && count === visibleCount ? "Clear selection" : "Select all";
  reviewButton.textContent = count === 0 ? "Review selected chats" : "Review " + count + " selected";
}

function lastActivityText(chat) {
  return "Last activity: " + activityDate.format(chat.lastActivity * 1000);
}

function chatIcon(chat) {
  const icon = document.createElement("span");
  icon.className = "chat-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = Array.from(chat.label)[0] || "·";
  return icon;
}

function renderMatches(entries, selected) {
  const items = document.createDocumentFragment();
  for (const { chat, index } of entries) {
    const item = document.createElement("li");
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = index;
    checkbox.checked = selected.has(chat.id);
    checkbox.disabled = busy;
    const details = document.createElement("span");
    const title = document.createElement("bdi");
    title.textContent = chat.label;
    details.append(title);
    if (view === "inactive") {
      const activity = document.createElement("small");
      activity.textContent = lastActivityText(chat);
      details.append(activity);
    }
    if (chat.matched) {
      const reasons = document.createElement("small");
      reasons.textContent = chat.score + "/100 · " + chat.reasons.join(", ");
      details.append(reasons);
    }
    label.append(chatIcon(chat), details, checkbox);
    item.append(label);
    items.append(item);
  }
  matches.replaceChildren(items);
  const singular = view === "inactive" ? "inactive group or channel" : "match";
  const plural = view === "inactive" ? "inactive groups and channels" : "matches";
  element("match-count").textContent = entries.length + " " + (entries.length === 1 ? singular : plural);
  review.hidden = entries.length === 0;
  updateSelection();
}

function selectedDeletions() {
  return Array.from(unavailableList.querySelectorAll("input:checked"), (input) => visibleUnavailable[Number(input.value)]);
}

function updateDeletionSelection() {
  const count = selectedDeletions().length;
  const total = unavailableList.querySelectorAll("input").length;
  element("deletion-actions").hidden = total === 0;
  selectDeletions.disabled = busy || total === 0;
  selectDeletions.textContent = count > 0 && count === total ? "Clear selection here" : "Select all here";
  reviewDeletions.disabled = busy || count === 0;
  reviewDeletions.textContent = count === 0 ? "Review deletion" : "Review " + count + " for deletion";
}

function renderUnavailable(entries, selected) {
  visibleUnavailable = entries;
  const items = document.createDocumentFragment();
  for (const [index, chat] of entries.entries()) {
    const activity = view === "inactive" ? " · " + lastActivityText(chat) : "";
    const item = document.createElement("li");
    const label = document.createElement(chat.deletePeer ? "label" : "div");
    label.className = "chat-row";
    const details = document.createElement("span");
    const title = document.createElement("bdi");
    title.textContent = chat.label;
    const info = document.createElement("small");
    info.textContent = chat.blocked + activity;
    if (chat.deletePeer) {
      info.textContent += clearsHistoryOnly(chat) ? " · Clear my history" : " · Delete for me";
    }
    details.append(title, info);
    label.append(chatIcon(chat), details);
    if (chat.deletePeer) {
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = index;
      checkbox.checked = selected.has(chat.id);
      checkbox.disabled = busy;
      label.append(checkbox);
    }
    item.append(label);
    items.append(item);
  }
  unavailableList.replaceChildren(items);
  updateDeletionSelection();
  const heading = view === "inactive" ? "Other inactive chats" : "Unavailable chats";
  element("unavailable-count").textContent = heading + " (" + entries.length + ")";
  element("unavailable").hidden = entries.length === 0;
}

function renderScan(selected = new Set(), selectedForDeletion = new Set()) {
  const entries = candidates.map((chat, index) => ({ chat, index }));
  const keywordMatches = entries.filter(({ chat }) => chat.matched);
  const inactive = entries.filter(({ chat }) => chat.lastActivity)
    .sort((a, b) => a.chat.lastActivity - b.chat.lastActivity);
  const inactiveUnavailable = [...inactiveDirect, ...unavailable.filter((chat) => chat.lastActivity)]
    .sort((a, b) => a.lastActivity - b.lastActivity);

  const isInactive = view === "inactive";
  const isUnavailable = view === "unavailable";
  showMatches.textContent = "Matches (" + keywordMatches.length + ")";
  showInactive.textContent = "Inactive (" + (inactive.length + inactiveUnavailable.length) + ")";
  showUnavailable.textContent = "Unavailable (" + unavailable.length + ")";
  showMatches.setAttribute("aria-pressed", String(view === "matches"));
  showInactive.setAttribute("aria-pressed", String(isInactive));
  showUnavailable.setAttribute("aria-pressed", String(isUnavailable));
  scanViews.dataset.view = view;

  const visible = isInactive ? inactive : isUnavailable ? [] : keywordMatches;
  const other = isInactive ? inactiveUnavailable : isUnavailable ? unavailable : [];
  const descriptions = {
    matches: visible.length
      ? "Review spam and trading keywords and Telegram flags before leaving."
      : "No spam or trading matches found.",
    inactive: visible.length || other.length
      ? "Last message or Telegram event was at least one year ago."
      : "No chats with known activity dates were inactive for at least one year.",
    unavailable: other.length
      ? "You can delete or clear your own chat history where Telegram allows."
      : "No unavailable chats found.",
  };
  viewDescription.textContent = descriptions[view];

  renderMatches(visible, selected);
  renderUnavailable(other, selectedForDeletion);
  scanResults.hidden = false;
}

function changeView(nextView) {
  if (busy || nextView === view) return;
  view = nextView;
  renderScan();
}

showMatches.addEventListener("click", () => changeView("matches"));
showInactive.addEventListener("click", () => changeView("inactive"));
showUnavailable.addEventListener("click", () => changeView("unavailable"));

matches.addEventListener("change", updateSelection);
unavailableList.addEventListener("change", updateDeletionSelection);
selectDeletions.addEventListener("click", () => {
  const checkboxes = unavailableList.querySelectorAll("input");
  const select = selectedDeletions().length !== checkboxes.length;
  for (const checkbox of checkboxes) checkbox.checked = select;
  updateDeletionSelection();
});

selectAll.addEventListener("click", () => {
  const checkboxes = matches.querySelectorAll("input");
  const select = selectedChats().length !== checkboxes.length;
  for (const checkbox of checkboxes) checkbox.checked = select;
  updateSelection();
});

scanButton.addEventListener("click", async () => {
  if (busy || !client) return;
  setBusy(true);
  results.replaceChildren();
  results.hidden = true;
  scanResults.hidden = true;
  status.textContent = "Scanning your chats, including archived chats…";
  const current = client;
  let checked = 0;
  showScanState("scanning", "Scanning", checked);
  try {
    const scan = await scanChats(current, (count) => {
      if (client !== current) return;
      checked = count;
      element("scan-counter").textContent = String(checked).padStart(3, "0");
    });
    if (client !== current) return;
    candidates = scan.matches;
    unavailable = scan.unavailable;
    inactiveDirect = scan.inactiveDirect;
    renderScan();
    if (scan.incomplete) {
      showScanState("partial", "Partial scan", scan.checked);
      status.textContent = "Telegram didn’t provide enough info to continue the scan. Showing the results found so far.";
    } else {
      showScanState("complete", "Scan complete", scan.checked);
      status.textContent = "";
      const heading = element("scan-results-heading");
      const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "start" });
    }
  } catch (error) {
    if (client !== current) return;
    candidates = [];
    unavailable = [];
    inactiveDirect = [];
    visibleUnavailable = [];
    matches.replaceChildren();
    unavailableList.replaceChildren();
    showScanState("error", "Scan failed", checked);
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

function openConfirmation(action, batch) {
  if (busy || !client || !batch.length || confirmDialog.open) return;
  confirmation = { action, batch };
  const list = element("confirmation-list");
  list.replaceChildren();
  const chatCount = batch.length + (batch.length === 1 ? " chat" : " chats");
  if (action === "delete") {
    const clears = batch.filter(clearsHistoryOnly).length;
    confirmAction.textContent = clears === 0 ? "Delete for me" :
      clears === batch.length ? "Clear for me" : "Delete or clear for me";
    element("confirm-title").textContent = confirmAction.textContent + " · " + chatCount + "?";
    element("confirm-description").textContent =
      "This permanently erases your copy of the selected history. Other participants keep theirs. " +
      "Telegram may keep cleared groups or channels in your list.";
    for (const chat of batch) {
      appendListItem(list, chat.label + (clearsHistoryOnly(chat) ? " · Clear my history" : " · Delete for me"));
    }
  } else {
    confirmAction.textContent = "Leave selected chats";
    element("confirm-title").textContent = "Leave " + chatCount + "?";
    element("confirm-description").textContent =
      "Keep the Mini App open while the batch runs. You may need an invite to rejoin a private chat.";
    for (const chat of batch) appendListItem(list, chat.label);
  }
  confirmAction.value = action;
  confirmDialog.returnValue = "cancel";
  confirmDialog.showModal();
}

reviewButton.addEventListener("click", () => openConfirmation("leave", selectedChats()));
reviewDeletions.addEventListener("click", () => openConfirmation("delete", selectedDeletions()));

confirmDialog.addEventListener("close", async () => {
  const pendingConfirmation = confirmation;
  confirmation = undefined;
  element("confirmation-list").replaceChildren();
  if (busy || !client || !pendingConfirmation || confirmDialog.returnValue !== pendingConfirmation.action) return;
  if (pendingConfirmation.action === "delete") {
    await runDeletions(pendingConfirmation.batch);
  } else {
    await runLeaves(pendingConfirmation.batch);
  }
});

async function runLeaves(batch) {
  setBusy(true);
  results.replaceChildren();
  results.hidden = false;
  const current = client;
  const pending = new Set(batch.map((chat) => chat.id));
  const processed = new Set();
  let left = 0;
  let moved = 0;
  let stopped = "";
  try {
    for (const [index, chat] of batch.entries()) {
      if (client !== current) return;
      status.textContent = "Leaving chats (" + (index + 1) + "/" + batch.length + ")…";
      try {
        await current.leaveChat(chat.id);
        if (client !== current) return;
        left++;
        appendListItem(results, "Left " + chat.label);
      } catch (error) {
        if (client !== current) return;
        const blocked = {
          USER_NOT_PARTICIPANT: "You’re no longer a member",
          CHANNEL_PRIVATE: "Banned, private, or otherwise inaccessible",
          CHANNEL_INVALID: "Channel unavailable",
          CHAT_ID_INVALID: "Group unavailable",
          USER_CREATOR: "You own this chat",
          CHAT_ADMIN_REQUIRED: "Telegram denied leaving this chat",
        }[error?.text];
        if (!blocked) {
          stopped = describeError(error, "The batch paused after a Telegram error. Scan again before retrying.");
          appendListItem(results, "Couldn’t confirm leaving " + chat.label + ". " + stopped);
          break;
        }
        unavailable.push({ ...chat, blocked });
        appendListItem(results, chat.label + " · " + blocked);
        moved++;
      }
      processed.add(chat.id);
      pending.delete(chat.id);
      if (index + 1 < batch.length) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (client !== current) return;
    candidates = candidates.filter((chat) => !processed.has(chat.id));
    renderScan(pending);
    status.textContent = "Left " + left + " of " + batch.length + " selected chats." +
      (moved ? " Unavailable: " + moved + "." : "") +
      (stopped ? " Pending: " + pending.size + ". " + stopped : "");
  } finally {
    setBusy(false);
  }
}

async function runDeletions(batch) {
  const current = client;
  const isCurrent = () => current === client;
  const leavesSelected = new Set(selectedChats().map((chat) => chat.id));
  const pending = new Set(batch.map((chat) => chat.id));
  const removed = new Set();
  const changed = new Map();
  let cleared = 0;
  let denied = 0;
  let stopped = "";
  setBusy(true);
  results.replaceChildren();
  results.hidden = false;

  try {
    for (const [index, chat] of batch.entries()) {
      if (!isCurrent()) return;
      status.textContent = "Deleting or clearing for you (" + (index + 1) + "/" + batch.length + ")…";
      try {
        await deleteForMe(current, chat, isCurrent);
        if (!isCurrent()) return;
        if (clearsHistoryOnly(chat)) {
          cleared++;
          changed.set(chat.id, "Your copy of the history was cleared");
          appendListItem(results, "Cleared your history for " + chat.label);
        } else {
          removed.add(chat.id);
          appendListItem(results, "Deleted for you · " + chat.label);
        }
      } catch (error) {
        if (!isCurrent()) return;
        if (!deletionDenied.has(error?.text)) {
          stopped = describeError(error, "Deletion paused after a Telegram error. Scan again to check the results.");
          appendListItem(results, "Couldn’t confirm deletion for " + chat.label + ". " + stopped);
          break;
        }
        denied++;
        changed.set(chat.id, "Telegram declined deletion");
        appendListItem(results, "Telegram declined deletion for " + chat.label);
      }
      pending.delete(chat.id);
      if (index + 1 < batch.length) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (!isCurrent()) return;

    const update = (entries) => entries.filter((chat) => !removed.has(chat.id)).map((chat) => {
      const blocked = changed.get(chat.id);
      return blocked ? { ...chat, blocked, deletePeer: null } : chat;
    });
    unavailable = update(unavailable);
    inactiveDirect = update(inactiveDirect);
    renderScan(leavesSelected, pending);
    status.textContent = "Deleted for you " + removed.size + " · Cleared " + cleared +
      (denied ? " · Declined " + denied : "") +
      (stopped ? " · Pending " + pending.size + ". " + stopped : ".");
  } finally {
    setBusy(false);
  }
}

signOutButton.addEventListener("click", async () => {
  if (busy || !client) return;
  setBusy(true);
  let storageMessage = "";
  const record = activeRecord;
  if (record && readSavedSession() === record) {
    try {
      forgetSavedSession();
    } catch {
      storageMessage = " The encrypted sign-in could not be removed. Clear this site’s data to delete it.";
    }
  }

  let message = "Signed out.";
  let timer;
  try {
    await Promise.race([
      client.logOut(),
      new Promise((_, reject) => { timer = setTimeout(reject, 10_000); }),
    ]);
  } catch {
    message = "Signed out on this device. Revoke this session under Telegram Settings → Devices if it is still listed.";
  } finally {
    clearTimeout(timer);
    try {
      await resetSignIn(message + storageMessage);
    } finally {
      setBusy(false);
    }
  }
});

showSignedOut("");

function lockAfterBackground() {
  if (hiddenSince === undefined || Date.now() - hiddenSince < backgroundLockMs) return;
  void resetSignIn("Locked after the Mini App was in the background.");
}

function startBackgroundTimer() {
  if (hiddenSince !== undefined) return;
  hiddenSince = Date.now();
  lockTimer = setTimeout(lockAfterBackground, backgroundLockMs);
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (client && !element("cleanup").hidden) startBackgroundTimer();
  } else {
    lockAfterBackground();
    clearTimeout(lockTimer);
    hiddenSince = undefined;
  }
});

window.addEventListener("storage", (event) => {
  if ((event.key === storageKey || event.key === null) &&
      activeRecord && readSavedSession() !== activeRecord) {
    void resetSignIn("Locked because the saved sign-in changed in another tab.");
  }
});

window.addEventListener("pagehide", () => {
  void clearClient();
  showSignedOut("");
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) window.location.reload();
});
