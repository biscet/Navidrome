import { useEffect, useRef } from 'react'

// A quiet field of sound: animated points, with no imagery or external requests.
export default function Particles() {
  const ref = useRef(null)
  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame,
      width,
      height,
      time = 0,
      last = 0
    const colors = ['114,214,190', '164,183,224', '237,175,149']
    const points = Array.from({ length: 760 }, (_, i) => ({
      x: ((i * 73.37) % 997) / 997,
      y: ((i * 139.19) % 991) / 991,
      depth: 0.3 + ((i * 0.719) % 0.7),
      color: colors[i % 3],
    }))
    function draw() {
      ctx.clearRect(0, 0, width, height)
      for (const p of points) {
        const x = p.x * width
        const wave = Math.sin(p.x * 7 + time * 0.16) * height * 0.105
        const spread = Math.sin(p.y * Math.PI * 2 + p.x * 4 + time * 0.08)
        const y =
          height * 0.51 + wave + spread * height * (0.12 + p.depth * 0.16)
        const radius = 0.45 + p.depth * 1.25
        ctx.beginPath()
        ctx.fillStyle = `rgba(${p.color},${0.15 + p.depth * 0.5})`
        ctx.arc(x, y, radius, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      width = canvas.clientWidth
      height = canvas.clientHeight
      canvas.width = width * dpr
      canvas.height = height * dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      draw()
    }
    function tick(now) {
      if (now - last > 32) {
        time += 0.033
        draw()
        last = now
      }
      frame = requestAnimationFrame(tick)
    }
    function sync() {
      cancelAnimationFrame(frame)
      if (!motion.matches && !document.hidden)
        frame = requestAnimationFrame(tick)
      else draw()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    motion.addEventListener('change', sync)
    document.addEventListener('visibilitychange', sync)
    resize()
    sync()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      motion.removeEventListener('change', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])
  return <canvas ref={ref} className="studio-particles" aria-hidden="true" />
}
