import { useEffect, useRef } from 'react'
import * as THREE from 'three'

/**
 * Photoreal Earth rendered with Three.js, used as the planet surface behind the
 * SVG overlay.
 *
 * The overlay (country boundaries, vendor light points, tooltips) is positioned
 * by d3-geo's orthographic projection, so this mesh must orient itself exactly
 * the same way. That is the rotation matrix below: for `rotate([lambda, phi])`
 * d3 maps (lng, lat) to screen
 *
 *   x = cos(l) * x0 + sin(l) * z0
 *   y = cos(p) * y0 - sin(p) * (-sin(l) * x0 + cos(l) * z0)
 *
 * with x0 = cos(lat)sin(lng), y0 = sin(lat), z0 = cos(lat)cos(lng) — which is
 * precisely the orientation of a SphereGeometry after rotateY(-PI/2) whose
 * equirectangular map uses u = (lng + 180) / 360. Verified numerically against
 * d3.geoOrthographic, so every country boundary lands on the right continent at
 * any rotation.
 *
 * The planet carries no markers of its own: vendor indicators are drawn in the
 * overlay as light points, which keeps them crisp at any zoom and lets the
 * globe stay a single, calm photographic object.
 */

const DEG = Math.PI / 180
const TEXTURE_ROOT = '/textures/'

const VERTEX_SHADER = `
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vView = normalize(-mv.xyz);
    vNormal = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mv;
  }
`

const FRAGMENT_SHADER = `
  uniform vec3 uColor;
  uniform float uPower;
  uniform float uIntensity;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float rim = 1.0 - abs(dot(normalize(vNormal), normalize(vView)));
    float alpha = pow(clamp(rim, 0.0, 1.0), uPower) * uIntensity;
    gl_FragColor = vec4(uColor, alpha);
  }
`

export default function Globe3D({ rotation = [0, 0], zoom = 1, width = 800, height = 520, baseScale = 400, onReady }) {
  const hostRef = useRef(null)
  const apiRef = useRef(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return undefined

    let renderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    } catch {
      return undefined
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.domElement.className = 'globe-canvas'
    renderer.domElement.setAttribute('aria-hidden', 'true')
    host.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 60)
    camera.position.set(0, 0, 8)

    // Sunlight from the upper left, a cool cyan fill from the lower right and a
    // faint back light so the terminator never goes completely black.
    const sun = new THREE.DirectionalLight(0xfff6ea, 2.7)
    sun.position.set(-2.3, 1.7, 6.2)
    scene.add(sun)
    const fill = new THREE.DirectionalLight(0x6fa6d8, 0.42)
    fill.position.set(3.4, -1.6, 2.4)
    scene.add(fill)
    const rim = new THREE.DirectionalLight(0x9ecdff, 0.6)
    rim.position.set(2.2, 1.4, -4.2)
    scene.add(rim)
    scene.add(new THREE.AmbientLight(0x7498bd, 0.62))

    const globe = new THREE.Group()
    scene.add(globe)

    const loader = new THREE.TextureLoader()
    let disposed = false
    let render = () => {}

    const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy())
    const texture = (file, srgb = true) => {
      const map = loader.load(
        TEXTURE_ROOT + file,
        () => render(),
        undefined,
        () => {},
      )
      map.anisotropy = anisotropy
      map.wrapS = THREE.RepeatWrapping
      if (srgb) map.colorSpace = THREE.SRGBColorSpace
      return map
    }

    const sphere = new THREE.SphereGeometry(1, 96, 64)
    // Re-seat the UV seam so u = (lng + 180) / 360 and lng 0 faces the camera.
    sphere.rotateY(-Math.PI / 2)

    const earthMaterial = new THREE.MeshPhongMaterial({
      map: texture('earth_day.jpg'),
      normalMap: texture('earth_normal_2048.jpg', false),
      normalScale: new THREE.Vector2(0.85, 0.85),
      specularMap: texture('earth_specular_2048.jpg', false),
      specular: new THREE.Color(0x4a7fa8),
      shininess: 14,
      color: 0xffffff,
    })
    const earth = new THREE.Mesh(sphere, earthMaterial)
    globe.add(earth)

    // A slightly larger shell carries the cloud layer, so the weather drifts
    // with the surface and picks up the same sunlight.
    const cloudMaterial = new THREE.MeshPhongMaterial({
      map: texture('earth_clouds_1024.png'),
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
      color: 0xffffff,
      shininess: 3,
      specular: new THREE.Color(0x222222),
    })
    const clouds = new THREE.Mesh(new THREE.SphereGeometry(1.006, 96, 64), cloudMaterial)
    clouds.geometry.rotateY(-Math.PI / 2)
    globe.add(clouds)

    // Atmospheric rim: a back-side shell gives the thin blue line at the limb.
    const atmosphere = (radius, color, power, intensity) =>
      new THREE.Mesh(
        new THREE.SphereGeometry(radius, 64, 48),
        new THREE.ShaderMaterial({
          uniforms: {
            uColor: { value: new THREE.Color(color) },
            uPower: { value: power },
            uIntensity: { value: intensity },
          },
          vertexShader: VERTEX_SHADER,
          fragmentShader: FRAGMENT_SHADER,
          transparent: true,
          blending: THREE.AdditiveBlending,
          side: THREE.BackSide,
          depthWrite: false,
        }),
      )
    const rimGlow = atmosphere(1.005, 0xa8dbff, 3.2, 0.38)
    scene.add(rimGlow)

    // Soft outer bloom: a radial gradient sprite sits behind the planet, so the
    // sphere itself occludes the middle and only a gentle glow spills into space.
    const glowCanvas = document.createElement('canvas')
    glowCanvas.width = 256
    glowCanvas.height = 256
    const glowContext = glowCanvas.getContext('2d')
    const gradient = glowContext.createRadialGradient(128, 128, 58, 128, 128, 128)
    gradient.addColorStop(0, 'rgba(88, 156, 238, 0.42)')
    gradient.addColorStop(0.5, 'rgba(70, 132, 214, 0.26)')
    gradient.addColorStop(0.78, 'rgba(54, 108, 190, 0.09)')
    gradient.addColorStop(1, 'rgba(36, 84, 160, 0)')
    glowContext.fillStyle = gradient
    glowContext.fillRect(0, 0, 256, 256)
    const glowTexture = new THREE.CanvasTexture(glowCanvas)
    glowTexture.colorSpace = THREE.SRGBColorSpace
    const bloom = new THREE.Mesh(
      new THREE.PlaneGeometry(2.8, 2.8),
      new THREE.MeshBasicMaterial({
        map: glowTexture,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: 0.85,
      }),
    )
    bloom.position.z = -0.6
    scene.add(bloom)

    // A sparse, dim star field behind the planet, in screen space so it never
    // scales with zoom. It stays quiet: the planet is the subject, not space.
    const starCount = 300
    const starPositions = new Float32Array(starCount * 3)
    const starColors = new Float32Array(starCount * 3)
    for (let index = 0; index < starCount; index += 1) {
      starPositions[index * 3] = (Math.random() - 0.5) * 7
      starPositions[index * 3 + 1] = (Math.random() - 0.5) * 5
      starPositions[index * 3 + 2] = -6 - Math.random() * 3
      const brightness = 0.28 + Math.random() * 0.5
      starColors[index * 3] = brightness
      starColors[index * 3 + 1] = brightness
      starColors[index * 3 + 2] = Math.min(1, brightness * 1.1)
    }
    const starGeometry = new THREE.BufferGeometry()
    starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3))
    starGeometry.setAttribute('color', new THREE.BufferAttribute(starColors, 3))
    const stars = new THREE.Points(
      starGeometry,
      new THREE.PointsMaterial({ size: 1, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0.62, depthWrite: false }),
    )
    scene.add(stars)

    render = () => {
      if (disposed) return
      renderer.render(scene, camera)
    }

    const apply = ({ rotation: spin, zoom: scale, width: w, height: h, baseScale: base }) => {
      if (disposed) return
      const pxPerUnit = Math.max(1, base * scale)
      const halfWidth = w / 2 / pxPerUnit
      const halfHeight = h / 2 / pxPerUnit
      camera.left = -halfWidth
      camera.right = halfWidth
      camera.top = halfHeight
      camera.bottom = -halfHeight
      camera.updateProjectionMatrix()

      renderer.setSize(w, h, false)

      const lambda = (spin?.[0] || 0) * DEG
      const phi = (spin?.[1] || 0) * DEG
      const sinL = Math.sin(lambda)
      const cosL = Math.cos(lambda)
      const sinP = Math.sin(phi)
      const cosP = Math.cos(phi)
      const matrix = new THREE.Matrix4().set(
        cosL, 0, sinL, 0,
        -sinL * sinP, cosP, cosL * sinP, 0,
        -sinL * cosP, -sinP, cosL * cosP, 0,
        0, 0, 0, 1,
      )
      globe.quaternion.setFromRotationMatrix(matrix)

      // Keep the star layer stable in the frame regardless of zoom.
      stars.scale.setScalar(1 / Math.max(0.7, scale))

      renderer.render(scene, camera)
    }

    apiRef.current = { apply, render }
    apply({ rotation, zoom, width, height, baseScale })
    onReady?.()

    return () => {
      disposed = true
      apiRef.current = null
      sphere.dispose()
      clouds.geometry.dispose()
      rimGlow.geometry.dispose()
      bloom.geometry.dispose()
      glowTexture.dispose()
      starGeometry.dispose()
      earthMaterial.map?.dispose()
      earthMaterial.normalMap?.dispose()
      earthMaterial.specularMap?.dispose()
      cloudMaterial.map?.dispose()
      earthMaterial.dispose()
      cloudMaterial.dispose()
      bloom.material.dispose()
      rimGlow.material.dispose()
      stars.material.dispose()
      renderer.dispose()
      if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement)
    }
    // The renderer is created once; rotation, zoom and size are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    apiRef.current?.apply({ rotation, zoom, width, height, baseScale })
  }, [rotation, zoom, width, height, baseScale])

  return <div ref={hostRef} className="globe-3d" />
}
