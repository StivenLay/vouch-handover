import type { Entry } from './entries.js';
import { BROAD_TOPICS, GUEST_TOPICS, type Topic } from './topics.js';

/** Used as the room when an issue has none, such as a lobby fault. */
const NO_ROOM = '*';

/** One issue followed across nights. Open and closed are tracked per room. */
export interface Thread {
  topic: Topic;
  entries: Entry[];
  /** Latest entry for every room, with whether that room is still open. */
  rooms: Map<string, { open: boolean; entry: Entry }>;
  /** Open when the selected shift began. */
  openBefore: boolean;
  everOpen: boolean;
  /** Closing entries that did not say which room they cover, so they closed nothing. */
  unclearClosures: Entry[];
}

export const isOpen = (thread: Thread) => [...thread.rooms.values()].some((room) => room.open);

const STOPWORDS = new Set(
  'about after again also been before behind called came could does done down floor from have here into last morning near needs night over room rooms said still team that their them then there they this tonight told update went were what when will with'.split(
    ' ',
  ),
);

function words(entry: Entry): Set<string> {
  const tokens = entry.summary.toLowerCase().match(/[\p{L}]{4,}/gu) ?? [];
  return new Set(tokens.filter((word) => !STOPWORDS.has(word)));
}

function sharedWords(entry: Entry, thread: Thread): number {
  const known = new Set(thread.entries.flatMap((other) => [...words(other)]));
  return [...words(entry)].filter((word) => known.has(word)).length;
}

export function sameGuest(a: string | null, b: string | null): boolean {
  if (!a || !b) return true;
  const parts = (name: string) => name.toLowerCase().match(/[\p{L}]{2,}/gu) ?? [];
  const titles = new Set(['mr', 'mrs', 'ms', 'miss', 'dr']);
  const known = new Set(parts(a).filter((part) => !titles.has(part)));
  return parts(b).some((part) => known.has(part));
}

function belongs(entry: Entry, thread: Thread): boolean {
  if (entry.topic !== thread.topic) return false;
  if (
    GUEST_TOPICS.has(entry.topic) &&
    !thread.entries.every((e) => sameGuest(e.guest, entry.guest))
  ) {
    return false;
  }
  // A finished one-off is not history for a later entry; a real issue can be reopened.
  if (!isOpen(thread) && !thread.everOpen) return false;
  const threadHasRooms = !thread.rooms.has(NO_ROOM);
  if (entry.rooms.length && threadHasRooms) {
    // Outstanding passports are one task for the morning, whichever rooms they belong to.
    if (entry.topic === 'immigration') return true;
    if (!entry.rooms.some((room) => thread.rooms.has(room))) return false;
    return !BROAD_TOPICS.has(entry.topic) || sharedWords(entry, thread) >= 2;
  }
  return sharedWords(entry, thread) >= 3;
}

function merge(threads: Thread[]): Thread {
  const [first, ...rest] = threads;
  for (const other of rest) {
    first!.entries.push(...other.entries);
    first!.unclearClosures.push(...other.unclearClosures);
    first!.openBefore ||= other.openBefore;
    first!.everOpen ||= other.everOpen;
    for (const [room, state] of other.rooms) {
      const mine = first!.rooms.get(room);
      if (!mine || mine.entry.at <= state.entry.at) first!.rooms.set(room, state);
    }
  }
  first!.entries.sort((a, b) => a.at - b.at);
  return first!;
}

/** Links entries, oldest first. `morning` marks which entries belong to the selected shift. */
export function buildThreads(entries: Entry[], morning: string): Thread[] {
  let threads: Thread[] = [];
  let shiftStarted = false;
  const startShift = () => {
    shiftStarted = true;
    for (const thread of threads) thread.openBefore = isOpen(thread);
  };

  for (const entry of [...entries].sort((a, b) => a.at - b.at)) {
    if (!shiftStarted && entry.morning === morning) startShift();
    const matches = threads.filter((thread) => belongs(entry, thread));
    let thread: Thread;
    if (matches.length) {
      thread = merge(matches);
      threads = threads.filter((t) => t === thread || !matches.includes(t));
    } else {
      thread = {
        topic: entry.topic,
        entries: [],
        rooms: new Map(),
        openBefore: false,
        everOpen: false,
        unclearClosures: [],
      };
      threads.push(thread);
    }
    thread.entries.push(entry);
    thread.everOpen ||= entry.status === 'open';
    if (entry.status === 'info' && isOpen(thread)) continue;
    const open = entry.status === 'open';
    if (entry.rooms.length || !thread.rooms.size) {
      const rooms = entry.rooms.length ? entry.rooms : [NO_ROOM];
      for (const room of rooms) thread.rooms.set(room, { open, entry });
    } else if (thread.rooms.has(NO_ROOM)) {
      thread.rooms.set(NO_ROOM, { open, entry });
    } else if (open) {
      for (const [room, state] of thread.rooms)
        if (state.open) thread.rooms.set(room, { open, entry });
    } else {
      thread.unclearClosures.push(entry);
    }
  }
  if (!shiftStarted) startShift();
  return threads;
}

export const openRooms = (thread: Thread) =>
  [...thread.rooms].filter(([room, state]) => state.open && room !== NO_ROOM).map(([room]) => room);

export const allRooms = (thread: Thread) => [...thread.rooms.keys()].filter((r) => r !== NO_ROOM);
