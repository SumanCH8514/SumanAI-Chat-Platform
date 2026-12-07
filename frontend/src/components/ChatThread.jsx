import React, { useState, useEffect, useRef } from 'react';
import {
  Bot,
  Download,
  Copy,
  Check,
  CheckCheck,
  Volume2,
  VolumeX,
  Share2,
  ThumbsUp,
  ThumbsDown,
  RotateCw,
  Loader2,
  Speech,
  Pencil,
  MoreHorizontal,
  ArrowDown,
  ArrowUp,
  Play,
  Pause
} from 'lucide-react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useChatStore } from '../store/useChatStore';
import { useAuthStore } from '../store/useAuthStore';
import { useModel } from '../hooks/useModel';
import { MODEL_LIST, formatModelTitle, resolveModelBadge, formatModelBadgeName } from '../constants/models';
import { downloadImage } from '../utils/downloadUtils';
import { ttsService } from '../services/ttsService';
import { getVoiceById, DEFAULT_VOICE_ID } from '../constants/voices';
import CodeBlock from './CodeBlock';
import GeneratedImageCard, { ImagePlaceholderCard } from './GeneratedImageCard';
import GeneratedVideoCard, { VideoPlaceholderCard } from './GeneratedVideoCard';
import { isImageGenerationIntent } from '../utils/imageUtils';
import ThinkingIndicator from './ThinkingIndicator';
import VoiceSelectionModal from './VoiceSelectionModal';
import './ChatThread.css';

const UserAvatar = ({ user }) => {
  const [hasError, setHasError] = useState(false);
  const photo = user?.photoURL;
  const initial = (user?.displayName || user?.email || 'S')[0].toUpperCase();

  if (photo && !hasError) {
    return (
      <img
        src={photo}
        alt={user?.displayName || 'User'}
        className="user-profile-avatar"
        referrerPolicy="no-referrer"
        onError={() => setHasError(true)}
      />
    );
  }

  return <div className="user-profile-avatar-fallback">{initial}</div>;
};

const formatMessageTime = (msg) => {
  const ts = msg?.timestamp || msg?.createdAt;
  if (!ts) return '10:24 PM';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '10:24 PM';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const copyToClipboard = async (textToCopy) => {
  if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(textToCopy);
      return true;
    } catch {
      void 0;
    }
  }
  try {
    const textArea = document.createElement('textarea');
    textArea.value = textToCopy;
    textArea.style.position = 'fixed';
    textArea.style.left = '-9999px';
    textArea.style.top = '0';
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    const successful = document.execCommand('copy');
    document.body.removeChild(textArea);
    return successful;
  } catch {
    return false;
  }
};

const ChatThread = () => {
  const { chats, activeChatId, isGenerating } = useChatStore();
  const { user } = useAuthStore();
  const { selectedModel } = useModel();

  const activeChat = chats.find(c => c.id === activeChatId);
  const chatThreadRef = useRef(null);
  const messagesEndRef = useRef(null);
  const shouldAutoScrollRef = useRef(true);
  const prevMessageCountRef = useRef(0);
  const scrollRafRef = useRef(null);
  const lastScrollTopRef = useRef(0);
  const pausedTTSRef = useRef(null);
  const editTextareaRef = useRef(null);
  const lastSpeakClickRef = useRef(0);
  const [copiedIdx, setCopiedIdx] = useState(null);
  const [copiedUserIdx, setCopiedUserIdx] = useState(null);
  const [editingChatId, setEditingChatId] = useState(null);
  const [editingMsgId, setEditingMsgId] = useState(null);
  const [editText, setEditText] = useState('');
  const [editError, setEditError] = useState(null);
  const [isSubmittingEdit, setIsSubmittingEdit] = useState(false);
  const [sharedIdx, setSharedIdx] = useState(null);
  const [speakingIdx, setSpeakingIdx] = useState(null);
  const [loadingTTSIdx, setLoadingTTSIdx] = useState(null);
  const [feedbackMap, setFeedbackMap] = useState({});
  const [isVoiceModalOpen, setIsVoiceModalOpen] = useState(false);
  const [showScrollBottomBtn, setShowScrollBottomBtn] = useState(false);
  const [showScrollTopBtn, setShowScrollTopBtn] = useState(false);
  const [ttsState, setTtsState] = useState(() => ttsService.getState());
  const [activeVoiceId, setActiveVoiceId] = useState(() => {
    try {
      return localStorage.getItem('sumanai_selected_voice_id') || DEFAULT_VOICE_ID;
    } catch {
      return DEFAULT_VOICE_ID;
    }
  });

  const currentVoice = getVoiceById(activeVoiceId);

  const handleDownloadImage = (src) => {
    downloadImage(src, 'SumanAI', 'jpg');
  };

  const handleScroll = () => {
    const el = chatThreadRef.current;
    if (!el) return;
    const currentScrollTop = el.scrollTop;
    const prevScrollTop = lastScrollTopRef.current;
    const distanceFromBottom = el.scrollHeight - currentScrollTop - el.clientHeight;
    shouldAutoScrollRef.current = distanceFromBottom <= 80;
    setShowScrollBottomBtn(distanceFromBottom > 140);

    if (currentScrollTop <= 100) {
      setShowScrollTopBtn(false);
    } else if (currentScrollTop < prevScrollTop - 4 && currentScrollTop > 140) {
      setShowScrollTopBtn(true);
    } else if (currentScrollTop > prevScrollTop + 12) {
      setShowScrollTopBtn(false);
    }

    lastScrollTopRef.current = currentScrollTop;
  };

  const scrollToBottom = (instant = true) => {
    if (scrollRafRef.current) {
      cancelAnimationFrame(scrollRafRef.current);
    }
    scrollRafRef.current = requestAnimationFrame(() => {
      const el = chatThreadRef.current;
      if (el) {
        if (instant) {
          el.scrollTop = el.scrollHeight;
        } else {
          el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        }
      } else {
        messagesEndRef.current?.scrollIntoView({ behavior: instant ? 'auto' : 'smooth' });
      }
      scrollRafRef.current = null;
    });
  };

  useEffect(() => {
    shouldAutoScrollRef.current = true;
    prevMessageCountRef.current = 0;
    lastScrollTopRef.current = 0;
    setShowScrollBottomBtn(false);
    setShowScrollTopBtn(false);
    scrollToBottom(true);
  }, [activeChatId]);

  useEffect(() => {
    const messages = activeChat?.messages || [];
    const msgCount = messages.length;
    const lastMsg = msgCount > 0 ? messages[msgCount - 1] : null;
    const isNewMessage = msgCount > prevMessageCountRef.current;

    if (isNewMessage && lastMsg?.role === 'user') {
      shouldAutoScrollRef.current = true;
    }

    prevMessageCountRef.current = msgCount;

    if (shouldAutoScrollRef.current) {
      scrollToBottom(true);
    }
  }, [activeChat?.messages]);

  useEffect(() => {
    const unsubscribe = ttsService.subscribe((data) => {
      if (data?.state) {
        setTtsState(data.state);
        if (data.state === 'idle' || data.state === 'error') {
          setSpeakingIdx(null);
          setLoadingTTSIdx(null);
          pausedTTSRef.current = null;
        }
      }
    });
    return () => {
      unsubscribe();
      if (scrollRafRef.current) {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (editingMsgId && editTextareaRef.current) {
      const el = editTextareaRef.current;
      el.focus();
      const length = el.value.length;
      el.setSelectionRange(length, length);
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
    }
  }, [editingMsgId]);

  useEffect(() => {
    return () => {
      ttsService.stop();
    };
  }, []);

  const handleCopyUserMessage = async (idx, text) => {
    if (!text) return;
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedUserIdx(idx);
      setTimeout(() => setCopiedUserIdx(null), 2000);
    }
  };

  const handleStartEdit = (msgId, content) => {
    setEditingChatId(activeChatId);
    setEditingMsgId(msgId);
    setEditText(content || '');
    setEditError(null);
  };

  const handleCancelEdit = () => {
    setEditingChatId(null);
    setEditingMsgId(null);
    setEditText('');
    setEditError(null);
    setIsSubmittingEdit(false);
  };

  const handleSubmitEdit = async (msgId, originalContent) => {
    const trimmed = editText.trim();
    if (!trimmed) {
      setEditError('Message cannot be empty.');
      editTextareaRef.current?.focus();
      return;
    }

    if (trimmed === (originalContent || '').trim()) {
      handleCancelEdit();
      return;
    }

    if (!activeChatId) return;

    setIsSubmittingEdit(true);
    ttsService.stop();
    setSpeakingIdx(null);

    try {
      const success = useChatStore.getState().editUserMessage(activeChatId, msgId, trimmed);
      if (success) {
        handleCancelEdit();
      } else {
        setEditError('Unable to update message. Please try again.');
        setIsSubmittingEdit(false);
      }
    } catch {
      setEditError('Failed to update message. Please try again.');
      setIsSubmittingEdit(false);
    }
  };

  const handleEditKeyDown = (e, msgId, originalContent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      handleCancelEdit();
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmitEdit(msgId, originalContent);
    }
  };

  const handleCopyMessage = async (idx, text) => {
    if (!text) return;
    const cleanText = text.replace(/!\[.*?\]\(.*?\)/g, '').trim();
    const ok = await copyToClipboard(cleanText || text);
    if (ok) {
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx(null), 2000);
    }
  };

  const handleShareMessage = async (idx, text) => {
    if (!text) return;
    const cleanText = text.replace(/!\[.*?\]\(.*?\)/g, '').trim();
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: 'SumanAI',
          text: cleanText || text
        });
        return;
      } catch {
        void 0;
      }
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(cleanText || text);
        setSharedIdx(idx);
        setTimeout(() => setSharedIdx(null), 2000);
      } catch {
        void 0;
      }
    }
  };

  const startSpeakingMessage = (idx, text, overrideVoiceId = null) => {
    if (!text) return;

    ttsService.stop();
    setSpeakingIdx(null);
    setLoadingTTSIdx(idx);

    const cleanText = text
      .replace(/```[\s\S]*?```/g, 'Code block omitted.')
      .replace(/!\[.*?\]\(.*?\)/g, '')
      .replace(/[#*`_~>]/g, '')
      .trim();

    const speakOptions = {
      onLoading: (isLoading) => {
        if (!isLoading) {
          setLoadingTTSIdx(prev => (prev === idx ? null : prev));
        }
      },
      onStart: () => {
        setLoadingTTSIdx(null);
        setSpeakingIdx(idx);
      },
      onEnd: () => {
        setLoadingTTSIdx(null);
        setSpeakingIdx(prev => (prev === idx ? null : prev));
      },
      onError: () => {
        setLoadingTTSIdx(null);
        setSpeakingIdx(prev => (prev === idx ? null : prev));
      }
    };

    if (overrideVoiceId) {
      speakOptions.referenceId = overrideVoiceId;
    }

    ttsService.speak(cleanText || text, speakOptions);
  };

  const handleToggleSpeakMessage = (idx, text) => {
    const now = Date.now();
    if (now - lastSpeakClickRef.current < 650) return;
    lastSpeakClickRef.current = now;

    if (speakingIdx === idx || loadingTTSIdx === idx) {
      ttsService.stop();
      setSpeakingIdx(null);
      setLoadingTTSIdx(null);
      return;
    }

    startSpeakingMessage(idx, text);
  };

  const handleOpenVoiceModal = () => {
    const activeTtsIdx = speakingIdx !== null ? speakingIdx : loadingTTSIdx;
    if (activeTtsIdx !== null) {
      const targetMsg = activeChat?.messages?.[activeTtsIdx];
      if (targetMsg?.content) {
        pausedTTSRef.current = {
          idx: activeTtsIdx,
          text: targetMsg.content,
          voiceId: activeVoiceId
        };
      } else {
        pausedTTSRef.current = null;
      }
    } else {
      pausedTTSRef.current = null;
    }
    setIsVoiceModalOpen(true);
  };

  const handleToggleFeedback = (idx, type) => {
    setFeedbackMap((prev) => ({
      ...prev,
      [idx]: prev[idx] === type ? null : type
    }));
  };

  const handleRegenerateMessage = (idx) => {
    if (!activeChatId) return;
    ttsService.stop();
    setSpeakingIdx(null);
    useChatStore.getState().regenerateFromMessage(activeChatId, idx);
  };

  const handleScrollToBottomClick = () => {
    shouldAutoScrollRef.current = true;
    setShowScrollBottomBtn(false);
    scrollToBottom(false);
  };

  const handleScrollToTopClick = () => {
    shouldAutoScrollRef.current = false;
    setShowScrollTopBtn(false);
    if (scrollRafRef.current) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    const el = chatThreadRef.current;
    if (el) {
      el.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleFloatingTtsToggle = () => {
    if (ttsState === 'playing' || ttsState === 'buffering') {
      ttsService.pause();
    } else if (ttsState === 'paused') {
      ttsService.resume();
    } else if (ttsState === 'generating_first_chunk' || loadingTTSIdx !== null) {
      ttsService.stop();
      setSpeakingIdx(null);
      setLoadingTTSIdx(null);
    }
  };

  const handleFloatingTtsStop = (e) => {
    e.stopPropagation();
    ttsService.stop();
    setSpeakingIdx(null);
    setLoadingTTSIdx(null);
  };

  const isFloatingTtsVisible = Boolean(
    !isVoiceModalOpen &&
    (speakingIdx !== null ||
      loadingTTSIdx !== null ||
      ttsState === 'playing' ||
      ttsState === 'paused' ||
      ttsState === 'buffering' ||
      ttsState === 'generating_first_chunk')
  );

  const isTtsPlaying = ttsState === 'playing' || ttsState === 'buffering';
  const isTtsPaused = ttsState === 'paused';
  const isTtsLoading = !isTtsPlaying && !isTtsPaused && (ttsState === 'generating_first_chunk' || loadingTTSIdx !== null);

  if (!activeChat || activeChat.messages.length === 0) return null;

  return (
    <div className="chat-thread" ref={chatThreadRef} onScroll={handleScroll}>
      {activeChat.messages.map((msg, idx) => {
        const isUser = msg.role === 'user';
        const previousUserPrompt = activeChat.messages
          .slice(0, idx)
          .reverse()
          .find(m => m.role === 'user')?.content || '';

        const isVideoGenMsg = Boolean(
          msg.isGeneratingVideo ||
          useChatStore.getState().hasVideoGenActive ||
          (msg.model && msg.model.toLowerCase().includes('video')) ||
          (msg.content && msg.content.includes('/generated-videos/'))
        );

        const isLastMessage = idx === activeChat.messages.length - 1;
        const isActivelyGenerating = Boolean(isGenerating && isLastMessage);

        const isImageGenMsg = !isVideoGenMsg && Boolean(
          useChatStore.getState().hasImageGenActive ||
          isImageGenerationIntent(previousUserPrompt) ||
          previousUserPrompt.toLowerCase().includes('convert this image') ||
          previousUserPrompt.toLowerCase().includes('oil painting') ||
          previousUserPrompt.toLowerCase().includes('watercolor') ||
          previousUserPrompt.toLowerCase().includes('pixel art') ||
          previousUserPrompt.toLowerCase().includes('pencil sketch') ||
          previousUserPrompt.toLowerCase().includes('anime') ||
          previousUserPrompt.toLowerCase().includes('pop art')
        );

        const isPureImage = Boolean(
          msg.content &&
          msg.content.trim().startsWith('![') &&
          msg.content.trim().endsWith(')') &&
          !msg.content.trim().includes('\n\n')
        );

        const messageId = msg.id || `msg-${idx}`;
        const isEditingThis = isUser && editingMsgId === messageId && editingChatId === activeChatId;

        if (isUser) {
          return (
            <div key={messageId} className={`message-wrapper user ${isEditingThis ? 'is-editing' : ''}`}>
              <div className="message-avatar">
                <UserAvatar user={user} />
              </div>

              <div className="message-content">
                <div className="message-bubble">
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="message-attachments">
                      {msg.attachments.map((file, fIdx) => (
                        <div key={fIdx} className="message-attachment-wrapper">
                          <img
                            src={`data:${file.type};base64,${file.data}`}
                            alt="attachment"
                            className="message-attachment-img"
                            onClick={() => handleDownloadImage(`data:${file.type};base64,${file.data}`)}
                          />
                          <button
                            className="img-download-btn"
                            onClick={() => handleDownloadImage(`data:${file.type};base64,${file.data}`)}
                            title="Save image"
                          >
                            <Download size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {isEditingThis ? (
                    <div className="user-message-edit-container">
                      <textarea
                        ref={editTextareaRef}
                        className="user-message-edit-textarea"
                        value={editText}
                        onChange={(e) => {
                          setEditText(e.target.value);
                          if (editError) setEditError(null);
                          e.target.style.height = 'auto';
                          e.target.style.height = `${Math.min(e.target.scrollHeight, 320)}px`;
                        }}
                        onKeyDown={(e) => handleEditKeyDown(e, messageId, msg.content)}
                        rows={Math.max(2, Math.min(8, (editText.match(/\n/g) || []).length + 1))}
                        aria-label="Edit message"
                        placeholder="Type your message..."
                      />
                      {editError && (
                        <div className="user-message-edit-error" role="alert">
                          {editError}
                        </div>
                      )}
                      <div className="user-message-edit-actions">
                        <button
                          type="button"
                          className="user-edit-btn cancel"
                          onClick={handleCancelEdit}
                          disabled={isSubmittingEdit}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="user-edit-btn submit"
                          onClick={() => handleSubmitEdit(messageId, msg.content)}
                          disabled={isSubmittingEdit || !editText.trim()}
                        >
                          {isSubmittingEdit ? 'Saving...' : 'Send'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="user-message-text">{msg.content}</div>
                      <div className="user-message-meta">
                        <span className="user-message-time">{formatMessageTime(msg)}</span>
                        <CheckCheck size={13} className="user-message-check" />
                      </div>
                    </>
                  )}
                </div>

                {!isEditingThis && (
                  <div className="user-message-actions-toolbar" role="toolbar" aria-label="User message options">
                    <button
                      type="button"
                      className={`msg-action-btn ${copiedUserIdx === idx ? 'active' : ''}`}
                      onClick={() => handleCopyUserMessage(idx, msg.content)}
                      title={copiedUserIdx === idx ? 'Copied to clipboard' : 'Copy message'}
                      aria-label="Copy message"
                    >
                      {copiedUserIdx === idx ? <Check size={14} color="#10B981" /> : <Copy size={14} />}
                    </button>
                    <button
                      type="button"
                      className="msg-action-btn"
                      onClick={() => handleStartEdit(messageId, msg.content)}
                      title="Edit message"
                      aria-label="Edit message"
                    >
                      <Pencil size={14} />
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        }

        const rawModel = msg.model || selectedModel?.name || selectedModel?.id || 'SumanAI';
        const displayModelName = formatModelTitle(rawModel, msg.content);
        const modelBadge = resolveModelBadge(displayModelName);
        const mobileModelBadge = formatModelBadgeName(rawModel, msg.content);

        return (
          <div key={messageId} className="message-wrapper ai">
            <div className="mobile-ai-msg-header">
              <div className="mobile-ai-header-left">
                <img src="/favicon.png" alt="SumanAI" className="mobile-ai-avatar-icon" />
                <span className="mobile-ai-name">SumanAI</span>
                <span className="mobile-ai-badge" title={mobileModelBadge}>{mobileModelBadge}</span>
              </div>
              <span className="mobile-ai-time">{formatMessageTime(msg)}</span>
            </div>

            <div className="ai-response-card">
              <div className="ai-response-header desktop-only-ai-header">
                <div className="message-avatar">
                  <Bot size={17} />
                </div>
                <div className="ai-model-info">
                  <span className="ai-model-name">{displayModelName}</span>
                  {modelBadge && <span className="ai-model-badge">{modelBadge}</span>}
                </div>
              </div>

              <div className="ai-response-divider desktop-only-ai-divider" />

              <div className="ai-response-body">
                <div className={`message-bubble ${isPureImage ? 'pure-image-bubble' : ''}`}>
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="message-attachments">
                      {msg.attachments.map((file, fIdx) => (
                        <div key={fIdx} className="message-attachment-wrapper">
                          <img
                            src={`data:${file.type};base64,${file.data}`}
                            alt="attachment"
                            className="message-attachment-img"
                            onClick={() => handleDownloadImage(`data:${file.type};base64,${file.data}`)}
                          />
                          <button
                            className="img-download-btn"
                            onClick={() => handleDownloadImage(`data:${file.type};base64,${file.data}`)}
                            title="Save image"
                          >
                            <Download size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {msg.content ? (
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      urlTransform={(url) => (url.startsWith('data:image/') || url.startsWith('http://') || url.startsWith('https://') ? url : defaultUrlTransform(url))}
                      components={{
                        p: ({ children, node, ...props }) => {
                          const hasBlockChild = Boolean(
                            node?.children?.some((child) => child.tagName === 'img') ||
                            React.Children.toArray(children).some(
                              (child) => React.isValidElement(child) && (child.type === GeneratedImageCard || child.type === GeneratedVideoCard || child.type === 'div')
                            )
                          );

                          if (hasBlockChild) {
                            return <div className="message-paragraph" {...props}>{children}</div>;
                          }

                          return <p {...props}>{children}</p>;
                        },
                        pre: ({ children }) => <>{children}</>,
                        code: ({ className, children, ...props }) => {
                          const match = /language-(\w+)/.exec(className || '');
                          const codeString = String(children || '').replace(/\n$/, '');
                          const isMultiLine = codeString.includes('\n');

                          if (match || isMultiLine) {
                            return (
                              <CodeBlock
                                language={match ? match[1] : ''}
                                code={codeString}
                                fullMessageContent={msg.content}
                              />
                            );
                          }

                          return (
                            <code className="inline-code" {...props}>
                              {children}
                            </code>
                          );
                        },
                        img: ({ src, alt }) => {
                          const isVideo = Boolean(
                            (typeof src === 'string' && (src.includes('/generated-videos/') || src.endsWith('.mp4'))) ||
                            (typeof alt === 'string' && alt.startsWith('video:'))
                          );
                          if (isVideo) {
                            return (
                              <GeneratedVideoCard
                                src={src}
                                title={typeof alt === 'string' ? alt.replace(/^video:/, '') : 'Generated Video'}
                                promptText={previousUserPrompt || alt}
                              />
                            );
                          }
                          return (
                            <GeneratedImageCard
                              src={src}
                              alt={alt}
                              promptText={previousUserPrompt || alt}
                            />
                          );
                        },
                        table: ({ children }) => (
                          <div className="table-responsive-container">
                            <table className="markdown-table">{children}</table>
                          </div>
                        )
                      }}
                    >
                      {typeof msg.content === 'string'
                        ? msg.content.replace(/!\[([^\]]*)\]\s+\((https?:\/\/[^\s)]+)\)/g, '![$1]($2)')
                        : msg.content}
                    </ReactMarkdown>
                  ) : (
                    isVideoGenMsg ? (
                      <VideoPlaceholderCard statusText="Generating Video..." />
                    ) : isImageGenMsg ? (
                      <ImagePlaceholderCard
                        status={isActivelyGenerating ? "generating" : "interrupted"}
                        onRegenerate={() => handleRegenerateMessage(idx)}
                      />
                    ) : (
                      <ThinkingIndicator
                        key={`thinking-${idx}`}
                        isImageGen={false}
                      />
                    )
                  )}
                </div>

                {!isPureImage && (
                  <div className="message-actions-toolbar" role="toolbar" aria-label="Message options">
                    <div className="message-actions-left-group">
                      <button
                        type="button"
                        className={`msg-action-btn ${copiedIdx === idx ? 'active' : ''}`}
                        onClick={() => handleCopyMessage(idx, msg.content)}
                        title={copiedIdx === idx ? 'Copied to clipboard' : 'Copy'}
                        aria-label="Copy message"
                      >
                        {copiedIdx === idx ? <Check size={15} color="#10B981" /> : <Copy size={15} />}
                      </button>

                      <button
                        type="button"
                        className={`msg-action-btn ${speakingIdx === idx ? 'active speaking' : ''} ${loadingTTSIdx === idx ? 'active loading-audio' : ''}`}
                        onClick={() => handleToggleSpeakMessage(idx, msg.content)}
                        title={speakingIdx === idx ? 'Stop audio' : loadingTTSIdx === idx ? 'Cancel audio synthesis' : 'Read aloud'}
                        aria-label={speakingIdx === idx ? 'Stop audio' : loadingTTSIdx === idx ? 'Cancel audio synthesis' : 'Read aloud'}
                      >
                        {speakingIdx === idx ? (
                          <VolumeX size={15} />
                        ) : loadingTTSIdx === idx ? (
                          <Loader2 size={15} className="tts-spinner" />
                        ) : (
                          <Volume2 size={15} />
                        )}
                      </button>

                      {speakingIdx === idx && (
                        <button
                          type="button"
                          className={`msg-action-btn active ${isTtsPaused ? '' : 'speaking'}`}
                          onClick={handleFloatingTtsToggle}
                          title={isTtsPaused ? 'Resume audio' : 'Pause audio'}
                          aria-label={isTtsPaused ? 'Resume audio' : 'Pause audio'}
                        >
                          {isTtsPaused ? <Play size={14} fill="currentColor" /> : <Pause size={14} fill="currentColor" />}
                        </button>
                      )}

                      <button
                        type="button"
                        className="msg-action-btn"
                        onClick={handleOpenVoiceModal}
                        title={`Voice model (${currentVoice.name})`}
                        aria-label={`Select AI voice model. Currently using ${currentVoice.name}`}
                      >
                        <Speech size={15} />
                      </button>

                      <button
                        type="button"
                        className={`msg-action-btn ${sharedIdx === idx ? 'active' : ''}`}
                        onClick={() => handleShareMessage(idx, msg.content)}
                        title={sharedIdx === idx ? 'Link Copied!' : 'Share message'}
                        aria-label="Share message"
                      >
                        <Share2 size={15} />
                      </button>

                      <button
                        type="button"
                        className="msg-action-btn"
                        onClick={() => handleRegenerateMessage(idx)}
                        title="Regenerate response"
                        aria-label="Regenerate response"
                      >
                        <RotateCw size={15} />
                      </button>

                      <button
                        type="button"
                        className={`msg-action-btn ${feedbackMap[idx] === 'like' ? 'active liked' : ''}`}
                        onClick={() => handleToggleFeedback(idx, 'like')}
                        title="Good response"
                        aria-label="Thumbs up"
                      >
                        <ThumbsUp size={15} />
                      </button>

                      <button
                        type="button"
                        className={`msg-action-btn ${feedbackMap[idx] === 'dislike' ? 'active disliked' : ''}`}
                        onClick={() => handleToggleFeedback(idx, 'dislike')}
                        title="Bad response"
                        aria-label="Thumbs down"
                      >
                        <ThumbsDown size={15} />
                      </button>
                    </div>

                    <div className="message-actions-right-group">
                      <button
                        type="button"
                        className="msg-action-btn"
                        onClick={() => handleShareMessage(idx, msg.content)}
                        title="More options"
                        aria-label="More options"
                      >
                        <MoreHorizontal size={15} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
      <div className="chat-bottom-spacer" />
      <div ref={messagesEndRef} />
      <button
        type="button"
        className={`scroll-to-top-btn ${showScrollTopBtn ? 'visible' : ''}`}
        onClick={handleScrollToTopClick}
        title="Scroll to top"
        aria-label="Scroll to top"
        tabIndex={showScrollTopBtn ? 0 : -1}
      >
        <ArrowUp size={18} strokeWidth={2.2} className="scroll-to-top-icon" />
      </button>
      <button
        type="button"
        className={`scroll-to-bottom-btn ${showScrollBottomBtn ? 'visible' : ''}`}
        onClick={handleScrollToBottomClick}
        title="Scroll to bottom"
        aria-label="Scroll to bottom"
        tabIndex={showScrollBottomBtn ? 0 : -1}
      >
        <ArrowDown size={18} strokeWidth={2.2} className="scroll-to-bottom-icon" />
      </button>
      <div className={`floating-tts-wrapper ${isFloatingTtsVisible ? 'visible' : ''}`}>
        <button
          type="button"
          className={`floating-tts-btn ${isTtsPlaying ? 'playing' : ''} ${isTtsPaused ? 'paused' : ''} ${isTtsLoading ? 'loading' : ''}`}
          onClick={handleFloatingTtsToggle}
          title={isTtsPaused ? 'Resume audio' : isTtsPlaying ? 'Pause audio' : 'Stop synthesizing'}
          aria-label={isTtsPaused ? 'Resume audio' : isTtsPlaying ? 'Pause audio' : 'Stop synthesizing'}
          tabIndex={isFloatingTtsVisible ? 0 : -1}
        >
          {isTtsPlaying && <span className="floating-tts-pulse-ring" aria-hidden="true" />}
          {isTtsLoading ? (
            <Loader2 size={18} className="tts-spinner" />
          ) : isTtsPaused ? (
            <Play size={17} fill="currentColor" className="floating-tts-play-icon" />
          ) : (
            <Pause size={17} fill="currentColor" className="floating-tts-pause-icon" />
          )}
        </button>
        <button
          type="button"
          className="floating-tts-stop-badge"
          onClick={handleFloatingTtsStop}
          title="Stop audio"
          aria-label="Stop audio"
          tabIndex={isFloatingTtsVisible ? 0 : -1}
        >
          <VolumeX size={13} strokeWidth={2.2} />
        </button>
      </div>
      {isVoiceModalOpen && (
        <VoiceSelectionModal
          onClose={(result) => {
            setIsVoiceModalOpen(false);
            const paused = pausedTTSRef.current;
            pausedTTSRef.current = null;

            if (result?.confirmed) {
              const updatedVoiceId = result.voiceId || activeVoiceId;
              setActiveVoiceId(updatedVoiceId);
              if (paused && (updatedVoiceId !== paused.voiceId || result.didAudition)) {
                startSpeakingMessage(paused.idx, paused.text, updatedVoiceId);
              }
            } else if (paused && result?.didAudition) {
              setSpeakingIdx(null);
              setLoadingTTSIdx(null);
            }
          }}
          onVoiceSelected={(newId) => setActiveVoiceId(newId)}
        />
      )}
    </div>
  );
};

export default ChatThread;