import { useCallback, useEffect, useRef, useState } from "react";
import { aiAssistantService } from "../../../services/api/aiAssistantService";
import CloseButton from "../../../ui/CloseButton/CloseButton";
import { Icon } from "./overviewUi";

/**
 * AIAssistantPanel.jsx
 * -----------------------------------------------------------------------
 * The dashboard's AI assistant panel: suggested questions per role, the chat,
 * and rendering of the assistant's formatted answers.
 */

const ADMIN_AI_SUGGESTIONS = [
  "Give me today's summary",
  "Show integration issues",
  "Show unhappy leads",
  "Show duplicate leads",
  "Check dealer health",
  "Show SLA breaches",
];

const DEALER_AI_SUGGESTIONS = [
  "Show my recent leads",
  "Show my unhappy leads",
  "Any SLA issues on my leads?",
  "Details on [customer name]",
  "My pending leads",
  "How is a lead marked lost?",
];

// Minimal markdown-lite rendering for assistant replies — **bold**, "-"/"•"
// bullet lines, "1." numbered lines, and blank-line paragraph breaks. Not a
// general markdown parser (no tables/links/code blocks): the system prompt
// only ever produces this small, predictable subset (short prose plus
// simple metric lists), so a tiny hand-rolled pass avoids pulling in
// react-markdown's whole remark/rehype dependency tree for a feature this
// small. Pure function, defined once at module scope — never recreated per
// render.
function renderAssistantText(text) {
  const lines = String(text || "").split("\n");
  const blocks = [];
  let currentList = null;

  const flushList = () => {
    if (currentList) {
      blocks.push(currentList);
      currentList = null;
    }
  };

  lines.forEach((rawLine) => {
    const line = rawLine.trim();
    const bulletMatch = /^[-•]\s+(.*)$/.exec(line);
    const numberedMatch = /^\d+[.)]\s+(.*)$/.exec(line);

    if (bulletMatch) {
      if (!currentList || currentList.type !== "ul") {
        flushList();
        currentList = { type: "ul", items: [] };
      }
      currentList.items.push(bulletMatch[1]);
    } else if (numberedMatch) {
      if (!currentList || currentList.type !== "ol") {
        flushList();
        currentList = { type: "ol", items: [] };
      }
      currentList.items.push(numberedMatch[1]);
    } else {
      flushList();
      blocks.push(line ? { type: "p", text: line } : { type: "br" });
    }
  });
  flushList();

  const renderInline = (str, key) =>
    str
      .split(/(\*\*[^*]+\*\*)/g)
      .filter(Boolean)
      .map((part, i) =>
        part.startsWith("**") && part.endsWith("**") ? (
          <strong key={`${key}-${i}`}>{part.slice(2, -2)}</strong>
        ) : (
          <span key={`${key}-${i}`}>{part}</span>
        )
      );

  return blocks.map((block, i) => {
    if (block.type === "ul") {
      return (
        <ul key={i} className="ai-msg__list">
          {block.items.map((item, j) => (
            <li key={j}>{renderInline(item, `ul-${i}-${j}`)}</li>
          ))}
        </ul>
      );
    }
    if (block.type === "ol") {
      return (
        <ol key={i} className="ai-msg__list">
          {block.items.map((item, j) => (
            <li key={j}>{renderInline(item, `ol-${i}-${j}`)}</li>
          ))}
        </ol>
      );
    }
    if (block.type === "br") return <br key={i} />;
    return (
      <p key={i} className="ai-msg__p">
        {renderInline(block.text, `p-${i}`)}
      </p>
    );
  });
}

function AIAssistantPanel({ isDealer }) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState([]);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [nearBottom, setNearBottom] = useState(true);

  const mediaRecorderRef = useRef(null);
  const chunksRef = useRef([]);
  const audioPlayerRef = useRef(null);
  const messagesEndRef = useRef(null);
  const bodyRef = useRef(null);

  const busy = sending || recording || transcribing;
  const suggestions = isDealer ? DEALER_AI_SUGGESTIONS : ADMIN_AI_SUGGESTIONS;

  // Only auto-scroll while the user is already near the bottom — someone
  // reading back up through history shouldn't get yanked down by a new
  // chunk arriving. See handleScroll/scrollToLatest below for the other
  // half of this (the "jump to latest" pill).
  useEffect(() => {
    if (nearBottom) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [messages, nearBottom]);

  const handleScroll = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    setNearBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  }, []);

  const scrollToLatest = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    setNearBottom(true);
  }, []);

  const historyForApi = useCallback(
    () => messages.map((m) => ({ role: m.role, text: m.text })),
    [messages]
  );

  const handleSend = useCallback(async (text) => {
    const prompt = (text ?? input).trim();
    if (!prompt || busy) return;

    const priorHistory = historyForApi();
    // Both bubbles land in one state update: the user's message, and an
    // empty assistant placeholder (renders as the typing dots, replaced
    // with the full reply once it arrives — see the note in
    // aiAssistantService.js on why this isn't true token streaming).
    setMessages((m) => [...m, { role: "user", text: prompt }, { role: "assistant", text: "" }]);
    setInput("");
    setSending(true);

    try {
      const { reply, audio } = await aiAssistantService.ask(prompt, priorHistory);
      setMessages((m) => {
        const next = [...m];
        next[next.length - 1] = { role: "assistant", text: reply || next[next.length - 1].text };
        return next;
      });
      if (audio && audioPlayerRef.current) {
        audioPlayerRef.current.src = `data:audio/wav;base64,${audio}`;
        audioPlayerRef.current.play().catch(() => {});
      }
    } catch (err) {
      setMessages((m) => {
        const next = [...m];
        next[next.length - 1] = {
          role: "assistant",
          text: err?.response?.data?.error || "Sorry, I couldn't reach the assistant just now.",
          failed: true,
          retryPrompt: prompt,
        };
        return next;
      });
    } finally {
      setSending(false);
    }
  }, [input, busy, historyForApi]);

  async function startRecording() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = ["audio/webm", "audio/mp4", "audio/ogg"].find(
        (t) => window.MediaRecorder?.isTypeSupported?.(t)
      );
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        await handleVoiceMessage(blob);
      };

      recorder.start();
      mediaRecorderRef.current = recorder;
      setRecording(true);
    } catch (_) {
      setMessages((m) => [...m, {
        role: "assistant",
        text: "I need microphone access to hear you — please allow it and try again.",
      }]);
    }
  }

  function stopRecording() {
    mediaRecorderRef.current?.stop();
    setRecording(false);
  }

  // Mic button behaves differently depending on current state:
  //   idle      -> start recording
  //   listening -> stop recording (sends what was captured)
  //   speaking  -> interrupt TTS playback immediately, return to idle
  //                (does NOT auto-start a new recording — a separate click
  //                does that, matching the requested state table)
  // Deliberately does nothing while "processing" (transcribing/sending) —
  // there's no in-flight audio or recording to stop at that point.
  // A plain function, not useCallback: it must call this render's
  // startRecording, whose onstop handler sends the current chat history.
  function handleMicClick() {
    if (speaking) {
      const el = audioPlayerRef.current;
      if (el) {
        el.pause();
        el.currentTime = 0;
      }
      setSpeaking(false); // belt-and-suspenders: pause() already fires onPause above
      return;
    }
    if (recording) {
      stopRecording();
    } else {
      startRecording();
    }
  }

  async function handleVoiceMessage(blob) {
    setTranscribing(true);
    try {
      const { transcript } = await aiAssistantService.transcribe(blob);
      setTranscribing(false);
      if (!transcript || !transcript.trim()) {
        setMessages((m) => [...m, {
          role: "assistant",
          text: "I couldn't make out what you said — could you try again?",
        }]);
        return;
      }
      // From here on it's identical to a typed message: your words appear
      // as a normal user bubble immediately, then handleSend pushes the
      // thinking placeholder and calls the same /ai-assistant/query
      // endpoint (with its existing TTS playback) that typed messages
      // already use — voice only changes how the text got here.
      await handleSend(transcript.trim());
    } catch (err) {
      setTranscribing(false);
      setMessages((m) => [...m, {
        role: "assistant",
        text: err?.response?.data?.error || "Sorry, I couldn't process that recording.",
      }]);
    }
  }

  return (
    <>
      <button
        type="button"
        className="ai-fab"
        onClick={() => setOpen((o) => !o)}
        aria-label="Open AI Assistant"
      >
        <Icon name="spark" size={22} />
      </button>

      <div className={`ai-panel${open ? " ai-panel--open" : ""}`} role="dialog" aria-label="AI Assistant">
        <div className="ai-panel__header">
          <div className="ai-panel__title">
            <span className="ai-panel__badge"><Icon name="zap" size={14} /></span>
            <div>
              <h3>AI Assistant</h3>
              <p>{isDealer ? "Your dealer copilot" : "Your network copilot"}</p>
            </div>
          </div>
          <CloseButton onClick={() => setOpen(false)} label="Close AI Assistant" />
        </div>

        <div className="ai-panel__body" ref={bodyRef} onScroll={handleScroll}>
          {messages.length === 0 ? (
            <div className="ai-panel__empty">
              <span className="ai-panel__empty-icon"><Icon name="zap" size={20} /></span>
              <h4>MG Motor Assistant</h4>
              <p>Ask me anything about your dealers, leads, integrations or dashboard.</p>
              <div className="ai-panel__suggestions">
                {suggestions.map((s) => (
                  <button type="button" key={s} className="ai-chip" onClick={() => handleSend(s)} disabled={busy}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="ai-panel__messages">
              {messages.map((m, i) => {
                const isEmptyAssistant = m.role === "assistant" && !m.text && !m.failed;
                return (
                  <div
                    key={i}
                    className={`ai-msg ai-msg--${m.role}${isEmptyAssistant ? " ai-msg--typing" : ""}${m.failed ? " ai-msg--error" : ""}`}
                  >
                    {m.role === "assistant" ? (
                      // Keying on isEmptyAssistant gives the dots->text
                      // swap a fresh mount, so it picks up
                      // .ai-msg__content's fade-in instead of popping in.
                      <span key={isEmptyAssistant ? "dots" : "text"} className="ai-msg__content">
                        {isEmptyAssistant ? (
                          <span className="ai-msg__dots">
                            <span className="ai-typing-dot" />
                            <span className="ai-typing-dot" />
                            <span className="ai-typing-dot" />
                            <span className="ai-msg__thinking-label">Thinking…</span>
                          </span>
                        ) : (
                          renderAssistantText(m.text)
                        )}
                      </span>
                    ) : (
                      m.text
                    )}
                    {m.failed && (
                      <button type="button" className="ai-msg__retry" onClick={() => handleSend(m.retryPrompt)}>
                        Try again
                      </button>
                    )}
                  </div>
                );
              })}
              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        {!nearBottom && messages.length > 0 && (
          <button type="button" className="ai-panel__jump-latest" onClick={scrollToLatest}>
            <Icon name="chevronDown" size={13} /> Jump to latest
          </button>
        )}

        <div className="ai-panel__composer">
          <textarea
            rows={1}
            placeholder={recording ? "Listening…" : "Ask about dealers, leads, integrations…"}
            value={input}
            disabled={busy}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
          />
          <button
            type="button"
            className={`ai-panel__mic ai-panel__mic--${recording ? "listening" : transcribing ? "processing" : speaking ? "speaking" : "idle"}`}
            onClick={handleMicClick}
            disabled={sending || transcribing}
            aria-pressed={recording}
            aria-label={recording ? "Stop recording" : speaking ? "Stop speaking" : "Ask by voice"}
          >
            <Icon name={recording ? "square" : transcribing ? "refresh" : speaking ? "volume" : "mic"} size={15} />
          </button>
          <button
            type="button"
            className="ai-panel__send"
            onClick={() => handleSend()}
            disabled={busy || !input.trim()}
            aria-label="Send"
          >
            <Icon name="send" size={15} />
          </button>
        </div>

        <audio
          ref={audioPlayerRef}
          hidden
          onPlay={() => setSpeaking(true)}
          onEnded={() => setSpeaking(false)}
          onPause={() => setSpeaking(false)}
        />
      </div>
    </>
  );
}

/* ==================================================================== */
/* NEW — Lead Exchange Health / Middleware Monitoring Dashboard.        */
/* Everything below is additive: no component above this line was      */
/* modified, and the dealer-side dashboard is untouched. Data comes     */
/* entirely from adminDashboardService.getLeadExchangeHealth() and      */
/* .getIntegrationLogs() (see the two new backend routes) — nothing     */
/* here is hardcoded.                                                   */
/* ==================================================================== */

export {
  ADMIN_AI_SUGGESTIONS,
  DEALER_AI_SUGGESTIONS,
  renderAssistantText,
  AIAssistantPanel,
};
