# APK 外壳构建说明

梦华 Ace 5 Pro 工具箱的可选图形界面外壳。

**纯体验优化，不改变任何模块功能。** 装与不装，模块行为完全一致。

---

## 这是什么

一个只有 173 KB 的 WebView 壳，把模块的 `webroot/` 包裹成独立应用，省去「打开管理器 → 模块列表 → 点打开」三层操作。

```
模块（负责实际执行）
  ↕  文件系统 + bin/menhua_ace5pro_webui.sh
APK（只负责图形界面）
```

APK **不参与任何控制逻辑**，所有实际执行仍由模块的 shell 脚本完成。

---

## 架构

| 文件 | 职责 |
|---|---|
| `MainActivity.java` | WebView 宿主、资源复制、系统栏 insets、返回键接管、外链跳转 |
| `ShellExecutor.java` | 常驻 `su` 进程封装，哨兵分隔输出与退出码，看门狗超时 |
| `KsuBridge.java` | 注入 `window.ksu`（`exec` / `moduleInfo`），供 WebUI 零改动调用 |
| `build.py` | 跨平台构建脚本，无 Gradle |

### 关键实现点

**为什么用常驻 su 进程**
每条命令都 `fork` 一次 `su` 要 50–100 ms，WebUI 轮询密集时会明显卡顿。这里只启动一次，之后复用 stdin/stdout。

**怎么区分输出与退出码**
写完命令后追加一行哨兵：

```sh
(命令) 2>&1
echo "__MENGHUA_DONE__${?}"
```

读到以 `__MENGHUA_DONE__` 开头的行即为结束，后半段是退出码。

**为什么复制 webroot 而不是直接加载**
模块目录 `/data/adb/modules/.../webroot` 属主是 root，SELinux 上下文与 URL 不匹配，WebView 的 `file://` 无法直接读。复制到应用私有目录后：

```sh
cp -rf <模块webroot>/. '<应用私有目录>'
chown -R <应用uid>:<应用uid> '<应用私有目录>'   # 必须，否则 700 权限下应用自己读不到
chmod -R 700 '<应用私有目录>'
```

**为什么用 `shouldInterceptRequest` 而不是 `loadDataWithBaseURL`**
虚拟主机方案（`https://appassets.local/`）让相对路径、`fetch`、`XHR` 全部正常工作，且不会和真实网络混淆。站外链接在 `shouldOverrideUrlLoading` 里跳浏览器。

---

## 构建

### 依赖

| 组件 | 要求 |
|---|---|
| JDK | 17（`javac` / `keytool`） |
| Android SDK | 含 `build-tools`（34.x 优先）与 `platforms/android-34` |
| Python | 3.8+，需 `Pillow` |

SDK 通过 `ANDROID_HOME` / `ANDROID_SDK_ROOT` 探测；未设置时回退常见路径。

### 命令

```bash
cd apk
python build.py
```

输出：`menghua-ace5pro-toolbox-<version>.apk`

版本号从 `../module.prop` 读取，**不要在别处写死**。

### 构建流程

```
生成各密度图标
  → aapt2 compile     编译资源
  → aapt2 link        链接资源 + 生成 R.java
  → javac             编译 Java
  → d8                转 dex
  → 打包 classes.dex
  → zipalign          4 字节对齐
  → apksigner         签名
```

### 注意：aapt2 不支持中文路径

当项目路径含非 ASCII 字符时，脚本会自动把源码复制到系统临时目录构建，产物再复制回来。CI 上路径是纯 ASCII，走直通分支。

### 环境变量（可选）

| 变量 | 默认 | 说明 |
|---|---|---|
| `KS_PASS` | `menghua2024` | 签名密钥密码 |
| `KS_ALIAS` | `menghua` | 签名别名 |
| `KS_PATH` | `apk/menghua.jks` | 密钥路径 |

CI 里由 GitHub Secrets 提供（`KEYSTORE_BASE64` / `KS_PASS` / `KS_ALIAS`），workflow 先解码再构建。

---

## 签名

`menghua.jks` **不入库**（`.gitignore` 已排除）。丢失后无法更新已安装的 APK —— 只能换签名，用户必须卸载重装。

备份位置：

1. 本地 `apk/menghua.jks`
2. GitHub Secret `KEYSTORE_BASE64`（base64 编码）

证书指纹（SHA-256）：

```
c50117aa4ad341b5153c4fd34cad24597d2e6c411c2f55c84156e98b46f18c5d
```

---

## 已知边界

| 限制 | 说明 |
|---|---|
| 必须有 root | SukiSU 的 root 隐藏会让未授权应用看不到 `su`，需先在管理器授权 |
| 依赖模块本体 | 模块未安装或未重启时提示「未检测到模块」 |
| 不支持低于 API 29 | `minSdk=29`，WebView 特性依赖较新版本 |
| 每次启动重新复制 webroot | 保证界面与模块版本同步，代价是启动多约 100 ms |

---

## 调试

```bash
# 看注入桥的日志
adb logcat -s MenghuaShell

# 检查应用私有目录里的资源
adb shell su -c 'ls -la /data/data/com.menghua.ace5pro/files/webroot/'
```

错误页会直接显示 `spawn` 失败的具体路径与 errno，便于判断是 PATH 问题还是权限问题。
