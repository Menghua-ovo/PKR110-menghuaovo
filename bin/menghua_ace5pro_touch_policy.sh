#!/system/bin/sh
# 梦华 Ace 5 Pro 工具箱 触控采样率服务
# 读取 menghua_ace5pro.conf 的 TOUCH_ENABLE / TOUCH_RATE，循环写入 touchHidlTest 寄存器。
# 用法:
#   menghua_ace5pro_touch_policy.sh --loop <service_pid>   常驻循环（service.sh 拉起）
#   menghua_ace5pro_touch_policy.sh --once                 按当前配置立即应用一次
#   menghua_ace5pro_touch_policy.sh --restore              恢复原厂 120Hz / 关闭游戏增强位
case "$0" in
    */*) _tdir=${0%/*} ;;
    *)   _tdir=. ;;
esac
MODDIR=$(cd "$_tdir/.." 2>/dev/null && pwd)
[ -n "$MODDIR" ] || MODDIR=/data/adb/modules/menghua_ace5pro

CONF="$MODDIR/menghua_ace5pro.conf"
LOGDIR="$MODDIR/logs"
STATE="$LOGDIR/.touch_state"
LOG="$LOGDIR/touch.log"
LOG_MAX=65536

mkdir -p "$LOGDIR" 2>/dev/null

log_t() {
    echo "[$(date '+%F %T')] $*" >> "$LOG" 2>/dev/null
}

rotate_log() {
    local sz=0
    [ -f "$LOG" ] || return 0
    sz=$(wc -c < "$LOG" 2>/dev/null)
    case "$sz" in ''|*[!0-9]*) return 0 ;; esac
    if [ "$sz" -ge "$LOG_MAX" ]; then
        mv -f "$LOG" "$LOG.1" 2>/dev/null
    fi
}

# 输出可用 touchHidlTest 的绝对路径；找不到返回 1
find_touch_bin() {
    local p=""
    p=$(command -v touchHidlTest 2>/dev/null)
    if [ -n "$p" ] && [ -x "$p" ]; then
        echo "$p"
        return 0
    fi
    for p in \
        /odm/bin/touchHidlTest \
        /vendor/bin/touchHidlTest \
        /system/bin/touchHidlTest \
        /system_ext/bin/touchHidlTest \
        /odm/bin/hidl/touchHidlTest \
        /vendor/bin/hidl/touchHidlTest
    do
        if [ -x "$p" ]; then
            echo "$p"
            return 0
        fi
    done
    return 1
}

read_touch_conf() {
    TOUCH_ENABLE=1
    TOUCH_RATE=360
    [ -f "$CONF" ] || return 0
    local k v
    while IFS='=' read -r k v || [ -n "$k" ]; do
        k=${k%%#*}
        v=${v%%#*}
        k=${k#"${k%%[![:space:]]*}"}
        k=${k%"${k##*[![:space:]]}"}
        v=${v#"${v%%[![:space:]]*}"}
        v=${v%"${v##*[![:space:]]}"}
        case "$k" in
            TOUCH_ENABLE)
                case "$v" in 0|1) TOUCH_ENABLE=$v ;; esac
                ;;
            TOUCH_RATE)
                case "$v" in ''|*[!0-9]*) ;; *) TOUCH_RATE=$v ;; esac
                ;;
        esac
    done < "$CONF"
    case "$TOUCH_RATE" in ''|*[!0-9]*) TOUCH_RATE=360 ;; esac
    [ "$TOUCH_RATE" -lt 60 ] && TOUCH_RATE=360
    [ "$TOUCH_RATE" -gt 1000 ] && TOUCH_RATE=360
    return 0
}

write_state() {
    local avail=$1 en=$2 rate=$3 applied=$4 note=$5 tmp="$STATE.tmp.$$"
    {
        printf 'available=%s\n' "$avail"
        printf 'enabled=%s\n' "$en"
        printf 'rate=%s\n' "$rate"
        printf 'applied=%s\n' "$applied"
        printf 'note=%s\n' "$note"
        printf 'updated=%s\n' "$(date +%s 2>/dev/null)"
    } > "$tmp" 2>/dev/null && mv -f "$tmp" "$STATE" 2>/dev/null
    rm -f "$tmp" 2>/dev/null
}

apply_rate() {
    local bin=$1 rate=$2 rc=0
    "$bin" -c wo 0 24 0 >/dev/null 2>&1 || rc=1
    "$bin" -c wo 0 25 100 >/dev/null 2>&1 || rc=1
    "$bin" -c wo 0 182 "$rate" >/dev/null 2>&1 || rc=1
    "$bin" -c wo 0 183 1 >/dev/null 2>&1 || rc=1
    "$bin" -c wo 0 184 1 >/dev/null 2>&1 || rc=1
    return $rc
}

restore_rate() {
    local bin=$1
    "$bin" -c wo 0 182 120 >/dev/null 2>&1 || true
    "$bin" -c wo 0 183 0 >/dev/null 2>&1 || true
    "$bin" -c wo 0 184 0 >/dev/null 2>&1 || true
    return 0
}

MODE=${1:---loop}
LOOP_PID=${2:-0}
TOUCH_BIN=""
LAST_SIG=""
LAST_EN=""
LAST_RATE=""
LAST_AVAIL=""

if [ "$MODE" = "--restore" ]; then
    read_touch_conf
    TOUCH_BIN=$(find_touch_bin 2>/dev/null)
    if [ -n "$TOUCH_BIN" ]; then
        restore_rate "$TOUCH_BIN"
        write_state 1 0 "$TOUCH_RATE" 0 "restored"
        log_t "restore: 120Hz / flags off"
    else
        write_state 0 0 "$TOUCH_RATE" 0 "bin_missing"
        log_t "restore skipped: touchHidlTest not found"
    fi
    exit 0
fi

if [ "$MODE" = "--once" ]; then
    read_touch_conf
    TOUCH_BIN=$(find_touch_bin 2>/dev/null)
    if [ -z "$TOUCH_BIN" ]; then
        write_state 0 "$TOUCH_ENABLE" "$TOUCH_RATE" 0 "bin_missing"
        log_t "apply failed: touchHidlTest not found"
        exit 1
    fi
    if [ "$TOUCH_ENABLE" = "1" ]; then
        if apply_rate "$TOUCH_BIN" "$TOUCH_RATE"; then
            write_state 1 1 "$TOUCH_RATE" 1 "applied"
        else
            write_state 1 1 "$TOUCH_RATE" 0 "apply_error"
            log_t "apply warning: some registers failed rate=$TOUCH_RATE"
        fi
    else
        restore_rate "$TOUCH_BIN"
        write_state 1 0 "$TOUCH_RATE" 0 "restored"
    fi
    exit 0
fi

# ---- 常驻循环 ----
log_t "touch loop start pid=$$ parent=$LOOP_PID"
while :; do
    if [ "$LOOP_PID" -gt 1 ] 2>/dev/null && ! kill -0 "$LOOP_PID" 2>/dev/null; then
        log_t "touch loop exit: parent $LOOP_PID gone"
        exit 0
    fi

    read_touch_conf

    if [ -z "$TOUCH_BIN" ] || [ ! -x "$TOUCH_BIN" ]; then
        TOUCH_BIN=$(find_touch_bin 2>/dev/null)
    fi

    if [ -z "$TOUCH_BIN" ]; then
        if [ "$LAST_AVAIL" != "0" ]; then
            log_t "touchHidlTest not found; waiting"
            LAST_AVAIL=0
        fi
        write_state 0 "$TOUCH_ENABLE" "$TOUCH_RATE" 0 "bin_missing"
        sleep 2
        continue
    fi
    LAST_AVAIL=1

    if [ "$TOUCH_ENABLE" = "1" ]; then
        apply_rate "$TOUCH_BIN" "$TOUCH_RATE"
        rc=$?
        if [ "$rc" = "0" ]; then
            SIG="1|1|$TOUCH_RATE|1|applied"
        else
            SIG="1|1|$TOUCH_RATE|0|apply_error"
        fi
        if [ "$SIG" != "$LAST_SIG" ]; then
            if [ "$rc" = "0" ]; then
                log_t "apply rate=${TOUCH_RATE}Hz"
            else
                log_t "apply warning rate=${TOUCH_RATE}Hz (some registers failed)"
            fi
        fi
    else
        if [ "$LAST_EN" != "0" ]; then
            restore_rate "$TOUCH_BIN"
            log_t "disabled; restore 120Hz"
        fi
        SIG="1|0|$TOUCH_RATE|0|restored"
    fi

    if [ "$SIG" != "$LAST_SIG" ]; then
        write_state 1 "$TOUCH_ENABLE" "$TOUCH_RATE" \
            "$(echo "$SIG" | awk -F'|' '{print $4}')" \
            "$(echo "$SIG" | awk -F'|' '{print $5}')"
        LAST_SIG=$SIG
    fi
    LAST_EN=$TOUCH_ENABLE
    LAST_RATE=$TOUCH_RATE

    rotate_log
    sleep 2
done
