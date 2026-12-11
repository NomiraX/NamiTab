/* Wallpaper Engine TEX 容器解析与纹理解码。 */
const TEX_FORMAT = { RGBA8888: 0, DXT5: 4, DXT3: 6, DXT1: 7, RG88: 8, R8: 9 };
const MAX_PIXELS = 64 * 1024 * 1024;
const DECODER = new TextDecoder();

function fail(message) {
  throw new Error(message);
}

function readNString(bytes, cursor) {
  const end = bytes.indexOf(0, cursor);
  if (end < 0 || end - cursor > 256) fail("无效的 TEX 字符串");
  return { value: DECODER.decode(bytes.subarray(cursor, end)), cursor: end + 1 };
}

/** 解压 Wallpaper Engine 使用 LZ4 block 格式存储的 mipmap。 */
export function lz4DecompressBlock(src, expectedLength) {
  if (!(expectedLength > 0)) fail("LZ4 输出长度无效");
  const output = new Uint8Array(expectedLength);
  let source = 0;
  let target = 0;
  while (source < src.length) {
    const token = src[source++];
    let literalCount = token >>> 4;
    if (literalCount === 15) {
      let value;
      do {
        if (source >= src.length) fail("LZ4 字面量长度损坏");
        value = src[source++];
        literalCount += value;
      } while (value === 255);
    }
    if (source + literalCount > src.length || target + literalCount > output.length) fail("LZ4 字面量越界");
    output.set(src.subarray(source, source + literalCount), target);
    source += literalCount;
    target += literalCount;
    if (source >= src.length) break;
    if (source + 2 > src.length) fail("LZ4 偏移损坏");
    const offset = src[source] | (src[source + 1] << 8);
    source += 2;
    if (!offset || offset > target) fail("LZ4 回溯越界");
    let matchLength = token & 15;
    if (matchLength === 15) {
      let value;
      do {
        if (source >= src.length) fail("LZ4 匹配长度损坏");
        value = src[source++];
        matchLength += value;
      } while (value === 255);
    }
    matchLength += 4;
    if (target + matchLength > output.length) fail("LZ4 输出越界");
    // 注意：不能写成 output[target++] = output[target - offset]，
    // 赋值左侧的 target++ 会先于右侧求值，导致回溯位置整体偏移一个字节。
    for (let i = 0; i < matchLength; i++) output[target + i] = output[target + i - offset];
    target += matchLength;
  }
  if (target !== output.length) fail(`LZ4 长度不匹配：${target}/${output.length}`);
  return output;
}

export function parseTex(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let cursor = 0;
  const readInt = () => {
    if (cursor + 4 > bytes.length) fail("TEX 头越界");
    const value = view.getInt32(cursor, true);
    cursor += 4;
    return value;
  };
  const readString = () => {
    const result = readNString(bytes, cursor);
    cursor = result.cursor;
    return result.value;
  };

  const magic1 = readString();
  const magic2 = readString();
  if (magic1 !== "TEXV0005" || magic2 !== "TEXI0001") fail("不是有效的 Wallpaper Engine 纹理");
  const format = readInt();
  const flags = readInt();
  const textureWidth = readInt();
  const textureHeight = readInt();
  const imageWidth = readInt();
  const imageHeight = readInt();
  readInt();
  if (!(textureWidth > 0 && textureHeight > 0 && textureWidth * textureHeight <= MAX_PIXELS)) fail("TEX 尺寸无效");

  const containerMagic = readString();
  const imageCount = readInt();
  if (imageCount < 1 || imageCount > 256) fail("TEX 图像数量无效");
  let imageFormat = -1;
  let video = false;
  if (containerMagic === "TEXB0003") imageFormat = readInt();
  else if (containerMagic === "TEXB0004") {
    imageFormat = readInt();
    video = readInt() === 1;
  } else if (containerMagic !== "TEXB0002" && containerMagic !== "TEXB0001") {
    fail(`不支持的 TEX 容器：${containerMagic}`);
  }

  // TEXB0004 只有 MP4 纹理使用 V4 mipmap 布局；普通图像等价于 TEXB0003。
  const containerVersion = containerMagic === "TEXB0004" && !video ? "TEXB0003" : containerMagic;

  const images = [];
  for (let imageIndex = 0; imageIndex < imageCount; imageIndex++) {
    const mipCount = readInt();
    if (mipCount < 1 || mipCount > 64) fail("TEX mipmap 数量无效");
    const mipmaps = [];
    for (let mipIndex = 0; mipIndex < mipCount; mipIndex++) {
      if (containerVersion === "TEXB0004") {
        if (readInt() !== 1 || readInt() !== 2) fail("TEXB0004 参数无效");
        readString();
        if (readInt() !== 1) fail("TEXB0004 参数无效");
      }
      const width = readInt();
      const height = readInt();
      let compressed = false;
      let decompressedSize = 0;
      if (containerVersion !== "TEXB0001") {
        compressed = readInt() === 1;
        decompressedSize = readInt();
      }
      const byteCount = readInt();
      if (byteCount < 0 || cursor + byteCount > bytes.length) fail("TEX 纹理数据越界");
      mipmaps.push({ width, height, compressed, decompressedSize, offset: cursor, length: byteCount });
      cursor += byteCount;
    }
    images.push({ mipmaps });
  }
  return { format, flags, textureWidth, textureHeight, imageWidth, imageHeight, imageFormat, video, containerMagic, images };
}

function unpack565(value) {
  const r = (value >> 11) & 31;
  const g = (value >> 5) & 63;
  const b = value & 31;
  return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2), 255];
}

function colorCodes(a, b, dxt1) {
  const colors = new Uint8Array(16);
  colors.set(unpack565(a), 0);
  colors.set(unpack565(b), 4);
  for (let i = 0; i < 3; i++) {
    if (dxt1 && a <= b) {
      colors[8 + i] = (colors[i] + colors[4 + i]) >> 1;
      colors[12 + i] = 0;
    } else {
      colors[8 + i] = (2 * colors[i] + colors[4 + i]) / 3 | 0;
      colors[12 + i] = (colors[i] + 2 * colors[4 + i]) / 3 | 0;
    }
  }
  colors[11] = 255;
  colors[15] = dxt1 && a <= b ? 0 : 255;
  return colors;
}

function decodeDxtBlock(block, offset, format) {
  const pixels = new Uint8Array(64);
  let colorOffset = offset;
  if (format === TEX_FORMAT.DXT5 || format === TEX_FORMAT.DXT3) colorOffset += 8;
  const a = block[colorOffset] | (block[colorOffset + 1] << 8);
  const b = block[colorOffset + 2] | (block[colorOffset + 3] << 8);
  const colors = colorCodes(a, b, format === TEX_FORMAT.DXT1);
  if (format === TEX_FORMAT.DXT5) {
    const alpha0 = block[offset];
    const alpha1 = block[offset + 1];
    const alpha = new Uint8Array(8);
    alpha[0] = alpha0;
    alpha[1] = alpha1;
    if (alpha0 <= alpha1) {
      for (let i = 1; i < 5; i++) alpha[i + 1] = ((5 - i) * alpha0 + i * alpha1) / 5 | 0;
      alpha[6] = 0;
      alpha[7] = 255;
    } else {
      for (let i = 1; i < 7; i++) alpha[i + 1] = ((7 - i) * alpha0 + i * alpha1) / 7 | 0;
    }
    // 16 个 3 位索引共 48 位，超出 32 位整数；逐像素从字节流里取位。
    for (let i = 0; i < 16; i++) {
      const bit = 3 * i;
      const byteIndex = offset + 2 + (bit >> 3);
      const shift = bit & 7;
      let value = block[byteIndex] >>> shift;
      if (shift > 5 && byteIndex + 1 < block.length) value |= block[byteIndex + 1] << (8 - shift);
      pixels[4 * i + 3] = alpha[value & 7];
    }
  } else if (format === TEX_FORMAT.DXT3) {
    for (let i = 0; i < 8; i++) {
      const value = block[offset + i];
      pixels[8 * i + 3] = (value & 15) * 17;
      pixels[8 * i + 7] = (value >> 4) * 17;
    }
  }
  for (let i = 0; i < 16; i++) {
    const code = (block[colorOffset + 4 + (i >> 2)] >>> (2 * (i & 3))) & 3;
    pixels[4 * i] = colors[4 * code];
    pixels[4 * i + 1] = colors[4 * code + 1];
    pixels[4 * i + 2] = colors[4 * code + 2];
    if (format === TEX_FORMAT.DXT1) pixels[4 * i + 3] = colors[4 * code + 3];
  }
  return pixels;
}

function decompressDxt(bytes, width, height, format, maxPixels = MAX_PIXELS) {
  const scale = width * height > maxPixels ? Math.sqrt(maxPixels / (width * height)) : 1;
  const outputWidth = Math.max(1, Math.round(width * scale));
  const outputHeight = Math.max(1, Math.round(height * scale));
  const output = new Uint8ClampedArray(outputWidth * outputHeight * 4);
  const cx = width / outputWidth;
  const cy = height / outputHeight;
  const blockSize = format === TEX_FORMAT.DXT1 ? 8 : 16;
  for (let y = 0; y < outputHeight; y++) {
    const sy = Math.min(height - 1, Math.floor(y * cy));
    for (let x = 0; x < outputWidth; x++) {
      const sx = Math.min(width - 1, Math.floor(x * cx));
      const source = ((sy >> 2) * Math.ceil(width / 4) + (sx >> 2)) * blockSize;
      if (source + blockSize > bytes.length) fail("DXT 纹理数据不足");
      const block = decodeDxtBlock(bytes, source, format);
      const sourcePixel = 4 * ((sy & 3) * 4 + (sx & 3));
      const target = 4 * (y * outputWidth + x);
      output[target] = block[sourcePixel];
      output[target + 1] = block[sourcePixel + 1];
      output[target + 2] = block[sourcePixel + 2];
      output[target + 3] = block[sourcePixel + 3];
    }
  }
  return { data: output, width: outputWidth, height: outputHeight };
}

function detectEncoded(bytes) {
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return { kind: "encoded", mime: "image/jpeg" };
  if (bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) return { kind: "encoded", mime: "image/png" };
  if (bytes.length >= 6 && DECODER.decode(bytes.subarray(0, 3)) === "GIF") return { kind: "encoded", mime: "image/gif" };
  if (bytes.length >= 12 && DECODER.decode(bytes.subarray(4, 8)) === "ftyp") return { kind: "video", mime: "video/mp4" };
  if (bytes.length >= 4 && DECODER.decode(bytes.subarray(0, 4)) === "DDS ") return { kind: "dds" };
  return null;
}

/**
 * 解码 TEX 第一张图的首个 mipmap。不支持的旧格式返回 unsupported。
 * maxPixels 可选：只对 DXT 生效，超出预算时按比例降采样，避免大纹理卡住页面。
 */
export function decodeTexBytes(bytes, { maxPixels = 0 } = {}) {
  const tex = parseTex(bytes);
  const mip = tex.images[0]?.mipmaps[0];
  if (!mip) fail("TEX 没有可读取的图像");
  if (!(mip.width > 0 && mip.height > 0 && mip.width * mip.height <= MAX_PIXELS)) fail("TEX mipmap 尺寸无效");
  let data = bytes.subarray(mip.offset, mip.offset + mip.length);
  if (mip.compressed) data = lz4DecompressBlock(data, mip.decompressedSize);
  const encoded = detectEncoded(data);
  if (encoded) return { ...encoded, bytes: data, width: mip.width, height: mip.height, tex };
  if (tex.video) return { kind: "video", mime: "video/mp4", bytes: data, width: mip.width, height: mip.height, tex };
  if (tex.format === TEX_FORMAT.DXT1 || tex.format === TEX_FORMAT.DXT3 || tex.format === TEX_FORMAT.DXT5) {
    const decoded = decompressDxt(data, mip.width, mip.height, tex.format, maxPixels > 0 ? maxPixels : MAX_PIXELS);
    return { kind: "rgba", width: decoded.width, height: decoded.height, data: decoded.data, tex };
  }
  if (tex.format === TEX_FORMAT.RGBA8888) {
    const length = mip.width * mip.height * 4;
    if (data.length < length) fail("RGBA 纹理数据不足");
    return { kind: "rgba", width: mip.width, height: mip.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, length), tex };
  }
  if (tex.format === TEX_FORMAT.R8 || tex.format === TEX_FORMAT.RG88) {
    const pixels = new Uint8ClampedArray(mip.width * mip.height * 4);
    const channels = tex.format === TEX_FORMAT.R8 ? 1 : 2;
    for (let i = 0; i < mip.width * mip.height; i++) {
      const r = data[i * channels] || 0;
      const g = channels === 2 ? data[i * channels + 1] : r;
      pixels[4 * i] = r;
      pixels[4 * i + 1] = g;
      pixels[4 * i + 2] = channels === 2 ? 0 : r;
      pixels[4 * i + 3] = 255;
    }
    return { kind: "rgba", width: mip.width, height: mip.height, data: pixels, tex };
  }
  return { kind: "unsupported", width: mip.width, height: mip.height, texFormat: tex.format, imageFormat: tex.imageFormat, tex };
}

function canEncodeImage(format) {
  return format === 0 || format === 2 || format === 4 || format === 6 || format === 7
    || format === 8 || format === 9 || format === 13 || format === 25;
}

/** 只读取 TEX 头，用低成本方式判断尺寸和显示格式。 */
export function inspectTex(bytes) {
  const tex = parseTex(bytes);
  const mip = tex.images[0]?.mipmaps[0];
  if (!mip) return null;
  if (!(mip.width > 0 && mip.height > 0 && mip.width * mip.height <= MAX_PIXELS)) return null;
  if (tex.video) return { kind: "video", mime: "video/mp4", width: mip.width, height: mip.height, tex };
  if ([0, 2, 4, 6, 7, 8, 9, 13, 25].includes(tex.imageFormat)) {
    return { kind: "image", width: mip.width, height: mip.height, tex };
  }
  if (canEncodeImage(tex.format) || tex.format === 0) {
    return { kind: "image", width: mip.width, height: mip.height, tex };
  }
  return null;
}

export function targetTextureSize(width, height, viewport = {}) {
  const maxWidth = Math.max(1280, Number(viewport.width) || (typeof window !== "undefined" ? window.screen?.width : 0) || 2560);
  const maxHeight = Math.max(720, Number(viewport.height) || (typeof window !== "undefined" ? window.screen?.height : 0) || 1440);
  if (width <= maxWidth && height <= maxHeight) return { width, height };
  const scale = Math.min(maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** 将解码结果转成可直接交给 <img>/<video> 的 Blob。 */
export async function texResultBlob(result, { maxWidth = 0, maxHeight = 0 } = {}) {
  if (result.kind === "encoded" || result.kind === "video") return new Blob([result.bytes], { type: result.mime });
  if (result.kind !== "rgba") return null;
  const target = maxWidth && maxHeight ? targetTextureSize(result.width, result.height, { width: maxWidth, height: maxHeight }) : { width: result.width, height: result.height };
  const image = typeof ImageData === "function" ? new ImageData(result.data, result.width, result.height) : null;
  if (typeof OffscreenCanvas === "function") {
    const source = new OffscreenCanvas(result.width, result.height);
    source.getContext("2d", { alpha: true }).putImageData(image, 0, 0);
    if (target.width === result.width && target.height === result.height) return source.convertToBlob({ type: "image/png" });
    const canvas = new OffscreenCanvas(target.width, target.height);
    const context = canvas.getContext("2d", { alpha: true });
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(source, 0, 0, target.width, target.height);
    return canvas.convertToBlob({ type: "image/png" });
  }
  const source = document.createElement("canvas");
  source.width = result.width;
  source.height = result.height;
  source.getContext("2d", { alpha: true }).putImageData(image, 0, 0);
  if (target.width === result.width && target.height === result.height) return canvasBlob(source);
  const canvas = document.createElement("canvas");
  canvas.width = target.width;
  canvas.height = target.height;
  const context = canvas.getContext("2d", { alpha: true });
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, target.width, target.height);
  return canvasBlob(canvas);
}

function canvasBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("无法生成壁纸图像")), "image/png");
  });
}