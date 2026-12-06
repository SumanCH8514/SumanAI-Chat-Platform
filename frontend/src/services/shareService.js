import { getFirebaseDb } from './firebase';
import {
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  collection,
  query,
  where
} from 'firebase/firestore';

const COLLECTION_NAME = 'sharedChats';

const fallbackUuidV4 = () => {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

export const generateShareId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return fallbackUuidV4();
};

export const buildShareUrl = (shareId) => {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}/share/${shareId}`;
  }
  return `/share/${shareId}`;
};

const sanitizeMessagesForShare = (messages = []) => {
  if (!Array.isArray(messages)) return [];
  return messages.slice(0, 2000).map((msg) => {
    let cleanContent = typeof msg?.content === 'string' ? msg.content : '';
    if (cleanContent.includes('data:image/') && cleanContent.length > 50000) {
      cleanContent = cleanContent.replace(
        /data:image\/[a-zA-Z0-9._+-]+;base64,[A-Za-z0-9+/=]{1000,}/g,
        '[Image attachment omitted in public link]'
      );
    }

    const cleanMsg = {
      role: msg?.role === 'assistant' ? 'assistant' : 'user',
      content: cleanContent,
      timestamp: msg?.timestamp || msg?.createdAt || Date.now()
    };

    if (msg?.modelName) cleanMsg.modelName = String(msg.modelName).slice(0, 100);
    if (msg?.modelId) cleanMsg.modelId = String(msg.modelId).slice(0, 120);

    if (Array.isArray(msg?.attachments) && msg.attachments.length > 0) {
      const safeAttachments = msg.attachments
        .filter((att) => att && (att.url || (att.data && att.data.length < 40000)))
        .slice(0, 4)
        .map((att) => ({
          name: att.name ? String(att.name).slice(0, 150) : 'Attachment',
          type: att.type ? String(att.type).slice(0, 80) : 'image/jpeg',
          ...(att.url ? { url: String(att.url).slice(0, 2048) } : {}),
          ...(att.data ? { data: att.data } : {})
        }));
      if (safeAttachments.length > 0) {
        cleanMsg.attachments = safeAttachments;
      }
    }

    return cleanMsg;
  });
};

export const shareService = {
  getExistingShareForChat: async (ownerUid, chatId) => {
    if (!ownerUid || !chatId) return null;
    const db = getFirebaseDb();
    if (!db) return null;
    try {
      const q = query(collection(db, COLLECTION_NAME), where('ownerUid', '==', ownerUid));
      const snap = await getDocs(q);
      const match = snap.docs
        .map((d) => d.data())
        .find((item) => item && item.chatId === chatId);
      if (!match) return null;
      return {
        ...match,
        shareUrl: buildShareUrl(match.shareId)
      };
    } catch {
      return null;
    }
  },

  createOrUpdateShareLink: async (user, chat) => {
    if (!user?.uid || user.isAnonymous) {
      throw new Error('Please sign in to create a public share link.');
    }
    if (!chat?.id) {
      throw new Error('Invalid conversation.');
    }
    const db = getFirebaseDb();
    if (!db) {
      throw new Error('Cloud database is unavailable.');
    }

    const existing = await shareService.getExistingShareForChat(user.uid, chat.id);
    const shareId = existing?.shareId || generateShareId();
    const now = Date.now();
    const sanitizedMessages = sanitizeMessagesForShare(chat.messages || []);

    const payload = {
      shareId,
      chatId: String(chat.id).slice(0, 128),
      ownerUid: user.uid,
      ownerName: (user.displayName?.split(' ')[0] || 'SumanAI User').slice(0, 150),
      title: String(chat.title || 'Shared Conversation').slice(0, 500),
      messages: sanitizedMessages,
      messageCount: sanitizedMessages.length,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };

    await setDoc(doc(db, COLLECTION_NAME, shareId), payload);

    return {
      ...payload,
      shareUrl: buildShareUrl(shareId)
    };
  },

  regenerateShareLink: async (user, chat, oldShareId) => {
    if (!user?.uid || user.isAnonymous) {
      throw new Error('Please sign in to regenerate a share link.');
    }
    if (!chat?.id) {
      throw new Error('Invalid conversation.');
    }
    const db = getFirebaseDb();
    if (!db) {
      throw new Error('Cloud database is unavailable.');
    }

    const newShareId = generateShareId();
    const now = Date.now();
    const sanitizedMessages = sanitizeMessagesForShare(chat.messages || []);

    const payload = {
      shareId: newShareId,
      chatId: String(chat.id).slice(0, 128),
      ownerUid: user.uid,
      ownerName: (user.displayName?.split(' ')[0] || 'SumanAI User').slice(0, 150),
      title: String(chat.title || 'Shared Conversation').slice(0, 500),
      messages: sanitizedMessages,
      messageCount: sanitizedMessages.length,
      createdAt: now,
      updatedAt: now
    };

    await setDoc(doc(db, COLLECTION_NAME, newShareId), payload);

    if (oldShareId && oldShareId !== newShareId) {
      await deleteDoc(doc(db, COLLECTION_NAME, oldShareId)).catch(() => {});
    }

    return {
      ...payload,
      shareUrl: buildShareUrl(newShareId)
    };
  },

  revokeShareLink: async (shareId) => {
    if (!shareId) return;
    const db = getFirebaseDb();
    if (!db) {
      throw new Error('Cloud database is unavailable.');
    }
    await deleteDoc(doc(db, COLLECTION_NAME, shareId));
  },

  getSharedChat: async (shareId) => {
    if (!shareId) return null;
    const db = getFirebaseDb();
    if (!db) return null;
    try {
      const snap = await getDoc(doc(db, COLLECTION_NAME, shareId));
      if (!snap.exists()) return null;
      return snap.data();
    } catch {
      return null;
    }
  },

  listUserSharedChats: async (ownerUid) => {
    if (!ownerUid) return [];
    const db = getFirebaseDb();
    if (!db) return [];
    try {
      const q = query(collection(db, COLLECTION_NAME), where('ownerUid', '==', ownerUid));
      const snap = await getDocs(q);
      return snap.docs
        .map((d) => {
          const data = d.data();
          return {
            ...data,
            shareUrl: buildShareUrl(data.shareId)
          };
        })
        .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
    } catch {
      return [];
    }
  }
};
