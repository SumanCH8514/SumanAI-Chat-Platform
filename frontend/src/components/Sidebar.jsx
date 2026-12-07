import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Search, Compass, BookOpen, FolderHeart, Clock,
  MessageSquare, Wrench, Plus, Zap, Sliders, User,
  Settings, HelpCircle, LogOut, ChevronRight, X, PlusCircle,
  MoreHorizontal, Share, Edit2, Pin, Trash2, ShieldCheck, Wallet, Gift,
  Home, PlusSquare, Folder, Layers, MoreVertical,
  ChevronUp, LogIn
} from 'lucide-react';
import Skeleton from './Skeleton';
import RenameModal from './RenameModal';
import ShareChatModal from './ShareChatModal';
import { useChatStore } from '../store/useChatStore';
import { useAuthStore } from '../store/useAuthStore';
import { getUserDisplayName } from '../utils/formatters';
import { getFirebaseAuth } from '../services/firebase';
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { firestoreService } from '../services/firestoreService';
import { adminService } from '../services/adminService';
import './Sidebar.css';

const Sidebar = ({ onSettingsClick, onLoginClick, isOpen, onClose }) => {
  const { user, logout } = useAuthStore();
  const isGuest = Boolean(user?.isAnonymous);
  const isLoggedIn = Boolean(user && !isGuest);
  const isAdmin = adminService.checkIsAdmin(user);
  const isPro = adminService.checkHasProAccess(user);
  const userSubtitle = isGuest
    ? 'Guest (Qwen 3.8 27B)'
    : isAdmin
      ? 'Super Admin (Pro Access)'
      : isPro
        ? 'Pro Member'
        : 'Google Account';

  const USER_DATA = {
    name: isGuest ? 'Guest User' : getUserDisplayName(user),
    sub: userSubtitle,
    email: user?.email || (isGuest ? 'Guest Session' : 'No email')
  };

  const UserAvatar = ({ className }) => {
    const [imgError, setImgError] = useState(false);
    const photoURL = user?.photoURL;
    const initials = (USER_DATA.name?.[0] || 'S').toUpperCase();

    if (photoURL && !imgError) {
      return (
        <img
          key={photoURL}
          src={photoURL}
          alt={USER_DATA.name}
          className={className}
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
        />
      );
    }

    return (
      <div className={`${className} sb-avatar-fallback`}>
        {initials}
      </div>
    );
  };

  const formatChatTime = (chat) => {
    if (chat?.time) return chat.time;
    const ts = chat?.updatedAt || chat?.createdAt;
    if (!ts) return 'Recent';
    const d = new Date(ts);
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const isYesterday = d.toDateString() === yesterday.toDateString();
    const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (isToday) return timeStr;
    if (isYesterday) return `Yesterday, ${timeStr}`;
    const monthStr = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    return `${monthStr}, ${timeStr}`;
  };

  const [searchQuery, setSearchQuery] = useState('');
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [openMenuId, setOpenMenuId] = useState(null);
  const [menuPosition, setMenuPosition] = useState(null);
  const [activeMenuChat, setActiveMenuChat] = useState(null);
  const [renameTarget, setRenameTarget] = useState(null);
  const [shareTargetChat, setShareTargetChat] = useState(null);
  const [toastMessage, setToastMessage] = useState(null);
  const location = useLocation();
  const navigate = useNavigate();
  const menuRef = useRef(null);
  const mobileMenuWrapperRef = useRef(null);
  const chatOptionsRef = useRef(null);

  const handleCloseMenu = () => {
    setOpenMenuId(null);
    setMenuPosition(null);
    setActiveMenuChat(null);
  };

  const handleOpenMenu = (e, chat) => {
    e.stopPropagation();
    if (openMenuId === chat.id) {
      handleCloseMenu();
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const dropdownHeight = 165;
    const dropdownWidth = 160;

    const fitsBelow = rect.bottom + dropdownHeight <= window.innerHeight - 12;
    const top = fitsBelow ? rect.bottom + 4 : Math.max(10, rect.top - dropdownHeight - 4);
    const left = Math.max(10, Math.min(rect.right - dropdownWidth, window.innerWidth - dropdownWidth - 10));

    setMenuPosition({ top, left });
    setActiveMenuChat(chat);
    setOpenMenuId(chat.id);
  };

  useEffect(() => {
    const handler = (e) => {
      const insideDesktop = menuRef.current && menuRef.current.contains(e.target);
      const insideMobile = mobileMenuWrapperRef.current && mobileMenuWrapperRef.current.contains(e.target);
      if (!insideDesktop && !insideMobile) {
        setShowUserMenu(false);
      }
      if (chatOptionsRef.current && !chatOptionsRef.current.contains(e.target)) {
        handleCloseMenu();
      }
    };
    const handleScrollOrResize = () => {
      if (openMenuId) handleCloseMenu();
    };

    document.addEventListener('mousedown', handler);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', handler);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [openMenuId]);

  const { chats, activeChatId, renameChat, togglePinChat, deleteChat, isSyncing } = useChatStore();

  const filteredChats = chats.filter(chat =>
    !searchQuery.trim() || chat.title.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const sortedChats = [...filteredChats].sort((a, b) => {
    const pinDiff = (b.isPinned ? 1 : 0) - (a.isPinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
  });

  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 2500);
  };

  const handleRename = (id, currentTitle) => {
    setRenameTarget({ id, title: currentTitle });
    setOpenMenuId(null);
  };

  const handleSaveRename = (newTitle) => {
    if (renameTarget) {
      renameChat(renameTarget.id, newTitle);
      setRenameTarget(null);
      showToast("Conversation renamed");
    }
  };

  const handleShare = (chat) => {
    setShareTargetChat(chat);
    setOpenMenuId(null);
  };

  const handleDelete = (id) => {
    if (location.pathname.includes(id)) {
      navigate('/');
    }
    deleteChat(id);
    setOpenMenuId(null);
  };

  const handleLoginTrigger = () => {
    if (onClose) onClose();
    if (onLoginClick) onLoginClick();
  };

  const handleAddAnotherAccount = async () => {
    setShowUserMenu(false);
    const auth = getFirebaseAuth();
    if (!auth) {
      handleLoginTrigger();
      return;
    }
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const result = await signInWithPopup(auth, provider);
      await firestoreService.setUserProfile(result.user);
      showToast(`Switched account to ${result.user.displayName || result.user.email}`);
    } catch (err) {
      if (err?.code !== 'auth/popup-closed-by-user') {
        showToast('Account switch cancelled');
      }
    }
  };

  const menuItems = [
    {
      icon: <Plus size={16} />,
      label: 'Add another account',
      dividerBefore: false,
      action: handleAddAnotherAccount
    },
    {
      icon: <Zap size={16} />,
      label: isPro ? 'Pro Benefits' : 'Upgrade plan',
      dividerBefore: true,
      action: () => { setShowUserMenu(false); onSettingsClick('upgrade'); }
    },
    {
      icon: <Wallet size={16} />,
      label: 'Wallet & Credits',
      dividerBefore: false,
      action: () => { setShowUserMenu(false); onSettingsClick('wallet'); }
    },
    ...(isLoggedIn ? [{
      icon: <Gift size={16} />,
      label: 'Refer & Earn',
      badge: '+100 Cr',
      dividerBefore: false,
      action: () => { setShowUserMenu(false); onSettingsClick('referral'); }
    }] : []),
    {
      icon: <Sliders size={16} />,
      label: 'Personalization',
      dividerBefore: false,
      action: () => { setShowUserMenu(false); onSettingsClick('personalization'); }
    },
    {
      icon: <User size={16} />,
      label: 'Profile',
      dividerBefore: false,
      action: () => { setShowUserMenu(false); onSettingsClick('profile'); }
    },
    {
      icon: <Settings size={16} />,
      label: 'Settings',
      dividerBefore: false,
      action: () => { setShowUserMenu(false); onSettingsClick('general'); }
    },
    ...(adminService.checkIsAdmin(user) ? [{
      icon: <ShieldCheck size={16} color="currentColor" />,
      label: 'Admin Console',
      dividerBefore: true,
      action: () => { setShowUserMenu(false); navigate('/admin'); }
    }] : []),
    {
      icon: <HelpCircle size={16} />,
      label: 'Help',
      dividerBefore: true,
      hasArrow: true,
      action: () => { setShowUserMenu(false); onSettingsClick('help'); }
    },
    ...(user && !isGuest ? [{
      icon: <LogOut size={16} />,
      label: 'Log out',
      dividerBefore: false,
      action: () => { setShowUserMenu(false); logout(); showToast('Logged out'); }
    }] : [{
      icon: <LogIn size={16} />,
      label: 'Log in / Sign up',
      dividerBefore: false,
      action: () => { setShowUserMenu(false); handleLoginTrigger(); }
    }]),
  ];

  return (
    <aside className={`sidebar${isOpen ? ' sidebar--open' : ''}`}>
      <div className="sidebar-desktop-view">
        <div className="brand">
          <div
            className="brand-logo-container"
            onClick={() => {
              navigate('/');
              if (window.innerWidth <= 640 && typeof onClose === 'function') onClose();
            }}
            onContextMenu={(e) => e.preventDefault()}
            onDragStart={(e) => e.preventDefault()}
            role="button"
            tabIndex={0}
            title="Return to Home"
            style={{ cursor: 'pointer' }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                navigate('/');
                if (window.innerWidth <= 640 && typeof onClose === 'function') onClose();
              }
            }}
          >
            <img
              src="/SumanOnlineAI-Logo-Banner.png"
              alt="SumanOnline AI"
              className="brand-banner-logo"
              draggable={false}
              onContextMenu={(e) => e.preventDefault()}
              onDragStart={(e) => e.preventDefault()}
            />
          </div>
          <button className="sidebar-close-btn" onClick={onClose} aria-label="Close sidebar">
            <X size={18} />
          </button>
        </div>

        <div className="search-bar">
          <Search size={15} className="search-bar-icon" />
          <input
            type="text"
            placeholder="Search conversations..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Search conversations"
          />
          {searchQuery && (
            <button
              type="button"
              className="search-clear-btn"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <div className="sidebar-desktop-scroll">
          <nav className="nav-links" aria-label="Main Navigation">
          <Link
            to="/"
            className={`nav-item ${location.pathname === '/' ? 'active' : ''}`}
            onClick={() => { if (window.innerWidth <= 640) onClose(); }}
          >
            <Home size={17} />
            <span>Home</span>
          </Link>
          <Link
            to="/explore"
            className={`nav-item ${location.pathname === '/explore' ? 'active' : ''}`}
            onClick={() => { if (window.innerWidth <= 640) onClose(); }}
          >
            <Compass size={17} />
            <span>Explore</span>
          </Link>
          <Link
            to="/library"
            className={`nav-item ${location.pathname === '/library' ? 'active' : ''}`}
            onClick={() => { if (window.innerWidth <= 640) onClose(); }}
          >
            <BookOpen size={17} />
            <span>Library</span>
          </Link>
          <Link
            to="/files"
            className={`nav-item ${location.pathname === '/files' ? 'active' : ''}`}
            onClick={() => { if (window.innerWidth <= 640) onClose(); }}
          >
            <FolderHeart size={17} />
            <span>Files</span>
          </Link>
          <Link
            to="/history"
            className={`nav-item ${location.pathname === '/history' ? 'active' : ''}`}
            onClick={() => { if (window.innerWidth <= 640) onClose(); }}
          >
            <Clock size={17} />
            <span>History</span>
          </Link>
          <Link
            to="/tools/view"
            className={`nav-item ${location.pathname.startsWith('/tools') ? 'active' : ''}`}
            onClick={() => { if (window.innerWidth <= 640) onClose(); }}
          >
            <Wrench size={17} />
            <span>Tools</span>
          </Link>
          {adminService.checkIsAdmin(user) && (
            <Link
              to="/admin"
              className={`nav-item ${location.pathname.startsWith('/admin') ? 'active' : ''}`}
              onClick={() => { if (window.innerWidth <= 640) onClose(); }}
            >
              <ShieldCheck size={17} color="currentColor" />
              <span>Admin</span>
            </Link>
          )}
        </nav>

        <div className="recent-chats-header">
          <span>Recent Chats</span>
          <button
            type="button"
            className="new-chat-btn"
            onClick={() => { navigate('/'); if (window.innerWidth <= 640) onClose(); }}
            title="Start new conversation"
            aria-label="Start new conversation"
          >
            <PlusCircle size={15} />
          </button>
        </div>

        <div className="recent-chats">
          {isSyncing ? (
            [1, 2, 3, 4].map(i => (
              <div key={i} className="chat-item-skeleton">
                <Skeleton width="16px" height="16px" borderRadius="4px" />
                <Skeleton width="75%" height="14px" borderRadius="4px" />
              </div>
            ))
          ) : sortedChats.length > 0 ? (
            sortedChats.map((chat) => (
              <div
                key={chat.id}
                className={`chat-item ${activeChatId === chat.id ? 'active' : ''}`}
                onClick={() => { navigate(`/${chat.id}`); if (window.innerWidth <= 640) onClose(); }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    navigate(`/${chat.id}`);
                    if (window.innerWidth <= 640) onClose();
                  }
                }}
              >
                <div className="chat-item-left">
                  {chat.isPinned ? <Pin size={14} className="pin-icon" /> : <MessageSquare size={14} className="chat-icon" />}
                  <span className="chat-title-text">{chat.title}</span>
                </div>

                <div
                  className="chat-options-container"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    className="chat-options-btn"
                    onClick={(e) => handleOpenMenu(e, chat)}
                    aria-label="Chat options"
                    title="More options"
                  >
                    <MoreHorizontal size={14} />
                  </button>
                </div>
              </div>
            ))
          ) : (
            <div className="chat-empty-state">
              <span>{searchQuery ? 'No matching chats found' : 'No recent chats'}</span>
            </div>
          )}
          </div>
        </div>

        <div className="sb-user-wrapper" ref={menuRef}>
          {showUserMenu && (
            <div className="sb-user-menu">
              <div className="sb-menu-user-row">
                <UserAvatar className="sb-menu-avatar" />
                <div className="sb-menu-user-info">
                  <div className="sb-menu-name">{USER_DATA.name}</div>
                  <div className="sb-menu-sub">{isAdmin ? 'Super Admin (Pro Access)' : USER_DATA.email}</div>
                </div>
              </div>

              {menuItems.map((item, i) => (
                <React.Fragment key={i}>
                  {item.dividerBefore && <div className="sb-menu-divider" />}
                  <button
                    className="sb-menu-item"
                    onClick={() => { item.action ? item.action() : setShowUserMenu(false); }}
                  >
                    <span className="sb-menu-icon">{item.icon}</span>
                    <span className="sb-menu-label">{item.label}</span>
                    {item.badge && <span className="sb-menu-badge">{item.badge}</span>}
                    {item.hasArrow && <ChevronRight size={13} className="sb-menu-arrow" />}
                  </button>
                </React.Fragment>
              ))}
            </div>
          )}

          {user ? (
            <button
              type="button"
              className="sb-profile-bar"
              onClick={() => setShowUserMenu(v => !v)}
              aria-label="User account menu"
            >
              <UserAvatar className="sb-profile-avatar" />
              <div className="sb-profile-info">
                <span className="sb-profile-name">{USER_DATA.name}</span>
                <span className="sb-profile-sub">{USER_DATA.sub}</span>
              </div>
              <MoreVertical size={16} className="sb-profile-more" />
            </button>
          ) : (
            <div
              className="sb-login-card"
              onClick={handleLoginTrigger}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter') handleLoginTrigger(); }}
            >
              <div className="sb-login-card-header">
                <div className="sb-login-card-icon">
                  <Zap size={14} strokeWidth={2.2} />
                </div>
                <span className="sb-login-card-title">Create an Account</span>
              </div>
              <p className="sb-login-card-desc">
                Sync your chats across devices, unlock advanced AI models, and access cloud tools.
              </p>
              <div className="sb-login-card-btn">
                <span>Get Started Free</span>
                <span className="sb-login-arrow">→</span>
              </div>
              <svg className="sb-login-card-wave" viewBox="0 0 180 90" preserveAspectRatio="none" aria-hidden="true">
                <path className="sb-login-wave-back" d="M25 90 C65 78, 105 26, 180 18 L180 90 Z" />
                <path className="sb-login-wave-front" d="M70 90 C105 74, 135 42, 180 38 L180 90 Z" />
              </svg>
            </div>
          )}
        </div>
      </div>

      <div className="sidebar-mobile-view">
        <div className="mobile-sb-header">
          <button
            type="button"
            className="mobile-sb-brand-btn"
            onClick={() => {
              navigate('/');
              if (onClose) onClose();
            }}
            onContextMenu={(e) => e.preventDefault()}
            onDragStart={(e) => e.preventDefault()}
            aria-label="Return to Home"
          >
            <img
              src="/SumanOnlineAI-Logo-Banner.png"
              alt="SumanOnline AI"
              className="mobile-sb-brand-logo"
              draggable={false}
              onContextMenu={(e) => e.preventDefault()}
              onDragStart={(e) => e.preventDefault()}
            />
          </button>
          <button
            type="button"
            className="mobile-sb-close-btn"
            onClick={onClose}
            aria-label="Close sidebar"
          >
            <X size={18} />
          </button>
        </div>

        <div className="mobile-sb-scroll-area">
          <div className="mobile-sb-nav">
            <button
              type="button"
              className={`mobile-sb-nav-item ${location.pathname === '/' ? 'active' : ''}`}
              onClick={() => { navigate('/'); if (onClose) onClose(); }}
            >
              <Home size={19} className="mobile-sb-nav-icon" />
              <span>Home</span>
            </button>
            <button
              type="button"
              className="mobile-sb-nav-item"
              onClick={() => { navigate('/'); if (onClose) onClose(); }}
            >
              <PlusSquare size={19} className="mobile-sb-nav-icon" />
              <span>New chat</span>
            </button>
            <button
              type="button"
              className={`mobile-sb-nav-item ${location.pathname === '/library' ? 'active' : ''}`}
              onClick={() => { navigate('/library'); if (onClose) onClose(); }}
            >
              <Folder size={19} className="mobile-sb-nav-icon" />
              <span>Library</span>
            </button>
            <button
              type="button"
              className={`mobile-sb-nav-item ${location.pathname === '/files' ? 'active' : ''}`}
              onClick={() => { navigate('/files'); if (onClose) onClose(); }}
            >
              <FolderHeart size={19} className="mobile-sb-nav-icon" />
              <span>Files</span>
            </button>
            <button
              type="button"
              className={`mobile-sb-nav-item ${location.pathname === '/explore' ? 'active' : ''}`}
              onClick={() => { navigate('/explore'); if (onClose) onClose(); }}
            >
              <Layers size={19} className="mobile-sb-nav-icon" />
              <span>Prompt templates</span>
            </button>
            <button
              type="button"
              className={`mobile-sb-nav-item ${location.pathname.startsWith('/tools') ? 'active' : ''}`}
              onClick={() => { navigate('/tools/view'); if (onClose) onClose(); }}
            >
              <Wrench size={19} className="mobile-sb-nav-icon" />
              <span>Tools</span>
            </button>
          </div>

          <div className="mobile-sb-section-header">
            <span className="mobile-sb-section-title">Recent chats</span>
            <button
              type="button"
              className="mobile-sb-see-all-btn"
              onClick={() => { navigate('/history'); if (onClose) onClose(); }}
            >
              See all
            </button>
          </div>

          <div className="mobile-sb-recent-list">
            {sortedChats.length > 0 ? (
              sortedChats.map((chat) => (
                <div
                  key={chat.id}
                  className={`mobile-sb-chat-item ${activeChatId === chat.id ? 'active' : ''}`}
                  onClick={() => { navigate(`/${chat.id}`); if (onClose) onClose(); }}
                >
                  <div className="mobile-sb-chat-icon-wrap">
                    <MessageSquare size={16} className="mobile-sb-chat-icon" />
                  </div>
                  <div className="mobile-sb-chat-info">
                    <div className="mobile-sb-chat-title">{chat.title}</div>
                    <div className="mobile-sb-chat-time">{formatChatTime(chat)}</div>
                  </div>
                  <button
                    type="button"
                    className="mobile-sb-chat-more-btn"
                    onClick={(e) => handleOpenMenu(e, chat)}
                    aria-label="Chat options"
                  >
                    <MoreVertical size={16} />
                  </button>
                </div>
              ))
            ) : (
              <div className="mobile-sb-empty-chats">
                <span>No recent chats</span>
              </div>
            )}
          </div>
        </div>

        <div className="mobile-sb-user-wrapper" ref={mobileMenuWrapperRef}>
          {showUserMenu && isLoggedIn && (
            <div className="mobile-sb-user-menu">
              <div className="sb-menu-user-row">
                <UserAvatar className="sb-menu-avatar" />
                <div className="sb-menu-user-info">
                  <div className="sb-menu-name">{USER_DATA.name}</div>
                  <div className="sb-menu-sub">{isAdmin ? 'Super Admin (Pro Access)' : USER_DATA.email}</div>
                </div>
              </div>

              {menuItems.map((item, i) => (
                <React.Fragment key={i}>
                  {item.dividerBefore && <div className="sb-menu-divider" />}
                  <button
                    className="sb-menu-item"
                    onClick={() => {
                      if (item.action) item.action();
                      setShowUserMenu(false);
                      if (onClose) onClose();
                    }}
                  >
                    <span className="sb-menu-icon">{item.icon}</span>
                    <span className="sb-menu-label">{item.label}</span>
                    {item.badge && <span className="sb-menu-badge">{item.badge}</span>}
                    {item.hasArrow && <ChevronRight size={13} className="sb-menu-arrow" />}
                  </button>
                </React.Fragment>
              ))}
            </div>
          )}

          {isLoggedIn ? (
            <div
              className="mobile-sb-user-bar"
              onClick={() => setShowUserMenu(v => !v)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  setShowUserMenu(v => !v);
                }
              }}
            >
              <div className="mobile-sb-avatar">
                <UserAvatar className="mobile-sb-avatar-inner" />
              </div>
              <div className="mobile-sb-user-details">
                <div className="mobile-sb-user-name">{USER_DATA.name}</div>
                <div className="mobile-sb-user-email">{USER_DATA.email}</div>
              </div>
              <ChevronUp size={18} className={`mobile-sb-user-chevron ${showUserMenu ? 'open' : ''}`} />
            </div>
          ) : (
            <div
              className="mobile-sb-login-bar"
              onClick={handleLoginTrigger}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  handleLoginTrigger();
                }
              }}
              aria-label="Log in or sign up"
            >
              <div className="mobile-sb-login-avatar">
                <LogIn size={20} className="mobile-sb-login-icon" />
              </div>
              <div className="mobile-sb-user-details">
                <div className="mobile-sb-login-title">Log in | Sign up</div>
                <div className="mobile-sb-login-sub">Sync chats & access models</div>
              </div>
              <ChevronRight size={18} className="mobile-sb-login-arrow" />
            </div>
          )}
        </div>
      </div>

      <RenameModal
        key={renameTarget?.id || 'none'}
        isOpen={!!renameTarget}
        currentTitle={renameTarget?.title}
        onClose={() => setRenameTarget(null)}
        onSave={handleSaveRename}
      />

      <ShareChatModal
        isOpen={Boolean(shareTargetChat)}
        chat={shareTargetChat}
        onClose={() => setShareTargetChat(null)}
      />

      {toastMessage && typeof document !== 'undefined' && createPortal(
        <div className="sb-toast-pill" role="status" aria-live="polite">
          {toastMessage}
        </div>,
        document.body
      )}

      {openMenuId && menuPosition && activeMenuChat && createPortal(
        <div
          className="chat-options-portal-backdrop"
          onClick={handleCloseMenu}
          aria-hidden="true"
        >
          <div
            ref={chatOptionsRef}
            className="chat-options-dropdown chat-options-portal"
            style={{
              position: 'fixed',
              top: `${menuPosition.top}px`,
              left: `${menuPosition.left}px`,
              zIndex: 99999
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <button onClick={() => { handleShare(activeMenuChat); handleCloseMenu(); }}>
              <Share size={13} /> Share chat
            </button>
            <button onClick={() => { handleRename(activeMenuChat.id, activeMenuChat.title); handleCloseMenu(); }}>
              <Edit2 size={13} /> Rename
            </button>
            <button onClick={() => { togglePinChat(activeMenuChat.id); handleCloseMenu(); }}>
              <Pin size={13} /> {activeMenuChat.isPinned ? 'Unpin chat' : 'Pin to top'}
            </button>
            <div className="chat-options-divider" />
            <button className="danger" onClick={() => { handleDelete(activeMenuChat.id); handleCloseMenu(); }}>
              <Trash2 size={13} /> Delete chat
            </button>
          </div>
        </div>,
        document.body
      )}
    </aside>
  );
};

export default Sidebar;
