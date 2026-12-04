# SNN Cloudflare AI Gateway

`snn-ai-gateway` 在 `api.snnai.cn` 上处理 SNN 聊天、Agent 和 `/internal` 拦截。`/v1`、Hermes、登录和 WebSocket 继续走原有的 Caddy 服务。

网站使用以下入口。

```text
GET  /api/ai/status
POST /api/ai/chat
POST /api/ai/chat/stream
/api/agent/*  按方法和路径放行 catalog、sessions、runs、files 和 uploads
```

它不会运行模型、保存聊天历史或代理任意路径。它将请求转发到受到 Cloudflare Access 保护的 AI Origin，再由同学电脑的 SNN AI Node 调用本机 Qwen Runtime。

`/api/ai/chat/stream` 会透明转发 SSE，不缓存或合并模型输出。Gateway 保持原有 `/api/ai/chat` 的非流式 JSON 行为不变。

## 配置

在部署前修改 `wrangler.jsonc` 中的公开变量：

- `AI_ORIGIN_URL` 在生产中为 `https://ai-origin.snnai.cn`。
- `ALLOWED_ORIGINS` 在生产中仅包含 `https://snnai.cn`。
- `MAX_CHAT_BODY_BYTES`：默认 65536
- 本账号的写入和读取限流分别使用命名空间 `878711` 和 `878712`。

通过 Cloudflare Dashboard 或 Wrangler Secret 保存下面两个 Secret，绝不提交它们：

```bash
wrangler secret put CF_ACCESS_CLIENT_ID
wrangler secret put CF_ACCESS_CLIENT_SECRET
```

Worker 会用这两个值作为 `CF-Access-Client-Id` 与 `CF-Access-Client-Secret` 请求头访问 AI Origin。

## Rate Limit

- 聊天与 Agent 写操作按客户端 IP 合计每 60 秒 10 次。
- 状态与 Agent 读取按客户端 IP 合计每 60 秒 60 次。上传分片另用独立计数，每 60 秒 60 次。

Rate Limit Binding 是 Cloudflare 原生能力；本地单元测试只 Mock Binding，不能替代 Cloudflare 平台的真实限流验证。Cloudflare 的 Rate Limiting API 是按 Cloudflare location 生效、最终一致的防护层，不应被当作精确计费系统。

## 本地测试

```powershell
npm run test:ai-gateway
```

## 生产回源与演练

`SNN AI Origin` 的 `Service Auth` 策略仅允许 `snn-ai-gateway-origin`。Tunnel 将 `^/api/(ai|agent)(/.*)?$` 转发到 AI11 的 `127.0.0.1:8877`。匿名访问私有状态接口应返回 403。

`workers.dev` 演练地址与公开路径使用同一个 Worker 版本。为单独演练候选版本，可用 Wrangler 上传版本并使用其版本预览 URL。凭据轮换后核对活动部署版本，再检查状态、SSE 和 Agent 会话。生产路由与回滚步骤见 [生产清单](../docs/production-checklist.md)。
