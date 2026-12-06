# DTBO

本目录只放 55W PPS 的 DTBO 补丁工具与说明，不包含任何分区镜像。

完整的 55W 说明、AVB 风险与恢复命令见仓库根目录 `README.md` 的
「55W DTBO 前置条件、AVB 与恢复」一节。

## 生成

```bash
node tools/build_final_dtbo.mjs dtbo_a_full.img dtbo_a_final_data.img
node tools/build_final_dtbo.mjs dtbo_b_full.img dtbo_b_final_data.img
```

补丁只做属性值原地替换，保持 FDT 结构、条目顺序和容器大小不变。生成后必须用
设备端 `obk` 以自定义 AVB key 重签：

```bash
obk --root /data/local/tmp/obkroot \
    --profiles /data/local/tmp/obk_profiles \
    avb sign --in dtbo_a_final_data.img --out dtbo_a_final_signed.img \
    --partition-size 25165824
```

## 刷入与恢复

```bash
adb reboot bootloader
fastboot flash dtbo_a dtbo_a_final_signed.img
fastboot reboot
```

恢复原厂：

```bash
fastboot flash dtbo_a dtbo_a_stock_signed.img
```

> 仅适用于一加 Ace 5 Pro（PKR110）对应固件。刷写前务必备份原机 dtbo，并确认
> Bootloader 已解锁。OTA 前请先恢复原厂 DTBO。
