# 部署

Factual 是一個容器：Go 執行檔同時提供網頁與 API（網頁在建置時嵌入執行檔），再加一個 PostgreSQL。以下用 `deploy/docker-compose.yml` 在一台伺服器上跑起來，前面放一個負責 HTTPS 的反向代理。

## 第一次啟動

需要 Docker（含 Compose）。映像檔由 GitHub Actions 建置並發布到 `ghcr.io/youmin1017/factual`（見下面的「映像檔」），伺服器上只需要 `deploy/` 這兩個檔案，不用建置。

```
git clone <repo 網址> factual && cd factual   # 或只下載 deploy/docker-compose.yml 和 deploy/.env.example
cp deploy/.env.example deploy/.env
# 編輯 deploy/.env：
#   POSTGRES_PASSWORD        openssl rand -hex 24
#   FACTUAL_PUBLIC_URL       例如 https://money.example.com
#   FACTUAL_ENCRYPTION_KEY   openssl rand -base64 32
#   FACTUAL_BOOTSTRAP_ADMIN_PASSWORD  第一位管理員的密碼（至少 8 個字元）
docker compose -f deploy/docker-compose.yml up -d
docker compose -f deploy/docker-compose.yml ps     # factual 顯示 healthy 即可
```

第一次啟動會建立資料表，並在還沒有人能登入時建立 `FACTUAL_BOOTSTRAP_ADMIN_*` 指定的管理員。登入後到「個人資料」改密碼；之後可以把 `.env` 裡的管理員密碼刪掉。

App 只聽 `127.0.0.1:8080`（`FACTUAL_LISTEN` 可改），對外由反向代理提供 HTTPS。`FACTUAL_PUBLIC_URL` 是 https 時 cookie 會加上 Secure，所以不要讓瀏覽器直接用 http 連 8080。

### 反向代理

Caddy（自動申請憑證）：

```
money.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

nginx：

```
location / {
	proxy_pass http://127.0.0.1:8080;
	proxy_set_header Host $host;
	proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

App 用 `X-Forwarded-For` 中最後一個不是內網位址的項目當作用戶端 IP（登入次數限制、session 紀錄），所以代理要設這個標頭，而 8080 不要直接對外開放。

### 第三方登入（OIDC）

在身分提供者登記的回呼網址是 `<FACTUAL_PUBLIC_URL>/api/auth/oidc/callback`。提供者本身在網頁的「第三方登入」頁設定，不需要重新啟動：任何 OpenID Connect 服務（Google、Authentik、Keycloak…）之外，也支援只有 OAuth2 的 GitHub（含 GitHub Enterprise Server）和 Discord。伺服器要連得到提供者（OIDC 的 discovery、換 token；GitHub、Discord 還有它們的使用者 API）。

### 連到 AI 工具（MCP）

本站在 `<FACTUAL_PUBLIC_URL>/api/mcp` 提供 MCP 伺服器（streamable HTTP），讓 Claude 和其他支援 MCP 的 AI 工具讀取預算：每月的資金池和預算（含可動用）、帳戶、類別、明細、排程、信用卡帳單、貸款、目標和分帳。允許記帳的連線還能新增、修改、刪除交易，分配和移動預算，新增、修改、刪除排程（也能跳過或提前入帳某一期），以及記分帳。

**claude.ai、Claude 桌面和手機 App**：在 Claude 的「連接器」新增自訂連接器，網址填 `https://money.example.com/api/mcp`，不用填 client ID 或 secret。「OAuth 用戶端」選「Claude 的 OAuth 用戶端（CIMD）」：Claude 用 claude.ai 上的說明文件證明自己是 Claude，授權頁會顯示「已由 claude.ai 確認身分」。本站不提供自動註冊（DCR），選它會連不上。之後 Claude 把瀏覽器帶到本站的授權頁 `/oauth/authorize`：先登入，再按「允許」（可以取消勾選「允許記帳」，只讓它讀取）。這要靠 OAuth，所以：

- `FACTUAL_PUBLIC_URL` 必須正是 Claude 連進來的那個 https 網址：授權伺服器的 issuer 和 MCP 的 resource 都由它決定，不一致時 Claude 會拒絕連線。
- 反向代理要把 `/.well-known/oauth-protected-resource`、`/.well-known/oauth-authorization-server` 和 `/api/oauth/*` 也轉給 App（上面的設定是整個網站都轉，已經涵蓋）。
- 站台必須能從網際網路連到：claude.ai 是從 Anthropic 的伺服器連過來，只在內網的站台只能用下面的 Claude Code。
- 本站要能連到 claude.ai（去讀 Claude 的說明文件）；只會連往公開網址，不會被騙去讀內網。

**Claude Code**：一樣可以直接 `claude mcp add --transport http factual https://money.example.com/api/mcp`，第一次使用時會開瀏覽器授權（Claude Code 也有自己在 claude.ai 上的說明文件）。也可以在「設定 → MCP」建立權杖（`fct_` 開頭，只會顯示一次，並自動複製連線指令），例如：

```
claude mcp add --transport http factual https://money.example.com/api/mcp --header "Authorization: Bearer fct_…"
```

**ChatGPT**：在 ChatGPT 新增自訂的 MCP 連接器（要先在設定裡開啟開發者模式），網址填 `https://money.example.com/api/mcp`，驗證方式選 OAuth。ChatGPT 用它在 chatgpt.com 上的說明文件證明身分，換 token 時再用自己的私鑰簽名（private_key_jwt），授權頁會顯示「已由 chatgpt.com 確認身分」。本站要能連到 chatgpt.com 讀它的說明文件和公鑰。

**其他 MCP 工具**（Cursor、VS Code 等）：在「設定 → MCP」建立權杖，在工具的 MCP 設定裡填上網址 `https://money.example.com/api/mcp`，並加上標頭 `Authorization: Bearer fct_…`。只支援 OAuth 的工具要支援 CIMD 才能連（本站不提供自動註冊）。

給 MCP 工具的權杖和授權都代表建立它的人，只在 `/api/mcp` 有效，看得到的和他在網頁上看得到的一樣；新權杖預設「可以記帳」，在「MCP」頁那一行按 `x`（標準模式點「可以記帳」）可改成「只能讀取」。用 OAuth 連進來的也列在同一頁，同樣可以改成只能讀取或撤銷。停用的使用者，權杖和授權也一起失效。反向代理要把 `Authorization` 標頭原樣轉給 App（Caddy 和上面的 nginx 設定都會）。

## 手機通知（MacroDroid、iPhone 捷徑）

手機可以把銀行、信用卡和付款 App 的通知傳進來，再請 Claude 依通知記帳（MCP 工具 `list_phone_notifications`）。先在「設定 → 手機通知」建立權杖；用手機開這一頁最方便，步驟和要貼的內容都在上面。這種權杖只能傳通知，不能讀帳本，也不能連 MCP；MCP 用的權杖則不能傳通知。

**Android**：用 MacroDroid。

1. 新增巨集，觸發條件選通知（Notification），只勾銀行、信用卡和付款的 App，內容排除「驗證碼」。
2. 動作選 HTTP Request：
   - 方法 `POST`，網址 `https://money.example.com/api/phone-notifications`
   - 標頭 `Authorization`，值 `Bearer fct_…`
   - 內容類型 `text/plain`，內容三行（App、標題、內文）：

   ```
   {not_app_name}
   {not_title}
   {notification}
   ```

   用 `text/plain` 而不是 JSON：MacroDroid 會把通知原樣貼進去，遇到引號或換行 JSON 就壞了。

**iPhone**：用內建的「捷徑」，要 iOS 27 以上；更早的版本讀不到其他 App 的通知，可以改用刷卡簡訊（「訊息」觸發）送出同樣的內容。

1. 新增自動化，觸發條件選「通知」，只加會發刷卡通知的銀行和付款 App。它們的其他通知也會傳進來，記帳時略過就好。
2. 加入動作「取得 URL 內容」：
   - 方法 `POST`，網址 `https://money.example.com/api/phone-notifications`
   - 標頭 `Authorization`，值 `Bearer fct_…`
   - 「要求內文」選 JSON，加三個文字欄位 `app`、`title`、`text`，值選通知的 App、標題、內文（欄位名稱的大小寫沒關係）
3. 關掉執行前的詢問，並允許在鎖定時執行，不然要按過才會傳。

其他工具可以送 `application/json`：`{"app": "…", "title": "…", "text": "…"}`，標題和內文至少要有一個。

可以先在電腦上試：

```
printf '測試銀行\n消費通知\n消費 NT$350' | curl -H 'Authorization: Bearer fct_…' -H 'Content-Type: text/plain' --data-binary @- https://money.example.com/api/phone-notifications
```

成功時回 200 和這則通知的 `id`；401 表示權杖不對或不是手機通知用的。兩分鐘內完全相同的通知只留一則並記次數（`times`）。收到的列在側欄的「手機通知」（手機在「更多」），看得到每一則記成了哪一筆；不用記的可以刪除，平常就不再顯示。通知只有本人看得到，保留 90 天。手機沒有網路時不一定會補傳，漏掉的要自己記。

## 環境變數

`deploy/docker-compose.yml` 會從 `deploy/.env` 讀取；不用 Compose 時直接設給容器或執行檔。

| 變數 | 說明 |
|---|---|
| `FACTUAL_DATABASE_URL` | PostgreSQL 連線字串（必填；Compose 會用 `POSTGRES_PASSWORD` 組出來） |
| `FACTUAL_PUBLIC_URL` | 瀏覽器連到本站的網址，例如 `https://money.example.com`。OIDC 回呼網址、連到 Claude 的 OAuth issuer 和 MCP 網址都由它決定；是 https 時 cookie 會加上 Secure |
| `FACTUAL_ENCRYPTION_KEY` | 32 bytes 的 base64 金鑰（`openssl rand -base64 32`），用來加密 IdP 的 client secret、登入流程 cookie、使用者的發票存摺金鑰，以及邀請和重設密碼連結（讓連結在有效期間能再複製）。沒有設定就無法使用第三方登入和發票同步，連結也只能在建立當下複製；換掉它，已存的 client secret 和發票存摺金鑰就解不開，要重新輸入 |
| `FACTUAL_BOOTSTRAP_ADMIN_USERNAME`、`FACTUAL_BOOTSTRAP_ADMIN_PASSWORD` | 還沒有任何人能登入時，啟動時建立的第一位管理員（密碼至少 8 個字元） |
| `FACTUAL_PASSWORD_LOGIN` | 設為 `false` 可關閉密碼登入（確定每個人都能用第三方登入之後再關） |
| `FACTUAL_SESSION_IDLE_TIMEOUT`、`FACTUAL_SESSION_MAX_AGE` | session 閒置與最長有效時間，預設 `720h` 與 `2160h` |
| `FACTUAL_COOKIE_SECURE` | cookie 是否加上 Secure，預設看 `FACTUAL_PUBLIC_URL` 是不是 https |
| `FACTUAL_HTTP_ADDR` | 容器內的監聽位址，預設 `:8080` |
| `FACTUAL_DB_AUTO_MIGRATE` | 啟動時套用資料庫 migration，預設 `true` |
| `TZ` | 「今天」以哪個時區算：排程入帳、信用卡結帳和自動扣繳都在這個時區的那一天執行。Compose 預設 `Asia/Taipei`；沒設定時是 UTC，台灣時間早上 8 點前還算前一天 |
| `FACTUAL_INVOS_MCP_URL` | 發票存摺的 MCP 伺服器，使用者的電子發票從這裡抓（ADR-210），預設 `https://mdata-mcp.invos.com.tw/invoice/mcp`；它搬家時才需要改。伺服器要能連到它 |
| `FACTUAL_API_DOCS` | 設為 `true` 會在 `/api/docs` 提供 API 文件（Scalar，script 從 jsDelivr 載入），預設 `false`。規格本身一律在 `/api/openapi.json` |

只有 Compose 用到的：`POSTGRES_PASSWORD`（只用英數字，它會放進連線網址）、`FACTUAL_LISTEN`（主機上的監聽位址，預設 `127.0.0.1:8080`）、`FACTUAL_IMAGE`（要跑的映像檔，預設 `ghcr.io/youmin1017/factual:latest`）、`FACTUAL_PULL_POLICY`（`always` 讓每次 `up` 都重新拉映像檔，給只跑 `up` 的部署工具用，見下面的 Dokploy；預設 `missing`）。

## 健康檢查

`GET /api/healthz`：資料庫連得上回 200 `{"status":"ok"}`，連不上回 503 `{"status":"degraded"}`。映像檔內建 Docker 的 `HEALTHCHECK`（執行 `/factual healthcheck`，映像檔裡沒有 shell 或 curl），`docker compose ps` 會顯示 healthy 或 unhealthy；外部監控可以直接打這個網址。

## 備份

資料全在 PostgreSQL。用 `pg_dump` 的 custom 格式備份：

```
docker compose -f deploy/docker-compose.yml exec -T postgres \
  pg_dump -U factual -d factual -Fc > factual-$(date +%F).dump
```

`deploy/.env` 也要另外保存：沒有 `FACTUAL_ENCRYPTION_KEY`，備份裡的 OIDC client secret 就解不開。

每天自動備份、保留 30 天（crontab，路徑換成自己的）：

```
0 3 * * * cd /srv/factual && docker compose -f deploy/docker-compose.yml exec -T postgres pg_dump -U factual -d factual -Fc > /srv/backups/factual-$(date +\%F).dump && find /srv/backups -name 'factual-*.dump' -mtime +30 -delete
```

備份最好再複製到另一台機器或雲端儲存。

### 還原

```
docker compose -f deploy/docker-compose.yml stop factual
docker compose -f deploy/docker-compose.yml exec -T postgres \
  pg_restore -U factual -d factual --clean --if-exists --no-owner < factual-2026-11-23.dump
docker compose -f deploy/docker-compose.yml start factual
```

定期找一台別的機器還原一次，確認備份真的能用。

## 映像檔

`.github/workflows/image.yml` 在每次推到 `main` 和每個 `v*` 標籤時建置映像檔，推到 GitHub Container Registry；pull request 只建置不推送，用來確認還建得起來。

| 觸發 | 標籤 |
|---|---|
| 推到 `main` | `latest`、`sha-<commit 前 7 碼>` |
| 推標籤 `v1.2.3` | `1.2.3`、`1.2`、`sha-<commit 前 7 碼>` |

版本號（標籤名或 commit）會編進執行檔，啟動時記在 log 裡。想固定版本就在 `deploy/.env` 設 `FACTUAL_IMAGE=ghcr.io/youmin1017/factual:1.2.3`（或 `:sha-abc1234`），不設就跟著 `latest`。目前只建 `linux/amd64`。

第一次推上去之後，到 GitHub 的 Packages → factual → Package settings 確認 visibility 是 Public；設成 Private 的話，伺服器要先用有 `read:packages` 權限的 token `docker login ghcr.io`。

不想用發布的映像檔，也可以在伺服器上從原始碼建置：`mise run docker:build`（產生 `factual:latest`），再設 `FACTUAL_IMAGE=factual:latest`。

## 升級

```
# 先備份（見上面）
docker compose -f deploy/docker-compose.yml pull
docker compose -f deploy/docker-compose.yml up -d
```

### 選用：用 Dokploy 部署

不用上面的 Compose，也可以用 Dokploy 把 PostgreSQL 和 Factual 分成兩個服務，推到 `main` 時由 GitHub Actions 自動更新：見 [`DOKPLOY.md`](DOKPLOY.md)。

新版啟動時會自動套用新的 migration（log 會出現 `applied migrations`）。Migration 只會往前：舊版程式不能用在已升級的資料庫上，要回到舊版就把升級前的備份還原到舊版。若想手動控制 migration，設 `FACTUAL_DB_AUTO_MIGRATE=false`，再用 goose 自行套用 `apps/api/db/migrations`。

### PostgreSQL 大版本升級

PostgreSQL 換大版本（例如 18 → 19）時，舊的資料目錄不能直接沿用：先備份，停掉服務，改 `deploy/docker-compose.yml` 的 `image`，刪掉 volume（`docker compose -f deploy/docker-compose.yml down -v`；請先確認備份可用），再 `up -d`，最後照「還原」把備份灌回去。

## 不用 Docker

`mise run build` 會建置網頁，並產生一個內嵌網頁的執行檔 `apps/api/bin/factual`（在 Linux 伺服器上用，就在 Linux 上建置）。設好上面的環境變數後直接執行它；健康檢查是 `factual healthcheck`。
