import { useEffect, useRef } from 'react'
import './searchMotion.css'

const fullTurn = Math.PI * 2
const frameInterval = 1000 / 30
const palette = [
  [250, 88, 106],
  [237, 154, 171],
  [255, 196, 204],
]
const completedPalette = [
  [87, 218, 211],
  [109, 190, 199],
  [178, 246, 232],
]
const progressColors = palette.map((color, depth) =>
  Array.from({ length: 65 }, (_, step) =>
    color
      .map((channel, index) =>
        Math.round(
          channel + ((completedPalette[depth][index] - channel) * step) / 64,
        ),
      )
      .join(', '),
  ),
)
const fallbackPaths = [
  'M45 140C112 140 127 49 203 91S303 249 363 146 448 30 517 122 607 172 675 140',
  'M45 140C113 140 146 230 212 166S318 45 377 130 461 218 530 156 610 109 675 140',
  'M45 140C125 140 131 94 209 121S312 196 373 146 449 65 523 137 609 153 675 140',
]

// Geometry is decorative; the turquoise portion follows processed / total.
// The same particles travel through a changing waveform without held keyframes.
const createParticles = (compact) => {
  const columns = compact ? 37 : 49
  const rows = compact ? 24 : 32
  return Array.from({ length: columns * rows }, (_, index) => {
    const column = Math.floor(index / rows)
    const row = index % rows
    const position = column / (columns - 1)
    return {
      position,
      angle: (row / rows) * fullTurn,
      envelope: 1,
      row,
      x: 0,
      y: 0,
      z: 0,
      depth: 0,
    }
  })
}

const stageLabel = (job) => {
  const stage = String(job.stage || '').toLowerCase()
  if (stage.includes('образец')) return 'Слушаем выбранный трек…'
  if (stage.includes('каталог') || stage.includes('провайдер'))
    return 'Ищем в каталоге…'
  if (
    stage.includes('анализируем') ||
    stage.includes('сравниваем') ||
    Number(job.total) > 0
  )
    return 'Сравниваем звучание…'
  if (job.state === 'queued' || stage.includes('модель'))
    return 'Готовим поиск…'
  return 'Подбираем треки…'
}

// Keep mounted and set active=false during an exit transition. Resuming preserves
// the scene's time; progress updates recolor it without restarting the motion.
export default function SearchMotion({ job = {}, active = true }) {
  const totalValue = Number(job.total)
  const processedValue = Number(job.processed)
  const total = Number.isFinite(totalValue) ? Math.max(0, totalValue) : 0
  const processed = Number.isFinite(processedValue)
    ? Math.max(0, Math.min(processedValue, total))
    : 0
  const progress = job.state === 'done' ? 1 : total > 0 ? processed / total : 0
  const scene = useRef(null)
  const canvas = useRef(null)
  const activeRef = useRef(active)
  const syncRef = useRef(null)
  const progressRef = useRef(progress)
  const refreshProgress = useRef(null)

  useEffect(() => {
    const element = canvas.current
    const container = scene.current
    if (
      !element ||
      !container ||
      typeof window.CanvasRenderingContext2D === 'undefined'
    )
      return undefined

    let context
    try {
      context = element.getContext('2d', { alpha: true })
    } catch {
      // A static SVG remains available if the browser cannot provide a canvas.
      return undefined
    }
    if (!context) return undefined

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = null
    let previousTime = null
    let elapsed = 0
    let paintedAt = 0
    let inView = true
    let width = 0
    let height = 0
    let pixelRatio = 1
    let particles = []
    let depthOrder = []
    let displayedProgress = progressRef.current

    const draw = () => {
      if (!width || !height) return
      const time = elapsed / 1000
      // Extend the field beyond both sides of the canvas, so the block crops a
      // continuous wave instead of displaying the ends of a small sculpture.
      const horizontalScale = width / 6.3
      const verticalScale = height / 3.3
      const centerX = width / 2
      const centerY = height * 0.49
      const yaw = Math.sin(time * 0.17) * 0.26
      const tilt = -0.12 + Math.sin(time * 0.13) * 0.09
      const cosYaw = Math.cos(yaw)
      const sinYaw = Math.sin(yaw)
      const cosTilt = Math.cos(tilt)
      const sinTilt = Math.sin(tilt)
      context.clearRect(0, 0, width, height)

      for (const point of particles) {
        const u = point.position
        const wave = Math.sin(u * fullTurn * 2.5 - time * 1.14)
        const swell = Math.sin(u * fullTurn * 1.5 + time * 0.67)
        const radius =
          point.envelope * (0.7 + wave * 0.23 + swell * 0.12) + 0.045
        const angle = point.angle + u * fullTurn * 1.2 + time * 0.32
        const x = (u - 0.5) * 8.8
        const y =
          Math.cos(angle) * radius +
          Math.sin(u * fullTurn * 1.5 - time * 0.6) * point.envelope * 0.3
        const z =
          Math.sin(angle) * radius +
          Math.cos(u * fullTurn - time * 0.47) * point.envelope * 0.22
        const rotatedX = x * cosYaw + z * sinYaw
        const rotatedZ = z * cosYaw - x * sinYaw
        const rotatedY = y * cosTilt + rotatedX * sinTilt
        const perspective = 6.8 / (6.8 - rotatedZ)
        point.x =
          centerX +
          (rotatedX * cosTilt - y * sinTilt) * horizontalScale * perspective
        point.y = centerY + rotatedY * verticalScale * perspective
        point.z = rotatedZ
        point.depth = Math.min(1, Math.max(0, (rotatedZ + 1.35) / 2.7))
      }

      // Eight fine strands make the volume legible; most of it stays as air and
      // individual particles. Perspective and back-to-front drawing give depth.
      for (let strand = 0; strand < 8; strand += 1) {
        const row = strand * (width < 600 ? 3 : 4)
        context.beginPath()
        let started = false
        for (const point of particles) {
          if (point.row !== row) continue
          if (!started) context.moveTo(point.x, point.y)
          else context.lineTo(point.x, point.y)
          started = true
        }
        context.strokeStyle = `rgba(${palette[1]}, 0.11)`
        context.lineWidth = 0.65
        context.stroke()
      }

      depthOrder.sort((left, right) => left.z - right.z)
      for (const point of depthOrder) {
        const depth = point.depth
        const edgeFade = 0.35 + point.envelope * 0.65
        const opacity = (0.17 + depth * 0.67) * edgeFade
        const size = 0.55 + depth * depth * 1.1
        // Feather the moving boundary, keeping 0% and 100% completely uniform.
        const completed =
          displayedProgress <= 0
            ? 0
            : displayedProgress >= 1
              ? 1
              : Math.min(
                  1,
                  Math.max(
                    0,
                    (displayedProgress - point.x / width) / 0.045 + 0.5,
                  ),
                )
        const color =
          progressColors[depth > 0.72 ? 2 : depth > 0.42 ? 0 : 1][
            Math.round(completed * 64)
          ]
        context.beginPath()
        context.arc(point.x, point.y, size, 0, fullTurn)
        context.fillStyle = `rgba(${color}, ${opacity})`
        context.fill()
      }
    }

    const resize = () => {
      const bounds = container.getBoundingClientRect()
      const nextWidth = Math.round(bounds.width)
      const nextHeight = Math.round(bounds.height)
      const nextRatio = Math.min(window.devicePixelRatio || 1, 1.75)
      if (
        width === nextWidth &&
        height === nextHeight &&
        pixelRatio === nextRatio
      )
        return
      const compactChanged = width < 600 !== nextWidth < 600
      width = nextWidth
      height = nextHeight
      pixelRatio = nextRatio
      element.width = Math.round(width * pixelRatio)
      element.height = Math.round(height * pixelRatio)
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
      if (!particles.length || compactChanged) {
        particles = createParticles(width < 600)
        depthOrder = [...particles]
      }
      draw()
    }

    const paint = (time) => {
      if (previousTime !== null) elapsed += Math.min(time - previousTime, 64)
      previousTime = time
      if (time - paintedAt >= frameInterval) {
        const target = progressRef.current
        displayedProgress +=
          (target - displayedProgress) *
          (1 - Math.exp(-Math.min(time - paintedAt, 64) / 180))
        if (Math.abs(target - displayedProgress) < 0.001)
          displayedProgress = target
        draw()
        paintedAt = time
      }
      frame = window.requestAnimationFrame(paint)
    }

    const syncAnimation = () => {
      if (frame !== null) window.cancelAnimationFrame(frame)
      frame = null
      previousTime = null
      if (reducedMotion.matches) {
        displayedProgress = progressRef.current
        draw()
      } else if (activeRef.current && !document.hidden && inView) {
        frame = window.requestAnimationFrame(paint)
      }
    }

    const intersectionObserver =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(([entry]) => {
            inView = entry.isIntersecting
            syncAnimation()
          })
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)

    container.dataset.renderer = 'canvas'
    syncRef.current = syncAnimation
    refreshProgress.current = (settled) => {
      if (reducedMotion.matches || settled) {
        displayedProgress = progressRef.current
        draw()
      }
    }
    resize()
    intersectionObserver?.observe(container)
    resizeObserver?.observe(container)
    window.addEventListener('resize', resize)
    document.addEventListener('visibilitychange', syncAnimation)
    reducedMotion.addEventListener('change', syncAnimation)
    syncAnimation()

    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame)
      syncRef.current = null
      refreshProgress.current = null
      intersectionObserver?.disconnect()
      resizeObserver?.disconnect()
      window.removeEventListener('resize', resize)
      document.removeEventListener('visibilitychange', syncAnimation)
      reducedMotion.removeEventListener('change', syncAnimation)
      delete container.dataset.renderer
    }
  }, [])

  useEffect(() => {
    activeRef.current = active
    syncRef.current?.()
  }, [active])

  useEffect(() => {
    // Cancellation/polling failures clear the job counters. Preserve its last
    // color while the scene exits instead of making progress run backwards.
    if (job.state === 'cancelled' || job.state === 'error') return
    progressRef.current = progress
    refreshProgress.current?.(job.state === 'done' || job.state === 'queued')
    scene.current?.style.setProperty(
      '--discovery-progress',
      `${progress * 100}%`,
    )
  }, [progress, job.state])
  const status = stageLabel(job)

  return (
    <div ref={scene} className="discovery-search-motion" aria-hidden={!active}>
      <canvas
        ref={canvas}
        className="discovery-motion-canvas"
        aria-hidden="true"
      />
      <svg
        className="discovery-motion-fallback"
        viewBox="0 0 720 280"
        fill="none"
        aria-hidden="true"
        focusable="false"
      >
        <g>
          {fallbackPaths.map((path) => (
            <path key={path} d={path} />
          ))}
        </g>
        <g className="discovery-motion-completed">
          {fallbackPaths.map((path) => (
            <path key={path} d={path} />
          ))}
        </g>
      </svg>
      <div
        className="discovery-motion-accessible"
        role="progressbar"
        aria-label="Поиск музыки"
        aria-valuemin={0}
        aria-valuemax={total > 0 ? total : undefined}
        aria-valuenow={total > 0 ? processed : undefined}
        aria-valuetext={
          total > 0 ? `${status} Обработано ${processed} из ${total}` : status
        }
      />
      <span className="discovery-motion-accessible" role="status">
        {status}
      </span>
    </div>
  )
}
