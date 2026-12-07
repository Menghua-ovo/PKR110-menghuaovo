#!/system/bin/sh
# Boot-early stale state cleanup:
# - Cold boot resets kernel votables automatically, while soft reboot or pre-service boot
#   may leave votable forces or stale disk lock/runtime state files behind.
# - Clears active + handover votables (if ready), restores mmi_charging_enable=1,
#   and removes stale disk lock/state files before service.sh starts.
case "$0" in
    */*) _pdir=${0%/*} ;;
    *)   _pdir=. ;;
esac
MODDIR=$(cd "$_pdir" 2>/dev/null && pwd)
[ -n "$MODDIR" ] || MODDIR=/data/adb/modules/menghua_ace5pro

if [ -f "$MODDIR/lib/menghua_ace5pro_common.sh" ]; then
    . "$MODDIR/lib/menghua_ace5pro_common.sh"
    # 先清理软重启/异常重启残留的旧实例，避免下方清锁后与残留 service.sh 并发双开
    command -v kill_module_procs >/dev/null 2>&1 && kill_module_procs all "$MODDIR"
    clear_all_forces
    command -v plc_force_buck_clear >/dev/null 2>&1 && plc_force_buck_clear
    command -v clear_kernel_hooks >/dev/null 2>&1 && clear_kernel_hooks
    command -v shell_temp_inject_clear >/dev/null 2>&1 && shell_temp_inject_clear
    ht_hold_clear
else
    VOT_NODES="UFCS_CURR PPS_CURR COOL_DOWN FV_MAX GAUGE_UPDATE UFCS_DISABLE VOOC_DISABLE PPS_DISABLE CHG_DISABLE"
    STOCK_HANDOVER_NODES="VOOC_CURR WIRED_FCC WIRED_ICL PLC_FORCE_BUCK"
    for v in $VOT_NODES $STOCK_HANDOVER_NODES; do
        if [ -e "/proc/oplus-votable/$v/force_val" ] || [ -e "/proc/oplus-votable/$v/force_active" ]; then
            chmod 0644 /proc/oplus-votable/$v/force_active /proc/oplus-votable/$v/force_val 2>/dev/null
            echo 0 > /proc/oplus-votable/$v/force_active 2>/dev/null
            echo 0 > /proc/oplus-votable/$v/force_val 2>/dev/null
            chmod 0444 /proc/oplus-votable/$v/force_active /proc/oplus-votable/$v/force_val 2>/dev/null
        fi
    done
    for p in /sys/module/cvchg/parameters/full_hook /sys/module/cvchg/parameters/ladder_hook /sys/module/cvchg/parameters/warm_hook /sys/module/cvchg/parameters/pdo_hook; do
        [ -e "$p" ] && echo 0 > "$p" 2>/dev/null
    done
    MMI=/sys/devices/virtual/oplus_chg/battery/mmi_charging_enable
    if [ -e "$MMI" ]; then
        chmod 0644 "$MMI" 2>/dev/null
        echo 1 > "$MMI" 2>/dev/null
    fi
    : "${HT_HOLD_FILE:=$MODDIR/logs/.ht_hold}"
    rm -f "$HT_HOLD_FILE" "$MODDIR/logs/.ht_hold" 2>/dev/null
fi

rm -rf "$MODDIR/logs/.menghua_ace5pro.lock" \
       "$MODDIR/logs/.service.lock" \
       "$MODDIR/logs/.conf.lock" \
       "$MODDIR/logs"/.*.lock.stale.* 2>/dev/null
rm -f "$MODDIR/logs/.thermal" \
      "$MODDIR/logs/.state" \
      "$MODDIR/logs/.touch_state" \
      "$MODDIR/logs/.shell_inject" \
      "$MODDIR/logs/.thermal.tmp."* \
      "$MODDIR/logs/.state.tmp."* 2>/dev/null

# ---- 触控配置 overlay：把模块内 4 个 XML 覆盖到 /odm/firmware/tp/24811 ----
# TOUCH_ENABLE=0 时跳过挂载；挂载结果写入 logs/touch-mount.log。
touch_cfg_enabled() {
    local k v en=1
    [ -f "$MODDIR/menghua_ace5pro.conf" ] || return 0
    while IFS='=' read -r k v || [ -n "$k" ]; do
        k=${k%%#*}
        v=${v%%#*}
        k=${k#"${k%%[![:space:]]*}"}
        k=${k%"${k##*[![:space:]]}"}
        v=${v#"${v%%[![:space:]]*}"}
        v=${v%"${v##*[![:space:]]}"}
        [ "$k" = "TOUCH_ENABLE" ] && en=$v
    done < "$MODDIR/menghua_ace5pro.conf"
    [ "$en" = "0" ] && return 1
    return 0
}

touch_log() {
    local log="$MODDIR/logs/touch-mount.log" sz=0
    mkdir -p "$MODDIR/logs" 2>/dev/null
    [ -f "$log" ] && sz=$(wc -c < "$log" 2>/dev/null)
    case "$sz" in ''|*[!0-9]*) sz=0 ;; esac
    [ "$sz" -ge 65536 ] && mv -f "$log" "$log.1" 2>/dev/null
    echo "[$(date '+%F %T')] $*" >> "$log" 2>/dev/null
}

setup_touch_overlay() {
    local src="$MODDIR/touch/odm/firmware/tp/24811"
    local dst="/odm/firmware/tp/24811"
    local f bn ok=0 fail=0 i=0 upper work

    [ -d "$src" ] || return 0
    if ! touch_cfg_enabled; then
        touch_log "TOUCH_ENABLE=0, skip XML overlay"
        return 0
    fi
    while [ "$i" -lt 10 ] && [ ! -d "$dst" ]; do
        sleep 0.5 2>/dev/null || sleep 1
        i=$((i + 1))
    done
    if [ ! -d "$dst" ]; then
        touch_log "target $dst not found, skip XML overlay"
        return 0
    fi

    for f in "$src"/*.xml; do
        [ -f "$f" ] || continue
        bn=${f##*/}
        if [ ! -f "$dst/$bn" ]; then
            fail=$((fail + 1))
            continue
        fi
        if grep -q " $dst/$bn " /proc/mounts 2>/dev/null; then
            ok=$((ok + 1))
            continue
        fi
        chmod --reference="$dst/$bn" "$f" 2>/dev/null || true
        chown --reference="$dst/$bn" "$f" 2>/dev/null || true
        chcon --reference="$dst/$bn" "$f" 2>/dev/null || true
        if mount --bind "$f" "$dst/$bn" 2>/dev/null; then
            ok=$((ok + 1))
        else
            fail=$((fail + 1))
        fi
    done

    # 单文件 bind 全部失败时，退回 overlayfs 整目录挂载
    if [ "$ok" -eq 0 ] && [ "$fail" -gt 0 ]; then
        upper=/data/local/tmp/menghua_ace5pro_touch_upper
        work=/data/local/tmp/menghua_ace5pro_touch_work
        rm -rf "$upper" "$work" 2>/dev/null
        mkdir -p "$upper" "$work" 2>/dev/null
        cp -af "$src"/. "$upper"/ 2>/dev/null
        for f in "$upper"/*.xml; do
            [ -f "$f" ] || continue
            bn=${f##*/}
            [ -f "$dst/$bn" ] && chcon --reference="$dst/$bn" "$f" 2>/dev/null || true
        done
        if mount -t overlay overlay -o "lowerdir=$dst,upperdir=$upper,workdir=$work" "$dst" 2>/dev/null; then
            touch_log "XML overlay fallback ok (overlayfs)"
            return 0
        fi
        touch_log "XML overlay fallback failed"
    fi

    touch_log "XML overlay done: bind ok=$ok fail=$fail"
    return 0
}

setup_touch_overlay
exit 0
