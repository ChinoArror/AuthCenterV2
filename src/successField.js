// Particle ring behind the success screen. Shared with the separate LandingPage project (src/field.js): keep the two copies the same.
const { sin, cos, min, max, sqrt, exp, PI } = Math
const clamp = n => min(1, max(0, n))
function smooth(a, b, value) {
  const t = clamp((value - a) / (b - a))
  return t * t * (3 - 2 * t)
}

// Exact critically damped step. Retain velocity through turns and stops
// without introducing a bounce or depending on a particular refresh rate.
function follow(body, x, y, rate, dt) {
  const decay = exp(-rate * dt)
  const ex = body.dx - x, ey = body.dy - y
  const jx = (body.vx + rate * ex) * dt, jy = (body.vy + rate * ey) * dt
  body.dx = x + (ex + jx) * decay
  body.dy = y + (ey + jy) * decay
  body.vx = (body.vx - rate * jx) * decay
  body.vy = (body.vy - rate * jy) * decay
  return 1 - decay
}

// Sample the gradient only when the theme changes, never in the frame loop.
function ramp(colors) {
  const strip = document.createElement('canvas')
  strip.width = 256
  strip.height = 1
  const ctx = strip.getContext('2d')
  const gradient = ctx.createLinearGradient(0, 0, 256, 0)
  colors.forEach((color, i) => gradient.addColorStop([0, .45, .74, 1][i], color))
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 256, 1)
  const pixels = ctx.getImageData(0, 0, 256, 1).data
  return Array.from({ length: 256 }, (_, i) => {
    const j = i * 4
    return `rgb(${pixels[j]},${pixels[j+1]},${pixels[j+2]})`
  })
}

function makePoints(width, height, gap) {
  const points = []
  // Offset rows with stable jitter so resizing doesn't reshuffle every point.
  let seed = 491
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647
  for (let row = -4; row <= height / gap + 4; row++) {
    for (let col = -4; col <= width / gap + 4; col++) {
      const x = (col + (row & 1) * .5 + random() * .52) * gap
      const y = (row + random() * .52) * gap
      const size = .79 + .42 * random(), phase = random() * PI * 2
      points.push({
        x, y, size, phase, response: 1 + .24 * sin(phase),
        dx: 0, dy: 0, vx: 0, vy: 0, power: 0, angle: 0,
      })
    }
  }
  return points
}

export function createField(canvas, colors, paused) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  let palette = ramp(colors)
  let width, height, unit, radius, gap, aspect, points
  let tx, ty, tailX, tailY, center
  let time = 0, energy = 0, previous = 0, frame = 0

  function resize() {
    width = canvas.clientWidth
    height = canvas.clientHeight
    const scale = min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    ctx.lineCap = 'round'
    tx = tailX = width / 2
    ty = tailY = height / 2
    center = { dx: tx, dy: ty, vx: 0, vy: 0 }
    energy = 0
    // Matches the reference: the ring reaches past the top and bottom edges on a landscape window.
    radius = min(height * .6, width * .72)
    aspect = min(1.25, max(1, height / width))
    gap = max(17, radius / 11.6, sqrt(width * height / 2200))
    unit = min(1.24, .126 + radius / 765)
    points = makePoints(width, height, gap)
    render(0, true)
  }

  function render(dt = 0, initialize = false) {
    ctx.clearRect(0, 0, width, height)
    const t = time
    const { dx: cx, dy: cy } = center
    const size = radius * (1 + energy * .45 + .046 * sin(t * 1.52))
    const trailX = tailX - cx, trailY = tailY - cy
    const trail = sqrt(trailX * trailX + trailY * trailY)
    const stretch = min(.45, trail / radius * .65)
    const curl = .46 * energy * smooth(0, .35, trail / radius)
    const ax = trailX / (trail || 1), ay = trailY / (trail || 1)
    const centerX = cx + trailX * .22, centerY = cy + trailY * .22
    const strength = .87 + .13 * smooth(0, .68, t)
    const messageHalf = min(272, width * .5)

    for (const p of points) {
      // A slowly drifting field. Nearby marks share the same current.
      const u = p.x / radius, v = p.y / radius
      const wave = sin(u * 3.3 + v * 1.7 + t * 1.22)
      const eddy = cos(v * 4.2 - u * 1.3 - t * 1.43)
      const drift = t * (.92 + .21 * cos(p.phase)) + p.phase
      const x = p.x + gap * (.69 * eddy + .32 * wave + .23 * sin(drift))
      const y = p.y + gap * (.68 * wave - .34 * eddy + .23 * cos(drift))
      if (x < -gap || x > width + gap || y < -gap || y > height + gap) continue
      const dx = x - centerX, dy = (y - centerY) / aspect
      const distance = sqrt(dx * dx + dy * dy) || .01
      const nx = dx / distance, ny = dy / distance
      const along = nx * ax + ny * ay
      const edge = size * (1 + stretch * along * along + .065 * wave + .055 * eddy)
      const r = distance / edge
      const falloff = 1 - smooth(.92, 1.28, r)
      // Push outwards, packing points along the moving rim.
      const push = edge * .129 * min(r, .84) * falloff
      const power = smooth(.02, .91, r) * falloff
      // Let the moving front bend the strokes into its wake.
      const bend = (curl * (nx * ay - ny * ax) + .12 * wave) * power
      const offsetX = (nx - ny * bend) * push
      const offsetY = (ny + nx * bend) * push * aspect
      const angle = Math.atan2(ny * aspect, nx) + .16 * wave + .09 * eddy + bend
      if (initialize) {
        p.dx = offsetX
        p.dy = offsetY
        p.power = power
        p.angle = angle
      } else if (dt > 0) {
        const blend = follow(p, offsetX, offsetY, 29 * p.response, dt)
        p.power += (power - p.power) * blend
        // A short line looks the same turned through 180 degrees.
        const turn = angle - p.angle
        p.angle += (turn - PI * Math.round(turn / PI)) * (1 - exp(-17 * p.response * dt))
      }
      const px = x + p.dx, py = y + p.dy
      if (px < -10 || px > width + 10 || py < -10 || py > height + 10) continue

      const nearText = (1 - smooth(messageHalf - 12, messageHalf + 54, Math.abs(px - width/2)))
        * (1 - smooth(102, 158, Math.abs(py - height/2)))
      const weight = (.12 + .88 * p.power) * (1 - .84 * nearText)
      const thickness = max(.45, unit * (.66 + 5.4 * weight) * p.size * strength)
      // Elongated capsules, about 2.4 times longer than wide, as in the reference.
      const half = .7 * thickness, sx = cos(p.angle) * half, sy = sin(p.angle) * half

      // Low-frequency color waves travel independently of the pointer.
      const hue = .34 + .41 * sin(2.8 * u + 1.1 * v - 1.67 * t)
        + .32 * cos(3.6 * v - 1.5 * u + t * .95) + .16 * sin(1.9 * u + 3.2 * v + 1.7 * t)
      ctx.strokeStyle = palette[Math.round(clamp(hue) * 255)]
      ctx.globalAlpha = (.27 + .73 * smooth(.025, .36, p.power)) * (1 - nearText * .84)
      ctx.lineWidth = thickness
      ctx.beginPath()
      ctx.moveTo(px - sx, py - sy)
      ctx.lineTo(px + sx, py + sy)
      ctx.stroke()
    }
  }

  function tick(now) {
    const dt = previous ? min((now - previous) / 1000, .05) : 0
    previous = now
    time += dt
    follow(center, tx, ty, 14, dt)
    const speed = clamp(Math.hypot(center.vx, center.vy) / (radius * 3.6))
    energy += (speed - energy) * (1 - exp(-dt * (speed > energy ? 5 : 1.5)))
    const lag = 1 - exp(-dt * 3.2)
    tailX += (center.dx - tailX) * lag
    tailY += (center.dy - tailY) * lag
    render(dt)
    frame = requestAnimationFrame(tick)
  }

  function schedule() {
    cancelAnimationFrame(frame)
    previous = 0
    if (!paused && !document.hidden) frame = requestAnimationFrame(tick)
  }
  function move(event) {
    if (!event.isPrimary || paused) return
    tx = event.clientX
    ty = event.clientY
  }
  function reset() {
    tx = width / 2
    ty = height / 2
  }
  function release(event) {
    if (event.pointerType !== 'mouse') reset()
  }

  const events = new AbortController()
  const options = { signal: events.signal, passive: true }
  window.addEventListener('resize', resize, options)
  window.addEventListener('pointerdown', move, options)
  window.addEventListener('pointermove', move, options)
  window.addEventListener('pointerup', release, options)
  window.addEventListener('pointercancel', reset, options)
  document.documentElement.addEventListener('pointerleave', reset, options)
  document.addEventListener('visibilitychange', schedule, options)
  resize()
  schedule()
  return {
    recolor(colors) { palette = ramp(colors); render() },
    pause(value) { paused = value; schedule() },
    dispose() { events.abort(); cancelAnimationFrame(frame) },
  }
}
