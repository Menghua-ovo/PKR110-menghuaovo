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
    # 按应用切换：关闭时沿用原来的全局固定档；开启后按规则表匹配前台应用。
    # TOUCH_RATE_GLOBAL 未设置时回落到 TOUCH_RATE，保证旧配置行为不变。
    TOUCH_AUTO_SWITCH=0
    TOUCH_RATE_GLOBAL=""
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
            TOUCH_AUTO_SWITCH)
                case "$v" in 0|1) TOUCH_AUTO_SWITCH=$v ;; esac
                ;;
            TOUCH_RATE_GLOBAL)
                case "$v" in ''|*[!0-9]*) ;; *) TOUCH_RATE_GLOBAL=$v ;; esac
                ;;
        esac
    done < "$CONF"
    case "$TOUCH_RATE" in ''|*[!0-9]*) TOUCH_RATE=360 ;; esac
    [ "$TOUCH_RATE" -lt 60 ] && TOUCH_RATE=360
    [ "$TOUCH_RATE" -gt 1000 ] && TOUCH_RATE=360

    [ -z "$TOUCH_RATE_GLOBAL" ] && TOUCH_RATE_GLOBAL=$TOUCH_RATE
    case "$TOUCH_RATE_GLOBAL" in ''|*[!0-9]*) TOUCH_RATE_GLOBAL=$TOUCH_RATE ;; esac
    [ "$TOUCH_RATE_GLOBAL" -lt 60 ] && TOUCH_RATE_GLOBAL=$TOUCH_RATE
    [ "$TOUCH_RATE_GLOBAL" -gt 1000 ] && TOUCH_RATE_GLOBAL=$TOUCH_RATE
    return 0
}

# ---------------------------------------------------------------- 前台应用
# 参照 FIOIU8/ColorOSTouch（MIT）的思路：按前台应用切换采样率档位。
# 本项目只做"读前台 + 查规则表"，不自建事件监听进程，每拍查询一次
# dumpsys activity，代价可接受（2s 一次）。息屏时回全局档并跳过查询。
FG_FILE="$LOGDIR/.touch_fg"
RULES_FILE="$MODDIR/touch_rules.conf"

fg_pkg() {
    _fg=""
    # 优先读缓存（由 touch_app_watch 侧写入），避免每拍 fork dumpsys
    if [ -f "$FG_FILE" ]; then
        read -r _fg < "$FG_FILE" 2>/dev/null
    fi
    [ -n "$_fg" ] || return 1
    return 0
}

# 真正查一次前台并写入缓存；返回 0 成功
# 实测本机 ColorOS 17 输出形如：
#   ResumedActivity: ActivityRecord{130284030 u0 com.xxx.yyy/.ui.MainActivity t43250}
# 用 awk 取第 3 个字段再切掉 "/"，比 sed 正则更稳（ActivityRecord 内部字段数固定）。
fg_pkg_query() {
    local p
    p=$(dumpsys activity activities 2>/dev/null \
        | grep -m1 -E 'ResumedActivity' 2>/dev/null \
        | awk '{for(i=1;i<=NF;i++){ if ($i ~ /^[A-Za-z0-9_.]+\/[A-Za-z0-9_.$]+$/){ sub(/\/.*/,"",$i); print $i; exit } }}')
    [ -n "$p" ] || return 1
    case "$p" in
        android|com.android.systemui|com.android.launcher*) 
            # 桌面/系统界面不算具体应用，回全局档
            return 1 ;;
    esac
    printf '%s\n' "$p" > "$FG_FILE.tmp.$$" 2>/dev/null \
        && mv -f "$FG_FILE.tmp.$$" "$FG_FILE" 2>/dev/null
    _fg=$p
    return 0
}

# 按规则表取该应用的档位；未命中返回 1
rule_rate_for() {
    local pkg=$1 rate="" k v exact=0
    [ -f "$RULES_FILE" ] || return 1
    while IFS='=' read -r k v || [ -n "$k" ]; do
        k=${k%%#*}; v=${v%%#*}
        k=${k#"${k%%[![:space:]]*}"}; k=${k%"${k##*[![:space:]]}"}
        v=${v#"${v%%[![:space:]]*}"}; v=${v%"${v##*[![:space:]]}"}
        [ -n "$k" ] || continue
        case "$k" in '*') ;; *) k=${k%.apk} ;; esac
        if [ "$k" = "$pkg" ]; then
            case "$v" in ''|*[!0-9]*) return 1 ;; esac
            rate=$v; exact=1
            break
        fi
    done < "$RULES_FILE"
    if [ "$exact" = "1" ] && [ -n "$rate" ]; then
        [ "$rate" -lt 60 ] && rate=60
        [ "$rate" -gt 1000 ] && rate=1000
        _rule_rate=$rate
        return 0
    fi
    return 1
}

# 决定本拍该用哪个档位；结果写全局 _eff_rate
# auto 关闭        -> TOUCH_RATE（原行为）
# auto 开 + 命中规则 -> 规则档
# auto 开 + 未命中   -> TOUCH_RATE_GLOBAL
eff_touch_rate() {
    _eff_rate=$TOUCH_RATE
    [ "$TOUCH_AUTO_SWITCH" = "1" ] || return 0
    _eff_rate=$TOUCH_RATE_GLOBAL

    # 息屏：回全局档，不做前台查询
    # 本机（PKR110 / ColorOS 17）没有 /sys/class/graphics/fb0/blank，
    # 实测可用判据是 panel0-backlight/brightness：息屏时读到 0。
    if [ -r /sys/class/backlight/panel0-backlight/brightness ]; then
        read -r _bl < /sys/class/backlight/panel0-backlight/brightness 2>/dev/null
        case "$_bl" in
            ''|*[!0-9]*) : ;;
            0) return 0 ;;
        esac
    fi

    # 缓存超过 6 秒就刷新（应用切换通常在 1s 内被发现）
    local now mt=0
    now=$(date +%s 2>/dev/null)
    [ -f "$FG_FILE" ] && mt=$(stat -c %Y "$FG_FILE" 2>/dev/null)
    case "$now$mt" in ''|*[!0-9]*) now=0; mt=0 ;; esac
    if [ "$now" -gt 0 ] && [ $(( now - mt )) -gt 6 ]; then
        fg_pkg_query >/dev/null 2>&1 || true
    fi

    if fg_pkg && rule_rate_for "$_fg"; then
        _eff_rate=$_rule_rate
    fi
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
    eff_touch_rate
    if [ "$TOUCH_ENABLE" = "1" ]; then
        if apply_rate "$TOUCH_BIN" "$_eff_rate"; then
            write_state 1 1 "$_eff_rate" 1 "applied"
        else
            write_state 1 1 "$_eff_rate" 0 "apply_error"
            log_t "apply warning: some registers failed rate=$_eff_rate"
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
        eff_touch_rate
        apply_rate "$TOUCH_BIN" "$_eff_rate"
        rc=$?
        if [ "$rc" = "0" ]; then
            SIG="1|1|$_eff_rate|1|applied"
        else
            SIG="1|1|$_eff_rate|0|apply_error"
        fi
        if [ "$SIG" != "$LAST_SIG" ]; then
            if [ "$rc" = "0" ]; then
                if [ "$TOUCH_AUTO_SWITCH" = "1" ] && [ "$_eff_rate" != "$TOUCH_RATE_GLOBAL" ]; then
                    log_t "apply rate=${_eff_rate}Hz (auto, fg=${_fg:-?})"
                else
                    log_t "apply rate=${_eff_rate}Hz"
                fi
            else
                log_t "apply warning rate=${_eff_rate}Hz (some registers failed)"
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
