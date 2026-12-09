# 内核模块（KO）适配技术文档

> 面向**想适配新内核 / 新机型**的开发者。如果你只是使用现成模块，看 [README 的适配指南](../README.md#-内核模块ko适配指南) 就够了。
>
> 分析对象：[`aapplle/op13-cvchg`](https://github.com/aapplle/op13-cvchg) 的 `src/cvchg.c`（约 65 KB，GPL-2.0）。

---

## 0. 设计原则（先读这个）

本 KO 的所有机制都围绕一条铁律展开：

> **宁可降级成纯用户态控流，也不能在不确定的情况下写内核内存。**

这条原则决定了本文档后面所有设计的形态：

- **为什么用六道校验而不是一次定位**：因为一次失败就可能写错内存地址，代价是整个充电子系统异常
- **为什么指纹失配就 fail-closed 而不是「试着写一下」**：因为 `puc_strategy` 结构体错位后，写入的可能是别的字段
- **为什么保留手工 `ladder_dup_delta` 兜底而不是纯自动**：给调试留一条明确的路，但默认不用
- **为什么适配目标是「多识别」而不是「全适配」**：识别不了就降级，用户仍然能正常充电

**因此，任何后续的通用化方案都必须守住这条底线** —— 新增的机型适配只能是「多认出一个版本」，绝不能变成「在不确定时赌一把」。

---

---

## 1. 源码结构

```
aapplle/op13-cvchg/src/
├── cvchg.c         65 KB    KO 主源码（四个钩子 + 锚点自定位）
├── cvchg.sh        88 KB    用户态主控脚本
├── build.sh        12 KB    编译脚本
├── cvchg.symvers   93 B     内核符号声明（仅 2 个符号）
└── charger_wait.c  10 KB    插电 uevent 监听工具
```

---

## 2. 符号依赖（决定能否跨机型）

`cvchg.symvers` 全文只有两行：

```
0xa65c6def	alt_cb_patch_nops	vmlinux	EXPORT_SYMBOL
0xdcb764ad	memset	vmlinux	EXPORT_SYMBOL
```

**这是能跨机型移植的根本原因** —— 不依赖任何 `oplus_*` 私有导出符号。所有 oplus 驱动内部函数都通过 **kprobe 按符号名** 访问，而不是链接期绑定。

⚠️ **但 CRC 是内核版本相关的**。换内核后这两个 CRC 会变，`insmod` 的符号校验会拒绝加载。这是适配的第一个坎，见第 8 节。

---

## 3. 整体架构

四个运行期可逆机制，全部**零硬编码偏移**，停用/卸载时原子还原：

| 钩子 | 挂载点 | 模式 | 作用 |
|---|---|---|---|
| `ladder_hook` | `puc_strategy_get_data` | kprobe（入口） | 改写阶梯末档 `target_vbat` |
| `full_hook` | `vote` | kprobe（入口） | 撤销满充票 |
| `warm_hook` | `oplus_ufcs_monitor_work` / `oplus_pps_monitor_work` | **动态扫描 + 指纹** | WARM 门槛 44→50°C |
| `pdo_hook` | `oplus_chg_adsp_ufcs_pdo_set` | **动态扫描 + 指纹** | UFCS PDO 就绪位自愈 |

前两个按符号名直接挂 kprobe；后两个需要在函数体内扫描定位具体指令，所以依赖**指令指纹**。

---

## 4. 锚点自定位（整个适配机制的核心）

### 4.1 要解决的问题

`puc_strategy_get_data` 存在**两份同名 LOCAL 实现**，vtable 用的是第二份。两份之间的 delta 每个小版本都不同，实测值：

```
0x2654 / 0x26f0 / 0x260c / 0x2698 / 0x2d1c / 0x2f3c
```

结构体偏移同样每版不同：

```
C15       desc_off = 0x2f0
C16.0.5   desc_off = 0x310
C16.0.10  desc_off = 0x378
C17       desc_off = 0x378
```

**硬编码必然失效**，所以改用锚点反推。

### 4.2 锚点选择依据

`puc2_strategy_register` 在全部已知版本（C15~C17）里都是**唯一的 36 字节 GLOBAL 函数**，其前几条指令用 `adrp + add(sh=0)` 装载 v2 描述符地址，而 `desc+0x38` 就是 `get_data` 指针。

于是完全不依赖 delta / 结构表，**OTA 后自动跟随**。任一步失败 → 不注册钩子（fail-closed）。

### 4.3 解析流程

```c
static int cv_resolve_puc(void)
{
    struct kprobe anchor = { .symbol_name = "puc2_strategy_register" };
    unsigned long an, desc, gd;
    int doff = 0;

    // ① 用临时 kprobe 拿到函数地址（kprobe 是唯一能按名取地址的官方途径）
    if (register_kprobe(&anchor)) return -ENOENT;
    an = (unsigned long)anchor.addr;
    unregister_kprobe(&anchor);
    if (!kaddr_valid(an) || (an & 3)) return -EINVAL;

    // ② 解码前几条指令里的 adrp + add，得到描述符地址
    desc = cv_anchor_desc(an);
    if (!kaddr_valid(desc) || (desc & 7)) return -EINVAL;

    // ③ desc+0x38 即 get_data 指针
    gd = puc_rd_u64((const void *)(desc + 0x38));
    if (!kaddr_valid(gd) || (gd & 3)) return -EINVAL;

    // ④ 入口指纹校验
    if (!puc_entry_ok(cv_rd32(gd))) return -EINVAL;

    // ⑤ 结构偏移指纹解析
    if (!cv_fingerprint(gd, &doff)) return -EINVAL;

    // ⑥ 行步长指纹校验
    if (!cv_has_stride(gd)) return -EINVAL;

    g_puc_addr = gd;
    g_desc_off = doff;
    g_ladder_src = 1;          // 1 = 锚点模式
    return 0;
}
```

### 4.4 锚点解码 `cv_anchor_desc()`

在前 8 条指令里找 `adrp` + `add Xd, Xn, #imm12`（`sh=0`）配对，且要求 Rd 相同、Rn == Rd：

```c
if ((w[i]     & 0x9F000000u) != 0x90000000u) continue;  /* adrp */
if ((w[i + 1] & 0xFFC00000u) != 0x91000000u) continue;  /* add, sh=0 */
if ((w[i]     & 0x1Fu) != (w[i + 1] & 0x1Fu)) continue; /* Rd 相同 */
if ((w[i]     & 0x1Fu) != ((w[i + 1] >> 5) & 0x1Fu)) continue; /* Rn == Rd */
return cv_adrp_add(fn + i * 4, w[i], w[i + 1]);
```

### 4.5 结构偏移指纹 `cv_fingerprint()`

在 `get_data` 入口 **64 条指令**内，找「来自 puc 指针的 `ldr Xt,[base,#o1]`」+「随后同基址家族的 `ldr Wt,[base,#o1+8]`」，验证 `curve_desc` + `cur_level` 的内存布局：

```c
for (i = 0; i < 64; i++) {
    // 追踪 mov xRd, x0 别名（orr xRd, xzr, x0 = 0xAA0003E0 | Rd）
    if ((w[i] & 0xFFFFFFE0u) == 0xAA0003E0u) {
        u32 rd = w[i] & 0x1Fu;
        if (rd < 31) base_mask |= (1u << rd);
        continue;
    }

    // ldr Xt,[Xn,#imm]
    if ((w[i] & 0xFFC00000u) != 0xF9400000u) continue;
    u32 rn1 = (w[i] >> 5) & 0x1Fu;
    if (rn1 != 0 && !(base_mask & (1u << rn1))) continue;   // 基址须为 x0 或其别名

    int o1 = (int)(((w[i] >> 10) & 0xFFFu) * 8);
    if (o1 < 0x200 || o1 > 0x400) continue;                 // 只在这个区间找

    // 向后找 ldr Wt,[Xm,#o1+8]
    for (j = i + 1; j < 64; j++) {
        if ((w[j] & 0xFFC00000u) != 0xB9400000u) continue;
        u32 rn2 = (w[j] >> 5) & 0x1Fu;
        if (!(inner_mask & (1u << rn2))) continue;
        int o2 = (int)(((w[j] >> 10) & 0xFFFu) * 4);
        if (o2 != o1 + 8) continue;
        *desc_off = o1;
        return true;
    }
}
```

**已验证覆盖跨 C15~C17 共 7 个实机 OTA 镜像**——`w[i]` 都以 `x0` 为基址，`w[j]` 以 `x0` 或 `x20`（`mov x20, x0`）为基址。

### 4.6 行步长指纹 `cv_has_stride()`

函数体内应出现 `mov w?,#0x14`（20 = `PUC_ROW_SZ`）：

```c
if ((w[i] & 0xFF800000u) == 0x52800000u && ((w[i] >> 5) & 0xFFFFu) == 0x14u)
    return true;
```

---

## 5. 关键常量

```c
/* 结构布局 */
#define PUC_DUP_DELTA   0x2d1c   /* 参考基线：C16.0.10.501（0x1a4314 - 0x1a15f8）*/
#define PUC_DESC_OFF    0x378    /* 手工 delta 兜底默认偏移（自动模式会被覆盖）*/
#define PUC_ROW_SZ      0x14     /* curve_desc 每行 20 字节 */
#define PUC_ROW_VBAT    0x04     /* 行内 vbat 偏移 */
#define PUC_MAXROWS     32
#define PUC_MAXSAVE     256

/* WARM 钩子 */
#define WARM_TARGET_TEMP      500    /* 50.0°C（0.1°C 单位，严格低于原厂 HIGH 51.0°C）*/
#define WARM_SCAN_MAX_INSNS   4608   /* 0x4800B，覆盖 C15~C17 monitor_work */
#define WARM_SUB10_MAX_INSNS  256    /* 0x400B，覆盖 gauge_update / allow_check */
#define WARM_MAX_CANDS        16

/* PDO 钩子 */
#define PDO_SCAN_MAX_INSNS    512
#define A64_MOV_W0_WZR        0x2A1F03E0u
#define A64_MOV_W0_NEG1       0x12800000u
#define A64_MOV_W0_20         0x52800280u

/* 地址合法性 */
#define KADDR_MIN 0xffff000000000000UL
#define KADDR_MAX ((unsigned long)-4095UL)
```

---

## 6. 模块参数一览（调试用）

全部通过 `/sys/module/cvchg/parameters/` 访问：

| 参数 | 权限 | 说明 |
|---|---|---|
| `full_hook` | 0644 | 满充票拦截开关 |
| `full_debug` | 0644 | 调试输出 |
| `full_stat` | 0444 | 读：`vote_seen blocked kprobe_ok` |
| `ufcs_probe` | 0644 | UFCS 探针开关 |
| `ladder_hook` | 0644 | 阶梯改写开关 |
| `ladder_vbat` | 0644 | 目标末档电压（mV） |
| `ladder_probe` / `ladder_force` | 0644 | 探测 / 强制模式 |
| `ladder_dup_delta` | 0444 | 手工指定 delta（0=自动锚点，兜底/调试） |
| `ladder_reset` | 0200 | 写触发还原 |
| **`puc_stat`** | 0444 | **核心诊断**：`calls patched kprobe_ok poisoned ladder_src desc_off skipped skip_reason` |
| `warm_hook` / `warm_debug` | 0644 | WARM 改写开关 / 调试 |
| `warm_stat` | 0444 | WARM 钩子状态 |
| `pdo_hook` / `pdo_debug` | 0644 | PDO 自愈开关 / 调试 |
| `pdo_stat` | 0444 | PDO 钩子状态 |

### `puc_stat` 字段解读

```
calls      钩子被调用次数（应持续增长）
patched    实际改写次数
kprobe_ok  1 = 探针注册成功
poisoned   1 = 触发保护停止（异常）
ladder_src 0=未启用  1=锚点自定位  2=手工 delta
desc_off   运行时解析出的结构偏移（用来核对版本）
skipped    跳过次数
skip_reason 失败原因（fail-closed 时看这个）
```

---

## 7. 编译与部署

```bash
# 内核源码树（OnePlusOSS 分支）
KT=/path/to/android_kernel_common_oneplus_sm8750-oneplus-sm8750_<你的分支>

# 两个符号的 CRC 必须来自目标内核的 Module.symvers
#   alt_cb_patch_nops
#   memset
EXTRA_SYMVERS=./cvchg.symvers ./build.sh

# 产物 -> bin/menghua_ace5pro_power_policy.ko
```

编译参数：`ARCH=arm64 LLVM=1 M=$BUILD KBUILD_EXTRA_SYMBOLS=$EXTRA_SYMVERS modules`

---

## 8. 多版本多机型适配：需要收集什么

如果你想让我们（或你自己）支持一个新内核，请提供以下信息。**缺任何一项都无法准确定位问题**：

### 必需项

| # | 项目 | 获取方式 | 用途 |
|---|---|---|---|
| 1 | **内核版本** | `uname -r` | 判断是否 `6.6.118*`，以及与原版差异 |
| 2 | **`puc_stat` 全文** | `cat /sys/module/cvchg/parameters/puc_stat` | 看锚点是否解析成功、`desc_off` 实际值、`skip_reason` |
| 3 | **`dmesg` 相关行** | `dmesg \| grep -i cvchg` | 看 `anchor ok` / `anchor XXX 不可解析` / `指纹未匹配` |
| 4 | **机型 + ColorOS 版本** | 设置 → 关于手机 | 建立版本对照表 |
| 5 | **符号 CRC** | 从目标内核源码的 `Module.symvers` 里取 `alt_cb_patch_nops` 和 `memset` 两行 | 重编 KO 用 |

### 深度适配需要的

| # | 项目 | 获取方式 | 用途 |
|---|---|---|---|
| 6 | **`oplus_chg_v2.ko`** | 从设备 `/vendor/lib/modules/oplus_chg_v2.ko` 或对应分区镜像提取 | 反汇编提取 `puc_strategy_get_data` / `monitor_work` / `adsp_ufcs_pdo_set` 的指令指纹，扩充指纹库 |
| 7 | **`Module.symvers`** | 内核源码树根目录 | 确认是否有其他隐式符号依赖 |
| 8 | **`kallsyms` 里关键函数是否存在** | `grep -E 'puc2_strategy_register\|puc_strategy_get_data\|oplus_chg_adsp_ufcs_pdo_set' /proc/kallsyms` | 确认锚点函数没被改名/删除 |

### 反馈模板

```
机型：一加 Ace 5 Pro (PKR110)
ColorOS：17.0.0.101(CN01)
内核：6.6.118-android15-8-g9bc34d5b0c79-abogki537459655-4k

puc_stat:
calls patched kprobe_ok poisoned ladder_src desc_off skipped skip_reason
1234  1200    1          0        1          0x378     0       

dmesg | grep cvchg:
cvchg: anchor ok get_data=ffffff8008xxxxxx desc_off=0x378
cvchg: warm_hook cand=3 target=0x... ok
```

---

## 9. 通用方案的可行性

### 9.1 现有设计已经解决了什么

| 问题 | 现有解法 |
|---|---|
| 函数地址变化 | kprobe 按符号名挂载 |
| 同名函数多份实现 | 锚点反推 + 入口指纹 |
| 结构体偏移变化 | 运行时 `cv_fingerprint()` 解析 |
| 指令被编译器重排 | 64 条指令窗口 + 别名追踪（`mov xRd,x0`） |
| 定位错误导致写坏内存 | 六道校验 + fail-closed |

**这套机制已经跨 C15~C17 的 7 个实机镜像验证过，本身就有很强的通用性。**

### 9.2 剩余障碍与解法

| 障碍 | 影响 | 解法 |
|---|---|---|
| **符号 CRC 绑定** | 换内核 `insmod` 直接拒载 | ① 内置多版本 CRC 表，运行时选；② `insmod --force`；③ 彻底去掉这两个依赖（需验证 `alt_cb_patch_nops` 是否真的被用到） |
| **锚点函数被改名/删除** | `cv_resolve_puc()` 直接 `-ENOENT` | 候选锚点列表 + 逐个尝试 |
| **指纹失配** | `pdo_hook` / `warm_hook` 定位不到 | 扩大指纹库；改从 `kallsyms` + 反汇编动态推导 |
| **结构布局大改** | 即使偏移对上也可能读错字段 | 保持四重值域校验（安全已有保障，最坏结果是降级） |

### 9.3 建议的推进路线

**第一阶段（成本低、收益高）**

1. 收集更多机型的 `oplus_chg_v2.ko`，用脚本批量提取指纹，建成**指纹数据库**
2. KO 里把单一指纹改成**指纹数组**，逐条尝试匹配
3. 建立 CRC 表（按 `uname -r` 索引）

**第二阶段（中等成本）**

4. 把锚点候选从 1 个扩到多个（`puc2_strategy_register` 之外，找其他稳定 GLOBAL 函数）
5. 加载失败时给出**明确的诊断输出**（现在只有 `skip_reason`，可以更详细）

**第三阶段（高成本，可选）**

6. 完全绕开硬编码指纹：加载时用 kallsyms 拿函数地址，再用轻量反汇编器动态分析（相当于把 `cv_fingerprint` 泛化）
7. 支持 `puc_strategy` 结构体的多套布局定义

### 9.4 一个重要原则

**这个模块是安全优先的**。宁可降级成纯用户态控流，也不能在不确定的情况下写内核内存。

所以「通用方案」的目标应该是：

> **尽可能多识别 → 识别不了就安静降级 → 把失败原因写进 `puc_stat` 方便远程诊断**

而不是「强行适配所有内核」。后者风险太高——写错结构体偏移可能导致充电异常甚至更严重的问题。

---

## 10. 相关链接

- 原模块：[`aapplle/op13-cvchg`](https://github.com/aapplle/op13-cvchg)（GPL-2.0）
- 本项目的 KO：[`bin/menghua_ace5pro_power_policy.ko`](../bin/)（内部模块名仍为 `cvchg`）
- 适配指南（面向用户）：[README](../README.md#-内核模块ko适配指南)
