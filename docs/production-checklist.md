# SNN Production Checklist

本清单只用于部署前检查，不会执行部署、DNS 修改或 Secret 上传。

## 当前生产 AI 链路

```text
浏览器 → snnai.cn → api.snnai.cn 的 SNN 路径 → snn-ai-gateway
       → Cloudflare Access → ai-origin.snnai.cn → Tunnel → AI11 127.0.0.1:8877 → AI Node
```

- `api.snnai.cn` 是共享域名。Gateway 管理 `/api/ai`、`/api/agent` 和 `/internal` 的根路径及子路径。`/v1`、Hermes、登录与 WebSocket 由原 Tunnel 转发给 `127.0.0.1:8787` 上的 Caddy。
- 私有 Tunnel 只将 SNN API 路径转发给 `127.0.0.1:8877`。Access 应用 `SNN AI Origin` 仅允许 Gateway 的专用服务令牌。

## Gateway 验收

- 每次发布应核对以下契约。
  - `GET /api/ai/status` 保留并透传 `capabilities.agent`、`capabilities.attachments`、`capabilities.agentReadiness` 与 `releaseId`（同时保留普通聊天 `thinking` / `webSearch` 字段）；
  - `/api/agent/*` 严格白名单路由代理（`catalog`、`sessions`、`runs` SSE 直通与取消传播、`files` 列表/上传/预览/直接编辑/下载/删除、`uploads` 分片上传）；
  - 请求和响应仅传递 SNN 会话归属 Cookie。Agent 跨源访问要求允许的 Origin 及 `Access-Control-Allow-Credentials: true`。读取、写入与上传分片使用各自的限流计数。
  - 拒绝未在白名单内的任意路径（包括 `/internal/agent/*` 与路径穿越），返回 404。
- 核对活动 Worker 版本包含 `CF_ACCESS_CLIENT_ID`、`CF_ACCESS_CLIENT_SECRET` 两个 Secret。私有 Origin 的匿名状态请求应返回 403，公开状态应返回 `online: true` 和 AI11 的 `releaseId`。
- 除小文件外，使用超过 4 MiB 的合成文件验收分片上传，并比较下载字节。单文件上限为 50 MiB。
- AI Node 默认绑定 `127.0.0.1`，通过 Tunnel 暴露 HTTPS，不直接暴露公网。
- Qwen/模型 API Key 只能保存在 AI Node 环境中。

## 配置

部署前在部署环境提供真实值：

```text
SNN_PUBLIC_ORIGIN=https://snnai.cn
AI_GATEWAY_URL=https://api.snnai.cn/api/ai
QWEN_UPSTREAM_API_KEY=<AI Node Secret，如需要>
```

## Agent BFF 生产配置

生产启用 Agent 浏览器功能时，AI Node 环境必须设置：

```text
SNN_AGENT_INTERNAL_ENABLED=true
SNN_AGENT_PUBLIC_ENABLED=true
SNN_AGENT_PUBLIC_COOKIE_SECURE=true
SNN_AI_ALLOWED_ORIGINS=https://snnai.cn
SNN_AGENT_PUBLIC_WORKSPACE_BASE=<server-owned directory>
SNN_AGENT_PUBLIC_OWNERSHIP_ROOT=<server-owned directory>
# 以及 Phase 2 所需的 DSH SDK/Runtime/Cordis 配置
```

验证清单：

- `SNN_AGENT_PUBLIC_COOKIE_SECURE=true`（生产必须，HTTPS 下使用 Secure cookie）
- `SNN_AI_ALLOWED_ORIGINS` 必须精确包含 `https://snnai.cn`，不得使用 `*`
- `SNN_AGENT_PUBLIC_WORKSPACE_BASE` 和 `SNN_AGENT_PUBLIC_OWNERSHIP_ROOT` 指向服务器专用目录
- Internal Agent listener (`SNN_AGENT_INTERNAL_HOST`) 仍然是 `127.0.0.1`
- Agent 关闭时：`/ai/` 正常对话不受影响，ModeSwitch 显示 "Agent · 不可用"

运行：

```bash
npm run preflight:production -- --strict
```

预检只读配置和构建产物，发现占位域名、localhost public endpoint、HTTP public URL、缺失绑定或前端凭据时退出失败，不会打印 Secret，也不会部署。

## 部署顺序

1. 准备并验证 Qwen Runtime 与 AI Node，确认只监听 `127.0.0.1`。
2. 核对公开 Tunnel 指向 Caddy 的 `8787`，私有 Tunnel 指向 AI Node 的 `8877`，然后检查 Access 与三个 Worker Routes。
3. 配置网站正式域名与 HTTPS。
4. 运行 `npm run verify` 与 production preflight。
5. 由维护者部署 Website。
6. 通过 `/`、`/ai/`、Gateway status 和一次人工 SSE 请求做 smoke。

## 缓存与 SSE

- Chat JSON 使用 `Cache-Control: no-store`。
- SSE 使用 `Cache-Control: no-cache, no-transform`，不得缓存或缓冲。
- Status 是实时状态，也不得长缓存。
- 静态 hash 资产可由 hosting 层设置长期缓存；HTML 不应设置 immutable 长缓存。

## 回滚

Gateway 版本回归时，优先切回含有效 Access 凭据的已验证 Worker 版本。需要恢复切换前的路径时，在 `snn-ai-gateway` 的 Domains & Routes 中移除 `api.snnai.cn/api/ai*`、`api.snnai.cn/api/agent*` 和 `api.snnai.cn/internal*` 三条 Worker Routes。原公开 Tunnel 会将请求交回 Caddy。同步更新 `cloudflare-ai-gateway/wrangler.jsonc` 的 `routes`，避免下次部署重新绑定。

回滚后复测 `/api/ai/status`、聊天 SSE、`/v1/models` 与登录跳转。私有域名的 Access 策略和 Tunnel 可继续保留。
