import {
  BONE,
  BONE_COUNT,
  FLOATS_PER_VERTEX,
  JOINT,
  type BodyMesh,
} from './body';
import { viewProjection, type Pose } from './rig';

/**
 * Draws the body with plain WebGL2.
 *
 * The application has no 3D library, and one mesh does not justify adding one.
 * The wireframe is drawn by the surface itself rather than as line segments:
 * that keeps every line anti-aliased, lets the grid thin itself out where it
 * would otherwise clot, and lets the body hide its own far side.
 */

/** Everything the theme decides. Read from the `--figure-*` tokens. */
export interface Palette {
  line: number[];
  highlight: number[];
  glow: number[];
  shadow: number[];
  /** line, glow, fill, shadow */
  strength: number[];
}

const BODY_VERTEX = `#version 300 es
layout(location=0) in vec3 aPosition;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aGrid;
layout(location=3) in vec4 aSkin;
layout(location=4) in vec2 aSeam;
uniform mat4 uBones[${BONE_COUNT}];
uniform mat4 uView;
uniform float uBreath, uTime, uEnergy, uInflate;
out vec3 vNormal;
out vec3 vWorld;
out vec2 vGrid;
out float vHeight;
out float vSide;
void main() {
  float ripple = sin(aPosition.y * 24.0 - uTime * 2.2) * 0.0017 * uEnergy;
  vec3 p = aPosition + aNormal * (aSkin.w * uBreath + ripple + uInflate);
  mat4 bone = uBones[int(aSkin.x)] * (1.0 - aSkin.z) + uBones[int(aSkin.y)] * aSkin.z;
  if (aSeam.x > 0.0) bone = bone * (1.0 - aSeam.x) + uBones[int(aSkin.y) + 1] * aSeam.x;
  vec4 world = bone * vec4(p, 1.0);
  vNormal = mat3(bone) * aNormal;
  vWorld = world.xyz;
  vGrid = aGrid;
  vHeight = aPosition.y;
  vSide = aSeam.y;
  gl_Position = uView * world;
}`;

const BODY_FRAGMENT = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vWorld;
in vec2 vGrid;
in float vHeight;
in float vSide;
uniform int uPass;
uniform float uTime, uEnergy, uPixel;
uniform vec3 uLine, uHighlight, uGlow;
uniform vec4 uStrength;
out vec4 colour;

float stroke(float c, float d) {
  float px = abs(fract(c - 0.5) - 0.5) / d;
  return 1.0 - smoothstep(0.32 * uPixel, 0.32 * uPixel + 1.0, px);
}
// Halves its own density as lines close up, fading between the two.
float grid(float c) {
  float d = max(fwidth(c), 1e-5);
  float level = max(0.0, log2(d * 5.0 * uPixel));
  float low = floor(level);
  float scale = exp2(-low);
  float fine = stroke(c * scale, d * scale);
  float coarse = stroke(c * scale * 0.5, d * scale * 0.5);
  return max(fine * (1.0 - fract(level)), coarse) * (1.0 - smoothstep(3.0, 4.5, level));
}

void main() {
  // The neighbouring part draws this side of the crease.
  if (vSide < -0.0006) discard;
  vec3 n = normalize(vNormal);
  vec3 v = normalize(vec3(0.0, 1.55, 5.2) - vWorld);
  float facing = abs(dot(n, v));

  if (uPass == 0) {
    float a = pow(facing, 2.4) * 0.34 * uStrength.y * (1.0 + 0.55 * uEnergy);
    colour = vec4(uGlow * a, a);
    return;
  }

  float u = grid(vGrid.x);
  float w = grid(vGrid.y);
  float lines = max(u, w);

  if (uPass == 1) {
    float a = lines * 0.1 * uStrength.x;
    colour = vec4(uLine * a, a);
    return;
  }

  float lit = 0.5 + 0.5 * dot(n, normalize(vec3(-0.75, 0.5, 0.45)));
  float rim = pow(1.0 - facing, 2.6);
  // A slow band of light, travelling up the body as it works.
  float sweep = fract(uTime * 0.16) * 2.6 - 0.4;
  float band = exp(-pow((vHeight - sweep) / 0.085, 2.0)) * (0.16 + 0.5 * uEnergy);

  vec3 tint = mix(uLine, uHighlight, clamp(lit * 0.85 + band, 0.0, 1.0));
  float lineAlpha = lines * (0.13 + 0.68 * lit * lit * lit + 0.35 * band + 0.12 * uEnergy);
  lineAlpha += u * w * 0.25 * lit;
  float rimAlpha = rim * (0.55 + 0.25 * uEnergy);
  float a = clamp((lineAlpha + rimAlpha) * uStrength.x, 0.0, 1.0);
  float fill = uStrength.z * (0.1 + 0.9 * lit * lit) * (1.0 + band);
  vec3 rgb = tint * a + uGlow * fill * (1.0 - a);
  colour = vec4(rgb, a + fill * (1.0 - a));
}`;

/* The plate it stands on: a goniometer dial, marked every ten degrees. */
const FLOOR_VERTEX = `#version 300 es
layout(location=0) in vec2 aCorner;
uniform mat4 uView;
out vec2 vPoint;
void main() {
  vPoint = aCorner;
  gl_Position = uView * vec4(aCorner.x * 0.62, 0.0, aCorner.y * 0.62, 1.0);
}`;
const FLOOR_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vPoint;
uniform float uPixel, uEnergy;
uniform vec3 uLine, uShadow;
uniform vec4 uStrength;
out vec4 colour;
void main() {
  float r = length(vPoint);
  float d = fwidth(r);
  float ring = 1.0 - smoothstep(0.3 * uPixel, 0.3 * uPixel + 1.2, abs(r - 0.82) / d);
  float step10 = degrees(atan(vPoint.y, vPoint.x)) / 10.0;
  float near = round(step10);
  float inner = mod(near, 3.0) == 0.0 ? 0.73 : 0.775;
  float across = abs(step10 - near) * radians(10.0) * r;
  float width = max(length(fwidth(vPoint)) * 0.6, 0.002);
  float tick = (1.0 - smoothstep(width * 0.5, width * 1.6, across)) * step(inner, r) * step(r, 0.82);
  float mark = max(ring, tick) * (0.3 + 0.25 * uEnergy) * uStrength.x;
  float pool = exp(-r * r * 5.5) * uStrength.w * (1.0 - smoothstep(0.7, 1.0, r));
  colour = vec4(uLine * mark + uShadow * pool * (1.0 - mark), mark + pool * (1.0 - mark));
}`;

/* The range each arm has covered, measured as the live session measures it. */
const ARC_VERTEX = `#version 300 es
layout(location=0) in vec3 aArc; // along, across, side
uniform mat4 uView, uChest;
uniform vec2 uAngle;
uniform vec3 uShoulder;
out float vDegrees;
out float vAcross;
out float vShown;
void main() {
  float reach = aArc.z > 0.0 ? uAngle.x : uAngle.y;
  float start = radians(11.0);
  float angle = mix(start, max(reach, start), aArc.x);
  float r = mix(0.785, 0.825, aArc.y);
  vec3 p = vec3(uShoulder.x * aArc.z, uShoulder.y, uShoulder.z)
    + vec3(aArc.z * sin(angle), -cos(angle), 0.0) * r;
  vDegrees = degrees(angle);
  vAcross = aArc.y;
  vShown = smoothstep(radians(18.0), radians(55.0), reach);
  gl_Position = uView * uChest * vec4(p, 1.0);
}`;
const ARC_FRAGMENT = `#version 300 es
precision highp float;
in float vDegrees;
in float vAcross;
in float vShown;
uniform vec3 uHighlight;
uniform vec4 uStrength;
uniform float uPixel;
out vec4 colour;
void main() {
  float edge = 1.0 - smoothstep(0.4 * uPixel, 0.4 * uPixel + 1.0, vAcross / max(fwidth(vAcross), 1e-5));
  float t = vDegrees / 10.0;
  float near = round(t);
  float reach = mod(near, 3.0) == 0.0 ? 1.0 : 0.55;
  float tick = (1.0 - smoothstep(0.3 * uPixel, 0.3 * uPixel + 1.0, abs(t - near) / max(fwidth(t), 1e-5))) * step(vAcross, reach);
  float a = max(edge, tick) * vShown * 0.5 * uStrength.x;
  colour = vec4(uHighlight * a, a);
}`;

const MOTE_VERTEX = `#version 300 es
layout(location=0) in vec4 aSeed;
uniform mat4 uView;
uniform float uTime, uPixel;
out float vAlpha;
void main() {
  float life = fract(aSeed.w + uTime * mix(0.02, 0.045, aSeed.y));
  float angle = aSeed.x * 6.2832 + uTime * 0.06;
  float r = mix(0.32, 0.72, aSeed.z);
  gl_Position = uView * vec4(cos(angle) * r, life * 2.0, sin(angle) * r, 1.0);
  gl_PointSize = mix(1.6, 3.0, aSeed.y) * uPixel;
  vAlpha = smoothstep(0.0, 0.2, life) * (1.0 - smoothstep(0.65, 1.0, life));
}`;
const MOTE_FRAGMENT = `#version 300 es
precision mediump float;
in float vAlpha;
uniform vec3 uHighlight;
uniform vec4 uStrength;
out vec4 colour;
void main() {
  float a = (1.0 - smoothstep(0.2, 0.5, length(gl_PointCoord - 0.5))) * vAlpha * 0.42 * uStrength.x;
  colour = vec4(uHighlight * a, a);
}`;

interface Program {
  handle: WebGLProgram;
  at: (name: string) => WebGLUniformLocation | null;
}

const ARC_STEPS = 72;
const MOTES = 34;

export class FigureRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly body: Program;
  private readonly floor: Program;
  private readonly arc: Program;
  private readonly mote: Program;
  private readonly arrays: WebGLVertexArrayObject[] = [];
  private readonly buffers: WebGLBuffer[] = [];
  private readonly indexCount: number;
  private pixel = 1;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    mesh: BodyMesh,
  ) {
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      powerPreference: 'low-power',
    });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;

    this.body = this.compile(BODY_VERTEX, BODY_FRAGMENT);
    this.floor = this.compile(FLOOR_VERTEX, FLOOR_FRAGMENT);
    this.arc = this.compile(ARC_VERTEX, ARC_FRAGMENT);
    this.mote = this.compile(MOTE_VERTEX, MOTE_FRAGMENT);

    this.indexCount = mesh.indices.length;
    this.upload(mesh.vertices, [3, 3, 2, 4, 2], FLOATS_PER_VERTEX);
    const elements = this.keep(gl.createBuffer());
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, elements);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);

    this.upload(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), [2], 2);

    const arc: number[] = [];
    for (const side of [1, -1]) {
      for (let i = 0; i < ARC_STEPS; i++) {
        const a = i / ARC_STEPS;
        const b = (i + 1) / ARC_STEPS;
        arc.push(a, 0, side, b, 0, side, a, 1, side);
        arc.push(b, 0, side, b, 1, side, a, 1, side);
      }
    }
    this.upload(new Float32Array(arc), [3], 3);

    // A fixed scatter, so the motes are the same on every visit.
    const seeds = Array.from({ length: MOTES * 4 }, (_, i) =>
      Math.abs((Math.sin(i * 12.9898 + 4.1) * 43758.5453) % 1),
    );
    this.upload(new Float32Array(seeds), [4], 4);
    gl.bindVertexArray(null);
  }

  /** Matches the drawing buffer to the element. Returns false when hidden. */
  resize(): boolean {
    const { clientWidth, clientHeight } = this.canvas;
    if (!clientWidth || !clientHeight) return false;
    this.pixel = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(clientWidth * this.pixel);
    const height = Math.round(clientHeight * this.pixel);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    return true;
  }

  draw(pose: Pose, seconds: number, palette: Palette): void {
    const { gl, canvas } = this;
    const view = viewProjection(canvas.width / canvas.height);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const begin = (program: Program, array: number) => {
      gl.useProgram(program.handle);
      gl.bindVertexArray(this.arrays[array] ?? null);
      gl.uniformMatrix4fv(program.at('uView'), false, view);
      gl.uniform1f(program.at('uTime'), seconds);
      gl.uniform1f(program.at('uEnergy'), pose.energy);
      gl.uniform1f(program.at('uPixel'), this.pixel);
      gl.uniform3fv(program.at('uLine'), palette.line);
      gl.uniform3fv(program.at('uHighlight'), palette.highlight);
      gl.uniform3fv(program.at('uGlow'), palette.glow);
      gl.uniform3fv(program.at('uShadow'), palette.shadow);
      gl.uniform4fv(program.at('uStrength'), palette.strength);
    };

    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    begin(this.floor, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    begin(this.arc, 2);
    gl.uniformMatrix4fv(
      this.arc.at('uChest'),
      false,
      pose.bones.subarray(BONE.chest * 16, BONE.chest * 16 + 16),
    );
    gl.uniform2fv(this.arc.at('uAngle'), pose.abduction);
    gl.uniform3fv(this.arc.at('uShoulder'), JOINT.shoulder);
    gl.drawArrays(gl.TRIANGLES, 0, ARC_STEPS * 12);

    begin(this.body, 0);
    gl.uniformMatrix4fv(this.body.at('uBones'), false, pose.bones);
    gl.uniform1f(this.body.at('uBreath'), pose.breath);
    const pass = (index: number, inflate: number) => {
      gl.uniform1i(this.body.at('uPass'), index);
      gl.uniform1f(this.body.at('uInflate'), inflate);
      gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
    };

    // Glow: a larger, softer body. MAX stops overlapping limbs adding up.
    gl.blendEquation(gl.MAX);
    pass(0, 0.05);
    pass(0, 0.022);
    gl.blendEquation(gl.FUNC_ADD);

    // The far side, faintly, then the near side over it.
    pass(1, 0);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.colorMask(false, false, false, false);
    pass(1, 0);
    gl.colorMask(true, true, true, true);
    gl.depthMask(false);
    pass(2, 0);

    begin(this.mote, 3);
    gl.drawArrays(gl.POINTS, 0, MOTES);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const { gl } = this;
    for (const array of this.arrays) gl.deleteVertexArray(array);
    for (const buffer of this.buffers) gl.deleteBuffer(buffer);
    for (const program of [this.body, this.floor, this.arc, this.mote]) {
      gl.deleteProgram(program.handle);
    }
  }

  private keep(buffer: WebGLBuffer): WebGLBuffer {
    this.buffers.push(buffer);
    return buffer;
  }

  /** One interleaved buffer in its own vertex array, left bound. */
  private upload(data: Float32Array, sizes: number[], stride: number): void {
    const { gl } = this;
    const array = gl.createVertexArray();
    this.arrays.push(array);
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.keep(gl.createBuffer()));
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    let offset = 0;
    sizes.forEach((size, location) => {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride * 4, offset);
      offset += size * 4;
    });
  }

  private compile(vertex: string, fragment: string): Program {
    const { gl } = this;
    const handle = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('Could not create a shader');
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(handle, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(handle);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(handle) ?? 'Shader failed to link');
    }
    const locations = new Map<string, WebGLUniformLocation | null>();
    return {
      handle,
      at: (name) => {
        if (!locations.has(name)) {
          locations.set(name, gl.getUniformLocation(handle, name));
        }
        return locations.get(name) ?? null;
      },
    };
  }
}
