/** What an entry is about. Entries only join the same thread when their topic matches. */
export const TOPICS = [
  'immigration',
  'identity',
  'deposit',
  'no_show',
  'damage',
  'checkout',
  'occupancy',
  'leak',
  'hazard',
  'aircon',
  'plumbing',
  'power',
  'wifi',
  'safe',
  'keycard',
  'equipment',
  'health',
  'noise',
  'service',
  'parcel',
  'check_in',
  'walk_in',
  'guest_message',
  'other',
] as const;

export type Topic = (typeof TOPICS)[number];

/** Too broad to link on room alone: two "other" entries in one room may be unrelated. */
export const BROAD_TOPICS: ReadonlySet<Topic> = new Set([
  'other',
  'service',
  'equipment',
  'plumbing',
  'guest_message',
]);

/** These follow the guest, not the room, so a different guest means a different thread. */
export const GUEST_TOPICS: ReadonlySet<Topic> = new Set([
  'identity',
  'deposit',
  'no_show',
  'damage',
  'checkout',
  'health',
  'guest_message',
  'parcel',
]);

/** Being logged at all means something is wrong, so "routine note" is not a believable status. */
export const FAULT_TOPICS: ReadonlySet<Topic> = new Set([
  'immigration',
  'damage',
  'occupancy',
  'leak',
  'hazard',
  'aircon',
  'plumbing',
  'power',
  'wifi',
  'safe',
  'equipment',
  'health',
]);

const BY_TYPE: Record<string, Topic> = {
  check_in: 'check_in',
  check_in_issue: 'identity',
  walk_in: 'walk_in',
  no_show: 'no_show',
  deposit_issue: 'deposit',
  damage_report: 'damage',
  early_checkout_request: 'checkout',
  late_checkout_request: 'checkout',
  lost_keycard: 'keycard',
  guest_message: 'guest_message',
};

const BY_TEXT: [RegExp, Topic][] = [
  [/immigration|passports?\b.*\b(scan|submit)|\bscan\w*\b.*passport/i, 'immigration'],
  [/no-?\s?show/i, 'no_show'],
  [/\bfire\b|smoke|gas smell|smell of gas|sparks?\b|carbon monoxide/i, 'hazard'],
  [/unwell|\bsick\b|medication|ambulance|injur|faint|chest pain/i, 'health'],
  [/\bleak|flood|dripping|steady drip/i, 'leak'],
  [/damage fee|cracked|smashed/i, 'damage'],
  [/\bdeposit\b/i, 'deposit'],
  [/air-?\s?con|\bA\/C\b|\bAC\b|compressor/i, 'aircon'],
  [/toilet|\btap\b|shower|\bsink\b|hot water|clogged/i, 'plumbing'],
  [/power (cut|outage|failure)|blackout|no electricity/i, 'power'],
  [/wi-?fi|internet/i, 'wifi'],
  [/\b(room |in-room |the )safe\b/i, 'safe'],
  [/key\s?card/i, 'keycard'],
  [/parcel|package\b/i, 'parcel'],
  [/\bnoise|too loud|loud music/i, 'noise'],
];

export function eventTopic(type: string, text: string): Topic {
  const known = BY_TYPE[type.toLowerCase()];
  if (known) return known;
  for (const [pattern, topic] of BY_TEXT) if (pattern.test(text)) return topic;
  return /complaint/i.test(type) ? 'service' : 'other';
}
