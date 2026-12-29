export type LogFields = Record<string, unknown>;
export type Logger = (level: 'info' | 'warn' | 'error', event: string, fields: LogFields) => void;

/** One JSON object per line, so a bad handover can be found by requestId, hotel or morningDate. */
export const jsonLogger: Logger = (level, event, fields) => {
  const line = JSON.stringify({ time: new Date().toISOString(), level, event, ...fields });
  if (level === 'error') console.error(line);
  else console.log(line);
};
