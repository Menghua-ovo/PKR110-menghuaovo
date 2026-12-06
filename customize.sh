#!/system/bin/sh
SKIPUNZIP=0
_ver=$(awk -F= '$1=="version"{print $2; exit}' "$MODPATH/module.prop" 2>/dev/null | tr -d '\r ')
[ -n "$_ver" ] || _ver="PKR110-menghuaovo"
_model=""
_device=""
if command -v getprop >/dev/null 2>&1; then
    _model=$(getprop ro.product.model 2>/dev/null)
    _device=$(getprop ro.product.device 2>/dev/null)
fi
ui_print "- PKR110-menghuaovo ${_ver} UFCS/PPS 恒压充电 (一加 Ace 5 Pro PKR110)"
ui_print "- 当前设备: ${_model:-未知} / ${_device:-未知}"
case "$_model$_device" in
    *PKR110*|*Ace5Pro*|*Ace\ 5\ Pro*|*ace5pro*) ;;
    *) ui_print "- 警告: 未识别到 PKR110，默认电压/电流按 Ace 5 Pro 设定，请确认机型后再使用" ;;
esac
ui_print "- 内置 pkr110_menghuaovo.ko 已在一加 Ace 5 Pro 6.6.118 系列内核实测可加载；启动时自动用 puc_stat 校验钩子，不可用时降级用户态控充"
ui_print "- 55W PPS 的硬前提是已刷入本机配套 DTBO；未刷 DTBO 时 5A 请求会被原厂过流/满充判据打断，无法稳定 55W"
ui_print "- 配套 DTBO 已用自定义 AVB key 重签，无需全局禁用 AVB；Bootloader 需保持解锁"
ui_print "- 2.8V 关机截止由 WebUI 开关控制，默认开启，通过 oplus-votable force 生效，可随时关闭恢复原厂 3.1V"
ui_print "- 支持 UFCS/PPS 恒压、55W PPS（需 DTBO）、2.8V 关机、智能温控、协议控制与充电曲线记录"

_modpath_norm=${MODPATH%/}
_have_new_conf=0
if [ -n "$_modpath_norm" ] && [ "$_modpath_norm" != "/data/adb/modules/pkr110_menghuaovo" ]; then
    if [ -f /data/adb/modules/pkr110_menghuaovo/pkr110.conf ]; then
        ui_print "- 保留已有配置: pkr110.conf"
        cp -af /data/adb/modules/pkr110_menghuaovo/pkr110.conf "$MODPATH/pkr110.conf"
        _have_new_conf=1
    fi
    if [ -d /data/adb/modules/pkr110_menghuaovo/logs ]; then
        ui_print "- 保留历史日志与充电记录: logs/"
        mkdir -p "$MODPATH/logs"
        cp -af /data/adb/modules/pkr110_menghuaovo/logs/. "$MODPATH/logs/" 2>/dev/null
        rm -rf "$MODPATH/logs/.pkr110.lock" \
               "$MODPATH/logs/.service.lock" \
               "$MODPATH/logs/.conf.lock" \
               "$MODPATH/logs"/.*.lock.stale.* 2>/dev/null
        rm -f "$MODPATH/logs/.ht_hold" \
              "$MODPATH/logs/.thermal" \
              "$MODPATH/logs/.state" \
              "$MODPATH/logs/.shell_inject" \
              "$MODPATH/logs/.thermal.tmp."* \
              "$MODPATH/logs/.state.tmp."* 2>/dev/null
    fi
fi
# 原地安装（MODPATH 即模块目录）时，现有 pkr110.conf 必须保留，不能再用旧 cvchg 配置覆盖
[ "$_modpath_norm" = "/data/adb/modules/pkr110_menghuaovo" ] && [ -f "$MODPATH/pkr110.conf" ] && _have_new_conf=1

# ---- 从旧 cvchg 模块迁移配置、日志与 CSV（一次性，保留用户历史）----
_old=/data/adb/modules/cvchg
if [ -d "$_old" ] && [ "$_old" != "$_modpath_norm" ]; then
    ui_print "- 检测到旧 cvchg 模块，迁移配置与历史记录"
    if [ "$_have_new_conf" = "0" ] && [ -f "$_old/cvchg.conf" ]; then
        cp -af "$_old/cvchg.conf" "$MODPATH/pkr110.conf"
        # 新开关默认开启；旧配置里的实验项保持原样，由解析器忽略
        grep -q '^PPS_55W_ENABLE=' "$MODPATH/pkr110.conf" 2>/dev/null || echo 'PPS_55W_ENABLE=1' >> "$MODPATH/pkr110.conf"
        # 旧版 5500 上限与新上限不一致，迁移时收敛到 5000；2.8V 固定为 2800
        sed -i 's/^PPS_CAP_MAX=.*/PPS_CAP_MAX=5000/' "$MODPATH/pkr110.conf" 2>/dev/null || true
        grep -q '^PPS_CAP_MAX=' "$MODPATH/pkr110.conf" 2>/dev/null || echo 'PPS_CAP_MAX=5000' >> "$MODPATH/pkr110.conf"
        sed -i 's/^SHUTDOWN_VOLTAGE=.*/SHUTDOWN_VOLTAGE=2800/' "$MODPATH/pkr110.conf" 2>/dev/null || true
        grep -q '^SHUTDOWN_VOLTAGE=' "$MODPATH/pkr110.conf" 2>/dev/null || echo 'SHUTDOWN_VOLTAGE=2800' >> "$MODPATH/pkr110.conf"
        ui_print "- 已迁移旧配置: cvchg.conf -> pkr110.conf"
    fi
    if [ -d "$_old/logs" ]; then
        mkdir -p "$MODPATH/logs"
        for f in "$_old"/logs/cvchg.log*; do
            [ -f "$f" ] || continue
            case "${f##*/}" in
                cvchg.log)
                    [ -e "$MODPATH/logs/pkr110.log" ] || cp -af "$f" "$MODPATH/logs/pkr110.log"
                    ;;
                cvchg.log.*)
                    _dst="$MODPATH/logs/pkr110.log.${f##*.}"
                    [ -e "$_dst" ] || cp -af "$f" "$_dst"
                    ;;
            esac
        done
        for f in "$_old"/logs/cvchg-run-*.csv*; do
            [ -f "$f" ] || continue
            _b=${f##*/}
            _b=${_b#cvchg-run-}
            _dst="$MODPATH/logs/pkr110-run-$_b"
            [ -e "$_dst" ] || cp -af "$f" "$_dst"
        done
        rm -rf "$MODPATH/logs/.cvchg.lock" "$MODPATH/logs/.service.lock" \
               "$MODPATH/logs/.conf.lock" "$MODPATH/logs"/.*.lock.stale.* 2>/dev/null
        rm -f "$MODPATH/logs/.ht_hold" "$MODPATH/logs/.thermal" "$MODPATH/logs/.state" \
              "$MODPATH/logs/.shell_inject" "$MODPATH/logs/.thermal.tmp."* \
              "$MODPATH/logs/.state.tmp."* 2>/dev/null
        ui_print "- 已迁移历史日志与 CSV"
    fi
    # 旧模块与新模块使用同一内核模块名，必须移除旧模块避免双服务
    rm -rf "$_old" 2>/dev/null
    if [ -d "$_old" ]; then
        touch "$_old/disable" "$_old/remove" 2>/dev/null
        ui_print "- 警告: 旧 cvchg 目录未能完全删除，已标记 disable/remove（重启后不再加载）"
    else
        ui_print "- 已移除旧 cvchg 模块目录"
    fi
fi

set_perm_recursive "$MODPATH/bin" 0 0 0755 0755
[ -f "$MODPATH/bin/pkr110_menghuaovo.ko" ] && set_perm "$MODPATH/bin/pkr110_menghuaovo.ko" 0 0 0644
[ -d "$MODPATH/lib" ] && set_perm_recursive "$MODPATH/lib" 0 0 0755 0644
[ -d "$MODPATH/webroot" ] && set_perm_recursive "$MODPATH/webroot" 0 0 0755 0644
set_perm "$MODPATH/service.sh" 0 0 0755
set_perm "$MODPATH/post-fs-data.sh" 0 0 0755
[ -f "$MODPATH/uninstall.sh" ] && set_perm "$MODPATH/uninstall.sh" 0 0 0755
set_perm "$MODPATH/pkr110.conf" 0 0 0644
