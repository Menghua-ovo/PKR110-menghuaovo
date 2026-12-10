# DTBO

本目录只放 5A PPS 与屏幕 OC 的 dtbo 补丁工具与说明，不包含任何分区镜像。

完整的 dtbo 说明、AVB 风险与恢复命令见仓库根目录 `README.md` 的
「dtbo 前置条件、AVB 与恢复」一节。

## 需要禁用 AVB 吗？

**不需要全局禁用 AVB。** 在当前 PKR110 固件和本目录提供的已重签镜像下，未执行
`--disable-verity` / `--disable-verification`，也未刷空 `vbmeta`：

- Bootloader 已解锁，允许刷入自定义签名镜像。
- DTBO 已用设备端 `obk` 以自定义 AVB key 重签，镜像自身 AVB footer/hash 自洽。
- 当前固件顶层 `vbmeta_a` 不包含 DTBO hash，不会触发 vbmeta 链校验失败。
- A 槽镜像已实机刷入并正常开机，`dmesg` 已确认 5A 参数生效。

仅适用于 `PKR110_17.0.0.101(CN01)`。其他固件请先确认顶层 `vbmeta` 是否包含
DTBO hash；Bootloader 必须保持解锁，OTA 前恢复原厂 DTBO，B 槽需按相同流程重签。
**不建议把“禁用 AVB”作为常规方案。**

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
