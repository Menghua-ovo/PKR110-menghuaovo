# 梦华 Ace 5 Pro 工具箱（Menghua Tool for Ace 5 Pro / MHT）

- **当前版本**：`V2.1.0`（`versionCode=20100`）
- **适用环境**：一加 Ace 5 Pro（`PKR110` / ColorOS 15–17 / KernelSU & Magisk）
- **作者**：酷安@使一颗心免于哀伤_ / GitHub@Menghua-ovo
- **源码与致谢**：本模块恒压充电部分基于 [`aapplle/op13-cvchg`](https://github.com/aapplle/op13-cvchg)（原作者 `aapplle`）适配，遵循 GPL-2.0；一加 Ace 5 Pro 适配、实时功率曲线与充电监控、触控采样率优化、媒体音量总阶数、ZRAM 内存压缩、解容、2% 防超级省电及后续维护由 [酷安@使一颗心免于哀伤_ / GitHub@Menghua-ovo](https://www.coolapk.com/u/2890594) / [GitHub@Menghua-ovo](https://github.com/Menghua-ovo) 完成。
- **内置组件**：恒压充电与协议控制、亮屏快充限流、充电监控与实时功率曲线、解容（双电压独立可调）、触控采样率优化（支持按应用切换）、媒体音量总阶数、ZRAM 内存压缩、2% 防超级省电、模块管理界面。
- **本版重点（V2.1.0）**：① 新增**亮屏快充**——接管 `WIRED_FCC` 投票，解除原厂亮屏 7~9W 限流，可分别设定亮屏 / 息屏电流上限；② **解容升级**——软件关机电压与电量计截止电压拆成两个独立可调值（原厂均 3100mV）；③ **触控采样率支持按应用自动切换**，内置常见应用名称映射并可自行增补；④ 诊断页充电会话还原为原版下拉 + 详情曲线；⑤ 资源引用加时间戳版本号，改版后 WebUI 不再吃缓存。

## 功能一览

> 一张表看完这个模块能做什么、能改到什么范围。详细说明见下方各章节。

| 分类 | 功能 | 范围 / 说明 |
|---|---|---|
| ⚡ **充电** | 闭环恒压充电 | `SETPOINT` 4300–4585 mV，PID 三参各 0–100 |
| | 解锁 5A PPS 快充 | **原机 3A / 约 33W** → **解锁 5A / 约 55W**（`PPS_CAP_MAX` 500–5000 mA）—— **硬前提：需刷入修改版 dtbo** |
| | 公版 UFCS 7A 快充 | **原机 5A / 约 55W** → **解锁 7A**（`CAP_MAX=13700 mA` 不主动限制，由充电器协商）—— **需刷入修改版 dtbo**。官方原装 100W 头走私有 UFCS（约 11V/9.1A），模块同样接管、无需解锁 |
| | 亮屏快充 | `BRIGHT_SCREEN_CAP_MAX` 亮屏上限 / `SCREEN_OFF_CAP_MAX` 息屏上限，接管 `WIRED_FCC` 投票，解除原厂亮屏 7~9W 限流 |
| | 闭环温控 | `THERMAL_TARGET` 30.0–50.0 ℃；最低电流 300–2000 mA |
| | 高温交还原厂 | `ENGAGE_MAX_TEMP` 35.0–50.0 ℃，带滞回恢复 |
| | 协议独立开关 | UFCS / VOOC / PPS 各自可关（三者不可全关） |
| | 起始爬升 | `RAMP_COARSE_MA` 0–2000 mA/拍，0 = 关闭粗调 |
| | 满充终止 | 100–3000 mA / 90–100% SOC / 连续 1–10 拍 |
| | 过压三重保护 | `VOL_MAX` → `HARD_RED` → `FAILSAFE` 锁存 |
| | 重接管熔断 | `MAX_REENGAGE` 0–10 次（0 = 首次掉线即熔断） |
| | 槽位保护 | `SOC_CV_ONLY` / `VBAT_CV_ONLY` 双条件 |
| 🔋 **电源** | 解容（关机 / 截止电压） | 软件关机电压 `GAUGE_SHUTDOWN_VOLTAGE` 与电量计截止电压 `GAUGE_TERM_VOLTAGE` 各自可调，默认 `2800`（原厂 3100），可开关。走 votable 动态下发，随时可回收 |
| | 2% 防超级省电 | 分档轮询 3s / 10s / 120s / 240s，自动恢复 |
| 👆 **触控** | 采样率 | 120 / 240 / 360 快捷 + 60–1000 Hz 自定义 |
| | 按应用切换 | 前台应用命中规则时自动切到指定采样率；规则可增删改，应用名可搜索 |
| | 触控 XML | 4 个文件 bind mount，失败回退 overlayfs |
| 🔊 **音频** | 媒体音量档数 | 15 / 30 / 50 快捷 + 5–100 自定义（重启生效） |
| 🧠 **内存** | ZRAM 压缩 | 算法自动检测（lzo / lz4 / zstd…），容量 256–32768 MB |
| 🎨 **界面** | WebUI | MIUIX / Material 3 双风格，亮暗色独立调节，自定义强调色 |
| | 实时功率曲线 | 充电监控与可视化 |
| ⚙️ **内核钩子** | 满充票拦截 | 需 ko，不可用时自动降级为纯用户态控流 |
| | 阶梯末档改写 | 需 ko，margin 0–40 mV |

### 📊 只刷模块 vs 模块 + DTBO

**这是最容易踩坑的地方 —— 模块本身不能突破硬件上限。**

| 能力 | 只刷模块 | 模块 + 修改版 dtbo |
|---|:---:|:---:|
| 恒压充电 / 闭环温控 / 高温交还 | ✅ | ✅ |
| 解容 / 亮屏快充 / 2% 防省电 | ✅ | ✅ |
| 触控采样率 / 媒体音量 / ZRAM | ✅ | ✅ |
| 实时功率曲线 / WebUI | ✅ | ✅ |
| **PPS 3A → 5A** | ❌ **原机 3A（约 33W）** | ✅ **5A（约 55W）** |
| **公版 UFCS 5A → 7A** | ❌ **原机 5A（约 55W）** | ✅ **7A**（由充电器协商） |
| 官方原装 100W 头 | ✅ 私有协议 9.1A 照常 | ✅ 模块同样接管 |
| **SuperVOOC 提速** | ❌ | ✅ |


> ### 🔗 配对项目：ace5pro-dtbo-tweaker
>
> **想解锁 5A PPS / 公版 UFCS 7A / SuperVOOC 提速，必须刷这个 dtbo 工具。**（官方原装 100W 头本身是私有协议，不需要它）
>
> 👉 **<https://github.com/Menghua-ovo/ace5pro-dtbo-tweaker>**
>
> 它在 DTBO 层放开 `curr_max_ma`、`pps_ibat_over_*`、`pps_full_normal_*` 等硬件上限；
> 本模块负责运行时控流与温度保护。**两者配合才能稳定跑满 5A。**
>
> 支持 ColorOS 15 / 16 / 17，免禁 AVB，可直接从 OTA 包提取 dtbo。

> **为什么？** 模块负责「运行时控流」，DTBO 负责「放开硬件上限」，两者分工不重叠。
>
> 只刷模块时：**PPS 停在原机 3A**（约 33W），**公版 UFCS 停在原机 5A**（约 55W）。原厂在 DT 层写死了 PPS / UFCS 各自的 `curr_max_ma`，同时 PPS 还叠加 `pps_ibat_over_*` 过流保护与 `pps_full_normal_*` 满充判据，都会提前打断大电流请求。
>
> 修改版 dtbo 获取：[**ace5pro-dtbo-tweaker**](https://github.com/Menghua-ovo/ace5pro-dtbo-tweaker)（支持 ColorOS 15 / 16 / 17）

---

> **一加 Ace 5 Pro 适配说明（必读）**
> - 本包默认按 Ace 5 Pro 性能档配置：UFCS 目标 `4560mV`、PPS 目标 `4550mV`、`FAILSAFE=4575mV`、`PPS_CAP_MAX=5000mA`、温控目标 `50.0°C`。
> - **解锁 5A PPS**：原机上限 **3A（约 33W）**；`PPS_55W_ENABLE=1`（键名沿用历史，实际含义是「放开 5A」）时模块允许 PPS 请求 5000mA（**5A，约 55W**），并按原厂温度档限流：电池 `<41.0°C` 5000mA、`41.0–42.9°C` 3000mA、`>=43.0°C` 2000mA；关闭开关则硬封顶 3000mA（约 33W）。**解锁 5A PPS 的硬前提是已刷入修改版 dtbo**（`pps_ibat_over_*=6400`、`pps_full_normal_*_vbat=4560/4580`，并放开 PPS 侧 `curr_max_ma`）。只刷模块时，5A 请求会被原厂 `pps_ibat_over_*`（4400mA）与 `pps_full_normal_*`（4500/4540mV）提前打断，无法稳定 5A。
> - `bin/menghua_ace5pro_power_policy.ko` 源自一加 13（`PJZ110`）的 `6.6.118-4k` 构建，已在本机 Ace 5 Pro `6.6.118-android15-8-g9bc34d5b0c79-abogki537459655-4k`（`PKR110_17.0.0.101(CN01)`）实测加载成功，`puc_stat` 的 `kprobe_ok=1`、`poisoned=0`，full/ladder/warm/pdo 四类钩子可用。`service.sh` 闸门为 `6.6.118*`，加载后再以 `puc_stat` 判定；其他内核或探针异常会自动降级为纯用户态控充。
> - **解容（关机 / 截止电压）**：通过 `/proc/oplus-votable/{GAUGE_SHUTDOWN_VOLTAGE,GAUGE_TERM_VOLTAGE,TARGET_SHUTDOWN_VOLTAGE,TARGET_TERM_VOLTAGE}` 分别写入 `force_val` + `force_active=1`，覆盖原厂 3.1V 投票。`GAUGE_SHUTDOWN_VOLTAGE`（软件关机）与 `GAUGE_TERM_VOLTAGE`（电量计截止）是两个独立可调值，默认均 `2800mV`，下限建议不低于 `2500mV`；`SHUTDOWN_ENABLE=0`、停服或卸载时自动清除 force 恢复原厂。
> - 无可用 `menghua_ace5pro_power_policy.ko` 时仍保留纯用户态控充：UFCS/PPS 恒压调流、闭环温控、50°C 高温退回、旁路让渡、协议开关、WebUI 与曲线记录；此时自动关闭 5A、把 PPS 压到 `4480mV/3000mA`、UFCS 压到 `<=4500mV`、温控压到 `43.0°C`，不会阻塞充电或写坏原厂节点。

---

## 一加 Ace 5 Pro 关键规格与适配差异

| 项目 | 一加 13（原版） | 一加 Ace 5 Pro（本包） |
|---|---|---|
| 型号 | PJZ110 | PKR110 |
| 电池 | 2×3000mAh / 7.64V / 6000mAh 等效 | 2×3050mAh / 7.66V / 6100mAh 等效 |
| 有线快充 | 100W SUPERVOOC | 100W SUPERVOOC |
| 三方 UFCS/PPS 原厂策略 | 非认证头最高 44W | **PPS 3A（约 33W）/ 公版 UFCS 5A（约 55W）** |
| 本模块 PPS 默认 | — | `PPS_CAP_MAX=5000mA`（**5A / 约 55W**）+ `PPS_55W_ENABLE=1`；原机 3A，已刷修改版 dtbo 后可稳定 5A |
| 本模块 UFCS 默认 | — | `CAP_MAX=13700mA` 不主动限制，实际由充电器投票：**公版 UFCS 原机 5A → 解锁 7A**（需修改版 dtbo）；**官方原装 100W 头走私有 UFCS 约 11V/9.1A**，模块同样接管 |
| 原厂 PPS 满充参考 | 三方组 4500mV | 原 DT `pps_full_normal_hw_vbat=4540mV`；修改版 dtbo 已改为 `sw/hw=4560/4580` |
| 旁路供电 | 支持 | 支持 |
| 内核 | 6.6.118 系列 | 6.6.118 系列（`PKR110_17.0.0.101` 实测通过） |

> 电压均为**单芯 mV**；整包功率 = `2 × 单芯电压 × 电池电流`。Ace 5 Pro 为 2S 双电芯，本包使用原性能档 `4560mV` 单芯包络；若更换为其他电芯体系或原厂固件策略变化，请自行下调 `SETPOINT/PPS_SETPOINT/FV_TARGET` 并保持 `FAILSAFE` 高于目标 10–15mV。

### 5A DTBO 前置条件、AVB 与恢复

修改版 dtbo 只做**原地属性值替换**，保持 FDT 结构、条目顺序与容器大小不变；修改后用设备端 `obk` 以自定义 AVB key 重签，并校验嵌入 vbmeta 的 DTBO hash。已验证的 A 槽镜像可正常开机，顶层 `vbmeta_a` 不包含 DTBO hash，因此风险主要在 DTBO 本身而非 vbmeta 链。

#### 需要禁用 AVB 吗？

**在当前 PKR110 固件和本包提供的已重签 DTBO 下，不需要全局禁用 AVB。** 整个流程没有执行 `fastboot --disable-verity` / `--disable-verification`，也没有刷空 `vbmeta`。已验证的路径是：

1. **Bootloader 已解锁**（`fastboot getvar unlocked` = `yes`），允许刷入自定义签名镜像。
2. **DTBO 已用自定义 AVB key 重签**：通过设备端 `obk avb sign` 生成 `dtbo_a_final_signed.img`，DTBO 自身的 AVB footer/hash 自洽。
3. **顶层 `vbmeta_a` 不包含 DTBO hash**：已核对当前固件，因此不会触发 vbmeta 链对 DTBO 的校验失败。
4. **实机已验证**：刷入后正常开机，`sys.boot_completed=1`，`dmesg` 已确认 `normal_current=5000`、`pps_ibat_over_*=6400`、`pps_full_normal_*=4560/4580` 生效。

注意事项：

- 仅适用于 `PKR110_17.0.0.101(CN01)` 对应固件；其他版本请先确认其顶层 `vbmeta` 是否包含 DTBO hash。
- Bootloader 必须保持解锁；回锁会校验失败。
- 如果某固件的 `vbmeta` 包含 DTBO 摘要，就不能只刷 DTBO，需要同步处理 `vbmeta`；**不建议把“禁用 AVB”作为常规方案**。
- OTA 前恢复原厂 DTBO；B 槽需按相同流程用 `obk` 重签后再刷。

- **必须满足**：Bootloader 已解锁；已备份原机 `dtbo_a` / `dtbo_b`；了解改分区后 OTA 可能失败、需先恢复原厂 DTBO。
- **刷入 A 槽**（fastboot）：
  ```bash
  adb reboot bootloader
  fastboot flash dtbo_a dtbo_a_final_signed.img
  fastboot reboot
  ```
- **恢复原厂 A 槽**（任选一种）：
  ```bash
  fastboot flash dtbo_a dtbo_a_stock_signed.img
  # 或使用完整备份
  fastboot flash dtbo_a dtbo_a_full.img
  ```
  进入系统后用 `adb shell su -c 'dd if=/sdcard/dtbo_a_stock_signed.img of=/dev/block/by-name/dtbo_a'` 也可恢复（写前确认槽位）。
- **B 槽**：`dtbo_b_final_data.img` 为同规则数据镜像，需按当前槽位签名后刷入；跨槽 OTA/切槽前务必确认目标槽 DTBO 与期望一致。
- **验证生效**：`adb shell su -c 'dmesg | grep -E "normal_current|pps_ibat_over|pps_full_normal"'` 应看到 `normal_current=5000`、`pps_ibat_over_oplus/third=6400`、`pps_full_normal_*_vbat=4560/4580`。
- **回滚安全**：模块侧 `PPS_55W_ENABLE=0` 可立即把 PPS 封顶 3000mA；即使 DTBO 保留 5A 能力，不开启开关也不会主动请求 5A。

---

## 触控优化（`touch_policy`）

- **触控 XML**：模块内 `touch/odm/firmware/tp/24811/` 放置 4 个 XML（`sys_edge_touch_config.xml`、`sys_touch_algo_feature_config.xml`、`sys_touch_function_feature_config.xml`、`sys_touch_scene_config.xml`），与已实机验证的触控模块 V1.1.1 同源。`post-fs-data.sh` 在开机早期按 `TOUCH_ENABLE` 逐文件 bind mount 到 `/odm/firmware/tp/24811`；单文件 bind 全部失败时回退 overlayfs 整目录挂载，日志写入 `logs/touch-mount.log`。模块不修改系统分区，卸载或关闭后重启即恢复原厂 XML。
- **采样率写入**：`bin/menghua_ace5pro_touch_policy.sh` 每 2 秒检查配置并写入 `touchHidlTest` 寄存器：`0 24 0`、`0 25 100`、`0 182 <rate>`、`0 183 1`、`0 184 1`；关闭时恢复 `0 182 120`、`0 183 0`、`0 184 0`。脚本按 `/odm/bin`、`/vendor/bin`、`/system/bin` 等顺序探测绝对路径，避免依赖 PATH 导致写入静默失败。
- **采样率范围**：WebUI 提供 120/240/360Hz 快捷档与 60–1000Hz 自定义输入；实际可用档位由 S3910 触控固件决定，非标准值可能被固件钳位。
- **按应用自动切换（`TOUCH_AUTO_SWITCH`）**：开启后每 2 秒读取前台包名（`dumpsys activity activities` 的 `ResumedActivity`），命中 `touch_rules.conf` 里的规则就切到该规则的采样率，未命中则回落到 `TOUCH_RATE_GLOBAL`（留空则用 `TOUCH_RATE`）。规则可在 WebUI 增删改，支持按应用名或包名搜索本机应用；应用显示名来自内置映射表（覆盖常见游戏与应用），未收录的显示包名。规则文件与名称映射在升级时保留。
- **生效时机**：采样率切换后立即写入；触控 XML 的开关变更需重启后生效。关闭 `TOUCH_ENABLE` 会立即恢复 120Hz 并关闭增强位，下次开机跳过 XML 挂载。
- **与独立触控模块的关系**：安装脚本会读取 `OPlusTouchOptimize_ACE5P/touch.conf` 的 `enabled/rate`，合并到 `TOUCH_ENABLE/TOUCH_RATE`，然后移除独立模块，避免两个服务同时写寄存器。升级自旧 `pkr110_menghuaovo` 时会迁移配置、日志与 CSV。

---

## 媒体音量总阶数（`media_volume`）

- **作用**：覆盖系统媒体音量总档位数，可按 15 / 30 / 50 档快捷选择，或自定义 5–100 档。
- **实现方式**：写入模块 `system.prop` 的 `ro.config.media_vol_steps`，属性值 = **总档位 − 1**（例如 30 档 → `29`）。该属性是只读属性，运行期 `setprop` 无效，**修改后必须重启生效**。
- **不覆盖选项**：`MEDIA_VOLUME_STEPS=0` 表示不覆盖系统默认值，此时不生成 `system.prop`，完全沿用原厂档位。
- **兼容性**：KernelSU 与 Magisk 均支持 `system.prop` 机制，无需运行期 `setprop`。
- **卸载行为**：卸载脚本会删除模块 `system.prop` 并尝试 `resetprop --delete ro.config.media_vol_steps`，重启后回到系统默认档位。

---

## ZRAM 内存压缩（`zram`）

- **作用**：接管 `/sys/block/zram0`，按配置设置压缩算法与容量，替换系统默认 ZRAM 策略。
- **默认关闭**：`ZRAM_ENABLE=0` 时不触碰 zram0，完全沿用系统行为；开启后在**开机时应用一次**（`service.sh` 的 `zram_boot_apply`），WebUI 改配置后也会立即应用。
- **压缩算法自动检测**：可选算法从本机内核的 `/sys/block/zram0/comp_algorithm` 实时读取（本机实测支持 `lzo lzo-rle lz4 zstd lz4k zstdn zstdn_o`），不写死列表；若配置的算法在本机不可用，自动回退到本机支持项并把实际算法写回配置。
- **容量**：预设 10 / 12 / 16 / 20 / 24 GB，支持自定义，校验范围 256–32768 MB。
- **应用顺序**：`swapoff` → 写 `reset=1` → `mem_limit=0` → 写 `comp_algorithm` → 写 `disksize` → `mkswap` → `swapon` → 重启 `lmkd`（与 EasyZRAM 参考实现一致）。
- **卸载行为**：卸载脚本会停用 zram0 的 swap 并 `reset`，重启后由系统按自身默认参数重建，不会残留非默认容量或算法。

---

## WebUI 界面（`webui_config`）

- **四页导航**：
  - **状态**：实时功率曲线、模块生效总览、电池（实时 + 健康度）、充电（协议与电流包络）、智能温控
  - **配置**：协议与 5A PPS、触控采样率、媒体音量、ZRAM、2.8V 关机、2% 防省电、温控与进阶参数
  - **诊断**：充电会话管理（选择/导出/删除/详细分析）、进程与内核钩子、Votable 节点、运行日志
  - **设置**：外观（主题/风格/强调色）、维护操作、关于信息
- **实时功率曲线**：嵌在状态页 hero 卡片内，复用已有 2.5 秒轮询，浏览器内存保留最近 10 分钟（240 点）。带渐变填充、末端圆点与峰值/跨度标注；未插电时显示「最后一段走势」。不新增后端请求。
- **电池卡片**：分「实时」与「健康度」两组。实时组显示电量 SOC、单芯电压、电池电流、电池/壳温；健康度组显示 SOH、循环次数、剩余/满充容量、关机截止电压。右上角「全部数据」可打开底部弹层，查看 QMAX、DOD0、生产日期、通知码、预估充满时间等完整数据。
- **信息分类**：状态页按语义拆为「模块状态 / 电池 / 充电 / 温控」四张卡片，避免同一数据在多处重复出现（例如电池温度只在电池卡，温控卡只放闭环参数）。
- **双界面风格**：`MIUIX`（默认）与 `Material 3`。风格与亮暗主题**独立调节**，偏好分别存 `localStorage`（`mht_ui_style` / `mht_theme`）。
- **亮暗主题**：跟随系统 / 固定亮色 / 固定暗色三态，均在设置页切换。
- **自定义强调色**：6 个预设色块 + 系统取色器 + `#RRGGBB` 手动输入（回车即应用），支持一键恢复默认蓝。**双风格均生效**，偏好存 `localStorage`（`mht_accent`）。
- **配色实现**：JS 只注入原始色 `--accent-base`，各风格用 CSS `color-mix()` 按当前主题派生按下态、浅底与暗色版本，因此暗色下强调色会自动压暗、亮色下自动收敛。
- **视觉规范**：圆角统一为 12px（大卡片）/ 8px（小元素）两档；容器一律纯色，不用渐变与装饰性毛玻璃；卡片内不再嵌套小卡片，遥测格用竖分隔线分栏，模块状态磁贴用左侧 3px 色条表示健康状态。
- **液态玻璃底栏**：底部导航为悬浮胶囊（320dp 宽、64dp 高、全圆角），半透明底 + `backdrop-filter: blur(30px)` 背景模糊 + 顶部高光描边。**形态由基础样式统一定义，双风格只覆盖配色**，因此切换主题时底栏形状完全一致。
- **返回顶部**：滚动超过 320px 时右下角出现悬浮按钮，点击平滑回到当前页顶部；切换页签自动重新判断。
- **外链跳转**：GitHub 与酷安按钮优先唤起本机 App（`github://`、`coolmarket://`），1.2 秒内未响应则回退浏览器并提示。
- **折叠卡片**：配置页的「高温退回原厂」「内核钩子开关」「2% 防超级省电」等次要卡片默认折叠，点击展开。
- **数据注释**：各数据项带 `title` 说明，长按或悬停可看到字段含义与取值范围。
- **预览模式**：在普通浏览器中打开 `webroot/index.html` 时无 `ksu` 环境，界面显示"预览模式"并渲染空态，可直接查看双风格的实际观感。

---

## 2% 防超级省电（`LOW_BATT_HOLD_ENABLE`）

- **作用**：电量跌到 2% 时用 `dumpsys battery set level 2` 把显示电量锁在 2%，避免系统强制进入超级省电模式。
- **默认关闭**：`LOW_BATT_HOLD_ENABLE=0`。开启后由 `service.sh` 的常驻守护执行，WebUI 开关切换即时生效。
- **分档轮询**：电量 `<5%` 每 3 秒、`<20%` 每 10 秒、`<80%` 每 120 秒、其他每 240 秒，低电量时更密。
- **自动恢复**：充电中或电量回血到 `>2%` 时立即 `dumpsys battery reset`，不会卡在 2%。
- **注意事项**：伪装期间所有读电量的应用都会看到 2%，**包括本 WebUI 的电量显示**。这是 `dumpsys` 的全局行为，不是模块 bug。
- **卸载行为**：卸载脚本会停止守护进程并执行 `dumpsys battery reset`，不会残留伪装。

---

## 核心行为

1. **协议分工与功率封顶**
   - **UFCS（`charge_type=15`）**：默认目标 `SETPOINT=4560 mV`、`FV_TARGET=4560 mV`；接入高压门限 `6500 mV`（与 `BUS_DROP < 6000 mV` 保持 500 mV 滞回）。电流上限由 `min(adapter_power, cpa_power)`、11V 单调查表、`ADAPTER_IMAX_VOTER` 与 `CAP_MAX`（默认 `13700`）共同收敛：按充电器实际协商功率自适应；Ace 5 Pro 三方 33W 头通常约 `3.6A@9V`，不会因为 `CAP_MAX` 较大而超功率拉取。
   - **PPS（`charge_type=8`）**：默认目标 `PPS_SETPOINT=4550 mV`；`PPS_55W_ENABLE=1` 时上限 `min(CAP_MAX, PPS_CAP_MAX=5000 mA)`（**5A，约 55W**；原机 3A / 约 33W），并叠加原厂温度档：电池 `<41.0°C` 5000mA、`41.0–42.9°C` 3000mA、`>=43.0°C` 2000mA（40/42°C 滞回恢复）。`PPS_55W_ENABLE=0` 时模块把 PPS 硬封顶在 3000mA（**3A，约 33W，即原机水平**）。默认 `LADDER_HOOK_ENABLE=1`，把 DT 阶梯末档抬到 `eff_setpoint + LADDER_MV_MARGIN`（`4550+15=4565mV`，钳制 `<=FAILSAFE-5`）。
   - **5A PPS 的 dtbo 硬前提**：本机修改版 dtbo 已将 `oplus,curr_max_ma` 与 `pps_strategy_normal_current` 提至 `5000`、`pps_ibat_over_oplus/third` 提至 `6400`，并把 `pps_full_normal_sw/hw_vbat` 同步到 `4560/4580`（third 同值），否则模块 force 会被原厂满充判据和电池过流保护提前打断。**只刷模块不刷 DTBO 时，5A 开关不会真正生效**；修改版 dtbo 刷写与 AVB 风险见下文。模块开关只控制策略与运行期电流上限，不能替代 DTBO。
   - **UFCS 的两条路线（公版 vs 官方私有）**：
     - **官方原装 100W 头**：走 OPPO 私有 UFCS，约 `11V / 9.1A = 100W`。它同样落在 `charge_type=15`，所以**模块照常接管**——`UFCS_CURR` / `WIRED_FCC` 都能压，恒压目标与温控、过压保护全部生效。只是模块不会主动限制到 7A，原装头的 9.1A 由充电器自己给。
     - **公版 UFCS（第三方通用协议）**：**原机上限 5A（约 55W）**，解锁后模块侧 `CAP_MAX=13700 mA` **不主动限制**，电流由 `min(adapter_power, cpa_power)`、11V 单调查表与 `ADAPTER_IMAX_VOTER` 共同收敛，公版头实测约 **7000 mA（7A）**。
     - **两条路线的原机瓶颈不同**：PPS 原机 **3A（约 33W）**、公版 UFCS 原机 **5A（约 55W）**，都在 DT 层写死，**不解锁修改版 dtbo 就上不去**。原装 100W 头本身是认证协议所以不受此限，公版头必须靠 dtbo 放开。
     - 高电流下**温度先成为瓶颈**：`THERMAL_TARGET` 与高温交还原厂逻辑对两条路线都生效，实际功率视电池温度与 SOC 而定。
     - 支持 7A 公版的前提：充电器支持 UFCS 且能输出对应电流、线材为 5A/6A 规格以上、电池温度足够低。

   - **SVOOC（`14`）/ PD（`6`）/ 未知功率**：主控直接旁路交还原厂，不写入 `VOOC_CURR` / `WIRED_FCC` / `WIRED_ICL`。
   - **系统旁路充电（ColorOS PLC）自动让渡**：主控实时监测 `/sys/class/oplus_chg/common/plc`（缺节点时回退检查 `WIRED_CHARGING_DISABLE` 的 `PLC_VOTER`）；一旦检测到系统/游戏助手开启旁路供电（`status=3 enable` 或 `4 wait`），立即释放全部强控 votable（避免 `force_active=1` 覆盖内核 `PLC_VOTER`）、关闭 4 个内核钩子，完整交还原厂；内置 180s Watchdog（`status=5 timeout -> 3`）续期防抖，关闭旁路后连续确证退出即平滑恢复接管。
   - **三协议开关（`UFCS_ENABLE` / `VOOC_ENABLE` / `PPS_ENABLE`）**：对应控制 `{UFCS,VOOC,PPS}_DISABLE` 节点，切换后需**物理重新拔插充电器**生效；三者禁止同时关闭（前后端均拦截，运行期兜底恢复 `PPS_ENABLE=1`）。
   - **无可用 `menghua_ace5pro_power_policy.ko` 的自动降级**：`load_conf()` 每拍调用 `apply_no_hook_fallback()`；当模块未加载、参数不可写，或 `puc_stat` 的 `kprobe_ok=0/poisoned=1` 时，强制关闭全部内核钩子（`full/ladder/warm/pdo`）与 5A 策略，把 `PPS_SETPOINT` 压到 `4480 mV`、`PPS_CAP_MAX` 回到 `3000 mA`、`SETPOINT` 压到 `<=4500 mV`，并同步收敛 `FV_TARGET/STOP/WARN/VOLT_MAX/HARD_RED/FAILSAFE`；温控目标压到 `<=43.0°C` 以避开原厂 44.0°C WARM 门槛。降级只修改运行期内存变量，不改写 `menghua_ace5pro.conf`。

2. **闭环预测温控与 50°C 高温退回原厂**
   - **临界阻尼速度型 PI 温控（外环）**：以 30s 滑动窗口计算温升速率（预测展示仅正向外推），采用匹配 $I^2 R$ 的电流缩放速度型 PI 律 + 稳态死区（`[target-0.4°C, target+0.1°C]` 锁流）+ 极缓升流（`<= 22 mA/s`）+ **Anti-Windup**（5V/重协商/CV/实测欠流时冻结升流），允许小幅超调后平滑回落并稳在 `THERMAL_TARGET`，消除反复升降流波动。
   - **壳温注入与旁路强制 Buck 已移除**：早期实验项（`SHELL_TEMP_INJECT` / `BYPASS_FORCE_BUCK`）在 Ace 5 Pro 实机上收益不稳定，V1.0.0 已从 WebUI 与默认配置中删除；旧配置中的同名键会被解析器忽略，不影响启动。
   - **高温退回（`>= ENGAGE_MAX_TEMP`，默认 `500` = 50.0°C）**：清空全部 9 个活动 votable 与 3 个交接防御节点（`VOOC_CURR WIRED_FCC WIRED_ICL`），关闭内核钩子，恢复 `mmi_charging_enable=1`，写入 `logs/.ht_hold` 完整交还原厂；期间严禁再写任何 `*_DISABLE=1`。温度回落至 `<= ENGAGE_RESUME_TEMP`（默认 `480` = 48.0°C）后清除标记并恢复协议开关。

3. **过压红线、`BUS_DROP` 与满充复充**
   - **过压锁存**：`FAILSAFE=4575 mV` 触发首拍即快速降流（PPS 按首拍/新鲜帧相对实测电流逐级降 `600 mA`，避免与内核 `now_curr` 差值过大阻塞 `-100 mV` 快降门控；UFCS 直降 `DERATE_FLOOR_MA`），跨有效新采样（或超时保底）累计 `FAILSAFE_HOLD_TICKS=3` 拍（极端过压 `>= min(FAILSAFE+25, 4610) mV` 零延迟瞬锁）才锁存 `CHG_DISABLE=1`，直到单芯回落 `< FAILSAFE_RECOVER_MV`（默认 `4200 mV`）或拔线解锁（锁存期遇瞬时 `PROTO_LOST` 亦保持锁存不误解）；解锁后完整释放并等待高压重协商再按标准流程重新接管。**优先级高于高温交还**，即使主控异常退出且仍插电，守护服务也会保留该锁存。
   - **`CV_ONLY`**：达到 `SOC_CV_ONLY=85%` 或 `VBAT_CV_ONLY=4560 mV` 后进入只降不升模式，仅在同时满足 `SOC < SOC_CV_ONLY` 且 `vbat < eff_setpoint - 30 mV` 连续 10 拍时解锁。
   - **`TIMER_RESET` 已停用**：V1.0.0 从 WebUI 删除 Timer Reset 参数，`TIMER_RESET_ENABLE` 默认 `0`，旧配置中的相关键会被忽略；仅保留控制器内部兼容逻辑，不再作为可调功能。
   - **`BUS_DROP` 与熔断恢复**：连续低母线电压 `>= 3500ms` 计一次 `BUS_DROP`（低流尾段做隔离避免误判）；重接管保留温控积分 `ith_cur`；达到 `MAX_REENGAGE` 熔断后，若电池降温 `>= 3.0°C`、SOC 上升 `>= 10` 或满 5 分钟自动衰减/复位，不会一次抖动终身熔断。
   - **满充自动复充**：触发 `TERMINATE`（`done_full=1`）后若未拔线且电量跌至 `< TERM_SOC - 5`（默认 `< 95%`），自动解除终止状态恢复接管。

4. **内核辅助 `menghua_ace5pro_power_policy.ko`（Ace 5 Pro 6.6.118 系列实测可用）**
   - **兼容性与加载闸门**：本包 `bin/menghua_ace5pro_power_policy.ko` 源自一加 13（`PJZ110`）的 `6.6.118-4k` 构建，已在一加 Ace 5 Pro `6.6.118-android15-8-g9bc34d5b0c79-abogki537459655-4k`（`PKR110_17.0.0.101(CN01)`）实测加载成功，`puc_stat=[600 0 1 0 1 888 0 0]`、四类钩子可用。`service.sh` 闸门放宽为 `uname -r` 匹配 `6.6.118*`；加载成功后再由 `ko_hooks_usable()` 检查 `puc_stat` 的 `kprobe_ok=1` 且 `poisoned=0`，任一不满足即自动关闭钩子并降级。其他内核（如 `6.6.89*`）或探针异常不会强行加载。
   - **重编建议（仅在需要改 ko 内部名或新增钩子时）**：使用 OnePlusOSS 对应分支的 `android_kernel_common_oneplus_sm8750` + `android_kernel_oneplus_sm8750` 源码，按 `src/build.sh` 的 `KT/EXTRA_SYMVERS` 方式为目标内核重编，并在实机确认 `cat /sys/module/cvchg/parameters/puc_stat` 首字段 `calls` 会增长、`kprobe_ok=1`、`poisoned=0`。当前 4560mV / 5A / 亮屏限流 / 解容功能均不需要重编 ko。
   - **`vote` kprobe（`full_hook`）**：严格按 `votable->name` 白名单过滤，仅拦截 `PPS_DISABLE` / `PPS_NOT_ALLOW` / `UFCS_DISABLE` / `UFCS_NOT_ALLOW` 下的 `CHG_FULL_VOTER`（`en=0`）、`CHG_FULL_COOL_VOTER` 与 `CHG_FULL_WARM_VOTER`（`en=0, val=0`），防止 44.5°C `WARM` 区间 4130 mV 满充锁死 UFCS。
   - **`puc_strategy_get_data` kprobe（`ladder_hook`）**：通过 `puc2_strategy_register` 自动锚点定位函数与结构偏移，先校验整表再改写末档 `target_vbat`，关钩子或卸载时恢复原值；校验或表满 fail-closed 停写（状态见 `puc_stat`）。
   - **WARM 温区改写（`warm_hook`，固定 `44.0 → 50.0°C`）**：跨 C15–C17 自动扫描 `oplus_{ufcs,pps}_monitor_work` 滞回与 `default` 回写指纹（辅以 `gauge_update_work` / `pps_charge_allow_check`），四重连续字段值域校验后将 WARM 门槛抬至 `50.0°C`（保留 `51.0°C+` 原厂过温强杀），消除 `44.5°C` `SWITCH_TEMP_RANGE` 与 `43.0°C` `BATT_TEMP_VOTER` 锁 5V；关闭/高温/拔线/卸载原子恢复 `44.0°C`。
   - **UFCS PDO 就绪位自愈（`pdo_hook`）**：跨 C15–C17 零硬编码扫描 `oplus_chg_adsp_ufcs_pdo_set`，在 UFCS 接管期拦截 `ufcs_power_ready` 超时竞态死锁并自动复位就绪位，同时用户态对 `UFCS_CURR` 实施 50 mA 量化去重，根治温控微步刷写导致 `ibat` 冻结撞高压掉 5V。
   - **统一生命周期**：`full_hook`/`ladder_hook` 仅在 `ENGAGE` 接管期开启，`pdo_hook` 仅在 UFCS 接管期开启，`warm_hook` 在插电在线、`< 50°C`、非 `FAILSAFE`、非满充且非 SVOOC 时开启；待机、拔线、切 SVOOC、高温、停服务、卸载一律清 `0`。

5. **解容：关机电压与电量计截止电压（不改系统分区）**
   - 原厂 `GAUGE_SHUTDOWN_VOLTAGE` 由 `SPEC_VOTER=3000`、`DEEP_COUNT_VOTER=3100`、`SUPER_ENDURANCE_MODE_VOTER=3100` 投票，实际生效 `3100mV`。模块对 `GAUGE_SHUTDOWN_VOLTAGE`、`GAUGE_TERM_VOLTAGE`、`TARGET_SHUTDOWN_VOLTAGE`、`TARGET_TERM_VOLTAGE` 四个 votable 写入 `force_val` + `force_active=1`，实测 `effective=DEBUG_FORCE_CLIENT type=Max`，从而压低关机 / 终止门限。
   - **两个电压相互独立**：`GAUGE_SHUTDOWN_VOLTAGE` 是系统关机判据（`TARGET_SHUTDOWN_VOLTAGE` 同名跟随），`GAUGE_TERM_VOLTAGE` 是电量计放电截止（`TARGET_TERM_VOLTAGE` 同名跟随）。可以只压低其中一个——例如关机电压保持 `2800` 而截止电压降到 `2750`，以榨干末段电量又不过度加深放电。
   - `service.sh` 开机、`menghua_ace5pro_power_policy.sh` 热重载与插电时都会调用 `sync_shutdown_voltage()` 重建 force；`SHUTDOWN_ENABLE=0`、停服、卸载时写 `force_active=0`、`force_val=0`，恢复原厂 3.1V 投票。调低会减少低电量提前关机，但过度放电加速电池老化，**不建议低于 `2500mV`**，日常 `2700–2800mV` 已足够。

---

## 模块文件结构

```text
梦华 Ace 5 Pro 工具箱/
├── module.prop         # 模块元信息（梦华 Ace 5 Pro 工具箱 / V2.1.0 / versionCode=20100 / banner）
├── banner_custom.jpg   # SukiSU 管理器横幅图
├── customize.sh        # 安装权限设置；覆盖升级保留 menghua_ace5pro.conf 与 logs/；合并移除旧模块（触控/音量/ZRAM/解容辅助 DTBO）；生成 system.prop
├── service.sh          # 开机自启守护（进程表+锁双防双开、日志轮转、充电主控与触控循环保活、ZRAM 一次性应用、2% 防省电守护）
├── post-fs-data.sh     # 启动早期清理残留实例/强控节点/锁，并挂载触控 XML
├── uninstall.sh        # 停服、清钩子、rmmod cvchg（内核内部名）、释放节点与关机电压 force、恢复 120Hz、归还 ZRAM/音量/2% 伪装
├── menghua_ace5pro.conf         # 主配置文件
├── README.md           # 本文档
├── LICENSE             # GPL-2.0
├── lib/menghua_ace5pro_common.sh       # 公共库（votable、.conf.lock、关机电压、功率封顶、5A 温度档、音量/ZRAM/电池健康辅助、配置校验/原子写）
├── bin/
│   ├── menghua_ace5pro_charger_wait    # Netlink uevent 零轮询阻塞监听插电
│   ├── menghua_ace5pro_power_policy.ko   # 内核辅助模块（内部模块名仍为 cvchg；Ace 5 Pro 6.6.118 系列实测可用）
│   ├── menghua_ace5pro_power_policy.sh              # 主充电控制器（power_policy：UFCS / PPS / 5A / 亮屏限流 / 解容）
│   ├── menghua_ace5pro_touch_policy.sh              # 触控采样率服务（touch_policy：--loop/--once/--restore，含按应用切换）
│   └── menghua_ace5pro_webui.sh        # WebUI 后端 CLI（webui_config）
├── touch/odm/firmware/tp/24811/         # 4 个触控 XML（开机 bind mount，失败回退 overlayfs）
├── logs/                                # 运行日志、充电 CSV、触控挂载/状态、2% 防省电守护日志
└── webroot/            # WebUI（index.html / app.js / style.css / material.css）
```

---

## 配置说明（`menghua_ace5pro.conf`）

通过 WebUI 保存采用**增量写入**（只写入实际变更的键），一般 1–2 秒内由运行中的 `menghua_ace5pro_power_policy.sh` 热重载生效；三协议开关需物理重新拔插生效。

> 2S 串联电池说明：以下所有电压均为**单芯 mV**，整包功率 = `2 × 单芯电压 × 电池电流`。温度单位统一为 `0.1°C`（WebUI 界面按 `°C` 显示与输入）。

| 分组 | 键名 | 默认值 | 校验范围与约束 |
|---|---|---:|---|
| 协议开关 | `UFCS_ENABLE` | `1` | `0` / `1`（与下两项不可同时为 `0`，拔插生效） |
| 协议开关 | `VOOC_ENABLE` | `1` | `0` / `1`（`1` 时 SVOOC 交还原厂；`0` 禁用 SVOOC） |
| 协议开关 | `PPS_ENABLE` | `1` | `0` / `1`（三协议不可全关） |
| 5A PPS | `PPS_55W_ENABLE` | `1` | `0` / `1`（键名沿用历史；开启=3A 放开到 5A，PPS 上限 5000mA 并按温度档限流；关闭=硬封顶 3000mA 即原机水平。dtbo 是硬前提） |
| 闭环温控 | `THERMAL_TARGET` | `500` | `300..500`（`0.1°C`，默认 `50.0°C`；无 ko 时运行期压到 `430`=`43.0°C`） |
| 闭环温控 | `DERATE_FLOOR_MA` | `910` | `300..2000`（mA，温控最低电流天花板） |
| 高温交还 | `ENGAGE_MAX_TEMP` | `500` | `350..500`（`0.1°C`，达到即交还原厂） |
| 高温交还 | `ENGAGE_RESUME_TEMP` | `480` | `300..< ENGAGE_MAX_TEMP`（滞回恢复门限） |
| 电流上限 | `CAP_MAX` | `13700` | `500..13700`（mA，全局上限；UFCS 也受此限，但实际由充电器投票决定，公版 UFCS 头约 7000mA） |
| 电流上限 | `PPS_CAP_MAX` | `5000` | `500..5000`（mA，PPS 请求上限；实际还受 `PPS_55W_ENABLE` 与电池温度档约束） |
| 起始爬升 | `RAMP_COARSE_MA` | `500` | `0..2000`（mA/拍，`0` 表示关闭粗调爬升） |
| 起始爬升 | `RAMP_COARSE_BELOW_PCT` | `85` | `0..100`（`%`，低于 cap 此比例且端压距目标 >120 mV 走粗调） |
| 恒压目标 | `SETPOINT` | `4560` | `4300..4585`（mV，UFCS 目标单芯电压；无 ko 时运行期压到 <=4500） |
| 恒压目标 | `PPS_SETPOINT` | `4550` | `4200..4590`（mV；`LADDER_HOOK_ENABLE=0` 时必须 `<= 4490`） |
| 恒压目标 | `FV_TARGET` | `4560` | `4000..4600`（mV，必须 `>= SETPOINT`） |
| 电压区间 | `WARN_ZONE` | `4500` | `4200..< STOP_ZONE`（mV） |
| 电压区间 | `STOP_ZONE` | `4530` | `4201..< SETPOINT`（mV） |
| 电压区间 | `VOLT_MAX` | `4565` | `SETPOINT..4600`（mV，超过触发 `EMERG` 降流） |
| 过压红线 | `HARD_RED` | `4570` | `> SETPOINT` 且 `<= 4595`（mV） |
| 过压红线 | `FAILSAFE` | `4575` | `> HARD_RED` 且 `<= 4600`（mV，触发锁存） |
| 过压红线 | `FAILSAFE_HOLD_TICKS` | `3` | `1..10`（连续达标拍数） |
| 过压红线 | `FAILSAFE_RECOVER_MV` | `4200` | `3800..<= WARN_ZONE`（mV，低于此值解锁） |
| CV_ONLY | `SOC_CV_ONLY` | `85` | `0..100`（`%`） |
| CV_ONLY | `VBAT_CV_ONLY` | `4560` | `4000..4600`（mV） |
| 解容 | `SHUTDOWN_ENABLE` | `1` | `0` / `1`（默认开启；`0`=恢复原厂 3100mV） |
| 解容 | `GAUGE_SHUTDOWN_VOLTAGE` | `2800` | `2500..3100`（mV，软件关机电压；写入 gauge+target 两组节点） |
| 解容 | `GAUGE_TERM_VOLTAGE` | `2800` | `2500..3100`（mV，电量计截止电压；可与上一项独立设置） |
| 亮屏快充 | `BRIGHT_SCREEN_CAP_ENABLE` | `0` | `0` / `1`（开启后按亮灭屏切换 `WIRED_FCC` 上限） |
| 亮屏快充 | `BRIGHT_SCREEN_CAP_MAX` | `8000` | `500..13700`（mA，亮屏时的电流上限） |
| 亮屏快充 | `SCREEN_OFF_CAP_MAX` | `13700` | `500..13700`（mA，息屏时的电流上限） |
| 触控 | `TOUCH_ENABLE` | `1` | `0` / `1`（总开关；`0` 恢复 120Hz 且不再挂载 XML） |
| 触控 | `TOUCH_RATE` | `240` | `60..1000`（Hz，基础采样率） |
| 触控 | `TOUCH_AUTO_SWITCH` | `0` | `0` / `1`（按应用自动切换采样率） |
| 触控 | `TOUCH_RATE_GLOBAL` | 空 | `60..1000` 或留空（未命中规则时的回落档，留空用 `TOUCH_RATE`） |
| 内核钩子 | `FULL_HOOK_ENABLE` | `1` | `0` / `1`（接管期启用满充票拦截；ko 不可用时自动降级） |
| 内核钩子 | `FULL_HOOK_MAX_TEMP` | `500` | `300..500`（`0.1°C`，钩子温度安全阀） |
| 内核钩子 | `LADDER_HOOK_ENABLE` | `1` | `0` / `1`（接管期改写阶梯末档电压；ko 不可用时自动降级） |
| 内核钩子 | `LADDER_MV_MARGIN` | `15` | `0..40`（mV，末档 = `min(eff_setpoint + margin, FAILSAFE-5)`，钳在 `4400..4590`） |
| 重接管 | `MAX_REENGAGE` | `3` | `0..10`（`0` 表示首次 `BUS_DROP` 即熔断，不阻断首次接管） |
| PID 参数 | `KP` / `KI` / `KD` | `2` / `1` / `6` | 各 `0..100` |
| 满充终止 | `TERM_CURR` | `1100` | `100..3000`（mA） |
| 满充终止 | `TERM_SOC` | `100` | `90..100`（`%`；拔线前跌至 `< TERM_SOC - 5` 自动复充） |
| 满充终止 | `TERM_COUNT` | `3` | `1..10`（连续达标拍数） |
| 底层参数 | `GAUGE_RATE` | `1000` | `100..1000`（ms，电量计更新周期投票） |
| 底层参数 | `VOTABLE_DIV` | `1` | `1..10`（电流投票除数） |

---

## 安装、日志与 WebUI 操作

1. **安装 / 覆盖升级**：在 KernelSU 或 Magisk 管理器中刷入 `ace5pro-menghua-tool-V2.1.0.zip` 并重启。覆盖升级自动保留已有 `menghua_ace5pro.conf` 与 `logs/`（自动清理旧瞬态锁与状态文件）。**安装脚本会自动迁移旧 `pkr110_menghuaovo` 与更早 `cvchg` 的配置、日志与 CSV，并移除旧模块；若检测到独立触控模块 `OPlusTouchOptimize_ACE5P`，会先合并其 `touch.conf` 采样率设置再移除，避免双服务。** 解锁 5A PPS 与 7A UFCS 快充另需先刷入修改版 dtbo。
2. **日志与历史记录**：
   - 运行日志：`/data/adb/modules/menghua_ace5pro/logs/menghua_ace5pro.log`（超过 512KB 自动轮转，固定保留 3 份：`menghua_ace5pro.log`、`.1`、`.2`）。
   - 会话记录：`logs/menghua_ace5pro-run-<epoch>.csv`（历史会话自动压缩为 `.csv.gz` 并**永久保留**，不会自动删除；可在 WebUI 总览卡片、会话列表或详情弹窗中手动删除，正在写入的当前会话受保护禁止误删）。
3. **WebUI 安全约束**：
   - 充电接管运行期间，诊断/操作区的「仅清强控节点/MMI」按钮会自动灰置并拦截，避免与运行中的控制器打架；如需立即恢复原厂，请点击「停用并释放节点」。
   - 卸载模块时 `uninstall.sh` 会自动停止全部后台进程、清零内核钩子、`rmmod cvchg`（内核内部名）、释放全部投票节点，并清除四个关机电压节点的 force。
4. **刷入后实机验证（Ace 5 Pro 必做）**：
   - `uname -r` 应为 `6.6.118*`；`logs/menghua_ace5pro.log` 应出现 `insmod cvchg rc=0` 与 `KO_HOOKS_OK`，`cat /sys/module/cvchg/parameters/puc_stat` 应为 `calls patched kprobe_ok=1 poisoned=0 ...`。
   - 若内核不是 `6.6.118*` 或 `puc_stat` 异常，日志会出现 `KO_SKIP`/`KO_UNAVAILABLE`/`KO_HOOKS_DEGRADED`，模块自动降级为 `PPS 4480mV / UFCS <=4500mV / 温控 <=43.0°C`，不影响正常充电。
   - 解容：`cat /proc/oplus-votable/GAUGE_SHUTDOWN_VOLTAGE/status` 与 `GAUGE_TERM_VOLTAGE/status` 的 `effective` 行都应显示 `DEBUG_FORCE_CLIENT ... v=2800`（或你设定的值）；两者可不同。关闭 `SHUTDOWN_ENABLE` 后应恢复原厂 `3100` 投票。
   - 触控：`cat /data/adb/modules/menghua_ace5pro/logs/.touch_state` 应显示 `available=1 enabled=1 rate=360 applied=1`；`/odm/bin/touchHidlTest -c ro 0 182` 应返回配置采样率（如 `360`）；`grep 24811 /proc/mounts` 应看到 bind mount 或 overlay。关闭 `TOUCH_ENABLE` 后应恢复 `120`，且下次开机不再挂载 XML。
   - PPS 5A：先在 WebUI 开启「5A PPS 策略」，使用支持 5A PPS PDO 的充电器，在电池 `<41°C`、SOC 较低时观察 `PPS_CURR/effective` 与 `LAST_TARGET_MA` 应接近 `5000`，日志出现 `CAP proto=8 ... pps_cap=5000 pps_55w=1`，且 `dmesg` 中 `normal_current=5000`、`pps_ibat_over_oplus/third=6400`、`pps_full_normal_*_vbat=4560/4580`。若未刷 dtbo，5A 请求会被 `PPS_ERR_IBAT_OVER` 或原厂 4500/4540mV 满充判据打断，停在原机 3A 水平。
- 公版 UFCS 7A：用公版 UFCS 充电器，观察 `UFCS_CURR/effective` 应从原机约 `5000` 逐渐爬升至约 `7000`；`dmesg` 中 `curr_max_ma` 应为修改版 dtbo 放开后的值。未刷 dtbo 时停在原机 5A。
   - 5A 关闭时：`PPS_55W_ENABLE=0` 后日志 `CAP ... pps_cap=3000 pps_55w=0`，实际请求上限回落到 3000mA（3A / 33W，即原机水平）。
    - WebUI 总览应显示 `梦华 Ace 5 Pro 工具箱`、版本 `V2.1.0`，并正确显示钩子/解容电压/协议/触控/亮屏限流状态。
    - 媒体音量：改档并重启后 `adb shell getprop ro.config.media_vol_steps` 应等于「总档位 − 1」；设为 `0`（不覆盖）时模块目录下不应存在 `system.prop`。
    - ZRAM：开启后 `cat /sys/block/zram0/disksize` 应等于配置容量（字节），`cat /sys/block/zram0/comp_algorithm` 中 `[]` 括起的应为配置算法，`/proc/swaps` 中 `zram0` 应已挂载。

---

## 近期版本演进

- **`V2.1.0`（`versionCode=20100`，亮屏快充与解容增强版）**：① 新增**亮屏快充**——接管 `WIRED_FCC` 投票（`force_val` + `force_active=1`），用 `debug.tracing.screen_state` 判定亮灭屏，分别应用亮屏 / 息屏电流上限，解除原厂亮屏 7~9W 限流；默认关闭，`>=13700mA` 时自动清除 force 交还原厂；② **解容升级**——`GAUGE_SHUTDOWN_VOLTAGE` 与 `GAUGE_TERM_VOLTAGE` 拆为两个独立可调值，旧键 `SHUTDOWN_VOLTAGE` 自动迁移为两者同值；电池卡片与「全部数据」弹层同步展示双电压；③ **触控按应用自动切换**——新增 `TOUCH_AUTO_SWITCH` / `TOUCH_RATE_GLOBAL`、`touch_rules.conf` 规则与 `touch_names` 名称映射，WebUI 提供应用选择器（可搜应用名或包名）与规则增删改；④ 状态页磁贴改为 5 项，充电卡片新增「亮屏上限（FCC）」；⑤ 2% 防超级省电不再折叠；⑥ 修复表单 `scale` 导致的电流值保存后弹回默认值问题；⑦ 修复 Material 3 下分段控件换行；⑧ 详情曲线弹层上下留白，不再顶到状态栏；⑨ 资源引用加时间戳版本号，前端改版不再被 WebView 缓存；⑩ 诊断页充电会话还原为原版。
- **`V2.0.0`（`versionCode=20000`，四页 WebUI 与双风格版）**：① WebUI 重构为四页导航（状态 / 配置 / 诊断 / 设置）；② 状态页新增实时功率曲线（240 点/10 分钟，复用现有轮询）与电池卡片（实时状态 + 健康度，含「全部数据」弹层）；③ 状态页按语义重新分类为模块状态 / 电池 / 充电 / 温控，消除同一数据多处重复；④ 新增双界面风格 `MIUIX`（默认）与 `Material 3`，各含亮暗双版本，风格与亮暗独立调节并持久化；⑤ 新增自定义强调色（6 色块 + 取色器 + `#RRGGBB` 输入 + 重置），双风格通用，派生色由 CSS `color-mix()` 按主题计算；⑥ 视觉规范改为小圆角（12/8px）+ 纯色容器，去掉装饰性渐变与毛玻璃，卡片内不再嵌套小卡（遥测格用竖分隔线、状态磁贴用左侧色条）；⑦ 底栏改为形态统一的悬浮液态玻璃胶囊（320dp / 64dp / 全圆角 / blur 30px，双风格仅覆盖配色）+ 返回顶部按钮；⑧ 新增媒体音量总阶数（15/30/50 或 5–100）与 ZRAM 内存压缩（压缩算法自动检测 + 容量预设/自定义，开机一次性接管）；⑨ 新增 2% 防超级省电（默认关闭）；⑩ 安装脚本自动合并并移除独立音量模块、独立内存压缩模块与解容辅助模块；⑪ 集成模块管理器横幅；⑫ 外链改为优先唤起本机应用；⑬ 诊断页移除重复的曲线预览图，改为入口按钮。
- **`V1.1.0`（`versionCode=10100`，MHT 品牌与触控整合版）**：① 仓库更名为 `ace5pro-menghua-tool`，模块 ID 改为 `menghua_ace5pro`，显示名统一为「梦华 Ace 5 Pro 工具箱（Menghua Tool for Ace 5 Pro / MHT）」；② 内部脚本、配置、日志、CSV、锁文件、状态文件与 WebUI 品牌/路径全部改为 `menghua_ace5pro_*`；③ 集成 `touch_policy`：4 个触控 XML 开机 bind mount（失败回退 overlayfs）、采样率 120/240/360Hz 与 60–1000Hz 自定义、WebUI 触控卡片与状态；④ 安装脚本迁移旧 `pkr110_menghuaovo`/`cvchg` 配置与历史记录，并合并/移除独立触控模块；⑤ 保留 5A PPS、4560mV 性能档、2.8V 关机、智能温控与旁路让渡。
- **`V1.0.0`（`versionCode=10000`，`PKR110-menghuaovo` 首个发布版）**：① 显示名、WebUI、README、安装提示统一为 `PKR110-menghuaovo`，作者 `酷安@使一颗心免于哀伤_ / GitHub@Menghua-ovo`，模块 ID/路径为 `pkr110_menghuaovo`，并自动迁移旧 `cvchg` 配置与历史记录；② 实机验证 5A PPS：配套 DTBO 将 `curr_max_ma/pps_strategy_normal_current` 提至 `5000`、`pps_ibat_over_*` 提至 `6400`、`pps_full_normal_*_vbat` 同步 `4560/4580`，模块新增 `PPS_55W_ENABLE` 开关并叠加原厂 41/43°C 温度档；③ 默认包络 `SETPOINT=4560mV`、`PPS_SETPOINT=4550mV`、`FAILSAFE=4575mV`、`THERMAL_TARGET=50.0°C`；④ 2.8V 关机/终止电压改为 WebUI 明确开关，固定 `2800mV`；⑤ 删除壳温注入、Timer Reset 参数、旁路强制 Buck 与无关进阶项；⑥ WebUI 修正 `PPS_CAP_MAX` 上限为 5000，新增 5A 状态徽标与 `PPS_CAP_EFF` 显示。

- **`v1.24.5-a5p1`（`versionCode=91`，一加 Ace 5 Pro 适配）**：① 设备标识/安装提示/WebUI 切换为 `PKR110`；② 默认电压与电流包络改为 Ace 5 Pro 保守档（`SETPOINT/PPS_SETPOINT=4480mV`、`FAILSAFE=4500mV`、`PPS_CAP_MAX=4000`、`FV_TARGET=4480`、`VBAT_CV_ONLY=4480`）；③ 新增 `ko_hooks_usable()`/`apply_no_hook_fallback()`：`menghua_ace5pro_power_policy.ko` 未加载、参数不可写或 `puc_stat` 探针失败时自动关闭全部内核钩子（full/ladder/warm/pdo）、把 PPS 压到 4480mV、UFCS 压到 <=4500mV、温控压到 43.0°C；④ `service.sh` 增加 `uname -r` 加载闸门并记录 `KO_SKIP`/`KO_UNAVAILABLE`/`KO_HOOKS_DEGRADED`；⑤ WebUI 新增 `KO_FALLBACK`/`EFF_*` 状态与降级横幅，钩子开关在降级时置灰；⑥ 保留 4560mV 性能档（需本机重编并验证 ko 后手动启用）。
- **`v1.24.5`（`versionCode=90`）**：① 修复 `clear_all_forces()` 与 `set_disable_node()` 盲写 `0 > force_active` 触发内核 `votable_force_active_write` 40+ 次冗余回调风暴的缺陷（改为先读后写脏检查幂等，干净节点零写入、零回调）；② `menghua_ace5pro_power_policy.sh` 启动期预检 `plc_bypass_active`，插电时已开启旁路直接进入 `plc_hold=1` 不再闪烁 `WARM_HOOK`/`SHELL_INJECT`；③ 新增可选配置 `BYPASS_FORCE_BUCK`（默认 `0`）及 WebUI「系统旁路供电增强」开关卡片，跨 C15–C17 提前同步 `/proc/oplus-votable/PLC_FORCE_BUCK`（仅在系统旁路入口 `oplus_plc_protocol_enable` 读取、不影响正常快充），解决第三方 UFCS/PPS 在 ≤95% 电量下被原厂拉入 CP 策略继续慢充不归零的问题。
- **`v1.24.4`（`versionCode=89`）**：修复 UFCS / PPS 接管期强锁 `UFCS_CURR` / `PPS_CURR`（`force_active=1`）覆盖内核 `PLC_VOTER` 导致 ColorOS 系统自带/游戏助手旁路充电失效的问题——① `lib/menghua_ace5pro_common.sh` 新增零 fork `/sys/class/oplus_chg/common/plc` 读取与 `WIRED_CHARGING_DISABLE/PLC_VOTER` 回退检测，并优化 `mmi_restore()` 仅在非 `1` 时写入以减少冗余内核 `MmiChgInfo` 上报；② `menghua_ace5pro_power_policy.sh` 在 `FAILSAFE` / 高温保护之后、钩子同步与 `ENGAGE` / `TIMER_RESET` / `BUS_DROP` 之前新增 `plc_hold` 旁路让渡状态机（检测到 `status=3/4` 立即释放全部强控节点/钩子/壳温注入交还原厂，兼容 180s Watchdog `status=5 -> 3` 续期防抖，退出旁路后平滑恢复接管）；③ WebUI（`menghua_ace5pro_webui.sh` / `app.js`）补齐 `bypass` 状态徽标、钩子让渡提示与横幅通知。
- **`v1.24.3`（`versionCode=88`）**：新增跨 C15–C17 零硬编码 `pdo_hook`（UFCS ADSP `ufcs_power_ready` 超时竞态自愈）与用户态 50 mA 量化去重；修复多 `service.sh` 并发实例互相清票导致掉 5V；新增可选 `shell_back` 壳温注入开关与 WebUI 控制卡片。
- **`v1.24.2`（`versionCode=87`）**：基于 `oplus_chg_v2.ko` 反汇编与控制闭环独立审计完成 5 项深层加固——① 修复 5s 慢刷模式及正常 1s 刷新下 `KD` 负导数按短 `dt_ms` 放大 5 倍压死 `coarse_step=150` 以及 `gauge_stale` 与内核 `±200 mA` 调压死区互锁的缺陷（按真实 `gauge_dt_ms` 计算斜率、死区内放行受包络约束的小步细调、慢刷低压包络收紧至 `+300 mA` 并前置停升区预刹车优先级）；② 修复三方 PPS `FAILSAFE` 首拍直降 `910 mA` 触发内核 `now_curr != target_curr` 门控阻塞 `-100 mV` 快降长达 3.5s 的问题（改为首拍/新鲜帧相对实测电流逐级降 `600 mA`，1s 内追平解锁快降且避免高 SOC 砸死 910mA）；③ 极端过压零延迟瞬锁阈值收紧至 `min(FAILSAFE+25, 4610)`（默认 `4600 mV`，对齐一加 13 原厂 `sw/hw_vbat=4600/4610`）；④ 阶梯末档 `LADDER_MV` 增加 `<= FAILSAFE-5` 钳位（默认 UFCS 回归 `4570 mV` 对齐原厂零冗余改写、PPS 维持 `4565 mV`）；⑤ 电量计新鲜度追踪移除 `g_vbus_mv` 判据免疫 VBUS ADC 独立抖动，并封堵 `FAILSAFE` 锁存期 `PROTO_LOST` 误清 `CHG_DISABLE` 的边缘漏洞。
- **`v1.24.1`（`versionCode=86`）**：根治三方 PPS（如倍思 100W 小冰充、酷态科 10u 等）高 SOC / 低温下误触发 `FAILSAFE` 过压锁存问题——新增电量计新鲜度与刷新周期追踪（冻读期禁粗调、5s 退化自动边沿重触发 `GAUGE_UPDATE` 并在无法提速时切入保守钳流模式）；针对内核三方 PPS `±40 mV` 步进与 `±200 mA` 死区加入跟流包络上限、高 SOC 温和起步及停升区快冲预刹车，`EMERG`/`HARD_RED` 先锚定 `min(target, ibat)` 再降流；修复 `FAILSAFE` 0.2s 读同帧旧值 3 次瞬间误锁存 Bug（改为有效新采样 + 时间窗计数，首拍直降跨过 `-100 mV` 快降阈值，极端过压 `>= FAILSAFE+45 mV` 仍瞬锁）及 `FAILSAFE recover` 5V 期盲拉状态漏洞；三方 PPS 默认 `PPS_SETPOINT` 调至 `4550 mV`、`LADDER_MV_MARGIN` 调至 `15 mV` 并前移 PPS 减速区（`-55 / -20 mV`）。
- **`v1.24.0`（`versionCode=85`）**：`menghua_ace5pro_power_policy.ko` 新增跨 C15–C17 运行期 WARM 温区改写 `warm_hook`（UFCS/PPS 固定 `44.0 → 50.0°C`，四重指纹校验、保留 `51°C+` 原厂过温强杀、关钩子/卸载原子恢复），根治 44.5°C `SWITCH_TEMP_RANGE` 与 43°C `BATT_TEMP_VOTER` 锁死 5V；温控外环升级为临界阻尼速度型 PI + 非对称死区 + 电流缩放 + Anti-Windup，允许小幅超调后平滑稳在目标温；`TIMER_RESET` 升级为按需适配器降档检测 + 温控/电流收益准入；移除 `watchdog.sh` 实现未充电 100% 零轮询；WebUI 补齐 `warm_hook` 状态与 `LADDER_MV_MARGIN` 调参、修复 360dp 顶栏折行与 SOH/容量截断并清理冗余状态字段。
- **`v1.23.0-auditfix`（`versionCode=84`）**：全仓审计与双轮复核修复——重构 45s 滑动窗预测温控（根治 26 秒砍半过冲）；`TIMER_RESET` 撤票 + 临时禁 VOOC + 遇 SVOOC 立即退出消除 22 秒挂票；拆除 `RE-ENGAGE` 温控清零炸弹与熔断恢复死代码；`done_full` 改为相对滞回 `TERM_SOC - 5` 自动复充；移除死键 `FULL_HOOK_MV`；`menghua_ace5pro_power_policy.ko` 改用零外部符号 `local_irq_save` + acquire/release 自旋锁、消除 TOCTOU、`vote_pre` 加白名单并统一清 `en=0`、宏隔离 `ufcs_probe`；内核钩子统一收口至 `menghua_ace5pro_power_policy.sh` 接管期并热同步；`service.sh`/`watchdog.sh` 加锁防竞态、秒起且支持 `menghua_ace5pro.log` 512KB 3 份轮转；WebUI 支持增量保存、运行期禁清节点、永久保留 CSV + 行数缓存 + 手动删除，修复 Votable 节点卡片排版溢出。
- **`v1.22.1–v1.22.6`**：修复 `mksh` 32 位算术下 `now_ms()` 溢出，改用 `/proc/uptime` 差值时间门；加入 `BUS_DROP` 防抖与 `DROP_RESET/DECAY` 雏形；源码与产物目录彻底分离。
- **`v1.9.0–v1.15.x`**：移除三点折线与 `TEMP_PRESET`/`UFCS_CAP_100W`，转向闭环温控与 `CAP_MAX` 统一封顶；清理前端残留。
- **`v1.5.0–v1.6.3`**：引入 `menghua_ace5pro_power_policy.ko` 的 `vote` 与 `puc_strategy_get_data` 双 kprobe 及 `puc2_strategy_register` 跨版本锚点自定位；引入 `RAMP_COARSE_MA` 起始粗调爬升；移除无效的 APDO 自适应学习。
