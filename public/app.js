// All feed text is set with textContent, so HTML inside a log is shown as text and never runs.
const $ = (id) => document.getElementById(id);
const SECTIONS = [
  ['act', 'Act first'],
  ['pending', 'Pending'],
  ['fyi', 'FYI'],
];
const STATES = {
  still_open: 'Still open',
  newly_resolved: 'Newly resolved',
  new_tonight: 'New tonight',
  resolved_earlier: 'Resolved earlier',
};
const FLAGS = {
  contradictory: 'Contradictory',
  incomplete: 'Incomplete',
  ambiguous_date: 'Unclear date',
  deadline: 'Deadline',
  untrusted_instruction: 'Untrusted instruction',
};
let current = null;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

async function getText(path, signal) {
  const response = await fetch(path, { signal });
  if (!response.ok) throw new Error(`Could not load the sample feed (${response.status}).`);
  return response.text();
}

async function buildRequest(signal) {
  const ownEvents = $('events').value.trim();
  const ownProse = $('prose').value;
  const useSample = !ownEvents && !ownProse.trim();
  const [eventsText, proseText] = useSample
    ? await Promise.all([
        getText('/data/events.json', signal),
        getText('/data/night-logs.md', signal),
      ])
    : [ownEvents, ownProse];
  let feed = [];
  if (eventsText) {
    try {
      feed = JSON.parse(eventsText);
    } catch {
      throw new Error('The events field is not valid JSON.');
    }
  }
  const events = Array.isArray(feed) ? feed : feed.events;
  const hotel = feed.hotel ?? { id: 'custom', name: 'Custom feed', timezone: '+08:00' };
  return { hotel, events, proseText, morningDate: $('date').value };
}

function renderItem(item, sources) {
  const evidence = item.refs.map((ref) => {
    const source = sources[ref];
    const meta = [ref, source.when, source.room && `room ${source.room}`, source.status]
      .filter(Boolean)
      .join(' · ');
    const parts = [el('p', { className: 'meta', textContent: meta })];
    parts.push(el('blockquote', { textContent: source.text }));
    if (source.summary) {
      parts.push(el('p', { className: 'meta', textContent: `Machine summary: ${source.summary}` }));
    }
    return el('li', {}, ...parts);
  });
  const facts = item.text.slice(item.title.length + 2).replace(item.action ?? '', '');
  return el(
    'article',
    { className: item.priority },
    el('h3', { textContent: item.title }),
    el('span', { className: 'badge', textContent: STATES[item.state] ?? item.state }),
    ...(item.action ? [el('p', { className: 'action', textContent: item.action })] : []),
    el('p', { textContent: facts.trim() }),
    el(
      'ul',
      { className: 'flags' },
      ...item.flags.map((flag) =>
        el(
          'li',
          {},
          el('strong', { textContent: `${FLAGS[flag.kind] ?? flag.kind}: ` }),
          flag.text,
        ),
      ),
    ),
    el(
      'details',
      {},
      el('summary', { textContent: `Original source (${item.refs.length})` }),
      el('ol', {}, ...evidence),
    ),
  );
}

function render(handover) {
  const nodes = handover.warnings.map((text) =>
    el('p', { className: 'warning', textContent: text }),
  );
  for (const [priority, label] of SECTIONS) {
    const items = handover.items.filter((item) => item.priority === priority);
    nodes.push(
      el(
        'section',
        {},
        el('h2', { textContent: `${label} (${items.length})` }),
        ...items.map((item) => renderItem(item, handover.sources)),
      ),
    );
  }
  if (handover.skipped?.length) {
    nodes.push(
      el(
        'details',
        {},
        el('summary', {
          textContent: `Log text left out as greetings (${handover.skipped.length})`,
        }),
        el('ul', {}, ...handover.skipped.map((text) => el('li', { textContent: text }))),
      ),
    );
  }
  $('result').replaceChildren(...nodes);
}

async function load() {
  current?.abort();
  const request = new AbortController();
  current = request;
  const timer = setTimeout(() => request.abort('timeout'), 150_000);
  // Clear the old result first: a failure must never leave another morning's list on screen.
  $('result').replaceChildren();
  $('error').hidden = true;
  $('status').textContent = 'Preparing the handover…';
  $('load').disabled = true;
  try {
    const body = JSON.stringify(await buildRequest(request.signal));
    const response = await fetch('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: request.signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(data?.items)) {
      const {
        message = `The server answered ${response.status}.`,
        issues,
        requestId,
      } = data?.error ?? {};
      const detail = (issues ?? []).map((issue) => `${issue.path}: ${issue.message}`).join('; ');
      throw new Error(
        [message, detail, requestId && `Request ${requestId}`].filter(Boolean).join(' '),
      );
    }
    render(data);
    $('status').textContent = `${data.hotel.name}, handover for ${data.morningDate} 07:00`;
  } catch (error) {
    if (current !== request) return;
    $('status').textContent = '';
    $('error-text').textContent = request.signal.aborted
      ? 'The request took too long. No handover was loaded.'
      : `No handover was loaded. ${error.message}`;
    $('error').hidden = false;
  } finally {
    clearTimeout(timer);
    if (current === request) $('load').disabled = false;
  }
}

$('form').addEventListener('submit', (event) => {
  event.preventDefault();
  load();
});
// While a year is being typed the field holds dates such as 0006-05-15; those are below `min`.
$('date').addEventListener('change', () => $('date').checkValidity() && load());
$('retry').addEventListener('click', load);
load();
