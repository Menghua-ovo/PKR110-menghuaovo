# 更新日志

本文件由 release workflow 自动提取对应版本段落，写入 GitHub Release 的说明。

格式要求：每个版本用 `## V<版本号>` 开头，下一版本或文件末尾结束。

---

## V2.1.1

`versionCode=20101`

### 变更

- **配置键重命名**：`PPS_55W_ENABLE` → `PPS_5A_ENABLE`。键名与实际行为对齐（3A 放开到 5A），不再用「55W」当功能名。
  - **旧配置自动迁移**：`conf_set_var()` 读入时把旧键映射到新键，老用户的 `menghua_ace5pro.conf` 无需改动即可继续工作。
  - 仅改名，行为与默认值完全不变（默认 `1`，即放开 5A）。

### 新增：可选 APK 外壳

模块本身保持不变，APK 只是给 WebUI 套一层原生壳，**纯体验优化，不改变任何功能**。

- **解决什么**：原先必须打开 KernelSU/SukiSU 管理器 → 模块列表 → 点「打开」才能进 WebUI，每次操作绕三层。现在桌面直接点图标进入，可加桌面快捷方式、可后台常驻。
- **怎么工作**：APK 启动时检查 root，把模块的 `webroot/` 复制到应用私有目录，用系统 WebView 加载；同时注入 `window.ksu` 的等价实现（`su` 驱动），**WebUI 源码一行未改**。所有实际执行仍由模块的 `bin/menhua_ace5pro_webui.sh` 完成，APK 不参与任何控制逻辑。
- **前置条件**：需先在 SukiSU/KernelSU 中给「梦华工具箱」授予 root。SukiSU 的 root 隐藏会让未授权应用完全看不到 `su`，这是正常行为。
- **技术实现**：复用单个 `su` 进程（非每条命令 fork），哨兵字符串分隔输出与退出码，看门狗线程负责超时强杀；系统栏 insets 注入、返回键接管（优先关弹层）、外链跳浏览器。无 Gradle 构建，`aapt2 + javac + d8 + zipalign + apksigner` 直出，体积 173 KB。
- **实机验证**（一加 Ace 5 Pro / ColorOS 17）：状态页实时功率、SOC、温区、触控 240Hz、ZRAM、后台服务 PID 全部正常刷新；配置页、诊断页、设置页导航正常。
- **踩到并修掉的三个坑**：① 应用进程 PATH 看不到 `/system/bin/su` → 改为依次尝试 6 个绝对路径；② root 复制的文件属主是 `root:root`、权限 700，应用自己读不到 → 复制后 `chown` 回应用 uid；③ 资源缺失时只报 `ERR_HTTP_RESPONSE_CODE_FAILURE` → 改为返回中文提示页并加「重试」按钮。

### 文档

- 全项目统一表述：功能名用「5A PPS」，「约 55W」仅作为功率换算保留。
- `customize.sh` 安装提示、`dtbo/README.md`、`conf` 注释同步更新。
- 新增 `apk/` 源码目录与跨平台构建脚本，release 同时附带模块 ZIP 与 APK。

---

## V2.1.0

`versionCode=20100`

### 新增功能

- **亮屏快充** —— 接管 `WIRED_FCC` 投票，解除原厂亮屏 7~9W 限流。亮屏 / 息屏电流上限分别可调（默认 8000 / 13700 mA），默认关闭；上限设为 `>=13700` 时自动清除 force 交还原厂。需要系统存在 `WIRED_FCC` 节点与 `debug.tracing.screen_state`，缺失时静默跳过、不影响充电。
- **「2.8V 关机截止」升级为「解容」** —— 软件关机电压（`GAUGE_SHUTDOWN_VOLTAGE`）与电量计截止电压（`GAUGE_TERM_VOLTAGE`）拆成两个**独立可调**值，可只压低其中一个。原厂均 3100mV，默认 2800mV。旧配置键 `SHUTDOWN_VOLTAGE` 自动迁移为两者同值。电池卡片与「全部数据」弹层同步展示双电压。
- **触控「按应用自动切换」** —— 可设全局档（`TOUCH_RATE_GLOBAL`），也可按应用指定采样率；前台应用命中规则时自动切换，未命中回落全局档。规则支持增删改，规则行可点击直接改采样率。
- **新增「应用选择器」** —— 从本机已安装应用中选择（支持按应用名或包名搜索），不再需要手输包名。内置常见应用名称映射，选中时自动记录到 `app_names.conf`。

### 界面

- 2% 防超级省电取消折叠
- 充电卡片新增「亮屏上限（FCC）」状态项
- 充电会话详情弹层上下留白，不再顶到状态栏
- Material 3 修复分段控件换行（ZRAM 6 档）与自定义输入行对齐

### 修复

- 表单倍率错误导致电流值保存后回落默认值
- 触控规则命令参数下标错误导致关键词不生效
- 应用列表超长被截断导致部分应用搜不到（改为后端关键词搜索）

### 安装

1. 下载下方 ZIP
2. KernelSU / SukiSU / Magisk 管理器 → 模块 → 从本地安装
3. 重启生效

### 解锁 5A PPS / 屏幕刷新率 OC

需额外刷入修改版 dtbo：[ace5pro-dtbo-tweaker](https://github.com/Menghua-ovo/ace5pro-dtbo-tweaker)（全程不需要禁用 AVB 验证）

> 原机 PPS 限 3A（约 33W），解锁后 5A（约 55W）。SuperVOOC 提速靠模块 ko 的 `warm_hook`，与 dtbo 无关。

---

## V2.0.0

`versionCode=20000`

四页 WebUI 与双风格版。

- WebUI 重构为四页导航（状态 / 配置 / 诊断 / 设置）
- 状态页新增实时功率曲线（240 点 / 10 分钟）与电池卡片（实时状态 + 健康度，含「全部数据」弹层）
- 状态页按语义重新分类为模块状态 / 电池 / 充电 / 温控
- 新增双界面风格 `MIUIX`（默认）与 `Material 3`，各含亮暗双版本，风格与亮暗独立调节并持久化
- 新增自定义强调色（6 色块 + 取色器 + `#RRGGBB` 输入 + 重置）
- 新增媒体音量总阶数（15 / 30 / 50 或 5–100）与 ZRAM 内存压缩（算法自动检测 + 容量预设 / 自定义）
- 新增 2% 防超级省电（默认关闭）
- 安装脚本自动合并并移除独立音量模块、独立内存压缩模块与解容辅助模块
- 集成模块管理器横幅；外链改为优先唤起本机应用
- 诊断页移除重复的曲线预览图，改为入口按钮

---

## V1.1.0

`versionCode=10100`

MHT 品牌与触控整合版。

- 仓库更名为 `ace5pro-menghua-tool`，模块 ID 改为 `menghua_ace5pro`
- 内部脚本、配置、日志、CSV、锁文件与 WebUI 品牌 / 路径全部改为 `menghua_ace5pro_*`
- 集成 `touch_policy`：4 个触控 XML 开机 bind mount（失败回退 overlayfs）、采样率 120 / 240 / 360Hz 与 60–1000Hz 自定义
- 安装脚本迁移旧 `pkr110_menghuaovo` / `cvchg` 配置与历史记录，并合并 / 移除独立触控模块
- 保留 5A PPS、4560mV 性能档、2.8V 关机、智能温控与旁路让渡

---

## V1.0.0

`versionCode=10000`

`PKR110-menghuaovo` 首个发布版。

- 显示名、WebUI、README、安装提示统一为 `PKR110-menghuaovo`，模块 ID / 路径为 `pkr110_menghuaovo`
- 实机验证 5A PPS：模块新增 `PPS_5A_ENABLE` 开关并叠加原厂 41/43°C 温度档
- 默认包络 `SETPOINT=4560mV`、`PPS_SETPOINT=4550mV`、`FAILSAFE=4575mV`、`THERMAL_TARGET=50.0°C`
- 2.8V 关机 / 终止电压改为 WebUI 明确开关，固定 `2800mV`
- 删除壳温注入、Timer Reset 参数、旁路强制 Buck 与无关进阶项
- WebUI 修正 `PPS_CAP_MAX` 上限为 5000，新增 5A 状态徽标与 `PPS_CAP_EFF` 显示

---

更早的历史（v1.24.x 及以前）见 git log。
