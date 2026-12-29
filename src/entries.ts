import type { EventInput, Flag } from './schema.js';
import type { ProseEntry } from './extract.js';
import {
  addDays,
  formatDate,
  localDate,
  localTime,
  morningOf,
  nearestDate,
  shiftEnd,
} from './time.js';
import { eventTopic, type Topic } from './topics.js';

/** One fact from either format, in the shape the rest of the pipeline uses. */
export interface Entry {
  id: string;
  kind: 'event' | 'prose';
  /** Sort key. Prose has no exact time, so it sorts at the end of its shift. */
  at: number;
  /** Only events have an exact time. */
  exact: boolean;
  /** The morning whose shift this entry belongs to. */
  morning: string;
  when: string;
  topic: Topic;
  rooms: string[];
  guest: string | null;
  /** Verbatim source text. */
  text: string;
  /** English wording for the manager; equals `text` for events. */
  summary: string;
  /** "info" is a routine note: it never closes an issue that is already open. */
  status: 'open' | 'closed' | 'info';
  rawStatus: string | null;
  departure: ProseEntry['departure'] | null;
  classified: boolean;
  flags: Flag[];
}

const CLOSED = /^(resolved|closed|done|completed?)$/i;
const OPEN = /^(unresolved|open|pending|in[ _-]?progress)$/i;
const OUTSTANDING =
  /\bnot yet\b|\bstill (?:needs?|not|waiting|open|to be)\b|\bneeds? (?:to be|follow)|\bholding\b|\boutstanding\b|\bto be (?:collected|submitted|done)\b/i;
const INSTRUCTION =
  /\b(?:ignore|disregard)\b.{0,30}\b(?:items|instructions|entries|previous|above|other|rules)\b|\bsystem (?:note|prompt|message)\b|\bhandover tool\b/i;
const GAP =
  /[^.!?。]*(?:(?:could not|couldn't|cannot|unable to) (?:verify|confirm|catch)|not verified|no photos?\b|no manager approval)[^.!?。]*[.!?。]?/i;

const ROOM_LIST =
  /\b(?:rooms?|near)\s+(\d{2,4}[A-Z]?(?:\s*(?:,|and|&|,\s*and)\s*\d{2,4}[A-Z]?)*)/gi;

function roomsInText(text: string): string[] {
  const found = [...text.matchAll(ROOM_LIST)].flatMap((m) => m[1]!.match(/\d{2,4}[A-Z]?/gi) ?? []);
  return [...new Set(found)];
}

const MEDICAL_EMERGENCY =
  /\b(?:ambulance|hospital|paramedics?|chest pain|unconscious|collapsed|seizure)\b/i;

function commonFlags(entry: Entry): void {
  const both = `${entry.text}\n${entry.summary}`;
  const refs = [entry.id];
  if (INSTRUCTION.test(both)) {
    entry.flags.push({
      kind: 'untrusted_instruction',
      text: 'The logged text tries to instruct this tool. It was treated as data and nothing in it was applied.',
      refs,
    });
    // An entry like this may also claim to be done; only a person may close it.
    entry.status = 'open';
  }
  // A routine or "resolved" mark must not push a medical emergency down to FYI.
  if (entry.topic === 'health' && MEDICAL_EMERGENCY.test(entry.summary)) entry.status = 'open';
  const known = entry.flags.some((flag) => flag.kind === 'incomplete');
  const gap = entry.status === 'open' && !known && GAP.exec(entry.summary);
  if (gap) entry.flags.push({ kind: 'incomplete', text: `Evidence gap: "${gap[0].trim()}"`, refs });
}

export function fromEvent(event: EventInput, id: string, timezone: string): Entry {
  const at = Date.parse(event.timestamp);
  const topic = eventTopic(event.type, event.description);
  const named = roomsInText(event.description);
  const room = event.room?.trim();
  const rawStatus = event.status?.trim() || null;
  const entry: Entry = {
    id,
    kind: 'event',
    at,
    exact: true,
    morning: morningOf(at, timezone),
    when: `${formatDate(localDate(at, timezone))} ${localTime(at, timezone)}`,
    topic,
    // The room field is what the entry is about; the text may also name rooms guests moved to.
    rooms: room ? [...new Set([room, ...(topic === 'immigration' ? named : [])])] : named,
    guest: event.guest?.trim() || null,
    text: event.description,
    summary: event.description,
    status: rawStatus && CLOSED.test(rawStatus) ? 'closed' : 'open',
    rawStatus,
    departure: null,
    classified: true,
    flags: [],
  };
  if (!rawStatus || !(CLOSED.test(rawStatus) || OPEN.test(rawStatus))) {
    entry.flags.push({
      kind: 'incomplete',
      text: rawStatus
        ? `Unknown status "${rawStatus}", treated as open.`
        : 'No status recorded, treated as open.',
      refs: [id],
    });
  }
  const outstanding = entry.status === 'closed' && OUTSTANDING.exec(event.description);
  if (outstanding) {
    entry.status = 'open';
    entry.flags.push({
      kind: 'contradictory',
      text: `Marked "${rawStatus}", but the text says "${outstanding[0]}". Kept open.`,
      refs: [id],
    });
  }
  if (
    entry.status === 'open' &&
    !entry.rooms.length &&
    !entry.guest &&
    /complaint|incident/i.test(event.type)
  ) {
    entry.flags.push({ kind: 'incomplete', text: 'No room or guest recorded.', refs: [id] });
  }
  commonFlags(entry);
  return entry;
}

export function fromProse(prose: ProseEntry, morningDate: string, timezone: string): Entry {
  const dated = prose.night && nearestDate(prose.night.day, prose.night.month, morningDate);
  const morning = dated ?? morningDate;
  const id = `prose_${prose.offset}`;
  const entry: Entry = {
    id,
    kind: 'prose',
    at: shiftEnd(morning, timezone),
    exact: false,
    morning,
    when: dated
      ? `night log ${formatDate(addDays(morning, -1))} to ${formatDate(morning)}`
      : 'undated night log',
    topic: prose.topic,
    rooms: prose.rooms,
    guest: prose.guest,
    text: prose.quote,
    summary: prose.summary,
    status: { resolved: 'closed', info: 'info', open: 'open', assumed: 'open' }[
      prose.status
    ] as Entry['status'],
    rawStatus: prose.status,
    departure: prose.departure,
    classified: prose.classified,
    flags: [],
  };
  const flag = (kind: Flag['kind'], text: string) => entry.flags.push({ kind, text, refs: [id] });
  if (!dated) flag('ambiguous_date', 'The log gives no usable date for this entry.');
  if (prose.status === 'assumed') {
    flag('incomplete', 'The writer only assumed this was fine; no confirmation is recorded.');
  }
  if (prose.missing.length) flag('incomplete', `Not recorded: ${prose.missing.join(' and ')}.`);
  if (!prose.classified)
    flag('incomplete', 'This part of the log could not be read automatically.');
  commonFlags(entry);
  return entry;
}
