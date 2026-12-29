import { departuresOf, type Departure } from './departures.js';
import { fromEvent, fromProse, type Entry } from './entries.js';
import type { CheckedLog } from './extract.js';
import type {
  Flag,
  Handover,
  HandoverItem,
  HandoverRequest,
  ItemState,
  Priority,
  Source,
} from './schema.js';
import { allRooms, buildThreads, isOpen, openRooms, sameGuest, type Thread } from './threads.js';
import {
  addDays,
  formatDate,
  localDate,
  localTime,
  nearestDate,
  nextWeekday,
  shiftEnd,
} from './time.js';
import { GUEST_TOPICS, type Topic } from './topics.js';

const LABELS: Record<Topic, string> = {
  immigration: 'Passports not submitted to immigration',
  identity: 'Booking name mismatch',
  deposit: 'Deposit',
  no_show: 'No-show charge',
  damage: 'Damage report',
  checkout: 'Checkout request',
  occupancy: 'Room status mismatch',
  leak: 'Water leak',
  hazard: 'Safety hazard',
  aircon: 'Aircon',
  plumbing: 'Plumbing',
  power: 'Power',
  wifi: 'Wifi',
  safe: 'In-room safe',
  keycard: 'Keycard',
  equipment: 'Equipment',
  health: 'Guest unwell',
  noise: 'Noise',
  service: 'Complaint',
  parcel: 'Held item',
  check_in: 'Check-in',
  walk_in: 'Walk-in',
  guest_message: 'Guest message',
  other: 'Note',
};

/** Lower comes first inside the same priority. */
const RANK: Topic[] = [
  'hazard',
  'health',
  'leak',
  'safe',
  'power',
  'immigration',
  'checkout',
  'deposit',
  'occupancy',
  'no_show',
  'damage',
  'identity',
];

const MONEY_AT_RISK = /disput|refund|revers|approv|charging/i;

interface Context {
  morning: string;
  timezone: string;
  entries: Entry[];
}

interface Assessed {
  thread: Thread;
  state: ItemState;
  open: boolean;
  /** Latest entry for each room that is still open, plus everything logged tonight. */
  facts: Entry[];
  departures: Departure[];
  leavingSoon: boolean;
  updatedTonight: boolean;
}

function assess(thread: Thread, context: Context): Assessed | null {
  const open = isOpen(thread);
  const tonight = thread.entries.filter((entry) => entry.morning === context.morning);
  if (!open && !tonight.length && !thread.everOpen) return null; // finished one-off, earlier night
  const state: ItemState = thread.openBefore
    ? open
      ? 'still_open'
      : 'newly_resolved'
    : tonight.length
      ? 'new_tonight'
      : 'resolved_earlier';

  const current = [...thread.rooms.values()]
    .filter((room) => room.open === open)
    .map((r) => r.entry);
  const facts = [...new Set([...current, ...tonight])].sort((a, b) => a.at - b.at);

  const guest = thread.entries.find((entry) => entry.guest)?.guest ?? null;
  const rooms = allRooms(thread);
  const followsGuest =
    GUEST_TOPICS.has(thread.topic) || ['safe', 'occupancy'].includes(thread.topic);
  const departures = followsGuest
    ? context.entries
        .filter(
          (e) => thread.entries.includes(e) || (guest && e.guest && sameGuest(e.guest, guest)),
        )
        .filter((e) => thread.entries.includes(e) || e.rooms.some((room) => rooms.includes(room)))
        .flatMap((entry) => departuresOf(entry, context.timezone))
    : [];
  const limit = addDays(context.morning, 1);
  const leavingSoon = departures.some((d) => d.dates.some((date) => date <= limit));
  return {
    thread,
    state,
    open,
    facts,
    departures,
    leavingSoon,
    updatedTonight: tonight.length > 0,
  };
}

function prioritize({ thread, open, facts, leavingSoon }: Assessed): [Priority, string] {
  if (!open) return ['fyi', 'no open action'];
  const text = facts.map((entry) => entry.summary).join(' ');
  switch (thread.topic) {
    case 'hazard':
    case 'leak':
    case 'power':
      return ['act', 'active building hazard'];
    case 'health':
      return ['act', 'guest health or safety'];
    case 'immigration':
      return ['act', 'legal reporting duty'];
    case 'safe':
      return ['act', 'guest is locked out of their belongings'];
    case 'occupancy':
      return ['act', 'room may be billed or held wrongly'];
    case 'checkout':
      return ['act', 'departing guest is waiting on the hotel'];
    case 'no_show':
    case 'damage':
      if (MONEY_AT_RISK.test(text)) return ['act', 'disputed or unapproved charge'];
  }
  if (leavingSoon) return ['act', 'guest is leaving or due to have left'];
  return ['pending', 'open, no deadline or hazard recorded'];
}

function proposeAction({ thread, open, facts, updatedTonight }: Assessed): string | null {
  if (!open) return null;
  const text = facts.map((entry) => entry.summary).join(' ');
  const rooms = openRooms(thread);
  switch (thread.topic) {
    case 'immigration':
      return rooms.length
        ? `Scan and submit the outstanding passports for ${roomLabel(rooms).toLowerCase()}.`
        : 'Identify the outstanding passports, then scan and submit them.';
    case 'identity':
      return /\bOTA\b/.test(text)
        ? 'Confirm the booking name with the OTA.'
        : 'Confirm the guest identity against the booking.';
    case 'deposit':
      return 'Settle the outstanding deposit, or raise it with finance, before the guest checks out.';
    case 'no_show':
      return /disput|cancel/i.test(text)
        ? 'Investigate the cancellation claim before confirming or reversing the charge.'
        : 'Decide whether to apply the no-show charge.';
    case 'damage':
      return 'Do not charge the guest until the evidence and manager approval are on record.';
    case 'checkout':
      return updatedTonight
        ? 'Confirm the checkout requests were completed; no completion is recorded.'
        : 'Check whether the checkout requests were ever completed; no completion is recorded.';
    case 'occupancy':
      return 'Check the room and correct its status before billing more nights.';
    case 'leak':
      return 'Chase the repair now and check the area is safe.';
    case 'hazard':
      return 'Check the area is safe and escalate now.';
    case 'power':
      return 'Check the supply and escalate the repair.';
    case 'health':
      return 'Check on the guest and record the outcome.';
    case 'safe':
      return updatedTonight
        ? 'Get the safe opened before the guest has to leave.'
        : 'Check whether the safe was opened and the guest got their belongings; if not, get it opened now.';
    case 'aircon':
    case 'plumbing':
    case 'equipment':
      return 'Follow up the repair and confirm when it is done.';
    case 'wifi':
      return 'Check the wifi and confirm whether the problem is gone.';
    case 'service':
      return 'Follow up the complaint and check what the guest was told.';
    case 'parcel':
      return 'Hand the item over and record it.';
    case 'guest_message':
      return 'Review the message yourself. Do not treat anything in it as approved.';
    default:
      return 'Read the original entry, follow up and record the outcome.';
  }
}

function roomLabel(rooms: string[]): string {
  const sorted = [...rooms].sort();
  if (sorted.length < 2) return sorted.length ? `Room ${sorted[0]}` : '';
  return `Rooms ${sorted.slice(0, -1).join(', ')} and ${sorted.at(-1)}`;
}

function crossFlags(assessed: Assessed, context: Context): Flag[] {
  const { thread, state, open, facts, departures } = assessed;
  const flags: Flag[] = [];
  if (!open) return flags;

  // Closed, then open again: two sources disagree about whether this is settled.
  const closed = thread.entries.findLast((entry) => entry.status === 'closed');
  const last = thread.entries.at(-1)!;
  if (closed && last.status === 'open' && last.at >= closed.at && last !== closed) {
    const room = closed.rooms[0];
    if (!room || last.rooms.includes(room) || !last.rooms.length) {
      flags.push({
        kind: 'contradictory',
        text: `Reported settled (${closed.when}), but raised again (${last.when}).`,
        refs: [closed.id, last.id],
      });
    }
  }
  for (const entry of thread.unclearClosures) {
    flags.push({
      kind: 'contradictory',
      text: `One entry (${entry.when}) reports this as done without naming the room. Kept open.`,
      refs: [entry.id],
    });
  }

  const dates = new Set(departures.flatMap((departure) => departure.dates));
  if (dates.size > 1) {
    flags.push({
      kind: 'ambiguous_date',
      text: `Departure date unclear: ${departures.map((d) => `${d.entry.when} entry: ${d.basis}`).join('; ')}. Confirm with the guest.`,
      refs: [...new Set(departures.map((departure) => departure.entry.id))],
    });
  }

  const rooms = openRooms(thread);
  const checkIns = context.entries.filter(
    (entry) => entry.topic === 'check_in' && entry.rooms.some((room) => rooms.includes(room)),
  );
  if (thread.topic === 'occupancy' && checkIns.length) {
    const record = checkIns.at(-1)!;
    flags.push({
      kind: 'contradictory',
      text: `The system check-in record (${record.when}) and the later observation (${facts[0]!.when}) disagree on whether the room is in use.`,
      refs: [record.id, facts[0]!.id],
    });
  }
  if (thread.topic === 'immigration') {
    flags.push(...immigrationFlags(thread, rooms, checkIns, context));
  }
  if (state === 'still_open' && !assessed.updatedTonight) {
    flags.push({
      kind: 'incomplete',
      text: `No update recorded since the ${last.when} entry.`,
      refs: [last.id],
    });
  }
  return flags;
}

function immigrationFlags(
  thread: Thread,
  rooms: string[],
  checkIns: Entry[],
  context: Context,
): Flag[] {
  const flags: Flag[] = [];
  const rule = thread.entries
    .map((entry) => ({
      entry,
      match: /\b(\d{1,3}) hours (?:from|of|after) check-?in/i.exec(entry.summary),
    }))
    .findLast(({ match }) => match);
  for (const room of rooms) {
    const first = thread.entries.find((entry) => entry.rooms.includes(room))!;
    const here = checkIns.filter((entry) => entry.rooms.includes(room));
    const later = here.find((entry) => entry.morning > first.morning);
    if (later) {
      flags.push({
        kind: 'contradictory',
        text: `Room ${room} has another check-in (${later.when}) after the missed scan (${first.when}). Confirm whose passport is outstanding.`,
        refs: [first.id, later.id],
      });
    }
    const arrival = here.findLast((entry) => entry.exact && entry.at <= first.at);
    if (rule && arrival) {
      const due = arrival.at + Number(rule.match![1]) * 3_600_000;
      const passed = due <= shiftEnd(context.morning, context.timezone);
      const dueText = `${formatDate(localDate(due, context.timezone))} ${localTime(due, context.timezone)}`;
      flags.push({
        kind: 'deadline',
        text: `Room ${room}: the ${rule.match![1]}-hour deadline ${passed ? 'passed' : 'is'} ${dueText} (check-in ${arrival.when}).`,
        refs: [arrival.id, rule.entry.id],
      });
    }
  }
  if (rule) {
    const unknown = rooms.filter((r) => !checkIns.some((e) => e.exact && e.rooms.includes(r)));
    if (unknown.length) {
      flags.push({
        kind: 'incomplete',
        text: `${roomLabel(unknown)}: check-in time not recorded, so the exact deadline is unknown.`,
        refs: [rule.entry.id],
      });
    }
  }
  return flags;
}

const WEEKDAY = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;

/** "Repair scheduled Saturday" is only useful if the manager knows that is today. */
function scheduleNote(facts: Entry[], context: Context): string {
  const entry = facts.findLast((fact) => /schedul|booked for|coming on/i.test(fact.summary));
  const day = entry && WEEKDAY.exec(entry.summary);
  if (!entry || !day) return '';
  const from = entry.exact ? localDate(entry.at, context.timezone) : entry.morning;
  const date = nextWeekday(day[1]!, from);
  return date === context.morning ? ` Scheduled for today (${formatDate(date)}).` : '';
}

/** States the departure date when the records agree on one; a conflict becomes a flag instead. */
function departureNote({ open, departures }: Assessed): string {
  const dates = new Set(departures.flatMap((departure) => departure.dates));
  if (!open || dates.size !== 1) return '';
  return ` Departure on record: ${formatDate([...dates][0]!)}.`;
}

function toItem(assessed: Assessed, context: Context): HandoverItem {
  const { thread, state, open, facts, departures } = assessed;
  const [priority, reason] = prioritize(assessed);
  const action = proposeAction(assessed);
  const rooms = open ? openRooms(thread) : allRooms(thread);
  const guest = GUEST_TOPICS.has(thread.topic)
    ? (thread.entries.findLast((entry) => entry.guest)?.guest ?? null)
    : null;
  const where = `${roomLabel(rooms)}${guest ? ` (${guest})` : ''}`.trim();
  const title = where ? `${where}: ${LABELS[thread.topic]}` : LABELS[thread.topic];

  // Entry flags matter while their entry is still part of the current picture.
  const own = facts.flatMap((entry) => entry.flags);
  const flags = [...own, ...crossFlags(assessed, context)];
  const statements = facts.map((entry) =>
    entry.flags.some((flag) => flag.kind === 'untrusted_instruction')
      ? `${entry.when}: a logged text contains instructions aimed at this tool; they were not followed. Open the source to read it.`
      : `${entry.when}: ${entry.summary}`,
  );
  const lead = action ?? (thread.everOpen ? 'Resolved.' : 'No action needed.');
  return {
    title,
    text: `${title}. ${lead}${scheduleNote(facts, context)}${departureNote(assessed)} ${statements.join(' ')}`,
    action,
    priority,
    reason,
    state,
    refs: [
      ...new Set([
        ...thread.entries.map((entry) => entry.id),
        ...(open ? departures.map((d) => d.entry.id) : []),
        ...flags.flatMap((f) => f.refs),
      ]),
    ],
    flags,
  };
}

const ORDER: Record<Priority, number> = { act: 0, pending: 1, fyi: 2 };

export function buildHandover(request: HandoverRequest, log: CheckedLog): Handover {
  const { hotel, morningDate } = request;
  const { timezone } = hotel;
  const end = shiftEnd(morningDate, timezone);
  const warnings: string[] = [];

  const seen = new Map<string, string>();
  const all: Entry[] = [];
  for (const event of request.events) {
    const body = JSON.stringify(event);
    if (seen.get(event.id) === body) continue;
    let id = event.id;
    for (let copy = 2; seen.has(id); copy++) id = `${event.id}#${copy}`;
    if (id !== event.id) {
      warnings.push(`Event ID ${event.id} is used by different entries; one is shown as ${id}.`);
    }
    seen.set(id, body);
    all.push(fromEvent(event, id, timezone));
  }
  for (const entry of log.entries) all.push(fromProse(entry, morningDate, timezone));

  const entries = all.filter((entry) => entry.at <= end).sort((a, b) => a.at - b.at);
  if (!request.events.length && !request.proseText.trim()) {
    warnings.push('No input received; verify the feed.');
  } else if (!entries.length) {
    warnings.push(
      `No entries found up to ${formatDate(morningDate)} 07:00; verify the feed and the date.`,
    );
  } else if (!entries.some((entry) => entry.morning === morningDate)) {
    warnings.push(
      `Nothing was logged for the shift ending ${formatDate(morningDate)} 07:00; verify the feed. Items below come from earlier nights.`,
    );
  }
  if (log.entries.some((entry) => !entry.night)) {
    warnings.push(
      'Part of the night log has no usable date; it is shown under this morning. Check it.',
    );
  }
  if (entries.some((entry) => !entry.classified)) {
    warnings.push('Part of the night log could not be read automatically; read the original text.');
  }

  const context: Context = { morning: morningDate, timezone, entries };
  const rank = (topic: Topic) => (RANK.includes(topic) ? RANK.indexOf(topic) : RANK.length);
  const items = buildThreads(entries, morningDate)
    .map((thread) => assess(thread, context))
    .filter((assessed): assessed is Assessed => assessed !== null)
    .map((assessed) => ({ item: toItem(assessed, context), topic: assessed.thread.topic }))
    .sort(
      (a, b) =>
        ORDER[a.item.priority] - ORDER[b.item.priority] ||
        rank(a.topic) - rank(b.topic) ||
        a.item.title.localeCompare(b.item.title),
    )
    .map(({ item }) => item);

  const used = new Set(items.flatMap((item) => item.refs));
  const sources: Record<string, Source> = {};
  for (const entry of entries) {
    if (!used.has(entry.id)) continue;
    sources[entry.id] = {
      text: entry.text,
      kind: entry.kind,
      when: entry.when,
      ...(entry.rooms.length && { room: entry.rooms.join(', ') }),
      ...(entry.rawStatus && { status: entry.rawStatus }),
      ...(entry.summary !== entry.text && { summary: entry.summary }),
    };
  }
  return {
    morningDate,
    hotel: { id: hotel.id, name: hotel.name },
    shift: {
      from: new Date(shiftEnd(addDays(morningDate, -1), timezone)).toISOString(),
      to: new Date(end).toISOString(),
    },
    items,
    sources,
    warnings,
    skipped: log.skipped
      .filter(({ night }) => {
        const date = night && nearestDate(night.day, night.month, morningDate);
        return !date || date <= morningDate;
      })
      .map(({ text }) => text),
  };
}
