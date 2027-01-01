# Contributing to Ghostly

Thanks for helping. A clear bug report is as valuable as code.

| I want to... | Do this |
| --- | --- |
| Report a bug | [Open a bug report](https://github.com/Meza-dev/ghostly/issues/new?template=bug_report.yml) |
| Suggest an idea | [Open an idea](https://github.com/Meza-dev/ghostly/issues/new?template=idea.yml) before writing code |
| Fix a small bug, typo or doc | Open a pull request directly |
| Add a feature or make a large change | Agree on it in an issue first |
| Report a security problem | Follow [SECURITY.md](SECURITY.md), never a public issue |

## Reporting a bug

Include the Ghostly version, the goal or plan you ran, what you expected, what happened, and the steps to repeat it. If you can, reproduce it on a public page or a small demo app.

**Before posting, remove passwords, API keys, private URLs and real user data**, also from screenshots and logs.

## Set up the project

You need Node.js 20 or newer and pnpm 9.

```bash
git clone https://github.com/Meza-dev/ghostly.git
cd ghostly
pnpm install
pnpm pw:install
```

Create your local settings. The engine needs a secret, and the dashboard expects it on port 4000. This overwrites an existing `.env`:

```bash
node -e "require('fs').writeFileSync('.env', 'JWT_SECRET=' + require('crypto').randomBytes(32).toString('hex') + '\nAPI_PORT=4000\n')"
```

Prepare the database and build the runner:

```bash
pnpm --filter @ghostly-io/api db:generate
pnpm --filter @ghostly-io/api db:migrate
pnpm --filter @ghostly-io/api db:seed
pnpm --filter @ghostly-io/runner build
```

Start the engine and the dashboard, each in its own terminal:

```bash
pnpm dev:api
```

```bash
pnpm dev:web
```

Open http://localhost:5273 and sign in with the local user `admin@ghostly.local` / `admin123`.

## Where things live

| Folder | What it does |
| --- | --- |
| `packages/runner` | Drives the browser and checks the result. It never calls an AI by itself |
| `apps/api` | Runs, database and the connection to the AI |
| `apps/web` | Dashboard |
| `packages/mcp-server` | Tools for Cursor, Claude and other editors |
| `packages/cli` | The `ghostly` command |
| `packages/scanner` | Maps the routes and forms of a project |

## Rules for a change

1. **Never approve something broken.** No change may make Ghostly report success when the app did not do what was asked. If the result cannot be proven, it is not a success.
2. **Solve it for any app.** No names, texts or selectors of one specific app in the engine.
3. **Bring a test.** A fix needs a test that fails without it and passes with it. If a test is not possible, explain why in the pull request.
4. **Keep secrets out.** Passwords, keys and personal data must not reach logs, prompts, saved runs or the repository.
5. **Translate the interface.** Every visible text goes in both `apps/web/src/i18n/en.ts` and `es.ts`.
6. **Follow the code around you.** Code comments and AI prompts are in Spanish.
7. **Leave the version alone.** The maintainer decides releases and version numbers.

## Check your change

Run the tests and types of each package you touched, for example:

```bash
pnpm --filter @ghostly-io/runner test
```

```bash
pnpm --filter @ghostly-io/runner typecheck
```

`runner`, `api`, `web` and `cli` have tests. Some checks already fail on `main`, so **your change must not add new failures**. If you see one that is not yours, mention it in the pull request.

## Open a pull request

- Branch from `main`, with a name that describes the work: `fix/select-option`, `feat/export-run`.
- Keep it to one topic. Leave unrelated refactors and formatting out.
- Use [conventional commits](https://www.conventionalcommits.org): `fix: read options inside a dialog`.
- Link the issue if there is one: `Fixes #123`.
- Say what you tested and what you could not test.

You may use AI tools. You are responsible for the result: read it, understand it, and be able to explain it.

The maintainer reviews every pull request and may ask for changes or decline it if it does not fit the project.

## License

Contributions are released under the project's [MIT license](LICENSE).
