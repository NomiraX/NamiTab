/* 从场景索引定位底层素材。只读取数据，不运行场景脚本。 */
export async function readSceneMedia(pkg) {
  const header = new Uint8Array(await pkg.slice(0, 2 * 1024 * 1024).arrayBuffer());
  const view = new DataView(header.buffer);
  const decoder = new TextDecoder();
  let cursor = 0;
  function integer() {
    const value = view.getUint32(cursor, true);
    cursor += 4;
    return value;
  }
  function string() {
    const length = integer();
    if (length > 4096 || cursor + length > header.length) throw new Error("无效的场景索引");
    const value = decoder.decode(header.subarray(cursor, cursor + length));
    cursor += length;
    return value;
  }
  if (!/^PKGV\d{4}$/.test(string())) return null;
  const count = integer();
  if (count > 20000) return null;
  const entries = new Map();
  for (let i = 0; i < count; i++) entries.set(string(), [integer(), integer()]);
  function entry(name) {
    const record = entries.get(name);
    if (!record) return null;
    const [offset, length] = record;
    const start = cursor + offset;
    return start + length <= pkg.size ? pkg.slice(start, start + length) : null;
  }
  async function json(name) {
    const data = entry(name);
    if (!data || data.size > 8 * 1024 * 1024) return null;
    return JSON.parse((await data.text()).replace(/^\uFEFF/, ""));
  }
  const scene = await json("scene.json");
  const layer = scene?.objects?.find(object => object.visible !== false && entries.has(object.image));
  const model = await json(layer?.image);
  const material = await json(model?.material);
  const textureName = material?.passes?.[0]?.textures?.[0];
  const path = "materials/" + textureName + ".tex";
  const texture = entry(path);
  if (!texture) return null;
  const bytes = new Uint8Array(await texture.slice(0, 110).arrayBuffer());
  const version = decoder.decode(bytes.subarray(46, 54));
  const start = { TEXB0003: 87, TEXB0004: 91 }[version];
  if (!start || bytes.length < start + 12) return null;
  const fields = new DataView(bytes.buffer);
  if (fields.getUint32(start - 12, true) !== 0) return null;
  const length = fields.getUint32(start - 4, true);
  if (!length || start + length > texture.size) return null;
  const magic = bytes.subarray(start);
  let type;
  if (magic[0] === 255 && magic[1] === 216 && magic[2] === 255) type = "image/jpeg";
  else if (magic[0] === 137 && decoder.decode(magic.subarray(1, 4)) === "PNG") type = "image/png";
  else if (decoder.decode(magic.subarray(4, 8)) === "ftyp") type = "video/mp4";
  else return null;
  return { kind: type.startsWith("video") ? "video" : "image", offset: cursor + entries.get(path)[0] + start, length, type, size: pkg.size, modified: pkg.lastModified };
}
