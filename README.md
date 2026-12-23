<div align="center">

# Factual

**自架的多人記帳與分帳**

信封式預算・信用卡帳單・排程・儲蓄目標・貸款・朋友與群組分帳<br>
全部在一個 Vim 風格的表格裡完成(也可以切換成一般的滑鼠操作)

[![image](https://github.com/youmin1017/factual/actions/workflows/image.yml/badge.svg)](https://github.com/youmin1017/factual/actions/workflows/image.yml)
![Go](https://img.shields.io/badge/Go-00ADD8?logo=go&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![React](https://img.shields.io/badge/React_19-20232A?logo=react&logoColor=61DAFB)

<img src="docs/images/budget.png" alt="預算頁:本月分配、花費與餘額,資金池與帳戶側欄" width="900">

</div>

## 特色

- **每一塊錢都有去處**:收入進資金池,再分配到各類別的預算;預算餘額逐月累積,帳上永遠是「預算內帳戶 = 資金池 + 所有預算」。
- **用鍵盤記帳**:`hjkl` 移動、`i` 編輯、`V` 選取多筆、`yy` / `p` 複製貼上、`u` 復原、`:w` 一次儲存;按鍵可以像 Vim 一樣自訂。不用 Vim 的人可以切到標準模式,點一下就能編輯,改完自動存檔。
- **信用卡算給你看**:依結帳日與繳款日自動切出每期帳單,到期由綁定的帳戶自動扣繳,也能用 `:installment` 拆成分期。
- **排程與國定假日**:每月房租、雙月電費、薪水遇假日提前;假日來自政府行事曆,未來的排程會先以「預定」顯示在帳戶明細裡。
- **目標與貸款**:多個儲蓄目標依優先順序分配、預估完成月份;貸款依利率變動算出每期本金與利息。
- **和朋友分帳**:群組或一對一記下誰付、怎麼分,各自還欠多少、建議怎麼還最省事;對方也在用 Factual 時,他那一份會自動出現在他的帳本裡。
- **自己架、多人用**:一個容器加一個 PostgreSQL。支援帳號密碼、OpenID Connect、GitHub、Discord 登入,用邀請連結加入。

## 畫面

### 帳戶明細

每筆交易一列,拆分的交易、分帳產生的交易與還沒發生的排程(斜體)都在同一張表裡;信用卡另外顯示本期帳單。

<img src="docs/images/register.png" alt="信用卡的帳戶明細:交易、核對狀態與餘額,上方是本期帳單" width="900">

### 分帳

群組裡的每筆花費顯示我的份與還欠多少;展開後是每個成員的份,直接在成員那一列記下「已還」與還到哪個帳戶。

<img src="docs/images/splitting.png" alt="群組分帳頁:每筆花費的分法、我的份、還欠,以及展開的成員列" width="900">

### 排程與目標

<table>
  <tr>
    <td width="50%"><img src="docs/images/schedules.png" alt="排程頁:週期、下次日期、類別、帳戶與金額"></td>
    <td width="50%"><img src="docs/images/goals.png" alt="目標頁:目標金額、期限、已存與預計完成"></td>
  </tr>
  <tr>
    <td align="center">排程:週期、遇假日順延或提前、預估金額</td>
    <td align="center">目標:依優先順序存錢,算出每月要存多少</td>
  </tr>
</table>

## 部署

伺服器上只需要 Docker(含 Compose)與 `deploy/` 裡的兩個檔案,映像檔已發布在 `ghcr.io/youmin1017/factual`。

```sh
cp deploy/.env.example deploy/.env   # 填入資料庫密碼、網址、加密金鑰與第一位管理員的密碼
docker compose -f deploy/docker-compose.yml up -d
```

反向代理、環境變數、備份與升級見 [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)。

## 登入

- 內建帳號密碼登入;session 存在資料庫,瀏覽器只拿到 httpOnly cookie。
- 管理員可以在「第三方登入」頁新增身分提供者:任何支援 OpenID Connect discovery 的服務(Google、Microsoft Entra ID、Keycloak、Authentik、Pocket ID 等)以及 GitHub、Discord,不需要改設定檔或重新啟動。
- 使用者先用密碼登入,到「個人資料」連結自己的第三方帳號,之後就能用它登入。尚未連結的第三方帳號無法登入,也不會自動建立使用者;新使用者透過邀請連結或管理員核准的 email 加入。

## 開發

### 快速開始

需要 [mise](https://mise.jdx.dev) 與 Docker(本機資料庫)。mise 會安裝並鎖定 Go、Node、pnpm、lefthook、dekit、golangci-lint、air、sqlc、goose、oapi-codegen 的版本(見 `mise.toml`、`apps/api/mise.toml`)。

```sh
mise trust          # 第一次才需要
mise run setup      # 安裝工具與依賴、啟用 git hooks
mise run dev        # 在 dekit 主控台啟動 DB、API :8080、web :3000(q q 停止,d 分離)
```

API 啟動時會自動套用尚未執行的 migration。第一次啟動會建立管理員帳號,帳號密碼是 `apps/api/mise.toml` 裡的 `FACTUAL_BOOTSTRAP_ADMIN_*`(僅供本機開發)。開發時 API 文件在 <http://localhost:8080/api/docs>。

本機 port 只寫在根目錄 `mise.toml` 的 `[env]`(`FACTUAL_API_PORT` 8080、`FACTUAL_WEB_PORT` 3000、`FACTUAL_DB_PORT` 5432),API、Vite、`docker-compose.yml` 與 `dekit.yaml` 都從這裡讀。和別的專案撞 port 時用 `mise run pdev`:自動找空的 port,網頁是 `http://factual.localhost:1355`。要固定用別的 port,在 shell 或根目錄不進 git 的 `mise.local.toml` 的 `[env]` 寫同名變數;改完 `mise run dev:down` 再 `mise run dev`。第三方登入的回呼網址是 `http://localhost:<FACTUAL_WEB_PORT>/api/auth/oidc/callback`,用 `pdev` 時是 `http://factual.localhost:1355/api/auth/oidc/callback`。

### 常用指令

| 指令 | 用途 |
|---|---|
| `mise run dev` / `mise run dev:down` | 啟動/停止整套開發環境 |
| `mise run gen` | 由 OpenAPI 規格與 SQL 重新產生程式碼(Go server、sqlc、web 型別) |
| `mise run check` | lint、格式、型別檢查、測試、建置(等同 CI) |
| `mise run lint` / `mise run fmt` | 檢查/格式化 |
| `mise run db:up` / `db:down` / `db:reset` / `db:shell` | 本機 PostgreSQL |
| `mise run //apps/api:db:new <name>` | 新增一支 migration |
| `mise run //apps/api:test:db` 後 `//apps/api:test:integration` | 含資料庫的整合測試 |
| `mise run build` | 建置內嵌網頁的單一執行檔 `apps/api/bin/factual` |
| `mise run docker:build` | 建置容器映像檔 `factual:latest` |

`mise tasks ls --all` 可列出全部。

### 結構

```
apps/api            Go API(echo、oapi-codegen、sqlc、pgx、goose)
  api/spec/         API 規格,唯一的真相來源;每個領域一個檔案,root.yaml 列出所有路徑
  db/migrations/    SQL migration,同時是 sqlc 的 schema
  internal/domain/  各領域的服務與 SQL
apps/web            TanStack Start(React 19、SPA 模式)、Tailwind、shadcn/ui、TanStack Query
  src/lib/api.ts    呼叫 API 的唯一入口(型別由規格產生在 api.gen.ts)
deploy/             正式環境的 docker-compose.yml 與 .env.example
docs/               專案目標與里程碑、架構決策紀錄、部署說明
```

`mise run gen` 會把 `api/spec/` 合併成 `api/openapi.yaml`(產生的檔案,不要手改)。映像檔由根目錄的 `Dockerfile` 建置,GitHub Actions(`.github/workflows/image.yml`)把它發布到 `ghcr.io/youmin1017/factual`。

目標、階段與里程碑在 [`docs/PROJECT_BRIEF.md`](docs/PROJECT_BRIEF.md);架構與帳務模型的決策紀錄在 [`docs/decisions/`](docs/decisions/README.md)(依領域分檔,開頭有索引)。

### 新增一支 API

1. 在 `apps/api/api/spec/` 所屬領域的檔案寫路徑和 schema,並在 `root.yaml` 加一行指過去。
2. 需要新資料表就 `mise run //apps/api:db:new <name>` 並撰寫 SQL。
3. 在所屬領域的 `queries/*.sql` 寫查詢(新領域要在 `apps/api/sqlc.yaml` 加一段)。
4. `mise run gen`。
5. 在所屬領域的 `Handlers` 實作產生出來的方法(規格裡每個操作都要宣告 `x-auth`);web 端用 `$api.useQuery(...)` 呼叫。
