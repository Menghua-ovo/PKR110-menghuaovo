#!/system/bin/sh
# 开机自启服务（UFCS/PPS 多协议恒压 + >=50°C 交还原厂 + 零轮询插电监听）
# 内核钩子统一收口：仅由 menghua_ace5pro_power_policy.sh 在 ENGAGE 接管期置 1，本服务绝不开启钩子，空闲/异常退出均置 0。
case "$0" in
    */*) _sdir=${0%/*} ;;
    *)   _sdir=. ;;
esac
MODDIR=$(cd "$_sdir" 2>/dev/null && pwd)
[ -n "$MODDIR" ] || MODDIR=/data/adb/modules/menghua_ace5pro

. "$MODDIR/lib/menghua_ace5pro_common.sh"

LOGDIR=$MODDIR/logs
KEEP_LOG=2
mkdir -p "$LOGDIR" 2>/dev/null
LOG=$LOGDIR/menghua_ace5pro.log
SVC_LOCKD=$LOGDIR/.service.lock

service_clear_hooks() {
    if command -v clear_kernel_hooks >/dev/null 2>&1; then
        clear_kernel_hooks
    else
        local p
        for p in "$PKR110_PARAM_DIR/full_hook" "$PKR110_PARAM_DIR/ladder_hook" "$PKR110_PARAM_DIR/warm_hook" "$PKR110_PARAM_DIR/pdo_hook"; do
            [ -w "$p" ] && echo 0 > "$p" 2>/dev/null
        done
    fi
    if command -v shell_temp_inject_clear >/dev/null 2>&1; then
        shell_temp_inject_clear
    fi
}

# 检查进程表中是否已有其它存活的本模块 service.sh（防止锁目录被外部清除后双开；沿 PPID 链排除自身派生子 shell）
service_other_instance_running() {
    local other=""
    other=$( { ps -A -o pid,ppid,cmdline 2>/dev/null || ps -A -o pid,ppid,args 2>/dev/null; } | awk -v md="$MODDIR" -v self="$$" '
        NR == 1 { next }
        { pp[$1]=$2; cmd[$1]=$0 }
        END {
            for (p in cmd) {
                if (p == self) continue
                if (!index(cmd[p], md "/service.sh")) continue
                cur = p; is_desc = 0; hop = 0
                while (cur != "" && cur != "0" && cur != "1" && hop < 16) {
                    if (cur == self) { is_desc = 1; break }
                    cur = pp[cur]
                    hop++
                }
                if (!is_desc) { print p; exit }
            }
        }
    ')
    is_num "$other" && [ "$other" -gt 1 ] && kill -0 "$other" 2>/dev/null
}

menghua_ace5pro_is_running() {
    local cpid=""
    if command -v find_module_pids >/dev/null 2>&1; then
        find_module_pids "$MODDIR"
        if [ -n "$ZW_PID" ] && [ "$ZW_PID" != "0" ] && kill -0 "$ZW_PID" 2>/dev/null; then
            return 0
        fi
    fi
    read_val "$LOGDIR/.menghua_ace5pro.lock/pid"
    cpid=$_rv
    if is_num "$cpid" && [ "$cpid" -gt 1 ] && kill -0 "$cpid" 2>/dev/null; then
        if [ -r "/proc/$cpid/cmdline" ]; then
            case "$(tr '\0' ' ' < "/proc/$cpid/cmdline" 2>/dev/null)" in
                *menghua_ace5pro_power_policy.sh*) return 0 ;;
            esac
        else
            return 0
        fi
    fi
    return 1
}

# 触控采样率循环独立于充电控制器运行；service.sh 只负责确保它存活。
touch_loop_ensure() {
    local tpid=0
    [ -f "$MODDIR/bin/menghua_ace5pro_touch_policy.sh" ] || return 0
    if command -v find_module_pids >/dev/null 2>&1; then
        find_module_pids "$MODDIR"
        tpid=${TOUCH_PID:-0}
    fi
    if is_num "$tpid" && [ "$tpid" -gt 1 ] && kill -0 "$tpid" 2>/dev/null; then
        return 0
    fi
    echo "[$(log_ts)] touch loop start (parent=$$)" >> "$LOG"
    sh "$MODDIR/bin/menghua_ace5pro_touch_policy.sh" --loop "$$" >> "$LOGDIR/touch.log" 2>&1 &
    return 0
}

# ZRAM 开机一次性应用：仅在 ZRAM_ENABLE=1 时按配置重建 zram0。
# 容量/算法已匹配且 swap 在用时不会重复重建，避免每次开机无谓停用 swap。
zram_boot_apply() {
    local rc=0
    conf_parse_file "$MODDIR/menghua_ace5pro.conf"
    [ "$ZRAM_ENABLE" = "1" ] || return 0
    zram_apply_from_conf
    rc=$?
    if [ "$rc" = "0" ]; then
        echo "[$(log_ts)] ZRAM_APPLIED size=${_zram_applied_mb:-0}MB algo=${_zram_applied_algo:-NA}" >> "$LOG"
        if [ -n "${_zram_applied_algo:-}" ] && [ "$_zram_applied_algo" != "$ZRAM_ALGO" ]; then
            echo "[$(log_ts)] ZRAM_ALGO_FALLBACK configured=$ZRAM_ALGO applied=$_zram_applied_algo" >> "$LOG"
            ZRAM_ALGO=$_zram_applied_algo
            conf_update_keys "ZRAM_ALGO=$ZRAM_ALGO" >/dev/null 2>&1 || true
        fi
    else
        echo "[$(log_ts)] ZRAM_APPLY_FAILED rc=$rc configured=${ZRAM_SIZE_MB}MB/${ZRAM_ALGO}" >> "$LOG"
    fi
    return 0
}

# 2% 防超级省电守护：独立后台循环，仅在 LOW_BATT_HOLD_ENABLE=1 时工作。
# 设计要点：
#   - 按电量分档调整轮询间隔，低电量时更密，避免额外耗电
#   - 只在“已伪装”时才写 reset，避免无谓干扰系统电量
#   - 插电立即恢复真实电量，防止充电时 UI 卡在 2%
#   - 关闭开关或服务退出时无条件 reset，保证不残留伪装
low_batt_hold_loop() {
    local uisoc=0 interval=240 faked=0 chg=0
    echo "[$(log_ts)] low_batt_hold loop start (parent=$$)" >> "$LOG"
    while true; do
        # 每次循环重新读配置，支持 WebUI 热切换而无需重启
        conf_parse_file "$MODDIR/menghua_ace5pro.conf"
        if [ "$LOW_BATT_HOLD_ENABLE" != "1" ]; then
            if [ "$faked" = "1" ]; then
                dumpsys battery reset >/dev/null 2>&1 || true
                echo "[$(log_ts)] low_batt_hold reset (disabled)" >> "$LOG"
                faked=0
            fi
            sleep 30
            continue
        fi

        read_num_val "$LOW_BATT_SOC_NODE"; uisoc=$_rv

        # 分档轮询：电量越低越密
        if [ "$uisoc" -le 5 ]; then interval=3
        elif [ "$uisoc" -le 20 ]; then interval=10
        elif [ "$uisoc" -le 80 ]; then interval=120
        else interval=240
        fi

        # 是否在充电（有线或无线）
        chg=0
        read_val /sys/class/power_supply/usb/online
        [ "$_rv" = "1" ] && chg=1
        if [ "$chg" = "0" ]; then
            read_val "$LOW_BATT_WLS_NODE"
            [ "$_rv" != "0" ] && [ -n "$_rv" ] && chg=1
        fi

        if [ "$uisoc" -le 2 ] && [ "$faked" = "0" ]; then
            dumpsys battery set level 2 >/dev/null 2>&1 && {
                faked=1
                echo "[$(log_ts)] low_batt_hold fake=2 (soc=$uisoc)" >> "$LOG"
            }
        elif [ "$faked" = "1" ] && { [ "$uisoc" -gt 2 ] || [ "$chg" = "1" ]; }; then
            dumpsys battery reset >/dev/null 2>&1 && {
                faked=0
                echo "[$(log_ts)] low_batt_hold reset (soc=$uisoc chg=$chg)" >> "$LOG"
            }
        fi

        sleep "$interval"
    done
}

# 判断某个 pid 是否确实是我们的守护进程。
# 只靠 kill -0 不够：Android 重启后 pid 会被复用，旧 pid 文件可能恰好
# 命中一个无关进程，导致 ensure 误判“已在运行”而永不启动。
# 这里额外校验 /proc/<pid>/cmdline 是否包含本模块路径。
low_batt_pid_alive() {
    local p=$1
    is_num "$p" && [ "$p" -gt 1 ] || return 1
    kill -0 "$p" 2>/dev/null || return 1
    # cmdline 里应能看到本模块的 service.sh 路径；读不到时退回信任 kill -0
    # 用 grep -F 做字面匹配，避免路径中的特殊字符被当成正则
    if [ -r "/proc/$p/cmdline" ]; then
        if tr '\0' ' ' < "/proc/$p/cmdline" 2>/dev/null | grep -qF "$MODDIR"; then
            return 0
        fi
        return 1
    fi
    return 0
}

# 确保伪装守护在运行；服务退出时由 low_batt_hold_stop 兜底 reset
low_batt_hold_ensure() {
    local pidfile="$LOGDIR/.low_batt.pid" opid=""
    [ -r "$pidfile" ] && read -r opid < "$pidfile" 2>/dev/null
    if low_batt_pid_alive "$opid"; then
        return 0
    fi
    # 残留或失效的 pid 文件，先清掉再启动
    rm -f "$pidfile" 2>/dev/null
    low_batt_hold_loop >> "$LOGDIR/low_batt.log" 2>&1 &
    echo $! > "$pidfile" 2>/dev/null
    echo "[$(log_ts)] low_batt_hold spawned pid=$(cat "$pidfile" 2>/dev/null)" >> "$LOG"
    return 0
}

low_batt_hold_stop() {
    local pidfile="$LOGDIR/.low_batt.pid" opid=""
    [ -r "$pidfile" ] && read -r opid < "$pidfile" 2>/dev/null
    # 只在确认是本模块守护进程时才 kill，避免误杀复用同一 pid 的无关进程
    if low_batt_pid_alive "$opid"; then
        kill "$opid" 2>/dev/null
        sleep 1
        kill -9 "$opid" 2>/dev/null
    fi
    rm -f "$pidfile" 2>/dev/null
    # 无条件恢复真实电量，避免残留伪装
    dumpsys battery reset >/dev/null 2>&1 || true
    return 0
}

service_lock_acquire() {    local opid="" try=0 w=0
    if service_other_instance_running; then
        return 1
    fi
    while [ $try -lt 3 ]; do
        if mkdir "$SVC_LOCKD" 2>/dev/null; then
            printf '%s\n' "$$" > "$SVC_LOCKD/pid" 2>/dev/null
            sleep 0.2 2>/dev/null || true
            read_val "$SVC_LOCKD/pid"
            if [ "$_rv" = "$$" ] && ! service_other_instance_running; then
                return 0
            fi
            [ "$_rv" = "$$" ] && rm -rf "$SVC_LOCKD" 2>/dev/null
            return 1
        fi
        opid=""
        w=0
        while [ $w -lt 4 ]; do
            read_val "$SVC_LOCKD/pid"
            opid=$_rv
            [ -n "$opid" ] && break
            sleep 0.2 2>/dev/null || sleep 1
            w=$((w + 1))
        done
        if is_num "$opid" && [ "${#opid}" -le 9 ] && [ "$opid" -gt 1 ] && kill -0 "$opid" 2>/dev/null; then
            if [ -r "/proc/$opid/cmdline" ]; then
                case "$(tr '\0' ' ' < "/proc/$opid/cmdline" 2>/dev/null)" in
                    *service.sh*) return 1 ;;
                esac
            else
                return 1
            fi
        fi
        mv "$SVC_LOCKD" "$SVC_LOCKD.stale.$$" 2>/dev/null && rm -rf "$SVC_LOCKD.stale.$$" 2>/dev/null
        try=$((try + 1))
    done
    return 1
}

service_lock_release() {
    local opid=""
    read_val "$SVC_LOCKD/pid"
    opid=$_rv
    [ "$opid" = "$$" ] && rm -rf "$SVC_LOCKD" 2>/dev/null
}

if ! service_lock_acquire; then
    echo "[$(log_ts)] service already running (lock held), exit" >> "$LOG"
    exit 0
fi

trap 'low_batt_hold_stop; service_lock_release' EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 129' HUP

# 日志轮转：保留 3 份（menghua_ace5pro.log + .1 + .2），清理历史遗留 .prev；CSV 不自动删除（由 WebUI 管理）
LOG_MAX_BYTES=524288
rotate_log() {
    local idx prev
    rm -f "$LOG.prev" 2>/dev/null
    if [ -f "$LOG" ]; then
        idx=$KEEP_LOG
        while [ $idx -ge 2 ]; do
            prev=$((idx - 1))
            [ -f "$LOG.$prev" ] && mv -f "$LOG.$prev" "$LOG.$idx"
            idx=$((idx - 1))
        done
        mv -f "$LOG" "$LOG.1"
    fi
}
rotate_log_if_large() {
    local sz=0
    [ -f "$LOG" ] || return 0
    sz=$(wc -c < "$LOG" 2>/dev/null)
    trim_str "$sz"; sz=$_ts
    if is_num "$sz" && [ "$sz" -ge "$LOG_MAX_BYTES" ]; then
        rotate_log
        echo "[$(log_ts)] log rotated (size=${sz}B >= ${LOG_MAX_BYTES}B, keep 3 copies)" >> "$LOG"
    fi
}
rotate_log

_model=$(getprop ro.product.model 2>/dev/null)
_device=$(getprop ro.product.device 2>/dev/null)
echo "[$(log_ts)] service start pid=$$ MODDIR=$MODDIR model=${_model:-NA} device=${_device:-NA}" >> "$LOG"

apply_protocol_modes() {
    conf_parse_file "$MODDIR/menghua_ace5pro.conf"
    if ! enforce_protocol_safety; then
        echo "[$(log_ts)] ALL_PROTOCOLS_DISABLED fail-closed -> PPS_ENABLE=1" >> "$LOG"
    fi
    sync_protocol_disables "$UFCS_ENABLE" "$VOOC_ENABLE" "$PPS_ENABLE"
    sync_plc_force_buck "$BYPASS_FORCE_BUCK" || true
    sync_shutdown_voltage "$SHUTDOWN_ENABLE" "$SHUTDOWN_VOLTAGE" || true
}

service_sync_lifecycle() {
    local force_clear=${1:-0} _bt=""
    conf_parse_file "$MODDIR/menghua_ace5pro.conf"
    read_batt_temp && _bt=$_batt_temp
    if ht_hold_is_active "$_bt" "$ENGAGE_MAX_TEMP" "$ENGAGE_RESUME_TEMP"; then
        if is_int "$_bt" && [ "$_bt" -ge "$ENGAGE_MAX_TEMP" ]; then
            if ! ht_hold_exists; then
                echo "[$(log_ts)] HIGH_TEMP_HOLD_SERVICE temp=$_bt >= $ENGAGE_MAX_TEMP -> stock" >> "$LOG"
            fi
            ht_hold_set
        fi
        service_clear_hooks
        plc_force_buck_clear || true
        clear_all_forces
        return 1
    fi
    if ht_hold_exists; then
        ht_hold_clear
        echo "[$(log_ts)] HIGH_TEMP_RESUME_SERVICE temp=${_bt:-NA} <= $ENGAGE_RESUME_TEMP" >> "$LOG"
    fi
    [ "$force_clear" = "1" ] && clear_all_forces
    apply_protocol_modes
    return 0
}

is_failsafe_latched() {
    local fa="" fv=""
    read_val "$VOT/CHG_DISABLE/force_active"; fa=$_rv
    read_val "$VOT/CHG_DISABLE/force_val"; fv=$_rv
    [ "$fa" = "1" ] && [ "$fv" = "1" ]
}

service_clean_stale_menghua_ace5pro_lock() {
    local cpid=""
    if command -v find_module_pids >/dev/null 2>&1; then
        find_module_pids "$MODDIR"
        if [ -n "$ZW_PID" ] && [ "$ZW_PID" != "0" ] && kill -0 "$ZW_PID" 2>/dev/null; then
            return 0
        fi
    fi
    read_val "$LOGDIR/.menghua_ace5pro.lock/pid"
    cpid=$_rv
    if is_num "$cpid" && [ "$cpid" -gt 1 ] && kill -0 "$cpid" 2>/dev/null; then
        if [ -r "/proc/$cpid/cmdline" ]; then
            case "$(tr '\0' ' ' < "/proc/$cpid/cmdline" 2>/dev/null)" in
                *menghua_ace5pro_power_policy.sh*) return 0 ;;
            esac
        else
            return 0
        fi
    fi
    rm -rf "$LOGDIR/.menghua_ace5pro.lock" 2>/dev/null
}

# 等待开机完成；仅开机早期（uptime < 60s）等待驱动稳定，手动重启秒起
i=0
while [ $i -lt 120 ]; do
    [ "$(getprop sys.boot_completed)" = "1" ] && break
    sleep 2
    i=$((i + 1))
done

_up=""
if [ -r /proc/uptime ]; then
    read -r _up _ < /proc/uptime 2>/dev/null
    _up=${_up%%.*}
fi
if is_num "$_up" && [ "${#_up}" -le 9 ] && [ "$_up" -lt 60 ]; then
    _w=0
    while [ $_w -lt 25 ]; do
        [ -d "$VOT/UFCS_CURR" ] && [ -r /sys/class/power_supply/usb/online ] && break
        sleep 1
        _w=$((_w + 1))
    done
    sleep 5
else
    _w=0
    while [ $_w -lt 10 ]; do
        [ -d "$VOT/UFCS_CURR" ] && break
        sleep 1
        _w=$((_w + 1))
    done
fi

# 触控优化与充电控制解耦：开机完成后拉起一次，之后主循环负责保活
touch_loop_ensure

# ZRAM 接管：开机完成后按配置应用一次；失败只记日志，不影响充电服务
zram_boot_apply

# 2% 防超级省电守护：常驻后台，内部按开关状态自行启停伪装
low_batt_hold_ensure

# 内置 menghua_ace5pro_power_policy.ko 源自一加13 ColorOS16 6.6.118-4k 构建，已在一加 Ace 5 Pro
# 6.6.118 系列内核（含 17.0.0.101）实测可加载，四类钩子均可用。
# 闸门放宽为 6.6.118*：加载成功后再用 puc_stat 的 kprobe_ok/poisoned 判定钩子是否真正可用；
# 任何不符或加载失败都自动降级纯用户态（PPS<=4480；UFCS<=4500；温控<=43.0°C）。
KO_KVER_GLOB="6.6.118*"
if menghua_ace5pro_loaded; then
    echo "[$(log_ts)] menghua_ace5pro already loaded" >> "$LOG"
else
    _kver=$(uname -r 2>/dev/null)
    case "$_kver" in
        $KO_KVER_GLOB)
            insmod "$MODDIR/bin/menghua_ace5pro_power_policy.ko" >> "$LOG" 2>&1
            _insmod_rc=$?
            echo "[$(log_ts)] insmod cvchg rc=$_insmod_rc kver=$_kver" >> "$LOG"
            ;;
        *)
            echo "[$(log_ts)] KO_SKIP: kernel='${_kver:-NA}' not in '$KO_KVER_GLOB' -> userspace-only mode (hooks off, PPS<=4480, thermal<=43.0C)" >> "$LOG"
            ;;
    esac
    if ! menghua_ace5pro_loaded; then
        echo "[$(log_ts)] KO_UNAVAILABLE: running userspace-only fallback (no hooks; PPS<=4480; UFCS<=4500; thermal<=43.0C)" >> "$LOG"
    fi
fi
if menghua_ace5pro_loaded; then
    if ko_hooks_usable; then
        echo "[$(log_ts)] KO_HOOKS_OK: puc_stat kprobe registered, full/ladder hooks available" >> "$LOG"
    else
        read_val "$PKR110_PARAM_DIR/puc_stat"; _ps_bad=$_rv
        echo "[$(log_ts)] KO_HOOKS_DEGRADED: puc_stat='${_ps_bad:-NA}' kprobe_ok=0/poisoned -> userspace-only fallback (hooks off, PPS<=4480, thermal<=43.0C)" >> "$LOG"
    fi
fi

# 启动阶段确保内核钩子归零（待 menghua_ace5pro_power_policy.sh 真正 ENGAGE 时再按配置开启）
service_clear_hooks

conf_parse_file "$MODDIR/menghua_ace5pro.conf"
_boot_bt=""
read_batt_temp && _boot_bt=$_batt_temp
if ht_hold_is_active "$_boot_bt" "$ENGAGE_MAX_TEMP" "$ENGAGE_RESUME_TEMP"; then
    ht_hold_set
    plc_force_buck_clear || true
    clear_all_forces
    echo "[$(log_ts)] HIGH_TEMP_BOOT_HOLD temp=${_boot_bt:-NA} max=$ENGAGE_MAX_TEMP resume=$ENGAGE_RESUME_TEMP" >> "$LOG"
else
    ht_hold_clear
    if ko_hooks_usable; then
        read_val "$PKR110_PARAM_DIR/puc_stat"; _ps=$_rv
        read_val "$PKR110_PARAM_DIR/warm_stat"; _ws=$_rv
        read_val "$PKR110_PARAM_DIR/pdo_stat"; _pds=$_rv
        echo "[$(log_ts)] hooks ready: puc_stat=$_ps warm_stat=${_ws:-NA} pdo_stat=${_pds:-NA}" >> "$LOG"
    else
        echo "[$(log_ts)] hooks unavailable: ko not loaded or puc_stat kprobe_ok=0/poisoned -> userspace-only" >> "$LOG"
    fi
    if ! menghua_ace5pro_is_running; then
        clear_all_forces
        apply_protocol_modes
        echo "[$(log_ts)] pre-wait protocol mode applied (UFCS_ENABLE=$UFCS_ENABLE VOOC_ENABLE=$VOOC_ENABLE PPS_ENABLE=$PPS_ENABLE PPS_55W_ENABLE=$PPS_55W_ENABLE)" >> "$LOG"
    fi
fi

export MODDIR
export LOG_DIR="$LOGDIR"
export CONF="$MODDIR/menghua_ace5pro.conf"
while true; do
    touch_loop_ensure
    low_batt_hold_ensure
    if menghua_ace5pro_is_running; then
        echo "[$(log_ts)] menghua_ace5pro already running -> skip wait & pre-start clear" >> "$LOG"
        sleep 60
        continue
    fi
    service_sync_lifecycle 0 || true
    read_val /sys/class/power_supply/usb/online
    if [ "$_rv" = "1" ]; then
        # 已经插着电（比如重启服务时）：直接进入控制，不要再等插入边沿，
        # 否则必须拔插一次才会拉起控制器
        echo "[$(log_ts)] usb 已在线，跳过 menghua_ace5pro_charger_wait" >> "$LOG"
    elif [ -x "$MODDIR/bin/menghua_ace5pro_charger_wait" ]; then
        "$MODDIR/bin/menghua_ace5pro_charger_wait"
        rc=$?
        if [ $rc -ne 0 ]; then
            echo "[$(log_ts)] menghua_ace5pro_charger_wait rc=$rc, fallback 30s" >> "$LOG"
            sleep 30
            continue
        fi
    else
        echo "[$(log_ts)] 缺 menghua_ace5pro_charger_wait，回退 30s 轮询" >> "$LOG"
        while true; do
            read_val /sys/class/power_supply/usb/online
            [ "$_rv" = "1" ] && break
            sleep 30
        done
    fi
    sleep 3
    if menghua_ace5pro_is_running; then
        echo "[$(log_ts)] menghua_ace5pro already running -> skip pre-start clear & launch" >> "$LOG"
        sleep 60
        continue
    fi
    if service_sync_lifecycle 1; then
        echo "[$(log_ts)] pre-start clear forces + protocol mode (UFCS_ENABLE=$UFCS_ENABLE VOOC_ENABLE=$VOOC_ENABLE PPS_ENABLE=$PPS_ENABLE PPS_55W_ENABLE=$PPS_55W_ENABLE)" >> "$LOG"
    else
        echo "[$(log_ts)] pre-start high-temp hold -> keep stock (forces released)" >> "$LOG"
    fi
    echo "[$(log_ts)] charger online -> start menghua_ace5pro" >> "$LOG"
    sh "$MODDIR/bin/menghua_ace5pro_power_policy.sh" >> "$LOG" 2>&1
    rc=$?
    if [ "$rc" -eq 42 ] || menghua_ace5pro_is_running; then
        echo "[$(log_ts)] menghua_ace5pro already running (rc=$rc) -> skip post-exit cleanup" >> "$LOG"
        sleep 60
        continue
    fi
    service_clear_hooks
    rm -f "$LOGDIR/.thermal"* "$LOGDIR/.state"* 2>/dev/null
    echo "[$(log_ts)] menghua_ace5pro exited rc=$rc" >> "$LOG"

    # 若 menghua_ace5pro_power_policy.sh 在 FAILSAFE 锁存（CHG_DISABLE=1）且 USB 仍在线时异常退出，
    # 绝不误放 CHG_DISABLE，等待拔线或人工解除后再释放全部节点
    read_val /sys/class/power_supply/usb/online
    if [ "$_rv" = "1" ] && is_failsafe_latched; then
        service_clean_stale_menghua_ace5pro_lock
        rm -f "$LOGDIR/.thermal"* "$LOGDIR/.state"* 2>/dev/null
        service_clear_hooks
        clear_all_forces keep_chg_disable
        echo "[$(log_ts)] FAILSAFE_LATCH_PRESERVED rc=$rc -> keep CHG_DISABLE=1 until unplug" >> "$LOG"
        while true; do
            read_val /sys/class/power_supply/usb/online
            [ "$_rv" != "1" ] && break
            is_failsafe_latched || break
            sleep 5
        done
        echo "[$(log_ts)] FAILSAFE_LATCH_ENDED -> release forces" >> "$LOG"
        service_sync_lifecycle 1 || true
        rotate_log_if_large
        continue
    fi

    service_sync_lifecycle 1 || true
    rotate_log_if_large
    read_val /sys/class/power_supply/usb/online
    [ "$_rv" = "1" ] && sleep 60
done
