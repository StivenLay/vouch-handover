# Night-shift handover

Turns a hotel's structured events and free-text night log into an action-first list for the 07:00 manager. Every item links to its original source.

- Browser view: https://vouch-handover-theta.vercel.app
- API: `POST https://vouch-handover-theta.vercel.app/handover`

```bash
URL=https://vouch-handover-theta.vercel.app
curl -s $URL/data/request-2026-05-30.json |
  curl -s -X POST $URL/handover -H 'Content-Type: application/json' --data-binary @-
```

Use `request-2026-05-29.json` for the other sample morning. A log the server has not read yet takes a few seconds, or up to about 90 seconds when the model's free quota is used up.

## Run it locally

```bash
npm install
cp .env.example .env   # add your GROQ_API_KEY
npm run dev
npm test
```

See [DECISIONS.md](DECISIONS.md) for the reasoning and limits, and [AGENTS.md](AGENTS.md) for how the code is organized.
