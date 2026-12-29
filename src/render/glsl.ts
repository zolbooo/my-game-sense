import * as THREE from 'three'

const SIZE = 64
/** One small block of random values, repeated through space. A texture read costs a tenth of computing the same noise. */
function grains(): THREE.Data3DTexture {
  const d = new Uint8Array(SIZE ** 3)
  for (let i = 0, s = 1; i < d.length; i++) { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x6d2b79f5; d[i] = (s >>> 12) & 255 }
  const t = new THREE.Data3DTexture(d, SIZE, SIZE, SIZE)
  t.format = THREE.RedFormat
  t.minFilter = t.magFilter = THREE.LinearFilter
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping
  t.needsUpdate = true
  return t
}
/** Every shader that includes NOISE needs this in its uniforms. */
export const NOISE_UNIFORMS = { uNoise: { value: grains() } }

/** Value noise shared by the smoke, sky, chalk and surface shaders. */
export const NOISE = /* glsl */`
uniform sampler3D uNoise;
// One random value for each whole-numbered cell.
float grain(vec3 cell) { return texelFetch(uNoise, ivec3(cell) & ${SIZE - 1}, 0).r; }
float noise3(vec3 p) {
  vec3 i = floor(p), f = p - i;
  return textureLod(uNoise, (i + f * f * (3.0 - 2.0 * f) + 0.5) / ${SIZE}.0, 0.0).r;
}
float fbm3(vec3 p) { return noise3(p) * 0.55 + noise3(p * 2.13 + 7.1) * 0.29 + noise3(p * 4.31 + 3.7) * 0.16; }
`

/** The scene's fog, for shaders of our own too. Colours there are already display colours. */
export const HAZE = { color: '#ccd4d9', near: 28, far: 190 }
