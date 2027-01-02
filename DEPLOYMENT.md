# 部署 ANOF-Web

请先部署 [README 指定版本的 ANOF](README.md#anof-web)，再按 [Web 构建说明](README.md#从源码构建) 生成 `dist/`。如果要把 Web 放在现有 ANOF 服务器上，请看[同机部署](#同机部署)；如果要用另一台服务器提供 Web，请看[分机部署](#分机部署)。两种方式都让浏览器通过同一个 HTTPS 地址访问页面和 API。以下以 nginx 为例。

## 同机部署

如果 README 所列版本的 ANOF 已部署在这台服务器上，可以让现有的 HTTPS 站点同时提供 Web 页面。开始前，按 [ANOF 的 nginx 配置说明](https://github.com/Juruoer/ANOF/blob/38c7534bb2d042be344751ae0dd6774ebe7f1337/deploy/README.md#配置-nginx) 配好 API 代理，确认站点域名与 `public_origin` 一致，且浏览器信任站点证书。

把**整个** `dist/` 复制到这台服务器，例如使首页位于 `/srv/anof-web/dist/index.html`，并允许 nginx 工作进程读取该目录。在 nginx 的 `http` 配置中加载发行版提供的 `mime.types`，使 JS 模块、CSS 等按正确类型返回。

将以下片段保存为 `/etc/nginx/snippets/anof-web-static.conf`，供 HTTPS 站点的 `server` 块引用。Web 使用 hash 路由，刷新子页面仍会加载首页；缺失的静态资源应返回 404。

```nginx
root /srv/anof-web/dist;
index index.html;
location / {
    try_files $uri $uri/ =404;
    add_header Content-Security-Policy "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' blob:; media-src 'self'; connect-src 'self'; worker-src 'self'; font-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'" always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;
    add_header Cache-Control no-store always;
    add_header Strict-Transport-Security "max-age=31536000" always;
}
```

示例与 API 站点一样启用 HSTS，使用前请确认域名和 HTTPS 证书可以持续维护。

在已经提供 API 的 HTTPS `server` 块中，将兜底的 `location / { return 404; }` **替换**为下面这一行。保留原有的 API 和健康检查代理、请求头白名单、传输限制与日志设置。

```nginx
include /etc/nginx/snippets/anof-web-static.conf;
```

访问站点根路径时 nginx 读取本机的静态文件；访问 `/api/` 时由原有规则转给本机服务。

## 分机部署

如果 README 所列版本的 ANOF 已部署在服务器 B，希望用另一台服务器 A 提供 Web，请将 `dist/` 部署在 A。用户访问 A，A 提供静态文件并将 API 请求转发给 B。

以下假设公开地址为 `https://drive.example.com`，A 的私网地址为 `10.0.0.10`，B 的私网地址为 `10.0.0.20`。将域名解析到 A，并先确认 A 能通过受控网络到达 B。以下地址、域名、证书和路径都要换成实际值。文件上传和下载也会经过 A。

### B：调整已有的 API 站点

在原 `server` 中用以下片段替换原来的监听、站点名和证书指令。其余 API 配置继续使用上游模板：Host 检查及转给本机服务的 Host 使用公开域名 `drive.example.com`，转发原始 Origin，兜底仍返回 404。B 的证书须覆盖 `api.internal.example.com`。防火墙只允许 A 连接这个监听端口。

```nginx
listen 10.0.0.20:443 ssl;
server_name drive.example.com api.internal.example.com;
ssl_certificate /etc/nginx/tls/backend-fullchain.pem;
ssl_certificate_key /etc/nginx/tls/backend-key.pem;

set_real_ip_from 10.0.0.10;
real_ip_header X-Real-IP;
```

这里需要 nginx 的 HTTP realip 模块。A 覆盖客户端传入的 `X-Real-IP`，B 只信任 A 的连接；B 原有代理规则便可用 `$remote_addr` 传递真实客户端地址，使访问限流能区分用户来源。若经过地址转换，可信地址应填 B 实际看到的专用入口地址。

### A：提供 Web 页面并转发 API

A 的静态文件目录、读取权限、`mime.types` 和 `anof-web-static.conf` 均按[同机部署](#同机部署)配置。在 A 的 nginx `http` 块中加载下面的站点配置。`backend-ca.pem` 需包含可验证 B 证书的 CA。A 用 B 的证书名称校验上游，同时向 B 保留浏览器使用的公开 Host 和 Origin。

```nginx
server {
    listen 443 ssl;
    server_name drive.example.com;
    if ($http_host != drive.example.com) { return 421; }
    ssl_certificate /etc/nginx/tls/public-fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/public-key.pem;

    access_log off;
    error_log /dev/null crit;
    client_max_body_size 8m;
    client_body_timeout 360s;
    send_timeout 360s;
    include /etc/nginx/snippets/anof-web-static.conf;

    location ~ ^/(api|health)(/|$) {
        proxy_pass https://10.0.0.20;
        proxy_ssl_server_name on;
        proxy_ssl_name api.internal.example.com;
        proxy_ssl_trusted_certificate /etc/nginx/tls/backend-ca.pem;
        proxy_ssl_verify on;
        proxy_ssl_verify_depth 3;

        proxy_http_version 1.1;
        proxy_set_header Host drive.example.com;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header User-Agent $http_user_agent;
        proxy_set_header Origin $http_origin;
        proxy_set_header Connection "";
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_cache off;
        proxy_next_upstream off;
        proxy_intercept_errors off;
        proxy_redirect off;
        proxy_connect_timeout 5s;
        proxy_read_timeout 360s;
        proxy_send_timeout 360s;
    }
}
```

A 的示例关闭请求日志，B 沿用 API 模板的脱敏日志。自定义配置时，避免记录 Cookie、授权头和含敏感参数的请求地址。两层代理都应保留流式转发、条件请求头、Range 和 Upload-Offset。不要自动重试写入或用静态错误页替换 API 的 409、429 和 503 响应，客户端需要读取错误码并核对上传进度。

## 服务器能力与登录来源

页面启动时会向同源的 `GET /api/v1/server/info` 发送不带 Cookie 的请求。请允许匿名访问该入口，保留 JSON 响应。若页面提示无法识别服务器能力，请先检查请求是否被重定向到登录页、被静态首页覆盖或转发到了其他版本的 API。

同机部署时检查直接连接 ANOF 的代理，分机部署时同时检查 A 和 B。沿用旧配置且使用请求头白名单时，补上 `proxy_set_header User-Agent $http_user_agent;`，让服务端识别浏览器和平台。连接 ANOF 的代理应使用 `proxy_set_header X-Forwarded-For $remote_addr;` 覆盖来访请求的转发头。分机时先按上文让 B 只信任来自 A 的真实地址信息。

## 分享链接与代理

分享链接使用公开站点根地址和 `#/shared/` 片段。浏览器从片段中读取令牌，代理只需要提供首页和原有的 `/api/` 转发。不要把令牌改写到路径或查询参数中。更换公开域名后，已发出的完整链接仍指向原站点。

同机和分机部署都要允许未登录的访客加载首页和访问 `/api/v1/shared/`。若站点外层还要求统一登录，未通过该登录的访客将无法打开分享。请逐层检查以下设置。

- 保留原始 `Origin`、`X-ANOF-Request` 和 `Cookie`。转发上游的 `Set-Cookie`，保留分享 Cookie 的 `/api/v1/shared/<share_id>` 路径，避免不同链接相互影响。Web 使用 Cookie，若代理也供其他客户端使用，保留模板对 `X-ANOF-Share` 的转发。
- 保留访客文件的 HEAD、GET 和 Range 请求。保存副本时允许向 `/api/v1/shared/<share_id>/save` 发送 POST，同时转发账户与分享 Cookie。禁止缓存分享响应。让浏览器收到原始的 401、403、404 和 429 响应及错误正文，避免把密码提示改成登录跳转。
- 不记录请求正文、凭据或分享响应。静态站点保留 `Referrer-Policy: no-referrer`，避免加载第三方脚本。

## 文件预览与代理

同机部署时检查 API 代理，分机部署时同时检查 A 和 B。预览沿用同源 Cookie，媒体地址中不添加凭据。页面的 CSP 允许同源音视频和本地生成的图片对象地址。只在静态页面上设置这份策略，保留预览响应自身的 `Content-Security-Policy: sandbox` 限制和 `X-Content-Type-Options: nosniff`。

代理须转发 HEAD、GET 以及 `Range`、`If-Range`、`If-Match`、`If-None-Match`，原样返回 `ETag`、`Content-Range`、`Accept-Ranges`、`Content-Disposition` 和缓存控制头。关闭 API 缓存，不对预览正文压缩或转码。播放视频并拖动进度条时，可在浏览器网络面板检查分段请求是否收到 206 和匹配的字节范围。

限速时频繁跳转可能使多个 Range 请求重叠。保持 `proxy_buffering off`，检查每一层代理是否将浏览器断开传给上游，避免启用 `proxy_ignore_client_abort on`。预览 HEAD 成功只说明能读取文件信息，正文请求仍受下载并发限制。

发布新构建时一并部署 `assets/` 下的 Worker 和按需加载的语法模块。若页面能打开但代码没有高亮，请在网络面板检查脚本请求是否返回 JavaScript，排除旧缓存、缺失分块或回退到首页。预览 HEAD 返回 415 表示文件内容未通过格式识别，调整静态文件的扩展名映射无法解决。

## 检查配置

上传会按网络情况调整分块大小。请确保从浏览器到 API 的每层代理都允许至少 8 MiB 的 PATCH 请求体。若小文件能上传、大文件在提速后收到 413，请逐层检查请求体大小限制。

在每台改过配置的机器上运行 `sudo nginx -t`，通过后按该机器的服务管理方式重新加载 nginx。在浏览器打开公开域名，检查首页和静态资源能加载、`/health/ready` 返回就绪信息，再登录、上传一个小文件并下载核对。浏览器开发者工具中，页面和 API 应使用相同的 HTTPS 协议、主机和端口。

登录后打开“个人中心 → 登录与安全 → 登录管理”，检查当前登录的来源和平台。分机时若所有来源均显示为前置代理地址，请核对受信任的代理地址及转发头。

若要检查并发上传，可用并发上限为 2 的账户同时上传三个文件。暂停一个正在上传的文件，等当前分块得到确认后，检查等待项的已确认字节是否增长。

创建一个带访问密码的测试分享，在另一个未登录的浏览器窗口打开原始链接，检查密码提示、遮掩后的来源名称、刷新恢复、预览和文件下载。登录后选择一个子目录保存到个人空间，确认副本的层级和内容。撤销后再打开原始链接，确认无法重新访问。不要把完整的测试链接或访问密码放进诊断报告。

现有浏览器回归覆盖同机的私有 HTTPS 代理。分机示例应在实际两台主机上验证证书、代理来源和文件传输。
