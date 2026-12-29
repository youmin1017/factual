# Decisions

The decisions (ADRs) behind Factual's architecture and ledger model, one file per area:

| File | What it covers |
| --- | --- |
| [platform](platform.md) | The repository, the API and database stack, code generation, configuration, build and deployment |
| [access](access.md) | Accounts and sessions, roles and permissions, sign-in providers, one-time links, the users page |
| [ledger](ledger.md) | Money, transactions and entries, accounts, the pool and envelopes, categories, opening balances and adjustments |
| [budget](budget.md) | The budget page, the category tree, labels, targets and `:fill`, savings goals |
| [schedules-cards-loans](schedules-cards-loans.md) | Schedules and days off, credit card statements and instalments, loans |
| [splitting](splitting.md) | Shared expenses, friends and groups, placeholders, claims and merges, invites |
| [editor](editor.md) | The register, Vim keys and mappings, grids saved with `:w`, standard mode, filtering |
| [phone](phone.md) | The phone's own pages |
| [design](design.md) | Ink and paper, type, the frame, the words the interface uses |
| [connector](connector.md) | The Claude connector: tokens, the MCP server, OAuth |
| [invoices](invoices.md) | E-invoices |
| [reports](reports.md) | Income and spending, net worth and budget against actual over time |

Until ADR-221 the entries lived in one file in numbering order; they were moved here unchanged, and the numbers stay as they were.

## Writing a new entry

- Take the next free number (the last row of the index plus one) and append the entry to the file of its area, keeping the files in numbering order.
- Write the decision and why, in three to five sentences: what was chosen, what it was chosen over, and what it costs. Leave out file, function, column and key names; they change, and the code's comments and `AGENTS.md` already say where things are. Mention a name only when the decision is about it (a table, an endpoint, a word of the interface).
- Format: `- **ADR-NNN The decision in one line**. The reasons.` Mark it `*(planned)*` after the title while it is decided but not built, and drop the mark when it is.
- An entry that replaces an earlier one says so after its title: `*(supersedes ADR-NNN)*`, or `*(supersedes ADR-NNN's …)*` when only a part of it goes. Never rewrite an old entry; the index shows what replaced it.
- Run `mise run adr:index` to bring the index below up to date (`mise run check` fails while it is not).

## Index

The status is worked out from the entries themselves: *superseded* when a later entry supersedes the whole of it, *partly superseded* when a later one replaces a part of it (`ADR-NNN's …`), *withdrawn* when a later one withdraws it, *planned* while it carries that mark.

<!-- index:start -->

| ADR | Decision | File | Status |
| --- | --- | --- | --- |
| 001 | Monorepo, `apps/api` + `apps/web` | [platform](platform.md) | current |
| 002 | Self-hosted, server-authoritative | [platform](platform.md) | current |
| 003 | PostgreSQL 15+ | [platform](platform.md) | current |
| 004 | echo v4, spec-first OpenAPI with oapi-codegen (strict server) | [platform](platform.md) | current |
| 005 | Web API types are generated from the same spec | [platform](platform.md) | current |
| 006 | sqlc on pgx/v5, one private package per domain | [platform](platform.md) | current |
| 007 | goose SQL migrations, embedded and applied on startup | [platform](platform.md) | current |
| 008 | Configuration is environment variables only (`FACTUAL_*`) | [platform](platform.md) | current |
| 009 | mise for tools and tasks, dekit for the dev stack, lefthook for hooks | [platform](platform.md) | current |
| 010 | TanStack Start (React) in SPA mode | [platform](platform.md) | current |
| 011 | oxlint and oxfmt, extending the TanStack shared configs | [platform](platform.md) | current |
| 012 | Go is linted and formatted with golangci-lint | [platform](platform.md) | current |
| 013 | UI text is Traditional Chinese (zh-TW) | [platform](platform.md) | current |
| 014 | Built-in accounts with server-side sessions | [access](access.md) | current |
| 015 | Invite-only registration; the first user is the instance admin | [access](access.md) | current |
| 016 | Placeholder members are `users` rows without a password | [access](access.md) | current |
| 017 | Authorization is plain Go, no casbin | [access](access.md) | current |
| 018 | A budget can have several members, but v1 ships personal budgets plus splitting | [access](access.md) | current |
| 019 | Tenant isolation is enforced in the database | [access](access.md) | current |
| 020 | Money is `bigint` minor units | [ledger](ledger.md) | current |
| 021 | Primary keys are UUIDs the client may generate | [ledger](ledger.md) | current |
| 022 | A transaction is a header plus entries `(account, category?, amount)` | [ledger](ledger.md) | current |
| 023 | The ledger invariant follows cash, not net worth | [ledger](ledger.md) | current |
| 024 | Accounts are on-budget or off-budget | [ledger](ledger.md) | current |
| 025 | Income goes to a pool, not to a month | [ledger](ledger.md) | current |
| 026 | Envelope balances are cumulative sums; there is no month close | [ledger](ledger.md) | current |
| 027 | Categories form a tree of at most three levels | [ledger](ledger.md) | current |
| 028 | Credit cards are on-budget accounts with a negative balance | [ledger](ledger.md) | current |
| 029 | Credit card statements are first-class | [ledger](ledger.md) | partly superseded by [ADR-089](schedules-cards-loans.md) |
| 030 | Instalments are schedules in v1 | [ledger](ledger.md) | current |
| 031 | A savings goal attaches to a category | [ledger](ledger.md) | partly superseded by [ADR-092](budget.md) |
| 032 | Loans are off-budget accounts; the amortization schedule is computed, not stored | [ledger](ledger.md) | current |
| 033 | Schedules generate transactions directly; nothing is matched | [ledger](ledger.md) | partly superseded by [ADR-084](schedules-cards-loans.md) |
| 034 | A shared expense lives outside any budget | [splitting](splitting.md) | current |
| 035 | Each participant gets exactly one transaction in their own budget | [splitting](splitting.md) | current |
| 036 | Money between people is an on-budget account per friend or per group | [splitting](splitting.md) | current |
| 037 | A group has one account per member, not one per pair | [splitting](splitting.md) | current |
| 038 | A payer who did not record the expense pays from a suspense account | [splitting](splitting.md) | current |
| 039 | Categories are inherited through a hint, then mapped | [splitting](splitting.md) | current |
| 040 | Participants see the shared expense, never each other's ledger | [splitting](splitting.md) | current |
| 041 | Budgets have one currency; shared expenses may record a foreign one | [splitting](splitting.md) | current |
| 042 | Vim-style editing in two parts | [editor](editor.md) | planned; partly superseded by [ADR-077](editor.md) |
| 043 | Drafts are saved locally; only `:w` commits | [editor](editor.md) | current |
| 044 | `:w` is one atomic batch | [editor](editor.md) | current |
| 045 | Grid performance rules | [editor](editor.md) | current |
| 046 | OpenID Connect login, with providers configured in the web app | [access](access.md) | current |
| 047 | An identity logs in only after its owner linked it | [access](access.md) | superseded by [ADR-133](access.md) |
| 048 | Client secrets are encrypted at rest; the key comes from the environment | [access](access.md) | current |
| 049 | The first admin is created from the environment | [access](access.md) | current |
| 050 | Session cookie and CSRF | [access](access.md) | current |
| 051 | Every operation declares `x-auth` in the spec | [access](access.md) | current |
| 052 | shadcn/ui for web components | [platform](platform.md) | current |
| 053 | A ledger in blue-black ink, dark by default | [design](design.md) | current |
| 054 | One typeface with a mono axis | [design](design.md) | current |
| 055 | The app is framed like an editor | [design](design.md) | partly superseded by [ADR-235](design.md) |
| 056 | TWD is kept in whole 元 | [ledger](ledger.md) | current |
| 057 | `x-budget` declares the permission an operation inside a budget needs | [ledger](ledger.md) | current |
| 058 | A user creates their first budget explicitly | [ledger](ledger.md) | current |
| 059 | Opening balances are transactions marked `is_opening` | [ledger](ledger.md) | current |
| 060 | Categories are archived rather than deleted once used | [ledger](ledger.md) | current |
| 061 | Subcategories share their parent's budget by default | [ledger](ledger.md) | current |
| 062 | The UI says 預算, not 信封 | [design](design.md) | current |
| 063 | A register row is one transaction seen from one account | [editor](editor.md) | current |
| 064 | Transfers are written as `@account` in the payee cell | [editor](editor.md) | current |
| 065 | The batch endpoint replaces whole transactions and reports problems per transaction | [editor](editor.md) | current |
| 066 | Running balances follow time, not the screen | [editor](editor.md) | current |
| 067 | The editor keeps Vim's names and keys | [editor](editor.md) | current |
| 068 | Splits are lines, edited in a window under the register | [editor](editor.md) | current |
| 069 | Payees are renamed, merged and deleted on their own page | [editor](editor.md) | partly superseded by [ADR-225](editor.md) |
| 070 | Key mappings are a vimrc kept on the server | [editor](editor.md) | partly superseded by [ADR-205](editor.md) |
| 071 | Accounts live in the sidebar, and groups of them have registers | [editor](editor.md) | partly superseded by [ADR-078](budget.md) |
| 072 | Moving between panes is Vim's window commands, bound by the user | [editor](editor.md) | current |
| 073 | Visual mode selects whole rows | [editor](editor.md) | current |
| 074 | Keys are listed under `?`; focus is a kraft tint | [editor](editor.md) | current |
| 075 | Mappings can be limited to a pane with `autocmd FileType` | [editor](editor.md) | partly superseded by [ADR-149](editor.md) |
| 076 | Lua configuration, later | [editor](editor.md) | planned; partly superseded by [ADR-195](editor.md) |
| 077 | No slash blocks for now; the register is where many transactions are entered | [editor](editor.md) | partly superseded by [ADR-183](editor.md) |
| 078 | The budget page shows one month and saves each allocation at once | [budget](budget.md) | partly superseded by [ADR-109](budget.md) |
| 079 | Categories are edited on the budget page, which also lists income | [budget](budget.md) | partly superseded by [ADR-080](budget.md); partly superseded by [ADR-109](budget.md) |
| 080 | The budget page yanks, deletes, pastes and selects as the register does, by column | [budget](budget.md) | partly superseded by [ADR-081](budget.md) |
| 081 | The budget page shows one to three months, `y` keeps whole lines, and sharing is picked from a dropdown | [budget](budget.md) | partly superseded by [ADR-082](budget.md) |
| 082 | A shared parent is only marked, not switched, on its line | [budget](budget.md) | current |
| 083 | One image: the API binary embeds the web app; deployed with Compose next to PostgreSQL | [platform](platform.md) | partly superseded by [ADR-101](platform.md) |
| 084 | Schedules are edited on a schedules page, as a grid, with the rule written in short Chinese | [schedules-cards-loans](schedules-cards-loans.md) | partly superseded by [ADR-157](schedules-cards-loans.md) |
| 085 | A schedule turns into a transaction on its date; until then it shows as 預定 | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 086 | Budget targets: a base amount per envelope plus the schedules it covers; `:fill` writes them | [budget](budget.md) | current |
| 087 | Days off come from the government's office calendar, imported by the admin | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 088 | A card's statements follow its statement and due days, and close by themselves | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 089 | Payments count toward the latest statement by date | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 090 | Autopay is the card's own schedule, its amount taken when it posts | [schedules-cards-loans](schedules-cards-loans.md) | partly superseded by [ADR-251](schedules-cards-loans.md) |
| 091 | Instalments: `:installment N` keeps the first and schedules the rest | [schedules-cards-loans](schedules-cards-loans.md) | partly superseded by [ADR-175](schedules-cards-loans.md) |
| 092 | An envelope can hold several goals, and its money goes to them in priority order | [budget](budget.md) | current |
| 093 | A goal's monthly amount joins its envelope's target, and `:fill` funds targets in priority order up to the pool | [budget](budget.md) | current |
| 094 | Goals are edited on a goals page, as a grid whose order is the priority, with progress and projected completion | [budget](budget.md) | current |
| 095 | Money in an envelope that is spoken for is shown apart, and moved between envelopes with `:move` and `:cover` | [budget](budget.md) | current |
| 096 | A loan is set up from its terms, and its table is computed from them without any history | [schedules-cards-loans](schedules-cards-loans.md) | partly superseded by [ADR-100](editor.md) |
| 097 | Payments are the loan's own schedule, split into principal and interest when they post | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 098 | What a loan owes is aligned with the bank, and the loan's page shows its table | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 099 | Registers keep loading whole; API responses are gzipped, month figures are loaded once per request, and row statuses are kept per row | [platform](platform.md) | current |
| 100 | Dates are picked from the shadcn calendar, and a new loan account takes its terms in the new-account dialog | [editor](editor.md) | current |
| 101 | The image is built by GitHub Actions and published to the GitHub Container Registry | [platform](platform.md) | current |
| 102 | Users change their own username and display name | [access](access.md) | current |
| 103 | Phase 4 starts with splitting among the owner and placeholder friends; invites come last | [splitting](splitting.md) | current |
| 104 | A placeholder is private to whoever added it, except inside a group; duplicates are merged later | [splitting](splitting.md) | current |
| 105 | A claimed placeholder starts from one opening balance per friend or group account | [splitting](splitting.md) | partly superseded by [ADR-221](splitting.md) |
| 106 | Splitting lives in the ledger domain; a friend's page edits the shared expenses as a grid, and the caller's side is one transaction regenerated on every save | [splitting](splitting.md) | partly superseded by [ADR-159](splitting.md) |
| 107 | Values with parts are edited in a form under the cell, not typed as text | [editor](editor.md) | partly superseded by [ADR-142](splitting.md); partly superseded by [ADR-174](editor.md) |
| 108 | The accounts page is a grid saved with :w | [ledger](ledger.md) | partly superseded by [ADR-110](editor.md); partly superseded by [ADR-137](ledger.md) |
| 109 | The budget page is saved with :w, categories included | [budget](budget.md) | current |
| 110 | A line's larger settings open under it as lines of the same grid | [editor](editor.md) | current |
| 111 | The rest of the cells typed as a little language become forms, ticks, lists and a calendar | [editor](editor.md) | partly superseded by [ADR-157](schedules-cards-loans.md) |
| 112 | Off-budget accounts are called 預算外 | [design](design.md) | current |
| 113 | The API spec is split by domain and bundled with Redocly | [platform](platform.md) | current |
| 114 | The API serves its own reference at /api/docs, when enabled | [platform](platform.md) | current |
| 115 | Groups reuse the friend's splitting among any of their members; balances and who-pays-whom are worked out, never stored | [splitting](splitting.md) | current |
| 116 | Lists are grids saved with :w; the 分帳 page is one | [editor](editor.md) | current |
| 117 | A card's statement settings are lines under the card, as a loan's terms are | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 118 | Chinese is set in a bundled Noto Sans TC | [design](design.md) | current |
| 119 | The cell editor is a line of editable text, not an input | [editor](editor.md) | current |
| 120 | A group's members are picked as chips, by typing | [splitting](splitting.md) | current |
| 121 | Completion waits while a mapping is half typed; members are chips in both modes | [editor](editor.md) | current |
| 122 | Amounts group their digits as the user prefers, also while typed | [editor](editor.md) | current |
| 123 | `set timeoutlen`, moving accounts with Alt-j/Alt-k, members as a comma-separated list, and a link to open a line's page | [editor](editor.md) | current |
| 124 | Ctrl-o and Ctrl-i go back and forward through pages | [editor](editor.md) | current |
| 125 | GitHub and Discord as provider kinds; templates and brand icons | [access](access.md) | current |
| 126 | The identity providers page is a grid | [access](access.md) | current |
| 127 | Friend and group accounts sit apart in the sidebar, under 分帳往來, which folds | [splitting](splitting.md) | current |
| 128 | Who may change a shared expense: the recorder by default, more when the people involved allow it | [splitting](splitting.md) | current |
| 129 | Each friendship and group membership says which budget it is recorded in | [splitting](splitting.md) | current |
| 130 | The sidebar is shadcn's Sidebar | [design](design.md) | superseded by [ADR-141](design.md) |
| 131 | Instance roles with a fixed permission map instead of `is_admin` | [access](access.md) | current |
| 132 | Invites, joining and password resets are one-time links | [access](access.md) | current |
| 133 | Pre-approved emails may register by signing in | [access](access.md) | current |
| 134 | A group's or a friend's splitting can be shown by link, read-only | [splitting](splitting.md) | current |
| 135 | One-time links can be copied again while they can be used | [access](access.md) | current |
| 136 | The profile is the caller's own line on the users page | [access](access.md) | current |
| 137 | A new account is set up in its cells and the lines under it, and a new card starts with its latest bill apart | [ledger](ledger.md) | current |
| 138 | Claim links are made on the 分帳 page, and a claimed placeholder's friend and group accounts open from what its expenses leave it | [splitting](splitting.md) | current |
| 139 | Friend requests are lines of the 分帳 page, and registering through a link can link a sign-in identity instead of a password | [splitting](splitting.md) | current |
| 140 | Splitting with registered users: every participant's transaction, group invites and notifications | [splitting](splitting.md) | partly superseded by [ADR-220](splitting.md) |
| 141 | A top bar with the budget, notifications and the user; settings in their own sidebar; how a page works behind an ⓘ | [design](design.md) | current |
| 142 | A shared expense's split is lines under its line, and its 類型 is a 分法 | [splitting](splitting.md) | superseded by [ADR-144](splitting.md) |
| 144 | Who paid and how it is divided are one cell, 誰付・怎麼分 | [splitting](splitting.md) | superseded by [ADR-145](splitting.md) |
| 145 | With a friend, 指定金額, 比例 and 份數 name no payer; both member lines are typed | [splitting](splitting.md) | current |
| 146 | In a group too, 指定金額, 比例 and 份數 name no payer, and 指定金額 without a total is its parts' sum | [splitting](splitting.md) | current |
| 147 | A group expense's member lines end with a 合計 line; a total the parts say is offered in 金額 | [splitting](splitting.md) | current |
| 148 | A card's due date is a day of the month or a number of days after its statement day | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 149 | In the register, Esc keeps a new blank row; Ctrl-c drops it | [editor](editor.md) | current |
| 150 | An opening balance or a balance adjustment keeps a balance; its amount is derived | [ledger](ledger.md) | partly superseded by [ADR-199](ledger.md) |
| 151 | The government calendar's files are listed from data.gov.tw | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 152 | A card's autopay and a loan's payments are read-only lines of the schedules page | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 153 | A placeholder is set to the person it really is; what moves needs only the consents splitting already asks | [splitting](splitting.md) | partly superseded by [ADR-221](splitting.md) |
| 154 | An editing mode per user on a desktop: Vim, standard, or by device | [editor](editor.md) | current |
| 155 | Standard mode is its own way of editing the grids, over the operations the Vim keys use, and saves each change as it is made | [editor](editor.md) | current |
| 156 | The phone has its own pages | [phone](phone.md) | partly superseded by [ADR-234](phone.md) |
| 157 | A schedule's rule is edited as lines under its line, not in a rule editor over it | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 158 | What a member paid back of an expense is typed on the expense, as a settlement linked to it | [splitting](splitting.md) | superseded by [ADR-160](splitting.md) |
| 159 | The friend's and group's pages show what is still owed on each expense (還欠), not a running balance (往來) | [splitting](splitting.md) | partly superseded by [ADR-163](splitting.md) |
| 160 | A repayment typed on an expense's member line is shown there, not as a line of its own | [splitting](splitting.md) | current |
| 161 | The friend's and group's pages list expenses newest first; `p` puts back what `dd` cut; member lines are selected together | [splitting](splitting.md) | current |
| 162 | A shared expense names its payee, which every participant's transaction carries | [splitting](splitting.md) | current |
| 163 | An expense's 還欠 is what was not paid back on that expense, not a share of the balance | [splitting](splitting.md) | current |
| 164 | Categories carry labels, and the budget page sums each label | [budget](budget.md) | current |
| 165 | A category's settings open under its line on the budget page | [budget](budget.md) | current |
| 166 | On the splitting pages, Esc keeps a new blank line, and dates are typed as the register types them | [splitting](splitting.md) | current |
| 167 | A transaction's account opens under its row, so it can be moved from any register | [editor](editor.md) | current |
| 168 | Every date reads MM/DD, shown or edited; another year is typed in full | [editor](editor.md) | current |
| 169 | A card set up after a closing gets that bill, and the server's day is the owner's | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 170 | A card payment is added as a row of either register, and reads 繳卡費 | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 171 | Instalments are set on a transaction's detail line, and the schedule names its purchase | [schedules-cards-loans](schedules-cards-loans.md) | partly superseded by [ADR-173](schedules-cards-loans.md); partly superseded by [ADR-177](schedules-cards-loans.md) |
| 172 | Instalments are set in a form with their yearly rate, and read in the note | [schedules-cards-loans](schedules-cards-loans.md) | partly superseded by [ADR-173](schedules-cards-loans.md); partly superseded by [ADR-177](schedules-cards-loans.md) |
| 173 | An instalment plan is kept from its purchase, as a loan's payments are from its terms | [schedules-cards-loans](schedules-cards-loans.md) | partly superseded by [ADR-177](schedules-cards-loans.md) |
| 174 | No popovers: a value's parts are cells of the grid; instalments are typed in the detail line | [editor](editor.md) | partly superseded by [ADR-177](schedules-cards-loans.md) |
| 175 | Instalment periods since the account's opening are posted, fall on the purchase's day, and say which they are | [schedules-cards-loans](schedules-cards-loans.md) | partly superseded by [ADR-177](schedules-cards-loans.md) |
| 176 | A split purchase's 支出 is its total, and 期數 is a plain number | [schedules-cards-loans](schedules-cards-loans.md) | partly superseded by [ADR-177](schedules-cards-loans.md) |
| 177 | An instalment plan waits in the register's buffer and is saved by :w | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 178 | Transactions of one day are put in order in the register with Alt-j/Alt-k | [editor](editor.md) | current |
| 179 | In the register, p after dd puts the same transaction back, so ddp and ddkP move it | [editor](editor.md) | current |
| 180 | The phone's frame and quick entry | [phone](phone.md) | partly superseded by [ADR-182](phone.md); partly superseded by [ADR-234](phone.md) |
| 181 | The phone's registers, budget and splitting pages, and 和朋友分 | [phone](phone.md) | partly superseded by [ADR-182](phone.md); partly superseded by [ADR-234](phone.md) |
| 182 | No status line on the phone | [phone](phone.md) | partly superseded by [ADR-234](phone.md) |
| 183 | Slash blocks are dropped | [editor](editor.md) | current |
| 184 | A read-only Claude connector: personal access tokens and an MCP server at /api/mcp | [connector](connector.md) | partly superseded by [ADR-190](connector.md); partly superseded by [ADR-241](connector.md) |
| 185 | The Claude connector writes | [connector](connector.md) | partly superseded by [ADR-190](connector.md); partly superseded by [ADR-191](connector.md); partly superseded by [ADR-233](connector.md) |
| 186 | OAuth 2.1 for the Claude connector | [connector](connector.md) | partly superseded by [ADR-187](connector.md); partly superseded by [ADR-188](connector.md); partly superseded by [ADR-190](connector.md) |
| 187 | OAuth clients known by their client ID metadata document | [connector](connector.md) | partly superseded by [ADR-188](connector.md) |
| 188 | No dynamic client registration | [connector](connector.md) | partly superseded by [ADR-192](connector.md) |
| 189 | The pages outside the app are centred on ledger paper | [design](design.md) | current |
| 190 | The MCP connector has its own settings page | [connector](connector.md) | current |
| 191 | The Claude connector writes schedules | [connector](connector.md) | partly superseded by [ADR-233](connector.md) |
| 192 | OAuth clients may prove themselves with a signed JWT | [connector](connector.md) | current |
| 193 | People start in groups; a friend is someone the caller also splits with directly, the same person | [splitting](splitting.md) | current |
| 194 | The register is filtered by a query written after hledger's, and the budget page opens a line's transactions with it | [editor](editor.md) | current |
| 195 | No Lua for now: queries, report specifications and declarative rules instead | [editor](editor.md) | current |
| 196 | The filter is completed from the budget's names and sits in the register's heading | [editor](editor.md) | current |
| 197 | An envelope's 餘額 is coloured by its state; a shared budget's subcategories hang from it by tree lines; spending is ink | [budget](budget.md) | current |
| 198 | A target asks back the overspending an envelope carried in | [budget](budget.md) | withdrawn by [ADR-201](budget.md) |
| 199 | What an account recorded before its opening balance is history, outside the budget | [ledger](ledger.md) | current |
| 200 | Balance adjustments have a system category of their own, picked in the register | [ledger](ledger.md) | partly superseded by [ADR-204](ledger.md) |
| 201 | ADR-198 is withdrawn: a target asks only what the month needs | [budget](budget.md) | current |
| 202 | The connector reads and writes the caller's Vim configuration | [connector](connector.md) | partly superseded by [ADR-205](editor.md) |
| 203 | The key after a command prefix is read as typed, never mapped | [editor](editor.md) | current |
| 204 | A transaction in 餘額調整 keeps a balance the server works out; the phone picks it and marks history | [ledger](ledger.md) | partly superseded by [ADR-240](connector.md) |
| 205 | Preferences change field by field, and the key mappings only from what was read | [editor](editor.md) | partly superseded by [ADR-206](editor.md) |
| 206 | Saved key mappings are compared by a version worked out from them | [editor](editor.md) | current |
| 207 | A schedule asks nothing for an occurrence dated before its account's opening balance | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 208 | Deleting an occurrence posted before its date brings it back as 預定 | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 209 | A transaction carries its e-invoice number | [invoices](invoices.md) | partly superseded by [ADR-217](invoices.md) |
| 210 | Invoices come from 發票存摺's MCP server, which the API calls itself | [invoices](invoices.md) | partly superseded by [ADR-214](invoices.md) |
| 211 | Invoices are matched to transactions on the server | [invoices](invoices.md) | current |
| 212 | The 發票 page | [invoices](invoices.md) | partly superseded by [ADR-230](invoices.md) |
| 213 | The connector reads invoices | [invoices](invoices.md) | current |
| 214 | Invoices are fetched a period at a time, when wanted | [invoices](invoices.md) | current |
| 215 | A company's brands are payees, learned from every transaction with its invoice | [invoices](invoices.md) | partly superseded by [ADR-225](editor.md) |
| 216 | The carriers' list | [invoices](invoices.md) | current |
| 217 | A transaction carries several invoices | [invoices](invoices.md) | current |
| 218 | Items go into the note when the owner wants | [invoices](invoices.md) | current |
| 219 | The connector records invoices | [invoices](invoices.md) | current |
| 220 | Expenses may name someone invited to a group before they answer; they read them, accepting writes them, declining leaves a placeholder | [splitting](splitting.md) | current |
| 221 | A claim and a merge write the earlier expenses one by one; the budget page points at 待分類 and 待確認 | [splitting](splitting.md) | current |
| 222 | An invoice can be recorded as a shared expense from the 發票 page | [invoices](invoices.md) | current |
| 223 | An invoice finds a shared expense someone else recorded that the owner paid, and linking it says from which account | [invoices](invoices.md) | current |
| 224 | The grids scroll through one shared layer | [editor](editor.md) | current |
| 225 | The 收付款對象 page is a grid saved with :w | [editor](editor.md) | current |
| 226 | A line opened with o or O takes the cursor's date, and a line's arrow sits in the gutter | [editor](editor.md) | current |
| 227 | The gutter leaves room around its marks | [editor](editor.md) | current |
| 228 | A payee is a person or a business, as the user says, else as guessed | [editor](editor.md) | partly superseded by [ADR-229](editor.md) |
| 229 | A payee not split with is guessed a business; the kinds read 使用者 and 店家 | [editor](editor.md) | current |
| 230 | The 發票 page lists every invoice and is filtered as the other lists are; a recorded line shows its transaction's account and category | [invoices](invoices.md) | current |
| 231 | The register's text columns narrow before it scrolls sideways; the other invoice numbers show on hover and K shows a cell in full | [editor](editor.md) | current |
| 232 | An invoice can be put on a nearby purchase of another amount, picked by hand | [invoices](invoices.md) | current |
| 233 | The connector covers what the pages do, for recording and for understanding the budget | [connector](connector.md) | current |
| 234 | Every page has a phone page, in a frame made for the thumb | [phone](phone.md) | current |
| 235 | The desktop pages share one head, and give way to a small window before they scroll | [design](design.md) | current |
| 236 | What the budget comes to stands beside its lines | [budget](budget.md) | current |
| 237 | A register opens on its latest posted row | [editor](editor.md) | current |
| 238 | A report is the register's query, a kind and a period length; the server sums it and a chart stands on the table's columns | [reports](reports.md) | current |
| 239 | A waiting transaction is confirmed on its own line, and one the user paid not before its account is named | [splitting](splitting.md) | current |
| 240 | The connector sets an account's balance, not the difference | [connector](connector.md) | current |
| 241 | An access token is made for one purpose; a phone's only sends notifications | [connector](connector.md) | current |
| 242 | A phone's notifications wait on the server until Claude records them | [connector](connector.md) | partly superseded by [ADR-243](connector.md) |
| 243 | A page lists the phone's notifications and what each became | [connector](connector.md) | partly superseded by [ADR-244](connector.md); partly superseded by [ADR-247](connector.md) |
| 244 | A notification not worth recording is deleted, softly | [connector](connector.md) | current |
| 245 | A card's settings keep the last four digits of its number | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 246 | A payment a schedule was going to post is recorded as its occurrence | [connector](connector.md) | current |
| 247 | A notification is read in full in a popover, with K or under the mouse | [connector](connector.md) | superseded by [ADR-253](connector.md) |
| 248 | Cards of one bank may share a named credit limit, and every card shows what is still available | [schedules-cards-loans](schedules-cards-loans.md) | partly superseded by [ADR-249](connector.md) |
| 249 | A part of a divided amount may be a transfer, so one payment for several cards is one transaction | [connector](connector.md) | current |
| 250 | A feature is designed for the connector first, then for the pages | [connector](connector.md) | current |
| 251 | Autopay of cards that share a limit is one payment, as the bank takes it | [schedules-cards-loans](schedules-cards-loans.md) | current |
| 252 | Cards sharing a limit are listed together | [ledger](ledger.md) | current |
| 253 | The notification under the cursor is read in full below the list | [connector](connector.md) | current |
| 254 | Vim mode can be used with the mouse alone | [editor](editor.md) | current |
| 255 | The invoice under the cursor is read in full below the list | [invoices](invoices.md) | current |

<!-- index:end -->
