import React from 'react';
import { useAuthStore } from '../store/useAuthStore';
import { getUserDisplayName } from '../utils/formatters';

const EmptyState = ({ userName }) => {
  const user = useAuthStore((state) => state.user);
  const isLoggedIn = Boolean(user && !user.isAnonymous);

  const firstName = React.useMemo(() => {
    if (!isLoggedIn) {
      return 'User';
    }
    const candidate = (userName && userName !== 'User' ? userName : getUserDisplayName(user))?.trim();
    if (!candidate) {
      return 'User';
    }
    return candidate.split(/\s+/)[0] || 'User';
  }, [isLoggedIn, userName, user]);

  return (
    <div className="empty-state">
      <div className="greeting">
        <h1 className="hero-title">
          Hello, <span className="hero-name-highlight">{firstName}</span>
        </h1>
        <p className="hero-subtitle desktop-hero-subtitle">
          Your AI assistant for ideas, content, images, videos, and more.
        </p>
        <p className="hero-subtitle mobile-hero-subtitle">
          How can I help you today?
        </p>
      </div>
    </div>
  );
};

export default EmptyState;
