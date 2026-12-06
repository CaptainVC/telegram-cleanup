export function clearsHistoryOnly(chat) {
  return chat.deletePeer?._ === "inputPeerChannel";
}

export async function deleteForMe(client, chat, isCurrent) {
  const peer = chat.deletePeer;
  if (peer?._ === "inputPeerChannel") {
    await client.call({
      _: "channels.deleteHistory",
      channel: { _: "inputChannel", channelId: peer.channelId, accessHash: peer.accessHash },
      maxId: chat.topMessage,
      forEveryone: false,
    });
    return;
  }

  if (peer?._ !== "inputPeerUser" && peer?._ !== "inputPeerChat") {
    throw new Error("Unsupported deletion target");
  }

  // Telegram can delete long histories in several batches.
  while (isCurrent()) {
    const result = await client.call({
      _: "messages.deleteHistory", peer, maxId: 0, justClear: false, revoke: false,
    });
    if (result.offset === 0) return;
    if (!Number.isInteger(result.offset) || result.offset < 0) {
      throw new Error("Telegram returned an invalid history deletion offset");
    }
  }
}
