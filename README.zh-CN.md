# <img src="docs/foldot.svg" width="40" height="40" alt=""> Foldot Server

**Unfold your ideas.** The open-source canvas you can build on.

已有本地克隆可以用以下命令更新远端地址。 `git remote set-url origin https://github.com/foldot/foldot-server.git`

[英文协议与部署说明](README.md) · [完整画板](https://github.com/foldot/foldot/blob/main/README.zh-CN.md) · [产品路线与开源边界](https://github.com/foldot/foldot/blob/main/docs/roadmap.zh-CN.md)

Foldot 的单进程协作服务使用 WebSocket 同步 Loro 更新，用 SQLite 保存检查点、版本以及 `foldot.board/1` 的对象、属性和关系。协作后端保持 MIT 开源，完整自托管无需付费组件。

## 原地换形

流程图形换形时保留实体 ID，快照、实体类型和关系仍在一次事务中提交。八种图形都可以关联文字样式。若一人把星形换成椭圆，另一人同时调整尖角，椭圆投影会忽略星形特有参数，历史中仍能恢复。导入文件仍按声明的图形类型校验。

沿用 `foldot.board/1`，无需数据库迁移。协作使用绑定文字样式的多边形时，请同步升级画板、SDK 和后端，旧版本可能拒绝此类关联。

## 复核设计图层

main 版新增可选的 `designChange` 属性。`moved` 表示原始图层换了父画框，副本在确认前保持原位置。`removed` 表示原始图层已删除，副本已解除实例关联。服务端校验标记并保存在实体上，在线评审数据会移除标记。一次确认的批量变更仍通过同一事务写入图谱和快照。

沿用 `foldot.board/1`。共享带待处理变更的画板前，请同步升级编辑器、SDK 和服务端，旧版无法读取新字段。

## 跟随屏幕布局

main 版为已有 `instanceOf` 关系上的实例增加可选的 `layoutLink` 属性。空对象表示跟随所有适用的布局字段，本地覆盖的 `x`、`y`、`width`、`height`、`angle` 分别保存数值。分支按钮还可以记录 1 至 11 的 `above`，表示它下方有几个按钮。写入前会校验字段和值。

样板上的一次位置变化可能影响其他页面。包含此属性的房间按 SDK 规则重新计算坐标，SQLite 同时保存生效坐标、本地覆盖和协作快照。其他房间通过部分索引继续使用增量写入。评审数据去除布局和实例关联。沿用 `foldot.board/1`，启用前请将编辑器、SDK 和服务端同步到配套 main 版本。旧版无法读取该可选字段。

## 从便签更新原型

在 main 版，画框通过 `sourceNote` 引用同页便签，同组其他画框通过 `storyRoot` 引用起始画框。SQLite 沿用已有关系表。文字、按钮和色块的 `storySlot` 属性记录角色及上次生成的值，以便识别手改内容。服务端按共享的 `foldot.board/1` 校验引用、类型和范围。删除便签只解除来源关系，保留画框。完整快照含来源与旧值，评审投影剔除这些字段，仍会展示可见便签。协作请使用配套的 main 版本。[SDK 用法](https://github.com/foldot/foldot-sdk#update-from-notes)

## 连接线弯曲度

main 上的连接线通过可选数值属性 `bend` 保存手动调整的弯曲度，范围为 −10000 至 10000。属性缺省时自动分流。端点沿用已有的 `from` 和 `to` 关系。SQLite 同时保存属性和快照，客户端根据图形计算端点、曲线和标签位置。旧版本可能拒绝带该属性的画板，使用前请一起升级客户端和服务端。

颜色、粗细、线型和箭头模式同样作为连线属性保存。无效的线型或箭头配置会在提交前被拒绝，快照和关系保持不变。

## 单独设置连线两端的样式

main 版在 wire 对象上独立存储可选的 `startTip`、`endTip`。两端都可以选 none、open、arrow、triangle、diamond、circle 或 bar。未设置时沿用原有 `arrowheads` 预设。只改标记时，from 和 to 关系不变。非法取值或在其他对象上填写这些属性会被拒绝。沿用 `foldot.board/1`，旧画板无需改写，协作时请一起升级三端。alpha.80 尚不支持新属性。[SDK 示例](https://github.com/foldot/foldot-sdk#style-each-end-of-a-connector)

## 自定义轮廓位置

main 允许在已有 `fromPort` 或 `toPort` 属性中保存 `{u,v}`。对象仅含两个 0 至 1 的有限数值。每个端点上的坐标作为一组同步，两端可独立编辑。原有四个边名和自动落点保持兼容。SQLite 记录、二进制快照和评审图谱仍沿用原有端点关系。使用前请同步升级三端。

## 固定连线端点

main 版用可选连线属性 `fromPort`、`toPort` 保存 top、right、bottom 或 left。端点对象仍由 from、to 关系标识。移动或旋转卡片时只需更新卡片本身，客户端会计算落点。非连线对象上的这些属性和不合法的边名称会被拒绝。共享前请将三端一起升级。

## 连线自动避障

main 使用连线的可选布尔属性 `autoRoute` 保存开关。移动卡片时只更新卡片几何数据，临时路线由客户端根据可见对象计算。服务端拒绝类型错误和非连线对象上的该属性。协作与在线评审请一起升级三端，alpha.80 尚未支持。

## 多点连线的持久化

main 在连线实体上增加两个可选属性。`waypoints` 保存相对两端中点的 1 至 32 对偏移坐标，`labelPercent` 保存 5 至 95 的整数百分比。两者沿用既有图谱、快照和评审数据，端点关系无需变更。点列表整体同步。alpha.80 不识别这些属性，升级前请先备份并确认所有客户端版本。

## 本地运行

部署完整画板请使用[前端仓库的 Compose 配置](https://github.com/foldot/foldot#self-host-with-collaboration)。要单独运行服务端，在本仓库使用 Node.js 22.18+ 或 24。

~~~sh
npm ci
npm test
npm start
~~~

默认监听 127.0.0.1 的 8787 端口。访问 [健康检查](http://127.0.0.1:8787/health) 应返回 ok。持久化目录默认为 ./data。可通过 HOST、PORT、DATA_DIR 和 ORIGIN 配置。Node 的内置 SQLite 模块可能输出实验性提示。

## 共享前请确认

- 适用于小型可信团队。编辑链接允许修改整张画板并管理查看链接。查看链接会发送所有可见页面与原始图片，包括裁剪区域外的像素。撤销无法收回已下载的内容。
- 快照与更新上限为 16 MiB。请持久化并备份数据目录。面向外部部署时需另行配置 TLS、身份验证、限流和存储配额。服务未内置账户和按用户分配的角色。
- 画板和服务端应配套升级。升级前请先备份数据目录。可选用配套的 [alpha.80 预发布包](https://github.com/foldot/foldot-server/releases/tag/v0.1.0-alpha.80)，或一起从 main 构建。

便签生成的原型沿用画框、文字、按钮和目标关系同步。在线评审与离线演示共用 SDK 的 `reviewDocument` 过滤逻辑，离线演示额外限定为当前页的可见画框。HTML 在本机导出。撤销查看链接无法收回已下载的文件。

命名流程使用画框属性 `flowName` 和既有的 `to` 关系，沿用同一套 SQLite 读写。在线评审会提供可见画框的流程名。链接中的流程 ID 只改变打开位置，仍可查看所有可见页面。撤销查看链接会同时停用该链接下的流程入口。使用前请同步升级编辑器和服务端。

原型过渡使用 interaction 内的 transition 属性，目标仍由 to 关系记录。服务端在写入前校验效果、时长和缓动。评审时若目标隐藏，会同时省略该目标和交互设置。动画播放进度只存在于查看者本机。新版数据需要配套的编辑器和服务端。

智能动画使用已有画框和图层的 name、interaction 属性与 to 关系。smart 只用于 navigate，服务端会拒绝在 overlay 或 swap 上配置该效果。评审端使用可见图层的名称匹配，离线演示使用编辑器生成的匿名编号。逐帧状态只存在于播放器。

## 原型变量的持久化

main 沿用 `foldot.board/1` 和现有 SQLite 表。变量是带名称、初值的 variable 实体。assignVariable、displayVariable、testVariable 分别指向写入、显示和比较的变量。to 和 otherwise 分别指向匹配和不匹配时进入的画框。点击时先写入再判断。

房间存储作者配置的初值和规则。访客的选择仅在各自播放器里生效。在线评审仅带出可见内容引用的变量，替换变量名，保留稳定 ID。初值、赋值和比较内容可读，请避免填写敏感信息。任一目标隐藏后，评审中会移除这条条件跳转。使用前请把三个项目同步升级到 main。

运行 `npm test` 可检查数据库里的对象、关系、快照恢复和无效写入回滚。

## 多步操作和格式升级

多步操作和条件列表各自最多 16 条。第一条继续使用原有关系，后续使用 `assignVariable:1`、`testVariable:1` 等带序号的关系，属性保留运算符、数值、顺序及 all 或 any。变量实体可以保存布尔显示文案。两组列表独立同步，同一列表同时修改时整体合并。查看者和作者试填的数值都留在本机。

升级前先备份数据，保留原来的卷和 Compose 项目名。当前契约为 `foldot.board/1`。旧版 v1 房间在读取时校验，下一次成功写入后更新契约名称。历史版本保留原始内容，读取时转换为当前格式。
