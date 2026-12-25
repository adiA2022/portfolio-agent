import { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

const API_URL = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000'

const SUGGESTIONS = [
  'What projects has Aditya built?',
  'Tell me about his work experience',
  'What did he study?',
  'What are his technical skills?',
]

const LINKS = [
  ['Email', 'mailto:anandaditya2022@gmail.com'],
  ['GitHub', 'https://github.com/adiA2022'],
  ['LinkedIn', 'https://www.linkedin.com/in/aditya-anand-a2a04b217/'],
]

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition

function initialTheme() {
  try {
    const saved = localStorage.getItem('theme')
    if (saved) return saved
  } catch { /* storage blocked */ }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

// Orpheus accepts up to 200 characters per request.
function toChunks(text) {
  const clean = text.replace(/[*#`|_>]/g, '').replace(/\s+/g, ' ').trim()
  const chunks = ['']
  for (const word of clean.split(' ')) {
    const last = chunks.at(-1)
    const limit = chunks.length === 1 ? 80 : 200
    if (last && (last + ' ' + word).length > limit) chunks.push(word.slice(0, 200))
    else chunks[chunks.length - 1] = (last + ' ' + word).trim().slice(0, 200)
  }
  return chunks.filter(Boolean).slice(0, 5) // limits cost on long answers
}

export default function App() {
  const [theme, setTheme] = useState(initialTheme)
  const [listening, setListening] = useState(false)
  const [hearing, setHearing] = useState(false)
  const [speaking, setSpeaking] = useState(null)
  const [notice, setNotice] = useState('')
  const recognition = useRef(null)
  const askRef = useRef(null)
  const player = useRef({ run: 0, audio: null })
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const end = useRef(null)

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' })
  }, [messages, loading, error])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try { localStorage.setItem('theme', theme) } catch { /* storage blocked */ }
  }, [theme])

  // Stop the microphone and voice if the page closes.
  useEffect(() => () => {
    recognition.current?.abort()
    player.current.run += 1
    player.current.audio?.pause()
  }, [])

  function toggleMic() {
    if (listening) return recognition.current?.stop()
    stopSpeaking()
    setError('')
    const rec = new Recognition()
    rec.lang = 'en-IN'
    rec.continuous = true
    rec.interimResults = true
    let text = ''
    let timer
    let failed = false

    rec.onspeechstart = () => setHearing(true)
    rec.onspeechend = () => setHearing(false)
    rec.onresult = (e) => {
      text = Array.from(e.results).map((r) => r[0].transcript).join(' ')
      setInput(text)
      clearTimeout(timer)
      timer = setTimeout(() => rec.stop(), 3000)
    }
    rec.onerror = (e) => {
      if (e.error === 'no-speech') return
      failed = true
      if (e.error !== 'aborted') {
        setError('Could not use the microphone. Check permission, or type your question.')
      }
    }
    rec.onend = () => {
      clearTimeout(timer)
      setListening(false)
      setHearing(false)
      if (!failed && text.trim()) askRef.current(text)
    }
    recognition.current = rec
    rec.start()
    setListening(true)
  }

  function stopSpeaking() {
    player.current.run += 1
    player.current.audio?.pause()
    window.speechSynthesis?.cancel()
    setSpeaking(null)
  }

  async function listen(text, i) {
    if (speaking === i) return stopSpeaking()
    stopSpeaking()
    const run = player.current.run
    setSpeaking(i)
    setError('')
    try {
      const parts = toChunks(text)
      const load = async (chunk) => {
        const res = await fetch(`${API_URL}/api/speak`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: chunk }),
        })
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          throw new Error(typeof data.detail === 'string' ? data.detail : '')
        }
        return res.blob()
      }
      let next = load(parts[0])
      for (let n = 0; n < parts.length; n++) {
        const blob = await next
        if (run !== player.current.run) return
        if (n + 1 < parts.length) {
          next = load(parts[n + 1]) // prepare while this one plays
          next.catch(() => {}) // handled when awaited
        }
        const url = URL.createObjectURL(blob)
        const audio = new Audio(url)
        player.current.audio = audio
        await new Promise((done, fail) => {
          audio.onended = audio.onpause = done
          audio.onerror = fail
          audio.play().catch(fail)
        })
        URL.revokeObjectURL(url)
        if (run !== player.current.run) return
      }
    } catch (err) {
      if (run !== player.current.run) return
      if (!window.speechSynthesis) {
        setError('Could not play the voice.')
      } else {
        setError(`Using your browser's voice. ${err.message}`)
        window.speechSynthesis.cancel()
        const speech = new SpeechSynthesisUtterance(toChunks(text).join(' '))
        await new Promise((done) => {
          speech.onend = speech.onerror = done
          window.speechSynthesis.speak(speech)
        })
      }
    }
    if (run === player.current.run) setSpeaking(null)
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text)
      setNotice('Copied')
    } catch {
      setNotice(text)
    }
    setTimeout(() => setNotice(''), 2500)
  }

  async function ask(text) {
    const question = text.trim()
    if (!question || loading) return
    const history = messages
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }))
    setMessages([...messages, { role: 'user', content: question }])
    setInput('')
    setError('')
    setLoading(true)
    try {
      const res = await fetch(`${API_URL}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: question, history }),
        signal: AbortSignal.timeout(90000),
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(typeof data.detail === 'string' ? data.detail : '')
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      // Groq can deliver a whole answer in under a second, so reveal it
      // at a steady pace as it arrives.
      let reply = ''
      let shown = 0
      let finished = false
      let failure
      const receive = (async () => {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          reply += value
        }
      })()
        .catch((e) => { failure = e })
        .finally(() => { finished = true })
      while (!finished || shown < reply.length) {
        await new Promise((r) => setTimeout(r, 30))
        if (failure) break
        if (shown >= reply.length) continue
        shown = Math.min(reply.length, shown + 4)
        setMessages([
          ...messages,
          { role: 'user', content: question },
          { role: 'assistant', content: reply.slice(0, shown) },
        ])
      }
      await receive
      if (failure) throw failure
      if (!reply) throw new Error('')
    } catch (err) {
      // Drop the unanswered question and put it back in the box to resend.
      setMessages(messages)
      setInput(question)
      setError(
        (err.name === 'Error' && err.message) ||
          'Could not get an answer. Check your connection and send it again.',
      )
    } finally {
      setLoading(false)
    }
  }

  askRef.current = ask
  const mood = hearing ? 'hearing' : listening ? 'listening'
    : speaking !== null ? 'speaking' : loading ? 'thinking' : 'idle'
  const status = {
    hearing: 'I can hear you', listening: 'Listening, go ahead',
    speaking: 'Speaking', thinking: 'Thinking', idle: '',
  }[mood]
  const asked = messages.map((m) => m.content)
  const followUps = SUGGESTIONS.filter((s) => !asked.includes(s))

  function submit(e) {
    e.preventDefault()
    ask(input)
  }

  return (
    <div className="page">
      <header>
        <div className={`orb ${mood}`} aria-hidden="true">
          <i /><i /><i /><b />
        </div>
        <div className="status" role="status">{status}</div>
        <h1>Aditya Anand</h1>
        <p>Robotics trainer and computer science graduate. Ask my AI assistant about my work.</p>
        <nav>
          {LINKS.map(([label, href]) => (
            <a
              key={label}
              href={href}
              {...(href.startsWith('http') && { target: '_blank', rel: 'noopener noreferrer' })}
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="tools">
          <button onClick={() => copy('anandaditya2022@gmail.com')}>Copy email</button>
          <button onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? 'Light mode' : 'Dark mode'}
          </button>
          <button
            disabled={loading || messages.length === 0}
            onClick={() => { stopSpeaking(); setMessages([]); setError('') }}
          >
            New chat
          </button>
        </div>
        <span role="status">{notice}</span>
        <small>AI answers can be wrong. Please confirm important details with Aditya.</small>
      </header>

      <main>
        <div className="log" aria-live="polite">
          {messages.length === 0 && !loading && (
            <div className="start">
              <h2>What would you like to know?</h2>
              {SUGGESTIONS.map((s) => (
                <button key={s} onClick={() => ask(s)}>{s}</button>
              ))}
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`msg ${m.role}`}>
              {m.role === 'assistant' ? (
                <>
                  <Markdown remarkPlugins={[remarkGfm]} disallowedElements={['img']}>{m.content}</Markdown>
                  <div className="actions" hidden={loading && i === messages.length - 1}>
                    <button onClick={() => listen(m.content, i)}>
                      {speaking === i ? 'Stop' : 'Read aloud'}
                    </button>
                    <button onClick={() => copy(m.content)}>Copy</button>
                  </div>
                </>
              ) : (
                m.content
              )}
            </div>
          ))}
          {loading && messages.at(-1)?.role === 'user' && <div className="msg assistant">Writing an answer…</div>}
          {error && <div className="error" role="alert">{error}</div>}
          {!loading && messages.length > 0 && followUps.length > 0 && (
            <div className="chips">
              {followUps.map((s) => (
                <button key={s} onClick={() => ask(s)}>{s}</button>
              ))}
            </div>
          )}
          <div ref={end} />
        </div>

        <form onSubmit={submit}>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about projects, skills or education"
            aria-label="Your question"
            maxLength={1000}
          />
          {Recognition && (
            <button type="button" onClick={toggleMic} disabled={loading} aria-pressed={listening}>
              {listening ? 'Stop' : '🎤 Speak'}
            </button>
          )}
          <button className="send" disabled={loading || !input.trim()}>Send</button>
        </form>
      </main>
    </div>
  )
}
