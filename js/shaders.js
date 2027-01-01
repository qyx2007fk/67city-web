import * as THREE from "three";

/**
 * 67city V7.2 High-Fidelity WebGL2 Procedural & 1K PBR Normal-Mapped Shader Engine
 *  - Dual-Layer Cinema Curtain Wall Glass (Oil-Canning normal micro-variation + Real Sky Reflections + 12:1 Night Ribbons)
 *  - World-Position Anti-Clone "万家灯火" Residential Shader
 *  - 42km Stratified Mountain-Sea Terrain with 1024px Poly Haven Grass & Alpine Granite Normal Relief
 *  - Deep Sapphire Ocean with 3-Octave Animated Wave Normals reflecting real Sky PMREM!
 *  - StarSphere Aurora Cyber-LED Dome
 *  - World-Space 1024px Diffuse + Tangent-Free Normal-Mapped Poly Haven PBR (Asphalt, Granite, Paving, Concrete, Wood, Brick, Metal)
 */

export class CityShaderEngine {
  constructor(materialsManifest, texturesManifest) {
    this.manifest = materialsManifest || {};
    this.texturesMeta = texturesManifest || {};
    this.sharedUniforms = {
      uNightFactor: { value: 0.0 },
      uTime: { value: 0.0 },
      uSunDir: { value: new THREE.Vector3(0.6, 0.45, 0.65).normalize() },
    };

    this.pbrTextures = new Map();
    this.pbrNormals = new Map();
    this.materialCache = new Map();
    this.dayNightMats = [];
    this.terrainMat = null;
    this.oceanMat = null;
    this.proxyWanjiaMat = null;
    this.texLoader = new THREE.TextureLoader();
  }

  async preloadSharedTextures() {
    const entries = Object.entries(this.texturesMeta);
    await Promise.all(entries.map(async ([assetId, files]) => {
      const jobs = [];
      if (files.diff) {
        jobs.push(
          this.texLoader.loadAsync(files.diff).then((tex) => {
            tex.wrapS = THREE.RepeatWrapping;
            tex.wrapT = THREE.RepeatWrapping;
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.anisotropy = 8;
            this.pbrTextures.set(assetId, tex);
          }).catch((e) => console.warn("[Shaders] Diff load failed:", assetId, e))
        );
      }
      if (files.nor) {
        jobs.push(
          this.texLoader.loadAsync(files.nor).then((tex) => {
            tex.wrapS = THREE.RepeatWrapping;
            tex.wrapT = THREE.RepeatWrapping;
            tex.colorSpace = THREE.NoColorSpace;
            tex.anisotropy = 4;
            this.pbrNormals.set(assetId, tex);
          }).catch((e) => console.warn("[Shaders] Normal load failed:", assetId, e))
        );
      }
      await Promise.all(jobs);
    }));
  }

  createWanjiaProxyMaterial() {
    if (this.proxyWanjiaMat) return this.proxyWanjiaMat;
    this.proxyWanjiaMat = this._buildWanjiaMaterial({
      name: "Mat_City67_FarProxy_Wanjia",
      baseColor: [0.54, 0.52, 0.49],
      litThresh: 0.56,
    });
    return this.proxyWanjiaMat;
  }

  setNightFactor(val) {
    const nf = THREE.MathUtils.clamp(val, 0, 1);
    this.sharedUniforms.uNightFactor.value = nf;
    for (const entry of this.dayNightMats) {
      const { mat, dayEm, nightEm, nightOnlyAlpha } = entry;
      mat.emissiveIntensity = THREE.MathUtils.lerp(dayEm, nightEm, nf);
      if (nightOnlyAlpha) {
        mat.opacity = THREE.MathUtils.smoothstep(nf, 0.08, 0.45);
        mat.visible = nf > 0.05;
      }
    }
  }

  setSunDirection(vec3) {
    this.sharedUniforms.uSunDir.value.copy(vec3).normalize();
  }

  update(elapsedSec) {
    this.sharedUniforms.uTime.value = elapsedSec;
  }

  setPlanningXray(enabled) {
    if (this.terrainMat) {
      this.terrainMat.transparent = enabled;
      this.terrainMat.opacity = enabled ? 0.32 : 1.0;
      this.terrainMat.depthWrite = !enabled;
      this.terrainMat.needsUpdate = true;
    }
    if (this.oceanMat) {
      this.oceanMat.transparent = enabled;
      this.oceanMat.opacity = enabled ? 0.45 : 1.0;
      this.oceanMat.needsUpdate = true;
    }
  }

  lookupMeta(matName) {
    if (!matName) return null;
    if (this.manifest[matName]) return this.manifest[matName];
    const clean = matName.replace(/\.\d+$/, "");
    if (this.manifest[clean]) return this.manifest[clean];
    return null;
  }

  upgradeObjectMaterials(root) {
    root.traverse((node) => {
      if (!node.isMesh || !node.material) return;
      if (Array.isArray(node.material)) {
        node.material = node.material.map((m) => this.upgradeMaterial(m));
      } else {
        node.material = this.upgradeMaterial(node.material);
      }
    });
  }

  upgradeMaterial(origMat) {
    if (!origMat || !origMat.name) return origMat;
    const meta = this.lookupMeta(origMat.name);
    if (!meta) return origMat;

    if (meta.type === "uv_textured") {
      origMat.envMapIntensity = 1.15;
      return origMat;
    }

    const cacheKey = meta.name;
    if (this.materialCache.has(cacheKey)) {
      return this.materialCache.get(cacheKey);
    }

    let mat;
    switch (meta.type) {
      case "terrain_stratified":
        mat = this._buildTerrainMaterial();
        this.terrainMat = mat;
        break;
      case "ocean_sapphire":
        mat = this._buildOceanMaterial();
        this.oceanMat = mat;
        break;
      case "curtain_glass":
        mat = this._buildCurtainGlassMaterial(meta);
        break;
      case "wanjia":
        mat = this._buildWanjiaMaterial(meta);
        break;
      case "starsphere_led":
        mat = this._buildStarSphereMaterial(meta);
        break;
      case "daynight_emissive":
        mat = this._buildDayNightEmissiveMaterial(meta);
        break;
      case "clear_glass":
        mat = this._buildClearGlassMaterial(meta);
        break;
      case "pbr_box":
        mat = this._buildPbrTriplanarMaterial(meta);
        break;
      default:
        mat = this._buildSimpleMaterial(meta);
        break;
    }

    mat.name = origMat.name;
    this.materialCache.set(cacheKey, mat);
    return mat;
  }

  _injectWorldPosVertex(shader) {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vCityWorldPos;
        varying vec3 vCityWorldNormal;`
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vec4 cityWp = vec4(transformed, 1.0);
        vec3 cityWn = objectNormal;
        #ifdef USE_INSTANCING
          cityWp = instanceMatrix * cityWp;
          cityWn = mat3(instanceMatrix) * cityWn;
        #endif
        cityWp = modelMatrix * cityWp;
        vCityWorldPos = cityWp.xyz;
        vCityWorldNormal = normalize(mat3(modelMatrix) * cityWn);`
      );
  }

  _glslNoiseHelpers() {
    return `
      varying vec3 vCityWorldPos;
      varying vec3 vCityWorldNormal;

      float cityHash31(vec3 p) {
        p = fract(p * vec3(443.8975, 397.2973, 491.1871));
        p += dot(p, p.yxz + 19.19);
        return fract((p.x + p.y) * p.z);
      }

      float cityHash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      float cityNoise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = cityHash21(i);
        float b = cityHash21(i + vec2(1.0, 0.0));
        float c = cityHash21(i + vec2(0.0, 1.0));
        float d = cityHash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float cityFbm2(vec2 p) {
        float v = 0.0;
        float amp = 0.5;
        for (int i = 0; i < 3; i++) {
          v += amp * cityNoise2(p);
          p = p * 2.04 + vec2(17.3, -11.7);
          amp *= 0.5;
        }
        return v;
      }

      // Fast adaptive planar/triplanar sample (1 tap on 90% of horizontal/vertical surfaces!)
      vec3 cityTriplanar(sampler2D tex, vec3 wp, vec3 wn, float sc) {
        vec3 an = abs(wn);
        if (an.y > 0.72) return texture2D(tex, wp.xz * sc).rgb;
        if (an.x > 0.72) return texture2D(tex, wp.zy * sc).rgb;
        if (an.z > 0.72) return texture2D(tex, wp.xy * sc).rgb;
        vec3 blend = an * an;
        blend /= max(blend.x + blend.y + blend.z, 0.0001);
        return texture2D(tex, wp.zy * sc).rgb * blend.x
             + texture2D(tex, wp.xz * sc).rgb * blend.y
             + texture2D(tex, wp.xy * sc).rgb * blend.z;
      }

      // Tangent-free world-space normal perturbation from a standard OpenGL normal map!
      vec3 cityWorldNormalPerturb(sampler2D norTex, vec3 wp, vec3 wn, float sc, float strength) {
        vec3 an = abs(wn);
        vec3 nm;
        vec3 delta;
        if (an.y >= an.x && an.y >= an.z) {
          nm = texture2D(norTex, wp.xz * sc).rgb * 2.0 - 1.0;
          delta = vec3(nm.x, 0.0, nm.y);
        } else if (an.x >= an.z) {
          nm = texture2D(norTex, wp.zy * sc).rgb * 2.0 - 1.0;
          delta = vec3(0.0, nm.y, nm.x);
        } else {
          nm = texture2D(norTex, wp.xy * sc).rgb * 2.0 - 1.0;
          delta = vec3(nm.x, nm.y, 0.0);
        }
        return delta * strength;
      }
    `;
  }

  // 1) Dual-layer Cinema Curtain Wall Glass (Oil-Canning Normal + Real Sky Reflection + 12:1 Night Ribbons!)
  _buildCurtainGlassMaterial(meta) {
    const tint = meta.baseColor || [0.14, 0.28, 0.42];
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(tint[0], tint[1], tint[2]),
      metalness: 0.58,
      roughness: 0.06,
      envMapIntensity: 1.85,
    });
    const floorH = meta.floorH || 4.2;
    const seedOff = meta.seedOff || 0.0;
    const uNight = this.sharedUniforms.uNightFactor;
    const uSunDir = this.sharedUniforms.uSunDir;

    mat.customProgramCacheKey = () => `city67_curtain_hd_${floorH}_${seedOff}`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uNightFactor = uNight;
      shader.uniforms.uSunDir = uSunDir;
      shader.uniforms.uGlassTint = { value: new THREE.Color(tint[0], tint[1], tint[2]) };
      shader.uniforms.uFloorH = { value: floorH };
      shader.uniforms.uSeedOff = { value: seedOff };

      this._injectWorldPosVertex(shader);

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform float uNightFactor;
          uniform vec3 uSunDir;
          uniform vec3 uGlassTint;
          uniform float uFloorH;
          uniform float uSeedOff;
          ${this._glslNoiseHelpers()}`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          float cU = vCityWorldPos.x - vCityWorldPos.z;
          float cZ = vCityWorldPos.y;
          float divZ = cZ / uFloorH;
          float fracZ = fract(divZ);
          float paneU = floor(cU * 0.5);
          float paneF = floor(divZ);
          float paneHash = cityHash31(vec3(paneU, paneF, uSeedOff));

          // Crisp dark structural spandrel beam + parallax interior depth + half-drawn venetian blinds
          float spandrel = smoothstep(0.10, 0.22, fracZ) * (1.0 - smoothstep(0.84, 0.94, fracZ));
          float mullionV = smoothstep(0.04, 0.09, fract(cU * 0.5)) * (1.0 - smoothstep(0.91, 0.96, fract(cU * 0.5)));
          float paneMask = spandrel * mullionV;

          vec3 interiorCol = mix(vec3(0.018, 0.024, 0.036), uGlassTint * 0.56, paneMask);
          float blindMask = step(mix(0.46, 0.92, paneHash), fracZ) * (0.5 + 0.5 * sin(cZ * 18.0)) * paneMask;
          interiorCol = mix(interiorCol, vec3(0.32, 0.35, 0.40), blindMask * 0.26);

          // Grazing Fresnel reflection + subtle vertical canyon AO
          vec3 viewDirW = normalize(cameraPosition - vCityWorldPos);
          float fres = pow(1.0 - clamp(abs(dot(normalize(vCityWorldNormal), viewDirW)), 0.0, 1.0), 2.5);
          vec3 glassBase = mix(interiorCol, uGlassTint * 0.95, clamp(0.24 + fres * 0.70, 0.0, 1.0));
          float canyonAO = mix(0.74, 1.06, smoothstep(0.0, 110.0, vCityWorldPos.y));
          glassBase *= (0.90 + 0.18 * paneHash) * canyonAO;

          diffuseColor.rgb = mix(glassBase, vec3(0.012, 0.022, 0.042), uNightFactor * 0.88);`
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
          {
            // Real architectural glass Oil-Canning per-pane micro-normal distortion!
            float cU = vCityWorldPos.x - vCityWorldPos.z;
            float divZ = vCityWorldPos.y / uFloorH;
            vec3 pCell = vec3(floor(cU * 0.5), floor(divZ), uSeedOff);
            float h1 = cityHash31(pCell) - 0.5;
            float h2 = cityHash31(pCell + vec3(19.7, 3.1, 7.3)) - 0.5;
            float bow = (cityNoise2(vCityWorldPos.xz * 0.12 + vec2(0.0, vCityWorldPos.y * 0.12)) - 0.5);
            vec3 oilWorld = vec3(h1 * 0.055 + bow * 0.03, h2 * 0.045, h1 * 0.055);
            normal = normalize(normal + mat3(viewMatrix) * oilWorld);
          }`
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          {
            float cU = vCityWorldPos.x - vCityWorldPos.z;
            float divZ = vCityWorldPos.y / uFloorH;
            float fracZ = fract(divZ);
            float suiteId = floor((cU + uSeedOff) / 22.0);
            float floorId = floor(divZ);
            float suiteRand = cityHash31(vec3(suiteId, floorId, uSeedOff + 7.13));
            float isLit = step(0.64, suiteRand);
            float vertMask = 1.0 - smoothstep(0.65, 0.85, abs(vCityWorldNormal.y));
            float band = smoothstep(0.38, 0.48, fracZ) * (1.0 - smoothstep(0.72, 0.82, fracZ));
            float emStr = mix(0.58, 1.18, clamp((suiteRand - 0.64) / 0.36, 0.0, 1.0));
            vec3 warmAmb = vec3(1.00, 0.72, 0.40);
            vec3 warmNeu = vec3(1.00, 0.88, 0.66);
            vec3 coolWh  = vec3(0.88, 0.94, 1.00);
            float ctT = clamp((suiteRand - 0.64) / 0.36, 0.0, 1.0);
            vec3 emCol = ctT < 0.55
              ? mix(warmAmb, warmNeu, ctT / 0.55)
              : mix(warmNeu, coolWh, (ctT - 0.55) / 0.45);
            totalEmissiveRadiance += emCol * (isLit * band * vertMask * emStr * uNightFactor);
          }`
        );
    };
    return mat;
  }

  // 2) World-Position Anti-Clone "万家灯火" Residential Shader
  _buildWanjiaMaterial(meta) {
    const wall = meta.baseColor || [0.76, 0.72, 0.65];
    const litThresh = meta.litThresh || 0.56;
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(wall[0], wall[1], wall[2]),
      metalness: 0.04,
      roughness: 0.65,
      envMapIntensity: 0.9,
    });
    const uNight = this.sharedUniforms.uNightFactor;

    mat.customProgramCacheKey = () => `city67_wanjia_hd_${litThresh}`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uNightFactor = uNight;
      shader.uniforms.uWallTint = { value: new THREE.Color(wall[0], wall[1], wall[2]) };
      shader.uniforms.uLitThresh = { value: litThresh };

      this._injectWorldPosVertex(shader);

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform float uNightFactor;
          uniform vec3 uWallTint;
          uniform float uLitThresh;
          ${this._glslNoiseHelpers()}`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          float wU = (vCityWorldPos.x - vCityWorldPos.z) / 5.4;
          float wZ = vCityWorldPos.y / 3.2;
          float fu = fract(wU);
          float fz = fract(wZ);
          float vertMask = 1.0 - smoothstep(0.60, 0.85, abs(vCityWorldNormal.y));
          float winMask = step(0.14, fu) * step(fu, 0.86) * step(0.26, fz) * step(fz, 0.76) * vertMask;
          // Recessed balcony horizontal shadow ledge below each floor
          float ledgeShadow = 1.0 - 0.18 * step(0.0, fz) * step(fz, 0.14) * vertMask;
          vec2 bldCell = floor(vec2(vCityWorldPos.x, -vCityWorldPos.z) / 28.0);
          float bldVar = cityHash21(bldCell);
          float groundAO = mix(0.74, 1.03, smoothstep(0.0, 28.0, vCityWorldPos.y));
          vec3 variedWall = uWallTint * (0.86 + 0.26 * bldVar) * groundAO * ledgeShadow;
          vec3 winGlass = vec3(0.04, 0.07, 0.11);
          diffuseColor.rgb = mix(variedWall, winGlass, winMask);`
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
          {
            float wU = (vCityWorldPos.x - vCityWorldPos.z) / 5.4;
            float wZ = vCityWorldPos.y / 3.2;
            float vertMask = 1.0 - smoothstep(0.60, 0.85, abs(vCityWorldNormal.y));
            float winMask = step(0.14, fract(wU)) * step(fract(wU), 0.86) * step(0.26, fract(wZ)) * step(fract(wZ), 0.76) * vertMask;
            roughnessFactor = mix(0.78, 0.08, winMask);
          }`
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          {
            float wU = (vCityWorldPos.x - vCityWorldPos.z) / 5.4;
            float wZ = vCityWorldPos.y / 3.2;
            float vertMask = 1.0 - smoothstep(0.60, 0.85, abs(vCityWorldNormal.y));
            float winMask = step(0.14, fract(wU)) * step(fract(wU), 0.86) * step(0.26, fract(wZ)) * step(fract(wZ), 0.76) * vertMask;

            vec2 bldCell = floor(vec2(vCityWorldPos.x, -vCityWorldPos.z) / 26.0);
            float bldOcc = mix(clamp(uLitThresh - 0.06, 0.42, 0.68), clamp(uLitThresh + 0.16, 0.60, 0.80), cityHash21(bldCell));
            float winRand = cityHash31(vec3(floor(wU), floor(wZ), bldCell.x * 1.37 + bldCell.y * 2.19));
            float isLit = step(bldOcc, winRand);

            float t = clamp((winRand - bldOcc) / max(0.01, 1.0 - bldOcc), 0.0, 1.0);
            vec3 cAmb = vec3(1.00, 0.56, 0.18);
            vec3 cCrm = vec3(1.00, 0.78, 0.44);
            vec3 cWht = vec3(0.90, 0.94, 1.00);
            vec3 cTv  = vec3(0.48, 0.74, 1.00);
            vec3 homeCol = t < 0.55
              ? mix(cAmb, cCrm, t / 0.55)
              : (t < 0.92 ? mix(cCrm, cWht, (t - 0.55) / 0.37) : mix(cWht, cTv, (t - 0.92) / 0.08));

            float str = mix(0.65, 1.85, t);
            totalEmissiveRadiance += homeCol * (winMask * isLit * str * uNightFactor);
          }`
        );
    };
    return mat;
  }

  // 3) 42km Continuous Stratified Mountain-Sea Terrain with 1K Diffuse + Normal Relief!
  _buildTerrainMaterial() {
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.88,
      metalness: 0.0,
    });
    const grassTex = this.pbrTextures.get("grass_ground");
    const rockTex = this.pbrTextures.get("granite_wall");
    const urbanTex = this.pbrTextures.get("brushed_concrete_03");
    const grassNor = this.pbrNormals.get("grass_ground");
    const rockNor = this.pbrNormals.get("granite_wall");

    mat.customProgramCacheKey = () => "city67_terrain_1k_normal_v2";
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uGrassMap = { value: grassTex };
      shader.uniforms.uRockMap = { value: rockTex };
      shader.uniforms.uUrbanMap = { value: urbanTex };
      shader.uniforms.uGrassNor = { value: grassNor };
      shader.uniforms.uRockNor = { value: rockNor };
      shader.uniforms.uHasMaps = { value: (grassTex && rockTex && urbanTex) ? 1.0 : 0.0 };
      shader.uniforms.uHasNors = { value: (grassNor && rockNor) ? 1.0 : 0.0 };

      this._injectWorldPosVertex(shader);

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform sampler2D uGrassMap;
          uniform sampler2D uRockMap;
          uniform sampler2D uUrbanMap;
          uniform sampler2D uGrassNor;
          uniform sampler2D uRockNor;
          uniform float uHasMaps;
          uniform float uHasNors;
          ${this._glslNoiseHelpers()}`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          {
            float blX = vCityWorldPos.x;
            float blY = -vCityWorldPos.z;
            float blZ = vCityWorldPos.y;
            float upN = clamp(vCityWorldNormal.y, 0.0, 1.0);

            float nMac = cityFbm2(vec2(blX, blY) * 0.00055);
            float nMed = cityNoise2(vec2(blX, blY) * 0.0038 + vec2(4.2, -7.1));
            float nFac = clamp(nMac * 0.65 + nMed * 0.48, 0.0, 1.0);

            vec3 grassCol = vec3(0.16, 0.34, 0.14);
            vec3 rockCol = vec3(0.26, 0.27, 0.29);
            vec3 urbCol = vec3(0.42, 0.43, 0.45);
            if (uHasMaps > 0.5) {
              vec3 tg = texture2D(uGrassMap, vec2(blX, blY) * 0.0085).rgb;
              vec3 tr = texture2D(uRockMap, vec2(blX, blY) * 0.0075).rgb;
              vec3 tu = texture2D(uUrbanMap, vec2(blX, blY) * 0.016).rgb;
              grassCol = tg * vec3(0.54, 0.90, 0.44);
              rockCol = tr * vec3(0.42, 0.43, 0.46);
              urbCol = tu * vec3(0.68, 0.69, 0.71);
            }
            vec3 meadowTint = mix(vec3(0.30, 0.56, 0.24), vec3(0.76, 0.98, 0.56), nFac);
            grassCol *= meadowTint;

            float slopeRock = smoothstep(0.93, 0.76, upN);
            float highRock = smoothstep(215.0, 315.0, blZ) * 0.85;
            float rockFac = max(slopeRock, highRock);
            vec3 landCol = mix(grassCol, rockCol, rockFac);

            float rx = blX / 15800.0;
            float ry = blY / 11200.0;
            float r2 = rx * rx + ry * ry;
            float inEll = 1.0 - smoothstep(0.78, 1.12, r2);
            float lowAlt = 1.0 - smoothstep(21.0, 34.0, blZ);
            float outAxis = smoothstep(165.0, 215.0, abs(blX));
            float urbMask = inEll * lowAlt * outAxis;
            landCol = mix(landCol, urbCol, urbMask);

            float sandMask = (1.0 - smoothstep(-0.35, 0.65, blZ)) * (1.0 - urbMask) * 0.88;
            vec3 finalTerr = mix(landCol, vec3(0.64, 0.56, 0.40), sandMask);

            float seabed = smoothstep(-0.5, -5.0, blZ);
            finalTerr = mix(finalTerr, vec3(0.04, 0.10, 0.15), seabed * 0.75);

            diffuseColor.rgb = finalTerr;
          }`
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
          if (uHasNors > 0.5) {
            float blZ = vCityWorldPos.y;
            float upN = clamp(vCityWorldNormal.y, 0.0, 1.0);
            float rockFac = max(smoothstep(0.93, 0.76, upN), smoothstep(215.0, 315.0, blZ) * 0.85);
            vec3 gn = cityWorldNormalPerturb(uGrassNor, vCityWorldPos, vCityWorldNormal, 0.0085, 0.45);
            vec3 rn = cityWorldNormalPerturb(uRockNor,  vCityWorldPos, vCityWorldNormal, 0.0075, 0.85);
            vec3 terrPerturb = mix(gn, rn, rockFac);
            normal = normalize(normal + mat3(viewMatrix) * terrPerturb);
          }`
        );
    };
    return mat;
  }

  // 4) Deep Sapphire Ocean with 3-Octave Animated Wave Normals + Real Sky Reflections!
  _buildOceanMaterial() {
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0.009, 0.042, 0.095),
      roughness: 0.065,
      metalness: 0.42,
      envMapIntensity: 2.1,
    });
    const uTime = this.sharedUniforms.uTime;
    const uNight = this.sharedUniforms.uNightFactor;
    const uSunDir = this.sharedUniforms.uSunDir;

    mat.customProgramCacheKey = () => "city67_ocean_waves_v2";
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = uTime;
      shader.uniforms.uNightFactor = uNight;
      shader.uniforms.uSunDir = uSunDir;

      this._injectWorldPosVertex(shader);

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform float uTime;
          uniform float uNightFactor;
          uniform vec3 uSunDir;
          ${this._glslNoiseHelpers()}`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          {
            vec2 p = vCityWorldPos.xz;
            float w1 = sin(p.x * 0.016 + p.y * 0.012 + uTime * 0.85) * 0.5 + 0.5;
            float w2 = cityNoise2(p * 0.028 + vec2(uTime * 0.16, -uTime * 0.11));
            float ripple = mix(w1, w2, 0.55);

            vec3 dayDeep = vec3(0.006, 0.036, 0.088);
            vec3 dayCrest = vec3(0.014, 0.072, 0.145);
            vec3 nightDeep = vec3(0.003, 0.010, 0.026);
            diffuseColor.rgb = mix(mix(dayDeep, dayCrest, ripple), nightDeep, uNightFactor);
          }`
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
          {
            // 3-octave directional swell + wind chop + sparkling micro-ripples!
            vec2 p = vCityWorldPos.xz;
            float swX = cos(p.x * 0.018 + p.y * 0.012 + uTime * 0.90) * 0.045;
            float swZ = sin(p.x * 0.012 - p.y * 0.021 + uTime * 0.72) * 0.045;
            float chX = cos(p.x * 0.075 - p.y * 0.055 + uTime * 1.65) * 0.030;
            float chZ = sin(p.x * 0.062 + p.y * 0.088 - uTime * 1.45) * 0.030;
            float mi  = (cityNoise2(p * 0.24 + vec2(uTime * 0.45, -uTime * 0.35)) - 0.5) * 0.055;
            vec3 wavePerturb = vec3(swX + chX + mi, 0.0, swZ + chZ - mi);
            normal = normalize(normal + mat3(viewMatrix) * wavePerturb);
          }`
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          {
            vec2 p = vCityWorldPos.xz;
            float chop = sin(p.x * 0.09 + uTime * 1.4) * cos(p.y * 0.08 - uTime * 1.1);
            float bayDist = length(vec2(vCityWorldPos.x * 0.45, vCityWorldPos.z - 1600.0));
            float cityGlow = exp(-bayDist * 0.00055) * (0.45 + 0.55 * abs(chop));
            totalEmissiveRadiance += vec3(0.95, 0.62, 0.28) * cityGlow * uNightFactor * 0.16;
          }`
        );
    };
    return mat;
  }

  // 5) StarSphere Aurora Cyber-LED Dome
  _buildStarSphereMaterial(meta) {
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0.04, 0.08, 0.14),
      metalness: 0.65,
      roughness: 0.18,
    });
    const uTime = this.sharedUniforms.uTime;
    const uNight = this.sharedUniforms.uNightFactor;

    mat.customProgramCacheKey = () => "city67_starsphere_led_v1";
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = uTime;
      shader.uniforms.uNightFactor = uNight;
      this._injectWorldPosVertex(shader);

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform float uTime;
          uniform float uNightFactor;
          ${this._glslNoiseHelpers()}`
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          {
            float r = length(vCityWorldPos.xz - vec2(1480.0, 760.0));
            float wave = 0.5 + 0.5 * sin(r * 0.18 + vCityWorldPos.y * 0.16 - uTime * 1.3 + cityNoise2(vCityWorldPos.xz * 0.04) * 3.5);
            vec3 c1 = vec3(0.05, 0.35, 0.95);
            vec3 c2 = vec3(0.10, 0.88, 0.82);
            vec3 c3 = vec3(0.85, 0.22, 0.72);
            vec3 ledCol = wave < 0.5 ? mix(c1, c2, wave * 2.0) : mix(c2, c3, (wave - 0.5) * 2.0);
            float emStr = mix(0.45, 2.4, uNightFactor);
            totalEmissiveRadiance += ledCol * emStr;
          }`
        );
    };
    return mat;
  }

  // 6) Dynamic Day/Night Emissive & Wash
  _buildDayNightEmissiveMaterial(meta) {
    const bc = meta.baseColor || [0.85, 0.82, 0.75];
    const ec = meta.emissiveColor || bc;
    const nightOnly = Boolean(meta.nightOnlyAlpha);
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(bc[0], bc[1], bc[2]),
      metalness: meta.metallic || 0.0,
      roughness: meta.roughness !== undefined ? meta.roughness : 0.28,
      emissive: new THREE.Color(ec[0], ec[1], ec[2]),
      emissiveIntensity: meta.dayEmissive || 0.0,
      transparent: nightOnly,
      opacity: nightOnly ? 0.0 : 1.0,
      depthWrite: !nightOnly,
    });
    if (nightOnly) mat.visible = false;
    const dayE = meta.dayEmissive || 0.0;
    const nightE = Math.min(meta.nightEmissive || 2.0, 3.2);
    this.dayNightMats.push({
      mat,
      dayEm: dayE,
      nightEm: nightE,
      nightOnlyAlpha: nightOnly,
    });
    return mat;
  }

  // 7) Clear Architectural Glass
  _buildClearGlassMaterial(meta) {
    const bc = meta.baseColor || [0.84, 0.93, 0.98];
    return new THREE.MeshStandardMaterial({
      color: new THREE.Color(bc[0], bc[1], bc[2]),
      metalness: 0.25,
      roughness: Math.max(0.04, meta.roughness || 0.05),
      transparent: true,
      opacity: THREE.MathUtils.clamp((meta.alpha || 0.2) + 0.18, 0.22, 0.56),
      envMapIntensity: 1.75,
      depthWrite: false,
    });
  }

  // 8) World-Space 1024px Diffuse + Normal-Mapped Poly Haven PBR Material!
  _buildPbrTriplanarMaterial(meta) {
    const bc = meta.baseColor || [0.8, 0.8, 0.8];
    const tex = this.pbrTextures.get(meta.pbrAsset);
    const nor = this.pbrNormals.get(meta.pbrAsset);
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(bc[0], bc[1], bc[2]),
      metalness: meta.metallic || 0.0,
      roughness: meta.roughness !== undefined ? meta.roughness : 0.65,
      envMapIntensity: 0.82,
    });
    if (!tex) return mat;

    const scale = meta.pbrScale || 0.14;
    const hasNor = Boolean(nor);
    mat.customProgramCacheKey = () => `city67_pbr1k_${meta.pbrAsset}_${scale}_${hasNor ? 1 : 0}`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPbrTex = { value: tex };
      shader.uniforms.uPbrNor = { value: nor || tex };
      shader.uniforms.uHasNor = { value: hasNor ? 1.0 : 0.0 };
      shader.uniforms.uPbrScale = { value: scale };
      this._injectWorldPosVertex(shader);

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform sampler2D uPbrTex;
          uniform sampler2D uPbrNor;
          uniform float uHasNor;
          uniform float uPbrScale;
          ${this._glslNoiseHelpers()}`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          vec3 tri = cityTriplanar(uPbrTex, vCityWorldPos, vCityWorldNormal, uPbrScale);
          diffuseColor.rgb *= mix(vec3(1.0), tri * 1.15, 0.86);`
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
          if (uHasNor > 0.5) {
            vec3 pNor = cityWorldNormalPerturb(uPbrNor, vCityWorldPos, vCityWorldNormal, uPbrScale, 0.62);
            normal = normalize(normal + mat3(viewMatrix) * pNor);
          }`
        );
    };
    return mat;
  }

  // 9) Clean Simple PBR Material (5-tier finish buckets preserving bright metal, dark steel, glossy coat, satin & matte!)
  _buildSimpleMaterial(meta) {
    const bc = meta.baseColor || [0.7, 0.7, 0.7];
    const ec = meta.emissiveColor || [0, 0, 0];
    const emStr = meta.dayEmissive || 0.0;
    const alpha = meta.alpha !== undefined ? meta.alpha : 1.0;
    const metal = meta.metallic || 0.0;
    const rough = meta.roughness !== undefined ? meta.roughness : 0.48;
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(bc[0], bc[1], bc[2]),
      metalness: metal,
      roughness: rough,
      emissive: new THREE.Color(ec[0], ec[1], ec[2]),
      emissiveIntensity: emStr,
      transparent: alpha < 0.98,
      opacity: alpha,
      envMapIntensity: metal > 0.5 ? 1.55 : 0.9,
    });
    if (alpha >= 0.98 && emStr <= 0.001) {
      if (metal >= 0.65) {
        mat.userData.batchBucket = rough <= 0.27 ? "metal_bright" : "metal_dark";
      } else if (rough <= 0.30) {
        mat.userData.batchBucket = "gloss_coat";
      } else if (rough <= 0.58) {
        mat.userData.batchBucket = "matte_satin";
      } else {
        mat.userData.batchBucket = "matte_rough";
      }
    }
    return mat;
  }
}
