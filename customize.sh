#!/system/bin/sh
SKIPUNZIP=0
_ver=$(awk -F= '$1=="version"{print $2; exit}' "$MODPATH/module.prop" 2>/dev/null | tr -d '\r ')
[ -n "$_ver" ] || _ver="V1.1.0"
_model=""
_device=""
if command -v getprop >/dev/null 2>&1; then
    _model=$(getprop ro.product.model 2>/dev/null)
    _device=$(getprop ro.product.device 2>/dev/null)
fi

ui_print "- 梦华 Ace 5 Pro 工具箱（Menghua Tool for Ace 5 Pro / MHT）${_ver}"
ui_print "- 当前设备: ${_model:-未知} / ${_device:-未知}"
case "$_model$_device" in
    *PKR110*|*Ace5Pro*|*Ace\ 5\ Pro*|*ace5pro*) ;;
    *) ui_print "- 警告: 未识别到 PKR110，默认电压/电流按 Ace 5 Pro 设定，请确认机型后再使用" ;;
esac
ui_print "- 内置组件: power_policy / charge_monitor / touch_policy / webui_config"
ui_print "- power_policy: UFCS/PPS 恒压、55W PPS、2.8V 关机、智能温控与协议控制"
ui_print "- charge_monitor: 充电曲线 CSV 记录、会话历史与 WebUI 图表"
ui_print "- touch_policy: 触控 XML 覆盖 + 120/240/360Hz 或 60–1000Hz 自定义采样率"
ui_print "- webui_config: KernelSU/Magisk WebUI 配置、状态与监控"
ui_print "- 55W PPS 的硬前提是已刷入本机配套 DTBO；未刷 DTBO 时 5A 请求会被原厂过流/满充判据打断"
ui_print "- 内置 menghua_ace5pro_power_policy.ko 已在一加 Ace 5 Pro 6.6.118 系列内核实测可加载；启动时自动用 puc_stat 校验钩子，不可用时降级用户态控充"

_modpath_norm=${MODPATH%/}
_new_conf="$MODPATH/menghua_ace5pro.conf"
_have_conf=0

# 原地安装（MODPATH 即模块目录）时，现有配置就是用户配置
[ "$_modpath_norm" = "/data/adb/modules/menghua_ace5pro" ] && [ -f "$_new_conf" ] && _have_conf=1

# 覆盖升级：保留当前新模块目录中的配置与历史记录
if [ -n "$_modpath_norm" ] && [ "$_modpath_norm" != "/data/adb/modules/menghua_ace5pro" ]; then
    _cur=/data/adb/modules/menghua_ace5pro
    if [ -f "$_cur/menghua_ace5pro.conf" ]; then
        ui_print "- 保留已有配置: menghua_ace5pro.conf"
        cp -af "$_cur/menghua_ace5pro.conf" "$_new_conf"
        _have_conf=1
    fi
    if [ -d "$_cur/logs" ]; then
        ui_print "- 保留历史日志与充电记录: logs/"
        mkdir -p "$MODPATH/logs"
        cp -af "$_cur/logs/." "$MODPATH/logs/" 2>/dev/null
        rm -rf "$MODPATH/logs/.menghua_ace5pro.lock" \
               "$MODPATH/logs/.service.lock" \
               "$MODPATH/logs/.conf.lock" \
               "$MODPATH/logs"/.*.lock.stale.* 2>/dev/null
        rm -f "$MODPATH/logs/.ht_hold" \
              "$MODPATH/logs/.thermal" \
              "$MODPATH/logs/.state" \
              "$MODPATH/logs/.touch_state" \
              "$MODPATH/logs/.shell_inject" \
              "$MODPATH/logs/.thermal.tmp."* \
              "$MODPATH/logs/.state.tmp."* 2>/dev/null
    fi
fi
# ---- 从旧 pkr110_menghuaovo 模块迁移配置、日志与 CSV ----
_old=/data/adb/modules/pkr110_menghuaovo
if [ -d "$_old" ] && [ "$_old" != "$_modpath_norm" ]; then
    ui_print "- 检测到旧 PKR110-menghuaovo 模块，迁移配置与历史记录"
    if [ "$_have_conf" = "0" ] && [ -f "$_old/pkr110.conf" ]; then
        cp -af "$_old/pkr110.conf" "$_new_conf"
        _have_conf=1
        ui_print "- 已迁移旧配置: pkr110.conf -> menghua_ace5pro.conf"
    fi
    if [ -d "$_old/logs" ]; then
        mkdir -p "$MODPATH/logs"
        for f in "$_old"/logs/pkr110.log*; do
            [ -f "$f" ] || continue
            case "${f##*/}" in
                pkr110.log)   _dst="$MODPATH/logs/menghua_ace5pro.log" ;;
                pkr110.log.*) _dst="$MODPATH/logs/menghua_ace5pro.log.${f##*.}" ;;
                *) continue ;;
            esac
            [ -e "$_dst" ] || cp -af "$f" "$_dst"
        done
        for f in "$_old"/logs/pkr110-run-*.csv*; do
            [ -f "$f" ] || continue
            _b=${f##*/}
            _b=${_b#pkr110-run-}
            _dst="$MODPATH/logs/menghua_ace5pro-run-$_b"
            [ -e "$_dst" ] || cp -af "$f" "$_dst"
        done
        ui_print "- 已迁移历史日志与 CSV"
    fi
    touch "$_old/disable" "$_old/remove" 2>/dev/null
    rm -rf "$_old" 2>/dev/null
    if [ -d "$_old" ]; then
        ui_print "- 警告: 旧模块目录未能完全删除，已标记 disable/remove（重启后不再加载）"
    else
        ui_print "- 已移除旧 PKR110-menghuaovo 模块目录"
    fi
fi

# ---- 从更早的 cvchg 模块迁移（仅在没有更新配置时）----
_old=/data/adb/modules/cvchg
if [ -d "$_old" ] && [ "$_old" != "$_modpath_norm" ]; then
    ui_print "- 检测到旧 cvchg 模块，迁移配置与历史记录"
    if [ "$_have_conf" = "0" ] && [ -f "$_old/cvchg.conf" ]; then
        cp -af "$_old/cvchg.conf" "$_new_conf"
        _have_conf=1
        sed -i 's/^PPS_CAP_MAX=.*/PPS_CAP_MAX=5000/' "$_new_conf" 2>/dev/null || true
        grep -q '^PPS_CAP_MAX=' "$_new_conf" 2>/dev/null || echo 'PPS_CAP_MAX=5000' >> "$_new_conf"
        sed -i 's/^SHUTDOWN_VOLTAGE=.*/SHUTDOWN_VOLTAGE=2800/' "$_new_conf" 2>/dev/null || true
        grep -q '^SHUTDOWN_VOLTAGE=' "$_new_conf" 2>/dev/null || echo 'SHUTDOWN_VOLTAGE=2800' >> "$_new_conf"
        ui_print "- 已迁移旧配置: cvchg.conf -> menghua_ace5pro.conf"
    fi
    if [ -d "$_old/logs" ]; then
        mkdir -p "$MODPATH/logs"
        for f in "$_old"/logs/cvchg.log*; do
            [ -f "$f" ] || continue
            case "${f##*/}" in
                cvchg.log)   _dst="$MODPATH/logs/menghua_ace5pro.log" ;;
                cvchg.log.*) _dst="$MODPATH/logs/menghua_ace5pro.log.${f##*.}" ;;
                *) continue ;;
            esac
            [ -e "$_dst" ] || cp -af "$f" "$_dst"
        done
        for f in "$_old"/logs/cvchg-run-*.csv*; do
            [ -f "$f" ] || continue
            _b=${f##*/}
            _b=${_b#cvchg-run-}
            _dst="$MODPATH/logs/menghua_ace5pro-run-$_b"
            [ -e "$_dst" ] || cp -af "$f" "$_dst"
        done
        ui_print "- 已迁移历史日志与 CSV"
    fi
    touch "$_old/disable" "$_old/remove" 2>/dev/null
    rm -rf "$_old" 2>/dev/null
    if [ -d "$_old" ]; then
        ui_print "- 警告: 旧 cvchg 目录未能完全删除，已标记 disable/remove（重启后不再加载）"
    else
        ui_print "- 已移除旧 cvchg 模块目录"
    fi
fi

# ---- 接管独立触控模块 OPlusTouchOptimize_ACE5P 的配置并移除，避免双写 ----
_touch_old=/data/adb/modules/OPlusTouchOptimize_ACE5P
if [ -d "$_touch_old" ] && [ "$_touch_old" != "$_modpath_norm" ]; then
    ui_print "- 检测到独立触控模块，正在合并其采样率设置"
    _ten=1
    _tr=360
    if [ -f "$_touch_old/touch.conf" ]; then
        while IFS='=' read -r _k _v || [ -n "$_k" ]; do
            case "$_k" in
                enabled) case "$_v" in 0|1) _ten=$_v ;; esac ;;
                rate)    case "$_v" in ''|*[!0-9]*) ;; *) _tr=$_v ;; esac ;;
            esac
        done < "$_touch_old/touch.conf"
    fi
    case "$_tr" in ''|*[!0-9]*) _tr=360 ;; esac
    [ "$_tr" -lt 60 ] && _tr=360
    [ "$_tr" -gt 1000 ] && _tr=360
    if [ -f "$_new_conf" ]; then
        if grep -q '^TOUCH_ENABLE=' "$_new_conf" 2>/dev/null; then
            sed -i "s/^TOUCH_ENABLE=.*/TOUCH_ENABLE=$_ten/" "$_new_conf" 2>/dev/null || true
        else
            printf '\n# ---- 触控优化 ----\nTOUCH_ENABLE=%s\n' "$_ten" >> "$_new_conf"
        fi
        if grep -q '^TOUCH_RATE=' "$_new_conf" 2>/dev/null; then
            sed -i "s/^TOUCH_RATE=.*/TOUCH_RATE=$_tr/" "$_new_conf" 2>/dev/null || true
        else
            printf 'TOUCH_RATE=%s\n' "$_tr" >> "$_new_conf"
        fi
    fi
    ui_print "- 已合并触控配置: TOUCH_ENABLE=$_ten TOUCH_RATE=${_tr}Hz"
    touch "$_touch_old/disable" "$_touch_old/remove" 2>/dev/null
    pkill -f "$_touch_old/service.sh" 2>/dev/null
    pkill -f "httpd -p 127.0.0.1:18080" 2>/dev/null
    rm -rf "$_touch_old" 2>/dev/null
    if [ -d "$_touch_old" ]; then
        ui_print "- 警告: 独立触控模块未能完全删除，已标记 remove（重启后不再加载）"
    else
        ui_print "- 已移除独立触控模块，触控功能由 touch_policy 接管"
    fi
fi

# 清理历史配置中的 NUL 填充与 CR，避免 grep/sed 将配置识别为二进制
if [ -f "$_new_conf" ] && command -v tr >/dev/null 2>&1; then
    if tr -d '\000\r' < "$_new_conf" > "$_new_conf.clean" 2>/dev/null; then
        mv -f "$_new_conf.clean" "$_new_conf" 2>/dev/null || rm -f "$_new_conf.clean" 2>/dev/null
    else
        rm -f "$_new_conf.clean" 2>/dev/null
    fi
fi

# 旧配置补齐触控键（V1.1.0 新增）
if [ -f "$_new_conf" ]; then
    grep -q '^TOUCH_ENABLE=' "$_new_conf" 2>/dev/null || {
        printf '\n# ---- 触控优化 ----\nTOUCH_ENABLE=1\n' >> "$_new_conf"
    }
    grep -q '^TOUCH_RATE=' "$_new_conf" 2>/dev/null || {
        printf 'TOUCH_RATE=360\n' >> "$_new_conf"
    }
fi

set_perm_recursive "$MODPATH/bin" 0 0 0755 0755
[ -f "$MODPATH/bin/menghua_ace5pro_power_policy.ko" ] && set_perm "$MODPATH/bin/menghua_ace5pro_power_policy.ko" 0 0 0644
[ -d "$MODPATH/lib" ] && set_perm_recursive "$MODPATH/lib" 0 0 0755 0644
[ -d "$MODPATH/webroot" ] && set_perm_recursive "$MODPATH/webroot" 0 0 0755 0644
[ -d "$MODPATH/touch" ] && set_perm_recursive "$MODPATH/touch" 0 0 0755 0644
set_perm "$MODPATH/service.sh" 0 0 0755
set_perm "$MODPATH/post-fs-data.sh" 0 0 0755
[ -f "$MODPATH/uninstall.sh" ] && set_perm "$MODPATH/uninstall.sh" 0 0 0755
set_perm "$_new_conf" 0 0 0644
