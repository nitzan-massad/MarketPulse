/** RTDB `notifications/<uid>` -> the bell's list, newest first. Drops what isn't a notification: the
 *  hourly push run (worker/pushSender.js) can stamp `pushed` on an entry cleared a moment earlier. */
export function notifList<T extends { id: string; type: string; ticker: string; at: number }>(
  v: Record<string, Partial<T> & { pushed?: number }> | null,
): T[] {
  return Object.entries(v ?? {})
    .filter(([, n]) => n.ticker && n.at)
    .map(([id, n]) => ({ ...n, id, type: n.type ?? "price" }) as unknown as T)
    .sort((a, b) => b.at - a.at);
}
