import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Link2,
  Copy,
  Check,
  RefreshCw,
  Trash2,
  ExternalLink,
  Globe,
  Lock,
  MessageSquare,
  Loader2
} from 'lucide-react';
import { useAuthStore } from '../store/useAuthStore';
import { shareService } from '../services/shareService';
import './ShareChatModal.css';

const ShareChatModal = ({ isOpen, chat, onClose }) => {
  const { user, openAuthModal } = useAuthStore();
  const isLoggedIn = Boolean(user && !user.isAnonymous);

  const [shareRecord, setShareRecord] = useState(null);
  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  useEffect(() => {
    let active = true;
    if (!isOpen || !chat?.id || !isLoggedIn || !user?.uid) {
      setShareRecord(null);
      setLoading(false);
      setError('');
      setStatusMsg('');
      return;
    }

    setLoading(true);
    setError('');
    setStatusMsg('');
    shareService.getExistingShareForChat(user.uid, chat.id)
      .then((existing) => {
        if (active) {
          setShareRecord(existing);
        }
      })
      .catch(() => {
        if (active) {
          setShareRecord(null);
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [isOpen, chat?.id, isLoggedIn, user?.uid]);

  if (!isOpen || !chat || typeof document === 'undefined') return null;

  const handleCreateOrSync = async () => {
    if (!isLoggedIn) {
      openAuthModal();
      return;
    }
    setActionLoading('create');
    setError('');
    setStatusMsg('');
    try {
      const record = await shareService.createOrUpdateShareLink(user, chat);
      setShareRecord(record);
      setStatusMsg(shareRecord ? 'Public link updated with latest messages.' : 'Public share link created.');
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(record.shareUrl).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }).catch(() => {});
      }
    } catch (err) {
      setError(err?.message || 'Failed to create public link.');
    } finally {
      setActionLoading('');
    }
  };

  const handleRegenerate = async () => {
    if (!isLoggedIn || !shareRecord?.shareId) return;
    setActionLoading('regenerate');
    setError('');
    setStatusMsg('');
    try {
      const newRecord = await shareService.regenerateShareLink(user, chat, shareRecord.shareId);
      setShareRecord(newRecord);
      setStatusMsg('New link generated. The previous link has been invalidated.');
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(newRecord.shareUrl).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }).catch(() => {});
      }
    } catch (err) {
      setError(err?.message || 'Failed to regenerate share link.');
    } finally {
      setActionLoading('');
    }
  };

  const handleRevoke = async () => {
    if (!shareRecord?.shareId) return;
    setActionLoading('revoke');
    setError('');
    setStatusMsg('');
    try {
      await shareService.revokeShareLink(shareRecord.shareId);
      setShareRecord(null);
      setCopied(false);
      setStatusMsg('Public link revoked. Anyone with the old link can no longer view this chat.');
    } catch (err) {
      setError(err?.message || 'Failed to revoke share link.');
    } finally {
      setActionLoading('');
    }
  };

  const handleCopy = () => {
    if (!shareRecord?.shareUrl) return;
    navigator.clipboard.writeText(shareRecord.shareUrl)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {});
  };

  return createPortal(
    <div className="share-modal-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label="Share chat">
      <div className="share-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="share-modal-header">
          <div className="share-modal-title-wrap">
            <div className="share-modal-icon-badge">
              <Link2 size={18} />
            </div>
            <div>
              <h2 className="share-modal-title">Share public link to chat</h2>
              <p className="share-modal-sub">Anyone with this link can view the full conversation.</p>
            </div>
          </div>
          <button type="button" className="share-modal-close" onClick={onClose} aria-label="Close modal">
            <X size={18} />
          </button>
        </div>

        <div className="share-chat-preview-box">
          <div className="share-preview-icon">
            <MessageSquare size={16} />
          </div>
          <div className="share-preview-meta">
            <span className="share-preview-title">{chat.title || 'Untitled conversation'}</span>
            <span className="share-preview-count">
              {Array.isArray(chat.messages) ? chat.messages.length : 0} messages
            </span>
          </div>
        </div>

        {error && (
          <div className="share-alert-box share-alert-error" role="alert">
            <span>{error}</span>
          </div>
        )}

        {statusMsg && (
          <div className="share-alert-box share-alert-success" role="status">
            <span>{statusMsg}</span>
          </div>
        )}

        {!isLoggedIn ? (
          <div className="share-auth-gate">
            <div className="share-auth-gate-icon">
              <Lock size={20} />
            </div>
            <p className="share-auth-gate-text">
              Sign in with your Google account to create, manage, or revoke public chat links.
            </p>
            <button
              type="button"
              className="share-primary-btn"
              onClick={() => {
                onClose();
                openAuthModal();
              }}
            >
              Sign in to Share
            </button>
          </div>
        ) : loading ? (
          <div className="share-loading-state">
            <Loader2 size={22} className="share-spin" />
            <span>Checking existing share link...</span>
          </div>
        ) : shareRecord ? (
          <div className="share-active-section">
            <div className="share-url-bar">
              <input
                type="text"
                readOnly
                value={shareRecord.shareUrl}
                className="share-url-input"
                onFocus={(e) => e.target.select()}
                aria-label="Public share URL"
              />
              <div className="share-url-actions">
                <a
                  href={shareRecord.shareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="share-open-btn"
                  title="Open shared link in new tab"
                  aria-label="Open shared link in new tab"
                >
                  <ExternalLink size={15} />
                </a>
                <button
                  type="button"
                  className={`share-copy-btn ${copied ? 'copied' : ''}`}
                  onClick={handleCopy}
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copied ? 'Copied' : 'Copy link'}</span>
                </button>
              </div>
            </div>

            <div className="share-manage-grid">
              <button
                type="button"
                className="share-secondary-btn"
                onClick={handleCreateOrSync}
                disabled={Boolean(actionLoading)}
                title="Sync latest messages to this public link"
              >
                {actionLoading === 'create' ? <Loader2 size={14} className="share-spin" /> : <RefreshCw size={14} />}
                <span>Update snapshot</span>
              </button>

              <button
                type="button"
                className="share-secondary-btn"
                onClick={handleRegenerate}
                disabled={Boolean(actionLoading)}
                title="Invalidate current link and generate a new URL"
              >
                {actionLoading === 'regenerate' ? <Loader2 size={14} className="share-spin" /> : <Link2 size={14} />}
                <span>Regenerate link</span>
              </button>
            </div>

            <div className="share-footer-bar">
              <div className="share-visibility-note">
                <span className="share-status-dot" aria-hidden="true" />
                <span>Public link active</span>
              </div>

              <button
                type="button"
                className="share-danger-btn"
                onClick={handleRevoke}
                disabled={Boolean(actionLoading)}
                title="Permanently delete this public link"
              >
                {actionLoading === 'revoke' ? <Loader2 size={14} className="share-spin" /> : <Trash2 size={14} />}
                <span>Revoke link</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="share-create-section">
            <div className="share-privacy-note">
              <Globe size={15} />
              <span>Your name and private account details are not exposed on public links. You can revoke or regenerate this link anytime.</span>
            </div>
            <button
              type="button"
              className="share-primary-btn"
              onClick={handleCreateOrSync}
              disabled={Boolean(actionLoading)}
            >
              {actionLoading === 'create' ? (
                <>
                  <Loader2 size={16} className="share-spin" />
                  <span>Creating link...</span>
                </>
              ) : (
                <>
                  <Link2 size={16} />
                  <span>Create public link</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};

export default ShareChatModal;
