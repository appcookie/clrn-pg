# clrn-pg — iOS 模拟器回归

与 [clrn-az](https://github.com/albitsj/clrn-az) 对应，直接下载 [clrn Release](https://github.com/kevinanew/clrn/releases) 的 `ios-staging-simulator.zip`，不检出应用源码、不构建 React Native、不需要应用配置密钥。`deployments/ios-staging.json` 固定待测版本；下载时验证 Release 身份、构建提交、包大小和 SHA-256，解压后验证 bundle ID、版本及 Mach-O 的 IOSSIMULATOR 平台。

首批覆盖游客大厅、消息、私人房、俱乐部、我的和登录欢迎页。每页检查原生可访问性标识，保存 PNG 和原始 MP4，并从视频的 0.5～3.5 秒区间抽取六张动画帧。录制等待 8 秒，为 CI 编码器首帧延迟留出余量；缺帧仍会失败。失败时保留截图、页面层级、Appium 日志和 JSON 报告。

## 本机运行

首次克隆后先按 [开发与 pre-commit 安装说明](DEVELOPMENT.md) 安装提交前检查。
本地 hook 与 CI 共用配置，仅运行只读静态检查；完整测试仍按下文执行。

需要 macOS、Xcode、iOS Simulator runtime、Node.js 24、GitHub CLI 和 ffmpeg。使用专用模拟器，测试会安装应用并清理应用状态。

```sh
npm ci
npm run check
node ios/download-release.mjs --simulator
APPIUM_HOME="$PWD/.appium" npx appium driver install xcuitest@12.19.1
IOS_SIMULATOR_UDID=<专用模拟器 UUID> npm run test:ios
```

产物位于 `ios/artifacts/results/`。`IOS_FILTER` 是页面名称正则，例如 `IOS_FILTER='guest-message|guest-me'`。

## 视觉与动画基准

本节描述 `npm run test:ios` 基础冒烟脚本；完整 PR 截图与录屏流程使用下文的 `ios/full/`，默认自动执行 `compare`。基础脚本的 `IOS_VISUAL_MODE` 支持：

- `smoke`：页面断言、截图和录屏采集，默认模式，不代表视觉基准已通过。
- `reference`：额外将截图、MP4 和采样帧写入 `ios/snapshots/<设备型号及系统>/`，用于人工审查。
- `compare`：与已提交的同型号、同系统基准比较；缺少基准也会失败。静态截图和六张动画帧逐一比较，动画截图仅保留英文，输出变化比例和 diff PNG；每通道允许 12/255 的编码误差，最多允许 0.5%（0.005）像素变化。

差异比例统一由 `ios/visual.mjs` 的 `maximumChangedPixelRatio = 0.005` 定义，静态截图、动画起止帧、局部分区及同类截图稳定性均使用该规则：等于 0.5% 通过，超过失败；单颜色通道差异不超过 12 时不计为变化像素。局部图按裁切后的面积计算，显式排除区域从分母扣除；全部排除、尺寸不符和缺少基准仍失败。动画是否真实运动、原始时间戳、轨迹、相位和控件业务状态继续由各自断言验证，不能把图片差异比例当作运动幅度或时间比例。

首次运行 reference 后，从 Actions 产物取回 `snapshots/`，审查并提交，再用 compare 验证后续 Release。不会自动把新版本覆盖成基准。动画按页面就绪后的相对时间采样，当前比较对循环动画的起始相位和网络内容敏感，需要查看 MP4/diff 判断原因；不覆盖页面切换过程或精确动画性能检测。原始 MP4 可用于人工对照。

## CI

`ios-simulator.yml` 保留为无需自定义 Secrets 的手动冒烟入口。PR、master 推送统一执行 `ios-full.yml`，在一个 Linux job 中完成公共检查，再分配 App、德州、拼三张三个 macOS runner；原 Staging 冒烟已并入 App。仍执行静态截图比较和当前未隔离的 20 组录屏；其余 5 组列在 [隔离目录](ios/full/quarantined/README.md)，不计为通过。其中登录场景需要下文列出的测试账号 Secrets。固定 macOS 15 / Xcode 16.4 / iPhone 16 / iOS 18.5，避免自动选设备造成基准漂移。截图、MP4、帧序列、日志、报告和 reference 产物保存 30 天；长期基准需审查后入库。手动运行可选择模式和页面过滤条件。

扩展页面见 `ios/scenarios.mjs`；更新应用只需修改部署记录，不需要修改业务代码。

## Web / Android 全量迁移

完整清单及原生验证状态见 [docs/coverage.md](docs/coverage.md)。`ios/full/` 覆盖共享静态场景、德州/拼三张/战绩状态、转场和素材动画，并加入 Web 的 60 个功能、8 个交互和 3 个弱网案例。代码收集通过不等于这些原生用例已经通过；运行证据以相应业务组的 CI 报告为准。

```sh
npm run check         # TypeScript、算法/协议/清单契约与实际用例收集
npm run check:python  # 先安装 e2e/mitmproxy/requirements.txt 到 e2e/.venv
```

`check` 还会执行 ESLint 复杂度/嵌套与网络伪造规则、dependency-cruiser 架构检查及 jscpd 新增重复门禁；`check:python` 包含 Ruff C901。统一入口为 `npm run check:all`。固定版本、实测基线、精确历史迁移清单和临时负例见 [静态质量门禁](docs/static-quality.md)，这些静态结果不代表真实设备运行通过。

完整原生测试通过「iOS 完整回归」工作流运行。每个逻辑分组以独立进程明确 `IOS_GROUP`、语言、过滤条件、功能分片及账号，在所属业务 runner 内顺序执行。分组失败后仍清理、归档并继续后续分组，最终任一分组未通过均阻断。代理仅允许 GitHub 托管临时 macOS runner，保存并恢复系统代理；本机默认拒绝更改日常网络。

正常视觉场景（含德州、拼三张、战绩及登录态采集）由应用根据真实节点列表和健康结果动态选线。
v12 数组、v13 字典、所有节点健康响应及 CORS 预检完整透传；不固定首尔 64、不把其他节点改成 503，
也不以 64 存在或健康为初始化条件。房间回放仍只发给实际连接上已确认订阅本轮房间的频道，
虚拟玩家及业务写操作隔离保持原有范围。启动加载动画可显式暂缓 GET 健康请求，释放后访问真实上游；
功能测试的异常仅由明确的故障场景或认证控制规则注入。

`npm run check:python` 包含两类离线回归：

- `ios/full/network-observer.test.ts` 启动真实 mitmdump，加载 `ios/full/proxy-addon.py` 并连接本地 HTTP 上游，覆盖普通视觉、德州、拼三张和战绩模式。检查 v12/v13 列表、缺少 64、64 健康延迟 1065、67 正常、第三节点真实 503 和 CORS 预检；本地上游实际断开 64 连接后，继续核验 67 成功与第三节点失败均保留。业务夹具桥仍生效且不参与选线。
- `ios/full/test_node_passthrough.py` 手工构造 HTTPFlow 和 WebSocket 消息，进行回调级隔离验证，覆盖压缩响应保真、启动暂缓、异步夹具、跨节点订阅回放及房间/RPC 隔离；它不连接上游，也不运行设备。`e2e/mitmproxy/test_response_overrides_integration.py` 另验证五个共享/Web 代理入口，不代替 iOS 入口验证。

离线检查不代表真实设备或 iOS 视觉比较已通过。原生验收仍使用同一固定 Release，
结合每例结束时保存的 `native/transport` 脱敏候选域名、健康来源和实际 WebSocket 连接诊断，
以及本轮截图、录像和构建身份核对；节点地址、查询参数、凭据及业务正文不会写入该诊断。

游客组每种语言保留两个逻辑分组：`pages` 执行 18 个页面，`startup` 执行启动页及认证截图用例。英语 21 项、简中 20 项、繁中 20 项；独立动画清单有 25 组，其中 20 组进入当前 PR 录屏分片。正常自动回归共 27 个逻辑分组（含 Staging），在三个 macOS job 内顺序执行。每台公共工具只安装一次；分组切换清理进程、代理及模拟器状态。App / 德州 / 拼三张的 job 上限分别为 330 / 210 / 240 分钟。完整调度及待完成的实测验收见 [三台 runner 验证说明](docs/ios-ci-runner-validation.md)。

普通功能组的 54 例使用 Playwright 原生分片分成 5 个任务（11 / 11 / 11 / 11 / 10 例），在 App runner 中复用该 job 持有的账号。仅该组开启按测试分片，每个任务仍以一个执行进程顺序运行；多账号用例按需创建额外的独立模拟器。每个业务 job 全程持有单个账号锁，各登录分组执行前重新准备账号；账号较少时，共享账号的 job 排队。创建、交互和弱网组保持原有独立测试进程。

游客组不需要凭据。登录组需要仓库 Secret `CLRN_IOS_CI_TEST_ACCOUNTS`（至少一个独立 iOS 测试账号），以及余额准备/创建数据所需的仓库 Secret `STAGING_TESTING_API_TOKEN`（工作流映射为运行时变量 `TESTING_API_TOKEN`）。账号池格式为 `{"accounts":[{"username":"clrnciios001","password":"实际密码","status":"ready"}]}`；只配置确实已创建的账号，禁止借用 Web/Android 并发占用的账号。账号级排队锁保证同一账号不会被多个 job 同时使用。

PR 和 master push 默认以 `compare` 运行三语言游客静态截图，以及 `ios/full/animation-gate-cases.json` 中未列入 [隔离清单](ios/full/quarantined/README.md)的 20 个英文录屏分片。牌局分片继续比较页面静态截图；每个运行中的录屏分片必须执行指定用例并产出有效 MP4。CI 产物里的 `index.html` 可直接播放。隔离的 5 组不会在 PR 中运行，CI 摘要会逐项列出，不能视为通过。动画帧数、相位、轨迹、循环变化与素材播放效果均不在当前 PR 的自动门禁中，后续方案和全部 25 组范围见 [React Native #7056](https://github.com/kevinanew/laiwan_react_native/issues/7056)。汇总检查名为 `iOS screenshot and video gate`，任一应运行分片失败、取消或未运行都会失败。

完整回归失败时，先打开 Actions 运行首页的「iOS 完整回归失败原因」摘要；其中列出失败分片、具体用例的首条错误和测试证据入口。完整堆栈、截图及录像仍保存在对应分片的产物中。

真实建房失败保留 HTTP 200 与业务 ok=true 的断言，不自动重放 POST。安全传输诊断包含建房请求序号、无参数路径、时间、响应归属及固定失败类别；HTTP 0 与界面 502 的区别、证据缺口及恢复条件见 [#22 调查记录](docs/issue-22-investigation.md)。

手动 `group=quarantined` 可只重跑隔离的 5 组，`group=animations` 可运行完整清单的旧动画断言作为诊断，两者都不作为 PR 门禁。`group=all` 包括其他业务和功能测试。静态截图基准继续保留审查来源和 SHA-256；缺少静态基准会在分配 macOS runner 前失败。录屏供人工观看，不自动批准新动画基准。

验证支持诊断的候选包时，在「iOS 完整回归」手动选择 `group=pr`、`animation_case=animation-1`、`locale=en` 和 `mode=smoke`，同时填写 `launch_animation_release` 和 `launch_animation_sha`。该用例在冷启动前清除上一轮诊断，在 Staging 提示仍待确认时核对原生品牌目标、实际动画进度和终态，并保留同一冷启动的原始录屏。代理确认本次冷启动确实发出了健康检查请求，测试结束时释放代理暂缓。默认回归沿用部署记录和既有截图、录屏门禁。

完整回归的参考图只使用 `ios/snapshots/v1/<module>/<page>/<state>/ios/iphone16-ios18.5/<locale>/<kind>/<sample>.png`，可被 `laiwan_screenshot` 直接读取。已通过的 `smoke` CI 报告也可用 `node ios/full/export-candidates.mjs <新目录> <下载后的 artifact 目录>...` 导出真实候选；工具核对所有测试通过、同一 Release 与每张 PNG，并标记 `unreviewed`。逐图审查后将候选的 `v1/` 放入 `ios/snapshots/v1/`；PR 的 `compare` 会自动运行，缺少基准会在分配 macOS runner 前失败。当前 Staging 提示卡 CTA 被遮挡属于已记录的发布包布局缺陷，保存其真实参考图不代表认可该布局。

PR 游客矩阵现在要求 **64 张本轮静态截图**（英文页面 18 / 启动 6，简中和繁中各页面 18 / 启动 2）。独立验收清单同时核对基准预检、实际测试身份及报告附件；缺图、缺录屏、测试删除/跳过、损坏 PNG 或附件文件丢失都会失败。不能通过只删 `review.json` 条目让缺失基准通过预检。登录业务组不包含在这 77 张游客截图内。

本轮截图在每个 job 的 Summary 中提供下载入口，产物名为 `ios-current-screenshots-<语言>-<分片>-<attempt>`。解压后打开 `index.html` 可逐图查看，`v1/` 可供截图中心读取，`manifest.json` 记录本轮 CI、发布包及原图 SHA-256。`compare` 使用已有基准并发布新采集结果，不会自动改写仓库基准；所以 PR 文件差异中不一定有新增 PNG。手动导出也支持 compare 转场中没有 `.png` 后缀的关键帧，以及 Actions 实际下载的目录结构。

全量覆盖契约按三语言核对 Web 的 91 个流程/260 个状态；五个下载帮助页面只有 Web/Android 自托管渠道具有入口，iOS 验证入口不存在，其余 86 个流程/255 个状态均关联实际注册的三语原生测试。21 项动画关联实际注册的原生执行入口。英文升级提示以真实动态关键帧替代同名静态图；Web 分享复制确认框映射为 iOS 系统分享面板的显示、选项和取消。游客搜索动画统一使用英文并验证关闭后重开，保留匹配面板入场和独立品牌淡入检查，保存原始录屏与关键帧。类型与 `--list` 检查只证明代码和登记完整，不能代替实际运行。详细映射和限制见 [覆盖说明](docs/coverage.md)。 新增的俱乐部有牌局场景由 mitmproxy 在该用例中提供固定数据，仍需从 iPhone 16 / iOS 18.5 的 reference 运行采集并审查三语言原生图片。

短动画必须在原生录像中找到符合已审查轨迹的真实中间帧，整段视频帧数多并不足以证明动画被采全。`*-reviewed-middle-comparison` 附件记录候选帧时戳、与首尾的归一化像素距离、空间比较和逐项拒绝原因；这些距离不是透明度或动画时间百分比。缺失中间相位仍然失败，不自动放宽阈值、不自动重跑，也不把接近终态的帧更新为新基准。录屏缺相位本身不能区分采集丢帧和应用绘制跳变，须结合真实录像及复现定位。

英文搜索已通过 XCTest 原生录屏的独立 CI compare（运行 39466032732），沿用原有六张基准和比较阈值。搜索、老虎机、选玩法抽屉和系统分享面板显式选择 XCTest 采集；记录请求帧率和实际编码时戳，原始 MOV 保留并无损封装为 MP4。请求 60 fps 不等于保证每秒都有 60 个不同画面，仍须通过真实首尾和中间相位断言。

### iOS 录像与关键帧

短时提示先开始原生录屏，再单次触发操作；从同一原片按实际媒体时间选择三张稳定可见的关键帧，
停止录制后用本地 Vision 识别所选图片中的提示文案，验证未遮罩像素与既有基准。
全图和提示区域独立沿用截图的单通道容差 12、超差像素不超过 0.5%，稳定时长仍须至少 250 毫秒。完整视频保留供回看，不延长提示、不补帧或修正倒退时间戳。
原片的重复、回退时间戳保留在诊断中；候选图片只按原始帧序选择时间严格递增的真实帧。
清单记录关键帧的媒体时间与原始帧序，所需起点、中间状态、终点或可见稳定时长缺失仍失败。

每个有报告的 CI 分片（含失败运行）导出 `ios-video-evidence-*` 产物，包含 MP4、关键帧 PNG、
`manifest.json` 和构建身份。下载后解压到 `clrn-pg/ios/artifacts/video-evidence/<运行编号>-<分片>/`，
在 Laiwan Screenshot 中点击“测试录像”即可播放、拖动和下载原片。清单标明各项测试状态；
普通预览帧与参与图像断言的关键帧分别展示，均不会自动批准为基准。完整原始 MOV 仍保留在测试产物中。
