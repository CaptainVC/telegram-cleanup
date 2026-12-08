import { getMarkedPeerId, Long } from "@mtcute/web";
import keywords from "../../keywords.json";

const PAGE_SIZE = 100;
const normalize = (text) => text.normalize("NFKC").toLowerCase()
  .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
const compact = (text) => text.replaceAll(" ", "");

function scoreChat(title, username) {
  const name = normalize(title);
  const handle = normalize(username);
  const handleCompact = compact(handle);
  const matches = (keyword) => {
    const term = normalize(keyword);
    if (term.length <= 3 || term.includes(" ")) {
      if ((" " + name + " ").includes(" " + term + " ") ||
          (" " + handle + " ").includes(" " + term + " ")) return true;
      return term.length > 3 && handleCompact.includes(compact(term));
    }
    return name.includes(term) || handleCompact.includes(term);
  };
  const high = keywords.high.filter(matches);
  const medium = keywords.medium.filter(matches);
  const negative = keywords.negative.filter(matches);
  const score = Math.max(0, Math.min(100, high.length * 25 + medium.length * 10 - negative.length * 20));
  return { score, reasons: [...high, ...medium, ...negative.map((word) => "-" + word)].sort() };
}

function indexPeers(page) {
  const peers = new Map();
  for (const user of page.users) peers.set(user.id, user);
  for (const chat of page.chats) {
    const kind = chat._.startsWith("chat") ? "chat" : "channel";
    peers.set(getMarkedPeerId(chat.id, kind), chat);
  }
  return peers;
}

function paginationPeer(peer, entity) {
  if (peer._ === "peerChat" && entity && entity._ !== "chatEmpty") {
    return { _: "inputPeerChat", chatId: peer.chatId };
  }
  if (peer._ === "peerUser" && entity?.self) return { _: "inputPeerSelf" };
  if (entity?.accessHash == null || entity.min) return null;
  if (peer._ === "peerUser") {
    return { _: "inputPeerUser", userId: peer.userId, accessHash: entity.accessHash };
  }
  return { _: "inputPeerChannel", channelId: peer.channelId, accessHash: entity.accessHash };
}

function indexActivity(messages) {
  const dates = new Map();
  for (const message of messages) {
    if (message.peerId && Number.isFinite(message.date) && message.date > 0) {
      dates.set(getMarkedPeerId(message.peerId) + ":" + message.id, message.date);
    }
  }
  return dates;
}

function deletionTarget(dialog, entity) {
  const peer = dialog.peer;
  if (peer._ === "peerChat") return { _: "inputPeerChat", chatId: peer.chatId };
  if (peer._ === "peerChannel" &&
      (!Number.isInteger(dialog.topMessage) || dialog.topMessage <= 0 || entity?.monoforum || entity?._ === "community")) {
    return null;
  }
  if (entity?.self) return null;
  return paginationPeer(peer, entity);
}

function findNextOffset(dialogs, peers, dates) {
  for (let index = dialogs.length - 1; index >= 0; index--) {
    const dialog = dialogs[index];
    const id = getMarkedPeerId(dialog.peer);
    const date = dates.get(id + ":" + dialog.topMessage);
    if (!date) continue;
    const peer = paginationPeer(dialog.peer, peers.get(id));
    if (peer) return { id, date, peer, message: dialog.topMessage };
  }
  return null;
}

function blockedReason(chat) {
  if (!chat || chat._ === "chatEmpty") return "Deleted or unavailable in Telegram";
  if (chat._.endsWith("Forbidden") || chat.bannedRights?.viewMessages) {
    return "Banned, private, or otherwise inaccessible";
  }
  if (chat.migratedTo) return "Moved to a supergroup";
  if (chat.deactivated) return "Deactivated group";
  if (chat.left) return "You’re no longer a member";
  return "";
}

function cleanLabel(text) {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 160);
}

function reviewDirectChat(id, user, lastActivity) {
  if (!lastActivity || user?.self) return null;
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ");
  const title = cleanLabel(name) || user?.username || "Direct chat " + id;
  return { id, label: title, lastActivity, blocked: "Direct chat" };
}

function oneYearAgo() {
  const cutoff = new Date();
  const month = cutoff.getUTCMonth();
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  if (cutoff.getUTCMonth() !== month) cutoff.setUTCDate(0);
  return Math.floor(cutoff.getTime() / 1000);
}

function reviewChat(dialog, id, chat, lastActivity) {
  const username = chat?.username || chat?.usernames?.find((name) => name.active)?.username || "";
  const title = cleanLabel(chat?.title ?? "") ||
    (dialog.peer._ === "peerChat" ? "Group " : "Channel ") + Math.abs(dialog.peer.chatId ?? dialog.peer.channelId);
  const label = username ? title + " (@" + username + ")" : title;
  const { score, reasons } = scoreChat(title, username);

  const flags = [];
  if (chat?.scam) flags.push("Flagged by Telegram as a scam");
  if (chat?.fake) flags.push("Flagged by Telegram as impersonation");
  if (dialog.spam) flags.push("Marked as spam");
  if (chat?.restricted) flags.push("Restricted by Telegram");

  const blocked = blockedReason(chat);
  if (blocked) return { id, label, blocked, lastActivity };
  const matched = flags.length > 0 || score > 0;
  if (!matched && !lastActivity) return null;
  if (chat.creator) return { id, label, lastActivity, blocked: "You own this chat" };
  if (chat._ === "community" || chat.monoforum) {
    return { id, label, lastActivity, blocked: "Telegram requires leaving this chat in the main app" };
  }
  return { id, label, score, reasons: [...flags, ...reasons], flagged: flags.length > 0, matched, lastActivity };
}

export async function scanChats(client, onProgress) {
  const reviewed = new Map();
  const checked = new Set();
  const knownActivity = new Map();
  const cutoff = oneYearAgo();
  const visitedOffsets = new Set();
  let offset = { date: 0, message: 0, peer: { _: "inputPeerEmpty" } };
  let incomplete = false;

  for (;;) {
    // Use raw dialogs because the high-level iterator discards empty peer records.
    const page = await client.call({
      _: "messages.getDialogs", offsetDate: offset.date, offsetId: offset.message,
      offsetPeer: offset.peer, limit: PAGE_SIZE, hash: Long.ZERO,
    });
    if (page._ === "messages.dialogsNotModified") break;
    const peers = indexPeers(page);
    const dialogs = page.dialogs.filter((dialog) => dialog._ === "dialog");
    const dates = indexActivity(page.messages);
    for (const dialog of dialogs) {
      const id = getMarkedPeerId(dialog.peer);
      checked.add(id);
      const latest = Math.max(
        knownActivity.get(id) ?? 0, dates.get(id + ":" + dialog.topMessage) ?? 0,
      );
      if (latest) knownActivity.set(id, latest);
      const lastActivity = latest && latest <= cutoff ? latest : null;
      const entity = peers.get(id);
      const chat = dialog.peer._ === "peerUser"
        ? reviewDirectChat(id, entity, lastActivity)
        : reviewChat(dialog, id, entity, lastActivity);
      if (chat) {
        reviewed.set(id, {
          ...chat, deletePeer: deletionTarget(dialog, entity), topMessage: dialog.topMessage,
        });
      } else {
        reviewed.delete(id);
      }
    }
    onProgress?.(checked.size);
    if (page._ !== "messages.dialogsSlice" || !dialogs.length) break;
    const next = findNextOffset(dialogs, peers, dates);
    const key = next && next.id + ":" + next.message;
    if (!next || visitedOffsets.has(key)) {
      incomplete = true;
      break;
    }
    visitedOffsets.add(key);
    offset = next;
  }

  const matches = [];
  const unavailable = [];
  const inactiveDirect = [];
  for (const chat of reviewed.values()) {
    if (chat.id > 0) inactiveDirect.push(chat);
    else if (chat.blocked) unavailable.push(chat);
    else matches.push(chat);
  }
  matches.sort((a, b) => Number(b.flagged) - Number(a.flagged) || b.score - a.score);
  return { matches, unavailable, inactiveDirect, incomplete, checked: checked.size };
}
