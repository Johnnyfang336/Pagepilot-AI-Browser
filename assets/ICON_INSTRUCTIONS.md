# Logo 图标处理说明

## 重要提示

您需要将提供的 Logo 图片处理为应用图标。根据您之前的描述：
- 使用图片中间圆形的部分
- 去除四周的黑色背景
- 浏览器名称：JOHNNY AI

## 需要创建的文件

请在 `assets/` 目录下创建以下两个文件：

### 1. icon.png
- **尺寸**：256x256 像素
- **格式**：PNG
- **背景**：透明（去除黑色背景）
- **内容**：圆形 Logo（只保留中间圆形部分）

### 2. icon.ico
- **格式**：ICO（Windows 图标格式）
- **包含尺寸**：16x16, 32x32, 48x48, 256x256
- **背景**：透明

## 处理步骤

### 方法一：使用在线工具（推荐）

1. **提取圆形部分**：
   - 使用图片编辑软件（如 Photoshop、GIMP、或在线工具）
   - 裁剪出中间的圆形部分
   - 去除黑色背景，保存为透明 PNG

2. **生成 ICO 文件**：
   - 访问：https://www.icoconverter.com/
   - 上传处理好的 PNG 文件
   - 选择生成包含多尺寸的 ICO 文件
   - 下载并保存为 `assets/icon.ico`

### 方法二：使用 ImageMagick（命令行）

如果您安装了 ImageMagick：

```bash
# 生成 PNG（假设原图是 logo.png）
magick convert logo.png -resize 256x256 -background transparent assets/icon.png

# 生成 ICO（包含多尺寸）
magick convert assets/icon.png -define icon:auto-resize=256,128,64,48,32,16 assets/icon.ico
```

### 方法三：使用 Python + PIL

```python
from PIL import Image

# 打开原图并处理
img = Image.open('your_logo.png')
# 裁剪圆形部分、去除背景等处理...
img = img.resize((256, 256), Image.Resampling.LANCZOS)
img.save('assets/icon.png', 'PNG', transparency=0)

# 生成 ICO
sizes = [(16,16), (32,32), (48,48), (256,256)]
ico_images = [img.resize(size, Image.Resampling.LANCZOS) for size in sizes]
ico_images[0].save('assets/icon.ico', format='ICO', sizes=[(img.width, img.height) for img in ico_images])
```

## 验证

处理完成后，请确认：
- ✅ `assets/icon.png` 存在且为 256x256 透明 PNG
- ✅ `assets/icon.ico` 存在且为有效的 ICO 文件
- ✅ 图标显示为圆形，无黑色背景

## 完成后

运行打包命令：
```bash
npm run package
```

如果遇到代码签名问题，使用：
```bash
npm run package:skip-sign
```

