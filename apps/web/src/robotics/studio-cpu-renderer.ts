import {
  BackSide,
  Color,
  DoubleSide,
  Frustum,
  InstancedMesh,
  Line,
  LineSegments,
  Matrix3,
  Matrix4,
  Mesh,
  Points,
  Vector3,
  type BufferGeometry,
  type Camera,
  type Material,
  type Scene,
  type Texture,
} from 'three';

type Drawable = Mesh | Line | Points;
type Paint = Material & {
  color?: Color;
  map?: Texture | null;
  size?: number;
  isShadowMaterial?: boolean;
  isMeshBasicMaterial?: boolean;
  isShaderMaterial?: boolean;
};
type Pixels = { width: number; height: number; data: Uint8Array | Uint8ClampedArray };
const textures = new WeakMap<Texture, { version: number; pixels: Pixels }>();

// Only decode maps already admitted by the scene loader. Unavailable or
// unreadable image data cannot taint the canvas that displays the field.
function readTexture(map: Texture): Pixels | undefined {
  const cached = textures.get(map);
  if (cached?.version === map.version) return cached.pixels;
  const source = map.image as
    (CanvasImageSource & { width: number; height: number; data?: Uint8Array }) | null;
  if (!source?.width || !source.height) return;
  let pixels: Pixels;
  if (
    source.data instanceof Uint8Array &&
    source.data.length === source.width * source.height * 4
  ) {
    pixels = { data: source.data, width: source.width, height: source.height };
  } else {
    const scale = Math.min(1, 1536 / Math.max(source.width, source.height));
    const copy = document.createElement('canvas');
    copy.width = Math.max(1, Math.round(source.width * scale));
    copy.height = Math.max(1, Math.round(source.height * scale));
    const context = copy.getContext('2d');
    if (!context) return;
    try {
      context.drawImage(source, 0, 0, copy.width, copy.height);
      pixels = context.getImageData(0, 0, copy.width, copy.height);
    } catch {
      return;
    }
  }
  textures.set(map, { pixels, version: map.version });
  return pixels;
}

const clamp = (v: number) => Math.max(0, Math.min(1, v));
const colors = new Uint8Array(4097);
for (let i = 0; i < colors.length; i++) {
  const c = i / 4096;
  colors[i] = Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
}
const channel = (value: number) => colors[(clamp(value) * 4096) | 0]!;
const stride = 10;
// x,y,z in homogeneous clip space, w, linear RGB, UV, Lambert intensity.
// Near-plane clipping is needed for the pilot camera and close zooms.
type Vertex = Float64Array;
function clipNear(a: Vertex, b: Vertex) {
  const d = a[2]! + a[3]!;
  const t = d / (d - b[2]! - b[3]!);
  const result = new Float64Array(stride);
  for (let i = 0; i < stride; i++) result[i] = a[i]! + (b[i]! - a[i]!) * t;
  return result;
}
const isBehind = (a: Vertex) => a[2]! < -a[3]!;
const blank = new Color(0xffffff);
const ink = new Color(0x273342);
const sun = new Vector3(0.55, 0.82, 0.68).normalize();
const rim = new Vector3(-0.72, 0.45, -0.35).normalize();
type Batch = { node: Drawable; material: Paint; start: number; end: number };
export class StudioCpuRenderer {
  readonly software = true;
  private readonly context: CanvasRenderingContext2D;
  private frame?: ImageData;
  private depth = new Float32Array(0);
  private ratio = 1;
  private readonly clear = new Color();
  private clearAlpha: number;
  private readonly inverse = new Matrix4();
  private readonly vp = new Matrix4();
  private readonly transform = new Matrix4();
  private readonly normal = new Matrix3();
  private readonly light = new Vector3();
  private readonly vertex = new Vector3();
  private readonly tint = new Color();
  private readonly frustum = new Frustum();
  private readonly instance = new Matrix4();
  private storage = new Float64Array(0);
  private vertices: Vertex[] = [];
  private width = 0;
  private height = 0;
  constructor(
    readonly domElement: HTMLCanvasElement,
    alpha: boolean,
  ) {
    const ctx = domElement.getContext('2d', { alpha });
    if (!ctx || typeof ctx.putImageData !== 'function')
      throw new Error('Для показа сцены нужен доступ к холсту.');
    this.context = ctx;
    this.clearAlpha = alpha ? 0 : 1;
    domElement.dataset.studioRenderer = 'cpu';
  }
  setPixelRatio(value: number) {
    this.ratio = value;
  }
  getPixelRatio() {
    return this.ratio;
  }
  setClearColor(value: number | string | Color, alpha = 1) {
    this.clear.set(value);
    this.clearAlpha = alpha;
  }
  setSize(width: number, height: number) {
    // Cap the buffer independently of CSS. Picking and OrbitControls still
    // use the original viewport and projection, even at fractional zoom.
    const ratio = Math.min(
      this.ratio,
      Math.sqrt(780000 / Math.max(1, width * height)),
      2048 / Math.max(1, width, height),
    );
    const w = Math.max(1, Math.round(width * ratio)),
      h = Math.max(1, Math.round(height * ratio));
    if (this.width === w && this.height === h) return;
    this.domElement.width = this.width = w;
    this.domElement.height = this.height = h;
    this.frame = this.context.createImageData(w, h);
    this.depth = new Float32Array(w * h);
  }
  dispose() {
    this.vertices = [];
    this.storage = new Float64Array(0);
    this.depth = new Float32Array(0);
    delete this.frame;
  }
  render(scene: Scene, camera: Camera) {
    if (!this.frame) return;
    const bg = scene.background instanceof Color ? scene.background : this.clear;
    const alpha = scene.background instanceof Color ? 255 : Math.round(255 * this.clearAlpha);
    const pixels = this.frame.data;
    const r = channel(bg.r),
      g = channel(bg.g),
      b = channel(bg.b);
    for (let p = 0; p < pixels.length; p += 4) {
      pixels[p] = r;
      pixels[p + 1] = g;
      pixels[p + 2] = b;
      pixels[p + 3] = alpha;
    }
    this.depth.fill(Infinity);
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    this.vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.vp);
    this.inverse.copy(this.vp).invert();
    const queue: Batch[] = [];
    scene.traverseVisible((node) => {
      if (
        !(node instanceof Mesh || node instanceof Line || node instanceof Points) ||
        !node.layers.test(camera.layers)
      )
        return;
      if (node.frustumCulled && !this.frustum.intersectsObject(node)) return;
      const geometry = node.geometry as BufferGeometry;
      const limit = geometry.index?.count ?? geometry.getAttribute('position')?.count ?? 0;
      const { start, count } = geometry.drawRange;
      function enqueue(material: Paint | undefined, from: number, to: number) {
        if (!material?.visible || material.opacity <= 0 || material.isShadowMaterial) return;
        const end = Math.min(limit, to, start + count);
        if (end > Math.max(start, from))
          queue.push({ node: node as Drawable, material, start: Math.max(start, from), end });
      }
      if (Array.isArray(node.material)) {
        for (const group of geometry.groups)
          enqueue(node.material[group.materialIndex ?? 0], group.start, group.start + group.count);
      } else enqueue(node.material, 0, limit);
    });
    queue.sort(
      (a, b) =>
        Number(a.material.transparent) - Number(b.material.transparent) ||
        a.node.renderOrder - b.node.renderOrder ||
        Number(a.node instanceof Line) - Number(b.node instanceof Line),
    );
    for (const batch of queue) {
      const n = batch.node;
      if (n instanceof InstancedMesh) {
        for (let i = 0; i < n.count; i++) {
          n.getMatrixAt(i, this.instance);
          this.instance.premultiply(n.matrixWorld);
          if (n.instanceColor) n.getColorAt(i, this.tint);
          else this.tint.copy(blank);
          this.draw(batch, this.instance, this.tint);
        }
      } else this.draw(batch, n.matrixWorld, blank);
    }
    this.context.putImageData(this.frame, 0, 0);
  }
  private draw({ node, material: m, start, end }: Batch, matrix: Matrix4, instanceColor: Color) {
    const geometry: BufferGeometry = node.geometry;
    const position = geometry.getAttribute('position');
    const uv = geometry.getAttribute('uv');
    const normal = geometry.getAttribute('normal');
    const color = m.vertexColors ? geometry.getAttribute('color') : undefined;
    const lit = node instanceof Mesh && !m.isMeshBasicMaterial && !m.isShaderMaterial;
    const base = m.isShaderMaterial ? ink : (m.color ?? blank);
    const map = m.map ? readTexture(m.map) : undefined;
    if (m.map && !map) return;
    this.normal.getNormalMatrix(matrix);
    this.transform.multiplyMatrices(this.vp, matrix);
    const e = this.transform.elements;
    if (position.count > this.vertices.length) {
      this.storage = new Float64Array(stride * position.count);
      this.vertices = Array.from({ length: position.count }, (_, i) =>
        this.storage.subarray(i * stride, (i + 1) * stride),
      );
    }
    for (let i = 0; i < position.count; i++) {
      const a = this.vertices[i]!;
      const x = position.getX(i),
        y = position.getY(i),
        z = position.getZ(i);
      a[0] = e[0] * x + e[4] * y + e[8] * z + e[12];
      a[1] = e[1] * x + e[5] * y + e[9] * z + e[13];
      a[2] = e[2] * x + e[6] * y + e[10] * z + e[14];
      a[3] = e[3] * x + e[7] * y + e[11] * z + e[15];
      a[4] = base.r * instanceColor.r * (color ? color.getX(i) : 1);
      a[5] = base.g * instanceColor.g * (color ? color.getY(i) : 1);
      a[6] = base.b * instanceColor.b * (color ? color.getZ(i) : 1);
      a[7] = uv ? uv.getX(i) : 0;
      a[8] = uv ? uv.getY(i) : 0;
      if (lit && normal) {
        this.light.fromBufferAttribute(normal, i).applyNormalMatrix(this.normal);
        a[9] =
          0.53 + 0.49 * Math.max(0, sun.dot(this.light)) + 0.19 * Math.max(0, rim.dot(this.light));
      } else a[9] = 1;
    }
    const index = geometry.index;
    const at = (i: number) => this.vertices[index ? index.getX(i) : i]!;
    if (node instanceof Mesh) {
      const reverse = matrix.determinant() < 0;
      for (let i = start; i + 2 < end; i += 3) {
        const a = at(i),
          b = at(i + 1),
          c = at(i + 2);
        if (isBehind(a) || isBehind(b) || isBehind(c)) {
          const clipped: Vertex[] = [];
          let prev = c;
          for (const v of [a, b, c]) {
            if (isBehind(prev) !== isBehind(v)) clipped.push(clipNear(prev, v));
            if (!isBehind(v)) clipped.push(v);
            prev = v;
          }
          for (let j = 2; j < clipped.length; j++)
            this.triangle(clipped[0]!, clipped[j - 1]!, clipped[j]!, m, map, reverse);
        } else this.triangle(a, b, c, m, map, reverse);
      }
    } else if (node instanceof Points) {
      for (let i = start; i < end; i++) this.line(at(i), at(i), m, Math.floor((m.size ?? 2) / 2));
    } else {
      for (let i = start; i + 1 < end; i += node instanceof LineSegments ? 2 : 1)
        this.line(at(i), at(i + 1), m, 0);
    }
  }
  private write(index: number, z: number, r: number, g: number, b: number, a: number, m: Paint) {
    if (a <= 0 || z < -1 || z > 1 || (m.depthTest && z > this.depth[index]! + 1e-8)) return;
    if (m.depthWrite) this.depth[index] = z;
    const frame = this.frame!.data;
    const p = index * 4;
    if (a < 1) {
      const under = ((1 - a) * frame[p + 3]!) / 255;
      const inverse = 1 / (under + a);
      r = (r * a + frame[p]! * under) * inverse;
      g = (g * a + frame[p + 1]! * under) * inverse;
      b = (b * a + frame[p + 2]! * under) * inverse;
      a += under;
    }
    frame[p] = r;
    frame[p + 1] = g;
    frame[p + 2] = b;
    frame[p + 3] = 255 * a;
  }
  private triangle(
    a: Vertex,
    b: Vertex,
    c: Vertex,
    m: Paint,
    map: Pixels | undefined,
    reverse: boolean,
  ) {
    const w = this.width,
      h = this.height;
    const aw = 1 / a[3]!,
      bw = 1 / b[3]!,
      cw = 1 / c[3]!;
    const ax = (1 + a[0]! * aw) * w * 0.5,
      ay = (1 - a[1]! * aw) * h * 0.5;
    const bx = (1 + b[0]! * bw) * w * 0.5,
      by = (1 - b[1]! * bw) * h * 0.5;
    const cx = (1 + c[0]! * cw) * w * 0.5,
      cy = (1 - c[1]! * cw) * h * 0.5;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (
      Math.abs(area) < 1e-6 ||
      (m.side !== DoubleSide && (area > 0 !== reverse) !== (m.side === BackSide))
    )
      return;
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)),
      x1 = Math.min(w - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)),
      y1 = Math.min(h - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
    if (x1 < x0 || y1 < y0) return;
    const az = a[2]! * aw,
      bz = b[2]! * bw,
      cz = c[2]! * cw;
    const dxA = (by - cy) / area,
      dyA = (cx - bx) / area;
    const dxB = (cy - ay) / area,
      dyB = (ax - cx) / area;
    const flat = !map && !m.isShaderMaterial && !m.vertexColors && a[9] === b[9] && b[9] === c[9];
    const red = channel(a[4]! * a[9]!),
      green = channel(a[5]! * a[9]!),
      blue = channel(a[6]! * a[9]!);
    const solid =
      flat && !m.clippingPlanes?.length && m.depthTest && m.depthWrite && m.opacity === 1;
    const pixels = this.frame!.data;
    const dxC = -dxA - dxB;
    const tolerance = -1e-8;
    for (let y = y0; y <= y1; y++) {
      let u = dxA * (x0 + 0.5 - cx) + dyA * (y + 0.5 - cy);
      let v = dxB * (x0 + 0.5 - cx) + dyB * (y + 0.5 - cy);
      let start = x0,
        end = x1;
      // Long diagonal walls cover only a few pixels per row. Intersect the
      // three linear barycentric inequalities, rounding outwards so the
      // original coverage test below still decides shared and clipped edges.
      if (x1 - x0 > 48) {
        const t = 1 - u - v;
        if (dxA > 0) start = Math.max(start, x0 + Math.floor((tolerance - u) / dxA));
        else if (dxA < 0) end = Math.min(end, x0 + Math.ceil((tolerance - u) / dxA));
        if (dxB > 0) start = Math.max(start, x0 + Math.floor((tolerance - v) / dxB));
        else if (dxB < 0) end = Math.min(end, x0 + Math.ceil((tolerance - v) / dxB));
        if (dxC > 0) start = Math.max(start, x0 + Math.floor((tolerance - t) / dxC));
        else if (dxC < 0) end = Math.min(end, x0 + Math.ceil((tolerance - t) / dxC));
        u += (start - x0) * dxA;
        v += (start - x0) * dxB;
      }
      for (let x = start; x <= end; x++, u += dxA, v += dxB) {
        const t = 1 - u - v;
        if (u < tolerance || v < tolerance || t < tolerance) continue;
        const z = u * az + v * bz + t * cz;
        const pixel = y * w + x;
        if (m.depthTest && z > this.depth[pixel]! + 1e-8) continue;
        if (solid) {
          if (z < -1 || z > 1) continue;
          this.depth[pixel] = z;
          const i = pixel * 4;
          pixels[i] = red;
          pixels[i + 1] = green;
          pixels[i + 2] = blue;
          pixels[i + 3] = 255;
          continue;
        }
        if (m.clippingPlanes?.length) {
          const point = this.vertex
            .set(((x + 0.5) * 2) / w - 1, 1 - ((y + 0.5) * 2) / h, z)
            .applyMatrix4(this.inverse);
          let clipped = false;
          for (const plane of m.clippingPlanes)
            if (plane.distanceToPoint(point) < 0) {
              clipped = true;
              break;
            }
          if (clipped) continue;
        }
        if (flat) {
          this.write(pixel, z, red, green, blue, m.opacity, m);
          continue;
        }
        const reciprocal = 1 / (u * aw + v * bw + t * cw);
        const l = u * aw * reciprocal,
          k = v * bw * reciprocal,
          n = 1 - l - k;
        const light = l * a[9]! + k * b[9]! + n * c[9]!;
        let r = channel((l * a[4]! + k * b[4]! + n * c[4]!) * light);
        let g = channel((l * a[5]! + k * b[5]! + n * c[5]!) * light);
        let bValue = channel((l * a[6]! + k * b[6]! + n * c[6]!) * light);
        let alpha = m.opacity;
        if (map || m.isShaderMaterial) {
          const s = clamp(l * a[7]! + k * b[7]! + n * c[7]!);
          const q = clamp(l * a[8]! + k * b[8]! + n * c[8]!);
          if (map) {
            const offset =
              4 *
              (Math.min(map.width - 1, Math.floor(s * map.width)) +
                Math.min(map.height - 1, Math.floor((m.map?.flipY ? 1 - q : q) * map.height)) *
                  map.width);
            alpha *= map.data[offset + 3]! / 255;
            if (alpha < m.alphaTest) continue;
            r *= map.data[offset]! / 255;
            g *= map.data[offset + 1]! / 255;
            bValue *= map.data[offset + 2]! / 255;
          } else {
            // The field's cosmetic radial contact shadow.
            alpha *= 0.33 * clamp((1 - 2 * Math.hypot(s - 0.5, q - 0.5)) / 0.7);
          }
        }
        this.write(pixel, z, r, g, bValue, alpha, m);
      }
    }
  }
  private line(first: Vertex, last: Vertex, m: Paint, radius: number) {
    if (isBehind(first) && isBehind(last)) return;
    const a = isBehind(first) ? clipNear(first, last) : first;
    const b = isBehind(last) ? clipNear(last, first) : last;
    const x0 = this.width * 0.5 * (1 + a[0]! / a[3]!),
      x1 = this.width * 0.5 * (1 + b[0]! / b[3]!);
    const y0 = this.height * 0.5 * (1 - a[1]! / a[3]!),
      y1 = this.height * 0.5 * (1 - b[1]! / b[3]!);
    const z0 = a[2]! / a[3]!,
      z1 = b[2]! / b[3]!;
    const dx = x1 - x0,
      dy = y1 - y0;
    let from = 0,
      to = 1;
    if (dx !== 0) {
      const left = -x0 / dx,
        right = (this.width - x0) / dx;
      from = Math.max(from, Math.min(left, right));
      to = Math.min(to, Math.max(left, right));
    }
    if (dy !== 0) {
      const top = -y0 / dy,
        bottom = (this.height - y0) / dy;
      from = Math.max(from, Math.min(top, bottom));
      to = Math.min(to, Math.max(top, bottom));
    }
    if (to < from) return;
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    if (!radius && size < 0.55) return;
    const steps = Math.max(
      1,
      Math.ceil(Math.min(Math.max(this.width, this.height), size * (to - from))),
    );
    const r = channel(a[4]!),
      g = channel(a[5]!),
      blue = channel(a[6]!);
    const opacity = m.opacity * (radius ? 1 : Math.min(1, size * 0.38));
    for (let i = 0; i <= steps; i++) {
      const t = from + ((to - from) * i) / steps;
      const sx = Math.floor(x0 + t * dx),
        sy = Math.floor(y0 + t * dy);
      for (let y = sy - radius; y <= sy + radius; y++)
        for (let x = sx - radius; x <= sx + radius; x++) {
          if (x >= 0 && x < this.width && y >= 0 && y < this.height)
            this.write(y * this.width + x, z0 + t * (z1 - z0) - 0.0000006, r, g, blue, opacity, m);
        }
    }
  }
}
