import type { ModelInfo, ModelRef } from "@opencode/client"
import { client } from "./api"
import { hasVoice, RATE, wav } from "./audio"

export const MAX_SECONDS = 120

export const canDictate = () =>
  typeof MediaRecorder !== "undefined" && typeof AudioContext !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia)

/** The site's default model when it hears, for its speed; otherwise the first one that does. */
export function dictationModel(models: ModelInfo[], preferred?: ModelRef): ModelRef | undefined {
  const hearing = models.filter((model) => model.capabilities.input.includes("audio"))
  const model = hearing.find((item) => item.id === preferred?.id && item.providerID === preferred.providerID) ?? hearing[0]
  return model && { id: model.id, providerID: model.providerID }
}

export type Recording = { stop: () => Promise<Blob>; cancel: () => void }

export async function record(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true } })
  const recorder = new MediaRecorder(stream)
  const chunks: Blob[] = []
  recorder.ondataavailable = (event) => void chunks.push(event.data)
  const stopped = new Promise<Blob>((resolve) => {
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop())
      resolve(new Blob(chunks, { type: recorder.mimeType }))
    }
  })
  recorder.start()
  const stop = () => {
    if (recorder.state !== "inactive") recorder.stop()
    return stopped
  }
  return { stop, cancel: () => void stop() }
}

/** The words of a recording; empty when nobody spoke. */
export async function transcribe(blob: Blob, model: ModelRef): Promise<string> {
  const samples = await decode(blob)
  // Given silence, a model makes words up ("타이레놀"), so it only ever gets a recording with a voice in it.
  if (!hasVoice(samples)) return ""
  const input = {
    model,
    language: "ko",
    audio: { mime: "audio/wav", data: base64(wav(samples)) },
  }
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await client.experimental.generate.transcription(input)
      return result.text.replace(/<[^>]{1,20}>/g, "").trim()
    } catch (err) {
      // The server loads its models on the first of these calls and does not wait for them.
      if ((err as { _tag?: string })._tag !== "ModelNotFoundError" || attempt >= 6) throw err
      await new Promise((resolve) => setTimeout(resolve, 700))
    }
  }
}

/** Every browser records another format (WebM, MP4), and not all of them suit the models: send plain WAV. */
async function decode(blob: Blob) {
  const context = new AudioContext()
  try {
    const audio = await context.decodeAudioData(await blob.arrayBuffer())
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(audio.duration * RATE)), RATE)
    const source = offline.createBufferSource()
    source.buffer = audio
    source.connect(offline.destination)
    source.start()
    return (await offline.startRendering()).getChannelData(0)
  } finally {
    void context.close()
  }
}

function base64(bytes: Uint8Array) {
  let binary = ""
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}
