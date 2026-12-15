# 用 Dokploy 部署

[`DEPLOYMENT.md`](DEPLOYMENT.md) 用 Docker Compose 在一台伺服器上跑 Factual；這份是另一種做法：用 [Dokploy](https://dokploy.com) 把 PostgreSQL 和 Factual 分成兩個服務，推到 `main` 時由 GitHub Actions 自動更新。設定項目的意思（`FACTUAL_*`、`TZ`）、備份、升級和 PostgreSQL 大版本升級仍以 `DEPLOYMENT.md` 為準。

```
推到 main ─► GitHub Actions 建映像檔 ─► ghcr.io/<owner>/factual:latest
                                  └─► 呼叫 Dokploy API ─► Application 拉新映像檔重啟
                                                            │
                                         Database（PostgreSQL 18）◄─┘ 內部網路
```

- **Database**：Dokploy 的 PostgreSQL 服務，有內建的排程備份與還原；重新部署 App 不會碰到它。
- **Application**：來源是 Docker 映像檔，只跑 Factual 一個容器，網域和 HTTPS 由 Dokploy 的代理處理。

## 1. 建 Database

1. 在專案裡新增 **Database → PostgreSQL**，版本選 `18`（映像檔 `postgres:18`）。
2. 名稱、使用者、密碼自訂；密碼只用英數字（會放進連線網址）。
3. 建好後記下 **Internal Connection URL**（像 `postgresql://<user>:<password>@<服務名稱>:5432/<db>`），Application 用它連線。
4. **External Port** 先不要開；只有要從外面匯入資料或用 psql 時才暫時打開，用完關掉。
5. **Backups** 分頁設定排程備份（需要先在 Dokploy 的 Settings → S3 Destinations 設好儲存位置）。

## 2. 建 Application

1. 新增 **Application**，Provider 選 **Docker**，映像檔填 `ghcr.io/<owner>/factual:latest`（本專案是 `ghcr.io/youmin1017/factual:latest`）。
   映像檔若是 Private，要在 Dokploy 的 Registry 加上 ghcr.io 和一組有 `read:packages` 權限的 GitHub token；設成 Public 就不用（GitHub 的 Packages → factual → Package settings）。
2. **Environment** 填：

   | 變數 | 值 |
   |---|---|
   | `FACTUAL_DATABASE_URL` | 第 1 步的 Internal Connection URL，後面加 `?sslmode=disable` |
   | `FACTUAL_PUBLIC_URL` | 對外的網址，例如 `https://money.example.com`（要和 Domains 一致） |
   | `FACTUAL_ENCRYPTION_KEY` | `openssl rand -base64 32`；從舊環境搬過來時**一定要沿用舊的** |
   | `TZ` | `Asia/Taipei`：「今天」以哪個時區算（排程入帳、信用卡結帳、自動扣繳）；不設是 UTC，台灣早上 8 點前還算前一天 |
   | `FACTUAL_BOOTSTRAP_ADMIN_USERNAME`、`FACTUAL_BOOTSTRAP_ADMIN_PASSWORD` | 只有空的資料庫第一次啟動時需要（建立第一位管理員），之後可以刪掉；搬資料過來的不用填 |

   其他選用的變數（第三方登入、密碼登入開關…）見 `DEPLOYMENT.md` 的設定表。
3. **Domains** 新增網域，Container Port 填 `8080`，開 HTTPS（Let's Encrypt）。
4. **不要開 Auto Deploy**（Dokploy 的 webhook 或 Git 觸發）：那會在 GitHub Actions 把新映像檔建好之前就部署，拉到的還是舊版。自動更新交給第 4 步。
5. 按 **Deploy**。Logs 出現 `applied migrations` 和開始聽 8080 就好了；第一次啟動會建立資料表。

## 3. 從舊環境搬資料（選用）

原本用 Compose（或別的地方）跑過、要把資料帶過來時做，空的新環境跳過。依序做，中間不要有人記帳，才不會漏資料：

1. 停掉舊的 App（資料庫先留著）。
2. 從舊資料庫匯出，用和伺服器同版本的工具：
   ```
   docker run --rm --network host -v "$PWD":/out -e PGPASSWORD='<舊密碼>' postgres:18 \
     pg_dump -h <舊主機> -U <舊使用者> -d <舊資料庫> -Fc --no-owner --no-privileges -f /out/factual.dump
   ```
3. 暫時打開新 Database 的 External Port，匯入（整個包在一個交易裡，出錯就全部不寫入）：
   ```
   docker run --rm --network host -v "$PWD":/in:ro -e PGPASSWORD='<新密碼>' postgres:18 \
     pg_restore -h <Dokploy 主機> -p <External Port> -U <新使用者> -d <新資料庫> \
     --no-owner --no-privileges --single-transaction --exit-on-error /in/factual.dump
   ```
4. 比對兩邊的筆數，例如 `select count(*) from transactions;`，再關掉 External Port。
5. Application 的 `FACTUAL_ENCRYPTION_KEY` 用舊的、不填 `FACTUAL_BOOTSTRAP_ADMIN_*`，部署後登入確認資料都在。
6. 網域從舊服務移到 Application；都沒問題再刪掉舊的服務和它的 volume。dump 檔裡有全部的帳，用完刪掉或收好。

## 4. 推到 main 自動部署

`.github/workflows/image.yml` 有兩個工作：`image` 建映像檔並推到 ghcr.io，`deploy` 接著呼叫 Dokploy 的 `application.deploy`。`deploy` 只在推到 `main` 時跑，secret 沒設時直接略過（所以 fork 之後不設也不會壞）。

1. Dokploy 的 **Settings → Profile** 產生 API key。
2. 打開 Application，網址最後一段就是 Application ID：`…/application/<applicationId>`（不是 `project/` 後面那段）。
3. GitHub repo 的 **Settings → Secrets and variables → Actions → Secrets** 分頁，按 **New repository secret** 加三個：

   | Secret | 值 |
   |---|---|
   | `DOKPLOY_URL` | Dokploy 的網址，例如 `https://dokploy.example.com` |
   | `DOKPLOY_API_KEY` | 第 1 步的 API key |
   | `DOKPLOY_APPLICATION_ID` | 第 2 步的 ID |

   要加在 **Secrets**、**Repository** 層級：workflow 讀的是 `secrets.*`，加成 Variables 讀不到；Environment secrets 要 job 宣告 `environment:` 才讀得到，這個 job 沒有宣告。
4. 推一次 `main`，到 GitHub 的 **Actions** 看 `image` workflow：`image` 跑完接著跑 `deploy`，Dokploy 的 Deployments 會多一筆。

用 Dokploy 的 **Compose** 服務而不是 Application 的話，改設 `DOKPLOY_COMPOSE_ID`（Compose 網址裡的 ID，workflow 會改呼叫 `compose.deploy`），並在 Compose 的環境變數加 `FACTUAL_PULL_POLICY=always`：Dokploy 部署 Compose 只跑 `docker compose up`，不會重新拉 `latest`。

## 5. 日常

- **更新**：推到 `main` 就好。新版啟動時自動套用 migration；migration 只會往前，舊版程式不能用在升級過的資料庫上。
- **固定版本、回到舊版**：Application 的映像檔改成 `ghcr.io/<owner>/factual:sha-<commit 前 7 碼>`（或發版標籤 `:1.2.3`）再 Deploy。退到比資料庫還舊的版本，要先把升級前的備份還原回去。
- **備份**：Database 的 Backups 分頁（排程、手動、還原）。另外想自己留一份就用第 3 步的 `pg_dump` 指令。
- **看 log**：Application 的 Logs；啟動時會印版本號（commit 或標籤）。

## 問題排除

| 狀況 | 原因 |
|---|---|
| `deploy` 顯示 `Dokploy secrets are not set: not deploying.` | secret 沒設、名稱打錯，或加在 Variables／Environment 而不是 Repository secrets |
| `deploy` 失敗，log 是 401 或 403 | API key 錯了或被撤銷，重新產生後更新 `DOKPLOY_API_KEY` |
| `deploy` 失敗，log 說找不到 application | `DOKPLOY_APPLICATION_ID` 填成了 Project ID 或別的服務的 ID |
| 部署成功但還是舊版 | 開了 Dokploy 的 Auto Deploy，在新映像檔推上去前就部署了；或映像檔不是 `:latest` |
| 拉映像檔失敗（unauthorized） | ghcr.io 的 package 是 Private，Dokploy 沒設 Registry |
| App 起不來，log 說連不上資料庫 | `FACTUAL_DATABASE_URL` 用了外部網址或埠號錯了；要用 Internal Connection URL |
| 第三方登入、發票同步突然失敗 | `FACTUAL_ENCRYPTION_KEY` 和寫入資料時的不一樣，改回舊的 |
| 排程或結帳晚了一天才跑 | 沒設 `TZ` |
