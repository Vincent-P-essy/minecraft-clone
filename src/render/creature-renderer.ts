import * as THREE from "three";
import {
  type Creature,
  CREATURE_SPECIES,
  type Creatures,
  type CreatureSpecies,
} from "../game/creatures";
import { CREATURE_MODELS, type CreatureModel } from "./creature-models";
import { ATMOSPHERE, CLOUDS, OUTPUT } from "./shaders/common";
import { ACTOR_SHADOW_LAYER } from "./shadow-pass";
import {
  definesFor,
  type MaterialOptions,
  SHADOW_SAMPLING,
  type UniformMap,
} from "./terrain-material";

/** Draws the animals: one instanced mesh per species, so a whole herd is a
 * single draw call. The joints are turned in the vertex shader from a few
 * numbers per animal — nothing about a pose is computed on the CPU.
 *
 * Positions are uploaded relative to the camera, like the terrain's, so
 * nobody jitters far from the origin; the shadow pass uses the same
 * camera-relative space (see ShadowPass.matrix). */

const PIXEL = 1 / 16;

const POSE = /* glsl */ `
  in vec4 aColor;   // rgb, glow
  in vec3 aCell;    // position nudged inside the box, for the pixel grain
  in vec3 aPivot;
  in vec3 aJoint;   // joint, offset, coat
  in vec4 aPlace;   // camera-relative position, yaw
  in vec4 aGait;    // phase, stride, crouch, happy
  in vec4 aLook;    // head pitch, head yaw, scale, tint
  in vec3 aLight;   // sky, block light, snow coat

  uniform vec3 uBuild;  // leg length, waddle, bounce
  uniform float uTime;

  mat2 turn(float a) {
    float s = sin(a);
    float c = cos(a);
    return mat2(c, s, -s, c);
  }

  /** The vertex in camera-relative world space. */
  vec3 pose() {
    vec3 p = position;
    int joint = int(aJoint.x + 0.5);
    float side = aJoint.y;
    float stride = aGait.y;
    float crouch = aGait.z;
    float happy = aGait.w;
    float clock = uTime + aLook.w * 40.0;

    vec3 q = p - aPivot;
    if (joint == 2) {
      q.yz = turn(sin(aGait.x + side) * 0.62 * stride) * q.yz;
      q.y *= 1.0 - 0.8 * crouch;
    } else if (joint == 3) {
      q.xz = turn(sin(clock * mix(1.8, 16.0, happy)) * mix(0.12, 0.5, happy)) * q.xz;
    } else if (joint == 5) {
      float flap = happy * (0.7 + 0.5 * sin(clock * 24.0)) + 0.05 * stride;
      q.xy = turn(side * flap) * q.xy;
    } else if (joint == 4) {
      // A flick now and then, each ear in its own time.
      float flick = pow(max(sin(clock * 0.9 + side * 2.0), 0.0), 40.0);
      q.yz = turn(flick * 0.22 * sin(clock * 22.0)) * q.yz;
    }
    p = q + aPivot;
    if (joint == 1 || joint == 4) {
      vec3 h = p - uNeck;
      h.yz = turn(aLook.x) * h.yz;
      h.xz = turn(-aLook.y) * h.xz;
      p = h + uNeck;
    }

    // Breathing, bounce, the birds' roll, and lying down.
    p.y += sin(clock * 2.2) * 0.12 * smoothstep(2.0, 6.0, p.y);
    p.y += abs(sin(aGait.x * 0.5)) * stride * uBuild.z;
    p.xy = turn(sin(aGait.x) * uBuild.y * stride) * p.xy;
    p.y -= uBuild.x * 0.8 * crouch;

    p *= aLook.z * ${PIXEL.toString()};
    p.xz = turn(-aPlace.w) * p.xz;
    return p + aPlace.xyz;
  }
`;

const VERTEX = /* glsl */ `
  uniform vec3 uNeck;
  ${POSE}
  out vec3 vRel;
  out vec3 vCell;
  out vec4 vColor;
  out vec2 vLight;

  void main() {
    vRel = pose();
    vCell = aCell;
    // Individuals differ a little; snow-country ones wear white.
    vec3 color = aColor.rgb * mix(0.82, 1.12, aLook.w);
    color = mix(color, vec3(0.83, 0.86, 0.9), aJoint.z * aLight.z * 0.9);
    vColor = vec4(color, aColor.a);
    vLight = aLight.xy;
    gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * vRel, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  precision highp float;

  uniform vec3 uLightDir;
  uniform vec3 uLightColor;
  uniform vec3 uAmbientSky;
  uniform vec3 uAmbientGround;
  uniform vec3 uBlockLight;
  uniform float uMinAmbient;
  uniform float uShadowStrength;

  ${ATMOSPHERE}
  ${CLOUDS}
  ${OUTPUT}
  ${SHADOW_SAMPLING}

  in vec3 vRel;
  in vec3 vCell;
  in vec4 vColor;
  in vec2 vLight;
  out vec4 fragColor;

  void main() {
    // Boxes are flat, so the facet's own slope is its normal.
    vec3 n = normalize(cross(dFdx(vRel), dFdy(vRel)));

    // The same pixel grain the blocks have.
    vec3 cell = floor(vCell);
    float grain = fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
    vec3 albedo = vColor.rgb * (0.92 + 0.14 * grain);

    float skyVis = vLight.x * vLight.x;
    vec3 ambient = mix(uAmbientGround, uAmbientSky, n.y * 0.5 + 0.5) * skyVis;
    float skyShade = smoothstep(0.6, 1.0, vLight.x);
    #ifdef USE_SHADOWS
      float shadow = sampleShadow(vRel, n, skyShade);
    #else
      float shadow = skyShade;
    #endif
    shadow = mix(1.0, shadow, uShadowStrength) * cloudShadow(vRel + cameraPosition, uLightDir);
    // Fur wraps the light a little past the edge.
    float ndl = max((dot(n, uLightDir) + 0.25) / 1.25, 0.0);
    float blk = vLight.y;
    vec3 torch = uBlockLight * (blk * blk * blk * 1.7 + blk * 0.05);

    vec3 color = albedo * (ambient + uMinAmbient + uLightColor * ndl * shadow + torch);
    color += vColor.rgb * vColor.a * 1.6;
    color = applyFog(color, vRel);
    fragColor = outputColor(color, 1.0);
  }
`;

const DEPTH_VERTEX = /* glsl */ `
  uniform vec3 uNeck;
  uniform mat4 uShadowMatrix;
  ${POSE}
  void main() {
    // Straight to the shadow map's [0, 1] space, then back to clip space.
    vec4 p = uShadowMatrix * vec4(pose(), 1.0);
    gl_Position = vec4(p.xyz * 2.0 - 1.0, 1.0);
  }
`;

const DEPTH_FRAGMENT = /* glsl */ `
  precision highp float;
  out vec4 fragColor;
  void main() {
    fragColor = vec4(1.0);
  }
`;

const BLOB_VERTEX = /* glsl */ `
  in vec4 aBlob;  // camera-relative position, radius
  out vec2 vUv;
  void main() {
    vUv = position.xz;
    vec3 rel = aBlob.xyz + vec3(position.x, 0.0, position.z) * aBlob.w;
    gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * rel, 1.0);
  }
`;

const BLOB_FRAGMENT = /* glsl */ `
  precision highp float;
  in vec2 vUv;
  out vec4 fragColor;
  void main() {
    float a = (1.0 - smoothstep(0.35, 1.0, length(vUv))) * 0.42;
    if (a < 0.01) discard;
    fragColor = vec4(0.0, 0.0, 0.0, a);
  }
`;

const linear = (channel: number): number => Math.pow(channel / 255, 2.2);

/** Turns a model's boxes into one geometry with everything the vertex
 * shader needs to pose it. */
export function buildCreatureGeometry(model: CreatureModel): THREE.InstancedBufferGeometry {
  const vertices = model.boxes.length * 24;
  const position = new Float32Array(vertices * 3);
  const cell = new Float32Array(vertices * 3);
  const pivot = new Float32Array(vertices * 3);
  const joint = new Float32Array(vertices * 3);
  const color = new Float32Array(vertices * 4);
  const index: number[] = [];
  const unit = new THREE.BoxGeometry(1, 1, 1);
  const corners = unit.getAttribute("position");
  const faces = unit.getIndex();
  model.boxes.forEach((box, b) => {
    const base = b * 24;
    for (let i = 0; i < 24; i++) {
      const v = base + i;
      const corner = [corners.getX(i), corners.getY(i), corners.getZ(i)] as const;
      for (const axis of [0, 1, 2] as const) {
        const center = box.min[axis] + box.size[axis] / 2;
        position[v * 3 + axis] = center + corner[axis] * box.size[axis];
        // A whisker inside the surface, so a face lying exactly on the
        // pixel grid falls on one side of it.
        cell[v * 3 + axis] = center + corner[axis] * (box.size[axis] - 0.02);
      }
      pivot.set(box.pivot, v * 3);
      joint.set([box.joint, box.offset, box.coat ? 1 : 0], v * 3);
      color.set(
        [
          linear((box.color >> 16) & 255),
          linear((box.color >> 8) & 255),
          linear(box.color & 255),
          box.glow,
        ],
        v * 4,
      );
    }
    if (faces) for (let i = 0; i < faces.count; i++) index.push(base + faces.getX(i));
  });
  unit.dispose();
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("aCell", new THREE.BufferAttribute(cell, 3));
  geometry.setAttribute("aPivot", new THREE.BufferAttribute(pivot, 3));
  geometry.setAttribute("aJoint", new THREE.BufferAttribute(joint, 3));
  geometry.setAttribute("aColor", new THREE.BufferAttribute(color, 4));
  geometry.setIndex(index);
  geometry.instanceCount = 0;
  return geometry;
}

interface Herd {
  readonly geometry: THREE.InstancedBufferGeometry;
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  readonly caster: THREE.Mesh;
  readonly place: THREE.InstancedBufferAttribute;
  readonly gait: THREE.InstancedBufferAttribute;
  readonly look: THREE.InstancedBufferAttribute;
  readonly light: THREE.InstancedBufferAttribute;
}

export class CreatureRenderer {
  private readonly herds = new Map<CreatureSpecies, Herd>();
  private readonly capacity: number;
  private readonly blobs: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly blobPlace: THREE.InstancedBufferAttribute;
  private shadows: boolean;

  constructor(scene: THREE.Scene, shared: UniformMap, capacity: number, options: MaterialOptions) {
    this.capacity = capacity;
    this.shadows = options.shadows;
    for (const species of CREATURE_SPECIES) {
      const model = CREATURE_MODELS[species];
      const geometry = buildCreatureGeometry(model);
      const attribute = (name: string, size: number): THREE.InstancedBufferAttribute => {
        const buffer = new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size);
        buffer.setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute(name, buffer);
        return buffer;
      };
      const neck = model.boxes.find((box) => box.joint === 1)?.pivot ?? [0, 0, 0];
      const uniforms = {
        ...shared,
        uBuild: { value: new THREE.Vector3(model.legs, model.waddle, model.bounce) },
        uNeck: { value: new THREE.Vector3(...neck) },
      };
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.ShaderMaterial({
          glslVersion: THREE.GLSL3,
          uniforms,
          defines: definesFor(options),
          vertexShader: VERTEX,
          fragmentShader: FRAGMENT,
        }),
      );
      const caster = new THREE.Mesh(
        geometry,
        new THREE.ShaderMaterial({
          glslVersion: THREE.GLSL3,
          uniforms,
          vertexShader: DEPTH_VERTEX,
          fragmentShader: DEPTH_FRAGMENT,
          colorWrite: false,
        }),
      );
      caster.layers.set(ACTOR_SHADOW_LAYER);
      for (const m of [mesh, caster]) {
        m.frustumCulled = false; // placed by the shader, not by a matrix
        m.matrixAutoUpdate = false;
        m.visible = false;
        scene.add(m);
      }
      this.herds.set(species, {
        geometry,
        mesh,
        caster,
        place: attribute("aPlace", 4),
        gait: attribute("aGait", 4),
        look: attribute("aLook", 4),
        light: attribute("aLight", 3),
      });
    }

    // Without a shadow map, a soft dark disc keeps feet on the ground.
    const disc = new THREE.InstancedBufferGeometry();
    disc.setAttribute(
      "position",
      new THREE.Float32BufferAttribute([-1, 0, -1, -1, 0, 1, 1, 0, 1, 1, 0, -1], 3),
    );
    disc.setIndex([0, 1, 2, 0, 2, 3]);
    this.blobPlace = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    this.blobPlace.setUsage(THREE.DynamicDrawUsage);
    disc.setAttribute("aBlob", this.blobPlace);
    disc.instanceCount = 0;
    this.blobs = new THREE.Mesh(
      disc,
      new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: BLOB_VERTEX,
        fragmentShader: BLOB_FRAGMENT,
        transparent: true,
        depthWrite: false,
      }),
    );
    this.blobs.frustumCulled = false;
    this.blobs.visible = false;
    this.blobs.renderOrder = 5;
    scene.add(this.blobs);
  }

  /** Match the renderer's output and shadows after a quality change. */
  setOptions(options: MaterialOptions): void {
    this.shadows = options.shadows;
    for (const { mesh } of this.herds.values()) {
      mesh.material.defines = definesFor(options);
      mesh.material.needsUpdate = true;
    }
  }

  /** Uploads where everybody is. Call after the camera has moved. */
  update(creatures: Creatures, camera: THREE.Vector3): void {
    const counts = new Map<CreatureSpecies, number>();
    let blobs = 0;
    for (const c of creatures.list) {
      const herd = this.herds.get(c.species);
      const i = counts.get(c.species) ?? 0;
      if (!herd || i >= this.capacity) continue;
      counts.set(c.species, i + 1);
      this.write(herd, i, c, camera);
      if (!this.shadows && c.onGround && blobs < this.capacity) {
        const radius = (CREATURE_MODELS[c.species].legs > 5 ? 0.6 : 0.42) * c.size * c.presence;
        this.blobPlace.setXYZW(
          blobs++,
          c.x - camera.x,
          c.y + 0.02 - camera.y,
          c.z - camera.z,
          radius,
        );
      }
    }
    for (const [species, herd] of this.herds) {
      const count = counts.get(species) ?? 0;
      herd.geometry.instanceCount = count;
      herd.mesh.visible = count > 0;
      herd.caster.visible = count > 0;
      if (count === 0) continue;
      for (const buffer of [herd.place, herd.gait, herd.look, herd.light]) {
        buffer.needsUpdate = true;
      }
    }
    this.blobs.geometry.instanceCount = blobs;
    this.blobs.visible = blobs > 0;
    this.blobPlace.needsUpdate = blobs > 0;
  }

  private write(herd: Herd, i: number, c: Creature, camera: THREE.Vector3): void {
    herd.place.setXYZW(i, c.x - camera.x, c.y - camera.y, c.z - camera.z, c.yaw);
    herd.gait.setXYZW(i, c.phase, c.stride, c.crouch, Math.min(1, c.happy * 2));
    // Arrivals and departures grow and shrink with a little ease.
    const grown = c.presence * c.presence * (3 - 2 * c.presence);
    herd.look.setXYZW(i, c.headPitch, c.headYaw, c.size * Math.max(grown, 0.001), c.tint);
    herd.light.setXYZ(i, c.sky, c.glow, c.snowy ? 1 : 0);
  }
}
