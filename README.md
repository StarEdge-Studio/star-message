# Star Message（星语）

基于后量子混合加密（`ML-KEM-1024 + X25519 + XChaCha20-Poly1305`）的一次性临时端到端加密对话服务，支持文本、图片与文件传输。服务端仅在内存中转发密文，不保存消息与文件。

## 机制说明

- **混合抗量子协商与双棘轮**：邀请链接中的 256-bit PSK 放在 URL `#fragment` 中（不发往服务端，页面加载后即从地址栏清除）；双方建立连接后执行 `ML-KEM-1024 + X25519` 交互式握手并结合 PSK 经 `HKDF-SHA-512` 派生会话密钥。每条消息与文件分片使用独立 `XChaCha20-Poly1305` 密钥，并按周期或手动触发非对称密钥轮换；同时提供 4 位 Emoji + 8 位短码（SAS）用于抄本核对。
- **一次性链接防预览消耗**：受邀方打开链接仅加载静态页面，点击确认加入后才通过 `POST` 原子作废该链接。
- **流量与元数据隐藏**：消息按 `1 / 4 / 16 / 64 KiB` 随机填充；文件与图片按固定 `256 KiB` 分片加密传输并校验 `SHA-256`；文件名、MIME 与尺寸全部在密文内；图片默认在客户端剥离 EXIF；支持可选哑流量掩护；服务端禁用 WebSocket 压缩。
- **零消息落盘与自动销毁**：消息、会话状态与临时密钥仅存在于内存。任意一方退出、超过管理员配置的无消息保留期、或断线超出宽限时间后，服务端与客户端均立即清零内存并释放临时对象。
- **并发管理与隐匿入口**：管理员可在单个后台同时与多位受邀方分别对话（每路独立密钥、倒计时与主题色）。后台挂载在随机隐藏路径下，直接访问 `/` 不暴露登录入口；支持静态密钥（HMAC-SHA-512 防重放）或 OIDC（PKCE + `sub` 白名单）登录。

## 部署运行

### Docker（推荐）

镜像发布在 GitHub Container Registry（支持 `linux/amd64` 与 `linux/arm64`）：

```bash
mkdir -p ./data

# 正式版
docker run -d --name star-message \
  --user "$(id -u):$(id -g)" \
  -p 8443:8443 \
  -v $(pwd)/data:/data \
  --restart=unless-stopped \
  ghcr.io/staredge-studio/star-message:latest

# 最新 commit 测试版
docker run -d --name star-message-dev \
  --user "$(id -u):$(id -g)" \
  -p 8443:8443 \
  -v $(pwd)/data:/data \
  --restart=unless-stopped \
  ghcr.io/staredge-studio/star-message:dev
```

查看启动日志获取自动生成的隐藏后台地址与管理员密钥：

```bash
docker logs star-message
```

`/data/config.json` 用于持久化隐藏路径、密钥与 OIDC 配置，重启后保持不变；若以 `--read-only` 无挂载卷运行，则自动退回纯内存随机配置。

### 预编译二进制

从 [Releases](https://github.com/StarEdge-Studio/star-message/releases) 下载对应平台（Linux / Windows / macOS，`amd64` / `arm64`）压缩包（正式版为 `v*` 标签，测试版为 `nightly` 预发布），解压后直接运行：

```bash
./star-message
```

Windows：

```powershell
.\star-message.exe
```

首次运行会在当前目录生成 `config.json`（权限 `0600`）并输出隐藏管理入口与密钥。

### 从源码构建

需要 Go 1.27+、Node.js 24+ 与 pnpm：

```powershell
# Windows
.\build.ps1
```

```bash
# Linux / macOS
cd frontend && pnpm install --frozen-lockfile && pnpm build && cd ..
go build -trimpath -ldflags="-s -w" -o star-message ./cmd/star-message
```

## 配置说明

配置文件默认为当前目录的 `config.json`（容器内为 `/data/config.json`），完整字段见 [config.example.json](config.example.json)。

### 命令行参数与环境变量

| 参数 | 环境变量 | 说明 |
|---|---|---|
| `-config` | `STAR_CONFIG` | 配置文件路径（默认 `config.json`） |
| `-addr` | `STAR_ADDR` | 监听地址（默认 `:8443`） |
| `-admin-path` | `STAR_ADMIN_PATH` | 覆盖隐藏后台路径 |
| `-admin-secret` | `STAR_ADMIN_SECRET` | 覆盖管理员密钥（非 OIDC 模式） |
| `-client-ip-header` | `STAR_CLIENT_IP_HEADER` | 反向代理/CDN 真实 IP 头（如 `CF-Connecting-IP`、`X-Real-IP`），直连暴露时保持留空 |
| `-tls-cert` | `STAR_TLS_CERT` | TLS 证书路径（启用后默认优先 TLS 1.3 + `X25519MLKEM768`） |
| `-tls-key` | `STAR_TLS_KEY` | TLS 私钥路径 |
| `-version` | - | 输出版本号并退出 |

### 启用 OIDC 登录

在 `config.json` 中配置 `oidc` 并将 `enabled` 设为 `true`：

```json
{
  "addr": ":8443",
  "admin_path": "/your-random-path",
  "oidc": {
    "enabled": true,
    "provider_name": "SSO",
    "issuer_url": "https://sso.example.com",
    "client_id": "your-client-id",
    "client_secret": "your-client-secret",
    "redirect_url": "",
    "scopes": ["openid", "profile", "email"],
    "allowed_subs": ["admin-sub-1"],
    "session_ttl_seconds": 28800
  }
}
```

- 启用 OIDC 后，静态密钥登录自动关闭，仅允许通过 OIDC（PKCE `S256` + `nonce`）登录。
- `allowed_subs` 必须至少配置一个 `sub`；未在白名单内的账号会被拒绝。
- `redirect_url` 留空时默认使用 `<scheme>://<host><admin_path>/oidc/callback`，启动日志会打印完整回调地址。

## 反向代理与 CDN

服务端默认区分静态与动态缓存策略：
- `/assets/*` 返回 `public, max-age=31536000, immutable`（`Cache-Control` 与 `CDN-Cache-Control`），`/favicon.svg` 缓存 1 天，可直接由 CDN 边缘节点缓存。
- `/`、`/<admin_path>` 及全部 `/api/*` 返回 `Cache-Control: private, no-store`、`CDN-Cache-Control: no-store` 与 `Cloudflare-CDN-Cache-Control: no-store`。
- WebSocket 服务端每 20 秒发送 Ping 心跳，可维持 Cloudflare 与 Nginx 长连接不超时。

### Nginx 示例

```nginx
server {
    listen 443 ssl http2;
    server_name chat.example.com;

    client_max_body_size 1m;

    location = /api/ws {
        proxy_pass http://127.0.0.1:8443;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:8443;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
    }
}
```

### Caddy 示例

```caddyfile
chat.example.com {
    reverse_proxy 127.0.0.1:8443 {
        flush_interval -1
    }
}
```

### 接入 CDN 注意事项

- 反代必须原样透传 `Host` 与 `X-Forwarded-Proto`，并在 `config.json` 中设置对应的 `client_ip_header`（如 Cloudflare 填 `CF-Connecting-IP`，Nginx 填 `X-Real-IP`）以保证按真实来源限流。
- 启用 Cloudflare 等 CDN 时，关闭会改写 HTML 或注入脚本的功能（如 Rocket Loader、Email Obfuscation），避免触发严格 CSP（`script-src 'self'`）。
- 启用 OIDC 且经过多层代理时，建议在 `config.json` 中显式填写 `oidc.redirect_url`。

## 测试

```bash
# 后端竞态与集成测试
go test -race ./...

# 前端密码学测试
cd frontend && pnpm test
```
