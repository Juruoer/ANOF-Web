# 请求、身份与传输设计

Web 是同源浏览器客户端。它把用户的操作转成 HTTP 请求，验证返回的数据，再更新当前身份下的视图；权限、额度和文件发布由服务器决定。本文面向修改客户端的人，使用流程见 [README](README.md)，验证入口见 [TESTING](TESTING.md)。

一次上传可以说明各层如何配合：传输视图收集目标和 File，TransferStore 先核对身份、取得记录锁，再让 Worker 计算摘要。记录库保存创建责任后，TransferApi 才发送请求。服务器确认的偏移更新到本地记录，视图显示进度；如果响应丢失，编排停止写入并查询，交还用户决定下一步。

## 从视图到共享请求

[入口](src/main.ts) 挂载 Vue 根组件。[应用会话](src/composables/useAppSession.ts) 持有 ApiClient 和 IdentityStore，[工作区](src/layout/Workspace.vue) 按已核实的身份和 hash 路由显示页面。各业务目录中的 `protocol.ts` 解码数据，`api.ts` 组合端点调用，`store.ts` 持有业务状态。[目录选择组件](src/components/drive/DestinationPicker.vue) 通过[目录读取逻辑](src/drive/picker.ts)验证祖先链，与文件页共用路径面包屑。读取新目标时先撤销旧选择，逐级检查空间、目录类型、根目录身份和循环，最多读取 128 个祖先。

[ApiClient](src/api/client.ts) 为常规请求保留六个在途名额，其中最多一个写请求。上传正文另按 PATCH 路径占用名额，最多 16 路，同一路径不可并发。准入失败立即返回 busy，请求在 finally 中释放名额。[TransferApi](src/transfer/api.ts) 串行提交上传控制写入，将并行的上传状态读取限制在两路以内，给前台操作和身份核对留下空间。所有写请求都纳入 `waitForMutation`。登出和改密最多等待五秒，这只覆盖浏览器请求退出，不能推断服务器已停止。

ApiClient 只允许 `/api/v1/` 同源相对路径，使用浏览器 Cookie，禁止重定向。请求层不会自动重试。上传服务管理分块退避与状态核对，音视频播放器单独处理只读重连。非 GET/HEAD 请求带 `X-ANOF-Request: 1`；Origin 由浏览器生成，代码不设置 Authorization。`referrerPolicy: same-origin` 避免某些浏览器发送空 Origin。会话 Cookie 的 HttpOnly 属性意味着 JavaScript 无法读出或自行清除它。

JSON 请求最多 64 KiB。批量回执最多 64 KiB，注销任务列表最多 128 KiB，其他 JSON 响应最多 512 KiB。读取响应时按实际字节限制容量，并检查声明长度、JSON 媒体类型和 UTF-8；不能只信 Content-Length。解码器校验 ID、实例绑定、状态、修订和字段范围。字节数及修订使用规范十进制字符串和 BigInt，条件写入保留服务器强 ETag 自身的双引号，有版本条件的单项操作通过 `If-Match` 请求头传递。批量操作节点、回收站条目或用户时，在每个目标上携带 `if_match`；批量撤销或删除邀请只传各项的 `invite_id`。

默认请求期限为 15 秒，也包含读取响应正文。HEAD 是只读请求，失败响应可能无正文，只按状态报告，不能捏造 JSON 错误码。写入发生网络错误、5xx、未知提交或无法解码的成功响应时保留“结果未知”；业务拒绝与未知结果分开处理。412 后刷新当前资料，需要用户重新决定；读回匹配值不等于确认前次写入成功。

Vue 模板通过文本插值展示名称、错误和进度。不能把服务器内容插入 HTML，密码、邀请码和会话凭据不得进入 URL、持久状态或诊断。分享链接中的长期令牌只放在片段中，访客页读取后立即清除。

### 服务器能力

[能力查询](src/server/api.ts)与身份引导并行执行，使用独立的 ApiClient 读取 `GET /api/v1/server/info`，省略凭据，响应上限 64 KiB。[解码器](src/server/protocol.ts)要求 API 版本为 v1，已知能力必须为布尔值，缺项视为关闭，忽略未知键。[应用内状态](src/server/store.ts)只在成功后保存能力，失败允许手动重查。能力只决定功能入口，账户和管理员权限仍须分别核对。

普通页面和分享入口共用能力结果。关闭浏览器登录时仍可提供已启用的匿名分享。分享和保存副本分别判断，关闭预览不会阻止进入目录或原生下载。分享令牌在等待能力结果之前已从地址栏移除。

## 页面入口与刷新

[App.vue](src/App.vue) 将顶栏、侧栏、工作区与跨路由的上传面板组合起来。[路由表](src/router.ts) 精确匹配 hash；例如 `#/public/files` 打开公共空间，`#/public` 和 `#/admin` 均显示页面不存在。登录表单成功后转到 `#/private/files`，退出账户转到 `#/login`。各模块的页面入口如下。

| 模块 | 页面和路由 |
| --- | --- |
| `auth/views` | 登录、注册，对应 `#/login`、`#/register` |
| `drive/views` | FilesView 和 TrashView 分别用于文件和回收站。个人与公共路由分别以 `#/private/` 和 `#/public/` 开头，以 `files` 或 `trash` 结尾 |
| `share/views` | [SharesView](src/share/views/SharesView.vue) 管理 `#/shares`。访客页 [SharedView](src/share/views/SharedView.vue) 由 App 在工作区外单独挂载 |
| `transfer/views` | 上传历史 `#/transfers`、上传文件 `#/upload` |
| `setting/views` | 账户资料 `#/account`、容量使用 `#/capacity`。“登录与安全”包含修改密码 `#/password`、登录管理 `#/sessions` 和安全记录 `#/security` |
| `setting/views/admin` | 用户、邀请、资源和管理记录，对应 `#/admin/users`、`#/admin/invites`、`#/admin/resources`、`#/admin/audit`。AdminView 管理共享状态、页面刷新和操作确认。UsersView 负责用户操作及注销任务查询，InvitesView 管理邀请创建与邀请码展示，ResourcesView 管理配额弹窗及概况、空间管理、存储统计、传输管理和分享管理标签页 |

侧栏发出刷新事件，App 交给工作区刷新当前页面。文件页重新读取当前目录或查询，管理页重读当前管理资料；刷新期间保留应用会话和上传服务。工作区在原生事件捕获阶段检查身份准入。弹出菜单可挂在工作区以外，因此行命令执行时也检查当前身份，请求层再验证一次。

[DataTable](src/components/DataTable.vue) 接收页面提供的列、行操作、排序与翻页回调。它负责当前页选择、长文本提示和右下角分页；页面保存查询和游标。目录、搜索、回收站、用户、邀请、上传历史六类列表均按服务器排序。查询条件变化后回到首页，仅凭 `next_cursor` 判断还有下一页。分享列表和访客目录沿用服务端顺序。文件、回收站、用户、邀请和分享的多选写入只提交一次。客户端按原 ID 和顺序校验每项回执，保留跳过原因，并对未知目标只读核对；上传历史的批量命令依据当前页可操作的本页任务。

[Dialog](src/components/Dialog.vue) 封装 ElDialog，页脚确认按钮提交关联表单。业务组件提供校验和实际操作，忙碌时可禁止重复确认或关闭。上传对话框允许点击遮罩放弃本次选择。[通知](src/components/notifications.ts) 位于顶栏下方，最多同时展示三条。上传结果按类别在 500 毫秒内合并，身份切换会清空待发通知。[容量格式化](src/components/quantity.ts) 使用 BigInt 选择二进制单位并截断至两位小数，零额度单独处理。布局和页面样式随组件维护，共用规则在 `src/assets/styles/main.css`，颜色变量在同目录的 `colors.css`。

### 加载与操作反馈

[Placeholder](src/components/skeleton/Placeholder.vue) 使用 Element Plus 骨架屏，默认延迟 200 毫秒，装饰内容带 `aria-hidden`。表格首次读取时使用空槽绘制默认五行占位，按真实列宽布局，保留表头。占位行不会进入业务数据、选择或排序。刷新期间可保留同一查询的旧行，`loading` 和 `refreshing` 都会锁定相关操作。切换目标、会话或权限时不能沿用失效数据。

对话框读取用 `reading`，允许取消，禁止提交。关闭后中止读取或忽略迟到结果。写入用 `busy` 锁住重复提交。摘要、上传进度和续传核对有可观察的阶段，继续显示实际进度。失败时结束占位，提供通知和重读入口，避免把读取失败当成空列表。

[批量回执](src/api/batch.ts) 按条核对，HTTP 200 仍可能包含拒绝、未执行或结果未知。客户端对结果未知的目标执行相应的只读核对，注销请求遇到资料版本冲突时也会查询任务。不能据当前状态推断写入已提交。[批量通知](src/api/batchNotice.ts) 用具体动作和非零计数概括结果，按优先级最多附两类异常各一条，结果未知优先。成功项不逐行列名，同名分享仍按各自的 ID 校验。

### 复制与上传后的列表更新

[DriveApi.copy](src/drive/api.ts) 对单个文件或非根目录提交一次 `POST /api/v1/nodes/{id}/copy`，携带源节点 ETag、目标空间、父目录和名称。201 响应须返回同类型的新节点，校验 Location、目标位置、创建者及文件长度和摘要。子树由服务器复制，客户端不递归提交。[DriveStore](src/drive/store.ts) 在复制成功或回执未知时读取目标目录。同名条目不足以证明复制已成功，不能据此再发一次 POST。

[FilesView](src/drive/views/FilesView.vue) 订阅上传发布事件。传输服务首次核对到本地非终态记录转为 COMPLETED、且结果尚未删除时，按实际发布的空间和父目录通知文件页。确认偏移达到文件长度、重复检查终态或浏览历史均不触发发布。服务按上传 ID 缓存最近 256 个发布通知。跨标签页只广播上传 ID，接收方重新读取服务器记录并验证后才通知当前订阅者。

[publicationRefresh](src/drive/publication.ts) 只处理同一来源、实例、用户和空间的事件。目录页先检查当前目录、已知子目录和祖先，再按需有界回溯目标父链。搜索页重新执行同空间的原查询。回收站和无关分支不刷新。视图切换、身份门控变化或卸载时取消旧监听、计时器和读取。

同一视图内按父目录合并事件，用 `performance.now()` 保证相邻两次自动刷新至少间隔一秒。读取或写入期间到达的事件留待空闲后补刷。重读保留排序、查询及当前游标，游标页返回 400 INVALID_ARGUMENT 时再从首页读取。

## 身份变化与视图寿命

[IdentityStore](src/auth/store.ts) 只有在 GET me 验证完成后才绑定 origin、instance_id 和 user_id。登录响应不替代这次身份核对，注册也不复用提交的密码自动登录。登录按状态及错误码区分 401 `INVALID_CREDENTIALS`、403 `ACCOUNT_DISABLED` 和 409 `SESSION_LIMIT_REACHED`。登录失败不触发受保护页面的会话失效处理。普通业务 401 使本地身份失效。

IdentityStore 分开保存最后确认的身份和 verification（pending/verified/failed）。复验开始时不清空身份快照，而是取消旧读取、关闭请求准入；只有 authenticated 且 verified 才允许普通受保护请求。身份查询与受控登录、注册、登出、改密有各自入口，不能借复验状态绕过认证。重复自动事件合并为当前一次核对；若 pagehide 已作废在途核对，页面恢复合并一个后续读取。临时失败保持门控并提供显式重核入口。

工作区通过身份 epoch 与路由识别视图，身份未变时不拆装 DOM，保留草稿、焦点和文件选择。复验期间拦截提交与动作激活，请求层再次检查准入；保留快照不代表身份已获授权。确认 401、禁用、绑定或角色改变以及主动身份清除时递增 epoch，清空密码输入并销毁旧视图。离开表单同样清空密码，不持久化草稿。账户资料的只读事实可更新，未提交输入不被覆盖。

ApiClient 的请求代次检查同时覆盖读写：复验前发出的旧读取不能回填；旧写入的晚到响应按结果未知处理，不自动重放。业务 store 仍拒绝身份销毁后的结果与后续核对。

`visibilitychange` 回到可见状态及持久 `pageshow` 会自动复验正常登录身份，`pagehide` 暂停本地工作并将身份置为待核实，保留页面草稿。但登出后自动恢复门控关闭：即使 DELETE 未获确认、Cookie 仍有效，也不会因这些自动事件恢复视图或重发 DELETE。用户主动核对或登录成功才重新开放门控。完整 reload 建立新的 store，仍会重新引导身份。

登出和改密先停止受保护视图中的工作，再有限等待写槽退出。取消本地请求不是服务端回滚；身份恢复也不会自动重启上传。

### 登录管理与历史记录

[登录管理](src/setting/views/SessionsView.vue)通过[会话接口](src/setting/sessions.ts)读取 `GET /api/v1/auth/sessions`，要求 ID 唯一且恰有一条当前 Cookie 登录。有效登录最多 128 条，调低上限后实际条数可能暂时超过新上限。当前登录走全局登出流程，其他单项使用 `DELETE /api/v1/auth/sessions/{session_id}`，退出其他所有登录使用 `POST /api/v1/auth/sessions/revoke-others`。写入后重读列表，404 或结果未知时不自动补发。新登录可能发生在两次读取之间。

[安全记录与管理记录](src/setting/components/ActivityList.vue)复用筛选、列表和详情。个人、指定成员与管理记录分别读取 `users/me/security-events`、`admin/users/{id}/security-events` 和 `admin/audit-events`。[解码器](src/setting/activity.ts)按事件类型校验详情和筛选范围，不补查名称或恢复已脱敏的来源。日期转换为本地开始日零点至结束日次日零点的 UTC 半开区间。事件以 ID 区分，管理记录的用户筛选匹配操作者或目标用户。

[分页状态](src/setting/useActivity.ts)区分筛选草稿与已提交条件。刷新沿用已提交条件返回首页。续页收到 400 `INVALID_ARGUMENT` 时丢弃旧游标并只重查一次首页。切换目标、关闭对话框或离开页面都会取消旧读取。查询超限时由用户缩小范围。

### 存储统计

[统计标签页](src/setting/components/StorageStatistics.vue)只在打开和手动刷新时查询 `GET /api/v1/admin/storage/statistics`，与概况的运行数据轮询分开。切走时终止读取并释放快照。查询超限时保留请求 ID，不把缺失数据替换成零。预算编辑沿用独立的存储资源及 ETag。

[统计校验](src/setting/statistics.ts)用 BigInt 汇总正常文件和回收站。文件数应等于唯一对象数加额外引用数，逻辑总量应等于唯一原文大小加节省量。待回收、隔离和不可用量分别受保留量约束。不同采样时间的数据不交叉相减。

### 邀请与注销

[邀请管理](src/setting/views/admin/InvitesView.vue) 在创建成功后直接显示返回的邀请码。列表只含元信息。点击“查看邀请码”后，客户端单独请求原码，校验邀请 ID 后更新对应行。已撤销、已过期和次数用尽的邀请仍可查看。收到 404 时刷新列表。

[AdminStore](src/setting/store.ts) 仅在内存中保留原码，最多两分钟。复制成功、关闭对话框、页面进入后台、离开邀请管理或身份失效都会清除原码。复制失败时保留只读输入框供手动复制。请求与复制回调检查取消信号或展示代次，避免旧结果重新打开或关闭新对话框。

撤销邀请使用 `POST /api/v1/admin/invites/{id}/revoke`，保留记录。删除使用 `DELETE /api/v1/admin/invites/{id}/history`，也可以直接删除有效邀请。两者均无正文，成功返回 204。批量删除使用 `POST /api/v1/admin/invites/batch/delete`，允许混合状态。客户端保留结果未知的 ID，刷新列表后等待管理员显式重试，不能通过列表中是否出现某条记录推断请求是否成功。

本人注销使用当前用户资料的强 ETag 和本人密码。受理后沿用身份失效清理路径并转到登录页。管理员单项代办使用目标资料的强 ETag，批量代办仅提交一次管理员密码。注销任务按原用户 ID 核对；列表按受理时间降序、同一时间按 ID 升序分页。弹窗一次查询一种未完成状态，切换筛选或关闭会取消旧读取，续页游标失效时只回到首页一次。

## 分享管理与访客访问

### 创建与管理

个人空间的可编辑文件和非根目录使用同一个[创建对话框](src/share/components/CreateDialog.vue)。[ShareApi](src/share/api.ts) 为每次新建生成独立的 `client_share_id`，通过 `POST /api/v1/shares` 提交。留空的期限和密码不发送。列表以分享 ID 区分同一节点的多条链接。创建时的名称是快照，访客看到当前内容。

创建回执未知或收到 `SHARE_KEY_CONFLICT` 时，仅按原键精确查询。只接受唯一匹配且节点一致的记录，再请求 `POST /api/v1/shares/{id}/reveal` 核对绑定。键冲突不能证明本次输入的密码有效。查不到时提示用户前往“我的分享”核对，不自动再次创建。

[链接对话框](src/share/components/LinkDialog.vue) 仅在 `link_available` 允许时回看令牌，链接能否访问另看当前授权。访问密码只能从本次创建的内存中取得。[useDisclosure](src/share/useDisclosure.ts) 负责两分钟计时、页面隐藏和离开时的取消。关闭后忽略迟到的回看或复制结果。剪贴板由浏览器管理。

撤销使用 `POST /api/v1/shares/{id}/revoke`，删除记录使用 `DELETE /api/v1/shares/{id}/history`。批量请求按 `share_id` 提交。[分享列表](src/share/store.ts) 在操作后重读当前页。结果未知时先按分享 ID 读取详情，404 不证明此前删除已生效。

### 访问链接

1. [访问入口](src/share/access.ts) 解析 `#/shared/<share_id>.<token>`，立即用 `history.replaceState` 移除长期令牌。App 在挂载访客页前先核对已有账户。页头展示已核实的访问者显示名称，未知登出仍禁止自动恢复。访客路由不依赖受保护工作区，导航不会主动取消上传。
2. [useVisit](src/share/useVisit.ts) 用独立的同源请求客户端向 `POST /api/v1/shared/{share_id}/access` 提交令牌及 `mode: cookie`。POST 使用 `referrerPolicy: origin` 以保留同源 Origin，只读请求使用 `no-referrer`。Cookie 模式要求响应的 `access_token` 为 null。浏览器按分享路径管理 HttpOnly Cookie，Web 不设置分享凭据头。
3. 服务端要求密码时保留本次令牌，用户提交时才附上密码。密码错误后清空输入，成功后释放令牌与密码。刷新后没有长期令牌，使用 `GET /api/v1/shared/{share_id}` 恢复短期访问。账户凭据无效时提示重新登录，不静默切换匿名。分享凭据失效、目标越界或链接不可用都可能得到 404。
4. 文件名是预览入口，打开分享不会自动请求文件正文。目录按直接子项分页，进入子目录或返回祖先时重置游标。下载前对分享内容地址执行 HEAD，通过后使用同源原生链接。下载请求仍须独立授权。切换分享、身份代次变化或离开时清除旧路径、列表和敏感输入，取消旧请求。

### 分享来源和保存副本

[访问解码](src/share/access.ts) 从兑换结果和分享根读取 `sharer_masked_name`。需要密码时从 `SHARE_PASSWORD_REQUIRED` 的错误详情取同一提示。页面按纯文本展示，不推断原名，不将来源提示用于授权。访问者身份由账户复验和分享响应中的 `viewer` 确定。

匿名访问者选择保存时，只在新标签页打开同源登录页。回到分享页后重新核对账户与分享范围。用户再次选择保存，[保存对话框](src/share/components/SaveDialog.vue) 才会读取当前账户的个人空间并选择目标。更换账户后清除原目标。目录顶部取当前路径末项，预览取当前文件，行操作和多选取所选节点。客户端不展开目录树。

[保存请求](src/share/save.ts) 通过同源 Cookie 携带账户和分享资格，向 `POST /api/v1/shared/{share_id}/save` 提交目标 `parent_id` 和源节点 ID。按提交顺序逐项核对回执，成功项的 `result_node_id` 不得重复、指向源节点或指向目标父目录。只移除已确认成功的选择。成功或结果未知时重读目标目录首页和个人额度。同名文件不能证明保存成功，客户端不会重放写入。整批预检返回的 507 与批内逐项失败分开处理。

## 在线预览

### 从列表到文件

[预览导航](src/preview/navigation.ts) 保存打开时的列表顺序、分页游标和读取函数。查找相邻文件时跳过目录和不可预览的历史行，必要时继续请求相邻页，最多缓存五页元数据。切换文件才请求正文，退出时让原表格回到最后显示的文件所在页。[上传历史](src/transfer/views/UploadHistoryView.vue) 和下载共用资格判断，打开每一项前再核对结果节点、空间和 SHA-256。单文件分享没有相邻项。

[预览对话框](src/preview/components/PreviewDialog.vue) 先对普通或分享节点的 `/preview` 发 HEAD。[读取层](src/preview/api.ts) 校验类型白名单、原文件长度、inline 和强 ETag。文本按 256 KiB、图片按 1 MiB 分段，请求携带 Range 和 If-Match。206 必须匹配区间、长度、类型和版本。收到合法的完整 200 时从零开始读取，到预览上限后取消剩余正文。415 或解码不支持时提供原生下载，文本和图片的临时读取错误由用户重试，文件失效时返回列表。附件端点仍只用于下载。

### 文本、图片和播放

- 文本默认严格解码 UTF-8。收到 `text/plain; charset=utf-16` 时要求服务器已启用该能力，原文为偶数字节且有 LE 或 BE 字节序标记。先合并分段再解码，最多读取 2 MiB，截断时丢弃不完整的末尾字符。行号及源码高亮最多处理 12,000 行。[格式化 Worker](src/preview/format.worker.ts) 按需加载 PrismJS 语法，Marked 仅生成词法单元。Vue 只构造允许的元素和文本，源码 HTML 不执行，不加载外部图片。链接仅允许无内嵌凭据的绝对 HTTP(S) 地址。单一语法模块加载失败时保留代码原文。超过解析预算或四秒期限时保留源码。
- [图片检查](src/preview/image.ts) 在解码前检查文件长度、画布及动画累计像素。音视频由原生媒体元素按需读取，预加载策略为 metadata。[封面读取](src/preview/useCover.ts) 只为 MPEG 音频尝试前 32 KiB，为 FLAC 和 MP4 音频尝试前 512 KiB。[封面 Worker](src/preview/cover.worker.ts) 使用 jsmediatags 解析本地片段，限制内嵌 JPEG 或 PNG 在 512 KiB 和 400 万像素内，失败时显示 CSS 绘制的唱片。
- [播放器](src/preview/components/MediaPreview.vue)在当前文档内共用音量与静音状态，不持久化。倍速按文件重置。视频通过预览对话框进入浏览器全屏，顶部渐变层和工具栏悬浮在视频上方。
- 连续提交的跳转合并 200 毫秒。原生媒体错误事件无法直接说明 HTTP 状态。遇到可能恢复的加载错误，[重连逻辑](src/preview/mediaRecovery.ts)通过带原 ETag 的单字节 Range 核对正文准入。HEAD 不占下载名额，探测成功也不保证后续媒体请求获准。429、503、网络错误及超时按 0.75、1.5、3、6、12、12 秒退避，加入上下 10% 抖动。重载共用次数，正常播放推进约 5 秒后重置。保留最新跳转位置、播放意图和倍速。明确解码失败、访问失效或版本变化时停止，禁止自动改用附件读取。
- 切换文件、关闭或失去访问资格时中止读取，清理 Worker、对象 URL 和媒体源。页面重新可见时临时禁用操作，分享页还会核对分享根及当前文件。复验通过后保留播放器，账户变化或访问失效时撤下预览。暂停播放后浏览器仍可能缓冲，拖动进度时新旧请求可能重叠。

## 传输策略与资源管理

[策略解码](src/setting/policies.ts) 校验账户、实例、方向、强 ETag 和有效值。上传与下载分别计数。预览 HEAD 不占正文并发，每次 GET 与下载共用名额和速率。运行时的 `concurrent_downloads` 已含预览和匿名下载，不能重复累加。账户并发留空提交 `null`，使用默认值并受实例上限约束。账户速率留空使用用户默认速率，用户默认速率留空使用启动配置。速率 0 表示该层不限速，不代表整个链路无限速。上传登记容量是账户活动数与上限，实例只提供上限。记录总数用于判断能否登记，账户资料不展示它。

[资源管理页](src/setting/views/admin/ResourcesView.vue) 并行读取 `GET /api/v1/admin/overview` 和公共空间配额。[概况解码](src/setting/overview.ts) 分开校验元数据、存储、默认配额、传输和分享限制。概况标签可见且允许读取时，等待 10 秒后请求 `GET /api/v1/admin/runtime`，结束后再计时，不重叠轮询。离开概况、切到后台、身份门控或卸载时停止。刷新失败保留上次采样并标记，恢复后清除标记。

[配额对话框](src/setting/components/LimitsDialog.vue) 编辑新用户默认配额时单独 GET `/api/v1/admin/quota-defaults`，使用对应实例的强 ETag，以 PUT 一次提交个人空间和公共贡献的字节数及节点数。仅影响后续注册。412 或结果未知后重读，不自动重发。用户默认速率单独通过 `/api/v1/admin/transfer-rate-defaults` 编辑，对未覆盖该方向速率的已有用户也生效。实例总速率、并发限制和分享设置只读。

[资源管理对话框](src/setting/components/ResourcesDialog.vue) 通过 [resources.ts](src/setting/resources.ts) 读取个人空间、公共空间贡献、两个方向的并发和一组双向速率。保存前先验证所有改动，再逐组使用各自的 ETag 提交。双向速率一起提交，未改动方向保留原覆盖值，包括 `null`。发生错误即停止，前面成功的组保留新值和标签，后续组保留草稿。412 或结果未知时重读出错组，用最新值替换该组输入并要求核对。重读失败时阻止再次提交，需重新打开对话框。

## 上传如何推进

[TransferSession](src/transfer/session.ts) 由应用持有，按 origin、instance_id 和 user_id 绑定 [TransferStore](src/transfer/store.ts)。上传历史页和[悬浮面板](src/transfer/components/TransferPanel.vue) 订阅同一服务。站内切换只销毁视图监听器和读取，收起或关闭面板也不会取消上传。身份复验暂停本地工作，身份清除销毁服务并释放 File。面板超过 32 项时优先移除终态项，活动和待登记项可超过 32 项。移出面板不修改本地恢复记录或服务器历史。

登出始终要求确认；活动操作或待传队列触发尽力而为的 beforeunload 提示；取消登出确认不改变身份或调度。pagehide 仍暂停并使身份待复验。完整重载不恢复内存队列，必须通过持久记录、重新选文件及完整哈希恢复。面板取消复用服务器核对与 Web Lock 流程，只在当前本地操作退出后准入；暂停不等于服务器取消。

上传调度、续传、检查和取消等操作均需核对身份。登记、正文传输和本地恢复存储各有独立的容量约束，不能把并发数当成一次可选择的文件数。

### 预哈希与创建责任

[hashFile](src/transfer/hash.ts) 创建一个模块 Worker，[Worker](src/workers/sha256.ts) 使用本地 hash-wasm 的增量 SHA-256。每次只读取一个至多 1 MiB 的 `file.slice`；发出进度后等主线程确认才读取下一块。这种背压限制未确认的块和消息，不代表浏览器进程 RSS 上限。每块等待 30 秒、整次最多六小时；错误、超时或取消会移除监听、结束 Promise 并 terminate Worker。

编排先生成随机 client_upload_id，完成预哈希后将它与摘要、目标一起保存为创建责任。首次 create POST 之前必须已有持久记录，发送前标成 UNCERTAIN。创建回执未知时，保留该键并停止自动登记此项。零字节文件使用空内容摘要，不发送 PATCH。根据原 client_upload_id 查询并验证绑定，即使未找到也不换 ID、不自动重发 POST。

### 登记与待登记

调度器按选择顺序逐个准备文件，追加文件排在队尾。容量查询按本人活动数、记录数及其上限估算可登记项，每次最多沿用 32 个名额。查询失败时只试队首一项。最终以创建响应为准。取得上传 ID 后，面板显示已登记项并通知历史页刷新。创建结果未知或收到 `UPLOAD_KEY_CONFLICT` 时保留持久核对线索，按原键查询。空结果不授权换键重传。

登记明确收到 409 `NAME_CONFLICT` 时移除本次未接纳的创建记录并释放写锁，仅在本页面板保留文件和摘要。用户可以选择其他空间和目录，确认后生成新键，为同一个 File 复用摘要，取消时无需向服务器发请求。发布阶段的冲突则保留已登记任务和全部已传字节，在原任务上明确再次完成。两类冲突均暂停该项，通知单独合并，不阻塞其他文件。

容量不足时，未登记文件只保存在本页内存中，面板标为“待登记”，不进入服务器历史。等待期间不为后续文件预先计算摘要。明确收到 `UPLOAD_LIMIT_REACHED` 时按原因暂缓整批后续登记，已登记任务继续传输。下表列出首次等待时间。连续受限时等待时间加倍，服务器记录限制最多等 300 秒，其他情况最多等 60 秒。移除最后一个待登记文件后停止定时复查。

| 原因 | 调度行为 |
| --- | --- |
| USER_ACTIVE | 3 秒后复查。本页确认任务结束时提前复查，暂停不释放服务器登记名额 |
| 本地记录满 | 10 秒后复查。本页确认任务结束时可以提前复查并清理终态记录 |
| INSTANCE_ACTIVE | 10 秒后重试登记。实例剩余名额不可见，以队首创建响应为准 |
| USER_RECORDS、INSTANCE_RECORDS | 60 秒后复查。删除终态历史成功会释放记录名额，当前页及收到删除通知的同账户页面可提前复查 |

### 并发、暂停和优先上传

已登记且未暂停的任务按队列顺序分配名额。不同上传 ID 可以同时发送正文，同一 ID 按确认偏移串行发送。按上传并发的有效值调度，策略暂时不可用时从一路开始。调度和分块边界按需重新读取策略，缓存 15 秒。名额减少时多出的任务在分块边界让位，名额增加时唤醒队列。后续文件仍在计算摘要时，已登记任务也可以补位。

用户点击优先上传后，`panelQueue` 立即置顶所选项。面板和历史页用 `canPrioritize` 隐藏核验中或已分配名额的任务的优先操作。完整摘要、GET 和 HEAD 核对通过后才改变实际队列，失败则撤销预览。原运行队尾在分块确认后转到等待队头。优先操作不改变并发上限，也不打断已经发送的分块。

手动暂停排队任务时立即标记暂停。在途 PATCH 保留其名额和写锁，确认偏移并保存后退出，再由等待队头补位。最后一块也要先检查暂停标记，不能直接发布。继续时重新验证文件并追加到队尾。批量操作期间冻结补位，批量继续沿用队列顺序，不受历史表格排序影响。身份失效或服务销毁仍中止在途请求，不能等同于用户手动暂停。

### 分块与发布

[TransferApi](src/transfer/api.ts) 以 Blob 切片发送 PATCH，使用 `application/offset+octet-stream` 和 Upload-Offset，由浏览器设置 Content-Length。PATCH 单独使用 375 秒期限。收到 204 且返回偏移符合预期后保存进度。

[UploadChunks](src/transfer/chunks.ts) 为每个文件单独维护分块目标。新任务和显式续传从 1 MiB 开始，目标范围为 64 KiB 到 8 MiB。实际发送量还受剩余长度、服务器 `max_patch_bytes` 和账户限速约束。限速时，每块最多发送该账户有效上传速率按并发数均分后约四秒的数据量，因此实际块可以小于 64 KiB。

使用单调时钟，从写入本块 UNCERTAIN 前计时到确认偏移持久化完成。只采集完整目标块。连续两块不超过 1.25 秒时目标翻倍，从 4 MiB 升至 8 MiB 要求连续两块均不超过 0.8 秒。任一完整块超过 3 秒时目标减半。调整只影响下一块。裁短、未达到快速条件、调整大小、暂停、请求失败、策略变化或切换页面可见性都会清零连续次数，后台样本不计入。

遇到 429 UPLOAD_CONCURRENCY_LIMIT_REACHED、409 UPLOAD_BUSY 或 503 TEMPORARILY_UNAVAILABLE，分块调度最多退避三次，依次等待 0.5、1、2 秒。每次先用 GET 和 HEAD 重新确认状态与偏移，只对 OPEN 从已核实的位置继续。首次并发冲突保留原并发，重复冲突时暂时减额。其他不明确的失败交由恢复流程处理。

正常发送时，只有 PATCH 204 确认的偏移恰等于块起点加块长度才前进。File 长度和偏移先经 1 TiB 上限及安全整数检查，再转换为 slice 需要的 Number。哈希和已发送字节都不能作为服务器已持久接收的依据。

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

[文件校验](src/transfer/verification.ts) 在当前身份内按 File 对象和创建键复用进行中的计算及已完成的摘要。重新选择文件即使同名同大小也要完整校验。失败、中止计算、文件不可读或释放时移除对应缓存。完整重载或身份清除后需重新选择原文件。

续传先验证长度和完整摘要，再用共计 10 秒核对身份、必要的传输策略和服务器状态。GET 与 HEAD 的长度、状态、偏移及有效期必须一致。本地 confirmed_offset 只作线索。超时或取消使本次核对失效，迟到结果不得交接任务。404、过期或失败不会自动创建新上传。

[上传历史页](src/transfer/views/UploadHistoryView.vue) 在确认前允许取消，校验期间锁定对话框。失败保留选择，允许重试或重选。通过核对后，服务先保存记录并释放本次记录锁，再将非终态任务交给调度器。页面根据本次操作的返回值或异常处理对话框，不根据通知文字推断结果，也不等待后续 PATCH 完成。

PATCH、complete 或 cancel 回执丢失时先读取服务器状态并保存线索，不能盲目重放。离开视图清除视图监听器；排队的 File 由身份绑定的应用服务持有，身份清除时才清空。停止本地 Worker、释放锁之后，服务器仍可能清理已发请求或执行已接纳的验证任务，不能根据 AbortController 推断回滚。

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

created_at/updated_at 不与服务器 terminal_at 比较。活动记录更新取当前本地时间与已有 updated_at 的较大值，容忍回拨；首次确认终态后固定更新时间，后续核对不续期。访问库时清理已达到七天保留期限的终态。写入会超限时，按更新时间从早到晚清理同一身份下的其他终态记录。仍无空间则抛出 RecordsFull 并回滚事务，活动及未知记录不自动淘汰。浏览器墙钟跳变会影响清理时机，不能把这个策略当作独立于时钟的后台定时服务。

初次保存失败就不创建远端上传；后续保存失败停止继续写入，保留可核对的远端结果，不自动另建。UI 刷新本地记录时，如果内容没有变化就保留原表单节点，避免晚到刷新清掉用户刚重选的文件。

[withRecordLock](src/transfer/locks.ts) 用 origin/instance/user/client_upload_id 标识 Web Lock，在恢复、哈希、写入、核对及本地工作退出期间持有。`ifAvailable` 使冲突立即返回，不排队接管，也不以时间戳锁代替。不支持该 API 时禁用上传写入和恢复。

## 原生下载与静态资产

文件下载使用同源节点 ID 的 anchor，由浏览器携带 Cookie，服务器执行内容授权并返回 attachment/filename*。附件下载不经过 JavaScript 转存，不在地址中携带凭据。上传历史下载先核对结果节点的类型、空间和摘要，节点不可见时提示检查回收站。内容授权由下载端点独立执行，页面无法可靠获知原生下载的 429 或完成结果。

Vite 将 Worker 和 hash-wasm 的 WASM 随本地资产打包，并复制 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)。静态页面及 Worker 的 CSP 需要 `script-src 'self' 'wasm-unsafe-eval'` 和允许同源 Worker；不需要 JavaScript unsafe-eval、内联脚本例外或 CDN。静态资源与 API 的 nginx 配置见[部署说明](DEPLOYMENT.md)。

[vite.config.mjs](vite.config.mjs) 的 dev/preview 服务拒绝 API 和 health 路径，避免静态 HTML 吞掉后端错误。开发服务会预扫描预览 Worker 的依赖。静态边界测试使用独立的临时 Vite 缓存。开发服务还限制 Host、跨源访问和可服务文件范围；它不承担生产 HTTPS 或后端代理职责。

## 历史、恢复目标与时间

上传解码要求首次目标、最后确认目标及目标路径状态同时存在。创建责任使用 `original_parent_id/original_name`，重新上传使用最后确认的 `parent_id/name` 和新的创建键。不可用目标必须让用户重新选择。取消上传使用 `DELETE /api/v1/uploads/{id}`。再次读取确认 CANCELLED 后，才继续删除记录。若竞争结果是 COMPLETED，保留历史。删除记录使用无正文的 `DELETE /api/v1/uploads/{id}/history`，只接受终态，成功返回 204。它不删除已发布的文件。删除失败保留已取消状态，结果未知时先 GET 核对，不自动重放。释放记录名额和物理空间清理分别处理。

回收站保留删除时路径分段，单项恢复发送空对象并携带原样 ETag。批量恢复向 `/api/v1/trash/batch/restore` 提交各项的 `trash_id` 和 `if_match`，按项读取回执。对于每个恢复目标，祖先创建与子树恢复由服务端原子执行。未知恢复同时查询条目和原 root_node_id，条目消失不构成成功证明。邀请页必须带 `as_of`，过期状态使用该服务器时间。

BroadcastChannel 仅通知同一实例、同一用户的页面重新读取。文件引用与写锁留在持有它们的页面。上传历史用服务器的 `created_at` 表示接纳时间，仅对 COMPLETED 使用 `terminal_at` 显示完成时间。
