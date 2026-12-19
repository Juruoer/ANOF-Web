# 验证 Web 改动

Web 测试分为 Node 单元测试和真实浏览器测试。修改上传恢复逻辑时，先用组件测试检查状态、请求次数和失败处理，再通过私有 HTTPS 入口检查浏览器中的文件选择、Worker、IndexedDB 和 Cookie。两层测试回答的问题不同；模拟 fetch 通过不能代替浏览器实际下载。

工具与源码准备见[Web 构建说明](README.md#从源码构建)，页面操作见 [README](README.md)，实现约束见 [DESIGN](DESIGN.md)。以下命令均从 ANOF-Web 根目录执行。已有依赖应与 package-lock 和 toolchain-lock 一致；本页不另设安装版本或自动下载后端。

## 类型、构建与单元测试

准备好锁定的 Node/npm 和 npm 依赖后执行：

```sh
./scripts/npm.sh run tools:check
./scripts/npm.sh run build
./scripts/npm.sh run test:unit
```

`tools:check` 核对运行工具、包版本、许可和锁记录；`build` 先运行包含 Vue 模板的 vue-tsc 类型检查，再生成浏览器测试使用的 `dist/`。单独检查类型可以用 `./scripts/npm.sh run typecheck`。

[package.json](package.json) 的 `test:unit` 使用 Node 自带测试运行器，选择 `tests/unit/*.test.mjs`，并发数为 1、单测试期限为 30 秒。静态边界测试另设十秒期限，并启动真实的本地 Vite HTTP 服务，因此执行环境需要允许监听回环端口。`support.mjs` 是数据与响应辅助文件，不是单独测试入口。

| 文件 | 检查内容 |
| --- | --- |
| [api.test.mjs](tests/unit/api.test.mjs) | 十进制数与 ETag、响应解码和字节上限、同源请求、准入、期限及未知结果分类 |
| [identity.test.mjs](tests/unit/identity.test.mjs) | 登录错误码与状态码匹配、身份引导、秘密不入状态、迟到响应、登出门控、改密与资料冲突 |
| [deletion-batch.test.mjs](tests/unit/deletion-batch.test.mjs)、[deletion-tasks.test.mjs](tests/unit/deletion-tasks.test.mjs) | 注销身份转换、逐项回执、按原 ID 核对、状态筛选、游标失效和迟到读取 |
| [drive.test.mjs](tests/unit/drive.test.mjs) | 文件与回收站解码、权限、分页、目录复制及未知结果核对、发布后节流刷新和视图切换 |
| [admin.test.mjs](tests/unit/admin.test.mjs) | 管理员范围、额度和存储统计、邀请码寿命、回看和单项及批量删除的响应校验、条件更新及身份销毁 |
| [policies.test.mjs](tests/unit/policies.test.mjs) | 方向和账户绑定、有效并发、默认速率与显式零值、登记计数、资源分组部分成功和冲突核对 |
| [transfer.test.mjs](tests/unit/transfer.test.mjs) | Upload/HEAD 绑定、并发与登记退避、队尾让位、优先核验失败、分块确认后暂停和补位、恢复并发后唤醒队列、摘要复用、分块升降档、记录故障、未知结果、恢复及终态本地时间 |
| [browse.test.mjs](tests/unit/browse.test.mjs) | 不透明游标、短页仍有下一页、排序字段白名单、按服务器时间判断邀请状态 |
| [presentation.test.mjs](tests/unit/presentation.test.mjs) | 密码字符与长度边界、注册错误汇总、精确容量、通知合并及菜单执行时的准入 |
| [static-boundary.test.mjs](tests/unit/static-boundary.test.mjs) | Vite 的 API/health 拒绝、Host/CORS 和源码文件隔离 |
| [test-reporting.test.mjs](tests/unit/test-reporting.test.mjs) | 错误脱敏后保留失败与位置，不残留凭据文本 |

这里的 fake API、记录存储和 Worker 用于精确控制失败时机与计数。真实 SHA-256、IDB 结构和跨标签页竞争仍需下一层验证。

受控时钟分别验证 Worker 连续 30 秒无进度和总时长 6 小时的限制、普通请求 15 秒的期限，以及摘要完成后续传核对共用的 10 秒期限。批量删除邀请超时后只刷新列表，断言没有自动重发。上传单测覆盖目标分块上下限、升降档阈值、切换到后台、限速裁短、非整块偏移恢复和不同任务独立计时。

## 准备隔离浏览器环境

浏览器验收使用外部 [ANOF v0.2.5](https://github.com/Juruoer/ANOF/tree/177672b5e395b8a9c471942e32474ae27e0e064e) 可执行文件、nginx、OpenSSL、NSS certutil、Python 3 以及锁定的 Chromium Headless Shell、Firefox 和 Linux 运行库。夹具每次初始化独立测试实例，并核对实例及数据库格式均为 11，页面始终从同一 HTTPS 地址读取本次构建的 dist 和 API。请为夹具提供可执行文件路径，避免使用已有用户实例。

需要下载测试浏览器时，先安排缓存和解压空间，再明确执行下面的安装命令；正常 Web 构建不会触发它：

```sh
./scripts/npm.sh run browsers:install
./scripts/npm.sh run browsers:check
```

`browsers:check` 只验证浏览器版本、启动和基础 JavaScript 能力，不访问产品端点。版本、下载来源和已记录的 Ubuntu 运行库校验值见 [toolchain-lock.json](toolchain-lock.json)。私有 `.tools/browser-libs` 存在时，browser-node 脚本仅为本次进程选择其中的库，不修改系统加载路径。已有系统运行库也可使用。

浏览器缓存默认在 `.tools/browsers`，npm 缓存默认在 `.tools/npm-cache`；已有的 `PLAYWRIGHT_BROWSERS_PATH` 和 `npm_config_cache` 会保留。Node/npm 选择规则统一见[Web 构建说明](README.md#从源码构建)，不要为测试额外引入 Windows 工具或依赖下载器。

## 执行真实浏览器测试

先将示例中的占位路径替换为本机已有可执行文件的绝对路径，确认 OpenSSL 的实际位置，然后执行：

```sh
export ANOF_TEST_ANOF=/absolute/path/to/anof
export ANOF_TEST_NGINX=/absolute/path/to/nginx
export ANOF_TEST_OPENSSL=/usr/bin/openssl
export ANOF_TEST_CERTUTIL=/absolute/path/to/certutil
./scripts/npm.sh run build
./scripts/npm.sh run test:e2e
```

[playwright.config.mjs](tests/e2e/playwright.config.mjs) 从 `tests/e2e` 发现 `*.spec.mjs`，使用一个 worker，先 Chromium 后 Firefox，零重试；Firefox project 依赖 Chromium。普通用例期限为 60 秒，传输用例为 120 秒，全局期限由配置文件根据测试源文件中的顶层用例声明估算。首次失败停止后续执行，未执行的项目不能算通过。

只盘点注册项、不启动产品夹具时，可以运行：

```sh
./scripts/npm.sh run test:e2e -- --list --reporter=list
```

定向诊断可以使用 Playwright 的 `--project` 和 `--grep`。选择 Firefox 默认还会执行它的 Chromium 依赖；只有明确做独立诊断时才加 `--no-deps`，这类执行不构成双引擎完整结果。

### 夹具怎样启动和退出

[fixture.mjs](tests/e2e/fixture.mjs) 启动 [server.py](tests/e2e/server.py)，后者建立私有临时实例、CA 和 nginx HTTPS 入口，静态资源来自已有 `dist/`。每个浏览器上下文使用独立 profile；信任只导入该测试上下文所用的 NSS 库。测试保持 TLS 校验，也检查不信任 CA 的浏览器无法访问同一入口，不向系统或登录用户证书库安装 CA。

页面通过真实 API 操作后端。测试结束时关闭上下文，通知 Python 停止私有进程，检查日志并清理本次临时实例、证书和 profile。启动、浏览器操作与退出都有期限；不启动系统服务，不借用生产实例，不清理共享构建目录。

[admission.spec.mjs](tests/e2e/admission.spec.mjs) 通过 Playwright 夹具选项改变单个测试实例。设置 `admissionLimit: 'user'` 将每个账户的活动上限设为 2，设为 `'instance'` 将实例活动上限设为 1。`uploadRate: 8` 将默认账户上传速率设为 8 KiB/s。测试通过读取容量或确认偏移验证实际效果。

夹具限流保持开启，需要连续认证的场景按服务端节奏安排；数据库结构场景复用已验证的测试会话，同时用隔离 profile 分离本地数据库。不能通过关限流、加重试或放宽用例期限来隐藏失败。

### 各类浏览器证据

| 文件 | 浏览器边界 |
| --- | --- |
| [account.spec.mjs](tests/e2e/account.spec.mjs) | 私有 CA、实际 Cookie、登录注册改密登出、身份冲突、未知登出与生命周期门控、未变身份下的草稿/焦点保留和临时失败准入 |
| [admin.spec.mjs](tests/e2e/admin.spec.mjs) | 账户资料、资源管理与用户默认速率、禁用账户的正确密码和错误密码提示、管理员单人及批量注销、验密拒绝、受理响应丢失后的核对、任务列表及批量撤邀；邀请创建、查看和删除、停用账户的会话失效、管理额度、私有数据隔离、分页、秘密清理与普通表单草稿保留 |
| [desktop.spec.mjs](tests/e2e/desktop.spec.mjs) | Vue 桌面布局、注册错误汇总、密码确认、当前页三态选择、祖先路径、部分批量失败、容量与 CSP、同页复用摘要续传、删除终态记录、批量恢复和清除、祖先改名后的原路径恢复；保存不含秘密的界面截图 |
| [admission.spec.mjs](tests/e2e/admission.spec.mjs) | 账户与实例登记限额、分次追加 18 个文件、刷新丢弃待登记项、限速暂停与并发补位、优先按钮、进度条对齐和队列顺序 |
| [refinement.spec.mjs](tests/e2e/refinement.spec.mjs) | 一次选择 18 个文件并核对面板与历史、单并发下的优先调度、批量暂停和继续、取消遇到发布完成、用户批量禁用 |
| [drive.spec.mjs](tests/e2e/drive.spec.mjs) | 跨空间目录复制、空目录、上传后当前目录与祖先刷新、无关分支隔离、跨标签搜索刷新、回收站、分页、双用户权限、未知写入及身份复验后的目录表单保留 |
| [security.spec.mjs](tests/e2e/security.spec.mjs) | Strict Cookie 跨站导航、表单/空 Origin 拒绝、CSP、撤销/到期与未标记写入 |
| [transfer.spec.mjs](tests/e2e/transfer.spec.mjs) | 本人注销后两份会话失效及上传停止、真实 Worker 上传和原生下载、实例预算不足和回收站文件下载提示、响应丢失恢复、READY 决策、跨标签锁、IDB 容量/结构/损坏、暂停取消、身份失效与本地时钟、跨 SPA 上传面板与登出确认 |

账户用例通过“修改显示名称”对话框提交，覆盖资料版本冲突、写入响应丢失及身份复验期间的草稿和焦点。邀请创建用例在 HTTPS 下点击“复制并关闭”；Chromium 为测试来源授权后读回剪贴板并比对内容。复制失败用例受控拒绝剪贴板写入，检查提示、可手动复制的输入框和右上角关闭操作。注销任务用例也检查表格的左右边界位于对话框内。

邀请管理用例会在撤销后再次查看原码，模拟丢失删除回执，再由用户明确重试。批量删除同时选择有效和已撤销的记录，检查逐项结果。外部删除使用同一管理员的两个独立会话，其中一个删除邀请，另一个在旧列表中查看时应收到记录不存在提示并刷新。

注销任务列表先读取真实集合，再用受控响应显示短暂的清理阶段与受阻原因。管理员批量注销的失联用例在浏览器收到真实受理回执后丢弃响应。其他用例也在 fetch 边界模拟响应丢失；Worker 背压、存储写失败、缺 Web Locks、浏览器 Date 偏移都由测试明确注入。它们验证指定失败路径，不覆盖所有网络或磁盘故障。

visibility/pageshow 的受控事件验证自动身份复验及未知登出门控，不代表真实桌面标签切换或实际 BFCache 命中。Cookie 到期同样通过测试驱动控制，不等待真实七天。应保留这些区别，不能把 HTTP 探针或事件注入改写为用户环境实测。

限速暂停用例使用真实 PATCH，不拦截正文。两个名额占满时暂停其中一项，检查服务器确认了该分块、第三个文件也收到了 204、三个文件的持久偏移均已前进。另有用例在发送前拦住 PATCH，检查名额不会提前释放、最后一个分块暂停后不会自动发布、继续时无需重传已确认字节。

优先上传用例有意延迟核验读取，检查面板立即置顶并移除优先按钮。随后放行队尾分块，为优先项的首次 PATCH 注入一次 429，再检查偏移核对、继续上传和原任务补位。该 429 为受控响应。实例登记满额用例中的 429 来自真实服务器，验证的是创建请求。

上传面板用例在真实 Worker 和 HTTPS 请求之间设置受控 PATCH 闸门，验证文件/账户导航、收起、关闭、键盘展开、取消登出确认均不暂停工作，并保存面板截图。beforeunload 的受控事件只验证提示条件，不代表真实桌面关闭、最后标签检测或浏览器必定提示。

实际下载只在隔离传输上下文开启。测试激活原生链接，由外部运行器读取保存的小文件，核对长度、摘要和文件名；HTML 内容还检查附件不执行。HEAD、Range、If-Range 和条件请求属于另外的 HTTPS 协议探针，不能取代实际下载证据。私有身份或旧 Cookie 被拒绝也不能记成下载成功。

## 失败诊断与资源

[safe-reporter.mjs](tests/e2e/safe-reporter.mjs) 保存 `test-results/e2e/summary.json`，包含项目、用例、状态与重试次数。错误先经 [sanitize-errors.mjs](tests/e2e/sanitize-errors.mjs) 去掉可能含密码或邀请码的原始文本，保留失败类别和源码位置。登录夹具还记录固定的身份引导/登录 HTTP 状态码。默认关闭自动截图、trace 和视频，错误报告也不输出原始调用日志或页面内容。桌面和传输用例另行显式保存指定界面截图；脱敏不改变失败状态。

夹具会检查后端、代理日志是否出现本轮密码、邀请码和观察到的会话秘密。排查时也不要将 Cookie、表单值或请求正文直接写入报告。完整执行以前应保留所需的旧失败摘要，后续执行会覆盖默认摘要文件；单次通过并不能解释此前的偶发失败。

测试使用 Linux 私有临时目录，普通传输为 KiB/MiB 级，1 TiB 边界用合成数值验证。包括缓存、日志和副本在内，每个生成文件逻辑大小不超过 2 GiB，累计生成量低于 50 GiB，普通夹具目标低于 1 GiB；这些是测试资源约束，不是产品文件容量。小文件和 headless 测试不建立大文件吞吐、物理掉电、目标主机服务或干净远程环境验收。

桌面用例使用 1440×900 视窗，截图保存在对应的 Playwright 输出目录。可设置 `ANOF_TEST_FONT=/absolute/path/to/local-cjk-font.otf`，将本机已有且不超过 32 MiB 的字体复制到每个测试浏览器的私有 HOME，便于检查中文排版。夹具不会下载字体、修改系统字体或将字体加入产品产物。未提供中文字体时，Linux 截图可能显示缺字框，不能据此评价中文排版。

行操作用例分别通过主按钮和下拉菜单激活操作，检查弹出菜单项在视窗内且能被点击。账户用例在身份复验期间检查草稿、焦点和提交准入。上传恢复用例在操作丢失响应后检查请求次数。

### 上传续传与分块

暂停后分别刷新页面、关闭页面后重新登录，再从上传历史重选文件。用例在校验期间尝试关闭对话框，延迟 HEAD 结果触发超时，保留选择后重试。在首个续传 PATCH 发出前拦住请求，确认对话框已经关闭，再放行迟到的旧结果和新上传，下载并比对最终文件。

[摘要计数辅助函数](tests/e2e/actions.mjs) 统计发给 Worker 的 `start` 消息。同一文件暂停后继续、优先上传和超时重试应复用完整摘要。重选同名同大小的不同文件时应重新计算并拒绝不匹配的内容。

自适应分块用例缩放页面单调时钟，稳定触发快速确认。通过真实 HTTPS 发送 6 MiB 加 17 字节的文件，检查分块依次为 1、1、2、2 MiB 和 17 字节，核对连续偏移并下载比对摘要。此用例只验证行为。测量吞吐时应使用真实时钟，在独立测试代理上限制共享上行和双向延迟，按首块开始到最后一块确认落盘的时间计算吞吐，另外记录分块确认 P95 和暂停让位耗时。
