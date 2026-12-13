// One small video player for the hero film, the home voice demo and the guide's last step.
// With JavaScript: the poster, one centre button, a thin progress bar and two corner buttons.
export const playerCopy = {
  en: {
    hero: 'ForeverLink film: ChatGPT reads a WoW Forever character',
    voice: 'Asking ChatGPT Voice while playing WoW Forever: will I get my epic mount today?',
    play: 'Play video', pause: 'Pause video', replay: 'Replay video', seek: 'Video progress',
    on: 'Turn sound on', off: 'Turn sound off', full: 'Full screen', exit: 'Exit full screen',
  },
  zh: {
    hero: 'ForeverLink 宣传片：ChatGPT 读取《魔兽世界：无限》角色',
    voice: '玩《魔兽世界：无限》时用 ChatGPT 语音问：今天能拿到千金马吗？',
    play: '播放视频', pause: '暂停视频', replay: '重新播放', seek: '播放进度',
    on: '打开声音', off: '关闭声音', full: '全屏', exit: '退出全屏',
  },
}

const glyph = (cls, body, attrs = 'fill="currentColor"') =>
  `<svg class="${cls}" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" ${attrs}>${body}</svg>`
const line = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'
const speaker = '<path fill="currentColor" stroke="none" d="M3 9h3.5L11 5v14l-4.5-4H3z"/>'
// Both icons of each toggle stay in the DOM so they can cross-fade.
const icons = {
  big: glyph('icon-a', '<path d="M5.5 5.1v13.8a1 1 0 0 0 1.52.85l11.2-6.9a1 1 0 0 0 0-1.7L7.02 4.25A1 1 0 0 0 5.5 5.1Z"/>')
    + glyph('icon-b', '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 3.5v4.2h4.2"/>', line),
  mute: glyph('icon-a', speaker + '<path d="M14.5 9a4.5 4.5 0 0 1 0 6M17 6.5a8 8 0 0 1 0 11"/>', line)
    + glyph('icon-b', speaker + '<path d="m15 9.5 5 5m0-5-5 5"/>', line),
  full: glyph('icon-a', '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>', line)
    + glyph('icon-b', '<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/>', line),
}

// hero: muted autoplay loop until the visitor clicks it (it loops without JavaScript too).
// watch: poster first, plays with sound; its native controls are the no-JavaScript fallback.
export function player(lang, {hero = false, label, cls = ''} = {}) {
  const c = playerCopy[lang]
  const name = label ?? (hero ? c.hero : c.voice)
  // The hero plays the 16:9 introduction film; the voice demo is the 3:4 short.
  const file = hero ? `film-${lang}` : `hero-voice-${lang}`
  const poster = `/media/${file}.webp`
  const src = `/media/${file}.mp4`
  const size = hero ? 'width="1600" height="900"' : 'width="720" height="960"'
  const tag = hero ? 'figure' : 'div'
  const video = hero
    ? `<video autoplay muted loop playsinline preload="metadata" poster="${poster}" ${size} aria-label="${name}"><source src="${src}" type="video/mp4"></video>`
    : `<video controls playsinline preload="none" poster="${poster}" src="${src}" ${size} aria-label="${name}"></video>`
  return `<${tag} class="player${cls ? ' ' + cls : ''}" data-mode="${hero ? 'hero' : 'watch'}" data-state="${hero ? 'playing' : 'poster'}"${hero ? ' data-muted' : ''} tabindex="0"${hero ? '' : ' role="group"'} aria-label="${name}"
    data-play="${c.play}" data-pause="${c.pause}" data-replay="${c.replay}" data-on="${c.on}" data-off="${c.off}" data-full="${c.full}" data-exit="${c.exit}">
    <div class="player-screen" style="background-image: url(${poster})">
      ${video}
      <button type="button" class="player-big" aria-label="${c.play}"><span class="swap">${icons.big}</span></button>
      <div class="player-bar player-ui" role="slider" tabindex="0" aria-label="${c.seek}" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"><span class="player-track"><span class="player-fill"></span></span></div>
      <div class="player-corner player-ui">
        <button type="button" class="player-mute" aria-label="${hero ? c.on : c.off}"><span class="swap">${icons.mute}</span></button>
        <button type="button" class="player-full" aria-label="${c.full}"><span class="swap">${icons.full}</span></button>
      </div>
    </div>
  </${tag}>`
}

export const playerScript = `
// Click the picture to play or pause; the hero restarts with sound the first time it is clicked.
{
const players = [...document.querySelectorAll('.player')]
const still = matchMedia('(prefers-reduced-motion: reduce)').matches
const clock = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0')
for (const player of players) {
  const video = player.querySelector('video')
  const big = player.querySelector('.player-big')
  const bar = player.querySelector('.player-bar')
  const mute = player.querySelector('.player-mute')
  const full = player.querySelector('.player-full')
  const ui = player.querySelectorAll('.player-ui')
  const label = player.dataset
  const hero = label.mode === 'hero'
  let engaged = false
  let idle
  // Native controls are only the no-JavaScript fallback.
  video.controls = false
  let frame

  function setState(state) {
    player.dataset.state = state
    big.inert = state === 'playing'
    for (const part of ui) part.inert = state === 'poster' || state === 'ended'
    big.setAttribute('aria-label', state === 'ended' ? label.replay : label.play)
    wake()
  }
  function sync() {
    player.toggleAttribute('data-muted', video.muted)
    mute.setAttribute('aria-label', video.muted ? label.on : label.off)
  }
  function progress() {
    const duration = video.duration || 0
    bar.style.setProperty('--p', duration ? Math.min(1, video.currentTime / duration) : 0)
  }
  function describe() {
    const duration = video.duration || 0
    bar.setAttribute('aria-valuemax', Math.round(duration))
    bar.setAttribute('aria-valuenow', Math.round(video.currentTime))
    bar.setAttribute('aria-valuetext', clock(video.currentTime) + ' / ' + clock(duration))
    progress()
  }
  function tick() {
    progress()
    frame = video.paused ? 0 : requestAnimationFrame(tick)
  }
  // Controls fade 2 s after the last pointer move while the clip plays.
  function wake() {
    player.classList.remove('idle')
    clearTimeout(idle)
    if (!video.paused) idle = setTimeout(() => player.classList.add('idle'), 2000)
  }
  // A deliberate watch: sound on, and the hero leaves its muted loop and starts over.
  function watch() {
    engaged = true
    video.loop = false
    video.muted = false
    if (hero) video.currentTime = 0
    video.play().catch(() => {})
  }
  function toggle() {
    if (!engaged) return watch()
    if (video.paused) return video.play().catch(() => {})
    video.pause()
  }
  function seek(time) {
    if (!video.duration) return
    video.currentTime = Math.max(0, Math.min(video.duration, time))
    describe()
  }
  function fullscreen() {
    if (document.fullscreenElement) return document.exitFullscreen()
    if (player.requestFullscreen) return player.requestFullscreen().catch(() => {})
    if (video.webkitEnterFullscreen) video.webkitEnterFullscreen()
  }

  video.addEventListener('click', toggle)
  big.addEventListener('click', toggle)
  mute.addEventListener('click', () => {
    if (!engaged && hero) return watch()
    video.muted = !video.muted
  })
  full.hidden = !player.requestFullscreen && !video.webkitEnterFullscreen
  full.addEventListener('click', fullscreen)
  document.addEventListener('fullscreenchange', () => {
    const on = document.fullscreenElement === player
    player.toggleAttribute('data-fullscreen', on)
    full.setAttribute('aria-label', on ? label.exit : label.full)
  })
  video.addEventListener('play', () => {
    setState('playing')
    cancelAnimationFrame(frame)
    tick()
    // Only one clip talks at a time.
    if (!video.muted) for (const other of players) if (other !== player) {
      const clip = other.querySelector('video')
      if (!clip.muted) clip.pause()
    }
  })
  video.addEventListener('pause', () => { if (!video.ended) setState(video.currentTime || engaged ? 'paused' : 'poster') })
  video.addEventListener('ended', () => setState('ended'))
  video.addEventListener('volumechange', sync)
  for (const event of ['timeupdate', 'durationchange', 'seeked', 'loadedmetadata']) video.addEventListener(event, describe)

  // The bar scrubs on press and drag.
  bar.addEventListener('pointerdown', event => {
    if (!video.duration || event.button) return
    bar.setPointerCapture(event.pointerId)
    bar.classList.add('dragging')
    const move = event => {
      const box = bar.getBoundingClientRect()
      seek((event.clientX - box.left) / box.width * video.duration)
    }
    const end = () => {
      bar.classList.remove('dragging')
      bar.removeEventListener('pointermove', move)
      bar.removeEventListener('pointerup', end)
      bar.removeEventListener('pointercancel', end)
    }
    move(event)
    bar.addEventListener('pointermove', move)
    bar.addEventListener('pointerup', end)
    bar.addEventListener('pointercancel', end)
  })
  player.addEventListener('pointermove', wake)
  player.addEventListener('pointerdown', wake)
  player.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const key = event.key.toLowerCase()
    const button = event.target.closest('button')
    if (button && (key === ' ' || key === 'enter')) return
    const actions = {
      ' ': toggle, k: toggle, m: () => mute.click(), f: fullscreen,
      arrowleft: () => seek(video.currentTime - 5), arrowright: () => seek(video.currentTime + 5),
    }
    if (!actions[key]) return
    event.preventDefault()
    wake()
    actions[key]()
  })

  sync()
  describe()
  if (hero && still) {
    video.autoplay = false
    video.pause()
    setState('poster')
  } else if (hero) {
    setState('playing')
    video.play().catch(() => { if (video.paused) setState('poster') })
  } else {
    setState('poster')
  }
  player.classList.add('ready')
}
}
`
