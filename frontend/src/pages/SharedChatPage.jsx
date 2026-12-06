import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Bot,
  Copy,
  Check,
  Globe,
  Link2Off,
  ArrowRight,
  Sun,
  Moon,
  Monitor,
  Trash2,
  Loader2,
  Calendar,
  MessageSquare
} from 'lucide-react';
import { shareService, buildShareUrl } from '../services/shareService';
import { useAuthStore } from '../store/useAuthStore';
import { useTheme } from '../hooks/useTheme';
import CodeBlock from '../components/CodeBlock';
import GeneratedImageCard from '../components/GeneratedImageCard';
import GeneratedVideoCard from '../components/GeneratedVideoCard';
import './SharedChatPage.css';

const SharedChatPage = () => {
  const { shareId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const { theme, setTheme } = useTheme();

  const [sharedChat, setSharedChat] = useState(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [revoking, setRevoking] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setNotFound(false);

    shareService.getSharedChat(shareId)
      .then((data) => {
        if (!active) return;
        if (data && Array.isArray(data.messages)) {
          setSharedChat(data);
        } else {
          setNotFound(true);
        }
      })
      .catch(() => {
        if (active) setNotFound(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [shareId]);

  const isOwner = Boolean(user?.uid && !user.isAnonymous && sharedChat?.ownerUid === user.uid);

  const handleCycleTheme = () => {
    const next = theme === 'light' ? 'dark' : theme === 'dark' ? 'system' : 'light';
    setTheme(next);
  };

  const handleCopyMessage = (idx, text) => {
    if (!text) return;
    navigator.clipboard.writeText(text)
      .then(() => {
        setCopiedIdx(idx);
        setTimeout(() => setCopiedIdx(null), 1800);
      })
      .catch(() => {});
  };

  const handleCopyShareLink = () => {
    const url = buildShareUrl(shareId);
    navigator.clipboard.writeText(url)
      .then(() => {
        setCopiedLink(true);
        setTimeout(() => setCopiedLink(false), 2000);
      })
      .catch(() => {});
  };

  const handleOwnerRevoke = async () => {
    if (!isOwner || revoking) return;
    setRevoking(true);
    try {
      await shareService.revokeShareLink(shareId);
      setSharedChat(null);
      setNotFound(true);
    } catch {
      setRevoking(false);
    }
  };

  const formatSharedDate = (ts) => {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  };

  return (
    <div className="shared-page-shell">
      <Helmet>
        <title>{sharedChat?.title ? `${sharedChat.title} | SumanOnline AI` : 'Shared Conversation | SumanOnline AI'}</title>
      </Helmet>

      <header className="shared-topbar">
        <div className="shared-topbar-left">
          <button
            type="button"
            className="shared-brand-btn"
            onClick={() => navigate('/')}
            aria-label="Go to SumanOnline AI"
          >
            <img
              src="/SumanOnlineAI-Logo-Banner.png"
              alt="SumanOnline AI"
              className="shared-brand-logo"
              draggable={false}
              onContextMenu={(e) => e.preventDefault()}
            />
          </button>
          <span className="shared-badge">
            <Globe size={12} />
            <span>Shared Chat</span>
          </span>
        </div>

        <div className="shared-topbar-right">
          <button
            type="button"
            className="shared-theme-btn"
            onClick={handleCycleTheme}
            title="Switch theme"
            aria-label="Switch theme"
          >
            {theme === 'light' ? <Sun size={18} /> : theme === 'dark' ? <Moon size={18} /> : <Monitor size={18} />}
          </button>
          <button
            type="button"
            className="shared-cta-btn"
            onClick={() => navigate('/')}
          >
            <span>Try SumanAI</span>
            <ArrowRight size={15} />
          </button>
        </div>
      </header>

      <main className="shared-main">
        {loading ? (
          <div className="shared-status-card">
            <Loader2 size={28} className="shared-spin" />
            <h2>Loading shared conversation...</h2>
            <p>Fetching conversation snapshot securely.</p>
          </div>
        ) : notFound || !sharedChat ? (
          <div className="shared-status-card">
            <div className="shared-notfound-icon">
              <Link2Off size={28} />
            </div>
            <h2>Shared link unavailable</h2>
            <p>
              This conversation link does not exist or has been revoked by its creator.
            </p>
            <button type="button" className="shared-primary-home-btn" onClick={() => navigate('/')}>
              <span>Go to SumanOnline AI</span>
              <ArrowRight size={16} />
            </button>
          </div>
        ) : (
          <div className="shared-thread-container">
            <div className="shared-hero-header">
              <h1 className="shared-chat-title">{sharedChat.title || 'Shared Conversation'}</h1>
              <div className="shared-chat-meta-row">
                {sharedChat.updatedAt && (
                  <span className="shared-meta-pill">
                    <Calendar size={13} />
                    <span>{formatSharedDate(sharedChat.updatedAt)}</span>
                  </span>
                )}
                <span className="shared-meta-pill">
                  <MessageSquare size={13} />
                  <span>{sharedChat.messages.length} messages</span>
                </span>
              </div>

              {isOwner && (
                <div className="shared-owner-bar">
                  <span className="shared-owner-label">You shared this conversation</span>
                  <div className="shared-owner-actions">
                    <button type="button" className="shared-owner-btn" onClick={handleCopyShareLink}>
                      {copiedLink ? <Check size={13} /> : <Copy size={13} />}
                      <span>{copiedLink ? 'Copied' : 'Copy link'}</span>
                    </button>
                    <button
                      type="button"
                      className="shared-owner-btn danger"
                      onClick={handleOwnerRevoke}
                      disabled={revoking}
                    >
                      <Trash2 size={13} />
                      <span>{revoking ? 'Revoking...' : 'Revoke link'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="shared-messages-list">
              {sharedChat.messages.map((msg, idx) => {
                const isUser = msg.role === 'user';
                const previousUserPrompt =
                  !isUser && idx > 0 && sharedChat.messages[idx - 1]?.role === 'user'
                    ? sharedChat.messages[idx - 1]?.content
                    : '';

                if (isUser) {
                  return (
                    <div key={idx} className="shared-msg-row shared-msg-user">
                      <div className="shared-user-bubble">
                        {Array.isArray(msg.attachments) && msg.attachments.length > 0 && (
                          <div className="shared-attachments-row">
                            {msg.attachments.map((att, aIdx) => {
                              const imgSrc = att.url || (att.data ? `data:${att.type || 'image/png'};base64,${att.data}` : null);
                              return imgSrc ? (
                                <img key={aIdx} src={imgSrc} alt={att.name || 'Attachment'} className="shared-attachment-img" />
                              ) : null;
                            })}
                          </div>
                        )}
                        <div className="shared-user-text">{msg.content}</div>
                      </div>
                    </div>
                  );
                }

                return (
                  <div key={idx} className="shared-msg-row shared-msg-assistant">
                    <div className="shared-ai-header">
                      <div className="shared-ai-avatar">
                        <Bot size={16} />
                      </div>
                      <span className="shared-ai-name">SumanAI</span>
                      {msg.modelName && <span className="shared-ai-model">{msg.modelName}</span>}
                      <button
                        type="button"
                        className="shared-msg-copy-btn"
                        onClick={() => handleCopyMessage(idx, msg.content)}
                        title="Copy response"
                        aria-label="Copy response"
                      >
                        {copiedIdx === idx ? <Check size={14} /> : <Copy size={14} />}
                      </button>
                    </div>

                    <div className="shared-ai-body">
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        urlTransform={(url) =>
                          url.startsWith('data:image/') || url.startsWith('http://') || url.startsWith('https://')
                            ? url
                            : defaultUrlTransform(url)
                        }
                        components={{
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
                          }
                        }}
                      >
                        {msg.content || ''}
                      </ReactMarkdown>
                    </div>
                  </div>
                );
              })}
            </div>

            <footer className="shared-bottom-cta">
              <div className="shared-bottom-cta-text">
                <strong>Start your own conversation on SumanOnline AI</strong>
                <span>Explore flagship AI models, code synthesis, and image & video creation.</span>
              </div>
              <button type="button" className="shared-primary-home-btn" onClick={() => navigate('/')}>
                <span>Get Started Free</span>
                <ArrowRight size={16} />
              </button>
            </footer>
          </div>
        )}
      </main>
    </div>
  );
};

export default SharedChatPage;
