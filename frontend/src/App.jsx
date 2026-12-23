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
    if (last && (last + ' ' + word).length > 200) chunks.push(word.slice(0, 200))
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
    rec.interimResults = true
    rec.onspeechstart = () => setHearing(true)
    rec.onspeechend = () => setHearing(false)
    rec.onresult = (e) => {
      const results = Array.from(e.results)
      const text = results.map((r) => r[0].transcript).join('')
      setInput(text)
      if (results.at(-1).isFinal) askRef.current(text)
    }
    rec.onerror = (e) =>
      setError(
        e.error === 'not-allowed'
          ? 'Allow microphone access in your browser, or type your question.'
          : 'Could not hear you. Try again, or type your question.',
      )
    rec.onend = () => {
      setListening(false)
      setHearing(false)
    }
    recognition.current = rec
    rec.start()
    setListening(true)
  }

  function stopSpeaking() {
    player.current.run += 1
    player.current.audio?.pause()
    setSpeaking(null)
  }

  async function listen(text, i) {
    if (speaking === i) return stopSpeaking()
    stopSpeaking()
    const run = player.current.run
    setSpeaking(i)
    setError('')
    try {
      for (const chunk of toChunks(text)) {
        const res = await fetch(`${API_URL}/api/speak`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: chunk }),
        })
        if (!res.ok) throw new Error()
        const url = URL.createObjectURL(await res.blob())
        if (run !== player.current.run) return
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
    } catch {
      if (run === player.current.run) setError('Could not play the voice. Wait a minute and try again.')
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
      const res = await fetch(`${API_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: question, history }),
        signal: AbortSignal.timeout(90000),
      })
      const data = await res.json()
      if (!res.ok || !data.reply) {
        throw new Error(typeof data.detail === 'string' ? data.detail : '')
      }
      setMessages((all) => [...all, { role: 'assistant', content: data.reply }])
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
                  <Markdown remarkPlugins={[remarkGfm]}>{m.content}</Markdown>
                  <div className="actions">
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
          {loading && <div className="msg assistant">Writing an answer…</div>}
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
