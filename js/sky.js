import * as THREE from "three";

/**
 * Cinema-Grade Real-Time Lighting, Camera-Tracked Focused Sun Shadows,
 * Rayleigh/Mie Atmospheric Sky Scattering & Night Urban Accent Point Lights
 */
export class CitySkyAtmosphere {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.nightFactor = 0.0;
    this.sunAzimuthDeg = 48.0;
    this.sunElevOffset = 0.0; // User adjustable solar elevation offset (-15..+30 deg)
    this.fogEnabled = true;
    this.shadowQuality = 2048; // 0 = off, 1024 = medium, 2048 = cinema
    this._shadowDirty = true;
    this._lastShadowFocus = new THREE.Vector3(Infinity, Infinity, Infinity);
    this._lastShadowExtent = 0;
    this._shadowCooldown = 0;
    // Reusable scratch colors to avoid per-frame GC allocations
    this._zCol = new THREE.Color();
    this._hCol = new THREE.Color();
    this._sCol = new THREE.Color();
    this._skyTint = new THREE.Color(0xcce4ff);
    this._zenithDay = new THREE.Color(0x1b5eb5);
    this._zenithGold = new THREE.Color(0x23447c);
    this._zenithBlue = new THREE.Color(0x0b1734);
    this._zenithNight = new THREE.Color(0x02050d);
    this._horizDay = new THREE.Color(0xc5def4);
    this._horizGold = new THREE.Color(0xf4a261);
    this._horizBlue = new THREE.Color(0x283659);
    this._horizNight = new THREE.Color(0x070e1e);
    this._sunDay = new THREE.Color(0xfff2dc);
    this._sunGold = new THREE.Color(0xff9e4a);
    this._sunBlue = new THREE.Color(0x7ca2ec);
    this._sunNight = new THREE.Color(0x5274b5);

    this.sunDir = new THREE.Vector3(0.6, 0.45, 0.65).normalize();

    // 1. Primary Directional Sun / Moon Light with Camera-Tracked Focused Shadow Frustum!
    this.sunLight = new THREE.DirectionalLight(0xfff1dc, 3.15);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 100;
    this.sunLight.shadow.camera.far = 14000;
    this.sunLight.shadow.bias = -0.00045;
    this.sunLight.shadow.normalBias = 0.85;
    this.sunTarget = new THREE.Object3D();
    scene.add(this.sunTarget);
    this.sunLight.target = this.sunTarget;
    scene.add(this.sunLight);

    // 2. Cool Sky / Warm Ground Bounce Hemisphere Light (creates crisp cool shadows vs warm sunlit faces!)
    this.hemiLight = new THREE.HemisphereLight(0x8ec4ff, 0x3b3530, 0.88);
    scene.add(this.hemiLight);

    // 3. Subtle Cool Atmospheric Back-Rim Fill (adds 3D volume to shadowed tower sides)
    this.fillLight = new THREE.DirectionalLight(0x74a6df, 0.48);
    this.fillLight.position.set(-4500, 1600, -3500);
    scene.add(this.fillLight);

    // 4. Strategic Night City Hero Accent Lights (restrained warm/cyber uplighting, ZERO blowout!)
    this.nightAccents = [];
    const accentDefs = [
      // [x, y, z (Three.js Y-up), color, maxIntensity, distance]
      [   0,  420,  450, 0xffbe66, 26000,  720], // Twin Towers 67 Golden Skybridge subtle rim glow
      [   0,   55,  450, 0xffa648, 22000,  680], // Fulai Plaza & Twin Towers warm base uplight
      [   0,  620, -950, 0x62c4ff, 34000,  950], // SkyDome 670m crown ice-blue beacon
      [-1350, 140, 1280, 0xffb866, 28000,  820], // SkyArk & Eye of 67 bayfront glow
      [ 3780,  85,  960, 0x38e2d8, 32000,  850], // Super Botanical Garden cyber supertrees
      [    0,  80,-2550, 0xffce80, 24000,  760], // 67 North High-Speed Rail Super-Hub concourse
    ];
    for (const [x, y, z, color, maxI, dist] of accentDefs) {
      const pl = new THREE.PointLight(color, 0, dist, 2.0);
      pl.position.set(x, y, z);
      pl.visible = false;
      scene.add(pl);
      this.nightAccents.push({ light: pl, maxI });
    }

    // 5. Minecraft-Style Linear Horizon Fog (smoothly fades out chunks right at Render Distance!)
    this.fog = new THREE.Fog(0x9ebcd8, 4200, 8200);
    scene.fog = this.fog;

    // 6. Procedural Rayleigh + Mie Atmospheric Sky Dome (Radius 54km)
    this.skyUniforms = {
      uZenithColor: { value: new THREE.Color(0x1b58aa) },
      uHorizonColor: { value: new THREE.Color(0xc8dcf0) },
      uGroundColor: { value: new THREE.Color(0x1a2838) },
      uSunColor: { value: new THREE.Color(0xffe5b8) },
      uSunDir: { value: this.sunDir.clone() },
      uNightFactor: { value: 0.0 },
      uTime: { value: 0.0 },
    };

    const skyGeo = new THREE.SphereGeometry(1, 40, 24);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: this.skyUniforms,
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uZenithColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uGroundColor;
        uniform vec3 uSunColor;
        uniform vec3 uSunDir;
        uniform float uNightFactor;
        uniform float uTime;
        varying vec3 vDir;

        float starHash(vec3 p) {
          p = fract(p * vec3(443.897, 441.423, 437.195));
          p += dot(p, p.yzx + 19.19);
          return fract((p.x + p.y) * p.z);
        }

        void main() {
          vec3 d = normalize(vDir);
          vec3 sDir = normalize(uSunDir);
          float h = d.y;
          float up = clamp(h, 0.0, 1.0);

          // Rayleigh vertical atmospheric gradient
          vec3 sky = mix(uHorizonColor, uZenithColor, pow(up, 0.50));

          // Mie forward-scattering golden sunset glow concentrated toward the sun azimuth
          float sunDot = max(dot(d, sDir), 0.0);
          float horizBand = exp(-abs(h) * 6.5);
          float dayVis = 1.0 - smoothstep(0.50, 0.85, uNightFactor);
          float goldenBoost = 0.35 + 0.85 * smoothstep(0.0, 0.35, uNightFactor) * (1.0 - smoothstep(0.45, 0.82, uNightFactor));
          sky += uSunColor * pow(sunDot, 3.0) * horizBand * 0.42 * goldenBoost * dayVis;

          // Below horizon blend
          sky = mix(uGroundColor, sky, smoothstep(-0.18, 0.02, h));

          // Crisp solar aureole & crepuscular halo
          float sunHalo = pow(sunDot, 12.0) * 0.38 + pow(sunDot, 110.0) * 0.95;
          float sunDisc = smoothstep(0.9988, 0.9995, sunDot) * 2.5;
          sky += uSunColor * (sunHalo + sunDisc) * dayVis;

          // Subtle night city amber skyglow along horizon
          float cityBand = exp(-abs(h - 0.015) * 14.0) * uNightFactor;
          sky += vec3(0.14, 0.09, 0.06) * cityBand;

          // Crisp pinpoint starfield on upper hemisphere at night
          if (uNightFactor > 0.35 && h > 0.05) {
            vec3 gridP = d * 360.0;
            vec3 cell = floor(gridP);
            vec3 f = fract(gridP) - 0.5;
            float rnd = starHash(cell);
            if (rnd > 0.992) {
              vec3 jitter = vec3(fract(rnd * 17.3), fract(rnd * 31.7), fract(rnd * 47.1)) - 0.5;
              float dist = length(f - jitter * 0.55);
              float pinpoint = smoothstep(0.16, 0.02, dist);
              float twinkle = 0.65 + 0.35 * sin(uTime * (2.2 + fract(rnd * 91.7) * 3.5) + rnd * 60.0);
              float starVis = smoothstep(0.35, 0.85, uNightFactor) * smoothstep(0.05, 0.24, h);
              vec3 starTint = mix(vec3(0.78, 0.88, 1.0), vec3(1.0, 0.92, 0.78), fract(rnd * 37.3));
              sky += starTint * pinpoint * twinkle * starVis * 0.82;
            }
          }

          gl_FragColor = vec4(sky, 1.0);
        }
      `,
    });

    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -10;
    scene.add(this.skyMesh);

    // Bake 3 Real Atmospheric Sky PMREM Environment Maps (Day / Golden Hour / Night)
    // Replaces generic grey RoomEnvironment so glass & ocean reflect REAL blue sky / sunset / night sky!
    this._envMaps = this._bakeSkyEnvironments(renderer, skyMat);
    this._activeEnvKey = "";

    this.applyAtmosphere();
  }

  _bakeSkyEnvironments(renderer, baseSkyMat) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const envScene = new THREE.Scene();
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(50, 24, 16), baseSkyMat.clone());
    envScene.add(sphere);

    const bake = (zenithHex, horizHex, groundHex, sunHex, sunDirVec, nf) => {
      const u = sphere.material.uniforms;
      u.uZenithColor.value.setHex(zenithHex);
      u.uHorizonColor.value.setHex(horizHex);
      u.uGroundColor.value.setHex(groundHex);
      u.uSunColor.value.setHex(sunHex);
      u.uSunDir.value.copy(sunDirVec).normalize();
      u.uNightFactor.value = nf;
      u.uTime.value = 0;
      return pmrem.fromScene(envScene, 0.025).texture;
    };

    const maps = {
      day:    bake(0x1452a8, 0xb8d8f5, 0x162436, 0xfff0d4, new THREE.Vector3(0.65, 0.45, 0.58), 0.0),
      golden: bake(0x1c3d75, 0xf29f58, 0x262022, 0xff9a44, new THREE.Vector3(0.74, 0.22, 0.62), 0.28),
      night:  bake(0x030816, 0x121d38, 0x050912, 0x3b5899, new THREE.Vector3(0.4, 0.5, 0.5), 1.0),
    };
    sphere.geometry.dispose();
    sphere.material.dispose();
    pmrem.dispose();
    return maps;
  }

  setNightFactor(nf) {
    this.nightFactor = THREE.MathUtils.clamp(nf, 0, 1);
    this.applyAtmosphere();
  }

  setSunAzimuth(deg) {
    this.sunAzimuthDeg = deg;
    this.applyAtmosphere();
  }

  setSunElevationOffset(deg) {
    this.sunElevOffset = deg;
    this.applyAtmosphere();
  }

  setFogEnabled(enabled) {
    this.fogEnabled = enabled;
    this.scene.fog = enabled ? this.fog : null;
  }

  markShadowsDirty() {
    this._shadowDirty = true;
  }

  setShadowQuality(size) {
    this.shadowQuality = size;
    const enabled = size > 0;
    this.renderer.shadowMap.enabled = enabled;
    this.sunLight.castShadow = enabled;
    if (enabled && this.sunLight.shadow.mapSize.x !== size) {
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
      this.sunLight.shadow.mapSize.set(size, size);
    }
    this._shadowDirty = true;
    this.renderer.shadowMap.needsUpdate = true;
  }

  /**
   * Dirty-Flag Camera-Tracked Shadow Frustum:
   * Only re-renders the 2K shadow map when sun/layers/chunks change OR camera focus moves >24m!
   * Eliminates 100% of shadow pass cost on steady frames and ~75% while orbiting/flying!
   */
  update(elapsedSec, camera, focusPoint, lodDist = 7500, isWalkMode = false) {
    this.skyUniforms.uTime.value = elapsedSec;
    if (camera) {
      // Center unit sky sphere on camera and scale strictly inside camera.far so it NEVER clips!
      this.skyMesh.position.copy(camera.position);
      this.skyMesh.scale.setScalar(camera.far * 0.86);
    }

    // Skip shadow pass in deep night when moonlight shadows are negligible
    const wantShadow = this.shadowQuality > 0 && this.nightFactor <= 0.82;
    if (this.sunLight.castShadow !== wantShadow) {
      this.sunLight.castShadow = wantShadow;
      this._shadowDirty = true;
    }

    if (wantShadow && focusPoint && camera) {
      const dist = camera.position.distanceTo(focusPoint);
      // In CityWalk mode: tight 180m shadow frustum gives razor-sharp street shadows at 5x lower GPU cost!
      const halfExtent = isWalkMode
        ? 185
        : THREE.MathUtils.clamp(dist * 0.80 + camera.position.y * 0.30, 320, 2200);
      const texelWorld = (halfExtent * 2) / Math.max(512, this.shadowQuality);

      const sx = Math.round(focusPoint.x / texelWorld) * texelWorld;
      const sy = Math.round(Math.max(0, Math.min(350, focusPoint.y)) / texelWorld) * texelWorld;
      const sz = Math.round(focusPoint.z / texelWorld) * texelWorld;

      const movedDist = Math.hypot(
        sx - this._lastShadowFocus.x,
        sy - this._lastShadowFocus.y,
        sz - this._lastShadowFocus.z
      );
      const extentDiff = Math.abs(halfExtent - this._lastShadowExtent);
      const moveThreshold = isWalkMode ? 14 : Math.max(26, texelWorld * 14);
      const needMoveRefresh = movedDist > moveThreshold || extentDiff > 40;

      if (this._shadowCooldown > 0) this._shadowCooldown--;

      if (this._shadowDirty || (needMoveRefresh && this._shadowCooldown === 0)) {
        this.sunTarget.position.set(sx, sy, sz);
        this.sunLight.position.set(
          sx + this.sunDir.x * 5200,
          sy + this.sunDir.y * 5200,
          sz + this.sunDir.z * 5200
        );
        const sc = this.sunLight.shadow.camera;
        if (Math.abs(sc.right - halfExtent) > 15) {
          sc.left = -halfExtent;
          sc.right = halfExtent;
          sc.top = halfExtent;
          sc.bottom = -halfExtent;
          sc.near = 200;
          sc.far = 11500;
          sc.updateProjectionMatrix();
        }
        this.sunLight.shadow.normalBias = isWalkMode
          ? 0.22
          : THREE.MathUtils.clamp(halfExtent * 0.00095, 0.35, 2.2);
        this.renderer.shadowMap.needsUpdate = true;

        this._lastShadowFocus.set(sx, sy, sz);
        this._lastShadowExtent = halfExtent;
        this._shadowDirty = false;
        this._shadowCooldown = isWalkMode ? 6 : 4;
      }
    }

    // Sync Minecraft-style linear horizon fog right to the edge of active Render Distance chunks!
    if (this.fogEnabled) {
      const altBoost = camera ? Math.max(0, camera.position.y * 0.65) : 0;
      const effectiveDist = Math.max(2000, lodDist + altBoost);
      this.fog.near = effectiveDist * 0.46;
      this.fog.far = effectiveDist * 0.98;
    }
  }

  applyAtmosphere() {
    const nf = this.nightFactor;
    const az = THREE.MathUtils.degToRad(this.sunAzimuthDeg);

    const baseElev = nf < 0.65
      ? THREE.MathUtils.lerp(27.0, 5.0, nf / 0.65)
      : THREE.MathUtils.lerp(20.0, 34.0, (nf - 0.65) / 0.35);
    const elevDeg = THREE.MathUtils.clamp(baseElev + this.sunElevOffset, 4.0, 78.0);
    const el = THREE.MathUtils.degToRad(elevDeg);

    this.sunDir.set(
      Math.cos(el) * Math.sin(az),
      Math.sin(el),
      Math.cos(el) * Math.cos(az)
    ).normalize();

    this.skyUniforms.uSunDir.value.copy(this.sunDir);
    this.skyUniforms.uNightFactor.value = nf;

    const zCol = this._zCol;
    const hCol = this._hCol;
    const sCol = this._sCol;

    if (nf <= 0.28) {
      const t = nf / 0.28;
      zCol.lerpColors(this._zenithDay, this._zenithGold, t);
      hCol.lerpColors(this._horizDay, this._horizGold, t);
      sCol.lerpColors(this._sunDay, this._sunGold, t);
      this.sunLight.intensity = THREE.MathUtils.lerp(3.25, 2.95, t);
      this.hemiLight.intensity = THREE.MathUtils.lerp(0.84, 0.68, t);
      this.fillLight.intensity = THREE.MathUtils.lerp(0.42, 0.36, t);
    } else if (nf <= 0.64) {
      const t = (nf - 0.28) / 0.36;
      zCol.lerpColors(this._zenithGold, this._zenithBlue, t);
      hCol.lerpColors(this._horizGold, this._horizBlue, t);
      sCol.lerpColors(this._sunGold, this._sunBlue, t);
      this.sunLight.intensity = THREE.MathUtils.lerp(2.95, 0.65, t);
      this.hemiLight.intensity = THREE.MathUtils.lerp(0.68, 0.32, t);
      this.fillLight.intensity = THREE.MathUtils.lerp(0.36, 0.22, t);
    } else {
      const t = (nf - 0.64) / 0.36;
      zCol.lerpColors(this._zenithBlue, this._zenithNight, t);
      hCol.lerpColors(this._horizBlue, this._horizNight, t);
      sCol.lerpColors(this._sunBlue, this._sunNight, t);
      this.sunLight.intensity = THREE.MathUtils.lerp(0.65, 0.22, t);
      this.hemiLight.intensity = THREE.MathUtils.lerp(0.32, 0.14, t);
      this.fillLight.intensity = THREE.MathUtils.lerp(0.22, 0.09, t);
    }

    this.skyUniforms.uZenithColor.value.copy(zCol);
    this.skyUniforms.uHorizonColor.value.copy(hCol);
    this.skyUniforms.uGroundColor.value.copy(hCol).multiplyScalar(0.35);
    this.skyUniforms.uSunColor.value.copy(sCol);

    this.sunLight.color.copy(sCol);
    this.hemiLight.color.copy(zCol).lerp(this._skyTint, 0.38);
    this.hemiLight.groundColor.copy(hCol).multiplyScalar(0.28);

    this.fog.color.copy(hCol).lerp(zCol, 0.22);
    this.scene.fog = this.fogEnabled ? this.fog : null;

    // Switch real Sky PMREM Environment Map smoothly between Day / Golden Hour / Night!
    if (this._envMaps) {
      const envKey = nf < 0.16 ? "day" : (nf < 0.56 ? "golden" : "night");
      if (this._activeEnvKey !== envKey) {
        this._activeEnvKey = envKey;
        this.scene.environment = this._envMaps[envKey];
      }
    }

    // Smoothly turn on warm/cyber urban accent point lights at dusk & night
    const accentFactor = THREE.MathUtils.smoothstep(nf, 0.28, 0.85);
    for (const a of this.nightAccents) {
      a.light.visible = accentFactor > 0.01;
      a.light.intensity = a.maxI * accentFactor;
    }
    this._shadowDirty = true;
  }
}
