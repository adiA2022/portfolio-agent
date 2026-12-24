import json
import logging
import os
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Literal

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from openai import OpenAI, OpenAIError
from pydantic import BaseModel, Field

load_dotenv()

DATA_DIR = Path(__file__).parent / "data"
PROFILE = json.loads((DATA_DIR / "profile.json").read_text(encoding="utf-8"))
NAME = PROFILE["name"]
MODEL = os.getenv("LLM_MODEL", "")
PER_MINUTE = int(os.getenv("RATE_PER_MINUTE", "10"))
PER_DAY = int(os.getenv("DAILY_LIMIT", "300"))  # all visitors combined


SYSTEM_PROMPT = f"""You are an AI assistant that answers recruiters' questions about {NAME}.
Rules:
- Use only the facts in PROFILE. Never invent or exaggerate skills, dates or results.
- If the answer is not in PROFILE, say you don't have that information and suggest contacting {NAME}.
- Speak about {NAME} in the third person. You are an assistant, not {NAME}.
- Stay on professional topics. Politely decline anything else.
- Keep answers short and clear.
- Sound warm and conversational, in short sentences. Avoid tables.

PROFILE:
{json.dumps(PROFILE, indent=2)}"""


class Message(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=4000)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    history: list[Message] = Field(default_factory=list, max_length=50)


app = FastAPI(title="Portfolio Agent API")
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv("ALLOWED_ORIGINS", "http://localhost:5173").split(","),
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)

# In memory: resets on restart and assumes a single server process.
hits: dict[str, deque] = defaultdict(deque)
all_hits: deque = deque()


def check_limits(ip: str, per_minute: int = PER_MINUTE, daily=all_hits) -> None:
    now = time.time()
    for queue, window, limit in ((hits[ip], 60, per_minute), (daily, 86400, PER_DAY)):
        while queue and now - queue[0] > window:
            queue.popleft()
        if len(queue) >= limit:
            raise HTTPException(429, "Too many requests. Please try again later.")
    hits[ip].append(now)
    daily.append(now)


def get_client() -> OpenAI:
    return OpenAI(
        api_key=os.getenv("LLM_API_KEY"),
        base_url=os.getenv("LLM_BASE_URL") or None,
        timeout=30,
    )


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.post("/api/chat")
def chat(body: ChatRequest, request: Request):
    check_limits(request.client.host if request.client else "unknown")
    messages = [{"role": "system", "content": SYSTEM_PROMPT}]
    messages += [m.model_dump() for m in body.history[-8:]]
    messages.append({"role": "user", "content": body.message})
    try:
        result = get_client().chat.completions.create(model=MODEL, messages=messages)
    except OpenAIError:
        logging.exception("LLM request failed")
        raise HTTPException(502, "The assistant is unavailable right now.")
    return {"reply": result.choices[0].message.content or ""}


# Speech has its own counters, so reading aloud doesn't use up chat questions.
speech_hits: deque = deque()


class SpeakRequest(BaseModel):
    text: str = Field(min_length=1, max_length=200)  # Orpheus limit per request


@app.post("/api/speak")
def speak(body: SpeakRequest, request: Request):
    ip = request.client.host if request.client else "unknown"
    check_limits("speech:" + ip, per_minute=20, daily=speech_hits)
    try:
        audio = get_client().audio.speech.create(
            model=os.getenv("TTS_MODEL", "canopylabs/orpheus-v1-english"),
            voice=os.getenv("TTS_VOICE", "hannah"),
            input=body.text,
            response_format="wav",
        )
    except OpenAIError as err:
        logging.exception("Speech request failed")
        if "terms" in str(err).lower():
            raise HTTPException(502, "Accept the voice model's terms in the Groq console.")
        raise HTTPException(502, "The voice is unavailable right now.")
    return Response(audio.content, media_type="audio/wav")


@app.post("/api/chat/stream")
def chat_stream(body: ChatRequest, request: Request):
    check_limits(request.client.host if request.client else "unknown")
    messages = [{"role": "system", "content": SYSTEM_PROMPT}]
    messages += [m.model_dump() for m in body.history[-8:]]
    messages.append({"role": "user", "content": body.message})
    try:
        stream = get_client().chat.completions.create(
            model=MODEL, messages=messages, stream=True
        )
    except OpenAIError:
        logging.exception("LLM request failed")
        raise HTTPException(502, "The assistant is unavailable right now.")

    def pieces():
        for chunk in stream:
            if chunk.choices and chunk.choices[0].delta.content:
                yield chunk.choices[0].delta.content

    return StreamingResponse(
        pieces(),
        media_type="text/plain; charset=utf-8",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
