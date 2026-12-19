// A pending UI request settles with the first result of its own operation recorded after it was sent.
export type Outcome = { at: number; op: string; ok: boolean; message: string };

export function outcomeFor(pending: { op: string; since: number }, results: Outcome[] | undefined): Outcome | undefined {
  // results are newest first; the request's own outcome is the oldest match after it.
  const matches = (results || []).filter((r) => r.op === pending.op && r.at >= pending.since);
  return matches[matches.length - 1];
}
