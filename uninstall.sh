#!/system/bin/sh
case "$0" in
    */*) _udir=${0%/*} ;;
    *)   _udir=. ;;
esac
MODDIR=$(cd "$_udir" 2>/dev/null && pwd)
[ -n "$MODDIR" ] || MODDIR=/data/adb/modules/menghua_ace5pro

un_clear_hooks() {
    if command -v clear_kernel_hooks >/dev/null 2>&1; then
        clear_kernel_hooks
    else
        local p
        for p in /sys/module/cvchg/parameters/full_hook /sys/module/cvchg/parameters/ladder_hook /sys/module/cvchg/parameters/warm_hook /sys/module/cvchg/parameters/pdo_hook; do
            [ -w "$p" ] && echo 0 > "$p" 2>/dev/null
        done
    fi
    if command -v shell_temp_inject_clear >/dev/null 2>&1; then
        shell_temp_inject_clear
    else
        local tz t
        for tz in /sys/class/thermal/thermal_zone*; do
            [ -d "$tz" ] || continue
            t=$(cat "$tz/type" 2>/dev/null)
            [ "$t" = "shell_back" ] && [ -e "$tz/emul_temp" ] && printf '0\n' > "$tz/emul_temp" 2>/dev/null
        done
    fi
}

un_rmmod_cvchg() {
    grep -q '^cvchg ' /proc/modules 2>/dev/null || return 0
    if ! rmmod cvchg 2>/dev/null; then
        sleep 1
        if ! rmmod cvchg 2>/dev/null; then
            echo "cvchg uninstall: WARN rmmod cvchg failed (hooks already cleared to 0)" >&2
            return 1
        fi
    fi
    return 0
}

# 卸载时归还 ZRAM 接管：停用模块建立的 swap 并重置 zram0，
# 让系统在下次开机时按自身默认参数重建，避免残留非默认容量/算法。
un_zram_restore() {
    local dev=/dev/block/zram0
    [ -e "$dev" ] || dev=/dev/zram0
    [ -e "$dev" ] || return 0

    # 仅当 zram0 确实挂着 swap 时才处理，避免影响系统自身配置
    if grep -q '^/dev/block/zram0\|^/dev/zram0' /proc/swaps 2>/dev/null; then
        swapoff "$dev" 2>/dev/null || swapoff /dev/block/zram0 2>/dev/null || true
    fi
    if [ -w /sys/block/zram0/reset ]; then
        echo 1 > /sys/block/zram0/reset 2>/dev/null || true
    fi
    if [ -w /sys/block/zram0/mem_limit ]; then
        echo 0 > /sys/block/zram0/mem_limit 2>/dev/null || true
    fi
    echo "menghua_ace5pro uninstall: zram0 swap disabled and reset; system default applies after reboot" >&2
    return 0
}

# 卸载时清理媒体音量覆盖：属性写在模块 system.prop 中，
# 模块目录删除后开机即失效；此处仅移除可能残留的运行期副本。
un_media_volume_restore() {
    local sp="$MODDIR/system.prop"
    if [ -f "$sp" ]; then
        rm -f "$sp" 2>/dev/null || true
    fi
    # 若运行期曾用 resetprop 写过，尝试删除该属性回落到系统默认
    if command -v resetprop >/dev/null 2>&1; then
        resetprop --delete ro.config.media_vol_steps 2>/dev/null || true
    fi
    return 0
}

# 卸载时停止 2% 伪装守护并恢复真实电量，避免残留 dumpsys 伪装
un_low_batt_restore() {
    local pidfile="$MODDIR/logs/.low_batt.pid" opid=""
    [ -r "$pidfile" ] && read -r opid < "$pidfile" 2>/dev/null
    if [ -n "$opid" ] && [ "$opid" -gt 1 ] 2>/dev/null; then
        kill "$opid" 2>/dev/null
        sleep 1
        kill -9 "$opid" 2>/dev/null
    fi
    rm -f "$pidfile" 2>/dev/null
    dumpsys battery reset >/dev/null 2>&1 || true
    return 0
}

if [ -f "$MODDIR/lib/menghua_ace5pro_common.sh" ]; then
    . "$MODDIR/lib/menghua_ace5pro_common.sh"
    kill_module_procs all "$MODDIR"
    [ -f "$MODDIR/bin/menghua_ace5pro_touch_policy.sh" ] && sh "$MODDIR/bin/menghua_ace5pro_touch_policy.sh" --restore >/dev/null 2>&1 || true
    un_clear_hooks
    un_rmmod_cvchg || true
    clear_all_forces
    command -v plc_force_buck_clear >/dev/null 2>&1 && plc_force_buck_clear
    command -v sync_shutdown_voltage >/dev/null 2>&1 && sync_shutdown_voltage 0 3100 || true
    ht_hold_clear
    un_zram_restore
    un_media_volume_restore
un_low_batt_restore
else
    pids=$( { ps -A -o pid,cmdline 2>/dev/null || ps -A -o pid,args 2>/dev/null; } | awk -v md="$MODDIR" '
        index($0, md "/service.sh") ||
        index($0, md "/bin/menghua_ace5pro_charger_wait") || $2 == "menghua_ace5pro_charger_wait" ||
        index($0, md "/bin/menghua_ace5pro_touch_policy.sh") ||
        index($0, md "/bin/menghua_ace5pro_power_policy.sh") { print $1 }
    ')
    if [ -n "$pids" ]; then
        kill $pids 2>/dev/null
        sleep 1
        kill -9 $pids 2>/dev/null
    fi
    [ -f "$MODDIR/bin/menghua_ace5pro_touch_policy.sh" ] && sh "$MODDIR/bin/menghua_ace5pro_touch_policy.sh" --restore >/dev/null 2>&1 || true
    un_clear_hooks
    un_rmmod_cvchg || true
    VOT_NODES="UFCS_CURR PPS_CURR COOL_DOWN FV_MAX GAUGE_UPDATE UFCS_DISABLE VOOC_DISABLE PPS_DISABLE CHG_DISABLE GAUGE_SHUTDOWN_VOLTAGE GAUGE_TERM_VOLTAGE TARGET_SHUTDOWN_VOLTAGE TARGET_TERM_VOLTAGE"
    STOCK_HANDOVER_NODES="VOOC_CURR WIRED_FCC WIRED_ICL PLC_FORCE_BUCK"
    for v in $VOT_NODES $STOCK_HANDOVER_NODES; do
        if [ -e "/proc/oplus-votable/$v/force_val" ] || [ -e "/proc/oplus-votable/$v/force_active" ]; then
            chmod 0644 /proc/oplus-votable/$v/force_active /proc/oplus-votable/$v/force_val 2>/dev/null
            echo 0 > /proc/oplus-votable/$v/force_active 2>/dev/null
            echo 0 > /proc/oplus-votable/$v/force_val 2>/dev/null
            chmod 0444 /proc/oplus-votable/$v/force_active /proc/oplus-votable/$v/force_val 2>/dev/null
        fi
    done
    MMI=/sys/devices/virtual/oplus_chg/battery/mmi_charging_enable
    if [ -e "$MMI" ]; then
        chmod 0644 "$MMI" 2>/dev/null
        echo 1 > "$MMI" 2>/dev/null
    fi
    : "${HT_HOLD_FILE:=$MODDIR/logs/.ht_hold}"
    rm -f "$HT_HOLD_FILE" "$MODDIR/logs/.ht_hold" 2>/dev/null
    un_zram_restore
    un_media_volume_restore
    un_low_batt_restore
fi

rm -rf "$MODDIR/logs/.menghua_ace5pro.lock" \
       "$MODDIR/logs/.service.lock" \
       "$MODDIR/logs/.conf.lock" 2>/dev/null || true
rm -f "$MODDIR/logs/.thermal" \
      "$MODDIR/logs/.state" \
      "$MODDIR/logs/.touch_state" \
      "$MODDIR/logs/.shell_inject" \
      "$MODDIR/logs/.thermal.tmp."* \
      "$MODDIR/logs/.state.tmp."* 2>/dev/null || true
