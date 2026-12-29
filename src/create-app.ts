import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createLogReader } from './extract.js';
import { ModelError, type Extractor } from './groq.js';
import { buildHandover } from './handover.js';
import { jsonLogger, type Logger } from './logger.js';
import { requestSchema } from './schema.js';

const MAX_BODY = 2 * 1024 * 1024;

export function createApp(extract: Extractor | null, log: Logger = jsonLogger): Hono {
  const app = new Hono();
  const readLog = createLogReader(extract);

  app.get('/health', (c) => c.json({ ok: true, model: extract ? 'configured' : 'missing' }));

  app.post(
    '/handover',
    bodyLimit({
      maxSize: MAX_BODY,
      onError: (c) => c.json({ error: { code: 'too_large', message: 'Body is over 2 MB.' } }, 413),
    }),
    async (c) => {
      const requestId = randomUUID();
      const started = Date.now();
      c.header('X-Request-Id', requestId);

      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        log('warn', 'handover.rejected', { requestId, code: 'malformed_json' });
        const message = 'The body is not valid JSON.';
        return c.json({ error: { code: 'malformed_json', message, requestId } }, 400);
      }
      const parsed = requestSchema.safeParse(body);
      if (!parsed.success) {
        const issues = parsed.error.issues
          .slice(0, 20)
          .map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
        log('warn', 'handover.rejected', {
          requestId,
          code: 'invalid_input',
          paths: issues.map((issue) => issue.path),
        });
        const message = 'The input is invalid.';
        return c.json({ error: { code: 'invalid_input', message, issues, requestId } }, 400);
      }

      const request = parsed.data;
      const scope = { requestId, hotel: request.hotel.id, morningDate: request.morningDate };
      try {
        const read = await readLog(request.proseText);
        log(read.corrections.length ? 'warn' : 'info', 'handover.extracted', {
          ...scope,
          cached: read.cached,
          proseChars: request.proseText.length,
          entries: read.entries.length,
          skipped: read.skipped.length,
          corrections: read.corrections,
        });
        const handover = buildHandover(request, read);
        for (const item of handover.items) {
          log('info', 'handover.item', {
            ...scope,
            priority: item.priority,
            state: item.state,
            reason: item.reason,
            refs: item.refs,
            flags: item.flags.map((flag) => flag.kind),
          });
        }
        log('info', 'handover.generated', {
          ...scope,
          events: request.events.length,
          items: handover.items.length,
          act: handover.items.filter((item) => item.priority === 'act').length,
          warnings: handover.warnings.length,
          ms: Date.now() - started,
        });
        return c.json(handover);
      } catch (error) {
        const known = error instanceof ModelError ? error : null;
        const code = known ? `model_${known.reason}` : 'internal_error';
        log('error', 'handover.failed', {
          ...scope,
          code,
          detail: error instanceof Error ? error.message : 'unknown error',
          stack: known || !(error instanceof Error) ? undefined : error.stack,
          ms: Date.now() - started,
        });
        const message = known
          ? 'The night log could not be read, so no handover was generated. Try again.'
          : 'The handover could not be generated.';
        if (known?.retryAfter) c.header('Retry-After', String(Math.ceil(known.retryAfter)));
        const status = !known
          ? 500
          : known.reason === 'rate_limited' || known.reason === 'not_configured'
            ? 503
            : 502;
        return c.json({ error: { code, message, requestId } }, status);
      }
    },
  );
  return app;
}
