import { z } from 'zod';

const eventSchema = z.object({
  id: z.string().trim().min(1).max(100),
  // An offset is required: a local time without one cannot be placed in a shift safely.
  timestamp: z.iso.datetime({ offset: true }),
  type: z.string().trim().min(1).max(100),
  room: z.string().trim().max(20).nullish(),
  guest: z.string().trim().max(200).nullish(),
  description: z.string().trim().min(1).max(5000),
  status: z.string().trim().max(50).nullish(),
});

export const requestSchema = z.object({
  hotel: z.object({
    id: z.string().trim().min(1).max(100),
    name: z.string().trim().min(1).max(200),
    timezone: z.string().regex(/^[+-](0\d|1[0-4]):[0-5]\d$/, 'Expected an offset such as +08:00'),
  }),
  events: z.array(eventSchema).max(5000),
  proseText: z.string().max(30_000),
  morningDate: z.iso.date(),
});

export type HandoverRequest = z.infer<typeof requestSchema>;
export type EventInput = z.infer<typeof eventSchema>;

export type Priority = 'act' | 'pending' | 'fyi';
export type ItemState = 'still_open' | 'newly_resolved' | 'new_tonight' | 'resolved_earlier';

export interface Flag {
  kind: 'contradictory' | 'incomplete' | 'ambiguous_date' | 'deadline' | 'untrusted_instruction';
  text: string;
  refs: string[];
}

export interface HandoverItem {
  text: string;
  priority: Priority;
  state: ItemState;
  refs: string[];
  title: string;
  /** A proposal written by code from a fixed list, not a fact from the log. */
  action: string | null;
  /** Why the item has this priority. */
  reason: string;
  flags: Flag[];
}

export interface Source {
  text: string;
  kind: 'event' | 'prose';
  when: string;
  room?: string;
  status?: string;
  /** Model translation or summary of a prose excerpt. `text` stays the verbatim original. */
  summary?: string;
}

export interface Handover {
  morningDate: string;
  hotel: { id: string; name: string };
  shift: { from: string; to: string };
  items: HandoverItem[];
  sources: Record<string, Source>;
  warnings: string[];
  /** Log sentences left out as greetings or headings. */
  skipped: string[];
}
