"use strict";

/**
 * Audio Recorder (recorder.audio): the audio half of the meeting recorder.
 *
 * Mixes the meeting's remote audio and the local microphone in one
 * AudioContext and streams opus/webm chunks to the main process, which appends
 * them to <meeting>/audio.webm as they arrive (a crash keeps what was written).
 *
 * It must not change what Teams sends or hears:
 *  - it only OBSERVES: getUserMedia results and RTCPeerConnection "track"
 *    events are tapped, constraints and streams are passed through untouched;
 *  - it works on track.clone()s, so stopping our nodes never stops Teams' own
 *    tracks;
 *  - the mix goes to a MediaStreamDestination and is never connected to
 *    ctx.destination, so nothing is played back or echoed.
 * The local microphone leg is the stream Teams actually opened (after the
 * microphoneFilter tool), so a filtered device is what gets saved.
 *
 * When recorder.transcribe.endpoint is set, main also asks for self-contained
 * audio files of asrChunkSec seconds (a MediaRecorder started fresh each time,
 * because slices of one recording are not decodable on their own).
 *
 * Audio contents are never logged.
 */

const LOG = "[AudioRecorder]";
const SLICE_MS = 5000; // crash-safety granularity of audio.webm
const SCAN_MS = 2000;
const MAX_CHUNK_BYTES = 8 * 1024 * 1024;
const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm"];

class AudioRecorder {
  #ipc = null;
  #env = null;
  #remote = new Set(); // live remote audio tracks seen on peer connections
  #local = null; // newest live local microphone track
  #pcs = new Set(); // peer connections, so their receivers can be tapped even when no "track" event was seen
  #scanTimer = null;
  #tapped = "";
  #active = false;
  #ctx = null;
  #dest = null;
  #sources = new Map(); // track -> MediaStreamAudioSourceNode
  #recorder = null;
  #asrRecorder = null;
  #asrTimer = null;
  #segment = 0;
  #startedAt = 0;

  init(config, ipcRenderer, env = globalThis) {
    if (!config?.recorder?.enabled || !config.recorder.audio) {
      console.debug(`${LOG} Disabled`);
      return;
    }
    this.#ipc = ipcRenderer;
    this.#env = env;
    this.#patchGetUserMedia();
    this.#patchPeerConnection();
    ipcRenderer.on("plugin:recorder:command", (_event, command) => {
      if (command?.action === "start" && command.audio) this.#begin(command);
      else if (command?.action === "stop") this.#end();
      // The audio switch changed during a recording (the live transcript panel): start or stop only the audio.
      else if (command?.action === "audio") command.audio ? this.#begin(command) : this.#end();
    });
    console.info(`${LOG} Ready (recording starts with the meeting recorder)`);
  }

  // ── Observing Teams' media (read-only taps) ────────────────────────────────

  #patchGetUserMedia() {
    const md = this.#env.navigator?.mediaDevices;
    if (!md?.getUserMedia) return;
    const original = md.getUserMedia;
    const self = this;
    md.getUserMedia = function getUserMedia(constraints) {
      const result = original.call(this, constraints);
      if (constraints?.audio) {
        result.then((stream) => self.#onLocalStream(stream), () => {});
      }
      return result; // the very same promise and stream Teams asked for
    };
  }

  #patchPeerConnection() {
    const Orig = this.#env.RTCPeerConnection;
    if (!Orig) return;
    const self = this;
    const onTrack = (track) => this.#onRemoteTrack(track);
    function PatchedRTC(...args) {
      const pc = new Orig(...args);
      self.#pcs.add(pc);
      pc.addEventListener("connectionstatechange", () => pc.connectionState === "closed" && self.#pcs.delete(pc));
      pc.addEventListener("track", (e) => {
        if (e.track?.kind === "audio") onTrack(e.track);
      });
      return pc;
    }
    PatchedRTC.prototype = Orig.prototype;
    Object.setPrototypeOf(PatchedRTC, Orig);
    this.#env.RTCPeerConnection = PatchedRTC;
  }

  #onLocalStream(stream) {
    const track = stream?.getAudioTracks?.()[0];
    if (!track) return;
    if (this.#local && this.#local !== track) this.#disconnect(this.#local);
    this.#local = track;
    track.addEventListener("ended", () => {
      if (this.#local === track) this.#local = null;
      this.#disconnect(track);
    });
    if (this.#active) this.#connect(track);
  }

  #onRemoteTrack(track) {
    this.#remote.add(track);
    track.addEventListener("ended", () => {
      this.#remote.delete(track);
      this.#disconnect(track);
    });
    if (this.#active) this.#connect(track);
  }

  // ── Mixing and recording ───────────────────────────────────────────────────

  #connect(track) {
    if (!this.#ctx || this.#sources.has(track) || track.readyState === "ended") return;
    try {
      // A clone: stopping our copy can never stop Teams' track.
      const source = this.#ctx.createMediaStreamSource(new this.#env.MediaStream([track.clone()]));
      source.connect(this.#dest);
      this.#sources.set(track, source);
    } catch (error) {
      console.warn(`${LOG} Could not tap a track:`, error.message);
    }
  }

  // The speaker side: every live audio track a peer connection receives, and every audio/video element that plays a
  // MediaStream (same-origin frames included), is tapped, so remote voices are recorded even when no "track" event reached us.
  #scanRemote() {
    if (!this.#active) return;
    const found = new Set(this.#remote);
    for (const pc of this.#pcs) {
      try {
        for (const r of pc.getReceivers()) if (r.track?.kind === "audio") found.add(r.track);
      } catch {
        // closed connection
      }
    }
    for (const doc of this.#documents()) {
      for (const el of doc.querySelectorAll("audio,video")) {
        const stream = el.srcObject;
        if (stream?.getAudioTracks) for (const t of stream.getAudioTracks()) found.add(t);
      }
    }
    found.delete(this.#local);
    for (const track of found) {
      if (track.readyState === "live" && !this.#sources.has(track)) {
        track.addEventListener("ended", () => this.#disconnect(track), { once: true });
        this.#connect(track);
      }
    }
    const summary = `${this.#local ? 1 : 0} local, ${this.#sources.size - (this.#sources.has(this.#local) ? 1 : 0)} remote`;
    if (summary !== this.#tapped) {
      this.#tapped = summary;
      console.info(`${LOG} Tapped ${summary}`);
    }
  }

  #documents() {
    const docs = [this.#env.document].filter(Boolean);
    for (const frame of this.#env.document?.querySelectorAll?.("iframe") ?? []) {
      try {
        if (frame.contentDocument) docs.push(frame.contentDocument);
      } catch {
        // cross-origin frame
      }
    }
    return docs;
  }

  #disconnect(track) {
    const source = this.#sources.get(track);
    if (!source) return;
    try {
      source.disconnect();
    } catch {
      // already gone
    }
    this.#sources.delete(track);
  }

  #mime() {
    return MIME_CANDIDATES.find((m) => this.#env.MediaRecorder.isTypeSupported(m)) ?? "";
  }

  #begin({ asrChunkSec }) {
    if (this.#active) this.#end();
    const { AudioContext, MediaRecorder } = this.#env;
    if (!AudioContext || !MediaRecorder) {
      console.warn(`${LOG} Web Audio or MediaRecorder unavailable`);
      return;
    }
    try {
      this.#ctx = new AudioContext();
      this.#ctx.resume?.().catch(() => {});
      this.#dest = this.#ctx.createMediaStreamDestination();
      this.#active = true;
      if (this.#local) this.#connect(this.#local);
      for (const t of this.#remote) this.#connect(t);
      this.#scanRemote();
      this.#scanTimer = setInterval(() => this.#scanRemote(), SCAN_MS);

      const mimeType = this.#mime();
      const options = { audioBitsPerSecond: 32000, ...(mimeType ? { mimeType } : {}) };
      this.#startedAt = Date.now();
      const startedAt = this.#startedAt;
      const segment = this.#segment++;
      this.#recorder = new MediaRecorder(this.#dest.stream, options);
      this.#recorder.ondataavailable = async (e) => {
        if (!e.data || e.data.size === 0 || e.data.size > MAX_CHUNK_BYTES) return;
        this.#ipc.send("plugin:recorder:audio-chunk", { segment, startedAt, data: new Uint8Array(await e.data.arrayBuffer()) });
      };
      this.#recorder.start(SLICE_MS);
      if (asrChunkSec > 0) this.#cycleAsr(asrChunkSec, options);
      console.info(`${LOG} Recording audio`);
    } catch (error) {
      console.warn(`${LOG} Could not start:`, error.message);
      this.#end();
    }
  }

  // Each ASR file is a fresh MediaRecorder so it is decodable on its own.
  #cycleAsr(seconds, options) {
    if (!this.#active) return;
    const rec = new this.#env.MediaRecorder(this.#dest.stream, options);
    const parts = [];
    const startedAt = Date.now();
    rec.ondataavailable = (e) => e.data?.size && parts.push(e.data);
    rec.onstop = async () => {
      const blob = new this.#env.Blob(parts, { type: options.mimeType || "audio/webm" });
      if (blob.size > 0 && blob.size <= MAX_CHUNK_BYTES) {
        this.#ipc.send("plugin:recorder:asr-chunk", {
          startedAt,
          endedAt: Date.now(),
          data: new Uint8Array(await blob.arrayBuffer()),
        });
      }
      this.#cycleAsr(seconds, options);
    };
    rec.start();
    this.#asrRecorder = rec;
    this.#asrTimer = setTimeout(() => rec.state !== "inactive" && rec.stop(), seconds * 1000);
  }

  #end() {
    const wasActive = this.#active;
    this.#active = false;
    clearTimeout(this.#asrTimer);
    clearInterval(this.#scanTimer);
    this.#scanTimer = null;
    this.#tapped = "";
    for (const rec of [this.#asrRecorder, this.#recorder]) {
      try {
        if (rec && rec.state !== "inactive") rec.stop();
      } catch {
        // already stopped
      }
    }
    this.#asrRecorder = null;
    this.#recorder = null;
    for (const track of [...this.#sources.keys()]) this.#disconnect(track);
    try {
      this.#ctx?.close();
    } catch {
      // already closed
    }
    this.#ctx = null;
    this.#dest = null;
    if (wasActive) console.info(`${LOG} Stopped`);
  }

  /** Release everything (used by tests). */
  dispose() {
    this.#end();
  }
}

module.exports = new AudioRecorder();
