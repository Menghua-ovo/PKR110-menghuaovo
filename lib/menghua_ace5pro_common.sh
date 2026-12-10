#!/system/bin/sh
# 恒压充电模块公共库 (mksh / POSIX sh, 兼容 Android /system/bin/sh)
# 用法: caller 先设置 MODDIR，再执行 `. "$MODDIR/lib/menghua_ace5pro_common.sh"`

: "${MODDIR:=/data/adb/modules/menghua_ace5pro}"
: "${VOT:=/proc/oplus-votable}"
: "${BATTDIR:=/sys/devices/virtual/oplus_chg/battery}"
: "${ADP:=/sys/devices/virtual/oplus_chg/common/adapter_power}"
: "${CPA:=/sys/class/oplus_chg/common/cpa_power}"
: "${MMI:=$BATTDIR/mmi_charging_enable}"
: "${HEADFILE:=$BATTDIR/battery_log_head}"
: "${CONTENTFILE:=$BATTDIR/battery_log_content}"
: "${PKR110_PARAM_DIR:=/sys/module/cvchg/parameters}"
: "${UFCS_CAP_MAX:=13700}"
: "${USB_ONLINE_FILE:=/sys/class/power_supply/usb/online}"
: "${PLC_FILE:=/sys/class/oplus_chg/common/plc}"
_aimax=0
_plc_status=""
# Active module control votables (9 nodes; VOOC_DISABLE is controlled via VOOC_ENABLE while SVOOC runtime stays stock)
: "${VOT_NODES:=UFCS_CURR PPS_CURR COOL_DOWN FV_MAX GAUGE_UPDATE UFCS_DISABLE VOOC_DISABLE PPS_DISABLE CHG_DISABLE}"
# Legacy/stock SVOOC & wired votables: NEVER controlled or activated by this module;
# cleared defensively in clear_all_forces() only so handover/upgrade never leaves stock throttled.
: "${STOCK_HANDOVER_NODES:=VOOC_CURR WIRED_FCC WIRED_ICL}"
: "${HT_HOLD_FILE:=$MODDIR/logs/.ht_hold}"
: "${DRY_RUN:=0}"
# 电池健康数据源（只读）
: "${HEALTH_CC:=/sys/class/oplus_chg/battery/battery_cc}"
: "${HEALTH_SOH:=/sys/class/oplus_chg/battery/battery_soh}"
: "${HEALTH_RM:=/sys/class/oplus_chg/battery/battery_rm}"
: "${HEALTH_FCC:=/sys/class/oplus_chg/battery/battery_fcc}"
: "${HEALTH_BCC:=/sys/class/oplus_chg/battery/bcc_parms}"
: "${HEALTH_MANU:=/sys/class/oplus_chg/battery/battery_manu_date}"
: "${HEALTH_NOTIFY:=/sys/class/oplus_chg/battery/battery_notify_code}"
: "${HEALTH_TTF:=/sys/class/power_supply/battery/time_to_full_avg}"
# 2% 防超级省电：电量节点与无线充电状态节点
: "${LOW_BATT_SOC_NODE:=/sys/class/power_supply/battery/capacity}"
: "${LOW_BATT_WLS_NODE:=/sys/class/oplus_chg/wireless/wireless_mode}"

log_ts() {
    date '+%F %T'
}

# Unsigned integer check (<=9 digits to prevent 32-bit mksh signed comparison overflow)
is_num() {
    case "$1" in
        ''|*[!0-9]*) return 1 ;;
        *) [ "${#1}" -le 9 ] ;;
    esac
}

# Signed integer check (optional leading '-', <=9 digits)
is_int() {
    local _v=$1
    case "$_v" in
        -*) _v=${_v#-} ;;
    esac
    is_num "$_v"
}

# Re-entrant per-process mutex based on atomic mkdir ($MODDIR/logs/.conf.lock) + stale PID reclaim.
# Serializes conf_update_keys, conf_write_default, clear_all_forces, and sync_protocol_disables across menghua_ace5pro_power_policy.sh & menghua_ace5pro_webui.sh.
_CONF_LOCK_DEPTH=0

conf_lock_acquire() {
    local lockd="${CONF_LOCK_DIR:-$MODDIR/logs/.conf.lock}"
    local parent=${lockd%/*} i=0 lp=""
    if [ "${_CONF_LOCK_DEPTH:-0}" -gt 0 ]; then
        _CONF_LOCK_DEPTH=$((_CONF_LOCK_DEPTH + 1))
        return 0
    fi
    [ -n "$parent" ] && [ "$parent" != "$lockd" ] && mkdir -p "$parent" 2>/dev/null
    while [ "$i" -lt 40 ]; do
        if mkdir "$lockd" 2>/dev/null; then
            printf '%s\n' "$$" > "$lockd/pid" 2>/dev/null
            _CONF_LOCK_DEPTH=1
            return 0
        fi
        if [ "$i" -ge 3 ]; then
            lp=""
            [ -r "$lockd/pid" ] && read -r lp < "$lockd/pid" 2>/dev/null
            trim_str "$lp"; lp=$_ts
            if [ -n "$lp" ]; then
                if ! is_num "$lp" || ! kill -0 "$lp" 2>/dev/null; then
                    if mv "$lockd" "$lockd.stale.$$" 2>/dev/null; then
                        rm -rf "$lockd.stale.$$" 2>/dev/null
                        continue
                    fi
                fi
            elif [ "$i" -ge 15 ]; then
                if mv "$lockd" "$lockd.stale.$$" 2>/dev/null; then
                    rm -rf "$lockd.stale.$$" 2>/dev/null
                    continue
                fi
            fi
        fi
        i=$((i + 1))
        sleep 0.1 2>/dev/null || sleep 1
    done
    return 1
}

conf_lock_release() {
    local lockd="${CONF_LOCK_DIR:-$MODDIR/logs/.conf.lock}" lp=""
    if [ "${_CONF_LOCK_DEPTH:-0}" -le 0 ]; then
        _CONF_LOCK_DEPTH=0
        return 0
    fi
    _CONF_LOCK_DEPTH=$((_CONF_LOCK_DEPTH - 1))
    [ "$_CONF_LOCK_DEPTH" -gt 0 ] && return 0
    [ -r "$lockd/pid" ] && read -r lp < "$lockd/pid" 2>/dev/null
    trim_str "$lp"; lp=$_ts
    if [ "$lp" = "$$" ]; then
        rm -rf "$lockd" 2>/dev/null
    fi
    return 0
}

# Unconditional lock release for signal/EXIT traps (resets re-entry depth to 0;
# removes lock directory ONLY when $lockd/pid matches $$).
conf_lock_force_release() {
    local lockd="${CONF_LOCK_DIR:-$MODDIR/logs/.conf.lock}" lp=""
    _CONF_LOCK_DEPTH=0
    [ -r "$lockd/pid" ] && read -r lp < "$lockd/pid" 2>/dev/null
    trim_str "$lp"; lp=$_ts
    if [ "$lp" = "$$" ]; then
        rm -rf "$lockd" 2>/dev/null
    fi
    return 0
}

# Zero-fork whitespace trim into global $_ts
trim_str() {
    _ts=$1
    _ts=${_ts#"${_ts%%[![:space:]]*}"}
    _ts=${_ts%"${_ts##*[![:space:]]}"}
}

# Zero-fork file read into global $_rv
read_val() {
    _rv=""
    [ -r "$1" ] && read -r _rv < "$1" 2>/dev/null
    trim_str "$_rv"
    _rv=$_ts
}

read_num_val() {
    read_val "$1"
    is_num "$_rv" || _rv=0
}

# 电池健康数据采集（纯读取，零写入）。
#
# 数据源与语义（参照解容辅助 DTBO v6.1 的电池监控实现，已在本机 PKR110 核对）：
#   /sys/class/oplus_chg/battery/battery_cc    循环次数（cc = cycle count）
#   /sys/class/oplus_chg/battery/battery_soh   健康度 / 电池寿命 %
#   /sys/class/oplus_chg/battery/battery_rm    剩余容量 mAh
#   /sys/class/oplus_chg/battery/battery_fcc   满充容量 mAh
#   bcc_parms[3]/[4]                           双电芯电压 mV -> 压差
#
# 结果写入全局：_h_cycle/_h_soh/_h_rm/_h_fcc/_h_vdiff
# 任一节点不可读时对应变量留空，由调用方展示为 “—”，不影响其余状态输出。
health_read_bcc() {
    local raw="" f3="" f4=""
    _h_cycle=""; _h_soh=""; _h_rm=""; _h_fcc=""; _h_vdiff=""

    read_val "$HEALTH_CC";   is_num "$_rv" && [ "$_rv" -gt 0 ] && _h_cycle=$_rv
    read_val "$HEALTH_SOH";  is_num "$_rv" && [ "$_rv" -gt 0 ] && _h_soh=$_rv
    read_val "$HEALTH_RM";   is_num "$_rv" && [ "$_rv" -gt 0 ] && _h_rm=$_rv
    read_val "$HEALTH_FCC";  is_num "$_rv" && [ "$_rv" -gt 0 ] && _h_fcc=$_rv

    # 压差取 bcc_parms 的前两段双电芯电压
    [ -r "$HEALTH_BCC" ] || return 0
    read -r raw 2>/dev/null < "$HEALTH_BCC" || true
    trim_str "$raw"; raw=$_ts
    [ -n "$raw" ] || return 0

    local _i=0 _rest="$raw" _cur=""
    while [ -n "$_rest" ]; do
        _cur=${_rest%%,*}
        case "$_rest" in
            *,*) _rest=${_rest#*,} ;;
            *) _rest="" ;;
        esac
        case "$_i" in
            3) f3=$_cur ;;
            4) f4=$_cur ;;
        esac
        _i=$((_i + 1))
        [ "$_i" -gt 5 ] && break
    done

    if is_num "$f3" && is_num "$f4"; then
        local _d=$((f3 - f4))
        [ "$_d" -lt 0 ] && _d=$((-_d))
        _h_vdiff=$_d
    fi
    return 0
}

# Zero-fork read of ColorOS bypass charging (PLC) sysfs node ("status=<N>") into global $_plc_status.
# Kernel enum: 0=not_support 1=not_allow 2=disable 3=enable 4=wait 5=timeout 6=unknown
read_plc_status() {
    local _raw=""
    _plc_status=""
    [ -r "$PLC_FILE" ] || return 1
    read -r _raw < "$PLC_FILE" 2>/dev/null || return 1
    trim_str "$_raw"; _raw=$_ts
    case "$_raw" in
        status=*) _raw=${_raw#status=} ;;
    esac
    is_num "$_raw" || return 1
    _plc_status=$_raw
    return 0
}

# Returns 0 when system bypass charging (PLC) is enabled or transitioning (status 3/4).
# Fallback: if PLC_FILE is absent, inspect active PLC_VOTER on WIRED_CHARGING_DISABLE.
plc_bypass_active() {
    if read_plc_status; then
        [ "$_plc_status" = "3" ] || [ "$_plc_status" = "4" ]
        return $?
    fi
    if [ -r "$VOT/WIRED_CHARGING_DISABLE/status" ]; then
        local _l
        while IFS= read -r _l; do
            case "$_l" in
                *PLC_VOTER*en=1*) _plc_status="voter"; return 0 ;;
            esac
        done < "$VOT/WIRED_CHARGING_DISABLE/status"
    fi
    return 1
}

menghua_ace5pro_loaded() {
    grep -q '^cvchg ' /proc/modules 2>/dev/null
}

menghua_ace5pro_armed() {
    # LCF kretprobe 已于 v1.7.0 移除；现在"armed"= 模块已加载且钩子参数可写
    menghua_ace5pro_loaded || return 1
    [ -w "$PKR110_PARAM_DIR/full_hook" ] || [ -w "$PKR110_PARAM_DIR/ladder_hook" ] || [ -w "$PKR110_PARAM_DIR/warm_hook" ] || [ -w "$PKR110_PARAM_DIR/pdo_hook" ]
}

# 内核钩子是否真正可用：模块已加载 + 参数可写 + 阶梯 kprobe 已注册且未 poison。
# 一加 Ace 5 Pro 若沿用一加 13 的 menghua_ace5pro_power_policy.ko，可能因 vermagic 或锚点差异不可用；
# 此判定用于自动降级到纯用户态控充，避免 PPS/UFCS 目标电压撞原厂满充/阶梯阈值。
ko_hooks_usable() {
    # 零 fork 判定：模块卸载后 /sys/module/cvchg 目录即刻消失；参数可写才说明钩子可控。
    [ -r "$PKR110_PARAM_DIR/puc_stat" ] || return 1
    [ -w "$PKR110_PARAM_DIR/full_hook" ] || [ -w "$PKR110_PARAM_DIR/ladder_hook" ] || return 1
    local _c _p _kp _poison _rest
    read -r _c _p _kp _poison _rest < "$PKR110_PARAM_DIR/puc_stat" 2>/dev/null || return 1
    [ "$_kp" = "1" ] && [ "$_poison" = "0" ]
}

# 无可用内核钩子时的一加 Ace 5 Pro 安全降级包络（仅修改本进程内变量，不写配置文件）：
#  - 关闭全部内核钩子（full_hook / ladder_hook / warm_hook / pdo_hook）；
#  - 三方 PPS 目标压到 4480mV（低于原厂 4500mV 末档，避免撞档掉 5V）；PPS 电流回到 3000mA；UFCS 目标不超过 4500mV；
#  - 同步收敛 FV_TARGET / STOP_ZONE / WARN_ZONE / VOLT_MAX / HARD_RED / FAILSAFE；
#  - 温控目标压到 43.0°C，低于原厂 44.0°C WARM 门槛，避免无 warm_hook 时掉 5V。
# 返回 0 表示已降级，1 表示钩子可用、未改动。
apply_no_hook_fallback() {
    ko_hooks_usable && return 1
    FULL_HOOK_ENABLE=0
    LADDER_HOOK_ENABLE=0
    PPS_5A_ENABLE=0
    [ "$PPS_SETPOINT" -gt 4490 ] && PPS_SETPOINT=4480
    [ "$SETPOINT" -gt 4500 ] && SETPOINT=4500
    # 无 ko 时关闭 5A 策略并回到 3A，避免在缺少满充/WARM 钩子时长时间高功率
    [ "$PPS_CAP_MAX" -gt 3000 ] && PPS_CAP_MAX=3000
    if [ "$FV_TARGET" -gt 4500 ] || [ "$FV_TARGET" -lt "$SETPOINT" ]; then
        FV_TARGET=$SETPOINT
    fi
    [ "$VBAT_CV_ONLY" -gt "$SETPOINT" ] && VBAT_CV_ONLY=$SETPOINT
    if [ "$STOP_ZONE" -ge "$SETPOINT" ]; then
        STOP_ZONE=$((SETPOINT - 30))
    fi
    if [ "$WARN_ZONE" -ge "$STOP_ZONE" ]; then
        WARN_ZONE=$((STOP_ZONE - 30))
        [ "$WARN_ZONE" -lt 4200 ] && WARN_ZONE=4200
    fi
    if [ "$FAILSAFE_RECOVER_MV" -gt "$WARN_ZONE" ]; then
        FAILSAFE_RECOVER_MV=$((WARN_ZONE - 50))
        [ "$FAILSAFE_RECOVER_MV" -lt 3800 ] && FAILSAFE_RECOVER_MV=3800
    fi
    [ "$VOLT_MAX" -gt $((SETPOINT + 10)) ] && VOLT_MAX=$((SETPOINT + 10))
    [ "$VOLT_MAX" -lt "$SETPOINT" ] && VOLT_MAX=$((SETPOINT + 5))
    [ "$HARD_RED" -gt $((SETPOINT + 15)) ] && HARD_RED=$((SETPOINT + 15))
    [ "$HARD_RED" -le "$SETPOINT" ] && HARD_RED=$((SETPOINT + 5))
    [ "$FAILSAFE" -gt $((SETPOINT + 20)) ] && FAILSAFE=$((SETPOINT + 20))
    [ "$FAILSAFE" -le "$HARD_RED" ] && FAILSAFE=$((HARD_RED + 5))
    [ "$THERMAL_TARGET" -gt 430 ] && THERMAL_TARGET=430
    return 0
}

cv_set() {
    local p="$PKR110_PARAM_DIR/$1" want="$2" got="" _raw=""
    [ "$DRY_RUN" = "1" ] && return 0
    [ -w "$p" ] || return 1
    echo "$want" > "$p" 2>/dev/null || return 1
    if { read -r _raw < "$p"; } 2>/dev/null; then
        trim_str "$_raw"; got=$_ts
        case "$got" in
            Y|y) got=1 ;;
            N|n) got=0 ;;
        esac
        [ "$got" = "$want" ] || return 1
    fi
    return 0
}

# Unconditionally disable kernel full_hook, ladder_hook, warm_hook & pdo_hook when parameter nodes exist.
clear_kernel_hooks() {
    local p
    [ "$DRY_RUN" = "1" ] && return 0
    for p in "$PKR110_PARAM_DIR/full_hook" "$PKR110_PARAM_DIR/ladder_hook" "$PKR110_PARAM_DIR/warm_hook" "$PKR110_PARAM_DIR/pdo_hook"; do
        [ -e "$p" ] && echo 0 > "$p" 2>/dev/null || true
    done
    return 0
}

# ---- shell_back 壳温注入（仅写 shell_back 热区 emul_temp，绝不触碰 batt-therm/sys-therm/horae）----
: "${SHELL_INJECT_FILE:=$MODDIR/logs/.shell_inject}"
_SHELL_BACK_TZ=""

find_shell_back_tz() {
    local tz t
    if [ -n "$_SHELL_BACK_TZ" ] && [ -e "$_SHELL_BACK_TZ/emul_temp" ]; then
        return 0
    fi
    _SHELL_BACK_TZ=""
    for tz in /sys/class/thermal/thermal_zone*; do
        [ -d "$tz" ] || continue
        read_val "$tz/type"
        if [ "$_rv" = "shell_back" ] && [ -e "$tz/emul_temp" ]; then
            _SHELL_BACK_TZ=$tz
            return 0
        fi
    done
    return 1
}

# 注入壳温：$1 为 0.1°C 整数（范围 350..450，对应 35.0..45.0°C，写 emul_temp 单位为 m°C）
shell_temp_inject_set() {
    local val01=$1 mc got=""
    [ "$DRY_RUN" = "1" ] && return 0
    is_num "$val01" && [ "$val01" -ge 350 ] && [ "$val01" -le 450 ] || return 1
    find_shell_back_tz || return 1
    mc=$((val01 * 100))
    printf '%s\n' "$mc" > "$_SHELL_BACK_TZ/emul_temp" 2>/dev/null || return 1
    read_val "$_SHELL_BACK_TZ/temp"; got=$_rv
    [ "$got" = "$mc" ] || return 1
    mkdir -p "${SHELL_INJECT_FILE%/*}" 2>/dev/null || true
    printf '%s\n' "$val01" > "$SHELL_INJECT_FILE" 2>/dev/null || true
    return 0
}

# 撤销壳温注入：写 0 立即恢复 shell_back 真实温度（无需重启 horae）
shell_temp_inject_clear() {
    [ "$DRY_RUN" = "1" ] && return 0
    if find_shell_back_tz; then
        printf '0\n' > "$_SHELL_BACK_TZ/emul_temp" 2>/dev/null || true
    fi
    rm -f "$SHELL_INJECT_FILE" "$MODDIR/logs/.shell_inject" 2>/dev/null || true
    return 0
}

shell_temp_inject_active() {
    local mval="" got=""
    [ -f "$SHELL_INJECT_FILE" ] || return 1
    read_val "$SHELL_INJECT_FILE"; mval=$_rv
    is_num "$mval" || return 1
    if find_shell_back_tz; then
        read_val "$_SHELL_BACK_TZ/temp"; got=$_rv
        [ "$got" = "$((mval * 100))" ] && return 0
    fi
    return 1
}

vset() {
    [ "$DRY_RUN" = "1" ] && return 0
    [ -e "$1" ] || return 1
    chmod 0644 "$1" 2>/dev/null
    echo "$2" > "$1" 2>/dev/null || { chmod 0444 "$1" 2>/dev/null; return 1; }
    chmod 0444 "$1" 2>/dev/null
    read_val "$1"
    [ "$_rv" = "$2" ] || return 1
    return 0
}

set_disable_node() {
    local n=$1 v=$2 expect_act=0 cur_act="" cur_val="" rc=0
    [ "$DRY_RUN" = "1" ] && return 0
    [ -e "$VOT/$n/force_val" ] && [ -e "$VOT/$n/force_active" ] || return 1
    [ "$v" = "1" ] && expect_act=1
    conf_lock_acquire || return 1
    read_val "$VOT/$n/force_active"; cur_act=$_rv
    read_val "$VOT/$n/force_val"; cur_val=$_rv
    if [ "$cur_act" = "$expect_act" ] && [ "$cur_val" = "$v" ]; then
        conf_lock_release
        return 0
    fi
    chmod 0644 "$VOT/$n/force_active" "$VOT/$n/force_val" 2>/dev/null
    if [ "$expect_act" = "1" ]; then
        [ "$cur_act" != "0" ] && echo 0 > "$VOT/$n/force_active" 2>/dev/null
        echo "$v" > "$VOT/$n/force_val" 2>/dev/null
        echo 1 > "$VOT/$n/force_active" 2>/dev/null
    else
        echo 0 > "$VOT/$n/force_active" 2>/dev/null
        echo "$v" > "$VOT/$n/force_val" 2>/dev/null
    fi
    chmod 0444 "$VOT/$n/force_active" "$VOT/$n/force_val" 2>/dev/null
    read_val "$VOT/$n/force_val"
    [ "$_rv" = "$v" ] || rc=1
    read_val "$VOT/$n/force_active"
    [ "$_rv" = "$expect_act" ] || rc=1
    conf_lock_release
    return $rc
}

# Sync optional ColorOS PLC force-buck votable (PLC_FORCE_BUCK, cross C15-C17).
# Only affects system bypass charging (read solely in oplus_plc_protocol_enable); never alters normal charging.
sync_plc_force_buck() {
    local en=${1:-0}
    [ "$DRY_RUN" = "1" ] && return 0
    [ -e "$VOT/PLC_FORCE_BUCK/force_active" ] && [ -e "$VOT/PLC_FORCE_BUCK/force_val" ] || return 0
    if [ "$en" = "1" ]; then
        set_disable_node PLC_FORCE_BUCK 1
    else
        set_disable_node PLC_FORCE_BUCK 0
    fi
}

plc_force_buck_clear() {
    sync_plc_force_buck 0
}

plc_force_buck_active() {
    local fa="" fv=""
    [ -r "$VOT/PLC_FORCE_BUCK/force_active" ] && [ -r "$VOT/PLC_FORCE_BUCK/force_val" ] || return 1
    read_val "$VOT/PLC_FORCE_BUCK/force_active"; fa=$_rv
    read_val "$VOT/PLC_FORCE_BUCK/force_val"; fv=$_rv
    [ "$fa" = "1" ] && [ "$fv" = "1" ]
}

# ---- 关机/终止电压控制（通过 /proc/oplus-votable 覆盖原厂 3100mV）----
# 4 个 votable 节点：GAUGE_SHUTDOWN_VOLTAGE, GAUGE_TERM_VOLTAGE, TARGET_SHUTDOWN_VOLTAGE, TARGET_TERM_VOLTAGE
# 类型均为 Max：有效值 = max(all voter values)，我们通过 DEBUG_FORCE_CLIENT (force_val + force_active=1) 注入目标值。
shutdown_volt_nodes="GAUGE_SHUTDOWN_VOLTAGE GAUGE_TERM_VOLTAGE TARGET_SHUTDOWN_VOLTAGE TARGET_TERM_VOLTAGE"

# 写单个 shutdown volt votable：$1=节点名 $2=目标电压(mV)
shutdown_volt_write_node() {
    local node=$1 val=$2
    [ "$DRY_RUN" = "1" ] && return 0
    [ -e "$VOT/$node/force_val" ] && [ -e "$VOT/$node/force_active" ] || return 1
    chmod 0644 "$VOT/$node/force_active" "$VOT/$node/force_val" 2>/dev/null
    echo "$val" > "$VOT/$node/force_val" 2>/dev/null
    echo 1 > "$VOT/$node/force_active" 2>/dev/null
    chmod 0444 "$VOT/$node/force_active" "$VOT/$node/force_val" 2>/dev/null
    read_val "$VOT/$node/force_val"
    [ "$_rv" = "$val" ] || return 1
    read_val "$VOT/$node/force_active"
    [ "$_rv" = "1" ] || return 1
    return 0
}

# 关机/截止电压节点分成两组，语义不同（参照 scene 的解容面板）：
#   GAUGE_SHUTDOWN_VOLTAGE / TARGET_SHUTDOWN_VOLTAGE  -> 软件关机电压
#   GAUGE_TERM_VOLTAGE     / TARGET_TERM_VOLTAGE      -> 电量计截止电压
# 两者「一般相同，可独立设置」；关机或进超级省电可能取决于电量计截止电压。
# 类型均为 Max：有效值 = max(所有 voter)，用 DEBUG_FORCE_CLIENT 注入目标值。
shutdown_nodes_gauge="GAUGE_SHUTDOWN_VOLTAGE GAUGE_TERM_VOLTAGE"
shutdown_nodes_target="TARGET_SHUTDOWN_VOLTAGE TARGET_TERM_VOLTAGE"

# 应用关机/截止电压：$1=SHUTDOWN_ENABLE(0/1) $2=关机电压(mV) $3=电量计截止电压(mV，缺省同 $2)
sync_shutdown_voltage() {
    local en=${1:-0} sval=${2:-2800} tval=${3:-$2} node v
    [ "$DRY_RUN" = "1" ] && return 0
    [ -n "$tval" ] || tval=$sval

    for node in $shutdown_volt_nodes; do
        case "$node" in
            GAUGE_SHUTDOWN_VOLTAGE|TARGET_SHUTDOWN_VOLTAGE) v=$sval ;;
            GAUGE_TERM_VOLTAGE|TARGET_TERM_VOLTAGE)         v=$tval ;;
            *)                                              v=$sval ;;
        esac
        if [ "$en" = "1" ]; then
            shutdown_volt_write_node "$node" "$v" || true
        else
            [ -e "$VOT/$node/force_active" ] && [ -e "$VOT/$node/force_val" ] || continue
            chmod 0644 "$VOT/$node/force_active" "$VOT/$node/force_val" 2>/dev/null
            echo 0 > "$VOT/$node/force_active" 2>/dev/null
            echo 0 > "$VOT/$node/force_val" 2>/dev/null
            chmod 0444 "$VOT/$node/force_active" "$VOT/$node/force_val" 2>/dev/null
        fi
    done
}

mmi_restore() {
    [ "$DRY_RUN" = "1" ] && return 0
    [ -e "$MMI" ] || return 1
    read_val "$MMI"
    if [ "$_rv" = "1" ]; then
        chmod 0644 "$MMI" 2>/dev/null
        return 0
    fi
    vset "$MMI" 1
    local rc=$?
    chmod 0644 "$MMI" 2>/dev/null
    return $rc
}

# Clear active module votables AND defensively clear legacy/stock handover votables
# so neither in-place upgrades nor external overrides leave stock charging blocked.
# Optional $1="keep_chg_disable": skip clearing CHG_DISABLE (preserve FAILSAFE latch).
clear_all_forces() {
    local mode=${1:-} v _locked=0 _fa="" _fv=""
    [ "$DRY_RUN" = "1" ] && return 0
    conf_lock_acquire && _locked=1
    for v in $VOT_NODES $STOCK_HANDOVER_NODES; do
        [ "$mode" = "keep_chg_disable" ] && [ "$v" = "CHG_DISABLE" ] && continue
        if [ -e "$VOT/$v/force_val" ] || [ -e "$VOT/$v/force_active" ]; then
            read_val "$VOT/$v/force_active"; _fa=$_rv
            read_val "$VOT/$v/force_val"; _fv=$_rv
            if [ "$_fa" = "0" ] && [ "$_fv" = "0" ]; then
                continue
            fi
            chmod 0644 "$VOT/$v/force_active" "$VOT/$v/force_val" 2>/dev/null
            [ "$_fa" != "0" ] && echo 0 > "$VOT/$v/force_active" 2>/dev/null
            [ "$_fv" != "0" ] && echo 0 > "$VOT/$v/force_val" 2>/dev/null
            chmod 0444 "$VOT/$v/force_active" "$VOT/$v/force_val" 2>/dev/null
        fi
    done
    [ "$_locked" = "1" ] && conf_lock_release
    mmi_restore || true
}

# Usage: sync_protocol_disables <ufcs_enable> [vooc_enable] [pps_enable]
# Controls UFCS_DISABLE, VOOC_DISABLE, PPS_DISABLE (0 -> disable=1, else disable=0).
# Serialized with conf_lock_acquire to prevent concurrent chmod 0644/0444 races.
sync_protocol_disables() {
    local ufcs_en=${1:-1} vooc_en=${2:-1} pps_en=${3:-1} pair node val rc=0
    [ "$DRY_RUN" = "1" ] && return 0
    conf_lock_acquire || return 1
    for pair in "UFCS_DISABLE:$ufcs_en" "VOOC_DISABLE:$vooc_en" "PPS_DISABLE:$pps_en"; do
        node=${pair%%:*}
        val=${pair#*:}
        if [ "$val" = "0" ]; then
            set_disable_node "$node" 1 || rc=1
        else
            set_disable_node "$node" 0 || rc=1
        fi
    done
    conf_lock_release
    return $rc
}

# Fail-closed guard: only prevents disabling all 3 fast-charge protocols simultaneously.
# Forces PPS_ENABLE=1 and returns 1 when all three are 0; returns 0 otherwise.
enforce_protocol_safety() {
    if [ "$UFCS_ENABLE" = "0" ] && [ "$VOOC_ENABLE" = "0" ] && [ "$PPS_ENABLE" = "0" ]; then
        PPS_ENABLE=1
        return 1
    fi
    return 0
}

# Usage: proto_max_cap <chgtype> [cap_max] [pps_cap_max] -> sets $_proto_max_cap
proto_max_cap() {
    local chgtype=$1 cap_max=${2:-$CAP_MAX} pps_cap_max=${3:-$PPS_CAP_MAX}
    is_num "$cap_max" || cap_max=13700
    is_num "$pps_cap_max" || pps_cap_max=5000
    _proto_max_cap=$cap_max
    case "$chgtype" in
        8)
            [ "$pps_cap_max" -lt "$_proto_max_cap" ] && _proto_max_cap=$pps_cap_max
            ;;
        15)
            [ "$_proto_max_cap" -gt "$UFCS_CAP_MAX" ] && _proto_max_cap=$UFCS_CAP_MAX
            ;;
    esac
}

# Usage: cap_for_proto <chgtype> <adp_mw> <cpa_mw> [cap_max] [pps_cap_max]
# Sets $_proto_max_cap, $_proto_pow, $_proto_cap; returns 0 if power>0 & cap>0 else 1.
# Guardrail: for UFCS(15), dynamically clamps by ADAPTER_IMAX_VOTER (<=100W: any positive vote;
# >100W: votes >9100 mA to avoid stale 100W DT caps) and hard-caps at UFCS_CAP_MAX (13700 mA).
cap_for_proto() {
    local chgtype=$1 a=$2 c=$3 cap_max=${4:-$CAP_MAX} pps_cap_max=${5:-$PPS_CAP_MAX} p cap
    proto_max_cap "$chgtype" "$cap_max" "$pps_cap_max"
    _proto_pow=0
    _proto_cap=0
    is_num "$a" && is_num "$c" || return 1
    [ "$a" -gt 0 ] && [ "$c" -gt 0 ] || return 1
    p=$a
    [ "$c" -lt "$p" ] && p=$c
    cap_from_power "$p"
    cap=$_cap
    [ "$cap" -gt "$_proto_max_cap" ] && cap=$_proto_max_cap
    # UFCS：以适配器自报能力为上限（ADAPTER_IMAX_VOTER 由内核按充电头 PDO 投票）；
    # 请求超过它会让 UFCS 栈直接掉协议，最后再压一道 13700 mA 硬上限。
    if [ "$chgtype" = "15" ]; then
        read_adapter_imax
        if [ "$p" -le 100000 ]; then
            # <=100W 头：以适配器自报值为界（避免超请求掉协议）
            [ "$_aimax" -gt 0 ] && [ "$cap" -gt "$_aimax" ] && cap=$_aimax
        else
            # >100W 头：只有自报值确实 >9100 才采信，避免 DT 残留的 9100 把 150W 头钉死
            [ "$_aimax" -gt 9100 ] && [ "$cap" -gt "$_aimax" ] && cap=$_aimax
        fi
        [ "$cap" -gt 13700 ] && cap=13700
    fi
    _proto_pow=$p
    _proto_cap=$cap
    [ "$cap" -gt 0 ]
}

# 读 UFCS 适配器自报电流上限（ADAPTER_IMAX_VOTER 当前值）；零 fork，逐行读
read_adapter_imax() {
    local l
    _aimax=0
    [ -r /proc/oplus-votable/UFCS_CURR/status ] || return 0
    while IFS= read -r l; do
        case "$l" in
            *ADAPTER_IMAX_VOTER*) _aimax=${l##*v=}; break ;;
        esac
    done < /proc/oplus-votable/UFCS_CURR/status
    is_num "$_aimax" || _aimax=0
    return 0
}

# Power (mW) -> strictly monotonic 11V-bus current cap (mA) into global $_cap
cap_from_power() {
    local mw=$1 w
    is_num "$mw" || { _cap=0; return 0; }
    [ "$mw" -gt 0 ] || { _cap=0; return 0; }
    w=$(( (mw + 500) / 1000 ))
    case "$w" in
        18) _cap=1636 ;;
        20) _cap=1818 ;;
        25) _cap=2272 ;;
        30) _cap=2727 ;;
        33) _cap=3000 ;;
        40) _cap=3636 ;;
        44) _cap=4000 ;;
        45) _cap=4090 ;;
        50) _cap=4545 ;;
        55) _cap=5000 ;;
        65) _cap=5909 ;;
        67) _cap=6090 ;;
        75) _cap=6818 ;;
        80) _cap=7300 ;;
        88) _cap=8000 ;;
        100) _cap=9100 ;;
        120) _cap=10909 ;;
        150) _cap=13636 ;;
        *) _cap=$(( mw / 11 )) ;;
    esac
}

# PPS 原厂高温档叠加（与 DTBO 的 pps_strategy_batt_high_temp/pps_strategy_high_current 对齐）：
#   电池温度 >=43.0°C -> 2000mA；>=41.0°C -> 3000mA；<40.0°C -> 恢复 base。
#   回差：2000mA 需降到 <42.0°C 才回 3000mA；3000mA 需降到 <40.0°C 才回 base。
# Usage: pps_cap_limit <batt_temp01|""> <base_cap_ma> [current_limit_ma]
# Sets $_pps_cap_limit. base 已包含 5A 开关策略（关闭时由调用方传入 3000）。
pps_cap_limit() {
    local t=$1 base=$2 cur=${3:-0} lim
    is_num "$base" || base=5000
    [ "$base" -gt 5000 ] && base=5000
    [ "$base" -lt 500 ] && base=500
    [ "$cur" -gt "$base" ] && cur=$base
    if ! is_int "$t"; then
        _pps_cap_limit=$base
        return 0
    fi
    if [ "$t" -ge 430 ]; then
        lim=2000
    elif [ "$cur" -eq 2000 ] && [ "$t" -ge 420 ]; then
        lim=2000
    elif [ "$t" -ge 410 ]; then
        lim=3000
    elif [ "$t" -lt 400 ]; then
        lim=$base
    elif [ "$cur" -gt 0 ]; then
        lim=$cur
    else
        lim=$base
    fi
    [ "$lim" -gt "$base" ] && lim=$base
    _pps_cap_limit=$lim
}

# Parse battery_log_head + battery_log_content into global $_blog (18 pipe-separated fields)
read_battery_log() {
    _blog=""
    [ -f "$HEADFILE" ] && [ -f "$CONTENTFILE" ] || return 1
    _blog=$(awk -F, '
        function col(name,   idx, v) {
            idx = h[name]
            if (idx > 0 && idx <= NF) {
                v = $idx
                gsub(/\r|[[:space:]]/, "", v)
                return v
            }
            return ""
        }
        NR == FNR {
            for (i = 1; i <= NF; i++) {
                k = $i
                gsub(/\r|[[:space:]]/, "", k)
                if (k != "") h[k] = i
            }
            next
        }
        NF > 0 {
            printf "%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s|%s\n",
                col("vbat_mv"), col("ibat_ma"), col("ui_soc"), col("batt_soc"),
                col("batt_temp"), col("shell_temp"), col("wired_online"), col("charge_type"),
                col("wired_vbus_mv"), col("wired_ibus_ma"), col("fv_mv"), col("fcc_ma"),
                col("wired_icl_ma"), col("mmi_chg"), col("batt_rm"), col("batt_fcc"),
                col("batt_soh"), col("adapter_id")
            exit
        }
    ' "$HEADFILE" "$CONTENTFILE" 2>/dev/null)
    [ -n "$_blog" ] || return 1
    return 0
}

# Zero-fork extraction of batt_temp (5th field of read_battery_log) into global $_batt_temp.
read_batt_temp() {
    local _f1 _f2 _f3 _f4 _rest
    _batt_temp=""
    read_battery_log || return 1
    IFS='|' read -r _f1 _f2 _f3 _f4 _batt_temp _rest <<EOF
$_blog
EOF
    is_int "$_batt_temp" || { _batt_temp=""; return 1; }
    return 0
}

ht_hold_set() {
    local d=${HT_HOLD_FILE%/*}
    [ -n "$d" ] && [ "$d" != "$HT_HOLD_FILE" ] && mkdir -p "$d" 2>/dev/null
    : > "$HT_HOLD_FILE" 2>/dev/null
}

ht_hold_clear() {
    rm -f "$HT_HOLD_FILE" 2>/dev/null
}

ht_hold_exists() {
    [ -f "$HT_HOLD_FILE" ]
}

# Read-only hysteresis check: ht_hold_is_active [temp_01] [max_temp] [resume_temp]
# Returns 0 when high-temp hold is active, 1 otherwise.
ht_hold_is_active() {
    local t=$1 max_t=${2:-${ENGAGE_MAX_TEMP:-500}} res_t=${3:-${ENGAGE_RESUME_TEMP:-480}}
    is_num "$max_t" || max_t=500
    is_num "$res_t" || res_t=480
    if [ -z "$t" ]; then
        if read_batt_temp; then
            t=$_batt_temp
        else
            t=""
        fi
    fi
    if is_int "$t"; then
        [ "$t" -ge "$max_t" ] && return 0
        ht_hold_exists && [ "$t" -gt "$res_t" ] && return 0
        return 1
    fi
    ht_hold_exists && return 0
    return 1
}

conf_set_defaults() {
    THERMAL_TARGET=500
    DERATE_FLOOR_MA=910
    SHELL_TEMP_INJECT=0
    SHELL_TEMP_INJECT_VAL=360
    BYPASS_FORCE_BUCK=0
    ENGAGE_MAX_TEMP=500
    ENGAGE_RESUME_TEMP=480
    UFCS_ENABLE=1
    VOOC_ENABLE=1
    PPS_ENABLE=1
    PPS_5A_ENABLE=1
    CAP_MAX=13700
    PPS_CAP_MAX=5000
    # 亮屏快充：接管 WIRED_FCC（电池侧总闸），突破原厂亮屏 1500~2000mA 的限制。
    # 亮屏用 BRIGHT_SCREEN_CAP_MAX，息屏用 SCREEN_OFF_CAP_MAX；
    # 后者 >= 13700 表示不限制，直接交还原厂按充电头协商跑。默认关闭。
    BRIGHT_SCREEN_CAP_ENABLE=0
    BRIGHT_SCREEN_CAP_MAX=8000
    SCREEN_OFF_CAP_MAX=13700
    SOC_CV_ONLY=85
    VBAT_CV_ONLY=4560
    SETPOINT=4560
    PPS_SETPOINT=4550
    VOLT_MAX=4565
    WARN_ZONE=4500
    STOP_ZONE=4530
    HARD_RED=4570
    FAILSAFE=4575
    FULL_HOOK_ENABLE=1
    FULL_HOOK_MAX_TEMP=500
    LADDER_HOOK_ENABLE=1
    LADDER_MV_MARGIN=15
    FAILSAFE_HOLD_TICKS=3
    FAILSAFE_RECOVER_MV=4200
    FV_TARGET=4560
    TIMER_RESET_ENABLE=0
    TIMER_RESET_INTERVAL=180
    TIMER_RESET_SOC=80
    TIMER_RESET_MAX=8
    TIMER_RESET_PULSE_MS=2000
    TIMER_RESET_VBAT_MARGIN=50
    MAX_REENGAGE=3
    KP=2
    KI=1
    KD=6
    TERM_CURR=1100
    RAMP_COARSE_MA=500
    RAMP_COARSE_BELOW_PCT=85
    TERM_SOC=100
    TERM_COUNT=3
    GAUGE_RATE=1000
    VOTABLE_DIV=${DEFAULT_VOTABLE_DIV:-1}
    SHUTDOWN_ENABLE=1
    # 解容：关机电压与电量计截止电压分开设置（一般相同）
    GAUGE_SHUTDOWN_VOLTAGE=2800
    GAUGE_TERM_VOLTAGE=2800
    TOUCH_ENABLE=1
    TOUCH_RATE=360
    # 按应用切换：0 = 关闭（沿用 TOUCH_RATE 固定档）；1 = 按 touch_rules.conf 匹配前台应用。
    # TOUCH_RATE_GLOBAL 为未命中规则时的兜底档；留空时回落 TOUCH_RATE。
    TOUCH_AUTO_SWITCH=0
    TOUCH_RATE_GLOBAL=""
    MEDIA_VOLUME_STEPS=30
    ZRAM_ENABLE=0
    ZRAM_ALGO=zstd
    ZRAM_SIZE_MB=16384
}

# Assign one supported menghua_ace5pro.conf key after type validation.
# On error sets _conf_err_code & _conf_err_detail.
conf_set_var() {
    local k=$1 v=$2
    # 旧键迁移（V2.1.1 起 PPS_55W_ENABLE 更名为 PPS_5A_ENABLE）：
    # 旧 conf 无需改动，读入时直接映射到新名。
    [ "$k" = "PPS_55W_ENABLE" ] && k=PPS_5A_ENABLE
    _conf_err_code=""
    _conf_err_detail=""
    case "$k" in
        UFCS_ENABLE|VOOC_ENABLE|PPS_ENABLE|PPS_5A_ENABLE|FULL_HOOK_ENABLE|LADDER_HOOK_ENABLE|SHUTDOWN_ENABLE|TOUCH_ENABLE|TOUCH_AUTO_SWITCH|BRIGHT_SCREEN_CAP_ENABLE|ZRAM_ENABLE|LOW_BATT_HOLD_ENABLE)
            case "$v" in
                0) eval "$k=0"; return 0 ;;
                1) eval "$k=1"; return 0 ;;
                *) _conf_err_code=invalid_value; _conf_err_detail=$k; return 1 ;;
            esac
            ;;
        ZRAM_ALGO)
            case "$v" in
                ''|*[!A-Za-z0-9_-]*) _conf_err_code=invalid_value; _conf_err_detail=$k; return 1 ;;
                *) [ "${#v}" -le 24 ] || { _conf_err_code=invalid_value; _conf_err_detail=$k; return 1; } ;;
            esac
            eval "$k=\$v"
            return 0
            ;;
        THERMAL_TARGET|DERATE_FLOOR_MA|SHELL_TEMP_INJECT_VAL|ENGAGE_MAX_TEMP|ENGAGE_RESUME_TEMP|CAP_MAX|PPS_CAP_MAX|SOC_CV_ONLY|VBAT_CV_ONLY|SETPOINT|PPS_SETPOINT|VOLT_MAX|WARN_ZONE|STOP_ZONE|HARD_RED|FAILSAFE|FAILSAFE_HOLD_TICKS|FAILSAFE_RECOVER_MV|FV_TARGET|FULL_HOOK_MAX_TEMP|LADDER_MV_MARGIN|TIMER_RESET_INTERVAL|TIMER_RESET_SOC|TIMER_RESET_MAX|TIMER_RESET_PULSE_MS|TIMER_RESET_VBAT_MARGIN|MAX_REENGAGE|KP|KI|KD|TERM_CURR|TERM_SOC|RAMP_COARSE_MA|RAMP_COARSE_BELOW_PCT|TERM_COUNT|GAUGE_RATE|VOTABLE_DIV|SHUTDOWN_VOLTAGE|GAUGE_SHUTDOWN_VOLTAGE|GAUGE_TERM_VOLTAGE|TOUCH_RATE|TOUCH_RATE_GLOBAL|BRIGHT_SCREEN_CAP_MAX|SCREEN_OFF_CAP_MAX|MEDIA_VOLUME_STEPS|ZRAM_SIZE_MB)
            is_num "$v" || { _conf_err_code=invalid_value; _conf_err_detail=$k; return 1; }
            eval "$k=$v"
            return 0
            ;;
        *)
            _conf_err_code=unknown_key
            _conf_err_detail=$k
            return 1
            ;;
    esac
}

conf_parse_file() {
    local f=$1 k v
    conf_set_defaults
    if [ -n "$f" ] && [ -f "$f" ]; then
        while IFS='=' read -r k v || [ -n "$k" ]; do
            k=${k%%#*}
            trim_str "$k"; k=$_ts
            [ -n "$k" ] || continue
            v=${v%%#*}
            trim_str "$v"; v=$_ts
            conf_set_var "$k" "$v" || true
        done < "$f"
    fi

    [ "$THERMAL_TARGET" -lt 300 ] || [ "$THERMAL_TARGET" -gt 500 ] && THERMAL_TARGET=500
    if [ "$DERATE_FLOOR_MA" -lt 300 ] || [ "$DERATE_FLOOR_MA" -gt 2000 ]; then DERATE_FLOOR_MA=910; fi
    case "$SHELL_TEMP_INJECT" in 0|1) ;; *) SHELL_TEMP_INJECT=0 ;; esac
    if [ "$SHELL_TEMP_INJECT_VAL" -lt 350 ] || [ "$SHELL_TEMP_INJECT_VAL" -gt 450 ]; then SHELL_TEMP_INJECT_VAL=360; fi
    case "$BYPASS_FORCE_BUCK" in 0|1) ;; *) BYPASS_FORCE_BUCK=0 ;; esac

    [ "$ENGAGE_MAX_TEMP" -gt 500 ] && ENGAGE_MAX_TEMP=500
    [ "$ENGAGE_MAX_TEMP" -lt 350 ] && ENGAGE_MAX_TEMP=500
    if [ "$ENGAGE_RESUME_TEMP" -lt 300 ] || [ "$ENGAGE_RESUME_TEMP" -ge "$ENGAGE_MAX_TEMP" ]; then
        ENGAGE_RESUME_TEMP=$((ENGAGE_MAX_TEMP - 20))
    fi

    if [ "$CAP_MAX" -lt 500 ] || [ "$CAP_MAX" -gt 13700 ]; then CAP_MAX=13700; fi
    if [ "$PPS_CAP_MAX" -lt 500 ] || [ "$PPS_CAP_MAX" -gt 5000 ]; then PPS_CAP_MAX=5000; fi
    case "$BRIGHT_SCREEN_CAP_ENABLE" in 0|1) ;; *) BRIGHT_SCREEN_CAP_ENABLE=0 ;; esac
    if [ "$BRIGHT_SCREEN_CAP_MAX" -lt 500 ] || [ "$BRIGHT_SCREEN_CAP_MAX" -gt 13700 ]; then
        BRIGHT_SCREEN_CAP_MAX=4500
    fi
    case "$PPS_5A_ENABLE" in 0|1) ;; *) PPS_5A_ENABLE=1 ;; esac
    if [ "$SOC_CV_ONLY" -gt 100 ]; then SOC_CV_ONLY=85; fi
    if [ "$VBAT_CV_ONLY" -lt 4000 ] || [ "$VBAT_CV_ONLY" -gt 4600 ]; then VBAT_CV_ONLY=4560; fi

    if [ "$SETPOINT" -lt 4300 ] || [ "$SETPOINT" -gt 4585 ]; then SETPOINT=4560; fi
    if [ "$PPS_SETPOINT" -lt 4200 ] || [ "$PPS_SETPOINT" -gt 4590 ]; then PPS_SETPOINT=4550; fi
    if [ "$VOLT_MAX" -lt "$SETPOINT" ] || [ "$VOLT_MAX" -gt 4600 ]; then
        VOLT_MAX=$((SETPOINT + 5))
        [ "$VOLT_MAX" -gt 4600 ] && VOLT_MAX=4600
    fi
    if [ "$STOP_ZONE" -lt 4201 ] || [ "$STOP_ZONE" -ge "$SETPOINT" ]; then STOP_ZONE=$((SETPOINT - 30)); fi
    if [ "$WARN_ZONE" -lt 4200 ] || [ "$WARN_ZONE" -ge "$STOP_ZONE" ]; then
        WARN_ZONE=$((STOP_ZONE - 30))
        [ "$WARN_ZONE" -lt 4200 ] && WARN_ZONE=4200
    fi
    if [ "$FAILSAFE_RECOVER_MV" -lt 3800 ] || [ "$FAILSAFE_RECOVER_MV" -gt "$WARN_ZONE" ]; then FAILSAFE_RECOVER_MV=4200; fi
    if [ "$HARD_RED" -le "$SETPOINT" ] || [ "$HARD_RED" -gt 4595 ]; then HARD_RED=$((SETPOINT + 10)); fi
    if [ "$FAILSAFE" -le "$HARD_RED" ] || [ "$FAILSAFE" -gt 4600 ]; then FAILSAFE=$((HARD_RED + 5)); fi
    if [ "$FAILSAFE_HOLD_TICKS" -lt 1 ] || [ "$FAILSAFE_HOLD_TICKS" -gt 10 ]; then FAILSAFE_HOLD_TICKS=3; fi
    if [ "$FV_TARGET" -lt 4000 ] || [ "$FV_TARGET" -gt 4600 ]; then FV_TARGET=$SETPOINT; fi
    if [ "$LADDER_MV_MARGIN" -lt 0 ] || [ "$LADDER_MV_MARGIN" -gt 40 ]; then LADDER_MV_MARGIN=15; fi
    if [ "$FULL_HOOK_MAX_TEMP" -lt 300 ] || [ "$FULL_HOOK_MAX_TEMP" -gt 500 ]; then FULL_HOOK_MAX_TEMP=500; fi
    if [ "$RAMP_COARSE_MA" -lt 0 ] || [ "$RAMP_COARSE_MA" -gt 2000 ]; then RAMP_COARSE_MA=500; fi
    if [ "$RAMP_COARSE_BELOW_PCT" -lt 0 ] || [ "$RAMP_COARSE_BELOW_PCT" -gt 100 ]; then RAMP_COARSE_BELOW_PCT=85; fi

    # 跨键兜底规则（兼容手改 conf；WebUI 写入侧由 conf_validate_vars 显式报错拦截）
    #  a) FV_MAX(框架满充点) 必须 >= 模块恒压目标，否则框架会在 SETPOINT 之下提前判满
    if [ "$FV_TARGET" -lt "$SETPOINT" ]; then FV_TARGET=$SETPOINT; fi
    #  b) 阶梯钩子关闭时三方 PPS 的 DT 末档(4500)仍在：目标压回 4480，避免撞 4500 掉压
    if [ "$LADDER_HOOK_ENABLE" != "1" ] && [ "$PPS_SETPOINT" -gt 4490 ]; then PPS_SETPOINT=4480; fi

    if [ "$TIMER_RESET_INTERVAL" -lt 30 ] || [ "$TIMER_RESET_INTERVAL" -gt 3600 ]; then TIMER_RESET_INTERVAL=180; fi
    if [ "$TIMER_RESET_SOC" -lt 1 ] || [ "$TIMER_RESET_SOC" -gt 100 ]; then TIMER_RESET_SOC=80; fi
    if [ "$TIMER_RESET_MAX" -lt 0 ] || [ "$TIMER_RESET_MAX" -gt 20 ]; then TIMER_RESET_MAX=8; fi
    if [ "$TIMER_RESET_PULSE_MS" -lt 1000 ] || [ "$TIMER_RESET_PULSE_MS" -gt 5000 ]; then TIMER_RESET_PULSE_MS=2000; fi
    if [ "$TIMER_RESET_VBAT_MARGIN" -lt 0 ] || [ "$TIMER_RESET_VBAT_MARGIN" -gt 200 ]; then TIMER_RESET_VBAT_MARGIN=50; fi
    if [ "$MAX_REENGAGE" -gt 10 ]; then MAX_REENGAGE=3; fi

    if [ "$KP" -gt 100 ]; then KP=2; fi
    if [ "$KI" -gt 100 ]; then KI=1; fi
    if [ "$KD" -gt 100 ]; then KD=6; fi
    if [ "$TERM_CURR" -lt 100 ] || [ "$TERM_CURR" -gt 3000 ]; then TERM_CURR=1100; fi
    if [ "$TERM_SOC" -lt 90 ] || [ "$TERM_SOC" -gt 100 ]; then TERM_SOC=100; fi

    case "$SHUTDOWN_ENABLE" in 0|1) ;; *) SHUTDOWN_ENABLE=1 ;; esac
    # 旧配置只有 SHUTDOWN_VOLTAGE：迁移到两个新键（都未显式设置时继承）
    if [ -n "$SHUTDOWN_VOLTAGE" ]; then
        is_num "$SHUTDOWN_VOLTAGE" || SHUTDOWN_VOLTAGE=2800
        : "${GAUGE_SHUTDOWN_VOLTAGE:=$SHUTDOWN_VOLTAGE}"
        : "${GAUGE_TERM_VOLTAGE:=$SHUTDOWN_VOLTAGE}"
    fi
    if ! is_num "$GAUGE_SHUTDOWN_VOLTAGE" || [ "$GAUGE_SHUTDOWN_VOLTAGE" -lt 2500 ] || [ "$GAUGE_SHUTDOWN_VOLTAGE" -gt 3100 ]; then
        GAUGE_SHUTDOWN_VOLTAGE=2800
    fi
    if ! is_num "$GAUGE_TERM_VOLTAGE" || [ "$GAUGE_TERM_VOLTAGE" -lt 2500 ] || [ "$GAUGE_TERM_VOLTAGE" -gt 3100 ]; then
        GAUGE_TERM_VOLTAGE=$GAUGE_SHUTDOWN_VOLTAGE
    fi

    case "$TOUCH_ENABLE" in 0|1) ;; *) TOUCH_ENABLE=1 ;; esac
    if ! is_num "$TOUCH_RATE" || [ "$TOUCH_RATE" -lt 60 ] || [ "$TOUCH_RATE" -gt 1000 ]; then TOUCH_RATE=360; fi
    case "$TOUCH_AUTO_SWITCH" in 0|1) ;; *) TOUCH_AUTO_SWITCH=0 ;; esac
    # TOUCH_RATE_GLOBAL 留空或非法时回落 TOUCH_RATE，保证旧配置行为不变
    if ! is_num "$TOUCH_RATE_GLOBAL" || [ "$TOUCH_RATE_GLOBAL" -lt 60 ] || [ "$TOUCH_RATE_GLOBAL" -gt 1000 ]; then
        TOUCH_RATE_GLOBAL=$TOUCH_RATE
    fi
    case "$BRIGHT_SCREEN_CAP_ENABLE" in 0|1) ;; *) BRIGHT_SCREEN_CAP_ENABLE=0 ;; esac
    # 500 起（低于原厂亮屏档也没意义），上限放到 13700 让用户可自由覆盖
    if ! is_num "$BRIGHT_SCREEN_CAP_MAX" || [ "$BRIGHT_SCREEN_CAP_MAX" -lt 500 ] || [ "$BRIGHT_SCREEN_CAP_MAX" -gt 13700 ]; then
        BRIGHT_SCREEN_CAP_MAX=8000
    fi
    if ! is_num "$SCREEN_OFF_CAP_MAX" || [ "$SCREEN_OFF_CAP_MAX" -lt 500 ] || [ "$SCREEN_OFF_CAP_MAX" -gt 13700 ]; then
        SCREEN_OFF_CAP_MAX=13700
    fi
    case "$MEDIA_VOLUME_STEPS" in
        '') MEDIA_VOLUME_STEPS=30 ;;
        *)
            if ! is_num "$MEDIA_VOLUME_STEPS" || [ "$MEDIA_VOLUME_STEPS" -gt 100 ] || \
               { [ "$MEDIA_VOLUME_STEPS" -ne 0 ] && [ "$MEDIA_VOLUME_STEPS" -lt 5 ]; }; then
                MEDIA_VOLUME_STEPS=30
            fi
            ;;
    esac
    case "$ZRAM_ENABLE" in 0|1) ;; *) ZRAM_ENABLE=0 ;; esac
    case "$ZRAM_ALGO" in
        ''|*[!A-Za-z0-9_-]*) ZRAM_ALGO=zstd ;;
        *) [ "${#ZRAM_ALGO}" -le 24 ] || ZRAM_ALGO=zstd ;;
    esac
    if ! is_num "$ZRAM_SIZE_MB" || [ "$ZRAM_SIZE_MB" -lt 256 ] || [ "$ZRAM_SIZE_MB" -gt 32768 ]; then ZRAM_SIZE_MB=16384; fi
    if [ "$TERM_COUNT" -lt 1 ] || [ "$TERM_COUNT" -gt 10 ]; then TERM_COUNT=3; fi
    if [ "$GAUGE_RATE" -lt 100 ] || [ "$GAUGE_RATE" -gt 1000 ]; then GAUGE_RATE=1000; fi
    if [ "$VOTABLE_DIV" -lt 1 ] || [ "$VOTABLE_DIV" -gt 10 ]; then VOTABLE_DIV=${DEFAULT_VOTABLE_DIV:-1}; fi
    return 0
}

# Strictly validate loaded config variables without mutating them.
# Returns 0 on success; on failure returns 1 and sets $_conf_err_code / $_conf_err_detail.
conf_validate_vars() {
    _conf_err_code=""
    _conf_err_detail=""
    case "$UFCS_ENABLE" in
        0|1) ;;
        *) _conf_err_code=invalid_value; _conf_err_detail=UFCS_ENABLE; return 1 ;;
    esac
    case "$VOOC_ENABLE" in
        0|1) ;;
        *) _conf_err_code=invalid_value; _conf_err_detail=VOOC_ENABLE; return 1 ;;
    esac
    case "$PPS_ENABLE" in
        0|1) ;;
        *) _conf_err_code=invalid_value; _conf_err_detail=PPS_ENABLE; return 1 ;;
    esac
    case "$PPS_5A_ENABLE" in
        0|1) ;;
        *) _conf_err_code=invalid_value; _conf_err_detail=PPS_5A_ENABLE; return 1 ;;
    esac
    if [ "$UFCS_ENABLE" = "0" ] && [ "$VOOC_ENABLE" = "0" ] && [ "$PPS_ENABLE" = "0" ]; then
        _conf_err_code=all_protocols_disabled
        _conf_err_detail="UFCS_ENABLE,VOOC_ENABLE,PPS_ENABLE"
        return 1
    fi
    case "$TIMER_RESET_ENABLE" in
        0|1) ;;
        *) _conf_err_code=invalid_value; _conf_err_detail=TIMER_RESET_ENABLE; return 1 ;;
    esac
    case "$FULL_HOOK_ENABLE" in
        0|1) ;;
        *) _conf_err_code=invalid_value; _conf_err_detail=FULL_HOOK_ENABLE; return 1 ;;
    esac
    case "$LADDER_HOOK_ENABLE" in
        0|1) ;;
        *) _conf_err_code=invalid_value; _conf_err_detail=LADDER_HOOK_ENABLE; return 1 ;;
    esac
    case "$SHELL_TEMP_INJECT" in
        0|1) ;;
        *) _conf_err_code=invalid_value; _conf_err_detail=SHELL_TEMP_INJECT; return 1 ;;
    esac
    case "$BYPASS_FORCE_BUCK" in
        0|1) ;;
        *) _conf_err_code=invalid_value; _conf_err_detail=BYPASS_FORCE_BUCK; return 1 ;;
    esac
    case "$SHUTDOWN_ENABLE" in
        0|1) ;;
        *) _conf_err_code=invalid_value; _conf_err_detail=SHUTDOWN_ENABLE; return 1 ;;
    esac
    if ! is_num "$SHUTDOWN_VOLTAGE" || [ "$SHUTDOWN_VOLTAGE" -lt 2500 ] || [ "$SHUTDOWN_VOLTAGE" -gt 3000 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=SHUTDOWN_VOLTAGE; return 1
    fi
    case "$TOUCH_ENABLE" in
        0|1) ;;
        *) _conf_err_code=invalid_value; _conf_err_detail=TOUCH_ENABLE; return 1 ;;
    esac
    if ! is_num "$TOUCH_RATE" || [ "$TOUCH_RATE" -lt 60 ] || [ "$TOUCH_RATE" -gt 1000 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=TOUCH_RATE; return 1
    fi
    if ! is_num "$MEDIA_VOLUME_STEPS" || [ "$MEDIA_VOLUME_STEPS" -gt 100 ] || \
       { [ "$MEDIA_VOLUME_STEPS" -ne 0 ] && [ "$MEDIA_VOLUME_STEPS" -lt 5 ]; }; then
        _conf_err_code=invalid_value; _conf_err_detail=MEDIA_VOLUME_STEPS; return 1
    fi
    case "$ZRAM_ENABLE" in
        0|1) ;;
        *) _conf_err_code=invalid_value; _conf_err_detail=ZRAM_ENABLE; return 1 ;;
    esac
    case "$ZRAM_ALGO" in
        ''|*[!A-Za-z0-9_-]*) _conf_err_code=invalid_value; _conf_err_detail=ZRAM_ALGO; return 1 ;;
    esac
    if ! is_num "$ZRAM_SIZE_MB" || [ "$ZRAM_SIZE_MB" -lt 256 ] || [ "$ZRAM_SIZE_MB" -gt 32768 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=ZRAM_SIZE_MB; return 1
    fi

    if ! is_num "$THERMAL_TARGET" || [ "$THERMAL_TARGET" -lt 300 ] || [ "$THERMAL_TARGET" -gt 500 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=THERMAL_TARGET; return 1
    fi
    if ! is_num "$DERATE_FLOOR_MA" || [ "$DERATE_FLOOR_MA" -lt 300 ] || [ "$DERATE_FLOOR_MA" -gt 2000 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=DERATE_FLOOR_MA; return 1
    fi
    if ! is_num "$SHELL_TEMP_INJECT_VAL" || [ "$SHELL_TEMP_INJECT_VAL" -lt 350 ] || [ "$SHELL_TEMP_INJECT_VAL" -gt 450 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=SHELL_TEMP_INJECT_VAL; return 1
    fi
    if ! is_num "$ENGAGE_MAX_TEMP" || ! is_num "$ENGAGE_RESUME_TEMP" || \
       [ "$ENGAGE_MAX_TEMP" -lt 350 ] || [ "$ENGAGE_MAX_TEMP" -gt 500 ] || \
       [ "$ENGAGE_RESUME_TEMP" -lt 300 ] || [ "$ENGAGE_RESUME_TEMP" -ge "$ENGAGE_MAX_TEMP" ]; then
        _conf_err_code=invalid_temp_bounds; _conf_err_detail=ENGAGE_TEMP; return 1
    fi
    if ! is_num "$FULL_HOOK_MAX_TEMP" || [ "$FULL_HOOK_MAX_TEMP" -lt 300 ] || [ "$FULL_HOOK_MAX_TEMP" -gt 500 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=FULL_HOOK_MAX_TEMP; return 1
    fi

    if ! is_num "$CAP_MAX" || [ "$CAP_MAX" -lt 500 ] || [ "$CAP_MAX" -gt 13700 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=CAP_MAX; return 1
    fi
    if ! is_num "$PPS_CAP_MAX" || [ "$PPS_CAP_MAX" -lt 500 ] || [ "$PPS_CAP_MAX" -gt 5000 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=PPS_CAP_MAX; return 1
    fi
    if ! is_num "$SOC_CV_ONLY" || ! is_num "$VBAT_CV_ONLY" || \
       [ "$SOC_CV_ONLY" -gt 100 ] || [ "$VBAT_CV_ONLY" -lt 4000 ] || [ "$VBAT_CV_ONLY" -gt 4600 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=CV_ONLY; return 1
    fi
    if ! is_num "$SETPOINT" || [ "$SETPOINT" -lt 4300 ] || [ "$SETPOINT" -gt 4585 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=SETPOINT; return 1
    fi
    if ! is_num "$PPS_SETPOINT" || [ "$PPS_SETPOINT" -lt 4200 ] || [ "$PPS_SETPOINT" -gt 4590 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=PPS_SETPOINT; return 1
    fi
    if [ "$LADDER_HOOK_ENABLE" != "1" ] && [ "$PPS_SETPOINT" -gt 4490 ]; then
        _conf_err_code=pps_sp_needs_ladder; _conf_err_detail=PPS_SETPOINT; return 1
    fi
    if ! is_num "$VOLT_MAX" || [ "$VOLT_MAX" -lt "$SETPOINT" ] || [ "$VOLT_MAX" -gt 4600 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=VOLT_MAX; return 1
    fi
    if ! is_num "$STOP_ZONE" || [ "$STOP_ZONE" -lt 4201 ] || [ "$STOP_ZONE" -ge "$SETPOINT" ]; then
        _conf_err_code=invalid_value; _conf_err_detail=STOP_ZONE; return 1
    fi
    if ! is_num "$WARN_ZONE" || [ "$WARN_ZONE" -lt 4200 ] || [ "$WARN_ZONE" -ge "$STOP_ZONE" ]; then
        _conf_err_code=invalid_value; _conf_err_detail=WARN_ZONE; return 1
    fi
    if ! is_num "$HARD_RED" || [ "$HARD_RED" -le "$SETPOINT" ] || [ "$HARD_RED" -gt 4595 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=HARD_RED; return 1
    fi
    if ! is_num "$FAILSAFE" || [ "$FAILSAFE" -le "$HARD_RED" ] || [ "$FAILSAFE" -gt 4600 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=FAILSAFE; return 1
    fi
    if ! is_num "$FAILSAFE_HOLD_TICKS" || [ "$FAILSAFE_HOLD_TICKS" -lt 1 ] || [ "$FAILSAFE_HOLD_TICKS" -gt 10 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=FAILSAFE_HOLD_TICKS; return 1
    fi
    if ! is_num "$FAILSAFE_RECOVER_MV" || [ "$FAILSAFE_RECOVER_MV" -lt 3800 ] || [ "$FAILSAFE_RECOVER_MV" -gt "$WARN_ZONE" ]; then
        _conf_err_code=invalid_value; _conf_err_detail=FAILSAFE_RECOVER_MV; return 1
    fi
    if ! is_num "$LADDER_MV_MARGIN" || [ "$LADDER_MV_MARGIN" -lt 0 ] || [ "$LADDER_MV_MARGIN" -gt 40 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=LADDER_MV_MARGIN; return 1
    fi
    if ! is_num "$FV_TARGET" || [ "$FV_TARGET" -lt 4000 ] || [ "$FV_TARGET" -gt 4600 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=FV_TARGET; return 1
    fi
    if [ "$FV_TARGET" -lt "$SETPOINT" ]; then
        _conf_err_code=fv_lt_setpoint; _conf_err_detail=FV_TARGET; return 1
    fi
    if ! is_num "$TIMER_RESET_INTERVAL" || ! is_num "$TIMER_RESET_SOC" || ! is_num "$TIMER_RESET_MAX" || \
       ! is_num "$TIMER_RESET_PULSE_MS" || ! is_num "$TIMER_RESET_VBAT_MARGIN" || \
       [ "$TIMER_RESET_INTERVAL" -lt 30 ] || [ "$TIMER_RESET_INTERVAL" -gt 3600 ] || \
       [ "$TIMER_RESET_SOC" -lt 1 ] || [ "$TIMER_RESET_SOC" -gt 100 ] || \
       [ "$TIMER_RESET_MAX" -lt 0 ] || [ "$TIMER_RESET_MAX" -gt 20 ] || \
       [ "$TIMER_RESET_PULSE_MS" -lt 1000 ] || [ "$TIMER_RESET_PULSE_MS" -gt 5000 ] || \
       [ "$TIMER_RESET_VBAT_MARGIN" -lt 0 ] || [ "$TIMER_RESET_VBAT_MARGIN" -gt 200 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=TIMER_RESET; return 1
    fi
    if ! is_num "$MAX_REENGAGE" || [ "$MAX_REENGAGE" -gt 10 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=MAX_REENGAGE; return 1
    fi
    if ! is_num "$KP" || ! is_num "$KI" || ! is_num "$KD" || \
       [ "$KP" -gt 100 ] || [ "$KI" -gt 100 ] || [ "$KD" -gt 100 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=PID; return 1
    fi
    if ! is_num "$TERM_CURR" || ! is_num "$TERM_SOC" || ! is_num "$TERM_COUNT" || \
       [ "$TERM_CURR" -lt 100 ] || [ "$TERM_CURR" -gt 3000 ] || \
       [ "$TERM_SOC" -lt 90 ] || [ "$TERM_SOC" -gt 100 ] || \
       [ "$TERM_COUNT" -lt 1 ] || [ "$TERM_COUNT" -gt 10 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=TERM; return 1
    fi
    if ! is_num "$RAMP_COARSE_MA" || [ "$RAMP_COARSE_MA" -lt 0 ] || [ "$RAMP_COARSE_MA" -gt 2000 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=RAMP_COARSE_MA; return 1
    fi
    if ! is_num "$RAMP_COARSE_BELOW_PCT" || [ "$RAMP_COARSE_BELOW_PCT" -lt 0 ] || [ "$RAMP_COARSE_BELOW_PCT" -gt 100 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=RAMP_COARSE_BELOW_PCT; return 1
    fi
    if ! is_num "$GAUGE_RATE" || ! is_num "$VOTABLE_DIV" || \
       [ "$GAUGE_RATE" -lt 100 ] || [ "$GAUGE_RATE" -gt 1000 ] || \
       [ "$VOTABLE_DIV" -lt 1 ] || [ "$VOTABLE_DIV" -gt 10 ]; then
        _conf_err_code=invalid_value; _conf_err_detail=LOWLEVEL; return 1
    fi
    return 0
}

# Atomic in-place updater for menghua_ace5pro.conf: preserves comments, blank lines,
# formatting, unknown keys, and untouched keys. Serialized via conf_lock_acquire.
# Args: "KEY=VAL" sets active line; "!KEY=VAL" comments out line as "# KEY=VAL".
conf_update_keys() {
    [ $# -gt 0 ] || return 0
    local dst=${CONF:-$MODDIR/menghua_ace5pro.conf} src tmp arg payload="" rc=0
    conf_lock_acquire || return 1
    src=$dst
    tmp="$dst.tmp.$$"
    [ -f "$src" ] || src="/dev/null"
    for arg in "$@"; do
        case "$arg" in
            !*) payload="${payload}${arg}
" ;;
            *)  payload="${payload}+${arg}
" ;;
        esac
    done
    if ! _CONF_PATCH="$payload" awk '
function ltrim(s) {
    sub(/^[[:space:]]+/, "", s)
    return s
}
function trim(s) {
    gsub(/^[[:space:]]+|[[:space:]]+$/, "", s)
    return s
}
BEGIN {
    n_upd = 0
    n_raw = split(ENVIRON["_CONF_PATCH"], raw_args, "\n")
    for (a = 1; a <= n_raw; a++) {
        arg = raw_args[a]
        if (arg == "") continue
        if (substr(arg, 1, 1) == "!") {
            spec = substr(arg, 2)
            eq = index(spec, "=")
            if (eq > 0) {
                k = substr(spec, 1, eq - 1)
                cmt[k] = substr(spec, eq + 1)
                delete upd[k]
            }
        } else if (substr(arg, 1, 1) == "+") {
            spec = substr(arg, 2)
            eq = index(spec, "=")
            if (eq > 0) {
                k = substr(spec, 1, eq - 1)
                if (!(k in upd)) {
                    order[++n_upd] = k
                }
                upd[k] = substr(spec, eq + 1)
                delete cmt[k]
            }
        }
    }
    n_lines = 0
}
{
    raw = $0
    sub(/\r$/, "", raw)
    n_lines++
    lines[n_lines] = raw
    s = ltrim(raw)
    if (substr(s, 1, 1) == "#") {
        rest = ltrim(substr(s, 2))
        eq = index(rest, "=")
        if (eq > 0) {
            k = trim(substr(rest, 1, eq - 1))
            if (k ~ /^[A-Z][A-Z0-9_]*$/) {
                line_key[n_lines] = k
                line_act[n_lines] = 0
                if (!(k in cmt_idx)) cmt_idx[k] = n_lines
            }
        }
    } else {
        eq = index(s, "=")
        if (eq > 0) {
            k = trim(substr(s, 1, eq - 1))
            if (k ~ /^[A-Z][A-Z0-9_]*$/) {
                line_key[n_lines] = k
                line_act[n_lines] = 1
                act_idx[k] = n_lines
            }
        }
    }
}
END {
    for (k in upd) {
        if (k in act_idx) target[k] = act_idx[k]
        else if (k in cmt_idx) target[k] = cmt_idx[k]
    }
    for (k in cmt) {
        if (k in act_idx) target[k] = act_idx[k]
        else if (k in cmt_idx) target[k] = cmt_idx[k]
    }
    for (i = 1; i <= n_lines; i++) {
        k = (i in line_key) ? line_key[i] : ""
        if (k != "" && (k in upd)) {
            if (i == target[k]) {
                print k "=" upd[k]
                emitted[k] = 1
            } else if (line_act[i]) {
                print "# " lines[i]
            } else {
                print lines[i]
            }
        } else if (k != "" && (k in cmt)) {
            if (i == target[k] || line_act[i]) {
                print "# " k "=" cmt[k]
            } else {
                print lines[i]
            }
        } else {
            print lines[i]
        }
    }
    for (j = 1; j <= n_upd; j++) {
        k = order[j]
        if ((k in upd) && !(k in emitted)) {
            print k "=" upd[k]
        }
    }
}
' "$src" > "$tmp" || [ ! -s "$tmp" ]; then
        rm -f "$tmp"
        rc=1
    else
        chmod 0644 "$tmp" 2>/dev/null
        if ! mv -f "$tmp" "$dst"; then
            rm -f "$tmp"
            rc=1
        fi
    fi
    conf_lock_release
    return $rc
}

# Write the canonical default menghua_ace5pro.conf atomically to [file].
conf_write_default() {
    local dst=${1:-${CONF:-$MODDIR/menghua_ace5pro.conf}} tmp rc=0
    conf_lock_acquire || return 1
    tmp="$dst.tmp.$$"
    if ! cat <<'EOF' > "$tmp"; then
# 梦华 Ace 5 Pro 工具箱 配置（service.sh 通过 CONF 传给 bin/menghua_ace5pro_power_policy.sh）
# 设备：一加 Ace 5 Pro（PKR110 / 2S 双电芯 / 单芯 mV）
# 作者：酷安@使一颗心免于哀伤_ / GitHub@Menghua-ovo
# 源码：https://github.com/aapplle/op13-cvchg（原作者 aapplle）
# 修改后通常 1~2s 热重载生效；协议开关变更需物理拔插充电器。
# 模块只接管 UFCS(15) 与 PPS(8)；SVOOC(14) 激活时交还原厂。

# ---- 5A PPS（硬前提：已刷入修改版 dtbo）----
# 1 = 允许模块在 PPS 下请求 5000mA（约 55W），并按原厂温度档自动降流：
#     电池温度 <41.0°C：5000mA；41.0–42.9°C：3000mA；>=43.0°C：2000mA。
# 0 = 模块把 PPS 电流硬封顶在 3000mA（3A，约 33W，即原机水平）。
# 注意：修改版 dtbo 是 5A 的硬前提；本开关只控制模块策略与电流上限，不能替代 dtbo。
PPS_5A_ENABLE=1
PPS_CAP_MAX=5000

# ---- 性能档 4560mV 包络 ----
UFCS_ENABLE=1
VOOC_ENABLE=1
PPS_ENABLE=1
SOC_CV_ONLY=85
VBAT_CV_ONLY=4560
FAILSAFE_HOLD_TICKS=3
SETPOINT=4560
PPS_SETPOINT=4550
VOLT_MAX=4565
WARN_ZONE=4500
STOP_ZONE=4530
HARD_RED=4570
FAILSAFE=4575
FAILSAFE_RECOVER_MV=4200
FV_TARGET=4560

# ---- 2.8V 关机/终止电压（单芯 mV；固定 2800，覆盖原厂 3100）----
# 通过 /proc/oplus-votable/{GAUGE_SHUTDOWN_VOLTAGE,GAUGE_TERM_VOLTAGE,
# TARGET_SHUTDOWN_VOLTAGE,TARGET_TERM_VOLTAGE} 的 force_val + force_active=1 生效。
# WebUI 开关关闭、停服或卸载时会清 force_active，恢复原厂 3.1V。
SHUTDOWN_ENABLE=1
SHUTDOWN_VOLTAGE=2800

# ---- 2% 防超级省电 ----
# 1 = 电量 ≤2% 时用 dumpsys battery set level 2 伪装显示，避免系统强制进入超级省电；
# 0 = 不干预（默认）。伪装期间所有读电量的应用都会看到 2%。
# 由 service.sh 的分档轮询执行，充电或回血到 >2% 自动 dumpsys battery reset。
LOW_BATT_HOLD_ENABLE=0

# ---- 触控优化 ----
# 1 = 启用触控采样率写入与游戏增强位；0 = 恢复原厂 120Hz 并关闭增强位。
# 采样率支持 120/240/360 及 60..1000 自定义；XML 触控配置在开机时挂载，切换开关后需重启生效。
TOUCH_ENABLE=1
TOUCH_RATE=360

# ---- 媒体音量总阶数 ----
# 支持 15 / 30 / 50 及 5..100 自定义；实际写入 ro.config.media_vol_steps = 总阶数 - 1
# （15/30/50 档分别写入 14/29/49）。0 = 不覆盖系统默认值（移除模块 system.prop）。
# 通过模块 system.prop 在开机时由 resetprop 写入，修改后需重启生效。
MEDIA_VOLUME_STEPS=30

# ---- ZRAM ----
# 1 = 开机时按下方容量与压缩算法重建 zram0；0 = 不接管，保持系统默认（默认关闭）。
# 压缩算法从本机 /sys/block/zram0/comp_algorithm 自动检测；配置值不可用时自动回退到本机支持项。
# 容量单位 MB；预设 10/12/16/20/24G 对应 10240/12288/16384/20480/24576。
ZRAM_ENABLE=0
ZRAM_ALGO=zstd
ZRAM_SIZE_MB=16384

# ---- 智能温控（闭环）----
# 目标温度（0.1°C；500=50.0°C；范围 300..500）；无可用 ko 时自动压至 430。
THERMAL_TARGET=500
# DERATE_FLOOR_MA=910          # 温控最低电流上限（mA；300..2000）
# ENGAGE_MAX_TEMP=500          # >=50.0°C 释放强控交还原厂
# ENGAGE_RESUME_TEMP=480       # <=48.0°C 恢复接管

# ---- 协议电流上限 ----
# CAP_MAX 为 UFCS/全局上限；PPS 另受 PPS_CAP_MAX 与 5A 开关约束。
CAP_MAX=13700

# ---- 内核钩子（内置 menghua_ace5pro_power_policy.ko，内部模块名仍为 cvchg）----
# 仅接管期、非高温、非 failsafe 时置 1；puc_stat 异常时自动关闭并降级。
FULL_HOOK_ENABLE=1
FULL_HOOK_MAX_TEMP=500
LADDER_HOOK_ENABLE=1
LADDER_MV_MARGIN=15

# ---- 内部默认值（一般无需写入配置文件）----
# MAX_REENGAGE=3
# TERM_CURR=1100
# TERM_SOC=100
# TERM_COUNT=3
# RAMP_COARSE_MA=500
# RAMP_COARSE_BELOW_PCT=85
# GAUGE_RATE=1000
# VOTABLE_DIV=1
EOF
        rm -f "$tmp"
        rc=1
    else
        chmod 0644 "$tmp" 2>/dev/null
        if ! mv -f "$tmp" "$dst"; then
            rm -f "$tmp"
            rc=1
        fi
    fi
    conf_lock_release
    return $rc
}

# ---- 媒体音量总阶数 / ZRAM 共享辅助 ----
# Android 的 ro.config.media_vol_steps 表示最大档位索引，实际总阶数 = 属性值 + 1。
# MEDIA_VOLUME_STEPS=0 表示不覆盖系统默认值（移除模块 system.prop）。
sync_media_volume_prop() {
    local dst=${1:-$MODDIR/system.prop} tmp rc=0
    if ! is_num "$MEDIA_VOLUME_STEPS" || [ "$MEDIA_VOLUME_STEPS" -gt 100 ] || \
       { [ "$MEDIA_VOLUME_STEPS" -ne 0 ] && [ "$MEDIA_VOLUME_STEPS" -lt 5 ]; }; then
        return 1
    fi
    if [ "$MEDIA_VOLUME_STEPS" -eq 0 ]; then
        rm -f "$dst" 2>/dev/null || true
        return 0
    fi
    tmp="$dst.tmp.$$"
    if {
        echo '# Managed by Menghua Ace 5 Pro Tool (MHT)'
        echo '# Total media volume steps = ro.config.media_vol_steps + 1'
        echo "ro.config.media_vol_steps=$((MEDIA_VOLUME_STEPS - 1))"
    } > "$tmp" 2>/dev/null; then
        chmod 0644 "$tmp" 2>/dev/null
        mv -f "$tmp" "$dst" 2>/dev/null || rc=1
    else
        rc=1
    fi
    [ "$rc" = "0" ] || rm -f "$tmp" 2>/dev/null || true
    return $rc
}

zram_supported() {
    [ -e /sys/block/zram0/disksize ] && [ -e /sys/block/zram0/comp_algorithm ]
}

zram_available_algos() {
    local s=""
    [ -r /sys/block/zram0/comp_algorithm ] && s=$(tr -d '[]' < /sys/block/zram0/comp_algorithm 2>/dev/null)
    printf '%s\n' "$s" | tr '\n' ' ' | sed 's/[[:space:]]*$//'
}

zram_active_algo() {
    local s=""
    [ -r /sys/block/zram0/comp_algorithm ] && s=$(cat /sys/block/zram0/comp_algorithm 2>/dev/null)
    printf '%s\n' "$s" | sed -n 's/.*\[\([^]]*\)\].*/\1/p'
}

zram_current_mb() {
    local b="0"
    [ -r /sys/block/zram0/disksize ] && b=$(cat /sys/block/zram0/disksize 2>/dev/null)
    case "$b" in ''|*[!0-9]*) b=0 ;; esac
    awk -v b="$b" 'BEGIN { printf "%d", b / 1048576 }'
}

zram_swap_active() {
    [ -r /proc/swaps ] || return 1
    grep -q -E '^(/dev/block/zram0|zram0)[[:space:]]' /proc/swaps 2>/dev/null
}

# 判断算法是否在当前内核的 comp_algorithm 列表中（自动检测本机可用算法）
zram_algo_supported() {
    local a=$1 s=""
    [ -n "$a" ] || return 1
    [ -r /sys/block/zram0/comp_algorithm ] || return 1
    s=$(tr -d '[]' < /sys/block/zram0/comp_algorithm 2>/dev/null)
    case " $s " in
        *" $a "*) return 0 ;;
    esac
    return 1
}

# 在支持列表中挑选可用算法：优先配置值，其次 zstd/lz4/lzo/deflate/zstdn，最后列表首个
zram_resolve_algo() {
    local want=$1 cand s
    if zram_algo_supported "$want"; then
        printf '%s' "$want"
        return 0
    fi
    for cand in zstd lz4 lzo deflate zstdn; do
        if zram_algo_supported "$cand"; then
            printf '%s' "$cand"
            return 0
        fi
    done
    [ -r /sys/block/zram0/comp_algorithm ] || return 1
    s=$(tr -d '[]' < /sys/block/zram0/comp_algorithm 2>/dev/null)
    for cand in $s; do
        printf '%s' "$cand"
        return 0
    done
    return 1
}

# 按当前配置一次性应用 zram0（仅 ZRAM_ENABLE=1 时调用）
# 返回：0=成功/已匹配  1=参数无效  2=内核不支持  3=算法写入失败 4=容量写入失败 5=mkswap 失败 6=swapon 失败
# 成功后设置 _zram_applied_mb / _zram_applied_algo；算法不可用时自动回退到本机支持的压缩方式。
zram_apply_from_conf() {
    local size_mb=${ZRAM_SIZE_MB:-0} want=${ZRAM_ALGO:-zstd} algo="" dev cur_mb cur_algo
    _zram_applied_mb=0
    _zram_applied_algo=""
    [ "$ZRAM_ENABLE" = "1" ] || return 0
    zram_supported || return 2
    is_num "$size_mb" || return 1
    [ "$size_mb" -ge 256 ] || return 1
    algo=$(zram_resolve_algo "$want") || return 3
    dev=/dev/block/zram0
    [ -e "$dev" ] || dev=/dev/zram0
    [ -e "$dev" ] || return 2
    cur_mb=$(zram_current_mb)
    cur_algo=$(zram_active_algo)
    if [ "$cur_mb" = "$size_mb" ] && [ "$cur_algo" = "$algo" ] && zram_swap_active; then
        _zram_applied_mb=$size_mb
        _zram_applied_algo=$algo
        return 0
    fi
    # 已有 swap 时先停用，再 reset；顺序与 EasyZRAM 参考实现一致
    swapoff "$dev" 2>/dev/null || swapoff /dev/block/zram0 2>/dev/null || true
    if [ -w /sys/block/zram0/reset ]; then
        echo 1 > /sys/block/zram0/reset 2>/dev/null || true
    fi
    [ -w /sys/block/zram0/mem_limit ] && echo 0 > /sys/block/zram0/mem_limit 2>/dev/null || true
    if [ -w /sys/block/zram0/comp_algorithm ]; then
        echo "$algo" > /sys/block/zram0/comp_algorithm 2>/dev/null || return 3
    else
        return 3
    fi
    echo $((size_mb * 1048576)) > /sys/block/zram0/disksize 2>/dev/null || return 4
    mkswap "$dev" >/dev/null 2>&1 || return 5
    swapon "$dev" >/dev/null 2>&1 || return 6
    if command -v stop >/dev/null 2>&1 && command -v start >/dev/null 2>&1; then
        stop lmkd 2>/dev/null || true
        start lmkd 2>/dev/null || true
    fi
    _zram_applied_mb=$size_mb
    _zram_applied_algo=$algo
    return 0
}

# Usage: find_module_pids [moddir] -> sets SVC_PID ZW_PID CW_PID TOUCH_PID (0 if absent)
find_module_pids() {
    local md=${1:-$MODDIR} pvals
    SVC_PID=0; ZW_PID=0; CW_PID=0; TOUCH_PID=0
    pvals=$( { ps -A -o pid,cmdline 2>/dev/null || ps -A -o pid,args 2>/dev/null; } | awk -v md="$md" '
        BEGIN { s=0; z=0; c=0; t=0 }
        index($0, md "/service.sh")                              && s==0 { s=$1 }
        index($0, md "/bin/menghua_ace5pro_power_policy.sh")                            && z==0 { z=$1 }
        (index($0, md "/bin/menghua_ace5pro_charger_wait") || $2 == "menghua_ace5pro_charger_wait") && c==0 { c=$1 }
        index($0, md "/bin/menghua_ace5pro_touch_policy.sh")                      && t==0 { t=$1 }
        END { printf "%s|%s|%s|%s\n", s, z, c, t }
    ')
    IFS='|' read -r SVC_PID ZW_PID CW_PID TOUCH_PID <<EOF
$pvals
EOF
    is_num "$SVC_PID" || SVC_PID=0
    is_num "$ZW_PID" || ZW_PID=0
    is_num "$CW_PID" || CW_PID=0
    is_num "$TOUCH_PID" || TOUCH_PID=0
}

# Usage: kill_module_procs <all|children> [moddir]
# Signals matching module processes (TERM -> wait up to 3s -> KILL), excluding $$.
kill_module_procs() {
    local scope=${1:-all} md=${2:-$MODDIR} pids sig i=0
    for sig in TERM KILL; do
        pids=$( { ps -A -o pid,cmdline 2>/dev/null || ps -A -o pid,args 2>/dev/null; } | awk -v md="$md" -v sc="$scope" -v self="$$" '
            $1 == self { next }
            index($0, md "/bin/menghua_ace5pro_power_policy.sh") || index($0, md "/bin/menghua_ace5pro_charger_wait") || $2 == "menghua_ace5pro_charger_wait" { print $1; next }
            sc == "all" && index($0, md "/bin/menghua_ace5pro_touch_policy.sh") { print $1; next }
            sc == "all" && index($0, md "/service.sh") { print $1 }
        ')
        [ -n "$pids" ] || return 0
        kill -"$sig" $pids 2>/dev/null
        [ "$sig" = "KILL" ] && break
        i=0
        while [ "$i" -lt 15 ]; do
            find_module_pids "$md"
            if [ "$scope" = "children" ]; then
                [ "$ZW_PID" = "0" ] && [ "$CW_PID" = "0" ] && return 0
            else
                [ "$SVC_PID" = "0" ] && [ "$ZW_PID" = "0" ] && [ "$CW_PID" = "0" ] && [ "$TOUCH_PID" = "0" ] && return 0
            fi
            i=$((i + 1))
            sleep 0.2 2>/dev/null || sleep 1
        done
    done
}
