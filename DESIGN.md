# 请求、身份与传输设计

Web 是同源浏览器客户端。它把用户的操作转成 HTTP 请求，验证返回的数据，再更新当前身份下的视图；权限、额度和文件发布由服务器决定。本文面向修改客户端的人，使用流程见 [README](README.md)，验证入口见 [TESTING](TESTING.md)。

一次上传可以说明各层如何配合：传输视图收集目标和 File，TransferStore 先核对身份、取得记录锁，再让 Worker 计算摘要。记录库保存创建责任后，TransferApi 才发送请求。服务器确认的偏移更新到本地记录，视图显示进度；如果响应丢失，编排停止写入并查询，交还用户决定下一步。

## 从视图到共享请求

[入口](src/main.ts) 挂载 Vue 根组件。[应用会话](src/composables/useAppSession.ts) 持有 ApiClient 和 IdentityStore，[工作区](src/layout/Workspace.vue) 按已核实的身份和 hash 路由显示页面。各业务目录中的 `protocol.ts` 解码数据，`api.ts` 组合端点调用，`store.ts` 持有业务状态。[目录选择组件](src/components/drive/DestinationPicker.vue) 通过[目录读取逻辑](src/drive/picker.ts)验证祖先链，与文件页共用路径面包屑。读取新目标时先撤销旧选择，逐级检查空间、目录类型、根目录身份和循环，最多读取 128 个祖先。

所有适配器共享 [ApiClient](src/api/client.ts) 的六个在途请求名额和一个写入名额，不能为上传另建无限请求池。准入失败立即返回 busy；请求在 finally 中释放名额。`waitForMutation` 最多等待五秒，用于本地传输取消后让登出、改密取得写槽。这个等待只覆盖浏览器请求退出，不证明服务端工作已停止。

请求只允许 `/api/v1/` 同源相对路径，使用浏览器 Cookie，禁止重定向，不自动重试。非 GET/HEAD 请求带 `X-ANOF-Request: 1`；Origin 由浏览器生成，代码不设置 Authorization。`referrerPolicy: same-origin` 避免某些浏览器发送空 Origin。会话 Cookie 的 HttpOnly 属性意味着 JavaScript 无法读出或自行清除它。

JSON 请求最多 64 KiB。批量回执最多 64 KiB，注销任务列表最多 128 KiB，其他 JSON 响应最多 512 KiB。读取响应时按实际字节限制容量，并检查声明长度、JSON 媒体类型和 UTF-8；不能只信 Content-Length。解码器校验 ID、实例绑定、状态、修订和字段范围。字节数及修订使用规范十进制字符串和 BigInt，条件写入保留服务器强 ETag 自身的双引号，有版本条件的单项操作通过 `If-Match` 请求头传递。批量操作节点、回收站条目或用户时，在每个目标上携带 `if_match`；批量撤销邀请只传各项的 `invite_id`。

默认请求期限为 45 秒，也包含读取响应正文。HEAD 是只读请求，失败响应可能无正文，只按状态报告，不能捏造 JSON 错误码。写入发生网络错误、5xx、未知提交或无法解码的成功响应时保留“结果未知”；业务拒绝与未知结果分开处理。412 后刷新当前资料，需要用户重新决定；读回匹配值不等于确认前次写入成功。

Vue 模板通过文本插值展示名称、错误和进度。不能把服务器内容插入 HTML，也不能把密码、邀请码或会话凭据放进 URL、持久状态或诊断。

## 页面入口与刷新

[App.vue](src/App.vue) 将顶栏、侧栏、工作区与跨路由的上传面板组合起来。[路由表](src/router.ts) 精确匹配 hash；例如 `#/public/files` 打开公共空间，`#/public` 和 `#/admin` 均显示页面不存在。登录表单成功后转到 `#/private/files`，退出账户转到 `#/login`。工作区按下表挂载页面。

| 模块 | 页面和路由 |
| --- | --- |
| `auth/views` | 登录、注册，对应 `#/login`、`#/register` |
| `drive/views` | FilesView 和 TrashView 分别用于文件和回收站。个人与公共路由分别以 `#/private/` 和 `#/public/` 开头，以 `files` 或 `trash` 结尾 |
| `transfer/views` | 上传历史 `#/transfers`、上传文件 `#/upload` |
| `setting/views` | 账户资料 `#/account`、修改密码 `#/password`、容量使用 `#/capacity` |
| `setting/views/admin` | 用户、邀请和空间管理，对应 `#/admin/users`、`#/admin/invites`、`#/admin/space`。AdminView 管理共享状态、页面刷新、操作确认和配额弹窗。UsersView 负责用户操作及注销任务查询，InvitesView 管理邀请创建与邀请码展示，SpaceView 负责存储预算编辑 |

侧栏发出刷新事件，App 交给工作区刷新当前页面。文件页重新读取当前目录或查询，管理页重读当前管理资料；刷新期间保留应用会话和上传服务。工作区在原生事件捕获阶段检查身份准入。弹出菜单可挂在工作区以外，因此行命令执行时也检查当前身份，请求层再验证一次。

[DataTable](src/components/DataTable.vue) 接收页面提供的列、行操作、排序与翻页回调。它负责当前页选择、长文本提示和右下角分页；页面保存查询和游标。目录、搜索、回收站、用户、邀请、上传历史六类列表均按服务器排序。查询条件变化后回到首页，仅凭 `next_cursor` 判断还有下一页。文件、回收站、用户和邀请的多选写入只提交一次。客户端按原 ID 和顺序校验每项回执，保留跳过原因，并对未知目标只读核对；上传历史的批量命令依据当前页可操作的本页任务。

[Dialog](src/components/Dialog.vue) 封装 ElDialog，页脚确认按钮提交关联表单。业务组件提供校验和实际操作，忙碌时可禁止重复确认或关闭。上传对话框允许点击遮罩放弃本次选择。[通知](src/components/notifications.ts) 位于顶栏下方，最多同时展示三条。上传结果按类别在 500 毫秒内合并，身份切换会清空待发通知。[容量格式化](src/components/quantity.ts) 使用 BigInt 选择二进制单位并截断至两位小数，零额度单独处理。布局和页面样式随组件维护，共用规则在 `src/assets/styles/main.css`，颜色变量在同目录的 `colors.css`。

## 身份变化与视图寿命

[IdentityStore](src/auth/store.ts) 只有在 GET me 验证完成后才绑定 origin、instance_id 和 user_id。登录响应不替代这次身份核对，注册也不复用提交的密码自动登录。普通业务 401 使本地身份失效。

IdentityStore 分开保存最后确认的身份和 verification（pending/verified/failed）。复验开始时不清空身份快照，而是取消旧读取、关闭请求准入；只有 authenticated 且 verified 才允许普通受保护请求。身份查询与受控登录、注册、登出、改密有各自入口，不能借复验状态绕过认证。重复自动事件合并为当前一次核对；若 pagehide 已作废在途核对，页面恢复合并一个后续读取。临时失败保持门控并提供显式重核入口。

工作区通过身份 epoch 与路由识别视图，身份未变时不拆装 DOM，保留草稿、焦点和文件选择。复验期间拦截提交与动作激活，请求层再次检查准入；保留快照不代表身份已获授权。确认 401、禁用、绑定或角色改变以及主动身份清除时递增 epoch，清空密码输入并销毁旧视图。离开表单同样清空密码，不持久化草稿。账户资料的只读事实可更新，未提交输入不被覆盖。

ApiClient 的请求代次检查同时覆盖读写：复验前发出的旧读取不能回填；旧写入的晚到响应按结果未知处理，不自动重放。业务 store 仍拒绝身份销毁后的结果与后续核对。

`visibilitychange` 回到可见状态及持久 `pageshow` 会自动复验正常登录身份，`pagehide` 暂停本地工作并将身份置为待核实，保留页面草稿。但登出后自动恢复门控关闭：即使 DELETE 未获确认、Cookie 仍有效，也不会因这些自动事件恢复视图或重发 DELETE。用户主动核对或登录成功才重新开放门控。完整 reload 建立新的 store，仍会重新引导身份。

登出和改密先停止受保护视图中的工作，再有限等待写槽退出。取消本地请求不是服务端回滚；身份恢复也不会自动重启上传。

邀请创建成功后，AdminStore 用内存保存邀请码并启动两分钟计时器。InvitesView 在用户点击展示按钮时取出明文。剪贴板写入成功或用户关闭对话框时清除明文；写入失败时保留只读输入框供手动复制。超时或页面隐藏会清除未领取和已展示的明文，打开对话框不会延长期限。复制回调按邀请 ID 核对，避免迟到的结果关闭之后创建的邀请。

本人注销使用当前用户资料的强 ETag 和本人密码。受理后沿用身份失效清理路径并转到登录页。管理员单项代办使用目标资料的强 ETag，批量代办仅提交一次管理员密码。注销任务按原用户 ID 核对；列表按受理时间降序、同一时间按 ID 升序分页。弹窗一次查询一种未完成状态，切换筛选或关闭会取消旧读取，续页游标失效时只回到首页一次。

## 上传如何推进

[TransferSession](src/transfer/session.ts) 由应用持有，按 origin/instance/user 绑定 TransferStore；上传历史页面订阅和展示服务状态，销毁视图不再销毁 store。站内路由切换只销毁视图监听器和读取，不暂停工作。身份复验仍暂停本地工作，需用户明确继续，不自动恢复。确认身份清除时应用销毁传输工作并清空 File 队列。[悬浮面板](src/transfer/components/TransferPanel.vue) 独立于路由挂载，订阅同一 store；收起和关闭不修改队列、不发取消请求。待传和同页保留文件合计最多 16 个，终态释放 File 引用；面板保留最多 32 条元数据。逐项确认偏移用 BigInt 计算进度，只有服务器发布成功才计入成功数。移除面板终态项不修改持久恢复记录或服务器历史。

登出始终要求确认；活动操作或待传队列触发尽力而为的 beforeunload 提示；取消登出确认不改变身份或调度。pagehide 仍暂停并使身份待复验。完整重载不恢复内存队列，必须通过持久记录、重新选文件及完整哈希恢复。面板取消复用服务器核对与 Web Lock 流程，只在当前本地操作退出后准入；暂停不等于服务器取消。

[TransferStore](src/transfer/store.ts) 保留最多 16 个排队 File 引用，一次处理一个文件。文件先经过完整摘要与服务器接纳；前一项等待目标决策时，其他已接纳的任务可继续调度。`start`、`resume`、检查和取消等入口在执行前通过当前 GET me 验证身份。

### 预哈希与创建责任

[hashFile](src/transfer/hash.ts) 创建一个模块 Worker，[Worker](src/workers/sha256.ts) 使用本地 hash-wasm 的增量 SHA-256。每次只读取一个至多 1 MiB 的 `file.slice`；发出进度后等主线程确认才读取下一块。这种背压限制未确认的块和消息，不代表浏览器进程 RSS 上限。每块等待 30 秒、整次最多六小时；错误、超时或取消会移除监听、结束 Promise 并 terminate Worker。

编排先生成随机 client_upload_id，完成预哈希后将它与摘要、目标一起保存为创建责任。首次 create POST 之前必须已有持久记录，发送前标成 UNCERTAIN 并从可自动创建的队列移出。零字节文件使用空内容摘要，不发送 PATCH。未知创建通过原 client_upload_id 查询并验证绑定，即使未找到也不换 ID、不自动重发 POST。

本页活动窗口为 8 项。取得服务器上传编号后才在面板显示等待项并通知历史页刷新，腾出名额后再接纳批次中的其余文件。明确拒绝释放本地占位，创建结果未知保留持久核对线索。活动传输期间的新选择在分块边界准备，不等待当前文件发布完成。准备、发送和操作命令共享写入准入，负载始终单文件串行。

暂停当前任务要等待请求退出再补位；优先上传在验证所选文件和权威偏移后才中断当前任务。用户暂停与优先操作造成的等待分别记录，前者不自动恢复。批量命令冻结调度，逐项使用现有操作，未知结果不会当成成功。取消后隐藏失败保留 CANCELLED，不能重新取消或误报隐藏成功。

### 分块与发布

[TransferApi](src/transfer/api.ts) 使用已知长度的 Blob slice，PATCH 媒体类型为 `application/offset+octet-stream`，带 Upload-Offset。默认每块 1 MiB，不能超过服务器公布值或 8 MiB；不走 JSON、multipart 或请求流，不手工设置浏览器禁止的 Content-Length。PATCH 期限为 375 秒，为服务器 body 300 秒、response 60 秒留余量；控制与查询请求为 45 秒。

只有 PATCH 204 确认的偏移恰等于块起点加块长度才前进。File 长度和偏移先经 1 TiB 上限及安全整数检查，再转换为 slice 需要的 Number。哈希和已发送字节都不能作为服务器已持久接收的依据。

| 服务器状态 | 编排行为 |
| --- | --- |
| CREATING | 已接受创建，等待查询结果，不重复创建 |
| OPEN | 从核对后的偏移串行 PATCH，完整接收后发起 complete |
| VERIFYING、COMMITTING | 查询验证或发布进度，不重复 complete |
| READY 且无错误 | 作为发布过程中的过渡状态继续只读查询 |
| READY 且有错误 | 等待用户选择同空间目录和名称后再次完成，不自动覆盖或改名 |
| COMPLETED | 验证结果节点并显示发布确认；result_deleted_at 非空则显示已删除的历史结果，不重建 |
| CANCELLED、EXPIRED、FAILED | 展示终止状态，不把它变成新上传 |

等待状态最多查询 20 次、总窗口 60 秒，单次读取也受剩余窗口约束；窗口结束后由用户稍后检查。202 表示已接纳，不能显示发布完成。协议层还验证不可变绑定、摘要、终态时间及结果字段之间的一致性。

### 恢复和停止

同页恢复可以使用服务持有的 File；完整重载或身份清除后必须重选。两种情况都完整重算长度和摘要。随后 GET 返回的上传和 HEAD 的长度、状态、偏移、有效期必须一致；本地 confirmed_offset 只是线索。任何不一致都停止，不猜测服务器位置。404、过期或失败不自动替换成新上传。

未知 PATCH、complete、cancel 后先停止写入，尝试读取服务器状态并保存线索；没有自动写入重放。暂停中止本地等待，离开视图清除视图监听器；排队的 File 由身份绑定的应用服务持有，身份清除时才清空。停止本地 Worker、释放锁之后，服务器仍可能清理已发请求或执行已接纳的验证任务，不能根据 AbortController 推断回滚。

本地记录删除与服务器 DELETE 是不同操作，前者不释放远端预留。服务器取消 204 确认逻辑取消，不确认物理清理完成；已经终态的记录只核对保存，不再次取消。上传历史仍可显示其他设备的活动任务。缺少本地责任记录或任务由其他页面持有时，行内活动操作禁用，并提示回原设备或页面处理。

## 本地记录与标签页互斥

[Records](src/transfer/records.ts) 使用 IndexedDB `anof-transfers`，数据库和 record_version 都为 1。records store 必须以 `[origin, instance_id, user_id, client_upload_id]` 为复合 keyPath，且 autoIncrement=false。每次事务先验证结构，再用游标校验记录和主键；缺 store、版本或结构不支持、内容损坏都拒绝操作并保留现场，不静默重建。

记录只含以下字段，不保存 File 字节、句柄、磁盘路径、密码或凭据：

| 字段 | 用途 |
| --- | --- |
| record_version | 记录解码版本 |
| origin、instance_id、user_id、client_upload_id | 身份与本地创建责任的复合键 |
| upload_id | 已核对的服务器上传 ID，创建未确认前可以为空 |
| space_id、parent_id、name | 目标位置和名称 |
| size、sha256、confirmed_offset | 原文件校验与恢复线索 |
| state | 本地 INITIAL/UNCERTAIN 或服务器状态 |
| created_at、updated_at | 浏览器本地记录时间，终态清理使用固定的 updated_at |

单条编码最多 4 KiB，全库最多 64 条、256 KiB。读取遇到第 65 条就拒绝；所有记录校验、过期清理、容量检查和变更在同一个 readwrite 事务完成，防止两个标签页以过期内存计数同时占据最后一个位置。数据库打开和事务各有十秒期限。

created_at/updated_at 不与服务器 terminal_at 比较。活动记录更新取当前本地时间与已有 updated_at 的较大值，容忍回拨；首次确认终态后固定更新时间，后续核对不续期。访问库时清理已达到七天保留期限的终态，活动及未知记录不自动淘汰。浏览器墙钟跳变会影响清理时机，不能把这个策略当作独立于时钟的后台定时服务。

初次保存失败就不创建远端上传；后续保存失败停止继续写入，保留可核对的远端结果，不自动另建。UI 刷新本地记录时，如果内容没有变化就保留原表单节点，避免晚到刷新清掉用户刚重选的文件。

[withRecordLock](src/transfer/locks.ts) 用 origin/instance/user/client_upload_id 标识 Web Lock，在恢复、哈希、写入、核对及本地工作退出期间持有。`ifAvailable` 使冲突立即返回，不排队接管，也不以时间戳锁代替。不支持该 API 时禁用上传写入和恢复。

## 原生下载与静态资产

文件下载使用同源节点 ID 的 anchor，由浏览器携带 Cookie，服务器执行内容授权并返回 attachment/filename*。客户端没有 fetch-to-Blob、JavaScript 下载流、凭据 URL 或本地文件系统下载器。元数据可见不替代内容端点授权，点击链接不等于收到内容。

Vite 将 Worker 和 hash-wasm 的 WASM 随本地资产打包，并复制 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。静态页面及 Worker 的 CSP 需要 `script-src 'self' 'wasm-unsafe-eval'` 和允许同源 Worker；不需要 JavaScript unsafe-eval、内联脚本例外或 CDN。静态资源与 API 的 nginx 配置见[部署说明](DEPLOYMENT.md)。

[vite.config.mjs](vite.config.mjs) 的 dev/preview 服务拒绝 API 和 health 路径，避免静态 HTML 吞掉后端错误。开发服务还限制 Host、跨源访问和可服务文件范围；它不承担生产 HTTPS 或后端代理职责。

## 历史、恢复目标与时间

上传解码要求首次目标、最后确认目标、隐藏时间和目标可用路径同时存在。创建责任使用 `original_parent_id/original_name`，重新上传使用最后确认的 `parent_id/name` 和新的创建键。不可用目标必须让用户重新选择。历史隐藏只接受终态；取消与完成竞争时，COMPLETED 不能被解释为取消成功。未知隐藏先 GET 核对，不自动重放 PUT。

回收站保留删除时路径分段，单项恢复发送空对象并携带原样 ETag。批量恢复向 `/api/v1/trash/batch/restore` 提交各项的 `trash_id` 和 `if_match`，按项读取回执。对于每个恢复目标，祖先创建与子树恢复由服务端原子执行。未知恢复同时查询条目和原 root_node_id，条目消失不构成成功证明。邀请页必须带 `as_of`，过期状态使用该服务器时间。

BroadcastChannel 仅通知同一实例、同一用户的页面重新读取。文件引用与写锁留在持有它们的页面。上传历史用服务器的 `created_at` 表示接纳时间，仅对 COMPLETED 使用 `terminal_at` 显示完成时间。
