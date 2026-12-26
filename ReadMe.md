# Mr. Bridge

**Meet the right people at an event, not just the people you already know.**

Mr. Bridge is an open-source event networking application by Lucknow AI Labs.
It helps organizers create a space for professional introductions and helps
registered participants discover relevant people, understand why they might
want to meet, and agree to connect.

## What you can do

- **Organize an event:** create events, import an attendee roster from a
  spreadsheet, configure profile questions, matching intents and venue zones,
  and review matching activity and analytics.
- **Join as a participant:** claim a rostered attendee account, complete an
  event profile, browse ranked matches and search for people, skills or
  collaboration opportunities within the event.
- **Make an introduction:** request and respond to introductions. Contact
  details are revealed after mutual acceptance; venue zone requests help
  accepted connections arrange an in-person meeting.

The [participant and organizer flow](docs/END_TO_END_FLOW.md) describes the
complete journey. The [matching pipeline](docs/BRIDGE_ENGINE_PIPELINE.md)
explains how candidate retrieval, intent filtering, weighted scoring and
optional model reranking work. Matching runs asynchronously after profile
updates; a participant can also search directly.

## Contribute without service accounts

Use Node.js **22 or newer** (`.nvmrc` selects 22), npm and Git. A normal npm
install downloads the locked dependencies, but basic code checks and unit tests
do not require a live event, database, API key, or cloud account.

```sh
git clone --branch dev https://github.com/himanshu748/Bridge.git
cd Bridge
npm ci
npm run typecheck
npm run lint
npm test -- tests/unit
```

To start with a smaller test scope:

```sh
npm test -- tests/unit/attendees.test.ts tests/unit/auth-redirect.test.ts
```

These targeted unit suites do not require a deployed app. The integration
suite requires local PostgreSQL and skips when DATABASE_URL is unset. See
[CI](.github/workflows/ci.yml) for main-branch checks; the current dev
workflow does not run automatically on pull requests targeting dev.

## Run a local demo

The local Docker Compose stack starts PostgreSQL with pgvector, Keycloak,
a migration/seed task, the web app and a background matching worker. It uses
synthetic seed attendees so no real roster is needed.

Requires Docker with Compose, and network access to download dependencies and
container images. Use an isolated local development environment, not a public
host or production database.

1. Copy the [environment template](.env.example) to `.env` in a fresh checkout.
   Set SESSION_SECRET to a fresh, local-only random value of at least 32
   characters (the template suggests a generation command). Compose requires
   this setting and refuses to start without it.

   ```sh
   cp .env.example .env
   ```

2. For a local demo without paid model or e-mail requests, keep the local
   database and Keycloak configuration, and set these values in `.env`:

   ```dotenv
   DEFAULT_EVENT_SLUG=demo
   SEED_ON_MIGRATE=true
   EMBEDDING_PROVIDER=gemini
   LOCAL_BGE_URL=
   GEMINI_API_KEY=
   RESEND_API_KEY=
   GOOGLE_CLIENT_ID=
   GOOGLE_CLIENT_SECRET=
   EMAIL_DEV_FALLBACK=true
   ```

   Without a Gemini key, this dev branch returns no embedding and disables
   the optional LLM reranker. The local scoring pipeline can use profile text
   overlap, but query-specific semantic retrieval is unavailable. This is a
   basic local event-flow demo, not a demonstration of live model-backed
   search quality. Development e-mail fallback is for the isolated demo only;
   never enable it in production.

3. Start the services and inspect startup logs:

   ```sh
   docker compose up -d --build
   docker compose ps
   docker compose logs -f web
   ```

4. Navigate to `http://localhost:3000/e/demo` using the default port. The
   [development seed](packages/db/src/seed.ts) includes an organizer account
   (`organizer@example.com`) and participant accounts such as
   `aarav@example.com`. Use the development e-mail sign-in flow for these
   synthetic users. In the local fallback mode the web service writes the
   development login message to its log rather than sending real e-mail.
   Treat login messages as private and do not share them.

5. Stop the local services when finished:

   ```sh
   docker compose down
   ```

The local stack is separate from production. To diagnose a failed startup,
check `docker compose ps`, inspect the local `migrate`, `web`, `worker` and
`keycloak` logs, and consult the [project structure](docs/PROJECT_STRUCTURE.md).
Use only synthetic attendee data in screenshots, fixtures and bug reports.

## Architecture

Mr. Bridge uses an npm-workspace monorepo and keeps domain rules separate from
infrastructure. The Next.js application calls use cases through explicit ports.
PostgreSQL holds event records, participant profiles, matching jobs and matches;
Keycloak supplies identity, and background workers handle queued computation.

| Path | Purpose |
| --- | --- |
| [`apps/web/app`](apps/web/app) | Next.js screens, route handlers and server actions |
| [`apps/web/src/domain`](apps/web/src/domain) | Participant, connection and matching business rules |
| [`apps/web/src/application`](apps/web/src/application) | Use cases and adapter ports |
| [`apps/web/src/infrastructure`](apps/web/src/infrastructure) | Persistence, cache and model-provider adapters |
| [`packages/auth`](packages/auth) | Identity and local login configuration |
| [`packages/db`](packages/db) | PostgreSQL migrations, repositories and worker jobs |
| [`packages/email`](packages/email) | Notification and login e-mail adapter |
| [`tests`](tests) | Unit and integration tests |
| [`infra`](infra) | Container and infrastructure definitions |

See [project structure](docs/PROJECT_STRUCTURE.md), [matching and search
pipeline](docs/BRIDGE_ENGINE_PIPELINE.md), and [the end-to-end
flow](docs/END_TO_END_FLOW.md) for details.

### Optional integrations

- **Gemini:** configured via server-side `GEMINI_API_KEY` for model-backed
  embeddings or reranking. A local embedding endpoint is also supported.
- **Redis:** optional Upstash cache, with PostgreSQL available as a fallback.
- **Google sign-in and Resend:** optional Google identity configuration with
  Keycloak and real e-mail delivery. Refer to the local template and
  [production roadmap](docs/PRODUCTION_ROADMAP.md) for configuration details.

Provider credentials stay server-side. Do not commit `.env`, real attendee
exports, private logs or credentials. Keep synthetic and real event data
separate. Live provider availability, results and costs are not guaranteed by
this repository.

## Contributing

Review the [architecture](docs/PROJECT_STRUCTURE.md) and [existing
issues](https://github.com/himanshu748/Bridge/issues) before starting. Open a
focused issue describing a reproducible problem or a clear product improvement;
for a pull request, include the affected flow, what changed, exact tests, and
screenshots using only synthetic data for UI changes. Preserve existing event
journeys, matching rules and data-handling behavior unless the change is scoped
to them. Target contributor pull requests at `dev`.

**Maintainer note:** [`deploy.yml`](.github/workflows/deploy.yml) is configured
to run on pushes to `main`. Coordinate a merge, including documentation-only
changes, with the Lucknow AI Labs maintainer and release process. Do not use
production infrastructure or credentials to test contributor changes.

## License

[MIT](LICENSE). Copyright (c) 2026 Lucknow AI Labs.
