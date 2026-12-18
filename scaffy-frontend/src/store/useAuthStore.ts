import { API } from '../constants/api';
import { create } from 'zustand';
import { autoSaveCurrentProjectToCloud } from '../utils/cloudSave';

interface AuthUser {
  id: string;
  email: string;
  username: string;
  role: string;
}

interface RevisionConflictState {
  projectId: string;
  currentRevision: string;
  message: string;
}

interface AuthState {
  user: AuthUser | null;
  isLoading: boolean;
  currentProjectId: string | null;
  currentProjectName: string | null;
  currentProjectRevision: string | null;
  revisionConflict: RevisionConflictState | null;
  isHydratingFromCloud: boolean;
  isCloudSaved: boolean;       // true if diagram matches last cloud save
  lastCloudSaveTime: Date | null;
  isAuthModalOpen: boolean;
  pendingAction: (() => void) | null;

  setUser: (user: AuthUser | null) => void;
  setCurrentProject: (id: string | null, name: string | null, revision?: string | null) => void;
  setCurrentProjectRevision: (projectId: string, revision: string | null) => void;
  setRevisionConflict: (conflict: RevisionConflictState | null) => void;
  setIsHydratingFromCloud: (hydrating: boolean) => void;
  setIsCloudSaved: (saved: boolean) => void;
  setIsAuthModalOpen: (open: boolean) => void;
  setPendingAction: (action: (() => void) | null) => void;
  triggerRequireAuth: (action: () => void) => void;
  checkAuth: () => Promise<void>;
  logout: () => Promise<void>;
}


export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  isLoading: true,
  currentProjectId: null,
  currentProjectName: null,
  currentProjectRevision: null,
  revisionConflict: null,
  isHydratingFromCloud: false,
  isCloudSaved: false,
  lastCloudSaveTime: null,
  isAuthModalOpen: false,
  pendingAction: null,

  setUser: (user) => {
    set({ user });
    const pending = get().pendingAction;
    if (user && pending) {
      set({ pendingAction: null });
      setTimeout(async () => {
        await autoSaveCurrentProjectToCloud();
        pending();
      }, 200);
    }
  },

  setCurrentProject: (id, name, revision = null) =>
    set({
      currentProjectId: id,
      currentProjectName: name,
      currentProjectRevision: revision ?? (id === get().currentProjectId ? get().currentProjectRevision : null),
      revisionConflict: null,
    }),
  setCurrentProjectRevision: (projectId, revision) => {
    if (get().currentProjectId === projectId) {
      set({ currentProjectRevision: revision, revisionConflict: null });
    }
  },
  setRevisionConflict: (conflict) => set({ revisionConflict: conflict }),
  setIsHydratingFromCloud: (hydrating) => set({ isHydratingFromCloud: hydrating }),
  setIsCloudSaved: (saved) => set({ isCloudSaved: saved, lastCloudSaveTime: saved ? new Date() : get().lastCloudSaveTime }),
  setIsAuthModalOpen: (open) => set({ isAuthModalOpen: open }),
  setPendingAction: (action) => set({ pendingAction: action }),

  triggerRequireAuth: (action) => {
    const user = get().user;
    if (user) {
      (async () => {
        await autoSaveCurrentProjectToCloud();
        action();
      })();
    } else {
      set({ pendingAction: action, isAuthModalOpen: true });
    }
  },

  checkAuth: async () => {
    set({ isLoading: true });
    try {
      const res = await fetch(`${API}/api/auth/me`, { credentials: 'include' });
      if (res.ok) {
        const user = await res.json();
        set({ user, isLoading: false });
        const pending = get().pendingAction;
        if (pending) {
          set({ pendingAction: null });
          setTimeout(async () => {
            await autoSaveCurrentProjectToCloud();
            pending();
          }, 200);
        }
      } else {
        set({ user: null, isLoading: false });
      }
    } catch {
      set({ user: null, isLoading: false });
    }
  },

  logout: async () => {
    await fetch(`${API}/api/auth/logout`, { method: 'POST', credentials: 'include' });
    set({
      user: null,
      currentProjectId: null,
      currentProjectName: null,
      currentProjectRevision: null,
      revisionConflict: null,
      isCloudSaved: false,
      pendingAction: null,
    });
  },
}));
