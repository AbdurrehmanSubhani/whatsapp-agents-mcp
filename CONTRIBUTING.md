# Contributing

Thanks for helping. Issues and pull requests are welcome.

## Setup

```bash
npm install        # installs and builds dist/
npm run typecheck
npm test
```

Node.js 22 or newer is required.

## Guidelines

- **Test against the fake API.** Keep behaviour faithful to the WhatsApp Agent Platform manual, and
  extend [`test/helpers/fakeWhatsApp.ts`](test/helpers/fakeWhatsApp.ts) when you rely on API behaviour.
  Tests must never call the real API.
- **Keep stdout clean.** It is the JSON-RPC channel for stdio, so log through the logger (stderr) only.
- **Make tool failures actionable.** Report expected failures as `isError` results that tell the model
  what to do, not as thrown exceptions.
- **Keep versions in sync when releasing.** Bump the version in `package.json`, `server.json` (two places)
  and `src/version.ts`; `test/metadata.test.ts` checks this. Add a `CHANGELOG.md` entry, then push a
  `vX.Y.Z` tag.
- **Name the scope in commit subjects** (`feat(http): …`, `fix(feed): …`), with a short body explaining why.
