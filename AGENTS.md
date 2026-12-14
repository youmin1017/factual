# AGENTS.md

Factual: self-hosted, multi-user budgeting + expense splitting (envelope budgets fed from a pool, credit card statements, savings goals, loans, schedules, splitting between friends and groups, a Vim-style transaction editor). Go API + PostgreSQL + TanStack Start (React, SPA mode) monorepo. UI text is Traditional Chinese (zh-TW).

Current phase: Phases 2–4 are done (personal budgeting; card statements, schedules, goals, loans; people and splitting, M12–M16). Phase 5 has done M17 (grid operations, standard mode, category labels), M18 (the phone), M19–M20 (the Claude connector), M21 (filtering) and M22 (e-invoices); slash blocks are dropped (ADR-183) and there is no Lua for now (ADR-195). Roadmap and milestones are in `docs/PROJECT_BRIEF.md`. Do not start other Phase 5 items yet.

## Map
- `apps/api` Go module `factual/apps/api` (echo, oapi-codegen, sqlc on pgx/v5, goose); domains in `internal/domain/<name>`, shared helpers in `internal/shared`.
- `apps/web` TanStack Start in SPA mode (pnpm workspace member): React 19 + React Compiler, Tailwind, shadcn/ui (Radix), TanStack Query, openapi-fetch.
- `Dockerfile` builds the one image, published by `.github/workflows/image.yml` to `ghcr.io/youmin1017/factual`; `deploy/` holds the production Compose file; `docs/DEPLOYMENT.md` documents running, backing up and upgrading it.
- `docs/PROJECT_BRIEF.md` goal, phases, milestones and what is out of scope.
- `docs/decisions/` the decisions (ADRs), one file per area, with an index of every ADR and whether it is still current in `README.md`. Read the relevant ones before changing the architecture or the ledger model; the bullets below point at them.

## Commands (run from repo root)
- Tasks are mise tasks: repo-wide in `mise.toml`, per project in `apps/api/mise.toml` and `apps/web/mise.toml` (`mise run //apps/api:test`); `mise tasks ls --all` lists them.
- `mise run setup` installs tools and dependencies and enables the git hooks (lefthook).
- `mise run dev` opens the dekit console (db, API :8080 with air, web :3000); `mise run dev:down` stops a detached stack. Non-interactive: `dekit up`, `dekit ls`, `dekit down` (don't pipe `dekit up`: the runner keeps the pipe open).
- `mise run gen` bundles the API spec and regenerates oapi-codegen + sqlc + web API types. In development the API reference is at `http://localhost:8080/api/docs`.
- `mise run check` lint + format check + ADR index + typecheck + test + build.
- `mise run //apps/api:test:db` then `//apps/api:test:integration` runs the DB integration tests against the local container (database `factual_test`, wiped by the tests).
- `mise run build` builds one binary with the web app embedded (`apps/api/bin/factual`); `mise run docker:build` builds the image.
- `mise run adr:index` rewrites the ADR index after adding a decision.
- The first start creates the admin from `FACTUAL_BOOTSTRAP_ADMIN_*` (dev values in `apps/api/mise.toml`).

## Conventions

### API and server
- Spec-first: edit the owning domain's file in `apps/api/api/spec/` (a new path also gets a `$ref` in `spec/root.yaml`; schemas are referenced across files as `./<file>.yaml#/schemas/<Name>`, names unique), run `mise run gen`, implement the generated method on that domain's `Handlers`. Web calls go through `apps/web/src/lib/api.ts` (`api` / `$api`), never hand-written response types.
- Every operation declares exactly one `x-auth`: `public`, `authenticated` or `permission:<name>` (roles and permissions are the fixed map in `internal/shared/roles`; add a permission there first). Operations under `{budgetId}` also declare `x-budget: read | write | manage`; the server checks membership and role, so handlers never do, and every query in them is scoped by the path's budget id. Read the caller with `reqctx.Caller(ctx)`; never parse cookies or check roles in handlers. The web app shows only what `can(user, permission)` allows; the API checks on its own.
- Never hand-edit generated files: `apps/api/api/openapi.yaml`, `internal/api/api.gen.go`, sqlc output (`internal/domain/*/internal/db/`), `apps/web/src/lib/api.gen.ts`, `apps/web/src/routeTree.gen.ts`.
- A domain's SQL is in `internal/domain/<name>/queries/*.sql`, generated into its private `internal/db` (one `sqlc.yaml` entry per domain). Authorization is plain Go (the role map plus SQL scoping by `budget_id`); no casbin.
- Schema changes are goose migrations in `apps/api/db/migrations` (`mise run //apps/api:db:new <name>`); never edit an applied one; wrap function bodies in `-- +goose StatementBegin/End`.
- Handlers return `apperr.New(status, code, message)` for expected failures (`apperr.FromDB` maps database errors); every new error code gets a zh-TW message in `apps/web/src/lib/apiError.ts`.
- Config is `FACTUAL_*` environment variables (`internal/config`); a new one also goes into `docs/DEPLOYMENT.md` (and `deploy/` when Compose must pass it). Never put real secrets in the repo.
- The binary serves the web app from `internal/webui`; the build copies it into `internal/webui/static`, which is never committed.
- Login ([access](docs/decisions/access.md)): sessions are rows keyed by the SHA-256 of the cookie token; CSRF protection is SameSite=Lax plus the cross-site guard, so keep state changes off GET. Sign-in identities are matched by (provider, subject), never by email, and log in only after their owner linked them; no auto-provisioning. Client secrets, invoice keys and link tokens are sealed (`internal/secretbox`, `internal/shared/linktoken`), never returned, logged or put in a draft. Browser-navigated endpoints answer with redirects carrying `?error=<code>`.

### Web
- shadcn/ui components live in `apps/web/src/components/ui` (add with `pnpm dlx shadcn@latest add <name>` from `apps/web`). Never run `tanstack add`. Pages under `src/routes/_app` need a session; show API errors with `apiErrorMessage()`.
- Styling ([design](docs/decisions/design.md)): theme tokens (`bg-background`, `text-muted-foreground`, `border-rule`, `bg-kraft`, `text-positive`, `text-destructive`…), never raw colours; check both themes (dark is the default). Money is shown with `.amount` and formatted and parsed only with `src/lib/money.ts` (`formatAmount`, the user's digit grouping); amounts are integers in the budget's minor unit. Dates are picked with `DatePicker`, never `<input type="date">`. How a page works goes in an ⓘ beside its title (`PageTitle`), not a paragraph. Settings pages use `PageHeader`/`Section` and `staticData: { crumb, section: '設定' }`.
- Wording: an envelope is 預算, never 信封; off-budget accounts are 預算外, never 追蹤.
- Brand icons are Simple Icons slugs drawn with `BrandIcon` and served by the `brandIcons` plugin in `vite.config.ts`; never import `simple-icons` into the bundle.
- Use pnpm. Web is linted with oxlint and formatted with oxfmt, Go with golangci-lint; lefthook enforces both on commit.

### Grids and keys ([editor](docs/decisions/editor.md))
- A page where the user adds, changes or removes things in a list is a Vim-style grid, never dialogs or inline forms: keys through `useKeyFeed` with the pane's name (normal, visual, insert; `o`/`O`, `i`, `c`, `dd` marking until saved, `u`/`Ctrl-r`, `gx` and a link in the line to open its page, Ctrl-o back), changes in the page's buffer (drafts in localStorage) and `:w` saving them through one all-or-nothing batch endpoint with problems per line. Settings too large for a cell are lines under their line (`za`/`zo`/`zc`); values with parts are cells of their own, typed or picked from the completion list, never popovers or a little language; yes/no is a ticked column. Dialogs only confirm something irreversible or serve pages that are not lists. Follow this without being asked.
- Every grid also has standard mode: its actions are named operations on sets of line ids that both the Vim keys and the pointer layer call (never one calling the other's keys), with `targetIds()`, a tick column, `StandardBar`, a context menu in both modes and autosave; follow `schedule-grid.tsx` or `goal-grid.tsx` for a new one.
- Name keys as Vim does (`<CR>`, `<C-s>`). The key after a command prefix (`NORMAL_PREFIXES` in `src/lib/keymap.ts`) is never mapped; a new prefix key goes there. Don't bind keys like Ctrl-h by default; mark focusable regions with `data-pane` (key-reading editors with `data-editor`). Every key goes into the `?` reference (`src/components/register/key-help.tsx`) and every `:` command into its list, which the command line completes.
- The register: row logic in `src/lib/register.ts`, key mappings in `src/lib/keymap.ts`, both pure and tested with `pnpm test`; edits go through `syncRows` so every row of a transaction stays in step, changes to several rows through `patchRows` (one undo step); saving goes only through the batch endpoint.
- Filtering: `src/lib/query.ts` is the one reader of queries (the register's filter bar, the budget page's `gx`, the 待分類/待確認 notice, later reports and rules); never a second parser. Results computed from every row of an account (day order, `:balance`) are refused while a filter is on.
- The phone (below 768px, `useIsMobile()`, [phone](docs/decisions/phone.md)) has pages of its own in `src/components/phone/` over the same pure modules and batch endpoints, each change saved at once; never a second implementation of a rule.
- Keep what a page's lines mean in pure, tested modules in `src/lib/`.

### Ledger ([ledger](docs/decisions/ledger.md); details in the comments of the first migration)
- Money is `bigint` minor units; entry amounts are the change in the account's balance.
- A transaction has entries `(account, category?, amount)`. The database rejects a transaction unless its on-budget entries without a category sum to zero; off-budget entries never carry a category. So: on-budget total = pool + all envelope balances.
- Income goes to the pool; allocations move it into envelopes; envelope balances are cumulative (no month close). Card reserve, goal progress, statement amounts, loan tables, member balances and label sums are derived, never stored.
- An opening balance or a balance adjustment keeps a balance (`transactions.anchor_balance`): its entry's amount is derived by triggers at commit; never treat it as fixed (the register sends `anchorBalance`). System categories are found by `categories.system_key`, never by `is_system` alone.
- Any query summing entries for the budget (pool, envelopes, income, spending) reads the `budget_entries` view, never `entries`: what an account recorded before its opening balance is history.

### Areas
- Budget page ([budget](docs/decisions/budget.md)): lines in `src/lib/budget-month.ts` (one to three months, identical lines per month), grid `src/components/budget/budget-grid.tsx`; every change (allocations, the category tree, labels, settings) waits in the page's buffer and `:w` saves it in one request, then every month query is reloaded. Categories are edited only here. Register keys (`yy`, `dd`, `p`, `V`, counts) work the same way here. Only `:fill` turns targets into allocations.
- Schedules, cards and loans ([schedules-cards-loans](docs/decisions/schedules-cards-loans.md)): the server expands rules (rrule-go) and posts them (`RunScheduler`, idempotent per occurrence); the browser only previews, within the RRULE subset `src/lib/schedule-rule.ts` writes. Statements are computed in `cards.go`; saving a transaction must keep its entries' statements. A card's autopay and a loan's payments are schedules without entries, read-only on the schedules page. Days off come from the admin's import of the government calendar, never imported by itself. Loan tables are computed only on the server (`loantable.go`); the browser previews through the API.
- Goals: what a goal saved and asks is derived both on the server (`goals.go`) and in the browser (`src/lib/goals.ts`); keep the two in step.
- Splitting ([splitting](docs/decisions/splitting.md)): in the `ledger` domain under `/friends`, `/groups` and `POST /splitting/batch`. Saving an expense writes every registered participant's transaction (`participants.go`): the caller's as typed, the others' generated for review. Friend and group accounts are never written by hand; a register edit of a generated transaction may only clear, recategorize or name the paying account. Each friend and group says which budget it is recorded in (`partyBudget`); never assume the default budget. The browser divides shares as the server does (`src/lib/split.ts` and `split.go`; keep in step). Placeholders are private to their creator except inside a group; expenses that reach someone later (an invite accepted, a claim, a merge) are written one by one (`writeMissing`), opening balances covering only the rest. Share links never show anything from a budget. Notifications go through `notify`.
- Claude connector ([connector](docs/decisions/connector.md)): an MCP server at `/api/mcp` for access tokens only (never a session). Its tools call the REST API's own operations in-process as the token's user (`mcpCaller`), so `x-auth`, `x-budget` and the batches' checks apply; never query the database or check access in a tool. Writing tools are listed only for tokens that may write and take names, not ids; amounts stay minor units.
- E-invoices ([invoices](docs/decisions/invoices.md)): only `internal/invos` talks to 發票存摺 (tested against `invos/invostest`); periods are worked out in Go, a period at a time, never a year; matching is on the server; nothing is recorded without the owner.

### Records
- When a milestone is done, mark it *(done, ADR-…)* in `docs/PROJECT_BRIEF.md` and update the current phase above.
- Record architectural changes in `docs/decisions/`: append a new ADR to its area's file in the short form `docs/decisions/README.md` describes, never rewrite an old one (a replacing entry says which it supersedes), drop the *(planned)* mark when a planned decision is built, then run `mise run adr:index`. Where things live goes into code comments and this file, not into the ADR.
