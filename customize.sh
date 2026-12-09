#!/system/bin/sh
SKIPUNZIP=0
_ver=$(awk -F= '$1=="version"{print $2; exit}' "$MODPATH/module.prop" 2>/dev/null | tr -d '\r ')
[ -n "$_ver" ] || _ver="V2.0.0"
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
ui_print "- media_volume: 媒体音量 15/30/50 或 5–100 自定义总档位（重启生效）"
ui_print "- zram: 开机按配置重建 zram0，容量 10–24G 预设/自定义，算法自动检测内核支持"
ui_print "- webui_config: KernelSU/Magisk WebUI 配置、状态与监控"
ui_print "- 55W PPS 的硬前提是已刷入本机配套 DTBO；未刷 DTBO 时 5A 请求会被原厂过流/满充判据打断"
ui_print "- 内置 menghua_ace5pro_power_policy.ko 已在一加 Ace 5 Pro 6.6.118 系列内核实测可加载；启动时自动用 puc_stat 校验钩子，不可用时降级用户态控充"

_modpath_norm=${MODPATH%/}
_new_conf="$MODPATH/menghua_ace5pro.conf"
_have_conf=0

# 设置/追加一个配置键（不破坏其他注释与未知键）
_set_conf_key() {
    local _k=$1 _v=$2 _f=$3
    [ -n "$_k" ] && [ -n "$_f" ] || return 1
    if grep -q "^${_k}=" "$_f" 2>/dev/null; then
        sed -i "s|^${_k}=.*|${_k}=${_v}|" "$_f" 2>/dev/null || true
    else
        printf '%s=%s\n' "$_k" "$_v" >> "$_f"
    fi
}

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
    # 触控按应用规则与应用名称映射（用户数据，必须跨升级保留）
    if [ -f "$_cur/touch_rules.conf" ]; then
        ui_print "- 保留触控按应用规则: touch_rules.conf"
        cp -af "$_cur/touch_rules.conf" "$MODPATH/touch_rules.conf"
    fi
    if [ -f "$_cur/app_names.conf" ]; then
        ui_print "- 保留应用名称映射: app_names.conf"
        cp -af "$_cur/app_names.conf" "$MODPATH/app_names.conf"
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

# ---- 合并独立音量模块 ACDH（30阶音量）的档位并移除，避免两个模块写同一属性 ----
_acdh_old=/data/adb/modules/ACDH
if [ -d "$_acdh_old" ] && [ "$_acdh_old" != "$_modpath_norm" ]; then
    _acdh_steps=0
    _acdh_raw=""
    if [ -f "$_acdh_old/system.prop" ]; then
        _acdh_raw=$(awk -F= '
            /^[[:space:]]*ro\.config\.media_vol_steps[[:space:]]*=/ {
                v=$2; gsub(/[[:space:]\r]/, "", v); print v; exit
            }
        ' "$_acdh_old/system.prop" 2>/dev/null)
    fi
    if [ -z "$_acdh_raw" ] && command -v getprop >/dev/null 2>&1; then
        _acdh_raw=$(getprop ro.config.media_vol_steps 2>/dev/null | tr -d '\r ')
    fi
    case "$_acdh_raw" in
        ''|*[!0-9]*) _acdh_steps=0 ;;
        *) _acdh_steps=$((_acdh_raw + 1)) ;;
    esac
    if [ "$_acdh_steps" -lt 5 ] || [ "$_acdh_steps" -gt 100 ]; then
        _acdh_steps=0
    fi
    if [ -f "$_new_conf" ] && [ "$_acdh_steps" -ge 5 ]; then
        _set_conf_key MEDIA_VOLUME_STEPS "$_acdh_steps" "$_new_conf"
        ui_print "- 已合并音量档位: ${_acdh_steps} 阶（属性值 $((_acdh_steps - 1))，重启后生效）"
    fi
    touch "$_acdh_old/disable" "$_acdh_old/remove" 2>/dev/null
    rm -rf "$_acdh_old" 2>/dev/null
    if [ -d "$_acdh_old" ]; then
        ui_print "- 警告: 独立音量模块未能完全删除，已标记 remove（重启后不再加载）"
    else
        ui_print "- 已移除独立音量模块，媒体音量由本模块统一接管"
    fi
fi

# ---- 合并独立 ZRAM 模块 Easy_ZRAM 的容量/算法并移除，避免开机双重建 zram0 ----
_zram_old=/data/adb/modules/Easy_ZRAM
if [ -d "$_zram_old" ] && [ "$_zram_old" != "$_modpath_norm" ]; then
    _zram_active=1
    [ -f "$_zram_old/disable" ] && _zram_active=0
    _zram_algo=""
    _zram_size_mb=0
    if [ -f "$_zram_old/service.sh" ]; then
        _zram_algo=$(sed -n 's/^[[:space:]]*ZRAM_ALGO=["'\'']*\([A-Za-z0-9_-][A-Za-z0-9_-]*\)["'\'']*.*/\1/p' "$_zram_old/service.sh" 2>/dev/null | head -n 1)
        _zram_size_raw=$(sed -n 's/^[[:space:]]*ZRAM_SIZE=["'\'']*\([0-9][0-9]*[GgMm]\)["'\'']*.*/\1/p' "$_zram_old/service.sh" 2>/dev/null | head -n 1)
        if [ -n "$_zram_size_raw" ]; then
            _zram_size_num=${_zram_size_raw%?}
            _zram_size_unit=${_zram_size_raw#"$_zram_size_num"}
            case "$_zram_size_unit" in
                G|g) _zram_size_mb=$((_zram_size_num * 1024)) ;;
                M|m) _zram_size_mb=$_zram_size_num ;;
            esac
        fi
    fi
    [ -n "$_zram_algo" ] || _zram_algo=zstd
    case "$_zram_algo" in
        *[!A-Za-z0-9_-]*) _zram_algo=zstd ;;
    esac
    [ "${#_zram_algo}" -le 24 ] || _zram_algo=zstd
    if [ "$_zram_size_mb" -lt 256 ] || [ "$_zram_size_mb" -gt 32768 ]; then
        _zram_size_mb=16384
    fi
    if [ -f "$_new_conf" ] && [ "$_zram_active" = "1" ]; then
        _set_conf_key ZRAM_ENABLE 1 "$_new_conf"
        _set_conf_key ZRAM_ALGO "$_zram_algo" "$_new_conf"
        _set_conf_key ZRAM_SIZE_MB "$_zram_size_mb" "$_new_conf"
        ui_print "- 已合并 ZRAM 配置: ${_zram_size_mb}MB / ${_zram_algo}，开机由本模块接管"
    elif [ "$_zram_active" != "1" ]; then
        ui_print "- 独立 ZRAM 模块处于禁用状态，仅移除模块，ZRAM 继续保持关闭"
    fi
    touch "$_zram_old/disable" "$_zram_old/remove" 2>/dev/null
    pkill -f "$_zram_old/service.sh" 2>/dev/null
    rm -rf "$_zram_old" 2>/dev/null
    if [ -d "$_zram_old" ]; then
        ui_print "- 警告: 独立 ZRAM 模块未能完全删除，已标记 remove（重启后不再加载）"
    else
        ui_print "- 已移除独立 ZRAM 模块，ZRAM 由本模块统一接管"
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
    # V2.0.0 新增：媒体音量与 ZRAM
    grep -q '^MEDIA_VOLUME_STEPS=' "$_new_conf" 2>/dev/null || {
        printf '\n# ---- 媒体音量总阶数 ----\n# 15/30/50 或 5..100 自定义；写入 ro.config.media_vol_steps = 总阶数 - 1；0 = 不覆盖\nMEDIA_VOLUME_STEPS=30\n' >> "$_new_conf"
    }
    grep -q '^ZRAM_ENABLE=' "$_new_conf" 2>/dev/null || {
        printf '\n# ---- ZRAM ----\n# 1 = 开机按下方配置重建 zram0；0 = 不接管\nZRAM_ENABLE=0\n' >> "$_new_conf"
    }
    grep -q '^ZRAM_ALGO=' "$_new_conf" 2>/dev/null || {
        printf 'ZRAM_ALGO=zstd\n' >> "$_new_conf"
    }
    grep -q '^ZRAM_SIZE_MB=' "$_new_conf" 2>/dev/null || {
        printf 'ZRAM_SIZE_MB=16384\n' >> "$_new_conf"
    }
    # V2.0.0 新增：2% 防超级省电（默认关闭）
    grep -q '^LOW_BATT_HOLD_ENABLE=' "$_new_conf" 2>/dev/null || {
        printf '\n# ---- 2%% 防超级省电 ----\n# 1 = 电量 <=2%% 时伪装显示为 2%%，避免系统强制进入超级省电；0 = 不干预（默认）\nLOW_BATT_HOLD_ENABLE=0\n' >> "$_new_conf"
    }
fi

# ---- 合并解容辅助 DTBO（dtbo_desc_module）的 2% 防省电开关并移除，避免双份 dumpsys 伪装 ----
# 该模块的 service.sh 常驻循环用 dumpsys battery set level 2 防止超级省电，
# 与本模块 LOW_BATT_HOLD_ENABLE 功能重复。这里读取它的启用状态合并为开关值后移除。
# 注意：该模块的 deep_dischg 复位与 bcc_current 放开不搬入（会与智能温控冲突）。
_dtbo_old=/data/adb/modules/dtbo_desc_module
if [ -d "$_dtbo_old" ] && [ "$_dtbo_old" != "$_modpath_norm" ]; then
    _dtbo_active=1
    [ -f "$_dtbo_old/disable" ] && _dtbo_active=0
    # 只有当对方确实在跑 2% 伪装时才把本模块开关打开
    _dtbo_has_fake=0
    if [ -f "$_dtbo_old/service.sh" ] && grep -q 'dumpsys battery set level' "$_dtbo_old/service.sh" 2>/dev/null; then
        _dtbo_has_fake=1
    fi
    if [ -f "$_new_conf" ] && [ "$_dtbo_active" = "1" ] && [ "$_dtbo_has_fake" = "1" ]; then
        _set_conf_key LOW_BATT_HOLD_ENABLE 1 "$_new_conf"
        ui_print "- 已合并 2% 防省电开关：开启（原解容辅助模块正在伪装电量）"
    elif [ "$_dtbo_active" != "1" ]; then
        ui_print "- 解容辅助 DTBO 处于禁用状态，仅移除模块，2% 防省电保持关闭"
    fi
    touch "$_dtbo_old/disable" "$_dtbo_old/remove" 2>/dev/null
    pkill -f "$_dtbo_old/service.sh" 2>/dev/null
    rm -rf "$_dtbo_old" 2>/dev/null
    if [ -d "$_dtbo_old" ]; then
        ui_print "- 警告: 解容辅助 DTBO 未能完全删除，已标记 remove（重启后不再加载）"
    else
        ui_print "- 已移除解容辅助 DTBO，2% 防省电由本模块统一接管"
    fi
fi

# 生成模块 system.prop（resetprop 在开机时写入只读属性 ro.config.media_vol_steps）
# 属性值 = 总档位 - 1；0 表示不覆盖系统默认值，不生成 system.prop。
_vol_steps=$(awk -F= '
    /^[[:space:]]*MEDIA_VOLUME_STEPS[[:space:]]*=/ {
        v=$2; gsub(/[[:space:]\r]/, "", v); print v; exit
    }
' "$_new_conf" 2>/dev/null)
case "$_vol_steps" in
    ''|*[!0-9]*) _vol_steps=30 ;;
esac
if [ "$_vol_steps" -eq 0 ]; then
    rm -f "$MODPATH/system.prop" 2>/dev/null
else
    {
        printf '# Managed by Menghua Ace 5 Pro Tool (MHT)\n'
        printf '# Total media volume steps = ro.config.media_vol_steps + 1\n'
        printf 'ro.config.media_vol_steps=%s\n' "$((_vol_steps - 1))"
    } > "$MODPATH/system.prop" 2>/dev/null
    if [ -f "$MODPATH/system.prop" ]; then
        chmod 0644 "$MODPATH/system.prop" 2>/dev/null
        ui_print "- 媒体音量: ${_vol_steps} 阶（属性值 $((_vol_steps - 1))），重启后生效"
    fi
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
