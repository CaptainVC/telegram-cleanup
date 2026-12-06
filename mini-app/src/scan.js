import keywords from "../../keywords.json";

const DIALOG_LIMIT = 2000;

export async function scanChats(client) {
  const candidates = new Map();
  for await (const { peer } of client.iterDialogs({ limit: DIALOG_LIMIT, archived: "keep" })) {
    if (peer.type !== "chat" || peer.isLikelyUnavailable || peer.isCreator) continue;
    const raw = peer.raw;
    if (raw.left || raw.deactivated || raw.migratedTo) continue;
    if (raw._ !== "channel" && raw._ !== "chat") continue;
    if (raw.monoforum) continue;

    const text = (peer.title + " " + (peer.username ?? "")).toLowerCase();
    const high = keywords.high.filter((word) => text.includes(word));
    const medium = keywords.medium.filter((word) => text.includes(word));
    const negative = keywords.negative.filter((word) => text.includes(word));
    const score = Math.max(0, Math.min(100, high.length * 25 + medium.length * 10 - negative.length * 20));
    if (score === 0 && !peer.isScam) continue;

    const reasons = [...high, ...medium, ...negative.map((word) => "-" + word)].sort();
    if (peer.isScam) reasons.unshift("Flagged by Telegram");
    const title = peer.title.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 160) || "Unnamed chat";
    const label = peer.username ? title + " (@" + peer.username + ")" : title;
    candidates.set(peer.id, { id: peer.id, label, score, reasons, flagged: Boolean(peer.isScam) });
  }
  return [...candidates.values()].sort((a, b) => Number(b.flagged) - Number(a.flagged) || b.score - a.score);
}
