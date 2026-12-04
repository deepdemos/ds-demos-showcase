# 档案卡匣模型

`assets/archive-cassette.glb` 原样复制自
[ShenGE0v0/RhineLabUI_Deepdemos 的固定版本](https://github.com/ShenGE0v0/RhineLabUI_Deepdemos/blob/8bd2eb33fed70face7755205f0ae2d56b1fbb5d3/public/assets/archive-cassette.glb)。

原作者为 LBEILC，采用 MIT 许可，完整许可见
[archive/LICENSE](../../src/components/ui/archive/LICENSE)。
导入文件 Git blob 为 `4345fc6a54e7acb35046621a1f9618fce2a06934`，大小为 1,154,284 字节。

单卡加载器保留模型几何和材质，在运行时把整体缩放到演示卡片的范围，并清除共享纸面材质的烘焙文字贴图，由 DOM 显示当前档案正文。模型前方 `REF_card` 的几何边界用于阅读层四角投影。模型请求失败时展示正文，离开场景后释放加载所得的几何、材质和贴图。
