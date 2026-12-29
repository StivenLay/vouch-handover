// Vercel entry (Hono preset). Vercel serves public/ itself.
import type { Hono } from 'hono';
import { createApp } from './create-app.js';
import { createGroq } from './groq.js';

const key = process.env.GROQ_API_KEY;

const app: Hono = createApp(key ? createGroq(key, process.env.GROQ_MODEL || undefined) : null);

// Vercel sends "/" to this function instead of to public/index.html.
app.get('/', (c) => c.redirect('/index.html'));

export default app;
